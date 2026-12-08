/* GoTurtle service worker: app-shell caching so the hero and brand apps open instantly and survive weak 4G. */
const CACHE = 'goturtle-shell-v3';
const SHELL = ['/', '/hero', '/brand', '/manifest.webmanifest', '/manifest-brand.webmanifest', '/favicon.svg', '/icon-192.png', '/icon-512.png', '/identity/wordmark-ink.svg'];
// Each installed app falls back to its own shell page when a navigation fails offline.
const shellFor = (pathname) => (pathname === '/brand' || pathname.startsWith('/brand/') ? '/brand' : pathname === '/hero' || pathname.startsWith('/hero/') ? '/hero' : '/');

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return; // API is always live
  if (url.pathname.startsWith('/assets/')) {
    // Hashed build assets: cache-first.
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy));
      return res;
    })));
    return;
  }
  if (req.mode === 'navigate') {
    // Pages: network-first (refreshing the portal's cached shell), fall back to that shell when offline.
    const shell = shellFor(url.pathname);
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(shell, copy));
          }
          return res;
        })
        .catch(() => caches.match(shell).then((r) => r || caches.match('/'))),
    );
    return;
  }
  if (url.pathname.endsWith('.webmanifest') || url.pathname.startsWith('/identity/') || /\.(png|svg|ico)$/.test(url.pathname)) {
    // Icons and manifests: stale-while-revalidate.
    event.respondWith(
      caches.match(req).then((hit) => {
        const net = fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }).catch(() => hit);
        return hit || net;
      }),
    );
  }
});

// ---------------------------------------------------------------- Web Push
// Payload (from the API's PushService): { title, body, url, tag, icon, badge, ts }.

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'GoTurtle';
  const text = `${title}${data.body || ''}`;
  const options = {
    body: data.body || '',
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/icon-192.png',
    // Arabic messages render right-to-left on every OS.
    dir: /[؀-ۿ]/.test(text) ? 'rtl' : 'auto',
    lang: /[؀-ۿ]/.test(text) ? 'ar' : 'en',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    timestamp: data.ts || Date.now(),
    data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      // A tab already on the target, else any tab of the app (navigated there), else a new window.
      const exact = windows.find((w) => w.url === target);
      if (exact) return exact.focus();
      const any = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (any) return any.focus().then((w) => (w && 'navigate' in w ? w.navigate(target) : undefined));
      return self.clients.openWindow(target);
    }),
  );
});

// The browser rotated the subscription: subscribe again with the same server key.
// The app re-registers the new endpoint with the API the next time it opens.
self.addEventListener('pushsubscriptionchange', (event) => {
  const key = event.oldSubscription && event.oldSubscription.options ? event.oldSubscription.options.applicationServerKey : null;
  if (key) event.waitUntil(self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
});
