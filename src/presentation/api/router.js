'use strict';

/**
 * Routeur principal : middlewares globaux, garde d'authentification /api/*,
 * puis enregistrement des modules de routes (routes/*.routes.js) dans l'ordre.
 */
const { Router } = require('express');
const {
  errorHandler,
  notFoundHandler,
  requestLogger,
  sanitizeInput,
  requireSession,
} = require('./middleware');
const { localOnly } = require('./middleware/access');
const ROUTE_MODULES = require('./routes');

// Middleware pour protéger les routes /api/* (sauf auth et webhooks)
function apiRequireSession(req, res, next) {
  // Note : req.path à ce stade est le path RELATIF (sans /api/ car le router
  // est monté sur /api). On vérifie donc sans le préfixe /api.
  const p = req.path;
  const isPublic =
    p.startsWith('/auth/') ||
    p.startsWith('/webhook/');
  if (isPublic) return next();
  return requireSession(req, res, next);
}

function createRouter({ ucmHttpClient, ucmWsClient, crmClient, odooClient, wsServer, callHandler, webhookManager, callHistory, sireneService, annuaireService, googlePlacesService, spamScoreService, cdrSyncService, notificationService }) {
  // Rétrocompatibilité : accepter odooClient ou crmClient
  const crm = crmClient || odooClient;
  const router = Router();

  // ── Middlewares globaux ──────────────────────────────────────────────────
  // Logging des requêtes
  router.use(requestLogger);

  // Sanitization des entrées
  router.use(sanitizeInput);

  // ── Authentification obligatoire sur toutes les routes /api/* ────────────
  // Routes publiques (sans auth). Préfixes SANS /api : router.use('/api', ...) consomme
  // le préfixe /api, donc req.path à l'intérieur est déjà relatif à /api.
  // Chaque route listée ici applique SON propre contrôle d'accès (voir
  // middleware/access.js) : rien n'est ouvert à Internet sans garde.
  const PUBLIC_ROUTES = [
    '/webhook/odoo/partner',  // jeton webhook (?token= / X-Webhook-Token) ou interne
    '/recordings/download',   // session admin ou interne (Whisper via localhost)
    '/phonebook/ucm.xml',     // IP du PABX, jeton webhook, session ou interne
    '/dougs/',                // interne uniquement (tunnel SSH depuis le DGX)
  ];
  
  router.use('/api/dougs', localOnly);

  router.use('/api', (req, res, next) => {
    // Vérifier si la route est publique
    const isPublic = PUBLIC_ROUTES.some(route => 
      req.path.startsWith(route.replace(/\/$/, ''))
    );
    
    if (isPublic) {
      next(); // Pas d'auth requise
    } else {
      apiRequireSession(req, res, next); // Auth obligatoire
    }
  });

  // ── Modules de routes (ordre d'enregistrement significatif) ─────────────
  const ctx = {
    ucmHttpClient, ucmWsClient, crmClient, odooClient, wsServer, callHandler,
    webhookManager, callHistory, sireneService, annuaireService,
    googlePlacesService, spamScoreService, cdrSyncService, notificationService, crm,
  };
  for (const register of ROUTE_MODULES) register(router, ctx);

  // ── Gestion d'erreurs (en dernier) ──────────────────────────────────────
  router.use(notFoundHandler);
  router.use(errorHandler);

  return router;
}

module.exports = createRouter;
