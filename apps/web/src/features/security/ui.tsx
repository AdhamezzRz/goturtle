import { useState, type ReactNode } from 'react';
import { Check, Copy, Download, Laptop, Monitor, Smartphone, Tablet } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { errorMessage, translate, useI18n } from '@/i18n';
import { Button, Input, QrCode } from '@/components/ui';
import type { TwoFactorSetup } from './api';
import './i18n';

/** Copies text and briefly shows a tick. */
export function CopyButton({ text, label, className }: { text: string; label?: string; className?: string }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      toast.error(t('sec.copyFailed'));
    }
  };
  return (
    <Button type="button" variant="outline" size="sm" className={className} onClick={copy} icon={done ? <Check className="h-4 w-4 text-turtle-600" /> : <Copy className="h-4 w-4" />}>
      {label ?? (done ? t('sec.copied') : t('sec.copy'))}
    </Button>
  );
}

/** Six-digit (or recovery) code field: big, left-to-right, one-time-code autofill. */
export function CodeInput({ value, onChange, recovery, id, autoFocus, invalid }: { value: string; onChange: (v: string) => void; recovery?: boolean; id?: string; autoFocus?: boolean; invalid?: boolean }) {
  const { t } = useI18n();
  return (
    <Input
      id={id}
      dir="ltr"
      value={value}
      autoFocus={autoFocus}
      invalid={invalid}
      autoComplete="one-time-code"
      inputMode={recovery ? 'text' : 'numeric'}
      maxLength={recovery ? 11 : 6}
      placeholder={recovery ? 'xxxxx-xxxxx' : '••••••'}
      aria-label={recovery ? t('sec.recoveryCode') : t('sec.code')}
      className="h-12 text-center font-mono text-xl tracking-[0.35em]"
      onChange={(e) => onChange(recovery ? e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') : e.target.value.replace(/\D/g, ''))}
    />
  );
}

export const codeReady = (code: string, recovery?: boolean) => (recovery ? code.replace(/-/g, '').length === 10 : /^\d{6}$/.test(code));

/** QR + manual key for an authenticator app. */
export function SetupKey({ setup }: { setup: TwoFactorSetup }) {
  const { t } = useI18n();
  const grouped = setup.secret.replace(/(.{4})/g, '$1 ').trim();
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
      <div className="shrink-0 rounded-2xl bg-white p-3 ring-1 ring-ink-100">
        <QrCode value={setup.otpauthUrl} size={156} />
      </div>
      <div className="min-w-0 flex-1 space-y-2 text-sm">
        <p className="text-ink-700 dark:text-ink-200">{t('sec.setup.scan')}</p>
        <p className="text-ink-500">{t('sec.setup.manual')}</p>
        <p dir="ltr" className="break-all rounded-lg bg-ink-50 px-3 py-2 text-start font-mono text-sm font-semibold tracking-wider text-ink-900 dark:bg-ink-800 dark:text-white">{grouped}</p>
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={setup.secret} label={t('sec.setup.copyKey')} />
          <span className="text-xs text-ink-400" dir="ltr">{setup.issuer} · {setup.account}</span>
        </div>
      </div>
    </div>
  );
}

/** The 10 one-time recovery codes, shown once, with copy and download. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const { t } = useI18n();
  const text = codes.join('\n');
  const download = () => {
    const blob = new Blob([`GoTurtle — ${t('sec.recovery.title')}\n\n${text}\n`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'goturtle-recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="space-y-3">
      <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-900">{t('sec.recovery.once')}</p>
      <ol dir="ltr" className="grid grid-cols-2 gap-2 rounded-xl bg-ink-50 p-3 font-mono text-sm font-semibold text-ink-900 dark:bg-ink-800 dark:text-white">
        {codes.map((c) => <li key={c} className="text-center">{c}</li>)}
      </ol>
      <div className="flex flex-wrap gap-2">
        <CopyButton text={text} label={t('sec.recovery.copy')} />
        <Button type="button" variant="outline" size="sm" icon={<Download className="h-4 w-4" />} onClick={download}>{t('sec.recovery.download')}</Button>
      </div>
    </div>
  );
}

export function DeviceIcon({ device, className }: { device: string | null; className?: string }) {
  const c = cn('h-5 w-5', className);
  if (device === 'Mobile') return <Smartphone className={c} />;
  if (device === 'Tablet') return <Tablet className={c} />;
  if (device === 'Desktop') return <Monitor className={c} />;
  return <Laptop className={c} />;
}

/** "Chrome on Windows" from the parsed session fields. */
export function deviceLabel(s: { browser: string | null; os: string | null }): string {
  // The API stores "Unknown browser" / "Unknown system" when the user agent says nothing useful.
  const browser = s.browser?.startsWith('Unknown') ? null : s.browser;
  const os = s.os?.startsWith('Unknown') ? null : s.os;
  if (browser && os) return translate('sec.device.on', { browser, os });
  return browser || os || translate('sec.device.unknown');
}

/** Translated message for sign-in errors, with the time left on a lock and the attempts left. */
export function signInErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const d = (err.details ?? {}) as { retryAfterSeconds?: number; scope?: 'ACCOUNT' | 'IP'; attemptsLeft?: number };
    if (err.code === 'ACCOUNT_LOCKED' && d.retryAfterSeconds) {
      const minutes = Math.ceil(d.retryAfterSeconds / 60);
      const wait = minutes >= 120 ? translate('sec.wait.hours', { n: Math.ceil(minutes / 60) }) : translate('sec.wait.minutes', { n: minutes });
      return translate(d.scope === 'IP' ? 'sec.locked.ip' : 'sec.locked.account', { wait });
    }
    if (err.code === 'INVALID_CREDENTIALS' && typeof d.attemptsLeft === 'number') {
      return d.attemptsLeft === 0 ? translate('sec.attempts.last') : translate('sec.attempts.left', { n: d.attemptsLeft });
    }
  }
  return errorMessage(err);
}

export function Steps({ step, labels }: { step: number; labels: ReactNode[] }) {
  return (
    <ol className="mb-5 flex items-center gap-2 text-xs font-semibold">
      {labels.map((l, i) => (
        <li key={i} className={cn('flex items-center gap-1.5', i <= step ? 'text-turtle-700 dark:text-lime-300' : 'text-ink-400')}>
          <span className={cn('grid h-5 w-5 place-items-center rounded-full text-[11px]', i < step ? 'bg-turtle-600 text-white' : i === step ? 'bg-lime-300 text-turtle-900' : 'bg-ink-100 text-ink-500 dark:bg-ink-800')}>{i < step ? <Check className="h-3 w-3" /> : i + 1}</span>
          {l}
          {i < labels.length - 1 && <span className="mx-1 h-px w-4 bg-ink-200 dark:bg-ink-700" />}
        </li>
      ))}
    </ol>
  );
}
