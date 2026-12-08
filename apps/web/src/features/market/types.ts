/**
 * Market studies — mirrors apps/api/src/modules/market/market.types.ts (the
 * stored summary holds aggregates only). Money in piasters, percentages 0..100.
 */

export type ClusterKey =
  | 'east-new-cairo' | 'west' | 'nasr-heliopolis' | 'inner-giza' | 'central-cairo' | 'south-cairo' | 'qalyubia'
  | 'alexandria' | 'other-governorates' | 'unknown';

export interface Metrics {
  n: number;
  prevMonth: number;
  baseMonth: number;
  last30: number;
  last7: number;
  normalDay: number;
  campaignShare: number;
  campaignAvg: number;
  campaignMax: number;
  delivered: number;
  cancelled: number;
  deliveredPct: number;
  cancelledPct: number;
  successPct: number | null;
  late: number;
  backInWarehouse: number;
  outForDelivery: number;
  leadMedian: number | null;
  leadP75: number | null;
  within2Pct: number | null;
  aovCents: number;
  feeCents: number;
  codPct: number;
  lateCashCents: number;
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
export const MEASURES: MeasureKey[] = ['demand', 'ease', 'campaign', 'failed', 'days', 'basket', 'stuck'];

export interface ScoreRow {
  cluster: ClusterKey;
  score: number;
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

export type PositionKey = 'RTW' | 'OFD' | 'FAILED' | 'UNASSIGNED';
export type ReasonKey = 'cancelled' | 'noAttempt' | 'noAnswer' | 'address' | 'anotherDay' | 'other';
export type LeadBucketKey = 'd1' | 'd2' | 'd3_5' | 'd6_10' | 'd11';
export type TargetKey = 'success' | 'within2' | 'leadMedian' | 'overdue' | 'cancelled' | 'prepaid' | 'remittance';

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
  targets: Array<{ key: TargetKey; today: number | null; day30: number; day90: number }>;
  feesByArea: Array<{ key: string; feeCents: number }>;
  next: Array<{ cluster: ClusterKey; stage: 'phase2' | 'phase3' | 'later' | 'partners'; reason: 'nearHub' | 'slowest' | 'bigDemand' | 'otherCity' | 'partners'; params: Record<string, number> }>;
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
  leadBuckets: Array<{ key: LeadBucketKey; n: number }>;
  payments: Array<{ key: string; label: string; n: number; deliveredPct: number; cancelledPct: number; openPct: number }>;
  reasons: Array<{ key: ReasonKey; n: number }>;
  reasonsSource: 'overdueSheet' | 'none';
  positions: Array<{ key: PositionKey; n: number; valueCents: number; medianDays: number | null }>;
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

export const TASK_PHASES = ['RESCUE', 'SETUP', 'WEEKS_1_2', 'WEEKS_3_6', 'WEEKS_7_12'] as const;
export type TaskPhase = (typeof TASK_PHASES)[number];
export const TASK_STATUSES = ['TODO', 'DOING', 'DONE'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface LaunchTask {
  id: string;
  studyId: string;
  phase: TaskPhase;
  title: string;
  detail: string | null;
  templateKey: string | null;
  templateParams: Record<string, string | number> | null;
  ownerRole: string | null;
  dueDate: string | null;
  status: TaskStatus;
  sort: number;
  updatedById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudyListRow {
  id: string;
  name: string;
  sourceFileName: string;
  periodStart: string;
  periodEnd: string;
  orderCount: number;
  status: string;
  createdAt: string;
  createdById: string | null;
  createdByName: string | null;
  tasks: { total: number; done: number };
}

export interface Study extends Omit<StudyListRow, 'tasks'> {
  summary: MarketSummary;
  updatedAt: string;
  tasks: LaunchTask[];
}
