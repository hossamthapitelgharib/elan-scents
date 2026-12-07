const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const handler = require(path.join(__dirname, '..', 'api', 'platform-discrepancies'));
const adminId = '45a6e52c-46c6-42e9-a730-9e5bec3dd201';
const savedEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].map(key => [key, process.env[key]]));
const savedFetch = global.fetch;
test.after(() => {
  global.fetch = savedFetch;
  for (const [key, value] of Object.entries(savedEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
});
function response(data, status = 200, extra = {}) { return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...extra } }); }
function recorder() {
  const out = { headers: {} };
  return { out, status(value) { out.status = value; return this; }, setHeader(key, value) { out.headers[key] = value; return this; }, json(body) { out.body = body; return this; } };
}
async function run(role, query = {}, method = 'GET', cases = response([], 200, { 'content-range': '0-0/0' }), body = undefined, rpc = response({ accepted: true, evidence: {} })) {
  process.env.SUPABASE_URL = 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const requests = [];
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url)); requests.push({ url: parsed, options });
    if (parsed.pathname === '/auth/v1/user') return response({ id: adminId });
    if (parsed.pathname === '/rest/v1/profiles') return response([{ id: adminId, role }]);
    if (parsed.pathname === '/rest/v1/order_discrepancies') return cases;
    if (parsed.pathname === '/rest/v1/rpc/close_order_discrepancy') return rpc;
    throw new Error(`unexpected ${parsed.pathname}`);
  };
  const res = recorder();
  await handler({ method, query, body, headers: { authorization: 'Bearer token' } }, res);
  return { res: res.out, requests };
}

test('only a platform administrator reads the discrepancy cases', async () => {
  for (const role of ['customer', 'store_admin']) {
    const { res, requests } = await run(role);
    assert.equal(res.status, 403);
    assert.equal(requests.some(request => request.url.pathname === '/rest/v1/order_discrepancies'), false);
  }
});

test('only GET lists and POST closes; anything else is refused, and bad filters and paging are rejected', async () => {
  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    const refused = await run('platform_admin', {}, method);
    assert.equal(refused.res.status, 405);
    assert.equal(refused.res.headers.Allow, 'GET, POST');
  }
  assert.equal((await run('platform_admin', { status: 'weird' })).res.status, 400);
  assert.equal((await run('platform_admin', { limit: '0' })).res.status, 400);
  assert.equal((await run('platform_admin', { limit: '101' })).res.status, 400);
  assert.equal((await run('platform_admin', { offset: '-1' })).res.status, 400);
});

test('open cases are the default and only whitelisted detail keys leave the server', async () => {
  const row = {
    id: 'c1', kind: 'payment_after_cancel', status: 'open', opened_at: '2026-11-29T10:00:00Z', closed_at: null, request_id: 'r1', store_id: 's1',
    detail: { provider: 'paymob', providerTransactionId: 'T-1', amount: '250.5', currency: 'EGP', outcome: 'late_after_cancel', orderStatus: 'cancelled', paymentStatus: 'not_started',
              subtotal: 240, eventId: 'internal', secret: 'do-not-leak', verification_key: 'do-not-leak' },
    store_order_requests: { tracking_number: 'ELN-20261129-000001' }, stores: { name: 'متجر تجريبي' }
  };
  const { res, requests } = await run('platform_admin', {}, 'GET', response([row], 200, { 'content-range': '0-0/7' }));
  assert.equal(res.status, 200);
  const url = requests.find(request => request.url.pathname === '/rest/v1/order_discrepancies').url;
  assert.equal(url.searchParams.get('status'), 'eq.open');
  assert.equal(url.searchParams.get('limit'), '50');
  assert.equal(res.body.total, 7);
  assert.equal(res.body.hasMore, true);
  const view = res.body.discrepancies[0];
  assert.equal(view.trackingNumber, 'ELN-20261129-000001');
  assert.equal(view.storeName, 'متجر تجريبي');
  assert.equal(view.kind, 'payment_after_cancel');
  assert.deepEqual(view.detail, { provider: 'paymob', providerTransactionId: 'T-1', amount: 250.5, currency: 'EGP', outcome: 'late_after_cancel', orderStatus: 'cancelled', paymentStatus: 'not_started', subtotal: 240 });
  assert.equal(JSON.stringify(res.body).includes('do-not-leak'), false);
});

test('"all" removes the status filter and a database failure is a plain 502', async () => {
  const all = await run('platform_admin', { status: 'all' });
  assert.equal(all.requests.find(request => request.url.pathname === '/rest/v1/order_discrepancies').url.searchParams.has('status'), false);
  const failed = await run('platform_admin', {}, 'GET', response({ message: 'boom' }, 500));
  assert.equal(failed.res.status, 502);
  assert.equal(failed.res.body.error, 'discrepancies_unavailable');
});

/* Closing a case. The page only asks: the database closes a case when it finds the evidence in its own records, so what these tests pin is what is sent, who is
   named, which refusals are plain answers and which are errors, and that nothing about a case can be closed by anyone but a platform administrator. */
const caseId = '8c1f3c52-6c1b-4e0e-9d0a-5a7a3a1f2b10';
const closing = (extra = {}) => ({ id: caseId, reasonType: 'corrected_notice', treatment: 'طلبنا إشعارًا مصحَّحًا', note: 'اتصلنا بالمتجر وأرسل إشعارًا جديدًا', reference: 'TICKET-1', ...extra });
const rpcCall = requests => requests.find(request => request.url.pathname === '/rest/v1/rpc/close_order_discrepancy');

test('only a platform administrator can ask to close a case, and nothing reaches the database for anyone else', async () => {
  for (const role of ['customer', 'store_admin']) {
    const { res, requests } = await run(role, {}, 'POST', undefined, closing());
    assert.equal(res.status, 403);
    assert.equal(rpcCall(requests), undefined);
  }
});

test('every field is checked before the database is asked', async () => {
  const bad = {
    invalid_id: { id: 'not-a-uuid' }, invalid_reason_type: { reasonType: 'my_word' }, invalid_treatment: { treatment: 'ab' }, invalid_note: { note: 'قصير' }, invalid_reference: { reference: '   ' }
  };
  for (const [error, change] of Object.entries(bad)) {
    const { res, requests } = await run('platform_admin', {}, 'POST', undefined, closing(change));
    assert.equal(res.status, 400, error);
    assert.equal(res.body.error, error);
    assert.equal(rpcCall(requests), undefined, `${error}: nothing sent`);
  }
  assert.equal((await run('platform_admin', {}, 'POST', undefined, closing({ note: 'x'.repeat(2001) }))).res.body.error, 'invalid_note');
  assert.equal((await run('platform_admin', {}, 'POST', undefined, closing({ treatment: 'x'.repeat(201) }))).res.body.error, 'invalid_treatment');
  assert.equal((await run('platform_admin', {}, 'POST', undefined, closing({ reference: 'x'.repeat(161) }))).res.body.error, 'invalid_reference');
  assert.equal((await run('platform_admin', {}, 'POST', undefined, undefined)).res.status, 400, 'no body is a plain 400');
  assert.equal((await run('platform_admin', {}, 'POST', undefined, [closing()])).res.status, 400, 'an array is not a body');
});

test('the database is asked with the signed-in administrator as the actor, the service key, and trimmed text', async () => {
  const { res, requests } = await run('platform_admin', {}, 'POST', undefined, closing({ treatment: '  طلبنا إشعارًا  ', reference: ' TICKET-1 ', actor: 'someone-else', p_actor: 'someone-else' }));
  assert.equal(res.status, 200);
  const call = rpcCall(requests);
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers.apikey, 'service-key');
  assert.deepEqual(JSON.parse(call.options.body), { p_id: caseId, p_reason_type: 'corrected_notice', p_treatment: 'طلبنا إشعارًا', p_note: 'اتصلنا بالمتجر وأرسل إشعارًا جديدًا', p_reference: 'TICKET-1', p_actor: adminId });
});

test('an accepted closing returns only plain evidence values, and a body the database could not have made is a 502', async () => {
  const evidence = { notificationId: 'n-1', merchantOrderNumber: 'M-1', collected: '1250.5', deliveryVerifiedAt: '2026-12-07T10:00:00Z', nested: { secret: 'do-not-leak' }, apikey: 'do-not-leak', waybill: { x: 1 } };
  const { res } = await run('platform_admin', {}, 'POST', undefined, closing(), response({ accepted: true, discrepancyId: caseId, entryId: 'e-1', reason: null, evidence }));
  assert.equal(res.status, 200);
  assert.equal(res.body.accepted, true);
  assert.equal(res.body.id, caseId);
  assert.deepEqual(res.body.evidence, { notificationId: 'n-1', merchantOrderNumber: 'M-1', collected: 1250.5, deliveryVerifiedAt: '2026-12-07T10:00:00Z' });
  assert.equal(JSON.stringify(res.body).includes('do-not-leak'), false);
  assert.equal(res.body.reason, undefined);
  assert.equal((await run('platform_admin', {}, 'POST', undefined, closing(), response({ message: 'x' }, 200))).res.status, 502);
  assert.equal((await run('platform_admin', {}, 'POST', undefined, closing(), response([]))).res.status, 502);
});

test('a refusal by the database is a normal answer with a code, never an error and never "accepted"', async () => {
  const refuse = async reason => (await run('platform_admin', {}, 'POST', undefined, closing(), response({ accepted: false, discrepancyId: caseId, entryId: 'e-2', reason, evidence: {} }))).res;
  for (const [text, code] of [
    ['No evidence rule is defined for this kind of discrepancy yet', 'no_evidence_rule'],
    ['The database holds no evidence of that type for this order', 'no_evidence_found'],
    ['something the database may say one day', 'not_closed']
  ]) {
    const res = await refuse(text);
    assert.equal(res.status, 200, code);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.accepted, false);
    assert.equal(res.body.reason, code);
  }
  const wrong = await refuse('This kind of discrepancy is closed only by evidence of type carrier_confirmed');
  assert.equal(wrong.body.reason, 'wrong_evidence_type');
  assert.equal(wrong.body.expected, 'carrier_confirmed');
  const hostile = await refuse('This kind of discrepancy is closed only by evidence of type <script>');
  assert.equal(hostile.body.expected, undefined, 'only a known evidence type is ever echoed');
});

test('the database\'s errors become the status the page can act on', async () => {
  const fail = async message => (await run('platform_admin', {}, 'POST', undefined, closing(), response({ code: 'P0001', message }, 400))).res;
  for (const [message, status, error] of [
    ['Discrepancy not found', 404, 'discrepancy_not_found'], ['Discrepancy is already closed', 409, 'already_closed'], ['An actor is required', 400, 'actor_required'],
    ['Invalid reason type', 400, 'invalid_reason_type'], ['Invalid note', 400, 'invalid_note'], ['permission denied for function', 502, 'discrepancy_close_failed']
  ]) {
    const res = await fail(message);
    assert.equal(res.status, status, message);
    assert.equal(res.body.error, error, message);
  }
  assert.equal((await run('platform_admin', {}, 'POST', undefined, closing(), response('not json', 500))).res.status, 502);
  global.fetch = async url => { if (String(url).includes('/auth/v1/user')) return response({ id: adminId }); if (String(url).includes('/rest/v1/profiles')) return response([{ id: adminId, role: 'platform_admin' }]); throw new Error('network down'); };
  const res = recorder();
  await handler({ method: 'POST', query: {}, body: closing(), headers: { authorization: 'Bearer token' } }, res);
  assert.equal(res.out.status, 502);
  assert.equal(res.out.body.error, 'discrepancy_close_failed', 'a dropped connection while closing is a close failure, not a listing failure');
});

test('the kinds and the evidence each needs are the database\'s own, so the page never offers a form the database would refuse', () => {
  const fs = require('node:fs');
  const dir = path.join(__dirname, '..', 'supabase', 'migrations');
  let kinds = null; let evidenceSql = null; let reasonTypes = null;
  for (const file of fs.readdirSync(dir).sort()) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const check = sql.match(/order_discrepancies_kind_check\s+check\s*\(kind in \(([^)]*)\)\)/i);
    if (check) kinds = [...check[1].matchAll(/'([a-z_]+)'/g)].map(match => match[1]);
    const evidence = sql.match(/function private\.discrepancy_evidence_type\(p_kind text\)[\s\S]*?end;\s*\$\$;/i);
    if (evidence) evidenceSql = evidence[0];
    const types = sql.match(/v_type not in \(([^)]*)\)/);
    if (types) reasonTypes = [...types[1].matchAll(/'([a-z_]+)'/g)].map(match => match[1]);
  }
  assert.ok(kinds && evidenceSql && reasonTypes, 'the three definitions are found in the migrations');
  const mapping = Object.fromEntries([...evidenceSql.matchAll(/when '([a-z_]+)' then '([a-z_]+)'/g)].map(match => [match[1], match[2]]));
  const { EVIDENCE_TYPES } = handler;
  assert.deepEqual(Object.keys(EVIDENCE_TYPES).sort(), [...kinds].sort(), 'every kind the database accepts is known here, and no other');
  for (const kind of kinds) assert.equal(EVIDENCE_TYPES[kind], mapping[kind] || null, `${kind}: same evidence type as the database`);
  const accepted = new Set(Object.values(EVIDENCE_TYPES).filter(Boolean));
  for (const type of accepted) assert.ok(reasonTypes.includes(type), `${type} is a reason type the database accepts`);
});

test('a listed case carries the evidence type that closes it, and a kind it does not know has none', async () => {
  const row = (kind, status = 'open') => ({ id: 'c', kind, status, opened_at: '2026-12-01T10:00:00Z', closed_at: null, request_id: 'r', store_id: 's', detail: {}, store_order_requests: { tracking_number: 'T' }, stores: { name: 'م' } });
  const { res } = await run('platform_admin', {}, 'GET', response([row('notice_missing'), row('carrier_unpaid'), row('payment_after_cancel'), row('payment_amount_mismatch'), row('from_the_future')], 200, { 'content-range': '0-4/5' }));
  assert.deepEqual(res.body.discrepancies.map(item => [item.kind, item.evidenceType]), [
    ['notice_missing', 'notice_arrived'], ['carrier_unpaid', 'payment_recorded'], ['payment_after_cancel', null], ['payment_amount_mismatch', null], ['other', null]
  ]);
});
