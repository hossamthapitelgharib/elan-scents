const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const handler = require(path.join(__dirname, '..', 'api', 'platform-store-terms'));
function recorder() { const out = {}; return { out, status(n) { out.status = n; return this; }, setHeader() { return this; }, json(body) { out.body = body; return this; } }; }
function response(data, status = 200) { return new Response(JSON.stringify(data), { status }); }
const savedEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].map(key => [key, process.env[key]]));
const savedFetch = global.fetch;
test.after(() => { global.fetch = savedFetch; for (const [key, value] of Object.entries(savedEnv)) value === undefined ? delete process.env[key] : process.env[key] = value; });

const STORE = '11111111-1111-4111-8111-111111111111';
function setup(handlers) {
  process.env.SUPABASE_URL = 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith('/auth/v1/user')) return response({ id: '22222222-2222-4222-8222-222222222222' });
    if (target.includes('/profiles?select=id,full_name,phone,role')) return response([{ id: '22222222-2222-4222-8222-222222222222', role: 'platform_admin' }]);
    const name = target.split('/rpc/')[1];
    calls.push({ name, body: options.body ? JSON.parse(options.body) : null });
    if (handlers[name]) return handlers[name]();
    throw new Error(`unexpected ${target}`);
  };
  return calls;
}

async function run(body) { const res = recorder(); await handler({ method: 'PUT', headers: { authorization: 'Bearer admin-token' }, body }, res); return res.out; }

test('a store code is upper-cased, saved by the database function, then the terms are saved', async () => {
  const calls = setup({ platform_set_store_order_code: () => response({ storeId: STORE, orderCode: 'AFNAN' }), platform_set_store_commercial_terms: () => response({ storeId: STORE }) });
  const out = await run({ storeId: STORE, returnWindowDays: 14, orderCode: ' afnan ' });
  assert.equal(out.status, 200);
  assert.deepEqual(calls.map(c => c.name), ['platform_set_store_order_code', 'platform_set_store_commercial_terms']);
  assert.equal(calls[0].body.p_code, 'AFNAN');
});

test('no code in the request leaves the code alone', async () => {
  const calls = setup({ platform_set_store_commercial_terms: () => response({ storeId: STORE }) });
  const out = await run({ storeId: STORE, returnWindowDays: 14 });
  assert.equal(out.status, 200);
  assert.deepEqual(calls.map(c => c.name), ['platform_set_store_commercial_terms']);
});

test('a bad code is refused before anything is written', async () => {
  const calls = setup({});
  for (const bad of ['A', '1ABC', 'AB CD', 'AB-CD', 'A'.repeat(17), 'ÉLAN']) {
    const out = await run({ storeId: STORE, returnWindowDays: 14, orderCode: bad });
    assert.equal(out.status, 400, bad);
    assert.equal(out.body.error, 'invalid_order_code');
  }
  assert.equal(calls.length, 0);
});

test('a taken code and a locked code are conflicts, and the terms are not saved after a refusal', async () => {
  let calls = setup({ platform_set_store_order_code: () => response({ message: 'Store code already used' }, 400) });
  let out = await run({ storeId: STORE, returnWindowDays: 14, orderCode: 'EMARATI' });
  assert.equal(out.status, 409); assert.equal(out.body.error, 'order_code_taken');
  assert.deepEqual(calls.map(c => c.name), ['platform_set_store_order_code']);
  calls = setup({ platform_set_store_order_code: () => response({ message: 'The store order code cannot change once the store has orders' }, 400) });
  out = await run({ storeId: STORE, returnWindowDays: 14, orderCode: 'NEWCODE' });
  assert.equal(out.status, 409); assert.equal(out.body.error, 'order_code_locked');
  assert.deepEqual(calls.map(c => c.name), ['platform_set_store_order_code']);
});

test('only the server may call the code function: it is not granted to browsers', () => {
  const fs = require('node:fs');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261204200940_order_customer_numbering.sql'), 'utf8');
  assert.match(sql, /revoke all on function public\.platform_set_store_order_code\(uuid, text, uuid\) from public, anon, authenticated;/);
  assert.match(sql, /grant execute on function public\.platform_set_store_order_code\(uuid, text, uuid\) to service_role;/);
});
