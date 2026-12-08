import type { CashoutStatus, EtaDocumentStatus, EtaDocumentType, EtaReceiverType, HeroAdvanceStatus, HeroPayoutMethodType, SlotAdherence, SurchargeEffect, SurchargeStacking } from '@goturtle/shared';

export type HeroLite = { id: string; code: string; name: string; phone?: string | null };
export type ZoneRef = { id: string; code: string; nameEn: string; nameAr: string };

// ---------------------------------------------------------------- hero cash-outs and advances

export interface PayoutMethod {
  id: string;
  type: HeroPayoutMethodType;
  label: string | null;
  destination: string;
  accountName: string | null;
  bankName: string | null;
  isDefault: boolean;
  createdAt: string;
}

export interface CashoutRules { enabled: boolean; mode: 'INSTANT' | 'BATCH'; minCents: number; feeFlatCents: number; feeBp: number; holdHours: number }

export interface HeroBalance {
  payableCents: number;
  heldCents: number;
  cashOwedCents: number;
  reservedCents: number;
  availableCents: number;
  inTransitCents: number;
  openCashouts: number;
  requestedTodayCents: number;
  dailyLimitCents: number;
  dailyLeftCents: number;
  maxCashoutCents: number;
  rules: CashoutRules;
  methods: PayoutMethod[];
}

export interface Cashout {
  id: string;
  code: string;
  courierId: string;
  methodId: string | null;
  methodType: HeroPayoutMethodType;
  destination: string;
  accountName: string | null;
  bankName: string | null;
  amountCents: number;
  feeCents: number;
  netCents: number;
  status: CashoutStatus;
  mode: 'INSTANT' | 'BATCH';
  provider: string;
  providerReference: string | null;
  paymentReference: string | null;
  batchId: string | null;
  batchCode: string | null;
  failureReason: string | null;
  approvedAt: string | null;
  paidAt: string | null;
  closedAt: string | null;
  createdAt: string;
  courier?: HeroLite | null;
}

export type StatusTotals = Record<string, { count: number; amountCents: number; netCents?: number; outstandingCents?: number }>;

export interface CashoutBatch {
  id: string;
  code: string;
  methodType: HeroPayoutMethodType | null;
  itemsCount: number;
  totalNetCents: number;
  unpaidCount: number;
  createdAt: string;
}

export interface AdvanceEligibility {
  eligible: boolean;
  reasons: string[];
  limitCents: number;
  computedLimitCents: number;
  minCents: number;
  recentEarningsCents: number;
  lookbackDays: number;
  multiplierPct: number;
  maxCents: number;
  repaymentPct: number;
  tenureDays: number;
  minTenureDays: number;
  deliveries: number;
  minDeliveries: number;
  openAdvanceId: string | null;
}

export interface AdvanceStatementLine { id: string; amountCents: number; source: string; orderId: string | null; note: string | null; trackingNumber: string | null; balanceAfterCents: number; createdAt: string }

export interface HeroAdvance {
  id: string;
  code: string;
  courierId: string;
  status: HeroAdvanceStatus;
  amountCents: number;
  repaidCents: number;
  outstandingCents: number;
  repaymentPct: number;
  limitCents: number;
  reason: string | null;
  methodType: HeroPayoutMethodType | 'CASH' | null;
  destination: string | null;
  paymentReference: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  paidAt: string | null;
  repaidAt: string | null;
  createdAt: string;
  courier?: HeroLite | null;
  statement?: AdvanceStatementLine[];
  eligibility?: AdvanceEligibility | null;
}

export interface HeroAdvancesView { eligibility: AdvanceEligibility; open: HeroAdvance | null; history: HeroAdvance[] }

// ---------------------------------------------------------------- surcharges

export type SurchargeRuleRow = {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  description: string | null;
  isActive: boolean;
  priority: number;
  effect: SurchargeEffect;
  amountCents: number;
  bp: number;
  exclusive: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  weekdays: number[] | null;
  hourFrom: number | null;
  hourTo: number | null;
  zoneIds: string[] | null;
  serviceLevels: string[] | null;
  brandIds: string[] | null;
  minLoad: number | null;
  heroShareBp: number | null;
  createdAt: string;
  updatedAt: string;
};

export interface SurchargePolicyView { enabled: boolean; stacking: SurchargeStacking; capCents: number; capBp: number }

// ---------------------------------------------------------------- time slots

export interface DeliverySlotRow {
  id: string;
  zoneId: string;
  startMinute: number;
  endMinute: number;
  start: string;
  end: string;
  label: string;
  labelAr: string;
  capacity: number;
  priceCents: number;
  weekdays: number[] | null;
  isActive: boolean;
  zone?: ZoneRef;
}

export interface SlotOption {
  slotId: string;
  day: string;
  start: string;
  end: string;
  label: string;
  labelAr: string;
  priceCents: number;
  capacity: number;
  booked: number;
  remaining: number;
  closed?: boolean;
  open: boolean;
  reason: string | null;
}

export interface SlotDayOptions { day: string; weekday: number; slots: SlotOption[] }
export interface SlotAvailability { enabled: boolean; zoneId: string; cutoffMinutes?: number; days: SlotDayOptions[] }

export interface SlotBooking { slotId: string; day: string; start: string; end: string; label: string; labelAr: string; changes: number; feeCents?: number; source?: string }

export interface CustomerSlots { enabled: boolean; booking: SlotBooking | null; canChange: boolean; changesLeft: number; days: SlotDayOptions[] }

export interface SlotBoardOrder {
  id: string;
  trackingNumber: string;
  status: string;
  recipientName: string;
  collectCents: number;
  runsheetId: string | null;
  hero: { id: string; name: string | null; code: string | null } | null;
  adherence: SlotAdherence | null;
  deliveredAt: string | null;
  source: string;
  atRisk: boolean;
}

export interface SlotBoardGroup { slotId: string; zone: ZoneRef | null; start: string; end: string; label: string; labelAr: string; startMinute: number; orders: SlotBoardOrder[]; open: number; delivered: number }
export interface SlotBoard { day: string; groups: SlotBoardGroup[]; total: number }

export interface SlotReportRow { zoneId: string; zone: ZoneRef | null; startMinute: number; endMinute: number; label: string; labelAr: string; booked: number; delivered: number; onTime: number; early: number; late: number; feesCents: number; onTimePct: number | null }
export interface SlotReport { from: string; to: string; data: SlotReportRow[]; totals: Omit<SlotReportRow, 'zoneId' | 'zone' | 'startMinute' | 'endMinute' | 'label' | 'labelAr'> }

// ---------------------------------------------------------------- e-invoices

export interface EInvoiceRow {
  id: string;
  internalId: string;
  documentType: EtaDocumentType;
  status: EtaDocumentStatus;
  brandId: string;
  brandName?: string | null;
  settlementId: string | null;
  settlementCode?: string | null;
  netCents: number;
  vatCents: number;
  totalCents: number;
  etaUuid: string | null;
  attempts: number;
  lastError: string | null;
  issuedAt: string;
  submittedAt: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
}

export interface EInvoiceDetail extends EInvoiceRow {
  reason: string | null;
  hashHex: string | null;
  signedBy: string | null;
  adapter: string | null;
  submissionId: string | null;
  longId: string | null;
  etaStatus: string | null;
  validationErrors: Array<{ code?: string; message: string; target?: string | null }> | null;
  validatedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  parentDocumentId: string | null;
  brand: { name: string; code: string } | null;
  settlement: { code: string; status: string } | null;
  related: Array<{ id: string; internalId: string; documentType: EtaDocumentType; status: EtaDocumentStatus; netCents: number; totalCents: number }>;
  publicUrl: string | null;
}

export interface EtaReadiness { enabled: boolean; autoIssue: boolean; signer: string; adapter: string; environment: string; missing: string[]; warnings: string[]; ready: boolean }

export interface TaxProfile {
  brandId: string;
  brandName: string;
  receiverType: EtaReceiverType;
  taxRegistrationNumber: string | null;
  nationalId: string | null;
  legalName: string | null;
  governate: string | null;
  regionCity: string | null;
  street: string | null;
  buildingNumber: string | null;
  postalCode: string | null;
  email: string | null;
  saved: boolean;
  missing: string[];
}

// ---------------------------------------------------------------- payment gateway

export type ReconStatus = 'PENDING' | 'MATCHED' | 'MISMATCH' | 'RESOLVED';

export interface GatewayTx {
  id: string;
  providerTxId: string;
  kind: 'PAYMENT' | 'REFUND' | 'VOID';
  mode: 'test' | 'live';
  orderId: string | null;
  trackingNumber?: string | null;
  amountCents: number;
  currency: string;
  success: boolean;
  pending: boolean;
  outcome: string | null;
  parentTxId: string | null;
  reconStatus: ReconStatus;
  reconNote: string | null;
  reconAt: string | null;
  createdAt: string;
}

export interface GatewayTxDetail extends GatewayTx {
  ledgerReference: string | null;
  order: { id: string; trackingNumber: string; status: string; payment: { status?: string; amountCents?: number; refundedCents?: number } | null } | null;
  children: GatewayTx[];
  refundedCents: number;
  refundableCents: number;
}

export interface GatewayReadiness { mode: 'test' | 'live'; callbackUrl: string; transactions: number; ready: boolean; checks: Array<{ key: string; ok: boolean; detail: string }> }
