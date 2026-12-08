import { useState, type ReactNode } from 'react';
import { BellOff, Building, Clock, DoorOpen, Landmark, PhoneCall, Smartphone, Users } from 'lucide-react';
import { cn } from '@/lib/cn';
import { phone as formatPhone } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Badge, Checkbox, Field, Input, StateBadge, Switch, Textarea, type BadgeTone } from '@/components/ui';
import type { LeaveWith, PreferenceValues, ReturnReason, ReturnStatus, TimeWindow, Windows } from './types';
import './i18n';

export const EMPTY_PREFS: PreferenceValues = {
  leaveWith: 'NONE', leaveWithName: null, safePlaceNote: null, callBeforeArrival: false, doNotRingBell: false, timeWindow: 'ANY', altPhone: null, landmark: null,
};
export const isEmptyPrefs = (p: PreferenceValues | null | undefined) => !p || (Object.keys(EMPTY_PREFS) as Array<keyof PreferenceValues>).every((k) => (p[k] ?? EMPTY_PREFS[k]) === EMPTY_PREFS[k]);

export function Ltr({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('ltr inline-block', className)}>{children}</span>;
}

/** The customer's choices as short chips (hero banner, Ops panel, tracking card). */
export function PreferenceChips({ p, windows, size = 'md' }: { p: PreferenceValues; windows: Windows; size?: 'md' | 'lg' }) {
  const { t } = useI18n();
  const items: Array<{ key: string; icon: ReactNode; label: ReactNode; strong?: boolean }> = [];
  if (p.leaveWith === 'DOORMAN') items.push({ key: 'lw', icon: <Building />, label: t('cx.prefs.chip.doorman', { name: p.leaveWithName ?? '' }), strong: true });
  if (p.leaveWith === 'NEIGHBOUR') items.push({ key: 'lw', icon: <Users />, label: t('cx.prefs.chip.neighbour', { name: p.leaveWithName ?? '' }), strong: true });
  if (p.callBeforeArrival) items.push({ key: 'call', icon: <PhoneCall />, label: t('cx.prefs.callBefore'), strong: true });
  if (p.doNotRingBell) items.push({ key: 'bell', icon: <BellOff />, label: t('cx.prefs.noBell'), strong: true });
  if (p.timeWindow !== 'ANY') {
    const w = windows[p.timeWindow];
    items.push({ key: 'win', icon: <Clock />, label: <>{t(`cx.prefs.win.${p.timeWindow}`)} · <Ltr>{w.from}–{w.to}</Ltr></> });
  }
  if (p.safePlaceNote) items.push({ key: 'safe', icon: <DoorOpen />, label: p.safePlaceNote });
  if (p.landmark) items.push({ key: 'lm', icon: <Landmark />, label: p.landmark });
  if (p.altPhone) items.push({ key: 'alt', icon: <Smartphone />, label: <>{t('cx.prefs.chip.alt')} <Ltr>{formatPhone(p.altPhone)}</Ltr></> });
  return (
    <ul className={cn('flex flex-wrap gap-1.5', size === 'lg' && 'gap-2')}>
      {items.map((it) => (
        <li
          key={it.key}
          className={cn(
            'inline-flex max-w-full items-center gap-1.5 rounded-xl px-2.5 py-1 text-sm [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0',
            it.strong ? 'bg-turtle-50 font-semibold text-turtle-800 dark:bg-turtle-950 dark:text-turtle-200' : 'bg-ink-50 text-ink-700 dark:bg-ink-800 dark:text-ink-200',
            size === 'lg' && 'px-3 py-1.5 text-base',
          )}
        >
          {it.icon}
          <span className="min-w-0 break-words">{it.label}</span>
        </li>
      ))}
    </ul>
  );
}

const LEAVE: LeaveWith[] = ['NONE', 'DOORMAN', 'NEIGHBOUR'];
const WINDOWS: TimeWindow[] = ['ANY', 'MORNING', 'AFTERNOON', 'EVENING'];

/** Editable form (tracking page modal and Ops "record by phone"). */
export function PreferencesForm({ value, onChange, windows, errors, remember }: {
  value: PreferenceValues;
  onChange: (v: PreferenceValues) => void;
  windows: Windows;
  errors?: Partial<Record<keyof PreferenceValues, string>>;
  remember?: { checked: boolean; onChange: (v: boolean) => void };
}) {
  const { t } = useI18n();
  const set = <K extends keyof PreferenceValues>(k: K, v: PreferenceValues[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('cx.prefs.leaveWith')}</legend>
        <div className="grid grid-cols-3 gap-2" role="radiogroup">
          {LEAVE.map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={value.leaveWith === l}
              onClick={() => set('leaveWith', l)}
              className={cn(
                'min-h-[48px] rounded-xl px-2 py-2 text-sm font-semibold ring-2 transition',
                value.leaveWith === l ? 'bg-turtle-600 text-white ring-turtle-600' : 'bg-white text-ink-700 ring-ink-100 hover:ring-ink-200 dark:bg-ink-800 dark:text-ink-100 dark:ring-ink-700',
              )}
            >
              {t(`cx.prefs.leave.${l}`)}
            </button>
          ))}
        </div>
      </fieldset>
      {value.leaveWith !== 'NONE' && (
        <Field label={t('cx.prefs.leaveWithName')} error={errors?.leaveWithName} required>
          {(id) => <Input id={id} maxLength={100} value={value.leaveWithName ?? ''} placeholder={t('cx.prefs.leaveWithNamePh')} onChange={(e) => set('leaveWithName', e.target.value)} invalid={!!errors?.leaveWithName} />}
        </Field>
      )}
      <div className="space-y-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-800/60">
        <Switch checked={value.callBeforeArrival} onChange={(v) => set('callBeforeArrival', v)} label={t('cx.prefs.callBefore')} />
        <div><Switch checked={value.doNotRingBell} onChange={(v) => set('doNotRingBell', v)} label={t('cx.prefs.noBell')} /></div>
      </div>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('cx.prefs.window')}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup">
          {WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={value.timeWindow === w}
              onClick={() => set('timeWindow', w)}
              className={cn(
                'flex min-h-[52px] flex-col items-center justify-center rounded-xl px-2 py-1.5 text-sm font-semibold ring-2 transition',
                value.timeWindow === w ? 'bg-turtle-600 text-white ring-turtle-600' : 'bg-white text-ink-700 ring-ink-100 hover:ring-ink-200 dark:bg-ink-800 dark:text-ink-100 dark:ring-ink-700',
              )}
            >
              {t(`cx.prefs.win.${w}`)}
              {w !== 'ANY' && <span className="ltr text-[11px] font-medium opacity-80">{windows[w].from}–{windows[w].to}</span>}
            </button>
          ))}
        </div>
      </fieldset>
      <Field label={t('cx.prefs.safePlace')} error={errors?.safePlaceNote}>
        {(id) => <Textarea id={id} maxLength={200} rows={2} className="min-h-[64px]" value={value.safePlaceNote ?? ''} placeholder={t('cx.prefs.safePlacePh')} onChange={(e) => set('safePlaceNote', e.target.value)} />}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('cx.prefs.landmark')} error={errors?.landmark}>
          {(id) => <Input id={id} maxLength={200} value={value.landmark ?? ''} placeholder={t('cx.prefs.landmarkPh')} onChange={(e) => set('landmark', e.target.value)} />}
        </Field>
        <Field label={t('cx.prefs.altPhone')} error={errors?.altPhone}>
          {(id) => <Input id={id} type="tel" inputMode="tel" dir="ltr" maxLength={20} value={value.altPhone ?? ''} placeholder="01xxxxxxxxx" onChange={(e) => set('altPhone', e.target.value)} invalid={!!errors?.altPhone} />}
        </Field>
      </div>
      {remember && <Checkbox checked={remember.checked} onChange={(e) => remember.onChange(e.target.checked)} label={t('cx.prefs.rememberMe')} />}
    </div>
  );
}

/** Sends only the fields the API accepts, with empty strings as null. */
export function preferencesBody(v: PreferenceValues) {
  const s = (x: string | null) => (x && x.trim() ? x.trim() : undefined);
  return {
    leaveWith: v.leaveWith,
    leaveWithName: v.leaveWith === 'NONE' ? undefined : s(v.leaveWithName),
    safePlaceNote: s(v.safePlaceNote),
    callBeforeArrival: v.callBeforeArrival,
    doNotRingBell: v.doNotRingBell,
    timeWindow: v.timeWindow,
    altPhone: s(v.altPhone),
    landmark: s(v.landmark),
  };
}

/** Maps an API error to the form field it belongs to. */
export function fieldOf(err: unknown): keyof PreferenceValues | null {
  const e = err as { code?: string; details?: { field?: string } };
  if (e?.details?.field) return e.details.field as keyof PreferenceValues;
  if (e?.code === 'LEAVE_WITH_NAME_REQUIRED') return 'leaveWithName';
  if (e?.code === 'ALT_PHONE_SAME' || e?.code === 'INVALID_PHONE') return 'altPhone';
  return null;
}

const RETURN_TONES: Record<ReturnStatus, BadgeTone> = { REQUESTED: 'warning', APPROVED: 'progress', REJECTED: 'danger', CANCELLED: 'neutral', COMPLETED: 'success' };

export function ReturnStatusBadge({ status }: { status: ReturnStatus }) {
  const { t } = useI18n();
  return <StateBadge value={status} map={RETURN_TONES} label={t(`cx.ret.status.${status}`)} />;
}

export function TypeBadge({ type }: { type: 'RETURN' | 'EXCHANGE' }) {
  const { t } = useI18n();
  return <Badge tone={type === 'EXCHANGE' ? 'info' : 'neutral'}>{t(`cx.ret.type.${type}`)}</Badge>;
}

/** Local open/close state helper for small modals. */
export function useOpen(initial = false) {
  const [open, setOpen] = useState(initial);
  return { open, show: () => setOpen(true), hide: () => setOpen(false) };
}

/** Multi-select of return reasons (brand policy). */
export function ReasonChips({ options, value, onChange, disabled }: { options: ReturnReason[]; value: ReturnReason[]; onChange: (v: ReturnReason[]) => void; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <div role="group" className="flex flex-wrap gap-1.5">
      {options.map((r) => {
        const on = value.includes(r);
        return (
          <button
            key={r}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? value.filter((x) => x !== r) : [...value, r])}
            className={cn(
              'rounded-full px-3 py-1.5 text-sm font-medium ring-1 transition-colors disabled:cursor-not-allowed disabled:opacity-60',
              on ? 'bg-turtle-600 text-white ring-turtle-600 dark:bg-turtle-500 dark:ring-turtle-500' : 'bg-white text-ink-700 ring-ink-200 hover:bg-ink-50 dark:bg-ink-900 dark:text-ink-200 dark:ring-ink-700 dark:hover:bg-ink-800',
            )}
          >
            {t(`cx.ret.reason.${r}`)}
          </button>
        );
      })}
    </div>
  );
}
