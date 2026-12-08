import { useMemo } from 'react';
import { LiveMap, type MapPoint } from '@/components/ui/Map';
import { timeOnly } from '@/lib/format';
import type { IncidentDetail } from './types';

/** Last streamed positions of an incident, with the parcel's address (lazy-loaded: Leaflet). */
export default function IncidentMap({ inc }: { inc: IncidentDetail }) {
  const route = useMemo(() => inc.positions.map((p) => [p.lat, p.lng] as [number, number]), [inc.positions]);
  const points = useMemo<MapPoint[]>(() => {
    const out: MapPoint[] = [];
    if (inc.order?.lat != null && inc.order?.lng != null) out.push({ id: 'order', lat: inc.order.lat, lng: inc.order.lng, kind: 'order', title: `${inc.order.trackingNumber} · ${inc.order.addressLine}` });
    const last = inc.positions[inc.positions.length - 1];
    const lat = last?.lat ?? inc.lastLat ?? inc.lat;
    const lng = last?.lng ?? inc.lastLng ?? inc.lng;
    if (lat != null && lng != null) {
      const at = last?.recordedAt ?? inc.lastPositionAt ?? inc.createdAt;
      out.push({ id: 'hero', lat, lng, kind: inc.type === 'SOS' ? 'order-urgent' : 'hero', title: `${inc.hero.name} · ${timeOnly(at)}` });
    }
    return out;
  }, [inc]);
  return <LiveMap points={points} route={route} height={360} refit />;
}
