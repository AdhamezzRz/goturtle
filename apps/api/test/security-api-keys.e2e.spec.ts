import { and, eq } from 'drizzle-orm';
import { apiKeys, auditLogs } from '../src/db/schema';
import { createTestApp, type TestContext } from './helpers';

const API = '/api/v1';

describe('Security — API key rotation and expiry (e2e)', () => {
  let t: TestContext;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  const useKey = (key: string) => t.http().get(`${API}/orders?pageSize=1`).set('X-Api-Key', key);

  it('creates keys with an optional expiry date and refuses them once expired', async () => {
    const owner = await t.as('brandGadgets');
    expect((await owner.post(`${API}/api-keys`).send({ name: 'Bad expiry', scopes: ['*'], expiresInDays: 0 })).status).toBe(400);
    expect((await owner.post(`${API}/api-keys`).send({ name: 'Bad expiry', scopes: ['*'], expiresInDays: 9999 })).status).toBe(400);

    const res = await owner.post(`${API}/api-keys`).send({ name: 'Expiring key', scopes: ['orders.read'], expiresInDays: 30 });
    expect(res.status).toBe(201);
    const days = (new Date(res.body.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    expect((await useKey(res.body.key)).status).toBe(200);

    await t.db.update(apiKeys).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiKeys.id, res.body.id));
    const expired = await useKey(res.body.key);
    expect(expired.status).toBe(401);
    expect(expired.body.message).toBe('API key expired');

    const list = await owner.get(`${API}/api-keys`);
    const row = list.body.data.find((k: any) => k.id === res.body.id);
    expect(row).toMatchObject({ active: false, expired: true, rotationDue: false });
    expect(JSON.stringify(list.body)).not.toContain('keyHash');
  });

  it('rotates a key: both work during the overlap, then only the new one', async () => {
    const owner = await t.as('brandGadgets');
    const old = await owner.post(`${API}/api-keys`).send({ name: 'Shopify middleware', scopes: ['orders.read', 'orders.create'] });
    expect(old.status).toBe(201);
    expect((await useKey(old.body.key)).status).toBe(200);

    expect((await owner.post(`${API}/api-keys/${old.body.id}/rotate`).send({ overlapHours: 9999 })).status).toBe(400);
    const rotated = await owner.post(`${API}/api-keys/${old.body.id}/rotate`).send({ overlapHours: 48 });
    expect(rotated.status).toBe(200);
    expect(rotated.body.key).toMatch(/^gt_live_/);
    expect(rotated.body.key).not.toBe(old.body.key);
    expect(rotated.body).toMatchObject({ name: 'Shopify middleware', scopes: ['orders.create', 'orders.read'], rotatedFromId: old.body.id, expiresAt: null, active: true });
    const overlapHours = (new Date(rotated.body.previous.expiresAt).getTime() - Date.now()) / 3_600_000;
    expect(overlapHours).toBeGreaterThan(47.9);
    expect(overlapHours).toBeLessThanOrEqual(48);

    // overlap: old and new both authenticate
    expect((await useKey(old.body.key)).status).toBe(200);
    expect((await useKey(rotated.body.key)).status).toBe(200);

    // a key can only be rotated once; rotate the replacement next time
    const twice = await owner.post(`${API}/api-keys/${old.body.id}/rotate`).send({});
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('API_KEY_ALREADY_ROTATED');

    // overlap over
    await t.db.update(apiKeys).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiKeys.id, old.body.id));
    expect((await useKey(old.body.key)).status).toBe(401);
    expect((await useKey(rotated.body.key)).status).toBe(200);
    const inactive = await owner.post(`${API}/api-keys/${old.body.id}/rotate`).send({});
    expect(inactive.body.code).toBe('API_KEY_INACTIVE');

    const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'api_key.rotate'), eq(auditLogs.entityId, rotated.body.id))).limit(1);
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain(rotated.body.key);

    // last-used time is recorded
    await new Promise((r) => setTimeout(r, 150));
    const list = await owner.get(`${API}/api-keys`);
    expect(list.body.data.find((k: any) => k.id === rotated.body.id).lastUsedAt).toBeTruthy();
  });

  it('uses the default overlap from settings and can cut the old key off at once', async () => {
    const owner = await t.as('brandGadgets');
    const a = await owner.post(`${API}/api-keys`).send({ name: 'Default overlap', scopes: ['*'] });
    const ra = await owner.post(`${API}/api-keys/${a.body.id}/rotate`).send({});
    expect(ra.body.previous.overlapHours).toBe(24);

    const b = await owner.post(`${API}/api-keys`).send({ name: 'Leaked key', scopes: ['*'] });
    const rb = await owner.post(`${API}/api-keys/${b.body.id}/rotate`).send({ overlapHours: 0, expiresInDays: 90 });
    expect(rb.status).toBe(200);
    expect(rb.body.expiresAt).toBeTruthy();
    expect((await useKey(b.body.key)).status).toBe(401);
    expect((await useKey(rb.body.key)).status).toBe(200);
  });

  it('only the owning brand owner can rotate', async () => {
    const owner = await t.as('brandGadgets');
    const key = await owner.post(`${API}/api-keys`).send({ name: 'Scoped', scopes: ['*'] });
    expect((await (await t.as('brandNile')).post(`${API}/api-keys/${key.body.id}/rotate`).send({})).status).toBe(404);
    expect((await (await t.as('admin')).post(`${API}/api-keys/${key.body.id}/rotate`).send({})).status).toBe(403);
    expect((await (await t.as('hero1')).post(`${API}/api-keys/${key.body.id}/rotate`).send({})).status).toBe(403);
    expect((await t.http().post(`${API}/api-keys/${key.body.id}/rotate`).send({})).status).toBe(401);
    // an API key cannot rotate keys
    expect((await t.http().post(`${API}/api-keys/${key.body.id}/rotate`).set('X-Api-Key', key.body.key).send({})).status).toBe(403);

    await owner.post(`${API}/api-keys/${key.body.id}/revoke`);
    expect((await owner.post(`${API}/api-keys/${key.body.id}/rotate`).send({})).body.code).toBe('API_KEY_INACTIVE');
  });

  it('lists keys that are overdue for rotation, scoped by brand', async () => {
    const owner = await t.as('brandBloom');
    const stale = await owner.post(`${API}/api-keys`).send({ name: 'Old integration', scopes: ['*'] });
    const fresh = await owner.post(`${API}/api-keys`).send({ name: 'New integration', scopes: ['*'] });
    await t.db.update(apiKeys).set({ createdAt: new Date(Date.now() - 100 * 86_400_000) }).where(eq(apiKeys.id, stale.body.id));

    const due = await owner.get(`${API}/api-keys/rotation-due`);
    expect(due.status).toBe(200);
    expect(due.body.rotationDays).toBe(90);
    expect(due.body.keys.map((k: any) => k.id)).toEqual([stale.body.id]);
    expect(due.body.keys[0].ageDays).toBeGreaterThanOrEqual(100);
    const list = await owner.get(`${API}/api-keys`);
    expect(list.body.data.find((k: any) => k.id === stale.body.id).rotationDue).toBe(true);
    expect(list.body.data.find((k: any) => k.id === fresh.body.id).rotationDue).toBe(false);

    // another brand does not see it; staff see every brand
    expect((await (await t.as('brandNile')).get(`${API}/api-keys/rotation-due`)).body.keys.map((k: any) => k.id)).not.toContain(stale.body.id);
    const staff = await (await t.as('admin')).get(`${API}/api-keys/rotation-due`);
    expect(staff.body.keys.find((k: any) => k.id === stale.body.id).brandName).toBe('Bloom Beauty');
    expect((await (await t.as('hero1')).get(`${API}/api-keys/rotation-due`)).status).toBe(403);

    // rotating clears the warning
    await owner.post(`${API}/api-keys/${stale.body.id}/rotate`).send({});
    expect((await owner.get(`${API}/api-keys/rotation-due`)).body.keys).toHaveLength(0);
  });
});
