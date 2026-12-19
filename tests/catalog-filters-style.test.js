const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const core = read('app-core.js');
const css = read('style-3.css');
const rule = (selector) => {
  const found = css.match(new RegExp('(?:^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{[^}]*\\}'));
  assert.ok(found, selector + ' must be styled');
  return found[0];
};

// Runs the real chips() from app-core.js with a tiny catalog.
function renderChips(ind, lang = 'ar', selected) {
  const start = core.indexOf('var CHIPICON=');
  const end = core.indexOf('\n', core.indexOf('function chips()'));
  const indSource = core.match(/var IND=\{ar:\{[^\n]*\}\};/)[0]; // the real labels, both languages
  const context = vm.createContext({ lang, F: selected ? { ind: selected } : {}, PERFUMES: [{ ind }], T: () => ({ indNone: 'none' }) });
  vm.runInContext(indSource + '\n' + core.slice(start, end), context);
  return vm.runInContext('chips()', context);
}

test('filter chips are small outlined pills with a line icon, not big gold buttons', () => {
  const html = renderChips(['rated', 'sales', 'views', 'searches']);
  assert.equal((html.match(/<button/g) || []).length, 4);
  assert.equal((html.match(/<svg/g) || []).length, 4, 'every chip has its own icon');
  assert.match(html, /class="chip"/);
  assert.doesNotMatch(html, /class="btn"|style=/, 'no inline sizing and no gold gradient button class');
  assert.match(html, /data-ind="sales"[^>]*aria-pressed="false"/);
  const chip = rule('.chip');
  assert.doesNotMatch(chip, /gradient|box-shadow/);
  assert.match(chip, /border:1px solid/);
  assert.ok(Number(chip.match(/height:(\d+)px/)[1]) <= 36, 'compact');
  assert.ok(Number(chip.match(/font-size:([\d.]+)px/)[1]) <= 13.5, 'compact text');
});

test('the selected chip is marked for the eye and for assistive technology', () => {
  assert.match(renderChips(['rated', 'sales'], 'ar', 'sales'), /class="chip on" data-ind="sales" aria-pressed="true"/);
  assert.match(rule('.chip.on'), /background:var\(--btn-gold\)/, 'the selected chip is the gold of the contact form\'s send button');
  assert.match(core, /classList\.toggle\('on',on\);b\.setAttribute\('aria-pressed'/);
});

test('the four ranking buttons are always there, in the agreed order, whatever the data says', () => {
  const keys = (html) => [...html.matchAll(/data-ind="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys(renderChips([])), ['rated', 'sales', 'views', 'searches'], 'no data at all: the same four buttons');
  assert.deepEqual(keys(renderChips(['sales'])), ['rated', 'sales', 'views', 'searches'], 'some data: still the same four');
  assert.doesNotMatch(renderChips(['featured', 'rating', 'demand', 'topBrand']), /data-ind="(featured|rating|demand|topBrand)"/, 'no other button');
  assert.doesNotMatch(renderChips([]), /class="empty"/, 'no «indicators appear when available» message instead of the buttons');
  assert.match(renderChips([], 'en'), /Most rated[\s\S]*Best sellers[\s\S]*Most viewed[\s\S]*Most searched/);
  assert.match(renderChips([]), /الأكثر تقييمًا[\s\S]*الأكثر مبيعًا[\s\S]*الأكثر مشاهدة[\s\S]*الأكثر بحثًا/, 'the fourth button is «الأكثر تقييمًا» (it was «أشهر عطور كل براند»)');
  assert.doesNotMatch(core, /topBrand|أشهر عطور كل براند|Top of each brand/, 'the old fourth button is gone everywhere');
});

test('a ranking with no perfumes says so; it never hides its button', () => {
  assert.match(core, /\(F\.ind\?l\.noneInd:l\.none\)/, 'results() uses the ranking message when a button is selected');
  assert.match(core, /noneInd:'لا توجد عطور في هذا التصنيف حاليًا'/);
  assert.match(core, /noneInd:'No perfumes in this ranking yet'/);
});

test('the filter panel has its own quiet styling: compact header, line icons, styled fields', () => {
  assert.match(core, /class="filter-ico"/);
  assert.match(core, /class="filter-chev"/);
  assert.match(core, /data-filter-reset/);
  for (const selector of ['.filter-panel', '.filter-head', '.filter-body', '.filter-grid', '.filter-chev']) rule(selector);
  assert.match(css, /\.filter-panel input,\.filter-panel select\{[^}]*height:32px;[^}]*border-radius:999px/, 'every control is the 32px pill of a «باقات»/«عروض» chip');
  /* owner, 2026-12-11: the buttons of the grid are half of what they were, four to a row on every screen; the search box above keeps its 32px */
  assert.match(css, /\.filter-grid\{display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\);gap:6px\}/, 'four to a row on every screen');
  assert.match(css, /\.filter-panel \.filter-grid select,\.filter-panel \.filter-grid \.chip\{height:20px;/, 'the buttons of the grid are 20px, the search box stays 32px');
  assert.match(css, /@media\(min-width:680px\)\{\.filter-grid\{width:50%;margin-inline:auto\}/, 'from 680px the grid is half the panel, so a cell is still half what it was');
  assert.match(css, /\.filter-panel select\{[^}]*appearance|\.filter-panel select\{[^}]*background-image/);
  assert.doesNotMatch(rule('.filter-panel'), /box-shadow|gradient/);
  assert.match(css, /\[dir=rtl\] \.filter-panel select\{background-position:left/);
  assert.match(css, /\[dir=ltr\] \.filter-panel select\{background-position:right/);
  assert.match(css, /\.filter-panel\[open\] \.filter-chev/);
});

test('the old unused filter styles are gone and the product grid keeps stretching its cards', () => {
  assert.doesNotMatch(css, /\.flt-head|\.filter-field|\.filter-count|\.filter-reset/);
  assert.match(css, /#res\.grid\{align-items:stretch\}/);
  assert.match(css, /@media\(min-width:680px\)\{#res\.grid,[^{]*\{grid-template-columns:repeat\(auto-fill,var\(--cw\)\)/, 'wide screens keep one fixed card width');
});

test('the selected chip and the contact form\'s «إرسال» button are the very same gold', () => {
  const root = css.match(/:root\{[^}]*\}/)[0];
  const gold = root.match(/--btn-gold:([^;]+(?:\)[^;]*)?);--btn-shadow/);
  assert.ok(gold, 'one shared gradient is declared on :root');
  assert.match(rule('.btn'), /background:var\(--btn-gold\)/);
  assert.match(rule('.chip.on'), /background:var\(--btn-gold\)/);
  assert.match(rule('.chip.on'), /color:#fff/, 'white text like the send button');
  assert.match(rule('.chip.on svg'), /color:#fff/, 'and a white icon');
  assert.doesNotMatch(css, /\.chip\.on\{[^}]*#2b2418/, 'the dark brown selected state is gone');
});

// Runs the real list()/ranked() from app-core.js over a small catalog.
function ranking(filters, items) {
  const chipsList = core.match(/var MASTER_CHIPS=\[[^\]]*\];/)[0];
  const start = core.indexOf('function qKey(');
  const end = core.indexOf('\n', core.indexOf('function ranked('));
  const lstart = core.indexOf('function list()');
  const lend = core.indexOf('\n', lstart);
  const context = vm.createContext({ F: Object.assign({ q: '', cat: '', br: '', st: '', oc: '', nt: '', sort: 0, sec: 'master' }, filters), PERFUMES: items, platformEligibleOffer: (p) => p.platformEligibleOffer });
  vm.runInContext(chipsList + '\n' + core.slice(start, end) + '\n' + core.slice(lstart, lend), context);
  return vm.runInContext('list()', context).map((x) => x.p.name);
}
const mk = (name, brand, o) => Object.assign({ name, brand, sizeMl: 50, rel: 0, ts: 0, cats: [], occs: [], notes: [], ind: [], platformEligibleOffer: { price: 100, avail: true, flags: ['master'] } }, o);

test('the filter panel has no price or size control and never writes «الكل» (owner, 2026-11-29)', () => {
  const whole = core.slice(core.indexOf('function filterPanel(l,mode)'), core.indexOf('\n', core.indexOf('function filterPanel(l,mode)')));
  const panel = whole.slice(whole.indexOf("(pg||'<div class=\"filter-grid\">'")); /* the panel every other page keeps; the pages with their own filter are in tests/page-filters.test.js */
  assert.doesNotMatch(whole, /data-k="min"|data-k="max"|sel\('size'|type="number"/, 'no «السعر من» / «السعر إلى» / «الحجم»');
  assert.deepEqual([...panel.matchAll(/sel\('([a-z]+)'/g)].map((m) => m[1]), ['br', 'st', 'cat', 'nt', 'oc'], 'the five selects that remain in the owner\'s order (2026-12-11: باقات، عروض، البراند، المتجر، الفئة، النوتة، المناسبة، الأكثر صلة), then the sort select');
  assert.match(panel, /data-k="sort"/);
  assert.doesNotMatch(core, /CATALOG_SIZE_OPTIONS|F\.size|F\.min|F\.max|pmin|pmax|\bsz:'(?:الحجم|Size)'/, 'nothing is left of the size and price filters');
  assert.doesNotMatch(core, /lbl\+' — '|all:'الكل'|all:'All'/, 'a select shows its own name, never «— الكل»');
  assert.match(core, /function sel\(k,lbl,opts\)\{return '<select data-k="'\+k\+'"'[^\n]*<option value="">'\+lbl\+'<\/option>'/, 'the first option is the select\'s name and clears it');
});

test('the chips and the selects share one pill, a select with a choice turns gold, and a tap leaves no half-pressed chip', () => {
  assert.match(css, /\.filter-panel select\.has\{[^}]*color:#fff[^}]*var\(--btn-gold\)/, 'a select that holds a choice looks like a pressed chip');
  assert.match(read('style.css'), /\.kind-row \{ display: contents; \}/, 'the two chips are the first two cells of the grid');
  assert.match(core, /classList\.toggle\('has',k=='sort'\?F\.sort!==0:e\.target\.value!==''\)/, 'the page keeps the gold in step with the choice');
  assert.match(css, /@media \(hover:hover\)\{\.chip:hover\{/, 'hover is for a real pointer only: a finger leaves :hover behind after a tap');
  assert.match(rule('.chip'), /touch-action:manipulation/);
});

test('on the Masterpieces page a chip ranks as well as filters; best sellers go by price, the others by their database rank', () => {
  // rk = the rank the database gives each perfume per button (1 = first); a perfume outside a button has no rank there.
  // price = the card's price. Best sellers ignore rk: the whole filter goes from the dearest to the cheapest (owner, 2026-12-17).
  const priced = (price) => ({ platformEligibleOffer: { price, avail: true, flags: ['master'] } });
  const items = [
    mk('low', 'A', Object.assign({ ind: ['sales', 'views', 'rated'], rk: { sales: 3, views: 1, rated: 2 }, rel: 10 }, priced(200))),
    mk('top', 'B', Object.assign({ ind: ['sales', 'views', 'rated'], rk: { sales: 1, views: 3, rated: 1 }, rel: 100 }, priced(100))),
    mk('mid', 'B', Object.assign({ ind: ['sales', 'views'], rk: { sales: 2, views: 2 }, rel: 50 }, priced(300))),
    mk('none', 'C', Object.assign({ ind: [], rk: {}, rel: 5 }, priced(50)))
  ];
  assert.deepEqual(ranking({ ind: 'sales' }, items), ['mid', 'low', 'top'], 'best sellers: the dearest first, whatever rank the database gave (rank 1 «top» is the cheapest here)');
  assert.deepEqual(ranking({ ind: 'sales', sort: 2 }, items), ['top', 'low', 'mid'], 'and the cheapest first when the customer picks it');
  assert.deepEqual(ranking({ ind: 'views' }, items), ['low', 'mid', 'top'], 'most viewed: its own rank, so the button visibly does something');
  assert.deepEqual(ranking({ ind: 'rated' }, items), ['top', 'low'], 'most rated: only the perfumes that have a rating rank, best first');
  assert.deepEqual(ranking({ ind: 'searches' }, items), [], 'nobody has a search rank: an empty ranking, not everybody');
  assert.deepEqual(ranking({}, items), ['mid', 'low', 'top', 'none'], 'with no chip: the dearest first');
  const tie = [mk('b-tie', 'A', { ind: ['sales'], rk: { sales: 1 }, rel: 1 }), mk('a-tie', 'A', { ind: ['sales'], rk: { sales: 1 }, rel: 9 })];
  assert.deepEqual(ranking({ ind: 'sales' }, tie), ['a-tie', 'b-tie'], 'the same price: the one the platform sold more of first');
});

test('every chip but best sellers ranks by its own database rank, and the ranking does not touch the other pages', () => {
  assert.match(core, /var MASTER_CHIPS=\['rated','sales','views','searches'\];/);
  assert.match(core, /function ranked\(by\)\{var k=MASTER_CHIPS\.indexOf\(F\.ind\)>-1&&F\.ind!='sales'\?F\.ind:'';return k\?function\(a,b\)\{return\(\(\(a\.p\.rk\|\|\{\}\)\[k\]\|\|1e9\)-\(\(b\.p\.rk\|\|\{\}\)\[k\]\|\|1e9\)\)\|\|by\(a,b\)\}:by\}/, 'the sales chip is the one chip that does not sort by a stored rank');
  assert.match(core, /\(x\.id=='soon'\?'':x\.id=='master'\?chips\(\):filterPanel\(l,fmode\)\)\+'<div id="res" class="grid"><\/div>'/, 'the Masterpieces page shows the chips and no filter panel, «قريبًا» shows neither (it lists every announcement); every other list page keeps its filters');
});

test('the four tags and the ranks come from the database ranking view, never from a number typed in a table', () => {
  assert.doesNotMatch(core, /IND_SORT/, 'no per-chip figure map any more');
  assert.match(core, /ga\('storefront_product_rankings\?select=product_id,sales_rank,views_rank,searches_rank,rating_rank&order=product_id\.asc'\)\.catch\(/, 'loaded from the rankings view; a failure there must not take the catalog down');
  assert.match(core, /d\[15\]\.forEach\(function\(r\)\{rk\[r\.product_id\]=\{sales:r\.sales_rank,views:r\.views_rank,searches:r\.searches_rank,rated:r\.rating_rank\}\}\)/);
  assert.match(core, /var indOf=function\(p\)\{var r=rk\[p\.id\]\|\|\{\},a=\[\];MASTER_CHIPS\.forEach\(function\(k\)\{if\(r\[k\]!=null\)a\.push\(k\)\}\);return a\};/);
  // the real indOf over a small ranking table
  const chipsList = core.match(/var MASTER_CHIPS=\[[^\]]*\];/)[0];
  const indOfSrc = core.match(/var indOf=function\(p\)\{[^\n]*?return a\};/)[0];
  const context = vm.createContext({ rk: { p1: { sales: 1, views: null, searches: undefined, rated: 4 }, p2: {} } });
  vm.runInContext(chipsList + indOfSrc, context);
  const tags = (id) => Array.from(vm.runInContext('indOf({id:' + JSON.stringify(id) + '})', context));
  assert.deepEqual(tags('p1'), ['rated', 'sales'], 'only the buttons the perfume has a rank in');
  assert.deepEqual(tags('p2'), [], 'a perfume without any rank is in no button');
  assert.deepEqual(tags('nobody'), [], 'and neither is one the ranking has never heard of');
  assert.doesNotMatch(indOfSrc, /sales_count|views_count|search_count|request_count|average_rating/, 'the seed figures of public_products decide nothing about the buttons');
});

test('"most distinguished" is gone, and the page of a category, an occasion or a note holds every perfume of it, the dearest first (owner, 2026-12-18)', () => {
  assert.doesNotMatch(core, /featureScore/, 'no hand-weighted score any more');
  assert.doesNotMatch(core, /request_count|requests:\+/, 'the dead "requests" figure is not read');
  assert.doesNotMatch(core, /sectionRank|topSectionCards|allSectionCards/, 'no composite rating/sales/views rank and no limit on these pages');
  assert.doesNotMatch(core, /function sectionPerfumes|sectionPerfumes\(/, 'the page of a category, an occasion or a note is a page of results like the others (it has its own filter since 2026-12-19)');
  assert.ok(!core.split('\n').some((l) => /x\.k=='col'&&\(x\.id=='cats'\|\|x\.id=='occ'/.test(l) && /pc\(y\)/.test(l)), 'no special page that draws the cards itself');
  const mkp = (id, name, extra) => mk(name, 'B', Object.assign({ id, gender: 'men' }, extra));
  const items = [
    mkp('a', 'Alpha', { platformEligibleOffer: { price: 100, avail: true, flags: [] } }),
    mkp('b', 'Bravo', { rel: 1, platformEligibleOffer: { price: 300, avail: true, flags: [] } }),
    mkp('c', 'Charlie', { rk: { rated: 1, sales: 1 }, platformEligibleOffer: { price: 200, avail: true, flags: [] } }),
    mkp('d', 'Delta', { rel: 5, platformEligibleOffer: { price: 300, avail: true, flags: [] } }),
    mkp('e', 'Echo', { rk: { rated: 1 }, platformEligibleOffer: { price: 50, avail: true, flags: [] } }),
    mkp('f', 'Foxtrot', { gender: 'women', platformEligibleOffer: { price: 999, avail: true, flags: [] } }),
    mkp('g', 'Gone', { platformEligibleOffer: null })   // no eligible offer
  ];
  for (let i = 0; i < 60; i++) items.push(mkp('m' + i, 'More ' + String(i).padStart(2, '0'), { platformEligibleOffer: { price: 10, avail: true, flags: [] } }));   // far more than the old limit of 30
  const names = ranking({ cat: 'men', sec: '' }, items);
  assert.equal(names.length, 5 + 60, 'every men\'s perfume with a live offer, no more cut off at 30; the women\'s and the one without an offer stay out');
  assert.deepEqual(names.slice(0, 5), ['Delta', 'Bravo', 'Charlie', 'Alpha', 'Echo'], 'the dearest first (300, 300, 200, 100, 50); the same price (Bravo and Delta) the better seller first, whatever its rating rank');
  assert.equal(names[5], 'More 00', 'the cheaper rest in the end (same price: by name)');
});
