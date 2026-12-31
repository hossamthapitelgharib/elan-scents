// lib/merchant-dispatcher.js: the outgoing side of step 3 of docs/purchase-flow-final.ar.md. Élan signs the order and sends it to the
// merchant's own address, the merchant answers by itself within ten seconds, and every way this can go wrong is classified for the
// database (claim_merchant_deliveries / finish_merchant_delivery, tested live in tests/stage1-send-review-window.test.sql).
// A small "merchant simulator" stands in for the store, and a small fake of the two database functions for Supabase. Nothing real is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const dispatcher = require('../lib/merchant-dispatcher');
const { verify } = require('../lib/store-webhook-signature');

const SECRET = 'merchant-shared-secret-0001';
const STORE_ID = 'f6ab1d8d-1087-4112-8976-1210d1ec8c55';
const REQUEST_ID = '0d3b6f0a-1d6e-4c41-9e0c-4f6c3d1b2a77';
const DELIVERY_ID = '9a5c1f6e-8b0f-4b79-b3a9-2f6d7c5e1a10';
const ENDPOINT = 'https://orders.merchant-store.com/elan/orders';
const ORDER_PAYLOAD = {
  type: 'elan_order', version: 1, elanOrderId: REQUEST_ID, trackingNumber: 'ELN-20261117-000001',
  store: { id: STORE_ID, name: 'Merchant Store' }, customer: { name: 'Test Customer One', phone: '01000000000' },
  items: [{ lineId: 'l1', platformOrderNumber: 'ELN-20261117-000001-1', productName: 'Test Perfume', sizeLabel: '100ml', quantity: 2, unitPrice: 100, lineTotal: 200 }],
  subtotal: 200, shipping: null, currency: 'EGP', createdAt: '2026-11-17T10:00:00Z'
};

function job(overrides = {}) {
  return {
    deliveryId: DELIVERY_ID, attemptNo: 1, kind: 'order', maxAttempts: 6, storeId: STORE_ID, endpoint: ENDPOINT, secret: SECRET,
    requestId: REQUEST_ID, trackingNumber: ORDER_PAYLOAD.trackingNumber, payload: ORDER_PAYLOAD, cancel: null, ...overrides
  };
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function asRequest(call) {
  const headers = {};
  for (const [key, value] of Object.entries(call.options.headers)) headers[key.toLowerCase()] = value;
  return { headers, body: call.options.body };
}

// A store that follows the rules: it verifies the signature the way lib/store-webhook-signature.js does and answers like the contract says.
function merchant(reply, { status = 200, check = true } = {}) {
  const seen = [];
  const fetchImpl = async (url, options) => {
    const call = { url, options };
    seen.push(call);
    if (check) {
      const verdict = verify(asRequest(call), SECRET);
      if (!verdict.ok) return json({ error: verdict.error }, 401);
    }
    return typeof reply === 'function' ? reply(JSON.parse(options.body), call) : json(reply, status);
  };
  return { fetchImpl, seen };
}

test('an endpoint must be https on the default port with a real host name; addresses that point inside are refused', () => {
  assert.equal(dispatcher.safeEndpoint('https://orders.merchant-store.com/elan/orders'), 'https://orders.merchant-store.com/elan/orders');
  for (const bad of [
    '', 'not a url', 'http://orders.merchant-store.com/x', 'ftp://orders.merchant-store.com/x', 'https://user:pass@orders.merchant-store.com/x',
    'https://orders.merchant-store.com:8443/x', 'https://localhost/x', 'https://shop.localhost/x', 'https://intranet/x', 'https://127.0.0.1/x',
    'https://10.0.0.5/x', 'https://2130706433/x', 'https://0x7f000001/x', 'https://[::1]/x', 'https://[2001:db8::1]/x', 'https://db.internal/x',
    'https://printer.local/x', 'https://router.lan/x'
  ]) assert.equal(dispatcher.safeEndpoint(bad), null, bad);
});

test('the message is the frozen order for an order, and only the order, the reason and the time for a cancellation', () => {
  const order = dispatcher.buildMessage(job());
  assert.equal(order.event, 'order');
  assert.deepEqual(JSON.parse(order.body), {
    ...ORDER_PAYLOAD,
    returnUrls: {
      success: `https://elan-scents.hossamthapitelgharib.workers.dev/payment-return.html?o=${REQUEST_ID}&r=success`,
      cancel: `https://elan-scents.hossamthapitelgharib.workers.dev/payment-return.html?o=${REQUEST_ID}&r=cancel`,
      closed: `https://elan-scents.hossamthapitelgharib.workers.dev/payment-return.html?o=${REQUEST_ID}&r=closed`,
      failed: `https://elan-scents.hossamthapitelgharib.workers.dev/payment-return.html?o=${REQUEST_ID}&r=failed`
    }
  }, 'the order and the four addresses the merchant windows send the customer back to (done, cancelled, shut, payment failed)');
  const custom = dispatcher.returnUrls(REQUEST_ID, 'https://shop.example.com/');
  assert.equal(custom.success, `https://shop.example.com/payment-return.html?o=${REQUEST_ID}&r=success`);
  const cancel = dispatcher.buildMessage(job({ kind: 'cancel', payload: ORDER_PAYLOAD, cancel: { reason: 'payment_window_closed', cancelledAt: '2026-11-17T10:05:00Z' } }));
  assert.equal(cancel.event, 'order_cancelled');
  assert.deepEqual(JSON.parse(cancel.body), {
    type: 'elan_order_cancelled', version: 1, elanOrderId: REQUEST_ID, trackingNumber: ORDER_PAYLOAD.trackingNumber,
    reason: 'payment_window_closed', cancelledAt: '2026-11-17T10:05:00Z'
  });
  assert.doesNotMatch(cancel.body, /customer|phone|items/i, 'a cancellation does not repeat the customer or the products');
});

test('every message is signed with the store secret over timestamp, delivery:attempt and the exact body; the secret itself is never sent', async () => {
  const { fetchImpl, seen } = merchant({ decision: 'reject', reason: 'no stock' });
  const result = await dispatcher.sendJob(job({ attemptNo: 3 }), { fetchImpl });
  assert.equal(result.outcome, 'responded');
  assert.equal(seen.length, 1);
  const { url, options } = seen[0];
  assert.equal(url, ENDPOINT);
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'manual', 'a redirect is never followed');
  assert.ok(options.signal, 'the ten second limit is an abort signal');
  const headers = asRequest(seen[0]).headers;
  assert.equal(headers['x-store-id'], STORE_ID);
  assert.equal(headers['x-elan-event'], 'order');
  assert.equal(headers['x-webhook-id'], `${DELIVERY_ID}:3`);
  assert.equal(headers['x-elan-attempt'], '3');
  assert.equal(verify({ headers, body: options.body }, SECRET).ok, true, 'a store that checks the signature accepts it');
  assert.equal(verify({ headers, body: options.body + ' ' }, SECRET).ok, false, 'a changed body no longer matches');
  assert.equal(verify({ headers, body: options.body }, 'another-secret-entirely-1').ok, false, 'another secret no longer matches');
  const everything = JSON.stringify(options);
  assert.ok(!everything.includes(SECRET), 'the secret is used to sign and is not part of the request');
});

test('an approval with the merchant payment window is passed on, keeping only the decision fields', async () => {
  const { fetchImpl } = merchant({
    decision: 'approve', paymentWindowUrl: 'https://pay.merchant-store.com/w/abc', idleSeconds: 900, validitySeconds: 900, shipping: 50, total: 250,
    paymentMethods: [{ kind: 'cod' }], status: 'confirmed', trackingNumber: 'ELN-FORGED', eventId: 'forged', storeId: 'forged', extra: { nested: true }
  });
  const result = await dispatcher.sendJob(job(), { fetchImpl });
  assert.equal(result.outcome, 'responded');
  assert.equal(result.httpStatus, 200);
  assert.deepEqual(result.reply, { decision: 'approve', paymentWindowUrl: 'https://pay.merchant-store.com/w/abc', idleSeconds: 900 }, 'the idle time is the one number that travels on; a validity, a shipping amount and a total are the merchant\'s own inside its window and are not passed on');
});

test('a rejection carries its reason, cut to the length the database accepts', async () => {
  const { fetchImpl } = merchant({ decision: 'reject', reason: 'x'.repeat(900) });
  const result = await dispatcher.sendJob(job(), { fetchImpl });
  assert.equal(result.outcome, 'responded');
  assert.equal(result.reply.decision, 'reject');
  assert.equal(result.reply.reason.length, 500);
});

test('a reply with no decision is still a reply (the database records it as "no decision" and retries); it is not a transport failure', async () => {
  const { fetchImpl } = merchant({ ok: true });
  const result = await dispatcher.sendJob(job(), { fetchImpl });
  assert.deepEqual(result, { outcome: 'responded', httpStatus: 200, reply: {} });
});

test('every way a send can fail is classified, with a short detail that never holds what the merchant wrote', async () => {
  const cases = [
    ['signature refused (401)', () => json({ error: 'bad signature' }, 401), 'signature_rejected', 401],
    ['forbidden (403)', () => json({}, 403), 'signature_rejected', 403],
    ['server error (500)', () => new Response('Traceback: secret stack with password=hunter2', { status: 500 }), 'merchant_error', 500],
    ['not found (404)', () => json({}, 404), 'merchant_error', 404],
    ['redirect (302)', () => new Response('', { status: 302, headers: { Location: 'https://elsewhere.example.com/' } }), 'merchant_error', 302],
    ['reply that is not JSON', () => new Response('<html>ok</html>', { status: 200 }), 'invalid_response', 200],
    ['reply that is a list', () => json([1, 2, 3]), 'invalid_response', 200],
    ['reply that is a string', () => json('approve'), 'invalid_response', 200],
    ['reply that is far too large', () => new Response('{"decision":"approve","pad":"' + 'a'.repeat(dispatcher.MAX_REPLY_BYTES + 10) + '"}', { status: 200 }), 'invalid_response', 200]
  ];
  for (const [label, make, kind, http] of cases) {
    const result = await dispatcher.sendJob(job(), { fetchImpl: async () => make() });
    assert.equal(result.outcome, 'failed', label);
    assert.equal(result.failureKind, kind, label);
    assert.equal(result.httpStatus, http, label);
    assert.ok(result.detail && result.detail.length <= 60, label);
    assert.doesNotMatch(result.detail, /hunter2|Traceback|elsewhere/, `${label}: nothing the merchant wrote is kept`);
  }
});

test('no answer within the limit is a timeout; a refused or dropped connection is a network failure', async () => {
  const hangs = (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
  });
  const started = Date.now();
  const timeout = await dispatcher.sendJob(job(), { fetchImpl: hangs, timeoutMs: 60 });
  assert.deepEqual([timeout.outcome, timeout.failureKind], ['failed', 'timeout']);
  assert.ok(Date.now() - started < 2000, 'the wait ends at the limit');
  const down = await dispatcher.sendJob(job(), { fetchImpl: async () => { throw new TypeError('fetch failed: ECONNREFUSED'); } });
  assert.deepEqual([down.outcome, down.failureKind], ['failed', 'network']);
  assert.doesNotMatch(down.detail, /ECONNREFUSED/);
  assert.equal(dispatcher.SEND_TIMEOUT_MS, 10000, 'the contract says ten seconds');
});

test('an unsafe address is never called and counts as a network failure', async () => {
  let called = false;
  for (const endpoint of ['http://orders.merchant-store.com/x', 'https://127.0.0.1/x', null]) {
    const result = await dispatcher.sendJob(job({ endpoint }), { fetchImpl: async () => { called = true; return json({}); } });
    assert.deepEqual([result.outcome, result.failureKind], ['failed', 'network']);
  }
  assert.equal(called, false);
});

test('a cancellation is delivered once the merchant answers 2xx, whatever it says; an error answer is retried', async () => {
  const cancel = job({ kind: 'cancel', cancel: { reason: 'store_unresponsive', cancelledAt: '2026-11-17T10:01:00Z' } });
  const ok = await dispatcher.sendJob(cancel, { fetchImpl: async () => new Response('thanks', { status: 200 }) });
  assert.deepEqual(ok, { outcome: 'responded', httpStatus: 200 });
  const accepted = await dispatcher.sendJob(cancel, { fetchImpl: async () => new Response(null, { status: 204 }) });
  assert.equal(accepted.outcome, 'responded');
  const broken = await dispatcher.sendJob(cancel, { fetchImpl: async () => new Response('', { status: 503 }) });
  assert.deepEqual([broken.outcome, broken.failureKind], ['failed', 'merchant_error']);
});

// ---- the database side, faked: claim hands out jobs, finish records what the sender reports ----
function database(jobs, { failFinish = false, alerted = 2, closed = 0, reminders = [], failReminderFinish = false, failReminderClaim = false, discrepancies = [], failDiscrepancyClaim = false, claims = [], failClaimClaim = false, failClaimFinish = false, returns = [], failReturnClaim = false, failReturnFinish = false, tracking = [], failTrackingClaim = false } = {}) {
  const calls = [];
  const context = { supabaseUrl: 'https://test.supabase.co', serviceRoleKey: 'service-key-for-tests' };
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.origin === 'https://test.supabase.co') {
      const name = url.pathname.replace('/rest/v1/rpc/', '');
      const body = JSON.parse(options.body);
      calls.push({ name, body, headers: options.headers });
      if (name === 'claim_merchant_deliveries') return json(jobs);
      if (name === 'finish_merchant_delivery') return failFinish ? new Response('boom', { status: 500 }) : json({ ok: true });
      if (name === 'close_idle_payment_windows') return json(closed);
      if (name === 'alert_stale_payment_windows') return json(alerted);
      if (name === 'claim_notice_reminders') return failReminderClaim ? new Response('boom', { status: 500 }) : json(reminders);
      if (name === 'finish_notice_reminder') return failReminderFinish ? new Response('boom', { status: 500 }) : json({ ok: true });
      if (name === 'claim_commission_claim_sends') return failClaimClaim ? new Response('boom', { status: 500 }) : json(claims);
      if (name === 'finish_commission_claim_send') return failClaimFinish ? new Response('boom', { status: 500 }) : json({ ok: true });
      if (name === 'claim_return_request_sends') return failReturnClaim ? new Response('boom', { status: 500 }) : json(returns);
      if (name === 'finish_return_request_send') return failReturnFinish ? new Response('boom', { status: 500 }) : json({ ok: true });
      if (name === 'claim_shipment_tracking') return failTrackingClaim ? new Response('boom', { status: 500 }) : json(tracking);
      if (name === 'record_carrier_poll') return json({ outcome: 'ok', applied: 3, saleProven: true });
      if (name === 'claim_discrepancy_alerts') return failDiscrepancyClaim ? new Response('boom', { status: 500 }) : json(discrepancies);
      if (name === 'note_discrepancy_alert_email') return json(1);
      throw new Error(`unexpected rpc ${name}`);
    }
    return merchantFetch(input, options);
  };
  let merchantFetch = async () => json({});
  return { context, calls, fetchImpl, setMerchant(fn) { merchantFetch = fn; } };
}

test('a due order is claimed, sent, and its outcome reported with the same delivery and attempt number', async () => {
  const db = database([job({ attemptNo: 2 })]);
  const store = merchant({ decision: 'approve', paymentWindowUrl: 'https://pay.merchant-store.com/w/1' });
  db.setMerchant(store.fetchImpl);
  const done = await dispatcher.runDeliveries(db.context, { requestId: REQUEST_ID, limit: 1, fetchImpl: db.fetchImpl });
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_merchant_deliveries', 'finish_merchant_delivery']);
  assert.deepEqual(db.calls[0].body, { p_request_id: REQUEST_ID, p_limit: 1 });
  assert.equal(db.calls[0].headers.Authorization, 'Bearer service-key-for-tests');
  assert.deepEqual(db.calls[1].body, {
    p_delivery_id: DELIVERY_ID, p_attempt_no: 2,
    p_result: { outcome: 'responded', httpStatus: 200, reply: { decision: 'approve', paymentWindowUrl: 'https://pay.merchant-store.com/w/1' } }
  });
  assert.equal(done.length, 1);
  assert.equal(done[0].outcome, 'responded');
});

test('nothing due means nothing sent; one failing store does not stop the others; a failed report is logged, not thrown', async () => {
  const quiet = database([]);
  assert.deepEqual(await dispatcher.runDeliveries(quiet.context, { fetchImpl: quiet.fetchImpl }), []);
  assert.deepEqual(quiet.calls.map((c) => c.name), ['claim_merchant_deliveries']);

  const second = job({ deliveryId: '11111111-1111-4111-8111-111111111111', endpoint: 'https://shop.other-store.com/orders', requestId: '22222222-2222-4222-8222-222222222222' });
  const mixed = database([job(), second]);
  mixed.setMerchant(async (url) => { if (String(url).includes('other-store')) throw new TypeError('fetch failed'); return json({ decision: 'reject', reason: 'closed today' }); });
  const done = await dispatcher.runDeliveries(mixed.context, { fetchImpl: mixed.fetchImpl });
  assert.deepEqual(done.map((d) => [d.outcome, d.failureKind]), [['responded', null], ['failed', 'network']]);
  assert.equal(mixed.calls.filter((c) => c.name === 'finish_merchant_delivery').length, 2, 'each attempt is reported');

  const lost = database([job()], { failFinish: true });
  const log = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try {
    lost.setMerchant(merchant({ decision: 'reject', reason: 'r' }).fetchImpl);
    const out = await dispatcher.runDeliveries(lost.context, { fetchImpl: lost.fetchImpl });
    assert.equal(out.length, 1);
  } finally { console.error = log; }
  assert.ok(logged.some((line) => /report failed/.test(line)), 'the lost report is logged; the database recovers the open attempt as "worker_lost"');
});

test('the Cron run sends what is due for anyone, closes windows whose customer stopped moving for the idle time, tells once of a customer sent to the provider who was never heard from again (it cancels nothing), and never throws', async () => {
  const db = database([job({ kind: 'cancel', cancel: { reason: 'payment_window_closed', cancelledAt: '2026-11-17T10:05:00Z' } })], { alerted: 3, closed: 2 });
  db.setMerchant(async () => new Response('', { status: 200 }));
  const summary = await dispatcher.runScheduled(db.context, { fetchImpl: db.fetchImpl });
  assert.deepEqual(summary, { sent: 1, failed: 0, closed: 2, alerted: 3, reminded: 0, reminderFailed: 0, claimsSent: 0, claimsFailed: 0, returnsSent: 0, returnsFailed: 0, returnMails: 0, returnMailsFailed: 0, tracked: 0, trackedSteps: 0, trackingProblems: 0, discrepancyAlerts: 0, discrepancyMailed: 0, discrepancyMailFailed: 0, error: null });
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_merchant_deliveries', 'finish_merchant_delivery', 'close_idle_payment_windows', 'alert_stale_payment_windows', 'claim_notice_reminders', 'claim_commission_claim_sends', 'claim_return_request_sends', 'claim_shipment_tracking', 'claim_discrepancy_alerts']);
  assert.deepEqual(db.calls[0].body, { p_request_id: null, p_limit: dispatcher.CRON_BATCH });

  const broken = { supabaseUrl: 'https://test.supabase.co', serviceRoleKey: 'k' };
  const down = await dispatcher.runScheduled(broken, { fetchImpl: async () => new Response('down', { status: 503 }) });
  assert.equal(down.sent, 0);
  assert.match(down.error, /claim_merchant_deliveries/);

  const unconfigured = await dispatcher.runScheduled(null);
  assert.equal(unconfigured.error, 'supabase_service_configuration_missing');
});

test('the service context comes from the Worker settings, and is absent without them', () => {
  assert.deepEqual(dispatcher.serviceContext({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }), { supabaseUrl: 'https://x.supabase.co', serviceRoleKey: 'k' });
  assert.equal(dispatcher.serviceContext({ SUPABASE_URL: 'https://x.supabase.co' }), null);
  assert.equal(dispatcher.serviceContext({}), null);
});

// ---- the second notice's reminders (step 8 of docs/purchase-flow-final.ar.md; the database side is tested live in tests/second-notice-chase.test.sql) ----
const PAID_PAYLOAD = {
  ...ORDER_PAYLOAD, total: 200, customerNumber: 12,
  payment: { method: 'card', provider: 'paymob', status: 'paid', reference: 'REF-1', paidAt: '2026-11-17T10:03:00Z' }, platformNoticeHash: 'abc123'
};
function reminder(overrides = {}) {
  return {
    requestId: REQUEST_ID, storeId: STORE_ID, trackingNumber: ORDER_PAYLOAD.trackingNumber, reminderNo: 3, remindersTotal: 24,
    deadlineAt: '2026-11-20T10:03:00Z', endpoint: ENDPOINT, secret: SECRET, payload: PAID_PAYLOAD, ...overrides
  };
}

test('a reminder carries the purchase data with its number and deadline, is signed like an order under its own event, and holds no return addresses or secret', async () => {
  const store = merchant({}, { status: 200 });
  const job = { ...reminder(), kind: 'notice_reminder', deliveryId: `reminder-${REQUEST_ID}`, attemptNo: 3 };
  const result = await dispatcher.sendJob(job, { fetchImpl: store.fetchImpl });
  assert.deepEqual(result, { outcome: 'responded', httpStatus: 200 });
  const call = store.seen[0];
  const sent = asRequest(call);
  assert.equal(sent.headers['x-elan-event'], 'notice_reminder');
  assert.equal(sent.headers['x-elan-attempt'], '3');
  assert.equal(sent.headers['x-webhook-id'], `reminder-${REQUEST_ID}:3`);
  assert.equal(sent.headers['x-store-id'], STORE_ID);
  const body = JSON.parse(sent.body);
  assert.equal(body.type, 'elan_notice_reminder');
  assert.deepEqual(body.reminder, { no: 3, of: 24, deadlineAt: '2026-11-20T10:03:00Z' });
  assert.equal(body.trackingNumber, ORDER_PAYLOAD.trackingNumber);
  assert.equal(body.total, 200);
  assert.deepEqual(body.payment, PAID_PAYLOAD.payment);
  assert.equal(body.platformNoticeHash, 'abc123');
  assert.equal(body.returnUrls, undefined, 'the order is already paid: no payment-window return addresses');
  assert.ok(!sent.body.includes(SECRET) && !sent.body.includes('webhook_secret'), 'the secret is only in the signature');
});

test('a reminder counts as delivered on any 2xx whatever the body says, and is a failure with its kind otherwise', async () => {
  const job = { ...reminder(), kind: 'notice_reminder', deliveryId: `reminder-${REQUEST_ID}`, attemptNo: 1 };
  for (const answer of [() => new Response('got it', { status: 200 }), () => new Response(null, { status: 204 }), () => new Response('<html>', { status: 202 })]) {
    assert.equal((await dispatcher.sendJob(job, { fetchImpl: async () => answer() })).outcome, 'responded');
  }
  const refused = await dispatcher.sendJob(job, { fetchImpl: async () => new Response('', { status: 401 }) });
  assert.deepEqual([refused.outcome, refused.failureKind], ['failed', 'signature_rejected']);
  const broken = await dispatcher.sendJob(job, { fetchImpl: async () => new Response('', { status: 503 }) });
  assert.deepEqual([broken.outcome, broken.failureKind], ['failed', 'merchant_error']);
  const moved = await dispatcher.sendJob(job, { fetchImpl: async () => new Response('', { status: 302 }) });
  assert.deepEqual([moved.outcome, moved.failureKind], ['failed', 'merchant_error']);
  const unsafe = await dispatcher.sendJob({ ...job, endpoint: 'http://orders.merchant-store.com/x' }, { fetchImpl: async () => { throw new Error('must not be called'); } });
  assert.deepEqual([unsafe.outcome, unsafe.failureKind], ['failed', 'network']);
  const slow = await dispatcher.sendJob(job, { timeoutMs: 20, fetchImpl: (url, options) => new Promise((resolve, reject) => { options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }) });
  assert.deepEqual([slow.outcome, slow.failureKind], ['failed', 'timeout']);
});

test('the due reminders are claimed, sent, and each outcome is reported with the number the database gave it; a store that is down does not stop the others', async () => {
  const other = reminder({ requestId: '33333333-3333-4333-8333-333333333333', endpoint: 'https://shop.other-store.com/orders', reminderNo: 1 });
  const db = database([], { reminders: [reminder(), other] });
  db.setMerchant(async (url) => { if (String(url).includes('other-store')) throw new TypeError('fetch failed'); return new Response('', { status: 200 }); });
  const done = await dispatcher.runReminders(db.context, { fetchImpl: db.fetchImpl, limit: 7 });
  assert.deepEqual(db.calls[0], { name: 'claim_notice_reminders', body: { p_limit: 7 }, headers: db.calls[0].headers });
  assert.equal(db.calls[0].headers.Authorization, 'Bearer service-key-for-tests');
  assert.deepEqual(done.map((d) => [d.reminderNo, d.outcome, d.failureKind]), [[3, 'responded', null], [1, 'failed', 'network']]);
  const finished = db.calls.filter((c) => c.name === 'finish_notice_reminder');
  assert.equal(finished.length, 2, 'each send is reported');
  // The sends run side by side, so the reports arrive in whatever order they finish: each is looked up by its order.
  const byOrder = (id) => finished.find((c) => c.body.p_request_id === id).body;
  assert.deepEqual(byOrder(REQUEST_ID), { p_request_id: REQUEST_ID, p_reminder_no: 3, p_result: { outcome: 'responded', httpStatus: 200 } });
  assert.deepEqual(byOrder(other.requestId), { p_request_id: other.requestId, p_reminder_no: 1, p_result: { outcome: 'failed', failureKind: 'network', detail: 'connection failed' } });
});

test('no reminder due sends nothing; without a database context nothing happens; a lost report is logged, not thrown', async () => {
  const quiet = database([]);
  assert.deepEqual(await dispatcher.runReminders(quiet.context, { fetchImpl: quiet.fetchImpl }), []);
  assert.deepEqual(quiet.calls.map((c) => c.name), ['claim_notice_reminders']);
  assert.deepEqual(quiet.calls[0].body, { p_limit: dispatcher.CRON_BATCH });
  assert.deepEqual(await dispatcher.runReminders(null), []);

  const lost = database([], { reminders: [reminder()], failReminderFinish: true });
  lost.setMerchant(async () => new Response('', { status: 200 }));
  const log = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const out = await dispatcher.runReminders(lost.context, { fetchImpl: lost.fetchImpl });
    assert.equal(out.length, 1);
  } finally { console.error = log; }
  assert.ok(logged.some((line) => /notice reminder report failed/.test(line)));
});

test('the Cron run also sends the reminders and counts them; a reminder that fails is counted and never raises the run\'s error; a failing claim does not stop the run', async () => {
  const db = database([], { reminders: [reminder(), reminder({ requestId: '44444444-4444-4444-8444-444444444444', reminderNo: 2 })], alerted: 0 });
  let n = 0;
  db.setMerchant(async () => new Response('', { status: ++n === 1 ? 200 : 500 }));
  const summary = await dispatcher.runScheduled(db.context, { fetchImpl: db.fetchImpl });
  assert.deepEqual(summary, { sent: 0, failed: 0, closed: 0, alerted: 0, reminded: 1, reminderFailed: 1, claimsSent: 0, claimsFailed: 0, returnsSent: 0, returnsFailed: 0, returnMails: 0, returnMailsFailed: 0, tracked: 0, trackedSteps: 0, trackingProblems: 0, discrepancyAlerts: 0, discrepancyMailed: 0, discrepancyMailFailed: 0, error: null });
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_merchant_deliveries', 'close_idle_payment_windows', 'alert_stale_payment_windows', 'claim_notice_reminders', 'finish_notice_reminder', 'finish_notice_reminder', 'claim_commission_claim_sends', 'claim_return_request_sends', 'claim_shipment_tracking', 'claim_discrepancy_alerts']);

  const brokenClaim = database([], { failReminderClaim: true });
  const out = await dispatcher.runScheduled(brokenClaim.context, { fetchImpl: brokenClaim.fetchImpl });
  assert.match(out.error, /claim_notice_reminders/);
  assert.equal(out.closed, 0);
  assert.deepEqual(brokenClaim.calls.map((c) => c.name), ['claim_merchant_deliveries', 'close_idle_payment_windows', 'alert_stale_payment_windows', 'claim_notice_reminders', 'claim_commission_claim_sends', 'claim_return_request_sends', 'claim_shipment_tracking', 'claim_discrepancy_alerts'], 'the earlier steps ran, and the discrepancy alerts still ran after the failed claim');
});

test('the Cron run also asks for the discrepancy alerts that came due: the database writes the panel messages, the run counts the cases, and a failing claim does not stop anything before it', async () => {
  const cases = [{ discrepancyId: '55555555-5555-4555-8555-555555555555', trackingNumber: '12-20261208-ELAN-AFNAN-000001-0001', storeName: 'Merchant Store', kind: 'notice_missing', openedAt: '2026-12-08T10:00:00Z', alertNo: 1, first: true }];
  const db = database([], { discrepancies: cases });
  // No mail settings are given, so the cases are counted and nothing is mailed (the panel message is the database's own).
  const summary = await dispatcher.runScheduled(db.context, { fetchImpl: db.fetchImpl, env: {} });
  assert.equal(summary.discrepancyAlerts, 1);
  assert.equal(summary.discrepancyMailed, 0);
  assert.equal(summary.error, null);
  assert.deepEqual(db.calls.at(-1).body, { p_limit: 100 });
  assert.ok(!db.calls.some((c) => c.name === 'note_discrepancy_alert_email'), 'nothing is reported as mailed when nothing was mailed');

  const broken = database([], { failDiscrepancyClaim: true });
  const out = await dispatcher.runScheduled(broken.context, { fetchImpl: broken.fetchImpl, env: {} });
  assert.match(out.error, /claim_discrepancy_alerts/);
  assert.equal(out.discrepancyAlerts, 0);
});

// ---- commission claims (stage 4): sent twice a day until paid, signed like an order, carrying the platform's own bank account (synthetic here) to pay into and nothing about the customer ----
const CLAIM_ID = '66666666-6666-4666-8666-666666666666';
const CLAIM_PAYLOAD = {
  claimId: CLAIM_ID, claimNumber: `CLM-${ORDER_PAYLOAD.trackingNumber}`, trackingNumber: ORDER_PAYLOAD.trackingNumber,
  merchantOrderNumber: 'M-1001', merchantInvoiceNumber: 'INV-1001', amount: 25, currency: 'EGP', rate: 12.5, basis: 'return_window_ended', status: 'issued',
  issuedAt: '2026-12-14T09:00:00Z', dueAt: '2026-12-17T09:00:00Z',
  bankAccount: { id: 'bank-1', bankName: 'Test Bank', accountHolder: 'Test Holder', accountNumber: '0000-0000-TEST', since: '2026-12-19T19:40:17Z' },
  lines: [{ platformOrderNumber: `${ORDER_PAYLOAD.trackingNumber}-1`, merchantOrderReference: 'M-1001', productName: 'Test Perfume', quantity: 2, rate: 12.5, amount: 25 }]
};
function claim(overrides = {}) {
  return { claimId: CLAIM_ID, storeId: STORE_ID, trackingNumber: ORDER_PAYLOAD.trackingNumber, claimNumber: CLAIM_PAYLOAD.claimNumber, sendNo: 2, endpoint: ENDPOINT, secret: SECRET, payload: CLAIM_PAYLOAD, ...overrides };
}

test('a commission claim is the database\'s frozen claim with its send number, signed under its own event with the claim and send as the webhook id, and carries the platform\'s own bank account to pay into, and holds no secret or customer data', async () => {
  const message = dispatcher.buildMessage({ ...claim(), kind: 'commission_claim' });
  assert.equal(message.event, 'commission_claim');
  const body = JSON.parse(message.body);
  assert.deepEqual(body, { ...CLAIM_PAYLOAD, type: 'elan_commission_claim', version: 1, send: { no: 2 } });
  assert.doesNotMatch(message.body, new RegExp(SECRET), 'the signing secret never travels in the body');
  assert.deepEqual(body.bankAccount, CLAIM_PAYLOAD.bankAccount, 'the account the merchant pays into travels as the database gave it');
  assert.doesNotMatch(message.body, /returnUrls|customer|phone|secret|password|webhook/i, 'nothing about the customer, and no secret');
  const store = merchant({}, { status: 200 });
  const result = await dispatcher.sendJob({ ...claim(), kind: 'commission_claim', deliveryId: `claim-${CLAIM_ID}`, attemptNo: 2 }, { fetchImpl: store.fetchImpl });
  assert.equal(result.outcome, 'responded');
  const headers = asRequest(store.seen[0]).headers;
  assert.equal(headers['x-elan-event'], 'commission_claim');
  assert.equal(headers['x-elan-attempt'], '2');
  assert.equal(headers['x-webhook-id'], `claim-${CLAIM_ID}:2`);
  assert.equal(headers['x-store-id'], STORE_ID);
  assert.ok(verify(asRequest(store.seen[0]), SECRET).ok, 'the store can verify the signature the same way as for an order');
});

test('any 2xx is delivery of a claim (the body is not read); a rejected signature, an error and a silent store are failures the next slot sends again', async () => {
  const job = { ...claim(), kind: 'commission_claim', deliveryId: `claim-${CLAIM_ID}`, attemptNo: 1 };
  assert.deepEqual((await dispatcher.sendJob(job, { fetchImpl: async () => new Response('not json at all', { status: 202 }) })).outcome, 'responded');
  const rejected = await dispatcher.sendJob(job, { fetchImpl: async () => new Response('', { status: 401 }) });
  assert.deepEqual([rejected.outcome, rejected.failureKind], ['failed', 'signature_rejected']);
  const broken = await dispatcher.sendJob(job, { fetchImpl: async () => new Response('', { status: 500 }) });
  assert.deepEqual([broken.outcome, broken.failureKind], ['failed', 'merchant_error']);
  const redirected = await dispatcher.sendJob(job, { fetchImpl: async () => new Response('', { status: 302 }) });
  assert.deepEqual([redirected.outcome, redirected.failureKind], ['failed', 'merchant_error']);
  const slow = await dispatcher.sendJob(job, { timeoutMs: 20, fetchImpl: (url, options) => new Promise((resolve, reject) => { options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }) });
  assert.deepEqual([slow.outcome, slow.failureKind], ['failed', 'timeout']);
});

test('the claims due are claimed, sent, and each outcome is reported with its claim and send number; a store that is down does not stop the others', async () => {
  const other = claim({ claimId: '77777777-7777-4777-8777-777777777777', endpoint: 'https://shop.other-store.com/orders', sendNo: 1 });
  const db = database([], { claims: [claim(), other] });
  db.setMerchant(async (url) => { if (String(url).includes('other-store')) throw new TypeError('fetch failed'); return new Response('', { status: 200 }); });
  const done = await dispatcher.runClaimSends(db.context, { fetchImpl: db.fetchImpl, limit: 9 });
  assert.deepEqual(db.calls[0], { name: 'claim_commission_claim_sends', body: { p_limit: 9 }, headers: db.calls[0].headers });
  assert.equal(db.calls[0].headers.Authorization, 'Bearer service-key-for-tests');
  assert.deepEqual(done.map((d) => [d.sendNo, d.outcome, d.failureKind]), [[2, 'responded', null], [1, 'failed', 'network']]);
  const finished = db.calls.filter((c) => c.name === 'finish_commission_claim_send');
  assert.equal(finished.length, 2, 'each send is reported');
  const byClaim = (id) => finished.find((c) => c.body.p_claim_id === id).body;
  assert.deepEqual(byClaim(CLAIM_ID), { p_claim_id: CLAIM_ID, p_send_no: 2, p_result: { outcome: 'responded', httpStatus: 200 } });
  assert.deepEqual(byClaim(other.claimId), { p_claim_id: other.claimId, p_send_no: 1, p_result: { outcome: 'failed', failureKind: 'network', detail: 'connection failed' } });
});

test('no claim due sends nothing; without a database context nothing happens; a lost report is logged, not thrown', async () => {
  const quiet = database([]);
  assert.deepEqual(await dispatcher.runClaimSends(quiet.context, { fetchImpl: quiet.fetchImpl }), []);
  assert.deepEqual(quiet.calls[0].body, { p_limit: dispatcher.CRON_BATCH });
  assert.deepEqual(await dispatcher.runClaimSends(null), []);
  const lost = database([], { claims: [claim()], failClaimFinish: true });
  lost.setMerchant(async () => new Response('', { status: 200 }));
  const log = console.error; const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try { assert.equal((await dispatcher.runClaimSends(lost.context, { fetchImpl: lost.fetchImpl })).length, 1); } finally { console.error = log; }
  assert.ok(logged.some((line) => /commission claim report failed/.test(line)));
});

test('the Cron run sends the claims after the reminders and counts them; a failing claim call is the run\'s error but never stops the discrepancy alerts after it', async () => {
  const db = database([], { claims: [claim(), claim({ claimId: '88888888-8888-4888-8888-888888888888', sendNo: 1 })], alerted: 0 });
  let n = 0;
  db.setMerchant(async () => new Response('', { status: ++n === 1 ? 200 : 500 }));
  const summary = await dispatcher.runScheduled(db.context, { fetchImpl: db.fetchImpl });
  assert.deepEqual([summary.claimsSent, summary.claimsFailed, summary.error], [1, 1, null]);
  const names = db.calls.map((c) => c.name);
  assert.ok(names.indexOf('claim_notice_reminders') < names.indexOf('claim_commission_claim_sends'), 'after the reminders');
  assert.ok(names.indexOf('claim_commission_claim_sends') < names.indexOf('claim_discrepancy_alerts'), 'before the discrepancy alerts');
  const broken = database([], { failClaimClaim: true });
  const out = await dispatcher.runScheduled(broken.context, { fetchImpl: broken.fetchImpl });
  assert.match(out.error, /claim_commission_claim_sends/);
  assert.equal(broken.calls.at(-1).name, 'claim_discrepancy_alerts');
});

// ---- the customers' return requests (supabase/migrations/20261223193854_stage4_return_requests.sql) ----
const RETURN_ID = '99999999-9999-4999-8999-999999999999';
const RETURN_PAYLOAD = {
  returnNumber: '12-20261210-RET-AFNAN-000007-0003', trackingNumber: ORDER_PAYLOAD.trackingNumber, merchantOrderNumber: 'M-1001', merchantInvoiceNumber: 'INV-1001',
  scope: 'items', customerReason: 'لا يناسبني', requestedAt: '2026-12-10T10:00:00Z', currency: 'EGP',
  lines: [{ platformOrderNumber: `${ORDER_PAYLOAD.trackingNumber}-2`, productName: 'Test Perfume', sizeLabel: '100ml', quantity: 1 }]
};
function returnRequest(overrides = {}) {
  return { returnId: RETURN_ID, storeId: STORE_ID, requestId: REQUEST_ID, trackingNumber: ORDER_PAYLOAD.trackingNumber, returnNumber: RETURN_PAYLOAD.returnNumber, sendNo: 3, endpoint: ENDPOINT, secret: SECRET, payload: RETURN_PAYLOAD, ...overrides };
}

test('a return request is the database\'s frozen request with its send number, signed under its own event with the return and send as the webhook id, and holds no secret, no contact detail and no payment detail', async () => {
  const message = dispatcher.buildMessage({ ...returnRequest(), kind: 'return_request' });
  assert.equal(message.event, 'return_request');
  assert.deepEqual(JSON.parse(message.body), { ...RETURN_PAYLOAD, type: 'elan_return_request', version: 1, send: { no: 3, resend: false } });
  // The twice-a-day send inside the merchant's three days says it is a resend (the deadline itself is payload.respondBy, written by the database).
  const again = dispatcher.buildMessage({ ...returnRequest({ sendNo: 5, resend: true, payload: { ...RETURN_PAYLOAD, respondBy: '2026-12-31T10:00:00.000Z' } }), kind: 'return_request' });
  assert.deepEqual(JSON.parse(again.body).send, { no: 5, resend: true });
  assert.equal(JSON.parse(again.body).respondBy, '2026-12-31T10:00:00.000Z');
  assert.doesNotMatch(message.body, new RegExp(SECRET), 'the signing secret never travels in the body');
  assert.doesNotMatch(message.body, /returnUrls|phone|email|secret|password|webhook|bankAccount/i);
  const store = merchant({}, { status: 200 });
  const result = await dispatcher.sendJob({ ...returnRequest(), kind: 'return_request', deliveryId: `return-${RETURN_ID}`, attemptNo: 3 }, { fetchImpl: store.fetchImpl });
  assert.equal(result.outcome, 'responded');
  const headers = asRequest(store.seen[0]).headers;
  assert.equal(headers['x-elan-event'], 'return_request');
  assert.equal(headers['x-elan-attempt'], '3');
  assert.equal(headers['x-webhook-id'], `return-${RETURN_ID}:3`);
  assert.ok(verify(asRequest(store.seen[0]), SECRET).ok, 'the store verifies it the same way as an order');
  const rejected = await dispatcher.sendJob({ ...returnRequest(), kind: 'return_request', deliveryId: `return-${RETURN_ID}`, attemptNo: 3 }, { fetchImpl: async () => new Response('', { status: 401 }) });
  assert.deepEqual([rejected.outcome, rejected.failureKind], ['failed', 'signature_rejected']);
});

test('the return requests due are claimed, sent and each outcome reported with its return and send number; a store that is down does not stop the others', async () => {
  const other = returnRequest({ returnId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', endpoint: 'https://shop.other-store.com/orders', sendNo: 1 });
  const db = database([], { returns: [returnRequest(), other] });
  db.setMerchant(async (url) => { if (String(url).includes('other-store')) throw new TypeError('fetch failed'); return new Response('', { status: 200 }); });
  const done = await dispatcher.runReturnSends(db.context, { fetchImpl: db.fetchImpl, limit: 7 });
  assert.deepEqual(db.calls[0], { name: 'claim_return_request_sends', body: { p_limit: 7 }, headers: db.calls[0].headers });
  assert.deepEqual(done.map((d) => [d.sendNo, d.outcome, d.failureKind]), [[3, 'responded', null], [1, 'failed', 'network']]);
  const finished = db.calls.filter((c) => c.name === 'finish_return_request_send');
  assert.equal(finished.length, 2);
  assert.deepEqual(finished.find((c) => c.body.p_return_id === RETURN_ID).body, { p_return_id: RETURN_ID, p_send_no: 3, p_result: { outcome: 'responded', httpStatus: 200 } });
  assert.deepEqual(finished.find((c) => c.body.p_return_id === other.returnId).body.p_result, { outcome: 'failed', failureKind: 'network', detail: 'connection failed' });
  const quiet = database([]);
  assert.deepEqual(await dispatcher.runReturnSends(quiet.context, { fetchImpl: quiet.fetchImpl }), []);
  assert.deepEqual(await dispatcher.runReturnSends(null), []);
  const lost = database([], { returns: [returnRequest()], failReturnFinish: true });
  lost.setMerchant(async () => new Response('', { status: 200 }));
  const log = console.error; const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try { assert.equal((await dispatcher.runReturnSends(lost.context, { fetchImpl: lost.fetchImpl })).length, 1); } finally { console.error = log; }
  assert.ok(logged.some((line) => /return request report failed/.test(line)));
});

test('the Cron run sends the return requests after the claims and counts them; a failing claim call is the run\'s error but never stops the discrepancy alerts after it', async () => {
  const db = database([], { returns: [returnRequest(), returnRequest({ returnId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sendNo: 1 })], alerted: 0 });
  let n = 0;
  db.setMerchant(async () => new Response('', { status: ++n === 1 ? 200 : 500 }));
  const summary = await dispatcher.runScheduled(db.context, { fetchImpl: db.fetchImpl, env: {} });
  assert.deepEqual([summary.returnsSent, summary.returnsFailed, summary.returnMails, summary.error], [1, 1, 0, null]);
  const names = db.calls.map((c) => c.name);
  assert.ok(names.indexOf('claim_commission_claim_sends') < names.indexOf('claim_return_request_sends'), 'after the claims');
  assert.ok(names.indexOf('claim_return_request_sends') < names.indexOf('claim_discrepancy_alerts'), 'before the discrepancy alerts');
  const broken = database([], { failReturnClaim: true });
  const out = await dispatcher.runScheduled(broken.context, { fetchImpl: broken.fetchImpl, env: {} });
  assert.match(out.error, /claim_return_request_sends/);
  assert.equal(broken.calls.at(-1).name, 'claim_discrepancy_alerts');
});

test('the Cron run follows due shipments on the carrier after the return requests and counts the steps; a failing claim is the run\'s error but never stops the discrepancy alerts after it', async () => {
  const jobs = [{ requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', storeId: 's1', carrier: 'bosta', waybill: '12345678' }];
  const db = database([], { tracking: jobs, alerted: 0 });
  const looked = [];
  const trackFetch = async (url) => {
    looked.push(String(url));
    return new Response(JSON.stringify({ TrackingNumber: '12345678', Type: 'SEND', CurrentStatus: { code: 45, state: 'Delivered', timestamp: '2026-12-20T12:00:00.000Z' }, TransitEvents: [] }), { status: 200 });
  };
  const summary = await dispatcher.runScheduled(db.context, { fetchImpl: db.fetchImpl, trackFetch, env: {} });
  assert.deepEqual([summary.tracked, summary.trackedSteps, summary.trackingProblems, summary.error], [1, 3, 0, null]);
  assert.deepEqual(looked, ['https://tracking.bosta.co/shipments/track/12345678?lang=en']);
  const names = db.calls.map((c) => c.name);
  assert.ok(names.indexOf('claim_return_request_sends') < names.indexOf('claim_shipment_tracking'), 'after the return requests');
  assert.ok(names.indexOf('record_carrier_poll') < names.indexOf('claim_discrepancy_alerts'), 'before the discrepancy alerts');

  const broken = database([], { failTrackingClaim: true });
  const out = await dispatcher.runScheduled(broken.context, { fetchImpl: broken.fetchImpl, env: {} });
  assert.match(out.error, /claim_shipment_tracking/);
  assert.equal(broken.calls.at(-1).name, 'claim_discrepancy_alerts');
});
