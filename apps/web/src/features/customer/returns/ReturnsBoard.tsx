import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, PackageOpen, X } from 'lucide-react';
import { api } from '@/lib/api';
import { dateOnly, dateTime, money, phone as formatPhone } from '@/lib/format';
import { useQueryState } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, DataTable, DescriptionList, Drawer, EmptyState, Field, Input, Modal, Pagination, Select, StatusBadge, Tabs, Textarea, type Column } from '@/components/ui';
import { Ltr, ReturnStatusBadge, TypeBadge } from '../shared';
import type { ReturnList, ReturnRow, ReturnStatus } from '../types';
import '../i18n';

const STATUSES: Array<ReturnStatus | 'ALL'> = ['REQUESTED', 'APPROVED', 'COMPLETED', 'REJECTED', 'CANCELLED', 'ALL'];

/**
 * Return / exchange requests. Brands see their own (and decide); Ops sees
 * every brand, can filter by brand and decide on a brand's behalf.
 */
export function ReturnsBoard({ mode, brands }: { mode: 'brand' | 'ops'; brands?: Array<{ id: string; name: string }> }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const [f, setF] = useQueryState({ status: 'REQUESTED', type: '', brandId: '', q: '', page: '1' });
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['returns', mode, f],
    queryFn: () => api<ReturnList>('/returns', { query: { status: f.status === 'ALL' ? undefined : f.status, type: f.type, brandId: mode === 'ops' ? f.brandId : undefined, q: f.q, page: f.page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const counts = q.data?.counts;
  const open = q.data?.data.find((r) => r.id === openId) ?? null;
  const orderLink = (r: Pick<ReturnRow, 'orderId'>) => (mode === 'ops' ? `/ops/orders/${r.orderId}` : `/brand/orders/${r.orderId}`);
  const columns: Column<ReturnRow>[] = [
    { key: 'code', header: t('cx.returns.col.request'), cell: (r) => <div><Ltr className="font-mono text-xs font-semibold">{r.code}</Ltr><p className="text-xs text-ink-500">{dateOnly(r.createdAt)}</p></div> },
    ...(mode === 'ops' ? [{ key: 'brand', header: t('common.brand'), cell: (r: ReturnRow) => <span className="font-medium">{r.brandName}</span> }] : []),
    { key: 'customer', header: t('cx.returns.col.customer'), cell: (r) => <div className="min-w-0"><p className="truncate font-medium">{r.recipientName}</p><Ltr className="font-mono text-xs text-ink-500">{r.trackingNumber}</Ltr></div> },
    { key: 'type', header: t('cx.ret.type.RETURN') + ' / ' + t('cx.ret.type.EXCHANGE'), hideBelow: 'lg', cell: (r) => <TypeBadge type={r.type} /> },
    { key: 'reason', header: t('cx.returns.col.reason'), hideBelow: 'md', cell: (r) => <span className="text-sm">{t(`cx.ret.reason.${r.reason}`)}</span> },
    { key: 'fee', header: t('cx.returns.col.fee'), align: 'end', hideBelow: 'xl', cell: (r) => <div className="text-end"><Ltr className="tabular-nums">{money(r.feeCents)}</Ltr><p className="text-xs text-ink-500">{t(`cx.ret.payer.${r.feePayer}`)}</p></div> },
    { key: 'reverse', header: t('cx.returns.col.reverse'), hideBelow: 'xl', cell: (r) => (r.returnTrackingNumber ? <div><Ltr className="font-mono text-xs">{r.returnTrackingNumber}</Ltr>{r.returnStatus && <div className="mt-0.5"><StatusBadge status={r.returnStatus} /></div>}</div> : <span className="text-ink-300">—</span>) },
    { key: 'status', header: t('common.status'), cell: (r) => <div className="flex flex-col items-start gap-1"><ReturnStatusBadge status={r.status} />{r.autoApproved && <span className="text-[11px] text-ink-500">{t('cx.returns.auto')}</span>}</div> },
  ];
  return (
    <div>
      <Tabs
        className="mb-4"
        value={f.status as ReturnStatus | 'ALL'}
        onChange={(v) => setF({ status: v })}
        tabs={STATUSES.map((s) => ({ value: s, label: s === 'ALL' ? t('common.all') : t(`cx.ret.status.${s}`), count: s === 'ALL' || !counts ? undefined : counts[s] }))}
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Input value={f.q} onChange={(e) => setF({ q: e.target.value })} placeholder={t('cx.returns.searchPh')} aria-label={t('action.search')} />
        <Select value={f.type} onChange={(e) => setF({ type: e.target.value })} placeholder={t('common.all')} aria-label={t('cx.returns.col.request')} options={[{ value: 'RETURN', label: t('cx.ret.type.RETURN') }, { value: 'EXCHANGE', label: t('cx.ret.type.EXCHANGE') }]} />
        {mode === 'ops' && brands && (
          <Select value={f.brandId} onChange={(e) => setF({ brandId: e.target.value })} placeholder={t('common.all')} aria-label={t('common.brand')} options={brands.map((b) => ({ value: b.id, label: b.name }))} />
        )}
      </div>
      <DataTable
        columns={columns}
        rows={q.data?.data}
        rowKey={(r) => r.id}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => q.refetch()}
        onRowClick={(r) => setOpenId(r.id)}
        empty={<EmptyState icon={<PackageOpen className="h-7 w-7" />} title={t('cx.returns.empty')} description={t('cx.returns.emptyHint')} />}
        mobileCard={(r) => (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Ltr className="font-mono text-xs font-semibold">{r.code}</Ltr><ReturnStatusBadge status={r.status} /></div>
            <div className="flex items-center justify-between gap-2"><span className="truncate font-semibold">{r.recipientName}</span><TypeBadge type={r.type} /></div>
            <p className="text-xs text-ink-500">{mode === 'ops' ? `${r.brandName} · ` : ''}{t(`cx.ret.reason.${r.reason}`)} · <Ltr className="font-mono">{r.trackingNumber}</Ltr></p>
          </div>
        )}
        footer={q.data && q.data.meta.totalPages > 1 ? <Pagination page={q.data.meta.page} totalPages={q.data.meta.totalPages} total={q.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : null}
      />
      <ReturnDrawer row={open} onClose={() => setOpenId(null)} canDecide={can('orders.update')} orderLink={open ? orderLink(open) : ''} />
    </div>
  );
}

function ReturnDrawer({ row, onClose, canDecide, orderLink }: { row: ReturnRow | null; onClose: () => void; canDecide: boolean; orderLink: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<'approve' | 'reject' | null>(null);
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (kind: 'approve' | 'reject') => api<{ status: string; returnOrder: { trackingNumber: string } | null }>(`/returns/${row!.id}/${kind}`, { method: 'POST', body: { note: note.trim() || undefined } }),
    onSuccess: (res, kind) => {
      toast.success(kind === 'approve' ? t('cx.returns.approved', { tn: res.returnOrder?.trackingNumber ?? '' }) : t('cx.returns.rejected'));
      setDialog(null);
      setNote('');
      void qc.invalidateQueries({ queryKey: ['returns'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const r = row;
  return (
    <>
      <Drawer
        open={!!r}
        onClose={onClose}
        title={r ? <span className="inline-flex items-center gap-2">{t(`cx.ret.type.${r.type}`)} <Ltr className="font-mono text-sm">{r.code}</Ltr></span> : ''}
        footer={r && r.status === 'REQUESTED' && canDecide ? (
          <div className="flex w-full gap-2">
            <Button block icon={<Check className="h-4 w-4" />} onClick={() => { setNote(''); setDialog('approve'); }}>{t('cx.returns.approve')}</Button>
            <Button block variant="outline" className="text-red-600 dark:text-red-400" icon={<X className="h-4 w-4" />} onClick={() => { setNote(''); setDialog('reject'); }}>{t('cx.returns.reject')}</Button>
          </div>
        ) : undefined}
      >
        {r && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2"><ReturnStatusBadge status={r.status} /><TypeBadge type={r.type} />{r.autoApproved && <Badge tone="info">{t('cx.returns.auto')}</Badge>}<Badge>{t(`cx.ret.source.${r.source}`)}</Badge></div>
            <DescriptionList
              cols={2}
              items={[
                { label: t('cx.returns.col.customer'), value: <div><p className="font-medium">{r.recipientName}</p><Ltr className="text-sm text-ink-500">{formatPhone(r.recipientPhone)}</Ltr></div> },
                { label: t('cx.returns.order'), value: <div><Link to={orderLink} className="font-mono text-sm font-semibold text-turtle-700 hover:underline dark:text-turtle-400"><Ltr>{r.trackingNumber}</Ltr></Link>{r.deliveredAt && <p className="text-xs text-ink-500">{t('cx.returns.deliveredOn', { date: dateOnly(r.deliveredAt) })}</p>}</div> },
                { label: t('cx.returns.col.reason'), value: t(`cx.ret.reason.${r.reason}`) },
                { label: t('cx.returns.col.fee'), value: <span><Ltr className="tabular-nums">{money(r.feeCents)}</Ltr> · {t(`cx.ret.payer.${r.feePayer}`)}</span> },
                ...(r.packageDescription ? [{ label: t('cx.ins.byProduct'), value: r.packageDescription, full: true }] : []),
              ]}
            />
            {r.note && (
              <div>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">{t('cx.returns.customerNote')}</p>
                <p className="rounded-xl bg-ink-50 p-3 text-sm text-ink-800 dark:bg-ink-800 dark:text-ink-100">{r.note}</p>
              </div>
            )}
            {r.photos.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {r.photos.map((p) => <a key={p} href={p} target="_blank" rel="noopener noreferrer"><img src={p} alt="" className="h-24 w-24 rounded-xl object-cover ring-1 ring-ink-100 dark:ring-ink-700" /></a>)}
              </div>
            )}
            {(r.decisionNote || r.decidedAt) && (
              <div>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">{t('cx.returns.decision')}</p>
                <p className="text-sm text-ink-800 dark:text-ink-100">{r.decisionNote ?? '—'}</p>
                {r.decidedAt && <p className="text-xs text-ink-500">{dateTime(r.decidedAt)}</p>}
              </div>
            )}
            {r.returnTrackingNumber && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-turtle-50 p-3 text-sm dark:bg-turtle-950">
                <span className="font-semibold text-turtle-800 dark:text-turtle-200">{t(r.type === 'EXCHANGE' ? 'cx.ret.replacement' : 'cx.ret.pickup')}</span>
                <Ltr className="font-mono text-xs font-semibold">{r.returnTrackingNumber}</Ltr>
                {r.returnStatus && <StatusBadge status={r.returnStatus} />}
              </div>
            )}
          </div>
        )}
      </Drawer>
      <Modal
        open={!!dialog && !!r}
        onClose={() => setDialog(null)}
        title={r ? t(dialog === 'reject' ? 'cx.returns.rejectTitle' : 'cx.returns.approveTitle', { code: r.code }) : ''}
        description={r && dialog === 'approve' ? t(r.type === 'EXCHANGE' ? 'cx.returns.approveExchange' : 'cx.returns.approveReturn') : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>{t('action.cancel')}</Button>
            {dialog === 'reject' ? (
              <Button variant="danger" disabled={note.trim().length < 3} loading={decide.isPending} onClick={() => decide.mutate('reject')}>{t('cx.returns.reject')}</Button>
            ) : (
              <Button loading={decide.isPending} onClick={() => decide.mutate('approve')}>{t('cx.returns.approve')}</Button>
            )}
          </>
        }
      >
        <Field label={t(dialog === 'reject' ? 'cx.returns.rejectNote' : 'cx.returns.approveNote')} required={dialog === 'reject'}>
          {(id) => <Textarea id={id} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={dialog === 'reject' ? t('cx.returns.rejectPh') : ''} />}
        </Field>
      </Modal>
    </>
  );
}
