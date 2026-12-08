import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CheckCircle2, Download, ExternalLink, FileText, ReceiptText, RefreshCw, Send, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { EtaDocumentStatus, type EtaDocumentStatus as DocStatus } from '@goturtle/shared';
import { api, download, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ago, dateOnly, dateTime, num } from '@/lib/format';
import { useDebounced, useQueryState } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Button, DataTable, DescriptionList, Drawer, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Tabs, Textarea, type Column } from '@/components/ui';
import { FilterBar, FilterField, Notice, ReasonDialog, RequirePermission, useBrandOptions } from '@/portals/ops/components/opsb';
import { Amount, egpToCents, Ltr, M2State } from '../ui';
import type { EInvoiceDetail, EInvoiceRow, EtaReadiness } from '../types';
import '../i18n';

const STATUSES: Array<DocStatus | 'ALL'> = ['ALL', ...Object.values(EtaDocumentStatus)];

export default function EInvoicesPage() {
  return (
    <RequirePermission permission="finance.read">
      <Inner />
    </RequirePermission>
  );
}

export function EtaReadinessBanner({ compact }: { compact?: boolean }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['m2', 'eta', 'readiness'], queryFn: () => api<EtaReadiness>('/e-invoices/readiness') });
  const r = q.data;
  if (!r) return null;
  if (!r.enabled) {
    return <Notice tone="warning" icon={<TriangleAlert />} className="mb-4">{t('m2.eta.disabled')} · <Link to="/ops/settings?tab=money2" className="font-semibold underline">{t('m2.openSettings')}</Link></Notice>;
  }
  return (
    <Notice tone={r.ready ? 'success' : 'warning'} icon={r.ready ? <CheckCircle2 /> : <TriangleAlert />} className="mb-4">
      <p className="font-semibold">{r.ready ? t('m2.eta.ready', { env: r.environment }) : t('m2.eta.notReady')}</p>
      {!compact && <p className="text-xs opacity-80">{t('m2.eta.adapters', { adapter: r.adapter, signer: r.signer })}</p>}
      {r.missing.length > 0 && <p className="text-xs">{t('m2.eta.missing', { list: r.missing.map((m) => t(`m2.eta.f.${m}`)).join('، ') })}</p>}
      {!compact && r.warnings.map((w) => <p key={w} className="text-xs">{t(`m2.eta.warn.${w}`)}</p>)}
    </Notice>
  );
}

function Inner() {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const brands = useBrandOptions();
  const [f, setF] = useQueryState({ status: 'ALL', documentType: '', brandId: '', q: '', page: '1', id: '' });
  const q = useDebounced(f.q, 300);
  const list = useQuery({
    queryKey: ['m2', 'eta', 'list', f.status, f.documentType, f.brandId, q, f.page],
    queryFn: () => api<Paginated<EInvoiceRow> & { counts: Record<string, number> | null }>('/e-invoices', { query: { status: f.status === 'ALL' ? undefined : f.status, documentType: f.documentType || undefined, brandId: f.brandId || undefined, q: q || undefined, page: f.page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const run = useMutation({
    mutationFn: () => api<string>('/e-invoices/run', { method: 'POST' }),
    onSuccess: () => { toast.success(t('m2.eta.ran')); void qc.invalidateQueries({ queryKey: ['m2', 'eta'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const counts = list.data?.counts ?? {};
  const total = Object.values(counts).reduce((s, n) => s + n, 0);
  const columns: Column<EInvoiceRow>[] = [
    { key: 'number', header: t('m2.eta.number'), cell: (d) => <div><Ltr className="font-mono text-xs font-semibold">{d.internalId}</Ltr><p className="text-xs text-ink-500">{t(`m2.eta.type.${d.documentType}`)} · {dateOnly(d.issuedAt)}</p></div> },
    { key: 'brand', header: t('m2.brand'), cell: (d) => <span className="font-medium">{d.brandName ?? '—'}</span> },
    { key: 'settlement', header: t('m2.eta.settlement'), hideBelow: 'lg', cell: (d) => (d.settlementCode ? <Ltr className="font-mono text-xs">{d.settlementCode}</Ltr> : '—') },
    { key: 'net', header: t('m2.eta.netCol'), align: 'end', hideBelow: 'md', cell: (d) => <Amount cents={d.netCents} /> },
    { key: 'total', header: t('m2.eta.total'), align: 'end', cell: (d) => <Amount cents={d.totalCents} className="font-semibold" /> },
    { key: 'status', header: t('m2.status'), cell: (d) => <div className="flex flex-col items-start gap-0.5"><M2State value={d.status} />{d.attempts > 1 && d.status !== 'VALID' && <span className="text-[11px] text-ink-400">{t('m2.eta.attempts')} {num(d.attempts)}</span>}</div> },
  ];
  return (
    <div>
      <PageHeader
        title={t('m2.eta.title')}
        subtitle={t('m2.eta.subtitle')}
        actions={can('finance.manage') ? <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />} loading={run.isPending} onClick={() => run.mutate()}>{t('m2.eta.run')}</Button> : null}
      />
      <EtaReadinessBanner />
      <Tabs className="mb-4" value={f.status} onChange={(v) => setF({ status: v, page: '1' })} tabs={STATUSES.map((s) => ({ value: s, label: s === 'ALL' ? t('m2.all') : t(`m2.state.${s}`), count: s === 'ALL' ? total : counts[s] ?? 0 }))} />
      <FilterBar
        search={<Input value={f.q} onChange={(e) => setF({ q: e.target.value, page: '1' })} placeholder={`${t('m2.eta.number')} / ${t('m2.eta.uuid')}`} aria-label={t('m2.eta.number')} />}
        activeCount={[f.documentType, f.brandId].filter(Boolean).length}
        onClear={() => setF({ documentType: '', brandId: '' })}
      >
        <FilterField label={t('m2.gw.kind')}>
          <Select value={f.documentType} onChange={(e) => setF({ documentType: e.target.value, page: '1' })} placeholder={t('m2.all')} options={(['I', 'C', 'D'] as const).map((v) => ({ value: v, label: t(`m2.eta.type.${v}`) }))} aria-label={t('m2.gw.kind')} />
        </FilterField>
        <FilterField label={t('m2.brand')}>
          <Select value={f.brandId} onChange={(e) => setF({ brandId: e.target.value, page: '1' })} placeholder={t('m2.anyBrand')} options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} aria-label={t('m2.brand')} />
        </FilterField>
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(d) => d.id}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        onRowClick={(d) => setF({ id: d.id })}
        empty={<EmptyState icon={<ReceiptText className="h-7 w-7" />} title={t('m2.eta.empty')} description={t('m2.eta.emptyHint')} />}
        mobileCard={(d) => (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Ltr className="font-mono text-xs font-semibold">{d.internalId}</Ltr><M2State value={d.status} /></div>
            <div className="flex items-center justify-between gap-2"><span className="truncate font-semibold">{d.brandName}</span><Amount cents={d.totalCents} className="font-semibold" /></div>
            <p className="text-xs text-ink-500">{t(`m2.eta.type.${d.documentType}`)} · {dateOnly(d.issuedAt)}</p>
          </div>
        )}
        footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : null}
      />
      <EInvoiceDrawer id={f.id} onClose={() => setF({ id: '' })} onOpen={(id) => setF({ id })} />
    </div>
  );
}

/** Detail drawer: totals, ETA identifiers, validation errors, actions. Also used from the settlement page. */
export function EInvoiceDrawer({ id, onClose, onOpen, base = '/e-invoices', canManage = true }: { id: string; onClose: () => void; onOpen?: (id: string) => void; base?: string; canManage?: boolean }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['m2', 'eta', 'detail', base, id], queryFn: () => api<EInvoiceDetail>(`${base}/${id}`), enabled: !!id });
  const [dialog, setDialog] = useState<'cancel' | 'credit' | null>(null);
  const [credit, setCredit] = useState({ reason: '', amount: '' });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api<EInvoiceDetail>(`/e-invoices/${id}/${path}`, { method: 'POST', body: body ?? {} }),
    onSuccess: (r, v) => {
      toast.success(v.path === 'submit' ? t('m2.eta.submitted') : t(`m2.state.${r.status}`));
      setDialog(null);
      setCredit({ reason: '', amount: '' });
      void qc.invalidateQueries({ queryKey: ['m2', 'eta'] });
      if (v.path === 'credit-notes' && r.id !== id && onOpen) onOpen(r.id);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = q.data;
  const manage = canManage && can('finance.manage');
  const resubmittable = d && ['DRAFT', 'READY', 'INVALID', 'REJECTED'].includes(d.status);
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      title={d ? <span className="flex items-center gap-2"><Ltr className="font-mono">{d.internalId}</Ltr><M2State value={d.status} /></span> : ''}
      footer={
        d ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" icon={<Download className="h-4 w-4" />} onClick={() => void download(`${base}/${d.id}/download`, `${d.internalId}.json`)}>{t('m2.eta.json')}</Button>
            {manage && d.status === 'VALID' && <Button variant="outline" className="text-red-600" icon={<Ban className="h-4 w-4" />} onClick={() => setDialog('cancel')}>{t('m2.eta.cancelDoc')}</Button>}
            {manage && d.status === 'VALID' && d.documentType === 'I' && <Button variant="outline" icon={<FileText className="h-4 w-4" />} onClick={() => setDialog('credit')}>{t('m2.eta.creditNote')}</Button>}
            {manage && resubmittable && <Button icon={<Send className="h-4 w-4" />} loading={act.isPending} onClick={() => act.mutate({ path: 'submit' })}>{t('m2.eta.submit')}</Button>}
          </div>
        ) : null
      }
    >
      {d && (
        <div className="space-y-5">
          <div className="rounded-2xl bg-ink-50 p-4 text-center dark:bg-ink-800/60">
            <p className="text-xs font-semibold text-ink-500">{t(`m2.eta.type.${d.documentType}`)} · {d.brand?.name}</p>
            <p className="font-display text-3xl font-bold text-ink-900 dark:text-white"><Amount cents={d.totalCents} /></p>
            <p className="text-xs text-ink-500">{t('m2.eta.netCol')} <Amount cents={d.netCents} /> · {t('m2.eta.vat')} <Amount cents={d.vatCents} /></p>
          </div>
          {d.lastError && d.status !== 'VALID' && <Notice tone="danger" icon={<TriangleAlert />}><p className="font-semibold">{t('m2.eta.lastError')}</p><p className="text-xs">{d.lastError}</p></Notice>}
          {!!d.validationErrors?.length && (
            <div className="rounded-xl border border-red-200 p-3 dark:border-red-900">
              <p className="mb-1 text-xs font-bold uppercase tracking-wide text-red-700 dark:text-red-300">{t('m2.eta.errors')}</p>
              <ul className="space-y-1 text-sm">{d.validationErrors.map((e, i) => <li key={i}><Ltr className="font-mono text-xs">{e.code ?? ''}</Ltr> {e.message}{e.target ? <span className="text-xs text-ink-500"> · {e.target}</span> : null}</li>)}</ul>
            </div>
          )}
          <DescriptionList
            items={[
              { label: t('m2.eta.issued'), value: dateTime(d.issuedAt) },
              ...(d.settlement ? [{ label: t('m2.eta.settlement'), value: <Ltr className="font-mono">{d.settlement.code}</Ltr> }] : []),
              ...(d.etaUuid ? [{ label: t('m2.eta.uuid'), value: <Ltr className="break-all font-mono text-xs">{d.etaUuid}</Ltr>, full: true }] : []),
              ...(d.submittedAt ? [{ label: t('m2.state.SUBMITTED'), value: dateTime(d.submittedAt) }] : []),
              ...(d.validatedAt ? [{ label: t('m2.state.VALID'), value: dateTime(d.validatedAt) }] : []),
              { label: t('m2.eta.attempts'), value: <span>{num(d.attempts)}{d.nextAttemptAt && !['VALID', 'CANCELLED'].includes(d.status) ? <span className="block text-xs text-ink-500">{t('m2.eta.nextAttempt', { when: ago(d.nextAttemptAt) })}</span> : null}</span> },
              { label: 'ETA', value: t('m2.eta.adapters', { adapter: d.adapter ?? '—', signer: d.signedBy ?? '—' }), full: true },
              ...(d.hashHex ? [{ label: t('m2.eta.hash'), value: <Ltr className="break-all font-mono text-[11px] text-ink-500">{d.hashHex}</Ltr>, full: true }] : []),
              ...(d.reason ? [{ label: t('m2.reason'), value: d.reason, full: true }] : []),
              ...(d.cancelReason ? [{ label: t('m2.eta.cancelDoc'), value: `${d.cancelReason} · ${dateTime(d.cancelledAt)}`, full: true }] : []),
            ]}
          />
          {d.publicUrl && <a href={d.publicUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-semibold text-turtle-700 hover:underline dark:text-turtle-300"><ExternalLink className="h-4 w-4" />{t('m2.eta.viewOnPortal')}</a>}
          {d.related.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">{t('m2.eta.related')}</p>
              <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100 text-sm dark:divide-ink-800 dark:border-ink-800">
                {d.related.map((r) => (
                  <li key={r.id}>
                    <button type="button" disabled={!onOpen} onClick={() => onOpen?.(r.id)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-start hover:bg-ink-50 dark:hover:bg-ink-800/50">
                      <span className="min-w-0"><Ltr className="font-mono text-xs font-semibold">{r.internalId}</Ltr> <span className="text-xs text-ink-500">{t(`m2.eta.type.${r.documentType}`)}</span></span>
                      <span className="flex shrink-0 items-center gap-2"><Amount cents={r.totalCents} /><M2State value={r.status} /></span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <ReasonDialog open={dialog === 'cancel'} onClose={() => setDialog(null)} title={t('m2.eta.cancelDoc')} description={t('m2.eta.cancelHint')} danger loading={act.isPending} confirmLabel={t('m2.eta.cancelDoc')} onConfirm={(reason) => act.mutate({ path: 'cancel', body: { reason } })} />
      <Modal
        open={dialog === 'credit'}
        onClose={() => setDialog(null)}
        size="sm"
        title={t('m2.eta.creditNote')}
        description={t('m2.eta.creditHint')}
        footer={<><Button variant="outline" onClick={() => setDialog(null)}>{t('m2.cancel')}</Button><Button loading={act.isPending} disabled={credit.reason.trim().length < 3} onClick={() => act.mutate({ path: 'credit-notes', body: { reason: credit.reason.trim(), netCents: egpToCents(credit.amount) ?? undefined } })}>{t('m2.eta.creditNote')}</Button></>}
      >
        <div className="space-y-4">
          <Field label={t('m2.eta.creditAmount')}>{(fid) => <Input id={fid} inputMode="decimal" className="ltr" value={credit.amount} onChange={(e) => setCredit((s) => ({ ...s, amount: e.target.value }))} trailing={<span className="text-xs font-semibold">{t('m2.egp')}</span>} />}</Field>
          <Field label={t('m2.reason')} required>{(fid) => <Textarea id={fid} rows={2} maxLength={300} value={credit.reason} onChange={(e) => setCredit((s) => ({ ...s, reason: e.target.value }))} />}</Field>
        </div>
      </Modal>
    </Drawer>
  );
}
