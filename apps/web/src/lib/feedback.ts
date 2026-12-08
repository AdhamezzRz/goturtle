/**
 * Haptic + sound feedback for field apps (hero app, scanners).
 *  - vibration patterns: tap, success, warning, error (navigator.vibrate; a no-op on iOS Safari);
 *  - short WebAudio chimes, no audio files;
 *  - honours the device setting passed to configureFeedback() and prefers-reduced-motion (no buzzing).
 * Never throws.
 */

export type FeedbackKind = 'tap' | 'success' | 'warning' | 'error';

const PATTERNS: Record<FeedbackKind, number | number[]> = {
  tap: 12,
  success: [35, 50, 70],
  warning: [90, 70, 90],
  error: [140, 70, 140, 70, 140],
};

// Two-note chimes: rising = good, flat/low = attention.
const TONES: Record<FeedbackKind, Array<[freq: number, start: number, length: number]>> = {
  tap: [[880, 0, 0.05]],
  success: [[880, 0, 0.11], [1320, 0.1, 0.16]],
  warning: [[620, 0, 0.14], [620, 0.18, 0.14]],
  error: [[300, 0, 0.18], [220, 0.2, 0.26]],
};

let settings = { vibration: true, sound: true };
let audio: AudioContext | null = null;

export function configureFeedback(next: Partial<typeof settings>) {
  settings = { ...settings, ...next };
}

function reducedMotion() {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** Vibrates (if allowed). Accepts a kind or a raw pattern. */
export function haptic(kind: FeedbackKind | number | number[]) {
  if (!settings.vibration || reducedMotion()) return;
  try {
    navigator.vibrate?.(typeof kind === 'string' ? PATTERNS[kind] : kind);
  } catch {
    /* no haptics */
  }
}

/** Plays a short chime (if allowed). Must follow a user gesture at least once to unlock audio on iOS. */
export function chime(kind: FeedbackKind) {
  if (!settings.sound) return;
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    audio ??= new Ctx();
    const ctx = audio;
    void ctx.resume();
    for (const [freq, start, length] of TONES[kind]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t0 = ctx.currentTime + start;
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.2, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + length);
      o.connect(g).connect(ctx.destination);
      o.start(t0);
      o.stop(t0 + length + 0.02);
    }
  } catch {
    /* audio unavailable */
  }
}

/** Haptic + chime together — use on the outcome of an action (delivered, failed, scanned, clocked in…). */
export function feedback(kind: FeedbackKind, opts: { sound?: boolean } = {}) {
  haptic(kind);
  if (opts.sound !== false) chime(kind);
}
