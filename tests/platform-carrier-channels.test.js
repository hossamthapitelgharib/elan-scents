const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const handler = require(path.join(__dirname, '..', 'api', 'platform-carrier-channels'));

/* The platform admin's door for the merchants' carrier channels: only the platform admin; the secret is made here, shown once in the reply to the PUT and never
   again (the list does not select its hash, and no reply carries a hash or a part of a secret); a bad request or a database refusal becomes a code, not a message. */
const adminId = '45a6e52c-46c6-42e9-a730-9e5bec3dd201';
const storeId = 'f6ab1d8d-1087-4112-8976-1210d1ec8c55';
const channelId = '0a8f6c0e-5a1e-4a0e-9b44-3b2f1f0c1d11';
const HASH = 'ab'.repeat(32);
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
async function run(role, method, input = {}, { rpc = response({ id: channelId, storeId, carrier: 'bosta', status: 'pending_test', created: true }), channels, log } = {}) {
  process.env.SUPABASE_URL = 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const requests = [];
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url)); requests.push({ url: parsed, options });
    if (parsed.pathname === '/auth/v1/user') return response({ id: adminId });
    if (parsed.pathname === '/rest/v1/profiles') return response([{ id: adminId, role }]);
    if (parsed.pathname === '/rest/v1/store_carrier_channels') return channels || response([]);
    if (parsed.pathname === '/rest/v1/carrier_notice_log') return log || response([]);
    if (parsed.pathname.includes('/rpc/')) return rpc;
    throw new Error(`unexpected ${parsed.pathname}`);
  };
  const res = recorder();
  await handler({ method, body: input.body, query: input.query || {}, headers: { authorization: 'Bearer token' } }, res);
  return { res: res.out, requests };
}
const rpcCall = requests => requests.find(request => request.url.pathname.includes('/rpc/'));

test('only a platform administrator reaches the carrier channels', async () => {
  for (const role of ['customer', 'store_admin']) {
    for (const method of ['GET', 'PUT', 'POST']) {
      const { res, requests } = await run(role, method, { body: { storeId, carrier: 'bosta', channelId, action: 'verify' } });
      assert.equal(res.status, 403, `${role} ${method}`);
      assert.equal(requests.some(request => request.url.pathname.includes('/rpc/') || request.url.pathname.includes('carrier')), false, 'nothing is read or written for them');
    }
  }
});

test('the list never selects or returns a secret hash, even if the database sent one, and says where each carrier must send its notices', async () => {
  const { res, requests } = await run('platform_admin', 'GET', {}, {
    channels: response([{ id: channelId, store_id: storeId, carrier: 'bosta', status: 'verified', verified_at: '2026-12-01T10:00:00Z', last_event_at: null, created_at: '2026-11-30T10:00:00Z',
                         notes: 'n', secret_hash: HASH, stores: { name: 'متجر تجريبي' } }]),
    log: response([{ id: 'l1', channel_id: channelId, store_id: storeId, carrier: 'bosta', waybill: '48089608', reference: 'ELN-20261201-000001', state_code: 45, status: 'delivered',
                    cod_amount: '1250.50', delivery_proven: true, outcome: 'applied', received_at: '2026-12-01T11:00:00Z', payload_hash: HASH, secret_hash: HASH }])
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.stringify(res.body).includes(HASH), false, 'no hash in the reply');
  assert.equal(JSON.stringify(res.body).includes('secret_hash'), false);
  assert.equal(JSON.stringify(res.body).includes('payload_hash'), false, 'nor the notice hash');
  for (const request of requests.filter(item => item.url.pathname.startsWith('/rest/v1/') && item.url.pathname.includes('carrier'))) {
    const select = request.url.searchParams.get('select');
    assert.equal(select.includes('secret_hash'), false, 'the query does not ask for the hash');
    assert.equal(select.includes('payload_hash'), false);
  }
  assert.deepEqual(res.body.carriers, ['bosta']);
  assert.equal(res.body.noticeUrls.bosta, '/api/carrier-notice-bosta');
  assert.equal(res.body.channels[0].storeName, 'متجر تجريبي');
  assert.equal(res.body.channels[0].carrier, 'bosta');
  assert.deepEqual(res.body.log[0], { id: 'l1', channelId, storeId, carrier: 'bosta', waybill: '48089608', reference: 'ELN-20261201-000001', stateCode: 45, status: 'delivered', codAmount: 1250.5, deliveryProven: true, outcome: 'applied', receivedAt: '2026-12-01T11:00:00Z' });
});

test('each channel says whether it is the merchant\'s notices or the platform\'s own reading, and asks the database for that column', async () => {
  const { res, requests } = await run('platform_admin', 'GET', {}, {
    channels: response([
      { id: channelId, store_id: storeId, carrier: 'bosta', status: 'verified', source: 'webhook', stores: { name: 'متجر' } },
      { id: '22222222-2222-4222-8222-222222222222', store_id: storeId, carrier: 'bosta-poll', status: 'verified', source: 'poll', stores: { name: 'متجر' } },
      { id: '33333333-3333-4333-8333-333333333333', store_id: storeId, carrier: 'aramex', status: 'verified', source: 'something-else', stores: { name: 'متجر' } }
    ]),
    log: response([])
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.channels.map((c) => c.source), ['webhook', 'poll', 'webhook'], 'only the two known sources are ever passed on');
  const asked = requests.find((item) => item.url.pathname === '/rest/v1/store_carrier_channels');
  assert.ok(asked.url.searchParams.get('select').split(',').includes('source'));
});

test('the list can be limited to one store and refuses a store id that is not one', async () => {
  const { res, requests } = await run('platform_admin', 'GET', { query: { store: storeId } });
  assert.equal(res.status, 200);
  assert.ok(requests.filter(item => item.url.pathname.includes('carrier')).every(item => item.url.searchParams.get('store_id') === `eq.${storeId}`));
  const bad = await run('platform_admin', 'GET', { query: { store: 'not-a-uuid&select=*' } });
  assert.equal(bad.res.status, 400);
  assert.equal(bad.res.body.error, 'invalid_store_id');
  const down = await run('platform_admin', 'GET', {}, { channels: response({ message: 'boom' }, 500) });
  assert.equal(down.res.status, 502);
  assert.equal(down.res.body.error, 'carrier_channels_unavailable');
});

test('issuing a secret: made here (64 hex characters), only its hash goes to the database, and the reply holds it once', async () => {
  const { res, requests } = await run('platform_admin', 'PUT', { body: { storeId, carrier: 'Bosta', notes: 'ملاحظة' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.match(res.body.secret, /^[0-9a-f]{64}$/);
  const call = rpcCall(requests);
  assert.match(call.url.pathname, /\/rpc\/platform_issue_carrier_secret$/);
  const sent = JSON.parse(call.options.body);
  assert.deepEqual(sent, { p_store_id: storeId, p_carrier: 'bosta', p_secret_hash: crypto.createHash('sha256').update(res.body.secret).digest('hex'), p_notes: 'ملاحظة', p_actor: adminId });
  assert.equal(call.options.body.includes(res.body.secret), false, 'the secret itself never reaches the database');
  assert.deepEqual(res.body.channel, { id: channelId, storeId, carrier: 'bosta', status: 'pending_test', created: true });
  const again = await run('platform_admin', 'PUT', { body: { storeId, carrier: 'bosta' } });
  assert.notEqual(again.res.body.secret, res.body.secret, 'every call makes a new secret');
  assert.equal(JSON.parse(rpcCall(again.requests).options.body).p_notes, null, 'no notes sent keeps the saved ones');
});

test('a bad request is refused before the database, and a database refusal becomes a code that holds no secret', async () => {
  for (const [body, error] of [
    [{ carrier: 'bosta' }, 'invalid_store_id'],
    [{ storeId: 'x', carrier: 'bosta' }, 'invalid_store_id'],
    [{ storeId }, 'unsupported_carrier'],
    [{ storeId, carrier: 'aramex' }, 'unsupported_carrier'],
    [{ storeId, carrier: 'bosta', notes: 5 }, 'invalid_notes']
  ]) {
    const { res, requests } = await run('platform_admin', 'PUT', { body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, error);
    assert.equal(rpcCall(requests), undefined, 'nothing reaches the database');
    assert.equal('secret' in res.body, false);
  }
  for (const [message, status, code] of [['Store not found', 404, 'store_not_found'], ['Invalid carrier', 400, 'invalid_carrier'], ['relation "secret_internal_table" does not exist', 502, 'carrier_channel_failed']]) {
    const { res } = await run('platform_admin', 'PUT', { body: { storeId, carrier: 'bosta' } }, { rpc: response({ code: 'P0001', message }, 400) });
    assert.equal(res.status, status, message);
    assert.deepEqual(res.body, { ok: false, error: code });
  }
});

test('switching a channel on or off: only those two actions, a channel id that is one, and the refusals become codes an admin can act on', async () => {
  for (const action of ['verify', 'disable']) {
    const { res, requests } = await run('platform_admin', 'POST', { body: { channelId, action } }, { rpc: response({ id: channelId, status: action === 'verify' ? 'verified' : 'disabled', changed: true }) });
    assert.equal(res.status, 200, action);
    assert.deepEqual(JSON.parse(rpcCall(requests).options.body), { p_channel_id: channelId, p_state: action, p_actor: adminId });
    assert.equal('secret' in res.body, false);
  }
  assert.equal((await run('platform_admin', 'POST', { body: { channelId: 'x', action: 'verify' } })).res.body.error, 'invalid_channel_id');
  assert.equal((await run('platform_admin', 'POST', { body: { channelId, action: 'delete' } })).res.body.error, 'invalid_action');
  const refused = await run('platform_admin', 'POST', { body: { channelId, action: 'verify' } }, { rpc: response({ code: 'P0001', message: 'No notice from the carrier has arrived on this channel' }, 400) });
  assert.equal(refused.res.status, 409);
  assert.equal(refused.res.body.error, 'no_carrier_notice');
  const missing = await run('platform_admin', 'POST', { body: { channelId, action: 'verify' } }, { rpc: response({ code: 'P0001', message: 'Carrier channel not found' }, 400) });
  assert.equal(missing.res.status, 404);
  const wrongMethod = await run('platform_admin', 'DELETE', { body: {} });
  assert.equal(wrongMethod.res.status, 405);
  assert.equal(wrongMethod.res.headers.Allow, 'GET, PUT, POST');
});

test('the endpoint is registered and the carrier registry is the only list of carriers', () => {
  const fs = require('node:fs');
  const registry = fs.readFileSync(path.join(__dirname, '..', 'cloudflare', 'api-registry.js'), 'utf8');
  assert.match(registry, /'platform-carrier-channels'/);
  const source = fs.readFileSync(path.join(__dirname, '..', 'api', 'platform-carrier-channels.js'), 'utf8');
  assert.doesNotMatch(source, /console\.(log|error|warn)/, 'nothing is logged here, so no secret can be');
  assert.match(source, /secret_hash:\s*sha256Hex\(secret\)|p_secret_hash: sha256Hex\(secret\)/);
});
