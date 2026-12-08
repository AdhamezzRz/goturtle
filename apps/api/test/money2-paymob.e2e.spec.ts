import { randomInt } from 'node:crypto';
import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { OrderWorkflowService } from '../src/modules/orders/order-workflow.service';
import { paymobConcatFromObject, paymobHmac } from '../src/modules/payments/paymob';
import { PaymobLiveService } from '../src/modules/paymob-live/paymob-live.service';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { assertBalanced, balance, insertOrder, moneyBrand, reloadOrder, STAFF_ACTOR } from './money-factories';
import { API, resetMoney2, setMoney2 } from './money2-factories';

type Staff = Awaited<ReturnType<TestContext['as']>>;
const SECRET = 'test-hmac-secret';
const GATEWAY = { company: 'PAYMENT_GATEWAY' } as const;

describe('Money v1.2 — Paymob live readiness (e2e)', () => {
  let t: TestContext;
  let finance: Staff;
  const savedSecret = process.env.PAYMOB_HMAC_SECRET;

  beforeAll(async () => {
    process.env.PAYMOB_HMAC_SECRET = SECRET;
    t = await bootTestApp();
    finance = await t.as('finance');
    await resetMoney2(t);
  });
  afterAll(async () => {
    process.env.PAYMOB_HMAC_SECRET = savedSecret;
    await resetMoney2(t);
    await t.close();
  });

  /** A COD order with a pending online payment link. */
  async function orderWithLink(brandId: string, amountCents = 50_000) {
    const o = await insertOrder(t, { brandId, codCents: amountCents });
    const ref = `gt_${o.id}_${Date.now().toString(36)}`;
    const payment = { provider: 'paymob', status: 'PENDING', amountCents, specialReference: ref, intentionId: 'int_1', checkoutUrl: 'https://accept.paymob.com/x', createdAt: new Date().toISOString() };
    await t.db.update(s.orders).set({ metadata: { payment } }).where(eq(s.orders.id, o.id));
    return { order: o, ref };
  }
  const txObj = (ref: string | null, amountCents: number, extra: Record<string, unknown> = {}) => ({
    id: randomInt(1e9), amount_cents: amountCents, created_at: new Date().toISOString(), currency: 'EGP', error_occured: false, has_parent_transaction: false,
    integration_id: 1, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
    order: { id: randomInt(1e9), merchant_order_id: ref }, owner: 1, pending: false, source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, success: true, is_live: false,
    ...extra,
  });
  const callback = (obj: Record<string, unknown>, hmac = paymobHmac(SECRET, paymobConcatFromObject(obj))) =>
    t.http().post(`${API}/payments/paymob/callback?hmac=${hmac}`).send({ type: 'TRANSACTION', obj });
  const txRows = (providerTxId: string) => t.db.select().from(s.paymentTransactions).where(eq(s.paymentTransactions.providerTxId, providerTxId));

  it('logs every verified callback once, refuses a bad HMAC and keeps test money out of live mode', async () => {
    const brand = await moneyBrand(t);
    const { order, ref } = await orderWithLink(brand.id);
    const obj = txObj(ref, 50_000);
    expect((await callback(obj, 'deadbeef')).status).toBe(401);
    expect(await txRows(String(obj.id))).toHaveLength(0);

    const res = await callback(obj);
    expect(res.status).toBe(200);
    expect(res.body.action).toBe('paid');
    expect((await callback(obj)).body.action).toBe('already_paid');
    const rows = await txRows(String(obj.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'PAYMENT', mode: 'test', orderId: order.id, amountCents: 50_000, success: true, outcome: 'paid', reconStatus: 'PENDING' });

    // Live mode: a test-card transaction is logged as a mismatch and does not pay the order.
    await setMoney2(t, { paymobMode: 'live' });
    const other = await orderWithLink(brand.id, 20_000);
    const testTx = txObj(other.ref, 20_000, { is_live: false });
    expect((await callback(testTx)).body.action).toBe('ignored');
    expect((await reloadOrder(t, other.order.id)).paymentMethod).toBe('COD');
    expect((await txRows(String(testTx.id)))[0]).toMatchObject({ outcome: 'mode_mismatch', reconStatus: 'MISMATCH' });
    await resetMoney2(t);
    await assertBalanced(t);
  });

  it('refunds and voids through the gateway adapter and reverses the ledger, within the paid amount', async () => {
    const brand = await moneyBrand(t);
    const { order, ref } = await orderWithLink(brand.id, 60_000);
    const obj = txObj(ref, 60_000);
    await callback(obj);
    const [row] = await txRows(String(obj.id));

    const early = await finance.post(`${API}/payments/gateway/transactions/${row.id}/refund`).send({ reason: 'Customer changed mind' });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('ORDER_IN_PROGRESS');

    await t.app.get(OrderWorkflowService).transition(order.id, 'CANCELLED', STAFF_ACTOR, { reason: 'CUSTOMER_REQUEST' });
    const g0 = await balance(t, GATEWAY);
    const w0 = await balance(t, { brandWallet: brand.id });
    const part = await finance.post(`${API}/payments/gateway/transactions/${row.id}/refund`).send({ reason: 'Order cancelled', amountCents: 10_000 });
    expect(part.status).toBe(200);
    expect(part.body).toMatchObject({ refundedCents: 10_000, refundableCents: 50_000 });
    expect(part.body.children[0]).toMatchObject({ kind: 'REFUND', amountCents: 10_000, success: true });
    expect(await balance(t, GATEWAY)).toBe(g0 - 10_000);
    expect(await balance(t, { brandWallet: brand.id })).toBe(w0 - 10_000);

    expect((await finance.post(`${API}/payments/gateway/transactions/${row.id}/void`).send({ reason: 'Void it' })).body.code).toBe('NOT_VOIDABLE');
    const tooMuch = await finance.post(`${API}/payments/gateway/transactions/${row.id}/refund`).send({ reason: 'More', amountCents: 50_001 });
    expect(tooMuch.status).toBe(422);
    const rest = await finance.post(`${API}/payments/gateway/transactions/${row.id}/refund`).send({ reason: 'The rest' });
    expect(rest.body).toMatchObject({ refundedCents: 60_000, refundableCents: 0 });
    expect((await reloadOrder(t, order.id)).metadata?.payment).toMatchObject({ refundedCents: 60_000 });

    // A same-day void of a fresh payment.
    const second = await orderWithLink(brand.id, 15_000);
    const obj2 = txObj(second.ref, 15_000);
    await callback(obj2);
    await t.app.get(OrderWorkflowService).transition(second.order.id, 'CANCELLED', STAFF_ACTOR, { reason: 'CUSTOMER_REQUEST' });
    const [row2] = await txRows(String(obj2.id));
    const v = await finance.post(`${API}/payments/gateway/transactions/${row2.id}/void`).send({ reason: 'Duplicate charge' });
    expect(v.status).toBe(200);
    expect(v.body.children[0]).toMatchObject({ kind: 'VOID', amountCents: 15_000 });
    await assertBalanced(t);

    const dispatcher = await t.as('dispatcher');
    expect((await dispatcher.post(`${API}/payments/gateway/transactions/${row.id}/refund`).send({ reason: 'x x x' })).status).toBe(403);
    expect((await dispatcher.get(`${API}/payments/gateway/transactions`)).status).toBe(403);
    expect((await (await moneyBrand(t)).owner.get(`${API}/payments/gateway/transactions`)).status).toBe(403);
  });

  it('reconciles the gateway log against the ledger and flags what does not match', async () => {
    const brand = await moneyBrand(t);
    const { ref } = await orderWithLink(brand.id, 30_000);
    const good = txObj(ref, 30_000);
    await callback(good);
    const stray = txObj(null, 9_900); // money with no payment link behind it
    await callback(stray);
    const outside = txObj(null, 5_000, { is_refund: true, parent_transaction: good.id }); // refunded in the Paymob dashboard
    await callback(outside);
    expect((await txRows(String(outside.id)))[0]).toMatchObject({ kind: 'REFUND', parentTxId: String(good.id) });

    const result = await t.app.get(PaymobLiveService).reconcile(new Date(Date.now() + 3600_000));
    expect(result).toMatch(/matched/);
    expect((await txRows(String(good.id)))[0].reconStatus).toBe('MATCHED');
    const [strayRow] = await txRows(String(stray.id));
    expect(strayRow).toMatchObject({ reconStatus: 'MISMATCH', reconNote: 'Money received for no known payment link' });
    expect((await txRows(String(outside.id)))[0].reconStatus).toBe('MISMATCH');

    const list = await finance.get(`${API}/payments/gateway/transactions?reconStatus=MISMATCH`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(strayRow.id);
    expect(list.body.counts.MISMATCH).toBeGreaterThan(0);

    const resolved = await finance.post(`${API}/payments/gateway/transactions/${strayRow.id}/resolve`).send({ note: 'Paymob test payment by our team' });
    expect(resolved.body.reconStatus).toBe('RESOLVED');
    expect((await finance.post(`${API}/payments/gateway/transactions/${strayRow.id}/resolve`).send({ note: 'again' })).body.code).toBe('NOT_A_MISMATCH');

    const ready = await finance.get(`${API}/payments/gateway/readiness`);
    expect(ready.status).toBe(200);
    expect(ready.body).toMatchObject({ mode: 'test', ready: false });
    expect(ready.body.checks.find((c: { key: string }) => c.key === 'hmacSecret').ok).toBe(true);
    expect(ready.body.checks.find((c: { key: string }) => c.key === 'refundAdapter')).toMatchObject({ ok: false, detail: 'console' });
  });
});
