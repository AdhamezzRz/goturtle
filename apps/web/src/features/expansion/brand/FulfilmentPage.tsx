import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PackageCheck, Plus, Search, Trash2 } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { dateTime, num, parseEgp, phone } from '@/lib/format';
import { useDebounced, useQueryState } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Card, ConfirmDialog, DataTable, DescriptionList, Drawer, EmptyState, Field, IconButton, Input, Modal, PageHeader, Pagination, Select, StatusBadge, Tabs, Textarea, type Column } from '@/components/ui';
import { Amount } from '@/features/money/ui';
import { Code, ExpState } from '../ui';
import type { FulfilmentOrder, FoStatus, Product } from '../types';
import '../i18n';

const STATUSES: Array<FoStatus | ''> = ['', 'RESERVED', 'PICKING', 'PICKED', 'HANDED_OFF', 'RETURNED', 'CANCELLED'];

/** The status list + table used by the brand page and the ops pick & pack tab. */
export function useFulfilmentList(query: Record<string, string | number | undefined>) {
  return useQuery({
    queryKey: ['fulfillment', 'orders', query],
    queryFn: () => api<Paginated<FulfilmentOrder> & { counts: Record<string, number> }>('/fulfillment/orders', { query }),
    placeholderData: keepPreviousData,
  });
}

/** Brand → Fulfilment: ship SKUs from stock and follow each order through pick, pack and delivery. */
export default function FulfilmentPage() {
  const { t } = useI18n();
  const [s, setS] = useQueryState({ status: '', q: '', page: '1' });
  const [term, setTerm] = useState(s.q);
  const debounced = useDebounced(term);
  useEffect(() => { if (debounced !== s.q) setS({ q: debounced }); }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps
  const page = Number(s.page) || 1;
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useFulfilmentList({ status: s.status || undefined, q: s.q || undefined, page, pageSize: 25 });
  const counts = list.data?.counts ?? {};
  const columns: Column<FulfilmentOrder>[] = [
    { key: 'c', header: t('exp.col.code'), cell: (r) => <div><Code>{r.code}</Code>{r.brandReference && <p className="text-xs text-ink-500">{r.brandReference}</p>}</div> },
    { key: 'r', header: t('exp.col.recipient'), cell: (r) => <div className="min-w-0"><p className="truncate font-medium">{r.recipientName}</p><p className="truncate text-xs text-ink-500">{r.delivery.address.line}</p></div> },
    { key: 'u', header: t('exp.col.units'), align: 'end', hideBelow: 'md', cell: (r) => <span className="tabular-nums">{num(r.unitsCount)}</span> },
    { key: 'cod', header: t('exp.col.cod'), align: 'end', hideBelow: 'lg', cell: (r) => <Amount cents={r.delivery.codAmountCents} /> },
    { key: 's', header: t('common.status'), cell: (r) => <ExpState value={r.status} /> },
    { key: 'o', header: t('exp.fo.delivery'), hideBelow: 'lg', cell: (r) => (r.order ? <div className="flex items-center gap-2"><Code>{r.order.trackingNumber}</Code><StatusBadge status={r.order.status} /></div> : <span className="text-ink-400">—</span>) },
    { key: 'd', header: t('exp.col.created'), hideBelow: 'xl', cell: (r) => <span className="whitespace-nowrap text-sm text-ink-500">{dateTime(r.createdAt)}</span> },
  ];
  return (
    <div className="space-y-5">
      <PageHeader title={t('exp.fo.title')} subtitle={t('exp.fo.subtitle')} actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>{t('exp.fo.new')}</Button>} />
      <Tabs value={s.status as FoStatus | ''} onChange={(v) => setS({ status: v })} tabs={STATUSES.map((v) => ({ value: v, label: v ? t(`exp.st.${v}`) : t('common.all'), count: v ? counts[v] : undefined }))} />
      <Card padded={false}>
        <div className="border-b border-ink-100 p-4 dark:border-ink-800">
          <Input className="w-full sm:w-96" leading={<Search className="h-4 w-4" />} value={term} onChange={(e) => setTerm(e.target.value)} placeholder={t('exp.search')} aria-label={t('exp.search')} />
        </div>
        <DataTable columns={columns} rows={list.data?.data} rowKey={(r) => r.id} loading={list.isLoading} error={list.error} onRetry={() => void list.refetch()} onRowClick={(r) => setOpen(r.id)}
          empty={<EmptyState icon={<PackageCheck className="h-6 w-6" />} title={t('exp.fo.empty')} description={t('exp.fo.subtitle')} action={<Button onClick={() => setCreating(true)}>{t('exp.fo.new')}</Button>} />}
          mobileCard={(r) => (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><Code>{r.code}</Code><p className="truncate text-sm font-medium">{r.recipientName}</p><p className="truncate text-xs text-ink-500">{r.delivery.address.line}</p></div>
              <div className="shrink-0 text-end"><ExpState value={r.status} /><p className="mt-1 text-xs text-ink-500">{t('exp.units', { n: num(r.unitsCount) })}</p></div>
            </div>
          )} />
        {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(n) => setS({ page: String(n) })} />}
      </Card>
      {creating && <ShipModal onClose={() => setCreating(false)} />}
      <FulfilmentDrawer id={open} onClose={() => setOpen(null)} orderLink={(id) => `/brand/orders/${id}`} />
    </div>
  );
}

/** Order lines, pick list and the delivery order; brand can cancel while it is only reserved. */
export function FulfilmentDrawer({ id, onClose, orderLink, actions }: { id: string | null; onClose: () => void; orderLink: (orderId: string) => string; actions?: (o: FulfilmentOrder) => React.ReactNode }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const q = useQuery({ queryKey: ['fulfillment', 'order', id], queryFn: () => api<FulfilmentOrder>(`/fulfillment/orders/${id}`), enabled: !!id });
  const cancel = useMutation({
    mutationFn: () => api(`/fulfillment/orders/${id}/cancel`, { method: 'POST', body: {} }),
    onSuccess: () => { toast.success(t('exp.fo.cancelled')); setConfirm(false); void qc.invalidateQueries({ queryKey: ['fulfillment'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const o = q.data;
  const cancellable = o && (o.status === 'RESERVED' || (actions && (o.status === 'PICKING' || o.status === 'PICKED')));
  return (
    <Drawer open={!!id} onClose={onClose} title={o ? t('exp.fo.detail', { code: o.code }) : ''}
      footer={o && (cancellable || actions) ? <div className="flex flex-wrap gap-2">{actions?.(o)}{cancellable && <Button variant="outline" onClick={() => setConfirm(true)}>{t('exp.fo.cancel')}</Button>}</div> : undefined}>
      {o && (
        <div className="space-y-5">
          <DescriptionList items={[
            { label: t('common.status'), value: <ExpState value={o.status} /> },
            { label: t('exp.col.warehouse'), value: o.warehouse?.code ?? '—' },
            { label: t('exp.fo.recipient'), value: <span>{o.recipientName} · <span className="ltr inline-block">{phone(o.recipientPhone)}</span></span> },
            { label: t('exp.fo.cod'), value: <Amount cents={o.delivery.codAmountCents} /> },
            { label: t('exp.fo.address'), value: o.delivery.address.line, full: true },
            { label: t('exp.fo.delivery'), value: o.order ? <Link to={orderLink(o.order.id)} className="inline-flex items-center gap-2 text-turtle-700 hover:underline dark:text-turtle-400"><Code>{o.order.trackingNumber}</Code><StatusBadge status={o.order.status} /></Link> : '—', full: true },
          ]} />
          <section>
            <h3 className="mb-2 text-sm font-bold text-ink-700 dark:text-ink-200">{t('exp.fo.items')}</h3>
            <div className="divide-y divide-ink-100 rounded-xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
              {o.items?.map((i) => (
                <div key={i.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                  <div className="min-w-0"><p className="truncate font-medium">{i.name}</p><Code className="text-xs text-ink-500">{i.sku}</Code></div>
                  <span className="font-display text-lg font-bold tabular-nums">× {num(i.qty)}</span>
                </div>
              ))}
            </div>
          </section>
          {!!o.pickList?.length && (
            <section>
              <h3 className="mb-2 text-sm font-bold text-ink-700 dark:text-ink-200">{t('exp.fo.pickList')}</h3>
              <div className="divide-y divide-ink-100 rounded-xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
                {o.pickList.map((l) => (
                  <div key={l.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <Code className="w-24 shrink-0 text-turtle-700 dark:text-turtle-300">{l.bin}</Code>
                    <span className="min-w-0 flex-1 truncate">{l.name}</span>
                    <span className="tabular-nums">{num(l.pickedQty)} / {num(l.qty)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
          {o.notes && <p className="rounded-xl bg-ink-50 p-3 text-sm dark:bg-ink-900">{o.notes}</p>}
        </div>
      )}
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} onConfirm={() => cancel.mutate()} loading={cancel.isPending} danger title={t('exp.fo.cancel')} description={o ? t('exp.fo.cancelConfirm', { code: o.code }) : ''} />
    </Drawer>
  );
}

type Line = { productId: string; qty: string };

function ShipModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const products = useQuery({ queryKey: ['fulfillment', 'products', 'all'], queryFn: () => api<Paginated<Product>>('/fulfillment/products', { query: { pageSize: 200 } }) });
  const [f, setF] = useState({ name: '', phone: '', line: '', building: '', floor: '', apartment: '', cod: '', reference: '', notes: '' });
  const [lines, setLines] = useState<Line[]>([{ productId: '', qty: '1' }]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const byId = useMemo(() => new Map((products.data?.data ?? []).map((p) => [p.id, p])), [products.data]);
  const itemsTotal = lines.reduce((sum, l) => sum + (byId.get(l.productId)?.unitValueCents ?? 0) * (Number(l.qty) || 0), 0);
  const save = useMutation({
    mutationFn: () => api<FulfilmentOrder>('/fulfillment/orders', {
      method: 'POST',
      body: {
        brandReference: f.reference.trim() || undefined,
        recipient: { name: f.name.trim(), phone: f.phone.trim() },
        address: { line: f.line.trim(), building: f.building.trim() || undefined, floor: f.floor.trim() || undefined, apartment: f.apartment.trim() || undefined },
        codAmountCents: f.cod.trim() ? parseEgp(f.cod) ?? 0 : itemsTotal,
        notes: f.notes.trim() || undefined,
        items: lines.filter((l) => l.productId && Number(l.qty) > 0).map((l) => ({ productId: l.productId, qty: Number(l.qty) })),
      },
    }),
    onSuccess: (r) => {
      toast.success(t('exp.fo.created', { code: r.code, n: num(r.unitsCount) }));
      void qc.invalidateQueries({ queryKey: ['fulfillment'] });
      onClose();
    },
    onError: (e) => {
      const err = e as { code?: string; details?: { field?: string; sku?: string; available?: number } };
      if (err.code === 'INVALID_PHONE') setErrors({ phone: errorMessage(e) });
      else if (err.code?.startsWith('ZONE') || err.code === 'ADDRESS_REQUIRED') setErrors({ line: errorMessage(e) });
      toast.error(err.code === 'INSUFFICIENT_STOCK' && err.details?.sku ? `${errorMessage(e)} (${err.details.sku}: ${num(err.details.available ?? 0)})` : errorMessage(e));
    },
  });
  const submit = () => {
    const e: Record<string, string> = {};
    if (f.name.trim().length < 2) e.name = t('exp.fo.recipient');
    if (f.phone.replace(/\D/g, '').length < 10) e.phone = t('common.phone');
    if (f.line.trim().length < 5) e.line = t('exp.fo.addressHint');
    if (!lines.some((l) => l.productId && Number(l.qty) > 0)) e.items = t('exp.fo.items');
    if (f.cod.trim() && parseEgp(f.cod) === null) e.cod = t('exp.set.invalid');
    setErrors(e);
    if (!Object.keys(e).length) save.mutate();
  };
  const options = (products.data?.data ?? []).filter((p) => p.isActive).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name} (${t('exp.fo.inStock', { n: num(p.stock.available) })})`, disabled: p.stock.available === 0 }));
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open onClose={onClose} size="lg" title={t('exp.fo.new')} footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} onClick={submit}>{t('exp.fo.new')}</Button></>}>
      <div className="space-y-5">
        <section>
          <p className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('exp.fo.items')}</p>
          {!options.length && !products.isLoading && <p className="text-sm text-ink-500">{t('exp.f.noProducts')}</p>}
          <div className="space-y-2">
            {lines.map((l, i) => (
              <div key={i} className="flex gap-2">
                <Select className="min-w-0 flex-1" aria-label={t('exp.f.pickProduct')} value={l.productId} placeholder={t('exp.f.pickProduct')} options={options} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, productId: e.target.value } : x)))} />
                <div className="w-20 shrink-0"><Input className="ltr" inputMode="numeric" aria-label={t('exp.col.qty')} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} /></div>
                <IconButton label={t('action.delete')} icon={<Trash2 className="h-4 w-4" />} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))} />
              </div>
            ))}
          </div>
          {errors.items && <p className="mt-1 text-xs font-medium text-red-600">{errors.items}</p>}
          <Button variant="link" size="sm" className="mt-2" icon={<Plus className="h-4 w-4" />} onClick={() => setLines([...lines, { productId: '', qty: '1' }])}>{t('exp.f.addLine')}</Button>
        </section>
        <section className="grid gap-4 sm:grid-cols-2">
          <Field label={t('common.name')} error={errors.name} required>{(id) => <Input id={id} value={f.name} maxLength={150} onChange={set('name')} autoComplete="off" />}</Field>
          <Field label={t('common.phone')} error={errors.phone} required>{(id) => <Input id={id} className="ltr" inputMode="tel" value={f.phone} maxLength={20} onChange={set('phone')} placeholder="01…" />}</Field>
          <Field label={t('exp.fo.address')} hint={t('exp.fo.addressHint')} error={errors.line} required className="sm:col-span-2">{(id) => <Input id={id} value={f.line} maxLength={300} onChange={set('line')} />}</Field>
          <div className="grid grid-cols-3 gap-2 sm:col-span-2">
            <Field label={t('exp.fo.building')}>{(id) => <Input id={id} value={f.building} maxLength={20} onChange={set('building')} />}</Field>
            <Field label={t('exp.fo.floor')}>{(id) => <Input id={id} value={f.floor} maxLength={20} onChange={set('floor')} />}</Field>
            <Field label={t('exp.fo.apartment')}>{(id) => <Input id={id} value={f.apartment} maxLength={20} onChange={set('apartment')} />}</Field>
          </div>
          <Field label={t('exp.fo.cod')} hint={t('exp.fo.codHint', { total: (itemsTotal / 100).toFixed(2) })} error={errors.cod}>
            {(id) => <Input id={id} className="ltr" inputMode="decimal" value={f.cod} placeholder={(itemsTotal / 100).toFixed(2)} onChange={set('cod')} trailing={<span className="text-xs font-semibold">{t('money.egp')}</span>} />}
          </Field>
          <Field label={t('exp.fo.reference')}>{(id) => <Input id={id} value={f.reference} maxLength={100} onChange={set('reference')} />}</Field>
          <Field label={t('exp.fo.notes')} className="sm:col-span-2">{(id) => <Textarea id={id} rows={2} maxLength={1000} value={f.notes} onChange={set('notes')} />}</Field>
        </section>
      </div>
    </Modal>
  );
}
