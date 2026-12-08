import { and, eq, inArray, like } from 'drizzle-orm';
import { auditLogs, errorEvents, jobLocks, notifications } from '../src/db/schema';
import { ErrorEventsService, scrubPath, scrubText, scrubValue } from '../src/modules/security/error-events.service';
import { StatusService } from '../src/modules/status/status.service';
import { createTestApp, type TestContext } from './helpers';
import { setSecurity, userIdOf } from './security-factories';

const API = '/api/v1';

describe('Security — error alerts (e2e)', () => {
  let t: TestContext;
  let svc: ErrorEventsService;
  let adminId: string;

  const alertsFor = (template: string) =>
    t.db.select().from(notifications).where(and(eq(notifications.userId, adminId), eq(notifications.template, template), eq(notifications.channel, 'IN_APP')));

  /** The interceptor stores asynchronously (it must not delay the response). */
  async function eventually<T>(fn: () => Promise<T | undefined | null>, ms = 3000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  beforeAll(async () => {
    t = await createTestApp();
    svc = t.app.get(ErrorEventsService);
    adminId = await userIdOf(t, 'admin');
    await t.db.delete(errorEvents);
    await t.db.delete(notifications).where(like(notifications.template, 'security_error_%'));
    await setSecurity(t, { errorAlertThreshold: 3, errorAlertWindowMinutes: 10 });
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await t.db.delete(errorEvents);
    await t.db.delete(jobLocks).where(like(jobLocks.name, 'test.%'));
    await setSecurity(t, { errorAlertThreshold: 10, errorAlertWindowMinutes: 10 });
    await t.close();
  });

  it('scrubs secrets from text, URLs and context', () => {
    expect(scrubText('auth Bearer eyJhbGciOi.abc.def failed for gt_live_abcdef123 phone +201001234567 mail a.b@x.com')).toBe(
      'auth Bearer [redacted] failed for gt_live_[redacted] phone [number] mail [email]',
    );
    expect(scrubPath('/api/v1/x?token=abc&page=2&apiKey=zzz')).toBe('/api/v1/x?token=[redacted]&page=2&apiKey=[redacted]');
    expect(scrubValue({ password: 'p', nested: { otpCode: '1234', name: 'ok' }, list: ['Bearer abc'] })).toEqual({
      password: '[redacted]', nested: { otpCode: '[redacted]', name: 'ok' }, list: ['Bearer [redacted]'],
    });
  });

  it('records an unhandled 5xx once per fingerprint, counts repeats and strips secrets', async () => {
    const spy = jest.spyOn(t.app.get(StatusService), 'publicStatus').mockRejectedValue(new Error('pool exploded for Bearer abc.def.ghi user 42'));
    const r1 = await t.http().get(`${API}/status?token=s3cr3t&page=2`);
    expect(r1.status).toBe(500);
    expect(r1.body.message).toBe('Internal server error'); // the response is unchanged
    const first = await eventually(async () => (await t.db.select().from(errorEvents).where(eq(errorEvents.kind, 'HTTP')))[0]);
    // Same bug, different numbers in the message → same fingerprint.
    spy.mockRejectedValue(new Error('pool exploded for Bearer xyz user 77'));
    expect((await t.http().get(`${API}/status`)).status).toBe(500);
    const row = await eventually(async () => (await t.db.select().from(errorEvents).where(and(eq(errorEvents.id, first.id), eq(errorEvents.count, 2))))[0]);
    spy.mockRestore();

    expect(await t.db.select({ id: errorEvents.id }).from(errorEvents)).toHaveLength(1);
    expect(row).toMatchObject({ kind: 'HTTP', method: 'GET', statusCode: 500, status: 'OPEN', count: 2, name: 'Error' });
    expect(row.message).toBe('pool exploded for Bearer [redacted] user 77');
    const stored = JSON.stringify(row);
    expect(stored).not.toContain('s3cr3t');
    expect(stored).not.toContain('abc.def.ghi');
    expect(row.lastSeenAt.getTime()).toBeGreaterThanOrEqual(row.firstSeenAt.getTime());

    // The new fingerprint alerted the super admin once (not on the repeat).
    const alerts = await alertsFor('security_error_new');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].data).toMatchObject({ errorEventId: row.id, why: 'NEW' });
  });

  it('does not record 4xx answers', async () => {
    const before = (await t.db.select({ id: errorEvents.id }).from(errorEvents)).length;
    const admin = await t.as('admin');
    expect((await admin.post(`${API}/status/incidents/nope/updates`).send({ status: 'MONITORING', message: 'x y z' })).status).toBe(404);
    expect((await admin.post(`${API}/status/incidents`).send({ title: 'x' })).status).toBe(400);
    await new Promise((r) => setTimeout(r, 200));
    expect((await t.db.select({ id: errorEvents.id }).from(errorEvents)).length).toBe(before);
  });

  it('alerts when one error repeats past the threshold inside the window, once per window', async () => {
    const boom = () => svc.record({ kind: 'HTTP', error: new Error('rate test failure'), method: 'POST', route: '/api/v1/rate/:id', path: '/api/v1/rate/1', statusCode: 500 });
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await boom());
    expect(results.map((r) => r?.alerted)).toEqual(['NEW', null, 'RATE', null, null]);
    expect(await alertsFor('security_error_rate')).toHaveLength(1);

    // A fresh window starts the count again.
    await t.db.update(errorEvents).set({ windowStartedAt: new Date(Date.now() - 11 * 60_000) }).where(eq(errorEvents.id, results[0]!.id));
    expect((await boom())?.alerted).toBeNull();
    expect((await boom())?.alerted).toBeNull();
    expect((await boom())?.alerted).toBe('RATE');
  });

  it('turns failed background jobs into JOB events without double counting', async () => {
    const at = new Date(Date.now() - 5000);
    await t.db.insert(jobLocks).values({ name: 'test.failing', lockedUntil: new Date(0), lastRunAt: at, lastResult: 'error: provider timeout after 30000 ms' });
    expect(await svc.scanFailedJobs()).toBe(1);
    expect(await svc.scanFailedJobs()).toBe(0); // same run, already counted
    const [ev] = await t.db.select().from(errorEvents).where(eq(errorEvents.jobName, 'test.failing'));
    expect(ev).toMatchObject({ kind: 'JOB', name: 'JobFailed', message: 'provider timeout after 30000 ms', count: 1 });

    // The next failed run (different number in the text) is counted on the same row.
    await t.db.update(jobLocks).set({ lastRunAt: new Date(), lastResult: 'error: provider timeout after 31000 ms' }).where(eq(jobLocks.name, 'test.failing'));
    expect(await svc.scanFailedJobs()).toBe(1);
    const [again] = await t.db.select().from(errorEvents).where(eq(errorEvents.jobName, 'test.failing'));
    expect(again.count).toBe(2);

    // A job that recovered is not counted again.
    await t.db.update(jobLocks).set({ lastRunAt: new Date(Date.now() + 1000), lastResult: 'ok' }).where(eq(jobLocks.name, 'test.failing'));
    expect(await svc.scanFailedJobs()).toBe(0);
  });

  it('lets a super admin review, resolve, ignore and reopen errors; a resolved error that comes back re-alerts', async () => {
    const admin = await t.as('admin');
    const list = await admin.get(`${API}/security/errors?status=OPEN`);
    expect(list.status).toBe(200);
    expect(list.body.meta.total).toBeGreaterThanOrEqual(3);
    expect(list.body.counts.OPEN).toBe(list.body.meta.total);
    expect(JSON.stringify(list.body)).not.toContain('fingerprint');
    const job = list.body.data.find((e: any) => e.kind === 'JOB');
    expect((await admin.get(`${API}/security/errors?kind=JOB`)).body.data.map((e: any) => e.id)).toEqual([job.id]);
    expect((await admin.get(`${API}/security/errors?q=provider%20timeout`)).body.data.map((e: any) => e.id)).toEqual([job.id]);

    const detail = await admin.get(`${API}/security/errors/${job.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toHaveProperty('stack');
    expect((await admin.get(`${API}/security/errors/missing`)).status).toBe(404);

    expect((await admin.post(`${API}/security/errors/${job.id}/status`).send({ status: 'DONE' })).status).toBe(400);
    const resolved = await admin.post(`${API}/security/errors/${job.id}/status`).send({ status: 'RESOLVED', note: 'Raised the provider timeout' });
    expect(resolved.status).toBe(200);
    expect(resolved.body).toMatchObject({ status: 'RESOLVED', resolutionNote: 'Raised the provider timeout' });
    expect(resolved.body.resolvedAt).toBeTruthy();
    const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'error_event.resolved'), eq(auditLogs.entityId, job.id)));
    expect(audit).toBeTruthy();

    // It fails again → open again + regression alert.
    await t.db.update(jobLocks).set({ lastRunAt: new Date(Date.now() + 2000), lastResult: 'error: provider timeout after 29000 ms' }).where(eq(jobLocks.name, 'test.failing'));
    expect(await svc.scanFailedJobs()).toBe(1);
    expect((await admin.get(`${API}/security/errors/${job.id}`)).body.status).toBe('OPEN');
    expect(await alertsFor('security_error_regression')).toHaveLength(1);

    // Ignored errors are counted but never alert.
    await admin.post(`${API}/security/errors/${job.id}/status`).send({ status: 'IGNORED' });
    await t.db.update(jobLocks).set({ lastRunAt: new Date(Date.now() + 3000) }).where(eq(jobLocks.name, 'test.failing'));
    await svc.scanFailedJobs();
    const ignored = (await admin.get(`${API}/security/errors/${job.id}`)).body;
    expect(ignored.status).toBe('IGNORED');
    expect(await alertsFor('security_error_regression')).toHaveLength(1);

    const reopened = await admin.post(`${API}/security/errors/${job.id}/status`).send({ status: 'OPEN' });
    expect(reopened.body).toMatchObject({ status: 'OPEN', resolvedAt: null });
  });

  it('keeps the error screens to super admins', async () => {
    for (const who of ['ops', 'finance', 'brandNile', 'hero1'] as const) {
      const c = await t.as(who);
      expect((await c.get(`${API}/security/errors`)).status).toBe(403);
    }
    expect((await t.http().get(`${API}/security/errors`)).status).toBe(401);
    const [any] = await t.db.select({ id: errorEvents.id }).from(errorEvents).limit(1);
    expect((await (await t.as('ops')).post(`${API}/security/errors/${any.id}/status`).send({ status: 'RESOLVED' })).status).toBe(403);
  });

  it('removes only old resolved or ignored errors when pruning', async () => {
    const old = new Date(Date.now() - 91 * 86_400_000);
    const ids = (await t.db.select({ id: errorEvents.id }).from(errorEvents)).map((r) => r.id);
    await t.db.update(errorEvents).set({ lastSeenAt: old }).where(inArray(errorEvents.id, ids));
    await t.db.update(errorEvents).set({ status: 'RESOLVED' }).where(eq(errorEvents.id, ids[0]));
    expect(await svc.prune()).toBe(1);
    expect((await t.db.select({ id: errorEvents.id }).from(errorEvents)).length).toBe(ids.length - 1);
  });
});
