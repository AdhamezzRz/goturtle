import { useEffect } from 'react';
import { matchPath, useLocation } from 'react-router-dom';
import { useKeepAwake } from '@/features/expansion/native';
import { usePrefs } from './prefs';
import { useDashboard } from './queries';
import '../hero-display.css';

/** Applies the hero's text size and outdoor contrast to <html> while the hero portal is mounted. */
export function useHeroDisplay() {
  const { highContrast, textSize } = usePrefs();
  useEffect(() => {
    const cl = document.documentElement.classList;
    cl.toggle('hero-hc', highContrast);
    cl.toggle('hero-fs', textSize !== 'normal');
    cl.toggle('hero-fs-lg', textSize === 'large');
    cl.toggle('hero-fs-xl', textSize === 'xl');
    return () => cl.remove('hero-hc', 'hero-fs', 'hero-fs-lg', 'hero-fs-xl');
  }, [highContrast, textSize]);
}

// Screens a hero looks at while riding the route.
const ROUTE_SCREENS = ['/hero', '/hero/stops/:orderId', '/hero/map', '/hero/pickups/:id'];

/**
 * Keeps the screen on while the hero works the route: on Today, Stop, Map and Pickup screens when
 * on duty (online/busy or clocked in), or whenever the native app is tracking GPS. Screen Wake Lock
 * API in browsers (re-acquired when the tab becomes visible again), the KeepAwake plugin in the app;
 * a silent no-op where neither exists. Turned off with Me → Settings → "Keep screen on".
 */
export function useRouteWakeLock(nativeTracking: boolean) {
  const { keepAwake } = usePrefs();
  const { pathname } = useLocation();
  const dash = useDashboard();
  const d = dash.data;
  const onDuty = !!d && (d.hero.availability === 'ONLINE' || d.hero.availability === 'BUSY' || !!d.shifts.current?.clockInAt);
  const onRouteScreen = ROUTE_SCREENS.some((p) => matchPath({ path: p, end: true }, pathname));
  useKeepAwake(keepAwake && ((onDuty && onRouteScreen) || nativeTracking));
}
