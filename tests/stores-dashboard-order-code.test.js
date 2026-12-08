const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The admin stores panel lets the platform set a store's code in tracking numbers (<customer>-<date>-ELAN-<CODE>-...).
// The API (api/platform-store-terms.js) and the database already do the work; this checks the panel's side. All data is fake.
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function payloadFn() {
  const source = read('stores-dashboard.js');
  const match = source.match(/function storeTermsPayload\([^)]*\) \{[\s\S]*?\n\}/);
  assert.ok(match, 'stores-dashboard.js defines storeTermsPayload');
  const sandbox = {};
  vm.runInNewContext(`${match[0]}; this.storeTermsPayload = storeTermsPayload;`, sandbox);
  return sandbox.storeTermsPayload;
}

const STORE = 'f6ab1d8d-1087-4112-8976-1210d1ec8c55';

test('the terms form sends the code only when it is a new one', () => {
  const payload = payloadFn();
  assert.deepEqual({ ...payload(STORE, 14, 'newcode', '') }, { storeId: STORE, commissionRate: 15, returnWindowDays: 14, orderCode: 'NEWCODE' }, 'a typed code goes up in capitals');
  assert.deepEqual({ ...payload(STORE, 14, ' ab12 ', null) }, { storeId: STORE, commissionRate: 15, returnWindowDays: 14, orderCode: 'AB12' }, 'and is trimmed');
  assert.equal('orderCode' in payload(STORE, 14, '', 'AFNAN'), false, 'an empty field leaves the store code alone');
  assert.equal('orderCode' in payload(STORE, 14, 'afnan', 'AFNAN'), false, 'an unchanged code is not sent (a store with orders would refuse even that)');
  assert.equal('orderCode' in payload(STORE, 14, undefined, undefined), false, 'no field at all sends no code');
  assert.equal(payload(STORE, 30, '', 'AFNAN').returnWindowDays, 30, 'the return window always goes');
  assert.equal(payload(STORE, 30, '', 'AFNAN').commissionRate, 15, 'the fixed commission rate always goes');
});

test('the form has a code field, the detail shows the code and the API returns it', () => {
  const dashboard = read('stores-dashboard.js');
  assert.match(dashboard, /<input name="orderCode"[^>]*pattern="\[A-Za-z\]\[A-Za-z0-9\]\{1,15\}"[^>]*dir="ltr"/, 'a left-to-right code input with the same pattern as the database');
  assert.match(dashboard, /name="orderCode"[^>]*value="\$\{escStore\(store\.order_code \|\| ''\)\}"/, 'prefilled from the store and escaped');
  assert.match(dashboard, /\['كود المتجر في رقم التتبع', store\.order_code \|\| 'غير محدد'\]/, 'the detail shows the code');
  assert.match(read('api/platform-store-detail.js'), /const STORE_SELECT = '[^']*\border_code\b/, 'the store detail API selects order_code');
  assert.match(read('api/platform-stores.js'), /select: '[^']*\border_code\b/, 'the stores list API selects order_code');
});

test('every refusal the API gives for the code has a readable Arabic text', () => {
  const portal = read('portal.js');
  const api = read('api/platform-store-terms.js');
  for (const error of ['invalid_order_code', 'order_code_taken', 'order_code_locked']) {
    assert.ok(api.includes(`'${error}'`), `${error} is a refusal the API gives`);
    assert.match(portal, new RegExp(`\\b${error}: '[^']+'`), `${error} has a text in portal.js`);
  }
});
