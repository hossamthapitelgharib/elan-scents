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
  assert.match(body, /if \(f\.sort === 'price_asc'\) l\.sort\(function \(a, b\) \{ return a\.b\.price - b\.b\.price; \}\);\s*\/\*[^*]*\*\/\s*else if \(f\.flag === 'new'\) l\.sort\(function \(a, b\) \{ return \(b\.p\.ts \|\| 0\) - \(a\.p\.ts \|\| 0\) \|\| b\.b\.price - a\.b\.price; \}\);\s*else l\.sort\(function \(a, b\) \{ return b\.b\.price - a\.b\.price; \}\);/);
  assert.doesNotMatch(body, /\.rel\b/, 'the old «most sold first» default is gone from the section');
});

test('hand-picked sections go by price too (owner, 2026-12-18); «قريبًا» is the newest first; the favourites and the three metric buttons stay as they were', () => {
  const manual = layer.slice(layer.indexOf('function manualList('), layer.indexOf('function paintSmart('));
  assert.match(manual, /\.sort\(function \(a, b\) \{ return b\.b\.price - a\.b\.price; \}\)/, 'a section the owner picked by hand is the dearest first, not in the order he added the perfumes');
  assert.match(core, /if\(F\.sec==='soon'\)return ANNOUNCEMENTS\.map\(function\(p\)\{return\{p:p,b:null\}\}\)\.sort\(ranked\(function\(a,b\)\{return\(b\.p\.ts\|\|0\)-\(a\.p\.ts\|\|0\)\|\|\(b\.p\.rel\|\|0\)-\(a\.p\.rel\|\|0\)\}\)\)/, '«قريبًا» is the newest arrival first, not by price or by sales (owner, 2026-12-19)');
  assert.match(core, /function favHTML\(\)\{var rows=FAVS\.map\(byId\)\.filter\(Boolean\)/, 'the favourites stay in the order the customer added them');
  assert.match(core, /function ranked\(by\)\{var k=MASTER_CHIPS\.indexOf\(F\.ind\)>-1&&F\.ind!='sales'\?F\.ind:''/, 'the rated, viewed and searched buttons keep their own rank order');
});

/* Owner, 2026-12-19: «وصل حديثًا» and «قريبًا» go by the newest arrival, not by price or by sales (a perfume that is only coming has sold nothing).
   The arrival is the moment the size card was created in the platform (product_sizes.created_at), which the storefront reads as ts. */
test('«وصل حديثًا»: the newest arrival first, the dearest first among those that arrived together', () => {
  const day = (d) => Date.parse('2026-12-' + d + 'T10:00:00Z');
  const set = [
    Object.assign(item('old-dear', 900, { p: { ts: day('01') } }), { flags: ['new'] }),
    Object.assign(item('newest-cheap', 100, { p: { ts: day('15') } }), { flags: ['new'] }),
    Object.assign(item('newest-dear', 400, { p: { ts: day('15') } }), { flags: ['new'] }),
    Object.assign(item('middle', 300, { p: { ts: day('07') } }), { flags: ['new'] }),
    Object.assign(item('not-new', 5000, { p: { ts: day('20') } }), { flags: ['master'] })
  ];
  assert.deepEqual(names(world(set, {}), "flagged('new')"), ['newest-dear', 'newest-cheap', 'middle', 'old-dear']);
  assert.deepEqual(names(world(set, {}), "flagged('master')"), ['not-new'], 'the other flags keep their price order');
});

test('the «وصل حديثًا» page opens on «الأحدث», and the «الأحدث» choice of any list goes by the arrival', () => {
  assert.match(core, /if\(x\.k=='sec'&&x\.id=='new'\)F\.sort=1;/, 'the page of the new arrivals opens on «الأحدث»');
  const day = (d) => Date.parse('2026-12-' + d + 'T10:00:00Z');
  const set = [item('a', 900, { p: { ts: day('01') } }), item('b', 100, { p: { ts: day('09') } }), item('c', 500, { p: { ts: day('05') } })];
  assert.deepEqual(names(world(set, { sort: 1 }), 'list()'), ['b', 'c', 'a']);
  assert.deepEqual(names(world(set, {}), 'list()'), ['a', 'c', 'b'], 'the default is still the dearest first');
});

test('«قريبًا»: the newest announcement first, in the page, the strip and the editor section', () => {
  const day = (d) => Date.parse('2026-12-' + d + 'T10:00:00Z');
  const ctx = world([], { sec: 'soon' });
  ctx.ANNOUNCEMENTS = [{ name: 'old', ts: day('01'), rel: 90 }, { name: 'new', ts: day('12'), rel: 0 }, { name: 'mid', ts: day('06'), rel: 5 }];
  assert.deepEqual(names(ctx, 'list()'), ['new', 'mid', 'old']);
  assert.match(core, /function strip\(id\)\{var r=id==='soon'\?ANNOUNCEMENTS\.map\(function\(p\)\{return\{p:p,b:null\}\}\)\.sort\(function\(a,b\)\{return\(b\.p\.ts\|\|0\)-\(a\.p\.ts\|\|0\)/);
  assert.match(layer, /\.sort\(function \(a, b\) \{ return \(b\.ts \|\| 0\) - \(a\.ts \|\| 0\) \|\| \(b\.rel \|\| 0\) - \(a\.rel \|\| 0\); \}\)\.map\(function \(p\) \{ return \{ p: p, b: null \}; \}\)/);
});

test('the arrival time is read from the size card the stores sent, for sale and for announcements', () => {
  assert.match(core, /product_sizes\?select=id,size_label,size_ml,product_id,created_at&order=id\.asc/);
  assert.equal(core.split("ts:z&&Date.parse(z.created_at)||0").length - 1, 2, 'both the perfumes and the announcements carry it');
  assert.doesNotMatch(core, /rel:p\.sales_count\|\|0,ts:0,/, 'ts is no longer a constant zero');
});

test('a perfume the stores gave no gender for is counted in «للجنسين» everywhere (owner, 2026-12-19)', () => {
  assert.equal(core.split("gender:p.gender||'unisex'").length - 1, 2, 'the perfumes and the announcements');
  const set = [item('men', 100, { p: { gender: 'men' } }), item('unisex', 200, { p: { gender: 'unisex' } }), item('none-given', 300, { p: { gender: 'unisex' /* what the loader makes of a missing gender */ } })];
  assert.deepEqual(names(world(set, { cat: 'unisex' }), 'list()'), ['none-given', 'unisex']);
  assert.deepEqual(names(world(set, { cat: 'men' }), 'list()'), ['men']);
});
