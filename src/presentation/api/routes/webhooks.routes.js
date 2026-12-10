'use strict';

// Gestion des jetons webhook.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const logger = require('../../../logger');

module.exports = function registerWebhooks(router, ctx) {
  const { webhookManager } = ctx;

  // ── Gestion des tokens webhook ───────────────────────────────────────────
  router.get('/api/webhooks', (req, res) => {
    const tokens = webhookManager ? webhookManager.listTokens() : [];
    res.json({ ok: true, data: tokens });
  });
  router.post('/api/webhooks', (req, res) => {
    const { name } = req.body || {};
    if (!name?.trim()) return res.status(400).json({ error: 'name requis' });
    const entry = webhookManager.createToken(name.trim());
    logger.info('Admin: token webhook créé', { name, user: req.session?.username });
    res.json(entry);
  });

  router.patch('/api/webhooks/:token', (req, res) => {
    const { name, ucmHost, ucmWebPort, ucmWebUser, ucmWebPassword, notes } = req.body || {};
    const updated = webhookManager?.updateToken(req.params.token, {
      ...(name           !== undefined && { name }),
      ...(ucmHost        !== undefined && { ucmHost }),
      ...(ucmWebPort     !== undefined && { ucmWebPort: parseInt(ucmWebPort, 10) || 8089 }),
      ...(ucmWebUser     !== undefined && { ucmWebUser }),
      ...(ucmWebPassword !== undefined && ucmWebPassword !== '' && { ucmWebPassword }),
      ...(notes          !== undefined && { notes }),
    });
    if (!updated) return res.status(404).json({ error: 'Token introuvable' });
    logger.info('Admin: webhook mis à jour', { user: req.session?.username, token: req.params.token.slice(0,8) });
    res.json(updated);
  });

  router.post('/api/webhooks/:token/test-ucm', async (req, res) => {
    const info = webhookManager?.listTokens().find(t => t.token === req.params.token);
    if (!info) return res.status(404).json({ error: 'Token introuvable' });
    if (!info.ucmHost) return res.status(400).json({ error: 'Hôte UCM non configuré' });

    const axios = require('axios');
    const port  = info.ucmWebPort || 8089;
    const url   = `https://${info.ucmHost}:${port}/api`;
    try {
      await axios.get(url, { timeout: 4000, httpsAgent: new (require('https').Agent)({ rejectUnauthorized: false }) });
      res.json({ ok: true, message: `UCM joignable sur ${info.ucmHost}:${port}` });
    } catch (err) {
      if (err.response) {
        res.json({ ok: true, message: `UCM joignable sur ${info.ucmHost}:${port} (HTTP ${err.response.status})` });
      } else {
        res.json({ ok: false, message: `Impossible de joindre ${info.ucmHost}:${port} — ${err.message}` });
      }
    }
  });

  router.delete('/api/webhooks/:token', (req, res) => {
    const deleted = webhookManager?.deleteToken(req.params.token);
    if (!deleted) return res.status(404).json({ error: 'Token introuvable' });
    logger.info('Admin: token webhook supprimé', { user: req.session?.username });
    res.json({ ok: true });
  });
};
