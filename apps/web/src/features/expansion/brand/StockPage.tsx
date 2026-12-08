import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, Boxes, PackageCheck, PackageOpen, Truck } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { dateOnly, dateTime, money, num } from '@/lib/format';
import { useQueryState } from '@/lib/hooks';
import { useI18n } from '@/i18n';
import { Badge, Button, Card, DataTable, EmptyState, KpiCard, PageHeader, Pagination, Tabs, type Column } from '@/components/ui';
import { Amount } from '@/features/money/ui';
import { Code, Units } from '../ui';
import { StockCells } from './ProductsPage';
import type { Charge, ExpansionSettings, Movement, Product } from '../types';
import '../i18n';

type Overview = { products: number; lowStock: number; units: { available: number; reserved: number; receiving: number; damaged: number }; orders: Record<string, number>; inbounds: Record<string, number> };
type Tab = 'products' | 'movements' | 'fees';

/** Brand → Stock: headline numbers, stock per product, the movement ledger and fulfilment fees. */
export default function StockPage() {
  const { t } = useI18n();
  const [s, setS] = useQueryState({ tab: 'products', low: '', page: '1' });
  const tab = (['products', 'movements', 'fees'].includes(s.tab) ? s.tab : 'products') as Tab;
  const page = Number(s.page) || 1;
  const ov = useQuery({ queryKey: ['fulfillment', 'overview'], queryFn: () => api<Overview>('/fulfillment/overview') });
  return (
    <div className="space-y-5">
      <PageHeader title={t('exp.stock.title')} subtitle={t('exp.stock.subtitle')} actions={<Link to="/brand/inbound"><Button variant="outline" icon={<Truck className="h-4 w-4" />}>{t('exp.inbound.new')}</Button></Link>} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label={t('exp.stock.kpi.products')} value={num(ov.data?.products ?? 0)} icon={<Boxes className="h-5 w-5" />} />
        <KpiCard label={t('exp.stock.kpi.available')} value={num(ov.data?.units.available ?? 0)} icon={<PackageCheck className="h-5 w-5" />} />
        <KpiCard label={t('exp.stock.kpi.reserved')} value={num(ov.data?.units.reserved ?? 0)} icon={<PackageOpen className="h-5 w-5" />} tone="sky" />
        <KpiCard label={t('exp.stock.kpi.low')} value={num(ov.data?.lowStock ?? 0)} icon={<AlertTriangle className="h-5 w-5" />} tone={ov.data?.lowStock ? 'red' : 'ink'} />
      </div>
      {!!ov.data?.lowStock && (
        <button type="button" onClick={() => setS({ tab: 'products', low: '1' })} className="flex w-full items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-start text-sm font-medium text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {t('exp.stock.lowBanner', { n: num(ov.data.lowStock) })}
        </button>
      )}
      <Tabs value={tab} onChange={(v) => setS({ tab: v })} tabs={[
        { value: 'products', label: t('exp.stock.byProduct') },
        { value: 'movements', label: t('exp.stock.ledger') },
        { value: 'fees', label: t('exp.stock.fees') },
      ]} />
      {tab === 'products' && <ByProduct low={!!s.low} page={page} onPage={(n) => setS({ page: String(n) })} />}
      {tab === 'movements' && <Movements page={page} onPage={(n) => setS({ page: String(n) })} />}
      {tab === 'fees' && <Fees page={page} onPage={(n) => setS({ page: String(n) })} />}
    </div>
  );
}

function ByProduct({ low, page, onPage }: { low: boolean; page: number; onPage: (n: number) => void }) {
  const { t } = useI18n();
  const list = useQuery({
    queryKey: ['fulfillment', 'products', 'stock', low, page],
    queryFn: () => api<Paginated<Product>>('/fulfillment/products', { query: { lowStock: low ? 'true' : undefined, page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<Product>[] = [
    { key: 'p', header: t('exp.col.product'), cell: (p) => <div><p className="font-medium">{p.name}</p><Code className="text-xs text-ink-500">{p.sku}</Code></div> },
    { key: 'a', header: t('exp.col.available'), align: 'end', cell: (p) => <Units n={p.stock.available} className="font-semibold" /> },
    { key: 'r', header: t('exp.col.reserved'), align: 'end', cell: (p) => <Units n={p.stock.reserved} /> },
    { key: 'd', header: t('exp.col.receiving'), align: 'end', hideBelow: 'md', cell: (p) => <Units n={p.stock.receiving} /> },
    { key: 'k', header: t('exp.col.packing'), align: 'end', hideBelow: 'lg', cell: (p) => <Units n={p.stock.packing} /> },
    { key: 'x', header: t('exp.col.damaged'), align: 'end', hideBelow: 'lg', cell: (p) => <Units n={p.stock.damaged} className={p.stock.damaged ? 'text-red-600' : ''} /> },
    { key: 'f', header: '', cell: (p) => <StockCells p={p} /> },
  ];
  return (
    <Card padded={false}>
      <DataTable columns={columns} rows={list.data?.data} rowKey={(p) => p.id} loading={list.isLoading} error={list.error} onRetry={() => void list.refetch()}
        empty={<EmptyState title={t('exp.products.empty')} description={t('exp.products.emptyHint')} />}
        mobileCard={(p) => (
          <div>
            <div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="truncate font-medium">{p.name}</p><Code className="text-xs text-ink-500">{p.sku}</Code></div><StockCells p={p} /></div>
            <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs">
              <div><p className="font-display text-lg font-bold tabular-nums">{p.stock.available}</p><p className="text-ink-500">{t('exp.col.available')}</p></div>
              <div><p className="font-display text-lg font-bold tabular-nums">{p.stock.reserved}</p><p className="text-ink-500">{t('exp.col.reserved')}</p></div>
              <div><p className="font-display text-lg font-bold tabular-nums">{p.stock.receiving}</p><p className="text-ink-500">{t('exp.col.receiving')}</p></div>
            </div>
          </div>
        )} />
      {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={onPage} />}
    </Card>
  );
}

function Delta({ n }: { n: number }) {
  if (!n) return <span className="text-ink-400">·</span>;
  return <span className={`ltr inline-block font-semibold tabular-nums ${n > 0 ? 'text-turtle-700 dark:text-turtle-300' : 'text-red-600'}`}>{n > 0 ? `+${n}` : n}</span>;
}

export function Movements({ page, onPage, warehouseId, productId }: { page: number; onPage: (n: number) => void; warehouseId?: string; productId?: string }) {
  const { t } = useI18n();
  const list = useQuery({
    queryKey: ['fulfillment', 'movements', page, warehouseId, productId],
    queryFn: () => api<Paginated<Movement>>('/fulfillment/stock/movements', { query: { page, pageSize: 30, warehouseId, productId } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<Movement>[] = [
    { key: 'w', header: t('exp.col.when'), cell: (m) => <span className="whitespace-nowrap text-sm">{dateTime(m.createdAt)}</span> },
    { key: 'p', header: t('exp.col.product'), cell: (m) => <div><p className="font-medium">{m.name}</p><Code className="text-xs text-ink-500">{m.sku}</Code></div> },
    { key: 't', header: t('exp.col.movement'), cell: (m) => <div><Badge tone={m.type === 'DAMAGED' || m.type === 'ADJUSTED' ? 'warning' : 'neutral'}>{t(`exp.mv.${m.type}`)}</Badge>{m.note && <p className="mt-0.5 max-w-xs truncate text-xs text-ink-500">{m.note}</p>}</div> },
    { key: 'l', header: t('exp.col.bin'), hideBelow: 'md', cell: (m) => <Code>{m.locationCode}</Code> },
    { key: 'h', header: t('exp.col.units'), align: 'end', cell: (m) => <Delta n={m.onHandDelta} /> },
    { key: 'r', header: t('exp.col.reserved'), align: 'end', hideBelow: 'sm', cell: (m) => <Delta n={m.reservedDelta} /> },
    { key: 'b', header: t('exp.col.by'), hideBelow: 'lg', cell: (m) => <span className="text-sm text-ink-500">{m.actorName ?? '—'}</span> },
  ];
  return (
    <Card padded={false}>
      <DataTable columns={columns} rows={list.data?.data} rowKey={(m) => m.id} loading={list.isLoading} error={list.error} dense empty={<EmptyState title={t('exp.stock.ledgerEmpty')} />}
        mobileCard={(m) => (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0"><p className="truncate font-medium">{m.name}</p><p className="text-xs text-ink-500">{t(`exp.mv.${m.type}`)} · <Code>{m.locationCode}</Code> · {dateTime(m.createdAt)}</p></div>
            <Delta n={m.onHandDelta || m.reservedDelta} />
          </div>
        )} />
      {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={onPage} />}
    </Card>
  );
}

function Fees({ page, onPage }: { page: number; onPage: (n: number) => void }) {
  const { t } = useI18n();
  const list = useQuery({
    queryKey: ['fulfillment', 'charges', page],
    queryFn: () => api<Paginated<Charge> & { rates?: ExpansionSettings; totals?: Record<string, { totalCents: number; units: number }> }>('/fulfillment/charges', { query: { page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const r = list.data?.rates;
  const columns: Column<Charge>[] = [
    { key: 'd', header: t('exp.col.when'), cell: (c) => dateOnly(c.day) },
    { key: 't', header: t('exp.col.type'), cell: (c) => <Badge tone={c.type === 'STORAGE' ? 'info' : c.type === 'PICK_PACK' ? 'progress' : 'neutral'}>{t(`exp.charge.${c.type}`)}</Badge> },
    { key: 'x', header: t('common.details'), hideBelow: 'md', cell: (c) => <span className="text-sm text-ink-600 dark:text-ink-300">{c.description}</span> },
    { key: 'u', header: t('exp.col.units'), align: 'end', hideBelow: 'sm', cell: (c) => <Units n={c.units} /> },
    { key: 'f', header: t('exp.col.fee'), align: 'end', hideBelow: 'lg', cell: (c) => <Amount cents={c.feeCents} /> },
    { key: 'v', header: t('exp.col.vat'), align: 'end', hideBelow: 'lg', cell: (c) => <Amount cents={c.vatCents} /> },
    { key: 'a', header: t('exp.col.total'), align: 'end', cell: (c) => <Amount cents={c.totalCents} className="font-semibold" /> },
  ];
  return (
    <div className="space-y-3">
      {r && <p className="text-sm text-ink-500">{t('exp.stock.rates', { storage: money(r.storagePerUnitDayCents), order: money(r.pickPackPerOrderCents), item: money(r.pickPackPerItemCents), inbound: money(r.inboundPerUnitCents) })}</p>}
      <Card padded={false}>
        <DataTable columns={columns} rows={list.data?.data} rowKey={(c) => c.id} loading={list.isLoading} error={list.error} empty={<EmptyState title={t('exp.stock.feesEmpty')} />}
          mobileCard={(c) => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0"><p className="font-medium">{t(`exp.charge.${c.type}`)}</p><p className="truncate text-xs text-ink-500">{dateOnly(c.day)} · {c.description}</p></div>
              <Amount cents={c.totalCents} className="font-semibold" />
            </div>
          )} />
        {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={onPage} />}
      </Card>
    </div>
  );
}
