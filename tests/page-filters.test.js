const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/* Owner, 2026-12-19: the filter of the section page «سحر الخليج بين يديك» and of the pages a category, a note and an occasion card open has its own
   elements, in his order; the sort holds two choices only and what it shows before a choice is the default, the dearest first. Any other page keeps
   the panel it had. These run the real sel() and filterPanel() from app-core.js. */
const root = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(root, 'app-core.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'style-3.css'), 'utf8');
const lineOf = (start) => core.slice(core.indexOf(start), core.indexOf('\n', core.indexOf(start)));
const LB = vm.runInNewContext(core.split('\n').filter((l) => l.startsWith('var LB={') || l.startsWith('en:{home:')).join('\n') + '\nLB');

function panel(mode, lang = 'ar', f = {}) {
  const context = vm.createContext({
    lang, LB, F: Object.assign({ q: '', cat: '', br: '', st: '', oc: '', nt: '', sort: 0 }, f),
    BR: ['Alpha', 'Beta'], ST: [['Store A', '', 's1']],
    CATALOG_TAXONOMY_OPTIONS: { cats: [{ v: 'men', l: 'Men' }], notes: [{ v: 'oud', l: 'Oud' }], occ: [{ v: 'night', l: 'Night' }] },
    esc: (x) => String(x == null ? '' : x), kindChips: () => '<div class="kind-row"><button data-okind="bun"></button><button data-okind="off"></button></div>'
  });
  vm.runInContext(lineOf('function sel(k,lbl,opts)') + '\n' + lineOf('function filterPanel(l,mode)'), context);
  return vm.runInContext('filterPanel(LB[lang],' + JSON.stringify(mode) + ')', context);
}
const cells = (html) => [...html.matchAll(/<select[^>]*data-k="([a-z]+)"/g)].map((m) => m[1]);
const labelOf = (html, k) => html.match(new RegExp('<select data-k="' + k + '"[^>]*aria-label="([^"]+)"'))[1];

test('the section page «سحر الخليج بين يديك»: search, brand, store, sort, categories, notes, occasions; no «باقات» and no «عروض»', () => {
  const html = panel('all');
  assert.match(html, /<input class="q" data-k="q"/);
  assert.deepEqual(cells(html), ['br', 'st', 'sort', 'cat', 'nt', 'oc']);
  assert.doesNotMatch(html, /data-okind|kind-row|class="chip/, 'the two kind buttons are gone from this page');
  assert.match(html, /class="filter-grid fg-6"/);
});

test('the page of a category card: search, brand, store, sort, notes, occasions (no category: the page is one)', () => {
  assert.deepEqual(cells(panel('cats')), ['br', 'st', 'sort', 'nt', 'oc']);
  assert.match(panel('cats'), /class="filter-grid fg-5"/);
});

test('the page of a note card: search, brand, store, sort, categories, occasions', () => {
  assert.deepEqual(cells(panel('notes')), ['br', 'st', 'sort', 'cat', 'oc']);
});

test('the page of an occasion card: search, brand, store, sort, categories, notes', () => {
  assert.deepEqual(cells(panel('occ')), ['br', 'st', 'sort', 'cat', 'nt']);
});

test('the sort holds two choices only: price low to high and newest; its own name is what it shows by default (the dearest first)', () => {
  for (const mode of ['all', 'cats', 'notes', 'occ']) {
    const html = panel(mode);
    const sort = html.match(/<select class="relevance-select[^>]*data-k="sort"[\s\S]*?<\/select>/)[0];
    assert.deepEqual([...sort.matchAll(/<option value="(\d)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]),
      [['0', 'الترتيب'], ['2', 'السعر: من الأقل للأعلى'], ['1', 'الأحدث']], mode + ': the name (default), then the two choices');
    assert.doesNotMatch(sort, /الأكثر صلة|من الأعلى/, 'no «الأكثر صلة» and no «from the highest» (that is what the name already means)');
    assert.doesNotMatch(sort, /class="relevance-select has"/, 'before a choice it is not gold');
  }
  assert.match(panel('all', 'ar', { sort: 2 }), /class="relevance-select has"[^>]*data-k="sort"[\s\S]*?<option value="2" selected>/, 'a choice turns it gold and stays selected');
  assert.match(panel('all', 'ar', { sort: 1 }), /<option value="1" selected>الأحدث/);
});

test('the elements are named in the plural the owner used, and in English too', () => {
  const html = panel('all');
  assert.equal(labelOf(html, 'cat'), 'الفئات');
  assert.equal(labelOf(html, 'nt'), 'النوتات');
  assert.equal(labelOf(html, 'oc'), 'المناسبات');
  assert.equal(labelOf(html, 'br'), 'البراند');
  assert.equal(labelOf(html, 'st'), 'المتجر');
  const en = panel('all', 'en');
  assert.equal(labelOf(en, 'cat'), 'Categories');
  assert.match(en, /<option value="0">Sort<\/option><option value="2"[^>]*>Price: low to high<\/option><option value="1"[^>]*>Newest</);
});

test('every other page keeps the panel it had: the two kind buttons, the five selects and the four sort choices', () => {
  const html = panel('');
  assert.match(html, /data-okind="bun"[\s\S]*data-okind="off"/);
  assert.deepEqual(cells(html), ['br', 'st', 'cat', 'nt', 'oc', 'sort']);
  assert.equal((html.match(/<option value="\d"/g) || []).length, 4, 'the old sort with its four choices');
  assert.doesNotMatch(html, /fg-\d/);
});

test('the page decides the filter: the section page «all» and a category, an occasion or a note page get their own, nothing else does', () => {
  assert.match(core, /var fmode=x\.k=='col'&&\{cats:1,occ:1,notes:1\}\[x\.id\]\?x\.id:x\.k=='sec'&&x\.id=='all'\?'all':'';/);
});

test('five elements sit three and two, six sit three and three, a little taller than the eight small cells of the other pages', () => {
  assert.match(css, /\.filter-panel \.filter-grid\.fg-6\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /\.filter-panel \.filter-grid\.fg-5\{grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(css, /\.fg-5>select:nth-child\(-n\+3\)\{grid-column:span 2\}/);
  assert.match(css, /\.fg-5>select:nth-child\(n\+4\)\{grid-column:span 3\}/);
  assert.match(css, /\.filter-grid\.fg-6 select,\.filter-panel \.filter-grid\.fg-5 select\{height:28px/);
});
