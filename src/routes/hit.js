const { getPool, ensureSchema } = require('../lib/db');

const STEP_RE = /^[a-z0-9_]{1,40}$/;

// Aggregated per-step counters in 15-minute buckets: no visitor data is stored.
async function handlePost(req, res) {
  res.status(204).end();
  try {
    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body || '{}');
    const step = String((body && body.step) || '');
    if (!STEP_RE.test(step)) return;
    await ensureSchema();
    await getPool().query(
      `INSERT INTO funnel_counts (bucket, step, mirror, inapp, hits)
       VALUES (to_timestamp(floor(extract(epoch FROM now()) / 900) * 900), $1, $2, $3, 1)
       ON CONFLICT (bucket, step, mirror, inapp) DO UPDATE SET hits = funnel_counts.hits + 1`,
      [step, !!body.mirror, !!body.inapp],
    );
  } catch (e) {
    console.error('[hit]', e instanceof Error ? e.message : e);
  }
}

module.exports = { handlePost };
