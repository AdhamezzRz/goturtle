import { ShieldCheck } from 'lucide-react';
import { isIncidentActive, type IncidentStatus } from '@goturtle/shared';
import { cn } from '@/lib/cn';
import { ago } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Skeleton } from '@/components/ui';
import { Ltr, Panel, SectionTitle } from '../components/kit';
import { useMyIncidents } from './SosButton';
import { INCIDENT_ICONS, ReportProblemButton } from './ReportProblem';

const STATUS_TONE: Record<IncidentStatus, string> = {
  OPEN: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  ACKNOWLEDGED: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  RESOLVED: 'bg-turtle-100 text-turtle-800 dark:bg-turtle-950 dark:text-turtle-200',
  CANCELLED: 'bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300',
};

/** Me page: how to get help, the report button and the hero's recent reports with their status. */
export function SafetySection() {
  const { t } = useI18n();
  const q = useMyIncidents(30_000);
  const rows = q.data?.data ?? [];

  return (
    <>
      <SectionTitle count={rows.filter((r) => isIncidentActive(r.status)).length || undefined}>{t('hero.report.safetyTitle')}</SectionTitle>
      <Panel className="space-y-3">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950 dark:text-red-300">
            <ShieldCheck className="h-6 w-6" />
          </span>
          <p className="text-sm leading-relaxed text-ink-600 dark:text-ink-300">{t('hero.report.safetyHint')}</p>
        </div>
        <ReportProblemButton />
      </Panel>

      <SectionTitle>{t('hero.report.mine')}</SectionTitle>
      {q.isPending && !q.data ? (
        <Skeleton className="h-20 w-full rounded-2xl" />
      ) : rows.length === 0 ? (
        <Panel className="text-center text-sm text-ink-500">{t('hero.report.mineEmpty')}</Panel>
      ) : (
        <ul className="space-y-2">
          {rows.slice(0, 10).map((r) => (
            <li key={r.id}>
              <Panel className="flex items-start gap-3 p-3">
                <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-xl [&>svg]:h-5 [&>svg]:w-5', r.type === 'SOS' ? 'bg-red-600 text-white' : 'bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300')}>
                  {INCIDENT_ICONS[r.type]}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-bold text-ink-900 dark:text-white">{t(`hero.inc.type.${r.type}`)}</p>
                    <span className={cn('shrink-0 rounded-full px-2.5 py-0.5 text-xs font-bold', STATUS_TONE[r.status])}>{t(`hero.inc.status.${r.status}`)}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-ink-500">
                    <Ltr>{r.code}</Ltr> · {ago(r.createdAt)}
                    {r.order && <> · <Ltr>{r.order.trackingNumber}</Ltr></>}
                  </p>
                  {r.note && <p className="mt-1 line-clamp-2 text-sm text-ink-600 dark:text-ink-300">{r.note}</p>}
                  {r.resolutionNote && (
                    <p className="mt-1.5 rounded-lg bg-turtle-50 px-2.5 py-1.5 text-sm text-turtle-900 dark:bg-turtle-950 dark:text-turtle-100">
                      {t('hero.report.opsNote', { note: r.resolutionNote })}
                    </p>
                  )}
                </div>
              </Panel>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
