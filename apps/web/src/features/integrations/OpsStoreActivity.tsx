import { X } from 'lucide-react';
import { useQueryState } from '@/lib/hooks';
import { ago, num } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Badge, Button, Select } from '@/components/ui';
import { FilterBar, FilterField, useBrandOptions } from '@/portals/ops/components/opsb';
import { PLATFORMS, PLATFORM_ORDER } from './catalog';
import { EventLog } from './EventLog';
import type { ConnectionHealth } from './types';
import './i18n';

/** Ops → Integrations → "Store activity": the event log of every brand's store connections. */
export function OpsStoreActivity({ canReplay }: { canReplay: boolean }) {
  const { t } = useI18n();
  const brands = useBrandOptions();
  const [f, setF] = useQueryState({ tab: 'events', brandId: '', provider: '', connectionId: '', show: '' });
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-500">{t('integ.ops.eventsIntro')}</p>
      <FilterBar activeCount={[f.brandId, f.provider, f.connectionId].filter(Boolean).length} onClear={() => setF({ brandId: '', provider: '', connectionId: '', show: '' })}>
        <FilterField label={t('common.brand')}>
          <Select value={f.brandId} onChange={(e) => setF({ brandId: e.target.value, connectionId: '' })} placeholder={t('integ.ops.anyBrand')} options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} aria-label={t('common.brand')} />
        </FilterField>
        <FilterField label={t('integ.log.store')}>
          <Select value={f.provider} onChange={(e) => setF({ provider: e.target.value })} placeholder={t('integ.ops.anyPlatform')} options={PLATFORM_ORDER.map((p) => ({ value: p, label: PLATFORMS[p].label }))} aria-label={t('integ.log.store')} />
        </FilterField>
      </FilterBar>
      {f.connectionId && (
        <div><Button size="xs" variant="outline" icon={<X className="h-3.5 w-3.5" />} onClick={() => setF({ connectionId: '', show: '' })}>{t('integ.ops.oneStore')}</Button></div>
      )}
      <EventLog portal="ops" canReplay={canReplay} brandId={f.brandId} provider={f.provider} connectionId={f.connectionId || undefined} initialOutcome={f.show === 'ATTENTION' ? 'ATTENTION' : ''} pageSize={25} />
    </div>
  );
}

/** Compact health summary of one connection for the Ops connections table. */
export function ConnectionHealthCell({ health, lastEventAt, webhooks }: { health?: ConnectionHealth | null; lastEventAt?: string | null; webhooks?: { supported: boolean; registered: boolean } }) {
  const { t } = useI18n();
  if (!health) return <span className="text-xs text-ink-400">—</span>;
  return (
    <div className="space-y-0.5">
      <div className="flex flex-wrap items-center gap-1">
        {health.attention > 0 ? <Badge tone="danger">{t('integ.hub.attention', { n: num(health.attention) })}</Badge> : <Badge tone="success">{t('integ.kpi.attentionNone')}</Badge>}
        {health.retrying > 0 && <Badge tone="progress">{t('integ.kpi.retrying', { n: num(health.retrying) })}</Badge>}
      </div>
      <p className="text-xs text-ink-500">
        {t('integ.ops.healthLine', { in: num(health.inbound.CREATED ?? 0), out: num(health.outbound.SYNCED ?? 0) })}
        {lastEventAt ? ` · ${ago(lastEventAt)}` : ''}
      </p>
      {webhooks?.supported && <p className="text-xs text-ink-500">{t('integ.ops.webhooks')}: {webhooks.registered ? t('integ.ops.webhooksAuto') : t('integ.ops.webhooksManual')}</p>}
    </div>
  );
}
