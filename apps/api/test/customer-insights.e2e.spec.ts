import { eq, inArray } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { cairoToday } from '../src/db/helpers';
import { addDays } from '../src/modules/orders/ops-kit';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { moneyHero } from './money-factories';
import { API, cxBrand, cxOrder, type CxOrder } from './customer-factories';

const HOUR = 3_600_000;

describe('Customer experience — brand insights (e2e)', () => {
  let t: TestContext;
  let brand: Awaited<ReturnType<typeof cxBrand>>;
  let other: Awaited<ReturnType<typeof cxBrand>>;
  let hero: Awaited<ReturnType<typeof moneyHero>>;
  const made: CxOrder[] = [];

  beforeAll(async () => {
    t = await bootTestApp();
    brand = await cxBrand(t);
    other = await cxBrand(t);
    hero = await moneyHero(t);
    const created = new Date(Date.now() - 72 * HOUR);
    const add = async (o: Partial<Parameters<typeof cxOrder>[1]>, b = brand) => {
      const row = await cxOrder(t, { brandId: b.id, createdAt: created, ...o });
      made.push(row);
      return row;
    };
    // 6 delivered (4 on the first attempt, 24 h each), 2 returned after refusals, 1 cancelled, 1 still moving.
    for (let i = 0; i < 4; i++) await add({ status: 'DELIVERED', codCents: 50_000, deliveredAt: new Date(created.getTime() + 24 * HOUR), description: 'Linen shirt' });
    for (let i = 0; i < 2; i++) {
      const o = await add({ status: 'DELIVERED', codCents: 30_000, deliveredAt: new Date(created.getTime() + 48 * HOUR), attempts: 1, description: 'Sneakers' });
      await t.db.insert(s.deliveryAttempts).values({ orderId: o.id, courierId: hero.id, attemptNo: 1, success: false, failureReason: 'CUSTOMER_UNREACHABLE' });
    }
    for (let i = 0; i < 2; i++) {
      const o = await add({ status: 'RETURNED', codCents: 20_000, attempts: 1, description: 'Sneakers' });
      await t.db.insert(s.deliveryAttempts).values({ orderId: o.id, courierId: hero.id, attemptNo: 1, success: false, failureReason: 'CUSTOMER_REFUSED' });
    }
    await add({ status: 'CANCELLED' });
    await add({ status: 'OUT_FOR_DELIVERY' });
    // Two of the first four were paid out to the brand.
    const [st] = await t.db
      .insert(s.settlements)
      .values({ code: `ST-CX-${Date.now()}`, brandId: brand.id, periodStart: created, periodEnd: new Date(), status: 'PAID', codCollectedCents: 100_000, paidAt: new Date() })
      .$returningId();
    await t.db.update(s.orders).set({ settlementId: st.id }).where(inArray(s.orders.id, made.slice(0, 2).map((o) => o.id)));
    // Another brand's orders must never show up.
    for (let i = 0; i < 3; i++) await add({ status: 'DELIVERED', codCents: 99_900, deliveredAt: new Date() }, other);
  });
  afterAll(() => t.close());

  it('computes success, first-attempt, return and refusal rates, speed and COD for the brand', async () => {
    const res = await brand.owner.get(`${API}/insights/brand`);
    expect(res.status).toBe(200);
    expect(res.body.brand.id).toBe(brand.id);
    expect(res.body.totals).toMatchObject({
      total: 10,
      delivered: 6,
      returned: 2,
      cancelled: 1,
      closed: 9,
      inProgress: 1,
      firstAttempt: 4,
      successRate: 75, // 6 of the 8 finished, non-cancelled orders
      firstAttemptRate: 66.7,
      returnRate: 25,
      refused: 2,
      refusalRate: 25,
    });
    expect(res.body.totals.avgDeliveryHours).toBeCloseTo((4 * 24 + 2 * 48) / 6, 1);
    expect(res.body.cod).toMatchObject({ expectedCents: 4 * 50_000 + 2 * 30_000 + 2 * 20_000, collectedCents: 260_000, remittedCents: 100_000, pendingCents: 160_000, deliveredOrders: 6, remittedOrders: 2 });

    const reasons = Object.fromEntries(res.body.failureReasons.map((r: { reason: string; attempts: number }) => [r.reason, r.attempts]));
    expect(reasons).toEqual({ CUSTOMER_UNREACHABLE: 2, CUSTOMER_REFUSED: 2 });
    const sneakers = res.body.byProduct.find((p: { product: string }) => p.product === 'Sneakers');
    expect(sneakers).toMatchObject({ total: 4, delivered: 2, returned: 2, returnRate: 50 });
    expect(res.body.byZone).toHaveLength(1);
    expect(res.body.byZone[0]).toMatchObject({ total: 10, delivered: 6 });
    expect(res.body.byDay.reduce((a: number, d: { total: number }) => a + d.total, 0)).toBe(10);

    const keys = res.body.callouts.map((c: { key: string }) => c.key);
    expect(keys).toEqual(['successOk', 'firstAttemptLow', 'speedGood', 'codPending']);
    // Too few orders per reason / product for those callouts to be meaningful.
    expect(keys).not.toContain('topFailure');
    expect(keys).not.toContain('productReturns');
  });

  it('filters by date', async () => {
    const empty = await brand.owner.get(`${API}/insights/brand`).query({ from: addDays(cairoToday(), -40), to: addDays(cairoToday(), -35) });
    expect(empty.status).toBe(200);
    expect(empty.body.totals.total).toBe(0);
    expect(empty.body.callouts).toEqual([{ key: 'empty', tone: 'info', vars: {} }]);
  });

  it('is strictly brand-scoped', async () => {
    const mine = await other.owner.get(`${API}/insights/brand`).query({ brandId: brand.id });
    expect(mine.status).toBe(200);
    expect(mine.body.brand.id).toBe(other.id);
    expect(mine.body.totals.total).toBe(3);
    expect(mine.body.cod.collectedCents).toBe(3 * 99_900);
    expect(mine.body.callouts[0].key).toBe('tooEarly');

    const ops = await t.as('ops');
    expect((await ops.get(`${API}/insights/brand`)).body.code).toBe('BRAND_REQUIRED');
    const forOps = await ops.get(`${API}/insights/brand`).query({ brandId: brand.id });
    expect(forOps.body.totals.total).toBe(10);
    expect((await ops.get(`${API}/insights/brand`).query({ brandId: 'nope' })).status).toBe(404);
    expect((await (await t.as('hero1')).get(`${API}/insights/brand`)).status).toBe(403);
    expect((await t.http().get(`${API}/insights/brand`)).status).toBe(401);
  });

  it('validates the range', async () => {
    const q = (query: Record<string, string>) => brand.owner.get(`${API}/insights/brand`).query(query);
    expect((await q({ from: '2026-1-1' })).status).toBe(400);
    expect((await q({ from: '2026-12-08', to: '2026-12-01' })).body.code).toBe('INVALID_RANGE');
    expect((await q({ from: '2025-01-01', to: '2026-12-01' })).body.code).toBe('RANGE_TOO_LONG');
    const [row] = await t.db.select().from(s.brands).where(eq(s.brands.id, brand.id));
    expect(row).toBeTruthy();
  });
});
