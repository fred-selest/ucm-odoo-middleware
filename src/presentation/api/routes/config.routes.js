'use strict';

// Configuration UCM / Odoo / Dolibarr / Whisper / notifications.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const axios = require('axios');
const config = require('../../../config');
const logger = require('../../../logger');
const { LOG_BUFFER } = require('./shared');
const { requireSession } = require('../middleware');

module.exports = function registerConfig(router, ctx) {
  const { ucmHttpClient, ucmWsClient, callHistory, cdrSyncService, crm, notificationService } = ctx;

  // ── Configuration UCM / Odoo ────────────────────────────────────────────
  router.get('/api/config', (req, res) => {
    res.json({
      crm: {
        type: config.crm?.type || 'odoo',
      },
      ucm: {
        mode:            config.ucm.mode,
        host:            config.ucm.host,
        webPort:         config.ucm.webPort,
        username:        config.ucm.username,
        watchExtensions: config.ucm.watchExtensions,
        httpConnected:   ucmHttpClient?.authenticated || false,
        wsConnected:     ucmWsClient?.connected || false,
      },
      odoo: {
        url:      config.odoo.url,
        db:       config.odoo.db,
        username: config.odoo.username,
        // apiKey non exposée
      },
      dolibarr: {
        url:      config.dolibarr?.url      || '',
        userId:   config.dolibarr?.userId   || 1,
        entityId: config.dolibarr?.entityId || null,
        // apiKey non exposée
      },
      whisper: {
        enabled:        config.whisper.enabled,
        mode:           config.whisper.mode,
        model:          config.whisper.model,
        language:       config.whisper.language,
        command:        config.whisper.command,
        maxDurationSec: config.whisper.maxDurationSec,
        apiUrl:         config.whisper.apiUrl,
        hasApiKey:      !!config.whisper.apiKey,
        // apiKey non exposée
      },
    });
  });

  router.post('/api/config/ucm', async (req, res) => {
    const { host, port, username, secret, watchExtensions, mode, webPort, webUser, webPassword } = req.body || {};
    const fields = {};
    if (mode)            fields.mode            = mode.trim();
    if (host)            fields.host            = host.trim();
    if (port)            fields.port            = parseInt(port, 10);
    if (username)        fields.username        = username.trim();
    if (secret !== undefined && secret !== '') fields.secret = secret;
    if (webPort)         fields.webPort         = parseInt(webPort, 10);
    if (fields.webPort)  fields.webPort         = parseInt(fields.webPort, 10);
    if (watchExtensions !== undefined)
      fields.watchExtensions = Array.isArray(watchExtensions)
        ? watchExtensions : watchExtensions.split(',').map(s => s.trim()).filter(Boolean);

    config.applyUcm(fields);
    logger.info('Admin: config UCM mise à jour', { user: req.session?.username, fields: Object.keys(fields) });

    // Reconnexion UCM
    await ucmHttpClient.disconnect();
    ucmWsClient.disconnect();
    setTimeout(async () => {
      try {
        await ucmHttpClient.connect();
        ucmWsClient.connect();
      } catch (err) {
        logger.error('UCM: échec reconnexion', { error: err.message });
      }
    }, 500);

    res.json({ ok: true, message: 'Configuration UCM sauvegardée — reconnexion en cours' });
  });

  router.post('/api/config/odoo', async (req, res) => {
    const { url, db, username, apiKey } = req.body || {};
    const fields = {};
    if (url)      fields.url      = url.trim();
    if (db)       fields.db       = db.trim();
    if (username) fields.username = username.trim();
    if (apiKey)   fields.apiKey   = apiKey.trim();

    config.applyOdoo(fields);
    logger.info('Admin: config Odoo mise à jour', { user: req.session?.username, fields: Object.keys(fields) });

    // Ré-authentification
    crm.invalidateCache();
    try {
      await crm.authenticate();
      res.json({ ok: true, message: 'Configuration Odoo sauvegardée — authentification OK' });
    } catch (err) {
      res.json({ ok: false, message: `Sauvegardé mais auth échouée : ${err.message}` });
    }
  });

  // POST /api/config/dolibarr — Configurer l'adaptateur Dolibarr
  router.post('/api/config/dolibarr', async (req, res) => {
    const { url, apiKey, userId, entityId } = req.body || {};
    const fields = {};
    if (url)      fields.url      = url.trim();
    if (apiKey)   fields.apiKey   = apiKey.trim();
    if (userId)   fields.userId   = parseInt(userId, 10);
    if (entityId) fields.entityId = entityId;

    config.applyDolibarr(fields);
    logger.info('Admin: config Dolibarr mise à jour', { user: req.session?.username, fields: Object.keys(fields) });

    crm.invalidateCache();
    try {
      await crm.authenticate();
      res.json({ ok: true, message: 'Configuration Dolibarr sauvegardée — authentification OK' });
    } catch (err) {
      res.json({ ok: false, message: `Sauvegardé mais auth échouée : ${err.message}` });
    }
  });

  // POST /api/config/whisper — Configurer la transcription Whisper
  router.post('/api/config/whisper', (req, res) => {
    const { enabled, mode, model, language, command, maxDurationSec, apiKey, apiUrl } = req.body || {};
    const fields = {};
    if (enabled !== undefined)        fields.enabled        = enabled === true || enabled === 'true';
    if (mode)                         fields.mode           = mode.trim();
    if (model)                        fields.model          = model.trim();
    if (language)                     fields.language       = language.trim();
    if (command !== undefined)        fields.command        = command.trim();
    if (maxDurationSec)               fields.maxDurationSec = parseInt(maxDurationSec, 10);
    
    // PROTECTION MAXIMALE API KEY :
    // 1. Si apiKey est absente du body → on ne touche à rien (fields.apiKey ne sera pas défini)
    // 2. Si apiKey est présente mais vide → on l'ignore (ne pas écraser l'existant)
    // 3. Si apiKey est présente et non vide → on la met à jour
    if (apiKey !== undefined && apiKey !== null && typeof apiKey === 'string' && apiKey.trim() !== '') {
      fields.apiKey = apiKey.trim();
      logger.info('Config Whisper: API key mise à jour (nouvelle valeur fournie)');
    } else if (apiKey !== undefined) {
      logger.warn('Config Whisper: API key ignorée (valeur vide ou null) - conservation de l\'existant');
    }
    
    if (apiUrl)                       fields.apiUrl         = apiUrl.trim();

    config.applyWhisper(fields);
    logger.info('Admin: config Whisper mise à jour', { user: req.session?.username, fields: Object.keys(fields) });
    res.json({ ok: true, message: 'Configuration Whisper sauvegardée' });
  });

  // GET /api/config/whisper/models — Liste des modèles disponibles sur le serveur configuré
  router.get('/api/config/whisper/models', requireSession, async (req, res) => {
    const serverModels = [];
    try {
      const whisperUrl = config.whisper.apiUrl || '';
      if (whisperUrl) {
        const modelsUrl = whisperUrl.replace(/\/audio\/transcriptions.*$/, '/models');
        const response = await axios.get(modelsUrl, { timeout: 5000 });
        if (Array.isArray(response.data?.data)) {
          serverModels.push(...response.data.data.map(m => m.id).sort());
        }
      }
    } catch { /* serveur inaccessible ou non compatible */ }
    res.json({ ok: true, models: serverModels });
  });

  // GET /api/config/whisper/test — Tester la disponibilité de Whisper
  router.get('/api/config/whisper/test', requireSession, async (req, res) => {
    const whisper = cdrSyncService?._whisper;
    if (!whisper) return res.json({ ok: false, status: 'error', message: 'Service Whisper non initialisé' });

    if (!config.whisper.enabled) {
      return res.json({ ok: false, status: 'disabled', message: 'Whisper est désactivé dans la configuration' });
    }

    if (config.whisper.mode === 'api') {
      if (!config.whisper.apiKey) {
        return res.json({ ok: false, status: 'error', message: 'Mode API : clé API manquante' });
      }
      // Sonde réelle : une URL configurée ne prouve pas que le service répond.
      try {
        const axios = require('axios');
        const origin = new URL(config.whisper.apiUrl).origin;
        let reachable = false;
        for (const path of ['/health', '/v1/models']) {
          try {
            const probe = await axios.get(origin + path, {
              headers: { Authorization: `Bearer ${config.whisper.apiKey}` }, timeout: 5000,
            });
            if (probe.status < 400) { reachable = true; break; }
          } catch { /* essayer la sonde suivante */ }
        }
        if (!reachable) {
          return res.json({ ok: false, status: 'error', message: `API Whisper injoignable (${origin})` });
        }
      } catch (err) {
        return res.json({ ok: false, status: 'error', message: `URL Whisper invalide : ${err.message}` });
      }
      return res.json({ ok: true, status: 'ready', message: `Mode API prêt (${config.whisper.apiUrl})` });
    }

    // Mode local : détecter la commande
    try {
      const cmd = await whisper._detectCommand();
      if (!cmd) {
        return res.json({ ok: false, status: 'error', message: 'Commande whisper introuvable. Vérifiez que openai-whisper est installé dans le container.' });
      }
      return res.json({ ok: true, status: 'ready', message: `Whisper local détecté : ${cmd} (modèle : ${config.whisper.model}, langue : ${config.whisper.language})` });
    } catch (err) {
      return res.json({ ok: false, status: 'error', message: `Erreur détection : ${err.message}` });
    }
  });

  // POST /api/config/whisper/run — Lancer une transcription batch
  router.post('/api/config/whisper/run', requireSession, async (req, res) => {
    const whisper = cdrSyncService?._whisper;
    if (!whisper) return res.json({ ok: false, message: 'Service Whisper non initialisé' });
    if (!config.whisper.enabled) return res.json({ ok: false, message: 'Whisper est désactivé' });

    const pending = await callHistory.getCallsNeedingTranscription(100);
    if (pending.length === 0) return res.json({ ok: true, count: 0, message: 'Aucun enregistrement en attente de transcription' });

    // Lancer en arrière-plan et répondre immédiatement
    const total = pending.length;
    whisper.processNewRecordings().catch(() => {});
    res.json({ ok: true, message: `Transcription lancée pour ${total} enregistrement(s) en attente` });
  });

  // GET /api/config/whisper/logs — Logs récents liés à Whisper
  router.get('/api/config/whisper/logs', requireSession, (req, res) => {
    const limit = Math.min(parseInt(req.query.limit || '50', 10), 200);
    const entries = LOG_BUFFER.filter(e => e.msg && e.msg.toLowerCase().includes('whisper'));
    res.json(entries.slice(-limit));
  });

  // ── Configuration Notifications ────────────────────────────────────────────

  // GET /api/config/notifications — Obtenir la configuration
  router.get('/api/config/notifications', requireSession, (req, res) => {
    res.json({
      telegram: {
        token: config.telegram.token ? '***' : '',
        chatIds: config.telegram.chatIds,
        configured: !!config.telegram.token,
      },
      smtp: {
        host: config.smtp.host,
        port: config.smtp.port,
        from: config.smtp.from,
        configured: !!config.smtp.host && !!config.smtp.from,
      },
      missedCallThreshold: config.notifications.missedCallThreshold,
      dailySummary: {
        enabled: config.notifications.dailySummaryEnabled,
        time: config.notifications.dailySummaryTime,
      },
    });
  });

  // POST /api/config/notifications — Sauvegarder la configuration
  router.post('/api/config/notifications', requireSession, async (req, res) => {
    try {
      const { telegram, smtp, missedCallThreshold, dailySummary } = req.body || {};

      // Mettre à jour le service
      notificationService.updateConfig({
        telegram,
        smtp,
        missedCallThreshold,
        dailySummary: {
          enabled: dailySummary?.enabled,
          time: dailySummary?.time,
        },
      });

      res.json({ ok: true, message: 'Configuration notifications sauvegardée' });
    } catch (err) {
      logger.error('Erreur config notifications', { error: err.message });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // POST /api/config/notifications/test — Tester l'envoi
  router.post('/api/config/notifications/test', requireSession, async (req, res) => {
    try {
      const { type = 'telegram' } = req.body || {};
      const success = await notificationService.testNotification(type);
      res.json({ ok: success, message: success ? 'Test réussi' : 'Échec du test' });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // POST /api/webpush/subscribe — S'abonner aux notifications Web Push
  router.post('/api/webpush/subscribe', async (req, res) => {
    try {
      const subscription = req.body;
      notificationService.addSubscription(subscription);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
};
