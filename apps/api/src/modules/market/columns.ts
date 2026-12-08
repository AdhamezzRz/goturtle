import { HttpStatus } from '@nestjs/common';
import { DomainError } from '../../common/errors';
import { normAr } from './areas';
import type { Cell, Sheet } from './xlsx';

/**
 * Order-export columns: header aliases (the Arabic headers of the store export
 * we were given, plus common English / Shopify-style names) → canonical fields,
 * header-row detection, and value normalisation into one in-memory order record.
 * Nothing here is persisted: the analysis keeps aggregates only.
 */

export type OrderField =
  | 'orderNo' | 'createdAt' | 'governorate' | 'area' | 'status' | 'channel' | 'paymentMethod' | 'paymentStatus' | 'subtotal' | 'discount'
  | 'fee' | 'total' | 'deliveredAt' | 'cancelledAt' | 'late' | 'lateDays' | 'promisedAt' | 'position' | 'courier' | 'address' | 'city'
  | 'district' | 'notes';
export type OverdueField = 'orderNo' | 'attempts' | 'lastReason' | 'lateDays' | 'position' | 'courier';

export const ORDER_ALIASES: Record<OrderField, string[]> = {
  orderNo: ['رقم الطلب', 'رقم الاوردر', 'order', 'order number', 'order no', 'order id', 'order #', 'name', 'id', 'order name'],
  createdAt: ['التاريخ والوقت', 'تاريخ الطلب', 'التاريخ', 'created at', 'order date', 'date', 'created', 'placed at', 'processed at', 'order created at'],
  governorate: ['المحافظة', 'governorate', 'province', 'state', 'shipping province', 'shipping province name', 'shipping governorate', 'region'],
  area: ['المنطقة', 'area', 'zone', 'shipping area', 'shipping zone'],
  status: ['الحالة', 'حالة الطلب', 'status', 'order status', 'fulfillment status', 'state of order'],
  channel: ['القناة', 'channel', 'source', 'sales channel', 'source name'],
  paymentMethod: ['طريقة الدفع', 'payment method', 'payment gateway', 'gateway', 'payment', 'payment type'],
  paymentStatus: ['حالة الدفع', 'payment status', 'financial status'],
  subtotal: ['المنتجات', 'subtotal', 'products', 'items total'],
  discount: ['الخصم', 'discount', 'discount amount', 'discounts'],
  fee: ['التوصيل', 'مصاريف الشحن', 'shipping', 'delivery fee', 'shipping fee', 'shipping amount', 'delivery'],
  total: ['الإجمالي', 'الاجمالي', 'total', 'order total', 'amount', 'grand total', 'total amount'],
  deliveredAt: ['تاريخ التسليم', 'delivered at', 'delivery date', 'delivered on', 'fulfilled at'],
  cancelledAt: ['تاريخ الإلغاء', 'تاريخ الالغاء', 'cancelled at', 'canceled at', 'cancellation date'],
  late: ['متأخر الآن', 'متاخر', 'overdue', 'late', 'is late', 'overdue now'],
  lateDays: ['أيام التأخير', 'ايام التاخير', 'days late', 'days overdue', 'overdue days'],
  promisedAt: ['موعد التوصيل', 'promised date', 'due date', 'delivery due', 'promised delivery'],
  position: ['وضع الشحنة', 'shipment state', 'shipment status', 'parcel status', 'delivery status', 'parcel state'],
  courier: ['المندوب', 'courier', 'driver', 'rider', 'delivery agent', 'carrier'],
  address: ['العنوان', 'address', 'shipping address', 'address1', 'shipping address1', 'shipping street'],
  city: ['المدينة كما كتبت', 'المدينة', 'city', 'shipping city'],
  district: ['المنطقة كما كتبت', 'district', 'neighborhood', 'neighbourhood', 'address2', 'shipping address2'],
  notes: ['ملاحظات التوصيل', 'ملاحظات', 'notes', 'delivery notes', 'note', 'instructions', 'delivery instructions'],
};

export const OVERDUE_ALIASES: Record<OverdueField, string[]> = {
  orderNo: ORDER_ALIASES.orderNo,
  attempts: ['محاولات فاشلة', 'عدد المحاولات', 'failed attempts', 'attempts', 'delivery attempts'],
  lastReason: ['آخر سبب', 'السبب', 'last reason', 'reason', 'last attempt reason', 'failure reason'],
  lateDays: ORDER_ALIASES.lateDays,
  position: ORDER_ALIASES.position,
  courier: ORDER_ALIASES.courier,
};

/** Columns a sheet must have to be read as the orders sheet (plus one location column). */
export const REQUIRED_ORDER_FIELDS: OrderField[] = ['createdAt', 'status', 'total'];
const LOCATION_FIELDS: OrderField[] = ['governorate', 'area', 'address', 'city', 'district'];

export function normHeader(h: unknown): string {
  return normAr(h)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[؟?:*#_.\-/\\]+/g, (m) => (m.includes('#') ? ' #' : ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

const aliasIndex = <F extends string>(aliases: Record<F, string[]>) => {
  const map = new Map<string, F>();
  for (const [field, list] of Object.entries(aliases) as Array<[F, string[]]>) for (const a of list) if (!map.has(normHeader(a))) map.set(normHeader(a), field);
  return map;
};
const ORDER_INDEX = aliasIndex(ORDER_ALIASES);
const OVERDUE_INDEX = aliasIndex(OVERDUE_ALIASES);

function mapHeaders<F extends string>(row: Cell[], index: Map<string, F>): Map<F, number> {
  const out = new Map<F, number>();
  row.forEach((h, i) => {
    const f = index.get(normHeader(h));
    if (f && !out.has(f)) out.set(f, i);
  });
  return out;
}

export interface LocatedSheet<F extends string> {
  sheet: Sheet;
  headerRow: number;
  columns: Map<F, number>;
}

function bestHeader<F extends string>(sheet: Sheet, index: Map<string, F>): LocatedSheet<F> {
  let best: LocatedSheet<F> = { sheet, headerRow: 0, columns: new Map() };
  for (let r = 0; r < Math.min(10, sheet.rows.length); r++) {
    const cols = mapHeaders(sheet.rows[r] ?? [], index);
    if (cols.size > best.columns.size) best = { sheet, headerRow: r, columns: cols };
  }
  return best;
}

/** Picks the orders sheet by its headers; throws MARKET_NO_ORDERS_SHEET / MARKET_MISSING_COLUMNS. */
export function locateOrdersSheet(sheets: Sheet[]): LocatedSheet<OrderField> {
  const candidates = sheets.map((s) => bestHeader(s, ORDER_INDEX));
  const complete = candidates
    .filter((c) => REQUIRED_ORDER_FIELDS.every((f) => c.columns.has(f)) && LOCATION_FIELDS.some((f) => c.columns.has(f)))
    .sort((a, b) => b.columns.size - a.columns.size || b.sheet.rows.length - a.sheet.rows.length);
  if (complete.length) return complete[0];
  const closest = candidates.sort((a, b) => b.columns.size - a.columns.size)[0];
  if (!closest || closest.columns.size < 3) {
    throw new DomainError('MARKET_NO_ORDERS_SHEET', 'No sheet in the file looks like an order list (one row per order with date, status, total and area or address)', HttpStatus.UNPROCESSABLE_ENTITY);
  }
  const missing: string[] = REQUIRED_ORDER_FIELDS.filter((f) => !closest.columns.has(f));
  if (!LOCATION_FIELDS.some((f) => closest.columns.has(f))) missing.push('governorate|area|address');
  throw new DomainError('MARKET_MISSING_COLUMNS', `The order sheet "${closest.sheet.name}" is missing columns: ${missing.join(', ')}`, HttpStatus.UNPROCESSABLE_ENTITY, { sheet: closest.sheet.name, missing });
}

/** The overdue sheet (attempts / last reason per order), when the export has one. */
export function locateOverdueSheet(sheets: Sheet[], ordersSheet: Sheet): LocatedSheet<OverdueField> | null {
  const found = sheets
    .filter((s) => s !== ordersSheet)
    .map((s) => bestHeader(s, OVERDUE_INDEX))
    .filter((c) => c.columns.has('orderNo') && (c.columns.has('attempts') || c.columns.has('lastReason')))
    .sort((a, b) => b.columns.size - a.columns.size);
  return found[0] ?? null;
}

// ------------------------------------------------------------------ values

export type OrderStatusKey = 'DELIVERED' | 'CANCELLED' | 'PENDING' | 'OPEN';
export type PositionKey = 'RTW' | 'OFD' | 'FAILED' | 'UNASSIGNED';
export type PaymentKey = 'COD' | 'CARD' | 'APPLE_PAY' | 'VALU' | 'WALLET' | 'OTHER' | 'UNKNOWN';

/** One order as read from the file (in memory only). Times are Cairo wall-clock minutes since epoch. */
export interface ParsedOrder {
  no: string | null;
  at: number;
  day: string;
  hour: number;
  weekday: number;
  governorate: string;
  area: string;
  status: OrderStatusKey;
  channel: string;
  payment: PaymentKey;
  paymentLabel: string;
  totalCents: number;
  feeCents: number;
  discountCents: number;
  deliveredAt: number | null;
  cancelledAt: number | null;
  late: boolean | null;
  lateDays: number | null;
  promisedAt: number | null;
  position: PositionKey | null;
  courier: string | null;
  address: string;
  city: string;
  district: string;
  notes: string;
  attempts: number | null;
  lastReason: string | null;
}

const has = (s: string, list: string[]) => list.some((k) => s.includes(k));

export function statusKey(raw: unknown): OrderStatusKey {
  const s = normAr(raw);
  if (has(s, ['تم التسليم', 'مسلم', 'اتسلم', 'delivered', 'completed', 'fulfilled'])) return 'DELIVERED';
  if (has(s, ['ملغ', 'لاغي', 'cancel', 'مرتجع', 'returned', 'refused', 'voided'])) return 'CANCELLED';
  if (has(s, ['بانتظار', 'انتظار التاكيد', 'pending', 'awaiting', 'unconfirmed', 'not confirmed', 'new'])) return 'PENDING';
  return 'OPEN';
}

export function positionKey(raw: unknown): PositionKey | null {
  const s = normAr(raw);
  if (!s) return null;
  if (has(s, ['عادت', 'المخزن', 'warehouse', 'returned to', 'back at'])) return 'RTW';
  if (has(s, ['خرجت', 'out for delivery', 'with courier for delivery', 'ofd'])) return 'OFD';
  if (has(s, ['تعذر', 'failed', 'undelivered'])) return 'FAILED';
  if (has(s, ['لم تسند', 'غير مسند', 'unassigned', 'not assigned', 'no courier'])) return 'UNASSIGNED';
  return null;
}

export function paymentKey(raw: unknown): PaymentKey {
  const s = normAr(raw);
  if (!s) return 'UNKNOWN';
  if (has(s, ['عند الاستلام', 'الدفع عند', 'كاش', 'نقدي', 'cash', 'cod'])) return 'COD';
  if (has(s, ['apple'])) return 'APPLE_PAY';
  if (has(s, ['valu', 'فاليو'])) return 'VALU';
  if (has(s, ['محفظ', 'wallet', 'vodafone', 'فودافون', 'instapay', 'انستاباي'])) return 'WALLET';
  if (has(s, ['بطاق', 'كارت', 'card', 'visa', 'master', 'credit card', 'debit', 'paymob', 'online'])) return 'CARD';
  return 'OTHER';
}

export function lateFlag(raw: unknown): boolean | null {
  const s = normAr(raw);
  if (!s) return null;
  if (has(s, ['في الموعد', 'on time', 'no', 'false', 'لا'])) return false;
  if (has(s, ['متاخر', 'late', 'overdue', 'yes', 'true', 'نعم']) || s === '1') return true;
  return null;
}

const UNASSIGNED_COURIER = ['بلا مندوب', 'بدون مندوب', 'لا يوجد', 'unassigned', 'none', 'n/a', '-'];

export function courierName(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : raw === null || raw === undefined ? '' : String(raw);
  if (!s || UNASSIGNED_COURIER.includes(normAr(s))) return null;
  return s.slice(0, 80);
}

/** A delivery company rather than a person (e.g. "بروزون (الشركة)"). */
export const isCompanyCourier = (name: string) => has(normAr(name), ['الشركه', 'شركه', 'company', '3pl', 'express', 'logistics']);

export function toNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  const s = normAr(raw).replace(/[٫]/g, '.').replace(/[,٬\s]/g, '').replace(/[^\d.-]/g, '');
  if (!s || s === '-' || s === '.') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const toCents = (raw: unknown) => Math.round((toNumber(raw) ?? 0) * 100);
const pad = (n: number) => String(n).padStart(2, '0');

/** Parses a date/time cell into Cairo wall-clock minutes since epoch (null when not a date). */
export function toWallMinutes(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (raw > 20000 && raw < 80000) return Math.round((raw - 25569) * 1440); // Excel serial in a CSV
    return null;
  }
  const s = normAr(raw);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ t](\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\.\d+)?\s*(z|[+-]\d{2}:?\d{2})?/.exec(s);
  if (m) {
    const [, y, mo, d, h, mi, , tz] = m;
    let ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0));
    if (tz) {
      // Absolute time: convert to Cairo wall clock.
      const offset = tz === 'z' ? 0 : (tz[0] === '-' ? -1 : 1) * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(-2)));
      const utc = ms - offset * 60_000;
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(utc));
      const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
      ms = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'));
    }
    return Math.round(ms / 60_000);
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm|ص|م)?)?/.exec(s);
  if (m) {
    const [, d, mo, y, h, mi, ap] = m;
    let hh = Number(h ?? 0);
    if ((ap === 'pm' || ap === 'م') && hh < 12) hh += 12;
    if ((ap === 'am' || ap === 'ص') && hh === 12) hh = 0;
    return Math.round(Date.UTC(Number(y), Number(mo) - 1, Number(d), hh, Number(mi ?? 0)) / 60_000);
  }
  return null;
}

export const dayOf = (wallMin: number) => {
  const d = new Date(wallMin * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

export interface ReadResult {
  orders: ParsedOrder[];
  sheetName: string;
  overdueSheetName: string | null;
  columns: OrderField[];
  skipped: number;
}

export function readOrders(sheets: Sheet[], maxRows: number): ReadResult {
  const located = locateOrdersSheet(sheets);
  const overdue = locateOverdueSheet(sheets, located.sheet);
  const c = located.columns;
  const get = (row: Cell[], f: OrderField) => {
    const i = c.get(f);
    return i === undefined ? null : row[i] ?? null;
  };

  const extra = new Map<string, { attempts: number | null; lastReason: string | null; lateDays: number | null; position: PositionKey | null; courier: string | null }>();
  if (overdue) {
    const oc = overdue.columns;
    const og = (row: Cell[], f: OverdueField) => {
      const i = oc.get(f);
      return i === undefined ? null : row[i] ?? null;
    };
    for (const row of overdue.sheet.rows.slice(overdue.headerRow + 1)) {
      const no = str(og(row, 'orderNo'));
      if (!no) continue;
      const attempts = toNumber(og(row, 'attempts'));
      extra.set(no, {
        attempts: attempts === null ? null : Math.max(0, Math.round(attempts)),
        lastReason: str(og(row, 'lastReason')) || null,
        lateDays: toNumber(og(row, 'lateDays')),
        position: positionKey(og(row, 'position')),
        courier: oc.has('courier') ? courierName(og(row, 'courier')) : null,
      });
    }
  }

  const body = located.sheet.rows.slice(located.headerRow + 1);
  if (body.length > maxRows) {
    throw new DomainError('MARKET_TOO_MANY_ROWS', `The file has ${body.length} order rows; the limit is ${maxRows}`, HttpStatus.UNPROCESSABLE_ENTITY, { rows: body.length, max: maxRows });
  }
  const orders: ParsedOrder[] = [];
  let skipped = 0;
  for (const row of body) {
    if (!row || row.every((v) => v === null || v === '')) continue;
    const at = toWallMinutes(get(row, 'createdAt'));
    if (at === null) {
      skipped++;
      continue;
    }
    const no = str(get(row, 'orderNo')) || null;
    const x = no ? extra.get(no) : undefined;
    const d = new Date(at * 60_000);
    const payLabel = str(get(row, 'paymentMethod'));
    orders.push({
      no,
      at,
      day: dayOf(at),
      hour: d.getUTCHours(),
      weekday: d.getUTCDay(),
      governorate: str(get(row, 'governorate')),
      area: str(get(row, 'area')),
      status: statusKey(get(row, 'status')),
      channel: str(get(row, 'channel')).slice(0, 60),
      payment: paymentKey(payLabel),
      paymentLabel: payLabel.slice(0, 40),
      totalCents: toCents(get(row, 'total')),
      feeCents: toCents(get(row, 'fee')),
      discountCents: toCents(get(row, 'discount')),
      deliveredAt: toWallMinutes(get(row, 'deliveredAt')),
      cancelledAt: toWallMinutes(get(row, 'cancelledAt')),
      late: c.has('late') ? lateFlag(get(row, 'late')) ?? false : null,
      lateDays: toNumber(get(row, 'lateDays')) ?? x?.lateDays ?? null,
      promisedAt: toWallMinutes(get(row, 'promisedAt')),
      position: positionKey(get(row, 'position')) ?? x?.position ?? null,
      courier: c.has('courier') ? courierName(get(row, 'courier')) : x?.courier ?? null,
      address: str(get(row, 'address')),
      city: str(get(row, 'city')),
      district: str(get(row, 'district')),
      notes: str(get(row, 'notes')),
      attempts: x?.attempts ?? null,
      lastReason: x?.lastReason ?? null,
    });
  }
  return { orders, sheetName: located.sheet.name, overdueSheetName: overdue?.sheet.name ?? null, columns: [...c.keys()], skipped };
}
