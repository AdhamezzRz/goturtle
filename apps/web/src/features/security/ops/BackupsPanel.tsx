import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, DatabaseBackup, Download, History, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, download } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ago, dateTime, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, KpiCard, Menu, Modal, type Column } from '@/components/ui';
import { bytes, type Backup, type BackupList, type BackupRestore } from '../api';
import '../i18n';

const STATUS_TONE = { RUNNING: 'progress', COMPLETED: 'success', FAILED: 'danger' } as const;
const RESTORE_TONE = { PREPARING: 'progress', RESTORING: 'progress', COMPLETED: 'success', FAILED: 'danger' } as const;

/** Ops → Settings → Security → Backups. */
export function BackupsPanel() {
  const { t } = useI18n();
  const { me } = useAuth();
  const superAdmin = me?.role === 'SUPER_ADMIN';
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['security', 'backups'],
    queryFn: () => api<BackupList>('/backups'),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && (d.summary.running || (d.summary.restore && ['PREPARING', 'RESTORING'].includes(d.summary.restore.status))) ? 3000 : 60_000;
    },
  });
  const [restore, setRestore] = useState<Backup | null>(null);
  const [remove, setRemove] = useState<Backup | null>(null);
  const now = useMutation({
    mutationFn: () => api<Backup>('/backups', { method: 'POST' }),
    onSuccess: (b) => { toast.success(b.status === 'COMPLETED' ? t('sec.backups.doneNow') : t('sec.backups.started')); void qc.invalidateQueries({ queryKey: ['security', 'backups'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (b: Backup) => api(`/backups/${b.id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success(t('sec.backups.deleted')); setRemove(null); void qc.invalidateQueries({ queryKey: ['security', 'backups'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const s = q.data?.summary;
  const stale = s && (s.lastSuccessAgeHours === null || s.lastSuccessAgeHours > 26);
  const cols: Column<Backup>[] = [
    { key: 'when', header: t('sec.col.when'), cell: (b) => <div><p className="font-medium text-ink-900 dark:text-white">{dateTime(b.startedAt)}</p><p dir="ltr" className="text-start text-xs text-ink-400">{b.fileName}</p></div> },
    { key: 'kind', header: t('sec.col.kind'), cell: (b) => <Badge>{t(`sec.backups.kind.${b.kind}`)}</Badge>, hideBelow: 'md' },
    { key: 'status', header: t('sec.col.state'), cell: (b) => (
      <div>
        <Badge tone={STATUS_TONE[b.status]} dot>{b.status === 'RUNNING' ? t('sec.backups.progress', { done: num(b.tablesDone), total: num(b.tablesTotal) }) : t(`sec.backups.status.${b.status}`)}</Badge>
        {b.error && <p className="mt-1 max-w-xs text-xs text-red-600">{b.error}</p>}
      </div>
    ) },
    { key: 'size', header: t('sec.col.size'), cell: (b) => <span dir="ltr">{b.status === 'COMPLETED' ? bytes(b.sizeBytes) : '—'}</span>, align: 'end' },
    { key: 'rows', header: t('sec.col.rows'), cell: (b) => num(b.rowsTotal), align: 'end', hideBelow: 'lg' },
    { key: 'sum', header: t('sec.col.checksum'), cell: (b) => (b.checksum ? <span dir="ltr" className="font-mono text-xs text-ink-500" title={b.checksum}>{b.checksum.slice(0, 12)}…</span> : '—'), hideBelow: 'xl' },
    { key: 'act', header: '', align: 'end', cell: (b) => superAdmin && b.status !== 'RUNNING' ? (
      <Menu
        trigger={<Button size="sm" variant="ghost">{t('sec.backups.actions')}</Button>}
        items={[
          { label: t('sec.backups.download'), icon: <Download className="h-4 w-4" />, onClick: () => void download(`/backups/${b.id}/download`, b.fileName).catch((e) => toast.error(errorMessage(e))), hidden: b.status !== 'COMPLETED' },
          { label: t('sec.backups.restore'), icon: <RotateCcw className="h-4 w-4" />, onClick: () => setRestore(b), hidden: !b.restorable, danger: true },
          { label: t('action.delete'), icon: <Trash2 className="h-4 w-4" />, onClick: () => setRemove(b), danger: true },
        ]}
      />
    ) : null },
  ];
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <KpiCard label={t('sec.backups.last')} value={s?.lastSuccessAt ? ago(s.lastSuccessAt) : '—'} icon={stale ? <AlertTriangle /> : <CheckCircle2 />} tone={stale ? 'sand' : 'turtle'} />
        <KpiCard label={t('sec.backups.schedule')} value={s ? (s.enabled ? t('sec.backups.daily', { hour: `${String(s.hour).padStart(2, '0')}:00` }) : t('sec.backups.off')) : '—'} icon={<History />} />
        <KpiCard label={t('sec.backups.stored')} value={s ? bytes(s.totalBytes) : '—'} hint={s ? t('sec.backups.keep', { n: num(s.retentionDays) }) : undefined} icon={<DatabaseBackup />} />
      </div>
      {stale && <p className="flex items-center gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-900"><AlertTriangle className="h-4 w-4 shrink-0" />{t('sec.backups.staleWarn')}</p>}
      {s?.restore && <RestoreBanner r={s.restore} />}
      <Card padded={false}>
        <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3">
          <div>
            <h3 className="text-base font-semibold text-ink-900 dark:text-ink-50">{t('sec.backups.title')}</h3>
            <p className="mt-0.5 max-w-2xl text-sm text-ink-500">{t('sec.backups.hint')}</p>
          </div>
          <Button icon={<DatabaseBackup className="h-4 w-4" />} loading={now.isPending} disabled={s?.running} onClick={() => now.mutate()}>{s?.running ? t('sec.backups.running') : t('sec.backups.now')}</Button>
        </div>
        <div className="px-5 pb-5">
          <DataTable
            columns={cols}
            rows={q.data?.data}
            rowKey={(b) => b.id}
            loading={q.isLoading}
            error={q.error}
            onRetry={() => q.refetch()}
            dense
            empty={<EmptyState icon={<DatabaseBackup />} title={t('sec.backups.none')} description={t('sec.backups.noneHint')} />}
            mobileCard={(b) => (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2"><span className="text-sm font-medium">{dateTime(b.startedAt)}</span><Badge tone={STATUS_TONE[b.status]} dot>{t(`sec.backups.status.${b.status}`)}</Badge></div>
                <p className="text-xs text-ink-500">{t(`sec.backups.kind.${b.kind}`)} · <span dir="ltr">{bytes(b.sizeBytes)}</span> · {t('sec.backups.rowsN', { n: num(b.rowsTotal) })}</p>
                {superAdmin && b.restorable && (
                  <div className="flex gap-2 pt-1">
                    <Button size="xs" variant="outline" icon={<Download className="h-3.5 w-3.5" />} onClick={() => void download(`/backups/${b.id}/download`, b.fileName)}>{t('sec.backups.download')}</Button>
                    <Button size="xs" variant="outline" className="text-red-600" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => setRestore(b)}>{t('sec.backups.restore')}</Button>
                  </div>
                )}
              </div>
            )}
          />
        </div>
      </Card>
      {!superAdmin && <p className="text-xs text-ink-500">{t('sec.backups.superOnly')}</p>}
      {restore && <RestoreModal backup={restore} onClose={() => setRestore(null)} />}
      <ConfirmDialog open={!!remove} onClose={() => setRemove(null)} onConfirm={() => remove && del.mutate(remove)} loading={del.isPending} danger title={t('sec.backups.deleteTitle')} description={remove?.fileName} confirmLabel={t('action.delete')} />
    </div>
  );
}

function RestoreBanner({ r }: { r: BackupRestore }) {
  const { t } = useI18n();
  const running = r.status === 'PREPARING' || r.status === 'RESTORING';
  return (
    <div className="flex items-start gap-3 rounded-xl border border-ink-100 bg-white px-4 py-3 text-sm dark:border-ink-800 dark:bg-ink-900">
      {running ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-turtle-600" /> : <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" />}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 font-medium text-ink-900 dark:text-white">
          {t('sec.backups.lastRestore')} <Badge tone={RESTORE_TONE[r.status]} dot>{t(`sec.backups.restoreStatus.${r.status}`)}</Badge>
        </p>
        <p className="mt-0.5 text-xs text-ink-500">
          <span dir="ltr">{r.fileName}</span> · {dateTime(r.startedAt)}{r.requestedByName ? ` · ${r.requestedByName}` : ''}
          {r.status === 'COMPLETED' && ` · ${t('sec.backups.restoredRows', { tables: num(r.tablesRestored), rows: num(r.rowsRestored) })}`}
        </p>
        {r.error && <p className="mt-1 text-xs text-red-600">{r.error}</p>}
      </div>
    </div>
  );
}

function RestoreModal({ backup, onClose }: { backup: Backup; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [typed, setTyped] = useState('');
  const m = useMutation({
    mutationFn: () => api(`/backups/${backup.id}/restore`, { method: 'POST', body: { confirmation: typed.trim() } }),
    onSuccess: () => { toast.success(t('sec.backups.restoreStarted')); void qc.invalidateQueries({ queryKey: ['security', 'backups'] }); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ok = typed.trim() === backup.confirmationPhrase;
  return (
    <Modal
      open
      onClose={onClose}
      title={t('sec.backups.restoreTitle')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button variant="danger" disabled={!ok} loading={m.isPending} onClick={() => m.mutate()}>{t('sec.backups.restore')}</Button></>}
    >
      <div className="space-y-4 text-sm">
        <p className="rounded-xl bg-red-50 px-3 py-2 text-red-800 ring-1 ring-red-200 dark:bg-red-950 dark:text-red-200 dark:ring-red-900">{t('sec.backups.restoreWarn', { date: dateTime(backup.startedAt) })}</p>
        <ul className="list-disc space-y-1 ps-5 text-ink-600 dark:text-ink-300">
          <li>{t('sec.backups.restoreStep1')}</li>
          <li>{t('sec.backups.restoreStep2')}</li>
          <li>{t('sec.backups.restoreStep3')}</li>
        </ul>
        <Field label={<>{t('sec.backups.typeToConfirm')} <code dir="ltr" className="rounded bg-ink-100 px-1.5 py-0.5 font-mono text-xs dark:bg-ink-800">{backup.confirmationPhrase}</code></>}>
          {(id) => <Input id={id} dir="ltr" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="font-mono" />}
        </Field>
      </div>
    </Modal>
  );
}
