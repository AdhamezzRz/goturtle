import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Globe, KeyRound, MonitorSmartphone, Pencil, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ago, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Tabs, Textarea } from '@/components/ui';
import { CopyButton, SectionTitle, Segmented } from '../../../components/common';
import { CodeBlock } from '../../../components/devtools';
import '../i18n';

interface PublishableKey {
  id: string;
  name: string;
  publicKey: string;
  allowedOrigins: string[];
  rateLimitPerMinute: number;
  lastUsedAt: string | null;
  lastOrigin: string | null;
  active: boolean;
}

type Kind = 'tracking' | 'fee';
type Lang = 'auto' | 'ar' | 'en';
type Look = 'light' | 'dark';

const SCRIPT_PATH = '/widgets/v1/goturtle.js';
const DEFAULT_ACCENT = '#00804c';

declare global {
  interface Window {
    GoTurtle?: { version: string; render: (el: HTMLElement, kind: Kind) => boolean };
  }
}

export default function WidgetsPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const manage = can('integrations.manage');
  const keys = useQuery({
    queryKey: ['publishable-keys'],
    queryFn: () => api<{ data: PublishableKey[]; limits: { maxActiveKeys: number } }>('/publishable-keys', { query: { includeRevoked: true } }),
    enabled: manage,
  });
  const active = useMemo(() => (keys.data?.data ?? []).filter((k) => k.active), [keys.data]);

  return (
    <div>
      <PageHeader
        title={t('brand.int.wd.title')}
        subtitle={t('brand.int.wd.subtitle')}
        breadcrumb={
          <Link to="/brand/integrations" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-turtle-700 dark:hover:text-turtle-300">
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
            {t('brand.int.back')}
          </Link>
        }
      />
      <div className="space-y-6">
        {manage ? (
          <KeysCard keys={keys.data?.data} limit={keys.data?.limits.maxActiveKeys} loading={keys.isLoading} error={keys.error} onRetry={() => keys.refetch()} />
        ) : (
          <Card><p className="text-sm text-ink-500">{t('brand.int.ownerOnly')}</p></Card>
        )}
        <PreviewCard keys={active} />
      </div>
    </div>
  );
}

// =================================================================== keys

function KeysCard({ keys, limit, loading, error, onRetry }: { keys?: PublishableKey[]; limit?: number; loading: boolean; error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<PublishableKey | 'new' | null>(null);
  const [revoking, setRevoking] = useState<PublishableKey | null>(null);
  const revoke = useMutation({
    mutationFn: (k: PublishableKey) => api(`/publishable-keys/${k.id}/revoke`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('brand.int.wd.revokedOk'));
      setRevoking(null);
      qc.invalidateQueries({ queryKey: ['publishable-keys'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const activeCount = (keys ?? []).filter((k) => k.active).length;
  const full = limit != null && activeCount >= limit;
  const hasKeys = !!keys && keys.length > 0;
  const add = (
    <Button size="sm" icon={<Plus className="h-4 w-4" />} disabled={full} onClick={() => setEditing('new')}>
      {t('brand.int.wd.newKey')}
    </Button>
  );
  return (
    <Card>
      {/* On a phone the button goes under the text: beside it, the explanation is squeezed into a few words per line. */}
      <SectionTitle icon={<KeyRound />} title={t('brand.int.wd.keys')} subtitle={t('brand.int.wd.keysHint')} actions={<span className="hidden sm:inline-flex">{add}</span>} />
      {hasKeys && <div className="mb-4 sm:hidden">{add}</div>}
      {loading ? (
        <Skeleton className="h-20 w-full" />
      ) : error ? (
        <ErrorState error={error} onRetry={onRetry} />
      ) : !keys || keys.length === 0 ? (
        <EmptyState icon={<Globe className="h-7 w-7" />} title={t('brand.int.wd.noKeys')} description={t('brand.int.wd.noKeysHint')} action={add} />
      ) : (
        <>
          <ul className="divide-y divide-ink-100 dark:divide-ink-800">
            {keys.map((k) => (
              <li key={k.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-ink-900 dark:text-white">{k.name}</p>
                    {k.active ? <Badge tone="success" dot>{t('brand.int.wd.active')}</Badge> : <Badge dot>{t('brand.int.wd.revoked')}</Badge>}
                  </div>
                  <div className="flex items-center gap-1" dir="ltr">
                    <code className="min-w-0 break-all font-mono text-xs text-ink-600 dark:text-ink-300">{k.publicKey}</code>
                    {k.active && <CopyButton value={k.publicKey} size="xs" />}
                  </div>
                  <div className="flex flex-wrap gap-1" dir="ltr">
                    {k.allowedOrigins.map((o) => <Badge key={o} className="font-mono">{o}</Badge>)}
                  </div>
                  <p className="text-xs text-ink-500">
                    {t('brand.int.wd.lastUsed')}: {k.lastUsedAt ? ago(k.lastUsedAt) : t('brand.int.wd.never')}
                    {k.lastOrigin ? <> · <span className="ltr">{k.lastOrigin}</span></> : null}
                    {' · '}
                    {t('brand.int.wd.rate')}: <span className="ltr">{num(k.rateLimitPerMinute)}</span>
                  </p>
                </div>
                {k.active && (
                  <div className="flex shrink-0 gap-2">
                    <Button size="xs" variant="outline" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(k)}>{t('brand.int.wd.edit')}</Button>
                    <Button size="xs" variant="ghost" className="text-red-600" onClick={() => setRevoking(k)}>{t('brand.int.wd.revoke')}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {limit != null && <p className="mt-4 text-xs text-ink-500">{t('brand.int.wd.limit', { n: num(limit) })}</p>}
        </>
      )}
      <KeyModal target={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={!!revoking}
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && revoke.mutate(revoking)}
        loading={revoke.isPending}
        danger
        title={t('brand.int.wd.revokeTitle', { name: revoking?.name ?? '' })}
        description={t('brand.int.wd.revokeBody')}
        confirmLabel={t('brand.int.wd.revoke')}
      />
    </Card>
  );
}

function KeyModal({ target, onClose }: { target: PublishableKey | 'new' | null; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const existing = target && target !== 'new' ? target : null;
  const [name, setName] = useState('');
  const [origins, setOrigins] = useState('');
  const [rate, setRate] = useState('60');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!target) return;
    setName(existing?.name ?? '');
    setOrigins(existing ? existing.allowedOrigins.join('\n') : '');
    setRate(String(existing?.rateLimitPerMinute ?? 60));
    setTouched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  const list = origins.split(/[\s,]+/).map((o) => o.trim()).filter(Boolean);
  const rateNumber = Number(rate);
  const nameOk = name.trim().length >= 2;
  const originsOk = list.length >= 1 && list.length <= 10;
  const rateOk = Number.isInteger(rateNumber) && rateNumber >= 10 && rateNumber <= 600;
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), allowedOrigins: list, rateLimitPerMinute: rateNumber };
      return existing ? api(`/publishable-keys/${existing.id}`, { method: 'PATCH', body }) : api('/publishable-keys', { method: 'POST', body });
    },
    onSuccess: () => {
      toast.success(t(existing ? 'brand.int.wd.updated' : 'brand.int.wd.created'));
      qc.invalidateQueries({ queryKey: ['publishable-keys'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={!!target}
      onClose={onClose}
      title={t(existing ? 'brand.int.wd.editTitle' : 'brand.int.wd.newKey')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTouched(true);
              if (nameOk && originsOk && rateOk) save.mutate();
            }}
          >
            {t(existing ? 'brand.int.wd.save' : 'brand.int.wd.create')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('brand.int.wd.name')} required error={touched && !nameOk ? t('brand.dev.errName') : undefined}>
          {(id) => <Input id={id} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={t('brand.int.wd.namePlaceholder')} />}
        </Field>
        <Field label={t('brand.int.wd.origins')} required hint={t('brand.int.wd.originsHint')} error={touched && !originsOk ? t('brand.int.wd.originsHint') : undefined}>
          {(id) => <Textarea id={id} dir="ltr" rows={3} className="font-mono" value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="https://www.mystore.com" />}
        </Field>
        <Field label={t('brand.int.wd.rate')} hint={t('brand.int.wd.rateHint')} error={touched && !rateOk ? '10 – 600' : undefined}>
          {(id) => <Input id={id} dir="ltr" type="number" inputMode="numeric" min={10} max={600} value={rate} onChange={(e) => setRate(e.target.value)} />}
        </Field>
      </div>
    </Modal>
  );
}

// =================================================================== preview + snippet

/** Loads the widget script once (same origin, so the portal's content policy allows it). */
function useWidgetScript(): 'loading' | 'ready' | 'failed' {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>(window.GoTurtle ? 'ready' : 'loading');
  useEffect(() => {
    if (window.GoTurtle) {
      setState('ready');
      return;
    }
    let tag = document.querySelector<HTMLScriptElement>('script[data-goturtle-preview]');
    if (!tag) {
      tag = document.createElement('script');
      tag.src = SCRIPT_PATH;
      tag.async = true;
      tag.setAttribute('data-goturtle-preview', '1');
      document.head.appendChild(tag);
    }
    const ok = () => setState(window.GoTurtle ? 'ready' : 'failed');
    const bad = () => setState('failed');
    tag.addEventListener('load', ok);
    tag.addEventListener('error', bad);
    return () => {
      tag?.removeEventListener('load', ok);
      tag?.removeEventListener('error', bad);
    };
  }, []);
  return state;
}

function PreviewCard({ keys }: { keys: PublishableKey[] }) {
  const { t, locale } = useI18n();
  const [kind, setKind] = useState<Kind>('tracking');
  const [lang, setLang] = useState<Lang>('auto');
  const [look, setLook] = useState<Look>('light');
  const [accent, setAccent] = useState(DEFAULT_ACCENT);
  const [keyId, setKeyId] = useState('');
  const script = useWidgetScript();
  const stage = useRef<HTMLDivElement>(null);
  const key = keys.find((k) => k.id === keyId) ?? keys[0];
  const latest = useQuery({
    queryKey: ['orders', 'latest-for-widget'],
    queryFn: () => api<Paginated<{ trackingNumber: string }>>('/orders', { query: { pageSize: 1 } }),
    staleTime: 60_000,
  });
  const sample = latest.data?.data[0]?.trackingNumber;
  const customAccent = accent.toLowerCase() !== DEFAULT_ACCENT;
  const needsKey = kind === 'fee' && !key;

  const attributes = useMemo(() => {
    const list: Array<[string, string]> = [];
    if (kind === 'fee' && key) list.push(['data-key', key.publicKey]);
    if (lang !== 'auto') list.push(['data-lang', lang]);
    if (look === 'dark') list.push(['data-theme', 'dark']);
    if (customAccent) list.push(['data-accent', accent]);
    return list;
  }, [kind, key, lang, look, accent, customAccent]);

  useEffect(() => {
    const box = stage.current;
    if (!box || script !== 'ready' || !window.GoTurtle) return;
    box.replaceChildren();
    if (needsKey) return;
    const host = document.createElement('div');
    for (const [name, value] of attributes) host.setAttribute(name, value);
    // "Same as the page" follows this portal's language in the preview.
    if (lang === 'auto') host.setAttribute('data-lang', locale);
    if (kind === 'tracking' && sample) host.setAttribute('data-tracking-number', sample);
    box.appendChild(host);
    window.GoTurtle.render(host, kind);
  }, [script, kind, attributes, lang, locale, sample, needsKey]);

  const code = `<script async src="${window.location.origin}${SCRIPT_PATH}"\n  data-widget="${kind}"${attributes.map(([n, v]) => `\n  ${n}="${v}"`).join('')}></script>`;

  return (
    <Card>
      <SectionTitle icon={<MonitorSmartphone />} title={t('brand.int.wd.preview')} subtitle={t('brand.int.wd.previewHint')} />
      <Tabs
        value={kind}
        onChange={setKind}
        className="mb-5"
        tabs={[
          { value: 'tracking', label: t('brand.int.wd.tracking') },
          { value: 'fee', label: t('brand.int.wd.fee') },
        ]}
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 [&>*]:min-w-0">
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('brand.int.wd.language')}>
              {(id) => (
                <Select
                  id={id}
                  value={lang}
                  onChange={(e) => setLang(e.target.value as Lang)}
                  options={[
                    { value: 'auto', label: t('brand.int.wd.langAuto') },
                    { value: 'ar', label: t('brand.int.wd.langAr') },
                    { value: 'en', label: t('brand.int.wd.langEn') },
                  ]}
                />
              )}
            </Field>
            <div className="space-y-1.5">
              <p className="text-sm font-medium text-ink-700 dark:text-ink-200">{t('brand.int.wd.theme')}</p>
              <Segmented
                label={t('brand.int.wd.theme')}
                value={look}
                onChange={setLook}
                className="w-full"
                options={[
                  { value: 'light', label: t('brand.int.wd.light') },
                  { value: 'dark', label: t('brand.int.wd.dark') },
                ]}
              />
            </div>
            <Field label={t('brand.int.wd.accent')}>
              {(id) => (
                <div className="flex items-center gap-2" dir="ltr">
                  <input id={id} type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="h-10 w-14 cursor-pointer rounded-lg border border-ink-200 bg-white p-1 dark:border-ink-700 dark:bg-ink-900" />
                  <code className="font-mono text-sm text-ink-600 dark:text-ink-300">{accent}</code>
                </div>
              )}
            </Field>
            {kind === 'fee' && keys.length > 0 && (
              <Field label={t('brand.int.wd.useKey')}>
                {(id) => <Select id={id} value={key?.id ?? ''} onChange={(e) => setKeyId(e.target.value)} options={keys.map((k) => ({ value: k.id, label: k.name }))} />}
              </Field>
            )}
          </div>
          {!needsKey && (
            <div>
              <p className="mb-1.5 text-sm font-medium text-ink-700 dark:text-ink-200">{t('brand.int.wd.code')}</p>
              <CodeBlock lang="html" code={code} />
              <p className="mt-2 text-xs text-ink-500">{t('brand.int.wd.codeHint')}</p>
              {kind === 'fee' && <p className="mt-1 text-xs text-ink-500">{t('brand.int.wd.originNote')} {t('brand.int.wd.feeNote')}</p>}
            </div>
          )}
        </div>
        <div className={look === 'dark' ? 'rounded-2xl bg-ink-950 p-4 ring-1 ring-ink-800' : 'rounded-2xl bg-ink-50 p-4 ring-1 ring-ink-200 dark:bg-ink-100'}>
          {script === 'failed' ? (
            <p className="text-sm text-red-700">{t('brand.int.wd.loadFailed')}</p>
          ) : needsKey ? (
            <p className="text-sm text-ink-600">{t('brand.int.wd.needKey')}</p>
          ) : script === 'loading' ? (
            <Skeleton className="h-40 w-full" />
          ) : null}
          <div ref={stage} />
          {kind === 'tracking' && sample && script === 'ready' && <p className={look === 'dark' ? 'mt-3 text-xs text-ink-400' : 'mt-3 text-xs text-ink-500'}>{t('brand.int.wd.sample')}</p>}
        </div>
      </div>
    </Card>
  );
}
