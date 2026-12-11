import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, ArrowDownToLine, ArrowUpFromLine, CheckCircle2, ChevronLeft, ChevronRight, Clock, DownloadCloud, Filter, History, KeyRound, Pause, Play, RefreshCw, Send, Settings2, Trash2, Truck, Webhook,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useQueryState } from '@/lib/hooks';
import { ago, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, ConfirmDialog, ErrorState, Field, Input, Modal, PageLoader, Select, StateBadge, Switch, Tabs } from '@/components/ui';
import { SectionTitle, useLocations } from '@/portals/brand/components/common';
import { PLATFORMS, PlatformLogo, cleanDomain, isStoreProvider, platformLabel, reasonText, type CredKey } from './catalog';
import { EventLog } from './EventLog';
import { CopyRow, Note, WebhookSetup } from './WebhookSetup';
import { SYNC_EVENTS, type Connection, type ImportRules, type ImportSummary, type IntegrationsMeta, type ProviderMeta, type SyncBack, type SyncEvent } from './types';
import './i18n';

type Tab = 'overview' | 'activity' | 'settings' | 'access';
const TABS: Tab[] = ['overview', 'activity', 'settings', 'access'];
const SERVICE_LEVELS = ['STANDARD', 'SAME_DAY', 'EXPRESS', 'SCHEDULED'];
const CUSTOM = '__custom';

export function useIntegrationsMeta() {
  return useQuery({ queryKey: ['integrations-meta'], queryFn: () => api<IntegrationsMeta>('/integrations/meta'), staleTime: 10 * 60_000 });
}

/** Brand → Integrations → one connection: health, activity log, webhooks, import, rules and access. */
export default function ConnectionDetailPage() {
  const { id = '' } = useParams();
  const { t, dir } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [f, setF] = useQueryState({ tab: 'overview', show: '' });
  const tab = (TABS.includes(f.tab as Tab) ? f.tab : 'overview') as Tab;
  const q = useQuery({ queryKey: ['integration', id], queryFn: () => api<Connection>(`/integrations/${id}`), refetchInterval: 30_000 });
  const meta = useIntegrationsMeta();
  const [confirm, setConfirm] = useState<'rotate' | 'delete' | null>(null);
  const [testRes, setTestRes] = useState<{ ok: boolean; message: string } | null>(null);
  const [newSecret, setNewSecret] = useState<{ secret: string; webhooksUpdated?: boolean } | null>(null);

  const inv = () => {
    qc.invalidateQueries({ queryKey: ['integrations'] });
    qc.invalidateQueries({ queryKey: ['integration', id] });
    qc.invalidateQueries({ queryKey: ['integration-events'] });
  };
  const onErr = (e: unknown) => toast.error(errorMessage(e));
  const pause = useMutation({ mutationFn: (c: Connection) => api(`/integrations/${c.id}`, { method: 'PATCH', body: { status: c.status === 'PAUSED' ? 'ACTIVE' : 'PAUSED' } }), onSuccess: inv, onError: onErr });
  const test = useMutation({ mutationFn: () => api<{ ok: boolean; message: string }>(`/integrations/${id}/test`, { method: 'POST' }), onSuccess: (r) => { setTestRes(r); inv(); }, onError: onErr });
  const rotate = useMutation({
    mutationFn: () => api<{ inboundSecret: string; webhooksUpdated?: boolean }>(`/integrations/${id}/rotate-secret`, { method: 'POST' }),
    onSuccess: (r) => { setConfirm(null); setNewSecret({ secret: r.inboundSecret, webhooksUpdated: r.webhooksUpdated }); inv(); },
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: () => api<{ webhooksRemoved?: boolean }>(`/integrations/${id}`, { method: 'DELETE' }),
    onSuccess: (r) => {
      setConfirm(null);
      qc.invalidateQueries({ queryKey: ['integrations'] });
      if (r?.webhooksRemoved === false) toast.warning(t('integ.detail.removedKeepHooks'));
      else toast.success(t('integ.detail.removed'));
      navigate('/brand/integrations');
    },
    onError: onErr,
  });

  const BackIcon = dir === 'rtl' ? ChevronRight : ChevronLeft;
  const back = <Link to="/brand/integrations" className="inline-flex items-center gap-1 hover:text-turtle-700"><BackIcon className="h-4 w-4" />{t('integ.hub.title')}</Link>;

  if (q.isLoading) return <PageLoader />;
  if (q.isError || !q.data) return <div className="space-y-4"><div className="text-sm text-ink-500">{back}</div><Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card></div>;
  const c = q.data;
  const pm = meta.data?.providers.find((x) => x.provider === c.provider) ?? null;
  const h = c.health;

  return (
    <div className="space-y-5">
      <div className="text-sm text-ink-500">{back}</div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <PlatformLogo provider={c.provider} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-white">{platformLabel(c.provider)}</h1>
              <StateBadge value={c.status} />
            </div>
            <p className="ltr truncate text-start font-mono text-sm text-ink-500">{c.shopDomain}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" icon={<CheckCircle2 className="h-3.5 w-3.5" />} loading={test.isPending} onClick={() => test.mutate()}>{t('integ.action.test')}</Button>
          <Button size="sm" variant="outline" icon={c.status === 'PAUSED' ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />} loading={pause.isPending} onClick={() => pause.mutate(c)}>{c.status === 'PAUSED' ? t('integ.action.resume') : t('integ.action.pause')}</Button>
        </div>
      </div>

      {c.status === 'PAUSED' && <Note tone="warn">{t('integ.detail.pausedNote')}</Note>}
      {c.lastError && (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200 sm:flex-row sm:items-start">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{t('integ.detail.lastProblem')}</p>
              <p dir="auto" className="break-words">{reasonText(t, c.lastError)}</p>
            </div>
          </div>
          {!!h?.attention && <Button size="sm" variant="outline" className="shrink-0 self-start" onClick={() => setF({ tab: 'activity', show: 'ATTENTION' })}>{t('integ.detail.seeProblems')}</Button>}
        </div>
      )}

      <Tabs
        value={tab}
        onChange={(v) => setF({ tab: v, show: '' })}
        tabs={[
          { value: 'overview', label: t('integ.tab.overview') },
          { value: 'activity', label: t('integ.tab.activity'), ...(h?.attention ? { count: h.attention } : {}) },
          { value: 'settings', label: t('integ.tab.settings') },
          { value: 'access', label: t('integ.tab.access') },
        ]}
      />

      {tab === 'overview' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 [&>*]:min-w-0">
            <Tile icon={<AlertTriangle className="h-4 w-4" />} tone={h?.attention ? 'red' : 'ink'} label={t('integ.kpi.attention')} value={num(h?.attention ?? 0)} hint={h?.attention ? t('integ.kpi.attentionHint') : t('integ.kpi.attentionNone')} onClick={h?.attention ? () => setF({ tab: 'activity', show: 'ATTENTION' }) : undefined} />
            <Tile icon={<ArrowDownToLine className="h-4 w-4" />} tone="sky" label={t('integ.kpi.ordersIn')} value={num(h?.inbound.CREATED ?? 0)} hint={t('integ.kpi.last7')} />
            <Tile icon={<ArrowUpFromLine className="h-4 w-4" />} tone="violet" label={t('integ.kpi.updatesOut')} value={num(h?.outbound.SYNCED ?? 0)} hint={h?.retrying ? t('integ.kpi.retrying', { n: num(h.retrying) }) : t('integ.kpi.last7')} />
            <Tile icon={<Clock className="h-4 w-4" />} tone="ink" label={t('integ.kpi.lastActivity')} value={c.lastEventAt ?? c.lastSyncAt ? ago(c.lastEventAt ?? c.lastSyncAt) : t('integ.never')} hint={c.lastSyncAt ? t('integ.kpi.lastOrder', { when: ago(c.lastSyncAt) }) : t('integ.kpi.noOrderYet')} small />
          </div>

          <div className="grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
            <Card>
              <SectionTitle icon={<Webhook />} title={t('integ.wh.title')} subtitle={t('integ.wh.subtitle')} />
              <WebhookSetup conn={c} canManage />
            </Card>
            <ImportCard conn={c} onDone={inv} />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-semibold text-ink-900 dark:text-white"><History className="h-4 w-4 text-ink-400" />{t('integ.detail.recent')}</h2>
              <Button size="sm" variant="link" onClick={() => setF({ tab: 'activity', show: '' })}>{t('integ.detail.seeAll')}</Button>
            </div>
            <EventLog connectionId={c.id} portal="brand" canReplay compact />
          </div>
        </div>
      )}

      {tab === 'activity' && (
        <div className="space-y-3">
          <p className="text-sm text-ink-500">{t('integ.log.intro')}</p>
          <EventLog connectionId={c.id} portal="brand" canReplay initialOutcome={f.show === 'ATTENTION' ? 'ATTENTION' : ''} />
        </div>
      )}

      {tab === 'settings' && (
        <div className="grid gap-5 xl:grid-cols-2 [&>*]:min-w-0">
          <DefaultsCard conn={c} onSaved={inv} />
          <RulesCard conn={c} pm={pm} onSaved={inv} />
          <div className="xl:col-span-2"><SyncCard conn={c} pm={pm} onSaved={inv} /></div>
        </div>
      )}

      {tab === 'access' && (
        <div className="grid gap-5 xl:grid-cols-2 [&>*]:min-w-0">
          <AccessCard conn={c} onSaved={inv} />
          <Card>
            <SectionTitle icon={<Webhook />} title={t('integ.access.addressTitle')} subtitle={t('integ.access.addressHint')} />
            <div className="space-y-3">
              <CopyRow label={t('integ.wh.url')} value={c.webhookUrl} />
              {c.inboundSecret ? <CopyRow label={t('integ.wh.secret')} value={c.inboundSecret} secret /> : <Note tone="info">{t('integ.wh.secretOwnerOnly')}</Note>}
              <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
                <Button size="sm" variant="outline" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => setConfirm('rotate')}>{t('integ.action.rotate')}</Button>
              </div>
            </div>
          </Card>
          <Card className="xl:col-span-2">
            <SectionTitle icon={<Trash2 />} title={t('integ.detail.dangerTitle')} subtitle={t('integ.detail.dangerHint')} />
            <Button variant="danger" size="sm" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setConfirm('delete')}>{t('integ.action.disconnect')}</Button>
          </Card>
        </div>
      )}

      <Modal open={!!testRes} onClose={() => setTestRes(null)} title={t('integ.detail.testResult')} footer={<Button onClick={() => setTestRes(null)}>{t('action.close')}</Button>}>
        {testRes && <Note tone={testRes.ok ? 'ok' : 'bad'}><span dir="auto">{testRes.message}</span></Note>}
      </Modal>
      <Modal open={!!newSecret} onClose={() => setNewSecret(null)} title={t('integ.detail.newSecretTitle')} footer={<Button onClick={() => setNewSecret(null)}>{t('action.close')}</Button>}>
        {newSecret && (
          <div className="space-y-3">
            <CopyRow label={t('integ.wh.secret')} value={newSecret.secret} secret />
            <Note tone={newSecret.webhooksUpdated === false ? 'bad' : newSecret.webhooksUpdated ? 'ok' : 'warn'}>
              {newSecret.webhooksUpdated === false ? t('integ.detail.secretHooksFailed') : newSecret.webhooksUpdated ? t('integ.detail.secretHooksUpdated') : t('integ.detail.secretUpdateStore')}
            </Note>
          </div>
        )}
      </Modal>
      <ConfirmDialog open={confirm === 'rotate'} onClose={() => setConfirm(null)} onConfirm={() => rotate.mutate()} loading={rotate.isPending} danger title={t('integ.detail.rotateTitle')} description={t('integ.detail.rotateBody')} confirmLabel={t('integ.action.rotate')} />
      <ConfirmDialog open={confirm === 'delete'} onClose={() => setConfirm(null)} onConfirm={() => remove.mutate()} loading={remove.isPending} danger title={t('integ.detail.deleteTitle', { shop: c.shopDomain })} description={c.webhooks.registered ? t('integ.detail.deleteBodyHooks') : t('integ.detail.deleteBody')} confirmLabel={t('integ.action.disconnect')} />
    </div>
  );
}

function Tile({ icon, label, value, hint, tone, onClick, small }: { icon: ReactNode; label: string; value: ReactNode; hint?: ReactNode; tone: 'red' | 'ink' | 'sky' | 'violet'; onClick?: () => void; small?: boolean }) {
  const tones = {
    red: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300',
    ink: 'bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200',
    sky: 'bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
    violet: 'bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  };
  const body = (
    <Card className={cn('h-full', onClick && 'transition hover:border-turtle-300 hover:shadow-md')}>
      <div className="flex items-center gap-2">
        <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-lg', tones[tone])}>{icon}</span>
        <p className="min-w-0 text-xs font-medium text-ink-500">{label}</p>
      </div>
      <p className={cn('mt-2 font-display font-bold tracking-tight text-ink-900 dark:text-white', small ? 'text-lg' : 'text-2xl')}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-ink-500">{hint}</p>}
    </Card>
  );
  return onClick ? <button type="button" onClick={onClick} className="block rounded-2xl text-start focus:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500">{body}</button> : body;
}

// ------------------------------------------------------------------ import

function ImportCard({ conn, onDone }: { conn: Connection; onDone: () => void }) {
  const { t } = useI18n();
  const [days, setDays] = useState('3');
  const [res, setRes] = useState<ImportSummary | null>(null);
  const run = useMutation({
    mutationFn: () => api<ImportSummary>(`/integrations/${conn.id}/import`, { method: 'POST', body: { days: Number(days) } }),
    onSuccess: (r) => { setRes(r); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const reconcile = useMutation({
    mutationFn: (v: boolean) => api(`/integrations/${conn.id}`, { method: 'PATCH', body: { settings: { reconcile: v } } }),
    onSuccess: onDone,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const label = platformLabel(conn.provider);
  return (
    <Card>
      <SectionTitle icon={<DownloadCloud />} title={t('integ.import.title')} subtitle={t('integ.import.subtitle', { p: label })} />
      {!conn.capabilities.importOrders ? (
        <Note tone="info">{t('integ.import.unsupported', { p: label })}</Note>
      ) : !conn.capabilities.apiCredentials ? (
        <Note tone="warn">{t('integ.wh.needCreds', { p: label })}</Note>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('integ.import.range')} className="min-w-[9rem] flex-1">
              {(id) => <Select id={id} value={days} onChange={(e) => setDays(e.target.value)} options={['1', '3', '7', '14', '30'].map((d) => ({ value: d, label: t('integ.import.days', { n: num(Number(d)) }) }))} />}
            </Field>
            <Button icon={<DownloadCloud className="h-4 w-4" />} loading={run.isPending} onClick={() => run.mutate()}>{t('integ.import.now')}</Button>
          </div>
          <p className="text-xs text-ink-500">{t('integ.import.safe')}</p>
          {res && (
            <div className="rounded-xl bg-ink-50 p-3 dark:bg-ink-800/60">
              <div className="grid grid-cols-3 gap-2 text-center sm:grid-cols-5">
                {([['fetched', res.fetched], ['created', res.created], ['duplicates', res.duplicates], ['skipped', res.skipped], ['rejected', res.rejected + res.failed]] as const).map(([k, v]) => (
                  <div key={k}>
                    <p className={cn('font-display text-xl font-bold', k === 'created' && v > 0 ? 'text-turtle-700 dark:text-turtle-400' : k === 'rejected' && v > 0 ? 'text-red-600' : 'text-ink-900 dark:text-white')}>{num(v)}</p>
                    <p className="text-[11px] text-ink-500">{t(`integ.import.res.${k}`)}</p>
                  </div>
                ))}
              </div>
              {res.truncated && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{t('integ.import.truncated')}</p>}
              {res.rejected + res.failed > 0 && <p className="mt-2 text-xs text-ink-500">{t('integ.import.seeLog')}</p>}
            </div>
          )}
          <div className="border-t border-ink-100 pt-3 dark:border-ink-800">
            <Switch checked={conn.settings.reconcile} disabled={reconcile.isPending} onChange={(v) => reconcile.mutate(v)} label={<span><span className="block text-sm font-medium text-ink-800 dark:text-ink-100">{t('integ.import.reconcile')}</span><span className="block text-xs text-ink-500">{t('integ.import.reconcileHint')}{conn.lastReconcileAt ? ` · ${t('integ.import.lastCheck', { when: ago(conn.lastReconcileAt) })}` : ''}</span></span>} />
          </div>
        </div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ settings cards

function useSave(conn: Connection, onSaved: () => void) {
  const { t } = useI18n();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<Connection>(`/integrations/${conn.id}`, { method: 'PATCH', body }),
    onSuccess: () => { onSaved(); toast.success(t('integ.saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

function DefaultsCard({ conn, onSaved }: { conn: Connection; onSaved: () => void }) {
  const { t } = useI18n();
  const locations = useLocations();
  const s = conn.settings;
  const init = () => ({ autoCreate: s.autoCreate, defaultServiceLevel: s.defaultServiceLevel, weight: String(s.defaultWeightGrams / 1000), pickupLocationId: s.pickupLocationId ?? '', codGateways: s.codGateways.join(', ') });
  const [v, setV] = useState(init);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setV(init()), [conn.id]);
  const save = useSave(conn, onSaved);
  const hasCod = isStoreProvider(conn.provider) && PLATFORMS[conn.provider].hasCodGateways;
  return (
    <Card>
      <SectionTitle icon={<Settings2 />} title={t('integ.defaults.title')} subtitle={t('integ.defaults.subtitle')} />
      <div className="space-y-4">
        <Switch checked={v.autoCreate} onChange={(x) => setV({ ...v, autoCreate: x })} label={t('integ.field.autoCreate')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('integ.field.service')}>{(id) => <Select id={id} value={v.defaultServiceLevel} onChange={(e) => setV({ ...v, defaultServiceLevel: e.target.value })} options={SERVICE_LEVELS.map((x) => ({ value: x, label: t(`brand.service.${x}`) }))} />}</Field>
          <Field label={t('integ.field.weight')} hint={t('integ.field.weightHint')}>{(id) => <Input id={id} type="number" min={0.1} step={0.1} dir="ltr" value={v.weight} onChange={(e) => setV({ ...v, weight: e.target.value })} trailing={<span className="text-xs">{t('integ.kg')}</span>} />}</Field>
          <Field label={t('integ.field.pickup')} className={hasCod ? undefined : 'sm:col-span-2'}>{(id) => <Select id={id} value={v.pickupLocationId} onChange={(e) => setV({ ...v, pickupLocationId: e.target.value })} placeholder={t('integ.field.pickupDefault')} options={(locations.data ?? []).filter((l) => l.isActive).map((l) => ({ value: l.id, label: l.name }))} />}</Field>
          {hasCod && <Field label={t('integ.field.codGateways')} hint={t('integ.field.codGatewaysHint')}>{(id) => <Input id={id} dir="ltr" value={v.codGateways} onChange={(e) => setV({ ...v, codGateways: e.target.value })} />}</Field>}
        </div>
        <div className="flex justify-end">
          <Button
            loading={save.isPending}
            onClick={() => save.mutate({ settings: { autoCreate: v.autoCreate, defaultServiceLevel: v.defaultServiceLevel, defaultWeightGrams: Math.max(1, Math.round(Number(v.weight) * 1000) || 1000), pickupLocationId: v.pickupLocationId || null, ...(hasCod ? { codGateways: v.codGateways.split(',').map((x) => x.trim()).filter(Boolean) } : {}) } })}
          >
            {t('action.save')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function RulesCard({ conn, pm, onSaved }: { conn: Connection; pm: ProviderMeta | null; onSaved: () => void }) {
  const { t } = useI18n();
  const [v, setV] = useState<ImportRules>(conn.settings.importRules);
  const [custom, setCustom] = useState('');
  useEffect(() => { setV(conn.settings.importRules); setCustom(''); }, [conn.id, conn.settings.importRules]);
  const save = useSave(conn, onSaved);
  const known = pm?.importStatuses ?? [];
  const all = Array.from(new Set([...known, ...v.statuses]));
  const toggle = (s: string) => setV({ ...v, statuses: v.statuses.includes(s) ? v.statuses.filter((x) => x !== s) : [...v.statuses, s] });
  const addCustom = () => {
    const items = custom.split(',').map((x) => x.trim().toLowerCase()).filter((x) => x && !v.statuses.includes(x));
    if (items.length) setV({ ...v, statuses: [...v.statuses, ...items] });
    setCustom('');
  };
  return (
    <Card>
      <SectionTitle icon={<Filter />} title={t('integ.rules.title')} subtitle={t('integ.rules.subtitle')} />
      <div className="space-y-4">
        <Field label={t('integ.rules.payment')}>
          {(id) => <Select id={id} value={v.payment} onChange={(e) => setV({ ...v, payment: e.target.value as ImportRules['payment'] })} options={(['ANY', 'COD_ONLY', 'PREPAID_ONLY'] as const).map((x) => ({ value: x, label: t(`integ.rules.payment.${x}`) }))} />}
        </Field>
        {pm?.reportsPaid && <Switch checked={v.skipUnpaid} onChange={(x) => setV({ ...v, skipUnpaid: x })} label={<span><span className="block text-sm font-medium text-ink-800 dark:text-ink-100">{t('integ.rules.skipUnpaid')}</span><span className="block text-xs text-ink-500">{t('integ.rules.skipUnpaidHint')}</span></span>} />}
        <div>
          <p className="text-sm font-medium text-ink-800 dark:text-ink-100">{t('integ.rules.statuses')}</p>
          <p className="mb-2 text-xs text-ink-500">{v.statuses.length ? t('integ.rules.statusesSome') : t('integ.rules.statusesAny')}</p>
          <div className="flex flex-wrap gap-1.5">
            {all.map((s) => {
              const on = v.statuses.includes(s);
              return (
                <button key={s} type="button" role="checkbox" aria-checked={on} onClick={() => toggle(s)} className={cn('ltr rounded-full border px-2.5 py-1 font-mono text-xs transition', on ? 'border-turtle-500 bg-turtle-50 text-turtle-800 dark:bg-turtle-950 dark:text-turtle-200' : 'border-ink-200 text-ink-600 hover:border-ink-300 dark:border-ink-700 dark:text-ink-300')}>
                  {s}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex gap-2">
            <Input aria-label={t('integ.rules.addStatus')} dir="auto" value={custom} onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } }} placeholder={t('integ.rules.addStatus')} />
            <Button variant="outline" onClick={addCustom} disabled={!custom.trim()}>{t('action.add')}</Button>
          </div>
        </div>
        <div className="flex justify-end"><Button loading={save.isPending} onClick={() => save.mutate({ settings: { importRules: v } })}>{t('action.save')}</Button></div>
      </div>
    </Card>
  );
}

function SyncCard({ conn, pm, onSaved }: { conn: Connection; pm: ProviderMeta | null; onSaved: () => void }) {
  const { t } = useI18n();
  const [v, setV] = useState<SyncBack>(conn.settings.syncBack);
  const [customFor, setCustomFor] = useState<Partial<Record<SyncEvent, boolean>>>({});
  useEffect(() => { setV(conn.settings.syncBack); setCustomFor({}); }, [conn.id, conn.settings.syncBack]);
  const save = useSave(conn, onSaved);
  const label = platformLabel(conn.provider);
  const actionLabel = (a: string) => {
    const key = `integ.act.${a}`;
    const tr = t(key);
    return tr === key ? a : `${tr} (${a})`;
  };
  if (!conn.capabilities.syncBack || !pm) {
    return (
      <Card>
        <SectionTitle icon={<Send />} title={t('integ.sync.title', { p: label })} />
        <Note tone="info">{t('integ.sync.unsupported', { p: label })}</Note>
      </Card>
    );
  }
  const isCustom = (ev: SyncEvent) => pm.allowCustomSyncAction && (customFor[ev] || (!!v.map[ev] && !pm.syncActions.includes(v.map[ev])));
  const options = [
    { value: '', label: t('integ.sync.nothing') },
    ...pm.syncActions.map((a) => ({ value: a, label: actionLabel(a) })),
    ...(pm.allowCustomSyncAction ? [{ value: CUSTOM, label: t('integ.sync.custom') }] : []),
  ];
  const pick = (ev: SyncEvent, value: string) => {
    setCustomFor({ ...customFor, [ev]: value === CUSTOM });
    setV({ ...v, map: { ...v.map, [ev]: value === CUSTOM ? '' : value } });
  };
  const noteKey = `integ.sync.note.${conn.provider}`;
  const note = t(noteKey);
  return (
    <Card>
      <SectionTitle icon={<Truck />} title={t('integ.sync.title', { p: label })} subtitle={t('integ.sync.subtitle', { p: label })} />
      <div className="space-y-4">
        {!conn.capabilities.apiCredentials && <Note tone="warn">{t('integ.wh.needCreds', { p: label })}</Note>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Switch checked={v.enabled} onChange={(x) => setV({ ...v, enabled: x })} label={<span className="text-sm font-medium text-ink-800 dark:text-ink-100">{t('integ.sync.enabled', { p: label })}</span>} />
          <Switch checked={v.notifyCustomer} disabled={!v.enabled} onChange={(x) => setV({ ...v, notifyCustomer: x })} label={<span><span className="block text-sm font-medium text-ink-800 dark:text-ink-100">{t('integ.sync.notify')}</span><span className="block text-xs text-ink-500">{t('integ.sync.notifyHint')}</span></span>} />
        </div>
        <div className={cn('overflow-hidden rounded-xl border border-ink-100 dark:border-ink-800', !v.enabled && 'opacity-60')}>
          <div className="hidden grid-cols-2 gap-3 bg-ink-50 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-ink-500 dark:bg-ink-800/60 sm:grid">
            <span>{t('integ.sync.when')}</span>
            <span>{t('integ.sync.then', { p: label })}</span>
          </div>
          {SYNC_EVENTS.map((ev: SyncEvent) => (
            <div key={ev} className="grid items-center gap-1.5 border-t border-ink-100 px-3 py-2.5 first:border-t-0 dark:border-ink-800 sm:grid-cols-2 sm:gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink-900 dark:text-white">{t(`integ.syncEvent.${ev}`)}</p>
                <p className="text-xs text-ink-500">{t(`integ.syncEventHint.${ev}`)}</p>
              </div>
              <div className="space-y-1.5">
                <Select aria-label={t(`integ.syncEvent.${ev}`)} disabled={!v.enabled} value={isCustom(ev) ? CUSTOM : v.map[ev] ?? ''} onChange={(e) => pick(ev, e.target.value)} options={options} />
                {isCustom(ev) && <Input aria-label={t('integ.sync.customLabel')} dir="ltr" className="font-mono" disabled={!v.enabled} value={v.map[ev] ?? ''} onChange={(e) => setV({ ...v, map: { ...v.map, [ev]: e.target.value.trim().toLowerCase() } })} placeholder={t('integ.sync.customPh')} />}
              </div>
            </div>
          ))}
        </div>
        {note !== noteKey && <p className="text-xs text-ink-500">{note}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={() => { setCustomFor({}); setV({ ...v, enabled: true, map: { ...pm.syncDefaults } }); }}>{t('integ.sync.recommended')}</Button>
          <Button loading={save.isPending} onClick={() => save.mutate({ settings: { syncBack: v } })}>{t('action.save')}</Button>
        </div>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ access

function AccessCard({ conn, onSaved }: { conn: Connection; onSaved: () => void }) {
  const { t } = useI18n();
  const p = isStoreProvider(conn.provider) ? PLATFORMS[conn.provider] : null;
  const fields = p ? Array.from(new Map(p.modes.flatMap((m) => m.fields).map((x) => [x.key, x])).values()) : [];
  const [domain, setDomain] = useState(conn.shopDomain);
  const [creds, setCreds] = useState<Partial<Record<CredKey, string>>>({});
  const [touched, setTouched] = useState(false);
  useEffect(() => { setDomain(conn.shopDomain); setCreds({}); setTouched(false); }, [conn.id, conn.shopDomain]);
  const save = useMutation({
    mutationFn: () => {
      const credentials = Object.fromEntries(Object.entries(creds).filter(([, x]) => x && x.trim()).map(([k, x]) => [k, x!.trim()]));
      const body: Record<string, unknown> = {};
      if (cleanDomain(domain) !== conn.shopDomain) body.shopDomain = cleanDomain(domain);
      if (Object.keys(credentials).length) body.credentials = credentials;
      return api<Connection>(`/integrations/${conn.id}`, { method: 'PATCH', body });
    },
    onSuccess: () => { setCreds({}); onSaved(); toast.success(t('integ.saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!p) return null;
  const domainOk = p.domain.test(cleanDomain(domain));
  const dirty = cleanDomain(domain) !== conn.shopDomain || Object.values(creds).some((x) => x && x.trim());
  return (
    <Card>
      <SectionTitle icon={<KeyRound />} title={t('integ.access.title', { p: p.label })} subtitle={t('integ.access.subtitle')} />
      <div className="space-y-4">
        <Field label={t('integ.field.store')} required error={touched && !domainOk ? t(`integ.field.storeError.${p.provider === 'SHOPIFY' ? 'SHOPIFY' : 'OTHER'}`) : undefined}>
          {(id) => <Input id={id} dir="ltr" className="font-mono" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder={p.placeholder} />}
        </Field>
        {fields.map((x) => (
          <Field key={x.key} label={<span className="flex flex-wrap items-center gap-2">{t(`integ.cred.${p.provider}.${x.key}`)}{conn.credentialsSet[x.key] ? <Badge tone="success">{t('integ.access.saved')}</Badge> : <Badge tone="neutral">{t('integ.access.notSet')}</Badge>}</span>} hint={t(`integ.credHint.${p.provider}.${x.key}`)}>
            {(id) => <Input id={id} dir="ltr" type="password" autoComplete="off" className="font-mono" value={creds[x.key] ?? ''} onChange={(e) => setCreds({ ...creds, [x.key]: e.target.value })} placeholder={conn.credentialsSet[x.key] ? '••••••••' : x.placeholder} />}
          </Field>
        ))}
        <p className="text-xs text-ink-500">{t('integ.access.keep')}</p>
        <div className="flex justify-end"><Button disabled={!dirty} loading={save.isPending} onClick={() => { setTouched(true); if (domainOk) save.mutate(); }}>{t('action.save')}</Button></div>
      </div>
    </Card>
  );
}
