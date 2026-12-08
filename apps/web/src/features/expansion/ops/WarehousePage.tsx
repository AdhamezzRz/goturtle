import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDownToLine, Boxes, ClipboardCheck, Grid3x3, PackageCheck, PackageOpen, Warehouse as WarehouseIcon } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { dateOnly, num } from '@/lib/format';
import { useQueryState } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, DataTable, EmptyState, Field, KpiCard, Modal, PageHeader, Pagination, Select, Tabs, type Column } from '@/components/ui';
import { Code, ExpState, localName, Units, useWarehouses, WarehouseSelect } from '../ui';
import { Movements } from '../brand/StockPage';
import { FulfilmentDrawer, useFulfilmentList } from '../brand/FulfilmentPage';
import { CountModal, GenerateBinsModal, PackModal, PutAwayRowForm, ReceiveModal, ReturnModal } from './floor';
import type { FoStatus, FulfilmentOrder, Inbound, Location, PutAwayRow, StockRow } from '../types';
import '../i18n';

type Tab = 'receiving' | 'putaway' | 'pick' | 'inventory' | 'bins';
interface Overview { orders: Record<string, number>; floor?: { inboundAnnounced: number; inboundReceiving: number; putAwayUnits: number } }

/** Ops → Warehouse: the fulfilment floor of one warehouse, tab per station. */
export default function WarehousePage() {
  const { t } = useI18n();
  const { me } = useAuth();
  const warehouses = useWarehouses();
  const [s, setS] = useQueryState({ wh: '', tab: 'receiving' });
  const list = warehouses.data ?? [];
  const fallback = list.find((w) => w.hubId === me?.hubId) ?? list[0];
  const wh = list.find((w) => w.id === s.wh) ?? fallback;
  const [opening, setOpening] = useState(false);
  const overview = useQuery({
    queryKey: ['fulfillment', 'overview', 'ops', wh?.id],
    queryFn: () => api<Overview>('/fulfillment/overview', { query: { warehouseId: wh!.id } }),
    enabled: !!wh,
    refetchInterval: 30_000,
  });

  if (warehouses.isLoading) return <PageHeader title={t('exp.wh.title')} subtitle={t('exp.wh.subtitle')} />;
  if (!wh) {
    return (
      <div className="space-y-5">
        <PageHeader title={t('exp.wh.title')} subtitle={t('exp.wh.subtitle')} />
        <Card><EmptyState icon={<WarehouseIcon className="h-6 w-6" />} title={t('exp.wh.none')} description={t('exp.wh.noneHint')} action={<Button onClick={() => setOpening(true)}>{t('exp.wh.open')}</Button>} /></Card>
        {opening && <OpenWarehouseModal onClose={() => setOpening(false)} onOpened={(id) => setS({ wh: id })} />}
      </div>
    );
  }
  const o = overview.data;
  const tab = (['receiving', 'putaway', 'pick', 'inventory', 'bins'] as Tab[]).includes(s.tab as Tab) ? (s.tab as Tab) : 'receiving';
  return (
    <div className="space-y-5">
      <PageHeader
        title={t('exp.wh.title')}
        subtitle={t('exp.wh.subtitle')}
        actions={
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            <WarehouseSelect className="min-w-0 flex-1 sm:w-64" value={wh.id} onChange={(v) => setS({ wh: v })} />
            <Button variant="outline" onClick={() => setOpening(true)}>{t('exp.wh.open')}</Button>
          </div>
        }
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label={t('exp.wh.kpi.inbound')} value={num((o?.floor?.inboundAnnounced ?? 0) + (o?.floor?.inboundReceiving ?? 0))} icon={<ArrowDownToLine />} tone="sky" />
        <KpiCard label={t('exp.wh.kpi.putaway')} value={num(o?.floor?.putAwayUnits ?? 0)} icon={<Boxes />} tone="sand" />
        <KpiCard label={t('exp.wh.kpi.pick')} value={num((o?.orders.RESERVED ?? 0) + (o?.orders.PICKING ?? 0))} icon={<ClipboardCheck />} tone="violet" />
        <KpiCard label={t('exp.wh.kpi.pack')} value={num(o?.orders.PICKED ?? 0)} icon={<PackageCheck />} tone="turtle" />
      </div>
      <Tabs
        value={tab}
        onChange={(v) => setS({ tab: v })}
        tabs={[
          { value: 'receiving', label: t('exp.wh.tab.receiving'), count: (o?.floor?.inboundAnnounced ?? 0) + (o?.floor?.inboundReceiving ?? 0) || undefined },
          { value: 'putaway', label: t('exp.wh.tab.putaway'), count: o?.floor?.putAwayUnits || undefined },
          { value: 'pick', label: t('exp.wh.tab.pick'), count: (o?.orders.RESERVED ?? 0) + (o?.orders.PICKING ?? 0) + (o?.orders.PICKED ?? 0) || undefined },
          { value: 'inventory', label: t('exp.wh.tab.inventory') },
          { value: 'bins', label: t('exp.wh.tab.bins') },
        ]}
      />
      {tab === 'receiving' && <ReceivingTab warehouseId={wh.id} />}
      {tab === 'putaway' && <PutAwayTab warehouseId={wh.id} />}
      {tab === 'pick' && <PickPackTab warehouseId={wh.id} />}
      {tab === 'inventory' && <InventoryTab warehouseId={wh.id} />}
      {tab === 'bins' && <BinsTab warehouseId={wh.id} />}
      {opening && <OpenWarehouseModal onClose={() => setOpening(false)} onOpened={(id) => setS({ wh: id })} />}
    </div>
  );
}

// ------------------------------------------------------------------ receiving

function ReceivingTab({ warehouseId }: { warehouseId: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<Inbound | null>(null);
  const fetchStatus = (status: string) => api<Paginated<Inbound>>('/fulfillment/inbounds', { query: { warehouseId, status, pageSize: 100, order: 'asc' } });
  const q = useQuery({
    queryKey: ['fulfillment', 'inbounds', 'floor', warehouseId],
    queryFn: async () => {
      const [a, b] = await Promise.all([fetchStatus('RECEIVING'), fetchStatus('ANNOUNCED')]);
      return [...a.data, ...b.data];
    },
  });
  const columns: Column<Inbound>[] = [
    { key: 'c', header: t('exp.col.code'), cell: (r) => <div><Code>{r.code}</Code>{r.reference && <p className="text-xs text-ink-500">{r.reference}</p>}</div> },
    { key: 'b', header: t('exp.col.brand'), cell: (r) => r.brand?.name ?? '—' },
    { key: 'd', header: t('exp.f.expectedDate'), hideBelow: 'md', cell: (r) => (r.expectedDate ? dateOnly(r.expectedDate) : '—') },
    { key: 'u', header: t('exp.col.received'), align: 'end', cell: (r) => <span className="tabular-nums">{num(r.receivedUnits)} / {num(r.expectedUnits)}</span> },
    { key: 's', header: t('common.status'), hideBelow: 'sm', cell: (r) => <ExpState value={r.status} /> },
    { key: 'a', header: '', align: 'end', cell: (r) => <Button size="sm" onClick={(e) => { e.stopPropagation(); setOpen(r); }}>{t('exp.wh.receive')}</Button> },
  ];
  return (
    <Card padded={false}>
      <DataTable columns={columns} rows={q.data} rowKey={(r) => r.id} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} onRowClick={setOpen}
        empty={<EmptyState icon={<ArrowDownToLine className="h-6 w-6" />} title={t('exp.wh.noInbound')} />}
        mobileCard={(r) => (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0"><Code>{r.code}</Code><p className="truncate text-sm">{r.brand?.name}</p><p className="text-xs text-ink-500">{num(r.receivedUnits)} / {num(r.expectedUnits)} · <ExpState value={r.status} /></p></div>
            <Button size="sm" onClick={(e) => { e.stopPropagation(); setOpen(r); }}>{t('exp.wh.receive')}</Button>
          </div>
        )} />
      {open && <ReceiveModal inbound={open} onClose={() => setOpen(null)} />}
    </Card>
  );
}

// ------------------------------------------------------------------ put-away

function PutAwayTab({ warehouseId }: { warehouseId: string }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['fulfillment', 'putaway', warehouseId], queryFn: () => api<PutAwayRow[]>('/fulfillment/putaway', { query: { warehouseId } }) });
  if (q.isLoading || q.error || !q.data?.length) {
    return (
      <Card padded={false}>
        <DataTable columns={[]} rows={q.data} rowKey={(r: PutAwayRow) => r.productId} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} empty={<EmptyState icon={<Boxes className="h-6 w-6" />} title={t('exp.wh.dockEmpty')} />} />
      </Card>
    );
  }
  return (
    <Card padded={false} className="divide-y divide-ink-100 dark:divide-ink-800">
      {q.data.map((r) => <PutAwayRowForm key={`${r.productId}:${r.qty}`} row={r} warehouseId={warehouseId} />)}
    </Card>
  );
}

// ------------------------------------------------------------------ pick & pack

const PICK_TABS: FoStatus[] = ['RESERVED', 'PICKING', 'PICKED', 'HANDED_OFF'];

function PickPackTab({ warehouseId }: { warehouseId: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [status, setStatus] = useState<FoStatus>('RESERVED');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [packing, setPacking] = useState<FulfilmentOrder | null>(null);
  const [returning, setReturning] = useState<FulfilmentOrder | null>(null);
  useEffect(() => setPage(1), [status]);
  const list = useFulfilmentList({ warehouseId, status, page, pageSize: 25, order: status === 'HANDED_OFF' ? 'desc' : 'asc' });
  const counts = list.data?.counts ?? {};
  const pick = useMutation({
    mutationFn: (id: string) => api<FulfilmentOrder>(`/fulfillment/orders/${id}/pick`, { method: 'POST', body: {} }),
    onSuccess: (r) => { toast.success(`${r.code}: ${t('exp.wh.picked')}`); void qc.invalidateQueries({ queryKey: ['fulfillment'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const action = (r: FulfilmentOrder) => {
    if (r.status === 'RESERVED' || r.status === 'PICKING') return <Button size="sm" loading={pick.isPending && pick.variables === r.id} onClick={(e) => { e.stopPropagation(); pick.mutate(r.id); }}>{t('exp.wh.pick')}</Button>;
    if (r.status === 'PICKED') return <Button size="sm" icon={<PackageCheck className="h-4 w-4" />} onClick={(e) => { e.stopPropagation(); setPacking(r); }}>{t('exp.wh.pack')}</Button>;
    if (r.status === 'HANDED_OFF' && (r.order?.status === 'RETURN_PENDING' || r.order?.status === 'CANCELLED')) return <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setReturning(r); }}>{t('exp.wh.returnToStock')}</Button>;
    return null;
  };
  const columns: Column<FulfilmentOrder>[] = [
    { key: 'c', header: t('exp.col.code'), cell: (r) => <Code>{r.code}</Code> },
    { key: 'b', header: t('exp.col.brand'), hideBelow: 'md', cell: (r) => r.brand?.name ?? '—' },
    { key: 'r', header: t('exp.col.recipient'), hideBelow: 'lg', cell: (r) => <span className="block max-w-[16rem] truncate">{r.recipientName}</span> },
    { key: 'u', header: t('exp.col.units'), align: 'end', cell: (r) => <Units n={r.unitsCount} /> },
    { key: 'o', header: t('exp.fo.delivery'), hideBelow: 'lg', cell: (r) => (r.order ? <Code>{r.order.trackingNumber}</Code> : <ExpState value={r.status} />) },
    { key: 'a', header: '', align: 'end', cell: action },
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {PICK_TABS.map((v) => (
          <button key={v} type="button" onClick={() => setStatus(v)} className={`rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${status === v ? 'border-turtle-600 bg-turtle-50 text-turtle-800 dark:bg-turtle-900/40 dark:text-turtle-200' : 'border-ink-200 text-ink-600 hover:border-ink-300 dark:border-ink-700 dark:text-ink-300'}`}>
            {t(`exp.st.${v}`)}{counts[v] ? <span className="ms-1.5 tabular-nums opacity-70">{num(counts[v])}</span> : null}
          </button>
        ))}
      </div>
      <Card padded={false}>
        <DataTable columns={columns} rows={list.data?.data} rowKey={(r) => r.id} loading={list.isLoading} error={list.error} onRetry={() => void list.refetch()} onRowClick={(r) => setOpen(r.id)}
          empty={<EmptyState icon={<PackageOpen className="h-6 w-6" />} title={t('exp.wh.noOrders')} />}
          mobileCard={(r) => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0"><Code>{r.code}</Code><p className="truncate text-xs text-ink-500">{r.brand?.name} · {t('exp.units', { n: num(r.unitsCount) })}</p></div>
              {action(r)}
            </div>
          )} />
        {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={setPage} />}
      </Card>
      <FulfilmentDrawer id={open} onClose={() => setOpen(null)} orderLink={(id) => `/ops/orders/${id}`} actions={(o) => action(o)} />
      {packing && <PackModal order={packing} onClose={() => setPacking(null)} />}
      {returning && <ReturnModal order={returning} onClose={() => setReturning(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ inventory

function InventoryTab({ warehouseId }: { warehouseId: string }) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const [mvPage, setMvPage] = useState(1);
  const [counting, setCounting] = useState<StockRow | null>(null);
  const list = useQuery({
    queryKey: ['fulfillment', 'stock', warehouseId, page],
    queryFn: () => api<Paginated<StockRow>>('/fulfillment/stock', { query: { warehouseId, page, pageSize: 50 } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<StockRow>[] = [
    { key: 'p', header: t('exp.col.product'), cell: (r) => <div className="min-w-0"><p className="truncate font-medium">{r.name}</p><Code className="text-xs text-ink-500">{r.sku}</Code></div> },
    { key: 'l', header: t('exp.col.bin'), cell: (r) => <div className="flex flex-wrap items-center gap-1.5"><Code>{r.locationCode}</Code>{r.kind !== 'STORAGE' && <Badge tone={r.kind === 'DAMAGED' ? 'danger' : 'neutral'}>{t(`exp.wh.kind.${r.kind}`)}</Badge>}</div> },
    { key: 'b', header: t('exp.col.brand'), hideBelow: 'lg', cell: (r) => r.brand?.name ?? '—' },
    { key: 'h', header: t('exp.col.onHand'), align: 'end', cell: (r) => <Units n={r.onHand} className="font-semibold" /> },
    { key: 'r', header: t('exp.col.reserved'), align: 'end', hideBelow: 'md', cell: (r) => <Units n={r.reserved} /> },
    { key: 'a', header: '', align: 'end', cell: (r) => (r.kind === 'STORAGE' ? <Button size="sm" variant="outline" onClick={() => setCounting(r)}>{t('exp.wh.count')}</Button> : null) },
  ];
  return (
    <div className="space-y-5">
      <Card padded={false}>
        <DataTable columns={columns} rows={list.data?.data} rowKey={(r) => r.id} loading={list.isLoading} error={list.error} onRetry={() => void list.refetch()} dense
          empty={<EmptyState icon={<Boxes className="h-6 w-6" />} title={t('exp.wh.emptyStock')} />}
          mobileCard={(r) => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0"><p className="truncate font-medium">{r.name}</p><p className="text-xs text-ink-500"><Code>{r.locationCode}</Code> · {r.sku}</p></div>
              <div className="flex shrink-0 items-center gap-2"><span className="font-display text-lg font-bold tabular-nums">{num(r.onHand)}</span>{r.kind === 'STORAGE' && <Button size="xs" variant="outline" onClick={() => setCounting(r)}>{t('exp.wh.count')}</Button>}</div>
            </div>
          )} />
        {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={setPage} />}
      </Card>
      <section>
        <h2 className="mb-2 font-display text-lg font-bold">{t('exp.stock.ledger')}</h2>
        <Movements page={mvPage} onPage={setMvPage} warehouseId={warehouseId} />
      </section>
      {counting && <CountModal row={counting} warehouseId={warehouseId} onClose={() => setCounting(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ bins

function BinsTab({ warehouseId }: { warehouseId: string }) {
  const { t } = useI18n();
  const [generating, setGenerating] = useState(false);
  const q = useQuery({ queryKey: ['fulfillment', 'locations', warehouseId], queryFn: () => api<Location[]>(`/fulfillment/warehouses/${warehouseId}/locations`) });
  const system = (q.data ?? []).filter((l) => l.kind !== 'STORAGE');
  const storage = (q.data ?? []).filter((l) => l.kind === 'STORAGE');
  const zones = [...new Set(storage.map((l) => l.zone ?? '—'))];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {system.map((l) => (
            <div key={l.id} className="rounded-xl border border-ink-100 px-3 py-2 text-sm dark:border-ink-800">
              <p className="font-medium">{t(`exp.wh.kind.${l.kind}`)}</p>
              <p className="text-xs text-ink-500">{t('exp.wh.binUnits', { n: num(l.units), s: num(l.skus) })}</p>
            </div>
          ))}
        </div>
        <Button icon={<Grid3x3 className="h-4 w-4" />} onClick={() => setGenerating(true)}>{t('exp.wh.generate')}</Button>
      </div>
      {q.isLoading ? <Card><div className="h-24 animate-pulse rounded-xl bg-ink-50 dark:bg-ink-800" /></Card> : !storage.length ? (
        <Card><EmptyState icon={<Grid3x3 className="h-6 w-6" />} title={t('exp.wh.noBins')} action={<Button onClick={() => setGenerating(true)}>{t('exp.wh.generate')}</Button>} /></Card>
      ) : zones.map((z) => (
        <Card key={z}>
          <h3 className="mb-3 font-display font-bold">{t('exp.wh.zoneTitle', { z })}</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
            {storage.filter((l) => (l.zone ?? '—') === z).map((l) => (
              <div key={l.id} className={`rounded-xl border px-3 py-2 ${l.units ? 'border-turtle-200 bg-turtle-50/60 dark:border-turtle-800 dark:bg-turtle-900/20' : 'border-ink-100 dark:border-ink-800'}`}>
                <Code>{l.code}</Code>
                <p className="text-xs text-ink-500">{l.units ? t('exp.wh.binUnits', { n: num(l.units), s: num(l.skus) }) : t('exp.wh.binEmpty')}</p>
              </div>
            ))}
          </div>
        </Card>
      ))}
      {generating && <GenerateBinsModal warehouseId={warehouseId} existingZones={zones} onClose={() => setGenerating(false)} />}
    </div>
  );
}

// ------------------------------------------------------------------ open a warehouse

interface HubRow { id: string; code: string; name: string; nameAr: string | null; isActive: boolean }

function OpenWarehouseModal({ onClose, onOpened }: { onClose: () => void; onOpened: (id: string) => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const warehouses = useWarehouses();
  const hubs = useQuery({ queryKey: ['network', 'hubs'], queryFn: () => api<HubRow[]>('/network/hubs') });
  const taken = new Set((warehouses.data ?? []).map((w) => w.hubId));
  const options = (hubs.data ?? []).filter((h) => h.isActive && !taken.has(h.id)).map((h) => ({ value: h.id, label: `${h.code} · ${localName(locale, h.name, h.nameAr)}` }));
  const [hubId, setHubId] = useState('');
  const save = useMutation({
    mutationFn: () => api<{ id: string; code: string }>('/fulfillment/warehouses', { method: 'POST', body: { hubId } }),
    onSuccess: (w) => { toast.success(t('exp.wh.opened', { code: w.code })); void qc.invalidateQueries({ queryKey: ['fulfillment'] }); onOpened(w.id); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} size="sm" title={t('exp.wh.open')} footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button disabled={!hubId} loading={save.isPending} onClick={() => save.mutate()}>{t('exp.wh.open')}</Button></>}>
      <p className="mb-4 text-sm text-ink-500">{t('exp.wh.noneHint')}</p>
      <Field label={t('exp.wh.hub')} required>{(id) => <Select id={id} value={hubId} placeholder={t('exp.wh.pickHub')} options={options} onChange={(e) => setHubId(e.target.value)} />}</Field>
      {!options.length && !hubs.isLoading && <p className="mt-2 text-xs text-ink-500">{t('exp.wh.allHubsHave')}</p>}
    </Modal>
  );
}
