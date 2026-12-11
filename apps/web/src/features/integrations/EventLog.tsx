import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, History, RotateCcw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useDebounced } from '@/lib/hooks';
import { ago, dateTime, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, DataTable, DescriptionList, Drawer, EmptyState, Input, Pagination, Select, Skeleton, type Column } from '@/components/ui';
import { OUTCOMES, OUTCOME_TONE, PlatformLogo, platformLabel, reasonText } from './catalog';
import type { IntegrationEvent, ReplayResult } from './types';
import './i18n';

type T = (key: string, vars?: Record<string, string | number>) => string;

/** A short human title for a log row: what happened, in the reader's language. */
export function eventTitle(t: T, e: IntegrationEvent): string {
  switch (e.kind) {
    case 'order.create': return t('integ.kind.orderCreate');
    case 'order.cancel': return t('integ.kind.orderCancel');
    case 'signature': return t('integ.kind.signature');
    case 'status.sync': {
      const key = `integ.syncEvent.${e.topic}`;
      const label = t(key);
      return t('integ.kind.statusSync', { status: label === key ? (e.topic ?? '') : label });
    }
    case 'import.run': return e.origin === 'RECONCILE' ? t('integ.kind.reconcile') : t('integ.kind.import');
    case 'webhooks.register': return t('integ.kind.webhooksRegister');
    case 'webhooks.remove': return t('integ.kind.webhooksRemove');
    default: return t('integ.kind.other');
  }
}

export function OutcomeBadge({ e }: { e: Pick<IntegrationEvent, 'outcome' | 'resolvedAt'> }) {
  const { t } = useI18n();
  const settled = !!e.resolvedAt && (e.outcome === 'REJECTED' || e.outcome === 'FAILED' || e.outcome === 'SKIPPED');
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge tone={settled ? 'neutral' : OUTCOME_TONE[e.outcome] ?? 'neutral'} dot>{t(`integ.outcome.${e.outcome}`)}</Badge>
      {settled && <Badge tone="success">{t('integ.log.resolved')}</Badge>}
    </span>
  );
}

function canRetry(e: IntegrationEvent) {
  if (e.direction === 'INBOUND') return e.replayable;
  return e.kind === 'status.sync' && e.hasPayload && (e.outcome === 'FAILED' || e.outcome === 'PENDING');
}

export interface EventLogProps {
  /** Only this connection's events. */
  connectionId?: string;
  /** Staff filters (ignored by the API for brand users). */
  brandId?: string;
  provider?: string;
  /** Where order links point. */
  portal: 'brand' | 'ops';
  /** Show replay / send-again buttons. */
  canReplay: boolean;
  /** Small recent-activity list: no filters, no paging. */
  compact?: boolean;
  /** Start with the "needs attention" filter on. */
  initialOutcome?: string;
  pageSize?: number;
}

/**
 * The event log of store connections: what each store sent us and what we
 * sent back, why something was not imported, and a way to try it again.
 */
export function EventLog({ connectionId, brandId, provider, portal, canReplay, compact, initialOutcome = '', pageSize = 20 }: EventLogProps) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [direction, setDirection] = useState('');
  const [outcome, setOutcome] = useState(initialOutcome);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<IntegrationEvent | null>(null);
  const q = useDebounced(search.trim(), 350);
  useEffect(() => setPage(1), [direction, outcome, q, brandId, provider, connectionId]);
  useEffect(() => setOutcome(initialOutcome), [initialOutcome]);

  const query = {
    connectionId,
    brandId: brandId || undefined,
    provider: provider || undefined,
    direction: direction || undefined,
    outcome: outcome && outcome !== 'ATTENTION' ? outcome : undefined,
    attention: outcome === 'ATTENTION' ? true : undefined,
    q: q || undefined,
    page,
    pageSize: compact ? 6 : pageSize,
  };
  const list = useQuery({
    queryKey: ['integration-events', query],
    queryFn: () => api<Paginated<IntegrationEvent>>('/integrations/events', { query }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  const replay = useMutation({
    mutationFn: (e: IntegrationEvent) => api<ReplayResult>(`/integrations/events/${e.id}/replay`, { method: 'POST' }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['integration-events'] });
      qc.invalidateQueries({ queryKey: ['integrations'] });
      qc.invalidateQueries({ queryKey: ['integration'] });
      if (r.result.ok) toast.success(t('integ.log.replayOk'));
      else toast.error(reasonText(t, r.result.reason) || t('integ.log.replayFailed'));
      if (r.event) setOpen((cur) => (cur && cur.id === r.event!.id ? { ...cur, ...r.event! } : cur));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const showStore = !connectionId;
  const retryButton = (e: IntegrationEvent, size: 'xs' | 'sm' = 'xs') =>
    canReplay && canRetry(e) ? (
      <Button
        size={size}
        variant="outline"
        icon={<RotateCcw className="h-3.5 w-3.5" />}
        loading={replay.isPending && replay.variables?.id === e.id}
        onClick={(ev) => { ev.stopPropagation(); replay.mutate(e); }}
      >
        {e.direction === 'INBOUND' ? t('integ.log.replay') : t('integ.log.sendAgain')}
      </Button>
    ) : null;

  const what = (e: IntegrationEvent) => (
    <div className="flex min-w-0 items-start gap-2.5">
      <span className={cn('mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg', e.direction === 'INBOUND' ? 'bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300' : 'bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300')} title={t(`integ.direction.${e.direction}`)}>
        {e.direction === 'INBOUND' ? <ArrowDownToLine className="h-3.5 w-3.5" /> : <ArrowUpFromLine className="h-3.5 w-3.5" />}
      </span>
      <div className="min-w-0">
        <p className="font-medium text-ink-900 dark:text-white">{eventTitle(t, e)}</p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-ink-500">
          {(e.reference || e.externalId) && <span className="ltr font-mono">{e.reference || e.externalId}</span>}
          {e.origin !== 'WEBHOOK' && e.origin !== 'SYSTEM' && <span>{t(`integ.origin.${e.origin}`)}</span>}
          {showStore && e.provider && <span>{platformLabel(e.provider)}{portal === 'ops' && e.brandName ? ` · ${e.brandName}` : ''}</span>}
        </p>
      </div>
    </div>
  );

  const columns: Column<IntegrationEvent>[] = [
    { key: 'what', header: t('integ.log.col.what'), cell: what },
    { key: 'outcome', header: t('integ.log.col.outcome'), cell: (e) => <OutcomeBadge e={e} /> },
    { key: 'reason', header: t('integ.log.col.reason'), hideBelow: 'lg', cell: (e) => <p dir="auto" className="line-clamp-2 max-w-md text-sm text-ink-600 dark:text-ink-300">{reasonText(t, e.reason) || '—'}</p> },
    { key: 'when', header: t('integ.log.col.when'), cell: (e) => <span className="whitespace-nowrap text-sm text-ink-500" title={dateTime(e.createdAt)}>{ago(e.createdAt)}</span> },
    { key: 'act', header: '', align: 'end', cell: (e) => retryButton(e) },
  ];

  const mobileCard = (e: IntegrationEvent) => (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        {what(e)}
        <span className="shrink-0 whitespace-nowrap text-xs text-ink-400">{ago(e.createdAt)}</span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <OutcomeBadge e={e} />
        {retryButton(e)}
      </div>
      {e.reason && <p dir="auto" className="line-clamp-3 text-xs text-ink-600 dark:text-ink-300">{reasonText(t, e.reason)}</p>}
    </div>
  );

  const empty = (
    <EmptyState
      icon={<History className="h-7 w-7" />}
      title={direction || outcome || q ? t('integ.log.noMatch') : t('integ.log.empty')}
      description={direction || outcome || q ? undefined : t('integ.log.emptyHint')}
    />
  );

  return (
    <div className="space-y-3">
      {!compact && (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
          <Input aria-label={t('action.search')} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('integ.log.search')} leading={<Search className="h-4 w-4" />} />
          <Select aria-label={t('integ.log.col.outcome')} value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder={t('integ.log.anyOutcome')} options={[{ value: 'ATTENTION', label: t('integ.log.attention') }, ...OUTCOMES.map((o) => ({ value: o, label: t(`integ.outcome.${o}`) }))]} />
          <Select aria-label={t('integ.log.direction')} value={direction} onChange={(e) => setDirection(e.target.value)} placeholder={t('integ.log.anyDirection')} options={[{ value: 'INBOUND', label: t('integ.direction.INBOUND') }, { value: 'OUTBOUND', label: t('integ.direction.OUTBOUND') }]} />
        </div>
      )}
      <Card padded={false} className="overflow-hidden">
        <DataTable
          columns={compact ? columns.filter((c) => c.key !== 'reason') : columns}
          rows={list.data?.data}
          rowKey={(e) => e.id}
          loading={list.isLoading}
          error={list.isError ? list.error : undefined}
          onRetry={() => list.refetch()}
          onRowClick={setOpen}
          empty={empty}
          mobileCard={mobileCard}
          dense={compact}
        />
        {!compact && list.data && list.data.meta.totalPages > 1 && <Pagination page={list.data.meta.page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={setPage} />}
      </Card>
      <EventDrawer event={open} portal={portal} onClose={() => setOpen(null)} action={open ? retryButton(open, 'sm') : null} />
    </div>
  );
}

function EventDrawer({ event, portal, onClose, action }: { event: IntegrationEvent | null; portal: 'brand' | 'ops'; onClose: () => void; action: ReactNode }) {
  const { t } = useI18n();
  const full = useQuery({
    queryKey: ['integration-event', event?.id, event?.updatedAt],
    queryFn: () => api<IntegrationEvent>(`/integrations/events/${event!.id}`),
    enabled: !!event,
  });
  const e = event ? { ...event, ...(full.data ?? {}) } : null;
  let pretty: string | null = null;
  if (e?.payload !== undefined && e.payload !== null && e.payload !== '') {
    // The API returns the stored payload parsed; older rows may hold plain text.
    try {
      pretty = JSON.stringify(typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload, null, 2);
    } catch {
      pretty = String(e.payload);
    }
  }
  return (
    <Drawer open={!!event} onClose={onClose} width="max-w-2xl" title={e ? eventTitle(t, e) : ''} footer={<><Button variant="outline" onClick={onClose}>{t('action.close')}</Button>{action}</>}>
      {e && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {e.provider && <PlatformLogo provider={e.provider} size="sm" />}
            <OutcomeBadge e={e} />
            <Badge tone="neutral">{t(`integ.direction.${e.direction}`)}</Badge>
            <Badge tone="neutral">{t(`integ.origin.${e.origin}`)}</Badge>
          </div>
          {e.reason && (
            <p dir="auto" className={cn('rounded-xl px-3 py-2 text-sm', e.outcome === 'REJECTED' || e.outcome === 'FAILED' ? 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200' : 'bg-ink-50 text-ink-700 dark:bg-ink-800/60 dark:text-ink-200')}>{reasonText(t, e.reason)}</p>
          )}
          {e.reason && reasonText(t, e.reason) !== e.reason && <p className="-mt-3 text-xs text-ink-400">{t('integ.log.original')}: <span dir="ltr" className="font-mono">{e.reason}</span></p>}
          <DescriptionList
            items={[
              { label: t('integ.log.col.when'), value: dateTime(e.createdAt) },
              ...(e.shopDomain ? [{ label: t('integ.log.store'), value: <span className="ltr break-all font-mono text-xs">{e.shopDomain}</span> }] : []),
              ...(portal === 'ops' && e.brandName ? [{ label: t('common.brand'), value: e.brandName }] : []),
              { label: t('integ.log.storeOrder'), value: e.reference || e.externalId ? <span className="ltr font-mono">{e.reference || e.externalId}</span> : '—' },
              { label: t('integ.log.topic'), value: e.topic ? <span className="ltr font-mono text-xs">{e.topic}</span> : '—' },
              {
                label: t('integ.log.order'),
                value: e.orderId ? <Link className="ltr font-mono font-semibold text-turtle-700 hover:underline dark:text-turtle-400" to={`/${portal}/orders/${e.orderId}`}>{e.trackingNumber ?? t('action.view')}</Link> : '—',
              },
              ...(e.direction === 'OUTBOUND' ? [{ label: t('integ.log.attempts'), value: num(e.attempts) }] : []),
              ...(e.httpStatus ? [{ label: t('integ.log.httpStatus'), value: <span className="ltr font-mono">{e.httpStatus}</span> }] : []),
              ...(e.nextAttemptAt && e.outcome === 'PENDING' ? [{ label: t('integ.log.nextAttempt'), value: dateTime(e.nextAttemptAt) }] : []),
              ...(e.replayedAt ? [{ label: t('integ.log.replayedAt'), value: dateTime(e.replayedAt) }] : []),
              ...(e.resolvedAt ? [{ label: t('integ.log.resolvedAt'), value: dateTime(e.resolvedAt) }] : []),
            ]}
          />
          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500">{t('integ.log.payload')}</p>
            {full.isLoading ? <Skeleton className="h-24 w-full" /> : pretty ? (
              <pre dir="ltr" className="max-h-96 overflow-auto rounded-xl bg-ink-900 p-3 text-start font-mono text-xs leading-relaxed text-ink-100">{pretty}</pre>
            ) : (
              <p className="rounded-xl bg-ink-50 px-3 py-2 text-sm text-ink-500 dark:bg-ink-800/60">{e.kind === 'signature' ? t('integ.log.noPayloadSignature') : t('integ.log.noPayload')}</p>
            )}
            {pretty && <p className="mt-1.5 text-xs text-ink-400">{t('integ.log.payloadNote')}</p>}
          </div>
        </div>
      )}
    </Drawer>
  );
}
