import { createHmac } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { and, desc, eq, ne } from 'drizzle-orm';
import request from 'supertest';
import { DomainEvents } from '@goturtle/shared';
import { createPlatformTestApp, uniquePhone, waitFor, type PlatformTestContext } from './platform-factories';
import { JobsService } from '../src/core/jobs.service';
import { DomainError } from '../src/common/errors';
import { config } from '../src/config';
import * as s from '../src/db/schema';
import { IntegrationEventsService, REDACTED, redactSecrets } from '../src/modules/integrations/integration-events.service';
import { StoreSyncService } from '../src/modules/integrations/store-sync.service';
import { SHOPIFY_API_VERSION } from '../src/modules/integrations/store-clients.service';
import { nextLink } from '../src/modules/integrations/store-import.service';
import { importRuleViolation, withDefaultSettings } from '../src/modules/integrations/connectors';

const API = '/api/v1';
const rnd = () => Math.floor(Math.random() * 1_000_000_000);
const sign = (secret: string, raw: string) => createHmac('sha256', secret).update(raw).digest('base64');
const localPhone = () => uniquePhone('10').replace('+20', '0');

interface StoreCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}
type StoreReply = { status?: number; json?: unknown; text?: string; headers?: Record<string, string> } | undefined;

/**
 * Store connectors: event log, replay, status sync back to the store, order
 * import / reconciliation, one-click webhooks and import rules. Store APIs
 * are mocked at `fetch` (supertest talks to the app over http, not fetch).
 */
describe('Store connectors (e2e)', () => {
  let t: PlatformTestContext;
  let calls: StoreCall[] = [];
  let fetchSpy: jest.SpiedFunction<typeof fetch> | null = null;

  /** Routes store API calls to `handler`; anything it does not answer gets a 404. */
  function mockStore(handler: (c: StoreCall) => StoreReply) {
    calls = [];
    fetchSpy?.mockRestore();
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
      const raw = init?.body;
      let body: unknown = null;
      if (typeof raw === 'string') {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      } else if (raw instanceof URLSearchParams) body = Object.fromEntries(raw);
      const call: StoreCall = { url: String(input), method: init?.method ?? 'GET', headers, body };
      calls.push(call);
      const r = handler(call) ?? { status: 404, json: { errors: 'Not Found' } };
      return new Response(r.text ?? (r.json === undefined ? '' : JSON.stringify(r.json)), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
    });
  }

  const shopifyOrder = (over: Record<string, unknown> = {}) => {
    const phone = localPhone();
    return {
      id: rnd(), name: `#S${rnd()}`, currency: 'EGP', total_price: '750.00', financial_status: 'pending', payment_gateway_names: ['Cash on Delivery (COD)'], phone,
      shipping_address: { first_name: 'Mona', last_name: 'Samir', address1: '12 Abbas El Akkad St', city: 'Nasr City', province: 'Cairo', phone },
      line_items: [{ title: 'Linen shirt', quantity: 2, grams: 250 }],
      ...over,
    };
  };

  const wooOrder = (over: Record<string, unknown> = {}) => {
    const phone = localPhone();
    return {
      id: rnd(), number: String(rnd()), status: 'processing', currency: 'EGP', total: '420.00', payment_method: 'cod', payment_method_title: 'Cash on delivery',
      billing: { first_name: 'Heba', last_name: 'Nabil', address_1: '5 Road 9', city: 'Maadi', state: 'Cairo', phone },
      line_items: [{ name: 'Face cream', quantity: 1 }],
      ...over,
    };
  };

  async function connect(who: 'brandNile' | 'brandGadgets' | 'brandBloom', body: Record<string, unknown>) {
    const owner = await t.as(who);
    const res = await owner.post(`${API}/integrations`).send(body);
    expect(res.status).toBe(201);
    return { owner, conn: res.body as { id: string; inboundSecret: string; brandId: string; settings: any; credentialsSet: Record<string, boolean>; webhookUrl: string } };
  }

  const shopifyDomain = () => `gt-test-${rnd()}.myshopify.com`;

  const sendShopify = (conn: { id: string }, secret: string, order: unknown, topic = 'orders/create', signature?: string) => {
    const raw = JSON.stringify(order);
    return request(t.app.getHttpServer())
      .post(`${API}/integrations/shopify/${conn.id}/orders`)
      .set('Content-Type', 'application/json').set('X-Shopify-Topic', topic).set('X-Shopify-Hmac-Sha256', signature ?? sign(secret, raw)).send(raw);
  };

  const sendWoo = (conn: { id: string }, secret: string, order: unknown, topic = 'order.created') => {
    const raw = JSON.stringify(order);
    return request(t.app.getHttpServer())
      .post(`${API}/integrations/woocommerce/${conn.id}/orders`)
      .set('Content-Type', 'application/json').set('X-WC-Webhook-Topic', topic).set('X-WC-Webhook-Signature', sign(secret, raw)).send(raw);
  };

  const eventsOf = (connectionId: string) => t.db.select().from(s.integrationEvents).where(eq(s.integrationEvents.connectionId, connectionId)).orderBy(s.integrationEvents.createdAt, s.integrationEvents.id);
  const connectionRow = async (id: string) => (await t.db.select().from(s.integrationConnections).where(eq(s.integrationConnections.id, id)))[0];
  const orderByExternalId = async (externalId: string) => (await t.db.select().from(s.orders).where(eq(s.orders.externalId, externalId)))[0];

  const statusChange = (o: { id: string; trackingNumber: string; brandId: string }, to: string, over: Record<string, unknown> = {}) =>
    ({ orderId: o.id, trackingNumber: o.trackingNumber, brandId: o.brandId, courierId: null, from: 'CREATED', to, actorType: 'USER', actorId: null, at: new Date(), ...over }) as never;

  beforeAll(async () => {
    t = await createPlatformTestApp();
  });

  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await t.close();
  });

  // ------------------------------------------------------------------ event log

  describe('event log', () => {
    it('records every inbound event with its outcome, and scopes it to the brand', async () => {
      const { owner, conn } = await connect('brandNile', { provider: 'SHOPIFY', shopDomain: shopifyDomain() });
      const order = shopifyOrder();

      expect((await sendShopify(conn, conn.inboundSecret, order)).body).toMatchObject({ ok: true, action: 'created' });
      expect((await sendShopify(conn, conn.inboundSecret, order)).body).toMatchObject({ action: 'duplicate' });
      expect((await sendShopify(conn, conn.inboundSecret, order)).body).toMatchObject({ action: 'duplicate' });
      expect((await sendShopify(conn, conn.inboundSecret, order, 'orders/create', 'bm90LXRoZS1zaWduYXR1cmU=')).status).toBe(401);
      // A failed security check asks for attention until the store proves it has the right secret again.
      expect((await owner.get(`${API}/integrations/events`).query({ connectionId: conn.id, attention: 'true' })).body.data).toHaveLength(1);
      expect((await owner.get(`${API}/integrations/${conn.id}`)).body.health.attention).toBe(1);
      expect((await sendShopify(conn, conn.inboundSecret, order, 'orders/fulfilled')).body).toMatchObject({ action: 'ignored' });

      const created = await orderByExternalId(String(order.id));
      const list = await owner.get(`${API}/integrations/events`).query({ connectionId: conn.id, pageSize: 50 });
      expect(list.status).toBe(200);
      const rows = list.body.data as any[];
      const by = (kind: string, outcome: string) => rows.find((r) => r.kind === kind && r.outcome === outcome);

      expect(by('order.create', 'CREATED')).toMatchObject({ direction: 'INBOUND', origin: 'WEBHOOK', topic: 'orders/create', externalId: String(order.id), reference: order.name, orderId: created.id, trackingNumber: created.trackingNumber, provider: 'SHOPIFY' });
      // Two retries of the same order fold into one row.
      expect(rows.filter((r) => r.outcome === 'DUPLICATE')).toHaveLength(1);
      expect(by('order.create', 'DUPLICATE')).toMatchObject({ attempts: 2, trackingNumber: created.trackingNumber });
      // A failed signature check is logged, but the unverified body is not kept.
      expect(by('signature', 'REJECTED')).toMatchObject({ hasPayload: false, replayable: false });
      expect(by('signature', 'REJECTED').reason).toMatch(/signature/i);
      // ...and it stops asking for attention once a correctly signed webhook arrives.
      expect(by('signature', 'REJECTED').resolvedAt).toBeTruthy();
      expect(by('event', 'SKIPPED').reason).toContain('orders/fulfilled');
      // Orders that became shipments do not keep their payload.
      expect(by('order.create', 'CREATED').hasPayload).toBe(false);

      // Filters
      const rejected = await owner.get(`${API}/integrations/events`).query({ connectionId: conn.id, outcome: 'REJECTED,FAILED' });
      expect(rejected.body.data.map((r: any) => r.outcome)).toEqual(['REJECTED']);
      const search = await owner.get(`${API}/integrations/events`).query({ connectionId: conn.id, q: order.name.slice(1) });
      expect(search.body.data.length).toBeGreaterThanOrEqual(2);
      expect((await owner.get(`${API}/integrations/events`).query({ connectionId: conn.id, attention: 'true' })).body.data).toHaveLength(0);

      // Health on the connection matches the log.
      const detail = await owner.get(`${API}/integrations/${conn.id}`);
      expect(detail.body.health).toMatchObject({ attention: 0, inbound: { CREATED: 1, DUPLICATE: 1, REJECTED: 1, SKIPPED: 1 } });
      expect(detail.body.lastEventAt).toBeTruthy();
      expect(detail.body.capabilities).toMatchObject({ syncBack: true, importOrders: true, autoWebhooks: true, apiCredentials: false });

      // Another brand sees nothing of it; staff see it with the brand name.
      const other = await t.as('brandGadgets');
      expect((await other.get(`${API}/integrations/events`).query({ connectionId: conn.id })).body.data).toHaveLength(0);
      expect((await other.get(`${API}/integrations/events/${by('order.create', 'CREATED').id}`)).status).toBe(404);
      expect((await other.post(`${API}/integrations/events/${by('signature', 'REJECTED').id}/replay`)).status).toBe(404);
      const admin = await t.as('admin');
      const staffList = await admin.get(`${API}/integrations/events`).query({ connectionId: conn.id, direction: 'INBOUND' });
      expect(staffList.status).toBe(200);
      expect(staffList.body.data[0].brandName).toBeTruthy();
      expect((await admin.get(`${API}/integrations/events`).query({ brandId: conn.brandId, provider: 'SHOPIFY' })).body.meta.total).toBeGreaterThanOrEqual(4);
    });

    it('keeps a redacted, size-capped payload only for events worth replaying', async () => {
      const { owner, conn } = await connect('brandNile', { provider: 'SHOPIFY', shopDomain: shopifyDomain() });
      const bad = shopifyOrder({ phone: '12345', shipping_address: { first_name: 'No', last_name: 'Phone', address1: '1 Tahrir Sq', city: 'Cairo', phone: '12345' }, token: 'c0ffee-order-token', checkout_token: 'chk_1', payment_details: { credit_card_number: '•••• 4242', password: 'hunter2' }, note: 'shpat_0123456789abcdef' });
      const res = await sendShopify(conn, conn.inboundSecret, bad);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: false, action: 'rejected' });

      const [ev] = (await eventsOf(conn.id)).filter((e) => e.outcome === 'REJECTED');
      const detail = await owner.get(`${API}/integrations/events/${ev.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body).toMatchObject({ replayable: true, hasPayload: true, reference: bad.name });
      expect(detail.body.reason).toContain('INVALID_PHONE');
      const body = detail.body.payload.body;
      expect(body.token).toBe(REDACTED);
      expect(body.checkout_token).toBe(REDACTED);
      expect(body.payment_details).toEqual({ credit_card_number: REDACTED, password: REDACTED });
      expect(body.note).toBe(REDACTED); // token-looking value
      expect(body.shipping_address.address1).toBe('1 Tahrir Sq');
      expect(detail.body.payload.headers).toEqual({ 'x-shopify-topic': 'orders/create' });
      expect(JSON.stringify(detail.body)).not.toContain('c0ffee-order-token');

      // Oversized payloads are logged without a body, so they cannot be replayed.
      const huge = shopifyOrder({ phone: 'x', shipping_address: { first_name: 'Big', address1: '1 Tahrir Sq', phone: 'x' }, note_attributes: [{ name: 'blob', value: 'x'.repeat(120_000) }] });
      await sendShopify(conn, conn.inboundSecret, huge);
      const big = (await eventsOf(conn.id)).find((e) => e.externalId === String(huge.id))!;
      expect(big).toMatchObject({ outcome: 'REJECTED', payload: null, replayable: false });
      expect(big.reason).toContain('payload too large');
      expect((await owner.post(`${API}/integrations/events/${big.id}/replay`)).body.code).toBe('NOT_REPLAYABLE');
    });

    it('redacts secrets by key and by value', () => {
      expect(redactSecrets({ a: 1, api_key: 'k', nested: [{ Authorization: 'Bearer abc', ok: 'fine' }], order_key: 'wc_order_x', text: 'ck_0123456789abcdef' })).toEqual({
        a: 1, api_key: REDACTED, nested: [{ Authorization: REDACTED, ok: 'fine' }], order_key: REDACTED, text: REDACTED,
      });
    });

    it('prunes old events and drops payloads that are no longer needed', async () => {
      const { conn } = await connect('brandBloom', { provider: 'SHOPIFY', shopDomain: shopifyDomain() });
      const days = (n: number) => new Date(Date.now() - n * 86_400_000);
      const base = { connectionId: conn.id, brandId: conn.brandId, direction: 'INBOUND' as const, kind: 'order.create', payload: { body: { id: 1 } }, payloadBytes: 20, replayable: true };
      await t.db.insert(s.integrationEvents).values([
        { ...base, outcome: 'REJECTED', reference: 'ancient', createdAt: days(120) },
        { ...base, outcome: 'SKIPPED', reference: 'old-skipped', createdAt: days(45) },
        { ...base, outcome: 'REJECTED', reference: 'old-rejected', createdAt: days(45) },
        { ...base, outcome: 'REJECTED', reference: 'old-resolved', createdAt: days(45), resolvedAt: days(40) },
        { ...base, outcome: 'SKIPPED', reference: 'recent', createdAt: days(2) },
      ]);
      const result = await t.get<IntegrationEventsService>(IntegrationEventsService).prune();
      expect(result.deleted).toBeGreaterThanOrEqual(1);
      const rows = Object.fromEntries((await eventsOf(conn.id)).map((e) => [e.reference, e]));
      expect(rows.ancient).toBeUndefined();
      expect(rows['old-skipped']).toMatchObject({ payload: null, replayable: false });
      expect(rows['old-resolved']).toMatchObject({ payload: null, replayable: false });
      expect(rows['old-rejected'].payload).toBeTruthy(); // still actionable
      expect(rows.recent.payload).toBeTruthy();
      // The sweep is a registered job.
      const ran = await t.get<JobsService>(JobsService).tick({ force: ['integrations.housekeeping'] });
      expect(ran.find((r) => r.name === 'integrations.housekeeping')).toMatchObject({ ran: true });
    });
  });

  // ------------------------------------------------------------------ replay

  describe('replay', () => {
    it('replays a rejected event through the same import path and clears the stale error', async () => {
      const { owner, conn } = await connect('brandNile', { provider: 'SHOPIFY', shopDomain: shopifyDomain() });
      const order = shopifyOrder();
      // The shipment is refused once for a business reason (e.g. the zone was not served yet).
      jest.spyOn(t.intake, 'create').mockRejectedValueOnce(new DomainError('ZONE_NOT_SERVED', 'We do not deliver to this area yet', HttpStatus.UNPROCESSABLE_ENTITY));
      const first = await sendShopify(conn, conn.inboundSecret, order);
      expect(first.body).toMatchObject({ ok: false, action: 'rejected' });
      expect(await connectionRow(conn.id)).toMatchObject({ status: 'ERROR' });
      expect((await connectionRow(conn.id)).lastError).toContain('ZONE_NOT_SERVED');
      const [rejected] = await eventsOf(conn.id);
      expect(rejected).toMatchObject({ outcome: 'REJECTED', replayable: true });

      // Staff without the manage permission cannot replay; another brand cannot even see it.
      const replay = await owner.post(`${API}/integrations/events/${rejected.id}/replay`);
      expect(replay.status).toBe(200);
      expect(replay.body.result).toMatchObject({ ok: true, action: 'created' });
      expect(replay.body.event).toMatchObject({ id: rejected.id, replayable: false });
      expect(replay.body.event.resolvedAt).toBeTruthy();
      expect(replay.body.event.replayedAt).toBeTruthy();

      const created = await orderByExternalId(String(order.id));
      expect(created.brandReference).toBe(order.name);
      const events = await eventsOf(conn.id);
      expect(events.find((e) => e.outcome === 'CREATED')).toMatchObject({ origin: 'REPLAY', replayOfId: rejected.id, orderId: created.id });
      // A success clears the stale ERROR.
      expect(await connectionRow(conn.id)).toMatchObject({ status: 'ACTIVE', lastError: null });
      expect((await owner.get(`${API}/integrations/${conn.id}`)).body.health.attention).toBe(0);

      // Replaying again is refused, and the store re-sending the order stays idempotent.
      const again = await owner.post(`${API}/integrations/events/${rejected.id}/replay`);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('NOT_REPLAYABLE');
      expect((await sendShopify(conn, conn.inboundSecret, order)).body).toMatchObject({ action: 'duplicate' });
      expect(await t.db.select().from(s.orders).where(eq(s.orders.externalId, String(order.id)))).toHaveLength(1);
    });

    it('keeps an event open when the replay fails again', async () => {
      const { owner, conn } = await connect('brandGadgets', { provider: 'WOOCOMMERCE', shopDomain: `shop-${rnd()}.example.com` });
      const order = wooOrder({ billing: { first_name: 'No', last_name: 'Phone', address_1: '5 Road 9', city: 'Maadi', phone: '000' } });
      expect((await sendWoo(conn, conn.inboundSecret, order)).body).toMatchObject({ action: 'rejected' });
      const [rejected] = await eventsOf(conn.id);
      const replay = await owner.post(`${API}/integrations/events/${rejected.id}/replay`);
      expect(replay.status).toBe(200);
      expect(replay.body.result).toMatchObject({ ok: false, action: 'rejected' });
      expect(replay.body.event).toMatchObject({ replayable: true, resolvedAt: null });
      expect(replay.body.event.replayedAt).toBeTruthy();
      // Same order, same reason: still one row.
      expect((await eventsOf(conn.id)).filter((e) => e.outcome === 'REJECTED')).toHaveLength(1);
    });

    it('logs events that arrive while paused and lets the brand replay them after resuming', async () => {
      const { owner, conn } = await connect('brandBloom', { provider: 'WOOCOMMERCE', shopDomain: `shop-${rnd()}.example.com` });
      expect((await owner.patch(`${API}/integrations/${conn.id}`).send({ status: 'PAUSED' })).status).toBe(200);
      const order = wooOrder();
      expect((await sendWoo(conn, conn.inboundSecret, order)).body).toMatchObject({ ok: true, action: 'ignored', reason: 'Connection is paused' });
      expect(await orderByExternalId(String(order.id))).toBeUndefined();
      const [skipped] = await eventsOf(conn.id);
      expect(skipped).toMatchObject({ outcome: 'SKIPPED', reason: 'Connection is paused', replayable: true });

      await owner.patch(`${API}/integrations/${conn.id}`).send({ status: 'ACTIVE' });
      const replay = await owner.post(`${API}/integrations/events/${skipped.id}/replay`);
      expect(replay.body.result).toMatchObject({ action: 'created' });
      expect((await orderByExternalId(String(order.id))).source).toBe('WOOCOMMERCE');
    });

    it('logs cancellations and settles what was open for that order', async () => {
      const { conn } = await connect('brandBloom', { provider: 'SHOPIFY', shopDomain: shopifyDomain() });
      const order = shopifyOrder();
      await sendShopify(conn, conn.inboundSecret, order);
      expect((await sendShopify(conn, conn.inboundSecret, { id: order.id, name: order.name }, 'orders/cancelled')).body).toMatchObject({ action: 'cancelled' });
      const events = await eventsOf(conn.id);
      const cancel = events.find((e) => e.kind === 'order.cancel')!;
      expect(cancel).toMatchObject({ outcome: 'CANCELLED', topic: 'orders/cancelled', reference: order.name });
      expect(cancel.trackingNumber).toBe((await orderByExternalId(String(order.id))).trackingNumber);
      // A cancellation for an order we never had is a skip with a reason, not an error.
      const unknown = await sendShopify(conn, conn.inboundSecret, { id: rnd(), name: '#nope' }, 'orders/cancelled');
      expect(unknown.body).toMatchObject({ ok: true, action: 'not_cancelled' });
      expect((await eventsOf(conn.id)).find((e) => e.reference === '#nope')).toMatchObject({ outcome: 'SKIPPED', reason: 'No shipment exists for this store order' });
    });
  });

  // ------------------------------------------------------------------ import rules

  describe('import rules', () => {
    it('defaults import everything; rules skip by payment and store status, with a reason in the log', async () => {
      const { owner, conn } = await connect('brandNile', { provider: 'SHOPIFY', shopDomain: shopifyDomain() });
      expect(conn.settings.importRules).toEqual({ payment: 'ANY', skipUnpaid: false, statuses: [] });

      const paid = shopifyOrder({ financial_status: 'paid', payment_gateway_names: ['paymob'] });
      expect((await sendShopify(conn, conn.inboundSecret, paid)).body).toMatchObject({ action: 'created' });

      const patched = await owner.patch(`${API}/integrations/${conn.id}`).send({ settings: { importRules: { payment: 'COD_ONLY' } } });
      expect(patched.status).toBe(200);
      expect(patched.body.settings.importRules).toEqual({ payment: 'COD_ONLY', skipUnpaid: false, statuses: [] });
      const prepaid = shopifyOrder({ financial_status: 'paid', payment_gateway_names: ['paymob'] });
      const skipped = await sendShopify(conn, conn.inboundSecret, prepaid);
      expect(skipped.body).toMatchObject({ ok: true, action: 'ignored' });
      expect(skipped.body.reason).toContain('cash-on-delivery');
      expect(await orderByExternalId(String(prepaid.id))).toBeUndefined();
      const ev = (await eventsOf(conn.id)).find((e) => e.externalId === String(prepaid.id))!;
      expect(ev).toMatchObject({ outcome: 'SKIPPED', replayable: true });
      expect((await sendShopify(conn, conn.inboundSecret, shopifyOrder())).body).toMatchObject({ action: 'created' });

      // Relaxing the rule and replaying the skipped event imports it.
      await owner.patch(`${API}/integrations/${conn.id}`).send({ settings: { importRules: { payment: 'ANY', skipUnpaid: true } } });
      expect((await owner.post(`${API}/integrations/events/${ev.id}/replay`)).body.result).toMatchObject({ action: 'created' });

      // skipUnpaid: an online order whose payment is still pending waits; the orders/paid webhook imports it.
      const pending = shopifyOrder({ financial_status: 'pending', payment_gateway_names: ['paymob'] });
      expect((await sendShopify(conn, conn.inboundSecret, pending)).body.reason).toContain('payment has not gone through');
      expect((await sendShopify(conn, conn.inboundSecret, { ...pending, financial_status: 'paid' }, 'orders/paid')).body).toMatchObject({ action: 'created' });
      const pendingEvents = (await eventsOf(conn.id)).filter((e) => e.externalId === String(pending.id));
      expect(pendingEvents.find((e) => e.outcome === 'SKIPPED')!.resolvedAt).toBeTruthy();
    });

    it('filters WooCommerce orders by the store status in the rule', async () => {
      const { owner, conn } = await connect('brandGadgets', { provider: 'WOOCOMMERCE', shopDomain: `shop-${rnd()}.example.com`, settings: { importRules: { statuses: ['Processing'] } } });
      expect(conn.settings.importRules.statuses).toEqual(['processing']);
      const onHold = wooOrder({ status: 'on-hold' });
      const res = await sendWoo(conn, conn.inboundSecret, onHold);
      expect(res.body).toMatchObject({ action: 'ignored' });
      expect(res.body.reason).toContain('on-hold');
      // The same order moving to processing is imported by the update webhook.
      expect((await sendWoo(conn, conn.inboundSecret, { ...onHold, status: 'processing' }, 'order.updated')).body).toMatchObject({ action: 'created' });
      expect((await owner.patch(`${API}/integrations/${conn.id}`).send({ settings: { importRules: { payment: 'SOMETIMES' } } })).status).toBe(400);
    });

    it('evaluates rules as a pure function', () => {
      const rules = withDefaultSettings({ importRules: { payment: 'PREPAID_ONLY', skipUnpaid: true, statuses: ['paid'] } }).importRules;
      expect(importRuleViolation(rules, { status: 'paid', paid: true }, 'PREPAID')).toBeNull();
      expect(importRuleViolation(rules, { status: 'paid', paid: true }, 'COD')).toContain('paid online');
      expect(importRuleViolation(rules, { status: 'pending', paid: false }, 'PREPAID')).toContain('pending');
      expect(importRuleViolation({ ...rules, statuses: [] }, { status: 'pending', paid: false }, 'PREPAID')).toContain('not gone through');
      // No rules stored (existing connections): nothing is ever skipped.
      expect(importRuleViolation(withDefaultSettings(null).importRules, { status: 'whatever', paid: false }, 'PREPAID')).toBeNull();
    });
  });

  // ------------------------------------------------------------------ status back to the store

  describe('status sync back to the store', () => {
    const shopifyBase = (domain: string) => `https://${domain}/admin/api/${SHOPIFY_API_VERSION}`;

    it('Shopify: fulfils with tracking, posts shipment statuses, is idempotent, retries transient failures', async () => {
      const domain = shopifyDomain();
      const { owner, conn } = await connect('brandNile', { provider: 'SHOPIFY', shopDomain: domain, credentials: { accessToken: 'shpat_test_token_1' } });
      expect(conn.settings.syncBack).toMatchObject({ enabled: true, notifyCustomer: false, map: { PICKED_UP: 'in_transit', OUT_FOR_DELIVERY: 'out_for_delivery', DELIVERED: 'delivered' } });
      const order = shopifyOrder();
      await sendShopify(conn, conn.inboundSecret, order);
      const o = await orderByExternalId(String(order.id));
      const base = `${shopifyBase(domain)}/orders/${order.id}`;
      const sync = t.get<StoreSyncService>(StoreSyncService);

      let fulfillments: any[] = [];
      let failEvents = 0;
      mockStore((c) => {
        if (c.method === 'GET' && c.url === `${base}/fulfillments.json`) return { json: { fulfillments } };
        if (c.method === 'GET' && c.url === `${base}/fulfillment_orders.json`) return { json: { fulfillment_orders: [{ id: 9001, status: 'open' }, { id: 9002, status: 'closed' }] } };
        if (c.method === 'POST' && c.url === `${shopifyBase(domain)}/fulfillments.json`) {
          fulfillments = [{ id: 7001, status: 'success', tracking_number: c.body.fulfillment.tracking_info.number, shipment_status: null }];
          return { status: 201, json: { fulfillment: fulfillments[0] } };
        }
        if (c.method === 'POST' && c.url === `${base}/fulfillments/7001/events.json`) {
          if (failEvents > 0) {
            failEvents--;
            return { status: 503, text: 'Service Unavailable' };
          }
          fulfillments[0].shipment_status = c.body.event.status;
          return { status: 201, json: { fulfillment_event: { id: 1, status: c.body.event.status } } };
        }
        return undefined;
      });

      // Picked up → fulfillment with tracking + "in_transit".
      const pickedUp = statusChange(o, 'PICKED_UP');
      expect(await sync.onStatusChanged(pickedUp)).toBe('SYNCED');
      const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/fulfillments.json'))!;
      expect(post.headers['x-shopify-access-token']).toBe('shpat_test_token_1');
      expect(post.body.fulfillment).toEqual({
        line_items_by_fulfillment_order: [{ fulfillment_order_id: 9001 }],
        tracking_info: { company: 'GoTurtle', number: o.trackingNumber, url: `${config.appUrl}/t/${o.trackingNumber}` },
        notify_customer: false,
      });
      expect(calls.at(-1)).toMatchObject({ method: 'POST', url: `${base}/fulfillments/7001/events.json`, body: { event: { status: 'in_transit' } } });
      let events = (await eventsOf(conn.id)).filter((e) => e.direction === 'OUTBOUND');
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ kind: 'status.sync', topic: 'PICKED_UP', outcome: 'SYNCED', orderId: o.id, trackingNumber: o.trackingNumber, reference: order.name, attempts: 1, nextAttemptAt: null });

      // The same change delivered twice is not sent twice.
      const before = calls.length;
      expect(await sync.onStatusChanged(pickedUp)).toBe('ignored');
      expect(calls.length).toBe(before);

      // Statuses with no mapping, or orders that did not come from a store, are ignored.
      expect(await sync.onStatusChanged(statusChange(o, 'RECEIVED_AT_HUB'))).toBe('ignored');
      expect(await sync.onStatusChanged(statusChange(o, 'CANCELLED', { actorType: 'INTEGRATION' }))).toBe('ignored');

      // Out for delivery: the store is down → queued for retry with backoff.
      failEvents = 1;
      expect(await sync.onStatusChanged(statusChange(o, 'OUT_FOR_DELIVERY'))).toBe('PENDING');
      events = (await eventsOf(conn.id)).filter((e) => e.direction === 'OUTBOUND');
      const queued = events.find((e) => e.topic === 'OUT_FOR_DELIVERY')!;
      expect(queued).toMatchObject({ outcome: 'PENDING', attempts: 1, httpStatus: 503 });
      expect(queued.reason).toContain('503');
      expect(queued.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 30_000);
      expect((await owner.get(`${API}/integrations/${conn.id}`)).body.health.retrying).toBe(1);
      expect((await connectionRow(conn.id)).status).toBe('ACTIVE'); // a hiccup is not an error yet

      // Not due yet → the job leaves it; once due it goes through without creating a second fulfillment.
      const jobs = t.get<JobsService>(JobsService);
      await jobs.tick({ force: ['integrations.sync'] });
      expect((await eventsOf(conn.id)).find((e) => e.id === queued.id)!.outcome).toBe('PENDING');
      await t.db.update(s.integrationEvents).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(s.integrationEvents.id, queued.id));
      await jobs.tick({ force: ['integrations.sync'] });
      expect((await eventsOf(conn.id)).find((e) => e.id === queued.id)).toMatchObject({ outcome: 'SYNCED', attempts: 2, nextAttemptAt: null });
      expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/fulfillments.json'))).toHaveLength(1);
      expect(fulfillments[0].shipment_status).toBe('out_for_delivery');

      // Delivered through the real event bus (listener wiring).
      t.events.emit(DomainEvents.OrderStatusChanged, statusChange(o, 'DELIVERED'));
      const delivered = await waitFor(async () => (await eventsOf(conn.id)).find((e) => e.topic === 'DELIVERED' && e.outcome === 'SYNCED'));
      expect(delivered.reason).toContain('delivered');
      expect(fulfillments[0].shipment_status).toBe('delivered');

      // The log shows outbound events to the brand.
      const out = await owner.get(`${API}/integrations/events`).query({ connectionId: conn.id, direction: 'OUTBOUND' });
      expect(out.body.data.map((e: any) => e.topic).sort()).toEqual(['DELIVERED', 'OUT_FOR_DELIVERY', 'PICKED_UP']);
      expect(JSON.stringify((await owner.get(`${API}/integrations/${conn.id}`)).body)).not.toContain('shpat_test_token_1');
    });

    it('Shopify: a permanent failure is marked FAILED with the reason, shows on the connection, and "try again" fixes it', async () => {
      const domain = shopifyDomain();
      const { owner, conn } = await connect('brandGadgets', { provider: 'SHOPIFY', shopDomain: domain, credentials: { accessToken: 'shpat_revoked' } });
      const order = shopifyOrder();
      await sendShopify(conn, conn.inboundSecret, order);
      const o = await orderByExternalId(String(order.id));
      const sync = t.get<StoreSyncService>(StoreSyncService);
      let forbidden = true;
      mockStore((c) => {
        if (forbidden) return { status: 403, json: { errors: 'This action requires merchant approval for write_fulfillments scope.' } };
        if (c.method === 'GET' && c.url.endsWith('/fulfillments.json')) return { json: { fulfillments: [] } };
        if (c.method === 'GET' && c.url.endsWith('/fulfillment_orders.json')) return { json: { fulfillment_orders: [{ id: 1, status: 'open' }] } };
        if (c.method === 'POST' && c.url.endsWith('/fulfillments.json')) return { status: 201, json: { fulfillment: { id: 55, shipment_status: null } } };
        if (c.method === 'POST' && c.url.endsWith('/events.json')) return { status: 201, json: { fulfillment_event: { id: 2 } } };
        return undefined;
      });
      // The order workflow never sees the failure.
      await expect(sync.onStatusChanged(statusChange(o, 'PICKED_UP'))).resolves.toBe('FAILED');
      const failed = (await eventsOf(conn.id)).find((e) => e.direction === 'OUTBOUND')!;
      expect(failed).toMatchObject({ outcome: 'FAILED', httpStatus: 403, nextAttemptAt: null, attempts: 1 });
      expect(failed.reason).toContain('permission');
      const row = await connectionRow(conn.id);
      expect(row.status).toBe('ERROR');
      expect(row.lastError).toContain(order.name);

      forbidden = false;
      const retry = await owner.post(`${API}/integrations/events/${failed.id}/replay`);
      expect(retry.status).toBe(200);
      expect(retry.body.result).toMatchObject({ ok: true, action: 'synced' });
      expect(retry.body.event).toMatchObject({ outcome: 'SYNCED' });
      expect(await connectionRow(conn.id)).toMatchObject({ status: 'ACTIVE', lastError: null });
      expect((await owner.post(`${API}/integrations/events/${failed.id}/replay`)).status).toBe(409);
    });

    it('Shopify: connections saved before sync-back was configurable keep fulfilling on delivery only', async () => {
      const domain = shopifyDomain();
      const { owner, conn } = await connect('brandBloom', { provider: 'SHOPIFY', shopDomain: domain, credentials: { accessToken: 'shpat_legacy' } });
      // What an existing row looks like: settings without the new keys.
      await t.db.update(s.integrationConnections).set({ settings: { autoCreate: true, defaultServiceLevel: 'STANDARD', defaultWeightGrams: 1000 } }).where(eq(s.integrationConnections.id, conn.id));
      const view = await owner.get(`${API}/integrations/${conn.id}`);
      expect(view.body.settings).toMatchObject({ reconcile: false, importRules: { payment: 'ANY', skipUnpaid: false, statuses: [] } });
      expect(view.body.settings.syncBack).toEqual({ enabled: true, notifyCustomer: false, map: { PICKED_UP: '', OUT_FOR_DELIVERY: '', DELIVERED: 'fulfill', FAILED_ATTEMPT: '', RETURNED: '', CANCELLED: '' } });

      const order = shopifyOrder();
      await sendShopify(conn, conn.inboundSecret, order);
      const o = await orderByExternalId(String(order.id));
      const sync = t.get<StoreSyncService>(StoreSyncService);
      mockStore((c) => {
        if (c.method === 'GET' && c.url.endsWith('/fulfillments.json')) return { json: { fulfillments: [] } };
        if (c.method === 'GET' && c.url.endsWith('/fulfillment_orders.json')) return { json: { fulfillment_orders: [{ id: 31, status: 'open' }] } };
        if (c.method === 'POST' && c.url.endsWith('/fulfillments.json')) return { status: 201, json: { fulfillment: { id: 77 } } };
        return undefined;
      });
      expect(await sync.onStatusChanged(statusChange(o, 'PICKED_UP'))).toBe('ignored');
      expect(await sync.onStatusChanged(statusChange(o, 'OUT_FOR_DELIVERY'))).toBe('ignored');
      expect(calls).toHaveLength(0);
      expect(await sync.onStatusChanged(statusChange(o, 'DELIVERED'))).toBe('SYNCED');
      expect(calls.map((c) => `${c.method} ${c.url.split('/').pop()}`)).toEqual(['GET fulfillments.json', 'GET fulfillment_orders.json', 'POST fulfillments.json']);

      // Already fulfilled in Shopify by someone else → nothing is changed.
      const other = shopifyOrder();
      await sendShopify(conn, conn.inboundSecret, other);
      mockStore((c) => (c.url.endsWith('/fulfillments.json') ? { json: { fulfillments: [{ id: 1, status: 'success', tracking_number: 'ARAMEX-1' }] } } : c.url.endsWith('/fulfillment_orders.json') ? { json: { fulfillment_orders: [{ id: 2, status: 'closed' }] } } : undefined));
      expect(await sync.onStatusChanged(statusChange(await orderByExternalId(String(other.id)), 'DELIVERED'))).toBe('SKIPPED');
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    });

    it('WooCommerce: sets the mapped status with tracking meta and adds a note; mapping is configurable', async () => {
      const host = `shop-${rnd()}.example.com`;
      const { owner, conn } = await connect('brandNile', { provider: 'WOOCOMMERCE', shopDomain: host, credentials: { consumerKey: 'ck_live_abc', consumerSecret: 'cs_live_def' } });
      expect(conn.settings.syncBack.map).toMatchObject({ PICKED_UP: 'note', DELIVERED: 'completed', CANCELLED: 'note' });
      const order = wooOrder();
      await sendWoo(conn, conn.inboundSecret, order);
      const o = await orderByExternalId(String(order.id));
      const sync = t.get<StoreSyncService>(StoreSyncService);
      const base = `https://${host}/wp-json/wc/v3/orders/${order.id}`;
      let status = 'processing';
      mockStore((c) => {
        if (c.method === 'GET' && c.url === base) return { json: { id: order.id, status } };
        if (c.method === 'PUT' && c.url === base) {
          status = c.body.status;
          return { json: { id: order.id, status } };
        }
        if (c.method === 'POST' && c.url === `${base}/notes`) return { status: 201, json: { id: 1 } };
        return undefined;
      });

      expect(await sync.onStatusChanged(statusChange(o, 'PICKED_UP'))).toBe('SYNCED');
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ method: 'POST', url: `${base}/notes`, body: { customer_note: false } });
      expect(calls[0].headers.authorization).toBe(`Basic ${Buffer.from('ck_live_abc:cs_live_def').toString('base64')}`);
      expect(calls[0].body.note).toContain(o.trackingNumber);
      expect(calls[0].body.note).toContain(`${config.appUrl}/t/${o.trackingNumber}`);

      calls = [];
      expect(await sync.onStatusChanged(statusChange(o, 'DELIVERED'))).toBe('SYNCED');
      expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT', 'POST']);
      expect(calls[1].body).toEqual({ status: 'completed', meta_data: [{ key: '_goturtle_tracking_number', value: o.trackingNumber }, { key: '_goturtle_tracking_url', value: `${config.appUrl}/t/${o.trackingNumber}` }] });

      // Per-connection mapping: a custom status on a failed attempt, customer notes on, pickup silent.
      const patched = await owner.patch(`${API}/integrations/${conn.id}`).send({ settings: { syncBack: { notifyCustomer: true, map: { FAILED_ATTEMPT: 'delivery-failed', PICKED_UP: '' } } } });
      expect(patched.status).toBe(200);
      expect(patched.body.settings.syncBack).toMatchObject({ enabled: true, notifyCustomer: true, map: { FAILED_ATTEMPT: 'delivery-failed', PICKED_UP: '', DELIVERED: 'completed' } });
      calls = [];
      expect(await sync.onStatusChanged(statusChange(o, 'FAILED_ATTEMPT'))).toBe('SYNCED');
      expect(calls[1].body.status).toBe('delivery-failed');
      expect(calls[2].body.customer_note).toBe(true);
      expect(await sync.onStatusChanged(statusChange(o, 'PICKED_UP', { at: new Date(Date.now() + 5000) }))).toBe('ignored');

      // Invalid mappings are refused; switching sync off stops everything.
      expect((await owner.patch(`${API}/integrations/${conn.id}`).send({ settings: { syncBack: { map: { DELIVERED: 'Not A Slug!' } } } })).body.code).toBe('INVALID_SYNC_MAP');
      expect((await owner.patch(`${API}/integrations/${conn.id}`).send({ settings: { syncBack: { map: { HUB: 'completed' } } } })).body.code).toBe('INVALID_SYNC_MAP');
      await owner.patch(`${API}/integrations/${conn.id}`).send({ settings: { syncBack: { enabled: false } } });
      calls = [];
      expect(await sync.onStatusChanged(statusChange(o, 'RETURNED'))).toBe('ignored');
      expect(calls).toHaveLength(0);
    });

    it('Salla, Zid, YouCan and EasyOrders: calls the documented status endpoints', async () => {
      const sync = t.get<StoreSyncService>(StoreSyncService);
      const owner = await t.as('brandGadgets');
      const brandId = (await t.login('brandGadgets')).user.brandId as string;
      const make = async (provider: string, credentials: Record<string, string>, externalId: string) => {
        const res = await owner.post(`${API}/integrations`).send({ provider, shopDomain: `store-${rnd()}.example.com`, credentials });
        expect(res.status).toBe(201);
        const { insertOrder } = await import('./platform-factories');
        const id = await insertOrder(t.db, { brandId, source: provider as never, externalId, brandReference: `REF-${rnd()}`, metadata: { integration: { provider, connectionId: res.body.id } } });
        const [o] = await t.db.select().from(s.orders).where(eq(s.orders.id, id));
        return { conn: res.body, o };
      };
      mockStore((c) => {
        if (c.url.includes('/fulfill') && c.url.includes('already')) return { status: 422, json: { code: 'ORDER-ALREADY-FULFILLED' } };
        return { status: c.url.includes('salla') ? 201 : 200, json: { success: true } };
      });

      const salla = await make('SALLA', { accessToken: 'salla-token' }, 'salla:556677');
      expect(salla.conn.settings.syncBack.map).toMatchObject({ PICKED_UP: 'shipped', OUT_FOR_DELIVERY: 'delivering', DELIVERED: 'delivered', CANCELLED: '' });
      expect(await sync.onStatusChanged(statusChange(salla.o, 'OUT_FOR_DELIVERY'))).toBe('SYNCED');
      expect(calls.at(-1)).toMatchObject({ method: 'POST', url: 'https://api.salla.dev/admin/v2/orders/556677/status', body: { slug: 'delivering' } });
      expect(calls.at(-1)!.headers.authorization).toBe('Bearer salla-token');
      expect(calls.at(-1)!.body.note).toContain(salla.o.trackingNumber);
      expect(calls.at(-1)!.body).not.toHaveProperty('send_status_sms');

      const zid = await make('ZID', { accessToken: 'zid-manager', authorizationToken: 'zid-auth' }, 'zid:8899');
      expect(await sync.onStatusChanged(statusChange(zid.o, 'PICKED_UP'))).toBe('SYNCED');
      expect(calls.at(-1)).toMatchObject({
        method: 'POST', url: 'https://api.zid.sa/v1/managers/store/orders/8899/change-order-status',
        body: { order_status: 'indelivery', tracking_number: zid.o.trackingNumber, tracking_url: `${config.appUrl}/t/${zid.o.trackingNumber}` },
      });
      expect(calls.at(-1)!.headers).toMatchObject({ authorization: 'Bearer zid-auth', 'x-manager-token': 'zid-manager' });

      const youcan = await make('YOUCAN', { accessToken: 'yc-token' }, 'youcan:ord-1');
      expect(await sync.onStatusChanged(statusChange(youcan.o, 'PICKED_UP'))).toBe('SYNCED');
      expect(calls.at(-1)).toMatchObject({ method: 'PUT', url: 'https://api.youcan.shop/orders/ord-1/fulfill', body: { tracking_number: youcan.o.trackingNumber } });
      // YouCan only knows "fulfilled": later milestones send nothing.
      const n = calls.length;
      expect(await sync.onStatusChanged(statusChange(youcan.o, 'DELIVERED'))).toBe('ignored');
      expect(calls.length).toBe(n);
      const fulfilled = await make('YOUCAN', { accessToken: 'yc-token' }, 'youcan:already-1');
      expect(await sync.onStatusChanged(statusChange(fulfilled.o, 'PICKED_UP'))).toBe('SKIPPED');

      const easy = await make('EASYORDERS', { accessToken: 'eo-key' }, 'easyorders:abc-123');
      expect(await sync.onStatusChanged(statusChange(easy.o, 'RETURNED'))).toBe('SYNCED');
      expect(calls.at(-1)).toMatchObject({ method: 'PATCH', url: 'https://api.easy-orders.net/api/v1/external-apps/orders/abc-123/status', body: { status: 'returning_from_delivery' } });
      expect(calls.at(-1)!.headers['api-key']).toBe('eo-key');

      // A webhook-only connection (no API credentials) never calls out.
      const bare = await make('SALLA', {}, 'salla:1');
      const m = calls.length;
      expect(await sync.onStatusChanged(statusChange(bare.o, 'DELIVERED'))).toBe('ignored');
      expect(calls.length).toBe(m);
    });
  });

  // ------------------------------------------------------------------ import & reconcile

  describe('import and reconcile', () => {
    it('Shopify: pulls recent orders page by page, idempotent with webhook-created orders, respecting rules', async () => {
      const domain = shopifyDomain();
      const { owner, conn } = await connect('brandNile', { provider: 'SHOPIFY', shopDomain: domain, credentials: { accessToken: 'shpat_import' }, settings: { importRules: { payment: 'COD_ONLY' } } });
      expect(conn.settings.reconcile).toBe(true);
      const viaWebhook = shopifyOrder();
      const toCancel = shopifyOrder();
      await sendShopify(conn, conn.inboundSecret, viaWebhook);
      await sendShopify(conn, conn.inboundSecret, toCancel);
      const fresh = shopifyOrder();
      const fresh2 = shopifyOrder();
      const prepaid = shopifyOrder({ financial_status: 'paid', payment_gateway_names: ['paymob'] });
      const shipped = shopifyOrder({ fulfillment_status: 'fulfilled' });
      const broken = shopifyOrder({ phone: 'n/a', shipping_address: { first_name: 'Bad', address1: '3 Street', phone: 'n/a' } });
      const cancelledBefore = shopifyOrder({ cancelled_at: new Date().toISOString() });
      const page1 = [viaWebhook, fresh, prepaid, shipped];
      const page2 = [{ ...toCancel, cancelled_at: new Date().toISOString() }, broken, cancelledBefore, fresh2];
      const second = `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/orders.json?limit=100&page_info=abc123`;
      mockStore((c) => {
        if (c.method !== 'GET') return undefined;
        if (c.url === second) return { json: { orders: page2 } };
        if (c.url.startsWith(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/orders.json?status=any&limit=100&created_at_min=`)) return { json: { orders: page1 }, headers: { link: `<${second}>; rel="next"` } };
        return undefined;
      });

      const res = await owner.post(`${API}/integrations/${conn.id}/import`).send({ days: 7 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ days: 7, fetched: 8, created: 2, duplicates: 1, cancelled: 1, rejected: 1, skipped: 3, failed: 0, truncated: false });
      expect(res.body.message).toContain('2 imported');
      const since = new URL(calls[0].url).searchParams.get('created_at_min')!;
      expect(Math.abs(Date.parse(since) - (Date.now() - 7 * 86_400_000))).toBeLessThan(60_000);
      expect(calls).toHaveLength(2);

      expect((await orderByExternalId(String(fresh.id))).source).toBe('SHOPIFY');
      expect(await orderByExternalId(String(prepaid.id))).toBeUndefined();
      expect(await orderByExternalId(String(shipped.id))).toBeUndefined();
      expect((await orderByExternalId(String(toCancel.id))).status).toBe('CANCELLED');
      const events = await eventsOf(conn.id);
      expect(events.find((e) => e.externalId === String(fresh.id))).toMatchObject({ outcome: 'CREATED', origin: 'IMPORT' });
      expect(events.find((e) => e.externalId === String(prepaid.id))).toMatchObject({ outcome: 'SKIPPED', origin: 'IMPORT' });
      expect(events.find((e) => e.externalId === String(broken.id))).toMatchObject({ outcome: 'REJECTED', origin: 'IMPORT', replayable: true });
      // Orders that already existed are not re-logged on every pull.
      expect(events.filter((e) => e.externalId === String(viaWebhook.id))).toHaveLength(1);
      expect(events.find((e) => e.kind === 'import.run')).toMatchObject({ outcome: 'SYNCED', origin: 'IMPORT' });
      expect((await connectionRow(conn.id)).lastReconcileAt).toBeTruthy();

      // Running it again changes nothing.
      const again = await owner.post(`${API}/integrations/${conn.id}/import`).send({});
      expect(again.body).toMatchObject({ created: 0, cancelled: 0, duplicates: 3 });
      expect(await t.db.select().from(s.orders).where(eq(s.orders.externalId, String(fresh.id)))).toHaveLength(1);
      // …and so does the webhook for an order the pull created.
      expect((await sendShopify(conn, conn.inboundSecret, fresh2)).body).toMatchObject({ action: 'duplicate' });

      expect((await owner.post(`${API}/integrations/${conn.id}/import`).send({ days: 400 })).status).toBe(400);
      expect((await (await t.as('brandGadgets')).post(`${API}/integrations/${conn.id}/import`).send({})).status).toBe(404);
    });

    it('reports a store that refuses the request, and platforms without an orders API', async () => {
      const { owner, conn } = await connect('brandBloom', { provider: 'SHOPIFY', shopDomain: shopifyDomain(), credentials: { accessToken: 'shpat_bad' } });
      mockStore(() => ({ status: 401, json: { errors: '[API] Invalid API key or access token' } }));
      const res = await owner.post(`${API}/integrations/${conn.id}/import`).send({ days: 1 });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('STORE_API_ERROR');
      expect((await eventsOf(conn.id)).find((e) => e.kind === 'import.run')).toMatchObject({ outcome: 'FAILED' });

      const noCreds = await connect('brandBloom', { provider: 'SHOPIFY', shopDomain: shopifyDomain() });
      expect((await owner.post(`${API}/integrations/${noCreds.conn.id}/import`).send({})).body.code).toBe('CREDENTIALS_MISSING');
      const salla = await connect('brandBloom', { provider: 'SALLA', shopDomain: `salla-${rnd()}.example.com`, credentials: { accessToken: 'x' } });
      expect(salla.conn.settings.reconcile).toBe(false);
      expect((await owner.post(`${API}/integrations/${salla.conn.id}/import`).send({})).body.code).toBe('IMPORT_NOT_SUPPORTED');
      expect((await owner.patch(`${API}/integrations/${salla.conn.id}`).send({ settings: { reconcile: true } })).body.code).toBe('IMPORT_NOT_SUPPORTED');
    });

    it('WooCommerce: pulls by status and cancels orders cancelled in the store', async () => {
      const host = `shop-${rnd()}.example.com`;
      const { owner, conn } = await connect('brandGadgets', { provider: 'WOOCOMMERCE', shopDomain: host, credentials: { consumerKey: 'ck_x', consumerSecret: 'cs_y' } });
      const existing = wooOrder();
      await sendWoo(conn, conn.inboundSecret, existing);
      const processing = wooOrder();
      const onHold = wooOrder({ status: 'on-hold' });
      mockStore((c) => {
        const u = new URL(c.url);
        if (c.method !== 'GET' || u.pathname !== '/wp-json/wc/v3/orders') return undefined;
        const status = u.searchParams.get('status');
        if (status === 'processing') return { json: [processing], headers: { 'x-wp-totalpages': '1' } };
        if (status === 'on-hold') return { json: [onHold] };
        if (status === 'cancelled') return { json: [{ ...existing, status: 'cancelled' }, wooOrder({ status: 'cancelled' })] };
        return { json: [] };
      });
      const res = await owner.post(`${API}/integrations/${conn.id}/import`).send({ days: 2 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ fetched: 4, created: 2, cancelled: 1, skipped: 1, rejected: 0 });
      expect(calls.map((c) => new URL(c.url).searchParams.get('status'))).toEqual(['processing', 'on-hold', 'cancelled']);
      const q = new URL(calls[0].url).searchParams;
      expect(q.get('per_page')).toBe('50');
      expect(q.get('after')).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
      expect((await orderByExternalId(String(existing.id))).status).toBe('CANCELLED');
      expect((await orderByExternalId(String(onHold.id))).source).toBe('WOOCOMMERCE');
    });

    it('reconciles periodically: missed webhooks are imported, quiet runs leave no noise, a refusing store shows as an error', async () => {
      const domain = shopifyDomain();
      const { owner, conn } = await connect('brandNile', { provider: 'SHOPIFY', shopDomain: domain, credentials: { accessToken: 'shpat_reconcile' } });
      const jobs = t.get<JobsService>(JobsService);
      // Only this connection is due.
      const onlyMine = () => t.db.update(s.integrationConnections).set({ lastReconcileAt: new Date() }).where(ne(s.integrationConnections.id, conn.id));
      const makeDue = () => t.db.update(s.integrationConnections).set({ lastReconcileAt: new Date(Date.now() - 3600_000) }).where(eq(s.integrationConnections.id, conn.id));
      const missed = shopifyOrder();
      let reply: StoreReply = { json: { orders: [missed] } };
      mockStore((c) => (c.url.includes(domain) && c.url.includes('/orders.json') ? reply : undefined));

      await onlyMine();
      const first = await jobs.tick({ force: ['integrations.reconcile'] });
      expect(first.find((r) => r.name === 'integrations.reconcile')!.result).toContain('imported 1');
      expect((await eventsOf(conn.id)).find((e) => e.externalId === String(missed.id))).toMatchObject({ outcome: 'CREATED', origin: 'RECONCILE' });
      // The window never reaches back before the connection existed.
      const since = Date.parse(new URL(calls[0].url).searchParams.get('created_at_min')!);
      expect(since).toBeGreaterThanOrEqual((await connectionRow(conn.id)).createdAt.getTime() - 1000);

      // Not due again within the interval; when due and nothing is new, nothing is logged.
      calls = [];
      await onlyMine();
      await jobs.tick({ force: ['integrations.reconcile'] });
      expect(calls).toHaveLength(0);
      const before = (await eventsOf(conn.id)).length;
      await makeDue();
      await jobs.tick({ force: ['integrations.reconcile'] });
      expect(calls).toHaveLength(1);
      expect((await eventsOf(conn.id)).length).toBe(before);

      // The token gets revoked → visible on the connection; fixed → cleared.
      reply = { status: 401, json: { errors: 'Invalid API key or access token' } };
      await makeDue();
      await jobs.tick({ force: ['integrations.reconcile'] });
      const broken = await connectionRow(conn.id);
      expect(broken.status).toBe('ERROR');
      expect(broken.lastError).toContain('Order check failed');
      expect((await eventsOf(conn.id)).find((e) => e.kind === 'import.run' && e.outcome === 'FAILED')).toBeTruthy();
      reply = { json: { orders: [] } };
      await makeDue();
      await jobs.tick({ force: ['integrations.reconcile'] });
      expect(await connectionRow(conn.id)).toMatchObject({ status: 'ACTIVE', lastError: null });

      // Switched off → never called.
      await owner.patch(`${API}/integrations/${conn.id}`).send({ settings: { reconcile: false } });
      calls = [];
      await makeDue();
      await onlyMine();
      await jobs.tick({ force: ['integrations.reconcile'] });
      expect(calls).toHaveLength(0);
    });

    it('parses Shopify pagination links', () => {
      expect(nextLink('<https://a.myshopify.com/admin/api/x/orders.json?page_info=p>; rel="previous", <https://a.myshopify.com/admin/api/x/orders.json?page_info=n>; rel="next"')).toBe('https://a.myshopify.com/admin/api/x/orders.json?page_info=n');
      expect(nextLink('<https://a.myshopify.com/x>; rel="previous"')).toBeNull();
      expect(nextLink(null)).toBeNull();
    });
  });

  // ------------------------------------------------------------------ one-click webhooks

  describe('one-click webhook setup', () => {
    it('Shopify: registers the order webhooks, shows their status, repairs and removes them', async () => {
      const domain = shopifyDomain();
      const { owner, conn } = await connect('brandNile', { provider: 'SHOPIFY', shopDomain: domain, credentials: { accessToken: 'shpat_hooks' } });
      const base = `https://${domain}/admin/api/${SHOPIFY_API_VERSION}`;
      let remote: Array<{ id: number; topic: string; address: string }> = [{ id: 1, topic: 'orders/create', address: 'https://someone-else.example.com/hook' }];
      let nextId = 100;
      mockStore((c) => {
        if (c.method === 'GET' && c.url === `${base}/webhooks.json`) return { json: { webhooks: remote } };
        if (c.method === 'POST' && c.url === `${base}/webhooks.json`) {
          const w = { id: nextId++, topic: c.body.webhook.topic, address: c.body.webhook.address };
          remote.push(w);
          return { status: 201, json: { webhook: w } };
        }
        const del = /\/webhooks\/(\d+)\.json$/.exec(c.url);
        if (c.method === 'DELETE' && del) {
          remote = remote.filter((w) => w.id !== Number(del[1]));
          return { status: 200, json: {} };
        }
        return undefined;
      });

      // Shopify signs API-created webhooks with the app secret: without it we could not verify them.
      const blocked = await owner.post(`${API}/integrations/${conn.id}/webhooks/register`);
      expect(blocked.status).toBe(400);
      expect(blocked.body.code).toBe('WEBHOOK_SETUP_UNAVAILABLE');
      expect((await owner.get(`${API}/integrations/${conn.id}`)).body.webhooks).toMatchObject({ supported: true, registered: false });
      expect(calls).toHaveLength(0);

      await owner.patch(`${API}/integrations/${conn.id}`).send({ credentials: { clientSecret: 'shpss_app_secret' } });
      const reg = await owner.post(`${API}/integrations/${conn.id}/webhooks/register`);
      expect(reg.status).toBe(200);
      expect(reg.body).toMatchObject({ supported: true, registered: true, blocker: null, problem: null });
      expect(reg.body.topics.map((x: any) => x.topic)).toEqual(['orders/create', 'orders/cancelled', 'orders/paid']);
      const posts = calls.filter((c) => c.method === 'POST');
      expect(posts).toHaveLength(3);
      expect(posts[0].body).toEqual({ webhook: { topic: 'orders/create', address: conn.webhookUrl, format: 'json' } });
      expect((await owner.get(`${API}/integrations/${conn.id}`)).body.webhooks).toMatchObject({ registered: true });
      expect((await eventsOf(conn.id)).find((e) => e.kind === 'webhooks.register')).toMatchObject({ direction: 'OUTBOUND', outcome: 'SYNCED' });

      // Deliveries signed with the app secret are accepted.
      const order = shopifyOrder();
      expect((await sendShopify(conn, 'shpss_app_secret', order)).body).toMatchObject({ action: 'created' });

      // Registering again creates nothing new; a webhook deleted in the store shows up and is repaired.
      calls = [];
      await owner.post(`${API}/integrations/${conn.id}/webhooks/register`);
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
      remote = remote.filter((w) => w.topic !== 'orders/cancelled');
      const status = await owner.get(`${API}/integrations/${conn.id}/webhooks`);
      expect(status.body.registered).toBe(false);
      expect(status.body.topics.find((x: any) => x.topic === 'orders/cancelled').registered).toBe(false);
      calls = [];
      expect((await owner.post(`${API}/integrations/${conn.id}/webhooks/register`)).body.registered).toBe(true);
      expect(calls.filter((c) => c.method === 'POST').map((c) => c.body.webhook.topic)).toEqual(['orders/cancelled']);

      // Removing leaves other apps' webhooks alone; deleting the connection cleans up what is registered.
      expect((await owner.delete(`${API}/integrations/${conn.id}/webhooks`)).body.registered).toBe(false);
      expect(remote).toEqual([{ id: 1, topic: 'orders/create', address: 'https://someone-else.example.com/hook' }]);
      await owner.post(`${API}/integrations/${conn.id}/webhooks/register`);
      expect(remote).toHaveLength(4);
      const removed = await owner.delete(`${API}/integrations/${conn.id}`);
      expect(removed.body).toMatchObject({ deleted: true, webhooksRemoved: true });
      expect(remote).toHaveLength(1);
    });

    it('Shopify Dev Dashboard apps: exchanges client id + secret for a token, caches it, and never returns it', async () => {
      const domain = shopifyDomain();
      const { owner, conn } = await connect('brandGadgets', { provider: 'SHOPIFY', shopDomain: domain, credentials: { clientId: 'client-id-1', clientSecret: 'shpss_client_secret' } });
      expect(conn.credentialsSet).toEqual({ clientId: true, clientSecret: true });
      let issued = 0;
      mockStore((c) => {
        if (c.method === 'POST' && c.url === `https://${domain}/admin/oauth/access_token`) return { json: { access_token: `shpat_issued_${++issued}`, scope: 'read_orders', expires_in: 86399 } };
        if (c.url.endsWith('/shop.json')) return { json: { shop: { name: 'Gadgets', currency: 'EGP' } } };
        if (c.url.endsWith('/webhooks.json')) return { json: { webhooks: [] } };
        return undefined;
      });
      const test = await owner.post(`${API}/integrations/${conn.id}/test`);
      expect(test.body).toMatchObject({ ok: true });
      expect(calls[0]).toMatchObject({ method: 'POST', body: { grant_type: 'client_credentials', client_id: 'client-id-1', client_secret: 'shpss_client_secret' } });
      expect(calls[0].headers['content-type']).toBe('application/x-www-form-urlencoded');
      expect(calls[1].headers['x-shopify-access-token']).toBe('shpat_issued_1');
      // The token is reused until it is about to expire.
      await owner.get(`${API}/integrations/${conn.id}/webhooks`);
      expect(issued).toBe(1);
      expect(calls.at(-1)!.headers['x-shopify-access-token']).toBe('shpat_issued_1');
      const view = await owner.get(`${API}/integrations/${conn.id}`);
      expect(view.body.credentialsSet).toEqual({ clientId: true, clientSecret: true, accessToken: true });
      expect(JSON.stringify(view.body)).not.toMatch(/shpat_issued|shpss_client_secret/);
      // The stored copy is encrypted.
      expect((await connectionRow(conn.id)).credentials).not.toContain('shpat_issued');

      // Close to expiry → a new token is fetched.
      const sync = t.get<StoreSyncService>(StoreSyncService);
      const clients = (sync as unknown as { clients: { credentials: (c: unknown) => Record<string, string>; shopifyToken: (c: unknown) => Promise<string> } }).clients;
      const row = await connectionRow(conn.id);
      expect(Date.parse(clients.credentials(row).accessTokenExpiresAt)).toBeGreaterThan(Date.now() + 23 * 3600_000);
      const { encryptJson } = await import('../src/common/crypto');
      await t.db.update(s.integrationConnections).set({ credentials: encryptJson({ ...clients.credentials(row), accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString() }) }).where(eq(s.integrationConnections.id, conn.id));
      expect(await clients.shopifyToken(await connectionRow(conn.id))).toBe('shpat_issued_2');
    });

    it('WooCommerce: registers with the connection secret and re-registers when the secret is rotated', async () => {
      const host = `shop-${rnd()}.example.com`;
      const { owner, conn } = await connect('brandBloom', { provider: 'WOOCOMMERCE', shopDomain: host, credentials: { consumerKey: 'ck_a', consumerSecret: 'cs_b' } });
      const base = `https://${host}/wp-json/wc/v3/webhooks`;
      let remote: Array<{ id: number; topic: string; delivery_url: string; status: string; secret: string }> = [];
      let nextId = 10;
      mockStore((c) => {
        if (c.method === 'GET' && c.url === `${base}?per_page=100`) return { json: remote.map(({ secret: _s, ...w }) => w) };
        if (c.method === 'POST' && c.url === base) {
          const w = { id: nextId++, topic: c.body.topic, delivery_url: c.body.delivery_url, status: c.body.status, secret: c.body.secret };
          remote.push(w);
          return { status: 201, json: w };
        }
        const del = /\/webhooks\/(\d+)\?force=true$/.exec(c.url);
        if (c.method === 'DELETE' && del) {
          remote = remote.filter((w) => w.id !== Number(del[1]));
          return { json: {} };
        }
        return undefined;
      });
      const reg = await owner.post(`${API}/integrations/${conn.id}/webhooks/register`);
      expect(reg.body).toMatchObject({ registered: true });
      expect(remote.map((w) => w.topic)).toEqual(['order.created', 'order.updated']);
      expect(remote.every((w) => w.secret === conn.inboundSecret && w.delivery_url === conn.webhookUrl && w.status === 'active')).toBe(true);

      // WooCommerce disabled one after failed deliveries → flagged.
      remote[1].status = 'disabled';
      const status = await owner.get(`${API}/integrations/${conn.id}/webhooks`);
      expect(status.body.registered).toBe(false);
      expect(status.body.problem).toContain('disabled');

      const rotated = await owner.post(`${API}/integrations/${conn.id}/rotate-secret`);
      expect(rotated.body).toMatchObject({ webhooksUpdated: true });
      expect(rotated.body.inboundSecret).not.toBe(conn.inboundSecret);
      expect(remote).toHaveLength(2);
      expect(remote.every((w) => w.secret === rotated.body.inboundSecret && w.status === 'active')).toBe(true);

      // Platforms without a webhook API keep the manual setup.
      const zid = await connect('brandBloom', { provider: 'ZID', shopDomain: `zid-${rnd()}.example.com`, credentials: { accessToken: 'a', authorizationToken: 'b' } });
      expect((await owner.get(`${API}/integrations/${zid.conn.id}/webhooks`)).body).toMatchObject({ supported: false, registered: false });
      expect((await owner.post(`${API}/integrations/${zid.conn.id}/webhooks/register`)).status).toBe(400);
    });
  });

  // ------------------------------------------------------------------ misc

  it('serves the platform catalog and keeps the brand/staff permission split', async () => {
    const owner = await t.as('brandNile');
    const meta = await owner.get(`${API}/integrations/meta`);
    expect(meta.status).toBe(200);
    expect(meta.body.syncEvents).toEqual(['PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED_ATTEMPT', 'RETURNED', 'CANCELLED']);
    const shopify = meta.body.providers.find((p: any) => p.provider === 'SHOPIFY');
    expect(shopify).toMatchObject({ capabilities: { syncBack: true, importOrders: true, autoWebhooks: true }, allowCustomSyncAction: false });
    expect(shopify.syncActions).toContain('fulfill');
    expect(meta.body.providers.find((p: any) => p.provider === 'EASYORDERS').capabilities).toEqual({ syncBack: true, importOrders: false, autoWebhooks: false });
    expect((await t.http().get(`${API}/integrations/events`)).status).toBe(401);
    // Staff who may read brands can read the log.
    expect((await (await t.as('support')).get(`${API}/integrations/events`)).status).toBeLessThan(500);
  });

  it('exposes importMappedOrder for other modules: imports, logs, and stays idempotent', async () => {
    const { conn } = await connect('brandGadgets', { provider: 'SHOPIFY', shopDomain: shopifyDomain() });
    const { IntegrationsService } = await import('../src/modules/integrations/integrations.service');
    const { mapShopifyOrder } = await import('../src/modules/integrations/connectors');
    const svc = t.get<InstanceType<typeof IntegrationsService>>(IntegrationsService);
    const row = await connectionRow(conn.id);
    const order = shopifyOrder();
    const mapFn = () => mapShopifyOrder(order as never, { brandId: row.brandId, connectionId: row.id, shopDomain: row.shopDomain, settings: withDefaultSettings(row.settings, row.provider) });
    expect(await svc.importMappedOrder(row, String(order.id), mapFn, order.name)).toMatchObject({ ok: true, action: 'created' });
    expect(await svc.importMappedOrder(row, String(order.id), mapFn, order.name)).toMatchObject({ ok: true, action: 'duplicate' });
    const events = await t.db.select().from(s.integrationEvents).where(and(eq(s.integrationEvents.connectionId, conn.id), eq(s.integrationEvents.externalId, String(order.id)))).orderBy(desc(s.integrationEvents.createdAt));
    expect(events.map((e) => e.outcome).sort()).toEqual(['CREATED', 'DUPLICATE']);
  });
});
