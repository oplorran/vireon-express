/**
 * Fila do Purchase (CAPI). Um comprador = 1 Purchase com o valor de front + upsells.
 *
 *  Front  = primeira compra aprovada do e-mail nas últimas 6h; o resto é upsell.
 *  tick() a cada 1 min (advisory lock):
 *    front com ≥ CAPI_FRONT_DELAY_MIN (20) → Purchase com os upsells pendentes somados.
 *    upsell sem front pendente → UpsellPurchase.
 *  event_id fixo por transação (purchase_pp_<code> / upsell_pp_<code>); event_time = hora da compra.
 */
const { getPool, ensureSchema } = require('./db');
const { sendEvent } = require('./capi');

const DELAY_MIN = Math.max(0, Number(process.env.CAPI_FRONT_DELAY_MIN || 20));
const SITE = process.env.SITE_URL || 'https://vireonmax.com';

async function ensure(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS capi_purchase_queue (
      tx VARCHAR(120) PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      step VARCHAR(10) NOT NULL,
      value NUMERIC NOT NULL DEFAULT 0,
      content_name TEXT,
      user_data JSONB NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'pending',
      event_name VARCHAR(30),
      sent_value NUMERIC,
      merged_into VARCHAR(120),
      error TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      sent_at TIMESTAMPTZ
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_cpq_pending ON capi_purchase_queue (status, created_at)`);
}

async function enqueue({ tx, email, value, contentName, userData }) {
  const pool = getPool(); if (!pool || !email) return;
  await ensureSchema(); await ensure(pool);
  const prev = await pool.query(
    `SELECT 1 FROM transactions WHERE lower(email) = lower($1) AND code <> $2 AND status = 'approved'
        AND approved_at BETWEEN NOW() - interval '6 hours' AND NOW() LIMIT 1`, [email, tx]);
  const step = prev.rowCount ? 'upsell' : 'front';
  await pool.query(
    `INSERT INTO capi_purchase_queue (tx, email, step, value, content_name, user_data) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tx) DO NOTHING`,
    [tx, email.toLowerCase(), step, Number(value) || 0, contentName, JSON.stringify(userData)]);
}

async function send(row, eventName, value) {
  const eid = `${eventName === 'Purchase' ? 'purchase' : 'upsell'}_pp_${row.tx}`.slice(0, 40);
  const r = await sendEvent({
    eventName, eventId: eid,
    eventTime: Math.floor(new Date(row.created_at).getTime() / 1000),
    sourceUrl: `${SITE}/thanks`,
    userData: row.user_data,
    customData: { currency: 'USD', value, content_name: row.content_name, order_id: row.tx },
  });
  try {
    await getPool().query(`INSERT INTO capi_log (event_id, event_name, email, ok, error) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (event_id, event_name) DO NOTHING`,
      [eid, eventName, row.email, !!r.ok, r.error || null]);
  } catch (e) {}
  return r;
}

async function tick() {
  const pool = getPool(); if (!pool) return;
  const client = await pool.connect();
  try {
    const l = await client.query(`SELECT pg_try_advisory_lock(818181) ok`);
    if (!l.rows[0].ok) return;
    try {
      await ensure(pool);
      const fronts = await pool.query(
        `SELECT * FROM capi_purchase_queue WHERE status = 'pending' AND step = 'front' AND created_at <= NOW() - ($1 || ' minutes')::interval ORDER BY created_at LIMIT 30`,
        [String(DELAY_MIN)]);
      for (const f of fronts.rows) {
        const ups = await pool.query(
          `SELECT * FROM capi_purchase_queue WHERE status = 'pending' AND step = 'upsell' AND lower(email) = lower($1)
             AND created_at BETWEEN $2::timestamptz - interval '5 minutes' AND $2::timestamptz + interval '6 hours'`,
          [f.email, f.created_at]);
        const total = Number(f.value) + ups.rows.reduce((a, u) => a + Number(u.value), 0);
        const r = await send(f, 'Purchase', total);
        if (r.ok) {
          await pool.query(`UPDATE capi_purchase_queue SET status = 'sent', event_name = 'Purchase', sent_value = $2, sent_at = NOW() WHERE tx = $1`, [f.tx, total]);
          for (const u of ups.rows) await pool.query(`UPDATE capi_purchase_queue SET status = 'merged', merged_into = $2, sent_at = NOW() WHERE tx = $1`, [u.tx, f.tx]);
          console.log(`[capi-queue] Purchase ${f.tx} = ${total} (${ups.rows.length} upsell(s) somados)`);
        } else {
          await pool.query(`UPDATE capi_purchase_queue SET status = 'failed', error = $2 WHERE tx = $1`, [f.tx, String(r.error || '').slice(0, 300)]);
        }
      }
      const ups = await pool.query(`SELECT * FROM capi_purchase_queue WHERE status = 'pending' AND step = 'upsell' ORDER BY created_at LIMIT 30`);
      for (const u of ups.rows) {
        const pend = await pool.query(
          `SELECT 1 FROM capi_purchase_queue WHERE status = 'pending' AND step = 'front' AND lower(email) = lower($1)
             AND created_at BETWEEN $2::timestamptz - interval '6 hours' AND $2::timestamptz + interval '5 minutes' LIMIT 1`,
          [u.email, u.created_at]);
        if (pend.rowCount) continue;
        const r = await send(u, 'UpsellPurchase', Number(u.value));
        await pool.query(
          r.ok ? `UPDATE capi_purchase_queue SET status = 'sent', event_name = 'UpsellPurchase', sent_value = value, sent_at = NOW() WHERE tx = $1`
               : `UPDATE capi_purchase_queue SET status = 'failed', error = $2 WHERE tx = $1`,
          r.ok ? [u.tx] : [u.tx, String(r.error || '').slice(0, 300)]);
      }
    } finally { await client.query(`SELECT pg_advisory_unlock(818181)`).catch(() => {}); }
  } finally { client.release(); }
}

async function report(hours) {
  const pool = getPool(); if (!pool) return null;
  await ensureSchema(); await ensure(pool);
  const h = String(Math.min(24 * 14, Math.max(1, hours || 24)));
  const approved = await pool.query(`SELECT code FROM transactions WHERE status = 'approved' AND approved_at > NOW() - ($1 || ' hours')::interval`, [h]);
  const q = await pool.query(
    `SELECT step, status, event_name, count(*)::int n, COALESCE(sum(sent_value),0)::numeric(10,2) valor
       FROM capi_purchase_queue WHERE created_at > NOW() - ($1 || ' hours')::interval GROUP BY 1,2,3 ORDER BY 1,2,3`, [h]);
  const inQ = await pool.query(`SELECT tx FROM capi_purchase_queue WHERE tx = ANY($1)`, [approved.rows.map((r) => r.code)]);
  const set = new Set(inQ.rows.map((r) => r.tx));
  const problemas = await pool.query(
    `SELECT tx, step, status, error, created_at FROM capi_purchase_queue WHERE created_at > NOW() - ($1 || ' hours')::interval
        AND (status = 'failed' OR (status = 'pending' AND created_at < NOW() - ($2 || ' minutes')::interval))`, [h, String(DELAY_MIN + 30)]);
  return { horas: +h, vendas_aprovadas: approved.rowCount, fora_da_fila: approved.rows.filter((r) => !set.has(r.code)).map((r) => r.code), fila: q.rows, problemas: problemas.rows };
}

module.exports = { enqueue, tick, report };
