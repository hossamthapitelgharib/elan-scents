'use strict';
// scripts/store-feed-items.js with FORCE_BRAND: a product the trial rules left out ONLY because no brand is on its page (the owner's decision, when the store lists it under
// that brand's own section) becomes a door item with that brand; it still has to pass every other gate; without FORCE_BRAND nothing changes. Offline: fetch is stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'store-feed-items.js');

function run(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-force-'));
  const feeds = path.join(dir, 'feeds');
  fs.mkdirSync(feeds);
  const page = (handle, title) => ({ handle, title, body_html: '<p>' + title + ' – Eau De Parfum – 100 ML – Unisex</p>', tags: [], images: [], created_at: '2026-01-01T00:00:00Z', variants: [{ price: '1500', available: true }] });
  fs.writeFileSync(path.join(feeds, 'emarati-scents-page-1.json'), JSON.stringify({ products: [page('named-one', 'NAMED ONE'), page('conc-one', 'CONC ONE'), page('plain-one', 'PLAIN ONE'), page('oil-one', 'OIL ONE'), page('conflict-one', 'CONFLICT ONE'), page('no-price-one', 'NO PRICE ONE')] }));
  const rec = (handle, over) => Object.assign({ store: 'Emarati Scents', handle, title: handle.toUpperCase(), name: handle.replace(/-/g, ' ').toUpperCase(), kind: 'perfume', flags: [], size_ml: 100, size_src: 'header', conc: 'Eau De Parfum', gender: 'unisex', price: 1500, available: true, brand_raw: null }, over || {});
  const extracted = { afnan: [], emarati: [rec('named-one', { name: 'NAMED ONE 150 ML' }), rec('conc-one', { name: 'CONC ONE Eau de Parfum' }), rec('plain-one'), rec('oil-one', { kind: 'not-a-plain-perfume', conc: 'Perfume Oil' }), rec('conflict-one', { flags: ['size-conflict'] }), rec('no-price-one', { price: 0 })] };
  fs.writeFileSync(path.join(dir, 'extracted.json'), JSON.stringify(extracted));
  fs.writeFileSync(path.join(dir, 'items.txt'), '');
  // every network read answers at once with an empty list, so the script does not wait on retries
  fs.writeFileSync(path.join(dir, 'stub.js'), "globalThis.fetch = async () => ({ ok: true, json: async () => ({ collections: [], products: [] }) });\n");
  const r = spawnSync(process.execPath, ['--require', path.join(dir, 'stub.js'), SCRIPT], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
    env: Object.assign({ PATH: process.env.PATH, FEEDS_DIR: feeds, ITEMS_FILE: path.join(dir, 'items.txt'), EXTRACTED_FILE: path.join(dir, 'extracted.json') }, env)
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

test('a forced brand turns a plain perfume the rules left out for no brand into a door item of that brand', () => {
  const r = run({ HANDLES: 'plain-one', FORCE_BRAND: 'IBRAQ' });
  assert.equal(r.status, 0, r.stderr);
  const door = r.stdout.split('\n').find((l) => l.startsWith('DOOR|'));
  assert.ok(door, r.stdout);
  const item = JSON.parse(door.slice(5));
  assert.equal(item.brand, 'IBRAQ');
  assert.equal(item.name, 'PLAIN ONE');
  assert.equal(item.size_ml, 100);
  assert.equal(item.price, 1500);
  assert.equal(item.available, true);
  assert.match(item.product_url, /\/products\/plain-one$/);
  assert.match(r.stdout, /REC\|plain-one\|perfume\|/);
});

test('it still passes every other gate: not a plain perfume, a size conflict, no price are refused with the reason', () => {
  const r = run({ HANDLES: 'oil-one,conflict-one,no-price-one', FORCE_BRAND: 'IBRAQ' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /REFUSED\|oil-one\|kind:not-a-plain-perfume/);
  assert.match(r.stdout, /REFUSED\|conflict-one\|size conflict/);
  assert.match(r.stdout, /REFUSED\|no-price-one\|no price/);
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('DOOR|')).length, 0);
});

test('without FORCE_BRAND nothing changes: a handle the rules did not send is NOHANDLE', () => {
  const r = run({ HANDLES: 'plain-one' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /NOHANDLE\|plain-one/);
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('DOOR|')).length, 0);
});

test('an unknown handle is NOHANDLE even with a forced brand, and the workflow passes the brand only from its own input', () => {
  const r = run({ HANDLES: 'nothing-here', FORCE_BRAND: 'IBRAQ' });
  assert.match(r.stdout, /NOHANDLE\|nothing-here/);
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'store-feed-gap.yml'), 'utf8');
  assert.match(wf, /force_brand:/);
  assert.match(wf, /FORCE_BRAND: \$\{\{ github\.event\.inputs\.force_brand \}\}/);
  assert.doesNotMatch(wf, /secrets\./);
});

test('the size and the concentration the store writes after a name are not part of the name', () => {
  const r = run({ HANDLES: 'named-one,conc-one', FORCE_BRAND: 'IBRAQ' });
  const names = r.stdout.split('\n').filter((l) => l.startsWith('DOOR|')).map((l) => JSON.parse(l.slice(5)).name);
  assert.deepEqual(names, ['NAMED ONE', 'CONC ONE']);
});

test('a refused page prints the start of its own text so the refusal can be judged', () => {
  const r = run({ HANDLES: 'oil-one', FORCE_BRAND: 'IBRAQ' });
  assert.match(r.stdout, /REFUSEDBODY\|oil-one\|OIL ONE/);
  // and every place the page says a volume, in any form, so a size the extractor does not read can be seen (never guessed)
  assert.match(r.stdout, /SIZEHINTS\|oil-one\|text=\[[^\n]*100 ML[^\n]*\]\|variants=\[[^\n]*\]\|title=OIL ONE/);
});
