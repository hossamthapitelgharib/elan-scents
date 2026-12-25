// The customer's side of a return request on «طلباتي» (account.js + account.css): when the button shows, what a request looks like in each state (with the store's
// reason only when it refused), and the panel that makes one, driven the way a customer would (open, choose, send) against a fake of api/customer-order-return.js.
// account.js runs in a stub page; every order below is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const SIZE = '3f2f7d1e-6a58-4a38-9d0c-0c1f7d3a9b11';
const TRACKING = '12-20261205-ELAN-AFNAN-000123-0045';
const RETURN_NUMBER = '12-20261210-RET-AFNAN-000007-0003';
const DAY = 86400000;
const ago = days => new Date(Date.now() - days * DAY).toISOString();

function node() {
  return { hidden: false, textContent: '', innerHTML: '', value: '', disabled: false, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, handlers: {}, addEventListener(type, handler) { (this.handlers[type] = this.handlers[type] || []).push(handler); }, querySelector() { return node(); }, closest() { return null; } };
}
function load(fetchImpl) {
  const nodes = new Map();
  const handlers = {};
  const document = { hidden: false, activeElement: null, querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); }, addEventListener(type, handler) { (handlers[type] = handlers[type] || []).push(handler); } };
  const calls = [];
  const context = { document, console, URLSearchParams, Date, Math, Number, String, JSON, Set, Array, Object, Promise, Error, encodeURIComponent, isNaN,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { hash: '', pathname: '/account.html', search: '', origin: 'https://shop.example.invalid' }, history: { replaceState() {} },
    Portal: { errorMessages: {}, session: () => null, auth: () => ({ Authorization: 'Bearer test-token' }), errorText: (e, f) => (e && e.message) || f },
    setTimeout: () => 0, setInterval: () => 0,
    fetch: async (url, options) => { calls.push({ url: String(url), body: options && options.body ? JSON.parse(options.body) : null, headers: options && options.headers }); return fetchImpl(String(url), options); } };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(read('account.js'), context, { filename: 'account.js' });
  const fire = (type, target) => { for (const handler of handlers[type] || []) handler({ target }); };
  // a stub element for the delegated handlers: it answers closest() for the attribute selectors the page uses
  const element = (attrs, extra = {}) => ({ closest: selector => { const hit = Object.keys(attrs).find(key => selector.includes(`[${key}]`)); return hit ? { dataset: attrs[hit] } : (extra.closest && extra.closest(selector)) || null; }, ...extra });
  return {
    calls, fire, element,
    run: code => vm.runInContext(code, context),
    html: selector => document.querySelector(selector).innerHTML,
    seed(orders) { context.__orders = [{ id: 's1', store_order_requests: orders }]; vm.runInContext('accountSessions = __orders; renderAccount(accountSessions)', context); }
  };
}
const delivered = (extra = {}, shipment = {}) => ({
  id: 'r1', tracking_number: TRACKING, status: 'completed', subtotal: 700, shipping_amount: 50, total_amount: 750, currency: 'EGP', created_at: ago(5), stores: { name: 'Test Store', return_window_days: 15 },
  store_order_request_items: [
    { product_name: 'Perfume One', brand_name: 'Test Brand', size_label: '100 ml', product_size_id: SIZE, quantity: 2, unit_price: 200, line_total: 400, currency: 'EGP', platform_order_number: `${TRACKING}-1` },
    { product_name: 'Perfume Two', brand_name: 'Test Brand', size_label: '50 ml', product_size_id: SIZE, quantity: 1, unit_price: 300, line_total: 300, currency: 'EGP', platform_order_number: `${TRACKING}-2` }],
  store_shipments: [{ carrier_name: 'Carrier', tracking_code: 'C-1', shipping_status: 'delivered', delivered_at: ago(2), delivery_verified_at: ago(2), updated_at: ago(2), ...shipment }],
  order_return_requests: [], ...extra
});
const eligible = (extra = {}) => ({ ok: true, trackingNumber: TRACKING, eligible: true, reason: null, deadline: new Date(Date.now() + 13 * DAY).toISOString(),
  lines: [{ platformOrderNumber: `${TRACKING}-1`, productName: 'Perfume One', sizeLabel: '100 ml', orderedQuantity: 2, availableQuantity: 2 }, { platformOrderNumber: `${TRACKING}-2`, productName: 'Perfume Two', sizeLabel: '50 ml', orderedQuantity: 1, availableQuantity: 1 }], ...extra });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const idle = () => new Promise(resolve => setImmediate(resolve));

test('the button shows only while the store\'s window is open, counted from the carrier\'s confirmed delivery', () => {
  const p = load(async () => json({}));
  const has = request => /data-return-open="r1"/.test(p.run(`requestLine(${JSON.stringify(request)})`));
  assert.equal(has(delivered()), true, 'delivered two days ago, a 15-day window');
  assert.equal(has(delivered({}, { delivered_at: ago(20), delivery_verified_at: ago(20) })), false, 'the window has ended');
  assert.equal(has(delivered({}, { delivery_verified_at: null })), false, 'the carrier has not confirmed the delivery');
  assert.equal(has(delivered({ stores: { name: 'Test Store', return_window_days: null } })), false, 'a store with no window set');
  assert.equal(has(delivered({ stores: { name: 'Test Store' } })), false, 'no window known');
  assert.equal(has(delivered({ status: 'cancelled', store_shipments: [] })), false, 'an order that never arrived');
  const active = p.run(`requestLine(${JSON.stringify({ ...delivered(), status: 'processing', store_shipments: [] })})`);
  assert.doesNotMatch(active, /data-return-open|ret-panel/, 'an order still being followed has no return');
});

test('a request on an order shows its number, what it covers and where it stands; the store\'s reason only when it refused, and escaped', () => {
  const p = load(async () => json({}));
  const lines = [{ platform_order_number: `${TRACKING}-2`, product_name: 'Perfume <b>Two</b>', size_label: '50 ml', quantity: 1 }];
  const html = status => p.run(`requestLine(${JSON.stringify(delivered({ order_return_requests: [{ return_number: RETURN_NUMBER, status, scope: 'items', created_at: ago(1), decision_reason: status === 'rejected' ? 'خارج <i>سياسة</i> المتجر' : 'INTERNAL-STORE-NOTE', lines }] }))})`);
  const requested = html('requested');
  assert.match(requested, new RegExp(`<span dir="ltr">${RETURN_NUMBER}</span>`));
  assert.match(requested, /بانتظار رد المتجر/);
  assert.match(requested, /منتجات محددة/);
  assert.match(requested, new RegExp(`<span dir="ltr">${TRACKING}-2</span> Perfume &lt;b&gt;Two&lt;/b&gt; \\(50 ml\\) × 1`));
  assert.match(html('accepted'), /قبل المتجر الطلب/);
  assert.match(html('completed'), /اكتمل الارتجاع/);
  const rejected = html('rejected');
  assert.match(rejected, /رفض المتجر طلب الارتجاع\. السبب: خارج &lt;i&gt;سياسة&lt;\/i&gt; المتجر/);
  assert.doesNotMatch(requested + html('accepted') + html('completed'), /السبب|INTERNAL-STORE-NOTE/, 'no reason unless refused');
  const whole = p.run(`requestLine(${JSON.stringify(delivered({ order_return_requests: [{ return_number: RETURN_NUMBER, status: 'requested', scope: 'whole_order', created_at: ago(1), lines }] }))})`);
  assert.match(whole, /الطلب كله/);
  assert.equal(p.run(`returnsLineA(${JSON.stringify(delivered())})`), '', 'no request, no box');
});

test('opening the panel asks the database first; an order that cannot be returned says why, in plain words, and offers no form', async () => {
  const reasons = { window_ended: /انتهت مهلة الارتجاع/, not_delivered: /لم تؤكد شركة الشحن/, too_many: /طلبات ارتجاع مفتوحة كثيرة/, nothing_left: /لا توجد منتجات متبقية/ };
  for (const [reason, pattern] of Object.entries(reasons)) {
    const p = load(async () => json({ ok: true, eligible: false, reason, lines: [] }));
    p.seed([delivered()]);
    p.fire('click', p.element({ '[data-return-open]': { returnOpen: 'r1' }, 'data-return-open': { returnOpen: 'r1' } }));
    await idle();
    const html = p.html('#recentOrders');
    assert.match(html, pattern, reason);
    assert.doesNotMatch(html, /data-ret-send/, reason);
    assert.deepEqual(p.calls[0].body, { orderId: 'r1', action: 'options' });
    assert.equal(p.calls[0].headers.Authorization, 'Bearer test-token');
  }
  const down = load(async () => json({ ok: false, error: 'order_not_delivered' }, 409));
  down.seed([delivered()]);
  down.fire('click', down.element({ 'data-return-open': { returnOpen: 'r1' } }));
  await idle();
  assert.match(down.html('#recentOrders'), /لم تؤكد شركة الشحن/);
  const broken = load(async () => { throw new Error('offline'); });
  broken.seed([delivered()]);
  broken.fire('click', broken.element({ 'data-return-open': { returnOpen: 'r1' } }));
  await idle();
  assert.match(broken.html('#recentOrders'), /تعذر إرسال طلب الارتجاع الآن/);
});

test('the whole order goes with the reason and a retry key; the same key travels again on a second tap, and the panel then shows the new return number', async () => {
  let n = 0;
  const p = load(async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.action === 'options') return json(eligible());
    n += 1;
    return json({ ok: true, returnId: 'ret1', returnNumber: RETURN_NUMBER, trackingNumber: TRACKING, scope: body.scope, status: 'requested', lines: [], duplicate: n > 1 });
  });
  p.seed([delivered()]);
  p.fire('click', p.element({ 'data-return-open': { returnOpen: 'r1' } }));
  await idle();
  const ready = p.html('#recentOrders');
  assert.match(ready, /يمكنك طلب الارتجاع حتى/);
  assert.match(ready, /name="retScope" value="whole_order" checked/);
  assert.match(ready, /id="retReason"/);
  assert.doesNotMatch(ready, /<textarea/, 'no textarea anywhere on this page (account-page-design guard)');
  assert.doesNotMatch(ready, /data-ret-pick/, 'a whole-order request lists no products to pick');
  p.fire('input', { id: 'retReason', value: '  المنتج لا يناسبني  ' });
  p.fire('click', p.element({ 'data-ret-send': {} }));
  await idle();
  const sent = p.calls.find(call => call.body.action === 'request').body;
  assert.equal(sent.orderId, 'r1');
  assert.equal(sent.scope, 'whole_order');
  assert.equal(sent.reason, 'المنتج لا يناسبني', 'trimmed');
  assert.match(sent.idempotencyKey, /^ret-[A-Za-z0-9._:-]{8,}$/);
  assert.equal('lines' in sent, false);
  const done = p.html('#recentOrders');
  assert.match(done, new RegExp(`تم استلام طلب الارتجاع رقم <span dir="ltr">${RETURN_NUMBER}</span>`));
  assert.doesNotMatch(done, /data-ret-send/, 'no second send from the same panel once done');
  p.fire('click', p.element({ 'data-ret-close': {} }));
  assert.doesNotMatch(p.html('#recentOrders'), /ret-panel/, 'closing removes the panel');
});

test('chosen products go with their numbers and quantities; nothing chosen is refused before anything is sent; a database refusal is shown in the panel and the customer can try again', async () => {
  let refuse = true;
  const p = load(async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.action === 'options') return json(eligible());
    if (refuse) { refuse = false; return json({ ok: false, error: 'return_quantity_exceeds' }, 400); }
    return json({ ok: true, returnNumber: RETURN_NUMBER });
  });
  p.seed([delivered()]);
  p.fire('click', p.element({ 'data-return-open': { returnOpen: 'r1' } }));
  await idle();
  p.fire('change', p.element({}, { name: 'retScope', value: 'items', dataset: {}, closest: selector => (selector === '[data-ret-panel]' ? {} : null) }));
  const items = p.html('#recentOrders');
  assert.match(items, new RegExp(`data-ret-pick="${TRACKING}-1"`));
  assert.match(items, new RegExp(`data-ret-pick="${TRACKING}-2"`));
  assert.match(items, new RegExp(`<span dir="ltr">${TRACKING}-1</span> Perfume One \\(100 ml\\)`));
  p.fire('click', p.element({ 'data-ret-send': {} }));
  await idle();
  assert.equal(p.calls.filter(call => call.body.action === 'request').length, 0, 'nothing chosen: nothing sent');
  assert.match(p.html('#recentOrders'), /اختر منتجًا واحدًا على الأقل/);
  const panel = { closest: selector => (selector === '[data-ret-panel]' ? {} : selector === '.ret-item' ? { querySelector: () => ({ value: '2' }) } : null) };
  p.fire('change', { ...panel, dataset: { retPick: `${TRACKING}-1` }, checked: true, name: '' });
  p.fire('change', { ...panel, dataset: { retQty: `${TRACKING}-1` }, value: '1', name: '' });
  p.fire('click', p.element({ 'data-ret-send': {} }));
  await idle();
  const first = p.calls.filter(call => call.body.action === 'request');
  assert.deepEqual(first[0].body.lines, [{ platformOrderNumber: `${TRACKING}-1`, quantity: 1 }], 'the product picked, with the quantity the customer set');
  assert.equal(first[0].body.scope, 'items');
  assert.match(p.html('#recentOrders'), /الكمية المطلوبة أكبر من المتاح للارتجاع/, 'the refusal is shown in the panel');
  assert.match(p.html('#recentOrders'), /data-ret-send/, 'and the form stays so the customer can correct it');
  p.fire('click', p.element({ 'data-ret-send': {} }));
  await idle();
  const second = p.calls.filter(call => call.body.action === 'request');
  assert.equal(second[1].body.idempotencyKey, second[0].body.idempotencyKey, 'a retry carries the same key, so a double tap is one request');
  assert.match(p.html('#recentOrders'), /تم استلام طلب الارتجاع/);
});

test('every database key the customer door can answer has a plain Arabic sentence on the page; the page, the stylesheet and the cancel guard agree', () => {
  const source = read('account.js'), css = read('account.css');
  for (const key of ['order_not_delivered', 'return_window_ended', 'too_many_returns', 'nothing_to_return', 'return_quantity_exceeds', 'invalid_return_lines', 'reason_too_long', 'rate_limited', 'order_not_found']) assert.match(source, new RegExp(`\\b${key}:`), key);
  assert.doesNotMatch(source, /<textarea|\bprompt\(|\bconfirm\(|\balert\(|onclick=|onchange=/, 'no cancel reason box, no native dialog, no inline handler');
  for (const selector of ['.ret-box', '.ret-panel', '.ret-items', '.order-return']) assert.ok(css.includes(`body.acct ${selector}`) || css.includes(`body.acct .acct-order ${selector}`), selector);
  const rules = css.slice(css.indexOf('A return request: the requests')).split('\n').filter(line => /\{/.test(line));
  assert.ok(rules.length > 8 && rules.every(line => line.startsWith('body.acct')), 'the return styles all sit under body.acct');
});
