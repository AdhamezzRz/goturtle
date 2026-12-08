import type { ClusterKey } from './areas';

/**
 * Stored market study summary (market_studies.summary). Aggregates only.
 * Money in piasters (…Cents). Percentages 0..100. Days as decimals.
 * The web portal mirrors these types in apps/web/src/features/market/types.ts.
 */

/** `agg` from build.py, per area / cluster / whole file. */
export interface Metrics {
  n: number;
  /** Orders in the month before the base month / in the base month (the last full month). */
  prevMonth: number;
  baseMonth: number;
  last30: number;
  last7: number;
  /** Orders a normal (non-campaign) day in the base month. */
  normalDay: number;
  /** Share of orders that came on campaign days. */
  campaignShare: number;
  /** Average / maximum orders on a campaign day. */
  campaignAvg: number;
  campaignMax: number;
  delivered: number;
  cancelled: number;
  deliveredPct: number;
  cancelledPct: number;
  /** Delivered ÷ (delivered + cancelled + back in warehouse); null when nothing finished. */
  successPct: number | null;
  /** Overdue (stuck) orders now. */
  late: number;
  backInWarehouse: number;
  outForDelivery: number;
  leadMedian: number | null;
  leadP75: number | null;
  /** Delivered within two days, % of delivered. */
  within2Pct: number | null;
  aovCents: number;
  feeCents: number;
  codPct: number;
  lateCashCents: number;
  /** Share of orders with a courier that sit with a delivery company. */
  companyCourierPct: number;
  gmvCents: number;
  feesCents: number;
  baseMonthFeesCents: number;
}

export interface AreaSummary extends Metrics {
  key: string;
  nameAr: string;
  nameEn: string;
  cluster: ClusterKey;
  kind: 'area' | 'governorate' | 'unknown';
  lat: number;
  lng: number;
  networkZone: string | null;
  core: boolean;
}

export interface ClusterSummary extends Metrics {
  key: ClusterKey;
  nameAr: string;
  nameEn: string;
}

export type MeasureKey = 'demand' | 'ease' | 'campaign' | 'failed' | 'days' | 'basket' | 'stuck';

export interface ScoreRow {
  cluster: ClusterKey;
  score: number;
  /** 0..100 per measure (min–max across candidates). */
  parts: Record<MeasureKey, number>;
  raw: Record<MeasureKey, number>;
}

export type FlowKey =
  | 'placed' | 'pending' | 'confirmed' | 'cancelled' | 'delivered' | 'onTime' | 'backInWarehouse' | 'outForDelivery' | 'failedWithCourier'
  | 'neverAssigned' | 'lateOther';

export interface FlowNode {
  key: FlowKey;
  n: number;
  valueCents: number;
  medianDays: number | null;
  stuck: boolean;
}

export interface MarketSummary {
  version: 1;
  generatedAt: string;
  source: { fileName: string; sheet: string; overdueSheet: string | null; rows: number; skipped: number; columns: string[] };
  options: { campaignDayMin: number; dropsPerHero: number };
  period: { start: string; end: string; days: number; baseMonth: string | null; prevMonth: string | null };
  totals: Metrics;
  clusters: ClusterSummary[];
  areas: AreaSummary[];
  months: Array<{ month: string; n: number; delivered: number; cancelled: number; open: number; pending: number; normalDay: number | null; normalDays: number; campaignDays: number; partial: boolean }>;
  days: Array<{ d: string; n: number; campaign: boolean; c: Partial<Record<ClusterKey, number>> }>;
  campaign: { threshold: number; days: number; orders: number; sharePct: number; busiest: { d: string; n: number } | null };
  hours: number[];
  weekdays: number[];
  peakWindow: { from: number; to: number; sharePct: number };
  leadBuckets: Array<{ key: 'd1' | 'd2' | 'd3_5' | 'd6_10' | 'd11'; n: number }>;
  payments: Array<{ key: string; label: string; n: number; deliveredPct: number; cancelledPct: number; openPct: number }>;
  reasons: Array<{ key: 'cancelled' | 'noAttempt' | 'noAnswer' | 'address' | 'anotherDay' | 'other'; n: number }>;
  reasonsSource: 'overdueSheet' | 'none';
  positions: Array<{ key: 'RTW' | 'OFD' | 'FAILED' | 'UNASSIGNED'; n: number; valueCents: number; medianDays: number | null }>;
  couriers: Array<{ name: string; company: boolean; n: number; backInWarehouse: number; outForDelivery: number; failed: number; ofdValueCents: number; medianLateDays: number | null }>;
  pending: { n: number; over3: number; valueCents: number; medianAgeDays: number | null };
  duplicateCancellations: number;
  classification: { given: number; dictionary: number; notes: number; network: number; unknown: number; outside: number; unknownSharePct: number };
  channels: Array<{ label: string; n: number }>;
  discountSharePct: number;
  flow: { nodes: FlowNode[]; links: Array<{ from: FlowKey; to: FlowKey; n: number }> };
  scorecard: {
    weights: Record<MeasureKey, number>;
    rows: ScoreRow[];
    sensitivity: { runs: number; seed: number; winSharePct: Partial<Record<ClusterKey, number>>; equalWeightsWinner: ClusterKey | null };
  };
  recommendation: Recommendation | null;
}

export interface Recommendation {
  cluster: ClusterKey;
  winSharePct: number;
  areas: Array<{ key: string; phase: '1a' | '1b' }>;
  anchorArea: string;
  networkZones: string[];
  proposedHub: { code: string; nameEn: string; nameAr: string; lat: number; lng: number; nearestHub: { code: string; name: string; nameAr: string | null; km: number } | null };
  sizing: {
    orders: number;
    sharePct: number;
    normalDay: number;
    campaignAvg: number;
    campaignMax: number;
    dropsPerHero: number;
    fullTimeHeroes: number;
    freelancers: number;
    baseMonthFeesCents: number;
  };
  targets: Array<{ key: 'success' | 'within2' | 'leadMedian' | 'overdue' | 'cancelled' | 'prepaid' | 'remittance'; today: number | null; day30: number; day90: number }>;
  feesByArea: Array<{ key: string; feeCents: number }>;
  next: Array<{ cluster: ClusterKey; stage: 'phase2' | 'phase3' | 'later' | 'partners'; reason: 'nearHub' | 'slowest' | 'bigDemand' | 'otherCity' | 'partners'; params: Record<string, number> }>;
}
