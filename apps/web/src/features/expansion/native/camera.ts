import { plugin } from './capacitor';

/**
 * Proof photos. Native: @capacitor/camera opens the system camera directly (no chooser, no
 * gallery round trip). Browser: the caller's <input type="file" capture> is used instead.
 */

interface CameraPlugin {
  getPhoto(o: { quality: number; resultType: 'base64'; source: 'CAMERA'; width?: number; correctOrientation?: boolean; saveToGallery?: boolean }): Promise<{ base64String?: string; format: string }>;
}

/** Returns the photo, `null` when the user cancelled, or `undefined` when there is no native camera (use the file input). */
export async function takeNativePhoto(): Promise<File | null | undefined> {
  const cam = plugin<CameraPlugin>('Camera');
  if (!cam) return undefined;
  try {
    const p = await cam.getPhoto({ quality: 70, resultType: 'base64', source: 'CAMERA', width: 1600, correctOrientation: true, saveToGallery: false });
    if (!p.base64String) return null;
    const bytes = Uint8Array.from(atob(p.base64String), (c) => c.charCodeAt(0));
    const type = `image/${p.format === 'jpg' ? 'jpeg' : p.format || 'jpeg'}`;
    return new File([bytes], `photo-${Date.now()}.${p.format || 'jpg'}`, { type });
  } catch {
    return null; // cancelled or permission refused
  }
}

/** Click handler helper: native camera when available, otherwise the given file input. */
export function capturePhoto(fallback: () => void, onFile: (f: File) => void) {
  void takeNativePhoto().then((f) => {
    if (f === undefined) fallback();
    else if (f) onFile(f);
  });
}
