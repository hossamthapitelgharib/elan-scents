'use strict';
/* The editor's creation panels and library window, in a real Chromium, against the owner's ORIGINAL editor file.
   tests/fixtures/elan-original-panels-golden.json holds what the original file draws for each panel (scripts/capture-original-panels.js
   writes it); here the live editor opens the same panels with the same lists and every drawn element must sit in the same place
   with the same type, colours, spacing and borders (the owner asked for the original's colours too, 2026-11-02). */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');
const F = require('./panel-fidelity.js');
const golden = require('../fixtures/elan-original-panels-golden.json');

const pw = H.loadPlaywright();
const WINDOW = { width: 1366, height: 860 };            // what the original was captured in
const REVISION = 'a'.repeat(64);

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

/* The editor, with /api/editor-data answered from the same lists the original panels were given. */
async function openEditor(size, cloud) {
  const { context, problems } = await H.openContext(browser, server, size || WINDOW);
  const calls = [], deleted = [], uploads = [], saves = [];
  const lib = cloud || { media: [], archive: [], savedElements: [] };
  await context.route('**/api/editor-data*', async (route) => {
    const request = route.request(); let body = {};
    try { body = JSON.parse(request.postData() || '{}'); } catch (_) { body = {}; }
    const action = body.action || new URL(request.url()).searchParams.get('action');
    calls.push(action);
    const json = (o) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
    if (action === 'options') return json({ ok: true, options: F.OPTIONS });
    if (action === 'perfumes') return json({ ok: true, rows: lib.perfumes || F.PERFUMES });
    if (action === 'library' && lib.fail) return json({ ok: false, error: 'سابابيس لا يردّ' });
    if (action === 'library') return json({ ok: true, library: { media: lib.media, archive: lib.archive, savedElements: lib.savedElements, revision: REVISION } });
    if (lib.bodies) lib.bodies.push({ action, body });
    if (action === 'section.create' && lib.createOk) return json({ ok: true, ref: body.section && body.section.element_id });
    if (action === 'section.get' && lib.sectionGet) return json({ ok: true, section: lib.sectionGet });
    if (action === 'section.update' && lib.updateOk) return json({ ok: true, ref: body.ref });
    if (action === 'library.delete') {
      deleted.push({ kind: body.kind, id: body.id });
      const list = { archive: 'archive', saved: 'savedElements', media: 'media' }[body.kind];
      lib[list] = lib[list].filter((x) => x.id !== body.id);
      return json({ ok: true, kind: body.kind, id: body.id, file: body.kind === 'media' ? 'removed' : 'none', keptBecause: [], revision: REVISION });
    }
    if (action === 'library.save') {
      saves.push(body.library);
      (body.library.savedElements || []).forEach((row) => lib.savedElements.push(Object.assign({ id: '00000000-0000-4000-8000-00000000ff0' + lib.savedElements.length }, row)));
      return json({ ok: true, revision: REVISION });
    }
    return json({ ok: false, error: 'not_expected_in_this_test' });
  });
  await context.route('**/api/editor-upload', async (route) => {
    const request = route.request();
    uploads.push({ folder: request.headers()['x-media-category'] || null, type: request.headers()['content-type'] });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, url: 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/aaaaaaaaaaaaaaaaaaaa.png' }) });
  });
  await context.route('**/api/editor-media*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, items: F.MEDIA.map((m) => ({ kind: m.kind, url: m.url, title: m.title })) }) }));
  await H.loginAsOwner(context, server);
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/editor', { waitUntil: 'load' });
  let frame = null;
  for (let i = 0; i < 80 && !frame; i++) {
    frame = page.frames().find((f) => f.url().includes('elan_editor=1')) || null;
    if (frame && !(await frame.evaluate(() => !!(window.ElanEditMode && document.getElementById('hero'))).catch(() => false))) frame = null;
    if (!frame) await page.waitForTimeout(250);
  }
  assert.ok(frame, 'the platform loaded inside the editor');
  await H.quiet(page, frame);
  /* the perfume-card blocks that were already in the saved design when the editor opened (the owner adds his own from the editor and saves them to design/home.json): the tests count only what they make themselves */
  await frame.evaluate(() => { window.__basePerfumeIds = window.ElanEditMode.state().design.blocks.filter((b) => b.kind === 'perfumes').map((b) => b.id); });
  return { context, page, frame, errors, problems, calls, deleted, uploads, saves, lib };
}

/* Right click inside a section of the platform and read the tools menu. */
async function openMenu(page, frame) {
  const target = await frame.evaluate(() => {
    const e = window.ElanDesignLayer.elements().find((x) => x.kind === 'section' && x.id.startsWith('sec:') && x.el.getBoundingClientRect().height > 80);
    const top = e.el.getBoundingClientRect().top;
    document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo({ top: Math.max(0, scrollY + top - 120), behavior: 'instant' });
    const r = e.el.getBoundingClientRect(); return { x: r.left + 30, y: r.top + 30 };
  });
  await page.waitForTimeout(300);
  const box = await page.locator('iframe').first().boundingBox();
  const k = box.width / 390;
  await page.mouse.click(box.x + target.x * k, box.y + target.y * k, { button: 'right' });
  await page.waitForTimeout(400);
}
async function chooseTool(page, frame, re) {
  await openMenu(page, frame);
  const labels = await page.evaluate(() => Array.from(document.getElementById('menu').children).map((b) => b.textContent));
  const at = labels.findIndex((t) => re.test(t));
  assert.ok(at >= 0, 'the menu has ' + re + ': ' + labels.join(' | '));
  await page.locator('#menu > *').nth(at).click();
  await page.waitForTimeout(900);
  /* a text asks for its dimensions in a window of its own: Enter takes the first choice, "automatic" (the panels carry the field inside them) */
  if (await page.locator('#elanSizeDlg').count()) { await page.keyboard.press('Enter'); await page.waitForTimeout(900); }
}
const closeDialogs = (page) => page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
/* the «أبعاد السيكشن / البانر / الصورة…» field is the owner's addition (2026-11-10) and is not in the original panels: they are measured without it (it has its own tests below);
   the same for «عدد الكروت وطريقة عرضها» and the card stepper of the section panel (owner, 2026-11-30: .groupField) */
const shape = async (page, selector) => {
  await page.evaluate((sel) => document.querySelectorAll(sel + ' .ratioField, ' + sel + ' .groupField').forEach((n) => n.remove()), selector);
  return page.evaluate(F.describePanel, { selector, props: F.PROPS });
};
const isAi = (e) => /الذكاء الاصطناعي/.test(e.text);
/* The original's row under the library window's «إغلاق» (load from the cloud, sync, the AI button and the connection line) was removed
   on the owner's order: none of it did anything the window does not already do by itself. */
const libraryFiller = (name) => {
  const rows = golden.panels[name], close = rows.findIndex((e) => e.tag === 'button' && e.text === 'إغلاق');
  assert.ok(close > 0, name + ': the original has a close button');
  /* the hint under the upload button (limits, where files go) is gone too: a too-big file is refused with its own limit, and the line after an upload says where it went */
  return (e) => rows.indexOf(e) > close ? 'tail' : e.tag === 'small' ? 'stack' : isAi(e);
};
const isAiStacked = (e) => isAi(e) ? 'stack' : false;      // in the source dialog the AI choice is one of a stack of buttons
function same(live, name, drop, looseText) {
  assert.ok(live, name + ' is open');
  const problems = F.compare(live, golden.panels[name], { x: 4, w: 4, y: 2, h: 2 }, drop, looseText);
  assert.deepEqual(problems.slice(0, 12), [], name + ' differs from the original in ' + problems.length + ' places');
}

test('section panel: the same as the original (manual, automatic, with the timer)', async () => {
  const { context, page, frame, errors } = await openEditor();
  try {
    await chooseTool(page, frame, /إنشاء سيكشن/);
    const host = await page.evaluate(() => ({ inHost: !!document.querySelector('dialog.sectionPanelClean[open]'), inFrame: !!document.querySelector('iframe') }));
    assert.ok(host.inHost, 'the panel is a dialog of the editor window itself, not of the platform inside it');
    await page.waitForTimeout(500);
    same(await shape(page, 'dialog.sectionPanelClean[open]'), 'section-manual');
    await page.evaluate(() => { const s = document.querySelector('dialog.sectionPanelClean fieldset select'); s.value = 'automatic'; s.dispatchEvent(new Event('change')); });
    await page.waitForTimeout(400);
    same(await shape(page, 'dialog.sectionPanelClean[open]'), 'section-automatic');
    await page.evaluate(() => { const c = document.querySelector('dialog.sectionPanelClean .toggle input'); c.checked = true; c.dispatchEvent(new Event('change')); });
    await page.waitForTimeout(300);
    same(await shape(page, 'dialog.sectionPanelClean[open]'), 'section-automatic-timer');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('text format panel (font, colour, size): the same as the original', async () => {
  const { context, page, frame } = await openEditor();
  try {
    await chooseTool(page, frame, /تنسيق النص/);
    assert.ok(await page.evaluate(() => !!document.querySelector('#format[open]')), 'the format panel is open in the editor window');
    /* the panel shows the chosen element's own values: give every control the value the original's panel had. Only the colour boxes
       are told (their chips redraw on that); the preview is then redrawn once, as the original does when it opens. */
    await page.evaluate((controls) => {
      Array.from(document.querySelectorAll('#format input, #format select')).forEach((input, i) => {
        const c = controls[i]; if (!c) return;
        if (c.type === 'checkbox') input.checked = c.checked; else input.value = c.value;
        if (c.type === 'color') { input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }
      });
      if (typeof updatePanelPreview === 'function') updatePanelPreview();
    }, golden.formatControls);
    await page.waitForTimeout(300);
    same(await shape(page, '#format[open]'), 'format', null, ['Élan Scents']);
  } finally { await context.close(); }
});

/* «إنشاء إعلان عطر» (once «إنشاء كارت عطر», owner 2026-11-28; renamed 2026-12-05): the owner picks ONE perfume by name from the filtered list and it becomes a card; the panel is no longer the original's (no «how to choose» menu, no several perfumes). */
test('perfume card panel: one perfume picked by name becomes one card (the block is a card of kind perfume, with that perfume alone, and no saved filters)', async () => {
  const { context, page, frame, errors } = await openEditor(null, { media: [], archive: [], savedElements: [], createOk: true });
  try {
    const sent = [];
    page.on('request', (r) => { if (r.url().includes('/api/editor-data')) { try { sent.push(JSON.parse(r.postData() || '{}')); } catch (_) { /* not json */ } } });
    await chooseTool(page, frame, /إنشاء إعلان عطر/);
    await page.waitForTimeout(600);
    const dlg = page.locator('dialog.sectionPanelClean[open]');
    assert.equal(await dlg.locator('fieldset select').first().isVisible(), false, 'no menu of how to choose: a perfume card is one perfume picked by hand');
    assert.equal(await dlg.locator('.sectionGrid').first().isVisible(), false, 'and no name or purpose box: the perfume gives the name');
    const rows = dlg.locator('[data-per-perfume]');
    assert.ok(await rows.count() >= 2, 'the filtered list shows the perfumes');
    await rows.nth(0).locator('button').click();
    assert.equal(await rows.nth(0).locator('button').textContent(), '✓ تم الاختيار');
    await rows.nth(1).locator('button').click();
    assert.equal(await dlg.locator('.chosenPerfume').count(), 1, 'choosing a second perfume replaces the first: one perfume only');
    assert.match(await dlg.locator('.chosenPerfume').first().textContent(), /عطر ثان/);
    assert.equal(await dlg.locator('button.primary', { hasText: 'حفظ إعلان العطر' }).count(), 1, 'the button says what it makes');
    const before = await frame.evaluate(() => window.ElanEditMode.state().design.blocks.length);
    await dlg.locator('button.primary', { hasText: 'حفظ إعلان العطر' }).click();
    await page.waitForTimeout(1200);
    const made = sent.filter((x) => x.action === 'section.create')[0];
    assert.ok(made, 'the perfume was sent to be created');
    assert.equal(made.section.selection_mode, 'manual');
    assert.deepEqual(made.section.product_size_ids, ['ps2'], 'that perfume alone');
    assert.equal(made.section.name, 'عطر ثان', 'the card carries the perfume\'s name');
    assert.deepEqual(made.section.filters, {}, 'the filters only helped to find the name');
    const block = await frame.evaluate(() => { const st = window.ElanEditMode.state(), b = st.design.blocks[st.design.blocks.length - 1]; return { n: st.design.blocks.length, type: b.type, kind: b.kind }; });
    assert.equal(block.n, before + 1); assert.equal(block.type, 'smart'); assert.equal(block.kind, 'perfume', 'a card of a perfume, not the perfumes dropped on the page');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('perfume card panel: saving with no perfume chosen asks for one', async () => {
  const { context, page, frame, errors } = await openEditor(null, { media: [], archive: [], savedElements: [], createOk: true });
  try {
    await chooseTool(page, frame, /إنشاء إعلان عطر/);
    await page.waitForTimeout(500);
    const dlg = page.locator('dialog.sectionPanelClean[open]');
    await dlg.locator('button.primary', { hasText: 'حفظ إعلان العطر' }).click();
    assert.match(await dlg.locator('[data-error]').textContent(), /اختر اسم عطر واحدًا/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('brand card panel: the same as the original', async () => {
  const { context, page, frame } = await openEditor();
  try {
    await chooseTool(page, frame, /إنشاء كارت براند/);
    same(await shape(page, 'dialog[open]'), 'brand');
  } finally { await context.close(); }
});

test('store card panel: the same as the original', async () => {
  const { context, page, frame } = await openEditor();
  try {
    await chooseTool(page, frame, /إنشاء كارت متجر/);
    same(await shape(page, 'dialog[open]'), 'store');
  } finally { await context.close(); }
});

test('the picture / video source dialog (banner and image creation): the same as the original, without the AI choice', async () => {
  const { context, page, frame, errors } = await openEditor();
  try {
    await chooseTool(page, frame, /إنشاء صورة أو فيديو/);
    await page.waitForSelector('#elanMediaDlg[open]');
    same(await shape(page, '#elanMediaDlg[open]'), 'media-source', isAiStacked);
    await page.locator('#elanMediaDlg button', { hasText: 'من مكتبة سابابيس' }).click(); await page.waitForTimeout(700);
    same(await shape(page, '#elanMediaDlg[open]'), 'media-library', isAiStacked);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('Enter confirms in the creation panels: the section panel (what is missing is told in the panel) and the name panels', async () => {
  const { context, page, frame, calls, errors } = await openEditor();
  try {
    await chooseTool(page, frame, /إنشاء سيكشن/);
    const name = page.locator('dialog.sectionPanelClean .sectionGrid input').nth(0), purpose = page.locator('dialog.sectionPanelClean .sectionGrid input').nth(1);
    await name.fill('عروض الأسبوع'); await name.press('Enter'); await page.waitForTimeout(300);
    const missing = await page.evaluate(() => (document.querySelector('dialog.sectionPanelClean [data-error]') || {}).textContent || '');
    assert.match(missing, /اكتب الاسم والغرض/, 'Enter with the purpose missing says so and creates nothing');
    assert.ok(!calls.includes('section.create'));
    await page.evaluate(() => { const s = document.querySelector('dialog.sectionPanelClean fieldset select'); s.value = 'automatic'; s.dispatchEvent(new Event('change')); });
    await purpose.fill('عروض'); await purpose.press('Enter'); await page.waitForTimeout(600);
    assert.ok(calls.includes('section.create'), 'with both filled, Enter sends the section to be created: ' + calls.join(','));
    await closeDialogs(page);
    await chooseTool(page, frame, /إنشاء كارت براند/);
    const brand = page.locator('dialog[open] input[type=text]').first();
    await brand.fill('شانيل'); await brand.press('Enter'); await page.waitForTimeout(600);
    assert.ok(calls.includes('catalog.create'), 'Enter in a name panel creates: ' + calls.join(','));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('on a phone the creation panels fit the window: nothing is cut sideways and every button can be reached (the size chooser is checked in editor-sizes.chromium.js)', async () => {
  const PHONE = { name: 'phone', width: 390, height: 844 };
  const { context, page, frame, errors } = await openEditor(PHONE);
  try {
    const fits = (selector) => page.evaluate((sel) => {
      const d = document.querySelector(sel); if (!d) return null;
      const r = d.getBoundingClientRect(), buttons = Array.from(d.querySelectorAll('button')).filter((b) => /حفظ|إنشاء|إلغاء/.test(b.textContent));
      d.scrollTop = d.scrollHeight;   // scrolled to the end, the last buttons must be inside the window
      const after = buttons.map((b) => { const q = b.getBoundingClientRect(); return q.top >= 0 && q.bottom <= innerHeight && q.left >= 0 && q.right <= innerWidth; });
      return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), w: innerWidth, h: innerHeight, sideways: d.scrollWidth > d.clientWidth + 1, reachable: after.length > 0 && after.every(Boolean) };
    }, selector);
    for (const [tool, selector] of [[/إنشاء سيكشن/, 'dialog.sectionPanelClean[open]'], [/إنشاء كارت براند/, 'dialog[open]'], [/إنشاء إعلان عطر/, 'dialog.sectionPanelClean[open]']]) {
      await chooseTool(page, frame, tool);
      const r = await fits(selector);
      assert.ok(r, 'the panel opened: ' + tool);
      assert.ok(r.left >= 0 && r.right <= r.w && r.top >= 0 && r.bottom <= r.h, tool + ' is inside the phone window: ' + JSON.stringify(r));
      assert.equal(r.sideways, false, tool + ' does not scroll sideways');
      assert.ok(r.reachable, tool + ': its buttons can be reached: ' + JSON.stringify(r));
      await closeDialogs(page);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('library window: the same layout as the original, with the cloud library behind it and nothing from the AI', async () => {
  const { context, page, calls, errors } = await openEditor();
  try {
    /* the original was captured on an empty page: this platform's own archived blocks would add an "others" folder */
    await page.evaluate(() => { const live = window.elanLiveEditorBridge, real = live.request; live.request = (action, payload) => action === 'page.getState' ? Promise.resolve({ archive: [], design: { blocks: [] }, selected: null }) : real.call(live, action, payload); });
    await page.click('#library'); await page.waitForTimeout(900);
    assert.ok(calls.includes('library'), 'the window reads the cloud library');
    same(await shape(page, '#libraryDialog'), 'library-archive-section', libraryFiller('library-archive-section'));
    await page.locator('#libraryDialog button', { hasText: 'الميديا والعناصر المحفوظة' }).first().click(); await page.waitForTimeout(250);
    await page.locator('#libraryDialog button', { hasText: 'صورة' }).first().click(); await page.waitForTimeout(250);
    same(await shape(page, '#libraryDialog'), 'library-saved-image', libraryFiller('library-saved-image'));
    const words = await page.evaluate(() => document.getElementById('libraryDialog').innerText);
    assert.ok(!/الذكاء الاصطناعي|AI/.test(words), 'no AI picture or video in the library window: ' + words);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* The original window gives every row a red «حذف نهائي» beside its action. The cloud library deletes the row in Supabase after a confirm. */
test('library window rows: each has a red «حذف نهائي» like the original, and it deletes just that cloud row after a confirm', async () => {
  const IMG = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/x.png';
  const ids = { a1: '00000000-0000-4000-8000-000000000001', a2: '00000000-0000-4000-8000-000000000002', s1: '00000000-0000-4000-8000-000000000003', m1: '00000000-0000-4000-8000-000000000004' };
  const cloud = {
    archive: [{ id: ids.a1, element_id: 'el1', kind: 'banner', name: 'بانر العروض', payload: { type: 'banner', text: 'عروض' } }, { id: ids.a2, element_id: 'el2', kind: 'banner', name: 'بانر ثان', payload: { type: 'banner', text: 'ثان' } }],
    savedElements: [{ id: ids.s1, name: 'عنوان محفوظ', kind: 'text', category: 'text', payload: { type: 'text', text: 'نص' } }],
    media: [{ id: ids.m1, name: 'صورة 1.png', src: IMG, type: 'image', category: 'image' }]
  };
  const { context, page, deleted, errors } = await openEditor(undefined, cloud);
  try {
    await page.evaluate(() => { const live = window.elanLiveEditorBridge, real = live.request; live.request = (action, payload) => action === 'page.getState' ? Promise.resolve({ archive: [{ id: 'page-only', name: 'عنصر على الصفحة فقط' }], design: { blocks: [] }, selected: null }) : real.call(live, action, payload); });
    await page.click('#library'); await page.waitForTimeout(900);
    const rows = () => page.evaluate(() => Array.from(document.querySelectorAll('#libraryDialog [data-lib-list] > div')).map((r) => {
      const b = Array.from(r.querySelectorAll('button')).map((x) => ({ text: x.textContent, disabled: x.disabled, color: getComputedStyle(x).color }));
      return { name: r.querySelector('span').textContent, buttons: b };
    }));
    const del = (row) => row.buttons.find((b) => b.text === 'حذف نهائي');

    await page.locator('#libraryDialog button', { hasText: /^بانر/ }).first().click(); await page.waitForTimeout(250);
    let list = await rows();
    assert.deepEqual(list.map((r) => r.name), ['بانر العروض', 'بانر ثان']);
    list.forEach((r) => { assert.ok(del(r), r.name + ' has «حذف نهائي»'); assert.equal(del(r).color, 'rgb(160, 34, 34)', 'in the original red'); assert.equal(del(r).disabled, false); });
    assert.deepEqual(list[0].buttons.map((b) => b.text), ['استرجاع', 'حذف نهائي'], 'the action first, then the delete, as in the original');

    /* refusing the confirm deletes nothing */
    page.once('dialog', (d) => d.dismiss());
    await page.locator('#libraryDialog [data-lib-action="delete"]').first().click(); await page.waitForTimeout(400);
    assert.deepEqual(deleted, [], 'a cancelled confirm sends nothing');

    /* accepting deletes that one row, and the window shows the rest */
    let asked = '';
    page.once('dialog', (d) => { asked = d.message(); d.accept(); });
    await page.locator('#libraryDialog [data-lib-action="delete"]').first().click(); await page.waitForTimeout(900);
    assert.match(asked, /نهائيًا/); assert.match(asked, /لن تُحذف/);
    assert.deepEqual(deleted, [{ kind: 'archive', id: ids.a1 }]);
    list = await rows();
    assert.deepEqual(list.map((r) => r.name), ['بانر ثان'], 'only the asked row went');
    assert.match(await page.locator('#libraryDialog [data-cloud-message]').innerText(), /حُذف العنصر المؤرشف نهائيًا/);

    /* saved elements and media rows carry it too */
    await page.locator('#libraryDialog button', { hasText: 'الميديا والعناصر المحفوظة' }).first().click(); await page.waitForTimeout(250);
    await page.locator('#libraryDialog button', { hasText: /^نص \(/ }).first().click(); await page.waitForTimeout(250);
    list = await rows(); assert.equal(list.length, 1); assert.ok(del(list[0]));
    await page.locator('#libraryDialog button', { hasText: /^صورة \(/ }).first().click(); await page.waitForTimeout(250);
    page.once('dialog', (d) => d.accept());
    await page.locator('#libraryDialog [data-lib-action="delete"]').first().click(); await page.waitForTimeout(900);
    assert.deepEqual(deleted[1], { kind: 'media', id: ids.m1 });
    assert.match(await page.locator('#libraryDialog [data-cloud-message]').innerText(), /ومن التخزين/, 'a media delete says the file went from storage too');
    assert.deepEqual(await rows(), []);

    /* an element that is only archived on the page has no cloud row: the button is there, off */
    await page.locator('#libraryDialog button', { hasText: 'العناصر المحذوفة' }).first().click(); await page.waitForTimeout(250);
    assert.equal(await page.locator('#libraryDialog [data-lib-cat="other"]').count(), 1, 'the page-only element sits in the others folder');
    await page.locator('#libraryDialog [data-lib-cat="other"]').click(); await page.waitForTimeout(250);
    const pageOnly = (await rows()).find((r) => r.name === 'عنصر على الصفحة فقط');
    assert.ok(pageOnly, 'the page-only archived element is listed');
    assert.equal(del(pageOnly).disabled, true, 'a page-only archived element cannot be deleted from the cloud');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* The owner: what is shown must be of use to him. The window reads the cloud when it opens and again after each action, so it has no
   «load from the cloud» button, no always-on «sync» button and no sentence of counts. A button appears only when it has work to do. */
test('library window: nothing that is only filler; a retry button only when the cloud could not be read; a move button only for an old browser library', async () => {
  const cloud = { media: [], archive: [], savedElements: [] };
  const { context, page, saves, errors } = await openEditor(undefined, cloud);
  try {
    await page.click('#library'); await page.waitForTimeout(900);
    const dialog = page.locator('#libraryDialog');
    const words = await dialog.innerText();
    assert.ok(!/تحميل المكتبة من سابابيس|مزامنة التغييرات|تم تحميل المكتبة|وسائط: \d/.test(words), 'no load/sync buttons and no counts sentence: ' + words);
    assert.equal(await dialog.locator('[data-lib-action="load"], [data-lib-action="sync"], [data-lib-action="retry"]').count(), 0, 'no button without work to do');
    assert.equal(await dialog.locator('[data-cloud-message]:not([hidden])').count(), 0, 'no status line while nothing happened');
    assert.equal(await dialog.locator('[data-lib-local]').count(), 0, 'no old-library box when this browser holds none');
    await dialog.locator('button', { hasText: 'الميديا والعناصر المحفوظة' }).first().click(); await page.waitForTimeout(250);
    assert.equal(await dialog.locator('[data-lib-action="upload"]').count(), 1, 'the upload button is there');
    assert.equal(await dialog.locator('small').count(), 0, 'and no explanatory line under it');
    assert.ok(!/ميجا|JSON|لا تُضاف للصفحة/.test(await dialog.innerText()), 'the limits and the explanation are not written under the upload button: a too-big file is refused with its own limit');

    /* the cloud cannot be read: the reason and one retry button; a retry loads it */
    cloud.fail = true;
    await page.evaluate(() => window.openLiveLibrary()); await page.waitForTimeout(700);
    assert.match(await dialog.locator('[data-cloud-message]').innerText(), /تعذر تحميل المكتبة: سابابيس لا يردّ/);
    assert.equal(await dialog.locator('[data-lib-action="retry"]').count(), 1, 'a retry button when the cloud could not be read');
    cloud.fail = false;
    await dialog.locator('[data-lib-action="retry"]').click(); await page.waitForTimeout(900);
    assert.equal(await dialog.locator('[data-lib-action="retry"]').count(), 0, 'the retry button goes once the library is loaded');
    assert.equal(await dialog.locator('[data-cloud-message]:not([hidden])').count(), 0, 'and so does the failure line');

    /* an old browser-only library that still has something to move: the box offers the move, and moving it is a merge-only save */
    await page.evaluate(() => localStorage.setItem('elan-fresh-editor-v1', JSON.stringify({ savedElements: [{ name: 'عنصر قديم', kind: 'text', type: 'text', text: 'نص قديم' }], archive: [], media: [] })));
    await page.evaluate(() => window.openLiveLibrary()); await page.waitForTimeout(900);
    assert.equal(await dialog.locator('[data-lib-local]').count(), 1, 'the old-library box shows while this browser holds one');
    const move = dialog.locator('[data-lib-local] [data-lib-action="sync"]');
    assert.equal(await move.count(), 1, 'the move button is in that box');
    assert.equal((await move.innerText()).trim(), 'نقلها إلى سابابيس');
    await move.click(); await page.waitForTimeout(1500);
    assert.ok(saves.length >= 1 && saves.some((x) => (x.savedElements || []).length), 'the old element was sent to the cloud');
    assert.match(await dialog.locator('[data-cloud-message]').innerText(), /نُقل \d+ عنصر إلى سابابيس/, 'and the outcome is told');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* A file name like «10964.webp» was drawn «webp.10964» in the right-to-left window (the owner's phone screenshot): the full stop between digits and
   Latin letters took the page's direction. Each name now takes the direction of its own first strong letter (CSS unicode-bidi: plaintext, the text itself is untouched), so a file name reads as written and an Arabic name still reads as Arabic. */
test('library: a file name reads as it is written (10964.webp, not webp.10964)', async () => {
  const IMG = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/x.png';
  const cloud = { archive: [], savedElements: [], media: [
    { id: '00000000-0000-4000-8000-000000000021', name: '10964.webp', src: IMG, type: 'image', category: 'image' },
    { id: '00000000-0000-4000-8000-000000000022', name: 'عطر 9424.png', src: IMG, type: 'image', category: 'image' }] };
  const { context, page } = await openEditor(undefined, cloud);
  try {
    await page.click('#library'); await page.waitForTimeout(700);
    await page.locator('#libraryDialog [data-lib-tab="saved"]').click(); await page.waitForTimeout(200);
    await page.locator('#libraryDialog [data-lib-cat="image"]').click(); await page.waitForTimeout(300);
    /* where each character of the name is drawn, left to right */
    const order = await page.evaluate(() => {
      const spans = Array.from(document.querySelectorAll('#libraryDialog [data-lib-list] span')).filter((x) => /webp|png/.test(x.textContent));
      return spans.map((span) => {
        const s = span.textContent, find = (ch) => s.indexOf(ch);
        const at = (i) => {                       // the box of the i-th character, whichever text node (word) holds it
          const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT); let seen = 0, node;
          while ((node = walker.nextNode())) {
            if (i < seen + node.data.length) { const r = document.createRange(); r.setStart(node, i - seen); r.setEnd(node, i - seen + 1); return r.getBoundingClientRect().left; }
            seen += node.data.length;
          }
          return NaN;
        };
        return { shown: s, digitX: at(find('9')), letterX: at(Math.max(find('w'), find('p'))) };
      });
    });
    const webp = order.find((o) => o.shown === '10964.webp'), arabic = order.find((o) => /عطر/.test(o.shown));
    assert.ok(webp && arabic, 'both names are listed: ' + JSON.stringify(order));
    assert.ok(webp.digitX < webp.letterX, '«10964.webp» reads left to right as written: ' + JSON.stringify(webp));
    assert.ok(arabic.digitX < arabic.letterX, 'a Latin word inside an Arabic name reads as written too («9424.png»): ' + JSON.stringify(arabic));
  } finally { await context.close(); }
});

/* The owner (2026-11-07): choosing an item from the library to use it somewhere must let him decide the place with a left mouse click.
   The window closes, the page waits for ONE left click (hint on the page), nothing changes before it, Esc cancels, and the click point
   decides where it goes. */
test('library: using an item waits for a left click that says where it goes; Esc cancels; nothing changes before the click', async () => {
  const IMG = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/x.png';
  const cloud = {
    archive: [],
    savedElements: [{ id: '00000000-0000-4000-8000-000000000011', name: 'نص محفوظ', kind: 'text', category: 'text', payload: { format: 'elan-element-v1', element: { id: 'x-saved1', type: 'text', text: { ar: 'نص من المكتبة' }, style: { align: 'center', size: 'md' } } } }],
    media: [{ id: '00000000-0000-4000-8000-000000000012', name: 'صورة 1.png', src: IMG, type: 'image', category: 'image' }]
  };
  const { context, page, errors } = await openEditor(undefined, cloud);
  try {
    const frame = page.frames().find((f) => f.url().includes('elan_editor=1'));
    const blocks = () => frame.evaluate(() => window.ElanEditMode._debug().blocks.map((b) => ({ id: b.id, type: b.type })));
    const hint = () => frame.evaluate(() => { const h = document.querySelector('.eo-place'); return { shown: getComputedStyle(h).display !== 'none', text: h.textContent, placing: document.documentElement.classList.contains('eo-placing') }; });
    const openLibrary = async (folder, action) => {
      await page.click('#library'); await page.waitForTimeout(700);
      await page.locator('#libraryDialog [data-lib-tab="saved"]').click(); await page.waitForTimeout(200);
      await page.locator('#libraryDialog [data-lib-cat="' + folder + '"]').click(); await page.waitForTimeout(250);
      await page.locator('#libraryDialog [data-lib-list] button', { hasText: action }).first().click(); await page.waitForTimeout(500);
    };
    const clickPage = async (where) => {
      const at = await frame.evaluate((w) => {
        const sections = window.ElanDesignLayer.elements().filter((x) => x.kind === 'section' && /^sec:/.test(x.id) && x.el.getBoundingClientRect().height > 120);
        const e = sections[0]; document.documentElement.style.scrollBehavior = 'auto';
        window.scrollTo({ top: Math.max(0, scrollY + e.el.getBoundingClientRect().top - 150), behavior: 'instant' });
        const r = e.el.getBoundingClientRect(); return { id: e.id.replace(/^sec:/, ''), x: r.left + Math.min(40, r.width / 3), y: w === 'top' ? r.top + 20 : r.bottom - 20, width: innerWidth };
      }, where);
      await page.waitForTimeout(300);
      const box = await page.locator('iframe').first().boundingBox(), k = box.width / at.width;
      await page.mouse.click(box.x + at.x * k, box.y + at.y * k);
      await page.waitForTimeout(500);
      return at.id;
    };

    /* a saved element: «إضافة نسخة» only closes the window and starts the wait; nothing is added yet */
    const before = (await blocks()).length;
    await openLibrary('text', 'إضافة نسخة');
    assert.equal(await page.evaluate(() => document.getElementById('libraryDialog').open), false, 'the window closes: ' + await page.evaluate(() => (document.querySelector('#libraryDialog [data-cloud-message]') || {}).textContent));
    let h = await hint();
    assert.ok(h.shown && h.placing && /بزر الماوس الأيسر/.test(h.text) && /Esc/.test(h.text), 'the page tells what to do: ' + JSON.stringify(h));
    assert.equal((await blocks()).length, before, 'nothing is added before the click');

    /* the click decides: the top half of a section puts it just before that section */
    const sectionId = await clickPage('top');
    const afterClick = await blocks();
    assert.equal(afterClick.length, before + 1, 'one block was added by the click');
    const order = await frame.evaluate(() => window.ElanEditMode._debug().order);
    const added = afterClick[afterClick.length - 1].id;
    assert.equal(order.indexOf(added) + 1, order.indexOf(sectionId), 'it sits right before the section that was clicked (' + sectionId + '): ' + JSON.stringify(order));
    h = await hint(); assert.ok(!h.shown && !h.placing, 'and the wait is over');

    /* the bottom half puts the next one right after the section */
    await openLibrary('text', 'إضافة نسخة');
    const sectionId2 = await clickPage('bottom');
    const afterSecond = await blocks();
    assert.equal(afterSecond.length, before + 2);
    const order2 = await frame.evaluate(() => window.ElanEditMode._debug().order), second = afterSecond[afterSecond.length - 1].id;
    assert.equal(order2.indexOf(second), order2.indexOf(sectionId2) + 1, 'the bottom half puts it right after the section');

    /* Esc, pressed in the editor window, cancels: nothing is added and the page is back to normal */
    await openLibrary('text', 'إضافة نسخة');
    assert.ok((await hint()).placing);
    await page.keyboard.press('Escape'); await page.waitForTimeout(500);
    h = await hint(); assert.ok(!h.shown && !h.placing, 'Esc ends the wait');
    assert.equal((await blocks()).length, before + 2, 'and adds nothing');

    /* a picture: a click on a section that has no picture of its own puts it in that section's slot (no new block)… */
    await openLibrary('image', 'استخدام');
    assert.ok((await hint()).placing && /للصورة/.test((await hint()).text));
    const blocksBefore = (await blocks()).length;
    await clickPage('bottom');
    const usedSlot = await frame.evaluate((src) => JSON.stringify(window.ElanEditMode._debug().edits || {}).includes(src), IMG);
    assert.ok(usedSlot, 'the picture went into the slot of the section that was clicked');
    assert.equal((await blocks()).length, blocksBefore, 'without a new block');
    /* …and where the slot already shows a picture, the next one becomes a new picture block at the click instead of replacing it */
    await openLibrary('image', 'استخدام');
    await clickPage('bottom');
    const afterThird = await blocks();
    assert.equal(afterThird.length, blocksBefore + 1, 'a new block this time');
    assert.equal(await frame.evaluate((src) => window.ElanEditMode._debug().blocks.filter((b) => b.type === 'image' && b.src === src).length, IMG), 1, 'a picture block with that picture');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* The original window has «رفع ملف وحفظه في …» in every folder. Here a picture, a video or an element file uploaded from a folder is kept in that folder. */
test('library upload is in every folder, and what is uploaded lands in the folder it came from', async () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const { context, page, uploads, saves, lib, errors } = await openEditor(undefined, { media: [], archive: [], savedElements: [] });
  try {
    await page.evaluate(() => { const live = window.elanLiveEditorBridge, real = live.request; live.request = (action, payload) => action === 'page.getState' ? Promise.resolve({ archive: [], design: { blocks: [] }, selected: null }) : real.call(live, action, payload); });
    await page.click('#library'); await page.waitForTimeout(900);
    await page.locator('#libraryDialog button', { hasText: 'الميديا والعناصر المحفوظة' }).first().click(); await page.waitForTimeout(250);
    for (const key of ['section', 'brand', 'store', 'perfume', 'banner', 'text', 'hero', 'image', 'video', 'occasion', 'note', 'text_block']) {
      await page.locator('#libraryDialog [data-lib-cat="' + key + '"]').click(); await page.waitForTimeout(150);
      assert.equal(await page.locator('#libraryDialog [data-lib-action="upload"]').count(), 1, 'the folder ' + key + ' has the upload button');
      assert.match(await page.locator('#libraryDialog [data-lib-action="upload"]').innerText(), /^رفع ملف وحفظه في /);
    }
    /* a picture sent from «براند» */
    await page.locator('#libraryDialog [data-lib-cat="brand"]').click(); await page.waitForTimeout(150);
    await page.locator('#libraryDialog input[type="file"]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
    await page.waitForTimeout(1200);
    assert.deepEqual(uploads.map((u) => u.folder), ['brand'], 'the server is told the folder');
    assert.match(await page.locator('#libraryDialog [data-cloud-message]').innerText(), /داخل «براند»/);
    /* an element file from «بانر» is kept as a saved element of that folder */
    await page.locator('#libraryDialog [data-lib-cat="banner"]').click(); await page.waitForTimeout(150);
    const element = { format: 'elan-element-v1', element: { id: 'b1', type: 'banner', kind: 'banner', text: 'عرض' } };
    await page.locator('#libraryDialog input[type="file"]').setInputFiles({ name: 'عرض.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(element)) });
    await page.waitForTimeout(1200);
    assert.equal(saves.length, 1);
    assert.equal(saves[0].savedElements[0].category, 'banner');
    assert.equal(saves[0].savedElements[0].name, 'عرض');
    assert.deepEqual(saves[0].archive, []);
    assert.equal(lib.savedElements.length, 1);
    /* a file that is not an element file is refused and nothing is saved */
    await page.locator('#libraryDialog [data-lib-cat="banner"]').click(); await page.waitForTimeout(150);
    await page.locator('#libraryDialog input[type="file"]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"hello":1}') });
    await page.waitForTimeout(800);
    assert.equal(saves.length, 1, 'nothing more was saved');
    assert.match(await page.locator('#libraryDialog [data-cloud-message]').innerText(), /مش ملف عنصر/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

for (const width of [390, 411]) {
  test('phone window ' + width + 'px: the platform inside the editor fills the whole screen', async () => {
    const { context, page } = await openEditor({ width, height: 844 });
    try {
      const box = await page.locator('iframe').first().boundingBox();
      assert.ok(box.width >= width - 2 && box.width <= width + 2, 'the platform is ' + box.width + 'px wide in a ' + width + 'px window');
      assert.ok(box.x >= -1 && box.x <= 1, 'and starts at the left edge: ' + box.x);
    } finally { await context.close(); }
  });
}

/* Dimensions inside the creation panels (owner, 2026-11-10): a thing that has a panel of its own gets «أبعاد …» as a field in it, not a window before it. */
const chip = (box, ratio) => box.locator('button').filter({ has: box.page().locator('.dim', { hasText: new RegExp('^' + ratio + '$') }) });
const dimsOf = (box) => box.locator('.dim').allTextContents();
const lastBlockInfo = (frame) => frame.evaluate(() => { const st = window.ElanEditMode.state(), b = st.design.blocks[st.design.blocks.length - 1]; const e = ((st.design.edits || {})[st.device] || {})[b.id] || {}; return { id: b.id, type: b.type, w: e.w, h: e.h }; });

test('the section panel has «أبعاد السيكشن» (automatic first, then the shapes) and the section is created with the shape chosen', async () => {
  const { context, page, frame, calls, errors } = await openEditor(null, { media: [], archive: [], savedElements: [], createOk: true });
  try {
    await chooseTool(page, frame, /إنشاء سيكشن/);
    assert.equal(await page.locator('#elanSizeDlg').count(), 0, 'no separate window before the panel');
    const field = page.locator('dialog.sectionPanelClean .ratioField');
    assert.equal((await field.locator('.ratioHead').textContent()).trim(), 'أبعاد السيكشن');
    const dims = await dimsOf(field);
    ['1:1', '4:3', '9:16', '16:9'].forEach((n) => assert.ok(dims.includes(n), n + ' is there: ' + dims.join(' ')));
    assert.equal(await field.locator('button.ratioAuto').getAttribute('aria-pressed'), 'true', 'automatic is the default');
    assert.ok(await page.evaluate(() => { const d = document.querySelector('dialog.sectionPanelClean'); const r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }), 'the panel still fits the window');
    const before = await frame.evaluate(() => window.ElanEditMode.state().design.blocks.length);
    await chip(field, '1:1').click();
    assert.equal(await chip(field, '1:1').getAttribute('aria-pressed'), 'true'); assert.equal(await field.locator('button.ratioAuto').getAttribute('aria-pressed'), 'false');
    await page.evaluate(() => { const s = document.querySelector('dialog.sectionPanelClean fieldset select'); s.value = 'automatic'; s.dispatchEvent(new Event('change')); });
    await page.locator('dialog.sectionPanelClean .sectionGrid input').nth(0).fill('عروض الأسبوع');
    const purpose = page.locator('dialog.sectionPanelClean .sectionGrid input').nth(1);
    await purpose.fill('عروض'); await purpose.press('Enter'); await page.waitForTimeout(1200);
    assert.ok(calls.includes('section.create'), 'the section was sent to be created: ' + calls.join(','));
    assert.equal(await frame.evaluate(() => window.ElanEditMode.state().design.blocks.length), before + 1, 'and put on the page');
    const made = await lastBlockInfo(frame);
    assert.ok(made.w > 0 && made.w === made.h, 'a square section: ' + JSON.stringify(made));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('with automatic left as it is, the section is created as before: no fixed size', async () => {
  const { context, page, frame, errors } = await openEditor(null, { media: [], archive: [], savedElements: [], createOk: true });
  try {
    await chooseTool(page, frame, /إنشاء سيكشن/);
    await page.evaluate(() => { const s = document.querySelector('dialog.sectionPanelClean fieldset select'); s.value = 'automatic'; s.dispatchEvent(new Event('change')); });
    await page.locator('dialog.sectionPanelClean .sectionGrid input').nth(0).fill('عروض الأسبوع');
    const purpose = page.locator('dialog.sectionPanelClean .sectionGrid input').nth(1);
    await purpose.fill('عروض'); await purpose.press('Enter'); await page.waitForTimeout(1200);
    const made = await lastBlockInfo(frame);
    assert.equal(made.w, undefined); assert.equal(made.h, undefined);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('the store and perfume ad panels have their own dimensions field: «أبعاد كارت المتجر», «أبعاد إعلان العطر»; the brand card panel has none, a brand card is made in the strip with the frame of the strip', async () => {
  const { context, page, frame, errors } = await openEditor();
  try {
    /* a brand card is the picture alone, in the strip's own frame (2026-11-19): no shape to choose when it is created */
    await chooseTool(page, frame, /إنشاء كارت براند/);
    await page.waitForSelector('dialog[open]');
    assert.equal(await page.locator('dialog[open] .ratioField').count(), 0, 'the brand panel has no dimensions field');
    await closeDialogs(page);
    for (const [tool, selector, head] of [[/إنشاء كارت متجر/, 'dialog[open]', 'أبعاد كارت المتجر'], [/إنشاء إعلان عطر/, 'dialog.sectionPanelClean[open]', 'أبعاد إعلان العطر']]) {
      await chooseTool(page, frame, tool);
      const field = page.locator(selector + ' .ratioField');
      assert.equal((await field.locator('.ratioHead').textContent()).trim(), head);
      assert.equal(await field.locator('button.ratioAuto').getAttribute('aria-pressed'), 'true');
      assert.ok((await dimsOf(field)).includes('16:9'));
      await closeDialogs(page);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('the picture panel has «أبعاد الصورة» (and «أبعاد البانر» for a banner); a picture chosen from the library is created with the shape picked', async () => {
  const { context, page, frame, errors } = await openEditor();
  try {
    await chooseTool(page, frame, /إنشاء بانر/);
    await page.waitForSelector('#elanMediaDlg[open]');
    assert.equal((await page.locator('#elanMediaDlg .ratioField .ratioHead').textContent()).trim(), 'أبعاد البانر');
    await closeDialogs(page);
    await chooseTool(page, frame, /إنشاء صورة أو فيديو/);
    await page.waitForSelector('#elanMediaDlg[open]');
    const field = page.locator('#elanMediaDlg .ratioField');
    assert.equal((await field.locator('.ratioHead').textContent()).trim(), 'أبعاد الصورة');
    // a picture the page accepts (a file of the site's own media storage), as the library would list it
    await page.context().route('**/api/editor-media*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, items: [{ kind: 'image', url: 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/a1b2.webp', title: 'صورة أولى' }] }) }));
    const before = await frame.evaluate(() => window.ElanEditMode.state().design.blocks.length);
    await chip(field, '4:3').click();
    await page.locator('#elanMediaDlg button', { hasText: 'من مكتبة سابابيس' }).click(); await page.waitForTimeout(700);
    assert.equal(await page.locator('#elanMediaDlg .ratioField').count(), 1, 'the field stays while the library is shown');
    await page.locator('#elanMediaDlg button[data-kind="image"]').first().click(); await page.waitForTimeout(1000);
    assert.equal(await frame.evaluate(() => window.ElanEditMode.state().design.blocks.length), before + 1, 'the picture was created');
    const made = await lastBlockInfo(frame);
    assert.ok(made.w > 0 && Math.abs(made.h - made.w * 3 / 4) <= 1, 'in 4:3: ' + JSON.stringify(made));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* Several cards at once (owner, 2026-11-30): «عدد الكروت» (1 to 12), shown as a grid of rows or as one strip, one size for all; the content of each card is chosen one by one in the same fields
   («كارت 1 من 4»); they are made as ONE group. «تعديل المحتوى» opens the same panel on a card that exists. */
const COUNT = 'dialog.sectionPanelClean input[aria-label="عدد الكروت"]', SHOW = 'dialog.sectionPanelClean select[aria-label="طريقة العرض"]', ROWS = 'dialog.sectionPanelClean input[aria-label="عدد الصفوف"]';
const setNumber = async (page, selector, n) => { await page.locator(selector).fill(String(n)); await page.locator(selector).press('Tab'); await page.waitForTimeout(150); };
const stepLabel = (page) => page.locator('dialog.sectionPanelClean .stepLabel').textContent().then((t) => t.trim());
async function fillCard(page, name) {
  await page.evaluate(() => { const s = document.querySelector('dialog.sectionPanelClean fieldset select'); s.value = 'automatic'; s.dispatchEvent(new Event('change')); });
  await page.locator('dialog.sectionPanelClean .sectionGrid input').nth(0).fill(name);
  await page.locator('dialog.sectionPanelClean .sectionGrid input').nth(1).fill('غرض ' + name);
}
/* the cards made since `known` (the ids the page had when the test began): the design the owner saved has groups of its own, which these tests do not look at */
const idsNow = (frame) => frame.evaluate(() => window.ElanEditMode.state().design.blocks.map((b) => b.id));
const groupOf = (frame, known) => frame.evaluate((ids) => { const d = window.ElanEditMode.state().design; return { groups: d.groups || null, cards: d.blocks.filter((b) => b.group && !ids.includes(b.id)).map((b) => ({ id: b.id, ref: b.ref, group: b.group, kind: b.kind })) }; }, known || []);

test('four cards at once: count, rows, one size, each card filled in turn and kept when the owner goes back; they are made as one group', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [] };
  const { context, page, frame, errors, calls } = await openEditor(null, lib);
  try {
    const known = await idsNow(frame);
    await chooseTool(page, frame, /إنشاء سيكشن/);
    assert.equal(await page.locator('dialog.sectionPanelClean .cardStepper').isVisible(), false, 'one card: no stepper');
    assert.equal(await page.locator(SHOW).isVisible(), false, 'one card: nothing to choose about how they are shown');
    await setNumber(page, COUNT, 4);
    assert.equal(await stepLabel(page), 'كارت 1 من 4');
    assert.equal(await page.locator(SHOW).inputValue(), 'grid', 'a grid is the first choice');
    await setNumber(page, ROWS, 2);
    assert.match(await page.locator('dialog.sectionPanelClean .groupField .notice').first().textContent(), /4 كروت في صفين/);
    const field = page.locator('dialog.sectionPanelClean .ratioField');
    assert.match((await field.locator('.ratioHead').textContent()).trim(), /أبعاد الكروت/, 'one size for all of them');
    await chip(field, '1:1').click();
    for (let i = 0; i < 4; i++) {
      if (i) await page.locator('dialog.sectionPanelClean .cardStepper button', { hasText: 'التالي' }).click();
      assert.equal(await stepLabel(page), 'كارت ' + (i + 1) + ' من 4');
      assert.equal(await page.locator('dialog.sectionPanelClean .sectionGrid input').nth(0).inputValue(), '', 'a card that was not filled starts empty');
      await fillCard(page, 'كارت ' + (i + 1));
    }
    await page.locator('dialog.sectionPanelClean [data-card-chip="0"]').click();
    assert.equal(await stepLabel(page), 'كارت 1 من 4');
    assert.equal(await page.locator('dialog.sectionPanelClean .sectionGrid input').nth(0).inputValue(), 'كارت 1', 'what was typed in a card is there when the owner comes back to it');
    assert.equal(await page.locator('dialog.sectionPanelClean .actions .primary').textContent(), 'حفظ 4 كروت');
    const before = await frame.evaluate(() => window.ElanEditMode.state().design.blocks.length);
    await page.locator('dialog.sectionPanelClean .actions .primary').click();
    await page.waitForTimeout(1500);
    assert.equal(calls.filter((c) => c === 'section.create').length, 4, 'four sections were made in the catalog: ' + calls.join(','));
    const made = lib.bodies.filter((x) => x.action === 'section.create').map((x) => x.body.section);
    assert.deepEqual(made.map((s) => s.name), ['كارت 1', 'كارت 2', 'كارت 3', 'كارت 4'], 'in the order of the cards');
    assert.equal(await frame.evaluate(() => window.ElanEditMode.state().design.blocks.length), before + 4, 'four blocks on the page');
    const g = await groupOf(frame, known);
    assert.equal(g.cards.length, 4); assert.equal(new Set(g.cards.map((c) => c.group)).size, 1, 'all in one group');
    assert.deepEqual(g.cards.map((c) => c.ref), made.map((s) => s.element_id), 'each card shows its own section');
    assert.deepEqual(g.groups[g.cards[0].group], { mode: 'grid', rows: 2, ratio: [1, 1] });
    assert.equal(await page.locator('dialog.sectionPanelClean').count(), 0, 'the panel closed');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a card with something missing is named and shown, and nothing is made until every card is complete; fewer cards keeps what was typed for the ones that go', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [] };
  const { context, page, frame, errors, calls } = await openEditor(null, lib);
  try {
    await chooseTool(page, frame, /إنشاء سيكشن/);
    await setNumber(page, COUNT, 3);
    await fillCard(page, 'أول');
    await page.locator('dialog.sectionPanelClean [data-card-chip="2"]').click();
    await fillCard(page, 'ثالث');
    await page.locator('dialog.sectionPanelClean .actions .primary').click();
    await page.waitForTimeout(500);
    assert.match(await page.locator('dialog.sectionPanelClean [data-error]').textContent(), /كارت 2: /, 'it says which card');
    assert.equal(await stepLabel(page), 'كارت 2 من 3', 'and shows it');
    assert.ok(!calls.includes('section.create'), 'nothing was made');
    await setNumber(page, COUNT, 2);
    assert.equal(await stepLabel(page), 'كارت 2 من 2');
    await setNumber(page, COUNT, 3);
    await page.locator('dialog.sectionPanelClean [data-card-chip="2"]').click();
    assert.equal(await page.locator('dialog.sectionPanelClean .sectionGrid input').nth(0).inputValue(), 'ثالث', 'the card that went away is back as it was');
    await setNumber(page, COUNT, 99);
    assert.equal(await page.locator(COUNT).inputValue(), '12', 'twelve at most');
    await setNumber(page, COUNT, 0);
    assert.equal(await page.locator(COUNT).inputValue(), '1');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a strip is one row: the rows field goes away and the group is saved as a strip; a perfume card panel makes several cards too, one perfume each', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [] };
  const { context, page, frame, errors } = await openEditor(null, lib);
  try {
    const known = await idsNow(frame);
    await chooseTool(page, frame, /إنشاء إعلان عطر/);
    await setNumber(page, COUNT, 2);
    assert.equal(await page.locator(ROWS).isVisible(), true);
    await page.locator(SHOW).selectOption('strip');
    assert.equal(await page.locator(ROWS).isVisible(), false, 'a strip has no rows to choose');
    for (let i = 0; i < 2; i++) {
      if (i) await page.locator('dialog.sectionPanelClean .cardStepper button', { hasText: 'التالي' }).click();
      await page.locator('dialog.sectionPanelClean [data-per-perfume]').nth(i).locator('button').click();
    }
    await page.locator('dialog.sectionPanelClean .actions .primary').click();
    await page.waitForTimeout(1500);
    const made = lib.bodies.filter((x) => x.action === 'section.create').map((x) => x.body.section);
    assert.deepEqual(made.map((s) => s.name), ['عطر أول', 'عطر ثان'], 'each card is the perfume picked for it');
    assert.ok(made.every((s) => s.purpose === 'perfume' && s.selection_mode === 'manual' && Object.keys(s.filters).length === 0));
    const g = await groupOf(frame, known);
    assert.deepEqual(g.cards.map((c) => c.kind), ['perfume', 'perfume']);
    assert.deepEqual(g.groups[g.cards[0].group], { mode: 'strip', rows: 1 }, 'no shape chosen: none is written');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('the way to show several cards has «صفحات كاملة بتمرير أفقي مع نقاط ترقيم» right under the horizontal strip, in «إنشاء سيكشن» and «إنشاء إعلان عطر», and it is saved as a pager (owner, 7 Dec)', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [] };
  const { context, page, frame, errors } = await openEditor(null, lib);
  try {
    for (const tool of [/إنشاء سيكشن/, /إنشاء إعلان عطر/]) {
      await chooseTool(page, frame, tool);
      await setNumber(page, COUNT, 3);
      const opts = await page.locator(SHOW + ' option').evaluateAll((os) => os.map((o) => [o.value, o.textContent.trim()]));
      assert.deepEqual(opts, [['grid', 'شبكة (صفوف)'], ['strip', 'شريط واحد قابل للتمرير'], ['pager', 'صفحات كاملة بتمرير أفقي مع نقاط ترقيم'], ['focus', 'كاروسيل التركيز بجوانب مضبّبة'], ['hero', 'كاروسيل الكارت البطل'], ['center', 'صورة مركزية باسمها أسفلها']], 'the page choice is written in Arabic, under the strip');
      await page.locator(SHOW).selectOption('pager');
      assert.equal(await page.locator(ROWS).isVisible(), false, 'a pager has no rows to choose');
      assert.match(await page.locator('dialog.sectionPanelClean .groupField .notice').first().textContent(), /3 كروت، كل كارت في صفحة كاملة تتحرك بالسحب الأفقي، وتحتها نقطة لكل صفحة/);
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog.sectionPanelClean', { state: 'detached', timeout: 3000 }).catch(() => {});
    }
    const known = await idsNow(frame);
    await chooseTool(page, frame, /إنشاء إعلان عطر/);
    await setNumber(page, COUNT, 2);
    await page.locator(SHOW).selectOption('pager');
    for (let i = 0; i < 2; i++) {
      if (i) await page.locator('dialog.sectionPanelClean .cardStepper button', { hasText: 'التالي' }).click();
      await page.locator('dialog.sectionPanelClean [data-per-perfume]').nth(i).locator('button').click();
    }
    await page.locator('dialog.sectionPanelClean .actions .primary').click();
    await page.waitForTimeout(1500);
    const g = await groupOf(frame, known);
    assert.deepEqual(g.cards.map((c) => c.kind), ['perfume', 'perfume']);
    assert.deepEqual(g.groups[g.cards[0].group], { mode: 'pager', rows: 1 }, 'saved as a pager of one row');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('the three carousels are in «طريقة العرض» after the pager, each says in a line what it looks like, and each is saved as its own mode (owner, 15 Dec)', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [] };
  const { context, page, frame, errors } = await openEditor(null, lib);
  try {
    const help = { focus: /كروت أصغر مموّهة ومعتّمة، واسم كل كارت أسفله/, hero: /واسم كل كارت أسفله، والسحب بيكرر الكروت/, center: /كل الكروت بمقاس واحد.*واسمه تحت الصورة/ };
    await chooseTool(page, frame, /إنشاء سيكشن/);
    await setNumber(page, COUNT, 3);
    for (const mode of Object.keys(help)) {
      await page.locator(SHOW).selectOption(mode);
      assert.equal(await page.locator(ROWS).isVisible(), false, mode + ': a carousel has no rows to choose');
      assert.match(await page.locator('dialog.sectionPanelClean .groupField .notice').first().textContent(), help[mode], mode + ': the line under the choice tells what it looks like');
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.sectionPanelClean', { state: 'detached', timeout: 3000 }).catch(() => {});
    for (const mode of ['focus', 'hero', 'center']) {
      const known = await idsNow(frame);
      await chooseTool(page, frame, /إنشاء إعلان عطر/);
      await setNumber(page, COUNT, 2);
      await page.locator(SHOW).selectOption(mode);
      for (let i = 0; i < 2; i++) {
        if (i) await page.locator('dialog.sectionPanelClean .cardStepper button', { hasText: 'التالي' }).click();
        await page.locator('dialog.sectionPanelClean [data-per-perfume]').nth(i).locator('button').click();
      }
      await page.locator('dialog.sectionPanelClean .actions .primary').click();
      await page.waitForTimeout(1500);
      const g = await groupOf(frame, known);
      assert.deepEqual(g.groups[g.cards[0].group], { mode, rows: 1 }, mode + ': saved as its own mode, one row');
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('«تعديل المحتوى» opens the same panel filled with what the card holds, without the cards\' count, and saves into the same record', async () => {
  const saved = { ref: 'x-old1', name: 'عروض الأسبوع', purpose: 'عروض', selection_mode: 'auto', filters: { brand: 'براند أ', min: 100 },
    timer: { mode: 'duration', duration_hours: 48 }, items: [] };
  const lib = { media: [], archive: [], savedElements: [], sectionGet: saved, updateOk: true, bodies: [] };
  const { context, page, frame, errors, calls } = await openEditor(null, lib);
  try {
    await frame.evaluate(() => { const f = window.ElanDesignLayer.forgetSection; window.__forgot = []; window.ElanDesignLayer.forgetSection = (r) => { window.__forgot.push(r); return f(r); }; });
    await page.evaluate(() => window.elanLiveEditContent({ id: 'x', sectionCard: { ref: 'x-old1', kind: 'section' } }));
    await page.waitForTimeout(900);
    const dlg = page.locator('dialog.sectionPanelClean');
    assert.equal((await dlg.locator('h3').textContent()).trim(), 'تعديل محتوى السيكشن');
    assert.equal(await dlg.locator(COUNT).count(), 0, 'no number of cards to choose: the card exists');
    assert.equal(await dlg.locator('.ratioField').count(), 0, 'the size is changed from «أبعاد العنصر»');
    assert.equal(await dlg.locator('.groupEditBox').count(), 0, 'a card on its own has no group container to edit');
    assert.match(await dlg.locator('.groupField').first().textContent(), /فورًا/, 'it says the change shows in the site at once');
    assert.equal(await dlg.locator('.sectionGrid input').nth(0).inputValue(), 'عروض الأسبوع');
    assert.equal(await dlg.locator('.sectionGrid input').nth(1).inputValue(), 'عروض');
    assert.equal(await dlg.locator('fieldset select').first().inputValue(), 'automatic', 'it chooses by filters, as it was saved');
    assert.equal(await dlg.locator('.filterGrid select').first().inputValue(), 'b1', 'the brand it was saved with is the one selected');
    assert.equal(await dlg.locator('.filterGrid input[type=number]').first().inputValue(), '100');
    assert.equal(await dlg.locator('.toggle input').isChecked(), true, 'the timer is on');
    assert.equal(await dlg.locator('input[type=number][min="1"]').last().inputValue(), '2', '48 hours are shown as 2 days');
    assert.equal(await dlg.locator('.actions .primary').textContent(), 'حفظ التعديل');
    await dlg.locator('.sectionGrid input').nth(0).fill('عروض جديدة');
    await dlg.locator('.actions .primary').click();
    await page.waitForTimeout(1200);
    assert.ok(calls.includes('section.update') && !calls.includes('section.create'), 'the same record is updated, no new one is made: ' + calls.join(','));
    const sent = lib.bodies.filter((x) => x.action === 'section.update')[0].body;
    assert.equal(sent.ref, 'x-old1'); assert.equal(sent.section.name, 'عروض جديدة'); assert.equal(sent.section.selection_mode, 'auto');
    assert.deepEqual(sent.section.filters, { brand: 'براند أ', min: 100 }); assert.deepEqual(sent.section.timer, { mode: 'duration', duration_hours: 48 });
    assert.deepEqual(await frame.evaluate(() => window.__forgot), ['x-old1'], 'the page forgot what it remembered of the section and draws it again from the catalog');
    assert.equal(await page.locator('dialog.sectionPanelClean').count(), 0, 'the panel closed');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* «تعديل المحتوى» on a card of a group edits the group's container too (owner, 11 Dec 2026): rows, one strip or full pages with dots, for all its cards. */
test('«تعديل المحتوى» of a card in a group shows the group\'s way of showing its cards, and changing it changes the whole group in the page in one step', async () => {
  const saved = { ref: 'x-old1', name: 'عروض الأسبوع', purpose: 'عروض', selection_mode: 'auto', filters: { brand: 'براند أ', min: 100 }, timer: null, items: [] };
  const lib = { media: [], archive: [], savedElements: [], sectionGet: saved, updateOk: true, bodies: [] };
  const { context, page, frame, errors, calls } = await openEditor(null, lib);
  try {
    const made = await frame.evaluate(() => window.ElanEditMode.execute('group.create', { cards: [{ ref: 'x-old1' }, { ref: 'x-old2' }, { ref: 'x-old3' }, { ref: 'x-old4' }], mode: 'grid', rows: 2 }));
    const groupDef = () => frame.evaluate((g) => window.ElanEditMode.state().design.groups[g], made.group);
    assert.deepEqual(await groupDef(), { mode: 'grid', rows: 2 });
    await page.evaluate((g) => window.elanLiveEditContent({ id: 'x', sectionCard: { ref: 'x-old1', kind: 'section', group: { id: g, mode: 'grid', rows: 2, cards: 4 } } }), made.group);
    await page.waitForTimeout(900);
    const dlg = page.locator('dialog.sectionPanelClean'), box = dlg.locator('.groupEditBox');
    assert.equal(await box.count(), 1, 'the group box is in the panel');
    assert.equal(await box.locator('select').inputValue(), 'grid', 'it shows how the group is laid out now');
    assert.equal(await box.locator('input[type=number]').inputValue(), '2');
    assert.equal(await box.locator('label').nth(1).isVisible(), true, 'the rows are asked for a grid');
    assert.equal(await dlg.locator(COUNT).count(), 0, 'the number of cards is still not here: the cards exist');
    assert.match(await dlg.locator('.groupField').first().textContent(), /فورًا/, 'the note about the content showing at once is still the first note');
    await box.locator('select').selectOption('pager');
    assert.equal(await box.locator('label').nth(1).isVisible(), false, 'full pages have no rows');
    assert.match(await box.locator('.notice').textContent(), /صفحة كاملة[\s\S]*نقطة[\s\S]*حفظ/, 'it says what the choice does and that «حفظ» keeps it');
    await dlg.locator('.actions .primary').click();
    await page.waitForTimeout(1500);
    assert.ok(calls.includes('section.update') && !calls.includes('section.create'), 'the content is saved into the same record: ' + calls.join(','));
    assert.deepEqual(await groupDef(), { mode: 'pager', rows: 1 }, 'the group of four is now full pages');
    assert.equal(await frame.evaluate((g) => window.ElanEditMode.state().design.blocks.filter((b) => b.group === g).length, made.group), 4, 'all four cards are still in it');
    assert.equal(await page.locator('dialog.sectionPanelClean').count(), 0, 'the panel closed');
    await frame.evaluate(() => window.ElanEditMode.execute('history.undo', {}));
    assert.deepEqual(await groupDef(), { mode: 'grid', rows: 2 }, 'one undo brings the old way back');

    /* nothing changed in the group box: the group is left alone (no extra step) */
    const steps = () => frame.evaluate(() => window.ElanEditMode.state().canUndo);
    await page.evaluate((g) => window.elanLiveEditContent({ id: 'x', sectionCard: { ref: 'x-old1', kind: 'section', group: { id: g, mode: 'grid', rows: 2, cards: 4 } } }), made.group);
    await page.waitForTimeout(900);
    await page.locator('dialog.sectionPanelClean .actions .primary').click();
    await page.waitForTimeout(1200);
    assert.deepEqual(await groupDef(), { mode: 'grid', rows: 2 }, 'saving the content alone does not touch the group');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* «إنشاء كارت عطر» (owner, 2026-12-05): a NEW panel that picks perfumes from the filters (as many as wanted) and says how they are laid out: rows with N cards each, one row, or a strip with N cards showing.
   The platform draws them as its own perfume cards (perfume-cards.chromium.js measures that); here the panel and what it sends are checked. */
const MANY = Array.from({ length: 24 }, (_, i) => ({ product_id: 'pid' + (i + 1), product_size_id: 'ps' + (i + 1), name: 'عطر ' + (i + 1), size_label: '50 مل' }));
const PDLG = 'dialog.sectionPanelClean[open]', PSHOW = PDLG + ' select[aria-label="طريقة العرض"]', PPER = PDLG + ' input[aria-label="عدد العطور"]';
const addPerfume = (page, n) => page.locator(PDLG + ' [data-per-perfume]').nth(n).locator('button').click();
const perfumeBlocks = (frame) => frame.evaluate(() => window.ElanEditMode.state().design.blocks.filter((b) => b.kind === 'perfumes' && (window.__basePerfumeIds || []).indexOf(b.id) === -1).map((b) => ({ ref: b.ref, layout: b.layout, per: b.per, group: b.group || null })));

test('perfume cards panel: the display box says how, the number follows the way, the picks are counted, and it has no size, name, timer or card count', async () => {
  const { context, page, frame, errors } = await openEditor(null, { media: [], archive: [], savedElements: [], createOk: true, perfumes: MANY });
  try {
    await chooseTool(page, frame, /إنشاء كارت عطر/);
    await page.waitForSelector(PDLG + ' [data-per-perfume]');
    const dlg = page.locator(PDLG);
    assert.equal((await dlg.locator('h3').textContent()).trim(), 'إنشاء كارت عطر');
    assert.equal(await dlg.locator('.perfumesBox').isVisible(), true);
    assert.equal(await dlg.locator('.sectionGrid').first().isVisible(), false, 'no name or purpose: the perfumes are the content');
    assert.equal(await dlg.locator('.ratioField').count(), 0, 'no size field: the cards keep the platform\'s perfume card size');
    assert.equal(await dlg.locator('fieldset', { hasText: 'توقيت السيكشن' }).isVisible(), false, 'no timer');
    assert.equal(await dlg.locator(COUNT).count(), 0, 'no number of cards: this is one block');
    assert.equal(await dlg.locator('.cardStepper').count(), 0);
    assert.deepEqual(await dlg.locator('.perfumesBox select option').allTextContents(), ['صفوف', 'صف واحد', 'شريط أفقي قابل للتمرير', 'بطاقات زجاجية على خلفية صورة']);
    assert.equal(await page.locator(PSHOW).inputValue(), 'rows', 'rows are the default way');
    assert.match(await dlg.locator('.perfumesBox label').nth(1).textContent(), /عدد العطور في كل صف/);
    await page.locator(PSHOW).selectOption('strip');
    assert.match(await dlg.locator('.perfumesBox label').nth(1).textContent(), /عدد العطور الظاهرة في الشريط/);
    await page.locator(PSHOW).selectOption('glass');
    assert.match(await dlg.locator('.perfumesBox label').nth(1).textContent(), /عدد العطور الظاهرة في الشريط/, 'the glass cards are a strip: the same number');
    assert.match(await dlg.locator('[data-picked-count]').textContent(), /رفع صورة أو فيديو/, 'the panel says the picture is put on after the card is made, from the mouse menu (owner, 15 Dec)');
    await page.locator(PSHOW).selectOption('row');
    assert.doesNotMatch(await dlg.locator('[data-picked-count]').textContent(), /رفع صورة/, 'the other ways say nothing about a picture');
    assert.equal(await page.locator(PPER).isVisible(), false, 'one row holds every perfume: no number to choose');
    await page.locator(PSHOW).selectOption('rows');
    assert.equal((await dlg.locator('[data-picked-count]').textContent()).trim(), 'عدد العطور المختارة: 0');
    for (const n of [0, 1, 2]) await addPerfume(page, n);
    assert.equal((await dlg.locator('[data-picked-count]').textContent()).trim(), 'عدد العطور المختارة: 3');
    assert.equal(await dlg.locator('.chosenPerfume').count(), 3, 'several perfumes, not one: choosing another does not replace');
    assert.equal(await dlg.locator('[data-per-perfume]').nth(0).locator('button').textContent(), '✓ تمت الإضافة');
    await dlg.locator('.chosenPerfume').nth(1).locator('button').click();
    assert.equal((await dlg.locator('[data-picked-count]').textContent()).trim(), 'عدد العطور المختارة: 2');
    assert.equal(await dlg.locator('.actions .primary').textContent(), 'حفظ كارت العطر');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('perfume cards panel: rows with 3 cards each are saved as one record of those perfumes and one block of kind perfumes with that layout', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [], perfumes: MANY };
  const { context, page, frame, errors, calls } = await openEditor(null, lib);
  try {
    const before = await perfumeBlocks(frame);
    await chooseTool(page, frame, /إنشاء كارت عطر/);
    await page.waitForSelector(PDLG + ' [data-per-perfume]');
    for (const n of [0, 1, 2, 3]) await addPerfume(page, n);
    await page.locator(PPER).fill('3'); await page.locator(PPER).press('Tab');
    await page.locator(PDLG + ' .actions .primary').click();
    await page.waitForTimeout(1500);
    assert.deepEqual(calls.filter((c) => c === 'section.create'), ['section.create'], 'one record, not one per perfume');
    const sent = lib.bodies.filter((x) => x.action === 'section.create')[0].body.section;
    assert.equal(sent.purpose, 'perfumes'); assert.equal(sent.selection_mode, 'manual'); assert.equal(sent.name, 'عطر 1 و3 كمان');
    assert.deepEqual(sent.product_size_ids, ['ps1', 'ps2', 'ps3', 'ps4']); assert.deepEqual(sent.filters, {}); assert.deepEqual(sent.timer, { mode: 'none' });
    const after = await perfumeBlocks(frame);
    assert.equal(after.length, before.length + 1);
    assert.deepEqual(after[after.length - 1], { ref: sent.element_id, layout: 'rows', per: 3, group: null });
    assert.equal(await page.locator('dialog.sectionPanelClean').count(), 0, 'the panel closed');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('perfume cards panel: a strip with 4 cards showing is saved as a strip of 4, and a single row as a row', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [], perfumes: MANY };
  const { context, page, frame, errors } = await openEditor(null, lib);
  try {
    await chooseTool(page, frame, /إنشاء كارت عطر/);
    await page.waitForSelector(PDLG + ' [data-per-perfume]');
    for (const n of [0, 1, 2, 3, 4]) await addPerfume(page, n);
    await page.locator(PSHOW).selectOption('strip');
    await page.locator(PPER).fill('4'); await page.locator(PPER).press('Tab');
    await page.locator(PDLG + ' .actions .primary').click();
    await page.waitForTimeout(1500);
    let blocks = await perfumeBlocks(frame);
    assert.deepEqual(blocks.map((b) => [b.layout, b.per]), [['strip', 4]]);
    await chooseTool(page, frame, /إنشاء كارت عطر/);
    await page.waitForSelector(PDLG + ' [data-per-perfume]');
    for (const n of [0, 1]) await addPerfume(page, n);
    await page.locator(PSHOW).selectOption('row');
    await page.locator(PDLG + ' .actions .primary').click();
    await page.waitForTimeout(1500);
    blocks = await perfumeBlocks(frame);
    assert.deepEqual(blocks.map((b) => b.layout), ['strip', 'row']);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* «بطاقات زجاجية على خلفية صورة» (owner, 15 Dec 2026): picked like the other ways and saved as a block of kind perfumes whose layout is `glass`, with no picture yet (it is put on afterwards from the menu) */
test('perfume cards panel: the glass cards are saved as one block of kind perfumes with layout glass and the number showing, with no picture yet', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [], perfumes: MANY };
  const { context, page, frame, errors } = await openEditor(null, lib);
  try {
    await chooseTool(page, frame, /إنشاء كارت عطر/);
    await page.waitForSelector(PDLG + ' [data-per-perfume]');
    for (const n of [0, 1, 2, 3]) await addPerfume(page, n);
    await page.locator(PSHOW).selectOption('glass');
    await page.locator(PPER).fill('3'); await page.locator(PPER).press('Tab');
    await page.locator(PDLG + ' .actions .primary').click();
    await page.waitForTimeout(1500);   // the editor window closes the panel and the page draws the block; there is no event to wait for
    const blocks = await perfumeBlocks(frame);
    assert.deepEqual(blocks.map((b) => [b.layout, b.per]), [['glass', 3]]);
    assert.deepEqual(await frame.evaluate(() => window.ElanEditMode.state().design.blocks.filter((b) => b.kind === 'perfumes' && (window.__basePerfumeIds || []).indexOf(b.id) === -1).map((b) => [b.image || null, b.video || null])), [[null, null]], 'no picture yet');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('perfume cards panel: nothing picked asks for a perfume; a single row holds six at most and says so, rows and strips hold more', async () => {
  const lib = { media: [], archive: [], savedElements: [], createOk: true, bodies: [], perfumes: MANY };
  const { context, page, frame, errors, calls } = await openEditor(null, lib);
  try {
    await chooseTool(page, frame, /إنشاء كارت عطر/);
    await page.waitForSelector(PDLG + ' [data-per-perfume]');
    const dlg = page.locator(PDLG);
    await dlg.locator('.actions .primary').click();
    assert.match(await dlg.locator('[data-error]').textContent(), /اختر عطرًا واحدًا على الأقل/);
    await page.locator(PSHOW).selectOption('row');
    for (let n = 0; n < 20; n++) await addPerfume(page, n);   // a single row holds up to 20 (owner, 7 Dec: it was 6)
    await addPerfume(page, 20);
    assert.match(await dlg.locator('[data-error]').textContent(), /الصف الواحد يتسع لـ 20 عطور فقط/);
    assert.equal(await dlg.locator('.chosenPerfume').count(), 20, 'the twenty-first was not added');
    await page.locator(PSHOW).selectOption('rows');
    await addPerfume(page, 20); await addPerfume(page, 21);
    assert.equal(await dlg.locator('.chosenPerfume').count(), 22, 'rows take more');
    await page.locator(PSHOW).selectOption('row');
    assert.match(await dlg.locator('[data-picked-count]').textContent(), /الصف الواحد يتسع لـ 20 عطور فقط/);
    await dlg.locator('.actions .primary').click();
    assert.match(await dlg.locator('[data-error]').textContent(), /الصف الواحد يتسع لـ 20 عطور فقط/, 'saving 22 perfumes in a single row is refused before anything is made');
    assert.ok(!calls.includes('section.create'));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('«تعديل محتوى» of a perfume cards block opens the same panel filled with its perfumes and layout, and saves into the same record and the same block', async () => {
  const saved = { ref: 'x-pc9', name: 'عطر 1 و1 كمان', purpose: 'perfumes', selection_mode: 'manual', filters: {}, timer: { mode: 'none' },
    items: [{ product_id: 'pid1', product_size_id: 'ps1', name: 'عطر 1', size_label: '50 مل' }, { product_id: 'pid2', product_size_id: 'ps2', name: 'عطر 2', size_label: '50 مل' }] };
  const lib = { media: [], archive: [], savedElements: [], sectionGet: saved, updateOk: true, bodies: [], perfumes: MANY };
  const { context, page, frame, errors, calls } = await openEditor(null, lib);
  try {
    const id = await frame.evaluate(async () => (await window.ElanEditMode.execute('element.create', { kind: 'smart', ref: 'x-pc9', semanticKind: 'perfumes', layout: 'strip', per: 4 })).elementId);
    await page.evaluate((i) => window.elanLiveEditContent({ id: 'x', sectionCard: { ref: 'x-pc9', kind: 'perfumes', id: i, layout: 'strip', per: 4 } }), id);
    await page.waitForSelector(PDLG + ' .chosenPerfume');
    const dlg = page.locator(PDLG);
    assert.equal((await dlg.locator('h3').textContent()).trim(), 'تعديل محتوى كارت العطر');
    assert.equal(await dlg.locator('.chosenPerfume').count(), 2);
    assert.equal(await page.locator(PSHOW).inputValue(), 'strip', 'the layout it has now');
    assert.equal(await page.locator(PPER).inputValue(), '4');
    assert.equal(await dlg.locator('.actions .primary').textContent(), 'حفظ التعديل');
    await page.locator(PSHOW).selectOption('rows');
    await page.locator(PPER).fill('2'); await page.locator(PPER).press('Tab');
    await addPerfume(page, 2);
    await dlg.locator('.actions .primary').click();
    await page.waitForTimeout(1500);
    assert.ok(calls.includes('section.update') && !calls.includes('section.create'), 'the same record: ' + calls.join(','));
    const sent = lib.bodies.filter((x) => x.action === 'section.update')[0].body;
    assert.equal(sent.ref, 'x-pc9'); assert.deepEqual(sent.section.product_size_ids, ['ps1', 'ps2', 'ps3']); assert.equal(sent.section.purpose, 'perfumes');
    assert.deepEqual((await perfumeBlocks(frame)).map((b) => [b.ref, b.layout, b.per]), [['x-pc9', 'rows', 2]], 'the same block now lays them out as rows of two');
    assert.equal(await page.locator('dialog.sectionPanelClean').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
