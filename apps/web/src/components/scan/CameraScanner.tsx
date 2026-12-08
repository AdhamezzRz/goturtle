import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Check, Flashlight, ImageUp, Keyboard, RefreshCw, SwitchCamera, Volume2, VolumeX, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { registerDictionary, useI18n } from '@/i18n';
import { haptic } from '@/lib/feedback';
import { ArchLoader } from '@/components/brand';
import { cameraSupport, detectInFile, getDetector, platform, type Detector } from './engine';

registerDictionary({
  'scan.title': { en: 'Scan barcode', ar: 'امسح الباركود' },
  'scan.close': { en: 'Close scanner', ar: 'اقفل الماسح' },
  'scan.aim': { en: 'Fit the barcode inside the frame', ar: 'خلّي الباركود جوه الإطار' },
  'scan.count': { en: '{n} scanned', ar: '{n} متمسوحة' },
  'scan.torch': { en: 'Flashlight', ar: 'الكشاف' },
  'scan.switch': { en: 'Switch camera', ar: 'بدّل الكاميرا' },
  'scan.sound': { en: 'Sound', ar: 'الصوت' },
  'scan.zoom': { en: 'Zoom', ar: 'تقريب' },
  'scan.starting': { en: 'Opening the camera…', ar: 'بنفتح الكاميرا…' },
  'scan.loadingEngine': { en: 'Getting the barcode reader ready (first time only)…', ar: 'بنجهّز قارئ الباركود (أول مرة بس)…' },
  'scan.manualPh': { en: 'Or type the number', ar: 'أو اكتب الرقم' },
  'scan.manualGo': { en: 'Add', ar: 'إضافة' },
  'scan.photo': { en: 'Scan from a photo', ar: 'امسح من صورة' },
  'scan.photoNone': { en: 'No barcode found in that photo. Try closer, sharper and with more light.', ar: 'ملقيناش باركود في الصورة. قرّب وخلّي الصورة أوضح وفي نور أكتر.' },
  'scan.notOurs': { en: 'Read {code}, but it is not a GoTurtle tracking number.', ar: 'اتقرى {code} بس ده مش رقم شحنة جو تيرتل.' },
  'scan.retry': { en: 'Try again', ar: 'حاول تاني' },
  'scan.denied.title': { en: 'Camera access is blocked', ar: 'الكاميرا مقفولة' },
  'scan.denied.ios': { en: 'On iPhone: open Settings › Safari › Camera and choose Allow (or tap “aA” in the address bar › Website Settings › Camera). Then come back and tap Try again.', ar: 'على الآيفون: افتح الإعدادات › Safari › الكاميرا واختار سماح (أو دوس «aA» في شريط العنوان › إعدادات الموقع › الكاميرا). وبعدين ارجع ودوس حاول تاني.' },
  'scan.denied.android': { en: 'On Android: tap the lock icon next to the address › Permissions › Camera › Allow. Then tap Try again.', ar: 'على أندرويد: دوس على القفل جنب العنوان › الأذونات › الكاميرا › سماح. وبعدين دوس حاول تاني.' },
  'scan.denied.desktop': { en: 'Click the camera icon in the address bar, allow the camera for this site, then try again.', ar: 'دوس على أيقونة الكاميرا في شريط العنوان واسمح للموقع، وبعدين حاول تاني.' },
  'scan.insecure': { en: 'The camera only works over a secure https:// address. Open the app at its https link, or scan from a photo.', ar: 'الكاميرا بتشتغل بس على عنوان https:// آمن. افتح التطبيق من رابط https أو امسح من صورة.' },
  'scan.noCamera': { en: 'No camera was found on this device. Scan from a photo or type the number.', ar: 'مفيش كاميرا على الجهاز ده. امسح من صورة أو اكتب الرقم.' },
  'scan.busy': { en: 'The camera is being used by another app. Close it and try again.', ar: 'الكاميرا شغالة في تطبيق تاني. اقفله وحاول تاني.' },
  'scan.error': { en: 'Could not open the camera.', ar: 'مقدرناش نفتح الكاميرا.' },
  'scan.engineError': { en: 'The barcode reader could not load. Check the connection, or type the number.', ar: 'قارئ الباركود ماحملش. اتأكد من النت أو اكتب الرقم.' },
  'scan.paused': { en: 'Paused — tap to resume', ar: 'متوقف — دوس للمتابعة' },
});

export type ScanFeedback = { code: string; ok: boolean; message: string; at: number } | null;

type Phase = 'starting' | 'engine' | 'live' | 'denied' | 'insecure' | 'nocamera' | 'busy' | 'error' | 'engineError';

export interface CameraScannerProps {
  open: boolean;
  onClose: () => void;
  /** Called with the accepted value (after `accept`, deduplicated). */
  onCode: (code: string) => void;
  /** Turn a raw scan into the value you want (e.g. extract a tracking number); return null to reject. */
  accept?: (raw: string) => string | null;
  /** `single` closes after the first good read; `continuous` keeps scanning (pickups, hub inbound). */
  mode?: 'single' | 'continuous';
  /** Result of the last code from the caller (server answer), shown in the bottom bar. */
  feedback?: ScanFeedback;
  count?: number;
  title?: string;
}

const DEDUPE_MS = 3500;
const FRAME_MS = 110;

/**
 * World-class camera scanner for phones, tablets and laptops: works on iPhone Safari
 * (WebAssembly engine), Android, desktop webcams. Rear camera by default, camera switch,
 * flashlight, pinch-free zoom slider, haptic + sound feedback, scan-from-photo fallback,
 * typed entry, clear guidance when permission is blocked, pauses in the background.
 */
export function CameraScanner({ open, onClose, onCode, accept, mode = 'single', feedback = null, count, title }: CameraScannerProps) {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const detectorRef = useRef<Detector | null>(null);
  const recent = useRef(new Map<string, number>());
  const audio = useRef<AudioContext | null>(null);
  const cb = useRef({ onCode, accept, onClose, mode });
  cb.current = { onCode, accept, onClose, mode };

  const [phase, setPhase] = useState<Phase>('starting');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null);
  const [zoom, setZoom] = useState<{ min: number; max: number; step: number; value: number } | null>(null);
  const [sound, setSound] = useState(() => {
    try {
      return localStorage.getItem('gt.scan.sound') !== '0';
    } catch {
      return true;
    }
  });
  const [local, setLocal] = useState<ScanFeedback>(null);
  const [manual, setManual] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [paused, setPaused] = useState(false);
  const [, tick] = useState(0);

  const beep = useCallback(
    (ok: boolean) => {
      try {
        haptic(ok ? 60 : 'warning');
      } catch {
        /* no haptics */
      }
      if (!sound) return;
      try {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audio.current ??= new Ctx();
        const ctx = audio.current;
        void ctx.resume();
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = ok ? 1320 : 260;
        g.gain.setValueAtTime(0.0001, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + (ok ? 0.12 : 0.3));
        o.connect(g).connect(ctx.destination);
        o.start();
        o.stop(ctx.currentTime + (ok ? 0.13 : 0.32));
      } catch {
        /* audio unavailable */
      }
    },
    [sound],
  );
  const beepRef = useRef(beep);
  beepRef.current = beep;

  /** Shared path for camera frames, photos and typed numbers. */
  const handleRaw = useCallback(
    (raw: string, source: 'camera' | 'photo' | 'typed') => {
      const value = cb.current.accept ? cb.current.accept(raw) : raw.trim();
      const now = Date.now();
      if (!value) {
        const last = recent.current.get(`x:${raw}`) ?? 0;
        if (source === 'camera' && now - last < DEDUPE_MS) return false;
        recent.current.set(`x:${raw}`, now);
        setLocal({ code: raw, ok: false, message: t('scan.notOurs', { code: raw.slice(0, 40) }), at: now });
        beepRef.current(false);
        return false;
      }
      if (source === 'camera' && now - (recent.current.get(value) ?? 0) < DEDUPE_MS) return false;
      recent.current.set(value, now);
      setLocal({ code: value, ok: true, message: '', at: now });
      beepRef.current(true);
      cb.current.onCode(value);
      if (cb.current.mode === 'single') cb.current.onClose();
      return true;
    },
    [t],
  );

  // Camera + detection loop.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let raf = 0;
    let last = 0;
    let busy = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const stop = () => {
      cancelAnimationFrame(raf);
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    };

    const loop = async (now: number) => {
      if (cancelled) return;
      raf = requestAnimationFrame(loop);
      const v = videoRef.current;
      const d = detectorRef.current;
      if (busy || !v || !d || !ctx || v.readyState < 2 || document.hidden || now - last < FRAME_MS) return;
      last = now;
      busy = true;
      try {
        // Read only the framed area (faster, and ignores other labels on the parcel).
        const vw = v.videoWidth;
        const vh = v.videoHeight;
        const box = frameRef.current?.getBoundingClientRect();
        const vr = v.getBoundingClientRect();
        let sx = 0, sy = 0, sw = vw, sh = vh;
        if (box && vr.width && vr.height) {
          const scale = Math.max(vr.width / vw, vr.height / vh); // object-cover
          const offX = (vw * scale - vr.width) / 2;
          const offY = (vh * scale - vr.height) / 2;
          const pad = 0.18;
          sx = Math.max(0, (box.left - vr.left + offX) / scale - box.width * pad / scale);
          sy = Math.max(0, (box.top - vr.top + offY) / scale - box.height * pad / scale);
          sw = Math.min(vw - sx, (box.width * (1 + 2 * pad)) / scale);
          sh = Math.min(vh - sy, (box.height * (1 + 2 * pad)) / scale);
        }
        const target = Math.min(1, 1100 / sw);
        canvas.width = Math.max(1, Math.round(sw * target));
        canvas.height = Math.max(1, Math.round(sh * target));
        ctx.drawImage(v, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        const codes = await d.detect(canvas);
        for (const c of codes) if (c.rawValue && handleRaw(c.rawValue, 'camera')) break;
      } catch {
        /* frame not ready */
      } finally {
        busy = false;
      }
    };

    (async () => {
      const support = cameraSupport();
      if (support !== 'ok') {
        setPhase(support === 'insecure' ? 'insecure' : 'nocamera');
        return;
      }
      setPhase('starting');
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: deviceId
            ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
            : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
      } catch (e) {
        const name = (e as Error).name;
        setPhase(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'nocamera' : name === 'NotReadableError' ? 'busy' : 'error');
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean; zoom?: { min: number; max: number; step: number }; focusMode?: string[] };
      const settings = track.getSettings() as MediaTrackSettings & { zoom?: number };
      setTorch(caps.torch ? false : null);
      setZoom(caps.zoom && caps.zoom.max > caps.zoom.min ? { ...caps.zoom, value: settings.zoom ?? caps.zoom.min } : null);
      if (caps.focusMode?.includes('continuous')) void track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => undefined);
      if (!deviceId && settings.deviceId) setDeviceId(settings.deviceId);
      navigator.mediaDevices.enumerateDevices().then((all) => !cancelled && setDevices(all.filter((x) => x.kind === 'videoinput'))).catch(() => undefined);
      const v = videoRef.current;
      if (v) {
        v.srcObject = stream;
        v.setAttribute('playsinline', 'true');
        await v.play().catch(() => undefined);
      }
      if (!detectorRef.current) {
        setPhase('engine');
        try {
          detectorRef.current = await getDetector();
        } catch {
          if (!cancelled) setPhase('engineError');
          return;
        }
      }
      if (cancelled) return;
      setPhase('live');
      raf = requestAnimationFrame(loop);
    })();

    return () => {
      cancelled = true;
      stop();
    };
  }, [open, deviceId, attempt, handleRaw]);

  // Reset per open; pause indicator when the tab is hidden; Escape closes.
  useEffect(() => {
    if (!open) return;
    recent.current.clear();
    setLocal(null);
    const onVis = () => setPaused(document.hidden);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && cb.current.onClose();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Caller feedback (server result) also beeps red when it is a rejection.
  useEffect(() => {
    if (feedback && !feedback.ok) beepRef.current(false);
  }, [feedback]);

  // Let banners expire.
  const shown = [feedback, local].filter(Boolean).sort((a, b) => b!.at - a!.at)[0] ?? null;
  useEffect(() => {
    if (!shown) return;
    const id = window.setTimeout(() => tick((x) => x + 1), 2700);
    return () => window.clearTimeout(id);
  }, [shown]);
  const fresh = shown && Date.now() - shown.at < 2600 ? shown : null;

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || torch === null) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch {
      setTorch(null);
    }
  };
  const setZoomValue = (value: number) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !zoom) return;
    setZoom({ ...zoom, value });
    void track.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] }).catch(() => undefined);
  };
  const switchCamera = () => {
    if (devices.length < 2) return;
    const i = devices.findIndex((d) => d.deviceId === deviceId);
    setTorch(null);
    setDeviceId(devices[(i + 1) % devices.length].deviceId);
  };
  const toggleSound = () => {
    setSound((s) => {
      try {
        localStorage.setItem('gt.scan.sound', s ? '0' : '1');
      } catch {
        /* private mode */
      }
      return !s;
    });
  };
  const onPhoto = async (file?: File) => {
    if (!file) return;
    try {
      const codes = await detectInFile(file);
      if (!codes.length) {
        setLocal({ code: '', ok: false, message: t('scan.photoNone'), at: Date.now() });
        beep(false);
        return;
      }
      for (const c of codes) if (handleRaw(c.rawValue, 'photo')) break;
    } catch {
      setLocal({ code: '', ok: false, message: t('scan.engineError'), at: Date.now() });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manual.trim()) return;
    if (handleRaw(manual.trim(), 'typed')) setManual('');
  };

  if (!open) return null;
  const blocked = phase !== 'live' && phase !== 'starting' && phase !== 'engine';
  const help: Partial<Record<Phase, string>> = {
    denied: t(`scan.denied.${platform()}`),
    insecure: t('scan.insecure'),
    nocamera: t('scan.noCamera'),
    busy: t('scan.busy'),
    error: t('scan.error'),
    engineError: t('scan.engineError'),
  };
  const ring = fresh ? (fresh.ok ? 'text-leaf-400' : 'text-red-500') : 'text-lime-300';

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-stretch justify-center bg-ink-950/80 backdrop-blur-sm sm:p-6" role="dialog" aria-modal="true" aria-label={title ?? t('scan.title')}>
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-black text-white sm:max-h-[860px] sm:max-w-[560px] sm:rounded-3xl sm:shadow-2xl">
        <video ref={videoRef} muted playsInline autoPlay className={cn('absolute inset-0 h-full w-full object-cover transition-opacity duration-300', phase === 'live' ? 'opacity-100' : 'opacity-40')} />

        {/* top bar */}
        <div className="relative z-10 flex items-center gap-2 bg-gradient-to-b from-black/70 to-transparent p-3 pt-[max(env(safe-area-inset-top),0.75rem)]">
          <IconBtn label={t('scan.close')} onClick={onClose}><X className="h-6 w-6" /></IconBtn>
          <div className="min-w-0 flex-1 text-center">
            <p className="truncate font-display text-base font-semibold">{title ?? t('scan.title')}</p>
            {count != null && <p className="text-xs font-semibold text-lime-300">{t('scan.count', { n: count })}</p>}
          </div>
          <IconBtn label={t('scan.sound')} pressed={sound} onClick={toggleSound}>{sound ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}</IconBtn>
          {devices.length > 1 && <IconBtn label={t('scan.switch')} onClick={switchCamera}><SwitchCamera className="h-5 w-5" /></IconBtn>}
          {torch !== null && (
            <IconBtn label={t('scan.torch')} pressed={torch} onClick={toggleTorch} active={torch}><Flashlight className="h-5 w-5" /></IconBtn>
          )}
        </div>

        {/* viewfinder */}
        <div className="relative z-0 flex flex-1 items-center justify-center px-6">
          {!blocked && (
            <div ref={frameRef} className={cn('relative aspect-[16/10] w-full max-w-[420px] rounded-[28px] shadow-[0_0_0_200vmax_rgba(8,12,25,.55)] transition-colors', ring)}>
              {(['start-0 top-0 border-s-4 border-t-4 rounded-ss-[28px]', 'end-0 top-0 border-e-4 border-t-4 rounded-se-[28px]', 'start-0 bottom-0 border-s-4 border-b-4 rounded-es-[28px]', 'end-0 bottom-0 border-e-4 border-b-4 rounded-ee-[28px]'] as const).map((c) => (
                <span key={c} className={cn('absolute h-10 w-10 border-current', c)} />
              ))}
              {phase === 'live' && !fresh && <span className="absolute inset-x-6 top-1/2 h-0.5 animate-[gt-scanline_1.8s_ease-in-out_infinite] rounded-full bg-lime-300 shadow-[0_0_14px_3px_rgba(219,230,76,.55)] motion-reduce:animate-none" />}
              {fresh && (
                <span className={cn('absolute inset-0 grid place-items-center rounded-[28px] animate-[gt-pop_.35s_ease-out]', fresh.ok ? 'bg-leaf-400/25' : 'bg-red-500/25')}>
                  <span className={cn('grid h-14 w-14 place-items-center rounded-full', fresh.ok ? 'bg-leaf-400 text-turtle-950' : 'bg-red-500 text-white')}>{fresh.ok ? <Check className="h-8 w-8" /> : <X className="h-8 w-8" />}</span>
                </span>
              )}
              {(phase === 'starting' || phase === 'engine') && (
                <span className="absolute inset-0 grid place-items-center rounded-[28px] bg-black/40">
                  <span className="flex flex-col items-center gap-3 px-4 text-center text-sm font-semibold">
                    <ArchLoader className="h-10 w-10 text-lime-300 dark:text-lime-300" />
                    {t(phase === 'engine' ? 'scan.loadingEngine' : 'scan.starting')}
                  </span>
                </span>
              )}
              {paused && phase === 'live' && <span className="absolute inset-0 grid place-items-center rounded-[28px] bg-black/60 text-sm font-semibold">{t('scan.paused')}</span>}
            </div>
          )}
          {blocked && (
            <div className="relative w-full max-w-sm rounded-3xl bg-ink-900/95 p-5 text-center ring-1 ring-white/10">
              <span className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full bg-lime-300 text-turtle-950"><Camera className="h-6 w-6" /></span>
              <p className="font-display text-lg font-semibold">{phase === 'denied' ? t('scan.denied.title') : t('scan.title')}</p>
              <p className="mt-2 text-sm leading-relaxed text-ink-200">{help[phase]}</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {(phase === 'denied' || phase === 'busy' || phase === 'error' || phase === 'engineError') && (
                  <button type="button" onClick={() => setAttempt((a) => a + 1)} className="inline-flex h-11 items-center gap-2 rounded-xl bg-lime-300 px-4 text-sm font-bold text-turtle-950"><RefreshCw className="h-4 w-4" />{t('scan.retry')}</button>
                )}
                <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex h-11 items-center gap-2 rounded-xl bg-white/10 px-4 text-sm font-bold"><ImageUp className="h-4 w-4" />{t('scan.photo')}</button>
              </div>
            </div>
          )}
        </div>

        {/* bottom sheet */}
        <div className="relative z-10 space-y-2.5 bg-gradient-to-t from-black/85 via-black/70 to-transparent p-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-8">
          {zoom && phase === 'live' && (
            <label className="flex items-center gap-3 px-1 text-xs font-semibold">
              <span className="w-10 shrink-0">{t('scan.zoom')}</span>
              <input type="range" min={zoom.min} max={zoom.max} step={zoom.step || 0.1} value={zoom.value} onChange={(e) => setZoomValue(Number(e.target.value))} className="h-8 w-full accent-lime-300" />
              <span className="ltr w-10 shrink-0 text-end tabular-nums">{zoom.value.toFixed(1)}×</span>
            </label>
          )}
          <div aria-live="polite" className={cn('flex min-h-[56px] items-center gap-3 rounded-2xl px-4 py-2.5 text-sm font-semibold transition-colors', fresh ? (fresh.ok ? 'bg-turtle-600' : 'bg-red-600') : 'bg-white/10')}>
            {fresh ? (
              <>
                {fresh.ok ? <Check className="h-6 w-6 shrink-0" /> : <X className="h-6 w-6 shrink-0" />}
                <span className="min-w-0">
                  {fresh.code && <span className="ltr block truncate font-mono text-base">{fresh.code}</span>}
                  {fresh.message && <span className="block text-xs opacity-90">{fresh.message}</span>}
                </span>
              </>
            ) : (
              <span className="w-full text-center text-white/85">{t('scan.aim')}</span>
            )}
          </div>
          <form onSubmit={submitManual} className="flex gap-2">
            <label className="relative min-w-0 flex-1">
              <Keyboard className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/60" />
              <input value={manual} onChange={(e) => setManual(e.target.value)} inputMode="text" autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder={t('scan.manualPh')} aria-label={t('scan.manualPh')} className="ltr h-12 w-full rounded-xl border border-white/15 bg-white/10 ps-9 pe-3 font-mono text-base text-white placeholder:font-sans placeholder:text-white/50 focus:border-lime-300 focus:outline-none" />
            </label>
            <button type="submit" disabled={!manual.trim()} className="h-12 shrink-0 rounded-xl bg-lime-300 px-4 text-sm font-bold text-turtle-950 disabled:opacity-40">{t('scan.manualGo')}</button>
            <button type="button" onClick={() => fileRef.current?.click()} aria-label={t('scan.photo')} title={t('scan.photo')} className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-white/10"><ImageUp className="h-5 w-5" /></button>
          </form>
        </div>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void onPhoto(e.target.files?.[0])} />
      </div>
      <style>{'@keyframes gt-scanline{0%,100%{transform:translateY(-38px);opacity:.35}50%{transform:translateY(38px);opacity:1}}@keyframes gt-pop{0%{transform:scale(.92);opacity:0}100%{transform:scale(1);opacity:1}}'}</style>
    </div>,
    document.body,
  );
}

function IconBtn({ label, onClick, children, pressed, active }: { label: string; onClick: () => void; children: React.ReactNode; pressed?: boolean; active?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} aria-pressed={pressed} className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full transition', active ? 'bg-lime-300 text-turtle-950' : 'bg-black/45 hover:bg-black/65')}>
      {children}
    </button>
  );
}
