const prefix = 'reisekosten:' + self.registration.scope + ':';
const cacheName = prefix + 'deferred:0a63d47b0e7f9aea';
const files = ["./Lexend%5Bwght%5D.ttf","./Education_Group_Bildungsagentur_Logo_RGB-e1748437048500.png","./strassenmotiv-sommer.webp","./strassenmotiv-winter.webp","./strassenmotiv-fruehling.webp","./strassenmotiv-herbst.webp","./app.js","./form-fields.js","./forms/reiseabrechnung.pdf","./icons/apple-touch-icon.png","./icons/icon-192.png","./icons/icon-512.png","./index.html","./integrations.js","./manifest.webmanifest","./model.js","./pdf.js","./storage.js","./style.css","./vendor/pdf-lib-LICENSE.md","./vendor/pdf-lib.js"];
const entry = new URL('./index.html', self.registration.scope).href;
const urls = new Set(files.map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(files.map(path => new Request(path, { cache: 'reload' })));
    // Older pages can display controllerchange, but cannot activate a waiting worker.
    const names = await caches.keys();
    if (self.registration.active && names.some(name =>
      name.startsWith(prefix) && !name.startsWith(prefix + 'deferred:'))) {
      await self.skipWaiting();
    }
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'ACTIVATE_UPDATE') {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const url = new URL(request.url);
  const isEntry = request.mode === 'navigate' &&
    [self.registration.scope, entry].includes(url.origin + url.pathname);
  if (!isEntry && !urls.has(request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(isEntry ? entry : request)) || fetch(request);
  })());
});
