import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleX, CreditCard, RefreshCw, RotateCcw, ShieldCheck, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { dateTime, money, num } from '@/lib/format';
import { useDebounced, useQueryState } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, DataTable, DescriptionList, Drawer, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Tabs, Textarea, type Column } from '@/components/ui';
import { CopyButton, FilterBar, FilterField, ReasonDialog, RequirePermission } from '@/portals/ops/components/opsb';
import { Amount, egpToCents, Ltr, M2State } from '../ui';
import type { GatewayReadiness, GatewayTx, GatewayTxDetail, ReconStatus } from '../types';
import '../i18n';

const RECON: Array<ReconStatus | 'ALL'> = ['ALL', 'MISMATCH', 'PENDING', 'MATCHED', 'RESOLVED'];

export default function GatewayPage() {
  return (
    <RequirePermission permission="finance.read">
      <Inner />
    </RequirePermission>
  );
}

function Readiness() {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['m2', 'gw', 'readiness'], queryFn: () => api<GatewayReadiness>('/payments/gateway/readiness') });
  const r = q.data;
  if (!r) return null;
  const failing = r.checks.filter((c) => !c.ok).length;
  return (
    <Card className="h-fit min-w-0">
      <CardHeader
        title={<span className="flex items-start gap-2 whitespace-normal"><ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-turtle-600" />{r.ready ? t('m2.gw.ready') : t('m2.gw.notReady', { n: num(failing) })}</span>}
        actions={<Badge tone={r.mode === 'live' ? 'success' : 'warning'} dot>{t(`m2.gw.mode.${r.mode}`)}</Badge>}
      />
      <ul className="mt-3 space-y-2">
        {r.checks.map((c) => (
          <li key={c.key} className="flex items-start gap-2 text-sm">
            {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-turtle-600" /> : <CircleX className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />}
            <span className="min-w-0">
              <span className={cn('block font-medium', c.ok ? 'text-ink-800 dark:text-ink-100' : 'text-ink-900 dark:text-white')}>{t(`m2.gw.check.${c.key}`)}</span>
              <bdi className="block max-w-full truncate text-xs text-ink-500">{checkDetail(c.detail, t)}</bdi>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4 rounded-xl bg-ink-50 p-3 dark:bg-ink-800/60">
        <p className="mb-1 text-xs font-semibold text-ink-500">{t('m2.gw.callback')}</p>
        <div className="flex items-center gap-2"><Ltr className="min-w-0 flex-1 truncate font-mono text-xs">{r.callbackUrl}</Ltr><CopyButton value={r.callbackUrl} /></div>
      </div>
      {r.mode === 'test' && <p className="mt-3 text-xs text-ink-500">{t('m2.set.liveWarn')} <Link to="/ops/settings?tab=money2" className="font-semibold text-turtle-700 underline dark:text-turtle-300">{t('m2.openSettings')}</Link></p>}
    </Card>
  );
}

function Inner() {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [f, setF] = useQueryState({ recon: 'ALL', kind: '', q: '', page: '1', id: '' });
  const q = useDebounced(f.q, 300);
  const list = useQuery({
    queryKey: ['m2', 'gw', 'list', f.recon, f.kind, q, f.page],
    queryFn: () => api<Paginated<GatewayTx> & { counts: Record<string, number> }>('/payments/gateway/transactions', { query: { reconStatus: f.recon === 'ALL' ? undefined : f.recon, kind: f.kind || undefined, q: q || undefined, page: f.page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const reconcile = useMutation({
    mutationFn: () => api<{ result: string } | string>('/payments/gateway/reconcile', { method: 'POST' }),
    onSuccess: (r) => { toast.success(t('m2.gw.reconciled', { result: typeof r === 'string' ? r : r.result })); void qc.invalidateQueries({ queryKey: ['m2', 'gw'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const counts = list.data?.counts ?? {};
  const total = Object.values(counts).reduce((s, n) => s + n, 0);
  const columns: Column<GatewayTx>[] = [
    { key: 'tx', header: t('m2.gw.txId'), cell: (x) => <div><Ltr className="font-mono text-xs font-semibold">{x.providerTxId}</Ltr><p className="text-xs text-ink-500">{dateTime(x.createdAt)}</p></div> },
    { key: 'kind', header: t('m2.gw.kind'), cell: (x) => <span className="inline-flex flex-wrap items-center gap-1">{t(`m2.gw.kind.${x.kind}`)}{x.mode === 'test' && <Badge tone="neutral">{t('m2.gw.mode.test')}</Badge>}</span> },
    { key: 'order', header: t('m2.gw.shipment'), hideBelow: 'md', cell: (x) => (x.trackingNumber ? <Ltr className="font-mono text-xs">{x.trackingNumber}</Ltr> : <span className="text-ink-300">—</span>) },
    { key: 'amount', header: t('m2.amount'), align: 'end', cell: (x) => <Amount cents={x.kind === 'PAYMENT' ? x.amountCents : -x.amountCents} className={cn('whitespace-nowrap font-semibold', !x.success && 'text-ink-400 line-through')} /> },
    { key: 'outcome', header: t('m2.gw.outcome'), hideBelow: 'lg', cell: (x) => <span className="text-sm text-ink-600 dark:text-ink-300">{x.success ? t('m2.gw.success') : t('m2.gw.declined')}{x.outcome ? <Ltr className="mx-1 text-xs text-ink-400">({x.outcome})</Ltr> : null}</span> },
    { key: 'recon', header: t('m2.gw.recon'), cell: (x) => <M2State value={x.reconStatus} /> },
  ];
  return (
    <div>
      <PageHeader
        title={t('m2.gw.title')}
        subtitle={t('m2.gw.subtitle')}
        actions={can('finance.manage') ? <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />} loading={reconcile.isPending} onClick={() => reconcile.mutate()}>{t('m2.gw.reconcile')}</Button> : null}
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_360px]">
        <div className="min-w-0">
          <Tabs className="mb-4" value={f.recon} onChange={(v) => setF({ recon: v, page: '1' })} tabs={RECON.map((s) => ({ value: s, label: s === 'ALL' ? t('m2.all') : t(`m2.state.${s}`), count: s === 'ALL' ? total : counts[s] ?? 0 }))} />
          <FilterBar
            search={<Input value={f.q} onChange={(e) => setF({ q: e.target.value, page: '1' })} placeholder={`${t('m2.gw.txId')} / ${t('m2.gw.shipment')}`} aria-label={t('m2.gw.txId')} />}
            activeCount={f.kind ? 1 : 0}
            onClear={() => setF({ kind: '' })}
          >
            <FilterField label={t('m2.gw.kind')}>
              <Select value={f.kind} onChange={(e) => setF({ kind: e.target.value, page: '1' })} placeholder={t('m2.all')} options={(['PAYMENT', 'REFUND', 'VOID'] as const).map((k) => ({ value: k, label: t(`m2.gw.kind.${k}`) }))} aria-label={t('m2.gw.kind')} />
            </FilterField>
          </FilterBar>
          <DataTable
            columns={columns}
            rows={list.data?.data}
            rowKey={(x) => x.id}
            loading={list.isLoading}
            error={list.error}
            onRetry={() => list.refetch()}
            onRowClick={(x) => setF({ id: x.id })}
            empty={<EmptyState icon={<CreditCard className="h-7 w-7" />} title={t('m2.gw.empty')} />}
            mobileCard={(x) => (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2"><Ltr className="font-mono text-xs font-semibold">{x.providerTxId}</Ltr><M2State value={x.reconStatus} /></div>
                <div className="flex items-center justify-between gap-2"><span className="text-sm">{t(`m2.gw.kind.${x.kind}`)}{x.trackingNumber ? <Ltr className="mx-1 font-mono text-xs text-ink-500">{x.trackingNumber}</Ltr> : null}</span><Amount cents={x.kind === 'PAYMENT' ? x.amountCents : -x.amountCents} className="font-semibold" /></div>
                {x.reconNote && x.reconStatus === 'MISMATCH' && <p className="text-xs text-red-600">{reconNoteText(x.reconNote, t)}</p>}
              </div>
            )}
            footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : null}
          />
        </div>
        <Readiness />
      </div>
      <TxDrawer id={f.id} onClose={() => setF({ id: '' })} />
    </div>
  );
}

function TxDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['m2', 'gw', 'detail', id], queryFn: () => api<GatewayTxDetail>(`/payments/gateway/transactions/${id}`), enabled: !!id });
  const [dialog, setDialog] = useState<'refund' | 'void' | 'resolve' | null>(null);
  const [refund, setRefund] = useState({ amount: '', reason: '' });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) => api<GatewayTxDetail>(`/payments/gateway/transactions/${id}/${path}`, { method: 'POST', body }),
    onSuccess: () => { toast.success(t('m2.gw.done')); setDialog(null); setRefund({ amount: '', reason: '' }); void qc.invalidateQueries({ queryKey: ['m2', 'gw'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const x = q.data;
  const manage = can('finance.manage');
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      title={x ? <span className="flex items-center gap-2"><Ltr className="font-mono">{x.providerTxId}</Ltr><M2State value={x.reconStatus} /></span> : ''}
      footer={
        x && manage ? (
          <div className="flex flex-wrap justify-end gap-2">
            {x.reconStatus === 'MISMATCH' && <Button variant="outline" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setDialog('resolve')}>{t('m2.gw.resolve')}</Button>}
            {x.kind === 'PAYMENT' && x.success && x.refundedCents === 0 && <Button variant="outline" icon={<Undo2 className="h-4 w-4" />} onClick={() => setDialog('void')}>{t('m2.gw.void')}</Button>}
            {x.refundableCents > 0 && <Button icon={<RotateCcw className="h-4 w-4" />} onClick={() => setDialog('refund')}>{t('m2.gw.refund')}</Button>}
          </div>
        ) : null
      }
    >
      {x && (
        <div className="space-y-5">
          <div className="rounded-2xl bg-ink-50 p-4 text-center dark:bg-ink-800/60">
            <p className="text-xs font-semibold text-ink-500">{t(`m2.gw.kind.${x.kind}`)} · {t(`m2.gw.mode.${x.mode}`)}</p>
            <p className="font-display text-3xl font-bold text-ink-900 dark:text-white"><Amount cents={x.amountCents} /></p>
            {x.kind === 'PAYMENT' && x.success && <p className="text-xs text-ink-500">{t('m2.gw.refunded')} <Amount cents={x.refundedCents} /> · {t('m2.gw.refundable')} <Amount cents={x.refundableCents} /></p>}
          </div>
          <DescriptionList
            items={[
              { label: t('m2.gw.outcome'), value: <span>{x.success ? t('m2.gw.success') : t('m2.gw.declined')}{x.outcome ? <Ltr className="mx-1 text-xs text-ink-500">({x.outcome})</Ltr> : null}</span> },
              { label: t('m2.date'), value: dateTime(x.createdAt) },
              ...(x.order ? [{ label: t('m2.gw.shipment'), value: <Link to={`/ops/orders/${x.order.id}`} className="ltr inline-block font-mono text-turtle-700 hover:underline dark:text-turtle-300">{x.order.trackingNumber}</Link> }] : []),
              ...(x.parentTxId ? [{ label: t('m2.gw.kind.PAYMENT'), value: <Ltr className="font-mono">{x.parentTxId}</Ltr> }] : []),
              ...(x.ledgerReference ? [{ label: 'Ledger', value: <Ltr className="break-all font-mono text-xs">{x.ledgerReference}</Ltr>, full: true }] : []),
              ...(x.reconNote ? [{ label: t('m2.gw.recon'), value: reconNoteText(x.reconNote, t), full: true }] : []),
            ]}
          />
          {x.children.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">{t('m2.gw.children')}</p>
              <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100 text-sm dark:divide-ink-800 dark:border-ink-800">
                {x.children.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span>{t(`m2.gw.kind.${c.kind}`)} <span className="text-xs text-ink-500">· {dateTime(c.createdAt)}</span></span>
                    <Amount cents={-c.amountCents} className={cn('font-semibold', !c.success && 'text-ink-400 line-through')} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <Modal
        open={dialog === 'refund'}
        onClose={() => setDialog(null)}
        size="sm"
        title={t('m2.gw.refund')}
        description={x ? t('m2.gw.refundHint', { amount: money(x.refundableCents) }) : ''}
        footer={<><Button variant="outline" onClick={() => setDialog(null)}>{t('m2.cancel')}</Button><Button loading={act.isPending} disabled={refund.reason.trim().length < 3} onClick={() => act.mutate({ path: 'refund', body: { reason: refund.reason.trim(), amountCents: egpToCents(refund.amount) ?? undefined } })}>{t('m2.gw.refund')}</Button></>}
      >
        <div className="space-y-4">
          <Field label={t('m2.amount')}>{(fid) => <Input id={fid} inputMode="decimal" className="ltr" value={refund.amount} onChange={(e) => setRefund((s) => ({ ...s, amount: e.target.value }))} placeholder={x ? String(x.refundableCents / 100) : ''} trailing={<span className="text-xs font-semibold">{t('m2.egp')}</span>} />}</Field>
          <Field label={t('m2.reason')} required>{(fid) => <Textarea id={fid} rows={2} maxLength={300} value={refund.reason} onChange={(e) => setRefund((s) => ({ ...s, reason: e.target.value }))} />}</Field>
        </div>
      </Modal>
      <ReasonDialog open={dialog === 'void'} onClose={() => setDialog(null)} title={t('m2.gw.void')} danger loading={act.isPending} confirmLabel={t('m2.gw.void')} onConfirm={(reason) => act.mutate({ path: 'void', body: { reason } })} />
      <ReasonDialog open={dialog === 'resolve'} onClose={() => setDialog(null)} title={t('m2.gw.resolve')} loading={act.isPending} confirmLabel={t('m2.gw.resolve')} onConfirm={(note) => act.mutate({ path: 'resolve', body: { note } })} />
    </Drawer>
  );
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Known server reconciliation notes in the viewer's language (anything else, e.g. a finance note, as written). */
const NOTES: Record<string, string> = {
  'Money received for no known payment link': 'noLink',
  'Still pending after a day': 'pendingDay',
  'Unsuccessful — nothing to book': 'unsuccessful',
  'Paid late, refunded': 'paidLateRefunded',
  'Paid after the order moved on — refund or settle it': 'paidLate',
  'Paid at the gateway but not in the ledger': 'notBooked',
  'Refund of a late payment': 'lateRefund',
  'Refunded at the gateway but not in the ledger (made outside GoTurtle?)': 'refundOutside',
  'Ledger reversal missing': 'reversalMissing',
};
function reconNoteText(note: string, t: Translate): string {
  return NOTES[note] ? t(`m2.gw.note.${NOTES[note]}`) : note;
}

/** Readiness check details: env names and URLs stay as they are, the plain words are translated. */
function checkDetail(detail: string, t: Translate): string {
  if (detail === 'missing' || detail === 'set') return t(`m2.gw.detail.${detail}`);
  if (detail === 'not run since start') return t('m2.gw.detail.notRun');
  let m = /^(test|live) key$/.exec(detail);
  if (m) return t('m2.gw.detail.keyMode', { mode: t(`m2.gw.mode.${m[1]}`) });
  m = /^platform in (test|live) mode$/.exec(detail);
  if (m) return t('m2.gw.detail.platformMode', { mode: t(`m2.gw.mode.${m[1]}`) });
  m = /^(\d+) open$/.exec(detail);
  if (m) return t('m2.gw.detail.open', { n: m[1] });
  return detail;
}
