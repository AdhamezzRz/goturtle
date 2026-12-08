import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, CheckCircle2, Clock3, Copy, FileText, ImageIcon, Loader2, MessageCircle, RefreshCcw, Upload, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { ArchMark } from '@/components/brand';
import { Logo } from '@/components/layout/Brand';
import { LanguageToggle, ThemeToggle } from '@/components/layout/Controls';
import { Badge, Button, Input, Timeline, type BadgeTone } from '@/components/ui';
import { cn } from '@/lib/cn';
import { dateTime } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { uploadApplicantDocument, type AppDocument, type AppEvent, type ApplicantKind, type DocStatus, type DocType } from './api';
import './i18n';

/* ------------------------------------------------------------------ public page frame */

/** Cream canvas with the logo, the growth links and the language / theme toggles. */
export function PublicShell({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useI18n();
  return (
    <div className="min-h-screen overflow-x-hidden bg-cream text-ink-950 dark:bg-ink-950 dark:text-white">
      <header className="relative z-10 mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-5">
        <Link to="/" aria-label="GoTurtle"><Logo size="sm" className="sm:hidden" /><Logo className="hidden sm:inline-flex" /></Link>
        <nav className="hidden items-center gap-6 text-sm font-medium text-ink-700 dark:text-ink-200 md:flex">
          <Link to="/pricing" className="hover:text-turtle-700 dark:hover:text-lime-300">{t('growth.nav.pricing')}</Link>
          <Link to="/signup" className="hover:text-turtle-700 dark:hover:text-lime-300">{t('growth.nav.signup')}</Link>
          <Link to="/join" className="hover:text-turtle-700 dark:hover:text-lime-300">{t('growth.nav.join')}</Link>
        </nav>
        <div className="flex items-center gap-1">
          <LanguageToggle />
          <ThemeToggle />
          <Link to="/login" className="hidden sm:block"><Button size="sm" variant="secondary">{t('growth.nav.login')}</Button></Link>
        </div>
      </header>
      <main className={cn('relative mx-auto max-w-6xl px-4 pb-16 sm:px-5', className)}>{children}</main>
      <footer className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-5 gap-y-2 px-4 py-8 text-sm text-ink-500 md:hidden">
        <Link to="/pricing" className="hover:underline">{t('growth.nav.pricing')}</Link>
        <Link to="/signup" className="hover:underline">{t('growth.nav.signup')}</Link>
        <Link to="/join" className="hover:underline">{t('growth.nav.join')}</Link>
        <Link to="/login" className="hover:underline">{t('growth.nav.login')}</Link>
      </footer>
    </div>
  );
}

/** Big page title used on the public pages. */
export function PublicTitle({ kicker, title, body }: { kicker?: ReactNode; title: ReactNode; body?: ReactNode }) {
  return (
    <div className="max-w-2xl">
      {kicker && (
        <span className="inline-flex items-center gap-2 rounded-full bg-lime-300 px-3 py-1 text-xs font-semibold text-turtle-900 sm:text-sm">
          <ArchMark className="h-3.5 w-3.5" /> {kicker}
        </span>
      )}
      <h1 className="mt-4 font-display text-3xl font-semibold leading-tight tracking-tight sm:text-5xl">{title}</h1>
      {body && <p className="mt-3 text-base leading-relaxed text-ink-600 dark:text-ink-300 sm:text-lg">{body}</p>}
    </div>
  );
}

/** White panel on the cream canvas. */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('rounded-3xl bg-white p-5 shadow-card ring-1 ring-ink-900/5 dark:bg-ink-900 dark:ring-white/10 sm:p-7', className)}>{children}</section>;
}

/** Numbered steps of a long form. */
export function Steps({ steps, current, onPick }: { steps: string[]; current: number; onPick?: (i: number) => void }) {
  return (
    <ol className="flex gap-1.5 sm:gap-2" aria-label="steps">
      {steps.map((s, i) => (
        <li key={s} className="min-w-0 flex-1">
          <button
            type="button"
            disabled={!onPick || i > current}
            onClick={() => onPick?.(i)}
            className="group block w-full text-start disabled:cursor-default"
            aria-current={i === current ? 'step' : undefined}
          >
            <span className={cn('block h-1.5 rounded-full transition-colors', i < current ? 'bg-turtle-600' : i === current ? 'bg-lime-300' : 'bg-ink-200 dark:bg-ink-700')} />
            <span className={cn('mt-2 hidden truncate text-xs font-semibold sm:block', i === current ? 'text-ink-900 dark:text-white' : 'text-ink-500')}>{i + 1}. {s}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------------ documents */

const DOC_TONE: Record<DocStatus, BadgeTone> = { PENDING: 'warning', ACCEPTED: 'success', REJECTED: 'danger' };
export function DocStatusBadge({ status }: { status: DocStatus }) {
  const { t } = useI18n();
  return <Badge tone={DOC_TONE[status]} dot>{t(`growth.docStatus.${status}`)}</Badge>;
}

const isImage = (mime: string) => mime.startsWith('image/');

/** One document slot: pick a photo / PDF, it uploads at once and shows a preview. */
export function DocumentSlot({
  kind, type, url, mime, onUploaded, maxMb, accept, status, note, compact,
}: {
  kind: ApplicantKind; type: DocType; url: string | null; mime?: string | null; onUploaded: (doc: { url: string; mimeType: string }) => void;
  maxMb: number; accept: string[]; status?: DocStatus; note?: string | null; compact?: boolean;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    if (!accept.includes(file.type)) return toast.error(t('growth.doc.badType'));
    if (file.size > maxMb * 1024 * 1024) return toast.error(t('growth.doc.tooBig', { mb: maxMb }));
    setBusy(true);
    try {
      const saved = await uploadApplicantDocument(kind, file);
      onUploaded({ url: saved.url, mimeType: saved.mimeType });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const rejected = status === 'REJECTED';
  return (
    <div className={cn('flex items-center gap-3 rounded-2xl border p-3 transition-colors', rejected ? 'border-red-200 bg-red-50/60 dark:border-red-900 dark:bg-red-950/30' : url ? 'border-turtle-200 bg-turtle-50/50 dark:border-turtle-900 dark:bg-turtle-950/30' : 'border-dashed border-ink-200 dark:border-ink-700')}>
      <DocThumb url={url} mime={mime ?? null} size={compact ? 44 : 56} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-ink-900 dark:text-white">{t(`growth.doc.${type}`)}</p>
        {rejected && note ? <p className="text-xs font-medium text-red-700 dark:text-red-300">{note}</p>
          : <p className="truncate text-xs text-ink-500">{url ? t('growth.doc.ready') : t(`growth.docHint.${type}`)}</p>}
        {status && status !== 'REJECTED' && <div className="mt-1"><DocStatusBadge status={status} /></div>}
      </div>
      <input ref={input} type="file" accept={accept.join(',')} className="sr-only" onChange={(e) => void pick(e.target.files?.[0])} aria-label={t(`growth.doc.${type}`)} />
      <Button size="sm" variant={url && !rejected ? 'outline' : 'primary'} loading={busy} icon={url ? <RefreshCcw className="h-4 w-4" /> : <Upload className="h-4 w-4" />} onClick={() => input.current?.click()}>
        <span className="hidden sm:inline">{url ? t('growth.doc.replace') : t('growth.doc.upload')}</span>
      </Button>
    </div>
  );
}

export function DocThumb({ url, mime, size = 56 }: { url: string | null; mime: string | null; size?: number }) {
  const box = 'grid shrink-0 place-items-center overflow-hidden rounded-xl bg-ink-100 text-ink-400 dark:bg-ink-800';
  if (!url) return <span className={box} style={{ width: size, height: size }}><ImageIcon className="h-5 w-5" /></span>;
  if (mime && !isImage(mime)) return <a href={url} target="_blank" rel="noreferrer" className={cn(box, 'text-red-600')} style={{ width: size, height: size }}><FileText className="h-6 w-6" /></a>;
  return <a href={url} target="_blank" rel="noreferrer" className={box} style={{ width: size, height: size }}><img src={url} alt="" className="h-full w-full object-cover" loading="lazy" /></a>;
}

/** Applicant view of the current documents, with re-upload where allowed. */
export function ApplicantDocuments({
  kind, docs, required, canUpload, maxMb, accept, onReplace,
}: {
  kind: ApplicantKind; docs: AppDocument[]; required: DocType[]; canUpload: boolean; maxMb: number; accept: string[]; onReplace: (type: DocType, url: string) => Promise<unknown>;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2.5">
      {required.map((type) => {
        const d = docs.find((x) => x.type === type);
        if (!canUpload) {
          return (
            <div key={type} className="flex items-center gap-3 rounded-2xl border border-ink-100 p-3 dark:border-ink-800">
              <DocThumb url={d?.url ?? null} mime={d?.mimeType ?? null} size={44} />
              <p className="min-w-0 flex-1 truncate text-sm font-semibold">{t(`growth.doc.${type}`)}</p>
              {d ? <DocStatusBadge status={d.status} /> : <Badge tone="danger">{t('growth.doc.missing')}</Badge>}
            </div>
          );
        }
        return (
          <DocumentSlot
            key={type} kind={kind} type={type} url={d?.url ?? null} mime={d?.mimeType} status={d?.status} note={d?.reviewNote} maxMb={maxMb} accept={accept} compact
            onUploaded={async (up) => {
              try {
                await onReplace(type, up.url);
                toast.success(t('growth.doc.replaced'));
              } catch (err) {
                toast.error(errorMessage(err));
              }
            }}
          />
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ timeline */

export function ApplicationTimeline({ events, statusKey }: { events: AppEvent[]; statusKey: (s: string) => string }) {
  const { t } = useI18n();
  if (!events.length) return <p className="text-sm text-ink-500">{t('growth.timeline.empty')}</p>;
  return (
    <Timeline
      items={events.map((e) => {
        const tone = e.kind === 'NOTE' ? 'muted' : e.toStatus === 'REJECTED' ? 'danger' : e.toStatus === 'CHANGES_REQUESTED' ? 'warning' : e.toStatus === 'ACCEPTED' || e.toStatus === 'APPROVED' || e.toStatus === 'ACTIVATED' ? 'success' : 'default';
        const title =
          e.kind === 'NOTE' ? t('growth.timeline.note')
          : e.kind === 'DOCUMENT' ? t(`growth.timeline.doc.${e.toStatus ?? 'UPLOADED'}`, { doc: t(`growth.doc.${e.fromStatus}`) })
          : t('growth.timeline.status', { status: statusKey(e.toStatus ?? '') });
        return {
          id: e.id, tone, title,
          time: dateTime(e.createdAt),
          body: e.body || e.authorName ? <>{e.body && <p className="whitespace-pre-line">{e.body}</p>}{e.authorName && <p className="text-xs text-ink-400">{e.authorName}{e.internal ? ` · ${t('growth.timeline.internal')}` : ''}</p>}</> : undefined,
        };
      })}
    />
  );
}

/* ------------------------------------------------------------------ status hero */

export function StatusHero({ tone, icon, title, body, children }: { tone: 'wait' | 'action' | 'good' | 'bad'; icon?: ReactNode; title: ReactNode; body?: ReactNode; children?: ReactNode }) {
  const styles = {
    wait: 'bg-turtle-600 text-white',
    action: 'bg-lime-300 text-turtle-950',
    good: 'bg-turtle-700 text-white',
    bad: 'bg-ink-950 text-white',
  }[tone];
  const fallback = { wait: <Clock3 />, action: <RefreshCcw />, good: <CheckCircle2 />, bad: <XCircle /> }[tone];
  return (
    <div className={cn('relative overflow-hidden rounded-3xl p-6 sm:p-8', styles)}>
      <ArchMark className="pointer-events-none absolute -bottom-10 -end-10 h-48 w-48 opacity-10" />
      <div className="relative flex items-start gap-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-white/15 [&>svg]:h-6 [&>svg]:w-6">{icon ?? fallback}</span>
        <div className="min-w-0">
          <h2 className="font-display text-2xl font-semibold leading-tight sm:text-3xl">{title}</h2>
          {body && <div className="mt-2 text-sm leading-relaxed opacity-90 sm:text-base">{body}</div>}
          {children}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ phone + OTP */

/** Phone number with a "send code" button and the code box (dev code shown when the server exposes it). */
export function PhoneOtp({
  phone, onPhone, code, onCode, onSend, sending, sent, devCode, disabled, error,
}: {
  phone: string; onPhone: (v: string) => void; code: string; onCode: (v: string) => void; onSend: () => void;
  sending: boolean; sent: boolean; devCode?: string | null; disabled?: boolean; error?: string;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="gt-phone" className="mb-1.5 block text-sm font-medium text-ink-700 dark:text-ink-200">{t('growth.f.phone')}</label>
        <div className="flex gap-2">
          <Input id="gt-phone" className="ltr min-w-0 flex-1" inputMode="tel" autoComplete="tel" placeholder="01xxxxxxxxx" value={phone} disabled={disabled} onChange={(e) => onPhone(e.target.value)} invalid={!!error} />
          <Button variant={sent ? 'outline' : 'primary'} loading={sending} disabled={disabled || phone.replace(/\D/g, '').length < 10} onClick={onSend}>
            {sent ? t('growth.otp.resend') : t('growth.otp.send')}
          </Button>
        </div>
        {error ? <p className="mt-1 text-xs font-medium text-red-600">{error}</p> : <p className="mt-1 text-xs text-ink-500">{t('growth.otp.hint')}</p>}
      </div>
      {sent && (
        <div>
          <label htmlFor="gt-otp" className="mb-1.5 block text-sm font-medium text-ink-700 dark:text-ink-200">{t('growth.otp.code')}</label>
          <Input id="gt-otp" className="ltr max-w-[12rem] text-center font-mono text-lg tracking-[.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => onCode(e.target.value.replace(/\D/g, ''))} />
          {devCode && (
            <p className="mt-1 text-xs text-ink-400">
              {t('growth.otp.dev')}: <button type="button" className="ltr font-mono font-semibold text-ink-600 underline dark:text-ink-300" onClick={() => onCode(devCode)}>{devCode}</button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ share */

export function CopyLink({ value, label }: { value: string; label?: string }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch {
      toast.error(t('growth.share.copyFailed'));
    }
  };
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-xl bg-ink-50 p-1.5 ps-3 dark:bg-ink-800">
      {label && <span className="shrink-0 text-xs font-semibold text-ink-500">{label}</span>}
      <span className="ltr min-w-0 flex-1 truncate font-mono text-xs text-ink-700 dark:text-ink-200" title={value}>{value}</span>
      <Button size="xs" variant="outline" onClick={() => void copy()} icon={done ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}>{done ? t('action.copied') : t('action.copy')}</Button>
    </div>
  );
}

export function WhatsAppShare({ text, label, className }: { text: string; label: string; className?: string }) {
  return (
    <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" className={cn('inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#1f8f4e] px-4 text-sm font-semibold text-white hover:bg-[#187a42]', className)}>
      <MessageCircle className="h-4 w-4" /> {label}
    </a>
  );
}

export function Spinner() {
  return <Loader2 className="h-5 w-5 animate-spin text-turtle-600" />;
}
