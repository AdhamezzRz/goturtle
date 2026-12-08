import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Bike, Gift, Hourglass, RefreshCw, Store, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { dateOnly, money, num } from '@/lib/format';
import { useDebounced, useQueryState } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, DataTable, EmptyState, Input, PageHeader, Pagination, ProgressBar, Select, type BadgeTone, type Column } from '@/components/ui';
import { Code, FilterBar, FilterField, RequirePermission, Stat, StatGrid } from '@/portals/ops/components/opsb';
import type { PartyType, ReferralRow, ReferralStatus } from '../api';
import '../i18n';

type Report = Paginated<ReferralRow> & { totals: { pending: number; joined: number; paid: number; void: number; paidCents: number } };
const STATUS_TONE: Record<ReferralStatus, BadgeTone> = { PENDING: 'warning', JOINED: 'info', PAID: 'success', VOID: 'neutral' };

export function ReferralStatusBadge({ status }: { status: ReferralStatus }) {
  const { t } = useI18n();
  return <Badge tone={STATUS_TONE[status]} dot>{t(`growth.refStatus.${status}`)}</Badge>;
}

export default function ReferralsPage() {
  return (
    <RequirePermission permission="finance.read">
      <Inner />
    </RequirePermission>
  );
}

const partyIcon = (p: PartyType) => (p === 'BRAND' ? <Store className="h-3.5 w-3.5 shrink-0" /> : <Bike className="h-3.5 w-3.5 shrink-0" />);

function Inner() {
  const { t, dir } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [f, setF] = useQueryState({ status: '', referrerType: '', refereeType: '', q: '', page: '1' });
  const [search, setSearch] = useState(f.q);
  const q = useDebounced(search, 300);
  useEffect(() => { if (q !== f.q) setF({ q }); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const report = useQuery({
    queryKey: ['growth', 'referrals', f],
    queryFn: () => api<Report>('/growth/referrals', { query: { status: f.status || undefined, referrerType: f.referrerType || undefined, refereeType: f.refereeType || undefined, q: f.q || undefined, page: f.page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const recheck = useMutation({
    mutationFn: () => api<{ checked: number; paid: number }>('/growth/referrals/recheck', { method: 'POST' }),
    onSuccess: (r) => { toast.success(t('growth.ops.ref.rechecked', { checked: num(r.checked), paid: num(r.paid) })); void qc.invalidateQueries({ queryKey: ['growth', 'referrals'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const totals = report.data?.totals;
  const party = (p: PartyType) => t(`growth.ops.ref.party.${p}`);
  const columns: Column<ReferralRow>[] = [
    { key: 'code', header: t('growth.ops.ref.code'), cell: (r) => <div><Code>{r.code}</Code><p className="mt-0.5 text-xs text-ink-500">{dateOnly(r.createdAt)}</p></div> },
    {
      key: 'referrer', header: t('growth.ops.ref.referrer'), cell: (r) => (
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 truncate font-semibold">{partyIcon(r.referrer.type)}{r.referrer.type === 'BRAND' ? <Link to={`/ops/brands/${r.referrer.id}`} onClick={(e) => e.stopPropagation()} className="truncate hover:underline">{r.referrer.name ?? '—'}</Link> : <Link to={`/ops/heroes/${r.referrer.id}`} onClick={(e) => e.stopPropagation()} className="truncate hover:underline">{r.referrer.name ?? '—'}</Link>}</p>
          <p className="text-xs text-ink-500">{party(r.referrer.type)}{r.referrer.code ? <> · <span className="ltr">{r.referrer.code}</span></> : null}</p>
        </div>
      ),
    },
    { key: 'referee', header: t('growth.ops.ref.referee'), cell: (r) => <div className="min-w-0"><p className="flex items-center gap-1.5 truncate">{partyIcon(r.referee.type)}{r.referee.name}</p><p className="text-xs text-ink-500">{party(r.referee.type)}</p></div> },
    {
      key: 'progress', header: t('growth.ops.ref.progress'), hideBelow: 'md', cell: (r) => (
        r.status === 'VOID' ? <span className="text-xs text-ink-500">{r.voidReason ?? '—'}</span>
          : r.status === 'PENDING' ? <span className="text-xs text-ink-500">{t('growth.ops.ref.notJoined')}</span>
          : <div className="w-32"><ProgressBar value={Math.min(100, (r.progressCount / Math.max(1, r.targetCount)) * 100)} /><p className="ltr mt-1 text-xs text-ink-500">{num(r.progressCount)} / {num(r.targetCount)}</p></div>
      ),
    },
    { key: 'bonus', header: t('growth.ops.ref.bonus'), align: 'end', cell: (r) => <span className={r.status === 'PAID' ? 'font-semibold text-turtle-700 dark:text-turtle-400' : 'text-ink-500'}>{money(r.bonusCents)}</span> },
    { key: 'status', header: t('common.status'), cell: (r) => <ReferralStatusBadge status={r.status} /> },
  ];
  return (
    <div>
      <PageHeader
        title={t('growth.ops.ref.title')}
        subtitle={t('growth.ops.ref.subtitle')}
        actions={can('finance.manage') ? <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />} loading={recheck.isPending} onClick={() => recheck.mutate()}>{t('growth.ops.ref.recheck')}</Button> : undefined}
      />
      <StatGrid cols={4} className="mb-5">
        <Stat label={t('growth.refStatus.PENDING')} value={num(totals?.pending ?? 0)} icon={<Hourglass />} tone="sand" loading={report.isLoading} active={f.status === 'PENDING'} onClick={() => setF({ status: f.status === 'PENDING' ? '' : 'PENDING' })} />
        <Stat label={t('growth.refStatus.JOINED')} value={num(totals?.joined ?? 0)} icon={<Gift />} tone="sky" loading={report.isLoading} active={f.status === 'JOINED'} onClick={() => setF({ status: f.status === 'JOINED' ? '' : 'JOINED' })} />
        <Stat label={t('growth.ops.ref.paidOut')} value={money(totals?.paidCents ?? 0)} hint={t('growth.ops.ref.nPaid', { n: num(totals?.paid ?? 0) })} icon={<Wallet />} loading={report.isLoading} active={f.status === 'PAID'} onClick={() => setF({ status: f.status === 'PAID' ? '' : 'PAID' })} />
        <Stat label={t('growth.refStatus.VOID')} value={num(totals?.void ?? 0)} icon={<Ban />} tone="ink" loading={report.isLoading} active={f.status === 'VOID'} onClick={() => setF({ status: f.status === 'VOID' ? '' : 'VOID' })} />
      </StatGrid>
      <FilterBar
        search={<Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('growth.ops.ref.searchPh')} aria-label={t('action.search')} />}
        activeCount={[f.status, f.referrerType, f.refereeType].filter(Boolean).length}
        onClear={() => setF({ status: '', referrerType: '', refereeType: '' })}
      >
        <FilterField label={t('common.status')}>
          <Select value={f.status} onChange={(e) => setF({ status: e.target.value })} placeholder={t('common.all')} options={(['PENDING', 'JOINED', 'PAID', 'VOID'] as const).map((s) => ({ value: s, label: t(`growth.refStatus.${s}`) }))} aria-label={t('common.status')} />
        </FilterField>
        <FilterField label={t('growth.ops.ref.referrer')}>
          <Select value={f.referrerType} onChange={(e) => setF({ referrerType: e.target.value })} placeholder={t('growth.ops.ref.anyReferrer')} options={(['BRAND', 'COURIER'] as const).map((p) => ({ value: p, label: party(p) }))} aria-label={t('growth.ops.ref.referrer')} />
        </FilterField>
        <FilterField label={t('growth.ops.ref.referee')}>
          <Select value={f.refereeType} onChange={(e) => setF({ refereeType: e.target.value })} placeholder={t('growth.ops.ref.anyReferee')} options={(['BRAND', 'COURIER'] as const).map((p) => ({ value: p, label: party(p) }))} aria-label={t('growth.ops.ref.referee')} />
        </FilterField>
      </FilterBar>
      <DataTable
        columns={columns}
        rows={report.data?.data}
        rowKey={(r) => r.id}
        loading={report.isLoading}
        error={report.error}
        onRetry={() => report.refetch()}
        empty={<EmptyState icon={<Gift className="h-7 w-7" />} title={t('growth.ops.ref.empty')} description={t('growth.ops.ref.emptyBody')} />}
        mobileCard={(r) => (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Code>{r.code}</Code><ReferralStatusBadge status={r.status} /></div>
            <p className="flex items-center gap-1.5 text-sm">{partyIcon(r.referrer.type)}<span className="font-semibold">{r.referrer.name ?? '—'}</span><span className="text-ink-400">{dir === 'rtl' ? '←' : '→'}</span>{r.referee.name}</p>
            <p className="flex items-center justify-between text-xs text-ink-500"><span className="ltr">{num(r.progressCount)} / {num(r.targetCount)}</span><span>{money(r.bonusCents)}</span></p>
          </div>
        )}
        footer={report.data && report.data.meta.totalPages > 1 ? <Pagination page={report.data.meta.page} totalPages={report.data.meta.totalPages} total={report.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : null}
      />
    </div>
  );
}
