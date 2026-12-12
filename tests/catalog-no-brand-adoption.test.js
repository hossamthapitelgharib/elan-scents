// The owner's rule (11 Dec 2026): «مفيش عطر لبراند يظهر في المنصة طالما ملوش كارت براند، لكن يظل موجود على رفوف الانتظار لحين ما الأدمن ينشئ له كارت براند
// بالمنصة، وبالتالي تظهر عطور البراند طبقًا لقواعد المنصة».
// A "brand adoption" change (the single door creating brand cards by itself) was built without his approval and withdrawn the same day
// (migration 20261211072938, then 20261211130225 restored the door). This file pins that the door stays what the owner agreed on 19 Nov 2026:
// an unknown brand WAITS; only a person creates the card (the existing triggers then release the waiting perfumes).
// The behaviour itself is tested against the live database by tests/catalog-waiting-room.test.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const dir = path.join(__dirname, '..', 'supabase', 'migrations');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const code = (text) => text.replace(/--[^\n]*/g, '');

const DOOR = 'create or replace function public.catalog_receive_items';
const lastDoor = (() => {
  const defining = files.filter((f) => read(f).toLowerCase().includes(DOOR));
  assert.ok(defining.length > 0, 'a migration defines the door');
  return defining[defining.length - 1];
})();
const doorBody = (() => {
  const text = read(lastDoor);
  const i = text.toLowerCase().indexOf(DOOR);
  const j = text.indexOf('$function$;', i);
  assert.ok(j > i, 'the door body is closed by $function$;');
  return code(text.slice(i, j));
})();

test('the door, in its latest definition, never makes a brand card: an unknown brand waits', () => {
  assert.doesNotMatch(doorBody, /insert\s+into\s+public\.brands/i, 'the door never inserts a brand');
  assert.doesNotMatch(doorBody, /adopt/i, 'the door has no adoption step');
  assert.match(doorBody, /v_brand_id := private\.catalog_resolve_brand\(v_bn\);\s+if v_brand_id is null then\s+v_status := 'waiting';/,
    'a brand that does not resolve goes straight to the waiting status');
  assert.match(doorBody, /insert into public\.catalog_waiting_items/, 'a waiting perfume is kept on the waiting shelves, not dropped');
});

test('no migration after the withdrawal brings a brand-adoption function back', () => {
  const later = files.filter((f) => f.split('_')[0] > '20261211130225');
  for (const f of later) {
    assert.doesNotMatch(code(read(f)), /create\s+(or\s+replace\s+)?function\s+private\.catalog_adopt/i, `${f} must not bring catalog_adopt_* back`);
  }
});

test('the withdrawal is complete and the history of both migrations is kept verbatim', () => {
  const revert = code(read('20261211130225_revert_catalog_adopt_brands.sql'));
  for (const gone of ['private.catalog_adopt_waiting_brands()', 'private.catalog_adopt_brand(text)', 'private.catalog_brand_near(text)', 'private.catalog_edit_distance(text, text)']) {
    assert.ok(revert.includes(`drop function if exists ${gone}`), `${gone} is dropped`);
  }
  assert.match(revert, /drop table if exists private\.catalog_settings/);
  // the two files equal the ledger statements (applied 2026-12-11); an applied migration is never edited, a correction is a new migration
  const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(path.join(dir, f))).digest('hex');
  assert.equal(md5('20261211072938_catalog_adopt_brands.sql'), 'c4d50db9be19aba503bda642febc477c', 'the adoption migration was edited');
  assert.equal(md5('20261211130225_revert_catalog_adopt_brands.sql'), 'b426d45ebe7b1b27f69e728b6737417a', 'the withdrawal migration was edited');
  assert.ok(files.includes('20261211072938_catalog_adopt_brands.sql') && files.includes('20261211130225_revert_catalog_adopt_brands.sql'),
    'the live ledger records both versions, so both files must exist');
});
