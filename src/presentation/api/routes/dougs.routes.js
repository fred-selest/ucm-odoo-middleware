'use strict';

// Proxy Dougs (interne uniquement, tunnel SSH).
// Extrait de router.js : enregistré dans l'ordre d'origine (voir routes/index.js).

const axios = require('axios');
const logger = require('../../../logger');

module.exports = function registerDougs(router) {
  // ── Gestion d'erreurs (à placer en dernier) ───────────────────────────────

  // ═══════════════════════════════════════════════════════════
  // Dougs Proxy — route vers app.dougs.fr (Cloudflare bypass)
  // ═══════════════════════════════════════════════════════════

  // POST /dougs/login → { accessToken, refreshToken }
  router.post('/api/dougs/login', async (req, res) => {
    try {
      let { email, password } = req.body;
      // Mode proxy: n8n passe juste l'email, le password vient du .env
      if (email && !password) {
        password = process.env.DOUGS_PASSWORD;
        if (!password) {
          return res.status(500).json({ error: 'DOUGS_PASSWORD non configure sur le proxy' });
        }
      }
      if (!email || !password) {
        return res.status(400).json({ error: 'email et password requis' });
      }
      const response = await axios.post(
        'https://app.dougs.fr/auth/api/login',
        { email, password },
        { headers: { 'Content-Type': 'application/json' }, timeout: 15000 }
      );
      const { accessToken, refreshToken } = response.data;
      if (!accessToken) {
        return res.status(401).json({ error: 'Login Dougs echoue', detail: response.data });
      }
      res.json({ accessToken, refreshToken });
    } catch (err) {
      const status = err.response?.status || 500;
      const message = err.response?.data?.message || err.message;
      logger.error('Dougs login proxy error', { status, message });
      res.status(status).json({ error: message });
    }
  });

  // GET /dougs/operations?token=&limit=&page= → liste des operations
  router.get('/api/dougs/operations', async (req, res) => {
    try {
      const { token, limit = 100, offset = 0, page = 1 } = req.query;
      if (!token) return res.status(401).json({ error: 'token requis' });
      // Dougs API : offset (>=0) marche correctement, page= ne marche pas (retourne toujours page 1)
      const params = { limit };
      if (offset !== undefined && offset !== null) {
        params.offset = offset;
      } else {
        params.page = page;
      }
      const response = await axios.get(
        'https://app.dougs.fr/companies/124694/operations',
        { params, headers: { Authorization: 'Bearer ' + token }, timeout: 15000 }
      );
      res.json(response.data);
    } catch (err) {
      res.status(err.response?.status || 500).json({ error: err.message });
    }
  });

  // POST /dougs/upload → { sourceDocumentId }
  // Body: { token, pdfBase64, fileName }
  router.post('/api/dougs/upload', async (req, res) => {
    try {
      const { token, pdfBase64, fileName = 'facture.pdf' } = req.body;
      if (!token) return res.status(401).json({ error: 'token requis' });
      if (!pdfBase64) return res.status(400).json({ error: 'pdfBase64 manquant' });

      const base64Data = pdfBase64.replace(/^data:[^;]+;base64,/, '');
      const pdfBuffer = Buffer.from(base64Data, 'base64');

      const FormData = require('form-data');
      const Form = new FormData();
      Form.append('file', pdfBuffer, { filename: fileName, contentType: 'application/pdf' });

      const response = await axios.post(
        'https://app.dougs.fr/companies/124694/vendor-invoices',
        Form,
        { headers: { Authorization: 'Bearer ' + token, ...Form.getHeaders() }, timeout: 30000 }
      );
      logger.info('Dougs upload OK', { sourceDocumentId: response.data.sourceDocumentId });
      res.json({
        sourceDocumentId: response.data.sourceDocumentId,
        vendorInvoiceId: response.data.id,
        fileId: response.data.fileId
      });
    } catch (err) {
      const status = err.response?.status || 500;
      const message = err.response?.data?.message || err.message;
      logger.error('Dougs upload proxy error', { status, message });
      res.status(status).json({ error: message });
    }
  });

  // POST /dougs/attach → attacher sourceDocument a une operation
  // Body: { token, operationId, sourceDocumentId }
  router.post('/api/dougs/attach', async (req, res) => {
    try {
      const { token, operationId, sourceDocumentId } = req.body;
      if (!token || !operationId || !sourceDocumentId) {
        return res.status(400).json({ error: 'token, operationId et sourceDocumentId requis' });
      }
      const url = 'https://app.dougs.fr/companies/124694/operations/' + operationId + '/source-document-attachments';
      const response = await axios.post(
        url,
        { sourceDocumentId },
        { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, timeout: 15000 }
      );
      res.json({ ok: true, data: response.data });
    } catch (err) {
      const status = err.response?.status || 500;
      const message = err.response?.data?.message || err.message;
      logger.error('Dougs attach proxy error', { status, message });
      res.status(status).json({ error: message });
    }
  });

  // POST /dougs/upload-sale → upload PDF facture VENTE (sales-invoices)
  router.post('/api/dougs/upload-sale', async (req, res) => {
    try {
      const { token, pdfBase64, fileName = 'facture-vente.pdf' } = req.body;
      if (!token) return res.status(401).json({ error: 'token requis' });
      if (!pdfBase64) return res.status(400).json({ error: 'pdfBase64 manquant' });
      const base64Data = pdfBase64.replace(/^data:[^;]+;base64,/, '');
      const pdfBuffer = Buffer.from(base64Data, 'base64');
      const FormData = require('form-data');
      const Form = new FormData();
      Form.append('file', pdfBuffer, { filename: fileName, contentType: 'application/pdf' });
      const response = await axios.post(
        'https://app.dougs.fr/companies/124694/sales-invoices',
        Form,
        { headers: { Authorization: 'Bearer ' + token, ...Form.getHeaders() }, timeout: 30000 }
      );
      logger.info('Dougs upload-sale OK', { sourceDocumentId: response.data.sourceDocumentId });
      res.json({ sourceDocumentId: response.data.sourceDocumentId, salesInvoiceId: response.data.id, fileId: response.data.fileId });
    } catch (err) {
      const status = err.response?.status || 500;
      const message = err.response?.data?.message || err.message;
      logger.error('Dougs upload-sale proxy error', { status, message });
      res.status(status).json({ error: message });
    }
  });

  // DELETE /dougs/detach/:opId/:attachId → détache une PJ d'une opération
  router.delete('/api/dougs/detach/:opId/:attachId', async (req, res) => {
    try {
      const { token } = req.query;
      if (!token) return res.status(401).json({ error: 'token requis' });
      const { opId, attachId } = req.params;
      const url = `https://app.dougs.fr/companies/124694/operations/${opId}/source-document-attachments/${attachId}`;
      const response = await axios.delete(url, { headers: { Authorization: 'Bearer ' + token }, timeout: 15000 });
      logger.info('Dougs detach OK', { opId, attachId });
      res.json({ ok: true, data: response.data });
    } catch (err) {
      const status = err.response?.status || 500;
      const message = err.response?.data?.message || err.message;
      logger.error('Dougs detach proxy error', { status, message });
      res.status(status).json({ error: message });
    }
  });

  // DELETE /dougs/delete-vendor-invoice/:id → supprime vendor-invoice erroné
  router.delete('/api/dougs/delete-vendor-invoice/:id', async (req, res) => {
    try {
      const { token } = req.query;
      if (!token) return res.status(401).json({ error: 'token requis' });
      const { id } = req.params;
      const url = `https://app.dougs.fr/companies/124694/vendor-invoices/${id}`;
      const response = await axios.delete(url, { headers: { Authorization: 'Bearer ' + token }, timeout: 15000 });
      logger.info('Dougs delete-vendor-invoice OK', { id });
      res.json({ ok: true, data: response.data });
    } catch (err) {
      const status = err.response?.status || 500;
      const message = err.response?.data?.message || err.message;
      logger.error('Dougs delete-vendor-invoice proxy error', { status, message });
      res.status(status).json({ error: message });
    }
  });

  // GET /dougs/match?token=&amount=&date= → operations matchees
  router.get('/api/dougs/match', async (req, res) => {
    try {
      const { token, amount, date } = req.query;
      if (!token) return res.status(401).json({ error: 'token requis' });

      const ops = [];
      let page = 1, hasMore = true;
      while (hasMore && ops.length < 100) {
        const r = await axios.get(
          'https://app.dougs.fr/companies/124694/operations',
          { params: { limit: 100, page }, headers: { Authorization: 'Bearer ' + token }, timeout: 15000 }
        );
        const items = r.data;
        if (!Array.isArray(items) || items.length === 0) break;
        ops.push(...items);
        if (items.length < 100) hasMore = false;
        page++;
      }

      const targetAmount = parseFloat(amount);
      const targetDate = date ? new Date(date) : null;
      const tolerance = 3 * 24 * 60 * 60 * 1000;

      const matches = ops.filter(function(op) {
        if (Math.abs(op.amount - targetAmount) > 0.01) return false;
        if (targetDate && op.date) {
          const opDate = new Date(op.date);
          if (Math.abs(opDate.getTime() - targetDate.getTime()) > tolerance) return false;
        }
        return true;
      });

      res.json({ matches: matches, searched: ops.length });
    } catch (err) {
      res.status(err.response?.status || 500).json({ error: err.message });
    }
  });
};
