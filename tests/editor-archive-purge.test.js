const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { designBrowser, editBrowser, plain, read } = require('./browser-fixture');

/* Owner, 9 Dec 2026: «العناصر المحذوفة في المكتبة بتنزل كلها في "أخرى" وفي أماكن غلط ومش بعرف أمسحها نهائي».
   An element of his own (a block, id «x-…») that he deleted sits in the archive. Two things were wrong: every one of them was listed under «أخرى»
   (the library placed archived elements only by id prefixes, and his blocks have none), and «حذف نهائي» was off for all of them. Now each is placed by
   what the block is, called by what it is, and «حذف نهائي» removes the block, its place in the order and its saved edits as ONE undo step, after
   which «حفظ» makes it final. An element of the platform page itself can only be restored. */

const STYLE = { align: 'center', size: 'md' };
const BANNER = { id: 'x-ban01', type: 'banner', title: { ar: 'عروض الشتاء', en: '' }, subtitle: { ar: '', en: '' }, style: STYLE };
const OTHER = { id: 'x-ban02', type: 'banner', title: { ar: 'بانر تاني', en: '' }, subtitle: { ar: '', en: '' }, style: STYLE };
const PIC = { id: 'x-pic01', type: 'image', src: '/assets/loop.png', alt: { ar: '', en: '' }, style: STYLE };

async function withArchived(blocks) {
  const b = await editBrowser();
  for (const block of blocks) {
    await b.mode.execute('archive.restore', { elementId: block.id, payload: { format: 'elan-element-v1', element: block } });
    // the block is on the page now; delete it the way the owner does (into the archive)
    await b.mode.execute('element.archive', { elementId: block.id });
  }
  return b;
}
const ids = (b) => plain(b.mode.state().design.blocks).map((x) => x.id);

test('«حذف نهائي» removes an archived block of his own: the block, its place in the order and its saved edits', async () => {
  const b = await withArchived([BANNER, OTHER]);
  assert.deepEqual(ids(b), ['x-ban01', 'x-ban02']);
  assert.ok(plain(b.mode.state().design.edits.all['x-ban01']).archived, 'it was archived first');
  await b.mode.execute('archive.purge', { elementId: 'x-ban01' });
  const design = plain(b.mode.state().design);
  assert.deepEqual(design.blocks.map((x) => x.id), ['x-ban02'], 'the block is gone and the other stays');
  assert.ok(!(design.order || []).includes('x-ban01'), 'and so is its place in the order');
  assert.ok(!design.edits.all['x-ban01'], 'and so is everything saved for it: no stray «archived» entry is left behind');
  assert.ok(design.edits.all['x-ban02'].archived, 'the other archived element is untouched');
  assert.ok(!b.mode.state().archive.some((x) => x.id === 'x-ban01'), 'the archive list no longer holds it');
  assert.ok(b.mode.state().dirty, 'it counts as an unsaved change until «حفظ»');
  assert.doesNotMatch(JSON.stringify(design), /x-ban01/, 'nothing of it reaches the design that is saved');
});

test('a permanent delete is one undo step, and undo brings the archived block back', async () => {
  const b = await withArchived([BANNER]);
  await b.mode.execute('archive.purge', { elementId: 'x-ban01' });
  assert.deepEqual(ids(b), []);
  assert.equal((await b.mode.execute('history.undo')).ok, true);
  assert.deepEqual(ids(b), ['x-ban01'], 'one undo is enough');
  assert.ok(plain(b.mode.state().design.edits.all['x-ban01']).archived, 'and it is archived again, as it was');
});

test('only an archived block of his own can be deleted for good: not a platform element, not a live block, not a stranger', async () => {
  const b = await withArchived([BANNER]);
  await b.mode.execute('archive.restore', { elementId: PIC.id, payload: { format: 'elan-element-v1', element: PIC } });   // a live block (not archived)
  for (const [id, why] of [['hero', 'the hero is the platform page'], ['footer:logo', 'a platform element has no block to remove'], ['sec:offers:title', 'a platform section'],
    ['x-pic01', 'a block that is on the page, not in the archive'], ['x-nothere', 'an id that is nowhere'], ['', 'no id'], ['x-../etc', 'a malformed id']]) {
    await assert.rejects(() => b.mode.execute('archive.purge', { elementId: id }), why);
  }
  assert.deepEqual(ids(b), ['x-ban01', 'x-pic01'], 'nothing was removed by the refusals');
});

/* An editor that starts from a design the test gives it (editBrowser() always starts from an empty one). */
async function editWith(design) {
  const b = designBrowser(); let bridge;
  b.window.ElanHostBridge = { install(options) { bridge = options; return { dirty() {}, selection() {}, context() {}, revision() {} }; } };
  b.context.fetch = async (url) => {
    if (url === '/api/editor?action=state') return { ok: true, json: async () => ({ ok: true, design, revision: 'initial' }) };
    if (url === '/api/editor-session') return { ok: true };
    throw new Error('Unexpected network in editor test: ' + url);
  };
  b.run(read('edit-mode.js')); await bridge.getState(); b.mode = b.window.ElanEditMode; return b;
}

test('the others of the deleted block\'s row stay together, and a block on an inner page goes the same way', async () => {
  const b = await editWith({ version: 1, blocks: [BANNER, OTHER, PIC], order: ['x-ban01', 'x-ban02', 'x-pic01'],
    pages: { 'prod:abc': { blocks: [{ ...OTHER, id: 'x-pg01' }], cardOrder: { cards: ['x-pg01', 'a'] }, edits: { all: { 'x-pg01': { archived: true } } } } },
    edits: { all: { 'x-ban01': { archived: true }, 'x-ban02': { beside: 'x-ban01' }, 'x-pic01': { beside: 'x-ban01' } } } });
  assert.deepEqual(ids(b), ['x-ban01', 'x-ban02', 'x-pic01'], 'the design loaded');
  await b.mode.execute('archive.purge', { elementId: 'x-ban01' });
  const design = plain(b.mode.state().design), after = design.edits.all;
  assert.ok(!after['x-ban01']);
  assert.equal(after['x-ban02'] && after['x-ban02'].beside, undefined, 'the first of the others becomes the head of the row');
  assert.equal(after['x-pic01'].beside, 'x-ban02', 'and the second is beside it: they are still in one row');
  assert.deepEqual(design.order, ['x-ban02', 'x-pic01']);
  await b.mode.execute('archive.purge', { elementId: 'x-pg01' });
  const page = plain(b.mode.state().design).pages['prod:abc'];
  assert.deepEqual(page.blocks, [], 'the block of an inner page is removed from that page');
  assert.deepEqual(page.cardOrder.cards, ['a'], 'and so is its place in that page\'s card order, the others keep theirs');
  assert.ok(!page.edits, 'and what was saved for it');
});

/* ---------- the library window: where an archived element of his own is listed, and what it is called ---------- */

const source = fs.readFileSync(path.join(__dirname, '..', 'editor', 'editor-live-library.js'), 'utf8');
function modelWith(origin) {
  const win = {};
  vm.runInContext(source, vm.createContext({ window: win, File, atob, console, URL, location: { href: origin + '/editor', origin } }));
  return win.ElanLibraryModel;
}
const model = modelWith('https://elan.example');

test('an archived block of his own is placed by what it is, never under «أخرى»', () => {
  const c = model.categoryOfBlock;
  assert.equal(c({ type: 'banner' }), 'banner');
  assert.equal(c({ type: 'text' }), 'text');
  assert.equal(c({ type: 'image', src: '/a/b.webp' }), 'image');
  assert.equal(c({ type: 'image', src: '/a/b.mp4' }), 'video');
  assert.equal(c({ type: 'image', src: 'https://x.supabase.co/storage/v1/object/public/site-media/a.webm?x=1' }), 'video');
  assert.equal(c({ type: 'smart', kind: 'section' }), 'section');
  assert.equal(c({ type: 'smart', kind: 'perfume' }), 'perfume');
  assert.equal(c({ type: 'smart', kind: 'perfumes' }), 'perfume', 'a perfume-cards block is a perfume card');
  assert.equal(c({ type: 'smart' }), 'section', 'an old strip of perfumes is a section');
  assert.equal(c(null), '');
  assert.equal(model.categoryKey('perfumes'), 'perfume');
});

test('collect() lists the library\'s archive by block kind, with readable names, numbering and a delete only for his own', () => {
  const design = { blocks: [
    { id: 'x-b1', type: 'banner', title: { ar: 'عروض الشتاء' } }, { id: 'x-b2', type: 'banner', title: {} },
    { id: 'x-i1', type: 'image', src: '/assets/p.png', alt: {} }, { id: 'x-v1', type: 'image', src: '/assets/p.mp4', alt: {} },
    { id: 'x-s1', type: 'smart', kind: 'section' }, { id: 'x-s2', type: 'smart', kind: 'section' }, { id: 'x-s3', type: 'smart', kind: 'section' },
    { id: 'x-p1', type: 'smart', kind: 'perfume' }, { id: 'x-t1', type: 'text', text: { ar: 'نص طويل جدا جدا جدا جدا جدا جدا جدا جدا جدا' } }],
  pages: { 'prod:abc': { blocks: [{ id: 'x-pg1', type: 'banner', title: { ar: 'بانر صفحة' } }] } } };
  const archive = ['x-b1', 'x-b2', 'x-i1', 'x-v1', 'x-s1', 'x-s2', 'x-s3', 'x-p1', 'x-t1', 'x-pg1', 'hero', 'footer:logo', 'brand:armaf']
    .map((id) => ({ id, name: id }));
  const out = plain(model.collect({ archive, design }, null).archive);
  const by = Object.fromEntries(out.map((e) => [e.restore.elementId, e]));
  assert.deepEqual(['x-b1', 'x-b2', 'x-pg1'].map((id) => by[id].section), ['banner', 'banner', 'banner'], 'a block on an inner page is found too');
  assert.equal(by['x-i1'].section, 'image'); assert.equal(by['x-v1'].section, 'video');
  assert.deepEqual(['x-s1', 'x-s2', 'x-s3'].map((id) => by[id].section), ['section', 'section', 'section']);
  assert.equal(by['x-p1'].section, 'perfume');
  assert.equal(by['x-t1'].section, 'text');
  assert.equal(out.filter((e) => e.section === 'other').length, 1, 'only the platform\'s footer logo is left under «أخرى»: ' + JSON.stringify(out.map((e) => [e.name, e.section])));
  assert.equal(by['footer:logo'].section, 'other');
  assert.equal(by.hero.section, 'hero'); assert.equal(by['brand:armaf'].section, 'brand');
  assert.equal(by['x-b1'].name, 'عروض الشتاء', 'a banner is called by its title');
  assert.equal(by['x-b2'].name, 'بانر', 'or «بانر» when it has none');
  assert.deepEqual(['x-s1', 'x-s2', 'x-s3'].map((id) => by[id].name), ['كارت سيكشن 1', 'كارت سيكشن 2', 'كارت سيكشن 3'], 'identical names are numbered so each can be told apart');
  assert.equal(by['x-p1'].name, 'كارت عطر');
  assert.equal(by['x-t1'].name.length, 35, 'a text is called by its first words');
  assert.equal(by['x-i1'].name, 'صورة'); assert.equal(by['x-v1'].name, 'فيديو');
  assert.equal(by['x-i1'].src, '/assets/p.png', 'a picture shows a small preview'); assert.equal(by['x-v1'].src, undefined, 'a video has none');
  for (const id of ['x-b1', 'x-s1', 'x-pg1', 'x-i1']) assert.equal(by[id].purge, true, id + ' can be deleted for good');
  for (const id of ['hero', 'footer:logo', 'brand:armaf']) assert.notEqual(by[id].purge, true, id + ' belongs to the platform page: restore only');
});

test('a name the page already knows is kept as it is', () => {
  const out = plain(model.collect({ archive: [{ id: 'x-b1', name: 'بانر العيد' }], design: { blocks: [{ id: 'x-b1', type: 'banner', title: { ar: 'غيره' } }] } }, null).archive);
  assert.equal(out[0].name, 'بانر العيد');
  assert.equal(out[0].section, 'banner');
});

test('the window\'s «حذف نهائي» for his own element asks first, then deletes through the editor, and for a platform element stays off', () => {
  assert.match(source, /entry\.purge \? onPurge\(entry\) : onDelete\(entry\)/);
  assert.match(source, /bridge\.request\('archive\.purge', \{ elementId: entry\.restore\.elementId \}\)/);
  assert.match(source, /window\.confirm\('حذف هذا العنصر نهائيًا من الأرشيف ومن التصميم/, 'the owner confirms first');
  assert.match(source, /عنصر أصلي من المنصة: يمكن استرجاعه فقط، ولا يُحذف نهائيًا\./, 'and a platform element says why it only restores');
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'elan-host-bridge.js'), 'utf8');
  assert.match(bridge, /'archive\.restore','archive\.purge'/, 'the page accepts the action from the editor');
});
