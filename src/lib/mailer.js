const PRODUCT = 'Vireon Protocol';
const SUPPORT_EMAIL = 'support@vireonprotocols.com';
const SITE_URL = (process.env.SITE_URL || 'https://vireonmax.com').replace(/\/$/, '');
const FROM = process.env.RESEND_FROM || `${PRODUCT} <access@vireonmax.com>`;

function emailConfigured() {
  return !!process.env.RESEND_API_KEY;
}

async function sendEmail(args) {
  const headers = {};
  if (args.unsubscribeUrl) {
    headers['List-Unsubscribe'] = `<${args.unsubscribeUrl}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: args.recovery ? (process.env.RESEND_FROM_RECOVERY || FROM) : FROM,
        to: [args.to],
        subject: args.subject,
        html: args.html,
        reply_to: SUPPORT_EMAIL,
        headers,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { id: null, error: json.message || `resend ${res.status}` };
    return { id: json.id || null };
  } catch (e) {
    return { id: null, error: e instanceof Error ? e.message : String(e) };
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

function firstName(name) {
  const n = (name || '').trim().split(/\s+/)[0];
  return n ? n.charAt(0).toUpperCase() + n.slice(1).toLowerCase() : '';
}

function layout(inner, unsubscribeUrl) {
  const unsub = unsubscribeUrl
    ? `<br><a href="${unsubscribeUrl}" style="color:#9aa3a0;text-decoration:underline">Unsubscribe</a>`
    : '';
  return `<!doctype html><html><body style="margin:0;background:#f4f6f5;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1a1a1a">
<div style="max-width:480px;margin:0 auto;padding:28px 18px">
  <p style="text-align:center;margin:0 0 18px;font-size:19px;font-weight:700;letter-spacing:-0.02em;color:#2a9d6f">${PRODUCT}</p>
  <div style="background:#ffffff;border:1px solid #e6ebe8;border-radius:16px;padding:26px">${inner}</div>
  <p style="text-align:center;color:#9aa3a0;font-size:12px;line-height:1.6;margin:18px 0 0">
    Questions? Just reply or write to <a href="mailto:${SUPPORT_EMAIL}" style="color:#2a9d6f;text-decoration:none">${SUPPORT_EMAIL}</a>${unsub}
  </p>
</div></body></html>`;
}

function button(href, label) {
  return `<a href="${href}" style="display:block;background:#2a9d6f;color:#ffffff;text-align:center;font-weight:700;font-size:16px;text-decoration:none;padding:15px;border-radius:12px;margin:22px 0 6px">${label}</a>`;
}

function accessUrl(email) {
  return `${SITE_URL}/start?email=${encodeURIComponent(email)}`;
}

function accessEmail(email, name) {
  const link = accessUrl(email);
  const hi = firstName(name);
  return {
    subject: `Your ${PRODUCT} access is ready`,
    html: layout(`
      <h1 style="font-size:22px;line-height:1.3;margin:0 0 14px">${hi ? `Welcome, ${escapeHtml(hi)}!` : 'Welcome!'}</h1>
      <p style="font-size:15px;line-height:1.65;color:#444;margin:0 0 12px">Your purchase is confirmed and your personalized ${PRODUCT} is unlocked.</p>
      <p style="font-size:15px;line-height:1.65;color:#444;margin:0 0 12px">Tap the button to open your protocol. It works on any device and signs you in with this email — no password needed.</p>
      ${button(link, 'Open my protocol →')}
      <p style="font-size:13px;line-height:1.6;color:#888;margin:14px 0 0">Your login email: <b>${escapeHtml(email)}</b><br>
      Tip: add us to your contacts so updates don't land in spam.</p>
    `),
  };
}

module.exports = {
  SITE_URL,
  PRODUCT,
  SUPPORT_EMAIL,
  emailConfigured,
  sendEmail,
  accessEmail,
  accessUrl,
  firstName,
  escapeHtml,
  layout,
  button,
};
