import { useMemo, type ReactNode } from 'react';
import { getLocale, useI18n } from '@/i18n';
import { money, num } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { ClusterKey, LaunchTask, MarketSummary } from './types';

const loc = () => (getLocale() === 'ar' ? 'ar-EG' : 'en-EG');

/** Number with a fixed number of decimals (days, rates). */
export const dec = (n: number | null | undefined, digits = 1) =>
  n == null || !Number.isFinite(n) ? '—' : new Intl.NumberFormat(loc(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
/** Days in prose: 30, 4.1 (no trailing .0). */
export const dd = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? '—' : new Intl.NumberFormat(loc(), { maximumFractionDigits: 1 }).format(n);
/** A 0..100 percentage, rounded. */
export const p0 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : new Intl.NumberFormat(loc(), { maximumFractionDigits: 0 }).format(n));
/** Compact EGP from piasters (EGP 6.2M). */
export const egp = (cents: number | null | undefined) => money(cents ?? 0, { compact: true });
/** "2026-11" → "November" in the current language. */
export const monthName = (ym: string, opts: Intl.DateTimeFormatOptions = { month: 'long' }) =>
  new Intl.DateTimeFormat(getLocale() === 'ar' ? 'ar-EG' : 'en-GB', { ...opts, timeZone: 'UTC' }).format(new Date(`${ym}-15T00:00:00Z`));
/** "2026-11-11" → "11 Nov". */
export const dayName = (d: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Intl.DateTimeFormat(getLocale() === 'ar' ? 'ar-EG' : 'en-GB', { ...opts, timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));
export const hourName = (h: number) => new Intl.DateTimeFormat(getLocale() === 'ar' ? 'ar-EG' : 'en-GB', { hour: 'numeric', hour12: true, timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 1, h % 24)));

/** Joins names the way people say them: "A, B and C". */
export function joinList(items: string[]) {
  if (!items.length) return '—';
  try {
    return new Intl.ListFormat(getLocale() === 'ar' ? 'ar' : 'en', { style: 'long', type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

/** Localized area / cluster names from the stored summary. */
export function useNames(s: MarketSummary) {
  const { locale, t } = useI18n();
  return useMemo(() => {
    const areas = new Map(s.areas.map((a) => [a.key, a]));
    const clusters = new Map(s.clusters.map((c) => [c.key, c]));
    const area = (key: string) => {
      const a = areas.get(key);
      if (!a) return key;
      if (a.kind === 'unknown') return `${t('market.unknownArea')}${a.nameEn && !/unknown/i.test(a.nameEn) ? ` · ${locale === 'ar' ? a.nameAr : a.nameEn}` : ''}`;
      return locale === 'ar' ? a.nameAr : a.nameEn;
    };
    const cluster = (key: ClusterKey | string) => {
      const c = clusters.get(key as ClusterKey);
      return c ? (locale === 'ar' ? c.nameAr : c.nameEn) : key;
    };
    return { area, cluster, areas, clusters };
  }, [s, locale, t]);
}

/** Region-1 area names by phase. */
export function regionAreaNames(s: MarketSummary, area: (k: string) => string, phase: '1a' | '1b') {
  return (s.recommendation?.areas ?? []).filter((a) => a.phase === phase).map((a) => area(a.key));
}

const TEMPLATE_KEYS = new Set([
  'rescueRtw', 'rescueOfd', 'rescueFailed', 'rescueUnassigned', 'rescuePending', 'rescueDuplicates', 'rescueCompany', 'rescueRule',
  'hub', 'hire', 'confirmCod', 'promise', 'campaignCalendar', 'areaDropdown', 'remit', 'prepaid', 'weekly', 'targets', 'signStores',
  'setupNetwork', 'setupPricing', 'setupPromises', 'setupForecast', 'setupIntegrity', 'setupBrand',
]);

/**
 * Task title/detail in the current language. Generated tasks carry a template
 * key; names and money are rebuilt from the summary so Arabic reads naturally.
 */
export function useTaskText(s: MarketSummary) {
  const { t, locale } = useI18n();
  const names = useNames(s);
  return useMemo(() => {
    const rec = s.recommendation;
    const pos = (k: string) => s.positions.find((p) => p.key === k);
    const company = s.couriers.find((c) => c.company);
    const fmt = (p: Record<string, string | number>) =>
      Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'number' ? (Number.isInteger(v) ? num(v) : dd(v)) : v]));
    const localParams = (task: LaunchTask): Record<string, string | number> => {
      const raw = { ...(task.templateParams ?? {}) };
      const out: Record<string, string | number> = fmt(raw);
      switch (task.templateKey) {
        case 'rescueRtw': case 'rescueOfd': case 'rescueFailed': case 'rescueUnassigned': {
          const k = { rescueRtw: 'RTW', rescueOfd: 'OFD', rescueFailed: 'FAILED', rescueUnassigned: 'UNASSIGNED' }[task.templateKey];
          const p = pos(k);
          if (p) out.value = egp(p.valueCents);
          break;
        }
        case 'rescuePending': out.value = egp(s.pending.valueCents); break;
        case 'rescueCompany':
          if (company) out.value = egp(company.ofdValueCents);
          if (raw.courier) out.courier = `\u2068${raw.courier}\u2069`;
          break;
        case 'hub':
          if (raw.areaKey) out.area = names.area(String(raw.areaKey));
          if (rec?.proposedHub.nearestHub) out.hub = (locale === 'ar' ? rec.proposedHub.nearestHub.nameAr : null) ?? rec.proposedHub.nearestHub.name;
          break;
        case 'promise':
          if (rec) {
            out.core = joinList(regionAreaNames(s, names.area, '1a'));
            out.satellites = joinList(regionAreaNames(s, names.area, '1b'));
          }
          break;
        case 'targets': if (raw.nextKey) out.next = names.cluster(String(raw.nextKey)); break;
        case 'signStores': if (raw.cluster) out.region = names.cluster(String(raw.cluster)); break;
        default: break;
      }
      return out;
    };
    return (task: LaunchTask) => {
      const key = task.templateKey;
      if (!key || !TEMPLATE_KEYS.has(key) || !task.templateParams) return { title: task.title, detail: task.detail ?? '' };
      const p = localParams(task);
      return { title: t(`market.task.${key}.title`, p), detail: t(`market.task.${key}.detail`, p) };
    };
  }, [s, t, locale, names]);
}

/** Section wrapper with an anchor id and a consistent heading. */
export function Section({ id, title, lede, children, className, actions }: { id: string; title: ReactNode; lede?: ReactNode; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section id={id} className={cn('scroll-mt-32', className)} aria-labelledby={`${id}-h`}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 max-w-3xl">
          <h2 id={`${id}-h`} className="font-display text-xl font-bold tracking-tight text-ink-900 sm:text-2xl dark:text-white">{title}</h2>
          {lede && <p className="mt-1.5 text-[15px] leading-relaxed text-ink-600 dark:text-ink-300">{lede}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Horizontal bar row: label · bar · value. */
export function BarRow({ label, value, ratio, tone = 'ink' }: { label: ReactNode; value: ReactNode; ratio: number; tone?: 'good' | 'bad' | 'ink' | 'warn' }) {
  const bar = { good: 'bg-turtle-500', bad: 'bg-red-500', ink: 'bg-ink-300 dark:bg-ink-600', warn: 'bg-sand-400' }[tone];
  return (
    <div className="grid grid-cols-[minmax(0,9.5rem)_1fr_auto] items-center gap-3 py-1.5 text-sm sm:grid-cols-[minmax(0,12rem)_1fr_auto]">
      <span className="truncate text-ink-700 dark:text-ink-200" title={typeof label === 'string' ? label : undefined}>{label}</span>
      <div className="h-2.5 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
        <div className={cn('h-full rounded-full', bar)} style={{ width: `${Math.max(1, Math.min(1, ratio) * 100)}%` }} />
      </div>
      <span className="ltr min-w-[3.5rem] text-end font-semibold tabular-nums text-ink-900 dark:text-white">{value}</span>
    </div>
  );
}

/** Big figure tiles used in the demand and sizing sections. */
export function Figs({ items }: { items: Array<{ v: ReactNode; l: ReactNode; tone?: 'lime' }> }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {items.map((f, i) => (
        <div key={i} className={cn('rounded-xl border p-3', f.tone === 'lime' ? 'border-turtle-700 bg-turtle-700 text-white' : 'border-ink-100 bg-cream-50 dark:border-ink-800 dark:bg-ink-900')}>
          <div className={cn('font-display text-xl font-bold tracking-tight tabular-nums', f.tone === 'lime' ? 'text-lime-300' : 'text-ink-900 dark:text-white')}>{f.v}</div>
          <div className={cn('mt-0.5 text-xs leading-snug', f.tone === 'lime' ? 'text-turtle-50' : 'text-ink-500')}>{f.l}</div>
        </div>
      ))}
    </div>
  );
}

/** Colour for a delivered share (0..100). */
export function successColor(pct: number | null | undefined) {
  if (pct == null) return '#8791a8';
  if (pct < 50) return '#d03b3b';
  if (pct < 65) return '#f5930b';
  return '#0d9458';
}

/** A compact table wrapper that scrolls inside its card on phones instead of the page. */
export function TableCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-card dark:border-ink-800 dark:bg-ink-900', className)}>
      <div className="overflow-x-auto">{children}</div>
    </div>
  );
}

export const th = 'px-3 py-2.5 text-start text-xs font-semibold uppercase tracking-wide text-ink-500 whitespace-nowrap';
export const thn = 'px-3 py-2.5 text-end text-xs font-semibold uppercase tracking-wide text-ink-500 whitespace-nowrap';
export const td = 'px-3 py-2.5 text-sm text-ink-800 dark:text-ink-100';
export const tdn = 'px-3 py-2.5 text-end text-sm tabular-nums text-ink-800 dark:text-ink-100 whitespace-nowrap';
