const path = require('path');
const express = require('express');

const lead = require('./src/routes/lead');
const webhook = require('./src/routes/webhook-perfectpay');
const unsub = require('./src/routes/unsubscribe');
const hit = require('./src/routes/hit');

const app = express();
const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');

app.set('trust proxy', true);

// JSON body parser with rawBody preserved for webhooks
app.use(express.json({
  limit: '2mb',
  verify: (req, _res, buf) => { req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// ── Health ──
app.get('/health', (_req, res) => res.json({ status: 'ok', uptime: process.uptime() }));

// ── API routes ──
app.options('/api/lead', lead.handleOptions);
app.post('/api/lead', lead.handlePost);
app.get('/api/lead', lead.handleGet);

app.post('/api/webhook/perfectpay', webhook.handlePost);

// Fila do Purchase (CAPI): envia a cada 1 min
const capiQueue = require('./src/lib/capi-queue');
setInterval(() => capiQueue.tick().catch((e) => console.error('[capi-queue] tick:', e.message)), 60 * 1000).unref();
app.get('/api/admin/pixel-reconcile', async (req, res) => {
  const expected = process.env.ADMIN_TOKEN || '';
  if (!expected || req.query.key !== expected) return res.status(404).send('Not found');
  try { res.set('Cache-Control', 'no-store'); res.json({ ok: true, ...(await capiQueue.report(parseInt(req.query.hours, 10) || 24)) }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/webhook/perfectpay', webhook.handleGet);

app.post('/api/hit', express.text({ type: 'text/plain', limit: '2kb' }), hit.handlePost);

app.get('/api/unsubscribe', unsub.handleGet);
app.post('/api/unsubscribe', unsub.handlePost);

// ── Static bridge ──
app.get('/bridge.html', (_req, res) => res.sendFile(path.join(PUBLIC, 'bridge.html')));

// ── Page routes (serve SPA index.html from each subfolder) ──
const pageRoute = (route, file) => {
  app.get(route, (_req, res) => {
    const filePath = path.join(PUBLIC, file);
    res.sendFile(filePath, (err) => {
      if (err) res.status(404).send('Page not found');
    });
  });
};

// Root with ?pg= mirror support
app.get('/', (req, res) => {
  const pg = req.query.pg;
  if (pg && typeof pg === 'string') {
    const safe = pg.replace(/[^a-z0-9_-]/gi, '');
    const filePath = path.join(PUBLIC, safe, 'index.html');
    return res.sendFile(filePath, (err) => {
      if (err) res.sendFile(path.join(PUBLIC, 'index.html'), (err2) => {
        if (err2) res.status(404).send('Page not found');
      });
    });
  }
  res.sendFile(path.join(PUBLIC, 'index.html'), (err) => {
    if (err) res.status(404).send('Page not found');
  });
});

// Funnel pages
pageRoute('/quiz', 'quiz/index.html');
pageRoute('/offer', 'offer/index.html');
pageRoute('/up1', 'up1/index.html');
pageRoute('/up2', 'up2/index.html');
pageRoute('/up3', 'up3/index.html');
pageRoute('/up4', 'up4/index.html');
pageRoute('/up5', 'up5/index.html');
pageRoute('/up6', 'up6/index.html');
pageRoute('/up7', 'up7/index.html');
pageRoute('/thanks', 'thanks/index.html');
pageRoute('/backredirect', 'backredirect/index.html');

// Legal pages
pageRoute('/disclaimer', 'disclaimer.html');
pageRoute('/privacy', 'privacy.html');
pageRoute('/terms', 'terms.html');

// Login
pageRoute('/login', 'login/index.html');

// Member area — /start and all sub-paths
app.get('/start', (_req, res) => {
  res.sendFile(path.join(PUBLIC, 'start', 'index.html'), (err) => {
    if (err) res.status(404).send('Page not found');
  });
});
app.get('/start/*', (req, res) => {
  const sub = req.params[0].replace(/[^a-z0-9_/-]/gi, '');
  const filePath = path.join(PUBLIC, 'start', sub, 'index.html');
  res.sendFile(filePath, (err) => {
    if (err) {
      res.sendFile(path.join(PUBLIC, 'start', 'index.html'), (err2) => {
        if (err2) res.status(404).send('Page not found');
      });
    }
  });
});

// ── Static files (CSS, JS, images, etc.) ──
app.use(express.static(PUBLIC, {
  maxAge: '7d',
  etag: true,
  setHeaders(res, filePath) {
    // Cloudflare honours max-age; a 7d TTL on JS/CSS kept tracking fixes off the live funnel.
    if (/\.(js|css)$/i.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=3600');
  },
}));

app.listen(PORT, () => {
  console.log(`[vireon] server listening on :${PORT}`);
});

module.exports = app;
