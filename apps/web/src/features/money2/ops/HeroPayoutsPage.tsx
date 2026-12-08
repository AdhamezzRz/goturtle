import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, CheckCircle2, Download, FileSpreadsheet, HandCoins, Landmark, Send, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { HeroPayoutMethodType, type CashoutStatus, type HeroAdvanceStatus } from '@goturtle/shared';
import { api, download, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dateOnly, dateTime, num } from '@/lib/format';
import { useDebounced, useQueryState } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Checkbox, DataTable, DescriptionList, Drawer, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Tabs, type Column } from '@/components/ui';
import { FilterBar, FilterField, ReasonDialog, RequirePermission, Stat, StatGrid } from '@/portals/ops/components/opsb';
import { Amount, egpToCents, Ltr, M2State, METHOD_ICONS } from '../ui';
import type { AdvanceEligibility, Cashout, CashoutBatch, HeroAdvance, StatusTotals } from '../types';
import '../i18n';

type Tab = 'cashouts' | 'batches' | 'advances';
const CASHOUT_STATUSES: Array<CashoutStatus | 'ALL'> = ['REQUESTED', 'APPROVED', 'EXPORTED', 'PAID', 'FAILED', 'REJECTED', 'CANCELLED', 'ALL'];
const ADVANCE_STATUSES: Array<HeroAdvanceStatus | 'ALL'> = ['REQUESTED', 'ACTIVE', 'REPAID', 'REJECTED', 'CANCELLED', 'ALL'];

export default function HeroPayoutsPage() {
  return (
    <RequirePermission permission="finance.read">
      <Inner />
    </RequirePermission>
  );
}

function Inner() {
  const { t } = useI18n();
  const [f, setF] = useQueryState({ tab: 'cashouts', status: 'REQUESTED', methodType: '', q: '', page: '1', id: '' });
  const tab = (['cashouts', 'batches', 'advances'].includes(f.tab) ? f.tab : 'cashouts') as Tab;
  const totals = useQuery({ queryKey: ['m2', 'cashouts', 'totals'], queryFn: () => api<Paginated<Cashout> & { totals: StatusTotals }>('/hero-payouts/cashouts', { query: { pageSize: 1 } }) });
  const tt = (s: string) => totals.data?.totals[s] ?? { count: 0, amountCents: 0, netCents: 0 };
  return (
    <div>
      <PageHeader title={t('m2.pay.title')} subtitle={t('m2.pay.subtitle')} />
      <StatGrid cols={4} className="mb-5">
        <Stat icon={<HandCoins />} tone="sand" label={t('m2.pay.toApprove')} value={num(tt('REQUESTED').count)} hint={<Amount cents={tt('REQUESTED').amountCents} />} loading={totals.isLoading} onClick={() => setF({ tab: 'cashouts', status: 'REQUESTED', page: '1' })} active={tab === 'cashouts' && f.status === 'REQUESTED'} />
        <Stat icon={<Send />} tone="violet" label={t('m2.pay.toExport')} value={num(tt('APPROVED').count)} hint={<Amount cents={tt('APPROVED').netCents} />} loading={totals.isLoading} onClick={() => setF({ tab: 'cashouts', status: 'APPROVED', page: '1' })} active={tab === 'cashouts' && f.status === 'APPROVED'} />
        <Stat icon={<Landmark />} tone="sky" label={t('m2.pay.inBank')} value={num(tt('EXPORTED').count)} hint={<Amount cents={tt('EXPORTED').netCents} />} loading={totals.isLoading} onClick={() => setF({ tab: 'cashouts', status: 'EXPORTED', page: '1' })} active={tab === 'cashouts' && f.status === 'EXPORTED'} />
        <Stat icon={<Banknote />} label={t('m2.pay.paid')} value={num(tt('PAID').count)} hint={<Amount cents={tt('PAID').netCents} />} loading={totals.isLoading} onClick={() => setF({ tab: 'cashouts', status: 'PAID', page: '1' })} active={tab === 'cashouts' && f.status === 'PAID'} />
      </StatGrid>
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(v) => setF({ tab: v, status: v === 'batches' ? '' : 'REQUESTED', page: '1', id: '' })}
        tabs={[
          { value: 'cashouts', label: t('m2.pay.tab.cashouts') },
          { value: 'batches', label: t('m2.pay.tab.batches') },
          { value: 'advances', label: t('m2.pay.tab.advances') },
        ]}
      />
      {tab === 'cashouts' && <Cashouts f={f} setF={setF} />}
      {tab === 'batches' && <Batches />}
      {tab === 'advances' && <Advances f={f} setF={setF} />}
    </div>
  );
}

type F = { tab: string; status: string; methodType: string; q: string; page: string; id: string };
type SetF = (p: Partial<F>) => void;

function useInvalidate() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: ['m2'] });
}

// ---------------------------------------------------------------- cash-outs

function Cashouts({ f, setF }: { f: F; setF: SetF }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const q = useDebounced(f.q, 300);
  const list = useQuery({
    queryKey: ['m2', 'cashouts', f.status, f.methodType, q, f.page],
    queryFn: () => api<Paginated<Cashout> & { totals: StatusTotals }>('/hero-payouts/cashouts', { query: { status: f.status === 'ALL' ? undefined : f.status, methodType: f.methodType || undefined, q: q || undefined, page: f.page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const [exportOpen, setExportOpen] = useState(false);
  const selected = f.id ? list.data?.data.find((c) => c.id === f.id) ?? null : null;
  const columns: Column<Cashout>[] = [
    { key: 'code', header: t('m2.code'), cell: (c) => <div><Ltr className="font-mono text-xs font-semibold">{c.code}</Ltr><p className="text-xs text-ink-500">{dateTime(c.createdAt)}</p></div> },
    { key: 'hero', header: t('m2.hero'), cell: (c) => <div className="min-w-0"><p className="truncate font-medium">{c.courier?.name ?? '—'}</p><Ltr className="text-xs text-ink-500">{c.courier?.code}</Ltr></div> },
    { key: 'method', header: t('m2.pay.destination'), hideBelow: 'md', cell: (c) => <span className="inline-flex items-center gap-1.5 text-sm">{METHOD_ICONS[c.methodType]}<Ltr>{c.destination}</Ltr></span> },
    { key: 'amount', header: t('m2.amount'), align: 'end', cell: (c) => <Amount cents={c.amountCents} className="font-semibold" /> },
    { key: 'net', header: t('m2.net'), align: 'end', hideBelow: 'lg', cell: (c) => <Amount cents={c.netCents} /> },
    { key: 'batch', header: t('m2.pay.batch'), hideBelow: 'xl', cell: (c) => (c.batchCode ? <Ltr className="font-mono text-xs">{c.batchCode}</Ltr> : <span className="text-ink-300">—</span>) },
    { key: 'status', header: t('m2.status'), cell: (c) => <M2State value={c.status} /> },
  ];
  return (
    <>
      <Tabs className="mb-3" value={f.status || 'ALL'} onChange={(v) => setF({ status: v, page: '1' })} tabs={CASHOUT_STATUSES.map((s) => ({ value: s, label: s === 'ALL' ? t('m2.all') : t(`m2.state.${s}`) }))} />
      <FilterBar
        search={<Input value={f.q} onChange={(e) => setF({ q: e.target.value, page: '1' })} placeholder={t('m2.pay.searchPh')} aria-label={t('m2.pay.searchPh')} />}
        activeCount={f.methodType ? 1 : 0}
        onClear={() => setF({ methodType: '' })}
        actions={can('payouts.manage') ? <Button icon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => setExportOpen(true)}>{t('m2.pay.export')}</Button> : null}
      >
        <FilterField label={t('m2.pay.method')}>
          <Select value={f.methodType} onChange={(e) => setF({ methodType: e.target.value, page: '1' })} placeholder={t('m2.all')} options={Object.values(HeroPayoutMethodType).map((m) => ({ value: m, label: t(`m2.method.${m}`) }))} aria-label={t('m2.pay.method')} />
        </FilterField>
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(c) => c.id}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        onRowClick={(c) => setF({ id: c.id })}
        empty={<EmptyState icon={<Banknote className="h-7 w-7" />} title={t('m2.pay.noCashouts')} />}
        mobileCard={(c) => (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Ltr className="font-mono text-xs font-semibold">{c.code}</Ltr><M2State value={c.status} /></div>
            <div className="flex items-center justify-between gap-2"><span className="truncate font-semibold">{c.courier?.name}</span><Amount cents={c.amountCents} className="font-semibold" /></div>
            <p className="flex items-center gap-1.5 text-xs text-ink-500">{METHOD_ICONS[c.methodType]}<Ltr>{c.destination}</Ltr></p>
          </div>
        )}
        footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : null}
      />
      <CashoutDrawer c={selected} onClose={() => setF({ id: '' })} />
      {exportOpen && <ExportModal onClose={() => setExportOpen(false)} />}
    </>
  );
}

function CashoutDrawer({ c, onClose }: { c: Cashout | null; onClose: () => void }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const invalidate = useInvalidate();
  const [dialog, setDialog] = useState<'reject' | 'fail' | 'pay' | null>(null);
  const [ref, setRef] = useState('');
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api<Cashout>(`/hero-payouts/cashouts/${c!.id}/${path}`, { method: 'POST', body: body ?? {} }),
    onSuccess: (r) => { toast.success(t(`m2.state.${r.status}`)); setDialog(null); setRef(''); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const manage = can('payouts.manage');
  return (
    <Drawer
      open={!!c}
      onClose={onClose}
      title={c ? <span className="flex items-center gap-2"><Ltr className="font-mono">{c.code}</Ltr><M2State value={c.status} /></span> : ''}
      footer={
        c && manage && ['REQUESTED', 'APPROVED', 'EXPORTED'].includes(c.status) ? (
          <div className="flex flex-wrap justify-end gap-2">
            {c.status === 'REQUESTED' && <Button variant="outline" className="text-red-600" icon={<XCircle className="h-4 w-4" />} onClick={() => setDialog('reject')}>{t('m2.pay.reject')}</Button>}
            {c.status !== 'REQUESTED' && <Button variant="outline" className="text-red-600" icon={<XCircle className="h-4 w-4" />} onClick={() => setDialog('fail')}>{t('m2.pay.markFailed')}</Button>}
            {c.status === 'REQUESTED' && <Button icon={<CheckCircle2 className="h-4 w-4" />} loading={act.isPending} onClick={() => act.mutate({ path: 'approve' })}>{t('m2.pay.approve')}</Button>}
            {c.status !== 'REQUESTED' && <Button icon={<Banknote className="h-4 w-4" />} onClick={() => setDialog('pay')}>{t('m2.pay.markPaid')}</Button>}
          </div>
        ) : null
      }
    >
      {c && (
        <div className="space-y-5">
          <div className="rounded-2xl bg-ink-50 p-4 text-center dark:bg-ink-800/60">
            <p className="text-xs font-semibold text-ink-500">{t('m2.net')}</p>
            <p className="font-display text-3xl font-bold text-ink-900 dark:text-white"><Amount cents={c.netCents} /></p>
            <p className="text-xs text-ink-500">{t('m2.amount')} <Amount cents={c.amountCents} /> · {t('m2.fee')} <Amount cents={c.feeCents} /></p>
          </div>
          <DescriptionList
            items={[
              { label: t('m2.hero'), value: c.courier ? <span>{c.courier.name} · <Ltr>{c.courier.code}</Ltr></span> : '—' },
              { label: t('m2.pay.method'), value: <span className="inline-flex items-center gap-1.5">{METHOD_ICONS[c.methodType]}{t(`m2.method.${c.methodType}`)}</span> },
              { label: t('m2.pay.destination'), value: <span><Ltr className="font-mono">{c.destination}</Ltr>{c.accountName && <span className="block text-xs text-ink-500">{c.accountName}{c.bankName ? ` · ${c.bankName}` : ''}</span>}</span>, full: true },
              { label: t('m2.pay.requestedAt'), value: dateTime(c.createdAt) },
              ...(c.batchCode ? [{ label: t('m2.pay.batch'), value: <Ltr className="font-mono">{c.batchCode}</Ltr> }] : []),
              ...(c.paidAt ? [{ label: t('m2.pay.paidAt'), value: dateTime(c.paidAt) }] : []),
              ...(c.paymentReference ? [{ label: t('m2.reference'), value: <Ltr className="font-mono">{c.paymentReference}</Ltr> }] : []),
              ...(c.failureReason ? [{ label: t('m2.reason'), value: c.failureReason, full: true }] : []),
            ]}
          />
          {c.courierId && <HeroBalanceBox courierId={c.courierId} />}
        </div>
      )}
      <ReasonDialog open={dialog === 'reject'} onClose={() => setDialog(null)} title={t('m2.pay.reject')} danger loading={act.isPending} confirmLabel={t('m2.pay.reject')} onConfirm={(reason) => act.mutate({ path: 'reject', body: { reason } })} />
      <ReasonDialog open={dialog === 'fail'} onClose={() => setDialog(null)} title={t('m2.pay.markFailed')} danger loading={act.isPending} confirmLabel={t('m2.pay.markFailed')} onConfirm={(reason) => act.mutate({ path: 'fail', body: { reason } })} />
      <Modal
        open={dialog === 'pay'}
        onClose={() => setDialog(null)}
        size="sm"
        title={t('m2.pay.markPaid')}
        footer={<><Button variant="outline" onClick={() => setDialog(null)}>{t('m2.cancel')}</Button><Button loading={act.isPending} onClick={() => act.mutate({ path: 'pay', body: { paymentReference: ref.trim() || undefined } })}>{t('m2.pay.markPaid')}</Button></>}
      >
        <Field label={t('m2.reference')}>{(id) => <Input id={id} className="ltr font-mono" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={120} />}</Field>
      </Modal>
    </Drawer>
  );
}

function HeroBalanceBox({ courierId }: { courierId: string }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['m2', 'hero-balance', courierId], queryFn: () => api<{ availableCents: number; payableCents: number; cashOwedCents: number; inTransitCents: number }>(`/hero-payouts/cashouts/heroes/${courierId}/balance`) });
  if (!q.data) return null;
  return (
    <div className="rounded-2xl border border-ink-100 p-4 dark:border-ink-800">
      <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">{t('m2.pay.heroBalance')}</p>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div><dt className="text-xs text-ink-500">{t('m2.bal.available')}</dt><dd><Amount cents={q.data.availableCents} className="font-semibold" /></dd></div>
        <div><dt className="text-xs text-ink-500">{t('m2.bal.inTransit')}</dt><dd><Amount cents={q.data.inTransitCents} /></dd></div>
        <div><dt className="text-xs text-ink-500">{t('m2.bal.payable')}</dt><dd><Amount cents={q.data.payableCents} /></dd></div>
        <div><dt className="text-xs text-ink-500">{t('m2.bal.cashOwed')}</dt><dd><Amount cents={q.data.cashOwedCents} /></dd></div>
      </dl>
    </div>
  );
}

function ExportModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const invalidate = useInvalidate();
  const [methodType, setMethodType] = useState('');
  const go = useMutation({
    mutationFn: () => api<{ batch: CashoutBatch; filename: string; csv: string }>('/hero-payouts/cashouts/export', { method: 'POST', body: { methodType: methodType || undefined } }),
    onSuccess: (r) => {
      const url = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = r.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(t('m2.pay.exported', { code: r.batch.code }));
      invalidate();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} size="sm" title={t('m2.pay.export')} description={t('m2.pay.exportHint')} footer={<><Button variant="outline" onClick={onClose}>{t('m2.cancel')}</Button><Button icon={<Download className="h-4 w-4" />} loading={go.isPending} onClick={() => go.mutate()}>{t('m2.pay.export')}</Button></>}>
      <Field label={t('m2.pay.exportOnly')}>{(id) => <Select id={id} value={methodType} onChange={(e) => setMethodType(e.target.value)} placeholder={t('m2.all')} options={Object.values(HeroPayoutMethodType).map((m) => ({ value: m, label: t(`m2.method.${m}`) }))} />}</Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- bank files

function Batches() {
  const { t } = useI18n();
  const { can } = useAuth();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['m2', 'batches'], queryFn: () => api<CashoutBatch[]>('/hero-payouts/cashouts/batches') });
  const [paying, setPaying] = useState<CashoutBatch | null>(null);
  const [ref, setRef] = useState('');
  const pay = useMutation({
    mutationFn: () => api(`/hero-payouts/cashouts/batches/${paying!.id}/pay`, { method: 'POST', body: { paymentReference: ref.trim() } }),
    onSuccess: () => { toast.success(t('m2.state.PAID')); setPaying(null); setRef(''); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const columns: Column<CashoutBatch>[] = [
    { key: 'code', header: t('m2.code'), cell: (b) => <div><Ltr className="font-mono text-xs font-semibold">{b.code}</Ltr><p className="text-xs text-ink-500">{dateTime(b.createdAt)}</p></div> },
    { key: 'method', header: t('m2.pay.method'), hideBelow: 'md', cell: (b) => (b.methodType ? <span className="inline-flex items-center gap-1.5">{METHOD_ICONS[b.methodType]}{t(`m2.method.${b.methodType}`)}</span> : t('m2.all')) },
    { key: 'items', header: t('m2.pay.items', { n: '' }).trim(), cell: (b) => t('m2.pay.items', { n: num(b.itemsCount) }) },
    { key: 'total', header: t('m2.net'), align: 'end', cell: (b) => <Amount cents={b.totalNetCents} className="font-semibold" /> },
    { key: 'state', header: t('m2.status'), cell: (b) => (b.unpaidCount ? <M2State value="EXPORTED" /> : <M2State value="PAID" />) },
    {
      key: 'actions', header: '', align: 'end', cell: (b) => (
        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="outline" icon={<Download className="h-4 w-4" />} onClick={() => void download(`/hero-payouts/cashouts/batches/${b.id}/file`, `${b.code}.csv`)}>{t('m2.download')}</Button>
          {b.unpaidCount > 0 && can('payouts.manage') && <Button size="sm" onClick={() => setPaying(b)}>{t('m2.pay.markPaid')}</Button>}
        </div>
      ),
    },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={q.data}
        rowKey={(b) => b.id}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => q.refetch()}
        empty={<EmptyState icon={<FileSpreadsheet className="h-7 w-7" />} title={t('m2.pay.noBatches')} />}
        mobileCard={(b) => (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2"><Ltr className="font-mono text-xs font-semibold">{b.code}</Ltr>{b.unpaidCount ? <M2State value="EXPORTED" /> : <M2State value="PAID" />}</div>
            <div className="flex items-center justify-between gap-2 text-sm"><span>{t('m2.pay.items', { n: num(b.itemsCount) })}</span><Amount cents={b.totalNetCents} className="font-semibold" /></div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" icon={<Download className="h-4 w-4" />} onClick={() => void download(`/hero-payouts/cashouts/batches/${b.id}/file`, `${b.code}.csv`)}>{t('m2.download')}</Button>
              {b.unpaidCount > 0 && can('payouts.manage') && <Button size="sm" onClick={() => setPaying(b)}>{t('m2.pay.markPaid')}</Button>}
            </div>
          </div>
        )}
      />
      <Modal
        open={!!paying}
        onClose={() => setPaying(null)}
        size="sm"
        title={t('m2.pay.payBatch')}
        description={t('m2.pay.payBatchHint')}
        footer={<><Button variant="outline" onClick={() => setPaying(null)}>{t('m2.cancel')}</Button><Button loading={pay.isPending} disabled={ref.trim().length < 2} onClick={() => pay.mutate()}>{t('m2.pay.markPaid')}</Button></>}
      >
        {paying && <p className="mb-3 text-center font-display text-2xl font-bold"><Amount cents={paying.totalNetCents} /> · {t('m2.pay.unpaid', { n: num(paying.unpaidCount) })}</p>}
        <Field label={t('m2.reference')} required>{(id) => <Input id={id} className="ltr font-mono" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={120} />}</Field>
      </Modal>
    </>
  );
}

// ---------------------------------------------------------------- advances

function Advances({ f, setF }: { f: F; setF: SetF }) {
  const { t } = useI18n();
  const q = useDebounced(f.q, 300);
  const list = useQuery({
    queryKey: ['m2', 'advances', f.status, q, f.page],
    queryFn: () => api<Paginated<HeroAdvance> & { totals: StatusTotals }>('/hero-payouts/advances', { query: { status: f.status === 'ALL' ? undefined : f.status, q: q || undefined, page: f.page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const detail = useQuery({ queryKey: ['m2', 'advance', f.id], queryFn: () => api<HeroAdvance>(`/hero-payouts/advances/${f.id}`), enabled: !!f.id });
  const selected = f.id ? detail.data ?? list.data?.data.find((a) => a.id === f.id) ?? null : null;
  const columns: Column<HeroAdvance>[] = [
    { key: 'code', header: t('m2.code'), cell: (a) => <div><Ltr className="font-mono text-xs font-semibold">{a.code}</Ltr><p className="text-xs text-ink-500">{dateOnly(a.createdAt)}</p></div> },
    { key: 'hero', header: t('m2.hero'), cell: (a) => <div className="min-w-0"><p className="truncate font-medium">{a.courier?.name ?? '—'}</p><Ltr className="text-xs text-ink-500">{a.courier?.code}</Ltr></div> },
    { key: 'amount', header: t('m2.amount'), align: 'end', cell: (a) => <Amount cents={a.amountCents} className="font-semibold" /> },
    { key: 'out', header: t('m2.pay.outstanding'), align: 'end', hideBelow: 'md', cell: (a) => (a.outstandingCents ? <Amount cents={a.outstandingCents} /> : <span className="text-ink-300">—</span>) },
    { key: 'reason', header: t('m2.reason'), hideBelow: 'xl', cell: (a) => <span className="line-clamp-1 text-sm text-ink-600 dark:text-ink-300">{a.reason ?? '—'}</span> },
    { key: 'status', header: t('m2.status'), cell: (a) => <M2State value={a.status} /> },
  ];
  return (
    <>
      <Tabs className="mb-3" value={f.status || 'ALL'} onChange={(v) => setF({ status: v, page: '1' })} tabs={ADVANCE_STATUSES.map((s) => ({ value: s, label: s === 'ALL' ? t('m2.all') : t(`m2.state.${s}`) }))} />
      <FilterBar search={<Input value={f.q} onChange={(e) => setF({ q: e.target.value, page: '1' })} placeholder={t('m2.pay.searchPh')} aria-label={t('m2.pay.searchPh')} />} />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(a) => a.id}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        onRowClick={(a) => setF({ id: a.id })}
        empty={<EmptyState icon={<HandCoins className="h-7 w-7" />} title={t('m2.pay.noAdvances')} />}
        mobileCard={(a) => (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Ltr className="font-mono text-xs font-semibold">{a.code}</Ltr><M2State value={a.status} /></div>
            <div className="flex items-center justify-between gap-2"><span className="truncate font-semibold">{a.courier?.name}</span><Amount cents={a.amountCents} className="font-semibold" /></div>
            {a.outstandingCents > 0 && <p className="text-xs text-ink-500">{t('m2.pay.outstanding')} <Amount cents={a.outstandingCents} /></p>}
          </div>
        )}
        footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : null}
      />
      <AdvanceDrawer a={selected} onClose={() => setF({ id: '' })} />
    </>
  );
}

function AdvanceDrawer({ a, onClose }: { a: HeroAdvance | null; onClose: () => void }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const invalidate = useInvalidate();
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'repay' | null>(null);
  const [cash, setCash] = useState(false);
  const [ref, setRef] = useState('');
  const [repay, setRepay] = useState({ amount: '', source: 'CASH', note: '' });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api<HeroAdvance>(`/hero-payouts/advances/${a!.id}/${path}`, { method: 'POST', body: body ?? {} }),
    onSuccess: (r) => { toast.success(t(`m2.state.${r.status}`)); setDialog(null); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const manage = can('payouts.manage');
  const repayCents = egpToCents(repay.amount);
  return (
    <Drawer
      open={!!a}
      onClose={onClose}
      title={a ? <span className="flex items-center gap-2"><Ltr className="font-mono">{a.code}</Ltr><M2State value={a.status} /></span> : ''}
      footer={
        a && manage && (a.status === 'REQUESTED' || a.status === 'ACTIVE') ? (
          <div className="flex flex-wrap justify-end gap-2">
            {a.status === 'REQUESTED' && <Button variant="outline" className="text-red-600" icon={<XCircle className="h-4 w-4" />} onClick={() => setDialog('reject')}>{t('m2.pay.reject')}</Button>}
            {a.status === 'REQUESTED' && <Button icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setDialog('approve')}>{t('m2.pay.advApprove')}</Button>}
            {a.status === 'ACTIVE' && <Button icon={<Banknote className="h-4 w-4" />} onClick={() => setDialog('repay')}>{t('m2.pay.repay')}</Button>}
          </div>
        ) : null
      }
    >
      {a && (
        <div className="space-y-5">
          <div className="rounded-2xl bg-ink-50 p-4 text-center dark:bg-ink-800/60">
            <p className="text-xs font-semibold text-ink-500">{a.status === 'ACTIVE' ? t('m2.pay.outstanding') : t('m2.amount')}</p>
            <p className="font-display text-3xl font-bold text-ink-900 dark:text-white"><Amount cents={a.status === 'ACTIVE' ? a.outstandingCents : a.amountCents} /></p>
            {a.status === 'ACTIVE' && <p className="text-xs text-ink-500">{t('m2.adv.repaid')} <Amount cents={a.repaidCents} /> / <Amount cents={a.amountCents} /></p>}
          </div>
          <DescriptionList
            items={[
              { label: t('m2.hero'), value: a.courier ? <span>{a.courier.name} · <Ltr>{a.courier.code}</Ltr></span> : '—' },
              { label: t('m2.pay.requestedAt'), value: dateTime(a.createdAt) },
              { label: t('m2.pay.limit'), value: <Amount cents={a.limitCents} /> },
              { label: t('m2.pay.repayFrom'), value: t('m2.pct', { n: num(a.repaymentPct) }) },
              ...(a.destination ? [{ label: t('m2.pay.destination'), value: <span className="inline-flex items-center gap-1.5">{a.methodType && METHOD_ICONS[a.methodType]}<Ltr>{a.destination}</Ltr></span> }] : []),
              ...(a.paidAt ? [{ label: t('m2.pay.paidAt'), value: dateTime(a.paidAt) }] : []),
              ...(a.reason ? [{ label: t('m2.reason'), value: a.reason, full: true }] : []),
              ...(a.decisionNote ? [{ label: t('m2.note'), value: a.decisionNote, full: true }] : []),
            ]}
          />
          {a.eligibility && <EligibilityBox e={a.eligibility} />}
          {!!a.statement?.length && (
            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">{t('m2.adv.statement')}</p>
              <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100 text-sm dark:divide-ink-800 dark:border-ink-800">
                {a.statement.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0 truncate">{l.source === 'EARNING' ? t('m2.adv.source.EARNING', { tn: l.trackingNumber ?? '' }) : t(`m2.adv.source.${l.source}`)} <span className="text-xs text-ink-400">· {dateOnly(l.createdAt)}</span></span>
                    <span className="shrink-0 text-end"><Amount cents={-l.amountCents} className="font-medium" /> <span className="text-xs text-ink-400"><span className="inline-block rtl:rotate-180">→</span> <Amount cents={l.balanceAfterCents} /></span></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <ReasonDialog open={dialog === 'reject'} onClose={() => setDialog(null)} title={t('m2.pay.reject')} danger loading={act.isPending} confirmLabel={t('m2.pay.reject')} onConfirm={(note) => act.mutate({ path: 'reject', body: { note } })} />
      <Modal
        open={dialog === 'approve'}
        onClose={() => setDialog(null)}
        size="sm"
        title={t('m2.pay.advApprove')}
        description={a ? t('m2.pay.advApproveHint', { pct: num(a.repaymentPct) }) : ''}
        footer={<><Button variant="outline" onClick={() => setDialog(null)}>{t('m2.cancel')}</Button><Button loading={act.isPending} onClick={() => act.mutate({ path: 'approve', body: { cash, paymentReference: ref.trim() || undefined } })}>{t('m2.pay.advApprove')}</Button></>}
      >
        <div className="space-y-4">
          {a && <p className="text-center font-display text-3xl font-bold"><Amount cents={a.amountCents} /></p>}
          <Checkbox checked={cash} onChange={(e) => setCash(e.target.checked)} label={t('m2.pay.payCash')} />
          {!cash && <Field label={t('m2.reference')}>{(id) => <Input id={id} className="ltr font-mono" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={120} />}</Field>}
        </div>
      </Modal>
      <Modal
        open={dialog === 'repay'}
        onClose={() => setDialog(null)}
        size="sm"
        title={t('m2.pay.repay')}
        footer={<><Button variant="outline" onClick={() => setDialog(null)}>{t('m2.cancel')}</Button><Button loading={act.isPending} disabled={!repayCents} onClick={() => act.mutate({ path: 'repay', body: { amountCents: repayCents, source: repay.source, note: repay.note.trim() || undefined } })}>{t('m2.pay.repay')}</Button></>}
      >
        <div className="space-y-4">
          <Field label={t('m2.amount')}>{(id) => <Input id={id} inputMode="decimal" className="ltr" value={repay.amount} onChange={(e) => setRepay((s) => ({ ...s, amount: e.target.value }))} trailing={<span className="text-xs font-semibold">{t('m2.egp')}</span>} />}</Field>
          <Field label={t('m2.pay.repayFrom')}>{(id) => <Select id={id} value={repay.source} onChange={(e) => setRepay((s) => ({ ...s, source: e.target.value }))} options={[{ value: 'CASH', label: t('m2.adv.source.CASH') }, { value: 'BALANCE', label: t('m2.adv.source.BALANCE') }]} />}</Field>
          <Field label={t('m2.note')}>{(id) => <Input id={id} value={repay.note} onChange={(e) => setRepay((s) => ({ ...s, note: e.target.value }))} maxLength={300} />}</Field>
        </div>
      </Modal>
    </Drawer>
  );
}

function EligibilityBox({ e }: { e: AdvanceEligibility }) {
  const { t } = useI18n();
  return (
    <div className="rounded-2xl border border-ink-100 p-4 text-sm dark:border-ink-800">
      <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">{t('m2.pay.eligibility')}</p>
      <ul className="space-y-1">
        <li className="flex justify-between gap-2"><span>{t('m2.pay.recentEarnings', { n: num(e.lookbackDays) })}</span><Amount cents={e.recentEarningsCents} /></li>
        <li className="flex justify-between gap-2"><span>{t('m2.pay.limit')}</span><Amount cents={e.limitCents} className="font-semibold" /></li>
        <li className="flex justify-between gap-2"><span>{t('m2.adv.check.tenure', { n: num(e.tenureDays), min: num(e.minTenureDays) })}</span><span>{e.tenureDays >= e.minTenureDays ? '✓' : '✗'}</span></li>
        <li className="flex justify-between gap-2"><span>{t('m2.adv.check.deliveries', { n: num(e.deliveries), min: num(e.minDeliveries) })}</span><span>{e.deliveries >= e.minDeliveries ? '✓' : '✗'}</span></li>
      </ul>
      {e.reasons.filter((r) => r !== 'ADVANCE_ALREADY_OPEN').map((r) => <p key={r} className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-300">{t(`m2.reason.${r}`)}</p>)}
    </div>
  );
}
