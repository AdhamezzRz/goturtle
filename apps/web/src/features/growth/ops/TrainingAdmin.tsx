import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, CircleHelp, Pencil, PlayCircle, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { dateTime, num } from '@/lib/format';
import { useQueryState } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, Input, Modal, Pagination, Select, Skeleton, Switch, Textarea, type Column } from '@/components/ui';
import { Code, Section } from '@/portals/ops/components/opsb';
import type { AttemptRow, TrainingModule, TrainingQuestion } from '../api';
import '../i18n';

/* ------------------------------------------------------------------ content */

export function TrainingAdmin() {
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const canManage = can('couriers.manage');
  const qc = useQueryClient();
  const modules = useQuery({ queryKey: ['growth', 'training', 'modules'], queryFn: () => api<TrainingModule[]>('/growth/training/modules') });
  const questions = useQuery({ queryKey: ['growth', 'training', 'questions'], queryFn: () => api<TrainingQuestion[]>('/growth/training/questions') });
  const [editModule, setEditModule] = useState<TrainingModule | 'new' | null>(null);
  const [editQuestion, setEditQuestion] = useState<TrainingQuestion | 'new' | null>(null);
  const [remove, setRemove] = useState<{ kind: 'modules' | 'questions'; id: string; title: string } | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['growth', 'training'] });
  const del = useMutation({
    mutationFn: (r: NonNullable<typeof remove>) => api(`/growth/training/${r.kind}/${r.id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success(t('growth.ops.tr.deleted')); setRemove(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: (v: { kind: 'modules' | 'questions'; id: string; isActive: boolean }) => api(`/growth/training/${v.kind}/${v.id}`, { method: 'PATCH', body: { isActive: v.isActive } }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const activeQuestions = (questions.data ?? []).filter((q) => q.isActive).length;
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Section
        title={<span className="inline-flex items-center gap-2"><BookOpen className="h-4 w-4 text-turtle-600" />{t('growth.ops.tr.modules')}</span>}
        subtitle={t('growth.ops.tr.modulesHint')}
        actions={canManage ? <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setEditModule('new')}>{t('growth.ops.tr.addModule')}</Button> : undefined}
      >
        {modules.isLoading ? <Skeleton className="h-40" /> : modules.error ? <ErrorState error={modules.error} onRetry={() => modules.refetch()} /> : !modules.data?.length ? (
          <EmptyState icon={<BookOpen className="h-7 w-7" />} title={t('growth.ops.tr.noModules')} />
        ) : (
          <ol className="space-y-2">
            {modules.data.map((m, i) => (
              <li key={m.id} className={cn('flex items-start gap-3 rounded-xl border border-ink-100 p-3 dark:border-ink-800', !m.isActive && 'opacity-60')}>
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-turtle-50 text-xs font-bold text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-ink-900 dark:text-white">{pick({ en: m.titleEn, ar: m.titleAr })}</p>
                  <p className="mt-0.5 line-clamp-2 text-xs text-ink-500">{pick({ en: m.bodyEn, ar: m.bodyAr })}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-500">
                    <span>{t('growth.ops.tr.nQuestions', { n: m.questionsCount })}</span>
                    {m.videoUrl && <span className="inline-flex items-center gap-1"><PlayCircle className="h-3.5 w-3.5" />{t('growth.ops.tr.video')}</span>}
                    {!m.isActive && <Badge tone="neutral">{t('growth.ops.tr.hidden')}</Badge>}
                  </div>
                </div>
                {canManage && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Switch checked={m.isActive} onChange={(v) => toggle.mutate({ kind: 'modules', id: m.id, isActive: v })} label={<span className="sr-only">{t('growth.ops.tr.active')}</span>} />
                    <Button size="xs" variant="ghost" aria-label={t('action.edit')} icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditModule(m)} />
                    <Button size="xs" variant="ghost" aria-label={t('action.delete')} icon={<Trash2 className="h-3.5 w-3.5 text-red-600" />} onClick={() => setRemove({ kind: 'modules', id: m.id, title: pick({ en: m.titleEn, ar: m.titleAr }) })} />
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </Section>
      <Section
        title={<span className="inline-flex items-center gap-2"><CircleHelp className="h-4 w-4 text-turtle-600" />{t('growth.ops.tr.questions')}</span>}
        subtitle={t('growth.ops.tr.questionsHint', { n: activeQuestions })}
        actions={canManage ? <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setEditQuestion('new')}>{t('growth.ops.tr.addQuestion')}</Button> : undefined}
      >
        {questions.isLoading ? <Skeleton className="h-40" /> : questions.error ? <ErrorState error={questions.error} onRetry={() => questions.refetch()} /> : !questions.data?.length ? (
          <EmptyState icon={<CircleHelp className="h-7 w-7" />} title={t('growth.ops.tr.noQuestions')} />
        ) : (
          <ol className="space-y-2">
            {questions.data.map((q) => {
              const mod = modules.data?.find((m) => m.id === q.moduleId);
              return (
                <li key={q.id} className={cn('rounded-xl border border-ink-100 p-3 dark:border-ink-800', !q.isActive && 'opacity-60')}>
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-ink-900 dark:text-white">{pick({ en: q.textEn, ar: q.textAr })}</p>
                      <ul className="mt-1.5 grid gap-1 sm:grid-cols-2">
                        {q.options.map((o, i) => (
                          <li key={i} className={cn('truncate rounded-lg px-2 py-1 text-xs', i === q.correctIndex ? 'bg-turtle-50 font-semibold text-turtle-800 dark:bg-turtle-950 dark:text-turtle-200' : 'bg-ink-50 text-ink-600 dark:bg-ink-800 dark:text-ink-300')}>{pick(o)}</li>
                        ))}
                      </ul>
                      {mod && <p className="mt-1.5 text-xs text-ink-400">{pick({ en: mod.titleEn, ar: mod.titleAr })}</p>}
                    </div>
                    {canManage && (
                      <div className="flex shrink-0 items-center gap-1">
                        <Switch checked={q.isActive} onChange={(v) => toggle.mutate({ kind: 'questions', id: q.id, isActive: v })} label={<span className="sr-only">{t('growth.ops.tr.active')}</span>} />
                        <Button size="xs" variant="ghost" aria-label={t('action.edit')} icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditQuestion(q)} />
                        <Button size="xs" variant="ghost" aria-label={t('action.delete')} icon={<Trash2 className="h-3.5 w-3.5 text-red-600" />} onClick={() => setRemove({ kind: 'questions', id: q.id, title: pick({ en: q.textEn, ar: q.textAr }) })} />
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Section>
      <ModuleDialog value={editModule} onClose={() => setEditModule(null)} onSaved={() => { setEditModule(null); refresh(); }} />
      <QuestionDialog value={editQuestion} modules={modules.data ?? []} onClose={() => setEditQuestion(null)} onSaved={() => { setEditQuestion(null); refresh(); }} />
      <ConfirmDialog
        open={!!remove}
        onClose={() => setRemove(null)}
        onConfirm={() => remove && del.mutate(remove)}
        danger
        loading={del.isPending}
        title={t('growth.ops.tr.deleteTitle')}
        description={remove?.title}
        confirmLabel={t('action.delete')}
      />
    </div>
  );
}

type ModuleForm = { titleAr: string; titleEn: string; bodyAr: string; bodyEn: string; videoUrl: string; sortOrder: string; isActive: boolean };

function ModuleDialog({ value, onClose, onSaved }: { value: TrainingModule | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const empty: ModuleForm = { titleAr: '', titleEn: '', bodyAr: '', bodyEn: '', videoUrl: '', sortOrder: '0', isActive: true };
  const [f, setF] = useState<ModuleForm>(empty);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!value) return;
    setTouched(false);
    setF(value === 'new' ? empty : { titleAr: value.titleAr, titleEn: value.titleEn, bodyAr: value.bodyAr, bodyEn: value.bodyEn, videoUrl: value.videoUrl ?? '', sortOrder: String(value.sortOrder), isActive: value.isActive });
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = {
    titleAr: f.titleAr.trim().length < 2, titleEn: f.titleEn.trim().length < 2, bodyAr: f.bodyAr.trim().length < 2, bodyEn: f.bodyEn.trim().length < 2,
    videoUrl: !!f.videoUrl.trim() && !/^https:\/\/\S+$/.test(f.videoUrl.trim()),
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { titleAr: f.titleAr.trim(), titleEn: f.titleEn.trim(), bodyAr: f.bodyAr, bodyEn: f.bodyEn, videoUrl: f.videoUrl.trim() || null, sortOrder: Number(f.sortOrder) || 0, isActive: f.isActive };
      return value === 'new' ? api('/growth/training/modules', { method: 'POST', body }) : api(`/growth/training/modules/${(value as TrainingModule).id}`, { method: 'PATCH', body });
    },
    onSuccess: () => { toast.success(t('growth.ops.tr.saved')); onSaved(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    save.mutate();
  };
  const err = (k: keyof typeof errors) => (touched && errors[k] ? (k === 'videoUrl' ? t('growth.ops.tr.httpsOnly') : t('growth.v.required')) : undefined);
  return (
    <Modal
      open={!!value}
      onClose={onClose}
      size="xl"
      title={value === 'new' ? t('growth.ops.tr.addModule') : t('growth.ops.tr.editModule')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} onClick={submit}>{t('action.save')}</Button></>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('growth.ops.tr.titleAr')} error={err('titleAr')}>{(id) => <Input id={id} dir="rtl" value={f.titleAr} maxLength={200} onChange={(e) => setF({ ...f, titleAr: e.target.value })} />}</Field>
        <Field label={t('growth.ops.tr.titleEn')} error={err('titleEn')}>{(id) => <Input id={id} dir="ltr" value={f.titleEn} maxLength={200} onChange={(e) => setF({ ...f, titleEn: e.target.value })} />}</Field>
        <Field label={t('growth.ops.tr.bodyAr')} error={err('bodyAr')}>{(id) => <Textarea id={id} dir="rtl" className="min-h-[160px]" value={f.bodyAr} maxLength={20000} onChange={(e) => setF({ ...f, bodyAr: e.target.value })} />}</Field>
        <Field label={t('growth.ops.tr.bodyEn')} error={err('bodyEn')}>{(id) => <Textarea id={id} dir="ltr" className="min-h-[160px]" value={f.bodyEn} maxLength={20000} onChange={(e) => setF({ ...f, bodyEn: e.target.value })} />}</Field>
        <Field label={t('growth.ops.tr.videoUrl')} hint={t('growth.ops.tr.videoHint')} error={err('videoUrl')}>{(id) => <Input id={id} dir="ltr" value={f.videoUrl} maxLength={500} placeholder="https://" onChange={(e) => setF({ ...f, videoUrl: e.target.value })} />}</Field>
        <div className="grid grid-cols-2 items-end gap-4">
          <Field label={t('growth.ops.tr.order')}>{(id) => <Input id={id} inputMode="numeric" className="ltr" value={f.sortOrder} onChange={(e) => setF({ ...f, sortOrder: e.target.value.replace(/\D/g, '') })} />}</Field>
          <div className="pb-2"><Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label={t('growth.ops.tr.active')} /></div>
        </div>
      </div>
    </Modal>
  );
}

type QuestionForm = { textAr: string; textEn: string; options: Array<{ ar: string; en: string }>; correctIndex: number; moduleId: string; sortOrder: string; isActive: boolean };

function QuestionDialog({ value, modules, onClose, onSaved }: { value: TrainingQuestion | 'new' | null; modules: TrainingModule[]; onClose: () => void; onSaved: () => void }) {
  const { t, pick } = useI18n();
  const empty: QuestionForm = { textAr: '', textEn: '', options: [{ ar: '', en: '' }, { ar: '', en: '' }, { ar: '', en: '' }], correctIndex: 0, moduleId: '', sortOrder: '0', isActive: true };
  const [f, setF] = useState<QuestionForm>(empty);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!value) return;
    setTouched(false);
    setF(value === 'new' ? empty : { textAr: value.textAr, textEn: value.textEn, options: value.options.map((o) => ({ ...o })), correctIndex: value.correctIndex, moduleId: value.moduleId ?? '', sortOrder: String(value.sortOrder), isActive: value.isActive });
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const bad = f.textAr.trim().length < 3 || f.textEn.trim().length < 3 || f.options.some((o) => !o.ar.trim() || !o.en.trim());
  const save = useMutation({
    mutationFn: () => {
      const body = { textAr: f.textAr.trim(), textEn: f.textEn.trim(), options: f.options.map((o) => ({ ar: o.ar.trim(), en: o.en.trim() })), correctIndex: f.correctIndex, moduleId: f.moduleId || null, sortOrder: Number(f.sortOrder) || 0, isActive: f.isActive };
      return value === 'new' ? api('/growth/training/questions', { method: 'POST', body }) : api(`/growth/training/questions/${(value as TrainingQuestion).id}`, { method: 'PATCH', body });
    },
    onSuccess: () => { toast.success(t('growth.ops.tr.saved')); onSaved(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setOption = (i: number, patch: Partial<{ ar: string; en: string }>) => setF({ ...f, options: f.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  const removeOption = (i: number) => setF({ ...f, options: f.options.filter((_, j) => j !== i), correctIndex: f.correctIndex === i ? 0 : f.correctIndex > i ? f.correctIndex - 1 : f.correctIndex });
  return (
    <Modal
      open={!!value}
      onClose={onClose}
      size="xl"
      title={value === 'new' ? t('growth.ops.tr.addQuestion') : t('growth.ops.tr.editQuestion')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} onClick={() => { setTouched(true); if (!bad) save.mutate(); }}>{t('action.save')}</Button></>}
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('growth.ops.tr.questionAr')} error={touched && f.textAr.trim().length < 3 ? t('growth.v.required') : undefined}>{(id) => <Textarea id={id} dir="rtl" value={f.textAr} maxLength={500} onChange={(e) => setF({ ...f, textAr: e.target.value })} />}</Field>
          <Field label={t('growth.ops.tr.questionEn')} error={touched && f.textEn.trim().length < 3 ? t('growth.v.required') : undefined}>{(id) => <Textarea id={id} dir="ltr" value={f.textEn} maxLength={500} onChange={(e) => setF({ ...f, textEn: e.target.value })} />}</Field>
        </div>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('growth.ops.tr.options')}</legend>
          <div className="space-y-2">
            {f.options.map((o, i) => (
              <div key={i} className={cn('grid gap-2 rounded-xl border p-2 sm:grid-cols-[auto_1fr_1fr_auto] sm:items-center', i === f.correctIndex ? 'border-turtle-300 bg-turtle-50/60 dark:border-turtle-800 dark:bg-turtle-950/40' : 'border-ink-100 dark:border-ink-800')}>
                <label className="flex items-center gap-2 text-xs font-semibold text-ink-600 dark:text-ink-300">
                  <input type="radio" name="correct" className="h-4 w-4 accent-turtle-600" checked={i === f.correctIndex} onChange={() => setF({ ...f, correctIndex: i })} />
                  <span className="sm:sr-only">{t('growth.ops.tr.correct')}</span>
                </label>
                <Input dir="rtl" value={o.ar} maxLength={200} placeholder={t('growth.ops.tr.optionAr', { n: i + 1 })} aria-label={t('growth.ops.tr.optionAr', { n: i + 1 })} invalid={touched && !o.ar.trim()} onChange={(e) => setOption(i, { ar: e.target.value })} />
                <Input dir="ltr" value={o.en} maxLength={200} placeholder={t('growth.ops.tr.optionEn', { n: i + 1 })} aria-label={t('growth.ops.tr.optionEn', { n: i + 1 })} invalid={touched && !o.en.trim()} onChange={(e) => setOption(i, { en: e.target.value })} />
                <Button size="xs" variant="ghost" disabled={f.options.length <= 2} aria-label={t('action.delete')} icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => removeOption(i)} />
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-ink-500">{t('growth.ops.tr.correctHint')}</p>
            <Button size="xs" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} disabled={f.options.length >= 6} onClick={() => setF({ ...f, options: [...f.options, { ar: '', en: '' }] })}>{t('growth.ops.tr.addOption')}</Button>
          </div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-3 sm:items-end">
          <Field label={t('growth.ops.tr.module')}>{(id) => <Select id={id} value={f.moduleId} onChange={(e) => setF({ ...f, moduleId: e.target.value })} placeholder={t('growth.ops.tr.anyModule')} options={modules.map((m) => ({ value: m.id, label: pick({ en: m.titleEn, ar: m.titleAr }) }))} />}</Field>
          <Field label={t('growth.ops.tr.order')}>{(id) => <Input id={id} inputMode="numeric" className="ltr" value={f.sortOrder} onChange={(e) => setF({ ...f, sortOrder: e.target.value.replace(/\D/g, '') })} />}</Field>
          <div className="pb-2"><Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label={t('growth.ops.tr.active')} /></div>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ results */

export function TrainingResults() {
  const { t } = useI18n();
  const [f, setF] = useQueryState({ passed: '', rpage: '1' });
  const list = useQuery({
    queryKey: ['growth', 'training', 'attempts', f.passed, f.rpage],
    queryFn: () => api<Paginated<AttemptRow>>('/growth/training/attempts', { query: { passed: f.passed || undefined, page: f.rpage, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<AttemptRow>[] = [
    { key: 'who', header: t('growth.ops.col.name'), cell: (r) => <div><p className="font-semibold">{r.name ?? '—'}</p>{r.code && <Code>{r.code}</Code>}</div> },
    { key: 'kind', header: '', hideBelow: 'md', cell: (r) => <Badge tone="neutral">{r.courierId ? t('growth.ops.tr.hero') : t('growth.ops.tr.applicant')}</Badge> },
    { key: 'score', header: t('growth.ops.tr.score'), align: 'end', cell: (r) => <span className="ltr font-semibold">{r.scorePct}% <span className="text-xs font-normal text-ink-500">({r.correctCount}/{r.totalCount})</span></span> },
    { key: 'result', header: t('common.status'), cell: (r) => <Badge tone={r.passed ? 'success' : 'danger'} dot>{r.passed ? t('growth.train.passed') : t('growth.ops.tr.failed')}</Badge> },
    { key: 'at', header: t('growth.ops.tr.when'), hideBelow: 'lg', cell: (r) => <span className="text-sm text-ink-500">{dateTime(r.submittedAt)}</span> },
  ];
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {[['', t('common.all')], ['true', t('growth.train.passed')], ['false', t('growth.ops.tr.failed')]].map(([v, label]) => (
          <Button key={v} size="sm" variant={f.passed === v ? 'secondary' : 'outline'} onClick={() => setF({ passed: v, rpage: '1' })}>{label}</Button>
        ))}
        {list.data && <span className="ms-auto self-center text-sm text-ink-500">{t('growth.ops.tr.nAttempts', { n: num(list.data.meta.total) })}</span>}
      </div>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        empty={<EmptyState icon={<CircleHelp className="h-7 w-7" />} title={t('growth.ops.tr.noAttempts')} />}
        mobileCard={(r) => (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0"><p className="truncate font-semibold">{r.name ?? '—'}</p><p className="text-xs text-ink-500">{dateTime(r.submittedAt)}</p></div>
            <div className="text-end"><p className="ltr font-semibold">{r.scorePct}%</p><Badge tone={r.passed ? 'success' : 'danger'} dot>{r.passed ? t('growth.train.passed') : t('growth.ops.tr.failed')}</Badge></div>
          </div>
        )}
        footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={(p) => setF({ rpage: String(p) })} /> : null}
      />
    </div>
  );
}
