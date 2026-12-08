import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, CheckCircle2, CircleDot, Circle, ExternalLink, Search } from 'lucide-react';
import { Badge, Card, CardHeader, Input } from '@/components/ui';
import { ChartTooltip, Legend, useChartTheme } from '@/portals/ops/components/opsa/charts';
import { num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useI18n } from '@/i18n';
import {
  BarRow, Figs, Section, TableCard, dayName, dd, dec, egp, hourName, joinList, monthName, p0, regionAreaNames, successColor, td, tdn, th, thn, useNames, useTaskText,
} from './shared';
import { MEASURES, type LaunchTask, type MarketSummary, type PositionKey, type TaskPhase } from './types';

const POS_COLOR: Record<PositionKey, string> = { RTW: '#7a8195', OFD: '#C8283C', FAILED: '#b86e00', UNASSIGNED: '#4b5568' };

// ---------------------------------------------------------------- verdict

export function Verdict({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const names = useNames(s);
  const T = s.totals;
  const rec = s.recommendation;
  const region = rec ? s.clusters.find((c) => c.key === rec.cluster) : null;
  const regionAreas = rec ? rec.areas.map((a) => names.area(a.key)) : [];
  return (
    <section id="verdict" className="scroll-mt-32">
      <div className="overflow-hidden rounded-3xl bg-turtle-800 p-5 text-white shadow-card sm:p-8 dark:bg-turtle-950">
        {region ? (
          <>
            <p className="text-sm font-medium text-turtle-100">{t('market.verdict.start')}</p>
            <h2 className="mt-1 font-display text-3xl font-bold leading-tight tracking-tight text-lime-300 sm:text-4xl">{names.cluster(region.key)}</h2>
            <p className="mt-1 text-lg font-semibold text-white">{t('market.verdict.after', { value: egp(T.lateCashCents) })}</p>
            <p className="mt-4 max-w-3xl text-[15px] leading-relaxed text-turtle-50">
              {t('market.verdict.lede', {
                oneIn: num(Math.max(1, Math.round(T.n / Math.max(1, region.n)))),
                areas: joinList(regionAreas),
                failPct: p0(100 - (region.successPct ?? 0)),
                days: dd(region.leadMedian),
                late: num(T.late),
              })}
            </p>
          </>
        ) : (
          <>
            <h2 className="font-display text-2xl font-bold text-lime-300">{t('market.study.noRegion')}</h2>
            <p className="mt-3 text-turtle-50">{t('market.verdict.ledeNoRegion', { late: num(T.late) })}</p>
          </>
        )}
        <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { v: num(T.n), l: t('market.kpi.orders'), h: t('market.kpi.ordersHint', { gmv: egp(T.gmvCents) }) },
            { v: `${p0(T.successPct)}%`, l: t('market.kpi.success'), h: t('market.kpi.successHint', { delivered: num(T.delivered), cancelled: num(T.cancelled) }), bad: (T.successPct ?? 0) < 65 },
            { v: t('market.kpi.leadValue', { d: dec(T.leadMedian) }), l: t('market.kpi.lead'), h: t('market.kpi.leadHint', { pct: p0(T.within2Pct) }), bad: (T.leadMedian ?? 0) > 2 },
            { v: num(T.late), l: t('market.kpi.late'), h: t('market.kpi.lateHint', { value: egp(T.lateCashCents) }), bad: T.late > 0 },
          ].map((k, i) => (
            <div key={i} className={cn('rounded-2xl p-3 sm:p-4', k.bad ? 'bg-white/10 ring-1 ring-red-300/40' : 'bg-white/10')}>
              <div className="font-display text-2xl font-bold tabular-nums tracking-tight text-white sm:text-3xl" data-kpi={i}>{k.v}</div>
              <div className="mt-1 text-sm font-medium text-turtle-50">{k.l}</div>
              <div className="mt-0.5 text-xs text-turtle-200">{k.h}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- rescue

export function Rescue({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const T = s.totals;
  const pos = [...s.positions].sort((a, b) => b.n - a.n);
  const ps = pos.reduce((a, p) => a + p.n, 0);
  const company = s.couriers.find((c) => c.company);
  const couriers = s.couriers.slice(0, 9);
  return (
    <Section id="rescue" title={t('market.rescue.title', { n: num(T.late) })} lede={t('market.rescue.lede', { value: egp(T.lateCashCents) })}>
      {ps > 0 && (
        <div className="mb-4 flex h-9 overflow-hidden rounded-xl" role="img" aria-label={pos.map((p) => `${t(`market.pos.${p.key}`)} ${num(p.n)}`).join(', ')}>
          {pos.map((p) => (
            <div key={p.key} className="grid place-items-center text-xs font-semibold text-white" style={{ width: `${(p.n / ps) * 100}%`, background: POS_COLOR[p.key] }} title={t(`market.pos.${p.key}`)}>
              {p.n / ps > 0.08 ? num(p.n) : ''}
            </div>
          ))}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {pos.map((p) => (
          <div key={p.key} className="rounded-2xl border border-ink-100 bg-white p-4 shadow-card dark:border-ink-800 dark:bg-ink-900" style={{ borderInlineStartWidth: 4, borderInlineStartColor: POS_COLOR[p.key] }}>
            <div className="font-display text-2xl font-bold tabular-nums text-ink-900 dark:text-white">{num(p.n)}</div>
            <div className="text-sm font-medium text-ink-600 dark:text-ink-300">{t(`market.pos.${p.key}`)} · <span className="ltr">{egp(p.valueCents)}</span></div>
            <p className="mt-2 text-sm leading-relaxed text-ink-600 dark:text-ink-300">{t(`market.posAct.${p.key}`, { days: dd(p.medianDays ?? 0) })}</p>
          </div>
        ))}
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0">
          <h3 className="font-semibold text-ink-900 dark:text-white">{t('market.rescue.couriers')}</h3>
          <p className="mb-3 text-sm text-ink-500">{t('market.rescue.couriersSub')}</p>
          <TableCard>
            <table className="w-full">
              <thead className="border-b border-ink-100 dark:border-ink-800">
                <tr>
                  <th className={th}>{t('market.rescue.col.courier')}</th>
                  <th className={thn}>{t('market.rescue.col.overdue')}</th>
                  <th className={cn(thn, 'hidden sm:table-cell')}>{t('market.rescue.col.rtw')}</th>
                  <th className={thn}>{t('market.rescue.col.ofdValue')}</th>
                  <th className={cn(thn, 'hidden sm:table-cell')}>{t('market.rescue.col.days')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
                {couriers.map((c) => (
                  <tr key={c.name}>
                    <td className={td}>
                      <bdi className="font-medium">{c.name}</bdi>
                      {c.company && <Badge tone="warning" className="ms-2">{t('market.rescue.company')}</Badge>}
                    </td>
                    <td className={tdn}>{num(c.n)}</td>
                    <td className={cn(tdn, 'hidden sm:table-cell')}>{num(c.backInWarehouse)}</td>
                    <td className={tdn}>{c.outForDelivery ? egp(c.ofdValueCents) : '–'}</td>
                    <td className={cn(tdn, 'hidden sm:table-cell')}>{c.medianLateDays == null ? '–' : dec(c.medianLateDays)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableCard>
        </div>
        <Card>
          <CardHeader title={t('market.rescue.also')} className="mb-2" />
          <ul className="space-y-3 text-sm leading-relaxed text-ink-700 dark:text-ink-200">
            {s.pending.n > 0 && <li className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-sand-500" />{t('market.rescue.alsoPending', { n: num(s.pending.n), value: egp(s.pending.valueCents), over3: num(s.pending.over3) })}</li>}
            {s.duplicateCancellations > 0 && <li className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-sand-500" />{t('market.rescue.alsoDuplicates', { n: num(s.duplicateCancellations) })}</li>}
            {company && (
              <li className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />{t('market.rescue.alsoCompany', { n: num(company.n), ofd: num(company.outForDelivery), days: dd(company.medianLateDays ?? 0), value: egp(company.ofdValueCents) })}</li>
            )}
            <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-turtle-600" />{t('market.rescue.alsoRule')}</li>
          </ul>
        </Card>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- why

export function Why({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const T = s.totals;
  const lt = s.leadBuckets.reduce((a, b) => a + b.n, 0);
  const lmax = Math.max(1, ...s.leadBuckets.map((b) => b.n));
  const pays = s.payments.filter((p) => p.key !== 'UNKNOWN' && p.key !== 'OTHER' && p.n >= 5).sort((a, b) => b.deliveredPct - a.deliveredPct);
  const cod = s.payments.find((p) => p.key === 'COD');
  const card = s.payments.find((p) => p.key === 'CARD');
  const ratio = cod && card && cod.deliveredPct > 0 ? card.deliveredPct / cod.deliveredPct : null;
  const rs = [...s.reasons].sort((a, b) => b.n - a.n);
  const rmax = Math.max(1, ...rs.map((r) => r.n));
  return (
    <Section id="why" title={t('market.why.title')} lede={t('market.why.lede', { pct: p0(T.successPct) })}>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title={t('market.why.lead', { pct: p0(T.within2Pct) })} subtitle={t('market.why.leadSub')} />
          {s.leadBuckets.map((b, i) => (
            <BarRow key={b.key} label={t(`market.lead.${b.key}`)} value={`${p0((b.n / Math.max(1, lt)) * 100)}%`} ratio={b.n / lmax} tone={i < 2 ? 'good' : i > 3 ? 'bad' : 'ink'} />
          ))}
        </Card>
        <Card>
          <CardHeader title={ratio && ratio >= 1.3 ? t('market.why.pay', { x: dec(ratio, 1) }) : t('market.why.paySub')} subtitle={t('market.why.paySub')} />
          {pays.map((p) => (
            <BarRow key={p.key} label={<>{t(`market.pay.${p.key}`)} <span className="ltr text-ink-400">({num(p.n)})</span></>} value={`${p0(p.deliveredPct)}%`} ratio={p.deliveredPct / 100} tone={p.key === 'COD' ? 'bad' : 'good'} />
          ))}
        </Card>
        <Card>
          <CardHeader title={t('market.why.reasons')} subtitle={t('market.why.reasonsSub')} />
          {s.reasonsSource === 'none' || !rs.length ? (
            <p className="text-sm text-ink-500">{t('market.why.noReasons')}</p>
          ) : (
            rs.map((r) => <BarRow key={r.key} label={t(`market.reason.${r.key}`)} value={num(r.n)} ratio={r.n / rmax} tone={r.key === 'cancelled' ? 'bad' : 'ink'} />)
          )}
        </Card>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- demand

export function Demand({ s }: { s: MarketSummary }) {
  const { t, dir } = useI18n();
  const th0 = useChartTheme();
  const names = useNames(s);
  const rec = s.recommendation;
  const share = `${p0(s.campaign.sharePct)}%`;
  const data = useMemo(
    () => s.days.map((d) => {
      const region = rec ? d.c[rec.cluster] ?? 0 : 0;
      return { d: d.d, region, rest: d.n - region, campaign: d.campaign, n: d.n };
    }),
    [s.days, rec],
  );
  const rates = s.months.filter((m) => m.normalDay != null && m.n > 0).slice(-3);
  const monthsText = rates.length
    ? t('market.demand.quiet', { list: joinList(rates.map((m) => t('market.demand.monthRate', { n: num(Math.round(m.normalDay!)), month: monthName(m.month) }))) })
    : '';
  const lastPartial = s.months[s.months.length - 1]?.partial ? s.months[s.months.length - 1] : null;
  const figs = [
    ...rates.map((m) => ({ v: t('market.fig.perDay', { n: num(Math.round(m.normalDay!)) }), l: m === lastPartial ? t('market.fig.partial', { month: monthName(m.month) }) : t('market.fig.normalDay', { month: monthName(m.month) }) })),
    ...(s.campaign.busiest ? [{ v: num(s.campaign.busiest.n), l: t('market.fig.busiest', { d: dayName(s.campaign.busiest.d) }) }] : []),
    { v: <span className="ltr">{hourName(s.peakWindow.from)}–{hourName(s.peakWindow.to)}</span>, l: t('market.fig.peak', { pct: p0(s.peakWindow.sharePct) }) },
  ];
  const quiet = th0.dark ? '#40485d' : '#c3c8d4';
  return (
    <Section
      id="demand"
      title={t('market.demand.title', { share, days: num(s.campaign.days) })}
      lede={t('market.demand.lede', { orders: num(s.campaign.orders), total: num(s.totals.n), days: num(s.campaign.days), months: monthsText })}
    >
      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Legend
            items={[
              { label: t('market.demand.campaign'), color: '#00804C' },
              { label: t('market.demand.normal'), color: quiet },
              ...(rec ? [{ label: names.cluster(rec.cluster), color: '#DBE64C' }] : []),
            ]}
          />
          <span className="text-xs text-ink-500">{t('market.demand.threshold', { n: num(s.campaign.threshold) })}</span>
        </div>
        <div className="h-64 sm:h-72" dir="ltr">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={1}>
              <CartesianGrid vertical={false} stroke={th0.grid} />
              <XAxis dataKey="d" reversed={dir === 'rtl'} tickFormatter={(d: string) => dayName(d)} tick={th0.tick} axisLine={{ stroke: th0.axis }} tickLine={false} interval="preserveStartEnd" minTickGap={28} />
              <YAxis orientation={dir === 'rtl' ? 'right' : 'left'} allowDecimals={false} tick={th0.tick} axisLine={false} tickLine={false} width={52} tickFormatter={(v: number) => num(v)} />
              <Tooltip
                cursor={{ fill: th0.dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)' }}
                content={<ChartTooltip labelFormat={(l) => dayName(String(l), { weekday: 'short', day: 'numeric', month: 'short' })} format={(v) => num(v)} />}
              />
              <ReferenceLine y={s.campaign.threshold} stroke="#00804C" strokeDasharray="4 4" ifOverflow="extendDomain" />
              {rec && <Bar dataKey="region" name={names.cluster(rec.cluster)} stackId="a" fill="#DBE64C" isAnimationActive={false} />}
              <Bar dataKey="rest" name={t('market.score.col.orders')} stackId="a" isAnimationActive={false} radius={[2, 2, 0, 0]}>
                {data.map((d) => <Cell key={d.d} fill={d.campaign ? '#00804C' : quiet} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
      <div className="mt-4">
        <Figs items={figs} />
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- scorecard

export function Scorecard({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const names = useNames(s);
  const sc = s.scorecard;
  const rows = sc.rows;
  if (!rows.length) return null;
  const top = rows[0];
  const leads = MEASURES.filter((m) => top.parts[m] >= 99).map((m) => t(`market.measure.${m}`));
  const eq = sc.sensitivity.equalWeightsWinner;
  const equal = eq === top.cluster ? t('market.score.equalYes') : eq ? t('market.score.equalNo', { winner: names.cluster(eq) }) : '';
  const weights = joinList(MEASURES.map((m) => `${t(`market.measure.${m}`)} ${p0(sc.weights[m] <= 1 ? sc.weights[m] * 100 : sc.weights[m])}%`));
  const byKey = new Map(s.clusters.map((c) => [c.key, c]));
  return (
    <Section
      id="score"
      title={t('market.score.title', { region: names.cluster(top.cluster) })}
      lede={t('market.score.lede', { region: names.cluster(top.cluster), leads: joinList(leads.length ? leads : [t('market.measure.demand')]), win: p0(sc.sensitivity.winSharePct[top.cluster] ?? 0), runs: num(sc.sensitivity.runs), equal })}
    >
      <TableCard>
        <table className="w-full">
          <thead className="border-b border-ink-100 dark:border-ink-800">
            <tr>
              <th className={th}>{t('market.score.col.region')}</th>
              <th className={thn}>{t('market.score.col.score')}</th>
              <th className={thn}>{t('market.score.col.orders')}</th>
              <th className={cn(thn, 'hidden md:table-cell')}>{t('market.score.col.normal')}</th>
              <th className={cn(thn, 'hidden md:table-cell')}>{t('market.score.col.campaign')}</th>
              <th className={thn}>{t('market.score.col.delivered')}</th>
              <th className={cn(thn, 'hidden sm:table-cell')}>{t('market.score.col.days')}</th>
              <th className={cn(thn, 'hidden lg:table-cell')}>{t('market.score.col.stuck')}</th>
              <th className={cn(thn, 'hidden lg:table-cell')}>{t('market.score.col.ease')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
            {rows.map((r, i) => {
              const c = byKey.get(r.cluster)!;
              const win = sc.sensitivity.winSharePct[r.cluster];
              return (
                <tr key={r.cluster} className={cn(i === 0 && 'bg-turtle-50/70 dark:bg-turtle-950/40')}>
                  <td className={td}>
                    <span className="font-semibold">{names.cluster(r.cluster)}</span>
                    {win ? <span className="block text-xs text-ink-500">{t('market.score.winShare', { pct: p0(win) })}</span> : null}
                  </td>
                  <td className={tdn}>
                    <span className="inline-flex items-center justify-end gap-2">
                      <span className={cn('hidden h-2 rounded-full sm:inline-block', i === 0 ? 'bg-turtle-600' : 'bg-ink-300 dark:bg-ink-600')} style={{ width: `${r.score * 0.7}px` }} />
                      <b>{num(r.score)}</b>
                    </span>
                  </td>
                  <td className={tdn}>{num(c.n)}</td>
                  <td className={cn(tdn, 'hidden md:table-cell')}>{dec(c.normalDay)}</td>
                  <td className={cn(tdn, 'hidden md:table-cell')}>{num(Math.round(c.campaignAvg))}</td>
                  <td className={tdn} style={{ color: (c.successPct ?? 0) < 50 ? '#d03b3b' : undefined }}>{p0(c.successPct)}%</td>
                  <td className={cn(tdn, 'hidden sm:table-cell')}>{dec(c.leadMedian)}</td>
                  <td className={cn(tdn, 'hidden lg:table-cell')}>{num(c.late)}</td>
                  <td className={cn(tdn, 'hidden lg:table-cell')}>{dec(r.raw.ease, 1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableCard>
      <p className="mt-3 text-sm text-ink-500">{t('market.score.weights', { list: weights })}</p>
    </Section>
  );
}

// ---------------------------------------------------------------- region areas

export function RegionAreas({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const names = useNames(s);
  const rec = s.recommendation;
  if (!rec) return null;
  const rows = rec.areas.map((a) => ({ ...a, m: names.areas.get(a.key)! })).filter((r) => r.m).sort((a, b) => b.m.n - a.m.n);
  const fee = new Map(rec.feesByArea.map((f) => [f.key, f.feeCents]));
  // The biggest area that already works vs. the biggest ones that fail most.
  const known = rows.filter((r) => r.m.successPct != null && r.m.n >= 20);
  const best = known.find((r) => (r.m.successPct ?? 0) >= 55) ?? [...known].sort((a, b) => (b.m.successPct ?? 0) - (a.m.successPct ?? 0))[0];
  const worst = known.filter((r) => r !== best && (r.m.successPct ?? 100) < 50).slice(0, 3);
  const wp = worst.map((w) => w.m.successPct ?? 0);
  return (
    <Section
      id="region"
      title={t('market.region.title')}
      lede={best && worst.length ? t('market.region.lede', { best: names.area(best.key), bestPct: p0(best.m.successPct), worst: joinList(worst.map((w) => names.area(w.key))), worstPct: Math.round(Math.min(...wp)) === Math.round(Math.max(...wp)) ? p0(wp[0]) : `${p0(Math.min(...wp))}–${p0(Math.max(...wp))}` }) : undefined}
    >
      <TableCard>
        <table className="w-full">
          <thead className="border-b border-ink-100 dark:border-ink-800">
            <tr>
              <th className={th}>{t('market.region.col.area')}</th>
              <th className={th}>{t('market.region.col.phase')}</th>
              <th className={thn}>{t('market.score.col.orders')}</th>
              <th className={cn(thn, 'hidden md:table-cell')}>{t('market.score.col.normal')}</th>
              <th className={thn}>{t('market.score.col.delivered')}</th>
              <th className={cn(thn, 'hidden sm:table-cell')}>{t('market.score.col.days')}</th>
              <th className={cn(thn, 'hidden md:table-cell')}>{t('market.region.col.in2')}</th>
              <th className={thn}>{t('market.score.col.stuck')}</th>
              <th className={cn(thn, 'hidden lg:table-cell')}>{t('market.region.col.fee')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
            {rows.map((r) => (
              <tr key={r.key}>
                <td className={td}><span className="font-semibold">{names.area(r.key)}</span></td>
                <td className={td}>
                  <span className={cn('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold', r.phase === '1a' ? 'bg-turtle-700 text-lime-300' : 'bg-lime-100 text-lime-900 dark:bg-lime-900/40 dark:text-lime-200')}>
                    <span className="sm:hidden">{r.phase}</span><span className="hidden sm:inline">{t(`market.phase.${r.phase}`)}</span>
                  </span>
                </td>
                <td className={tdn}>{num(r.m.n)}</td>
                <td className={cn(tdn, 'hidden md:table-cell')}>{dec(r.m.normalDay)}</td>
                <td className={tdn} style={{ color: (r.m.successPct ?? 100) < 50 ? '#d03b3b' : undefined }}>{r.m.successPct == null ? '–' : `${p0(r.m.successPct)}%`}</td>
                <td className={cn(tdn, 'hidden sm:table-cell')}>{dec(r.m.leadMedian)}</td>
                <td className={cn(tdn, 'hidden md:table-cell')}>{r.m.within2Pct == null ? '–' : `${p0(r.m.within2Pct)}%`}</td>
                <td className={tdn}>{num(r.m.late)}</td>
                <td className={cn(tdn, 'hidden lg:table-cell')}>{egp(fee.get(r.key) ?? r.m.feeCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>
    </Section>
  );
}

// ---------------------------------------------------------------- plan (sizing, targets, the three plan phases)

const PLAN_PHASES: TaskPhase[] = ['WEEKS_1_2', 'WEEKS_3_6', 'WEEKS_7_12'];
const STATUS_ICON = { TODO: Circle, DOING: CircleDot, DONE: CheckCircle2 } as const;

export function Plan({ s, tasks }: { s: MarketSummary; tasks: LaunchTask[] }) {
  const { t } = useI18n();
  const names = useNames(s);
  const text = useTaskText(s);
  const rec = s.recommendation;
  const [drops, setDrops] = useState(rec?.sizing.dropsPerHero ?? 25);
  if (!rec) return null;
  const sz = rec.sizing;
  const d = Math.max(5, Math.min(200, drops || 25));
  const fullTime = Math.max(2, Math.ceil(sz.normalDay / d));
  const freelancers = Math.max(0, Math.ceil(sz.campaignMax / d) - fullTime);
  const base = s.period.baseMonth ? monthName(s.period.baseMonth) : '';
  const region = names.cluster(rec.cluster);
  const tg = (k: string) => rec.targets.find((x) => x.key === k);
  const fmtT = (k: string, v: number | null) => {
    if (k === 'remittance') return v == null ? t('market.target.notTracked') : t('market.target.within24');
    if (v == null) return '—';
    if (k === 'leadMedian') return dec(v);
    if (k === 'overdue') return num(v);
    return `${p0(v)}%`;
  };
  return (
    <Section id="plan" title={t('market.plan.title')} lede={t('market.plan.lede', { normal: num(Math.round(sz.normalDay)), avg: num(Math.round(sz.campaignAvg)), max: num(sz.campaignMax) })}>
      <Figs
        items={[
          { v: num(sz.orders), l: t('market.size.orders', { pct: p0(sz.sharePct) }) },
          { v: t('market.fig.perDay', { n: num(Math.round(sz.normalDay)) }), l: t('market.size.normal', { month: base }) },
          { v: t('market.fig.perDay', { n: num(Math.round(sz.campaignAvg)) }), l: t('market.size.campaign') },
          { v: <span className="ltr">{num(fullTime)} + {num(freelancers)}</span>, l: t('market.size.heroes'), tone: 'lime' },
          { v: egp(sz.baseMonthFeesCents), l: t('market.size.fees', { month: base }) },
        ]}
      />
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-ink-600 dark:text-ink-300">
        <label htmlFor="mk-drops">{t('market.size.drops')}</label>
        <div className="w-24"><Input id="mk-drops" type="number" min={5} max={200} value={drops} onChange={(e) => setDrops(Number(e.target.value))} /></div>
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        {PLAN_PHASES.map((p) => (
          <Card key={p}>
            <h3 className="font-semibold text-ink-900 dark:text-white">{t(`market.board.phase.${p}`)}</h3>
            <ul className="mt-3 space-y-2.5">
              {tasks.filter((x) => x.phase === p).map((task) => {
                const Icon = STATUS_ICON[task.status];
                return (
                  <li key={task.id} className="flex gap-2 text-sm leading-snug text-ink-700 dark:text-ink-200">
                    <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', task.status === 'DONE' ? 'text-turtle-600' : task.status === 'DOING' ? 'text-violet-600' : 'text-ink-300')} aria-label={t(`market.board.status.${task.status}`)} />
                    <span>{text(task).title}</span>
                  </li>
                );
              })}
            </ul>
          </Card>
        ))}
      </div>
      <h3 className="mb-3 mt-8 font-semibold text-ink-900 dark:text-white">{t('market.targets.title', { region })}</h3>
      <TableCard>
        <table className="w-full">
          <thead className="border-b border-ink-100 dark:border-ink-800">
            <tr>
              <th className={th}>{t('market.targets.col.measure')}</th>
              <th className={thn}>{t('market.targets.col.today')}</th>
              <th className={thn}>{t('market.targets.col.day30')}</th>
              <th className={thn}>{t('market.targets.col.day90')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
            {(['success', 'within2', 'leadMedian', 'overdue', 'cancelled', 'prepaid', 'remittance'] as const).map((k) => {
              const r = tg(k);
              if (!r) return null;
              return (
                <tr key={k}>
                  <td className={cn(td, 'min-w-[11rem]')}>{t(`market.target.${k}`)}</td>
                  <td className={tdn}>{fmtT(k, r.today)}</td>
                  <td className={tdn}>{fmtT(k, r.day30)}</td>
                  <td className={cn(tdn, 'font-bold')}>{fmtT(k, r.day90)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableCard>
    </Section>
  );
}

// ---------------------------------------------------------------- set up in GoTurtle

export function Setup({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const names = useNames(s);
  const rec = s.recommendation;
  if (!rec) return null;
  // Fees rounded to EGP 5, grouped: "EGP 75 in A and B, EGP 80 in C".
  const groups = new Map<number, string[]>();
  for (const f of rec.feesByArea) {
    if (!(f.feeCents > 0)) continue;
    const egp5 = Math.round(f.feeCents / 500) * 5;
    groups.set(egp5, [...(groups.get(egp5) ?? []), names.area(f.key)]);
  }
  const fees = joinList([...groups.entries()].sort((a, b) => a[0] - b[0]).map(([v, areas]) => t('market.setup.feeIn', { fee: egp(v * 100), areas: joinList(areas) })));
  const items = [
    { k: 'network', to: '/ops/network', body: t('market.setup.networkBody', { code: rec.proposedHub.code, area: names.area(rec.anchorArea), zones: rec.networkZones.join(', ') || '—' }) },
    { k: 'pricing', to: '/ops/pricing', body: t('market.setup.pricingBody', { list: fees }) },
    { k: 'promises', to: '/ops/network', body: t('market.setup.promisesBody', { core: joinList(regionAreaNames(s, names.area, '1a')), satellites: joinList(regionAreaNames(s, names.area, '1b')) }) },
    { k: 'forecast', to: '/ops/forecast', body: t('market.setup.forecastBody', { avg: num(Math.round(rec.sizing.campaignAvg)), max: num(rec.sizing.campaignMax) }) },
    { k: 'integrity', to: '/ops/integrity', body: t('market.setup.integrityBody') },
    { k: 'brand', to: '/ops/brands', body: t('market.setup.brandBody') },
  ];
  return (
    <Section id="setup" title={t('market.setup.title')}>
      <div className="grid gap-3 md:grid-cols-2">
        {items.map((it) => (
          <Card key={it.k} className="flex items-start justify-between gap-3">
            <p className="min-w-0 text-sm leading-relaxed text-ink-700 dark:text-ink-200">
              <b className="text-ink-900 dark:text-white">{t(`market.setup.${it.k}`)}:</b> <span className="break-words">{it.body}</span>
            </p>
            <Link to={it.to} className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-sm font-medium text-turtle-700 hover:bg-turtle-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500 dark:text-turtle-300 dark:hover:bg-turtle-950">
              {t('market.setup.open')}<ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </Card>
        ))}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- after region 1

export function NextRegions({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const names = useNames(s);
  const rec = s.recommendation;
  if (!rec?.next.length) return null;
  return (
    <Section id="next" title={t('market.next.title')}>
      <div className="grid gap-3 md:grid-cols-2">
        {rec.next.map((n) => {
          const c = names.clusters.get(n.cluster);
          if (!c) return null;
          const p = Object.fromEntries(Object.entries(n.params).map(([k, v]) => [k, k === 'days' || k === 'normal' || k === 'normalDay' ? dd(v) : num(v)]));
          return (
            <Card key={n.cluster}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="font-semibold text-ink-900 dark:text-white">{names.cluster(n.cluster)}</h3>
                <Badge tone={n.stage === 'phase2' ? 'success' : n.stage === 'phase3' ? 'info' : 'neutral'}>{t(`market.next.stage.${n.stage}`)}</Badge>
              </div>
              <p className="mt-1 text-xs text-ink-500">{t('market.next.stats', { n: num(c.n), pct: p0(c.successPct), days: dec(c.leadMedian), late: num(c.late) })}</p>
              <p className="mt-2 text-sm leading-relaxed text-ink-700 dark:text-ink-200">{t(`market.next.reason.${n.reason}`, { ...p, normal: p.normalDay ?? '' })}</p>
            </Card>
          );
        })}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- all areas

export function AllAreas({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const names = useNames(s);
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const base = s.period.baseMonth ? monthName(s.period.baseMonth, { month: 'short' }) : '';
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return [...s.areas]
      .filter((a) => !term || a.nameEn.toLowerCase().includes(term) || a.nameAr.includes(term) || names.cluster(a.cluster).toLowerCase().includes(term))
      .sort((a, b) => b.n - a.n);
  }, [s.areas, q, names]);
  const shown = all || q ? rows : rows.slice(0, 15);
  return (
    <Section
      id="areas"
      title={t('market.all.title')}
      actions={<Input aria-label={t('market.all.filter')} placeholder={t('market.all.filter')} value={q} onChange={(e) => setQ(e.target.value)} leading={<Search className="h-4 w-4" />} className="w-full sm:w-56" />}
    >
      <TableCard>
        <table className="w-full">
          <thead className="border-b border-ink-100 dark:border-ink-800">
            <tr>
              <th className={th}>{t('market.region.col.area')}</th>
              <th className={thn}>{t('market.score.col.orders')}</th>
              <th className={cn(thn, 'hidden md:table-cell')}>{t('market.all.col.base', { month: base })}</th>
              <th className={thn}>{t('market.score.col.delivered')}</th>
              <th className={cn(thn, 'hidden md:table-cell')}>{t('market.all.col.cancelled')}</th>
              <th className={cn(thn, 'hidden sm:table-cell')}>{t('market.score.col.days')}</th>
              <th className={thn}>{t('market.score.col.stuck')}</th>
              <th className={cn(thn, 'hidden lg:table-cell')}>{t('market.region.col.fee')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
            {shown.map((a) => (
              <tr key={a.key}>
                <td className={td}>
                  <span className="inline-flex items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: successColor(a.successPct) }} />
                    <span className="font-medium">{names.area(a.key)}</span>
                  </span>
                  <span className="block ps-4 text-xs text-ink-500">{names.cluster(a.cluster)}</span>
                </td>
                <td className={tdn}>{num(a.n)}</td>
                <td className={cn(tdn, 'hidden md:table-cell')}>{num(a.baseMonth)}</td>
                <td className={tdn}>{a.successPct == null ? '–' : `${p0(a.successPct)}%`}</td>
                <td className={cn(tdn, 'hidden md:table-cell')}>{p0(a.cancelledPct)}%</td>
                <td className={cn(tdn, 'hidden sm:table-cell')}>{a.leadMedian == null ? '–' : dec(a.leadMedian)}</td>
                <td className={tdn}>{num(a.late)}</td>
                <td className={cn(tdn, 'hidden lg:table-cell')}>{egp(a.feeCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>
      {!q && rows.length > 15 && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-3 text-sm font-medium text-turtle-700 hover:underline dark:text-turtle-300">
          {all ? t('market.all.showLess') : t('market.all.showAll', { n: num(rows.length) })}
        </button>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- method

export function Method({ s }: { s: MarketSummary }) {
  const { t } = useI18n();
  const c = s.classification;
  const gc = c.given + c.dictionary + c.notes + c.network + c.unknown;
  const placed = gc ? 100 - c.unknownSharePct : 100;
  const channels = joinList(s.channels.slice(0, 4).map((ch) => `${ch.label} ${num(ch.n)}`));
  return (
    <Section id="method" title={t('market.method.title')}>
      <Card>
        <ul className="list-disc space-y-2 ps-5 text-sm leading-relaxed text-ink-600 dark:text-ink-300">
          <li>{t('market.method.source', { n: num(s.totals.n), from: dayName(s.period.start, { day: 'numeric', month: 'long' }), to: dayName(s.period.end, { day: 'numeric', month: 'long', year: 'numeric' }), channels: channels || s.source.fileName })}</li>
          <li>{t('market.method.areas', { placed: dec(placed) })}</li>
          <li>{t('market.method.success')}</li>
          <li>{t('market.method.campaign', { n: num(s.campaign.threshold), days: num(s.campaign.days) })}</li>
          <li>{t('market.method.couriers')}</li>
          <li>{t('market.method.sizing', { drops: num(s.options.dropsPerHero) })}</li>
          <li>{t('market.method.score', { runs: num(s.scorecard.sensitivity.runs) })}</li>
          {s.source.skipped > 0 && <li>{t('market.method.skipped', { n: num(s.source.skipped) })}</li>}
        </ul>
      </Card>
    </Section>
  );
}
