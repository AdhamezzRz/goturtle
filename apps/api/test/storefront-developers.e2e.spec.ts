import { and, eq } from 'drizzle-orm';
import { WEBHOOK_EVENTS } from '@goturtle/shared';
import { createTestApp, type TestContext } from './helpers';
import { orderBody, withApiKey, type Agent } from './ops-factories';
import * as s from '../src/db/schema';
import { code128Modules, code128Values } from '../src/modules/storefront/label-render';
import { labelToken } from '../src/modules/storefront/labels.controller';
import { POSTMAN_OPERATIONS } from '../src/modules/storefront/postman';

const API = '/api/v1';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const keysOf = (value: unknown) => Object.keys(value as Record<string, unknown>).sort();
/** An order body with our own reference, typed so the tests can read it back. */
const referenced = (brandReference: string) => ({ ...orderBody(), brandReference });

/** What an integrator relies on: safe retries, printable labels, and documentation that matches the system. */
describe('Storefront — idempotency, labels and the developer reference (e2e)', () => {
  let t: TestContext;
  let nile: Agent; // API key of Nile Threads
  let gadgets: Agent; // API key of Cairo Gadgets
  let nileBrandId: string;

  beforeAll(async () => {
    t = await createTestApp();
    const a = await (await t.as('brandNile')).post(`${API}/api-keys`).send({ name: 'Integrator', scopes: ['orders.create', 'orders.read', 'orders.cancel'] });
    const b = await (await t.as('brandGadgets')).post(`${API}/api-keys`).send({ name: 'Integrator', scopes: ['orders.create', 'orders.read', 'orders.cancel'] });
    expect([a.status, b.status]).toEqual([201, 201]);
    nile = withApiKey(t, a.body.key);
    gadgets = withApiKey(t, b.body.key);
    nileBrandId = a.body.brandId ?? (await t.db.select({ brandId: s.apiKeys.brandId }).from(s.apiKeys).where(eq(s.apiKeys.id, a.body.id)))[0].brandId!;
  });
  afterAll(() => t.close());

  const unique = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  describe('Idempotency-Key on POST /orders', () => {
    it('returns the first shipment when the same request is sent again', async () => {
      const key = unique('retry');
      const body = referenced(unique('IDEM'));
      const first = await nile.post(`${API}/orders`).set('Idempotency-Key', key).send(body);
      expect(first.status).toBe(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();

      const again = await nile.post(`${API}/orders`).set('Idempotency-Key', key).send(body);
      expect(again.status).toBe(201);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toMatchObject({ id: first.body.id, trackingNumber: first.body.trackingNumber, brandReference: body.brandReference });

      // Key order in the JSON does not matter; the content does.
      const reordered = await nile.post(`${API}/orders`).set('Idempotency-Key', key).send({ codAmountCents: body.codAmountCents, brandReference: body.brandReference, address: body.address, recipient: body.recipient });
      expect([reordered.status, reordered.headers['idempotent-replayed'], reordered.body.id]).toEqual([201, 'true', first.body.id]);

      const rows = await t.db.select().from(s.orders).where(and(eq(s.orders.brandId, nileBrandId), eq(s.orders.brandReference, body.brandReference)));
      expect(rows).toHaveLength(1);
    });

    it('refuses the same key with a different body, and malformed keys', async () => {
      const key = unique('reuse');
      const first = await nile.post(`${API}/orders`).set('Idempotency-Key', key).send(orderBody({ brandReference: unique('IDEM') }));
      expect(first.status).toBe(201);
      const other = await nile.post(`${API}/orders`).set('Idempotency-Key', key).send(orderBody({ brandReference: unique('IDEM') }));
      expect([other.status, other.body.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);

      for (const bad of ['has space', 'x'.repeat(121)]) {
        const res = await nile.post(`${API}/orders`).set('Idempotency-Key', bad).send(orderBody());
        expect([bad.length, res.status, res.body.code]).toEqual([bad.length, 400, 'IDEMPOTENCY_KEY_INVALID']);
      }
    });

    it('keeps keys per brand and frees a key whose request failed', async () => {
      const key = unique('shared');
      const a = await nile.post(`${API}/orders`).set('Idempotency-Key', key).send(orderBody());
      const b = await gadgets.post(`${API}/orders`).set('Idempotency-Key', key).send(orderBody());
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(b.headers['idempotent-replayed']).toBeUndefined();
      expect(b.body.id).not.toBe(a.body.id);

      const failing = unique('failed');
      const bad = await nile.post(`${API}/orders`).set('Idempotency-Key', failing).send(orderBody({ recipient: { name: 'Landline', phone: '0223456789' } }));
      expect([bad.status, bad.body.code]).toEqual([400, 'INVALID_PHONE']);
      const fixed = await nile.post(`${API}/orders`).set('Idempotency-Key', failing).send(orderBody());
      expect(fixed.status).toBe(201);
      expect(fixed.headers['idempotent-replayed']).toBeUndefined();
    });

    it('creates one shipment when the same request arrives twice at once', async () => {
      const key = unique('race');
      const body = referenced(unique('RACE'));
      const results = await Promise.all([1, 2, 3].map(() => nile.post(`${API}/orders`).set('Idempotency-Key', key).send(body)));
      const created = results.filter((r) => r.status === 201);
      expect(created.length).toBeGreaterThanOrEqual(1);
      expect(new Set(created.map((r) => r.body.id)).size).toBe(1);
      for (const r of results.filter((x) => x.status !== 201)) expect([r.status, r.body.code]).toEqual([409, 'IDEMPOTENCY_IN_PROGRESS']);
      const rows = await t.db.select().from(s.orders).where(and(eq(s.orders.brandId, nileBrandId), eq(s.orders.brandReference, body.brandReference)));
      expect(rows).toHaveLength(1);

      // Once the first request is done, a retry replays it.
      const later = await nile.post(`${API}/orders`).set('Idempotency-Key', key).send(body);
      expect([later.status, later.headers['idempotent-replayed'], later.body.id]).toEqual([201, 'true', created[0].body.id]);
    });

    it('still reports a duplicate reference when no key is sent', async () => {
      const body = orderBody({ brandReference: unique('DUP') });
      const first = await nile.post(`${API}/orders`).send(body);
      expect(first.status).toBe(201);
      const dup = await nile.post(`${API}/orders`).send(body);
      expect([dup.status, dup.body.code]).toEqual([409, 'DUPLICATE_REFERENCE']);
      expect(dup.body.details).toMatchObject({ orderId: first.body.id, trackingNumber: first.body.trackingNumber });
    });
  });

  describe('labels', () => {
    let order: { id: string; trackingNumber: string };
    let second: { id: string; trackingNumber: string };
    let foreign: { id: string; trackingNumber: string };
    beforeAll(async () => {
      order = (await nile.post(`${API}/orders`).send(orderBody({ recipient: { name: 'Label <b>Test</b>', phone: '01012312312' }, brandReference: unique('LBL') }))).body;
      second = (await nile.post(`${API}/orders`).send(orderBody())).body;
      foreign = (await gadgets.post(`${API}/orders`).send(orderBody())).body;
      expect(order.id && second.id && foreign.id).toBeTruthy();
    });

    it('returns a printable page with the barcode, or the fields as JSON', async () => {
      const html = await nile.get(`${API}/orders/${order.id}/label`);
      expect(html.status).toBe(200);
      expect(html.headers['content-type']).toContain('text/html');
      expect(html.headers['cache-control']).toBe('no-store');
      expect(html.text).toContain(order.trackingNumber);
      expect(html.text).toContain('<svg');
      // Recipient text is escaped, never markup.
      expect(html.text).toContain('Label &lt;b&gt;Test&lt;/b&gt;');
      expect(html.text).not.toContain('<b>Test</b>');
      // No inline script: the page works under the site's content policy.
      expect(html.text).not.toMatch(/<script(?![^>]*\bsrc=)/i);
      expect(html.text).not.toMatch(/\son\w+=/i);

      const json = await nile.get(`${API}/orders/${order.id}/label`).query({ format: 'json' });
      expect(json.status).toBe(200);
      expect(json.body).toMatchObject({ id: order.id, trackingNumber: order.trackingNumber, recipient: { name: 'Label <b>Test</b>' }, paymentMethod: 'COD' });

      expect((await nile.get(`${API}/orders/${foreign.id}/label`)).status).toBe(404);
      expect((await t.http().get(`${API}/orders/${order.id}/label`)).status).toBe(401);
    });

    it('gives a short-lived link that opens without any key', async () => {
      const link = await nile.post(`${API}/orders/${order.id}/label-link`).set('Host', 'goturtle.test').set('X-Forwarded-Proto', 'https');
      expect(link.status).toBe(200);
      expect(link.body.trackingNumber).toBe(order.trackingNumber);
      const url = new URL(link.body.url);
      expect(`${url.origin}${url.pathname}`).toBe('https://goturtle.test/api/v1/labels/print');
      expect(link.body.url).not.toContain('gt_live_');
      const minutes = (new Date(link.body.expiresAt).getTime() - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(14);
      expect(minutes).toBeLessThanOrEqual(15);

      const token = url.searchParams.get('token')!;
      const page = await t.http().get(`${API}/labels/print`).query({ token });
      expect(page.status).toBe(200);
      expect(page.text).toContain(order.trackingNumber);
      expect(page.headers['referrer-policy']).toBe('no-referrer');

      // Tampering: another order id, another brand, a changed expiry, garbage.
      const [ids, brand, exp, mac] = token.split('.');
      const forged = [`${foreign.id}.${brand}.${exp}.${mac}`, `${ids}.${brand}.${Number(exp) + 9999}.${mac}`, `${ids}.other.${exp}.${mac}`, 'garbage', ''];
      for (const bad of forged) {
        const res = await t.http().get(`${API}/labels/print`).query({ token: bad });
        expect([bad.slice(0, 12), res.status, res.body.code]).toEqual([bad.slice(0, 12), 403, 'LABEL_LINK_INVALID']);
      }
      const expired = labelToken(order.id, nileBrandId, Date.now() - 16 * 60_000).token;
      const old = await t.http().get(`${API}/labels/print`).query({ token: expired });
      expect([old.status, old.body.code]).toEqual([410, 'LABEL_LINK_EXPIRED']);

      expect((await nile.post(`${API}/orders/${foreign.id}/label-link`)).status).toBe(404);
    });

    it('prints several orders from one link, only the brand’s own', async () => {
      const link = await nile.post(`${API}/orders/labels/link`).send({ ids: [order.id, second.id, foreign.id] });
      expect(link.status).toBe(200);
      expect(link.body.count).toBe(2);
      expect(link.body.trackingNumbers.sort()).toEqual([order.trackingNumber, second.trackingNumber].sort());
      const page = await t.http().get(`${API}/labels/print`).query({ token: new URL(link.body.url).searchParams.get('token')! });
      expect(page.status).toBe(200);
      expect(page.text).toContain(order.trackingNumber);
      expect(page.text).toContain(second.trackingNumber);
      expect(page.text).not.toContain(foreign.trackingNumber);
      expect(page.text.match(/<section class="label">/g)).toHaveLength(2);

      expect((await nile.post(`${API}/orders/labels/link`).send({ ids: [foreign.id] })).status).toBe(404);
      expect((await nile.post(`${API}/orders/labels/link`).send({ ids: [] })).status).toBe(400);
      expect((await nile.post(`${API}/orders/labels/link`).send({ ids: ['a.b'] })).status).toBe(400);
      expect((await nile.post(`${API}/orders/labels/link`).send({ ids: Array.from({ length: 51 }, (_, i) => `id${i}`) })).status).toBe(400);
    });

    it('encodes Code 128 (set B) with the right check symbol', () => {
      // By hand: 104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7 = 879, and 879 mod 103 = 55.
      expect(code128Values('PJJ123C')).toEqual([104, 48, 42, 42, 17, 18, 19, 35, 55, 106]);
      const values = code128Values('GT1856144405');
      expect(values[0]).toBe(104);
      expect(values[values.length - 1]).toBe(106);
      const data = values.slice(1, -2);
      expect(values[values.length - 2]).toBe((104 + data.reduce((sum, v, i) => sum + v * (i + 1), 0)) % 103);
      // 11 modules per symbol, 13 for the stop pattern; starts and ends with a bar.
      const modules = code128Modules('GT1856144405');
      expect(modules.length).toBe((values.length - 1) * 11 + 13);
      expect(modules.startsWith('11010010000')).toBe(true); // Start B
      expect(modules.endsWith('1100011101011')).toBe(true); // Stop
      expect(() => code128Values('عربي')).toThrow();
    });
  });

  describe('developer reference', () => {
    let reference: any;
    beforeAll(async () => {
      const res = await t.http().get(`${API}/developers/reference`);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toContain('max-age=300');
      reference = res.body;
    });

    it('documents every subscribable event with an example, in both languages', () => {
      const documented = reference.webhooks.events.map((e: any) => e.event);
      for (const event of WEBHOOK_EVENTS) expect(documented).toContain(event);
      for (const e of reference.webhooks.events) {
        expect(e.when.en.length).toBeGreaterThan(10);
        expect(e.when.ar).toMatch(/[؀-ۿ]/);
        expect(keysOf(e.example)).toEqual(['createdAt', 'data', 'event', 'id']);
        expect(e.example.event).toBe(e.event);
        expect(e.example.id).toMatch(/^evt_/);
      }
      expect(reference.webhooks).toMatchObject({ signatureHeader: 'X-GoTurtle-Signature', eventHeader: 'X-GoTurtle-Event', deliveryHeader: 'X-GoTurtle-Delivery', toleranceSeconds: 300 });
      expect(reference.webhooks.retryAfterSeconds.length).toBeGreaterThan(3);
      expect(reference.idempotency).toMatchObject({ header: 'Idempotency-Key', replayedHeader: 'Idempotent-Replayed', retentionDays: 30 });
      expect(reference.sandbox.available).toBe(false);
    });

    it('shows example payloads with exactly the fields real events carry', async () => {
      const owner = await t.as('brandGadgets');
      const endpoint = await owner.post(`${API}/webhooks/endpoints`).send({ url: 'https://hooks.gadgets.example/goturtle', events: ['*'], description: 'reference check' });
      expect(endpoint.status).toBe(201);
      try {
        const created = await gadgets.post(`${API}/orders`).send(orderBody({ brandReference: unique('REF') }));
        expect(created.status).toBe(201);
        expect((await gadgets.post(`${API}/orders/${created.body.id}/cancel`).send({ reason: 'reference check' })).status).toBeLessThan(300);

        const seen = new Map<string, any>();
        for (let i = 0; i < 80 && !(seen.has('order.created') && seen.has('order.status_changed') && seen.has('order.cancelled')); i++) {
          const rows = await t.db.select().from(s.webhookDeliveries).where(eq(s.webhookDeliveries.endpointId, endpoint.body.id));
          for (const row of rows) seen.set(row.event, row.payload);
          await wait(50);
        }
        for (const event of ['order.created', 'order.status_changed', 'order.cancelled']) {
          const real = seen.get(event);
          const example = reference.webhooks.events.find((e: any) => e.event === event).example;
          expect([event, !!real]).toEqual([event, true]);
          expect([event, keysOf(real)]).toEqual([event, keysOf(example)]);
          expect([event, keysOf(real.data)]).toEqual([event, keysOf(example.data)]);
        }
        expect(seen.get('order.cancelled').data).toMatchObject({ orderId: created.body.id, trackingNumber: created.body.trackingNumber, status: 'CANCELLED', previousStatus: 'CREATED' });
      } finally {
        await owner.delete(`${API}/webhooks/endpoints/${endpoint.body.id}`);
      }
    });

    it('lists error codes that the API really answers with, in the documented shape', async () => {
      const codes = new Map<string, any>(reference.errors.codes.map((c: any) => [c.code, c]));
      for (const c of reference.errors.codes) {
        expect(['fix', 'retry', 'auth', 'ignore']).toContain(c.action);
        expect(c.meaning.ar).toMatch(/[؀-ۿ]/);
      }
      const body = orderBody({ brandReference: unique('ERR') });
      await nile.post(`${API}/orders`).send(body);
      const probes: Array<[string, () => Promise<any>]> = [
        ['DUPLICATE_REFERENCE', () => nile.post(`${API}/orders`).send(body)],
        ['INVALID_PHONE', () => nile.post(`${API}/orders`).send(orderBody({ recipient: { name: 'Landline', phone: '0223456789' } }))],
        ['ZONE_NOT_DETECTED', () => nile.post(`${API}/orders`).send(orderBody({ address: { line: 'Somewhere far away with no district' } }))],
        ['NOT_FOUND', () => nile.get(`${API}/orders/doesnotexist`)],
      ];
      for (const [code, probe] of probes) {
        const res = await probe();
        expect([code, res.body.code, res.status]).toEqual([code, code, codes.get(code).status]);
        expect(keysOf(res.body).filter((k) => k !== 'details')).toEqual(keysOf(reference.errors.envelope).filter((k) => k !== 'details'));
      }
      // Cancelling twice: the second answer is the documented "nothing to do".
      const order = await nile.post(`${API}/orders`).send(orderBody());
      await nile.post(`${API}/orders/${order.body.id}/cancel`).send({});
      const twice = await nile.post(`${API}/orders/${order.body.id}/cancel`).send({});
      expect([twice.status, twice.body.code]).toEqual([codes.get('NOT_CANCELLABLE').status, 'NOT_CANCELLABLE']);
    });
  });

  describe('Postman collection', () => {
    it('is generated from the live API description and covers every listed request', async () => {
      const res = await t.http().get(`${API}/developers/postman-collection`).set('Host', 'goturtle.test').set('X-Forwarded-Proto', 'https');
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('goturtle-api.postman_collection.json');
      const c = res.body;
      expect(c.info.schema).toBe('https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
      expect(c._missingFromOpenApi).toBeUndefined();
      expect(c.variable.find((v: any) => v.key === 'baseUrl').value).toBe('https://goturtle.test');
      expect(c.variable.find((v: any) => v.key === 'apiKey').value).toBe('gt_live_REPLACE_ME');
      expect(c.auth).toMatchObject({ type: 'apikey' });

      const requests = c.item.flatMap((folder: any) => folder.item);
      expect(requests).toHaveLength(POSTMAN_OPERATIONS.length);
      for (const r of requests) {
        expect(r.request.url.raw.startsWith('{{baseUrl}}/api/v1/')).toBe(true);
        expect(r.request.description.length).toBeGreaterThan(5);
        if (r.request.body) expect(() => JSON.parse(r.request.body.raw)).not.toThrow();
      }
      const create = requests.find((r: any) => r.name === 'Create a shipment');
      expect(create.request.header.map((h: any) => h.key)).toEqual(expect.arrayContaining(['Content-Type', 'Idempotency-Key']));
      expect(JSON.stringify(c)).not.toMatch(/gt_live_(?!REPLACE_ME)/);

      // The example body in the collection is accepted by the API as it is.
      const body = JSON.parse(create.request.body.raw);
      const made = await nile.post(`${API}/orders`).send({ ...body, brandReference: unique('PM') });
      expect(made.status).toBe(201);
      const quoteItem = requests.find((r: any) => r.name === 'Quote a delivery fee');
      const quoted = await nile.post(`${API}/pricing/quote`).send(JSON.parse(quoteItem.request.body.raw));
      expect(quoted.status).toBeLessThan(300);
      expect(quoted.body.quote.totalFeesCents).toBeGreaterThan(0);
    });
  });
});
