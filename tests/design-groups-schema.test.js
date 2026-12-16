const test = require('node:test');
const assert = require('node:assert/strict');
const ED = require('../design-schema.js');

/* A group of cards made together (owner, 2026-11-30): the cards stay separate blocks and name the group in `group`; the layout and the shared shape live in `groups`. */
const card = (id, ref, group, kind) => Object.assign({ id, type: 'smart', ref, kind: kind || 'section' }, group ? { group } : {});
const ok = (d) => ED.normalize(Object.assign({ version: 1 }, d), { strict: true });

test('a group keeps its mode, its rows and its shape, and its cards keep the name of the group', () => {
  const n = ok({ blocks: [card('x-a', 'x-r1', 'g-1'), card('x-b', 'x-r2', 'g-1'), card('x-c', 'x-r3', null, 'perfume')], order: ['x-a', 'x-b', 'x-c'], groups: { 'g-1': { mode: 'grid', rows: 2, ratio: [1, 1] } } });
  assert.equal(n.ok, true, n.errors.join());
  assert.deepEqual(n.design.groups, { 'g-1': { mode: 'grid', rows: 2, ratio: [1, 1] } });
  assert.deepEqual(n.design.blocks.map((b) => b.group), ['g-1', 'g-1', undefined]);
  assert.equal(ED.normalize(JSON.parse(ED.serialize(n.design)), { strict: true }).ok, true, 'and it survives saving');
});

test('a strip needs no shape, and a group with no mode is a grid of one row', () => {
  const n = ok({ blocks: [card('x-a', 'x-r1', 'g-1'), card('x-b', 'x-r2', 'g-1')], groups: { 'g-1': { mode: 'strip' } } });
  assert.deepEqual(n.design.groups['g-1'], { mode: 'strip', rows: 1 });
  assert.equal(ok({ blocks: [card('x-a', 'x-r1', 'g-1')], groups: { 'g-1': {} } }).design.groups['g-1'].mode, 'grid');
});

test('the carousels are group modes too (owner, 15 Dec): focus, hero and center are valid, survive saving, and an unknown mode is refused', () => {
  ['focus', 'hero', 'center'].forEach((mode) => {
    const n = ok({ blocks: [card('x-a', 'x-r1', 'g-1'), card('x-b', 'x-r2', 'g-1')], groups: { 'g-1': { mode, rows: 1, ratio: [4, 5] } } });
    assert.equal(n.ok, true, mode); assert.equal(n.design.groups['g-1'].mode, mode);
    assert.equal(ED.normalize(JSON.parse(ED.serialize(n.design)), { strict: true }).design.groups['g-1'].mode, mode, mode + ' survives saving');
  });
  assert.deepEqual(ED.GROUP_MODES, ['grid', 'strip', 'pager', 'focus', 'hero', 'center'], 'the schema\'s own list, grid first (the editor reads it)');
  const bad = ED.normalize({ version: 1, blocks: [card('x-a', 'x-r1', 'g-1'), card('x-b', 'x-r2', 'g-1')], groups: { 'g-1': { mode: 'cube', rows: 1 } } }, { strict: true });
  assert.equal(bad.ok, false, 'a mode that does not exist is an error');
});

test('a pager is a group mode: one card to a full page with dots (owner, 7 Dec); it keeps one row like a strip and survives saving', () => {
  const n = ok({ blocks: [card('x-a', 'x-r1', 'g-1'), card('x-b', 'x-r2', 'g-1')], groups: { 'g-1': { mode: 'pager', rows: 4, ratio: [4, 5] } } });
  assert.equal(n.ok, true); assert.equal(n.design.groups['g-1'].mode, 'pager');
  assert.equal(ED.normalize(JSON.parse(ED.serialize(n.design)), { strict: true }).design.groups['g-1'].mode, 'pager');
});

test('bad groups are refused: another mode, rows or shape out of range, a bad id, a card naming a group that is not there', () => {
  const one = (g) => ok({ blocks: [card('x-a', 'x-r1', 'g-1')], groups: { 'g-1': g } });
  assert.equal(one({ mode: 'carousel' }).ok, false);
  assert.equal(one({ rows: 0 }).ok, false); assert.equal(one({ rows: 13 }).ok, false); assert.equal(one({ rows: 1.5 }).ok, false); assert.equal(one({ rows: '2' }).ok, false);
  assert.equal(one({ ratio: [1] }).ok, false); assert.equal(one({ ratio: [0, 1] }).ok, false); assert.equal(one({ ratio: [100, 1] }).ok, false);
  assert.equal(ok({ blocks: [card('x-a', 'x-r1', 'g-1')], groups: { 'g bad': { mode: 'grid' } } }).ok, false);
  const missing = ok({ blocks: [card('x-a', 'x-r1', 'g-9')] });
  assert.equal(missing.ok, false, 'the card names a group nobody defined');
  assert.equal(ED.normalize({ version: 1, blocks: [card('x-a', 'x-r1', 'g-9')] }).design.blocks[0].group, undefined, 'and a reader that is not strict simply leaves the card alone');
});

test('a group nobody is in is dropped, and only a section or perfume card can be in one', () => {
  assert.equal(ok({ blocks: [card('x-a', 'x-r1')], groups: { 'g-1': { mode: 'grid' } } }).design.groups, undefined);
  const strip = { id: 'x-s', type: 'smart', ref: 'x-r9', group: 'g-1' };   // a strip of perfumes made the old way
  assert.equal(ok({ blocks: [strip], groups: { 'g-1': { mode: 'grid' } } }).ok, false);
  const banner = ok({ blocks: [{ id: 'x-b', type: 'banner', title: { ar: 'ع' }, group: 'g-1' }], groups: { 'g-1': { mode: 'grid' } } });   // like any field a banner does not know, `group` is left out
  assert.equal(banner.design.blocks[0].group, undefined); assert.equal(banner.design.groups, undefined, 'so the group has nobody in it and is dropped');
});

test('a group is of the home page: a card on an inner page cannot name one', () => {
  const n = ok({ groups: { 'g-1': { mode: 'grid' } }, blocks: [card('x-a', 'x-r1', 'g-1')], pages: { 'sec:brands': { blocks: [Object.assign(card('x-p', 'x-r2', 'g-1'), { slot: 'top' })] } } });
  assert.equal(n.ok, false);
});

test('a design with a group is not empty, a group holds at most twelve cards', () => {
  assert.equal(ED.isEmpty({ version: 1, sections: {}, order: [], blocks: [], texts: {}, groups: { 'g-1': { mode: 'grid', rows: 1 } } }), false);
  const many = Array.from({ length: 13 }, (_, i) => card('x-c' + i, 'x-r' + i, 'g-1'));
  assert.equal(ok({ blocks: many, groups: { 'g-1': { mode: 'grid' } } }).ok, false);
  assert.equal(ok({ blocks: many.slice(0, 12), groups: { 'g-1': { mode: 'grid' } } }).ok, true);
});
