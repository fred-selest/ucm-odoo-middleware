'use strict';

// Enrichissement SIRENE / Annuaire Entreprises + webhook Odoo partenaire.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const logger = require('../../../logger');
const { _getPartnerName } = require('./shared');
const { sharedSecretOrLocal } = require('../middleware/access');
const { webhookLimiter } = require('../middleware');
const { PartnerEnrichmentService } = require('../../../application/PartnerEnrichmentService');

module.exports = function registerEnrichment(router, ctx) {
  const { sireneService, annuaireService, googlePlacesService, cdrSyncService, crm } = ctx;

  // ── SIRENE INSEE — Enrichissement fiches clients ────────────────────────

  // GET /api/sirene/search?q=nom entreprise
  router.get('/api/sirene/search', async (req, res) => {
    try {
      if (!sireneService?.isConfigured) {
        return res.status(501).json({ ok: false, error: 'Service SIRENE non configuré (INSEE_SIRENE_API_KEY manquante)' });
      }
      const { q, limit } = req.query;
      if (!q) return res.status(400).json({ ok: false, error: 'Paramètre q requis' });

      const results = await sireneService.searchByName(q, parseInt(limit) || 5);
      res.json({ ok: true, total: results.length, data: results });
    } catch (err) {
      logger.error('SIRENE: erreur recherche', { error: err.message });
      res.status(err.message.includes('quota') ? 429 : 500).json({ ok: false, error: err.message });
    }
  });

  // GET /api/sirene/siren/:siren
  router.get('/api/sirene/siren/:siren', async (req, res) => {
    try {
      if (!sireneService?.isConfigured) {
        return res.status(501).json({ ok: false, error: 'Service SIRENE non configuré' });
      }
      const result = await sireneService.searchBySiren(req.params.siren);
      if (!result) return res.status(404).json({ ok: false, error: 'SIREN non trouvé' });
      res.json({ ok: true, data: result });
    } catch (err) {
      logger.error('SIRENE: erreur SIREN', { error: err.message });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // GET /api/sirene/siret/:siret
  router.get('/api/sirene/siret/:siret', async (req, res) => {
    try {
      if (!sireneService?.isConfigured) {
        return res.status(501).json({ ok: false, error: 'Service SIRENE non configuré' });
      }
      const result = await sireneService.searchBySiret(req.params.siret);
      if (!result) return res.status(404).json({ ok: false, error: 'SIRET non trouvé' });
      res.json({ ok: true, data: result });
    } catch (err) {
      logger.error('SIRENE: erreur SIRET', { error: err.message });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ── Annuaire Entreprises (data.gouv.fr) — recherche enrichie ──────────────

  router.get('/api/annuaire/search', async (req, res) => {
    try {
      const { q, limit } = req.query;
      if (!q) return res.status(400).json({ ok: false, error: 'Paramètre q requis' });
      const results = await annuaireService.searchByName(q, parseInt(limit) || 5);
      res.json({ ok: true, total: results.length, data: results });
    } catch (err) {
      logger.error('Annuaire: erreur recherche', { error: err.message });
      res.status(err.message.includes('rate') ? 429 : 500).json({ ok: false, error: err.message });
    }
  });

  // ── SIRENE — Enrichissement automatique d'un contact CRM ─────────────────

  /**
   * POST /api/sirene/enrich
   * Body : { partnerId, siren?, siret?, companyName? }
   *
   * 1. Si siren/siret fourni → recherche SIRENE directe
   * 2. Sinon si companyName fourni → recherche par nom
   * 3. Sinon → lit le contact dans Odoo et cherche par son nom
   * 4. Met à jour le contact CRM avec les données SIRENE
   */
  router.post('/api/sirene/enrich', async (req, res) => {
    try {
      if (!sireneService?.isConfigured) {
        return res.status(501).json({ ok: false, error: 'Service SIRENE non configuré (INSEE_SIRENE_API_KEY manquante)' });
      }

      const { partnerId, siren, siret, companyName } = req.body || {};
      if (!partnerId) return res.status(400).json({ ok: false, error: 'partnerId requis' });

      // Lire le contact avant enrichissement (pour vérifier type + champs existants)
      const contactBefore = await crm.getContactFull(partnerId);
      if (contactBefore && !contactBefore.isCompany) {
        return res.status(400).json({ ok: false, error: 'Ce contact est un particulier, l\'enrichissement SIRENE ne s\'applique qu\'aux sociétés' });
      }

      let sireneData = null;
      let usedSource = 'sirene_insee';

      // Priorité : SIRET > SIREN > nom entreprise > nom du contact Odoo
      if (siret && sireneService?.isConfigured) {
        sireneData = await sireneService.searchBySiret(siret);
      } else if (siren && sireneService?.isConfigured) {
        const ul = await sireneService.searchBySiren(siren);
        if (ul?.siretSiege) {
          sireneData = await sireneService.searchBySiret(ul.siretSiege);
        }
        if (!sireneData) sireneData = ul;
      } else {
        const searchName = companyName || await _getPartnerName(crm, partnerId);
        if (!searchName) return res.status(400).json({ ok: false, error: 'Impossible de déterminer le nom à rechercher' });

        // 1. Essayer SIRENE INSEE d'abord
        if (sireneService?.isConfigured) {
          const results = await sireneService.searchByName(searchName, 5);
          sireneData = results.find(e => e.siege && e.actif) || results.find(e => e.actif) || results[0];
        }

        // 2. Fallback Annuaire Entreprises si SIRENE ne trouve rien
        if (!sireneData && annuaireService) {
          logger.info('SIRENE: aucun résultat, fallback Annuaire Entreprises', { searchName });
          const results = await annuaireService.searchByName(searchName, 5);
          sireneData = results.find(e => e.siege && e.actif) || results.find(e => e.actif) || results[0];
          if (sireneData) usedSource = 'annuaire_entreprises';
        }
      }

      if (!sireneData) return res.status(404).json({ ok: false, error: 'Aucun résultat SIRENE ni Annuaire Entreprises' });

      // Enrichir via l'adaptateur CRM (Odoo ou Dolibarr)
      if (!crm.enrichFromSirene) {
        return res.status(501).json({ ok: false, error: 'CRM ne supporte pas l\'enrichissement SIRENE' });
      }
      await crm.enrichFromSirene(partnerId, sireneData);

      // 3. Compléter avec Google Places (téléphone + site web)
      let placesData = null;
      if (googlePlacesService?.isConfigured) {
        try {
          const searchName = companyName || sireneData.denomination || sireneData.nomCommercial || await _getPartnerName(crm, partnerId);
          const city = sireneData.adresse?.commune || '';
          placesData = await googlePlacesService.search(searchName, city);
          if (placesData) {
            const updates = {};
            if (placesData.phoneIntl && !contactBefore?.phone?.trim()) updates.phone = placesData.phoneIntl;
            if (placesData.website && !contactBefore?.website?.trim()) updates.website = placesData.website;
            if (Object.keys(updates).length > 0) {
              await crm.updateContact(partnerId, updates);
              logger.info('Google Places: contact complété', { partnerId, ...updates });

              // Note dans le chatter Odoo
              const noteLines = ['Complété via Google Places'];
              if (updates.phone) noteLines.push(`Téléphone : ${updates.phone}`);
              if (updates.website) noteLines.push(`Site web : ${updates.website}`);
              if (placesData.rating) noteLines.push(`Note Google : ${placesData.rating}/5 (${placesData.userRatingsTotal || 0} avis)`);
              try {
                await crm.addContactNote(partnerId, noteLines.join('\n'));
              } catch (e) { /* non bloquant */ }
            }
          }
        } catch (err) {
          logger.warn('Google Places: erreur (non bloquante)', { error: err.message });
        }
      }

      // Relire le contact pour retourner les données à jour
      const finalContact = await crm.getContactFull(partnerId);

      // Re-résoudre les appels « Inconnu » en arrière-plan
      cdrSyncService.resolveContacts().catch(() => {});

      res.json({ ok: true, data: { contact: finalContact, sirene: sireneData, places: placesData } });
    } catch (err) {
      logger.error('Enrichissement: erreur', { error: err.message });
      res.status(err.message.includes('quota') ? 429 : 500).json({ ok: false, error: err.message });
    }
  });

  /**
   * POST /api/webhook/odoo/partner?token=<ODOO_WEBHOOK_SECRET>
   * Webhook de l'action automatisée Odoo « Enrichissement SIRENE automatique »
   * (création / modification d'une société). Le corps n'est utilisé QUE pour
   * l'identifiant : la fiche est relue dans Odoo, et l'enrichissement n'écrit
   * rien sans identification certaine (voir PartnerEnrichmentService).
   */
  const enrichment = new PartnerEnrichmentService({
    crm, sireneService, annuaireService, googlePlacesService, logger,
  });

  router.post('/api/webhook/odoo/partner',
    webhookLimiter,
    sharedSecretOrLocal('ODOO_WEBHOOK_SECRET'),
    async (req, res) => {
      try {
        const record = req.body || {};
        if (record._model && record._model !== 'res.partner') {
          return res.status(400).json({ ok: false, error: 'modèle non supporté' });
        }
        const partnerId = record._id ?? record.id;
        if (!partnerId) return res.status(400).json({ ok: false, error: 'id partenaire manquant' });

        const result = await enrichment.enrichPartner(partnerId);
        if (!result.ok) return res.status(400).json(result);
        logger.info('Webhook Odoo SIRENE', { partnerId, ...result });

        // Re-résoudre les appels « Inconnu » en arrière-plan
        if (result.enriched) cdrSyncService?.resolveContacts?.().catch(() => {});
        res.json(result);
      } catch (err) {
        logger.error('Webhook enrichissement: erreur', { error: err.message });
        res.status(500).json({ ok: false, error: 'erreur interne' });
      }
    });
};
