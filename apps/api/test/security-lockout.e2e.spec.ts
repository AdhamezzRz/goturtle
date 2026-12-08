import { and, desc, eq } from 'drizzle-orm';
import { auditLogs, loginAttempts, loginLocks } from '../src/db/schema';
import { ACCOUNTS, createTestApp, DEMO_PASSWORD, type TestContext } from './helpers';
import { client, loginAs, loginRaw, publicPost, resetSecurityState, setSecurity, userIdOf } from './security-factories';

describe('Security — sign-in lockout (e2e)', () => {
  let t: TestContext;
  beforeAll(async () => {
    t = await createTestApp();
    await resetSecurityState(t, []);
    await setSecurity(t, { lockoutThreshold: 3, lockoutWindowMinutes: 15, lockoutMinutes: 10, ipLockoutThreshold: 0 });
  });
  afterAll(async () => {
    await resetSecurityState(t, []);
    await t.close();
  });

  const phone = ACCOUNTS.support.identifier;

  it('locks the account at the threshold, says for how long and refuses even the right password', async () => {
    const first = await loginRaw(t, phone, 'wrong-password-1');
    expect(first.status).toBe(401);
    expect(first.body.code).toBe('INVALID_CREDENTIALS');
    expect(first.body.details).toEqual({ attemptsLeft: 2 });
    expect((await loginRaw(t, phone, 'wrong-password-2')).body.details).toEqual({ attemptsLeft: 1 });

    const third = await loginRaw(t, phone, 'wrong-password-3');
    expect(third.status).toBe(429);
    expect(third.body.code).toBe('ACCOUNT_LOCKED');
    expect(third.body.details.scope).toBe('ACCOUNT');
    expect(third.body.details.retryAfterSeconds).toBeGreaterThan(9 * 60);
    expect(third.body.details.retryAfterSeconds).toBeLessThanOrEqual(10 * 60);
    expect(third.body.message).toContain('10 minutes');

    // locked for everyone, from any address, with the right password too
    const right = await loginAs(t, 'support', client());
    expect(right.status).toBe(429);
    expect(right.body.code).toBe('ACCOUNT_LOCKED');
    // other accounts are not affected
    expect((await loginAs(t, 'finance', client())).status).toBe(200);

    const userId = await userIdOf(t, 'support');
    const [audit] = await t.db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.lockout')).orderBy(desc(auditLogs.createdAt)).limit(1);
    expect(audit.after).toMatchObject({ scope: 'ACCOUNT', userId, level: 1, reason: 'BAD_PASSWORD' });
    const attempts = await t.db.select().from(loginAttempts).where(eq(loginAttempts.userId, userId)).orderBy(desc(loginAttempts.createdAt)).limit(4);
    expect(attempts.map((a) => a.reason)).toEqual(expect.arrayContaining(['LOCKED', 'BAD_PASSWORD']));
  });

  it('shows locks to admins only and unlocks with an audit entry', async () => {
    for (const who of ['dispatcher', 'brandNile', 'hero1'] as const) {
      expect((await (await t.as(who)).get('/api/v1/security/lockouts')).status).toBe(403);
    }
    const admin = await t.as('admin');
    const overview = await admin.get('/api/v1/security/lockouts');
    expect(overview.status).toBe(200);
    const lock = overview.body.locks.find((l: any) => l.user?.phone === phone);
    expect(lock).toMatchObject({ scope: 'ACCOUNT', locked: true, level: 1 });
    expect(new Date(lock.lockedUntil).getTime()).toBeGreaterThan(Date.now());
    expect(overview.body.recentFailures.length).toBeGreaterThanOrEqual(3);
    expect(overview.body.recentFailures[0]).toHaveProperty('ip');

    expect((await (await t.as('dispatcher')).post(`/api/v1/security/lockouts/${lock.id}/unlock`)).status).toBe(403);
    const unlock = await admin.post(`/api/v1/security/lockouts/${lock.id}/unlock`);
    expect(unlock.status).toBe(200);
    expect((await admin.post(`/api/v1/security/lockouts/${lock.id}/unlock`)).status).toBe(404);
    const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'auth.unlock'), eq(auditLogs.entityId, lock.id))).limit(1);
    expect(audit).toBeTruthy();

    expect((await loginAs(t, 'support', client())).status).toBe(200);
  });

  it('doubles the lock every time and resets after a successful sign-in', async () => {
    const userId = await userIdOf(t, 'support');
    const lockNow = async () => {
      let last;
      for (let i = 0; i < 3; i++) last = await loginRaw(t, phone, `still-wrong-${i}`);
      return last!;
    };
    const expire = () => t.db.update(loginLocks).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(loginLocks.subject, userId));

    const one = await lockNow();
    expect(one.status).toBe(429);
    expect(one.body.details.retryAfterSeconds).toBeLessThanOrEqual(600);
    await expire();
    const two = await lockNow();
    expect(two.body.details.retryAfterSeconds).toBeGreaterThan(19 * 60);
    expect(two.body.details.retryAfterSeconds).toBeLessThanOrEqual(20 * 60);
    await expire();
    const three = await lockNow();
    expect(three.body.details.retryAfterSeconds).toBeGreaterThan(39 * 60);

    await expire();
    expect((await loginAs(t, 'support', client())).status).toBe(200);
    expect(await t.db.select().from(loginLocks).where(eq(loginLocks.subject, userId))).toHaveLength(0);
    // counter starts again after the success
    expect((await loginRaw(t, phone, 'wrong-again')).body.details).toEqual({ attemptsLeft: 2 });
    expect((await loginAs(t, 'support', client())).status).toBe(200);
  });

  it('treats unknown accounts the same way, so a lock does not reveal whether an account exists', async () => {
    const ghost = 'nobody@example.com';
    expect((await loginRaw(t, ghost, 'whatever-1')).status).toBe(401);
    expect((await loginRaw(t, ghost, 'whatever-2')).status).toBe(401);
    const third = await loginRaw(t, ghost, 'whatever-3');
    expect(third.status).toBe(429);
    expect(third.body.code).toBe('ACCOUNT_LOCKED');
    expect((await loginRaw(t, ghost, 'whatever-4')).status).toBe(429);
  });

  it('a password reset by SMS lifts the lock', async () => {
    for (let i = 0; i < 3; i++) await loginRaw(t, phone, `nope-nope-${i}`);
    expect((await loginAs(t, 'support', client())).status).toBe(429);
    const c = client();
    const forgot = await publicPost(t, '/api/v1/auth/password/forgot', c).send({ phone });
    expect(forgot.body.devCode).toBeTruthy();
    const reset = await publicPost(t, '/api/v1/auth/password/reset', c).send({ phone, code: forgot.body.devCode, newPassword: DEMO_PASSWORD });
    expect(reset.status).toBe(200);
    expect((await loginAs(t, 'support', client())).status).toBe(200);
  });

  it('locks an IP address that keeps failing across accounts, without touching other addresses', async () => {
    await setSecurity(t, { lockoutThreshold: 0, ipLockoutThreshold: 4 });
    const attacker = client();
    for (let i = 0; i < 3; i++) {
      const res = await loginRaw(t, `+2011100000${20 + i}`, 'spray-password', attacker);
      expect(res.status).toBe(401);
      expect(res.body.details).toBeUndefined();
    }
    const fourth = await loginRaw(t, '+201110000030', 'spray-password', attacker);
    expect(fourth.status).toBe(429);
    expect(fourth.body.details.scope).toBe('IP');
    // the right password from that address is refused, another address is fine
    expect((await loginAs(t, 'finance', attacker)).status).toBe(429);
    expect((await loginAs(t, 'finance', client())).status).toBe(200);

    const admin = await t.as('admin');
    const overview = await admin.get('/api/v1/security/lockouts');
    const lock = overview.body.locks.find((l: any) => l.scope === 'IP' && l.label === attacker.ip);
    expect(lock.locked).toBe(true);
    expect((await admin.post(`/api/v1/security/lockouts/${lock.id}/unlock`)).status).toBe(200);
    expect((await loginAs(t, 'finance', attacker)).status).toBe(200);
  });

  it('never locks when the threshold is 0 and validates the settings', async () => {
    await setSecurity(t, { lockoutThreshold: 0, ipLockoutThreshold: 0 });
    const c = client();
    for (let i = 0; i < 6; i++) expect((await loginRaw(t, ACCOUNTS.hub.identifier, `bad-password-${i}`, c)).status).toBe(401);
    expect((await loginAs(t, 'hub', client())).status).toBe(200);

    const admin = await t.as('admin');
    const bad = await admin.put('/api/v1/settings/security').send({ value: { lockoutThreshold: -1 } });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_SETTING');
  });
});
