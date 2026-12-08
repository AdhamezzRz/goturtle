import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Gift } from 'lucide-react';
import { api } from '@/lib/api';
import { money } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Button, Card, Modal } from '@/components/ui';
import type { MyReferrals } from '../api';
import { InviteList, InviteRules, InviteShare, InviteTotals } from '../referrals/InviteParts';
import '../i18n';

/** Brand dashboard: "Refer a brand" with the share link and what the brand earned. Hidden while referrals are off. */
export function ReferBrandCard() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['brand', 'growth', 'referrals'], queryFn: () => api<MyReferrals>('/growth/referrals/mine'), staleTime: 60_000, retry: false });
  if (!q.data?.enabled) return null;
  const d = q.data;
  return (
    <Card className="overflow-hidden !p-0">
      <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="relative bg-turtle-700 p-5 text-white sm:p-6">
          <Gift className="pointer-events-none absolute -bottom-6 -end-6 h-32 w-32 text-white/10" />
          <p className="text-sm font-semibold text-lime-300">{t('growth.invite.brandKicker')}</p>
          <p className="mt-1 font-display text-2xl font-bold leading-tight">{t('growth.invite.brandHeadline', { bonus: money(d.rules.brandBonusCents) })}</p>
          <p className="mt-2 text-sm text-white/80">{t('growth.invite.brandSub', { n: d.rules.brandOrders })}</p>
          <InviteTotals data={d} className="mt-4 [&>div]:bg-white/10 [&_p]:!text-white" />
        </div>
        <div className="space-y-4 p-5 sm:p-6">
          <InviteShare data={d} audience="brand" />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
            <p className="text-xs text-ink-500">{t('growth.invite.paidBrand')}</p>
            <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{t('growth.invite.seeAll', { n: d.referrals.length })}</Button>
          </div>
        </div>
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title={t('growth.invite.brandTitle')}>
        <div className="space-y-4">
          <InviteRules data={d} audience="brand" />
          <InviteList data={d} />
        </div>
      </Modal>
    </Card>
  );
}
