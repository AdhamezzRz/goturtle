import { useQuery } from '@tanstack/react-query';
import { Gift } from 'lucide-react';
import { api } from '@/lib/api';
import { money } from '@/lib/format';
import { useI18n } from '@/i18n';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { PageTop, Panel, SectionTitle } from '@/portals/hero/components/kit';
import type { MyReferrals } from '../api';
import { InviteList, InviteRules, InviteShare, InviteTotals } from '../referrals/InviteParts';
import '../i18n';

/** /hero/invite: "Invite a friend" with the hero's code, links, rules and progress. */
export default function HeroInvitePage() {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['hero', 'growth', 'referrals'], queryFn: () => api<MyReferrals>('/hero/referrals') });
  return (
    <div>
      <PageTop to="/hero/me" title={t('growth.invite.title')} />
      {q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <Skeleton className="h-96 rounded-2xl" /> : !q.data.enabled ? (
        <EmptyState icon={<Gift className="h-7 w-7" />} title={t('growth.invite.off')} description={t('growth.invite.offBody')} />
      ) : (
        <>
          <div className="relative overflow-hidden rounded-3xl bg-turtle-700 p-5 text-white shadow-pop">
            <Gift className="pointer-events-none absolute -bottom-6 -end-6 h-32 w-32 text-white/10" />
            <p className="text-sm font-semibold text-lime-300">{t('growth.invite.kicker')}</p>
            <p className="mt-1 font-display text-2xl font-bold leading-tight">{t('growth.invite.heroHeadline', { bonus: money(q.data.rules.heroBonusCents) })}</p>
            <p className="mt-1 text-sm text-white/80">{t('growth.invite.heroSub', { n: q.data.rules.heroDeliveries })}</p>
          </div>
          <Panel className="mt-3"><InviteShare data={q.data} audience="hero" /></Panel>
          <InviteTotals data={q.data} className="mt-3" />
          <SectionTitle>{t('growth.invite.how')}</SectionTitle>
          <Panel><InviteRules data={q.data} audience="hero" /></Panel>
          <SectionTitle count={q.data.referrals.length}>{t('growth.invite.yours')}</SectionTitle>
          <Panel className="py-1"><InviteList data={q.data} /></Panel>
        </>
      )}
    </div>
  );
}
