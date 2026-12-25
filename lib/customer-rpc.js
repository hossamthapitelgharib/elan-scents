'use strict';

const { getContext, requireRoles } = require('../api/_auth');

const CUSTOMER_ROLES = ['customer', 'store_admin', 'platform_admin'];

function jsonError(response) {
  return response.json().catch(() => ({})).then((body) => ({
    status: response.status,
    code: body && body.code,
    message: body && body.message
  }));
}

async function callCustomerRpc(context, name, body) {
  const response = await fetch(`${context.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: context.serviceRoleKey,
      Authorization: `Bearer ${context.serviceRoleKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (response.ok) return { ok: true, status: response.status, data: await response.json().catch(() => null) };
  return { ok: false, ...(await jsonError(response)) };
}

function errorKey(result) {
  const text = `${result.code || ''} ${result.message || ''}`;
  if (/Authentication required|JWT|token/i.test(text)) return 'unauthorized';
  if (/Order not found/i.test(text)) return 'order_not_found';
  if (/no longer waiting/i.test(text)) return 'order_not_waiting';
  if (/Order is not delivered yet/i.test(text)) return 'order_not_delivered';
  if (/Return window has ended/i.test(text)) return 'return_window_ended';
  if (/Too many return requests/i.test(text)) return 'too_many_returns';
  if (/Nothing is left to return/i.test(text)) return 'nothing_to_return';
  if (/Return quantity exceeds what is left/i.test(text)) return 'return_quantity_exceeds';
  if (/Invalid return lines/i.test(text)) return 'invalid_return_lines';
  if (/Invalid return scope/i.test(text)) return 'invalid_return_scope';
  if (/Store is not connected/i.test(text)) return 'store_not_connected';
  if (/Order page expired/i.test(text)) return 'order_page_expired';
  if (/Order has no (open )?payment window/i.test(text)) return 'window_unavailable';
  if (/Invalid outcome/i.test(text)) return 'invalid_outcome';
  if (/Reason is too long/i.test(text)) return 'reason_too_long';
  if (/Customer purchase confirmation is retired/i.test(text)) return 'purchase_confirmation_retired';
  if (/Account details are incomplete/i.test(text)) return 'account_incomplete';
  if (/Account has no customer number/i.test(text)) return 'no_customer_number';
  if (/Cart is empty for this store/i.test(text)) return 'cart_empty';
  if (/Only EGP orders/i.test(text)) return 'currency_not_supported';
  if (/Customer details are required/i.test(text)) return 'customer_details_required';
  if (/Customer details are too long/i.test(text)) return 'customer_details_too_long';
  if (/Invalid retry key/i.test(text)) return 'invalid_retry_key';
  if (/Too many orders/i.test(text)) return 'order_rate_limited';
  if (/Price changed/i.test(text)) return 'price_changed';
  if (/stock|unavailable/i.test(text)) return 'stock_unavailable';
  if (/Subtotal mismatch/i.test(text)) return 'subtotal_mismatch';
  if (/Invalid order item|Order items are required|Invalid or inactive store|Mixed currencies/i.test(text)) return 'invalid_order';
  if (/Cart items must be an array|cart holds at most 100 lines/i.test(text)) return 'invalid_cart';
  return 'customer_action_failed';
}

async function authenticateCustomer(req) {
  return requireRoles(await getContext(req), CUSTOMER_ROLES);
}

module.exports = { authenticateCustomer, callCustomerRpc, errorKey };
