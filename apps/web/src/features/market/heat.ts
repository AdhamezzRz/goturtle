import L from 'leaflet';

/**
 * A small, dependency-free canvas heat layer for Leaflet.
 *  - Points are [lat, lng, weight]; weights are normalised to the maximum.
 *  - Each point stamps a blurred disc into an alpha buffer, which is then
 *    coloured with a green → lime → amber → red ramp (simpleheat's approach).
 *  - Redrawn on move / zoom / resize; hidden during the zoom animation.
 */
export type HeatPoint = [number, number, number];

const GRADIENT: Array<[number, string]> = [
  [0.0, 'rgba(0,128,76,0)'],
  [0.25, '#33ab71'],
  [0.5, '#DBE64C'],
  [0.72, '#fbb324'],
  [0.88, '#ec835a'],
  [1.0, '#d03b3b'],
];

function palette(): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = 1;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  for (const [stop, color] of GRADIENT) g.addColorStop(stop, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 1, 256);
  return ctx.getImageData(0, 0, 1, 256).data;
}

function stamp(r: number, blur: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  const size = (r + blur) * 2;
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  // Draw the disc far off-canvas and cast its blurred shadow back on.
  ctx.shadowOffsetX = ctx.shadowOffsetY = size * 2;
  ctx.shadowBlur = blur;
  ctx.shadowColor = 'black';
  ctx.beginPath();
  ctx.arc(-size * 1.5, -size * 1.5, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fill();
  return c;
}

export interface HeatOptions {
  /** Disc radius in metres on the ground (scaled with zoom). */
  radiusMeters?: number;
  minRadiusPx?: number;
  maxRadiusPx?: number;
  minOpacity?: number;
  opacity?: number;
}

export class HeatLayer extends L.Layer {
  private points: HeatPoint[];
  private canvas: HTMLCanvasElement | null = null;
  private grad: Uint8ClampedArray | null = null;
  private stamps = new Map<number, HTMLCanvasElement>();
  private o: Required<HeatOptions>;

  constructor(points: HeatPoint[], options: HeatOptions = {}) {
    super();
    this.points = points;
    this.o = { radiusMeters: 1400, minRadiusPx: 10, maxRadiusPx: 60, minOpacity: 0.06, opacity: 0.85, ...options };
  }

  setPoints(points: HeatPoint[]) {
    this.points = points;
    this.redraw();
    return this;
  }

  onAdd(map: L.Map) {
    const c = L.DomUtil.create('canvas', 'leaflet-zoom-hide gt-heat') as HTMLCanvasElement;
    c.style.pointerEvents = 'none';
    c.style.opacity = String(this.o.opacity);
    c.setAttribute('aria-hidden', 'true');
    this.canvas = c;
    map.getPanes().overlayPane.appendChild(c);
    map.on('moveend zoomend resize', this.reset, this);
    this.reset();
    return this;
  }

  onRemove(map: L.Map) {
    map.off('moveend zoomend resize', this.reset, this);
    this.canvas?.remove();
    this.canvas = null;
    return this;
  }

  private reset() {
    const map = this._map;
    if (!map || !this.canvas) return;
    const size = map.getSize();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(size.x * ratio);
    this.canvas.height = Math.round(size.y * ratio);
    this.canvas.style.width = `${size.x}px`;
    this.canvas.style.height = `${size.y}px`;
    L.DomUtil.setPosition(this.canvas, map.containerPointToLayerPoint([0, 0]));
    this.redraw();
  }

  redraw() {
    const map = this._map;
    const canvas = this.canvas;
    if (!map || !canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const ratio = canvas.width / Math.max(1, map.getSize().x);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.points.length) return;

    // Metres → pixels at the map centre.
    const center = map.getCenter();
    const p1 = map.latLngToContainerPoint(center);
    const p2 = map.latLngToContainerPoint(L.latLng(center.lat, center.lng + this.o.radiusMeters / (111_320 * Math.cos((center.lat * Math.PI) / 180))));
    const rPx = Math.max(this.o.minRadiusPx, Math.min(this.o.maxRadiusPx, Math.abs(p2.x - p1.x))) * ratio;
    const r = Math.round(rPx * 0.55);
    const blur = Math.round(rPx * 0.45);
    let st = this.stamps.get(r * 1000 + blur);
    if (!st) {
      st = stamp(r, blur);
      this.stamps.set(r * 1000 + blur, st);
    }
    const max = Math.max(...this.points.map((p) => p[2]), 1e-9);
    const half = r + blur;
    const pad = half * 2;
    for (const [lat, lng, w] of this.points) {
      if (w <= 0) continue;
      const pt = map.latLngToContainerPoint([lat, lng]);
      const x = pt.x * ratio;
      const y = pt.y * ratio;
      if (x < -pad || y < -pad || x > canvas.width + pad || y > canvas.height + pad) continue;
      ctx.globalAlpha = Math.min(1, Math.max(this.o.minOpacity, w / max));
      ctx.drawImage(st, x - half, y - half);
    }
    ctx.globalAlpha = 1;
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const px = img.data;
    const grad = (this.grad ??= palette());
    for (let i = 3; i < px.length; i += 4) {
      const a = px[i];
      if (!a) continue;
      const j = a * 4;
      px[i - 3] = grad[j];
      px[i - 2] = grad[j + 1];
      px[i - 1] = grad[j + 2];
      px[i] = Math.min(255, a * 1.15);
    }
    ctx.putImageData(img, 0, 0);
  }
}

/** Deterministic PRNG (mulberry32) seeded from a string. */
function rng(seedText: string) {
  let a = 0;
  for (let i = 0; i < seedText.length; i++) a = (Math.imul(31, a) + seedText.charCodeAt(i)) | 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Spreads an area's total over a deterministic cloud of points around its
 * centroid (Gaussian, ~spreadKm), so the heat reads as a district, not a pin.
 * The same input always draws the same picture.
 */
export function spreadPoints(areas: Array<{ key: string; lat: number; lng: number; value: number; spreadKm?: number }>, perArea = 24): HeatPoint[] {
  const out: HeatPoint[] = [];
  for (const a of areas) {
    if (!(a.value > 0)) continue;
    const r = rng(a.key);
    const km = a.spreadKm ?? 1.6;
    const dLat = km / 111.32;
    const dLng = km / (111.32 * Math.cos((a.lat * Math.PI) / 180));
    out.push([a.lat, a.lng, a.value * 0.25]);
    for (let i = 0; i < perArea; i++) {
      // Box–Muller.
      const u = Math.max(1e-9, r());
      const v = r();
      const m = Math.sqrt(-2 * Math.log(u));
      out.push([a.lat + m * Math.cos(2 * Math.PI * v) * dLat * 0.55, a.lng + m * Math.sin(2 * Math.PI * v) * dLng * 0.55, (a.value * 0.75) / perArea]);
    }
  }
  return out;
}
