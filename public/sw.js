const CACHE_NAME = 'dx-kds-static-v1';
const BASE_PATH = new URL(self.registration.scope).pathname.replace(/\/$/, '');
const STATIC_ASSETS = [
  `${BASE_PATH}/`,
  `${BASE_PATH}/m/foh`,
  `${BASE_PATH}/m/kitchen`,
  `${BASE_PATH}/m/runner`,
  `${BASE_PATH}/manifest.webmanifest`,
  `${BASE_PATH}/pwa-icon.svg`
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith(`${BASE_PATH}/api/`)) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match(`${BASE_PATH}/`)));
    return;
  }

  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request))
  );
});
