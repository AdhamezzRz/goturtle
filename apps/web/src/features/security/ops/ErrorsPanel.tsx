import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bug, CheckCircle2, Cog, EyeOff, RotateCcw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { ago, dateTime, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, DataTable, DescriptionList, Drawer, EmptyState, ErrorState, Field, Input, Pagination, Skeleton, Tabs, Textarea, type Column } from '@/components/ui';
import type { ErrorEvent, ErrorEventDetail, ErrorStatus } from '../api';
import '../i18n';

const TONE = { OPEN: 'danger', RESOLVED: 'success', IGNORED: 'neutral' } as const;

/** Ops → Settings → Security → Errors: server errors and failed jobs, grouped by fingerprint. */
export function ErrorsPanel() {
  const { t } = useI18n();
  const [status, setStatus] = useState<ErrorStatus>('OPEN');
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const h = setTimeout(() => { setTerm(q.trim()); setPage(1); }, 300);
    return () => clearTimeout(h);
  }, [q]);
  const list = useQuery({
    queryKey: ['security', 'errors', status, term, page],
    queryFn: () => api<Paginated<ErrorEvent> & { counts: Record<ErrorStatus, number> }>('/security/errors', { query: { status, q: term, page, pageSize: 20 } }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const where = (e: ErrorEvent) => (e.kind === 'JOB' ? <span className="inline-flex items-center gap-1.5"><Cog className="h-3.5 w-3.5 text-ink-400" /><span dir="ltr">{e.jobName}</span></span> : <span dir="ltr" className="break-all"><b className="font-semibold">{e.method}</b> {e.path}</span>);
  const cols: Column<ErrorEvent>[] = [
    { key: 'msg', header: t('sec.col.error'), cell: (e) => (
      <div className="min-w-0 max-w-xl">
        <p className="line-clamp-2 font-medium text-ink-900 dark:text-white" dir="ltr">{e.message}</p>
        <p className="mt-0.5 text-xs text-ink-500">{where(e)}</p>
      </div>
    ) },
    { key: 'count', header: t('sec.col.count'), cell: (e) => <Badge tone={e.count >= 10 ? 'danger' : 'neutral'}>{num(e.count)}×</Badge>, align: 'center' },
    { key: 'last', header: t('sec.col.lastSeen'), cell: (e) => <span title={dateTime(e.lastSeenAt)}>{ago(e.lastSeenAt)}</span> },
    { key: 'first', header: t('sec.col.firstSeen'), cell: (e) => dateTime(e.firstSeenAt), hideBelow: 'lg' },
  ];
  const counts = list.data?.counts;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Tabs value={status} onChange={(v) => { setStatus(v); setPage(1); }} tabs={(['OPEN', 'RESOLVED', 'IGNORED'] as const).map((s) => ({ value: s, label: t(`sec.errors.status.${s}`), count: counts?.[s] }))} />
        <Input className="w-full sm:w-64" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('sec.errors.search')} leading={<Search className="h-4 w-4" />} aria-label={t('sec.errors.search')} />
      </div>
      <p className="text-sm text-ink-500">{t('sec.errors.hint')}</p>
      <DataTable
        columns={cols}
        rows={list.data?.data}
        rowKey={(e) => e.id}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        onRowClick={(e) => setOpen(e.id)}
        empty={<EmptyState icon={status === 'OPEN' ? <CheckCircle2 /> : <Bug />} title={status === 'OPEN' ? t('sec.errors.noneOpen') : t('sec.errors.none')} description={status === 'OPEN' ? t('sec.errors.noneOpenHint') : undefined} />}
        mobileCard={(e) => (
          <button type="button" className="block w-full text-start" onClick={() => setOpen(e.id)}>
            <p className="line-clamp-2 text-sm font-medium" dir="ltr">{e.message}</p>
            <p className="mt-1 text-xs text-ink-500">{where(e)}</p>
            <p className="mt-1 text-xs text-ink-400">{num(e.count)}× · {ago(e.lastSeenAt)}</p>
          </button>
        )}
        footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={setPage} /> : undefined}
      />
      <ErrorDrawer id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function ErrorDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'error', id], queryFn: () => api<ErrorEventDetail>(`/security/errors/${id}`), enabled: !!id });
  const [note, setNote] = useState('');
  useEffect(() => setNote(q.data?.resolutionNote ?? ''), [q.data?.resolutionNote]);
  const m = useMutation({
    mutationFn: (status: ErrorStatus) => api<ErrorEventDetail>(`/security/errors/${id}/status`, { method: 'POST', body: { status, note: note.trim() || undefined } }),
    onSuccess: (r) => { toast.success(t(`sec.errors.done.${r.status}`)); void qc.invalidateQueries({ queryKey: ['security'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const e = q.data;
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      width="max-w-2xl"
      title={e ? <span className="inline-flex items-center gap-2"><Badge tone={TONE[e.status]} dot>{t(`sec.errors.status.${e.status}`)}</Badge>{e.kind === 'JOB' ? t('sec.errors.jobFailed') : t('sec.errors.serverError')}</span> : t('sec.col.error')}
      footer={e && (
        e.status === 'OPEN' ? (
          <>
            <Button variant="outline" icon={<EyeOff className="h-4 w-4" />} loading={m.isPending && m.variables === 'IGNORED'} onClick={() => m.mutate('IGNORED')}>{t('sec.errors.ignore')}</Button>
            <Button icon={<CheckCircle2 className="h-4 w-4" />} loading={m.isPending && m.variables === 'RESOLVED'} onClick={() => m.mutate('RESOLVED')}>{t('sec.errors.resolve')}</Button>
          </>
        ) : <Button variant="outline" icon={<RotateCcw className="h-4 w-4" />} loading={m.isPending} onClick={() => m.mutate('OPEN')}>{t('sec.errors.reopen')}</Button>
      )}
    >
      {q.isLoading ? <Skeleton className="h-64" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : e && (
        <div className="space-y-5">
          <p dir="ltr" className="break-words rounded-xl bg-red-50 px-4 py-3 text-start font-mono text-sm text-red-900 ring-1 ring-red-200 dark:bg-red-950 dark:text-red-200 dark:ring-red-900">{e.name}: {e.message}</p>
          <DescriptionList
            items={[
              { label: t('sec.errors.where'), value: e.kind === 'JOB' ? <span dir="ltr">{e.jobName}</span> : <span dir="ltr" className="break-all">{e.method} {e.path}</span>, full: true },
              { label: t('sec.col.count'), value: t('sec.errors.countLine', { n: num(e.count), w: num(e.windowCount) }) },
              { label: t('sec.errors.status'), value: e.statusCode ? <span dir="ltr">{e.statusCode}</span> : '—' },
              { label: t('sec.col.firstSeen'), value: dateTime(e.firstSeenAt) },
              { label: t('sec.col.lastSeen'), value: dateTime(e.lastSeenAt) },
              { label: t('sec.errors.lastAlert'), value: e.lastAlertAt ? dateTime(e.lastAlertAt) : '—' },
              { label: t('sec.errors.resolvedAt'), value: e.resolvedAt ? dateTime(e.resolvedAt) : '—' },
            ]}
          />
          {e.context && (
            <section>
              <h3 className="mb-1.5 text-sm font-semibold text-ink-900 dark:text-white">{t('sec.errors.context')}</h3>
              <pre dir="ltr" className="max-h-56 overflow-auto rounded-xl bg-ink-50 p-3 text-start text-xs text-ink-700 dark:bg-ink-800 dark:text-ink-200">{JSON.stringify(e.context, null, 2)}</pre>
            </section>
          )}
          {e.stack && (
            <section>
              <h3 className="mb-1.5 text-sm font-semibold text-ink-900 dark:text-white">{t('sec.errors.stack')}</h3>
              <pre dir="ltr" className="max-h-72 overflow-auto rounded-xl bg-ink-950 p-3 text-start text-xs leading-relaxed text-ink-100">{e.stack}</pre>
            </section>
          )}
          <p className="text-xs text-ink-400">{t('sec.errors.scrubbed')}</p>
          <Field label={t('sec.errors.note')} hint={t('sec.errors.noteHint')}>
            {(fid) => <Textarea id={fid} rows={2} maxLength={500} value={note} onChange={(ev) => setNote(ev.target.value)} />}
          </Field>
        </div>
      )}
    </Drawer>
  );
}
