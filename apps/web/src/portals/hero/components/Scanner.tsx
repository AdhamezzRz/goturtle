import { useEffect } from 'react';
import { isValidTrackingNumber, normalizeTrackingNumber } from '@goturtle/shared';
import { useI18n } from '@/i18n';
import type { ScanFeedback } from '@/components/scan/CameraScanner';
import { HeroScanner } from '@/features/expansion/native/HeroScanner'; // v1.2: ML Kit inside the native app, shared web scanner elsewhere
import { preloadDetector } from '@/components/scan/engine';

export type { ScanFeedback };

/**
 * Camera scanning works on every phone now (native BarcodeDetector or the bundled
 * WebAssembly reader, plus scan-from-photo), so the button is always offered.
 */
export const cameraScanSupported = () => typeof window !== 'undefined';

/** Pulls a GoTurtle tracking number out of a scanned value (raw code, AWB QR URL…). */
export function extractTrackingNumber(raw: string): string | null {
  const direct = normalizeTrackingNumber(raw);
  if (isValidTrackingNumber(direct)) return direct;
  const m = raw.toUpperCase().match(/GT\s?\d{10}/);
  if (m) {
    const tn = normalizeTrackingNumber(m[0]);
    if (isValidTrackingNumber(tn)) return tn;
  }
  return null;
}

/** Full-screen continuous scanner for heroes (pickups, hand-overs). */
export function Scanner({ open, onClose, onCode, feedback, count }: { open: boolean; onClose: () => void; onCode: (trackingNumber: string) => void; feedback: ScanFeedback; count: number }) {
  const { t } = useI18n();
  useEffect(() => preloadDetector(), []);
  return <HeroScanner open={open} onClose={onClose} onCode={onCode} accept={extractTrackingNumber} mode="continuous" feedback={feedback} count={count} title={t('hero.scan.title')} />;
}
