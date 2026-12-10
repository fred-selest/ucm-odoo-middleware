'use strict';

const http = require('http');
const WebSocket = require('ws');
const WsServer = require('../src/infrastructure/websocket/WsServer');

const VALID = new Set(['good-token']);

function waitFor(ws, predicate, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (predicate(msg)) { clearTimeout(t); resolve(msg); }
    });
  });
}

describe('WsServer — authentification obligatoire', () => {
  let server, wss, url;

  beforeEach((done) => {
    server = http.createServer();
    wss = new WsServer(server, { authenticate: (t) => (VALID.has(t) ? { uid: 1 } : null) });
    server.listen(0, () => {
      url = `ws://127.0.0.1:${server.address().port}/ws`;
      done();
    });
  });

  afterEach((done) => {
    VALID.clear(); VALID.add('good-token');
    for (const c of wss._wss.clients) c.terminate();
    wss._wss.close();
    server.close(done);
  });

  const open = () => new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.on('open', () => resolve(ws));
  });

  test('client non authentifié : abonnement refusé, aucun appel reçu, non compté', async () => {
    const ws = await open();
    ws.send(JSON.stringify({ type: 'subscribe', extension: '*' }));
    const err = await waitFor(ws, (m) => m.type === 'error');
    expect(err.message).toMatch(/authentification/);
    expect(wss.connectedCount).toBe(0);
    expect(wss.notifyExtension('100', 'call:incoming', { callerIdNum: '0600000000' })).toBe(0);
    ws.close();
  });

  test('jeton invalide → fermeture 4401', async () => {
    const ws = await open();
    const closed = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
    ws.send(JSON.stringify({ type: 'auth', token: 'bad' }));
    expect(await closed).toBe(4401);
  });

  test('jeton valide → authentifié, reçoit les appels', async () => {
    const ws = await open();
    ws.send(JSON.stringify({ type: 'auth', token: 'good-token' }));
    await waitFor(ws, (m) => m.type === 'authenticated');
    ws.send(JSON.stringify({ type: 'subscribe', extension: '*' }));
    await waitFor(ws, (m) => m.type === 'subscribed');
    const got = waitFor(ws, (m) => m.type === 'call:incoming');
    expect(wss.notifyExtension('100', 'call:incoming', { x: 1 })).toBe(1);
    expect((await got).data).toEqual({ x: 1 });
    ws.close();
  });

  test('session révoquée → socket fermée au prochain envoi', async () => {
    const ws = await open();
    ws.send(JSON.stringify({ type: 'auth', token: 'good-token' }));
    await waitFor(ws, (m) => m.type === 'authenticated');
    const closed = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
    VALID.delete('good-token');
    expect(wss.broadcast('status', {})).toBe(0);
    expect(await closed).toBe(4401);
  });

  test('événements authenticated/closed + sendTo ciblé (push temps réel)', async () => {
    const events = [];
    wss.on('authenticated', (id) => events.push(['auth', id]));
    wss.on('closed', (id) => events.push(['closed', id]));
    wss.on('authenticated', (id) => wss.sendTo(id, 'status', { version: 'x' }));
    const ws = await open();
    const status = waitFor(ws, (m) => m.type === 'status');
    ws.send(JSON.stringify({ type: 'auth', token: 'good-token' }));
    expect((await status).data).toEqual({ version: 'x' });
    const closed = new Promise((resolve) => wss.once('closed', resolve));
    ws.close();
    await closed;
    expect(events.map((e) => e[0])).toEqual(['auth', 'closed']);
  });

  test('client non authentifié : pas d\'événement closed (pas de push inutile)', async () => {
    const onClosed = jest.fn();
    wss.on('closed', onClosed);
    const ws = await open();
    await new Promise((r) => setTimeout(r, 50));
    ws.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(onClosed).not.toHaveBeenCalled();
  });
});
