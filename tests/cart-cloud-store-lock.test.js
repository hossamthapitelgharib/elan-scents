// A customer who comes back to the shop gets the cart from the account (syncCartFromCloud → customerCartRows). Those lines carry only the perfume size and the
// store product, never the store: the store is known from the current offer. The «غير متاح حاليًا» lock on the cart button asks the order page whether the
// store is connected, and the order page answers «yes» for any store it is not told about (an unknown answer must not lock everyone). So the cart must tell it
// the store of EVERY line, however the line got into the cart; before this was fixed a returning customer saw an open «تنفيذ الطلب» for a store that is not
// connected, and the button took him to «حسابي» and to no order page.
// The real functions are cut out of app-core.js and run in a VM with stubs; no network, no real customer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = fs.readFileSync(path.join(__dirname, '..', 'app-core.js'), 'utf8');
const lines = core.split('\n');
const line = (prefix) => { const found = lines.filter((l) => l.startsWith(prefix)); assert.equal(found.length, 1, prefix); return found[0]; };
const SOURCE = [line('function esc('), line('var ORDER_UI='), line('function customerCartRows('), line('function cartGroups('), line('function cartHTML(')].join('\n');

const SIZE = '3f2f7d1e-6a58-4a38-9d0c-0c1f7d3a9b11';
const STORE_PRODUCT = '9d7b2c1a-4e55-4b3a-8c11-1f2e3d4c5b6a';
const CLOSED_STORE = '67db0c38-4a66-4b71-a988-cede2b9645a6';
const OPEN_STORE = 'd6221ac1-e9ed-4053-970b-bd7e23deb1d4';

// The same rule as ElanOrderPage.ready in order-page.js: only a store the server said is NOT ready is locked; a missing store id is never locked.
const readyLike = (map) => (storeId) => !(map && storeId && map[storeId] === false);

function setup({ storeId, map }) {
  const offer = { storeProductId: STORE_PRODUCT, storeId, store: 'Store A', price: 150, cur: 'EGP', stock: 9 };
  const context = {
    console, JSON, Date, Math, String, Number, Promise, Error, TypeError, Array, Object, encodeURIComponent,
    lang: 'ar', AUTH: { access_token: 'token', user: { id: 'user-1' } },
    LB: { ar: { total: 'الإجمالي', taxnote: 'بيان الضريبة' }, en: { total: 'Total', taxnote: 'Tax note' } }, T: () => ({ she: {} }),
    byId: (id) => (id === SIZE ? { id: SIZE, name: 'Perfume', brand: 'Brand', sz: '100 ml' } : null),
    platformEligibleOffer: () => offer,
    sidForStoreProduct: (id) => (id === STORE_PRODUCT ? SIZE : ''),
    reconcileCart: () => false, cartChangesHTML: () => '', cartQtyCut: () => false,
    ElanOrderPage: { ready: readyLike(map), warm() {} }
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(SOURCE, context);
  return context;
}

// What the account sends back for the customer's cart: {storeProductId, quantity} only.
const cloudCart = (context) => vm.runInContext(`customerCartRows([{ storeProductId: '${STORE_PRODUCT}', quantity: 2 }]).items`, context);

test('a cart line that came from the account has no store of its own, and that is exactly the case the lock must still cover', () => {
  const context = setup({ storeId: CLOSED_STORE, map: { [CLOSED_STORE]: false } });
  const [line] = cloudCart(context);
  assert.equal(line.storeId, undefined);
  assert.equal(line.storeProductId, STORE_PRODUCT);
});

test('a returning customer\'s cart (lines from the account) locks the button of a store that is not connected', () => {
  const context = setup({ storeId: CLOSED_STORE, map: { [CLOSED_STORE]: false } });
  context.CART = cloudCart(context);
  const html = vm.runInContext('cartHTML()', context);
  assert.match(html, new RegExp(`data-order-store="${CLOSED_STORE}"[^>]*disabled aria-disabled="true"[^>]*>غير متاح حاليًا</button>`));
  assert.doesNotMatch(html, /تنفيذ الطلب <span>/);
});

test('a returning customer\'s cart keeps «تنفيذ الطلب» open for a store that is connected', () => {
  const context = setup({ storeId: OPEN_STORE, map: { [OPEN_STORE]: true } });
  context.CART = cloudCart(context);
  const html = vm.runInContext('cartHTML()', context);
  assert.match(html, new RegExp(`data-order-store="${OPEN_STORE}"[^>]*>تنفيذ الطلب <span>→</span></button>`));
  assert.doesNotMatch(html, /data-order-store="[^"]*"[^>]*disabled/);
});

test('a line added in this browser (it carries its store) is locked the same way', () => {
  const context = setup({ storeId: CLOSED_STORE, map: { [CLOSED_STORE]: false } });
  context.CART = [{ sid: SIZE, storeProductId: STORE_PRODUCT, q: 1, storeId: CLOSED_STORE, storeName: 'Store A', observedPrice: 150, currency: 'EGP' }];
  const html = vm.runInContext('cartHTML()', context);
  assert.match(html, /disabled aria-disabled="true"[^>]*>غير متاح حاليًا<\/button>/);
});

test('the store the cart hands to the order page is the store of the offer, for every kind of line', () => {
  const context = setup({ storeId: CLOSED_STORE, map: {} });
  const asked = [];
  context.ElanOrderPage.ready = (id) => { asked.push(id); return true; };
  context.CART = [...cloudCart(context), { sid: SIZE, storeProductId: STORE_PRODUCT, q: 1, storeId: CLOSED_STORE, storeName: 'Store A', observedPrice: 150, currency: 'EGP' }];
  vm.runInContext('cartHTML()', context);
  assert.ok(asked.length >= 1);
  for (const id of asked) assert.equal(id, CLOSED_STORE);
});
