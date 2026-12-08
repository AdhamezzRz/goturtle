import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Megaphone, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { ago, dateTime, num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Textarea } from '@/components/ui';
import type { ComponentId, Incident, IncidentImpact, IncidentStatus, StatusDetails } from '../api';
import { STATE_DOT, UptimeBars, uptimeText } from '../status/UptimeBars';
import '../i18n';

const COMPONENTS: ComponentId[] = ['api', 'database', 'jobs', 'notifications'];
const IMPACTS: IncidentImpact[] = ['MINOR', 'MAJOR', 'CRITICAL', 'MAINTENANCE'];
const STATUSES: IncidentStatus[] = ['INVESTIGATING', 'IDENTIFIED', 'MONITORING', 'RESOLVED'];
export const IMPACT_TONE = { MINOR: 'warning', MAJOR: 'warning', CRITICAL: 'danger', MAINTENANCE: 'info' } as const;

/** Ops → Settings → Security → Status page: live checks with internals, and incidents. */
export function StatusPanel() {
  const { t } = useI18n();
  const d = useQuery({ queryKey: ['security', 'status-details'], queryFn: () => api<StatusDetails>('/status/details'), refetchInterval: 30_000 });
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title={t('sec.status.live')}
          subtitle={t('sec.status.liveHint', { n: num(Math.round((d.data?.sampleEverySeconds ?? 300) / 60)) })}
          actions={<a href="/status" target="_blank" rel="noreferrer"><Button size="sm" variant="outline" iconEnd={<ExternalLink className="h-3.5 w-3.5" />}>{t('sec.status.open')}</Button></a>}
        />
        {d.isLoading ? <Skeleton className="h-48" /> : d.error ? <ErrorState error={d.error} onRetry={() => d.refetch()} /> : d.data && (
          <ul className="divide-y divide-ink-100 dark:divide-ink-800">
            {d.data.checks.map((c) => (
              <li key={c.component} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-2 font-semibold text-ink-900 dark:text-white">
                    <span className={cn('h-2.5 w-2.5 rounded-full', STATE_DOT[c.state])} />
                    {t(`status.c.${c.component}`)}
                    <span className="text-sm font-normal text-ink-500">· {t(`status.state.${c.state}`)}</span>
                  </p>
                  <span className="text-xs text-ink-500">{t('status.uptime90', { pct: uptimeText(d.data.history[c.component].uptime) })}</span>
                </div>
                <Internals c={c} />
                <UptimeBars className="mt-3" days={d.data.history[c.component].days} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Incidents />
    </div>
  );
}

function Internals({ c }: { c: StatusDetails['checks'][number] }) {
  const { t } = useI18n();
  const facts: ReactNode[] = [];
  if (c.component === 'api') {
    const secs = Number(c.detail.uptimeSeconds ?? 0);
    facts.push(secs < 3600 ? t('sec.status.uptimeMin', { m: num(Math.floor(secs / 60)) }) : t('sec.status.uptime', { h: num(Math.floor(secs / 3600)) }));
  }
  if (c.component === 'database') facts.push(c.detail.latencyMs === null ? t('sec.status.dbDown') : t('sec.status.latency', { ms: num(Number(c.detail.latencyMs)) }));
  if (c.component === 'jobs') {
    facts.push(c.detail.lastRunSecondsAgo === null ? t('sec.status.noJobRun') : t('sec.status.lastJob', { s: num(Number(c.detail.lastRunSecondsAgo)) }));
    const i = (c.internal ?? {}) as { failing?: string[]; overdue?: string[] };
    if (i.failing?.length) facts.push(<>{t('sec.status.failing', { list: '' })}<bdi className="font-mono">{i.failing.join(', ')}</bdi></>);
    if (i.overdue?.length) facts.push(<>{t('sec.status.overdue', { list: '' })}<bdi className="font-mono">{i.overdue.join(', ')}</bdi></>);
  }
  if (c.component === 'notifications') {
    const ch = ((c.internal ?? {}) as { channels?: Record<string, { provider: string; sandbox: boolean; sent: number; failed: number }> }).channels ?? {};
    for (const [k, v] of Object.entries(ch)) {
      facts.push(
        <>
          <b className="font-medium text-ink-700 dark:text-ink-200">{t(`sec.status.ch.${k}`)}</b>: <bdi>{v.provider}</bdi>
          {v.sandbox && ` (${t('sec.status.sandbox')})`} · {t('sec.status.sentFailed', { s: num(v.sent), f: num(v.failed) })}
        </>,
      );
    }
  }
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-ink-500">
      {facts.map((f, k) => <li key={k}>{f}</li>)}
    </ul>
  );
}

function Incidents() {
  const { t, pick } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'incidents'], queryFn: () => api<Paginated<Incident>>('/status/incidents', { query: { pageSize: 50 } }) });
  const [create, setCreate] = useState(false);
  const [update, setUpdate] = useState<Incident | null>(null);
  const [remove, setRemove] = useState<Incident | null>(null);
  const del = useMutation({
    mutationFn: (i: Incident) => api(`/status/incidents/${i.id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success(t('sec.incidents.deleted')); setRemove(null); void qc.invalidateQueries({ queryKey: ['security'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rows = q.data?.data ?? [];
  return (
    <Card>
      <CardHeader title={t('sec.incidents.title')} subtitle={t('sec.incidents.hint')} actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCreate(true)}>{t('sec.incidents.new')}</Button>} />
      {q.isLoading ? <Skeleton className="h-32" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : rows.length === 0 ? (
        <EmptyState icon={<Megaphone />} title={t('sec.incidents.none')} description={t('sec.incidents.noneHint')} />
      ) : (
        <ul className="divide-y divide-ink-100 dark:divide-ink-800">
          {rows.map((i) => {
            const last = i.updates[i.updates.length - 1];
            return (
              <li key={i.id} className="flex flex-wrap items-start gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-semibold text-ink-900 dark:text-white">
                    {pick({ en: i.title, ar: i.titleAr })}
                    <Badge tone={IMPACT_TONE[i.impact]}>{t(`status.impact.${i.impact}`)}</Badge>
                    <Badge tone={i.resolvedAt ? 'success' : 'progress'} dot>{t(`status.istatus.${i.status}`)}</Badge>
                  </p>
                  <p className="mt-0.5 text-xs text-ink-500">{i.components.map((c) => t(`status.c.${c}`)).join(' · ')} · {t('sec.incidents.started', { ago: ago(i.startedAt) })}{i.resolvedAt ? ` · ${t('sec.incidents.resolvedAt', { date: dateTime(i.resolvedAt) })}` : ''}</p>
                  {last && <p className="mt-1 text-sm text-ink-600 dark:text-ink-300">{pick({ en: last.message, ar: last.messageAr })}{last.byName ? <span className="text-xs text-ink-400"> — {last.byName}</span> : null}</p>}
                </div>
                <div className="flex shrink-0 gap-1">
                  {!i.resolvedAt && <Button size="sm" variant="outline" onClick={() => setUpdate(i)}>{t('sec.incidents.update')}</Button>}
                  <Button size="sm" variant="ghost" aria-label={t('action.delete')} icon={<Trash2 className="h-4 w-4" />} onClick={() => setRemove(i)} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {create && <IncidentModal onClose={() => setCreate(false)} />}
      {update && <UpdateModal incident={update} onClose={() => setUpdate(null)} />}
      <ConfirmDialog open={!!remove} onClose={() => setRemove(null)} onConfirm={() => remove && del.mutate(remove)} loading={del.isPending} danger title={t('sec.incidents.deleteTitle')} description={t('sec.incidents.deleteBody')} confirmLabel={t('action.delete')} />
    </Card>
  );
}

function IncidentModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [f, setF] = useState({ title: '', titleAr: '', impact: 'MINOR' as IncidentImpact, components: [] as ComponentId[], message: '', messageAr: '' });
  const [err, setErr] = useState<Record<string, string>>({});
  const m = useMutation({
    mutationFn: () => api('/status/incidents', { method: 'POST', body: { ...f, titleAr: f.titleAr.trim() || undefined, messageAr: f.messageAr.trim() || undefined } }),
    onSuccess: () => { toast.success(t('sec.incidents.posted')); void qc.invalidateQueries({ queryKey: ['security'] }); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = () => {
    const e: Record<string, string> = {};
    if (f.title.trim().length < 3) e.title = t('sec.incidents.errTitle');
    if (!f.components.length) e.components = t('sec.incidents.errComponents');
    if (f.message.trim().length < 3) e.message = t('sec.incidents.errMessage');
    setErr(e);
    if (!Object.keys(e).length) m.mutate();
  };
  return (
    <Modal open onClose={onClose} size="lg" title={t('sec.incidents.new')} description={t('sec.incidents.newHint')} footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={m.isPending} onClick={submit}>{t('sec.incidents.post')}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('sec.incidents.fTitle')} error={err.title} required>{(id) => <Input id={id} dir="ltr" maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Tracking pages load slowly" />}</Field>
        <Field label={t('sec.incidents.fTitleAr')}>{(id) => <Input id={id} dir="rtl" maxLength={200} value={f.titleAr} onChange={(e) => setF({ ...f, titleAr: e.target.value })} placeholder="صفحات التتبع بطيئة" />}</Field>
        <Field label={t('sec.incidents.fImpact')}>{(id) => <Select id={id} value={f.impact} onChange={(e) => setF({ ...f, impact: e.target.value as IncidentImpact })} options={IMPACTS.map((i) => ({ value: i, label: t(`status.impact.${i}`) }))} />}</Field>
        <Field label={t('sec.incidents.fComponents')} error={err.components}>
          {() => (
            <div className="grid grid-cols-2 gap-2 pt-1">
              {COMPONENTS.map((c) => <Checkbox key={c} label={t(`status.c.${c}`)} checked={f.components.includes(c)} onChange={(e) => setF({ ...f, components: e.target.checked ? [...f.components, c] : f.components.filter((x) => x !== c) })} />)}
            </div>
          )}
        </Field>
        <Field label={t('sec.incidents.fMessage')} error={err.message} required className="sm:col-span-2">{(id) => <Textarea id={id} dir="ltr" rows={3} maxLength={1000} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} />}</Field>
        <Field label={t('sec.incidents.fMessageAr')} hint={t('sec.incidents.arHint')} className="sm:col-span-2">{(id) => <Textarea id={id} dir="rtl" rows={3} maxLength={1000} value={f.messageAr} onChange={(e) => setF({ ...f, messageAr: e.target.value })} />}</Field>
      </div>
    </Modal>
  );
}

function UpdateModal({ incident, onClose }: { incident: Incident; onClose: () => void }) {
  const { t, pick } = useI18n();
  const qc = useQueryClient();
  const [status, setStatus] = useState<IncidentStatus>(incident.status === 'INVESTIGATING' ? 'IDENTIFIED' : incident.status === 'IDENTIFIED' ? 'MONITORING' : 'RESOLVED');
  const [message, setMessage] = useState('');
  const [messageAr, setMessageAr] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api(`/status/incidents/${incident.id}/updates`, { method: 'POST', body: { status, message: message.trim(), messageAr: messageAr.trim() || undefined } }),
    onSuccess: () => { toast.success(t('sec.incidents.updated')); void qc.invalidateQueries({ queryKey: ['security'] }); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t('sec.incidents.update')}
      description={pick({ en: incident.title, ar: incident.titleAr })}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={m.isPending} onClick={() => (message.trim().length < 3 ? setErr(t('sec.incidents.errMessage')) : m.mutate())}>{t('sec.incidents.post')}</Button></>}
    >
      <div className="space-y-4">
        <Field label={t('sec.incidents.fStatus')}>{(id) => <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as IncidentStatus)} options={STATUSES.map((s) => ({ value: s, label: t(`status.istatus.${s}`) }))} />}</Field>
        <Field label={t('sec.incidents.fMessage')} error={err} required>{(id) => <Textarea id={id} dir="ltr" rows={3} maxLength={1000} value={message} onChange={(e) => { setMessage(e.target.value); setErr(null); }} />}</Field>
        <Field label={t('sec.incidents.fMessageAr')} hint={t('sec.incidents.arHint')}>{(id) => <Textarea id={id} dir="rtl" rows={3} maxLength={1000} value={messageAr} onChange={(e) => setMessageAr(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}
