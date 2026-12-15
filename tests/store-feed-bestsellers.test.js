'use strict';
/* The best-sellers DRY RUN (scripts/store-feed-bestsellers.js, workflow store-feed-bestsellers.yml): it must read only, use the platform's own word list (the real describeProduct,
   not a copy), keep the owner's exclusions out ("Best Sales", "Hot Sales", "Top Rated", a name that merely contains a phrase) and the inclusions in ("Trending", "Favourites"), count
   in the store's own order, and say which flagged products the trial rules accept. The stores here are invented (a stubbed fetch); no network, no secret. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'store-feed-bestsellers.js');
const WORKFLOW = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'store-feed-bestsellers.yml'), 'utf8');

const MOCK = `
const prod = (h, avail = true) => ({ handle: h, variants: [{ available: avail }] });
const stores = {
  'emaratiscents.com': {
    collections: [{ handle: 'best-sellers', title: 'Best Sellers' }, { handle: 'hot-sales', title: 'Hot Sales' }, { handle: 'best-sellers-of-oud', title: 'Best Sellers of Oud' },
      { handle: 'new-in', title: 'New In' }, { handle: 'top-rated', title: 'Top Rated' }, { handle: 'trending', title: 'Trending Now' }],
    by: { 'best-sellers': [prod('a'), prod('b', false), prod('c')], trending: [prod('c'), prod('d')], 'hot-sales': [prod('z')] }
  },
  'egypt.afnan.com': { collections: [{ handle: 'best-seller', title: 'Best Seller' }], by: { 'best-seller': [prod('x')] } }
};
globalThis.fetch = async (url) => {
  const u = new URL(url); const s = stores[u.hostname];
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  if (u.pathname === '/collections.json') return ok({ collections: u.searchParams.get('page') === '1' ? s.collections : [] });
  const m = /^\\/collections\\/([^/]+)\\/products\\.json$/.exec(u.pathname);
  if (m) return ok({ products: u.searchParams.get('page') === '1' ? (s.by[m[1]] || []) : [] });
  return { ok: false, status: 404, json: async () => null };
};
`;

function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-dry-'));
  fs.mkdirSync(path.join(dir, 'feeds'));
  fs.writeFileSync(path.join(dir, 'mock.js'), MOCK);
  fs.writeFileSync(path.join(dir, 'feeds', 'emarati-scents-page-1.json'), JSON.stringify({ products: [
    { handle: 'a', tags: ['Favourites'] }, { handle: 'e', tags: ['Best Sales', 'Customer Favorites'] }, { handle: 'f', tags: ['Top Rated'] }] }));
  fs.writeFileSync(path.join(dir, 'items.txt'), [
    'ITEM|["Brand A","Name A",100,500,1,"men","a","Emarati Scents"]',
    'ITEM|["Brand C","Name C",50,300,0,"","c","Emarati Scents"]',
    'REJ|emarati|b|kind:bundle|Set',
    'ITEM|["Afnan","X Perfume",90,800,1,"","x","Afnan Egypt"]'].join('\n'));
  const r = spawnSync(process.execPath, ['-r', path.join(dir, 'mock.js'), SCRIPT], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, FEEDS_DIR: path.join(dir, 'feeds'), ITEMS_FILE: path.join(dir, 'items.txt') }
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split('\n').filter(Boolean);
}

test('accepts the owner\'s best-sellers words and leaves his exclusions out, as the real rule says', () => {
  const lines = run();
  const sec = lines.filter((l) => l.startsWith('SEC|emarati-scents|')).map((l) => l.split('|')[2]).sort();
  assert.deepEqual(sec, ['best-sellers', 'trending']);
  const out = lines.filter((l) => l.startsWith('OUT|emarati-scents|')).map((l) => l.split('|')[2]).sort();
  assert.deepEqual(out, ['best-sellers-of-oud', 'hot-sales', 'top-rated']);
  const tags = lines.filter((l) => l.startsWith('TAG|emarati-scents|')).map((l) => l.split('|')[2]).sort();
  assert.deepEqual(tags, ['Customer Favorites', 'Favourites']);
});

test('counts products in the store\'s own order, the best place wins, and says what the trial rules do with each', () => {
  const lines = run();
  const best = Object.fromEntries(lines.filter((l) => l.startsWith('BEST|emarati-scents|')).map((l) => { const p = l.split('|'); return [p[2], p]; }));
  assert.equal(best.a[3], 'rank=1');
  assert.equal(best.c[3], 'rank=1', 'c is third in one section and first in another: the best place');
  assert.equal(best.b[3], 'rank=2');
  assert.equal(best.e[3], 'rank=-', 'flagged by a label alone: in the section, no place');
  assert.equal(best.a[6], 'accepted=yes');
  assert.equal(best.b[6], 'accepted=no:kind:bundle');
  assert.match(best.d[6], /^accepted=no:/);
  assert.ok(!best.z && !best.f, 'a "Hot Sales" section or a "Top Rated" label flags nothing');
  const sum = lines.find((l) => l.startsWith('SUM|emarati-scents|'));
  assert.equal(sum, 'SUM|emarati-scents|flagged=5|accepted=2|accepted_available=1|refused=3|perfumes=2|brands=2|brand_list=Brand A;Brand C');
  // the minimal door item: the flag and the place, with price and availability, and nothing else (a field not sent is not touched)
  const door = lines.filter((l) => l.startsWith('DOOR|')).map((l) => ({ store: l.split('|')[1], item: JSON.parse(l.split('|').slice(2).join('|')) }));
  assert.equal(door.length, 3, 'only the accepted flagged products');
  const dc = door.find((d) => d.item.name === 'Name C').item;
  assert.deepEqual(dc, { brand: 'Brand C', name: 'Name C', size_ml: 50, price: 300, available: false, product_url: 'https://emaratiscents.com/products/c', best_seller: true, best_seller_rank: 1 });
  for (const d of door) assert.deepEqual(Object.keys(d.item).filter((k) => !['brand', 'name', 'size_ml', 'price', 'available', 'product_url', 'best_seller', 'best_seller_rank'].includes(k)), []);
  assert.equal(lines.find((l) => l.startsWith('SUM|afnan-egypt|')), 'SUM|afnan-egypt|flagged=1|accepted=1|accepted_available=1|refused=0|perfumes=1|brands=1|brand_list=Afnan');
});

test('it only reads: no secret, no database, no write, no POST; the workflow has read-only permissions and no secrets', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(!/SUPABASE|service_role|process\.env\.[A-Z_]*(KEY|TOKEN|SECRET|PASSWORD)/i.test(src));
  assert.ok(!/method\s*:\s*['"](POST|PUT|PATCH|DELETE)/i.test(src));
  assert.ok(!/writeFile|appendFile|unlink|rmSync|mkdirSync/.test(src));
  assert.ok(/require\('\.\.\/lib\/catalog-describe\.js'\)/.test(src) && /describeProduct/.test(src), 'it asks the real word list');
  assert.match(WORKFLOW, /permissions:\s*\n\s+contents: read/);
  assert.ok(!/secrets\./.test(WORKFLOW));
});
