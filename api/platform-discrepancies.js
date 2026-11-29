const { getContext, requireRoles } = require('./_auth');

/* Platform admin only: the cases the platform could not match (a payment that arrived for a cancelled order, a second payment, cash on delivery announced
   for a paid order...). Read only: a case is closed by the evidence rules of stage 3, never from here.
     GET /api/platform-discrepancies[?status=open|closed|all&limit=50&offset=0]    newest first
   Only the keys listed in DETAIL_KEYS leave the server from a case's detail. */

const DETAIL_KEYS = {
  provider: 40, providerTransactionId: 160, amount: null, currency: 8, outcome: 40, orderStatus: 40, paymentStatus: 40, subtotal: null, total: null
};
const KINDS = ['payment_after_cancel', 'payment_without_approval', 'payment_after_cod', 'cod_after_payment', 'cod_after_cancel', 'double_payment', 'payment_currency'];
const MAX_OFFSET = 100000;

function reply(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  return res.status(status).json(body);
}

function first(value) { return Array.isArray(value) ? value[0] : value; }

function integerQuery(value, fallback, min, max) {
  const raw = first(value);
  if (raw === undefined || raw === null || raw === '') return fallback;
  const number = Number(raw);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : null;
}

function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }

function detailView(detail) {
  const out = {};
  const source = isObject(detail) ? detail : {};
  for (const [key, max] of Object.entries(DETAIL_KEYS)) {
    const value = source[key];
    if (max === null) { const number = Number(value); if (value !== null && value !== undefined && value !== '' && Number.isFinite(number)) out[key] = number; }
    else if (typeof value === 'string') out[key] = value.slice(0, max);
  }
  return out;
}

function caseView(row) {
  const request = isObject(row.store_order_requests) ? row.store_order_requests : {};
  const store = isObject(row.stores) ? row.stores : {};
  return {
    id: row.id,
    kind: KINDS.includes(row.kind) ? row.kind : 'other',
    status: row.status === 'closed' ? 'closed' : 'open',
    openedAt: row.opened_at || null,
    closedAt: row.closed_at || null,
    requestId: row.request_id,
    trackingNumber: typeof request.tracking_number === 'string' ? request.tracking_number.slice(0, 120) : null,
    storeId: row.store_id,
    storeName: typeof store.name === 'string' ? store.name.slice(0, 200) : null,
    detail: detailView(row.detail)
  };
}

module.exports = async function platformDiscrepancies(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return reply(res, 405, { ok: false, error: 'method_not_allowed' }); }
  try {
    const context = requireRoles(await getContext(req), ['platform_admin']);
    if (context.error) return reply(res, context.status, { ok: false, error: context.error });
    const query = req.query || {};
    const status = first(query.status) || 'open';
    if (!['open', 'closed', 'all'].includes(status)) return reply(res, 400, { ok: false, error: 'invalid_status' });
    const limit = integerQuery(query.limit, 50, 1, 100);
    const offset = integerQuery(query.offset, 0, 0, MAX_OFFSET);
    if (limit === null || offset === null) return reply(res, 400, { ok: false, error: 'invalid_paging' });
    const filter = status === 'all' ? '' : `&status=eq.${status}`;
    const url = `${context.supabaseUrl}/rest/v1/order_discrepancies?select=id,kind,status,opened_at,closed_at,request_id,store_id,detail,store_order_requests(tracking_number),stores(name)`
      + `&order=opened_at.desc&limit=${limit}&offset=${offset}${filter}`;
    const response = await fetch(url, { headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, Prefer: 'count=exact' } });
    let rows = null;
    try { rows = await response.json(); } catch (_) { rows = null; }
    if (!response.ok || !Array.isArray(rows)) return reply(res, 502, { ok: false, error: 'discrepancies_unavailable' });
    const match = (response.headers.get('content-range') || '').match(/\/(\d+)$/);
    const total = match ? Number(match[1]) : rows.length;
    return reply(res, 200, { ok: true, total, hasMore: offset + rows.length < total, discrepancies: rows.map(caseView) });
  } catch (_) {
    return reply(res, 502, { ok: false, error: 'discrepancies_unavailable' });
  }
};
