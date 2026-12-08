import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Gift, GraduationCap } from 'lucide-react';
import { useI18n } from '@/i18n';
import '../i18n';

/** Two rows on the hero "Me" page: training and invite a friend. */
export function HeroGrowthLinks() {
  const { t, dir } = useI18n();
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const row = 'flex items-center gap-3 rounded-2xl border border-ink-100 bg-white p-3 shadow-card active:scale-[.99] dark:border-ink-800 dark:bg-ink-900';
  return (
    <div className="mt-3 grid gap-2 sm:grid-cols-2">
      <Link to="/hero/invite" className={row}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-lime-300 text-turtle-900"><Gift className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-bold text-ink-900 dark:text-white">{t('growth.invite.title')}</span>
          <span className="block truncate text-xs text-ink-500">{t('growth.hero.inviteHint')}</span>
        </span>
        <Chevron className="h-5 w-5 shrink-0 text-ink-400" />
      </Link>
      <Link to="/hero/training" className={row}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300"><GraduationCap className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-bold text-ink-900 dark:text-white">{t('growth.train.title')}</span>
          <span className="block truncate text-xs text-ink-500">{t('growth.hero.trainingHint')}</span>
        </span>
        <Chevron className="h-5 w-5 shrink-0 text-ink-400" />
      </Link>
    </div>
  );
}
