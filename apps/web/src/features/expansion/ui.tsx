import { useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ScanLine } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { num } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Button, Input, Select, StateBadge, type BadgeTone } from '@/components/ui';
import { CameraScanner } from '@/components/scan/CameraScanner';
import type { Metro, Warehouse } from './types';
import './i18n';

const TONES: Record<string, BadgeTone> = {
  ANNOUNCED: 'info', RECEIVING: 'progress', RECEIVED: 'success', CANCELLED: 'neutral',
  RESERVED: 'info', PICKING: 'progress', PICKED: 'warning', HANDED_OFF: 'success', RETURNED: 'neutral',
  OPEN: 'warning', SEALED: 'info', IN_TRANSIT: 'progress', COMPLETED: 'success', MISSING: 'danger', BAGGED: 'info', DAMAGED: 'danger', EXTRA: 'warning',
};

/** Status badge for inbounds, fulfilment orders, manifests, bags and manifest lines. */
export function ExpState({ value }: { value: string }) {
  const { t } = useI18n();
  return <StateBadge value={value} map={TONES} label={t(`exp.st.${value}`)} />;
}

export function Units({ n, className }: { n: number; className?: string }) {
  return <span className={cn('tabular-nums', className)}>{num(n)}</span>;
}

/** Codes, plates and tracking numbers stay left-to-right inside Arabic. */
export function Code({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('ltr inline-block whitespace-nowrap font-mono text-[13px] font-semibold', className)}>{children}</span>;
}

export const localName = (locale: string, en: string | null | undefined, ar: string | null | undefined) => (locale === 'ar' ? ar || en : en || ar) ?? '';

export function useWarehouses() {
  return useQuery({ queryKey: ['fulfillment', 'warehouses'], queryFn: () => api<Warehouse[]>('/fulfillment/warehouses'), staleTime: 60_000 });
}

export function useMetros() {
  return useQuery({ queryKey: ['linehaul', 'metros'], queryFn: () => api<Metro[]>('/linehaul/metros'), staleTime: 60_000 });
}

export function WarehouseSelect({ value, onChange, allowAll, className }: { value: string; onChange: (v: string) => void; allowAll?: boolean; className?: string }) {
  const { t, locale } = useI18n();
  const { data } = useWarehouses();
  return (
    <Select
      className={className}
      aria-label={t('exp.col.warehouse')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={allowAll ? t('exp.allWarehouses') : undefined}
      options={(data ?? []).map((w) => ({ value: w.id, label: `${w.code} · ${localName(locale, w.name, w.nameAr)}` }))}
    />
  );
}

/**
 * Scan-or-type box for the floor: a hardware scanner types + Enter into the input; the camera
 * button opens the shared scanner (continuous when `continuous`).
 */
export function ScanBox({ onCode, placeholder, busy, continuous, feedback, autoFocus = true }: {
  onCode: (code: string) => void | Promise<unknown>; placeholder?: string; busy?: boolean; continuous?: boolean;
  feedback?: { code: string; ok: boolean; message: string; at: number } | null; autoFocus?: boolean;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [camera, setCamera] = useState(false);
  const [count, setCount] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const submit = () => {
    const code = value.trim();
    if (!code) return;
    setValue('');
    void onCode(code);
    ref.current?.focus();
  };
  return (
    <div className="flex gap-2">
      <Input
        ref={ref}
        autoFocus={autoFocus}
        className="ltr flex-1 font-mono"
        value={value}
        placeholder={placeholder ?? t('exp.scanHint')}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
        disabled={busy}
        aria-label={placeholder ?? t('exp.scanHint')}
      />
      <Button variant="outline" icon={<ScanLine className="h-4 w-4" />} onClick={() => setCamera(true)}>
        <span className="hidden sm:inline">{t('exp.scan')}</span>
      </Button>
      <CameraScanner
        open={camera}
        onClose={() => setCamera(false)}
        mode={continuous ? 'continuous' : 'single'}
        feedback={feedback ?? null}
        count={count}
        onCode={(code) => {
          setCount((c) => c + 1);
          void onCode(code);
          if (!continuous) setCamera(false);
        }}
      />
    </div>
  );
}

/** Small "label: value" tile used on detail drawers. */
export function Stat({ label, value, tone }: { label: ReactNode; value: ReactNode; tone?: 'danger' | 'warning' | 'success' }) {
  return (
    <div className="rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-900">
      <p className="text-xs text-ink-500">{label}</p>
      <p className={cn('mt-0.5 font-display text-lg font-bold tabular-nums text-ink-900 dark:text-white', tone === 'danger' && 'text-red-600 dark:text-red-400', tone === 'warning' && 'text-amber-600', tone === 'success' && 'text-turtle-700 dark:text-turtle-300')}>{value}</p>
    </div>
  );
}
