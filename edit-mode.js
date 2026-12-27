/* Élan Scents — visual edit mode (admin only, runs only inside the Élan Editor window).
   Everything here happens in this tab's memory. Nothing reaches customers or GitHub until the editor
   asks for the design (page.getState) and saves it through the server, which checks the admin again. */
(function () {
  'use strict';
  var layer = window.ElanDesignLayer, ED = window.ElanDesign, Bridge = window.ElanHostBridge;
  var Geometry = window.ElanEditorGeometry || {
    move: function (rect, base, delta) { return { dx: Math.round(base.dx + delta.x), dy: Math.round(base.dy + delta.y) }; },
    resize: function (width, height, dw, dh) { return { w: Math.max(40, Math.round(width + dw)), h: Math.max(30, Math.round(height + dh)) }; }
  };
  if (!layer || !ED || !Bridge || window.parent === window) return;

  var work = null, baseJson = '', baseRevision = null, hostApi = null, selectedId = null, dirty = false, bridgeTicket = '', bridgeSession = '', readOnly = false;
  var undoStack = [], redoStack = [], editing = null, gesture = null, pendingMedia = null, touchPress = null, suppressContextUntil = 0;
  var SECTIONS_NAMES = { section: 1 };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  /* The dimensions chosen in the editor: a common shape ({ ratio: [16, 9] }), turned into a size at a width (the width an element has now, or a new element's usual one).
     Anything else is refused before anything is created. The size is scaled down (same shape) to the room the element has when it is wider than that. */
  function sizeArg(v, width, id) {
    if (v === undefined || v === null) return null;
    /* «نفس شكل الصورة / الفيديو»: the shape the element's own picture or video has (its pixels, read when it is applied). */
    if (v && v.media) {
      var own = id && layer.mediaSize ? layer.mediaSize(entryById(id)) : null, fromMedia = own && Geometry.sizeFromRatio ? Geometry.sizeFromRatio(own.w, own.h, width || baseWidth(id)) : null;
      if (!fromMedia) throw new Error('العنصر ده مفيهوش صورة أو فيديو ظاهر.');
      return fromMedia;
    }
    var a = Math.round(+(v && v.ratio && v.ratio[0])), b = Math.round(+(v && v.ratio && v.ratio[1]));
    var made = a >= 1 && a <= 100 && b >= 1 && b <= 100 && Geometry.sizeFromRatio ? Geometry.sizeFromRatio(a, b, width || baseWidth(null)) : null;
    if (!made) throw new Error('أبعاد غير صالحة.');
    return made;
  }
  /* What the chooser shows: the common shapes (ratios) as examples, and the size the element has right now marked among them (owner, 2026-11-22: he must see the current size before
     choosing another). The shape the element has is marked when it is one of the list; when it is none of them its own size is put first, marked, and choosing it changes nothing.
     An element that has a picture or a video also gets «نفس شكل الصورة / الفيديو» first: the one shape that shows the whole picture with nothing left over around it (2026-11-11). */
  function currentSize(about) {
    var e = about && about.id && entryById(about.id), r;
    if (!e || !e.el || typeof e.el.getBoundingClientRect !== 'function') return null;
    try { r = e.el.getBoundingClientRect(); } catch (_) { return null; }
    var w = Math.round(r.width), h = Math.round(r.height);
    return w > 0 && h > 0 ? { w: w, h: h } : null;
  }
  function sizeGroups(about) {
    if (!Geometry.RATIOS) return [];
    var cur = currentSize(about), now = cur && Geometry.ratioName ? Geometry.ratioName(cur.w, cur.h) : '';
    var sizes = Geometry.RATIOS.map(function (r) { var d = { ratio: [r.w, r.h], label: r.label }; if (now === r.w + ':' + r.h) d.current = true; return d; });
    var own = about && about.id && layer.mediaSize ? layer.mediaSize(entryById(about.id)) : null;
    if (own) {
      var same = { media: true, ratio: [own.w, own.h], label: own.video || about.type === 'video' ? 'نفس شكل الفيديو' : 'نفس شكل الصورة' };
      if (cur && Math.abs((cur.w / cur.h) / (own.w / own.h) - 1) <= 0.01 + 0.5 / Math.min(cur.w, cur.h)) same.current = true;
      sizes.unshift(same);
    }
    if (cur && !now && !sizes.some(function (z) { return z.current; })) sizes.splice(own ? 1 : 0, 0, { keep: true, current: true, w: cur.w, h: cur.h, ratio: [cur.w, cur.h], label: 'المقاس الحالي' });   // right after «نفس شكل الصورة», which stays first
    var group = { id: 'ratio', label: 'أبعاد شائعة (أمثلة)', sizes: sizes };
    if (cur) group.current = { w: cur.w, h: cur.h, shape: now };
    return [group];
  }
  /* The width an element can really use: the inside of the box it sits in (its padding left out). A new element has no box yet, so it is the one the page puts new blocks in. */
  function roomOf(box) {
    var inside = box && box.clientWidth;
    if (!inside) return 0;
    try { var cs = getComputedStyle(box); inside -= (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0); } catch (_) { /* no styles: the whole width */ }
    return inside;
  }
  function roomFor(id) {
    var e = id && entryById(id), box = e && e.el && e.el.parentElement;
    if (!box) box = document.body.classList.contains('inner') ? document.getElementById('view') : document.getElementById('main');
    return roomOf(box) || document.documentElement.clientWidth || window.innerWidth;
  }
  function fitFor(size, id) {
    return (Geometry.fitSize && Geometry.fitSize(size, roomFor(id))) || size;
  }
  /* The width a common shape is made at: an element that exists keeps the width it has now (only its height follows the shape); a new one takes the room
     it has, up to 480 pixels, so on a phone it is a full-width block. */
  function baseWidth(id) {
    var saved = id && work && work.edits && work.edits[device()] && work.edits[device()][id];   // a width it was already given on this screen size wins over what is drawn
    if (saved && saved.w) return saved.w;
    var e = id && entryById(id), w = e && e.el && e.el.getBoundingClientRect().width;
    return w ? Math.round(w) : Math.min(480, roomFor(null));
  }
  /* "Back to the original size": the fixed width and height chosen on this screen size are dropped. */
  function clearSize(id) {
    mutate(function () { var t = edit(device(), id); delete t.w; delete t.h; });
    return null;
  }
  function applySize(id, size) {
    var s = fitFor(sizeArg(size, baseWidth(id), id), id);
    mutate(function () { var t = edit(device(), id); t.w = s.w; t.h = s.h; });
    return { w: s.w, h: s.h };
  }
  function lang() { return document.documentElement.lang === 'en' ? 'en' : 'ar'; }
  function device() { return ED.deviceOf(window.innerWidth); }
  function rid() { var a = new Uint8Array(5); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return (b % 36).toString(36); }).join(''); }
  function editorFetch(url, options) {
    options = options || {};
    options.headers = Object.assign({}, options.headers || {});
    if (bridgeTicket) options.headers['X-Elan-Editor-Ticket'] = bridgeTicket;
    options.credentials = 'same-origin'; options.cache = 'no-store';
    return fetch(url, options);
  }

  /* ---------- working design ---------- */
  function emptyDesign() { return ED.normalize({ version: ED.VERSION }).design; }
  /* The right-click menu lives in the editor window. Esc, a left click or a scroll on the page closes it, like the original editor. */
  var menuOpen = false;
  function openMenu(info) { menuOpen = true; if (hostApi) hostApi.context(info); }
  function closeMenu() { if (!menuOpen) return; menuOpen = false; if (hostApi && hostApi.menuClose) hostApi.menuClose(); }
  function setDirty(v) { if (!!v === dirty) return; dirty = !!v; if (hostApi) hostApi.dirty(dirty); }
  function checkDirty() { setDirty(JSON.stringify(work) !== baseJson); }
  function entries() { return layer.elements(); }
  function entryById(id) { var l = entries(); for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; }
  function scopes() { return [work].concat(Object.keys(work.pages || {}).map(function (key) { return work.pages[key]; })); }
  /* Where an edit made on an inner page goes: that page alone ('page'), or the default page of its kind ('default':
     every product page, every brand page, every store page). Leaving the page puts it back to 'page' so a stray edit never reaches all pages. */
  var scopeMode = 'page', scopeModeKey = null;
  function defaultKey() { var k = layer.pageKey(); return k ? ED.defaultKeyOf(k) : null; }
  function editingDefault() {
    if (scopeMode !== 'default') return false;
    if (scopeModeKey !== layer.pageKey() || !defaultKey()) { scopeMode = 'page'; return false; }
    return true;
  }
  function inPage(id) {
    var e = entryById(id), view = document.getElementById('view');
    return e && view && view.contains(e.el) && ED.isPageKey(layer.pageKey()) ? e : null;
  }
  function pageScope(id, create) {
    if (!inPage(id)) return work;
    var key = editingDefault() ? defaultKey() : layer.pageKey();
    if (create) { work.pages = work.pages || {}; work.pages[key] = work.pages[key] || { blocks: [] }; }
    return work.pages && work.pages[key];
  }
  /* The id an element is saved under in the scope being edited: its page-independent id on a default page, its own id otherwise. */
  function scopeId(id) { var e = inPage(id); return e && e.did && editingDefault() ? e.did : id; }
  /* Every id this element may be saved under (its own, and its default-page id), for removing what was saved for it. */
  function keysOf(id) { var e = entryById(id); return e && e.did && e.did !== id ? [id, e.did] : [id]; }
  function edit(dev, id) {
    var scope = pageScope(id, true), sid = scopeId(id); scope.edits = scope.edits || {};
    var b = scope.edits[dev] = scope.edits[dev] || {}; return (b[sid] = b[sid] || {});
  }
  function mergeEdit(base, over) { return over ? Object.assign({}, base || {}, over, { style: Object.assign({}, base && base.style, over.style) }) : base; }
  function tidyScope(scope) {
    if (!scope.edits) return;
    Object.keys(scope.edits).forEach(function (dev) {
      Object.keys(scope.edits[dev]).forEach(function (id) {
        var e = scope.edits[dev][id];
        if (e.style && !Object.keys(e.style).length) delete e.style;
        if (!Object.keys(e).length) delete scope.edits[dev][id];
      });
      if (!Object.keys(scope.edits[dev]).length) delete scope.edits[dev];
    });
    if (!Object.keys(scope.edits).length) delete scope.edits;
  }
  /* A group nobody is in any more is dropped (the last card of it went), and a card never names a group that is not there. */
  function tidyGroups() {
    if (!work.groups) return;
    var used = {};
    (work.blocks || []).forEach(function (b) { if (b.group && work.groups[b.group]) used[b.group] = true; else if (b.group) delete b.group; });
    Object.keys(work.groups).forEach(function (id) { if (!used[id]) delete work.groups[id]; });
    if (!Object.keys(work.groups).length) delete work.groups;
  }
  function tidy() {
    tidyGroups();
    scopes().forEach(tidyScope);
    Object.keys(work.pages || {}).forEach(function (key) { var pg = work.pages[key]; if (!(pg.blocks || []).length && !pg.edits && !pg.cardOrder) delete work.pages[key]; });
    if (work.pages && !Object.keys(work.pages).length) delete work.pages;
  }

  function mutate(fn) {
    undoStack.push(JSON.stringify(work)); if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
    fn(work); tidy();
    checkDirty();
    repaint();
  }
  function repaint() { (layer.set || layer.setDesign)(work, { editing: true }); reselect(); }

  function undo() { if (!undoStack.length) return false; redoStack.push(JSON.stringify(work)); work = JSON.parse(undoStack.pop()); checkDirty(); repaint(); return true; }
  function redo() { if (!redoStack.length) return false; undoStack.push(JSON.stringify(work)); work = JSON.parse(redoStack.pop()); checkDirty(); repaint(); return true; }

  /* The order of sections and extra blocks exactly as they appear now. */
  function fullOrder() {
    var main = document.getElementById('main'), seq = [];
    layer.topNodes(main).forEach(function (c) {
      if (c.hasAttribute('data-elan-custom')) seq.push(c.getAttribute('data-elan-id'));
      else if (c.tagName === 'SECTION' && c.id && ED.BUILTIN.indexOf(c.id) !== -1) seq.push(c.id);
    });
    return seq;
  }
  function sectionOf(id) {
    var m = /^sec:([a-z]+)/.exec(id || '');
    if (m) return m[1];
    var e = entryById(id), s = e && e.el.closest('section[id]');
    return s ? s.id : (/^x-/.test(id || '') ? id : null);
  }

  /* ---------- overlay ---------- */
  var root = document.createElement('div');
  root.id = 'elan-eo-root';
  root.innerHTML = '<style>' +
    '#elan-eo-root{position:fixed;inset:0;pointer-events:none;z-index:2147483000;font-family:"IBM Plex Sans Arabic",system-ui,sans-serif;direction:rtl}' +
    '#elan-eo-root *{box-sizing:border-box}' +
    '.eo-box{position:fixed;outline:2px solid #c8962a;background:transparent;display:none}' +
    '.eo-h{position:absolute;width:13px;height:13px;right:-6px;bottom:-6px;background:#c8962a;border-radius:3px;cursor:nwse-resize;pointer-events:auto;touch-action:none}' +
    '.eo-msg{position:fixed;bottom:12px;left:50%;transform:translateX(-50%);background:#29251c;color:#fff;padding:8px 14px;border-radius:9px;font-size:13px;display:none;max-width:90vw;pointer-events:none}' +
    '.eo-dlg{position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.35);pointer-events:auto}' +
    '.eo-dlg>div{background:#fff;border:1px solid #c2a66a;border-radius:12px;padding:16px;width:min(420px,92vw);font-size:13px}' +
    '.eo-dlg input[type=text]{width:100%;padding:7px;border:1px solid #c2a66a;border-radius:7px;direction:ltr;margin:8px 0}' +
    '.eo-dlg button{font:inherit;padding:6px 12px;border:1px solid #c2a66a;border-radius:7px;background:#fff;cursor:pointer;margin-inline-end:6px}' +
    '.eo-size{position:fixed;display:none;background:#29251c;color:#fff;border:1px solid #c8962a;padding:3px 9px;border-radius:7px;font-size:12px;direction:ltr;white-space:nowrap;pointer-events:none;font-variant-numeric:tabular-nums}' +
    '.eo-tag{position:absolute;top:-24px;right:-2px;background:#c8962a;color:#fff;font-size:11px;padding:2px 8px;border-radius:5px 5px 0 0;white-space:nowrap;pointer-events:none}' +
    '.eo-drop{position:fixed;display:none;background:#b48b38;border-radius:3px;box-shadow:0 0 0 3px rgba(180,139,56,.28);pointer-events:none}' +
    '.eo-place{position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#29251c;color:#fff;border:1px solid #c8962a;padding:9px 16px;border-radius:9px;font-size:13px;display:none;max-width:92vw;text-align:center;pointer-events:none}' +
    'html.eo-placing,html.eo-placing *{cursor:crosshair !important}' +
    '[contenteditable]{outline:2px dashed #c8962a;outline-offset:2px}' +
    '</style><div class="eo-drop"></div><div class="eo-place"></div><div class="eo-box"><span class="eo-tag"></span><i class="eo-h" data-h="se" title="اسحب لتكبير أو تصغير العنصر"></i></div><div class="eo-size"></div><div class="eo-msg"></div>' +
    '<div class="eo-dlg"><div><b class="eo-dt"></b><input type="text" class="eo-di" dir="ltr"><p class="eo-dh" style="margin:0 0 8px;color:#7a6a52"></p><button class="eo-ok">تأكيد</button><button class="eo-no">إلغاء</button></div></div>';
  document.body.appendChild(root);

  var tagEl = root.querySelector('.eo-tag');
  var dropEl = root.querySelector('.eo-drop');
  var sizeEl = root.querySelector('.eo-size');
  var handleEl = root.querySelector('.eo-h');
  var box = root.querySelector('.eo-box'), msgEl = root.querySelector('.eo-msg'), dlg = root.querySelector('.eo-dlg');

  var msgTimer = null;
  function say(text) { msgEl.textContent = text; msgEl.style.display = 'block'; clearTimeout(msgTimer); msgTimer = setTimeout(function () { msgEl.style.display = 'none'; }, 3500); }

  function ask(title, hint, value) {
    return new Promise(function (resolve) {
      root.querySelector('.eo-dt').textContent = title;
      root.querySelector('.eo-dh').textContent = hint || '';
      var input = root.querySelector('.eo-di'); input.value = value || '';
      dlg.style.display = 'flex'; input.focus();
      function done(v) { dlg.style.display = 'none'; input.removeEventListener('keydown', onKey); root.querySelector('.eo-ok').onclick = root.querySelector('.eo-no').onclick = null; resolve(v); }
      function onKey(ev) { if (ev.key === 'Enter') { ev.preventDefault(); done(input.value.trim()); } else if (ev.key === 'Escape') { ev.preventDefault(); done(null); } }
      input.addEventListener('keydown', onKey);
      root.querySelector('.eo-ok').onclick = function () { done(input.value.trim()); };
      root.querySelector('.eo-no').onclick = function () { done(null); };
    });
  }

  function placeBox() {
    var e = selectedId && entryById(selectedId);
    if (!e || (e.el.style.display === 'none')) { box.style.display = 'none'; return; }
    var r = e.el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px'; box.style.top = r.top + 'px'; box.style.width = r.width + 'px'; box.style.height = r.height + 'px';
    tagEl.textContent = e.name || e.id;
    tagEl.style.top = r.top < 30 ? '2px' : '-24px';
    /* the element grows towards the end of its line, so that is the corner to pull: left on an Arabic page, right on an English one */
    var rtl = true; try { rtl = getComputedStyle(e.el).direction !== 'ltr'; } catch (_) { /* the usual page direction */ }
    handleEl.setAttribute('data-h', rtl ? 'sw' : 'se');
    /* straddling the corner, but pulled inside it when the element reaches the edge of the screen (a full-width element would have half of it cut off) */
    var edge = rtl ? (r.left < 10 ? '3px' : '-6px') : (document.documentElement.clientWidth - r.right < 10 ? '3px' : '-6px');
    handleEl.style.left = rtl ? edge : 'auto'; handleEl.style.right = rtl ? 'auto' : edge; handleEl.style.cursor = rtl ? 'nesw-resize' : 'nwse-resize';
    handleEl.style.bottom = r.bottom > window.innerHeight - 10 ? '3px' : '-6px';
  }
  function rgbToHex(c) {
    var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
    if (!m) return '#000000';
    return '#' + [m[1], m[2], m[3]].map(function (n) { return ('0' + (+n).toString(16)).slice(-2); }).join('');
  }
  function cur(id) {
    var out = ED.editFor(work, device(), id) || {}, e = inPage(id), dkey = e && e.did && defaultKey();
    var dscope = dkey && work.pages && work.pages[dkey], pscope = e && work.pages && work.pages[layer.pageKey()];
    /* site-wide, then the default page, then the page's own; while the default page is being edited the page's own look is left out */
    if (dscope) out = mergeEdit(out, ED.editFor(dscope, device(), e.did));
    if (pscope && !editingDefault()) out = mergeEdit(out, ED.editFor(pscope, device(), id));
    return out;
  }
  /* What the editor needs to know about an element: the original editor's type names plus its current look. */
  var TYPE_OF = { section: 'section', title: 'text', 'top-bar': 'text', 'hero-text': 'text', hero: 'section', 'hero-counters': 'text', card: 'card', block: 'block', 'text-area': 'text', 'strip-name': 'text', group: 'section', 'image-el': 'image' };
  function rowFacts(e) {
    var can = (e.kind === 'section' || e.kind === 'block') && inMain(e.el), prev = can ? rowPrevOf(e) : null, mine = can ? rowOf(e.el) : null;
    return { can: !!can, prev: prev ? prev.id : null, with: !!(prev && mine && rowOf(prev.el) === mine), inRow: !!mine };
  }
  function info(e) {
    if (!e) return null;
    var node = layer.textTarget(e) || e.el, cs = getComputedStyle(node), current = cur(e.id), st = current.style || {};
    var blk = work.blocks.filter(function (b) { return b.id === e.id; })[0];
    var type = blk ? ({ text: 'text_block', banner: 'banner', image: 'image' })[blk.type] : (TYPE_OF[e.kind] || 'text');
    if (blk && blk.type === 'image' && ED.isVideoUrl && ED.isVideoUrl(blk.src)) type = 'video';
    var shown = mediaOf(e), media = shown.url, rf = rowFacts(e);
    return {
      id: e.id, name: e.name, kind: e.kind, type: type, text: String(node.textContent || '').trim().slice(0, 120), media: media, hasMedia: shown.has, canText: !!layer.textTarget(e), textId: textProxy(e), copyKind: blk ? null : copyKindOf(e), isBlock: !!blk, sectionCard: blk && (isMediaCard(blk) || isPerfumesCard(blk)) ? { ref: blk.ref, kind: blk.kind, id: blk.id, layout: blk.layout, per: blk.per, title: blk.title || null, group: groupInfo(blk) } : null, dynamic: !!dynamicTarget(e), canRow: rf.can, rowPrev: rf.prev, rowWithPrev: rf.with, inRow: rf.inRow,
      style: {
        fontFamily: st.fontFamily || (cs.fontFamily || '').split(',')[0].replace(/["']/g, '').trim(),
        fontSize: st.fontSize || Math.round(parseFloat(cs.fontSize) || 16),
        color: st.color || rgbToHex(cs.color), background: st.background || (function (c) { return !c || c === 'transparent' || /,\s*0\)$/.test(c) ? '' : rgbToHex(c); })(getComputedStyle(e.el).backgroundColor),
        align: st.align || ({ start: 'right', end: 'left', center: 'center', left: 'left', right: 'right' })[cs.textAlign] || 'right',
        effect: st.effect || 'none'
      }
    };
  }
  /* What an element shows today as its own picture or video, and the rule built on it: a picture or a video is only ever added to
     an element that shows none (its white base); one that is still there has to be deleted first, so replaced files never pile up
     on the platform. A card's own artwork counts as its picture. Nothing is deleted from the storage: the file stays in the library. */
  function mediaOf(e) {
    var current = cur(e.id), st = current.style || {}, blk = work.blocks.filter(function (b) { return b.id === e.id; })[0];
    var url = st.media || (current.media && current.media.src) || (blk && (blk.src || blk.image || blk.video || (blk.style && blk.style.media))) || '';
    if (url) return { has: true, url: url };
    return { has: e.kind === 'card' && !current.noMedia && !!e.el.querySelector('.artbg'), url: '' };
  }
  function mediaBusy(url) {
    var video = !!(url && ED.isVideoUrl && ED.isVideoUrl(url));
    return 'العنصر ده فيه ' + (video ? 'فيديو' : 'صورة') + ' بالفعل. ' + (video ? 'احذفه' : 'احذفيها') + ' الأول من «حذف ميديا…» أو «حذف العنصر إلى الأرشيف»، وبعدين ارفعي الجديد. كده مفيش حاجة بتتراكم على المنصة.';
  }
  function dropNoMedia(id) {
    var ids = keysOf(id);
    scopes().forEach(function (d) { Object.keys(d.edits || {}).forEach(function (dev) { ids.forEach(function (k) { var x = d.edits[dev] && d.edits[dev][k]; if (x) delete x.noMedia; }); }); });
  }

  /* An element that holds no text itself hands the keyboard edit to the text it owns: a section to its title, the hero to its headline. */
  function textProxy(e) {
    if (!e) return null;
    if (layer.textTarget(e)) return e.id;
    var tries = [e.id + ':title', e.id === 'hero' ? 'hero:magic' : null, e.id === 'about' ? 'about:p' : null];
    for (var i = 0; i < tries.length; i++) { var t = tries[i] && entryById(tries[i]); if (t && layer.textTarget(t)) return t.id; }
    return null;
  }
  function copyKindOf(e) { return e.kind === 'card' ? 'card' : (e.kind === 'title' || e.kind === 'text-area' || e.kind === 'hero-text') ? 'text' : e.kind === 'image-el' ? 'image' : null; }
  function reselect() {
    if (selectedId && !entryById(selectedId)) selectedId = null;
    placeBox();
    if (hostApi) hostApi.selection(info(selectedId && entryById(selectedId)));
  }
  function select(id) { selectedId = id; reselect(); }

  function setStyle(id, key, val) {
    mutate(function (d) {
      var e = edit('all', id); e.style = e.style || {};
      if (val === null) delete e.style[key]; else e.style[key] = val;
    });
  }
  function reorder(id, delta) {
    var key = /^sec:/.test(id) ? id.slice(4) : id, seq = fullOrder(), i = seq.indexOf(key), j = i + delta;
    if (i < 0 || j < 0 || j >= seq.length) return;
    mutate(function (d) { seq.splice(i, 1); seq.splice(j, 0, key); d.order = seq; });
  }
  function resetElement(id) { var ids = keysOf(id); mutate(function () { scopes().forEach(function (d) { if (d.edits) Object.keys(d.edits).forEach(function (dev) { ids.forEach(function (k) { delete d.edits[dev][k]; }); }); }); }); }
  function archive(id) {
    if (id === 'hero') {
      /* The hero is the page's white base: it keeps its room. Deleting it deletes what sits on top of it, and the white base returns. */
      var h = entryById('hero');
      if (!h || !mediaOf(h).has) { say('الواجهة بيضاء أصلاً، مفيش ميديا عليها تتحذف.'); return; }
      return deleteMedia({ id: 'hero' });
    }
    mutate(function () { edit('all', id).archived = true; }); selectedId = null; reselect(); say('اتحط في الأرشيف. تقدر ترجّعه من الأرشيف.');
  }

  /* ---------- picking, drag, resize, text ---------- */
  function inUi(t) { return t && t.nodeType === 1 && root.contains(t); }
  function pick(x, y) {
    var map = new Map(); entries().forEach(function (e) { map.set(e.el, e); });
    var stack = document.elementsFromPoint(x, y), best = null;
    for (var i = 0; i < stack.length; i++) { var e = map.get(stack[i]); if (e) { best = e; break; } }
    return best;
  }

  /* Where the element is drawn now: for a card in a strip that can differ from the saved offset (the strip limits it), and the next move starts from what is seen. */
  function base(id) {
    var en = entryById(id), shown = en && en.el && en.el.__elanApplied;
    if (shown) return { dx: shown.dx, dy: shown.dy };
    var e = cur(id); return { dx: e.dx || 0, dy: e.dy || 0 };
  }

  /* ---------- automatic displacement (the original editor's flow) ----------
     Cards (inside their strip) and the page's sections and extra blocks sit in the page's own flow. Dropping one between others
     puts it there and every other one shifts to make room, and the new order is saved. Titles, texts, the hero and the footer
     parts are free-form: they only move by an offset. Hold Alt while dragging to place a flow element freely instead. */
  /* A section or block of the page: a child of #main, or a member of a row inside it. */
  function inMain(el) {
    var main = document.getElementById('main'), p = el && el.parentNode;
    return !!(main && p && (p === main || (p.hasAttribute && p.hasAttribute('data-elan-row') && p.parentNode === main)));
  }
  function rowOf(el) { var p = el && el.parentNode; return p && p.hasAttribute && p.hasAttribute('data-elan-row') ? p : null; }
  /* The thing before this one in the page, if any (the one a «جنب اللي فوقه» row would start with). */
  function rowPrevOf(e) {
    var main = document.getElementById('main'), list = main ? layer.topNodes(main) : [], at = list.indexOf(e.el), all = entries(), n, hit;
    for (at = at - 1; at >= 0; at--) {
      n = list[at];
      hit = all.filter(function (x) { return x.el === n && (x.kind === 'section' || x.kind === 'block'); })[0];
      if (hit && boxOf(n)) return hit;
    }
    return null;
  }
  /* Rows (design-layer.js): an element saved with {beside: id} sits in the same row as that one. Taking an element out of its row keeps the others together. */
  function unlinkRow(d, id) {
    ['all', device()].forEach(function (dev) {
      var b = d.edits && d.edits[dev]; if (!b) return;
      var mine = b[id], up = mine && mine.beside;
      if (mine) delete mine.beside;
      var kids = Object.keys(b).filter(function (k) { return b[k] && b[k].beside === id; });
      kids.forEach(function (k, n) { if (up) b[k].beside = up; else if (n === 0) delete b[k].beside; else b[k].beside = kids[0]; });
    });
  }
  function hasOwnBeside(id) { return ['all', device()].some(function (dev) { var b = work.edits && work.edits[dev]; return !!(b && b[id] && b[id].beside); }); }
  function dropOffsets(id) { ['all', device()].forEach(function (dev) { var b = work.edits && work.edits[dev]; if (b && b[id]) { delete b[id].dx; delete b[id].dy; } }); }
  var ROW_MAX = 4;
  function joinRow(id) {
    var e = entryById(id), prev = e && inMain(e.el) ? rowPrevOf(e) : null;
    if (!prev) { say('مفيش عنصر فوقه يتحط جنبه.'); return null; }
    var row = rowOf(prev.el);
    if (row && row === rowOf(e.el)) { say('هو في نفس الصف أصلًا.'); return null; }
    if (row && row.children.length >= ROW_MAX) { say('الصف ممتلئ: ' + ROW_MAX + ' عناصر على الأكثر.'); return null; }
    mutate(function () {
      if (hasOwnBeside(id)) unlinkRow(work, id);
      edit(device(), id).beside = scopeId(prev.id);
      dropOffsets(id);
    });
    say('اتحط في صف واحد جنب اللي فوقه. المسافات بين الصفوف وبين العناصر ثابتة من تنسيق المنصة.');
    return { row: true };
  }
  /* «ظبّط المسافات» (owner, 13 Nov 2026, the simple version): one pass that puts the page on the platform's fixed gaps.
     1) Whole sections and blocks lose their free offsets (a section pulled up or sideways by hand is what made the gaps uneven).
     2) Two things that SAT side by side only because of those offsets (the same height band, no overlap, in page order) become a real row, the same
        {beside} the menu writes; a row holds four at most.
     It is one undo step and nothing is published until Save. No preview and no button of its own to go back: «تراجع» does it. */
  function fixSpacing() {
    var main = document.getElementById('main'); if (!main) return null;
    var all = entries(), dev = device(), list = [];
    layer.topNodes(main).forEach(function (n) {
      var hit = all.filter(function (x) { return x.el === n && (x.kind === 'section' || x.kind === 'block'); })[0];
      if (hit && boxOf(n) && !(n.parentNode && n.parentNode.hasAttribute && (n.parentNode.hasAttribute('data-elan-group-box') || (n.parentNode.classList && (n.parentNode.classList.contains('elan-pager-track') || n.parentNode.classList.contains('elan-car-track')))))) list.push(hit);   // the cards of a group are laid out by the group, not joined into rows
    });
    var mw = main.getBoundingClientRect().width || 0, joins = [], run = 1, i;
    function offset(id) { return ['all', dev].some(function (d) { var b = work.edits && work.edits[d], t = b && b[id]; return !!(t && (t.dx || t.dy)); }); }
    for (i = 1; i < list.length; i++) {
      var p = list[i - 1], e = list[i], rp = p.el.getBoundingClientRect(), re = e.el.getBoundingClientRect();
      var band = Math.min(rp.bottom, re.bottom) - Math.max(rp.top, re.top), across = Math.min(rp.right, re.right) - Math.max(rp.left, re.left);
      var side = band >= 0.5 * Math.min(rp.height, re.height) && across <= 8 && rp.width <= mw * 0.85 && re.width <= mw * 0.85;
      var rowP = rowOf(p.el), together = rowP && rowP === rowOf(e.el);
      if (side && !together && !hasOwnBeside(e.id) && run < ROW_MAX && !(rowP && rowP.children.length >= ROW_MAX)) { joins.push({ id: e.id, after: p.id }); run++; }
      else run = 1;
    }
    var freed = list.filter(function (x) { return offset(x.id); });
    if (!joins.length && !freed.length) { say('المسافات مظبوطة أصلًا، مفيش حاجة تتغير.'); return { changed: 0, rows: 0, message: 'المسافات مظبوطة أصلًا، مفيش حاجة تتغير.' }; }
    mutate(function () {
      joins.forEach(function (j) { edit(dev, j.id).beside = scopeId(j.after); });
      list.forEach(function (x) { dropOffsets(x.id); });
    });
    var msg = 'ظبّطت المسافات: شلت الإزاحة اليدوية عن ' + freed.length + (freed.length === 1 ? ' عنصر' : ' عناصر') + (joins.length ? '، ورتّبت ' + joins.length + ' جنب اللي قبلهم في صفوف' : '') + '. مفيش حاجة اتنشرت لحد ما تدوس حفظ، و«تراجع» يرجّع كله مرة واحدة.';
    say(msg);
    return { changed: freed.length, rows: joins.length, message: msg };
  }
  function leaveRow(id) {
    var e = entryById(id);
    if (!e || !rowOf(e.el)) { say('العنصر ده مش في صف مع غيره.'); return null; }
    mutate(function () { unlinkRow(work, id); });
    say('رجع في صف لوحده.');
    return { row: false };
  }
  /* Dropping a section or block on the side of another one (the middle of its height, near its left or right edge) puts the two in one row: the same {beside} the menu writes.
     A full-width one has no room beside it (the menu halves two of them), and a row holds four at most. Alt keeps the old free placing. */
  function sideAt(flow, x, y) {
    var main = document.getElementById('main'), mw = main ? main.getBoundingClientRect().width : 0;
    for (var i = 0; i < flow.siblings.length; i++) {
      var s = flow.siblings[i], r = s.el.getBoundingClientRect(), row = rowOf(s.el);
      if (!(r.width > 0 && r.height > 0)) continue;
      if (row ? row.children.length >= ROW_MAX : r.width > mw * 0.85) continue;
      if (x < r.left || x > r.right || y < r.top + r.height * 0.2 || y > r.bottom - r.height * 0.2) continue;
      var edge = Math.max(24, r.width * 0.25);
      if (x <= r.left + edge) return { id: s.id, left: true, rect: r };
      if (x >= r.right - edge) return { id: s.id, left: false, rect: r };
    }
    return null;
  }
  function showSide(side) {
    var r = side.rect, bar = 5, s = dropEl.style;
    s.display = 'block'; s.top = r.top + 'px'; s.height = r.height + 'px'; s.width = bar + 'px'; s.left = ((side.left ? r.left : r.right) - bar / 2) + 'px';
  }
  function commitSide(g, side) {
    var main = document.getElementById('main'), rtl = main && getComputedStyle(main).direction === 'rtl';
    var after = side.left ? !!rtl : !rtl;                         // reading order: the left side comes next on an Arabic page, the right side on an English one
    var order = fullOrder(), moved = sectionOf(g.id), target = sectionOf(side.id), te = entryById(side.id);
    var tail = te && rowOf(te.el) ? rowOf(te.el).children.length : 0;
    if (tail >= ROW_MAX) { say('الصف ممتلئ: ' + ROW_MAX + ' عناصر على الأكثر.'); return; }
    mutate(function (d) {
      var floats = (d.blocks || []).filter(function (b) { return b.float; }).map(function (b) { return b.id; });
      unlinkRow(d, g.id); dropOffsets(g.id);
      d.order = Geometry.reorderSticky ? Geometry.reorderSticky(order, moved, target, after, floats) : Geometry.reorder(order, moved, target, after);
      if (after) edit(device(), g.id).beside = scopeId(side.id);
      else {
        var up = null; ['all', device()].forEach(function (dev) { var b = d.edits && d.edits[dev]; if (b && b[side.id] && b[side.id].beside) up = b[side.id].beside; });
        if (up) edit(device(), g.id).beside = up;
        edit(device(), side.id).beside = scopeId(g.id);
      }
    });
    say('اتحطوا في صف واحد بمسافة ثابتة من تنسيق المنصة. (Alt مع السحب = تحريك حر)');
  }
  function boxOf(el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.style.display !== 'none' ? r : null; }
  function flowOf(e) {
    if (!e) return null;
    var main = document.getElementById('main'), list = entries();
    if (e.kind === 'card' && e.el.parentNode) {
      return { type: 'card', axis: 'xy', rtl: getComputedStyle(e.el.parentNode).direction === 'rtl',
        siblings: list.filter(function (x) { return x.kind === 'card' && x.id !== e.id && x.el.parentNode === e.el.parentNode && boxOf(x.el); }) };
    }
    if ((e.kind === 'section' || e.kind === 'block') && main && inMain(e.el)) {
      return { type: 'section', axis: 'y', rtl: false,
        siblings: list.filter(function (x) { return (x.kind === 'section' || x.kind === 'block') && x.id !== e.id && inMain(x.el) && boxOf(x.el); }) };
    }
    return null;
  }
  function slotAt(flow, x, y) {
    var rects = flow.siblings.map(function (s) { var r = s.el.getBoundingClientRect(); return { id: s.id, left: r.left, top: r.top, width: r.width, height: r.height }; });
    var slot = Geometry.dropSlot ? Geometry.dropSlot(rects, { x: x, y: y }, { axis: flow.axis, rtl: flow.rtl }) : null;
    if (slot) slot.rect = rects.filter(function (r) { return r.id === slot.id; })[0];
    return slot;
  }
  function showDrop(flow, slot) {
    if (!slot || !slot.rect) { dropEl.style.display = 'none'; return; }
    var r = slot.rect, bar = 5, s = dropEl.style;
    s.display = 'block';
    if (flow.axis === 'y') { s.left = r.left + 'px'; s.width = r.width + 'px'; s.height = bar + 'px'; s.top = ((slot.after ? r.top + r.height : r.top) - bar / 2) + 'px'; }
    else {
      var right = flow.rtl ? !slot.after : slot.after;      // which vertical edge of the target the dragged card will sit against
      s.top = r.top + 'px'; s.height = r.height + 'px'; s.width = bar + 'px'; s.left = ((right ? r.left + r.width : r.left) - bar / 2) + 'px';
    }
  }
  function hideDrop() { dropEl.style.display = 'none'; }
  function stripOf(e) { return e && e.kind === 'card' && e.el.closest ? e.el.closest('.strip') : null; }

  /* Put the dropped element into the flow next to `slot.id`, forget its free offset, and save the order. */
  function commitFlow(g, slot) {
    var key = null, listed = null;
    var e = entryById(g.id);
    if (g.flow.type === 'card') {
      var holder = e.el.closest('section[id]') || document.getElementById('view');
      key = holder && holder.tagName === 'SECTION' ? holder.id : 'view';
      listed = entries().filter(function (x) { return x.kind === 'card' && holder && holder.contains(x.el); }).map(function (x) { return x.id; });
    }
    var order = g.flow.type === 'section' ? fullOrder() : null, moved = sectionOf(g.id), target = sectionOf(slot.id);
    mutate(function (d) {
      var scope = pageScope(g.id, true), gid = scopeId(g.id);
      if (g.flow.type === 'section') unlinkRow(d, g.id);
      ['all', device()].forEach(function (dev) {
        var t = scope.edits && scope.edits[dev] && scope.edits[dev][gid];
        if (t) { delete t.dx; delete t.dy; }
      });
      if (g.flow.type === 'section') {
        // free texts laid over a section travel with it (the original editor: an overlay follows the element under it)
        var floats = (d.blocks || []).filter(function (b) { return b.float; }).map(function (b) { return b.id; });
        d.order = Geometry.reorderSticky ? Geometry.reorderSticky(order, moved, target, slot.after, floats) : Geometry.reorder(order, moved, target, slot.after);
        return;
      }
      var next = Geometry.reorder(listed, g.id, slot.id, slot.after).map(scopeId);
      if (JSON.stringify(next) === JSON.stringify(listed.map(scopeId)) && !(scope.cardOrder && scope.cardOrder[key])) return;
      scope.cardOrder = scope.cardOrder || {};
      scope.cardOrder[key] = next;
    });
    say('اتنقل العنصر، وباقي العناصر اتزاحت تلقائي. (Alt مع السحب = تحريك حر)');
  }
  /* Dragging the corner makes the element bigger or smaller by saved relative sizes only (a share of the room it has: «نص العرض», «ربع العرض»…), never a free size,
     and the element keeps its own shape (length to width). It rests on the saved size nearest to the pointer, so pulling on goes to the next size and pulling back to
     the one before; the size is written beside the pointer. The element stays where the page put it (the corner on the page's start side and the top do not move), it grows
     towards the end of the line and downwards, and everything around it moves aside by itself as the page lays it out again: the others make room, nothing is covered.
     The handle sits on the corner that moves (bottom-left on an Arabic page, bottom-right on an English one). */
  /* The size is written straight onto the element while the corner moves (the page lays everything else out again by itself, and its picture or video follows). */
  function sizeNow(g, w, h) {
    var en = entryById(g.id);
    if (en && layer.liveSize) { layer.liveSize(en, w, h); return; }
    g.el.style.width = w + 'px'; g.el.style.maxWidth = 'none'; g.el.style.flex = '0 0 auto'; g.el.style.height = h + 'px';
  }
  /* What the drag wrote onto the element is taken off again; the saved size (mutate → repaint) is what stays. */
  function dropLive(g) {
    var en = entryById(g.id);
    if (en && layer.endLive) layer.endLive(en);
    if (g.styleAttr === null || g.styleAttr === undefined) g.el.removeAttribute('style'); else g.el.setAttribute('style', g.styleAttr);
  }
  function stepResize(g, ddx, ddy) {
    var h = g.handle, w0 = g.r.width, h0 = g.r.height;
    var sx = h.indexOf('e') !== -1 ? (w0 + ddx) / w0 : h.indexOf('w') !== -1 ? (w0 - ddx) / w0 : null;
    var sy = h.indexOf('s') !== -1 ? (h0 + ddy) / h0 : h.indexOf('n') !== -1 ? (h0 - ddy) / h0 : null;
    var scale = sx === null ? sy : sy === null ? sx : (Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy);   // the side pulled further (in proportion to itself) decides
    var step = Geometry.snapStep && w0 > 0 && h0 > 0 ? Geometry.snapStep(w0, h0, roomFor(g.id), w0 * scale) : null;
    var size = step || Geometry.resize(w0, h0, 0, 0);                                                     // no saved sizes to step through: the element stays as it is
    sizeNow(g, size.w, size.h); g.w = size.w; g.h = size.h;
    var nr = g.el.getBoundingClientRect();
    showSize(g, step, Math.round(nr.width), Math.round(nr.height));
  }
  /* the label beside the pointer: the saved size reached («نص العرض») and, when the element's shape is a common one, its name («16:9»); kept inside the window */
  function showSize(g, step, w, h) {
    var at = g.last || { x: g.sx, y: g.sy };
    var shape = Geometry.ratioName ? Geometry.ratioName(w, h) : '';
    sizeEl.textContent = (step ? step.name : w + ' \u00d7 ' + h) + (shape ? ' \u2022 ' + shape : '');
    sizeEl.style.display = 'block';
    var bw = sizeEl.offsetWidth, bh = sizeEl.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    var left = at.x + 16, top = at.y + 20;
    if (left + bw > vw - 4) left = at.x - bw - 16;
    if (top + bh > vh - 4) top = at.y - bh - 20;
    sizeEl.style.left = Math.max(4, left) + 'px'; sizeEl.style.top = Math.max(4, top) + 'px';
  }
  function hideSize() { sizeEl.style.display = 'none'; }
  function endGesture(g) {
    hideSize();
    hideDrop();
    if (g && g.strip) { if (g.strip.base) g.strip.node.setAttribute('style', g.strip.base); else g.strip.node.removeAttribute('style'); g.strip = null; }
  }

  /* Entering a dynamic page is a tool of the right-click menu ("دخول لصفحة"); a normal left click only selects or drags. */
  function dynamicTarget(e) { return e && layer.goTargetOf ? layer.goTargetOf(e.el) : null; }
  function pageName() { var h = document.querySelector('#view h3'); return (h && h.textContent.trim()) || ''; }
  function inner() { return document.body.classList.contains('inner'); }
  /* Where the owner was before entering each page, so coming back lands on the same spot with the same element selected. */
  var trail = [];
  function depthNow() { try { return inner() ? (typeof P !== 'undefined' && P.length ? P.length : 2) : 1; } catch (_) { return 1; } }
  function restoreFrom(point) { setTimeout(function () { try { scrollTo(0, point.y); } catch (_) { /* optional */ } if (point.id && entryById(point.id)) select(point.id); else reselect(); }, 60); }
  function returnedTo(depth) {
    var at = -1; for (var i = trail.length - 1; i >= 0; i--) if (trail[i].depth === depth) { at = i; break; }
    if (at < 0) return null;
    var point = trail[at]; trail = trail.slice(0, at); return point;
  }
  function goHome() { selectedId = null; var first = returnedTo(1); trail = []; document.body.classList.remove('inner'); scrollTo(0, 0); reselect(); if (first) restoreFrom(first); }
  function goBack() {
    selectedId = null;
    try { if (typeof P !== 'undefined' && P.length > 2) { P = P.slice(0, -1); openP(true); } else { document.body.classList.remove('inner'); scrollTo(0, 0); } } catch (_) { goHome(); return; }
    var point = returnedTo(depthNow());
    reselect(); if (point) restoreFrom(point);
  }
  function enterPage(e) {
    var g = dynamicTarget(e); if (!g || typeof window.go !== 'function') return false;
    if (editing) commitText();
    trail.push({ y: Math.round(scrollY), id: e.id, depth: depthNow() }); selectedId = null;
    window.go(g, e.el);
    setTimeout(function () { reselect(); say('دخلتي صفحة جديدة' + (pageName() ? ': ' + pageName() : '') + '. كليك يمين فيها للأدوات، ومن زرار «صفحة سابقة» فوق ترجعي.'); }, 60);
    return true;
  }

  /* ---------- choosing where a library item goes ----------
     After an item is picked in the library the page waits for ONE left click: the click point decides the place (the section it
     falls in, before or after it; a free text sits exactly there; an empty picture slot takes the picture). Esc, a right click or
     the host's «cancel» ends the wait. Nothing else on the page reacts while it waits, and nothing is applied until the click. */
  var placing = null, placeEl = root.querySelector('.eo-place');
  function endPlacing() {
    if (!placing) return false;
    placing = null; document.documentElement.classList.remove('eo-placing'); placeEl.style.display = 'none';
    return true;
  }
  function beginPlacing(label, run) {
    if (editing) commitText();
    closeMenu(); endPlacing();
    placing = { run: run, pointerId: null };
    document.documentElement.classList.add('eo-placing');
    placeEl.textContent = label + ' · Esc للإلغاء'; placeEl.style.display = 'block';
    try { window.focus(); } catch (_) { /* Esc must reach this frame */ }
    return { placing: true };
  }
  window.addEventListener('pointerdown', function (ev) {
    if (!placing || inUi(ev.target)) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    if (ev.button !== undefined && ev.button !== 0) { endPlacing(); say('اتلغى تحديد المكان.'); return; }
    placing.pointerId = ev.pointerId;
  }, true);
  window.addEventListener('pointerup', function (ev) {
    if (!placing || placing.pointerId === null || placing.pointerId !== ev.pointerId) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    var job = placing, at = { x: ev.clientX, y: ev.clientY };
    endPlacing();
    try { job.run(at); } catch (error) { say(error && error.message || 'تعذر إدراج العنصر هنا.'); }
  }, true);
  window.addEventListener('pointercancel', function () { if (placing) placing.pointerId = null; }, true);   // a scroll started: keep waiting
  window.addEventListener('keydown', function (ev) { if (placing && ev.key === 'Escape') { ev.preventDefault(); endPlacing(); say('اتلغى تحديد المكان.'); } }, true);

  window.addEventListener('pointerdown', function (ev) {
    if (inUi(ev.target) && !ev.target.classList.contains('eo-h')) return;
    if (editing) { if (editing.node.contains(ev.target)) return; commitText(); }
    var handle = ev.target.classList && ev.target.classList.contains('eo-h') ? ev.target.getAttribute('data-h') : null;
    ev.preventDefault(); ev.stopPropagation();
    try { window.focus(); } catch (_) { /* keys (Esc, Delete, Ctrl+Z) must reach this frame after a click on the page */ }
    if (ev.button !== undefined && ev.button !== 0) return;
    closeMenu();
    if (ev.pointerType === 'touch') {
      if (touchPress) clearTimeout(touchPress.timer);
      touchPress = { x: ev.clientX, y: ev.clientY, pointerId: ev.pointerId, timer: setTimeout(function () {
        if (!touchPress || touchPress.pointerId !== ev.pointerId) return;
        suppressContextUntil = Date.now() + 900; gesture = null;
        var target = pick(touchPress.x, touchPress.y);
        select(target ? target.id : null);
        openMenu({ x: touchPress.x, y: touchPress.y, element: info(target), tools: toolList(info(target)) });
      }, 550) };
    }
    var e, mode = 'move';
    if (handle) { e = entryById(selectedId); mode = 'resize'; }
    else {
      e = pick(ev.clientX, ev.clientY);
      if (e) select(e.id); else { select(null); return; }
    }
    if (!e) return;
    var r = e.el.getBoundingClientRect(), b = base(e.id);
    gesture = { id: e.id, el: e.el, mode: mode, handle: handle, sx: ev.clientX, sy: ev.clientY, r: r, b: b, moved: false, dx: b.dx, dy: b.dy, w: null, h: null, startOffset: e.el.style.transform, flow: mode === 'move' ? flowOf(e) : null, slot: null, strip: null, touch: ev.pointerType === 'touch', styleAttr: e.el.getAttribute('style') };
    try { (handle ? ev.target : document.documentElement).setPointerCapture && ev.target.setPointerCapture(ev.pointerId); } catch (_) { /* optional */ }
  }, true);

  window.addEventListener('pointermove', function (ev) {
    if (touchPress && touchPress.pointerId === ev.pointerId && Math.hypot(ev.clientX - touchPress.x, ev.clientY - touchPress.y) > 8) {
      clearTimeout(touchPress.timer); touchPress = null;
    }
    if (!gesture) return;
    var g = gesture, ddx = ev.clientX - g.sx, ddy = ev.clientY - g.sy;
    if (!g.moved && Math.abs(ddx) + Math.abs(ddy) < 3) return;
    g.moved = true; ev.preventDefault();
    g.el.style.position = g.el.style.position || 'relative'; g.el.style.zIndex = '3'; g.el.style.transition = 'none'; // follows the pointer exactly, no easing
    if (g.mode === 'move') {
      var next = Geometry.move(g.r, g.b, { x: ddx, y: ddy });
      g.dx = next.dx; g.dy = next.dy;
      g.el.style.transform = 'translate(' + g.dx + 'px,' + g.dy + 'px)';
      // A finger swiping along a strip must scroll it: with overflow:visible the strip has nothing to pan, so only mouse/pen drags free the card.
      if (g.flow && g.flow.type === 'card' && !g.strip && !g.touch) { var strip = stripOf(entryById(g.id)); if (strip) { g.strip = { node: strip, base: strip.getAttribute('style') || '' }; strip.style.overflow = 'visible'; } }
      g.side = g.flow && g.flow.type === 'section' && !ev.altKey ? sideAt(g.flow, ev.clientX, ev.clientY) : null;
      if (g.side) { g.slot = null; showSide(g.side); }
      else if (g.flow && g.flow.siblings.length && !ev.altKey) { g.slot = slotAt(g.flow, ev.clientX, ev.clientY); showDrop(g.flow, g.slot); }
      else { g.slot = null; hideDrop(); }
    } else {
      g.last = { x: ev.clientX, y: ev.clientY };
      stepResize(g, ddx, ddy);
    }
    placeBox();
  }, true);

  window.addEventListener('pointerup', function (ev) {
    if (touchPress && touchPress.pointerId === ev.pointerId) { clearTimeout(touchPress.timer); touchPress = null; }
    if (!gesture) return;
    var g = gesture; gesture = null;
    if (!g.moved) return;                      // A plain click selects; only a drag commits offsets.
    ev.preventDefault();
    if (g.mode === 'move' && g.side && !ev.altKey) { var side = sideAt(g.flow, ev.clientX, ev.clientY) || g.side; endGesture(g); commitSide(g, side); return; }
    if (g.mode === 'move' && g.flow && g.flow.siblings.length && !ev.altKey) {
      var drop = slotAt(g.flow, ev.clientX, ev.clientY);
      endGesture(g);
      if (drop) { commitFlow(g, drop); return; }
    }
    endGesture(g);
    if (g.mode === 'resize') dropLive(g);
    mutate(function () {
      if (g.mode === 'move') unlinkRow(work, g.id);                // placed freely: no longer part of a row
      var e = edit(device(), g.id);
      if (g.dx) e.dx = g.dx; else delete e.dx;
      if (g.dy) e.dy = g.dy; else delete e.dy;
      if (g.w) e.w = g.w;
      if (g.h) e.h = g.h;
    });
  }, true);

  window.addEventListener('pointercancel', function (ev) {
    if (touchPress && touchPress.pointerId === ev.pointerId) { clearTimeout(touchPress.timer); touchPress = null; }
    if (gesture) {
      var cg = gesture; endGesture(cg);
      if (cg.moved && cg.mode === 'resize') dropLive(cg);
      // The browser took the finger for a scroll. Put the element back as it was; a full repaint would re-render the page and throw the scrolled strip back to its start.
      if (cg.moved) { if (cg.touch && cg.el.isConnected) { if (cg.styleAttr === null) cg.el.removeAttribute('style'); else cg.el.setAttribute('style', cg.styleAttr); placeBox(); } else repaint(); }
    }
    gesture = null;
  }, true);

  // Nothing on the page may act while editing: no links, no cart, no forms.
  ['click', 'auxclick', 'submit', 'dragstart'].forEach(function (t) {
    window.addEventListener(t, function (ev) { if (inUi(ev.target)) return; if (editing && editing.node.contains(ev.target)) return; ev.preventDefault(); ev.stopPropagation(); }, true);
  });


  /* Right-click: the editor shows the original context menu; this side only reports what is under the pointer. */
  window.addEventListener('contextmenu', function (ev) {
    if (inUi(ev.target)) return;
    ev.preventDefault(); ev.stopPropagation();
    if (Date.now() < suppressContextUntil) return;
    if (editing) commitText();
    var e = pick(ev.clientX, ev.clientY);
    select(e ? e.id : null);
    openMenu({ x: ev.clientX, y: ev.clientY, element: info(e), tools: toolList(info(e)) });
  }, true);

  function startText(id) {
    var e = entryById(id), node = e && layer.textTarget(e);
    if (!node) { say('العنصر ده مفيهوش نص يتعدّل مباشرة.'); return; }
    commitText();
    editing = { id: id, node: node, before: node.textContent };
    if (e.kind === 'top-bar') {
      /* The bar runs as a marquee of four copies of its text: it is edited as one copy, standing still, and drawn again as a marquee after. */
      var saved = (cur(id).text || {})[lang()], site = typeof D === 'object' && D && D[lang()] && D[lang()].bar;
      editing.shown = node.textContent; editing.style = node.getAttribute('style');
      editing.before = String(saved || site || '').replace(/[\s•]+$/, '');
      node.style.animation = 'none'; node.style.paddingInlineStart = '0'; node.style.display = 'block'; node.textContent = editing.before;
    }
    node.setAttribute('contenteditable', 'plaintext-only');
    if (node.contentEditable !== 'plaintext-only') node.setAttribute('contenteditable', 'true');
    node.focus();
    var rg = document.createRange(); rg.selectNodeContents(node); var sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg);
  }
  function commitText() {
    if (!editing) return;
    var ed = editing; editing = null;
    ed.node.removeAttribute('contenteditable');
    var text = ed.node.textContent.replace(/\r\n?/g, '\n').trim();
    if (ed.shown !== undefined) { if (ed.style === null) ed.node.removeAttribute('style'); else ed.node.setAttribute('style', ed.style); }
    if (!text || text === ed.before) { ed.node.textContent = ed.shown !== undefined ? ed.shown : ed.before; return; }
    mutate(function () {
      var e = edit('all', ed.id); e.text = e.text || {};
      e.text[lang()] = text.slice(0, 600);
    });
  }
  window.addEventListener('dblclick', function (ev) {
    if (inUi(ev.target)) return;
    var e = pick(ev.clientX, ev.clientY); if (!e) return;
    ev.preventDefault(); ev.stopPropagation(); select(e.id); startText(e.id);
  }, true);
  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') closeMenu();
    if (editing) {
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); commitText(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); var ec = editing; ec.node.textContent = ec.shown !== undefined ? ec.shown : ec.before; ec.node.removeAttribute('contenteditable'); if (ec.shown !== undefined) { if (ec.style === null) ec.node.removeAttribute('style'); else ec.node.setAttribute('style', ec.style); } editing = null; }
      return;
    }
    if (gesture && gesture.moved && ev.key === 'Escape') { ev.preventDefault(); endGesture(gesture); gesture = null; repaint(); return; }
    if (inUi(ev.target)) return;
    var mod = ev.ctrlKey || ev.metaKey;
    if (mod && !ev.shiftKey && ev.key.toLowerCase() === 'z') { ev.preventDefault(); undo(); }
    else if (mod && (ev.key.toLowerCase() === 'y' || (ev.shiftKey && ev.key.toLowerCase() === 'z'))) { ev.preventDefault(); redo(); }
    else if (selectedId && ev.key === 'Delete') { ev.preventDefault(); archive(selectedId); }
  }, true);
  window.addEventListener('scroll', function () { closeMenu(); placeBox(); }, true);
  window.addEventListener('resize', function () { placeBox(); });
  try { new MutationObserver(function () { requestAnimationFrame(reselect); }).observe(document.getElementById('main'), { childList: true }); } catch (_) { /* optional */ }

  /* ---------- creating blocks ---------- */
  /* Put an element so its top-left corner sits at a point of the window, for the current screen size. */
  function placeAt(id, at) {
    var e = entryById(id); if (!e) return;
    var r = e.el.getBoundingClientRect(), b = base(id);
    var dx = Math.round(b.dx + (at.x - r.left)), dy = Math.round(b.dy + (at.y - r.top));
    mutate(function () { var t = edit(device(), id); if (dx) t.dx = dx; else delete t.dx; if (dy) t.dy = dy; else delete t.dy; });
    try { e.el.scrollIntoView({ block: 'nearest' }); } catch (_) { /* optional */ }
  }

  /* A card of a group (every card «إنشاء سيكشن» makes when it makes more than one) names its group, and a design that has the card but not the group is refused by the schema ("group is not defined"):
     checked alone, such a card used to fail every check, so a picture could not be put on it, it could not be copied and it could not come back from the archive, and all that was said was
     «رابط الصورة أو الفيديو مش مسموح» in the small status line (owner, 2026-12-02: the picture was uploaded four times and never appeared on the card). The check is given the card's own group. */
  function validBlock(b) {
    var d = { version: ED.VERSION, blocks: [b] };
    if (b && typeof b.group === 'string') { var own = work && work.groups && work.groups[b.group]; d.groups = {}; d.groups[b.group] = own ? clone(own) : { mode: 'strip', rows: 1 }; }
    var n = ED.normalize(d, { strict: true });
    return n.ok && n.design.blocks.length === 1;
  }

  /* A free text is glued to the element before it in the page order and travels with it. A new flow element that goes right after
     that element must go after its free texts too, or it would take them over. */
  function afterFloats(seq, idx) {
    var floats = {}; ((work && work.blocks) || []).forEach(function (b) { if (b.float) floats[b.id] = true; });
    while (idx < seq.length && floats[seq[idx]]) idx++;
    return idx;
  }
  /* Where a new block enters the page: next to the section the click was on (or nearest to it) and every other one makes room,
     like the original editor's flow. Without a click point it goes after the selected section. */
  function insertAfterSelected(blockId, at, float) {
    var seq = fullOrder(), i = -1, after = true;
    if (at) {
      var main = document.getElementById('main'), rects = [], inside = null;
      entries().forEach(function (x) {
        if ((x.kind !== 'section' && x.kind !== 'block') || x.el.parentNode !== main) return;
        var r = boxOf(x.el); if (!r) return;
        var rect = { id: sectionOf(x.id), left: r.left, top: r.top, width: r.width, height: r.height };
        rects.push(rect);
        if (at.x >= r.left && at.x <= r.left + r.width && at.y >= r.top && at.y <= r.top + r.height) inside = rect;
      });
      var slot = inside ? { id: inside.id, after: float || at.y > inside.top + inside.height / 2 } : (Geometry.dropSlot ? Geometry.dropSlot(rects, at, { axis: 'y' }) : null);
      if (slot) { i = seq.indexOf(slot.id); after = slot.after; }
    }
    if (i === -1) { i = seq.indexOf(sectionOf(selectedId)); after = true; }
    var idx = i === -1 ? 0 : i + (after ? 1 : 0);
    if (!float && after && i !== -1) idx = afterFloats(seq, idx);
    seq.splice(idx, 0, blockId);
    return seq;
  }
  async function editorData(action, payload) {
    var r = await editorFetch('/api/editor-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ action: action, session: bridgeSession || undefined }, payload || {})) });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok || !j.ok) throw new Error(j.error || 'تعذر تحميل بيانات الكتالوج.');
    return j;
  }
  function chooseCatalogOption(title, rows, labelOf, optional) {
    rows = Array.isArray(rows) ? rows.filter(function (x) { return x && (x.name || x.size_ml != null || x.value); }) : [];
    if (!rows.length) { if (optional) return null; throw new Error('لا توجد عناصر نشطة من هذا النوع في الكتالوج.'); }
    if (rows.length > 40) {
      var query = prompt(title + '\nعدد الخيارات ' + rows.length + '. اكتبي كلمة بحث، أو اتركيه فارغًا لعرض أول 40.');
      if (query === null) throw new Error('اتلغى');
      if (String(query).trim()) {
        var needle = String(query).trim().toLocaleLowerCase();
        rows = rows.filter(function (x) { return String(x.name || x.value || x.size_ml || '').toLocaleLowerCase().indexOf(needle) !== -1; });
      }
      rows = rows.slice(0, 40);
    }
    if (!rows.length) throw new Error('لم يظهر خيار مطابق لبحثك.');
    var list = rows.map(function (x, i) { return (i + 1) + '. ' + (labelOf ? labelOf(x) : x.name); }).join('\n');
    var choice = prompt(title + '\n\n' + list + (rows.length === 40 ? '\n\nتُعرض أول 40 نتيجة فقط؛ استخدمي بحثًا أضيق إذا لم يظهر المطلوب.' : '') + '\n\nاكتبي رقم الاختيار' + (optional ? ' أو اتركيه فارغًا لتخطي المرشح' : ''));
    if (choice === null) throw new Error('اتلغى');
    if (optional && !String(choice).trim()) return null;
    if (!String(choice).trim()) throw new Error('اتلغى');
    var index = Number(choice);
    if (!Number.isInteger(index) || index < 1 || index > rows.length) throw new Error('رقم الاختيار غير صحيح.');
    return rows[index - 1];
  }
  async function askSectionTimer() {
    var choice = await ask('مؤقت القسم', 'اكتبي none بلا مؤقت، window لتاريخي بداية ونهاية، أو duration لمدة بالساعات.', 'none');
    if (choice === null) return null;
    var mode = String(choice).trim().toLowerCase();
    if (mode === 'none') return { mode: 'none' };
    if (mode === 'window') {
      var startText = await ask('بداية المؤقت', 'أدخلي التاريخ والوقت بصيغة يفهمها المتصفح، مثل 2026-10-20T09:00.');
      if (startText === null) return null;
      var endText = await ask('نهاية المؤقت', 'أدخلي تاريخًا ووقتًا بعد وقت البداية.');
      if (endText === null) return null;
      var start = new Date(startText), end = new Date(endText);
      if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) throw new Error('فترة المؤقت غير صحيحة.');
      return { mode: 'window', starts_at: start.toISOString(), ends_at: end.toISOString() };
    }
    if (mode === 'duration') {
      var hoursText = await ask('مدة المؤقت بالساعات', 'يبدأ العد من أول حفظ. يوم واحد = 24 ساعة.');
      if (hoursText === null) return null;
      var hours = Number(String(hoursText).trim());
      if (!Number.isSafeInteger(hours) || hours < 1) throw new Error('أدخلي عدد ساعات صحيحًا أكبر من صفر.');
      return { mode: 'duration', duration_hours: hours };
    }
    throw new Error('اختاري none أو window أو duration.');
  }
  async function createSmart(kind, c) {
    var filters = {}, selectionMode = 'auto', productSizeIds = [], defaultName = 'قسم عطور جديد', catalogName = null;
    var filterKinds = {
      brand: { key: 'brand', label: 'اسم البراند (سيُطابق الموجود أو يُنشأ)' },
      store: { key: 'store', label: 'اسم المتجر (الاسم وحده لا ينشئ اتصالًا)' },
      occasion: { key: 'occ', label: 'اسم المناسبة (سيُطابق الموجود أو يُنشأ)' },
      note: { key: 'note', label: 'اسم النوتة (سيُطابق الموجود أو يُنشأ)' }
    };
    if (filterKinds[kind]) {
      var spec = filterKinds[kind];
      catalogName = await ask(spec.label, 'أدخلي الاسم فقط؛ سيُطابق سجلًا موجودًا أو يُنشئ سجلًا جديدًا.');
      if (catalogName === null) throw new Error('اتلغى');
      catalogName = String(catalogName).trim();
      if (!catalogName) throw new Error('اكتبي اسمًا صحيحًا.');
      filters[spec.key] = catalogName;
      defaultName = catalogName;
    } else if (kind === 'perfume') {
      selectionMode = 'manual';
    } else if (kind === 'section') {
      var chosenMode = await ask('طريقة اختيار العطور', 'اكتبي auto لإضافة كل النتائج المطابقة، أو manual لاختيار العطور والأحجام واحدًا واحدًا.', 'auto');
      if (chosenMode === null) throw new Error('اتلغى');
      selectionMode = String(chosenMode).trim().toLowerCase();
      if (selectionMode !== 'auto' && selectionMode !== 'manual') throw new Error('اختاري auto أو manual.');
      if (selectionMode === 'auto') {
        var catalogOptions = await editorData('options');
        var catalogLists = catalogOptions.options || {};
        var pickFilter = function (key, title, rows) {
          var item = chooseCatalogOption(title, rows, null, true);
          if (item) filters[key] = String(item.value || item.name || item.size_ml);
        };
        pickFilter('brand', 'فلتر البراند', catalogLists.brands);
        pickFilter('store', 'فلتر المتجر', catalogLists.stores);
        pickFilter('cat', 'فلتر الفئة', catalogLists.categories);
        pickFilter('occ', 'فلتر المناسبة', catalogLists.occasions);
        pickFilter('note', 'فلتر النوتة', catalogLists.notes);
        pickFilter('flag', 'فلتر العروض: new أو offers أو master', [
          { name: 'وصول جديد', value: 'new' }, { name: 'عروض', value: 'offers' }, { name: 'الأكثر طلبًا', value: 'master' }
        ]);
        pickFilter('sort', 'ترتيب النتائج', [
          { name: 'الأكثر صلة', value: 'relevance' }, { name: 'السعر من الأقل للأعلى', value: 'price_asc' }, { name: 'السعر من الأعلى للأقل', value: 'price_desc' }
        ]);
        var sizes = Array.from(new Set((catalogLists.sizes || []).map(function (row) { return Number(row.size_ml); }).filter(function (size) { return Number.isInteger(size) && size > 0; }))).map(function (size) { return { size_ml: size }; });
        var selectedSize = chooseCatalogOption('فلتر الحجم بالملليلتر', sizes, function (row) { return row.size_ml + ' ml'; }, true);
        if (selectedSize) filters.size_ml = Number(selectedSize.size_ml);
        var hasPrice = String(prompt('هل تريدين وضع حدود سعر؟ اكتبي yes أو اتركيه فارغًا للتخطي') || '').trim().toLowerCase();
        if (hasPrice === 'yes' || hasPrice === 'نعم') {
          var minPrice = await ask('أقل سعر', 'اختياري؛ اتركيه فارغًا بلا حد أدنى.');
          if (minPrice === null) throw new Error('اتلغى');
          var maxPrice = await ask('أعلى سعر', 'اختياري؛ اتركيه فارغًا بلا حد أعلى.');
          if (maxPrice === null) throw new Error('اتلغى');
          if (String(minPrice).trim()) filters.min = String(minPrice).trim();
          if (String(maxPrice).trim()) filters.max = String(maxPrice).trim();
        }
      }
    } else {
      throw new Error('نوع إنشاء غير مدعوم.');
    }
    if (selectionMode === 'manual') {
      var singlePerfume = kind === 'perfume';
      while (productSizeIds.length < 2000) {
        var search = prompt('اكتبي جزءًا من اسم عطر منشور للبحث. اتركيه فارغًا لإنهاء الاختيار.');
        if (search === null) { if (productSizeIds.length) break; throw new Error('اتلغى'); }
        if (!String(search).trim()) { if (productSizeIds.length) break; throw new Error('اختاري عطرًا واحدًا على الأقل.'); }
        var found = await editorData('perfumes', { filters: { search: String(search).trim() } });
        var product = chooseCatalogOption('اختاري العطر والحجم المطلوبين', found.rows, function (x) { return x.name + (x.size_label ? ' — ' + x.size_label : ''); });
        if (!product.product_size_id) throw new Error('معرّف حجم المنتج غير متاح.');
        if (productSizeIds.indexOf(product.product_size_id) !== -1) throw new Error('هذا العطر والحجم مضافان بالفعل.');
        productSizeIds.push(product.product_size_id);
        if (productSizeIds.length === 1) defaultName = String(product.name || 'عطور مختارة');
        if (singlePerfume || productSizeIds.length >= 2000 || !confirm('تمت إضافة ' + (product.name || 'العطر') + (product.size_label ? ' · ' + product.size_label : '') + '. هل تريدين إضافة عطر وحجم آخر؟')) break;
      }
    }
    var name = String(prompt('اسم القسم الذي سيظهر في المتجر', defaultName) || '').trim();
    if (!name) throw new Error('اكتبي اسمًا للقسم قبل الإنشاء.');
    var timer = await askSectionTimer();
    if (!timer) throw new Error('اتلغى');
    if (catalogName !== null) {
      var catalog = await editorData('catalog.create', { kind: kind, name: catalogName });
      if (!catalog.record || !catalog.record.id || !catalog.record.name) throw new Error('لم يتم تأكيد مطابقة أو إنشاء سجل الكتالوج.');
      filters[filterKinds[kind].key] = String(catalog.record.name);
    }
    var elementId = 'x-' + rid();
    if (!validBlock({ id: 'x-' + rid(), type: 'smart', ref: elementId, style: { align: 'center', size: 'md' } })) throw new Error('تعذر تجهيز البلوك الجديد.');
    var j = await editorData('section.create', { section: { element_id: elementId, name: name, purpose: kind, selection_mode: selectionMode, filters: filters, product_size_ids: productSizeIds, timer: timer } });
    if (!j.ref || j.ref !== elementId) throw new Error('لم يتم تأكيد إنشاء القسم المركزي.');
    return createBlock('smart', { ref: j.ref, semanticKind: kind, at: c && c.at });
  }

  function createBlock(kind, opts) {
    opts = opts || {};
    var id = 'x-' + rid(), b;
    /* a new banner is an empty frame: no placeholder title or line is written on it (owner, 2026-11-22); the picture or video goes in, and words only if he types them */
    if (kind === 'banner') { b = { id: id, type: 'banner', style: { align: 'center', size: 'md' } }; if (opts.title) b.title = { ar: opts.title }; if (opts.subtitle) b.subtitle = { ar: opts.subtitle }; }
    else if (kind === 'text_block' || kind === 'text') { b = { id: id, type: 'text', text: { ar: opts.text || 'نص جديد' }, style: { align: opts.float ? 'start' : 'center', size: 'md' } }; if (opts.float) b.float = true; }
    else if (kind === 'image') b = { id: id, type: 'image', src: opts.src, alt: {}, style: { align: 'center', size: 'md' } };
    else if (kind === 'smart') {
      b = { id: id, type: 'smart', ref: opts.ref, style: { align: 'center', size: 'md' }, kind: opts.semanticKind || 'section' };
      if (b.kind === 'perfumes') { b.layout = opts.layout || 'rows'; b.per = opts.per == null ? 2 : opts.per; if (b.layout === 'glass' && opts.title) b.title = opts.title; }   // how the picked perfumes are laid out: rows of `per` cards, one row, or a strip; validBlock refuses a value the design does not know
    }
    else throw new Error('نوع غير مدعوم هنا');
    if (opts.image) { if (ED.isVideoUrl && ED.isVideoUrl(opts.image)) b.video = opts.image; else b.image = opts.image; }   // a banner shows a picture or a video
    if (!validBlock(b)) throw new Error('بيانات البلوك غير صالحة (راجعي رابط الصورة).');
    var order = insertAfterSelected(id, opts.at, !!b.float);
    var size = opts.size ? fitFor(sizeArg(opts.size), null) : null;   // a standard size chosen before creating: part of the same undo step
    mutate(function (d) { d.blocks.push(b); d.order = order; if (size) { var t = edit(device(), id); t.w = size.w; t.h = size.h; } });
    select(id);
    if (opts.at && b.float) placeAt(id, opts.at);   // only a free text sits exactly at the click; the others enter the flow there
    return { elementId: id };
  }

  /* Several cards made together (owner, 2026-11-30): each is its own block (own picture, own size, own place in the order), all of them one group that lays them out as a grid of rows or as one strip.
     The cards go one after the other at the place a single card would go; everything is ONE undo step. `cards` are the sections already created in the catalog ({ ref }), `size` the common shape. */
  /* The group a card belongs to, as «تعديل المحتوى» shows it: its id, how it lays its cards out and how many cards it holds (null for a card on its own). */
  function groupInfo(b) {
    var def = b && typeof b.group === 'string' && work && work.groups && work.groups[b.group];
    if (!def) return null;
    return { id: b.group, mode: def.mode, rows: def.rows, cards: (work.blocks || []).filter(function (x) { return x.group === b.group; }).length };
  }
  /* «تعديل المحتوى» on a card of a group also edits the group's own container (owner, 11 Dec 2026): rows, one strip, or full pages with dots, for ALL its cards at once, in one undo step. */
  var GROUP_MODE_LIST = ED.GROUP_MODES || ['grid', 'strip', 'pager'];   // grid first: the schema's own list, so a new way of showing a group is added in one place
  function updateGroup(p) {
    var gid = String(p && p.id || ''), cur = work && work.groups && work.groups[gid];
    if (!cur) throw new Error('المجموعة دي مش موجودة.');
    var n = (work.blocks || []).filter(function (b) { return b.group === gid; }).length;
    if (GROUP_MODE_LIST.indexOf(p.mode) === -1) throw new Error('طريقة العرض غير صالحة.');
    var next = { mode: p.mode, rows: p.mode === 'grid' ? Math.min(Math.max(1, Math.round(+p.rows || 1)), Math.max(1, n)) : 1 };
    if (cur.ratio) next.ratio = cur.ratio.slice();
    var probe = ED.normalize({ version: ED.VERSION, blocks: clone(work.blocks), groups: (function () { var g = clone(work.groups); g[gid] = next; return g; })() }, { strict: true });
    if (!probe.ok) throw new Error('طريقة العرض غير صالحة.');
    mutate(function (d) { d.groups[gid] = next; });
    return null;
  }

  function createGroup(p) {
    var cards = Array.isArray(p.cards) ? p.cards : [], max = ED.GROUP_LIMITS.cards, kind = p.semanticKind === 'perfume' ? 'perfume' : 'section';
    if (cards.length < 1 || cards.length > max) throw new Error('عدد الكروت من 1 إلى ' + max + '.');
    var mode = GROUP_MODE_LIST.indexOf(p.mode) > 0 ? p.mode : 'grid', def = { mode: mode, rows: mode === 'grid' ? Math.min(Math.max(1, Math.round(+p.rows || 1)), cards.length) : 1 };
    var shape = p.size && p.size.ratio, a = Math.round(+(shape && shape[0])), c = Math.round(+(shape && shape[1]));
    if (a >= 1 && c >= 1 && a <= ED.GROUP_LIMITS.ratio && c <= ED.GROUP_LIMITS.ratio) def.ratio = [a, c];
    else if (p.size) throw new Error('أبعاد غير صالحة.');   // one shape for all the cards: a ratio; refused before anything is made
    var gid = 'g-' + rid(), made = cards.map(function (x) {
      var b = { id: 'x-' + rid(), type: 'smart', ref: x && x.ref, style: { align: 'center', size: 'md' }, kind: kind, group: gid };
      if (x && x.image) { if (ED.isVideoUrl && ED.isVideoUrl(x.image)) b.video = x.image; else b.image = x.image; }
      return b;
    });
    var probe = ED.normalize({ version: ED.VERSION, blocks: clone(made), groups: (function () { var g = {}; g[gid] = def; return g; })() }, { strict: true });
    if (!probe.ok || probe.design.blocks.length !== made.length) throw new Error('بيانات المجموعة غير صالحة.');
    var order = insertAfterSelected(made[0].id, p.at, false), at0 = order.indexOf(made[0].id);
    order.splice.apply(order, [at0 + 1, 0].concat(made.slice(1).map(function (b) { return b.id; })));
    mutate(function (d) { made.forEach(function (b) { d.blocks.push(b); }); d.order = order; d.groups = d.groups || {}; d.groups[gid] = def; });
    select(made[0].id);
    return { group: gid, elementIds: made.map(function (b) { return b.id; }) };
  }

  /* A brand just created in the catalog: the page redraws with the catalog as it is now (the same refresh it makes by itself every minute), so its card is in the brand strip at once, and the card is selected. */
  async function showCatalogCard(p) {
    var name = String((p && p.brand) || '').trim();
    if (!name) throw new Error('اسم البراند مطلوب.');
    if (typeof window.loadData !== 'function') throw new Error('الصفحة مش جاهزة.');
    window.DSIG = '';   // the page skips a refresh that brings nothing new; this one must redraw
    await window.loadData();
    var want = 'brand|' + (typeof window.esc === 'function' ? window.esc(name) : name);
    var entry = layer.elements().filter(function (e) { return e.kind === 'card' && e.el.getAttribute('data-go') === want; })[0];
    if (!entry) throw new Error('كارت البراند اتعمل بس لسه ما ظهرش في الصفحة. حدّثي الصفحة.');
    select(entry.id);
    try { entry.el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) { /* optional */ }
    return { elementId: entry.id };
  }

  function mediaPrompt(forId) {
    /* refuse before asking for anything: there is no point in picking a file for an element that still shows one */
    var target = forId && entryById(forId), shown = target && mediaOf(target);
    if (shown && shown.has) return Promise.reject(new Error(mediaBusy(shown.url)));
    return ask('رابط الصورة أو الفيديو', 'لازم يبدأ بـ /assets/ أو /media/ أو برابط من مكتبة سابابيس (site-media): صورة أو فيديو MP4/WebM.', '/assets/').then(function (v) {
      if (!v) throw new Error('اتلغى');
      return v;
    });
  }

  function setMedia(id, src) {
    var b = work.blocks.filter(function (x) { return x.id === id; })[0];
    var shown = entryById(id) ? mediaOf(entryById(id)) : b ? { has: !!(b.src || b.image || b.video), url: b.src || b.image || b.video } : { has: false };
    if (shown.has) throw new Error(mediaBusy(shown.url));
    if (!b) {
      var en = entryById(id);
      if (en) {
        if (['hero', 'card', 'section', 'image-el'].indexOf(en.kind) === -1) throw new Error('تغيير الصورة أو الفيديو غير متاح لهذا العنصر.');
        var probe2 = { version: ED.VERSION, edits: { all: {} } }; probe2.edits.all[id] = { style: { media: src } };
        if (!ED.normalize(probe2, { strict: true }).ok) throw new Error('رابط الصورة أو الفيديو مش مسموح.');
        mutate(function () { var e = edit('all', id); e.style = e.style || {}; e.style.media = src; dropNoMedia(id); });
        return;
      }
    }
    if (b) {
      var probe = clone(b);
      if (b.type === 'image') probe.src = src;
      else if (b.type === 'banner' || isMediaCard(b)) { if (ED.isVideoUrl(src)) { probe.video = src; delete probe.image; } else { probe.image = src; delete probe.video; } }
      else { probe.style = probe.style || {}; probe.style.media = src; }
      if (!validBlock(probe)) throw new Error('رابط الصورة أو الفيديو مش مسموح.');
      mutate(function (d) {
        var t = d.blocks.filter(function (x) { return x.id === id; })[0];
        if (t.type === 'image') t.src = src;
        else if (t.type === 'banner' || isMediaCard(t)) { if (ED.isVideoUrl(src)) { t.video = src; delete t.image; } else { t.image = src; delete t.video; } }
        else { t.style = t.style || {}; t.style.media = src; }
      });
      return;
    }
    if (!entryById(id)) throw new Error('العنصر غير موجود.');
    mutate(function () { var e = edit('all', id); e.style = e.style || {}; e.style.media = src; dropNoMedia(id); });
  }

  function libraryElement(c) {
    var b = work.blocks.filter(function (x) { return x.id === c.id; })[0];
    var copy = clone(b || c.info || { id: c.id, type: 'element' });
    delete copy.group;   // a card saved to the library is one card: the group it was laid out in is not part of it
    return copy;
  }
  async function saveToLibrary(c) {
    var read = await editorFetch('/api/editor-data?action=library');
    var current = await read.json().catch(function () { return {}; });
    if (!read.ok || !current.ok || !current.library) throw new Error('تعذر قراءة المكتبة المركزية.');
    var element = libraryElement(c), item = { name: element.name || element.id || 'عنصر', kind: element.kind || element.type || 'element', category: element.kind || element.type || 'general', payload: element };
    var saved = Array.isArray(current.library.savedElements) ? current.library.savedElements.slice() : [];
    saved.push(item);
    var write = await editorFetch('/api/editor-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'library.save', expectedRevision: current.library.revision, library: { archive: current.library.archive || [], savedElements: saved } }) });
    var result = await write.json().catch(function () { return {}; });
    if (!write.ok || !result.ok) throw new Error(result.error || 'تعذر حفظ العنصر في المكتبة.');
    return { saved: true };
  }
  function downloadFromLibrary(c) {
    var element = libraryElement(c), blob = new Blob([JSON.stringify({ format: 'elan-element-v1', element: element }, null, 2)], { type: 'application/json' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'elan-element.json'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    return { downloaded: true };
  }
  /* Checks a library payload and returns the block it describes, ready to go in; nothing is changed yet. */
  function libraryBlock(payload, restoreId) {
    var candidate = payload && payload.format === 'elan-element-v1' ? payload.element : payload;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || ['text', 'banner', 'image', 'smart'].indexOf(candidate.type) === -1) throw new Error('العنصر المحفوظ ليس بلوكًا قابلًا للإدراج.');
    candidate = clone(candidate); delete candidate.group;   // an older saved card may still name the group it came from; it enters the page on its own
    var normalized = ED.normalize({ version: ED.VERSION, blocks: [candidate] }, { strict: true });
    if (!normalized.ok || !normalized.design.blocks || normalized.design.blocks.length !== 1) throw new Error('تعريف العنصر المحفوظ غير صالح لهذا التصميم.');
    var block = clone(normalized.design.blocks[0]);
    var id = restoreId || ('x-' + rid());
    if (restoreId && block.id !== restoreId) throw new Error('معرّف العنصر المؤرشف لا يطابق تعريفه.');
    if (work.blocks.some(function (existing) { return existing.id === id; })) throw new Error('العنصر موجود بالفعل في الصفحة.');
    block.id = id;
    if (!validBlock(block)) throw new Error('العنصر المحفوظ لا يجتاز مخطط التصميم.');
    return block;
  }
  /* Puts that block in: next to the section under `at` (a click point) or after the selected one; a free text sits exactly at the click. */
  function putLibraryBlock(block, at) {
    if (work.blocks.some(function (existing) { return existing.id === block.id; })) throw new Error('العنصر موجود بالفعل في الصفحة.');
    var order = insertAfterSelected(block.id, at, !!(at && block.float));
    mutate(function (design) { design.blocks.push(block); design.order = order; });
    select(block.id);
    if (at && block.float) placeAt(block.id, at);
    return { elementId: block.id };
  }
  function insertLibraryPayload(payload, restoreId, at) { return putLibraryBlock(libraryBlock(payload, restoreId), at); }
  /* Can the element under a click take a picture or a video into its own slot? (the same rule as «رفع صورة أو فيديو») */
  function takesMedia(e) {
    var blk = work.blocks.filter(function (b) { return b.id === e.id; })[0];
    return blk ? blk.type !== 'text' : ['hero', 'card', 'section', 'image-el'].indexOf(e.kind) !== -1;
  }
  /* Copy of an element that is not an extra block: a card becomes a banner with the same title, text and picture, a text becomes a
     text block, a picture becomes an image block. The copy goes right after the section it came from and can be edited freely. */
  function copyNative(e) {
    var kind = copyKindOf(e), b = null, node = layer.textTarget(e) || e.el, text = String(node.textContent || '').trim().slice(0, 600);
    var imgEl = e.el.tagName === 'IMG' ? e.el : e.el.querySelector('img'), img = imgEl && (imgEl.getAttribute('src') || '');
    var okImg = function (src) { return src && ED.normalize({ version: ED.VERSION, blocks: [{ id: 'x-probe', type: 'image', src: src }] }).design.blocks.length === 1 ? src : ''; };
    var id = 'x-' + rid();
    if (kind === 'card') {
      var desc = e.el.querySelector('p'), banner = { id: id, type: 'banner', title: { ar: text.slice(0, 160) || 'نسخة' }, subtitle: { ar: String(desc && desc.textContent || '').trim().slice(0, 600) }, style: { align: 'center', size: 'md' } };
      var shown = info(e).media || img;   // the picture or video the card shows now
      if (okImg(shown)) { if (ED.isVideoUrl(shown)) banner.video = shown; else banner.image = shown; }
      b = banner;
    } else if (kind === 'text' && text) b = { id: id, type: 'text', text: { ar: text }, style: { align: 'center', size: 'md' } };
    else if (kind === 'image' && okImg(info(e).media || img)) b = { id: id, type: 'image', src: info(e).media || img, alt: {}, style: { align: 'center', size: 'md' } };
    if (!b || !validBlock(b)) throw new Error('نسخ العنصر ده مش متاح.');
    var anchor = sectionOf(e.id), order = fullOrder(), at = order.indexOf(anchor);
    order.splice(at === -1 ? order.length : afterFloats(order, at + 1), 0, id);
    mutate(function (d) { d.blocks.push(b); d.order = order; });
    select(id);
    return { elementId: id };
  }
  /* the card made by «إنشاء سيكشن» or «إنشاء كارت عطر» holds a picture or a video of its own, like a banner (owner, 2026-11-28) */
  function isMediaCard(b) { return !!b && b.type === 'smart' && (b.kind === 'section' || b.kind === 'perfume' || (b.kind === 'perfumes' && b.layout === 'glass')); }   // the glass perfume cards hold a picture or a video behind them (owner, 2026-12-15)
  /* «إنشاء كارت عطر» (kind perfumes): the platform's own perfume cards, no picture of its own (each card has its perfume's), so it is not a media card — except in the glass layout, where the owner puts a picture or a video behind the cards (isMediaCard); it has content to edit either way (the perfumes and how they are laid out) */
  function isPerfumesCard(b) { return !!b && b.type === 'smart' && b.kind === 'perfumes'; }
  function deleteMedia(c) {
    var block = work.blocks.filter(function (b) { return b.id === c.id; })[0], here = entryById(c.id);
    var had = here ? mediaOf(here) : { has: !!(block && (block.src || block.image || block.video)) };
    if (!had.has) { archive(c.id); return { archived: true }; }
    if (block && (block.type === 'image' || block.type === 'video')) { archive(c.id); return { archived: true }; }
    if (block && (block.type === 'banner' || isMediaCard(block)) && (block.image || block.video)) {
      var candidate = clone(block); delete candidate.image; delete candidate.video;
      if (!validBlock(candidate)) { archive(c.id); return { archived: true }; }
      mutate(function (d) { var target = d.blocks.filter(function (b) { return b.id === c.id; })[0]; if (target) { delete target.image; delete target.video; } });
      return { mediaRemoved: true };
    }
    var card = !!here && here.kind === 'card', mediaIds = keysOf(c.id);
    mutate(function () {
      scopes().forEach(function (d) {
        Object.keys(d.edits || {}).forEach(function (dev) {
          mediaIds.forEach(function (k) {
            var entry = d.edits[dev] && d.edits[dev][k];
            if (!entry) return;
            delete entry.media;
            if (entry.style) { delete entry.style.media; delete entry.style.fit; }
          });
        });
      });
      if (card) edit('all', c.id).noMedia = true;   // the card's own picture is deleted too: it shows its white base until one is added
    });
    var base = c.id === 'hero' || card;
    say(base ? 'اتحذفت الميديا ورجعت الخلفية البيضاء. تقدري ترفعي ميديا جديدة.' : 'اتحذفت الميديا.');
    return { mediaRemoved: true };
  }


  /* ---------- tools: the editor's menu is built from this list, so a new capability = one new register() call ---------- */
  var TOOLS = [];
  function registerTool(t) { TOOLS = TOOLS.filter(function (x) { return x.id !== t.id; }).concat([t]); }
  /* The order of the right-click menu. Owner, 2026-11-30: «أبعاد العنصر» first, then «فتح الصفحة», then «تعديل المحتوى» (only on a section or perfume card made by the editor),
     and after them what the owner had asked for on 2026-11-11: what belongs to text first (edit, format, new text block, new text), then pictures and videos
     (upload, delete, new picture), then the banner, the section, the perfume card, the brand and the store; everything else follows in the order it was registered
     (the registered order itself stays the original editor's: tests/fixtures/elan-original-tools-golden.json).
     «أبعاد العنصر» used to come 13th (owner, 2026-11-25: «ضبط الأبعاد أحيانًا لا يعمل»: it was the 19th of 21 and sat below the bottom of the menu, which scrolls inside itself);
     first place is the same remedy, and what the owner reaches for most. Four tools are not in the menu any more (owner, 2026-11-30): «نسخ العنصر» (copy), «تنزيل العنصر للمكتبة كملف»
     (library_download), «ضعه في صف واحد جنب العنصر اللي فوقه» (row_join) and «رجّعه في صف لوحده» (row_split). They stay registered with show:false, like go_back / go_home,
     so tool.run, the original editor's order and the code that lays rows out keep working. */
  var MENU_ORDER = ['size_preset', 'open', 'edit_content', 'edit_text', 'format', 'create_text_block', 'create_text', 'media', 'media_delete', 'create_image', 'create_banner', 'create_section', 'create_perfume', 'create_perfumes', 'create_brand', 'create_store'];
  function menuRank(t, at) { var k = MENU_ORDER.indexOf(t.id); return (k === -1 ? MENU_ORDER.length : k) * 1000 + at; }
  function toolList(i) {
    return TOOLS.filter(function (t) { return !t.show || t.show(i); }).map(function (t, at) { return { t: t, rank: menuRank(t, at) }; })
      .sort(function (a, b) { return a.rank - b.rank; })
      .map(function (x) { var t = x.t, d = { id: t.id, label: typeof t.label === 'function' ? t.label(i) : t.label, ui: t.ui || null, enabled: t.when ? !!t.when(i) : true }; if (t.sizes) { d.sizes = sizeGroups(i); d.sizeUi = t.sizeUi || 'dialog'; } return d; });
  }
  /* ---- default pages: one design for every product / brand / store page; a page that has its own edits keeps them ---- */
  var KIND_NAMES = { prod: 'كل صفحات المنتجات', brand: 'كل صفحات البراندات', store: 'كل صفحات المتاجر' };
  function kindName() { var k = defaultKey(); return k ? KIND_NAMES[k.split(':')[0]] : ''; }
  function setScope(mode) {
    var next = mode === 'default' && defaultKey() ? 'default' : 'page';
    scopeMode = next; scopeModeKey = layer.pageKey();
    say(next === 'default' ? 'التعديل دلوقتي على ' + kindName() + '. الصفحة اللي ليها تعديلات خاصة بتفضل زي ما هي.' : 'التعديل دلوقتي على الصفحة دي بس.');
    return { scope: next, defaultKey: defaultKey(), key: layer.pageKey() };
  }
  function ownEdits() { var key = layer.pageKey(), pg = key && work.pages && work.pages[key]; return !!(pg && (pg.edits || pg.cardOrder)); }
  function resetPageToDefault() {
    var key = layer.pageKey();
    if (!defaultKey() || !ownEdits()) { say('الصفحة دي مفيهاش تعديلات خاصة.'); return null; }
    mutate(function () { var pg = work.pages[key]; delete pg.edits; delete pg.cardOrder; });
    say('الصفحة رجعت للتصميم الافتراضي.');
    return { reset: true };
  }
  function has(i) { return !!i; }
  function hasText(i) { return !!(i && i.canText); }
  registerTool({ id: 'format', label: 'تنسيق النص: الخط • اللون • الحجم • 3D', ui: 'format', when: has });
  [['create_section', 'إنشاء سيكشن'], ['create_brand', 'إنشاء كارت براند'], ['create_store', 'إنشاء كارت متجر'], ['create_perfume', 'إنشاء إعلان عطر'], ['create_occasion', 'إنشاء مناسبة'], ['create_note', 'إنشاء نوتة عطر']].forEach(function (x) { registerTool({ id: x[0], label: x[1], ui: 'create', sizes: true, sizeUi: 'panel', run: function (c) { return createSmart(x[0].replace('create_', ''), c); } }); });
  registerTool({ id: 'create_text_block', label: 'إنشاء كتلة نصية', sizes: true, run: function (c) { return createBlock('text_block', { at: c.at, size: c.size }); } });
  registerTool({ id: 'create_banner', label: 'إنشاء بانر صورة أو فيديو', ui: 'media_new', sizes: true, sizeUi: 'panel', run: function (c) { return createBlock('banner', { at: c.at, image: c.src, size: c.size }); } });
  registerTool({ id: 'create_text', label: 'إنشاء نص', sizes: true, run: function (c) { return createBlock('text', { at: c.at, float: true, text: 'اكتب نصك هنا', size: c.size }); } });
  registerTool({ id: 'media', label: 'رفع صورة أو فيديو داخل العناصر أو الهيرو', ui: 'media', when: function (i) { return !!i && ['text', 'text_block'].indexOf(i.type) === -1; }, run: function (c) { return mediaPrompt(c.id).then(function (src) { setMedia(c.id, src); return null; }); } });
  registerTool({ id: 'media_delete', label: 'حذف ميديا الكارت أو الهيرو إلى الأرشيف', when: function (i) { return !!i && !!i.hasMedia; }, run: deleteMedia });
  registerTool({ id: 'edit_text', label: 'تعديل النص بالكيبورد', when: function (i) { return !!(i && i.textId && i.kind !== 'strip-name' && i.type !== 'image' && i.type !== 'video'); }, run: function (c) { var id = (c.info && c.info.textId) || c.id; select(id); startText(id); return null; } });
  registerTool({ id: 'copy', label: 'نسخ العنصر', show: function () { return false; }, when: function (i) { return !!(i && (i.isBlock || i.copyKind)); }, run: function (c) { return execute('element.duplicate', { elementId: c.id }, {}); } });
  registerTool({ id: 'archive', label: 'حذف العنصر إلى الأرشيف', when: has, run: function (c) { archive(c.id); return null; } });
  /* The top bar belongs to the whole site, not to a page: it is not saved to the library or downloaded from it. */
  function notBar(i) { return has(i) && i.kind !== 'top-bar'; }
  registerTool({ id: 'library_save', label: 'حفظ العنصر في المكتبة', when: notBar, run: saveToLibrary });
  registerTool({ id: 'library_download', label: 'تنزيل العنصر للمكتبة كملف', show: function () { return false; }, when: notBar, run: downloadFromLibrary });
  registerTool({ id: 'create_image', label: 'إنشاء صورة أو فيديو', ui: 'media_new', sizes: true, sizeUi: 'panel', run: function (c) { if (!c.src) throw new Error('اختاري صورة أو فيديو الأول.'); return createBlock('image', { at: c.at, src: c.src, size: c.size }); } });
  registerTool({ id: 'create_perfumes', label: 'إنشاء كارت عطر', ui: 'create', run: function () { throw new Error('إنشاء كارت العطر من اللوحة في المحرر.'); } });
  /* A standard size for the selected element (the free drag handle stays as it is): the host shows the saved groups, this applies the choice on the current screen size only. */
  /* «تعديل المحتوى»: a section or perfume card made in the editor opens the panel it was made in, filled with what it holds (the host shows it: ui 'edit_content'). Owner, 2026-11-30. */
  registerTool({ id: 'edit_content', label: 'تعديل المحتوى', ui: 'edit_content', show: function (i) { return !!(i && i.sectionCard); }, when: function (i) { return !!(i && i.sectionCard); } });
  registerTool({ id: 'size_preset', label: 'أبعاد العنصر', ui: 'size', sizes: true, show: function (i) { return !!i && !(i.sectionCard && i.sectionCard.kind === 'perfumes'); }, when: function (i) { return !!i && i.kind !== 'top-bar' && !(i.sectionCard && i.sectionCard.kind === 'perfumes'); }, run: function (c) { return c.size ? applySize(c.id, c.size) : clearSize(c.id); } });
  /* Rows: two sections, banners or pictures side by side with the platform's fixed gaps (the row and its gaps are laid out by design-layer.js, nothing is dragged into place). */
  registerTool({ id: 'row_join', label: 'ضعه في صف واحد جنب العنصر اللي فوقه', show: function () { return false; }, when: function (i) { return !!(i && i.canRow && i.rowPrev && !i.rowWithPrev); }, run: function (c) { return joinRow(c.id); } });
  registerTool({ id: 'row_split', label: 'رجّعه في صف لوحده', show: function () { return false; }, when: function (i) { return !!(i && i.inRow); }, run: function (c) { return leaveRow(c.id); } });
  /* «ظبّط مسافات الصفحة كلها» (owner, 14 Nov 2026: an item of the right-click menu, not a header button). Shown on every right-click, on the page as a whole. */
  registerTool({ id: 'fix_spacing', label: 'ظبّط مسافات الصفحة كلها', show: function () { return true; }, when: function () { return true; }, run: function () { return fixSpacing(); } });
  registerTool({ id: 'open', label: 'فتح الصفحة', when: function (i) { return !!(i && i.dynamic); }, run: function (c) { enterPage(entryById(c.id)); return null; } });
  /* Back / home are not in the mouse menu any more: the editor header has the «صفحة سابقة» button for them. The tools stay registered
     (the button runs go_back through tool.run) but show:false keeps them out of the menu. */
  registerTool({ id: 'go_back', show: function () { return false; }, label: 'رجوع للصفحة السابقة', when: inner, run: function () { goBack(); return null; } });
  registerTool({ id: 'go_home', show: function () { return false; }, label: 'رجوع للصفحة الرئيسية', when: inner, run: function () { goHome(); return null; } });
  /* the scope tools come after the original editor's, and only show on a page that has a default page */
  registerTool({ id: 'scope_toggle', show: function () { return !!defaultKey(); }, label: function () { return editingDefault() ? 'النطاق الحالي: ' + kindName() + ' — اضغط للرجوع لهذه الصفحة فقط' : 'النطاق الحالي: هذه الصفحة فقط — اضغط لتعديل ' + kindName(); }, run: function () { return setScope(editingDefault() ? 'page' : 'default'); } });
  registerTool({ id: 'scope_reset', show: function () { return !!defaultKey(); }, label: 'إرجاع هذه الصفحة للتصميم الافتراضي', when: ownEdits, run: resetPageToDefault });
  window.ElanEditTools = { register: registerTool, list: function () { return TOOLS.slice(); }, menu: toolList };

  /* ---------- commands from the editor ---------- */
  function archiveList() {
    var def = editingDefault(), key = def ? defaultKey() : layer.pageKey(), scope = ED.isPageKey(key) && work.pages && work.pages[key] ? work.pages[key] : work;
    var out = [], e = (scope.edits && scope.edits.all) || {};
    Object.keys(e).forEach(function (id) {
      if (!e[id].archived) return;
      /* on a default page the archive holds default ids: show them under the id this page's element has now */
      var here = def ? entries().filter(function (x) { return x.did === id; })[0] : entryById(id);
      out.push({ id: here ? here.id : id, name: (here || { name: id }).name });
    });
    return out;
  }
  function scopeInfo() { var k = defaultKey(); return { mode: editingDefault() ? 'default' : 'page', defaultKey: k, key: layer.pageKey(), kindName: k ? kindName() : '' }; }
  function snapshot() { return { revision: baseRevision, design: clone(work), device: device(), dirty: dirty, readOnly: readOnly, scope: scopeInfo(), archive: archiveList(), selected: info(selectedId && entryById(selectedId)) }; }
  function need(id) { var e = id && entryById(id); if (!e) throw new Error('اختاري عنصر الأول.'); return e; }

  /* Before publishing: the smart sections (brand cards, store cards, filtered sections) that show NO perfumes, each with the plain reason.
     Only what the page really shows is judged, so this can never disagree with what a visitor would see. A check that cannot run reports nothing. */
  function publishWarnings() {
    var rows = [];
    try { rows = layer.smartReport(); } catch (e) { return []; }
    return rows.filter(function (r) { return r.count === 0; }).map(function (r) {
      var f = r.filters || {}, why;
      if (f.store) why = 'المتجر ده مفيهوش منتجات ظاهرة للزوار (غالبًا لسه مش مفعّل أو مش مربوط)';
      else if (f.brand) why = 'البراند ده مفيهوش منتجات متاحة دلوقتي';
      else if (r.mode === 'manual') why = 'المنتجات اللي اتختارت فيه مش متاحة دلوقتي';
      else why = 'مفيش منتجات بتطابق الفلتر بتاعه';
      return { id: r.id, name: r.name || 'سيكشن بدون اسم', text: why };
    });
  }

  async function execute(action, p, meta) {
    p = p || {};
    switch (action) {
      case 'page.getState': return snapshot();
      case 'page.check': return { warnings: publishWarnings() };
      case 'page.markSaved': if (readOnly) throw new Error('هذا الإصدار للقراءة فقط ولا يمكن تأكيد حفظه.'); baseRevision = p.revision; undoStack = []; redoStack = []; baseJson = JSON.stringify(work); dirty = true; setDirty(false); if (hostApi) hostApi.revision(baseRevision); return snapshot();
      case 'element.select': select(need(p.elementId).id); return { selected: selectedId };
      case 'element.move': { var e1 = need(p.elementId || selectedId); mutate(function () { var t = edit(device(), e1.id); t.dx = Math.round(+p.dx || 0); t.dy = Math.round(+p.dy || 0); }); return null; }
      case 'element.resize': { var e2 = need(p.elementId || selectedId); if (p.size) return applySize(e2.id, p.size); mutate(function () { var t = edit(device(), e2.id); if (p.w) t.w = Math.round(p.w); if (p.h) t.h = Math.round(p.h); }); return null; }
      case 'element.format': { var e3 = need(p.elementId || selectedId), sty = p.style || {}; mutate(function (d) { var t = edit('all', e3.id); t.style = t.style || {}; Object.keys(sty).forEach(function (k) { if (sty[k] === null) delete t.style[k]; else t.style[k] = sty[k]; }); }); return null; }
      case 'element.setText': { var e4 = need(p.elementId || selectedId); mutate(function () { var t = edit('all', e4.id); t.text = t.text || {}; t.text[lang()] = String(p.text || '').slice(0, 600); }); return null; }
      case 'element.setMedia': { var e5 = need(p.elementId || selectedId); setMedia(e5.id, p.src || await mediaPrompt(e5.id)); return null; }
      case 'element.create': return createBlock(p.kind, p);
      case 'group.create': return createGroup(p);
      case 'group.update': return updateGroup(p);
      case 'perfumes.layout': {   // «تعديل المحتوى» of a perfume card: how its perfumes are laid out (one undo step, like any change of the design)
        var pb = work.blocks.filter(function (b) { return b.id === p.id; })[0];
        if (!isPerfumesCard(pb)) throw new Error('الكارت ده مش كارت عطر.');
        var pr = clone(pb); pr.layout = p.layout; pr.per = p.per;
        if (p.title !== undefined) { if (p.layout === 'glass' && p.title && (p.title.ar || p.title.en)) pr.title = p.title; else delete pr.title; }   // the title over the glass cards' photo: only that layout has one; a caller that says nothing leaves it as it is
        if (p.layout !== 'glass') delete pr.title;
        if (!validBlock(pr)) throw new Error('طريقة العرض غير صالحة.');
        mutate(function (d) { var t = d.blocks.filter(function (b) { return b.id === pb.id; })[0]; t.layout = pr.layout; t.per = pr.per; if (pr.title) t.title = pr.title; else delete t.title; });
        return null;
      }
      case 'section.refresh': { if (!p.ref) throw new Error('معرّف السيكشن مطلوب.'); if (layer.forgetSection) layer.forgetSection(String(p.ref)); repaint(); return null; }
      case 'catalog.show': return showCatalogCard(p);
      case 'element.duplicate': {
        var e6 = need(p.elementId || selectedId), src = work.blocks.filter(function (b) { return b.id === e6.id; })[0];
        if (!src) return copyNative(e6);
        var copy = clone(src); copy.id = 'x-' + rid(); var order = fullOrder(), b0 = base(src.id); var at0 = order.indexOf(src.id) + 1; order.splice(src.float ? at0 : afterFloats(order, at0), 0, copy.id);
        var r0 = e6.el.getBoundingClientRect();
        mutate(function (d) { d.blocks.push(copy); d.order = order; var from = d.edits && ((d.edits.all || {})[src.id]); if (from) d.edits.all[copy.id] = JSON.parse(JSON.stringify(from)); });
        select(copy.id); placeAt(copy.id, { x: r0.left + 20, y: r0.top + 20 }); return { elementId: copy.id };
      }
      case 'tool.run': {
        var tool = TOOLS.filter(function (x) { return x.id === p.id; })[0];
        if (!tool) throw new Error('أداة غير معروفة');
        var ei = p.elementId ? entryById(p.elementId) : null, inf = info(ei);
        if (tool.when && !tool.when(inf)) throw new Error('الأداة دي مش متاحة للعنصر ده.');
        var out = await tool.run({ id: p.elementId || null, info: inf, at: p.at || null, src: typeof p.src === 'string' ? p.src : null, size: tool.sizes && p.size !== undefined ? p.size : null });
        return out === undefined ? null : out;
      }
      case 'element.nudge': {
        var en = need(p.elementId || selectedId), nb = base(en.id);
        var ndx = nb.dx + Math.round(+p.dx || 0), ndy = nb.dy + Math.round(+p.dy || 0);
        mutate(function () { var t = edit(device(), en.id); if (ndx) t.dx = ndx; else delete t.dx; if (ndy) t.dy = ndy; else delete t.dy; });
        return null;
      }
      case 'element.edit': { var e9 = need(p.elementId || selectedId); startText(e9.id); return null; }
      case 'element.archive': archive(need(p.elementId || selectedId).id); return null;
      case 'archive.restore': {
        var archiveId = String(p.elementId || ''), archiveScope = pageScope(archiveId, false) || work, edits = archiveScope.edits || {}, archiveKey = scopeId(archiveId);
        if (!archiveId) throw new Error('معرّف العنصر المؤرشف مطلوب.');
        var archivedHere = Object.keys(edits).some(function (dev) { return edits[dev] && edits[dev][archiveKey] && edits[dev][archiveKey].archived; });
        if (archivedHere) { mutate(function () { var scope = pageScope(archiveId, true); Object.keys(scope.edits || {}).forEach(function (dev) { if (scope.edits[dev][archiveKey]) delete scope.edits[dev][archiveKey].archived; }); }); if (p.place) say('أُعيد العنصر إلى مكانه في المعاينة فقط. اضغطي «حفظ» لنشره.'); }
        else {
          var restored = libraryBlock(p.payload, archiveId);   // checked now, applied at the click when the owner is choosing the place
          if (p.place) return beginPlacing('اضغط بزر الماوس الأيسر على المكان الذي يرجع إليه العنصر', function (at) { putLibraryBlock(restored, at); select(archiveId); say('أُعيد العنصر إلى المعاينة فقط. اضغطي «حفظ» لنشره.'); });
          putLibraryBlock(restored, null);
        }
        select(archiveId); return snapshot();
      }
      /* «حذف نهائي» of an archived element of the owner's own (his library window): the block, its place in the order and every edit saved for it are removed (the others of its row stay together), as ONE undo step; it is gone from the saved design once he presses «حفظ». An element of the platform page itself has no
         block to remove, so it can only be restored. */
      case 'archive.purge': {
        var purgeId = String(p.elementId || '');
        if (!/^x-[A-Za-z0-9_-]+$/.test(purgeId)) throw new Error('عنصر أصلي من المنصة: يمكن استرجاعه فقط، ولا يُحذف نهائيًا.');
        var purgeArchived = scopes().some(function (s) { var e = s.edits || {}; return Object.keys(e).some(function (dev) { return !!(e[dev] && e[dev][purgeId] && e[dev][purgeId].archived); }); });
        var purgeThere = scopes().some(function (s) { return (s.blocks || []).some(function (b) { return b && b.id === purgeId; }); });
        if (!purgeArchived || !purgeThere) throw new Error('العنصر مش في الأرشيف.');
        mutate(function (d) {
          scopes().forEach(function (s) {
            if (Array.isArray(s.blocks)) s.blocks = s.blocks.filter(function (b) { return !(b && b.id === purgeId); });
            if (Array.isArray(s.order)) s.order = s.order.filter(function (x) { return x !== purgeId; });
            if (s.cardOrder) Object.keys(s.cardOrder).forEach(function (k) { if (Array.isArray(s.cardOrder[k])) s.cardOrder[k] = s.cardOrder[k].filter(function (x) { return x !== purgeId; }); });
            Object.keys(s.edits || {}).forEach(function (dev) {
              var b = s.edits[dev], up = b[purgeId] && b[purgeId].beside;
              var kids = Object.keys(b).filter(function (k) { return b[k] && b[k].beside === purgeId; });
              kids.forEach(function (k, n) { if (up) b[k].beside = up; else if (n === 0) delete b[k].beside; else b[k].beside = kids[0]; });   // the others of its row stay together
              delete b[purgeId];
            });
          });
        });
        selectedId = null; reselect();
        say('حُذف العنصر نهائيًا من الأرشيف في المعاينة فقط. اضغط «حفظ» لتثبيت الحذف.');
        return snapshot();
      }
      case 'library.insert': {
        var made = libraryBlock(p.payload, null);
        if (p.place) return beginPlacing('اضغط بزر الماوس الأيسر على المكان الذي يُضاف عنده العنصر', function (at) { putLibraryBlock(made, at); say('أُدرج العنصر في المعاينة فقط. اضغطي «حفظ» لنشره إلى المتجر.'); });
        return putLibraryBlock(made, null);
      }
      case 'media.place': {
        var mediaSrc = String(p.src || '');
        if (!validBlock({ id: 'x-probe', type: 'image', src: mediaSrc, alt: {}, style: { align: 'center', size: 'md' } })) throw new Error('رابط الصورة أو الفيديو مش مسموح.');
        return beginPlacing('اضغط بزر الماوس الأيسر على المكان المطلوب للصورة', function (at) {
          var target = pick(at.x, at.y);
          if (target && takesMedia(target) && !mediaOf(target).has) { setMedia(target.id, mediaSrc); select(target.id); }
          else createBlock('image', { src: mediaSrc, at: at });
          say('تم تطبيق الوسيط على المعاينة فقط؛ اضغطي «حفظ» لنشره.');
        });
      }
      case 'placement.cancel': return { cancelled: endPlacing() };
      case 'history.undo': return { ok: undo() };
      case 'history.redo': return { ok: redo() };
      case 'ui.openFormatPanel': if (p.elementId) select(need(p.elementId).id); if (!selectedId) throw new Error('اضغطي على عنصر في الصفحة الأول.'); return null;
      case 'ui.openMediaPanel': { var id7 = p.elementId || selectedId; if (!id7) throw new Error('اختاري بانر أو صورة الأول.'); setMedia(id7, await mediaPrompt(id7)); return null; }
      case 'ui.openCreatePanel':
        if (p.kind === 'text') return createBlock('text', { at: p.at, float: true, text: 'اكتب نصك هنا' });
        if (p.kind === 'banner' || p.kind === 'text_block') return createBlock(p.kind, { at: p.at });
        if (p.kind === 'image') { var src8 = await mediaPrompt(); return createBlock('image', { src: src8, at: p.at }); }
        if (['section', 'brand', 'store', 'perfume', 'occasion', 'note'].indexOf(p.kind) !== -1) return createSmart(p.kind, { at: p.at });
        throw new Error('نوع إنشاء غير مدعوم: ' + p.kind);
      case 'page.setScope': return setScope(p.scope);
      case 'library.open': return { openLibrary: true };
      case 'page.save': throw new Error('الحفظ بيتم من الإديتور نفسه بعد التحقق من الإدارة.');
      default: throw new Error('أمر غير مدعوم');
    }
  }

  /* Says what is wrong, in words the owner can act on, using the code and GitHub's own answer that /api/editor returns. */
  function stateErrorText(status, j) {
    var code = j && typeof j.error === 'string' ? j.error : '';
    var d = j && j.detail && typeof j.detail === 'object' ? j.detail : {};
    var extra = (d.githubStatus ? ' GitHub ' + d.githubStatus : '') + (d.githubMessage ? ': ' + String(d.githubMessage).slice(0, 120) : '') + (d.cause ? ' (' + String(d.cause).slice(0, 80) + ')' : '') + (d.token && d.token.length ? ' — المفتاح المحفوظ: نوعه ' + String(d.token.type).slice(0, 12) + ' وطوله ' + Number(d.token.length) + ' حرف وآخره «' + String(d.token.last4 || '').slice(0, 4) + '».' : '');
    if (code === 'github_auth_failed') return 'GitHub رفض المفتاح GITHUB_TOKEN: غلط أو منتهي أو صلاحيته ناقصة (لازم Contents: Read and write على مستودع elan-scents).' + extra;
    if (code === 'github_unreachable') return 'السيرفر ما قدرش يوصل لـ GitHub.' + extra;
    if (code === 'github_read_failed') return 'GitHub ردّ بشيء غير متوقع عند قراءة design/home.json.' + extra;
    return 'تعذر قراءة آخر إصدار منشور (' + status + (code ? ' ' + code : '') + ').' + extra;
  }

  async function loadBase() {
    var r = await editorFetch('/api/editor?action=state');
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok || !j.ok) {
      var why = r.status === 503 ? 'إعدادات الإديتور ناقصة على السيرفر' + (j.missing && j.missing.length ? ': ' + j.missing.join('، ') : '') + '.'
        : r.status === 401 || r.status === 403 ? 'الحساب ده مش مصرح له (محتاج أدمن المنصة). سجلي الدخول تاني.'
        : stateErrorText(r.status, j);
      var e = new Error('state'); e.userMessage = why; throw e;
    }
    baseRevision = j.revision === null || j.revision === undefined ? 'initial' : j.revision;
    readOnly = j.readOnly === true;
    work = ED.normalize(j.design || { version: ED.VERSION }, { strict: false }).design;
    undoStack = []; redoStack = []; dirty = false; baseJson = JSON.stringify(work);
    repaint();
    return { revision: baseRevision, design: clone(work) };
  }

  function editorParentOrigin() {
    var raw = new URLSearchParams(location.search).get('elan_editor_origin');
    if (!raw || raw.length > 300) return location.origin;
    try {
      var u = new URL(raw);
      var localHttp = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
      /* The editor and this storefront are one origin on Cloudflare, so the parent is trusted only when it is this very origin
         (the default) or a local test server. No other host is ever accepted as an editor. */
      if (u.username || u.password || u.pathname !== '/' || u.search || u.hash || u.origin !== raw) return location.origin;
      if (localHttp && u.origin === raw) return u.origin;
      return location.origin;
    } catch (_) { return location.origin; }
  }

  hostApi = Bridge.install({
    allowedEditorOrigins: [editorParentOrigin()],
    authorize: async function (context) {
      bridgeTicket = context && typeof context.ticket === 'string' ? context.ticket : bridgeTicket;
      bridgeSession = context && typeof context.session === 'string' ? context.session : bridgeSession;
      if (!bridgeTicket) return false;
      /* One request answers every action of the menu, so one dropped answer (a network blip, a busy server) used to fail the item silently: a failure that is not an answer from
         the server about the session (no answer, 429, 5xx) is asked once more; a 401 is the session really gone and is not retried. */
      for (var attempt = 0; attempt < 2; attempt++) {
        try { var r = await editorFetch('/api/editor-session'); if (r.ok) return true; if (r.status < 500 && r.status !== 429) return false; } catch (_) { /* no answer: once more */ }
        if (attempt === 0) await new Promise(function (again) { setTimeout(again, 400); });
      }
      return false;
    },
    onTicket: function (ticket) { bridgeTicket = ticket; },
    getState: async function () { if (!work) await loadBase(); return snapshot(); },
    execute: execute
  });
  work = null;
  window.ElanEditMode = { state: snapshot, execute: function (a, p) { return execute(a, p || {}, {}); }, _debug: function () { return work; } };
})();
