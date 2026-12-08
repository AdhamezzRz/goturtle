/**
 * Barcode engine for camera scanning on every device.
 *
 * Uses the browser's own BarcodeDetector where it exists and reads our formats
 * (Chrome on Android, Chrome/Edge on macOS). Everywhere else — iPhone/iPad Safari,
 * Firefox, Windows desktops, in-app browsers — it falls back to ZXing compiled to
 * WebAssembly. The .wasm file is bundled and served from our own origin (no CDN),
 * loaded lazily the first time a scanner opens and then cached by the browser.
 */
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

export interface DetectedCode {
  rawValue: string;
  format: string;
}

export interface Detector {
  detect: (source: HTMLCanvasElement | ImageBitmap | HTMLImageElement | HTMLVideoElement) => Promise<DetectedCode[]>;
  /** 'native' = BarcodeDetector built into the browser, 'wasm' = bundled ZXing. */
  kind: 'native' | 'wasm';
}

/** Formats printed on GoTurtle AWBs and bin/bag labels, plus common retailer codes. */
export const SCAN_FORMATS = ['code_128', 'qr_code', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'data_matrix', 'itf', 'codabar'] as const;

type NativeCtor = {
  new (opts?: { formats?: string[] }): { detect: (src: CanvasImageSource) => Promise<Array<{ rawValue: string; format: string }>> };
  getSupportedFormats?: () => Promise<string[]>;
};

let cached: Promise<Detector> | null = null;

async function nativeDetector(): Promise<Detector | null> {
  const Ctor = (globalThis as unknown as { BarcodeDetector?: NativeCtor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const supported = (await Ctor.getSupportedFormats?.()) ?? [];
    // Some desktop builds expose the class but support nothing (or not Code 128, our AWB format).
    if (!supported.includes('code_128') || !supported.includes('qr_code')) return null;
    const d = new Ctor({ formats: SCAN_FORMATS.filter((f) => supported.includes(f)) });
    return { kind: 'native', detect: (src) => d.detect(src as CanvasImageSource) };
  } catch {
    return null;
  }
}

async function wasmDetector(): Promise<Detector> {
  const { BarcodeDetector, prepareZXingModule } = await import('barcode-detector/ponyfill');
  prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
  });
  const d = new BarcodeDetector({ formats: [...SCAN_FORMATS] });
  // Warm up: compiles the WebAssembly module so the first real frame is fast.
  const warm = document.createElement('canvas');
  warm.width = warm.height = 8;
  await d.detect(warm).catch(() => undefined);
  return { kind: 'wasm', detect: (src) => d.detect(src as HTMLCanvasElement) as Promise<DetectedCode[]> };
}

/** The best detector for this device (resolved once, then shared). */
export function getDetector(): Promise<Detector> {
  if (!cached) {
    cached = (async () => (await nativeDetector()) ?? wasmDetector())();
    cached.catch(() => {
      cached = null;
    });
  }
  return cached;
}

/** Start downloading the engine early (e.g. when a page with a scan button opens). */
export function preloadDetector() {
  if (typeof window === 'undefined') return;
  const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1200));
  idle(() => void getDetector().catch(() => undefined));
}

export type CameraSupport = 'ok' | 'insecure' | 'unavailable';

/** Whether a live camera can be opened here. Scanning a photo works even when it can't. */
export function cameraSupport(): CameraSupport {
  if (typeof window === 'undefined') return 'unavailable';
  if (!window.isSecureContext) return 'insecure';
  return typeof navigator.mediaDevices?.getUserMedia === 'function' ? 'ok' : 'unavailable';
}

/** Read codes from a still photo (camera roll or the phone's camera app). */
export async function detectInFile(file: File): Promise<DetectedCode[]> {
  const detector = await getDetector();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await detector.detect(canvas);
  } finally {
    bitmap.close();
  }
}

/** Platform hint for permission help. */
export function platform(): 'ios' | 'android' | 'desktop' {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}
