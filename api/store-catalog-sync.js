const { storeIdFromRequest, authenticateStoreWebhook, storeFailureStatus, RATE_LIMIT } = require('../lib/store-webhook-auth');
const { verify: verifyWebhookSignature } = require('../lib/store-webhook-signature');
const { setRateLimitHeaders } = require('../lib/rate-limit');
const { prepareItems } = require('../lib/catalog-intake');

// A linked store keeps the platform's catalog up to date by itself: POST /api/store-catalog-sync
// (owner, 4 Dec 2026: the store is the ONLY controller of what the platform shows from its catalog; nothing is done by hand).
//
//   headers  x-store-id: <the store's uuid>   x-store-webhook-secret: <the store's own secret>   (same as the order webhooks, signed the same way)
//
//   { "items": [ ... ] }                      a changed product or a few: applied at once, outside any run, nothing is hidden;
//   { "action": "begin" }                     opens a SNAPSHOT run  -> { ok, run }
//   { "action": "items", "run": "<id>", "items": [ ... ] }   one part of the snapshot (at most 100 items per call; at most 25 of them with `words`)
//   { "action": "finish", "run": "<id>", "complete": true }  closes it: what the store did not send in a COMPLETE snapshot is hidden by itself
//                                                            (a perfume, a bundle or a waiting item), and comes back the moment the store sends it again.
//                                                            "complete": false closes a run that only carried changes: nothing is hidden.
//
// An item is the door's own shape (brand, name, size_ml, price, stock_quantity, gender, available, product_url, ...) and may carry `words`: the store's
// own words (title, description, tags, sections, images) from which the platform reads the picture, the description and the filters
// (notes, occasions, new, coming soon, offers). See lib/catalog-intake.js. A bad item is refused on its own, with its reason, and never stops the others.
// A snapshot that suddenly lacks more than 15% of what is live hides nothing the first time (it is applied when the next complete snapshot lacks the
// same), so a store that is broken for a moment cannot empty its catalog. Every call is for the authenticated store only: a store id written in the
// body is never used, and the database functions (service_role only) refuse a run that is not that store's.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROBLEMS = 100;
const OWN_VALIDATION_MESSAGE = /^(run_not_open|run_expired|p_items must be a JSON array of objects|at most 1000 items per call)$/;

function send(res, status, body) {
  res.status(status).setHeader('Content-Type', 'application/json').json(body);
}

async function rpc(auth, name, args) {
  const response = await fetch(`${auth.config.url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: auth.config.key, Authorization: `Bearer ${auth.config.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }
  return { response, raw, data };
}

// the answer for a database failure: a store's own mistake keeps its meaning, anything else is a 502 and stays in the server log
function failure(res, label, result) {
  const { response, raw, data } = result;
  if (response.status === 400 && data && data.code === '22023' && typeof data.message === 'string' && OWN_VALIDATION_MESSAGE.test(data.message)) {
    const code = data.message === 'run_not_open' || data.message === 'run_expired' ? 409 : 422;
    send(res, code, { ok: false, error: data.message.replace(/ /g, '_') });
    return;
  }
  send(res, storeFailureStatus(label, response.status, raw), { ok: false, error: 'catalog_sync_failed' });
}

module.exports = async function storeCatalogSync(req, res) {
  if (req.method === 'OPTIONS') {
    res.status(204).setHeader('Access-Control-Allow-Origin', '*').setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Store-Id, X-Store-Webhook-Secret, X-Webhook-Timestamp, X-Webhook-Id, X-Webhook-Signature').end();
    return;
  }
  if (req.method !== 'POST') {
    send(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }

  const storeId = storeIdFromRequest(req);
  if (!storeId) {
    send(res, 401, { ok: false, error: 'invalid_webhook_secret' });
    return;
  }
  const auth = await authenticateStoreWebhook(req, storeId);
  if (auth.denied) {
    if (auth.denied.retryAfter) setRateLimitHeaders(res, { retryAfter: auth.denied.retryAfter, remaining: 0 }, RATE_LIMIT.max);
    send(res, auth.denied.status, auth.denied.body);
    return;
  }
  if (process.env.STORE_WEBHOOK_SIGNATURE_REQUIRED !== '0') {
    const signed = verifyWebhookSignature(req, auth.webhookSecret);
    if (!signed.ok) {
      send(res, 401, { ok: false, error: signed.error });
      return;
    }
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const action = body.action === undefined ? 'items' : body.action;

  try {
    if (action === 'begin') {
      const result = await rpc(auth, 'catalog_sync_begin', { p_store_id: auth.storeId, p_data_source: 'store_catalog' });
      if (!result.response.ok) return failure(res, 'store-catalog-sync', result);
      send(res, 200, { ok: true, run: result.data });
      return;
    }

    if (action === 'items') {
      const run = body.run === undefined || body.run === null ? null : body.run;
      if (run !== null && !(typeof run === 'string' && UUID.test(run))) {
        send(res, 400, { ok: false, error: 'invalid_run' });
        return;
      }
      const prepared = prepareItems(body.items);
      if (prepared.error) {
        send(res, prepared.max ? 413 : 400, { ok: false, error: prepared.error, ...(prepared.max ? { max: prepared.max } : {}) });
        return;
      }
      if (!prepared.items.length) {
        send(res, 200, { ok: true, received: 0, placed: 0, waiting: 0, held: 0, rejected: 0, bundles: 0, problems: [] });
        return;
      }
      const result = await rpc(auth, 'catalog_sync_receive', { p_store_id: auth.storeId, p_run: run, p_items: prepared.items, p_data_source: 'store_catalog' });
      if (!result.response.ok) return failure(res, 'store-catalog-sync', result);
      const door = result.data || {};
      const problems = (Array.isArray(door.items) ? door.items : [])
        .filter((i) => i && i.status !== 'placed' && i.status !== 'bundle_published')
        .slice(0, MAX_PROBLEMS)
        .map((i) => ({ position: i.pos, status: i.status, ...(i.reason ? { reason: i.reason } : {}), ...(i.note ? { note: i.note } : {}) }));
      send(res, 200, {
        ok: true,
        run,
        received: door.received,
        placed: door.placed,
        waiting: door.waiting,
        held: door.held,
        rejected: door.rejected,
        bundles: (door.bundles_published || 0) + (door.bundles_review || 0) + (door.bundles_declined || 0),
        problems,
      });
      return;
    }

    if (action === 'finish') {
      if (!(typeof body.run === 'string' && UUID.test(body.run))) {
        send(res, 400, { ok: false, error: 'invalid_run' });
        return;
      }
      if (body.complete !== undefined && typeof body.complete !== 'boolean') {
        send(res, 400, { ok: false, error: 'complete_must_be_true_or_false' });
        return;
      }
      const result = await rpc(auth, 'catalog_sync_finish', { p_store_id: auth.storeId, p_run: body.run, p_complete: body.complete !== false });
      if (!result.response.ok) return failure(res, 'store-catalog-sync', result);
      const fin = result.data || {};
      send(res, 200, {
        ok: true,
        run: fin.run,
        status: fin.status,
        complete: fin.complete,
        staleCandidates: fin.stale_candidates,
        hidden: fin.stale_marked,
        waitingGone: fin.gone_waiting,
        ...(fin.note ? { note: fin.note } : {}),
      });
      return;
    }

    send(res, 400, { ok: false, error: 'unknown_action' });
  } catch (_) {
    send(res, 502, { ok: false, error: 'catalog_sync_processing_failed' });
  }
};
