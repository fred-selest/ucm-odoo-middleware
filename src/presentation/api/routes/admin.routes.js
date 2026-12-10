'use strict';

// Interface d'administration : HTML, JS/CSS, assets PWA.
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const path = require('path');
const fs = require('fs');
const { BUILD_VERSION, ADMIN_DIR } = require('./shared');

module.exports = function registerAdmin(router) {
  // ── Fichiers JS/CSS pour admin (avant autres routes) ─────────────────────
  router.get('/admin/js/:file', (req, res) => {
    const file = req.params.file.split('?')[0];
    res.sendFile(path.join(ADMIN_DIR, 'js/', file));
  });
  router.get('/admin/css/:file', (req, res) => {
    res.setHeader('Content-Type', 'text/css');
    const file = req.params.file.split('?')[0];
    res.sendFile(path.join(ADMIN_DIR, 'css/', file));
  });

  // ── PWA assets (manifest, service worker, icons, favicon) ────────────────
  router.get('/admin/manifest.json', (req, res) => {
    res.sendFile(path.join(ADMIN_DIR, 'manifest.json'));
  });
  router.get('/admin/sw.js', (req, res) => {
    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(ADMIN_DIR, 'sw.js'));
  });
  router.get('/admin/icons/:file', (req, res) => {
    const file = req.params.file;
    if (!/^icon-(192|512)\.svg$/.test(file)) return res.status(404).end();
    res.setHeader('Content-Type', 'image/svg+xml');
    res.sendFile(path.join(ADMIN_DIR, 'icons/', file));
  });
  router.get('/favicon.svg', (req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml');
    res.sendFile(path.join(ADMIN_DIR, 'icons/icon-192.svg'));
  });

  // ── Interface admin (sans auth) ─────────────────────────────────────────
  router.get(['/admin', '/admin/'], (req, res) => {
    const htmlPath = path.join(ADMIN_DIR, 'index.html');
    let html = fs.readFileSync(htmlPath, 'utf8');
    html = html.replace(/(src="\/admin\/js\/[^"]+\.js)"/g, `$1?v=${BUILD_VERSION}"`);
    html = html.replace(/(href="\/admin\/css\/[^"]+\.css)"/g, `$1?v=${BUILD_VERSION}"`);
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    res.send(html);
  });
};
