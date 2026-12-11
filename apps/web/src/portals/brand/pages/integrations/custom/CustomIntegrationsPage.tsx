import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, ArrowRight, ArrowUpRight, CheckCircle2, ExternalLink, Globe, Plus, Webhook } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { ago, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Skeleton, StateBadge, Tabs } from '@/components/ui';
import { ConnectPanel } from './ConnectPanel';
import { FieldsPanel } from './FieldsPanel';
import { SettingsPanel } from './SettingsPanel';
import { cleanMapping, emptyMapping, type CustomConnection, type CustomMapping, type CustomPreset } from './types';
import './i18n';

const BASE = '/brand/integrations/custom';
const usePresets = () => useQuery({ queryKey: ['custom-presets'], queryFn: () => api<CustomPreset[]>('/integrations/custom/presets'), staleTime: 3_600_000 });

/**
 * Brand → "Connect any website": custom webhook connections with a field
 * mapping. `/brand/integrations/custom` lists them; `…/custom/:id` is the editor.
 */
export default function CustomIntegrationsPage() {
  const { id } = useParams<{ id?: string }>();
  const { t } = useI18n();
  const { can } = useAuth();
  if (!can('integrations.manage')) return <Card><EmptyState icon={<Globe className="h-7 w-7" />} title={t('brand.custom.noAccess')} /></Card>;
  return id ? <Editor key={id} id={id} /> : <List />;
}

// ------------------------------------------------------------------ list

function List() {
  const { t } = useI18n();
  const { me } = useAuth();
  const isOwner = me?.role === 'BRAND_OWNER';
  const [creating, setCreating] = useState(false);
  const q = useQuery({ queryKey: ['custom-integrations'], queryFn: () => api<Paginated<CustomConnection>>('/integrations/custom', { query: { pageSize: 50 } }) });
  const rows = q.data?.data ?? [];
  return (
    <div>
      <PageHeader
        title={t('brand.custom.title')}
        subtitle={t('brand.custom.subtitle')}
        actions={isOwner ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>{t('brand.custom.new')}</Button> : undefined}
      />
      <ol className="mb-6 grid gap-3 sm:grid-cols-3">
        {[1, 2, 3].map((n) => (
          <li key={n} className="flex items-center gap-3 rounded-2xl border border-ink-100 bg-white px-4 py-3 text-sm dark:border-ink-800 dark:bg-ink-900">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-turtle-600 font-display text-sm font-bold text-white">{num(n)}</span>
            <span className="min-w-0 text-ink-700 dark:text-ink-200">{t(`brand.custom.how.${n}`)}</span>
          </li>
        ))}
      </ol>

      {q.isLoading ? <Skeleton className="h-40 w-full" /> : q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card> : !rows.length ? (
        <Card>
          <EmptyState
            icon={<Globe className="h-7 w-7" />}
            title={t('brand.custom.none')}
            description={isOwner ? t('brand.custom.noneHint') : t('brand.custom.ownerOnly')}
            action={isOwner ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>{t('brand.custom.new')}</Button> : undefined}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2 [&>*]:min-w-0">
          {rows.map((c) => (
            <Link key={c.id} to={`${BASE}/${c.id}`} className="group block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500">
              <Card className="h-full transition group-hover:border-turtle-300 dark:group-hover:border-turtle-800">
                <div className="flex items-start gap-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-ink-900 text-white dark:bg-ink-100 dark:text-ink-900"><Globe className="h-5 w-5" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 break-words font-semibold text-ink-900 dark:text-white"><bdi>{c.name}</bdi></p>
                      <StateBadge value={c.status} />
                    </div>
                    <p className="mt-1">
                      {c.mappingConfigured
                        ? <Badge tone="success"><CheckCircle2 className="h-3 w-3" />{t('brand.custom.card.mapped')}</Badge>
                        : <Badge tone="warning">{t('brand.custom.card.unmapped')}</Badge>}
                    </p>
                  </div>
                </div>
                {c.lastError && (
                  <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span className="min-w-0 break-words" dir="auto">{c.lastError}</span>
                  </p>
                )}
                <dl className="mt-4 grid grid-cols-2 gap-3 text-xs">
                  <div><dt className="text-ink-400">{t('brand.custom.card.received')}</dt><dd className="font-medium text-ink-800 dark:text-ink-100">{num(c.receivedCount)}</dd></div>
                  <div><dt className="text-ink-400">{t('brand.custom.card.lastOrder')}</dt><dd className="font-medium text-ink-800 dark:text-ink-100">{c.lastSyncAt ? ago(c.lastSyncAt) : '—'}</dd></div>
                </dl>
                <p className="mt-4 border-t border-ink-100 pt-3 text-sm font-semibold text-turtle-700 dark:border-ink-800 dark:text-turtle-400">
                  {c.mappingConfigured ? t('brand.custom.card.open') : t('brand.custom.card.finish')}
                </p>
              </Card>
            </Link>
          ))}
        </div>
      )}

      <Card className="mt-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300"><Webhook className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink-900 dark:text-white">{t('brand.custom.outbound.title')}</p>
            <p className="mt-0.5 text-sm text-ink-500">{t('brand.custom.outbound.body')}</p>
          </div>
          <Link to="/brand/developers?tab=webhooks" className="shrink-0"><Button variant="outline" size="sm" iconEnd={<ArrowUpRight className="h-3.5 w-3.5" />}>{t('brand.custom.outbound.link')}</Button></Link>
        </div>
      </Card>

      <CreateModal open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function CreateModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const presets = usePresets();
  const [name, setName] = useState('');
  const [presetId, setPresetId] = useState('');
  const [touched, setTouched] = useState(false);
  const [clash, setClash] = useState(false);
  useEffect(() => {
    if (open) { setName(''); setPresetId(''); setTouched(false); setClash(false); }
  }, [open]);
  const nameOk = name.trim().length >= 2;
  const m = useMutation({
    mutationFn: () => api<CustomConnection>('/integrations/custom', { method: 'POST', body: { name: name.trim(), ...(presetId ? { presetId } : {}) } }),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['custom-integrations'] });
      qc.setQueryData(['custom-integration', c.id], c);
      onClose();
      navigate(`${BASE}/${c.id}${presetId ? `?example=${encodeURIComponent(presetId)}` : ''}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'INTEGRATION_EXISTS') setClash(true);
      else toast.error(errorMessage(e));
    },
  });
  const options: Array<{ id: string; title: string; note: string; kind: 'own' | CustomPreset['kind']; docsUrl: string | null }> = [
    { id: '', title: t('brand.custom.create.blank'), note: t('brand.custom.create.blankNote'), kind: 'own', docsUrl: null },
    ...(presets.data ?? []).map((p) => ({ id: p.id, title: p.label[locale], note: p.note[locale], kind: p.kind, docsUrl: p.docsUrl })),
  ];
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t('brand.custom.create.title')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={m.isPending} onClick={() => { setTouched(true); if (nameOk) m.mutate(); }}>{t('brand.custom.create.go')}</Button></>}
    >
      <div className="space-y-5">
        <Field label={t('brand.custom.create.name')} hint={t('brand.custom.create.nameHint')} required error={clash ? t('brand.custom.create.exists') : touched && !nameOk ? t('brand.custom.create.nameErr') : undefined}>
          {(id) => <Input id={id} value={name} maxLength={80} placeholder={t('brand.custom.create.namePh')} onChange={(e) => { setName(e.target.value); setClash(false); }} />}
        </Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink-800 dark:text-ink-100">{t('brand.custom.create.start')}</legend>
          <div className="space-y-2">
            {options.map((o) => (
              <label key={o.id} className={cn('flex cursor-pointer items-start gap-3 rounded-2xl border-2 p-3 transition', presetId === o.id ? 'border-turtle-500 bg-turtle-50/50 dark:bg-turtle-950/40' : 'border-ink-100 hover:border-ink-200 dark:border-ink-800')}>
                <input type="radio" name="custom-start" className="mt-1 h-4 w-4 shrink-0 accent-turtle-600" checked={presetId === o.id} onChange={() => setPresetId(o.id)} />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink-900 dark:text-white">{o.title}</span>
                    {o.kind === 'platform' && <Badge tone="info">{t('brand.custom.preset.platform')}</Badge>}
                    {o.kind === 'template' && <Badge tone="neutral">{t('brand.custom.preset.template')}</Badge>}
                  </span>
                  <span className="mt-0.5 block text-xs text-ink-500">{o.note}</span>
                  {o.docsUrl && (
                    <a href={o.docsUrl} target="_blank" rel="noreferrer noopener" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-turtle-700 hover:underline dark:text-turtle-400" onClick={(e) => e.stopPropagation()}>
                      {t('brand.custom.preset.docs')}<ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ editor

type Tab = 'fields' | 'connect' | 'settings';

function Editor({ id }: { id: string }) {
  const { t, dir } = useI18n();
  const { me } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const isOwner = me?.role === 'BRAND_OWNER';
  const q = useQuery({ queryKey: ['custom-integration', id], queryFn: () => api<CustomConnection>(`/integrations/custom/${id}`) });
  const presets = usePresets();
  const conn = q.data;
  const [mapping, setMapping] = useState<CustomMapping | null>(null);
  const [savedJson, setSavedJson] = useState('');
  const [sample, setSample] = useState<unknown>(null);
  const tabParam = params.get('tab');
  const tab: Tab = tabParam === 'connect' || tabParam === 'settings' ? tabParam : 'fields';
  const setTab = (v: Tab) => {
    const next = new URLSearchParams(params);
    if (v === 'fields') next.delete('tab');
    else next.set('tab', v);
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (!conn || mapping) return;
    const initial = conn.mapping ?? emptyMapping();
    setMapping(initial);
    setSavedJson(conn.mapping ? JSON.stringify(cleanMapping(initial)) : '');
  }, [conn, mapping]);
  const dirty = useMemo(() => !!mapping && JSON.stringify(cleanMapping(mapping)) !== (savedJson || JSON.stringify(cleanMapping(emptyMapping()))), [mapping, savedJson]);

  // Leaving with unsaved matching would lose it without a word.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const refresh = (c?: CustomConnection) => {
    if (c) qc.setQueryData(['custom-integration', id], { ...conn, ...c, inboundSecret: c.inboundSecret ?? conn?.inboundSecret });
    else qc.invalidateQueries({ queryKey: ['custom-integration', id] });
    qc.invalidateQueries({ queryKey: ['custom-integrations'] });
  };
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;

  if (q.isLoading) return <Skeleton className="h-64 w-full" />;
  if (q.isError || !conn) return <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>;
  return (
    <div>
      <PageHeader
        breadcrumb={<Link to={BASE} className="inline-flex items-center gap-1 hover:text-ink-800 dark:hover:text-ink-200"><Back className="h-3.5 w-3.5" />{t('brand.custom.back')}</Link>}
        title={<span className="flex flex-wrap items-center gap-3"><bdi className="min-w-0 truncate">{conn.name}</bdi><StateBadge value={conn.status} /></span>}
      />
      {conn.lastError && (
        <p className="mb-4 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0"><span className="font-semibold">{t('brand.custom.lastError')}: </span><span className="break-words" dir="auto">{conn.lastError}</span></span>
        </p>
      )}
      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-6"
        tabs={[
          { value: 'fields', label: t('brand.custom.tab.fields') },
          { value: 'connect', label: t('brand.custom.tab.connect') },
          { value: 'settings', label: t('brand.custom.tab.settings') },
        ]}
      />
      {/* Panels stay mounted so a pasted sample and unsaved matching survive switching tabs. */}
      <div className={cn(tab !== 'fields' && 'hidden')}>
        {mapping && (
          <FieldsPanel
            conn={conn}
            mapping={mapping}
            onMapping={setMapping}
            sample={sample}
            onSample={setSample}
            dirty={dirty}
            canEdit
            presets={presets.data ?? []}
            initialExample={params.get('example')}
            onSaved={(m) => { setMapping(m); setSavedJson(JSON.stringify(cleanMapping(m))); refresh(); }}
            onNext={() => setTab('connect')}
          />
        )}
      </div>
      <div className={cn(tab !== 'connect' && 'hidden')}><ConnectPanel conn={conn} sample={sample} dirty={dirty} /></div>
      <div className={cn(tab !== 'settings' && 'hidden')}><SettingsPanel conn={conn} isOwner={isOwner} onChanged={refresh} onDeleted={() => { qc.invalidateQueries({ queryKey: ['custom-integrations'] }); navigate(BASE); }} /></div>
    </div>
  );
}
