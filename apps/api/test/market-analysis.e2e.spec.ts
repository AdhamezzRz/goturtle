import { readXlsx } from '../src/modules/market/xlsx';
import { readOrders } from '../src/modules/market/columns';
import { analyzeOrders, quantile, scoreRegions, type AnalysisNetwork } from '../src/modules/market/analysis';
import { syntheticOrders } from '../src/modules/market/synthetic';
import { generateTasks } from '../src/modules/market/tasks';
import type { ClusterSummary } from '../src/modules/market/market.types';
import { HUBS, ZONES } from '../src/db/cairo';
import { buildXlsx, handOrders } from './market-factories';

const network: AnalysisNetwork = {
  zones: ZONES.map((z) => ({ id: z.code, code: z.code, nameEn: z.nameEn, nameAr: z.nameAr, keywords: z.keywords, centerLat: z.lat, centerLng: z.lng, cityCode: z.city, hubCode: z.hub })),
  hubs: HUBS.map((h) => ({ code: h.code, name: h.name, nameAr: h.nameAr, lat: h.lat, lng: h.lng })),
};
const opts = { fileName: 'hand.xlsx', sheet: 'Orders', overdueSheet: 'Overdue', skipped: 0, columns: [], campaignDayMin: 200, dropsPerHero: 25, generatedAt: new Date('2026-11-06T00:00:00Z') };

function handSummary(campaignDayMin = 200) {
  const sheets = readXlsx(buildXlsx([
    { name: 'Orders', rows: handOrders() },
    { name: 'Overdue', rows: [['رقم الطلب', 'محاولات فاشلة', 'آخر سبب'], ['#5', 1, 'العميل مش بيرد على التليفون'], ['#6', 0, null]] },
  ]));
  const r = readOrders(sheets, 1000);
  return analyzeOrders(r.orders, network, { ...opts, campaignDayMin });
}

/** Metric correctness on ten hand-checked orders (see market-factories.handOrders), scoring and task generation. */
describe('Market — metrics on a hand-checked order set', () => {
  const s = handSummary();

  it('totals follow build.py agg', () => {
    expect(s.totals).toMatchObject({
      n: 10, delivered: 4, cancelled: 2, late: 2, backInWarehouse: 1, outForDelivery: 1,
      deliveredPct: 40, cancelledPct: 20, successPct: 57.14, leadMedian: 2.5, leadP75: 3.75, within2Pct: 50,
      gmvCents: 930_000, aovCents: 93_000, feesCents: 73_500, feeCents: 7_350, lateCashCents: 210_000, codPct: 80, companyCourierPct: 50,
      normalDay: 2.5, campaignShare: 0,
    });
    expect(s.period).toMatchObject({ start: '2026-11-02', end: '2026-11-05', days: 4, baseMonth: null });
  });

  it('clusters, areas and classification counts', () => {
    const c = Object.fromEntries(s.clusters.map((x) => [x.key, x.n]));
    expect(c).toEqual({ 'east-new-cairo': 3, 'nasr-heliopolis': 3, west: 1, alexandria: 1, 'other-governorates': 1, unknown: 1 });
    const fifth = s.areas.find((a) => a.key === 'fifth-settlement')!;
    expect(fifth).toMatchObject({ n: 1, delivered: 1, successPct: 100, leadMedian: 1, networkZone: 'NCAI-TAGAMOA', nameEn: 'Fifth Settlement' });
    expect(s.classification).toEqual({ given: 2, dictionary: 5, notes: 0, network: 0, unknown: 1, outside: 2, unknownSharePct: 12.5 });
  });

  it('stuck orders, pending, payments, reasons, buckets and flow', () => {
    expect(s.positions).toEqual([
      { key: 'RTW', n: 1, valueCents: 90_000, medianDays: 5 },
      { key: 'OFD', n: 1, valueCents: 120_000, medianDays: 10 },
    ].sort((a, b) => b.n - a.n || 0));
    expect(s.pending).toEqual({ n: 1, over3: 0, valueCents: 30_000, medianAgeDays: 1 });
    expect(s.payments.find((p) => p.key === 'COD')).toMatchObject({ n: 8, deliveredPct: 25, cancelledPct: 25 });
    expect(s.payments.find((p) => p.key === 'CARD')).toMatchObject({ n: 1, deliveredPct: 100 });
    expect(Object.fromEntries(s.reasons.map((r) => [r.key, r.n]))).toEqual({ noAnswer: 1, noAttempt: 1 });
    expect(Object.fromEntries(s.leadBuckets.map((b) => [b.key, b.n]))).toEqual({ d1: 1, d2: 1, d3_5: 1, d6_10: 1, d11: 0 });
    const flow = Object.fromEntries(s.flow.nodes.map((n) => [n.key, n.n]));
    expect(flow).toMatchObject({ placed: 10, pending: 1, confirmed: 7, cancelled: 2, delivered: 4, onTime: 1, backInWarehouse: 1, outForDelivery: 1, failedWithCourier: 0 });
    expect(s.flow.nodes.find((n) => n.key === 'outForDelivery')).toMatchObject({ stuck: true, valueCents: 120_000, medianDays: 10 });
    expect(s.couriers[0]).toMatchObject({ company: true, n: 1, outForDelivery: 1, ofdValueCents: 120_000 });
    expect(s.hours.reduce((a, b) => a + b, 0)).toBe(10);
    expect(s.hours[10]).toBe(3);
  });

  it('campaign days are the days at or above the threshold', () => {
    const c = handSummary(3);
    expect(c.campaign).toMatchObject({ threshold: 3, days: 2, orders: 6, sharePct: 60, busiest: { d: '2026-11-04', n: 3 } });
    expect(c.days.filter((d) => d.campaign).map((d) => d.d)).toEqual(['2026-11-04', '2026-11-05']);
    expect(c.totals.normalDay).toBe(2); // 4 orders on the 2 normal days
    expect(c.totals.campaignAvg).toBe(3);
  });

  it('stores aggregates only: no addresses, notes or order numbers in the summary', () => {
    const json = JSON.stringify(s);
    for (const secret of ['عمارة 5', 'Korba street', 'Madinaty B2', 'شقة 3', '#10', 'سموحة', 'مجموعة']) expect(json).not.toContain(secret);
  });

  it('quantile matches pandas (linear)', () => {
    expect(quantile([1, 2, 3, 6], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 6], 0.75)).toBe(3.75);
    expect(quantile([], 0.5)).toBeNull();
  });
});

describe('Market — region scoring', () => {
  // The seven candidate regions of the reference report (13,882-order export).
  const ref = [
    ['east-new-cairo', 2948, 15.88, 109.7, 52.4, 4.13, 144508, 1046],
    ['west', 1632, 9.76, 61.9, 53.72, 6.94, 150010, 536],
    ['nasr-heliopolis', 1785, 8.59, 66.4, 58.46, 3.97, 136478, 394],
    ['inner-giza', 963, 4.47, 36.8, 52.39, 7.3, 142995, 330],
    ['central-cairo', 350, 2.12, 13.1, 52.34, 4.76, 144511, 99],
    ['alexandria', 982, 5.41, 34.8, 61.53, 6.56, 149647, 211],
    ['south-cairo', 930, 4.18, 35.2, 57.31, 3.86, 136706, 271],
  ].map(([key, n, normalDay, campaignAvg, successPct, leadMedian, aovCents, late]) => ({ key, n, normalDay, campaignAvg, successPct, leadMedian, aovCents, late }) as unknown as ClusterSummary);

  it('reproduces the report scores (weights 30/20/10/10/10/10/10, min–max 0..100)', () => {
    const { scoreRows } = scoreRegions(ref, 13882);
    expect(scoreRows.map((r) => [r.cluster, r.score])).toEqual([
      ['east-new-cairo', 78], ['west', 62], ['nasr-heliopolis', 46], ['inner-giza', 46], ['central-cairo', 33], ['alexandria', 28], ['south-cairo', 28],
    ]);
    expect(scoreRows[0].parts).toMatchObject({ demand: 100, campaign: 100, stuck: 100 });
  });

  it('sensitivity: 5,000 seeded random-weight runs, deterministic, East wins about three in four and every equal-weight run', () => {
    const a = scoreRegions(ref, 13882).sensitivity;
    const b = scoreRegions(ref, 13882).sensitivity;
    expect(a).toEqual(b);
    expect(a.runs).toBe(5000);
    expect(a.winSharePct['east-new-cairo']).toBeGreaterThan(72);
    expect(a.winSharePct['east-new-cairo']).toBeLessThan(80);
    expect(Object.values(a.winSharePct).reduce((x, y) => x + (y ?? 0), 0)).toBeCloseTo(100, 0);
    expect(a.equalWeightsWinner).toBe('east-new-cairo');
  });
});

describe('Market — recommendation, sizing and the launch workflow', () => {
  const orders = syntheticOrders(7, '2026-12-08');
  const s = analyzeOrders(orders, network, { ...opts, overdueSheet: null });

  it('the synthetic book is deterministic and recommends East New Cairo with phases and sizing', () => {
    expect(syntheticOrders(7, '2026-12-08')).toEqual(orders);
    const rec = s.recommendation!;
    expect(rec.cluster).toBe('east-new-cairo');
    expect(rec.anchorArea).toBe('fifth-settlement');
    expect(rec.areas.filter((a) => a.phase === '1a').map((a) => a.key).sort()).toEqual(['fifth-settlement', 'madinaty', 'rehab']);
    expect(rec.areas.filter((a) => a.phase === '1b').map((a) => a.key).sort()).toEqual(['badr', 'obour', 'shorouk']);
    expect(rec.networkZones).toEqual(expect.arrayContaining(['NCAI-TAGAMOA', 'NCAI-REHAB', 'NCAI-SHOROUK', 'CAI-SALAM']));
    expect(rec.proposedHub).toMatchObject({ code: 'HUB-NCAI', nearestHub: { code: 'HUB-NSR' } });
    const sz = rec.sizing;
    expect(sz.fullTimeHeroes).toBe(Math.max(2, Math.ceil(sz.normalDay / 25)));
    expect(sz.freelancers).toBe(Math.max(0, Math.ceil(sz.campaignMax / 25) - sz.fullTimeHeroes));
    expect(rec.targets.find((t) => t.key === 'success')).toMatchObject({ day30: 65, day90: 80 });
    expect(rec.next.map((n) => n.stage)).toEqual(expect.arrayContaining(['phase2', 'phase3', 'partners']));
  });

  it('fewer drops per hero → more heroes', () => {
    const tight = analyzeOrders(orders, network, { ...opts, overdueSheet: null, dropsPerHero: 10 }).recommendation!.sizing;
    expect(tight.fullTimeHeroes + tight.freelancers).toBeGreaterThan(s.recommendation!.sizing.fullTimeHeroes + s.recommendation!.sizing.freelancers);
  });

  it('generates rescue / setup / plan tasks with the right counts', () => {
    const tasks = generateTasks(s);
    const phases = new Set(tasks.map((t) => t.phase));
    expect([...phases].sort()).toEqual(['RESCUE', 'SETUP', 'WEEKS_1_2', 'WEEKS_3_6', 'WEEKS_7_12']);
    const rtw = s.positions.find((p) => p.key === 'RTW')!;
    expect(tasks.find((t) => t.templateKey === 'rescueRtw')).toMatchObject({ phase: 'RESCUE', templateParams: { n: rtw.n }, title: `Close ${rtw.n} returns sitting in the warehouse` });
    expect(tasks.find((t) => t.templateKey === 'hire')!.templateParams).toMatchObject({ fullTime: s.recommendation!.sizing.fullTimeHeroes, freelancers: s.recommendation!.sizing.freelancers });
    expect(tasks.find((t) => t.templateKey === 'setupNetwork')!.title).toContain('HUB-NCAI');
    expect(tasks.every((t) => t.title.length <= 200 && t.dueInDays > 0)).toBe(true);
  });
});
