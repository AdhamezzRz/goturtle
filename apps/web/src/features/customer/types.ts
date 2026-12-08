import type { OrderStatus } from '@goturtle/shared';
import type { Paginated } from '@/lib/api';

type Bilingual = { en: string; ar: string };

// ------------------------------------------------------------------ delivery preferences

export type LeaveWith = 'NONE' | 'DOORMAN' | 'NEIGHBOUR';
export type TimeWindow = 'ANY' | 'MORNING' | 'AFTERNOON' | 'EVENING';

export interface PreferenceValues {
  leaveWith: LeaveWith;
  leaveWithName: string | null;
  safePlaceNote: string | null;
  callBeforeArrival: boolean;
  doNotRingBell: boolean;
  timeWindow: TimeWindow;
  altPhone: string | null;
  landmark: string | null;
}

export type Windows = Record<Exclude<TimeWindow, 'ANY'>, { from: string; to: string }>;

/** GET /track/:tn/preferences and GET /orders/:id/delivery-preferences */
export interface PreferencesView {
  enabled: boolean;
  canEdit: boolean;
  lockedReason: 'DISABLED' | 'NOT_A_DELIVERY' | 'OUT_FOR_DELIVERY' | null;
  preferences: PreferenceValues | null;
  summary: string;
  source: 'TRACKING' | 'WHATSAPP' | 'STAFF' | 'REMEMBERED' | null;
  updatedAt: string | null;
  remembered?: PreferenceValues | null;
  windows: Windows;
  status: OrderStatus;
}

/** GET /hero/orders/:id/delivery-preferences */
export interface HeroPreferences {
  orderId: string;
  preferences: PreferenceValues | null;
  windows: Windows;
  updatedAt: string | null;
}

// ------------------------------------------------------------------ returns

export type ReturnReason = 'DAMAGED' | 'WRONG_ITEM' | 'NOT_AS_DESCRIBED' | 'SIZE_FIT' | 'MISSING_PARTS' | 'CHANGED_MIND' | 'OTHER';
export type ReturnType = 'RETURN' | 'EXCHANGE';
export type ReturnStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'COMPLETED';
export type FeePayer = 'BRAND' | 'CUSTOMER';

export interface ReverseOrder {
  id: string;
  trackingNumber: string;
  status: OrderStatus;
  statusLabel: Bilingual;
  type: string;
}

/** GET /track/:tn/returns */
export interface CustomerReturns {
  enabled: boolean;
  eligible: boolean;
  reason: string | null;
  deadline: string | null;
  policy: { windowDays: number; reasons: ReturnReason[]; feePayer: FeePayer; exchangeAllowed: boolean };
  fee: { returnCents: number; exchangeCents: number } | null;
  requests: Array<{
    id: string;
    code: string;
    type: ReturnType;
    reason: ReturnReason;
    note: string | null;
    photos: string[];
    status: ReturnStatus;
    feePayer: FeePayer;
    feeCents: number;
    decisionNote: string | null;
    decidedAt: string | null;
    createdAt: string;
    returnOrder: ReverseOrder | null;
  }>;
}

/** GET /returns rows */
export interface ReturnRow {
  id: string;
  code: string;
  type: ReturnType;
  reason: ReturnReason;
  note: string | null;
  photos: string[];
  status: ReturnStatus;
  feePayer: FeePayer;
  feeCents: number;
  source: 'TRACKING' | 'WHATSAPP' | 'STAFF';
  autoApproved: boolean;
  decisionNote: string | null;
  decidedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  brandId: string;
  brandName: string;
  orderId: string;
  trackingNumber: string;
  recipientName: string;
  recipientPhone: string;
  packageDescription: string | null;
  codAmountCents: number;
  deliveredAt: string | null;
  returnOrderId: string | null;
  returnTrackingNumber: string | null;
  returnStatus: OrderStatus | null;
}
export type ReturnList = Paginated<ReturnRow> & { counts: Record<ReturnStatus, number> };

export interface ReturnPolicy {
  enabled: boolean;
  windowDays: number;
  allowedReasons: ReturnReason[];
  feePayer: FeePayer;
  exchangeAllowed: boolean;
  autoApprove: boolean;
  customised: boolean;
}
export interface ReturnPolicyView {
  brandId: string;
  policy: ReturnPolicy;
  networkEnabled: boolean;
  reasons: ReturnReason[];
}

// ------------------------------------------------------------------ messaging

export interface DeliveryCounts {
  total: number;
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  suppressed: number;
  fallbacks: number;
}
export type MessageChannel = 'SMS' | 'WHATSAPP' | 'EMAIL';
export interface DeliveryStats {
  from: string;
  to: string;
  totals: DeliveryCounts;
  byChannel: Array<DeliveryCounts & { channel: MessageChannel }>;
  byTemplate: Array<DeliveryCounts & { channel: MessageChannel; template: string }>;
  byDay: Array<DeliveryCounts & { channel: MessageChannel; day: string }>;
  optOuts: number;
  providers: { sms: string; whatsapp: string; email: string; receipts: boolean; webhookConfigured: boolean; webhookUrl: string };
  fallback: { enabled: boolean; afterMinutes: number; maxAttempts: number };
}
export interface OptOut {
  id: string;
  phone: string;
  source: 'WHATSAPP' | 'SMS' | 'BOT' | 'OPS';
  note: string | null;
  createdAt: string;
}

// ------------------------------------------------------------------ bot

export interface BotMessage {
  id: string;
  direction: 'IN' | 'OUT';
  body: string;
  intent: string | null;
  createdAt: string;
}
export interface BotTurn {
  sessionId: string | null;
  duplicate: boolean;
  rateLimited: boolean;
  intent: string;
  state: string;
  locale: 'ar' | 'en';
  replies: string[];
  messages: BotMessage[];
}
export interface BotSession {
  id: string;
  phone: string;
  channel: 'WHATSAPP' | 'SIMULATOR';
  locale: 'ar' | 'en';
  state: string;
  ticketId: string | null;
  lastInboundAt: string | null;
  createdAt: string;
}

// ------------------------------------------------------------------ insights

export interface RateRow {
  total: number;
  delivered: number;
  returned: number;
  cancelled: number;
  closed: number;
  successRate: number;
  firstAttemptRate: number;
  returnRate: number;
}
export interface Callout {
  key: string;
  tone: 'good' | 'warn' | 'bad' | 'info';
  vars: Record<string, string | number>;
}
export interface BrandInsights {
  brand: { id: string; name: string };
  from: string;
  to: string;
  totals: RateRow & {
    firstAttempt: number;
    inProgress: number;
    avgDeliveryHours: number | null;
    refused: number;
    refusalRate: number;
    returnRequests: number;
    returnRequestsApproved: number;
    returnRequestRate: number;
  };
  cod: { expectedCents: number; collectedCents: number; remittedCents: number; pendingCents: number; deliveredOrders: number; remittedOrders: number };
  byDay: Array<RateRow & { day: string }>;
  byZone: Array<RateRow & { zoneId: string; name: string; nameAr: string | null }>;
  byProduct: Array<RateRow & { product: string | null }>;
  failureReasons: Array<{ reason: string; attempts: number; orders: number; share: number }>;
  callouts: Callout[];
}

/** Settings → customer group. */
export interface CustomerSettings {
  smsFallbackEnabled: boolean;
  whatsappFallbackMinutes: number;
  messageMaxAttempts: number;
  preferencesEnabled: boolean;
  rememberPreferences: boolean;
  returnsEnabled: boolean;
  returnWindowDays: number;
  returnFeePayer: FeePayer;
  returnAutoApprove: boolean;
  exchangeAllowed: boolean;
  botEnabled: boolean;
  botRateLimitPerMinute: number;
  botSessionMinutes: number;
}
