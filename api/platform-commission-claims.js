/* The platform admin's door to the commission claims (stage 4 of the purchase flow, step 10): what every store owes, entering a store's payment, and the platform bank account the claims point to.
   Reading never changes anything. A payment is entered in two calls: the slip is uploaded (upload_evidence), then the database is asked to accept the payment
   (accept_payment) with exactly what the admin typed. The database decides: the amount must equal the sum of the chosen claims to the piastre, and the reference and the
   slip must never have been used. A refusal is a normal answer (200 with accepted:false and its reason), not an error, and the database has already written it down. */
const { getContext, requireRoles } = require('./_auth');
const { EVIDENCE_URL_TTL_SECONDS, storeEvidence, signEvidence } = require('../lib/payment-evidence');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUS_FILTERS = { open: 'in.(issued,overdue)', issued: 'eq.issued', overdue: 'eq.overdue', paid: 'eq.paid', all: null };
const DEBT_ROWS_MAX = 1000;
const CLAIM_FIELDS = 'id,store_id,claim_number,amount,rate,status,basis,due_at,send_count,last_send_outcome,payment_id,issued_at,stores(name),store_order_requests(tracking_number),commission_payments(method,reference,paid_on,evidence_id)';

const BANK_FIELDS_READ = 'id,bank_name,account_holder,account_number,iban,swift_code,branch,note,created_at';
// The newest row is the current platform bank account (the table keeps every earlier one); null when none was ever recorded.
const bankRow = row => (row ? { id: row.id, bankName: row.bank_name, accountHolder: row.account_holder || null, accountNumber: row.account_number || null, iban: row.iban || null, swiftCode: row.swift_code || null, branch: row.branch || null, note: row.note || null, since: row.created_at } : null);

function reply(res, status, body) { res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Type', 'application/json'); return res.status(status).json(body); }
const one = value => (Array.isArray(value) ? value[0] : value) || null;
const cents = value => Math.round(Number(value) * 100);
const money = total => (total / 100).toFixed(2);

function claimRow(row) {
  const payment = one(row.commission_payments);
  return {
    id: row.id, storeId: row.store_id, storeName: (one(row.stores) || {}).name || null, claimNumber: row.claim_number,
    trackingNumber: (one(row.store_order_requests) || {}).tracking_number || null, amount: row.amount, rate: row.rate, status: row.status, basis: row.basis,
    dueAt: row.due_at, issuedAt: row.issued_at, sendCount: row.send_count, lastSendOutcome: row.last_send_outcome,
    payment: payment ? { method: payment.method, reference: payment.reference, paidOn: payment.paid_on, evidenceId: payment.evidence_id } : null
  };
}

/* Per store: how many open claims, their sum, the part already past its date (a debt), and why the store is frozen if it is. */
function debtRows(open, freezes) {
  const byStore = new Map();
  for (const row of open) {
    const entry = byStore.get(row.store_id) || { storeId: row.store_id, storeName: (one(row.stores) || {}).name || null, claims: 0, cents: 0, overdueClaims: 0, overdueCents: 0, frozenFor: [] };
    entry.claims += 1; entry.cents += cents(row.amount);
    if (row.status === 'overdue') { entry.overdueClaims += 1; entry.overdueCents += cents(row.amount); }
    byStore.set(row.store_id, entry);
  }
  for (const freeze of freezes) {
    const entry = byStore.get(freeze.store_id);
    if (entry && !entry.frozenFor.includes(freeze.reason)) entry.frozenFor.push(freeze.reason);
  }
  return [...byStore.values()]
    .sort((a, b) => b.overdueCents - a.overdueCents || b.cents - a.cents || String(a.storeName).localeCompare(String(b.storeName)))
    .map(entry => ({ storeId: entry.storeId, storeName: entry.storeName, claims: entry.claims, amount: money(entry.cents), overdueClaims: entry.overdueClaims, overdueAmount: money(entry.overdueCents), frozenFor: entry.frozenFor }));
}

function paging(query) {
  const limit = query.get('limit') === null ? 50 : Number(query.get('limit'));
  const offset = query.get('offset') === null ? 0 : Number(query.get('offset'));
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 100000) return null;
  return { limit, offset };
}

async function readClaims(context, req, res) {
  const headers = { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}` };
  const base = `${context.supabaseUrl}/rest/v1/`;
  const query = new URL(req.url || '/api/platform-commission-claims', 'http://localhost').searchParams;
  const status = query.get('status') === null ? 'open' : query.get('status');
  if (!Object.prototype.hasOwnProperty.call(STATUS_FILTERS, status)) return reply(res, 400, { ok: false, error: 'invalid_claim_status' });
  const storeId = query.get('storeId');
  if (storeId !== null && !UUID.test(storeId)) return reply(res, 400, { ok: false, error: 'invalid_store_id' });
  const page = paging(query);
  if (!page) return reply(res, 400, { ok: false, error: 'invalid_paging' });

  const list = new URLSearchParams({ select: CLAIM_FIELDS, order: 'issued_at.desc,id.desc', limit: String(page.limit + 1), offset: String(page.offset) });
  if (STATUS_FILTERS[status]) list.set('status', STATUS_FILTERS[status]);
  if (storeId) list.set('store_id', `eq.${storeId}`);
  const requests = [fetch(`${base}commission_claims?${list}`, { headers })];
  const withDebts = page.offset === 0 && !storeId;
  if (withDebts) {
    requests.push(fetch(`${base}commission_claims?${new URLSearchParams({ select: 'store_id,amount,status,stores(name)', status: STATUS_FILTERS.open, order: 'issued_at.asc,id.asc', limit: String(DEBT_ROWS_MAX + 1) })}`, { headers }));
    requests.push(fetch(`${base}store_freezes?${new URLSearchParams({ select: 'store_id,reason', lifted_at: 'is.null', limit: '1000' })}`, { headers }));
    requests.push(fetch(`${base}platform_bank_accounts?${new URLSearchParams({ select: BANK_FIELDS_READ, order: 'created_at.desc,id.desc', limit: '1' })}`, { headers }));
  }
  const responses = await Promise.all(requests);
  const bodies = await Promise.all(responses.map(response => response.json().catch(() => null)));
  if (responses.some(response => !response.ok) || bodies.some(body => !Array.isArray(body))) return reply(res, 502, { ok: false, error: 'commission_claims_unavailable' });
  const rows = bodies[0];
  const out = { ok: true, claims: rows.slice(0, page.limit).map(claimRow), limit: page.limit, offset: page.offset, hasMore: rows.length > page.limit };
  if (withDebts) {
    const truncated = bodies[1].length > DEBT_ROWS_MAX;
    out.debts = debtRows(bodies[1].slice(0, DEBT_ROWS_MAX), bodies[2]);
    out.debtsTruncated = truncated;
    out.bankAccount = bankRow(bodies[3][0]);
  }
  return reply(res, 200, out);
}

async function storeExists(context, storeId) {
  const response = await fetch(`${context.supabaseUrl}/rest/v1/stores?select=id&id=eq.${storeId}&limit=1`, { headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}` } });
  const rows = response.ok ? await response.json().catch(() => null) : null;
  return Array.isArray(rows) && rows.length === 1;
}

async function acceptPayment(context, body, actor, res) {
  const storeId = String(body.storeId || '');
  if (!UUID.test(storeId)) return reply(res, 400, { ok: false, error: 'invalid_store_id' });
  const claimIds = body.claimIds;
  if (!Array.isArray(claimIds) || claimIds.length < 1 || claimIds.length > 50 || !claimIds.every(id => typeof id === 'string' && UUID.test(id))) return reply(res, 400, { ok: false, error: 'invalid_claim_ids' });
  const amount = typeof body.amount === 'string' ? body.amount.trim() : '';
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) return reply(res, 400, { ok: false, error: 'invalid_amount' });
  const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
  if (!reference || reference.length > 160) return reply(res, 400, { ok: false, error: 'payment_reference_required' });
  if (typeof body.method !== 'string' || !body.method.trim() || body.method.length > 40) return reply(res, 400, { ok: false, error: 'invalid_payment_method' });
  if (typeof body.paidOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.paidOn) || Number.isNaN(Date.parse(`${body.paidOn}T00:00:00Z`))) return reply(res, 400, { ok: false, error: 'invalid_paid_on' });
  if (typeof body.evidenceId !== 'string' || !UUID.test(body.evidenceId)) return reply(res, 400, { ok: false, error: 'invalid_evidence_id' });
  const response = await fetch(`${context.supabaseUrl}/rest/v1/rpc/platform_accept_claim_payment`, {
    method: 'POST',
    headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_store_id: storeId, p_claim_ids: claimIds, p_amount: amount, p_reference: reference, p_method: body.method.trim(), p_paid_on: body.paidOn, p_evidence_id: body.evidenceId, p_actor: actor })
  });
  let result = null; try { result = await response.json(); } catch (_) { result = null; }
  if (!response.ok) {
    const message = result && typeof result.message === 'string' ? result.message : '';
    if (/store not found/i.test(message)) return reply(res, 404, { ok: false, error: 'store_not_found' });
    if (/actor is required/i.test(message)) return reply(res, 403, { ok: false, error: 'actor_required' });
    return reply(res, 502, { ok: false, error: 'commission_payment_failed' });
  }
  if (!result || typeof result !== 'object' || typeof result.accepted !== 'boolean') return reply(res, 502, { ok: false, error: 'commission_payment_failed' });
  return reply(res, 200, { ok: true, ...result });
}

const BANK_FIELDS = { bankName: ['p_bank_name', 120], accountHolder: ['p_account_holder', 160], accountNumber: ['p_account_number', 64], iban: ['p_iban', 64], swiftCode: ['p_swift_code', 16], branch: ['p_branch', 120], note: ['p_note', 300] };

/* The platform's own bank account, the one every claim tells the merchant to pay into. It is only ever typed here by the admin and kept by the database (an append-only
   history; the newest is the current one), never written in code or files. Without a recorded account no claim is issued, so the page asks for it first. */
async function setBankAccount(context, body, actor, res) {
  const params = { p_actor: actor };
  for (const [key, [param, max]] of Object.entries(BANK_FIELDS)) {
    const value = body[key];
    if (value === undefined || value === null) { params[param] = null; continue; }
    if (typeof value !== 'string' || value.trim().length > max) return reply(res, 400, { ok: false, error: 'invalid_bank_account' });
    params[param] = value.trim() || null;
  }
  if (!params.p_bank_name || (!params.p_account_number && !params.p_iban)) return reply(res, 400, { ok: false, error: 'invalid_bank_account' });
  const response = await fetch(`${context.supabaseUrl}/rest/v1/rpc/platform_set_bank_account`, {
    method: 'POST',
    headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  let result = null; try { result = await response.json(); } catch (_) { result = null; }
  if (!response.ok) {
    const message = result && typeof result.message === 'string' ? result.message : '';
    if (/invalid bank account/i.test(message)) return reply(res, 400, { ok: false, error: 'invalid_bank_account' });
    return reply(res, 502, { ok: false, error: 'bank_account_failed' });
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) return reply(res, 502, { ok: false, error: 'bank_account_failed' });
  return reply(res, 200, { ok: true, bankAccount: result });
}

module.exports = async function platformCommissionClaims(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return reply(res, 405, { ok: false, error: 'method_not_allowed' });
  try {
    const context = requireRoles(await getContext(req), ['platform_admin']);
    if (context.error) return reply(res, context.status, { ok: false, error: context.error });
    if (req.method === 'GET') return await readClaims(context, req, res);

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const action = typeof body.action === 'string' ? body.action : '';
    // The payment is written under the admin's own name. The temporary access-key entry has no account, so it can read but not record a payment.
    const actor = UUID.test(String(context.user && context.user.id || '')) ? context.user.id : null;

    if (action === 'upload_evidence') {
      const storeId = String(body.storeId || '');
      if (!UUID.test(storeId)) return reply(res, 400, { ok: false, error: 'invalid_store_id' });
      if (!actor) return reply(res, 403, { ok: false, error: 'actor_required' });
      if (!(await storeExists(context, storeId))) return reply(res, 404, { ok: false, error: 'store_not_found' });
      const stored = await storeEvidence(context, storeId, actor, body.file);
      if (stored.error) return reply(res, stored.error === 'evidence_file_too_large' ? 413 : ['evidence_upload_failed', 'evidence_record_failed'].includes(stored.error) ? 502 : 400, { ok: false, error: stored.error });
      return reply(res, 200, { ok: true, evidence: { id: stored.record.id, name: stored.record.name, type: stored.record.type, size: stored.record.size } });
    }

    if (action === 'accept_payment') {
      if (!actor) return reply(res, 403, { ok: false, error: 'actor_required' });
      return await acceptPayment(context, body, actor, res);
    }

    if (action === 'set_bank_account') {
      if (!actor) return reply(res, 403, { ok: false, error: 'actor_required' });
      return await setBankAccount(context, body, actor, res);
    }

    if (action === 'sign_evidence') {
      const evidenceId = String(body.evidenceId || '');
      if (!UUID.test(evidenceId)) return reply(res, 400, { ok: false, error: 'invalid_evidence_id' });
      const response = await fetch(`${context.supabaseUrl}/rest/v1/commission_payment_evidence?select=id,storage_path,original_filename&id=eq.${evidenceId}&limit=1`, { headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}` } });
      const rows = response.ok ? await response.json().catch(() => null) : null;
      if (!Array.isArray(rows) || !rows[0]) return reply(res, 404, { ok: false, error: 'evidence_not_found' });
      const url = await signEvidence(context, rows[0].storage_path);
      if (!url) return reply(res, 502, { ok: false, error: 'evidence_sign_failed' });
      return reply(res, 200, { ok: true, url, expiresIn: EVIDENCE_URL_TTL_SECONDS, evidence: { id: rows[0].id, name: rows[0].original_filename } });
    }

    return reply(res, 400, { ok: false, error: 'invalid_claim_action' });
  } catch (_) { return reply(res, 502, { ok: false, error: 'commission_claims_failed' }); }
};
