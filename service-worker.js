const CACHE_NAME = 'carrera-chips-v18';
const CDN_CACHE_NAME = 'carrera-chips-cdn-v18';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './css/styles.css',
  './js/config.js',
  './js/utils.js',
  './js/timing.js',
  './js/state.js',
  './js/api.js',
  './js/importer.js',
  './js/exports.js',
  './js/voice.js',
  './js/ui/sound.js',
  './js/ui/toast.js',
  './js/ui/dashboard.js',
  './js/ui/entrega.js',
  './js/ui/cronometro.js',
  './js/ui/checkpoint.js',
  './js/ui/llegadas.js',
  './js/ui/voiceDictation.js',
  './js/ui/resultados.js',
  './js/ui/configView.js',
  './js/ui/modals.js',
  './js/ui/races.js',
  './js/main.js'
];

const CACHEABLE_CDN_HOSTS = new Set([
  'cdnjs.cloudflare.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]);

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.all(
        APP_SHELL.map(url =>
          fetch(new Request(url, { cache: 'no-cache' }))
            .then(resp => {
              if (resp && resp.ok) return cache.put(url, resp);
            })
            .catch(() => {})
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  const validCaches = new Set([CACHE_NAME, CDN_CACHE_NAME]);
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(key => !validCaches.has(key)).map(key => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Nunca interceptar llamadas al backend de Google Apps Script
  if (url.hostname.endsWith('google.com') || url.hostname.endsWith('googleusercontent.com')) {
    if (!CACHEABLE_CDN_HOSTS.has(url.hostname)) return;
  }

  // Recursos de CDNs confiables (xlsx, jspdf, fuentes): stale-while-revalidate
  if (CACHEABLE_CDN_HOSTS.has(url.hostname)) {
    event.respondWith(
      caches.open(CDN_CACHE_NAME).then(cache =>
        cache.match(event.request).then(cached => {
          const networkFetch = fetch(event.request).then(response => {
            if (response && (response.ok || response.type === 'opaque')) {
              cache.put(event.request, response.clone());
            }
            return response;
          }).catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
    return;
  }

  // Archivos locales de la app (GitHub Pages): network-first sin caché HTTP vieja + fallback offline
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' }).then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      }).catch(() =>
        caches.match(event.request, { ignoreSearch: true }).then(response => {
          if (response) return response;
          if (event.request.mode === 'navigate') return caches.match('./index.html');
          return response;
        })
      )
    );
  }
});
