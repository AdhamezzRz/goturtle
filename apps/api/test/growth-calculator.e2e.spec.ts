import { eq, like } from 'drizzle-orm';
import { quote } from '@goturtle/shared';
import * as s from '../src/db/schema';
import { PricingService } from '../src/modules/pricing/pricing.service';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { API, PUB, setGrowth, visitor, zoneByCode } from './growth-factories';

describe('Growth — public price calculator', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await bootTestApp();
    await setGrowth(t);
  });
  afterAll(async () => {
    await setGrowth(t);
    await t.close();
  });

  const expected = async (planId: string, zoneCode: string, input: { weightGrams: number; codAmountCents: number; serviceLevel?: 'STANDARD' | 'SAME_DAY' | 'EXPRESS' | 'SCHEDULED' }) => {
    const zone = await zoneByCode(t, zoneCode);
    const { card } = await t.app.get(PricingService).rateCardForPlan(planId);
    return quote(card, {
      tier: zone.tier, serviceLevel: input.serviceLevel ?? 'STANDARD', type: 'DELIVERY', weightGrams: input.weightGrams,
      paymentMethod: input.codAmountCents > 0 ? 'COD' : 'PREPAID', codAmountCents: input.codAmountCents, declaredValueCents: 0, feesPaidBy: 'BRAND',
    });
  };
  const defaultPlanId = async () => (await t.db.select().from(s.pricingPlans).where(eq(s.pricingPlans.isDefault, true)).limit(1))[0].id;
  const otherPlanId = async () => (await t.db.select().from(s.pricingPlans).where(like(s.pricingPlans.name, 'Growth%')).limit(1))[0].id;

  it('offers the served zones and service types without signing in', async () => {
    const res = await visitor(t).get(`${PUB}/calculator/options`);
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.zones.length).toBeGreaterThan(3);
    expect(res.body.zones[0]).toEqual(expect.objectContaining({ id: expect.any(String), nameEn: expect.any(String), nameAr: expect.any(String), tier: expect.any(String) }));
    expect(res.body.serviceLevels).toContain('STANDARD');
    expect(res.body.includedWeightGrams).toBeGreaterThan(0);
  });

  it('quotes exactly what the pricing engine charges on the default plan, with a breakdown', async () => {
    const pickup = await zoneByCode(t, 'CAI-NASR');
    const delivery = await zoneByCode(t, 'CAI-MAADI');
    const res = await visitor(t).post(`${PUB}/calculator/quote`).send({ pickupZoneId: pickup.id, deliveryZoneId: delivery.id, weightGrams: 3500, codAmountCents: 120_000, serviceLevel: 'STANDARD' });
    expect(res.status).toBe(200);
    const want = await expected(await defaultPlanId(), 'CAI-MAADI', { weightGrams: 3500, codAmountCents: 120_000 });
    expect(res.body.quote).toEqual(want);
    expect(res.body.quote.codFeeCents).toBeGreaterThan(0);
    expect(res.body.quote.weightFeeCents).toBeGreaterThan(0);
    expect(res.body.quote.breakdown.length).toBeGreaterThan(1);
    expect(res.body).toMatchObject({ pickupZone: { id: pickup.id }, deliveryZone: { id: delivery.id, slaHours: expect.any(Number) }, input: { weightGrams: 3500, codAmountCents: 120_000, serviceLevel: 'STANDARD' } });

    // Prepaid parcels pay no COD fee; express costs more than standard.
    const prepaid = await visitor(t).post(`${PUB}/calculator/quote`).send({ deliveryZoneId: delivery.id, weightGrams: 1000, codAmountCents: 0 });
    expect(prepaid.status).toBe(200);
    expect(prepaid.body.quote.codFeeCents).toBe(0);
    expect(prepaid.body.pickupZone).toBeNull();
    const express = await visitor(t).post(`${PUB}/calculator/quote`).send({ deliveryZoneId: delivery.id, weightGrams: 1000, codAmountCents: 0, serviceLevel: 'EXPRESS' });
    expect(express.body.quote.shippingFeeCents).toBeGreaterThan(prepaid.body.quote.shippingFeeCents);
  });

  it('validates the input', async () => {
    const v = visitor(t);
    const zone = await zoneByCode(t);
    expect((await v.post(`${PUB}/calculator/quote`).send({ deliveryZoneId: zone.id, weightGrams: 0, codAmountCents: 0 })).status).toBe(400);
    expect((await v.post(`${PUB}/calculator/quote`).send({ deliveryZoneId: zone.id, weightGrams: 1000, codAmountCents: -5 })).status).toBe(400);
    expect((await v.post(`${PUB}/calculator/quote`).send({ deliveryZoneId: zone.id, weightGrams: 1000, codAmountCents: 0, serviceLevel: 'ROCKET' })).status).toBe(400);
    expect((await v.post(`${PUB}/calculator/quote`).send({ deliveryZoneId: 'nozone', weightGrams: 1000, codAmountCents: 0 })).status).toBe(404);
    expect((await v.post(`${PUB}/calculator/quote`).send({ weightGrams: 1000, codAmountCents: 0 })).status).toBe(400);
  });

  it('quotes from the plan chosen in Settings → Growth, and falls back to the default plan when it is gone', async () => {
    const plan = await otherPlanId();
    const zone = await zoneByCode(t, 'CAI-NASR');
    // Only staff who manage settings can change it.
    const brand = await t.as('brandNile');
    expect((await brand.put(`${API}/settings/growth`).send({ calculatorPlanId: plan })).status).toBeGreaterThanOrEqual(403);
    await setGrowth(t, { calculatorPlanId: plan });
    const res = await visitor(t).post(`${PUB}/calculator/quote`).send({ deliveryZoneId: zone.id, weightGrams: 1000, codAmountCents: 50_000 });
    expect(res.body.quote).toEqual(await expected(plan, 'CAI-NASR', { weightGrams: 1000, codAmountCents: 50_000 }));
    const standard = await expected(await defaultPlanId(), 'CAI-NASR', { weightGrams: 1000, codAmountCents: 50_000 });
    expect(res.body.quote.totalFeesCents).toBeLessThan(standard.totalFeesCents);

    await setGrowth(t, { calculatorPlanId: 'nosuchplan' });
    const fallback = await visitor(t).post(`${PUB}/calculator/quote`).send({ deliveryZoneId: zone.id, weightGrams: 1000, codAmountCents: 50_000 });
    expect(fallback.status).toBe(200);
    expect(fallback.body.quote).toEqual(standard);
    await setGrowth(t);
  });

  it('can be switched off', async () => {
    await setGrowth(t, { calculatorEnabled: false });
    const zone = await zoneByCode(t);
    expect((await visitor(t).get(`${PUB}/calculator/options`)).body).toMatchObject({ enabled: false, zones: [] });
    const res = await visitor(t).post(`${PUB}/calculator/quote`).send({ deliveryZoneId: zone.id, weightGrams: 1000, codAmountCents: 0 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CALCULATOR_DISABLED');
    await setGrowth(t);
  });

  it('is rate limited per visitor', async () => {
    const v = visitor(t);
    const zone = await zoneByCode(t);
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) statuses.push((await v.post(`${PUB}/calculator/quote`).send({ deliveryZoneId: zone.id, weightGrams: 1000, codAmountCents: 0 })).status);
    expect(statuses.slice(0, 30).every((st) => st === 200)).toBe(true);
    expect(statuses.slice(30)).toEqual([429, 429]);
    // Another visitor is not affected.
    expect((await visitor(t).post(`${PUB}/calculator/quote`).send({ deliveryZoneId: zone.id, weightGrams: 1000, codAmountCents: 0 })).status).toBe(200);
  });
});
