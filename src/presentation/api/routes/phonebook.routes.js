'use strict';

// Annuaire distant XML pour le PABX.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const config = require('../../../config');
const logger = require('../../../logger');
const { requireSession } = require('../middleware');
const { allowlistOrAuth } = require('../middleware/access');

module.exports = function registerPhonebook(router, ctx) {
  const { webhookManager, crm } = ctx;

  // ── Annuaire UCM — Remote Phonebook XML (public, accès PABX sans auth) ───
  router.get('/api/phonebook/ucm.xml', allowlistOrAuth({
    allowedIps: [config.ucm.host, ...String(process.env.PHONEBOOK_ALLOWED_IPS || '').split(',')],
    webhookManager,
  }), async (req, res) => {
    try {
      if (typeof crm.getAllContactsWithPhone !== 'function') {
        return res.status(501).type('text/plain').send('Non supporté par ce CRM');
      }
      const contacts = await crm.getAllContactsWithPhone(2000);
      const xmlEsc = (s) => String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

      // Normalise un numéro brut → chiffres seuls (avec + initial conservé)
      const normalizePhone = (raw) => {
        if (!raw) return null;
        const s = String(raw).trim();
        const norm = s.startsWith('+')
          ? '+' + s.slice(1).replace(/\D/g, '')
          : s.replace(/\D/g, '');
        return norm.replace(/^\+?/, '').length >= 7 ? norm : null;
      };

      // Retourne les variantes du numéro normalisé (format local + international)
      const phoneVariants = (norm) => {
        const variants = [norm];
        if (norm.startsWith('+33') && norm.length === 12) {
          variants.push('0' + norm.slice(3));
        } else if (/^0[1-9]\d{8}$/.test(norm)) {
          variants.push('+33' + norm.slice(1));
        }
        return [...new Set(variants)];
      };

      const entries = [];
      for (const c of contacts) {
        const company = Array.isArray(c.parent_id) ? c.parent_id[1] : null;
        const displayName = c.is_company || !company ? c.name : `${c.name} (${company})`;

        const rawPhones = [
          String(c.phone || '').trim(),
          String(c.mobile || '').trim(),
        ];
        const allVariants = [];
        for (const raw of rawPhones) {
          const norm = normalizePhone(raw);
          if (norm) {
            for (const v of phoneVariants(norm)) {
              if (!allVariants.includes(v)) allVariants.push(v);
            }
          }
        }

        // Ignorer les contacts sans numéro valide
        if (allVariants.length === 0) continue;

        const phoneXml = allVariants.map(p =>
          `    <Phone><phonenumber>${xmlEsc(p)}</phonenumber><accountindex>0</accountindex></Phone>`
        ).join('\n');
        entries.push(`  <Contact>\n    <FirstName>${xmlEsc(displayName)}</FirstName>\n    <LastName></LastName>\n${phoneXml}\n  </Contact>`);
      }

      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<AddressBook>\n${entries.join('\n')}\n</AddressBook>`;
      logger.info('Phonebook UCM: génération XML', { contacts: entries.length });
      res.type('application/xml').send(xml);
    } catch (err) {
      logger.error('Phonebook UCM: erreur', { error: err.message });
      res.status(500).type('text/plain').send('Erreur : ' + err.message);
    }
  });

  // Infos annuaire (JSON, pour l'interface admin)
  router.get('/api/phonebook/info', requireSession, async (req, res) => {
    try {
      if (typeof crm.getAllContactsWithPhone !== 'function') {
        return res.json({ ok: false, error: 'Non supporté par ce CRM' });
      }
      const contacts = await crm.getAllContactsWithPhone(2000);
      res.json({ ok: true, count: contacts.length });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
};
