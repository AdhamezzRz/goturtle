import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, CircleAlert, CloudCheck, CloudOff, CloudUpload, KeyRound, LoaderCircle, PackageCheck, RefreshCw, Trash2, TriangleAlert, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { cn } from '@/lib/cn';
import { ago, money, timeOnly } from '@/lib/format';
import { useOnline } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, ConfirmDialog, Input } from '@/components/ui';
import { Ltr, Money, Sheet } from './kit';
import { setHeroCache, useInvalidateHero } from '../lib/queries';
import { addCashInHand, applyStopResult } from '../lib/offline-overlay';
import { discardOutboxItem, outboxDurable, outboxSummary, retryOutboxItem, startOutboxSync, syncNow, useOutbox, type OutboxItem } from '../lib/outbox';
import type { Dashboard, StopDetail, Today } from '../types';

type T = (key: string, vars?: Record<string, string | number>) => string;

/** Count-aware string: `<key>.one` / `.two` (Arabic dual) / `.other`. */
export const tn = (t: T, key: string, n: number) => t(`${key}.${n === 1 ? 'one' : n === 2 ? 'two' : 'other'}`, { n });

const OTP_CODES = ['OTP_INVALID', 'OTP_EXPIRED', 'OTP_LOCKED', 'OTP_REQUIRED'];
const TAKEN_CODES = ['INVALID_TRANSITION', 'NOT_FOUND', 'NOT_YOUR_ORDER', 'TRANSITION_NOT_ALLOWED', 'ORDER_FINAL', 'CLIENT_ACTION_CONFLICT'];
const RULE_CODES = ['LOCATION_REQUIRED', 'TOO_FAR_FROM_DESTINATION', 'CALLS_REQUIRED'];

/** What the hero should do about a refused action, in plain words. */
function whyKey(code: string | undefined) {
  if (!code) return 'hero.sync.why.generic';
  if (OTP_CODES.includes(code)) return 'hero.sync.why.OTP';
  if (TAKEN_CODES.includes(code)) return 'hero.sync.why.TAKEN';
  if (RULE_CODES.includes(code)) return 'hero.sync.why.RULES';
  if (code === 'OCCURRED_AT_OUT_OF_RANGE') return 'hero.sync.why.OLD';
  return 'hero.sync.why.generic';
}

const reasonOf = (item: OutboxItem) => (item.lastError ? errorMessage(item.lastError) : '');

// ---------------------------------------------------------------- sheet state

let sheetOpen = false;
const sheetListeners = new Set<() => void>();
const setSheet = (open: boolean) => {
  sheetOpen = open;
  sheetListeners.forEach((l) => l());
};
/** Opens the "saved on this phone" sheet from anywhere in the hero app. */
export const openSyncSheet = () => setSheet(true);

function useSheetOpen() {
  return useSyncExternalStore(
    (l) => {
      sheetListeners.add(l);
      return () => sheetListeners.delete(l);
    },
    () => sheetOpen,
  );
}

// ---------------------------------------------------------------- engine wiring

/**
 * Starts the outbox sync engine for the hero app and keeps the screens in step:
 * a confirmed action updates the cached stop, agenda and cash right away; a
 * refused one raises a loud toast that opens the stop.
 */
export function useOutboxSync() {
  const qc = useQueryClient();
  const invalidate = useInvalidateHero();
  const navigate = useNavigate();
  const { t } = useI18n();
  const synced = useRef<{ names: string[]; timer?: number }>({ names: [] });

  const onSynced = (item: OutboxItem, res: StopDetail, background: boolean) => {
    const { replayed: _r, ...stop } = res as StopDetail & { replayed?: boolean };
    setHeroCache<StopDetail>(qc, ['hero', 'stop', item.orderId], () => stop);
    setHeroCache<Today>(qc, ['hero', 'today'], (old) => applyStopResult(old, stop, item.kind));
    if (item.kind === 'deliver') setHeroCache<Dashboard>(qc, ['hero', 'dashboard'], (old) => addCashInHand(old, item.cashCents));
    invalidate(['hero', 'stop', item.orderId], ['hero', 'collections']);
    if (!background) return;
    // Batch the "synced" toasts (a whole basement of deliveries arrives at once).
    const s = synced.current;
    s.names.push(item.label.recipientName);
    window.clearTimeout(s.timer);
    s.timer = window.setTimeout(() => {
      const n = s.names.length;
      toast.success(n === 1 ? t('hero.sync.synced.one', { name: s.names[0] }) : t('hero.sync.synced.other', { n }));
      s.names = [];
    }, 1200);
  };

  const onRefused = (item: OutboxItem) => {
    toast.error(t('hero.sync.refused', { name: item.label.recipientName }), {
      description: `${reasonOf(item)} — ${t(whyKey(item.lastError?.code))}`,
      duration: 12_000,
      action: { label: t('hero.sync.openStop'), onClick: () => navigate(`/hero/stops/${item.orderId}`) },
    });
  };

  // Rebind every render so the callbacks see the current router / language.
  startOutboxSync({ onSynced, onRefused });
}

// ---------------------------------------------------------------- header pill

/**
 * Sync state in the green header. `inline` (next to the hero code) only shows the
 * quiet "All synced ✓"; `bar` (its own row) shows waiting / offline / needs attention,
 * so the hero always reads the whole sentence.
 */
export function SyncPill({ variant }: { variant: 'inline' | 'bar' }) {
  const { t } = useI18n();
  const online = useOnline();
  const items = useOutbox();
  const s = outboxSummary(items);
  let tone: 'ok' | 'wait' | 'off' | 'bad' = 'ok';
  let label = t('hero.sync.pill.synced');
  let icon = <CloudCheck className="h-3.5 w-3.5" />;
  if (s.failed > 0) {
    tone = 'bad';
    label = tn(t, 'hero.sync.pill.failed', s.failed);
    icon = <TriangleAlert className="h-3.5 w-3.5" />;
  } else if (!online) {
    tone = 'off';
    label = s.waiting ? tn(t, 'hero.sync.pill.offline', s.waiting) : t('hero.sync.pill.offlineNone');
    icon = <CloudOff className="h-3.5 w-3.5" />;
  } else if (s.waiting > 0) {
    tone = 'wait';
    label = s.syncing ? t('hero.sync.pill.sending', { n: s.waiting }) : tn(t, 'hero.sync.pill.waiting', s.waiting);
    icon = s.syncing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="h-3.5 w-3.5" />;
  }
  if ((variant === 'inline') !== (tone === 'ok')) return null;
  return (
    <button
      type="button"
      onClick={openSyncSheet}
      aria-haspopup="dialog"
      aria-live="polite"
      className={cn(
        'relative inline-flex min-w-0 max-w-full items-center gap-1.5 font-bold ring-1 ring-inset transition active:scale-[.98]',
        variant === 'inline'
          ? // Compact on screen, 44 px to the thumb (the hit area extends past the pill).
            'h-6 shrink gap-1 rounded-full px-2 text-[11px] leading-none before:absolute before:-inset-x-1 before:-inset-y-[10px] before:content-[""]'
          : 'min-h-[44px] w-full justify-center rounded-2xl px-3 py-2 text-sm',
        tone === 'ok' && 'bg-white/10 text-turtle-50 ring-white/20',
        tone === 'wait' && 'bg-lime-300 text-turtle-950 ring-lime-200',
        tone === 'off' && 'bg-amber-300 text-ink-950 ring-amber-200',
        tone === 'bad' && 'bg-red-500 text-white ring-red-300/60',
      )}
    >
      {icon}
      <span className={variant === 'inline' ? 'truncate' : 'min-w-0'}>{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------- Today banner

/** Red banner on Today when the server refused offline actions. */
export function SyncAttentionBanner() {
  const { t, dir } = useI18n();
  const items = useOutbox();
  const failed = items.filter((i) => i.state === 'failed').length;
  if (!failed) return null;
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      onClick={openSyncSheet}
      role="alert"
      className="mb-3 flex min-h-[56px] w-full items-center gap-3 rounded-2xl bg-red-600 px-4 py-3 text-start text-white shadow-pop active:scale-[.99]"
    >
      <TriangleAlert className="h-6 w-6 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block font-bold leading-tight">{tn(t, 'hero.sync.attention', failed)}</span>
        <span className="block text-xs text-white/85">{t('hero.sync.attentionHint')}</span>
      </span>
      <Chevron className="h-5 w-5 shrink-0" />
    </button>
  );
}

/** Small badge on a stop row: waiting to sync / refused. */
export function SyncRowBadge({ sync }: { sync: 'waiting' | 'failed' | undefined }) {
  const { t } = useI18n();
  if (sync === 'waiting')
    return (
      <Badge tone="warning">
        <CloudUpload className="h-3 w-3" /> {t('hero.sync.badge.waiting')}
      </Badge>
    );
  if (sync === 'failed')
    return (
      <Badge tone="danger">
        <TriangleAlert className="h-3 w-3" /> {t('hero.sync.badge.failed')}
      </Badge>
    );
  return null;
}

// ---------------------------------------------------------------- one item

function ItemActions({ item, onDone, compact }: { item: OutboxItem; onDone?: () => void; compact?: boolean }) {
  const { t } = useI18n();
  const online = useOnline();
  const [otp, setOtp] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const code = item.lastError?.code;
  const needsOtp = item.state === 'failed' && !!code && OTP_CODES.includes(code) && item.kind === 'deliver';
  const tooOld = item.state === 'failed' && code === 'OCCURRED_AT_OUT_OF_RANGE';

  return (
    <div className="mt-3 space-y-2">
      {needsOtp && (
        <div className="flex gap-2">
          <Input
            aria-label={t('hero.otp.label')}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, ''))}
            className="ltr h-12 flex-1 text-center font-mono text-xl font-bold tracking-[0.4em]"
            placeholder="••••"
          />
          <Button
            className="h-12 shrink-0"
            icon={<KeyRound className="h-4 w-4" />}
            disabled={!/^\d{4,8}$/.test(otp)}
            onClick={() => {
              void retryOutboxItem(item.key, { body: { otp } });
              setOtp('');
              onDone?.();
            }}
          >
            {t('hero.sync.resend')}
          </Button>
        </div>
      )}
      <div className={cn('flex flex-wrap gap-2', compact && 'justify-end')}>
        {item.state === 'failed' && !needsOtp && (
          <Button size="lg" className="h-11" icon={<RefreshCw className="h-4 w-4" />} disabled={!online} onClick={() => { void retryOutboxItem(item.key, tooOld ? { sendOccurredAt: false } : undefined); onDone?.(); }}>
            {tooOld ? t('hero.sync.sendAsNow') : t('hero.sync.retry')}
          </Button>
        )}
        {!compact && (
          <Link to={`/hero/stops/${item.orderId}`} onClick={() => setSheet(false)} className="inline-flex h-11 items-center rounded-xl border border-ink-200 px-4 text-sm font-semibold text-ink-800 dark:border-ink-700 dark:text-ink-100">
            {t('hero.sync.openStop')}
          </Link>
        )}
        {item.state !== 'syncing' && (
          <Button size="lg" variant="ghost" className="h-11 text-red-600 dark:text-red-400" icon={<Trash2 className="h-4 w-4" />} onClick={() => setConfirmDiscard(true)}>
            {t('hero.sync.discard')}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        danger
        title={t('hero.sync.discardTitle')}
        description={t('hero.sync.discardHint')}
        confirmLabel={t('hero.sync.discard')}
        onConfirm={() => {
          void discardOutboxItem(item.key);
          setConfirmDiscard(false);
          toast.message(t('hero.sync.discarded'));
        }}
      >
        {item.kind === 'deliver' && item.cashCents > 0 && (
          <p className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200">
            <CircleAlert className="h-5 w-5 shrink-0" /> {t('hero.sync.discardCash', { amount: money(item.cashCents) })}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

function StateBadge({ item }: { item: OutboxItem }) {
  const { t } = useI18n();
  if (item.state === 'failed') return <Badge tone="danger"><TriangleAlert className="h-3 w-3" /> {t('hero.sync.state.failed')}</Badge>;
  if (item.state === 'syncing') return <Badge tone="info"><LoaderCircle className="h-3 w-3 animate-spin" /> {t('hero.sync.state.syncing')}</Badge>;
  return <Badge tone="warning"><CloudUpload className="h-3 w-3" /> {t('hero.sync.state.queued')}</Badge>;
}

function OutboxRow({ item }: { item: OutboxItem }) {
  const { t } = useI18n();
  const failed = item.state === 'failed';
  return (
    <li className={cn('rounded-2xl p-3 ring-1', failed ? 'bg-red-50 ring-red-200 dark:bg-red-950/60 dark:ring-red-900' : 'bg-white ring-ink-100 dark:bg-ink-900 dark:ring-ink-800')}>
      <div className="flex items-start gap-3">
        <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-full', item.kind === 'deliver' ? 'bg-turtle-100 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300')}>
          {item.kind === 'deliver' ? <PackageCheck className="h-5 w-5" /> : <X className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="truncate font-bold text-ink-900 dark:text-white">{item.label.recipientName}</p>
            <StateBadge item={item} />
          </div>
          <p className="text-sm text-ink-600 dark:text-ink-300">
            {item.kind === 'deliver' ? t('hero.sync.kind.deliver') : `${t('hero.sync.kind.fail')}${item.label.reason ? ` · ${t(`hero.reason.${item.label.reason}`)}` : ''}`}
            {item.kind === 'deliver' && item.collectCents > 0 && <> · <Money cents={item.collectCents} className="font-semibold" /></>}
          </p>
          <p className="text-xs text-ink-500">
            <Ltr>{item.label.trackingNumber}</Ltr> · {t('hero.sync.savedAt', { time: timeOnly(item.occurredAt) })}
            {item.state === 'queued' && item.attempts > 0 && item.nextAttemptAt > Date.now() && <> · {t('hero.sync.retryIn', { time: ago(new Date(item.nextAttemptAt)) })}</>}
          </p>
          {item.lastError && (
            <p className={cn('mt-1.5 text-sm', failed ? 'font-semibold text-red-800 dark:text-red-200' : 'text-ink-500')}>
              {failed ? reasonOf(item) : t('hero.sync.lastError', { reason: reasonOf(item) })}
            </p>
          )}
          {failed && <p className="mt-0.5 text-sm text-red-800/90 dark:text-red-200/90">{t(whyKey(item.lastError?.code))}</p>}
        </div>
      </div>
      <ItemActions item={item} />
    </li>
  );
}

// ---------------------------------------------------------------- the sheet

/** "Saved on this phone": every queued / refused action with its reason and what to do. Mounted once (header). */
export function SyncSheet() {
  const { t } = useI18n();
  const open = useSheetOpen();
  const online = useOnline();
  const items = useOutbox();
  const s = outboxSummary(items);
  const [durable, setDurable] = useState(true);
  useEffect(() => {
    if (open) void outboxDurable().then(setDurable);
  }, [open]);
  const failed = items.filter((i) => i.state === 'failed');
  const waiting = items.filter((i) => i.state !== 'failed');
  return (
    <Sheet
      open={open}
      onClose={() => setSheet(false)}
      title={t('hero.sync.title')}
      subtitle={!online ? t('hero.sync.subtitleOffline') : s.total ? t('hero.sync.subtitleOnline') : undefined}
      footer={
        s.waiting > 0 ? (
          <div className="pb-1">
            <Button size="xl" block disabled={!online || s.syncing} loading={s.syncing} icon={<RefreshCw className="h-5 w-5" />} onClick={syncNow}>
              {online ? t('hero.sync.syncNow') : t('hero.sync.pill.offlineNone')}
            </Button>
          </div>
        ) : undefined
      }
    >
      {!s.total ? (
        <div className="flex flex-col items-center py-8 text-center">
          <span className="grid h-16 w-16 place-items-center rounded-full bg-turtle-50 text-turtle-600 dark:bg-turtle-950"><CloudCheck className="h-8 w-8" /></span>
          <p className="mt-3 font-bold text-ink-900 dark:text-white">{t('hero.sync.pill.synced')}</p>
          <p className="mt-1 max-w-xs text-sm text-ink-500">{t('hero.sync.empty')}</p>
        </div>
      ) : (
        <div className="space-y-4 pb-2">
          {!durable && <p className="rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">{t('hero.sync.notDurable')}</p>}
          {failed.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-bold text-red-700 dark:text-red-300">{tn(t, 'hero.sync.attention', failed.length)}</h3>
              <ul className="space-y-2">{failed.map((i) => <OutboxRow key={i.key} item={i} />)}</ul>
            </section>
          )}
          {waiting.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-bold text-ink-600 dark:text-ink-300">{tn(t, 'hero.sync.pill.waiting', waiting.length)}</h3>
              <ul className="space-y-2">{waiting.map((i) => <OutboxRow key={i.key} item={i} />)}</ul>
            </section>
          )}
        </div>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------- stop screen

/** On the stop screen: this stop's action is saved on the phone / was refused. */
export function StopSyncCard({ item, className }: { item: OutboxItem; className?: string }) {
  const { t } = useI18n();
  const online = useOnline();
  if (item.state === 'failed') {
    return (
      <div className={cn('rounded-2xl bg-red-50 p-4 ring-1 ring-red-200 dark:bg-red-950 dark:ring-red-900', className)} role="alert">
        <p className="flex items-center gap-2 font-bold text-red-800 dark:text-red-200">
          <TriangleAlert className="h-5 w-5 shrink-0" />
          {t('hero.stop.sync.failedTitle')}
        </p>
        <p className="mt-1 text-sm font-semibold text-red-800 dark:text-red-200">
          {item.kind === 'deliver' ? t('hero.sync.kind.deliver') : t('hero.sync.kind.fail')} · {reasonOf(item)}
        </p>
        <p className="mt-0.5 text-sm text-red-800/90 dark:text-red-200/90">{t(whyKey(item.lastError?.code))}</p>
        <ItemActions item={item} compact />
      </div>
    );
  }
  const deliver = item.kind === 'deliver';
  return (
    <div className={cn('rounded-2xl p-4 text-white', deliver ? 'bg-turtle-600' : 'bg-amber-600', className)}>
      <div className="flex items-start gap-3">
        {item.state === 'syncing' ? <LoaderCircle className="h-7 w-7 shrink-0 animate-spin" /> : <CloudUpload className="h-7 w-7 shrink-0" />}
        <div className="min-w-0 flex-1">
          <p className="font-bold">{deliver ? t('hero.stop.sync.waitingDeliver') : t('hero.stop.sync.waitingFail')}</p>
          <p className="mt-0.5 text-sm text-white/90">
            {item.state === 'syncing' ? t('hero.stop.sync.sending') : t('hero.stop.sync.waitingHint', { time: timeOnly(item.occurredAt) })}
          </p>
          {deliver && item.cashCents > 0 && <p className="mt-1 text-sm font-semibold">{t('hero.stop.sync.cashNote', { amount: money(item.cashCents) })}</p>}
          {item.lastError && item.state === 'queued' && <p className="mt-1 text-xs text-white/80">{t('hero.sync.lastError', { reason: reasonOf(item) })}</p>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {online && item.state === 'queued' && (
          <button type="button" onClick={syncNow} className="inline-flex h-11 items-center gap-2 rounded-xl bg-white/20 px-4 text-sm font-bold ring-1 ring-inset ring-white/30 active:bg-white/30">
            <RefreshCw className="h-4 w-4" /> {t('hero.sync.syncNow')}
          </button>
        )}
        <Link to="/hero" className="inline-flex h-11 items-center rounded-xl bg-white px-4 text-sm font-bold text-ink-900">
          {t('hero.done.backToday')}
        </Link>
      </div>
    </div>
  );
}
