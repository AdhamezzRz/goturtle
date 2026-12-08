import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, like, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { brands, hubs, whLocations, whProducts, whStockBalances, whWarehouses } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainError, notFound } from '../../common/errors';
import { brandScope, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { offsetOf, paginate } from '../../common/pagination';
import { likeEscape, loadByIds, whereAll } from '../../db/helpers';
import { newId } from '../../db/columns';
import { isDuplicateOn } from '../orders/ops-kit';
import { EMPTY_SUMMARY, StockService, type ProductRow } from './stock.service';
import type {
  CreateLocationDto, CreateProductDto, CreateWarehouseDto, GenerateLocationsDto, ProductListQuery, UpdateLocationDto, UpdateProductDto, UpdateWarehouseDto,
} from './fulfillment.dto';

export type WarehouseRow = typeof whWarehouses.$inferSelect;

/** Brand a request works on: brand users → their own; staff must name one. */
export function targetBrand(p: Principal, requested?: string | null): string {
  const scope = brandScope(p);
  if (scope) return scope;
  if (!requested) throw new DomainError('BRAND_REQUIRED', 'brandId is required for staff', HttpStatus.BAD_REQUEST);
  return requested;
}

/** Brand filter for lists: brand users are pinned to their brand, staff may filter. */
export function brandFilter(p: Principal, requested?: string | null): string | null {
  return brandScope(p) ?? requested ?? null;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Warehouses, storage locations and the product catalogue. */
@Injectable()
export class CatalogService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly stock: StockService,
  ) {}

  // ------------------------------------------------------------------ warehouses

  async listWarehouses(opts: { activeOnly?: boolean } = {}) {
    const rows = await this.db
      .select({ w: whWarehouses, hubCode: hubs.code, hubName: hubs.name, hubNameAr: hubs.nameAr, hubAddress: hubs.address })
      .from(whWarehouses)
      .innerJoin(hubs, eq(hubs.id, whWarehouses.hubId))
      .where(opts.activeOnly ? eq(whWarehouses.isActive, true) : undefined)
      .orderBy(asc(whWarehouses.code));
    const ids = rows.map((r) => r.w.id);
    const bins = ids.length
      ? await this.db.select({ id: whLocations.warehouseId, n: count() }).from(whLocations).where(and(inArray(whLocations.warehouseId, ids), eq(whLocations.kind, 'STORAGE'))).groupBy(whLocations.warehouseId)
      : [];
    const units = ids.length
      ? await this.db
          .select({ id: whStockBalances.warehouseId, n: sql<number>`coalesce(sum(${whStockBalances.onHand}), 0)`.mapWith(Number) })
          .from(whStockBalances)
          .where(inArray(whStockBalances.warehouseId, ids))
          .groupBy(whStockBalances.warehouseId)
      : [];
    const binsBy = new Map(bins.map((b) => [b.id, Number(b.n)]));
    const unitsBy = new Map(units.map((u) => [u.id, u.n]));
    return rows.map((r) => ({
      ...r.w,
      hub: { id: r.w.hubId, code: r.hubCode, name: r.hubName, nameAr: r.hubNameAr, address: r.hubAddress },
      binsCount: binsBy.get(r.w.id) ?? 0,
      unitsOnHand: unitsBy.get(r.w.id) ?? 0,
    }));
  }

  async warehouse(id: string, db: DbOrTx = this.db): Promise<WarehouseRow> {
    const [w] = await db.select().from(whWarehouses).where(eq(whWarehouses.id, id)).limit(1);
    if (!w) throw notFound('Warehouse', id);
    return w;
  }

  /** Creates the warehouse with its three system locations (receiving dock, packing bench, damaged quarantine). Idempotent per hub. */
  async createWarehouse(dto: CreateWarehouseDto, p: Principal | null, meta?: RequestMetaInfo | null): Promise<WarehouseRow> {
    const [hub] = await this.db.select().from(hubs).where(eq(hubs.id, dto.hubId)).limit(1);
    if (!hub) throw notFound('Hub', dto.hubId);
    const [existing] = await this.db.select().from(whWarehouses).where(eq(whWarehouses.hubId, hub.id)).limit(1);
    if (existing) {
      if (p) throw new DomainError('WAREHOUSE_EXISTS', `${hub.code} already has a warehouse (${existing.code})`, HttpStatus.CONFLICT, { warehouseId: existing.id });
      return existing;
    }
    const id = newId();
    const code = dto.code ?? `WH-${hub.code.replace(/^HUB-/, '')}`;
    try {
      await this.db.transaction(async (tx) => {
        await tx.insert(whWarehouses).values({ id, code, name: dto.name ?? `${hub.name} warehouse`, nameAr: dto.nameAr ?? (hub.nameAr ? `مستودع ${hub.nameAr.replace(/^مخزن\s*/, '')}` : null), hubId: hub.id });
        await tx.insert(whLocations).values([
          { warehouseId: id, code: 'DOCK', kind: 'RECEIVING', pickSeq: 0 },
          { warehouseId: id, code: 'PACK', kind: 'PACKING', pickSeq: 0 },
          { warehouseId: id, code: 'DMG', kind: 'DAMAGED', pickSeq: 0 },
        ]);
        await this.audit.record(p, { action: 'warehouse.create', entity: 'Warehouse', entityId: id, after: { code, hubId: hub.id } }, meta ?? null, tx);
      });
    } catch (err) {
      if (!isDuplicateOn(err, 'wh_warehouses')) throw err;
      // Lost a race with a parallel create for the same hub: seeds get the winner, HTTP callers a conflict.
      const [winner] = await this.db.select().from(whWarehouses).where(eq(whWarehouses.hubId, hub.id)).limit(1);
      if (!p && winner) return winner;
      throw new DomainError('WAREHOUSE_EXISTS', 'A warehouse with this code or hub already exists', HttpStatus.CONFLICT);
    }
    return this.warehouse(id);
  }

  async updateWarehouse(id: string, dto: UpdateWarehouseDto, p: Principal, meta: RequestMetaInfo) {
    const before = await this.warehouse(id);
    if (Object.keys(dto).length) await this.db.update(whWarehouses).set(dto).where(eq(whWarehouses.id, id));
    await this.audit.record(p, { action: 'warehouse.update', entity: 'Warehouse', entityId: id, before, after: dto }, meta);
    return this.warehouse(id);
  }

  // ------------------------------------------------------------------ locations

  async listLocations(warehouseId: string) {
    await this.warehouse(warehouseId);
    const rows = await this.db.select().from(whLocations).where(eq(whLocations.warehouseId, warehouseId)).orderBy(asc(whLocations.pickSeq), asc(whLocations.code));
    const usage = await this.db
      .select({ id: whStockBalances.locationId, units: sql<number>`coalesce(sum(${whStockBalances.onHand}), 0)`.mapWith(Number), skus: sql<number>`count(*)`.mapWith(Number) })
      .from(whStockBalances)
      .where(and(eq(whStockBalances.warehouseId, warehouseId), gt(whStockBalances.onHand, 0)))
      .groupBy(whStockBalances.locationId);
    const by = new Map(usage.map((u) => [u.id, u]));
    return rows.map((l) => ({ ...l, units: by.get(l.id)?.units ?? 0, skus: by.get(l.id)?.skus ?? 0 }));
  }

  async createLocation(warehouseId: string, dto: CreateLocationDto, p: Principal | null, meta?: RequestMetaInfo | null) {
    await this.warehouse(warehouseId);
    const id = newId();
    try {
      await this.db.insert(whLocations).values({ id, warehouseId, code: dto.code, kind: 'STORAGE', zone: dto.zone ?? null, aisle: dto.aisle ?? null, bin: dto.bin ?? null, pickSeq: dto.pickSeq ?? (await this.nextPickSeq(warehouseId)) });
    } catch (err) {
      if (isDuplicateOn(err, 'wh_loc_code_uq')) throw new DomainError('DUPLICATE_LOCATION', `Location ${dto.code} already exists in this warehouse`, HttpStatus.CONFLICT);
      throw err;
    }
    await this.audit.record(p, { action: 'warehouse.location.create', entity: 'WarehouseLocation', entityId: id, after: { warehouseId, ...dto } }, meta ?? null);
    return (await this.db.select().from(whLocations).where(eq(whLocations.id, id)).limit(1))[0];
  }

  /** Creates zone-aisle-bin locations (A-01-01 … A-04-10), skipping the ones that exist. */
  async generateLocations(warehouseId: string, dto: GenerateLocationsDto, p: Principal | null, meta?: RequestMetaInfo | null) {
    await this.warehouse(warehouseId);
    const existing = new Set((await this.db.select({ code: whLocations.code }).from(whLocations).where(eq(whLocations.warehouseId, warehouseId))).map((r) => r.code));
    let seq = await this.nextPickSeq(warehouseId);
    const values: Array<typeof whLocations.$inferInsert> = [];
    for (let a = 1; a <= dto.aisles; a++) {
      for (let b = 1; b <= dto.binsPerAisle; b++) {
        const code = `${dto.zone}-${pad2(a)}-${pad2(b)}`;
        if (existing.has(code)) continue;
        values.push({ warehouseId, code, kind: 'STORAGE', zone: dto.zone, aisle: pad2(a), bin: pad2(b), pickSeq: seq });
        seq += 10;
      }
    }
    for (let i = 0; i < values.length; i += 200) await this.db.insert(whLocations).values(values.slice(i, i + 200));
    if (values.length) await this.audit.record(p, { action: 'warehouse.location.generate', entity: 'Warehouse', entityId: warehouseId, after: { ...dto, created: values.length } }, meta ?? null);
    return { created: values.length, skipped: dto.aisles * dto.binsPerAisle - values.length };
  }

  async updateLocation(id: string, dto: UpdateLocationDto, p: Principal, meta: RequestMetaInfo) {
    const [loc] = await this.db.select().from(whLocations).where(eq(whLocations.id, id)).limit(1);
    if (!loc) throw notFound('Location', id);
    if (loc.kind !== 'STORAGE') throw new DomainError('NOT_A_BIN', 'System locations cannot be changed', HttpStatus.UNPROCESSABLE_ENTITY);
    if (dto.isActive === false) {
      const [{ n }] = await this.db.select({ n: sql<number>`coalesce(sum(${whStockBalances.onHand}), 0)`.mapWith(Number) }).from(whStockBalances).where(eq(whStockBalances.locationId, id));
      if (n > 0) throw new DomainError('LOCATION_NOT_EMPTY', `${loc.code} still holds ${n} unit(s)`, HttpStatus.CONFLICT, { units: n });
    }
    if (Object.keys(dto).length) await this.db.update(whLocations).set(dto).where(eq(whLocations.id, id));
    await this.audit.record(p, { action: 'warehouse.location.update', entity: 'WarehouseLocation', entityId: id, before: loc, after: dto }, meta);
    return (await this.db.select().from(whLocations).where(eq(whLocations.id, id)).limit(1))[0];
  }

  private async nextPickSeq(warehouseId: string): Promise<number> {
    const [{ m }] = await this.db.select({ m: sql<number>`coalesce(max(${whLocations.pickSeq}), 0)`.mapWith(Number) }).from(whLocations).where(eq(whLocations.warehouseId, warehouseId));
    return m + 10;
  }

  // ------------------------------------------------------------------ products

  async createProduct(dto: CreateProductDto, p: Principal, meta: RequestMetaInfo | null) {
    const brandId = targetBrand(p, dto.brandId);
    const [brand] = await this.db.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).limit(1);
    if (!brand) throw notFound('Brand', brandId);
    const id = newId();
    const { brandId: _ignored, ...fields } = dto;
    try {
      await this.db.insert(whProducts).values({ id, brandId, ...fields, barcode: fields.barcode || null });
    } catch (err) {
      if (isDuplicateOn(err, 'wh_product_sku_uq')) throw new DomainError('DUPLICATE_SKU', `SKU ${dto.sku} already exists`, HttpStatus.CONFLICT, { field: 'sku' });
      throw err;
    }
    await this.audit.record(p, { action: 'product.create', entity: 'Product', entityId: id, after: { brandId, sku: dto.sku, name: dto.name } }, meta);
    return this.productDetail(id, p);
  }

  /** The product if the caller may see it (other brands → 404). */
  async productFor(id: string, p: Principal, db: DbOrTx = this.db): Promise<ProductRow> {
    const [row] = await db.select().from(whProducts).where(eq(whProducts.id, id)).limit(1);
    const scope = brandScope(p);
    if (!row || (scope && row.brandId !== scope)) throw notFound('Product', id);
    return row;
  }

  async updateProduct(id: string, dto: UpdateProductDto, p: Principal, meta: RequestMetaInfo) {
    const before = await this.productFor(id, p);
    if (dto.isActive === false) {
      const s = await this.stock.summary(this.db, id);
      if (s.onHand + s.damaged > 0) throw new DomainError('PRODUCT_HAS_STOCK', `${before.sku} still has stock in the warehouse and cannot be archived`, HttpStatus.CONFLICT, { onHand: s.onHand, damaged: s.damaged });
    }
    const patch = { ...dto, ...(dto.barcode !== undefined ? { barcode: dto.barcode || null } : {}) };
    if (Object.keys(patch).length) await this.db.update(whProducts).set(patch).where(eq(whProducts.id, id));
    await this.audit.record(p, { action: 'product.update', entity: 'Product', entityId: id, before: { name: before.name, barcode: before.barcode, lowStockThreshold: before.lowStockThreshold, isActive: before.isActive }, after: dto }, meta);
    return this.productDetail(id, p);
  }

  async listProducts(q: ProductListQuery, p: Principal) {
    const brandId = brandFilter(p, q.brandId);
    const term = q.q?.trim();
    const where = whereAll(
      brandId ? eq(whProducts.brandId, brandId) : undefined,
      q.includeInactive ? undefined : eq(whProducts.isActive, true),
      term ? or(like(whProducts.sku, `%${likeEscape(term)}%`), like(whProducts.name, `%${likeEscape(term)}%`), eq(whProducts.barcode, term)) : undefined,
    );
    if (q.lowStock) {
      // Low stock needs the summary, so it is filtered in memory (a brand has hundreds of SKUs, not millions).
      const all = await this.db.select().from(whProducts).where(whereAll(where, gt(whProducts.lowStockThreshold, 0))).orderBy(asc(whProducts.sku)).limit(2000);
      const sums = await this.stock.summaries(this.db, all.map((r) => r.id));
      const low = all.filter((r) => (sums.get(r.id)?.available ?? 0) <= r.lowStockThreshold);
      const page = low.slice(offsetOf(q), offsetOf(q) + q.pageSize);
      return paginate(await this.presentProducts(page, sums), low.length, q);
    }
    const [rows, [{ n }]] = await Promise.all([
      this.db.select().from(whProducts).where(where).orderBy(q.order === 'asc' ? asc(whProducts.createdAt) : desc(whProducts.createdAt), asc(whProducts.sku)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(whProducts).where(where),
    ]);
    return paginate(await this.presentProducts(rows), Number(n), q);
  }

  async presentProducts(rows: ProductRow[], sums?: Map<string, typeof EMPTY_SUMMARY>) {
    const s = sums ?? (await this.stock.summaries(this.db, rows.map((r) => r.id)));
    const brandMap = await loadByIds(this.db, brands, brands.id, rows.map((r) => r.brandId));
    return rows.map((r) => {
      const stock = s.get(r.id) ?? { ...EMPTY_SUMMARY };
      const b = brandMap.get(r.brandId);
      return { ...r, brand: b ? { id: b.id, code: b.code, name: b.name } : null, stock, lowStock: r.lowStockThreshold > 0 && stock.available <= r.lowStockThreshold };
    });
  }

  async productDetail(id: string, p: Principal) {
    const row = await this.productFor(id, p);
    const [presented] = await this.presentProducts([row]);
    const balances = await this.db
      .select({ id: whStockBalances.id, onHand: whStockBalances.onHand, reserved: whStockBalances.reserved, warehouseId: whStockBalances.warehouseId, locationId: whStockBalances.locationId, locationCode: whLocations.code, kind: whLocations.kind, warehouseCode: whWarehouses.code })
      .from(whStockBalances)
      .innerJoin(whLocations, eq(whLocations.id, whStockBalances.locationId))
      .innerJoin(whWarehouses, eq(whWarehouses.id, whStockBalances.warehouseId))
      .where(and(eq(whStockBalances.productId, id), gt(whStockBalances.onHand, 0)))
      .orderBy(asc(whWarehouses.code), asc(whLocations.pickSeq), asc(whLocations.code));
    return { ...presented, balances };
  }
}
