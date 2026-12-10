'use strict';

// Contacts CRM.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const logger = require('../../../logger');
const { validate, rules, requireSession } = require('../middleware');

module.exports = function registerContacts(router, ctx) {
  const { callHistory, crm } = ctx;

  // ═══════════════════════════════════════════════════════════════════════════
  // ══ GESTION DES CONTACTS ODOO (Ringover style) ═════════════════════════════
  // ═══════════════════════════════════════════════════════════════════════════

  // GET /api/odoo/contacts/:id - Détails complets d'un contact
  router.get('/api/odoo/contacts/:id', async (req, res) => {
    try {
      const contact = await crm.getContactFull(parseInt(req.params.id));
      if (!contact) {
        return res.status(404).json({ ok: false, error: 'Contact non trouvé' });
      }
      res.json({ ok: true, data: contact });
    } catch (err) {
      logger.error('Erreur récupération contact', { error: err.message, id: req.params.id });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // GET /api/odoo/contacts/:id/history - Historique des appels d'un contact
  router.get('/api/odoo/contacts/:id/history', async (req, res) => {
    try {
      const contactId = parseInt(req.params.id);
      const contact = await crm.getContactById(contactId);
      if (!contact) {
        return res.status(404).json({ ok: false, error: 'Contact non trouvé' });
      }

      // Récupérer les appels depuis l'historique par numéro de téléphone
      const phone = contact.phone || contact.mobile;
      let calls = [];
      if (phone && callHistory) {
        calls = await callHistory.getCalls({ callerIdNum: phone, limit: 100 });
      }

      res.json({
        ok: true,
        data: {
          contact,
          calls,
          stats: {
            totalCalls: calls.length,
            answeredCalls: calls.filter(c => c.status === 'answered').length,
            missedCalls: calls.filter(c => c.status === 'missed').length,
            totalDuration: calls.reduce((sum, c) => sum + (c.duration || 0), 0),
          }
        }
      });
    } catch (err) {
      logger.error('Erreur historique contact', { error: err.message, id: req.params.id });
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // GET /api/odoo/contacts/:id/messages - Messages chatter Odoo
  router.get('/api/odoo/contacts/:id/messages', async (req, res) => {
    try {
      const messages = await crm.getContactMessages(parseInt(req.params.id), 20);
      res.json({ ok: true, data: messages });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // POST /api/odoo/contacts/:id/notes - Ajouter une note dans le chatter
  router.post('/api/odoo/contacts/:id/notes', async (req, res) => {
    try {
      const { note } = req.body || {};
      if (!note?.trim()) return res.status(400).json({ ok: false, error: 'Note requise' });
      await crm.addContactNote(parseInt(req.params.id), note.trim());
      logger.info('Note ajoutée sur contact Odoo', { id: req.params.id, user: req.session?.username });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // POST /api/odoo/contacts - Créer un nouveau contact
  router.post('/api/odoo/contacts',
    rules.createContact,
    validate,
    requireSession,
    async (req, res) => {
      const contact = await crm.createContact(req.body);
      logger.info('Contact créé via API', { id: contact.id, name: contact.name, user: req.session?.username });
      res.json({ ok: true, data: contact });
    }
  );

  // PUT /api/odoo/contacts/:id - Modifier un contact
  router.put('/api/odoo/contacts/:id',
    rules.contactId,
    rules.updateContact,
    validate,
    requireSession,
    async (req, res) => {
      const contact = await crm.updateContact(parseInt(req.params.id), req.body);
      logger.info('Contact modifié via API', { id: req.params.id, user: req.session?.username });
      res.json({ ok: true, data: contact });
    }
  );

  // POST /api/calls/:uniqueId/link-contact - Associer un contact à un appel
  router.post('/api/calls/:uniqueId/link-contact', async (req, res) => {
    try {
      const { contactId } = req.body;
      if (!contactId) {
        return res.status(400).json({ ok: false, error: 'contactId requis' });
      }

      const call = await callHistory.getCallByUniqueId(req.params.uniqueId);
      if (!call) {
        return res.status(404).json({ ok: false, error: 'Appel non trouvé' });
      }

      const contact = await crm.getContactById(parseInt(contactId));
      if (!contact) {
        return res.status(404).json({ ok: false, error: 'Contact non trouvé' });
      }

      await callHistory.updateCallContact(req.params.uniqueId, {
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
        odooUrl: contact.odooUrl,
      });

      logger.info('Contact associé à l\'appel', { uniqueId: req.params.uniqueId, contactId });
      res.json({ ok: true, message: 'Contact associé' });
    } catch (err) {
      logger.error('Erreur association contact', { error: err.message });
      res.status(500).json({ ok: false, error: err.message });
    }
  });
};
