import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, count, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { applyBp } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { brands, whCharges, whStockMovements, type WhChargeType } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { JobsService } from '../../core/jobs.service';
import { LedgerService } from '../../core/ledger/ledger.service';
import { brandScope, type Principal } from '../../common/principal';
import { offsetOf, paginate } from '../../common/pagination';
import { cairoToday, loadByIds, whereAll, withDeadlockRetry } from '../../db/helpers';
import { addDays, endOfCairoDay } from '../orders/ops-kit';
import { PricingService } from '../pricing/pricing.service';
import { SettingsService } from '../settings/settings.service';
import type { ChargeListQuery } from './fulfillment.dto';

export interface ChargeInput {
  brandId: string;
  type: WhChargeType;
  /** Idempotency key, shared with the ledger transaction. */
  reference: string;
  day: string;
  units: number;
  feeCents: number;
  refId?: string | null;
  description: string;
  actorId?: string | null;
}

/** How many days back the storage job looks for a day it has not charged yet. */
const STORAGE_CATCH_UP_DAYS = 3;
const STORAGE_BATCH = 100;

/**
 * Fulfilment fees: inbound handling, pick & pack and daily storage. Rates come
 * from the `expansion` settings, VAT from the brand's rate card, and the money
 * moves through the ledger (Dr brand wallet / Cr fulfilment revenue + VAT),
 * idempotent by reference. The settlement picks the charges up as adjustments.
 */
@Injectable()
export class ChargesService implements OnModuleInit {
  private readonly log = new Logger('FulfilmentCharges');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly ledger: LedgerService,
    private readonly pricing: PricingService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit() {
    this.jobs.register({ name: 'fulfillment.storage', everySeconds: 1800, timeoutSeconds: 60, run: () => this.runStorageJob() });
  }

  rates() {
    return this.settings.get('expansion');
  }

  /** Posts one fee inside the caller's transaction. Returns null when there is nothing to charge or it was charged before. */
  async charge(tx: DbOrTx, c: ChargeInput) {
    if (c.feeCents <= 0) return null;
    const [dup] = await tx.select({ id: whCharges.id }).from(whCharges).where(eq(whCharges.reference, c.reference)).limit(1);
    if (dup) return null;
    const { card } = await this.pricing.rateCardForBrand(c.brandId, tx);
    const vatCents = applyBp(c.feeCents, card.vatBp);
    const posted = await this.ledger.post(tx, {
      kind: 'FEE_ADJUSTMENT',
      reference: c.reference,
      description: c.description,
      createdById: c.actorId ?? null,
      metadata: { fulfilment: c.type, units: c.units, refId: c.refId ?? null, day: c.day },
      lines: [
        { account: { brandWallet: c.brandId }, debit: c.feeCents + vatCents },
        { account: { company: 'REVENUE_FULFILMENT' }, credit: c.feeCents },
        { account: { company: 'VAT_PAYABLE' }, credit: vatCents },
      ],
    });
    if (posted.duplicate) return null;
    await tx.insert(whCharges).values({
      brandId: c.brandId, type: c.type, reference: c.reference, day: c.day, units: c.units, feeCents: c.feeCents, vatCents,
      totalCents: c.feeCents + vatCents, refId: c.refId ?? null, description: c.description.slice(0, 300),
    });
    return { feeCents: c.feeCents, vatCents, totalCents: c.feeCents + vatCents };
  }

  // ------------------------------------------------------------------ storage

  /** Units every brand had in the warehouses at the end of `day` (from the movement ledger, so past days are exact). */
  async unitsAtEndOf(day: string): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ brandId: whStockMovements.brandId, units: sql<number>`coalesce(sum(${whStockMovements.onHandDelta}), 0)`.mapWith(Number) })
      .from(whStockMovements)
      .where(lte(whStockMovements.createdAt, endOfCairoDay(day)))
      .groupBy(whStockMovements.brandId);
    return new Map(rows.filter((r) => r.units > 0).map((r) => [r.brandId, r.units]));
  }

  /** Charges storage for one closed Cairo day. Safe to run any number of times. */
  async chargeStorageFor(day: string, limit = STORAGE_BATCH): Promise<{ day: string; charged: number; skipped: number; remaining: number }> {
    if (day >= cairoToday()) return { day, charged: 0, skipped: 0, remaining: 0 };
    const { storagePerUnitDayCents: rate } = await this.rates();
    const units = await this.unitsAtEndOf(day);
    if (!units.size || rate <= 0) return { day, charged: 0, skipped: units.size, remaining: 0 };
    const done = new Set(
      (await this.db.select({ brandId: whCharges.brandId }).from(whCharges).where(and(eq(whCharges.type, 'STORAGE'), eq(whCharges.day, day), inArray(whCharges.brandId, [...units.keys()])))).map((r) => r.brandId),
    );
    const todo = [...units.entries()].filter(([brandId]) => !done.has(brandId));
    let charged = 0;
    for (const [brandId, n] of todo.slice(0, limit)) {
      const res = await withDeadlockRetry(() =>
        this.db.transaction((tx) =>
          this.charge(tx, {
            brandId, type: 'STORAGE', reference: `fulfilment:storage:${brandId}:${day}`, day, units: n, feeCents: n * rate,
            description: `Storage ${day}: ${n} unit(s) × ${(rate / 100).toFixed(2)} EGP`,
          }),
        ),
      );
      if (res) charged++;
    }
    return { day, charged, skipped: done.size, remaining: Math.max(0, todo.length - limit) };
  }

  /** Daily job: yesterday plus a short catch-up window (missed cron days). */
  async runStorageJob(): Promise<string> {
    const today = cairoToday();
    let budget = STORAGE_BATCH;
    const parts: string[] = [];
    for (let back = STORAGE_CATCH_UP_DAYS; back >= 1 && budget > 0; back--) {
      const res = await this.chargeStorageFor(addDays(today, -back), budget);
      budget -= res.charged;
      if (res.charged) parts.push(`${res.day}: ${res.charged}`);
    }
    return parts.length ? `storage charged — ${parts.join(', ')}` : 'nothing to charge';
  }

  // ------------------------------------------------------------------ read

  async list(q: ChargeListQuery, p: Principal) {
    const brandId = brandScope(p) ?? q.brandId ?? null;
    const where = whereAll(brandId ? eq(whCharges.brandId, brandId) : undefined, q.type ? eq(whCharges.type, q.type) : undefined);
    const [rows, [{ n }], totals] = await Promise.all([
      this.db.select().from(whCharges).where(where).orderBy(desc(whCharges.createdAt), desc(whCharges.id)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(whCharges).where(where),
      this.db
        .select({ type: whCharges.type, total: sql<number>`coalesce(sum(${whCharges.totalCents}), 0)`.mapWith(Number), units: sql<number>`coalesce(sum(${whCharges.units}), 0)`.mapWith(Number) })
        .from(whCharges)
        .where(brandId ? eq(whCharges.brandId, brandId) : undefined)
        .groupBy(whCharges.type),
    ]);
    const brandMap = await loadByIds(this.db, brands, brands.id, rows.map((r) => r.brandId));
    const rates = await this.rates();
    return {
      ...paginate(rows.map((r) => ({ ...r, brand: brandMap.has(r.brandId) ? { id: r.brandId, code: brandMap.get(r.brandId)!.code, name: brandMap.get(r.brandId)!.name } : null })), Number(n), q),
      totals: Object.fromEntries(totals.map((t) => [t.type, { totalCents: t.total, units: t.units }])),
      rates: {
        storagePerUnitDayCents: rates.storagePerUnitDayCents, pickPackPerOrderCents: rates.pickPackPerOrderCents,
        pickPackPerItemCents: rates.pickPackPerItemCents, inboundPerUnitCents: rates.inboundPerUnitCents,
      },
    };
  }
}
