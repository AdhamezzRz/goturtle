import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownToLine, ChevronLeft, ChevronRight, HandCoins } from 'lucide-react';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { useI18n } from '@/i18n';
import { Amount } from '../ui';
import type { HeroAdvancesView, HeroBalance } from '../types';
import { heroBalanceKey } from './HeroBalancePage';
import '../i18n';

/** Two cards on the hero earnings page: cash out now, and the salary advance. */
export function HeroMoneyLinks() {
  const { t } = useI18n();
  const bal = useQuery({ queryKey: heroBalanceKey, queryFn: () => api<HeroBalance>('/hero/cashouts/balance'), staleTime: 30_000 });
  const adv = useQuery({ queryKey: ['hero', 'money2', 'advances'], queryFn: () => api<HeroAdvancesView>('/hero/advances'), staleTime: 30_000 });
  const open = adv.data?.open;
  return (
    <div className="mb-4 grid grid-cols-2 gap-2">
      <Card to="/hero/balance" icon={<ArrowDownToLine className="h-5 w-5" />} label={t('m2.hero.balanceLink')} hint={t('m2.hero.balanceHint')} value={<Amount cents={bal.data?.availableCents ?? 0} />} />
      <Card
        to="/hero/advance"
        icon={<HandCoins className="h-5 w-5" />}
        label={t('m2.hero.advanceLink')}
        hint={
          open?.status === 'ACTIVE' ? t('m2.hero.advanceOpen')
            : open ? t('m2.hero.advancePending')
              : adv.data?.eligibility.eligible ? t('m2.hero.advanceHint') : t('m2.adv.notEligible')
        }
        value={
          open?.status === 'ACTIVE' ? <Amount cents={open.outstandingCents} />
            : open ? <Amount cents={open.amountCents} />
              : adv.data?.eligibility.eligible ? <Amount cents={adv.data.eligibility.limitCents} /> : '—'
        }
      />
    </div>
  );
}

function Card({ to, icon, label, hint, value }: { to: string; icon: ReactNode; label: string; hint: string; value: ReactNode }) {
  const { dir } = useI18n();
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <Link to={to} className="flex min-h-[92px] flex-col justify-between rounded-2xl border border-ink-100 bg-white p-3 shadow-card active:scale-[.99] dark:border-ink-800 dark:bg-ink-900">
      <span className="flex items-center justify-between gap-2 text-turtle-700 dark:text-turtle-300">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-bold">{icon}<span className="truncate">{label}</span></span>
        <Chevron className="h-4 w-4 shrink-0 text-ink-400" />
      </span>
      <span>
        <span className="block text-lg font-bold text-ink-900 dark:text-white">{value}</span>
        <span className="block truncate text-[11px] text-ink-500">{hint}</span>
      </span>
    </Link>
  );
}
