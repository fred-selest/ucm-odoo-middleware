'use strict';

// Click-to-call, notes, tags, notation, détail d'appel.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const logger = require('../../../logger');

module.exports = function registerCalls(router, ctx) {
  const { ucmHttpClient, wsServer, callHistory } = ctx;

  // ═══════════════════════════════════════════════════════════════════════════
  // ══ CLICK-TO-CALL (Ringover style) ═════════════════════════════════════════
  // ═══════════════════════════════════════════════════════════════════════════

  // POST /api/calls/dial - Initier un appel click-to-call
  router.post('/api/calls/dial', async (req, res) => {
    try {
      const { phone, exten, contactId } = req.body;
      
      if (!phone || !exten) {
        return res.status(400).json({ ok: false, error: 'Numéro et extension requis' });
      }

      // Créer un uniqueId pour cet appel
      const uniqueId = `dial-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      
      // Enregistrer l'appel sortant dans l'historique
      if (callHistory) {
        await callHistory.createCall({
          uniqueId,
          callerIdNum: phone,
          exten,
          direction: 'outbound',
          agentExten: exten
        });
      }

      // APPEL RÉEL VIA UCM HTTP API
      logger.info('Click-to-call: appel UCM en cours...', { phone, exten, uniqueId });
      
      // Déterminer si c'est un appel interne ou externe
      const isInternal = /^[0-9]{3,4}$/.test(phone); // Extension interne (3-4 chiffres)
      
      if (isInternal) {
        await ucmHttpClient.dialExtension(exten, phone);
        logger.info('Click-to-call: extension dialed', { exten, callee: phone, uniqueId });
      } else {
        await ucmHttpClient.dialOutbound(exten, phone);
        logger.info('Click-to-call: outbound dialed', { exten, outbound: phone, uniqueId });
      }
      
      // Diffuser l'événement aux agents
      const callInfo = {
        uniqueId,
        callerIdNum: phone,
        exten,
        direction: 'outbound',
        timestamp: new Date().toISOString(),
        contactId
      };

      wsServer.broadcast('call:outbound', callInfo);

      logger.info('Click-to-call initié', { phone, exten, uniqueId, user: req.session?.username });

      res.json({
        ok: true,
        uniqueId,
        message: `Appel en cours vers ${phone}`,
        call: callInfo
      });
    } catch (err) {
      logger.error('Erreur click-to-call', { error: err.message, stack: err.stack });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ══ GESTION DES NOTES ET TAGS ══════════════════════════════════════════════
  // ═══════════════════════════════════════════════════════════════════════════

  // POST /api/calls/:uniqueId/notes - Ajouter une note à un appel
  router.post('/api/calls/:uniqueId/notes', async (req, res) => {
    try {
      const { note } = req.body;
      if (!note || !note.trim()) {
        return res.status(400).json({ ok: false, error: 'Note requise' });
      }

      await callHistory.addCallNote(req.params.uniqueId, note.trim(), req.session?.username);
      res.json({ ok: true, message: 'Note ajoutée' });
    } catch (err) {
      logger.error('Erreur ajout note', { error: err.message, uniqueId: req.params.uniqueId });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // PUT /api/calls/:uniqueId/tags - Mettre à jour les tags d'un appel
  router.put('/api/calls/:uniqueId/tags', async (req, res) => {
    try {
      const { tags } = req.body;
      if (!Array.isArray(tags)) {
        return res.status(400).json({ ok: false, error: 'Tags doit être un tableau' });
      }

      await callHistory.updateCallTags(req.params.uniqueId, tags);
      res.json({ ok: true, message: 'Tags mis à jour', tags });
    } catch (err) {
      logger.error('Erreur mise à jour tags', { error: err.message, uniqueId: req.params.uniqueId });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // POST /api/calls/:uniqueId/rate - Noter un appel
  router.post('/api/calls/:uniqueId/rate', async (req, res) => {
    try {
      const { rating, notes } = req.body;
      if (!rating || rating < 1 || rating > 5) {
        return res.status(400).json({ ok: false, error: 'Rating entre 1 et 5 requis' });
      }

      await callHistory.rateCall(req.params.uniqueId, rating, notes);
      res.json({ ok: true, message: 'Appel noté', rating });
    } catch (err) {
      logger.error('Erreur notation appel', { error: err.message, uniqueId: req.params.uniqueId });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // GET /api/calls/:uniqueId - Détails d'un appel
  router.get('/api/calls/:uniqueId', async (req, res) => {
    try {
      const call = await callHistory.getCallByUniqueId(req.params.uniqueId);
      if (!call) {
        return res.status(404).json({ ok: false, error: 'Appel non trouvé' });
      }
      res.json({ ok: true, data: call });
    } catch (err) {
      logger.error('Erreur récupération appel', { error: err.message, uniqueId: req.params.uniqueId });
      res.status(500).json({ ok: false, error: err.message });
    }
  });
};
