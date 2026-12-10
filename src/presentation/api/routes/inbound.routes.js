'use strict';

// Webhooks entrants (email → opportunité).
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const { webhookTokenOrLocal } = require('../middleware/access');

module.exports = function registerInbound(router, ctx) {
  const { webhookManager } = ctx;

  // Webhook: email → Hermes pour opportunités tickets
  router.post('/webhooks/email-opportunite', webhookTokenOrLocal(webhookManager), async (req, res) => {
    try {
      const { from_email, from_name, subject, body, body_text, date, message_id } = req.body || {};
      
      if (!from_email && !subject) {
        return res.status(400).json({ ok: false, error: 'Payload invalide — besoin de from_email ou subject' });
      }
      
      // Classifier l'email
      const emailText = (body_text || body || '').toLowerCase();
      const subjectLower = (subject || '').toLowerCase();
      const combined = emailText + ' ' + subjectLower;
      
      // Signaux opportunité business
      const oppSignals = ['devis', 'prix', 'tarif', 'coût', 'budg', 'cmd', 'commande', 'pc fixe', 'pc portable', 'ordinateur', 'materiel', 'matériel', 'hardware', 'serveur', 'écran', 'ecran', 'imprimante', 'impression', 'reseau', 'réseau', 'switch', 'routeur', 'licence', 'abonnement', 'cloud', 'config', 'catalogue', 'quantité', 'quantite', 'offre', 'fourn', 'fournisseur'];
      const supportSignals = ['probleme', 'panne', 'bug', 'erreur', 'ne marche', 'ne fonctionne', 'incident', 'defecteu', 'support', 'help', 'urgent', 'cass', 'casse', 'gravel', 'grève', 'pas de son', 'pas d\'image', 'écran noir'];
      
      const oppScore = oppSignals.filter(s => combined.includes(s)).length;
      const suppScore = supportSignals.filter(s => combined.includes(s)).length;
      
      const type = oppScore >= suppScore ? 'opportunity' : 'support';
      const confidence = oppScore + suppScore;
      
      console.log('[email-opportunite] type=' + type + ' from=' + from_email + ' subject=' + subject);
      
      res.json({
        ok: true,
        type: type,
        from_email: from_email,
        from_name: from_name,
        subject: subject,
        body: body_text || body,
        date: date || new Date().toISOString(),
        message_id: message_id,
        classification: {
          type: type,
          opp_score: oppScore,
          support_score: suppScore,
          confidence: confidence
        }
      });
      
    } catch (err) {
      console.error('[email-opportunite] error:', err.message);
      res.status(500).json({ ok: false, error: err.message });
    }
  });
};
