import { useSyncExternalStore } from 'react';
import { isIncidentActive, type IncidentStatus } from '@goturtle/shared';
import { api, ApiError, sessionStore } from '@/lib/api';
import { currentPosition } from '../lib/geo';
import { newClientRef, type HeroIncident } from './types';

/**
 * The hero's SOS, shared by the header button, the full-screen SOS state and the Me page.
 *
 *  - triggerSos() switches to the SOS screen at once, then sends POST /hero/incidents and
 *    keeps retrying (2 s → 30 s backoff, and immediately when the phone is back online)
 *    until the server has it. The same clientRef is resent, so a retry never doubles it.
 *  - The pending/active SOS survives a reload (localStorage) and is re-synced from the server.
 *  - cancelSos() = "I'm safe".
 */

export type SosPhase = 'idle' | 'sending' | 'active' | 'closed';

export interface SosState {
  phase: SosPhase;
  incidentId: string | null;
  code: string | null;
  clientRef: string | null;
  status: IncidentStatus | null;
  startedAt: number | null;
  /** Send attempts that failed (network / server). */
  failures: number;
  /** A refusal the retries cannot fix (e.g. account not active). */
  error: string | null;
  resolutionNote: string | null;
  minimized: boolean;
  cancelling: boolean;
}

const KEY = 'gt.hero.sos';
const BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000];

const initial: SosState = { phase: 'idle', incidentId: null, code: null, clientRef: null, status: null, startedAt: null, failures: 0, error: null, resolutionNote: null, minimized: false, cancelling: false };
let state: SosState = { ...initial, ...restore() };
const listeners = new Set<() => void>();
const set = (patch: Partial<SosState>) => {
  state = { ...state, ...patch };
  persist();
  listeners.forEach((l) => l());
};

/** The signed-in user (JWT sub) — a stored SOS only belongs to the hero who sent it. */
function owner(): string | null {
  const token = sessionStore.user()?.accessToken;
  if (!token) return null;
  try {
    return (JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub ?? null;
  } catch {
    return null;
  }
}

function restore(): Partial<SosState> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (Partial<SosState> & { owner?: string | null }) | null;
    if (!raw || (raw.phase !== 'sending' && raw.phase !== 'active')) return {};
    if (raw.owner && raw.owner !== owner()) return {};
    // Older than 12 hours: forget it (the server is asked again anyway).
    if (!raw.startedAt || Date.now() - raw.startedAt > 12 * 3_600_000) return {};
    return { phase: raw.phase, incidentId: raw.incidentId ?? null, code: raw.code ?? null, clientRef: raw.clientRef ?? null, status: raw.status ?? null, startedAt: raw.startedAt };
  } catch {
    return {};
  }
}

function persist() {
  try {
    if (state.phase === 'sending' || state.phase === 'active') {
      const { phase, incidentId, code, clientRef, status, startedAt } = state;
      localStorage.setItem(KEY, JSON.stringify({ phase, incidentId, code, clientRef, status, startedAt, owner: owner() }));
    } else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
}

export function useSos(): SosState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
export const getSos = () => state;

let retryTimer: number | undefined;
let sending = false;

/** Press-and-hold completed: show the SOS screen now and send in the background. */
export function triggerSos() {
  if (state.phase === 'sending' || state.phase === 'active') {
    set({ minimized: false });
    return;
  }
  set({ ...initial, phase: 'sending', clientRef: newClientRef(), startedAt: Date.now() });
  void send();
}

async function send() {
  if (sending || state.phase !== 'sending') return;
  sending = true;
  window.clearTimeout(retryTimer);
  try {
    // A fresh fix is used at once; otherwise wait at most 2.5 s — the live stream follows anyway.
    const pos = await currentPosition(2_500);
    if (state.phase !== 'sending') return;
    const res = await api<HeroIncident>('/hero/incidents', {
      method: 'POST',
      body: { type: 'SOS', clientRef: state.clientRef ?? undefined, ...(pos ? { lat: round(pos.lat), lng: round(pos.lng) } : {}) },
    });
    if (state.phase !== 'sending') return;
    set({ phase: 'active', incidentId: res.id, code: res.code, status: res.status, failures: 0, error: null });
  } catch (err) {
    if (state.phase !== 'sending') return;
    const retryable = !(err instanceof ApiError) || err.status === 0 || err.status >= 500 || err.status === 429 || err.status === 401;
    if (!retryable) {
      set({ error: err instanceof ApiError ? err.code : 'RETRY', failures: state.failures + 1 });
      return;
    }
    const failures = state.failures + 1;
    set({ failures });
    retryTimer = window.setTimeout(() => void send(), BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)]);
  } finally {
    sending = false;
  }
}

/** Retry now (back online, or the hero tapped "try again"). */
export function retrySos() {
  if (state.phase === 'sending') {
    set({ error: null });
    void send();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => retrySos());
  // A reload in the middle of sending carries on.
  if (state.phase === 'sending') window.setTimeout(() => void send(), 500);
}

/** Server truth for the active SOS (polled while the SOS screen is up). `fetchedAt` = when the list was loaded. */
export function syncSos(list: HeroIncident[] | undefined, fetchedAt: number) {
  if (!list) return;
  if (state.phase === 'active' && state.incidentId) {
    const mine = list.find((i) => i.id === state.incidentId);
    if (!mine) {
      // The list always holds my active reports: a fresh list without it means it is not mine (another account).
      if (state.startedAt && fetchedAt > state.startedAt + 5_000) set({ ...initial });
      return;
    }
    if (isIncidentActive(mine.status)) {
      if (mine.status !== state.status) set({ status: mine.status });
    } else if (mine.status === 'RESOLVED') {
      set({ phase: 'closed', status: mine.status, resolutionNote: mine.resolutionNote, minimized: false });
    } else {
      set({ ...initial });
    }
    return;
  }
  // Signed in on another phone / storage cleared: pick the open SOS up again.
  if (state.phase === 'idle') {
    const open = list.find((i) => i.type === 'SOS' && isIncidentActive(i.status));
    if (open) set({ phase: 'active', incidentId: open.id, code: open.code, status: open.status, startedAt: new Date(open.createdAt).getTime(), minimized: true });
  }
}

/** "I'm safe". Before the server has the SOS it is simply not sent. */
export async function cancelSos(): Promise<boolean> {
  window.clearTimeout(retryTimer);
  if (state.phase !== 'active' || !state.incidentId) {
    set({ ...initial });
    return true;
  }
  set({ cancelling: true });
  try {
    await api(`/hero/incidents/${state.incidentId}/cancel`, { method: 'POST' });
    set({ ...initial });
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'INCIDENT_CLOSED') {
      set({ ...initial });
      return true;
    }
    set({ cancelling: false });
    throw err;
  }
}

export const minimizeSos = (minimized: boolean) => set({ minimized });
export const dismissClosedSos = () => set({ ...initial });

/** Sign-out: never carry an SOS into another hero's session. */
export function resetSos() {
  window.clearTimeout(retryTimer);
  set({ ...initial });
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
