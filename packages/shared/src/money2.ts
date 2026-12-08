/**
 * v1.2 money & pricing — pure domain logic shared by the API and the portals:
 * hero cash-outs and advances (statuses, fee maths), the peak-day surcharge
 * rule engine used by `quote()`, and delivery time-slot helpers.
 */
import { applyBp } from './money';

const e = <T extends string>(...values: T[]) =>
  Object.freeze(Object.fromEntries(values.map((v) => [v, v])) as { [K in T]: K });

// ---------------------------------------------------------------- hero cash-outs

export const HeroPayoutMethodType = e('VODAFONE_CASH', 'WALLET', 'INSTAPAY', 'BANK');
export type HeroPayoutMethodType = keyof typeof HeroPayoutMethodType;

/**
 * REQUESTED → APPROVED → (EXPORTED) → PAID, or FAILED / REJECTED / CANCELLED.
 * The money leaves the hero's available balance at REQUESTED and comes back
 * on FAILED / REJECTED / CANCELLED.
 */
export const CashoutStatus = e('REQUESTED', 'APPROVED', 'EXPORTED', 'PAID', 'FAILED', 'REJECTED', 'CANCELLED');
export type CashoutStatus = keyof typeof CashoutStatus;

/** Statuses in which the amount is reserved (taken out of the available balance, not yet paid). */
export const CASHOUT_OPEN_STATUSES: readonly CashoutStatus[] = ['REQUESTED', 'APPROVED', 'EXPORTED'];

export const CashoutMode = e('INSTANT', 'BATCH');
export type CashoutMode = keyof typeof CashoutMode;

export const HeroAdvanceStatus = e('REQUESTED', 'ACTIVE', 'REPAID', 'REJECTED', 'CANCELLED');
export type HeroAdvanceStatus = keyof typeof HeroAdvanceStatus;

/** Cash-out fee: flat + basis points of the amount, never more than the amount itself. */
export function cashoutFee(amountCents: number, fee: { flatCents: number; bp: number }): number {
  if (amountCents <= 0) return 0;
  return Math.min(amountCents, Math.max(0, fee.flatCents) + applyBp(amountCents, Math.max(0, fee.bp)));
}

export interface AvailableBalanceInput {
  /** Hero earnings payable (ledger 2200:HERO). */
  payableCents: number;
  /** Earnings still inside the hold period after delivery. */
  heldCents: number;
  /** COD cash the hero still has to hand over (ledger 1100:HERO). */
  cashOwedCents: number;
  /** Payroll payouts already generated for the hero (DRAFT / APPROVED). */
  reservedCents: number;
}

/** What a hero can cash out right now. Never negative. */
export function availableBalance(i: AvailableBalanceInput): number {
  return Math.max(0, i.payableCents - Math.max(0, i.heldCents) - Math.max(0, i.cashOwedCents) - Math.max(0, i.reservedCents));
}

/** Advance limit from recent earnings: a share of the last period's earnings, capped. */
export function advanceLimit(recentEarningsCents: number, opts: { multiplierPct: number; maxCents: number }): number {
  if (recentEarningsCents <= 0) return 0;
  return Math.max(0, Math.min(opts.maxCents, Math.floor((recentEarningsCents * opts.multiplierPct) / 100)));
}

/** How much of an earning goes to repay an open advance. */
export function advanceRepayment(earningCents: number, outstandingCents: number, repaymentPct: number): number {
  if (earningCents <= 0 || outstandingCents <= 0 || repaymentPct <= 0) return 0;
  return Math.min(outstandingCents, earningCents, Math.round((earningCents * repaymentPct) / 100));
}

// ---------------------------------------------------------------- peak-day surcharges

export const SurchargeEffect = e('FLAT', 'BP');
export type SurchargeEffect = keyof typeof SurchargeEffect;

/** STACK = add every matching rule; HIGHEST = only the largest; FIRST = only the highest-priority match. */
export const SurchargeStacking = e('STACK', 'HIGHEST', 'FIRST');
export type SurchargeStacking = keyof typeof SurchargeStacking;

export interface SurchargeRule {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  /** Higher runs first. */
  priority: number;
  effect: SurchargeEffect;
  /** FLAT: piasters added. */
  amountCents: number;
  /** BP: basis points of the base shipping fee. */
  bp: number;
  /** When this rule applies, lower-priority rules are ignored. */
  exclusive: boolean;
  /** Cairo days, inclusive. Null = open-ended. */
  dateFrom: string | null;
  dateTo: string | null;
  /** 0 = Sunday … 6 = Saturday. Null/empty = every day. */
  weekdays: number[] | null;
  /** Hour window [hourFrom, hourTo) in Cairo time; wraps midnight when from > to. Null = all day. */
  hourFrom: number | null;
  hourTo: number | null;
  zoneIds: string[] | null;
  serviceLevels: string[] | null;
  brandIds: string[] | null;
  /** Busy rule: applies only when today's order count for the zone reaches this. Null = not a busy rule. */
  minLoad: number | null;
  /** Share of this rule's surcharge paid to the delivering hero (bp). Null = use the default setting. */
  heroShareBp: number | null;
}

export interface SurchargeContext {
  /** Cairo day YYYY-MM-DD. */
  date: string;
  /** Cairo hour 0..23. */
  hour: number;
  zoneId: string;
  serviceLevel: string;
  brandId: string | null;
  /** Orders created today for the zone (drives busy rules). */
  load?: number;
}

export interface SurchargePolicy {
  stacking: SurchargeStacking;
  /** Max total surcharge per order in piasters (0 = no cap). */
  capCents: number;
  /** Max total surcharge as basis points of the base shipping fee (0 = no cap). */
  capBp: number;
}

export interface SurchargeLine {
  ruleId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  cents: number;
  heroShareBp: number | null;
}

export interface SurchargeResult {
  lines: SurchargeLine[];
  totalCents: number;
  /** How much the cap removed (0 when not capped). */
  cappedCents: number;
}

export const DEFAULT_SURCHARGE_POLICY: SurchargePolicy = { stacking: 'STACK', capCents: 0, capBp: 0 };

/** 0 = Sunday … 6 = Saturday for a YYYY-MM-DD day (calendar maths, no time zone involved). */
export function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

const inList = <T>(list: T[] | null | undefined, value: T | null) => !list || !list.length || (value !== null && list.includes(value));

export function surchargeRuleMatches(rule: SurchargeRule, ctx: SurchargeContext): boolean {
  if (rule.dateFrom && ctx.date < rule.dateFrom) return false;
  if (rule.dateTo && ctx.date > rule.dateTo) return false;
  if (rule.weekdays && rule.weekdays.length && !rule.weekdays.includes(weekdayOf(ctx.date))) return false;
  if (rule.hourFrom !== null && rule.hourTo !== null && rule.hourFrom !== rule.hourTo) {
    const inWindow = rule.hourFrom < rule.hourTo ? ctx.hour >= rule.hourFrom && ctx.hour < rule.hourTo : ctx.hour >= rule.hourFrom || ctx.hour < rule.hourTo;
    if (!inWindow) return false;
  }
  if (!inList(rule.zoneIds, ctx.zoneId)) return false;
  if (!inList(rule.serviceLevels, ctx.serviceLevel)) return false;
  if (!inList(rule.brandIds, ctx.brandId)) return false;
  if (rule.minLoad !== null && (ctx.load ?? 0) < rule.minLoad) return false;
  return true;
}

/**
 * The surcharge rule engine: which rules apply to this order and how much each adds.
 * Deterministic and pure — the API stores the result on the order.
 */
export function evaluateSurcharges(
  rules: SurchargeRule[],
  ctx: SurchargeContext,
  baseFeeCents: number,
  policy: SurchargePolicy = DEFAULT_SURCHARGE_POLICY,
): SurchargeResult {
  const matched = rules
    .filter((r) => surchargeRuleMatches(r, ctx))
    .sort((a, b) => b.priority - a.priority || a.code.localeCompare(b.code));
  let lines: SurchargeLine[] = [];
  for (const r of matched) {
    const cents = r.effect === 'FLAT' ? Math.max(0, Math.round(r.amountCents)) : Math.max(0, applyBp(baseFeeCents, r.bp));
    if (cents > 0) lines.push({ ruleId: r.id, code: r.code, nameEn: r.nameEn, nameAr: r.nameAr, cents, heroShareBp: r.heroShareBp });
    if (r.exclusive) break;
  }
  if (policy.stacking === 'FIRST') lines = lines.slice(0, 1);
  if (policy.stacking === 'HIGHEST' && lines.length > 1) lines = [lines.reduce((best, l) => (l.cents > best.cents ? l : best))];

  const uncapped = lines.reduce((s, l) => s + l.cents, 0);
  let cap = Infinity;
  if (policy.capCents > 0) cap = Math.min(cap, policy.capCents);
  if (policy.capBp > 0) cap = Math.min(cap, applyBp(baseFeeCents, policy.capBp));
  if (uncapped > cap) {
    // Trim from the lowest-priority line upwards so the total equals the cap exactly.
    let excess = uncapped - cap;
    for (let i = lines.length - 1; i >= 0 && excess > 0; i--) {
      const cut = Math.min(lines[i].cents, excess);
      lines[i] = { ...lines[i], cents: lines[i].cents - cut };
      excess -= cut;
    }
    lines = lines.filter((l) => l.cents > 0);
  }
  const totalCents = lines.reduce((s, l) => s + l.cents, 0);
  return { lines, totalCents, cappedCents: uncapped - totalCents };
}

/** The hero's share of an order's surcharge lines (per-rule share, else the default). */
export function surchargeHeroBonus(lines: Array<Pick<SurchargeLine, 'cents' | 'heroShareBp'>>, defaultShareBp: number): number {
  return lines.reduce((s, l) => s + applyBp(l.cents, l.heroShareBp ?? defaultShareBp), 0);
}

// ---------------------------------------------------------------- delivery time slots

export const SlotAdherence = e('EARLY', 'ON_TIME', 'LATE');
export type SlotAdherence = keyof typeof SlotAdherence;

/** "10:00" for 600. */
export function minutesToHhmm(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** 600 for "10:00"; null when it is not a valid HH:MM. */
export function hhmmToMinutes(hhmm: string): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** "10 am – 1 pm" style label in 12-hour clock, as dispatchers say it. */
export function slotLabel(startMinute: number, endMinute: number, locale: 'en' | 'ar' = 'en'): string {
  const part = (min: number) => {
    const h24 = Math.floor(min / 60) % 24;
    const mm = min % 60;
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    const suffix = locale === 'ar' ? (h24 < 12 ? 'ص' : 'م') : h24 < 12 ? 'am' : 'pm';
    return `${h12}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${suffix}`;
  };
  return `${part(startMinute)} – ${part(endMinute)}`;
}

/** Was the parcel delivered inside its window? `graceMinutes` widens both ends. */
export function slotAdherence(deliveredAt: Date, startAt: Date, endAt: Date, graceMinutes = 0): SlotAdherence {
  const grace = graceMinutes * 60_000;
  if (deliveredAt.getTime() < startAt.getTime() - grace) return 'EARLY';
  if (deliveredAt.getTime() > endAt.getTime() + grace) return 'LATE';
  return 'ON_TIME';
}

// ---------------------------------------------------------------- ETA e-invoicing

/** draft → ready (to sign / signed) → submitted → valid | invalid | rejected, valid → cancelled. */
export const EtaDocumentStatus = e('DRAFT', 'READY', 'SUBMITTED', 'VALID', 'INVALID', 'REJECTED', 'CANCELLED');
export type EtaDocumentStatus = keyof typeof EtaDocumentStatus;

/** I = invoice, C = credit note, D = debit note (ETA document types). */
export const EtaDocumentType = e('I', 'C', 'D');
export type EtaDocumentType = keyof typeof EtaDocumentType;

/** B = business (tax registration number), P = natural person (national ID), F = foreigner. */
export const EtaReceiverType = e('B', 'P', 'F');
export type EtaReceiverType = keyof typeof EtaReceiverType;
