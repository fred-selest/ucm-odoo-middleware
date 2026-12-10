'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { SessionStore } = require('../src/presentation/api/middleware/auth');

describe('SessionStore — persistance des sessions', () => {
  let dir, file;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ucm-sessions-'));
    file = path.join(dir, 'sessions.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('une session survit à un « redémarrage » (nouvelle instance)', () => {
    const a = new SessionStore(file);
    a.set('tok-1', { uid: 1, username: 'fred', expiresAt: Date.now() + 60000 });
    a.flush();
    const b = new SessionStore(file);
    expect(b.get('tok-1')).toMatchObject({ uid: 1, username: 'fred' });
  });

  test('les sessions expirées ne sont pas rechargées', () => {
    fs.writeFileSync(file, JSON.stringify({
      old: { uid: 1, username: 'x', expiresAt: Date.now() - 1 },
      ok: { uid: 2, username: 'y', expiresAt: Date.now() + 60000 },
    }));
    const s = new SessionStore(file);
    expect(s.has('old')).toBe(false);
    expect(s.has('ok')).toBe(true);
  });

  test('fichier écrit en 0600 et suppression persistée', () => {
    const a = new SessionStore(file);
    a.set('t', { uid: 1, username: 'u', expiresAt: Date.now() + 60000 });
    a.flush();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    a.delete('t');
    a.flush();
    expect(new SessionStore(file).has('t')).toBe(false);
  });

  test('fichier corrompu → démarrage à vide sans exception', () => {
    fs.writeFileSync(file, '{pas du json');
    expect(() => new SessionStore(file)).not.toThrow();
  });

  test('écriture différée regroupée (une seule écriture pour plusieurs changements)', () => {
    jest.useFakeTimers();
    const spy = jest.spyOn(fs, 'writeFileSync');
    const a = new SessionStore(file);
    a.set('a', { uid: 1, username: 'a', expiresAt: Date.now() + 60000 });
    a.set('b', { uid: 2, username: 'b', expiresAt: Date.now() + 60000 });
    jest.advanceTimersByTime(600);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    jest.useRealTimers();
  });
});
