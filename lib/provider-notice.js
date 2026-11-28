'use strict';

/* One handler for a payment provider's own notice about a merchant's order (stage 2, docs/merchant-linking-requirements.ar.md).

   The caller is a provider's server, not a merchant, so the merchant adapter's headers do not apply: the proof is the provider's seal,
   checked with the verification key the merchant gave us for that provider (store_payment_channels). Steps:

     1. only POST, counted per caller address before any database call;
     2. read what the notice refers to (the order reference) just to know whose keys to try; the reference is NOT trusted yet;
     3. ask the database which channels could have sealed it (the merchant of that order, or every live channel of the provider when the
        reference is unknown) and keep the first whose key verifies the seal;
     4. none verifies -> 401 with one answer for every cause, so nothing says whether an order or a merchant exists;
     5. hand the verified, normalised event to record_channel_event. The database decides what it means: a channel that has not been proved by a
        test notice only logs it; a verified channel applies it (or opens a discrepancy for the admin), and a repeat of the same notice is
        answered as a duplicate.

   Answers: 200 for every notice the platform has dealt with (applied, repeated, kept for the admin, a payment still pending), 401 for a notice no key
   verifies, 429 over the rate limit, 502 when OUR side failed (so the provider sends it again). A verified notice the database refuses for its
   content (an odd amount, a missing transaction id) is not lost: it is recorded as an unsupported notice so the admin sees it. */

const { createDistributedLimiter, clientIp, setRateLimitHeaders } = require('./rate-limit');

// Per provider address and per minute. Several merchants' notices may leave one provider address, so it is far above real traffic
// and still far below an attempt to try keys at random (every attempt costs at most fifty seals).
const RATE_LIMIT = { max: 600, windowMs: 60000 };
const limiter = createDistributedLimiter({ name: 'provider-notice', ...RATE_LIMIT });

// Messages of record_channel_event / record_payment_event that mean "this notice's content is not usable", not "our side failed".
const CONTENT_ERRORS = /Invalid amount|Invalid time|Invalid payment reference|A provider transaction id is required|Invalid event id|Invalid event type/i;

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

async function handleProviderNotice(req, res, provider) {
  if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'method_not_allowed' }); return; }
  const gate = await limiter(clientIp(req));
  if (!gate.allowed) { setRateLimitHeaders(res, { retryAfter: gate.retryAfter, remaining: 0 }, RATE_LIMIT.max); send(res, 429, { ok: false, error: 'too_many_requests' }); return; }
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) { send(res, 400, { ok: false, error: 'invalid_body' }); return; }

  const parsed = provider.parse(req);
  if (parsed.ignored) { send(res, 200, { ok: true, ignored: parsed.ignored }); return; }
  const config = serviceConfig();
  if (!config) { send(res, 503, { ok: false, error: 'supabase_service_configuration_missing' }); return; }

  try {
    const found = await rpc(config, 'payment_channel_candidates', { p_provider: provider.name, p_reference: parsed.reference || '' });
    if (!found.ok || !Array.isArray(found.data)) {
      console.error(`[provider-notice] ${provider.name}: candidates failed with HTTP ${found.status}: ${String(found.raw || '').slice(0, 300)}`);
      send(res, 502, { ok: false, error: 'provider_notice_failed' });
      return;
    }
    const channel = found.data.find((row) => row && typeof row.verification_key === 'string' && provider.verify(req, parsed, row.verification_key));
    if (!channel) { send(res, 401, { ok: false, error: 'invalid_signature' }); return; }

    const event = provider.normalize(parsed);
    if (event.ignored) { send(res, 200, { ok: true, ignored: event.ignored }); return; }

    let recorded = await rpc(config, 'record_channel_event', { p_channel_id: channel.channel_id, p_event: event });
    if (!recorded.ok && CONTENT_ERRORS.test(databaseMessage(recorded))) {
      // The seal is genuine but the content is not usable: keep it for the admin instead of losing it.
      recorded = await rpc(config, 'record_channel_event', { p_channel_id: channel.channel_id, p_event: { ...event, eventType: 'unsupported', amount: null, reason: '' } });
    }
    if (!recorded.ok) {
      if (/Payment channel not found/i.test(databaseMessage(recorded))) { send(res, 401, { ok: false, error: 'invalid_signature' }); return; }
      console.error(`[provider-notice] ${provider.name}: record failed with HTTP ${recorded.status}: ${String(recorded.raw || '').slice(0, 300)}`);
      send(res, 502, { ok: false, error: 'provider_notice_failed' });
      return;
    }
    const result = recorded.data && typeof recorded.data === 'object' ? recorded.data : {};
    send(res, 200, { ok: true, duplicate: !!result.duplicate, applied: !!result.applied });
  } catch (_) {
    send(res, 502, { ok: false, error: 'provider_notice_failed' });
  }
}

module.exports = { handleProviderNotice, RATE_LIMIT, CONTENT_ERRORS };
