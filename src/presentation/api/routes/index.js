'use strict';

/**
 * Modules de routes, dans l'ORDRE D'ENREGISTREMENT d'origine.
 * L'ordre compte pour Express : ex. GET /api/calls/history et
 * /api/calls/export.csv doivent précéder GET /api/calls/:uniqueId.
 * Ne pas réordonner sans vérifier les chemins paramétrés.
 */
module.exports = [
  require('./admin.routes'),
  require('./system.routes'),
  require('./auth.routes'),
  require('./live.routes'),
  require('./history.routes'),
  require('./stats.routes'),
  require('./blacklist.routes'),
  require('./config.routes'),
  require('./webhooks.routes'),
  require('./calls.routes'),
  require('./agents.routes'),
  require('./contacts.routes'),
  require('./recordings.routes'),
  require('./enrichment.routes'),
  require('./phonebook.routes'),
  require('./dougs.routes'),
  require('./inbound.routes'),
];
