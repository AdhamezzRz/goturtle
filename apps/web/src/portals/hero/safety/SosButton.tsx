import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ambulance, CheckCircle2, ChevronDown, Headset, LoaderCircle, LocateFixed, LocateOff, RefreshCw, ShieldAlert, Siren, WifiOff } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useOnline } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { useHeroQuery } from '../lib/queries';
import { geoSupported, useGeo } from '../lib/geo';
import { cancelSos, dismissClosedSos, minimizeSos, retrySos, syncSos, triggerSos, useSos } from './sos';
import { DEFAULT_CONTACTS, type HeroIncident, type SafetyContacts } from './types';

const HOLD_MS = 2_000;

const vibrate = (pattern: number | number[]) => {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* not supported */
  }
};

export const useSafetyContacts = () => useHeroQuery<SafetyContacts>(['incidents', 'contacts'], '/hero/incidents/contacts', { staleTime: 10 * 60_000 });
export const useMyIncidents = (poll?: number) => useHeroQuery<{ data: HeroIncident[] }>(['incidents'], '/hero/incidents', { poll });

/**
 * The SOS button in the hero header: press and hold for 2 seconds (progress ring + haptics) so a
 * pocket tap never sends it. Also mounts the full-screen SOS state, which is shown on every screen.
 */
export function SosButton() {
  const { t } = useI18n();
  const sos = useSos();
  const [progress, setProgress] = useState(0);
  const start = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const step = useRef(0);
  const active = sos.phase === 'sending' || sos.phase === 'active';

  const stop = useCallback((completed: boolean) => {
    if (raf.current) cancelAnimationFrame(raf.current);
    raf.current = null;
    const held = start.current ? performance.now() - start.current : 0;
    start.current = null;
    setProgress(0);
    if (!completed && held > 0 && held < HOLD_MS) toast(t('hero.sos.holdHint'), { id: 'sos-hint', duration: 2500 });
  }, [t]);

  const tick = useCallback(() => {
    if (start.current === null) return;
    const p = Math.min(1, (performance.now() - start.current) / HOLD_MS);
    setProgress(p);
    const s = Math.floor(p * 4);
    if (s > step.current) {
      step.current = s;
      vibrate(25);
    }
    if (p >= 1) {
      start.current = null;
      raf.current = null;
      setProgress(0);
      vibrate([300, 120, 300]);
      triggerSos();
      return;
    }
    raf.current = requestAnimationFrame(tick);
  }, []);

  const begin = () => {
    if (active) {
      minimizeSos(false);
      return;
    }
    if (start.current !== null) return;
    step.current = 0;
    start.current = performance.now();
    vibrate(25);
    raf.current = requestAnimationFrame(tick);
  };

  useEffect(() => () => {
    if (raf.current) cancelAnimationFrame(raf.current);
  }, []);

  const size = 44;
  const r = 19;
  const c = 2 * Math.PI * r;
  return (
    <>
      <button
        type="button"
        aria-label={active ? t('hero.sos.open') : t('hero.sos.button')}
        title={active ? t('hero.sos.open') : t('hero.sos.button')}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          (e.currentTarget as HTMLButtonElement).setPointerCapture(e.pointerId);
          begin();
        }}
        onPointerUp={() => stop(false)}
        onPointerCancel={() => stop(false)}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
            e.preventDefault();
            begin();
          }
        }}
        onKeyUp={(e) => {
          if (e.key === ' ' || e.key === 'Enter') stop(false);
        }}
        style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
        className={cn(
          'relative grid h-11 w-11 shrink-0 select-none place-items-center rounded-full text-[13px] font-black tracking-tight text-white shadow-md ring-2 ring-white/70 transition-transform',
          active ? 'animate-pulse2 bg-red-600' : 'bg-red-600 active:bg-red-700',
          progress > 0 && 'scale-110',
        )}
      >
        <svg width={size} height={size} className="pointer-events-none absolute inset-0 -rotate-90" aria-hidden>
          <circle cx={size / 2} cy={size / 2} r={r} strokeWidth={4} fill="none" className="stroke-white" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - progress)} style={{ opacity: progress > 0 ? 1 : 0 }} />
        </svg>
        <span className="ltr">SOS</span>
      </button>
      {progress > 0 &&
        createPortal(
          <div className="pointer-events-none fixed inset-x-0 top-[max(env(safe-area-inset-top),0.5rem)] z-[65] mx-auto flex max-w-lg justify-center px-4" role="status" aria-live="assertive">
            <div className="w-full rounded-2xl bg-red-600 px-4 py-3 text-center text-white shadow-pop">
              <p className="text-base font-extrabold">{t('hero.sos.keepHolding')}</p>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/25">
                <div className="h-full rounded-full bg-white" style={{ width: `${progress * 100}%` }} />
              </div>
              <p className="mt-1.5 text-xs font-semibold text-white/85">{t('hero.sos.releaseToCancel')}</p>
            </div>
          </div>,
          document.body,
        )}
      <SosLayer />
    </>
  );
}

/** Full-screen SOS (or a red bar when minimised), streams the position while open. */
function SosLayer() {
  const sos = useSos();
  const open = sos.phase !== 'idle';
  const live = sos.phase === 'sending' || sos.phase === 'active';
  const list = useMyIncidents(live ? 10_000 : undefined);
  useEffect(() => syncSos(list.data?.data, list.dataUpdatedAt), [list.data, list.dataUpdatedAt]);
  useWakeLock(live && !sos.minimized);
  const stream = useSosStream(sos.phase === 'active' ? sos.incidentId : null, live, () => void list.refetch());

  if (!open) return null;
  if (sos.minimized && live) return createPortal(<MinimizedBar />, document.body);
  return createPortal(<SosScreen stream={stream} />, document.body);
}

function MinimizedBar() {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => minimizeSos(false)}
      className="fixed inset-x-0 top-0 z-40 mx-auto flex min-h-[48px] w-full max-w-lg items-center justify-center gap-2 bg-red-600 px-4 pb-2 pt-[max(env(safe-area-inset-top),0.5rem)] text-sm font-extrabold text-white shadow-pop"
    >
      <Siren className="h-5 w-5 animate-pulse2" />
      {t('hero.sos.minimized')}
    </button>
  );
}

interface StreamState {
  denied: boolean;
  lastFixAt: number | null;
  lastSentAt: number | null;
}

/** watchPosition while the SOS is up; one point to the server every `interval` seconds. */
function useSosStream(incidentId: string | null, live: boolean, onClosed: () => void): StreamState {
  const contacts = useSafetyContacts();
  const intervalSec = contacts.data?.locationIntervalSeconds ?? DEFAULT_CONTACTS.locationIntervalSeconds;
  const [st, setSt] = useState<StreamState>({ denied: !geoSupported, lastFixAt: null, lastSentAt: null });
  const fix = useRef<{ lat: number; lng: number; accuracy: number | null; at: number } | null>(null);
  const sentFor = useRef(0);
  const closed = useRef(onClosed);
  closed.current = onClosed;

  useEffect(() => {
    if (!live || !geoSupported) return;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        fix.current = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy ?? null, at: Date.now() };
        setSt((s) => ({ ...s, denied: false, lastFixAt: Date.now() }));
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) setSt((s) => ({ ...s, denied: true }));
      },
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [live]);

  // The app's own GPS tracker may already have a fresher fix than our watcher: use whichever is newest.
  const shared = useGeo().last;
  useEffect(() => {
    if (!live || !shared || (fix.current && fix.current.at >= shared.at)) return;
    fix.current = { ...shared };
    setSt((s) => ({ ...s, lastFixAt: shared.at }));
  }, [live, shared]);

  useEffect(() => {
    if (!incidentId) return;
    let stopped = false;
    // The SOS itself carried the latest fix (it takes one up to a minute old).
    const f0 = fix.current;
    if (f0 && Date.now() - f0.at < 60_000 && sentFor.current < f0.at) {
      sentFor.current = f0.at;
      setSt((s) => ({ ...s, lastSentAt: Date.now() }));
    }
    const send = async () => {
      if (stopped || !navigator.onLine) return;
      // Some devices stall a second watcher (or the hero is standing still): ask for a one-off fix then.
      const stale = !fix.current || Date.now() - fix.current.at > intervalSec * 1000;
      if (stale && geoSupported) {
        const p = await oneFix();
        if (p && (!fix.current || p.at > fix.current.at)) {
          fix.current = p;
          setSt((s) => ({ ...s, denied: false, lastFixAt: p.at }));
        }
      }
      const f = fix.current;
      // Resend the newest fix on every tick even when it has not moved: it doubles as an "I am still here" heartbeat.
      if (stopped || !f) return;
      try {
        await api(`/hero/incidents/${incidentId}/location`, {
          method: 'POST',
          body: { lat: Math.round(f.lat * 1e6) / 1e6, lng: Math.round(f.lng * 1e6) / 1e6, ...(f.accuracy != null ? { accuracyM: Math.min(100_000, Math.round(f.accuracy)) } : {}) },
        });
        sentFor.current = f.at;
        setSt((s) => ({ ...s, lastSentAt: Date.now() }));
      } catch (err) {
        if (err instanceof ApiError && (err.code === 'INCIDENT_CLOSED' || err.status === 404)) closed.current();
        // 429 / network: the next tick sends the newest fix.
      }
    };
    // The SOS itself carried a position; the server takes at most one every 5 s.
    const first = window.setTimeout(() => void send(), 6_000);
    const timer = window.setInterval(() => void send(), Math.max(5, intervalSec) * 1000);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [incidentId, intervalSec]);

  return st;
}

function oneFix(): Promise<{ lat: number; lng: number; accuracy: number | null; at: number } | null> {
  return new Promise((resolve) => {
    try {
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy ?? null, at: Math.min(Date.now(), p.timestamp || Date.now()) }),
        () => resolve(null),
        { enableHighAccuracy: true, maximumAge: 15_000, timeout: 8_000 },
      );
    } catch {
      resolve(null);
    }
  });
}

/** Keep the screen on while the SOS is shown (where the browser allows it). */
function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on) return;
    type Sentinel = { release: () => Promise<void> };
    const nav = navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<Sentinel> } };
    let lock: Sentinel | null = null;
    let cancelled = false;
    const take = () =>
      nav.wakeLock
        ?.request('screen')
        .then((l) => {
          if (cancelled) void l.release().catch(() => undefined);
          else lock = l;
        })
        .catch(() => undefined);
    void take();
    const onVis = () => !document.hidden && void take();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

function SosScreen({ stream }: { stream: StreamState }) {
  const { t } = useI18n();
  const sos = useSos();
  const online = useOnline();
  const contacts = useSafetyContacts().data ?? DEFAULT_CONTACTS;
  const [confirm, setConfirm] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    if (!confirm) return;
    const id = window.setTimeout(() => setConfirm(false), 5_000);
    return () => window.clearTimeout(id);
  }, [confirm]);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const opsPhone = contacts.opsPhone ?? contacts.hubPhone;
  const closed = sos.phase === 'closed';
  const sent = sos.phase === 'active';
  const seen = sent && sos.status === 'ACKNOWLEDGED';
  const title = closed ? t('hero.sos.closedTitle') : seen ? t('hero.sos.seenTitle') : sent ? t('hero.sos.sentTitle') : !online ? t('hero.sos.offlineTitle') : t('hero.sos.sendingTitle');
  const subtitle = closed ? t('hero.sos.closedBody') : seen ? t('hero.sos.seenBody') : sent ? t('hero.sos.sentBody') : !online ? t('hero.sos.offlineBody') : t('hero.sos.sendingBody');
  const ago = (ts: number | null) => (ts ? Math.max(0, Math.round((now - ts) / 1000)) : null);
  const sentAgo = ago(stream.lastSentAt);

  const onCancel = async () => {
    if (!confirm && sos.phase !== 'closed') {
      setConfirm(true);
      return;
    }
    try {
      await cancelSos();
      toast.success(t('hero.sos.cancelled'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex animate-fade-in justify-center overflow-y-auto bg-gradient-to-b from-red-600 via-red-700 to-red-900 text-white" role="alertdialog" aria-modal="true" aria-labelledby="sos-title">
      <div className="flex min-h-full w-full max-w-lg flex-col px-5 pb-[max(env(safe-area-inset-bottom),1.25rem)] pt-[max(env(safe-area-inset-top),1rem)]">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-bold">
            <span className={cn('h-2 w-2 rounded-full', sent || closed ? 'bg-lime-300' : 'animate-pulse2 bg-white')} />
            <span className="ltr">SOS{sos.code ? ` · ${sos.code}` : ''}</span>
          </span>
          {!closed && (
            <button type="button" onClick={() => minimizeSos(true)} className="inline-flex h-11 items-center gap-1 rounded-full px-3 text-sm font-semibold text-white/90 hover:bg-white/10" aria-label={t('hero.sos.minimize')}>
              <ChevronDown className="h-5 w-5" /> {t('hero.sos.minimize')}
            </button>
          )}
        </div>

        <div className="mt-4 flex flex-col items-center text-center">
          <div className={cn('grid h-24 w-24 place-items-center rounded-full ring-8', closed ? 'bg-white/20 ring-white/10' : 'bg-white text-red-600 ring-white/25')}>
            {closed ? <CheckCircle2 className="h-14 w-14" /> : sent ? <ShieldAlert className="h-12 w-12" /> : !online ? <WifiOff className="h-12 w-12" /> : <LoaderCircle className="h-12 w-12 animate-spin" />}
          </div>
          <h1 id="sos-title" className="mt-4 font-display text-[28px] font-extrabold leading-tight">{title}</h1>
          <p className="mt-2 max-w-sm text-base leading-relaxed text-white/90">{subtitle}</p>
          {closed && sos.resolutionNote && <p className="mt-3 max-w-sm rounded-2xl bg-white/15 px-4 py-3 text-sm font-semibold">{sos.resolutionNote}</p>}
          {sos.phase === 'sending' && sos.error && (
            <p className="mt-3 max-w-sm rounded-2xl bg-white/15 px-4 py-3 text-sm font-semibold">{errorMessage({ code: sos.error })}</p>
          )}
          {sos.phase === 'sending' && online && (sos.failures > 0 || sos.error) && (
            <button type="button" onClick={retrySos} className="mt-3 inline-flex h-11 items-center gap-2 rounded-full bg-white/15 px-4 text-sm font-bold">
              <RefreshCw className="h-4 w-4" /> {t('hero.sos.retry')}
            </button>
          )}
        </div>

        {!closed && (
          <div className="mt-4 flex items-center justify-center gap-2 text-sm font-semibold text-white/90" aria-live="polite">
            {stream.denied ? <LocateOff className="h-4 w-4 shrink-0" /> : <LocateFixed className="h-4 w-4 shrink-0" />}
            <span>
              {stream.denied
                ? t('hero.sos.locationOff')
                : sent && sentAgo !== null
                  ? t('hero.sos.locationSharing', { s: sentAgo })
                  : stream.lastFixAt
                    ? t('hero.sos.locationReady')
                    : t('hero.sos.locationFinding')}
            </span>
          </div>
        )}

        <div className="mt-6 grid grid-cols-2 gap-3">
          <CallTile href={`tel:${contacts.policeNumber}`} icon={<Siren className="h-7 w-7" />} label={t('hero.sos.police')} number={contacts.policeNumber} />
          <CallTile href={`tel:${contacts.ambulanceNumber}`} icon={<Ambulance className="h-7 w-7" />} label={t('hero.sos.ambulance')} number={contacts.ambulanceNumber} />
          {opsPhone && <CallTile wide href={`tel:${opsPhone}`} icon={<Headset className="h-7 w-7" />} label={t('hero.sos.ops')} number={opsPhone} />}
        </div>

        <div className="mt-auto pt-8">
          {closed ? (
            <button type="button" onClick={dismissClosedSos} className="h-14 w-full rounded-2xl bg-white text-lg font-extrabold text-red-700 shadow-pop active:scale-[.98]">
              {t('hero.sos.backToWork')}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void onCancel()}
                disabled={sos.cancelling}
                className={cn(
                  'flex h-14 w-full items-center justify-center gap-2 rounded-2xl text-lg font-extrabold transition active:scale-[.98] disabled:opacity-60',
                  confirm ? 'bg-white text-red-700 shadow-pop' : 'bg-white/10 text-white ring-2 ring-inset ring-white/70',
                )}
              >
                {sos.cancelling ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-6 w-6" />}
                {confirm ? t('hero.sos.confirmSafe') : t('hero.sos.imSafe')}
              </button>
              <p className="mt-2 text-center text-xs text-white/75">{confirm ? t('hero.sos.confirmSafeHint') : t('hero.sos.imSafeHint')}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function CallTile({ href, icon, label, number, wide }: { href: string; icon: React.ReactNode; label: string; number: string; wide?: boolean }) {
  return (
    <a
      href={href}
      className={cn(
        'flex min-h-[88px] items-center gap-3 rounded-2xl bg-white px-4 py-3 text-red-700 shadow-pop transition active:scale-[.98]',
        wide && 'col-span-2',
      )}
    >
      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-red-50 text-red-600">{icon}</span>
      <span className="min-w-0 text-start leading-tight">
        <span className="block text-base font-extrabold text-ink-900">{label}</span>
        <span className="ltr mt-0.5 block font-display text-2xl font-black tracking-wide">{number}</span>
      </span>
    </a>
  );
}
