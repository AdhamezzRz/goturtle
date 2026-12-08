import { useSyncExternalStore } from 'react';
import {
  afterSyncFailure, classifySyncError, nextOutboxItem, recoverInterrupted, retryNow, summarizeOutbox, wakeQueued,
  type FailureReason, type OrderStatus, type OutboxCore, type OutboxError, type OutboxSummary,
} from '@goturtle/shared';
import { api, ApiError, onSessionChange, serverNow, sessionSubject, uploadFile } from '@/lib/api';
import type { DeliverBody, FailBody, StopDetail } from '../types';
import { kvStore } from './idb';
import type { OverlayItem } from './offline-overlay';

/**
 * Offline outbox of the hero app: deliveries and failed attempts taken without
 * signal are saved on the phone (IndexedDB, photos as Blobs) and replayed in
 * order when the connection is back. Every item carries a `clientActionId`, so a
 * resend after a lost response is answered by the API without applying twice.
 *
 *   submitHeroAction()   online → send now; network trouble or offline → queue
 *   useOutbox()          the signed-in hero's items (React)
 *   startOutboxSync()    the sync engine (online / app start / visible / backoff)
 */

export type OutboxKind = 'deliver' | 'fail';

export interface OutboxItem extends OutboxCore, OverlayItem {
  /** IndexedDB key (= clientActionId). */
  key: string;
  /** User id of the hero who took the action (never sent under another account). */
  owner: string;
  kind: OutboxKind;
  state: OutboxCore['state'];
  /** Request body without the offline fields; photo URLs filled in once uploaded. */
  body: Omit<DeliverBody, 'clientActionId' | 'occurredAt'> | Omit<FailBody, 'clientActionId' | 'occurredAt'>;
  /** Photo taken offline, uploaded right before the action is sent. */
  photo: Blob | null;
  /** Signature drawn offline (deliveries). */
  signature: Blob | null;
  /** When the hero tapped confirm (server clock). */
  occurredAt: string;
  /** False after the hero chose to resend a too-old action as "now". */
  sendOccurredAt: boolean;
  /** A photo the server refused (type/size): the action went on without it. */
  photoDropped?: boolean;
  label: { recipientName: string; trackingNumber: string; otpRequired: boolean; reason?: FailureReason };
}

export interface NewHeroAction {
  kind: OutboxKind;
  orderId: string;
  body: OutboxItem['body'];
  photo?: Blob | null;
  signature?: Blob | null;
  outcome: OrderStatus;
  collectCents: number;
  cashCents: number;
  label: OutboxItem['label'];
  /** When the hero tapped confirm (ISO, server clock) — taken before waiting for GPS / uploads. */
  occurredAt?: string;
}

export type SubmitResult = { mode: 'sent'; res: StopDetail; item: OutboxItem } | { mode: 'queued'; item: OutboxItem };

export interface SyncHandlers {
  /** The server applied (or had already applied) the action. `background` = it came from the queue. */
  onSynced?: (item: OutboxItem, res: StopDetail, background: boolean) => void;
  /** The server refused a queued action for good — the hero must look at it. */
  onRefused?: (item: OutboxItem) => void;
}

const SEND_TIMEOUT_MS = 20_000;
const store = kvStore<OutboxItem>('outbox');

// ---------------------------------------------------------------- store

let all: OutboxItem[] = [];
let mine: OutboxItem[] = [];
const listeners = new Set<() => void>();

function publish() {
  const me = sessionSubject();
  mine = all.filter((i) => i.owner === me).sort((a, b) => a.createdAt - b.createdAt);
  listeners.forEach((l) => l());
}

const ready: Promise<void> = store
  .all()
  .then(async (rows) => {
    all = recoverInterrupted(rows);
    for (const r of all.filter((r, i) => r !== rows[i])) await store.put(r).catch(() => undefined);
    publish();
  })
  .catch(() => undefined);

onSessionChange(publish);

async function save(item: OutboxItem) {
  all = [...all.filter((i) => i.key !== item.key), item];
  publish();
  await store.put(item);
}

async function drop(key: string) {
  all = all.filter((i) => i.key !== key);
  publish();
  await store.delete(key);
}

/** The signed-in hero's outbox, oldest first. */
export function useOutbox(): OutboxItem[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => mine,
  );
}

export const getOutbox = () => mine;
export const outboxReady = () => ready;
export const outboxSummary = (items: OutboxItem[] = mine): OutboxSummary => summarizeOutbox(items);
/** True when the queue survives a reload on this browser (IndexedDB available). */
export const outboxDurable = () => store.durable();

// ---------------------------------------------------------------- errors

function newClientActionId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  c?.getRandomValues?.(bytes);
  return Array.from(bytes, (b) => (b || Math.floor(Math.random() * 256)).toString(16).padStart(2, '0')).join('');
}

function toOutboxError(err: unknown): OutboxError {
  if (err instanceof ApiError) return { status: err.status, code: err.code, message: err.message };
  if ((err as Error)?.name === 'AbortError' || (err as Error)?.name === 'TimeoutError') return { status: 0, code: 'TIMEOUT', message: 'The server took too long to answer' };
  return { status: 0, code: 'NETWORK', message: (err as Error)?.message ?? 'Network error' };
}

const errorClass = (err: unknown) => {
  const e = toOutboxError(err);
  return classifySyncError(e.status, e.code);
};

// ---------------------------------------------------------------- sending

const asFile = (blob: Blob, name: string) => (blob instanceof File ? blob : new File([blob], name, { type: blob.type || 'image/jpeg' }));

/** Uploads the photo / signature still on the phone and puts their URLs in the body. */
async function uploadPending(item: OutboxItem, persist: boolean): Promise<OutboxItem> {
  let cur = item;
  if (cur.photo) {
    const field = cur.kind === 'deliver' ? 'podPhotoUrl' : 'photoUrl';
    try {
      const { url } = await uploadFile(asFile(cur.photo, 'photo.jpg'), cur.kind === 'deliver' ? 'pod_photo' : 'attempt_photo');
      cur = { ...cur, photo: null, body: { ...cur.body, [field]: url } };
    } catch (err) {
      // The server will never take this file (type / size): deliver without it rather than block the money.
      if (errorClass(err) !== 'permanent') throw err;
      cur = { ...cur, photo: null, photoDropped: true };
    }
    if (persist) await save(cur);
  }
  if (cur.signature) {
    try {
      const { url } = await uploadFile(asFile(cur.signature, 'signature.png'), 'signature');
      cur = { ...cur, signature: null, body: { ...cur.body, signatureUrl: url } };
    } catch (err) {
      if (errorClass(err) !== 'permanent') throw err;
      cur = { ...cur, signature: null, photoDropped: true };
    }
    if (persist) await save(cur);
  }
  return cur;
}

async function post(item: OutboxItem, withOccurredAt: boolean): Promise<StopDetail> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
  try {
    return await api<StopDetail>(`/hero/tasks/orders/${item.orderId}/${item.kind === 'deliver' ? 'deliver' : 'fail'}`, {
      method: 'POST',
      body: { ...item.body, clientActionId: item.clientActionId, ...(withOccurredAt ? { occurredAt: item.occurredAt } : {}) },
      signal: ctrl.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }
}

let handlers: SyncHandlers = {};

/**
 * Deliver / fail from the stop screen. Online it is sent at once (a refusal such
 * as a wrong OTP is thrown so the sheet can show it inline); when there is no
 * signal, or the request dies on the way (flaky 4G, timeout, 5xx), the action is
 * saved on the phone and synced later with the same key — never lost, never doubled.
 */
export async function submitHeroAction(input: NewHeroAction): Promise<SubmitResult> {
  await ready;
  const owner = sessionSubject();
  if (!owner) throw new ApiError(401, 'UNAUTHORIZED', 'Signed out');
  const clientActionId = newClientActionId();
  let item: OutboxItem = {
    key: clientActionId,
    clientActionId,
    owner,
    orderId: input.orderId,
    kind: input.kind,
    state: 'queued',
    attempts: 0,
    nextAttemptAt: Date.now(),
    createdAt: Date.now(),
    lastError: null,
    occurredAt: input.occurredAt ?? new Date(serverNow()).toISOString(),
    sendOccurredAt: true,
    body: input.body,
    photo: input.photo ?? null,
    signature: input.signature ?? null,
    outcome: input.outcome,
    collectCents: input.collectCents,
    cashCents: input.cashCents,
    label: input.label,
  };
  // A new action on the stop replaces one the server refused earlier.
  for (const old of mine.filter((i) => i.orderId === input.orderId && i.state === 'failed')) await drop(old.key);

  if (navigator.onLine !== false) {
    try {
      item = await uploadPending(item, false);
      const res = await post(item, false);
      handlers.onSynced?.(item, res, false);
      return { mode: 'sent', res, item };
    } catch (err) {
      if (errorClass(err) === 'permanent') throw err;
      item = { ...item, attempts: 1, lastError: toOutboxError(err) };
    }
  }
  try {
    await save(item);
  } catch {
    // Storage full: keep the action, give up the photo rather than the delivery.
    item = { ...item, photo: null, signature: null, photoDropped: !!(item.photo || item.signature) };
    await save(item);
  }
  kickSync(2_000);
  return { mode: 'queued', item };
}

// ---------------------------------------------------------------- the hero's actions on the queue

/** "Try again" (optionally with a corrected body, e.g. the right OTP). */
export async function retryOutboxItem(key: string, patch?: { body?: Partial<OutboxItem['body']>; sendOccurredAt?: boolean }) {
  const item = all.find((i) => i.key === key);
  if (!item) return;
  await save({ ...retryNow(item, Date.now()), body: { ...item.body, ...(patch?.body ?? {}) } as OutboxItem['body'], sendOccurredAt: patch?.sendOccurredAt ?? item.sendOccurredAt });
  kickSync();
}

/** The hero gave up on an action (confirmed in the UI). */
export async function discardOutboxItem(key: string) {
  await drop(key);
}

/** Signing out on purpose with unsynced items: forget this hero's queue on the phone. */
export async function clearOutboxFor(owner: string | null) {
  for (const i of all.filter((x) => x.owner === owner)) await drop(i.key);
}

/** "Sync now": wake every waiting item and run. */
export function syncNow() {
  all = wakeQueued(all, Date.now());
  publish();
  kickSync();
}

// ---------------------------------------------------------------- engine

let running = false;
let again = false;
let timer: number | undefined;

function schedule(ms: number | null) {
  window.clearTimeout(timer);
  if (ms != null) timer = window.setTimeout(() => kickSync(), Math.max(250, ms + 50));
}

/** Runs the queue now (or after `delayMs`, e.g. right after a failed direct send). */
export function kickSync(delayMs = 0) {
  if (delayMs > 0) return schedule(delayMs);
  if (running) {
    again = true;
    return;
  }
  void loop();
}

async function loop() {
  running = true;
  try {
    await ready;
    for (;;) {
      if (!sessionSubject() || navigator.onLine === false) break;
      const { due, wakeInMs } = nextOutboxItem(mine, Date.now());
      if (!due) {
        schedule(wakeInMs);
        break;
      }
      await syncOne(due as OutboxItem);
    }
  } finally {
    running = false;
    if (again) {
      again = false;
      kickSync();
    }
  }
}

async function syncOne(item: OutboxItem) {
  let cur: OutboxItem = { ...item, state: 'syncing' };
  await save(cur);
  try {
    cur = await uploadPending(cur, true);
    const res = await post(cur, cur.sendOccurredAt);
    await drop(cur.key);
    handlers.onSynced?.(cur, res, true);
  } catch (err) {
    const next = afterSyncFailure(cur, toOutboxError(err), Date.now()) as OutboxItem;
    await save(next);
    if (next.state === 'failed') handlers.onRefused?.(next);
  }
}

let started = false;

/** Starts the sync engine once (hero app shell) and (re)binds the UI callbacks. */
export function startOutboxSync(h: SyncHandlers) {
  handlers = h;
  if (started) return;
  started = true;
  const wake = () => {
    all = wakeQueued(all, Date.now());
    publish();
    kickSync();
  };
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wake();
  });
  onSessionChange(() => kickSync());
  void ready.then(wake);
}
