import { useQuery } from '@tanstack/react-query';
import { MessageSquareQuote } from 'lucide-react';
import { api } from '@/lib/api';
import { useI18n } from '@/i18n';
import { PreferenceChips } from '../shared';
import type { HeroPreferences } from '../types';
import '../i18n';

/** Hero stop screen (v1.2 customer): what the customer asked for at the door, in big readable chips. */
export function HeroPreferencesBanner({ orderId }: { orderId: string }) {
  const { t } = useI18n();
  const q = useQuery({
    queryKey: ['hero', 'prefs', orderId],
    queryFn: () => api<HeroPreferences>(`/hero/orders/${orderId}/delivery-preferences`),
    staleTime: 60_000,
    retry: false,
  });
  const p = q.data?.preferences;
  if (!p || !q.data) return null;
  return (
    <section className="mt-3 rounded-2xl bg-turtle-700 p-4 text-white shadow-card ring-1 ring-turtle-800 dark:bg-turtle-900 dark:ring-turtle-800" aria-label={t('cx.prefs.heroTitle')}>
      <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-lime-300">
        <MessageSquareQuote className="h-4 w-4" />
        {t('cx.prefs.heroTitle')}
      </p>
      <div className="[&_li]:bg-white/10 [&_li]:text-white [&_li]:ring-0 dark:[&_li]:bg-white/10">
        <PreferenceChips p={p} windows={q.data.windows} size="lg" />
      </div>
    </section>
  );
}
