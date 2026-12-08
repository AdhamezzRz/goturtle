import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { MapPin, MapPinOff, ShieldCheck, Siren } from 'lucide-react';
import { INCIDENT_TYPES, type IncidentStatus } from '@goturtle/shared';
import { api, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { usePollInterval, useQueryState } from '@/lib/hooks';
import { ago, num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useI18n } from '@/i18n';
import { Avatar, DataTable, EmptyState, Field, PageHeader, Pagination, Select, StateBadge, type BadgeTone, type Column } from '@/components/ui';
import { Mono, NoAccess, ResponsiveFilters, SearchInput, Segmented } from '../../components/opsa/ui';
import { useHubs } from '../../components/opsa/lookups';
import type { IncidentRow } from './types';
import { useIncidentsLive } from './live';
import './i18n';

const TABS = ['active', 'open', 'acknowledged', 'resolved', 'all'] as const;
type Tab = (typeof TABS)[number];
export const INCIDENT_STATUS_TONE: Record<IncidentStatus, BadgeTone> = { OPEN: 'danger', ACKNOWLEDGED: 'warning', RESOLVED: 'success', CANCELLED: 'neutral' };

/** Type chip: SOS is loud red, urgent types red-ish, the rest neutral. */
export function IncidentTypeChip({ row, className }: { row: Pick<IncidentRow, 'type' | 'priority' | 'status'>; className?: string }) {
  const { t } = useI18n();
  const live = row.status === 'OPEN' || row.status === 'ACKNOWLEDGED';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold',
        row.type === 'SOS'
          ? live ? 'bg-red-600 text-white' : 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
          : row.priority === 'URGENT' ? 'bg-red-50 text-red-700 ring-1 ring-inset ring-red-200 dark:bg-red-950 dark:text-red-300 dark:ring-red-900'
            : row.priority === 'HIGH' ? 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-900'
              : 'bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200',
        className,
      )}
    >
      {row.type === 'SOS' && <Siren className={cn('h-3.5 w-3.5', live && 'animate-pulse')} />}
      {t(`ops.incidents.type.${row.type}`)}
    </span>
  );
}

export default function IncidentsPage() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const navigate = useNavigate();
  const poll = usePollInterval(15_000);
  const [f, setF] = useQueryState({ status: 'active', q: '', type: '', hub: '', page: '1' });
  const hubs = useHubs();
  const allowed = can('couriers.track');
  const tab: Tab = (TABS as readonly string[]).includes(f.status) ? (f.status as Tab) : 'active';
  const query = { status: tab === 'all' ? undefined : tab, q: f.q || undefined, type: f.type || undefined, hubId: f.hub || undefined, page: Number(f.page) || 1, pageSize: 25 };
  const list = useQuery({
    queryKey: ['incidents', 'list', query],
    queryFn: () => api<Paginated<IncidentRow>>('/incidents', { query }),
    placeholderData: keepPreviousData,
    enabled: allowed,
    refetchInterval: poll,
  });
  const live = useIncidentsLive(allowed);
  if (!allowed) return <NoAccess />;
  const active = ['type', 'hub'].filter((k) => f[k as keyof typeof f]).length;
  const counts: Partial<Record<Tab, number>> = live.data ? { active: live.data.open + live.data.acknowledged, open: live.data.open, acknowledged: live.data.acknowledged } : {};

  const where = (r: IncidentRow) => {
    const lat = r.lastLat ?? r.lat;
    const lng = r.lastLng ?? r.lng;
    if (lat == null || lng == null) return <span className="inline-flex items-center gap-1 text-xs text-ink-400"><MapPinOff className="h-3.5 w-3.5" />{t('ops.incidents.noLocation')}</span>;
    return (
      <span className="inline-flex items-center gap-1 text-xs text-ink-600 dark:text-ink-300">
        <MapPin className="h-3.5 w-3.5 text-turtle-600" />
        {r.lastPositionAt ? ago(r.lastPositionAt) : ago(r.createdAt)}
      </span>
    );
  };

  const columns: Column<IncidentRow>[] = [
    {
      key: 'incident',
      header: t('ops.incidents.col.incident'),
      cell: (r) => (
        <div className="max-w-[340px]">
          <p className="flex items-center gap-2"><IncidentTypeChip row={r} /><Mono className="text-xs text-ink-400">{r.code}</Mono></p>
          {r.note && <p className="mt-1 truncate text-sm text-ink-700 dark:text-ink-200">{r.note}</p>}
          {r.order && <Mono className="text-[11px] text-ink-500">{r.order.trackingNumber}</Mono>}
        </div>
      ),
    },
    {
      key: 'hero',
      header: t('ops.incidents.col.hero'),
      cell: (r) => (
        <div className="flex items-center gap-2">
          <Avatar name={r.hero.name} src={r.hero.avatarUrl} size={32} />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{r.hero.name}</p>
            <p className="text-xs text-ink-400"><Mono>{r.hero.code}</Mono>{r.hub && <> · {locale === 'ar' ? r.hub.nameAr ?? r.hub.name : r.hub.name}</>}</p>
          </div>
        </div>
      ),
    },
    { key: 'status', header: t('ops.incidents.col.status'), cell: (r) => <StateBadge value={r.status} map={INCIDENT_STATUS_TONE} label={t(`ops.incidents.status.${r.status}`)} /> },
    { key: 'location', header: t('ops.incidents.col.location'), hideBelow: 'lg', cell: where },
    { key: 'when', header: t('ops.incidents.col.when'), hideBelow: 'md', cell: (r) => <span className="text-sm text-ink-600 dark:text-ink-300">{ago(r.createdAt)}</span> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader title={t('ops.incidents.title')} subtitle={t('ops.incidents.subtitle')} />
      <Segmented
        value={tab}
        onChange={(v) => setF({ status: v, page: '1' })}
        options={TABS.map((s) => ({ value: s, label: t(`ops.incidents.tab.${s}`), count: counts[s] ?? (s === tab ? list.data?.meta.total : undefined) }))}
      />
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={f.q} onChange={(v) => setF({ q: v, page: '1' })} placeholder={t('ops.incidents.search')} className="min-w-0 flex-1 md:max-w-sm" />
        <ResponsiveFilters active={active} onClear={() => setF({ type: '', hub: '', page: '1' })} cols={2}>
          <Field label={t('ops.incidents.f.type')}>
            {(id) => <Select id={id} value={f.type} onChange={(e) => setF({ type: e.target.value, page: '1' })} placeholder={t('ops.opsa.any')} options={INCIDENT_TYPES.map((k) => ({ value: k, label: t(`ops.incidents.type.${k}`) }))} />}
          </Field>
          <Field label={t('ops.incidents.f.hub')}>
            {(id) => <Select id={id} value={f.hub} onChange={(e) => setF({ hub: e.target.value, page: '1' })} placeholder={t('ops.opsa.any')} options={(hubs.data ?? []).map((h) => ({ value: h.id, label: locale === 'ar' ? h.nameAr ?? h.name : h.name }))} />}
          </Field>
        </ResponsiveFilters>
      </div>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        onRowClick={(r) => navigate(`/ops/incidents/${r.id}`)}
        empty={<EmptyState icon={<ShieldCheck className="h-7 w-7" />} title={t('ops.incidents.empty')} description={t('ops.incidents.emptyHint')} />}
        mobileCard={(r) => (
          <div className={cn('space-y-1.5', r.type === 'SOS' && r.status !== 'RESOLVED' && r.status !== 'CANCELLED' && '-m-1 rounded-lg bg-red-50 p-1 dark:bg-red-950/40')}>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2"><IncidentTypeChip row={r} /><Mono className="text-xs text-ink-400">{r.code}</Mono></span>
              <StateBadge value={r.status} map={INCIDENT_STATUS_TONE} label={t(`ops.incidents.status.${r.status}`)} />
            </div>
            <p className="font-medium">{r.hero.name} <Mono className="text-xs text-ink-400">{r.hero.code}</Mono></p>
            {r.note && <p className="truncate text-sm text-ink-600 dark:text-ink-300">{r.note}</p>}
            <div className="flex items-center justify-between gap-2 text-xs text-ink-500">
              {where(r)}
              <span>{ago(r.createdAt)}</span>
            </div>
          </div>
        )}
        footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : list.data ? <div className="border-t border-ink-100 px-4 py-2 text-xs text-ink-500 dark:border-ink-800">{t('common.rows', { n: num(list.data.meta.total) })}</div> : undefined}
      />
    </div>
  );
}
