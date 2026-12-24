'use strict';
/* Owner, 2026-11-28: «إنشاء سيكشن» and «إنشاء كارت عطر» make a card. The design file has to keep what says so: the block's kind (section or perfume) and the picture or the video the owner puts on it.
   The other smart blocks (store, occasion, note: the strip of perfumes) keep dropping both, as before. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ED = require('../design-schema.js');

const PIC = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/aaaaaaaaaaaaaaaaaaaa.png';
const MOV = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/bbbbbbbbbbbbbbbbbbbb.mp4';
const one = (block, strict) => ED.normalize({ version: 1, blocks: [Object.assign({ id: 'x-card1', type: 'smart', ref: 'x-ref01', style: { align: 'center', size: 'md' } }, block)], order: ['x-card1'] }, strict ? { strict: true } : undefined);
const blockOf = (r) => ((r.design || r).blocks || [])[0];

test('a smart block of kind section or perfume keeps its kind, and a picture or a video', () => {
  for (const kind of ['section', 'perfume']) {
    const b = blockOf(one({ kind, image: PIC }));
    assert.equal(b.kind, kind); assert.equal(b.image, PIC); assert.equal(b.ref, 'x-ref01');
  }
  const v = blockOf(one({ kind: 'perfume', video: MOV }));
  assert.equal(v.video, MOV); assert.equal(v.image, undefined);
});

test('the strips (store, occasion, note, brand) and a block with no kind stay as they were: no kind, no picture', () => {
  for (const kind of ['store', 'occasion', 'note', 'brand', 'anything', undefined]) {
    const b = blockOf(one({ kind, image: PIC, video: MOV }));
    assert.equal(b.kind, undefined, String(kind)); assert.equal(b.image, undefined); assert.equal(b.video, undefined);
    assert.equal(b.type, 'smart'); assert.equal(b.ref, 'x-ref01');
  }
});

test('a picture or a video from anywhere but the platform\'s own library is refused on a card, as on a banner', () => {
  const bad = one({ kind: 'section', image: 'https://evil.example/a.png' }, true);
  assert.ok((bad.errors || []).some((e) => /image/.test(e)), 'refused: ' + JSON.stringify(bad.errors));
  const worse = one({ kind: 'perfume', video: 'javascript:alert(1)' }, true);
  assert.ok((worse.errors || []).some((e) => /video/.test(e)), 'refused: ' + JSON.stringify(worse.errors));
});

test('the editor treats the card of a section or of a perfume like a banner for its picture: set, replace-refused, remove', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'edit-mode.js'), 'utf8');
  assert.match(src, /function isMediaCard\(b\) \{ return !!b && b\.type === 'smart' && \(b\.kind === 'section' \|\| b\.kind === 'perfume' \|\| \(b\.kind === 'perfumes' && b\.layout === 'glass'\)\); \}/, 'a section card, a perfume card, and the glass perfume cards (15 Dec) hold a picture or a video');
  assert.equal((src.match(/b\.type === 'banner' \|\| isMediaCard\(b\)/g) || []).length, 1, 'setMedia checks the form it is given');
  assert.equal((src.match(/t\.type === 'banner' \|\| isMediaCard\(t\)/g) || []).length, 1, 'and the block it changes');
  assert.match(src, /block\.type === 'banner' \|\| isMediaCard\(block\)\) && \(block\.image \|\| block\.video\)/, 'deleteMedia takes the picture off and keeps the card');
});
