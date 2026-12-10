'use strict';

// Éléments partagés par les modules de routes.
const path   = require('path');
const logger = require('../../../logger');

const BUILD_VERSION = Date.now();
const APP_VERSION   = require('../../../../package.json').version;
const ADMIN_DIR     = path.join(__dirname, '../../admin');

// Tampon circulaire des derniers journaux (affichés dans l'admin)
const LOG_BUFFER     = [];
const LOG_BUFFER_MAX = 2000;
logger.on('data', (info) => {
  LOG_BUFFER.push({ ts: new Date().toISOString(), level: info.level, msg: info.message });
  if (LOG_BUFFER.length > LOG_BUFFER_MAX) LOG_BUFFER.shift();
});

/**
 * Aplatit les CDR imbriqués UCM en un tableau de sous-CDR exploitables.
 * Choisit le meilleur sub_cdr (ANSWERED le plus long) et y propage le recordfiles si absent.
 */
function _flattenCdrRecords(records) {
  const flat = [];
  for (const cdr of records) {
    const subs = ['sub_cdr_1', 'sub_cdr_2', 'sub_cdr_3', 'sub_cdr_4']
      .map(k => cdr[k]).filter(Boolean);
    const answered = subs.filter(s => s.disposition === 'ANSWERED');
    const best = answered.sort((a, b) => (b.billsec || 0) - (a.billsec || 0))[0]
      || subs[0] || cdr.main_cdr;
    if (!best?.uniqueid) continue;
    // Propager recordfiles : si le best n'a pas d'enregistrement, chercher dans les autres sub
    if (!best.recordfiles?.replace(/@$/g, '').trim()) {
      const withRec = subs.find(s => s.recordfiles?.replace(/@$/g, '').trim());
      if (withRec) best.recordfiles = withRec.recordfiles;
    }
    flat.push(best);
  }
  return flat;
}

async function _getPartnerName(crm, partnerId) {
  try {
    const contact = await crm.getContactFull(partnerId);
    return contact?.company || contact?.name || null;
  } catch { return null; }
}

module.exports = {
  BUILD_VERSION,
  APP_VERSION,
  ADMIN_DIR,
  LOG_BUFFER,
  LOG_BUFFER_MAX,
  _flattenCdrRecords,
  _getPartnerName,
};
