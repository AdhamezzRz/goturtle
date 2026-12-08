import { HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, like, or, sql, type SQL } from 'drizzle-orm';
import { advanceLimit, advanceRepayment, type HeroAdvanceStatus } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { couriers, heroAdvanceRepayments, heroAdvances, ledgerAccounts, ledgerEntries, ledgerTransactions, orders, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { LedgerService } from '../../core/ledger/ledger.service';
import { SequenceService } from '../../core/sequence.service';
import { describeRef } from '../../core/ledger/accounts';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { newId } from '../../db/columns';
import { likeEscape, withDeadlockRetry } from '../../db/helpers';
import { egp, toNumber } from '../couriers/workforce.util';
import { OrderWorkflowService } from '../orders/order-workflow.service';
import { SettingsService } from '../settings/settings.service';
import { CashoutsService, destinationOf } from './cashouts.service';
import type { ApproveHeroAdvanceDto, ListHeroAdvancesQuery, RepayHeroAdvanceDto, RequestHeroAdvanceDto } from './payouts.dto';

type AdvanceRow = typeof heroAdvances.$inferSelect;
const OPEN: HeroAdvanceStatus[] = ['REQUESTED', 'ACTIVE'];

/**
 * Salary advances for heroes. One open advance at a time, up to a limit derived
 * from recent earnings; Ops approves and pays it; a percentage of every future
 * delivery earning repays it automatically until it is cleared.
 *
 * Ledger:
 *   paid   heroadvance:<id>:paid            Dr 1310 Hero advance receivable / Cr 1010 Bank (1000 Treasury when paid in cash)
 *   repay  heroadvance:<id>:repay:order:<o> Dr 2200 Hero payable            / Cr 1310 Hero advance receivable
 *   manual heroadvance:<id>:repay:manual:…  Dr 2200 Hero payable | 1000 Treasury / Cr 1310
 *
 * (v1.1 only had the one-off ADVANCE adjustment — Dr hero payable / Cr bank —
 * which can push a hero's balance negative and has no request, limit or
 * statement. That adjustment type is left untouched.)
 */
@Injectable()
export class HeroAdvancesService implements OnModuleInit {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly sequences: SequenceService,
    private readonly settings: SettingsService,
    private readonly workflow: OrderWorkflowService,
    private readonly cashouts: CashoutsService,
  ) {}

  onModuleInit() {
    // Runs inside the delivery transaction, after the hero's delivery earning was posted.
    this.workflow.registerEffect('money2.heroAdvanceRepayment', async ({ tx, to, updated }) => {
      if (to !== 'DELIVERED' || !updated.courierId) return;
      await this.repayFromDelivery(tx, updated.courierId, updated.id, updated.trackingNumber);
    });
  }

  // ------------------------------------------------------------------ eligibility

  async eligibility(courierId: string, db: DbOrTx = this.db) {
    const cfg = await this.settings.get('money2');
    const [hero] = await db.select({ id: couriers.id, status: couriers.status, joinedAt: couriers.joinedAt }).from(couriers).where(eq(couriers.id, courierId)).limit(1);
    if (!hero) throw notFound('Hero', courierId);
    const payableCode = describeRef({ courierPayable: courierId }).code;
    const [account] = await db.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(eq(ledgerAccounts.code, payableCode)).limit(1);
    const since = new Date(Date.now() - cfg.advanceLookbackDays * 86_400_000);
    const [[earned], [delivered], [open]] = await Promise.all([
      account
        ? db
            .select({ s: sql<number>`coalesce(sum(${ledgerEntries.creditCents}), 0)`.mapWith(Number) })
            .from(ledgerEntries)
            .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
            .where(and(eq(ledgerEntries.accountId, account.id), eq(ledgerTransactions.kind, 'COURIER_EARNING'), gte(ledgerEntries.createdAt, since)))
        : Promise.resolve([{ s: 0 }]),
      db.select({ n: count() }).from(orders).where(and(eq(orders.courierId, courierId), eq(orders.status, 'DELIVERED'))),
      db.select().from(heroAdvances).where(and(eq(heroAdvances.courierId, courierId), inArray(heroAdvances.status, OPEN))).limit(1),
    ]);
    const recentEarningsCents = toNumber(earned?.s);
    const deliveries = Number(delivered?.n ?? 0);
    const tenureDays = Math.floor((Date.now() - hero.joinedAt.getTime()) / 86_400_000);
    const limitCents = advanceLimit(recentEarningsCents, { multiplierPct: cfg.advanceMultiplierPct, maxCents: cfg.advanceMaxCents });
    const reasons: string[] = [];
    if (!cfg.advanceEnabled) reasons.push('ADVANCES_DISABLED');
    if (hero.status !== 'ACTIVE') reasons.push('HERO_NOT_ACTIVE');
    if (tenureDays < cfg.advanceMinTenureDays) reasons.push('TENURE_TOO_SHORT');
    if (deliveries < cfg.advanceMinDeliveries) reasons.push('NOT_ENOUGH_DELIVERIES');
    if (open) reasons.push('ADVANCE_ALREADY_OPEN');
    if (limitCents < cfg.advanceMinCents) reasons.push('LIMIT_TOO_LOW');
    return {
      eligible: reasons.length === 0,
      reasons,
      limitCents: reasons.length === 0 ? limitCents : 0,
      computedLimitCents: limitCents,
      minCents: cfg.advanceMinCents,
      recentEarningsCents,
      lookbackDays: cfg.advanceLookbackDays,
      multiplierPct: cfg.advanceMultiplierPct,
      maxCents: cfg.advanceMaxCents,
      repaymentPct: cfg.advanceRepaymentPct,
      tenureDays,
      minTenureDays: cfg.advanceMinTenureDays,
      deliveries,
      minDeliveries: cfg.advanceMinDeliveries,
      openAdvanceId: open?.id ?? null,
    };
  }

  /** Everything the hero app's advance screen needs. */
  async overview(courierId: string) {
    const [eligibility, rows] = await Promise.all([
      this.eligibility(courierId),
      this.db.select().from(heroAdvances).where(eq(heroAdvances.courierId, courierId)).orderBy(desc(heroAdvances.createdAt)).limit(20),
    ]);
    const open = rows.find((r) => OPEN.includes(r.status)) ?? null;
    return {
      eligibility,
      open: open ? await this.detail(open.id, { courierId }) : null,
      history: (await this.present(rows, true)).filter((r) => r.id !== open?.id),
    };
  }

  // ------------------------------------------------------------------ hero actions

  async request(courierId: string, dto: RequestHeroAdvanceDto, principal: Principal, meta: RequestMetaInfo | null) {
    const id = await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        await this.ledger.lockCouriers(tx, [courierId]);
        const e = await this.eligibility(courierId, tx);
        if (!e.eligible) {
          const code = e.reasons[0];
          const message: Record<string, string> = {
            ADVANCES_DISABLED: 'Advances are switched off at the moment',
            HERO_NOT_ACTIVE: 'Only active heroes can request an advance',
            TENURE_TOO_SHORT: `Advances open after ${e.minTenureDays} days with GoTurtle`,
            NOT_ENOUGH_DELIVERIES: `Advances open after ${e.minDeliveries} delivered parcels`,
            ADVANCE_ALREADY_OPEN: 'You already have an open advance — it must be repaid first',
            LIMIT_TOO_LOW: 'Your recent earnings are too low for an advance right now',
          };
          throw new DomainError(code, message[code] ?? 'Not eligible for an advance', HttpStatus.UNPROCESSABLE_ENTITY, { reasons: e.reasons });
        }
        if (dto.amountCents < e.minCents) throw new DomainError('ADVANCE_BELOW_MINIMUM', `The minimum advance is ${egp(e.minCents)} EGP`, HttpStatus.UNPROCESSABLE_ENTITY, { minCents: e.minCents });
        if (dto.amountCents > e.limitCents) throw new DomainError('ADVANCE_OVER_LIMIT', `Your advance limit is ${egp(e.limitCents)} EGP`, HttpStatus.UNPROCESSABLE_ENTITY, { limitCents: e.limitCents });
        const method = await this.cashouts.resolveMethod(tx, courierId, dto.methodId);
        const code = await this.sequences.code('HA', 'hero_advance', 6, tx);
        const [row] = await tx
          .insert(heroAdvances)
          .values({
            code, courierId, status: 'REQUESTED', amountCents: dto.amountCents, repaymentPct: e.repaymentPct, limitCents: e.limitCents,
            reason: dto.reason?.trim() || null, methodId: method.id, methodType: method.type, methodDetails: method.details,
          })
          .$returningId();
        await this.audit.record(principal, { action: 'hero_advance.request', entity: 'HeroAdvance', entityId: row.id, after: { code, courierId, amountCents: dto.amountCents, limitCents: e.limitCents } }, meta, tx);
        return row.id;
      }),
    );
    return this.detail(id, { courierId });
  }

  async cancelOwn(courierId: string, id: string, principal: Principal, meta: RequestMetaInfo | null) {
    await this.db.transaction(async (tx) => {
      const a = await this.lock(tx, id, ['REQUESTED'], 'cancelled');
      if (a.courierId !== courierId) throw notFound('Advance', id);
      await tx.update(heroAdvances).set({ status: 'CANCELLED', decidedAt: new Date() }).where(eq(heroAdvances.id, id));
      await this.audit.record(principal, { action: 'hero_advance.cancel', entity: 'HeroAdvance', entityId: id, before: { status: a.status }, after: { status: 'CANCELLED' } }, meta, tx);
    });
    return this.detail(id, { courierId });
  }

  // ------------------------------------------------------------------ Ops

  /** Approves and pays the advance in one step (bank / wallet transfer, or cash from the hub treasury). */
  async approve(id: string, dto: ApproveHeroAdvanceDto, principal: Principal, meta: RequestMetaInfo) {
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const a = await this.lock(tx, id, ['REQUESTED'], 'approved');
        await this.ledger.post(tx, {
          kind: 'COURIER_ADJUSTMENT',
          reference: `heroadvance:${a.id}:paid`,
          description: `Hero advance ${a.code} paid${dto.cash ? ' in cash' : ''}${dto.paymentReference ? ` (ref ${dto.paymentReference})` : ''}`,
          createdById: principalUserId(principal),
          metadata: { heroAdvanceId: a.id, step: 'paid', amountCents: a.amountCents },
          lines: [
            { account: { courierAdvance: a.courierId }, debit: a.amountCents },
            { account: { company: dto.cash ? 'TREASURY' : 'BANK' }, credit: a.amountCents },
          ],
        });
        const now = new Date();
        await tx
          .update(heroAdvances)
          .set({
            status: 'ACTIVE', decidedById: principalUserId(principal), decidedAt: now, paidAt: now, paymentReference: dto.paymentReference?.trim() || null,
            decisionNote: dto.note?.trim() || null, ...(dto.cash ? { methodType: 'CASH' as const, methodDetails: null, methodId: null } : {}),
          })
          .where(eq(heroAdvances.id, id));
        await this.audit.record(principal, { action: 'hero_advance.approve', entity: 'HeroAdvance', entityId: id, before: { status: a.status }, after: { status: 'ACTIVE', amountCents: a.amountCents, cash: !!dto.cash } }, meta, tx);
      }),
    );
    return this.detail(id);
  }

  async reject(id: string, note: string, principal: Principal, meta: RequestMetaInfo) {
    await this.db.transaction(async (tx) => {
      const a = await this.lock(tx, id, ['REQUESTED'], 'rejected');
      await tx.update(heroAdvances).set({ status: 'REJECTED', decidedById: principalUserId(principal), decidedAt: new Date(), decisionNote: note.slice(0, 500) }).where(eq(heroAdvances.id, id));
      await this.audit.record(principal, { action: 'hero_advance.reject', entity: 'HeroAdvance', entityId: id, before: { status: a.status }, after: { status: 'REJECTED', note } }, meta, tx);
    });
    return this.detail(id);
  }

  /** Ops records a repayment outside the automatic deduction: from the hero's balance, or cash at the hub. */
  async repayManually(id: string, dto: RepayHeroAdvanceDto, principal: Principal, meta: RequestMetaInfo) {
    const [peek] = await this.db.select({ courierId: heroAdvances.courierId }).from(heroAdvances).where(eq(heroAdvances.id, id)).limit(1);
    if (!peek) throw notFound('Advance', id);
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        await this.ledger.lockCouriers(tx, [peek.courierId]);
        const a = await this.lock(tx, id, ['ACTIVE'], 'repaid');
        const outstanding = a.amountCents - a.repaidCents;
        if (dto.amountCents > outstanding) throw new DomainError('REPAYMENT_TOO_HIGH', `Only ${egp(outstanding)} EGP is still outstanding`, HttpStatus.UNPROCESSABLE_ENTITY, { outstandingCents: outstanding });
        if (dto.source === 'BALANCE') {
          const b = await this.cashouts.balance(a.courierId, tx);
          if (dto.amountCents > b.availableCents) {
            throw new DomainError('INSUFFICIENT_BALANCE', `The hero only has ${egp(b.availableCents)} EGP available`, HttpStatus.UNPROCESSABLE_ENTITY, { availableCents: b.availableCents });
          }
        }
        await this.applyRepayment(tx, a, dto.amountCents, {
          source: dto.source, reference: `heroadvance:${a.id}:repay:manual:${newId()}`, note: dto.note?.trim() || null, createdById: principalUserId(principal),
          description: `Hero advance ${a.code} repayment (${dto.source === 'CASH' ? 'cash at the hub' : 'from the earnings balance'})`,
        });
        await this.audit.record(principal, { action: 'hero_advance.repay', entity: 'HeroAdvance', entityId: id, after: { amountCents: dto.amountCents, source: dto.source } }, meta, tx);
      }),
    );
    return this.detail(id);
  }

  // ------------------------------------------------------------------ automatic repayment

  /** Deducts the agreed share of a delivery earning towards the hero's active advance. Idempotent per order. */
  async repayFromDelivery(tx: DbOrTx, courierId: string, orderId: string, trackingNumber: string) {
    const [a] = await tx.select().from(heroAdvances).where(and(eq(heroAdvances.courierId, courierId), eq(heroAdvances.status, 'ACTIVE'))).limit(1).for('update');
    if (!a) return 0;
    const payableCode = describeRef({ courierPayable: courierId }).code;
    const [earning] = await tx
      .select({ s: sql<number>`coalesce(sum(${ledgerEntries.creditCents}), 0)`.mapWith(Number) })
      .from(ledgerEntries)
      .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
      .where(and(eq(ledgerTransactions.reference, `order:${orderId}:earning:delivery`), eq(ledgerAccounts.code, payableCode)));
    const amount = advanceRepayment(toNumber(earning?.s), a.amountCents - a.repaidCents, a.repaymentPct);
    if (amount <= 0) return 0;
    const reference = `heroadvance:${a.id}:repay:order:${orderId}`;
    const [done] = await tx.select({ id: heroAdvanceRepayments.id }).from(heroAdvanceRepayments).where(eq(heroAdvanceRepayments.reference, reference)).limit(1);
    if (done) return 0;
    await this.applyRepayment(tx, a, amount, { source: 'EARNING', reference, orderId, note: null, createdById: null, description: `Hero advance ${a.code}: ${a.repaymentPct}% of the earning on ${trackingNumber}` });
    return amount;
  }

  private async applyRepayment(
    tx: DbOrTx,
    a: AdvanceRow,
    amountCents: number,
    r: { source: 'EARNING' | 'BALANCE' | 'CASH'; reference: string; description: string; orderId?: string; note: string | null; createdById: string | null },
  ) {
    await this.ledger.post(tx, {
      kind: 'ADVANCE_RECOVERY',
      reference: r.reference,
      description: r.description,
      orderId: r.orderId ?? null,
      createdById: r.createdById,
      metadata: { heroAdvanceId: a.id, source: r.source },
      lines: [
        { account: r.source === 'CASH' ? { company: 'TREASURY' } : { courierPayable: a.courierId }, debit: amountCents },
        { account: { courierAdvance: a.courierId }, credit: amountCents },
      ],
    });
    await tx.insert(heroAdvanceRepayments).values({ advanceId: a.id, courierId: a.courierId, amountCents, source: r.source, orderId: r.orderId ?? null, reference: r.reference, note: r.note, createdById: r.createdById });
    const repaid = a.repaidCents + amountCents;
    const cleared = repaid >= a.amountCents;
    await tx
      .update(heroAdvances)
      .set({ repaidCents: repaid, ...(cleared ? { status: 'REPAID' as const, repaidAt: new Date() } : {}) })
      .where(eq(heroAdvances.id, a.id));
  }

  private async lock(tx: DbOrTx, id: string, allowed: HeroAdvanceStatus[], verb: string): Promise<AdvanceRow> {
    const [a] = await tx.select().from(heroAdvances).where(eq(heroAdvances.id, id)).for('update');
    if (!a) throw notFound('Advance', id);
    if (!allowed.includes(a.status)) throw new DomainError('INVALID_STATE', `A ${a.status} advance cannot be ${verb}`, HttpStatus.CONFLICT, { status: a.status });
    return a;
  }

  // ------------------------------------------------------------------ reading

  async list(q: ListHeroAdvancesQuery) {
    const term = q.q?.trim();
    let heroIds: string[] = [];
    if (term) {
      const found = await this.db
        .select({ id: couriers.id })
        .from(couriers)
        .innerJoin(users, eq(users.id, couriers.userId))
        .where(or(like(users.name, `%${likeEscape(term)}%`), like(couriers.code, `%${likeEscape(term)}%`)))
        .limit(200);
      heroIds = found.map((f) => f.id);
    }
    const base: Array<SQL | undefined> = [
      q.courierId ? eq(heroAdvances.courierId, q.courierId) : undefined,
      term ? or(like(heroAdvances.code, `%${likeEscape(term)}%`), heroIds.length ? inArray(heroAdvances.courierId, heroIds) : undefined) : undefined,
    ];
    const where = and(...base, q.status ? eq(heroAdvances.status, q.status) : undefined);
    const [rows, [{ n }], byStatus] = await Promise.all([
      this.db.select().from(heroAdvances).where(where).orderBy(desc(heroAdvances.createdAt), desc(heroAdvances.code)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(heroAdvances).where(where),
      this.db
        .select({
          status: heroAdvances.status, n: count(),
          amount: sql<number>`coalesce(sum(${heroAdvances.amountCents}), 0)`.mapWith(Number),
          repaid: sql<number>`coalesce(sum(${heroAdvances.repaidCents}), 0)`.mapWith(Number),
        })
        .from(heroAdvances)
        .where(and(...base))
        .groupBy(heroAdvances.status),
    ]);
    const totals = Object.fromEntries(byStatus.map((s) => [s.status, { count: Number(s.n), amountCents: toNumber(s.amount), outstandingCents: toNumber(s.amount) - toNumber(s.repaid) }]));
    return { ...paginate(await this.present(rows, false), Number(n), q), totals };
  }

  /** One advance with its repayment statement. */
  async detail(id: string, scope: { courierId?: string } = {}) {
    const [a] = await this.db.select().from(heroAdvances).where(eq(heroAdvances.id, id)).limit(1);
    if (!a || (scope.courierId && a.courierId !== scope.courierId)) throw notFound('Advance', id);
    const [view] = await this.present([a], !!scope.courierId);
    const repayments = await this.db
      .select({
        id: heroAdvanceRepayments.id, amountCents: heroAdvanceRepayments.amountCents, source: heroAdvanceRepayments.source, orderId: heroAdvanceRepayments.orderId,
        note: heroAdvanceRepayments.note, createdAt: heroAdvanceRepayments.createdAt, trackingNumber: orders.trackingNumber,
      })
      .from(heroAdvanceRepayments)
      .leftJoin(orders, eq(orders.id, heroAdvanceRepayments.orderId))
      .where(eq(heroAdvanceRepayments.advanceId, id))
      .orderBy(asc(heroAdvanceRepayments.createdAt), asc(heroAdvanceRepayments.id));
    let running = a.amountCents;
    const statement = repayments.map((r) => {
      running -= r.amountCents;
      return { ...r, balanceAfterCents: running };
    });
    return { ...view, statement, ...(scope.courierId ? {} : { eligibility: a.status === 'REQUESTED' ? await this.eligibility(a.courierId) : null }) };
  }

  private async present(rows: AdvanceRow[], forHero: boolean) {
    const ids = [...new Set(rows.map((r) => r.courierId))];
    const heroes = !forHero && ids.length
      ? await this.db.select({ id: couriers.id, code: couriers.code, name: users.name, phone: users.phone }).from(couriers).innerJoin(users, eq(users.id, couriers.userId)).where(inArray(couriers.id, ids))
      : [];
    const map = new Map(heroes.map((h) => [h.id, h]));
    return rows.map((r) => {
      const { methodDetails, ...rest } = r;
      return {
        ...rest,
        outstandingCents: r.status === 'ACTIVE' ? r.amountCents - r.repaidCents : 0,
        destination: methodDetails ? destinationOf(methodDetails) : null,
        ...(forHero ? {} : { courier: map.get(r.courierId) ?? null }),
      };
    });
  }
}
