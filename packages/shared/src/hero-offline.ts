/**
 * Offline-first hero actions (deliver / failed attempt taken without signal).
 *
 * The hero app keeps an outbox of actions taken offline and replays them when
 * the phone is back online; the API makes each replay safe with a
 * `clientActionId` (idempotency key) and honours the time the action really
 * happened (`occurredAt`). These are the rules both sides share.
 */

/** Idempotency key format: 8–64 chars of [A-Za-z0-9_-] (a UUID fits). */
export const CLIENT_ACTION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** How far back an offline action may be dated. */
export const OFFLINE_ACTION_MAX_AGE_MS = 24 * 3_600_000;
/** Tolerated clock skew of the phone into the future. */
export const OFFLINE_ACTION_MAX_FUTURE_MS = 2 * 60_000;

export const isValidClientActionId = (id: unknown): id is string => typeof id === 'string' && CLIENT_ACTION_ID_PATTERN.test(id);

export type OccurredAtCheck = { ok: true; at: Date } | { ok: false; reason: 'INVALID' | 'TOO_OLD' | 'IN_FUTURE' };

/** Is `value` an acceptable "when it really happened" for an action received at `now`? */
export function checkOccurredAt(value: string | Date, now: number = Date.now()): OccurredAtCheck {
  const at = value instanceof Date ? value : new Date(value);
  const ms = at.getTime();
  if (!Number.isFinite(ms)) return { ok: false, reason: 'INVALID' };
  if (ms > now + OFFLINE_ACTION_MAX_FUTURE_MS) return { ok: false, reason: 'IN_FUTURE' };
  if (ms < now - OFFLINE_ACTION_MAX_AGE_MS) return { ok: false, reason: 'TOO_OLD' };
  return { ok: true, at };
}

// ---------------------------------------------------------------- sync engine rules

/**
 * What to do after a failed send:
 *  - retry      the network or the server had a problem; the same request may succeed later
 *  - auth       the session expired; keep the action and retry once the hero is signed in again
 *  - permanent  the server refused the action itself (wrong code, parcel no longer yours…);
 *               retrying the same request can never succeed — the hero must look at it
 */
export type SyncErrorClass = 'retry' | 'auth' | 'permanent';

/** Codes that are worth retrying even though the status is 4xx. */
const RETRY_CODES = new Set(['NETWORK', 'TIMEOUT', 'RETRY', 'CLIENT_ACTION_IN_PROGRESS', 'THROTTLED']);
/** Codes that are final even though the status looks transient (e.g. OTP_LOCKED is a 429). */
const PERMANENT_CODES = new Set(['OTP_LOCKED', 'OTP_INVALID', 'OTP_EXPIRED', 'OTP_REQUIRED', 'OCCURRED_AT_OUT_OF_RANGE', 'CLIENT_ACTION_CONFLICT']);

export function classifySyncError(status: number | null | undefined, code?: string | null): SyncErrorClass {
  if (code && PERMANENT_CODES.has(code)) return 'permanent';
  if (code && RETRY_CODES.has(code)) return 'retry';
  const s = status ?? 0;
  if (s === 0 || s >= 500) return 'retry';
  if (s === 401) return 'auth';
  if (s === 408 || s === 425 || s === 429) return 'retry';
  return 'permanent';
}

/** Backoff between automatic retries: 5 s → 10 s → 30 s → 1 min → 2 min → 5 min (cap). */
export const SYNC_BACKOFF_MS = [5_000, 10_000, 30_000, 60_000, 120_000, 300_000] as const;

/** Delay before the next try after `failures` consecutive failures (1 = first failure). */
export function retryDelayMs(failures: number): number {
  const i = Math.max(1, Math.floor(failures)) - 1;
  return SYNC_BACKOFF_MS[Math.min(i, SYNC_BACKOFF_MS.length - 1)];
}

export type OutboxState = 'queued' | 'syncing' | 'failed' | 'done';

export interface OutboxError {
  code: string;
  message: string;
  status: number;
}

/** The fields of an outbox item the sync engine works with (the app adds its payload). */
export interface OutboxCore {
  clientActionId: string;
  orderId: string;
  state: OutboxState;
  /** Sends tried so far (reset by a manual retry). */
  attempts: number;
  /** Not before this time (epoch ms). */
  nextAttemptAt: number;
  /** Enqueue time (epoch ms) — the replay order. */
  createdAt: number;
  lastError: OutboxError | null;
}

/** Items a crashed / closed app left in `syncing` go back to the queue (the key makes the resend safe). */
export function recoverInterrupted<T extends OutboxCore>(items: T[]): T[] {
  return items.map((i) => (i.state === 'syncing' ? { ...i, state: 'queued' as const } : i));
}

/**
 * The next item to send, strictly in enqueue order (one at a time): the oldest
 * queued item. If it is still backing off, nothing is due and `wakeInMs` says
 * when to look again. Failed items wait for the hero and do not block the queue.
 */
export function nextOutboxItem<T extends OutboxCore>(items: T[], now: number): { due: T | null; wakeInMs: number | null } {
  const head = items.filter((i) => i.state === 'queued').sort((a, b) => a.createdAt - b.createdAt)[0];
  if (!head) return { due: null, wakeInMs: null };
  if (head.nextAttemptAt <= now) return { due: head, wakeInMs: null };
  return { due: null, wakeInMs: head.nextAttemptAt - now };
}

/** The item after a failed send, according to the error class. */
export function afterSyncFailure<T extends OutboxCore>(item: T, error: OutboxError, now: number): T {
  const kind = classifySyncError(error.status, error.code);
  const attempts = item.attempts + 1;
  if (kind === 'permanent') return { ...item, state: 'failed', attempts, lastError: error, nextAttemptAt: now };
  // Session expired: no point hammering the API; try again in a minute (or right after sign-in).
  const delay = kind === 'auth' ? 60_000 : retryDelayMs(attempts);
  return { ...item, state: 'queued', attempts, lastError: error, nextAttemptAt: now + delay };
}

/** The hero tapped "try again". */
export function retryNow<T extends OutboxCore>(item: T, now: number): T {
  return { ...item, state: 'queued', attempts: 0, lastError: null, nextAttemptAt: now };
}

/** Wake every backing-off item (back online / app opened): the network may be fine now. */
export function wakeQueued<T extends OutboxCore>(items: T[], now: number): T[] {
  return items.map((i) => (i.state === 'queued' && i.nextAttemptAt > now ? { ...i, nextAttemptAt: now } : i));
}

export interface OutboxSummary {
  /** Waiting to be sent (queued or being sent). */
  waiting: number;
  /** Refused by the server — the hero must act. */
  failed: number;
  syncing: boolean;
  total: number;
}

export function summarizeOutbox(items: OutboxCore[]): OutboxSummary {
  const waiting = items.filter((i) => i.state === 'queued' || i.state === 'syncing').length;
  const failed = items.filter((i) => i.state === 'failed').length;
  return { waiting, failed, syncing: items.some((i) => i.state === 'syncing'), total: waiting + failed };
}
