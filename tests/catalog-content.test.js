// The store's own picture, notes, occasions and "new" / "coming soon" words for a product of a store's products.json (lib/catalog-content.js) and the compact
// payload tool that hands them to the database (tools/catalog-trial/gen_content.js). Nothing here reads a price and nothing touches a database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { handleKey, firstImage, contentFor, mask, unmask, NOTE_ORDER, OCCASION_ORDER } = require('../lib/catalog-content.js');

test('the key of a product is the first 8 characters of md5("<store slug>/<handle>"), the key the database side computes', () => {
  assert.equal(handleKey('emarati-scents', 'oud-royale'), crypto.createHash('md5').update('emarati-scents/oud-royale').digest('hex').slice(0, 8));
  assert.notEqual(handleKey('a', 'x'), handleKey('b', 'x'), 'the same handle in two stores is two products');
});

test('the picture is the store\'s own first picture, as an https address without its version tail; none when the store gave none', () => {
  const p = { images: [
    { src: 'https://cdn.shopify.com/s/files/1/0/files/second.png?v=2', position: 2 },
    { src: 'https://cdn.shopify.com/s/files/1/0/files/first.png?v=1', position: 1 },
  ] };
  assert.equal(firstImage(p), 'https://cdn.shopify.com/s/files/1/0/files/first.png');
  assert.equal(firstImage({ images: [] }), null);
  assert.equal(firstImage({}), null);
  assert.equal(firstImage({ images: [{ src: 'http://cdn.example.com/a.png', position: 1 }] }), null, 'plain http is not an address the database accepts');
  assert.equal(firstImage({ images: [{ src: 'javascript:alert(1)', position: 1 }, { src: 'https://cdn.example.com/b.png', position: 2 }] }), 'https://cdn.example.com/b.png', 'the first usable one');
});

test('masks round-trip and the order of the keys is the order of the platform\'s dictionaries', () => {
  assert.deepEqual(NOTE_ORDER, ['oud', 'amber', 'cardamom', 'citrus', 'woody']);
  assert.deepEqual(OCCASION_ORDER, ['date', 'daytime', 'evening', 'gift', 'work']);
  assert.equal(mask(['oud', 'woody'], NOTE_ORDER), 1 + 16);
  assert.deepEqual(unmask(mask(['amber', 'citrus'], NOTE_ORDER), NOTE_ORDER), ['amber', 'citrus']);
  assert.equal(mask([], NOTE_ORDER), 0);
  assert.equal(mask(NOTE_ORDER, NOTE_ORDER), 31);
});

test('contentFor takes notes from the merchant\'s words and labels, "new" only from the merchant\'s own section or label, and never from a handle', () => {
  const product = {
    title: 'Royal Oud', handle: 'the-new-royal-oud', tags: ['Amber', 'NewLaunch', 'bestseller'],
    body_html: '<p>A rich <b>oud</b> with cardamom and a woody base. Perfect for evening wear.</p>',
    images: [{ src: 'https://cdn.shopify.com/s/files/1/0/files/r.png?v=9', position: 1 }],
  };
  const c = contentFor(product, [{ title: 'Best Sellers', handle: 'the-new-arah' }]);
  assert.equal(c.image, 'https://cdn.shopify.com/s/files/1/0/files/r.png');
  assert.deepEqual([...c.notes].sort(), ['amber', 'cardamom', 'oud', 'woody']);
  assert.ok(c.occasions.includes('evening'));
  assert.equal(c.newArrival, true, 'the label NewLaunch is the merchant saying it');
  assert.equal(c.comingSoon, false);
  const plain = contentFor({ ...product, tags: [] }, [{ title: 'The New Arah', handle: 'the-new-arah' }]);
  assert.equal(plain.newArrival, false, 'a section that merely has "New" inside its own name, or a handle, says nothing');
});

test('the payload tool reads the pages and sections, keeps only what the database holds, and writes one compact line per product', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-'));
  const feeds = path.join(dir, 'feeds'), out = path.join(dir, 'out');
  fs.mkdirSync(feeds);
  const prod = (handle, extra = {}) => ({
    handle, title: handle, tags: [], body_html: 'Oud and amber.', created_at: '2020-01-01T00:00:00Z',
    images: [{ src: 'https://cdn.shopify.com/s/files/1/0/files/' + handle + '.png?v=1', position: 1 }], ...extra,
  });
  fs.writeFileSync(path.join(feeds, 'demo-store-products-page-1.json'), JSON.stringify({ products: [prod('kept-perfume'), prod('not-in-database'), prod('in-new-section'), prod('no-picture', { images: [] })] }));
  fs.writeFileSync(path.join(feeds, 'demo-store-section-new_in.json'), JSON.stringify({ handle: 'new-in', title: 'New In', products: [{ handle: 'in-new-section' }] }));
  const keys = ['P demo-store ' + ['kept-perfume', 'in-new-section', 'no-picture', 'gone-from-store'].map((h) => handleKey('demo-store', h)).join(',')];
  fs.writeFileSync(path.join(dir, 'keys.txt'), keys.join('\n') + '\n');
  const stdout = execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'catalog-trial', 'gen_content.js')], {
    env: { ...process.env, CATALOG_FEEDS_DIR: feeds, CATALOG_KEYS: path.join(dir, 'keys.txt'), CATALOG_OUT: out }, encoding: 'utf8',
  });
  const report = JSON.parse(stdout)['P demo-store'];
  assert.equal(report.in_database, 4);
  assert.equal(report.found_in_feed, 3);
  assert.equal(report.not_in_feed, 1, 'a product the store no longer lists is reported, not invented');
  assert.equal(report.with_picture, 2);
  assert.equal(report.new, 1, 'only the product in the store\'s own "New In" section');
  const lines = fs.readFileSync(path.join(out, 'payload_P_demo-store.txt'), 'utf8').trim().split('\n');
  assert.equal(lines[0], '# https://cdn.shopify.com/s/files/1/0/files/');
  const row = Object.fromEntries(lines.slice(1).map((l) => { const [k, pic, nm, om, flag] = l.split('|'); return [k, { pic, nm: +nm, om: +om, flag: +flag }]; }));
  assert.deepEqual(row[handleKey('demo-store', 'kept-perfume')], { pic: 'kept-perfume.png', nm: 3, om: 0, flag: 0 });
  assert.equal(row[handleKey('demo-store', 'in-new-section')].flag, 1);
  assert.equal(row[handleKey('demo-store', 'no-picture')].pic, '');
  fs.rmSync(dir, { recursive: true, force: true });
});
