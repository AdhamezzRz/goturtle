import { lazy, Suspense, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, CheckCircle2, ExternalLink, Hand, MapPinOff, Phone, Siren } from 'lucide-react';
import { isIncidentActive, type OrderStatus } from '@goturtle/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ago, dateTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { Avatar, Button, Card, ErrorState, Field, Modal, Skeleton, StateBadge, StatusBadge, Textarea } from '@/components/ui';
import { CallButton, InfoRow, Mono, NoAccess, PhoneLink, SectionCard } from '../../components/opsa/ui';
import { IncidentTypeChip, INCIDENT_STATUS_TONE } from './IncidentsPage';
import type { IncidentDetail } from './types';
import './i18n';

const IncidentMap = lazy(() => import('./IncidentMap'));

export default function IncidentDetailPage() {
  const { id = '' } = useParams();
  const { t, dir, locale } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const allowed = can('couriers.track');
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState('');
  const q = useQuery({
    queryKey: ['incidents', 'detail', id],
    queryFn: () => api<IncidentDetail>(`/incidents/${id}`),
    enabled: allowed,
    // Follow a live SOS closely (new positions every ~15 s); closed incidents don't poll.
    refetchInterval: (query) => {
      const d = query.state.data;
      if (!d || !isIncidentActive(d.status)) return false;
      return d.type === 'SOS' ? 10_000 : 30_000;
    },
  });
  const live = q.data ? isIncidentActive(q.data.status) : false;

  const done = (data: IncidentDetail) => {
    qc.setQueryData(['incidents', 'detail', id], data);
    void qc.invalidateQueries({ queryKey: ['incidents'] });
  };
  const ack = useMutation({
    mutationFn: () => api<IncidentDetail>(`/incidents/${id}/acknowledge`, { method: 'POST' }),
    onSuccess: (d) => {
      done(d);
      toast.success(t('ops.incidents.d.acked'));
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      void q.refetch();
    },
  });
  const resolve = useMutation({
    mutationFn: () => api<IncidentDetail>(`/incidents/${id}/resolve`, { method: 'POST', body: { note: note.trim() } }),
    onSuccess: (d) => {
      done(d);
      setResolving(false);
      setNote('');
      toast.success(t('ops.incidents.d.resolvedToast'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!allowed) return <NoAccess />;
  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.error || !q.data) return <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>;
  const inc = q.data;
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const last = inc.positions[inc.positions.length - 1];
  const lat = last?.lat ?? inc.lastLat ?? inc.lat;
  const lng = last?.lng ?? inc.lastLng ?? inc.lng;
  const sos = inc.type === 'SOS';

  return (
    <div className="space-y-4">
      <Link to="/ops/incidents" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-medium text-ink-500 hover:text-ink-800 dark:hover:text-ink-200">
        <Back className="h-4 w-4" /> {t('ops.incidents.d.back')}
      </Link>

      <div className={cn('rounded-2xl border p-4 sm:p-5', sos && live ? 'border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/50' : 'border-ink-100 bg-white dark:border-ink-800 dark:bg-ink-900')}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <IncidentTypeChip row={inc} className="text-sm" />
              <Mono className="text-sm text-ink-500">{inc.code}</Mono>
              <StateBadge value={inc.status} map={INCIDENT_STATUS_TONE} label={t(`ops.incidents.status.${inc.status}`)} />
            </div>
            <h1 className="mt-2 font-display text-xl font-bold text-ink-900 dark:text-white sm:text-2xl">
              {inc.hero.name} <Mono className="text-base font-semibold text-ink-500">{inc.hero.code}</Mono>
            </h1>
            <p className="mt-0.5 text-sm text-ink-500">{t('ops.incidents.d.reported')} {dateTime(inc.createdAt)} · {ago(inc.createdAt)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a href={`tel:${inc.hero.phone}`} className="inline-flex h-11 items-center gap-2 rounded-xl bg-turtle-600 px-4 text-sm font-bold text-white hover:bg-turtle-700">
              <Phone className="h-4 w-4" /> {t('ops.incidents.d.callHero')}
            </a>
            {inc.status === 'OPEN' && (
              <Button size="lg" variant={sos ? 'danger' : 'primary'} icon={<Hand className="h-5 w-5" />} loading={ack.isPending} onClick={() => ack.mutate()}>
                {t('ops.incidents.d.acknowledge')}
              </Button>
            )}
            {live && (
              <Button size="lg" variant="outline" icon={<CheckCircle2 className="h-5 w-5" />} onClick={() => setResolving(true)}>
                {t('ops.incidents.d.resolve')}
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          <SectionCard
            title={<span className="inline-flex items-center gap-2">{t('ops.incidents.d.map')}{sos && live && <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white"><Siren className="h-3 w-3 animate-pulse" />{t('ops.incidents.live')}</span>}</span>}
            subtitle={inc.positions.length ? t('ops.incidents.d.mapHint', { n: inc.positions.length, ago: ago(last?.recordedAt ?? inc.createdAt) }) : undefined}
            actions={lat != null && lng != null ? (
              <a href={`https://www.google.com/maps?q=${lat},${lng}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ink-200 px-3 text-sm font-medium text-ink-700 hover:bg-ink-50 dark:border-ink-700 dark:text-ink-200 dark:hover:bg-ink-800">
                <ExternalLink className="h-4 w-4" /> {t('ops.incidents.d.openMaps')}
              </a>
            ) : undefined}
            padded={lat == null}
          >
            {lat != null && lng != null ? (
              <Suspense fallback={<Skeleton className="h-[360px] rounded-none" />}>
                <IncidentMap inc={inc} />
              </Suspense>
            ) : (
              <p className="flex items-center gap-2 text-sm text-ink-500"><MapPinOff className="h-4 w-4" />{t('ops.incidents.d.noMap')}</p>
            )}
            {last && (
              <p className="flex flex-wrap gap-x-3 border-t border-ink-100 px-4 py-2 text-xs text-ink-500 dark:border-ink-800">
                <span className="ltr">{last.lat.toFixed(5)}, {last.lng.toFixed(5)}</span>
                {last.accuracyM != null && <span>{t('ops.incidents.d.accuracy', { m: Math.round(last.accuracyM) })}</span>}
                {last.battery != null && <span>{t('ops.incidents.d.battery', { n: last.battery })}</span>}
              </p>
            )}
          </SectionCard>

          {(inc.note || inc.photoUrl) && (
            <SectionCard title={t('ops.incidents.d.note')}>
              {inc.note && <p className="whitespace-pre-wrap text-sm text-ink-800 dark:text-ink-100">{inc.note}</p>}
              {inc.photoUrl && (
                <a href={inc.photoUrl} target="_blank" rel="noreferrer" className={cn('block', inc.note && 'mt-3')}>
                  <img src={inc.photoUrl} alt={t('ops.incidents.d.photo')} className="max-h-72 rounded-xl object-contain ring-1 ring-ink-100 dark:ring-ink-800" />
                </a>
              )}
            </SectionCard>
          )}

          <SectionCard title={t('ops.incidents.d.timeline')}>
            <ol className="space-y-3 text-sm">
              <TimelineItem tone="red" title={t('ops.incidents.d.reported')} at={inc.createdAt} />
              {inc.acknowledgedAt && <TimelineItem tone="amber" title={t('ops.incidents.d.acknowledged', { name: inc.acknowledgedBy?.name ?? '—' })} at={inc.acknowledgedAt} />}
              {inc.cancelledAt && <TimelineItem tone="ink" title={t('ops.incidents.d.cancelled')} at={inc.cancelledAt} />}
              {inc.resolvedAt && <TimelineItem tone="turtle" title={t('ops.incidents.d.resolved', { name: inc.resolvedBy?.name ?? '—' })} at={inc.resolvedAt} body={inc.resolutionNote} />}
            </ol>
          </SectionCard>
        </div>

        <div className="space-y-4">
          <SectionCard title={t('ops.incidents.d.hero')} actions={<CallButton value={inc.hero.phone} name={inc.hero.name} />}>
            <div className="mb-3 flex items-center gap-3">
              <Avatar name={inc.hero.name} src={inc.hero.avatarUrl} size={44} />
              <div className="min-w-0">
                <Link to={`/ops/heroes/${inc.hero.id}`} className="block truncate font-semibold text-ink-900 hover:underline dark:text-white">{inc.hero.name}</Link>
                <PhoneLink value={inc.hero.phone} className="text-sm" />
              </div>
            </div>
            {inc.hero.vehicleType && <InfoRow label={t('ops.incidents.d.vehicle')}>{t(`ops.opsa.vehicle.${inc.hero.vehicleType}`)}{inc.hero.vehiclePlate && <> · <Mono>{inc.hero.vehiclePlate}</Mono></>}</InfoRow>}
            {inc.hub && <InfoRow label={t('ops.incidents.d.hub')}>{locale === 'ar' ? inc.hub.nameAr ?? inc.hub.name : inc.hub.name}{inc.hub.phone && <> · <PhoneLink value={inc.hub.phone} /></>}</InfoRow>}
            {inc.hero.emergencyContact?.phone && (
              <InfoRow label={t('ops.incidents.d.emergency')}>
                {inc.hero.emergencyContact.name}{inc.hero.emergencyContact.relation ? ` (${inc.hero.emergencyContact.relation})` : ''} · <PhoneLink value={inc.hero.emergencyContact.phone} />
              </InfoRow>
            )}
          </SectionCard>

          {inc.order && (
            <SectionCard title={t('ops.incidents.d.order')}>
              <Link to={`/ops/orders/${inc.order.id}`} className="font-mono text-sm font-semibold text-turtle-700 hover:underline dark:text-turtle-400">{inc.order.trackingNumber}</Link>
              <p className="mt-1 text-sm text-ink-700 dark:text-ink-200">{inc.order.recipientName}</p>
              <p className="text-xs text-ink-500">{inc.order.addressLine}</p>
              <div className="mt-2"><StatusBadge status={inc.order.status as OrderStatus} /></div>
            </SectionCard>
          )}

          {inc.ticket && (
            <SectionCard title={t('ops.incidents.d.ticket')}>
              <Link to={`/ops/tickets/${inc.ticket.id}`} className="inline-flex items-center gap-2 text-sm font-semibold text-turtle-700 hover:underline dark:text-turtle-400">
                <Mono>{inc.ticket.code}</Mono>
              </Link>
              <span className="ms-2"><StateBadge value={inc.ticket.status} /></span>
            </SectionCard>
          )}
        </div>
      </div>

      <Modal
        open={resolving}
        onClose={() => setResolving(false)}
        title={t('ops.incidents.d.resolveTitle', { code: inc.code })}
        description={t('ops.incidents.d.resolveHint')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setResolving(false)}>{t('action.cancel')}</Button>
            <Button icon={<CheckCircle2 className="h-4 w-4" />} loading={resolve.isPending} disabled={note.trim().length < 2} onClick={() => resolve.mutate()}>
              {t('ops.incidents.d.resolve').replace('…', '')}
            </Button>
          </>
        }
      >
        <Field label={t('ops.incidents.d.resolveNote')} required>
          {(fid) => <Textarea id={fid} rows={4} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />}
        </Field>
      </Modal>
    </div>
  );
}

function TimelineItem({ tone, title, at, body }: { tone: 'red' | 'amber' | 'turtle' | 'ink'; title: string; at: string; body?: string | null }) {
  const dot = { red: 'bg-red-500', amber: 'bg-amber-500', turtle: 'bg-turtle-600', ink: 'bg-ink-400' }[tone];
  return (
    <li className="flex gap-3">
      <span className={cn('mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full', dot)} />
      <div className="min-w-0">
        <p className="font-medium text-ink-900 dark:text-ink-100">{title}</p>
        <p className="text-xs text-ink-500">{dateTime(at)}</p>
        {body && <p className="mt-1 whitespace-pre-wrap rounded-lg bg-ink-50 px-3 py-2 text-ink-700 dark:bg-ink-800 dark:text-ink-200">{body}</p>}
      </div>
    </li>
  );
}
