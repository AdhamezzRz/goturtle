import { HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import {
  isValidTrackingNumber, minutesToHhmm, hhmmToMinutes, normalizeTrackingNumber, slotAdherence, slotLabel, type OrderStatus, type QuoteInput,
} from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { couriers, deliverySlotDays, deliverySlots, orderSlots, orders, users, zones } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainError, notFound } from '../../common/errors';
import { actorFromPrincipal, SYSTEM_ACTOR, type ActorContext } from '../../common/actor';
import { brandScope, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { newId } from '../../db/columns';
import { cairoDateTime, cairoToday, loadByIds, withDeadlockRetry } from '../../db/helpers';
import { addDays, percent, weekdayOf } from '../couriers/workforce.util';
import { affected } from '../orders/ops-kit';
import type { OrderRow } from '../orders/order-factory.service';
import { OrderWorkflowService } from '../orders/order-workflow.service';
import { NetworkService } from '../network/network.service';
import { PricingService } from '../pricing/pricing.service';
import { SettingsService } from '../settings/settings.service';
import type { AvailabilityQuery, BoardQuery, SlotDayDto, SlotDto, SlotReportQuery, UpdateSlotDto } from './time-slots.dto';

type SlotRow = typeof deliverySlots.$inferSelect;
type BookingSource = 'BRAND' | 'CUSTOMER' | 'STAFF';

/** Orders whose delivery window can still be chosen or changed (not yet with the hero for delivery). */
export const SLOT_BOOKABLE: readonly OrderStatus[] = ['CREATED', 'PICKUP_ASSIGNED', 'PICKED_UP', 'RECEIVED_AT_HUB', 'ON_HOLD', 'FAILED_ATTEMPT', 'RESCHEDULED'];

const conflict = (code: string, message: string, extra?: Record<string, unknown>) => new DomainError(code, message, HttpStatus.CONFLICT, extra);
const invalid = (code: string, message: string, field?: string) => new DomainError(code, message, HttpStatus.UNPROCESSABLE_ENTITY, field ? { field } : undefined);

/**
 * Delivery time slots (v1.2): Ops define windows per zone with a daily capacity
 * and an optional price; the brand picks one when creating the order and the
 * recipient can pick or change it from the tracking page. Capacity is claimed
 * with a conditional UPDATE (booked < capacity) so two bookings can never
 * overfill a window. The slot price is priced by the shared quote() as its own
 * fee line through the PricingService extras hook.
 */
@Injectable()
export class TimeSlotsService implements OnModuleInit {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly network: NetworkService,
    private readonly pricing: PricingService,
    private readonly workflow: OrderWorkflowService,
  ) {}

  onModuleInit() {
    this.workflow.registerEffect('money2.slots', async ({ tx, to, updated, opts }) => {
      if (to === 'CANCELLED') await this.release(tx, updated.id);
      if (to === 'DELIVERED') {
        const [b] = await tx.select().from(orderSlots).where(eq(orderSlots.orderId, updated.id)).limit(1);
        if (!b) return;
        const at = opts.at ?? updated.deliveredAt ?? new Date();
        const { slotGraceMinutes } = await this.settings.get('money2');
        await tx.update(orderSlots).set({ deliveredAt: at, adherence: slotAdherence(at, b.startAt, b.endAt, slotGraceMinutes) }).where(eq(orderSlots.id, b.id));
      }
    });
  }

  // ------------------------------------------------------------------ slot definitions

  private present(s: SlotRow) {
    return { ...s, start: minutesToHhmm(s.startMinute), end: minutesToHhmm(s.endMinute), label: slotLabel(s.startMinute, s.endMinute), labelAr: slotLabel(s.startMinute, s.endMinute, 'ar') };
  }

  async list(zoneId?: string) {
    const rows = await this.db
      .select({ slot: deliverySlots, zoneNameEn: zones.nameEn, zoneNameAr: zones.nameAr, zoneCode: zones.code })
      .from(deliverySlots)
      .innerJoin(zones, eq(zones.id, deliverySlots.zoneId))
      .where(zoneId ? eq(deliverySlots.zoneId, zoneId) : undefined)
      .orderBy(asc(zones.code), asc(deliverySlots.startMinute));
    const { slotsEnabled } = await this.settings.get('money2');
    return { enabled: slotsEnabled, data: rows.map((r) => ({ ...this.present(r.slot), zone: { id: r.slot.zoneId, code: r.zoneCode, nameEn: r.zoneNameEn, nameAr: r.zoneNameAr } })) };
  }

  async get(id: string): Promise<SlotRow> {
    const [row] = await this.db.select().from(deliverySlots).where(eq(deliverySlots.id, id)).limit(1);
    if (!row) throw notFound('Time slot', id);
    return row;
  }

  private window(start: string, end: string) {
    const s = hhmmToMinutes(start);
    const e = hhmmToMinutes(end);
    if (s === null || e === null) throw invalid('INVALID_WINDOW', 'Times must be HH:MM', 'start');
    if (e <= s) throw invalid('INVALID_WINDOW', 'The window must end after it starts', 'end');
    if (e - s < 30) throw invalid('INVALID_WINDOW', 'A window must be at least 30 minutes long', 'end');
    return { startMinute: s, endMinute: e };
  }

  private async assertNoOverlap(zoneId: string, startMinute: number, endMinute: number, exceptId?: string) {
    const rows = await this.db.select().from(deliverySlots).where(and(eq(deliverySlots.zoneId, zoneId), eq(deliverySlots.isActive, true)));
    const clash = rows.find((r) => r.id !== exceptId && r.startMinute < endMinute && startMinute < r.endMinute);
    if (clash) throw conflict('SLOT_OVERLAP', `Overlaps the ${minutesToHhmm(clash.startMinute)}–${minutesToHhmm(clash.endMinute)} window of this zone`, { slotId: clash.id });
  }

  async create(dto: SlotDto, p: Principal, meta: RequestMetaInfo) {
    const zone = await this.network.zoneById(dto.zoneId);
    if (!zone) throw invalid('INVALID_ZONE', `Unknown zone ${dto.zoneId}`, 'zoneId');
    const w = this.window(dto.start, dto.end);
    if (dto.isActive !== false) await this.assertNoOverlap(zone.id, w.startMinute, w.endMinute);
    const values = {
      id: newId(), zoneId: zone.id, ...w, capacity: dto.capacity ?? 20, priceCents: dto.priceCents ?? 0,
      weekdays: dto.weekdays?.length ? [...new Set(dto.weekdays)].sort() : null, isActive: dto.isActive ?? true,
    };
    const [dup] = await this.db.select({ id: deliverySlots.id }).from(deliverySlots)
      .where(and(eq(deliverySlots.zoneId, zone.id), eq(deliverySlots.startMinute, w.startMinute), eq(deliverySlots.endMinute, w.endMinute))).limit(1);
    if (dup) throw conflict('DUPLICATE_SLOT', 'This zone already has that window');
    await this.db.insert(deliverySlots).values(values);
    await this.audit.record(p, { action: 'time_slot.create', entity: 'DeliverySlot', entityId: values.id, after: values }, meta);
    return this.present(await this.get(values.id));
  }

  async update(id: string, dto: UpdateSlotDto, p: Principal, meta: RequestMetaInfo) {
    const before = await this.get(id);
    const w = dto.start !== undefined || dto.end !== undefined
      ? this.window(dto.start ?? minutesToHhmm(before.startMinute), dto.end ?? minutesToHhmm(before.endMinute))
      : { startMinute: before.startMinute, endMinute: before.endMinute };
    const patch: Partial<SlotRow> = { ...w };
    if (dto.capacity !== undefined) patch.capacity = dto.capacity;
    if (dto.priceCents !== undefined) patch.priceCents = dto.priceCents;
    if (dto.weekdays !== undefined) patch.weekdays = dto.weekdays?.length ? [...new Set(dto.weekdays)].sort() : null;
    if (dto.isActive !== undefined) patch.isActive = dto.isActive;
    if ((patch.isActive ?? before.isActive) === true) await this.assertNoOverlap(before.zoneId, w.startMinute, w.endMinute, id);
    await this.db.update(deliverySlots).set(patch).where(eq(deliverySlots.id, id));
    await this.audit.record(p, { action: 'time_slot.update', entity: 'DeliverySlot', entityId: id, before, after: patch }, meta);
    return this.present(await this.get(id));
  }

  /** Deletes a window that was never booked; one with bookings is switched off instead. */
  async remove(id: string, p: Principal, meta: RequestMetaInfo) {
    const before = await this.get(id);
    const [used] = await this.db.select({ id: orderSlots.id }).from(orderSlots).where(eq(orderSlots.slotId, id)).limit(1);
    if (used) await this.db.update(deliverySlots).set({ isActive: false }).where(eq(deliverySlots.id, id));
    else await this.db.delete(deliverySlots).where(eq(deliverySlots.id, id));
    await this.audit.record(p, { action: used ? 'time_slot.deactivate' : 'time_slot.delete', entity: 'DeliverySlot', entityId: id, before }, meta);
    return { ok: true, deactivated: !!used };
  }

  /** Per-day override: a different capacity, or the window closed for that day. */
  async setDay(id: string, day: string, dto: SlotDayDto, p: Principal, meta: RequestMetaInfo) {
    const slot = await this.get(id);
    const row = await this.ensureDay(this.db, slot.id, day);
    const patch: Partial<typeof deliverySlotDays.$inferSelect> = {};
    if (dto.capacity !== undefined) patch.capacity = dto.capacity;
    if (dto.isClosed !== undefined) patch.isClosed = dto.isClosed;
    if (Object.keys(patch).length) await this.db.update(deliverySlotDays).set(patch).where(eq(deliverySlotDays.id, row.id));
    await this.audit.record(p, { action: 'time_slot.day', entity: 'DeliverySlot', entityId: id, before: row, after: { day, ...patch } }, meta);
    const [after] = await this.db.select().from(deliverySlotDays).where(eq(deliverySlotDays.id, row.id)).limit(1);
    return { ...after, effectiveCapacity: after.capacity ?? slot.capacity };
  }

  private async ensureDay(db: DbOrTx, slotId: string, day: string) {
    await db.insert(deliverySlotDays).values({ id: newId(), slotId, day }).onDuplicateKeyUpdate({ set: { slotId: sql`${deliverySlotDays.slotId}` } });
    const [row] = await db.select().from(deliverySlotDays).where(and(eq(deliverySlotDays.slotId, slotId), eq(deliverySlotDays.day, day))).limit(1);
    return row;
  }

  // ------------------------------------------------------------------ availability

  /** Windows of a zone for the next days with what is left of each; `open` = can be booked now. */
  async availability(zoneId: string, opts: { from?: string; days?: number; now?: Date } = {}) {
    const s = await this.settings.get('money2');
    const now = opts.now ?? new Date();
    const today = cairoToday(now);
    const from = opts.from && opts.from > today ? opts.from : today;
    const days = Math.min(opts.days ?? s.slotDaysAhead, s.slotDaysAhead);
    const last = addDays(today, s.slotDaysAhead);
    const list = Array.from({ length: days }, (_, i) => addDays(from, i)).filter((d) => d <= last);
    const slots = await this.db.select().from(deliverySlots).where(and(eq(deliverySlots.zoneId, zoneId), eq(deliverySlots.isActive, true))).orderBy(asc(deliverySlots.startMinute));
    if (!slots.length || !list.length) return { enabled: s.slotsEnabled, zoneId, days: [] as Array<{ day: string; weekday: number; slots: unknown[] }> };
    const dayRows = await this.db.select().from(deliverySlotDays)
      .where(and(inArray(deliverySlotDays.slotId, slots.map((x) => x.id)), gte(deliverySlotDays.day, list[0]), lte(deliverySlotDays.day, list[list.length - 1])));
    const byKey = new Map(dayRows.map((r) => [`${r.slotId}:${r.day}`, r]));
    return {
      enabled: s.slotsEnabled,
      zoneId,
      cutoffMinutes: s.slotCutoffMinutes,
      days: list.map((day) => ({
        day,
        weekday: weekdayOf(day),
        slots: slots
          .filter((x) => !x.weekdays?.length || x.weekdays.includes(weekdayOf(day)))
          .map((x) => {
            const d = byKey.get(`${x.id}:${day}`);
            const capacity = d?.capacity ?? x.capacity;
            const booked = d?.booked ?? 0;
            const startAt = cairoDateTime(day, minutesToHhmm(x.startMinute));
            const closed = !!d?.isClosed;
            const tooLate = startAt.getTime() - s.slotCutoffMinutes * 60_000 <= now.getTime();
            const remaining = Math.max(0, capacity - booked);
            return {
              slotId: x.id, day, start: minutesToHhmm(x.startMinute), end: minutesToHhmm(x.endMinute), startMinute: x.startMinute, endMinute: x.endMinute,
              label: slotLabel(x.startMinute, x.endMinute), labelAr: slotLabel(x.startMinute, x.endMinute, 'ar'), priceCents: x.priceCents,
              capacity, booked, remaining, closed, open: s.slotsEnabled && !closed && !tooLate && remaining > 0,
              reason: closed ? 'CLOSED' : tooLate ? 'CUTOFF' : remaining <= 0 ? 'FULL' : null,
            };
          }),
      })).filter((d) => d.slots.length),
    };
  }

  /** Availability for staff / brand: by zone, or for an order they can see. */
  async availabilityFor(q: AvailabilityQuery, p: Principal) {
    let zoneId = q.zoneId;
    if (q.orderId) zoneId = (await this.scopedOrder(q.orderId, p)).zoneId;
    if (!zoneId) throw invalid('ZONE_REQUIRED', 'Give a zone or an order', 'zoneId');
    if (!(await this.network.zoneById(zoneId))) throw notFound('Zone', zoneId);
    return this.availability(zoneId, { from: q.from, days: q.days });
  }

  // ------------------------------------------------------------------ booking

  private async scopedOrder(orderId: string, p: Principal, db: DbOrTx = this.db): Promise<OrderRow> {
    const [o] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    const scope = brandScope(p);
    if (!o || (scope && o.brandId !== scope)) throw notFound('Order', orderId);
    return o;
  }

  async booking(orderId: string, db: DbOrTx = this.db) {
    const [b] = await db.select().from(orderSlots).where(eq(orderSlots.orderId, orderId)).limit(1);
    if (!b) return null;
    return { ...b, start: minutesToHhmm(b.startMinute), end: minutesToHhmm(b.endMinute), label: slotLabel(b.startMinute, b.endMinute), labelAr: slotLabel(b.startMinute, b.endMinute, 'ar') };
  }

  async bookingFor(orderId: string, p: Principal) {
    await this.scopedOrder(orderId, p);
    return { booking: await this.booking(orderId) };
  }

  /** Staff / brand: book or change the window of an order. */
  async bookFor(orderId: string, slotId: string, day: string, p: Principal, meta: RequestMetaInfo) {
    await this.scopedOrder(orderId, p);
    const source: BookingSource = p.kind === 'user' && p.actorType === 'STAFF' ? 'STAFF' : 'BRAND';
    return this.book(orderId, slotId, day, source, p, meta);
  }

  /**
   * Books (or moves) the order into a window. Capacity is claimed atomically;
   * the order is re-priced when the window carries a price.
   */
  async book(orderId: string, slotId: string, day: string, source: BookingSource, p: Principal | null, meta: RequestMetaInfo | null) {
    const s = await this.settings.get('money2');
    if (!s.slotsEnabled) throw conflict('SLOTS_DISABLED', 'Delivery time slots are switched off');
    const actor: ActorContext = p ? actorFromPrincipal(p) : SYSTEM_ACTOR;
    // The day row is created outside the booking transaction so concurrent bookings only race on the conditional UPDATE.
    const [known] = await this.db.select({ id: deliverySlots.id }).from(deliverySlots).where(eq(deliverySlots.id, slotId)).limit(1);
    if (known && /^\d{4}-\d{2}-\d{2}$/.test(day)) await this.ensureDay(this.db, slotId, day);
    const result = await withDeadlockRetry(() => this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!order) throw notFound('Order', orderId);
      if (!SLOT_BOOKABLE.includes(order.status)) {
        throw conflict('SLOT_NOT_CHANGEABLE', 'The delivery window can no longer be changed for this order', { status: order.status });
      }
      const [slot] = await tx.select().from(deliverySlots).where(eq(deliverySlots.id, slotId)).limit(1);
      if (!slot || !slot.isActive) throw notFound('Time slot', slotId);
      if (slot.zoneId !== order.zoneId) throw invalid('SLOT_WRONG_ZONE', "This window is not offered in the order's zone", 'slotId');
      const today = cairoToday();
      if (day < today || day > addDays(today, s.slotDaysAhead)) throw invalid('SLOT_DAY_OUT_OF_RANGE', `Pick a day between ${today} and ${addDays(today, s.slotDaysAhead)}`, 'day');
      if (slot.weekdays?.length && !slot.weekdays.includes(weekdayOf(day))) throw invalid('SLOT_NOT_OFFERED', 'This window is not offered on that day', 'day');
      const startAt = cairoDateTime(day, minutesToHhmm(slot.startMinute));
      const endAt = cairoDateTime(day, minutesToHhmm(slot.endMinute));
      if (startAt.getTime() - s.slotCutoffMinutes * 60_000 <= Date.now()) throw conflict('SLOT_CUTOFF', 'It is too late to book this window');

      const [current] = await tx.select().from(orderSlots).where(eq(orderSlots.orderId, orderId)).for('update');
      if (current && current.slotId === slotId && current.day === day) return { changed: false, order };
      if (source === 'CUSTOMER') {
        if (current && current.changes >= s.slotCustomerMaxChanges) throw conflict('SLOT_CHANGE_LIMIT', 'The delivery window was already changed the maximum number of times');
        if (slot.priceCents > 0 && !s.slotCustomerPaidSlots) throw conflict('SLOT_PAID_NOT_ALLOWED', 'This window carries a price and can only be booked by the sender');
      }

      // Claim one place atomically: the UPDATE only succeeds while booked < capacity.
      const [dayRow] = await tx.select().from(deliverySlotDays).where(and(eq(deliverySlotDays.slotId, slot.id), eq(deliverySlotDays.day, day))).limit(1);
      const claimed = affected(
        await tx.update(deliverySlotDays)
          .set({ booked: sql`${deliverySlotDays.booked} + 1` })
          .where(and(eq(deliverySlotDays.id, dayRow.id), eq(deliverySlotDays.isClosed, false), sql`${deliverySlotDays.booked} < coalesce(${deliverySlotDays.capacity}, ${slot.capacity})`)),
      );
      if (!claimed) throw conflict(dayRow.isClosed ? 'SLOT_CLOSED' : 'SLOT_FULL', dayRow.isClosed ? 'This window is closed on that day' : 'This window is fully booked — pick another one');

      const values = {
        slotId: slot.id, zoneId: slot.zoneId, day, startAt, endAt, startMinute: slot.startMinute, endMinute: slot.endMinute, feeCents: slot.priceCents, source,
      };
      if (current) {
        await this.decrement(tx, current.slotId, current.day);
        await tx.update(orderSlots).set({ ...values, changes: sql`${orderSlots.changes} + 1`, deliveredAt: null, adherence: null }).where(eq(orderSlots.id, current.id));
      } else {
        await tx.insert(orderSlots).values({ id: newId(), orderId, ...values });
      }
      const orderPatch: Partial<OrderRow> = { scheduledDate: day, promisedBy: endAt };
      if ((current?.feeCents ?? 0) !== slot.priceCents) Object.assign(orderPatch, await this.repricePatch(tx, order));
      await tx.update(orders).set(orderPatch).where(eq(orders.id, orderId));
      const label = `${day} ${slotLabel(slot.startMinute, slot.endMinute)}`;
      await this.workflow.addNote(tx, order, actor, {
        reason: 'SLOT_BOOKED', note: current ? `Delivery window changed to ${label}` : `Delivery window booked: ${label}`, isPublic: source === 'CUSTOMER',
        metadata: { slotId, day, source, feeCents: slot.priceCents },
      });
      await this.audit.record(p, {
        action: current ? 'order.slot_change' : 'order.slot_book', entity: 'Order', entityId: orderId,
        before: current ? { slotId: current.slotId, day: current.day } : null, after: { slotId, day, source },
      }, meta, tx);
      return { changed: true, order };
    }));
    return { changed: result.changed, booking: await this.booking(orderId) };
  }

  /** Staff / brand: remove the window from an order (frees the place, drops the slot fee). */
  async unbook(orderId: string, p: Principal, meta: RequestMetaInfo) {
    await this.scopedOrder(orderId, p);
    await this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!SLOT_BOOKABLE.includes(order.status)) throw conflict('SLOT_NOT_CHANGEABLE', 'The delivery window can no longer be changed for this order', { status: order.status });
      const freed = await this.release(tx, orderId);
      if (!freed) return;
      if (freed.feeCents > 0) await tx.update(orders).set(await this.repricePatch(tx, order)).where(eq(orders.id, orderId));
      await this.workflow.addNote(tx, order, actorFromPrincipal(p), { reason: 'SLOT_REMOVED', note: 'Delivery window removed', metadata: { slotId: freed.slotId, day: freed.day } });
      await this.audit.record(p, { action: 'order.slot_remove', entity: 'Order', entityId: orderId, before: { slotId: freed.slotId, day: freed.day } }, meta, tx);
    });
    return { booking: null };
  }

  private async decrement(tx: DbOrTx, slotId: string, day: string) {
    await tx.update(deliverySlotDays).set({ booked: sql`greatest(${deliverySlotDays.booked} - 1, 0)` }).where(and(eq(deliverySlotDays.slotId, slotId), eq(deliverySlotDays.day, day)));
  }

  /** Frees the order's place (cancelled / removed). Returns the booking that was dropped. */
  private async release(tx: DbOrTx, orderId: string) {
    const [b] = await tx.select().from(orderSlots).where(eq(orderSlots.orderId, orderId)).limit(1);
    if (!b || b.deliveredAt) return null;
    await this.decrement(tx, b.slotId, b.day);
    await tx.delete(orderSlots).where(eq(orderSlots.id, b.id));
    return b;
  }

  /** Fee columns of the order re-computed with the shared quote() (slot fee and surcharges from the extras hook). */
  private async repricePatch(tx: DbOrTx, order: OrderRow): Promise<Partial<OrderRow>> {
    const zone = await this.network.zoneById(order.zoneId);
    if (!zone) return {};
    const rate = await this.pricing.rateCardForBrand(order.brandId, tx);
    const input: QuoteInput = {
      tier: zone.tier, serviceLevel: order.serviceLevel, type: order.type, weightGrams: order.weightGrams, paymentMethod: order.paymentMethod,
      codAmountCents: order.codAmountCents, declaredValueCents: order.declaredValueCents, feesPaidBy: order.feesPaidBy,
      ...(await this.pricing.quoteExtras({ brandId: order.brandId, zoneId: order.zoneId, serviceLevel: order.serviceLevel, scheduledDate: order.scheduledDate, at: order.createdAt, orderId: order.id }, tx)),
    };
    const q = this.pricing.computeQuote(rate.card, input);
    return {
      shippingFeeCents: q.shippingFeeCents, codFeeCents: q.codFeeCents, extraFeesCents: q.extraFeesCents, vatCents: q.vatCents,
      totalFeesCents: q.totalFeesCents, collectCents: q.collectFromRecipientCents,
      metadata: { ...(order.metadata ?? {}), pricing: { planId: rate.plan.id, planName: rate.plan.name, breakdown: q.breakdown, netToBrandCents: q.netToBrandCents } },
    };
  }

  // ------------------------------------------------------------------ customer (tracking page)

  private async customerOrder(raw: string, p: Principal): Promise<OrderRow> {
    const tn = normalizeTrackingNumber(raw);
    if (!isValidTrackingNumber(tn)) throw new DomainError('INVALID_TRACKING_NUMBER', 'Tracking number is not valid', HttpStatus.BAD_REQUEST);
    const [o] = await this.db.select().from(orders).where(eq(orders.trackingNumber, tn)).limit(1);
    const owns = !!o && p.kind === 'customer' && (p.phone === o.recipientPhone || (!!o.recipientAltPhone && p.phone === o.recipientAltPhone));
    if (!o || !owns) throw notFound('Shipment', tn);
    return o;
  }

  /** Recipient: the current window, the windows they may pick and how many changes are left. */
  async customerOptions(raw: string, p: Principal) {
    const o = await this.customerOrder(raw, p);
    const s = await this.settings.get('money2');
    const booking = await this.booking(o.id);
    const canChange = s.slotsEnabled && SLOT_BOOKABLE.includes(o.status) && (!booking || booking.changes < s.slotCustomerMaxChanges);
    const avail = canChange ? await this.availability(o.zoneId) : { days: [] };
    const days = avail.days.map((d) => ({
      ...d,
      slots: (d.slots as Array<{ priceCents: number; open: boolean; reason: string | null }>).map((x) =>
        x.priceCents > 0 && !s.slotCustomerPaidSlots ? { ...x, open: false, reason: x.reason ?? 'PAID' } : x),
    }));
    return {
      enabled: s.slotsEnabled,
      booking: booking && { slotId: booking.slotId, day: booking.day, start: booking.start, end: booking.end, label: booking.label, labelAr: booking.labelAr, changes: booking.changes },
      canChange,
      changesLeft: Math.max(0, s.slotCustomerMaxChanges - (booking?.changes ?? 0)),
      days,
    };
  }

  async customerBook(raw: string, slotId: string, day: string, p: Principal) {
    const o = await this.customerOrder(raw, p);
    await this.book(o.id, slotId, day, 'CUSTOMER', p, null);
    return this.customerOptions(raw, p);
  }

  // ------------------------------------------------------------------ dispatch board & adherence

  /** Orders booked into each window of a day, earliest window first (dispatch filter / sort by slot). */
  async board(q: BoardQuery) {
    const day = q.day ?? cairoToday();
    const conds = [eq(orderSlots.day, day)];
    if (q.zoneId) conds.push(eq(orderSlots.zoneId, q.zoneId));
    if (q.hubId) conds.push(eq(orders.hubId, q.hubId));
    const rows = await this.db
      .select({
        orderId: orders.id, trackingNumber: orders.trackingNumber, status: orders.status, recipientName: orders.recipientName, courierId: orders.courierId,
        runsheetId: orders.runsheetId, collectCents: orders.collectCents, slotId: orderSlots.slotId, zoneId: orderSlots.zoneId, startMinute: orderSlots.startMinute,
        endMinute: orderSlots.endMinute, startAt: orderSlots.startAt, endAt: orderSlots.endAt, adherence: orderSlots.adherence, deliveredAt: orderSlots.deliveredAt,
        source: orderSlots.source, heroName: users.name, heroCode: couriers.code,
      })
      .from(orderSlots)
      .innerJoin(orders, eq(orders.id, orderSlots.orderId))
      .leftJoin(couriers, eq(couriers.id, orders.courierId))
      .leftJoin(users, eq(users.id, couriers.userId))
      .where(and(...conds))
      .orderBy(asc(orderSlots.startMinute), asc(orders.trackingNumber))
      .limit(2000);
    const zoneMap = await loadByIds(this.db, zones, zones.id, [...new Set(rows.map((r) => r.zoneId))]);
    const groups = new Map<string, { slotId: string; zone: { id: string; code: string; nameEn: string; nameAr: string } | null; start: string; end: string; label: string; labelAr: string; startMinute: number; orders: unknown[]; open: number; delivered: number }>();
    const now = Date.now();
    for (const r of rows) {
      const key = r.slotId;
      if (!groups.has(key)) {
        const z = zoneMap.get(r.zoneId);
        groups.set(key, {
          slotId: r.slotId, zone: z ? { id: z.id, code: z.code, nameEn: z.nameEn, nameAr: z.nameAr } : null, start: minutesToHhmm(r.startMinute), end: minutesToHhmm(r.endMinute),
          label: slotLabel(r.startMinute, r.endMinute), labelAr: slotLabel(r.startMinute, r.endMinute, 'ar'), startMinute: r.startMinute, orders: [], open: 0, delivered: 0,
        });
      }
      const g = groups.get(key)!;
      const done = ['DELIVERED', 'RETURNED', 'CANCELLED', 'RETURN_PENDING', 'RETURN_OUT'].includes(r.status);
      if (r.status === 'DELIVERED') g.delivered++;
      else if (!done) g.open++;
      g.orders.push({
        id: r.orderId, trackingNumber: r.trackingNumber, status: r.status, recipientName: r.recipientName, collectCents: r.collectCents, runsheetId: r.runsheetId,
        hero: r.courierId ? { id: r.courierId, name: r.heroName, code: r.heroCode } : null, adherence: r.adherence, deliveredAt: r.deliveredAt, source: r.source,
        atRisk: !done && r.endAt.getTime() < now + 60 * 60_000,
      });
    }
    return { day, groups: [...groups.values()].sort((a, b) => a.startMinute - b.startMinute || (a.zone?.code ?? '').localeCompare(b.zone?.code ?? '')), total: rows.length };
  }

  /** Slot adherence: delivered on time / early / late per window over a date range. */
  async report(q: SlotReportQuery) {
    const to = q.to ?? cairoToday();
    const from = q.from ?? addDays(to, -29);
    const conds = [gte(orderSlots.day, from), lte(orderSlots.day, to)];
    if (q.zoneId) conds.push(eq(orderSlots.zoneId, q.zoneId));
    const rows = await this.db
      .select({
        zoneId: orderSlots.zoneId, startMinute: orderSlots.startMinute, endMinute: orderSlots.endMinute,
        booked: sql<number>`count(*)`.mapWith(Number),
        delivered: sql<number>`sum(case when ${orderSlots.adherence} is not null then 1 else 0 end)`.mapWith(Number),
        onTime: sql<number>`sum(case when ${orderSlots.adherence} = 'ON_TIME' then 1 else 0 end)`.mapWith(Number),
        early: sql<number>`sum(case when ${orderSlots.adherence} = 'EARLY' then 1 else 0 end)`.mapWith(Number),
        late: sql<number>`sum(case when ${orderSlots.adherence} = 'LATE' then 1 else 0 end)`.mapWith(Number),
        feesCents: sql<number>`coalesce(sum(${orderSlots.feeCents}), 0)`.mapWith(Number),
      })
      .from(orderSlots)
      .where(and(...conds, isNotNull(orderSlots.slotId)))
      .groupBy(orderSlots.zoneId, orderSlots.startMinute, orderSlots.endMinute)
      .orderBy(asc(orderSlots.zoneId), asc(orderSlots.startMinute));
    const zoneMap = await loadByIds(this.db, zones, zones.id, [...new Set(rows.map((r) => r.zoneId))]);
    const data = rows.map((r) => {
      const z = zoneMap.get(r.zoneId);
      return {
        ...r, zone: z ? { id: z.id, code: z.code, nameEn: z.nameEn, nameAr: z.nameAr } : null,
        label: slotLabel(r.startMinute, r.endMinute), labelAr: slotLabel(r.startMinute, r.endMinute, 'ar'), onTimePct: percent(r.onTime, r.delivered),
      };
    }).sort((a, b) => (a.zone?.code ?? '').localeCompare(b.zone?.code ?? '') || a.startMinute - b.startMinute);
    const sum = (k: 'booked' | 'delivered' | 'onTime' | 'early' | 'late' | 'feesCents') => data.reduce((s, r) => s + r[k], 0);
    const totals = { booked: sum('booked'), delivered: sum('delivered'), onTime: sum('onTime'), early: sum('early'), late: sum('late'), feesCents: sum('feesCents') };
    return { from, to, data, totals: { ...totals, onTimePct: percent(totals.onTime, totals.delivered) } };
  }
}
