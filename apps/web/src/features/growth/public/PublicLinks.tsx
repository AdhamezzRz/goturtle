import { Link } from 'react-router-dom';
import { Bike, Calculator, Store } from 'lucide-react';
import { useI18n } from '@/i18n';
import '../i18n';

/** Small links under the sign-in form: apply as a brand / hero, or check an application. */
export function LoginGrowthLinks() {
  const { t } = useI18n();
  return (
    <div className="mt-6 rounded-2xl border border-ink-100 p-4 text-sm dark:border-ink-800">
      <p className="font-semibold text-ink-800 dark:text-ink-100">{t('growth.links.new')}</p>
      <div className="mt-2 grid gap-1.5">
        <Link to="/signup" className="flex items-center gap-2 font-medium text-turtle-700 hover:underline dark:text-lime-300"><Store className="h-4 w-4" />{t('growth.links.signup')}</Link>
        <Link to="/join" className="flex items-center gap-2 font-medium text-turtle-700 hover:underline dark:text-lime-300"><Bike className="h-4 w-4" />{t('growth.links.join')}</Link>
      </div>
      <p className="mt-3 text-xs text-ink-500">
        {t('growth.links.applied')} <Link to="/signup/status" className="font-semibold hover:underline">{t('growth.links.brandStatus')}</Link> · <Link to="/join/status" className="font-semibold hover:underline">{t('growth.links.heroStatus')}</Link>
      </p>
    </div>
  );
}

/** Pricing link for the landing page header. */
export function LandingPricingLink({ className }: { className?: string }) {
  const { t } = useI18n();
  return (
    <Link to="/pricing" className={className ?? 'inline-flex items-center gap-1.5 hover:text-turtle-700 dark:hover:text-lime-300'}>
      <Calculator className="h-4 w-4" />{t('growth.nav.pricing')}
    </Link>
  );
}
