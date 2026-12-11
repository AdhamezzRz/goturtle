import { normalizeEgyptPhone } from '@goturtle/shared';
import {
  CUSTOM_LIMITS, DEFAULT_CANCEL_VALUES, emptyMapping, formatPath, listPaths, parseLooseNumber, parsePath, walk,
  type CustomMapping, type FieldKey, type FieldRule, type PathInfo, type Segment,
} from './custom-mapping';

/**
 * Auto-suggest: given one sample payload, propose a mapping by recognising
 * common field names (English and Arabic) and common shapes — WooCommerce-like
 * `billing` / `shipping`, Shopify-like `shipping_address`, flat form posts,
 * `customer.{name,phone}`, `items[]` / `line_items[]` / `products[]` …
 * Pure and bounded: it only looks at the paths {@link listPaths} returns.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Key → comparable token: lower-case, Arabic-folded, letters and digits only. */
export function normalizeKey(k: string): string {
  return k
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

const keys = (...k: string[]) => k.map(normalizeKey);

/** Synonyms per target, strongest first. */
const SYNONYMS = {
  name: keys('full_name', 'fullname', 'customer_name', 'recipient_name', 'receiver_name', 'recipient', 'receiver', 'client_name', 'buyer_name', 'contact_name', 'shipping_name', 'name',
    'الاسم بالكامل', 'الاسم كامل', 'اسم العميل', 'اسم المستلم', 'الاسم ثلاثي', 'الاسم الثلاثي', 'اسمك', 'الاسم', 'اسم'),
  firstName: keys('first_name', 'firstname', 'fname', 'given_name', 'الاسم الاول'),
  lastName: keys('last_name', 'lastname', 'lname', 'surname', 'family_name', 'اسم العائلة', 'الاسم الاخير'),
  phone: keys('phone', 'mobile', 'phone_number', 'mobile_number', 'telephone', 'tel', 'msisdn', 'cell', 'cellphone', 'customer_phone', 'recipient_phone', 'receiver_phone', 'contact_phone', 'whatsapp', 'contact',
    'رقم الموبايل', 'رقم الهاتف', 'رقم التليفون', 'رقم الجوال', 'رقم المحمول', 'الموبايل', 'موبايل', 'الهاتف', 'هاتف', 'التليفون', 'تليفون', 'الجوال', 'المحمول', 'رقم الواتساب', 'واتساب', 'رقم الواتس'),
  altPhone: keys('phone2', 'phone_2', 'alt_phone', 'altphone', 'phone_alt', 'alternative_phone', 'second_phone', 'secondary_phone', 'other_phone', 'mobile2', 'mobile_2',
    'رقم اخر', 'رقم تاني', 'موبايل تاني', 'رقم بديل', 'رقم موبايل اخر', 'رقم اضافي'),
  address: keys('address', 'address1', 'address_1', 'address_line', 'address_line1', 'address_line_1', 'addressline', 'addressline1', 'street', 'street_address', 'shipping_address', 'full_address', 'delivery_address', 'first_line', 'line1', 'line_1', 'formatted_address',
    'العنوان بالتفصيل', 'العنوان بالكامل', 'العنوان التفصيلي', 'عنوان التوصيل', 'عنوان الشحن', 'العنوان', 'عنوان', 'الشارع'),
  address2: keys('address2', 'address_2', 'address_line2', 'address_line_2', 'addressline2', 'second_line', 'line2', 'line_2'),
  area: keys('area', 'district', 'neighborhood', 'neighbourhood', 'zone', 'block', 'المنطقة', 'منطقه', 'الحي', 'حي'),
  city: keys('city', 'town', 'المدينة', 'مدينه'),
  governorate: keys('governorate', 'government', 'state', 'province', 'region', 'subdivision', 'المحافظة', 'محافظه'),
  building: keys('building', 'building_number', 'building_no', 'العمارة', 'رقم العمارة', 'عماره', 'المبنى'),
  floor: keys('floor', 'الدور', 'دور', 'الطابق'),
  apartment: keys('apartment', 'flat', 'apt', 'unit', 'الشقة', 'شقه', 'رقم الشقة'),
  landmark: keys('landmark', 'علامة مميزة', 'علامه مميزه', 'اقرب علامة', 'معلم'),
  lat: keys('lat', 'latitude'),
  lng: keys('lng', 'lon', 'long', 'longitude'),
  notes: keys('note', 'notes', 'customer_note', 'buyer_note', 'order_note', 'order_notes', 'comment', 'comments', 'instructions', 'delivery_notes', 'delivery_instructions', 'remarks',
    'ملاحظات', 'ملاحظة', 'ملاحظات الطلب', 'ملاحظات التوصيل', 'تعليق'),
  amount: keys('total', 'grand_total', 'total_price', 'order_total', 'total_amount', 'total_cost', 'amount', 'order_amount', 'cod_amount', 'cod', 'amount_due', 'price', 'final_price', 'net_total',
    'الاجمالي', 'اجمالي', 'اجمالي الطلب', 'المبلغ', 'المبلغ المطلوب', 'المطلوب', 'قيمة الطلب', 'السعر', 'سعر'),
  externalId: keys('id', 'order_id', 'orderid', 'entity_id', 'uuid', '_id', 'order_uuid', 'submission_id', 'response_id'),
  reference: keys('order_number', 'ordernumber', 'number', 'reference', 'ref', 'reference_id', 'increment_id', 'order_ref', 'order_reference', 'order_code', 'code', 'short_id', 'invoice_number', 'رقم الطلب', 'رقم الاوردر'),
  payment: keys('payment_method', 'paymentmethod', 'payment_type', 'payment', 'gateway', 'payment_gateway', 'payment_method_title', 'payment_status', 'paymentstatus', 'financial_status', 'is_paid', 'paid', 'طريقة الدفع', 'طريقه الدفع', 'الدفع'),
  status: keys('event', 'event_type', 'topic', 'action', 'status', 'order_status', 'state', 'slug', 'type', 'الحالة', 'حاله الطلب'),
  currency: keys('currency', 'currency_code', 'order_currency_code', 'العملة'),
  weight: keys('weight', 'total_weight', 'totalweight', 'weight_kg', 'weight_grams', 'grams', 'الوزن', 'وزن'),
  description: keys('description', 'product', 'product_name', 'item', 'item_name', 'items', 'products', 'order_details', 'details', 'content', 'contents', 'المنتج', 'المنتجات', 'اسم المنتج', 'الطلب', 'تفاصيل الطلب', 'وصف'),
  itemsCount: keys('quantity', 'qty', 'items_count', 'pieces', 'count', 'total_qty_ordered', 'الكمية', 'كميه', 'عدد القطع', 'العدد'),
  itemsArray: keys('items', 'line_items', 'lineitems', 'products', 'order_items', 'cart_items', 'cart', 'variants', 'order_lines', 'lines', 'المنتجات'),
  itemName: keys('name', 'title', 'product_name', 'productname', 'item_name', 'description', 'sku', 'اسم المنتج', 'المنتج'),
  itemQty: keys('quantity', 'qty', 'qty_ordered', 'count', 'amount', 'الكمية'),
  itemWeight: keys('weight', 'grams', 'weight_kg', 'الوزن'),
} as const;
type Target = keyof typeof SYNONYMS;

/** Leaf keys that only make sense together with their parent ("city.name", "total.amount", "status.slug"). */
const GENERIC_LEAF = new Set(keys('name', 'title', 'value', 'label', 'amount', 'slug', 'code', 'text', 'original', 'en', 'ar', 'type', 'method', 'kind'));
const SHIPPING_CTX = keys('shipping', 'shipping_address', 'shippingaddress', 'receiver', 'recipient', 'delivery', 'delivery_address', 'shipping_destination', 'shippingdestination', 'ship_to', 'shipto', 'destination');
const CUSTOMER_CTX = keys('customer', 'buyer', 'client', 'contact', 'contact_details', 'contactdetails', 'user', 'address');
const BILLING_CTX = keys('billing', 'billing_address', 'billingaddress', 'billing_info', 'billinginfo', 'default_address');
/** Wrappers that carry the order itself. */
const WRAPPER_CTX = keys('order', 'data', 'payload', 'body', 'record', 'fields', 'form', 'answers', 'submission', 'entry', 'resource', 'object', 'event');
/** Containers that never describe the recipient. */
const FOREIGN_CTX = keys('items', 'line_items', 'lineitems', 'products', 'product', 'cart', 'cart_items', 'variants', 'variant', 'store', 'shop', 'merchant', 'vendor', 'seller', 'company', 'payment', 'payment_method',
  'shipping_lines', 'shipping_method', 'carrier', 'courier', 'tax', 'taxes', 'tax_lines', 'discount', 'discounts', 'coupon', 'coupons', 'meta', 'meta_data', 'metadata', 'utm', 'refunds', 'fulfillments', 'activities',
  'image', 'images', 'category', 'categories', 'options', 'status', 'currency', 'user_agent', 'device', 'pickup', 'pickup_details', 'pickup_address', 'origin', 'warehouse', 'sender', 'from', 'created_by');

const PERSON_PARENTS = new Set([...SHIPPING_CTX, ...CUSTOMER_CTX, ...BILLING_CTX, ...WRAPPER_CTX]);
/** Money that is not the order total. */
const MONEY_FOREIGN = keys('shipping', 'shipping_lines', 'shipping_total', 'tax', 'taxes', 'tax_lines', 'discount', 'discounts', 'subtotal', 'refund', 'refunds', 'fee', 'fees', 'additional_fees', 'balance', 'balance_summary', 'paid', 'refunded', 'items', 'line_items', 'lineitems', 'products', 'cart');
/** Order states that are sometimes stored under "state" (which usually means governorate). */
const STATE_WORDS = new Set(keys('new', 'pending', 'processing', 'complete', 'completed', 'closed', 'open', 'canceled', 'cancelled', 'holded', 'on_hold', 'confirmed', 'paid', 'draft', 'approved', 'shipped', 'delivered'));

interface Leaf extends PathInfo {
  segs: Segment[];
  /** Normalised string keys from the root to the leaf (list positions skipped). */
  keyPath: string[];
  last: string;
  parent: string;
  /** Path of the object holding the leaf. */
  container: string;
  inList: boolean;
}

function toLeaf(p: PathInfo): Leaf | null {
  let segs: Segment[];
  try {
    segs = parsePath(p.path);
  } catch {
    return null;
  }
  const keyPath = segs.filter((s): s is string => typeof s === 'string').map(normalizeKey);
  const lastSeg = segs[segs.length - 1];
  return {
    ...p,
    segs,
    keyPath,
    last: typeof lastSeg === 'string' ? normalizeKey(lastSeg) : '',
    parent: keyPath.length > 1 ? keyPath[keyPath.length - (typeof lastSeg === 'string' ? 2 : 1)] : '',
    container: formatPath(segs.slice(0, -1)),
    inList: segs.some((s) => typeof s === 'number'),
  };
}

/** Unit suffixes merchants append to money and weight keys: "grand_total_piasters", "total_cents", "weight_g". */
const UNIT_SUFFIX: Partial<Record<Target, RegExp>> = {
  amount: /(?:in)?(?:piasters|piastres|piaster|piastre|cents|cent|egp)$/,
  weight: /(?:in)?(?:kgs|kg|grams|gram|gms|gm|g)$/,
  itemWeight: /(?:in)?(?:kgs|kg|grams|gram|gms|gm|g)$/,
};
/** A key or path that says the weight is in grams. */
const GRAMS_HINT = /gram|gm|جرام|[_.\-\s]g$|weightg$/;

const rank = (target: Target, key: string): number => {
  const list = SYNONYMS[target] as readonly string[];
  const i = list.indexOf(key);
  if (i >= 0) return 100 - Math.min(40, i);
  const suffix = UNIT_SUFFIX[target];
  if (suffix) {
    const bare = key.replace(suffix, '');
    const j = bare && bare !== key ? list.indexOf(bare) : -1;
    if (j >= 0) return 98 - Math.min(40, j);
  }
  return 0;
};

/** Context of a leaf: shipping beats root, root beats customer, customer beats billing; foreign containers are excluded. */
function contextScore(l: Leaf, skipLast = 1): number | null {
  const ctx = l.keyPath.slice(0, l.keyPath.length - skipLast);
  if (ctx.some((k) => FOREIGN_CTX.includes(k))) return null;
  if (ctx.some((k) => SHIPPING_CTX.includes(k))) return 40;
  if (ctx.some((k) => BILLING_CTX.includes(k))) return 5;
  if (ctx.some((k) => CUSTOMER_CTX.includes(k))) return 15;
  return 20 - Math.min(10, ctx.length * 3);
}

interface Scored {
  leaf: Leaf;
  score: number;
}

/** Leaves that look like `target`, best first. */
function candidates(leaves: Leaf[], target: Target, opts: { person?: boolean; allowLists?: boolean; shape?: (l: Leaf) => number | null } = {}): Scored[] {
  const out: Scored[] = [];
  for (const l of leaves) {
    if (l.type === 'list' || l.type === 'object') continue;
    if (l.inList && !opts.allowLists) continue;
    let base = rank(target, l.last);
    let skip = 1;
    // "city.name", "total.amount", "status.slug": a generic leaf is judged by the key that holds it.
    if (GENERIC_LEAF.has(l.last) && l.parent) {
      const viaParent = rank(target, l.parent);
      if (viaParent > 0) {
        if (viaParent - 5 >= base - 30) skip = 2;
        base = Math.max(viaParent - 5, base - 30);
      } else if (opts.person) {
        if (!PERSON_PARENTS.has(l.parent)) continue; // "store.name", "city.name" are not the recipient
      } else if (base) base -= 30;
    }
    if (!base) continue;
    let score = base;
    if (opts.person) {
      const ctx = contextScore(l, skip);
      if (ctx === null) continue;
      score += ctx;
    } else {
      score -= Math.min(15, (l.keyPath.length - skip) * 3);
    }
    if (opts.shape) {
      const s = opts.shape(l);
      if (s === null) continue;
      score += s;
    }
    out.push({ leaf: l, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

const phoneShape = (l: Leaf) => (l.type === 'null' || l.preview === '' ? -10 : normalizeEgyptPhone(l.preview) ? 40 : /\d{6,}/.test(l.preview.replace(/[\s()+-]/g, '')) ? 0 : null);
const numberShape = (l: Leaf) => (l.type === 'null' || l.preview === '' ? -10 : parseLooseNumber(l.preview) !== null ? 10 : null);
const textShape = (l: Leaf) => (l.type === 'boolean' ? null : 0);
/** A person's name: not "#1001", not a number, not an e-mail. */
const nameShape = (l: Leaf) => (l.type === 'boolean' || l.type === 'number' || /^[#\d\s._-]+$/.test(l.preview) || l.preview.includes('@') ? null : 0);
const placeShape = (l: Leaf) => (l.type === 'boolean' || STATE_WORDS.has(normalizeKey(l.preview)) ? null : 0);
/** Ids and totals of the order itself — not of the customer, an address, a line item, shipping or tax. */
const orderLevel = (extra: readonly string[]) => (l: Leaf) => {
  const ctx = l.keyPath.slice(0, -1);
  return ctx.some((k) => SHIPPING_CTX.includes(k) || CUSTOMER_CTX.includes(k) || BILLING_CTX.includes(k) || FOREIGN_CTX.includes(k) || extra.includes(k)) ? null : 0;
};
const both = (...shapes: Array<(l: Leaf) => number | null>) => (l: Leaf) => {
  let total = 0;
  for (const s of shapes) {
    const v = s(l);
    if (v === null) return null;
    total += v;
  }
  return total;
};

export interface Suggestion {
  mapping: CustomMapping;
  /** Fields the suggester filled, with a 0–100 confidence. */
  confidence: Partial<Record<FieldKey | 'items' | 'payment' | 'cancel', number>>;
  /** Required fields it could not find. */
  missing: FieldKey[];
  /** True when the sample is (or contains) a list of orders. */
  batch: boolean;
}

/** Looks for a list of orders wrapping the real payload ({ orders: [...] }, { data: [...] }, or a top-level list). */
function findRoot(sample: unknown): { root: string; order: unknown; batch: boolean } {
  if (Array.isArray(sample)) return { root: '', order: sample.find(isObj) ?? {}, batch: true };
  if (!isObj(sample)) return { root: '', order: {}, batch: false };
  const personFields = (o: unknown) => {
    const leaves = listPaths(o, { maxPaths: 120, maxDepth: 4 }).map(toLeaf).filter((l): l is Leaf => !!l);
    return (candidates(leaves, 'phone', { person: true, shape: phoneShape }).length ? 1 : 0)
      + (candidates(leaves, 'name', { person: true }).length || candidates(leaves, 'firstName', { person: true }).length ? 1 : 0)
      + (candidates(leaves, 'address', { person: true }).length ? 1 : 0);
  };
  // Only when the outer object itself has no recipient: otherwise the list is line items.
  const outerOwn = Object.fromEntries(Object.entries(sample).filter(([, v]) => !Array.isArray(v)));
  if (personFields(outerOwn) >= 2) return { root: '', order: sample, batch: false };
  const queue: Array<{ path: Segment[]; value: Obj }> = [{ path: [], value: sample }];
  for (let depth = 0; depth < 3 && queue.length; depth++) {
    const level = queue.splice(0, queue.length);
    for (const { path, value } of level) {
      for (const k of Object.keys(value).slice(0, 60)) {
        const v = value[k];
        if (Array.isArray(v) && v.length && isObj(v[0]) && personFields(v[0]) >= 2) return { root: formatPath([...path, k]), order: v[0], batch: true };
        if (isObj(v)) queue.push({ path: [...path, k], value: v });
      }
    }
  }
  return { root: '', order: sample, batch: false };
}

const moneyLevel = (l: Leaf) => (l.keyPath.slice(0, -1).some((k) => MONEY_FOREIGN.includes(k) || CUSTOMER_CTX.includes(k) || BILLING_CTX.includes(k)) ? null : 0);
const single = (c: Scored | undefined): FieldRule | undefined => (c ? { from: [[c.leaf.path]] } : undefined);
const pct = (score: number) => Math.max(1, Math.min(100, Math.round(score / 1.6)));

/** Proposes a mapping for a sample payload. Never throws; an unrecognisable sample yields an empty mapping. */
export function suggestMapping(sample: unknown): Suggestion {
  const { root, order, batch } = findRoot(sample);
  const mapping = emptyMapping();
  mapping.root = root;
  const confidence: Suggestion['confidence'] = {};
  const all = listPaths(order).map(toLeaf).filter((l): l is Leaf => !!l);
  const leaves = all.filter((l) => l.type !== 'list' && l.type !== 'object');
  const byContainer = (path: string, target: Target) => leaves.find((l) => l.container === path && rank(target, l.last) > 0);
  const set = (key: FieldKey, rule: FieldRule | undefined, score: number | undefined) => {
    if (!rule || !rule.from.length) return;
    mapping.fields[key] = rule;
    confidence[key] = pct(score ?? 0);
  };

  // --- recipient name: a full name, or first + last from the same block; best block first, others as fallbacks.
  {
    const alts: Array<{ paths: string[]; score: number }> = [];
    for (const c of candidates(leaves, 'name', { person: true, shape: nameShape })) alts.push({ paths: [c.leaf.path], score: c.score });
    for (const c of candidates(leaves, 'firstName', { person: true, shape: nameShape })) {
      const last = byContainer(c.leaf.container, 'lastName');
      alts.push({ paths: last ? [c.leaf.path, last.path] : [c.leaf.path], score: c.score + (last ? 2 : -20) });
    }
    alts.sort((a, b) => b.score - a.score);
    if (alts.length) set('name', { from: alts.slice(0, 4).map((a) => a.paths), sep: ' ' }, alts[0].score);
  }

  // --- phones: every phone-looking field, best first ("first non-empty and valid").
  {
    const alt = candidates(leaves, 'altPhone', { person: true, shape: phoneShape });
    const altPaths = new Set(alt.map((c) => c.leaf.path));
    const phones = candidates(leaves, 'phone', { person: true, shape: phoneShape }).filter((c) => !altPaths.has(c.leaf.path));
    if (phones.length) set('phone', { from: phones.slice(0, 4).map((c) => [c.leaf.path]), sep: '' }, phones[0].score);
    const second = alt[0] ?? phones.find((c, i) => i > 0 && c.leaf.preview && c.leaf.preview !== phones[0].leaf.preview && normalizeEgyptPhone(c.leaf.preview));
    if (second) set('altPhone', { from: [[second.leaf.path]], sep: '' }, second.score);
  }

  // --- address: street (+ second line) per block; city / area / governorate from the same blocks.
  {
    const streets = candidates(leaves, 'address', { person: true, shape: textShape });
    const lineAlts: string[][] = [];
    const cityAlts: string[][] = [];
    const seen = new Set<string>();
    for (const c of streets.slice(0, 4)) {
      const second = byContainer(c.leaf.container, 'address2');
      lineAlts.push(second ? [c.leaf.path, second.path] : [c.leaf.path]);
      if (seen.has(c.leaf.container)) continue;
      seen.add(c.leaf.container);
      const parts = (['area', 'city', 'governorate'] as const)
        .map((t) => leaves.find((l) => (l.container === c.leaf.container || (!!c.leaf.container && l.container.startsWith(`${c.leaf.container}.`))) && l.path !== c.leaf.path && placeShape(l) !== null && (rank(t, l.last) > 0 || (GENERIC_LEAF.has(l.last) && rank(t, l.parent) > 0))))
        .filter((l): l is Leaf => !!l)
        .map((l) => l.path);
      if (parts.length) cityAlts.push(parts);
    }
    if (lineAlts.length) set('addressLine', { from: lineAlts, sep: ', ' }, streets[0].score);
    if (!cityAlts.length) {
      const loose = (['area', 'city', 'governorate'] as const).map((t) => candidates(leaves, t, { person: true, shape: placeShape })[0]).filter(Boolean);
      if (loose.length) cityAlts.push(loose.map((c) => c.leaf.path));
    }
    if (cityAlts.length) set('city', { from: cityAlts, sep: ', ' }, 120);
    for (const key of ['building', 'floor', 'apartment', 'landmark'] as const) {
      const c = candidates(leaves, key, { person: true })[0];
      set(key, single(c), c?.score);
    }
    const lat = candidates(leaves, 'lat', { shape: numberShape })[0];
    const lng = lat ? leaves.find((l) => l.container === lat.leaf.container && rank('lng', l.last) > 0) : undefined;
    if (lat && lng) {
      set('lat', single(lat), lat.score);
      set('lng', { from: [[lng.path]] }, lat.score);
    }
  }

  // --- money
  {
    const amount = candidates(leaves, 'amount', { shape: both(numberShape, moneyLevel) })[0];
    set('amount', single(amount), amount?.score);
    if (amount && /cents|piast|قرش|قروش/.test(amount.leaf.path.toLowerCase())) mapping.amountUnit = 'PIASTERS';
    const currency = candidates(leaves, 'currency', { shape: textShape })[0];
    set('currency', single(currency), currency?.score);
    const pay = candidates(leaves, 'payment', {});
    if (pay.length) {
      mapping.payment.from = pay.slice(0, 2).map((c) => c.leaf.path);
      confidence.payment = pct(pay[0].score);
    }
  }

  // --- ids
  {
    const id = candidates(leaves, 'externalId', { shape: orderLevel([]) }).find((c) => c.leaf.preview !== '');
    set('externalId', single(id), id?.score);
    const ref = candidates(leaves, 'reference', { shape: orderLevel([]) }).find((c) => c.leaf.preview !== '' && c.leaf.path !== id?.leaf.path);
    set('reference', single(ref), ref?.score);
  }

  // --- event / status that can mean "cancelled"
  {
    const status = candidates(leaves, 'status', { shape: textShape }).filter((c) => c.leaf.keyPath.length <= 3);
    if (status.length) {
      mapping.cancel = { from: status.slice(0, 3).map((c) => c.leaf.path), values: [...DEFAULT_CANCEL_VALUES] };
      confidence.cancel = pct(status[0].score);
    }
  }

  // --- line items, or a flat description / quantity
  {
    const lists = all.filter((l) => l.type === 'list' && rank('itemsArray', l.last) > 0).sort((a, b) => a.keyPath.length - b.keyPath.length || rank('itemsArray', b.last) - rank('itemsArray', a.last));
    const list = lists.find((l) => {
      const v = walk(order, l.segs);
      return Array.isArray(v) && isObj(v[0]);
    });
    if (list) {
      const first = (walk(order, list.segs) as unknown[])[0];
      const inner = listPaths(first, { maxPaths: 150, maxDepth: 4 }).map(toLeaf).filter((l): l is Leaf => !!l && l.type !== 'list');
      const pick = (t: Target, shape?: (l: Leaf) => number | null) => candidates(inner, t, { allowLists: true, shape }).slice(0, 2).map((c) => c.leaf.path);
      mapping.items = { path: list.path, name: pick('itemName', textShape), quantity: pick('itemQty', numberShape), weight: pick('itemWeight', numberShape) };
      confidence.items = mapping.items.name.length ? 90 : 50;
    } else {
      const desc = candidates(leaves, 'description', { shape: textShape })[0];
      set('description', single(desc), desc?.score);
      const count = candidates(leaves, 'itemsCount', { shape: numberShape })[0];
      set('itemsCount', single(count), count?.score);
    }
    const weight = candidates(leaves, 'weight', { shape: numberShape })[0];
    if (weight) {
      set('weight', single(weight), weight.score);
      const n = parseLooseNumber(weight.leaf.preview) ?? 0;
      if (GRAMS_HINT.test(weight.leaf.path.toLowerCase()) || n >= 50) mapping.weightUnit = 'G';
    } else if (mapping.items?.weight.some((p) => GRAMS_HINT.test(p.toLowerCase()))) {
      mapping.weightUnit = 'G'; // e.g. Shopify-like line items carry `grams`
    }
    const notes = candidates(leaves, 'notes', { shape: textShape })[0];
    set('notes', single(notes), notes?.score);
  }

  const missing = (['name', 'phone', 'addressLine', 'amount'] as const).filter((k) => !mapping.fields[k]);
  return { mapping, confidence, missing: [...missing], batch };
}

// ------------------------------------------------------------------ presets

export interface CustomPreset {
  id: string;
  /**
   * `platform`: the order object's field names were checked against the platform's official
   * documentation. `template`: a generic starting point, not tied to any platform.
   */
  kind: 'platform' | 'template';
  label: { en: string; ar: string };
  note: { en: string; ar: string };
  /** Official page the shape was checked against (platform presets only). */
  docsUrl?: string;
  mapping: CustomMapping;
  /** Made-up sample in the same shape, for trying the preset. */
  sample: unknown;
}

const preset = (m: Partial<CustomMapping>): CustomMapping => ({ ...emptyMapping(), ...m });
const cancelOn = (...from: string[]) => ({ from, values: [...DEFAULT_CANCEL_VALUES] });

const MAGENTO_SHIP = 'extension_attributes.shipping_assignments[0].shipping.address';
const WIX = 'actionEvent.body.order';

export const CUSTOM_PRESETS: CustomPreset[] = [
  {
    id: 'flat-form',
    kind: 'template',
    label: { en: 'Simple form / landing page', ar: 'فورم بسيط / صفحة هبوط' },
    note: {
      en: 'A generic starting point for flat payloads (one level of fields) such as a landing-page form or a Google Form forwarded by an automation tool. Adjust the field names to yours.',
      ar: 'بداية عامة للبيانات البسيطة (حقول في مستوى واحد) زي فورم صفحة هبوط أو جوجل فورم متبعت من أداة أتمتة. عدّل أسماء الحقول على اللي عندك.',
    },
    mapping: preset({
      fields: {
        externalId: { from: [['order_id']] },
        name: { from: [['name']], sep: ' ' },
        phone: { from: [['phone']], sep: '' },
        altPhone: { from: [['phone2']], sep: '' },
        addressLine: { from: [['address']], sep: ', ' },
        city: { from: [['area', 'city']], sep: ', ' },
        amount: { from: [['total']] },
        description: { from: [['product']] },
        itemsCount: { from: [['quantity']] },
        notes: { from: [['notes']] },
      },
    }),
    sample: { order_id: 'F-1042', name: 'منى السيد', phone: '01012345678', phone2: '', address: '١٢ شارع مكرم عبيد', area: 'مدينة نصر', city: 'القاهرة', product: 'طقم كاسات', quantity: 2, total: '450', notes: 'الاتصال قبل التوصيل' },
  },
  {
    id: 'nested-order',
    kind: 'template',
    label: { en: 'Custom website (nested order)', ar: 'موقع خاص (طلب متفرّع)' },
    note: {
      en: 'A generic starting point for a custom-built store that sends an event with the order, its customer, shipping address and items. Adjust the paths to yours.',
      ar: 'بداية عامة لمتجر مبني خصوصي بيبعت حدث فيه الطلب والعميل وعنوان الشحن والمنتجات. عدّل المسارات على اللي عندك.',
    },
    mapping: preset({
      fields: {
        externalId: { from: [['order.id']] },
        reference: { from: [['order.number']] },
        name: { from: [['order.shipping_address.name'], ['order.customer.name']], sep: ' ' },
        phone: { from: [['order.shipping_address.phone'], ['order.customer.phone']], sep: '' },
        addressLine: { from: [['order.shipping_address.street', 'order.shipping_address.building']], sep: ', ' },
        city: { from: [['order.shipping_address.area', 'order.shipping_address.city']], sep: ', ' },
        amount: { from: [['order.total']] },
        currency: { from: [['order.currency']] },
        notes: { from: [['order.notes']] },
      },
      items: { path: 'order.items', name: ['name'], quantity: ['quantity'], weight: ['weight'] },
      payment: { from: ['order.payment_method'], codValues: ['cod', 'cash'], prepaidValues: ['card', 'paid', 'online'], otherwise: 'COD' },
      cancel: cancelOn('event', 'order.status'),
    }),
    sample: {
      event: 'order.created',
      order: {
        id: 58231, number: 'A-1042', status: 'confirmed', currency: 'EGP', total: 1250.5, payment_method: 'cod', notes: 'Call before delivery',
        customer: { name: 'Omar Khaled', phone: '+20 100 123 4567', email: 'omar@example.com' },
        shipping_address: { name: 'Omar Khaled', phone: '01001234567', street: '8 Abbas El Akkad St', building: 'Bldg 8, floor 3', area: 'Nasr City', city: 'Cairo' },
        items: [{ name: 'Linen shirt', quantity: 2, weight: 0.4 }, { name: 'Cap', quantity: 1, weight: 0.2 }],
      },
    },
  },
  {
    id: 'magento2-order',
    kind: 'platform',
    label: { en: 'Magento 2 / Adobe Commerce order object', ar: 'طلب Magento 2 / Adobe Commerce' },
    note: {
      en: 'For the order object in the shape Magento\'s REST API returns it (GET /V1/orders/{id}). Magento Open Source does not post orders by itself — an extension or an automation tool has to send this object to the webhook URL. Weight follows your store\'s weight unit; switch the unit if your store uses grams.',
      ar: 'للطلب بنفس الشكل اللي بيرجّعه REST API بتاع ماجنتو (GET /V1/orders/{id}). ماجنتو المفتوح المصدر مبيبعتش الطلبات لوحده — لازم إضافة أو أداة أتمتة تبعت الطلب ده على رابط الويب هوك. الوزن على حسب وحدة الوزن في متجرك؛ غيّر الوحدة لو متجرك بيستخدم الجرام.',
    },
    docsUrl: 'https://developer.adobe.com/commerce/webapi/rest/tutorials/orders/order-create-order/',
    mapping: preset({
      fields: {
        externalId: { from: [['entity_id']] },
        reference: { from: [['increment_id']] },
        name: { from: [[`${MAGENTO_SHIP}.firstname`, `${MAGENTO_SHIP}.lastname`], ['billing_address.firstname', 'billing_address.lastname'], ['customer_firstname', 'customer_lastname']], sep: ' ' },
        phone: { from: [[`${MAGENTO_SHIP}.telephone`], ['billing_address.telephone']], sep: '' },
        addressLine: { from: [[`${MAGENTO_SHIP}.street[0]`, `${MAGENTO_SHIP}.street[1]`], ['billing_address.street[0]', 'billing_address.street[1]']], sep: ', ' },
        city: { from: [[`${MAGENTO_SHIP}.city`, `${MAGENTO_SHIP}.region`], ['billing_address.city', 'billing_address.region']], sep: ', ' },
        amount: { from: [['grand_total']] },
        currency: { from: [['order_currency_code']] },
      },
      items: { path: 'items', name: ['name'], quantity: ['qty_ordered'], weight: ['weight'] },
      payment: { from: ['payment.method'], codValues: ['cashondelivery', 'cod'], prepaidValues: [], otherwise: 'PREPAID' },
      cancel: cancelOn('state', 'status'),
    }),
    sample: {
      entity_id: 3, increment_id: '000000003', state: 'new', status: 'pending', order_currency_code: 'EGP', grand_total: 1650, weight: 2, total_qty_ordered: 4,
      customer_firstname: 'Salma', customer_lastname: 'Adel', customer_email: 'salma@example.com',
      items: [{ name: 'Radiant Tee-M-Orange', sku: 'WS12-M-Orange', qty_ordered: 1, weight: 1, price: 220, product_type: 'simple' }],
      billing_address: { address_type: 'billing', firstname: 'Salma', lastname: 'Adel', street: ['45 El Nozha St'], city: 'Heliopolis', region: 'Cairo', country_id: 'EG', postcode: '11341', telephone: '01112345678' },
      payment: { method: 'cashondelivery', amount_ordered: 1650 },
      extension_attributes: {
        shipping_assignments: [{ shipping: { method: 'tablerate_bestway', address: { address_type: 'shipping', firstname: 'Salma', lastname: 'Adel', street: ['45 El Nozha St', 'Floor 2'], city: 'Heliopolis', region: 'Cairo', country_id: 'EG', postcode: '11341', telephone: '01112345678' } } }],
      },
    },
  },
  {
    id: 'wix-ecom-order',
    kind: 'platform',
    label: { en: 'Wix eCommerce order event', ar: 'حدث طلب Wix eCommerce' },
    note: {
      en: 'For the Wix eCommerce order event body (the order sits under actionEvent.body.order). Use it when an automation or middleware forwards that JSON to the webhook URL. Orders that are not fully paid are treated as cash on delivery for the whole total.',
      ar: 'لبيانات حدث الطلب في Wix eCommerce (الطلب موجود تحت actionEvent.body.order). استخدمه لما أتمتة أو وسيط يبعت نفس الـ JSON على رابط الويب هوك. الطلبات اللي مش مدفوعة بالكامل بتتحسب دفع عند الاستلام بالإجمالي كله.',
    },
    docsUrl: 'https://dev.wix.com/docs/rest/business-solutions/e-commerce/orders/order-approved',
    mapping: preset({
      fields: {
        externalId: { from: [[`${WIX}.id`]] },
        reference: { from: [[`${WIX}.number`]] },
        name: { from: [[`${WIX}.shippingInfo.logistics.shippingDestination.contactDetails.firstName`, `${WIX}.shippingInfo.logistics.shippingDestination.contactDetails.lastName`], [`${WIX}.billingInfo.contactDetails.firstName`, `${WIX}.billingInfo.contactDetails.lastName`]], sep: ' ' },
        phone: { from: [[`${WIX}.shippingInfo.logistics.shippingDestination.contactDetails.phone`], [`${WIX}.billingInfo.contactDetails.phone`]], sep: '' },
        addressLine: { from: [[`${WIX}.shippingInfo.logistics.shippingDestination.address.addressLine`, `${WIX}.shippingInfo.logistics.shippingDestination.address.addressLine2`], [`${WIX}.billingInfo.address.addressLine`, `${WIX}.billingInfo.address.addressLine2`]], sep: ', ' },
        city: { from: [[`${WIX}.shippingInfo.logistics.shippingDestination.address.city`], [`${WIX}.billingInfo.address.city`]], sep: ', ' },
        amount: { from: [[`${WIX}.priceSummary.total.amount`]] },
        currency: { from: [[`${WIX}.currency`]] },
        notes: { from: [[`${WIX}.buyerNote`], [`${WIX}.shippingInfo.logistics.instructions`]] },
      },
      items: { path: `${WIX}.lineItems`, name: ['productName.original'], quantity: ['quantity'], weight: [] },
      payment: { from: [`${WIX}.paymentStatus`], codValues: ['NOT_PAID', 'PENDING'], prepaidValues: ['PAID'], otherwise: 'COD' },
      cancel: cancelOn('slug', `${WIX}.status`),
    }),
    sample: {
      id: '162075ea-7271-411b-b555-de545e8e6f38', entityFqdn: 'wix.ecom.v1.order', slug: 'approved', entityId: 'e994ac9d-26b0-4f81-8047-00a2e964d6bf',
      actionEvent: {
        body: {
          order: {
            id: 'e994ac9d-26b0-4f81-8047-00a2e964d6bf', number: '10002', status: 'APPROVED', paymentStatus: 'NOT_PAID', currency: 'EGP', weightUnit: 'KG', buyerNote: 'Leave with the doorman',
            lineItems: [{ id: '00000000-0000-0000-0000-000000000001', productName: { original: 'Scented candle', translated: 'Scented candle' }, quantity: 2, price: { amount: '249.00', formattedAmount: 'EGP 249.00' } }],
            priceSummary: { subtotal: { amount: '498.00', formattedAmount: 'EGP 498.00' }, total: { amount: '548.00', formattedAmount: 'EGP 548.00' } },
            billingInfo: { address: { city: 'Giza', addressLine: '5 Tahrir St, Dokki', country: 'EG' }, contactDetails: { firstName: 'Nour', lastName: 'Hassan', phone: '01223456789' } },
            shippingInfo: { title: 'Standard', logistics: { instructions: '', shippingDestination: { address: { city: 'Giza', addressLine: '5 Tahrir St, Dokki', addressLine2: 'Apt 12', country: 'EG' }, contactDetails: { firstName: 'Nour', lastName: 'Hassan', phone: '01223456789' } } } },
          },
        },
      },
      eventTime: '2026-01-28T14:16:58.826Z',
    },
  },
];

export const presetById = (id: string) => CUSTOM_PRESETS.find((p) => p.id === id) ?? null;

/** Kept so the bound is visible where suggestions are produced. */
export const SUGGEST_MAX_PATHS = CUSTOM_LIMITS.maxListedPaths;
