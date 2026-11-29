const { getContext, requireRoles } = require('./_auth');
const { PROVIDERS } = require('../lib/payment-channels');

/* Platform admin only: the merchants' payment channels (the provider through which a store's customers pay, as it notifies Élan).
     GET  /api/platform-payment-channels[?store=<uuid>]    the channels with their status and the latest notices that reached them, plus where each provider
                                                           must be told to send its notices (a path on this site)
     PUT  { storeId, provider, verificationKey?, notes? }   create a channel (a key is required) or change its key / notes (an empty key keeps the key)
     POST { channelId, action: 'verify' | 'disable' }       switch a channel on (only after a signed test notice has arrived on it) or off
   The verification key is the merchant's own secret for sealing the provider's notices. It goes in here once and never comes out: no reply holds it, not even
   masked (a part of an HMAC secret is a part of the secret). Only the keys listed in the views below leave the server. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOG_LIMIT = 60;
const DATABASE_ERRORS = [
  [/^Store not found$/, 404, 'store_not_found'],
  [/^Payment channel not found$/, 404, 'channel_not_found'],
  [/^Invalid provider$/, 400, 'invalid_provider'],
  [/^Invalid verification key$/, 400, 'invalid_verification_key'],
  [/^A verification key is required for a new channel$/, 400, 'verification_key_required'],
  [/^No signed test notice has arrived on this channel$/, 409, 'no_test_notice']
];

function reply(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  return res.status(status).json(body);
}

function first(value) { return Array.isArray(value) ? value[0] : value; }
function text(value, max) { return typeof value === 'string' ? value.slice(0, max) : null; }
function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
function headers(context) { return { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}` }; }

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
}

function channelView(row) {
  const store = isObject(row.stores) ? row.stores : {};
  return {
    id: row.id,
    storeId: row.store_id,
    storeName: text(store.name, 200),
    provider: text(row.provider, 40),
    status: text(row.status, 20),
    verifiedAt: row.verified_at || null,
    lastEventAt: row.last_event_at || null,
    createdAt: row.created_at || null,
    notes: text(row.notes, 2000) || ''
  };
}

function logView(row) {
  const amount = Number(row.amount);
  return {
    id: row.id,
    channelId: row.channel_id,
    storeId: row.store_id,
    provider: text(row.provider, 40),
    eventType: text(row.event_type, 40),
    trackingNumber: text(row.tracking_number, 120),
    amount: row.amount === null || row.amount === undefined || !Number.isFinite(amount) ? null : amount,
    currency: text(row.currency, 8),
    outcome: text(row.outcome, 40),
    receivedAt: row.received_at || null
  };
}

function mapDatabaseError(error) {
  const message = error && typeof error.message === 'string' ? error.message : '';
  for (const [pattern, status, code] of DATABASE_ERRORS) if (pattern.test(message)) return { status, code };
  return { status: 502, code: 'payment_channel_failed' };
}

async function rpc(context, name, args) {
  const response = await fetch(`${context.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { ...headers(context), 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  });
  const data = await readJson(response);
  return { ok: response.ok, data };
}

module.exports = async function platformPaymentChannels(req, res) {
  try {
    const context = requireRoles(await getContext(req), ['platform_admin']);
    if (context.error) return reply(res, context.status, { ok: false, error: context.error });
    const actor = UUID.test(String(context.user && context.user.id || '')) ? context.user.id : null;

    if (req.method === 'GET') {
      const store = first(req.query && req.query.store);
      if (store !== undefined && store !== '' && !UUID.test(String(store))) return reply(res, 400, { ok: false, error: 'invalid_store_id' });
      const scope = store ? `&store_id=eq.${encodeURIComponent(store)}` : '';
      const [channels, log] = await Promise.all([
        fetch(`${context.supabaseUrl}/rest/v1/store_payment_channels?select=id,store_id,provider,status,verified_at,last_event_at,created_at,notes,stores(name)&order=created_at.desc&limit=500${scope}`, { headers: headers(context) }),
        fetch(`${context.supabaseUrl}/rest/v1/payment_channel_log?select=id,channel_id,store_id,provider,event_type,tracking_number,amount,currency,outcome,received_at&order=received_at.desc&limit=${LOG_LIMIT}${scope}`, { headers: headers(context) })
      ]);
      const channelRows = await readJson(channels);
      const logRows = await readJson(log);
      if (!channels.ok || !log.ok || !Array.isArray(channelRows) || !Array.isArray(logRows)) return reply(res, 502, { ok: false, error: 'payment_channels_unavailable' });
      const noticeUrls = {};
      for (const name of Object.keys(PROVIDERS)) noticeUrls[name] = `/api/provider-payment-${name}`;
      return reply(res, 200, { ok: true, providers: Object.keys(PROVIDERS), noticeUrls, channels: channelRows.map(channelView), log: logRows.map(logView) });
    }

    const body = isObject(req.body) ? req.body : {};

    if (req.method === 'PUT') {
      const storeId = String(body.storeId || '');
      const provider = String(body.provider || '').trim().toLowerCase();
      if (!UUID.test(storeId)) return reply(res, 400, { ok: false, error: 'invalid_store_id' });
      if (!Object.prototype.hasOwnProperty.call(PROVIDERS, provider)) return reply(res, 400, { ok: false, error: 'unsupported_provider' });
      if (body.verificationKey !== undefined && typeof body.verificationKey !== 'string') return reply(res, 400, { ok: false, error: 'invalid_verification_key' });
      if (body.notes !== undefined && typeof body.notes !== 'string') return reply(res, 400, { ok: false, error: 'invalid_notes' });
      const result = await rpc(context, 'platform_save_payment_channel', {
        p_store_id: storeId, p_provider: provider, p_key: body.verificationKey === undefined ? null : body.verificationKey,
        p_notes: body.notes === undefined ? null : body.notes, p_actor: actor
      });
      if (!result.ok) { const failure = mapDatabaseError(result.data); return reply(res, failure.status, { ok: false, error: failure.code }); }
      return reply(res, 200, { ok: true, channel: result.data });
    }

    if (req.method === 'POST') {
      const channelId = String(body.channelId || '');
      const action = String(body.action || '');
      if (!UUID.test(channelId)) return reply(res, 400, { ok: false, error: 'invalid_channel_id' });
      if (action !== 'verify' && action !== 'disable') return reply(res, 400, { ok: false, error: 'invalid_action' });
      const result = await rpc(context, 'platform_set_payment_channel_state', { p_channel_id: channelId, p_state: action, p_actor: actor });
      if (!result.ok) { const failure = mapDatabaseError(result.data); return reply(res, failure.status, { ok: false, error: failure.code }); }
      return reply(res, 200, { ok: true, channel: result.data });
    }

    res.setHeader('Allow', 'GET, PUT, POST');
    return reply(res, 405, { ok: false, error: 'method_not_allowed' });
  } catch (_) {
    return reply(res, 502, { ok: false, error: 'payment_channel_failed' });
  }
};
