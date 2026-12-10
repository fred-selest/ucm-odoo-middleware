'use strict';

const express = require('express');
const request = require('supertest');
const logger = require('../src/logger');
const HealthAgent = require('../src/infrastructure/monitoring/HealthAgent');
const { requestLogger } = require('../src/presentation/api/middleware/requestLogger');

const traitees = (level) => logger[level].mock.calls.filter(([m]) => m === 'Requête traitée');

describe('requestLogger — bruit des sondes', () => {
  let app;
  beforeEach(() => {
    app = express();
    app.use(requestLogger);
    app.get('/health', (req, res) => res.json({ ok: true }));
    app.get('/api/x', (req, res) => res.json({ ok: true }));
    app.get('/api/cached', (req, res) => res.status(304).end());
    app.get('/api/boom', (req, res) => res.status(500).end());
  });

  test('/health en succès → debug, pas info', async () => {
    await request(app).get('/health');
    expect(traitees('info')).toHaveLength(0);
    expect(traitees('debug')).toHaveLength(1);
  });

  test('304 du polling → debug', async () => {
    await request(app).get('/api/cached');
    expect(traitees('info')).toHaveLength(0);
  });

  test('requête métier 200 → info', async () => {
    await request(app).get('/api/x');
    expect(traitees('info')).toHaveLength(1);
  });

  test('erreur 500 → error', async () => {
    await request(app).get('/api/boom');
    expect(traitees('error')).toHaveLength(1);
  });
});

describe('HealthAgent — logs sur changement uniquement', () => {
  const lastCall = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
  let agent;

  beforeEach(() => {
    agent = new HealthAgent();
    agent.ucmHttpClient = { authenticated: true };
    agent.odooClient = { authenticate: jest.fn().mockResolvedValue(2) };
    agent.wsServer = { getClientCount: () => 0 };
    agent.callHistory = {
      getTodayCount: jest.fn().mockResolvedValue(0),
      getLastCallTime: jest.fn().mockResolvedValue(lastCall),
    };
  });

  const count = (level, prefix) =>
    logger[level].mock.calls.filter(([m]) => String(m).startsWith(prefix)).length;

  test('l\'état n\'est loggé qu\'au premier cycle si rien ne change (uptime/mémoire ignorés)', async () => {
    await agent._checkAll();
    await agent._checkAll();
    await agent._checkAll();
    expect(count('info', 'HealthAgent: État mis à jour')).toBe(1);
  });

  test('un changement de service est loggé', async () => {
    await agent._checkAll();
    agent.odooClient.authenticate.mockRejectedValueOnce(new Error('down'));
    await agent._checkAll();
    expect(count('info', 'HealthAgent: État mis à jour')).toBe(2);
    expect(agent.status.odoo).toBe('error');
  });

  test('« Aucun appel » signalé une seule fois par période, puis à nouveau après un nouvel appel', async () => {
    await agent._checkAll();
    await agent._checkAll();
    expect(count('warn', 'HealthAgent: Aucun appel')).toBe(1);

    // nouvel appel récent → réarmement
    agent.callHistory.getLastCallTime.mockResolvedValue(new Date().toISOString());
    await agent._checkAll();
    const older = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    agent.callHistory.getLastCallTime.mockResolvedValue(older);
    await agent._checkAll();
    await agent._checkAll();
    expect(count('warn', 'HealthAgent: Aucun appel')).toBe(2);
  });
});

describe('HealthAgent — Dolibarr non configuré', () => {
  test('statut « disabled » au lieu de « unknown »', () => {
    jest.useFakeTimers();
    const agent = new HealthAgent();
    agent._checkAll = jest.fn();
    agent.start({ authenticated: true }, null, { authenticate: jest.fn() }, null, null, null);
    expect(agent.status.dolibarr).toBe('disabled');
    agent.stop();
    jest.useRealTimers();
  });
});
