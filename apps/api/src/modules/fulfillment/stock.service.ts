import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { whLocations, whProducts, whStockBalances, whStockMovements, type WhLocationKind, type WhMovementType } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { DomainError, notFound } from '../../common/errors';
import type { ActorContext } from '../../common/actor';

export type ProductRow = typeof whProducts.$inferSelect;
export type LocationRow = typeof whLocations.$inferSelect;
export type BalanceRow = typeof whStockBalances.$inferSelect;

export interface StockLine {
  product: Pick<ProductRow, 'id' | 'brandId' | 'sku'>;
  warehouseId: string;
  locationId: string;
  type: WhMovementType;
  /** Units involved (positive). */
  qty: number;
  onHandDelta?: number;
  reservedDelta?: number;
  refType?: 'INBOUND' | 'ORDER' | 'COUNT' | 'MANUAL' | null;
  refId?: string | null;
  reason?: string | null;
  note?: string | null;
}

export interface StockSummary {
  /** Sellable and not promised to an order (storage bins). */
  available: number;
  /** Promised to fulfilment orders, still in the bins. */
  reserved: number;
  /** Counted in, waiting for put-away. */
  receiving: number;
  /** Picked, on the packing bench. */
  packing: number;
  damaged: number;
  /** Every sellable unit physically in the warehouse (available + reserved + receiving + packing). */
  onHand: number;
}

export const EMPTY_SUMMARY: StockSummary = { available: 0, reserved: 0, receiving: 0, packing: 0, damaged: 0, onHand: 0 };

/**
 * The stock ledger. Every change of stock is one or more `wh_stock_movements`
 * rows plus the matching update of the cached balance, inside the caller's
 * transaction. Callers first take `lockProducts()` (product rows in id order),
 * which serialises all stock changes of a product — so check-then-update on
 * balances is safe and deadlock-free, and on-hand can never go negative
 * (a CHECK constraint backs the rule at the database level).
 */
@Injectable()
export class StockService {
  constructor(@InjectDb() private readonly db: Db) {}

  /** Locks the product rows (FOR UPDATE, in id order). Must be the first stock statement of the transaction. */
  async lockProducts(tx: DbOrTx, productIds: string[]): Promise<Map<string, ProductRow>> {
    const ids = [...new Set(productIds)].sort();
    if (!ids.length) return new Map();
    const rows = await tx.select().from(whProducts).where(inArray(whProducts.id, ids)).orderBy(asc(whProducts.id)).for('update');
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Writes one ledger line and updates the balance. Refuses anything that would make stock negative. */
  async apply(tx: DbOrTx, line: StockLine, actor: ActorContext): Promise<BalanceRow> {
    const onHandDelta = line.onHandDelta ?? 0;
    const reservedDelta = line.reservedDelta ?? 0;
    if (!Number.isInteger(line.qty) || line.qty <= 0 || !Number.isInteger(onHandDelta) || !Number.isInteger(reservedDelta)) {
      throw new DomainError('INVALID_QUANTITY', 'Stock quantities must be whole units', HttpStatus.BAD_REQUEST);
    }
    const where = and(eq(whStockBalances.productId, line.product.id), eq(whStockBalances.locationId, line.locationId));
    let [bal] = await tx.select().from(whStockBalances).where(where).for('update').limit(1);
    if (!bal) {
      await tx.insert(whStockBalances).values({ productId: line.product.id, locationId: line.locationId, warehouseId: line.warehouseId, brandId: line.product.brandId });
      [bal] = await tx.select().from(whStockBalances).where(where).for('update').limit(1);
    }
    const onHand = bal.onHand + onHandDelta;
    const reserved = bal.reserved + reservedDelta;
    if (onHand < 0 || reserved < 0 || reserved > onHand) {
      throw new DomainError('INSUFFICIENT_STOCK', `Not enough stock of ${line.product.sku} in this location`, HttpStatus.UNPROCESSABLE_ENTITY, {
        sku: line.product.sku, locationId: line.locationId, onHand: bal.onHand, reserved: bal.reserved, onHandDelta, reservedDelta,
      });
    }
    if (onHandDelta !== 0 || reservedDelta !== 0) {
      await tx.update(whStockBalances).set({ onHand, reserved }).where(eq(whStockBalances.id, bal.id));
    }
    await tx.insert(whStockMovements).values({
      productId: line.product.id, brandId: line.product.brandId, warehouseId: line.warehouseId, locationId: line.locationId, type: line.type,
      qty: line.qty, onHandDelta, reservedDelta, refType: line.refType ?? null, refId: line.refId ?? null,
      reason: line.reason?.slice(0, 60) ?? null, note: line.note?.slice(0, 500) ?? null, actorId: actor.actorId, actorName: actor.name.slice(0, 150),
    });
    return { ...bal, onHand, reserved };
  }

  /** Moves units between two locations of the same warehouse (two ledger lines of the same type). */
  async move(tx: DbOrTx, line: Omit<StockLine, 'locationId' | 'onHandDelta' | 'reservedDelta'> & { fromLocationId: string; toLocationId: string; releaseReserved?: boolean }, actor: ActorContext) {
    const { fromLocationId, toLocationId, releaseReserved, ...rest } = line;
    await this.apply(tx, { ...rest, locationId: fromLocationId, onHandDelta: -line.qty, reservedDelta: releaseReserved ? -line.qty : 0 }, actor);
    await this.apply(tx, { ...rest, locationId: toLocationId, onHandDelta: line.qty }, actor);
  }

  // ------------------------------------------------------------------ locations

  async systemLocation(db: DbOrTx, warehouseId: string, kind: Exclude<WhLocationKind, 'STORAGE'>): Promise<LocationRow> {
    const [loc] = await db.select().from(whLocations).where(and(eq(whLocations.warehouseId, warehouseId), eq(whLocations.kind, kind))).limit(1);
    if (!loc) throw new DomainError('WAREHOUSE_NOT_READY', `This warehouse has no ${kind.toLowerCase()} location`, HttpStatus.UNPROCESSABLE_ENTITY);
    return loc;
  }

  /** A storage bin by id or code. */
  async bin(db: DbOrTx, warehouseId: string, idOrCode: string): Promise<LocationRow> {
    const key = idOrCode.trim();
    const [byId] = await db.select().from(whLocations).where(and(eq(whLocations.warehouseId, warehouseId), eq(whLocations.id, key))).limit(1);
    const loc = byId ?? (await db.select().from(whLocations).where(and(eq(whLocations.warehouseId, warehouseId), eq(whLocations.code, key.toUpperCase()))).limit(1))[0];
    if (!loc) throw notFound('Location', key);
    if (loc.kind !== 'STORAGE') throw new DomainError('NOT_A_BIN', `${loc.code} is not a storage bin`, HttpStatus.UNPROCESSABLE_ENTITY);
    if (!loc.isActive) throw new DomainError('LOCATION_INACTIVE', `${loc.code} is not in use`, HttpStatus.UNPROCESSABLE_ENTITY);
    return loc;
  }

  // ------------------------------------------------------------------ read models

  /** Stock per product (optionally one warehouse), bucketed by location kind. */
  async summaries(db: DbOrTx, productIds: string[], warehouseId?: string | null): Promise<Map<string, StockSummary>> {
    const out = new Map<string, StockSummary>();
    const ids = [...new Set(productIds)];
    if (!ids.length) return out;
    const rows = await db
      .select({
        productId: whStockBalances.productId,
        kind: whLocations.kind,
        onHand: sql<number>`coalesce(sum(${whStockBalances.onHand}), 0)`.mapWith(Number),
        reserved: sql<number>`coalesce(sum(${whStockBalances.reserved}), 0)`.mapWith(Number),
      })
      .from(whStockBalances)
      .innerJoin(whLocations, eq(whLocations.id, whStockBalances.locationId))
      .where(and(inArray(whStockBalances.productId, ids), warehouseId ? eq(whStockBalances.warehouseId, warehouseId) : undefined))
      .groupBy(whStockBalances.productId, whLocations.kind);
    for (const r of rows) {
      const s = out.get(r.productId) ?? { ...EMPTY_SUMMARY };
      if (r.kind === 'STORAGE') {
        s.available += r.onHand - r.reserved;
        s.reserved += r.reserved;
      } else if (r.kind === 'RECEIVING') s.receiving += r.onHand;
      else if (r.kind === 'PACKING') s.packing += r.onHand;
      else s.damaged += r.onHand;
      if (r.kind !== 'DAMAGED') s.onHand += r.onHand;
      out.set(r.productId, s);
    }
    return out;
  }

  async summary(db: DbOrTx, productId: string, warehouseId?: string | null): Promise<StockSummary> {
    return (await this.summaries(db, [productId], warehouseId)).get(productId) ?? { ...EMPTY_SUMMARY };
  }

  /** Ledger vs cache for one product: used by tests and the inventory health check. */
  async reconcile(productId: string) {
    const [led] = await this.db
      .select({
        onHand: sql<number>`coalesce(sum(${whStockMovements.onHandDelta}), 0)`.mapWith(Number),
        reserved: sql<number>`coalesce(sum(${whStockMovements.reservedDelta}), 0)`.mapWith(Number),
      })
      .from(whStockMovements)
      .where(eq(whStockMovements.productId, productId));
    const [bal] = await this.db
      .select({
        onHand: sql<number>`coalesce(sum(${whStockBalances.onHand}), 0)`.mapWith(Number),
        reserved: sql<number>`coalesce(sum(${whStockBalances.reserved}), 0)`.mapWith(Number),
        minOnHand: sql<number>`coalesce(min(${whStockBalances.onHand}), 0)`.mapWith(Number),
      })
      .from(whStockBalances)
      .where(eq(whStockBalances.productId, productId));
    return { ledger: { onHand: led.onHand, reserved: led.reserved }, balance: { onHand: bal.onHand, reserved: bal.reserved }, minOnHand: bal.minOnHand, consistent: led.onHand === bal.onHand && led.reserved === bal.reserved };
  }
}
