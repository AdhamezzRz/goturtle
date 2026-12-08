import type { ReactNode } from 'react';
import { Banknote, Landmark, Smartphone, Wallet, Zap } from 'lucide-react';
import { cn } from '@/lib/cn';
import { money, num } from '@/lib/format';
import { useI18n } from '@/i18n';
import { StateBadge, type BadgeTone } from '@/components/ui';
import './i18n';

/** Money in piasters, always LTR inside Arabic text. */
export function Amount({ cents, className, sign }: { cents: number | null | undefined; className?: string; sign?: boolean }) {
  return <span className={cn('ltr inline-block tabular-nums', className)}>{money(cents ?? 0, { sign })}</span>;
}

export function Ltr({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('ltr inline-block', className)}>{children}</span>;
}

const TONES: Record<string, BadgeTone> = {
  REQUESTED: 'warning', APPROVED: 'progress', EXPORTED: 'info', PAID: 'success', FAILED: 'danger', REJECTED: 'danger', CANCELLED: 'neutral',
  ACTIVE: 'progress', REPAID: 'success',
  DRAFT: 'neutral', READY: 'warning', SUBMITTED: 'info', VALID: 'success', INVALID: 'danger',
  PENDING: 'neutral', MATCHED: 'success', MISMATCH: 'danger', RESOLVED: 'info',
  ON_TIME: 'success', EARLY: 'info', LATE: 'danger',
};

/** Status badge for every v1.2 money state (cash-outs, advances, e-invoices, gateway, slot adherence). */
export function M2State({ value }: { value: string }) {
  const { t } = useI18n();
  return <StateBadge value={value} map={TONES} label={t(`m2.state.${value}`)} />;
}

export const METHOD_ICONS: Record<string, ReactNode> = {
  VODAFONE_CASH: <Smartphone className="h-4 w-4" />,
  WALLET: <Wallet className="h-4 w-4" />,
  INSTAPAY: <Zap className="h-4 w-4" />,
  BANK: <Landmark className="h-4 w-4" />,
  CASH: <Banknote className="h-4 w-4" />,
};

/** "1.5%" from basis points with localised digits. */
export function Bp({ bp, className }: { bp: number; className?: string }) {
  const { t } = useI18n();
  return <span className={cn('ltr inline-block', className)}>{t('m2.pct', { n: num(bp / 100) })}</span>;
}

/** Slot label in the viewer's language. */
export function useSlotLabel() {
  const { locale } = useI18n();
  return (s: { label: string; labelAr: string }) => (locale === 'ar' ? s.labelAr : s.label);
}

/** Zone name in the viewer's language. */
export function useZoneName() {
  const { locale } = useI18n();
  return (z: { nameEn: string; nameAr: string } | null | undefined) => (z ? (locale === 'ar' ? z.nameAr : z.nameEn) : '—');
}

/** "Today", "Tomorrow" or "Thu 10 Dec" for a Cairo YYYY-MM-DD day. */
export function useDayLabel() {
  const { t, locale } = useI18n();
  return (day: string, today: string) => {
    const d = new Date(`${day}T12:00:00Z`);
    const tm = new Date(`${today}T12:00:00Z`);
    const diff = Math.round((d.getTime() - tm.getTime()) / 86_400_000);
    if (diff === 0) return t('m2.today');
    if (diff === 1) return t('m2.tomorrow');
    return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
  };
}

/** EGP text → piasters (null when empty or invalid). */
export function egpToCents(v: string): number | null {
  const clean = v.replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/,/g, '').trim();
  if (!clean) return null;
  const n = Number(clean);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}
