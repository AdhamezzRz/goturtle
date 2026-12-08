import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Package, Plus, Search } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { parseEgp } from '@/lib/format';
import { useDebounced, useQueryState } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, Checkbox, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Switch, type Column } from '@/components/ui';
import { Amount } from '@/features/money/ui';
import { Code, Units } from '../ui';
import type { Product } from '../types';
import '../i18n';

export function StockCells({ p }: { p: Product }) {
  const { t } = useI18n();
  if (!p.isActive) return <Badge>{t('exp.archived')}</Badge>;
  if (p.stock.available === 0) return <Badge tone="danger" dot>{t('exp.outOfStock')}</Badge>;
  if (p.lowStock) return <Badge tone="warning" dot>{t('exp.lowStock')}</Badge>;
  return null;
}

/** Brand → Products: the SKU catalogue with live stock. */
export default function ProductsPage() {
  const { t } = useI18n();
  const [s, setS] = useQueryState({ q: '', low: '', page: '1' });
  const [q, setQ] = useState(s.q);
  const debounced = useDebounced(q);
  useEffect(() => { if (debounced !== s.q) setS({ q: debounced }); }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const page = Number(s.page) || 1;
  const list = useQuery({
    queryKey: ['fulfillment', 'products', s],
    queryFn: () => api<Paginated<Product>>('/fulfillment/products', { query: { q: s.q || undefined, lowStock: s.low ? 'true' : undefined, includeInactive: 'true', page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<Product>[] = [
    { key: 'product', header: t('exp.col.product'), cell: (p) => (
      <div className="min-w-0">
        <p className="truncate font-medium text-ink-900 dark:text-white">{p.name}</p>
        <p className="text-xs text-ink-500"><Code>{p.sku}</Code>{p.barcode && <span className="ltr ms-2 inline-block">{p.barcode}</span>}</p>
      </div>
    ) },
    { key: 'available', header: t('exp.col.available'), align: 'end', cell: (p) => <Units n={p.stock.available} className="font-semibold" /> },
    { key: 'reserved', header: t('exp.col.reserved'), align: 'end', hideBelow: 'md', cell: (p) => <Units n={p.stock.reserved} /> },
    { key: 'dock', header: t('exp.col.receiving'), align: 'end', hideBelow: 'lg', cell: (p) => <Units n={p.stock.receiving} /> },
    { key: 'price', header: t('exp.f.price'), align: 'end', hideBelow: 'lg', cell: (p) => <Amount cents={p.unitValueCents} /> },
    { key: 'flag', header: '', cell: (p) => <StockCells p={p} /> },
  ];
  return (
    <div className="space-y-5">
      <PageHeader title={t('exp.products.title')} subtitle={t('exp.products.subtitle')} actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>{t('exp.products.new')}</Button>} />
      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-3 border-b border-ink-100 p-4 dark:border-ink-800">
          <Input className="w-full sm:w-80" leading={<Search className="h-4 w-4" />} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('exp.searchProducts')} aria-label={t('exp.searchProducts')} />
          <Checkbox checked={!!s.low} onChange={(e) => setS({ low: e.target.checked ? '1' : '' })} label={t('exp.products.onlyLow')} />
        </div>
        <DataTable
          columns={columns}
          rows={list.data?.data}
          rowKey={(p) => p.id}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => void list.refetch()}
          onRowClick={(p) => setEditing(p)}
          empty={<EmptyState icon={<Package className="h-6 w-6" />} title={t('exp.products.empty')} description={t('exp.products.emptyHint')} action={<Button onClick={() => setEditing('new')}>{t('exp.products.new')}</Button>} />}
          mobileCard={(p) => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium">{p.name}</p>
                <p className="text-xs text-ink-500"><Code>{p.sku}</Code></p>
                <div className="mt-1"><StockCells p={p} /></div>
              </div>
              <div className="text-end">
                <p className="font-display text-xl font-bold tabular-nums">{p.stock.available}</p>
                <p className="text-xs text-ink-500">{t('exp.col.available')}</p>
              </div>
            </div>
          )}
        />
        {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(n) => setS({ page: String(n) })} />}
      </Card>
      {editing && <ProductModal product={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ProductModal({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [f, setF] = useState({
    sku: product?.sku ?? '', name: product?.name ?? '', barcode: product?.barcode ?? '', weightGrams: String(product?.weightGrams ?? 500),
    price: product ? String(product.unitValueCents / 100) : '', threshold: String(product?.lowStockThreshold ?? 0), isActive: product?.isActive ?? true,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(), barcode: f.barcode.trim() || null, weightGrams: Number(f.weightGrams), unitValueCents: parseEgp(f.price) ?? 0, lowStockThreshold: Number(f.threshold || 0),
      };
      return product
        ? api<Product>(`/fulfillment/products/${product.id}`, { method: 'PATCH', body: { ...body, isActive: f.isActive } })
        : api<Product>('/fulfillment/products', { method: 'POST', body: { ...body, sku: f.sku.trim() } });
    },
    onSuccess: () => {
      toast.success(t(product ? 'exp.products.saved' : 'exp.products.created'));
      void qc.invalidateQueries({ queryKey: ['fulfillment'] });
      onClose();
    },
    onError: (e) => {
      const code = (e as { code?: string }).code;
      if (code === 'DUPLICATE_SKU') setErrors({ sku: errorMessage(e) });
      toast.error(errorMessage(e));
    },
  });
  const submit = () => {
    const e: Record<string, string> = {};
    if (!product && !/^[A-Za-z0-9][A-Za-z0-9._\-/]*$/.test(f.sku.trim())) e.sku = t('exp.f.skuHint');
    if (f.name.trim().length < 2) e.name = t('exp.f.name');
    if (!(Number(f.weightGrams) >= 1)) e.weightGrams = t('exp.f.weight');
    if (f.price && parseEgp(f.price) === null) e.price = t('exp.set.invalid');
    setErrors(e);
    if (!Object.keys(e).length) save.mutate();
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={product ? t('exp.products.edit') : t('exp.products.new')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} onClick={submit}>{t('action.save')}</Button></>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('exp.f.sku')} hint={product ? undefined : t('exp.f.skuHint')} error={errors.sku} required>
          {(id) => <Input id={id} className="ltr font-mono uppercase" value={f.sku} disabled={!!product} maxLength={60} onChange={(e) => setF({ ...f, sku: e.target.value })} placeholder="TSHIRT-BLK-M" />}
        </Field>
        <Field label={t('exp.f.barcode')}>
          {(id) => <Input id={id} className="ltr" inputMode="numeric" value={f.barcode} maxLength={60} onChange={(e) => setF({ ...f, barcode: e.target.value })} />}
        </Field>
        <Field label={t('exp.f.name')} error={errors.name} required className="sm:col-span-2">
          {(id) => <Input id={id} value={f.name} maxLength={200} onChange={(e) => setF({ ...f, name: e.target.value })} />}
        </Field>
        <Field label={t('exp.f.price')} hint={t('exp.f.priceHint')} error={errors.price}>
          {(id) => <Input id={id} className="ltr" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} trailing={<span className="text-xs font-semibold">{t('money.egp')}</span>} />}
        </Field>
        <Field label={t('exp.f.weight')} error={errors.weightGrams}>
          {(id) => <Input id={id} className="ltr" inputMode="numeric" value={f.weightGrams} onChange={(e) => setF({ ...f, weightGrams: e.target.value.replace(/\D/g, '') })} />}
        </Field>
        <Field label={t('exp.f.threshold')} hint={t('exp.f.thresholdHint')}>
          {(id) => <Input id={id} className="ltr" inputMode="numeric" value={f.threshold} onChange={(e) => setF({ ...f, threshold: e.target.value.replace(/\D/g, '') })} />}
        </Field>
        {product && <div className="flex items-end pb-2"><Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label={t('exp.f.active')} /></div>}
      </div>
    </Modal>
  );
}
