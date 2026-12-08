import { useEffect } from 'react';
import { plugin } from './capacitor';

/**
 * Keep the screen on (scanning, navigating between stops). Native: @capacitor-community/keep-awake.
 * Browser: the Screen Wake Lock API, re-acquired when the tab becomes visible again.
 */

interface KeepAwakePlugin { keepAwake(): Promise<void>; allowSleep(): Promise<void> }
interface WakeLockSentinelLike { release(): Promise<void>; released: boolean }

let holders = 0;
let sentinel: WakeLockSentinelLike | null = null;
let pending: Promise<void> | null = null;

async function acquire() {
  const native = plugin<KeepAwakePlugin>('KeepAwake');
  if (native) return native.keepAwake().catch(() => undefined);
  const wl = (navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } }).wakeLock;
  if (!wl || document.visibilityState !== 'visible' || (sentinel && !sentinel.released) || pending) return;
  // One request at a time; a lock granted after the last holder left is released at once.
  pending = wl
    .request('screen')
    .then((s) => {
      if (holders > 0) sentinel = s;
      else void s.release().catch(() => undefined);
    }, () => undefined)
    .finally(() => {
      pending = null;
    });
  await pending;
}

async function release() {
  const native = plugin<KeepAwakePlugin>('KeepAwake');
  if (native) return native.allowSleep().catch(() => undefined);
  const s = sentinel;
  sentinel = null;
  await s?.release().catch(() => undefined);
}

const onVisible = () => { if (holders > 0 && document.visibilityState === 'visible') void acquire(); };

/** Holds the screen awake while `active` is true (reference counted across components). */
export function useKeepAwake(active: boolean) {
  useEffect(() => {
    if (!active) return;
    holders += 1;
    if (holders === 1) document.addEventListener('visibilitychange', onVisible);
    void acquire();
    return () => {
      holders -= 1;
      if (holders === 0) {
        document.removeEventListener('visibilitychange', onVisible);
        void release();
      }
    };
  }, [active]);
}
