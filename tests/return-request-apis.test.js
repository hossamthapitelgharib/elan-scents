// The Worker side of the return requests (the database rules are tested live in tests/return-requests.test.sql):
// the customer's door (api/customer-order-return.js) and the merchant's notice (api/merchant-return-decision.js).
// The database is a fake; the merchant's door is checked the same way as the other signed doors (tests/merchant-adapter.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { digest, TIMESTAMP_HEADER, SIGNATURE_HEADER, EVENT_HEADER } = require('../lib/store-webhook-signature');
const { STORE_ID_HEADER } = require('../lib/store-webhook-auth');
const { errorKey } = require('../lib/customer-rpc');
const { mapDatabaseError } = require('../lib/merchant-adapter');

const root = path.resolve(__dirname, '..');
const customerDoor = require(path.join(root, 'api', 'customer-order-return'));
const merchantDoor = require(path.join(root, 'api', 'merchant-return-decision'));
const USER = '45a6e52c-46c6-42e9-a730-9e5bec3dd201';
const ORDER = '0d3b6f0a-1d6e-4c41-9e0c-4f6c3d1b2a77';
const STORE_A = '11111111-1111-4111-8111-111111111111';
const STORE_B = '22222222-2222-4222-8222-222222222222';
const SECRET = 'unit-test-secret-a-0123';
const TRACKING = '12-20261205-ELAN-AFNAN-000123-0045';
const RETURN_NUMBER = '12-20261210-RET-AFNAN-000007-0003';
const savedFetch = global.fetch;
const savedEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].map((key) => [key, process.env[key]]));
test.after(() => {
  global.fetch = savedFetch;
  for (const [key, value] of Object.entries(savedEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
});

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
function recorder() {
  const out = { headers: {} };
  return { out, status(value) { out.status = value; return this; }, setHeader(key, value) { out.headers[key.toLowerCase()] = value; return this; }, json(body) { out.body = body; return this; }, end() { return this; } };
}
let ipCounter = 0;
const nextIp = () => { ipCounter += 1; return `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`; };

async function customerCall(body, rpcs = {}, { method = 'POST', session = true } = {}) {
  process.env.SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const calls = [];
  global.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/auth/v1/user') return json({ id: USER });
    if (url.pathname === '/rest/v1/profiles') return json([{ id: USER, role: 'customer' }]);
    const name = url.pathname.replace('/rest/v1/rpc/', '');
    const sent = options.body ? JSON.parse(options.body) : {};
    calls.push({ name, body: sent });
    if (!rpcs[name]) throw new Error(`unexpected rpc ${name}`);
    const answer = await rpcs[name](sent);
    return answer instanceof Response ? answer : json(answer);
  };
  const res = recorder();
  await customerDoor({ method, body, headers: session ? { authorization: 'Bearer test-token', 'x-forwarded-for': nextIp() } : { 'x-forwarded-for': nextIp() } }, res);
  return { res: res.out, calls };
}
const dbError = (message, status = 400) => json({ code: 'P0001', message }, status);

// ---------------------------------------------------------------- the customer's door
test('customer-order-return options: the customer\'s own order is asked about, the user comes from the session and not from the body', async () => {
  const answer = { trackingNumber: TRACKING, eligible: true, reason: null, deadline: '2026-12-30T10:00:00Z', lines: [{ platformOrderNumber: `${TRACKING}-1`, productName: 'عطر', sizeLabel: '100ml', orderedQuantity: 2, availableQuantity: 2 }] };
  const { res, calls } = await customerCall({ orderId: ORDER, action: 'options', userId: 'someone-else' }, { customer_return_options: () => answer });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, ...answer });
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(calls, [{ name: 'customer_return_options', body: { p_request_id: ORDER, p_user_id: USER } }]);
});

test('customer-order-return request: the whole order or chosen products, only the checked fields travel on and the retry key keeps a double tap one request', async () => {
  const view = { returnId: 'r1', returnNumber: RETURN_NUMBER, trackingNumber: TRACKING, scope: 'items', status: 'requested', lines: [{ platformOrderNumber: `${TRACKING}-2`, quantity: 1 }], duplicate: false };
  const { res, calls } = await customerCall({
    orderId: ORDER, action: 'request', scope: 'items', userId: 'someone-else', status: 'completed',
    lines: [{ platformOrderNumber: `${TRACKING}-2`, quantity: 1, amount: 99999 }], reason: 'لا يناسبني', idempotencyKey: 'return-key-0001'
  }, { request_order_return: () => view });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, ...view });
  assert.deepEqual(calls[0].body, { p_request_id: ORDER, p_user_id: USER, p_scope: 'items', p_lines: [{ platformOrderNumber: `${TRACKING}-2`, quantity: 1 }], p_reason: 'لا يناسبني', p_key: 'return-key-0001' });
  const whole = await customerCall({ orderId: ORDER, action: 'request', scope: 'whole_order', lines: [{ platformOrderNumber: 'x', quantity: 5 }] }, { request_order_return: () => view });
  assert.equal(whole.calls[0].body.p_lines, null, 'a whole-order request carries no lines: the database takes everything that is left');
  assert.equal(whole.calls[0].body.p_reason, null);
  assert.equal(whole.calls[0].body.p_key, null);
});

test('customer-order-return: what the customer typed wrong is a 400 before or after the database, what the order\'s state forbids is a 409, a stranger\'s order is a 404', async () => {
  const bad = async (body) => (await customerCall(body)).res;
  assert.deepEqual((await bad({ orderId: 'x', action: 'options' })).body, { ok: false, error: 'order_not_found' });
  assert.equal((await bad({ orderId: 'x', action: 'options' })).status, 400);
  assert.deepEqual((await bad({ orderId: ORDER, action: 'cancel' })).body, { ok: false, error: 'invalid_action' });
  assert.deepEqual((await bad({ orderId: ORDER, action: 'request', scope: 'half' })).body, { ok: false, error: 'invalid_return_scope' });
  assert.deepEqual((await bad({ orderId: ORDER, action: 'request', scope: 'items', lines: [] })).body, { ok: false, error: 'invalid_return_lines' });
  assert.deepEqual((await bad({ orderId: ORDER, action: 'request', scope: 'items' })).body, { ok: false, error: 'invalid_return_lines' });
  assert.deepEqual((await bad({ orderId: ORDER, action: 'request', scope: 'whole_order', reason: 'x'.repeat(501) })).body, { ok: false, error: 'reason_too_long' });
  const cases = [
    ['Order not found', 404, 'order_not_found'], ['Order is not delivered yet', 409, 'order_not_delivered'], ['Return window has ended', 409, 'return_window_ended'],
    ['Too many return requests', 409, 'too_many_returns'], ['Nothing is left to return', 409, 'nothing_to_return'], ['Return quantity exceeds what is left', 400, 'return_quantity_exceeds'],
    ['Invalid return lines', 400, 'invalid_return_lines'], ['Invalid retry key', 400, 'invalid_retry_key']
  ];
  for (const [message, status, error] of cases) {
    const { res } = await customerCall({ orderId: ORDER, action: 'request', scope: 'whole_order' }, { request_order_return: () => dbError(message) });
    assert.equal(res.status, status, message);
    assert.deepEqual(res.body, { ok: false, error }, message);
  }
  const down = await customerCall({ orderId: ORDER, action: 'request', scope: 'whole_order' }, { request_order_return: () => json({ message: 'boom' }, 500) });
  assert.equal(down.res.status, 502);
  assert.equal((await customerCall({ orderId: ORDER, action: 'options' }, {}, { method: 'GET' })).res.status, 405);
  assert.equal((await customerCall({ orderId: ORDER, action: 'options' }, {}, { session: false })).res.status, 401);
});

test('every return message of the database has its own key for the customer (none falls to the general failure)', () => {
  for (const [message, key] of [['Order is not delivered yet', 'order_not_delivered'], ['Return window has ended', 'return_window_ended'], ['Too many return requests', 'too_many_returns'],
    ['Nothing is left to return', 'nothing_to_return'], ['Return quantity exceeds what is left', 'return_quantity_exceeds'], ['Invalid return lines', 'invalid_return_lines'], ['Invalid return scope', 'invalid_return_scope']]) {
    assert.equal(errorKey({ message }), key, message);
  }
  // Each message the migration raises for the customer is spelled out in errorKey (found in the migration, so a new one added later fails here).
  const sql = fs.readFileSync(path.join(root, 'supabase/migrations/20261223193854_stage4_return_requests.sql'), 'utf8');
  const customerMessages = ['Order is not delivered yet', 'Return window has ended', 'Too many return requests', 'Nothing is left to return', 'Invalid return lines', 'Invalid return scope', 'Return quantity exceeds what is left', 'Reason is too long', 'Invalid retry key'];
  for (const message of customerMessages) { assert.ok(sql.includes(message), `${message} is raised by the migration`); assert.notEqual(errorKey({ message }), 'customer_action_failed', message); }
});

// ---------------------------------------------------------------- the merchant's door
function signedRequest({ body, eventId = 'return-evt-1', storeId = STORE_A } = {}) {
  const timestamp = Math.floor(Date.now() / 1000);
  const headers = { 'x-real-ip': nextIp(), [STORE_ID_HEADER]: storeId, 'x-store-webhook-secret': SECRET, [TIMESTAMP_HEADER]: String(timestamp), [EVENT_HEADER]: eventId };
  headers[SIGNATURE_HEADER] = digest(SECRET, String(timestamp), eventId, body);
  return { method: 'POST', headers, body };
}
function installMerchantDatabase(answer) {
  process.env.SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const calls = [];
  global.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const entry = { pathname: url.pathname, body: options.body ? JSON.parse(options.body) : null };
    calls.push(entry);
    if (url.pathname === '/rest/v1/store_integrations') return json([{ webhook_secret: SECRET, enabled: true }]);
    if (url.pathname.startsWith('/rest/v1/rpc/')) return answer ? answer(entry) : json({ returnNumber: RETURN_NUMBER, status: 'accepted', applied: true });
    throw new Error(`unexpected request to ${url.pathname}`);
  };
  return calls;
}
async function merchantCall(req) { const res = recorder(); await merchantDoor(req, res); return res.out; }

test('merchant-return-decision: a signed notice reaches merchant_return_decision for the merchant that authenticated, with only the listed fields and the signed event id', async () => {
  const calls = installMerchantDatabase();
  const out = await merchantCall(signedRequest({ body: { trackingNumber: TRACKING, returnNumber: RETURN_NUMBER, decision: 'reject', reason: 'خارج سياسة الاسترجاع', storeId: STORE_B, amount: 5, status: 'completed' }, eventId: 'return-evt-9' }));
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  const rpc = calls.filter((c) => c.pathname.startsWith('/rest/v1/rpc/'));
  assert.equal(rpc.length, 1);
  assert.equal(rpc[0].pathname, '/rest/v1/rpc/merchant_return_decision');
  assert.equal(rpc[0].body.p_store_id, STORE_A, 'the store that authenticated, not one written in the body');
  assert.deepEqual(Object.keys(rpc[0].body.p_payload).sort(), ['decision', 'eventId', 'reason', 'returnNumber', 'trackingNumber']);
  assert.equal(rpc[0].body.p_payload.eventId, 'return-evt-9');
});

test('merchant-return-decision: an unsigned or tampered notice never reaches the database; the database\'s refusals come back as plain codes', async () => {
  let calls = installMerchantDatabase();
  const body = { trackingNumber: TRACKING, returnNumber: RETURN_NUMBER, decision: 'accept' };
  const tampered = signedRequest({ body });
  tampered.body = { ...body, decision: 'complete' };
  assert.equal((await merchantCall(tampered)).status, 401);
  assert.equal(calls.filter((c) => c.pathname.startsWith('/rest/v1/rpc/')).length, 0);
  assert.equal((await merchantCall(signedRequest({ body: { returnNumber: RETURN_NUMBER, decision: 'accept' } }))).body.error, 'invalid_tracking_number');
  for (const [message, status, error] of [['Return request not found', 404, 'return_not_found'], ['Invalid return decision', 422, 'invalid_return_decision'],
    ['A reason is required to reject a return', 422, 'reason_required'], ['Return request is already decided', 409, 'return_already_decided'], ['Reason is too long', 422, 'reason_too_long'], ['Invalid event id', 422, 'invalid_event_id']]) {
    calls = installMerchantDatabase(() => dbError(message));
    const out = await merchantCall(signedRequest({ body }));
    assert.equal(out.status, status, message);
    assert.deepEqual(out.body, { ok: false, error }, message);
    assert.deepEqual(mapDatabaseError(400, JSON.stringify({ message })).body, { ok: false, error }, `${message} through the shared mapper`);
  }
});

test('both doors are registered for the Worker', () => {
  const registry = fs.readFileSync(path.join(root, 'cloudflare', 'api-registry.js'), 'utf8');
  assert.match(registry, /'customer-order-return': \(\) => require\('\.\.\/api\/customer-order-return\.js'\)/);
  assert.match(registry, /'merchant-return-decision': \(\) => require\('\.\.\/api\/merchant-return-decision\.js'\)/);
});
