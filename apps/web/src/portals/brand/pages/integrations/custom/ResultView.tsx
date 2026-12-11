import type { ReactNode } from 'react';
import { AlertTriangle, Ban, CheckCircle2, Copy as CopyIcon, MapPin, Package, Phone, User, XCircle } from 'lucide-react';
import { cn } from '@/lib/cn';
import { phone as formatPhone } from '@/lib/format';
import { translate, useI18n } from '@/i18n';
import { Money } from '@/portals/brand/components/common';
import type { CustomBatchResult, CustomResult } from './types';

type Tone = 'ok' | 'warn' | 'bad' | 'muted';
const TONE: Record<string, Tone> = {
  would_create: 'ok', created: 'ok', cancelled: 'ok', would_cancel: 'warn', duplicate: 'warn', ignored: 'muted', not_cancelled: 'muted', rejected: 'bad', unmapped: 'bad',
};
const toneBox: Record<Tone, string> = {
  ok: 'bg-turtle-50 text-turtle-900 dark:bg-turtle-950 dark:text-turtle-100',
  warn: 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-100',
  bad: 'bg-red-50 text-red-900 dark:bg-red-950/60 dark:text-red-100',
  muted: 'bg-ink-100 text-ink-800 dark:bg-ink-800 dark:text-ink-100',
};
const toneIcon: Record<Tone, ReactNode> = {
  ok: <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />,
  warn: <CopyIcon className="mt-0.5 h-5 w-5 shrink-0" />,
  bad: <XCircle className="mt-0.5 h-5 w-5 shrink-0" />,
  muted: <Ban className="mt-0.5 h-5 w-5 shrink-0" />,
};

/** Plain-language explanation of a rejection code, with the server's own sentence as the detail. */
export function rejectionText(r: Pick<CustomResult, 'code' | 'reason'>): { text: string; detail: string | null } {
  const key = `brand.custom.reject.${r.code ?? ''}`;
  const known = translate(key);
  const detail = r.reason ? r.reason.replace(/^[A-Z_]+:\s*/, '') : null;
  if (r.code && known !== key) return { text: known, detail };
  return { text: detail ?? translate('brand.custom.reject.generic'), detail: null };
}

/**
 * The connection's stored "last problem" (`<reference>: <CODE>: <message>`) in the
 * reader's language, with the server's sentence kept as the detail.
 */
export function LastError({ value, className }: { value: string; className?: string }) {
  const m = /^(.*?):\s*([A-Z][A-Z_]+):\s*([\s\S]*)$/.exec(value);
  const why = m ? rejectionText({ code: m[2], reason: m[3] }) : null;
  if (!m || !why) return <span className={cn('min-w-0 break-words', className)} dir="auto">{value}</span>;
  return (
    <span className={cn('min-w-0', className)}>
      <bdi className="font-mono font-semibold">{m[1]}</bdi> — {why.text}
      {why.detail && <span className="mt-0.5 block break-words text-xs opacity-80" dir="auto">{why.detail}</span>}
    </span>
  );
}

/** The outcome of mapping one order: the would-be shipment, or exactly why not. */
export function ResultView({ result, compact }: { result: CustomResult; compact?: boolean }) {
  const { t, locale } = useI18n();
  const tone = TONE[result.action] ?? 'muted';
  const failed = result.action === 'rejected' || result.action === 'unmapped';
  const why = failed ? rejectionText(result) : null;
  const o = result.order;
  const title = t(`brand.custom.preview.${result.action}`);
  return (
    <div className="min-w-0 space-y-3">
      <div className={cn('flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-sm', toneBox[tone])} role="status">
        {toneIcon[tone]}
        <div className="min-w-0">
          <p className="font-semibold">{title}</p>
          {why && <p className="mt-1">{why.text}</p>}
          {why?.detail && <p className="mt-1 break-words text-xs opacity-80" dir="auto">{why.detail}</p>}
          {!failed && result.reason && <p className="mt-1 break-words text-xs opacity-90" dir="auto">{result.reason}</p>}
          {result.trackingNumber && <p className="mt-1 text-xs">{t('brand.custom.preview.tracking')}: <span className="ltr font-mono font-semibold">{result.trackingNumber}</span></p>}
        </div>
      </div>
      {o && (
        <dl className={cn('grid gap-3 text-sm', compact ? 'grid-cols-1' : 'grid-cols-1')}>
          <Line icon={<User className="h-4 w-4" />} label={t('brand.custom.preview.recipient')}>
            <bdi className="font-medium text-ink-900 dark:text-white">{o.recipient.name}</bdi>
            <span className="ltr flex items-center gap-1 text-ink-600 dark:text-ink-300"><Phone className="h-3 w-3" />{formatPhone(o.recipient.phone)}{o.recipient.altPhone ? ` · ${formatPhone(o.recipient.altPhone)}` : ''}</span>
          </Line>
          <Line icon={<MapPin className="h-4 w-4" />} label={t('brand.custom.preview.address')}>
            <bdi className="break-words text-ink-900 dark:text-white">{[o.address.line, o.address.building, o.address.floor, o.address.apartment, o.address.landmark].filter(Boolean).join(' · ')}</bdi>
            {o.zone && <span className="text-xs text-turtle-700 dark:text-turtle-400">{t('brand.custom.preview.zone')}: {locale === 'ar' && o.zone.nameAr ? o.zone.nameAr : o.zone.name}</span>}
          </Line>
          <Line icon={<Package className="h-4 w-4" />} label={t('brand.custom.preview.parcel')}>
            {o.package.description && <bdi className="break-words text-ink-900 dark:text-white">{o.package.description}</bdi>}
            <span className="text-ink-600 dark:text-ink-300">{t('brand.custom.preview.pieces', { n: o.package.itemsCount, kg: Math.round(o.package.weightGrams / 10) / 100 })}</span>
          </Line>
          <div className="rounded-xl border border-ink-100 p-3 dark:border-ink-800">
            {o.paymentMethod === 'COD' ? (
              <div className="flex items-baseline justify-between gap-3"><dt className="text-ink-500">{t('brand.custom.preview.collect')}</dt><dd className="font-display text-lg font-bold text-ink-900 dark:text-white"><Money cents={o.collectCents ?? o.codAmountCents} /></dd></div>
            ) : (
              <p className="font-medium text-ink-800 dark:text-ink-100">{t('brand.custom.preview.prepaid')}</p>
            )}
            {o.totalFeesCents != null && <div className="mt-1 flex items-baseline justify-between gap-3 text-xs text-ink-500"><dt>{t('brand.custom.preview.fees')}</dt><dd><Money cents={o.totalFeesCents} /></dd></div>}
          </div>
          <div className="text-xs text-ink-500">
            {o.reference ? <p>{t('brand.custom.preview.reference')}: <bdi className="ltr font-mono font-semibold text-ink-800 dark:text-ink-100">{o.reference}</bdi></p> : <p className="flex items-start gap-1.5 text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{t('brand.custom.preview.noReference')}</p>}
            {o.notes && <p className="mt-1 break-words">{t('brand.custom.preview.notes')}: <bdi className="text-ink-800 dark:text-ink-100">{o.notes}</bdi></p>}
          </div>
        </dl>
      )}
    </div>
  );
}

function Line({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2.5">
      <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-ink-100 text-ink-500 dark:bg-ink-800">{icon}</span>
      <div className="min-w-0">
        <dt className="text-xs text-ink-400">{label}</dt>
        <dd className="flex min-w-0 flex-col gap-0.5">{children}</dd>
      </div>
    </div>
  );
}

/** A dry-run answer from the real inbound path: one order or a list. */
export function TestResult({ result }: { result: CustomResult | CustomBatchResult }) {
  const { t } = useI18n();
  if (!('results' in result)) return <ResultView result={result} />;
  return (
    <div className="space-y-4">
      <p className="text-sm font-semibold text-ink-800 dark:text-ink-100">{t('brand.custom.test.batch', { n: result.count })}</p>
      {result.results.slice(0, 10).map((r) => (
        <div key={r.index} className="rounded-xl border border-ink-100 p-3 dark:border-ink-800">
          <p className="mb-2 text-xs font-semibold text-ink-400">#{r.index + 1}{r.reference ? ` · ${r.reference}` : ''}</p>
          <ResultView result={r} compact />
        </div>
      ))}
    </div>
  );
}
