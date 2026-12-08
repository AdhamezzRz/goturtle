import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BellOff, CheckCheck, MailWarning, MessageCircle, Plus, RefreshCw, Send, ShieldCheck, ShieldOff, Smartphone } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cairoToday, dateTime, num, pct, phone as formatPhone } from '@/lib/format';
import { useQueryState } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Skeleton, Tabs, Textarea, type Column } from '@/components/ui';
import { RequirePermission, Stat, StatGrid } from '@/portals/ops/components/opsb';
import { Ltr } from '../shared';
import type { DeliveryCounts, DeliveryStats, MessageChannel, OptOut } from '../types';
import '../i18n';

type Tab = 'overview' | 'optOuts';
const deliveryRate = (c: DeliveryCounts) => (c.sent + c.delivered + c.read + c.failed > 0 ? (c.delivered + c.read) / (c.sent + c.delivered + c.read + c.failed) : null);
const sentOf = (c: DeliveryCounts) => c.sent + c.delivered + c.read + c.failed;

/** Ops → Message delivery: WhatsApp / SMS delivery rates from provider receipts, fallbacks and opt-outs. */
export default function MessageDeliveryPage() {
  const { t } = useI18n();
  const [s, setS] = useQueryState({ tab: 'overview' });
  return (
    <RequirePermission permission="audit.read">
      <PageHeader title={t('cx.msg.title')} subtitle={t('cx.msg.subtitle')} />
      <Tabs<Tab> className="mb-5" value={s.tab as Tab} onChange={(v) => setS({ tab: v })} tabs={[{ value: 'overview', label: t('cx.msg.tab.overview') }, { value: 'optOuts', label: t('cx.msg.tab.optOuts') }]} />
      {s.tab === 'optOuts' ? <OptOutsTab /> : <Overview />}
    </RequirePermission>
  );
}

function Overview() {
  const { t } = useI18n();
  const [f, setF] = useQueryState({ from: cairoToday(-6), to: cairoToday() });
  const q = useQuery({
    queryKey: ['messaging', 'stats', f.from, f.to],
    queryFn: () => api<DeliveryStats>('/messaging/delivery-stats', { query: { from: f.from, to: f.to } }),
    placeholderData: keepPreviousData,
  });
  const d = q.data;
  const c = d?.totals;
  const rate = c ? deliveryRate(c) : null;
  const channelLabel = (ch: MessageChannel) => t(`cx.msg.channel.${ch}`);
  const countCols = <T extends DeliveryCounts>(): Column<T>[] => [
    { key: 'sent', header: t('cx.msg.sent'), align: 'end', cell: (r) => <span className="ltr tabular">{num(sentOf(r))}</span> },
    { key: 'delivered', header: t('cx.msg.delivered'), align: 'end', cell: (r) => <span className="ltr tabular">{num(r.delivered + r.read)}</span> },
    { key: 'read', header: t('cx.msg.read'), align: 'end', hideBelow: 'md', cell: (r) => <span className="ltr tabular">{num(r.read)}</span> },
    { key: 'failed', header: t('cx.msg.failed'), align: 'end', cell: (r) => <span className={r.failed ? 'ltr tabular font-semibold text-red-600 dark:text-red-400' : 'ltr tabular'}>{num(r.failed)}</span> },
    { key: 'fallbacks', header: t('cx.msg.fallbacks'), align: 'end', hideBelow: 'lg', cell: (r) => <span className="ltr tabular">{num(r.fallbacks)}</span> },
    { key: 'rate', header: t('cx.msg.deliveryRate'), align: 'end', cell: (r) => { const x = deliveryRate(r); return <span className="ltr tabular font-semibold">{x === null ? '—' : pct(x)}</span>; } },
  ];
  const channelCols: Column<DeliveryStats['byChannel'][number]>[] = [
    { key: 'channel', header: t('cx.msg.col.channel'), cell: (r) => <span className="font-medium">{channelLabel(r.channel)}</span> },
    ...countCols<DeliveryStats['byChannel'][number]>(),
  ];
  const templateCols: Column<DeliveryStats['byTemplate'][number]>[] = [
    { key: 'template', header: t('cx.msg.col.template'), cell: (r) => <div className="min-w-0"><Ltr className="truncate font-mono text-xs font-semibold">{r.template}</Ltr><p className="text-xs text-ink-500">{channelLabel(r.channel)}</p></div> },
    ...countCols<DeliveryStats['byTemplate'][number]>(),
  ];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('cx.msg.from')}>{(id) => <Input id={id} type="date" value={f.from} max={f.to} onChange={(e) => setF({ from: e.target.value })} className="w-[160px]" />}</Field>
        <Field label={t('cx.msg.to')}>{(id) => <Input id={id} type="date" value={f.to} min={f.from} max={cairoToday()} onChange={(e) => setF({ to: e.target.value })} className="w-[160px]" />}</Field>
        <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />} loading={q.isFetching} onClick={() => q.refetch()}>{t('action.refresh')}</Button>
      </div>
      {q.isError && <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>}
      <StatGrid cols={4}>
        <Stat loading={q.isLoading} icon={<Send />} tone="sky" label={t('cx.msg.total')} value={c ? num(c.total) : '—'} hint={c && c.queued ? `${t('cx.msg.queued')}: ${num(c.queued)}` : undefined} />
        <Stat loading={q.isLoading} icon={<CheckCheck />} label={t('cx.msg.deliveryRate')} value={rate === null ? '—' : pct(rate)} hint={c ? t('cx.msg.ofSent', { n: num(c.delivered + c.read), total: num(sentOf(c)) }) : undefined} />
        <Stat loading={q.isLoading} icon={<MailWarning />} tone="red" label={t('cx.msg.failed')} value={c ? num(c.failed) : '—'} hint={c ? `${t('cx.msg.fallbacks')}: ${num(c.fallbacks)}` : undefined} />
        <Stat loading={q.isLoading} icon={<BellOff />} tone="ink" label={t('cx.msg.suppressed')} value={c ? num(c.suppressed) : '—'} hint={d ? `${t('cx.msg.tab.optOuts')}: ${num(d.optOuts)}` : undefined} />
      </StatGrid>

      <div className="grid gap-6 xl:grid-cols-3 [&>*]:min-w-0">
        <Card padded={false} className="overflow-hidden xl:col-span-2">
          <div className="p-5 pb-0"><CardHeader title={t('cx.msg.byChannel')} /></div>
          <DataTable dense columns={channelCols} rows={d?.byChannel} rowKey={(r) => r.channel} loading={q.isLoading} empty={<EmptyState title={t('cx.msg.empty')} />} />
        </Card>
        <Card>
          <CardHeader title={t('cx.msg.providers')} />
          {!d ? <Skeleton className="h-40" /> : (
            <ul className="space-y-3 text-sm">
              <ProviderRow icon={<MessageCircle className="h-4 w-4" />} label={t('cx.msg.channel.WHATSAPP')} name={d.providers.whatsapp} />
              <ProviderRow icon={<Smartphone className="h-4 w-4" />} label={t('cx.msg.channel.SMS')} name={d.providers.sms} />
              <li className="rounded-xl bg-ink-50 p-3 dark:bg-ink-800/60">
                <p className="flex items-center gap-1.5 font-medium text-ink-800 dark:text-ink-100">
                  {d.providers.webhookConfigured ? <ShieldCheck className="h-4 w-4 text-turtle-600" /> : <ShieldOff className="h-4 w-4 text-amber-600" />}
                  {t('cx.msg.webhook')}
                </p>
                <Ltr className="mt-1 block break-all font-mono text-xs text-ink-600 dark:text-ink-300">{d.providers.webhookUrl}</Ltr>
                <p className="mt-1 text-xs text-ink-500">{t(d.providers.webhookConfigured ? 'cx.msg.webhookOn' : 'cx.msg.webhookOff')}</p>
              </li>
              <li className="space-y-1 text-xs text-ink-600 dark:text-ink-300">
                <p>{!d.fallback.enabled ? t('cx.msg.fallbackOff') : d.fallback.afterMinutes > 0 ? t('cx.msg.fallbackRule', { m: num(d.fallback.afterMinutes) }) : t('cx.msg.fallbackFailedOnly')}</p>
                <p>{t('cx.msg.attempts', { n: num(d.fallback.maxAttempts) })}</p>
              </li>
            </ul>
          )}
        </Card>
      </div>

      <Card padded={false} className="overflow-hidden">
        <div className="p-5 pb-0"><CardHeader title={t('cx.msg.byTemplate')} /></div>
        <DataTable dense columns={templateCols} rows={d?.byTemplate} rowKey={(r) => `${r.channel}:${r.template}`} loading={q.isLoading} empty={<EmptyState title={t('cx.msg.empty')} />} />
      </Card>
    </div>
  );
}

function ProviderRow({ icon, label, name }: { icon: React.ReactNode; label: string; name: string }) {
  const { t } = useI18n();
  return (
    <li className="flex items-center justify-between gap-3">
      <span className="inline-flex items-center gap-2 text-ink-700 dark:text-ink-200">{icon}{label}</span>
      {name === 'console' ? <Badge tone="warning">{t('cx.msg.provider.console')}</Badge> : <Badge tone="success"><Ltr>{name}</Ltr></Badge>}
    </li>
  );
}

function OptOutsTab() {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [f, setF] = useQueryState({ oq: '', opage: '1' });
  const [adding, setAdding] = useState(false);
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [removing, setRemoving] = useState<OptOut | null>(null);
  const q = useQuery({
    queryKey: ['messaging', 'opt-outs', f.oq, f.opage],
    queryFn: () => api<Paginated<OptOut>>('/messaging/opt-outs', { query: { q: f.oq || undefined, page: f.opage, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['messaging'] });
  const add = useMutation({
    mutationFn: () => api<{ ok: boolean; created: boolean }>('/messaging/opt-outs', { method: 'POST', body: { phone: phone.trim(), note: note.trim() || undefined } }),
    onSuccess: (r) => {
      toast.success(t(r.created ? 'cx.msg.optOutAdded' : 'cx.msg.optOutExists', { phone: phone.trim() }));
      setAdding(false); setPhone(''); setNote('');
      void refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/messaging/opt-outs/${id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success(t('cx.msg.optOutRemoved')); setRemoving(null); void refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const manage = can('tickets.manage');
  const columns: Column<OptOut>[] = [
    { key: 'phone', header: t('cx.msg.optOutPhone'), cell: (r) => <Ltr className="font-mono text-sm font-semibold">{formatPhone(r.phone)}</Ltr> },
    { key: 'source', header: t('cx.msg.optOutSource'), cell: (r) => <div><p className="text-sm">{t(`cx.msg.optOutSource.${r.source}`)}</p>{r.note && <p className="line-clamp-1 text-xs text-ink-500">{r.note}</p>}</div> },
    { key: 'at', header: t('common.date'), hideBelow: 'md', cell: (r) => <span className="text-sm text-ink-600 dark:text-ink-300">{dateTime(r.createdAt)}</span> },
    ...(manage ? [{ key: 'actions', header: '', align: 'end' as const, cell: (r: OptOut) => <Button size="xs" variant="ghost" onClick={(e) => { e.stopPropagation(); setRemoving(r); }}>{t('cx.msg.optOutRemove')}</Button> }] : []),
  ];
  return (
    <div className="space-y-4">
      <p className="rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-900 ring-1 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-200 dark:ring-sky-900">{t('cx.msg.optOutHint')}</p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Input className="sm:max-w-xs" value={f.oq} onChange={(e) => setF({ oq: e.target.value, opage: '1' })} placeholder={t('cx.msg.optOutPhone')} aria-label={t('action.search')} />
        {manage && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>{t('cx.msg.optOutAdd')}</Button>}
      </div>
      <DataTable
        columns={columns}
        rows={q.data?.data}
        rowKey={(r) => r.id}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => q.refetch()}
        empty={<EmptyState icon={<BellOff className="h-7 w-7" />} title={t('cx.msg.optOutEmpty')} />}
        mobileCard={(r) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Ltr className="font-mono text-sm font-semibold">{formatPhone(r.phone)}</Ltr>
              <p className="text-xs text-ink-500">{t(`cx.msg.optOutSource.${r.source}`)} · {dateTime(r.createdAt)}</p>
            </div>
            {manage && <Button size="xs" variant="ghost" onClick={() => setRemoving(r)}>{t('cx.msg.optOutRemove')}</Button>}
          </div>
        )}
        footer={q.data && q.data.meta.totalPages > 1 ? <Pagination page={q.data.meta.page} totalPages={q.data.meta.totalPages} total={q.data.meta.total} onPage={(p) => setF({ opage: String(p) })} /> : null}
      />
      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title={t('cx.msg.optOutAdd')}
        footer={<><Button variant="ghost" onClick={() => setAdding(false)}>{t('action.cancel')}</Button><Button disabled={phone.trim().length < 8} loading={add.isPending} onClick={() => add.mutate()}>{t('action.save')}</Button></>}
      >
        <div className="space-y-4">
          <Field label={t('cx.msg.optOutPhone')} required>{(id) => <Input id={id} type="tel" dir="ltr" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="01012345678" />}</Field>
          <Field label={t('cx.msg.optOutNote')}>{(id) => <Textarea id={id} rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        </div>
      </Modal>
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && remove.mutate(removing.id)}
        title={t('cx.msg.optOutRemove')}
        description={removing ? formatPhone(removing.phone) : ''}
        confirmLabel={t('cx.msg.optOutRemove')}
        loading={remove.isPending}
      />
    </div>
  );
}
