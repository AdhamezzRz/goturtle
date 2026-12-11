import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Blocks, ChevronLeft, ChevronRight, Code2, Globe, LayoutGrid, Plug, Plus, Zap } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useQueryState } from '@/lib/hooks';
import { ago, num } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Skeleton, StateBadge } from '@/components/ui';
import { PLATFORMS, PLATFORM_ORDER, PlatformLogo, isStoreProvider, platformLabel, reasonText } from './catalog';
import { ConnectWizard } from './ConnectWizard';
import type { Connection, StoreProvider } from './types';
import './i18n';

function SectionHeading({ title, subtitle }: { title: ReactNode; subtitle?: ReactNode }) {
  return (
    <div className="mb-3">
      <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{title}</h2>
      {subtitle && <p className="mt-0.5 text-sm text-ink-500">{subtitle}</p>}
    </div>
  );
}

/** Brand → Integrations: connected stores, the platform catalog and the other ways to send orders in. */
export default function IntegrationsHubPage() {
  const { t, dir } = useI18n();
  const [f, setF] = useQueryState({ connect: '' });
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => api<Paginated<Connection>>('/integrations', { query: { pageSize: 50 } }) });
  const rows = (q.data?.data ?? []).filter((c) => isStoreProvider(c.provider));
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const connecting = isStoreProvider(f.connect) ? f.connect : null;
  const connectedCount = (p: StoreProvider) => rows.filter((c) => c.provider === p).length;

  const others: Array<{ key: string; to: string; icon: ReactNode }> = [
    { key: 'custom', to: '/brand/integrations/custom', icon: <Globe className="h-5 w-5" /> },
    { key: 'wordpress', to: '/brand/integrations/wordpress', icon: <Blocks className="h-5 w-5" /> },
    { key: 'widgets', to: '/brand/integrations/widgets', icon: <LayoutGrid className="h-5 w-5" /> },
    { key: 'api', to: '/brand/integrations/api-guide', icon: <Code2 className="h-5 w-5" /> },
  ];

  return (
    <div className="space-y-8">
      <PageHeader title={t('integ.hub.title')} subtitle={t('integ.hub.subtitle')} />

      <section>
        <SectionHeading title={t('integ.hub.yours')} />
        {q.isLoading ? (
          <div className="grid gap-4 lg:grid-cols-2"><Skeleton className="h-32 w-full" /><Skeleton className="h-32 w-full" /></div>
        ) : q.isError ? (
          <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>
        ) : !rows.length ? (
          <Card><EmptyState icon={<Plug className="h-7 w-7" />} title={t('integ.hub.none')} description={t('integ.hub.noneHint')} /></Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 [&>*]:min-w-0">
            {rows.map((c) => {
              const h = c.health;
              const last = c.lastEventAt ?? c.lastSyncAt;
              return (
                <Link key={c.id} to={`/brand/integrations/connections/${c.id}`} className="group block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500">
                  <Card className="h-full transition group-hover:border-turtle-300 group-hover:shadow-md">
                    <div className="flex items-start gap-3">
                      <PlatformLogo provider={c.provider} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-ink-900 dark:text-white">{platformLabel(c.provider)}</p>
                          <StateBadge value={c.status} />
                          {!!h?.attention && <Badge tone="danger">{t('integ.hub.attention', { n: num(h.attention) })}</Badge>}
                        </div>
                        <p className="ltr truncate text-start font-mono text-sm text-ink-500">{c.shopDomain}</p>
                      </div>
                      <Chevron className="mt-1 h-5 w-5 shrink-0 text-ink-300 transition group-hover:text-turtle-600" />
                    </div>
                    {c.lastError && (
                      <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span dir="auto" className="line-clamp-2 min-w-0 break-words">{reasonText(t, c.lastError)}</span>
                      </p>
                    )}
                    <dl className="mt-4 grid grid-cols-3 gap-3 text-xs">
                      <div>
                        <dt className="flex items-center gap-1 text-ink-400"><ArrowDownToLine className="h-3 w-3" />{t('integ.hub.ordersIn')}</dt>
                        <dd className="mt-0.5 text-base font-bold text-ink-900 dark:text-white">{num(h?.inbound.CREATED ?? 0)}</dd>
                      </div>
                      <div>
                        <dt className="flex items-center gap-1 text-ink-400"><ArrowUpFromLine className="h-3 w-3" />{t('integ.hub.updatesOut')}</dt>
                        <dd className="mt-0.5 text-base font-bold text-ink-900 dark:text-white">{num(h?.outbound.SYNCED ?? 0)}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-400">{t('integ.hub.lastActivity')}</dt>
                        <dd className="mt-0.5 font-medium text-ink-700 dark:text-ink-200">{last ? ago(last) : t('integ.never')}</dd>
                      </div>
                    </dl>
                    <p className="mt-1 text-[11px] text-ink-400">{t('integ.hub.last7')}</p>
                  </Card>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <SectionHeading title={t('integ.hub.catalog')} subtitle={t('integ.hub.catalogHint')} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
          {PLATFORM_ORDER.map((id) => {
            const p = PLATFORMS[id];
            const n = connectedCount(id);
            const oneClick = id === 'SHOPIFY' || id === 'WOOCOMMERCE';
            return (
              <button key={id} type="button" onClick={() => setF({ connect: id })} className="group flex h-full flex-col rounded-2xl border border-ink-100 bg-white p-4 text-start transition hover:border-turtle-400 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500 dark:border-ink-800 dark:bg-ink-900">
                <span className="flex items-start gap-3">
                  <PlatformLogo provider={id} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink-900 dark:text-white">{p.label}</span>
                      {n > 0 && <Badge tone="success">{t('integ.hub.connected', { n: num(n) })}</Badge>}
                    </span>
                    <span className="mt-0.5 block text-sm text-ink-500">{t(`integ.platform.${id}.tagline`)}</span>
                  </span>
                </span>
                <span className="mt-3 flex flex-wrap gap-1.5">
                  <Badge tone="neutral">{t('integ.cap.orders')}</Badge>
                  <Badge tone="neutral">{t('integ.cap.status')}</Badge>
                  {oneClick && <Badge tone="info"><Zap className="me-1 inline h-3 w-3" />{t('integ.cap.oneClick')}</Badge>}
                  {oneClick && <Badge tone="neutral">{t('integ.cap.import')}</Badge>}
                  {p.needsApp && <Badge tone="warning">{t('integ.cap.needsApp')}</Badge>}
                </span>
                <span className="mt-auto flex items-center gap-1 pt-4 text-sm font-semibold text-turtle-700 dark:text-turtle-400"><Plus className="h-4 w-4" />{n > 0 ? t('integ.hub.connectAnother') : t('integ.hub.connect')}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section>
        <SectionHeading title={t('integ.hub.others')} subtitle={t('integ.hub.othersHint')} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 [&>*]:min-w-0">
          {others.map((o) => (
            <Link key={o.key} to={o.to} className={cn('group flex h-full items-start gap-3 rounded-2xl border border-dashed border-ink-200 bg-white p-4 transition hover:border-turtle-400 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500 dark:border-ink-700 dark:bg-ink-900')}>
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200">{o.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-ink-900 dark:text-white">{t(`integ.other.${o.key}.title`)}</span>
                <span className="mt-0.5 block text-sm text-ink-500">{t(`integ.other.${o.key}.body`)}</span>
              </span>
              <Chevron className="mt-1 h-5 w-5 shrink-0 text-ink-300 transition group-hover:text-turtle-600" />
            </Link>
          ))}
        </div>
      </section>

      <ConnectWizard provider={connecting} onClose={() => setF({ connect: '' })} />
    </div>
  );
}
