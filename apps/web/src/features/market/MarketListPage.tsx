import { useRef, useState, type DragEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileSpreadsheet, Lock, Search, SlidersHorizontal, UploadCloud, X } from 'lucide-react';
import { Button, Card, DataTable, EmptyState, Field, Input, PageHeader, Pagination, ProgressBar, Spinner, type Column } from '@/components/ui';
import { RequirePermission } from '@/portals/ops/components/opsb';
import { ApiError } from '@/lib/api';
import { dateOnly, num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { marketKeys, uploadStudy, useStudies } from './data';
import { dayName, joinList } from './shared';
import type { StudyListRow } from './types';
import './i18n';

const MAX_BYTES = 15 * 1024 * 1024;
const OK_EXT = /\.(xlsx|csv)$/i;

export default function MarketListPage() {
  return (
    <RequirePermission permission="analytics.read">
      <MarketList />
    </RequirePermission>
  );
}

function MarketList() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useStudies(q, page);
  const rows = list.data?.data;
  const empty = !list.isLoading && !q && rows?.length === 0;

  const columns: Column<StudyListRow>[] = [
    {
      key: 'name',
      header: t('market.list.col.study'),
      cell: (r) => (
        <div className="min-w-0">
          <p className="truncate font-semibold text-ink-900 dark:text-white">{r.name}</p>
          <p className="truncate text-xs text-ink-500"><span className="ltr">{r.sourceFileName}</span>{r.createdByName ? ` · ${t('market.list.by', { name: r.createdByName })}` : ''}</p>
        </div>
      ),
    },
    { key: 'period', header: t('market.list.col.period'), hideBelow: 'md', cell: (r) => <span className="whitespace-nowrap">{dayName(r.periodStart)} – {dayName(r.periodEnd, { day: 'numeric', month: 'short', year: 'numeric' })}</span> },
    { key: 'orders', header: t('market.list.col.orders'), align: 'end', cell: (r) => <span className="tabular-nums">{num(r.orderCount)}</span> },
    {
      key: 'board',
      header: t('market.list.col.board'),
      hideBelow: 'sm',
      cell: (r) => (
        <div className="flex min-w-[8rem] items-center gap-2">
          <ProgressBar value={r.tasks.total ? r.tasks.done / r.tasks.total : 0} className="w-20" />
          <span className="ltr text-xs tabular-nums text-ink-500">{num(r.tasks.done)}/{num(r.tasks.total)}</span>
        </div>
      ),
    },
    { key: 'created', header: t('market.list.col.created'), hideBelow: 'lg', cell: (r) => <span className="whitespace-nowrap text-ink-500">{dateOnly(r.createdAt)}</span> },
  ];

  return (
    <div>
      <PageHeader title={t('market.title')} subtitle={t('market.subtitle')} />
      <Uploader onDone={(id) => navigate(`/ops/market/${id}`)} />
      {empty ? (
        <Card className="mt-6" padded={false}>
          <EmptyState icon={<FileSpreadsheet className="h-7 w-7" />} title={t('market.empty.title')} description={t('market.empty.body')} />
        </Card>
      ) : (
        <div className="mt-6">
          <div className="mb-3 flex items-center justify-between gap-3">
            <Input
              aria-label={t('market.list.search')}
              placeholder={t('market.list.search')}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              leading={<Search className="h-4 w-4" />}
              className="max-w-xs"
            />
          </div>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            loading={list.isLoading}
            error={list.error}
            onRetry={() => list.refetch()}
            onRowClick={(r) => navigate(`/ops/market/${r.id}`)}
            mobileCard={(r) => (
              <div className="min-w-0">
                <p className="truncate font-semibold text-ink-900 dark:text-white">{r.name}</p>
                <p className="mt-0.5 text-xs text-ink-500">{t('market.list.orders', { n: num(r.orderCount) })} · {dayName(r.periodStart)} – {dayName(r.periodEnd)}</p>
                <div className="mt-2 flex items-center gap-2">
                  <ProgressBar value={r.tasks.total ? r.tasks.done / r.tasks.total : 0} className="w-24" />
                  <span className="text-xs text-ink-500">{t('market.list.board', { done: num(r.tasks.done), total: num(r.tasks.total) })}</span>
                </div>
              </div>
            )}
          />
          {list.data && list.data.meta.totalPages > 1 && (
            <div className="mt-3">
              <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={setPage} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type Stage = { kind: 'idle' } | { kind: 'uploading'; ratio: number } | { kind: 'analysing' };

function Uploader({ onDone }: { onDone: (id: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [campaignDayMin, setCampaignDayMin] = useState('200');
  const [drops, setDrops] = useState('25');
  const [showOptions, setShowOptions] = useState(false);
  const [over, setOver] = useState(false);
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [error, setError] = useState<{ message: string } | null>(null);
  const busy = stage.kind !== 'idle';

  const pick = (f: File | undefined | null) => {
    setError(null);
    if (!f) return;
    if (!OK_EXT.test(f.name)) return setError({ message: t('market.upload.badType') });
    if (f.size > MAX_BYTES) return setError({ message: t('market.upload.tooBig') });
    setFile(f);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (!busy) pick(e.dataTransfer.files?.[0]);
  };

  const start = async () => {
    if (!file) return;
    setError(null);
    const form = new FormData();
    form.append('file', file);
    if (name.trim()) form.append('name', name.trim());
    if (campaignDayMin && campaignDayMin !== '200') form.append('campaignDayMin', campaignDayMin);
    if (drops && drops !== '25') form.append('dropsPerHero', drops);
    abort.current = new AbortController();
    setStage({ kind: 'uploading', ratio: 0 });
    try {
      const study = await uploadStudy(
        form,
        (ratio) => setStage(ratio >= 1 ? { kind: 'analysing' } : { kind: 'uploading', ratio }),
        abort.current.signal,
      );
      qc.setQueryData(marketKeys.study(study.id), study);
      qc.invalidateQueries({ queryKey: ['market', 'studies'] });
      toast.success(t('market.upload.done'));
      onDone(study.id);
    } catch (err) {
      setStage({ kind: 'idle' });
      if ((err as Error).name === 'AbortError') return;
      const e = err as ApiError;
      if (e.code === 'MARKET_MISSING_COLUMNS') {
        const d = e.details as { sheet?: string; missing?: string[] } | undefined;
        const list = (d?.missing ?? []).map((m) => t(`market.col.missing.${m.includes('|') ? 'location' : m}`));
        setError({ message: t('market.error.missingColumns', { sheet: d?.sheet ?? '', list: joinList(list) }) });
      } else setError({ message: errorMessage(err) });
    }
  };

  return (
    <Card>
      <h2 className="font-semibold text-ink-900 dark:text-white">{t('market.upload.title')}</h2>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          'mt-3 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-8 text-center transition-colors',
          over ? 'border-turtle-500 bg-turtle-50 dark:bg-turtle-950/40' : 'border-ink-200 bg-cream-50 dark:border-ink-700 dark:bg-ink-900/40',
        )}
        data-testid="market-dropzone"
      >
        {file ? (
          <div className="flex w-full max-w-md items-center gap-3 rounded-xl bg-white p-3 text-start shadow-sm dark:bg-ink-800">
            <FileSpreadsheet className="h-8 w-8 shrink-0 text-turtle-600" />
            <div className="min-w-0 flex-1">
              <p className="ltr truncate text-sm font-semibold text-ink-900 dark:text-white">{file.name}</p>
              <p className="text-xs text-ink-500">{num(Math.round(file.size / 1024))} KB</p>
            </div>
            {!busy && (
              <button type="button" onClick={() => setFile(null)} className="rounded-lg p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700 dark:hover:bg-ink-700" aria-label={t('market.action.remove')}>
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        ) : (
          <>
            <UploadCloud className="h-10 w-10 text-turtle-600" />
            <p className="mt-2 font-semibold text-ink-900 dark:text-white">{t('market.upload.drop')}</p>
            <p className="my-1 text-sm text-ink-500">{t('market.upload.or')}</p>
            <Button variant="outline" size="sm" onClick={() => input.current?.click()}>{t('market.upload.browse')}</Button>
          </>
        )}
        <input
          ref={input}
          type="file"
          accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          className="sr-only"
          aria-label={t('market.upload.browse')}
          onChange={(e) => {
            pick(e.target.files?.[0]);
            e.target.value = '';
          }}
          data-testid="market-file"
        />
        <p className="mt-3 max-w-xl text-xs leading-relaxed text-ink-500">{t('market.upload.hint')}</p>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field label={t('market.upload.name')}>
          {(id) => <Input id={id} value={name} maxLength={160} placeholder={t('market.upload.namePh')} onChange={(e) => setName(e.target.value)} disabled={busy} />}
        </Field>
        <div className="flex gap-2">
          <Button variant="ghost" icon={<SlidersHorizontal className="h-4 w-4" />} onClick={() => setShowOptions((v) => !v)} aria-expanded={showOptions}>{t('market.upload.advanced')}</Button>
          <Button onClick={start} disabled={!file || busy} loading={busy} icon={<UploadCloud className="h-4 w-4" />} data-testid="market-start">{t('market.upload.start')}</Button>
        </div>
      </div>
      {showOptions && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label={t('market.upload.campaignDayMin')}>
            {(id) => <Input id={id} type="number" min={2} max={100000} value={campaignDayMin} onChange={(e) => setCampaignDayMin(e.target.value)} disabled={busy} />}
          </Field>
          <Field label={t('market.upload.dropsPerHero')}>
            {(id) => <Input id={id} type="number" min={5} max={200} value={drops} onChange={(e) => setDrops(e.target.value)} disabled={busy} />}
          </Field>
        </div>
      )}

      {stage.kind !== 'idle' && (
        <div className="mt-4" aria-live="polite">
          {stage.kind === 'uploading' ? (
            <>
              <p className="mb-1.5 text-sm text-ink-600 dark:text-ink-300">{t('market.upload.uploading', { pct: num(Math.round(stage.ratio * 100)) })}</p>
              <ProgressBar value={stage.ratio} />
            </>
          ) : (
            <p className="flex items-center gap-2 text-sm text-ink-600 dark:text-ink-300"><Spinner className="h-4 w-4" />{t('market.upload.analysing')}</p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error.message}</p>
      )}
      <p className="mt-4 flex items-start gap-2 text-xs text-ink-500"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />{t('market.upload.private')}</p>
    </Card>
  );
}
