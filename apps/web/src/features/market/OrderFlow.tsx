import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Card } from '@/components/ui';
import { num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useI18n } from '@/i18n';
import { dd, dec, egp, p0 } from './shared';
import type { FlowKey, FlowNode, MarketSummary } from './types';

const COLORS: Partial<Record<FlowKey, string>> = {
  placed: '#40485d',
  confirmed: '#00804C',
  pending: '#f5930b',
  cancelled: '#8791a8',
  delivered: '#0d9458',
  onTime: '#3987e5',
};
const STUCK = '#d03b3b';
const color = (n: FlowNode) => (n.stuck ? STUCK : COLORS[n.key] ?? '#677189');

/** Which rescue action a stuck stage maps to. */
const STUCK_POSITION: Partial<Record<FlowKey, 'RTW' | 'OFD' | 'FAILED' | 'UNASSIGNED'>> = {
  backInWarehouse: 'RTW', outForDelivery: 'OFD', failedWithCourier: 'FAILED', neverAssigned: 'UNASSIGNED',
};

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new ResizeObserver(() => setW(el.clientWidth));
    obs.observe(el);
    setW(el.clientWidth);
    return () => obs.disconnect();
  }, []);
  return [ref, w] as const;
}

interface Placed { node: FlowNode; col: number; x: number; y: number; h: number; ly: number }

/** Sankey-style order flow: placed → (waiting / confirmed / cancelled) → state today. Stuck stages in red. */
export function OrderFlow({ s }: { s: MarketSummary }) {
  const { t, dir } = useI18n();
  const [ref, W] = useWidth<HTMLDivElement>();
  const [sel, setSel] = useState<FlowKey | null>('outForDelivery');
  const nodes = useMemo(() => new Map(s.flow.nodes.map((n) => [n.key, n])), [s.flow.nodes]);
  const total = nodes.get('placed')?.n ?? s.totals.n;

  const narrow = W > 0 && W < 600;
  const H = narrow ? 300 : 380;
  const nodeW = narrow ? 10 : 14;
  const labelW = narrow ? 58 : 210;
  const gap = narrow ? 5 : 8;

  const layout = useMemo(() => {
    if (!W) return null;
    const col1 = s.flow.links.filter((l) => l.from === 'placed' && l.n > 0).map((l) => l.to);
    const col2 = s.flow.links.filter((l) => l.from === 'confirmed' && l.n > 0).map((l) => l.to);
    const cols: FlowKey[][] = [['placed'], col1, col2];
    const sum = (keys: FlowKey[]) => keys.reduce((a, k) => a + (nodes.get(k)?.n ?? 0), 0);
    const k = Math.min(...cols.map((c) => (H - (c.length - 1) * gap) / Math.max(1, sum(c))));
    const xs = [narrow ? 44 : 0, Math.round(W * (narrow ? 0.4 : 0.34)), W - nodeW - labelW];
    const placed = new Map<FlowKey, Placed>();
    cols.forEach((keys, ci) => {
      const height = sum(keys) * k + (keys.length - 1) * gap;
      let y = (H - height) / 2;
      for (const key of keys) {
        const node = nodes.get(key);
        if (!node) continue;
        const h = Math.max(2, node.n * k);
        placed.set(key, { node, col: ci, x: xs[ci], y, h, ly: y + h / 2 });
        y += h + gap;
      }
    });
    // Labels never overlap: push each one below the previous, then pull the column back inside.
    const minGap = narrow ? 16 : 30;
    for (let ci = 0; ci < cols.length; ci++) {
      const col = [...placed.values()].filter((p) => p.col === ci).sort((a, b) => a.y - b.y);
      for (let i = 1; i < col.length; i++) col[i].ly = Math.max(col[i].ly, col[i - 1].ly + minGap);
      const over = col.length ? col[col.length - 1].ly - (H - 10) : 0;
      if (over > 0) {
        col[col.length - 1].ly -= over;
        for (let i = col.length - 2; i >= 0; i--) col[i].ly = Math.min(col[i].ly, col[i + 1].ly - minGap);
      }
    }
    // Ribbons, stacked at both ends.
    const outOff = new Map<FlowKey, number>();
    const ribbons = s.flow.links
      .filter((l) => l.n > 0 && placed.has(l.from) && placed.has(l.to))
      .map((l) => {
        const a = placed.get(l.from)!;
        const b = placed.get(l.to)!;
        const w = l.n * k;
        const sy = a.y + (outOff.get(l.from) ?? 0);
        outOff.set(l.from, (outOff.get(l.from) ?? 0) + w);
        return { l, a, b, w, sy, ty: b.y };
      });
    return { placed, ribbons };
  }, [W, H, gap, labelW, nodeW, narrow, nodes, s.flow.links]);

  const X = (x: number, w = 0) => (dir === 'rtl' ? W - x - w : x);
  const labelAnchor = (after: boolean) => ((dir === 'rtl') !== after ? 'start' : 'end');
  const selected = sel ? nodes.get(sel) : null;
  const pick = (k: FlowKey) => setSel(k);
  const onKey = (k: FlowKey) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(k);
    }
  };

  const actionText = (n: FlowNode) => {
    const pos = STUCK_POSITION[n.key];
    if (pos) return t(`market.posAct.${pos}`, { days: dd(n.medianDays ?? 0) });
    return t(`market.flowAct.${n.key}`);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
      <Card padded={false} className="min-w-0 p-3 sm:p-5">
        <div ref={ref} className="w-full [--flow-halo:#ffffff] dark:[--flow-halo:#161c2d]">
          {layout && (
            <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('market.flow.title')} style={{ direction: 'ltr' }} className="block overflow-visible">
              {layout.ribbons.map(({ l, a, b, w, sy, ty }) => {
                const x0 = a.x + nodeW;
                const x1 = b.x;
                const mx = (x0 + x1) / 2;
                const p = (x: number) => X(x);
                const d = `M${p(x0)},${sy} C${p(mx)},${sy} ${p(mx)},${ty} ${p(x1)},${ty} L${p(x1)},${ty + w} C${p(mx)},${ty + w} ${p(mx)},${sy + w} ${p(x0)},${sy + w} Z`;
                const active = sel === l.to;
                return (
                  <path
                    key={`${l.from}-${l.to}`}
                    d={d}
                    fill={color(b.node)}
                    fillOpacity={active ? 0.55 : b.node.stuck ? 0.32 : 0.18}
                    className="cursor-pointer transition-[fill-opacity]"
                    onClick={() => pick(l.to)}
                  >
                    <title>{`${t(`market.flow.${l.from}`)} → ${t(`market.flow.${l.to}`)}: ${num(l.n)}`}</title>
                  </path>
                );
              })}
              {[...layout.placed.values()].map(({ node, col, x, y, h, ly }) => {
                const after = col !== 0 || !narrow;
                const lx = col === 0 && narrow ? X(x) + (dir === 'rtl' ? 6 : -6) : X(x, nodeW) + (dir === 'rtl' ? -6 : nodeW + 6);
                const anchor = col === 0 && narrow ? (dir === 'rtl' ? 'start' : 'end') : labelAnchor(after);
                const showName = !narrow || col === 1;
                const active = sel === node.key;
                return (
                  <g
                    key={node.key}
                    role="button"
                    tabIndex={0}
                    aria-pressed={active}
                    aria-label={`${t(`market.flow.${node.key}`)}: ${num(node.n)}${node.stuck ? ` · ${t('market.flow.stuck')}` : ''}`}
                    onClick={() => pick(node.key)}
                    onKeyDown={onKey(node.key)}
                    className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-[3px]"
                  >
                    <rect x={X(x, nodeW)} y={y} width={nodeW} height={h} rx={3} fill={color(node)} stroke={active ? '#DBE64C' : 'transparent'} strokeWidth={active ? 3 : 2} />
                    <text
                      x={lx}
                      y={ly}
                      dy={showName ? -2 : 4}
                      textAnchor={anchor}
                      className="fill-ink-900 text-[12px] font-semibold dark:fill-white"
                      style={{ paintOrder: 'stroke', stroke: 'var(--flow-halo)', strokeWidth: 4 }}
                    >
                      {showName && <tspan>{t(`market.flow.${node.key}`)}</tspan>}
                      {showName ? (
                        <tspan x={lx} dy={14} className={cn('text-[11px] font-medium', node.stuck ? 'fill-red-600 dark:fill-red-400' : 'fill-ink-500 dark:fill-ink-300')}>
                          {num(node.n)} · {p0((node.n / Math.max(1, total)) * 100)}%
                        </tspan>
                      ) : (
                        <tspan className={cn(node.stuck ? 'fill-red-600 dark:fill-red-400' : '')}>{num(node.n)}</tspan>
                      )}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label={t('market.flow.title')}>
          {s.flow.nodes.filter((n) => n.n > 0).map((n) => (
            <button
              key={n.key}
              type="button"
              onClick={() => pick(n.key)}
              aria-pressed={sel === n.key}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500',
                sel === n.key ? 'border-ink-900 bg-ink-900 text-white dark:border-white dark:bg-white dark:text-ink-900' : 'border-ink-200 text-ink-700 hover:bg-ink-50 dark:border-ink-700 dark:text-ink-200 dark:hover:bg-ink-800',
              )}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: color(n) }} />
              {t(`market.flow.${n.key}`)}
              <span className="ltr tabular-nums opacity-70">{num(n.n)}</span>
            </button>
          ))}
        </div>
      </Card>
      <Card className={cn('h-fit', selected?.stuck && 'border-red-200 dark:border-red-900')}>
        {selected ? (
          <div aria-live="polite">
            <div className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm" style={{ background: color(selected) }} />
              <h3 className="font-semibold text-ink-900 dark:text-white">{t(`market.flow.${selected.key}`)}</h3>
              {selected.stuck && <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-950 dark:text-red-300"><AlertTriangle className="h-3 w-3" />{t('market.flow.stuck')}</span>}
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-xs text-ink-500">{t('market.flow.count')}</dt><dd className="ltr text-start text-xl font-bold tabular-nums text-ink-900 dark:text-white">{num(selected.n)}</dd></div>
              <div><dt className="text-xs text-ink-500">{t('market.flow.share')}</dt><dd className="ltr text-start text-xl font-bold tabular-nums text-ink-900 dark:text-white">{p0((selected.n / Math.max(1, total)) * 100)}%</dd></div>
              <div><dt className="text-xs text-ink-500">{t('market.flow.value')}</dt><dd className="ltr text-start font-semibold tabular-nums text-ink-900 dark:text-white">{egp(selected.valueCents)}</dd></div>
              <div><dt className="text-xs text-ink-500">{t('market.flow.median')}</dt><dd className="ltr text-start font-semibold tabular-nums text-ink-900 dark:text-white">{selected.medianDays == null ? '—' : dec(selected.medianDays)}</dd></div>
            </dl>
            <p className="mt-4 text-xs font-semibold text-ink-500">{t('market.flow.action')}</p>
            <p className="mt-1 text-sm leading-relaxed text-ink-700 dark:text-ink-200">{actionText(selected)}</p>
          </div>
        ) : (
          <p className="text-sm text-ink-500">{t('market.flow.pick')}</p>
        )}
      </Card>
    </div>
  );
}
