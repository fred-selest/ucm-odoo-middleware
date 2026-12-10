'use strict';

// Système : webhook UCM, test Odoo, statut, temps réel, santé.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const config = require('../../../config');
const logger = require('../../../logger');
const { APP_VERSION } = require('./shared');
const { requireSession } = require('../middleware');

module.exports = function registerSystem(router, ctx) {
  const { ucmHttpClient, ucmWsClient, wsServer, callHandler, webhookManager, crm } = ctx;

  // ── Webhook UCM (public, protégé par token dans l'URL) ───────────────────
  router.get('/webhook/:token', (req, res) => {
    const { token } = req.params;
    if (!webhookManager?.hasToken(token)) {
      return res.status(401).json({ error: 'Token invalide' });
    }
    const ok = webhookManager.processEvent(token, req.query);
    if (!ok) return res.status(400).json({ error: 'Paramètre event manquant ou inconnu' });
    res.json({ ok: true });
  });

  // ── Test Odoo (session requise) ──────────────────────────────────────────
  router.post('/api/odoo/test', async (req, res) => {
    try {
      const { phone } = req.body || {};
      if (phone) {
        const contact = await crm.findContactByPhone(phone);
        return res.json({ ok: true, contact });
      }
      await crm.ensureAuthenticated();
      res.json({ ok: true, message: 'Connexion Odoo OK' });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ── Statut public minimal (version + état global, sans détail d'infra) ──
  router.get('/status', (req, res) => {
    const { healthAgent } = req.app.locals;
    res.json({
      version:   APP_VERSION,
      status:    healthAgent ? (healthAgent.isHealthy() ? 'ok' : 'degraded') : 'unknown',
      timestamp: new Date().toISOString(),
    });
  });

  // ── Statut détaillé (session requise) ───────────────────────────────────
  const buildStatus = () => ({
    version: APP_VERSION,
    ucm: {
      httpConnected: ucmHttpClient?.authenticated || false,
      wsConnected: ucmWsClient?.connected || false,
      mode:      config.ucm.mode,
      host:      config.ucm.host,
      port:      config.ucm.webPort,
      watchExtensions: config.ucm.watchExtensions,
    },
    crm: {
      type:          crm.crmType || config.crm?.type || 'odoo',
      authenticated: crm.isAuthenticated() || false,
      cacheSize:     crm.cacheSize,
    },
    odoo: {
      url:           config.odoo.url,
      db:            config.odoo.db,
      authenticated: config.crm?.type !== 'dolibarr' ? (crm.isAuthenticated() || false) : null,
    },
    websocket: {
      clients:       wsServer.connectedCount,
      subscriptions: wsServer.subscriptions,
    },
    calls:     { active: callHandler.activeCallsCount },
    whisper: {
      enabled:        config.whisper.enabled,
      mode:           config.whisper.mode,
      model:          config.whisper.model,
      language:       config.whisper.language,
    },
    uptime:    process.uptime(),
    memory:    process.memoryUsage(),
    timestamp: new Date().toISOString(),
  });

  router.get('/api/status', requireSession, (req, res) => {
    res.json(buildStatus());
  });

  // ── Temps réel : le serveur pousse statut et journaux aux tableaux de bord
  // authentifiés (remplace l'interrogation toutes les 3–5 s de chaque onglet).
  const STATUS_PUSH_MS = 10000;
  const pushStatus = () => {
    if (wsServer?.connectedCount) wsServer.broadcast('status', buildStatus());
  };
  if (wsServer?.on) {
    wsServer.on('authenticated', (clientId) => wsServer.sendTo(clientId, 'status', buildStatus()));
    wsServer.on('authenticated', pushStatus); // nombre de clients changé pour les autres
    wsServer.on('closed', pushStatus);
    const statusTimer = setInterval(pushStatus, STATUS_PUSH_MS);
    if (typeof statusTimer.unref === 'function') statusTimer.unref();

    let pushingLog = false; // garde anti-réentrance (un log émis pendant l'envoi)
    logger.on('data', (info) => {
      if (pushingLog || !wsServer.connectedCount) return;
      pushingLog = true;
      try {
        wsServer.broadcast('log', { ts: new Date().toISOString(), level: info.level, msg: info.message });
      } finally {
        pushingLog = false;
      }
    });
  }

  // ── Healthcheck public ──────────────────────────────────────────────────
  router.get('/health', (req, res) => {
    const { healthAgent } = req.app.locals;
    if (healthAgent) {
      const status = healthAgent.getStatus();
      const isHealthy = healthAgent.isHealthy();
      res.status(isHealthy ? 200 : 503).json({
        version:  APP_VERSION,
        status:   isHealthy ? 'ok' : 'degraded',
        services: {
          ucmHttp:      status.ucmHttp,
          ucmWebSocket: status.ucmWebSocket,
          odoo:         status.odoo,
          database:     status.database,
          ...(status.dolibarr !== 'disabled' && { dolibarr: status.dolibarr }),
        },
        timestamp: status.timestamp,
      });
    } else {
      const ucmHttpOk = ucmHttpClient?.authenticated || false;
      const ucmWsOk = ucmWsClient?.connected || false;
      const ucmOk = ucmHttpOk && ucmWsOk;
      res.status(ucmOk ? 200 : 503).json({
        version: APP_VERSION,
        status: ucmOk ? 'ok' : 'degraded',
        ucm: ucmOk,
        ucmHttp: ucmHttpOk,
        ucmWs: ucmWsOk,
        timestamp: new Date().toISOString(),
      });
    }
  });

  // ── Supervision détaillée ───────────────────────────────────────────────
  router.get('/api/health/status', requireSession, (req, res) => {
    const { healthAgent } = req.app.locals;
    if (!healthAgent) {
      return res.status(503).json({ error: 'Agent de supervision non initialisé' });
    }
    res.json(healthAgent.getStatus());
  });
};
