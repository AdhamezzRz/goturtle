import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Bike, CalendarClock, CheckCircle2, ClipboardList, GraduationCap, Gift, KanbanSquare, MapPin, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import { EmploymentType } from '@goturtle/shared';
import { api, type Paginated } from '@/lib/api';
import { ago, dateTime, num, parseEgp, phone } from '@/lib/format';
import { useDebounced, usePollInterval, useQueryState } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, DataTable, DescriptionList, Drawer, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Select, Skeleton, Tabs, Textarea, type Column } from '@/components/ui';
import { Code, FilterBar, FilterField, MoneyInput, Notice, ReasonDialog, RequirePermission, Section, TempPasswordPanel } from '@/portals/ops/components/opsb';
import { HERO_PIPELINE, type AppDocument, type HeroApplicationDetail, type HeroBoard, type HeroCard, type OpenHeroStage } from '../api';
import { useZoneOptions } from '../public/shared';
import { ApplicationTimeline } from '../ui';
import { DocsProgress, DocumentReview, NoteComposer, StageBadge } from './shared';
import { TrainingAdmin, TrainingResults } from './TrainingAdmin';
import '../i18n';

type View = 'board' | 'closed' | 'training' | 'results';

export default function RecruitmentPage() {
  return (
    <RequirePermission permission="couriers.read">
      <Inner />
    </RequirePermission>
  );
}

function Inner() {
  const { t } = useI18n();
  const [f, setF] = useQueryState({ view: 'board', q: '', zoneId: '', stage: 'ACTIVATED', page: '1', open: '' });
  const view = (['board', 'closed', 'training', 'results'] as View[]).includes(f.view as View) ? (f.view as View) : 'board';
  return (
    <div>
      <PageHeader title={t('growth.ops.rec.title')} subtitle={t('growth.ops.rec.subtitle')} />
      <Tabs
        className="mb-4"
        value={view}
        onChange={(v) => setF({ view: v })}
        tabs={[
          { value: 'board', label: <span className="inline-flex items-center gap-1.5"><KanbanSquare className="h-4 w-4" />{t('growth.ops.rec.board')}</span> },
          { value: 'closed', label: <span className="inline-flex items-center gap-1.5"><UserCheck className="h-4 w-4" />{t('growth.ops.rec.closed')}</span> },
          { value: 'training', label: <span className="inline-flex items-center gap-1.5"><GraduationCap className="h-4 w-4" />{t('growth.ops.rec.training')}</span> },
          { value: 'results', label: <span className="inline-flex items-center gap-1.5"><ClipboardList className="h-4 w-4" />{t('growth.ops.rec.results')}</span> },
        ]}
      />
      {view === 'board' && <Board f={f} setF={setF} />}
      {view === 'closed' && <Closed f={f} setF={setF} />}
      {view === 'training' && <TrainingAdmin />}
      {view === 'results' && <TrainingResults />}
      <HeroDrawer id={f.open || null} onClose={() => setF({ open: '', page: f.page })} />
    </div>
  );
}

type F = { view: string; q: string; zoneId: string; stage: string; page: string; open: string };
type SetF = (p: Partial<F>) => void;

function Filters({ f, setF }: { f: F; setF: SetF }) {
  const { t } = useI18n();
  const zones = useZoneOptions();
  const [search, setSearch] = useState(f.q);
  const q = useDebounced(search, 300);
  useEffect(() => { if (q !== f.q) setF({ q }); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FilterBar
      search={<Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('growth.ops.rec.searchPh')} aria-label={t('action.search')} />}
      activeCount={f.zoneId ? 1 : 0}
      onClear={() => setF({ zoneId: '' })}
    >
      <FilterField label={t('growth.ops.col.zone')}>
        <Select value={f.zoneId} onChange={(e) => setF({ zoneId: e.target.value })} placeholder={t('growth.ops.allZones')} options={zones.options} aria-label={t('growth.ops.col.zone')} />
      </FilterField>
    </FilterBar>
  );
}

function Board({ f, setF }: { f: F; setF: SetF }) {
  const { t, dir } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const poll = usePollInterval(60_000);
  const board = useQuery({
    queryKey: ['growth', 'hero-board', f.q, f.zoneId],
    queryFn: () => api<HeroBoard>('/growth/hero-applications/board', { query: { q: f.q || undefined, zoneId: f.zoneId || undefined } }),
    placeholderData: keepPreviousData,
    refetchInterval: poll,
  });
  const move = useMutation({
    mutationFn: (v: { id: string; stage: OpenHeroStage }) => api(`/growth/hero-applications/${v.id}/stage`, { method: 'POST', body: { stage: v.stage } }),
    onSuccess: (_, v) => { toast.success(t('growth.ops.rec.moved', { stage: t(`growth.heroStage.${v.stage}`) })); void qc.invalidateQueries({ queryKey: ['growth'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const Next = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const counts = board.data?.counts ?? {};
  return (
    <>
      <Filters f={f} setF={setF} />
      <p className="mb-3 text-sm text-ink-500">{t('growth.ops.rec.closedCounts', { activated: num(counts.ACTIVATED ?? 0), rejected: num(counts.REJECTED ?? 0) })}</p>
      {board.error ? <ErrorState error={board.error} onRetry={() => board.refetch()} /> : (
        <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
          <div className="grid min-w-[1000px] grid-cols-4 gap-3 lg:min-w-0">
            {HERO_PIPELINE.map((stage, i) => {
              const col = board.data?.columns.find((c) => c.stage === stage);
              const next = HERO_PIPELINE[i + 1];
              return (
                <section key={stage} className="flex min-w-0 flex-col rounded-2xl bg-ink-50 p-2.5 dark:bg-ink-900/60" aria-label={t(`growth.heroStage.${stage}`)}>
                  <header className="mb-2 flex items-center justify-between px-1.5">
                    <h2 className="text-sm font-semibold text-ink-800 dark:text-ink-100">{t(`growth.heroStage.${stage}`)}</h2>
                    <Badge tone="neutral">{num(col?.count ?? 0)}</Badge>
                  </header>
                  <div className="flex flex-col gap-2">
                    {board.isLoading && [0, 1].map((k) => <Skeleton key={k} className="h-28" />)}
                    {!board.isLoading && !col?.cards.length && <p className="px-1.5 py-6 text-center text-xs text-ink-400">{t('growth.ops.rec.emptyCol')}</p>}
                    {col?.cards.map((c) => (
                      <HeroCardView
                        key={c.id}
                        c={c}
                        onOpen={() => setF({ open: c.id })}
                        action={next && can('couriers.manage') ? (
                          <Button
                            size="xs"
                            variant="outline"
                            iconEnd={<Next className="h-3.5 w-3.5" />}
                            disabled={next !== 'INTERVIEW' && c.documents.accepted < c.documents.required}
                            loading={move.isPending && move.variables?.id === c.id}
                            onClick={(e) => { e.stopPropagation(); if (next === 'INTERVIEW') setF({ open: c.id }); else move.mutate({ id: c.id, stage: next }); }}
                          >
                            {t(`growth.heroStage.${next}`)}
                          </Button>
                        ) : undefined}
                      />
                    ))}
                    {col && col.count > col.cards.length && <p className="px-1.5 text-center text-xs text-ink-400">{t('growth.ops.rec.more', { n: col.count - col.cards.length })}</p>}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

function HeroCardView({ c, onOpen, action }: { c: HeroCard; onOpen: () => void; action?: ReactNode }) {
  const { t, pick } = useI18n();
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
      className="cursor-pointer rounded-xl border border-ink-100 bg-white p-3 text-start shadow-card transition hover:border-turtle-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500 dark:border-ink-800 dark:bg-ink-900"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-semibold text-ink-900 dark:text-white">{c.name}</p>
        <span className="shrink-0 text-[11px] text-ink-400">{ago(c.stageChangedAt)}</span>
      </div>
      <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-ink-500"><MapPin className="h-3 w-3 shrink-0" />{pick(c.zone, 'name')} · {t(`growth.vehicle.${c.vehicleType}`)}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <DocsProgress {...c.documents} />
        {c.training.passed ? <span className="inline-flex items-center gap-1 text-xs font-medium text-turtle-700 dark:text-turtle-400"><GraduationCap className="h-3.5 w-3.5" />{c.training.bestScorePct}%</span>
          : c.training.attemptsCount > 0 ? <span className="inline-flex items-center gap-1 text-xs text-amber-600"><GraduationCap className="h-3.5 w-3.5" />{c.training.bestScorePct}%</span> : null}
        {c.referralCode && <Gift className="h-3.5 w-3.5 text-ink-400" aria-label={t('growth.ops.referred')} />}
      </div>
      {c.interviewAt && c.stage === 'INTERVIEW' && <p className="mt-2 inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2 py-1 text-xs font-medium text-sky-800 dark:bg-sky-950/50 dark:text-sky-200"><CalendarClock className="h-3.5 w-3.5" />{dateTime(c.interviewAt)}</p>}
      {action && <div className="mt-2 flex justify-end">{action}</div>}
    </div>
  );
}

function Closed({ f, setF }: { f: F; setF: SetF }) {
  const { t, pick } = useI18n();
  const stage = f.stage === 'REJECTED' ? 'REJECTED' : 'ACTIVATED';
  const list = useQuery({
    queryKey: ['growth', 'hero-apps', stage, f.q, f.zoneId, f.page],
    queryFn: () => api<Paginated<HeroCard>>('/growth/hero-applications', { query: { stage, q: f.q || undefined, zoneId: f.zoneId || undefined, page: f.page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<HeroCard>[] = [
    { key: 'code', header: t('growth.ops.col.application'), cell: (c) => <div><Code>{c.code}</Code><p className="mt-0.5 text-xs text-ink-500">{ago(c.stageChangedAt)}</p></div> },
    { key: 'name', header: t('growth.ops.col.name'), cell: (c) => <div><p className="font-semibold">{c.name}</p><p className="ltr text-xs text-ink-500">{phone(c.phone)}</p></div> },
    { key: 'zone', header: t('growth.ops.col.zone'), hideBelow: 'md', cell: (c) => pick(c.zone, 'name') },
    { key: 'vehicle', header: t('growth.f.vehicle'), hideBelow: 'lg', cell: (c) => t(`growth.vehicle.${c.vehicleType}`) },
    { key: 'stage', header: t('common.status'), cell: (c) => <StageBadge stage={c.stage} /> },
  ];
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        {(['ACTIVATED', 'REJECTED'] as const).map((s) => (
          <Button key={s} size="sm" variant={stage === s ? 'secondary' : 'outline'} onClick={() => setF({ stage: s })}>{t(`growth.heroStage.${s}`)}</Button>
        ))}
      </div>
      <Filters f={f} setF={setF} />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(c) => c.id}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        onRowClick={(c) => setF({ open: c.id })}
        empty={<EmptyState icon={<Bike className="h-7 w-7" />} title={t('growth.ops.rec.emptyClosed')} />}
        mobileCard={(c) => (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2"><span className="font-semibold">{c.name}</span><StageBadge stage={c.stage} /></div>
            <p className="text-xs text-ink-500"><span className="ltr">{c.code}</span> · {pick(c.zone, 'name')} · {ago(c.stageChangedAt)}</p>
          </div>
        )}
        footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(p) => setF({ page: String(p) })} /> : null}
      />
    </>
  );
}

/* ------------------------------------------------------------------ detail drawer */

const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function HeroDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const canManage = can('couriers.manage');
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['growth', 'hero-app', id], queryFn: () => api<HeroApplicationDetail>(`/growth/hero-applications/${id}`), enabled: !!id });
  const a = detail.data;
  const refresh = () => void qc.invalidateQueries({ queryKey: ['growth'] });
  const [dialog, setDialog] = useState<'stage' | 'activate' | 'reject' | null>(null);
  const [password, setPassword] = useState<{ password: string; phone: string } | null>(null);
  useEffect(() => setPassword(null), [id]);
  const review = useMutation({
    mutationFn: (v: { doc: AppDocument; status: 'ACCEPTED' | 'REJECTED'; note?: string }) => api(`/growth/hero-applications/${id}/documents/${v.doc.id}/review`, { method: 'POST', body: { status: v.status, note: v.note } }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const note = useMutation({
    mutationFn: (body: string) => api(`/growth/hero-applications/${id}/notes`, { method: 'POST', body: { body } }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const reject = useMutation({
    mutationFn: (reason: string) => api(`/growth/hero-applications/${id}/reject`, { method: 'POST', body: { reason } }),
    onSuccess: () => { toast.success(t('growth.ops.rec.rejected')); setDialog(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const open = a && HERO_PIPELINE.includes(a.stage as OpenHeroStage);
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      width="max-w-2xl"
      title={a ? <span className="flex flex-wrap items-center gap-2">{a.name}<StageBadge stage={a.stage} /></span> : t('growth.ops.rec.application')}
      footer={a && canManage && open ? (
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" className="!text-red-600" onClick={() => setDialog('reject')}>{t('growth.ops.reject')}</Button>
          <Button variant="outline" icon={<CalendarClock className="h-4 w-4" />} onClick={() => setDialog('stage')}>{t('growth.ops.rec.moveStage')}</Button>
          <Button icon={<UserCheck className="h-4 w-4" />} disabled={!a.canActivate} title={a.canActivate ? undefined : t('growth.ops.rec.cannotActivate')} onClick={() => setDialog('activate')}>{t('growth.ops.rec.activate')}</Button>
        </div>
      ) : undefined}
    >
      {detail.isLoading ? <div className="space-y-3"><Skeleton className="h-20" /><Skeleton className="h-64" /></div> : detail.error ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} /> : a && (
        <div className="space-y-5">
          {password && <TempPasswordPanel password={password.password} loginId={password.phone} title={t('growth.ops.rec.activatedPanel')} />}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-500">
            <Code>{a.code}</Code>
            <span>{t('growth.ops.submitted', { date: dateTime(a.createdAt) })}</span>
          </div>
          {open && <StageTrack stage={a.stage as OpenHeroStage} />}
          {a.stage === 'INTERVIEW' && a.interviewAt && <Notice tone="info" icon={<CalendarClock />}>{t('growth.ops.rec.interviewAt', { date: dateTime(a.interviewAt) })}</Notice>}
          {a.stage === 'REJECTED' && a.rejectReason && <Notice tone="danger">{a.rejectReason}</Notice>}
          {a.courier && <Notice tone="success" icon={<CheckCircle2 />}>{t('growth.ops.rec.isHero')} <Link to={`/ops/heroes/${a.courier.id}`} className="font-semibold underline">{a.courier.code}</Link></Notice>}
          <Section title={t('growth.status.documents')} subtitle={a.documentState.allAccepted ? t('growth.ops.allAccepted') : t('growth.ops.docsLeft', { n: a.documentState.required.length - a.documents.filter((d) => !d.supersededAt && d.status === 'ACCEPTED' && a.documentState.required.includes(d.type)).length })}>
            <DocumentReview documents={a.documents} state={a.documentState} canManage={!!canManage && !!open} busyId={review.isPending ? review.variables?.doc.id : null} onReview={(doc, status, n) => review.mutate({ doc, status, note: n })} />
          </Section>
          <Section title={t('growth.status.training')}>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              {a.training.passed ? <Badge tone="success" dot>{t('growth.train.passed')}</Badge> : <Badge tone={a.training.required ? 'warning' : 'neutral'} dot>{a.training.required ? t('growth.ops.rec.notPassed') : t('growth.ops.rec.optional')}</Badge>}
              <span className="text-ink-500">{t('growth.ops.rec.trainingStats', { n: num(a.training.attemptsCount), best: a.training.bestScorePct, pct: a.training.passMarkPct })}</span>
              {a.training.lastAttemptAt && <span className="text-xs text-ink-400">{ago(a.training.lastAttemptAt)}</span>}
            </div>
          </Section>
          <Section title={t('growth.status.details')}>
            <DescriptionList
              items={[
                { label: t('growth.f.phone'), value: <span className="ltr">{phone(a.phone)}</span> },
                { label: t('growth.f.nationalId'), value: <span className="ltr font-mono">{a.nationalId ?? '—'}</span> },
                { label: t('growth.f.vehicle'), value: t(`growth.vehicle.${a.vehicleType}`) },
                { label: t('growth.f.area'), value: a.zone ? pick(a.zone, 'name') : '—' },
                { label: t('growth.ops.lang'), value: a.locale === 'ar' ? 'العربية' : 'English' },
                { label: t('growth.ops.referral'), value: a.referral ? <span className="inline-flex items-center gap-1"><Gift className="h-3.5 w-3.5" /><span className="ltr">{a.referral.code}</span> · {t(`growth.refStatus.${a.referral.status}`)}</span> : '—' },
              ]}
            />
          </Section>
          <Section title={t('growth.status.history')}>
            {canManage && <div className="mb-4"><NoteComposer busy={note.isPending} onAdd={(b) => note.mutateAsync(b)} /></div>}
            <ApplicationTimeline events={a.events} statusKey={(s) => t(`growth.heroStage.${s}`)} />
          </Section>
        </div>
      )}
      {a && <StageDialog open={dialog === 'stage'} app={a} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
      {a && <ActivateDialog open={dialog === 'activate'} app={a} onClose={() => setDialog(null)} onDone={(pw) => { setDialog(null); setPassword({ password: pw, phone: a.phone }); refresh(); }} />}
      <ReasonDialog
        open={dialog === 'reject'}
        onClose={() => setDialog(null)}
        title={t('growth.ops.rec.rejectTitle')}
        description={t('growth.ops.rec.rejectHint')}
        label={t('growth.ops.messageToApplicant')}
        minLength={5}
        danger
        loading={reject.isPending}
        confirmLabel={t('growth.ops.reject')}
        onConfirm={(reason) => reject.mutate(reason)}
      />
    </Drawer>
  );
}

function StageTrack({ stage }: { stage: OpenHeroStage }) {
  const { t } = useI18n();
  const at = HERO_PIPELINE.indexOf(stage);
  return (
    <ol className="grid grid-cols-4 gap-1.5">
      {HERO_PIPELINE.map((s, i) => (
        <li key={s} className="min-w-0">
          <span className={cn('block h-1.5 rounded-full', i < at ? 'bg-turtle-600' : i === at ? 'bg-lime-300' : 'bg-ink-200 dark:bg-ink-700')} />
          <span className={cn('mt-1.5 block truncate text-xs', i === at ? 'font-semibold text-ink-900 dark:text-white' : 'text-ink-500')}>{t(`growth.heroStage.${s}`)}</span>
        </li>
      ))}
    </ol>
  );
}

function StageDialog({ open, app, onClose, onDone }: { open: boolean; app: HeroApplicationDetail; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [stage, setStage] = useState<OpenHeroStage>('INTERVIEW');
  const [when, setWhen] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!open) return;
    const i = HERO_PIPELINE.indexOf(app.stage as OpenHeroStage);
    setStage(HERO_PIPELINE[Math.min(i + 1, HERO_PIPELINE.length - 1)]);
    setWhen(toLocalInput(app.interviewAt));
    setNote('');
  }, [open, app.stage, app.interviewAt]);
  const move = useMutation({
    mutationFn: () => api(`/growth/hero-applications/${app.id}/stage`, { method: 'POST', body: { stage, note: note.trim() || undefined, interviewAt: stage === 'INTERVIEW' && when ? new Date(when).toISOString() : undefined } }),
    onSuccess: () => { toast.success(t('growth.ops.rec.moved', { stage: t(`growth.heroStage.${stage}`) })); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const needsDocs = stage !== 'APPLIED' && !app.documentState.allAccepted;
  const same = stage === app.stage;
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={t('growth.ops.rec.moveStage')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={move.isPending} disabled={needsDocs || same || (stage === 'INTERVIEW' && !when)} onClick={() => move.mutate()}>{t('action.save')}</Button></>}
    >
      <div className="space-y-4">
        <Field label={t('growth.ops.rec.stage')}>
          {(id) => <Select id={id} value={stage} onChange={(e) => setStage(e.target.value as OpenHeroStage)} options={HERO_PIPELINE.map((s) => ({ value: s, label: t(`growth.heroStage.${s}`) }))} />}
        </Field>
        {stage === 'INTERVIEW' && (
          <Field label={t('growth.ops.rec.interviewTime')} hint={t('growth.ops.rec.interviewHint')}>
            {(id) => <Input id={id} type="datetime-local" className="ltr" value={when} onChange={(e) => setWhen(e.target.value)} />}
          </Field>
        )}
        <Field label={t('growth.ops.rec.noteToApplicant')} hint={t('growth.ops.rec.noteHint')}>
          {(id) => <Textarea id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />}
        </Field>
        {needsDocs && <Notice tone="warning">{t('growth.ops.rec.docsFirst')}</Notice>}
      </div>
    </Modal>
  );
}

function ActivateDialog({ open, app, onClose, onDone }: { open: boolean; app: HeroApplicationDetail; onClose: () => void; onDone: (password: string) => void }) {
  const { t } = useI18n();
  const [type, setType] = useState<EmploymentType>('FREELANCE');
  const [hubId, setHubId] = useState('');
  const [rate, setRate] = useState('');
  useEffect(() => { if (open) { setType('FREELANCE'); setHubId(app.zone?.hubId ?? ''); setRate(''); } }, [open, app.zone?.hubId]);
  const hubs = useQuery({ queryKey: ['growth', 'hubs'], queryFn: () => api<Array<{ id: string; code: string; name: string }>>('/growth/hero-applications/hubs'), enabled: open, staleTime: 5 * 60_000 });
  const rateCents = parseEgp(rate);
  const rateOk = type !== 'SHIFT' || (rateCents !== null && rateCents > 0);
  const activate = useMutation({
    mutationFn: () => api<{ temporaryPassword: string }>(`/growth/hero-applications/${app.id}/activate`, { method: 'POST', body: { employmentType: type, homeHubId: hubId || undefined, hourlyRateCents: type === 'SHIFT' ? rateCents ?? undefined : undefined } }),
    onSuccess: (r) => { toast.success(t('growth.ops.rec.activatedToast', { name: app.name })); onDone(r.temporaryPassword); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={t('growth.ops.rec.activateTitle', { name: app.name })}
      description={t('growth.ops.rec.activateHint')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={activate.isPending} disabled={!rateOk} onClick={() => activate.mutate()}>{t('growth.ops.rec.activate')}</Button></>}
    >
      <div className="space-y-4">
        <Field label={t('growth.ops.rec.employment')}>
          {(id) => <Select id={id} value={type} onChange={(e) => setType(e.target.value as EmploymentType)} options={Object.values(EmploymentType).map((v) => ({ value: v, label: t(`growth.employment.${v}`) }))} />}
        </Field>
        <Field label={t('growth.ops.rec.hub')} hint={t('growth.ops.rec.hubHint')}>
          {(id) => <Select id={id} value={hubId} onChange={(e) => setHubId(e.target.value)} placeholder={hubs.isLoading ? t('common.loading') : t('growth.ops.rec.zoneHub')} options={(hubs.data ?? []).map((h) => ({ value: h.id, label: `${h.name} (${h.code})` }))} />}
        </Field>
        {type === 'SHIFT' && (
          <Field label={t('growth.ops.rec.hourlyRate')} error={rateOk ? undefined : t('growth.ops.rec.rateRequired')}>
            {(id) => <MoneyInput id={id} value={rate} onChange={setRate} invalid={!rateOk} />}
          </Field>
        )}
      </div>
    </Modal>
  );
}
