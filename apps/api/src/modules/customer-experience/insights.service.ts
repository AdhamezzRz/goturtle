import { HttpStatus, Injectable } from '@nestjs/common';
import { and, between, count, desc, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { brands, deliveryAttempts, orders, returnRequests, settlements, zones } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { DomainError, notFound } from '../../common/errors';
import { brandScope, type Principal } from '../../common/principal';
import { cairoToday } from '../../db/helpers';
import { addDays, endOfCairoDay, startOfCairoDay } from '../orders/ops-kit';
import { cairoDaySql, pctOf } from './cx.util';
import type { InsightsQuery } from './customer-experience.dto';

const MAX_RANGE_DAYS = 184;
const RETURNED = ['RETURN_PENDING', 'RETURN_OUT', 'RETURNED'] as const;
const CLOSED = ['DELIVERED', ...RETURNED, 'CANCELLED', 'LOST', 'DAMAGED'] as const;
const FORWARD = ['DELIVERY', 'EXCHANGE', 'CASH_COLLECTION'] as const;

export interface InsightCallout {
  key: string;
  tone: 'good' | 'warn' | 'bad' | 'info';
  vars: Record<string, string | number>;
}

const n = (v: unknown) => Number(v ?? 0);
const sumIf = (cond: SQL) => sql<number>`coalesce(sum(case when ${cond} then 1 else 0 end), 0)`;
const inList = (col: typeof orders.status, list: readonly string[]) => sql`${col} in (${sql.join(list.map((s) => sql`${s}`), sql`, `)})`;

/**
 * Brand insights: how the brand's orders created in a date range ended up.
 * Every query filters on (brandId, createdAt) — the orders_brand_created_idx
 * index — and the brand always comes from the caller's own scope, so one
 * brand can never read another's numbers.
 */
@Injectable()
export class InsightsService {
  constructor(@InjectDb() private readonly db: Db) {}

  async brand(q: InsightsQuery, p: Principal) {
    const scope = brandScope(p);
    const brandId = scope ?? q.brandId;
    if (!brandId) throw new DomainError('BRAND_REQUIRED', 'Choose a brand', HttpStatus.BAD_REQUEST);
    const [brand] = await this.db.select({ id: brands.id, name: brands.name }).from(brands).where(eq(brands.id, brandId)).limit(1);
    if (!brand) throw notFound('Brand', brandId);

    const today = cairoToday();
    const to = q.to ?? today;
    const from = q.from ?? addDays(to, -29);
    if (from > to) throw new DomainError('INVALID_RANGE', 'The start day must be before the end day', HttpStatus.BAD_REQUEST);
    if (addDays(from, MAX_RANGE_DAYS) < to) throw new DomainError('RANGE_TOO_LONG', `Choose a range of at most ${MAX_RANGE_DAYS} days`, HttpStatus.BAD_REQUEST);
    const start = startOfCairoDay(from);
    const end = endOfCairoDay(to);
    const cohort = and(eq(orders.brandId, brandId), between(orders.createdAt, start, end), inArray(orders.type, [...FORWARD]));

    const delivered = eq(orders.status, 'DELIVERED');
    const returned = inList(orders.status, RETURNED);
    const measures = {
      total: count(),
      delivered: sumIf(delivered),
      firstAttempt: sumIf(and(delivered, eq(orders.attempts, 0))!),
      returned: sumIf(returned),
      cancelled: sumIf(eq(orders.status, 'CANCELLED')),
      closed: sumIf(inList(orders.status, CLOSED)),
    };
    const day = cairoDaySql(orders.createdAt, start);
    const product = sql<string>`coalesce(nullif(trim(${orders.packageDescription}), ''), '-')`;

    const [[t], [money], byZone, byDay, byProduct, reasons, [refused], [rr], [remitted]] = await Promise.all([
      this.db
        .select({
          ...measures,
          deliveryMinutes: sql<number>`coalesce(sum(case when ${delivered} and ${orders.deliveredAt} is not null then timestampdiff(minute, ${orders.createdAt}, ${orders.deliveredAt}) else 0 end), 0)`,
          timed: sumIf(and(delivered, isNotNull(orders.deliveredAt))!),
        })
        .from(orders)
        .where(cohort),
      this.db
        .select({
          codExpected: sql<number>`coalesce(sum(case when ${orders.paymentMethod} = 'COD' then ${orders.codAmountCents} else 0 end), 0)`,
          codCollected: sql<number>`coalesce(sum(case when ${delivered} and ${orders.paymentMethod} = 'COD' then ${orders.codAmountCents} else 0 end), 0)`,
          codOrders: sumIf(and(delivered, eq(orders.paymentMethod, 'COD'))!),
        })
        .from(orders)
        .where(cohort),
      this.db
        .select({ zoneId: orders.zoneId, name: zones.nameEn, nameAr: zones.nameAr, ...measures })
        .from(orders)
        .innerJoin(zones, eq(zones.id, orders.zoneId))
        .where(cohort)
        .groupBy(orders.zoneId, zones.nameEn, zones.nameAr)
        .orderBy(desc(count()))
        .limit(12),
      this.db.select({ day, ...measures }).from(orders).where(cohort).groupBy(day).orderBy(day),
      this.db.select({ product, ...measures }).from(orders).where(cohort).groupBy(product).orderBy(desc(count())).limit(10),
      this.db
        .select({ reason: deliveryAttempts.failureReason, attempts: count(), ordersCount: sql<number>`count(distinct ${deliveryAttempts.orderId})` })
        .from(deliveryAttempts)
        .innerJoin(orders, eq(orders.id, deliveryAttempts.orderId))
        .where(and(cohort, eq(deliveryAttempts.success, false)))
        .groupBy(deliveryAttempts.failureReason)
        .orderBy(desc(count())),
      this.db
        .select({ ordersCount: sql<number>`count(distinct ${deliveryAttempts.orderId})` })
        .from(deliveryAttempts)
        .innerJoin(orders, eq(orders.id, deliveryAttempts.orderId))
        .where(and(cohort, eq(deliveryAttempts.success, false), eq(deliveryAttempts.failureReason, 'CUSTOMER_REFUSED'))),
      this.db
        .select({ requests: count(), approved: sumIf(inList(returnRequests.status as unknown as typeof orders.status, ['APPROVED', 'COMPLETED'])) })
        .from(returnRequests)
        .innerJoin(orders, eq(orders.id, returnRequests.orderId))
        .where(cohort),
      this.db
        .select({ cents: sql<number>`coalesce(sum(${orders.codAmountCents}), 0)`, ordersCount: count() })
        .from(orders)
        .innerJoin(settlements, eq(settlements.id, orders.settlementId))
        .where(and(cohort, delivered, eq(orders.paymentMethod, 'COD'), eq(settlements.status, 'PAID'))),
    ]);

    const total = n(t.total);
    const deliveredN = n(t.delivered);
    const closed = n(t.closed);
    const rate = (row: { total: unknown; delivered: unknown; firstAttempt: unknown; returned: unknown; cancelled: unknown; closed: unknown }) => ({
      total: n(row.total),
      delivered: n(row.delivered),
      returned: n(row.returned),
      cancelled: n(row.cancelled),
      closed: n(row.closed),
      // Success is measured on orders that reached an end state, so today's fresh orders do not drag it down.
      successRate: pctOf(n(row.delivered), n(row.closed) - n(row.cancelled)),
      firstAttemptRate: pctOf(n(row.firstAttempt), n(row.delivered)),
      returnRate: pctOf(n(row.returned), n(row.closed) - n(row.cancelled)),
    });
    const totals = {
      ...rate(t),
      firstAttempt: n(t.firstAttempt),
      inProgress: total - closed,
      avgDeliveryHours: n(t.timed) > 0 ? Math.round((n(t.deliveryMinutes) / n(t.timed) / 60) * 10) / 10 : null,
      refused: n(refused?.ordersCount),
      refusalRate: pctOf(n(refused?.ordersCount), closed - n(t.cancelled)),
      returnRequests: n(rr?.requests),
      returnRequestsApproved: n(rr?.approved),
      returnRequestRate: pctOf(n(rr?.requests), deliveredN),
    };
    const cod = {
      expectedCents: n(money.codExpected),
      collectedCents: n(money.codCollected),
      remittedCents: n(remitted?.cents),
      pendingCents: Math.max(0, n(money.codCollected) - n(remitted?.cents)),
      deliveredOrders: n(money.codOrders),
      remittedOrders: n(remitted?.ordersCount),
    };
    const zonesOut = byZone.map((z) => ({ zoneId: z.zoneId, name: z.name, nameAr: z.nameAr, ...rate(z) }));
    const productsOut = byProduct.map((r) => ({ product: r.product === '-' ? null : r.product, ...rate(r) }));
    const failureTotal = reasons.reduce((s, r) => s + n(r.attempts), 0);
    const failureReasons = reasons.map((r) => ({ reason: r.reason ?? 'OTHER', attempts: n(r.attempts), orders: n(r.ordersCount), share: pctOf(n(r.attempts), failureTotal) }));

    return {
      brand,
      from,
      to,
      totals,
      cod,
      byDay: byDay.map((d) => ({ day: d.day, ...rate(d) })),
      byZone: zonesOut,
      byProduct: productsOut,
      failureReasons,
      callouts: this.callouts(totals, cod, zonesOut, productsOut, failureReasons),
    };
  }

  /** Plain-language findings; the web app owns the wording (key + numbers). */
  private callouts(
    totals: { total: number; closed: number; cancelled: number; successRate: number; firstAttemptRate: number; returnRate: number; delivered: number; avgDeliveryHours: number | null; returnRequests: number },
    cod: { collectedCents: number; pendingCents: number },
    byZone: Array<{ name: string; nameAr: string | null; closed: number; cancelled: number; successRate: number }>,
    byProduct: Array<{ product: string | null; closed: number; cancelled: number; returned: number; returnRate: number }>,
    failures: Array<{ reason: string; share: number; attempts: number }>,
  ): InsightCallout[] {
    const out: InsightCallout[] = [];
    const finished = totals.closed - totals.cancelled;
    if (totals.total === 0) return [{ key: 'empty', tone: 'info', vars: {} }];
    if (finished < 5) return [{ key: 'tooEarly', tone: 'info', vars: { total: totals.total } }];
    out.push({ key: totals.successRate >= 85 ? 'successGood' : totals.successRate >= 70 ? 'successOk' : 'successLow', tone: totals.successRate >= 85 ? 'good' : totals.successRate >= 70 ? 'warn' : 'bad', vars: { rate: totals.successRate, delivered: totals.delivered, finished } });
    if (totals.delivered >= 5 && totals.firstAttemptRate < 75) out.push({ key: 'firstAttemptLow', tone: 'warn', vars: { rate: totals.firstAttemptRate } });
    const top = failures[0];
    if (top && top.attempts >= 3) out.push({ key: 'topFailure', tone: 'warn', vars: { reason: top.reason, share: top.share } });
    const zonesWithVolume = byZone.filter((z) => z.closed - z.cancelled >= 5);
    const weakest = [...zonesWithVolume].sort((a, b) => a.successRate - b.successRate)[0];
    if (weakest && zonesWithVolume.length > 1 && weakest.successRate + 10 <= totals.successRate) {
      out.push({ key: 'weakZone', tone: 'warn', vars: { zone: weakest.name, zoneAr: weakest.nameAr ?? weakest.name, rate: weakest.successRate, average: totals.successRate } });
    }
    const worstProduct = byProduct.filter((x) => x.product && x.closed - x.cancelled >= 5 && x.returned >= 2).sort((a, b) => b.returnRate - a.returnRate)[0];
    if (worstProduct && worstProduct.returnRate >= totals.returnRate + 10) out.push({ key: 'productReturns', tone: 'warn', vars: { product: worstProduct.product!, rate: worstProduct.returnRate } });
    if (totals.avgDeliveryHours != null) out.push({ key: totals.avgDeliveryHours <= 48 ? 'speedGood' : 'speedSlow', tone: totals.avgDeliveryHours <= 48 ? 'good' : 'warn', vars: { hours: totals.avgDeliveryHours } });
    if (cod.pendingCents > 0) out.push({ key: 'codPending', tone: 'info', vars: { cents: cod.pendingCents } });
    return out.slice(0, 6);
  }
}
