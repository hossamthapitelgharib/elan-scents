const { getContext, requireRoles } = require('./_auth');

/* Platform admin only: the cases the platform could not match (a payment that arrived for a cancelled order, a second payment, cash on delivery announced
   for a paid order, a store notice that does not match, a carrier notice that contradicts the order...).
     GET  /api/platform-discrepancies[?status=open|closed|all&limit=50&offset=0]    newest first
     POST /api/platform-discrepancies   { id, reasonType, treatment, note, reference }   ask to close one case
   A case is never closed on the admin's word. The POST only records the admin's attempt and asks the database (close_order_discrepancy, service role only), which
   closes the case ONLY if it finds the matching evidence in its own records, evidence that arrived after the case was opened (stage 3, plan section 4). Every attempt,
   accepted or rejected, is kept in order_discrepancy_entries. A rejected attempt is a normal answer (200, accepted:false) with the reason as a code, not an error.
   Kinds whose evidence would be a provider's refund notice (the payment_* and cod_after_* kinds) have no rule: they stay open until such a notice exists, and the page
   offers no form for them. Only the keys listed in DETAIL_KEYS leave the server from a case's detail, and only plain values from the evidence the database found. */

const DETAIL_KEYS = {
  provider: 40, providerTransactionId: 160, amount: null, currency: 8, outcome: 40, orderStatus: 40, paymentStatus: 40, subtotal: null, total: null
};
/* Every kind the database can open (the check on order_discrepancies.kind), with the type of evidence that closes it: the same table as private.discrepancy_evidence_type
   (null = no rule yet). The database decides; this table only tells the page which form to offer. tests/platform-discrepancies.test.js compares it with the migration. */
const EVIDENCE_TYPES = {
  payment_after_cancel: null, payment_without_approval: null, payment_after_cod: null, cod_after_payment: null, cod_after_cancel: null, double_payment: null, payment_currency: null,
  payment_amount_mismatch: null,
  notice_mismatch: 'corrected_notice', merchant_numbers_missing: 'numbers_completed', notice_missing: 'notice_arrived',
  carrier_waybill_conflict: 'carrier_confirmed', delivery_unconfirmed: 'carrier_confirmed', cod_amount_missing: 'carrier_confirmed', cod_amount_mismatch: 'carrier_confirmed',
  carrier_after_cancel: 'carrier_returned', carrier_unpaid: 'payment_recorded'
};
const KINDS = Object.keys(EVIDENCE_TYPES);
const REASON_TYPES = ['corrected_notice', 'notice_arrived', 'numbers_completed', 'carrier_confirmed', 'carrier_returned', 'payment_recorded'];
const EVIDENCE_KEYS = { notificationId: 64, carrierNoticeId: 64, waybill: 160, deliveryVerifiedAt: 40, source: 60, collected: null, paymentStatus: 40, merchantOrderNumber: 160, merchantInvoiceNumber: 160 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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

/* What the database found, as plain values only (never an object the page could treat as markup). */
function evidenceView(evidence) {
  const out = {};
  const source = isObject(evidence) ? evidence : {};
  for (const [key, max] of Object.entries(EVIDENCE_KEYS)) {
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
    evidenceType: KINDS.includes(row.kind) ? EVIDENCE_TYPES[row.kind] : null,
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

/* The database's own words for why it did not close a case, as codes the page turns into sentences. */
function rejectionCode(text) {
  if (typeof text !== 'string') return 'not_closed';
  if (text.startsWith('No evidence rule is defined')) return 'no_evidence_rule';
  if (text.startsWith('This kind of discrepancy is closed only by evidence of type')) return 'wrong_evidence_type';
  if (text.startsWith('The database holds no evidence')) return 'no_evidence_found';
  return 'not_closed';
}

const CLOSE_FAILURES = {
  'Discrepancy not found': [404, 'discrepancy_not_found'],
  'Discrepancy is already closed': [409, 'already_closed'],
  'An actor is required': [400, 'actor_required'],
  'Invalid reason type': [400, 'invalid_reason_type'],
  'Invalid treatment': [400, 'invalid_treatment'],
  'Invalid note': [400, 'invalid_note'],
  'Invalid reference': [400, 'invalid_reference']
};

async function closeCase(req, res, context) {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const id = String(body.id || '');
  const reasonType = String(body.reasonType || '').trim();
  const treatment = String(body.treatment || '').trim();
  const note = String(body.note || '').trim();
  const reference = String(body.reference || '').trim();
  if (!UUID.test(id)) return reply(res, 400, { ok: false, error: 'invalid_id' });
  if (!REASON_TYPES.includes(reasonType)) return reply(res, 400, { ok: false, error: 'invalid_reason_type' });
  if (treatment.length < 3 || treatment.length > 200) return reply(res, 400, { ok: false, error: 'invalid_treatment' });
  if (note.length < 10 || note.length > 2000) return reply(res, 400, { ok: false, error: 'invalid_note' });
  if (reference.length < 1 || reference.length > 160) return reply(res, 400, { ok: false, error: 'invalid_reference' });
  const actor = context.user && UUID.test(String(context.user.id || '')) ? context.user.id : null;
  if (!actor) return reply(res, 400, { ok: false, error: 'actor_required' });
  const response = await fetch(`${context.supabaseUrl}/rest/v1/rpc/close_order_discrepancy`, {
    method: 'POST',
    headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_id: id, p_reason_type: reasonType, p_treatment: treatment, p_note: note, p_reference: reference, p_actor: actor })
  });
  let result = null;
  try { result = await response.json(); } catch (_) { result = null; }
  if (!response.ok) {
    const failure = CLOSE_FAILURES[result && typeof result.message === 'string' ? result.message : ''];
    if (failure) return reply(res, failure[0], { ok: false, error: failure[1] });
    return reply(res, 502, { ok: false, error: 'discrepancy_close_failed' });
  }
  if (!isObject(result) || typeof result.accepted !== 'boolean') return reply(res, 502, { ok: false, error: 'discrepancy_close_failed' });
  const out = { ok: true, accepted: result.accepted, id, evidence: evidenceView(result.evidence) };
  if (!result.accepted) {
    out.reason = rejectionCode(result.reason);
    if (out.reason === 'wrong_evidence_type') {
      const wanted = String(result.reason).split(' ').pop();
      if (REASON_TYPES.includes(wanted)) out.expected = wanted;
    }
  }
  return reply(res, 200, out);
}

module.exports = async function platformDiscrepancies(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return reply(res, 405, { ok: false, error: 'method_not_allowed' }); }
  try {
    const context = requireRoles(await getContext(req), ['platform_admin']);
    if (context.error) return reply(res, context.status, { ok: false, error: context.error });
    if (req.method === 'POST') return await closeCase(req, res, context);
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
    return reply(res, 502, { ok: false, error: req.method === 'POST' ? 'discrepancy_close_failed' : 'discrepancies_unavailable' });
  }
};
module.exports.EVIDENCE_TYPES = EVIDENCE_TYPES;
