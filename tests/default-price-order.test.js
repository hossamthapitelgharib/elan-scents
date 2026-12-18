const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/* Owner, 2026-12-17: the perfumes anywhere on the platform go from the dearest to the cheapest on their own, and the customer
   can pick the cheapest first from the filter. These run the real list(), flagged() and bundleList() from app-core.js and read
   the real section code in design-layer.js. What the owner has not decided yet (the stored ranks of most rated / most viewed /
   most searched, the sections he ordered by hand, the favourites) is pinned as untouched so a change there needs his word. */
const core = fs.readFileSync(path.join(__dirname, '..', 'app-core.js'), 'utf8');
const layer = fs.readFileSync(path.join(__dirname, '..', 'design-layer.js'), 'utf8');

const item = (name, price, o) => Object.assign({ p: Object.assign({ name, brand: 'B', rel: 0, ts: 0, ind: [], rk: {} }, (o && o.p) || {}), price }, {});
function world(items, filters) {
  const perfumes = items.map((x) => Object.assign({}, x.p, { platformEligibleOffer: { price: x.price, avail: true, flags: (x.flags || ['master']) } }));
  const chipsList = core.match(/var MASTER_CHIPS=\[[^\]]*\];/)[0];
  const start = core.indexOf('function qKey(');
  const end = core.indexOf('\n', core.indexOf('function ranked('));
  const lstart = core.indexOf('function list()');
  const lend = core.indexOf('\n', lstart);
  const fstart = core.indexOf('function flagged(');
  const fend = core.indexOf('\n', fstart);
  const context = vm.createContext({
    F: Object.assign({ q: '', cat: '', br: '', st: '', oc: '', nt: '', sort: 0, sec: '' }, filters),
    PERFUMES: perfumes,
    platformEligibleOffer: (p) => p.platformEligibleOffer
  });
  vm.runInContext(chipsList + '\n' + core.slice(start, end) + '\n' + core.slice(lstart, lend) + '\n' + core.slice(fstart, fend), context);
  return context;
}
const names = (ctx, expr) => vm.runInContext(expr, ctx).map((x) => x.p.name);

const SET = [item('mid', 300), item('cheap', 100), item('dear', 900), item('mid2', 300, { p: { rel: 9 } })];

test('the sort list starts with the dearest first, in both languages, and the cheapest first is one choice away', () => {
  assert.match(core, /so:\['السعر: من الأعلى','الأحدث','السعر: من الأقل','الأكثر صلة'\]/);
  assert.match(core, /so:\['Price: high to low','Newest','Price: low to high','Most relevant'\]/);
  assert.match(core, /aria-label="'\+\(lang=='ar'\?'الترتيب':'Sort'\)/, 'the select is named for what it does, not for the old default');
  assert.match(core, /F=\{q:'',cat:'',br:'',st:'',oc:'',nt:'',sort:0,/, 'a page opens on the first choice, the dearest first');
});

test('list(): the dearest first by default; the cheapest first, the newest and the most relevant stay available as choices', () => {
  assert.deepEqual(names(world(SET, {}), 'list()'), ['dear', 'mid2', 'mid', 'cheap'], 'default: dearest first, equal prices by what the platform sold');
  assert.deepEqual(names(world(SET, { sort: 2 }), 'list()'), ['cheap', 'mid2', 'mid', 'dear'], 'the customer picks the cheapest first');
  assert.deepEqual(names(world(SET, { sort: 3 }), 'list()'), ['mid2', 'dear', 'mid', 'cheap'], 'the old default stays one choice: what the platform sold most first, then the dearest');
});

test('list() keeps the filters: a brand, a store or a word narrows the list, and the order inside it is still by price', () => {
  const set = [item('a1', 200, { p: { brand: 'X' } }), item('a2', 800, { p: { brand: 'X' } }), item('b1', 999, { p: { brand: 'Y' } })];
  assert.deepEqual(names(world(set, { br: 'X' }), 'list()'), ['a2', 'a1']);
  assert.deepEqual(names(world(set, { q: 'a' }), 'list()'), ['a2', 'a1']);
});

test('the strips and the sections built from a flag (Masterpieces, new arrivals, offers) go from the dearest to the cheapest', () => {
  assert.deepEqual(names(world(SET, {}), "flagged('master')"), ['dear', 'mid2', 'mid', 'cheap']);
  assert.deepEqual(names(world(SET.map((x, i) => Object.assign({}, x, { flags: i % 2 ? ['x'] : ['new'] }) /* mid and dear flagged new; cheap and mid2 not */), {}), "flagged('new')"), ['dear', 'mid'], 'only the flagged ones (mid and dear), still dearest first');
});

test('best sellers go from the dearest to the cheapest whatever stored rank the database gave (owner, 2026-12-17)', () => {
  const set = [
    item('first-rank-cheap', 100, { p: { ind: ['sales'], rk: { sales: 1 } } }),
    item('second-rank-dear', 900, { p: { ind: ['sales'], rk: { sales: 2 } } }),
    item('not-a-best-seller', 5000, { p: { ind: [], rk: {} } })
  ];
  assert.deepEqual(names(world(set, { ind: 'sales', sec: 'master' }), 'list()'), ['second-rank-dear', 'first-rank-cheap'], 'in the chip only, by price');
  assert.deepEqual(names(world(set, { ind: 'sales', sec: 'master', sort: 2 }), 'list()'), ['first-rank-cheap', 'second-rank-dear'], 'the customer\'s cheapest-first choice reaches this chip too');
});

test('the other three chips still go by their own stored rank until the owner decides (most rated, most viewed, most searched)', () => {
  const set = [
    item('v-last-dear', 900, { p: { ind: ['views'], rk: { views: 2 } } }),
    item('v-first-cheap', 100, { p: { ind: ['views'], rk: { views: 1 } } })
  ];
  assert.deepEqual(names(world(set, { ind: 'views', sec: 'master' }), 'list()'), ['v-first-cheap', 'v-last-dear']);
});

test('bundles: the dearest first by default, the cheapest first only when picked', () => {
  assert.match(core, /\.sort\(function\(a,b\)\{return F\.sort==2\?a\.price-b\.price:b\.price-a\.price\}\)\}/);
});

test('the automatic section: the dearest first unless the section asks for the cheapest first; a section with no choice (all of them today) is dearest first', () => {
  const body = layer.slice(layer.indexOf('function autoList('), layer.indexOf('function manualList('));
  assert.match(body, /if \(f\.sort === 'price_asc'\) l\.sort\(function \(a, b\) \{ return a\.b\.price - b\.b\.price; \}\);\s*else l\.sort\(function \(a, b\) \{ return b\.b\.price - a\.b\.price; \}\);/);
  assert.doesNotMatch(body, /\.rel\b/, 'the old «most sold first» default is gone from the section');
});

test('hand-picked sections go by price too (owner, 2026-12-18); the announcements, the favourites and the three metric buttons stay as they were', () => {
  const manual = layer.slice(layer.indexOf('function manualList('), layer.indexOf('function paintSmart('));
  assert.match(manual, /\.sort\(function \(a, b\) \{ return b\.b\.price - a\.b\.price; \}\)/, 'a section the owner picked by hand is the dearest first, not in the order he added the perfumes');
  assert.match(core, /if\(F\.sec==='soon'\)return ANNOUNCEMENTS\.map\(function\(p\)\{return\{p:p,b:null\}\}\)\.sort\(ranked\(function\(a,b\)\{return\(b\.p\.rel\|\|0\)-\(a\.p\.rel\|\|0\)\}\)\)/, 'an announcement has no price, so «قريبًا» cannot go by price');
  assert.match(core, /function favHTML\(\)\{var rows=FAVS\.map\(byId\)\.filter\(Boolean\)/, 'the favourites stay in the order the customer added them');
  assert.match(core, /function ranked\(by\)\{var k=MASTER_CHIPS\.indexOf\(F\.ind\)>-1&&F\.ind!='sales'\?F\.ind:''/, 'the rated, viewed and searched buttons keep their own rank order');
});
