const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { liveUI, editBrowser, plain } = require('./browser-fixture');
const { readEditorPage, runtimeFiles } = require('./editor-page-source.js');
const root = path.resolve(__dirname, '..');

const SB = 'https://sb.example.test';
function env() {
  // These tests describe an editor that is NOT configured for GitHub; a developer's real GITHUB_TOKEN (or a CI one) must not leak in.
  for (const name of ['GITHUB_TOKEN', 'GH_TOKEN', 'EDITOR_TARGET_BRANCH', 'EDITOR_BRANCH', 'RAILWAY_ENVIRONMENT_NAME', 'EDITOR_ENV']) delete process.env[name];
  process.env.SUPABASE_URL = SB; process.env.SUPABASE_ANON_KEY = 'anon'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  process.env.EDITOR_SITE_ORIGIN = 'https://storefront.example.test/';
}
function start() {
  const server = require('../railway/server.js');
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
function fakeSupabase(role) {
  const real = global.fetch;
  global.fetch = async (url, opts) => {
    url = String(url);
    if (url.startsWith('http://127.0.0.1')) return real(url, opts);
    let r;
    if (url.startsWith(SB + '/auth/v1/token')) r = JSON.parse(opts.body).password === 'right' ? { s: 200, j: { access_token: 'tok', refresh_token: 'ref', expires_in: 3600 } } : { s: 400, j: {} };
    else if (url.startsWith(SB + '/auth/v1/user')) r = { s: 200, j: { id: 'u1', email: 'owner@example.test' } };
    else if (url.startsWith(SB + '/rest/v1/profiles')) r = { s: 200, j: [{ id: 'u1', role }] };
    else r = { s: 500, j: {} };
    return { ok: r.s < 300, status: r.s, json: async () => r.j, text: async () => '' };
  };
  return () => { global.fetch = real; };
}
const url = (s, p) => 'http://127.0.0.1:' + s.address().port + p;
const post = (s, p, body, headers) => fetch(url(s, p), { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: JSON.stringify(body) });
const cookieOf = (r) => (r.headers.get('set-cookie') || '').split(';')[0];

test('the editor preview never defaults to the editor service itself as the storefront', () => {
  const host = require('../railway/editor-host.js');
  const previous = { origin: process.env.EDITOR_SITE_ORIGIN, domain: process.env.RAILWAY_PUBLIC_DOMAIN };
  process.env.EDITOR_SITE_ORIGIN = 'https://editor.example.test';
  process.env.RAILWAY_PUBLIC_DOMAIN = 'editor.example.test';
  try { assert.equal(host.editorSiteOrigin(), require('../lib/site-origin.js').DEFAULT_SITE_ORIGIN); }
  finally {
    if (previous.origin === undefined) delete process.env.EDITOR_SITE_ORIGIN; else process.env.EDITOR_SITE_ORIGIN = previous.origin;
    if (previous.domain === undefined) delete process.env.RAILWAY_PUBLIC_DOMAIN; else process.env.RAILWAY_PUBLIC_DOMAIN = previous.domain;
  }
});

test('the owner editor page is private: anonymous visitors only ever get the login page', async () => {
  env(); const s = await start();
  try {
    const page = await fetch(url(s, '/editor'));
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /دخول المالكة/);
    assert.doesNotMatch(html, /elan-editor-bridge/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    for (const p of ['/editor/elan-editor.html', '/editor/login.html', '/editor-guard.js', '/editor/runtime/' + runtimeFiles[0], '/api/editor-session']) {
      const r = await fetch(url(s, p));
      assert.ok(r.status === 404 || r.status === 401, p + ' -> ' + r.status);
    }
    assert.equal((await fetch(url(s, '/api/editor'))).status, 401);
  } finally { s.close(); }
});

test('only an admin can log in; the session is a browser-session cookie and logout ends it', async () => {
  env(); const s = await start(); let restore = fakeSupabase('platform_admin');
  try {
    assert.equal((await post(s, '/api/editor-login', { email: 'a@b.c', password: 'wrong' })).status, 401);
    restore(); restore = fakeSupabase('customer');
    const denied = await post(s, '/api/editor-login', { email: 'a@b.c', password: 'right' });
    assert.equal(denied.status, 403); assert.equal(denied.headers.get('set-cookie'), null);
    restore(); restore = fakeSupabase('platform_admin');
    const ok = await post(s, '/api/editor-login', { email: 'owner@example.test', password: 'right' });
    assert.equal(ok.status, 200);
    const set = ok.headers.get('set-cookie');
    assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Strict/); assert.doesNotMatch(set, /Max-Age|Expires/);
    const cookie = cookieOf(ok);

    const page = await fetch(url(s, '/editor'), { headers: { cookie } });
    const html = await page.text();
    assert.match(html, /<script src="\/editor\/runtime\/17-live-editor-bridge\.js"><\/script>/);
    assert.match(html, /ELAN_EDITOR_SITE_ORIGIN="https:\/\/storefront\.example\.test"/);
    const csp = page.headers.get('content-security-policy');
    assert.match(csp, /frame-src 'self' https:\/\/storefront\.example\.test/); assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-eval|script-src[^;]*'unsafe-inline'/);
    const runtime = await fetch(url(s, '/editor/runtime/' + runtimeFiles[0]), { headers: { cookie } });
    assert.equal(runtime.status, 200);
    assert.equal(runtime.headers.get('cache-control'), 'no-store');
    assert.match(runtime.headers.get('content-type'), /javascript/);
    assert.equal(await runtime.text(), fs.readFileSync(path.join(root, 'editor', 'runtime', runtimeFiles[0]), 'utf8'));
    for (const name of runtimeFiles.slice(1)) assert.equal((await fetch(url(s, '/editor/runtime/' + name), { headers: { cookie } })).status, 200, name);
    assert.equal((await fetch(url(s, '/api/editor-session'), { headers: { cookie } })).status, 200);

    const ticketResponse = await post(s, '/api/editor-bridge-ticket', {}, { cookie });
    const issued = await ticketResponse.json();
    assert.equal(ticketResponse.status, 200);
    assert.equal(issued.ok, true);
    assert.ok(issued.ticket);
    const bridgeClaims = require('../railway/editor-bridge-ticket.js').verify(issued.ticket);
    assert.equal(bridgeClaims.aud, 'https://storefront.example.test');
    assert.equal(bridgeClaims.role, 'platform_admin');
    assert.equal((await fetch(url(s, '/api/editor-session'), { headers: { 'x-elan-editor-ticket': issued.ticket } })).status, 200);
    assert.equal((await fetch(url(s, '/api/editor?action=state'), { headers: { 'x-elan-editor-ticket': issued.ticket } })).status, 200);
    assert.equal((await fetch(url(s, '/api/editor-upload'), { headers: { 'x-elan-editor-ticket': issued.ticket } })).status, 401);
    assert.equal((await post(s, '/api/editor-bridge-ticket', {}, { cookie, Origin: 'https://evil.example' })).status, 403);

    assert.equal((await post(s, '/api/editor-logout', {}, { cookie })).status, 200);
    assert.equal((await fetch(url(s, '/api/editor-session'), { headers: { cookie } })).status, 401);
    assert.match(await (await fetch(url(s, '/editor'), { headers: { cookie } })).text(), /دخول المالكة/);
  } finally { restore(); s.close(); }
});

test('cross-site login attempts are refused', async () => {
  env(); const s = await start(); const restore = fakeSupabase('platform_admin');
  try { assert.equal((await post(s, '/api/editor-login', { email: 'a@b.c', password: 'right' }, { Origin: 'https://evil.example' })).status, 403); }
  finally { restore(); s.close(); }
});

test('edit mode only loads inside the editor window and never talks to customers', () => {
  const boot = fs.readFileSync(path.join(root, 'edit-boot.js'), 'utf8');
  assert.match(boot, /window\.parent === window/);
  assert.match(boot, /elan_editor/);
  assert.match(boot, /edit-mode\.js/);
  const edit = fs.readFileSync(path.join(root, 'edit-mode.js'), 'utf8');
  assert.match(edit, /function editorParentOrigin\(\)/);
  assert.match(edit, /allowedEditorOrigins: \[editorParentOrigin\(\)\]/);
  assert.doesNotMatch(edit, /localStorage|sessionStorage|document\.cookie|eval\(|new Function/);
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /edit-mode|elan-host-bridge/);
  assert.match(html, /edit-boot\.js/);
});

test('free-form edits are validated and resolved per screen size', () => {
  const ED = require('../design-schema.js');
  const ok = ED.normalize({ version: 1, edits: { all: { 'sec:brands:title': { text: { ar: 'س' }, style: { color: '#aa2222', fontSize: 30 } } }, mobile: { 'card:abc': { dx: 12.6, dy: -5, w: 120 } } } }, { strict: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.design.edits.mobile['card:abc'].dx, 13);
  assert.equal(ED.deviceOf(500), 'mobile'); assert.equal(ED.deviceOf(800), 'tablet'); assert.equal(ED.deviceOf(1300), 'desktop');
  assert.equal(ED.editFor(ok.design, 'mobile', 'card:abc').w, 120);
  assert.equal(ED.editFor(ok.design, 'desktop', 'card:abc'), null);
  const bad = [
    { all: { 'x y': { dx: 1 } } }, { watch: {} }, { all: { 'sec:brands': { dx: 99999 } } },
    { all: { 'sec:brands': { style: { color: 'red' } } } }, { all: { 'sec:brands': { style: { backgroundImage: 'url(x)' } } } },
    { all: { 'sec:brands': { html: '<img onerror=1>' } } }, { all: { 'sec:brands': { w: 2 } } }
  ];
  bad.forEach((e) => assert.equal(ED.normalize({ version: 1, edits: e }, { strict: true }).ok, false, JSON.stringify(e)));
  assert.equal(ED.isEmpty(ED.normalize({ version: 1, edits: { all: { hero: { hidden: true } } } }).design), false);
  assert.ok(Buffer.byteLength(ED.serialize(ok.design)) < ED.LIMITS.bytes);
});

test('the original editor look options (fonts, 3D effects, left/right) are accepted and nothing else is', () => {
  const ED = require('../design-schema.js');
  const ok = ED.normalize({ version: 1, edits: { all: { 'sec:brands:title': { style: { fontFamily: 'Georgia', effect: 'gold', align: 'left', fontSize: 40 } } } } }, { strict: true });
  assert.equal(ok.ok, true);
  for (const style of [{ fontFamily: 'Comic Sans' }, { effect: 'neon' }, { fontFamily: 'x;}body{display:none' }]) {
    assert.equal(ED.normalize({ version: 1, edits: { all: { hero: { style } } } }, { strict: true }).ok, false, JSON.stringify(style));
  }
});

test('the editor page wires the original context menu, format dialog and header to the platform', () => {
  const html = readEditorPage();
  for (const label of ['إنشاء سيكشن', 'إنشاء كارت براند', 'إنشاء كارت عطر', 'نسخ العنصر', 'حذف العنصر إلى الأرشيف', 'تنسيق النص: الخط • اللون • الحجم • 3D']) assert.ok(html.includes(label), label);
  assert.match(html, /showLiveMenu/);
  const edit = fs.readFileSync(path.join(root, 'edit-mode.js'), 'utf8');
  assert.match(edit, /hostApi\.context/);
});

test('the menu is built from a tool registry so new capabilities are one register() call', () => {
  const edit = fs.readFileSync(path.join(root, 'edit-mode.js'), 'utf8');
  assert.match(edit, /window\.ElanEditTools = \{ register: registerTool/);
  for (const label of ['تنسيق النص: الخط • اللون • الحجم • 3D', 'إنشاء نص', 'نسخ العنصر']) assert.ok(edit.includes(label), label);
  assert.match(edit, /function registerTool\(t\)/);
  assert.match(edit, /case 'tool\.run'/);
  const html = readEditorPage();
  assert.match(html, /\(info\.tools\|\|\[\]\)\.forEach/); // the host sends tools on the context message, not on the selected element
  assert.match(html, /runLive\('tool\.run'/);
  const ui = liveUI();
  ui.run("showLiveMenu({x:12,y:34,element:{id:'hero'},tools:[{id:'move',label:'تحريك',enabled:true},{id:'edit_text',label:'نص',enabled:false}]})");
  const buttons = ui.context.menu.querySelectorAll('button');
  assert.equal(buttons.length, 2);
  assert.equal(buttons[1].disabled, true);
  buttons[1].click();
  assert.equal(ui.calls.length, 0);
  buttons[0].click();
  assert.deepEqual(plain(ui.calls[0]), ['tool.run', { id: 'move', elementId: 'hero', at: { x: 12, y: 34 } }]);
  const bridge = fs.readFileSync(path.join(root, 'elan-host-bridge.js'), 'utf8');
  for (const action of ['tool.run', 'element.nudge', 'page.getState', 'element.select', 'element.edit', 'page.markSaved']) assert.ok(bridge.includes(action), action);
});

test('moving is a direct pointer drag with no separate move tool or arrow controls', () => {
  const edit = fs.readFileSync(path.join(root, 'edit-mode.js'), 'utf8');
  assert.match(edit, /var e, mode = 'move'/);
  assert.match(edit, /Geometry\.move\(g\.r, g\.b/);
  assert.match(edit, /if \(!g\.moved\) return;/);
  assert.doesNotMatch(edit, /registerTool\(\{ id: 'move'/);
  assert.match(edit, /window\.addEventListener\('pointerup'/);
  assert.doesNotMatch(edit, /Arrow(Left|Right|Up|Down)/);
  const html = readEditorPage();
  assert.doesNotMatch(html, /openMovePad|movePad/);
});

test('media deletion is enabled for source media and clears all device overrides', () => {
  const edit = fs.readFileSync(path.join(root, 'edit-mode.js'), 'utf8');
  assert.match(edit, /current\.media && current\.media\.src/);
  assert.match(edit, /blk\.src \|\| blk\.image/);
  assert.match(edit, /delete entry\.media/);
  assert.match(edit, /delete entry\.style\.media/);
  assert.match(edit, /delete entry\.style\.fit/);
  assert.match(edit, /block\.type === 'image' \|\| block\.type === 'video'/);
});

test('touch long-press opens the context tools while a moving finger cancels the press', () => {
  const edit = fs.readFileSync(path.join(root, 'edit-mode.js'), 'utf8');
  assert.match(edit, /ev\.pointerType === 'touch'/);
  assert.match(edit, /timer: setTimeout\([\s\S]*?550\)/);
  assert.match(edit, /Math\.hypot\(ev\.clientX - touchPress\.x, ev\.clientY - touchPress\.y\) > 8/);
  assert.match(edit, /openMenu\(\{ x: touchPress\.x, y: touchPress\.y/);   // openMenu sends hostApi.context and remembers the menu is open
  assert.match(edit, /suppressContextUntil = Date\.now\(\) \+ 900/);
  assert.match(edit, /window\.addEventListener\('pointercancel'/);
});

test('inner pages keep their own edits, separate from the home page', async () => {
  const ED = require('../design-schema.js');
  const r = ED.normalize({ version: 1, pages: { 'brand:AMOUAGE': { edits: { desktop: { 'pg:title': { dx: 90, dy: 50 } } } } } }, { strict: true });
  assert.equal(r.ok, true);
  assert.equal(r.design.edits, undefined);
  assert.equal(r.design.pages['brand:AMOUAGE'].edits.desktop['pg:title'].dx, 90);
  assert.equal(ED.editFor(r.design.pages['brand:AMOUAGE'], 'desktop', 'pg:title').dy, 50);
  assert.equal(ED.isEmpty(r.design), false);
  assert.equal(ED.normalize({ version: 1, pages: { 'brand:X': { edits: { all: { 'bad id': { dx: 1 } } } } } }, { strict: true }).ok, false);
  assert.equal(ED.normalize({ version: 1, pages: { 'evil:page': { edits: {} } } }, { strict: true }).ok, false);
  assert.equal(ED.serialize(JSON.parse(ED.serialize(r.design))), ED.serialize(r.design));
  const b = await editBrowser();
  b.document.body.classList.add('inner');
  b.context.P = [{ k: 'brand', n: 'AMOUAGE' }];
  b.document.getElementById('view').innerHTML = '<h3>AMOUAGE</h3>';
  const title = b.layer.elements().find((e) => e.kind === 'title' && e.id.startsWith('pg:'));
  await b.mode.execute('element.move', { elementId: title.id, dx: 90, dy: 50 });
  const snapshot = b.mode.state();
  assert.equal(snapshot.design.edits, undefined);
  assert.equal(snapshot.design.pages['brand:AMOUAGE'].edits.desktop[title.id].dy, 50);
  assert.equal(title.el.style.transform, 'translate(90px,50px)');
  b.context.P = [{ k: 'brand', n: 'ARMAF' }]; b.layer.applyEdits();
  assert.equal(title.el.style.transform, '', 'another brand must not inherit the previous brand layout');
  b.context.P = [{ k: 'brand', n: 'AMOUAGE' }]; b.layer.applyEdits();
  assert.equal(title.el.style.transform, 'translate(90px,50px)');
  await b.mode.execute('history.undo');
  assert.equal(title.el.style.transform, '', 'undo must restore the unedited page');
});

test('edit mode selects on a click, enters a dynamic page from the menu, and tracks which page is being edited', () => {
  const edit = fs.readFileSync(path.join(root, 'edit-mode.js'), 'utf8');
  assert.match(edit, /function dynamicTarget\(e\)/);
  assert.match(edit, /function enterPage\(e\)/);
  assert.match(edit, /window\.go\(g, e\.el\)/);
  assert.match(edit, /id: 'go_back'/);
  assert.match(edit, /id: 'go_home'/);
});

test('editor data requires authentication and the retired records endpoint stays unavailable', async () => {
  env(); const s = await start(); const restore = fakeSupabase('platform_admin');
  try {
    assert.equal((await fetch(url(s, '/api/editor-data'))).status, 401);
    assert.equal((await post(s, '/api/editor-data', { action: 'library.get' })).status, 401);
    assert.equal((await fetch(url(s, '/api/editor-records'))).status, 404);
  } finally { restore(); s.close(); }
});
