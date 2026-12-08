import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Trash2, Truck } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { cairoToday, dateOnly, dateTime, num } from '@/lib/format';
import { useQueryState } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Card, ConfirmDialog, DataTable, DescriptionList, Drawer, EmptyState, Field, IconButton, Input, Modal, PageHeader, Pagination, Select, Tabs, Textarea, type Column } from '@/components/ui';
import { Code, ExpState, localName, Units, useWarehouses } from '../ui';
import type { Inbound, Product } from '../types';
import '../i18n';

const STATUSES = ['', 'ANNOUNCED', 'RECEIVING', 'RECEIVED', 'CANCELLED'] as const;

/** Brand → Inbound shipments: announce stock coming to a warehouse and follow the count. */
export default function InboundPage() {
  const { t } = useI18n();
  const [s, setS] = useQueryState({ status: '', page: '1' });
  const page = Number(s.page) || 1;
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['fulfillment', 'inbounds', s],
    queryFn: () => api<Paginated<Inbound>>('/fulfillment/inbounds', { query: { status: s.status || undefined, page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<Inbound>[] = [
    { key: 'c', header: t('exp.col.code'), cell: (r) => <div><Code>{r.code}</Code>{r.reference && <p className="text-xs text-ink-500">{r.reference}</p>}</div> },
    { key: 'w', header: t('exp.col.warehouse'), hideBelow: 'md', cell: (r) => r.warehouse?.code ?? '—' },
    { key: 'd', header: t('exp.f.expectedDate'), hideBelow: 'lg', cell: (r) => (r.expectedDate ? dateOnly(r.expectedDate) : '—') },
    { key: 'e', header: t('exp.col.expected'), align: 'end', cell: (r) => <Units n={r.expectedUnits} /> },
    { key: 'r', header: t('exp.col.received'), align: 'end', cell: (r) => <span><Units n={r.receivedUnits} />{r.damagedUnits > 0 && <span className="ms-1 text-xs text-red-600">(+{num(r.damagedUnits)} {t('exp.col.damaged')})</span>}</span> },
    { key: 's', header: t('common.status'), cell: (r) => <ExpState value={r.status} /> },
  ];
  return (
    <div className="space-y-5">
      <PageHeader title={t('exp.inbound.title')} subtitle={t('exp.inbound.subtitle')} actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>{t('exp.inbound.new')}</Button>} />
      <Tabs value={s.status} onChange={(v) => setS({ status: v })} tabs={STATUSES.map((v) => ({ value: v, label: v ? t(`exp.st.${v}`) : t('common.all') }))} />
      <Card padded={false}>
        <DataTable columns={columns} rows={list.data?.data} rowKey={(r) => r.id} loading={list.isLoading} error={list.error} onRetry={() => void list.refetch()} onRowClick={(r) => setOpen(r.id)}
          empty={<EmptyState icon={<Truck className="h-6 w-6" />} title={t('exp.inbound.empty')} description={t('exp.inbound.subtitle')} action={<Button onClick={() => setCreating(true)}>{t('exp.inbound.new')}</Button>} />}
          mobileCard={(r) => (
            <div className="flex items-center justify-between gap-3">
              <div><Code>{r.code}</Code><p className="text-xs text-ink-500">{r.warehouse?.code} · {r.expectedDate ? dateOnly(r.expectedDate) : dateOnly(r.createdAt)}</p></div>
              <div className="text-end"><ExpState value={r.status} /><p className="mt-1 text-xs text-ink-500">{num(r.receivedUnits)} / {num(r.expectedUnits)}</p></div>
            </div>
          )} />
        {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(n) => setS({ page: String(n) })} />}
      </Card>
      {creating && <AnnounceModal onClose={() => setCreating(false)} />}
      <InboundDrawer id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function InboundDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const q = useQuery({ queryKey: ['fulfillment', 'inbound', id], queryFn: () => api<Inbound>(`/fulfillment/inbounds/${id}`), enabled: !!id });
  const cancel = useMutation({
    mutationFn: () => api(`/fulfillment/inbounds/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => { toast.success(t('exp.inbound.cancelled')); setConfirm(false); void qc.invalidateQueries({ queryKey: ['fulfillment'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const r = q.data;
  return (
    <Drawer open={!!id} onClose={onClose} title={r ? t('exp.inbound.detail', { code: r.code }) : ''} footer={r?.status === 'ANNOUNCED' ? <Button variant="danger" onClick={() => setConfirm(true)}>{t('exp.inbound.cancel')}</Button> : undefined}>
      {r && (
        <div className="space-y-5">
          <DescriptionList items={[
            { label: t('common.status'), value: <ExpState value={r.status} /> },
            { label: t('exp.col.warehouse'), value: r.warehouse ? `${r.warehouse.code} · ${r.warehouse.name}` : '—' },
            { label: t('exp.f.expectedDate'), value: r.expectedDate ? dateOnly(r.expectedDate) : '—' },
            { label: t('exp.f.reference'), value: r.reference ?? '—' },
            { label: t('exp.col.received'), value: r.receivedAt ? dateTime(r.receivedAt) : '—' },
            { label: t('common.notes'), value: r.notes ?? '—', full: true },
          ]} />
          <div className="divide-y divide-ink-100 rounded-xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
            {r.items?.map((i) => (
              <div key={i.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0"><p className="truncate font-medium">{i.name}</p><Code className="text-xs text-ink-500">{i.sku}</Code></div>
                <div className="text-end tabular-nums">
                  <p>{num(i.receivedQty)} / {num(i.expectedQty)}</p>
                  {i.damagedQty > 0 && <p className="text-xs text-red-600">{num(i.damagedQty)} {t('exp.col.damaged')}</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} onConfirm={() => cancel.mutate()} loading={cancel.isPending} danger title={t('exp.inbound.cancel')} description={r ? t('exp.inbound.cancelConfirm', { code: r.code }) : ''} />
    </Drawer>
  );
}

type Line = { productId: string; qty: string };

function AnnounceModal({ onClose }: { onClose: () => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const warehouses = useWarehouses();
  const products = useQuery({ queryKey: ['fulfillment', 'products', 'all'], queryFn: () => api<Paginated<Product>>('/fulfillment/products', { query: { pageSize: 200 } }) });
  const [warehouseId, setWarehouseId] = useState('');
  const [expectedDate, setExpectedDate] = useState(cairoToday(1));
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([{ productId: '', qty: '' }]);
  const [error, setError] = useState<string | null>(null);
  const wh = warehouseId || warehouses.data?.[0]?.id || '';
  const save = useMutation({
    mutationFn: () => api<Inbound>('/fulfillment/inbounds', {
      method: 'POST',
      body: { warehouseId: wh, expectedDate: expectedDate || undefined, reference: reference.trim() || undefined, notes: notes.trim() || undefined, items: lines.filter((l) => l.productId && Number(l.qty) > 0).map((l) => ({ productId: l.productId, qty: Number(l.qty) })) },
    }),
    onSuccess: (r) => {
      toast.success(t('exp.inbound.created', { wh: r.warehouse?.name ?? '' }));
      void qc.invalidateQueries({ queryKey: ['fulfillment'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = () => {
    if (!lines.some((l) => l.productId && Number(l.qty) > 0)) return setError(t('exp.f.items'));
    setError(null);
    save.mutate();
  };
  const options = (products.data?.data ?? []).filter((p) => p.isActive).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }));
  return (
    <Modal open onClose={onClose} size="lg" title={t('exp.inbound.new')} footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} onClick={submit}>{t('exp.inbound.new')}</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('exp.f.warehouse')} required>
            {(id) => <Select id={id} value={wh} onChange={(e) => setWarehouseId(e.target.value)} options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: `${w.code} · ${localName(locale, w.name, w.nameAr)}` }))} />}
          </Field>
          <Field label={t('exp.f.expectedDate')}>
            {(id) => <Input id={id} type="date" className="ltr" min={cairoToday()} value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />}
          </Field>
          <Field label={t('exp.f.reference')} className="sm:col-span-2">
            {(id) => <Input id={id} value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />}
          </Field>
        </div>
        <div>
          <p className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('exp.f.items')}</p>
          {!options.length && !products.isLoading && <p className="text-sm text-ink-500">{t('exp.f.noProducts')}</p>}
          <div className="space-y-2">
            {lines.map((l, i) => (
              <div key={i} className="flex gap-2">
                <Select className="min-w-0 flex-1" aria-label={t('exp.f.pickProduct')} value={l.productId} placeholder={t('exp.f.pickProduct')} options={options} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, productId: e.target.value } : x)))} />
                <div className="w-24 shrink-0"><Input className="ltr" inputMode="numeric" aria-label={t('exp.col.qty')} placeholder={t('exp.col.qty')} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} /></div>
                <IconButton variant="ghost" label={t('action.delete')} icon={<Trash2 className="h-4 w-4" />} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))} />
              </div>
            ))}
          </div>
          {error && <p className="mt-1 text-xs font-medium text-red-600">{error}</p>}
          <Button variant="link" size="sm" className="mt-2" icon={<Plus className="h-4 w-4" />} onClick={() => setLines([...lines, { productId: '', qty: '' }])}>{t('exp.f.addLine')}</Button>
        </div>
        <Field label={t('common.notes')}>{(id) => <Textarea id={id} rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}
