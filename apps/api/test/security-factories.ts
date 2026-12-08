import { eq, inArray } from 'drizzle-orm';
import type request from 'supertest';
import { loginLocks, userTwoFactor, users } from '../src/db/schema';
import { SettingsService } from '../src/modules/settings/settings.service';
import type { SecuritySettings } from '../src/modules/settings/settings.registry';
import { totp, TOTP_STEP_SECONDS } from '../src/modules/security/totp';
import { ACCOUNTS, type AccountName, type TestContext } from './helpers';

export const UA = {
  chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};

let ipCounter = 0;
/** A fresh client IP (the app trusts one proxy hop), so the per-IP throttle and IP lockout never couple tests. */
export const freshIp = () => `10.${77 + Math.floor(ipCounter / 250)}.${Math.floor(Math.random() * 250)}.${(ipCounter++ % 250) + 1}`;

export interface Client {
  ip: string;
  ua: string;
}
export const client = (ua: string = UA.chromeWindows): Client => ({ ip: freshIp(), ua });

const from = (r: request.Test, c: Client) => r.set('X-Forwarded-For', c.ip).set('User-Agent', c.ua);

export function loginRaw(t: TestContext, identifier: string, password: string, c: Client = client()) {
  return from(t.http().post('/api/v1/auth/login'), c).send({ identifier, password });
}

export const loginAs = (t: TestContext, who: AccountName, c: Client = client()) => loginRaw(t, ACCOUNTS[who].identifier, ACCOUNTS[who].password, c);

/** Authenticated request builder for an explicit access token + client. */
export function withToken(t: TestContext, token: string, c: Client = client()) {
  const auth = (r: request.Test) => from(r, c).set('Authorization', `Bearer ${token}`);
  return {
    get: (url: string) => auth(t.http().get(url)),
    post: (url: string) => auth(t.http().post(url)),
    delete: (url: string) => auth(t.http().delete(url)),
  };
}

export function publicPost(t: TestContext, url: string, c: Client = client()) {
  return from(t.http().post(url), c);
}

/** Authenticator code `steps` time-steps from now (0 = current). */
export const codeFor = (secret: string, steps = 0) => totp(secret, Date.now() + steps * TOTP_STEP_SECONDS * 1000);

export async function userIdOf(t: TestContext, who: AccountName): Promise<string> {
  const [u] = await t.db.select({ id: users.id }).from(users).where(eq(users.phone, ACCOUNTS[who].identifier)).limit(1);
  return u.id;
}

export async function setSecurity(t: TestContext, patch: Partial<SecuritySettings>) {
  await t.app.get(SettingsService).set('security', patch, null);
}

/** Leaves the shared test database the way other spec files expect it. */
export async function resetSecurityState(t: TestContext, accounts: AccountName[]) {
  const ids = await Promise.all(accounts.map((a) => userIdOf(t, a)));
  if (ids.length) await t.db.delete(userTwoFactor).where(inArray(userTwoFactor.userId, ids));
  await t.db.delete(loginLocks);
  await setSecurity(t, {
    twoFactorRequiredForStaff: false, lockoutThreshold: 5, lockoutWindowMinutes: 15, lockoutMinutes: 15, ipLockoutThreshold: 30, newDeviceAlerts: true,
  });
}
