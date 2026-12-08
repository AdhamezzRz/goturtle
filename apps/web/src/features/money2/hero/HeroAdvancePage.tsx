import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleDashed, HandCoins } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { dateOnly, dateTime, money, num } from '@/lib/format';
import { useOnline } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Button, ErrorState, Field, Input, ProgressBar, Skeleton, Textarea } from '@/components/ui';
import { OfflineBlock, PageTop, Panel, SectionTitle, Sheet, StickyBar, SuccessOverlay } from '@/portals/hero/components/kit';
import { Amount, egpToCents, Ltr, M2State } from '../ui';
import type { AdvanceEligibility, HeroAdvance, HeroAdvancesView } from '../types';
import '../i18n';

export default function HeroAdvancePage() {
  const { t } = useI18n();
  const online = useOnline();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['hero', 'money2', 'advances'], queryFn: () => api<HeroAdvancesView>('/hero/advances') });
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<HeroAdvance | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['hero', 'money2'] });
  const cancel = useMutation({
    mutationFn: (id: string) => api(`/hero/advances/${id}/cancel`, { method: 'POST' }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!q.data) return q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : <Skeleton className="h-72 rounded-3xl" />;
  const { eligibility: e, open: adv, history } = q.data;

  return (
    <div>
      <PageTop to="/hero/earnings" title={t('m2.adv.title')} />
      {adv ? <OpenAdvance a={adv} onCancel={() => cancel.mutate(adv.id)} cancelling={cancel.isPending} /> : <Eligibility e={e} />}

      {history.length > 0 && (
        <>
          <SectionTitle>{t('m2.adv.history')}</SectionTitle>
          <ul className="space-y-2">
            {history.map((h) => (
              <li key={h.id} className="flex items-center justify-between gap-3 rounded-2xl border border-ink-100 bg-white p-3 dark:border-ink-800 dark:bg-ink-900">
                <div className="min-w-0">
                  <Amount cents={h.amountCents} className="font-bold text-ink-900 dark:text-white" />
                  <p className="truncate text-xs text-ink-500"><Ltr className="font-mono">{h.code}</Ltr> · {dateOnly(h.createdAt)}</p>
                  {h.decisionNote && h.status === 'REJECTED' && <p className="text-xs text-red-600">{h.decisionNote}</p>}
                </div>
                <M2State value={h.status} />
              </li>
            ))}
          </ul>
        </>
      )}

      {!adv && (
        <StickyBar>
          {!online && <OfflineBlock className="mb-2" />}
          <Button size="xl" block className="shadow-pop" icon={<HandCoins className="h-6 w-6" />} disabled={!online || !e.eligible} onClick={() => setOpen(true)}>
            {e.eligible ? t('m2.adv.request') : t('m2.adv.notEligible')}
          </Button>
        </StickyBar>
      )}
      {open && <RequestSheet e={e} onClose={() => setOpen(false)} onDone={(a) => { setOpen(false); setSent(a); refresh(); }} />}
      <SuccessOverlay open={!!sent} title={t('m2.bal.doneTitle')} subtitle={t('m2.adv.requested')} continueLabel={t('m2.close')} autoMs={0} onContinue={() => setSent(null)} />
    </div>
  );
}

function Eligibility({ e }: { e: AdvanceEligibility }) {
  const { t } = useI18n();
  const checks = [
    { ok: e.tenureDays >= e.minTenureDays, label: t('m2.adv.check.tenure', { n: num(e.tenureDays), min: num(e.minTenureDays) }) },
    { ok: e.deliveries >= e.minDeliveries, label: t('m2.adv.check.deliveries', { n: num(e.deliveries), min: num(e.minDeliveries) }) },
  ];
  return (
    <>
      <Panel className="text-center">
        <p className="text-xs font-semibold text-ink-500">{t('m2.adv.limit')}</p>
        <Amount cents={e.limitCents} className={cn('font-display text-4xl font-extrabold', e.eligible ? 'text-turtle-700 dark:text-turtle-300' : 'text-ink-400')} />
        <p className="mx-auto mt-2 max-w-xs text-xs text-ink-500">{t('m2.adv.limitHow', { pct: num(e.multiplierPct), days: num(e.lookbackDays), max: money(e.maxCents) })}</p>
      </Panel>
      <div className="mt-3 rounded-2xl bg-turtle-50 p-4 text-sm text-turtle-900 ring-1 ring-turtle-100 dark:bg-turtle-950 dark:text-turtle-100 dark:ring-turtle-900">{t('m2.adv.repayHow', { pct: num(e.repaymentPct) })}</div>
      <ul className="mt-3 space-y-2">
        {checks.map((c) => (
          <li key={c.label} className="flex items-center gap-2 text-sm">
            {c.ok ? <CheckCircle2 className="h-5 w-5 text-turtle-600" /> : <CircleDashed className="h-5 w-5 text-ink-400" />}
            <span className={c.ok ? 'text-ink-800 dark:text-ink-100' : 'text-ink-500'}>{c.label}</span>
          </li>
        ))}
      </ul>
      {!e.eligible && e.reasons.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-2xl bg-amber-50 p-4 text-sm font-medium text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950 dark:text-amber-100 dark:ring-amber-900">
          {e.reasons.map((r) => <li key={r}>{t(`m2.reason.${r}`)}</li>)}
        </ul>
      )}
    </>
  );
}

function OpenAdvance({ a, onCancel, cancelling }: { a: HeroAdvance; onCancel: () => void; cancelling: boolean }) {
  const { t } = useI18n();
  const ratio = a.amountCents > 0 ? a.repaidCents / a.amountCents : 0;
  return (
    <>
      <Panel>
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink-600 dark:text-ink-300">{t('m2.adv.open')} · <Ltr className="font-mono">{a.code}</Ltr></p>
          <M2State value={a.status} />
        </div>
        {a.status === 'ACTIVE' ? (
          <>
            <p className="mt-3 text-xs font-semibold text-ink-500">{t('m2.adv.outstanding')}</p>
            <Amount cents={a.outstandingCents} className="font-display text-4xl font-extrabold text-ink-900 dark:text-white" />
            <ProgressBar value={ratio} className="mt-3" />
            <p className="mt-1 text-xs text-ink-500">{t('m2.adv.repaid')} <Amount cents={a.repaidCents} /> / <Amount cents={a.amountCents} /> · {t('m2.pct', { n: num(a.repaymentPct) })}</p>
          </>
        ) : (
          <>
            <Amount cents={a.amountCents} className="mt-3 block font-display text-4xl font-extrabold text-ink-900 dark:text-white" />
            <p className="mt-1 text-xs text-ink-500">{dateTime(a.createdAt)}</p>
            {a.status === 'REQUESTED' && <Button variant="outline" className="mt-3" loading={cancelling} onClick={onCancel}>{t('m2.adv.cancel')}</Button>}
          </>
        )}
      </Panel>
      {a.status === 'ACTIVE' && (
        <>
          <SectionTitle>{t('m2.adv.statement')}</SectionTitle>
          {!a.statement?.length ? (
            <p className="rounded-2xl bg-white p-6 text-center text-sm text-ink-500 shadow-card dark:bg-ink-900">{t('m2.adv.noRepayments')}</p>
          ) : (
            <ul className="divide-y divide-ink-100 overflow-hidden rounded-2xl border border-ink-100 bg-white dark:divide-ink-800 dark:border-ink-800 dark:bg-ink-900">
              {[...a.statement].reverse().map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink-800 dark:text-ink-100">{l.source === 'EARNING' ? t('m2.adv.source.EARNING', { tn: l.trackingNumber ?? '' }) : t(`m2.adv.source.${l.source}`)}</p>
                    <p className="text-xs text-ink-500">{dateTime(l.createdAt)}</p>
                  </div>
                  <div className="shrink-0 text-end">
                    <Amount cents={-l.amountCents} className="font-semibold text-turtle-700 dark:text-turtle-300" />
                    <p className="text-[11px] text-ink-400"><Amount cents={l.balanceAfterCents} /></p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function RequestSheet({ e, onClose, onDone }: { e: AdvanceEligibility; onClose: () => void; onDone: (a: HeroAdvance) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(String(e.limitCents / 100));
  const [reason, setReason] = useState('');
  const cents = egpToCents(text);
  const valid = cents !== null && cents >= e.minCents && cents <= e.limitCents;
  const send = useMutation({
    mutationFn: () => api<HeroAdvance>('/hero/advances', { method: 'POST', body: { amountCents: cents, reason: reason.trim() || undefined } }),
    onSuccess: onDone,
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Sheet
      open
      onClose={onClose}
      title={t('m2.adv.request')}
      subtitle={<>{t('m2.bal.upTo', { amount: money(e.limitCents) })} · {t('m2.bal.min', { amount: money(e.minCents) })}</>}
      footer={<Button size="xl" block className="mb-3" loading={send.isPending} disabled={!valid} onClick={() => send.mutate()}>{valid ? t('m2.adv.requestN', { amount: money(cents!) }) : t('m2.invalidAmount')}</Button>}
    >
      <div className="space-y-4">
        <div dir="ltr">
          <Input inputMode="decimal" aria-label={t('m2.amount')} className="h-14 text-center font-display text-3xl font-bold" value={text} onChange={(ev) => setText(ev.target.value)} invalid={!!text && !valid} trailing={<span className="text-sm font-semibold">{t('m2.egp')}</span>} />
        </div>
        <p className="text-sm text-ink-600 dark:text-ink-300">{t('m2.adv.repayHow', { pct: num(e.repaymentPct) })}</p>
        <Field label={t('m2.reason')}>{(id) => <Textarea id={id} rows={2} maxLength={500} placeholder={t('m2.adv.reasonPh')} value={reason} onChange={(ev) => setReason(ev.target.value)} />}</Field>
      </div>
    </Sheet>
  );
}
