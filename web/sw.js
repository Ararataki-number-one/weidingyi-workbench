const version = 'undef-shell-b11';
const shell = [
  '/',
  '/index.html',
  '/desktop.html',
  '/island.html',
  '/icon.png',
  '/icon.svg',
  '/wordmark.png',
  '/manifest.webmanifest',
  '/css/tokens.css',
  '/css/app.css',
  '/css/island-deskbox.css',
  '/js/api.js',
  '/js/app.js',
  '/js/island.js',
  '/js/island-hub.js',
  '/js/titlebar.js',
  '/js/deskbox.js',
  '/js/views.js',
];
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(version);
      await cache.addAll(shell.map((path) => new Request(path, { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if ((key.startsWith('symhub-shell-') || key.startsWith('undef-shell-')) && key !== version) await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (event) => {
  const request = event.request,
    url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (/^\/(api|proxy)\//.test(url.pathname)) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }
  if (request.method !== 'GET' || !shell.includes(url.pathname)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(version);
      if (url.searchParams.has('token')) return fetch(request, { cache: 'no-store' });
      try {
        const fresh = await fetch(request, { cache: 'no-store' });
        if (fresh && fresh.ok) cache.put(url.pathname, fresh.clone());
        return fresh;
      } catch {
        const cached = await cache.match(url.pathname);
        if (cached) return cached;
        throw new Error('Offline and not cached');
      }
    })(),
  );
});
