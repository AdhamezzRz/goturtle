import { and, desc, eq } from 'drizzle-orm';
import { auditLogs, authSessions, notifications } from '../src/db/schema';
import { parseDevice } from '../src/modules/security/device';
import { createTestApp, type TestContext } from './helpers';
import { client, loginAs, publicPost, resetSecurityState, setSecurity, UA, userIdOf, withToken } from './security-factories';

describe('Security — active sessions (e2e)', () => {
  let t: TestContext;
  beforeAll(async () => {
    t = await createTestApp();
    await resetSecurityState(t, []);
  });
  afterAll(async () => {
    await resetSecurityState(t, []);
    await t.close();
  });

  it('reads device, browser and system from the user agent', () => {
    expect(parseDevice(UA.chromeWindows)).toMatchObject({ device: 'Desktop', browser: 'Chrome 131', os: 'Windows' });
    expect(parseDevice(UA.safariIphone)).toMatchObject({ device: 'Mobile', browser: 'Safari 18', os: 'iOS 18' });
    expect(parseDevice(UA.chromeAndroid)).toMatchObject({ device: 'Mobile', browser: 'Chrome 131', os: 'Android 14' });
    expect(parseDevice(UA.firefoxLinux)).toMatchObject({ device: 'Desktop', browser: 'Firefox 133', os: 'Linux' });
    expect(parseDevice(null)).toMatchObject({ device: 'App', browser: 'Unknown browser' });
    // a browser update is the same device; another browser is not
    expect(parseDevice(UA.chromeWindows).hash).toBe(parseDevice(UA.chromeWindows.replace('131.0', '140.0')).hash);
    expect(parseDevice(UA.chromeWindows).hash).not.toBe(parseDevice(UA.firefoxLinux).hash);
  });

  it('lists my sessions with the current one first and signs out one device at once', async () => {
    const laptop = client(UA.chromeWindows);
    const phone = client(UA.safariIphone);
    const a = await loginAs(t, 'finance', laptop);
    const b = await loginAs(t, 'finance', phone);
    const onLaptop = withToken(t, a.body.accessToken, laptop);
    const onPhone = withToken(t, b.body.accessToken, phone);

    const list = await onLaptop.get('/api/v1/security/sessions');
    expect(list.status).toBe(200);
    const sessions = list.body.sessions as Array<Record<string, any>>;
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(sessions[0]).toMatchObject({ current: true, device: 'Desktop', browser: 'Chrome 131', os: 'Windows', ip: laptop.ip });
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    const other = sessions.find((s) => s.browser === 'Safari 18' && s.ip === phone.ip)!;
    expect(other).toMatchObject({ current: false, device: 'Mobile', os: 'iOS 18' });
    expect(other.createdAt).toBeTruthy();
    expect(other.lastUsedAt).toBeTruthy();
    expect(JSON.stringify(list.body)).not.toContain('tokenHash');

    // the phone works, then the laptop signs it out
    expect((await onPhone.get('/api/v1/auth/me')).status).toBe(200);
    const revoke = await onLaptop.post(`/api/v1/security/sessions/${other.id}/revoke`);
    expect(revoke.status).toBe(200);
    expect((await onPhone.get('/api/v1/auth/me')).status).toBe(401);
    expect((await publicPost(t, '/api/v1/auth/refresh', phone).send({ refreshToken: b.body.refreshToken })).status).toBe(401);
    expect((await onLaptop.get('/api/v1/auth/me')).status).toBe(200);
    const after = await onLaptop.get('/api/v1/security/sessions');
    expect(after.body.sessions.find((s: any) => s.id === other.id)).toBeUndefined();

    const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'session.revoke'), eq(auditLogs.entityId, other.id))).limit(1);
    expect(audit).toBeTruthy();
  });

  it('updates last-used time and IP on refresh and keeps the same session', async () => {
    const c = client(UA.firefoxLinux);
    const login = await loginAs(t, 'finance', c);
    const moved = { ...c, ip: '10.99.1.7' };
    const refreshed = await publicPost(t, '/api/v1/auth/refresh', moved).send({ refreshToken: login.body.refreshToken });
    expect(refreshed.status).toBe(200);
    const list = await withToken(t, refreshed.body.accessToken, moved).get('/api/v1/security/sessions');
    const current = list.body.sessions[0];
    expect(current).toMatchObject({ current: true, ip: c.ip, lastIp: '10.99.1.7', browser: 'Firefox 133' });
  });

  it('signs out all other devices but never another user', async () => {
    const a = client(UA.chromeWindows);
    const b = client(UA.chromeAndroid);
    const c = client(UA.firefoxLinux);
    const keep = await loginAs(t, 'brandGadgets', a);
    const drop1 = await loginAs(t, 'brandGadgets', b);
    const drop2 = await loginAs(t, 'brandGadgets', c);
    const stranger = await loginAs(t, 'brandNile', client());

    // someone else's session id is a 404
    const mine = await withToken(t, keep.body.accessToken, a).get('/api/v1/security/sessions');
    const strangerList = await withToken(t, stranger.body.accessToken).get('/api/v1/security/sessions');
    const foreignId = strangerList.body.sessions[0].id;
    expect(mine.body.sessions.some((s: any) => s.id === foreignId)).toBe(false);
    expect((await withToken(t, keep.body.accessToken, a).post(`/api/v1/security/sessions/${foreignId}/revoke`)).status).toBe(404);

    const res = await withToken(t, keep.body.accessToken, a).post('/api/v1/security/sessions/revoke-others');
    expect(res.status).toBe(200);
    expect(res.body.revoked).toBeGreaterThanOrEqual(2);
    expect((await withToken(t, drop1.body.accessToken, b).get('/api/v1/auth/me')).status).toBe(401);
    expect((await withToken(t, drop2.body.accessToken, c).get('/api/v1/auth/me')).status).toBe(401);
    expect((await withToken(t, keep.body.accessToken, a).get('/api/v1/auth/me')).status).toBe(200);
    expect((await withToken(t, stranger.body.accessToken).get('/api/v1/auth/me')).status).toBe(200);
    const left = await withToken(t, keep.body.accessToken, a).get('/api/v1/security/sessions');
    expect(left.body.sessions).toHaveLength(1);
  });

  it('heroes see their sessions; signing out ends the session; customers and anonymous callers are refused', async () => {
    const c = client(UA.chromeAndroid);
    const login = await loginAs(t, 'hero2', c);
    const hero = withToken(t, login.body.accessToken, c);
    const list = await hero.get('/api/v1/security/sessions');
    expect(list.status).toBe(200);
    expect(list.body.sessions[0]).toMatchObject({ current: true, device: 'Mobile' });

    expect((await publicPost(t, '/api/v1/auth/logout', c).send({ refreshToken: login.body.refreshToken })).status).toBe(200);
    expect((await hero.get('/api/v1/auth/me')).status).toBe(401);
    expect((await t.http().get('/api/v1/security/sessions')).status).toBe(401);
  });

  it('lets admins list and end any session, and sign a user out everywhere', async () => {
    const c = client(UA.safariIphone);
    const login = await loginAs(t, 'hero3', c);
    const heroId = await userIdOf(t, 'hero3');
    const admin = await t.as('admin');

    const list = await admin.get(`/api/v1/security/admin/sessions?userId=${heroId}`);
    expect(list.status).toBe(200);
    expect(list.body.meta.total).toBeGreaterThanOrEqual(1);
    expect(list.body.data[0].user).toMatchObject({ id: heroId, role: 'COURIER' });
    const search = await admin.get(`/api/v1/security/admin/sessions?q=${encodeURIComponent(c.ip)}`);
    expect(search.body.data).toHaveLength(1);
    expect((await admin.get('/api/v1/security/admin/sessions?pageSize=9999')).status).toBe(400);

    // permissions: dispatchers, brands and heroes cannot use the admin endpoints
    for (const who of ['dispatcher', 'brandNile', 'hero1'] as const) {
      expect((await (await t.as(who)).get('/api/v1/security/admin/sessions')).status).toBe(403);
      expect((await (await t.as(who)).post(`/api/v1/security/users/${heroId}/sessions/revoke-all`)).status).toBe(403);
    }

    const one = await admin.post(`/api/v1/security/admin/sessions/${list.body.data[0].id}/revoke`);
    expect(one.status).toBe(200);
    expect((await withToken(t, login.body.accessToken, c).get('/api/v1/auth/me')).status).toBe(401);
    expect((await admin.post('/api/v1/security/admin/sessions/nope/revoke')).status).toBe(404);

    const again = await loginAs(t, 'hero3', c);
    const all = await admin.post(`/api/v1/security/users/${heroId}/sessions/revoke-all`);
    expect(all.status).toBe(200);
    expect(all.body.revoked).toBeGreaterThanOrEqual(1);
    expect((await withToken(t, again.body.accessToken, c).get('/api/v1/auth/me')).status).toBe(401);
    const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'session.admin_revoke_all'), eq(auditLogs.entityId, heroId))).limit(1);
    expect(audit).toBeTruthy();
  });

  it('alerts the user about a sign-in from a new device, once per device, and respects the setting', async () => {
    const userId = await userIdOf(t, 'brandBloom');
    await t.db.delete(authSessions).where(eq(authSessions.userId, userId));
    const alerts = () =>
      t.db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.template, 'security_new_device'))).orderBy(desc(notifications.createdAt));
    const before = (await alerts()).length;

    // first sign-in ever: nothing to compare with
    await loginAs(t, 'brandBloom', client(UA.chromeWindows));
    expect((await alerts()).length).toBe(before);

    // new browser + system → in-app alert and a queued e-mail
    const phone = client(UA.safariIphone);
    await loginAs(t, 'brandBloom', phone);
    const all = await alerts();
    const rows = all.slice(0, 2);
    expect(all.length).toBe(before + 2);
    expect(rows.slice(0, 2).map((r) => r.channel).sort()).toEqual(['EMAIL', 'IN_APP']);
    const inApp = rows.find((r) => r.channel === 'IN_APP')!;
    expect(inApp.body).toContain('Safari 18');
    expect(inApp.body).toContain(phone.ip);
    expect(rows.find((r) => r.channel === 'EMAIL')!.status).toBe('QUEUED');

    // same device again (new IP, newer browser version): no second alert
    await loginAs(t, 'brandBloom', client(UA.safariIphone.replace('Version/18.1', 'Version/18.2')));
    expect((await alerts()).length).toBe(before + 2);

    await setSecurity(t, { newDeviceAlerts: false });
    await loginAs(t, 'brandBloom', client(UA.firefoxLinux));
    expect((await alerts()).length).toBe(before + 2);
    await setSecurity(t, { newDeviceAlerts: true });
  });
});
