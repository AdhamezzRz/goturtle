import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cairoToday, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button } from '@/components/ui';
import { useDayLabel, useSlotLabel } from '../ui';
import { SlotChooser } from '../SlotChooser';
import type { CustomerSlots } from '../types';
import '../i18n';

/** Tracking page (verified recipient): see the booked window and pick or change it. */
export function TrackingSlotCard({ tn }: { tn: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const label = useSlotLabel();
  const dayLabel = useDayLabel();
  const q = useQuery({ queryKey: ['m2', 'track-slots', tn], queryFn: () => api<CustomerSlots>(`/track/${tn}/slots`, { auth: 'customer' }), retry: false });
  const [pick, setPick] = useState<{ slotId: string; day: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const book = useMutation({
    mutationFn: () => api<CustomerSlots>(`/track/${tn}/slot`, { method: 'POST', auth: 'customer', body: pick }),
    onSuccess: (r) => { toast.success(t('m2.pick.saved')); qc.setQueryData(['m2', 'track-slots', tn], r); setEditing(false); setPick(null); void qc.invalidateQueries({ queryKey: ['track'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = q.data;
  if (!d?.enabled) return null;
  if (!d.booking && (!d.canChange || !d.days.length)) return null;
  const choosing = d.canChange && (editing || !d.booking);
  return (
    <section className="rounded-3xl border border-ink-100 bg-white p-5 shadow-card dark:border-ink-800 dark:bg-ink-900">
      <h2 className="flex items-center gap-2 font-display text-lg font-bold text-ink-900 dark:text-white"><CalendarClock className="h-5 w-5 text-turtle-600" />{d.booking ? t('m2.pick.title') : t('m2.pick.custTitle')}</h2>
      {d.booking && !choosing && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-base font-semibold text-turtle-800 dark:text-turtle-200">{dayLabel(d.booking.day, cairoToday())} · {label(d.booking)}</p>
          {d.canChange && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{t('m2.pick.change')}</Button>}
        </div>
      )}
      {d.booking && !d.canChange && <p className="mt-1 text-xs text-ink-500">{t('m2.pick.noChanges')}</p>}
      {choosing && (
        <>
          <p className="mb-3 mt-1 text-sm text-ink-500">{t('m2.pick.custHint')}</p>
          <SlotChooser days={d.days} value={pick} onChange={setPick} />
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-ink-500">{t('m2.pick.changesLeft', { n: num(d.changesLeft) })}</span>
            <div className="flex gap-2">
              {editing && <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>{t('m2.cancel')}</Button>}
              <Button disabled={!pick} loading={book.isPending} onClick={() => book.mutate()}>{t('m2.pick.book')}</Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
