const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const handler = require(path.join(__dirname, '..', 'api', 'platform-payment-channels'));
const adminId = '45a6e52c-46c6-42e9-a730-9e5bec3dd201';
const storeId = 'f6ab1d8d-1087-4112-8976-1210d1ec8c55';
const channelId = '0a8f6c0e-5a1e-4a0e-9b44-3b2f1f0c1d11';
const SECRET = 'unit-test-merchant-hmac-secret-0001';
const savedEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].map(key => [key, process.env[key]]));
const savedFetch = global.fetch;
test.after(() => {
  global.fetch = savedFetch;
  for (const [key, value] of Object.entries(savedEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
});
function response(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }); }
function recorder() {
  const out = { headers: {} };
  return { out, status(value) { out.status = value; return this; }, setHeader(key, value) { out.headers[key] = value; return this; }, json(body) { out.body = body; return this; } };
}
async function run(role, method, input = {}, { rpc = response({ id: channelId, status: 'pending_test' }), channels, log } = {}) {
  process.env.SUPABASE_URL = 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const requests = [];
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url)); requests.push({ url: parsed, options });
    if (parsed.pathname === '/auth/v1/user') return response({ id: adminId });
    if (parsed.pathname === '/rest/v1/profiles') return response([{ id: adminId, role }]);
    if (parsed.pathname === '/rest/v1/store_payment_channels') return channels || response([]);
    if (parsed.pathname === '/rest/v1/payment_channel_log') return log || response([]);
    if (parsed.pathname.includes('/rpc/')) return rpc;
    throw new Error(`unexpected ${parsed.pathname}`);
  };
  const res = recorder();
  await handler({ method, body: input.body, query: input.query || {}, headers: { authorization: 'Bearer token' } }, res);
  return { res: res.out, requests };
}
const rpcCall = requests => requests.find(request => request.url.pathname.includes('/rpc/'));

test('only a platform administrator reaches the payment channels', async () => {
  for (const role of ['customer', 'store_admin']) {
    for (const method of ['GET', 'PUT', 'POST']) {
      const { res, requests } = await run(role, method, { body: { storeId, provider: 'paymob', verificationKey: SECRET, channelId, action: 'verify' } });
      assert.equal(res.status, 403, `${role} ${method}`);
      assert.equal(requests.some(request => request.url.pathname.includes('/rpc/') || request.url.pathname.includes('payment_channel')), false);
    }
  }
});

test('the list never selects or returns a verification key, even if the database sent one', async () => {
  const { res, requests } = await run('platform_admin', 'GET', {}, {
    channels: response([{ id: channelId, store_id: storeId, provider: 'paymob', status: 'verified', verified_at: '2026-11-29T10:00:00Z', last_event_at: null, created_at: '2026-11-28T10:00:00Z',
                         notes: 'n', verification_key: SECRET, stores: { name: 'متجر تجريبي' } }]),
    log: response([{ id: 'l1', channel_id: channelId, store_id: storeId, provider: 'paymob', event_type: 'payment.succeeded', tracking_number: 'ELN-1', amount: '150.50', currency: 'EGP',
                    outcome: 'applied', received_at: '2026-11-29T11:00:00Z', verification_key: SECRET }])
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.stringify(res.body).includes(SECRET), false, 'the key is not in the reply');
  assert.equal(JSON.stringify(res.body).includes('verification_key'), false);
  for (const request of requests.filter(item => item.url.pathname.startsWith('/rest/v1/') && item.url.pathname.includes('payment_channel'))) {
    assert.equal(request.url.searchParams.get('select').includes('verification_key'), false, 'the query does not ask for the key');
  }
  assert.deepEqual(res.body.providers.sort(), ['kashier', 'paymob']);
  assert.equal(res.body.noticeUrls.paymob, '/api/provider-payment-paymob');
  assert.equal(res.body.noticeUrls.kashier, '/api/provider-payment-kashier');
  assert.equal(res.body.channels[0].storeName, 'متجر تجريبي');
  assert.equal(res.body.channels[0].status, 'verified');
  assert.equal(res.body.log[0].amount, 150.5);
  assert.equal(res.body.log[0].outcome, 'applied');
});

test('the list can be narrowed to one store and refuses a bad store id', async () => {
  const bad = await run('platform_admin', 'GET', { query: { store: 'nope' } });
  assert.equal(bad.res.status, 400);
  const good = await run('platform_admin', 'GET', { query: { store: storeId } });
  assert.equal(good.res.status, 200);
  const sent = good.requests.filter(item => item.url.pathname.includes('payment_channel'));
  assert.equal(sent.length, 2);
  for (const request of sent) assert.equal(request.url.searchParams.get('store_id'), `eq.${storeId}`);
});

test('a database failure on the list is a plain 502', async () => {
  const { res } = await run('platform_admin', 'GET', {}, { channels: response({ message: 'boom' }, 500) });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'payment_channels_unavailable');
});

test('saving a channel validates the input before any database call', async () => {
  for (const body of [
    { storeId: 'nope', provider: 'paymob', verificationKey: SECRET },
    { storeId, provider: 'stripe', verificationKey: SECRET },
    { storeId, provider: '', verificationKey: SECRET },
    { storeId, provider: 'paymob', verificationKey: 12345678 },
    { storeId, provider: 'paymob', verificationKey: SECRET, notes: { a: 1 } }
  ]) {
    const { res, requests } = await run('platform_admin', 'PUT', { body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(requests.some(request => request.url.pathname.includes('/rpc/')), false);
  }
});

test('saving a channel passes the key to the protected function and never echoes it', async () => {
  const { res, requests } = await run('platform_admin', 'PUT', { body: { storeId, provider: ' PayMob ', verificationKey: SECRET, notes: 'من التاجر' } },
    { rpc: response({ id: channelId, storeId, provider: 'paymob', status: 'pending_test', created: true, keyChanged: true }) });
  assert.equal(res.status, 200);
  assert.equal(res.body.channel.status, 'pending_test');
  assert.equal(JSON.stringify(res.body).includes(SECRET), false);
  const call = rpcCall(requests);
  assert.ok(call.url.pathname.endsWith('/rpc/platform_save_payment_channel'));
  assert.deepEqual(JSON.parse(call.options.body), { p_store_id: storeId, p_provider: 'paymob', p_key: SECRET, p_notes: 'من التاجر', p_actor: adminId });
  assert.equal(call.options.headers.Authorization, 'Bearer service-key');
});

test('leaving the key and the notes out keeps them (null goes to the function)', async () => {
  const { requests } = await run('platform_admin', 'PUT', { body: { storeId, provider: 'kashier' } });
  assert.deepEqual(JSON.parse(rpcCall(requests).options.body), { p_store_id: storeId, p_provider: 'kashier', p_key: null, p_notes: null, p_actor: adminId });
});

test('the database refusals become safe codes', async () => {
  const cases = [
    ['Store not found', 404, 'store_not_found'],
    ['Invalid verification key', 400, 'invalid_verification_key'],
    ['A verification key is required for a new channel', 400, 'verification_key_required']
  ];
  for (const [message, status, code] of cases) {
    const { res } = await run('platform_admin', 'PUT', { body: { storeId, provider: 'paymob', verificationKey: SECRET } }, { rpc: response({ message }, 400) });
    assert.equal(res.status, status);
    assert.equal(res.body.error, code);
  }
  const unknown = await run('platform_admin', 'PUT', { body: { storeId, provider: 'paymob', verificationKey: SECRET } }, { rpc: response({ message: 'relation "x" does not exist: ' + SECRET }, 400) });
  assert.equal(unknown.res.status, 502);
  assert.equal(JSON.stringify(unknown.res.body).includes(SECRET), false, 'an unknown database error text is never forwarded');
});

test('switching a channel validates and maps its refusals', async () => {
  for (const body of [{ channelId: 'nope', action: 'verify' }, { channelId, action: 'enable' }, { channelId }]) {
    const { res, requests } = await run('platform_admin', 'POST', { body });
    assert.equal(res.status, 400);
    assert.equal(requests.some(request => request.url.pathname.includes('/rpc/')), false);
  }
  const ok = await run('platform_admin', 'POST', { body: { channelId, action: 'verify' } }, { rpc: response({ id: channelId, status: 'verified', changed: true }) });
  assert.equal(ok.res.status, 200);
  assert.deepEqual(JSON.parse(rpcCall(ok.requests).options.body), { p_channel_id: channelId, p_state: 'verify', p_actor: adminId });
  assert.ok(rpcCall(ok.requests).url.pathname.endsWith('/rpc/platform_set_payment_channel_state'));
  const early = await run('platform_admin', 'POST', { body: { channelId, action: 'verify' } }, { rpc: response({ message: 'No signed test notice has arrived on this channel' }, 400) });
  assert.equal(early.res.status, 409);
  assert.equal(early.res.body.error, 'no_test_notice');
  const missing = await run('platform_admin', 'POST', { body: { channelId, action: 'disable' } }, { rpc: response({ message: 'Payment channel not found' }, 400) });
  assert.equal(missing.res.status, 404);
});

test('other methods are refused', async () => {
  const { res } = await run('platform_admin', 'DELETE', {});
  assert.equal(res.status, 405);
});
