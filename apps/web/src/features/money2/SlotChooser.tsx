import { useState } from 'react';
import { cn } from '@/lib/cn';
import { cairoToday, num } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Amount, useDayLabel, useSlotLabel } from './ui';
import type { SlotDayOptions } from './types';
import './i18n';

/** Day tabs + window buttons; used by the brand order page and the recipient tracking page. */
export function SlotChooser({ days, value, onChange, showPrice = true }: { days: SlotDayOptions[]; value: { slotId: string; day: string } | null; onChange: (v: { slotId: string; day: string }) => void; showPrice?: boolean }) {
  const { t } = useI18n();
  const label = useSlotLabel();
  const dayLabel = useDayLabel();
  const today = cairoToday();
  const firstOpen = days.find((d) => d.slots.some((s) => s.open))?.day ?? days[0]?.day ?? '';
  const [day, setDay] = useState(value?.day ?? firstOpen);
  const current = days.find((d) => d.day === day) ?? days[0];
  if (!current) return null;
  return (
    <div>
      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-2" role="tablist">
        {days.map((d) => {
          const open = d.slots.some((s) => s.open);
          return (
            <button
              key={d.day}
              type="button"
              role="tab"
              aria-selected={d.day === current.day}
              onClick={() => setDay(d.day)}
              className={cn(
                'shrink-0 rounded-full px-3.5 py-2 text-sm font-semibold ring-1 ring-inset transition',
                d.day === current.day ? 'bg-turtle-600 text-white ring-turtle-600' : 'bg-white text-ink-700 ring-ink-200 hover:bg-ink-50 dark:bg-ink-900 dark:text-ink-200 dark:ring-ink-700',
                !open && d.day !== current.day && 'opacity-50',
              )}
            >
              {dayLabel(d.day, today)}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-2">
        {current.slots.map((s) => {
          const selected = value?.slotId === s.slotId && value.day === current.day;
          return (
            <button
              key={s.slotId}
              type="button"
              disabled={!s.open && !selected}
              aria-pressed={selected}
              onClick={() => onChange({ slotId: s.slotId, day: current.day })}
              className={cn(
                'flex min-h-[56px] items-center justify-between gap-2 rounded-xl px-3 py-2 text-start ring-1 ring-inset transition',
                selected ? 'bg-turtle-50 ring-2 ring-turtle-600 dark:bg-turtle-950' : s.open ? 'bg-white ring-ink-200 hover:ring-turtle-400 dark:bg-ink-900 dark:ring-ink-700' : 'cursor-not-allowed bg-ink-50 text-ink-400 ring-ink-100 dark:bg-ink-800/50 dark:ring-ink-800',
              )}
            >
              <span className="min-w-0">
                <span className="block font-semibold text-ink-900 dark:text-white">{label(s)}</span>
                <span className="block text-xs text-ink-500">{s.open ? t('m2.pick.left', { n: num(s.remaining) }) : t(`m2.slot.reason.${s.reason ?? 'FULL'}`)}</span>
              </span>
              {showPrice && <span className="shrink-0 text-sm font-semibold">{s.priceCents ? <Amount cents={s.priceCents} /> : <span className="text-turtle-700 dark:text-turtle-300">{t('m2.slot.free')}</span>}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
