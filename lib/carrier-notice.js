'use strict';

/* One handler for a shipping company's own notice about a merchant's shipment (stage 2, docs/merchant-linking-requirements.ar.md).

   The caller is a carrier's server, not a merchant, so the merchant adapter's headers do not apply, and the carrier (Bosta) signs nothing. What identifies
   the sender is the secret the merchant put in the carrier's webhook header, which Élan generated for that merchant's channel and keeps only as a SHA-256
   (store_carrier_channels.secret_hash). Steps:

     1. only POST, counted per caller address before any database call;
     2. read the secret from the headers and look the channel up by its hash: no secret, an unknown one or a disabled channel are ONE answer (401),
        so nothing says whether a channel exists;
     3. only then read the body: a body that is not a shipment notice is answered 200 and ignored (the carrier must not retry it);
     4. hand the normalised event to record_carrier_event. The database decides what it means: a channel that has not been proved by a test notice only
        logs it; a verified channel applies it (or opens a case for the admin), a repeat of the same state change is answered as a duplicate, and a
        notice about a shipment that is not Élan's is not stored at all.

   Answers: 200 for every notice the platform has dealt with, 401 for a secret no channel holds, 429 over the rate limit, 502 when OUR side failed (so the
   carrier may send it again). A genuine notice whose content the database refuses (an unreadable reference or key) is answered 200 and not retried, and
   only the reason is logged: the body is never stored or printed (the log keeps its hash only). */

const { createDistributedLimiter, clientIp, setRateLimitHeaders } = require('./rate-limit');
const { sha256Hex } = require('./carriers');

// Per carrier address and per minute: one carrier's servers send the notices of all its merchants, so this is far above real traffic and far below a
// secret-guessing attempt (a secret is 256 random bits, so guessing cannot succeed; the limit only keeps the noise down).
const RATE_LIMIT = { max: 900, windowMs: 60000 };
const limiter = createDistributedLimiter({ name: 'carrier-notice', ...RATE_LIMIT });

// Messages of record_carrier_event that mean "this notice's content is not usable", not "our side failed".
const CONTENT_ERRORS = /Invalid event key|Invalid waybill|Invalid reference|Invalid state code|Invalid amount/i;

function send(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).setHeader('Content-Type', 'application/json').json(body);
}

function serviceConfig() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  return url && key ? { url, key } : null;
}

async function rpc(config, name, args) {
  const response = await fetch(`${config.url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }
  return { ok: response.ok, status: response.status, data, raw };
}

function databaseMessage(result) {
  return result && result.data && typeof result.data.message === 'string' ? result.data.message : String(result && result.raw || '');
}

async function handleCarrierNotice(req, res, carrier) {
  if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'method_not_allowed' }); return; }
  const gate = await limiter(clientIp(req));
  if (!gate.allowed) { setRateLimitHeaders(res, { retryAfter: gate.retryAfter, remaining: 0 }, RATE_LIMIT.max); send(res, 429, { ok: false, error: 'too_many_requests' }); return; }

  const secret = carrier.secretOf(req);
  if (!secret || secret.length > 512) { send(res, 401, { ok: false, error: 'invalid_secret' }); return; }
  const config = serviceConfig();
  if (!config) { send(res, 503, { ok: false, error: 'supabase_service_configuration_missing' }); return; }

  try {
    const found = await rpc(config, 'carrier_channel_by_secret', { p_carrier: carrier.name, p_secret_hash: sha256Hex(secret) });
    if (!found.ok || !Array.isArray(found.data)) {
      console.error(`[carrier-notice] ${carrier.name}: lookup failed with HTTP ${found.status}: ${String(found.raw || '').slice(0, 300)}`);
      send(res, 502, { ok: false, error: 'carrier_notice_failed' });
      return;
    }
    const channel = found.data[0];
    if (!channel || !channel.channel_id) { send(res, 401, { ok: false, error: 'invalid_secret' }); return; }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) { send(res, 400, { ok: false, error: 'invalid_body' }); return; }
    const event = carrier.normalize(req.body);
    if (event.ignored) { send(res, 200, { ok: true, ignored: event.ignored }); return; }

    const recorded = await rpc(config, 'record_carrier_event', { p_channel_id: channel.channel_id, p_event: event });
    if (!recorded.ok) {
      const message = databaseMessage(recorded);
      if (/Carrier channel not found/i.test(message)) { send(res, 401, { ok: false, error: 'invalid_secret' }); return; }
      if (CONTENT_ERRORS.test(message)) {
        console.error(`[carrier-notice] ${carrier.name}: unusable notice (${message.slice(0, 80)}), payload ${event.payloadHash}`);
        send(res, 200, { ok: true, ignored: 'unusable' });
        return;
      }
      console.error(`[carrier-notice] ${carrier.name}: record failed with HTTP ${recorded.status}: ${String(recorded.raw || '').slice(0, 300)}`);
      send(res, 502, { ok: false, error: 'carrier_notice_failed' });
      return;
    }
    const result = recorded.data && typeof recorded.data === 'object' ? recorded.data : {};
    send(res, 200, { ok: true, duplicate: !!result.duplicate, applied: !!result.applied });
  } catch (_) {
    send(res, 502, { ok: false, error: 'carrier_notice_failed' });
  }
}

module.exports = { handleCarrierNotice, RATE_LIMIT, CONTENT_ERRORS };
