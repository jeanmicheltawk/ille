// graphMail.js — send email through Microsoft Graph instead of SMTP.
//
// Uses an Entra ID app registration (client credentials flow) with the
// Microsoft Graph *application* permission Mail.Send. No mailbox password is
// stored and it is not affected by Microsoft disabling SMTP basic auth.
//
// Enable by setting all three env vars:
//   GRAPH_TENANT_ID      Directory (tenant) ID
//   GRAPH_CLIENT_ID      Application (client) ID
//   GRAPH_CLIENT_SECRET  Client secret *value*
//
// The "from" address (e.g. bookings@ille.co / info@ille.co) is the mailbox the
// message is sent from; the copy is saved in that mailbox's Sent Items.

const fs = require('fs');

const TOKEN_SKEW_MS = 60_000;
const LOGIN_BASE = process.env.GRAPH_LOGIN_BASE || 'https://login.microsoftonline.com';
const GRAPH_BASE = process.env.GRAPH_API_BASE || 'https://graph.microsoft.com/v1.0';

let cachedToken = null; // { value, expiresAt }

function isGraphConfigured() {
  return !!(
    process.env.GRAPH_TENANT_ID &&
    process.env.GRAPH_CLIENT_ID &&
    process.env.GRAPH_CLIENT_SECRET
  );
}

async function getAccessToken({ force = false } = {}) {
  if (!force && cachedToken && cachedToken.expiresAt - TOKEN_SKEW_MS > Date.now()) {
    return cachedToken.value;
  }
  const url = `${LOGIN_BASE}/${encodeURIComponent(process.env.GRAPH_TENANT_ID)}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    client_id: process.env.GRAPH_CLIENT_ID,
    client_secret: process.env.GRAPH_CLIENT_SECRET,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    const err = new Error(
      `Graph token request failed (${res.status}): ${json.error || ''} ${json.error_description || ''}`.trim(),
    );
    err.code = 'GRAPH_TOKEN';
    err.status = res.status;
    throw err;
  }
  cachedToken = {
    value: json.access_token,
    expiresAt: Date.now() + Number(json.expires_in || 3600) * 1000,
  };
  return cachedToken.value;
}

function toRecipients(to) {
  return String(to || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((address) => ({ emailAddress: { address } }));
}

function toGraphAttachment(att) {
  if (!att) return null;
  const content = att.content != null
    ? Buffer.from(att.content)
    : (att.path && fs.existsSync(att.path) ? fs.readFileSync(att.path) : null);
  if (!content) return null;
  return {
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: att.filename || 'attachment',
    contentType: att.contentType || 'application/octet-stream',
    contentBytes: content.toString('base64'),
    ...(att.cid ? { contentId: att.cid, isInline: true } : {}),
  };
}

/**
 * Send one message. Shape mirrors the nodemailer options used in email.js.
 * Returns { ok, messageId, via: 'graph', from }.
 */
async function sendViaGraph({ from, to, replyTo, subject, html, text, attachments = [] }) {
  if (!from) throw new Error('sendViaGraph: "from" is required');
  const message = {
    subject: subject || '',
    body: html
      ? { contentType: 'HTML', content: html }
      : { contentType: 'Text', content: text || '' },
    toRecipients: toRecipients(to),
    ...(replyTo ? { replyTo: toRecipients(replyTo) } : {}),
    attachments: attachments.map(toGraphAttachment).filter(Boolean),
  };
  const url = `${GRAPH_BASE}/users/${encodeURIComponent(from)}/sendMail`;

  const post = async (token) => fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, saveToSentItems: true }),
  });

  let res = await post(await getAccessToken());
  if (res.status === 401) {
    // Token revoked/rotated — fetch a fresh one once.
    res = await post(await getAccessToken({ force: true }));
  }
  if (res.status !== 202) {
    const json = await res.json().catch(() => ({}));
    const err = new Error(
      `Graph sendMail failed (${res.status}): ${json?.error?.code || ''} ${json?.error?.message || ''}`.trim(),
    );
    err.code = 'GRAPH_SEND';
    err.status = res.status;
    throw err;
  }
  return {
    ok: true,
    via: 'graph',
    from,
    messageId: res.headers.get('request-id') || null,
  };
}

async function verifyGraph() {
  if (!isGraphConfigured()) return { ok: false, reason: 'not_configured' };
  try {
    await getAccessToken({ force: true });
    return { ok: true, via: 'graph' };
  } catch (err) {
    return { ok: false, via: 'graph', reason: err.message, code: err.code };
  }
}

module.exports = { isGraphConfigured, sendViaGraph, verifyGraph, getAccessToken };
