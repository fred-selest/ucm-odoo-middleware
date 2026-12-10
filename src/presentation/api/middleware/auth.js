'use strict';

const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');
const { AppError } = require('./errorHandler');

// ── Sessions (mémoire + persistance disque) ─────────────────────────────────
// token → { uid, username, expiresAt }
//
// Les sessions survivent aux redémarrages : elles sont écrites (écriture
// atomique, mode 0600) dans data/sessions.json, à côté de la base SQLite.
// Désactivé sous Jest sauf si SESSIONS_FILE est défini explicitement.
const SESSIONS_FILE = process.env.SESSIONS_FILE
  || (process.env.JEST_WORKER_ID ? null
    : path.join(path.dirname(process.env.DB_PATH || path.join(__dirname, '../../../../data/middleware.db')), 'sessions.json'));
const PERSIST_DELAY_MS = 500;

class SessionStore extends Map {
  constructor(file) {
    super();
    this._file = file;
    this._timer = null;
    this._loading = true;
    this._load();
    this._loading = false;
  }

  set(key, value) { const r = super.set(key, value); this._schedule(); return r; }
  delete(key) { const r = super.delete(key); if (r) this._schedule(); return r; }
  clear() { const had = this.size > 0; super.clear(); if (had) this._schedule(); }

  _load() {
    if (!this._file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this._file, 'utf8'));
      const now = Date.now();
      for (const [token, s] of Object.entries(raw || {})) {
        if (s && typeof s.expiresAt === 'number' && s.expiresAt > now) super.set(token, s);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Fichier corrompu : on repart à vide (les utilisateurs se reconnectent)
        require('../../../logger').warn('Sessions: fichier illisible, ignoré', { error: err.message });
      }
    }
  }

  _schedule() {
    if (!this._file || this._loading || this._timer) return;
    this._timer = setTimeout(() => { this._timer = null; this.flush(); }, PERSIST_DELAY_MS);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  /** Écrit immédiatement (appelé aussi à l'arrêt du process). */
  flush() {
    if (!this._file) return;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    try {
      fs.mkdirSync(path.dirname(this._file), { recursive: true });
      const tmp = `${this._file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this)), { mode: 0o600 });
      fs.renameSync(tmp, this._file);
    } catch (err) {
      require('../../../logger').warn('Sessions: écriture impossible', { error: err.message });
    }
  }
}

const SESSIONS = new SessionStore(SESSIONS_FILE);
const SESSION_TTL = 8 * 60 * 60 * 1000; // 8 heures
const SESSIONS_MAX = 10000; // Plafond anti-OOM (DoS via création massive)

/**
 * Crée une nouvelle session pour un utilisateur
 * @param {number} uid - ID utilisateur
 * @param {string} username - Nom d'utilisateur
 * @returns {string} Token de session
 */
function createSession(uid, username) {
  // Si le plafond est atteint, on expurge d'abord les expirées.
  // Si encore saturé, on refuse la nouvelle session pour éviter un OOM.
  if (SESSIONS.size >= SESSIONS_MAX) {
    cleanupExpiredSessions();
    if (SESSIONS.size >= SESSIONS_MAX) {
      throw new AppError('Trop de sessions actives, réessayez plus tard', 503, 'SESSIONS_FULL');
    }
  }
  const token = uuidv4();
  SESSIONS.set(token, { uid, username, expiresAt: Date.now() + SESSION_TTL });
  return token;
}

/**
 * Vérifie si un token de session est valide
 * @param {string} token - Token à vérifier
 * @returns {object|null} Session ou null
 */
function checkSession(token) {
  if (!token) return null;
  const s = SESSIONS.get(token);
  if (!s) return null;
  if (s.expiresAt < Date.now()) {
    SESSIONS.delete(token);
    return null;
  }
  return s;
}

/**
 * Middleware pour exiger une session valide
 * Si la session est invalide, retourne une erreur 401
 */
function requireSession(req, res, next) {
  const token = (req.headers['x-session-token'] || '').trim();
  const session = checkSession(token);
  
  if (!session) {
    throw new AppError('Non authentifié', 401, 'UNAUTHORIZED');
  }
  
  req.session = session;
  next();
}

/**
 * Middleware optionnel - ajoute la session si présente mais ne bloque pas
 */
function optionalSession(req, res, next) {
  const token = (req.headers['x-session-token'] || '').trim();
  const session = checkSession(token);
  
  if (session) {
    req.session = session;
  }
  
  next();
}

/**
 * Nettoie les sessions expirées (à appeler périodiquement)
 */
function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [token, session] of SESSIONS.entries()) {
    if (session.expiresAt < now) {
      SESSIONS.delete(token);
    }
  }
}

// Nettoyage toutes les heures — unref pour ne pas bloquer l'arrêt du process
const cleanupTimer = setInterval(cleanupExpiredSessions, 60 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

module.exports = {
  createSession,
  checkSession,
  requireSession,
  optionalSession,
  cleanupExpiredSessions,
  flushSessions: () => SESSIONS.flush(),
  SessionStore,
  SESSIONS, // Exporté pour les tests uniquement
};
