import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, like, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { brands, whInboundItems, whInbounds, whLocations, whProducts, whStockBalances, whStockMovements, whWarehouses } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { SequenceService } from '../../core/sequence.service';
import { DomainError, notFound } from '../../common/errors';
import { actorFromPrincipal } from '../../common/actor';
import { brandScope, principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { offsetOf, paginate } from '../../common/pagination';
import { cairoToday, likeEscape, loadByIds, whereAll, withDeadlockRetry } from '../../db/helpers';
import { newId } from '../../db/columns';
import { brandFilter, CatalogService, targetBrand } from './catalog.service';
import { ChargesService } from './charges.service';
import { StockService } from './stock.service';
import type {
  CreateInboundDto, DamageStockDto, InboundListQuery, MovementListQuery, PutAwayDto, ReceiveInboundDto, StockCountDto, StockListQuery,
} from './fulfillment.dto';

type InboundRow = typeof whInbounds.$inferSelect;

/** Inbound shipments, put-away, the inventory read models and stock corrections. */
@Injectable()
export class InboundService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly seq: SequenceService,
    private readonly stock: StockService,
    private readonly catalog: CatalogService,
    private readonly charges: ChargesService,
  ) {}

  // ------------------------------------------------------------------ inbound shipments

  /** The brand (or staff on its behalf) announces a shipment to a warehouse. */
  async create(dto: CreateInboundDto, p: Principal, meta: RequestMetaInfo | null) {
    const brandId = targetBrand(p, dto.brandId);
    const warehouse = await this.catalog.warehouse(dto.warehouseId);
    if (!warehouse.isActive) throw new DomainError('WAREHOUSE_INACTIVE', `${warehouse.code} is not receiving at the moment`, HttpStatus.UNPROCESSABLE_ENTITY, { field: 'warehouseId' });
    if (dto.expectedDate && dto.expectedDate < cairoToday()) throw new DomainError('INVALID_DATE', 'expectedDate cannot be in the past', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'expectedDate' });
    const qtyBy = new Map<string, number>();
    for (const it of dto.items) qtyBy.set(it.productId, (qtyBy.get(it.productId) ?? 0) + it.qty);
    const products = await this.db.select().from(whProducts).where(inArray(whProducts.id, [...qtyBy.keys()]));
    const mine = new Map(products.filter((r) => r.brandId === brandId && r.isActive).map((r) => [r.id, r]));
    const unknown = [...qtyBy.keys()].filter((id) => !mine.has(id));
    if (unknown.length) throw new DomainError('UNKNOWN_PRODUCT', 'Some products do not exist for this brand', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'items', productIds: unknown });

    const id = newId();
    const code = await this.seq.code('INB', 'wh_inbound');
    const expectedUnits = [...qtyBy.values()].reduce((a, b) => a + b, 0);
    await this.db.transaction(async (tx) => {
      await tx.insert(whInbounds).values({
        id, code, brandId, warehouseId: warehouse.id, status: 'ANNOUNCED', expectedDate: dto.expectedDate ?? null, reference: dto.reference || null,
        notes: dto.notes || null, expectedUnits, createdById: principalUserId(p),
      });
      await tx.insert(whInboundItems).values([...qtyBy.entries()].map(([productId, expectedQty]) => ({ inboundId: id, productId, expectedQty })));
      await this.audit.record(p, { action: 'inbound.create', entity: 'Inbound', entityId: id, after: { code, brandId, warehouseId: warehouse.id, expectedUnits } }, meta, tx);
    });
    return this.detail(id, p);
  }

  private async inboundFor(id: string, p: Principal): Promise<InboundRow> {
    const [row] = await this.db.select().from(whInbounds).where(or(eq(whInbounds.id, id), eq(whInbounds.code, id.toUpperCase()))).limit(1);
    const scope = brandScope(p);
    if (!row || (scope && row.brandId !== scope)) throw notFound('Inbound shipment', id);
    return row;
  }

  async list(q: InboundListQuery, p: Principal) {
    const brandId = brandFilter(p, q.brandId);
    const term = q.q?.trim();
    const where = whereAll(
      brandId ? eq(whInbounds.brandId, brandId) : undefined,
      q.warehouseId ? eq(whInbounds.warehouseId, q.warehouseId) : undefined,
      q.status ? eq(whInbounds.status, q.status) : undefined,
      term ? or(like(whInbounds.code, `%${likeEscape(term)}%`), like(whInbounds.reference, `%${likeEscape(term)}%`)) : undefined,
    );
    const [rows, [{ n }]] = await Promise.all([
      this.db.select().from(whInbounds).where(where).orderBy(q.order === 'asc' ? asc(whInbounds.createdAt) : desc(whInbounds.createdAt), desc(whInbounds.id)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(whInbounds).where(where),
    ]);
    return paginate(await this.present(rows), Number(n), q);
  }

  private async present(rows: InboundRow[]) {
    const [brandMap, whMap] = await Promise.all([
      loadByIds(this.db, brands, brands.id, rows.map((r) => r.brandId)),
      loadByIds(this.db, whWarehouses, whWarehouses.id, rows.map((r) => r.warehouseId)),
    ]);
    return rows.map((r) => {
      const b = brandMap.get(r.brandId);
      const w = whMap.get(r.warehouseId);
      return { ...r, brand: b ? { id: b.id, code: b.code, name: b.name } : null, warehouse: w ? { id: w.id, code: w.code, name: w.name, nameAr: w.nameAr } : null };
    });
  }

  async detail(id: string, p: Principal) {
    const row = await this.inboundFor(id, p);
    const [presented] = await this.present([row]);
    const items = await this.db
      .select({
        id: whInboundItems.id, productId: whInboundItems.productId, expectedQty: whInboundItems.expectedQty, receivedQty: whInboundItems.receivedQty, damagedQty: whInboundItems.damagedQty,
        sku: whProducts.sku, name: whProducts.name, barcode: whProducts.barcode, photoUrl: whProducts.photoUrl,
      })
      .from(whInboundItems)
      .innerJoin(whProducts, eq(whProducts.id, whInboundItems.productId))
      .where(eq(whInboundItems.inboundId, row.id))
      .orderBy(asc(whProducts.sku));
    return { ...presented, items };
  }

  /** Only before the warehouse started counting. */
  async cancel(id: string, p: Principal, meta: RequestMetaInfo) {
    const row = await this.inboundFor(id, p);
    const res = await this.db.update(whInbounds).set({ status: 'CANCELLED' }).where(and(eq(whInbounds.id, row.id), eq(whInbounds.status, 'ANNOUNCED')));
    if (!(res as unknown as [{ affectedRows: number }])[0].affectedRows) {
      throw new DomainError('INBOUND_NOT_CANCELLABLE', `${row.code} is already ${row.status.toLowerCase()}`, HttpStatus.CONFLICT, { status: row.status });
    }
    await this.audit.record(p, { action: 'inbound.cancel', entity: 'Inbound', entityId: row.id, before: { status: row.status }, after: { status: 'CANCELLED' } }, meta);
    return this.detail(row.id, p);
  }

  /**
   * The warehouse counts units in. Sellable units land on the receiving dock
   * (waiting for put-away), damaged ones in quarantine. Can be called several
   * times; `complete` closes the shipment and charges the handling fee once.
   */
  async receive(id: string, dto: ReceiveInboundDto, p: Principal, meta: RequestMetaInfo | null) {
    const found = await this.inboundFor(id, p);
    const actor = actorFromPrincipal(p);
    const lines = dto.lines.filter((l) => l.receivedQty + (l.damagedQty ?? 0) > 0);
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const [row] = await tx.select().from(whInbounds).where(eq(whInbounds.id, found.id)).for('update').limit(1);
        if (row.status !== 'ANNOUNCED' && row.status !== 'RECEIVING') {
          throw new DomainError('INBOUND_CLOSED', `${row.code} is ${row.status.toLowerCase()} and cannot be received`, HttpStatus.CONFLICT, { status: row.status });
        }
        const products = await this.stock.lockProducts(tx, lines.map((l) => l.productId));
        const dock = await this.stock.systemLocation(tx, row.warehouseId, 'RECEIVING');
        const quarantine = await this.stock.systemLocation(tx, row.warehouseId, 'DAMAGED');
        const items = await tx.select().from(whInboundItems).where(eq(whInboundItems.inboundId, row.id));
        const itemBy = new Map(items.map((i) => [i.productId, i]));
        let received = 0;
        let damaged = 0;
        for (const l of lines) {
          const product = products.get(l.productId);
          if (!product || product.brandId !== row.brandId) throw new DomainError('UNKNOWN_PRODUCT', 'This product does not belong to the brand of the shipment', HttpStatus.UNPROCESSABLE_ENTITY, { productId: l.productId });
          const dmg = l.damagedQty ?? 0;
          const base = { product, warehouseId: row.warehouseId, refType: 'INBOUND' as const, refId: row.id, note: dto.note ?? null };
          if (l.receivedQty > 0) await this.stock.apply(tx, { ...base, locationId: dock.id, type: 'RECEIVED', qty: l.receivedQty, onHandDelta: l.receivedQty }, actor);
          if (dmg > 0) await this.stock.apply(tx, { ...base, locationId: quarantine.id, type: 'DAMAGED', qty: dmg, onHandDelta: dmg, reason: 'INBOUND_DAMAGED' }, actor);
          const item = itemBy.get(l.productId);
          if (item) {
            await tx.update(whInboundItems).set({ receivedQty: item.receivedQty + l.receivedQty, damagedQty: item.damagedQty + dmg }).where(eq(whInboundItems.id, item.id));
          } else {
            // Not announced by the brand: recorded as an unexpected line.
            await tx.insert(whInboundItems).values({ inboundId: row.id, productId: l.productId, expectedQty: 0, receivedQty: l.receivedQty, damagedQty: dmg });
          }
          received += l.receivedQty;
          damaged += dmg;
        }
        const receivedUnits = row.receivedUnits + received;
        const damagedUnits = row.damagedUnits + damaged;
        const done = dto.complete === true;
        if (done && receivedUnits + damagedUnits === 0) throw new DomainError('NOTHING_RECEIVED', 'Count at least one unit before closing the shipment', HttpStatus.UNPROCESSABLE_ENTITY);
        await tx.update(whInbounds).set({
          receivedUnits, damagedUnits, status: done ? 'RECEIVED' : 'RECEIVING',
          ...(done ? { receivedAt: new Date(), receivedById: principalUserId(p) } : {}),
        }).where(eq(whInbounds.id, row.id));
        if (done) {
          const { inboundPerUnitCents: rate } = await this.charges.rates();
          const units = receivedUnits + damagedUnits;
          await this.charges.charge(tx, {
            brandId: row.brandId, type: 'INBOUND', reference: `fulfilment:inbound:${row.id}`, day: cairoToday(), units, feeCents: units * rate, refId: row.id,
            description: `Inbound handling ${row.code}: ${units} unit(s)`, actorId: actor.actorId,
          });
        }
        await this.audit.record(p, {
          action: done ? 'inbound.complete' : 'inbound.receive', entity: 'Inbound', entityId: row.id,
          before: { status: row.status, receivedUnits: row.receivedUnits, damagedUnits: row.damagedUnits }, after: { status: done ? 'RECEIVED' : 'RECEIVING', receivedUnits, damagedUnits, lines },
        }, meta, tx);
      }),
    );
    return this.detail(found.id, p);
  }

  // ------------------------------------------------------------------ put-away

  /** Units on the receiving docks waiting for a bin, with a suggested bin (where the SKU already lives, else an empty one). */
  async putAwayQueue(warehouseId?: string | null) {
    const rows = await this.db
      .select({
        productId: whStockBalances.productId, warehouseId: whStockBalances.warehouseId, qty: whStockBalances.onHand, updatedAt: whStockBalances.updatedAt,
        sku: whProducts.sku, name: whProducts.name, barcode: whProducts.barcode, photoUrl: whProducts.photoUrl, brandId: whProducts.brandId, warehouseCode: whWarehouses.code,
      })
      .from(whStockBalances)
      .innerJoin(whLocations, eq(whLocations.id, whStockBalances.locationId))
      .innerJoin(whProducts, eq(whProducts.id, whStockBalances.productId))
      .innerJoin(whWarehouses, eq(whWarehouses.id, whStockBalances.warehouseId))
      .where(and(eq(whLocations.kind, 'RECEIVING'), gt(whStockBalances.onHand, 0), warehouseId ? eq(whStockBalances.warehouseId, warehouseId) : undefined))
      .orderBy(asc(whStockBalances.updatedAt))
      .limit(500);
    if (!rows.length) return [];
    const whIds = [...new Set(rows.map((r) => r.warehouseId))];
    const [homes, bins, used, brandMap] = await Promise.all([
      this.db
        .select({ productId: whStockBalances.productId, warehouseId: whStockBalances.warehouseId, code: whLocations.code, onHand: whStockBalances.onHand })
        .from(whStockBalances)
        .innerJoin(whLocations, eq(whLocations.id, whStockBalances.locationId))
        .where(and(inArray(whStockBalances.productId, rows.map((r) => r.productId)), eq(whLocations.kind, 'STORAGE'), eq(whLocations.isActive, true), gt(whStockBalances.onHand, 0)))
        .orderBy(desc(whStockBalances.onHand)),
      this.db.select({ id: whLocations.id, warehouseId: whLocations.warehouseId, code: whLocations.code }).from(whLocations)
        .where(and(inArray(whLocations.warehouseId, whIds), eq(whLocations.kind, 'STORAGE'), eq(whLocations.isActive, true))).orderBy(asc(whLocations.pickSeq), asc(whLocations.code)),
      this.db.select({ locationId: whStockBalances.locationId }).from(whStockBalances).where(and(inArray(whStockBalances.warehouseId, whIds), gt(whStockBalances.onHand, 0))),
      loadByIds(this.db, brands, brands.id, rows.map((r) => r.brandId)),
    ]);
    const usedIds = new Set(used.map((u) => u.locationId));
    const empty = new Map<string, string[]>();
    for (const b of bins) if (!usedIds.has(b.id)) empty.set(b.warehouseId, [...(empty.get(b.warehouseId) ?? []), b.code]);
    const cursor = new Map<string, number>();
    return rows.map((r) => {
      const home = homes.find((h) => h.productId === r.productId && h.warehouseId === r.warehouseId);
      let suggestedBin = home?.code ?? null;
      if (!suggestedBin) {
        const list = empty.get(r.warehouseId) ?? [];
        const i = cursor.get(r.warehouseId) ?? 0;
        suggestedBin = list[i] ?? null;
        cursor.set(r.warehouseId, i + 1);
      }
      const b = brandMap.get(r.brandId);
      return { ...r, brand: b ? { id: b.id, code: b.code, name: b.name } : null, suggestedBin };
    });
  }

  /** Moves counted units from the receiving dock into a storage bin, where they become available. */
  async putAway(dto: PutAwayDto, p: Principal, meta: RequestMetaInfo | null) {
    const warehouse = await this.catalog.warehouse(dto.warehouseId);
    const bin = await this.stock.bin(this.db, warehouse.id, dto.location);
    const actor = actorFromPrincipal(p);
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const product = (await this.stock.lockProducts(tx, [dto.productId])).get(dto.productId);
        if (!product) throw notFound('Product', dto.productId);
        const dock = await this.stock.systemLocation(tx, warehouse.id, 'RECEIVING');
        await this.stock.move(tx, { product, warehouseId: warehouse.id, type: 'PUT_AWAY', qty: dto.qty, fromLocationId: dock.id, toLocationId: bin.id, refType: 'MANUAL' }, actor);
        await this.audit.record(p, { action: 'stock.putaway', entity: 'Product', entityId: product.id, after: { warehouseId: warehouse.id, bin: bin.code, qty: dto.qty } }, meta, tx);
      }),
    );
    return { productId: dto.productId, bin: bin.code, qty: dto.qty, stock: await this.stock.summary(this.db, dto.productId, warehouse.id) };
  }

  // ------------------------------------------------------------------ inventory

  /** Stock per product and location (what is where). */
  async stockList(q: StockListQuery, p: Principal) {
    const brandId = brandFilter(p, q.brandId);
    const term = q.q?.trim();
    const where = whereAll(
      gt(whStockBalances.onHand, 0),
      brandId ? eq(whStockBalances.brandId, brandId) : undefined,
      q.warehouseId ? eq(whStockBalances.warehouseId, q.warehouseId) : undefined,
      q.productId ? eq(whStockBalances.productId, q.productId) : undefined,
      term ? or(like(whProducts.sku, `%${likeEscape(term)}%`), like(whProducts.name, `%${likeEscape(term)}%`), eq(whProducts.barcode, term), eq(whLocations.code, term.toUpperCase())) : undefined,
    );
    const base = () =>
      this.db
        .select({
          id: whStockBalances.id, productId: whStockBalances.productId, brandId: whStockBalances.brandId, warehouseId: whStockBalances.warehouseId, locationId: whStockBalances.locationId,
          onHand: whStockBalances.onHand, reserved: whStockBalances.reserved, updatedAt: whStockBalances.updatedAt,
          sku: whProducts.sku, name: whProducts.name, barcode: whProducts.barcode, locationCode: whLocations.code, kind: whLocations.kind, warehouseCode: whWarehouses.code,
        })
        .from(whStockBalances)
        .innerJoin(whProducts, eq(whProducts.id, whStockBalances.productId))
        .innerJoin(whLocations, eq(whLocations.id, whStockBalances.locationId))
        .innerJoin(whWarehouses, eq(whWarehouses.id, whStockBalances.warehouseId));
    const [rows, [{ n }]] = await Promise.all([
      base().where(where).orderBy(asc(whWarehouses.code), asc(whLocations.pickSeq), asc(whLocations.code), asc(whProducts.sku)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(whStockBalances).innerJoin(whProducts, eq(whProducts.id, whStockBalances.productId)).innerJoin(whLocations, eq(whLocations.id, whStockBalances.locationId)).where(where),
    ]);
    const brandMap = await loadByIds(this.db, brands, brands.id, rows.map((r) => r.brandId));
    return paginate(rows.map((r) => ({ ...r, brand: brandMap.has(r.brandId) ? { id: r.brandId, code: brandMap.get(r.brandId)!.code, name: brandMap.get(r.brandId)!.name } : null })), Number(n), q);
  }

  /** The stock ledger, newest first. */
  async movements(q: MovementListQuery, p: Principal) {
    const brandId = brandFilter(p, q.brandId);
    const where = whereAll(
      brandId ? eq(whStockMovements.brandId, brandId) : undefined,
      q.productId ? eq(whStockMovements.productId, q.productId) : undefined,
      q.warehouseId ? eq(whStockMovements.warehouseId, q.warehouseId) : undefined,
      q.type ? eq(whStockMovements.type, q.type) : undefined,
    );
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select({
          id: whStockMovements.id, productId: whStockMovements.productId, type: whStockMovements.type, qty: whStockMovements.qty, onHandDelta: whStockMovements.onHandDelta,
          reservedDelta: whStockMovements.reservedDelta, refType: whStockMovements.refType, refId: whStockMovements.refId, reason: whStockMovements.reason, note: whStockMovements.note,
          actorName: whStockMovements.actorName, createdAt: whStockMovements.createdAt, sku: whProducts.sku, name: whProducts.name, locationCode: whLocations.code, kind: whLocations.kind,
        })
        .from(whStockMovements)
        .innerJoin(whProducts, eq(whProducts.id, whStockMovements.productId))
        .innerJoin(whLocations, eq(whLocations.id, whStockMovements.locationId))
        .where(where)
        .orderBy(desc(whStockMovements.createdAt), desc(whStockMovements.id))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(whStockMovements).where(where),
    ]);
    return paginate(rows, Number(n), q);
  }

  // ------------------------------------------------------------------ counts & corrections

  /** Cycle count: the counted quantity replaces the book quantity of each bin; the difference is an ADJUSTED movement. */
  async count(dto: StockCountDto, p: Principal, meta: RequestMetaInfo | null) {
    const warehouse = await this.catalog.warehouse(dto.warehouseId);
    const actor = actorFromPrincipal(p);
    const bins = new Map<string, Awaited<ReturnType<StockService['bin']>>>();
    for (const l of dto.lines) if (!bins.has(l.location)) bins.set(l.location, await this.stock.bin(this.db, warehouse.id, l.location));
    const seen = new Set<string>();
    for (const l of dto.lines) {
      const key = `${l.productId}:${bins.get(l.location)!.id}`;
      if (seen.has(key)) throw new DomainError('DUPLICATE_COUNT_LINE', 'The same product and bin appear twice in this count', HttpStatus.BAD_REQUEST);
      seen.add(key);
    }
    const countId = newId();
    const result = await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const products = await this.stock.lockProducts(tx, dto.lines.map((l) => l.productId));
        const out: Array<{ productId: string; sku: string; bin: string; bookQty: number; countedQty: number; diff: number }> = [];
        for (const l of dto.lines) {
          const product = products.get(l.productId);
          if (!product) throw notFound('Product', l.productId);
          const bin = bins.get(l.location)!;
          const [bal] = await tx.select().from(whStockBalances).where(and(eq(whStockBalances.productId, product.id), eq(whStockBalances.locationId, bin.id))).for('update').limit(1);
          const book = bal?.onHand ?? 0;
          const reserved = bal?.reserved ?? 0;
          if (l.countedQty < reserved) {
            throw new DomainError('COUNT_BELOW_RESERVED', `${product.sku} in ${bin.code}: ${reserved} unit(s) are reserved for orders — cancel or pick them first`, HttpStatus.CONFLICT, { sku: product.sku, bin: bin.code, reserved, countedQty: l.countedQty });
          }
          const diff = l.countedQty - book;
          if (diff !== 0) {
            await this.stock.apply(tx, { product, warehouseId: warehouse.id, locationId: bin.id, type: 'ADJUSTED', qty: Math.abs(diff), onHandDelta: diff, refType: 'COUNT', refId: countId, reason: dto.reason, note: dto.note ?? null }, actor);
          }
          out.push({ productId: product.id, sku: product.sku, bin: bin.code, bookQty: book, countedQty: l.countedQty, diff });
        }
        await this.audit.record(p, { action: 'stock.count', entity: 'Warehouse', entityId: warehouse.id, before: { lines: out.map((o) => ({ sku: o.sku, bin: o.bin, qty: o.bookQty })) }, after: { countId, reason: dto.reason, note: dto.note ?? null, lines: out.map((o) => ({ sku: o.sku, bin: o.bin, qty: o.countedQty, diff: o.diff })) } }, meta, tx);
        return out;
      }),
    );
    return { countId, reason: dto.reason, lines: result, adjusted: result.filter((r) => r.diff !== 0).length, netUnits: result.reduce((a, r) => a + r.diff, 0) };
  }

  /** Takes sellable units out of a bin into the damaged quarantine. */
  async damage(dto: DamageStockDto, p: Principal, meta: RequestMetaInfo | null) {
    const warehouse = await this.catalog.warehouse(dto.warehouseId);
    const bin = await this.stock.bin(this.db, warehouse.id, dto.location);
    const actor = actorFromPrincipal(p);
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const product = (await this.stock.lockProducts(tx, [dto.productId])).get(dto.productId);
        if (!product) throw notFound('Product', dto.productId);
        const quarantine = await this.stock.systemLocation(tx, warehouse.id, 'DAMAGED');
        await this.stock.move(tx, { product, warehouseId: warehouse.id, type: 'DAMAGED', qty: dto.qty, fromLocationId: bin.id, toLocationId: quarantine.id, refType: 'MANUAL', reason: 'DAMAGED_IN_STORAGE', note: dto.note }, actor);
        await this.audit.record(p, { action: 'stock.damage', entity: 'Product', entityId: product.id, after: { warehouseId: warehouse.id, bin: bin.code, qty: dto.qty, note: dto.note } }, meta, tx);
      }),
    );
    return { productId: dto.productId, bin: bin.code, qty: dto.qty, stock: await this.stock.summary(this.db, dto.productId, warehouse.id) };
  }

  /** Numbers for the warehouse board. */
  async opsCounters(warehouseId?: string | null) {
    const wh = warehouseId ? eq(whInbounds.warehouseId, warehouseId) : undefined;
    const [inbound, [dock]] = await Promise.all([
      this.db.select({ status: whInbounds.status, n: count() }).from(whInbounds).where(and(inArray(whInbounds.status, ['ANNOUNCED', 'RECEIVING']), wh)).groupBy(whInbounds.status),
      this.db
        .select({ units: sql<number>`coalesce(sum(${whStockBalances.onHand}), 0)`.mapWith(Number) })
        .from(whStockBalances)
        .innerJoin(whLocations, eq(whLocations.id, whStockBalances.locationId))
        .where(and(eq(whLocations.kind, 'RECEIVING'), warehouseId ? eq(whStockBalances.warehouseId, warehouseId) : undefined)),
    ]);
    const by = Object.fromEntries(inbound.map((r) => [r.status, Number(r.n)]));
    return { inboundAnnounced: by.ANNOUNCED ?? 0, inboundReceiving: by.RECEIVING ?? 0, putAwayUnits: dock.units };
  }
}
