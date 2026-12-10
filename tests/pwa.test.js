'use strict';

// Tests PWA : manifest valide + service worker accessible.

const fs = require('fs');
const path = require('path');

const ADMIN_DIR = path.join(__dirname, '..', 'src', 'presentation', 'admin');

describe('PWA — manifest.json', () => {
  let manifest;

  beforeAll(() => {
    const content = fs.readFileSync(path.join(ADMIN_DIR, 'manifest.json'), 'utf8');
    manifest = JSON.parse(content);
  });

  test('manifest est du JSON valide', () => {
    expect(manifest).toBeDefined();
    expect(typeof manifest).toBe('object');
  });

  test('contient les champs obligatoires', () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBeTruthy();
    expect(manifest.display).toBeTruthy();
    expect(manifest.icons).toBeInstanceOf(Array);
    expect(manifest.icons.length).toBeGreaterThan(0);
  });

  test('chaque icône a src, sizes, type', () => {
    for (const icon of manifest.icons) {
      expect(icon.src).toBeTruthy();
      expect(icon.sizes).toBeTruthy();
      expect(icon.type).toBeTruthy();
      // Fichier existe : tests/ → ../../src/presentation/admin/icons/X
      const iconRel = icon.src.replace(/^\//, ''); // admin/icons/icon-192.svg
      const iconPath = path.join(ADMIN_DIR, 'icons', path.basename(iconRel));
      expect(fs.existsSync(iconPath)).toBe(true);
    }
  });

  test('shortcuts pointent vers /admin/', () => {
    expect(manifest.shortcuts).toBeDefined();
    expect(manifest.shortcuts.length).toBeGreaterThan(0);
    for (const shortcut of manifest.shortcuts) {
      expect(shortcut.url).toMatch(/^\/admin/);
    }
  });

  test('start_url dans le scope', () => {
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
  });

  test('theme_color + background_color définis', () => {
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe('PWA — service worker', () => {
  test('sw.js existe et est valide', () => {
    const swPath = path.join(ADMIN_DIR, 'sw.js');
    expect(fs.existsSync(swPath)).toBe(true);
    const content = fs.readFileSync(swPath, 'utf8');
    // Pas un eval (sécurité)
    expect(content).not.toMatch(/\beval\s*\(/);
    // Pas de Function constructor
    expect(content).not.toMatch(/new\s+Function\s*\(/);
    // A un nom de cache versionné
    expect(content).toMatch(/CACHE_NAME\s*=\s*['"]ucm-admin-v\d+['"]/);
    // Gère install + activate + fetch
    expect(content).toMatch(/addEventListener\s*\(\s*['"]install['"]/);
    expect(content).toMatch(/addEventListener\s*\(\s*['"]activate['"]/);
    expect(content).toMatch(/addEventListener\s*\(\s*['"]fetch['"]/);
  });

  test('sw.js ne cache pas les endpoints sensibles', () => {
    const content = fs.readFileSync(path.join(ADMIN_DIR, 'sw.js'), 'utf8');
    // Endpoints qui doivent toujours passer par le réseau (jamais cached)
    expect(content).toMatch(/\/api\/auth\//);
    expect(content).toMatch(/\/metrics/);
  });
});

describe('PWA — icons SVG', () => {
  test('icon-192.svg existe et est valide', () => {
    const p = path.join(ADMIN_DIR, 'icons', 'icon-192.svg');
    expect(fs.existsSync(p)).toBe(true);
    const content = fs.readFileSync(p, 'utf8');
    expect(content).toMatch(/<svg/);
    expect(content).toMatch(/viewBox="0 0 192 192"/);
  });

  test('icon-512.svg existe et est valide', () => {
    const p = path.join(ADMIN_DIR, 'icons', 'icon-512.svg');
    expect(fs.existsSync(p)).toBe(true);
    const content = fs.readFileSync(p, 'utf8');
    expect(content).toMatch(/<svg/);
    expect(content).toMatch(/viewBox="0 0 512 512"/);
  });
});

describe('PWA — index.html', () => {
  let html;

  beforeAll(() => {
    html = fs.readFileSync(path.join(ADMIN_DIR, 'index.html'), 'utf8');
  });

  test('référence le manifest', () => {
    expect(html).toMatch(/<link\s+rel=["']manifest["']\s+href=["']\/admin\/manifest\.json["']/);
  });

  test('a une meta theme-color', () => {
    expect(html).toMatch(/<meta\s+name=["']theme-color["']/);
  });

  test('a une apple-touch-icon (iOS)', () => {
    expect(html).toMatch(/<link\s+rel=["']apple-touch-icon["']/);
  });

  test('enregistre le service worker', () => {
    expect(html).toMatch(/serviceWorker\.register/);
    expect(html).toMatch(/\/admin\/sw\.js/);
  });
});

describe('PWA — mises à jour visibles', () => {
  test('sw.js sert /admin/ en network-first (pas de cache-first)', () => {
    const sw = fs.readFileSync(path.join(__dirname, '..', 'src/presentation/admin/sw.js'), 'utf8');
    expect(sw).not.toMatch(/caches\.match\(request\)\.then\(\(cached\) => cached \|\| fetch/);
    expect(sw).toMatch(/fetch\(request\)\.then[\s\S]*\.catch\(\(\) => caches\.match\(request\)\)/);
  });
});

describe('PWA — fichiers embarqués dans l\'image Docker', () => {
  // Le code est figé dans l'image (plus de bind mount fichier par fichier :
  // un fichier ajouté sous src/ n'était pas monté → 404/500 silencieux).
  const root = path.join(__dirname, '..');
  const compose = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
  const dockerignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8');

  test('aucun bind mount de ./src dans docker-compose.yml', () => {
    expect(compose).not.toMatch(/\.\/src\//);
  });

  test('src/ et les assets PWA ne sont pas exclus du contexte de build', () => {
    const lines = dockerignore.split('\n').map((l) => l.trim());
    for (const f of ['src', 'src/', 'src/presentation', 'manifest.json', 'sw.js', '*.svg']) {
      expect(lines).not.toContain(f);
    }
  });

  test('les assets PWA existent dans src/', () => {
    for (const f of ['manifest.json', 'sw.js', 'icons/icon-192.svg', 'icons/icon-512.svg']) {
      expect(fs.existsSync(path.join(root, 'src/presentation/admin', f))).toBe(true);
    }
  });
});
