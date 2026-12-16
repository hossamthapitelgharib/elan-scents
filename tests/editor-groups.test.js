const test = require('node:test');
const assert = require('node:assert/strict');
const ED = require('../design-schema.js');
const G = require('../editor/editor-geometry.js');
const { designBrowser, plain, read } = require('./browser-fixture');

/* «إنشاء سيكشن» / «إنشاء كارت عطر» with several cards at once (owner, 2026-11-30): the cards are separate blocks (own picture, own size) that belong to ONE group,
   which lays them out as a grid of rows or as a strip; creating them is one undo step; «تعديل المحتوى» shows only on a section or perfume card. */

async function editor() {
  const b = designBrowser(); let bridge;
  b.window.ElanEditorGeometry = G;
  b.window.ElanHostBridge = { install(options) { bridge = options; return { dirty() {}, selection() {}, context() {}, revision() {} }; } };
  b.context.fetch = async (url) => {
    if (url === '/api/editor?action=state') return { ok: true, json: async () => ({ ok: true, design: { version: 1 }, revision: 'initial' }) };
    if (url === '/api/editor-session') return { ok: true };
    throw new Error('Unexpected network in editor test: ' + url);
  };
  b.run(read('edit-mode.js')); await bridge.getState(); b.mode = b.window.ElanEditMode; b.tools = b.window.ElanEditTools; return b;
}
const design = (b) => plain(b.mode.state().design);
const refs = (n) => Array.from({ length: n }, (_, i) => ({ ref: 'sec-' + (i + 1) }));

test('four cards made together are four blocks of one group, in a row in the page order, with the shape and rows the owner chose', async () => {
  const b = await editor();
  const made = plain(await b.mode.execute('group.create', { cards: refs(4), mode: 'grid', rows: 2, size: { ratio: [1, 1] } }));
  assert.equal(made.elementIds.length, 4);
  const d = design(b), blocks = d.blocks.filter((x) => made.elementIds.includes(x.id));
  assert.equal(blocks.length, 4);
  blocks.forEach((x, i) => { assert.equal(x.type, 'smart'); assert.equal(x.kind, 'section'); assert.equal(x.group, made.group); assert.equal(x.ref, 'sec-' + (i + 1)); });
  assert.deepEqual(d.groups[made.group], { mode: 'grid', rows: 2, ratio: [1, 1] });
  const at = d.order.indexOf(made.elementIds[0]);
  assert.deepEqual(d.order.slice(at, at + 4), made.elementIds, 'one after the other, in the order they were chosen');
  assert.equal(ED.normalize(d, { strict: true }).ok, true, 'what the editor saves is a valid design');
});

test('a strip is one row that scrolls, whatever rows were sent; rows never exceed the number of cards', async () => {
  const b = await editor();
  const strip = plain(await b.mode.execute('group.create', { cards: refs(3), mode: 'strip', rows: 3, size: { ratio: [4, 5] } }));
  assert.deepEqual(design(b).groups[strip.group], { mode: 'strip', rows: 1, ratio: [4, 5] });
  const grid = plain(await b.mode.execute('group.create', { cards: refs(2), mode: 'grid', rows: 9 }));
  assert.deepEqual(design(b).groups[grid.group], { mode: 'grid', rows: 2 }, 'no shape chosen: none is written, the cards keep the default');
});

test('a pager is one row like a strip, whatever rows were sent, and the mode is kept (owner, 7 Dec)', async () => {
  const b = await editor();
  const pg = plain(await b.mode.execute('group.create', { cards: refs(3), mode: 'pager', rows: 3, size: { ratio: [4, 5] } }));
  assert.deepEqual(design(b).groups[pg.group], { mode: 'pager', rows: 1, ratio: [4, 5] });
  assert.equal(ED.normalize(design(b), { strict: true }).ok, true, 'and the design is valid');
});

test('the three carousels are group modes: one row whatever rows were sent, the mode is kept, a bad mode is refused, and group.update switches between them in one undo step (owner, 15 Dec)', async () => {
  const b = await editor();
  for (const mode of ['focus', 'hero', 'center']) {
    const made = plain(await b.mode.execute('group.create', { cards: refs(3), mode, rows: 3, size: { ratio: [4, 5] } }));
    assert.deepEqual(design(b).groups[made.group], { mode, rows: 1, ratio: [4, 5] }, mode + ': kept, one row');
    assert.equal(ED.normalize(design(b), { strict: true }).ok, true, mode + ': and the design is valid');
  }
  const made = plain(await b.mode.execute('group.create', { cards: refs(3), mode: 'grid', rows: 2, size: { ratio: [1, 1] } }));
  const before = JSON.stringify(design(b));
  await b.mode.execute('group.update', { id: made.group, mode: 'hero' });
  assert.deepEqual(design(b).groups[made.group], { mode: 'hero', rows: 1, ratio: [1, 1] }, 'a grid turned into the hero carousel, its shape kept');
  await b.mode.execute('group.update', { id: made.group, mode: 'center' });
  assert.equal(design(b).groups[made.group].mode, 'center');
  await assert.rejects(b.mode.execute('group.update', { id: made.group, mode: 'cube' }), /طريقة العرض غير صالحة/);
  assert.equal(design(b).groups[made.group].mode, 'center', 'a refused mode changes nothing');
  await b.mode.execute('history.undo', {}); await b.mode.execute('history.undo', {});
  assert.equal(JSON.stringify(design(b)), before, 'each switch is one undo step');
});

test('the cards of a perfume group are perfume cards, each with its picture or video when one was chosen', async () => {
  const b = await editor();
  const made = plain(await b.mode.execute('group.create', { semanticKind: 'perfume', cards: [{ ref: 'p-1', image: '/assets/a.webp' }, { ref: 'p-2', image: '/assets/v.mp4' }, { ref: 'p-3' }], mode: 'strip' }));
  const by = (i) => design(b).blocks.find((x) => x.id === made.elementIds[i]);
  assert.equal(by(0).kind, 'perfume'); assert.equal(by(0).image, '/assets/a.webp'); assert.equal(by(0).video, undefined);
  assert.equal(by(1).video, '/assets/v.mp4'); assert.equal(by(1).image, undefined);
  assert.equal(by(2).image, undefined); assert.equal(by(2).video, undefined);
});

test('the whole group is one undo step, and undoing leaves no group behind', async () => {
  const b = await editor();
  const before = JSON.stringify(design(b));
  await b.mode.execute('group.create', { cards: refs(4), mode: 'grid', rows: 2, size: { ratio: [1, 1] } });
  await b.mode.execute('history.undo', {});
  assert.equal(JSON.stringify(design(b)), before);
  assert.equal(design(b).groups, undefined);
});

test('a card taken from the library enters the page alone even if it was saved while it belonged to a group', async () => {
  const b = await editor();
  const saved = { id: 'x-old', type: 'smart', ref: 'sec-1', kind: 'section', group: 'g-gone', style: { align: 'center', size: 'md' } };
  const made = plain(await b.mode.execute('library.insert', { payload: saved }));
  const blk = design(b).blocks.find((x) => x.id === made.elementId);
  assert.ok(blk && blk.ref === 'sec-1');
  assert.equal(blk.group, undefined, 'no group: the card does not join one that is not there');
  assert.equal(design(b).groups, undefined);
  assert.equal(ED.normalize(design(b), { strict: true }).ok, true);
});

test('the second group does not touch the first: undoing it leaves the first one as it was', async () => {
  const b = await editor();
  const one = plain(await b.mode.execute('group.create', { cards: refs(2), mode: 'grid', rows: 1, size: { ratio: [1, 1] } }));
  const snap = JSON.stringify(design(b));
  await b.mode.execute('group.create', { cards: refs(3), mode: 'strip' });
  assert.equal(Object.keys(design(b).groups).length, 2);
  await b.mode.execute('history.undo', {});
  assert.equal(JSON.stringify(design(b)), snap);
  assert.ok(design(b).groups[one.group]);
});

test('a wrong count or a wrong shape is refused before anything is made', async () => {
  const b = await editor();
  for (const bad of [{ cards: [] }, { cards: refs(13) }, { cards: refs(2), size: { ratio: [0, 9] } }, { cards: refs(2), size: { ratio: [65, 1] } }, { cards: refs(2), size: { media: true } }, { cards: refs(2), size: 'big' }, {}]) {
    await assert.rejects(b.mode.execute('group.create', bad), /غير صالح|عدد الكروت|أبعاد/, JSON.stringify(bad));
  }
  assert.equal(design(b).blocks.length, 0, 'nothing was created');
  assert.equal(design(b).groups, undefined);
});

test('«تعديل المحتوى» shows on a section or perfume card and on nothing else, right after «فتح الصفحة»', async () => {
  const b = await editor();
  const menu = (i) => plain(b.tools.menu(i));
  const card = { id: 'c', kind: 'block', type: 'smart', isBlock: true, sectionCard: { ref: 'sec-1', kind: 'section' } };
  const ids = menu(card).map((t) => t.id);
  assert.ok(ids.includes('edit_content'));
  assert.equal(ids[ids.indexOf('open') + 1], 'edit_content', 'third after the size and the page');
  assert.equal(menu(card).find((t) => t.id === 'edit_content').label, 'تعديل المحتوى');
  assert.equal(menu(card).find((t) => t.id === 'edit_content').ui, 'edit_content');
  assert.ok(!menu({ id: 'x', kind: 'block', type: 'banner', isBlock: true, sectionCard: null }).some((t) => t.id === 'edit_content'), 'not on a banner');
  assert.ok(!menu(null).some((t) => t.id === 'edit_content'), 'not on the empty page');
});

test('after the content of a section was changed in the catalog the card is drawn again from the catalog, not from what the page remembered', async () => {
  const b = await editor();
  let forgot = null;
  const real = b.window.ElanDesignLayer; real.forgetSection = (ref) => { forgot = ref; };
  await b.mode.execute('section.refresh', { ref: 'sec-9' });
  assert.equal(forgot, 'sec-9');
  await assert.rejects(b.mode.execute('section.refresh', {}), /معرّف/);
});

/* «تعديل المحتوى» on a card of a group edits the group's own container too (owner, 11 Dec 2026: «التعديل بيتعامل مع كل عنصر في المجموعة على حدى… ممكن أعمل التعديل كمان على الحاوية»):
   how ALL its cards are laid out, rows, one strip or full pages with dots, in one undo step. */
test('group.update changes how the whole group is laid out in one undo step, keeps its shape, and caps rows at the number of cards', async () => {
  const b = await editor();
  const made = plain(await b.mode.execute('group.create', { cards: refs(4), mode: 'grid', rows: 2, size: { ratio: [1, 1] } }));
  const before = JSON.stringify(design(b));
  await b.mode.execute('group.update', { id: made.group, mode: 'pager' });
  assert.deepEqual(design(b).groups[made.group], { mode: 'pager', rows: 1, ratio: [1, 1] }, 'full pages, one row, the shape of the cards kept');
  await b.mode.execute('group.update', { id: made.group, mode: 'strip', rows: 3 });
  assert.deepEqual(design(b).groups[made.group], { mode: 'strip', rows: 1, ratio: [1, 1] }, 'a strip is one row whatever rows were sent');
  await b.mode.execute('group.update', { id: made.group, mode: 'grid', rows: 9 });
  assert.deepEqual(design(b).groups[made.group], { mode: 'grid', rows: 4, ratio: [1, 1] }, 'rows never exceed the four cards');
  assert.equal(design(b).blocks.filter((x) => x.group === made.group).length, 4, 'the cards themselves are not touched');
  assert.equal(ED.normalize(design(b), { strict: true }).ok, true);
  for (let i = 0; i < 3; i++) await b.mode.execute('history.undo', {});
  assert.equal(JSON.stringify(design(b)), before, 'each change is one undo step and undoing brings the old layout back');
});

test('group.update refuses a mode the design does not know and a group that does not exist, and changes nothing', async () => {
  const b = await editor();
  const made = plain(await b.mode.execute('group.create', { cards: refs(2), mode: 'strip' }));
  const before = JSON.stringify(design(b));
  await assert.rejects(() => b.mode.execute('group.update', { id: made.group, mode: 'wall' }));
  await assert.rejects(() => b.mode.execute('group.update', { id: 'g-nope', mode: 'grid' }), /مش موجودة/);
  assert.equal(JSON.stringify(design(b)), before);
});

test('the panel of «تعديل المحتوى» shows the group controls for a card of a group, and the group is sent with the card', () => {
  const panel = read('editor/editor-live-create.js'), mode = read('edit-mode.js'), bridge = read('elan-host-bridge.js');
  assert.match(mode, /sectionCard: blk && \(isMediaCard\(blk\) \|\| isPerfumesCard\(blk\)\) \? \{[^}]*group: groupInfo\(blk\)/, 'the host tells the panel which group the card is in, how it is laid out and how many cards it holds');
  assert.match(bridge, /'group\.create','group\.update'/, 'the action is allowed through the bridge');
  assert.match(panel, /class: 'groupField groupEditBox'/, 'the box is a .groupField, so the panel-matches-the-original check leaves it out');
  assert.match(panel, /grp \? groupEditBox : null/, 'and it is in the panel only for a card of a group');
  assert.match(panel, /showInPage\('group\.update', \{ id: grp\.id, mode: regroup\.mode, rows: regroup\.rows \}\)/, 'saving changes the group in the page when its way of showing changed');
  assert.match(panel, /group: card\.group \|\| null/, 'the menu hands the group to the panel');
});
