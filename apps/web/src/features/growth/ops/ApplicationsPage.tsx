import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BadgeCheck, Calculator, Gift, Inbox, MessageSquareWarning, Store, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { ago, dateTime, money, num, phone } from '@/lib/format';
import { useDebounced, useQueryState } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { errorMessage, useI18n } from '@/i18n';
import { Button, DataTable, DescriptionList, Drawer, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Select, Skeleton, Tabs, type Column } from '@/components/ui';
import { Code, FilterBar, Notice, ReasonDialog, RequirePermission, Section, Stat, StatGrid } from '@/portals/ops/components/opsb';
import type { AppDocument, BrandAppStatus, BrandApplicationDetail, BrandApplicationRow } from '../api';
import { ApplicationTimeline } from '../ui';
import { BrandStatusBadge, DocumentReview, NoteComposer } from './shared';
import '../i18n';

type ListResponse = Paginated<BrandApplicationRow> & { counts: Partial<Record<BrandAppStatus, number>> };
const TABS: Array<BrandAppStatus | 'ALL'> = ['SUBMITTED', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED', 'ALL'];

export default function ApplicationsPage() {
  return (
    <RequirePermission permission="brands.read">
      <Inner />
    </RequirePermission>
  );
}

function Inner() {
  const { t, pick } = useI18n();
  const [f, setF] = useQueryState({ status: 'SUBMITTED', q: '', page: '1', open: '' });
  const [search, setSearch] = useState(f.q);
  const q = useDebounced(search, 300);
  useEffect(() => { if (q !== f.q) setF({ q }); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useQuery({
    queryKey: ['growth', 'brand-apps', f.status, f.q, f.page],
    queryFn: () => api<ListResponse>('/growth/brand-applications', { query: { status: f.status === 'ALL' ? undefined : f.status, q: f.q || undefined, page: f.page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const counts = list.data?.counts ?? {};
  const columns: Column<BrandApplicationRow>[] = [
    { key: 'code', header: t('growth.ops.col.application'), cell: (a) => <div><Code>{a.code}</Code><p className="mt-0.5 text-xs text-ink-500">{ago(a.submittedAt)}</p></div> },
    { key: 'brand', header: t('growth.ops.col.brand'), cell: (a) => <div className="min-w-0"><p className="truncate font-semibold">{a.businessName}</p><p className="truncate text-xs text-ink-500">{a.ownerName} · <span className="ltr">{phone(a.phone)}</span></p></div> },
    { key: 'type', header: t('growth.ops.col.type'), hideBelow: 'lg', cell: (a) => <div className="text-sm"><p>{t(`growth.business.${a.businessType}`)}</p><p className="text-xs text-ink-500">{t(`growth.volume.${a.monthlyOrders}`)} {t('growth.ops.perMonth')}</p></div> },
    { key: 'zone', header: t('growth.ops.col.zone'), hideBelow: 'md', cell: (a) => pick(a.pickupZone, 'name') },
    { key: 'ref', header: '', hideBelow: 'xl', cell: (a) => (a.referralCode ? <span className="inline-flex items-center gap-1 text-xs text-ink-500"><Gift className="h-3.5 w-3.5" />{a.referralCode}</span> : null) },
    { key: 'status', header: t('common.status'), cell: (a) => <BrandStatusBadge status={a.status} /> },
  ];
  return (
    <div>
      <PageHeader title={t('growth.ops.apps.title')} subtitle={t('growth.ops.apps.subtitle')} />
      <StatGrid cols={4} className="mb-5">
        <Stat label={t('growth.brandStatus.SUBMITTED')} value={num(counts.SUBMITTED ?? 0)} icon={<Inbox />} tone="sand" loading={list.isLoading} active={f.status === 'SUBMITTED'} onClick={() => setF({ status: 'SUBMITTED' })} />
        <Stat label={t('growth.brandStatus.CHANGES_REQUESTED')} value={num(counts.CHANGES_REQUESTED ?? 0)} icon={<MessageSquareWarning />} tone="sky" loading={list.isLoading} active={f.status === 'CHANGES_REQUESTED'} onClick={() => setF({ status: 'CHANGES_REQUESTED' })} />
        <Stat label={t('growth.brandStatus.APPROVED')} value={num(counts.APPROVED ?? 0)} icon={<BadgeCheck />} loading={list.isLoading} active={f.status === 'APPROVED'} onClick={() => setF({ status: 'APPROVED' })} />
        <Stat label={t('growth.brandStatus.REJECTED')} value={num(counts.REJECTED ?? 0)} icon={<XCircle />} tone="red" loading={list.isLoading} active={f.status === 'REJECTED'} onClick={() => setF({ status: 'REJECTED' })} />
      </StatGrid>
      <Tabs className="mb-4" value={f.status as BrandAppStatus | 'ALL'} onChange={(v) => setF({ status: v })} tabs={TABS.map((s) => ({ value: s, label: s === 'ALL' ? t('common.all') : t(`growth.brandStatus.${s}`), count: s === 'ALL' ? undefined : counts[s] }))} />
      <FilterBar search={<Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('growth.ops.apps.searchPh')} aria-label={t('action.search')} />} />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(a) => a.id}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        onRowClick={(a) => setF({ open: a.id, page: f.page })}
        empty={<EmptyState icon={<Store className="h-7 w-7" />} title={t('growth.ops.apps.empty')} description={t('growth.ops.apps.emptyBody')} />}
        mobileCard={(a) => (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Code>{a.code}</Code><BrandStatusBadge status={a.status} /></div>
            <p className="font-semibold">{a.businessName}</p>
            <p className="text-xs text-ink-500">{a.ownerName} · {pick(a.pickupZone, 'name')} · {ago(a.submittedAt)}</p>
          </div>
        )}
        footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : null}
      />
      <ApplicationDrawer id={f.open || null} onClose={() => setF({ open: '', page: f.page })} />
    </div>
  );
}

function ApplicationDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const canManage = can('brands.manage');
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['growth', 'brand-app', id], queryFn: () => api<BrandApplicationDetail>(`/growth/brand-applications/${id}`), enabled: !!id });
  const a = detail.data;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['growth', 'brand-app', id] });
    void qc.invalidateQueries({ queryKey: ['growth', 'brand-apps'] });
  };
  const [dialog, setDialog] = useState<'approve' | 'changes' | 'reject' | null>(null);
  const review = useMutation({
    mutationFn: (v: { doc: AppDocument; status: 'ACCEPTED' | 'REJECTED'; note?: string }) => api(`/growth/brand-applications/${id}/documents/${v.doc.id}/review`, { method: 'POST', body: { status: v.status, note: v.note } }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const note = useMutation({
    mutationFn: (body: string) => api(`/growth/brand-applications/${id}/notes`, { method: 'POST', body: { body } }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const decide = useMutation({
    mutationFn: (v: { action: 'request-changes' | 'reject'; reason: string }) => api(`/growth/brand-applications/${id}/${v.action}`, { method: 'POST', body: { reason: v.reason } }),
    onSuccess: (_, v) => { toast.success(t(v.action === 'reject' ? 'growth.ops.apps.rejected' : 'growth.ops.apps.changesSent')); setDialog(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const open = a && (a.status === 'SUBMITTED' || a.status === 'CHANGES_REQUESTED');
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      width="max-w-2xl"
      title={a ? <span className="flex flex-wrap items-center gap-2">{a.businessName}<BrandStatusBadge status={a.status} /></span> : t('growth.ops.apps.application')}
      footer={a && canManage && open ? (
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" className="!text-red-600" onClick={() => setDialog('reject')}>{t('growth.ops.reject')}</Button>
          <Button variant="outline" onClick={() => setDialog('changes')}>{t('growth.ops.apps.requestChanges')}</Button>
          <Button icon={<BadgeCheck className="h-4 w-4" />} disabled={!a.documentState.allAccepted} title={a.documentState.allAccepted ? undefined : t('growth.ops.apps.acceptDocsFirst')} onClick={() => setDialog('approve')}>{t('growth.ops.apps.approve')}</Button>
        </div>
      ) : undefined}
    >
      {detail.isLoading ? <div className="space-y-3"><Skeleton className="h-20" /><Skeleton className="h-64" /></div> : detail.error ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} /> : a && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-500">
            <Code>{a.code}</Code>
            <span>{t('growth.ops.submitted', { date: dateTime(a.submittedAt) })}</span>
            {a.locale && <span className="uppercase">{a.locale}</span>}
          </div>
          {a.duplicates.length > 0 && (
            <Notice tone="warning" icon={<AlertTriangle />}>
              <p className="font-semibold">{t('growth.ops.dupTitle')}</p>
              <ul className="mt-1 space-y-0.5">
                {a.duplicates.map((d) => (
                  <li key={`${d.kind}-${d.id}`}>
                    {d.kind === 'BRAND' ? <Link to={`/ops/brands/${d.id}`} className="font-semibold underline">{d.name}</Link> : <span className="font-semibold">{d.name}</span>} <span className="ltr">({d.code})</span> · {t('growth.ops.dupSame')} {d.fields.map((x) => t(`growth.f.${x}`)).join(' · ')}
                  </li>
                ))}
              </ul>
            </Notice>
          )}
          {a.status === 'APPROVED' && a.brandId && (
            <Notice tone="success" icon={<BadgeCheck />}>{t('growth.ops.apps.approvedNotice')} <Link to={`/ops/brands/${a.brandId}`} className="font-semibold underline">{t('growth.ops.apps.openBrand')}</Link></Notice>
          )}
          {a.decisionReason && a.status !== 'APPROVED' && <Notice tone={a.status === 'REJECTED' ? 'danger' : 'info'}>{a.decisionReason}</Notice>}
          <Section title={t('growth.status.documents')} subtitle={a.documentState.allAccepted ? t('growth.ops.allAccepted') : t('growth.ops.docsLeft', { n: a.documentState.required.length - a.documents.filter((d) => !d.supersededAt && d.status === 'ACCEPTED').length })}>
            <DocumentReview documents={a.documents} state={a.documentState} canManage={!!canManage && !!open} busyId={review.isPending ? review.variables?.doc.id : null} onReview={(doc, status, n) => review.mutate({ doc, status, note: n })} />
          </Section>
          <Section title={t('growth.status.details')}>
            <DescriptionList
              items={[
                { label: t('growth.f.ownerName'), value: a.ownerName },
                { label: t('growth.f.phone'), value: <span className="ltr">{phone(a.phone)}</span> },
                { label: t('growth.f.email'), value: <span className="ltr break-all">{a.email}</span> },
                { label: t('growth.f.businessType'), value: t(`growth.business.${a.businessType}`) },
                { label: t('growth.f.monthlyOrders'), value: t(`growth.volume.${a.monthlyOrders}`) },
                { label: t('growth.f.pickupZone'), value: a.pickupZone ? pick(a.pickupZone, 'name') : '—' },
                { label: t('growth.f.pickupAddress'), value: a.pickupAddress, full: true },
                { label: t('growth.f.commercialRegNo'), value: <span className="ltr">{a.commercialRegNo ?? '—'}</span> },
                { label: t('growth.f.taxNumber'), value: <span className="ltr">{a.taxNumber ?? '—'}</span> },
              ]}
            />
            {(a.estimate || a.referral) && (
              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                {a.estimate && <span className="inline-flex items-center gap-1.5 rounded-full bg-ink-50 px-3 py-1 font-medium text-ink-600 dark:bg-ink-800 dark:text-ink-300"><Calculator className="h-3.5 w-3.5" />{t('growth.ops.apps.estimate', { fee: money(a.estimate.totalFeesCents), kg: num(a.estimate.weightGrams / 1000) })}</span>}
                {a.referral && <span className="inline-flex items-center gap-1.5 rounded-full bg-lime-100 px-3 py-1 font-medium text-turtle-900"><Gift className="h-3.5 w-3.5" />{t('growth.ops.referredBy', { code: a.referral.code })} · {t(`growth.refStatus.${a.referral.status}`)}</span>}
              </div>
            )}
          </Section>
          <Section title={t('growth.status.history')}>
            {canManage && <div className="mb-4"><NoteComposer busy={note.isPending} onAdd={(b) => note.mutateAsync(b)} /></div>}
            <ApplicationTimeline events={a.events} statusKey={(s) => t(`growth.brandStatus.${s}`)} />
          </Section>
        </div>
      )}
      {a && <ApproveDialog open={dialog === 'approve'} app={a} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
      <ReasonDialog
        open={dialog === 'changes'}
        onClose={() => setDialog(null)}
        title={t('growth.ops.apps.requestChanges')}
        description={t('growth.ops.apps.changesHint')}
        label={t('growth.ops.messageToApplicant')}
        minLength={5}
        loading={decide.isPending}
        confirmLabel={t('growth.ops.apps.sendChanges')}
        onConfirm={(reason) => decide.mutate({ action: 'request-changes', reason })}
      />
      <ReasonDialog
        open={dialog === 'reject'}
        onClose={() => setDialog(null)}
        title={t('growth.ops.apps.rejectTitle')}
        description={t('growth.ops.apps.rejectHint')}
        label={t('growth.ops.messageToApplicant')}
        minLength={5}
        danger
        loading={decide.isPending}
        confirmLabel={t('growth.ops.reject')}
        onConfirm={(reason) => decide.mutate({ action: 'reject', reason })}
      />
    </Drawer>
  );
}

function ApproveDialog({ open, app, onClose, onDone }: { open: boolean; app: BrandApplicationDetail; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [code, setCode] = useState(app.suggestedCode ?? '');
  const [planId, setPlanId] = useState('');
  useEffect(() => { if (open) { setCode(app.suggestedCode ?? ''); setPlanId(''); } }, [open, app.suggestedCode]);
  const plans = useQuery({ queryKey: ['growth', 'plans'], queryFn: () => api<Array<{ id: string; name: string; isDefault: boolean }>>('/pricing/plans'), enabled: open, staleTime: 5 * 60_000, retry: false });
  const approve = useMutation({
    mutationFn: () => api<{ brand: { id: string; code: string; name: string } }>(`/growth/brand-applications/${app.id}/approve`, { method: 'POST', body: { code: code.trim() || undefined, pricingPlanId: planId || undefined } }),
    onSuccess: (r) => { toast.success(t('growth.ops.apps.approvedToast', { code: r.brand.code })); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const codeOk = !code || /^[A-Za-z0-9]{2,12}$/.test(code.trim());
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={t('growth.ops.apps.approveTitle', { name: app.businessName })}
      description={t('growth.ops.apps.approveHint')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={approve.isPending} disabled={!codeOk} onClick={() => approve.mutate()}>{t('growth.ops.apps.approve')}</Button></>}
    >
      <div className="space-y-4">
        <Field label={t('growth.ops.apps.brandCode')} hint={t('growth.ops.apps.brandCodeHint')} error={codeOk ? undefined : t('growth.ops.apps.brandCodeInvalid')}>
          {(id) => <Input id={id} className="ltr font-mono uppercase" maxLength={12} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />}
        </Field>
        {plans.data && (
          <Field label={t('growth.ops.apps.plan')} hint={app.defaultPlan ? t('growth.ops.apps.planHint', { name: app.defaultPlan.name }) : undefined}>
            {(id) => <Select id={id} value={planId} onChange={(e) => setPlanId(e.target.value)} placeholder={t('growth.ops.apps.defaultPlan')} options={plans.data.map((p) => ({ value: p.id, label: p.name }))} />}
          </Field>
        )}
      </div>
    </Modal>
  );
}
