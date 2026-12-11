import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { signPayload } from '../src/modules/webhooks/signature';
import type { TestContext } from './helpers';
import { bearer, bootTestApp, createTestBrand, randomPhone, tokenFor, type Agent } from './ops-factories';

const API = '/api/v1';
const hex = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('hex');
const b64 = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('base64');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function eventually<T>(check: () => Promise<T | null | undefined | false>, timeoutMs = 4000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > until) throw new Error('condition not met in time');
    await wait(50);
  }
}

/** The mapping a merchant would end up with for the "site" payload below. */
const MAPPING = {
  version: 1,
  root: '',
  fields: {
    externalId: { from: [['id']] },
    reference: { from: [['number']] },
    name: { from: [['customer.name'], ['customer.first_name', 'customer.last_name']], sep: ' ' },
    phone: { from: [['customer.phone'], ['customer.mobile']] },
    addressLine: { from: [['address.street', 'address.area']], sep: ', ' },
    city: { from: [['address.city']] },
    notes: { from: [['note']] },
    amount: { from: [['total']] },
  },
  amountUnit: 'EGP',
  weightUnit: 'KG',
  items: { path: 'items', name: ['title'], quantity: ['qty'], weight: ['weight'] },
  payment: { from: ['payment'], codValues: ['cod'], prepaidValues: ['paid', 'card'], otherwise: 'COD' },
  cancel: { from: ['status'], values: ['cancelled'] },
  onlyWhen: null,
};

let seq = 0;
/** One order the way an imaginary merchant site sends it. */
function siteOrder(over: Record<string, unknown> = {}) {
  seq += 1;
  const id = `ord-${Date.now()}-${seq}`;
  return {
    id,
    number: `W-${Date.now() % 1_000_000}-${seq}`,
    status: 'new',
    payment: 'cod',
    total: '1,250.50 EGP',
    note: 'اتصل قبل التوصيل',
    customer: { name: 'Hana Fathy', phone: randomPhone('011') },
    address: { street: '12 Makram Ebeid St', area: 'Nasr City', city: 'Cairo' },
    items: [{ title: 'Linen shirt', qty: 2, weight: 0.4 }, { title: 'Cap', qty: 1, weight: 0.2 }],
    ...over,
  };
}

describe('Universal connector: custom webhook + field mapping (e2e)', () => {
  let t: TestContext;
  let brand: Awaited<ReturnType<typeof createTestBrand>>;
  let owner: Agent;

  beforeAll(async () => {
    t = await bootTestApp();
    brand = await createTestBrand(t);
    owner = await brand.login();
  });
  afterAll(() => t.close());
  /** A brand may have 20 custom connections; later tests continue on a new brand. */
  async function freshBrand() {
    brand = await createTestBrand(t);
    owner = await brand.login();
  }

  let names = 0;
  async function connect(opts: { mapped?: boolean; body?: Record<string, unknown> } = {}) {
    names += 1;
    const res = await owner.post(`${API}/integrations/custom`).send({ name: `My site ${names}`, ...opts.body });
    expect(res.status).toBe(201);
    const c = res.body as { id: string; webhookUrl: string; inboundSecret: string; name: string; status: string };
    if (opts.mapped !== false) {
      const saved = await owner.put(`${API}/integrations/custom/${c.id}/mapping`).send({ mapping: MAPPING });
      expect(saved.status).toBe(200);
    }
    return { ...c, url: `${API}/integrations/custom/${c.id}/orders` };
  }
  const post = (path: string, body: string, headers: Record<string, string> = {}, type = 'application/json') => {
    let r = t.http().post(path).set('Content-Type', type);
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    return r.send(body);
  };
  const orderBy = async (externalId: string) => (await t.db.select().from(s.orders).where(and(eq(s.orders.externalId, externalId), eq(s.orders.brandId, brand.brandId))))[0];
  const ordersOfBrand = async () => (await t.db.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.brandId, brand.brandId))).length;
  const connection = async (id: string) => (await t.db.select().from(s.integrationConnections).where(eq(s.integrationConnections.id, id)))[0];

  // ------------------------------------------------------------------ inbound: auth

  it('creates a connection with a webhook URL and secret; the route is not swallowed by /:provider/:connectionId/orders', async () => {
    const c = await connect();
    expect(c.webhookUrl).toMatch(new RegExp(`/api/v1/integrations/custom/${c.id}/orders$`));
    expect(c.inboundSecret).toMatch(/^gtin_/);
    expect(c).toMatchObject({ provider: 'CUSTOM', status: 'ACTIVE', name: `My site ${names}` });

    // The generic inbound controller would answer 404 "unknown provider"; ours answers 401 for a known connection.
    expect((await post(c.url, '{}')).status).toBe(401);
    expect((await post(`${API}/integrations/custom/does-not-exist/orders`, '{}')).status).toBe(404);
    // A custom connection is not reachable through another platform's route, nor theirs through ours.
    expect((await post(`${API}/integrations/salla/${c.id}/orders`, '{}')).status).toBe(404);
    const salla = await owner.post(`${API}/integrations`).send({ provider: 'SALLA', shopDomain: `s${Date.now()}.salla.sa`, credentials: { webhookSecret: 'x' } });
    expect(salla.status).toBe(201);
    expect((await post(`${API}/integrations/custom/${salla.body.id}/orders`, '{}', { Authorization: `Bearer ${salla.body.inboundSecret}` })).status).toBe(404);
  });

  it('HMAC-SHA256 of the raw body: hex, base64, sha256= prefix, timestamped; tampering and wrong keys are refused', async () => {
    const c = await connect();
    const order = siteOrder();
    const body = JSON.stringify(order);

    expect((await post(c.url, body, { 'X-GoTurtle-Signature': hex('wrong', body) })).status).toBe(401);
    expect((await post(c.url, body.replace('1,250.50', '1.50'), { 'X-GoTurtle-Signature': hex(c.inboundSecret, body) })).status).toBe(401);
    // A signature header that does not verify is never rescued by a valid token next to it.
    expect((await post(c.url, body, { 'X-GoTurtle-Signature': 'garbage', Authorization: `Bearer ${c.inboundSecret}` })).status).toBe(401);
    expect(await orderBy(order.id)).toBeUndefined();

    const created = await post(c.url, body, { 'X-GoTurtle-Signature': hex(c.inboundSecret, body) });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ ok: true, action: 'created', reference: order.number });
    const o = await orderBy(order.id);
    expect(o).toMatchObject({
      source: 'CUSTOM', brandId: brand.brandId, brandReference: order.number, paymentMethod: 'COD', codAmountCents: 125_050, itemsCount: 3, weightGrams: 1000,
      recipientName: 'Hana Fathy', recipientPhone: `+2${order.customer.phone}`, packageDescription: '2× Linen shirt, 1× Cap', notes: 'اتصل قبل التوصيل',
    });
    expect(o.addressLine).toBe('12 Makram Ebeid St, Nasr City, Cairo');
    expect(o.tags).toContain('custom');
    expect(created.body.trackingNumber).toBe(o.trackingNumber);

    // Every other signature form is accepted too — and replays are duplicates, never second orders.
    const forms: Array<Record<string, string>> = [
      { 'X-GoTurtle-Signature': `sha256=${hex(c.inboundSecret, body)}` },
      { 'X-GoTurtle-Signature': b64(c.inboundSecret, body) },
      { 'X-Hub-Signature-256': `sha256=${hex(c.inboundSecret, body)}` },
      { 'X-Signature': hex(c.inboundSecret, body) },
      { 'X-GoTurtle-Signature': signPayload(c.inboundSecret, body) },
    ];
    for (const headers of forms) {
      const dup = await post(c.url, body, headers);
      expect(dup.status).toBe(200);
      expect(dup.body).toMatchObject({ ok: true, action: 'duplicate', trackingNumber: o.trackingNumber });
    }
    expect((await t.db.select().from(s.orders).where(eq(s.orders.externalId, order.id))).length).toBe(1);
  });

  it('shared secret in a header or ?token=; the merchant can bring a signing secret, name a signature header and turn URL tokens off', async () => {
    const c = await connect();
    const send = (headers: Record<string, string>, query = '') => {
      const body = JSON.stringify(siteOrder());
      return post(`${c.url}${query}`, body, headers);
    };
    expect((await send({ Authorization: 'Bearer nope' })).status).toBe(401);
    expect((await send({}, '?token=nope')).status).toBe(401);
    expect((await send({ Authorization: `Bearer ${c.inboundSecret}` })).body.action).toBe('created');
    expect((await send({ 'X-GoTurtle-Token': c.inboundSecret })).body.action).toBe('created');
    expect((await send({ 'X-Webhook-Secret': c.inboundSecret })).body.action).toBe('created');
    expect((await send({}, `?token=${encodeURIComponent(c.inboundSecret)}`)).body.action).toBe('created');

    // The merchant's own signing secret + header name (their system already signs with it).
    const patched = await owner.patch(`${API}/integrations/custom/${c.id}`).send({ signingSecret: 'my-own-secret', auth: { allowUrlToken: false, signatureHeader: 'X-Shop-Hmac' } });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ signingSecretSet: true, auth: { allowUrlToken: false, signatureHeader: 'X-Shop-Hmac' } });
    expect(JSON.stringify(patched.body)).not.toContain('my-own-secret');
    const body = JSON.stringify(siteOrder());
    expect((await post(c.url, body, { 'X-Shop-Hmac': hex('other', body) })).status).toBe(401);
    expect((await post(c.url, body, { 'X-Shop-Hmac': b64('my-own-secret', body) })).body.action).toBe('created');
    // URL tokens are now refused; headers still work.
    expect((await send({}, `?token=${encodeURIComponent(c.inboundSecret)}`)).status).toBe(401);
    expect((await send({ Authorization: 'Bearer my-own-secret' })).body.action).toBe('created');

    // Rotation invalidates the old generated secret at once.
    const rotated = await owner.post(`${API}/integrations/custom/${c.id}/rotate-secret`);
    expect(rotated.status).toBe(200);
    expect(rotated.body.inboundSecret).not.toBe(c.inboundSecret);
    expect((await send({ Authorization: `Bearer ${c.inboundSecret}` })).status).toBe(401);
    expect((await send({ Authorization: `Bearer ${rotated.body.inboundSecret}` })).body.action).toBe('created');
  });

  it('form-encoded posts work with a header secret or URL token (no raw body, so no HMAC)', async () => {
    const c = await connect({ mapped: false });
    const flat = {
      version: 1, root: '',
      fields: { name: { from: [['الاسم']] }, phone: { from: [['رقم الموبايل']] }, addressLine: { from: [['العنوان']] }, amount: { from: [['الاجمالي']] }, reference: { from: [['order_no']] } },
      amountUnit: 'EGP', weightUnit: 'KG', items: null,
      payment: { from: [], codValues: [], prepaidValues: [], otherwise: 'COD' }, cancel: null, onlyWhen: null,
    };
    expect((await owner.put(`${API}/integrations/custom/${c.id}/mapping`).send({ mapping: flat })).status).toBe(200);
    const ref = `F-${Date.now()}`;
    const form = new URLSearchParams({ 'الاسم': 'منى السيد', 'رقم الموبايل': '٠١٠٢٣٤٥٦٧٨٩', 'العنوان': '١٢ شارع مكرم عبيد، مدينة نصر', 'الاجمالي': '٣٥٠ ج.م', order_no: ref }).toString();
    expect((await post(c.url, form, {}, 'application/x-www-form-urlencoded')).status).toBe(401);
    expect((await post(c.url, form, { 'X-GoTurtle-Signature': hex(c.inboundSecret, form) }, 'application/x-www-form-urlencoded')).status).toBe(401);
    const res = await post(`${c.url}?token=${c.inboundSecret}`, form, {}, 'application/x-www-form-urlencoded');
    expect(res.body).toMatchObject({ ok: true, action: 'created', reference: ref });
    expect(await orderBy(ref)).toMatchObject({ source: 'CUSTOM', recipientName: 'منى السيد', recipientPhone: '+201023456789', codAmountCents: 35_000, brandReference: ref });
  });

  // ------------------------------------------------------------------ inbound: behaviour

  it('batch: a list of orders is imported one by one with a per-order result; too many are refused whole', async () => {
    const c = await connect();
    const good = siteOrder();
    const prepaid = siteOrder({ payment: 'card', total: 900 });
    const badPhone = siteOrder({ customer: { name: 'No Phone', phone: '12345' } });
    const res = await post(c.url, JSON.stringify([good, prepaid, badPhone, good]), { Authorization: `Bearer ${c.inboundSecret}` });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, action: 'batch', count: 4, summary: { created: 2, rejected: 1, duplicate: 1 } });
    expect(res.body.results.map((r: { action: string }) => r.action)).toEqual(['created', 'created', 'rejected', 'duplicate']);
    expect(res.body.results[2]).toMatchObject({ index: 2, ok: false, code: 'INVALID_PHONE', reference: badPhone.number });
    expect(await orderBy(prepaid.id)).toMatchObject({ paymentMethod: 'PREPAID', codAmountCents: 0, declaredValueCents: 90_000 });
    expect(await orderBy(badPhone.id)).toBeUndefined();

    // Wrapped lists: the mapping says where the orders are.
    expect((await owner.put(`${API}/integrations/custom/${c.id}/mapping`).send({ mapping: { ...MAPPING, root: 'data.orders' } })).status).toBe(200);
    const wrapped = await post(c.url, JSON.stringify({ event: 'export', data: { orders: [siteOrder(), siteOrder()] } }), { Authorization: `Bearer ${c.inboundSecret}` });
    expect(wrapped.body).toMatchObject({ ok: true, action: 'batch', count: 2, summary: { created: 2 } });

    const before = await ordersOfBrand();
    const many = Array.from({ length: 51 }, () => siteOrder());
    const tooMany = await post(c.url, JSON.stringify({ data: { orders: many } }), { Authorization: `Bearer ${c.inboundSecret}` });
    expect(tooMany.status).toBe(200);
    expect(tooMany.body).toMatchObject({ ok: false, action: 'rejected', code: 'BATCH_TOO_LARGE' });
    expect(await ordersOfBrand()).toBe(before);
  });

  it('idempotency on the mapped id and on the reference; without any id the payload itself is the key', async () => {
    const c = await connect();
    const auth = { Authorization: `Bearer ${c.inboundSecret}` };
    const order = siteOrder();
    const first = await post(c.url, JSON.stringify(order), auth);
    expect(first.body.action).toBe('created');
    // Same id, edited content → still the same order.
    expect((await post(c.url, JSON.stringify({ ...order, total: 10 }), auth)).body).toMatchObject({ action: 'duplicate', trackingNumber: first.body.trackingNumber });
    // New id but the same merchant reference → still the same order.
    expect((await post(c.url, JSON.stringify({ ...order, id: `${order.id}-b` }), auth)).body).toMatchObject({ action: 'duplicate', trackingNumber: first.body.trackingNumber });

    const noId = siteOrder({ id: undefined, number: undefined });
    const a = await post(c.url, JSON.stringify(noId), auth);
    expect(a.body).toMatchObject({ ok: true, action: 'created', reference: null });
    expect((await post(c.url, JSON.stringify(noId), auth)).body).toMatchObject({ action: 'duplicate', trackingNumber: a.body.trackingNumber });
    const [row] = await t.db.select().from(s.orders).where(eq(s.orders.trackingNumber, a.body.trackingNumber));
    expect(row.externalId).toMatch(/^auto:[a-f0-9]{40}$/);
    expect(row.brandReference).toBeNull();
  });

  it('cancel signal cancels the imported order; a cancel without an id is ignored', async () => {
    const c = await connect();
    const auth = { Authorization: `Bearer ${c.inboundSecret}` };
    const order = siteOrder();
    expect((await post(c.url, JSON.stringify(order), auth)).body.action).toBe('created');
    const cancelled = await post(c.url, JSON.stringify({ id: order.id, status: 'Cancelled' }), auth);
    expect(cancelled.body).toMatchObject({ ok: true, action: 'cancelled' });
    expect((await orderBy(order.id)).status).toBe('CANCELLED');
    // Unknown order / already cancelled → nothing to do, still 200.
    expect((await post(c.url, JSON.stringify({ id: 'never-seen', status: 'cancelled' }), auth)).body.action).toBe('not_cancelled');
    expect((await post(c.url, JSON.stringify({ status: 'cancelled' }), auth)).body).toMatchObject({ ok: true, action: 'ignored' });
  });

  it('"only import when" filter and the auto-create switch ignore orders without rejecting them', async () => {
    const c = await connect();
    const auth = { Authorization: `Bearer ${c.inboundSecret}` };
    expect((await owner.put(`${API}/integrations/custom/${c.id}/mapping`).send({ mapping: { ...MAPPING, onlyWhen: { from: ['status'], values: ['confirmed'] } } })).status).toBe(200);
    const pending = siteOrder({ status: 'pending' });
    expect((await post(c.url, JSON.stringify(pending), auth)).body).toMatchObject({ ok: true, action: 'ignored' });
    expect(await orderBy(pending.id)).toBeUndefined();
    expect((await post(c.url, JSON.stringify({ ...pending, status: 'Confirmed' }), auth)).body.action).toBe('created');

    expect((await owner.patch(`${API}/integrations/custom/${c.id}`).send({ settings: { autoCreate: false } })).body.settings.autoCreate).toBe(false);
    expect((await post(c.url, JSON.stringify(siteOrder({ status: 'confirmed' })), auth)).body).toMatchObject({ action: 'ignored', reason: 'Automatic order creation is off' });
    expect((await connection(c.id)).status).toBe('ACTIVE');
  });

  it('unmapped connection: the payload is kept as the last sample and the sender gets a 200 that says why', async () => {
    const c = await connect({ mapped: false });
    const payload = { order_no: 'A-1', buyer: 'Omar', tel: '01012345678' };
    const res = await post(c.url, JSON.stringify(payload), { Authorization: `Bearer ${c.inboundSecret}` });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, action: 'unmapped', code: 'NO_MAPPING' });
    expect(await orderBy('A-1')).toBeUndefined();

    const sample = await owner.get(`${API}/integrations/custom/${c.id}/sample`);
    expect(sample.status).toBe(200);
    expect(sample.body.sample).toEqual(payload);
    expect(sample.body).toMatchObject({ receivedCount: 1, info: { contentType: 'application/json', truncated: false, action: 'unmapped' } });
    expect(sample.body.receivedAt).toBeTruthy();
    // Not an error state: nothing is wrong with the connection, it is just not finished.
    expect((await connection(c.id)).status).toBe('ACTIVE');
    const got = await owner.get(`${API}/integrations/custom/${c.id}`);
    expect(got.body).toMatchObject({ mappingConfigured: false, mapping: null, receivedCount: 1 });

    // Unauthenticated requests never become samples.
    await post(c.url, JSON.stringify({ secret: 'data' }), {});
    expect((await owner.get(`${API}/integrations/custom/${c.id}/sample`)).body.sample).toEqual(payload);

    expect((await owner.delete(`${API}/integrations/custom/${c.id}/sample`)).body).toEqual({ cleared: true });
    expect((await owner.get(`${API}/integrations/custom/${c.id}/sample`)).body.sample).toBeNull();
  });

  it('rejections answer 200 with the exact reason, mark the connection and clear on the next good order', async () => {
    const c = await connect();
    const auth = { Authorization: `Bearer ${c.inboundSecret}` };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ customer: { name: 'Hana Fathy', phone: '0221234567' } }, 'INVALID_PHONE'],
      [{ customer: { name: '', phone: randomPhone() } }, 'NO_RECIPIENT'],
      [{ address: { street: '', area: '', city: 'Cairo' } }, 'NO_SHIPPING_ADDRESS'],
      [{ total: 'free' }, 'INVALID_AMOUNT'],
      [{ total: '9,999,999' }, 'INVALID_AMOUNT'],
      [{ address: { street: 'Qwertyuiop 99', area: 'Zxcvbnm', city: 'Asdfgh' } }, 'ZONE_NOT_DETECTED'],
    ];
    for (const [over, code] of cases) {
      const order = siteOrder(over);
      const res = await post(c.url, JSON.stringify(order), auth);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: false, action: 'rejected', code, reference: order.number });
      expect(res.body.reason).toContain(code);
      expect(await orderBy(order.id)).toBeUndefined();
      const row = await connection(c.id);
      expect(row.status).toBe('ERROR');
      expect(row.lastError).toContain(code);
      expect(row.lastError).toContain(order.number);
    }
    expect((await post(c.url, '[]', auth)).body).toMatchObject({ ok: false, action: 'rejected', code: 'INVALID_PAYLOAD' });
    // Not JSON at all is the sender's bug: a plain 400 from the body parser.
    expect((await post(c.url, '{"id": ', auth)).status).toBe(400);
    const note = await eventually(async () => (await t.db.select().from(s.notifications).where(eq(s.notifications.template, 'integration_error'))).find((n) => (n.data as { connectionId?: string } | null)?.connectionId === c.id));
    expect(note).toBeTruthy();

    expect((await post(c.url, JSON.stringify(siteOrder()), auth)).body.action).toBe('created');
    expect(await connection(c.id)).toMatchObject({ status: 'ACTIVE', lastError: null });
    const sample = await owner.get(`${API}/integrations/custom/${c.id}/sample`);
    expect(sample.body.info).toMatchObject({ action: 'created', reason: null });
  });

  it('paused connections ignore orders; oversized bodies are refused', async () => {
    const c = await connect();
    const auth = { Authorization: `Bearer ${c.inboundSecret}` };
    expect((await owner.patch(`${API}/integrations/custom/${c.id}`).send({ status: 'PAUSED' })).body.status).toBe('PAUSED');
    const order = siteOrder();
    expect((await post(c.url, JSON.stringify(order), auth)).body).toMatchObject({ ok: true, action: 'ignored', reason: 'Connection is paused' });
    expect(await orderBy(order.id)).toBeUndefined();
    expect((await owner.patch(`${API}/integrations/custom/${c.id}`).send({ status: 'ACTIVE' })).body.status).toBe('ACTIVE');
    const big = JSON.stringify(siteOrder({ note: 'x'.repeat(1024 * 1024 + 10) }));
    expect((await post(c.url, big, auth)).status).toBe(413);
  });

  it('orders created through a custom connection carry the merchant\'s own id and reference in outbound webhooks', async () => {
    const c = await connect();
    const ep = await owner.post(`${API}/webhooks/endpoints`).send({ url: 'https://example.com/hooks/goturtle', events: ['order.created'] });
    expect(ep.status).toBe(201);
    const order = siteOrder();
    expect((await post(c.url, JSON.stringify(order), { Authorization: `Bearer ${c.inboundSecret}` })).body.action).toBe('created');
    const delivery = await eventually(async () => (await t.db.select().from(s.webhookDeliveries).where(eq(s.webhookDeliveries.endpointId, ep.body.id)).limit(1))[0]);
    expect(delivery.event).toBe('order.created');
    const payload = (typeof delivery.payload === 'string' ? JSON.parse(delivery.payload) : delivery.payload) as { data: Record<string, unknown> };
    expect(payload.data).toMatchObject({ externalId: order.id, brandReference: order.number });
  });

  // ------------------------------------------------------------------ editor API

  it('mapping: get / put with validation that lists every problem', async () => {
    const c = await connect({ mapped: false });
    expect((await owner.get(`${API}/integrations/custom/${c.id}/mapping`)).body).toEqual({ mapping: null, configured: false });

    const bad = await owner.put(`${API}/integrations/custom/${c.id}/mapping`).send({
      mapping: { version: 1, fields: { name: { from: [['customer..name']] }, phone: { from: [['__proto__.x']] }, bogus: { from: [['a']] } }, amountUnit: 'USD', payment: { otherwise: 'COD' } },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_MAPPING');
    const paths = bad.body.details.issues.map((i: { field: string }) => i.field);
    expect(paths).toEqual(expect.arrayContaining(['fields.name', 'fields.phone', 'fields.addressLine', 'amountUnit']));
    expect((await owner.get(`${API}/integrations/custom/${c.id}/mapping`)).body.configured).toBe(false);
    expect((await owner.put(`${API}/integrations/custom/${c.id}/mapping`).send({})).status).toBe(400);
    expect((await owner.put(`${API}/integrations/custom/${c.id}/mapping`).send({ mapping: 'DROP TABLE' })).status).toBe(400);

    const ok = await owner.put(`${API}/integrations/custom/${c.id}/mapping`).send({ mapping: MAPPING });
    expect(ok.status).toBe(200);
    expect(ok.body.configured).toBe(true);
    expect(ok.body.mapping.fields.name).toEqual({ from: [['customer.name'], ['customer.first_name', 'customer.last_name']], sep: ' ' });
    const got = await owner.get(`${API}/integrations/custom/${c.id}`);
    expect(got.body).toMatchObject({ mappingConfigured: true, limits: { maxBatch: 50 } });
    expect(got.body.mapping.items).toEqual(MAPPING.items);
  });

  it('suggest: proposes a mapping from a pasted sample or from the last received payload', async () => {
    const c = await connect({ mapped: false });
    expect((await owner.post(`${API}/integrations/custom/${c.id}/suggest`).send({})).body.code).toBe('NO_SAMPLE');
    expect((await owner.post(`${API}/integrations/custom/${c.id}/suggest`).send({ sample: 'text' })).status).toBe(400);

    const sample = {
      order_id: 5512, order_number: 'N-5512', payment_method: 'cod', total: '480.00',
      billing: { first_name: 'Karim', last_name: 'Adel', phone: '01001234567', address_1: '7 Abbas El Akkad', city: 'Nasr City' },
      line_items: [{ name: 'Mug', quantity: 3 }],
    };
    const res = await owner.post(`${API}/integrations/custom/${c.id}/suggest`).send({ sample });
    expect(res.status).toBe(200);
    expect(res.body.missing).toEqual([]);
    expect(res.body.mapping.fields.phone.from[0]).toEqual(['billing.phone']);
    expect(res.body.mapping.fields.name.from[0]).toEqual(['billing.first_name', 'billing.last_name']);
    expect(res.body.mapping.items).toMatchObject({ path: 'line_items' });
    expect(res.body.paths.find((p: { path: string }) => p.path === 'billing.phone')).toMatchObject({ type: 'string', preview: '01001234567' });
    expect(res.body.itemPaths.map((p: { path: string }) => p.path)).toEqual(expect.arrayContaining(['name', 'quantity']));
    // The suggestion is accepted as-is by the validator and maps the sample.
    const preview = await owner.post(`${API}/integrations/custom/${c.id}/preview`).send({ sample, mapping: res.body.mapping });
    expect(preview.body.result).toMatchObject({ ok: true, action: 'would_create', reference: 'N-5512' });
    // Nothing was saved by suggest / preview.
    expect((await owner.get(`${API}/integrations/custom/${c.id}/mapping`)).body.configured).toBe(false);

    // Without a body it uses what the webhook last received.
    await post(`${c.url}?token=${c.inboundSecret}`, JSON.stringify(sample));
    const fromLast = await owner.post(`${API}/integrations/custom/${c.id}/suggest`).send({});
    expect(fromLast.body.mapping.fields.phone.from[0]).toEqual(['billing.phone']);
  });

  it('preview: shows the would-be order with zone and fees, or the exact rejection — and creates nothing', async () => {
    const c = await connect();
    const before = await ordersOfBrand();
    const order = siteOrder();
    const ok = await owner.post(`${API}/integrations/custom/${c.id}/preview`).send({ sample: order });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ batch: false, count: 1 });
    expect(ok.body.result).toMatchObject({
      ok: true, action: 'would_create', reference: order.number,
      order: {
        externalId: order.id, reference: order.number, paymentMethod: 'COD', codAmountCents: 125_050,
        recipient: { name: 'Hana Fathy', phone: `+2${order.customer.phone}` },
        address: { line: '12 Makram Ebeid St, Nasr City, Cairo' },
        package: { description: '2× Linen shirt, 1× Cap', itemsCount: 3, weightGrams: 1000 },
        zone: { code: 'CAI-NASR' },
      },
    });
    expect(ok.body.result.order.totalFeesCents).toBeGreaterThan(0);
    expect(ok.body.paths.length).toBeGreaterThan(5);

    // An unsaved mapping being edited is previewed instead of the saved one (and may be incomplete).
    const draft = { ...MAPPING, fields: { ...MAPPING.fields, phone: { from: [['customer.nope']] } } };
    const rejected = await owner.post(`${API}/integrations/custom/${c.id}/preview`).send({ sample: order, mapping: draft });
    expect(rejected.body.result).toMatchObject({ ok: false, action: 'rejected', code: 'INVALID_PHONE' });
    const noZone = await owner.post(`${API}/integrations/custom/${c.id}/preview`).send({ sample: siteOrder({ address: { street: 'Qwertyuiop 99', area: 'Zxcvbnm', city: 'Asdfgh' } }) });
    expect(noZone.body.result).toMatchObject({ ok: false, action: 'rejected', code: 'ZONE_NOT_DETECTED' });
    expect(noZone.body.result.order.recipient.name).toBe('Hana Fathy');
    const invalid = await owner.post(`${API}/integrations/custom/${c.id}/preview`).send({ sample: order, mapping: { ...MAPPING, amountUnit: 'USD' } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('INVALID_MAPPING');

    // Batches preview their first order and say how many there are.
    const list = await owner.post(`${API}/integrations/custom/${c.id}/preview`).send({ sample: [siteOrder(), siteOrder(), siteOrder()] });
    expect(list.body).toMatchObject({ batch: true, count: 3, result: { action: 'would_create' } });

    expect(await ordersOfBrand()).toBe(before);
    // Previews never put the connection in an error state.
    expect((await connection(c.id)).status).toBe('ACTIVE');
  });

  it('send test: the real inbound path as a dry run — duplicates, cancels and batches are reported, nothing changes', async () => {
    const c = await connect();
    const auth = { Authorization: `Bearer ${c.inboundSecret}` };
    const order = siteOrder();
    const dry = await owner.post(`${API}/integrations/custom/${c.id}/test`).send({ sample: order });
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({ ok: true, action: 'would_create', order: { codAmountCents: 125_050 } });
    expect(await orderBy(order.id)).toBeUndefined();

    const live = await post(c.url, JSON.stringify(order), auth);
    expect(live.body.action).toBe('created');
    expect((await owner.post(`${API}/integrations/custom/${c.id}/test`).send({ sample: order })).body).toMatchObject({ action: 'duplicate', trackingNumber: live.body.trackingNumber });
    // Without a body the test replays the last payload the webhook received.
    expect((await owner.post(`${API}/integrations/custom/${c.id}/test`).send({})).body).toMatchObject({ action: 'duplicate' });

    const wouldCancel = await owner.post(`${API}/integrations/custom/${c.id}/test`).send({ sample: { id: order.id, status: 'cancelled' } });
    expect(wouldCancel.body).toMatchObject({ ok: true, action: 'would_cancel', trackingNumber: live.body.trackingNumber });
    expect((await orderBy(order.id)).status).not.toBe('CANCELLED');

    const bad = await owner.post(`${API}/integrations/custom/${c.id}/test`).send({ sample: [siteOrder(), siteOrder({ customer: { name: 'X Y', phone: 'abc' } })] });
    expect(bad.body).toMatchObject({ ok: false, action: 'batch', count: 2, summary: { would_create: 1, rejected: 1 } });
    expect((await connection(c.id)).status).toBe('ACTIVE');

    const unmapped = await connect({ mapped: false });
    expect((await owner.post(`${API}/integrations/custom/${unmapped.id}/test`).send({ sample: order })).body).toMatchObject({ ok: false, action: 'unmapped' });
  });

  it('presets: listed with their origin; a connection can start from one', async () => {
    await freshBrand();
    const presets = await owner.get(`${API}/integrations/custom/presets`);
    expect(presets.status).toBe(200);
    const kinds = new Set(presets.body.map((p: { kind: string }) => p.kind));
    expect(kinds.has('template')).toBe(true);
    for (const p of presets.body as Array<{ id: string; kind: string; docsUrl: string | null; sample: unknown; mapping: unknown }>) {
      // Only presets checked against official documentation may claim a platform.
      if (p.kind === 'platform') expect(p.docsUrl).toMatch(/^https:\/\//);
      const c = await connect({ mapped: false, body: { presetId: p.id } });
      const preview = await owner.post(`${API}/integrations/custom/${c.id}/preview`).send({ sample: p.sample });
      expect(preview.status).toBe(200);
      expect(preview.body.result.code ?? null).not.toBe('INVALID_PAYLOAD');
      expect(preview.body.result.order?.recipient?.phone ?? '').toMatch(/^\+20/);
    }
    expect((await owner.post(`${API}/integrations/custom`).send({ name: 'Bad preset', presetId: 'nope' })).body.code).toBe('UNKNOWN_PRESET');
  });

  // ------------------------------------------------------------------ management & access

  it('connections: list, rename, name clash, limit per brand, delete (with its mapping and sample)', async () => {
    await freshBrand();
    const c = await connect();
    const list = await owner.get(`${API}/integrations/custom`);
    expect(list.status).toBe(200);
    const mine = list.body.data.find((x: { id: string }) => x.id === c.id);
    expect(mine).toMatchObject({ name: c.name, provider: 'CUSTOM', mappingConfigured: true });
    expect(mine.inboundSecret).toBeUndefined();
    expect(mine.mapping).toBeUndefined();
    expect(list.body.data.every((x: { brandId: string }) => x.brandId === brand.brandId)).toBe(true);

    expect((await owner.post(`${API}/integrations/custom`).send({ name: c.name })).body.code).toBe('INTEGRATION_EXISTS');
    expect((await owner.post(`${API}/integrations/custom`).send({ name: ' ' })).status).toBe(400);
    expect((await owner.patch(`${API}/integrations/custom/${c.id}`).send({ name: 'Renamed site' })).body.name).toBe('Renamed site');
    expect((await owner.patch(`${API}/integrations/custom/${c.id}`).send({ settings: { pickupLocationId: 'not-mine' } })).body.code).toBe('INVALID_LOCATION');
    expect((await owner.patch(`${API}/integrations/custom/${c.id}`).send({ status: 'ERROR' })).status).toBe(400);

    for (let i = 1; i < 20; i++) await connect({ mapped: false });
    expect((await owner.post(`${API}/integrations/custom`).send({ name: 'One too many' })).body.code).toBe('TOO_MANY_INTEGRATIONS');

    expect((await owner.delete(`${API}/integrations/custom/${c.id}`)).body).toEqual({ deleted: true });
    expect((await owner.get(`${API}/integrations/custom/${c.id}`)).status).toBe(404);
    expect((await t.db.select().from(s.integrationCustomConfigs).where(eq(s.integrationCustomConfigs.connectionId, c.id))).length).toBe(0);
    expect((await post(c.url, '{}', { Authorization: `Bearer ${c.inboundSecret}` })).status).toBe(404);
  });

  it('access: other brands see nothing, brand staff cannot manage, platform staff read without secrets and cannot edit', async () => {
    await freshBrand();
    const c = await connect();
    await post(c.url, JSON.stringify(siteOrder()), { Authorization: `Bearer ${c.inboundSecret}` });
    const base = `${API}/integrations/custom/${c.id}`;

    const stranger = await (await createTestBrand(t)).login();
    for (const res of [
      await stranger.get(base), await stranger.get(`${base}/mapping`), await stranger.get(`${base}/sample`),
      await stranger.patch(base).send({ name: 'Mine now' }), await stranger.put(`${base}/mapping`).send({ mapping: MAPPING }),
      await stranger.post(`${base}/preview`).send({ sample: {} }), await stranger.post(`${base}/test`).send({ sample: {} }),
      await stranger.post(`${base}/rotate-secret`), await stranger.delete(base),
    ]) expect(res.status).toBe(404);
    expect((await stranger.get(`${API}/integrations/custom`)).body.data).toEqual([]);

    const [staffRow] = await t.db.insert(s.users).values({ name: 'Brand Helper', phone: `+2${randomPhone('012')}`, role: 'BRAND_STAFF', brandId: brand.brandId, passwordHash: 'x' }).$returningId();
    const staff = bearer(t, await tokenFor(t, staffRow.id, 'BRAND_STAFF'));
    for (const res of [
      await staff.get(`${API}/integrations/custom`), await staff.get(base), await staff.get(`${base}/sample`), await staff.post(`${API}/integrations/custom`).send({ name: 'Staff site' }),
      await staff.put(`${base}/mapping`).send({ mapping: MAPPING }), await staff.post(`${base}/test`).send({}), await staff.delete(base),
    ]) expect(res.status).toBe(403);

    const ops = await t.as('ops');
    const seen = await ops.get(base);
    expect(seen.status).toBe(200);
    expect(seen.body.inboundSecret).toBeUndefined();
    expect(JSON.stringify(seen.body)).not.toContain(c.inboundSecret);
    expect((await ops.get(`${base}/mapping`)).body.configured).toBe(true);
    expect((await ops.get(`${base}/sample`)).body.receivedCount).toBe(1);
    const all = await ops.get(`${API}/integrations/custom?brandId=${brand.brandId}`);
    expect(all.body.data.some((x: { id: string; brandName: string }) => x.id === c.id && !!x.brandName)).toBe(true);
    for (const res of [
      await ops.post(`${API}/integrations/custom`).send({ name: 'Ops site' }), await ops.patch(base).send({ status: 'PAUSED' }), await ops.put(`${base}/mapping`).send({ mapping: MAPPING }),
      await ops.post(`${base}/suggest`).send({ sample: {} }), await ops.post(`${base}/test`).send({}), await ops.post(`${base}/rotate-secret`), await ops.delete(base),
    ]) expect(res.status).toBe(403);
    for (const res of [await t.http().get(base), await t.http().get(`${API}/integrations/custom`), await t.http().put(`${base}/mapping`).send({ mapping: MAPPING })]) expect(res.status).toBe(401);

    // The brand owner sees the secret; the generic integrations API never leaks a custom mapping or secret to others.
    expect((await owner.get(base)).body.inboundSecret).toBe(c.inboundSecret);
  });
});
