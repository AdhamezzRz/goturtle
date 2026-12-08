import { cn } from '@/lib/cn';
import { dateOnly, num } from '@/lib/format';
import { getLocale, useI18n } from '@/i18n';
import type { ComponentState, DayBar } from '../api';
import '../i18n';

export const STATE_DOT: Record<ComponentState, string> = { ok: 'bg-leaf-400', degraded: 'bg-amber-400', down: 'bg-red-500' };
const BAR: Record<DayBar['state'], string> = { ok: 'bg-leaf-400', degraded: 'bg-amber-400', down: 'bg-red-500', none: 'bg-ink-200 dark:bg-ink-700' };

/** Rounded down so 99.996% never shows as 100.00%. */
export const uptimeText = (u: number | null) =>
  u === null ? '—' : new Intl.NumberFormat(getLocale() === 'ar' ? 'ar-EG' : 'en-EG', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.floor(u * 10_000) / 10_000);

/**
 * 90 thin bars, oldest first (reading order: right-to-left in Arabic, so "today"
 * is always at the reading end). On phones only the last 45 days are shown.
 */
export function UptimeBars({ days, className }: { days: DayBar[]; className?: string }) {
  const { t } = useI18n();
  return (
    <div className={className}>
      <div className="flex h-8 items-stretch gap-[2px]" role="img" aria-label={t('status.barsLabel', { n: num(days.length) })}>
        {days.map((d, i) => (
          <span
            key={d.day}
            title={`${dateOnly(d.day)} · ${d.state === 'none' ? t('status.noData') : `${t(`status.state.${d.state}`)} · ${uptimeText(d.uptime)}`}`}
            className={cn('min-w-0 flex-1 rounded-[2px] transition-opacity hover:opacity-70', BAR[d.state], i < days.length - 45 && 'hidden sm:block')}
          />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-ink-400">
        <span className="hidden sm:inline">{t('status.daysAgo', { n: num(days.length) })}</span>
        <span className="sm:hidden">{t('status.daysAgo', { n: num(Math.min(45, days.length)) })}</span>
        <span>{t('status.today')}</span>
      </div>
    </div>
  );
}
