import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Check, CircleAlert, CloudUpload, Clock, Coins, HandCoins, KeyRound, MapPin, Navigation, PackageCheck, PackageX, Route, Undo2 } from 'lucide-react';
import { cn } from '@/lib/cn';
import { num, timeOnly } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Money } from './kit';
import { NavigateButton } from './NavigateButton';
import { useGeo, distanceMetres } from '../lib/geo';
import { usePrefs } from '../lib/prefs';
import { navTarget } from '../lib/navigation';
import { dayProgress } from '../lib/agenda';
import { useEarningsTotals } from '../lib/queries';
import { coordsFromMapsUrl, periodRange } from '../lib/util';
import type { Today, TodayStop } from '../types';

export interface StopOutcome {
  kind: 'delivered' | 'failed' | 'returned';
  title: string;
  subtitle: string;
  /** The action was saved on the phone (offline) and syncs later. */
  savedOffline?: boolean;
  /** Agenda right after the action (fresh from the API, or the cached one offline). */
  today: Today | undefined;
  /** Next open stop in route order (lib/agenda nextStop), null when the route is done. */
  next: TodayStop | null;
}

const AUTO_SECONDS = 5;
const ETA_SLACK_MS = 15 * 60_000;

/**
 * After a delivery / failed attempt: the result, then the next stop (area, distance, COD, ETA window)
 * with a big "Go to next stop" and a cancellable auto-advance countdown — or a "Route done" summary
 * on the last stop. Full screen, primary actions at the bottom (thumb zone).
 */
export function NextStopOverlay({ outcome, onGo, onClose }: { outcome: StopOutcome | null; onGo: (orderId: string) => void; onClose: () => void }) {
  useEffect(() => {
    if (!outcome) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [outcome]);
  if (!outcome) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex animate-fade-in justify-center bg-ink-950/70" role="dialog" aria-modal="true" aria-labelledby="gt-outcome-title">
      <div className="flex h-full w-full max-w-lg flex-col overflow-y-auto overscroll-contain bg-ink-50 dark:bg-ink-950">
        <ResultBanner outcome={outcome} />
        {outcome.next ? <NextStop outcome={outcome} next={outcome.next} onGo={onGo} onClose={onClose} /> : outcome.today ? <RouteDone outcome={outcome} onClose={onClose} /> : <UnknownNext onClose={onClose} />}
      </div>
    </div>,
    document.body,
  );
}

function ResultBanner({ outcome }: { outcome: StopOutcome }) {
  const { t } = useI18n();
  const failed = outcome.kind === 'failed';
  const Icon = failed ? CircleAlert : outcome.kind === 'returned' ? Undo2 : Check;
  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-4 bg-gradient-to-br px-5 pb-5 pt-[max(env(safe-area-inset-top),1.25rem)] text-white',
        failed ? 'from-amber-500 to-sand-700' : 'from-turtle-600 to-turtle-800',
      )}
      role="status"
      aria-live="assertive"
    >
      <span className="grid h-16 w-16 shrink-0 animate-slide-up place-items-center rounded-full bg-white/20 ring-4 ring-white/15">
        <Icon className="h-9 w-9" strokeWidth={3} />
      </span>
      <div className="min-w-0 flex-1">
        <p id="gt-outcome-title" className="font-display text-2xl font-extrabold leading-tight">{outcome.title}</p>
        {outcome.subtitle && <p className="mt-0.5 text-sm text-white/90">{outcome.subtitle}</p>}
        {outcome.savedOffline && (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-xs font-bold">
            <CloudUpload className="h-4 w-4 shrink-0" /> {t('hero.done.savedOffline')}
          </p>
        )}
      </div>
    </div>
  );
}

function NextStop({ outcome, next, onGo, onClose }: { outcome: StopOutcome; next: TodayStop; onGo: (orderId: string) => void; onClose: () => void }) {
  const { t, pick } = useI18n();
  const { autoAdvance } = usePrefs();
  const geo = useGeo();
  const [left, setLeft] = useState<number | null>(autoAdvance ? AUTO_SECONDS : null);
  const go = useRef(onGo);
  go.current = onGo;

  // Countdown; pauses while the app is in the background (e.g. the hero is in the maps app).
  const counting = left != null;
  useEffect(() => {
    if (!counting) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setLeft((s) => (s == null ? s : Math.max(0, s - 1)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [counting]);
  useEffect(() => {
    if (left === 0) go.current(next.orderId);
  }, [left, next.orderId]);

  const at = coordsFromMapsUrl(next.mapsUrl);
  const target = navTarget(at?.[0], at?.[1], next.address);
  const fix = geo.last && Date.now() - geo.last.at < 10 * 60_000 ? geo.last : null;
  const metres = fix && at ? distanceMetres(fix, { lat: at[0], lng: at[1] }) : null;
  const distance = metres == null ? (next.legKm != null ? t('hero.km', { n: num(Math.round(next.legKm * 10) / 10) }) : null) : metres < 1000 ? t('hero.m', { n: num(Math.round(metres / 10) * 10) }) : t('hero.km', { n: num(Math.round(metres / 100) / 10) });
  const eta = next.eta ? new Date(next.eta) : null;
  const { done, total } = dayProgress(outcome.today);
  const cancel = () => setLeft(null);

  return (
    <div className="flex flex-1 flex-col px-4 pb-[max(env(safe-area-inset-bottom),1rem)] pt-4" onPointerDown={cancel}>
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <p className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('hero.today.nextStop')}</p>
        {total > 0 && <p className="text-xs font-semibold text-ink-500">{t('hero.next.progress', { done: num(done), total: num(total) })}</p>}
      </div>

      <div className="rounded-3xl bg-gradient-to-br from-ink-900 to-ink-950 p-4 text-white shadow-pop ring-1 ring-lime-300/25">
        <div className="flex items-start gap-3">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-lime-300 font-display text-2xl font-extrabold text-turtle-900">{next.seq ?? '·'}</span>
          <div className="min-w-0 flex-1">
            <p className="break-words font-display text-xl font-bold leading-snug">{next.recipientName}</p>
            <p className="mt-0.5 line-clamp-2 text-sm text-white/85">{next.address}</p>
            {next.landmark && <p className="mt-0.5 truncate text-xs text-white/75">📍 {next.landmark}</p>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Chip icon={<MapPin />}>{pick(next.zone, 'name')}</Chip>
          {distance && <Chip icon={<Route />}>{metres != null ? t('hero.next.away', { d: distance }) : distance}</Chip>}
          {eta && (
            <Chip icon={<Clock />}>
              <bdi>{timeOnly(new Date(+eta - ETA_SLACK_MS))}</bdi> – <bdi>{timeOnly(new Date(+eta + ETA_SLACK_MS))}</bdi>
            </Chip>
          )}
          {next.deliveryOtpRequired && <Chip icon={<KeyRound />}>{t('hero.stop.otp')}</Chip>}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/10 pt-3">
          <p className="text-sm font-semibold text-white/80">{next.collectCents > 0 ? t('hero.collect') : t('hero.prepaid')}</p>
          {next.collectCents > 0 ? <Money cents={next.collectCents} className="font-display text-3xl font-extrabold text-sand-200" /> : <Check className="h-6 w-6 text-lime-300" />}
        </div>
      </div>

      <div className="mt-auto space-y-2 pt-5">
        <NavigateButton
          target={target}
          className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-bold text-white active:bg-sky-700"
        >
          <Navigation className="h-5 w-5" /> {t('hero.next.directions')}
        </NavigateButton>
        <button
          type="button"
          autoFocus
          onClick={() => onGo(next.orderId)}
          className="relative flex h-16 w-full items-center justify-center gap-2 overflow-hidden rounded-2xl bg-turtle-600 text-lg font-bold text-white shadow-pop active:bg-turtle-700"
        >
          {left != null && left > 0 && (
            <span
              aria-hidden
              key="bar"
              className="absolute inset-y-0 start-0 bg-white/15 motion-reduce:hidden"
              style={{ width: '100%', transformOrigin: 'var(--gt-origin, left)', animation: `gt-countdown ${AUTO_SECONDS}s linear forwards` }}
            />
          )}
          <ArrowUpRight className="relative h-6 w-6 rtl:-scale-x-100" />
          <span className="relative">{t('hero.next.go')}</span>
          {left != null && left > 0 && <span className="relative rounded-full bg-white/20 px-2 py-0.5 text-sm tabular-nums">{t('hero.next.inS', { s: num(left) })}</span>}
        </button>
        <div className="flex gap-2">
          {left != null && left > 0 && (
            <button type="button" onClick={cancel} className="h-12 flex-1 rounded-2xl bg-white text-sm font-bold text-ink-800 ring-1 ring-inset ring-ink-200 dark:bg-ink-900 dark:text-ink-100 dark:ring-ink-700">
              {t('hero.next.stay')}
            </button>
          )}
          <button type="button" onClick={onClose} className="h-12 flex-1 rounded-2xl bg-white text-sm font-bold text-ink-800 ring-1 ring-inset ring-ink-200 dark:bg-ink-900 dark:text-ink-100 dark:ring-ink-700">
            {t('hero.done.backToday')}
          </button>
        </div>
        {left != null && left > 0 && <p className="sr-only" aria-live="polite">{t('hero.next.inS', { s: num(left) })}</p>}
      </div>
      <style>{'@keyframes gt-countdown{from{transform:scaleX(0)}to{transform:scaleX(1)}}[dir=rtl]{--gt-origin:right}'}</style>
    </div>
  );
}

function RouteDone({ outcome, onClose }: { outcome: StopOutcome; onClose: () => void }) {
  const { t } = useI18n();
  const range = periodRange('today');
  const earnings = useEarningsTotals(range.from, range.to);
  const s = outcome.today?.summary;
  const cash = outcome.today?.courier.cashOnHandCents ?? 0;
  const returns = outcome.today?.returns.length ?? 0;
  const openPickups = outcome.today?.pickups.filter((p) => p.status === 'ASSIGNED' || p.status === 'IN_PROGRESS').length ?? 0;
  return (
    <div className="flex flex-1 flex-col px-4 pb-[max(env(safe-area-inset-bottom),1rem)] pt-5">
      <div className="text-center">
        <p className="text-6xl motion-safe:animate-rise" aria-hidden>🎉</p>
        <p className="mt-2 font-display text-2xl font-extrabold text-ink-900 dark:text-white">{t('hero.next.routeDone')}</p>
        <p className="mt-1 text-sm text-ink-500">
          {returns > 0 ? t('hero.next.returnsLeft', { n: num(returns) }) : openPickups > 0 ? t('hero.next.pickupsLeft', { n: num(openPickups) }) : t('hero.today.allDoneHint')}
        </p>
      </div>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Stat icon={<PackageCheck />} tone="text-turtle-700 dark:text-turtle-300" label={t('hero.next.delivered')} value={num(s?.deliveredToday ?? 0)} />
        <Stat icon={<PackageX />} tone="text-red-600 dark:text-red-400" label={t('hero.next.failed')} value={num(s?.failed ?? 0)} />
        <Stat icon={<HandCoins />} tone="text-sand-700 dark:text-sand-300" label={t('hero.next.cashToHand')} value={<Money cents={cash} />} />
        <Stat icon={<Coins />} tone="text-violet-700 dark:text-violet-300" label={t('hero.next.earnedToday')} value={earnings.data ? <Money cents={earnings.data.totals.earnedCents} /> : '—'} />
      </div>
      <div className="mt-auto space-y-2 pt-6">
        {cash > 0 ? (
          <Link to="/hero/wallet" replace className="flex h-16 w-full items-center justify-center gap-2 rounded-2xl bg-sand-400 text-lg font-bold text-ink-950 shadow-pop active:bg-sand-300">
            <HandCoins className="h-6 w-6" /> {t('hero.today.handCash')}
          </Link>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className={cn('flex w-full items-center justify-center rounded-2xl font-bold', cash > 0 ? 'h-12 bg-white text-ink-800 ring-1 ring-inset ring-ink-200 dark:bg-ink-900 dark:text-ink-100 dark:ring-ink-700' : 'h-16 bg-turtle-600 text-lg text-white shadow-pop')}
        >
          {t('hero.done.backToday')}
        </button>
      </div>
    </div>
  );
}

/** Offline with no saved agenda: we can't tell what's next — send them back to Today rather than claim the route is done. */
function UnknownNext({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-1 flex-col px-4 pb-[max(env(safe-area-inset-bottom),1rem)] pt-8 text-center">
      <p className="text-sm text-ink-600 dark:text-ink-300">{t('hero.next.unknown')}</p>
      <button type="button" onClick={onClose} className="mt-auto flex h-16 w-full items-center justify-center rounded-2xl bg-turtle-600 text-lg font-bold text-white shadow-pop">
        {t('hero.done.backToday')}
      </button>
    </div>
  );
}

function Chip({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}{children}</span>;
}

function Stat({ icon, label, value, tone }: { icon: ReactNode; label: string; value: ReactNode; tone: string }) {
  return (
    <div className="rounded-2xl border border-ink-100 bg-white p-3 shadow-card dark:border-ink-800 dark:bg-ink-900">
      <span className={cn('[&>svg]:h-5 [&>svg]:w-5', tone)}>{icon}</span>
      <p className="mt-1 text-xs font-semibold text-ink-500">{label}</p>
      <p className="truncate font-display text-xl font-extrabold text-ink-900 dark:text-white">{value}</p>
    </div>
  );
}
