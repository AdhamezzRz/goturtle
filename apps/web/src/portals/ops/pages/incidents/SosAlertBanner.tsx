import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Phone, Siren, Volume2 } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { ago } from '@/lib/format';
import { useI18n } from '@/i18n';
import { useIncidentsLive } from './live';
import './i18n';

const SEEN_KEY = 'gt.ops.sos.beeped';

function readSeen(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}
function writeSeen(s: Set<string>) {
  try {
    sessionStorage.setItem(SEEN_KEY, JSON.stringify([...s].slice(-50)));
  } catch {
    /* private mode */
  }
}

/** A short two-tone alarm through WebAudio (no asset to ship). Browsers need one user gesture first. */
let audio: AudioContext | null = null;
function audioContext(): AudioContext | null {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    audio ??= new Ctx();
    return audio;
  } catch {
    return null;
  }
}
function beep() {
  const ctx = audioContext();
  if (!ctx || ctx.state !== 'running') return false;
  const start = ctx.currentTime + 0.02;
  for (let i = 0; i < 6; i++) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = i % 2 ? 660 : 880;
    gain.gain.setValueAtTime(0.0001, start + i * 0.22);
    gain.gain.exponentialRampToValueAtTime(0.18, start + i * 0.22 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + i * 0.22 + 0.2);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start + i * 0.22);
    osc.stop(start + i * 0.22 + 0.21);
  }
  return true;
}

/**
 * Global red banner in the Ops shell while any hero has an active SOS. Polls /incidents/live every 10 s
 * (also in a background tab) and sounds the alarm once per new SOS.
 */
export function SosAlertBanner() {
  const { t } = useI18n();
  const { can } = useAuth();
  const { pathname } = useLocation();
  const allowed = can('couriers.track');
  const live = useIncidentsLive(allowed);
  const seen = useRef<Set<string>>(readSeen());
  const [needsGesture, setNeedsGesture] = useState(false);
  const pending = useRef(false);

  // Unlock audio on the first interaction (autoplay policy); replay a pending alarm then.
  useEffect(() => {
    if (!allowed) return;
    const unlock = () => {
      const ctx = audioContext();
      if (!ctx) return;
      void ctx.resume().then(() => {
        setNeedsGesture(false);
        if (pending.current) {
          pending.current = false;
          beep();
        }
      });
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [allowed]);

  const sos = live.data?.sos ?? [];
  useEffect(() => {
    const fresh = sos.filter((s) => s.status === 'OPEN' && !seen.current.has(s.id));
    if (!fresh.length) return;
    fresh.forEach((s) => seen.current.add(s.id));
    writeSeen(seen.current);
    if (!beep()) {
      pending.current = true;
      setNeedsGesture(true);
    }
    try {
      navigator.vibrate?.([300, 120, 300]);
    } catch {
      /* not supported */
    }
  }, [sos]);

  if (!allowed || !sos.length) return null;
  const first = sos.find((s) => s.status === 'OPEN') ?? sos[0];
  const onItsPage = pathname === `/ops/incidents/${first.id}`;
  const others = sos.length - 1;
  const acked = first.status !== 'OPEN';

  return (
    <div
      role="alert"
      aria-live="assertive"
      className={`sticky top-16 z-20 -mx-4 -mt-6 mb-4 border-b px-4 py-2.5 text-white shadow-md sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8 ${acked ? 'border-red-800 bg-red-700' : 'border-red-700 bg-red-600'}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/15">
          {!acked && <span className="absolute inset-0 animate-ping rounded-full bg-white/30" />}
          <Siren className="relative h-5 w-5" />
        </span>
        <p className="min-w-0 flex-1 text-sm font-bold sm:text-base">
          {t('ops.incidents.banner.one', { hero: first.hero.name, code: first.hero.code, ago: ago(first.createdAt) })}
          {acked && <span className="ms-2 rounded-full bg-white/20 px-2 py-0.5 text-xs font-semibold">{t('ops.incidents.banner.seen')}</span>}
          {others > 0 && <Link to="/ops/incidents?type=SOS" className="ms-2 text-xs font-semibold text-red-100 underline underline-offset-2 hover:text-white">{t('ops.incidents.banner.more', { n: others })}</Link>}
        </p>
        {needsGesture && (
          <span className="hidden items-center gap-1 text-xs text-red-100 md:inline-flex">
            <Volume2 className="h-4 w-4" /> {t('ops.incidents.banner.sound')}
          </span>
        )}
        <a href={`tel:${first.hero.phone}`} className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-white/15 px-3 text-sm font-bold ring-1 ring-inset ring-white/30 hover:bg-white/25">
          <Phone className="h-4 w-4" /> {t('action.call')}
        </a>
        {!onItsPage && (
          <Link to={`/ops/incidents/${first.id}`} className="inline-flex h-10 items-center rounded-lg bg-white px-4 text-sm font-bold text-red-700 hover:bg-red-50">
            {t('ops.incidents.banner.open')}
          </Link>
        )}
      </div>
    </div>
  );
}
