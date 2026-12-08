import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, RefreshCw, Wrench, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { ago, dateTime, num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useI18n } from '@/i18n';
import { ArchMark } from '@/components/brand';
import { Logo } from '@/components/layout/Brand';
import { LanguageToggle, ThemeToggle } from '@/components/layout/Controls';
import { Badge, Button, ErrorState, Skeleton } from '@/components/ui';
import type { ComponentState, Incident, PublicStatus } from '../api';
import { STATE_DOT, UptimeBars, uptimeText } from './UptimeBars';
import '../i18n';

const IMPACT_TONE = { MINOR: 'warning', MAJOR: 'warning', CRITICAL: 'danger', MAINTENANCE: 'info' } as const;

/** Public status page at /status — branded like the landing page, refreshes every 60 s. */
export default function StatusPage() {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['public-status'], queryFn: () => api<PublicStatus>('/status', { auth: 'none' }), refetchInterval: 60_000 });
  useEffect(() => {
    const prev = document.title;
    document.title = `${t('status.title')} · GoTurtle`;
    return () => { document.title = prev; };
  }, [t]);
  const d = q.data;
  const open = d?.incidents.filter((i) => !i.resolvedAt) ?? [];
  const past = d?.incidents.filter((i) => i.resolvedAt) ?? [];
  return (
    <div className="min-h-screen overflow-x-hidden bg-cream text-ink-950 dark:bg-ink-950 dark:text-white">
      <header className="relative z-20 mx-auto flex max-w-4xl items-center justify-between gap-3 px-5 py-5">
        <Link to="/" aria-label="GoTurtle"><Logo /></Link>
        <div className="flex items-center gap-1.5">
          <LanguageToggle />
          <ThemeToggle />
        </div>
      </header>

      <main className="relative mx-auto max-w-4xl px-5 pb-16">
        <ArchMark className="pointer-events-none absolute -top-10 end-[-10rem] hidden h-[28rem] w-[28rem] text-turtle-600/[.05] dark:text-lime-300/[.04] md:block" />
        <div className="relative">
          <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">{t('status.title')}</h1>
          <p className="mt-2 text-ink-600 dark:text-ink-300">{t('status.subtitle')}</p>
        </div>

        {q.isLoading ? <Skeleton className="mt-8 h-28 rounded-3xl" /> : q.error ? (
          <div className="mt-8 rounded-3xl bg-white p-6 shadow-card dark:bg-ink-900"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
        ) : d && (
          <>
            <Overall state={d.overall} maintenance={d.maintenance} checkedAt={d.checkedAt} onRefresh={() => q.refetch()} refreshing={q.isFetching} />

            {open.length > 0 && (
              <section className="mt-8 space-y-4">
                <h2 className="font-display text-xl font-bold">{t('status.activeIncidents')}</h2>
                {open.map((i) => <IncidentCard key={i.id} i={i} />)}
              </section>
            )}

            <section className="mt-8 rounded-3xl bg-white p-5 shadow-card ring-1 ring-ink-100 dark:bg-ink-900 dark:ring-ink-800 sm:p-6">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display text-xl font-bold">{t('status.components')}</h2>
                <Legend />
              </div>
              <ul className="divide-y divide-ink-100 dark:divide-ink-800">
                {d.components.map((c) => (
                  <li key={c.id} className="py-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="flex items-center gap-2 font-semibold">
                          <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', STATE_DOT[c.state])} />
                          {t(`status.c.${c.id}`)}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-500">{t(`status.cd.${c.id}`)}{detailLine(c.id, c.detail, t)}</p>
                      </div>
                      <div className="text-end">
                        <p className={cn('text-sm font-semibold', c.state === 'ok' ? 'text-turtle-700 dark:text-leaf-400' : c.state === 'degraded' ? 'text-amber-700 dark:text-amber-300' : 'text-red-600')}>{t(`status.state.${c.state}`)}</p>
                        <p className="text-xs text-ink-500">{t('status.uptime90', { pct: uptimeText(c.uptime) })}</p>
                      </div>
                    </div>
                    <UptimeBars className="mt-3" days={c.days} />
                  </li>
                ))}
              </ul>
            </section>

            <section className="mt-8">
              <h2 className="font-display text-xl font-bold">{t('status.history')}</h2>
              {past.length === 0 ? (
                <p className="mt-3 rounded-2xl bg-white/60 px-4 py-5 text-sm text-ink-500 ring-1 ring-ink-100 dark:bg-ink-900/60 dark:ring-ink-800">{t('status.noIncidents')}</p>
              ) : <div className="mt-4 space-y-4">{past.map((i) => <IncidentCard key={i.id} i={i} />)}</div>}
            </section>
          </>
        )}
      </main>

      <footer className="mx-auto flex max-w-4xl flex-col items-center justify-between gap-4 px-5 py-8 text-sm text-ink-500 sm:flex-row">
        <Logo size="sm" />
        <p>© {new Date().getFullYear()} GoTurtle Logistics · <Link to="/track" className="hover:text-turtle-700 hover:underline dark:hover:text-lime-300">{t('status.trackLink')}</Link></p>
      </footer>
    </div>
  );
}

function detailLine(id: string, detail: Record<string, number | string | null>, t: (k: string, v?: Record<string, string | number>) => string): string {
  if (id === 'jobs' && typeof detail.lastRunSecondsAgo === 'number') return ` · ${t('status.lastRun', { s: num(detail.lastRunSecondsAgo) })}`;
  if (id === 'database' && typeof detail.latencyMs === 'number') return ` · ${t('status.latency', { ms: num(detail.latencyMs) })}`;
  return '';
}

function Overall({ state, maintenance, checkedAt, onRefresh, refreshing }: { state: ComponentState; maintenance: boolean; checkedAt: string; onRefresh: () => void; refreshing: boolean }) {
  const { t } = useI18n();
  const look = maintenance && state !== 'down'
    ? { cls: 'bg-sky-700 text-white', icon: <Wrench className="h-7 w-7" />, text: t('status.overall.maintenance') }
    : state === 'ok'
      ? { cls: 'bg-turtle-600 text-white', icon: <CheckCircle2 className="h-7 w-7 text-lime-300" />, text: t('status.overall.ok') }
      : state === 'degraded'
        ? { cls: 'bg-amber-400 text-ink-950', icon: <AlertTriangle className="h-7 w-7" />, text: t('status.overall.degraded') }
        : { cls: 'bg-red-600 text-white', icon: <XCircle className="h-7 w-7" />, text: t('status.overall.down') };
  return (
    <div className={cn('mt-8 flex flex-wrap items-center gap-4 rounded-3xl px-6 py-5 shadow-card', look.cls)}>
      {look.icon}
      <div className="min-w-0 flex-1">
        <p className="font-display text-xl font-bold sm:text-2xl">{look.text}</p>
        <p className="text-sm opacity-80">{t('status.checked', { ago: ago(checkedAt) })}</p>
      </div>
      <Button size="sm" variant="ghost" className="!text-current hover:!bg-white/15" loading={refreshing} icon={<RefreshCw className="h-4 w-4" />} onClick={onRefresh}>{t('status.refresh')}</Button>
    </div>
  );
}

function Legend() {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-ink-500">
      {(['ok', 'degraded', 'down'] as const).map((s) => <span key={s} className="inline-flex items-center gap-1.5"><span className={cn('h-2 w-2 rounded-full', STATE_DOT[s])} />{t(`status.state.${s}`)}</span>)}
      <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-ink-200 dark:bg-ink-700" />{t('status.noData')}</span>
    </div>
  );
}

function IncidentCard({ i }: { i: Incident }) {
  const { t, pick } = useI18n();
  return (
    <article className="rounded-2xl bg-white p-5 shadow-card ring-1 ring-ink-100 dark:bg-ink-900 dark:ring-ink-800">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{pick({ en: i.title, ar: i.titleAr })}</h3>
        <Badge tone={IMPACT_TONE[i.impact]}>{t(`status.impact.${i.impact}`)}</Badge>
        {i.resolvedAt && <Badge tone="success" dot>{t('status.istatus.RESOLVED')}</Badge>}
      </div>
      <p className="mt-1 text-xs text-ink-500">{i.components.map((c) => t(`status.c.${c}`)).join(' · ')} · {dateTime(i.startedAt)}</p>
      <ol className="mt-4 space-y-3 border-s-2 border-ink-100 ps-4 dark:border-ink-800">
        {i.updates.map((u) => (
          <li key={u.at} className="relative">
            <span className="absolute -start-[1.4rem] top-1.5 h-2.5 w-2.5 rounded-full bg-turtle-600 ring-4 ring-white dark:ring-ink-900" />
            <p className="text-sm"><b className="font-semibold">{t(`status.istatus.${u.status}`)}</b> — {pick({ en: u.message, ar: u.messageAr })}</p>
            <p className="text-xs text-ink-400">{dateTime(u.at)}</p>
          </li>
        ))}
      </ol>
    </article>
  );
}
