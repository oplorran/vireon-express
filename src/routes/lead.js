const { getPool, ensureSchema, clientIp } = require('../lib/db');
const { normalizeEmail } = require('../lib/email');
const { capiConfigured, sendLead: capiLead, sendInitiateCheckout, userDataFromLead } = require('../lib/capi');

const STEPS = ['lead_capture', 'lead', 'quiz_completed', 'checkout', 'purchased'];
const PLANS = ['complete', 'essential', 'discount'];

const str = (v, max) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s.slice(0, max) : null;
};

function cors(res, origin) {
  res.set({
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  });
}

async function handleOptions(req, res) {
  cors(res, req.get('origin'));
  res.status(204).end();
}

async function handlePost(req, res) {
  const origin = req.get('origin');
  cors(res, origin);

  const body = req.body || {};
  const visitorId = str(body.visitor_id, 120);
  if (!visitorId || !/^[\w.-]+$/.test(visitorId)) {
    return res.status(400).json({ error: 'visitor_id required' });
  }

  const email = normalizeEmail(body.email);
  if (body.email && !email) {
    return res.status(400).json({ error: 'invalid email' });
  }

  const step = STEPS.includes(body.step) ? body.step : 'lead_capture';
  const utms = body.utms && typeof body.utms === 'object' ? body.utms : body;
  const answers = body.quiz_answers && typeof body.quiz_answers === 'object'
    ? JSON.stringify(body.quiz_answers) : null;
  const name = str(body.name, 120);
  const plan = PLANS.includes(String(body.plan)) ? String(body.plan) : null;

  try {
    await ensureSchema();
    const pool = getPool();

    const ip = clientIp(req.headers) || req.ip || null;
    const ua = str(req.get('user-agent'), 500);

    const result = await pool.query(
      `INSERT INTO leads (visitor_id, email, name, phone, age_band, weight, quiz_answers,
         utm_source, utm_medium, utm_campaign, utm_content, utm_term,
         fbclid, fbc, fbp, src, ref, ip_address, user_agent, funnel_step,
         contact_captured_at, quiz_completed_at, checkout_clicked_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
         CASE WHEN $2::varchar IS NOT NULL THEN NOW() END,
         CASE WHEN $20::varchar = 'quiz_completed' THEN NOW() END,
         CASE WHEN $20::varchar = 'checkout' THEN NOW() END)
       ON CONFLICT (visitor_id) WHERE visitor_id IS NOT NULL
       DO UPDATE SET
         email = COALESCE(EXCLUDED.email, leads.email),
         name = COALESCE(EXCLUDED.name, leads.name),
         phone = COALESCE(EXCLUDED.phone, leads.phone),
         age_band = COALESCE(EXCLUDED.age_band, leads.age_band),
         weight = COALESCE(EXCLUDED.weight, leads.weight),
         quiz_answers = COALESCE(EXCLUDED.quiz_answers, leads.quiz_answers),
         utm_source = COALESCE(leads.utm_source, EXCLUDED.utm_source),
         utm_medium = COALESCE(leads.utm_medium, EXCLUDED.utm_medium),
         utm_campaign = COALESCE(leads.utm_campaign, EXCLUDED.utm_campaign),
         utm_content = COALESCE(leads.utm_content, EXCLUDED.utm_content),
         utm_term = COALESCE(leads.utm_term, EXCLUDED.utm_term),
         fbclid = COALESCE(leads.fbclid, EXCLUDED.fbclid),
         fbc = COALESCE(EXCLUDED.fbc, leads.fbc),
         fbp = COALESCE(EXCLUDED.fbp, leads.fbp),
         src = COALESCE(leads.src, EXCLUDED.src),
         ref = COALESCE(leads.ref, EXCLUDED.ref),
         funnel_step = CASE
           WHEN array_position($21::text[], EXCLUDED.funnel_step) > COALESCE(array_position($21::text[], leads.funnel_step), 0)
           THEN EXCLUDED.funnel_step ELSE leads.funnel_step END,
         contact_captured_at = COALESCE(leads.contact_captured_at, EXCLUDED.contact_captured_at),
         quiz_completed_at = COALESCE(leads.quiz_completed_at, EXCLUDED.quiz_completed_at),
         checkout_clicked_at = COALESCE(EXCLUDED.checkout_clicked_at, leads.checkout_clicked_at),
         updated_at = NOW()
       RETURNING id, email, name`,
      [
        visitorId,
        email,
        name,
        str(body.phone, 50),
        str(body.age_band, 20),
        str(body.weight, 20),
        answers,
        str(utms.utm_source, 255),
        str(utms.utm_medium, 255),
        str(utms.utm_campaign, 500),
        str(utms.utm_content, 500),
        str(utms.utm_term, 255),
        str(utms.fbclid, 400),
        str(body.fbc, 400),
        str(body.fbp, 255),
        str(utms.src, 255),
        str(utms.ref, 255),
        ip,
        ua,
        step,
        STEPS,
      ],
    );

    const lead = result.rows[0];

    // CAPI: Lead + InitiateCheckout (non-blocking)
    const capiEventId = str(body.capi_event_id, 40);
    if (capiConfigured() && capiEventId && lead.email) {
      const userData = userDataFromLead({
        email: lead.email, name: lead.name, visitor_id: visitorId,
        fbc: str(body.fbc, 400), fbp: str(body.fbp, 255),
        ip_address: ip, user_agent: ua,
      });
      const capiEvent = str(body.capi_event, 30);
      if (capiEvent === 'InitiateCheckout') {
        const val = Number(body.capi_value) || 0;
        const content = str(body.capi_content, 100) || 'Vireon Protocol';
        sendInitiateCheckout(userData, capiEventId, val, content).catch(() => {});
      } else {
        capiLead(userData, capiEventId).catch(() => {});
      }
    }

    return res.json({ success: true, id: lead.id });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[lead]', msg);
    return res.status(500).json({ error: 'internal' });
  }
}

async function handleGet(_req, res) {
  res.json({ status: 'ok', service: 'vireon-lead-api' });
}

module.exports = { handlePost, handleGet, handleOptions };
