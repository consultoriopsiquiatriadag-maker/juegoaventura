// AeroCalma — service worker (FASE 136)
// Permite instalar el sitio como app y abrirlo más rápido.
// Estrategia:
//  - Páginas, JS y CSS propios: primero la red (siempre la versión nueva) y, sin conexión, la copia guardada.
//  - Imágenes, audios y modelos propios: copia guardada y actualización en segundo plano.
//  - Librerías externas con versión fija (three.js, fuentes): copia guardada.
//  - Medición de visitas y demás servicios externos: no se tocan.
// Al cambiar la estrategia o la lista de PRECACHE, subir VERSION.
// v2: se agregaron los CDN a connect-src del CSP (el SW no podía descargar three.js y la app
// quedaba en 85%). Subir la versión también descarta copias de CDN guardadas con error.
const VERSION = 'aerocalma-v2';
const CACHE = VERSION;
const PRECACHE = ['/offline.html', '/favicon.svg', '/favicon-192.png', '/icon-512.png'];
const CDN_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function guardar(req, res) {
  if (res && (res.ok || res.type === 'opaque')) {
    const copia = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copia)).catch(() => {});
  }
  return res;
}

function redPrimero(req) {
  return fetch(req).then((res) => guardar(req, res)).catch(() => caches.match(req));
}

function guardadoYActualizar(req) {
  return caches.match(req).then((enCache) => {
    const red = fetch(req).then((res) => guardar(req, res)).catch(() => enCache);
    return enCache || red;
  });
}

function guardadoPrimero(req) {
  return caches.match(req).then((enCache) => enCache || fetch(req).then((res) => guardar(req, res)));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;   // audios en streaming: directo a la red
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      e.respondWith(
        fetch(req).then((res) => guardar(req, res))
          .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('/offline.html')))
      );
      return;
    }
    if (/\.(js|css|json|webmanifest|html)$/i.test(url.pathname)) { e.respondWith(redPrimero(req)); return; }
    if (/\.(png|jpe?g|webp|svg|gif|ico|mp3|ogg|wav|m4a|glb|gltf|woff2?)$/i.test(url.pathname)) {
      e.respondWith(guardadoYActualizar(req)); return;
    }
    return;
  }

  if (CDN_HOSTS.includes(url.hostname)) { e.respondWith(guardadoPrimero(req)); }
});
