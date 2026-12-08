import { detectZone, haversineKm, type ZoneCandidate } from '@goturtle/shared';
import {
  AREA_BY_KEY, CLUSTER_BY_KEY, CLUSTERS, NETWORK_ZONE_TO_AREA, classifyText, governorateArea, governorateOf, nearestArea, normAr, unknownArea,
  type AreaDef, type ClusterKey,
} from './areas';
import { dayOf, isCompanyCourier, type ParsedOrder } from './columns';
import type { AreaSummary, ClusterSummary, FlowKey, FlowNode, MarketSummary, MeasureKey, Metrics, Recommendation, ScoreRow } from './market.types';

/**
 * The market analysis: a TypeScript port of the coordinator's build.py (`agg`,
 * campaign days, normal-day rate) and the report's region scoring, run on the
 * parsed orders. Pure and deterministic (seeded sensitivity), so it is unit-testable.
 */

export interface AnalysisNetwork {
  zones: Array<ZoneCandidate & { cityCode: string | null; hubCode: string | null }>;
  hubs: Array<{ code: string; name: string; nameAr: string | null; lat: number; lng: number }>;
}

export interface AnalysisOptions {
  fileName: string;
  sheet: string;
  overdueSheet: string | null;
  skipped: number;
  columns: string[];
  campaignDayMin: number;
  dropsPerHero: number;
  generatedAt?: Date;
}

export const SCORE_WEIGHTS: Record<MeasureKey, number> = { demand: 0.3, ease: 0.2, campaign: 0.1, failed: 0.1, days: 0.1, basket: 0.1, stuck: 0.1 };
export const SENSITIVITY_RUNS = 5000;
export const SENSITIVITY_SEED = 20261208;
const MEASURES = Object.keys(SCORE_WEIGHTS) as MeasureKey[];
const DAY_MIN = 1440;

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (a: number, b: number) => (b > 0 ? r2((100 * a) / b) : 0);

/** pandas-style quantile (linear interpolation) of an ascending array. */
export function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const median = (values: number[]) => {
  const s = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const m = quantile(s, 0.5);
  return m === null ? null : r2(m);
};

/** Deterministic PRNG (mulberry32). */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ area assignment

const UNSET_AREA = new Set(['غير محدده', 'غير محدد', 'غير معروف', 'unknown', 'not set', 'n/a', 'na', '-', 'none', 'other', 'اخري', 'اخرى']);
export type AreaSource = 'given' | 'dictionary' | 'notes' | 'network' | 'unknown' | 'outside';

export function assignArea(o: Pick<ParsedOrder, 'governorate' | 'area' | 'city' | 'district' | 'address' | 'notes'>, zones: AnalysisNetwork['zones']): { area: AreaDef; source: AreaSource } {
  const gov = governorateOf(o.governorate) ?? (o.governorate ? null : governorateOf(o.city) ?? governorateOf(o.area));
  if (gov && !gov.greaterCairo) return { area: governorateArea(gov), source: 'outside' };
  const given = normAr(o.area);
  if (given && !UNSET_AREA.has(given)) {
    const hit = classifyText(o.area);
    if (hit) return { area: hit, source: 'given' };
  }
  const fromText = classifyText(o.city, o.district, o.address);
  if (fromText) return { area: fromText, source: 'dictionary' };
  const fromNotes = classifyText(o.notes);
  if (fromNotes) return { area: fromNotes, source: 'notes' };
  if (zones.length) {
    const z = detectZone(zones, [given && !UNSET_AREA.has(given) ? o.area : '', o.city, o.district, o.address].join(' '));
    // A bare governorate name ("Giza", "القاهرة") says nothing about the district: do not let it pick a zone.
    if (z && !(z.matched && governorateOf(z.matched))) {
      const key = NETWORK_ZONE_TO_AREA[z.code];
      const zone = zones.find((x) => x.code === z.code);
      const area = (key && AREA_BY_KEY.get(key)) || (zone ? nearestArea(zone.centerLat, zone.centerLng) : null);
      if (area) return { area, source: 'network' };
    }
  }
  return { area: unknownArea(gov), source: 'unknown' };
}

// ------------------------------------------------------------------ reasons

type ReasonKey = MarketSummary['reasons'][number]['key'];
const R_CANCEL = ['ملغي', 'لاغي', 'لغت', 'الغي', 'رفض', 'cancel', 'refus'].map(normAr);
const R_NOANSWER = ['مش بيرد', 'مش بترد', 'لا يرد', 'لايرد', 'لا ترد', 'لاترد', 'مبتردش', 'لا يوجد رد', 'لايوجد رد', 'مغلق', 'رقم غلط', 'الرقم غلط', 'رقم الموبايل غلط', 'رقم الفون غلط', 'غير موجود بالخدمه', 'تهرب', 'بتتهرب', 'no answer', 'wrong number', 'unreachable', 'phone off'].map(normAr);
const R_ADDRESS = ['العنوان', 'منطقه', 'منطقة', 'الزون', 'تحويل', 'address', 'zone', 'area', 'location'].map(normAr);
const R_DAY = ['ميعاد', 'معاد', 'تاجيل', 'تأجيل', 'اجل', 'another day', 'reschedul', 'postpon'].map(normAr);
const R_DUP = ['اوردر تاني', 'اوردر ثاني', 'اورد تاني', 'اوردرين', 'اوردرات', 'مكرر', 'متكرر', 'اتكرر', 'duplicate'].map(normAr);

export function reasonGroup(reason: string | null, attempts: number | null): ReasonKey {
  const s = normAr(reason ?? '');
  if (!s || s.replace(/[.\s،,ا]/g, '') === '') return attempts && attempts > 0 ? 'other' : 'noAttempt';
  if (R_CANCEL.some((k) => s.includes(k))) return 'cancelled';
  if (R_NOANSWER.some((k) => s.includes(k))) return 'noAnswer';
  if (R_ADDRESS.some((k) => s.includes(k))) return 'address';
  if (R_DAY.some((k) => s.includes(k))) return 'anotherDay';
  return 'other';
}
export const isDuplicateReason = (reason: string | null) => !!reason && R_DUP.some((k) => normAr(reason).includes(k));

// ------------------------------------------------------------------ the analysis

interface Row {
  o: ParsedOrder;
  area: AreaDef;
  late: boolean;
  lead: number | null;
  campaign: boolean;
  month: string;
  lateDays: number | null;
}

const monthOf = (day: string) => day.slice(0, 7);
const addMonths = (m: string, k: number) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + k, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const daysInMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
};
const addDays = (d: string, k: number) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);

export function analyzeOrders(orders: ParsedOrder[], network: AnalysisNetwork, opts: AnalysisOptions): MarketSummary {
  if (!orders.length) throw new Error('No orders to analyse');
  const threshold = opts.campaignDayMin;
  let startMin = Infinity;
  let endMin = -Infinity;
  for (const o of orders) {
    if (o.at < startMin) startMin = o.at;
    if (o.at > endMin) endMin = o.at;
  }
  const startDay = dayOf(startMin);
  const endDay = dayOf(endMin);
  const nowMin = Date.parse(`${endDay}T23:59:00Z`) / 60_000;

  // Daily counts → campaign days.
  const daily = new Map<string, number>();
  for (const o of orders) daily.set(o.day, (daily.get(o.day) ?? 0) + 1);
  const campaignDays = new Set([...daily].filter(([, n]) => n >= threshold).map(([d]) => d));

  // Months covered; base month = the latest full calendar month in the file.
  const months: string[] = [];
  for (let m = monthOf(startDay); m <= monthOf(endDay); m = addMonths(m, 1)) months.push(m);
  const full = months.filter((m) => startDay <= `${m}-01` && endDay >= `${m}-${String(daysInMonth(m)).padStart(2, '0')}`);
  const baseMonth = full.length ? full[full.length - 1] : null;
  const prevMonth = baseMonth && months.includes(addMonths(baseMonth, -1)) ? addMonths(baseMonth, -1) : null;
  const totalDays = Math.round((Date.parse(`${endDay}T00:00:00Z`) - Date.parse(`${startDay}T00:00:00Z`)) / 86_400_000) + 1;
  const normalDayDivisor = baseMonth
    ? daysInMonth(baseMonth) - [...campaignDays].filter((d) => monthOf(d) === baseMonth).length
    : Math.max(1, totalDays - campaignDays.size);

  // Per-order derived values.
  const counts: Record<AreaSource, number> = { given: 0, dictionary: 0, notes: 0, network: 0, unknown: 0, outside: 0 };
  const rows: Row[] = orders.map((o) => {
    const { area, source } = assignArea(o, network.zones);
    counts[source]++;
    const late = o.late ?? (o.status === 'OPEN' && (((o.lateDays ?? 0) > 0) || (o.promisedAt !== null && o.promisedAt < nowMin)));
    const lead = o.status === 'DELIVERED' && o.deliveredAt !== null && o.deliveredAt >= o.at ? (o.deliveredAt - o.at) / DAY_MIN : null;
    const lateDays = o.lateDays ?? (late ? (nowMin - (o.promisedAt ?? o.at)) / DAY_MIN : null);
    return { o, area, late, lead, campaign: campaignDays.has(o.day), month: monthOf(o.day), lateDays };
  });

  const agg = (list: Row[]): Metrics => {
    let delivered = 0, cancelled = 0, late = 0, rtw = 0, ofd = 0, cod = 0, withCourier = 0, company = 0;
    let gmv = 0, fees = 0, lateCash = 0, prev = 0, base = 0, l30 = 0, l7 = 0, campaign = 0, baseNormal = 0, baseFees = 0, within2 = 0;
    const leads: number[] = [];
    const perCampaignDay = new Map<string, number>();
    for (const r of list) {
      const o = r.o;
      if (o.status === 'DELIVERED') delivered++;
      if (o.status === 'CANCELLED') cancelled++;
      if (r.late) {
        late++;
        lateCash += o.totalCents;
      }
      if (o.position === 'RTW') rtw++;
      if (o.position === 'OFD') ofd++;
      if (o.payment === 'COD') cod++;
      if (o.courier) {
        withCourier++;
        if (isCompanyCourier(o.courier)) company++;
      }
      gmv += o.totalCents;
      fees += o.feeCents;
      if (r.month === prevMonth) prev++;
      if (r.month === baseMonth) {
        base++;
        baseFees += o.feeCents;
        if (!r.campaign) baseNormal++;
      } else if (!baseMonth && !r.campaign) baseNormal++;
      if (o.at >= nowMin - 30 * DAY_MIN) l30++;
      if (o.at >= nowMin - 7 * DAY_MIN) l7++;
      if (r.campaign) {
        campaign++;
        perCampaignDay.set(o.day, (perCampaignDay.get(o.day) ?? 0) + 1);
      }
      if (r.lead !== null) {
        leads.push(r.lead);
        if (r.lead <= 2) within2++;
      }
    }
    const n = list.length;
    const closed = delivered + cancelled + rtw;
    leads.sort((a, b) => a - b);
    const lm = quantile(leads, 0.5);
    const lp = quantile(leads, 0.75);
    return {
      n, prevMonth: prev, baseMonth: base, last30: l30, last7: l7,
      normalDay: r2(baseNormal / Math.max(1, normalDayDivisor)),
      campaignShare: pct(campaign, n),
      campaignAvg: campaignDays.size ? r1(campaign / campaignDays.size) : 0,
      campaignMax: Math.max(0, ...perCampaignDay.values()),
      delivered, cancelled, deliveredPct: pct(delivered, n), cancelledPct: pct(cancelled, n),
      successPct: closed ? pct(delivered, closed) : null,
      late, backInWarehouse: rtw, outForDelivery: ofd,
      leadMedian: lm === null ? null : r2(lm), leadP75: lp === null ? null : r2(lp),
      within2Pct: delivered ? pct(within2, delivered) : null,
      aovCents: n ? Math.round(gmv / n) : 0, feeCents: n ? Math.round(fees / n) : 0,
      codPct: pct(cod, n), lateCashCents: lateCash, companyCourierPct: pct(company, Math.max(1, withCourier)),
      gmvCents: gmv, feesCents: fees, baseMonthFeesCents: baseFees,
    };
  };

  // Areas & clusters.
  const byArea = new Map<string, { def: AreaDef; rows: Row[] }>();
  const byCluster = new Map<ClusterKey, Row[]>();
  for (const r of rows) {
    const a = byArea.get(r.area.key) ?? byArea.set(r.area.key, { def: r.area, rows: [] }).get(r.area.key)!;
    a.rows.push(r);
    const c = byCluster.get(r.area.cluster) ?? byCluster.set(r.area.cluster, []).get(r.area.cluster)!;
    c.push(r);
  }
  const areas: AreaSummary[] = [...byArea.values()]
    .map(({ def, rows: list }) => ({
      key: def.key, nameAr: def.nameAr, nameEn: def.nameEn, cluster: def.cluster, kind: def.kind, lat: def.lat, lng: def.lng,
      networkZone: def.zone, core: def.core, ...agg(list),
    }))
    .sort((a, b) => b.n - a.n);
  const clusters: ClusterSummary[] = [...byCluster.entries()]
    .map(([key, list]) => ({ key, nameAr: CLUSTER_BY_KEY.get(key)!.nameAr, nameEn: CLUSTER_BY_KEY.get(key)!.nameEn, ...agg(list) }))
    .sort((a, b) => b.n - a.n);
  const totals = agg(rows);

  // Months.
  const monthStats = months.map((m) => {
    const list = rows.filter((r) => r.month === m);
    const first = startDay > `${m}-01` ? startDay : `${m}-01`;
    const lastOfMonth = `${m}-${String(daysInMonth(m)).padStart(2, '0')}`;
    const partial = first !== `${m}-01` || endDay < lastOfMonth;
    // The last day of the file is usually incomplete: leave it out of a partial month's rate.
    let last = endDay < lastOfMonth ? endDay : lastOfMonth;
    if (last === endDay && endDay < lastOfMonth && last > first) last = addDays(last, -1);
    const days: string[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
    const normalDays = days.filter((d) => !campaignDays.has(d));
    const normalSet = new Set(normalDays);
    const normalOrders = list.filter((r) => normalSet.has(r.o.day)).length;
    return {
      month: m, n: list.length,
      delivered: list.filter((r) => r.o.status === 'DELIVERED').length,
      cancelled: list.filter((r) => r.o.status === 'CANCELLED').length,
      open: list.filter((r) => r.o.status === 'OPEN').length,
      pending: list.filter((r) => r.o.status === 'PENDING').length,
      normalDay: normalDays.length ? r1(normalOrders / normalDays.length) : null,
      normalDays: normalDays.length,
      campaignDays: days.filter((d) => campaignDays.has(d)).length,
      partial,
    };
  });

  // Daily series (every day of the period, per cluster).
  const dayCluster = new Map<string, Partial<Record<ClusterKey, number>>>();
  for (const r of rows) {
    const m = dayCluster.get(r.o.day) ?? dayCluster.set(r.o.day, {}).get(r.o.day)!;
    m[r.area.cluster] = (m[r.area.cluster] ?? 0) + 1;
  }
  const days: MarketSummary['days'] = [];
  for (let d = startDay; d <= endDay; d = addDays(d, 1)) days.push({ d, n: daily.get(d) ?? 0, campaign: campaignDays.has(d), c: dayCluster.get(d) ?? {} });
  const busiest = days.reduce<{ d: string; n: number } | null>((b, x) => (!b || x.n > b.n ? { d: x.d, n: x.n } : b), null);
  const campaignOrders = rows.filter((r) => r.campaign).length;

  // Hours / weekdays.
  const hours = new Array(24).fill(0);
  const weekdays = new Array(7).fill(0);
  for (const r of rows) {
    hours[r.o.hour]++;
    weekdays[r.o.weekday]++;
  }
  let peak = { from: 0, to: 4, sharePct: 0 };
  for (let h = 0; h < 24; h++) {
    const s = hours[h] + hours[(h + 1) % 24] + hours[(h + 2) % 24] + hours[(h + 3) % 24];
    const share = pct(s, rows.length);
    if (share > peak.sharePct) peak = { from: h, to: (h + 4) % 24, sharePct: share };
  }

  // Delivery-time buckets.
  const buckets = { d1: 0, d2: 0, d3_5: 0, d6_10: 0, d11: 0 };
  for (const r of rows) {
    if (r.lead === null) continue;
    if (r.lead <= 1) buckets.d1++;
    else if (r.lead <= 2) buckets.d2++;
    else if (r.lead <= 5) buckets.d3_5++;
    else if (r.lead <= 10) buckets.d6_10++;
    else buckets.d11++;
  }

  // Payment methods.
  const pay = new Map<string, { labels: Map<string, number>; n: number; d: number; c: number; o: number }>();
  for (const r of rows) {
    const p = pay.get(r.o.payment) ?? pay.set(r.o.payment, { labels: new Map(), n: 0, d: 0, c: 0, o: 0 }).get(r.o.payment)!;
    p.n++;
    if (r.o.paymentLabel) p.labels.set(r.o.paymentLabel, (p.labels.get(r.o.paymentLabel) ?? 0) + 1);
    if (r.o.status === 'DELIVERED') p.d++;
    else if (r.o.status === 'CANCELLED') p.c++;
    else p.o++;
  }
  const payments = [...pay.entries()]
    .map(([key, p]) => ({
      key, label: [...p.labels.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? key,
      n: p.n, deliveredPct: pct(p.d, p.n), cancelledPct: pct(p.c, p.n), openPct: pct(p.o, p.n),
    }))
    .sort((a, b) => b.n - a.n);

  // Stuck orders: positions, couriers, reasons.
  const lateRows = rows.filter((r) => r.late);
  const positions = (['RTW', 'OFD', 'FAILED', 'UNASSIGNED'] as const)
    .map((key) => {
      const list = lateRows.filter((r) => r.o.position === key);
      return { key, n: list.length, valueCents: list.reduce((s, r) => s + r.o.totalCents, 0), medianDays: median(list.map((r) => r.lateDays ?? NaN)) };
    })
    .filter((p) => p.n > 0)
    .sort((a, b) => b.n - a.n);
  const courierMap = new Map<string, Row[]>();
  for (const r of lateRows) if (r.o.courier) (courierMap.get(r.o.courier) ?? courierMap.set(r.o.courier, []).get(r.o.courier)!).push(r);
  const couriers = [...courierMap.entries()]
    .map(([name, list]) => ({
      name, company: isCompanyCourier(name), n: list.length,
      backInWarehouse: list.filter((r) => r.o.position === 'RTW').length,
      outForDelivery: list.filter((r) => r.o.position === 'OFD').length,
      failed: list.filter((r) => r.o.position === 'FAILED').length,
      ofdValueCents: list.filter((r) => r.o.position === 'OFD').reduce((s, r) => s + r.o.totalCents, 0),
      medianLateDays: median(list.map((r) => r.lateDays ?? NaN)),
    }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 15);
  const hasReasons = !!opts.overdueSheet || orders.some((o) => o.lastReason !== null || o.attempts !== null);
  const reasonCounts = new Map<ReasonKey, number>();
  if (hasReasons) for (const r of lateRows) {
    const k = reasonGroup(r.o.lastReason, r.o.attempts);
    reasonCounts.set(k, (reasonCounts.get(k) ?? 0) + 1);
  }
  const reasons = [...reasonCounts.entries()].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n);
  const duplicateCancellations = rows.filter((r) => isDuplicateReason(r.o.lastReason)).length;

  // Pending confirmation.
  const pendingRows = rows.filter((r) => r.o.status === 'PENDING');
  // Age in calendar days, as a person reading the export would count it.
  const endDayMs = Date.parse(`${endDay}T00:00:00Z`);
  const calendarAge = (r: Row) => Math.round((endDayMs - Date.parse(`${r.o.day}T00:00:00Z`)) / 86_400_000);
  const ages = pendingRows.map(calendarAge);
  const pending = {
    n: pendingRows.length, over3: ages.filter((a) => a > 3).length,
    valueCents: pendingRows.reduce((s, r) => s + r.o.totalCents, 0), medianAgeDays: median(ages),
  };

  // Order flow.
  const node = (key: FlowKey, list: Row[], days: (r: Row) => number | null, stuck = false): FlowNode => ({
    key, n: list.length, valueCents: list.reduce((s, r) => s + r.o.totalCents, 0),
    medianDays: median(list.map((r) => days(r) ?? NaN)), stuck: stuck && list.length > 0,
  });
  const age = (r: Row) => (nowMin - r.o.at) / DAY_MIN;
  const openRows = rows.filter((r) => r.o.status === 'OPEN');
  const lateBy = (p: string | null) => openRows.filter((r) => r.late && r.o.position === p);
  const nodes: FlowNode[] = [
    node('placed', rows, age),
    node('pending', pendingRows, calendarAge, pending.over3 > 0),
    node('confirmed', rows.filter((r) => r.o.status === 'OPEN' || r.o.status === 'DELIVERED'), age),
    node('cancelled', rows.filter((r) => r.o.status === 'CANCELLED'), (r) => (r.o.cancelledAt !== null && r.o.cancelledAt >= r.o.at ? (r.o.cancelledAt - r.o.at) / DAY_MIN : null)),
    node('delivered', rows.filter((r) => r.o.status === 'DELIVERED'), (r) => r.lead),
    node('onTime', openRows.filter((r) => !r.late), age),
    node('backInWarehouse', lateBy('RTW'), (r) => r.lateDays, true),
    node('outForDelivery', lateBy('OFD'), (r) => r.lateDays, true),
    node('failedWithCourier', lateBy('FAILED'), (r) => r.lateDays, true),
    node('neverAssigned', lateBy('UNASSIGNED'), (r) => r.lateDays, true),
    node('lateOther', lateBy(null), (r) => r.lateDays, true),
  ];
  const nOf = (k: FlowKey) => nodes.find((x) => x.key === k)!.n;
  const links: MarketSummary['flow']['links'] = (
    [
      ['placed', 'pending'], ['placed', 'confirmed'], ['placed', 'cancelled'], ['confirmed', 'delivered'], ['confirmed', 'onTime'],
      ['confirmed', 'backInWarehouse'], ['confirmed', 'outForDelivery'], ['confirmed', 'failedWithCourier'], ['confirmed', 'neverAssigned'], ['confirmed', 'lateOther'],
    ] as Array<[FlowKey, FlowKey]>
  ).map(([from, to]) => ({ from, to, n: nOf(to) })).filter((l) => l.n > 0);

  // Classification.
  const gc = rows.length - counts.outside;
  const classification = {
    given: counts.given, dictionary: counts.dictionary, notes: counts.notes, network: counts.network, unknown: counts.unknown, outside: counts.outside,
    unknownSharePct: pct(counts.unknown, gc),
  };
  const channelMap = new Map<string, number>();
  for (const r of rows) if (r.o.channel) channelMap.set(r.o.channel, (channelMap.get(r.o.channel) ?? 0) + 1);

  // Region scorecard.
  const { scoreRows, sensitivity } = scoreRegions(clusters, totals.n);
  const recommendation = recommend(scoreRows, sensitivity.winSharePct, clusters, areas, totals, network, opts.dropsPerHero);

  return {
    version: 1,
    generatedAt: (opts.generatedAt ?? new Date()).toISOString(),
    source: { fileName: opts.fileName, sheet: opts.sheet, overdueSheet: opts.overdueSheet, rows: orders.length, skipped: opts.skipped, columns: opts.columns },
    options: { campaignDayMin: threshold, dropsPerHero: opts.dropsPerHero },
    period: { start: startDay, end: endDay, days: totalDays, baseMonth, prevMonth },
    totals, clusters, areas,
    months: monthStats,
    days,
    campaign: { threshold, days: campaignDays.size, orders: campaignOrders, sharePct: pct(campaignOrders, rows.length), busiest },
    hours, weekdays, peakWindow: peak,
    leadBuckets: (Object.keys(buckets) as Array<keyof typeof buckets>).map((key) => ({ key, n: buckets[key] })),
    payments,
    reasons,
    reasonsSource: hasReasons ? 'overdueSheet' : 'none',
    positions, couriers, pending, duplicateCancellations,
    classification,
    channels: [...channelMap.entries()].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n).slice(0, 10),
    discountSharePct: pct(rows.filter((r) => r.o.discountCents > 0).length, rows.length),
    flow: { nodes, links },
    scorecard: { weights: SCORE_WEIGHTS, rows: scoreRows, sensitivity },
    recommendation,
  };
}

// ------------------------------------------------------------------ scoring

/** Candidate first regions: named clusters (not "other governorates" / "unknown") with at least 2% of the orders. */
export function scoreRegions(clusters: ClusterSummary[], total: number) {
  const candidates = clusters.filter((c) => c.key !== 'unknown' && c.key !== 'other-governorates' && c.n >= Math.max(1, total * 0.02));
  const raw = (c: ClusterSummary): Record<MeasureKey, number> => ({
    demand: c.normalDay,
    ease: CLUSTER_BY_KEY.get(c.key)?.ease ?? 1,
    campaign: c.campaignAvg,
    failed: c.successPct === null ? 0 : 100 - c.successPct,
    days: c.leadMedian ?? 0,
    basket: c.aovCents / 100,
    stuck: c.late,
  });
  const raws = candidates.map(raw);
  const scaled = MEASURES.map((m) => {
    const vals = raws.map((r) => r[m]);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    return vals.map((v) => (hi > lo ? (100 * (v - lo)) / (hi - lo) : 50));
  });
  const scoreWith = (w: Record<MeasureKey, number> | number[], i: number) =>
    MEASURES.reduce((s, m, k) => s + (Array.isArray(w) ? w[k] : w[m]) * scaled[k][i], 0);
  const scoreRows: ScoreRow[] = candidates
    .map((c, i) => ({
      cluster: c.key,
      score: Math.round(scoreWith(SCORE_WEIGHTS, i)),
      parts: Object.fromEntries(MEASURES.map((m, k) => [m, Math.round(scaled[k][i])])) as Record<MeasureKey, number>,
      raw: raws[i],
    }))
    .sort((a, b) => b.score - a.score);

  // Sensitivity: 5,000 runs with uniform random weights (normalisation does not change the winner), seeded.
  const rand = mulberry32(SENSITIVITY_SEED);
  const wins = new Map<ClusterKey, number>();
  if (candidates.length) {
    for (let run = 0; run < SENSITIVITY_RUNS; run++) {
      const w = MEASURES.map(() => rand());
      let best = 0;
      let bestScore = -Infinity;
      for (let i = 0; i < candidates.length; i++) {
        const s = scoreWith(w, i);
        if (s > bestScore) {
          bestScore = s;
          best = i;
        }
      }
      wins.set(candidates[best].key, (wins.get(candidates[best].key) ?? 0) + 1);
    }
  }
  const equal = MEASURES.map(() => 1 / MEASURES.length);
  let eqWinner: ClusterKey | null = null;
  let eqBest = -Infinity;
  candidates.forEach((c, i) => {
    const s = scoreWith(equal, i);
    if (s > eqBest) {
      eqBest = s;
      eqWinner = c.key;
    }
  });
  const winSharePct = Object.fromEntries([...wins].map(([k, n]) => [k, r1((100 * n) / SENSITIVITY_RUNS)])) as Partial<Record<ClusterKey, number>>;
  return { scoreRows, sensitivity: { runs: SENSITIVITY_RUNS, seed: SENSITIVITY_SEED, winSharePct, equalWeightsWinner: eqWinner as ClusterKey | null } };
}

const TARGETS = {
  success: [65, 80], within2: [60, 85], leadMedian: [1.5, 1.0], overdue: [0, 0], cancelled: [13, 10], prepaid: [12, 20], remittance: [24, 24],
} as const;

function recommend(
  rows: ScoreRow[], winShare: Partial<Record<ClusterKey, number>>, clusters: ClusterSummary[], areas: AreaSummary[], totals: Metrics,
  network: AnalysisNetwork, dropsPerHero: number,
): Recommendation | null {
  const top = rows[0];
  if (!top) return null;
  const c = clusters.find((x) => x.key === top.cluster)!;
  const regionAreas = areas.filter((a) => a.cluster === top.cluster && a.kind !== 'unknown');
  const coreAreas = regionAreas.filter((a) => a.core);
  const anchor = (coreAreas[0] ?? regionAreas[0])!;
  const zoneOfAnchor = network.zones.find((z) => z.code === anchor.networkZone);
  let nearestHub: Recommendation['proposedHub']['nearestHub'] = null;
  for (const h of network.hubs) {
    const km = haversineKm({ lat: anchor.lat, lng: anchor.lng }, { lat: h.lat, lng: h.lng });
    if (!nearestHub || km < nearestHub.km) nearestHub = { code: h.code, name: h.name, nameAr: h.nameAr, km: r1(km) };
  }
  const code = `HUB-${(zoneOfAnchor?.cityCode ?? anchor.key.split('-')[0]).toUpperCase().slice(0, 12)}`;
  const fullTimeHeroes = Math.max(2, Math.ceil(c.normalDay / dropsPerHero));
  const freelancers = Math.max(0, Math.ceil(c.campaignMax / dropsPerHero) - fullTimeHeroes);
  const better = (today: number | null, target: number, higher: boolean) => (today === null ? target : higher ? Math.max(today, target) : Math.min(today, target));
  const prepaidToday = r1(100 - c.codPct);
  const targets: Recommendation['targets'] = [
    { key: 'success', today: c.successPct, day30: better(c.successPct, TARGETS.success[0], true), day90: better(c.successPct, TARGETS.success[1], true) },
    { key: 'within2', today: c.within2Pct, day30: better(c.within2Pct, TARGETS.within2[0], true), day90: better(c.within2Pct, TARGETS.within2[1], true) },
    { key: 'leadMedian', today: c.leadMedian, day30: better(c.leadMedian, TARGETS.leadMedian[0], false), day90: better(c.leadMedian, TARGETS.leadMedian[1], false) },
    { key: 'overdue', today: c.late, day30: 0, day90: 0 },
    { key: 'cancelled', today: c.cancelledPct, day30: better(c.cancelledPct, TARGETS.cancelled[0], false), day90: better(c.cancelledPct, TARGETS.cancelled[1], false) },
    { key: 'prepaid', today: prepaidToday, day30: better(prepaidToday, TARGETS.prepaid[0], true), day90: better(prepaidToday, TARGETS.prepaid[1], true) },
    { key: 'remittance', today: null, day30: 24, day90: 24 },
  ];

  // After region 1: the next two candidates in score order (another city waits), the one next to an
  // existing hub first (same corridor, quick to add), then the bigger / slower one.
  const others = rows.slice(1);
  const next: Recommendation['next'] = [];
  const picked = others.filter((r) => r.cluster !== 'alexandria').slice(0, 2).sort((a, b) => Number(b.raw.ease >= 4.5) - Number(a.raw.ease >= 4.5));
  const slowestPicked = Math.max(...picked.map((r) => r.raw.days));
  picked.forEach((r, i) => {
    const oc = clusters.find((x) => x.key === r.cluster)!;
    const reason = r.raw.ease >= 4.5 ? 'nearHub' : r.raw.days === slowestPicked && r.raw.days >= 5 ? 'slowest' : 'bigDemand';
    next.push({ cluster: r.cluster, stage: i === 0 ? 'phase2' : 'phase3', reason, params: { days: oc.leadMedian ?? 0, normalDay: oc.normalDay } });
  });
  const alex = others.find((r) => r.cluster === 'alexandria');
  if (alex) next.push({ cluster: 'alexandria', stage: 'later', reason: 'otherCity', params: { n: clusters.find((x) => x.key === 'alexandria')!.n } });
  const otherGov = clusters.find((x) => x.key === 'other-governorates');
  if (otherGov) {
    const govAreas = areas.filter((a) => a.cluster === 'other-governorates');
    next.push({
      cluster: 'other-governorates', stage: 'partners', reason: 'partners',
      params: { govs: govAreas.length, feeMin: Math.round(Math.min(...govAreas.map((a) => a.feeCents)) / 100), feeMax: Math.round(Math.max(...govAreas.map((a) => a.feeCents)) / 100), days: otherGov.leadMedian ?? 0 },
    });
  }

  return {
    cluster: top.cluster,
    winSharePct: winShare[top.cluster] ?? 0,
    areas: regionAreas.map((a) => ({ key: a.key, phase: a.core ? '1a' : '1b' })),
    anchorArea: anchor.key,
    networkZones: [...new Set(regionAreas.map((a) => a.networkZone).filter((z): z is string => !!z))],
    proposedHub: {
      code, nameEn: `${anchor.nameEn} micro-hub`, nameAr: `مخزن ${anchor.nameAr}`, lat: anchor.lat, lng: anchor.lng,
      nearestHub,
    },
    sizing: {
      orders: c.n, sharePct: pct(c.n, totals.n), normalDay: c.normalDay, campaignAvg: c.campaignAvg, campaignMax: c.campaignMax,
      dropsPerHero, fullTimeHeroes, freelancers, baseMonthFeesCents: c.baseMonthFeesCents,
    },
    targets,
    feesByArea: regionAreas.map((a) => ({ key: a.key, feeCents: a.feeCents })),
    next,
  };
}

export { CLUSTERS };
