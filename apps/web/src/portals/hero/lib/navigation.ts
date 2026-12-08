import { isNative, platform } from '@/features/expansion/native';
import type { NavApp } from './prefs';
import { coordsFromMapsUrl } from './util';

/**
 * Turn-by-turn hand-off to the hero's navigation app.
 *
 * Deep links:
 *  - Google Maps: https://www.google.com/maps/dir/?api=1&destination=lat,lng&travelmode=two-wheeler
 *    (Google falls back to driving where two-wheeler routing is not offered); address text otherwise.
 *  - Waze: https://waze.com/ul?ll=lat,lng&navigate=yes (or ?q=address&navigate=yes).
 *  - Apple Maps (iOS only): maps://?daddr=lat,lng&dirflg=d.
 *
 * Native Android shell (Capacitor, apps/hero-android): the WebView loads the live /hero page and
 * only that host is in server.allowNavigation, so any navigation to another host (google.com,
 * waze.com) is handed to Android as an ACTION_VIEW intent — Google Maps / Waze open through their
 * app links, or the browser when the app is missing. We therefore render plain <a href> links there
 * (no target=_blank: the WebView has no multi-window support) and new-tab links in browsers.
 */

export interface NavTarget {
  lat?: number | null;
  lng?: number | null;
  /** Address text used when there is no pin. */
  address?: string | null;
}

const CITY_SUFFIX = ', Cairo, Egypt';

function hasPin(t: NavTarget): t is NavTarget & { lat: number; lng: number } {
  return t.lat != null && t.lng != null && Number.isFinite(t.lat) && Number.isFinite(t.lng);
}

/** Builds a target from explicit coordinates, then a Google "destination=lat,lng" link, then the address. */
export function navTarget(lat: number | null | undefined, lng: number | null | undefined, address?: string | null, ...mapsUrls: Array<string | null | undefined>): NavTarget | null {
  if (lat != null && lng != null) return { lat, lng, address };
  for (const url of mapsUrls) {
    const at = coordsFromMapsUrl(url);
    if (at) return { lat: at[0], lng: at[1], address };
  }
  return address?.trim() ? { address } : null;
}

export function navUrl(app: NavApp, t: NavTarget): string {
  const query = `${t.address ?? ''}${CITY_SUFFIX}`;
  switch (app) {
    case 'waze':
      return hasPin(t) ? `https://waze.com/ul?ll=${t.lat},${t.lng}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(query)}&navigate=yes`;
    case 'apple':
      return hasPin(t) ? `maps://?daddr=${t.lat},${t.lng}&dirflg=d` : `maps://?daddr=${encodeURIComponent(query)}&dirflg=d`;
    default:
      return `https://www.google.com/maps/dir/?api=1&destination=${hasPin(t) ? `${t.lat},${t.lng}` : encodeURIComponent(query)}&travelmode=two-wheeler`;
  }
}

/** iPhone / iPad (incl. iPadOS that reports a Mac) or the iOS native shell. */
export function isIos(): boolean {
  if (platform() === 'ios') return true;
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** Apps offered on this device, Google first. */
export function availableNavApps(): NavApp[] {
  return isIos() ? ['google', 'waze', 'apple'] : ['google', 'waze'];
}

/** <a> attributes that open the link outside the app on every platform. */
export function externalLinkProps(url: string): { href: string; target?: string; rel?: string } {
  if (isNative() || url.startsWith('maps:')) return { href: url };
  return { href: url, target: '_blank', rel: 'noopener noreferrer' };
}
