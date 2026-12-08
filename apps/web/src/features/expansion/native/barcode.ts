import { plugin } from './capacitor';

/**
 * Native barcode scanning (Google ML Kit through @capacitor-mlkit/barcode-scanning). Used only
 * inside the app; everywhere else the shared web scanner (components/scan) does the job.
 */

interface Barcode { rawValue: string; displayValue?: string; format?: string }
interface BarcodePlugin {
  isSupported(): Promise<{ supported: boolean }>;
  scan(o?: { formats?: string[]; autoZoom?: boolean }): Promise<{ barcodes: Barcode[] }>;
  checkPermissions(): Promise<{ camera: string }>;
  requestPermissions(): Promise<{ camera: string }>;
  isGoogleBarcodeScannerModuleAvailable?(): Promise<{ available: boolean }>;
  installGoogleBarcodeScannerModule?(): Promise<void>;
}

const FORMATS = ['QrCode', 'Code128', 'Code39', 'Code93', 'Ean13', 'Ean8', 'UpcA', 'UpcE', 'Itf', 'DataMatrix', 'Pdf417'];

export function nativeBarcodeAvailable(): boolean {
  return !!plugin<BarcodePlugin>('BarcodeScanning');
}

/** One native scan. Resolves the raw value, or null when cancelled / unavailable. */
export async function scanNative(): Promise<string | null> {
  const bs = plugin<BarcodePlugin>('BarcodeScanning');
  if (!bs) return null;
  try {
    const perm = await bs.checkPermissions();
    if (perm.camera !== 'granted' && perm.camera !== 'limited') {
      const asked = await bs.requestPermissions();
      if (asked.camera !== 'granted' && asked.camera !== 'limited') return null;
    }
    const { barcodes } = await bs.scan({ formats: FORMATS, autoZoom: true });
    return barcodes[0]?.rawValue ?? null;
  } catch {
    return null;
  }
}
