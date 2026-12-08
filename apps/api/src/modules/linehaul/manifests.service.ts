import { ForbiddenException, HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, like, ne, notInArray, or, sql } from 'drizzle-orm';
import { isValidTrackingNumber, normalizeEgyptPhone, normalizeTrackingNumber, type OrderStatus } from '@goturtle/shared';
import type { Db, DbOrTx, Tx } from '../../db/client';
import { brands, hubs, lhBags, lhItems, lhManifests, orders, zones } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { SequenceService } from '../../core/sequence.service';
import { DomainError, notFound } from '../../common/errors';
import { actorFromPrincipal } from '../../common/actor';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { offsetOf, paginate } from '../../common/pagination';
import { likeEscape, loadByIds, whereAll } from '../../db/helpers';
import { newId } from '../../db/columns';
import { OrderWorkflowService, type TransitionContext } from '../orders/order-workflow.service';
import { affected, withTag } from '../orders/ops-kit';
import { NetworkService } from '../network/network.service';
import { ACTIVE_ITEM_STATUSES, IntercityService } from './intercity.service';
import type { CandidatesQuery, CreateManifestDto, DispatchManifestDto, ManifestListQuery, ReceiveScanDto, ScanIntoBagDto, SealBagDto } from './linehaul.dto';

type ManifestRow = typeof lhManifests.$inferSelect;
type BagRow = typeof lhBags.$inferSelect;
type HubRow = typeof hubs.$inferSelect;

/** Statuses that take a bagged parcel back off an open manifest (it is not travelling any more). */
const UNBAG_ON: readonly OrderStatus[] = ['ON_HOLD', 'RETURN_PENDING', 'LOST', 'DAMAGED', 'CANCELLED'];
const CANDIDATE_LIMIT = 300;

/**
 * Hub-to-hub line-haul: the origin hub bags parcels onto a manifest, seals the bags and dispatches
 * the truck; the destination hub scans bags and parcels in, and closing the manifest marks what did
 * not arrive as missing. Order statuses never change here: the parcel stays RECEIVED_AT_HUB, its hub
 * moves on arrival (as an inbound transfer scan does) and every step is written to the order
 * timeline. The `linehaul.route` guard keeps bagged / travelling parcels out of last-mile dispatch.
 */
@Injectable()
export class ManifestsService implements OnModuleInit {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly seq: SequenceService,
    private readonly workflow: OrderWorkflowService,
    private readonly network: NetworkService,
    private readonly intercity: IntercityService,
  ) {}

  onModuleInit() {
    this.workflow.registerEffect('linehaul.unbag', (ctx) => this.unbagEffect(ctx));
  }

  // ------------------------------------------------------------------ helpers

  /** Operators tied to a hub act only there; managers without a hub act anywhere. */
  private assertHub(p: Principal, hubId: string, side: 'origin' | 'destination') {
    if (p.kind === 'user' && p.hubId && p.hubId !== hubId) {
      throw new ForbiddenException({ code: 'WRONG_HUB', message: side === 'origin' ? 'Only the loading hub can change this manifest' : 'Only the receiving hub can scan this manifest in' });
    }
  }

  private async hub(id: string, db: DbOrTx = this.db): Promise<HubRow> {
    const [h] = await db.select().from(hubs).where(or(eq(hubs.id, id), eq(hubs.code, id.toUpperCase()))).limit(1);
    if (!h) throw notFound('Hub', id);
    return h;
  }

  private async manifestFor(id: string, db: DbOrTx = this.db, lock = false): Promise<ManifestRow> {
    const q = db.select().from(lhManifests).where(or(eq(lhManifests.id, id), eq(lhManifests.code, id.toUpperCase()))).limit(1);
    const [m] = lock ? await q.for('update') : await q;
    if (!m) throw notFound('Manifest', id);
    return m;
  }

  private async orderByCode(raw: string, db: DbOrTx = this.db) {
    const tn = normalizeTrackingNumber(raw);
    if (!isValidTrackingNumber(tn)) throw new DomainError('INVALID_TRACKING_NUMBER', `${raw} is not a valid tracking number`, HttpStatus.BAD_REQUEST);
    const [o] = await db.select().from(orders).where(eq(orders.trackingNumber, tn)).limit(1);
    if (!o) throw notFound('Order', tn);
    return o;
  }

  private async refreshCounts(tx: DbOrTx, manifestId: string) {
    const rows = await tx.select({ status: lhItems.status, n: count() }).from(lhItems).where(eq(lhItems.manifestId, manifestId)).groupBy(lhItems.status);
    const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)])) as Record<string, number>;
    const [{ bags }] = await tx.select({ bags: count() }).from(lhBags).where(eq(lhBags.manifestId, manifestId));
    const onManifest = (by.BAGGED ?? 0) + (by.IN_TRANSIT ?? 0) + (by.RECEIVED ?? 0) + (by.DAMAGED ?? 0) + (by.MISSING ?? 0);
    await tx
      .update(lhManifests)
      .set({ bagsCount: Number(bags), ordersCount: onManifest, receivedCount: (by.RECEIVED ?? 0) + (by.DAMAGED ?? 0), missingCount: by.MISSING ?? 0, extraCount: by.EXTRA ?? 0, damagedCount: by.DAMAGED ?? 0 })
      .where(eq(lhManifests.id, manifestId));
  }

  private async refreshBag(tx: DbOrTx, bagId: string) {
    const [{ n }] = await tx.select({ n: count() }).from(lhItems).where(eq(lhItems.bagId, bagId));
    await tx.update(lhBags).set({ ordersCount: Number(n) }).where(eq(lhBags.id, bagId));
  }

  // ------------------------------------------------------------------ read models

  async list(q: ManifestListQuery) {
    let metroHubs: string[] | null = null;
    if (q.metroId) {
      const topo = await this.intercity.topology();
      metroHubs = [...topo.hubMetro.entries()].filter(([, m]) => m === q.metroId).map(([h]) => h);
      if (!metroHubs.length) metroHubs = ['-'];
    }
    const term = q.q?.trim();
    const where = whereAll(
      q.status ? eq(lhManifests.status, q.status) : undefined,
      q.hubId && q.direction === 'outbound' ? eq(lhManifests.originHubId, q.hubId) : undefined,
      q.hubId && q.direction === 'inbound' ? eq(lhManifests.destHubId, q.hubId) : undefined,
      q.hubId && !q.direction ? or(eq(lhManifests.originHubId, q.hubId), eq(lhManifests.destHubId, q.hubId)) : undefined,
      metroHubs ? or(inArray(lhManifests.originHubId, metroHubs), inArray(lhManifests.destHubId, metroHubs)) : undefined,
      term ? or(like(lhManifests.code, `%${likeEscape(term)}%`), like(lhManifests.vehiclePlate, `%${likeEscape(term)}%`), like(lhManifests.driverName, `%${likeEscape(term)}%`)) : undefined,
    );
    const [rows, [{ n }], counts] = await Promise.all([
      this.db.select().from(lhManifests).where(where).orderBy(q.order === 'asc' ? asc(lhManifests.createdAt) : desc(lhManifests.createdAt), desc(lhManifests.id)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(lhManifests).where(where),
      this.db.select({ status: lhManifests.status, n: count() }).from(lhManifests).where(whereAll(
        q.hubId ? (q.direction === 'outbound' ? eq(lhManifests.originHubId, q.hubId) : q.direction === 'inbound' ? eq(lhManifests.destHubId, q.hubId) : or(eq(lhManifests.originHubId, q.hubId), eq(lhManifests.destHubId, q.hubId))) : undefined,
        metroHubs ? or(inArray(lhManifests.originHubId, metroHubs), inArray(lhManifests.destHubId, metroHubs)) : undefined,
      )).groupBy(lhManifests.status),
    ]);
    return { ...paginate(await this.present(rows), Number(n), q), counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
  }

  private async present(rows: ManifestRow[]) {
    const hubMap = await loadByIds(this.db, hubs, hubs.id, rows.flatMap((r) => [r.originHubId, r.destHubId]));
    const topo = await this.intercity.topology();
    const ref = (id: string) => {
      const h = hubMap.get(id);
      const metro = topo.metros.get(topo.hubMetro.get(id) ?? '');
      return h ? { id: h.id, code: h.code, name: h.name, nameAr: h.nameAr, metro: metro ? { id: metro.id, code: metro.code, nameEn: metro.nameEn, nameAr: metro.nameAr } : null } : null;
    };
    return rows.map((r) => {
      const origin = ref(r.originHubId);
      const dest = ref(r.destHubId);
      return { ...r, origin, dest, intercity: !!origin?.metro && !!dest?.metro && origin.metro.id !== dest.metro.id };
    });
  }

  async detail(id: string) {
    const m = await this.manifestFor(id);
    const [presented] = await this.present([m]);
    const [bagRows, itemRows] = await Promise.all([
      this.db.select().from(lhBags).where(eq(lhBags.manifestId, m.id)).orderBy(asc(lhBags.createdAt)),
      this.db
        .select({
          id: lhItems.id, bagId: lhItems.bagId, status: lhItems.status, note: lhItems.note, receivedAt: lhItems.receivedAt, createdAt: lhItems.createdAt,
          orderId: orders.id, trackingNumber: orders.trackingNumber, orderStatus: orders.status, recipientName: orders.recipientName, codAmountCents: orders.codAmountCents,
          brandId: orders.brandId, zoneCode: zones.code, zoneNameEn: zones.nameEn, zoneNameAr: zones.nameAr,
        })
        .from(lhItems)
        .innerJoin(orders, eq(orders.id, lhItems.orderId))
        .innerJoin(zones, eq(zones.id, orders.zoneId))
        .where(eq(lhItems.manifestId, m.id))
        .orderBy(asc(lhItems.createdAt)),
    ]);
    const brandMap = await loadByIds(this.db, brands, brands.id, itemRows.map((i) => i.brandId));
    const items = itemRows.map(({ brandId, ...i }) => ({ ...i, brand: brandMap.get(brandId) ? { id: brandId, code: brandMap.get(brandId)!.code, name: brandMap.get(brandId)!.name } : null }));
    const bags = bagRows.map((b) => ({ ...b, items: items.filter((i) => i.bagId === b.id) }));
    return { ...presented, bags, extras: items.filter((i) => i.status === 'EXTRA'), pending: items.filter((i) => i.status === 'IN_TRANSIT').length };
  }

  /**
   * Parcels sitting at a hub whose delivery zone belongs to another hub and that are not on a
   * manifest yet, grouped by the hub that serves them.
   */
  async candidates(q: CandidatesQuery, p: Principal) {
    const hubId = q.hubId ?? (p.kind === 'user' ? p.hubId : null);
    if (!hubId) throw new DomainError('HUB_REQUIRED', 'Choose the loading hub', HttpStatus.BAD_REQUEST, { field: 'hubId' });
    const origin = await this.hub(hubId);
    const topo = await this.intercity.topology();
    const active = this.db.select({ orderId: lhItems.orderId }).from(lhItems).where(inArray(lhItems.status, [...ACTIVE_ITEM_STATUSES]));
    const rows = await this.db
      .select({
        id: orders.id, trackingNumber: orders.trackingNumber, recipientName: orders.recipientName, codAmountCents: orders.codAmountCents, promisedBy: orders.promisedBy,
        createdAt: orders.createdAt, zoneId: zones.id, zoneCode: zones.code, zoneNameEn: zones.nameEn, zoneNameAr: zones.nameAr, destHubId: zones.hubId,
      })
      .from(orders)
      .innerJoin(zones, eq(zones.id, orders.zoneId))
      .where(and(
        eq(orders.hubId, origin.id), eq(orders.status, 'RECEIVED_AT_HUB'), ne(zones.hubId, origin.id),
        q.destHubId ? eq(zones.hubId, q.destHubId) : undefined,
        notInArray(orders.id, active),
      ))
      .orderBy(asc(orders.promisedBy), asc(orders.createdAt))
      .limit(CANDIDATE_LIMIT);
    const filtered = q.metroId ? rows.filter((r) => topo.zoneMetro.get(r.zoneId) === q.metroId) : rows;
    const hubMap = await loadByIds(this.db, hubs, hubs.id, filtered.map((r) => r.destHubId!).filter(Boolean));
    const groups = new Map<string, { hub: { id: string; code: string; name: string; nameAr: string | null }; intercity: boolean; metro: { code: string; nameEn: string; nameAr: string } | null; orders: typeof filtered }>();
    const originMetro = topo.hubMetro.get(origin.id);
    for (const r of filtered) {
      const h = hubMap.get(r.destHubId!);
      if (!h) continue;
      const metroId = topo.hubMetro.get(h.id);
      const metro = metroId ? topo.metros.get(metroId) : undefined;
      const g = groups.get(h.id) ?? { hub: { id: h.id, code: h.code, name: h.name, nameAr: h.nameAr }, intercity: !!originMetro && !!metroId && originMetro !== metroId, metro: metro ? { code: metro.code, nameEn: metro.nameEn, nameAr: metro.nameAr } : null, orders: [] };
      g.orders.push(r);
      groups.set(h.id, g);
    }
    return {
      origin: { id: origin.id, code: origin.code, name: origin.name, nameAr: origin.nameAr },
      groups: [...groups.values()].sort((a, b) => Number(b.intercity) - Number(a.intercity) || b.orders.length - a.orders.length).map((g) => ({ ...g, count: g.orders.length })),
    };
  }

  /** Floor counters for the Transfers page. */
  async overview(p: Principal, hubId?: string) {
    const hub = hubId ?? (p.kind === 'user' ? p.hubId : null) ?? undefined;
    const statusCounts = async (col: typeof lhManifests.originHubId | typeof lhManifests.destHubId) =>
      Object.fromEntries((await this.db.select({ status: lhManifests.status, n: count() }).from(lhManifests).where(hub ? eq(col, hub) : undefined).groupBy(lhManifests.status)).map((r) => [r.status, Number(r.n)])) as Record<string, number>;
    const [out, inb] = await Promise.all([statusCounts(lhManifests.originHubId), statusCounts(lhManifests.destHubId)]);
    let waiting = 0;
    if (hub) {
      const c = await this.candidates({ hubId: hub }, p);
      waiting = c.groups.reduce((a, g) => a + g.count, 0);
    }
    return { hubId: hub ?? null, outbound: { open: out.OPEN ?? 0, inTransit: out.IN_TRANSIT ?? 0 }, inbound: { inTransit: inb.IN_TRANSIT ?? 0, receiving: inb.RECEIVING ?? 0 }, waiting };
  }

  // ------------------------------------------------------------------ building (origin hub)

  async create(dto: CreateManifestDto, p: Principal, meta: RequestMetaInfo) {
    const originId = dto.originHubId ?? (p.kind === 'user' ? p.hubId : null);
    if (!originId) throw new DomainError('HUB_REQUIRED', 'Choose the loading hub', HttpStatus.BAD_REQUEST, { field: 'originHubId' });
    const [origin, dest] = await Promise.all([this.hub(originId), this.hub(dto.destHubId)]);
    this.assertHub(p, origin.id, 'origin');
    if (origin.id === dest.id) throw new DomainError('SAME_HUB', 'The truck must go to another hub', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'destHubId' });
    if (!origin.isActive || !dest.isActive) throw new DomainError('HUB_INACTIVE', 'Both hubs must be active', HttpStatus.UNPROCESSABLE_ENTITY);
    const driverPhone = this.phone(dto.driverPhone);
    const id = newId();
    const code = await this.seq.code('TM', 'lh_manifest');
    await this.db.transaction(async (tx) => {
      await tx.insert(lhManifests).values({
        id, code, originHubId: origin.id, destHubId: dest.id, vehicleType: dto.vehicleType ?? null, vehiclePlate: dto.vehiclePlate || null,
        driverName: dto.driverName || null, driverPhone, notes: dto.notes || null, createdById: principalUserId(p),
      });
      await this.audit.record(p, { action: 'manifest.create', entity: 'Manifest', entityId: id, after: { code, origin: origin.code, dest: dest.code } }, meta, tx);
    });
    return this.detail(id);
  }

  private phone(raw: string | undefined) {
    if (!raw) return null;
    const e164 = normalizeEgyptPhone(raw);
    if (!e164) throw new DomainError('INVALID_PHONE', `${raw} is not a valid Egyptian phone number`, HttpStatus.BAD_REQUEST, { field: 'driverPhone' });
    return e164;
  }

  async addBag(id: string, p: Principal, meta: RequestMetaInfo) {
    const m = await this.manifestFor(id);
    this.assertHub(p, m.originHubId, 'origin');
    const bagId = newId();
    const code = await this.seq.code('BG', 'lh_bag');
    await this.db.transaction(async (tx) => {
      const locked = await this.manifestFor(m.id, tx, true);
      if (locked.status !== 'OPEN') throw new DomainError('MANIFEST_NOT_OPEN', `${m.code} has already left`, HttpStatus.CONFLICT, { status: locked.status });
      await tx.insert(lhBags).values({ id: bagId, code, originHubId: m.originHubId, destHubId: m.destHubId, manifestId: m.id, createdById: principalUserId(p) });
      await this.refreshCounts(tx, m.id);
      await this.audit.record(p, { action: 'manifest.bag', entity: 'Manifest', entityId: m.id, after: { bag: code } }, meta, tx);
    });
    const [bag] = await this.db.select().from(lhBags).where(eq(lhBags.id, bagId));
    return bag;
  }

  /** Scan a parcel into a bag of an open manifest. */
  async scanIntoBag(id: string, dto: ScanIntoBagDto, p: Principal, meta: RequestMetaInfo) {
    const m = await this.manifestFor(id);
    this.assertHub(p, m.originHubId, 'origin');
    const found = await this.orderByCode(dto.code);
    const actor = actorFromPrincipal(p);
    const [origin, dest] = await Promise.all([this.hub(m.originHubId), this.hub(m.destHubId)]);
    const result = await this.workflow.run(async (tx) => {
      const locked = await this.manifestFor(m.id, tx, true);
      if (locked.status !== 'OPEN') throw new DomainError('MANIFEST_NOT_OPEN', `${m.code} has already left`, HttpStatus.CONFLICT, { status: locked.status });
      const o = await this.workflow.lock(tx, found.id);
      const [existing] = await tx.select({ id: lhItems.id, manifestId: lhItems.manifestId, status: lhItems.status }).from(lhItems)
        .where(and(eq(lhItems.orderId, o.id), inArray(lhItems.status, [...ACTIVE_ITEM_STATUSES]))).limit(1);
      if (existing?.manifestId === m.id) return { alreadyScanned: true, order: o, bag: null as BagRow | null };
      if (existing) {
        const [other] = await tx.select({ code: lhManifests.code }).from(lhManifests).where(eq(lhManifests.id, existing.manifestId!));
        throw new DomainError('ON_ANOTHER_MANIFEST', `${o.trackingNumber} is already on ${other?.code ?? 'another manifest'}`, HttpStatus.CONFLICT, { manifest: other?.code });
      }
      if (o.status !== 'RECEIVED_AT_HUB' || o.hubId !== m.originHubId) {
        throw new DomainError('NOT_AT_HUB', `${o.trackingNumber} is not sitting at ${origin.code} (it is ${o.status})`, HttpStatus.CONFLICT, { status: o.status });
      }
      const zone = await this.network.zoneById(o.zoneId);
      if (zone?.hubId !== m.destHubId && !dto.force) {
        const [zoneMetro, destMetro] = await Promise.all([this.intercity.metroOfZone(o.zoneId), this.intercity.metroOfHub(m.destHubId)]);
        if (!zoneMetro || zoneMetro !== destMetro) {
          throw new DomainError('WRONG_DESTINATION', `${o.trackingNumber} is for ${zone?.nameEn ?? 'another zone'} (${zone?.hubCode ?? '—'}), not ${dest.code}`, HttpStatus.UNPROCESSABLE_ENTITY, { zone: zone?.code, hub: zone?.hubCode });
        }
      }
      // newest open bag, or a fresh one
      let bag: BagRow | undefined;
      if (dto.bagId) {
        [bag] = await tx.select().from(lhBags).where(and(eq(lhBags.manifestId, m.id), or(eq(lhBags.id, dto.bagId), eq(lhBags.code, dto.bagId.toUpperCase())))).limit(1);
        if (!bag) throw notFound('Bag', dto.bagId);
        if (bag.status !== 'OPEN') throw new DomainError('BAG_SEALED', `${bag.code} is sealed`, HttpStatus.CONFLICT);
      } else {
        [bag] = await tx.select().from(lhBags).where(and(eq(lhBags.manifestId, m.id), eq(lhBags.status, 'OPEN'))).orderBy(desc(lhBags.createdAt)).limit(1);
        if (!bag) {
          const bagId = newId();
          await tx.insert(lhBags).values({ id: bagId, code: await this.seq.code('BG', 'lh_bag', 6, tx), originHubId: m.originHubId, destHubId: m.destHubId, manifestId: m.id, createdById: principalUserId(p) });
          [bag] = await tx.select().from(lhBags).where(eq(lhBags.id, bagId));
        }
      }
      await tx.insert(lhItems).values({ bagId: bag.id, manifestId: m.id, orderId: o.id, status: 'BAGGED', scannedById: principalUserId(p) });
      await this.refreshBag(tx, bag.id);
      await this.refreshCounts(tx, m.id);
      await this.workflow.addNote(tx, o, actor, { reason: 'LINEHAUL_BAGGED', note: `Bagged in ${bag.code} on ${m.code} for ${dest.code}`, hubId: m.originHubId, metadata: { manifest: m.code, bag: bag.code } });
      return { alreadyScanned: false, order: o, bag };
    });
    if (!result.alreadyScanned) await this.audit.record(p, { action: 'manifest.scan', entity: 'Manifest', entityId: m.id, after: { order: result.order.trackingNumber, bag: result.bag?.code } }, meta);
    return { alreadyScanned: result.alreadyScanned, order: { id: result.order.id, trackingNumber: result.order.trackingNumber, recipientName: result.order.recipientName }, bag: result.bag, manifest: await this.detail(m.id) };
  }

  /** Take a parcel back out of an open bag. */
  async removeItem(id: string, itemId: string, p: Principal, meta: RequestMetaInfo) {
    const m = await this.manifestFor(id);
    this.assertHub(p, m.originHubId, 'origin');
    await this.workflow.run(async (tx) => {
      const locked = await this.manifestFor(m.id, tx, true);
      if (locked.status !== 'OPEN') throw new DomainError('MANIFEST_NOT_OPEN', `${m.code} has already left`, HttpStatus.CONFLICT, { status: locked.status });
      const [item] = await tx.select().from(lhItems).where(and(eq(lhItems.id, itemId), eq(lhItems.manifestId, m.id))).limit(1);
      if (!item) throw notFound('Manifest item', itemId);
      const [bag] = item.bagId ? await tx.select().from(lhBags).where(eq(lhBags.id, item.bagId)) : [];
      if (bag && bag.status !== 'OPEN') throw new DomainError('BAG_SEALED', `${bag.code} is sealed`, HttpStatus.CONFLICT);
      const o = await this.workflow.lock(tx, item.orderId);
      await tx.delete(lhItems).where(eq(lhItems.id, item.id));
      if (bag) await this.refreshBag(tx, bag.id);
      await this.refreshCounts(tx, m.id);
      await this.workflow.addNote(tx, o, actorFromPrincipal(p), { reason: 'LINEHAUL_UNBAGGED', note: `Taken off ${m.code}`, hubId: m.originHubId });
      await this.audit.record(p, { action: 'manifest.unscan', entity: 'Manifest', entityId: m.id, after: { order: o.trackingNumber } }, meta, tx);
    });
    return this.detail(m.id);
  }

  async sealBag(id: string, bagId: string, dto: SealBagDto, p: Principal, meta: RequestMetaInfo) {
    const m = await this.manifestFor(id);
    this.assertHub(p, m.originHubId, 'origin');
    const [bag] = await this.db.select().from(lhBags).where(and(eq(lhBags.manifestId, m.id), or(eq(lhBags.id, bagId), eq(lhBags.code, bagId.toUpperCase())))).limit(1);
    if (!bag) throw notFound('Bag', bagId);
    if (!bag.ordersCount) throw new DomainError('BAG_EMPTY', `${bag.code} is empty`, HttpStatus.UNPROCESSABLE_ENTITY);
    const res = await this.db.update(lhBags).set({ status: 'SEALED', sealNumber: dto.sealNumber || null, sealedAt: new Date() }).where(and(eq(lhBags.id, bag.id), eq(lhBags.status, 'OPEN')));
    if (!affected(res)) throw new DomainError('BAG_SEALED', `${bag.code} is already sealed`, HttpStatus.CONFLICT);
    await this.audit.record(p, { action: 'manifest.seal', entity: 'Manifest', entityId: m.id, after: { bag: bag.code, sealNumber: dto.sealNumber ?? null } }, meta);
    return this.detail(m.id);
  }

  /** The truck leaves: open bags are sealed (empty ones dropped), every parcel goes in transit. */
  async dispatch(id: string, dto: DispatchManifestDto, p: Principal, meta: RequestMetaInfo) {
    const m = await this.manifestFor(id);
    this.assertHub(p, m.originHubId, 'origin');
    const driverPhone = dto.driverPhone !== undefined ? this.phone(dto.driverPhone) : undefined;
    const actor = actorFromPrincipal(p);
    const [origin, dest] = await Promise.all([this.hub(m.originHubId), this.hub(m.destHubId)]);
    const destMetro = (await this.intercity.topology()).metros.get((await this.intercity.metroOfHub(dest.id)) ?? '');
    await this.workflow.run(async (tx) => {
      const locked = await this.manifestFor(m.id, tx, true);
      if (locked.status !== 'OPEN') throw new DomainError('MANIFEST_NOT_OPEN', `${m.code} has already left`, HttpStatus.CONFLICT, { status: locked.status });
      const items = await tx.select().from(lhItems).where(and(eq(lhItems.manifestId, m.id), eq(lhItems.status, 'BAGGED')));
      if (!items.length) throw new DomainError('MANIFEST_EMPTY', `${m.code} has no parcels`, HttpStatus.UNPROCESSABLE_ENTITY);
      const now = new Date();
      await tx.delete(lhBags).where(and(eq(lhBags.manifestId, m.id), eq(lhBags.ordersCount, 0)));
      await tx.update(lhBags).set({ status: 'SEALED', sealedAt: now }).where(and(eq(lhBags.manifestId, m.id), eq(lhBags.status, 'OPEN')));
      await tx.update(lhBags).set({ status: 'IN_TRANSIT' }).where(and(eq(lhBags.manifestId, m.id), eq(lhBags.status, 'SEALED')));
      await tx.update(lhItems).set({ status: 'IN_TRANSIT' }).where(and(eq(lhItems.manifestId, m.id), eq(lhItems.status, 'BAGGED')));
      await tx.update(lhManifests).set({
        status: 'IN_TRANSIT', dispatchedAt: now, dispatchedById: principalUserId(p),
        ...(dto.vehicleType ? { vehicleType: dto.vehicleType } : {}), ...(dto.vehiclePlate ? { vehiclePlate: dto.vehiclePlate } : {}),
        ...(dto.driverName ? { driverName: dto.driverName } : {}), ...(driverPhone ? { driverPhone } : {}),
      }).where(eq(lhManifests.id, m.id));
      await this.refreshCounts(tx, m.id);
      const orderRows = await tx.select().from(orders).where(inArray(orders.id, items.map((i) => i.orderId)));
      const where = destMetro ? destMetro.nameEn : dest.name;
      for (const o of orderRows) {
        await this.workflow.addNote(tx, o, actor, { reason: 'LINEHAUL_DEPARTED', note: `On the way to ${where} (${m.code})`, hubId: origin.id, isPublic: true, metadata: { manifest: m.code, to: dest.code }, at: now });
      }
      await this.audit.record(p, { action: 'manifest.dispatch', entity: 'Manifest', entityId: m.id, after: { parcels: items.length, plate: dto.vehiclePlate ?? m.vehiclePlate } }, meta, tx);
    });
    return this.detail(m.id);
  }

  /** Only before departure: frees every parcel. */
  async cancel(id: string, p: Principal, meta: RequestMetaInfo) {
    const m = await this.manifestFor(id);
    this.assertHub(p, m.originHubId, 'origin');
    await this.workflow.run(async (tx) => {
      const locked = await this.manifestFor(m.id, tx, true);
      if (locked.status !== 'OPEN') throw new DomainError('MANIFEST_NOT_OPEN', `${m.code} has already left`, HttpStatus.CONFLICT, { status: locked.status });
      const items = await tx.select().from(lhItems).where(eq(lhItems.manifestId, m.id));
      const orderRows = items.length ? await tx.select().from(orders).where(inArray(orders.id, items.map((i) => i.orderId))) : [];
      for (const o of orderRows) await this.workflow.addNote(tx, o, actorFromPrincipal(p), { reason: 'LINEHAUL_UNBAGGED', note: `${m.code} was cancelled`, hubId: m.originHubId });
      await tx.delete(lhItems).where(eq(lhItems.manifestId, m.id));
      await tx.delete(lhBags).where(eq(lhBags.manifestId, m.id));
      await tx.update(lhManifests).set({ status: 'CANCELLED' }).where(eq(lhManifests.id, m.id));
      await this.refreshCounts(tx, m.id);
      await this.audit.record(p, { action: 'manifest.cancel', entity: 'Manifest', entityId: m.id, before: { parcels: items.length } }, meta, tx);
    });
    return this.detail(m.id);
  }

  // ------------------------------------------------------------------ receiving (destination hub)

  /** Scan a bag (BG-…) or a parcel off the truck. */
  async receiveScan(id: string, dto: ReceiveScanDto, p: Principal, meta: RequestMetaInfo) {
    const m = await this.manifestFor(id);
    this.assertHub(p, m.destHubId, 'destination');
    if (m.status !== 'IN_TRANSIT' && m.status !== 'RECEIVING') throw new DomainError('MANIFEST_NOT_ARRIVING', `${m.code} is ${m.status.toLowerCase().replace('_', ' ')}`, HttpStatus.CONFLICT, { status: m.status });
    const code = dto.code.trim().toUpperCase();
    const actor = actorFromPrincipal(p);
    const dest = await this.hub(m.destHubId);

    if (code.startsWith('BG-')) {
      const [bag] = await this.db.select().from(lhBags).where(and(eq(lhBags.manifestId, m.id), eq(lhBags.code, code))).limit(1);
      if (!bag) throw new DomainError('BAG_NOT_ON_MANIFEST', `${code} is not on ${m.code}`, HttpStatus.UNPROCESSABLE_ENTITY);
      const already = bag.status === 'RECEIVED';
      await this.db.transaction(async (tx) => {
        await this.arrive(tx, m);
        if (!already) await tx.update(lhBags).set({ status: 'RECEIVED', receivedAt: new Date() }).where(eq(lhBags.id, bag.id));
      });
      return { kind: 'BAG' as const, result: already ? 'ALREADY_SCANNED' : 'BAG_RECEIVED', bag: { ...bag, status: 'RECEIVED' }, manifest: await this.detail(m.id) };
    }

    const found = await this.orderByCode(code);
    const outcome = await this.workflow.run(async (tx) => {
      await this.arrive(tx, m);
      const o = await this.workflow.lock(tx, found.id);
      const [item] = await tx.select().from(lhItems).where(and(eq(lhItems.manifestId, m.id), eq(lhItems.orderId, o.id))).limit(1);
      const now = new Date();
      if (item && item.status !== 'IN_TRANSIT' && item.status !== 'MISSING') return { result: 'ALREADY_SCANNED' as const, order: o };
      if (!item) {
        const [elsewhere] = await tx.select({ manifestId: lhItems.manifestId }).from(lhItems).where(and(eq(lhItems.orderId, o.id), inArray(lhItems.status, [...ACTIVE_ITEM_STATUSES]))).limit(1);
        if (elsewhere) {
          const [other] = await tx.select({ code: lhManifests.code }).from(lhManifests).where(eq(lhManifests.id, elsewhere.manifestId!));
          throw new DomainError('ON_ANOTHER_MANIFEST', `${o.trackingNumber} belongs to ${other?.code ?? 'another manifest'}`, HttpStatus.CONFLICT, { manifest: other?.code });
        }
        await tx.insert(lhItems).values({ manifestId: m.id, bagId: null, orderId: o.id, status: 'EXTRA', note: dto.note || 'Not on the manifest', receivedById: principalUserId(p), receivedAt: now });
      } else {
        await tx.update(lhItems).set({ status: dto.damaged ? 'DAMAGED' : 'RECEIVED', note: dto.note || null, receivedById: principalUserId(p), receivedAt: now }).where(eq(lhItems.id, item.id));
      }
      // the parcel is physically here now: same bookkeeping as an inbound transfer scan
      if (o.status === 'RECEIVED_AT_HUB') {
        const tags = dto.damaged ? withTag(o.tags, 'TRANSFER_DAMAGED') : o.tags;
        await tx.update(orders).set({ hubId: dest.id, tags }).where(eq(orders.id, o.id));
      }
      await this.workflow.addNote(tx, o, actor, {
        reason: item ? (dto.damaged ? 'LINEHAUL_DAMAGED' : 'LINEHAUL_ARRIVED') : 'LINEHAUL_EXTRA',
        note: item ? `Arrived at ${dest.name}${dto.damaged ? ' (damaged in transit)' : ''}` : `Arrived at ${dest.code} on ${m.code} without being on it`,
        hubId: dest.id, isPublic: !!item && !dto.damaged, metadata: { manifest: m.code, damaged: !!dto.damaged }, at: now,
      });
      await this.refreshCounts(tx, m.id);
      return { result: item ? (dto.damaged ? ('DAMAGED' as const) : ('RECEIVED' as const)) : ('EXTRA' as const), order: o };
    });
    if (outcome.result !== 'ALREADY_SCANNED') await this.audit.record(p, { action: 'manifest.receive', entity: 'Manifest', entityId: m.id, after: { order: outcome.order.trackingNumber, result: outcome.result } }, meta);
    return { kind: 'ORDER' as const, result: outcome.result, order: { id: outcome.order.id, trackingNumber: outcome.order.trackingNumber, recipientName: outcome.order.recipientName }, manifest: await this.detail(m.id) };
  }

  private async arrive(tx: Tx, m: ManifestRow) {
    await tx.update(lhManifests).set({ status: 'RECEIVING', arrivedAt: new Date() }).where(and(eq(lhManifests.id, m.id), eq(lhManifests.status, 'IN_TRANSIT')));
  }

  /** Close receiving: what was not scanned is missing (and stays at the origin hub on paper). */
  async complete(id: string, p: Principal, meta: RequestMetaInfo) {
    const m = await this.manifestFor(id);
    this.assertHub(p, m.destHubId, 'destination');
    const actor = actorFromPrincipal(p);
    await this.workflow.run(async (tx) => {
      const locked = await this.manifestFor(m.id, tx, true);
      if (locked.status !== 'IN_TRANSIT' && locked.status !== 'RECEIVING') throw new DomainError('MANIFEST_NOT_ARRIVING', `${m.code} is ${locked.status.toLowerCase().replace('_', ' ')}`, HttpStatus.CONFLICT, { status: locked.status });
      const missing = await tx.select().from(lhItems).where(and(eq(lhItems.manifestId, m.id), eq(lhItems.status, 'IN_TRANSIT')));
      const now = new Date();
      if (missing.length) {
        await tx.update(lhItems).set({ status: 'MISSING' }).where(inArray(lhItems.id, missing.map((i) => i.id)));
        const orderRows = await tx.select().from(orders).where(inArray(orders.id, missing.map((i) => i.orderId)));
        for (const o of orderRows) {
          await tx.update(orders).set({ tags: withTag(o.tags, 'TRANSFER_MISSING') }).where(eq(orders.id, o.id));
          await this.workflow.addNote(tx, o, actor, { reason: 'LINEHAUL_MISSING', note: `Did not arrive on ${m.code}`, hubId: m.destHubId, metadata: { manifest: m.code }, at: now });
        }
      }
      // a bag nobody scanned whose parcels all went missing is missing; the others count as received
      const bagRows = await tx.select().from(lhBags).where(and(eq(lhBags.manifestId, m.id), ne(lhBags.status, 'RECEIVED')));
      for (const b of bagRows) {
        const [{ arrived }] = await tx.select({ arrived: count() }).from(lhItems).where(and(eq(lhItems.bagId, b.id), inArray(lhItems.status, ['RECEIVED', 'DAMAGED'])));
        await tx.update(lhBags).set(Number(arrived) ? { status: 'RECEIVED', receivedAt: now } : { status: 'MISSING' }).where(eq(lhBags.id, b.id));
      }
      await tx.update(lhManifests).set({ status: 'COMPLETED', completedAt: now, arrivedAt: locked.arrivedAt ?? now, receivedById: principalUserId(p) }).where(eq(lhManifests.id, m.id));
      await this.refreshCounts(tx, m.id);
      await this.audit.record(p, { action: 'manifest.complete', entity: 'Manifest', entityId: m.id, after: { missing: missing.length } }, meta, tx);
    });
    return this.detail(m.id);
  }

  // ------------------------------------------------------------------ workflow effect

  /** A bagged parcel that is held, returned, lost or cancelled comes off the open manifest. */
  private async unbagEffect({ tx, order, to }: TransitionContext) {
    if (!UNBAG_ON.includes(to)) return;
    const rows = await tx
      .select({ id: lhItems.id, bagId: lhItems.bagId, manifestId: lhItems.manifestId })
      .from(lhItems)
      .innerJoin(lhManifests, eq(lhManifests.id, lhItems.manifestId))
      .where(and(eq(lhItems.orderId, order.id), eq(lhItems.status, 'BAGGED'), eq(lhManifests.status, 'OPEN')));
    for (const r of rows) {
      await tx.delete(lhItems).where(eq(lhItems.id, r.id));
      if (r.bagId) await this.refreshBag(tx, r.bagId);
      if (r.manifestId) await this.refreshCounts(tx, r.manifestId);
    }
  }
}

