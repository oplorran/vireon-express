const { getPool, ensureSchema } = require('../lib/db');
const { normalizeEmail } = require('../lib/email');
const { capiConfigured, userDataFromLead } = require('../lib/capi');
const capiQueue = require('../lib/capi-queue');

const STATUS = {
  '1': 'pending', '2': 'approved', '3': 'pending', '4': 'pending',
  '5': 'declined', '6': 'cancelled', '7': 'refunded', '8': 'approved',
  '9': 'chargeback', '10': 'approved', '11': 'declined', '12': 'abandoned',
  '13': 'expired', '16': 'pending',
};

const s = (v, max) => (v == null || v === '' ? null : String(v).slice(0, max || 255));

function unflatten(form) {
  const out = {};
  for (const [key, value] of form.entries()) {
    const parts = key.replace(/\]/g, '').split('[');
    let cur = out;
    parts.forEach((part, i) => {
      if (i === parts.length - 1) cur[part] = value;
      else cur = (cur[part] = cur[part] || {});
    });
  }
  return out;
}

function parseBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const raw = typeof req.rawBody === 'string' ? req.rawBody
    : Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf-8')
    : '';
  try {
    return JSON.parse(raw);
  } catch {
    return unflatten(new URLSearchParams(raw));
  }
}

async function funnelEmailFor(pool, visitorId) {
  if (!visitorId) return null;
  const r = await pool.query(
    `SELECT LOWER(email) AS email FROM leads WHERE visitor_id = $1 AND email IS NOT NULL`,
    [visitorId],
  );
  return (r.rows[0] || {}).email || null;
}

async function handlePost(req, res) {
  const body = parseBody(req);

  let pool;
  try {
    await ensureSchema();
    pool = getPool();
    await pool.query(`INSERT INTO webhook_logs (source, body) VALUES ('perfectpay', $1)`, [JSON.stringify(body)]);
  } catch (e) {
    console.error('[pp-webhook] log', e instanceof Error ? e.message : e);
    return res.status(503).json({ error: 'db unavailable' });
  }

  const expected = process.env.PERFECTPAY_WEBHOOK_TOKEN;
  if (expected && body.token !== expected) {
    console.warn('[pp-webhook] rejected: bad token');
    return res.status(403).json({ error: 'invalid token' });
  }

  const product = body.product || {};
  const plan = body.plan || {};
  const customer = body.customer || {};
  const metadata = body.metadata || {};

  const allowed = (process.env.VIREON_PRODUCT_CODES || '')
    .split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (allowed.length && !allowed.includes(String(product.code || '').toUpperCase())) {
    return res.json({ ok: true, ignored: 'product' });
  }

  const code = s(body.code, 120);
  if (!code) return res.status(400).json({ error: 'missing code' });

  const statusEnum = String(body.sale_status_enum || '0');
  let status = STATUS[statusEnum] || 'unknown';
  const detail = String(body.sale_status_detail || '').toLowerCase();
  if (detail.includes('chargeback') || detail.includes('charged_back')) status = 'chargeback';
  else if (detail.includes('refund')) status = 'refunded';

  const buyerEmail = normalizeEmail((customer).email);
  const name = s(customer.full_name, 255);
  const phone = customer.phone_number
    ? `+${customer.phone_area_code || ''}${customer.phone_number}`.slice(0, 50) : null;

  const sck = s(metadata.sck || body.sck, 120);
  const visitorId = sck && !/^PPA/i.test(sck) ? sck : null;

  try {
    await pool.query(
      `INSERT INTO transactions (code, status, status_enum, email, name, phone, product_code, product_name,
         plan_code, plan_name, amount, payment_type, visitor_id, utm_source, utm_campaign, raw_data, approved_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, CASE WHEN $2::varchar = 'approved' THEN NOW() END)
       ON CONFLICT (code) DO UPDATE SET
         status = EXCLUDED.status, status_enum = EXCLUDED.status_enum,
         email = COALESCE(EXCLUDED.email, transactions.email),
         name = COALESCE(EXCLUDED.name, transactions.name),
         visitor_id = COALESCE(transactions.visitor_id, EXCLUDED.visitor_id),
         raw_data = EXCLUDED.raw_data,
         approved_at = COALESCE(transactions.approved_at, EXCLUDED.approved_at),
         updated_at = NOW()`,
      [
        code, status, statusEnum, buyerEmail, name, phone,
        s(product.code, 60), s(product.name),
        s(plan.code, 60), s(plan.name),
        Number(body.sale_amount) || 0,
        s(body.payment_type_enum_key || body.payment_type_enum, 40),
        visitorId, s(metadata.utm_source), s(metadata.utm_campaign, 500),
        JSON.stringify(body),
      ],
    );

    if (status === 'approved') {
      const funnelEmail = await funnelEmailFor(pool, visitorId);
      const recipients = [...new Set([buyerEmail, funnelEmail].filter(Boolean))];

      await pool.query(
        `UPDATE leads SET purchased_at = COALESCE(purchased_at, NOW()), funnel_step = 'purchased', updated_at = NOW()
          WHERE ($1::varchar IS NOT NULL AND visitor_id = $1) OR LOWER(email) = ANY($2::text[])`,
        [visitorId, recipients],
      );

      // CAPI: entra na fila (src/lib/capi-queue.js) — 1 Purchase por comprador com os upsells somados.
      if (capiConfigured() && buyerEmail) {
        // Upsells run on vireonmax.com while the lead was captured on the cloaker domain,
        // so their sck is a different visitor_id; fall back to the buyer's lead by email.
        const leadRow = await pool.query(
          `SELECT fbc, fbp, ip_address, user_agent FROM leads
            WHERE ($1::varchar IS NOT NULL AND visitor_id = $1) OR LOWER(email) = $2
            ORDER BY (visitor_id = $1) DESC NULLS LAST, (fbc IS NOT NULL) DESC, updated_at DESC
            LIMIT 1`,
          [visitorId, buyerEmail],
        ).catch(() => ({ rows: [] }));
        const lr = leadRow.rows ? leadRow.rows[0] || {} : {};
        const userData = userDataFromLead({
          email: buyerEmail, name, phone, visitor_id: visitorId,
          fbc: lr.fbc, fbp: lr.fbp,
          ip_address: lr.ip_address || customer.ip || null,
          user_agent: lr.user_agent || customer.user_agent || null,
        }, {
          city: s(customer.city, 60),
          state: s(customer.state, 30),
          country: s(customer.country, 30),
        });
        const amount = Number(body.sale_amount) || 0;
        const productLabel = s(product.name) || 'Vireon Protocol';
        await capiQueue.enqueue({ tx: code, email: buyerEmail, value: amount, contentName: productLabel, userData })
          .catch((e) => console.error('[capi-queue] enqueue:', e.message));
      }
    }

    console.log(`[pp-webhook] ${code} ${status}`);
    return res.json({ ok: true, status });
  } catch (e) {
    console.error('[pp-webhook]', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'internal' });
  }
}

async function handleGet(_req, res) {
  res.json({ status: 'ok', service: 'vireon-perfectpay-webhook' });
}

module.exports = { handlePost, handleGet };
