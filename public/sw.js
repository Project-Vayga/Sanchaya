const CACHE_NAME = 'sanchaya-shell-v10-19';
const FONT_CACHE = 'sanchaya-fonts-v1';
const BASE_ASSETS = ['./', './index.html', './manifest.webmanifest', './icons/favicon.svg'];
const BUILT_ASSETS = /*__PRECACHE_ASSETS__*/[];
const SHELL_ASSETS = Array.from(new Set(BASE_ASSETS.concat(BUILT_ASSETS)));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          SHELL_ASSETS.map((url) =>
            cache.add(url).catch(() => {
              // Ignore optional single-asset miss so core shell still activates
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k !== FONT_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Cache Google Fonts stylesheets & woff2 files so editorial typography works offline
  if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONT_CACHE).then((cache) =>
        cache.match(event.request).then((cached) => {
          const networkFetch = fetch(event.request)
            .then((res) => {
              if (res && (res.status === 200 || res.type === 'opaque')) {
                cache.put(event.request, res.clone()).catch(() => {});
              }
              return res;
            })
            .catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Network-first with clean offline cache & index.html navigation fallback (handles ?v=19 offline)
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const exact = await caches.match(event.request, { ignoreSearch: event.request.mode === 'navigate' });
        if (exact) return exact;
        if (event.request.mode === 'navigate') {
          const indexFallback = await caches.match('./index.html');
          if (indexFallback) return indexFallback;
        }
        return caches.match('./');
      })
  );
});
