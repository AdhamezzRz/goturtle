import { Bike, Gift, Store } from 'lucide-react';
import { Badge, ProgressBar, type BadgeTone } from '@/components/ui';
import { cn } from '@/lib/cn';
import { ago, money, num } from '@/lib/format';
import { useI18n } from '@/i18n';
import type { MyReferrals, ReferralStatus } from '../api';
import { CopyLink, WhatsAppShare } from '../ui';
import '../i18n';

const TONE: Record<ReferralStatus, BadgeTone> = { PENDING: 'warning', JOINED: 'info', PAID: 'success', VOID: 'neutral' };

/** The invite code, share links and the WhatsApp button. */
export function InviteShare({ data, audience }: { data: MyReferrals; audience: 'hero' | 'brand' }) {
  const { t } = useI18n();
  const heroMsg = t('growth.invite.heroMsg', { link: data.links.hero });
  const brandMsg = t('growth.invite.brandMsg', { link: data.links.brand });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <p className="text-xs font-semibold text-ink-500">{t('growth.invite.yourCode')}</p>
          <p className="ltr font-mono text-2xl font-bold tracking-widest text-ink-900 dark:text-white">{data.code}</p>
        </div>
      </div>
      {audience === 'hero' ? (
        <>
          <CopyLink value={data.links.hero} label={t('growth.invite.heroLink')} />
          <CopyLink value={data.links.brand} label={t('growth.invite.brandLink')} />
          <div className="grid gap-2 sm:grid-cols-2">
            <WhatsAppShare text={heroMsg} label={t('growth.invite.shareHero')} />
            <WhatsAppShare text={brandMsg} label={t('growth.invite.shareBrand')} className="!bg-ink-900 hover:!bg-ink-800 dark:!bg-ink-700" />
          </div>
        </>
      ) : (
        <>
          <CopyLink value={data.links.brand} label={t('growth.invite.brandLink')} />
          <WhatsAppShare text={brandMsg} label={t('growth.invite.shareBrand')} className="w-full sm:w-auto" />
        </>
      )}
    </div>
  );
}

/** "How it works" lines from the live settings. */
export function InviteRules({ data, audience }: { data: MyReferrals; audience: 'hero' | 'brand' }) {
  const { t } = useI18n();
  const r = data.rules;
  return (
    <ul className="space-y-2 text-sm text-ink-600 dark:text-ink-300">
      {audience === 'hero' && (
        <li className="flex gap-2"><Bike className="mt-0.5 h-4 w-4 shrink-0 text-turtle-600" />{t('growth.invite.ruleHero', { bonus: money(r.heroBonusCents), n: num(r.heroDeliveries) })}</li>
      )}
      <li className="flex gap-2"><Store className="mt-0.5 h-4 w-4 shrink-0 text-turtle-600" />{t('growth.invite.ruleBrand', { bonus: money(r.brandBonusCents), n: num(r.brandOrders) })}</li>
      <li className="flex gap-2"><Gift className="mt-0.5 h-4 w-4 shrink-0 text-turtle-600" />{audience === 'hero' ? t('growth.invite.paidHero') : t('growth.invite.paidBrand')}</li>
    </ul>
  );
}

export function InviteTotals({ data, className }: { data: MyReferrals; className?: string }) {
  const { t } = useI18n();
  const items = [
    { label: t('growth.invite.invited'), value: num(data.totals.invited) },
    { label: t('growth.invite.joined'), value: num(data.totals.joined) },
    { label: t('growth.invite.earned'), value: money(data.totals.earnedCents) },
  ];
  return (
    <div className={cn('grid grid-cols-3 gap-2 text-center', className)}>
      {items.map((i) => (
        <div key={i.label} className="min-w-0 rounded-2xl bg-ink-50 p-3 dark:bg-ink-800/60">
          <p className="truncate text-[11px] font-semibold text-ink-500">{i.label}</p>
          <p className="mt-0.5 truncate font-display text-lg font-bold text-ink-900 dark:text-white">{i.value}</p>
        </div>
      ))}
    </div>
  );
}

export function InviteList({ data, limit }: { data: MyReferrals; limit?: number }) {
  const { t } = useI18n();
  const rows = limit ? data.referrals.slice(0, limit) : data.referrals;
  if (!rows.length) return <p className="py-4 text-center text-sm text-ink-500">{t('growth.invite.none')}</p>;
  return (
    <ul className="divide-y divide-ink-100 dark:divide-ink-800">
      {rows.map((r) => (
        <li key={r.id} className="flex items-center gap-3 py-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300">{r.refereeType === 'BRAND' ? <Store className="h-4 w-4" /> : <Bike className="h-4 w-4" />}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-sm font-semibold text-ink-900 dark:text-white">{r.refereeName}</p>
              <Badge tone={TONE[r.status]} dot>{t(`growth.refStatus.${r.status}`)}</Badge>
            </div>
            {r.status === 'JOINED' ? (
              <div className="mt-1.5 flex items-center gap-2">
                <ProgressBar value={Math.min(100, (r.progressCount / Math.max(1, r.targetCount)) * 100)} className="flex-1" />
                <span className="ltr shrink-0 text-xs text-ink-500">{num(r.progressCount)}/{num(r.targetCount)}</span>
              </div>
            ) : (
              <p className="mt-0.5 text-xs text-ink-500">
                {r.status === 'PAID' ? t('growth.invite.paidOn', { amount: money(r.bonusCents), ago: ago(r.paidAt) }) : r.status === 'PENDING' ? t('growth.invite.waiting', { ago: ago(r.createdAt) }) : t('growth.invite.void')}
              </p>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
