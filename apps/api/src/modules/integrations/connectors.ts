import { createHmac, timingSafeEqual } from 'node:crypto';
import { egpToCents, normalizeEgyptPhone, type ServiceLevel } from '@goturtle/shared';
import type { CreateOrderInput } from '../orders/orders.contract';

/**
 * Pure mapping + signature helpers for the e-commerce connectors.
 * Kept free of Nest/DB so they are trivially unit-testable.
 */

export interface ConnectorCredentials {
  accessToken?: string;
  webhookSecret?: string;
  consumerKey?: string;
  consumerSecret?: string;
  /** Zid: the `Authorization` bearer token (the manager token goes in accessToken). */
  authorizationToken?: string;
  /** Shopify Dev Dashboard app: client id + secret are exchanged for a 24 h Admin API token (cached in accessToken). */
  clientId?: string;
  clientSecret?: string;
  /** ISO time the cached Shopify token stops working (client-credentials grant only). */
  accessTokenExpiresAt?: string;
}

/** Which store orders become shipments. The defaults import everything the connector could import before rules existed. */
export interface ImportRules {
  /** ANY: every order · COD_ONLY: only cash on delivery · PREPAID_ONLY: only orders paid online. */
  payment: 'ANY' | 'COD_ONLY' | 'PREPAID_ONLY';
  /** Skip orders paid online whose payment has not gone through yet (platforms that report it). */
  skipUnpaid: boolean;
  /** Only these store statuses are imported (lower-case, the store's own names). Empty = no status filter. */
  statuses: string[];
}

/** GoTurtle milestones that can be pushed back to the store. */
export const SYNC_EVENTS = ['PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED_ATTEMPT', 'RETURNED', 'CANCELLED'] as const;
export type SyncEvent = (typeof SYNC_EVENTS)[number];

export interface SyncBackSettings {
  enabled: boolean;
  /** Let the store notify the shopper (Shopify notify_customer, WooCommerce customer note, Salla status SMS). */
  notifyCustomer: boolean;
  /** Milestone → store-side action id from the platform's catalog ('' = do nothing). */
  map: Record<SyncEvent, string>;
}

export interface ConnectorSettings {
  autoCreate: boolean;
  defaultServiceLevel: ServiceLevel;
  codGateways: string[];
  defaultWeightGrams: number;
  pickupLocationId: string | null;
  importRules: ImportRules;
  syncBack: SyncBackSettings;
  /** Periodically pull recent store orders to catch missed webhooks (platforms with a verified orders API). */
  reconcile: boolean;
}

export const DEFAULT_COD_GATEWAYS = ['Cash on Delivery (COD)', 'cod', 'Cash on delivery', 'الدفع عند الاستلام'];

export const DEFAULT_IMPORT_RULES: ImportRules = { payment: 'ANY', skipUnpaid: false, statuses: [] };

const NO_SYNC: Record<SyncEvent, string> = { PICKED_UP: '', OUT_FOR_DELIVERY: '', DELIVERED: '', FAILED_ATTEMPT: '', RETURNED: '', CANCELLED: '' };

/**
 * Store-side actions per platform (ids are the platform's own status names where it has them):
 *  - Shopify: `fulfill` creates the fulfillment with tracking; the rest also post a fulfillment event with that status.
 *  - WooCommerce: an order status slug, or `note` to only add an order note. Custom status slugs are accepted.
 *  - Salla / Zid / EasyOrders: the platform's order status. YouCan: `fulfill` (with the tracking number).
 */
export const SYNC_ACTIONS: Record<string, { actions: string[]; allowCustom: boolean; defaults: Record<SyncEvent, string>; legacy: Record<SyncEvent, string> }> = {
  SHOPIFY: {
    actions: ['fulfill', 'in_transit', 'out_for_delivery', 'attempted_delivery', 'delivered', 'failure'],
    allowCustom: false,
    defaults: { PICKED_UP: 'in_transit', OUT_FOR_DELIVERY: 'out_for_delivery', DELIVERED: 'delivered', FAILED_ATTEMPT: 'attempted_delivery', RETURNED: 'failure', CANCELLED: '' },
    // Connections created before sync-back was configurable only ever fulfilled the order once it was delivered.
    legacy: { ...NO_SYNC, DELIVERED: 'fulfill' },
  },
  WOOCOMMERCE: {
    actions: ['note', 'processing', 'on-hold', 'completed', 'cancelled', 'failed', 'refunded'],
    allowCustom: true,
    defaults: { PICKED_UP: 'note', OUT_FOR_DELIVERY: 'note', DELIVERED: 'completed', FAILED_ATTEMPT: 'note', RETURNED: 'note', CANCELLED: 'note' },
    legacy: NO_SYNC,
  },
  SALLA: {
    actions: ['in_progress', 'shipped', 'delivering', 'delivered', 'completed', 'canceled'],
    allowCustom: false,
    defaults: { PICKED_UP: 'shipped', OUT_FOR_DELIVERY: 'delivering', DELIVERED: 'delivered', FAILED_ATTEMPT: '', RETURNED: '', CANCELLED: '' },
    legacy: NO_SYNC,
  },
  ZID: {
    // `cancelled` is left out on purpose: Zid asks for a marketplace cancellation reason we cannot know.
    actions: ['preparing', 'indelivery', 'delivered'],
    allowCustom: true,
    defaults: { PICKED_UP: 'indelivery', OUT_FOR_DELIVERY: 'indelivery', DELIVERED: 'delivered', FAILED_ATTEMPT: '', RETURNED: '', CANCELLED: '' },
    legacy: NO_SYNC,
  },
  YOUCAN: {
    actions: ['fulfill'],
    allowCustom: false,
    defaults: { ...NO_SYNC, PICKED_UP: 'fulfill' },
    legacy: NO_SYNC,
  },
  EASYORDERS: {
    actions: ['processing', 'waiting_for_pickup', 'in_delivery', 'delivered', 'returning_from_delivery', 'canceled'],
    allowCustom: false,
    defaults: { PICKED_UP: 'in_delivery', OUT_FOR_DELIVERY: 'in_delivery', DELIVERED: 'delivered', FAILED_ATTEMPT: '', RETURNED: 'returning_from_delivery', CANCELLED: '' },
    legacy: NO_SYNC,
  },
};

/** What GoTurtle can do on each platform beyond receiving its webhooks (only APIs verified against the platform docs). */
export const PROVIDER_CAPABILITIES: Record<string, { syncBack: boolean; importOrders: boolean; autoWebhooks: boolean }> = {
  SHOPIFY: { syncBack: true, importOrders: true, autoWebhooks: true },
  WOOCOMMERCE: { syncBack: true, importOrders: true, autoWebhooks: true },
  SALLA: { syncBack: true, importOrders: false, autoWebhooks: false },
  ZID: { syncBack: true, importOrders: false, autoWebhooks: false },
  YOUCAN: { syncBack: true, importOrders: false, autoWebhooks: false },
  EASYORDERS: { syncBack: true, importOrders: false, autoWebhooks: false },
};

export const capabilitiesOf = (provider: string) => PROVIDER_CAPABILITIES[provider] ?? { syncBack: false, importOrders: false, autoWebhooks: false };

const CUSTOM_ACTION = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export function isValidSyncAction(provider: string, action: string): boolean {
  if (action === '') return true;
  const cat = SYNC_ACTIONS[provider];
  if (!cat) return false;
  return cat.actions.includes(action) || (cat.allowCustom && CUSTOM_ACTION.test(action));
}

/** Sync-back for a brand-new connection: everything the platform supports, switched on. */
export function newConnectionSyncBack(provider: string): SyncBackSettings {
  const cat = SYNC_ACTIONS[provider];
  return { enabled: !!cat, notifyCustomer: false, map: { ...(cat?.defaults ?? NO_SYNC) } };
}

/** Sync-back for a connection saved before the setting existed: exactly what the connector did then. */
function legacySyncBack(provider: string | undefined): SyncBackSettings {
  const legacy = (provider && SYNC_ACTIONS[provider]?.legacy) || NO_SYNC;
  return { enabled: Object.values(legacy).some(Boolean), notifyCustomer: false, map: { ...legacy } };
}

export const DEFAULT_SETTINGS: ConnectorSettings = {
  autoCreate: true,
  defaultServiceLevel: 'STANDARD',
  codGateways: DEFAULT_COD_GATEWAYS,
  defaultWeightGrams: 1000,
  pickupLocationId: null,
  importRules: DEFAULT_IMPORT_RULES,
  syncBack: legacySyncBack(undefined),
  reconcile: false,
};

/**
 * Stored settings + defaults. Keys missing from a stored row fall back to the
 * behaviour the connector had before the key existed (so nothing changes for
 * existing connections); new connections get explicit values at creation.
 */
export function withDefaultSettings(s: Partial<ConnectorSettings> | Record<string, unknown> | null | undefined, provider?: string): ConnectorSettings {
  const v = (s ?? {}) as Partial<ConnectorSettings>;
  const rules = (v.importRules ?? {}) as Partial<ImportRules>;
  const sync = (v.syncBack ?? null) as Partial<SyncBackSettings> | null;
  const legacy = legacySyncBack(provider);
  const map = { ...legacy.map };
  if (sync?.map) for (const e of SYNC_EVENTS) if (typeof sync.map[e] === 'string') map[e] = sync.map[e];
  return {
    autoCreate: typeof v.autoCreate === 'boolean' ? v.autoCreate : DEFAULT_SETTINGS.autoCreate,
    defaultServiceLevel: v.defaultServiceLevel ?? DEFAULT_SETTINGS.defaultServiceLevel,
    codGateways: Array.isArray(v.codGateways) && v.codGateways.length ? v.codGateways : DEFAULT_SETTINGS.codGateways,
    defaultWeightGrams: typeof v.defaultWeightGrams === 'number' && v.defaultWeightGrams > 0 ? v.defaultWeightGrams : DEFAULT_SETTINGS.defaultWeightGrams,
    pickupLocationId: v.pickupLocationId ?? null,
    importRules: {
      payment: rules.payment === 'COD_ONLY' || rules.payment === 'PREPAID_ONLY' ? rules.payment : 'ANY',
      skipUnpaid: rules.skipUnpaid === true,
      statuses: Array.isArray(rules.statuses) ? rules.statuses.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : [],
    },
    syncBack: {
      enabled: sync && typeof sync.enabled === 'boolean' ? sync.enabled : legacy.enabled,
      notifyCustomer: sync?.notifyCustomer === true,
      map,
    },
    reconcile: v.reconcile === true,
  };
}

/** What the store says about an order, in the store's own words — the input of the import rules. */
export interface StoreOrderFacts {
  /** Store order status, lower-case (WooCommerce status, Salla slug, Zid code …). Null when the platform has none. */
  status: string | null;
  /** True / false when the platform reports whether the order is paid; null when it does not. */
  paid: boolean | null;
}

/** First import rule the order violates (human text), or null when it may be imported. */
export function importRuleViolation(rules: ImportRules, facts: StoreOrderFacts | null | undefined, paymentMethod: 'COD' | 'PREPAID' | undefined): string | null {
  if (facts && rules.statuses.length && facts.status !== null && !rules.statuses.includes(facts.status)) {
    return `Store status "${facts.status}" is not in this connection's import rules`;
  }
  if (rules.payment === 'COD_ONLY' && paymentMethod === 'PREPAID') return 'Only cash-on-delivery orders are imported (import rules)';
  if (rules.payment === 'PREPAID_ONLY' && paymentMethod !== 'PREPAID') return 'Only orders paid online are imported (import rules)';
  if (rules.skipUnpaid && paymentMethod === 'PREPAID' && facts?.paid === false) return 'The online payment has not gone through yet (import rules)';
  return null;
}

export function shopifyFacts(o: ShopifyOrder): StoreOrderFacts {
  const fin = (o.financial_status ?? '').toLowerCase();
  return { status: fin || null, paid: fin ? ['paid', 'partially_refunded', 'refunded'].includes(fin) : null };
}

export function wooFacts(o: WooOrder): StoreOrderFacts {
  const status = (o.status ?? '').toLowerCase() || null;
  return { status, paid: o.date_paid ? true : status ? ['processing', 'completed'].includes(status) : null };
}

/** A store order that cannot become a shipment (bad phone, no address …). Not retryable. */
export class MappingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Verifies a base64 HMAC-SHA256 of the raw request body (Shopify
 * `X-Shopify-Hmac-Sha256`, WooCommerce `X-WC-Webhook-Signature`) against any
 * of the candidate secrets, in constant time.
 */
export function verifyBase64Hmac(rawBody: Buffer | string | undefined, header: string | undefined, secrets: Array<string | null | undefined>): boolean {
  if (!rawBody || !header) return false;
  const given = Buffer.from(header.trim(), 'base64');
  if (!given.length) return false;
  for (const secret of secrets) {
    if (!secret) continue;
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    if (expected.length === given.length && timingSafeEqual(expected, given)) return true;
  }
  return false;
}

export const base64Hmac = (secret: string, body: string | Buffer) => createHmac('sha256', secret).update(body).digest('base64');

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const clip = (v: string, n: number) => (v.length > n ? v.slice(0, n) : v);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

function money(value: unknown, field: string): number {
  const n = num(value);
  if (n === null || n < 0) throw new MappingError('INVALID_AMOUNT', `${field} is not a valid amount`);
  return egpToCents(n);
}

function phoneFrom(...candidates: unknown[]): string {
  for (const c of candidates) {
    const p = normalizeEgyptPhone(str(c));
    if (p) return p;
  }
  const raw = candidates.map(str).find(Boolean);
  throw new MappingError('INVALID_PHONE', raw ? `Recipient phone ${raw} is not a valid Egyptian mobile number` : 'The order has no recipient phone number');
}

const isCod = (gateways: string[], configured: string[]) => {
  const wanted = configured.map((g) => g.trim().toLowerCase());
  return gateways.some((g) => wanted.includes(g.trim().toLowerCase()));
};

// ---------------------------------------------------------------- Shopify

interface ShopifyAddress {
  first_name?: string; last_name?: string; name?: string; address1?: string; address2?: string; city?: string; province?: string;
  zip?: string; country?: string; country_code?: string; phone?: string; company?: string; latitude?: number | string | null; longitude?: number | string | null;
}

export interface ShopifyOrder {
  id: number | string;
  name?: string;
  /** null (nothing shipped yet), partial, fulfilled, restocked. */
  fulfillment_status?: string | null;
  order_number?: number;
  currency?: string;
  total_price?: string;
  subtotal_price?: string;
  financial_status?: string;
  gateway?: string;
  payment_gateway_names?: string[];
  phone?: string | null;
  email?: string | null;
  note?: string | null;
  total_weight?: number;
  cancelled_at?: string | null;
  shipping_address?: ShopifyAddress | null;
  billing_address?: ShopifyAddress | null;
  customer?: { first_name?: string; last_name?: string; phone?: string | null; default_address?: ShopifyAddress } | null;
  line_items?: Array<{ title?: string; name?: string; quantity?: number; grams?: number }>;
}

export function mapShopifyOrder(o: ShopifyOrder, ctx: { brandId: string; connectionId: string; shopDomain: string; settings: ConnectorSettings }): CreateOrderInput {
  if (o.id === undefined || o.id === null || str(o.id) === '') throw new MappingError('INVALID_PAYLOAD', 'Order id is missing');
  const currency = str(o.currency || 'EGP').toUpperCase();
  if (currency !== 'EGP') throw new MappingError('UNSUPPORTED_CURRENCY', `Orders in ${currency} are not supported (EGP only)`);
  const ship = o.shipping_address ?? o.customer?.default_address ?? null;
  if (!ship || !str(ship.address1)) throw new MappingError('NO_SHIPPING_ADDRESS', 'The order has no shipping address');

  const name = str(ship.name) || [str(ship.first_name), str(ship.last_name)].filter(Boolean).join(' ') || [str(o.customer?.first_name), str(o.customer?.last_name)].filter(Boolean).join(' ');
  if (!name) throw new MappingError('NO_RECIPIENT', 'The order has no recipient name');
  const phone = phoneFrom(ship.phone, o.phone, o.customer?.phone, o.billing_address?.phone);
  const altPhone = [o.billing_address?.phone, o.phone].map((p) => normalizeEgyptPhone(str(p))).find((p) => p && p !== phone) ?? null;

  const gateways = o.payment_gateway_names?.length ? o.payment_gateway_names : o.gateway ? [o.gateway] : [];
  const paid = o.financial_status === 'paid' || o.financial_status === 'partially_refunded';
  const cod = !paid && isCod(gateways, ctx.settings.codGateways);
  const totalCents = money(o.total_price ?? '0', 'total_price');

  const items = o.line_items ?? [];
  const itemsCount = Math.max(1, items.reduce((s, li) => s + Math.max(0, Number(li.quantity ?? 1)), 0));
  const lineGrams = items.reduce((s, li) => s + Math.max(0, Number(li.grams ?? 0)) * Math.max(1, Number(li.quantity ?? 1)), 0);
  const weightGrams = Math.round(lineGrams || Number(o.total_weight ?? 0) || ctx.settings.defaultWeightGrams);
  const description = items.map((li) => `${Math.max(1, Number(li.quantity ?? 1))}× ${str(li.title ?? li.name)}`).join(', ');

  const line = [str(ship.address1), str(ship.address2), str(ship.city), str(ship.province)].filter(Boolean).join(', ');
  const externalId = str(o.id);
  return {
    brandId: ctx.brandId,
    brandReference: clip(str(o.name) || `#${o.order_number ?? externalId}`, 100),
    source: 'SHOPIFY',
    serviceLevel: ctx.settings.defaultServiceLevel,
    recipient: { name: clip(name, 150), phone, altPhone },
    address: { line: clip(line, 500), landmark: str(ship.company) ? clip(str(ship.company), 200) : null, lat: num(ship.latitude), lng: num(ship.longitude) },
    package: { description: description ? clip(description, 500) : null, itemsCount, weightGrams: Math.max(1, weightGrams), declaredValueCents: totalCents },
    paymentMethod: cod ? 'COD' : 'PREPAID',
    codAmountCents: cod ? totalCents : 0,
    pickupLocationId: ctx.settings.pickupLocationId,
    notes: o.note ? clip(str(o.note), 1000) : null,
    externalId,
    tags: ['shopify'],
    metadata: { integration: { provider: 'SHOPIFY', connectionId: ctx.connectionId, shopDomain: ctx.shopDomain, orderId: externalId, orderName: str(o.name) || null } },
  };
}

// ---------------------------------------------------------------- WooCommerce

interface WooAddress {
  first_name?: string; last_name?: string; company?: string; address_1?: string; address_2?: string; city?: string; state?: string;
  postcode?: string; country?: string; phone?: string; email?: string;
}

export interface WooOrder {
  id: number | string;
  number?: string;
  status?: string;
  currency?: string;
  total?: string;
  payment_method?: string;
  payment_method_title?: string;
  date_paid?: string | null;
  customer_note?: string;
  shipping?: WooAddress;
  billing?: WooAddress;
  line_items?: Array<{ name?: string; quantity?: number }>;
}

export function mapWooOrder(o: WooOrder, ctx: { brandId: string; connectionId: string; shopDomain: string; settings: ConnectorSettings }): CreateOrderInput {
  if (o.id === undefined || o.id === null || str(o.id) === '') throw new MappingError('INVALID_PAYLOAD', 'Order id is missing');
  const currency = str(o.currency || 'EGP').toUpperCase();
  if (currency !== 'EGP') throw new MappingError('UNSUPPORTED_CURRENCY', `Orders in ${currency} are not supported (EGP only)`);
  // WooCommerce leaves `shipping` empty when "ship to a different address" is unticked.
  const ship = o.shipping && str(o.shipping.address_1) ? o.shipping : o.billing;
  if (!ship || !str(ship.address_1)) throw new MappingError('NO_SHIPPING_ADDRESS', 'The order has no shipping address');
  const name = [str(ship.first_name), str(ship.last_name)].filter(Boolean).join(' ') || [str(o.billing?.first_name), str(o.billing?.last_name)].filter(Boolean).join(' ');
  if (!name) throw new MappingError('NO_RECIPIENT', 'The order has no recipient name');
  const phone = phoneFrom(o.shipping?.phone, o.billing?.phone);
  const altPhone = normalizeEgyptPhone(str(o.billing?.phone));

  const cod = o.payment_method === 'cod' || isCod([str(o.payment_method), str(o.payment_method_title)].filter(Boolean), ctx.settings.codGateways);
  const totalCents = money(o.total ?? '0', 'total');
  const items = o.line_items ?? [];
  const itemsCount = Math.max(1, items.reduce((s, li) => s + Math.max(0, Number(li.quantity ?? 1)), 0));
  const description = items.map((li) => `${Math.max(1, Number(li.quantity ?? 1))}× ${str(li.name)}`).join(', ');
  const line = [str(ship.address_1), str(ship.address_2), str(ship.city), str(ship.state)].filter(Boolean).join(', ');
  const externalId = str(o.id);
  return {
    brandId: ctx.brandId,
    brandReference: clip(`#${str(o.number) || externalId}`, 100),
    source: 'WOOCOMMERCE',
    serviceLevel: ctx.settings.defaultServiceLevel,
    recipient: { name: clip(name, 150), phone, altPhone: altPhone && altPhone !== phone ? altPhone : null },
    address: { line: clip(line, 500), landmark: str(ship.company) ? clip(str(ship.company), 200) : null },
    package: { description: description ? clip(description, 500) : null, itemsCount, weightGrams: ctx.settings.defaultWeightGrams, declaredValueCents: totalCents },
    paymentMethod: cod ? 'COD' : 'PREPAID',
    codAmountCents: cod ? totalCents : 0,
    pickupLocationId: ctx.settings.pickupLocationId,
    notes: o.customer_note ? clip(str(o.customer_note), 1000) : null,
    externalId,
    tags: ['woocommerce'],
    metadata: { integration: { provider: 'WOOCOMMERCE', connectionId: ctx.connectionId, shopDomain: ctx.shopDomain, orderId: externalId, orderName: `#${str(o.number) || externalId}` } },
  };
}

/** nile.myshopify.com (accepts URLs / admin links) or null when invalid. */
export function normalizeShopifyDomain(input: string): string | null {
  const host = input.trim().toLowerCase().replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  return /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/.test(host) ? host : null;
}

/** shop.example.com[/path] (no scheme, no trailing slash) or null when invalid. */
export function normalizeWooDomain(input: string): string | null {
  const trimmed = input.trim().replace(/^https?:\/\//i, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  const [host, ...path] = trimmed.split('/');
  if (!/^[a-z0-9.-]+(:\d{2,5})?$/i.test(host) || !host.includes('.') && !host.startsWith('localhost')) return null;
  return [host.toLowerCase(), ...path].join('/');
}
