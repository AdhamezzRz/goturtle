import { eq } from 'drizzle-orm';
import { couriers } from '../src/db/schema';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { assertBalanced, moneyBrand, moneyHero, outForDelivery, postingOf } from './money-factories';
import { addWallet, advanceReceivable, API, bank, earn, payable, resetMoney2, setMoney2, treasury, type MoneyHero } from './money2-factories';

describe('Money v1.2 — hero advances (e2e)', () => {
  let t: TestContext;
  let finance: Awaited<ReturnType<TestContext['as']>>;

  beforeAll(async () => {
    t = await bootTestApp();
    finance = await t.as('finance');
    await setMoney2(t, {
      cashoutHoldHours: 0, advanceEnabled: true, advanceMultiplierPct: 50, advanceMaxCents: 200_000, advanceMinCents: 10_000, advanceLookbackDays: 30,
      advanceMinTenureDays: 0, advanceMinDeliveries: 0, advanceRepaymentPct: 25,
    });
  });
  afterAll(async () => {
    await resetMoney2(t);
    await t.close();
  });

  /** A hero with recent earnings and a saved wallet. */
  const earner = async (earnedCents: number) => {
    const hero = await moneyHero(t);
    if (earnedCents) await earn(t, hero.id, earnedCents);
    await addWallet(hero);
    return hero;
  };
  const ask = (hero: MoneyHero, body: Record<string, unknown>) => hero.agent.post(`${API}/hero/advances`).send(body);

  it('derives the limit from recent earnings and explains why a hero is not eligible', async () => {
    await setMoney2(t, { advanceMinTenureDays: 30, advanceMinDeliveries: 50 });
    const fresh = await earner(100_000);
    let res = await fresh.agent.get(`${API}/hero/advances`);
    expect(res.status).toBe(200);
    expect(res.body.eligibility).toMatchObject({
      eligible: false, limitCents: 0, computedLimitCents: 50_000, recentEarningsCents: 100_000, multiplierPct: 50, repaymentPct: 25, minTenureDays: 30, minDeliveries: 50,
    });
    expect(res.body.eligibility.reasons).toEqual(['TENURE_TOO_SHORT', 'NOT_ENOUGH_DELIVERIES']);
    const refused = await ask(fresh, { amountCents: 20_000 });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('TENURE_TOO_SHORT');

    // Same hero after 45 days with us, deliveries rule relaxed.
    await t.db.update(couriers).set({ joinedAt: new Date(Date.now() - 45 * 86_400_000) }).where(eq(couriers.id, fresh.id));
    await setMoney2(t, { advanceMinDeliveries: 0 });
    res = await fresh.agent.get(`${API}/hero/advances`);
    expect(res.body.eligibility).toMatchObject({ eligible: true, limitCents: 50_000, reasons: [] });
    expect(res.body.open).toBeNull();

    await setMoney2(t, { advanceMinTenureDays: 0 });
    const rich = await earner(900_000); // 50% = 450,000 → capped at the 200,000 maximum
    expect((await rich.agent.get(`${API}/hero/advances`)).body.eligibility).toMatchObject({ eligible: true, limitCents: 200_000 });
    const poor = await earner(10_000); // 50% = 5,000 < the 10,000 minimum
    expect((await poor.agent.get(`${API}/hero/advances`)).body.eligibility.reasons).toEqual(['LIMIT_TOO_LOW']);
    await setMoney2(t, { advanceEnabled: false });
    expect((await rich.agent.get(`${API}/hero/advances`)).body.eligibility.reasons).toEqual(['ADVANCES_DISABLED']);
    await setMoney2(t, { advanceEnabled: true });
  });

  describe('full cycle', () => {
    let hero: MoneyHero;
    let brand: Awaited<ReturnType<typeof moneyBrand>>;
    let advanceId = '';

    beforeAll(async () => {
      hero = await earner(300_000); // limit 150,000
      brand = await moneyBrand(t);
    });

    it('validates the request and keeps one open advance at a time', async () => {
      expect((await ask(hero, { amountCents: 9_999 })).body.code).toBe('ADVANCE_BELOW_MINIMUM');
      const over = await ask(hero, { amountCents: 150_001 });
      expect(over.status).toBe(422);
      expect(over.body).toMatchObject({ code: 'ADVANCE_OVER_LIMIT', details: { limitCents: 150_000 } });
      expect((await ask(hero, { amountCents: -5 })).status).toBe(400);
      expect((await ask(hero, { amountCents: 100_000, bonus: 1 })).status).toBe(400);

      const res = await ask(hero, { amountCents: 100_000, reason: 'School fees' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'REQUESTED', amountCents: 100_000, repaidCents: 0, repaymentPct: 25, limitCents: 150_000, reason: 'School fees', statement: [] });
      expect(res.body.code).toMatch(/^HA-\d{6}$/);
      advanceId = res.body.id;
      const second = await ask(hero, { amountCents: 20_000 });
      expect(second.status).toBe(422);
      expect(second.body.code).toBe('ADVANCE_ALREADY_OPEN');
      // Requesting moves no money.
      expect(await advanceReceivable(t, hero.id)).toBe(0);
    });

    it('is visible to Finance and hidden from other heroes and roles', async () => {
      const list = await finance.get(`${API}/hero-payouts/advances`).query({ status: 'REQUESTED', courierId: hero.id });
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({ id: advanceId, courier: { id: hero.id } });
      expect(list.body.totals.REQUESTED).toMatchObject({ count: 1, amountCents: 100_000 });
      const detail = await finance.get(`${API}/hero-payouts/advances/${advanceId}`);
      expect(detail.body.eligibility).toMatchObject({ recentEarningsCents: 300_000 });

      const other = await moneyHero(t);
      expect((await other.agent.get(`${API}/hero/advances/${advanceId}`)).status).toBe(404);
      expect((await other.agent.post(`${API}/hero/advances/${advanceId}/cancel`)).status).toBe(404);
      expect((await hero.agent.get(`${API}/hero-payouts/advances`)).status).toBe(403);
      expect((await hero.agent.post(`${API}/hero-payouts/advances/${advanceId}/approve`).send({})).status).toBe(403);
      const opsManager = await t.as('ops');
      expect((await opsManager.post(`${API}/hero-payouts/advances/${advanceId}/approve`).send({})).status).toBe(403);
      expect((await (await t.as('dispatcher')).get(`${API}/hero-payouts/advances`)).status).toBe(403);
      expect((await brand.owner.get(`${API}/hero/advances`)).status).toBe(403);
    });

    it('approval pays the advance out of the bank into a receivable', async () => {
      const [bank0, payable0] = [await bank(t), await payable(t, hero.id)];
      const res = await finance.post(`${API}/hero-payouts/advances/${advanceId}/approve`).send({ paymentReference: 'VF-ADV-1', note: 'ok' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'ACTIVE', outstandingCents: 100_000, paymentReference: 'VF-ADV-1' });
      expect(await bank(t)).toBe(bank0 - 100_000);
      expect(await advanceReceivable(t, hero.id)).toBe(100_000);
      expect(await payable(t, hero.id)).toBe(payable0); // earnings untouched
      const posting = await postingOf(t, `heroadvance:${advanceId}:paid`);
      expect(posting.lines).toEqual({ [`1310:HERO:${hero.id}`]: 100_000, '1010': -100_000 });
      expect((await finance.post(`${API}/hero-payouts/advances/${advanceId}/approve`).send({})).status).toBe(409);
      expect((await hero.agent.post(`${API}/hero/advances/${advanceId}/cancel`)).status).toBe(409);
      await assertBalanced(t);
    });

    it('deducts 25% of every delivery earning automatically', async () => {
      const payable0 = await payable(t, hero.id);
      const o = await outForDelivery(t, { brandId: brand.id, codCents: 0, hero });
      const res = await hero.agent.post(`${API}/hero/tasks/orders/${o.id}/deliver`).send({ collectedCents: 0 });
      expect(res.status).toBe(200);
      // Earning 2,000 → 500 repays the advance, 1,500 stays with the hero.
      expect(await payable(t, hero.id)).toBe(payable0 + 1_500);
      expect(await advanceReceivable(t, hero.id)).toBe(99_500);
      const posting = await postingOf(t, `heroadvance:${advanceId}:repay:order:${o.id}`);
      expect(posting.kind).toBe('ADVANCE_RECOVERY');
      expect(posting.lines).toEqual({ [`2200:HERO:${hero.id}`]: 500, [`1310:HERO:${hero.id}`]: -500 });

      const view = (await hero.agent.get(`${API}/hero/advances`)).body;
      expect(view.open).toMatchObject({ id: advanceId, status: 'ACTIVE', repaidCents: 500, outstandingCents: 99_500 });
      expect(view.open.statement).toHaveLength(1);
      expect(view.open.statement[0]).toMatchObject({ amountCents: 500, source: 'EARNING', trackingNumber: o.trackingNumber, balanceAfterCents: 99_500 });
      expect(view.eligibility.reasons).toContain('ADVANCE_ALREADY_OPEN');
      await assertBalanced(t);
    });

    it('Finance can record repayments from the balance or in cash, never more than is outstanding', async () => {
      const repay = (body: Record<string, unknown>) => finance.post(`${API}/hero-payouts/advances/${advanceId}/repay`).send(body);
      expect((await repay({ amountCents: 99_501, source: 'CASH' })).body.code).toBe('REPAYMENT_TOO_HIGH');
      expect((await repay({ amountCents: 1_000, source: 'CARD' })).status).toBe(400);
      const payable0 = await payable(t, hero.id);
      // The hero holds 301,500 in cleared earnings, so the balance covers the rest of the advance.
      const rest = await repay({ amountCents: 99_500, source: 'BALANCE' });
      expect(rest.status).toBe(200);
      expect(rest.body).toMatchObject({ status: 'REPAID', repaidCents: 100_000, outstandingCents: 0 });
      expect(rest.body.statement.map((s: { source: string }) => s.source)).toEqual(['EARNING', 'BALANCE']);
      expect(await payable(t, hero.id)).toBe(payable0 - 99_500);
      expect(await advanceReceivable(t, hero.id)).toBe(0);
      await assertBalanced(t);
    });

    it('a repaid advance frees the hero to request again; cash repayments go to the treasury', async () => {
      const again = await ask(hero, { amountCents: 50_000 });
      expect(again.status).toBe(201);
      const cashPay = await finance.post(`${API}/hero-payouts/advances/${again.body.id}/approve`).send({ cash: true });
      expect(cashPay.body).toMatchObject({ status: 'ACTIVE', methodType: 'CASH' });
      expect((await postingOf(t, `heroadvance:${again.body.id}:paid`)).lines).toEqual({ [`1310:HERO:${hero.id}`]: 50_000, '1000': -50_000 });

      const treasury0 = await treasury(t);
      const payable0 = await payable(t, hero.id);
      const part = await finance.post(`${API}/hero-payouts/advances/${again.body.id}/repay`).send({ amountCents: 20_000, source: 'CASH', note: 'Paid at Nasr City hub' });
      expect(part.body).toMatchObject({ status: 'ACTIVE', repaidCents: 20_000, outstandingCents: 30_000 });
      expect(part.body.statement[0]).toMatchObject({ source: 'CASH', amountCents: 20_000, note: 'Paid at Nasr City hub', balanceAfterCents: 30_000 });
      expect(await treasury(t)).toBe(treasury0 + 20_000);
      expect(await payable(t, hero.id)).toBe(payable0);
      const rest = await finance.post(`${API}/hero-payouts/advances/${again.body.id}/repay`).send({ amountCents: 30_000, source: 'CASH' });
      expect(rest.body.status).toBe('REPAID');
      expect(rest.body.repaidAt).toBeTruthy();
      expect(await advanceReceivable(t, hero.id)).toBe(0);
      const history = (await hero.agent.get(`${API}/hero/advances`)).body;
      expect(history.open).toBeNull();
      expect(history.history.map((h: { status: string }) => h.status)).toEqual(['REPAID', 'REPAID']);
      await assertBalanced(t);
    });
  });

  it('refuses a balance repayment the hero cannot cover', async () => {
    const hero = await earner(100_000);
    const a = (await ask(hero, { amountCents: 40_000 })).body;
    await finance.post(`${API}/hero-payouts/advances/${a.id}/approve`).send({});
    // Cash out almost everything, then try to take 40,000 from what is left.
    await setMoney2(t, { cashoutMinCents: 5_000, cashoutDailyLimitCents: 0, cashoutMode: 'BATCH', cashoutFeeFlatCents: 0, cashoutFeeBp: 0 });
    expect((await hero.agent.post(`${API}/hero/cashouts`).send({ amountCents: 90_000 })).status).toBe(201);
    const res = await finance.post(`${API}/hero-payouts/advances/${a.id}/repay`).send({ amountCents: 40_000, source: 'BALANCE' });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'INSUFFICIENT_BALANCE', details: { availableCents: 10_000 } });
    expect(await advanceReceivable(t, hero.id)).toBe(40_000);
    expect(await payable(t, hero.id)).toBe(10_000);
    await assertBalanced(t);
  });

  it('rejection and cancellation move no money', async () => {
    const hero = await earner(200_000);
    const a = (await ask(hero, { amountCents: 30_000 })).body;
    expect((await finance.post(`${API}/hero-payouts/advances/${a.id}/reject`).send({})).status).toBe(400);
    const rejected = await finance.post(`${API}/hero-payouts/advances/${a.id}/reject`).send({ reason: 'Open cash shortage' });
    expect(rejected.body).toMatchObject({ status: 'REJECTED', decisionNote: 'Open cash shortage' });
    const b = (await ask(hero, { amountCents: 30_000 })).body;
    const cancelled = await hero.agent.post(`${API}/hero/advances/${b.id}/cancel`);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect((await finance.post(`${API}/hero-payouts/advances/${b.id}/approve`).send({})).status).toBe(409);
    expect(await advanceReceivable(t, hero.id)).toBe(0);
    expect((await hero.agent.get(`${API}/hero/advances`)).body.eligibility.eligible).toBe(true);
  });
});
