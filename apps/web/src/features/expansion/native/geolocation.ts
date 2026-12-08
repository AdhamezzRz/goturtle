import { plugin } from './capacitor';

/**
 * Native GPS: inside the app, navigator.geolocation is routed through @capacitor/geolocation
 * (fused location provider, proper Android permission flow). Code that uses the standard
 * Geolocation API (portals/hero/lib/geo.ts) keeps working unchanged in both worlds.
 */

interface NativePosition { coords: GeolocationCoordinates | Omit<GeolocationCoordinates, 'toJSON'>; timestamp: number }
interface GeolocationPlugin {
  getCurrentPosition(o?: PositionOptions): Promise<NativePosition>;
  watchPosition(o: PositionOptions, cb: (pos: NativePosition | null, err?: { message?: string; code?: number }) => void): Promise<string>;
  clearWatch(o: { id: string }): Promise<void>;
  requestPermissions(): Promise<{ location: PermissionState | 'prompt-with-rationale' }>;
}

const toPosition = (p: NativePosition) => ({ coords: p.coords, timestamp: p.timestamp, toJSON: () => p }) as unknown as GeolocationPosition;
const toError = (e: unknown): GeolocationPositionError => {
  const message = e instanceof Error ? e.message : (e as { message?: string })?.message ?? 'Location unavailable';
  const denied = /denied|permission/i.test(message);
  return { code: denied ? 1 : 2, message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError;
};

let installed = false;

export function installNativeGeolocation(): boolean {
  if (installed) return true;
  const geo = plugin<GeolocationPlugin>('Geolocation');
  if (!geo || typeof navigator === 'undefined') return false;
  let seq = 0;
  const watches = new Map<number, Promise<string>>();
  const shim: Geolocation = {
    getCurrentPosition(ok, fail, opts) {
      geo.getCurrentPosition(opts).then((p) => ok(toPosition(p)), (e) => fail?.(toError(e)));
    },
    watchPosition(ok, fail, opts) {
      const id = ++seq;
      watches.set(id, geo.watchPosition(opts ?? { enableHighAccuracy: true }, (p, err) => {
        if (err || !p) fail?.(toError(err));
        else ok(toPosition(p));
      }));
      return id;
    },
    clearWatch(id) {
      const w = watches.get(id);
      watches.delete(id);
      void w?.then((nativeId) => geo.clearWatch({ id: nativeId })).catch(() => undefined);
    },
  };
  try {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, get: () => shim });
    installed = true;
  } catch {
    return false;
  }
  return true;
}
