/* The storefront menu order and sign-in entries, the compact perfume card, the product page that carries everything the card no longer shows,
   and the favourites that work without an account. The real functions from app-core.js run in a small VM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const core = read('app-core.js');
const css = read('style-3.css');
const top = read('style.css');

const oneLine = (start) => { const i = core.indexOf(start); assert.ok(i >= 0, start); return core.slice(i, core.indexOf('\n', i)); };
const between = (start, end) => { const i = core.indexOf(start), j = core.indexOf(end, i); assert.ok(i >= 0 && j > i, start); return core.slice(i, j); };

function store() {
  const data = {};
  return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: (k) => { delete data[k]; }, data };
}

function harness({ lang = 'ar', auth = null, perfumes = [], announcements = [], dataReady = true } = {}) {
  const menu = { innerHTML: '' }, favButtons = [], cartButtons = [], badge = { attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); } };
  const sheetBody = { innerHTML: '' };
  const sheetEl = { hidden: true, dataset: {} };
  const localStorage = store(), calls = [];
  const document = {
    getElementById: (id) => (id === 'menu' ? menu : id === 'sheet' ? sheetEl : id === 'sheetB' ? sheetBody : null),
    querySelector: (selector) => (selector === 'button[data-sheet="fav"]' ? badge : null),
    querySelectorAll: (selector) => (selector === '[data-fav]' ? favButtons : selector === '.cartb[data-add]' ? cartButtons : []),
    body: { classList: { add() {}, remove() {} } }
  };
  const fetches = [];
  const context = vm.createContext({ document, localStorage, window: {}, lang, AUTH: auth, PERFUMES: perfumes, ANNOUNCEMENTS: announcements, DATA_READY: dataReady, console,
    SB: { url: 'https://project.example.invalid', key: 'anon-key' }, Object, encodeURIComponent, RegExp, String, JSON,
    clearCartIntentState: () => localStorage.removeItem('elan_cart_intents'),
    fetch: async (url, init) => { fetches.push({ url: String(url), init: init || {} }); return { ok: true, json: async () => [] }; },
    setTimeout: (fn) => { fn(); return 0; }, location: { reload: () => calls.push('reload') } });
  const texts = vm.runInContext(read('texts.js') + ';D', context);
  context.D = texts;
  const code = [
    oneLine('var XBTN='), oneLine('var LOGO='), oneLine('var LB='), oneLine('en:{home:'),
    oneLine('var CARTSVG='), oneLine('var CARTADD='), oneLine('var PHB='), oneLine('function inCart'), oneLine('function cartMarks'), oneLine('function cartBadge'), oneLine('var SP_BY_ID='), oneLine('function ratingCount'), oneLine('function ratingHTML'), oneLine('function rateMini'), oneLine('function byId'), oneLine('function nmOf'), oneLine('function sec('), oneLine('function T()'),
    oneLine('function taxNote'), oneLine('function platformEligibleOffer('), oneLine('function best('), oneLine('function closeSheet'),
    between('var FAVS=[]', '\nvar SP_BY_ID='), oneLine('function authUserId'), oneLine('function authHeaders'), between('/* Favourites follow the account', 'async function pushCartToCloud'), between('function prodView', '\nfunction strip('), oneLine('function strip('),
    between('var MENU_ORDER=', 'function logoutNow'), oneLine('function mailEvent'), oneLine('function logoutNow'),
    between('function sheet(k)', '\nfunction sendMsg')
  ].join('\n').replace(/^var LB=\{ar:/m, 'var LB={ar:');
  vm.runInContext(code.replace('var LB=', 'var LB='), context);
  return { context, menu, favButtons, cartButtons, badge, sheetBody, sheetEl, localStorage, calls, fetches, run: (src) => vm.runInContext(src, context) };
}

const sample = (extra = {}) => {
  const offer = { store: 'Afnan Egypt', storeId: 's1', storeProductId: 'sp1', price: 1380, cur: 'EGP', avail: true, flags: [], stock: 12, tax: true, ship: false };
  return { id: 'p1', pid: 'q1', name: 'Club de Nuit Iconic', pn: 'Club de Nuit Iconic', brand: 'Armaf', sz: '105 مل', sizeMl: 105, img: '/a.png', cats: [0], occs: [0, 1], notes: [0],
    rating: 4.3, sd: 'وصف قصير للعطر', desc: 'وصف كامل للعطر', comp: 'برغموت وعود', ind: [],
    allEligibleOffers: [offer], platformEligibleOffer: offer, offersByStore: { s1: offer }, ...extra };
};

const labels = (html) => [...html.matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);

test('menu: MASTERPIECES sits right under Categories, in Arabic and English', () => {
  for (const lang of ['ar', 'en']) {
    /* «وصل حديثًا» has its entry only while a perfume is new (owner, 1 Dec 2026), so this order is checked with one */
    const h = harness({ lang, perfumes: [sample({ platformEligibleOffer: { ...sample().platformEligibleOffer, flags: ['new'] } })] });
    h.run('buildMenu()');
    const list = labels(h.menu.innerHTML), t = h.context.D[lang].menu;
    const cats = list.indexOf(t[6]), master = list.indexOf(t[5]);
    assert.ok(cats > 0 && master === cats + 1, lang + ': MASTERPIECES must follow Categories directly: ' + list.join(' | '));
    assert.equal(list[master + 1], t[7], 'Occasions follows');
    assert.deepEqual(list.slice(0, 5), [t[1], t[2], t[3], t[4], t[6]], 'the entries before Categories keep their order');
  }
});

test('menu: Create account, Sign in and Sign out are always listed in that order; the one that does not apply is dimmed', () => {
  const out = harness();
  out.run('buildMenu()');
  const t = out.context.D.ar.menu, signedOut = labels(out.menu.innerHTML);
  assert.deepEqual(signedOut.slice(-4), [t[14], t[13], t[15], t[16]], 'Create account, Sign in, Sign out, My account');
  assert.match(out.menu.innerHTML, /<a data-sheet="signup">[^<]*<\/a><a data-sheet="login">[^<]*<\/a><a class="off" data-menu-note="notin">تسجيل الخروج<\/a><a class="off" data-menu-note="notin">حسابي<\/a>/);
  assert.doesNotMatch(out.menu.innerHTML, /data-logout/, 'signed out: sign out only explains itself');
  const inn = harness({ auth: { access_token: 'token', user: { id: 'u1' } } });
  inn.run('buildMenu()');
  const signedIn = labels(inn.menu.innerHTML);
  assert.deepEqual(signedIn.slice(-4), [t[14], t[13], t[15], t[16]], 'same order when signed in, My account right under Sign out');
  assert.equal(t[15], 'تسجيل الخروج');
  assert.match(inn.menu.innerHTML, /<a class="off" data-menu-note="already">[^<]*<\/a><a class="off" data-menu-note="already">[^<]*<\/a><a data-logout>تسجيل الخروج<\/a><a data-account>حسابي<\/a>/);
  assert.doesNotMatch(inn.menu.innerHTML, /data-sheet="(login|signup)"/, 'signed in: no sign-in forms are opened from the menu');
  assert.equal(inn.context.D.en.menu[15], 'Sign Out');
  assert.match(core, /var mn=e\.target\.closest\('\[data-menu-note\]'\);if\(mn\)\{e\.preventDefault\(\);toast\(LB\[lang\]\[mn\.dataset\.menuNote\]\|\|''\);return\}/);
  assert.match(core, /notin:'أنت غير مسجّل الدخول حاليًا',already:'أنت مسجّل الدخول بالفعل'/);
  assert.match(core, /notin:'You are not signed in',already:'You are already signed in'/);
  assert.match(css, /#menu a\.off\{opacity:\.4;cursor:default\}/);
});

test('menu follows the sign-in state after login, expiry and sign-in from another tab', () => {
  assert.match(core, /AUTH=d;try\{localStorage\.setItem\('elan_auth_session',JSON\.stringify\(d\)\)\}catch\(e\)\{\}adoptAccountLists\(d\.user&&d\.user\.id\);buildMenu\(\);/);
  assert.match(core, /AUTH=null;buildMenu\(\);try\{toast\('انتهت جلسة الدخول/);
  assert.match(core, /window\.addEventListener\('storage',crossTabAuth\);/);
  assert.match(core, /function crossTabAuth\(e\)\{[^]*?catch\(_\)\{next=null\}AUTH=next;[^]*?adoptAccountLists\(after\);buildMenu\(\);[^]*?carryClaim\(next&&next\.access_token,next&&next\.user\)/, 'a session written by another tab updates the menu, then claims before the account lists sync (tests/cross-tab-auth.test.js runs it)');
  assert.match(core, /var m=document\.getElementById\('menu'\);buildMenu\(\);/);
});

test('menu: sign out revokes the session, clears the cart cache and reloads, like the account page', async () => {
  const h = harness({ auth: { access_token: 't' } });
  const signOut = [], order = []; h.context.window.ElanAuth = { signOut: () => { signOut.push(1); order.push('signOut'); return Promise.resolve(); } };
  h.context.fetch = (url, init) => { order.push('fetch:' + url); return Promise.resolve({ ok: true }); };
  h.context.ElanAuth = h.context.window.ElanAuth;
  h.context.window.GuestIdentity = { prepareLogout: () => Promise.resolve() };
  h.context.GuestIdentity = h.context.window.GuestIdentity;
  h.localStorage.setItem('elan_auth_session', '{}'); h.localStorage.setItem('elan_cart', '[]'); h.localStorage.setItem('elan_favs', '["p1"]'); h.localStorage.setItem('elan_orders', '[1]');
  h.run('logoutNow()');
  await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(signOut.length, 1);
  assert.deepEqual(order, ['signOut'], 'signing out ends the session and asks nothing else of the server: no goodbye mail');
  assert.equal(h.localStorage.getItem('elan_auth_session'), null);
  assert.equal(h.localStorage.getItem('elan_cart'), null);
  assert.equal(h.localStorage.getItem('elan_favs'), null, 'a shared device must not keep the previous person\'s favourites');
  assert.equal(h.localStorage.getItem('elan_orders'), '[1]', 'the orders copy is left alone');
  assert.deepEqual(h.calls, ['reload']);
  assert.match(core, /var ln=e\.target\.closest\('\[data-logout-now\]'\);if\(ln\)\{e\.preventDefault\(\);logoutNow\(\);return\}var lo=e\.target\.closest\('\[data-logout\]'\);if\(lo\)\{e\.preventDefault\(\);document\.getElementById\('menu'\)\.classList\.remove\('open'\);confirmLogout\(\);return\}/, 'the menu entry only asks; «OK» signs out');
});

test('card front shows only image, heart, name, brand, size, price and add to cart', () => {
  const h = harness({ perfumes: [sample()] });
  const html = h.run('pc({p:PERFUMES[0],b:best(PERFUMES[0])})');
  assert.match(html, /<img src="\/a\.png"/);
  assert.match(html, /class="favb" data-fav="p1" aria-pressed="false"/);
  assert.match(html, /<h4>Club de Nuit Iconic<\/h4>/);
  assert.match(html, /<span>Armaf<\/span><span>105 مل<\/span>/);
  assert.match(html, /<span class="price">1380<small>EGP<\/small><\/span>/);
  assert.match(html, /<button type="button" class="cartb" data-add="p1" aria-label="أضف إلى العربة"><svg class="i-add"/);
  assert.match(html, /data-go="prod\|p1"/);
  for (const gone of ['class="rating"', 'class="sd"', 'class="tgs"', 'class="tg"', 'Afnan Egypt', 'class="vd"', 'عرض التفاصيل', 'وصف قصير', 'نهاري', 'رجالي']) assert.ok(!html.includes(gone), gone + ' belongs on the product page');
  assert.equal((html.match(/<button/g) || []).length, 2, 'only the heart and the cart button');
});

test('card for a product with no offer shows the soon label and no cart button', () => {
  const h = harness({ perfumes: [sample({ platformEligibleOffer: null, allEligibleOffers: [], offersByStore: {} })] });
  const html = h.run('pc({p:PERFUMES[0],b:null})');
  assert.match(html, /class="st"/);
  assert.doesNotMatch(html, /cartb|class="price"/);
  assert.match(html, /data-fav="p1"/, 'it can still be favourited');
});

test('product page carries what the card dropped, plus buying controls and the heart', () => {
  const h = harness({ perfumes: [sample()] });
  const html = h.run("prodView({sid:'p1'},LB[lang],T())");
  for (const part of ['Club de Nuit Iconic', 'Armaf', '105 مل', 'class="rating"', 'Afnan Egypt', 'يُباع لدى', 'وصف قصير للعطر', 'وصف كامل للعطر', 'برغموت وعود', 'السعر شامل الضريبة', 'أقصى كمية متاحة: 12']) assert.ok(html.includes(part), part);
  assert.match(html, /data-fav="p1"/);
  assert.match(html, /<button type="button" class="qb" data-qstep="-1" aria-label="[^"]+" disabled>\u2212<\/button><input id="qty" type="number" min="1" value="1" max="12"><button type="button" class="qb" data-qstep="1" aria-label="[^"]+">\+<\/button>/, 'the quantity: − , the number, +');
  assert.match(html, /<button class="btn pdadd" data-add="p1" data-q="qty">/);
  assert.doesNotMatch(html, /<dl/, 'the old list of rows is gone: the store is a line of the buy box now');
  assert.match(html, /<small class="pdsold">يُباع لدى <b>Afnan Egypt<\/b><\/small>/);
});

const LABELS = "CATALOG_TAXONOMY_LABELS = { cats: { women: 'نسائي', unisex: 'عطر يجمعنا' }, occ: { gift: 'هدية', day: 'نهاري' }, notes: { amber: 'عنبري', oud: 'عود' } }";
const tabsOf = (html) => [...html.matchAll(/<section class="pds" id="pds-(\w+)"/g)].map((m) => m[1]);

test('product page (owner, 28 Dec): the parts in the order notes, occasions, categories, description, all in sight, no button to press', () => {
  const h = harness({ perfumes: [sample({ gender: 'women', cats: [], occs: ['gift', 'day'], notes: ['amber', 'oud'], desc: 'Top notes: Rose\nBase: Oud' })] });
  h.run(LABELS);
  const html = h.run("prodView({sid:'p1'},LB[lang],T())");
  assert.deepEqual(tabsOf(html), ['notes', 'occ', 'cats', 'desc']);
  assert.deepEqual([...html.matchAll(/<h4 class="pdsh"><span class="pdsi">.*?<\/span><span>([^<]+)<\/span>/g)].map((m) => m[1]), ['العائلة العطرية', 'المناسبات', 'الفئات', 'الوصف']);
  assert.doesNotMatch(html, /<button type="button" class="pdik"|data-pdk=|aria-expanded=|class="pdic"| hidden>/, 'no button, no toggle and no hidden pane for the parts: everything is in sight');
  assert.equal((html.match(/class="pdpane" id="pdp-\w+">/g) || []).length, 4, 'four parts, each open');
  assert.match(html, /id="pdp-notes"><div class="tgs"><span class="tg">عنبري<\/span><span class="tg">عود<\/span><\/div>/);
  assert.match(html, /id="pdp-occ"><div class="tgs"><span class="tg">هدية<\/span><span class="tg">نهاري<\/span><\/div>/);
  assert.match(html, /id="pdp-cats"><div class="tgs"><span class="tg">نسائي<\/span><\/div>/, 'the category is the one the cards and the filters use (the perfume\'s gender)');
  assert.ok(html.includes('<p class="pdt" dir="auto"><span class="pdln" dir="ltr">Top notes: Rose\n</span><span class="pdln" dir="ltr">Base: Oud</span></p>'), 'the store\'s own words, with its own lines (each line runs the way most of its words do)');
});

test('product page: a part with nothing to open has no icon, the category stays (a perfume always has one), the words of the page follow the language', () => {
  const none = harness({ perfumes: [sample({ gender: undefined, cats: [], occs: [], notes: [], sd: '', desc: '', comp: '' })] });
  none.run(LABELS);
  assert.deepEqual(tabsOf(none.run("prodView({sid:'p1'},LB[lang],T())")), ['cats']);
  assert.match(none.run("prodView({sid:'p1'},LB[lang],T())"), /<span class="tg">عطر يجمعنا<\/span>/, 'a store that did not say is shown under the unisex category as everywhere else');
  const en = harness({ lang: 'en', perfumes: [sample({ gender: 'men', occs: ['gift'], notes: ['amber'], desc: 'Fresh and woody' })] });
  en.run("CATALOG_TAXONOMY_LABELS = { cats: { men: 'Men' }, occ: { gift: 'Gift' }, notes: { amber: 'Amber' } }");
  const html = en.run("prodView({sid:'p1'},LB[lang],T())");
  assert.deepEqual([...html.matchAll(/<h4 class="pdsh"><span class="pdsi">.*?<\/span><span>([^<]+)<\/span>/g)].map((m) => m[1]), ['Fragrance family', 'Occasions', 'Categories', 'Description']);
});

test('product page: no store means no store line and no empty box', () => {
  const h = harness({ perfumes: [sample({ platformEligibleOffer: null, allEligibleOffers: [], offersByStore: {} })] });
  const html = h.run("prodView({sid:'p1'},LB[lang],T())");
  assert.doesNotMatch(html, /pdsold|pdbuy/);
});

test('favourites: toggling saves on the device, updates every heart and the header counter', () => {
  const h = harness({ perfumes: [sample(), sample({ id: 'p2', pid: 'q2' })] });
  const heart = { dataset: { fav: 'p1' }, cls: new Set(), attrs: {}, classList: { toggle(c, on) { on ? heart.cls.add(c) : heart.cls.delete(c); } }, setAttribute(k, v) { heart.attrs[k] = v; } };
  h.favButtons.push(heart);
  h.run("toggleFav('p1')");
  assert.deepEqual(JSON.parse(h.localStorage.getItem('elan_favs')), ['p1']);
  assert.equal(heart.attrs['aria-pressed'], 'true');
  assert.ok(heart.cls.has('on'));
  assert.equal(heart.attrs['aria-label'], 'إزالة من المفضلة');
  assert.equal(h.badge.attrs['data-n'], '1');
  h.run("toggleFav('p2')");
  assert.equal(h.badge.attrs['data-n'], '2');
  h.run("toggleFav('p1')");
  assert.deepEqual(JSON.parse(h.localStorage.getItem('elan_favs')), ['p2']);
  assert.equal(heart.attrs['aria-pressed'], 'false');
  assert.equal(heart.attrs['aria-label'], 'أضف إلى المفضلة');
});

test('favourites sheet lists the saved perfumes as compact cards and says so when empty', () => {
  const h = harness({ perfumes: [sample(), sample({ id: 'p2', pid: 'q2', name: 'Asad', pn: 'Asad' })] });
  h.run("sheet('fav')");
  assert.match(h.sheetBody.innerHTML, /لم تضف عطورًا للمفضلة بعد/);
  h.run("toggleFav('p2');sheet('fav')");
  assert.match(h.sheetBody.innerHTML, /class="grid fav-grid"/);
  assert.match(h.sheetBody.innerHTML, /<h4>Asad<\/h4>/);
  assert.doesNotMatch(h.sheetBody.innerHTML, /Club de Nuit/);
  assert.equal(h.sheetEl.dataset.kind, 'fav');
  assert.match(core, /if\(g\.closest\('#sheet'\)\)closeSheet\(\);go\(g\.dataset\.go,g\)/, 'opening a card from the sheet closes the sheet');
});

test('favourites stay out of the editor preview and out of the visitor tracking', () => {
  assert.match(core, /if\(!window\.ELAN_EDITOR_PREVIEW\)try\{FAVS=JSON\.parse/);
  assert.match(core, /function saveFavs\(\)\{if\(LOGGING_OUT\)return;if\(!window\.ELAN_EDITOR_PREVIEW\)try\{localStorage\.setItem\('elan_favs'/);
  assert.doesNotMatch(between('var FAVS=[]', 'function pc('), /GuestIdentity|trackGuest/);
  assert.doesNotMatch(between('/* Favourites follow the account', 'async function pushCartToCloud'), /GuestIdentity|trackGuest|service|apikey:\s*SB\.key,\s*Authorization:\s*'Bearer '\s*\+\s*SB\.key/);
});

const FAV1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', FAV2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', FAV3 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
const customer = { access_token: 'customer-token', user: { id: 'user-1' } };

test('favourites: a visitor\'s hearts stay on the device and send nothing anywhere', () => {
  const h = harness({ perfumes: [sample({ id: FAV1 })] });
  h.run("toggleFav('" + FAV1 + "')");
  assert.deepEqual(h.fetches, []);
  assert.deepEqual(JSON.parse(h.localStorage.getItem('elan_favs')), [FAV1]);
});

test('favourites: a signed-in customer\'s heart is saved in the account with their own token, and removed the same way', async () => {
  const h = harness({ auth: customer, perfumes: [sample({ id: FAV1 })] });
  h.run("toggleFav('" + FAV1 + "')");
  await new Promise((r) => setImmediate(r));
  assert.equal(h.fetches.length, 1);
  const add = h.fetches[0];
  assert.equal(add.url, 'https://project.example.invalid/rest/v1/favorites?on_conflict=user_id,product_size_id');
  assert.equal(add.init.method, 'POST');
  assert.equal(add.init.headers.Authorization, 'Bearer customer-token', 'the customer\'s own token, never a server key');
  assert.match(add.init.headers.Prefer, /ignore-duplicates/);
  assert.deepEqual(JSON.parse(add.init.body), [{ user_id: 'user-1', product_size_id: FAV1 }]);
  h.run("toggleFav('" + FAV1 + "')");
  await new Promise((r) => setImmediate(r));
  const del = h.fetches[1];
  assert.equal(del.init.method, 'DELETE');
  assert.equal(del.url, 'https://project.example.invalid/rest/v1/favorites?user_id=eq.user-1&product_size_id=eq.' + FAV1);
});

test('favourites: an id that is not a real size id is kept on the screen but never sent to the account', async () => {
  const h = harness({ auth: customer, perfumes: [sample()] });
  h.run("toggleFav('p1')");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.fetches, []);
  assert.deepEqual(JSON.parse(h.localStorage.getItem('elan_favs')), ['p1']);
});

test('favourites: after signing in, the account list comes back and the visitor\'s hearts join it', async () => {
  const h = harness({ auth: customer, perfumes: [sample({ id: FAV1 }), sample({ id: FAV2, pid: 'q2' }), sample({ id: FAV3, pid: 'q3' })] });
  h.localStorage.setItem('elan_favs', JSON.stringify([FAV3]));
  h.run("FAVS=['" + FAV3 + "']");
  h.context.fetch = async (url, init) => { h.fetches.push({ url: String(url), init: init || {} }); return { ok: true, json: async () => [{ product_size_id: FAV1 }, { product_size_id: FAV2 }] }; };
  await h.run('syncFavsFromCloud()');
  assert.deepEqual(h.run('FAVS').slice().sort(), [FAV1, FAV2, FAV3].sort());
  assert.equal(h.localStorage.getItem('elan_favs_owner'), 'user-1');
  assert.equal(h.badge.attrs['data-n'], '3');
  const read = h.fetches[0];
  assert.equal(read.url, 'https://project.example.invalid/rest/v1/favorites?user_id=eq.user-1&select=product_size_id');
  const push = h.fetches[1];
  assert.equal(push.init.method, 'POST');
  assert.deepEqual(JSON.parse(push.init.body), [{ user_id: 'user-1', product_size_id: FAV3 }], 'only the heart the account did not have yet is sent');
});

test('favourites: the account list is the truth once the device belongs to it, and another account\'s list is never merged in', async () => {
  const answer = (rows) => async (url, init) => { answer.calls.push({ url: String(url), init: init || {} }); return { ok: true, json: async () => rows }; };
  answer.calls = [];
  // the device already mirrors this account: a heart removed elsewhere is not brought back from the device
  let h = harness({ auth: customer, perfumes: [sample({ id: FAV1 }), sample({ id: FAV2, pid: 'q2' })] });
  h.localStorage.setItem('elan_favs_owner', 'user-1'); h.run("FAV_OWNER='user-1';FAVS=['" + FAV1 + "','" + FAV2 + "']");
  h.context.fetch = answer([{ product_size_id: FAV2 }]);
  await h.run('syncFavsFromCloud()');
  assert.deepEqual(h.run('FAVS'), [FAV2]);
  assert.equal(answer.calls.length, 1, 'nothing is written back');
  // the device still holds somebody else's list (their session ended without a sign-out): it is dropped, not copied into this account
  answer.calls = [];
  h = harness({ auth: customer, perfumes: [sample({ id: FAV1 }), sample({ id: FAV2, pid: 'q2' })] });
  h.run("FAV_OWNER='someone-else';FAVS=['" + FAV1 + "']");
  h.context.fetch = answer([{ product_size_id: FAV2 }]);
  await h.run('syncFavsFromCloud()');
  assert.deepEqual(h.run('FAVS'), [FAV2]);
  assert.equal(answer.calls.length, 1, 'the other account\'s hearts are not pushed');
  assert.equal(h.localStorage.getItem('elan_favs_owner'), 'user-1');
});

test('favourites: a late answer never overwrites a heart tapped meanwhile, and nothing is read while signing out', async () => {
  const h = harness({ auth: customer, perfumes: [sample({ id: FAV1 }), sample({ id: FAV2, pid: 'q2' })] });
  const releases = [];
  h.context.fetch = (url, init) => { h.fetches.push({ url: String(url), init: init || {} }); return new Promise((resolve) => { releases.push(() => resolve({ ok: true, json: async () => [] })); }); };
  const pending = h.run('syncFavsFromCloud()');
  h.run("toggleFav('" + FAV2 + "')");
  releases.forEach((release) => release());
  await pending;
  assert.deepEqual(h.run('FAVS'), [FAV2], 'the tap made while the list was loading survives');
  const h2 = harness({ auth: customer });
  h2.run('LOGGING_OUT=true');
  await h2.run('syncFavsFromCloud()');
  assert.deepEqual(h2.fetches, []);
  h2.run("toggleFav('" + FAV1 + "')");
  assert.equal(h2.localStorage.getItem('elan_favs'), null, 'while signing out nothing is written to the device either');
});

test('card CSS is calm and image-first: 45.5% of the screen wide, as tall as its content (picture 4:5 plus a short body)', () => {
  const card = css.match(/\.card\.pf\{[^}]*\}/)[0];
  assert.match(card, /flex:0 0 var\(--cw\);width:var\(--cw\);aspect-ratio:auto/, 'same width as before; the height follows the content instead of the old 541 x 1169 ratio');
  assert.match(css, /:root\{--cw:45\.5vw;--cg:2\.6vw;--cp:3\.2vw;/, 'two per row on a phone');
  assert.match(css, /@media\(min-width:680px\)\{:root\{--cw:200px/, 'a fixed 200px card from 680px up');
  assert.doesNotMatch(card, /gradient/);
  assert.match(card, /box-shadow:none/);
  assert.match(css, /\.card\.pf \.pim\{[^}]*aspect-ratio:541\/674;[^}]*background:#fff/, 'the picture is 4:5 like the reference');
  assert.match(top, /\.card\.pf \{ flex: 0 0 var\(--cw\) !important; \}/, 'the phone rule must not shrink the card again');
  assert.doesNotMatch(css, /\.card\.pf \.pim\{height:150px/);
  const cart = css.match(/\.cartb\{[^}]*\}/)[0];
  assert.doesNotMatch(cart, /gradient|box-shadow/);
  assert.match(css, /\.favb\.on\{color:#b04a3f\}/);
  assert.strictEqual(Number(css.match(/\.grid\.rel-grid\{grid-template-columns:repeat\((\d)/)[1]), 2, 'two cards per row on phones, like the reference');
  for (const grid of ['#res.grid', '.grid.section-perfume-grid', '.grid.fav-grid', '.grid.rel-grid']) assert.ok(css.includes(grid), grid);
});

test('product page CSS keeps Arabic letters joined (no letter-spacing on Arabic headings and buttons)', () => {
  const page = css.slice(css.indexOf('.pd{max-width'), css.indexOf('.pdrel{'));
  const plain = page.replace(/\[dir=ltr\][^}]*\}/g, '');
  assert.doesNotMatch(plain, /letter-spacing/);
  assert.match(css, /\.pdadd\{[^}]*background:var\(--btn-gold\)[^}]*color:#fff/, 'the add-to-cart button is the gold of .btn (owner, 29 Dec: the dark one fitted nothing)');
  assert.doesNotMatch(css, /\.pdadd\{[^}]*#2b2418/);
});

test('page and cards are pure white from below the hero to the footer, so white product photos blend in', () => {
  assert.match(css, /section:nth-of-type\(3n\+2\),section:nth-of-type\(3n\),section:nth-of-type\(even\)\{background:#fff\}/);
  assert.match(css, /\.about\{background:#fff!important\}/);
  assert.match(css, /\n\.card\{background:#fff;border-radius:20px\}/);
  assert.match(css.match(/\n\.card\{flex:0 0 150px[^}]*\}/)[0], /background:#fff;/);
  assert.match(css.match(/\.card\.pf\{[^}]*\}/)[0], /background:#fff/);
  assert.match(css.match(/\.pdi\{[^}]*\}/)[0], /background:#fff/);
  for (const selector of ['section', '.about']) {
    const rules = css.match(new RegExp('(?:^|\\n)' + selector.replace(/[.]/g, '\\.') + '[^{}]*\\{[^}]*\\}', 'g')) || [];
    for (const rule of rules.filter((r) => !r.includes(':before'))) assert.doesNotMatch(rule, /gradient|var\(--off\)/, rule);
  }
  assert.doesNotMatch(css, /#fdfbf7,#f6efe2|#fff,#fcfaf6 60%,#fff|#fff,#f8f2e6|#fff,#fffcf6|#fff,#fffdf9/);
});

test('card footer: price and cart button share one centred line at the bottom, both flush with the text edges', () => {
  const pbody = css.match(/\.card\.pf \.pbody\{[^}]*\}/)[0];
  assert.match(pbody, /flex:1;min-height:0;display:flex;flex-direction:column/);
  const foot = css.match(/\.card\.pf \.pfoot\{[^}]*\}/)[0];
  assert.match(foot, /display:flex;align-items:center;justify-content:space-between/);
  assert.match(foot, /margin-top:auto/, 'the footer sits at the bottom of every card in a row');
  assert.match(css.match(/\.card\.pf \.price\{[^}]*\}/)[0], /align-items:center;gap:3px;height:34px/);
  assert.match(css.match(/\.cartb\{[^}]*\}/)[0], /width:34px;height:34px/);
  assert.match(pbody, /gap:2px;padding:6px 9px 6px/, 'a short body: four full cards fit under the header');
  assert.doesNotMatch(css.match(/\.card\.pf h4\{[^}]*\}/)[0], /min-height/, 'the name and brand stay together');
});

function button(id) { const set = new Set(); return { dataset: { add: id }, attrs: {}, classList: { toggle: (c, on) => (on ? set.add(c) : set.delete(c)), has: (c) => set.has(c) }, setAttribute(k, v) { this.attrs[k] = v; } }; }

test('cart mark: a perfume that is in the cart stays marked on its card, whatever else is tapped', () => {
  const h = harness({ perfumes: [sample()] });
  assert.doesNotMatch(h.run('pc({p:PERFUMES[0],b:best(PERFUMES[0])})'), /class="cartb in"/, 'not in the cart yet');
  h.run("CART=[{sid:'p1',q:1}]");
  const html = h.run('pc({p:PERFUMES[0],b:best(PERFUMES[0])})');
  assert.match(html, /class="cartb in" data-add="p1" aria-label="في سلتك، اضغط لإزالته"/);
  h.run("toggleFav('p1')");
  assert.match(h.run('pc({p:PERFUMES[0],b:best(PERFUMES[0])})'), /class="cartb in"/, 'the favourite heart does not clear the cart mark');
  assert.match(h.run('pc({p:PERFUMES[0],b:best(PERFUMES[0])})'), /class="favb on"/);
  assert.match(html, /<svg class="i-add"[^>]*>.*<svg class="i-in"/s, 'a plus cart for adding and a ticked cart once added');
  assert.match(html, /M10\.6 9\.2l1\.6 1\.6 2\.9-3\.1/);
});

test('cart mark follows the cart live: adding, removing and emptying update every card button', () => {
  const h = harness({ perfumes: [sample()] });
  const a = button('p1'), b = button('p9'); h.cartButtons.push(a, b);
  h.run("CART=[{sid:'p1',q:2}];cartBadge()");
  assert.equal(a.classList.has('in'), true); assert.equal(b.classList.has('in'), false);
  assert.equal(a.attrs['aria-label'], 'في سلتك، اضغط لإزالته');
  h.run("CART=[];cartBadge()");
  assert.equal(a.classList.has('in'), false);
  assert.equal(a.attrs['aria-label'], 'أضف إلى العربة');
  assert.match(core, /function cartBadge\(\)\{[^\n]*;cartMarks\(\)\}/, 'every cart change already goes through cartBadge');
});

test('cart mark style: dark ticked circle while in the cart; hover colours only where a real hover exists', () => {
  assert.match(css, /\.cartb \.i-in\{display:none\}\.cartb\.in \.i-add\{display:none\}\.cartb\.in \.i-in\{display:block\}/);
  assert.match(css, /\.cartb\.in,\.cartb:active\{background:#2b2418;color:#f6efe0\}/);
  assert.match(css, /@media\(hover:hover\)\{\.cartb:hover\{background:#2b2418;color:#f6efe0\}\}/);
  assert.doesNotMatch(css, /(?<!\()\.cartb:hover,/, 'no sticky touch hover that fakes an added state');
});

test('card picture: one fixed frame for every image, no inner frame, a quiet bottle outline when there is no photo', () => {
  const none = harness({ perfumes: [sample({ img: '' })] }).run('pc({p:PERFUMES[0],b:best(PERFUMES[0])})');
  assert.match(none, /<div class="pim"><svg class="phb"/);
  assert.doesNotMatch(none, /class="ph"|dashed/);
  const pageNone = harness({ perfumes: [sample({ img: '' })] }).run("prodView({sid:'p1'},LB[lang],T())");
  assert.match(pageNone, /<div class="pdi"><svg class="phb"/);
  const pim = css.match(/\.card\.pf \.pim\{[^}]*\}/)[0];
  assert.match(pim, /aspect-ratio:541\/674;flex:none;background:#fff/);
  assert.doesNotMatch(pim, /border|padding/, 'the frame itself has no border or padding of its own');
  const img = css.match(/\.card\.pf \.pim img\{[^}]*\}/)[0];
  assert.match(img, /width:100%;height:100%;object-fit:contain/, 'any catalogue image sits whole inside the same frame (owner, 9 Dec 2026: no cut; it was cover before)');
  assert.match(img, /border:0/);
  assert.match(css, /\.card\.pf \.pim \.phb,\.pdi \.phb\{width:52%;height:auto;color:#e3d6b8\}/);
});

test('perfume cards under MASTERPIECES (inside .cb) keep the compact card fonts', () => {
  assert.match(css, /\.cb \.card:not\(\.pf\) h4\{font-size:26px!important\}/);
  assert.match(css, /\.cb \.card:not\(\.pf\) small\{font-size:13px\}\.cb \.card:not\(\.pf\) \.st\{font-size:12\.5px\}/);
  assert.doesNotMatch(css, /\.cb \.card h4\{/, 'the big heading rule no longer reaches perfume cards');
  assert.doesNotMatch(css, /\.cb \.card small\{|\.cb \.card \.st\{/);
  assert.match(css.match(/\.card\.pf h4\{[^}]*\}/)[0], /font-size:13\.5px/);
});

test('no cream or black surfaces are left on the page or the inner pages (only buttons, icons and lines carry colour)', () => {
  const surfaces = css.split('\n').filter((line) => !line.startsWith('footer')).join('\n');
  assert.doesNotMatch(surfaces, /#fbf8f2|#fdfbf7|#fffdf7|#ede8de|#f8efd9|#f7f0e3|#fdf9ef|#f6efe2|#fcfaf6|#fffcf6|#fffdf9/i);
  assert.match(css, /--bg:#fff;--off:#fff;/);
  assert.match(css, /#menu\{background:#fff\}/);
  assert.match(css, /\.flt\{background:#fff\}/);
  assert.match(css, /\.chip\{[^}]*background:#fff/);
  assert.match(css, /\.filter-body\{[^}]*background:#fff\}/);
  assert.match(css, /\.pdbuy\{[^}]*background:#fff\}/);
  assert.match(css, /\.disc\{[^}]*background:#fff;/);
  assert.doesNotMatch(top, /#ede8de/);
  const design = JSON.parse(read('design/home.json'));
  for (const [id, edit] of Object.entries(design.edits.all)) assert.ok(!edit.style || !/^#0{3,6}$/i.test(edit.style.background || ''), id + ' must not carry a black background');
});

test('second white pass: no cream fill remains on buttons, pills, cards or sheets, and the closed menu casts no shadow onto the page', () => {
  const both = css + '\n' + top;
  // every background declaration in the storefront stylesheets, minus the dark footer, the hero fallback and red error tint
  const fills = [...both.matchAll(/background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,8})\b/g)].map((m) => m[1].toLowerCase());
  const cream = fills.filter((c) => /^#(f[5-9a-f][0-9a-f]{4}|f[5-9a-f][0-9a-f]|e[0-9a-f]{5})$/.test(c) && !/^#(fff|ffffff|f{1,2})$/.test(c)).filter((c) => c !== '#fdecea' && c !== '#f9e9cf' && c !== '#e9d3b0');
  assert.deepStrictEqual([...new Set(cream)], [], 'no cream fills left: ' + cream.join(' '));
  assert.match(css, /\.cartb\{[^}]*border:1px solid #e6dcc6;[^}]*background:#fff/);
  assert.match(css, /\.cq\{[^}]*background:#fff/);
  assert.match(css, /html\{background:#fff\}/);
  assert.match(css, /#menu:not\(\.open\)\{box-shadow:none!important\}/, 'the closed menu panel must not leak a grey edge onto the page');
  assert.match(top, /\.sheet-close \{[^}]*background: #fff !important/);
  assert.doesNotMatch(top, /#f5efe3|#ebe3d0|#fffdf8/);
});

test('one frame for every card: brand, category, masterpieces, occasion, notes and store cards wear the perfume card frame', () => {
  const frame = top.match(/\.card:not\(#_f\):not\(#_g\)\{[^}]*\}/)[0];
  assert.match(frame, /border:1px solid #efe9db !important;border-radius:14px !important;box-shadow:none !important/);
  assert.match(css.match(/\.card\.pf\{[^}]*\}/)[0], /border:1px solid #efe9db;border-radius:14px/, 'the model: the perfume card');
  assert.match(top, /\.card:not\(#_f\):not\(#_g\):hover[^{]*\{border-color:#c8962a !important;box-shadow:0 8px 18px/);
  assert.match(css, /\.ph:empty\{display:none\}/, 'no dashed inner frame in store cards');
  // no card keeps the old gold ring as its frame
  const ring = top.split('\n').filter((l) => /box-shadow: 0 0 0 2px #c8962a/.test(l) && !/:not\(#_f\)/.test(l));
  assert.ok(ring.length <= 1, 'the old ring is overridden by the unified frame');
});

test('the card footer is set apart by one hairline and the picture box is the reference 4:5', () => {
  assert.match(css.match(/\.card\.pf \.pfoot\{[^}]*\}/)[0], /border-top:1px solid #f3eee2/);
});

const announcement = (id, name, extra = {}) => sample({ id, pid: id, name, pn: name, announcement: true, announcedBy: 'Afnan Egypt', announcedById: 's1', stockUnknown: false, allEligibleOffers: [], platformEligibleOffer: null, offersByStore: {}, ...extra });

test('«قريبًا» lists the merchants\' announcements: no price, no stock, no cart button, and no eligible offer needed', () => {
  const h = harness({ announcements: [announcement('a1', 'Soon One'), announcement('a2', 'Soon Two')], perfumes: [sample({ id: 'x', pid: 'x', name: 'On Sale', pn: 'On Sale' })] });
  const html = h.run('strip("soon")');
  assert.match(html, /Soon One/);
  assert.match(html, /Soon Two/);
  assert.doesNotMatch(html, /On Sale/, 'a perfume that is on sale is not an announcement');
  assert.match(html, /class="card pf"/, 'the same perfume card as every other section');
  assert.match(html, /class="st"/, 'the card says «قريباً» where the price would be');
  assert.doesNotMatch(html, /cartb|class="price"|data-add=/, 'nothing to buy, nothing to price');
  assert.doesNotMatch(html, /class="empty"/);
  const bare = harness({ perfumes: [sample({ flags: ['soon'] })] });
  assert.equal(bare.run('strip("soon")'), '', 'with no announcement the strip is empty, whatever the sale offers carry: no «awaiting» sentence (owner, 1 Dec 2026)');
  assert.equal(bare.run('sectionEmpty("soon")'), true, 'and the section is not on the page');
  assert.equal(h.run('sectionEmpty("soon")'), false, 'with announcements it is');
  assert.equal(harness({ announcements: [announcement('a1', 'Soon One')], dataReady: false }).run('sectionEmpty("soon")'), true, 'and never before the data has arrived');
});

test('«وصل حديثًا»: the section and its menu entry exist only while a perfume is flagged new (the database judges it), and the strip never writes «awaiting»', () => {
  const none = harness({ perfumes: [sample()] });
  assert.equal(none.run('strip("new")'), '', 'nothing flagged: an empty strip, not a waiting sentence');
  assert.equal(none.run('sectionEmpty("new")'), true);
  none.run('buildMenu()');
  assert.doesNotMatch(none.menu.innerHTML, /data-go="sec\|new"/, 'and the menu does not offer an empty page');
  const some = harness({ perfumes: [sample({ platformEligibleOffer: { ...sample().platformEligibleOffer, flags: ['new'] } })] });
  assert.match(some.run('strip("new")'), /Club de Nuit Iconic/);
  assert.equal(some.run('sectionEmpty("new")'), false);
  some.run('buildMenu()');
  assert.match(some.menu.innerHTML, /data-go="sec\|new"/, 'a new perfume brings the entry back');
  assert.equal(harness({ perfumes: [sample({ platformEligibleOffer: { ...sample().platformEligibleOffer, flags: ['new'] } })], dataReady: false }).run('sectionEmpty("new")'), true, 'nothing is judged before the data has arrived');
  assert.doesNotMatch(core, /class="empty">'\+T\(\)\.wait/, 'no strip writes the waiting sentence any more');
});

test('a sale section never shows an announcement, and an announcement is found by id for its page', () => {
  const h = harness({ announcements: [announcement('a1', 'Soon One')], perfumes: [sample({ flags: ['new'] })] });
  assert.doesNotMatch(h.run('strip("new")'), /Soon One/);
  assert.equal(h.run('byId("a1").announcement'), true);
  assert.equal(h.run('byId("p1").announcement'), undefined);
});

test('the storefront reads the announcements feed and keeps it apart from the sale offers', () => {
  assert.match(core, /ga\('catalog_coming_soon_announcements\?select=product_size_id,product_id,store_id,store_name,stock_unknown&order=product_size_id\.asc'\)\.catch\(function\(e\)\{console\.error\('coming_soon_announcements_unavailable',e&&e\.message\);return\[\]\}\)/, 'a failing feed only empties «قريبًا», never the catalog');
  assert.match(core, /d\[16\]\.filter\(function\(a\)\{[^}]*hasOwnProperty\.call\(platformOfferBySize,k\)/, 'a size that is on sale is never also announced');
  assert.match(core, /announcement:true,announcedBy:/);
  assert.match(core, /allEligibleOffers:\[\],platformEligibleOffer:null,offersByStore:\{\}/, 'an announcement carries no offer at all');
  assert.match(core, /\|\|r\.is_coming_soon===true\)return;/, 'a row flagged coming soon is not a sale offer even if it slipped into the eligible feed');
  assert.match(core, /flags:\(r\.is_new_arrival\?\['new'\]:\[\]\)\.concat\(promoOwner\[/);
  assert.match(core, /allEligibleOffers:allOffers\[k\]\|\|\[\],platformEligibleOffer:platformEligibleOffer,offersByStore:offersByStore/);
  assert.doesNotMatch(core, /offers:allOffers/);
  assert.match(core, /var record=platformOfferBySize\[k\],o=record\.row,platformEligibleOffer=record\.offer/);
  assert.match(core, /offers\?select=product_size_id,store_id&order=product_size_id\.asc,store_id\.asc/);
});

test('promotion owner scope exposes only store_id and remains reversible', () => {
  const file = '20261107022440_catalog_promotion_owner_scope.sql';
  const migration = read('supabase/migrations/' + file).replace(/--.*$/gm, '').trim();
  const rollback = read('supabase/rollback/' + file);
  assert.equal(migration, 'GRANT SELECT (store_id) ON TABLE public.offers TO anon, authenticated;');
  assert.match(rollback, /REVOKE SELECT \(store_id\) ON TABLE public\.offers FROM anon, authenticated;/);
  const security = read('tests/customer_store_security.test.sql');
  assert.match(security, /has_column_privilege\('anon', 'public\.offers', 'store_id', 'SELECT'\)/);
  assert.match(security, /has_column_privilege\('anon', 'public\.offers', 'discount_value', 'SELECT'\)/);
});

test('the database lets visitors read only that one extra column, with its rollback and the real-database check', () => {
  const dir = path.join(root, 'supabase');
  const name = fs.readdirSync(path.join(dir, 'migrations')).find((f) => /_public_read_store_product_coming_soon_flag\.sql$/.test(f));
  assert.ok(name, 'migration file');
  const sql = fs.readFileSync(path.join(dir, 'migrations', name), 'utf8').replace(/--.*$/gm, '').trim();
  assert.strictEqual(sql, 'GRANT SELECT (is_coming_soon) ON TABLE public.store_products TO anon, authenticated;');
  const back = fs.readFileSync(path.join(dir, 'rollback', name), 'utf8');
  assert.match(back, /revoke select \(is_coming_soon\) on table public\.store_products from anon, authenticated;/);
  assert.match(read('tests/customer_store_security.test.sql'), /has_column_privilege\('anon', 'public\.store_products', 'is_coming_soon', 'SELECT'\)/);
  /* generate.sql lists the granted columns in table order, so the flag sits right after is_new_arrival */
  assert.match(read('supabase/schema-snapshot/tables-4.txt'), /COLUMN GRANTS anon=select,authenticated=select: [^\n]*is_new_arrival,is_coming_soon,price_includes_tax/);
});
