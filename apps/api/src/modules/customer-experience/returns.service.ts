import { ForbiddenException, HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, count, desc, eq, inArray, like, or, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import {
  formatEgp, isValidTrackingNumber, normalizeEgyptPhone, normalizeTrackingNumber, ORDER_STATUS_LABELS, type FeesPayer, type Locale, type OrderType,
} from '@goturtle/shared';
import type { Db } from '../../db/client';
import { brandReturnPolicies, brands, orders, returnRequests, zones } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { SequenceService } from '../../core/sequence.service';
import { DomainError, notFound } from '../../common/errors';
import { actorFromPrincipal, SYSTEM_ACTOR, type ActorContext } from '../../common/actor';
import type { RequestMetaInfo } from '../../common/decorators';
import { brandScope, isStaff, type Principal } from '../../common/principal';
import { offsetOf, paginate } from '../../common/pagination';
import { likeEscape } from '../../db/helpers';
import { OrderWorkflowService } from '../orders/order-workflow.service';
import { OrderFactoryService, type OrderRow } from '../orders/order-factory.service';
import { affected, auditPrincipal } from '../orders/ops-kit';
import { PricingService } from '../pricing/pricing.service';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService } from '../notifications/notifications.service';
import { trackingUrl } from '../notifications/notifications.listener';
import { cleanText, ownsOrder } from './cx.util';
import {
  RETURN_REASONS, type CreateReturnRequestDto, type ReturnFeePayer, type ReturnListQuery, type ReturnPolicyDto, type ReturnReason, type ReturnStatus, type ReturnType,
} from './customer-experience.dto';

type RequestRow = typeof returnRequests.$inferSelect;
export type ReturnSource = 'TRACKING' | 'WHATSAPP' | 'STAFF';

export interface ReturnPolicy {
  enabled: boolean;
  windowDays: number;
  allowedReasons: ReturnReason[];
  feePayer: ReturnFeePayer;
  exchangeAllowed: boolean;
  autoApprove: boolean;
  /** False while the brand still uses the network defaults. */
  customised: boolean;
}

export const REASON_LABELS: Record<ReturnReason, { en: string; ar: string }> = {
  DAMAGED: { en: 'arrived damaged', ar: 'وصل تالف' },
  WRONG_ITEM: { en: 'wrong item', ar: 'منتج غلط' },
  NOT_AS_DESCRIBED: { en: 'not as described', ar: 'مختلف عن الوصف' },
  SIZE_FIT: { en: 'size does not fit', ar: 'المقاس مش مناسب' },
  MISSING_PARTS: { en: 'parts are missing', ar: 'ناقص حاجة' },
  CHANGED_MIND: { en: 'changed my mind', ar: 'غيرت رأيي' },
  OTHER: { en: 'another reason', ar: 'سبب تاني' },
};
const TYPE_LABELS: Record<ReturnType, { en: string; ar: string }> = { RETURN: { en: 'return', ar: 'إرجاع' }, EXCHANGE: { en: 'exchange', ar: 'استبدال' } };
const OPEN: ReturnStatus[] = ['REQUESTED', 'APPROVED', 'COMPLETED'];
const MAX_REQUESTS_PER_ORDER = 3;
const DAY_MS = 86_400_000;

/**
 * Self-service returns and exchanges. The customer asks from the tracking
 * page (or WhatsApp) inside the brand's return window; the brand approves or
 * rejects (or auto-approves). Approval creates the reverse order with the
 * existing order services — a RETURN leg (customer → brand) or a replacement
 * EXCHANGE order — priced with the brand's rate card, so the fee reaches the
 * ledger through the normal delivery postings. Statuses only move through the
 * order workflow.
 */
@Injectable()
export class ReturnsService implements OnModuleInit {
  private readonly log = new Logger('Returns');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly sequences: SequenceService,
    private readonly workflow: OrderWorkflowService,
    private readonly factory: OrderFactoryService,
    private readonly pricing: PricingService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    // The request follows its reverse order: delivered back → completed, cancelled → cancelled.
    this.workflow.registerEffect('customer.returns.follow', async ({ tx, order, to }) => {
      if (to !== 'DELIVERED' && to !== 'CANCELLED') return;
      const requestId = (order.metadata as Record<string, unknown> | null)?.returnRequestId;
      if (typeof requestId !== 'string') return;
      await tx
        .update(returnRequests)
        .set(to === 'DELIVERED' ? { status: 'COMPLETED', completedAt: new Date() } : { status: 'CANCELLED', decisionNote: 'The pickup order was cancelled' })
        .where(and(eq(returnRequests.id, requestId), eq(returnRequests.status, 'APPROVED'), eq(returnRequests.returnOrderId, order.id)));
    });
  }

  // ------------------------------------------------------------------ policy

  async policyFor(brandId: string): Promise<ReturnPolicy> {
    const cx = await this.settings.get('customer');
    const [row] = await this.db.select().from(brandReturnPolicies).where(eq(brandReturnPolicies.brandId, brandId)).limit(1);
    const reasons = (row?.allowedReasons ?? []).filter((r): r is ReturnReason => (RETURN_REASONS as readonly string[]).includes(r));
    return {
      enabled: cx.returnsEnabled && (row?.enabled ?? true),
      windowDays: row?.windowDays ?? cx.returnWindowDays,
      allowedReasons: reasons.length ? reasons : [...RETURN_REASONS],
      feePayer: row?.feePayer === 'BRAND' || row?.feePayer === 'CUSTOMER' ? row.feePayer : cx.returnFeePayer,
      exchangeAllowed: row?.exchangeAllowed ?? cx.exchangeAllowed,
      autoApprove: row?.autoApprove ?? cx.returnAutoApprove,
      customised: !!row,
    };
  }

  private targetBrand(p: Principal, requested?: string | null): string {
    const scope = brandScope(p);
    if (scope) return scope;
    if (!requested) throw new DomainError('BRAND_REQUIRED', 'Choose a brand', HttpStatus.BAD_REQUEST);
    return requested;
  }

  async getPolicy(p: Principal, brandId?: string) {
    const id = this.targetBrand(p, brandId);
    const cx = await this.settings.get('customer');
    return { brandId: id, policy: await this.policyFor(id), networkEnabled: cx.returnsEnabled, reasons: RETURN_REASONS };
  }

  async setPolicy(p: Principal, dto: ReturnPolicyDto, meta: RequestMetaInfo) {
    const brandId = this.targetBrand(p, dto.brandId);
    const [brand] = await this.db.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).limit(1);
    if (!brand) throw notFound('Brand', brandId);
    const before = await this.policyFor(brandId);
    const next = {
      enabled: dto.enabled ?? (before.customised ? before.enabled : true),
      windowDays: dto.windowDays ?? before.windowDays,
      allowedReasons: dto.allowedReasons ?? before.allowedReasons,
      feePayer: dto.feePayer ?? before.feePayer,
      exchangeAllowed: dto.exchangeAllowed ?? before.exchangeAllowed,
      autoApprove: dto.autoApprove ?? before.autoApprove,
    };
    const userId = p.kind === 'user' ? p.userId : null;
    await this.db
      .insert(brandReturnPolicies)
      .values({ brandId, ...next, updatedById: userId })
      .onDuplicateKeyUpdate({ set: { ...next, updatedById: userId, updatedAt: new Date() } });
    await this.audit.record(p, { action: 'returns.policy', entity: 'Brand', entityId: brandId, before, after: next }, meta);
    return this.getPolicy(p, brandId);
  }

  // ------------------------------------------------------------------ pricing

  /** The reverse order's fees from the brand's rate card (shipping for the customer's zone, + exchange fee, + VAT). */
  private async quote(order: OrderRow, type: ReturnType, feePayer: ReturnFeePayer) {
    const { card, plan } = await this.pricing.rateCardForBrand(order.brandId);
    const [zone] = await this.db.select({ tier: zones.tier }).from(zones).where(eq(zones.id, order.zoneId)).limit(1);
    const orderType: OrderType = type === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN';
    const feesPaidBy: FeesPayer = feePayer === 'CUSTOMER' ? 'RECIPIENT' : 'BRAND';
    const q = this.pricing.computeQuote(card, {
      tier: zone?.tier ?? 'A', serviceLevel: 'STANDARD', type: orderType, weightGrams: order.weightGrams, paymentMethod: 'PREPAID', codAmountCents: 0, declaredValueCents: 0, feesPaidBy,
    });
    return { quote: q, feesPaidBy, planId: plan.id, planName: plan.name };
  }

  // ------------------------------------------------------------------ customer

  private async byTracking(raw: string, p: Principal): Promise<OrderRow> {
    const tn = normalizeTrackingNumber(raw);
    if (!isValidTrackingNumber(tn)) throw new DomainError('INVALID_TRACKING_NUMBER', 'Tracking number is not valid', HttpStatus.BAD_REQUEST);
    const [o] = await this.db.select().from(orders).where(eq(orders.trackingNumber, tn)).limit(1);
    if (!o || !ownsOrder(p, o)) throw notFound('Shipment', tn);
    return o;
  }

  /** Why this order cannot be returned right now (null = it can). */
  eligibility(o: Pick<OrderRow, 'type' | 'status' | 'deliveredAt'>, policy: ReturnPolicy, existing: Array<Pick<RequestRow, 'status'>>, now = Date.now()): string | null {
    if (!policy.enabled) return 'RETURNS_DISABLED';
    if (o.type !== 'DELIVERY' && o.type !== 'EXCHANGE') return 'NOT_RETURNABLE';
    if (o.status !== 'DELIVERED' || !o.deliveredAt) return 'NOT_DELIVERED';
    if (existing.some((r) => (OPEN as string[]).includes(r.status))) return 'ALREADY_REQUESTED';
    if (now > o.deliveredAt.getTime() + policy.windowDays * DAY_MS) return 'WINDOW_CLOSED';
    if (existing.length >= MAX_REQUESTS_PER_ORDER) return 'TOO_MANY_REQUESTS';
    return null;
  }

  private requestsOf(orderId: string) {
    return this.db.select().from(returnRequests).where(eq(returnRequests.orderId, orderId)).orderBy(desc(returnRequests.createdAt)).limit(10);
  }

  private async withReverseOrders<T extends { returnOrderId: string | null }>(rows: T[]) {
    const ids = [...new Set(rows.map((r) => r.returnOrderId).filter((x): x is string => !!x))];
    const reverse = ids.length
      ? await this.db.select({ id: orders.id, trackingNumber: orders.trackingNumber, status: orders.status, type: orders.type }).from(orders).where(inArray(orders.id, ids))
      : [];
    const byId = new Map(reverse.map((r) => [r.id, r]));
    return rows.map((r) => {
      const o = r.returnOrderId ? byId.get(r.returnOrderId) : null;
      return { ...r, returnOrder: o ? { id: o.id, trackingNumber: o.trackingNumber, status: o.status, statusLabel: ORDER_STATUS_LABELS[o.status], type: o.type } : null };
    });
  }

  /** Tracking page: can this delivered order be returned, what it costs, and the state of earlier requests. */
  async forCustomer(tn: string, p: Principal) {
    const o = await this.byTracking(tn, p);
    return this.customerView(o);
  }

  async customerView(o: OrderRow) {
    const policy = await this.policyFor(o.brandId);
    const requests = await this.requestsOf(o.id);
    const blocked = this.eligibility(o, policy, requests);
    let fee: { returnCents: number; exchangeCents: number } | null = null;
    if (!blocked) {
      const [ret, exch] = await Promise.all([
        this.quote(o, 'RETURN', policy.feePayer).then((q) => q.quote.totalFeesCents).catch(() => 0),
        policy.exchangeAllowed ? this.quote(o, 'EXCHANGE', policy.feePayer).then((q) => q.quote.totalFeesCents).catch(() => 0) : Promise.resolve(0),
      ]);
      fee = policy.feePayer === 'CUSTOMER' ? { returnCents: ret, exchangeCents: exch } : { returnCents: 0, exchangeCents: 0 };
    }
    return {
      enabled: policy.enabled,
      eligible: !blocked,
      reason: blocked,
      deadline: o.deliveredAt ? new Date(o.deliveredAt.getTime() + policy.windowDays * DAY_MS) : null,
      policy: { windowDays: policy.windowDays, reasons: policy.allowedReasons, feePayer: policy.feePayer, exchangeAllowed: policy.exchangeAllowed },
      fee,
      requests: (await this.withReverseOrders(requests)).map((r) => ({
        id: r.id, code: r.code, type: r.type, reason: r.reason, note: r.note, photos: r.photos ?? [], status: r.status, feePayer: r.feePayer, feeCents: r.feeCents,
        decisionNote: r.decisionNote, decidedAt: r.decidedAt, createdAt: r.createdAt, returnOrder: r.returnOrder,
      })),
    };
  }

  async requestForCustomer(tn: string, dto: CreateReturnRequestDto, p: Principal, meta?: RequestMetaInfo | null) {
    const o = await this.byTracking(tn, p);
    await this.request(o.id, dto, actorFromPrincipal(p), 'TRACKING', meta);
    return this.customerView(await this.reloadOrder(o.id));
  }

  /** Creates the request (and approves it straight away when the brand auto-approves). */
  async request(orderId: string, dto: CreateReturnRequestDto, actor: ActorContext, source: ReturnSource, meta?: RequestMetaInfo | null): Promise<RequestRow> {
    const found = await this.reloadOrder(orderId);
    const policy = await this.policyFor(found.brandId);
    const created = await this.db.transaction(async (tx) => {
      const o = await this.workflow.lock(tx, orderId); // serialises two requests for the same order
      const existing = await tx.select({ status: returnRequests.status }).from(returnRequests).where(eq(returnRequests.orderId, o.id));
      const blocked = this.eligibility(o, policy, existing);
      if (blocked) throw new DomainError(blocked, RETURN_BLOCK_MESSAGES[blocked] ?? 'This order cannot be returned', blocked === 'RETURNS_DISABLED' ? HttpStatus.FORBIDDEN : HttpStatus.CONFLICT);
      if (dto.type === 'EXCHANGE' && !policy.exchangeAllowed) throw new DomainError('EXCHANGE_NOT_ALLOWED', 'This seller does not offer exchanges', HttpStatus.UNPROCESSABLE_ENTITY);
      if (!policy.allowedReasons.includes(dto.reason)) throw new DomainError('REASON_NOT_ALLOWED', 'This seller does not accept returns for that reason', HttpStatus.UNPROCESSABLE_ENTITY, { allowed: policy.allowedReasons });
      const { quote } = await this.quote(o, dto.type, policy.feePayer);
      const code = await this.sequences.code('RR', 'return_request', 6, tx);
      const note = cleanText(dto.note, 1000);
      const [row] = await tx
        .insert(returnRequests)
        .values({
          code, orderId: o.id, brandId: o.brandId, customerId: o.customerId, type: dto.type, reason: dto.reason, note, photos: dto.photos?.length ? dto.photos : null,
          status: 'REQUESTED', feePayer: policy.feePayer, feeCents: quote.totalFeesCents, source,
        })
        .$returningId();
      await this.workflow.addNote(tx, o, actor, {
        reason: dto.type === 'EXCHANGE' ? 'EXCHANGE_REQUESTED' : 'RETURN_REQUESTED',
        note: `${dto.type === 'EXCHANGE' ? 'Exchange' : 'Return'} request ${code}: ${REASON_LABELS[dto.reason].en}${note ? ` — ${note}` : ''}`,
        isPublic: true,
        metadata: { returnRequestId: row.id, code, reason: dto.reason, source },
      });
      await this.audit.record(auditPrincipal(actor), { action: 'returns.request', entity: 'ReturnRequest', entityId: row.id, after: { code, orderId: o.id, type: dto.type, reason: dto.reason, source } }, meta ?? null, tx);
      const [saved] = await tx.select().from(returnRequests).where(eq(returnRequests.id, row.id)).limit(1);
      return saved;
    });

    if (policy.autoApprove) {
      try {
        return await this.decideApprove(created.id, SYSTEM_ACTOR, { auto: true });
      } catch (err) {
        // The brand reviews it by hand when the reverse order could not be created (e.g. no pickup location).
        this.log.warn(`auto-approval of ${created.code} failed: ${err instanceof Error ? err.message : err}`);
      }
    }
    await this.safe('brand notification', async () => {
      const [c] = await this.db.select({ name: orders.recipientName, tn: orders.trackingNumber }).from(orders).where(eq(orders.id, created.orderId)).limit(1);
      await this.notifications.notifyBrandOwners(
        created.brandId,
        'return_requested',
        { type: TYPE_LABELS[dto.type].en, code: created.code, customer: c?.name ?? '', tn: c?.tn ?? '', reason: REASON_LABELS[dto.reason].en },
        { data: { returnRequestId: created.id, link: '/brand/returns' }, orderId: created.orderId },
      );
    });
    return created;
  }

  async cancelForCustomer(tn: string, id: string, p: Principal) {
    const o = await this.byTracking(tn, p);
    const res = await this.db
      .update(returnRequests)
      .set({ status: 'CANCELLED', decidedAt: new Date(), decisionNote: 'Cancelled by the customer' })
      .where(and(eq(returnRequests.id, id), eq(returnRequests.orderId, o.id), eq(returnRequests.status, 'REQUESTED')));
    if (affected(res) !== 1) throw new DomainError('RETURN_NOT_PENDING', 'This request can no longer be cancelled', HttpStatus.CONFLICT);
    const actor = actorFromPrincipal(p);
    await this.db.transaction(async (tx) => {
      await this.workflow.addNote(tx, o, actor, { reason: 'RETURN_CANCELLED', note: 'Customer cancelled the return request', isPublic: true, metadata: { returnRequestId: id } });
      await this.audit.record(auditPrincipal(actor), { action: 'returns.cancel', entity: 'ReturnRequest', entityId: id, after: { status: 'CANCELLED' } }, null, tx);
    });
    return this.customerView(o);
  }

  // ------------------------------------------------------------------ brand / ops

  private scoped(p: Principal): SQL | undefined {
    const scope = brandScope(p);
    return scope ? eq(returnRequests.brandId, scope) : undefined;
  }

  private async loadFor(p: Principal, id: string): Promise<RequestRow> {
    const [row] = await this.db.select().from(returnRequests).where(and(eq(returnRequests.id, id), this.scoped(p))).limit(1);
    if (!row) throw notFound('Return request', id);
    return row;
  }

  async list(q: ReturnListQuery, p: Principal) {
    const scope = brandScope(p);
    const base: SQL[] = [];
    if (scope) base.push(eq(returnRequests.brandId, scope));
    else if (q.brandId) base.push(eq(returnRequests.brandId, q.brandId));
    if (q.type) base.push(eq(returnRequests.type, q.type));
    if (q.q?.trim()) {
      const term = q.q.trim();
      const phone = normalizeEgyptPhone(term);
      const tn = normalizeTrackingNumber(term);
      base.push(or(like(returnRequests.code, `%${likeEscape(term)}%`), eq(orders.trackingNumber, tn), phone ? eq(orders.recipientPhone, phone) : undefined, like(orders.recipientName, `%${likeEscape(term)}%`))!);
    }
    const where = and(...base, q.status ? eq(returnRequests.status, q.status) : undefined);
    const reverse = alias(orders, 'reverse_order');
    const [rows, [{ n }], byStatus] = await Promise.all([
      this.db
        .select({
          id: returnRequests.id, code: returnRequests.code, type: returnRequests.type, reason: returnRequests.reason, note: returnRequests.note, photos: returnRequests.photos,
          status: returnRequests.status, feePayer: returnRequests.feePayer, feeCents: returnRequests.feeCents, source: returnRequests.source, autoApproved: returnRequests.autoApproved,
          decisionNote: returnRequests.decisionNote, decidedAt: returnRequests.decidedAt, completedAt: returnRequests.completedAt, createdAt: returnRequests.createdAt,
          brandId: returnRequests.brandId, brandName: brands.name,
          orderId: orders.id, trackingNumber: orders.trackingNumber, recipientName: orders.recipientName, recipientPhone: orders.recipientPhone,
          packageDescription: orders.packageDescription, codAmountCents: orders.codAmountCents, deliveredAt: orders.deliveredAt,
          returnOrderId: returnRequests.returnOrderId, returnTrackingNumber: reverse.trackingNumber, returnStatus: reverse.status,
        })
        .from(returnRequests)
        .innerJoin(orders, eq(orders.id, returnRequests.orderId))
        .innerJoin(brands, eq(brands.id, returnRequests.brandId))
        .leftJoin(reverse, eq(reverse.id, returnRequests.returnOrderId))
        .where(where)
        .orderBy(q.order === 'asc' ? returnRequests.createdAt : desc(returnRequests.createdAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(returnRequests).innerJoin(orders, eq(orders.id, returnRequests.orderId)).where(where),
      this.db.select({ status: returnRequests.status, n: count() }).from(returnRequests).innerJoin(orders, eq(orders.id, returnRequests.orderId)).where(and(...base)).groupBy(returnRequests.status),
    ]);
    const counts: Record<string, number> = { REQUESTED: 0, APPROVED: 0, REJECTED: 0, CANCELLED: 0, COMPLETED: 0 };
    for (const r of byStatus) counts[r.status] = Number(r.n);
    return {
      ...paginate(
        rows.map((r) => ({ ...r, photos: r.photos ?? [], returnStatusLabel: r.returnStatus ? ORDER_STATUS_LABELS[r.returnStatus] : null })),
        Number(n),
        q,
      ),
      counts,
    };
  }

  async detail(id: string, p: Principal) {
    const row = await this.loadFor(p, id);
    const [o] = await this.db
      .select({
        id: orders.id, trackingNumber: orders.trackingNumber, recipientName: orders.recipientName, recipientPhone: orders.recipientPhone, addressLine: orders.addressLine,
        packageDescription: orders.packageDescription, codAmountCents: orders.codAmountCents, deliveredAt: orders.deliveredAt, status: orders.status, brandName: brands.name,
      })
      .from(orders)
      .innerJoin(brands, eq(brands.id, orders.brandId))
      .where(eq(orders.id, row.orderId))
      .limit(1);
    const [withReverse] = await this.withReverseOrders([row]);
    return { ...withReverse, photos: row.photos ?? [], order: o };
  }

  async approve(id: string, p: Principal, note: string | undefined, meta: RequestMetaInfo) {
    await this.loadFor(p, id);
    await this.decideApprove(id, actorFromPrincipal(p), { note, meta });
    return this.detail(id, p);
  }

  async reject(id: string, p: Principal, note: string, meta: RequestMetaInfo) {
    const row = await this.loadFor(p, id);
    const actor = actorFromPrincipal(p);
    const reason = cleanText(note, 500)!;
    await this.db.transaction(async (tx) => {
      const res = await tx
        .update(returnRequests)
        .set({ status: 'REJECTED', decidedById: actor.actorId, decidedAt: new Date(), decisionNote: reason })
        .where(and(eq(returnRequests.id, id), eq(returnRequests.status, 'REQUESTED')));
      if (affected(res) !== 1) throw new DomainError('RETURN_NOT_PENDING', 'This request was already decided', HttpStatus.CONFLICT);
      const o = await this.workflow.lock(tx, row.orderId);
      await this.workflow.addNote(tx, o, actor, { reason: 'RETURN_REJECTED', note: `Return request ${row.code} declined: ${reason}`, isPublic: true, metadata: { returnRequestId: id } });
      await this.audit.record(auditPrincipal(actor), { action: 'returns.reject', entity: 'ReturnRequest', entityId: id, before: { status: 'REQUESTED' }, after: { status: 'REJECTED', note: reason } }, meta, tx);
    });
    await this.tellCustomer(row, 'return_rejected', { note: reason });
    return this.detail(id, p);
  }

  /**
   * Approves a request and creates its reverse order in one transaction.
   *  - RETURN: a RETURN leg (customer → the brand's pickup location) from the
   *    existing order factory, priced with the brand's rate card.
   *  - EXCHANGE: a new EXCHANGE order to the customer; the workflow creates its
   *    return leg when the replacement is delivered.
   */
  async decideApprove(id: string, actor: ActorContext, opts: { note?: string; auto?: boolean; meta?: RequestMetaInfo | null } = {}): Promise<RequestRow> {
    const [found] = await this.db.select().from(returnRequests).where(eq(returnRequests.id, id)).limit(1);
    if (!found) throw notFound('Return request', id);
    if (actor.brandId && actor.brandId !== found.brandId) throw new ForbiddenException('Not allowed');
    const parentNow = await this.reloadOrder(found.orderId);
    const type = found.type as ReturnType;
    const feePayer = found.feePayer as ReturnFeePayer;
    const { quote, feesPaidBy, planId, planName } = await this.quote(parentNow, type, feePayer);
    const reason = REASON_LABELS[found.reason as ReturnReason]?.en ?? found.reason;
    const customerPays = feePayer === 'CUSTOMER' && quote.totalFeesCents > 0;
    // Exchange: validate and price the replacement order before the transaction (read-only).
    const prepared = type === 'EXCHANGE'
      ? await this.factory.prepare({
          brandId: parentNow.brandId,
          type: 'EXCHANGE',
          source: 'PORTAL',
          recipient: { name: parentNow.recipientName, phone: parentNow.recipientPhone, altPhone: parentNow.recipientAltPhone },
          address: {
            line: parentNow.addressLine, building: parentNow.building, floor: parentNow.floor, apartment: parentNow.apartment, landmark: parentNow.landmark,
            zoneId: parentNow.zoneId, lat: parentNow.lat, lng: parentNow.lng,
          },
          package: {
            description: `Exchange for ${parentNow.trackingNumber}${parentNow.packageDescription ? ` — ${parentNow.packageDescription}` : ''}`.slice(0, 500),
            itemsCount: parentNow.itemsCount, weightGrams: parentNow.weightGrams, isFragile: parentNow.isFragile,
          },
          paymentMethod: 'PREPAID',
          codAmountCents: 0,
          feesPaidBy,
          pickupLocationId: parentNow.pickupLocationId,
          notes: `Exchange ${found.code} (${reason}). Collect the old item from the customer on delivery.`,
          metadata: { returnRequestId: found.id, returnRequestCode: found.code, exchangeOf: parentNow.id },
        })
      : null;

    const result = await this.workflow.run(async (tx, fx) => {
      const [req] = await tx.select().from(returnRequests).where(eq(returnRequests.id, id)).for('update').limit(1);
      if (!req || req.status !== 'REQUESTED') throw new DomainError('RETURN_NOT_PENDING', 'This request was already decided', HttpStatus.CONFLICT);
      const parent = await this.workflow.lock(tx, req.orderId);
      let reverse: OrderRow;
      if (prepared) {
        reverse = await this.factory.insertPrepared(tx, fx, prepared, actor);
        await tx.update(orders).set({ parentOrderId: parent.id }).where(eq(orders.id, reverse.id));
      } else {
        const leg = await this.factory.insertReturnLeg(tx, fx, parent, actor);
        const collectNote = customerPays ? ` Collect the return fee of ${formatEgp(quote.totalFeesCents, 'en')} from the customer at pickup.` : '';
        const where = [parent.addressLine, parent.building && `bldg ${parent.building}`, parent.floor && `floor ${parent.floor}`, parent.apartment && `apt ${parent.apartment}`].filter(Boolean).join(', ');
        await tx
          .update(orders)
          .set({
            packageDescription: `Customer return of ${parent.trackingNumber}${parent.packageDescription ? ` — ${parent.packageDescription}` : ''}`.slice(0, 500),
            notes: `RETURN PICKUP ${req.code}: collect from ${parent.recipientName} (${parent.recipientPhone}), ${where}.${collectNote}`.slice(0, 1000),
            feesPaidBy,
            shippingFeeCents: quote.shippingFeeCents,
            codFeeCents: 0,
            extraFeesCents: quote.extraFeesCents,
            vatCents: quote.vatCents,
            totalFeesCents: quote.totalFeesCents,
            collectCents: quote.collectFromRecipientCents,
            metadata: {
              ...(leg.metadata ?? {}),
              returnRequestId: req.id,
              returnRequestCode: req.code,
              returnReason: req.reason,
              pricing: { planId, planName, breakdown: quote.breakdown, netToBrandCents: quote.netToBrandCents },
            },
          })
          .where(eq(orders.id, leg.id));
        await this.workflow.addNote(tx, leg, actor, {
          reason: 'CUSTOMER_RETURN', note: `Customer return ${req.code} (${reason}) — to be collected from the customer`, isPublic: true, metadata: { returnRequestId: req.id },
        });
        reverse = leg;
      }
      await tx
        .update(returnRequests)
        .set({
          status: 'APPROVED', returnOrderId: reverse.id, feeCents: quote.totalFeesCents, decidedById: actor.actorId, decidedAt: new Date(),
          decisionNote: cleanText(opts.note, 500), autoApproved: !!opts.auto,
        })
        .where(eq(returnRequests.id, id));
      await this.workflow.addNote(tx, parent, actor, {
        reason: type === 'EXCHANGE' ? 'EXCHANGE_APPROVED' : 'RETURN_APPROVED',
        note: `${type === 'EXCHANGE' ? 'Exchange' : 'Return'} request ${req.code} approved${opts.auto ? ' automatically' : ''} — ${type === 'EXCHANGE' ? 'replacement' : 'pickup'} ${reverse.trackingNumber}`,
        isPublic: true,
        metadata: { returnRequestId: req.id, returnOrderId: reverse.id, returnTrackingNumber: reverse.trackingNumber },
      });
      await this.audit.record(
        auditPrincipal(actor),
        { action: 'returns.approve', entity: 'ReturnRequest', entityId: id, before: { status: 'REQUESTED' }, after: { status: 'APPROVED', returnOrderId: reverse.id, feeCents: quote.totalFeesCents, feePayer, auto: !!opts.auto } },
        opts.meta ?? null,
        tx,
      );
      const [saved] = await tx.select().from(returnRequests).where(eq(returnRequests.id, id)).limit(1);
      return { saved, reverse };
    });
    await this.tellCustomer(result.saved, 'return_approved', { link: trackingUrl(result.reverse.trackingNumber) });
    return result.saved;
  }

  // ------------------------------------------------------------------ helpers

  /** Approval / rejection message to the customer on the channel used for order updates. */
  private async tellCustomer(req: RequestRow, template: 'return_approved' | 'return_rejected', vars: Record<string, string>) {
    await this.safe('customer notification', async () => {
      const [o] = await this.db
        .select({ phone: orders.recipientPhone, brandName: brands.name })
        .from(orders)
        .innerJoin(brands, eq(brands.id, orders.brandId))
        .where(eq(orders.id, req.orderId))
        .limit(1);
      if (!o) return;
      const prefs = await this.settings.get('notifications');
      const locale: Locale = 'ar';
      await this.notifications.queue({
        channel: prefs.channel === 'WHATSAPP' ? 'WHATSAPP' : 'SMS',
        to: o.phone,
        template,
        locale,
        orderId: req.orderId,
        vars: { brand: o.brandName, type: TYPE_LABELS[req.type as ReturnType]?.[locale] ?? req.type, code: req.code, ...vars },
        data: { returnRequestId: req.id },
      });
    });
  }

  private async reloadOrder(orderId: string): Promise<OrderRow> {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!o) throw notFound('Order', orderId);
    return o;
  }

  private async safe(what: string, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      this.log.error(`${what} failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Staff / brand check used by the bot and the controllers. */
  static canDecide(p: Principal) {
    return isStaff(p) || (p.kind === 'user' && p.actorType === 'BRAND');
  }
}

export const RETURN_BLOCK_MESSAGES: Record<string, string> = {
  RETURNS_DISABLED: 'This seller does not accept returns through GoTurtle',
  NOT_RETURNABLE: 'This kind of shipment cannot be returned',
  NOT_DELIVERED: 'You can ask for a return once the order is delivered',
  ALREADY_REQUESTED: 'There is already a return request for this order',
  WINDOW_CLOSED: 'The return window for this order has closed',
  TOO_MANY_REQUESTS: 'This order has reached the maximum number of return requests',
};
