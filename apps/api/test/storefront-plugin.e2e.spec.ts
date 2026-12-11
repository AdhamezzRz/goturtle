import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { and, eq } from 'drizzle-orm';
import { createTestApp, type TestContext } from './helpers';
import { withApiKey } from './ops-factories';
import * as s from '../src/db/schema';
import { compareVersions, normalizeSiteUrl } from '../src/modules/storefront/plugin-connections.service';
import { crc32 } from '../src/modules/storefront/zip';

const API = '/api/v1';
const SLUG = 'goturtle-for-woocommerce';
const SITE = 'https://shop.bloom-beauty.example';
const HOOK = `${SITE}/wp-json/goturtle/v1/webhook`;

/** Reads a zip the way an unzip tool does: central directory first, then each entry, checking its CRC. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('no end-of-central-directory record');
  const total = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < total; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory entry');
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(dataStart, dataStart + compressed);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    if (data.length !== size) throw new Error(`size mismatch for ${name}`);
    if (crc32(data) !== crc) throw new Error(`crc mismatch for ${name}`);
    out.set(name, data);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

/** Plugin distribution (zip built on demand) and the plugin ↔ GoTurtle connection. */
describe('Storefront — WooCommerce plugin download and connection (e2e)', () => {
  let t: TestContext;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  const binary = (res: any, done: (err: Error | null, body: Buffer) => void) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  };

  describe('distribution', () => {
    it('describes the current version without signing in', async () => {
      const res = await t.http().get(`${API}/plugins/woocommerce`).set('Host', 'goturtle.test').set('X-Forwarded-Proto', 'https');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        slug: SLUG,
        name: 'GoTurtle for WooCommerce',
        version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
        requires: { wordpress: expect.any(String), php: expect.any(String), woocommerce: expect.any(String) },
        testedUpTo: { wordpress: expect.any(String), woocommerce: expect.any(String) },
        downloadUrl: 'https://goturtle.test/api/v1/plugins/woocommerce/download',
        guideUrl: 'https://goturtle.test/brand/integrations/wordpress',
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(res.body.sizeBytes).toBeGreaterThan(10_000);
    });

    it('serves an installable zip that points at this installation', async () => {
      const info = await t.http().get(`${API}/plugins/woocommerce`).set('Host', 'goturtle.test').set('X-Forwarded-Proto', 'https');
      const res = await t.http().get(`${API}/plugins/woocommerce/download`).set('Host', 'goturtle.test').set('X-Forwarded-Proto', 'https').buffer(true).parse(binary);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/zip');
      expect(res.headers['content-disposition']).toBe(`attachment; filename="${SLUG}-${info.body.version}.zip"`);
      const zip = res.body as Buffer;
      expect(zip.length).toBe(info.body.sizeBytes);
      expect(createHash('sha256').update(zip).digest('hex')).toBe(info.body.sha256);

      const files = unzip(zip);
      const names = [...files.keys()];
      // WordPress needs exactly one top-level folder named after the plugin.
      expect(names.every((n) => n.startsWith(`${SLUG}/`))).toBe(true);
      for (const needed of [`${SLUG}.php`, 'readme.txt', 'uninstall.php', 'includes/class-goturtle-wc-api.php', 'includes/class-goturtle-wc-webhook.php', `languages/${SLUG}-ar.mo`, `languages/${SLUG}.pot`, 'assets/admin.js']) {
        expect(names).toContain(`${SLUG}/${needed}`);
      }
      // Development files stay out, and nothing executable besides PHP/JS is shipped.
      expect(names.filter((n) => /(^|\/)\.|phpcs|node_modules|composer\.|\.(sh|exe|phar)$/i.test(n.slice(SLUG.length + 1)))).toEqual([]);

      const main = files.get(`${SLUG}/${SLUG}.php`)!.toString('utf8');
      expect(main).toMatch(new RegExp(`Version:\\s+${info.body.version.replace(/\./g, '\\.')}\\b`));
      expect(main).toContain("'https://goturtle.test'");
      expect(main).not.toContain('goturtle.example.com');
      expect(main).toMatch(/License:\s+GPL/);

      // Every other file is byte-for-byte what is in the repository.
      const repo = resolve(__dirname, '..', '..', '..', 'integrations', 'wordpress', SLUG);
      expect(existsSync(repo)).toBe(true);
      for (const [name, data] of files) {
        const rel = name.slice(SLUG.length + 1);
        if (rel === `${SLUG}.php`) continue;
        expect([rel, data.equals(readFileSync(resolve(repo, rel)))]).toEqual([rel, true]);
      }

      // A different public address gives a different default inside the zip.
      const other = await t.http().get(`${API}/plugins/woocommerce/download`).set('Host', 'eg.goturtle.test').set('X-Forwarded-Proto', 'https').buffer(true).parse(binary);
      expect(unzip(other.body as Buffer).get(`${SLUG}/${SLUG}.php`)!.toString('utf8')).toContain("'https://eg.goturtle.test'");
    });
  });

  describe('connection', () => {
    let keyId: string;
    let key: string;
    beforeAll(async () => {
      const owner = await t.as('brandBloom');
      const res = await owner.post(`${API}/api-keys`).send({ name: 'WooCommerce store', scopes: ['orders.create', 'orders.read', 'orders.cancel'] });
      expect(res.status).toBe(201);
      key = res.body.key;
      keyId = res.body.id;
    });

    const body = (over: Record<string, unknown> = {}) => ({ platform: 'WOOCOMMERCE', siteUrl: `${SITE}/`, webhookUrl: HOOK, pluginVersion: '1.0.0', platformVersion: '9.4.2', cmsVersion: '6.7.1', phpVersion: '8.3.6', locale: 'ar', ...over });

    it('connects a store with its API key and registers one signed webhook', async () => {
      const plugin = withApiKey(t, key);
      const first = await plugin.put(`${API}/plugins/connection`).set('Host', 'goturtle.test').set('X-Forwarded-Proto', 'https').send(body());
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({
        connection: { platform: 'WOOCOMMERCE', siteUrl: SITE, status: 'CONNECTED', pluginVersion: '1.0.0' },
        brand: { name: expect.any(String), status: 'ACTIVE' },
        key: { name: 'WooCommerce store', missingScopes: [] },
        webhook: { url: HOOK, events: ['order.status_changed'], isActive: true, signatureHeader: 'X-GoTurtle-Signature', secret: expect.stringMatching(/^whsec_/) },
        webhookError: null,
        plugin: { updateAvailable: false, downloadUrl: 'https://goturtle.test/api/v1/plugins/woocommerce/download' },
        trackingUrlTemplate: 'https://goturtle.test/t/{trackingNumber}',
        warnings: [],
      });

      // Saving the settings again must not pile up endpoints or change the secret.
      const second = await plugin.put(`${API}/plugins/connection`).send(body({ pluginVersion: '0.9.0' }));
      expect(second.status).toBe(200);
      expect(second.body.connection.id).toBe(first.body.connection.id);
      expect(second.body.webhook).toMatchObject({ id: first.body.webhook.id, secret: first.body.webhook.secret });
      expect(second.body.plugin.updateAvailable).toBe(true);
      const endpoints = await t.db.select().from(s.webhookEndpoints).where(eq(s.webhookEndpoints.url, HOOK));
      expect(endpoints).toHaveLength(1);
      expect(endpoints[0].events).toEqual(['order.status_changed']);

      // Heartbeat.
      const status = await plugin.get(`${API}/plugins/connection`).query({ platform: 'WOOCOMMERCE', siteUrl: SITE });
      expect(status.status).toBe(200);
      expect(status.body.connection.id).toBe(first.body.connection.id);
      expect(status.body.webhook.secret).toBeUndefined();

      // The portal sees the store, its versions and the webhook health — never the signing secret.
      const owner = await t.as('brandBloom');
      const list = await owner.get(`${API}/plugins/connections`);
      expect(list.status).toBe(200);
      const row = list.body.data.find((c: any) => c.id === first.body.connection.id);
      expect(row).toMatchObject({ siteUrl: SITE, status: 'CONNECTED', pluginVersion: '0.9.0', cmsVersion: '6.7.1', platformVersion: '9.4.2', phpVersion: '8.3.6', updateAvailable: true, webhook: { url: HOOK, isActive: true, failureCount: 0, deliveredCount: 0 } });
      expect(JSON.stringify(list.body)).not.toContain('whsec_');
      expect(JSON.stringify(list.body)).not.toContain(key);
      expect(list.body.latestVersion).toMatch(/^\d+\.\d+\.\d+$/);

      // Other brands do not see it; staff can.
      const gadgets = await t.as('brandGadgets');
      expect((await gadgets.get(`${API}/plugins/connections`)).body.data.map((c: any) => c.id)).not.toContain(first.body.connection.id);
      const ops = await t.as('ops');
      expect((await ops.get(`${API}/plugins/connections`)).body.data.map((c: any) => c.id)).toContain(first.body.connection.id);
    });

    it('queues a signed status event for the store when a shipment moves', async () => {
      const plugin = withApiKey(t, key);
      const [endpoint] = await t.db.select().from(s.webhookEndpoints).where(eq(s.webhookEndpoints.url, HOOK));
      const created = await plugin.post(`${API}/orders`).set('Idempotency-Key', `woo-test-${Date.now()}`).send({
        brandReference: `WOO-${Date.now()}`,
        recipient: { name: 'Mona Adel', phone: '01066677788' },
        address: { line: '12 Makram Ebeid St, Nasr City' },
        paymentMethod: 'COD',
        codAmountCents: 35_000,
        tags: ['woocommerce'],
      });
      expect(created.status).toBe(201);
      const cancelled = await plugin.post(`${API}/orders/${created.body.id}/cancel`).send({ reason: 'Cancelled in WooCommerce' });
      expect(cancelled.status).toBeLessThan(300);

      let delivery: typeof s.webhookDeliveries.$inferSelect | undefined;
      for (let i = 0; i < 80 && !delivery; i++) {
        [delivery] = await t.db.select().from(s.webhookDeliveries).where(and(eq(s.webhookDeliveries.endpointId, endpoint.id), eq(s.webhookDeliveries.event, 'order.status_changed')));
        if (!delivery) await new Promise((r) => setTimeout(r, 50));
      }
      expect(delivery).toBeDefined();
      expect(delivery!.payload).toMatchObject({ event: 'order.status_changed', data: { orderId: created.body.id, trackingNumber: created.body.trackingNumber, brandReference: created.body.brandReference, status: 'CANCELLED' } });
      // order.created is not what the plugin asked for.
      const others = await t.db.select().from(s.webhookDeliveries).where(and(eq(s.webhookDeliveries.endpointId, endpoint.id), eq(s.webhookDeliveries.event, 'order.created')));
      expect(others).toHaveLength(0);
    });

    it('reports what is wrong instead of failing the connection', async () => {
      const plugin = withApiKey(t, key);
      // A webhook on another host than the store is refused (the store can still work by polling).
      const elsewhere = await plugin.put(`${API}/plugins/connection`).send(body({ siteUrl: 'https://second.bloom-beauty.example', webhookUrl: 'https://attacker.example/hook' }));
      expect(elsewhere.status).toBe(200);
      expect(elsewhere.body.webhook).toBeNull();
      expect(elsewhere.body.webhookError).toMatchObject({ code: 'WEBHOOK_HOST_MISMATCH' });
      expect(await t.db.select().from(s.webhookEndpoints).where(eq(s.webhookEndpoints.url, 'https://attacker.example/hook'))).toHaveLength(0);

      // A key that can only create orders: connected, told which scopes are missing, no webhook.
      const owner = await t.as('brandBloom');
      const narrow = await owner.post(`${API}/api-keys`).send({ name: 'Create only', scopes: ['orders.create'] });
      const res = await withApiKey(t, narrow.body.key).put(`${API}/plugins/connection`).send(body({ siteUrl: 'https://third.bloom-beauty.example', webhookUrl: 'https://third.bloom-beauty.example/wp-json/goturtle/v1/webhook' }));
      expect(res.status).toBe(200);
      expect(res.body.key.missingScopes.sort()).toEqual(['orders.cancel', 'orders.read']);
      expect(res.body.webhook).toBeNull();
      expect(res.body.webhookError).toMatchObject({ code: 'SCOPE_MISSING' });

      // Bad input.
      expect((await plugin.put(`${API}/plugins/connection`).send(body({ siteUrl: 'not a url' }))).body.code).toBe('INVALID_SITE_URL');
      expect((await plugin.put(`${API}/plugins/connection`).send(body({ platform: 'MAGENTO' }))).status).toBe(400);
      expect((await plugin.put(`${API}/plugins/connection`).send(body({ pluginVersion: '<script>' }))).status).toBe(400);
      // Only API keys connect a plugin: portal sessions and anonymous callers do not.
      expect((await owner.put(`${API}/plugins/connection`).send(body())).status).toBe(403);
      expect((await t.http().put(`${API}/plugins/connection`).send(body())).status).toBe(401);
      expect((await t.http().get(`${API}/plugins/connections`)).status).toBe(401);
    });

    it('warns when the same store is also connected through the server-side connector', async () => {
      const [brand] = await t.db.select({ brandId: s.apiKeys.brandId }).from(s.apiKeys).where(eq(s.apiKeys.id, keyId));
      const [row] = await t.db
        .insert(s.integrationConnections)
        .values({ brandId: brand.brandId!, provider: 'WOOCOMMERCE', shopDomain: 'fourth.bloom-beauty.example', status: 'ACTIVE', inboundSecret: 'x'.repeat(32) })
        .$returningId();
      try {
        const res = await withApiKey(t, key).put(`${API}/plugins/connection`).send(body({ siteUrl: 'https://fourth.bloom-beauty.example', webhookUrl: undefined }));
        expect(res.status).toBe(200);
        expect(res.body.warnings.map((w: any) => w.code)).toEqual(['SERVER_CONNECTOR_ACTIVE']);
        expect(res.body.webhook).toBeNull();
        expect(res.body.webhookError).toBeNull();
      } finally {
        await t.db.delete(s.integrationConnections).where(eq(s.integrationConnections.id, row.id));
      }
    });

    it('disconnects: the webhook goes away and the heartbeat answers 404', async () => {
      const plugin = withApiKey(t, key);
      const gone = await plugin.delete(`${API}/plugins/connection`).query({ platform: 'WOOCOMMERCE', siteUrl: SITE });
      expect(gone.status).toBe(200);
      expect(gone.body).toEqual({ disconnected: true });
      expect(await t.db.select().from(s.webhookEndpoints).where(eq(s.webhookEndpoints.url, HOOK))).toHaveLength(0);
      expect((await plugin.get(`${API}/plugins/connection`).query({ platform: 'WOOCOMMERCE', siteUrl: SITE })).status).toBe(404);
      expect((await plugin.delete(`${API}/plugins/connection`).query({ platform: 'WOOCOMMERCE', siteUrl: 'https://never-connected.example' })).body).toEqual({ disconnected: false });

      const owner = await t.as('brandBloom');
      const row = (await owner.get(`${API}/plugins/connections`)).body.data.find((c: any) => c.siteUrl === SITE);
      expect(row).toMatchObject({ status: 'DISCONNECTED', webhook: null });

      // Connecting again starts clean with a new secret.
      const again = await plugin.put(`${API}/plugins/connection`).send(body());
      expect(again.body.webhook.secret).toMatch(/^whsec_/);
      await plugin.delete(`${API}/plugins/connection`).query({ platform: 'WOOCOMMERCE', siteUrl: SITE });
      for (const site of ['https://second.bloom-beauty.example', 'https://third.bloom-beauty.example', 'https://fourth.bloom-beauty.example']) {
        await plugin.delete(`${API}/plugins/connection`).query({ platform: 'WOOCOMMERCE', siteUrl: site });
      }
    });
  });

  describe('helpers', () => {
    it('compares versions numerically and normalises site addresses', () => {
      expect(compareVersions('1.9.2', '1.10.0')).toBe(-1);
      expect(compareVersions('1.0.0', '1.0')).toBe(0);
      expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
      expect(normalizeSiteUrl('https://Shop.Example.com/store/')).toBe('https://shop.example.com/store');
      expect(() => normalizeSiteUrl('javascript:alert(1)')).toThrow();
      expect(() => normalizeSiteUrl('https://user:pw@shop.example.com')).toThrow();
    });
  });
});
