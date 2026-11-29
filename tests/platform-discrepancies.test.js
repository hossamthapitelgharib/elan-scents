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
async function run(role, query = {}, method = 'GET', cases = response([], 200, { 'content-range': '0-0/0' })) {
  process.env.SUPABASE_URL = 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const requests = [];
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url)); requests.push({ url: parsed, options });
    if (parsed.pathname === '/auth/v1/user') return response({ id: adminId });
    if (parsed.pathname === '/rest/v1/profiles') return response([{ id: adminId, role }]);
    if (parsed.pathname === '/rest/v1/order_discrepancies') return cases;
    throw new Error(`unexpected ${parsed.pathname}`);
  };
  const res = recorder();
  await handler({ method, query, headers: { authorization: 'Bearer token' } }, res);
  return { res: res.out, requests };
}

test('only a platform administrator reads the discrepancy cases', async () => {
  for (const role of ['customer', 'store_admin']) {
    const { res, requests } = await run(role);
    assert.equal(res.status, 403);
    assert.equal(requests.some(request => request.url.pathname === '/rest/v1/order_discrepancies'), false);
  }
});

test('the list is read only and rejects bad filters and paging', async () => {
  assert.equal((await run('platform_admin', {}, 'POST')).res.status, 405);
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
