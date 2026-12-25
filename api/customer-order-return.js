'use strict';

const { authenticateCustomer, callCustomerRpc, errorKey } = require('../lib/customer-rpc');
const { createLimiter, setRateLimitHeaders } = require('../lib/rate-limit');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const limiter = createLimiter({ max: 30, windowMs: 60 * 1000 });
/* What the customer typed wrong (a request that can never work as it is), against what the order's state does not allow (a conflict). */
const INVALID = new Set(['invalid_return_scope', 'invalid_return_lines', 'invalid_retry_key', 'reason_too_long', 'return_quantity_exceeds']);

function reply(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).setHeader('Content-Type', 'application/json').json(body);
}

/* POST /api/customer-order-return  { orderId, action: 'options' | 'request', scope?: 'whole_order' | 'items', lines?: [{ platformOrderNumber, quantity }], reason?, idempotencyKey? }
     options   whether this order can still be returned (delivered by the carrier, inside the store's return window, no commission claim yet, something left)
               and, if so, the products and the quantities that can be asked for
     request   the customer's return request, for the whole order or for chosen products. It gets its own number, goes to the store by itself and the
               platform's admin is told; the store accepts or refuses by its own policy and tells us (api/merchant-return-decision.js). Sending the same
               idempotencyKey again returns the same request. */
module.exports = async function customerOrderReturn(req, res) {
  if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method_not_allowed' });
  const context = await authenticateCustomer(req);
  if (context.error) return reply(res, context.status, { ok: false, error: context.error });
  const limit = limiter(context.user.id);
  if (!limit.allowed) { setRateLimitHeaders(res, limit, 30); return reply(res, 429, { ok: false, error: 'rate_limited' }); }
  const body = req.body || {};
  const orderId = String(body.orderId || '');
  if (!UUID.test(orderId)) return reply(res, 400, { ok: false, error: 'order_not_found' });
  const action = String(body.action || '');
  let name;
  let args;
  if (action === 'options') { name = 'customer_return_options'; args = { p_request_id: orderId, p_user_id: context.user.id }; }
  else if (action === 'request') {
    const scope = String(body.scope || '');
    if (!['whole_order', 'items'].includes(scope)) return reply(res, 400, { ok: false, error: 'invalid_return_scope' });
    let lines = null;
    if (scope === 'items') {
      if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > 100) return reply(res, 400, { ok: false, error: 'invalid_return_lines' });
      lines = body.lines.map((line) => ({ platformOrderNumber: String((line && line.platformOrderNumber) || '').slice(0, 120), quantity: line && line.quantity }));
    }
    const reason = body.reason == null ? null : String(body.reason);
    if (reason && reason.length > 500) return reply(res, 400, { ok: false, error: 'reason_too_long' });
    const key = body.idempotencyKey == null ? null : String(body.idempotencyKey).slice(0, 100);
    name = 'request_order_return';
    args = { p_request_id: orderId, p_user_id: context.user.id, p_scope: scope, p_lines: lines, p_reason: reason, p_key: key };
  } else return reply(res, 400, { ok: false, error: 'invalid_action' });
  const result = await callCustomerRpc(context, name, args);
  if (!result.ok) {
    const error = errorKey(result);
    if (result.status >= 400 && result.status < 500) return reply(res, error === 'order_not_found' ? 404 : INVALID.has(error) ? 400 : 409, { ok: false, error });
    return reply(res, 502, { ok: false, error });
  }
  return reply(res, 200, { ok: true, ...(result.data || {}) });
};
