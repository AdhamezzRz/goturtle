import { randomInt } from 'node:crypto';
import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { OrderWorkflowService } from '../src/modules/orders/order-workflow.service';
import { SurchargesService } from '../src/modules/surcharges/surcharges.service';
import type { TestContext } from './helpers';
import { bootTestApp, createTestBrand, orderBody, zoneId } from './ops-factories';
import { assertBalanced, moneyHero, postingOf, STAFF_ACTOR } from './money-factories';
import { API, payable, resetMoney2, setMoney2 } from './money2-factories';

type Staff = Awaited<ReturnType<TestContext['as']>>;
type Brand = Awaited<ReturnType<typeof createTestBrand>>;

describe('Money v1.2 — peak-day surcharges (e2e)', () => {
  let t: TestContext;
  let finance: Staff;
  let nasr: string;
  const created: string[] = [];

  beforeAll(async () => {
    t = await bootTestApp();
    finance = await t.as('finance');
    nasr = await zoneId(t, 'CAI-NASR');
    await resetMoney2(t);
  });
  afterAll(async () => {
    // Rules are global: never leave one behind for the other test files.
    for (const id of created) await t.db.delete(s.surchargeRules).where(eq(s.surchargeRules.id, id));
    t.app.get(SurchargesService).invalidate();
    await resetMoney2(t);
    await t.close();
  });

  const code = (prefix: string) => `${prefix}-${randomInt(1e9)}`;
  /** Creates a rule scoped to one brand so nothing else in the suite is surcharged. */
  const rule = async (brand: Brand, body: Record<string, unknown>) => {
    const res = await finance.post(`${API}/surcharges/rules`).send({ code: code('T'), nameEn: 'Test peak', nameAr: 'زيادة تجريبية', brandIds: [brand.brandId], ...body });
    if (res.status !== 201) throw new Error(`rule failed: ${res.status} ${JSON.stringify(res.body)}`);
    created.push(res.body.id);
    return res.body as { id: string; code: string };
  };
  const simulate = (body: Record<string, unknown>) => finance.post(`${API}/surcharges/simulate`).send({ zoneId: nasr, ...body });

  describe('rules', () => {
    it('creates, lists, updates and deletes a rule, and validates it', async () => {
      const brand = await createTestBrand(t);
      const c = code('WF');
      const res = await finance.post(`${API}/surcharges/rules`).send({
        code: c.toLowerCase(), nameEn: 'White Friday', nameAr: 'الوايت فرايداي', effect: 'FLAT', amountCents: 1000, priority: 5, dateFrom: '2026-11-20', dateTo: '2026-11-30',
        weekdays: [5, 6], hourFrom: 18, hourTo: 23, zoneIds: [nasr], serviceLevels: ['STANDARD'], brandIds: [brand.brandId], isActive: false,
      });
      expect(res.status).toBe(201);
      created.push(res.body.id);
      expect(res.body).toMatchObject({ code: c.toUpperCase(), effect: 'FLAT', amountCents: 1000, bp: 0, priority: 5, weekdays: [5, 6], zoneIds: [nasr], isActive: false });

      const list = await finance.get(`${API}/surcharges/rules`);
      expect(list.status).toBe(200);
      expect(list.body.policy).toMatchObject({ enabled: true, stacking: 'STACK', capCents: 0 });
      expect(list.body.data.some((r: { id: string }) => r.id === res.body.id)).toBe(true);

      const upd = await finance.patch(`${API}/surcharges/rules/${res.body.id}`).send({ effect: 'BP', bp: 2000, isActive: true, weekdays: [] });
      expect(upd.status).toBe(200);
      expect(upd.body).toMatchObject({ effect: 'BP', bp: 2000, amountCents: 0, isActive: true, weekdays: null });

      expect((await finance.post(`${API}/surcharges/rules`).send({ code: c, nameEn: 'Dup', nameAr: 'مكرر', effect: 'FLAT', amountCents: 5 })).status).toBe(409);
      const noAmount = await finance.post(`${API}/surcharges/rules`).send({ code: code('X'), nameEn: 'No amount', nameAr: 'بدون مبلغ', effect: 'FLAT' });
      expect(noAmount.status).toBe(422);
      expect(noAmount.body.code).toBe('INVALID_SURCHARGE');
      const badDates = await finance.post(`${API}/surcharges/rules`).send({ code: code('X'), nameEn: 'Bad', nameAr: 'غلط', effect: 'BP', bp: 100, dateFrom: '2026-12-10', dateTo: '2026-12-01' });
      expect(badDates.body.code).toBe('INVALID_DATE_RANGE');
      const halfWindow = await finance.post(`${API}/surcharges/rules`).send({ code: code('X'), nameEn: 'Bad', nameAr: 'غلط', effect: 'BP', bp: 100, hourFrom: 9 });
      expect(halfWindow.body.code).toBe('INVALID_HOUR_WINDOW');
      const badZone = await finance.post(`${API}/surcharges/rules`).send({ code: code('X'), nameEn: 'Bad', nameAr: 'غلط', effect: 'BP', bp: 100, zoneIds: ['nope'] });
      expect(badZone.body.code).toBe('INVALID_ZONE');
      expect((await finance.post(`${API}/surcharges/rules`).send({ code: 'bad code!', nameEn: 'x', nameAr: 'x', effect: 'PERCENT', weekdays: [9] })).status).toBe(400);

      expect((await finance.delete(`${API}/surcharges/rules/${res.body.id}`)).status).toBe(200);
      expect((await finance.get(`${API}/surcharges/rules/${res.body.id}`)).status).toBe(404);
    });

    it('only staff with pricing rights manage rules; brands and heroes never see them', async () => {
      const body = { code: code('P'), nameEn: 'Perm', nameAr: 'صلاحية', effect: 'FLAT', amountCents: 100 };
      const dispatcher = await t.as('dispatcher');
      expect((await dispatcher.post(`${API}/surcharges/rules`).send(body)).status).toBe(403);
      expect((await dispatcher.get(`${API}/surcharges/rules`)).status).toBe(403);
      const brand = await t.as('brandNile');
      expect((await brand.get(`${API}/surcharges/rules`)).status).toBe(403);
      expect((await brand.post(`${API}/surcharges/simulate`).send({ zoneId: nasr })).status).toBe(403);
      expect((await (await t.as('hero1')).get(`${API}/surcharges/rules`)).status).toBe(403);
      expect((await t.http().get(`${API}/surcharges/rules`)).status).toBe(401);
    });
  });

  describe('pricing', () => {
    it('adds the surcharge as its own fee line on the quote and on the order, VAT included', async () => {
      const brand = await createTestBrand(t);
      const other = await createTestBrand(t);
      const agent = await brand.login();
      const before = await agent.post(`${API}/pricing/quote`).send({ zoneId: nasr, codAmountCents: 125_000 });
      expect(before.body.quote.surchargeCents).toBe(0);

      const flat = await rule(brand, { effect: 'FLAT', amountCents: 1000, priority: 10 });
      const pct = await rule(brand, { effect: 'BP', bp: 2000, priority: 5 });

      const quote = await agent.post(`${API}/pricing/quote`).send({ zoneId: nasr, codAmountCents: 125_000 });
      expect(quote.status).toBe(200);
      const q = quote.body.quote;
      // Tier A base 55 EGP: flat 10 EGP + 20% of 55 = 11 EGP → 21 EGP surcharge, + 14% VAT on it.
      expect(q.shippingFeeCents).toBe(5500);
      expect(q.surchargeCents).toBe(2100);
      expect(q.surcharges.map((l: { code: string; cents: number }) => [l.code, l.cents])).toEqual([[flat.code, 1000], [pct.code, 1100]]);
      expect(q.totalFeesCents).toBe(before.body.quote.totalFeesCents + 2100 + 294);

      const res = await agent.post(`${API}/orders`).send(orderBody());
      expect(res.status).toBe(201);
      expect(res.body.extraFeesCents).toBe(2100);
      expect(res.body.totalFeesCents).toBe(q.totalFeesCents);
      const line = res.body.fees.breakdown.find((b: { key: string }) => b.key === 'surcharge');
      expect(line).toMatchObject({ cents: 2100 });
      expect(line.details).toHaveLength(2);

      // Another brand is not touched by a brand-scoped rule.
      const plain = await (await other.login()).post(`${API}/orders`).send(orderBody());
      expect(plain.body.extraFeesCents).toBe(0);
      expect(plain.body.fees.breakdown.some((b: { key: string }) => b.key === 'surcharge')).toBe(false);

      // Editing the order re-prices it with the same surcharge (reference moment = creation time).
      const edited = await agent.patch(`${API}/orders/${res.body.id}`).send({ package: { weightGrams: 6000 } });
      expect(edited.status).toBe(200);
      expect(edited.body.fees.breakdown.find((b: { key: string }) => b.key === 'surcharge').cents).toBe(2100);
      expect(edited.body.extraFeesCents).toBeGreaterThan(2100);
    });

    it('honours the stacking policy, the cap, exclusive rules and the on/off switch', async () => {
      const brand = await createTestBrand(t);
      await rule(brand, { effect: 'FLAT', amountCents: 1000, priority: 10 });
      await rule(brand, { effect: 'BP', bp: 2000, priority: 5 });
      const total = async () => (await simulate({ brandId: brand.brandId })).body.surchargeCents as number;

      expect(await total()).toBe(2100);
      await setMoney2(t, { surchargeStacking: 'HIGHEST' });
      expect(await total()).toBe(1100);
      await setMoney2(t, { surchargeStacking: 'FIRST' });
      expect(await total()).toBe(1000);
      await setMoney2(t, { surchargeStacking: 'STACK', surchargeCapCents: 1500 });
      const capped = await simulate({ brandId: brand.brandId });
      expect(capped.body).toMatchObject({ surchargeCents: 1500, cappedCents: 600 });
      await setMoney2(t, { surchargeCapCents: 0, surchargeCapBp: 1000 }); // at most 10% of the base fee
      expect(await total()).toBe(550);
      await setMoney2(t, { surchargeCapBp: 0 });

      const top = await rule(brand, { effect: 'FLAT', amountCents: 300, priority: 99, exclusive: true });
      const sim = await simulate({ brandId: brand.brandId });
      expect(sim.body.surchargeCents).toBe(300);
      expect(sim.body.lines).toEqual([expect.objectContaining({ code: top.code, cents: 300 })]);
      expect(sim.body.totalWithCents).toBe(sim.body.totalWithoutCents + 300 + 42);

      await setMoney2(t, { surchargesEnabled: false });
      const off = await (await brand.login()).post(`${API}/pricing/quote`).send({ zoneId: nasr });
      expect(off.body.quote.surchargeCents).toBe(0);
      await resetMoney2(t);
    });

    it('matches on date range, weekday, hour window, zone, service type and the busy threshold', async () => {
      const brand = await createTestBrand(t);
      const r = await rule(brand, {
        effect: 'FLAT', amountCents: 700, dateFrom: '2026-11-20', dateTo: '2026-11-30', weekdays: [5], hourFrom: 22, hourTo: 2, zoneIds: [nasr], serviceLevels: ['EXPRESS', 'SAME_DAY'],
      });
      const hit = { brandId: brand.brandId, date: '2026-11-27', hour: 23, serviceLevel: 'EXPRESS' }; // a Friday, late evening
      const applied = async (over: Record<string, unknown>) => {
        const res = await simulate({ ...hit, ...over });
        expect(res.status).toBe(200);
        return res.body.rules.find((x: { id: string }) => x.id === r.id).appliedCents as number;
      };
      expect(await applied({})).toBe(700);
      expect(await applied({ hour: 1 })).toBe(700); // the window wraps midnight
      expect(await applied({ hour: 12 })).toBe(0);
      expect(await applied({ date: '2026-11-26' })).toBe(0); // Thursday
      expect(await applied({ date: '2026-12-04' })).toBe(0); // a Friday outside the range
      expect(await applied({ serviceLevel: 'STANDARD' })).toBe(0);
      expect(await applied({ zoneId: await zoneId(t, 'CAI-MAADI') })).toBe(0);

      const busy = await rule(brand, { effect: 'BP', bp: 1000, minLoad: 40 });
      const busyAt = async (load: number) => (await simulate({ brandId: brand.brandId, date: '2026-12-05', load })).body.rules.find((x: { id: string }) => x.id === busy.id).appliedCents;
      expect(await busyAt(39)).toBe(0);
      expect(await busyAt(40)).toBe(550);

      const missing = await simulate({ zoneId: 'nope' });
      expect(missing.status).toBe(404);
    });

    it('turns on the busy rule from the real order count of the zone', async () => {
      const brand = await createTestBrand(t);
      const agent = await brand.login();
      const svc = t.app.get(SurchargesService);
      svc.invalidate();
      const load = await svc.zoneLoad(nasr);
      await rule(brand, { effect: 'FLAT', amountCents: 500, minLoad: load + 2 });
      const first = await agent.post(`${API}/orders`).send(orderBody());
      expect(first.body.extraFeesCents).toBe(0);
      await agent.post(`${API}/orders`).send(orderBody());
      svc.invalidate(); // the count is cached for a few seconds
      const third = await agent.post(`${API}/orders`).send(orderBody());
      expect(third.body.extraFeesCents).toBe(500);
    });
  });

  describe('money', () => {
    it('bills the surcharge to the brand with the other fees and pays the hero their share on delivery', async () => {
      const brand = await createTestBrand(t);
      const hero = await moneyHero(t);
      await rule(brand, { effect: 'FLAT', amountCents: 1000, heroShareBp: 5000 }); // half of it goes to the hero
      await rule(brand, { effect: 'FLAT', amountCents: 400 }); // default share
      await setMoney2(t, { surchargeHeroShareBp: 2500 });

      const res = await (await brand.login()).post(`${API}/orders`).send(orderBody({ paymentMethod: 'PREPAID', codAmountCents: 0 }));
      expect(res.status).toBe(201);
      const o = res.body;
      expect(o.extraFeesCents).toBe(1400);

      const wf = t.app.get(OrderWorkflowService);
      await wf.transition(o.id, 'RECEIVED_AT_HUB', STAFF_ACTOR, { hubId: hero.hubId });
      await wf.transition(o.id, 'ASSIGNED', STAFF_ACTOR, { courierId: hero.id });
      await wf.transition(o.id, 'OUT_FOR_DELIVERY', STAFF_ACTOR, { courierId: hero.id });
      const payable0 = await payable(t, hero.id);
      const done = await hero.agent.post(`${API}/hero/tasks/orders/${o.id}/deliver`).send({ collectedCents: 0 });
      expect(done.status).toBe(200);

      // 50% of 1,000 + 25% of 400 = 600 on top of the 2,000 delivery earning.
      const bonus = await postingOf(t, `order:${o.id}:earning:surcharge`);
      expect(bonus.kind).toBe('COURIER_EARNING');
      expect(bonus.lines[`2200:HERO:${hero.id}`]).toBe(-600);
      expect(await payable(t, hero.id)).toBe(payable0 + 2_000 + 600);

      // The brand is charged the full fee, surcharge and its VAT included.
      const fees = await postingOf(t, `order:${o.id}:fees`);
      const charged = Object.entries(fees.lines).filter(([, v]) => v > 0).reduce((sum, [, v]) => sum + v, 0);
      expect(charged).toBe(o.totalFeesCents);
      expect(o.totalFeesCents).toBe(Math.round((5500 + 1400) * 1.14));
      await assertBalanced(t);
      await resetMoney2(t);
    });
  });
});
