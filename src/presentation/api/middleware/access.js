'use strict';

/**
 * Contrôles d'accès des routes « machine » (pas d'utilisateur connecté).
 *
 * Topologie de production : Internet → Nginx Proxy Manager → conteneur.
 * NPM ajoute TOUJOURS `X-Real-IP` et `X-Forwarded-For`. Une requête sans ces
 * en-têtes vient donc d'un appelant interne : tunnel SSH vers 127.0.0.1:3000
 * (sync Dougs depuis le DGX), autre conteneur du réseau Docker, ou le process
 * lui-même (Whisper télécharge les enregistrements via localhost).
 * Un client Internet ne peut pas retirer ces en-têtes : NPM les réécrit.
 */

const crypto = require('crypto');
const { checkSession } = require('./auth');

function isProxied(req) {
  return Boolean(req.headers['x-real-ip'] || req.headers['x-forwarded-for']);
}

/** IP réelle du client (derrière NPM) ou IP de la socket. */
function clientIp(req) {
  const real = req.headers['x-real-ip'];
  if (real) return String(real).trim();
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}

function sessionFrom(req) {
  return checkSession(String(req.headers['x-session-token'] || '').trim());
}

function deny(res, status, error) {
  return res.status(status).json({ ok: false, error });
}

/** Réservé aux appels internes (tunnel SSH, réseau Docker, localhost). */
function localOnly(req, res, next) {
  if (!isProxied(req)) return next();
  return deny(res, 403, 'Accès réservé au réseau interne');
}

/** Session admin valide, ou appel interne. */
function sessionOrLocal(req, res, next) {
  if (!isProxied(req)) return next();
  const session = sessionFrom(req);
  if (session) { req.session = session; return next(); }
  return deny(res, 401, 'Non authentifié');
}

/**
 * Jeton webhook (en-tête `X-Webhook-Token` ou `?token=`), validé par le
 * WebhookManager ; appel interne accepté.
 */
function webhookTokenOrLocal(webhookManager) {
  return (req, res, next) => {
    if (!isProxied(req)) return next();
    const token = String(req.headers['x-webhook-token'] || req.query?.token || '').trim();
    if (token && webhookManager?.hasToken?.(token)) return next();
    return deny(res, 401, 'Jeton webhook manquant ou invalide');
  };
}

/** Comparaison en temps constant (pas de fuite par le temps de réponse). */
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Secret partagé dédié à UN appelant (ex. Odoo) : `?token=` ou `X-Webhook-Token`
 * comparé en temps constant à la variable d'environnement `envName`.
 * Variable absente ou trop courte (< 32 car.) → route fermée (503) depuis Internet.
 * Appel interne toujours accepté.
 */
function sharedSecretOrLocal(envName) {
  return (req, res, next) => {
    if (!isProxied(req)) return next();
    const expected = process.env[envName] || '';
    if (expected.length < 32) return deny(res, 503, 'Webhook non configuré');
    const token = String(req.headers['x-webhook-token'] || req.query?.token || '').trim();
    if (token && safeEqual(token, expected)) return next();
    return deny(res, 401, 'Jeton webhook manquant ou invalide');
  };
}

/**
 * IP autorisée (ex. IP publique du PABX), jeton webhook, session admin,
 * ou appel interne.
 */
function allowlistOrAuth({ allowedIps = [], webhookManager } = {}) {
  const ips = new Set(allowedIps.map((s) => String(s).trim()).filter(Boolean));
  return (req, res, next) => {
    if (!isProxied(req)) return next();
    if (ips.has(clientIp(req))) return next();
    const token = String(req.headers['x-webhook-token'] || req.query?.token || '').trim();
    if (token && webhookManager?.hasToken?.(token)) return next();
    const session = sessionFrom(req);
    if (session) { req.session = session; return next(); }
    return deny(res, 403, 'Accès refusé');
  };
}

module.exports = {
  isProxied,
  clientIp,
  localOnly,
  sessionOrLocal,
  webhookTokenOrLocal,
  sharedSecretOrLocal,
  allowlistOrAuth,
  safeEqual,
};
