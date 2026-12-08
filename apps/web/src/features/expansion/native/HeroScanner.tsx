import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { haptic } from '@/lib/feedback';
import { CameraScanner, type ScanFeedback } from '@/components/scan/CameraScanner';
import { nativeBarcodeAvailable, scanNative } from './barcode';

type Props = {
  open: boolean; onClose: () => void; onCode: (code: string) => void; accept?: (raw: string) => string | null;
  mode?: 'single' | 'continuous'; feedback?: ScanFeedback; count?: number; title?: string;
};

/**
 * Same contract as the shared CameraScanner. Inside the native hero app it uses the ML Kit
 * scanner (fast autofocus, works in poor light) and, in continuous mode, reopens it after every
 * accepted code until the hero cancels. Everywhere else it is the shared web scanner.
 */
export function HeroScanner(props: Props) {
  if (nativeBarcodeAvailable()) return <NativeLoop {...props} />;
  return <CameraScanner {...props} />;
}

function NativeLoop({ open, onClose, onCode, accept, mode = 'single', feedback }: Props) {
  const latest = useRef({ onClose, onCode, accept, mode });
  latest.current = { onClose, onCode, accept, mode };
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void (async () => {
      while (alive) {
        const raw = await scanNative();
        if (!alive) return;
        if (raw === null) return latest.current.onClose();
        const code = latest.current.accept ? latest.current.accept(raw) : raw;
        if (!code) {
          haptic('warning');
          continue;
        }
        haptic(40);
        latest.current.onCode(code);
        if (latest.current.mode !== 'continuous') return latest.current.onClose();
      }
    })();
    return () => { alive = false; };
  }, [open]);
  // Results of each scan (from the page) surface as toasts between native scanner sessions.
  const shown = useRef(0);
  useEffect(() => {
    if (!open || !feedback || feedback.at === shown.current) return;
    shown.current = feedback.at;
    if (feedback.ok) toast.success(feedback.message);
    else toast.error(feedback.message);
  }, [open, feedback]);
  return null;
}
