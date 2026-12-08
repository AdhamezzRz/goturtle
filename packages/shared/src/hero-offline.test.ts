import {
  afterSyncFailure, checkOccurredAt, classifySyncError, isValidClientActionId, nextOutboxItem, recoverInterrupted, retryDelayMs, retryNow, summarizeOutbox,
  wakeQueued, type OutboxCore,
} from './index';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const item = (over: Partial<OutboxCore> = {}): OutboxCore => ({
  clientActionId: 'a1b2c3d4e5', orderId: 'o1', state: 'queued', attempts: 0, nextAttemptAt: NOW, createdAt: NOW - 1000, lastError: null, ...over,
});

describe('client action ids', () => {
  it('accepts 8–64 url-safe chars', () => {
    expect(isValidClientActionId('6f1c2a90-7d3e-4b1f-9a0e-1234567890ab')).toBe(true);
    expect(isValidClientActionId('abc_DEF-12')).toBe(true);
    expect(isValidClientActionId('short')).toBe(false);
    expect(isValidClientActionId('x'.repeat(65))).toBe(false);
    expect(isValidClientActionId('has space!')).toBe(false);
    expect(isValidClientActionId(42)).toBe(false);
  });
});

describe('occurredAt window', () => {
  it('accepts the last 24 h and up to 2 min of phone clock skew', () => {
    expect(checkOccurredAt(new Date(NOW - 23 * 3_600_000), NOW).ok).toBe(true);
    expect(checkOccurredAt(new Date(NOW + 90_000).toISOString(), NOW).ok).toBe(true);
    expect(checkOccurredAt(new Date(NOW - 25 * 3_600_000), NOW)).toEqual({ ok: false, reason: 'TOO_OLD' });
    expect(checkOccurredAt(new Date(NOW + 3 * 60_000), NOW)).toEqual({ ok: false, reason: 'IN_FUTURE' });
    expect(checkOccurredAt('not a date', NOW)).toEqual({ ok: false, reason: 'INVALID' });
  });
});

describe('sync error classes', () => {
  it('retries network, server and throttling problems', () => {
    expect(classifySyncError(0, 'NETWORK')).toBe('retry');
    expect(classifySyncError(502, '502')).toBe('retry');
    expect(classifySyncError(503, 'RETRY')).toBe('retry');
    expect(classifySyncError(429, 'THROTTLED')).toBe('retry');
    expect(classifySyncError(409, 'CLIENT_ACTION_IN_PROGRESS')).toBe('retry');
  });
  it('waits for sign-in on 401', () => {
    expect(classifySyncError(401, 'UNAUTHORIZED')).toBe('auth');
  });
  it('stops on business refusals, including the 429 of a locked delivery code', () => {
    for (const [s, c] of [[400, 'OTP_INVALID'], [429, 'OTP_LOCKED'], [409, 'INVALID_TRANSITION'], [404, 'NOT_FOUND'], [403, 'NOT_YOUR_ORDER'], [422, 'COLLECTED_MISMATCH'], [422, 'OCCURRED_AT_OUT_OF_RANGE'], [400, 'VALIDATION']] as const) {
      expect(classifySyncError(s, c)).toBe('permanent');
    }
  });
});

describe('backoff', () => {
  it('goes 5 s → 10 s → 30 s → 60 s → 2 min → 5 min and stays there', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 50].map(retryDelayMs)).toEqual([5_000, 10_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
    expect(retryDelayMs(0)).toBe(5_000);
  });
});

describe('outbox queue', () => {
  it('sends the oldest queued item first, one at a time', () => {
    const a = item({ clientActionId: 'aaaaaaaa', createdAt: NOW - 5000 });
    const b = item({ clientActionId: 'bbbbbbbb', createdAt: NOW - 9000 });
    expect(nextOutboxItem([a, b], NOW).due?.clientActionId).toBe('bbbbbbbb');
  });

  it('keeps order: a backing-off head makes the rest wait, and says when to wake', () => {
    const head = item({ clientActionId: 'aaaaaaaa', createdAt: NOW - 9000, nextAttemptAt: NOW + 7000 });
    const later = item({ clientActionId: 'bbbbbbbb', createdAt: NOW - 1000 });
    expect(nextOutboxItem([later, head], NOW)).toEqual({ due: null, wakeInMs: 7000 });
  });

  it('failed and done items never block the queue', () => {
    const failed = item({ clientActionId: 'ffffffff', state: 'failed', createdAt: NOW - 9000 });
    const done = item({ clientActionId: 'dddddddd', state: 'done', createdAt: NOW - 8000 });
    const next = item({ clientActionId: 'nnnnnnnn', createdAt: NOW - 1000 });
    expect(nextOutboxItem([failed, done, next], NOW).due?.clientActionId).toBe('nnnnnnnn');
    expect(nextOutboxItem([failed, done], NOW)).toEqual({ due: null, wakeInMs: null });
  });

  it('a transient failure backs off and keeps the item queued', () => {
    const after = afterSyncFailure(item({ attempts: 2 }), { status: 0, code: 'NETWORK', message: 'offline' }, NOW);
    expect(after).toMatchObject({ state: 'queued', attempts: 3, nextAttemptAt: NOW + 30_000, lastError: { code: 'NETWORK' } });
  });

  it('an expired session retries after a minute', () => {
    expect(afterSyncFailure(item(), { status: 401, code: 'UNAUTHORIZED', message: '' }, NOW)).toMatchObject({ state: 'queued', nextAttemptAt: NOW + 60_000 });
  });

  it('a refusal moves the item to failed with the reason', () => {
    const after = afterSyncFailure(item(), { status: 400, code: 'OTP_INVALID', message: 'Invalid code' }, NOW);
    expect(after).toMatchObject({ state: 'failed', attempts: 1, lastError: { code: 'OTP_INVALID' } });
    expect(summarizeOutbox([after, item()])).toEqual({ waiting: 1, failed: 1, syncing: false, total: 2 });
  });

  it('manual retry, wake-up and crash recovery', () => {
    const failed = item({ state: 'failed', attempts: 4, lastError: { status: 400, code: 'OTP_INVALID', message: '' } });
    expect(retryNow(failed, NOW + 10)).toMatchObject({ state: 'queued', attempts: 0, lastError: null, nextAttemptAt: NOW + 10 });
    expect(wakeQueued([item({ nextAttemptAt: NOW + 60_000 }), failed], NOW).map((i) => i.nextAttemptAt)).toEqual([NOW, failed.nextAttemptAt]);
    expect(recoverInterrupted([item({ state: 'syncing' })])[0].state).toBe('queued');
    expect(summarizeOutbox([item({ state: 'syncing' })])).toMatchObject({ waiting: 1, syncing: true });
  });
});
