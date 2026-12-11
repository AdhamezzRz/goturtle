/** Shapes returned by the integrations API (`/integrations…`). */

export type StoreProvider = 'SHOPIFY' | 'WOOCOMMERCE' | 'SALLA' | 'ZID' | 'EASYORDERS' | 'YOUCAN';

export const SYNC_EVENTS = ['PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED_ATTEMPT', 'RETURNED', 'CANCELLED'] as const;
export type SyncEvent = (typeof SYNC_EVENTS)[number];

export type EventOutcome = 'PENDING' | 'CREATED' | 'DUPLICATE' | 'CANCELLED' | 'SKIPPED' | 'REJECTED' | 'FAILED' | 'SYNCED';

export interface ImportRules {
  payment: 'ANY' | 'COD_ONLY' | 'PREPAID_ONLY';
  skipUnpaid: boolean;
  statuses: string[];
}

export interface SyncBack {
  enabled: boolean;
  notifyCustomer: boolean;
  map: Record<SyncEvent, string>;
}

export interface ConnectionSettings {
  autoCreate: boolean;
  defaultServiceLevel: string;
  codGateways: string[];
  defaultWeightGrams: number;
  pickupLocationId: string | null;
  importRules: ImportRules;
  syncBack: SyncBack;
  reconcile: boolean;
}

export interface Capabilities {
  syncBack: boolean;
  importOrders: boolean;
  autoWebhooks: boolean;
  /** The store API credentials this connection needs are saved. */
  apiCredentials?: boolean;
}

export interface ConnectionHealth {
  attention: number;
  retrying: number;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  inbound: Partial<Record<EventOutcome, number>>;
  outbound: Partial<Record<EventOutcome, number>>;
}

export interface Connection {
  id: string;
  brandId: string;
  brandName?: string;
  provider: string;
  shopDomain: string;
  status: 'ACTIVE' | 'PAUSED' | 'ERROR';
  settings: ConnectionSettings;
  credentialsSet: Record<string, boolean>;
  webhookUrl: string;
  inboundSecret?: string;
  capabilities: Capabilities;
  webhooks: { supported: boolean; registered: boolean; registeredAt: string | null; blocker: string | null };
  health: ConnectionHealth | null;
  lastSyncAt: string | null;
  lastEventAt: string | null;
  lastReconcileAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface WebhookStatus {
  supported: boolean;
  registered: boolean;
  topics: Array<{ topic: string; registered: boolean; id: string | null; status: string | null }>;
  registeredAt: string | null;
  checkedAt: string | null;
  blocker: string | null;
  problem: string | null;
}

export interface IntegrationEvent {
  id: string;
  connectionId: string;
  brandId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  kind: string;
  topic: string | null;
  origin: 'WEBHOOK' | 'IMPORT' | 'RECONCILE' | 'REPLAY' | 'SYSTEM';
  externalId: string | null;
  reference: string | null;
  outcome: EventOutcome;
  reason: string | null;
  orderId: string | null;
  trackingNumber: string | null;
  hasPayload: boolean;
  payloadBytes: number | null;
  replayable: boolean;
  replayOfId: string | null;
  replayedAt: string | null;
  resolvedAt: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  httpStatus: number | null;
  createdAt: string;
  updatedAt: string;
  /** Only on the single-event endpoint: the stored payload (parsed JSON, secrets redacted). */
  payload?: unknown;
  provider?: string;
  shopDomain?: string;
  brandName?: string;
}

export interface ReplayResult {
  result: { ok: boolean; action?: string; reason?: string };
  event: IntegrationEvent | null;
}

export interface ImportSummary {
  days: number;
  fetched: number;
  created: number;
  duplicates: number;
  skipped: number;
  rejected: number;
  cancelled: number;
  failed: number;
  truncated: boolean;
  message: string;
}

export interface ProviderMeta {
  provider: string;
  label: string;
  capabilities: Capabilities;
  syncActions: string[];
  allowCustomSyncAction: boolean;
  syncDefaults: Record<SyncEvent, string>;
  importStatuses: string[];
  reportsPaid: boolean;
}

export interface IntegrationsMeta {
  syncEvents: SyncEvent[];
  providers: ProviderMeta[];
}
