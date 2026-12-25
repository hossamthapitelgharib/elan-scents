const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const handler = require(path.join(__dirname, '..', 'api', 'customer-orders'));
const userId = '45a6e52c-46c6-42e9-a730-9e5bec3dd201';
const savedEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].map(key => [key, process.env[key]]));
const savedFetch = global.fetch;
test.after(() => { global.fetch = savedFetch; for (const [key, value] of Object.entries(savedEnv)) value === undefined ? delete process.env[key] : process.env[key] = value; });
function response(data, status = 200, headers = {}) { return new Response(JSON.stringify(data), { status, headers }); }
function recorder() { const out = { headers: {} }; return { out, status(value) { out.status = value; return this; }, setHeader(key, value) { out.headers[key] = value; return this; }, json(body) { out.body = body; return this; } }; }
async function run(role, query, database) {
  process.env.SUPABASE_URL = 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const requests = [];
  global.fetch = async (input, options = {}) => {
    const url = new URL(String(input)); requests.push({ url, options });
    if (url.pathname === '/auth/v1/user') return response({ id: userId });
    if (url.pathname === '/rest/v1/profiles') return response([{ id: userId, role }]);
    return database(url, options);
  };
  const res = recorder();
  await handler({ method: 'GET', query, headers: { authorization: 'Bearer customer-token' } }, res);
  return { res: res.out, requests };
}

test('customer orders are scoped to the authenticated owner and expose stable exact pagination', async () => {
  const { res, requests } = await run('customer', { limit: '2', offset: '100', year: '2025', q: 'TRACK-1' }, async (url, options) => {
    assert.equal(url.pathname, '/rest/v1/checkout_sessions');
    assert.equal(options.headers.Authorization, 'Bearer service-key');
    assert.equal(options.headers.Prefer, 'count=exact');
    return response([{ id: 'session-101', created_at: '2025-02-01T00:00:00Z', store_order_requests: [{ id: 'request-1', tracking_number: 'TRACK-1', status: 'processing', subtotal: 100, total_amount: 120, currency: 'EGP', customer_phone: 'must-not-be-selected', stores: { name: 'Store' }, store_order_request_items: [{ product_name: 'Perfume', quantity: 1, line_total: 100, currency: 'EGP' }], store_order_cart_restorations: [{ status: 'pending', customer_email: 'private' }], store_shipments: [{ carrier_name: 'Carrier', tracking_code: 'CODE', shipping_status: 'in_transit', estimated_delivery_at: null, status_note: null, updated_at: '2025-02-02T00:00:00Z', customer_address: 'private' }] }] }], 200, { 'content-range': '100-100/201' });
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.pagination, { limit: 2, offset: 100, total: 201, hasMore: true });
  assert.equal(JSON.stringify(res.body).includes('customer_phone'), false);
  assert.equal(JSON.stringify(res.body).includes('customer_address'), false);
  const query = requests.find(item => item.url.pathname.endsWith('/checkout_sessions')).url;
  assert.equal(query.searchParams.get('user_id'), `eq.${userId}`);
  assert.equal(query.searchParams.get('order'), 'created_at.desc,id.desc');
  assert.equal(query.searchParams.get('limit'), '2');
  assert.equal(query.searchParams.get('offset'), '100');
  assert.equal(query.searchParams.get('tracking_number'), 'ilike.*TRACK-1*');
  assert.equal(query.searchParams.get('created_at'), 'gte.2025-01-01');
  assert.equal(query.searchParams.has('and'), true);
  assert.equal(query.searchParams.get('select').includes('customer_phone'), false);
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('customer orders reject malformed pages without querying any order rows', async () => {
  const { res, requests } = await run('customer', { limit: '101', offset: '-1' }, async () => { throw new Error('order query must not run'); });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_page');
  assert.equal(requests.some(item => item.url.pathname.endsWith('/checkout_sessions')), false);
});

test('non-customer roles cannot use the personal order endpoint', async () => {
  const { res, requests } = await run('guest', {}, async () => { throw new Error('order query must not run'); });
  assert.equal(res.status, 403);
  assert.equal(requests.some(item => item.url.pathname.endsWith('/checkout_sessions')), false);
});

test('personal orders page exposes controls for complete active and archived order history', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'account.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'account.js'), 'utf8');
  assert.match(html, /id="loadMoreOrders"/);
  assert.match(html, /id="loadMoreArchive"/);
  assert.match(js, /accountTotal !== null \? accountSessions\.length < accountTotal/);
  assert.match(js, /loadArchive\(null, true\)/);
  assert.match(js, /loadAccount\(true\)/);
  assert.match(js, /جارٍ تحقق المنصة من بيانات شركة الشحن/);
});

test('customer orders expose the item lines and shipping amount the orders page shows, and still no contact data', async () => {
  const { res, requests } = await run('customer', {}, async () => response([{ id: 'session-7', created_at: '2026-10-01T10:00:00Z', store_order_requests: [{
    id: 'request-7', tracking_number: 'ELN-20261001-000007', status: 'processing', subtotal: 300, shipping_amount: 40, total_amount: 340, currency: 'EGP',
    customer_name: 'must-not-leak', customer_email: 'must-not-leak', customer_notes: 'must-not-leak', user_id: 'must-not-leak',
    stores: { name: 'Store', id: 'must-not-leak' },
    store_order_request_items: [{ product_name: 'Perfume', brand_name: 'Brand', size_label: '100 ml', product_size_id: '3f2f7d1e-6a58-4a38-9d0c-0c1f7d3a9b11', quantity: 2, unit_price: 150, line_total: 300, currency: 'EGP', store_product_id: 'must-not-leak' }],
    store_shipments: [{ carrier_name: 'Carrier', tracking_code: 'TRACK-1', shipping_status: 'delivered', delivered_at: '2026-10-05T12:00:00Z', delivery_verified_at: '2026-10-05T14:00:00Z', delivery_verification_reference: 'must-not-leak', updated_at: '2026-10-05T14:00:00Z' }]
  }] }]));
  assert.equal(res.status, 200);
  const request = res.body.sessions[0].store_order_requests[0];
  assert.equal(request.shipping_amount, 40);
  assert.deepEqual(request.store_order_request_items[0], { product_name: 'Perfume', brand_name: 'Brand', size_label: '100 ml', product_size_id: '3f2f7d1e-6a58-4a38-9d0c-0c1f7d3a9b11', quantity: 2, unit_price: 150, line_total: 300, currency: 'EGP' });
  assert.equal(request.store_shipments[0].delivery_verified_at, '2026-10-05T14:00:00Z');
  assert.equal(JSON.stringify(res.body).includes('must-not-leak'), false);
  const select = requests.find(item => item.url.pathname.endsWith('/checkout_sessions')).url.searchParams.get('select');
  for (const field of ['brand_name', 'size_label', 'product_size_id', 'unit_price', 'shipping_amount', 'delivery_verified_at']) assert.equal(select.includes(field), true, field);
  for (const field of ['customer_', 'user_id', 'store_product_id', 'delivery_verification_reference']) assert.equal(select.includes(field), false, field);
});

test('the customer sees only the time of his own cancellation request, as a list, and never the reason or the user id', async () => {
  const send = async cancellation => {
    const { res, requests } = await run('customer', {}, async () => response([{ id: 'session-1', created_at: '2026-10-27T00:00:00Z', store_order_requests: [{ id: 'request-1', tracking_number: 'ELN-20261027-123456', status: 'awaiting_store_confirmation', subtotal: 100, currency: 'EGP', store_order_cancellation_requests: cancellation, store_order_request_items: [], store_shipments: [] }] }]));
    assert.equal(res.status, 200);
    return { request: res.body.sessions[0].store_order_requests[0], requests };
  };
  const row = { created_at: '2026-10-27T10:00:00Z', reason: 'private reason', user_id: 'private-user', request_id: 'private' };
  const array = await send([row]);
  assert.match(array.requests.find(item => item.url.pathname.endsWith('/checkout_sessions')).url.searchParams.get('select'), /store_order_cancellation_requests\(created_at\)/);
  assert.deepEqual(array.request.store_order_cancellation_requests, [{ created_at: '2026-10-27T10:00:00Z' }]);
  assert.deepEqual((await send(row)).request.store_order_cancellation_requests, [{ created_at: '2026-10-27T10:00:00Z' }], 'an object answer becomes a list');
  assert.deepEqual((await send(null)).request.store_order_cancellation_requests, []);
  assert.deepEqual((await send(undefined)).request.store_order_cancellation_requests, []);
  const serialized = JSON.stringify(array.request);
  for (const secret of ['private reason', 'private-user', 'private']) assert.equal(serialized.includes(secret), false, secret);
});

test('the provider\'s refusal text and time reach the customer while the order is open and unpaid, cut to 500 characters, and never beside a payment', async () => {
  const row = status => ({ id: 'session-9', created_at: '2026-11-29T10:00:00Z', store_order_requests: [{ id: 'request-9', tracking_number: 'ELN-20261129-000009', status: 'store_confirmed', subtotal: 100, total_amount: 100, currency: 'EGP', payment_status: status, payment_provider: 'paymob', payment_failure_reason: 'x'.repeat(900), payment_failed_at: '2026-11-29T10:05:00Z', store_order_request_items: [] }] });
  for (const status of ['awaiting_payment', 'not_started', 'paid', 'cod_selected']) {
    const { res, requests } = await run('customer', {}, async () => response([row(status)]));
    assert.equal(res.status, 200);
    const select = requests.find(item => item.url.pathname === '/rest/v1/checkout_sessions').url.searchParams.get('select');
    assert.match(select, /payment_failure_reason,payment_failed_at/, 'the query asks for the refusal text and its time');
    const request = res.body.sessions[0].store_order_requests[0];
    if (['paid', 'cod_selected'].includes(status)) {
      assert.equal('payment_failure_reason' in request, false, `no refusal text beside an order that is ${status}`);
      assert.equal('payment_failed_at' in request, false);
    } else {
      assert.equal(request.payment_failure_reason.length, 500, 'the text is cut to 500 characters');
      assert.equal(request.payment_failed_at, '2026-11-29T10:05:00Z');
    }
  }
});

test('return requests on an order go out with their own number, status and products; the store\'s reason only when it refused; nothing of how they travelled to the store', async () => {
  const request = (returns) => ({ id: 'request-1', tracking_number: 'TRACK-1', status: 'completed', currency: 'EGP', stores: { name: 'Store', return_window_days: 15, webhook_secret: 'must-not-travel' }, order_return_requests: returns });
  const { res, requests } = await run('customer', {}, async () => response([{ id: 'session-1', created_at: '2026-12-01T00:00:00Z', store_order_requests: [request([
    { return_number: 'RET-OLD', status: 'accepted', scope: 'whole_order', created_at: '2026-12-02T10:00:00Z', decided_at: '2026-12-03T10:00:00Z', completed_at: null, decision_reason: 'internal note', customer_reason: 'private', send_count: 4, last_send_outcome: 'responded', user_id: 'x',
      order_return_request_lines: [{ platform_order_number: 'TRACK-1-10', product_name: 'B', size_label: '50ml', quantity: 1, request_item_id: 'x' }, { platform_order_number: 'TRACK-1-2', product_name: 'A', size_label: null, quantity: 2 }] },
    { return_number: 'RET-NEW', status: 'rejected', scope: 'items', created_at: '2026-12-05T10:00:00Z', decided_at: '2026-12-06T10:00:00Z', completed_at: null, decision_reason: 'خارج سياسة الاسترجاع', order_return_request_lines: [] }
  ]), request(null), { id: 'request-2', tracking_number: 'TRACK-2', status: 'completed' }] }]));
  assert.equal(res.status, 200);
  const select = requests.find(item => item.url.pathname.endsWith('/checkout_sessions')).url.searchParams.get('select');
  assert.match(select, /order_return_requests\(return_number,status,scope,created_at,decided_at,completed_at,decision_reason,order_return_request_lines\(platform_order_number,product_name,size_label,quantity\)\)/);
  assert.doesNotMatch(select, /customer_reason|send_count|last_send_outcome|idempotency|user_id,/, 'the private columns of a return request are not selected');
  const [first, second, third] = res.body.sessions[0].store_order_requests;
  assert.deepEqual(first.stores, { name: 'Store', return_window_days: 15 }, 'the store\'s window goes out so the page can show the button while it is open; nothing else of the store');
  assert.deepEqual(first.order_return_requests.map(r => r.return_number), ['RET-NEW', 'RET-OLD'], 'the newest request first');
  assert.equal(first.order_return_requests[0].decision_reason, 'خارج سياسة الاسترجاع');
  assert.equal(Object.prototype.hasOwnProperty.call(first.order_return_requests[1], 'decision_reason'), false, 'an accepted request shows no reason');
  assert.deepEqual(first.order_return_requests[1].lines.map(l => l.platform_order_number), ['TRACK-1-2', 'TRACK-1-10'], 'products in their number order, -2 before -10');
  assert.equal(JSON.stringify(res.body).match(/customer_reason|send_count|last_send_outcome|request_item_id|internal note/), null);
  assert.deepEqual(second.order_return_requests, [], 'null means none');
  assert.deepEqual(third.order_return_requests, [], 'an order without any request gets a list, not a missing field');
});
