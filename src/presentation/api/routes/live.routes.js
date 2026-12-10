'use strict';

// Données en direct : appels actifs, clients WS, cache, recherche, journaux.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const logger = require('../../../logger');
const { LOG_BUFFER, LOG_BUFFER_MAX } = require('./shared');

module.exports = function registerLive(router, ctx) {
  const { wsServer, callHandler, crm } = ctx;

  // ── Routes protégées (session requise) ──────────────────────────────────


  // ── Routes protégées (session requise, sauf auth) ────────────────────────

  router.get('/api/calls/active', (req, res) => {
    res.json({ count: callHandler.activeCallsCount, calls: callHandler.getActiveCalls() });
  });

  router.get('/api/ws/clients', (req, res) => {
    res.json({ count: wsServer.connectedCount, subscriptions: wsServer.subscriptions });
  });

  router.post('/api/cache/clear', (req, res) => {
    const { phone } = req.body || {};
    crm.invalidateCache(phone || null);
    logger.info('Cache contacts vidé', { phone: phone || 'all' });
    res.json({ ok: true, message: phone ? `Cache vidé pour ${phone}` : 'Cache entier vidé' });
  });


  // GET /api/odoo/search - Recherche de contacts par nom ou société
  router.get('/api/odoo/search', async (req, res) => {
    try {
      const { q, limit } = req.query;
      
      if (!q || q.trim().length < 2) {
        return res.status(400).json({ 
          ok: false, 
          error: 'Le paramètre q (recherche) doit contenir au moins 2 caractères' 
        });
      }

      const contacts = await crm.searchContacts(
        q.trim(), 
        parseInt(limit) || 20
      );
      
      res.json({ 
        ok: true, 
        query: q.trim(),
        count: contacts.length,
        data: contacts 
      });
    } catch (err) {
      logger.error('Erreur recherche Odoo', { error: err.message, query: req.query.q });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.get('/api/logs', (req, res) => {
    const limit = Math.min(parseInt(req.query.limit || '200', 10), LOG_BUFFER_MAX);
    res.json(LOG_BUFFER.slice(-limit));
  });

  router.post('/api/ws/broadcast', (req, res) => {
    const { type = 'test', data = {} } = req.body || {};
    res.json({ ok: true, sent: wsServer.broadcast(type, data) });
  });
};
