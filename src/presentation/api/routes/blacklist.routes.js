'use strict';

// Score spam et liste noire.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const logger = require('../../../logger');

module.exports = function registerBlacklist(router, ctx) {
  const { callHistory, spamScoreService } = ctx;

  // ── Spam Score (Tellows) ──────────────────────────────────────────────
  if (spamScoreService) {
    router.get('/api/spam/check/:phone', async (req, res) => {
      try {
        const result = await spamScoreService.check(req.params.phone);
        res.json({ ok: true, data: result });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });
  }

  // ── Blacklist ────────────────────────────────────────────────────────────
  if (callHistory) {
    // GET /api/blacklist - Liste des numéros bloqués
    router.get('/api/blacklist', async (req, res) => {
      try {
        const options = {
          limit: parseInt(req.query.limit) || 50,
          offset: parseInt(req.query.offset) || 0,
          active: req.query.active !== 'false'
        };
        const blacklist = await callHistory.getBlacklist(options);
        res.json({ ok: true, data: blacklist });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });

    // POST /api/blacklist - Ajouter un numéro
    router.post('/api/blacklist', async (req, res) => {
      try {
        const { phoneNumber, reason } = req.body || {};
        if (!phoneNumber) {
          return res.status(400).json({ ok: false, error: 'phoneNumber requis' });
        }
        await callHistory.addToBlacklist(phoneNumber, reason, req.session?.username);
        res.json({ ok: true, message: 'Numéro ajouté à la blacklist' });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });

    // POST /api/blacklist/import - Import en masse
    router.post('/api/blacklist/import', async (req, res) => {
      try {
        const { numbers, source } = req.body || {};
        if (!numbers || !Array.isArray(numbers) || !numbers.length) {
          return res.status(400).json({ ok: false, error: 'Tableau numbers requis' });
        }
        let added = 0;
        for (const entry of numbers) {
          const phone = typeof entry === 'string' ? entry : entry.phone;
          const reason = typeof entry === 'string' ? (source || 'Import') : (entry.reason || source || 'Import');
          if (!phone) continue;
          await callHistory.addToBlacklist(phone, reason, req.session?.username);
          added++;
        }
        logger.info('Blacklist import', { added, source });
        res.json({ ok: true, added });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });

    // POST /api/blacklist/import-spam-fr - Importer les préfixes spam français connus
    router.post('/api/blacklist/import-spam-fr', async (req, res) => {
      try {
        const spamPrefixes = [
          { prefix: '0162*', reason: 'Plage démarchage ARCEP (01 62)' },
          { prefix: '0163*', reason: 'Plage démarchage ARCEP (01 63)' },
          { prefix: '0270*', reason: 'Plage démarchage ARCEP (02 70)' },
          { prefix: '0271*', reason: 'Plage démarchage ARCEP (02 71)' },
          { prefix: '0377*', reason: 'Plage démarchage ARCEP (03 77)' },
          { prefix: '0378*', reason: 'Plage démarchage ARCEP (03 78)' },
          { prefix: '0423*', reason: 'Plage démarchage ARCEP (04 23)' },
          { prefix: '0424*', reason: 'Plage démarchage ARCEP (04 24)' },
          { prefix: '0425*', reason: 'Plage démarchage ARCEP (04 25)' },
          { prefix: '0568*', reason: 'Plage démarchage ARCEP (05 68)' },
          { prefix: '0569*', reason: 'Plage démarchage ARCEP (05 69)' },
          { prefix: '0948*', reason: 'Plage démarchage ARCEP (09 48)' },
          { prefix: '0949*', reason: 'Plage démarchage ARCEP (09 49)' },
          { prefix: '07000*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07001*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07002*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07003*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07004*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07005*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07006*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07007*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07008*', reason: 'Plage M2M (machine-to-machine)' },
          { prefix: '07009*', reason: 'Plage M2M (machine-to-machine)' },
        ];
        let added = 0;
        for (const { prefix, reason } of spamPrefixes) {
          await callHistory.addToBlacklist(prefix, reason, 'import-arcep');
          added++;
        }
        logger.info('Blacklist: import préfixes spam FR', { added });
        res.json({ ok: true, added });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });

    // DELETE /api/blacklist/:phone - Retirer un numéro
    router.delete('/api/blacklist/:phone', async (req, res) => {
      try {
        await callHistory.removeFromBlacklist(req.params.phone);
        res.json({ ok: true, message: 'Numéro retiré de la blacklist' });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });

    // GET /api/blacklist/check/:phone - Vérifier si bloqué
    router.get('/api/blacklist/check/:phone', async (req, res) => {
      try {
        const isBlocked = await callHistory.isBlacklisted(req.params.phone);
        res.json({ ok: true, isBlocked });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    });
  }
};
