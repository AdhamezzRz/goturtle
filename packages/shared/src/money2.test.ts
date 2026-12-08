import {
  advanceLimit, advanceRepayment, availableBalance, cashoutFee, evaluateSurcharges, hhmmToMinutes, minutesToHhmm, quote, slotAdherence,
  slotLabel, surchargeHeroBonus, weekdayOf, type RateCard, type SurchargeRule,
} from './index';

const card: RateCard = {
  codFeeBp: 100, codFeeMinCents: 500, includedWeightGrams: 3000, extraKgCents: 500, returnFeeBp: 5000, exchangeFeeCents: 2000, insuranceBp: 0, vatBp: 1400,
  rules: [{ tier: 'A', serviceLevel: 'STANDARD', baseFeeCents: 5000 }],
};

const rule = (over: Partial<SurchargeRule>): SurchargeRule => ({
  id: over.code ?? 'r', code: 'R', nameEn: 'Rule', nameAr: 'قاعدة', priority: 0, effect: 'FLAT', amountCents: 0, bp: 0, exclusive: false,
  dateFrom: null, dateTo: null, weekdays: null, hourFrom: null, hourTo: null, zoneIds: null, serviceLevels: null, brandIds: null, minLoad: null, heroShareBp: null,
  ...over,
});
// 2026-12-10 is a Thursday.
const ctx = { date: '2026-12-10', hour: 20, zoneId: 'z1', serviceLevel: 'STANDARD', brandId: 'b1' };

describe('hero cash-out maths', () => {
  it('charges flat + percentage, never more than the amount', () => {
    expect(cashoutFee(10_000, { flatCents: 200, bp: 100 })).toBe(300);
    expect(cashoutFee(100, { flatCents: 500, bp: 0 })).toBe(100);
    expect(cashoutFee(0, { flatCents: 500, bp: 100 })).toBe(0);
  });
  it('available balance is never negative', () => {
    expect(availableBalance({ payableCents: 50_000, heldCents: 10_000, cashOwedCents: 15_000, reservedCents: 5_000 })).toBe(20_000);
    expect(availableBalance({ payableCents: 5_000, heldCents: 0, cashOwedCents: 15_000, reservedCents: 0 })).toBe(0);
  });
  it('advance limit and repayment', () => {
    expect(advanceLimit(400_000, { multiplierPct: 50, maxCents: 150_000 })).toBe(150_000);
    expect(advanceLimit(100_000, { multiplierPct: 50, maxCents: 150_000 })).toBe(50_000);
    expect(advanceRepayment(2_000, 100_000, 25)).toBe(500);
    expect(advanceRepayment(2_000, 300, 25)).toBe(300);
    expect(advanceRepayment(2_000, 0, 25)).toBe(0);
  });
});

describe('surcharge engine', () => {
  it('matches date range, weekday, hour window (wrapping), zone, service and brand', () => {
    expect(weekdayOf('2026-12-10')).toBe(4);
    const match = (over: Partial<SurchargeRule>, c: typeof ctx & { load?: number } = ctx) => evaluateSurcharges([rule({ amountCents: 1000, ...over })], c, 5000).totalCents;
    expect(match({})).toBe(1000);
    expect(match({ dateFrom: '2026-12-11' })).toBe(0);
    expect(match({ dateFrom: '2026-12-01', dateTo: '2026-12-10' })).toBe(1000);
    expect(match({ weekdays: [5, 6] })).toBe(0);
    expect(match({ weekdays: [4] })).toBe(1000);
    expect(match({ hourFrom: 18, hourTo: 23 })).toBe(1000);
    expect(match({ hourFrom: 21, hourTo: 23 })).toBe(0);
    expect(match({ hourFrom: 22, hourTo: 2 }, { ...ctx, hour: 1 })).toBe(1000);
    expect(match({ zoneIds: ['z2'] })).toBe(0);
    expect(match({ serviceLevels: ['EXPRESS'] })).toBe(0);
    expect(match({ brandIds: ['b1'] })).toBe(1000);
    expect(match({ minLoad: 50 }, { ...ctx, load: 49 })).toBe(0);
    expect(match({ minLoad: 50 }, { ...ctx, load: 50 })).toBe(1000);
  });

  it('stacks, picks the highest or the first, honours exclusive rules and caps', () => {
    const rules = [
      rule({ code: 'FLAT', amountCents: 700, priority: 5 }),
      rule({ code: 'PCT', effect: 'BP', bp: 2000, priority: 10 }), // 20% of 5000 = 1000
    ];
    expect(evaluateSurcharges(rules, ctx, 5000).lines.map((l) => [l.code, l.cents])).toEqual([['PCT', 1000], ['FLAT', 700]]);
    expect(evaluateSurcharges(rules, ctx, 5000, { stacking: 'HIGHEST', capCents: 0, capBp: 0 }).totalCents).toBe(1000);
    expect(evaluateSurcharges(rules, ctx, 5000, { stacking: 'FIRST', capCents: 0, capBp: 0 }).lines[0].code).toBe('PCT');
    expect(evaluateSurcharges([{ ...rules[1], exclusive: true }, rules[0]], ctx, 5000).totalCents).toBe(1000);
    const capped = evaluateSurcharges(rules, ctx, 5000, { stacking: 'STACK', capCents: 1200, capBp: 0 });
    expect(capped).toMatchObject({ totalCents: 1200, cappedCents: 500 });
    expect(capped.lines.map((l) => l.cents)).toEqual([1000, 200]);
    expect(evaluateSurcharges(rules, ctx, 5000, { stacking: 'STACK', capCents: 0, capBp: 1000 }).totalCents).toBe(500);
  });

  it('quote() adds the surcharge and slot fee before VAT and lists them separately', () => {
    const base = quote(card, { tier: 'A', serviceLevel: 'STANDARD', type: 'DELIVERY', weightGrams: 1000, paymentMethod: 'COD', codAmountCents: 100_000 });
    const q = quote(card, {
      tier: 'A', serviceLevel: 'STANDARD', type: 'DELIVERY', weightGrams: 1000, paymentMethod: 'COD', codAmountCents: 100_000,
      surcharge: { rules: [rule({ code: 'PEAK', amountCents: 1000, heroShareBp: 5000 })], context: ctx }, slotFeeCents: 500,
    });
    expect(base.surchargeCents).toBe(0);
    expect(q.surchargeCents).toBe(1000);
    expect(q.slotFeeCents).toBe(500);
    expect(q.extraFeesCents).toBe(base.extraFeesCents + 1500);
    expect(q.subtotalCents).toBe(base.subtotalCents + 1500);
    expect(q.vatCents).toBe(Math.round((q.subtotalCents * 1400) / 10_000));
    expect(q.breakdown.find((l) => l.key === 'surcharge')).toMatchObject({ cents: 1000, details: [{ code: 'PEAK', cents: 1000 }] });
    expect(q.breakdown.find((l) => l.key === 'slot')?.cents).toBe(500);
    expect(surchargeHeroBonus(q.surcharges, 0)).toBe(500);
    expect(surchargeHeroBonus([{ cents: 1000, heroShareBp: null }], 2500)).toBe(250);
  });
});

describe('time slots', () => {
  it('converts and labels windows', () => {
    expect(minutesToHhmm(600)).toBe('10:00');
    expect(hhmmToMinutes('19:30')).toBe(1170);
    expect(hhmmToMinutes('25:00')).toBeNull();
    expect(slotLabel(600, 780)).toBe('10 am – 1 pm');
    expect(slotLabel(1140, 1320, 'ar')).toBe('7 م – 10 م');
  });
  it('measures adherence with a grace period', () => {
    const start = new Date('2026-12-10T08:00:00Z');
    const end = new Date('2026-12-10T11:00:00Z');
    expect(slotAdherence(new Date('2026-12-10T09:00:00Z'), start, end)).toBe('ON_TIME');
    expect(slotAdherence(new Date('2026-12-10T07:50:00Z'), start, end)).toBe('EARLY');
    expect(slotAdherence(new Date('2026-12-10T07:50:00Z'), start, end, 15)).toBe('ON_TIME');
    expect(slotAdherence(new Date('2026-12-10T11:20:00Z'), start, end, 15)).toBe('LATE');
  });
});
