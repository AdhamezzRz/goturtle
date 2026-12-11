import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowUpCircle, CheckCircle2, ChevronLeft, Download, KeyRound, Plug, Store } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { usePollInterval } from '@/lib/hooks';
import { ago } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { CopyButton, SectionTitle } from '../../../components/common';
import { SecretBox } from '../../../components/devtools';
import '../i18n';

interface PluginInfo {
  slug: string;
  name: string;
  version: string;
  requires: { wordpress: string | null; php: string | null; woocommerce: string | null };
  testedUpTo: { wordpress: string | null; woocommerce: string | null };
  downloadUrl: string;
  sha256: string;
  sizeBytes: number;
}

interface PluginConnection {
  id: string;
  platform: string;
  siteUrl: string;
  status: string;
  pluginVersion: string | null;
  platformVersion: string | null;
  cmsVersion: string | null;
  phpVersion: string | null;
  lastSeenAt: string | null;
  updateAvailable: boolean;
  webhook: { id: string; url: string; isActive: boolean; failureCount: number; deliveredCount: number } | null;
  webhookError: string | null;
}

const PLUGIN_SCOPES = ['orders.create', 'orders.read', 'orders.cancel'];

export default function WordPressPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const manage = can('integrations.manage');
  const info = useQuery({ queryKey: ['plugin', 'woocommerce'], queryFn: () => api<PluginInfo>('/plugins/woocommerce'), staleTime: 5 * 60_000, retry: false });
  const address = window.location.origin;

  return (
    <div>
      <PageHeader
        title={t('brand.int.wp.title')}
        subtitle={t('brand.int.wp.subtitle')}
        breadcrumb={
          <Link to="/brand/integrations" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-turtle-700 dark:hover:text-turtle-300">
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
            {t('brand.int.back')}
          </Link>
        }
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3 [&>*]:min-w-0">
        <div className="space-y-6 xl:col-span-2">
          <Card>
            <SectionTitle icon={<Plug />} title={t('brand.int.wp.steps')} />
            <ol className="space-y-5">
              <Step n={1} title={t('brand.int.wp.step1')} hint={t('brand.int.wp.step1Hint')}>
                <DownloadBox info={info.data} loading={info.isLoading} failed={info.isError} />
              </Step>
              <Step n={2} title={t('brand.int.wp.step2')} hint={t('brand.int.wp.step2Hint')} />
              <Step n={3} title={t('brand.int.wp.step3')} hint={t('brand.int.wp.step3Hint')}>
                {manage ? <CreatePluginKey /> : <p className="text-sm text-ink-500">{t('brand.int.ownerOnly')}</p>}
              </Step>
              <Step n={4} title={t('brand.int.wp.step4')} hint={t('brand.int.wp.step4Hint')}>
                <div className="flex items-center gap-2 rounded-xl border border-ink-200 bg-ink-50 p-2 ps-3 dark:border-ink-700 dark:bg-ink-950" dir="ltr">
                  <code className="min-w-0 flex-1 break-all font-mono text-sm text-ink-900 dark:text-ink-50">{address}</code>
                  <CopyButton value={address} />
                </div>
              </Step>
              <Step n={5} title={t('brand.int.wp.step5')} hint={t('brand.int.wp.step5Hint')} />
            </ol>
            <p className="mt-5 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              {t('brand.int.wp.oneOnly')}
            </p>
          </Card>
          {manage && <Connections latest={info.data?.version} />}
        </div>
        <div className="space-y-6">
          <Card>
            <SectionTitle icon={<Store />} title={t('brand.int.wp.does')} />
            <ul className="space-y-2.5 text-sm text-ink-700 dark:text-ink-200">
              {[1, 2, 3, 4, 5].map((i) => (
                <li key={i} className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-turtle-600" />
                  <span>{t(`brand.int.wp.does${i}`)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-turtle-600 text-sm font-bold text-white" aria-hidden>
        {n}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="font-semibold text-ink-900 dark:text-white">{title}</p>
        {hint && <p className="text-sm text-ink-600 dark:text-ink-300">{hint}</p>}
        {children}
      </div>
    </li>
  );
}

function DownloadBox({ info, loading, failed }: { info?: PluginInfo; loading: boolean; failed: boolean }) {
  const { t } = useI18n();
  if (loading) return <Skeleton className="h-11 w-56" />;
  if (failed || !info) return <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950/50 dark:text-red-200">{t('brand.int.wp.unavailable')}</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        {/* A plain link: the file is public and the browser saves it under its own name. */}
        <a href="/api/v1/plugins/woocommerce/download" download>
          <Button icon={<Download className="h-4 w-4" />}>{t('brand.int.wp.download')}</Button>
        </a>
        <Badge tone="info">
          <span className="ltr">{t('brand.int.wp.version', { v: info.version })}</span>
        </Badge>
      </div>
      <p className="text-xs text-ink-500">
        {t('brand.int.wp.requires', { wp: info.requires.wordpress ?? '—', wc: info.requires.woocommerce ?? '—', php: info.requires.php ?? '—' })}
      </p>
      <details className="text-xs text-ink-500">
        <summary className="cursor-pointer select-none">{t('brand.int.wp.checksum')}</summary>
        <code className="ltr mt-1 block break-all font-mono">{info.sha256}</code>
      </details>
    </div>
  );
}

function CreatePluginKey() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [key, setKey] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api<{ key: string }>('/api-keys', { method: 'POST', body: { name: t('brand.int.wp.keyName'), scopes: PLUGIN_SCOPES } }),
    onSuccess: (r) => {
      setKey(r.key);
      qc.invalidateQueries({ queryKey: ['api-keys'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (key) {
    return (
      <div className="space-y-2">
        <SecretBox value={key} />
        <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {t('brand.int.wp.keyReady')}
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Button variant="outline" icon={<KeyRound className="h-4 w-4" />} loading={m.isPending} onClick={() => m.mutate()}>
        {t('brand.int.wp.createKey')}
      </Button>
      <p className="text-xs text-ink-500">{t('brand.int.wp.keyAgain')}</p>
    </div>
  );
}

function Connections({ latest }: { latest?: string }) {
  const { t } = useI18n();
  const poll = usePollInterval(10_000);
  const q = useQuery({
    queryKey: ['plugin-connections'],
    queryFn: () => api<{ latestVersion: string | null; data: PluginConnection[] }>('/plugins/connections'),
    refetchInterval: poll,
  });
  const rows = q.data?.data ?? [];
  const newest = q.data?.latestVersion ?? latest ?? '';
  return (
    <Card>
      <SectionTitle icon={<Store />} title={t('brand.int.wp.status')} subtitle={t('brand.int.wp.statusHint')} />
      {q.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<Plug className="h-7 w-7" />} title={t('brand.int.wp.none')} description={t('brand.int.wp.noneHint')} />
      ) : (
        <ul className="divide-y divide-ink-100 dark:divide-ink-800">
          {rows.map((c) => (
            <li key={c.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="ltr min-w-0 break-all font-medium text-ink-900 dark:text-white">{c.siteUrl}</p>
                {c.status === 'CONNECTED' ? <Badge tone="success" dot>{t('brand.int.wp.connected')}</Badge> : <Badge dot>{t('brand.int.wp.disconnected')}</Badge>}
              </div>
              <p className="text-xs text-ink-500">
                {c.pluginVersion && <span className="ltr">{t('brand.int.wp.pluginVersion', { v: c.pluginVersion })}</span>}
                {c.pluginVersion && c.lastSeenAt && ' · '}
                {c.lastSeenAt && t('brand.int.wp.lastSeen', { when: ago(c.lastSeenAt) })}
              </p>
              {(c.cmsVersion || c.platformVersion || c.phpVersion) && (
                <p className="text-xs text-ink-500">{t('brand.int.wp.env', { wp: c.cmsVersion ?? '—', wc: c.platformVersion ?? '—', php: c.phpVersion ?? '—' })}</p>
              )}
              {c.status === 'CONNECTED' && <HookState c={c} />}
              {c.updateAvailable && c.status === 'CONNECTED' && (
                <div className="flex items-start gap-2 rounded-xl bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:bg-sky-950/50 dark:text-sky-200">
                  <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-medium">{t('brand.int.wp.updateAvailable', { v: newest })}</p>
                    <p>{t('brand.int.wp.updateHow')}</p>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function HookState({ c }: { c: PluginConnection }) {
  const { t } = useI18n();
  const hook = c.webhook;
  if (!hook || !hook.isActive) {
    return <p className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{t('brand.int.wp.hookOff')}</p>;
  }
  if (hook.failureCount > 0) {
    return <p className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{t('brand.int.wp.hookFailing', { n: hook.failureCount })}</p>;
  }
  return <p className="flex items-start gap-2 text-sm text-turtle-700 dark:text-turtle-300"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{t('brand.int.wp.hookOk', { n: hook.deliveredCount })}</p>;
}
