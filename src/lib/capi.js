const { createHash, randomUUID } = require('crypto');
const { getPool, ensureSchema } = require('./db');

const FB_API = 'https://graph.facebook.com/v21.0';
const PIXEL_ID = process.env.FB_PIXEL_ID || process.env.NEXT_PUBLIC_FB_PIXEL_ID || '';
const ACCESS_TOKEN = process.env.FB_ACCESS_TOKEN || '';
const TEST_CODE = process.env.FB_TEST_EVENT_CODE || '';
const SITE = (process.env.SITE_URL || 'https://vireonmax.com').replace(/\/$/, '');

function capiConfigured() {
  return !!(PIXEL_ID && ACCESS_TOKEN);
}

function strip(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function hash(v) {
  if (!v) return null;
  const c = strip(String(v)).toLowerCase().trim();
  return c ? createHash('sha256').update(c).digest('hex') : null;
}

function hashPhone(p) {
  if (!p) return null;
  const d = String(p).replace(/\D/g, '');
  if (d.length < 7) return null;
  const clean = d.startsWith('0') ? d.slice(1) : d;
  return hash(clean);
}

function hashEmail(email) {
  return hash(email ? email.toLowerCase().trim() : null);
}

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function buildUserData(u) {
  const data = {};
  if (u.email) data.em = [hashEmail(u.email)];
  if (u.phone) data.ph = [hashPhone(u.phone)];
  if (u.firstName) data.fn = [hash(u.firstName.split(/\s+/)[0])];
  if (u.lastName) data.ln = [hash(u.lastName.split(/\s+/).pop())];
  if (u.city) data.ct = [hash(u.city)];
  if (u.state) data.st = [hash(u.state)];
  if (u.zip) data.zp = [hash(u.zip)];
  if (u.country && u.country.length === 2) data.country = [hash(u.country.toLowerCase())];
  if (u.externalId) data.external_id = [hash(u.externalId)];
  if (u.fbc) data.fbc = u.fbc;
  if (u.fbp) data.fbp = u.fbp;
  if (u.clientIp) data.client_ip_address = u.clientIp;
  if (u.userAgent) data.client_user_agent = u.userAgent;
  return data;
}

async function sendEvent(payload) {
  if (!capiConfigured()) return { ok: false, error: 'CAPI not configured' };

  const event = {
    event_name: payload.eventName,
    event_time: payload.eventTime || Math.floor(Date.now() / 1000),
    event_id: payload.eventId,
    action_source: 'website',
    event_source_url: payload.sourceUrl || SITE,
    user_data: buildUserData(payload.userData),
  };
  if (payload.customData && Object.keys(payload.customData).length) {
    event.custom_data = payload.customData;
  }

  const body = { data: [event], access_token: ACCESS_TOKEN };
  if (TEST_CODE) body.test_event_code = TEST_CODE;

  let err = '';
  for (let a = 0; a < 2; a++) {
    try {
      if (a > 0) await new Promise((r) => setTimeout(r, 500));
      const res = await fetch(`${FB_API}/${PIXEL_ID}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        console.log(`[capi] ${payload.eventName} sent (event_id=${payload.eventId}, received=${json.events_received})`);
        return { ok: true, eventsReceived: Number(json.events_received) || 0 };
      }
      err = String((json.error || {}).message || `HTTP ${res.status}`);
      if (res.status < 500) break;
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
  }

  console.error(`[capi] ${payload.eventName} FAILED: ${err}`);
  return { ok: false, error: err };
}

async function alreadySent(eid, eventName) {
  try {
    await ensureSchema();
    const pool = getPool();
    const r = await pool.query(
      `SELECT 1 FROM capi_log WHERE event_id = $1 AND event_name = $2`,
      [eid, eventName],
    );
    return (r.rowCount || 0) > 0;
  } catch {
    return false;
  }
}

async function logSent(eid, eventName, email, result) {
  try {
    const pool = getPool();
    await pool.query(
      `INSERT INTO capi_log (event_id, event_name, email, ok, error)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (event_id, event_name) DO NOTHING`,
      [eid, eventName, email, result.ok, result.error || null],
    );
  } catch { /* non-blocking */ }
}

function eventId() {
  return randomUUID().replace(/-/g, '').slice(0, 24);
}

async function sendLead(userData, eid, sourceUrl) {
  if (await alreadySent(eid, 'Lead')) return { ok: true, eventsReceived: 0 };
  const result = await sendEvent({
    eventName: 'Lead',
    eventId: eid,
    sourceUrl: sourceUrl || `${SITE}/quiz`,
    userData,
  });
  await logSent(eid, 'Lead', userData.email || null, result);
  return result;
}

async function sendInitiateCheckout(userData, eid, value, contentName, sourceUrl) {
  if (await alreadySent(eid, 'InitiateCheckout')) return { ok: true, eventsReceived: 0 };
  const result = await sendEvent({
    eventName: 'InitiateCheckout',
    eventId: eid,
    sourceUrl: sourceUrl || `${SITE}/offer`,
    userData,
    customData: { currency: 'USD', value, content_name: contentName },
  });
  await logSent(eid, 'InitiateCheckout', userData.email || null, result);
  return result;
}

async function sendPurchase(userData, eid, value, contentName, transactionCode, sourceUrl) {
  if (await alreadySent(eid, 'Purchase')) {
    console.log(`[capi] Purchase already sent for ${transactionCode} — skipping`);
    return { ok: true, eventsReceived: 0 };
  }
  const result = await sendEvent({
    eventName: 'Purchase',
    eventId: eid,
    sourceUrl: sourceUrl || `${SITE}/thanks`,
    userData,
    customData: { currency: 'USD', value, content_name: contentName, order_id: transactionCode },
  });
  await logSent(eid, 'Purchase', userData.email || null, result);
  return result;
}

function userDataFromLead(lead, overrides) {
  const names = (lead.name || '').trim().split(/\s+/);
  const data = {
    email: lead.email || null,
    phone: lead.phone || null,
    firstName: names[0] || null,
    lastName: names.length > 1 ? names[names.length - 1] : null,
    externalId: lead.visitor_id || null,
    fbc: lead.fbc || null,
    fbp: lead.fbp || null,
    clientIp: lead.ip_address || null,
    userAgent: lead.user_agent || null,
  };
  return overrides ? Object.assign(data, overrides) : data;
}

module.exports = {
  sendEvent,
  capiConfigured,
  eventId,
  sendLead,
  sendInitiateCheckout,
  sendPurchase,
  userDataFromLead,
  hash,
  hashPhone,
  str,
};
