const test = require('node:test');
const assert = require('node:assert/strict');
const ED = require('../design-schema.js');
const G = require('../editor/editor-geometry.js');
const panel = require('../editor/editor-live-create.js');
const { designBrowser, plain, read } = require('./browser-fixture');

/* «إنشاء كارت عطر» (owner, 2026-12-05): a NEW tool whose panel picks perfumes from the filters and lays them out as the platform's own perfume cards, as rows with N cards each, one row,
   or a horizontal strip with N cards showing. The old single-perfume tool is now «إنشاء إعلان عطر» and works as before. */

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
const make = async (b, extra) => plain(await b.mode.execute('element.create', Object.assign({ kind: 'smart', ref: 'x-pc1', semanticKind: 'perfumes' }, extra || {})));
const pick = (n) => Array.from({ length: n }, (_, i) => ({ productId: 'p' + i, productSizeId: 's' + i, name: 'عطر ' + (i + 1), sizeLabel: '50 مل' }));

test('the menu has the two tools: «إنشاء إعلان عطر» (the old one, same id) and the new «إنشاء كارت عطر»', async () => {
  const b = await editor();
  const label = (id) => plain(b.tools.list().find((t) => t.id === id)).label;
  assert.equal(label('create_perfume'), 'إنشاء إعلان عطر');
  assert.equal(label('create_perfumes'), 'إنشاء كارت عطر');
  const labels = plain(b.tools.menu(null).map((t) => t.label));
  assert.ok(labels.indexOf('إنشاء إعلان عطر') !== -1 && labels.indexOf('إنشاء كارت عطر') === labels.indexOf('إنشاء إعلان عطر') + 1, 'the new tool follows the old one in the menu');
  assert.equal(plain(b.tools.list().find((t) => t.id === 'create_perfumes')).ui, 'create', 'its click opens a panel in the editor window');
});

test('a perfume-cards block keeps the way the owner chose to lay the perfumes out, and the editor saves a valid design', async () => {
  const b = await editor();
  const strip = await make(b, { layout: 'strip', per: 3 });
  const blk = design(b).blocks.find((x) => x.id === strip.elementId);
  assert.equal(blk.type, 'smart'); assert.equal(blk.kind, 'perfumes'); assert.equal(blk.layout, 'strip'); assert.equal(blk.per, 3); assert.equal(blk.ref, 'x-pc1');
  assert.equal(blk.group, undefined, 'one block, no group');
  assert.equal(ED.normalize(design(b), { strict: true }).ok, true);
  const dflt = await make(b, { ref: 'x-pc2' });
  const d = design(b).blocks.find((x) => x.id === dflt.elementId);
  assert.equal(d.layout, 'rows'); assert.equal(d.per, 2, 'no choice sent: rows of two, the default');
  const row = await make(b, { ref: 'x-pc3', layout: 'row' });
  assert.equal(design(b).blocks.find((x) => x.id === row.elementId).layout, 'row');
});

test('a layout or a number the design does not know is refused before anything is made', async () => {
  const b = await editor();
  const before = JSON.stringify(design(b));
  await assert.rejects(() => make(b, { layout: 'columns', per: 2 }));
  await assert.rejects(() => make(b, { layout: 'rows', per: 21 }), 'the most on a line is 20 (it was 6 before 7 Dec 2026)');
  await assert.rejects(() => make(b, { layout: 'rows', per: 0 }));
  assert.equal(JSON.stringify(design(b)), before);
});

test('«تعديل المحتوى» on it changes only the layout (one undo step), refuses another kind of block, and the block has no size or picture menu of its own', async () => {
  const b = await editor();
  const made = await make(b, { layout: 'rows', per: 2 });
  const sec = plain(await b.mode.execute('element.create', { kind: 'smart', ref: 'x-s1', semanticKind: 'section' }));
  const before = JSON.stringify(design(b));
  await b.mode.execute('perfumes.layout', { id: made.elementId, layout: 'strip', per: 4 });
  const blk = () => design(b).blocks.find((x) => x.id === made.elementId);
  assert.equal(blk().layout, 'strip'); assert.equal(blk().per, 4);
  await b.mode.execute('history.undo', {});
  assert.equal(JSON.stringify(design(b)), before, 'a single undo brings the old layout back');
  await assert.rejects(() => b.mode.execute('perfumes.layout', { id: made.elementId, layout: 'wall', per: 2 }));
  await assert.rejects(() => b.mode.execute('perfumes.layout', { id: sec.elementId, layout: 'strip', per: 2 }), /مش كارت عطر/);
  /* what the menu is told about the selected block (the page's elements are not drawn in this fixture): info() builds sectionCard from the block itself */
  assert.match(read('edit-mode.js'), /sectionCard: blk && \(isMediaCard\(blk\) \|\| isPerfumesCard\(blk\)\) \? \{ ref: blk\.ref, kind: blk\.kind, id: blk\.id, layout: blk\.layout, per: blk\.per, title: blk\.title \|\| null, group: groupInfo\(blk\) \} : null/);
  const info = { id: made.elementId, kind: 'block', type: 'smart', isBlock: true, sectionCard: { ref: 'x-pc1', kind: 'perfumes', id: made.elementId, layout: 'rows', per: 2 } };
  const ids = plain(b.tools.menu(info).map((t) => t.id));
  assert.ok(ids.includes('edit_content'), '«تعديل المحتوى» is in its menu');
  assert.ok(!ids.includes('size_preset'), 'its size is the platform\'s card size: a fixed height would clip the cards');
});

test('the panel: its perfumes are the ones picked, named after the first, kept by hand with no filters and no timer', () => {
  const body = panel.cardBody({ picks: pick(3), filters: { brand: 'x' }, labels: { brand: 'ديور' }, mode: 'automatic', timer: { enabled: true, timing: 'duration', count: '2', unit: 'hours' } }, false, true);
  assert.equal(body.purpose, 'perfumes'); assert.equal(body.selection_mode, 'manual');
  assert.equal(body.name, 'عطر 1 و2 كمان');
  assert.deepEqual(body.filters, {}); assert.deepEqual(body.timer, { mode: 'none' });
  assert.deepEqual(body.product_size_ids, ['s0', 's1', 's2']);
  assert.equal(panel.cardBody({ picks: pick(1) }, false, true).name, 'عطر 1');
  assert.throws(() => panel.cardBody({ picks: [] }, false, true), /عطرًا واحدًا/);
});

test('the panel: the number on a line stays between 1 and 20 (owner, 7 Dec: it was 6), an unknown layout falls back to rows', () => {
  assert.equal(panel.PER_MAX, 20);
  assert.deepEqual(panel.displayChoice('strip', 3), { layout: 'strip', per: 3 });
  assert.deepEqual(panel.displayChoice('nope', 99), { layout: 'rows', per: 20 });
  assert.deepEqual(panel.displayChoice('strip', 12), { layout: 'strip', per: 12 }, '12 in a strip is fine now');
  assert.deepEqual(panel.displayChoice('row', 0), { layout: 'row', per: 1 });
  assert.equal(ED.PERFUMES_PER_MAX, panel.PER_MAX, 'the panel and the design keep the same limit');
  assert.ok(panel.PICKS_MAX >= 12);
});

test('the panel source: a display box with the three ways, the number and the count of picks; no size field, no name, no timer; edits go through section.update and perfumes.layout', () => {
  const src = read('editor/editor-live-create.js');
  for (const text of ['طريقة عرض العطور', "option('rows', 'صفوف')", "option('row', 'صف واحد')", "option('strip', 'شريط أفقي قابل للتمرير')", 'عدد العطور في كل صف', 'عدد العطور الظاهرة في الشريط', 'عدد العطور المختارة: ', 'إنشاء كارت عطر', 'تعديل محتوى كارت العطر', 'تم إنشاء كارت العطر.']) assert.ok(src.includes(text), text);
  assert.match(src, /var field = !editing && !many && ratios/, 'the cards keep the platform\'s own size: no size field');
  assert.match(src, /if \(many\) timerBox\.style\.display = 'none'/);
  assert.match(src, /showInPage\('perfumes\.layout', \{ id: edit\.id, layout: shown\.layout, per: shown\.per, title: shown\.title \}\)/);
  assert.match(src, /commit\(kind, bodies\[0\], at, field && field\.get\(\), shown\)/, 'the layout travels with element.create');
  assert.match(src, /card\.kind === 'perfumes' \? 'perfumes'/, '«تعديل المحتوى» opens the same panel for it');
});

test('the page accepts the layout action from the editor window (the bridge keeps a list of actions)', () => {
  assert.match(read('elan-host-bridge.js'), /'group\.create','group\.update','perfumes\.layout','section\.refresh'/);
});

/* «بطاقات زجاجية على خلفية صورة» (`glass`, owner 2026-12-15, from the layouts of another store; only the idea of the layout is taken): the perfumes on frosted cards over a picture or a video
   the owner puts behind them. It is a fourth way to lay the picked perfumes out; the picture goes in and out through the card's menu exactly like a banner's. */
test('the schema knows the glass layout, takes a picture or a video behind the cards, and still refuses a layout it does not know or a file from another host', () => {
  assert.deepEqual(ED.PERFUMES_LAYOUTS, ['row', 'rows', 'strip', 'glass']);
  const base = { id: 'x-gl', type: 'smart', ref: 'x-pc1', kind: 'perfumes', layout: 'glass', per: 3 };
  const ok = (extra) => ED.normalize({ version: 1, blocks: [Object.assign({}, base, extra)], order: ['x-gl'] }, { strict: true });
  assert.equal(ok({}).ok, true, 'glass without a picture is fine (the card then has its plain light base)');
  const withPic = ok({ image: '/assets/hero-poster.jpg' });
  assert.equal(withPic.ok, true); assert.equal(plain(withPic.design).blocks[0].image, '/assets/hero-poster.jpg');
  const withVideo = ok({ video: '/assets/hero.mp4' });
  assert.equal(withVideo.ok, true); assert.equal(plain(withVideo.design).blocks[0].video, '/assets/hero.mp4');
  assert.equal(ok({ image: 'https://elsewhere.example/p.jpg' }).ok, false, 'a picture from another host is refused');
  assert.equal(ok({ video: '/assets/clip.mov' }).ok, false, 'a video that is not mp4 or webm is refused');
  assert.equal(ok({ layout: 'columns' }).ok, false, 'a layout the design does not know is still refused');
});

test('«إنشاء كارت عطر» can make the glass layout, «تعديل المحتوى» can switch to it and back (one undo step each), and the other layouts keep their old behaviour', async () => {
  const b = await editor();
  const made = await make(b, { layout: 'glass', per: 3 });
  const blk = () => design(b).blocks.find((x) => x.id === made.elementId);
  assert.equal(blk().layout, 'glass'); assert.equal(blk().per, 3);
  assert.equal(ED.normalize(design(b), { strict: true }).ok, true, 'the editor saves a valid design');
  const other = await make(b, { ref: 'x-pc2', layout: 'rows', per: 2 });
  const before = JSON.stringify(design(b));
  await b.mode.execute('perfumes.layout', { id: other.elementId, layout: 'glass', per: 4 });
  const sw = design(b).blocks.find((x) => x.id === other.elementId);
  assert.equal(sw.layout, 'glass'); assert.equal(sw.per, 4);
  await b.mode.execute('history.undo', {});
  assert.equal(JSON.stringify(design(b)), before, 'one undo brings the old layout back');
  await assert.rejects(() => b.mode.execute('perfumes.layout', { id: other.elementId, layout: 'glassy', per: 2 }), /غير صالحة/);
});

test('the panel offers «بطاقات زجاجية على خلفية صورة» and says where the picture comes from; the layout list is the design\'s own', () => {
  const src = read('editor/editor-live-create.js');
  assert.ok(src.includes("option('glass', 'بطاقات زجاجية على خلفية صورة')"), 'the option is in «طريقة عرض العطور» between the strip and nothing else');
  assert.ok(src.includes('GLASS_HELP'), 'the panel says the picture is put on after the card is made, from the mouse menu');
  assert.deepEqual(panel.displayChoice('glass', 3), { layout: 'glass', per: 3 });
  assert.deepEqual(panel.displayChoice('glass', 99), { layout: 'glass', per: 20 });
  assert.match(read('edit-mode.js'), /b\.kind === 'perfumes' && b\.layout === 'glass'/, 'only the glass layout counts as a card with a picture of its own');
});

/* a title of the owner's over the photo of the glass cards (27 Dec 2026, from his screenshots: «4 عطور بسعر 1»): a banner's own `{ ar, en }`, kept only by the glass layout (the one that has a photo to put it on),
   made with the card, edited and cleared from «تعديل المحتوى» in one undo step, and written as text (never as html) */
test('the glass layout takes a title over its photo, and no other layout keeps one', () => {
  const base = { id: 'x-gl', type: 'smart', ref: 'x-pc1', kind: 'perfumes', per: 3 };
  const run = (extra) => ED.normalize({ version: 1, blocks: [Object.assign({}, base, extra)], order: ['x-gl'] }, { strict: true });
  const g = run({ layout: 'glass', title: { ar: '  ٤ عطور بسعر ١  ', en: '4 perfumes for 1' } });
  assert.equal(g.ok, true); assert.deepEqual(plain(g.design).blocks[0].title, { ar: '٤ عطور بسعر ١', en: '4 perfumes for 1' }, 'trimmed, in both languages');
  assert.equal(plain(run({ layout: 'glass' }).design).blocks[0].title, undefined, 'no title is no title');
  assert.equal(plain(run({ layout: 'glass', title: { ar: '   ' } }).design).blocks[0].title, undefined, 'blank words are none');
  assert.equal(plain(run({ layout: 'strip', title: { ar: 'مش هيظهر' } }).design).blocks[0].title, undefined, 'a strip has no photo to put a title on');
  assert.equal(plain(run({ layout: 'glass', title: { ar: 'س'.repeat(400) } }).design).blocks[0].title.ar.length, 160, 'a title is a line, not a page');
  assert.equal(plain(run({ layout: 'glass', title: '<img src=x onerror=alert(1)>' }).design).blocks[0].title, undefined, 'only the { ar, en } shape is taken');
});

test('«إنشاء كارت عطر» makes a glass block with a title, «تعديل المحتوى» changes and clears it in one undo step, and the panel carries the field', async () => {
  const b = await editor();
  const made = await make(b, { layout: 'glass', per: 2, title: { ar: 'شتاء إيلان' } });
  const blk = () => design(b).blocks.find((x) => x.id === made.elementId);
  assert.deepEqual(plain(blk().title), { ar: 'شتاء إيلان' }); assert.equal(ED.normalize(design(b), { strict: true }).ok, true);
  const before = JSON.stringify(design(b));
  await b.mode.execute('perfumes.layout', { id: made.elementId, layout: 'glass', per: 2, title: { ar: 'عنوان جديد' } });
  assert.deepEqual(plain(blk().title), { ar: 'عنوان جديد' });
  await b.mode.execute('history.undo', {});
  assert.equal(JSON.stringify(design(b)), before, 'one undo brings the old title back');
  await b.mode.execute('perfumes.layout', { id: made.elementId, layout: 'glass', per: 2 });
  assert.deepEqual(plain(blk().title), { ar: 'شتاء إيلان' }, 'a caller that says nothing about the title leaves it');
  await b.mode.execute('perfumes.layout', { id: made.elementId, layout: 'glass', per: 2, title: { ar: '' } });
  assert.equal(blk().title, undefined, 'empty words clear it');
  await b.mode.execute('perfumes.layout', { id: made.elementId, layout: 'glass', per: 2, title: { ar: 'يرجع' } });
  await b.mode.execute('perfumes.layout', { id: made.elementId, layout: 'strip', per: 2 });
  assert.equal(blk().title, undefined, 'leaving the glass layout leaves its title');
  assert.deepEqual(panel.displayChoice('glass', 3, ' ٤ بسعر ١ '), { layout: 'glass', per: 3, title: { ar: '٤ بسعر ١' } });
  assert.deepEqual(panel.displayChoice('glass', 3, ''), { layout: 'glass', per: 3, title: { ar: '' } }, 'an empty box says "clear it"');
  assert.deepEqual(panel.displayChoice('strip', 3, 'x'), { layout: 'strip', per: 3 }, 'a strip has no title');
  const src = read('editor/editor-live-create.js');
  assert.ok(src.includes("'aria-label': 'عنوان فوق الصورة'") && src.includes("titleLabel.hidden = how !== 'glass'"), 'the field is in the panel and only for the glass layout');
  assert.match(src, /titleLabel = h\('label', \{ hidden: true \}/);
  assert.match(read('edit-mode.js'), /title: blk\.title \|\| null/, '«تعديل المحتوى» opens the card with its title');
});
