import { and, eq, like } from 'drizzle-orm';
import { auditLogs, jobLocks, notifications, statusDaily, statusIncidents } from '../src/db/schema';
import { cairoToday } from '../src/db/helpers';
import { StatusService } from '../src/modules/status/status.service';
import { createTestApp, type TestContext } from './helpers';
import { setSecurity } from './security-factories';

const API = '/api/v1';

describe('Security — public status page (e2e)', () => {
  let t: TestContext;
  let svc: StatusService;
  const today = cairoToday();
  const dayBefore = (n: number) => new Date(new Date(`${today}T12:00:00Z`).getTime() - n * 86_400_000).toISOString().slice(0, 10);
  const fresh = () => (svc as unknown as { cache: unknown }).cache = null;

  beforeAll(async () => {
    t = await createTestApp();
    svc = t.app.get(StatusService);
    await t.db.delete(statusDaily);
    await t.db.delete(statusIncidents);
    await t.db.delete(jobLocks).where(like(jobLocks.name, 'test.%'));
    // Jobs that ran a moment ago, so the jobs component is healthy.
    await t.db.update(jobLocks).set({ lastRunAt: new Date(), lastResult: 'ok' });
    await t.db.insert(jobLocks).values({ name: 'status.sample', lockedUntil: new Date(0), lastRunAt: new Date(), lastResult: 'ok' }).onDuplicateKeyUpdate({ set: { lastRunAt: new Date(), lastResult: 'ok' } });
  });
  afterAll(async () => {
    await t.db.delete(statusDaily);
    await t.db.delete(statusIncidents);
    await t.db.delete(notifications).where(eq(notifications.template, 'status_test'));
    await setSecurity(t, { statusGapsAsDowntime: true });
    await t.close();
  });

  it('serves a public payload with four components and 90-day bars, without internal details', async () => {
    fresh();
    const res = await t.http().get(`${API}/status`);
    expect(res.status).toBe(200);
    // Other spec files may leave failed notifications behind; overall is the worst component.
    const rank = { ok: 0, degraded: 1, down: 2 } as Record<string, number>;
    expect(rank[res.body.overall]).toBe(Math.max(...res.body.components.map((c: any) => rank[c.state])));
    expect(res.body.components.map((c: any) => c.id)).toEqual(['api', 'database', 'jobs', 'notifications']);
    for (const c of res.body.components) {
      expect(c.days).toHaveLength(90);
      expect(c.days[89].day).toBe(today);
    }
    const db = res.body.components.find((c: any) => c.id === 'database');
    expect(db.state).toBe('ok');
    expect(typeof db.detail.latencyMs).toBe('number');
    const jobs = res.body.components.find((c: any) => c.id === 'jobs');
    expect(jobs.detail.lastRunSecondsAgo).toBeLessThan(60);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('console'); // provider names stay internal
    expect(text).not.toContain('internal');
  });

  it('marks notifications degraded when a channel mostly fails, and jobs down when nothing ran', async () => {
    // Other spec files may have sent SMS in the last hour: fail more than they sent.
    const before = ((await svc.checks()).find((c) => c.component === 'notifications')!.internal as any).channels.SMS as { sent: number; failed: number };
    const n = Math.max(6, before.sent - before.failed + 1);
    try {
      await t.db.insert(notifications).values(
        Array.from({ length: n }, () => ({ channel: 'SMS' as const, recipient: '+201000000999', template: 'status_test', body: 'x', status: 'FAILED' as const, error: 'gateway 503' })),
      );
      await t.db.update(jobLocks).set({ lastRunAt: new Date(Date.now() - 3_600_000) });
      const checks = await svc.checks();
      const notif = checks.find((c) => c.component === 'notifications')!;
      expect(notif.state).toBe('degraded');
      expect(notif.detail.sms).toBe(before.sent === 0 ? 'down' : 'degraded');
      expect((notif.internal as any).channels.SMS).toMatchObject({ provider: 'console', sandbox: true, failed: before.failed + n, sent: before.sent });
      expect(checks.find((c) => c.component === 'jobs')!.state).toBe('down');
    } finally {
      await t.db.delete(notifications).where(eq(notifications.template, 'status_test'));
      await t.db.update(jobLocks).set({ lastRunAt: new Date() });
    }
  });

  it('samples into daily rows and turns them into uptime, with gaps as downtime when set', async () => {
    await t.db.delete(statusDaily);
    expect(await svc.sample()).toContain('database ok');
    await svc.sample();
    const rows = await t.db.select().from(statusDaily).where(and(eq(statusDaily.day, today), eq(statusDaily.component, 'database')));
    expect(rows[0]).toMatchObject({ ok: 2, degraded: 0, down: 0 });

    // History: 3 days ago is the first day; 2 days ago was complete; yesterday the app was off for half the day.
    await t.db.insert(statusDaily).values([
      { day: dayBefore(3), component: 'api', ok: 10, degraded: 0, down: 0 },
      { day: dayBefore(2), component: 'api', ok: 288, degraded: 0, down: 0 },
      { day: dayBefore(1), component: 'api', ok: 144, degraded: 0, down: 0 },
      { day: dayBefore(1), component: 'database', ok: 140, degraded: 0, down: 4 },
    ]);
    const h = await svc.history();
    const api = h.api.days;
    expect(api[85]).toMatchObject({ state: 'none', uptime: null }); // before the first sample
    expect(api[86]).toMatchObject({ day: dayBefore(3), state: 'ok', uptime: 1, missing: 0 }); // first day: no gaps counted
    expect(api[87]).toMatchObject({ day: dayBefore(2), state: 'ok', uptime: 1 });
    expect(api[88]).toMatchObject({ day: dayBefore(1), state: 'down', uptime: 0.5, missing: 144 });
    expect(h.database.days[88]).toMatchObject({ uptime: 0.48611, state: 'down' });
    expect(h.api.uptime).toBeGreaterThan(0.5);
    expect(h.api.uptime).toBeLessThan(1);

    await setSecurity(t, { statusGapsAsDowntime: false });
    const h2 = await svc.history();
    expect(h2.api.days[88]).toMatchObject({ state: 'ok', uptime: 1, missing: 0 });
    expect(h2.database.days[88].state).toBe('degraded'); // 4 down samples of 144
    await setSecurity(t, { statusGapsAsDowntime: true });
  });

  it('lets ops post, update and resolve incidents that show on the public page', async () => {
    const admin = await t.as('admin');
    fresh();
    const baseline = (await t.http().get(`${API}/status`)).body.overall;
    expect(baseline).not.toBe('down');
    expect((await admin.post(`${API}/status/incidents`).send({ title: 'Slow', impact: 'HUGE', components: ['api'], message: 'Looking' })).status).toBe(400);
    expect((await admin.post(`${API}/status/incidents`).send({ title: 'Slow', impact: 'MINOR', components: [], message: 'Looking' })).status).toBe(400);
    expect((await admin.post(`${API}/status/incidents`).send({ title: 'Slow', impact: 'MINOR', components: ['printer'], message: 'Looking' })).status).toBe(400);

    const created = await admin.post(`${API}/status/incidents`).send({
      title: 'SMS codes are delayed', titleAr: 'رسايل الكود متأخرة', impact: 'MAJOR', components: ['notifications'], message: 'The SMS gateway is slow; we are on it.',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'INVESTIGATING', impact: 'MAJOR', resolvedAt: null });
    expect(created.body.updates).toHaveLength(1);
    expect(created.body.updates[0].messageAr).toBe('The SMS gateway is slow; we are on it.'); // falls back to English

    let pub = (await t.http().get(`${API}/status`)).body;
    expect(pub.overall).toBe('degraded');
    expect(pub.components.find((c: any) => c.id === 'notifications').state).toBe('degraded');
    expect(pub.incidents[0]).toMatchObject({ id: created.body.id, title: 'SMS codes are delayed', titleAr: 'رسايل الكود متأخرة' });
    expect(pub.incidents[0].updates[0]).not.toHaveProperty('byName'); // staff names stay internal

    const upd = await admin.post(`${API}/status/incidents/${created.body.id}/updates`).send({ status: 'MONITORING', message: 'Switched to the backup gateway.', messageAr: 'حوّلنا على البوابة الاحتياطية.' });
    expect(upd.status).toBe(200);
    expect(upd.body.status).toBe('MONITORING');
    const resolved = await admin.post(`${API}/status/incidents/${created.body.id}/updates`).send({ status: 'RESOLVED', message: 'All codes are going out on time.' });
    expect(resolved.body.resolvedAt).toBeTruthy();
    expect((await admin.post(`${API}/status/incidents/${created.body.id}/updates`).send({ status: 'MONITORING', message: 'again' })).body.code).toBe('INCIDENT_RESOLVED');

    pub = (await t.http().get(`${API}/status`)).body;
    expect(pub.overall).toBe(baseline);
    expect(pub.incidents[0].updates.map((u: any) => u.status)).toEqual(['RESOLVED', 'MONITORING', 'INVESTIGATING']); // newest first

    const critical = await admin.post(`${API}/status/incidents`).send({ title: 'Database outage', impact: 'CRITICAL', components: ['database', 'api'], message: 'Hosting provider incident.' });
    pub = (await t.http().get(`${API}/status`)).body;
    expect(pub.overall).toBe('down');
    const list = await admin.get(`${API}/status/incidents`);
    expect(list.body.data[0].id).toBe(critical.body.id); // open first
    expect(list.body.meta.total).toBe(2);

    expect((await admin.delete(`${API}/status/incidents/${critical.body.id}`)).status).toBe(200);
    const actions = (await t.db.select({ action: auditLogs.action }).from(auditLogs).where(like(auditLogs.action, 'status_incident.%'))).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['status_incident.create', 'status_incident.update', 'status_incident.resolve', 'status_incident.delete']));
  });

  it('keeps incident management and details to super admins', async () => {
    expect((await t.http().post(`${API}/status/incidents`).send({})).status).toBe(401);
    expect((await t.http().get(`${API}/status/details`)).status).toBe(401);
    for (const who of ['ops', 'support', 'brandNile', 'hero1'] as const) {
      const c = await t.as(who);
      expect((await c.post(`${API}/status/incidents`).send({ title: 'x y z', impact: 'MINOR', components: ['api'], message: 'x y z' })).status).toBe(403);
      expect((await c.get(`${API}/status/details`)).status).toBe(403);
    }
    const details = await (await t.as('admin')).get(`${API}/status/details`);
    expect(details.status).toBe(200);
    expect(details.body.checks.find((c: any) => c.component === 'notifications').internal.channels.EMAIL.provider).toBe('console');
  });
});
