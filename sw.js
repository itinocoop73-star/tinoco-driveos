/* Service worker de Tinoco DriveOS.
   - App: se guarda completa al instalar → abre al instante y sin internet.
   - Estilo, íconos y tipografías del mapa (Mapbox, Google Fonts): caché "stale-while-revalidate".
   - Teselas del mapa: las guarda el propio Mapbox GL JS en su caché (según sus términos de uso).
   - Búsquedas y rutas: siempre en línea (la app guarda la última ruta por destino en localStorage). */
const VERSION = 'tinoco-v10';
const APP_SHELL = [
  './', 'index.html', 'styles.css', 'shell.css', 'extras.css', 'db.js', 'app.js', 'shell.js', 'extras.js', 'pro.js', 'pro.css', 'transit.js', 'drive.js', 'vendor/lucide.min.js', 'vendor/vits/vits-web.js', 'vendor/vits/piper-DeOu3H9E.js', 'vendor/ort/ort.wasm.min.js', 'icons/brands/spotify.svg', 'icons/brands/youtubemusic.svg', 'icons/brands/applemusic.svg', 'icons/brands/deezer.svg', 'icons/brands/whatsapp.svg', 'icons/brands/x.svg', 'config.js', 'manifest.webmanifest',
  'vendor/mapbox-gl.js', 'vendor/mapbox-gl.css', 'data/fotocivicas_cdmx.json',
  'icons/icon-192.png', 'icons/icon-512.png',
];
const STATIC_CACHE = `${VERSION}-app`;
const RUNTIME_CACHE = `${VERSION}-runtime`;
const RUNTIME_MAX = 300;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((c) => c.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const isStyleAsset = (url) =>
  (url.hostname === 'api.mapbox.com' && /\/(styles|fonts|models)\/v1\//.test(url.pathname)) ||
  url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com' ||
  // Motor de la voz neuronal (ONNX Runtime + fonemas de Piper): para que funcione sin internet.
  url.hostname === 'cdnjs.cloudflare.com' || (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('piper-wasm'));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // App propia: RED PRIMERO (siempre la versión más nueva); la copia guardada sólo si no hay internet.
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req, STATIC_CACHE));
    return;
  }
  // Estilo / sprites / glifos del mapa y tipografías.
  if (isStyleAsset(url)) {
    event.respondWith(staleWhileRevalidate(req, RUNTIME_CACHE, true));
  }
  // Todo lo demás (búsqueda, rutas, teselas): directo a la red.
});

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000); // red muy lenta → usa la copia guardada
    const res = await fetch(req, { cache: 'no-cache', signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    return (await cache.match(req, { ignoreSearch: true })) || (await cache.match('index.html')) || Response.error();
  }
}

async function staleWhileRevalidate(req, cacheName, trim = false) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req, { ignoreSearch: false });
  const network = fetch(req).then(async (res) => {
    if (res && (res.ok || res.type === 'opaque')) {
      await cache.put(req, res.clone());
      if (trim) trimCache(cache);
    }
    return res;
  }).catch(() => cached);
  return cached || network;
}

async function trimCache(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - RUNTIME_MAX; i++) await cache.delete(keys[i]);
}
