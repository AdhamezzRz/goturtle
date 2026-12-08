import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, Banknote, CheckCircle2, Info, PackageCheck, Sparkles, Timer, Undo2, XCircle, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useQueryState } from '@/lib/hooks';
import { cairoToday, dateOnly, money, num, pct } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Card, CardHeader, DataTable, EmptyState, ErrorState, Input, PageHeader, ProgressBar, Skeleton, type Column } from '@/components/ui';
import { Segmented, Stat } from '@/portals/brand/components/common';
import { axisProps, BarList, ChartTooltip, gridProps, Legend, SERIES } from '@/portals/brand/components/charts';
import type { BrandInsights, Callout, RateRow } from '../types';
import '../i18n';

const PRESETS = ['7', '30', '90'] as const;
const CALLOUT_ICON = { good: CheckCircle2, warn: AlertTriangle, bad: XCircle, info: Info } as const;
const CALLOUT_TONE = {
  good: 'bg-turtle-50 text-turtle-900 ring-turtle-200 dark:bg-turtle-950/50 dark:text-turtle-100 dark:ring-turtle-900 [&_svg]:text-turtle-600 dark:[&_svg]:text-turtle-400',
  warn: 'bg-amber-50 text-amber-950 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-900 [&_svg]:text-amber-600 dark:[&_svg]:text-amber-400',
  bad: 'bg-red-50 text-red-950 ring-red-200 dark:bg-red-950/40 dark:text-red-100 dark:ring-red-900 [&_svg]:text-red-600 dark:[&_svg]:text-red-400',
  info: 'bg-sky-50 text-sky-950 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-100 dark:ring-sky-900 [&_svg]:text-sky-600 dark:[&_svg]:text-sky-400',
} as const;

/** API rates are percentages (0–100). */
const rate = (n: number | null | undefined) => pct((n ?? 0) / 100);

/** Brand portal → Insights: delivery success, first-attempt rate, returns and COD, with plain-language callouts. */
export default function BrandInsightsPage() {
  const { t, locale } = useI18n();
  const [f, setF] = useQueryState({ range: '30', from: '', to: '' });
  const custom = f.range === 'custom';
  const to = custom && f.to ? f.to : cairoToday();
  const from = custom && f.from ? f.from : cairoToday(-(Number(PRESETS.includes(f.range as (typeof PRESETS)[number]) ? f.range : 30) - 1));
  const q = useQuery({
    queryKey: ['insights', 'brand', from, to],
    queryFn: () => api<BrandInsights>('/insights/brand', { query: { from, to } }),
    placeholderData: keepPreviousData,
  });
  const d = q.data;
  const k = d?.totals;
  const finished = k ? k.closed - k.cancelled : 0;
  const day = (s: string) => dateOnly(`${s}T12:00:00`);
  const tick = (s: string) => new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-EG', { day: 'numeric', month: 'short' }).format(new Date(`${s}T12:00:00`));

  const rateCols = <T extends RateRow>(): Column<T>[] => [
    { key: 'orders', header: t('cx.ins.col.orders'), align: 'end', cell: (r) => <span className="ltr tabular">{num(r.total)}</span> },
    {
      key: 'success', header: t('cx.ins.col.success'), cell: (r) => (
        <div className="flex min-w-[120px] items-center gap-2">
          <ProgressBar value={r.successRate / 100} tone={r.successRate >= 85 ? 'turtle' : r.successRate >= 70 ? 'sand' : 'red'} className="flex-1" />
          <span className="ltr tabular w-12 text-end text-sm font-semibold">{rate(r.successRate)}</span>
        </div>
      ),
    },
    { key: 'returns', header: t('cx.ins.col.returns'), align: 'end', hideBelow: 'sm', cell: (r) => <span className="ltr tabular">{rate(r.returnRate)}</span> },
  ];
  const zoneCols: Column<BrandInsights['byZone'][number]>[] = [
    { key: 'zone', header: t('cx.ins.col.area'), cell: (z) => <span className="font-medium">{locale === 'ar' ? z.nameAr || z.name : z.name}</span> },
    ...rateCols<BrandInsights['byZone'][number]>(),
  ];
  const productCols: Column<BrandInsights['byProduct'][number]>[] = [
    { key: 'product', header: t('cx.ins.col.product'), cell: (p) => <span className="line-clamp-2 font-medium">{p.product ?? <span className="text-ink-500">{t('cx.ins.noProduct')}</span>}</span> },
    ...rateCols<BrandInsights['byProduct'][number]>(),
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t('cx.ins.title')} subtitle={t('cx.ins.subtitle')} />
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label={t('cx.ins.range')}
          value={f.range}
          onChange={(v) => setF({ range: v, from: v === 'custom' ? from : '', to: v === 'custom' ? to : '' })}
          options={[...PRESETS.map((p) => ({ value: p as string, label: t(`cx.ins.preset.${p}`) })), { value: 'custom', label: t('cx.ins.preset.custom') }]}
        />
        {custom && (
          <div className="flex items-center gap-2">
            <Input type="date" aria-label={t('common.from')} value={from} max={to} onChange={(e) => setF({ from: e.target.value })} className="w-[150px]" />
            <span className="text-ink-400">–</span>
            <Input type="date" aria-label={t('common.to')} value={to} min={from} max={cairoToday()} onChange={(e) => setF({ to: e.target.value })} className="w-[150px]" />
          </div>
        )}
      </div>

      {q.isError && <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>}

      {/* What stands out */}
      <Card>
        <CardHeader title={<span className="inline-flex items-center gap-2"><Sparkles className="h-4 w-4 text-lime-500" />{t('cx.ins.callouts')}</span>} />
        {q.isLoading ? (
          <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : (
          <ul className="grid gap-2 lg:grid-cols-2">
            {(d?.callouts ?? []).map((c) => <CalloutItem key={c.key} c={c} />)}
          </ul>
        )}
      </Card>

      <div className={cn('grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4', q.isFetching && !q.isLoading && 'opacity-70 transition-opacity')}>
        <Stat loading={q.isLoading} icon={<PackageCheck />} label={t('cx.ins.success')} value={k ? rate(k.successRate) : '—'} hint={k ? t('cx.ins.successHint', { n: num(k.delivered), total: num(finished) }) : undefined} />
        <Stat loading={q.isLoading} icon={<Zap />} tone="sky" label={t('cx.ins.firstAttempt')} value={k ? rate(k.firstAttemptRate) : '—'} hint={t('cx.ins.firstAttemptHint')} />
        <Stat loading={q.isLoading} icon={<Undo2 />} tone="violet" label={t('cx.ins.returned')} value={k ? rate(k.returnRate) : '—'} hint={k ? t('cx.ins.refused', { rate: rate(k.refusalRate) }) : undefined} />
        <Stat loading={q.isLoading} icon={<Timer />} tone="ink" label={t('cx.ins.speed')} value={k?.avgDeliveryHours != null ? t('cx.ins.hours', { n: num(k.avgDeliveryHours) }) : '—'} hint={k ? (k.inProgress ? t('cx.ins.inProgress', { n: num(k.inProgress) }) : t('cx.ins.speedHint')) : undefined} />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title={t('cx.ins.byDay')} />
          <Legend className="mb-3" items={[{ color: SERIES.delivered, label: t('cx.ins.success') }, { color: SERIES.returned, label: t('cx.ins.returned') }, { color: SERIES.failed, label: t('cx.ret.status.CANCELLED') }]} />
          {q.isLoading ? <Skeleton className="h-60" /> : !d?.byDay.some((x) => x.total) ? (
            <EmptyState className="h-60 py-0" title={t('cx.ins.c.empty')} />
          ) : (
            <div className="h-60 text-ink-900 dark:text-ink-100" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={d.byDay} margin={{ top: 8, right: 8, left: -18, bottom: 0 }} barGap={2}>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="day" {...axisProps} tickFormatter={tick} minTickGap={12} />
                  <YAxis {...axisProps} allowDecimals={false} width={40} />
                  <Tooltip content={<ChartTooltip labelFormat={day} />} cursor={{ fill: 'currentColor', fillOpacity: 0.05 }} />
                  <Bar dataKey="delivered" stackId="a" name={t('cx.ins.success')} fill={SERIES.delivered} maxBarSize={18} />
                  <Bar dataKey="returned" stackId="a" name={t('cx.ins.returned')} fill={SERIES.returned} maxBarSize={18} />
                  <Bar dataKey="cancelled" stackId="a" name={t('cx.ret.status.CANCELLED')} fill={SERIES.failed} radius={[4, 4, 0, 0]} maxBarSize={18} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title={t('cx.ins.failures')} />
          {q.isLoading ? (
            <div className="space-y-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8" />)}</div>
          ) : !d?.failureReasons.length ? (
            <EmptyState icon={<CheckCircle2 className="h-7 w-7 text-turtle-500" />} title={t('cx.ins.noFailures')} />
          ) : (
            <BarList items={d.failureReasons.map((r) => ({ key: r.reason, label: <>{t(`cx.failure.${r.reason}`)} <span className="text-ink-500">· <span className="ltr tabular">{rate(r.share)}</span></span></>, value: r.attempts, color: SERIES.failed }))} format={(v) => num(v)} />
          )}
        </Card>

        <Card>
          <CardHeader title={<span className="inline-flex items-center gap-2"><Banknote className="h-4 w-4 text-sand-600" />{t('cx.ins.cod')}</span>} />
          {q.isLoading || !d ? <Skeleton className="h-40" /> : (
            <dl className="grid grid-cols-2 gap-3">
              {([
                ['codExpected', d.cod.expectedCents],
                ['codCollected', d.cod.collectedCents],
                ['codRemitted', d.cod.remittedCents],
                ['codPending', d.cod.pendingCents],
              ] as const).map(([key, cents]) => (
                <div key={key} className={cn('rounded-xl p-3', key === 'codPending' && cents > 0 ? 'bg-lime-50 ring-1 ring-lime-200 dark:bg-lime-950/30 dark:ring-lime-900' : 'bg-ink-50 dark:bg-ink-800/60')}>
                  <dt className="text-xs text-ink-500">{t(`cx.ins.${key}`)}</dt>
                  <dd className="ltr tabular mt-1 text-lg font-bold text-ink-900 dark:text-white">{money(cents)}</dd>
                </div>
              ))}
            </dl>
          )}
          {k && k.returnRequests > 0 && <p className="mt-4 text-sm text-ink-500">{t('cx.ins.requests', { n: num(k.returnRequests) })}</p>}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <div className="p-5 pb-0"><CardHeader title={t('cx.ins.byZone')} /></div>
          <DataTable dense columns={zoneCols} rows={d?.byZone} rowKey={(z) => z.zoneId} loading={q.isLoading} empty={<EmptyState title={t('cx.ins.c.empty')} />} />
        </Card>
      </div>

      <Card padded={false} className="overflow-hidden">
        <div className="p-5 pb-0"><CardHeader title={t('cx.ins.byProduct')} /></div>
        <DataTable dense columns={productCols} rows={d?.byProduct} rowKey={(p) => p.product ?? '—'} loading={q.isLoading} empty={<EmptyState title={t('cx.ins.c.empty')} />} />
      </Card>
    </div>
  );
}

function CalloutItem({ c }: { c: Callout }) {
  const { t, locale } = useI18n();
  const Icon = CALLOUT_ICON[c.tone];
  const v = c.vars;
  const vars: Record<string, string> = {};
  for (const [key, val] of Object.entries(v)) vars[key] = typeof val === 'number' ? num(val) : String(val);
  if (c.key === 'topFailure') vars.reason = t(`cx.failure.${v.reason}`);
  if (c.key === 'weakZone' && locale === 'ar') vars.zone = String(v.zoneAr ?? v.zone);
  if (c.key === 'codPending') vars.amount = money(Number(v.cents));
  return (
    <li className={cn('flex items-start gap-3 rounded-xl px-3 py-2.5 text-sm ring-1', CALLOUT_TONE[c.tone])}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{t(`cx.ins.c.${c.key}`, vars)}</span>
    </li>
  );
}
