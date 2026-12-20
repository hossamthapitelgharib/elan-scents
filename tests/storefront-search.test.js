const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = fs.readFileSync(path.join(__dirname, '..', 'app-core.js'), 'utf8');

/* Search (owner review of the filters, 2 Dec 2026): the box used to look for the whole phrase as typed inside «name brand», so «Lattafa Teriaq»
   (brand first, the natural order) found nothing while «Teriaq Lattafa» did. Every word must now be somewhere in name or brand, in any order. */
function load() {
  const start = core.indexOf('function qKey(');
  const end = core.indexOf('\n', core.indexOf('function ranked('));
  const listStart = core.indexOf('function list(');
  const listEnd = core.indexOf('\n', listStart);
  const mk = (name, brand, extra) => Object.assign({ name, brand, rel: 0, ts: 0, platformEligibleOffer: { price: 100, avail: true, storeId: 's1', flags: [] } }, extra);
  const context = vm.createContext({
    F: { q: '', cat: '', br: '', st: '', oc: '', nt: '', ind: '', sec: '', sort: 0 },
    ANNOUNCEMENTS: [], MASTER_CHIPS: [],
    PERFUMES: [mk('Teriaq', 'LATTAFA'), mk('Club De Nuit Bling', 'ARMAF'), mk('Cranberry Musk', 'ARABIYAT PRESTIGE'), mk('Dolce &amp; Gabbana Light', 'D&amp;G'), mk('9PM', 'AFNAN')],
    platformEligibleOffer: (p) => p.platformEligibleOffer
  });
  vm.runInContext(core.slice(start, end) + '\n' + core.slice(listStart, listEnd), context);
  const find = (q) => { context.F.q = q; return Array.from(vm.runInContext('list()', context), (r) => r.p.name); };
  const hit = (text, q) => vm.runInContext('qHit(' + JSON.stringify(text) + ',' + JSON.stringify(q) + ')', context);
  return { find, hit };
}

test('brand first or name first finds the same perfume', () => {
  const { find } = load();
  assert.deepEqual(find('lattafa teriaq'), ['Teriaq']);
  assert.deepEqual(find('teriaq lattafa'), ['Teriaq']);
  assert.deepEqual(find('armaf club'), ['Club De Nuit Bling']);
  assert.deepEqual(find('arabiyat cranberry'), ['Cranberry Musk']);
});

test('words may be separated differently from the catalog, and case does not matter', () => {
  const { find } = load();
  assert.deepEqual(find('CLUBDENUIT'), ['Club De Nuit Bling']);
  assert.deepEqual(find('club  nuit'), ['Club De Nuit Bling']);
  assert.deepEqual(find('dolce & gabbana'), ['Dolce &amp; Gabbana Light'], 'an escaped ampersand in the catalog does not hide the perfume');
});

test('Arabic-Indic digits, diacritics and letter variants are ignored', () => {
  const { hit } = load();
  assert.equal(hit('9PM AFNAN', '٩pm'), true, 'Arabic-Indic nine');
  assert.equal(hit('أمواج', 'امواج'), true, 'alef with hamza finds the bare alef');
  assert.equal(hit('عود', 'عُود'), true, 'a diacritic does not matter');
});

test('every word has to be there: a word that is nowhere removes the perfume', () => {
  const { find } = load();
  assert.deepEqual(find('lattafa khamrah'), []);
  assert.deepEqual(find('armaf teriaq'), []);
});

test('an empty or blank query is no filter at all', () => {
  const { find, hit } = load();
  assert.equal(find('').length, 5);
  assert.equal(find('   ').length, 5);
  assert.equal(hit('anything', ''), true);
});

test('the three search boxes (list, bundles, quick search) share the one matcher', () => {
  assert.match(core, /return\(src\|\|PERFUMES\.map\(function\(p\)\{return\{p:p,b:platformEligibleOffer\(p\)\}\}\)\)\.filter\(function\(x\)\{var p=x\.p;return x\.b&&qHit\(p\.name\+' '\+p\.brand,F\.q\)/, 'the perfume list');
  assert.match(core, /return qHit\(hay,F\.q\)&&\(F\.br===''/, 'the bundle list');
  assert.match(core, /PERFUMES\.filter\(function\(p\)\{return qHit\(p\.name\+' '\+p\.brand,rawQuery\)\}\)/, 'the quick search under the header');
  assert.doesNotMatch(core, /\.toLowerCase\(\)\.indexOf\(q\)>-1/, 'no box keeps the whole-phrase substring test');
});
