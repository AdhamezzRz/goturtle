import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeftRight, ArrowRight, Clock, PackageOpen, Plus, Truck, Warehouse } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { dateTime, num } from '@/lib/format';
import { useQueryState } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, DataTable, EmptyState, Field, Input, KpiCard, Modal, PageHeader, Pagination, Select, Tabs, Textarea, type Column } from '@/components/ui';
import { Code, ExpState, localName, useMetros } from '../ui';
import type { CandidateGroup, HubRef, Manifest, ManifestStatus } from '../types';
import '../i18n';

const STATUSES: Array<ManifestStatus | ''> = ['', 'OPEN', 'IN_TRANSIT', 'RECEIVING', 'COMPLETED', 'CANCELLED'];
const HUB_KEY = 'gt.ops.transferHub';
interface HubRow { id: string; code: string; name: string; nameAr: string | null; isActive: boolean }
interface Overview { hubId: string | null; outbound: { open: number; inTransit: number }; inbound: { inTransit: number; receiving: number }; waiting: number }

export function useHubs() {
  return useQuery({ queryKey: ['network', 'hubs'], queryFn: () => api<HubRow[]>('/network/hubs'), staleTime: 60_000 });
}

const readHub = () => { try { return localStorage.getItem(HUB_KEY) ?? ''; } catch { return ''; } };

export function HubLabel({ hub }: { hub: HubRef | null | undefined }) {
  const { locale } = useI18n();
  if (!hub) return <span>—</span>;
  return <span className="inline-flex min-w-0 items-center gap-1.5"><Code>{hub.code}</Code><span className="hidden truncate text-ink-500 xl:inline">{localName(locale, hub.name, hub.nameAr)}</span></span>;
}

export function ManifestRoute({ m }: { m: Manifest }) {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <HubLabel hub={m.origin} />
      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ink-400 rtl:rotate-180" />
      <HubLabel hub={m.dest} />
      {m.intercity && <Badge tone="progress">{t('exp.tr.intercity')}</Badge>}
    </span>
  );
}

/** Ops → Transfers: hub-to-hub manifests (line-haul), what is waiting for a truck, and loading a new one. */
export default function TransfersPage() {
  const { t, locale } = useI18n();
  const { me } = useAuth();
  const navigate = useNavigate();
  const hubs = useHubs();
  const metros = useMetros();
  const [s, setS] = useQueryState({ hub: me?.hubId ?? readHub(), status: '', direction: '', metro: '', page: '1' });
  const hubId = me?.hubId ?? s.hub;
  useEffect(() => { try { if (hubId) localStorage.setItem(HUB_KEY, hubId); } catch { /* private mode */ } }, [hubId]);
  const page = Number(s.page) || 1;
  const [creating, setCreating] = useState<string | null>(null);
  const overview = useQuery({ queryKey: ['linehaul', 'overview', hubId], queryFn: () => api<Overview>('/linehaul/manifests/overview', { query: { hubId: hubId || undefined } }), refetchInterval: 30_000 });
  const list = useQuery({
    queryKey: ['linehaul', 'manifests', hubId, s.status, s.direction, s.metro, page],
    queryFn: () => api<Paginated<Manifest> & { counts: Record<string, number> }>('/linehaul/manifests', {
      query: { hubId: hubId || undefined, direction: hubId && s.direction ? s.direction : undefined, status: s.status || undefined, metroId: s.metro || undefined, page, pageSize: 25 },
    }),
    placeholderData: keepPreviousData,
  });
  const o = overview.data;
  const counts = list.data?.counts ?? {};
  const columns: Column<Manifest>[] = [
    { key: 'c', header: t('exp.col.code'), cell: (m) => <Code>{m.code}</Code> },
    { key: 'r', header: `${t('exp.tr.from')} → ${t('exp.tr.to')}`, cell: (m) => <ManifestRoute m={m} /> },
    { key: 's', header: t('common.status'), cell: (m) => <ExpState value={m.status} /> },
    { key: 'n', header: t('exp.col.parcels'), align: 'end', cell: (m) => <div className="whitespace-nowrap tabular-nums"><p className="font-semibold">{num(m.ordersCount)}</p><p className="text-xs text-ink-500">{t('exp.tr.bags', { n: num(m.bagsCount) })}</p></div> },
    { key: 'x', header: t('exp.col.result'), hideBelow: 'lg', cell: (m) => (m.status === 'COMPLETED' || m.status === 'RECEIVING' ? <span className="text-xs text-ink-500">{t('exp.tr.counts', { r: num(m.receivedCount), m: num(m.missingCount), e: num(m.extraCount), d: num(m.damagedCount) })}</span> : <span className="text-ink-400">—</span>) },
    { key: 'd', header: t('exp.col.when'), hideBelow: 'md', cell: (m) => <span className="whitespace-nowrap text-sm text-ink-500">{dateTime(m.dispatchedAt ?? m.createdAt)}</span> },
  ];
  return (
    <div className="space-y-5">
      <PageHeader title={t('exp.tr.title')} subtitle={t('exp.tr.subtitle')}
        actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating('')}>{t('exp.tr.new')}</Button>} />
      <div className="flex flex-wrap gap-2">
        <Select className="w-full sm:w-64" aria-label={t('exp.tr.hub')} value={hubId} disabled={!!me?.hubId} placeholder={t('exp.tr.allHubs')}
          onChange={(e) => setS({ hub: e.target.value, page: '1' })}
          options={(hubs.data ?? []).filter((h) => h.isActive).map((h) => ({ value: h.id, label: `${h.code} · ${localName(locale, h.name, h.nameAr)}` }))} />
        {hubId && (
          <Select className="w-[calc(50%-0.25rem)] sm:w-44" aria-label={t('exp.tr.direction')} value={s.direction} onChange={(e) => setS({ direction: e.target.value, page: '1' })}
            options={[{ value: '', label: t('exp.tr.direction.all') }, { value: 'outbound', label: t('exp.tr.direction.outbound') }, { value: 'inbound', label: t('exp.tr.direction.inbound') }]} />
        )}
        <Select className="w-[calc(50%-0.25rem)] sm:w-44" aria-label={t('exp.tr.city')} value={s.metro} placeholder={t('exp.tr.allCities')} onChange={(e) => setS({ metro: e.target.value, page: '1' })}
          options={(metros.data ?? []).map((m) => ({ value: m.id, label: localName(locale, m.nameEn, m.nameAr) }))} />
      </div>
      {hubId && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard label={t('exp.tr.kpi.waiting')} value={num(o?.waiting ?? 0)} icon={<Clock />} tone="sand" />
          <KpiCard label={t('exp.tr.kpi.open')} value={num(o?.outbound.open ?? 0)} icon={<PackageOpen />} tone="violet" />
          <KpiCard label={t('exp.tr.kpi.out')} value={num(o?.outbound.inTransit ?? 0)} icon={<Truck />} tone="sky" />
          <KpiCard label={t('exp.tr.kpi.in')} value={num((o?.inbound.inTransit ?? 0) + (o?.inbound.receiving ?? 0))} icon={<Warehouse />} tone="turtle" />
        </div>
      )}
      {hubId && <Waiting hubId={hubId} onLoad={(dest) => setCreating(dest)} />}
      <Tabs value={s.status as ManifestStatus | ''} onChange={(v) => setS({ status: v, page: '1' })} tabs={STATUSES.map((v) => ({ value: v, label: v ? t(`exp.st.${v}`) : t('common.all'), count: v ? counts[v] : undefined }))} />
      <Card padded={false}>
        <DataTable columns={columns} rows={list.data?.data} rowKey={(m) => m.id} loading={list.isLoading} error={list.error} onRetry={() => void list.refetch()} onRowClick={(m) => navigate(`/ops/transfers/${m.id}`)}
          empty={<EmptyState icon={<ArrowLeftRight className="h-6 w-6" />} title={t('exp.tr.empty')} />}
          mobileCard={(m) => (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2"><Code>{m.code}</Code><ExpState value={m.status} /></div>
              <ManifestRoute m={m} />
              <p className="text-xs text-ink-500">{t('exp.tr.parcelsBags', { n: num(m.ordersCount), b: num(m.bagsCount) })} · {dateTime(m.dispatchedAt ?? m.createdAt)}</p>
            </div>
          )} />
        {list.data && list.data.meta.totalPages > 1 && <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(n) => setS({ page: String(n) })} />}
      </Card>
      {creating !== null && <CreateManifestModal originHubId={hubId} destHubId={creating} onClose={() => setCreating(null)} onCreated={(id) => navigate(`/ops/transfers/${id}`)} />}
    </div>
  );
}

/** Parcels at this hub that belong to another hub's area, grouped by destination. */
function Waiting({ hubId, onLoad }: { hubId: string; onLoad: (destHubId: string) => void }) {
  const { t, locale } = useI18n();
  const q = useQuery({ queryKey: ['linehaul', 'candidates', hubId], queryFn: () => api<{ groups: CandidateGroup[] }>('/linehaul/manifests/candidates', { query: { hubId } }) });
  const groups = q.data?.groups ?? [];
  return (
    <Card>
      <CardHeader title={t('exp.tr.waiting')} subtitle={t('exp.tr.waitingHint')} />
      {q.isLoading ? <div className="h-16 animate-pulse rounded-xl bg-ink-50 dark:bg-ink-800" /> : !groups.length ? (
        <p className="text-sm text-ink-500">{t('exp.tr.waitingEmpty')}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {groups.map((g) => (
            <div key={g.hub.id} className="flex items-center justify-between gap-3 rounded-xl border border-ink-100 p-3 dark:border-ink-800">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-1.5"><Code>{g.hub.code}</Code>{g.intercity && <Badge tone="progress">{g.metro ? localName(locale, g.metro.nameEn, g.metro.nameAr) : t('exp.tr.intercity')}</Badge>}</p>
                <p className="truncate text-xs text-ink-500">{localName(locale, g.hub.name, g.hub.nameAr)}</p>
                <p className="mt-1 font-display text-xl font-bold tabular-nums">{num(g.count)} <span className="text-sm font-normal text-ink-500">{t('exp.col.parcels')}</span></p>
              </div>
              <Button size="sm" icon={<Truck className="h-4 w-4" />} onClick={() => onLoad(g.hub.id)}>{t('exp.tr.load')}</Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

const VEHICLES = ['VAN', 'TRUCK', 'CAR', 'MOTORCYCLE'] as const;

export function VehicleFields({ f, setF }: { f: { vehicleType: string; vehiclePlate: string; driverName: string; driverPhone: string }; setF: (patch: Partial<{ vehicleType: string; vehiclePlate: string; driverName: string; driverPhone: string }>) => void }) {
  const { t } = useI18n();
  return (
    <>
      <Field label={t('exp.tr.vehicleType')}>{(id) => <Select id={id} value={f.vehicleType} placeholder="—" onChange={(e) => setF({ vehicleType: e.target.value })} options={VEHICLES.map((v) => ({ value: v, label: t(`exp.tr.vehicle.${v}`) }))} />}</Field>
      <Field label={t('exp.tr.plate')}>{(id) => <Input id={id} value={f.vehiclePlate} maxLength={20} onChange={(e) => setF({ vehiclePlate: e.target.value })} placeholder="ط ص ر 1234" />}</Field>
      <Field label={t('exp.tr.driver')}>{(id) => <Input id={id} value={f.driverName} maxLength={120} onChange={(e) => setF({ driverName: e.target.value })} />}</Field>
      <Field label={t('exp.tr.driverPhone')}>{(id) => <Input id={id} className="ltr" inputMode="tel" value={f.driverPhone} maxLength={20} onChange={(e) => setF({ driverPhone: e.target.value })} placeholder="01…" />}</Field>
    </>
  );
}

export const vehicleBody = (f: { vehicleType: string; vehiclePlate: string; driverName: string; driverPhone: string }) => ({
  vehicleType: f.vehicleType || undefined, vehiclePlate: f.vehiclePlate.trim() || undefined, driverName: f.driverName.trim() || undefined, driverPhone: f.driverPhone.trim() || undefined,
});

function CreateManifestModal({ originHubId, destHubId, onClose, onCreated }: { originHubId: string; destHubId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const hubs = useHubs();
  const [dest, setDest] = useState(destHubId);
  const [from, setFrom] = useState(originHubId);
  const [f, setF] = useState({ vehicleType: 'VAN', vehiclePlate: '', driverName: '', driverPhone: '' });
  const [notes, setNotes] = useState('');
  const save = useMutation({
    mutationFn: () => api<Manifest>('/linehaul/manifests', { method: 'POST', body: { originHubId: from, destHubId: dest, ...vehicleBody(f), notes: notes.trim() || undefined } }),
    onSuccess: (m) => { toast.success(t('exp.tr.created', { code: m.code })); void qc.invalidateQueries({ queryKey: ['linehaul'] }); onCreated(m.id); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const hubOptions = (hubs.data ?? []).filter((h) => h.isActive).map((h) => ({ value: h.id, label: `${h.code} · ${localName(locale, h.name, h.nameAr)}` }));
  return (
    <Modal open onClose={onClose} size="lg" title={t('exp.tr.new')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button disabled={!dest || !from || dest === from} loading={save.isPending} onClick={() => save.mutate()}>{t('exp.tr.new')}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('exp.tr.from')} required>{(id) => <Select id={id} value={from} disabled={!!originHubId} placeholder={t('exp.wh.pickHub')} onChange={(e) => setFrom(e.target.value)} options={hubOptions} />}</Field>
        <Field label={t('exp.tr.to')} required>{(id) => <Select id={id} value={dest} placeholder={t('exp.wh.pickHub')} onChange={(e) => setDest(e.target.value)} options={hubOptions.filter((h) => h.value !== from)} />}</Field>
        <VehicleFields f={f} setF={(p) => setF({ ...f, ...p })} />
        <Field label={t('common.notes')} className="sm:col-span-2">{(id) => <Textarea id={id} rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}
