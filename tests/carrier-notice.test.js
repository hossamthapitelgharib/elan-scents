// Stage 2: a shipping company's own notice (lib/carriers.js, lib/carrier-notice.js, /api/carrier-notice-bosta).
// The database rules behind it (what a notice does to a shipment, the sale proof, the cases for the admin) are tested in tests/carrier-notices.test.sql
// (on the live database, rolled back). Here: how Bosta's delivery object becomes Élan's event (only what the carrier's own table says, a delivery is proven only
// with the carrier's proof-of-delivery flag), the secret is read from the two headers the platform names and only its hash goes to the database, nothing says
// whether a channel exists, and an unusable notice is never retried and never stored. No real secret, no real order; the hash vectors come from Python's hashlib.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const carriers = require(path.join(root, 'lib', 'carriers'));
const { CARRIERS, sha256Hex, headerSecret, bostaStatus, bostaTime, bostaCollected, normalizeBosta } = carriers;
const handler = require(path.join(root, 'api', 'carrier-notice-bosta'));

process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key-must-never-be-echoed';

const SECRET = 'unit-test-carrier-secret-0123456789abcdef';
const SECRET_HASH = '9b5c36707a7162307f52709aa275667ea68108aaa5c14fbc1b395b51616412af';
const TRACKING = 'ELN-20261201-000001';
const CHANNEL = { channel_id: '11111111-1111-4111-8111-111111111111', store_id: '22222222-2222-4222-8222-222222222222', status: 'verified' };

// Bosta's own example shape (docs.bosta.co): trackingNumber arrives as a number, timeStamp as 13 digits.
const DELIVERED = { _id: '64ad', trackingNumber: 48089608, state: 45, type: 'SEND', cod: 1250.5, timeStamp: 1689252908261, isConfirmedDelivery: true, businessReference: TRACKING, numberOfAttempts: 1 };
const DELIVERED_HASH = '944acab5931d1ebda6eee4247e1abacf4cb6d824236a15c90d791200165693ea';

const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
function recorder() { const out = { headers: {} }; return { out, status(n) { out.status = n; return this; }, setHeader(name, value) { out.headers[name.toLowerCase()] = value; return this; }, json(body) { out.body = body; return this; }, end() { return this; } }; }
async function call(req) { const res = recorder(); await handler(req, res); return res.out; }
let ipCounter = 0;
const nextIp = () => { ipCounter += 1; return `192.0.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`; };
const notice = (body = DELIVERED, headers = { 'x-elan-carrier-secret': SECRET }) => ({ method: 'POST', headers: { 'x-real-ip': nextIp(), ...headers }, body });

/* A fake database: carrier_channel_by_secret answers with the given rows, record_carrier_event with the given function. */
function installDatabase({ channels = [CHANNEL], record } = {}) {
  const calls = [];
  global.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const entry = { name: url.pathname.replace('/rest/v1/rpc/', ''), headers: options.headers || {}, raw: options.body || '', body: options.body ? JSON.parse(options.body) : null };
    calls.push(entry);
    if (entry.name === 'carrier_channel_by_secret') return typeof channels === 'function' ? channels(entry) : jsonResponse(channels);
    if (entry.name === 'record_carrier_event') return record ? record(entry) : jsonResponse({ outcome: 'applied', applied: true, duplicate: false });
    throw new Error(`unexpected request to ${url.pathname}`);
  };
  return calls;
}
const rpcNames = (calls) => calls.map((c) => c.name);

/* ---------- the secret ---------- */
test('the secret is hashed the way the database stores it (independent SHA-256 vector) and is read only from the two headers the platform names', () => {
  assert.equal(sha256Hex(SECRET), SECRET_HASH);
  assert.equal(headerSecret({ headers: { 'x-elan-carrier-secret': SECRET } }), SECRET);
  assert.equal(headerSecret({ headers: { authorization: SECRET } }), SECRET, 'a bare Authorization value (Bosta\'s custom Authorization key)');
  assert.equal(headerSecret({ headers: { authorization: `Bearer ${SECRET}` } }), SECRET, 'or Bearer <value>');
  assert.equal(headerSecret({ headers: { authorization: `bearer   ${SECRET}  ` } }), SECRET);
  assert.equal(headerSecret({ headers: { 'x-elan-carrier-secret': 'own', authorization: 'other' } }), 'own', 'the dedicated header wins');
  assert.equal(headerSecret({ headers: {} }), '');
  assert.equal(headerSecret({}), '');
  assert.equal(headerSecret({ headers: { 'x-other': SECRET }, query: { secret: SECRET }, body: { secret: SECRET } }), '', 'never from the address, the body or another header');
});

/* ---------- Bosta's states ---------- */
test('Bosta: only the states whose meaning the carrier\'s own table gives change a shipment; the rest are kept in the log without a status', () => {
  const status = (state, type = 'SEND') => bostaStatus(state, type);
  assert.deepEqual(status(21), { status: 'handed_to_carrier' });
  assert.deepEqual(status(30), { status: 'in_transit' });
  assert.deepEqual(status(41), { status: 'out_for_delivery' });
  assert.deepEqual(status(45), { status: 'delivered', delivered: true });
  assert.deepEqual(status(21, 'FXF_SEND'), { status: 'handed_to_carrier' }, 'a fulfilment shipment is a forward shipment too');
  assert.deepEqual(status(45, 'FXF_SEND'), { status: 'delivered', delivered: true });
  assert.deepEqual(status(46, 'RTO'), { status: 'returned' });
  assert.deepEqual(status(47), { status: 'delayed', exception: true });
  assert.deepEqual(status(49), { status: 'cancelled' });
  assert.deepEqual(status(100), { alert: 'lost' });
  assert.deepEqual(status(101), { alert: 'damaged' });
  // forward-only meanings do not apply to other delivery types
  for (const type of ['EXCHANGE', 'CUSTOMER_RETURN_PICKUP', 'RTO', 'SIGN_AND_RETURN', '']) {
    for (const state of [21, 30, 41, 45]) assert.deepEqual(status(state, type), {}, `${state} of ${type || 'no type'} is not a forward delivery`);
  }
  assert.deepEqual(status(46, 'SEND'), {}, 'a "returned to business" of a plain SEND is not the return leg');
  assert.deepEqual(status(46, 'CUSTOMER_RETURN_PICKUP'), {}, 'a customer return is not a returned shipment of the order (stage 4)');
  // states the table names but whose effect on an Élan order it does not say
  for (const state of [10, 11, 20, 22, 23, 24, 25, 40, 48, 60, 102, 103, 104, 105, 999]) assert.deepEqual(status(state), {}, `${state} is only logged`);
});

test('Bosta: a notice becomes Élan\'s event with the reference, the waybill, the carrier\'s own time and a hash of the notice instead of the notice', () => {
  const event = normalizeBosta(DELIVERED);
  assert.deepEqual(event, {
    eventKey: '48089608:SEND:45:1689252908261', reference: TRACKING, waybill: '48089608', stateCode: 45, status: 'delivered', delivered: true, carrierName: 'Bosta',
    occurredAt: '2023-07-13T12:55:08.261Z', payloadHash: DELIVERED_HASH, codAmount: '1250.50'
  });
  assert.equal(Object.keys(event).some((k) => /payload$|^body$|^raw/i.test(k)), false, 'no raw notice travels on');
  assert.deepEqual(Object.keys(event).sort(), ['carrierName', 'codAmount', 'delivered', 'eventKey', 'occurredAt', 'payloadHash', 'reference', 'stateCode', 'status', 'waybill']);
  assert.equal(normalizeBosta({ ...DELIVERED, trackingNumber: '48089608' }).eventKey, event.eventKey, 'a string waybill is the same shipment');
});

test('Bosta: a delivery is proven only when the carrier\'s own proof-of-delivery flag is exactly true on a delivered state of a forward shipment', () => {
  for (const flag of [false, undefined, null, 'true', 1, 'yes']) {
    const body = { ...DELIVERED }; if (flag === undefined) delete body.isConfirmedDelivery; else body.isConfirmedDelivery = flag;
    const event = normalizeBosta(body);
    assert.equal(event.status, 'delivered');
    assert.equal(event.delivered, false, `isConfirmedDelivery ${String(flag)} proves nothing`);
  }
  assert.equal(normalizeBosta(DELIVERED).delivered, true);
  assert.equal(normalizeBosta({ ...DELIVERED, state: 41 }).delivered, false, 'only a delivered state can be a delivery proof');
  assert.equal(normalizeBosta({ ...DELIVERED, type: 'EXCHANGE' }).status, null, 'a delivered state of an exchange changes nothing');
  assert.equal(normalizeBosta({ ...DELIVERED, type: 'EXCHANGE' }).delivered, false);
});

test('Bosta: the collected amount is passed only as a plain two-decimal amount of a delivered notice; anything else is left out, never rounded into a different figure', () => {
  assert.equal(bostaCollected(1250.5), '1250.50');
  assert.equal(bostaCollected(0), '0.00');
  assert.equal(bostaCollected(99), '99.00');
  assert.equal(bostaCollected(10.255), null, 'more than two real decimals is not rounded');
  for (const bad of [-1, NaN, Infinity, 1e9, '1250.5', null, undefined, true, {}]) assert.equal(bostaCollected(bad), null, String(bad));
  assert.equal('codAmount' in normalizeBosta({ ...DELIVERED, cod: 10.255 }), false);
  assert.equal('codAmount' in normalizeBosta({ ...DELIVERED, cod: undefined }), false);
  assert.equal('codAmount' in normalizeBosta({ ...DELIVERED, state: 41, cod: 100 }), false, 'the amount of a notice that is not a delivery is not passed on');
});

test('Bosta: the time stamp is read only when its unit is certain (13 digits = milliseconds, 10 = seconds); otherwise the database uses the arrival time', () => {
  assert.equal(bostaTime(1689252908261), '2023-07-13T12:55:08.261Z');
  assert.equal(bostaTime(1689252908), '2023-07-13T12:55:08.000Z');
  for (const odd of [168925290826, 16892529082610, 0, -5, 1.5, '1689252908261', null, undefined, NaN]) assert.equal(bostaTime(odd), null, String(odd));
  assert.equal(normalizeBosta({ ...DELIVERED, timeStamp: 12345 }).occurredAt, null);
});

test('Bosta: the event key is the same for a repeat of one state change and different for another state, another type or another attempt', () => {
  const key = (patch) => normalizeBosta({ ...DELIVERED, ...patch }).eventKey;
  assert.equal(key({}), key({ isConfirmedDelivery: false, cod: 1 }), 'a resend with the same state and time is the same event');
  assert.notEqual(key({}), key({ state: 41 }));
  assert.notEqual(key({}), key({ type: 'FXF_SEND' }));
  assert.notEqual(key({}), key({ timeStamp: 1689252999999 }));
  const noStamp = (attempts) => normalizeBosta({ ...DELIVERED, state: 47, timeStamp: undefined, numberOfAttempts: attempts }).eventKey;
  assert.notEqual(noStamp(1), noStamp(2), 'without a time stamp two attempts are two events');
  assert.ok(key({ trackingNumber: 'x'.repeat(400) }).length <= 300);
});

test('Bosta: an exception keeps its reason and code as the note; a lost or damaged shipment is an alert with no status; a reference that is not ours is passed as it is', () => {
  const exception = normalizeBosta({ ...DELIVERED, state: 47, exceptionReason: 'Customer not available', exceptionCode: 12, cod: undefined });
  assert.equal(exception.status, 'delayed');
  assert.equal(exception.note, 'Customer not available (12)');
  assert.equal(normalizeBosta({ ...DELIVERED, state: 47, exceptionReason: '' }).note, 'استثناء من شركة الشحن');
  assert.equal(normalizeBosta({ ...DELIVERED, state: 47, exceptionReason: 'x'.repeat(500) }).note.length, 300);
  const lost = normalizeBosta({ ...DELIVERED, state: 100 });
  assert.equal(lost.status, null);
  assert.equal(lost.alert, 'lost');
  assert.equal(normalizeBosta({ ...DELIVERED, state: 101 }).alert, 'damaged');
  assert.equal(normalizeBosta({ ...DELIVERED, state: 102 }).status, null);
  assert.equal('alert' in normalizeBosta({ ...DELIVERED, state: 102 }), false);
  assert.equal(normalizeBosta({ ...DELIVERED, businessReference: 'ORDER-77' }).reference, 'ORDER-77', 'the database decides what is Élan\'s (only ELN-… is traced)');
  assert.equal(normalizeBosta({ ...DELIVERED, businessReference: undefined }).reference, '');
});

test('Bosta: something that is not a shipment notice is ignored, whatever else it carries', () => {
  for (const body of [{}, { state: 45 }, { trackingNumber: 1 }, { trackingNumber: 1, state: '45' }, { trackingNumber: 1, state: 4.5 }, { trackingNumber: '', state: 45 }, { trackingNumber: null, state: 45 }]) {
    assert.deepEqual(normalizeBosta(body), { ignored: 'not_a_shipment_notice' }, JSON.stringify(body));
  }
});

/* ---------- the door ---------- */
test('a notice with the right secret reaches the database with the channel and the event, and the secret itself never does (only its hash)', async () => {
  const calls = installDatabase();
  const out = await call(notice());
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true, duplicate: false, applied: true });
  assert.deepEqual(rpcNames(calls), ['carrier_channel_by_secret', 'record_carrier_event']);
  assert.deepEqual(calls[0].body, { p_carrier: 'bosta', p_secret_hash: SECRET_HASH });
  assert.equal(calls[1].body.p_channel_id, CHANNEL.channel_id);
  assert.deepEqual(calls[1].body.p_event, normalizeBosta(DELIVERED));
  assert.equal(calls[1].headers.Authorization, 'Bearer service-key-must-never-be-echoed');
  for (const c of calls) assert.equal(c.raw.includes(SECRET), false, 'the secret is never sent on');
  assert.doesNotMatch(JSON.stringify(out.body), /service-key|unit-test-carrier-secret/);
});

test('the secret may come in Authorization (bare or Bearer) as well as in X-Elan-Carrier-Secret', async () => {
  for (const headers of [{ authorization: SECRET }, { authorization: `Bearer ${SECRET}` }, { 'x-elan-carrier-secret': SECRET }]) {
    const calls = installDatabase();
    const out = await call(notice(DELIVERED, headers));
    assert.equal(out.status, 200, JSON.stringify(headers));
    assert.equal(calls[0].body.p_secret_hash, SECRET_HASH);
  }
});

test('no secret, a wrong secret and a disabled channel are one answer, and a missing secret never touches the database', async () => {
  let calls = installDatabase();
  let out = await call(notice(DELIVERED, {}));
  assert.equal(out.status, 401);
  assert.equal(calls.length, 0, 'no secret is refused before any database call');
  const noSecretBody = out.body;
  calls = installDatabase({ channels: [] });
  out = await call(notice(DELIVERED, { authorization: 'a-secret-no-channel-holds' }));
  assert.equal(out.status, 401);
  assert.deepEqual(rpcNames(calls), ['carrier_channel_by_secret'], 'an unknown secret records nothing');
  assert.deepEqual(out.body, { ok: false, error: 'invalid_secret' });
  assert.deepEqual(out.body, noSecretBody, 'the same body whether the secret is missing or unknown');
  // a disabled channel is not returned by the database lookup, so it answers like an unknown secret
  calls = installDatabase({ channels: [] });
  const disabled = await call(notice());
  assert.equal(disabled.status, 401);
  assert.deepEqual(disabled.body, noSecretBody, 'the same body for every cause');
  out = await call(notice(DELIVERED, { 'x-elan-carrier-secret': 'x'.repeat(513) }));
  assert.equal(out.status, 401, 'an absurd secret is refused before any lookup');
  assert.equal(calls.length, 1, 'only the disabled-channel attempt above reached the database');
});

test('a body that is not a shipment notice is answered 200 and recorded nowhere, but only after the secret is accepted; a bad body is 400 only for a known secret', async () => {
  let calls = installDatabase();
  let out = await call(notice({ hello: 'world' }));
  assert.deepEqual(out.body, { ok: true, ignored: 'not_a_shipment_notice' });
  assert.deepEqual(rpcNames(calls), ['carrier_channel_by_secret'], 'nothing is recorded');
  calls = installDatabase({ channels: [] });
  out = await call(notice({ hello: 'world' }, { authorization: 'wrong' }));
  assert.equal(out.status, 401, 'an unauthenticated caller learns nothing about what the door accepts');
  calls = installDatabase();
  out = await call(notice('not an object'));
  assert.equal(out.status, 400);
  out = await call(notice([1, 2]));
  assert.equal(out.status, 400);
  out = await call({ method: 'POST', headers: { 'x-real-ip': nextIp(), authorization: SECRET }, body: undefined });
  assert.equal(out.status, 400);
  assert.ok(calls.every((c) => c.name === 'carrier_channel_by_secret'));
  out = await call({ method: 'GET', headers: { 'x-real-ip': nextIp(), authorization: SECRET }, body: undefined });
  assert.equal(out.status, 405);
});

test('a repeated notice is answered as a duplicate with 200; whatever the database decided (applied or only kept) is 200 too', async () => {
  installDatabase({ record: () => jsonResponse({ outcome: 'duplicate', duplicate: true }) });
  let out = await call(notice());
  assert.deepEqual(out.body, { ok: true, duplicate: true, applied: false });
  for (const outcome of ['test_received', 'unmatched_reference', 'not_ours', 'waybill_conflict', 'ignored_out_of_order', 'state_rejected', 'logged_only']) {
    installDatabase({ record: () => jsonResponse({ outcome, applied: false }) });
    out = await call(notice());
    assert.equal(out.status, 200, outcome);
    assert.deepEqual(out.body, { ok: true, duplicate: false, applied: false }, 'the answer never says which outcome (nothing about orders leaks)');
  }
});

test('a genuine notice the database finds unusable is not retried and not stored (its hash is logged, never its content); our own failures answer 502 so the carrier may send it again', async () => {
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    for (const message of ['Invalid event key', 'Invalid waybill', 'Invalid reference', 'Invalid state code', 'Invalid amount']) {
      installDatabase({ record: () => new Response(JSON.stringify({ code: 'P0001', message }), { status: 400 }) });
      const out = await call(notice());
      assert.equal(out.status, 200, message);
      assert.deepEqual(out.body, { ok: true, ignored: 'unusable' });
    }
    assert.ok(logged.some((line) => line.includes(DELIVERED_HASH)), 'the notice is identifiable by its hash');
    assert.ok(logged.every((line) => !line.includes(TRACKING) && !line.includes('48089608') && !line.includes(SECRET)), 'no content of the notice is logged');

    installDatabase({ record: () => new Response(JSON.stringify({ code: '42P01', message: 'relation "secret_internal_table" does not exist' }), { status: 500 }) });
    let out = await call(notice());
    assert.equal(out.status, 502);
    assert.deepEqual(out.body, { ok: false, error: 'carrier_notice_failed' });
    assert.doesNotMatch(JSON.stringify(out.body), /secret_internal_table/);

    installDatabase({ channels: () => new Response('boom', { status: 500 }) });
    out = await call(notice());
    assert.equal(out.status, 502, 'the lookup being unreadable is our failure, never "invalid secret"');

    installDatabase({ record: () => new Response(JSON.stringify({ code: 'P0001', message: 'Carrier channel not found' }), { status: 400 }) });
    out = await call(notice());
    assert.equal(out.status, 401, 'a channel switched off between the two calls answers like an unknown secret');

    global.fetch = async () => { throw new Error('network down'); };
    out = await call(notice());
    assert.equal(out.status, 502);
  } finally {
    console.error = originalError;
  }
});

test('the rate limit counts per caller address before any database call', async () => {
  const calls = installDatabase();
  const ip = '203.0.113.99';
  let last;
  for (let i = 0; i < 901; i += 1) last = await call({ ...notice(), headers: { 'x-real-ip': ip } });
  assert.equal(last.status, 429);
  assert.ok(last.headers['retry-after']);
  assert.equal(calls.length, 0, 'attempts without a secret never reach the database, and the 901st is refused before anything else');
});

test('the files of the stage: the Bosta endpoint exists and is registered, the registry lists the carriers, and no code logs a secret or a body', () => {
  const registry = fs.readFileSync(path.join(root, 'cloudflare', 'api-registry.js'), 'utf8');
  assert.match(registry, /'carrier-notice-bosta'/);
  assert.ok(fs.existsSync(path.join(root, 'api', 'carrier-notice-bosta.js')));
  assert.deepEqual(Object.keys(CARRIERS), ['bosta']);
  assert.equal(CARRIERS.bosta.name, 'bosta');
  for (const file of ['lib/carriers.js', 'lib/carrier-notice.js', 'api/carrier-notice-bosta.js']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, /console\.(log|error|warn)\([^)]*(secret|req\.body|\bbody\b)/i, `${file} logs no secret and no body`);
  }
  assert.equal(crypto.createHash('sha256').update('').digest('hex').length, 64);
});
