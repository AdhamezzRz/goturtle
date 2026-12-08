import { HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, count, desc, eq, gte } from 'drizzle-orm';
import {
  evaluateSurcharges, surchargeHeroBonus, surchargeRuleMatches, type QuoteInput, type SurchargeContext, type SurchargeLine, type SurchargePolicy,
  type SurchargeRule,
} from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { brands, orderSlots, orders, surchargeRules } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { PostingsService } from '../../core/ledger/postings.service';
import { DomainError, notFound } from '../../common/errors';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { newId } from '../../db/columns';
import { cairoDateTime, cairoHour, cairoToday } from '../../db/helpers';
import { NetworkService } from '../network/network.service';
import { OrderWorkflowService } from '../orders/order-workflow.service';
import { PricingService, type QuoteExtrasContext } from '../pricing/pricing.service';
import { SettingsService } from '../settings/settings.service';
import type { SimulateSurchargeDto, SurchargeRuleDto, UpdateSurchargeRuleDto } from './surcharges.dto';

type RuleRow = typeof surchargeRules.$inferSelect;

const RULES_TTL_MS = 15_000;
const LOAD_TTL_MS = 30_000;

/** The surcharge lines stored on an order at pricing time (`metadata.pricing.breakdown`). */
export function surchargeLinesOf(metadata: Record<string, unknown> | null | undefined): SurchargeLine[] {
  const breakdown = (metadata?.pricing as { breakdown?: Array<{ key: string; details?: SurchargeLine[] }> } | undefined)?.breakdown;
  return breakdown?.find((b) => b.key === 'surcharge')?.details ?? [];
}

/** Piasters of a named fee line stored on the order at pricing time. */
export function feeLineOf(metadata: Record<string, unknown> | null | undefined, key: string): number {
  const breakdown = (metadata?.pricing as { breakdown?: Array<{ key: string; cents: number }> } | undefined)?.breakdown;
  return breakdown?.find((b) => b.key === key)?.cents ?? 0;
}

/**
 * Peak-day surcharges: Ops-defined rules (date range, weekday, hour window, zone,
 * service type, brand, or "busy" from today's order count) evaluated by the shared
 * `quote()` on top of the rate card. This service feeds the rules into every
 * quote through `PricingService.registerQuoteExtras`, so the surcharge is priced
 * exactly once, stored on the order as its own fee line and billed with the other
 * fees. An optional share of it is paid to the hero who delivers the parcel.
 */
@Injectable()
export class SurchargesService implements OnModuleInit {
  private rulesCache: { at: number; rules: SurchargeRule[] } | null = null;
  private readonly loadCache = new Map<string, { at: number; n: number }>();

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly pricing: PricingService,
    private readonly network: NetworkService,
    private readonly workflow: OrderWorkflowService,
    private readonly postings: PostingsService,
  ) {}

  onModuleInit() {
    this.pricing.registerQuoteExtras((ctx, db) => this.quoteExtras(ctx, db));
    // Hero share of the surcharge, paid with the delivery earning (same transaction).
    this.workflow.registerEffect('money2.surchargeHeroBonus', async ({ tx, to, updated }) => {
      if (to !== 'DELIVERED' || !updated.courierId) return;
      const lines = surchargeLinesOf(updated.metadata);
      if (!lines.length) return;
      const { surchargeHeroShareBp } = await this.settings.get('money2');
      const bonus = surchargeHeroBonus(lines, surchargeHeroShareBp);
      if (bonus > 0) {
        await this.postings.courierEarning(tx, updated.courierId, bonus, `order:${updated.id}:earning:surcharge`, `Peak-day bonus ${updated.trackingNumber}`, updated.id);
      }
    });
  }

  invalidate() {
    this.rulesCache = null;
    this.loadCache.clear();
  }

  // ------------------------------------------------------------------ quoting

  private async activeRules(db: DbOrTx): Promise<SurchargeRule[]> {
    if (this.rulesCache && Date.now() - this.rulesCache.at < RULES_TTL_MS) return this.rulesCache.rules;
    const rows = await db.select().from(surchargeRules).where(eq(surchargeRules.isActive, true)).orderBy(desc(surchargeRules.priority), asc(surchargeRules.code));
    const rules = rows.map(toRule);
    this.rulesCache = { at: Date.now(), rules };
    return rules;
  }

  /** Orders created today (Cairo) for the zone — the "busy" signal. Cached briefly. */
  async zoneLoad(zoneId: string, db: DbOrTx = this.db): Promise<number> {
    const day = cairoToday();
    const key = `${zoneId}:${day}`;
    const hit = this.loadCache.get(key);
    if (hit && Date.now() - hit.at < LOAD_TTL_MS) return hit.n;
    const [{ n }] = await db.select({ n: count() }).from(orders).where(and(eq(orders.zoneId, zoneId), gte(orders.createdAt, cairoDateTime(day, '00:00'))));
    this.loadCache.set(key, { at: Date.now(), n: Number(n) });
    return Number(n);
  }

  private async policy(): Promise<SurchargePolicy & { enabled: boolean }> {
    const s = await this.settings.get('money2');
    return { enabled: s.surchargesEnabled, stacking: s.surchargeStacking, capCents: s.surchargeCapCents, capBp: s.surchargeCapBp };
  }

  /** Extra quote inputs for an order being priced: matching surcharge rules and the booked slot's fee. */
  async quoteExtras(ctx: QuoteExtrasContext, db: DbOrTx): Promise<Partial<QuoteInput>> {
    const out: Partial<QuoteInput> = {};
    let slot: { day: string; startMinute: number; feeCents: number } | null = null;
    if (ctx.orderId) {
      const [row] = await db
        .select({ day: orderSlots.day, startMinute: orderSlots.startMinute, feeCents: orderSlots.feeCents })
        .from(orderSlots)
        .where(eq(orderSlots.orderId, ctx.orderId))
        .limit(1);
      slot = row ?? null;
      if (slot && slot.feeCents > 0) out.slotFeeCents = slot.feeCents;
    }
    const policy = await this.policy();
    if (!policy.enabled) return out;
    const rules = await this.activeRules(db);
    if (!rules.length) return out;
    const at = ctx.at ?? new Date();
    const context: SurchargeContext = {
      date: slot?.day ?? ctx.scheduledDate ?? cairoToday(at),
      hour: slot ? Math.floor(slot.startMinute / 60) : cairoHour(at),
      zoneId: ctx.zoneId,
      serviceLevel: ctx.serviceLevel,
      brandId: ctx.brandId,
    };
    if (rules.some((r) => r.minLoad !== null)) context.load = await this.zoneLoad(ctx.zoneId, db);
    out.surcharge = { rules, context, policy: { stacking: policy.stacking, capCents: policy.capCents, capBp: policy.capBp } };
    return out;
  }

  // ------------------------------------------------------------------ rules CRUD

  async list() {
    const rows = await this.db.select().from(surchargeRules).orderBy(desc(surchargeRules.isActive), desc(surchargeRules.priority), asc(surchargeRules.code));
    const policy = await this.policy();
    return { data: rows, policy };
  }

  async get(id: string): Promise<RuleRow> {
    const [row] = await this.db.select().from(surchargeRules).where(eq(surchargeRules.id, id)).limit(1);
    if (!row) throw notFound('Surcharge rule', id);
    return row;
  }

  private validate(rule: Pick<RuleRow, 'effect' | 'amountCents' | 'bp' | 'dateFrom' | 'dateTo' | 'hourFrom' | 'hourTo'>) {
    if (rule.effect === 'FLAT' && rule.amountCents <= 0) throw fieldError('INVALID_SURCHARGE', 'A flat surcharge needs an amount', 'amountCents');
    if (rule.effect === 'BP' && rule.bp <= 0) throw fieldError('INVALID_SURCHARGE', 'A percentage surcharge needs a percentage', 'bp');
    if (rule.dateFrom && rule.dateTo && rule.dateFrom > rule.dateTo) throw fieldError('INVALID_DATE_RANGE', 'The end date is before the start date', 'dateTo');
    if ((rule.hourFrom === null) !== (rule.hourTo === null)) throw fieldError('INVALID_HOUR_WINDOW', 'Give both hours of the window, or neither', 'hourTo');
  }

  private async assertTargets(dto: Pick<SurchargeRuleDto, 'zoneIds' | 'brandIds'>) {
    for (const zoneId of dto.zoneIds ?? []) {
      if (!(await this.network.zoneById(zoneId))) throw fieldError('INVALID_ZONE', `Unknown zone ${zoneId}`, 'zoneIds');
    }
    for (const brandId of dto.brandIds ?? []) {
      const [b] = await this.db.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).limit(1);
      if (!b) throw fieldError('INVALID_BRAND', `Unknown brand ${brandId}`, 'brandIds');
    }
  }

  async create(dto: SurchargeRuleDto, p: Principal, meta: RequestMetaInfo) {
    const values = {
      id: newId(),
      code: dto.code.toUpperCase(),
      nameEn: dto.nameEn.trim(),
      nameAr: dto.nameAr.trim(),
      description: dto.description?.trim() || null,
      isActive: dto.isActive ?? true,
      priority: dto.priority ?? 0,
      effect: dto.effect,
      amountCents: dto.effect === 'FLAT' ? dto.amountCents ?? 0 : 0,
      bp: dto.effect === 'BP' ? dto.bp ?? 0 : 0,
      exclusive: dto.exclusive ?? false,
      dateFrom: dto.dateFrom ?? null,
      dateTo: dto.dateTo ?? null,
      weekdays: emptyToNull(dto.weekdays),
      hourFrom: dto.hourFrom ?? null,
      hourTo: dto.hourTo ?? null,
      zoneIds: emptyToNull(dto.zoneIds),
      serviceLevels: emptyToNull(dto.serviceLevels),
      brandIds: emptyToNull(dto.brandIds),
      minLoad: dto.minLoad ?? null,
      heroShareBp: dto.heroShareBp ?? null,
      createdById: principalUserId(p),
    };
    this.validate(values);
    await this.assertTargets(dto);
    const [dup] = await this.db.select({ id: surchargeRules.id }).from(surchargeRules).where(eq(surchargeRules.code, values.code)).limit(1);
    if (dup) throw new DomainError('DUPLICATE_CODE', `A surcharge rule with code ${values.code} already exists`, HttpStatus.CONFLICT, { field: 'code' });
    await this.db.insert(surchargeRules).values(values);
    await this.audit.record(p, { action: 'surcharge_rule.create', entity: 'SurchargeRule', entityId: values.id, after: values }, meta);
    this.invalidate();
    return this.get(values.id);
  }

  async update(id: string, dto: UpdateSurchargeRuleDto, p: Principal, meta: RequestMetaInfo) {
    const before = await this.get(id);
    const patch: Partial<RuleRow> = {};
    if (dto.code !== undefined) patch.code = dto.code.toUpperCase();
    if (dto.nameEn !== undefined) patch.nameEn = dto.nameEn.trim();
    if (dto.nameAr !== undefined) patch.nameAr = dto.nameAr.trim();
    if (dto.description !== undefined) patch.description = dto.description?.trim() || null;
    if (dto.isActive !== undefined) patch.isActive = dto.isActive;
    if (dto.priority !== undefined) patch.priority = dto.priority;
    if (dto.effect !== undefined) patch.effect = dto.effect;
    if (dto.amountCents !== undefined) patch.amountCents = dto.amountCents;
    if (dto.bp !== undefined) patch.bp = dto.bp;
    if (dto.exclusive !== undefined) patch.exclusive = dto.exclusive;
    if (dto.dateFrom !== undefined) patch.dateFrom = dto.dateFrom;
    if (dto.dateTo !== undefined) patch.dateTo = dto.dateTo;
    if (dto.weekdays !== undefined) patch.weekdays = emptyToNull(dto.weekdays);
    if (dto.hourFrom !== undefined) patch.hourFrom = dto.hourFrom;
    if (dto.hourTo !== undefined) patch.hourTo = dto.hourTo;
    if (dto.zoneIds !== undefined) patch.zoneIds = emptyToNull(dto.zoneIds);
    if (dto.serviceLevels !== undefined) patch.serviceLevels = emptyToNull(dto.serviceLevels);
    if (dto.brandIds !== undefined) patch.brandIds = emptyToNull(dto.brandIds);
    if (dto.minLoad !== undefined) patch.minLoad = dto.minLoad;
    if (dto.heroShareBp !== undefined) patch.heroShareBp = dto.heroShareBp;
    const next = { ...before, ...patch };
    if (next.effect === 'FLAT') patch.bp = next.bp = 0;
    else patch.amountCents = next.amountCents = 0;
    this.validate(next);
    await this.assertTargets(dto);
    if (patch.code && patch.code !== before.code) {
      const [dup] = await this.db.select({ id: surchargeRules.id }).from(surchargeRules).where(eq(surchargeRules.code, patch.code)).limit(1);
      if (dup) throw new DomainError('DUPLICATE_CODE', `A surcharge rule with code ${patch.code} already exists`, HttpStatus.CONFLICT, { field: 'code' });
    }
    await this.db.update(surchargeRules).set(patch).where(eq(surchargeRules.id, id));
    await this.audit.record(p, { action: 'surcharge_rule.update', entity: 'SurchargeRule', entityId: id, before, after: patch }, meta);
    this.invalidate();
    return this.get(id);
  }

  async remove(id: string, p: Principal, meta: RequestMetaInfo) {
    const before = await this.get(id);
    await this.db.delete(surchargeRules).where(eq(surchargeRules.id, id));
    await this.audit.record(p, { action: 'surcharge_rule.delete', entity: 'SurchargeRule', entityId: id, before }, meta);
    this.invalidate();
    return { ok: true };
  }

  // ------------------------------------------------------------------ simulator

  /** "What would an order cost?" for a zone, brand, day and hour — shows every rule and why it did or did not apply. */
  async simulate(dto: SimulateSurchargeDto) {
    const zone = await this.network.zoneById(dto.zoneId);
    if (!zone) throw notFound('Zone', dto.zoneId);
    let feesPaidBy: QuoteInput['feesPaidBy'] = 'BRAND';
    if (dto.brandId) {
      const [brand] = await this.db.select({ id: brands.id, feesPaidBy: brands.defaultFeesPaidBy }).from(brands).where(eq(brands.id, dto.brandId)).limit(1);
      if (!brand) throw notFound('Brand', dto.brandId);
      feesPaidBy = brand.feesPaidBy;
    }
    const rate = dto.brandId ? await this.pricing.rateCardForBrand(dto.brandId) : await this.pricing.rateCardForPlan(await this.pricing.defaultPlanId());
    const rows = await this.db.select().from(surchargeRules).orderBy(desc(surchargeRules.priority), asc(surchargeRules.code));
    const candidates = rows.filter((r) => r.isActive || dto.includeInactive).map(toRule);
    const policy = await this.policy();
    const context: SurchargeContext = {
      date: dto.date ?? cairoToday(),
      hour: dto.hour ?? cairoHour(),
      zoneId: zone.id,
      serviceLevel: dto.serviceLevel ?? 'STANDARD',
      brandId: dto.brandId ?? null,
      load: dto.load ?? (await this.zoneLoad(zone.id)),
    };
    const input: QuoteInput = {
      tier: zone.tier,
      serviceLevel: dto.serviceLevel ?? 'STANDARD',
      type: 'DELIVERY',
      weightGrams: dto.weightGrams ?? 1000,
      paymentMethod: (dto.codAmountCents ?? 0) > 0 ? 'COD' : 'PREPAID',
      codAmountCents: dto.codAmountCents ?? 0,
      declaredValueCents: 0,
      feesPaidBy,
    };
    const without = this.pricing.computeQuote(rate.card, input);
    const withSurcharge = this.pricing.computeQuote(rate.card, { ...input, surcharge: { rules: candidates, context, policy } });
    const result = evaluateSurcharges(candidates, context, without.shippingFeeCents, policy);
    const applied = new Map(result.lines.map((l) => [l.ruleId, l.cents]));
    return {
      context,
      plan: rate.plan,
      policy,
      enabled: policy.enabled,
      baseFeeCents: without.shippingFeeCents,
      surchargeCents: withSurcharge.surchargeCents,
      cappedCents: result.cappedCents,
      lines: result.lines,
      heroBonusCents: surchargeHeroBonus(result.lines, (await this.settings.get('money2')).surchargeHeroShareBp),
      totalWithoutCents: without.totalFeesCents,
      totalWithCents: withSurcharge.totalFeesCents,
      rules: candidates.map((r) => ({
        id: r.id,
        code: r.code,
        nameEn: r.nameEn,
        nameAr: r.nameAr,
        matches: surchargeRuleMatches(r, context),
        appliedCents: applied.get(r.id) ?? 0,
      })),
    };
  }
}

const emptyToNull = <T>(list: T[] | null | undefined): T[] | null => (list && list.length ? [...new Set(list)] : null);

const fieldError = (code: string, message: string, field: string) => new DomainError(code, message, HttpStatus.UNPROCESSABLE_ENTITY, { field });

function toRule(r: RuleRow): SurchargeRule {
  return {
    id: r.id, code: r.code, nameEn: r.nameEn, nameAr: r.nameAr, priority: r.priority, effect: r.effect, amountCents: r.amountCents, bp: r.bp,
    exclusive: r.exclusive, dateFrom: r.dateFrom, dateTo: r.dateTo, weekdays: r.weekdays ?? null, hourFrom: r.hourFrom, hourTo: r.hourTo,
    zoneIds: r.zoneIds ?? null, serviceLevels: r.serviceLevels ?? null, brandIds: r.brandIds ?? null, minLoad: r.minLoad, heroShareBp: r.heroShareBp,
  };
}
