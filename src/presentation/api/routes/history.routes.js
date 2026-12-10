'use strict';

// Historique des appels.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const logger = require('../../../logger');

module.exports = function registerHistory(router, ctx) {
  const { callHistory } = ctx;

  // ── Historique des appels ────────────────────────────────────────────────
  if (callHistory) {
    // GET /api/calls/history - Liste paginée des appels
    router.get('/api/calls/history', async (req, res) => {
      try {
        const options = {
          limit: parseInt(req.query.limit) || 50,
          offset: parseInt(req.query.offset) || 0,
          status: req.query.status,
          direction: req.query.direction,
          exten: req.query.exten,
          callerIdNum: req.query.caller,
          startDate: req.query.startDate,
          endDate: req.query.endDate,
          search: req.query.search
        };

        const [calls, total] = await Promise.all([
          callHistory.getCalls(options),
          callHistory.getCallsCount(options)
        ]);

        res.json({
          ok: true,
          data: calls,
          pagination: {
            total,
            limit: options.limit,
            offset: options.offset,
            hasMore: total > options.offset + options.limit
          }
        });
      } catch (err) {
        logger.error('Erreur récupération historique', { error: err.message });
        res.status(500).json({ ok: false, error: err.message });
      }
    });

    // GET /api/calls/history/:id - Détail d'un appel
    router.get('/api/calls/history/:id', async (req, res) => {
      try {
        const call = await callHistory.getCallById(req.params.id);
        if (!call) {
          return res.status(404).json({ ok: false, error: 'Appel non trouvé' });
        }
        res.json({ ok: true, data: call });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });

    // GET /api/calls/missed - Appels manqués
    router.get('/api/calls/missed', async (req, res) => {
      try {
        const limit = parseInt(req.query.limit) || 50;
        const calls = await callHistory.getCalls({ status: 'missed', limit });
        res.json({ ok: true, data: calls });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });

    // POST /api/calls/:id/notes - Ajouter une note
    router.post('/api/calls/:id/notes', async (req, res) => {
      try {
        const { notes } = req.body || {};
        await callHistory.db.run(
          'UPDATE calls SET notes = ? WHERE id = ?',
          [notes, req.params.id]
        );
        res.json({ ok: true });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });
  }
};
