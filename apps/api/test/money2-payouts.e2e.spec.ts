import { eq } from 'drizzle-orm';
import { courierPayouts, heroCashouts } from '../src/db/schema';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { assertBalanced, balance, deliveredOrder, moneyBrand, moneyHero, postingOf } from './money-factories';
import { addWallet, API, bank, clearing, earn, payable, resetMoney2, setMoney2, type MoneyHero } from './money2-factories';

const FIN_REV = { company: 'REVENUE_FINANCE' } as const;

describe('Money v1.2 — hero cash-outs (e2e)', () => {
  let t: TestContext;
  let finance: Awaited<ReturnType<TestContext['as']>>;

  beforeAll(async () => {
    t = await bootTestApp();
    finance = await t.as('finance');
    await setMoney2(t, { cashoutHoldHours: 0, cashoutMode: 'BATCH', cashoutProvider: 'manual', cashoutMinCents: 5_000, cashoutFeeFlatCents: 0, cashoutFeeBp: 0, cashoutDailyLimitCents: 0 });
  });
  afterAll(async () => {
    await resetMoney2(t);
    await t.close();
  });

  const funded = async (cents: number) => {
    const hero = await moneyHero(t);
    await earn(t, hero.id, cents);
    const method = await addWallet(hero);
    return { hero, method };
  };
  const request = (hero: MoneyHero, body: Record<string, unknown>) => hero.agent.post(`${API}/hero/cashouts`).send(body);

  describe('payout methods', () => {
    let hero: MoneyHero;
    beforeAll(async () => {
      hero = await moneyHero(t);
    });

    it('validates each method type', async () => {
      const post = (body: Record<string, unknown>) => hero.agent.post(`${API}/hero/cashouts/methods`).send(body);
      expect((await post({ type: 'VODAFONE_CASH', walletPhone: '0123' })).body.code).toBe('INVALID_PAYOUT_METHOD');
      expect((await post({ type: 'VODAFONE_CASH', walletPhone: '01112345678' })).status).toBe(400); // not a 010 number
      expect((await post({ type: 'INSTAPAY', instapayAddress: 'not an address' })).status).toBe(400);
      expect((await post({ type: 'BANK', accountName: 'Ahmed Ali', bankName: 'CIB', iban: 'EG12' })).status).toBe(400);
      expect((await post({ type: 'BITCOIN', walletPhone: '01012345678' })).status).toBe(400);
    });

    it('saves wallet, InstaPay and bank methods; the first becomes the default', async () => {
      const wallet = await hero.agent.post(`${API}/hero/cashouts/methods`).send({ type: 'VODAFONE_CASH', walletPhone: '010 1234 5671', label: 'My wallet' });
      expect(wallet.status).toBe(201);
      expect(wallet.body).toMatchObject({ type: 'VODAFONE_CASH', destination: '+201012345671', isDefault: true, label: 'My wallet' });
      const insta = await hero.agent.post(`${API}/hero/cashouts/methods`).send({ type: 'INSTAPAY', instapayAddress: 'Ahmed.Ali@instapay' });
      expect(insta.body).toMatchObject({ destination: 'ahmed.ali@instapay', isDefault: false });
      const bankRes = await hero.agent.post(`${API}/hero/cashouts/methods`).send({ type: 'BANK', accountName: 'Ahmed Ali', bankName: 'CIB', iban: 'EG38 0019 0005 0000 0000 2631 8000 2', isDefault: true });
      expect(bankRes.body).toMatchObject({ destination: 'EG380019000500000000263180002', accountName: 'Ahmed Ali', isDefault: true });
      const dup = await hero.agent.post(`${API}/hero/cashouts/methods`).send({ type: 'VODAFONE_CASH', walletPhone: '01012345671' });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('DUPLICATE_PAYOUT_METHOD');
      const list = await hero.agent.get(`${API}/hero/cashouts/methods`);
      expect(list.body.map((m: { type: string }) => m.type)).toEqual(['BANK', 'VODAFONE_CASH', 'INSTAPAY']);
    });

    it('keeps methods private to their hero and promotes another default on removal', async () => {
      const other = await moneyHero(t);
      const mine = (await hero.agent.get(`${API}/hero/cashouts/methods`)).body as Array<{ id: string; isDefault: boolean; type: string }>;
      const bankMethod = mine.find((m) => m.type === 'BANK')!;
      expect((await other.agent.delete(`${API}/hero/cashouts/methods/${bankMethod.id}`)).status).toBe(404);
      expect((await other.agent.post(`${API}/hero/cashouts/methods/${bankMethod.id}/default`)).status).toBe(404);
      const after = await hero.agent.delete(`${API}/hero/cashouts/methods/${bankMethod.id}`);
      expect(after.status).toBe(200);
      expect(after.body).toHaveLength(2);
      expect(after.body[0]).toMatchObject({ type: 'VODAFONE_CASH', isDefault: true });
      expect((await finance.get(`${API}/hero/cashouts/methods`)).status).toBe(403);
    });
  });

  describe('available balance', () => {
    it('holds fresh earnings, subtracts COD cash owed and payroll payouts already generated', async () => {
      const hero = await moneyHero(t);
      const brand = await moneyBrand(t);
      await earn(t, hero.id, 50_000);
      await setMoney2(t, { cashoutHoldHours: 24 });
      let b = (await hero.agent.get(`${API}/hero/cashouts/balance`)).body;
      expect(b).toMatchObject({ payableCents: 50_000, heldCents: 50_000, availableCents: 0, rules: { holdHours: 24, mode: 'BATCH' } });
      await setMoney2(t, { cashoutHoldHours: 0 });
      b = (await hero.agent.get(`${API}/hero/cashouts/balance`)).body;
      expect(b).toMatchObject({ payableCents: 50_000, heldCents: 0, cashOwedCents: 0, availableCents: 50_000 });

      // A delivered COD parcel: +2,000 earning, but the hero now holds 30,000 of the brand's cash.
      await deliveredOrder(t, { brandId: brand.id, codCents: 30_000, courierId: hero.id });
      b = (await hero.agent.get(`${API}/hero/cashouts/balance`)).body;
      expect(b).toMatchObject({ payableCents: 52_000, cashOwedCents: 30_000, availableCents: 22_000 });

      // Payroll already generated a payout for 10,000 of it.
      const [p] = await t.db.insert(courierPayouts).values({ code: `PAY-T${Date.now() % 1e6}`, courierId: hero.id, periodStart: new Date(), periodEnd: new Date(), netCents: 10_000, status: 'DRAFT' }).$returningId();
      b = (await hero.agent.get(`${API}/hero/cashouts/balance`).query({ amountCents: 12_000 })).body;
      expect(b).toMatchObject({ reservedCents: 10_000, availableCents: 12_000, maxCashoutCents: 12_000 });
      expect(b.preview).toEqual({ amountCents: 12_000, feeCents: 0, netCents: 12_000 });
      await t.db.delete(courierPayouts).where(eq(courierPayouts.id, p.id));

      const ops = await finance.get(`${API}/hero-payouts/cashouts/heroes/${hero.id}/balance`);
      expect(ops.body).toMatchObject({ payableCents: 52_000, availableCents: 22_000 });
    });
  });

  describe('requesting', () => {
    it('refuses amounts below the minimum, above the balance, or without a payout method', async () => {
      const bare = await moneyHero(t);
      await earn(t, bare.id, 20_000);
      const noMethod = await request(bare, { amountCents: 10_000 });
      expect(noMethod.status).toBe(422);
      expect(noMethod.body.code).toBe('NO_PAYOUT_METHOD');

      const { hero } = await funded(20_000);
      const low = await request(hero, { amountCents: 4_999 });
      expect(low.status).toBe(422);
      expect(low.body.code).toBe('CASHOUT_BELOW_MINIMUM');
      const high = await request(hero, { amountCents: 20_001 });
      expect(high.status).toBe(422);
      expect(high.body).toMatchObject({ code: 'INSUFFICIENT_BALANCE', details: { availableCents: 20_000 } });
      expect((await request(hero, { amountCents: 0 })).status).toBe(400);
      expect((await request(hero, { amountCents: 10_000, surprise: true })).status).toBe(400);
      expect(await payable(t, hero.id)).toBe(20_000);
    });

    it('moves the amount out of the balance at once, charges the fee and is idempotent by key', async () => {
      await setMoney2(t, { cashoutFeeFlatCents: 200, cashoutFeeBp: 100 });
      const { hero, method } = await funded(60_000);
      const c0 = await clearing(t);
      const earned0 = (await hero.agent.get(`${API}/hero/me/earnings`)).body.totals;
      const res = await request(hero, { amountCents: 25_000, idempotencyKey: 'tap-0001-abc' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'REQUESTED', mode: 'BATCH', amountCents: 25_000, feeCents: 450, netCents: 24_550, methodType: 'VODAFONE_CASH', duplicate: false });
      expect(res.body.code).toMatch(/^CO-\d{6}$/);
      expect(res.body.idempotencyKey).toBeUndefined();
      expect(await payable(t, hero.id)).toBe(35_000);
      expect(await clearing(t)).toBe(c0 + 25_000);
      const posting = await postingOf(t, `cashout:${res.body.id}:request`);
      expect(posting.kind).toBe('COURIER_PAYOUT');
      expect(posting.lines).toEqual({ [`2200:HERO:${hero.id}`]: 25_000, '2210': -25_000 });

      const again = await request(hero, { amountCents: 25_000, idempotencyKey: 'tap-0001-abc' });
      expect(again.body).toMatchObject({ id: res.body.id, duplicate: true });
      expect(await payable(t, hero.id)).toBe(35_000);

      const b = (await hero.agent.get(`${API}/hero/cashouts/balance`)).body;
      expect(b).toMatchObject({ availableCents: 35_000, inTransitCents: 25_000, openCashouts: 1 });
      // The earnings statement shows the cash-out as money paid out, not as negative earnings.
      const earned1 = (await hero.agent.get(`${API}/hero/me/earnings`)).body.totals;
      expect(earned1.earnedCents).toBe(earned0.earnedCents);
      expect(earned1.paidOutCents).toBe(earned0.paidOutCents + 25_000);
      const list = await hero.agent.get(`${API}/hero/cashouts`);
      expect(list.body.data).toHaveLength(1);
      await setMoney2(t, { cashoutFeeFlatCents: 0, cashoutFeeBp: 0 });
      await assertBalanced(t);
    });

    it('enforces the daily limit', async () => {
      await setMoney2(t, { cashoutDailyLimitCents: 30_000 });
      const { hero } = await funded(100_000);
      expect((await request(hero, { amountCents: 20_000 })).status).toBe(201);
      const over = await request(hero, { amountCents: 15_000 });
      expect(over.status).toBe(422);
      expect(over.body).toMatchObject({ code: 'CASHOUT_DAILY_LIMIT', details: { dailyLeftCents: 10_000 } });
      expect((await request(hero, { amountCents: 10_000 })).status).toBe(201);
      await setMoney2(t, { cashoutDailyLimitCents: 0 });
    });

    it('never lets concurrent requests take more than the available balance', async () => {
      const { hero } = await funded(100_000);
      const results = await Promise.all(Array.from({ length: 8 }, () => request(hero, { amountCents: 30_000 })));
      const ok = results.filter((r) => r.status === 201);
      const refused = results.filter((r) => r.status !== 201);
      expect(ok).toHaveLength(3);
      expect(refused.every((r) => r.status === 422 && r.body.code === 'INSUFFICIENT_BALANCE')).toBe(true);
      expect(await payable(t, hero.id)).toBe(10_000);
      const b = (await hero.agent.get(`${API}/hero/cashouts/balance`)).body;
      expect(b).toMatchObject({ availableCents: 10_000, inTransitCents: 90_000 });
      await assertBalanced(t);
    });

    it('creates one cash-out when the same key is sent in parallel', async () => {
      const { hero } = await funded(100_000);
      const results = await Promise.all(Array.from({ length: 5 }, () => request(hero, { amountCents: 20_000, idempotencyKey: 'double-tap-777' })));
      expect(results.every((r) => r.status === 201)).toBe(true);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(await payable(t, hero.id)).toBe(80_000);
      const rows = await t.db.select().from(heroCashouts).where(eq(heroCashouts.courierId, hero.id));
      expect(rows).toHaveLength(1);
    });

    it('is switched off by the setting', async () => {
      const { hero } = await funded(20_000);
      await setMoney2(t, { cashoutEnabled: false });
      const res = await request(hero, { amountCents: 10_000 });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CASHOUT_DISABLED');
      await setMoney2(t, { cashoutEnabled: true });
    });
  });

  describe('Ops queue', () => {
    it('approve → export file → mark paid posts bank and fee revenue', async () => {
      await setMoney2(t, { cashoutFeeFlatCents: 300 });
      const { hero, method } = await funded(80_000);
      const a = (await request(hero, { amountCents: 30_000 })).body;
      const b = (await request(hero, { amountCents: 20_000 })).body;
      await setMoney2(t, { cashoutFeeFlatCents: 0 });

      const queue = await finance.get(`${API}/hero-payouts/cashouts`).query({ status: 'REQUESTED', courierId: hero.id });
      expect(queue.status).toBe(200);
      expect(queue.body.data).toHaveLength(2);
      expect(queue.body.data[0]).toMatchObject({ destination: method.destination, courier: { id: hero.id } });
      expect(queue.body.totals.REQUESTED).toMatchObject({ count: 2, amountCents: 50_000, netCents: 49_400 });

      // Paying before approval is refused.
      const early = await finance.post(`${API}/hero-payouts/cashouts/${a.id}/pay`).send({});
      expect(early.status).toBe(409);
      expect(early.body.code).toBe('INVALID_STATE');

      for (const c of [a, b]) {
        const res = await finance.post(`${API}/hero-payouts/cashouts/${c.id}/approve`);
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('APPROVED'); // the manual provider waits for Finance
      }
      const exported = await finance.post(`${API}/hero-payouts/cashouts/export`).send({ ids: [a.id, b.id] });
      expect(exported.status).toBe(200);
      expect(exported.body.batch).toMatchObject({ itemsCount: 2, totalNetCents: 49_400 });
      expect(exported.body.filename).toMatch(/^COB-\d{5}\.csv$/);
      const lines = (exported.body.csv as string).replace('﻿', '').trim().split('\r\n');
      expect(lines[0]).toBe('Reference,Hero code,Hero name,Method,Destination,Account name,Bank,Amount EGP,Status');
      expect(lines).toHaveLength(3);
      expect(lines[1]).toContain(a.code);
      expect(lines[1]).toContain(method.destination);
      expect(lines[1]).toContain('297.00');
      const again = await finance.post(`${API}/hero-payouts/cashouts/export`).send({ ids: [a.id] });
      expect(again.status).toBe(422); // already exported

      const file = await finance.get(`${API}/hero-payouts/cashouts/batches/${exported.body.batch.id}/file`);
      expect(file.status).toBe(200);
      expect(file.headers['content-type']).toContain('text/csv');
      expect(file.text).toContain(b.code);

      const [bank0, clearing0, fee0] = [await bank(t), await clearing(t), await balance(t, FIN_REV)];
      const paid = await finance.post(`${API}/hero-payouts/cashouts/${a.id}/pay`).send({ paymentReference: 'VF-778899' });
      expect(paid.status).toBe(200);
      expect(paid.body).toMatchObject({ status: 'PAID', paymentReference: 'VF-778899' });
      expect(paid.body.paidAt).toBeTruthy();
      expect(await bank(t)).toBe(bank0 - 29_700);
      expect(await clearing(t)).toBe(clearing0 - 30_000);
      expect(await balance(t, FIN_REV)).toBe(fee0 + 300);
      expect((await postingOf(t, `cashout:${a.id}:paid`)).lines).toEqual({ '2210': 30_000, '1010': -29_700, '4030': -300 });
      // Paying twice changes nothing.
      expect((await finance.post(`${API}/hero-payouts/cashouts/${a.id}/pay`).send({})).status).toBe(409);
      expect(await bank(t)).toBe(bank0 - 29_700);

      const batchPay = await finance.post(`${API}/hero-payouts/cashouts/batches/${exported.body.batch.id}/pay`).send({ paymentReference: 'BULK-1' });
      expect(batchPay.body).toMatchObject({ paid: 1 });
      expect((await finance.get(`${API}/hero-payouts/cashouts/${b.id}`)).body).toMatchObject({ status: 'PAID', paymentReference: 'BULK-1' });
      const batches = await finance.get(`${API}/hero-payouts/cashouts/batches`);
      expect(batches.body.find((x: { id: string }) => x.id === exported.body.batch.id)).toMatchObject({ unpaidCount: 0 });
      expect(await payable(t, hero.id)).toBe(30_000);
      await assertBalanced(t);
    });

    it('a failed transfer or a rejection returns the amount to the hero', async () => {
      const { hero } = await funded(40_000);
      const a = (await request(hero, { amountCents: 15_000 })).body;
      const b = (await request(hero, { amountCents: 10_000 })).body;
      expect(await payable(t, hero.id)).toBe(15_000);

      const noReason = await finance.post(`${API}/hero-payouts/cashouts/${b.id}/reject`).send({});
      expect(noReason.status).toBe(400);
      const rejected = await finance.post(`${API}/hero-payouts/cashouts/${b.id}/reject`).send({ reason: 'Name does not match the wallet' });
      expect(rejected.body).toMatchObject({ status: 'REJECTED', failureReason: 'Name does not match the wallet' });
      expect(await payable(t, hero.id)).toBe(25_000);

      // Failing needs an approved (or exported) request.
      expect((await finance.post(`${API}/hero-payouts/cashouts/${a.id}/fail`).send({ reason: 'bounced' })).status).toBe(409);
      await finance.post(`${API}/hero-payouts/cashouts/${a.id}/approve`);
      const c0 = await clearing(t);
      const failed = await finance.post(`${API}/hero-payouts/cashouts/${a.id}/fail`).send({ reason: 'Wallet is not registered' });
      expect(failed.body).toMatchObject({ status: 'FAILED', failureReason: 'Wallet is not registered' });
      expect(await payable(t, hero.id)).toBe(40_000);
      expect(await clearing(t)).toBe(c0 - 15_000);
      expect((await postingOf(t, `cashout:${a.id}:release`)).lines).toEqual({ '2210': 15_000, [`2200:HERO:${hero.id}`]: -15_000 });
      expect((await finance.post(`${API}/hero-payouts/cashouts/${a.id}/pay`).send({})).status).toBe(409);
      const b2 = (await hero.agent.get(`${API}/hero/cashouts/balance`)).body;
      expect(b2).toMatchObject({ availableCents: 40_000, inTransitCents: 0 });
      await assertBalanced(t);
    });

    it('a hero can cancel only their own untouched request', async () => {
      const { hero } = await funded(30_000);
      const other = await moneyHero(t);
      const c = (await request(hero, { amountCents: 10_000 })).body;
      expect((await other.agent.post(`${API}/hero/cashouts/${c.id}/cancel`)).status).toBe(404);
      const cancelled = await hero.agent.post(`${API}/hero/cashouts/${c.id}/cancel`);
      expect(cancelled.body.status).toBe('CANCELLED');
      expect(await payable(t, hero.id)).toBe(30_000);
      const d = (await request(hero, { amountCents: 10_000 })).body;
      await finance.post(`${API}/hero-payouts/cashouts/${d.id}/approve`);
      expect((await hero.agent.post(`${API}/hero/cashouts/${d.id}/cancel`)).status).toBe(409);
    });

    it('is closed to roles without the payouts permission', async () => {
      const { hero } = await funded(30_000);
      const c = (await request(hero, { amountCents: 10_000 })).body;
      const dispatcher = await t.as('dispatcher');
      expect((await dispatcher.get(`${API}/hero-payouts/cashouts`)).status).toBe(403);
      const opsManager = await t.as('ops'); // can read finance, cannot move money
      expect((await opsManager.get(`${API}/hero-payouts/cashouts`)).status).toBe(200);
      expect((await opsManager.post(`${API}/hero-payouts/cashouts/${c.id}/approve`)).status).toBe(403);
      expect((await hero.agent.get(`${API}/hero-payouts/cashouts`)).status).toBe(403);
      expect((await hero.agent.post(`${API}/hero-payouts/cashouts/${c.id}/approve`)).status).toBe(403);
      expect((await t.http().get(`${API}/hero/cashouts/balance`)).status).toBe(401);
      const brand = await moneyBrand(t);
      expect((await brand.owner.get(`${API}/hero/cashouts/balance`)).status).toBe(403);
    });
  });

  describe('instant mode with the console sandbox provider', () => {
    beforeAll(() => setMoney2(t, { cashoutMode: 'INSTANT', cashoutProvider: 'console' }));
    afterAll(() => setMoney2(t, { cashoutMode: 'BATCH', cashoutProvider: 'manual' }));

    it('pays at once', async () => {
      const { hero } = await funded(50_000);
      const bank0 = await bank(t);
      const res = await request(hero, { amountCents: 20_000 });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'PAID', mode: 'INSTANT', provider: 'console' });
      expect(res.body.providerReference).toBe(`console-${res.body.code}`);
      expect(await bank(t)).toBe(bank0 - 20_000);
      expect(await payable(t, hero.id)).toBe(30_000);
      await assertBalanced(t);
    });

    it('returns the balance when the provider refuses the transfer', async () => {
      const hero = await moneyHero(t);
      await earn(t, hero.id, 50_000);
      await addWallet(hero, '01055550000'); // the sandbox refuses numbers ending in 0000
      const res = await request(hero, { amountCents: 20_000 });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'FAILED', failureReason: 'Sandbox: this destination always fails' });
      expect(await payable(t, hero.id)).toBe(50_000);
      await assertBalanced(t);
    });
  });
});
