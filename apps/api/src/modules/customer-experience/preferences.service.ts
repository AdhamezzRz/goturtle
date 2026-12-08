import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { isValidTrackingNumber, normalizeEgyptPhone, normalizeTrackingNumber, ORDER_STATUS_LABELS } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { customerDeliveryPreferences, orderDeliveryPreferences, orders } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainEvents, type OrderCreatedEvent } from '../../core/events';
import { DomainError, notFound } from '../../common/errors';
import { actorFromPrincipal, SYSTEM_ACTOR, type ActorContext } from '../../common/actor';
import type { RequestMetaInfo } from '../../common/decorators';
import { requireCourierId, type Principal } from '../../common/principal';
import { OrderWorkflowService } from '../orders/order-workflow.service';
import { OrdersService } from '../orders/orders.service';
import type { OrderRow } from '../orders/order-factory.service';
import { auditPrincipal } from '../orders/ops-kit';
import { SettingsService } from '../settings/settings.service';
import { cleanText, ownsOrder, PREFERENCES_EDITABLE } from './cx.util';
import type { DeliveryPreferencesDto } from './customer-experience.dto';

export const LEAVE_WITH = ['NONE', 'DOORMAN', 'NEIGHBOUR'] as const;
export type LeaveWith = (typeof LEAVE_WITH)[number];
export const TIME_WINDOWS = ['ANY', 'MORNING', 'AFTERNOON', 'EVENING'] as const;
export type TimeWindow = (typeof TIME_WINDOWS)[number];
/** Cairo hours of each window (shown to the customer, the hero and Ops). */
export const TIME_WINDOW_HOURS: Record<Exclude<TimeWindow, 'ANY'>, { from: string; to: string }> = {
  MORNING: { from: '09:00', to: '13:00' },
  AFTERNOON: { from: '13:00', to: '17:00' },
  EVENING: { from: '17:00', to: '21:00' },
};
export type PreferenceSource = 'TRACKING' | 'WHATSAPP' | 'STAFF' | 'REMEMBERED';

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

export const EMPTY_PREFERENCES: PreferenceValues = {
  leaveWith: 'NONE', leaveWithName: null, safePlaceNote: null, callBeforeArrival: false, doNotRingBell: false, timeWindow: 'ANY', altPhone: null, landmark: null,
};

const FIELDS = Object.keys(EMPTY_PREFERENCES) as Array<keyof PreferenceValues>;
/** Choices tied to one address: they only carry over to a new order in the same zone. */
const PLACE_BOUND: Array<keyof PreferenceValues> = ['leaveWith', 'leaveWithName', 'safePlaceNote', 'landmark'];
const HERO_VISIBLE = ['PICKED_UP', 'RECEIVED_AT_HUB', 'ASSIGNED', 'OUT_FOR_DELIVERY', 'FAILED_ATTEMPT', 'RESCHEDULED', 'DELIVERED'];

export const isEmptyPreferences = (v: PreferenceValues) => FIELDS.every((k) => v[k] === EMPTY_PREFERENCES[k]);

type RawPreferences = Partial<Record<keyof PreferenceValues, unknown>> | null | undefined;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const pickValues = (row: RawPreferences): PreferenceValues => ({
  leaveWith: (LEAVE_WITH as readonly unknown[]).includes(row?.leaveWith) ? (row!.leaveWith as LeaveWith) : 'NONE',
  leaveWithName: str(row?.leaveWithName),
  safePlaceNote: str(row?.safePlaceNote),
  callBeforeArrival: !!row?.callBeforeArrival,
  doNotRingBell: !!row?.doNotRingBell,
  timeWindow: (TIME_WINDOWS as readonly unknown[]).includes(row?.timeWindow) ? (row!.timeWindow as TimeWindow) : 'ANY',
  altPhone: str(row?.altPhone),
  landmark: str(row?.landmark),
});

/** One English line for the order timeline / audit ("leave with the doorman (Am Sayed), call before arriving"). */
export function describePreferences(v: PreferenceValues): string {
  const parts: string[] = [];
  if (v.leaveWith === 'DOORMAN') parts.push(`leave with the doorman${v.leaveWithName ? ` (${v.leaveWithName})` : ''}`);
  if (v.leaveWith === 'NEIGHBOUR') parts.push(`leave with a neighbour${v.leaveWithName ? ` (${v.leaveWithName})` : ''}`);
  if (v.safePlaceNote) parts.push(`safe place: ${v.safePlaceNote}`);
  if (v.callBeforeArrival) parts.push('call before arriving');
  if (v.doNotRingBell) parts.push('do not ring the bell');
  if (v.timeWindow !== 'ANY') parts.push(`preferred time ${TIME_WINDOW_HOURS[v.timeWindow].from}–${TIME_WINDOW_HOURS[v.timeWindow].to}`);
  if (v.altPhone) parts.push(`other phone ${v.altPhone}`);
  if (v.landmark) parts.push(`landmark: ${v.landmark}`);
  return parts.join(', ');
}

/**
 * Delivery preferences: what the customer wants the hero to do at the door
 * (leave with the doorman / a neighbour, safe place, call first, do not ring,
 * preferred time, another phone, a landmark). Saved per order, remembered per
 * customer, editable until the parcel is out for delivery, and written to the
 * order timeline and the audit log every time.
 */
@Injectable()
export class PreferencesService {
  private readonly log = new Logger('DeliveryPreferences');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly workflow: OrderWorkflowService,
    private readonly orders: OrdersService,
    private readonly settings: SettingsService,
  ) {}

  // ------------------------------------------------------------------ validation

  /** Validates and normalises a full set of preferences for an order. */
  validate(input: Partial<Record<keyof PreferenceValues, unknown>>, order: Pick<OrderRow, 'recipientPhone'>): PreferenceValues {
    const v = pickValues(input as Partial<PreferenceValues>);
    v.leaveWithName = cleanText(v.leaveWithName, 100);
    v.safePlaceNote = cleanText(v.safePlaceNote, 200);
    v.landmark = cleanText(v.landmark, 200);
    if (v.leaveWith === 'NONE') v.leaveWithName = null;
    else if (!v.leaveWithName || v.leaveWithName.length < 2) {
      throw new DomainError('LEAVE_WITH_NAME_REQUIRED', 'Tell us the name of the person who will receive the parcel', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'leaveWithName' });
    }
    if (v.altPhone) {
      const phone = normalizeEgyptPhone(String(v.altPhone));
      if (!phone) throw new DomainError('INVALID_PHONE', 'The other phone is not a valid Egyptian mobile number', HttpStatus.BAD_REQUEST, { field: 'altPhone' });
      if (phone === order.recipientPhone) throw new DomainError('ALT_PHONE_SAME', 'The other phone must be different from the main one', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'altPhone' });
      v.altPhone = phone;
    } else v.altPhone = null;
    return v;
  }

  private lockReason(o: Pick<OrderRow, 'status' | 'type'>, enabled: boolean): string | null {
    if (!enabled) return 'DISABLED';
    if (o.type === 'RETURN') return 'NOT_A_DELIVERY';
    return PREFERENCES_EDITABLE.includes(o.status) ? null : 'OUT_FOR_DELIVERY';
  }

  // ------------------------------------------------------------------ read

  async find(orderId: string, db: DbOrTx = this.db) {
    const [row] = await db.select().from(orderDeliveryPreferences).where(eq(orderDeliveryPreferences.orderId, orderId)).limit(1);
    return row ? { values: pickValues(row), source: row.source as PreferenceSource, updatedAt: row.updatedAt } : null;
  }

  private async view(o: OrderRow, opts: { remembered?: boolean } = {}) {
    const cx = await this.settings.get('customer');
    const saved = await this.find(o.id);
    const lock = this.lockReason(o, cx.preferencesEnabled);
    let remembered: PreferenceValues | null = null;
    if (opts.remembered && !saved && cx.rememberPreferences) {
      const [d] = await this.db.select().from(customerDeliveryPreferences).where(eq(customerDeliveryPreferences.customerId, o.customerId)).limit(1);
      if (d) {
        const carried = this.carryOver(pickValues(d), d.zoneId, o.zoneId);
        remembered = isEmptyPreferences(carried) ? null : carried;
      }
    }
    return {
      enabled: cx.preferencesEnabled,
      canEdit: lock === null,
      lockedReason: lock,
      preferences: saved && !isEmptyPreferences(saved.values) ? saved.values : null,
      summary: saved ? describePreferences(saved.values) : '',
      source: saved?.source ?? null,
      updatedAt: saved?.updatedAt ?? null,
      remembered,
      windows: TIME_WINDOW_HOURS,
      status: o.status,
    };
  }

  private async byTracking(raw: string, p: Principal): Promise<OrderRow> {
    const tn = normalizeTrackingNumber(raw);
    if (!isValidTrackingNumber(tn)) throw new DomainError('INVALID_TRACKING_NUMBER', 'Tracking number is not valid', HttpStatus.BAD_REQUEST);
    const [o] = await this.db.select().from(orders).where(eq(orders.trackingNumber, tn)).limit(1);
    if (!o || !ownsOrder(p, o)) throw notFound('Shipment', tn);
    return o;
  }

  /** Tracking page: the verified customer's preferences for this shipment. */
  async forCustomer(tn: string, p: Principal) {
    return this.view(await this.byTracking(tn, p), { remembered: true });
  }

  /** Ops / brand order page (brand users only see their own orders). */
  async forOrder(orderId: string, p: Principal) {
    return this.view(await this.orders.loadScoped(orderId, p));
  }

  /** Hero task screen: only for the hero holding the order, and only while it matters. */
  async forHero(orderId: string, p: Principal) {
    const courierId = requireCourierId(p);
    const [o] = await this.db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!o || o.courierId !== courierId) throw notFound('Order', orderId);
    const saved = HERO_VISIBLE.includes(o.status) ? await this.find(o.id) : null;
    const values = saved && !isEmptyPreferences(saved.values) ? saved.values : null;
    return { orderId: o.id, preferences: values, windows: TIME_WINDOW_HOURS, updatedAt: saved?.updatedAt ?? null };
  }

  // ------------------------------------------------------------------ write

  async saveForCustomer(tn: string, dto: DeliveryPreferencesDto, p: Principal, meta?: RequestMetaInfo | null) {
    const o = await this.byTracking(tn, p);
    await this.save(o.id, dto, actorFromPrincipal(p), 'TRACKING', { remember: dto.remember !== false, meta });
    return this.view(await this.reload(o.id), { remembered: true });
  }

  async saveByStaff(orderId: string, dto: DeliveryPreferencesDto, p: Principal, meta: RequestMetaInfo) {
    const o = await this.orders.loadScoped(orderId, p);
    await this.save(o.id, dto, actorFromPrincipal(p), 'STAFF', { remember: dto.remember === true, meta });
    return this.view(await this.reload(o.id));
  }

  /** Changes some preferences and keeps the rest (WhatsApp bot: one choice at a time). */
  async patch(orderId: string, changes: Partial<PreferenceValues>, actor: ActorContext, source: PreferenceSource) {
    const current = (await this.find(orderId))?.values ?? EMPTY_PREFERENCES;
    return this.save(orderId, { ...current, ...changes }, actor, source, { remember: true });
  }

  /**
   * Replaces the order's preferences. Runs under the order row lock so a
   * dispatch that is happening at the same moment either sees the new
   * preferences or refuses the edit.
   */
  async save(
    orderId: string,
    input: Partial<Record<keyof PreferenceValues, unknown>>,
    actor: ActorContext,
    source: PreferenceSource,
    opts: { remember?: boolean; meta?: RequestMetaInfo | null } = {},
  ): Promise<PreferenceValues> {
    const cx = await this.settings.get('customer');
    return this.db.transaction(async (tx) => {
      const o = await this.workflow.lock(tx, orderId);
      const lock = this.lockReason(o, cx.preferencesEnabled);
      if (lock === 'DISABLED') throw new DomainError('PREFERENCES_DISABLED', 'Delivery preferences are switched off', HttpStatus.CONFLICT);
      if (lock === 'NOT_A_DELIVERY') throw new DomainError('PREFERENCES_NOT_AVAILABLE', 'Delivery preferences are not available for return shipments', HttpStatus.CONFLICT);
      if (lock) {
        throw new DomainError('PREFERENCES_LOCKED', `The parcel is ${ORDER_STATUS_LABELS[o.status].en.toLowerCase()} — call the hero or support to change how it is delivered`, HttpStatus.CONFLICT, { status: o.status });
      }
      const values = this.validate(input, o);
      const before = (await this.find(o.id, tx))?.values ?? null;
      if (before && FIELDS.every((k) => before[k] === values[k])) return values; // nothing changed: no timeline noise
      if (!before && isEmptyPreferences(values)) return values;
      await tx
        .insert(orderDeliveryPreferences)
        .values({ orderId: o.id, customerId: o.customerId, ...values, source })
        .onDuplicateKeyUpdate({ set: { ...values, source, updatedAt: new Date() } });
      const summary = describePreferences(values);
      const who = actor.actorType === 'CUSTOMER' ? 'Customer' : actor.actorType === 'SYSTEM' ? 'Remembered from the last delivery' : `${actor.name} (for the customer)`;
      await this.workflow.addNote(tx, o, actor, {
        reason: 'DELIVERY_PREFERENCES',
        note: summary ? `${who}: ${summary}` : `${who}: delivery preferences cleared`,
        isPublic: actor.actorType === 'CUSTOMER',
        metadata: { source, preferences: values },
      });
      await this.audit.record(auditPrincipal(actor), { action: 'order.delivery_preferences', entity: 'Order', entityId: o.id, before, after: { ...values, source } }, opts.meta ?? null, tx);
      if (opts.remember && cx.rememberPreferences) {
        await tx
          .insert(customerDeliveryPreferences)
          .values({ customerId: o.customerId, ...values, zoneId: o.zoneId })
          .onDuplicateKeyUpdate({ set: { ...values, zoneId: o.zoneId, updatedAt: new Date() } });
      }
      return values;
    });
  }

  // ------------------------------------------------------------------ remembered for next time

  /** Contact choices always carry over; place-bound ones only inside the zone they were saved for. */
  private carryOver(v: PreferenceValues, savedZoneId: string | null, orderZoneId: string): PreferenceValues {
    if (savedZoneId && savedZoneId === orderZoneId) return v;
    const out = { ...v };
    for (const k of PLACE_BOUND) (out as Record<string, unknown>)[k] = EMPTY_PREFERENCES[k];
    return out;
  }

  /** A returning customer's last choices are applied to the new order (they can still change them). */
  @OnEvent(DomainEvents.OrderCreated, { async: true })
  async onOrderCreated(e: OrderCreatedEvent) {
    try {
      const cx = await this.settings.get('customer');
      if (!cx.preferencesEnabled || !cx.rememberPreferences) return;
      const o = await this.reload(e.orderId).catch(() => null);
      if (!o || (o.type !== 'DELIVERY' && o.type !== 'EXCHANGE')) return;
      const [d] = await this.db.select().from(customerDeliveryPreferences).where(eq(customerDeliveryPreferences.customerId, o.customerId)).limit(1);
      if (!d || (await this.find(o.id))) return;
      const values = this.carryOver(pickValues(d), d.zoneId, o.zoneId);
      if (values.altPhone === o.recipientPhone) values.altPhone = null;
      if (isEmptyPreferences(values)) return;
      await this.save(o.id, values, SYSTEM_ACTOR, 'REMEMBERED', { remember: false });
    } catch (err) {
      this.log.error(`remembered preferences for ${e.orderId} failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async reload(orderId: string): Promise<OrderRow> {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!o) throw notFound('Order', orderId);
    return o;
  }
}
