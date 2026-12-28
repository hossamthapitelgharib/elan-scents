'use strict';

/* The server follows each shipment by its waybill on Bosta's public tracking (owner decision 26 Dec 2026).
   Everything here is synthetic: invented waybills and no real shipment, customer or key. */

const test = require('node:test');
const assert = require('node:assert/strict');
const tracker = require('../lib/shipment-tracker');

const WAY = '12345678';
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function bosta(overrides = {}) {
  return {
    TrackingNumber: WAY,
    Type: 'SEND',
    isDraftOrder: false,
    CurrentStatus: { state: 'Delivered', code: 45, timestamp: '2026-12-20T12:00:00.000Z' },
    TransitEvents: [
      { state: 'Picked up', code: 21, timestamp: '2026-12-18T09:00:00.000Z' },
      { state: 'In transit', code: 30, timestamp: '2026-12-19T09:00:00.000Z' },
      { state: 'Out for delivery', code: 41, timestamp: '2026-12-20T08:00:00.000Z' },
      { state: 'Delivered', code: 45, timestamp: '2026-12-20T12:00:00.000Z' }
    ],
    ...overrides
  };
}

test('a full forward journey becomes Elan events, oldest first, and only scan 45 is a delivery', () => {
  const out = tracker.parseBostaTracking(bosta(), WAY);
  assert.equal(out.outcome, 'ok');
  assert.deepEqual(out.events.map((e) => [e.stateCode, e.status, e.delivered]), [
    [21, 'handed_to_carrier', false],
    [30, 'in_transit', false],
    [41, 'out_for_delivery', false],
    [45, 'delivered', true]
  ], 'the current status repeats the last transit event: it is one event, not two');
  assert.deepEqual(out.events.map((e) => e.occurredAt), [
    '2026-12-18T09:00:00.000Z', '2026-12-19T09:00:00.000Z', '2026-12-20T08:00:00.000Z', '2026-12-20T12:00:00.000Z'
  ]);
  for (const event of out.events) {
    assert.equal(event.waybill, WAY);
    assert.equal(event.carrierName, 'Bosta');
    assert.match(event.eventKey, new RegExp(`^poll:${WAY}:SEND:${event.stateCode}:`));
    assert.match(event.payloadHash, /^[0-9a-f]{64}$/);
  }
});

test('the same scan always has the same event key, so a second look never records a step twice', () => {
  const a = tracker.parseBostaTracking(bosta(), WAY).events.map((e) => e.eventKey);
  const b = tracker.parseBostaTracking(bosta({ TransitEvents: [...bosta().TransitEvents].reverse() }), WAY).events.map((e) => e.eventKey);
  assert.deepEqual(a, b);
});

test('scan 45 on a return shipment is not a delivery, and 46 on the return leg is the parcel back with the business', () => {
  const rto = tracker.parseBostaTracking(bosta({
    Type: 'RTO',
    CurrentStatus: { state: 'Returned', code: 46, timestamp: '2026-12-22T10:00:00.000Z' },
    TransitEvents: [{ state: 'Delivered', code: 45, timestamp: '2026-12-21T10:00:00.000Z' }]
  }), WAY);
  assert.equal(rto.outcome, 'ok');
  const byCode = Object.fromEntries(rto.events.map((e) => [e.stateCode, e]));
  assert.equal(byCode[45].delivered, false);
  assert.equal(byCode[45].status, null);
  assert.equal(byCode[46].status, 'returned');
  assert.equal(byCode[46].delivered, false);

  const wrongWay = tracker.parseBostaTracking(bosta({
    CurrentStatus: { state: 'Returned', code: 46, timestamp: '2026-12-22T10:00:00.000Z' }, TransitEvents: []
  }), WAY);
  assert.equal(wrongWay.events[0].status, null, '46 only means "returned" on the return leg');
});

test('an exception carries the carrier\'s own reason, and lost or damaged are alerts', () => {
  const out = tracker.parseBostaTracking(bosta({
    CurrentStatus: { state: 'Exception', code: 47, timestamp: '2026-12-20T14:00:00.000Z', reason: 'Customer not answering' },
    TransitEvents: [{ state: 'Lost', code: 100, timestamp: '2026-12-20T15:00:00.000Z' }, { state: 'Damaged', code: 101, timestamp: '2026-12-20T16:00:00.000Z' }]
  }), WAY);
  const byCode = Object.fromEntries(out.events.map((e) => [e.stateCode, e]));
  assert.equal(byCode[47].status, 'delayed');
  assert.equal(byCode[47].note, 'Customer not answering');
  assert.equal(byCode[100].alert, 'lost');
  assert.equal(byCode[101].alert, 'damaged');
});

test('a reply that cannot be trusted is never turned into steps', () => {
  assert.deepEqual(tracker.parseBostaTracking(null, WAY), { outcome: 'unreadable' });
  assert.deepEqual(tracker.parseBostaTracking([], WAY), { outcome: 'unreadable' });
  assert.deepEqual(tracker.parseBostaTracking({}, WAY), { outcome: 'unreadable' });
  assert.deepEqual(tracker.parseBostaTracking(bosta({ isDraftOrder: true }), WAY), { outcome: 'draft' });
  assert.deepEqual(tracker.parseBostaTracking(bosta({ TrackingNumber: '99999999' }), WAY), { outcome: 'other_shipment' });
  assert.deepEqual(tracker.parseBostaTracking(bosta({ Type: '' }), WAY), { outcome: 'unreadable' }, 'without the direction a delivery cannot be told from a return');
  assert.deepEqual(tracker.parseBostaTracking(bosta({ CurrentStatus: null }), WAY), { outcome: 'unreadable' });
  assert.deepEqual(tracker.parseBostaTracking(bosta({ CurrentStatus: { code: 45, timestamp: 'not a date' } }), WAY), { outcome: 'unreadable' });
  assert.deepEqual(tracker.parseBostaTracking(bosta({ CurrentStatus: { code: 'x', timestamp: '2026-12-20T12:00:00Z' } }), WAY), { outcome: 'unreadable' });
});

test('a scan with a bad code or time is skipped, the rest are kept', () => {
  const out = tracker.parseBostaTracking(bosta({
    TransitEvents: [
      { state: 'x', code: 'abc', timestamp: '2026-12-18T09:00:00.000Z' },
      { state: 'y', code: 30, timestamp: 'nope' },
      null,
      { state: 'In transit', code: 30, timestamp: '2026-12-19T09:00:00.000Z' }
    ]
  }), WAY);
  assert.deepEqual(out.events.map((e) => e.stateCode), [30, 45]);
});

test('at most the last 60 steps are reported', () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ state: 'scan', code: 30, timestamp: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString() }));
  const out = tracker.parseBostaTracking(bosta({ TransitEvents: many }), WAY);
  assert.equal(out.events.length, 60);
  assert.equal(out.events.at(-1).stateCode, 45, 'the newest scan is never the one dropped');
});

test('one look: the exact address and header, no key, and a number that is not a waybill never reaches the network', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, init }); return json(bosta()); };
  const out = await tracker.fetchBostaTracking(WAY, { fetchImpl });
  assert.equal(out.outcome, 'ok');
  assert.equal(out.waybill, WAY);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `https://tracking.bosta.co/shipments/track/${WAY}?lang=en`);
  assert.equal(seen[0].init.method, 'GET');
  assert.equal(seen[0].init.headers['X-Requested-By'], 'Bosta');
  assert.equal(seen[0].init.redirect, 'manual');
  assert.ok(!Object.keys(seen[0].init.headers).some((h) => /authorization|api-?key|cookie/i.test(h)), 'public tracking needs no credential, and none is sent');

  for (const bad of ['', 'abc', '0123', '123', '12345678901', '1234/../5', '12 34', '1234?x=1', null, undefined]) {
    const none = await tracker.fetchBostaTracking(bad, { fetchImpl });
    assert.equal(none.outcome, 'invalid_waybill', `refused: ${bad}`);
  }
  assert.equal(seen.length, 1, 'no invalid waybill was ever sent to the carrier');
});

test('the carrier\'s answers: 404 is unknown, 429 is a pause (its own Retry-After or six minutes), anything else is a plain error', async () => {
  const outcome = async (response) => (await tracker.fetchBostaTracking(WAY, { fetchImpl: async () => response })).outcome;
  assert.equal(await outcome(new Response('', { status: 404 })), 'not_found');
  assert.equal(await outcome(new Response('', { status: 500 })), 'error');
  assert.equal(await outcome(new Response('', { status: 302, headers: { location: 'https://elsewhere.example/' } })), 'error', 'a redirect is never followed');

  const paused = await tracker.fetchBostaTracking(WAY, { fetchImpl: async () => new Response('', { status: 429, headers: { 'Retry-After': '120' } }) });
  assert.deepEqual([paused.outcome, paused.retryAfterSeconds], ['rate_limited', 120]);
  const unasked = await tracker.fetchBostaTracking(WAY, { fetchImpl: async () => new Response('', { status: 429 }) });
  assert.deepEqual([unasked.outcome, unasked.retryAfterSeconds], ['rate_limited', 360]);

  const network = await tracker.fetchBostaTracking(WAY, { fetchImpl: async () => { throw new Error('connection reset'); } });
  assert.equal(network.outcome, 'error');
});

test('an answer that is not JSON, or too big, or someone else\'s shipment is not guessed at', async () => {
  const ask = (response) => tracker.fetchBostaTracking(WAY, { fetchImpl: async () => response });
  assert.equal((await ask(new Response('<html>blocked</html>', { status: 200 }))).outcome, 'unreadable');
  assert.equal((await ask(new Response('x'.repeat(300000), { status: 200 }))).outcome, 'unreadable');
  assert.equal((await ask(new Response('{}', { status: 200, headers: { 'content-length': '999999' } }))).outcome, 'unreadable');
  assert.equal((await ask(json(bosta({ TrackingNumber: '55555555' })))).outcome, 'other_shipment');
  assert.equal((await ask(json(bosta({ isDraftOrder: true })))).outcome, 'draft');
});

test('a carrier that never answers is cut off and counts as an error, not as a hang', async () => {
  const hangs = (url, init) => new Promise((resolve, reject) => { init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
  const started = Date.now();
  const out = await tracker.fetchBostaTracking(WAY, { fetchImpl: hangs, timeoutMs: 30 });
  assert.equal(out.outcome, 'error');
  assert.ok(Date.now() - started < 2000);
});

// ---- the Cron's part, with the database faked ----
function database({ jobs = [], results = {}, failReport = false, failClaim = false } = {}) {
  const calls = [];
  const context = { supabaseUrl: 'https://test.supabase.co', serviceRoleKey: 'service-key-for-tests' };
  const fetchImpl = async (input, options = {}) => {
    const name = String(input).replace('https://test.supabase.co/rest/v1/rpc/', '');
    const body = JSON.parse(options.body);
    calls.push({ name, body, headers: options.headers });
    if (name === 'claim_shipment_tracking') return failClaim ? new Response('boom', { status: 500 }) : json(jobs);
    if (name === 'record_carrier_poll') {
      if (failReport) return new Response('boom', { status: 500 });
      return json(results[body.p_request_id] || { outcome: 'ok', applied: 0, saleProven: false });
    }
    throw new Error(`unexpected rpc ${name}`);
  };
  return { context, calls, fetchImpl };
}

const job = (id, waybill = WAY, carrier = 'bosta') => ({ requestId: id, storeId: 's1', carrier, waybill });

test('the Cron asks the database for two shipments, reads each once and hands each answer back', async () => {
  const db = database({
    jobs: [job('r1', '11111111'), job('r2', '22222222')],
    results: { r1: { outcome: 'ok', applied: 4, saleProven: true }, r2: { outcome: 'ok', applied: 1, saleProven: false } }
  });
  const looked = [];
  const trackFetch = async (url) => { looked.push(String(url)); const way = String(url).match(/track\/(\d+)\?/)[1]; return json(bosta({ TrackingNumber: way })); };
  const out = await tracker.runTracking(db.context, { fetchImpl: db.fetchImpl, trackFetch });
  assert.deepEqual(out, { polled: 2, applied: 5, delivered: 1, problems: 0, paused: 0 });
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_shipment_tracking', 'record_carrier_poll', 'record_carrier_poll']);
  assert.deepEqual(db.calls[0].body, { p_limit: 2 });
  assert.deepEqual(looked, ['https://tracking.bosta.co/shipments/track/11111111?lang=en', 'https://tracking.bosta.co/shipments/track/22222222?lang=en']);
  assert.equal(db.calls[1].body.p_request_id, 'r1');
  assert.equal(db.calls[1].body.p_result.outcome, 'ok');
  assert.equal(db.calls[1].body.p_result.waybill, '11111111');
  assert.equal(db.calls[1].body.p_result.events.length, 4);
  assert.ok(db.calls.every((c) => c.headers.apikey === 'service-key-for-tests'), 'the database is called with the service key');
  assert.ok(!JSON.stringify(looked).includes('service-key'), 'the key never goes to the carrier');
});

test('nothing due: the carrier is not touched', async () => {
  const db = database({ jobs: [] });
  let touched = 0;
  const out = await tracker.runTracking(db.context, { fetchImpl: db.fetchImpl, trackFetch: async () => { touched += 1; return json({}); } });
  assert.deepEqual(out, { polled: 0, applied: 0, delivered: 0, problems: 0, paused: 0 });
  assert.equal(touched, 0);
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_shipment_tracking']);
  assert.deepEqual(await tracker.runTracking(null, {}), { polled: 0, applied: 0, delivered: 0, problems: 0, paused: 0 }, 'no context, no work, no throw');
});

test('a carrier that other than Bosta is never read here (the database tells the admin about it)', async () => {
  const db = database({ jobs: [job('r1', WAY, 'aramex')] });
  let touched = 0;
  const out = await tracker.runTracking(db.context, { fetchImpl: db.fetchImpl, trackFetch: async () => { touched += 1; return json({}); } });
  assert.equal(touched, 0);
  assert.equal(out.polled, 0);
});

test('when the carrier asks for a pause the second shipment is left alone and the pause is reported', async () => {
  const db = database({ jobs: [job('r1', '11111111'), job('r2', '22222222')], results: { r1: { outcome: 'rate_limited', applied: 0 } } });
  let touched = 0;
  const trackFetch = async () => { touched += 1; return new Response('', { status: 429, headers: { 'Retry-After': '300' } }); };
  const out = await tracker.runTracking(db.context, { fetchImpl: db.fetchImpl, trackFetch });
  assert.equal(touched, 1);
  assert.deepEqual(out, { polled: 1, applied: 0, delivered: 0, problems: 1, paused: 1 });
  const report = db.calls.find((c) => c.name === 'record_carrier_poll');
  assert.deepEqual([report.body.p_result.outcome, report.body.p_result.retryAfterSeconds], ['rate_limited', 300]);
});

test('a plain carrier error is handed back but is not counted as a problem; an unreadable or unknown number is', async () => {
  const db = database({ jobs: [job('r1', '11111111'), job('r2', '22222222')] });
  const replies = [new Response('', { status: 503 }), new Response('', { status: 404 })];
  const out = await tracker.runTracking(db.context, { fetchImpl: db.fetchImpl, trackFetch: async () => replies.shift() });
  assert.equal(out.polled, 2);
  assert.equal(out.problems, 1);
  assert.deepEqual(db.calls.filter((c) => c.name === 'record_carrier_poll').map((c) => c.body.p_result.outcome), ['error', 'not_found']);
});

test('a waybill that is not a waybill is reported as such without a lookup', async () => {
  const db = database({ jobs: [job('r1', 'NOT-A-WAYBILL')] });
  let touched = 0;
  const out = await tracker.runTracking(db.context, { fetchImpl: db.fetchImpl, trackFetch: async () => { touched += 1; return json({}); } });
  assert.equal(touched, 0);
  assert.equal(out.problems, 1);
  assert.equal(db.calls[1].body.p_result.outcome, 'invalid_waybill');
});

test('a failed report for one shipment does not stop the next; a failed claim is the caller\'s error', async () => {
  const db = database({ jobs: [job('r1', '11111111'), job('r2', '22222222')], failReport: true });
  const silence = console.error;
  console.error = () => {};
  try {
    const out = await tracker.runTracking(db.context, { fetchImpl: db.fetchImpl, trackFetch: async (url) => json(bosta({ TrackingNumber: String(url).match(/track\/(\d+)\?/)[1] })) });
    assert.equal(out.polled, 2, 'both were read even though neither report was saved');
    assert.equal(out.applied, 0);
    assert.equal(db.calls.filter((c) => c.name === 'record_carrier_poll').length, 2);
  } finally { console.error = silence; }

  const broken = database({ failClaim: true });
  await assert.rejects(() => tracker.runTracking(broken.context, { fetchImpl: broken.fetchImpl }), /claim_shipment_tracking/);
});

test('a delivery is counted only when the database says the sale is proven by what was just applied', async () => {
  const db = database({ jobs: [job('r1')], results: { r1: { outcome: 'ok', applied: 0, saleProven: true } } });
  const out = await tracker.runTracking(db.context, { fetchImpl: db.fetchImpl, trackFetch: async () => json(bosta()) });
  assert.equal(out.delivered, 0, 'a proof recorded earlier is not a delivery of this run');
});

test('the tracker keeps no secret, no customer data and no real shipment in its source', () => {
  const source = require('node:fs').readFileSync(require.resolve('../lib/shipment-tracker.js'), 'utf8');
  assert.ok(!/eyJ[A-Za-z0-9_-]{20,}/.test(source), 'no token');
  assert.ok(!/@[a-z0-9-]+\.[a-z]{2,}/i.test(source.replace(/\bX-Requested-By\b/g, '')), 'no e-mail address');
  assert.ok(!/BOSTA_API|api[_-]?key['"]?\s*[:=]\s*['"`][^'"`]+['"`]/i.test(source), 'public tracking needs no key, and no key is written in the file');
});
