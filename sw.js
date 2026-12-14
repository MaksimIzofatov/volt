const prefix = `volt:${self.registration.scope}:`;
const cacheName = `${prefix}v3`;
const origin = new URL(self.registration.scope).origin;
const absolute = (path) => new URL(path, self.registration.scope).href;
const startUrl = absolute('./');
const settingsUrl = absolute('./config.json');
const indexUrl = absolute('./index.html');
const files = [
  './', './index.html', './config.json', './styles.css', './app.mjs', './station-data.mjs', './qr.mjs', './manifest.webmanifest',
  './assets/icon-192.png', './assets/icon-512.png', './assets/apple-touch-icon.png',
  './assets/vendor/leaflet.js', './assets/vendor/leaflet.css', './assets/vendor/jsQR.js',
  './assets/vendor/manrope-cyrillic-wght-normal.woff2', './assets/vendor/manrope-latin-wght-normal.woff2',
].map(absolute);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(files.map((url) => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith(prefix) && key !== cacheName).map((key) => caches.delete(key)))),
  ]));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== origin) return;
  if (url.href === settingsUrl) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(settingsUrl, response.clone());
        return response;
      } catch {
        return (await cache.match(settingsUrl)) ?? Response.error();
      }
    })());
  } else if (request.mode === 'navigate' && [startUrl, indexUrl].includes(`${url.origin}${url.pathname}`)) {
    event.respondWith(caches.open(cacheName).then(async (cache) => (await cache.match(indexUrl)) ?? fetch(request)));
  } else if (files.includes(url.href)) {
    event.respondWith(caches.open(cacheName).then(async (cache) => (await cache.match(request)) ?? fetch(request)));
  }
});
