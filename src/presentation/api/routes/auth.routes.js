'use strict';

// Authentification admin (login Odoo, logout, session).
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const config = require('../../../config');
const logger = require('../../../logger');
const { validate, rules, authLimiter, requireSession, createSession } = require('../middleware');

module.exports = function registerAuth(router) {
  // ── Auth : login Odoo ───────────────────────────────────────────────────
  router.post('/api/auth/login',
    authLimiter,
    rules.login,
    validate,
    async (req, res) => {
      const { username, password } = req.body;
      try {
        const axios = require('axios');
        const r = await axios.post(`${config.odoo.url}/web/session/authenticate`, {
          jsonrpc: '2.0', method: 'call', id: 1,
          params: { db: config.odoo.db, login: username, password },
        }, { timeout: 8000 });
        const uid = r.data?.result?.uid;
        if (!uid) return res.status(401).json({ error: 'Identifiants incorrects' });
        const token = createSession(uid, username);
        logger.info('Admin: connexion', { username, uid });
        res.json({ ok: true, token, username, uid });
      } catch (err) {
        logger.error('Admin: échec login', { error: err.message });
        res.status(500).json({ error: err.message });
      }
    }
  );

  // ── Auth : logout ───────────────────────────────────────────────────────
  router.post('/api/auth/logout', requireSession, (req, res) => {
    const token = req.headers['x-session-token'] || '';
    const { SESSIONS } = require('../middleware/auth');
    SESSIONS.delete(token); // Nettoyage immédiat
    res.json({ ok: true });
  });

  // ── Auth : vérifier session ─────────────────────────────────────────────
  router.get('/api/auth/me', requireSession, (req, res) => {
    res.json({ ok: true, username: req.session.username, uid: req.session.uid });
  });
};
