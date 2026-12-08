import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, count, desc, eq, inArray, like, lt, or, sql, type SQL } from 'drizzle-orm';
import type { OrderStatus } from '@goturtle/shared';
import type { Db } from '../../db/client';
import { ledgerTransactions, orders, paymentTransactions } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { JobsService } from '../../core/jobs.service';
import { LedgerService } from '../../core/ledger/ledger.service';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { config } from '../../config';
import { newId } from '../../db/columns';
import { cairoToday, likeEscape } from '../../db/helpers';
import { PaymentsService, paymentOf, type ApplyResult, type PaymobTransaction } from '../payments/payments.service';
import { SettingsService } from '../settings/settings.service';
import { gatewayFromEnv, keyMode, type GatewayAdapter } from './gateway-adapter';
import type { ListGatewayTxQuery, RefundDto } from './paymob-live.dto';

type TxRow = typeof paymentTransactions.$inferSelect;

/** Orders whose online payment can be given back (the parcel journey is over). */
const REFUNDABLE_ORDER: readonly OrderStatus[] = ['DELIVERED', 'CANCELLED', 'RETURNED', 'LOST', 'DAMAGED'];
const conflict = (code: string, message: string, extra?: Record<string, unknown>) => new DomainError(code, message, HttpStatus.CONFLICT, extra);
const bool = (v: unknown) => v === true || v === 'true';

/**
 * Paymob live readiness (v1.2): every verified gateway callback is logged in
 * `payment_transactions` (idempotent on provider + transaction id + kind),
 * test-mode transactions are refused while the platform is in live mode and the
 * other way round, refunds and voids go through a gateway adapter and the
 * ledger, and an hourly reconciliation flags anything the ledger does not show.
 */
@Injectable()
export class PaymobLiveService implements OnModuleInit {
  private readonly log = new Logger('PaymobLive');
  gateway: GatewayAdapter = gatewayFromEnv();
  private lastRecon: { at: Date; result: string } | null = null;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly jobs: JobsService,
    private readonly ledger: LedgerService,
    private readonly payments: PaymentsService,
  ) {}

  onModuleInit() {
    this.payments.registerCallbackHook({ before: (obj) => this.beforeCallback(obj), after: (obj, result) => this.afterCallback(obj, result) });
    this.jobs.register({ name: 'money2.paymobRecon', everySeconds: 3600, timeoutSeconds: 90, run: () => this.reconcile() });
  }

  // ------------------------------------------------------------------ callbacks

  private orderIdOf(obj: PaymobTransaction): string | null {
    const merchantRef = typeof obj.order === 'object' && obj.order ? obj.order.merchant_order_id ?? null : null;
    const fromRef = /^gt_([a-z0-9]+)_[a-z0-9]+$/.exec(merchantRef ?? '')?.[1];
    const extra = obj.payment_key_claims?.extra?.orderId;
    return fromRef ?? (typeof extra === 'string' ? extra : null);
  }

  private async record(values: Partial<TxRow> & { providerTxId: string; kind: TxRow['kind'] }) {
    const set = { ...values };
    delete (set as Partial<TxRow>).id;
    await this.db.insert(paymentTransactions).values({ id: newId(), provider: 'paymob', ...values }).onDuplicateKeyUpdate({ set: { ...set, updatedAt: new Date() } });
  }

  /** Refund / void notifications and wrong-mode transactions are logged here and not applied to orders. */
  async beforeCallback(obj: PaymobTransaction): Promise<ApplyResult | null> {
    const { paymobMode } = await this.settings.get('money2');
    const txId = String(obj.id ?? '');
    const amountCents = Number(obj.amount_cents ?? 0) || 0;
    const raw = obj as Record<string, unknown>;
    const isRefund = bool(raw.is_refund);
    const isVoid = bool(raw.is_void);
    if (isRefund || isVoid) {
      const parent = raw.parent_transaction != null ? String(raw.parent_transaction) : null;
      await this.record({
        providerTxId: txId, kind: isVoid ? 'VOID' : 'REFUND', mode: paymobMode, orderId: this.orderIdOf(obj), amountCents, currency: String(obj.currency ?? 'EGP'),
        success: bool(obj.success), pending: bool(obj.pending), outcome: isVoid ? 'voided' : 'refunded', parentTxId: parent, raw,
      });
      return { ok: true, action: 'ignored' };
    }
    if (typeof raw.is_live === 'boolean' && (raw.is_live ? 'live' : 'test') !== paymobMode) {
      await this.record({
        providerTxId: txId, kind: 'PAYMENT', mode: raw.is_live ? 'live' : 'test', orderId: this.orderIdOf(obj), amountCents, currency: String(obj.currency ?? 'EGP'),
        success: bool(obj.success), pending: bool(obj.pending), outcome: 'mode_mismatch', raw, reconStatus: 'MISMATCH', reconAt: new Date(),
        reconNote: `A ${raw.is_live ? 'live' : 'test'} transaction arrived while GoTurtle is in ${paymobMode} mode — not applied`,
      });
      this.log.error(`Paymob ${txId}: ${raw.is_live ? 'live' : 'test'} transaction in ${paymobMode} mode, not applied`);
      return { ok: true, action: 'ignored' };
    }
    return null;
  }

  async afterCallback(obj: PaymobTransaction, result: ApplyResult) {
    const { paymobMode } = await this.settings.get('money2');
    const raw = obj as Record<string, unknown>;
    try {
      await this.record({
        providerTxId: String(obj.id ?? ''), kind: 'PAYMENT', mode: typeof raw.is_live === 'boolean' ? (raw.is_live ? 'live' : 'test') : paymobMode, orderId: this.orderIdOf(obj),
        amountCents: Number(obj.amount_cents ?? 0) || 0, currency: String(obj.currency ?? 'EGP'), success: bool(obj.success) && !bool(obj.is_voided) && !bool(obj.is_refunded),
        pending: bool(obj.pending), outcome: result.action === 'already_paid' ? undefined : result.action, raw,
      });
    } catch (err) {
      this.log.warn(`Could not log Paymob transaction ${String(obj.id)}: ${(err as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ refunds & voids

  async get(id: string): Promise<TxRow> {
    const [row] = await this.db.select().from(paymentTransactions).where(eq(paymentTransactions.id, id)).limit(1);
    if (!row) throw notFound('Gateway transaction', id);
    return row;
  }

  private async refundable(row: TxRow) {
    if (row.kind !== 'PAYMENT' || !row.success) throw conflict('NOT_REFUNDABLE', 'Only a successful payment can be refunded');
    if (!row.orderId) throw conflict('NOT_REFUNDABLE', 'This payment is not linked to an order');
    const [o] = await this.db.select().from(orders).where(eq(orders.id, row.orderId)).limit(1);
    if (!o) throw notFound('Order', row.orderId);
    const pay = paymentOf(o.metadata);
    const late = pay?.status === 'PAID_LATE';
    if (!late && !REFUNDABLE_ORDER.includes(o.status)) {
      throw conflict('ORDER_IN_PROGRESS', 'Refund once the order is delivered, cancelled or returned', { status: o.status });
    }
    const children = await this.db.select({ amountCents: paymentTransactions.amountCents }).from(paymentTransactions)
      .where(and(eq(paymentTransactions.parentTxId, row.providerTxId), inArray(paymentTransactions.kind, ['REFUND', 'VOID']), eq(paymentTransactions.success, true)));
    const refunded = children.reduce((s, c) => s + c.amountCents, 0);
    return { order: o, booked: pay?.status === 'PAID', left: row.amountCents - refunded, refunded };
  }

  async refund(id: string, dto: RefundDto, p: Principal, meta: RequestMetaInfo, kind: 'REFUND' | 'VOID' = 'REFUND') {
    const row = await this.get(id);
    const { order, booked, left, refunded } = await this.refundable(row);
    const amount = kind === 'VOID' ? row.amountCents : dto.amountCents ?? left;
    if (kind === 'VOID') {
      if (refunded > 0) throw conflict('NOT_VOIDABLE', 'Part of this payment was already refunded');
      if (cairoToday(row.createdAt) !== cairoToday()) throw conflict('NOT_VOIDABLE', 'Only same-day payments can be voided — refund it instead');
    }
    if (amount <= 0 || amount > left) {
      throw new DomainError('INVALID_AMOUNT', `You can refund up to ${(left / 100).toFixed(2)} EGP`, HttpStatus.UNPROCESSABLE_ENTITY, { field: 'amountCents', leftCents: left });
    }
    const res = kind === 'VOID' ? await this.gateway.void(row.providerTxId) : await this.gateway.refund(row.providerTxId, amount);
    if (!res.ok || !res.transactionId) {
      throw new DomainError('GATEWAY_REFUSED', `Paymob refused the ${kind.toLowerCase()}: ${res.error ?? 'no transaction id'}`, HttpStatus.BAD_GATEWAY);
    }
    const ledgerReference = `paymob:${kind.toLowerCase()}:${res.transactionId}`;
    await this.db.transaction(async (tx) => {
      await tx.insert(paymentTransactions).values({
        id: newId(), provider: 'paymob', providerTxId: res.transactionId!, kind, mode: row.mode, orderId: order.id, amountCents: amount, currency: row.currency,
        success: true, outcome: kind === 'VOID' ? 'voided' : 'refunded', parentTxId: row.providerTxId, ledgerReference: booked ? ledgerReference : null,
        reconNote: dto.reason, createdById: principalUserId(p),
      }).onDuplicateKeyUpdate({ set: { success: true, ledgerReference: booked ? ledgerReference : null, createdById: principalUserId(p), reconNote: dto.reason } });
      if (booked) {
        // The payment credited the brand wallet: giving it back to the customer reverses that from the gateway balance.
        await this.ledger.post(tx, {
          kind: 'MANUAL_ADJUSTMENT', reference: ledgerReference, orderId: order.id,
          description: `Paymob ${kind === 'VOID' ? 'void' : 'refund'} for ${order.trackingNumber} (txn ${row.providerTxId})`,
          metadata: { provider: 'paymob', parent: row.providerTxId, transactionId: res.transactionId, reason: dto.reason },
          lines: [
            { account: { brandWallet: order.brandId }, debit: amount },
            { account: { company: 'PAYMENT_GATEWAY' }, credit: amount },
          ],
        });
      }
      const pay = paymentOf(order.metadata);
      if (pay) {
        const refundedCents = refunded + amount;
        await tx.update(orders).set({ metadata: { ...(order.metadata ?? {}), payment: { ...pay, refundedCents } } }).where(eq(orders.id, order.id));
      }
      await this.audit.record(p, { action: `payment.${kind.toLowerCase()}`, entity: 'Order', entityId: order.id, after: { transaction: row.providerTxId, amountCents: amount, reason: dto.reason } }, meta, tx);
    });
    return this.detail(id);
  }

  // ------------------------------------------------------------------ reconciliation

  private async ledgerHas(reference: string) {
    const [l] = await this.db.select({ id: ledgerTransactions.id }).from(ledgerTransactions).where(eq(ledgerTransactions.reference, reference)).limit(1);
    return !!l;
  }

  /** Decides whether one gateway transaction agrees with the ledger. */
  private async check(row: TxRow, now: Date): Promise<{ status: TxRow['reconStatus']; note: string | null } | null> {
    if (row.kind === 'PAYMENT') {
      if (row.outcome === 'mode_mismatch') return { status: 'MISMATCH', note: row.reconNote ?? 'Wrong mode' };
      if (row.pending) return now.getTime() - row.createdAt.getTime() > 86_400_000 ? { status: 'MISMATCH', note: 'Still pending after a day' } : null;
      if (!row.success) return { status: 'MATCHED', note: 'Unsuccessful — nothing to book' };
      if (!row.orderId || row.outcome === 'ignored') return { status: 'MISMATCH', note: 'Money received for no known payment link' };
      if (row.outcome === 'mismatch') return { status: 'MISMATCH', note: `Amount differs from the payment link (${(row.amountCents / 100).toFixed(2)} ${row.currency})` };
      const children = await this.db.select({ amountCents: paymentTransactions.amountCents }).from(paymentTransactions)
        .where(and(eq(paymentTransactions.parentTxId, row.providerTxId), eq(paymentTransactions.success, true)));
      const refunded = children.reduce((s, c) => s + c.amountCents, 0);
      if (row.outcome === 'paid_late') {
        return refunded >= row.amountCents ? { status: 'MATCHED', note: 'Paid late, refunded' } : { status: 'MISMATCH', note: 'Paid after the order moved on — refund or settle it' };
      }
      const [o] = await this.db.select({ metadata: orders.metadata }).from(orders).where(eq(orders.id, row.orderId)).limit(1);
      const pay = paymentOf(o?.metadata);
      const booked = (await this.ledgerHas(`payment:${row.orderId}`)) || (pay?.atDoor && pay.status === 'PAID' && pay.transactionId === row.providerTxId);
      if (!booked) return { status: 'MISMATCH', note: 'Paid at the gateway but not in the ledger' };
      if (pay?.transactionId && pay.transactionId !== row.providerTxId) return { status: 'MISMATCH', note: `Order was paid by another transaction (${pay.transactionId}) — double payment?` };
      return { status: 'MATCHED', note: null };
    }
    if (!row.success) return { status: 'MATCHED', note: 'Unsuccessful — nothing to book' };
    if (!row.ledgerReference) {
      // A refund made in the Paymob dashboard: fine only if the payment it reverses was never booked.
      const [parent] = row.parentTxId ? await this.db.select().from(paymentTransactions).where(and(eq(paymentTransactions.providerTxId, row.parentTxId), eq(paymentTransactions.kind, 'PAYMENT'))).limit(1) : [];
      if (parent && parent.outcome === 'paid_late') return { status: 'MATCHED', note: 'Refund of a late payment' };
      return { status: 'MISMATCH', note: 'Refunded at the gateway but not in the ledger (made outside GoTurtle?)' };
    }
    return (await this.ledgerHas(row.ledgerReference)) ? { status: 'MATCHED', note: null } : { status: 'MISMATCH', note: 'Ledger reversal missing' };
  }

  /** Hourly: transactions older than 10 minutes that are not reconciled yet (100 per run). */
  async reconcile(now = new Date()): Promise<string> {
    const { paymobReconEnabled } = await this.settings.get('money2');
    if (!paymobReconEnabled) return 'disabled';
    const rows = await this.db.select().from(paymentTransactions)
      .where(and(eq(paymentTransactions.reconStatus, 'PENDING'), lt(paymentTransactions.createdAt, new Date(now.getTime() - 10 * 60_000))))
      .orderBy(paymentTransactions.createdAt).limit(100);
    let matched = 0;
    let mismatched = 0;
    for (const row of rows) {
      const r = await this.check(row, now);
      if (!r) continue;
      await this.db.update(paymentTransactions).set({ reconStatus: r.status, reconNote: r.note ?? row.reconNote, reconAt: now }).where(eq(paymentTransactions.id, row.id));
      if (r.status === 'MATCHED') matched++;
      else mismatched++;
    }
    if (mismatched) this.log.warn(`Paymob reconciliation: ${mismatched} mismatch(es) need attention`);
    const result = `${matched} matched, ${mismatched} mismatched`;
    this.lastRecon = { at: now, result };
    return result;
  }

  async resolve(id: string, note: string, p: Principal, meta: RequestMetaInfo) {
    const row = await this.get(id);
    if (row.reconStatus !== 'MISMATCH') throw conflict('NOT_A_MISMATCH', 'Only mismatches are resolved by hand');
    await this.db.update(paymentTransactions).set({ reconStatus: 'RESOLVED', reconNote: `${row.reconNote ?? ''} — Resolved: ${note}`.slice(0, 500), resolvedById: principalUserId(p), reconAt: new Date() }).where(eq(paymentTransactions.id, id));
    await this.audit.record(p, { action: 'payment.recon_resolve', entity: 'PaymentTransaction', entityId: id, before: { reconStatus: row.reconStatus, note: row.reconNote }, after: { note } }, meta);
    return this.detail(id);
  }

  // ------------------------------------------------------------------ reading

  async list(q: ListGatewayTxQuery) {
    const conds: SQL[] = [];
    if (q.reconStatus) conds.push(eq(paymentTransactions.reconStatus, q.reconStatus));
    if (q.kind) conds.push(eq(paymentTransactions.kind, q.kind));
    if (q.q) {
      const term = `%${likeEscape(q.q)}%`;
      conds.push(or(like(paymentTransactions.providerTxId, term), like(orders.trackingNumber, term))!);
    }
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }], counts] = await Promise.all([
      this.db
        .select({
          id: paymentTransactions.id, providerTxId: paymentTransactions.providerTxId, kind: paymentTransactions.kind, mode: paymentTransactions.mode, orderId: paymentTransactions.orderId,
          trackingNumber: orders.trackingNumber, amountCents: paymentTransactions.amountCents, currency: paymentTransactions.currency, success: paymentTransactions.success,
          pending: paymentTransactions.pending, outcome: paymentTransactions.outcome, parentTxId: paymentTransactions.parentTxId, reconStatus: paymentTransactions.reconStatus,
          reconNote: paymentTransactions.reconNote, reconAt: paymentTransactions.reconAt, createdAt: paymentTransactions.createdAt,
        })
        .from(paymentTransactions)
        .leftJoin(orders, eq(orders.id, paymentTransactions.orderId))
        .where(where)
        .orderBy(desc(paymentTransactions.createdAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(paymentTransactions).leftJoin(orders, eq(orders.id, paymentTransactions.orderId)).where(where),
      this.db.select({ status: paymentTransactions.reconStatus, n: count() }).from(paymentTransactions).groupBy(paymentTransactions.reconStatus),
    ]);
    return { ...paginate(rows, Number(n), q), counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
  }

  async detail(id: string) {
    const row = await this.get(id);
    const [o] = row.orderId ? await this.db.select({ trackingNumber: orders.trackingNumber, status: orders.status, metadata: orders.metadata }).from(orders).where(eq(orders.id, row.orderId)).limit(1) : [];
    const children = await this.db.select().from(paymentTransactions).where(eq(paymentTransactions.parentTxId, row.providerTxId)).orderBy(paymentTransactions.createdAt);
    const refundedCents = children.filter((c) => c.success).reduce((s, c) => s + c.amountCents, 0);
    return {
      ...row, raw: undefined,
      order: o ? { id: row.orderId, trackingNumber: o.trackingNumber, status: o.status, payment: paymentOf(o.metadata) } : null,
      children, refundedCents, refundableCents: row.kind === 'PAYMENT' && row.success ? Math.max(0, row.amountCents - refundedCents) : 0,
    };
  }

  /** Go-live checklist: keys present, key mode = platform mode, callback URL, reconciliation. */
  async readiness() {
    const s = await this.settings.get('money2');
    const env = process.env;
    const secretMode = keyMode(env.PAYMOB_SECRET_KEY);
    const publicMode = keyMode(env.PAYMOB_PUBLIC_KEY);
    const callbackUrl = `${config.appUrl}/api/v1/payments/paymob/callback`;
    const [{ n: mismatches }] = await this.db.select({ n: count() }).from(paymentTransactions).where(eq(paymentTransactions.reconStatus, 'MISMATCH'));
    const [{ n: total }] = await this.db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(paymentTransactions);
    const checks = [
      { key: 'provider', ok: env.PAYMENT_PROVIDER === 'paymob', detail: `PAYMENT_PROVIDER=${env.PAYMENT_PROVIDER ?? 'none'}` },
      { key: 'secretKey', ok: !!env.PAYMOB_SECRET_KEY, detail: secretMode ? `${secretMode} key` : env.PAYMOB_SECRET_KEY ? 'set' : 'missing' },
      { key: 'publicKey', ok: !!env.PAYMOB_PUBLIC_KEY, detail: publicMode ? `${publicMode} key` : env.PAYMOB_PUBLIC_KEY ? 'set' : 'missing' },
      { key: 'hmacSecret', ok: !!env.PAYMOB_HMAC_SECRET, detail: env.PAYMOB_HMAC_SECRET ? 'set' : 'missing' },
      { key: 'integrationId', ok: /^\d+$/.test(env.PAYMOB_INTEGRATION_ID ?? ''), detail: env.PAYMOB_INTEGRATION_ID ? `#${env.PAYMOB_INTEGRATION_ID}` : 'missing' },
      { key: 'keysMatchMode', ok: (!secretMode || secretMode === s.paymobMode) && (!publicMode || publicMode === s.paymobMode), detail: `platform in ${s.paymobMode} mode` },
      { key: 'callbackHttps', ok: callbackUrl.startsWith('https://'), detail: callbackUrl },
      { key: 'refundAdapter', ok: this.gateway.name === 'paymob', detail: this.gateway.name },
      { key: 'reconciliation', ok: s.paymobReconEnabled, detail: this.lastRecon ? `last run ${this.lastRecon.at.toISOString()}: ${this.lastRecon.result}` : 'not run since start' },
      { key: 'openMismatches', ok: Number(mismatches) === 0, detail: `${Number(mismatches)} open` },
    ];
    return { mode: s.paymobMode, callbackUrl, transactions: total, ready: checks.every((c) => c.ok), checks };
  }
}
