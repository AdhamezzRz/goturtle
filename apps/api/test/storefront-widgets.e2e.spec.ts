import { eq } from 'drizzle-orm';
import { createTestApp, type TestContext } from './helpers';
import { orderBody, zoneId } from './ops-factories';
import * as s from '../src/db/schema';

const API = '/api/v1';
const SHOP = 'https://shop.nile-threads.example';

/** Publishable keys and the public endpoints behind the website widgets. */
describe('Storefront — publishable keys and widget endpoints (e2e)', () => {
  let t: TestContext;
  let nasrCity: string;
  beforeAll(async () => {
    t = await createTestApp();
    nasrCity = await zoneId(t, 'CAI-NASR');
  });
  afterAll(() => t.close());

  const quote = (pk: string | undefined, headers: Record<string, string> = {}, extra: Record<string, string | number> = {}) => {
    let req = t.http().get(`${API}/widgets/quote`).query({ zoneId: nasrCity, ...(pk ? { pk } : {}), ...extra });
    for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
    return req;
  };

  describe('publishable keys', () => {
    it('lets the brand owner create, edit and revoke keys; origins are normalised', async () => {
      const owner = await t.as('brandNile');
      const created = await owner.post(`${API}/publishable-keys`).send({ name: 'Main website', allowedOrigins: ['https://Shop.Nile-Threads.example/', 'https://*.nile-threads.example', SHOP] });
      expect(created.status).toBe(201);
      expect(created.body.publicKey).toMatch(/^gt_pk_[A-Za-z0-9_-]{20,}$/);
      expect(created.body).toMatchObject({ name: 'Main website', active: true, rateLimitPerMinute: 60, allowedOrigins: [SHOP, 'https://*.nile-threads.example'] });

      const edited = await owner.patch(`${API}/publishable-keys/${created.body.id}`).send({ name: 'Website', allowedOrigins: [SHOP], rateLimitPerMinute: 120 });
      expect(edited.status).toBe(200);
      expect(edited.body).toMatchObject({ name: 'Website', allowedOrigins: [SHOP], rateLimitPerMinute: 120, publicKey: created.body.publicKey });

      const list = await owner.get(`${API}/publishable-keys`);
      expect(list.status).toBe(200);
      expect(list.body.limits.maxActiveKeys).toBe(5);
      expect(list.body.data.map((k: any) => k.id)).toContain(created.body.id);

      const revoked = await owner.post(`${API}/publishable-keys/${created.body.id}/revoke`);
      expect(revoked.status).toBe(200);
      expect(revoked.body.active).toBe(false);
      expect((await owner.get(`${API}/publishable-keys`)).body.data.map((k: any) => k.id)).not.toContain(created.body.id);
      expect((await owner.get(`${API}/publishable-keys`).query({ includeRevoked: true })).body.data.map((k: any) => k.id)).toContain(created.body.id);

      const audit = await t.db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, created.body.id));
      expect(audit.map((a) => a.action).sort()).toEqual(['publishable_key.create', 'publishable_key.revoke', 'publishable_key.update']);
    });

    it('refuses origins that are not a plain website address', async () => {
      const owner = await t.as('brandNile');
      for (const bad of ['shop.example.com', 'https://shop.example.com/path', 'https://*.com', 'https://user:pw@shop.example.com', 'ftp://shop.example.com', 'https://*']) {
        const res = await owner.post(`${API}/publishable-keys`).send({ name: 'Bad origin', allowedOrigins: [bad] });
        expect([bad, res.status, res.body.code]).toEqual([bad, 400, 'INVALID_ORIGIN']);
      }
      expect((await owner.post(`${API}/publishable-keys`).send({ name: 'No origins', allowedOrigins: [] })).status).toBe(400);
      expect((await owner.post(`${API}/publishable-keys`).send({ name: 'Too fast', allowedOrigins: [SHOP], rateLimitPerMinute: 100000 })).status).toBe(400);
    });

    it('keeps brands apart, stops at five active keys and is read-only for staff', async () => {
      const bloom = await t.as('brandBloom');
      const ids: string[] = [];
      for (let i = 1; i <= 5; i++) {
        const res = await bloom.post(`${API}/publishable-keys`).send({ name: `Site ${i}`, allowedOrigins: [`https://site${i}.bloom.example`] });
        expect(res.status).toBe(201);
        ids.push(res.body.id);
      }
      const sixth = await bloom.post(`${API}/publishable-keys`).send({ name: 'Site 6', allowedOrigins: ['https://site6.bloom.example'] });
      expect([sixth.status, sixth.body.code]).toEqual([409, 'PUBLISHABLE_KEY_LIMIT']);

      const gadgets = await t.as('brandGadgets');
      expect((await gadgets.get(`${API}/publishable-keys`)).body.data.map((k: any) => k.id)).not.toEqual(expect.arrayContaining(ids));
      expect((await gadgets.patch(`${API}/publishable-keys/${ids[0]}`).send({ name: 'Stolen' })).status).toBe(404);
      expect((await gadgets.post(`${API}/publishable-keys/${ids[0]}/revoke`)).status).toBe(404);

      const ops = await t.as('ops');
      expect((await ops.get(`${API}/publishable-keys`).query({ includeRevoked: true })).status).toBe(200);
      expect((await ops.post(`${API}/publishable-keys`).send({ name: 'Staff', allowedOrigins: [SHOP] })).status).toBe(403);
      expect((await t.http().get(`${API}/publishable-keys`)).status).toBe(401);

      // Revoking one frees a slot.
      expect((await bloom.post(`${API}/publishable-keys/${ids[0]}/revoke`)).status).toBe(200);
      const again = await bloom.post(`${API}/publishable-keys`).send({ name: 'Site 6', allowedOrigins: ['https://site6.bloom.example'] });
      expect(again.status).toBe(201);
      for (const id of [...ids.slice(1), again.body.id]) await bloom.post(`${API}/publishable-keys/${id}/revoke`);
    });
  });

  describe('cross-origin headers', () => {
    it('opens the widget API to any website, without credentials', async () => {
      const res = await t.http().get(`${API}/widgets/areas`).set('Origin', 'https://any-shop.example');
      expect(res.status).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
      expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(res.headers['cache-control']).toContain('max-age=3600');
      expect(res.headers['set-cookie']).toBeUndefined();

      const preflight = await t.http().options(`${API}/widgets/quote`).set('Origin', 'https://any-shop.example').set('Access-Control-Request-Method', 'GET').set('Access-Control-Request-Headers', 'x-publishable-key');
      expect(preflight.status).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe('*');
      expect(preflight.headers['access-control-allow-headers']).toContain('X-Publishable-Key');
    });

    it('does not open the rest of the API', async () => {
      const res = await t.http().get(`${API}/network/zones/serviceable`).set('Origin', 'https://any-shop.example');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
    });
  });

  describe('areas and delivery-fee quote', () => {
    let key: { id: string; publicKey: string };
    beforeAll(async () => {
      const owner = await t.as('brandNile');
      const res = await owner.post(`${API}/publishable-keys`).send({ name: 'Quote tests', allowedOrigins: [SHOP, 'https://*.nile-shops.example'], rateLimitPerMinute: 600 });
      expect(res.status).toBe(201);
      key = res.body;
    });

    it('lists the delivery areas with both names', async () => {
      const res = await t.http().get(`${API}/widgets/areas`);
      expect(res.status).toBe(200);
      const area = res.body.areas.find((a: any) => a.id === nasrCity);
      expect(area).toMatchObject({ code: 'CAI-NASR', nameEn: expect.any(String), nameAr: expect.any(String), city: { nameEn: expect.any(String), nameAr: expect.any(String) } });
      expect(Object.keys(area).sort()).toEqual(['city', 'code', 'etaHours', 'id', 'nameAr', 'nameEn']);
    });

    it('quotes the brand fee from an allowed website only', async () => {
      const ok = await quote(key.publicKey, { Origin: SHOP });
      expect(ok.status).toBe(200);
      expect(ok.headers['access-control-allow-origin']).toBe('*');
      expect(Object.keys(ok.body).sort()).toEqual(['area', 'codFeeCents', 'currency', 'etaHours', 'feeCents', 'paymentMethod', 'serviceLevel', 'vatIncluded']);
      expect(ok.body).toMatchObject({ currency: 'EGP', paymentMethod: 'COD', serviceLevel: 'STANDARD', vatIncluded: true, area: { id: nasrCity } });
      expect(ok.body.feeCents).toBeGreaterThan(0);

      // Same number the brand gets from its own authenticated quote.
      const owner = await t.as('brandNile');
      const own = await owner.post(`${API}/pricing/quote`).send({ zoneId: nasrCity, weightGrams: 1000, serviceLevel: 'STANDARD', paymentMethod: 'COD', codAmountCents: 0 });
      expect(own.status).toBeLessThan(300);
      expect(ok.body.feeCents).toBe(own.body.quote.totalFeesCents);

      // The key also travels as a header; sub-domain wildcard and Referer fallback work.
      expect((await quote(undefined, { Origin: SHOP, 'X-Publishable-Key': key.publicKey })).status).toBe(200);
      expect((await quote(key.publicKey, { Origin: 'https://cairo.nile-shops.example' })).status).toBe(200);
      expect((await quote(key.publicKey, { Referer: `${SHOP}/checkout?step=2` })).status).toBe(200);

      // The portal previews the widget from GoTurtle's own address: always allowed, also when the
      // browser sends no Origin (same-origin GET) and only says so with Sec-Fetch-Site.
      expect((await quote(key.publicKey, { Host: 'app.goturtle.test', 'X-Forwarded-Proto': 'https', Origin: 'https://app.goturtle.test' })).status).toBe(200);
      expect((await quote(key.publicKey, { 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
      expect((await quote(key.publicKey, { 'Sec-Fetch-Site': 'cross-site' })).body.code).toBe('ORIGIN_REQUIRED');

      // A cash order adds the collection fee.
      const cod = await quote(key.publicKey, { Origin: SHOP }, { codAmountCents: 500_000 });
      expect(cod.status).toBe(200);
      expect(cod.body.feeCents).toBeGreaterThanOrEqual(ok.body.feeCents);
      const prepaid = await quote(key.publicKey, { Origin: SHOP }, { paymentMethod: 'PREPAID' });
      expect(prepaid.body).toMatchObject({ paymentMethod: 'PREPAID', codFeeCents: 0 });
    });

    it('explains every refusal with a code', async () => {
      const cases: Array<[string, () => ReturnType<typeof quote>, number, string]> = [
        ['no key', () => quote(undefined, { Origin: SHOP }), 401, 'PUBLISHABLE_KEY_REQUIRED'],
        ['secret key pasted in a page', () => quote('gt_live_abcdefghijklmnopqrstuvwxyz', { Origin: SHOP }), 401, 'PUBLISHABLE_KEY_INVALID'],
        ['unknown key', () => quote('gt_pk_doesnotexist0000000000000000', { Origin: SHOP }), 401, 'PUBLISHABLE_KEY_INVALID'],
        ['no origin (server-side call)', () => quote(key.publicKey), 403, 'ORIGIN_REQUIRED'],
        ['another website', () => quote(key.publicKey, { Origin: 'https://evil.example' }), 403, 'ORIGIN_NOT_ALLOWED'],
        ['apex is not covered by the wildcard', () => quote(key.publicKey, { Origin: 'https://nile-shops.example' }), 403, 'ORIGIN_NOT_ALLOWED'],
        ['http instead of https', () => quote(key.publicKey, { Origin: SHOP.replace('https', 'http') }), 403, 'ORIGIN_NOT_ALLOWED'],
      ];
      for (const [label, req, status, code] of cases) {
        const res = await req();
        expect([label, res.status, res.body.code]).toEqual([label, status, code]);
        // Refusals stay readable from the browser.
        expect(res.headers['access-control-allow-origin']).toBe('*');
      }
      expect((await quote(key.publicKey, { Origin: SHOP }, { zoneId: 'nope' })).status).toBe(404);
      expect((await quote(key.publicKey, { Origin: SHOP }, { weightGrams: -5 })).status).toBe(400);
    });

    it('enforces the per-minute budget of the key and stops at once when revoked', async () => {
      const owner = await t.as('brandNile');
      const small = await owner.post(`${API}/publishable-keys`).send({ name: 'Small budget', allowedOrigins: [SHOP], rateLimitPerMinute: 10 });
      expect(small.status).toBe(201);
      for (let i = 0; i < 10; i++) expect((await quote(small.body.publicKey, { Origin: SHOP })).status).toBe(200);
      const over = await quote(small.body.publicKey, { Origin: SHOP });
      expect([over.status, over.body.code]).toEqual([429, 'RATE_LIMITED']);
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(over.headers['retry-after'])).toBeLessThanOrEqual(60);
      // Another key of the same brand has its own budget.
      expect((await quote(key.publicKey, { Origin: SHOP })).status).toBe(200);

      expect((await owner.post(`${API}/publishable-keys/${small.body.id}/revoke`)).status).toBe(200);
      const after = await quote(small.body.publicKey, { Origin: SHOP });
      expect([after.status, after.body.code]).toEqual([401, 'PUBLISHABLE_KEY_INVALID']);

      const [row] = await t.db.select().from(s.publishableKeys).where(eq(s.publishableKeys.id, small.body.id));
      expect(row.lastOrigin).toBe(SHOP);
      expect(row.lastUsedAt).toBeTruthy();
    });

    it('cannot be used as an API key', async () => {
      expect((await t.http().get(`${API}/orders`).set('X-Api-Key', key.publicKey)).status).toBe(401);
      expect((await t.http().post(`${API}/orders`).set('X-Api-Key', key.publicKey).send(orderBody())).status).toBe(401);
    });
  });

  describe('tracking', () => {
    it('returns the public timeline and nothing personal', async () => {
      const owner = await t.as('brandNile');
      const phone = '01055512345';
      const created = await owner.post(`${API}/orders`).send(orderBody({ recipient: { name: 'Salma Private', phone }, brandReference: `WIDGET-${Date.now()}` }));
      expect(created.status).toBe(201);

      const res = await t.http().get(`${API}/widgets/track/${created.body.trackingNumber}`).set('Origin', 'https://any-shop.example');
      expect(res.status).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toMatchObject({ trackingNumber: created.body.trackingNumber, status: 'CREATED', brand: { name: expect.any(String) } });
      expect(Array.isArray(res.body.steps)).toBe(true);
      expect(res.body.timeline.length).toBeGreaterThanOrEqual(1);
      const text = JSON.stringify(res.body);
      for (const secret of [phone, phone.slice(1), 'Salma Private', 'Makram Ebeid', created.body.id, '125000']) expect(text).not.toContain(secret);

      const missing = await t.http().get(`${API}/widgets/track/GT0000000000`);
      expect(missing.status).toBe(404);
      expect(missing.headers['access-control-allow-origin']).toBe('*');
    });
  });
});
