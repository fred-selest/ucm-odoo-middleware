'use strict';

/**
 * Contrôle d'accès : aucune route sensible ne doit répondre à Internet
 * (requête passée par Nginx Proxy Manager = en-tête X-Real-IP) sans garde.
 */

jest.mock('axios');
jest.mock('../src/infrastructure/database/Database', () => ({
  run: jest.fn().mockResolvedValue({ id: 1, changes: 1 }),
  all: jest.fn().mockResolvedValue([]),
  get: jest.fn().mockResolvedValue(null),
  connect: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../src/infrastructure/transcription/WhisperService', () =>
  jest.fn().mockImplementation(() => ({ init: jest.fn().mockResolvedValue(undefined), enabled: false })));
jest.mock('../src/application/WebhookManager', () =>
  jest.fn().mockImplementation(() => ({
    hasToken: jest.fn((t) => t === 'valid-token'),
    processEvent: jest.fn(() => true),
    on: jest.fn(),
  })));
jest.mock('../src/infrastructure/ucm/UcmWsClient', () =>
  jest.fn().mockImplementation(() => ({ on: jest.fn(), connect: jest.fn(), disconnect: jest.fn() })));

const request = require('supertest');
const { buildContainer } = require('../src/container');
const auth = require('../src/presentation/api/middleware/auth');
const config = require('../src/config');

const INTERNET = { 'X-Real-IP': '203.0.113.9', 'X-Forwarded-For': '203.0.113.9' };

describe('Contrôle d\'accès — requêtes venant d\'Internet (via NPM)', () => {
  let app;
  beforeAll(async () => { app = (await buildContainer()).app; });
  beforeEach(() => auth.SESSIONS.clear());

  test.each([
    ['post', '/api/dougs/login'],
    ['get', '/api/dougs/operations'],
    ['get', '/metrics'],
    ['get', '/api-docs.json'],
  ])('%s %s → 403 (interne uniquement)', async (method, path) => {
    const res = await request(app)[method](path).set(INTERNET).send({});
    expect(res.status).toBe(403);
  });

  test.each([
    ['get', '/api/recordings'],
    ['get', '/api/recordings/download/test.wav'],
    ['post', '/api/odoo/test'],
    ['post', '/api/sirene/enrich'],
    ['get', '/api/sirene/search?q=selest'],
    ['get', '/api/status'],
  ])('%s %s sans session → 401', async (method, path) => {
    const res = await request(app)[method](path).set(INTERNET).send({});
    expect(res.status).toBe(401);
  });

  test('webhook email sans jeton → 401, avec jeton → passe la garde', async () => {
    const path = '/webhooks/email-opportunite';
    const denied = await request(app).post(path).set(INTERNET).send({});
    expect(denied.status).toBe(401);
    const ok = await request(app).post(`${path}?token=valid-token`).set(INTERNET).send({});
    expect(ok.status).toBe(400); // garde franchie, payload vide refusé par la route
  });

  describe('webhook Odoo SIRENE (secret dédié ODOO_WEBHOOK_SECRET)', () => {
    const SECRET = 's'.repeat(48);
    const path = '/api/webhook/odoo/partner';
    afterEach(() => { delete process.env.ODOO_WEBHOOK_SECRET; });

    test('secret non configuré → 503 (route fermée)', async () => {
      const res = await request(app).post(`${path}?token=${SECRET}`).set(INTERNET).send({ _id: 1 });
      expect(res.status).toBe(503);
    });

    test('mauvais secret ou jeton UCM → 401', async () => {
      process.env.ODOO_WEBHOOK_SECRET = SECRET;
      for (const t of ['valid-token', 'x'.repeat(48), '']) {
        const res = await request(app).post(`${path}?token=${t}`).set(INTERNET).send({ _id: 1 });
        expect(res.status).toBe(401);
      }
    });

    test('bon secret (query ou en-tête) → garde franchie', async () => {
      process.env.ODOO_WEBHOOK_SECRET = SECRET;
      const q = await request(app).post(`${path}?token=${SECRET}`).set(INTERNET).send({});
      expect(q.status).toBe(400); // id manquant : c'est la route qui répond
      const h = await request(app).post(path).set(INTERNET).set('X-Webhook-Token', SECRET).send({ _model: 'res.users', _id: 1 });
      expect(h.status).toBe(400);
      expect(h.body.error).toMatch(/modèle/);
    });
  });

  test('annuaire PABX : IP inconnue → 403, IP du PABX → autorisé', async () => {
    const denied = await request(app).get('/api/phonebook/ucm.xml').set(INTERNET);
    expect(denied.status).toBe(403);
    const fromUcm = await request(app).get('/api/phonebook/ucm.xml')
      .set({ 'X-Real-IP': config.ucm.host, 'X-Forwarded-For': config.ucm.host });
    expect(fromUcm.status).not.toBe(403);
  });

  test('enregistrement avec session → 200', async () => {
    const token = auth.createSession(1, 'admin@selest.info');
    const res = await request(app).get('/api/recordings/download/test.wav')
      .set(INTERNET).set('X-Session-Token', token);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/audio\/wav/);
  });

  test('/status public ne divulgue aucun détail d\'infrastructure', async () => {
    const res = await request(app).get('/status').set(INTERNET);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['status', 'timestamp', 'version']);
  });

  test('/health public : état des services sans mémoire ni volumes d\'appels', async () => {
    const res = await request(app).get('/health').set(INTERNET);
    for (const k of ['memory', 'callsToday', 'lastCallAt', 'uptime']) {
      expect(res.body).not.toHaveProperty(k);
    }
  });

  test('/api/status avec session → détail complet', async () => {
    const token = auth.createSession(1, 'admin@selest.info');
    const res = await request(app).get('/api/status').set(INTERNET).set('X-Session-Token', token);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('ucm');
    expect(res.body).toHaveProperty('version');
  });
});

describe('Contrôle d\'accès — appels internes (tunnel SSH, localhost)', () => {
  let app;
  beforeAll(async () => { app = (await buildContainer()).app; });

  test('Dougs accessible en interne (la route répond, pas la garde)', async () => {
    const res = await request(app).post('/api/dougs/login').send({});
    expect(res.status).toBe(400);
  });

  test('téléchargement d\'enregistrement en interne (Whisper) sans session', async () => {
    const res = await request(app).get('/api/recordings/download/test.wav');
    expect(res.status).toBe(200);
  });
});

describe('Routes de notifications (notificationService transmis au routeur)', () => {
  let app;
  beforeAll(async () => { app = (await buildContainer()).app; });

  test('POST /api/webpush/subscribe ne lève plus de ReferenceError', async () => {
    const token = auth.createSession(1, 'admin@selest.info');
    const res = await request(app).post('/api/webpush/subscribe')
      .set('X-Session-Token', token)
      .send({ endpoint: 'https://push.example/abc', keys: { p256dh: 'k', auth: 'a' } });
    expect(res.body.error || '').not.toMatch(/is not defined/);
    expect(res.status).toBe(200);
  });
});
