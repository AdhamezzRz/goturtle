import { and, desc, eq } from 'drizzle-orm';
import { auditLogs, authSessions, userTwoFactor } from '../src/db/schema';
import { base32Decode, base32Encode, hotp, totp, verifyTotp } from '../src/modules/security/totp';
import { createTestApp, DEMO_PASSWORD, type TestContext } from './helpers';
import { client, codeFor, loginAs, publicPost, resetSecurityState, setSecurity, UA, userIdOf, withToken } from './security-factories';

describe('Security — two-step login (e2e)', () => {
  let t: TestContext;
  beforeAll(async () => {
    t = await createTestApp();
    await resetSecurityState(t, ['support', 'hub', 'brandBloom', 'hero4']);
  });
  afterAll(async () => {
    await resetSecurityState(t, ['support', 'hub', 'brandBloom', 'hero4']);
    await t.close();
  });

  describe('TOTP (RFC 6238)', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));

    it('matches the RFC test vectors', () => {
      expect(hotp(Buffer.from('12345678901234567890'), 1, 8)).toBe('94287082');
      expect(totp(secret, 59_000)).toBe('287082');
      expect(totp(secret, 1_111_111_109_000)).toBe('081804');
      expect(totp(secret, 20_000_000_000_000)).toBe('353130');
    });

    it('round-trips base32 and accepts one step of clock drift only', () => {
      expect(base32Decode(base32Encode(Buffer.from('hello turtle!')))).toEqual(Buffer.from('hello turtle!'));
      const at = 1_700_000_000_000;
      expect(verifyTotp(secret, totp(secret, at), { atMs: at })).not.toBeNull();
      expect(verifyTotp(secret, totp(secret, at - 30_000), { atMs: at })).not.toBeNull();
      expect(verifyTotp(secret, totp(secret, at - 90_000), { atMs: at })).toBeNull();
      expect(verifyTotp(secret, 'abcdef', { atMs: at })).toBeNull();
      // a step that was already used cannot be replayed
      const step = verifyTotp(secret, totp(secret, at), { atMs: at })!;
      expect(verifyTotp(secret, totp(secret, at), { atMs: at, afterStep: step })).toBeNull();
    });
  });

  describe('enrolment and sign-in', () => {
    const laptop = client(UA.chromeWindows);
    let token: string;
    let secret: string;
    let recoveryCodes: string[];

    it('enrols with a secret, a wrong code is refused, a right one returns 10 recovery codes', async () => {
      const login = await loginAs(t, 'support', laptop);
      expect(login.status).toBe(200);
      token = login.body.accessToken;
      const me = withToken(t, token, laptop);

      expect((await me.get('/api/v1/security/two-factor')).body).toMatchObject({ enabled: false, required: false, recoveryCodesLeft: 0 });

      const setup = await me.post('/api/v1/security/two-factor/setup').send({});
      expect(setup.status).toBe(200);
      secret = setup.body.secret;
      expect(secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(setup.body.otpauthUrl).toContain(`otpauth://totp/`);
      expect(setup.body.otpauthUrl).toContain(`secret=${secret}`);

      const wrong = await me.post('/api/v1/security/two-factor/enable').send({ code: '000000' });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('TWO_FACTOR_INVALID');
      expect((await me.post('/api/v1/security/two-factor/enable').send({})).status).toBe(400);

      const enable = await me.post('/api/v1/security/two-factor/enable').send({ code: codeFor(secret) });
      expect(enable.status).toBe(200);
      recoveryCodes = enable.body.recoveryCodes;
      expect(recoveryCodes).toHaveLength(10);
      expect(new Set(recoveryCodes).size).toBe(10);
      expect((await me.get('/api/v1/security/two-factor')).body).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });

      // already on → a second setup is refused
      expect((await me.post('/api/v1/security/two-factor/setup').send({})).body.code).toBe('TWO_FACTOR_ALREADY_ENABLED');
    });

    it('stores the secret encrypted and only hashes of the recovery codes', async () => {
      const [row] = await t.db.select().from(userTwoFactor).where(eq(userTwoFactor.userId, await userIdOf(t, 'support')));
      expect(row.secret.startsWith('v1.')).toBe(true);
      expect(row.secret).not.toContain(secret);
      expect(row.recoveryCodes).toHaveLength(10);
      expect(JSON.stringify(row.recoveryCodes)).not.toContain(recoveryCodes[0]);
      const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'two_factor.enable'), eq(auditLogs.entityId, row.userId))).orderBy(desc(auditLogs.createdAt)).limit(1);
      expect(audit).toBeTruthy();
    });

    it('turns the password step into a challenge and opens the session only with a valid code', async () => {
      const phone = client(UA.safariIphone);
      const step1 = await loginAs(t, 'support', phone);
      expect(step1.status).toBe(200);
      expect(step1.body).toMatchObject({ twoFactorRequired: true, setupRequired: false });
      expect(step1.body.accessToken).toBeUndefined();
      expect(step1.body.refreshToken).toBeUndefined();
      const challengeToken = step1.body.challengeToken;

      // the challenge token is not an access token
      expect((await withToken(t, challengeToken, phone).get('/api/v1/auth/me')).status).toBe(401);

      const bad = await publicPost(t, '/api/v1/auth/two-factor/verify', phone).send({ challengeToken, code: '123123' });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('TWO_FACTOR_INVALID');
      expect((await publicPost(t, '/api/v1/auth/two-factor/verify', phone).send({ challengeToken: 'nope', code: '123123' })).body.code).toBe('TWO_FACTOR_CHALLENGE_EXPIRED');
      expect((await publicPost(t, '/api/v1/auth/two-factor/verify', phone).send({ challengeToken })).status).toBe(400);

      const code = codeFor(secret, 1); // the enrolment consumed the current step
      const ok = await publicPost(t, '/api/v1/auth/two-factor/verify', phone).send({ challengeToken, code });
      expect(ok.status).toBe(200);
      expect(ok.body.user.portal).toBe('ops');
      expect(ok.body.usedRecoveryCode).toBe(false);
      expect((await withToken(t, ok.body.accessToken, phone).get('/api/v1/auth/me')).status).toBe(200);

      // the same code cannot be used twice
      const again = await loginAs(t, 'support', phone);
      const replay = await publicPost(t, '/api/v1/auth/two-factor/verify', phone).send({ challengeToken: again.body.challengeToken, code });
      expect(replay.status).toBe(400);

      // the session is marked as verified and can refresh
      const [session] = await t.db.select().from(authSessions).where(eq(authSessions.userId, await userIdOf(t, 'support'))).orderBy(desc(authSessions.createdAt)).limit(1);
      expect(session.twoFactor).toBe(true);
      expect((await publicPost(t, '/api/v1/auth/refresh', phone).send({ refreshToken: ok.body.refreshToken })).status).toBe(200);
    });

    it('accepts each recovery code once', async () => {
      const c = client(UA.firefoxLinux);
      const step1 = await loginAs(t, 'support', c);
      const ok = await publicPost(t, '/api/v1/auth/two-factor/verify', c).send({ challengeToken: step1.body.challengeToken, code: recoveryCodes[0].toLowerCase() });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ usedRecoveryCode: true, recoveryCodesLeft: 9 });
      token = ok.body.accessToken;

      const step2 = await loginAs(t, 'support', c);
      const reuse = await publicPost(t, '/api/v1/auth/two-factor/verify', c).send({ challengeToken: step2.body.challengeToken, code: recoveryCodes[0] });
      expect(reuse.status).toBe(400);
    });

    it('replaces recovery codes and switches off only with password + code', async () => {
      const me = withToken(t, token);
      const badPw = await me.post('/api/v1/security/two-factor/recovery-codes').send({ password: 'wrong-password', code: recoveryCodes[1] });
      expect(badPw.status).toBe(400);
      expect(badPw.body.code).toBe('INVALID_CREDENTIALS');

      const fresh = await me.post('/api/v1/security/two-factor/recovery-codes').send({ password: DEMO_PASSWORD, code: recoveryCodes[1] });
      expect(fresh.status).toBe(200);
      expect(fresh.body.recoveryCodes).toHaveLength(10);
      expect(fresh.body.recoveryCodes).not.toContain(recoveryCodes[2]);

      // old codes are gone
      const oldCode = await me.post('/api/v1/security/two-factor/disable').send({ password: DEMO_PASSWORD, code: recoveryCodes[2] });
      expect(oldCode.status).toBe(400);
      const noPw = await me.post('/api/v1/security/two-factor/disable').send({ password: 'wrong-password', code: fresh.body.recoveryCodes[0] });
      expect(noPw.status).toBe(400);

      const off = await me.post('/api/v1/security/two-factor/disable').send({ password: DEMO_PASSWORD, code: fresh.body.recoveryCodes[0] });
      expect(off.status).toBe(200);
      expect(off.body.enabled).toBe(false);

      const plain = await loginAs(t, 'support');
      expect(plain.body.accessToken).toBeTruthy();
      expect(plain.body.twoFactorRequired).toBeUndefined();
    });

    it('works for brand users and heroes too, and signs the other devices out when switched on', async () => {
      for (const who of ['brandBloom', 'hero4'] as const) {
        const a = client(UA.chromeWindows);
        const b = client(UA.chromeAndroid);
        const first = await loginAs(t, who, a);
        const other = await loginAs(t, who, b);
        const me = withToken(t, first.body.accessToken, a);
        const setup = await me.post('/api/v1/security/two-factor/setup').send({});
        const enable = await me.post('/api/v1/security/two-factor/enable').send({ code: codeFor(setup.body.secret) });
        expect(enable.status).toBe(200);
        expect(enable.body.otherSessionsSignedOut).toBeGreaterThanOrEqual(1);
        // this device stays in, the other one is out
        expect((await me.get('/api/v1/auth/me')).status).toBe(200);
        expect((await withToken(t, other.body.accessToken, b).get('/api/v1/auth/me')).status).toBe(401);
        expect((await publicPost(t, '/api/v1/auth/refresh', b).send({ refreshToken: other.body.refreshToken })).status).toBe(401);
        expect((await loginAs(t, who, b)).body.twoFactorRequired).toBe(true);
      }
    });
  });

  describe('required for staff', () => {
    afterAll(() => setSecurity(t, { twoFactorRequiredForStaff: false }));

    it('forces staff without a second step to enrol during sign-in; brands are not affected', async () => {
      await setSecurity(t, { twoFactorRequiredForStaff: true });
      const c = client();
      const step1 = await loginAs(t, 'hub', c);
      expect(step1.status).toBe(200);
      expect(step1.body).toMatchObject({ twoFactorRequired: true, setupRequired: true });
      expect(step1.body.accessToken).toBeUndefined();
      const challengeToken = step1.body.challengeToken;

      // nothing to verify yet
      expect((await publicPost(t, '/api/v1/auth/two-factor/verify', c).send({ challengeToken, code: '123456' })).status).toBe(400);

      const setup = await publicPost(t, '/api/v1/auth/two-factor/setup', c).send({ challengeToken });
      expect(setup.status).toBe(200);
      const wrong = await publicPost(t, '/api/v1/auth/two-factor/setup/confirm', c).send({ challengeToken, code: '000000' });
      expect(wrong.status).toBe(400);
      const done = await publicPost(t, '/api/v1/auth/two-factor/setup/confirm', c).send({ challengeToken, code: codeFor(setup.body.secret) });
      expect(done.status).toBe(200);
      expect(done.body.accessToken).toBeTruthy();
      expect(done.body.recoveryCodes).toHaveLength(10);
      expect(done.body.user.role).toBe('HUB_OPERATOR');

      // cannot be switched off while required
      const off = await withToken(t, done.body.accessToken, c).post('/api/v1/security/two-factor/disable').send({ password: DEMO_PASSWORD, code: done.body.recoveryCodes[0] });
      expect(off.status).toBe(403);
      expect(off.body.code).toBe('TWO_FACTOR_REQUIRED');
      expect((await withToken(t, done.body.accessToken, c).get('/api/v1/security/two-factor')).body.required).toBe(true);

      const brand = await loginAs(t, 'brandNile');
      expect(brand.body.accessToken).toBeTruthy();
    });

    it('ends staff sessions that never passed the second step at their next refresh', async () => {
      await setSecurity(t, { twoFactorRequiredForStaff: false });
      const c = client();
      const login = await loginAs(t, 'dispatcher', c);
      expect(login.body.refreshToken).toBeTruthy();
      await setSecurity(t, { twoFactorRequiredForStaff: true });
      const refresh = await publicPost(t, '/api/v1/auth/refresh', c).send({ refreshToken: login.body.refreshToken });
      expect(refresh.status).toBe(401);
      expect((await withToken(t, login.body.accessToken, c).get('/api/v1/auth/me')).status).toBe(401);
      await setSecurity(t, { twoFactorRequiredForStaff: false });
    });

    it('lets an admin reset a user and scopes brand owners to their own team', async () => {
      const hubId = await userIdOf(t, 'hub');
      const admin = await t.as('admin');
      const overview = await admin.get(`/api/v1/security/users/${hubId}`);
      expect(overview.status).toBe(200);
      expect(overview.body.twoFactor.enabled).toBe(true);
      expect(overview.body.sessions.length).toBeGreaterThanOrEqual(1);

      // no permission / wrong scope
      expect((await (await t.as('dispatcher')).post(`/api/v1/security/users/${hubId}/two-factor/reset`)).status).toBe(403);
      expect((await (await t.as('hero1')).post(`/api/v1/security/users/${hubId}/two-factor/reset`)).status).toBe(403);
      expect((await (await t.as('brandNile')).post(`/api/v1/security/users/${hubId}/two-factor/reset`)).status).toBe(404);
      expect((await (await t.as('brandNile')).post(`/api/v1/security/users/${await userIdOf(t, 'brandBloom')}/two-factor/reset`)).status).toBe(404);
      expect((await (await t.as('brandNile')).get(`/api/v1/security/users/${hubId}`)).status).toBe(403);

      const reset = await admin.post(`/api/v1/security/users/${hubId}/two-factor/reset`);
      expect(reset.status).toBe(200);
      expect(reset.body.wasEnabled).toBe(true);
      expect((await admin.post('/api/v1/security/users/nope/two-factor/reset')).status).toBe(404);
      const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'two_factor.admin_reset'), eq(auditLogs.entityId, hubId))).limit(1);
      expect(audit).toBeTruthy();
      expect((await loginAs(t, 'hub')).body.accessToken).toBeTruthy();
    });
  });
});
