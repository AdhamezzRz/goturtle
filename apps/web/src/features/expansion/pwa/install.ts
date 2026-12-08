import { useEffect, useSyncExternalStore } from 'react';

/**
 * Installable brand app (v1.2): the browser's install prompt is captured as early as possible
 * (it fires once, often before React mounts) and the manifest follows the portal, so installing
 * from /brand gives the brand app (start_url /brand, brand shortcuts) and not the hero app.
 */

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const HERO_MANIFEST = '/manifest.webmanifest';
const BRAND_MANIFEST = '/manifest-brand.webmanifest';
const DISMISS_KEY = 'gt.brand.install.dismissed';
const DISMISS_DAYS = 14;

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function manifestFor(pathname: string) {
  return pathname === '/brand' || pathname.startsWith('/brand/') ? BRAND_MANIFEST : HERO_MANIFEST;
}

/** Points <link rel="manifest"> at the portal's manifest. Safe to call repeatedly. */
export function applyManifest(pathname: string) {
  if (typeof document === 'undefined') return;
  const href = manifestFor(pathname);
  let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'manifest';
    document.head.appendChild(link);
  }
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}

if (typeof window !== 'undefined') {
  applyManifest(window.location.pathname);
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own card instead of the mini-infobar
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    emit();
  });
}

export function isIos() {
  const ua = navigator.userAgent;
  return /iphone|ipad|ipod/i.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

export function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}

function dismissedRecently() {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return at > 0 && Date.now() - at < DISMISS_DAYS * 86_400_000;
  } catch {
    return false;
  }
}

export function dismissInstall() {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    /* private mode: the card just comes back next visit */
  }
  emit();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
let snapshot = { canPrompt: false, installed: false, dismissed: false };
const getSnapshot = () => {
  const next = { canPrompt: !!deferred, installed: installed || isStandalone(), dismissed: dismissedRecently() };
  if (next.canPrompt !== snapshot.canPrompt || next.installed !== snapshot.installed || next.dismissed !== snapshot.dismissed) snapshot = next;
  return snapshot;
};

/** Install state for the card: Android/desktop get the native prompt, iOS gets instructions. */
export function useInstall() {
  const s = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const ios = typeof navigator !== 'undefined' && isIos();
  return {
    ...s,
    ios,
    /** Whether to offer installation at all on this device right now. */
    offer: !s.installed && !s.dismissed && (s.canPrompt || ios),
    async prompt(): Promise<boolean> {
      if (!deferred) return false;
      const e = deferred;
      deferred = null;
      await e.prompt();
      const { outcome } = await e.userChoice;
      emit();
      return outcome === 'accepted';
    },
  };
}

/** Keeps the manifest on the brand one while the brand portal is mounted. */
export function useBrandManifest() {
  useEffect(() => {
    applyManifest('/brand');
    return () => applyManifest(window.location.pathname);
  }, []);
}
