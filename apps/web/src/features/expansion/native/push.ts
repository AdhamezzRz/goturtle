import { plugin, type PluginListenerHandle } from './capacitor';

/**
 * Native push (Firebase Cloud Messaging through @capacitor/push-notifications). Android WebViews
 * have no Web Push, so inside the app this replaces the browser subscription from
 * features/intake/push. The API does not accept FCM tokens yet: the token is obtained and kept
 * on the device (see the v1.2 report, "known gaps"); notification taps already deep-link.
 */

interface PushPlugin {
  requestPermissions(): Promise<{ receive: string }>;
  register(): Promise<void>;
  addListener(event: 'registration', cb: (t: { value: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'registrationError', cb: (e: { error: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'pushNotificationActionPerformed', cb: (a: { notification: { data?: Record<string, string> } }) => void): Promise<PluginListenerHandle>;
}

const TOKEN_KEY = 'gt.hero.fcmToken';

export function nativePushAvailable(): boolean {
  return !!plugin<PushPlugin>('PushNotifications');
}

/** Asks for permission and registers with FCM. Resolves the device token, or null. */
export async function enableNativePush(): Promise<string | null> {
  const push = plugin<PushPlugin>('PushNotifications');
  if (!push) return null;
  const perm = await push.requestPermissions();
  if (perm.receive !== 'granted') return null;
  return new Promise((resolve) => {
    const handles: Array<Promise<PluginListenerHandle>> = [];
    const done = (token: string | null) => { handles.forEach((h) => void h.then((x) => x.remove())); resolve(token); };
    handles.push(push.addListener('registration', (t) => {
      try { localStorage.setItem(TOKEN_KEY, t.value); } catch { /* ignore */ }
      done(t.value);
    }));
    handles.push(push.addListener('registrationError', () => done(null)));
    push.register().catch(() => done(null));
  });
}

/** Notification taps open the URL carried in the payload (same contract as the web service worker). */
export function routeNativeNotificationTaps(navigate: (url: string) => void) {
  const push = plugin<PushPlugin>('PushNotifications');
  if (!push) return () => undefined;
  const h = push.addListener('pushNotificationActionPerformed', (a) => {
    const url = a.notification.data?.url;
    if (url && url.startsWith('/')) navigate(url);
  });
  return () => void h.then((x) => x.remove());
}
