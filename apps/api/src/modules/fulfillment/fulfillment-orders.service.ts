import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, like, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import {
  brandLocations, brands, hubs, orders, users, whAllocations, whInbounds, whLocations, whOrderItems, whOrders, whProducts, whStockBalances, whWarehouses, zones,
  type WhDeliveryRequest, type WhOrderStatus,
} from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { SequenceService } from '../../core/sequence.service';
import { DomainError, notFound } from '../../common/errors';
import { actorFromPrincipal, type ActorContext } from '../../common/actor';
import { brandScope, isStaff, principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { offsetOf, paginate } from '../../common/pagination';
import { cairoToday, likeEscape, loadByIds, whereAll, withDeadlockRetry } from '../../db/helpers';
import { newId } from '../../db/columns';
import { isDuplicateOn } from '../orders/ops-kit';
import type { CreateOrderInput } from '../orders/orders.contract';
import { OrderFactoryService } from '../orders/order-factory.service';
import { OrderWorkflowService } from '../orders/order-workflow.service';
import { PushService } from '../push/push.service';
import { brandFilter, CatalogService, targetBrand, type WarehouseRow } from './catalog.service';
import { ChargesService } from './charges.service';
import { StockService, type ProductRow } from './stock.service';
import type { CancelFulfillmentDto, CreateFulfillmentOrderDto, FulfillmentListQuery, PackDto, PickDto, ReturnToStockDto } from './fulfillment.dto';

type WhOrderRow = typeof whOrders.$inferSelect;
const OPEN: WhOrderStatus[] = ['RESERVED', 'PICKING', 'PICKED'];

/**
 * Fulfilment orders: the brand asks GoTurtle to ship SKUs it stores with us.
 * Stock is reserved at creation, picked by bin order, packed, and then handed
 * to the normal delivery flow as a regular order (created through the orders
 * factory and received at the warehouse's hub through the order workflow).
 */
@Injectable()
export class FulfillmentOrdersService {
  private readonly log = new Logger('Fulfilment');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly seq: SequenceService,
    private readonly stock: StockService,
    private readonly catalog: CatalogService,
    private readonly charges: ChargesService,
    private readonly factory: OrderFactoryService,
    private readonly workflow: OrderWorkflowService,
    private readonly push: PushService,
  ) {}

  // ------------------------------------------------------------------ create (reserve)

  async create(dto: CreateFulfillmentOrderDto, p: Principal, meta: RequestMetaInfo | null) {
    const brandId = targetBrand(p, dto.brandId);
    const actor = actorFromPrincipal(p);

    // Items → products of this brand (by id or SKU), merged per product.
    const ids = dto.items.map((i) => i.productId).filter((x): x is string => !!x);
    const skus = dto.items.map((i) => i.sku).filter((x): x is string => !!x);
    if (dto.items.some((i) => !i.productId && !i.sku)) throw new DomainError('INVALID_ITEM', 'Every item needs a productId or a sku', HttpStatus.BAD_REQUEST, { field: 'items' });
    const found = await this.db.select().from(whProducts).where(and(eq(whProducts.brandId, brandId), or(ids.length ? inArray(whProducts.id, ids) : undefined, skus.length ? inArray(whProducts.sku, skus) : undefined)));
    const byId = new Map(found.map((r) => [r.id, r]));
    const bySku = new Map(found.map((r) => [r.sku, r]));
    const qtyBy = new Map<string, number>();
    for (const it of dto.items) {
      const product = it.productId ? byId.get(it.productId) : bySku.get(it.sku!);
      if (!product || !product.isActive) throw new DomainError('UNKNOWN_PRODUCT', `Product ${it.sku ?? it.productId} does not exist for this brand`, HttpStatus.UNPROCESSABLE_ENTITY, { field: 'items', productId: it.productId ?? null, sku: it.sku ?? null });
      qtyBy.set(product.id, (qtyBy.get(product.id) ?? 0) + it.qty);
    }
    const productIds = [...qtyBy.keys()];
    const units = [...qtyBy.values()].reduce((a, b) => a + b, 0);
    const weightGrams = Math.min(100_000, productIds.reduce((a, id) => a + byId.get(id)!.weightGrams * qtyBy.get(id)!, 0));

    const warehouse = await this.chooseWarehouse(dto.warehouseId ?? null, qtyBy);
    const location = await this.ensurePickupLocation(brandId, warehouse);
    const delivery: WhDeliveryRequest = {
      recipient: { name: dto.recipient.name, phone: dto.recipient.phone, altPhone: dto.recipient.altPhone ?? null },
      address: { ...dto.address },
      paymentMethod: dto.paymentMethod ?? 'COD',
      codAmountCents: dto.codAmountCents,
      serviceLevel: dto.serviceLevel,
      scheduledDate: dto.scheduledDate ?? null,
      feesPaidBy: dto.feesPaidBy,
      allowOpening: dto.allowOpening,
      isFragile: dto.isFragile,
      notes: dto.notes ?? null,
    };
    // Validates recipient, address, zone, service and price exactly like a normal order — before any stock is touched.
    const prepared = await this.factory.prepare(this.orderInput({ brandId, brandReference: dto.brandReference ?? null, delivery, weightGrams, unitsCount: units }, [], location.id, actor));
    if (dto.brandReference) await this.factory.assertReferenceFree(brandId, dto.brandReference);

    const id = newId();
    const code = await this.seq.code('FO', 'wh_order');
    try {
      await withDeadlockRetry(() =>
        this.db.transaction(async (tx) => {
          const products = await this.stock.lockProducts(tx, productIds);
          await tx.insert(whOrders).values({
            id, code, brandId, warehouseId: warehouse.id, status: 'RESERVED', brandReference: dto.brandReference || null, recipientName: dto.recipient.name.trim().slice(0, 150),
            recipientPhone: prepared.phone, delivery, unitsCount: units, weightGrams, notes: dto.notes || null, createdById: principalUserId(p),
          });
          for (const productId of productIds) {
            const product = products.get(productId)!;
            const qty = qtyBy.get(productId)!;
            const itemId = newId();
            await tx.insert(whOrderItems).values({ id: itemId, fulfillmentId: id, productId, qty });
            const bins = await tx
              .select({ locationId: whStockBalances.locationId, onHand: whStockBalances.onHand, reserved: whStockBalances.reserved })
              .from(whStockBalances)
              .innerJoin(whLocations, eq(whLocations.id, whStockBalances.locationId))
              .where(and(eq(whStockBalances.productId, productId), eq(whStockBalances.warehouseId, warehouse.id), eq(whLocations.kind, 'STORAGE'), eq(whLocations.isActive, true), gt(whStockBalances.onHand, whStockBalances.reserved)))
              .orderBy(asc(whLocations.pickSeq), asc(whLocations.code));
            let left = qty;
            for (const b of bins) {
              if (left <= 0) break;
              const take = Math.min(left, b.onHand - b.reserved);
              await this.stock.apply(tx, { product, warehouseId: warehouse.id, locationId: b.locationId, type: 'RESERVED', qty: take, reservedDelta: take, refType: 'ORDER', refId: id }, actor);
              await tx.insert(whAllocations).values({ fulfillmentId: id, itemId, productId, locationId: b.locationId, qty: take });
              left -= take;
            }
            if (left > 0) {
              throw new DomainError('INSUFFICIENT_STOCK', `Only ${qty - left} of ${qty} unit(s) of ${product.sku} are available`, HttpStatus.UNPROCESSABLE_ENTITY, { field: 'items', sku: product.sku, productId, requested: qty, available: qty - left });
            }
          }
          await this.audit.record(p, { action: 'fulfilment.create', entity: 'FulfillmentOrder', entityId: id, after: { code, brandId, warehouseId: warehouse.id, units, items: Object.fromEntries(qtyBy) } }, meta, tx);
        }),
      );
    } catch (err) {
      if (isDuplicateOn(err, 'wh_order_brand_ref_uq')) throw new DomainError('DUPLICATE_REFERENCE', `A fulfilment order with reference "${dto.brandReference}" already exists`, HttpStatus.CONFLICT, { field: 'brandReference' });
      throw err;
    }
    void this.notifyLowStock(brandId, productIds, qtyBy).catch((err) => this.log.warn(`low-stock alert failed: ${err instanceof Error ? err.message : String(err)}`));
    return this.detail(id, p);
  }

  /** The requested warehouse, else the first active one that can cover every line (else the first active one, so the error names the short SKU). */
  private async chooseWarehouse(requested: string | null, qtyBy: Map<string, number>): Promise<WarehouseRow> {
    if (requested) {
      const w = await this.catalog.warehouse(requested);
      if (!w.isActive) throw new DomainError('WAREHOUSE_INACTIVE', `${w.code} is not shipping at the moment`, HttpStatus.UNPROCESSABLE_ENTITY, { field: 'warehouseId' });
      return w;
    }
    const list = await this.db.select().from(whWarehouses).where(eq(whWarehouses.isActive, true)).orderBy(asc(whWarehouses.code));
    if (!list.length) throw new DomainError('NO_WAREHOUSE', 'No warehouse is available yet', HttpStatus.UNPROCESSABLE_ENTITY);
    for (const w of list) {
      const sums = await this.stock.summaries(this.db, [...qtyBy.keys()], w.id);
      if ([...qtyBy.entries()].every(([id, qty]) => (sums.get(id)?.available ?? 0) >= qty)) return w;
    }
    return list[0];
  }

  /** Fulfilment parcels leave from the warehouse: the brand gets a pickup location at the warehouse's hub (created once). */
  async ensurePickupLocation(brandId: string, warehouse: WarehouseRow, db: DbOrTx = this.db) {
    const name = `GoTurtle ${warehouse.code}`;
    const [existing] = await db.select().from(brandLocations).where(and(eq(brandLocations.brandId, brandId), eq(brandLocations.name, name))).limit(1);
    if (existing) {
      if (!existing.isActive) await db.update(brandLocations).set({ isActive: true }).where(eq(brandLocations.id, existing.id));
      return existing;
    }
    const [hub] = await db.select().from(hubs).where(eq(hubs.id, warehouse.hubId)).limit(1);
    const [zone] = await db.select({ id: zones.id }).from(zones).where(and(eq(zones.hubId, warehouse.hubId), eq(zones.isActive, true))).orderBy(asc(zones.code)).limit(1);
    if (!hub || !zone) throw new DomainError('WAREHOUSE_NOT_READY', `${warehouse.code}: the hub has no delivery zone yet`, HttpStatus.UNPROCESSABLE_ENTITY);
    const [brand] = await db.select({ phone: brands.phone }).from(brands).where(eq(brands.id, brandId)).limit(1);
    const id = newId();
    await db.insert(brandLocations).values({
      id, brandId, name, contactName: warehouse.name.slice(0, 120), phone: hub.phone ?? brand?.phone ?? '+201000000000', addressLine: hub.address, zoneId: zone.id, lat: hub.lat, lng: hub.lng, isDefault: false,
    });
    return (await db.select().from(brandLocations).where(eq(brandLocations.id, id)).limit(1))[0];
  }

  private orderInput(
    o: Pick<WhOrderRow, 'brandId' | 'brandReference' | 'weightGrams' | 'unitsCount'> & { delivery: WhDeliveryRequest; id?: string; code?: string },
    items: Array<{ qty: number; product: Pick<ProductRow, 'sku' | 'name' | 'unitValueCents'> }>,
    pickupLocationId: string,
    actor: ActorContext,
    weightGrams?: number,
  ): CreateOrderInput {
    const d = o.delivery;
    const description = items.map((i) => `${i.qty} × ${i.product.name}`).join(', ').slice(0, 500) || null;
    return {
      brandId: o.brandId,
      brandReference: o.brandReference,
      source: OrderFactoryService.sourceFor(actor),
      serviceLevel: d.serviceLevel,
      recipient: d.recipient,
      address: d.address,
      package: {
        description, itemsCount: Math.min(999, Math.max(1, o.unitsCount)), weightGrams: weightGrams ?? Math.max(1, o.weightGrams), isFragile: d.isFragile, allowOpening: d.allowOpening,
        declaredValueCents: items.reduce((a, i) => a + i.qty * i.product.unitValueCents, 0),
      },
      paymentMethod: d.paymentMethod,
      codAmountCents: d.codAmountCents,
      feesPaidBy: d.feesPaidBy,
      pickupLocationId,
      scheduledDate: d.scheduledDate && d.scheduledDate >= cairoToday() ? d.scheduledDate : null,
      notes: d.notes ?? null,
      tags: ['FULFILMENT'],
      metadata: o.id ? { fulfillmentOrderId: o.id, fulfillmentCode: o.code } : null,
    };
  }

  /** Push to the brand owners when a reservation takes a SKU to or below its threshold. */
  private async notifyLowStock(brandId: string, productIds: string[], reservedNow: Map<string, number>) {
    const { lowStockPush } = await this.charges.rates();
    if (!lowStockPush) return;
    const rows = await this.db.select().from(whProducts).where(and(inArray(whProducts.id, productIds), gt(whProducts.lowStockThreshold, 0)));
    if (!rows.length) return;
    const sums = await this.stock.summaries(this.db, rows.map((r) => r.id));
    const crossed = rows.filter((r) => {
      const now = sums.get(r.id)?.available ?? 0;
      return now <= r.lowStockThreshold && now + (reservedNow.get(r.id) ?? 0) > r.lowStockThreshold;
    });
    if (!crossed.length) return;
    const owners = await this.db.select({ id: users.id, locale: users.locale }).from(users).where(and(eq(users.brandId, brandId), eq(users.role, 'BRAND_OWNER'), eq(users.status, 'ACTIVE')));
    for (const r of crossed) {
      const left = sums.get(r.id)?.available ?? 0;
      for (const u of owners) {
        await this.push.sendToUser(u.id, u.locale === 'ar'
          ? { title: 'المخزون قرّب يخلص', body: `${r.name} (${r.sku}): فاضل ${left} قطعة بس في المخزن`, url: '/brand/stock?lowStock=1', tag: `low-stock:${r.id}` }
          : { title: 'Low stock', body: `${r.name} (${r.sku}): only ${left} unit(s) left in the warehouse`, url: '/brand/stock?lowStock=1', tag: `low-stock:${r.id}` });
      }
    }
  }

  // ------------------------------------------------------------------ read

  private async orderFor(id: string, p: Principal): Promise<WhOrderRow> {
    const [row] = await this.db.select().from(whOrders).where(or(eq(whOrders.id, id), eq(whOrders.code, id.toUpperCase()))).limit(1);
    const scope = brandScope(p);
    if (!row || (scope && row.brandId !== scope)) throw notFound('Fulfilment order', id);
    return row;
  }

  async list(q: FulfillmentListQuery, p: Principal) {
    const brandId = brandFilter(p, q.brandId);
    const term = q.q?.trim();
    const where = whereAll(
      brandId ? eq(whOrders.brandId, brandId) : undefined,
      q.warehouseId ? eq(whOrders.warehouseId, q.warehouseId) : undefined,
      q.status ? eq(whOrders.status, q.status) : undefined,
      term ? or(like(whOrders.code, `%${likeEscape(term)}%`), like(whOrders.brandReference, `%${likeEscape(term)}%`), like(whOrders.recipientName, `%${likeEscape(term)}%`), like(whOrders.recipientPhone, `%${likeEscape(term)}%`), eq(whOrders.trackingNumber, term.toUpperCase())) : undefined,
    );
    const [rows, [{ n }], counts] = await Promise.all([
      this.db.select().from(whOrders).where(where).orderBy(q.order === 'asc' ? asc(whOrders.createdAt) : desc(whOrders.createdAt), desc(whOrders.id)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(whOrders).where(where),
      this.db.select({ status: whOrders.status, n: count() }).from(whOrders)
        .where(whereAll(brandId ? eq(whOrders.brandId, brandId) : undefined, q.warehouseId ? eq(whOrders.warehouseId, q.warehouseId) : undefined)).groupBy(whOrders.status),
    ]);
    return { ...paginate(await this.present(rows), Number(n), q), counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
  }

  private async present(rows: WhOrderRow[]) {
    const [brandMap, whMap, orderMap] = await Promise.all([
      loadByIds(this.db, brands, brands.id, rows.map((r) => r.brandId)),
      loadByIds(this.db, whWarehouses, whWarehouses.id, rows.map((r) => r.warehouseId)),
      loadByIds(this.db, orders, orders.id, rows.map((r) => r.orderId).filter((x): x is string => !!x)),
    ]);
    return rows.map((r) => {
      const b = brandMap.get(r.brandId);
      const w = whMap.get(r.warehouseId);
      const o = r.orderId ? orderMap.get(r.orderId) : null;
      return {
        ...r,
        brand: b ? { id: b.id, code: b.code, name: b.name } : null,
        warehouse: w ? { id: w.id, code: w.code, name: w.name, nameAr: w.nameAr } : null,
        order: o ? { id: o.id, trackingNumber: o.trackingNumber, status: o.status } : null,
      };
    });
  }

  /** The order with its lines and the pick list in walking order (bin sequence). */
  async detail(id: string, p: Principal) {
    const row = await this.orderFor(id, p);
    const [presented] = await this.present([row]);
    const [items, pickList] = await Promise.all([
      this.db
        .select({
          id: whOrderItems.id, productId: whOrderItems.productId, qty: whOrderItems.qty, pickedQty: whOrderItems.pickedQty, restockedQty: whOrderItems.restockedQty, damagedQty: whOrderItems.damagedQty,
          sku: whProducts.sku, name: whProducts.name, barcode: whProducts.barcode, photoUrl: whProducts.photoUrl,
        })
        .from(whOrderItems)
        .innerJoin(whProducts, eq(whProducts.id, whOrderItems.productId))
        .where(eq(whOrderItems.fulfillmentId, row.id))
        .orderBy(asc(whProducts.sku)),
      this.db
        .select({
          id: whAllocations.id, productId: whAllocations.productId, qty: whAllocations.qty, pickedQty: whAllocations.pickedQty, locationId: whAllocations.locationId,
          bin: whLocations.code, pickSeq: whLocations.pickSeq, sku: whProducts.sku, name: whProducts.name, barcode: whProducts.barcode,
        })
        .from(whAllocations)
        .innerJoin(whLocations, eq(whLocations.id, whAllocations.locationId))
        .innerJoin(whProducts, eq(whProducts.id, whAllocations.productId))
        .where(eq(whAllocations.fulfillmentId, row.id))
        .orderBy(asc(whLocations.pickSeq), asc(whLocations.code), asc(whProducts.sku)),
    ]);
    return { ...presented, items, pickList };
  }

  // ------------------------------------------------------------------ pick

  /** Confirms picked units: they leave the bin (and its reservation) for the packing bench. */
  async pick(id: string, dto: PickDto, p: Principal, meta: RequestMetaInfo | null) {
    const found = await this.orderFor(id, p);
    const actor = actorFromPrincipal(p);
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const [row] = await tx.select().from(whOrders).where(eq(whOrders.id, found.id)).for('update').limit(1);
        if (row.status !== 'RESERVED' && row.status !== 'PICKING') throw new DomainError('INVALID_STATE', `${row.code} is ${row.status.toLowerCase()} and cannot be picked`, HttpStatus.CONFLICT, { status: row.status });
        const allocs = await tx.select().from(whAllocations).where(eq(whAllocations.fulfillmentId, row.id));
        const allocBy = new Map(allocs.map((a) => [a.id, a]));
        const want = dto.lines?.length ? dto.lines.map((l) => ({ id: l.allocationId, qty: l.qty })) : allocs.filter((a) => a.pickedQty < a.qty).map((a) => ({ id: a.id, qty: undefined as number | undefined }));
        const products = await this.stock.lockProducts(tx, allocs.map((a) => a.productId));
        const bench = await this.stock.systemLocation(tx, row.warehouseId, 'PACKING');
        const pickedByItem = new Map<string, number>();
        for (const w of want) {
          const a = allocBy.get(w.id);
          if (!a) throw notFound('Pick line', w.id);
          const left = a.qty - a.pickedQty;
          const qty = w.qty ?? left;
          if (qty <= 0) continue;
          if (qty > left) throw new DomainError('PICK_TOO_MANY', `Only ${left} unit(s) are left to pick on this line`, HttpStatus.UNPROCESSABLE_ENTITY, { allocationId: a.id, left });
          await this.stock.move(tx, { product: products.get(a.productId)!, warehouseId: row.warehouseId, type: 'PICKED', qty, fromLocationId: a.locationId, toLocationId: bench.id, releaseReserved: true, refType: 'ORDER', refId: row.id }, actor);
          a.pickedQty += qty;
          await tx.update(whAllocations).set({ pickedQty: a.pickedQty }).where(eq(whAllocations.id, a.id));
          pickedByItem.set(a.itemId, (pickedByItem.get(a.itemId) ?? 0) + qty);
        }
        for (const [itemId, qty] of pickedByItem) await tx.update(whOrderItems).set({ pickedQty: sql`${whOrderItems.pickedQty} + ${qty}` }).where(eq(whOrderItems.id, itemId));
        const done = allocs.every((a) => a.pickedQty >= a.qty);
        const status: WhOrderStatus = done ? 'PICKED' : 'PICKING';
        await tx.update(whOrders).set({ status, ...(done ? { pickedAt: new Date() } : {}) }).where(eq(whOrders.id, row.id));
        await this.audit.record(p, { action: 'fulfilment.pick', entity: 'FulfillmentOrder', entityId: row.id, before: { status: row.status }, after: { status, picked: Object.fromEntries(pickedByItem) } }, meta, tx);
      }),
    );
    return this.detail(found.id, p);
  }

  // ------------------------------------------------------------------ pack & hand off

  /**
   * Confirms the parcel (optionally against scans), ships the units out of
   * stock and creates the delivery order — already received at the warehouse's
   * hub — in one transaction. From here the parcel is a normal GoTurtle order.
   */
  async pack(id: string, dto: PackDto, p: Principal, meta: RequestMetaInfo | null) {
    const found = await this.orderFor(id, p);
    const actor = actorFromPrincipal(p);
    const warehouse = await this.catalog.warehouse(found.warehouseId);
    const location = await this.ensurePickupLocation(found.brandId, warehouse);
    const items = await this.db.select({ item: whOrderItems, product: whProducts }).from(whOrderItems).innerJoin(whProducts, eq(whProducts.id, whOrderItems.productId)).where(eq(whOrderItems.fulfillmentId, found.id));

    if (dto.scans?.length) {
      const scanned = new Map<string, number>();
      for (const s of dto.scans) {
        const key = s.code.trim().toUpperCase();
        const hit = items.find((i) => i.product.sku === key || (i.product.barcode && i.product.barcode.toUpperCase() === key));
        if (!hit) throw new DomainError('PACK_MISMATCH', `${s.code} is not part of ${found.code}`, HttpStatus.UNPROCESSABLE_ENTITY, { code: s.code });
        scanned.set(hit.product.id, (scanned.get(hit.product.id) ?? 0) + s.qty);
      }
      const diff = items.filter((i) => (scanned.get(i.product.id) ?? 0) !== i.item.qty).map((i) => ({ sku: i.product.sku, expected: i.item.qty, scanned: scanned.get(i.product.id) ?? 0 }));
      if (diff.length) throw new DomainError('PACK_MISMATCH', 'The scanned items do not match the order', HttpStatus.UNPROCESSABLE_ENTITY, { lines: diff });
    }

    const input = this.orderInput(found as WhOrderRow & { delivery: WhDeliveryRequest }, items.map((i) => ({ qty: i.item.qty, product: i.product })), location.id, actor, dto.weightGrams);
    const prepared = await this.factory.prepare(input);
    for (let attempt = 1; ; attempt++) {
      try {
        await this.workflow.run(async (tx, fx) => {
          const [row] = await tx.select().from(whOrders).where(eq(whOrders.id, found.id)).for('update').limit(1);
          if (row.status !== 'PICKED') throw new DomainError('INVALID_STATE', row.status === 'HANDED_OFF' ? `${row.code} was already packed` : `Pick ${row.code} completely before packing`, HttpStatus.CONFLICT, { status: row.status });
          const products = await this.stock.lockProducts(tx, items.map((i) => i.product.id));
          const bench = await this.stock.systemLocation(tx, row.warehouseId, 'PACKING');
          for (const i of items) {
            const base = { product: products.get(i.product.id)!, warehouseId: row.warehouseId, locationId: bench.id, qty: i.item.qty, refType: 'ORDER' as const, refId: row.id };
            await this.stock.apply(tx, { ...base, type: 'PACKED' }, actor);
            await this.stock.apply(tx, { ...base, type: 'SHIPPED', onHandDelta: -i.item.qty }, actor);
          }
          const order = await this.factory.insertPrepared(tx, fx, prepared, actor);
          await this.workflow.apply(tx, fx, order.id, 'RECEIVED_AT_HUB', actor, { hubId: warehouse.hubId, note: `Packed at ${warehouse.code} (${row.code})`, meta });
          await tx.update(whOrders).set({ status: 'HANDED_OFF', orderId: order.id, trackingNumber: order.trackingNumber, handedOffAt: new Date(), ...(dto.weightGrams ? { weightGrams: dto.weightGrams } : {}) }).where(eq(whOrders.id, row.id));
          const rates = await this.charges.rates();
          await this.charges.charge(tx, {
            brandId: row.brandId, type: 'PICK_PACK', reference: `fulfilment:pickpack:${row.id}`, day: cairoToday(), units: row.unitsCount,
            feeCents: rates.pickPackPerOrderCents + rates.pickPackPerItemCents * row.unitsCount, refId: row.id,
            description: `Pick & pack ${row.code}: ${row.unitsCount} unit(s)`, actorId: actor.actorId,
          });
          await this.audit.record(p, { action: 'fulfilment.pack', entity: 'FulfillmentOrder', entityId: row.id, before: { status: row.status }, after: { status: 'HANDED_OFF', orderId: order.id, trackingNumber: order.trackingNumber } }, meta, tx);
        });
        break;
      } catch (err) {
        if (isDuplicateOn(err, 'orders_brand_ref_uq')) throw new DomainError('DUPLICATE_REFERENCE', `A delivery order with reference "${found.brandReference}" already exists for this brand`, HttpStatus.CONFLICT);
        if (isDuplicateOn(err, 'tracking') && attempt < 4) continue;
        throw err;
      }
    }
    return this.detail(found.id, p);
  }

  // ------------------------------------------------------------------ cancel

  /** Releases the reservation (and puts picked units back in their bins). Brands may cancel only before picking starts. */
  async cancel(id: string, dto: CancelFulfillmentDto, p: Principal, meta: RequestMetaInfo | null) {
    const found = await this.orderFor(id, p);
    const actor = actorFromPrincipal(p);
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const [row] = await tx.select().from(whOrders).where(eq(whOrders.id, found.id)).for('update').limit(1);
        const allowed: WhOrderStatus[] = isStaff(p) ? OPEN : ['RESERVED'];
        if (!allowed.includes(row.status)) {
          throw new DomainError('NOT_CANCELLABLE', OPEN.includes(row.status) ? `${row.code} is already being picked — contact support to cancel it` : `${row.code} is ${row.status.toLowerCase().replace('_', ' ')} and cannot be cancelled`, HttpStatus.CONFLICT, { status: row.status });
        }
        const allocs = await tx.select().from(whAllocations).where(eq(whAllocations.fulfillmentId, row.id));
        const products = await this.stock.lockProducts(tx, allocs.map((a) => a.productId));
        const bench = await this.stock.systemLocation(tx, row.warehouseId, 'PACKING');
        for (const a of allocs) {
          const product = products.get(a.productId)!;
          const base = { product, warehouseId: row.warehouseId, refType: 'ORDER' as const, refId: row.id, reason: 'ORDER_CANCELLED' };
          if (a.qty - a.pickedQty > 0) await this.stock.apply(tx, { ...base, locationId: a.locationId, type: 'UNRESERVED', qty: a.qty - a.pickedQty, reservedDelta: -(a.qty - a.pickedQty) }, actor);
          if (a.pickedQty > 0) await this.stock.move(tx, { ...base, type: 'PUT_AWAY', qty: a.pickedQty, fromLocationId: bench.id, toLocationId: a.locationId }, actor);
        }
        await tx.update(whOrders).set({ status: 'CANCELLED', cancelledAt: new Date() }).where(eq(whOrders.id, row.id));
        await this.audit.record(p, { action: 'fulfilment.cancel', entity: 'FulfillmentOrder', entityId: row.id, before: { status: row.status }, after: { status: 'CANCELLED', reason: dto.reason ?? null } }, meta, tx);
      }),
    );
    return this.detail(found.id, p);
  }

  // ------------------------------------------------------------------ returns

  /**
   * A parcel that came back (delivery order waiting for return, or cancelled)
   * goes back into stock: good units to the receiving dock for put-away,
   * damaged ones to quarantine. A RETURN_PENDING delivery order is closed as
   * RETURNED through the order workflow in the same transaction.
   */
  async returnToStock(id: string, dto: ReturnToStockDto, p: Principal, meta: RequestMetaInfo | null) {
    const found = await this.orderFor(id, p);
    const actor = actorFromPrincipal(p);
    await this.workflow.run(async (tx, fx) => {
      const [row] = await tx.select().from(whOrders).where(eq(whOrders.id, found.id)).for('update').limit(1);
      if (row.status !== 'HANDED_OFF' || !row.orderId) throw new DomainError('INVALID_STATE', `${row.code} is ${row.status.toLowerCase().replace('_', ' ')}: only shipped orders can come back to stock`, HttpStatus.CONFLICT, { status: row.status });
      const order = await this.workflow.lock(tx, row.orderId);
      if (order.status !== 'RETURN_PENDING' && order.status !== 'CANCELLED') {
        throw new DomainError('ORDER_NOT_RETURNING', `Delivery order ${order.trackingNumber} is ${order.status.toLowerCase().replace(/_/g, ' ')}; it can be restocked once it is waiting for return or cancelled`, HttpStatus.CONFLICT, { orderStatus: order.status });
      }
      const items = await tx.select().from(whOrderItems).where(eq(whOrderItems.fulfillmentId, row.id));
      const itemBy = new Map(items.map((i) => [i.productId, i]));
      const products = await this.stock.lockProducts(tx, dto.lines.map((l) => l.productId));
      const dock = await this.stock.systemLocation(tx, row.warehouseId, 'RECEIVING');
      const quarantine = await this.stock.systemLocation(tx, row.warehouseId, 'DAMAGED');
      let total = 0;
      const seen = new Set<string>();
      for (const l of dto.lines) {
        const item = itemBy.get(l.productId);
        const product = products.get(l.productId);
        if (!item || !product || seen.has(l.productId)) throw new DomainError('UNKNOWN_PRODUCT', 'A returned product is not on this order (or is listed twice)', HttpStatus.UNPROCESSABLE_ENTITY, { productId: l.productId });
        seen.add(l.productId);
        const dmg = l.damagedQty ?? 0;
        if (l.restockQty + dmg > item.qty) throw new DomainError('RETURN_TOO_MANY', `${product.sku}: only ${item.qty} unit(s) were shipped`, HttpStatus.UNPROCESSABLE_ENTITY, { sku: product.sku, shipped: item.qty });
        const base = { product, warehouseId: row.warehouseId, refType: 'ORDER' as const, refId: row.id, note: dto.note ?? null };
        if (l.restockQty > 0) await this.stock.apply(tx, { ...base, locationId: dock.id, type: 'RETURNED', qty: l.restockQty, onHandDelta: l.restockQty }, actor);
        if (dmg > 0) await this.stock.apply(tx, { ...base, locationId: quarantine.id, type: 'DAMAGED', qty: dmg, onHandDelta: dmg, reason: 'RETURN_DAMAGED' }, actor);
        await tx.update(whOrderItems).set({ restockedQty: l.restockQty, damagedQty: dmg }).where(eq(whOrderItems.id, item.id));
        total += l.restockQty + dmg;
      }
      if (total === 0) throw new DomainError('NOTHING_RETURNED', 'Enter the units that came back', HttpStatus.UNPROCESSABLE_ENTITY);
      if (order.status === 'RETURN_PENDING') {
        await this.workflow.apply(tx, fx, order.id, 'RETURNED', actor, { hubId: (await this.catalog.warehouse(row.warehouseId, tx)).hubId, note: `Returned to stock (${row.code})`, meta });
      }
      await tx.update(whOrders).set({ status: 'RETURNED', returnedAt: new Date() }).where(eq(whOrders.id, row.id));
      await this.audit.record(p, { action: 'fulfilment.return', entity: 'FulfillmentOrder', entityId: row.id, before: { status: row.status }, after: { status: 'RETURNED', lines: dto.lines, note: dto.note ?? null } }, meta, tx);
    });
    return this.detail(found.id, p);
  }

  // ------------------------------------------------------------------ overview

  /** Headline numbers for the brand dashboard cards and the ops warehouse board. */
  async overview(p: Principal, requestedBrandId?: string | null, warehouseId?: string | null) {
    const brandId = brandFilter(p, requestedBrandId);
    const products = await this.db.select().from(whProducts).where(whereAll(brandId ? eq(whProducts.brandId, brandId) : undefined, eq(whProducts.isActive, true))).limit(5000);
    const sums = await this.stock.summaries(this.db, products.map((r) => r.id), warehouseId);
    let available = 0, reserved = 0, receiving = 0, damaged = 0, lowStock = 0;
    for (const r of products) {
      const s = sums.get(r.id);
      available += s?.available ?? 0;
      reserved += s?.reserved ?? 0;
      receiving += s?.receiving ?? 0;
      damaged += s?.damaged ?? 0;
      if (r.lowStockThreshold > 0 && (s?.available ?? 0) <= r.lowStockThreshold) lowStock++;
    }
    const scopeOrders = whereAll(brandId ? eq(whOrders.brandId, brandId) : undefined, warehouseId ? eq(whOrders.warehouseId, warehouseId) : undefined);
    const scopeInbound = whereAll(brandId ? eq(whInbounds.brandId, brandId) : undefined, warehouseId ? eq(whInbounds.warehouseId, warehouseId) : undefined);
    const [orderCounts, inboundCounts] = await Promise.all([
      this.db.select({ status: whOrders.status, n: count() }).from(whOrders).where(scopeOrders).groupBy(whOrders.status),
      this.db.select({ status: whInbounds.status, n: count() }).from(whInbounds).where(scopeInbound).groupBy(whInbounds.status),
    ]);
    return {
      products: products.length,
      lowStock,
      units: { available, reserved, receiving, damaged },
      orders: Object.fromEntries(orderCounts.map((c) => [c.status, Number(c.n)])),
      inbounds: Object.fromEntries(inboundCounts.map((c) => [c.status, Number(c.n)])),
    };
  }
}
