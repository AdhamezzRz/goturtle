import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { and, asc, count, desc, eq, gte, inArray, isNull, like, or, sql, type SQL } from 'drizzle-orm';
import {
  ACTIVE_INCIDENT_STATUSES, INCIDENT_PRIORITY, STAFF_ROLES, hasPermission,
  type IncidentStatus, type IncidentType, type TicketCategory, type UserRole,
} from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { couriers, heroIncidentPositions, heroIncidents, hubs, orders, ticketMessages, tickets, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { SequenceService } from '../../core/sequence.service';
import { DomainEvents } from '../../core/events';
import { config } from '../../config';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { likeEscape } from '../../db/helpers';
import type { Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { NotificationsService } from '../notifications/notifications.service';
import { PushService } from '../push/push.service';
import { SettingsService } from '../settings/settings.service';
import { CourierLocationsService } from '../couriers/courier-locations.service';
import { TicketsService, slaDue } from '../tickets/tickets.service';
import type { TicketChangedEvent } from '../tickets/tickets.events';
import type { CreateIncidentDto, IncidentLocationDto, IncidentsQueryDto, ResolveIncidentDto } from './incidents.dto';

type IncidentRow = typeof heroIncidents.$inferSelect;

/** A streamed SOS position is stored at most this often (per incident). */
export const POSITION_MIN_INTERVAL_MS = 5_000;
/** Positions returned with an incident detail (newest last). */
const POSITIONS_IN_DETAIL = 120;
/** Heroes see their reports of the last 30 days. */
const HERO_HISTORY_DAYS = 30;

/** Staff roles that see and act on incidents (everyone with live hero tracking). */
export const INCIDENT_STAFF_ROLES: UserRole[] = STAFF_ROLES.filter((r) => hasPermission(r, 'couriers.track'));

const TYPE_LABELS: Record<IncidentType, { ar: string; en: string }> = {
  SOS: { ar: 'استغاثة SOS', en: 'SOS' },
  ACCIDENT: { ar: 'حادثة', en: 'Accident' },
  ROBBERY: { ar: 'سرقة', en: 'Robbery' },
  HEALTH: { ar: 'تعب / حالة صحية', en: 'Health problem' },
  CUSTOMER_AGGRESSIVE: { ar: 'عميل عدواني', en: 'Aggressive customer' },
  VEHICLE_BREAKDOWN: { ar: 'عطل في الموتوسيكل', en: 'Vehicle breakdown' },
  PARCEL_DAMAGED: { ar: 'شحنة متضررة', en: 'Parcel damaged' },
  ADDRESS_PROBLEM: { ar: 'مشكلة في العنوان', en: 'Address problem' },
  OTHER: { ar: 'مشكلة أخرى', en: 'Other problem' },
};
const PRIORITY_AR = { URGENT: 'عاجل', HIGH: 'مهم', MEDIUM: 'عادي' } as const;

/** Support ticket category for non-SOS reports. */
const TICKET_CATEGORY: Record<IncidentType, TicketCategory> = {
  SOS: 'OTHER',
  ACCIDENT: 'OTHER',
  ROBBERY: 'LOST',
  HEALTH: 'OTHER',
  CUSTOMER_AGGRESSIVE: 'COMPLAINT',
  VEHICLE_BREAKDOWN: 'OTHER',
  PARCEL_DAMAGED: 'DAMAGED',
  ADDRESS_PROBLEM: 'INQUIRY',
  OTHER: 'OTHER',
};

const cairoTime = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
const mapLink = (lat: number | null, lng: number | null) => (lat != null && lng != null ? `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}` : '');

interface HeroInfo {
  courierId: string;
  userId: string;
  code: string;
  name: string;
  phone: string;
  homeHubId: string | null;
}

/**
 * Hero safety: SOS and "report a problem".
 *
 *  - Heroes create incidents (an open SOS is reused, a `clientRef` makes resends idempotent),
 *    stream positions while one is open and cancel it ("I'm safe").
 *  - Ops staff with live tracking (`couriers.track`) list, acknowledge and resolve them.
 *  - On create, the staff of the hero's hub (and staff without a hub) get an in-app + push
 *    alert; an SOS also goes by SMS/WhatsApp to the Ops phone in Settings → Safety.
 *    Non-SOS reports open a support ticket (Settings → Safety → ticketForReports).
 */
@Injectable()
export class IncidentsService {
  private readonly log = new Logger(IncidentsService.name);

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly sequences: SequenceService,
    private readonly events: EventEmitter2,
    private readonly notifications: NotificationsService,
    private readonly push: PushService,
    private readonly settings: SettingsService,
    private readonly locations: CourierLocationsService,
    private readonly tickets: TicketsService,
  ) {}

  // ================================================================== hero side

  /** Numbers shown on the SOS screen. */
  async contacts(courierId: string) {
    const [safety, company, hub] = await Promise.all([
      this.settings.get('safety'),
      this.settings.get('company'),
      this.db
        .select({ phone: hubs.phone, name: hubs.name, nameAr: hubs.nameAr })
        .from(couriers)
        .leftJoin(hubs, eq(hubs.id, couriers.homeHubId))
        .where(eq(couriers.id, courierId))
        .limit(1)
        .then((r) => r[0] ?? null),
    ]);
    return {
      opsPhone: safety.opsEmergencyPhone || hub?.phone || company.supportPhone || null,
      hubPhone: hub?.phone ?? null,
      policeNumber: safety.policeNumber || '122',
      ambulanceNumber: safety.ambulanceNumber || '123',
      locationIntervalSeconds: safety.sosLocationIntervalSeconds,
    };
  }

  async create(p: Principal, courierId: string, dto: CreateIncidentDto, meta: RequestMetaInfo) {
    const note = dto.note?.trim() || null;
    if (dto.type === 'OTHER' && !note) throw new DomainError('NOTE_REQUIRED', 'Describe the problem', HttpStatus.BAD_REQUEST);
    if ((dto.lat == null) !== (dto.lng == null)) throw new DomainError('INVALID_POSITION', 'Send both lat and lng', HttpStatus.BAD_REQUEST);
    const hero = await this.hero(courierId);

    if (dto.orderId) {
      const [o] = await this.db.select({ courierId: orders.courierId }).from(orders).where(eq(orders.id, dto.orderId)).limit(1);
      if (!o || o.courierId !== courierId) throw new DomainError('INVALID_ORDER', 'This order is not assigned to you', HttpStatus.BAD_REQUEST);
    }

    const result = await this.db.transaction(async (tx) => {
      // One report at a time per hero: serialises double taps and resends.
      await tx.select({ id: couriers.id }).from(couriers).where(eq(couriers.id, courierId)).for('update');
      const existing = await this.findDuplicate(tx, courierId, dto);
      if (existing) {
        if (dto.lat != null && dto.lng != null && isActive(existing.status)) await this.storePosition(tx, existing, { lat: dto.lat, lng: dto.lng, accuracyM: dto.accuracyM }, true);
        return { row: await this.loadRaw(existing.id, tx), reused: true };
      }

      const code = await this.sequences.code('IN', 'hero_incident', 6, tx);
      const now = new Date();
      const hasPos = dto.lat != null && dto.lng != null;
      const [row] = await tx
        .insert(heroIncidents)
        .values({
          code, courierId, hubId: hero.homeHubId, orderId: dto.orderId ?? null, type: dto.type, status: 'OPEN', clientRef: dto.clientRef ?? null,
          note, photoUrl: dto.photoUrl ?? null,
          lat: dto.lat ?? null, lng: dto.lng ?? null, accuracyM: dto.accuracyM ?? null,
          lastLat: dto.lat ?? null, lastLng: dto.lng ?? null, lastAccuracyM: dto.accuracyM ?? null, lastPositionAt: hasPos ? now : null,
        })
        .$returningId();
      if (hasPos) await tx.insert(heroIncidentPositions).values({ incidentId: row.id, lat: dto.lat!, lng: dto.lng!, accuracyM: dto.accuracyM ?? null, recordedAt: now });

      let ticket: { id: string; code: string } | null = null;
      if (dto.type !== 'SOS' && (await this.settings.get('safety')).ticketForReports) {
        ticket = await this.openTicket(tx, hero, { id: row.id, code, type: dto.type, note, photoUrl: dto.photoUrl ?? null, orderId: dto.orderId ?? null });
        await tx.update(heroIncidents).set({ ticketId: ticket.id }).where(eq(heroIncidents.id, row.id));
      }
      const created = await this.loadRaw(row.id, tx);
      await this.audit.record(p, { action: dto.type === 'SOS' ? 'incident.sos' : 'incident.report', entity: 'HeroIncident', entityId: row.id, after: created }, meta, tx);
      return { row: created, reused: false, ticket };
    });

    if (!result.reused) {
      if (result.ticket) {
        this.events.emit(DomainEvents.TicketCreated, {
          ticketId: result.ticket.id, code: result.ticket.code, brandId: null, orderId: result.row.orderId, change: 'created', actorType: 'COURIER', actorId: hero.userId,
          status: 'OPEN', priority: INCIDENT_PRIORITY[result.row.type], assigneeId: null,
        } satisfies TicketChangedEvent);
      }
      void this.alertCreated(result.row, hero);
      if (dto.lat != null && dto.lng != null) void this.feedTracker(courierId, dto.lat, dto.lng, dto.accuracyM);
    }
    return { ...(await this.heroView(result.row)), reused: result.reused };
  }

  /** Recent reports of the hero, newest first (active ones on top). */
  async listMine(courierId: string) {
    const since = new Date(Date.now() - HERO_HISTORY_DAYS * 86_400_000);
    const rows = await this.db
      .select()
      .from(heroIncidents)
      .where(and(eq(heroIncidents.courierId, courierId), or(gte(heroIncidents.createdAt, since), inArray(heroIncidents.status, [...ACTIVE_INCIDENT_STATUSES]))))
      .orderBy(desc(heroIncidents.createdAt), desc(heroIncidents.id))
      .limit(50);
    const views = await this.heroViews(rows);
    return { data: views.sort((a, b) => Number(isActive(b.status)) - Number(isActive(a.status))) };
  }

  async addPosition(courierId: string, id: string, dto: IncidentLocationDto) {
    const stored = await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(heroIncidents).where(and(eq(heroIncidents.id, id), eq(heroIncidents.courierId, courierId))).for('update');
      if (!row) throw notFound('Incident', id);
      if (!isActive(row.status)) throw new DomainError('INCIDENT_CLOSED', 'This report is already closed', HttpStatus.CONFLICT, { status: row.status });
      return this.storePosition(tx, row, dto, false);
    });
    void this.feedTracker(courierId, dto.lat, dto.lng, dto.accuracyM, dto.battery);
    return stored;
  }

  /** "I'm safe" — the hero closes their own SOS / withdraws a report. */
  async cancel(p: Principal, courierId: string, id: string, meta: RequestMetaInfo) {
    const out = await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(heroIncidents).where(and(eq(heroIncidents.id, id), eq(heroIncidents.courierId, courierId))).for('update');
      if (!row) throw notFound('Incident', id);
      if (row.status === 'CANCELLED') return { row, changed: false };
      if (row.status === 'RESOLVED') throw new DomainError('INCIDENT_CLOSED', 'Ops already closed this report', HttpStatus.CONFLICT, { status: row.status });
      await tx.update(heroIncidents).set({ status: 'CANCELLED', cancelledAt: new Date() }).where(eq(heroIncidents.id, id));
      const after = await this.loadRaw(id, tx);
      await this.audit.record(p, { action: 'incident.cancel', entity: 'HeroIncident', entityId: id, before: { status: row.status }, after: { status: 'CANCELLED' } }, meta, tx);
      return { row: after, changed: true };
    });
    if (out.changed) void this.alertCancelled(out.row);
    return this.heroView(out.row);
  }

  // ================================================================== ops side

  async list(q: IncidentsQueryDto) {
    const where = this.filters(q);
    const active = sql`${heroIncidents.status} in ('OPEN','ACKNOWLEDGED')`;
    const rank = sql`case when ${active} then (case ${heroIncidents.type} when 'SOS' then 0 when 'ACCIDENT' then 1 when 'ROBBERY' then 1 when 'HEALTH' then 1 when 'CUSTOMER_AGGRESSIVE' then 2 when 'VEHICLE_BREAKDOWN' then 2 else 3 end) else 9 end`;
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select()
        .from(heroIncidents)
        .where(where)
        .orderBy(asc(rank), sql`case ${heroIncidents.status} when 'OPEN' then 0 when 'ACKNOWLEDGED' then 1 else 2 end`, q.order === 'asc' ? asc(heroIncidents.createdAt) : desc(heroIncidents.createdAt), desc(heroIncidents.id))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(heroIncidents).where(where),
    ]);
    return paginate(await this.staffViews(rows), Number(n), q);
  }

  /** Cheap poll for the Ops shell banner: every active SOS plus counts. */
  async live() {
    const activeStatuses = [...ACTIVE_INCIDENT_STATUSES];
    const [sos, counts] = await Promise.all([
      this.db
        .select({
          id: heroIncidents.id, code: heroIncidents.code, status: heroIncidents.status, createdAt: heroIncidents.createdAt, lastPositionAt: heroIncidents.lastPositionAt,
          heroName: users.name, heroCode: couriers.code, heroPhone: users.phone,
        })
        .from(heroIncidents)
        .innerJoin(couriers, eq(couriers.id, heroIncidents.courierId))
        .innerJoin(users, eq(users.id, couriers.userId))
        .where(and(eq(heroIncidents.type, 'SOS'), inArray(heroIncidents.status, activeStatuses)))
        .orderBy(desc(heroIncidents.createdAt))
        .limit(20),
      this.db
        .select({ status: heroIncidents.status, n: count() })
        .from(heroIncidents)
        .where(inArray(heroIncidents.status, activeStatuses))
        .groupBy(heroIncidents.status),
    ]);
    const by = Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) as Partial<Record<IncidentStatus, number>>;
    return {
      sos: sos.map((s) => ({ id: s.id, code: s.code, status: s.status, createdAt: s.createdAt, lastPositionAt: s.lastPositionAt, hero: { name: s.heroName, code: s.heroCode, phone: s.heroPhone } })),
      open: by.OPEN ?? 0,
      acknowledged: by.ACKNOWLEDGED ?? 0,
    };
  }

  async detail(id: string) {
    const row = await this.loadRaw(id);
    const [view] = await this.staffViews([row]);
    const [positions, order, courier, hub] = await Promise.all([
      this.db
        .select({ lat: heroIncidentPositions.lat, lng: heroIncidentPositions.lng, accuracyM: heroIncidentPositions.accuracyM, battery: heroIncidentPositions.battery, recordedAt: heroIncidentPositions.recordedAt })
        .from(heroIncidentPositions)
        .where(eq(heroIncidentPositions.incidentId, id))
        .orderBy(desc(heroIncidentPositions.recordedAt), desc(heroIncidentPositions.id))
        .limit(POSITIONS_IN_DETAIL),
      row.orderId
        ? this.db
            .select({ id: orders.id, trackingNumber: orders.trackingNumber, status: orders.status, recipientName: orders.recipientName, addressLine: orders.addressLine, lat: orders.lat, lng: orders.lng })
            .from(orders)
            .where(eq(orders.id, row.orderId))
            .limit(1)
            .then((r) => r[0] ?? null)
        : null,
      this.db
        .select({ vehicleType: couriers.vehicleType, vehiclePlate: couriers.vehiclePlate, availability: couriers.availability, lastLat: couriers.lastLat, lastLng: couriers.lastLng, lastSeenAt: couriers.lastSeenAt, emergencyContact: couriers.emergencyContact })
        .from(couriers)
        .where(eq(couriers.id, row.courierId))
        .limit(1)
        .then((r) => r[0] ?? null),
      row.hubId ? this.db.select({ id: hubs.id, name: hubs.name, nameAr: hubs.nameAr, phone: hubs.phone, lat: hubs.lat, lng: hubs.lng }).from(hubs).where(eq(hubs.id, row.hubId)).limit(1).then((r) => r[0] ?? null) : null,
    ]);
    return {
      ...view,
      hero: { ...view.hero, ...courier },
      hub,
      order,
      positions: positions.reverse(),
    };
  }

  async acknowledge(p: Principal, id: string, meta: RequestMetaInfo) {
    const userId = p.kind === 'user' ? p.userId : null;
    const row = await this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(heroIncidents).where(eq(heroIncidents.id, id)).for('update');
      if (!before) throw notFound('Incident', id);
      if (before.status !== 'OPEN') throw new DomainError('INCIDENT_NOT_OPEN', before.status === 'ACKNOWLEDGED' ? 'Someone at Ops already acknowledged this' : 'This incident is closed', HttpStatus.CONFLICT, { status: before.status });
      await tx.update(heroIncidents).set({ status: 'ACKNOWLEDGED', acknowledgedAt: new Date(), acknowledgedById: userId }).where(eq(heroIncidents.id, id));
      await this.audit.record(p, { action: 'incident.acknowledge', entity: 'HeroIncident', entityId: id, before: { status: before.status }, after: { status: 'ACKNOWLEDGED' } }, meta, tx);
      return this.loadRaw(id, tx);
    });
    void this.tellHero(row, 'incident_acknowledged', { staff: p.name.split(' ')[0] ?? p.name, code: row.code });
    return this.detail(id);
  }

  async resolve(p: Principal, id: string, dto: ResolveIncidentDto, meta: RequestMetaInfo) {
    const userId = p.kind === 'user' ? p.userId : null;
    const note = dto.note.trim();
    const row = await this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(heroIncidents).where(eq(heroIncidents.id, id)).for('update');
      if (!before) throw notFound('Incident', id);
      if (!isActive(before.status)) throw new DomainError('INCIDENT_CLOSED', 'This incident is already closed', HttpStatus.CONFLICT, { status: before.status });
      const now = new Date();
      await tx
        .update(heroIncidents)
        .set({ status: 'RESOLVED', resolvedAt: now, resolvedById: userId, resolutionNote: note, acknowledgedAt: before.acknowledgedAt ?? now, acknowledgedById: before.acknowledgedById ?? userId })
        .where(eq(heroIncidents.id, id));
      await this.audit.record(p, { action: 'incident.resolve', entity: 'HeroIncident', entityId: id, before: { status: before.status }, after: { status: 'RESOLVED', note } }, meta, tx);
      return this.loadRaw(id, tx);
    });
    if (row.ticketId) {
      // The support ticket follows the incident (internal note + resolved), through the tickets module.
      try {
        await this.tickets.reply(p, row.ticketId, { body: `Incident ${row.code} resolved: ${note}`, isInternal: true }, meta);
        await this.tickets.setStatus(p, row.ticketId, 'RESOLVED', meta);
      } catch (err) {
        this.log.warn(`closing ticket of ${row.code} failed: ${err instanceof Error ? err.message : err}`);
      }
    }
    void this.tellHero(row, 'incident_resolved', { code: row.code, note });
    return this.detail(id);
  }

  // ================================================================== helpers

  private filters(q: IncidentsQueryDto): SQL | undefined {
    const conds: SQL[] = [];
    if (q.status === 'active') conds.push(inArray(heroIncidents.status, [...ACTIVE_INCIDENT_STATUSES]));
    if (q.status === 'open') conds.push(eq(heroIncidents.status, 'OPEN'));
    if (q.status === 'acknowledged') conds.push(eq(heroIncidents.status, 'ACKNOWLEDGED'));
    if (q.status === 'resolved') conds.push(inArray(heroIncidents.status, ['RESOLVED', 'CANCELLED']));
    if (q.type) conds.push(eq(heroIncidents.type, q.type));
    if (q.hubId) conds.push(eq(heroIncidents.hubId, q.hubId));
    if (q.courierId) conds.push(eq(heroIncidents.courierId, q.courierId));
    if (q.q?.trim()) {
      const term = `%${likeEscape(q.q.trim())}%`;
      const heroes = this.db
        .select({ id: couriers.id })
        .from(couriers)
        .innerJoin(users, eq(users.id, couriers.userId))
        .where(or(like(users.name, term), like(couriers.code, term), like(users.phone, term)));
      conds.push(or(like(heroIncidents.code, term), inArray(heroIncidents.courierId, heroes))!);
    }
    return conds.length ? and(...conds) : undefined;
  }

  private async findDuplicate(tx: DbOrTx, courierId: string, dto: CreateIncidentDto): Promise<IncidentRow | null> {
    if (dto.clientRef) {
      const [same] = await tx.select().from(heroIncidents).where(and(eq(heroIncidents.courierId, courierId), eq(heroIncidents.clientRef, dto.clientRef))).limit(1);
      if (same) return same;
    }
    if (dto.type === 'SOS') {
      const [open] = await tx
        .select()
        .from(heroIncidents)
        .where(and(eq(heroIncidents.courierId, courierId), eq(heroIncidents.type, 'SOS'), inArray(heroIncidents.status, [...ACTIVE_INCIDENT_STATUSES])))
        .orderBy(desc(heroIncidents.createdAt))
        .limit(1);
      if (open) return open;
    }
    return null;
  }

  private async storePosition(tx: DbOrTx, row: IncidentRow, pos: { lat: number; lng: number; accuracyM?: number; battery?: number }, lenient: boolean) {
    const now = new Date();
    if (row.lastPositionAt && now.getTime() - row.lastPositionAt.getTime() < POSITION_MIN_INTERVAL_MS) {
      if (lenient) return { stored: false, at: row.lastPositionAt };
      throw new DomainError('LOCATION_TOO_FREQUENT', 'Send your position at most every 5 seconds', HttpStatus.TOO_MANY_REQUESTS, {
        retryAfterSeconds: Math.ceil((POSITION_MIN_INTERVAL_MS - (now.getTime() - row.lastPositionAt.getTime())) / 1000),
      });
    }
    await tx.insert(heroIncidentPositions).values({ incidentId: row.id, lat: pos.lat, lng: pos.lng, accuracyM: pos.accuracyM ?? null, battery: pos.battery ?? null, recordedAt: now });
    await tx.update(heroIncidents).set({ lastLat: pos.lat, lastLng: pos.lng, lastAccuracyM: pos.accuracyM ?? null, lastPositionAt: now }).where(eq(heroIncidents.id, row.id));
    return { stored: true, at: now };
  }

  /** The control tower keeps showing the hero where the SOS says they are. Never throws. */
  private async feedTracker(courierId: string, lat: number, lng: number, accuracy?: number, battery?: number) {
    try {
      await this.locations.ingest(courierId, [{ lat, lng, accuracy: accuracy ?? null, battery: battery ?? null }]);
    } catch (err) {
      this.log.warn(`tracker update for ${courierId} failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async openTicket(tx: DbOrTx, hero: HeroInfo, inc: { id: string; code: string; type: IncidentType; note: string | null; photoUrl: string | null; orderId: string | null }) {
    const priority = INCIDENT_PRIORITY[inc.type];
    const code = await this.sequences.code('TK', 'ticket', 6, tx);
    let customerId: string | null = null;
    let tn: string | null = null;
    if (inc.orderId) {
      const [o] = await tx.select({ customerId: orders.customerId, tn: orders.trackingNumber }).from(orders).where(eq(orders.id, inc.orderId)).limit(1);
      customerId = o?.customerId ?? null;
      tn = o?.tn ?? null;
    }
    const label = TYPE_LABELS[inc.type].en;
    const [row] = await tx
      .insert(tickets)
      .values({
        code, subject: `Hero report: ${label} — ${hero.name} (${hero.code})${tn ? ` · ${tn}` : ''}`.slice(0, 200), category: TICKET_CATEGORY[inc.type], priority, status: 'OPEN',
        // brandId stays empty: hero reports are internal until Ops decides to involve the brand.
        orderId: inc.orderId, brandId: null, customerId, openedById: hero.userId, openedByType: 'COURIER', contactName: hero.name, contactPhone: hero.phone,
        slaDueAt: slaDue(new Date(), priority),
      })
      .$returningId();
    await tx.insert(ticketMessages).values({
      ticketId: row.id, authorId: hero.userId, authorType: 'COURIER', authorName: hero.name, isInternal: false,
      body: inc.note ?? `${label} reported from the hero app.`, attachments: inc.photoUrl ? [inc.photoUrl] : null,
    });
    await tx.insert(ticketMessages).values({
      ticketId: row.id, authorType: 'SYSTEM', authorName: 'GoTurtle', isInternal: true,
      body: `Opened from hero incident ${inc.code}. Acknowledge and resolve it in Incidents: /ops/incidents/${inc.id}`,
    });
    return { id: row.id, code };
  }

  private async hero(courierId: string): Promise<HeroInfo> {
    const [h] = await this.db
      .select({ courierId: couriers.id, userId: users.id, code: couriers.code, name: users.name, phone: users.phone, homeHubId: couriers.homeHubId })
      .from(couriers)
      .innerJoin(users, eq(users.id, couriers.userId))
      .where(eq(couriers.id, courierId))
      .limit(1);
    if (!h) throw notFound('Hero', courierId);
    return h;
  }

  /** Active staff who act on incidents: those of the hero's hub and those not tied to a hub. */
  private async staffFor(hubId: string | null): Promise<string[]> {
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.role, INCIDENT_STAFF_ROLES), eq(users.status, 'ACTIVE'), hubId ? or(isNull(users.hubId), eq(users.hubId, hubId)) : undefined))
      .limit(500);
    return rows.map((r) => r.id);
  }

  private async alertCreated(row: IncidentRow, hero: HeroInfo) {
    try {
      const staff = await this.staffFor(row.hubId);
      const link = `/ops/incidents/${row.id}`;
      const data = { incidentId: row.id, link, type: row.type };
      if (row.type === 'SOS') {
        const vars = { hero: hero.name, heroCode: hero.code, phone: hero.phone, code: row.code, time: cairoTime(row.createdAt) };
        await this.notifications.inApp(staff, 'incident_sos', vars, { data, orderId: row.orderId });
        await this.push.notifyUsers(staff, 'incident_sos', vars, { url: link, tag: `incident-${row.id}`, urgency: 'high' });
        const safety = await this.settings.get('safety');
        if (safety.sosAlertPhone) {
          await this.notifications.sendNow({
            channel: safety.sosAlertChannel, to: safety.sosAlertPhone, template: 'incident_sos_sms', locale: 'en',
            vars: { hero: hero.name, heroCode: hero.code, phone: hero.phone, map: mapLink(row.lat, row.lng), link: `${config.appUrl}${link}` },
            data: { incidentId: row.id },
          });
        }
        return;
      }
      const priority = INCIDENT_PRIORITY[row.type];
      let orderRef = '';
      if (row.orderId) {
        const [o] = await this.db.select({ tn: orders.trackingNumber }).from(orders).where(eq(orders.id, row.orderId)).limit(1);
        if (o) orderRef = ` · ${o.tn}`;
      }
      const vars = {
        hero: hero.name, heroCode: hero.code, code: row.code, note: row.note ?? '-', orderRef,
        typeAr: TYPE_LABELS[row.type].ar, typeEn: TYPE_LABELS[row.type].en, priorityAr: PRIORITY_AR[priority], priorityEn: priority.toLowerCase(),
      };
      await this.notifications.inApp(staff, 'incident_reported', vars, { data, orderId: row.orderId });
      await this.push.notifyUsers(staff, 'incident_reported', vars, { url: link, tag: `incident-${row.id}`, urgency: priority === 'MEDIUM' ? 'normal' : 'high' });
    } catch (err) {
      this.log.error(`alerts for incident ${row.code} failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async alertCancelled(row: IncidentRow) {
    try {
      const hero = await this.hero(row.courierId);
      const staff = await this.staffFor(row.hubId);
      const vars = { hero: hero.name, heroCode: hero.code, code: row.code };
      const link = `/ops/incidents/${row.id}`;
      await this.notifications.inApp(staff, 'incident_cancelled', vars, { data: { incidentId: row.id, link } });
      if (row.type === 'SOS') await this.push.notifyUsers(staff, 'incident_cancelled', vars, { url: link, tag: `incident-${row.id}` });
    } catch (err) {
      this.log.error(`cancel alerts for incident ${row.code} failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async tellHero(row: IncidentRow, template: 'incident_acknowledged' | 'incident_resolved', vars: Record<string, string>) {
    try {
      const [c] = await this.db.select({ userId: couriers.userId }).from(couriers).where(eq(couriers.id, row.courierId)).limit(1);
      if (!c) return;
      await this.notifications.inApp([c.userId], template, vars, { data: { incidentId: row.id, link: '/hero/me' } });
      await this.push.notifyUsers([c.userId], template, vars, { url: '/hero/me', tag: `incident-${row.id}`, urgency: row.type === 'SOS' ? 'high' : 'normal' });
    } catch (err) {
      this.log.error(`hero update for incident ${row.code} failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async loadRaw(id: string, db: DbOrTx = this.db): Promise<IncidentRow> {
    const [row] = await db.select().from(heroIncidents).where(eq(heroIncidents.id, id)).limit(1);
    if (!row) throw notFound('Incident', id);
    return row;
  }

  private async orderRefs(rows: IncidentRow[]) {
    const ids = [...new Set(rows.map((r) => r.orderId).filter((x): x is string => !!x))];
    if (!ids.length) return new Map<string, { id: string; trackingNumber: string }>();
    const list = await this.db.select({ id: orders.id, trackingNumber: orders.trackingNumber }).from(orders).where(inArray(orders.id, ids));
    return new Map(list.map((o) => [o.id, o]));
  }

  private async heroView(row: IncidentRow) {
    return (await this.heroViews([row]))[0];
  }

  /** What the hero sees: no staff ids, the Ops note once resolved. */
  private async heroViews(rows: IncidentRow[]) {
    const orderMap = await this.orderRefs(rows);
    return rows.map((r) => ({
      id: r.id, code: r.code, type: r.type, status: r.status, priority: INCIDENT_PRIORITY[r.type], note: r.note, photoUrl: r.photoUrl,
      order: r.orderId ? orderMap.get(r.orderId) ?? null : null,
      lastPositionAt: r.lastPositionAt, createdAt: r.createdAt, acknowledgedAt: r.acknowledgedAt, resolvedAt: r.resolvedAt, cancelledAt: r.cancelledAt,
      resolutionNote: r.resolutionNote,
    }));
  }

  private async staffViews(rows: IncidentRow[]) {
    if (!rows.length) return [];
    const courierIds = [...new Set(rows.map((r) => r.courierId))];
    const staffIds = [...new Set(rows.flatMap((r) => [r.acknowledgedById, r.resolvedById]).filter((x): x is string => !!x))];
    const hubIds = [...new Set(rows.map((r) => r.hubId).filter((x): x is string => !!x))];
    const ticketIds = [...new Set(rows.map((r) => r.ticketId).filter((x): x is string => !!x))];
    const [heroes, staff, hubList, ticketList, orderMap] = await Promise.all([
      this.db
        .select({ id: couriers.id, userId: users.id, code: couriers.code, name: users.name, phone: users.phone, avatarUrl: users.avatarUrl })
        .from(couriers)
        .innerJoin(users, eq(users.id, couriers.userId))
        .where(inArray(couriers.id, courierIds)),
      staffIds.length ? this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, staffIds)) : [],
      hubIds.length ? this.db.select({ id: hubs.id, name: hubs.name, nameAr: hubs.nameAr }).from(hubs).where(inArray(hubs.id, hubIds)) : [],
      ticketIds.length ? this.db.select({ id: tickets.id, code: tickets.code, status: tickets.status }).from(tickets).where(inArray(tickets.id, ticketIds)) : [],
      this.orderRefs(rows),
    ]);
    const heroMap = new Map(heroes.map((h) => [h.id, h]));
    const staffMap = new Map(staff.map((s) => [s.id, s]));
    const hubMap = new Map(hubList.map((h) => [h.id, h]));
    const ticketMap = new Map(ticketList.map((t) => [t.id, t]));
    return rows.map((r) => {
      const h = heroMap.get(r.courierId);
      return {
        id: r.id, code: r.code, type: r.type, status: r.status, priority: INCIDENT_PRIORITY[r.type], note: r.note, photoUrl: r.photoUrl,
        lat: r.lat, lng: r.lng, accuracyM: r.accuracyM, lastLat: r.lastLat, lastLng: r.lastLng, lastAccuracyM: r.lastAccuracyM, lastPositionAt: r.lastPositionAt,
        createdAt: r.createdAt, acknowledgedAt: r.acknowledgedAt, resolvedAt: r.resolvedAt, cancelledAt: r.cancelledAt, resolutionNote: r.resolutionNote,
        hero: { id: r.courierId, userId: h?.userId ?? null, code: h?.code ?? '', name: h?.name ?? '', phone: h?.phone ?? '', avatarUrl: h?.avatarUrl ?? null },
        hub: r.hubId ? hubMap.get(r.hubId) ?? null : null,
        order: r.orderId ? orderMap.get(r.orderId) ?? null : null,
        ticket: r.ticketId ? ticketMap.get(r.ticketId) ?? null : null,
        acknowledgedBy: r.acknowledgedById ? staffMap.get(r.acknowledgedById) ?? null : null,
        resolvedBy: r.resolvedById ? staffMap.get(r.resolvedById) ?? null : null,
      };
    });
  }
}

const isActive = (s: IncidentStatus) => ACTIVE_INCIDENT_STATUSES.includes(s);
