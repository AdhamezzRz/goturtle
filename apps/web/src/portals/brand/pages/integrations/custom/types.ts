/** Client-side mirror of the universal connector API (apps/api …/integrations/custom). */

export const FIELD_KEYS = [
  'externalId', 'reference', 'name', 'phone', 'altPhone', 'addressLine', 'city', 'building', 'floor', 'apartment', 'landmark',
  'lat', 'lng', 'notes', 'description', 'itemsCount', 'amount', 'weight', 'currency',
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export interface FieldRule {
  from: string[][];
  sep?: string;
  default?: string;
}
export interface ItemsRule {
  path: string;
  name: string[];
  quantity: string[];
  weight: string[];
}
export interface PaymentRule {
  from: string[];
  codValues: string[];
  prepaidValues: string[];
  otherwise: 'COD' | 'PREPAID';
}
export interface ValueRule {
  from: string[];
  values: string[];
}
export interface CustomMapping {
  version: 1;
  root: string;
  fields: Partial<Record<FieldKey, FieldRule>>;
  amountUnit: 'EGP' | 'PIASTERS';
  weightUnit: 'KG' | 'G';
  items: ItemsRule | null;
  payment: PaymentRule;
  cancel: ValueRule | null;
  onlyWhen: ValueRule | null;
}

export const DEFAULT_COD_VALUES = ['cod', 'cash', 'cash on delivery', 'cashondelivery', 'cash_on_delivery', 'الدفع عند الاستلام', 'كاش', 'نقدي', 'نقدا عند الاستلام'];
export const DEFAULT_PREPAID_VALUES = ['paid', 'prepaid', 'card', 'credit card', 'visa', 'online', 'true', 'مدفوع', 'مدفوع مسبقا', 'فيزا', 'بطاقة'];
export const DEFAULT_CANCEL_VALUES = ['cancelled', 'canceled', 'cancel', 'order.cancelled', 'order.canceled', 'refunded', 'deleted', 'voided', 'ملغي', 'ملغى', 'تم الالغاء', 'الغاء'];

export const emptyMapping = (): CustomMapping => ({
  version: 1,
  root: '',
  fields: {},
  amountUnit: 'EGP',
  weightUnit: 'KG',
  items: null,
  payment: { from: [], codValues: [...DEFAULT_COD_VALUES], prepaidValues: [...DEFAULT_PREPAID_VALUES], otherwise: 'COD' },
  cancel: null,
  onlyWhen: null,
});

export interface PathInfo {
  path: string;
  type: 'string' | 'number' | 'boolean' | 'null' | 'list' | 'object';
  preview: string;
}

export interface OrderPreview {
  reference: string | null;
  externalId: string | null;
  recipient: { name: string; phone: string; altPhone: string | null };
  address: { line: string; building: string | null; floor: string | null; apartment: string | null; landmark: string | null; lat: number | null; lng: number | null };
  package: { description: string | null; itemsCount: number; weightGrams: number; declaredValueCents: number };
  paymentMethod: 'COD' | 'PREPAID';
  codAmountCents: number;
  serviceLevel: string;
  notes: string | null;
  zone?: { code: string; name: string; nameAr: string | null } | null;
  totalFeesCents?: number | null;
  collectCents?: number | null;
}

export interface CustomResult {
  ok: boolean;
  action: string;
  trackingNumber?: string;
  reason?: string;
  code?: string;
  reference?: string | null;
  order?: OrderPreview;
}
export interface CustomBatchResult {
  ok: boolean;
  action: 'batch';
  count: number;
  summary: Record<string, number>;
  results: Array<CustomResult & { index: number }>;
}

export interface PreviewResponse {
  batch: boolean;
  count: number;
  paths: PathInfo[];
  itemPaths: PathInfo[];
  result: CustomResult;
}

export interface SuggestResponse {
  mapping: CustomMapping;
  confidence: Partial<Record<FieldKey | 'items' | 'payment' | 'cancel', number>>;
  missing: FieldKey[];
  batch: boolean;
  paths: PathInfo[];
  itemPaths: PathInfo[];
}

export interface SampleResponse {
  sample: unknown;
  receivedAt: string | null;
  info: { contentType: string | null; bytes: number; truncated: boolean; action: string | null; reason: string | null } | null;
  receivedCount: number;
}

export interface MappingIssue {
  field: string;
  code: 'INVALID' | 'INVALID_PATH' | 'REQUIRED' | 'TOO_MANY';
  message: string;
}

export interface CustomConnection {
  id: string;
  brandId: string;
  provider: 'CUSTOM';
  name: string;
  status: 'ACTIVE' | 'PAUSED' | 'ERROR';
  settings: { autoCreate: boolean; defaultServiceLevel: string; defaultWeightGrams: number; pickupLocationId: string | null; codGateways: string[] };
  webhookUrl: string;
  inboundSecret?: string;
  signingSecretSet: boolean;
  auth: { allowUrlToken: boolean; signatureHeader: string | null };
  mappingConfigured: boolean;
  mapping?: CustomMapping | null;
  receivedCount: number;
  lastSampleAt: string | null;
  lastSampleInfo: SampleResponse['info'];
  lastSyncAt: string | null;
  lastError: string | null;
  limits?: { maxBatch: number; maxBodyBytes: number };
  createdAt: string;
  updatedAt: string;
}

export interface CustomPreset {
  id: string;
  kind: 'platform' | 'template';
  label: { en: string; ar: string };
  note: { en: string; ar: string };
  docsUrl: string | null;
  mapping: CustomMapping;
  sample: unknown;
}

/** First path of a field (what the simple dropdown shows). */
export const firstPath = (r: FieldRule | undefined): string => r?.from[0]?.[0] ?? '';

/** Drops empty paths / alternatives; returns undefined when nothing is left. */
export function cleanRule(r: FieldRule | undefined): FieldRule | undefined {
  if (!r) return undefined;
  const from = r.from.map((alt) => alt.map((p) => p.trim()).filter(Boolean)).filter((alt) => alt.length);
  const def = r.default?.trim();
  if (!from.length && !def) return undefined;
  const out: FieldRule = { from };
  if (r.sep !== undefined && from.some((alt) => alt.length > 1)) out.sep = r.sep;
  if (def) out.default = def;
  return out;
}

/** The mapping as it is sent to the API: no empty rows left over from editing. */
export function cleanMapping(m: CustomMapping): CustomMapping {
  const fields: CustomMapping['fields'] = {};
  for (const k of FIELD_KEYS) {
    const r = cleanRule(m.fields[k]);
    if (r) fields[k] = r;
  }
  const list = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
  const items = m.items && m.items.path.trim() ? { path: m.items.path.trim(), name: list(m.items.name), quantity: list(m.items.quantity), weight: list(m.items.weight) } : null;
  const value = (v: ValueRule | null): ValueRule | null => {
    if (!v) return null;
    const from = list(v.from);
    return from.length ? { from, values: list(v.values) } : null;
  };
  return {
    version: 1,
    root: m.root.trim(),
    fields,
    amountUnit: m.amountUnit,
    weightUnit: m.weightUnit,
    items,
    payment: { from: list(m.payment.from), codValues: list(m.payment.codValues), prepaidValues: list(m.payment.prepaidValues), otherwise: m.payment.otherwise },
    cancel: value(m.cancel),
    onlyWhen: value(m.onlyWhen),
  };
}

/** Parses pasted text as JSON; a URL-encoded form body (a=1&b=2) is accepted too. */
export function parseSample(text: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false };
  try {
    const v: unknown = JSON.parse(trimmed);
    if (v && typeof v === 'object') return { ok: true, value: v };
    return { ok: false };
  } catch {
    if (/^[^=&\s{}[\]]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(trimmed)) {
      const out: Record<string, string> = {};
      new URLSearchParams(trimmed).forEach((v, k) => { out[k] = v; });
      return Object.keys(out).length ? { ok: true, value: out } : { ok: false };
    }
    return { ok: false };
  }
}
