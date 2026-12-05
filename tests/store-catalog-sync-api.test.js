// POST /api/store-catalog-sync: the door through which a LINKED store keeps the platform's catalog up to date by itself (owner, 4 Dec 2026: the store is
// the only controller; nothing is done by hand). The database side (the runs, the reconcile that hides what the store stopped sending, the guard against a
// store that is broken for a moment) is tested in tests/catalog-store-sync.test.sql; here the Worker/Node handler is checked: only a store that proved
// itself with its own secret gets through, only for itself, nothing reaches the database before that, the store's own words become the platform's
// filters, and a store never sees a raw database error.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const handler = require(path.join(root, 'api', 'store-catalog-sync'));
const { STORE_ID_HEADER } = require(path.join(root, 'lib', 'store-webhook-auth'));
const { digest } = require(path.join(root, 'lib', 'store-webhook-signature'));

const STORE_A = '11111111-1111-4111-8111-111111111111';
const STORE_B = '22222222-2222-4222-8222-222222222222';
const STORE_DISABLED = '55555555-5555-4555-8555-555555555555';
const SECRETS = { [STORE_A]: 'unit-test-secret-a-0123', [STORE_B]: 'unit-test-secret-b-0123', [STORE_DISABLED]: 'unit-test-secret-disabled' };
const DISABLED = new Set([STORE_DISABLED]);
const SERVICE_KEY = 'service-key-must-never-be-echoed';
const RUN = '9e58bacd-ec9b-4134-9bc8-1552408f1a86';

process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
test.beforeEach(() => { process.env.STORE_WEBHOOK_SIGNATURE_REQUIRED = '0'; });

const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
function recorder() { const out = { headers: {} }; return { out, status(n) { out.status = n; return this; }, setHeader(name, value) { out.headers[name.toLowerCase()] = value; return this; }, json(body) { out.body = body; return this; }, end() { return this; } }; }
async function call(req) { const res = recorder(); await handler(req, res); return res.out; }

// what the database answers: by default the door's own answer shape
function doorAnswer(items) {
  const statuses = items.map((_, i) => ({ pos: i + 1, status: 'placed' }));
  return { received: items.length, placed: items.length, waiting: 0, held: 0, rejected: 0, bundles_published: 0, bundles_review: 0, bundles_declined: 0, items: statuses };
}
function installDatabase({ rpc } = {}) {
  const calls = [];
  global.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const entry = { pathname: url.pathname, params: url.searchParams, headers: options.headers || {}, body: options.body ? JSON.parse(options.body) : null };
    calls.push(entry);
    if (url.pathname === '/rest/v1/store_integrations') {
      const id = (url.searchParams.get('store_id') || '').replace(/^eq\./, '');
      const secret = SECRETS[id];
      return jsonResponse(secret === undefined ? [] : [{ webhook_secret: secret, enabled: !DISABLED.has(id) }]);
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      if (rpc) return rpc(entry);
      if (url.pathname.endsWith('/catalog_sync_begin')) return jsonResponse(RUN);
      if (url.pathname.endsWith('/catalog_sync_receive')) return jsonResponse(doorAnswer(entry.body.p_items));
      if (url.pathname.endsWith('/catalog_sync_finish')) return jsonResponse({ run: entry.body.p_run, status: 'ok', complete: entry.body.p_complete, live_before: 10, stale_candidates: 2, stale_marked: 2, gone_waiting: 1 });
    }
    throw new Error(`unexpected request to ${url.pathname}`);
  };
  return calls;
}
const rpcCalls = (calls) => calls.filter((c) => c.pathname.startsWith('/rest/v1/rpc/'));

let ipCounter = 0;
const nextIp = () => { ipCounter += 1; return `198.52.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`; };
function send({ storeId = STORE_A, secret = SECRETS[STORE_A], body = { items: [] }, headers = {}, method = 'POST' } = {}) {
  const out = { 'x-real-ip': nextIp(), ...headers };
  if (storeId !== null) out[STORE_ID_HEADER] = storeId;
  if (secret !== null) out['x-store-webhook-secret'] = secret;
  return { method, headers: out, body };
}
const perfume = (extra = {}) => ({ brand: 'LATTAFA', name: 'Nebras', size_ml: 100, price: 1500, stock_quantity: 5, product_url: 'https://s.example/nebras', ...extra });

test('a snapshot: begin, a part, finish; every database call carries ONLY the authenticated store and is made by the server', async () => {
  const calls = installDatabase();
  const begin = await call(send({ body: { action: 'begin', storeId: STORE_B, store_id: STORE_B } }));
  assert.equal(begin.status, 200);
  assert.deepEqual(begin.body, { ok: true, run: RUN });

  const items = await call(send({ body: { action: 'items', run: RUN, items: [perfume(), perfume({ name: 'Yara' })] } }));
  assert.equal(items.status, 200);
  assert.deepEqual(items.body, { ok: true, run: RUN, received: 2, placed: 2, waiting: 0, held: 0, rejected: 0, bundles: 0, problems: [] });

  const fin = await call(send({ body: { action: 'finish', run: RUN, complete: true } }));
  assert.equal(fin.status, 200);
  assert.deepEqual(fin.body, { ok: true, run: RUN, status: 'ok', complete: true, staleCandidates: 2, hidden: 2, waitingGone: 1 });

  const rpc = rpcCalls(calls);
  assert.deepEqual(rpc.map((c) => c.pathname.split('/').pop()), ['catalog_sync_begin', 'catalog_sync_receive', 'catalog_sync_finish']);
  for (const c of rpc) {
    assert.equal(c.body.p_store_id, STORE_A, 'the store id written in the body is ignored');
    assert.equal(c.headers.Authorization, `Bearer ${SERVICE_KEY}`);
  }
  assert.equal(rpc[0].body.p_data_source, 'store_catalog', 'a linked store only ever writes store_catalog');
  assert.equal(rpc[1].body.p_data_source, 'store_catalog');
  assert.equal(rpc[1].body.p_run, RUN);
  assert.equal(rpc[2].body.p_complete, true);
});

test('changed products outside any run are applied at once and no run is involved', async () => {
  const calls = installDatabase();
  const out = await call(send({ body: { items: [perfume({ price: 1400 })] } }));
  assert.equal(out.status, 200);
  assert.equal(out.body.placed, 1);
  const rpc = rpcCalls(calls);
  assert.equal(rpc.length, 1);
  assert.equal(rpc[0].body.p_run, null);
  assert.equal(rpc[0].body.p_items[0].price, 1400);
});

test('the store\'s own words become the platform\'s filters, the picture and the description before the door', async () => {
  const calls = installDatabase();
  const out = await call(send({
    body: {
      items: [perfume({
        words: {
          title: 'Nebras Eau de Parfum 100ml',
          description: '<p>A rich <b>oud</b> and amber fragrance for evening wear.</p><p>Time of use: Night</p>',
          tags: ['Eid Offers'],
          sections: ['New Arrivals', { title: 'Best Sellers', handle: 'best-sellers' }],
          images: [{ src: 'https://cdn.example/b.jpg?v=2', position: 2 }, { src: 'https://cdn.example/a.jpg?v=1', position: 1 }],
        },
      })],
    },
  }));
  assert.equal(out.status, 200);
  const sent = rpcCalls(calls)[0].body.p_items[0];
  assert.equal(sent.words, undefined, 'the raw words never travel to the database');
  assert.equal(sent.image_url, 'https://cdn.example/a.jpg', 'first picture, version tail dropped');
  assert.match(sent.description, /oud and amber fragrance for evening wear/);
  assert.doesNotMatch(sent.description, /<\/?p>|<b>/);
  assert.deepEqual(sent.note_keys.sort(), ['amber', 'oud']);
  assert.ok(sent.occasion_keys.includes('evening'));
  assert.equal(sent.new_arrival, true, 'a section whose whole name is the store\'s word for new');
  assert.equal(sent.coming_soon, false);
  assert.deepEqual(sent.offers, ['Eid Offers']);
});

test('an explicit field the store sent wins over what is read from its words, and an item without words is not touched', async () => {
  const calls = installDatabase();
  await call(send({ body: { items: [perfume({ note_keys: ['woody'], new_arrival: false, offers: [], words: { description: 'oud', sections: ['New Arrivals', 'Eid Offers'] } }), perfume({ name: 'Plain' })] } }));
  const [a, b] = rpcCalls(calls)[0].body.p_items;
  assert.deepEqual(a.note_keys, ['woody']);
  assert.equal(a.new_arrival, false);
  assert.deepEqual(a.offers, []);
  for (const key of ['note_keys', 'occasion_keys', 'new_arrival', 'coming_soon', 'offers', 'image_url', 'description']) assert.equal(b[key], undefined, `${key} is not invented for an item without words`);
});

test('a bundle the store names keeps its own shape; unknown fields of an item are dropped before the door', async () => {
  const calls = installDatabase();
  await call(send({ body: { items: [{ kind: 'bundle', source_key: 'duo', title: 'The Duo', price: 2000, stock_quantity: 3, bundle: 'yes', secret_field: 'x', words: { description: 'THE SET INCLUDES:\n• Aurora 100 ml\n• Borealis 100 ml', sections: ['Gift Sets', 'Eid Offers'] } }, perfume({ internal_note: 'do not forward' })] } }));
  const [bundle, p] = rpcCalls(calls)[0].body.p_items;
  assert.equal(bundle.kind, 'bundle');
  assert.equal(bundle.secret_field, undefined);
  assert.deepEqual(bundle.pieces, ['Aurora 100 ml', 'Borealis 100 ml']);
  assert.deepEqual(bundle.offers, ['Eid Offers']);
  assert.equal(p.internal_note, undefined);
});

test('what the door did not place is told to the store item by item, with the position the store sent', async () => {
  installDatabase({ rpc: (e) => jsonResponse({ received: 3, placed: 1, waiting: 1, held: 0, rejected: 1, bundles_published: 0, bundles_review: 0, bundles_declined: 0,
    items: [{ pos: 1, status: 'placed' }, { pos: 2, status: 'waiting' }, { pos: 3, status: 'rejected', reason: 'price_invalid', note: undefined }] }) });
  const out = await call(send({ body: { items: [perfume(), perfume({ brand: 'Unknown' }), perfume({ price: 0 })] } }));
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.problems, [{ position: 2, status: 'waiting' }, { position: 3, status: 'rejected', reason: 'price_invalid' }]);
});

test('nothing reaches the database for a request that did not prove itself: no store header, wrong / missing / disabled / unknown', async () => {
  const cases = [
    ['no store header', send({ storeId: null })],
    ['not a uuid', send({ storeId: 'store-a' })],
    ['wrong secret', send({ secret: 'not-the-secret-at-all' })],
    ['no secret', send({ secret: null })],
    ['the other store\'s secret', send({ secret: SECRETS[STORE_B] })],
    ['disabled integration', send({ storeId: STORE_DISABLED, secret: SECRETS[STORE_DISABLED] })],
    ['unknown store', send({ storeId: '44444444-4444-4444-8444-444444444444' })],
  ];
  for (const [label, req] of cases) {
    const calls = installDatabase();
    const out = await call(req);
    assert.equal(out.status, 401, label);
    assert.equal(rpcCalls(calls).length, 0, `${label}: the database is not called`);
  }
  const calls = installDatabase();
  assert.equal((await call(send({ method: 'GET' }))).status, 405);
  assert.equal(rpcCalls(calls).length, 0);
});

test('bad requests are refused before the database: items, run id, complete flag, action, batch size', async () => {
  const cases = [
    [{ items: 'x' }, 400, 'items_must_be_an_array'],
    [{ action: 'items', items: { a: 1 } }, 400, 'items_must_be_an_array'],
    [{ action: 'items', run: 'not-a-uuid', items: [perfume()] }, 400, 'invalid_run'],
    [{ action: 'finish' }, 400, 'invalid_run'],
    [{ action: 'finish', run: 'nope' }, 400, 'invalid_run'],
    [{ action: 'finish', run: RUN, complete: 'yes' }, 400, 'complete_must_be_true_or_false'],
    [{ action: 'delete-everything' }, 400, 'unknown_action'],
    [{ items: Array.from({ length: 101 }, () => perfume()) }, 413, 'too_many_items'],
    [{ items: Array.from({ length: 26 }, () => perfume({ words: { description: 'oud' } })) }, 413, 'too_many_items_with_words'],
  ];
  for (const [body, status, error] of cases) {
    const calls = installDatabase();
    const out = await call(send({ body }));
    assert.equal(out.status, status, JSON.stringify(body).slice(0, 60));
    assert.equal(out.body.error, error);
    assert.equal(rpcCalls(calls).length, 0);
  }
  const calls = installDatabase();
  const ok = await call(send({ body: { items: Array.from({ length: 100 }, () => perfume()) } }));
  assert.equal(ok.status, 200, '100 items without words are allowed');
  const ok25 = await call(send({ body: { items: Array.from({ length: 25 }, () => perfume({ words: { description: 'oud' } })) } }));
  assert.equal(ok25.status, 200, '25 items with words are allowed');
  const empty = await call(send({ body: { items: [] } }));
  assert.equal(empty.status, 200);
  assert.equal(rpcCalls(calls).length, 2, 'an empty list does not call the database');
});

test('the store is told about ITS mistakes (a run that is not open) and nothing else the database says', async () => {
  const refuse = (message, code = '22023', status = 400) => ({ rpc: () => jsonResponse({ code, message, details: 'internal detail', hint: 'internal hint' }, status) });
  installDatabase(refuse('run_not_open'));
  let out = await call(send({ body: { action: 'items', run: RUN, items: [perfume()] } }));
  assert.equal(out.status, 409);
  assert.deepEqual(out.body, { ok: false, error: 'run_not_open' });
  installDatabase(refuse('run_expired'));
  out = await call(send({ body: { action: 'finish', run: RUN } }));
  assert.equal(out.status, 409);
  assert.equal(out.body.error, 'run_expired');
  installDatabase(refuse('p_items must be a JSON array of objects'));
  out = await call(send({ body: { items: [perfume()] } }));
  assert.equal(out.status, 422);
  for (const [code, message, status] of [['22023', 'unknown store', 400], ['42501', 'permission denied for function catalog_sync_receive', 403], ['XX000', 'something internal: password=hunter2', 500]]) {
    installDatabase(refuse(message, code, status));
    out = await call(send({ body: { items: [perfume()] } }));
    assert.ok([400, 502].includes(out.status), `${code}: ${out.status}`);
    assert.equal(out.body.error, 'catalog_sync_failed');
    assert.doesNotMatch(JSON.stringify(out.body), /hunter2|permission denied|internal|unknown store/, 'no raw database text');
  }
  installDatabase({ rpc: () => jsonResponse({ message: 'JWT expired' }, 401) });
  assert.equal((await call(send({ body: { items: [perfume()] } }))).status, 502, 'our own credentials failing is never the store\'s mistake');
  installDatabase({ rpc: () => { throw new TypeError('fetch failed'); } });
  const down = await call(send({ body: { items: [perfume()] } }));
  assert.equal(down.status, 502);
  assert.equal(down.body.error, 'catalog_sync_processing_failed');
});

test('when signatures are required an unsigned call is refused and a correctly signed one is accepted', async () => {
  process.env.STORE_WEBHOOK_SIGNATURE_REQUIRED = '1';
  try {
    const calls = installDatabase();
    const body = { items: [perfume()] };
    assert.equal((await call(send({ body }))).status, 401);
    assert.equal(rpcCalls(calls).length, 0);
    const timestamp = String(Math.floor(Date.now() / 1000)), eventId = crypto.randomUUID();
    const signature = digest(SECRETS[STORE_A], timestamp, eventId, body);
    const headers = { 'x-webhook-timestamp': timestamp, 'x-webhook-id': eventId, 'x-webhook-signature': signature };
    assert.equal((await call(send({ body, headers }))).status, 200);
    assert.equal((await call(send({ body: { items: [perfume({ price: 1 })] }, headers }))).status, 401, 'a signature does not cover a different body');
  } finally { delete process.env.STORE_WEBHOOK_SIGNATURE_REQUIRED; }
});

test('the handler is registered for the Worker bundle, has no shared-secret path and never writes a trial source', () => {
  const registry = require(path.join(root, 'cloudflare', 'api-registry.js'));
  assert.equal(typeof registry.api['store-catalog-sync'], 'function');
  assert.equal(registry.api['store-catalog-sync'](), handler);
  const source = require('node:fs').readFileSync(path.join(root, 'api', 'store-catalog-sync.js'), 'utf8');
  assert.doesNotMatch(source, /checkSecret|STORE_ORDER_WEBHOOK_SECRET|LEGACY_WEBHOOK/, 'a catalog belongs to one store, which must prove itself with its own secret');
  assert.doesNotMatch(source, /trial_catalog/, 'the real sync never writes trial_catalog (docs/catalog-ingestion.ar.md section 7)');
});
