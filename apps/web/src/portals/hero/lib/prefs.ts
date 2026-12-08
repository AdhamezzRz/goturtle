import { useSyncExternalStore } from 'react';
import { configureFeedback } from '@/lib/feedback';

/**
 * Hero device preferences (this phone only, never synced): navigation app, screen awake,
 * vibration/sounds, next-stop auto-advance, outdoor contrast and text size.
 * One small store in localStorage; every read/write is wrapped (private mode, quota, WebView).
 */

export type NavApp = 'google' | 'waze' | 'apple';
export type TextSize = 'normal' | 'large' | 'xl';

export interface HeroPrefs {
  /** Remembered navigation app; null → ask with the chooser. */
  navApp: NavApp | null;
  keepAwake: boolean;
  vibration: boolean;
  sounds: boolean;
  /** Open the next stop automatically after a short countdown. */
  autoAdvance: boolean;
  highContrast: boolean;
  textSize: TextSize;
}

const KEY = 'gt.hero.prefs';
const DEFAULTS: HeroPrefs = { navApp: null, keepAwake: true, vibration: true, sounds: true, autoAdvance: true, highContrast: false, textSize: 'normal' };

function load(): HeroPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as Partial<HeroPrefs>;
    return {
      navApp: v.navApp === 'google' || v.navApp === 'waze' || v.navApp === 'apple' ? v.navApp : null,
      keepAwake: typeof v.keepAwake === 'boolean' ? v.keepAwake : DEFAULTS.keepAwake,
      vibration: typeof v.vibration === 'boolean' ? v.vibration : DEFAULTS.vibration,
      sounds: typeof v.sounds === 'boolean' ? v.sounds : DEFAULTS.sounds,
      autoAdvance: typeof v.autoAdvance === 'boolean' ? v.autoAdvance : DEFAULTS.autoAdvance,
      highContrast: v.highContrast === true,
      textSize: v.textSize === 'large' || v.textSize === 'xl' ? v.textSize : 'normal',
    };
  } catch {
    return DEFAULTS;
  }
}

let prefs = load();
const listeners = new Set<() => void>();
configureFeedback({ vibration: prefs.vibration, sound: prefs.sounds });

export function getPrefs(): HeroPrefs {
  return prefs;
}

export function setPrefs(patch: Partial<HeroPrefs>) {
  prefs = { ...prefs, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable — keep the choice for this session */
  }
  configureFeedback({ vibration: prefs.vibration, sound: prefs.sounds });
  listeners.forEach((l) => l());
}

export function usePrefs(): HeroPrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => prefs,
  );
}
