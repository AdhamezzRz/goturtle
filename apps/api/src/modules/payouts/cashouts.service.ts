import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, like, notInArray, or, sql, type SQL } from 'drizzle-orm';
import {
  availableBalance, cashoutFee, CASHOUT_OPEN_STATUSES, normalizeEgyptPhone, type CashoutMode, type CashoutStatus, type HeroPayoutMethodType,
} from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import {
  courierPayouts, couriers, heroCashoutBatches, heroCashouts, heroPayoutMethods, ledgerAccounts, ledgerEntries, ledgerTransactions, users,
  type HeroPayoutMethodDetails,
} from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { LedgerService } from '../../core/ledger/ledger.service';
import { SequenceService } from '../../core/sequence.service';
import { describeRef } from '../../core/ledger/accounts';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { cairoToday, likeEscape, withDeadlockRetry } from '../../db/helpers';
import { csvRow, egp, toNumber } from '../couriers/workforce.util';
import { SettingsService } from '../settings/settings.service';
import { payoutProvider } from './payout-provider';
import type { ExportCashoutsDto, ListCashoutsQuery, PayoutMethodDto, RequestCashoutDto } from './payouts.dto';

type CashoutRow = typeof heroCashouts.$inferSelect;
type MethodRow = typeof heroPayoutMethods.$inferSelect;

const CLOSED_BAD: CashoutStatus[] = ['FAILED', 'REJECTED', 'CANCELLED'];
const MAX_METHODS = 5;
const INSTAPAY = /^[A-Za-z0-9._-]{2,60}@[A-Za-z0-9._-]{2,40}$/;
const IBAN = /^EG\d{27}$/;

/** Validates and normalises the fields a payout method of this type needs. */
export function normalizeMethodDetails(dto: Pick<PayoutMethodDto, 'type' | 'walletPhone' | 'instapayAddress' | 'bankName' | 'accountName' | 'accountNumber' | 'iban'>): HeroPayoutMethodDetails {
  const bad = (field: string, message: string) => new DomainError('INVALID_PAYOUT_METHOD', message, HttpStatus.BAD_REQUEST, { field });
  if (dto.type === 'VODAFONE_CASH' || dto.type === 'WALLET') {
    const phone = normalizeEgyptPhone(dto.walletPhone ?? '');
    if (!phone) throw bad('walletPhone', 'Enter a valid Egyptian mobile wallet number');
    if (dto.type === 'VODAFONE_CASH' && !phone.startsWith('+2010')) throw bad('walletPhone', 'A Vodafone Cash wallet must be a 010 number');
    return { walletPhone: phone };
  }
  if (dto.type === 'INSTAPAY') {
    const raw = (dto.instapayAddress ?? '').trim();
    const phone = normalizeEgyptPhone(raw);
    if (!INSTAPAY.test(raw) && !phone) throw bad('instapayAddress', 'Enter an InstaPay address (name@bank) or the mobile number linked to InstaPay');
    return { instapayAddress: INSTAPAY.test(raw) ? raw.toLowerCase() : phone! };
  }
  const accountName = (dto.accountName ?? '').trim();
  const bankName = (dto.bankName ?? '').trim();
  const iban = (dto.iban ?? '').replace(/\s+/g, '').toUpperCase();
  const accountNumber = (dto.accountNumber ?? '').replace(/\s+/g, '');
  if (accountName.length < 3) throw bad('accountName', 'Enter the account holder name as it appears at the bank');
  if (bankName.length < 2) throw bad('bankName', 'Enter the bank name');
  if (iban && !IBAN.test(iban)) throw bad('iban', 'An Egyptian IBAN is EG followed by 27 digits');
  if (!iban && !/^\d{6,30}$/.test(accountNumber)) throw bad('accountNumber', 'Enter the IBAN or the account number');
  return { bankName, accountName, ...(iban ? { iban } : {}), ...(accountNumber ? { accountNumber } : {}) };
}

/** What Ops and the export file show as the destination. */
export const destinationOf = (d: HeroPayoutMethodDetails) => d.walletPhone ?? d.instapayAddress ?? d.iban ?? d.accountNumber ?? '';

/** Destination with the middle hidden, for lists the hero sees over someone's shoulder. */
export function maskDestination(value: string): string {
  if (value.length <= 6) return value;
  return `${value.slice(0, 4)}${'•'.repeat(Math.min(6, value.length - 6))}${value.slice(-2)}`;
}

/**
 * Faster hero payouts. A hero cashes out the part of the earnings balance that
 * is cleared (older than the hold period), not owed back as COD cash and not
 * already reserved by a payroll payout.
 *
 * Ledger (every step idempotent by reference):
 *   request  cashout:<id>:request  Dr 2200 Hero payable        / Cr 2210 Cash-outs in transit   (amount)
 *   paid     cashout:<id>:paid     Dr 2210 Cash-outs in transit / Cr 1010 Bank (net) + 4030 Finance fees (fee)
 *   released cashout:<id>:release  Dr 2210 Cash-outs in transit / Cr 2200 Hero payable           (amount — failed / rejected / cancelled)
 *
 * The balance check and the request posting run under the hero's row lock, so
 * concurrent requests can never take more than is available.
 */
@Injectable()
export class CashoutsService {
  private readonly log = new Logger('Cashouts');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly sequences: SequenceService,
    private readonly settings: SettingsService,
  ) {}

  // ------------------------------------------------------------------ balance

  /** The hero's balance breakdown. Pass a transaction (with the hero row locked) for decisions. */
  async balance(courierId: string, db: DbOrTx = this.db) {
    const cfg = await this.settings.get('money2');
    const [hero] = await db.select({ id: couriers.id, cashOnHandCents: couriers.cashOnHandCents }).from(couriers).where(eq(couriers.id, courierId)).limit(1);
    if (!hero) throw notFound('Hero', courierId);
    const payableCode = describeRef({ courierPayable: courierId }).code;
    const [account] = await db.select({ id: ledgerAccounts.id, balance: ledgerAccounts.balanceCents }).from(ledgerAccounts).where(eq(ledgerAccounts.code, payableCode)).limit(1);
    const holdSince = new Date(Date.now() - cfg.cashoutHoldHours * 3_600_000);
    const today = cairoToday();
    const [[held], [reserved], [open], [todays]] = await Promise.all([
      account && cfg.cashoutHoldHours > 0
        ? db
            .select({ s: sql<number>`coalesce(sum(${ledgerEntries.creditCents}), 0)`.mapWith(Number) })
            .from(ledgerEntries)
            .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
            .where(and(eq(ledgerEntries.accountId, account.id), eq(ledgerTransactions.kind, 'COURIER_EARNING'), gt(ledgerEntries.createdAt, holdSince)))
        : Promise.resolve([{ s: 0 }]),
      db
        .select({ s: sql<number>`coalesce(sum(${courierPayouts.netCents}), 0)`.mapWith(Number) })
        .from(courierPayouts)
        .where(and(eq(courierPayouts.courierId, courierId), inArray(courierPayouts.status, ['DRAFT', 'APPROVED']))),
      db
        .select({ s: sql<number>`coalesce(sum(${heroCashouts.amountCents}), 0)`.mapWith(Number), n: count() })
        .from(heroCashouts)
        .where(and(eq(heroCashouts.courierId, courierId), inArray(heroCashouts.status, [...CASHOUT_OPEN_STATUSES]))),
      db
        .select({ s: sql<number>`coalesce(sum(${heroCashouts.amountCents}), 0)`.mapWith(Number) })
        .from(heroCashouts)
        .where(and(eq(heroCashouts.courierId, courierId), eq(heroCashouts.requestedDay, today), notInArray(heroCashouts.status, CLOSED_BAD))),
    ]);
    const payableCents = account?.balance ?? 0;
    const heldCents = Math.min(Math.max(0, payableCents), toNumber(held?.s));
    const cashOwedCents = Math.max(0, hero.cashOnHandCents);
    const reservedCents = toNumber(reserved?.s);
    const available = availableBalance({ payableCents, heldCents, cashOwedCents, reservedCents });
    const requestedTodayCents = toNumber(todays?.s);
    const dailyLeftCents = cfg.cashoutDailyLimitCents > 0 ? Math.max(0, cfg.cashoutDailyLimitCents - requestedTodayCents) : null;
    const maxCashoutCents = dailyLeftCents === null ? available : Math.min(available, dailyLeftCents);
    return {
      payableCents,
      heldCents,
      cashOwedCents,
      reservedCents,
      availableCents: available,
      inTransitCents: toNumber(open?.s),
      openCashouts: Number(open?.n ?? 0),
      requestedTodayCents,
      dailyLimitCents: cfg.cashoutDailyLimitCents,
      dailyLeftCents,
      maxCashoutCents,
      rules: {
        enabled: cfg.cashoutEnabled,
        mode: cfg.cashoutMode,
        minCents: cfg.cashoutMinCents,
        feeFlatCents: cfg.cashoutFeeFlatCents,
        feeBp: cfg.cashoutFeeBp,
        holdHours: cfg.cashoutHoldHours,
      },
    };
  }

  /** Balance + fee preview for an amount (hero app). */
  async overview(courierId: string, previewAmountCents?: number) {
    const b = await this.balance(courierId);
    const amount = previewAmountCents && previewAmountCents > 0 ? previewAmountCents : null;
    const fee = amount ? cashoutFee(amount, { flatCents: b.rules.feeFlatCents, bp: b.rules.feeBp }) : 0;
    return {
      ...b,
      preview: amount ? { amountCents: amount, feeCents: fee, netCents: amount - fee } : null,
      methods: await this.listMethods(courierId),
    };
  }

  // ------------------------------------------------------------------ payout methods

  async listMethods(courierId: string) {
    const rows = await this.db
      .select()
      .from(heroPayoutMethods)
      .where(and(eq(heroPayoutMethods.courierId, courierId), eq(heroPayoutMethods.isActive, true)))
      .orderBy(desc(heroPayoutMethods.isDefault), asc(heroPayoutMethods.createdAt));
    return rows.map(presentMethod);
  }

  async addMethod(courierId: string, dto: PayoutMethodDto, principal: Principal, meta: RequestMetaInfo | null) {
    const details = normalizeMethodDetails(dto);
    const id = await this.db.transaction(async (tx) => {
      await this.ledger.lockCouriers(tx, [courierId]);
      const existing = await tx.select().from(heroPayoutMethods).where(and(eq(heroPayoutMethods.courierId, courierId), eq(heroPayoutMethods.isActive, true)));
      if (existing.length >= MAX_METHODS) throw new DomainError('TOO_MANY_PAYOUT_METHODS', `You can save up to ${MAX_METHODS} payout methods`, HttpStatus.CONFLICT);
      if (existing.some((m) => m.type === dto.type && destinationOf(m.details) === destinationOf(details))) {
        throw new DomainError('DUPLICATE_PAYOUT_METHOD', 'This payout method is already saved', HttpStatus.CONFLICT);
      }
      const makeDefault = dto.isDefault === true || existing.length === 0;
      if (makeDefault) await tx.update(heroPayoutMethods).set({ isDefault: false }).where(eq(heroPayoutMethods.courierId, courierId));
      const [row] = await tx
        .insert(heroPayoutMethods)
        .values({ courierId, type: dto.type, label: dto.label?.trim() || null, details, isDefault: makeDefault })
        .$returningId();
      await this.audit.record(principal, { action: 'hero.payout_method.add', entity: 'HeroPayoutMethod', entityId: row.id, after: { courierId, type: dto.type, destination: maskDestination(destinationOf(details)) } }, meta, tx);
      return row.id;
    });
    return (await this.listMethods(courierId)).find((m) => m.id === id)!;
  }

  async setDefaultMethod(courierId: string, methodId: string, principal: Principal, meta: RequestMetaInfo | null) {
    await this.db.transaction(async (tx) => {
      const m = await this.ownMethod(tx, courierId, methodId);
      await tx.update(heroPayoutMethods).set({ isDefault: false }).where(eq(heroPayoutMethods.courierId, courierId));
      await tx.update(heroPayoutMethods).set({ isDefault: true }).where(eq(heroPayoutMethods.id, m.id));
      await this.audit.record(principal, { action: 'hero.payout_method.default', entity: 'HeroPayoutMethod', entityId: m.id, after: { courierId } }, meta, tx);
    });
    return this.listMethods(courierId);
  }

  /** Soft-removes a method (history keeps its snapshot); another one becomes the default. */
  async removeMethod(courierId: string, methodId: string, principal: Principal, meta: RequestMetaInfo | null) {
    await this.db.transaction(async (tx) => {
      const m = await this.ownMethod(tx, courierId, methodId);
      await tx.update(heroPayoutMethods).set({ isActive: false, isDefault: false }).where(eq(heroPayoutMethods.id, m.id));
      if (m.isDefault) {
        const [next] = await tx
          .select({ id: heroPayoutMethods.id })
          .from(heroPayoutMethods)
          .where(and(eq(heroPayoutMethods.courierId, courierId), eq(heroPayoutMethods.isActive, true)))
          .orderBy(asc(heroPayoutMethods.createdAt))
          .limit(1);
        if (next) await tx.update(heroPayoutMethods).set({ isDefault: true }).where(eq(heroPayoutMethods.id, next.id));
      }
      await this.audit.record(principal, { action: 'hero.payout_method.remove', entity: 'HeroPayoutMethod', entityId: m.id, before: { courierId, type: m.type } }, meta, tx);
    });
    return this.listMethods(courierId);
  }

  private async ownMethod(tx: DbOrTx, courierId: string, methodId: string): Promise<MethodRow> {
    const [m] = await tx.select().from(heroPayoutMethods).where(eq(heroPayoutMethods.id, methodId)).limit(1);
    if (!m || m.courierId !== courierId || !m.isActive) throw notFound('Payout method', methodId);
    return m;
  }

  /** The method a hero asked for, or their default. */
  async resolveMethod(tx: DbOrTx, courierId: string, methodId?: string | null): Promise<MethodRow> {
    if (methodId) return this.ownMethod(tx, courierId, methodId);
    const [m] = await tx
      .select()
      .from(heroPayoutMethods)
      .where(and(eq(heroPayoutMethods.courierId, courierId), eq(heroPayoutMethods.isActive, true)))
      .orderBy(desc(heroPayoutMethods.isDefault), asc(heroPayoutMethods.createdAt))
      .limit(1);
    if (!m) throw new DomainError('NO_PAYOUT_METHOD', 'Add a payout method first (wallet, InstaPay or bank account)', HttpStatus.UNPROCESSABLE_ENTITY);
    return m;
  }

  // ------------------------------------------------------------------ request (hero)

  async request(courierId: string, dto: RequestCashoutDto, principal: Principal, meta: RequestMetaInfo | null) {
    const key = dto.idempotencyKey?.trim() || null;
    const findByKey = async () => {
      if (!key) return null;
      const [row] = await this.db.select().from(heroCashouts).where(and(eq(heroCashouts.courierId, courierId), eq(heroCashouts.idempotencyKey, key))).limit(1);
      return row ?? null;
    };
    const replay = await findByKey();
    if (replay) return { ...(await this.view(replay.id)), duplicate: true };

    let created: { id: string; instant: boolean };
    try {
      created = await withDeadlockRetry(() =>
        this.db.transaction(async (tx) => {
          await this.ledger.lockCouriers(tx, [courierId]);
          const cfg = await this.settings.get('money2');
          if (!cfg.cashoutEnabled) throw new DomainError('CASHOUT_DISABLED', 'Cash-outs are switched off at the moment', HttpStatus.CONFLICT);
          const [hero] = await tx.select({ status: couriers.status }).from(couriers).where(eq(couriers.id, courierId)).limit(1);
          if (hero.status !== 'ACTIVE') throw new DomainError('HERO_NOT_ACTIVE', 'Only active heroes can cash out', HttpStatus.CONFLICT);
          const method = await this.resolveMethod(tx, courierId, dto.methodId);
          const b = await this.balance(courierId, tx);
          const amount = dto.amountCents;
          if (amount < cfg.cashoutMinCents) {
            throw new DomainError('CASHOUT_BELOW_MINIMUM', `The minimum cash-out is ${egp(cfg.cashoutMinCents)} EGP`, HttpStatus.UNPROCESSABLE_ENTITY, { minCents: cfg.cashoutMinCents });
          }
          if (amount > b.availableCents) {
            throw new DomainError('INSUFFICIENT_BALANCE', `Only ${egp(b.availableCents)} EGP is available to cash out`, HttpStatus.UNPROCESSABLE_ENTITY, {
              availableCents: b.availableCents, heldCents: b.heldCents, cashOwedCents: b.cashOwedCents, reservedCents: b.reservedCents,
            });
          }
          if (b.dailyLeftCents !== null && amount > b.dailyLeftCents) {
            throw new DomainError('CASHOUT_DAILY_LIMIT', `Daily cash-out limit reached — ${egp(b.dailyLeftCents)} EGP left today`, HttpStatus.UNPROCESSABLE_ENTITY, {
              dailyLimitCents: b.dailyLimitCents, dailyLeftCents: b.dailyLeftCents,
            });
          }
          const fee = cashoutFee(amount, { flatCents: cfg.cashoutFeeFlatCents, bp: cfg.cashoutFeeBp });
          if (amount - fee <= 0) throw new DomainError('CASHOUT_BELOW_MINIMUM', 'The amount does not cover the cash-out fee', HttpStatus.UNPROCESSABLE_ENTITY);
          const mode: CashoutMode = cfg.cashoutMode;
          const code = await this.sequences.code('CO', 'hero_cashout', 6, tx);
          const [row] = await tx
            .insert(heroCashouts)
            .values({
              code, courierId, methodId: method.id, methodType: method.type, methodDetails: method.details, amountCents: amount, feeCents: fee, netCents: amount - fee,
              status: mode === 'INSTANT' ? 'APPROVED' : 'REQUESTED', mode, provider: cfg.cashoutProvider, idempotencyKey: key, requestedDay: cairoToday(),
              approvedAt: mode === 'INSTANT' ? new Date() : null,
            })
            .$returningId();
          await this.ledger.post(tx, {
            kind: 'COURIER_PAYOUT',
            reference: `cashout:${row.id}:request`,
            description: `Cash-out ${code} requested`,
            createdById: principalUserId(principal),
            metadata: { cashoutId: row.id, step: 'request', amountCents: amount, feeCents: fee },
            lines: [
              { account: { courierPayable: courierId }, debit: amount },
              { account: { company: 'CASHOUT_CLEARING' }, credit: amount },
            ],
          });
          // Belt and braces: the posting above must never push the payable below what is held back.
          const after = await this.ledger.balance({ courierPayable: courierId }, tx);
          if (after < 0) throw new DomainError('INSUFFICIENT_BALANCE', 'Balance changed, try again', HttpStatus.CONFLICT);
          await this.audit.record(principal, { action: 'cashout.request', entity: 'HeroCashout', entityId: row.id, after: { code, courierId, amountCents: amount, feeCents: fee, mode, methodType: method.type } }, meta, tx);
          return { id: row.id, instant: mode === 'INSTANT' };
        }),
      );
    } catch (err) {
      // Two identical requests raced on the idempotency key: the loser returns the winner's cash-out.
      const dup = String((err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? '') === 'ER_DUP_ENTRY' ? await findByKey() : null;
      if (dup) return { ...(await this.view(dup.id)), duplicate: true };
      throw err;
    }
    if (created.instant) await this.dispatch(created.id);
    return { ...(await this.view(created.id)), duplicate: false };
  }

  /** Hero changes their mind before Ops touched the request. */
  async cancelOwn(courierId: string, id: string, principal: Principal, meta: RequestMetaInfo | null) {
    const [row] = await this.db.select({ courierId: heroCashouts.courierId }).from(heroCashouts).where(eq(heroCashouts.id, id)).limit(1);
    if (!row || row.courierId !== courierId) throw notFound('Cash-out', id);
    await this.release(id, 'CANCELLED', ['REQUESTED'], 'Cancelled by the hero', principal, meta);
    return this.view(id, { courierId });
  }

  // ------------------------------------------------------------------ Ops queue

  async approve(id: string, principal: Principal, meta: RequestMetaInfo) {
    await this.db.transaction(async (tx) => {
      const c = await this.lock(tx, id, ['REQUESTED'], 'approved');
      await tx.update(heroCashouts).set({ status: 'APPROVED', approvedAt: new Date(), decidedById: principalUserId(principal) }).where(eq(heroCashouts.id, id));
      await this.audit.record(principal, { action: 'cashout.approve', entity: 'HeroCashout', entityId: id, before: { status: c.status }, after: { status: 'APPROVED' } }, meta, tx);
    });
    await this.dispatch(id);
    return this.view(id);
  }

  async reject(id: string, reason: string, principal: Principal, meta: RequestMetaInfo) {
    await this.release(id, 'REJECTED', ['REQUESTED'], reason, principal, meta);
    return this.view(id);
  }

  /** The transfer bounced (wrong number, closed account …): the amount goes back to the hero's balance. */
  async fail(id: string, reason: string, principal: Principal | null, meta: RequestMetaInfo | null) {
    await this.release(id, 'FAILED', ['APPROVED', 'EXPORTED'], reason, principal, meta);
    return this.view(id);
  }

  async pay(id: string, paymentReference: string | null, principal: Principal | null, meta: RequestMetaInfo | null, providerReference?: string | null) {
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const c = await this.lock(tx, id, ['APPROVED', 'EXPORTED'], 'paid (approve it first)');
        await this.ledger.post(tx, {
          kind: 'COURIER_PAYOUT',
          reference: `cashout:${c.id}:paid`,
          description: `Cash-out ${c.code} paid${paymentReference ? ` (ref ${paymentReference})` : ''}`,
          createdById: principalUserId(principal),
          metadata: { cashoutId: c.id, step: 'paid', netCents: c.netCents, feeCents: c.feeCents, methodType: c.methodType },
          lines: [
            { account: { company: 'CASHOUT_CLEARING' }, debit: c.amountCents },
            { account: { company: 'BANK' }, credit: c.netCents },
            { account: { company: 'REVENUE_FINANCE' }, credit: c.feeCents },
          ],
        });
        await tx
          .update(heroCashouts)
          .set({ status: 'PAID', paidAt: new Date(), paymentReference: paymentReference ?? c.paymentReference, providerReference: providerReference ?? c.providerReference, decidedById: principalUserId(principal) ?? c.decidedById })
          .where(eq(heroCashouts.id, id));
        await this.audit.record(principal, { action: 'cashout.pay', entity: 'HeroCashout', entityId: id, before: { status: c.status }, after: { status: 'PAID', netCents: c.netCents, paymentReference } }, meta, tx);
      }),
    );
    return this.view(id);
  }

  /** Creates the bank / wallet portal file for approved cash-outs and marks them EXPORTED. */
  async exportBatch(dto: ExportCashoutsDto, principal: Principal, meta: RequestMetaInfo) {
    const batchId = await this.db.transaction(async (tx) => {
      const conds: Array<SQL | undefined> = [
        eq(heroCashouts.status, 'APPROVED'),
        dto.ids?.length ? inArray(heroCashouts.id, dto.ids) : undefined,
        dto.methodType ? eq(heroCashouts.methodType, dto.methodType) : undefined,
      ];
      const rows = await tx.select().from(heroCashouts).where(and(...conds)).orderBy(asc(heroCashouts.createdAt)).limit(500).for('update');
      if (!rows.length) throw new DomainError('NOTHING_TO_EXPORT', 'There are no approved cash-outs to export', HttpStatus.UNPROCESSABLE_ENTITY);
      if (dto.ids?.length && rows.length !== new Set(dto.ids).size) {
        throw new DomainError('NOT_EXPORTABLE', 'Some of the selected cash-outs are not approved (or were already exported)', HttpStatus.CONFLICT);
      }
      const code = await this.sequences.code('COB', 'hero_cashout_batch', 5, tx);
      const [batch] = await tx
        .insert(heroCashoutBatches)
        .values({ code, methodType: dto.methodType ?? null, itemsCount: rows.length, totalNetCents: rows.reduce((s, r) => s + r.netCents, 0), exportedById: principalUserId(principal) })
        .$returningId();
      await tx.update(heroCashouts).set({ status: 'EXPORTED', batchId: batch.id }).where(inArray(heroCashouts.id, rows.map((r) => r.id)));
      await this.audit.record(principal, { action: 'cashout.export', entity: 'HeroCashoutBatch', entityId: batch.id, after: { code, items: rows.length, methodType: dto.methodType ?? null } }, meta, tx);
      return batch.id;
    });
    return this.batchFile(batchId);
  }

  async listBatches() {
    const rows = await this.db.select().from(heroCashoutBatches).orderBy(desc(heroCashoutBatches.createdAt)).limit(50);
    if (!rows.length) return [];
    const open = await this.db
      .select({ batchId: heroCashouts.batchId, n: count() })
      .from(heroCashouts)
      .where(and(inArray(heroCashouts.batchId, rows.map((r) => r.id)), eq(heroCashouts.status, 'EXPORTED')))
      .groupBy(heroCashouts.batchId);
    const openBy = new Map(open.map((o) => [o.batchId, Number(o.n)]));
    return rows.map((r) => ({ ...r, unpaidCount: openBy.get(r.id) ?? 0 }));
  }

  /** The export file (CSV, UTF-8 with BOM so Excel shows Arabic names). */
  async batchFile(batchId: string) {
    const [batch] = await this.db.select().from(heroCashoutBatches).where(eq(heroCashoutBatches.id, batchId)).limit(1);
    if (!batch) throw notFound('Cash-out batch', batchId);
    const rows = await this.db.select().from(heroCashouts).where(eq(heroCashouts.batchId, batchId)).orderBy(asc(heroCashouts.code));
    const heroes = await this.heroes(rows.map((r) => r.courierId));
    const header = ['Reference', 'Hero code', 'Hero name', 'Method', 'Destination', 'Account name', 'Bank', 'Amount EGP', 'Status'];
    const lines = rows.map((r) => {
      const h = heroes.get(r.courierId);
      return csvRow([r.code, h?.code ?? '', h?.name ?? '', r.methodType, destinationOf(r.methodDetails), r.methodDetails.accountName ?? h?.name ?? '', r.methodDetails.bankName ?? '', egp(r.netCents), r.status]);
    });
    return { batch, filename: `${batch.code}.csv`, csv: `﻿${[csvRow(header), ...lines].join('\r\n')}\r\n` };
  }

  /** Marks every still-exported cash-out of a batch paid with one transfer reference. */
  async payBatch(batchId: string, paymentReference: string | null, principal: Principal, meta: RequestMetaInfo) {
    const [batch] = await this.db.select().from(heroCashoutBatches).where(eq(heroCashoutBatches.id, batchId)).limit(1);
    if (!batch) throw notFound('Cash-out batch', batchId);
    const rows = await this.db.select({ id: heroCashouts.id }).from(heroCashouts).where(and(eq(heroCashouts.batchId, batchId), eq(heroCashouts.status, 'EXPORTED')));
    let paid = 0;
    for (const r of rows) {
      await this.pay(r.id, paymentReference ?? batch.code, principal, meta);
      paid++;
    }
    return { batchId, code: batch.code, paid };
  }

  // ------------------------------------------------------------------ internals

  private async lock(tx: DbOrTx, id: string, allowed: CashoutStatus[], verb: string): Promise<CashoutRow> {
    const [c] = await tx.select().from(heroCashouts).where(eq(heroCashouts.id, id)).for('update');
    if (!c) throw notFound('Cash-out', id);
    if (!allowed.includes(c.status)) throw new DomainError('INVALID_STATE', `A ${c.status} cash-out cannot be ${verb}`, HttpStatus.CONFLICT, { status: c.status });
    return c;
  }

  /** Returns the reserved amount to the hero's balance and closes the request. */
  private async release(id: string, to: 'FAILED' | 'REJECTED' | 'CANCELLED', allowed: CashoutStatus[], reason: string, principal: Principal | null, meta: RequestMetaInfo | null) {
    const [peek] = await this.db.select({ courierId: heroCashouts.courierId }).from(heroCashouts).where(eq(heroCashouts.id, id)).limit(1);
    if (!peek) throw notFound('Cash-out', id);
    await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        await this.ledger.lockCouriers(tx, [peek.courierId]);
        const c = await this.lock(tx, id, allowed, to.toLowerCase());
        await this.ledger.post(tx, {
          kind: 'COURIER_PAYOUT',
          reference: `cashout:${c.id}:release`,
          description: `Cash-out ${c.code} ${to.toLowerCase()} — amount returned to the hero`,
          createdById: principalUserId(principal),
          metadata: { cashoutId: c.id, step: 'release', outcome: to },
          lines: [
            { account: { company: 'CASHOUT_CLEARING' }, debit: c.amountCents },
            { account: { courierPayable: c.courierId }, credit: c.amountCents },
          ],
        });
        await tx
          .update(heroCashouts)
          .set({ status: to, failureReason: reason.slice(0, 500), closedAt: new Date(), decidedById: to === 'CANCELLED' ? c.decidedById : principalUserId(principal) ?? c.decidedById })
          .where(eq(heroCashouts.id, id));
        await this.audit.record(principal, { action: `cashout.${to.toLowerCase()}`, entity: 'HeroCashout', entityId: id, before: { status: c.status }, after: { status: to, reason } }, meta, tx);
      }),
    );
  }

  /** Hands an APPROVED cash-out to its provider adapter and applies the outcome. Never throws. */
  private async dispatch(id: string) {
    try {
      const [c] = await this.db.select().from(heroCashouts).where(eq(heroCashouts.id, id)).limit(1);
      if (!c || c.status !== 'APPROVED') return;
      const hero = (await this.heroes([c.courierId])).get(c.courierId);
      const result = await payoutProvider(c.provider).send({
        reference: c.code, amountCents: c.netCents, methodType: c.methodType, details: c.methodDetails, heroCode: hero?.code ?? '', heroName: hero?.name ?? '',
      });
      if (result.status === 'PAID') await this.pay(id, null, null, null, result.providerReference ?? null);
      else if (result.status === 'FAILED') await this.fail(id, result.error ?? 'The payout provider refused the transfer', null, null);
    } catch (err) {
      this.log.error(`Cash-out ${id} could not be sent: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async heroes(ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map<string, { id: string; code: string; name: string; phone: string }>();
    const rows = await this.db
      .select({ id: couriers.id, code: couriers.code, name: users.name, phone: users.phone })
      .from(couriers)
      .innerJoin(users, eq(users.id, couriers.userId))
      .where(inArray(couriers.id, unique));
    return new Map(rows.map((r) => [r.id, r]));
  }

  // ------------------------------------------------------------------ reading

  async list(q: ListCashoutsQuery, scope: { courierId?: string } = {}) {
    const term = q.q?.trim();
    let heroIds: string[] | null = null;
    if (term && !scope.courierId) {
      const found = await this.db
        .select({ id: couriers.id })
        .from(couriers)
        .innerJoin(users, eq(users.id, couriers.userId))
        .where(or(like(users.name, `%${likeEscape(term)}%`), like(couriers.code, `%${likeEscape(term)}%`), like(users.phone, `%${likeEscape(term)}%`)))
        .limit(200);
      heroIds = found.map((f) => f.id);
    }
    const base: Array<SQL | undefined> = [
      scope.courierId ? eq(heroCashouts.courierId, scope.courierId) : q.courierId ? eq(heroCashouts.courierId, q.courierId) : undefined,
      q.methodType ? eq(heroCashouts.methodType, q.methodType) : undefined,
      q.batchId ? eq(heroCashouts.batchId, q.batchId) : undefined,
      term && !scope.courierId ? or(like(heroCashouts.code, `%${likeEscape(term)}%`), heroIds?.length ? inArray(heroCashouts.courierId, heroIds) : undefined) : undefined,
    ];
    const where = and(...base, q.status ? eq(heroCashouts.status, q.status) : undefined);
    const [rows, [{ n }], byStatus] = await Promise.all([
      this.db.select().from(heroCashouts).where(where).orderBy(q.order === 'asc' ? asc(heroCashouts.createdAt) : desc(heroCashouts.createdAt), desc(heroCashouts.code)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(heroCashouts).where(where),
      this.db
        .select({ status: heroCashouts.status, n: count(), amount: sql<number>`coalesce(sum(${heroCashouts.amountCents}), 0)`.mapWith(Number), net: sql<number>`coalesce(sum(${heroCashouts.netCents}), 0)`.mapWith(Number) })
        .from(heroCashouts)
        .where(and(...base))
        .groupBy(heroCashouts.status),
    ]);
    const totals = Object.fromEntries(byStatus.map((s) => [s.status, { count: Number(s.n), amountCents: toNumber(s.amount), netCents: toNumber(s.net) }]));
    return { ...paginate(await this.present(rows, !!scope.courierId), Number(n), q), totals };
  }

  async view(id: string, scope: { courierId?: string } = {}) {
    const [c] = await this.db.select().from(heroCashouts).where(eq(heroCashouts.id, id)).limit(1);
    if (!c || (scope.courierId && c.courierId !== scope.courierId)) throw notFound('Cash-out', id);
    const [view] = await this.present([c], !!scope.courierId);
    return view;
  }

  private async present(rows: CashoutRow[], forHero: boolean) {
    const heroes = forHero ? new Map() : await this.heroes(rows.map((r) => r.courierId));
    const batchIds = [...new Set(rows.map((r) => r.batchId).filter((b): b is string => !!b))];
    const batches = batchIds.length ? await this.db.select({ id: heroCashoutBatches.id, code: heroCashoutBatches.code }).from(heroCashoutBatches).where(inArray(heroCashoutBatches.id, batchIds)) : [];
    const batchCode = new Map(batches.map((b) => [b.id, b.code]));
    return rows.map((r) => {
      const { methodDetails, idempotencyKey: _key, ...rest } = r;
      const destination = destinationOf(methodDetails);
      return {
        ...rest,
        destination,
        accountName: methodDetails.accountName ?? null,
        bankName: methodDetails.bankName ?? null,
        batchCode: r.batchId ? batchCode.get(r.batchId) ?? null : null,
        ...(forHero ? {} : { courier: heroes.get(r.courierId) ?? null }),
      };
    });
  }
}

function presentMethod(m: MethodRow) {
  return {
    id: m.id,
    type: m.type as HeroPayoutMethodType,
    label: m.label,
    destination: destinationOf(m.details),
    accountName: m.details.accountName ?? null,
    bankName: m.details.bankName ?? null,
    isDefault: m.isDefault,
    createdAt: m.createdAt,
  };
}
