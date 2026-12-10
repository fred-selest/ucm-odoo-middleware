'use strict';

// Statuts agents, extensions, transfert.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const logger = require('../../../logger');

module.exports = function registerAgents(router, ctx) {
  const { ucmHttpClient, wsServer, callHandler, callHistory } = ctx;

  // ═══════════════════════════════════════════════════════════════════════════
  // ══ STATUTS AGENTS (Ringover style) ════════════════════════════════════════
  // ═══════════════════════════════════════════════════════════════════════════

  // GET /api/agents/status - Liste des statuts de tous les agents
  router.get('/api/agents/status', async (req, res) => {
    try {
      const agents = await callHistory.getAllAgentsStatus();
      res.json({ ok: true, data: agents });
    } catch (err) {
      logger.error('Erreur récupération statuts agents', { error: err.message });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // GET /api/agents/:exten/status - Statut d'un agent spécifique
  router.get('/api/agents/:exten/status', async (req, res) => {
    try {
      const status = await callHistory.getAgentStatus(req.params.exten);
      if (!status) {
        return res.json({ ok: true, data: { exten: req.params.exten, status: 'offline' } });
      }
      res.json({ ok: true, data: status });
    } catch (err) {
      logger.error('Erreur récupération statut agent', { error: err.message, exten: req.params.exten });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // PUT /api/agents/:exten/status - Mettre à jour le statut d'un agent
  router.put('/api/agents/:exten/status', async (req, res) => {
    try {
      const { status } = req.body;
      const validStatuses = ['available', 'busy', 'on_call', 'pause', 'offline'];
      
      if (!status || !validStatuses.includes(status)) {
        return res.status(400).json({ 
          ok: false, 
          error: `Statut invalide. Valeurs: ${validStatuses.join(', ')}` 
        });
      }

      await callHistory.updateAgentStatus(req.params.exten, status);

      // Diffuser le changement de statut à tous les clients WebSocket
      wsServer.broadcast('agent:status_changed', {
        exten: req.params.exten,
        status,
        timestamp: new Date().toISOString()
      });

      logger.info('Statut agent mis à jour', { exten: req.params.exten, status, user: req.session?.username });
      res.json({ ok: true, message: 'Statut mis à jour', status });
    } catch (err) {
      logger.error('Erreur mise à jour statut agent', { error: err.message, exten: req.params.exten });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // GET /api/agents/:exten/active-calls - Appels actifs d'un agent
  router.get('/api/agents/:exten/active-calls', async (req, res) => {
    try {
      const calls = await callHistory.getActiveCalls(req.params.exten);
      res.json({ ok: true, data: calls });
    } catch (err) {
      logger.error('Erreur récupération appels actifs', { error: err.message, exten: req.params.exten });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // POST /api/agents/:exten/dnd - Activer/désactiver DND
  router.post('/api/agents/:exten/dnd', async (req, res) => {
    try {
      const enable = !!req.body?.enable;
      await ucmHttpClient.doNotDisturb(req.params.exten, enable);
      wsServer.broadcast('agent:dnd_changed', { exten: req.params.exten, dnd: enable });
      logger.info('DND mis à jour', { exten: req.params.exten, dnd: enable, user: req.session?.username });
      res.json({ ok: true, dnd: enable });
    } catch (err) {
      logger.error('Erreur DND', { error: err.message, exten: req.params.exten });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // GET /api/extensions - Liste des extensions UCM
  router.get('/api/extensions', async (req, res) => {
    try {
      const result = await ucmHttpClient.listExtensions();
      res.json({ ok: true, data: result || [] });
    } catch (err) {
      logger.error('Erreur liste extensions', { error: err.message });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // POST /api/calls/:uniqueId/transfer - Transférer un appel
  router.post('/api/calls/:uniqueId/transfer', async (req, res) => {
    try {
      const { extension } = req.body || {};
      if (!extension) return res.status(400).json({ ok: false, error: 'extension requise' });

      // Chercher le channel dans les appels actifs
      const activeCall = callHandler.getActiveCalls().find(c => c.uniqueId === req.params.uniqueId);

      let channel = activeCall?.channel;

      // Fallback : chercher le channel en live dans l'UCM
      if (!channel) {
        const [bridged, unbridged] = await Promise.all([
          ucmHttpClient.listBridgedChannels().catch(() => []),
          ucmHttpClient.listUnBridgedChannels().catch(() => []),
        ]);
        const all = [...bridged, ...unbridged];
        const match = all.find(ch =>
          (ch.uniqueid || ch.UniqueID || ch.callid || ch.id) === req.params.uniqueId
        );
        channel = match?.channel || match?.Channel;
      }

      if (!channel) return res.status(404).json({ ok: false, error: 'Channel introuvable pour cet appel' });

      await ucmHttpClient.callTransfer(channel, extension);
      logger.info('Appel transféré', { uniqueId: req.params.uniqueId, extension, user: req.session?.username });
      res.json({ ok: true, message: `Appel transféré vers ${extension}` });
    } catch (err) {
      logger.error('Erreur transfert', { error: err.message, uniqueId: req.params.uniqueId });
      res.status(500).json({ ok: false, error: err.message });
    }
  });
};
