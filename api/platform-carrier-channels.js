const crypto = require('node:crypto');
const { getContext, requireRoles } = require('./_auth');
const { CARRIERS, sha256Hex } = require('../lib/carriers');

/* Platform admin only: the merchants' carrier channels (the shipping company a store has contracted, as it notifies Élan of that store's shipments).
     GET  /api/platform-carrier-channels[?store=<uuid>]    the channels with their status and the latest notices that reached them, plus where each carrier
                                                           must be told to send its notices (a path on this site)
     PUT  { storeId, carrier, notes? }                     create a channel, or rotate its secret (the old one stops working at once); the reply holds the NEW
                                                           secret, once
     POST { channelId, action: 'verify' | 'disable' }      switch a channel on (only after a notice from the carrier has arrived on it) or off
   Unlike a payment provider's key, a carrier secret is made here, not handed over by the merchant: Élan generates it (32 random bytes), keeps only its SHA-256
   and shows the secret to the admin once, in the reply to the PUT, so it can be passed to the merchant, who puts it in its carrier's webhook header. After that
   no reply holds it, not even a part of it, and rotating is the only way to see a new one. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOG_LIMIT = 60;
const DATABASE_ERRORS = [
  [/^Store not found$/, 404, 'store_not_found'],
  [/^Carrier channel not found$/, 404, 'channel_not_found'],
  [/^Invalid carrier$/, 400, 'invalid_carrier'],
  [/^No notice from the carrier has arrived on this channel$/, 409, 'no_carrier_notice']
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
    carrier: text(row.carrier, 40),
    status: text(row.status, 20),
    // 'webhook' = the merchant's carrier notices; 'poll' = the platform's own reading of the carrier (lib/shipment-tracker.js), which has no secret and no switch
    source: row.source === 'poll' ? 'poll' : 'webhook',
    verifiedAt: row.verified_at || null,
    lastEventAt: row.last_event_at || null,
    createdAt: row.created_at || null,
    notes: text(row.notes, 2000) || ''
  };
}

function logView(row) {
  const cod = Number(row.cod_amount);
  return {
    id: row.id,
    channelId: row.channel_id,
    storeId: row.store_id,
    carrier: text(row.carrier, 40),
    waybill: text(row.waybill, 160),
    reference: text(row.reference, 160),
    stateCode: Number.isInteger(row.state_code) ? row.state_code : null,
    status: text(row.status, 40),
    codAmount: row.cod_amount === null || row.cod_amount === undefined || !Number.isFinite(cod) ? null : cod,
    deliveryProven: row.delivery_proven === true,
    outcome: text(row.outcome, 40),
    receivedAt: row.received_at || null
  };
}

function mapDatabaseError(error) {
  const message = error && typeof error.message === 'string' ? error.message : '';
  for (const [pattern, status, code] of DATABASE_ERRORS) if (pattern.test(message)) return { status, code };
  return { status: 502, code: 'carrier_channel_failed' };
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

module.exports = async function platformCarrierChannels(req, res) {
  try {
    const context = requireRoles(await getContext(req), ['platform_admin']);
    if (context.error) return reply(res, context.status, { ok: false, error: context.error });
    const actor = UUID.test(String(context.user && context.user.id || '')) ? context.user.id : null;

    if (req.method === 'GET') {
      const store = first(req.query && req.query.store);
      if (store !== undefined && store !== '' && !UUID.test(String(store))) return reply(res, 400, { ok: false, error: 'invalid_store_id' });
      const scope = store ? `&store_id=eq.${encodeURIComponent(store)}` : '';
      const [channels, log] = await Promise.all([
        fetch(`${context.supabaseUrl}/rest/v1/store_carrier_channels?select=id,store_id,carrier,status,source,verified_at,last_event_at,created_at,notes,stores(name)&order=created_at.desc&limit=500${scope}`, { headers: headers(context) }),
        fetch(`${context.supabaseUrl}/rest/v1/carrier_notice_log?select=id,channel_id,store_id,carrier,waybill,reference,state_code,status,cod_amount,delivery_proven,outcome,received_at&order=received_at.desc&limit=${LOG_LIMIT}${scope}`, { headers: headers(context) })
      ]);
      const channelRows = await readJson(channels);
      const logRows = await readJson(log);
      if (!channels.ok || !log.ok || !Array.isArray(channelRows) || !Array.isArray(logRows)) return reply(res, 502, { ok: false, error: 'carrier_channels_unavailable' });
      const noticeUrls = {};
      for (const name of Object.keys(CARRIERS)) noticeUrls[name] = `/api/carrier-notice-${name}`;
      return reply(res, 200, { ok: true, carriers: Object.keys(CARRIERS), noticeUrls, channels: channelRows.map(channelView), log: logRows.map(logView) });
    }

    const body = isObject(req.body) ? req.body : {};

    if (req.method === 'PUT') {
      const storeId = String(body.storeId || '');
      const carrier = String(body.carrier || '').trim().toLowerCase();
      if (!UUID.test(storeId)) return reply(res, 400, { ok: false, error: 'invalid_store_id' });
      if (!Object.prototype.hasOwnProperty.call(CARRIERS, carrier)) return reply(res, 400, { ok: false, error: 'unsupported_carrier' });
      if (body.notes !== undefined && typeof body.notes !== 'string') return reply(res, 400, { ok: false, error: 'invalid_notes' });
      const secret = crypto.randomBytes(32).toString('hex');
      const result = await rpc(context, 'platform_issue_carrier_secret', {
        p_store_id: storeId, p_carrier: carrier, p_secret_hash: sha256Hex(secret), p_notes: body.notes === undefined ? null : body.notes, p_actor: actor
      });
      if (!result.ok) { const failure = mapDatabaseError(result.data); return reply(res, failure.status, { ok: false, error: failure.code }); }
      return reply(res, 200, { ok: true, channel: result.data, secret });
    }

    if (req.method === 'POST') {
      const channelId = String(body.channelId || '');
      const action = String(body.action || '');
      if (!UUID.test(channelId)) return reply(res, 400, { ok: false, error: 'invalid_channel_id' });
      if (action !== 'verify' && action !== 'disable') return reply(res, 400, { ok: false, error: 'invalid_action' });
      const result = await rpc(context, 'platform_set_carrier_channel_state', { p_channel_id: channelId, p_state: action, p_actor: actor });
      if (!result.ok) { const failure = mapDatabaseError(result.data); return reply(res, failure.status, { ok: false, error: failure.code }); }
      return reply(res, 200, { ok: true, channel: result.data });
    }

    res.setHeader('Allow', 'GET, PUT, POST');
    return reply(res, 405, { ok: false, error: 'method_not_allowed' });
  } catch (_) {
    return reply(res, 502, { ok: false, error: 'carrier_channel_failed' });
  }
};
