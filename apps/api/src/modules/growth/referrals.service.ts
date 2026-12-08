import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { and, asc, count, desc, eq, gt, inArray, like, or, sql, type SQL } from 'drizzle-orm';
import { formatEgp } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { brands, courierAdjustments, couriers, orders, referralCodes, referrals, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { JobsService } from '../../core/jobs.service';
import { LedgerService } from '../../core/ledger/ledger.service';
import { PostingsService } from '../../core/ledger/postings.service';
import { DomainError } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { likeEscape, loadByIds, withDeadlockRetry } from '../../db/helpers';
import { config } from '../../config';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { ReferralPartyType } from './growth.constants';
import type { ListReferralsQuery } from './growth.dto';

type ReferralRow = typeof referrals.$inferSelect;

/** Code alphabet without look-alikes (0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BATCH = 100;

export const referralReference = (id: string) => `referral:${id}:bonus`;
/** courier_adjustments.id of a hero's bonus — derived from the referral so it can never be created twice. */
export const referralAdjustmentId = (id: string) => `rf${id}`;

/**
 * Referrals: every brand and hero has one code. An application that carries a
 * code creates a PENDING referral; it becomes JOINED when the brand / hero is
 * created and PAID when the newcomer meets the qualifying condition (settings
 * group `growth`): the bonus is posted to the ledger exactly once.
 *
 *   referrer is a hero  → BONUS adjustment  (Dr 5000 Hero pay / Cr 2200 Hero payable), paid with payroll
 *   referrer is a brand → wallet credit     (Dr 5100 Operations / Cr 2100 Brand wallet), paid with the next settlement
 */
@Injectable()
export class ReferralsService implements OnModuleInit {
  private readonly log = new Logger('Referrals');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    private readonly ledger: LedgerService,
    private readonly postings: PostingsService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.jobs.register({ name: 'growth.referrals', everySeconds: 600, timeoutSeconds: 90, run: () => this.evaluate().then((r) => `checked ${r.checked}, paid ${r.paid}`) });
  }

  // ------------------------------------------------------------------ codes

  /** The owner's code, created on first use. */
  async codeFor(ownerType: ReferralPartyType, ownerId: string): Promise<string> {
    const find = async () =>
      (await this.db.select({ code: referralCodes.code }).from(referralCodes).where(and(eq(referralCodes.ownerType, ownerType), eq(referralCodes.ownerId, ownerId))).limit(1))[0]?.code;
    const existing = await find();
    if (existing) return existing;
    for (let attempt = 0; attempt < 6; attempt++) {
      let code = 'GT';
      for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
      try {
        await this.db.insert(referralCodes).values({ code, ownerType, ownerId });
        return code;
      } catch {
        // Either the code collided or a parallel request created the owner's code.
        const raced = await find();
        if (raced) return raced;
      }
    }
    throw new DomainError('REFERRAL_CODE_FAILED', 'Could not create a referral code, try again', HttpStatus.CONFLICT);
  }

  /** Who owns a code (null when unknown or the owner is not active any more). */
  async resolve(code: string | null | undefined, db: DbOrTx = this.db) {
    const clean = code?.trim().toUpperCase();
    if (!clean) return null;
    const [row] = await db.select().from(referralCodes).where(eq(referralCodes.code, clean)).limit(1);
    if (!row) return null;
    if (row.ownerType === 'BRAND') {
      const [b] = await db.select({ name: brands.name, status: brands.status }).from(brands).where(eq(brands.id, row.ownerId)).limit(1);
      return b && b.status === 'ACTIVE' ? { code: clean, ownerType: row.ownerType, ownerId: row.ownerId, name: b.name } : null;
    }
    const [c] = await db
      .select({ name: users.name, status: couriers.status })
      .from(couriers)
      .innerJoin(users, eq(users.id, couriers.userId))
      .where(eq(couriers.id, row.ownerId))
      .limit(1);
    return c && c.status === 'ACTIVE' ? { code: clean, ownerType: row.ownerType, ownerId: row.ownerId, name: c.name } : null;
  }

  /** Public: lets the signup forms show "Invited by …" (first name only for heroes). */
  async publicLookup(code: string) {
    const { referralsEnabled } = await this.settings.get('growth');
    const owner = referralsEnabled ? await this.resolve(code) : null;
    if (!owner) return { valid: false as const };
    return { valid: true as const, code: owner.code, inviterType: owner.ownerType, inviterName: owner.ownerType === 'COURIER' ? owner.name.split(/\s+/)[0] : owner.name };
  }

  /** Validates a code typed into an application form; returns the cleaned code or null when none was given. */
  async acceptCode(code: string | undefined): Promise<string | null> {
    if (!code?.trim()) return null;
    const { referralsEnabled } = await this.settings.get('growth');
    if (!referralsEnabled) return null;
    const owner = await this.resolve(code);
    if (!owner) throw new DomainError('INVALID_REFERRAL_CODE', 'This invite code is not valid', HttpStatus.BAD_REQUEST);
    return owner.code;
  }

  // ------------------------------------------------------------------ lifecycle (called by the application services)

  async createPending(tx: DbOrTx, input: { code: string; refereeType: ReferralPartyType; refereeName: string; brandApplicationId?: string; heroApplicationId?: string }) {
    const owner = await this.resolve(input.code, tx);
    if (!owner) return;
    await tx.insert(referrals).values({
      code: owner.code, referrerType: owner.ownerType, referrerId: owner.ownerId, refereeType: input.refereeType, refereeName: input.refereeName.trim().slice(0, 150),
      brandApplicationId: input.brandApplicationId ?? null, heroApplicationId: input.heroApplicationId ?? null, status: 'PENDING',
    });
  }

  /** The applicant became a real brand / hero. */
  async markJoined(tx: DbOrTx, by: { brandApplicationId: string; brandId: string } | { heroApplicationId: string; courierId: string }) {
    const { heroReferralDeliveries, brandReferralOrders } = await this.settings.get('growth');
    if ('brandId' in by) {
      await tx
        .update(referrals)
        .set({ status: 'JOINED', refereeBrandId: by.brandId, joinedAt: new Date(), targetCount: brandReferralOrders })
        .where(and(eq(referrals.brandApplicationId, by.brandApplicationId), eq(referrals.status, 'PENDING')));
    } else {
      await tx
        .update(referrals)
        .set({ status: 'JOINED', refereeCourierId: by.courierId, joinedAt: new Date(), targetCount: heroReferralDeliveries })
        .where(and(eq(referrals.heroApplicationId, by.heroApplicationId), eq(referrals.status, 'PENDING')));
    }
  }

  async voidFor(tx: DbOrTx, by: { brandApplicationId: string } | { heroApplicationId: string }, reason: string) {
    const where = 'brandApplicationId' in by ? eq(referrals.brandApplicationId, by.brandApplicationId) : eq(referrals.heroApplicationId, by.heroApplicationId);
    await tx.update(referrals).set({ status: 'VOID', voidReason: reason.slice(0, 300) }).where(and(where, eq(referrals.status, 'PENDING')));
  }

  // ------------------------------------------------------------------ qualification & payout

  /** Counts each joined newcomer's delivered orders and pays the referrers that qualified. */
  async evaluate(): Promise<{ checked: number; paid: number }> {
    const growth = await this.settings.get('growth');
    if (!growth.referralsEnabled) return { checked: 0, paid: 0 };
    let checked = 0;
    let paid = 0;
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const rows = await this.db.select().from(referrals).where(and(eq(referrals.status, 'JOINED'), gt(referrals.id, cursor))).orderBy(asc(referrals.id)).limit(BATCH);
      if (!rows.length) break;
      cursor = rows[rows.length - 1].id;
      const progress = await this.progressOf(rows);
      for (const r of rows) {
        checked++;
        const done = progress.get(r.id) ?? 0;
        const target = r.refereeType === 'COURIER' ? growth.heroReferralDeliveries : growth.brandReferralOrders;
        if (done !== r.progressCount || target !== r.targetCount) {
          await this.db.update(referrals).set({ progressCount: done, targetCount: target }).where(and(eq(referrals.id, r.id), eq(referrals.status, 'JOINED')));
        }
        if (done < target) continue;
        try {
          if (await this.pay(r.id)) paid++;
        } catch (err) {
          this.log.error(`referral ${r.id} payout failed: ${(err as Error).message}`);
        }
      }
      if (rows.length < BATCH) break;
    }
    return { checked, paid };
  }

  /** Delivered orders per referral (heroes: parcels they delivered; brands: their delivered parcels). */
  private async progressOf(rows: ReferralRow[]): Promise<Map<string, number>> {
    const courierIds = rows.filter((r) => r.refereeType === 'COURIER' && r.refereeCourierId).map((r) => r.refereeCourierId!);
    const brandIds = rows.filter((r) => r.refereeType === 'BRAND' && r.refereeBrandId).map((r) => r.refereeBrandId!);
    const [byCourier, byBrand] = await Promise.all([
      courierIds.length
        ? this.db.select({ id: orders.courierId, n: count() }).from(orders).where(and(inArray(orders.courierId, courierIds), eq(orders.status, 'DELIVERED'))).groupBy(orders.courierId)
        : [],
      brandIds.length
        ? this.db.select({ id: orders.brandId, n: count() }).from(orders).where(and(inArray(orders.brandId, brandIds), eq(orders.status, 'DELIVERED'))).groupBy(orders.brandId)
        : [],
    ]);
    const courierN = new Map(byCourier.map((r) => [r.id, Number(r.n)]));
    const brandN = new Map(byBrand.map((r) => [r.id, Number(r.n)]));
    return new Map(rows.map((r) => [r.id, r.refereeType === 'COURIER' ? courierN.get(r.refereeCourierId ?? '') ?? 0 : brandN.get(r.refereeBrandId ?? '') ?? 0]));
  }

  /** Posts the bonus for one qualified referral. Safe to call twice: the row lock and the ledger reference make it idempotent. */
  async pay(referralId: string): Promise<boolean> {
    const growth = await this.settings.get('growth');
    const result = await withDeadlockRetry(() =>
      this.db.transaction(async (tx) => {
        const [r] = await tx.select().from(referrals).where(eq(referrals.id, referralId)).for('update').limit(1);
        if (!r || r.status !== 'JOINED') return null;
        const bonusCents = r.refereeType === 'COURIER' ? growth.heroReferralBonusCents : growth.brandReferralBonusCents;
        const description = `Referral bonus: ${r.refereeName} joined with code ${r.code}`;
        let ledgerReference: string | null = null;
        let notifyUserIds: string[] = [];
        if (r.referrerType === 'COURIER') {
          const [hero] = await this.ledger.lockCouriers(tx, [r.referrerId]);
          if (!hero) {
            await tx.update(referrals).set({ status: 'VOID', voidReason: 'The inviting hero no longer exists' }).where(eq(referrals.id, r.id));
            return null;
          }
          notifyUserIds = [hero.userId];
          if (bonusCents > 0) {
            const adjustmentId = referralAdjustmentId(r.id);
            const [dup] = await tx.select({ id: courierAdjustments.id }).from(courierAdjustments).where(eq(courierAdjustments.id, adjustmentId)).limit(1);
            if (!dup) {
              await tx.insert(courierAdjustments).values({ id: adjustmentId, courierId: r.referrerId, type: 'BONUS', amountCents: bonusCents, reason: description.slice(0, 500), createdById: null });
              await this.postings.courierAdjustment(tx, { id: adjustmentId, courierId: r.referrerId, type: 'BONUS', amountCents: bonusCents, reason: description });
            }
            ledgerReference = `adjustment:${adjustmentId}`;
          }
        } else {
          const [brand] = await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, r.referrerId)).limit(1);
          if (!brand) {
            await tx.update(referrals).set({ status: 'VOID', voidReason: 'The inviting brand no longer exists' }).where(eq(referrals.id, r.id));
            return null;
          }
          notifyUserIds = (await tx.select({ id: users.id }).from(users).where(and(eq(users.brandId, brand.id), eq(users.role, 'BRAND_OWNER'), eq(users.status, 'ACTIVE')))).map((u) => u.id);
          if (bonusCents > 0) {
            ledgerReference = referralReference(r.id);
            await this.ledger.post(tx, {
              kind: 'MANUAL_ADJUSTMENT',
              reference: ledgerReference,
              description,
              metadata: { referralId: r.id },
              lines: [
                { account: { company: 'EXPENSE_OPERATIONS' }, debit: bonusCents },
                { account: { brandWallet: r.referrerId }, credit: bonusCents },
              ],
            });
          }
        }
        await tx.update(referrals).set({ status: 'PAID', bonusCents, ledgerReference, paidAt: new Date() }).where(eq(referrals.id, r.id));
        await this.audit.record(null, { action: 'referral.pay', entity: 'Referral', entityId: r.id, before: { status: 'JOINED' }, after: { status: 'PAID', bonusCents, ledgerReference } }, null, tx);
        return { bonusCents, name: r.refereeName, notifyUserIds };
      }),
    );
    if (!result) return false;
    if (result.bonusCents > 0) {
      await this.notifications
        .inApp(result.notifyUserIds, 'referral_bonus', { amount: formatEgp(result.bonusCents), name: result.name }, { data: { referralId } })
        .catch(() => undefined);
    }
    return true;
  }

  // ------------------------------------------------------------------ views

  /** "Invite a friend" (hero app) / "Refer a brand" (brand portal). */
  async mine(ownerType: ReferralPartyType, ownerId: string) {
    const growth = await this.settings.get('growth');
    const code = await this.codeFor(ownerType, ownerId);
    const rows = await this.db
      .select()
      .from(referrals)
      .where(and(eq(referrals.referrerType, ownerType), eq(referrals.referrerId, ownerId)))
      .orderBy(desc(referrals.createdAt))
      .limit(100);
    const paid = rows.filter((r) => r.status === 'PAID');
    return {
      enabled: growth.referralsEnabled,
      code,
      links: { hero: `${config.appUrl}/join?ref=${code}`, brand: `${config.appUrl}/signup?ref=${code}` },
      rules: {
        heroBonusCents: growth.heroReferralBonusCents, heroDeliveries: growth.heroReferralDeliveries,
        brandBonusCents: growth.brandReferralBonusCents, brandOrders: growth.brandReferralOrders,
      },
      totals: {
        invited: rows.filter((r) => r.status !== 'VOID').length,
        joined: rows.filter((r) => r.status === 'JOINED' || r.status === 'PAID').length,
        paid: paid.length,
        earnedCents: paid.reduce((s, r) => s + r.bonusCents, 0),
      },
      referrals: rows.map((r) => ({
        id: r.id, refereeType: r.refereeType, refereeName: r.refereeName, status: r.status, progressCount: r.progressCount,
        targetCount: r.targetCount || (r.refereeType === 'COURIER' ? growth.heroReferralDeliveries : growth.brandReferralOrders),
        bonusCents: r.status === 'PAID' ? r.bonusCents : r.refereeType === 'COURIER' ? growth.heroReferralBonusCents : growth.brandReferralBonusCents,
        createdAt: r.createdAt, joinedAt: r.joinedAt, paidAt: r.paidAt,
      })),
    };
  }

  /** Ops report: every referral with who invited whom, progress and payouts. */
  async report(q: ListReferralsQuery) {
    const conds: SQL[] = [];
    if (q.status) conds.push(eq(referrals.status, q.status));
    if (q.referrerType) conds.push(eq(referrals.referrerType, q.referrerType));
    if (q.refereeType) conds.push(eq(referrals.refereeType, q.refereeType));
    if (q.q?.trim()) {
      const term = `%${likeEscape(q.q.trim())}%`;
      conds.push(or(like(referrals.refereeName, term), like(referrals.code, term))!);
    }
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }], totals] = await Promise.all([
      this.db.select().from(referrals).where(where).orderBy(q.order === 'asc' ? asc(referrals.createdAt) : desc(referrals.createdAt), desc(referrals.id)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(referrals).where(where),
      this.db
        .select({ status: referrals.status, n: count(), bonus: sql<number>`coalesce(sum(${referrals.bonusCents}), 0)`.mapWith(Number) })
        .from(referrals)
        .groupBy(referrals.status),
    ]);
    const brandIds = rows.filter((r) => r.referrerType === 'BRAND').map((r) => r.referrerId);
    const courierIds = rows.filter((r) => r.referrerType === 'COURIER').map((r) => r.referrerId);
    const [brandMap, courierRows] = await Promise.all([
      loadByIds(this.db, brands, brands.id, brandIds),
      courierIds.length
        ? this.db.select({ id: couriers.id, code: couriers.code, name: users.name }).from(couriers).innerJoin(users, eq(users.id, couriers.userId)).where(inArray(couriers.id, courierIds))
        : [],
    ]);
    const courierMap = new Map(courierRows.map((c) => [c.id, c]));
    const byStatus = Object.fromEntries(totals.map((t) => [t.status, Number(t.n)]));
    return {
      ...paginate(
        rows.map((r) => {
          const b = r.referrerType === 'BRAND' ? brandMap.get(r.referrerId) : null;
          const c = r.referrerType === 'COURIER' ? courierMap.get(r.referrerId) : null;
          return {
            id: r.id, code: r.code, status: r.status,
            referrer: { type: r.referrerType, id: r.referrerId, name: b?.name ?? c?.name ?? null, code: b?.code ?? c?.code ?? null },
            referee: { type: r.refereeType, name: r.refereeName, brandId: r.refereeBrandId, courierId: r.refereeCourierId, brandApplicationId: r.brandApplicationId, heroApplicationId: r.heroApplicationId },
            progressCount: r.progressCount, targetCount: r.targetCount, bonusCents: r.bonusCents, ledgerReference: r.ledgerReference, voidReason: r.voidReason,
            createdAt: r.createdAt, joinedAt: r.joinedAt, paidAt: r.paidAt,
          };
        }),
        Number(n),
        q,
      ),
      totals: {
        pending: byStatus.PENDING ?? 0, joined: byStatus.JOINED ?? 0, paid: byStatus.PAID ?? 0, void: byStatus.VOID ?? 0,
        paidCents: totals.find((t) => t.status === 'PAID')?.bonus ?? 0,
      },
    };
  }
}
