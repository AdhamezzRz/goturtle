import { createHash } from 'node:crypto';
import { egpToCents, normalizeEgyptPhone, toLatinDigits } from '@goturtle/shared';
import type { CreateOrderInput } from '../../orders/orders.contract';
import { MappingError, type ConnectorSettings } from '../connectors';

/**
 * Universal ("custom") connector — the mapping engine.
 *
 * A merchant's system POSTs its order JSON in its own shape; a stored
 * {@link CustomMapping} says where each GoTurtle order field lives in it.
 * Everything here is pure (no Nest, no DB, no I/O) and safe on hostile input:
 *  - paths are parsed by a tiny tokenizer (no eval, no user-supplied code);
 *  - walking only follows own properties and refuses `__proto__` & friends;
 *  - every loop is bounded by {@link CUSTOM_LIMITS}.
 * The result is the same `CreateOrderInput` the other connectors produce and
 * the same `MappingError` when an order cannot become a shipment.
 */

export const CUSTOM_LIMITS = {
  /** Characters in one path expression. */
  maxPathLength: 200,
  /** Segments in one path (a.b[0].c = 4). */
  maxSegments: 12,
  /** "or else" alternatives per field. */
  maxAlternatives: 6,
  /** Joined paths per alternative. */
  maxPathsPerAlternative: 6,
  /** Entries in a value list (COD values, cancel values …). */
  maxValues: 40,
  maxValueLength: 120,
  /** Line items read from one order. */
  maxItems: 200,
  /** Orders accepted in one POST. */
  maxBatch: 50,
  /** Characters kept from any single string in the payload. */
  maxStringLength: 2000,
  /** Nesting depth explored when listing paths / hashing. */
  maxDepth: 10,
  /** Paths returned by {@link listPaths}. */
  maxListedPaths: 400,
  /** Keys explored per object when listing paths. */
  maxKeysPerObject: 200,
  /** Largest COD / declared value: 100,000 EGP (same as the orders API). */
  maxAmountCents: 10_000_000,
  /** Heaviest parcel: 100 kg (same as the orders API). */
  maxWeightGrams: 100_000,
} as const;

export const FIELD_KEYS = [
  'externalId', 'reference', 'name', 'phone', 'altPhone', 'addressLine', 'city', 'building', 'floor', 'apartment', 'landmark',
  'lat', 'lng', 'notes', 'description', 'itemsCount', 'amount', 'weight', 'currency',
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

/** Fields a saved mapping must cover (amount is required whenever an order can be COD). */
export const REQUIRED_FIELDS: readonly FieldKey[] = ['name', 'phone', 'addressLine'];

/**
 * Where one order field comes from.
 * `from` is a list of alternatives tried in order — the first that yields a
 * non-empty value wins ("first non-empty of several paths"). Each alternative
 * is a list of paths whose values are joined with `sep` (concatenation).
 * `default` is used when nothing matched (a constant when `from` is empty).
 */
export interface FieldRule {
  from: string[][];
  sep?: string;
  default?: string;
}

export interface ItemsRule {
  /** Path of the line-items array inside the order. */
  path: string;
  /** Paths inside one item (first non-empty wins). */
  name: string[];
  quantity: string[];
  /** Per-unit weight, in the mapping's `weightUnit`. */
  weight: string[];
}

export interface PaymentRule {
  /** Paths holding the payment method / status (all are checked). */
  from: string[];
  codValues: string[];
  prepaidValues: string[];
  /** Used when no value is recognised (or no path is mapped). */
  otherwise: 'COD' | 'PREPAID';
}

export interface ValueRule {
  from: string[];
  values: string[];
}

export interface CustomMapping {
  version: 1;
  /** Where the order (or an array of orders) sits in the request body; '' = the body itself. */
  root: string;
  fields: Partial<Record<FieldKey, FieldRule>>;
  /** Unit of the mapped amount: pounds (125.50) or piasters (12550). */
  amountUnit: 'EGP' | 'PIASTERS';
  /** Unit of the mapped weight(s). */
  weightUnit: 'KG' | 'G';
  items: ItemsRule | null;
  payment: PaymentRule;
  /** Which event / status value means "the order was cancelled". */
  cancel: ValueRule | null;
  /** When set, only orders whose value matches are imported; the rest are ignored. */
  onlyWhen: ValueRule | null;
}

export const DEFAULT_CANCEL_VALUES = ['cancelled', 'canceled', 'cancel', 'order.cancelled', 'order.canceled', 'refunded', 'deleted', 'voided', 'ملغي', 'ملغى', 'تم الالغاء', 'الغاء'];
export const DEFAULT_COD_VALUES = ['cod', 'cash', 'cash on delivery', 'cashondelivery', 'cash_on_delivery', 'الدفع عند الاستلام', 'كاش', 'نقدي', 'نقدا عند الاستلام'];
export const DEFAULT_PREPAID_VALUES = ['paid', 'prepaid', 'card', 'credit card', 'visa', 'online', 'true', 'مدفوع', 'مدفوع مسبقا', 'فيزا', 'بطاقة'];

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

// ------------------------------------------------------------------ paths

export type Segment = string | number;

export class PathError extends Error {}

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Parses `customer.phone`, `items[0].name`, `data["weird.key"].x`, `رقم الموبايل`.
 * Bare keys may contain anything except `.`, `[`, `]` and `"`; other keys go in `["…"]`.
 * '' is the root. Throws {@link PathError} on anything else.
 */
export function parsePath(path: string): Segment[] {
  if (typeof path !== 'string') throw new PathError('Path must be text');
  if (path.length > CUSTOM_LIMITS.maxPathLength) throw new PathError(`Path is longer than ${CUSTOM_LIMITS.maxPathLength} characters`);
  const out: Segment[] = [];
  const n = path.length;
  let i = 0;
  const push = (s: Segment) => {
    if (typeof s === 'string' && FORBIDDEN_KEYS.has(s)) throw new PathError(`"${s}" cannot be used in a path`);
    out.push(s);
    if (out.length > CUSTOM_LIMITS.maxSegments) throw new PathError(`Path has more than ${CUSTOM_LIMITS.maxSegments} parts`);
  };
  while (i < n) {
    const ch = path[i];
    if (ch === '[') {
      const close = path[i + 1] === '"' ? -1 : path.indexOf(']', i);
      if (path[i + 1] === '"') {
        let j = i + 2;
        let key = '';
        let closed = false;
        while (j < n) {
          if (path[j] === '\\' && j + 1 < n) {
            key += path[j + 1];
            j += 2;
          } else if (path[j] === '"') {
            closed = true;
            break;
          } else {
            key += path[j];
            j += 1;
          }
        }
        if (!closed || path[j + 1] !== ']') throw new PathError(`Unclosed ["…"] in path "${path}"`);
        push(key);
        i = j + 2;
      } else {
        if (close < 0) throw new PathError(`Unclosed [ in path "${path}"`);
        const inner = path.slice(i + 1, close);
        if (!/^\d{1,6}$/.test(inner)) throw new PathError(`"[${inner}]" is not a list position in path "${path}"`);
        push(Number(inner));
        i = close + 1;
      }
      if (i < n && path[i] === '.') {
        i += 1;
        if (i >= n) throw new PathError(`Path "${path}" ends with a dot`);
      } else if (i < n && path[i] !== '[') throw new PathError(`Unexpected "${path[i]}" in path "${path}"`);
      continue;
    }
    let j = i;
    while (j < n && path[j] !== '.' && path[j] !== '[') {
      if (path[j] === ']' || path[j] === '"') throw new PathError(`Unexpected "${path[j]}" in path "${path}"`);
      j += 1;
    }
    const key = path.slice(i, j);
    if (!key) throw new PathError(`Empty part in path "${path}"`);
    push(key);
    i = j;
    if (i < n && path[i] === '.') {
      i += 1;
      if (i >= n) throw new PathError(`Path "${path}" ends with a dot`);
    }
  }
  return out;
}

/** Inverse of {@link parsePath}. */
export function formatPath(segments: Segment[]): string {
  let out = '';
  for (const s of segments) {
    if (typeof s === 'number') out += `[${s}]`;
    else if (s === '' || /[.[\]"]/.test(s)) out += `["${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
    else out += out ? `.${s}` : s;
  }
  return out;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Follows already-parsed segments through own properties only. Never throws. */
export function walk(value: unknown, segments: Segment[]): unknown {
  let cur = value;
  for (const s of segments) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof s === 'number') {
      if (Array.isArray(cur)) cur = s < cur.length ? cur[s] : undefined;
      else if (isObj(cur) && own(cur, String(s))) cur = cur[String(s)];
      else return undefined;
    } else {
      if (FORBIDDEN_KEYS.has(s) || !isObj(cur) || !own(cur, s)) return undefined;
      cur = cur[s];
    }
  }
  return cur;
}

const pathCache = new Map<string, Segment[] | null>();

/** Reads a path expression; an invalid path simply reads as undefined. */
export function readPath(value: unknown, path: string): unknown {
  let segs = pathCache.get(path);
  if (segs === undefined) {
    try {
      segs = parsePath(path);
    } catch {
      segs = null;
    }
    if (pathCache.size > 2000) pathCache.clear();
    pathCache.set(path, segs);
  }
  return segs ? walk(value, segs) : undefined;
}

// ------------------------------------------------------------------ transforms

const clip = (v: string, n: number) => (v.length > n ? v.slice(0, n) : v);

/** Text of a scalar (strings, finite numbers, booleans); '' for everything else. Control characters become spaces. */
export function scalar(v: unknown): string {
  if (typeof v === 'string') {
    // eslint-disable-next-line no-control-regex
    return clip(v, CUSTOM_LIMITS.maxStringLength).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  }
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return '';
}

/**
 * Number from anything a store might send: 1250.5, "1,250.50", "EGP 1250",
 * "١٬٢٥٠٫٥٠ ج.م", "1.250,50". Returns null when the text is not one number.
 */
export function parseLooseNumber(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  if (typeof input !== 'string' || input.length > 60) return null;
  const s = toLatinDigits(input).replace(/٫/g, '.').replace(/٬/g, ',');
  const m = /\d(?:[\d.,   ']*\d)?/.exec(s);
  if (!m) return null;
  const before = s.slice(0, m.index);
  const after = s.slice(m.index + m[0].length);
  if (/\d/.test(after)) return null; // "2 x 300", "12 شارع 9" — not a single number
  const negative = /[-−]\s*[^\d]*$/.test(before) || /^\s*[-−]/.test(after);
  let t = m[0].replace(/[   ']/g, '');
  const commas = (t.match(/,/g) ?? []).length;
  const dots = (t.match(/\./g) ?? []).length;
  const grouped = (x: string, sep: string) => {
    const parts = x.split(sep);
    return parts[0].length >= 1 && parts[0].length <= 3 && parts.slice(1).every((p) => p.length === 3);
  };
  if (commas && dots) {
    const dec = t.lastIndexOf(',') > t.lastIndexOf('.') ? ',' : '.';
    const tho = dec === ',' ? '.' : ',';
    if (t.split(dec).length !== 2) return null;
    const [whole, frac] = t.split(dec);
    if (!grouped(whole, tho)) return null;
    t = `${whole.split(tho).join('')}.${frac}`;
  } else if (commas) {
    const frac = t.slice(t.lastIndexOf(',') + 1);
    if (commas === 1 && frac.length !== 3) t = t.replace(',', '.');
    else if (grouped(t, ',')) t = t.split(',').join('');
    else return null;
  } else if (dots > 1) {
    if (!grouped(t, '.')) return null;
    t = t.split('.').join('');
  }
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

const ARABIC_FOLD: Array<[RegExp, string]> = [
  [/[ً-ْـ]/g, ''],
  [/[أإآٱ]/g, 'ا'],
  [/ى/g, 'ي'],
  [/ة/g, 'ه'],
  [/ؤ/g, 'و'],
  [/ئ/g, 'ي'],
];

/** Lower-case, Arabic-folded, Latin digits, every run of non letters/digits → one space. */
export function normalizeValue(v: string): string {
  let s = toLatinDigits(v).toLowerCase();
  for (const [re, to] of ARABIC_FOLD) s = s.replace(re, to);
  return s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const equalsAny = (candidate: string, values: string[]) => {
  const c = normalizeValue(candidate);
  return !!c && values.some((v) => normalizeValue(v) === c);
};

/** Equality, or the value appearing as whole words inside the candidate ("order.cancelled" ∋ "cancelled"). */
const containsAny = (candidate: string, values: string[]) => {
  const c = normalizeValue(candidate);
  if (!c) return false;
  return values.some((v) => {
    const n = normalizeValue(v);
    return !!n && (n === c || ` ${c} `.includes(` ${n} `));
  });
};

const COD_HINT = /(^| )cod( |$)|cash on delivery|cashondelivery|الدفع عند الاستلام|عند الاستلام/;

function resolveField(order: unknown, rule: FieldRule | undefined, defaultSep: string): string {
  if (!rule) return '';
  const sep = rule.sep ?? defaultSep;
  for (const alt of rule.from) {
    const parts: string[] = [];
    for (const p of alt) {
      const v = scalar(readPath(order, p));
      // "Cairo, Cairo" → "Cairo"
      if (v && !parts.some((x) => x.toLowerCase() === v.toLowerCase())) parts.push(v);
    }
    if (parts.length) return parts.join(sep);
  }
  return rule.default ?? '';
}

function firstOf(order: unknown, paths: string[]): string {
  for (const p of paths) {
    const v = scalar(readPath(order, p));
    if (v) return v;
  }
  return '';
}

// ------------------------------------------------------------------ batch / classify

export interface ExtractedOrders {
  orders: unknown[];
  /** True when the body (or the mapped root) was a list. */
  batch: boolean;
  /** Entries dropped because the list was longer than the limit. */
  overflow: number;
}

/** The order object(s) in a request body, following the mapping's root. */
export function extractOrders(body: unknown, mapping: Pick<CustomMapping, 'root'>): ExtractedOrders {
  const at = mapping.root ? readPath(body, mapping.root) : body;
  if (Array.isArray(at)) {
    const max = CUSTOM_LIMITS.maxBatch;
    return { orders: at.slice(0, max), batch: true, overflow: Math.max(0, at.length - max) };
  }
  if (isObj(at)) return { orders: [at], batch: false, overflow: 0 };
  return { orders: [], batch: false, overflow: 0 };
}

export interface CustomEvent {
  kind: 'create' | 'cancel' | 'ignore';
  /** The merchant's id, or a stable `auto:<hash>` of the payload when none is mapped. */
  externalId: string;
  /** True when externalId was derived from the payload. */
  autoId: boolean;
  /** The merchant's own order number (falls back to the id). */
  reference: string | null;
  reason?: string;
}

function stableStringify(v: unknown, depth = 0): string {
  if (depth > CUSTOM_LIMITS.maxDepth) return '"…"';
  if (Array.isArray(v)) return `[${v.slice(0, 500).map((x) => stableStringify(x, depth + 1)).join(',')}]`;
  if (isObj(v)) {
    const keys = Object.keys(v).sort().slice(0, 500);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(v[k], depth + 1)}`).join(',')}}`;
  }
  return typeof v === 'string' ? JSON.stringify(clip(v, CUSTOM_LIMITS.maxStringLength)) : JSON.stringify(v ?? null) ?? 'null';
}

export const autoExternalId = (order: unknown) => `auto:${createHash('sha256').update(stableStringify(order)).digest('hex').slice(0, 40)}`;

/** Decides what an incoming payload means: a new order, a cancellation, or something to ignore. */
export function classifyCustom(order: unknown, mapping: CustomMapping): CustomEvent {
  if (!isObj(order)) return { kind: 'ignore', externalId: '', autoId: false, reference: null, reason: 'The payload is not a JSON object' };
  const mappedId = clip(resolveField(order, mapping.fields.externalId, '-'), 100);
  const mappedRef = clip(resolveField(order, mapping.fields.reference, '-'), 100);
  const externalId = mappedId || mappedRef || autoExternalId(order);
  const autoId = !mappedId && !mappedRef;
  const reference = mappedRef || mappedId || null;
  const base = { externalId, autoId, reference };
  if (mapping.cancel?.from.length) {
    const hit = mapping.cancel.from.map((p) => scalar(readPath(order, p))).some((v) => containsAny(v, mapping.cancel!.values));
    if (hit) return { kind: 'cancel', ...base };
  }
  if (mapping.onlyWhen?.from.length && mapping.onlyWhen.values.length) {
    const seen = mapping.onlyWhen.from.map((p) => scalar(readPath(order, p))).filter(Boolean);
    if (!seen.some((v) => equalsAny(v, mapping.onlyWhen!.values))) {
      return { kind: 'ignore', ...base, reason: seen.length ? `Status "${clip(seen[0], 60)}" is not in the list of statuses to import` : 'The status field is empty' };
    }
  }
  return { kind: 'create', ...base };
}

// ------------------------------------------------------------------ map

export interface CustomMapContext {
  brandId: string;
  connectionId: string;
  /** The connection's display name. */
  shopDomain: string;
  settings: ConnectorSettings;
}

const CURRENCY_EGP = new Set(['egp', 'le', 'l e', 'e£', 'ج م', 'جم', 'جنيه', 'جنيه مصري', 'جنيها', 'egyptian pound']);

function paymentIsCod(order: unknown, rule: PaymentRule, settings: ConnectorSettings): boolean {
  const seen = rule.from.map((p) => scalar(readPath(order, p))).filter(Boolean);
  if (!seen.length) return rule.otherwise === 'COD';
  if (seen.some((v) => equalsAny(v, rule.prepaidValues))) return false;
  if (seen.some((v) => equalsAny(v, rule.codValues) || equalsAny(v, settings.codGateways))) return true;
  if (seen.some((v) => COD_HINT.test(normalizeValue(v)))) return true;
  return rule.otherwise === 'COD';
}

function phoneFrom(order: unknown, rule: FieldRule | undefined): { phone: string | null; raw: string } {
  let raw = '';
  if (!rule) return { phone: null, raw };
  for (const alt of rule.from) {
    const parts = alt.map((p) => scalar(readPath(order, p))).filter(Boolean);
    if (!parts.length) continue;
    // The joined value first (country code + number), then each part on its own.
    for (const candidate of [parts.join(rule.sep ?? ''), ...parts]) {
      const p = normalizeEgyptPhone(candidate);
      if (p) return { phone: p, raw: candidate };
    }
    raw ||= parts.join(rule.sep ?? '');
  }
  if (rule.default) {
    const p = normalizeEgyptPhone(rule.default);
    if (p) return { phone: p, raw: rule.default };
  }
  return { phone: null, raw };
}

const positiveInt = (v: string, fallback: number, max: number) => {
  const n = parseLooseNumber(v);
  return n === null || n < 1 ? fallback : Math.min(max, Math.round(n));
};

/**
 * Turns one order object into a GoTurtle order using the mapping.
 * Throws {@link MappingError} (INVALID_PAYLOAD, UNSUPPORTED_CURRENCY, NO_RECIPIENT, INVALID_PHONE,
 * NO_SHIPPING_ADDRESS, INVALID_AMOUNT, INVALID_WEIGHT) when it cannot become a shipment.
 */
export function mapCustomOrder(order: unknown, mapping: CustomMapping, ctx: CustomMapContext): CreateOrderInput {
  if (!isObj(order)) throw new MappingError('INVALID_PAYLOAD', 'The order is not a JSON object');
  const f = mapping.fields;

  const currency = resolveField(order, f.currency, ' ');
  if (currency && !CURRENCY_EGP.has(normalizeValue(currency))) {
    throw new MappingError('UNSUPPORTED_CURRENCY', `Orders in ${clip(currency.toUpperCase(), 12)} are not supported (EGP only)`);
  }

  const name = resolveField(order, f.name, ' ').replace(/\s+/g, ' ');
  if (name.length < 2) throw new MappingError('NO_RECIPIENT', 'The order has no recipient name');

  const { phone, raw: rawPhone } = phoneFrom(order, f.phone);
  if (!phone) {
    throw new MappingError('INVALID_PHONE', rawPhone ? `Recipient phone ${clip(rawPhone, 40)} is not a valid Egyptian mobile number` : 'The order has no recipient phone number');
  }
  const alt = phoneFrom(order, f.altPhone).phone;

  const street = resolveField(order, f.addressLine, ', ');
  const city = resolveField(order, f.city, ', ');
  if (street.length < 3) throw new MappingError('NO_SHIPPING_ADDRESS', 'The order has no shipping address');
  const line = city && !normalizeValue(street).includes(normalizeValue(city)) ? `${street}, ${city}` : street;
  if (line.length < 5) throw new MappingError('NO_SHIPPING_ADDRESS', 'The shipping address is too short');

  const cod = paymentIsCod(order, mapping.payment, ctx.settings);
  const rawAmount = resolveField(order, f.amount, ' ');
  let amountCents = 0;
  if (!rawAmount) {
    if (cod) throw new MappingError('INVALID_AMOUNT', 'The order has no amount to collect');
  } else {
    const n = parseLooseNumber(rawAmount);
    if (n === null || n < 0) throw new MappingError('INVALID_AMOUNT', `"${clip(rawAmount, 40)}" is not a valid amount`);
    amountCents = mapping.amountUnit === 'PIASTERS' ? Math.round(n) : egpToCents(n);
    if (amountCents > CUSTOM_LIMITS.maxAmountCents) {
      throw new MappingError('INVALID_AMOUNT', `Amount ${clip(rawAmount, 40)} is above the 100,000 EGP limit — check whether the amount is in pounds or piasters`);
    }
  }

  // Line items → description, pieces and weight.
  let description = '';
  let itemsCount = 0;
  let itemsWeight = 0;
  if (mapping.items) {
    const list = readPath(order, mapping.items.path);
    if (Array.isArray(list)) {
      const lines: string[] = [];
      for (const it of list.slice(0, CUSTOM_LIMITS.maxItems)) {
        if (!isObj(it)) continue;
        const qty = positiveInt(firstOf(it, mapping.items.quantity), 1, 10_000);
        const itemName = firstOf(it, mapping.items.name);
        const w = parseLooseNumber(firstOf(it, mapping.items.weight));
        itemsCount += qty;
        if (w !== null && w > 0) itemsWeight += w * qty;
        if (itemName) lines.push(`${qty}× ${clip(itemName, 120)}`);
      }
      description = lines.join(', ');
    }
  }
  if (!description) description = resolveField(order, f.description, ', ');
  const mappedCount = resolveField(order, f.itemsCount, ' ');
  if (mappedCount) itemsCount = positiveInt(mappedCount, itemsCount || 1, 10_000);
  itemsCount = Math.max(1, Math.min(10_000, itemsCount));

  const toGrams = (n: number) => (mapping.weightUnit === 'G' ? n : n * 1000);
  const rawWeight = resolveField(order, f.weight, ' ');
  const mappedWeight = rawWeight ? parseLooseNumber(rawWeight) : null;
  let weightGrams = ctx.settings.defaultWeightGrams;
  if (mappedWeight !== null && mappedWeight > 0) weightGrams = toGrams(mappedWeight);
  else if (itemsWeight > 0) weightGrams = toGrams(itemsWeight);
  weightGrams = Math.max(1, Math.round(weightGrams));
  if (weightGrams > CUSTOM_LIMITS.maxWeightGrams) {
    throw new MappingError('INVALID_WEIGHT', `Weight ${Math.round(weightGrams / 100) / 10} kg is above the 100 kg limit — check whether the weight is in kg or grams`);
  }

  const lat = parseLooseNumber(resolveField(order, f.lat, ' '));
  const lng = parseLooseNumber(resolveField(order, f.lng, ' '));
  const hasPoint = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

  const event = classifyCustom(order, mapping);
  const opt = (key: FieldKey, max: number) => {
    const v = resolveField(order, f[key], ', ');
    return v ? clip(v, max) : null;
  };
  return {
    brandId: ctx.brandId,
    brandReference: event.reference,
    source: 'CUSTOM',
    serviceLevel: ctx.settings.defaultServiceLevel,
    recipient: { name: clip(name, 150), phone, altPhone: alt && alt !== phone ? alt : null },
    address: {
      line: clip(line, 500),
      building: opt('building', 50),
      floor: opt('floor', 20),
      apartment: opt('apartment', 20),
      landmark: opt('landmark', 200),
      lat: hasPoint ? lat : null,
      lng: hasPoint ? lng : null,
    },
    package: { description: description ? clip(description, 500) : null, itemsCount, weightGrams, declaredValueCents: amountCents },
    paymentMethod: cod ? 'COD' : 'PREPAID',
    codAmountCents: cod ? amountCents : 0,
    pickupLocationId: ctx.settings.pickupLocationId,
    notes: opt('notes', 1000),
    externalId: event.externalId,
    tags: ['custom'],
    metadata: { integration: { provider: 'CUSTOM', connectionId: ctx.connectionId, shopDomain: ctx.shopDomain, orderId: event.autoId ? null : event.externalId, orderName: event.reference } },
  };
}

// ------------------------------------------------------------------ validation

export interface MappingIssue {
  /** e.g. `fields.phone`, `items.path`, `payment.codValues`. */
  field: string;
  code: 'INVALID' | 'INVALID_PATH' | 'REQUIRED' | 'TOO_MANY';
  message: string;
}

export class MappingConfigError extends Error {
  constructor(public readonly issues: MappingIssue[]) {
    super(issues.map((i) => `${i.field}: ${i.message}`).join('; '));
  }
}

/**
 * Validates and normalises an untrusted mapping (from the editor or the DB).
 * `complete: true` also requires the fields without which no order can be mapped.
 * Unknown keys are dropped; nothing from the input object is kept by reference.
 */
export function parseMapping(raw: unknown, opts: { complete?: boolean } = {}): CustomMapping {
  const issues: MappingIssue[] = [];
  const bad = (field: string, code: MappingIssue['code'], message: string) => void issues.push({ field, code, message });
  if (!isObj(raw)) throw new MappingConfigError([{ field: 'mapping', code: 'INVALID', message: 'The mapping must be an object' }]);
  const L = CUSTOM_LIMITS;

  const path = (v: unknown, field: string, allowEmpty = false): string | null => {
    if (typeof v !== 'string') {
      bad(field, 'INVALID_PATH', 'A path must be text');
      return null;
    }
    const p = v.trim();
    if (!p && allowEmpty) return '';
    if (!p) {
      bad(field, 'INVALID_PATH', 'A path cannot be empty');
      return null;
    }
    try {
      parsePath(p);
      return p;
    } catch (err) {
      bad(field, 'INVALID_PATH', err instanceof PathError ? err.message : 'Invalid path');
      return null;
    }
  };
  const paths = (v: unknown, field: string, max: number = L.maxPathsPerAlternative): string[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      bad(field, 'INVALID', 'Expected a list of paths');
      return [];
    }
    if (v.length > max) bad(field, 'TOO_MANY', `At most ${max} paths`);
    return v.slice(0, max).map((p, i) => path(p, `${field}[${i}]`)).filter((p): p is string => p !== null);
  };
  const values = (v: unknown, field: string): string[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      bad(field, 'INVALID', 'Expected a list of values');
      return [];
    }
    if (v.length > L.maxValues) bad(field, 'TOO_MANY', `At most ${L.maxValues} values`);
    const out: string[] = [];
    for (const x of v.slice(0, L.maxValues)) {
      const s = typeof x === 'string' ? x.trim() : typeof x === 'number' || typeof x === 'boolean' ? String(x) : '';
      if (!s) continue;
      if (s.length > L.maxValueLength) bad(field, 'INVALID', `Values are at most ${L.maxValueLength} characters`);
      else if (!out.includes(s)) out.push(s);
    }
    return out;
  };
  const text = (v: unknown, field: string, max: number): string | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (typeof v !== 'string') {
      bad(field, 'INVALID', 'Expected text');
      return undefined;
    }
    if (v.length > max) {
      bad(field, 'INVALID', `At most ${max} characters`);
      return undefined;
    }
    return v;
  };

  const fields: Partial<Record<FieldKey, FieldRule>> = {};
  const rawFields = isObj(raw.fields) ? raw.fields : {};
  for (const key of FIELD_KEYS) {
    if (!own(rawFields, key)) continue;
    const r = rawFields[key];
    if (r === null || r === undefined) continue;
    const at = `fields.${key}`;
    if (!isObj(r)) {
      bad(at, 'INVALID', 'Expected { from, sep?, default? }');
      continue;
    }
    const alts: string[][] = [];
    if (r.from !== undefined && !Array.isArray(r.from)) bad(`${at}.from`, 'INVALID', 'Expected a list');
    const list = Array.isArray(r.from) ? r.from : [];
    if (list.length > L.maxAlternatives) bad(`${at}.from`, 'TOO_MANY', `At most ${L.maxAlternatives} alternatives`);
    list.slice(0, L.maxAlternatives).forEach((a, i) => {
      // A bare string is shorthand for a single-path alternative.
      const ps = paths(typeof a === 'string' ? [a] : a, `${at}.from[${i}]`);
      if (ps.length) alts.push(ps);
    });
    const rule: FieldRule = { from: alts };
    // '' is a meaningful separator (country code + number), so it is kept.
    if (typeof r.sep === 'string' && r.sep.length <= 10) rule.sep = r.sep;
    else if (r.sep !== undefined && r.sep !== null) bad(`${at}.sep`, 'INVALID', 'The separator is at most 10 characters of text');
    const def = text(r.default, `${at}.default`, 500);
    if (def !== undefined) rule.default = def;
    if (rule.from.length || rule.default !== undefined) fields[key] = rule;
  }

  let items: ItemsRule | null = null;
  if (isObj(raw.items)) {
    const p = path(raw.items.path, 'items.path');
    if (p) items = { path: p, name: paths(raw.items.name, 'items.name'), quantity: paths(raw.items.quantity, 'items.quantity'), weight: paths(raw.items.weight, 'items.weight') };
  } else if (raw.items !== null && raw.items !== undefined) bad('items', 'INVALID', 'Expected { path, name, quantity, weight } or null');

  const rp = isObj(raw.payment) ? raw.payment : {};
  if (raw.payment !== undefined && raw.payment !== null && !isObj(raw.payment)) bad('payment', 'INVALID', 'Expected an object');
  const payment: PaymentRule = {
    from: paths(rp.from, 'payment.from'),
    codValues: rp.codValues === undefined ? [...DEFAULT_COD_VALUES] : values(rp.codValues, 'payment.codValues'),
    prepaidValues: rp.prepaidValues === undefined ? [...DEFAULT_PREPAID_VALUES] : values(rp.prepaidValues, 'payment.prepaidValues'),
    otherwise: rp.otherwise === 'PREPAID' ? 'PREPAID' : 'COD',
  };
  if (rp.otherwise !== undefined && rp.otherwise !== 'COD' && rp.otherwise !== 'PREPAID') bad('payment.otherwise', 'INVALID', 'Must be COD or PREPAID');

  const valueRule = (v: unknown, field: string, defaults: string[]): ValueRule | null => {
    if (v === null || v === undefined) return null;
    if (!isObj(v)) {
      bad(field, 'INVALID', 'Expected { from, values } or null');
      return null;
    }
    const from = paths(v.from, `${field}.from`);
    const vals = v.values === undefined ? [...defaults] : values(v.values, `${field}.values`);
    return from.length ? { from, values: vals } : null;
  };
  const cancel = valueRule(raw.cancel, 'cancel', DEFAULT_CANCEL_VALUES);
  const onlyWhen = valueRule(raw.onlyWhen, 'onlyWhen', []);
  if (onlyWhen && !onlyWhen.values.length) bad('onlyWhen.values', 'REQUIRED', 'List at least one status to import');

  if (raw.amountUnit !== undefined && raw.amountUnit !== 'EGP' && raw.amountUnit !== 'PIASTERS') bad('amountUnit', 'INVALID', 'Must be EGP or PIASTERS');
  if (raw.weightUnit !== undefined && raw.weightUnit !== 'KG' && raw.weightUnit !== 'G') bad('weightUnit', 'INVALID', 'Must be KG or G');
  const root = raw.root === undefined || raw.root === null ? '' : (path(raw.root, 'root', true) ?? '');

  const mapping: CustomMapping = {
    version: 1,
    root,
    fields,
    amountUnit: raw.amountUnit === 'PIASTERS' ? 'PIASTERS' : 'EGP',
    weightUnit: raw.weightUnit === 'G' ? 'G' : 'KG',
    items,
    payment,
    cancel,
    onlyWhen,
  };

  if (opts.complete) {
    for (const key of REQUIRED_FIELDS) {
      if (!fields[key]?.from.length) bad(`fields.${key}`, 'REQUIRED', 'Choose where this comes from in your order');
    }
    const canBeCod = payment.from.length > 0 || payment.otherwise === 'COD';
    if (canBeCod && !fields.amount?.from.length && fields.amount?.default === undefined) {
      bad('fields.amount', 'REQUIRED', 'Choose the order total — it is the amount collected on delivery');
    }
  }
  if (issues.length) throw new MappingConfigError(issues);
  return mapping;
}

// ------------------------------------------------------------------ path listing

export interface PathInfo {
  path: string;
  type: 'string' | 'number' | 'boolean' | 'null' | 'list' | 'object';
  /** Short text of the sample value (lists: "3 items"). */
  preview: string;
}

/**
 * Every leaf (and list) found in a sample, for the editor's dropdowns and the
 * auto-suggester. Lists of objects are explored through their first element.
 */
export function listPaths(sample: unknown, opts: { maxPaths?: number; maxDepth?: number } = {}): PathInfo[] {
  const maxPaths = opts.maxPaths ?? CUSTOM_LIMITS.maxListedPaths;
  const maxDepth = Math.min(opts.maxDepth ?? CUSTOM_LIMITS.maxDepth, CUSTOM_LIMITS.maxSegments);
  const out: PathInfo[] = [];
  const visit = (v: unknown, segs: Segment[]) => {
    if (out.length >= maxPaths) return;
    if (Array.isArray(v)) {
      if (segs.length) out.push({ path: formatPath(segs), type: 'list', preview: `${v.length} item${v.length === 1 ? '' : 's'}` });
      if (segs.length >= maxDepth) return;
      const objects = v.some(isObj);
      v.slice(0, objects ? 1 : 3).forEach((x, i) => visit(x, [...segs, i]));
      return;
    }
    if (isObj(v)) {
      if (segs.length >= maxDepth) return;
      for (const k of Object.keys(v).slice(0, CUSTOM_LIMITS.maxKeysPerObject)) {
        if (FORBIDDEN_KEYS.has(k) || k.length > 80) continue;
        visit(v[k], [...segs, k]);
        if (out.length >= maxPaths) return;
      }
      return;
    }
    if (!segs.length) return;
    const type: PathInfo['type'] = v === null || v === undefined ? 'null' : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string';
    out.push({ path: formatPath(segs), type, preview: clip(scalar(v), 80) });
  };
  visit(sample, []);
  return out;
}
