/**
 * Thin bridge to the Capacitor runtime injected by the native hero app (apps/hero-android).
 * The web bundle never imports @capacitor/* packages: inside the app the plugins are reached
 * through window.Capacitor.Plugins; in a browser every adapter falls back to a web API.
 */

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  isPluginAvailable?: (name: string) => boolean;
  Plugins?: Record<string, unknown>;
}

const cap = (): CapacitorGlobal | undefined => (typeof window !== 'undefined' ? (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor : undefined);

/** True only inside the native app shell (Android today). */
export function isNative(): boolean {
  return !!cap()?.isNativePlatform?.();
}

export function platform(): 'android' | 'ios' | 'web' {
  const p = cap()?.getPlatform?.();
  return p === 'android' || p === 'ios' ? p : 'web';
}

/** A native plugin's proxy, or null outside the app / when the plugin is not installed. */
export function plugin<T>(name: string): T | null {
  const c = cap();
  if (!c || !isNative()) return null;
  if (c.isPluginAvailable && !c.isPluginAvailable(name)) return null;
  return (c.Plugins?.[name] as T | undefined) ?? null;
}

export interface PluginListenerHandle { remove: () => Promise<void> }
