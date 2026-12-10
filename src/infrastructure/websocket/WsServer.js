'use strict';

const { EventEmitter }               = require('events');
const { WebSocketServer, WebSocket } = require('ws');
const { v4: uuidv4 }                 = require('uuid');
const config                         = require('../../config');
const logger                         = require('../../logger');

/**
 * Serveur WebSocket pour notifier les agents CTI en temps réel.
 *
 * Authentification OBLIGATOIRE : le premier message doit être
 *   { type: 'auth', token: '<jeton de session admin>' }
 * Tant que le client n'est pas authentifié, il ne reçoit aucun événement et
 * ses abonnements sont refusés ; sans auth valide sous AUTH_TIMEOUT_MS, la
 * connexion est fermée (code 4401). La session est revérifiée à chaque envoi :
 * déconnexion ou expiration côté admin → socket fermée.
 *
 * Protocole client → serveur (JSON) :
 *   { type: 'auth', token }                      s'authentifier
 *   { type: 'subscribe', extension: '1001' }   s'enregistrer pour une extension
 *   { type: 'ping' }                             keepalive
 *
 * Protocole serveur → client (JSON) :
 *   { type: 'pong' }
 *   { type: 'call:incoming',  data: CallInfo }
 *   { type: 'call:answered',  data: CallInfo }
 *   { type: 'call:hangup',    data: CallInfo }
 *   { type: 'contact',        data: ContactInfo }
 *   { type: 'error',          message: string }
 */
const AUTH_TIMEOUT_MS = 10000;
const CLOSE_UNAUTHORIZED = 4401;

class WsServer extends EventEmitter {
  /**
   * @param {http.Server} httpServer
   * @param {object} [opts]
   * @param {(token: string) => object|null} [opts.authenticate] valide un jeton de session
   */
  constructor(httpServer, { authenticate } = {}) {
    super();
    this._authenticate = authenticate || (() => null);
    this._wss     = new WebSocketServer({
      server: httpServer,
      path: config.server.wsPath,
      maxPayload: 64 * 1024,
    });
    this._clients = new Map();   // clientId → { ws, extensions: Set, token, authed }
    this._setupServer();
  }

  // ── API publique ───────────────────────────────────────────────────────────

  /** Notifie les clients abonnés à une extension donnée. */
  notifyExtension(extension, type, data) {
    let sent = 0;
    for (const [, client] of this._authedClients()) {
      // Si le client a '*' ou aucune extension spécifique, il reçoit tout
      // Sinon, il reçoit seulement les extensions auxquelles il est abonné
      if (client.extensions.size === 0 || 
          client.extensions.has('*') || 
          client.extensions.has(extension)) {
        this._send(client.ws, { type, data });
        sent++;
      }
    }
    logger.debug('WS: notification envoyée', { extension, type, sent });
    return sent;
  }

  /** Envoie un message à un client authentifié précis. */
  sendTo(clientId, type, data) {
    const client = this._clients.get(clientId);
    if (!client?.authed) return false;
    this._send(client.ws, { type, data });
    return true;
  }

  /** Diffuse un message à tous les clients connectés. */
  broadcast(type, data) {
    let sent = 0;
    for (const [, client] of this._authedClients()) {
      this._send(client.ws, { type, data });
      sent++;
    }
    return sent;
  }

  get connectedCount() { return this._countAuthed(); }
  getClientCount() { return this._countAuthed(); }

  get subscriptions() {
    const result = {};
    for (const [id, client] of this._clients) {
      if (!client.authed) continue;
      result[id] = [...client.extensions];
    }
    return result;
  }

  // ── Privé ──────────────────────────────────────────────────────────────────

  _countAuthed() {
    let n = 0;
    for (const [, c] of this._clients) if (c.authed) n++;
    return n;
  }

  /** Clients authentifiés dont la session est toujours valide (sinon fermés). */
  *_authedClients() {
    for (const [id, client] of this._clients) {
      if (!client.authed) continue;
      if (!this._authenticate(client.token)) {
        logger.info('WS: session expirée, fermeture', { clientId: id });
        client.authed = false;
        try { client.ws.close(CLOSE_UNAUTHORIZED, 'session expirée'); } catch { /* déjà fermée */ }
        continue;
      }
      yield [id, client];
    }
  }

  _setupServer() {
    this._wss.on('connection', (ws, req) => {
      const clientId = uuidv4().slice(0, 8);
      const ip       = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
      logger.info('WS: client connecté', { clientId, ip });

      const client = { ws, extensions: new Set(), token: null, authed: false };
      this._clients.set(clientId, client);

      // Sans authentification dans le délai → fermeture
      client.authTimer = setTimeout(() => {
        if (!client.authed) {
          logger.warn('WS: pas d\'authentification, fermeture', { clientId, ip });
          ws.close(CLOSE_UNAUTHORIZED, 'authentification requise');
        }
      }, AUTH_TIMEOUT_MS);
      if (typeof client.authTimer.unref === 'function') client.authTimer.unref();

      ws.on('message', raw => this._handleMessage(clientId, raw));
      ws.on('close',   ()  => this._handleClose(clientId));
      ws.on('error',   err => logger.warn('WS: erreur client', { clientId, error: err.message }));
      ws.on('pong',    ()  => { /* keepalive reçu */ });

      // Heartbeat toutes les 30s
      const hb = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        } else {
          clearInterval(hb);
        }
      }, 30000);

      ws.once('close', () => { clearInterval(hb); clearTimeout(client.authTimer); });

      // Message de bienvenue
      this._send(ws, { type: 'connected', clientId, timestamp: new Date().toISOString() });
    });

    this._wss.on('error', err => logger.error('WS: erreur serveur', { error: err.message }));
    logger.info('WS: serveur démarré', { path: config.server.wsPath });
  }

  _handleMessage(clientId, raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      logger.warn('WS: message non-JSON reçu', { clientId });
      return;
    }

    const client = this._clients.get(clientId);
    if (!client) return;

    if (msg.type === 'auth') {
      const token = String(msg.token || '').trim();
      if (token && this._authenticate(token)) {
        client.token  = token;
        client.authed = true;
        clearTimeout(client.authTimer);
        logger.debug('WS: client authentifié', { clientId });
        this._send(client.ws, { type: 'authenticated' });
        this.emit('authenticated', clientId);
      } else {
        logger.warn('WS: jeton invalide, fermeture', { clientId });
        client.ws.close(CLOSE_UNAUTHORIZED, 'jeton invalide');
      }
      return;
    }

    if (msg.type === 'ping') {
      this._send(client.ws, { type: 'pong', ts: Date.now() });
      return;
    }

    if (!client.authed) {
      this._send(client.ws, { type: 'error', message: 'authentification requise' });
      return;
    }

    switch (msg.type) {
    case 'subscribe': {
      const exten = String(msg.extension || '').trim();
      if (exten === '*') {
        // Abonnement à toutes les extensions - on remplace toutes les extensions par '*'
        client.extensions.clear();
        client.extensions.add('*');
        logger.info('WS: abonnement à TOUTES les extensions', { clientId });
        this._send(client.ws, { type: 'subscribed', extension: '*' });
      } else if (exten) {
        client.extensions.add(exten);
        logger.info('WS: abonnement extension', { clientId, extension: exten });
        this._send(client.ws, { type: 'subscribed', extension: exten });
      }
      break;
    }

    case 'unsubscribe': {
      const exten = String(msg.extension || '').trim();
      client.extensions.delete(exten);
      logger.debug('WS: désabonnement', { clientId, extension: exten });
      break;
    }

    default:
      logger.debug('WS: type de message inconnu', { clientId, type: msg.type });
    }
  }

  _handleClose(clientId) {
    const client = this._clients.get(clientId);
    const extensions = client ? [...client.extensions] : [];
    this._clients.delete(clientId);
    logger.info('WS: client déconnecté', { clientId, extensions });
    if (client?.authed) this.emit('closed', clientId);
  }

  _send(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }
}

WsServer.CLOSE_UNAUTHORIZED = CLOSE_UNAUTHORIZED;
WsServer.AUTH_TIMEOUT_MS = AUTH_TIMEOUT_MS;

module.exports = WsServer;
