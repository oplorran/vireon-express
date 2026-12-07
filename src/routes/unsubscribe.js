const { createHmac } = require('crypto');
const { getPool, ensureSchema } = require('../lib/db');
const { normalizeEmail } = require('../lib/email');

function secret() {
  return process.env.EMAIL_LINK_SECRET || process.env.DATABASE_URL || 'vireon';
}

function sign(value) {
  return createHmac('sha256', secret()).update(value).digest('base64url').slice(0, 22);
}

async function suppress(email, token) {
  if (!email || token !== sign(`u:${email}`)) return false;
  await ensureSchema();
  const pool = getPool();
  await pool.query(
    `INSERT INTO email_suppressions (email, reason) VALUES ($1, 'unsubscribe') ON CONFLICT (email) DO NOTHING`,
    [email],
  );
  await pool.query(
    `UPDATE email_jobs SET status = 'cancelled', error = 'suppressed' WHERE email = $1 AND status = 'pending' AND kind <> 'access'`,
    [email],
  );
  return true;
}

const page = (msg) =>
  `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;display:grid;place-items:center;min-height:90vh;color:#1a1a1a"><p style="font-size:17px">${msg}</p></body>`;

async function handleGet(req, res) {
  const email = normalizeEmail(req.query.e);
  const token = req.query.t || '';
  let ok = false;
  try { ok = await suppress(email, token); } catch {}
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(page(ok
    ? "You've been unsubscribed. You won't receive these reminders again."
    : 'This link is invalid or expired.'));
}

async function handlePost(req, res) {
  const email = normalizeEmail(req.query.e);
  const token = req.query.t || '';
  let ok = false;
  try { ok = await suppress(email, token); } catch {}
  res.status(ok ? 200 : 400).json({ ok });
}

module.exports = { handleGet, handlePost };
