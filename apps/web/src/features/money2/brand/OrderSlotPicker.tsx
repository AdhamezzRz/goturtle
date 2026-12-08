import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cairoToday } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button } from '@/components/ui';
import { useDayLabel, useSlotLabel } from '../ui';
import { SlotChooser } from '../SlotChooser';
import type { SlotAvailability, SlotBooking } from '../types';
import '../i18n';

/** Brand (or staff): book, change or remove the delivery window of one order. Hidden when windows are off or the zone has none. */
export function OrderSlotPicker({ orderId, className }: { orderId: string; className?: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const label = useSlotLabel();
  const dayLabel = useDayLabel();
  const avail = useQuery({ queryKey: ['m2', 'order-slots', orderId, 'avail'], queryFn: () => api<SlotAvailability>('/time-slots/availability', { query: { orderId } }), retry: false });
  const booking = useQuery({ queryKey: ['m2', 'order-slots', orderId, 'booking'], queryFn: () => api<{ booking: SlotBooking | null }>(`/time-slots/orders/${orderId}`), retry: false });
  const [pick, setPick] = useState<{ slotId: string; day: string } | null>(null);
  const [changing, setChanging] = useState(false);
  const invalidate = () => { void qc.invalidateQueries({ queryKey: ['m2', 'order-slots', orderId] }); void qc.invalidateQueries({ queryKey: ['brand'] }); };
  const book = useMutation({
    mutationFn: () => api(`/time-slots/orders/${orderId}`, { method: 'PUT', body: pick }),
    onSuccess: () => { toast.success(t('m2.pick.saved')); setChanging(false); setPick(null); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const clear = useMutation({
    mutationFn: () => api(`/time-slots/orders/${orderId}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success(t('m2.pick.removed')); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!avail.data?.enabled) return null;
  const b = booking.data?.booking ?? null;
  if (!b && !avail.data.days.length) return null;
  return (
    <div className={className ?? 'rounded-2xl border border-ink-100 p-4 text-start dark:border-ink-800'}>
      <p className="flex items-center gap-2 font-display font-bold text-ink-900 dark:text-white"><CalendarClock className="h-5 w-5 text-turtle-600" />{t('m2.pick.title')}</p>
      {b && !changing ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-turtle-800 dark:text-turtle-200">{t('m2.pick.booked', { day: dayLabel(b.day, cairoToday()), label: label(b) })}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" loading={clear.isPending} onClick={() => clear.mutate()}>{t('m2.pick.clear')}</Button>
            <Button size="sm" variant="outline" onClick={() => setChanging(true)}>{t('m2.pick.change')}</Button>
          </div>
        </div>
      ) : (
        <>
          <p className="mb-3 mt-1 text-xs text-ink-500">{t('m2.pick.hint')}</p>
          {avail.data.days.length ? <SlotChooser days={avail.data.days} value={pick} onChange={setPick} /> : <p className="text-sm text-ink-500">{t('m2.pick.none')}</p>}
          <div className="mt-3 flex justify-end gap-2">
            {changing && <Button size="sm" variant="ghost" onClick={() => setChanging(false)}>{t('m2.cancel')}</Button>}
            <Button size="sm" disabled={!pick} loading={book.isPending} onClick={() => book.mutate()}>{t('m2.pick.book')}</Button>
          </div>
        </>
      )}
    </div>
  );
}
