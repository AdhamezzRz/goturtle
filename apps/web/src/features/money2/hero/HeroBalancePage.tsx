import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, CircleAlert, Plus, Star, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { cashoutFee, HeroPayoutMethodType, type HeroPayoutMethodType as MethodType } from '@goturtle/shared';
import { api, type Paginated } from '@/lib/api';
import { cn } from '@/lib/cn';
import { dateTime, money, num } from '@/lib/format';
import { useOnline } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Button, ErrorState, Field, Input, Skeleton } from '@/components/ui';
import { Chips, OfflineBlock, PageTop, Panel, SectionTitle, Sheet, StickyBar, SuccessOverlay } from '@/portals/hero/components/kit';
import { Amount, egpToCents, Ltr, M2State, METHOD_ICONS } from '../ui';
import type { Cashout, HeroBalance, PayoutMethod } from '../types';
import '../i18n';

export const heroBalanceKey = ['hero', 'money2', 'balance'] as const;

export default function HeroBalancePage() {
  const { t } = useI18n();
  const online = useOnline();
  const qc = useQueryClient();
  const bal = useQuery({ queryKey: heroBalanceKey, queryFn: () => api<HeroBalance>('/hero/cashouts/balance') });
  const list = useQuery({ queryKey: ['hero', 'money2', 'cashouts'], queryFn: () => api<Paginated<Cashout>>('/hero/cashouts', { query: { pageSize: 30 } }) });
  const [sheet, setSheet] = useState<'cashout' | 'method' | null>(null);
  const [done, setDone] = useState<Cashout | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['hero', 'money2'] });
    void qc.invalidateQueries({ queryKey: ['hero'] });
  };
  const cancel = useMutation({
    mutationFn: (id: string) => api<Cashout>(`/hero/cashouts/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => { toast.success(t('m2.bal.cancelled')); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!bal.data) return bal.isError ? <ErrorState error={bal.error} onRetry={() => bal.refetch()} /> : <Skeleton className="h-72 rounded-3xl" />;
  const b = bal.data;
  const canCash = b.rules.enabled && b.maxCashoutCents >= b.rules.minCents && b.methods.length > 0;

  return (
    <div>
      <PageTop to="/hero/earnings" title={t('m2.bal.title')} />
      <Panel className="text-center">
        <p className="text-xs font-semibold text-ink-500">{t('m2.bal.available')}</p>
        <Amount cents={b.availableCents} className="font-display text-4xl font-extrabold text-turtle-700 dark:text-turtle-300" />
        {b.inTransitCents > 0 && (
          <p className="mt-1 text-sm text-ink-500">{t('m2.bal.inTransit')} <Amount cents={b.inTransitCents} className="font-semibold text-ink-800 dark:text-ink-100" /></p>
        )}
        {b.dailyLimitCents > 0 && (
          <p className="mt-1 text-xs text-ink-500">{t('m2.bal.dailyLeft')} <Amount cents={b.dailyLeftCents} className="font-semibold" /></p>
        )}
        <details className="mt-4 rounded-2xl bg-ink-50 p-3 text-start text-sm dark:bg-ink-800/70">
          <summary className="flex min-h-[44px] cursor-pointer select-none items-center font-semibold text-ink-700 dark:text-ink-200">{t('m2.bal.howItWorks')}</summary>
          <dl className="mt-2 space-y-1.5">
            <Line label={t('m2.bal.payable')} cents={b.payableCents} />
            {b.heldCents > 0 && <Line label={t('m2.bal.held', { n: num(b.rules.holdHours) })} cents={-b.heldCents} />}
            {b.cashOwedCents > 0 && <Line label={t('m2.bal.cashOwed')} cents={-b.cashOwedCents} />}
            {b.reservedCents > 0 && <Line label={t('m2.bal.reserved')} cents={-b.reservedCents} />}
            <div className="border-t border-ink-200 pt-1.5 dark:border-ink-700"><Line label={t('m2.bal.available')} cents={b.availableCents} strong /></div>
          </dl>
        </details>
      </Panel>

      {!b.rules.enabled && <Alert>{t('m2.bal.disabled')}</Alert>}
      {b.rules.enabled && b.methods.length === 0 && <Alert>{t('m2.bal.addMethodFirst')}</Alert>}

      <SectionTitle action={<Button size="sm" variant="ghost" className="!h-11" icon={<Plus className="h-4 w-4" />} onClick={() => setSheet('method')}>{t('m2.bal.addMethod')}</Button>}>{t('m2.bal.methods')}</SectionTitle>
      <MethodList methods={b.methods} onChanged={refresh} />

      <SectionTitle>{t('m2.bal.history')}</SectionTitle>
      {!list.data ? (
        list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : <Skeleton className="h-24 rounded-2xl" />
      ) : list.data.data.length === 0 ? (
        <p className="rounded-2xl bg-white p-6 text-center text-sm text-ink-500 shadow-card dark:bg-ink-900">{t('m2.bal.noHistory')}</p>
      ) : (
        <ul className="space-y-2">
          {list.data.data.map((c) => (
            <li key={c.id} className="rounded-2xl border border-ink-100 bg-white p-3 dark:border-ink-800 dark:bg-ink-900">
              <div className="flex items-center justify-between gap-2">
                <Amount cents={c.amountCents} className="text-base font-bold text-ink-900 dark:text-white" />
                <M2State value={c.status} />
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-ink-500">
                {METHOD_ICONS[c.methodType]} <Ltr>{c.destination}</Ltr> · <Ltr className="font-mono">{c.code}</Ltr> · {dateTime(c.createdAt)}
              </p>
              {c.feeCents > 0 && <p className="text-xs text-ink-500">{t('m2.fee')} <Amount cents={c.feeCents} /> · {t('m2.net')} <Amount cents={c.netCents} className="font-semibold" /></p>}
              {c.failureReason && (c.status === 'FAILED' || c.status === 'REJECTED') && <p className="mt-1 text-xs font-medium text-red-600">{t('m2.bal.failedBecause', { reason: c.failureReason })}</p>}
              {c.status === 'REQUESTED' && (
                <Button size="sm" variant="outline" className="mt-2" loading={cancel.isPending && cancel.variables === c.id} disabled={!online} onClick={() => cancel.mutate(c.id)}>{t('m2.bal.cancelReq')}</Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <StickyBar>
        {!online && <OfflineBlock className="mb-2" />}
        <Button size="xl" block className="shadow-pop" icon={<ArrowDownToLine className="h-6 w-6" />} disabled={!online || !canCash} onClick={() => setSheet('cashout')}>
          {!b.rules.enabled ? t('m2.bal.disabled') : b.maxCashoutCents >= b.rules.minCents ? t('m2.bal.cashout') : t('m2.bal.nothing')}
        </Button>
      </StickyBar>

      {sheet === 'cashout' && <CashoutSheet balance={b} onClose={() => setSheet(null)} onDone={(c) => { setSheet(null); setDone(c); refresh(); }} />}
      {sheet === 'method' && <MethodSheet onClose={() => setSheet(null)} onDone={() => { setSheet(null); refresh(); }} />}
      <SuccessOverlay
        open={!!done}
        title={t('m2.bal.doneTitle')}
        subtitle={done ? `${t('m2.bal.doneHint', { amount: money(done.netCents), dest: done.destination, code: done.code })}\n${done.mode === 'INSTANT' ? t('m2.bal.instant') : t('m2.bal.batch')}` : ''}
        continueLabel={t('m2.close')}
        autoMs={0}
        onContinue={() => setDone(null)}
      />
    </div>
  );
}

function Line({ label, cents, strong }: { label: string; cents: number; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className={cn('text-ink-600 dark:text-ink-300', strong && 'font-semibold text-ink-900 dark:text-white')}>{label}</dt>
      <dd><Amount cents={cents} className={cn(strong ? 'font-bold' : 'font-medium', cents < 0 && 'text-red-600 dark:text-red-400')} /></dd>
    </div>
  );
}

function Alert({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-3 flex gap-3 rounded-2xl bg-amber-50 p-4 text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950 dark:text-amber-100 dark:ring-amber-900">
      <CircleAlert className="h-5 w-5 shrink-0" />
      <p className="text-sm font-semibold">{children}</p>
    </div>
  );
}

function MethodList({ methods, onChanged }: { methods: PayoutMethod[]; onChanged: () => void }) {
  const { t } = useI18n();
  const act = useMutation({
    mutationFn: ({ id, op }: { id: string; op: 'default' | 'delete' }) =>
      op === 'default' ? api(`/hero/cashouts/methods/${id}/default`, { method: 'POST' }) : api(`/hero/cashouts/methods/${id}`, { method: 'DELETE' }),
    onSuccess: () => onChanged(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!methods.length) return <p className="rounded-2xl bg-white p-6 text-center text-sm text-ink-500 shadow-card dark:bg-ink-900">{t('m2.bal.noMethods')}</p>;
  return (
    <ul className="divide-y divide-ink-100 overflow-hidden rounded-2xl border border-ink-100 bg-white dark:divide-ink-800 dark:border-ink-800 dark:bg-ink-900">
      {methods.map((m) => (
        <li key={m.id} className="flex items-center gap-3 px-3 py-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300">{METHOD_ICONS[m.type]}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-ink-900 dark:text-white">{m.label || t(`m2.method.${m.type}`)}{m.isDefault && <span className="ms-2 rounded-full bg-turtle-100 px-2 py-0.5 text-[11px] font-bold text-turtle-800 dark:bg-turtle-900 dark:text-turtle-200">{t('m2.bal.default')}</span>}</p>
            <p className="truncate text-xs text-ink-500"><Ltr>{m.destination}</Ltr>{m.bankName ? ` · ${m.bankName}` : ''}</p>
          </div>
          {!m.isDefault && (
            <button type="button" aria-label={t('m2.bal.makeDefault')} title={t('m2.bal.makeDefault')} onClick={() => act.mutate({ id: m.id, op: 'default' })} className="grid h-11 w-11 place-items-center rounded-full text-ink-400 hover:bg-ink-100 hover:text-turtle-700 dark:hover:bg-ink-800">
              <Star className="h-5 w-5" />
            </button>
          )}
          <button type="button" aria-label={t('m2.bal.removeMethod')} title={t('m2.bal.removeMethod')} onClick={() => act.mutate({ id: m.id, op: 'delete' })} className="grid h-11 w-11 place-items-center rounded-full text-ink-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950">
            <Trash2 className="h-5 w-5" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function CashoutSheet({ balance: b, onClose, onDone }: { balance: HeroBalance; onClose: () => void; onDone: (c: Cashout) => void }) {
  const { t } = useI18n();
  const def = b.methods.find((m) => m.isDefault) ?? b.methods[0];
  const [methodId, setMethodId] = useState(def?.id ?? '');
  const [text, setText] = useState(String(b.maxCashoutCents / 100));
  const key = useMemo(() => `co-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, []);
  const cents = egpToCents(text);
  const fee = cents ? cashoutFee(cents, { flatCents: b.rules.feeFlatCents, bp: b.rules.feeBp }) : 0;
  const valid = cents !== null && cents >= b.rules.minCents && cents <= b.maxCashoutCents;
  const send = useMutation({
    mutationFn: () => api<Cashout>('/hero/cashouts', { method: 'POST', body: { amountCents: cents, methodId, idempotencyKey: key } }),
    onSuccess: onDone,
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Sheet
      open
      onClose={onClose}
      title={t('m2.bal.sheetTitle')}
      subtitle={<>{t('m2.bal.upTo', { amount: money(b.maxCashoutCents) })} · {t('m2.bal.min', { amount: money(b.rules.minCents) })}</>}
      footer={
        <Button size="xl" block loading={send.isPending} disabled={!valid || !methodId} onClick={() => send.mutate()} className="mb-3">
          {valid ? t('m2.bal.confirm', { amount: money(cents!) }) : t('m2.invalidAmount')}
        </Button>
      }
    >
      <div className="space-y-4">
        <div dir="ltr" className="flex items-center gap-2">
          <Input inputMode="decimal" aria-label={t('m2.amount')} className="h-14 text-center font-display text-3xl font-bold" value={text} onChange={(e) => setText(e.target.value)} invalid={!!text && !valid} trailing={<span className="text-sm font-semibold">{t('m2.egp')}</span>} />
          <Button variant="outline" size="lg" onClick={() => setText(String(b.maxCashoutCents / 100))}>{t('m2.bal.max')}</Button>
        </div>
        {fee > 0 && cents !== null && (
          <p className="rounded-xl bg-ink-50 px-3 py-2 text-sm dark:bg-ink-800">
            {t('m2.fee')} <Amount cents={fee} /> · {t('m2.net')} <Amount cents={cents - fee} className="font-bold" />
          </p>
        )}
        <div>
          <p className="mb-2 text-sm font-semibold text-ink-700 dark:text-ink-200">{t('m2.bal.sendTo')}</p>
          <Chips value={methodId} onChange={setMethodId} options={b.methods.map((m) => ({ value: m.id, label: <span className="inline-flex items-center gap-1.5">{METHOD_ICONS[m.type]}<Ltr>{m.destination}</Ltr></span> }))} />
        </div>
        <p className="text-xs text-ink-500">{b.rules.mode === 'INSTANT' ? t('m2.bal.instant') : t('m2.bal.batch')}</p>
      </div>
    </Sheet>
  );
}

function MethodSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [type, setType] = useState<MethodType>('VODAFONE_CASH');
  const [f, setF] = useState({ walletPhone: '', instapayAddress: '', bankName: '', accountName: '', iban: '', label: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { type, label: f.label.trim() || undefined };
      if (type === 'VODAFONE_CASH' || type === 'WALLET') body.walletPhone = f.walletPhone.trim();
      if (type === 'INSTAPAY') body.instapayAddress = f.instapayAddress.trim();
      if (type === 'BANK') Object.assign(body, { bankName: f.bankName.trim(), accountName: f.accountName.trim(), iban: f.iban.replace(/\s/g, '') });
      return api('/hero/cashouts/methods', { method: 'POST', body });
    },
    onSuccess: () => { toast.success(t('m2.bal.methodAdded')); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ready = type === 'BANK' ? !!(f.bankName && f.accountName && f.iban) : type === 'INSTAPAY' ? !!f.instapayAddress : f.walletPhone.replace(/\D/g, '').length >= 11;
  return (
    <Sheet open onClose={onClose} title={t('m2.bal.methodTitle')} footer={<Button size="xl" block className="mb-3" loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>{t('m2.save')}</Button>}>
      <div className="space-y-4">
        <Chips value={type} onChange={setType} options={Object.values(HeroPayoutMethodType).map((m) => ({ value: m, label: <span className="inline-flex items-center gap-1.5">{METHOD_ICONS[m]}{t(`m2.method.${m}`)}</span> }))} />
        {(type === 'VODAFONE_CASH' || type === 'WALLET') && (
          <Field label={t('m2.bal.walletPhone')}>{(id) => <Input id={id} inputMode="tel" dir="ltr" placeholder="010…" value={f.walletPhone} onChange={set('walletPhone')} maxLength={20} />}</Field>
        )}
        {type === 'INSTAPAY' && <Field label={t('m2.bal.instapayAddress')}>{(id) => <Input id={id} dir="ltr" placeholder="name@instapay" value={f.instapayAddress} onChange={set('instapayAddress')} maxLength={120} />}</Field>}
        {type === 'BANK' && (
          <>
            <Field label={t('m2.bal.bankName')}>{(id) => <Input id={id} value={f.bankName} onChange={set('bankName')} maxLength={120} />}</Field>
            <Field label={t('m2.bal.accountName')}>{(id) => <Input id={id} value={f.accountName} onChange={set('accountName')} maxLength={150} />}</Field>
            <Field label={t('m2.bal.iban')}>{(id) => <Input id={id} dir="ltr" className="font-mono" placeholder="EG…" value={f.iban} onChange={set('iban')} maxLength={45} />}</Field>
          </>
        )}
        <Field label={t('m2.bal.label')}>{(id) => <Input id={id} value={f.label} onChange={set('label')} maxLength={80} />}</Field>
      </div>
    </Sheet>
  );
}
