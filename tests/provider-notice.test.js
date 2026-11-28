// Stage 2: a payment provider's own signed notice (lib/payment-channels.js, lib/provider-notice.js, /api/provider-payment-paymob, /api/provider-payment-kashier).
// The database rules behind them are tested in tests/neutral-payment-confirmation.test.sql (on the live database, rolled back). Here: the seal of each provider is
// computed independently (the expected values below were produced with Python's hmac, not with this code), a forged or altered notice never reaches
// record_channel_event, only the keys of the right merchants are tried, nothing leaks about which orders or merchants exist, and a notice that is genuine but
// unusable is kept for the admin instead of lost. No real key, no real order.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const channels = require(path.join(root, 'lib', 'payment-channels'));
const { PROVIDERS, centsToAmount, decimalAmount, paymobSealString, kashierSealString, hmacHex } = channels;
const paymobHandler = require(path.join(root, 'api', 'provider-payment-paymob'));
const kashierHandler = require(path.join(root, 'api', 'provider-payment-kashier'));

process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key-must-never-be-echoed';

const TRACKING = 'ELN-20261128-000001';
const PAYMOB_KEY = 'unit-test-paymob-hmac-secret';
const KASHIER_KEY = 'unit-test-kashier-payment-api-key';

const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
function recorder() { const out = { headers: {} }; return { out, status(n) { out.status = n; return this; }, setHeader(name, value) { out.headers[name.toLowerCase()] = value; return this; }, json(body) { out.body = body; return this; }, end() { return this; } }; }
async function call(handler, req) { const res = recorder(); await handler(req, res); return res.out; }
let ipCounter = 0;
const nextIp = () => { ipCounter += 1; return `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`; };

/* A fake database: payment_channel_candidates answers with the given rows, record_channel_event with the given function. */
function installDatabase({ candidates = [], record } = {}) {
  const calls = [];
  global.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const entry = { name: url.pathname.replace('/rest/v1/rpc/', ''), headers: options.headers || {}, body: options.body ? JSON.parse(options.body) : null };
    calls.push(entry);
    if (entry.name === 'payment_channel_candidates') return typeof candidates === 'function' ? candidates(entry) : jsonResponse(candidates);
    if (entry.name === 'record_channel_event') return record ? record(entry) : jsonResponse({ duplicate: false, applied: true, outcome: 'applied' });
    throw new Error(`unexpected request to ${url.pathname}`);
  };
  return calls;
}
const rpcNames = (calls) => calls.map((c) => c.name);

/* ---------- Paymob ---------- */
const PAYMOB_OBJ = {
  id: 123456, pending: false, amount_cents: 27050, success: true, is_auth: false, is_capture: false, is_standalone_payment: true, is_voided: false, is_refunded: false,
  is_3d_secure: true, integration_id: 4001, has_parent_transaction: false, order: { id: 98765, merchant_order_id: TRACKING }, created_at: '2026-11-28T10:15:30.123456',
  currency: 'EGP', error_occured: false, owner: 555, source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, data: { message: 'Approved' }
};
const PAYMOB_SEAL = 'd8becaa996b1ea2bb1dc8a7e22c03362529f0a8b2b49738b2c4aa4fa925c33957a24956ba745a39e8e34871a1d8f45f3b5c0528cb048a164bfa1859e02c2d637';
const paymobReq = (obj = PAYMOB_OBJ, { hmac = PAYMOB_SEAL, key = null } = {}) => ({
  method: 'POST', headers: { 'x-real-ip': nextIp() }, query: { hmac: key ? hmacHex('sha512', key, paymobSealString(obj)) : hmac }, body: { type: 'TRANSACTION', obj }
});

test('the HMAC helpers match the published test vectors (RFC 4231 case 2), so the seals below rest on a correct primitive', () => {
  assert.equal(hmacHex('sha256', 'Jefe', 'what do ya want for nothing?'), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  assert.equal(hmacHex('sha512', 'Jefe', 'what do ya want for nothing?'),
    '164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737');
});

test('Paymob: the string that is sealed is the twenty documented fields in order, and its HMAC-SHA512 equals the independently computed value', () => {
  assert.equal(paymobSealString(PAYMOB_OBJ), '270502026-11-28T10:15:30.123456EGPfalsefalse1234564001truefalsefalsefalsetruefalse98765555false2346MasterCardcardtrue');
  assert.equal(channels.PAYMOB_SEAL_FIELDS.length, 20);
  assert.equal(hmacHex('sha512', PAYMOB_KEY, paymobSealString(PAYMOB_OBJ)), PAYMOB_SEAL);
  const parsed = PROVIDERS.paymob.parse(paymobReq());
  assert.equal(PROVIDERS.paymob.verify(paymobReq(), parsed, PAYMOB_KEY), true);
  assert.equal(PROVIDERS.paymob.verify(paymobReq(), parsed, 'another-merchants-secret'), false, 'another merchant\'s key does not verify it');
  assert.equal(PROVIDERS.paymob.verify(paymobReq(PAYMOB_OBJ, { hmac: PAYMOB_SEAL.toUpperCase() }), parsed, PAYMOB_KEY), true, 'the hex case does not matter');
  assert.equal(PROVIDERS.paymob.verify(paymobReq(PAYMOB_OBJ, { hmac: '' }), parsed, PAYMOB_KEY), false, 'no hmac');
  assert.equal(PROVIDERS.paymob.verify(paymobReq(PAYMOB_OBJ, { hmac: PAYMOB_SEAL.slice(0, -2) + '00' }), parsed, PAYMOB_KEY), false, 'one changed digit');
  assert.equal(PROVIDERS.paymob.verify(paymobReq(), parsed, ''), false, 'an empty key never verifies');
});

test('Paymob: a change to any sealed field breaks the seal; the order reference is NOT sealed by Paymob, which the notes of the file and the database cover', () => {
  const parsedOf = (obj) => PROVIDERS.paymob.parse({ body: { type: 'TRANSACTION', obj } });
  for (const [label, obj] of [
    ['amount', { ...PAYMOB_OBJ, amount_cents: 100 }],
    ['currency', { ...PAYMOB_OBJ, currency: 'USD' }],
    ['transaction id', { ...PAYMOB_OBJ, id: 999 }],
    ['success flag', { ...PAYMOB_OBJ, success: false }],
    ['pending flag', { ...PAYMOB_OBJ, pending: true }],
    ['refund flag', { ...PAYMOB_OBJ, is_refunded: true }],
    ['source type', { ...PAYMOB_OBJ, source_data: { ...PAYMOB_OBJ.source_data, type: 'wallet' } }]
  ]) assert.equal(PROVIDERS.paymob.verify(paymobReq(), parsedOf(obj), PAYMOB_KEY), false, `${label} is sealed`);
  const otherReference = { ...PAYMOB_OBJ, order: { ...PAYMOB_OBJ.order, merchant_order_id: 'ELN-20261128-000099' } };
  assert.equal(PROVIDERS.paymob.verify(paymobReq(), parsedOf(otherReference), PAYMOB_KEY), true, 'documented limit: Paymob does not seal merchant_order_id');
});

test('Paymob: a notice becomes Élan\'s event with the amount from the piastres, the reference from the merchant order id, and a stable event id', () => {
  const event = PROVIDERS.paymob.normalize(PROVIDERS.paymob.parse(paymobReq()));
  assert.deepEqual(event, { eventId: 'paymob:123456:succeeded', eventType: 'payment.succeeded', trackingNumber: TRACKING, providerTransactionId: '123456', amount: '270.50', currency: 'EGP', paymentMethod: 'card', reason: '' });
  const failed = PROVIDERS.paymob.normalize(PROVIDERS.paymob.parse({ body: { type: 'TRANSACTION', obj: { ...PAYMOB_OBJ, success: false, data: { message: 'Insufficient\nfunds' } } } }));
  assert.equal(failed.eventType, 'payment.failed');
  assert.equal(failed.reason, 'Insufficient funds', 'control characters are cleaned');
  assert.equal(failed.eventId, 'paymob:123456:failed');
  for (const [label, obj] of [['refund', { is_refunded: true }], ['void', { is_voided: true }], ['authorisation only', { is_auth: true, is_capture: false }]]) {
    assert.equal(PROVIDERS.paymob.normalize(PROVIDERS.paymob.parse({ body: { type: 'TRANSACTION', obj: { ...PAYMOB_OBJ, ...obj } } })).eventType, 'unsupported', label);
  }
  assert.deepEqual(PROVIDERS.paymob.normalize(PROVIDERS.paymob.parse({ body: { type: 'TRANSACTION', obj: { ...PAYMOB_OBJ, pending: true } } })), { ignored: 'pending' });
  assert.equal(PROVIDERS.paymob.normalize(PROVIDERS.paymob.parse({ body: { type: 'TRANSACTION', obj: { ...PAYMOB_OBJ, source_data: { type: 'wallet' } } } })).paymentMethod, 'other');
  assert.deepEqual(PROVIDERS.paymob.parse({ body: { type: 'TOKEN', obj: {} } }), { ignored: 'not_a_transaction' });
  assert.equal(PROVIDERS.paymob.parse({ body: { type: 'TRANSACTION', obj: { ...PAYMOB_OBJ, order: { id: 1, merchant_order_id: 'has space;drop' } } } }).reference, '', 'an odd reference is never passed on');
});

/* ---------- Kashier ---------- */
const KASHIER_DATA = { merchantOrderId: TRACKING, amount: '270.50', currency: 'EGP', status: 'SUCCESS', transactionId: 'TX-123-456', method: 'card',
  signatureKeys: ['merchantOrderId', 'amount', 'currency', 'status', 'transactionId', 'method'] };
const KASHIER_SEAL = '1af4c80ca3e1a42d5d9e9407a0a2cfacc9b7fe88fa7da136711782edb83bc7c6';
const kashierReq = (data = KASHIER_DATA, { signature = KASHIER_SEAL, event = 'pay' } = {}) => ({ method: 'POST', headers: { 'x-real-ip': nextIp(), 'x-kashier-signature': signature }, body: { event, data } });

test('Kashier: the sealed string is the listed keys sorted as key=value, and its HMAC-SHA256 equals the independently computed value', () => {
  assert.equal(kashierSealString(KASHIER_DATA, KASHIER_DATA.signatureKeys), 'amount=270.50&currency=EGP&merchantOrderId=ELN-20261128-000001&method=card&status=SUCCESS&transactionId=TX-123-456');
  assert.equal(hmacHex('sha256', KASHIER_KEY, kashierSealString(KASHIER_DATA, KASHIER_DATA.signatureKeys)), KASHIER_SEAL);
  const parsed = PROVIDERS.kashier.parse(kashierReq());
  assert.equal(PROVIDERS.kashier.verify(kashierReq(), parsed, KASHIER_KEY), true);
  assert.equal(PROVIDERS.kashier.verify(kashierReq(), parsed, 'another-merchants-key'), false);
  assert.equal(PROVIDERS.kashier.verify(kashierReq(KASHIER_DATA, { signature: '' }), parsed, KASHIER_KEY), false);
  assert.equal(PROVIDERS.kashier.verify(kashierReq(KASHIER_DATA, { signature: KASHIER_SEAL.slice(0, -1) + '0' }), parsed, KASHIER_KEY), false);
  assert.equal(kashierSealString({ a: 'x y&z' }, ['a']), 'a=x%20y%26z', 'values are percent-encoded');
});

test('Kashier: the sender\'s own list of sealed keys must cover the reference, amount, currency, status and transaction id, or the notice is refused', () => {
  for (const missing of channels.KASHIER_REQUIRED_KEYS) {
    const keys = KASHIER_DATA.signatureKeys.filter((k) => k !== missing);
    const data = { ...KASHIER_DATA, signatureKeys: keys };
    const signature = hmacHex('sha256', KASHIER_KEY, kashierSealString(data, keys));
    const req = kashierReq(data, { signature });
    assert.equal(PROVIDERS.kashier.verify(req, PROVIDERS.kashier.parse(req), KASHIER_KEY), false, `a seal that leaves out ${missing} is refused even though it is a correct HMAC`);
  }
  // a changed field that IS sealed breaks the seal
  for (const change of [{ amount: '1.00' }, { merchantOrderId: 'ELN-20261128-000099' }, { status: 'FAILURE' }, { transactionId: 'TX-other' }, { currency: 'USD' }]) {
    const req = kashierReq({ ...KASHIER_DATA, ...change });
    assert.equal(PROVIDERS.kashier.verify(req, PROVIDERS.kashier.parse(req), KASHIER_KEY), false, JSON.stringify(change));
  }
  for (const bad of [undefined, [], 'amount', ['a'.repeat(81)], ['bad key'], Array.from({ length: 61 }, (_, i) => `k${i}`)]) {
    const req = kashierReq({ ...KASHIER_DATA, signatureKeys: bad });
    assert.equal(PROVIDERS.kashier.verify(req, PROVIDERS.kashier.parse(req), KASHIER_KEY), false, 'malformed list of keys');
  }
  const nested = { ...KASHIER_DATA, signatureKeys: [...KASHIER_DATA.signatureKeys, 'extra'], extra: { a: 1 } };
  const nestedReq = kashierReq(nested);
  assert.equal(PROVIDERS.kashier.verify(nestedReq, PROVIDERS.kashier.parse(nestedReq), KASHIER_KEY), false, 'a sealed value that is an object cannot be reproduced, so it is refused');
});

test('Kashier: a notice becomes Élan\'s event; a refund or another kind is unsupported, pending is ignored, the failure reason is kept in one language', () => {
  const event = PROVIDERS.kashier.normalize(PROVIDERS.kashier.parse(kashierReq()));
  assert.deepEqual(event, { eventId: 'kashier:TX-123-456:succeeded', eventType: 'payment.succeeded', trackingNumber: TRACKING, providerTransactionId: 'TX-123-456', amount: '270.50', currency: 'EGP', paymentMethod: 'card', reason: '' });
  const failed = PROVIDERS.kashier.normalize(PROVIDERS.kashier.parse(kashierReq({ ...KASHIER_DATA, status: 'FAILURE', transactionResponseMessage: { en: 'Card declined', ar: 'تم رفض البطاقة' } })));
  assert.equal(failed.eventType, 'payment.failed');
  assert.equal(failed.reason, 'Card declined');
  assert.equal(PROVIDERS.kashier.normalize(PROVIDERS.kashier.parse(kashierReq(KASHIER_DATA, { event: 'refund' }))).eventType, 'unsupported');
  assert.deepEqual(PROVIDERS.kashier.normalize(PROVIDERS.kashier.parse(kashierReq({ ...KASHIER_DATA, status: 'PENDING' }))), { ignored: 'pending' });
  assert.equal(PROVIDERS.kashier.normalize(PROVIDERS.kashier.parse(kashierReq({ ...KASHIER_DATA, method: 'wallet' }))).paymentMethod, 'other');
  assert.deepEqual(PROVIDERS.kashier.parse({ body: { event: 'pay' } }), { ignored: 'not_a_notice' });
});

test('amounts: piastres and decimals become exact two-decimal strings, and anything that is not an exact amount is null (never rounded)', () => {
  assert.equal(centsToAmount(27050), '270.50');
  assert.equal(centsToAmount('5'), '0.05');
  assert.equal(centsToAmount('100'), '1.00');
  for (const bad of [-1, '12.5', '', null, 'abc', '123456789012']) assert.equal(centsToAmount(bad), null, String(bad));
  assert.equal(decimalAmount('270.5'), '270.50');
  assert.equal(decimalAmount(270.5), '270.50');
  assert.equal(decimalAmount('270'), '270.00');
  assert.equal(decimalAmount('270.500'), '270.50');
  for (const bad of ['270.505', '-1', '1e3', '', null, 'abc', '1234567890']) assert.equal(decimalAmount(bad), null, String(bad));
});

/* ---------- the endpoint ---------- */
const CHANNEL_A = { channel_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', store_id: '11111111-1111-4111-8111-111111111111', verification_key: 'merchant-a-other-key', status: 'verified', order_found: false };
const CHANNEL_B = { channel_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', store_id: '22222222-2222-4222-8222-222222222222', verification_key: PAYMOB_KEY, status: 'verified', order_found: true };

test('a genuine Paymob notice: only the keys of the candidates are tried, the one that verifies receives the normalised event, and the answer is 200', async () => {
  const calls = installDatabase({ candidates: [CHANNEL_A, CHANNEL_B] });
  const out = await call(paymobHandler, paymobReq());
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true, duplicate: false, applied: true });
  assert.deepEqual(rpcNames(calls), ['payment_channel_candidates', 'record_channel_event']);
  assert.deepEqual(calls[0].body, { p_provider: 'paymob', p_reference: TRACKING });
  assert.equal(calls[1].body.p_channel_id, CHANNEL_B.channel_id, 'the channel whose key verified, not the first candidate');
  assert.deepEqual(calls[1].body.p_event, { eventId: 'paymob:123456:succeeded', eventType: 'payment.succeeded', trackingNumber: TRACKING, providerTransactionId: '123456', amount: '270.50', currency: 'EGP', paymentMethod: 'card', reason: '' });
  assert.equal(calls[1].headers.Authorization, 'Bearer service-key-must-never-be-echoed');
  assert.doesNotMatch(JSON.stringify(out.body), /service-key|merchant-a-other-key/);
});

test('a genuine Kashier notice reaches the database the same way', async () => {
  const calls = installDatabase({ candidates: [{ ...CHANNEL_B, verification_key: KASHIER_KEY }] });
  const out = await call(kashierHandler, kashierReq());
  assert.equal(out.status, 200);
  assert.deepEqual(rpcNames(calls), ['payment_channel_candidates', 'record_channel_event']);
  assert.equal(calls[0].body.p_provider, 'kashier');
  assert.equal(calls[1].body.p_event.eventId, 'kashier:TX-123-456:succeeded');
});

test('a forged, re-keyed or altered notice never reaches record_channel_event, and the answer is the same whether the order or the merchant exists', async () => {
  const cases = [
    ['sealed with a key nobody gave us', paymobReq(PAYMOB_OBJ, { key: 'attacker-key' }), [CHANNEL_B]],
    ['no seal at all', paymobReq(PAYMOB_OBJ, { hmac: '' }), [CHANNEL_B]],
    ['amount changed after sealing', paymobReq({ ...PAYMOB_OBJ, amount_cents: 100 }), [CHANNEL_B]],
    ['no channel exists for the provider', paymobReq(), []],
    ['only a merchant with another key', paymobReq(), [CHANNEL_A]]
  ];
  const answers = new Set();
  for (const [label, req, candidates] of cases) {
    const calls = installDatabase({ candidates });
    const out = await call(paymobHandler, req);
    assert.equal(out.status, 401, label);
    answers.add(JSON.stringify(out.body));
    assert.deepEqual(rpcNames(calls), ['payment_channel_candidates'], `${label}: nothing is recorded`);
  }
  assert.equal(answers.size, 1, 'one answer for every cause');
  assert.deepEqual(JSON.parse([...answers][0]), { ok: false, error: 'invalid_signature' });
});

test('a payment still pending, a notice of another kind, a wrong method and a bad body never touch the database or reveal anything', async () => {
  let calls = installDatabase({ candidates: [CHANNEL_B] });
  let out = await call(paymobHandler, paymobReq({ ...PAYMOB_OBJ, pending: true }, { key: PAYMOB_KEY }));
  assert.deepEqual(out.body, { ok: true, ignored: 'pending' });
  assert.deepEqual(rpcNames(calls), ['payment_channel_candidates'], 'pending is answered after the seal is verified and records nothing');
  calls = installDatabase({ candidates: [CHANNEL_B] });
  out = await call(paymobHandler, { method: 'POST', headers: { 'x-real-ip': nextIp() }, query: {}, body: { type: 'TOKEN', obj: {} } });
  assert.deepEqual(out.body, { ok: true, ignored: 'not_a_transaction' });
  assert.equal(calls.length, 0);
  out = await call(paymobHandler, { method: 'GET', headers: { 'x-real-ip': nextIp() }, query: {}, body: undefined });
  assert.equal(out.status, 405);
  out = await call(paymobHandler, { method: 'POST', headers: { 'x-real-ip': nextIp() }, query: {}, body: 'not an object' });
  assert.equal(out.status, 400);
  assert.equal(calls.length, 0);
});

test('a repeated notice is answered as a duplicate with 200, and a refund is kept as unsupported', async () => {
  installDatabase({ candidates: [CHANNEL_B], record: () => jsonResponse({ duplicate: true, applied: false, outcome: 'applied' }) });
  let out = await call(paymobHandler, paymobReq());
  assert.deepEqual(out.body, { ok: true, duplicate: true, applied: false });
  const calls = installDatabase({ candidates: [CHANNEL_B] });
  out = await call(paymobHandler, paymobReq({ ...PAYMOB_OBJ, is_refunded: true }, { key: PAYMOB_KEY }));
  assert.equal(out.status, 200);
  assert.equal(calls[1].body.p_event.eventType, 'unsupported');
});

test('a genuine notice the database finds unusable is kept for the admin as unsupported, not lost; our own failures answer 502 so the provider sends it again', async () => {
  let attempts = 0;
  const calls = installDatabase({ candidates: [CHANNEL_B], record: (entry) => {
    attempts += 1;
    if (attempts === 1) return new Response(JSON.stringify({ code: 'P0001', message: 'Invalid amount' }), { status: 400 });
    return jsonResponse({ duplicate: false, applied: false, outcome: 'unsupported_kind' });
  } });
  let out = await call(paymobHandler, paymobReq());
  assert.equal(out.status, 200);
  assert.equal(calls.filter((c) => c.name === 'record_channel_event').length, 2);
  assert.equal(calls[2].body.p_event.eventType, 'unsupported');
  assert.equal(calls[2].body.p_event.amount, null);
  assert.equal(calls[2].body.p_event.eventId, 'paymob:123456:succeeded', 'the same event id, so a later copy is still a duplicate');

  installDatabase({ candidates: [CHANNEL_B], record: () => new Response(JSON.stringify({ code: '42P01', message: 'relation "secret_internal_table" does not exist' }), { status: 500 }) });
  out = await call(paymobHandler, paymobReq());
  assert.equal(out.status, 502);
  assert.deepEqual(out.body, { ok: false, error: 'provider_notice_failed' });
  assert.doesNotMatch(JSON.stringify(out.body), /secret_internal_table/);

  installDatabase({ candidates: () => new Response('boom', { status: 500 }) });
  out = await call(paymobHandler, paymobReq());
  assert.equal(out.status, 502, 'candidates unreadable is our failure, never "invalid signature"');

  installDatabase({ candidates: [CHANNEL_B], record: () => new Response(JSON.stringify({ code: 'P0001', message: 'Payment channel not found' }), { status: 400 }) });
  out = await call(paymobHandler, paymobReq());
  assert.equal(out.status, 401, 'a channel switched off between the two calls answers like any unverifiable notice');
});

test('the rate limit counts per caller address before any database call', async () => {
  const calls = installDatabase({ candidates: [] });
  const ip = '203.0.113.77';
  let last;
  for (let i = 0; i < 601; i += 1) last = await call(paymobHandler, { ...paymobReq(), headers: { 'x-real-ip': ip } });
  assert.equal(last.status, 429);
  assert.ok(last.headers['retry-after']);
  assert.equal(calls.length, 600, 'the 601st attempt never reached the database');
});

test('the files of the stage: the provider endpoints exist and are registered, the old merchant "paid" door is gone, and the seal code never logs a key', () => {
  const fs = require('node:fs');
  const registry = fs.readFileSync(path.join(root, 'cloudflare', 'api-registry.js'), 'utf8');
  for (const name of ['provider-payment-paymob', 'provider-payment-kashier', 'merchant-cod-selection']) assert.match(registry, new RegExp(`'${name}'`));
  assert.doesNotMatch(registry, /merchant-payment-event/);
  assert.equal(fs.existsSync(path.join(root, 'api', 'merchant-payment-event.js')), false);
  for (const file of ['lib/payment-channels.js', 'lib/provider-notice.js']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, /console\.(log|error|warn)\([^)]*(verification_key|key\b)/i, `${file} logs no key`);
  }
  assert.equal(crypto.timingSafeEqual(Buffer.from('aa', 'hex'), Buffer.from('aa', 'hex')), true);
});
