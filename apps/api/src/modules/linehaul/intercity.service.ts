import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { OrderStatus, PricingTier, ServiceLevel } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { brandLocations, cities, governorates, hubs, lhItems, lhLanes, lhMetroCities, lhMetros, zones } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainError, notFound } from '../../common/errors';
import type { Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { cairoHour, loadByIds } from '../../db/helpers';
import { NetworkService } from '../network/network.service';
import { PricingService, type LaneOverride } from '../pricing/pricing.service';
import { SettingsService } from '../settings/settings.service';
import { OrderWorkflowService, type TransitionContext } from '../orders/order-workflow.service';
import type { UpdateLaneDto } from './linehaul.dto';

const CACHE_TTL_MS = 30_000;
/** Line-haul items that keep the parcel away from last-mile dispatch. */
export const ACTIVE_ITEM_STATUSES = ['BAGGED', 'IN_TRANSIT'] as const;
/** Statuses that hand the parcel to a hero for the last mile. */
const LAST_MILE: readonly OrderStatus[] = ['ASSIGNED', 'OUT_FOR_DELIVERY'];
/** Order types whose destination is the recipient's zone. */
const TO_RECIPIENT = ['DELIVERY', 'EXCHANGE', 'CASH_COLLECTION'];

/** Greater Cairo + Alexandria (production-safe, idempotent). */
export const METRO_SEED = [
  { code: 'CAI', nameEn: 'Greater Cairo', nameAr: 'القاهرة الكبرى', gateway: 'HUB-NSR', cities: ['CAI', 'NCAI', 'GIZ', 'OCT', 'SHB'] },
  { code: 'ALX', nameEn: 'Alexandria', nameAr: 'الإسكندرية', gateway: 'HUB-ALX', cities: ['ALX'] },
] as const;

export const ALEXANDRIA = {
  governorate: { code: 'ALX', nameEn: 'Alexandria', nameAr: 'الإسكندرية' },
  city: { code: 'ALX', nameEn: 'Alexandria', nameAr: 'الإسكندرية' },
  hub: { code: 'HUB-ALX', name: 'Alexandria Hub', nameAr: 'مخزن إسكندرية', address: '14 Fawzy Moaz St, Smouha, Alexandria', lat: 31.2156, lng: 29.9553, phone: '+201000000105' },
  zones: [
    { code: 'ALX-CENTRAL', tier: 'A', nameEn: 'Raml Station & Mansheya', nameAr: 'محطة الرمل والمنشية', lat: 31.2001, lng: 29.9002, keywords: ['alexandria', 'alex', 'الإسكندرية', 'الاسكندرية', 'اسكندرية', 'raml station', 'mahatet el raml', 'محطة الرمل', 'mansheya', 'manshia', 'المنشية', 'attarin', 'العطارين', 'mahatet masr', 'محطة مصر', 'el gomrok', 'الجمرك', 'bahary', 'بحري', 'anfoushi', 'الأنفوشي'] },
    { code: 'ALX-SMOUHA', tier: 'A', nameEn: 'Smouha & Sidi Gaber', nameAr: 'سموحة وسيدي جابر', lat: 31.2156, lng: 29.9425, keywords: ['smouha', 'smoha', 'سموحة', 'sidi gaber', 'سيدي جابر', 'sporting', 'سبورتنج', 'cleopatra', 'كليوباترا', 'ibrahimia', 'الإبراهيمية', 'camp shezar', 'كامب شيزار', 'fawzy moaz', 'فوزي معاذ'] },
    { code: 'ALX-ROUSHDY', tier: 'A', nameEn: 'Roushdy & San Stefano', nameAr: 'رشدي وسان ستيفانو', lat: 31.2456, lng: 29.9650, keywords: ['roushdy', 'rushdy', 'رشدي', 'san stefano', 'سان ستيفانو', 'stanley', 'ستانلي', 'gleem', 'جليم', 'kafr abdo', 'كفر عبده', 'zizinia', 'زيزينيا', 'louran', 'لوران'] },
    { code: 'ALX-MONTAZA', tier: 'B', nameEn: 'Miami & Montaza', nameAr: 'ميامي والمنتزه', lat: 31.2750, lng: 30.0100, keywords: ['miami', 'ميامي', 'montaza', 'المنتزه', 'mandara', 'المندرة', 'asafra', 'العصافرة', 'sidi bishr', 'سيدي بشر', 'abu qir', 'أبو قير', 'maamoura', 'المعمورة'] },
    { code: 'ALX-AGAMI', tier: 'C', nameEn: 'Agami & West Alexandria', nameAr: 'العجمي وغرب إسكندرية', lat: 31.0950, lng: 29.7600, keywords: ['agami', 'عجمي', 'العجمي', 'bitash', 'البيطاش', 'hannoville', 'هانوفيل', 'dekheila', 'الدخيلة', 'el max', 'المكس', 'amreya', 'العامرية', 'borg el arab', 'برج العرب'] },
  ] as Array<{ code: string; tier: PricingTier; nameEn: string; nameAr: string; lat: number; lng: number; keywords: string[] }>,
  lanes: [
    { from: 'CAI', to: 'ALX', tier: 'D' as PricingTier, promiseHours: 48, cutoffHour: 16 },
    { from: 'ALX', to: 'CAI', tier: 'D' as PricingTier, promiseHours: 48, cutoffHour: 16 },
  ],
};

interface Topology {
  at: number;
  /** cityId → metroId */
  cityMetro: Map<string, string>;
  /** zoneId → metroId (via the zone's city) */
  zoneMetro: Map<string, string>;
  /** hubId → metroId (the metro of the zones the hub serves) */
  hubMetro: Map<string, string>;
  metros: Map<string, typeof lhMetros.$inferSelect>;
  /** `${originMetroId}>${destMetroId}` → lane */
  lanes: Map<string, typeof lhLanes.$inferSelect>;
}

/**
 * Metros (Greater Cairo, Alexandria …), intercity lanes and the routing rule:
 *  - prices an order on the lane's tier and promise when pickup and delivery are in different metros
 *    (a resolver registered on PricingService),
 *  - refuses last-mile dispatch while the parcel is bagged / on a truck, or still in the wrong metro
 *    (a guard registered on OrderWorkflowService).
 */
@Injectable()
export class IntercityService implements OnModuleInit {
  private readonly log = new Logger('Intercity');
  private topo: Topology | null = null;
  private loading: Promise<Topology> | null = null;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly network: NetworkService,
    private readonly pricing: PricingService,
    private readonly settings: SettingsService,
    private readonly workflow: OrderWorkflowService,
  ) {}

  onModuleInit() {
    this.pricing.registerLaneResolver(async ({ originZoneId, zone, serviceLevel }) => this.laneFor(originZoneId, zone.id, serviceLevel));
    this.workflow.registerGuard('linehaul.route', (ctx) => this.routeGuard(ctx));
  }

  invalidate() {
    this.topo = null;
  }

  // ------------------------------------------------------------------ topology cache

  async topology(): Promise<Topology> {
    if (this.topo && Date.now() - this.topo.at < CACHE_TTL_MS) return this.topo;
    this.loading ??= this.load().finally(() => (this.loading = null));
    return this.loading;
  }

  private async load(): Promise<Topology> {
    const [metroRows, links, zoneRows, laneRows] = await Promise.all([
      this.db.select().from(lhMetros),
      this.db.select().from(lhMetroCities),
      this.db.select({ id: zones.id, cityId: zones.cityId, hubId: zones.hubId }).from(zones),
      this.db.select().from(lhLanes),
    ]);
    const cityMetro = new Map(links.map((l) => [l.cityId, l.metroId]));
    const zoneMetro = new Map<string, string>();
    const hubVotes = new Map<string, Map<string, number>>();
    for (const z of zoneRows) {
      const m = cityMetro.get(z.cityId);
      if (!m) continue;
      zoneMetro.set(z.id, m);
      if (z.hubId) {
        const votes = hubVotes.get(z.hubId) ?? new Map<string, number>();
        votes.set(m, (votes.get(m) ?? 0) + 1);
        hubVotes.set(z.hubId, votes);
      }
    }
    const hubMetro = new Map<string, string>();
    for (const [hubId, votes] of hubVotes) hubMetro.set(hubId, [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0]);
    // a gateway hub belongs to its metro even when it serves no zone yet
    for (const m of metroRows) if (m.gatewayHubId && !hubMetro.has(m.gatewayHubId)) hubMetro.set(m.gatewayHubId, m.id);
    const topo: Topology = {
      at: Date.now(),
      cityMetro,
      zoneMetro,
      hubMetro,
      metros: new Map(metroRows.map((m) => [m.id, m])),
      lanes: new Map(laneRows.map((l) => [`${l.originMetroId}>${l.destMetroId}`, l])),
    };
    this.topo = topo;
    return topo;
  }

  /** The metro of a hub (null when the hub's cities are not grouped into a metro). */
  async metroOfHub(hubId: string | null | undefined): Promise<string | null> {
    if (!hubId) return null;
    return (await this.topology()).hubMetro.get(hubId) ?? null;
  }

  async metroOfZone(zoneId: string | null | undefined): Promise<string | null> {
    if (!zoneId) return null;
    return (await this.topology()).zoneMetro.get(zoneId) ?? null;
  }

  /** Lane override for pricing: only when both ends are in known, different metros with an active lane. */
  async laneFor(originZoneId: string | null, destZoneId: string, serviceLevel: ServiceLevel = 'STANDARD'): Promise<LaneOverride | null> {
    const topo = await this.topology();
    const from = originZoneId ? topo.zoneMetro.get(originZoneId) : undefined;
    const to = topo.zoneMetro.get(destZoneId);
    if (!from || !to || from === to) return null;
    const lane = topo.lanes.get(`${from}>${to}`);
    if (!lane || !lane.isActive) return null;
    if (serviceLevel === 'SAME_DAY' || serviceLevel === 'EXPRESS') {
      throw new DomainError('INTERCITY_SERVICE_LEVEL', 'Same-day and express delivery are not available between cities; choose standard or scheduled', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'serviceLevel' });
    }
    // after the cut-off the parcel rides the next day's truck
    const slaHours = lane.promiseHours + (cairoHour() >= lane.cutoffHour ? 24 : 0);
    return { tier: lane.tier, slaHours, lane: { originCode: topo.metros.get(from)!.code, destCode: topo.metros.get(to)!.code } };
  }

  // ------------------------------------------------------------------ routing guard

  private async routeGuard({ tx, order, to }: TransitionContext) {
    if (!LAST_MILE.includes(to)) return;
    const [active] = await tx
      .select({ id: lhItems.id, status: lhItems.status, manifestId: lhItems.manifestId })
      .from(lhItems)
      .where(and(eq(lhItems.orderId, order.id), inArray(lhItems.status, [...ACTIVE_ITEM_STATUSES])))
      .limit(1);
    if (active) {
      throw new DomainError('LINEHAUL_IN_PROGRESS', `${order.trackingNumber} is ${active.status === 'BAGGED' ? 'bagged for' : 'on'} a transfer between hubs and cannot go out for delivery yet`, HttpStatus.CONFLICT, { itemStatus: active.status, manifestId: active.manifestId });
    }
    if (!TO_RECIPIENT.includes(order.type)) return;
    const { enforceIntercityTransfer } = await this.settings.get('expansion');
    if (!enforceIntercityTransfer) return;
    const topo = await this.topology();
    const dest = topo.zoneMetro.get(order.zoneId);
    if (!dest) return;
    let here: string | undefined;
    if (order.hubId) here = topo.hubMetro.get(order.hubId);
    else if (order.pickupLocationId) {
      const [loc] = await tx.select({ zoneId: brandLocations.zoneId }).from(brandLocations).where(eq(brandLocations.id, order.pickupLocationId)).limit(1);
      here = loc ? topo.zoneMetro.get(loc.zoneId) : undefined;
    }
    if (here && here !== dest) {
      const from = topo.metros.get(here)!;
      const toMetro = topo.metros.get(dest)!;
      throw new DomainError(
        'INTERCITY_TRANSFER_REQUIRED',
        `${order.trackingNumber} is for ${toMetro.nameEn} but is still in ${from.nameEn}: put it on a transfer manifest first`,
        HttpStatus.CONFLICT,
        { from: from.code, to: toMetro.code },
      );
    }
  }

  // ------------------------------------------------------------------ read models

  async listMetros() {
    const [metroRows, links, cityRows] = await Promise.all([
      this.db.select().from(lhMetros).orderBy(asc(lhMetros.code)),
      this.db.select().from(lhMetroCities),
      this.db.select({ id: cities.id, code: cities.code, nameEn: cities.nameEn, nameAr: cities.nameAr }).from(cities),
    ]);
    const topo = await this.topology();
    const hubMap = await loadByIds(this.db, hubs, hubs.id, [...new Set([...topo.hubMetro.keys()])]);
    const cityById = new Map(cityRows.map((c) => [c.id, c]));
    return metroRows.map((m) => ({
      id: m.id, code: m.code, nameEn: m.nameEn, nameAr: m.nameAr, isActive: m.isActive,
      gatewayHub: m.gatewayHubId ? this.hubRef(hubMap.get(m.gatewayHubId)) : null,
      cities: links.filter((l) => l.metroId === m.id).map((l) => cityById.get(l.cityId)).filter(Boolean),
      hubs: [...topo.hubMetro.entries()].filter(([, metro]) => metro === m.id).map(([h]) => this.hubRef(hubMap.get(h))).filter(Boolean),
    }));
  }

  private hubRef(h: typeof hubs.$inferSelect | undefined) {
    return h ? { id: h.id, code: h.code, name: h.name, nameAr: h.nameAr } : null;
  }

  async listLanes() {
    const [laneRows, metroRows] = await Promise.all([this.db.select().from(lhLanes), this.db.select().from(lhMetros)]);
    const byId = new Map(metroRows.map((m) => [m.id, m]));
    const ref = (id: string) => {
      const m = byId.get(id);
      return m ? { id: m.id, code: m.code, nameEn: m.nameEn, nameAr: m.nameAr } : null;
    };
    return laneRows
      .map((l) => ({ id: l.id, origin: ref(l.originMetroId), dest: ref(l.destMetroId), tier: l.tier, promiseHours: l.promiseHours, cutoffHour: l.cutoffHour, isActive: l.isActive }))
      .sort((a, b) => `${a.origin?.code}${a.dest?.code}`.localeCompare(`${b.origin?.code}${b.dest?.code}`));
  }

  async updateLane(id: string, dto: UpdateLaneDto, p: Principal, meta: RequestMetaInfo) {
    const [before] = await this.db.select().from(lhLanes).where(eq(lhLanes.id, id)).limit(1);
    if (!before) throw notFound('Lane', id);
    await this.db.update(lhLanes).set(dto).where(eq(lhLanes.id, id));
    await this.audit.record(p, { action: 'lane.update', entity: 'Lane', entityId: id, before: { tier: before.tier, promiseHours: before.promiseHours, cutoffHour: before.cutoffHour, isActive: before.isActive }, after: dto }, meta);
    this.invalidate();
    return (await this.listLanes()).find((l) => l.id === id);
  }

  // ------------------------------------------------------------------ network seed

  /**
   * Opens Alexandria: governorate, city, hub and zones, the two metros and the
   * Cairo ↔ Alexandria lanes. Idempotent: only what is missing is created.
   */
  async seedAlexandria(p: Principal | null = null, meta: RequestMetaInfo | null = null) {
    const created: string[] = [];
    await this.db.transaction(async (tx) => {
      let [gov] = await tx.select().from(governorates).where(eq(governorates.code, ALEXANDRIA.governorate.code)).limit(1);
      if (!gov) {
        await tx.insert(governorates).values(ALEXANDRIA.governorate);
        [gov] = await tx.select().from(governorates).where(eq(governorates.code, ALEXANDRIA.governorate.code)).limit(1);
        created.push('governorate');
      }
      let [city] = await tx.select().from(cities).where(eq(cities.code, ALEXANDRIA.city.code)).limit(1);
      if (!city) {
        await tx.insert(cities).values({ ...ALEXANDRIA.city, governorateId: gov.id });
        [city] = await tx.select().from(cities).where(eq(cities.code, ALEXANDRIA.city.code)).limit(1);
        created.push('city');
      }
      let [hub] = await tx.select().from(hubs).where(eq(hubs.code, ALEXANDRIA.hub.code)).limit(1);
      if (!hub) {
        await tx.insert(hubs).values(ALEXANDRIA.hub);
        [hub] = await tx.select().from(hubs).where(eq(hubs.code, ALEXANDRIA.hub.code)).limit(1);
        created.push('hub');
      }
      const existing = new Set((await tx.select({ code: zones.code }).from(zones).where(inArray(zones.code, ALEXANDRIA.zones.map((z) => z.code)))).map((z) => z.code));
      for (const z of ALEXANDRIA.zones) {
        if (existing.has(z.code)) continue;
        await tx.insert(zones).values({
          code: z.code, nameEn: z.nameEn, nameAr: z.nameAr, cityId: city.id, hubId: hub.id, tier: z.tier, keywords: z.keywords,
          centerLat: z.lat, centerLng: z.lng, slaHours: z.tier === 'A' ? 24 : 36,
        });
        created.push(`zone ${z.code}`);
      }
      await this.seedMetros(tx, created);
    });
    if (created.length) {
      this.network.invalidate();
      this.invalidate();
      await this.audit.record(p, { action: 'network.alexandria', entity: 'Metro', entityId: 'ALX', after: { created } }, meta);
      this.log.log(`Alexandria network: created ${created.join(', ')}`);
    }
    return { created, metros: await this.listMetros(), lanes: await this.listLanes() };
  }

  /** Metros + city links + lanes for whatever cities and hubs exist (skips what is already there). */
  private async seedMetros(tx: DbOrTx, created: string[]) {
    const cityRows = await tx.select({ id: cities.id, code: cities.code }).from(cities);
    const cityId = new Map(cityRows.map((c) => [c.code, c.id]));
    const hubRows = await tx.select({ id: hubs.id, code: hubs.code }).from(hubs);
    const hubId = new Map(hubRows.map((h) => [h.code, h.id]));
    const metroIds = new Map<string, string>();
    for (const m of METRO_SEED) {
      let [row] = await tx.select().from(lhMetros).where(eq(lhMetros.code, m.code)).limit(1);
      if (!row) {
        await tx.insert(lhMetros).values({ code: m.code, nameEn: m.nameEn, nameAr: m.nameAr, gatewayHubId: hubId.get(m.gateway) ?? null });
        [row] = await tx.select().from(lhMetros).where(eq(lhMetros.code, m.code)).limit(1);
        created.push(`metro ${m.code}`);
      }
      metroIds.set(m.code, row.id);
      const linked = new Set((await tx.select({ cityId: lhMetroCities.cityId }).from(lhMetroCities)).map((l) => l.cityId));
      for (const c of m.cities) {
        const id = cityId.get(c);
        if (id && !linked.has(id)) await tx.insert(lhMetroCities).values({ cityId: id, metroId: row.id });
      }
    }
    for (const l of ALEXANDRIA.lanes) {
      const originMetroId = metroIds.get(l.from)!;
      const destMetroId = metroIds.get(l.to)!;
      const [lane] = await tx.select({ id: lhLanes.id }).from(lhLanes).where(and(eq(lhLanes.originMetroId, originMetroId), eq(lhLanes.destMetroId, destMetroId))).limit(1);
      if (!lane) {
        await tx.insert(lhLanes).values({ originMetroId, destMetroId, tier: l.tier, promiseHours: l.promiseHours, cutoffHour: l.cutoffHour });
        created.push(`lane ${l.from}-${l.to}`);
      }
    }
  }
}
