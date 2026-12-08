import { sql } from 'drizzle-orm';
import type { MySqlColumn } from 'drizzle-orm/mysql-core';
import type { OrderStatus } from '@goturtle/shared';
import type { Principal } from '../../common/principal';
import { cairoOffsetMinutes } from '../../db/helpers';

/** Before the parcel leaves with a hero for delivery (same rule as the tracking page address edit). */
export const BEFORE_OUT: OrderStatus[] = ['CREATED', 'PICKUP_ASSIGNED', 'PICKED_UP', 'RECEIVED_AT_HUB', 'ASSIGNED', 'ON_HOLD'];
/** Statuses in which the customer can still change how the parcel is delivered. */
export const PREFERENCES_EDITABLE: OrderStatus[] = [...BEFORE_OUT, 'FAILED_ATTEMPT', 'RESCHEDULED'];
export const RESCHEDULABLE: OrderStatus[] = [...BEFORE_OUT, 'FAILED_ATTEMPT'];
/** Orders a customer still waits for. */
export const ACTIVE_FOR_CUSTOMER: OrderStatus[] = [...BEFORE_OUT, 'OUT_FOR_DELIVERY', 'FAILED_ATTEMPT', 'RESCHEDULED'];

/** Cairo calendar day of a UTC DATETIME column as 'YYYY-MM-DD' (offset taken at `at`, DST aware). */
export const cairoDaySql = (col: MySqlColumn, at: Date = new Date()) =>
  sql<string>`date_format(date_add(${col}, interval ${sql.raw(String(cairoOffsetMinutes(at)))} minute), '%Y-%m-%d')`;

/** Strips control characters and collapses whitespace in customer-typed text. */
export function cleanText(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  // eslint-disable-next-line no-control-regex
  const v = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return v ? v.slice(0, max) : null;
}

/** A customer principal for actions taken on WhatsApp (the phone is proven by the channel itself). */
export function customerPrincipal(phone: string, name: string, customerId: string | null): Principal {
  return { kind: 'customer', customerId, phone, name, actorType: 'CUSTOMER', trackingNumber: null, permissions: [] };
}

/** True when the customer principal owns the shipment's phone. */
export const ownsOrder = (p: Principal | undefined | null, o: { recipientPhone: string; recipientAltPhone: string | null }) =>
  !!p && p.kind === 'customer' && (p.phone === o.recipientPhone || (!!o.recipientAltPhone && p.phone === o.recipientAltPhone));

export const pctOf = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
