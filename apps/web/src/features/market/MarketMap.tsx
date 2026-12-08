import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleMarker, MapContainer, Marker, Polygon, Polyline, TileLayer, Tooltip, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Layers, MapPin, Network as NetworkIcon, Flame, X } from 'lucide-react';
import { Badge, Button, Card } from '@/components/ui';
import { pinIcon, TILE_ATTRIBUTION, TILE_URL } from '@/components/ui/Map';
import { Segmented, useMediaQuery } from '@/portals/ops/components/opsa/ui';
import { useHubs, useZones } from '@/portals/ops/components/opsa/lookups';
import { useAuth } from '@/lib/auth';
import { num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useI18n } from '@/i18n';
import { HeatLayer, spreadPoints } from './heat';
import { dec, egp, p0, successColor, useNames } from './shared';
import type { AreaSummary, MarketSummary } from './types';

type LayerKey = 'heat' | 'areas' | 'network';
type HeatMetric = 'orders' | 'overdue' | 'failed' | 'cash';

const LIME = '#DBE64C';
const GREEN = '#006a3f';

function heatValue(a: AreaSummary, m: HeatMetric) {
  if (m === 'orders') return a.n;
  if (m === 'overdue') return a.late;
  if (m === 'cash') return a.lateCashCents / 100;
  // Failed share, weighted by the parcels behind it so a one-order area does not glow.
  const finished = a.delivered + a.cancelled + a.backInWarehouse;
  return a.successPct == null || finished < 5 ? 0 : (100 - a.successPct) * Math.sqrt(finished);
}

function Heat({ points }: { points: Array<[number, number, number]> }) {
  const map = useMap();
  const [layer] = useState(() => new HeatLayer([]));
  useEffect(() => {
    layer.addTo(map);
    return () => {
      layer.remove();
    };
  }, [layer, map]);
  useEffect(() => {
    layer.setPoints(points);
  }, [layer, points]);
  return null;
}

function Fit({ bounds, fitKey }: { bounds: L.LatLngBounds | null; fitKey: string }) {
  const map = useMap();
  useEffect(() => {
    if (!bounds?.isValid()) return;
    // Fit once the container has its real size (the map mounts inside a lazy chunk).
    let done = false;
    const fit = () => {
      if (done) return;
      const size = map.getSize();
      if (size.x < 50 || size.y < 50) return;
      map.invalidateSize();
      map.fitBounds(bounds, { padding: [16, 16], maxZoom: 12 });
      done = true;
    };
    fit();
    const obs = new ResizeObserver(fit);
    obs.observe(map.getContainer());
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);
  return null;
}

function AutoResize() {
  const map = useMap();
  useEffect(() => {
    const obs = new ResizeObserver(() => map.invalidateSize());
    obs.observe(map.getContainer());
    return () => obs.disconnect();
  }, [map]);
  return null;
}

/** An ellipse around the region's areas, as a polygon. */
function regionOutline(points: Array<[number, number]>): Array<[number, number]> {
  if (!points.length) return [];
  const lats = points.map((p) => p[0]);
  const lngs = points.map((p) => p[1]);
  const cy = (Math.min(...lats) + Math.max(...lats)) / 2;
  const cx = (Math.min(...lngs) + Math.max(...lngs)) / 2;
  const ry = (Math.max(...lats) - Math.min(...lats)) / 2 + 0.035;
  const rx = (Math.max(...lngs) - Math.min(...lngs)) / 2 + 0.04;
  return Array.from({ length: 64 }, (_, i) => {
    const a = (i / 64) * Math.PI * 2;
    return [cy + Math.sin(a) * ry, cx + Math.cos(a) * rx] as [number, number];
  });
}

const proposedIcon = (code: string) =>
  L.divIcon({
    className: 'gt-pin',
    html: `<svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><rect x="3" y="3" width="28" height="28" rx="8" fill="${GREEN}" stroke="${LIME}" stroke-width="2.5" stroke-dasharray="4 3"/><g transform="translate(8 8) scale(.75)" fill="none" stroke="${LIME}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-6 9 6v11H3zM9 20v-6h6v6"/></g></svg><span class="sr-only">${code.replace(/[<>&"]/g, '')}</span>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  });

export function MarketMap({ s }: { s: MarketSummary }) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const names = useNames(s);
  const wide = useMediaQuery('(min-width: 1024px)');
  const phone = !useMediaQuery('(min-width: 640px)');
  const [layer, setLayer] = useState<LayerKey>('heat');
  const [metric, setMetric] = useState<HeatMetric>('orders');
  const [selected, setSelected] = useState<string | null>(null);
  const canNetwork = can('network.read');
  const hubs = useHubs();
  const zones = useZones();

  const rec = s.recommendation;
  const regionKeys = useMemo(() => new Set(rec?.areas.map((a) => a.key) ?? []), [rec]);
  const phaseOf = useMemo(() => new Map(rec?.areas.map((a) => [a.key, a.phase]) ?? []), [rec]);
  const regionZones = useMemo(() => new Set(rec?.networkZones ?? []), [rec]);

  // The map shows Greater Cairo + Alexandria areas; the rest of Egypt is summarised under it.
  const mapAreas = useMemo(() => s.areas.filter((a) => a.kind !== 'unknown' && a.n > 0 && (a.kind === 'area' || a.cluster === 'alexandria')), [s.areas]);
  const cairoAreas = useMemo(() => mapAreas.filter((a) => a.kind === 'area' && a.cluster !== 'alexandria'), [mapAreas]);
  const outside = useMemo(() => s.areas.filter((a) => a.kind === 'governorate' && a.cluster !== 'alexandria'), [s.areas]);
  const bounds = useMemo(() => (cairoAreas.length ? L.latLngBounds(cairoAreas.map((a) => [a.lat, a.lng] as [number, number])) : null), [cairoAreas]);
  const maxN = Math.max(1, ...mapAreas.map((a) => a.n));
  const radius = (n: number) => Math.max(5, Math.sqrt(n / maxN) * (phone ? 26 : 38));

  const heatPoints = useMemo(
    () => spreadPoints(mapAreas.map((a) => ({ key: a.key, lat: a.lat, lng: a.lng, value: heatValue(a, metric), spreadKm: a.kind === 'governorate' ? 3 : 1.6 }))),
    [mapAreas, metric],
  );
  const outline = useMemo(() => regionOutline(s.areas.filter((a) => regionKeys.has(a.key)).map((a) => [a.lat, a.lng])), [s.areas, regionKeys]);
  const regionCluster = rec ? s.clusters.find((c) => c.key === rec.cluster) : null;

  const zoneRows = canNetwork ? zones.data ?? [] : [];
  const hubRows = canNetwork ? hubs.data ?? [] : [];
  const hubById = new Map(hubRows.map((h) => [h.id, h]));
  const sel = selected ? s.areas.find((a) => a.key === selected) ?? null : null;
  const selZone = sel?.networkZone ? zoneRows.find((z) => z.code === sel.networkZone) : null;

  const caption = layer === 'heat' ? t('market.map.heatCaption') : layer === 'areas' ? t('market.map.areasCaption') : t('market.map.networkCaption');

  const panel = sel && (
    <Card className="relative h-full" padded>
      <button type="button" onClick={() => setSelected(null)} className="absolute end-3 top-3 rounded-lg p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500 dark:hover:bg-ink-800" aria-label={t('market.panel.close')}>
        <X className="h-4 w-4" />
      </button>
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">{t('market.panel.title')}</p>
      <h3 className="mt-0.5 pe-8 font-display text-lg font-bold text-ink-900 dark:text-white">{names.area(sel.key)}</h3>
      <p className="text-sm text-ink-500">{t('market.panel.cluster')}: {names.cluster(sel.cluster)}</p>
      {phaseOf.get(sel.key) && <Badge tone="success" className="mt-2">{t(`market.phase.${phaseOf.get(sel.key)}`)}</Badge>}
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        {[
          [t('market.score.col.orders'), num(sel.n)],
          [t('market.score.col.delivered'), sel.successPct == null ? '—' : `${p0(sel.successPct)}%`],
          [t('market.all.col.cancelled'), `${p0(sel.cancelledPct)}%`],
          [t('market.score.col.days'), dec(sel.leadMedian)],
          [t('market.region.col.in2'), sel.within2Pct == null ? '—' : `${p0(sel.within2Pct)}%`],
          [t('market.score.col.stuck'), num(sel.late)],
          [t('market.map.metric.cash'), egp(sel.lateCashCents)],
          [t('market.region.col.fee'), egp(sel.feeCents)],
        ].map(([k, v]) => (
          <div key={String(k)}>
            <dt className="text-xs text-ink-500">{k}</dt>
            <dd className="ltr text-start font-semibold tabular-nums text-ink-900 dark:text-white">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 rounded-xl bg-ink-50 p-3 text-sm dark:bg-ink-800/60">
        <p className="text-xs font-semibold text-ink-500">{t('market.panel.zone')}</p>
        {sel.networkZone ? (
          <p className="mt-0.5 font-medium text-ink-900 dark:text-white">
            <span className="ltr font-mono text-[13px]">{sel.networkZone}</span>
            {selZone && <span className="text-ink-500"> · {locale === 'ar' ? selZone.nameAr : selZone.nameEn} · {t('market.map.zoneTip', { zone: selZone.hub?.code ?? '—', tier: selZone.tier, sla: num(selZone.slaHours) })}</span>}
          </p>
        ) : (
          <p className="mt-0.5 text-ink-600 dark:text-ink-300">{t('market.panel.noZone')}</p>
        )}
      </div>
      <div className="mt-3 text-sm">
        <p className="text-xs font-semibold text-ink-500">{t('market.panel.actions')}</p>
        <ul className="mt-1 list-disc space-y-1 ps-5 text-ink-700 dark:text-ink-200">
          {phaseOf.get(sel.key) === '1a' && <li>{t('market.panel.act.region1a')}</li>}
          {phaseOf.get(sel.key) === '1b' && <li>{t('market.panel.act.region1b')}</li>}
          {sel.late > 0 && <li>{t('market.panel.act.rescue', { n: num(sel.late) })}</li>}
          {sel.kind === 'unknown' && <li>{t('market.panel.act.unknown')}</li>}
          {!phaseOf.get(sel.key) && sel.kind !== 'unknown' && <li>{t('market.panel.act.later')}</li>}
        </ul>
      </div>
      {sel.networkZone && canNetwork && (
        <Link to={`/ops/network?q=${encodeURIComponent(sel.networkZone)}`} className="mt-4 inline-flex">
          <Button variant="outline" size="sm" icon={<NetworkIcon className="h-4 w-4" />}>{t('market.panel.openZone')}</Button>
        </Link>
      )}
    </Card>
  );

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented<LayerKey>
          value={layer}
          onChange={setLayer}
          options={[
            { value: 'heat', label: <><Flame className="h-4 w-4" />{t('market.map.layer.heat')}</> },
            { value: 'areas', label: <><MapPin className="h-4 w-4" />{t('market.map.layer.areas')}</> },
            { value: 'network', label: <><Layers className="h-4 w-4" />{t('market.map.layer.network')}</> },
          ]}
        />
        {layer === 'heat' && (
          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden text-xs font-medium text-ink-500 sm:inline">{t('market.map.metric')}</span>
            <Segmented<HeatMetric>
              size="sm"
              value={metric}
              onChange={setMetric}
              options={(['orders', 'overdue', 'failed', 'cash'] as const).map((m) => ({ value: m, label: t(`market.map.metric.${m}`) }))}
            />
          </div>
        )}
      </div>
      <div className={cn('grid gap-4', sel && wide && 'lg:grid-cols-[minmax(0,1fr)_320px]')}>
        <div className="relative isolate min-w-0 overflow-hidden rounded-2xl border border-ink-100 dark:border-ink-800" style={{ height: phone ? 380 : 520 }}>
          <MapContainer center={[30.05, 31.3]} zoom={10} zoomSnap={0.25} scrollWheelZoom={false} className="h-full w-full" attributionControl>
            <TileLayer attribution={TILE_ATTRIBUTION} url={TILE_URL} maxZoom={18} />
            {outline.length > 0 && (
              <Polygon positions={outline} pathOptions={{ color: layer === 'heat' ? GREEN : LIME, weight: 2, dashArray: '8 8', fillColor: LIME, fillOpacity: layer === 'heat' ? 0 : 0.07 }} interactive={false} />
            )}
            {layer === 'heat' && <Heat points={heatPoints} />}
            {layer === 'areas' &&
              [...mapAreas].sort((a, b) => b.n - a.n).map((a) => {
                const inRegion = regionKeys.has(a.key);
                const r = radius(a.n);
                return (
                  <CircleMarker
                    key={a.key}
                    center={[a.lat, a.lng]}
                    radius={r}
                    pathOptions={{
                      color: inRegion ? LIME : '#ffffff',
                      weight: inRegion ? 3.5 : selected === a.key ? 3 : 1.5,
                      fillColor: successColor(a.successPct),
                      fillOpacity: 0.78,
                    }}
                    eventHandlers={{ click: () => setSelected(a.key), keypress: () => setSelected(a.key) }}
                  >
                    <Tooltip direction="top" offset={[0, -r]}>
                      <span className="font-semibold">{names.area(a.key)}</span> · <span className="ltr">{num(a.n)} · {a.successPct == null ? '—' : `${p0(a.successPct)}%`}</span>
                    </Tooltip>
                  </CircleMarker>
                );
              })}
            {layer === 'network' && (
              <>
                {zoneRows.map((z) => {
                  const hub = z.hub ? hubById.get(z.hub.id) : null;
                  const inRegion = regionZones.has(z.code);
                  return (
                    <span key={z.id}>
                      {hub && <Polyline positions={[[hub.lat, hub.lng], [z.centerLat, z.centerLng]]} pathOptions={{ color: inRegion ? GREEN : '#677189', weight: inRegion ? 2.5 : 1.2, opacity: 0.75 }} interactive={false} />}
                      <CircleMarker center={[z.centerLat, z.centerLng]} radius={inRegion ? 9 : 6} pathOptions={{ color: inRegion ? GREEN : '#40485d', weight: 2, fillColor: inRegion ? LIME : z.tier === 'A' ? '#6bc897' : z.tier === 'B' ? '#9ec5f4' : '#d6dae3', fillOpacity: 0.95 }}>
                        <Tooltip direction="top" offset={[0, -8]}>
                          <span className="font-semibold">{locale === 'ar' ? z.nameAr : z.nameEn}</span> · <span className="ltr">{z.code}</span><br />
                          {t('market.map.zoneTip', { zone: z.hub?.code ?? '—', tier: z.tier, sla: num(z.slaHours) })}
                        </Tooltip>
                      </CircleMarker>
                    </span>
                  );
                })}
                {hubRows.map((h) => (
                  <Marker key={h.id} position={[h.lat, h.lng]} icon={pinIcon('hub')} zIndexOffset={300}>
                    <Tooltip direction="top" offset={[0, -14]}><span className="font-semibold">{locale === 'ar' ? h.nameAr ?? h.name : h.name}</span> · <span className="ltr">{h.code}</span></Tooltip>
                  </Marker>
                ))}
                {rec && (
                  <>
                    {zoneRows.filter((z) => regionZones.has(z.code)).map((z) => (
                      <Polyline key={`p-${z.id}`} positions={[[rec.proposedHub.lat, rec.proposedHub.lng], [z.centerLat, z.centerLng]]} pathOptions={{ color: LIME, weight: 2.5, dashArray: '6 6', opacity: 0.95 }} interactive={false} />
                    ))}
                    {rec.proposedHub.nearestHub && (() => {
                      const nh = hubRows.find((h) => h.code === rec.proposedHub.nearestHub!.code);
                      return nh ? <Polyline positions={[[rec.proposedHub.lat, rec.proposedHub.lng], [nh.lat, nh.lng]]} pathOptions={{ color: '#13161e', weight: 1.5, dashArray: '2 6', opacity: 0.7 }} interactive={false} /> : null;
                    })()}
                    <Marker position={[rec.proposedHub.lat, rec.proposedHub.lng]} icon={proposedIcon(rec.proposedHub.code)} zIndexOffset={400}>
                      <Tooltip direction="top" offset={[0, -16]}>
                        <span className="ltr font-semibold">{rec.proposedHub.code}</span> · {locale === 'ar' ? rec.proposedHub.nameAr : rec.proposedHub.nameEn}
                        {rec.proposedHub.nearestHub && <><br />{t('market.map.proposedTip', { code: rec.proposedHub.code, km: dec(rec.proposedHub.nearestHub.km), hub: (locale === 'ar' ? rec.proposedHub.nearestHub.nameAr : null) ?? rec.proposedHub.nearestHub.name })}</>}
                      </Tooltip>
                    </Marker>
                  </>
                )}
              </>
            )}
            <Fit bounds={bounds} fitKey={bounds ? 'ready' : 'empty'} />
            <AutoResize />
          </MapContainer>
          {regionCluster && (
            <div className="pointer-events-none absolute end-3 top-3 z-[500] rounded-lg bg-turtle-800/90 px-2.5 py-1 text-xs font-semibold text-lime-300 shadow-pop">
              {t('market.map.region', { n: num(regionCluster.n) })}
            </div>
          )}
          {layer === 'network' && !canNetwork && (
            <div className="absolute inset-x-3 bottom-3 z-[500] rounded-lg bg-white/95 px-3 py-2 text-sm text-ink-700 shadow-pop dark:bg-ink-900/95 dark:text-ink-200">{t('market.map.noNetwork')}</div>
          )}
        </div>
        {sel && wide && panel}
      </div>
      {sel && !wide && <div className="mt-4">{panel}</div>}
      <div className="mt-3 flex flex-col gap-2 text-xs text-ink-500 sm:flex-row sm:items-start sm:justify-between">
        <p className="max-w-2xl">{caption}</p>
        <MapLegend layer={layer} />
      </div>
      {outside.length > 0 && (
        <p className="mt-2 text-xs text-ink-500">
          {t('market.map.outside', { n: num(outside.reduce((a, b) => a + b.n, 0)), govs: num(outside.length) })}
        </p>
      )}
      <AreaChips areas={mapAreas} onPick={(k) => { setSelected(k); if (layer === 'heat') setLayer('areas'); }} selected={selected} regionKeys={regionKeys} nameOf={names.area} />
    </div>
  );
}

function MapLegend({ layer }: { layer: LayerKey }) {
  const { t } = useI18n();
  const dot = (c: string, ring?: string) => <span className="inline-block h-3 w-3 rounded-full" style={{ background: c, boxShadow: ring ? `0 0 0 2px ${ring}` : undefined }} />;
  const items =
    layer === 'heat'
      ? [<span key="g" className="inline-block h-2.5 w-24 rounded-full" style={{ background: 'linear-gradient(90deg,#33ab71,#DBE64C,#fbb324,#d03b3b)' }} />]
      : layer === 'areas'
        ? [
          <span key="r" className="inline-flex items-center gap-1.5">{dot('#d03b3b')}{t('market.map.legend.low')}</span>,
          <span key="m" className="inline-flex items-center gap-1.5">{dot('#f5930b')}{t('market.map.legend.mid')}</span>,
          <span key="h" className="inline-flex items-center gap-1.5">{dot('#0d9458')}{t('market.map.legend.high')}</span>,
          <span key="x" className="inline-flex items-center gap-1.5">{dot('#0d9458', LIME)}{t('market.map.legend.region')}</span>,
        ]
        : [
          <span key="h" className="inline-flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded bg-ink-900 dark:bg-ink-100" />{t('market.map.legend.hub')}</span>,
          <span key="p" className="inline-flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded border-2 border-dashed border-lime-400 bg-turtle-700" />{t('market.map.legend.proposed')}</span>,
          <span key="z" className="inline-flex items-center gap-1.5">{dot('#9ec5f4')}{t('market.map.legend.zone')}</span>,
          <span key="m" className="inline-flex items-center gap-1.5">{dot(LIME, GREEN)}{t('market.map.legend.mapped')}</span>,
        ];
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1">{items}</div>;
}

/** Keyboard/touch access to every area (the map circles are small on phones). */
function AreaChips({ areas, onPick, selected, regionKeys, nameOf }: { areas: AreaSummary[]; onPick: (k: string) => void; selected: string | null; regionKeys: Set<string>; nameOf: (k: string) => string }) {
  const { t } = useI18n();
  const top = [...areas].sort((a, b) => b.n - a.n).slice(0, 12);
  if (!top.length) return null;
  return (
    <div className="mt-3 flex gap-2 overflow-x-auto pb-1 scrollbar-none" role="list" aria-label={t('market.map.layer.areas')}>
      {top.map((a) => (
        <button
          key={a.key}
          role="listitem"
          type="button"
          onClick={() => onPick(a.key)}
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500',
            selected === a.key ? 'border-turtle-600 bg-turtle-600 text-white' : regionKeys.has(a.key) ? 'border-turtle-700 bg-turtle-50 text-turtle-800 dark:bg-turtle-950 dark:text-lime-300' : 'border-ink-200 bg-white text-ink-700 hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-200',
          )}
        >
          <span className="h-2 w-2 rounded-full" style={{ background: successColor(a.successPct) }} />
          {nameOf(a.key)} <span className="ltr tabular-nums opacity-70">{num(a.n)}</span>
        </button>
      ))}
    </div>
  );
}
