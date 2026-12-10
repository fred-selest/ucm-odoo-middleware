/**
 * Service Worker — PWA UCM Admin
 *
 * Stratégie :
 *   - Cache-first pour les assets statiques (CSS/JS/fonts/images/icons)
 *   - Network-first avec fallback cache pour l'API (/api/*)
 *   - Network-only pour les endpoints temps réel (/api/auth/*, /metrics)
 *
 * Versioning : CACHE_NAME bumpé à chaque breaking change
 */

const CACHE_NAME = 'ucm-admin-v2';
const STATIC_ASSETS = [
  '/admin/',
  '/admin/manifest.json',
  '/admin/icons/icon-192.svg',
  '/admin/icons/icon-512.svg',
  '/admin/css/theme.css',
  '/admin/css/components.css',
  '/admin/css/layout.css',
  '/admin/css/responsive.css',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Pas de cache pour les endpoints temps réel ou non-GET
  if (request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/auth/')) return; // session: jamais cacher
  if (url.pathname === '/metrics') return;            // Prometheus: temps réel
  if (url.pathname.startsWith('/api/webhook/')) return; // webhooks
  if (url.pathname.startsWith('/api/sirene/')) return;  // SIRENE enrichment

  // Network-first pour l'interface admin (HTML/JS/CSS/icônes) : un déploiement
  // est visible immédiatement ; le cache ne sert qu'hors ligne. (En cache-first,
  // les PWA installées gardaient l'ancien JS indéfiniment.)
  if (url.origin === self.location.origin && url.pathname.startsWith('/admin/')) {
    event.respondWith(
      fetch(request).then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(request, clone));
        }
        return res;
      }).catch(() => caches.match(request))
    );
    return;
  }

  // Network-first avec fallback cache pour les API GET
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request).then((res) => {
        // Cache uniquement les réponses 200 et courtes (< 1 MB)
        if (res.ok) {
          const clone = res.clone();
          res.clone().text().then((body) => {
            if (body.length < 1024 * 1024) {
              caches.open(CACHE_NAME).then((c) => c.put(request, clone));
            }
          }).catch(() => {});
        }
        return res;
      }).catch(() => caches.match(request))
    );
    return;
  }
});

// Permet au client de forcer la mise à jour du SW
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});