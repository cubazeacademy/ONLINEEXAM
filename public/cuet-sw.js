/* CUET Learning Platform Service Worker — Limited Offline Support for Notes & App Shell Only */
const CACHE_NAME = 'cuet-learning-offline-v3';
const STATIC_ASSETS = [
  '/cuet',
  '/cuet.html',
  '/css/cuet.css',
  '/js/cuet/cuetApi.js',
  '/js/cuet/cuetAdmin.js',
  '/js/cuet/cuetStudent.js',
  '/js/cuet/cuetApp.js',
  '/assets/cuet/cuet-logo.svg',
  '/assets/cuet/cuet-favicon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  // Never intercept or mock MCQ Practice or Mock Test live endpoints
  if (url.pathname.startsWith('/api/cuet/')) {
    if (url.pathname.includes('/notes/') && url.pathname.endsWith('/pdf')) {
      event.respondWith(
        fetch(event.request)
          .then((res) => {
            if (res.ok) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
            }
            return res;
          })
          .catch(() => caches.match(event.request))
      );
    }
    return;
  }

  // Static CUET shell assets: network-first with cache fallback for offline reading
  if (
    url.pathname === '/cuet' ||
    url.pathname.startsWith('/cuet/') ||
    url.pathname.startsWith('/css/cuet') ||
    url.pathname.startsWith('/js/cuet/') ||
    url.pathname.startsWith('/assets/cuet/')
  ) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
  }
});
