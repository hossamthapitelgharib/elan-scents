/* Élan Editor — the creation panels (section, brand, store, perfume ad «إعلان عطر», perfume cards «كارت عطر», occasion, note), shown in the editor window.
   They are the panels of the original editor file, same markup, same sizes (the section panel is a 760-790px dialog, the name panels 380px),
   so they are drawn in this window and not inside the 390px phone frame where they used to be squeezed.
   - Filters, perfume results and size lists come from /api/editor-data (the real catalogue, admin only).
   - Brand / store / occasion / note: the name is matched to the existing record or creates it (no duplicates).
   - A section or perfume card is stored in editor_sections / editor_section_items first; then the block that references it is
     created INSIDE the platform page through the bridge's own `element.create`, so undo, save and publish stay unchanged.
   The menu tools carry ui "create" (edit-mode.js); the host menu calls window.elanLiveCreate(tool, at). Colours are white on purpose
   (the storefront is white; see tests/editor-white-surfaces.test.js), everything else is the original. */
(function (root) {
  'use strict';

  /* ---------- pure helpers (also exercised by tests/editor-panels.test.js) ---------- */
  function localCairo(iso) {
    if (!iso) return '';
    var parts = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso)).forEach(function (p) { if (p.type !== 'literal') parts[p.type] = p.value; });
    return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
  }
  /* "2026-10-20T09:00" typed as Cairo time -> the UTC instant it means (handles the daylight-saving offset). */
  function cairoUTC(text) {
    if (!text) return null;
    var wanted = Date.parse(text + 'Z'), guess = wanted;
    if (!isFinite(wanted)) throw new Error('موعد غير صحيح');
    for (var n = 0; n < 4; n++) {
      var shown = Date.parse(localCairo(new Date(guess).toISOString()) + 'Z');
      guess += wanted - shown;
    }
    return new Date(guess).toISOString();
  }

  /* [control, label, options list, provider key, saved filter key] */
  var FILTERS = [
    ['brand', 'البراند', 'brands', 'brand_id', 'brand'],
    ['store', 'المتجر', 'stores', 'store_id', 'store'],
    ['category', 'الفئة', 'categories', 'category_id', 'cat'],
    ['occasion', 'المناسبة', 'occasions', 'occasion_id', 'occ'],
    ['note', 'النوتة العطرية', 'notes', 'note_id', 'note'],
    ['size', 'الحجم', 'sizes', 'size_ml', 'size_ml']
  ];

  /* values: chosen option value per control plus min/max; labels: the shown name of each chosen option.
     provider = what the catalogue lookup receives (record ids); saved = what the storefront section stores (names). */
  function buildFilters(values, labels) {
    var provider = {}, saved = {};
    FILTERS.forEach(function (f) {
      var value = values[f[0]];
      if (value === undefined || value === null || value === '') return;
      if (f[0] === 'size') { var ml = Number(value); provider.size_ml = ml; saved.size_ml = ml; return; }
      provider[f[3]] = String(value);
      saved[f[4]] = String((labels && labels[f[0]]) || '');
    });
    ['min', 'max'].forEach(function (key) {
      var value = values[key];
      if (value === undefined || value === null || value === '') return;
      var number = Number(value);
      if (!isFinite(number) || number < 0) throw new Error('راجع حدود السعر.');
      provider['price_' + key] = number; saved[key] = number;
    });
    if (provider.price_min !== undefined && provider.price_max !== undefined && provider.price_min > provider.price_max) throw new Error('راجع حدود السعر.');
    return { provider: provider, saved: saved };
  }

  /* t: { enabled, mode: 'dates' | 'duration', start, end, count, unit: 'hours' | 'days' } -> the server's timer object. */
  function timerPayload(t) {
    if (!t || !t.enabled) return { mode: 'none' };
    if (t.mode === 'duration') {
      var count = Number(t.count);
      if (!isFinite(count) || count < 1 || Math.floor(count) !== count) throw new Error('حدد مدة أكبر من صفر.');
      var hours = t.unit === 'days' ? count * 24 : count;
      if (hours > 2147483647) throw new Error('المدة طويلة أكثر من اللازم.');
      return { mode: 'duration', duration_hours: hours };
    }
    var starts = cairoUTC(t.start), ends = cairoUTC(t.end);
    if (!starts || !ends || Date.parse(ends) <= Date.parse(starts)) throw new Error('حدد مواعيد صحيحة.');
    return { mode: 'window', starts_at: starts, ends_at: ends };
  }

  /* model: { name, purpose, mode: 'manual' | 'automatic', filters: {provider, saved}, picks: [{productSizeId}], timer } */
  function sectionBody(model) {
    var manual = model.mode === 'manual';
    return {
      name: model.name,
      purpose: model.purpose,
      selection_mode: manual ? 'manual' : 'auto',
      filters: model.filters.saved,
      product_size_ids: manual ? model.picks.map(function (p) { return p.productSizeId; }) : [],
      timer: model.timer
    };
  }

  /* Several cards at once (owner, 2026-11-30): the same limit the design keeps for one group (design-schema.js GROUP_LIMITS.cards). */
  var GROUP_MAX = 12;
  function clampCount(v) { var n = Math.round(+v); return n >= 1 ? Math.min(GROUP_MAX, n) : 1; }
  /* «إنشاء كارت عطر» (owner, 2026-12-05): perfumes picked one by one, shown as one row, as rows or as a strip. The same limits the design keeps (design-schema.js PERFUMES_PER_MAX): at most 20 cards on a line
     (so one row holds 20; the owner raised it from 6 on 2026-12-07), and a block holds at most PICKS_MAX perfumes. */
  var PER_MAX = 20, PICKS_MAX = 24, LAYOUTS = ['rows', 'row', 'strip', 'glass'];
  /* the ways a group of cards can be shown, the schema's own list (grid first); the three carousels each say in one line what the visitor will see */
  var SHOW_MODES = (root && root.ElanDesign && root.ElanDesign.GROUP_MODES) || ['grid', 'strip', 'pager', 'focus', 'hero', 'center'];
  var GLASS_HELP = 'العطور على بطاقات زجاجية فوق صورة أو فيديو ترفعه بعد الإنشاء من قائمة الماوس (رفع صورة أو فيديو)، وتتحرك بالسحب.';
  var CAROUSEL_HELP = {
    focus: 'الكارت اللي في النص كبير وواضح، وجنبيه كروت أصغر مموّهة ومعتّمة، واسم كل كارت أسفله، والسحب بيكرر الكروت، وتحتها نقطة لكل كارت.',
    hero: 'الكارت اللي في النص كبير، وجنبيه كروت أقصر ظاهر جزء منها، واسم كل كارت أسفله، والسحب بيكرر الكروت، وتحتها نقطة لكل كارت.',
    center: 'كل الكروت بمقاس واحد، والكارت اللي في النص واضح وجنبيه مموّهين على الحافتين، واسمه تحت الصورة، والسحب بيكرر الكروت، وتحتها نقطة لكل كارت.'
  };

  function clampPer(v) { var n = Math.round(+v); return n >= 1 ? Math.min(PER_MAX, n) : 1; }
  /* The way the perfumes are laid out, as the design stores it: { layout, per }. A single row has no per (it holds every card). */
  function displayChoice(layout, per, title) {
    var l = LAYOUTS.indexOf(layout) === -1 ? 'rows' : layout, out = { layout: l, per: clampPer(per) };
    if (title !== undefined && l === 'glass') out.title = { ar: String(title || '').trim().slice(0, 160) };   // the words over the glass cards' photo (empty clears them); only that layout has a photo to put them on
    return out;
  }
  /* What the fields hold for one card. `filters` are the chosen option ids per control, `labels` their shown names (what the section stores). */
  function blankCard() {
    return { name: '', purpose: '', mode: 'manual', filters: {}, labels: {}, min: '', max: '', picks: [], timer: { enabled: false, timing: 'dates', start: '', end: '', count: '1', unit: 'hours' } };
  }
  /* One card's fields, checked and turned into the body the server takes: the rules the one-card panel always had. */
  function cardBody(c, perfume, many) {
    if (!perfume && !many && (!String(c.name || '').trim() || !String(c.purpose || '').trim())) throw new Error('اكتب الاسم والغرض.');
    if (many) {
      /* the perfumes of a perfume card: chosen by hand, named after the first of them (the name is only the record's label, nothing is written on the card), no filters kept and no timer */
      var list = c.picks || [];
      if (!list.length) throw new Error('اختر عطرًا واحدًا على الأقل من قائمة النتائج.');
      return sectionBody({
        name: (String(list[0].name) + (list.length > 1 ? ' و' + (list.length - 1) + ' كمان' : '')).slice(0, 120),
        purpose: 'perfumes', mode: 'manual', filters: { provider: {}, saved: {} }, picks: list, timer: { mode: 'none' }
      });
    }
    var automatic = c.mode === 'automatic';
    if (!automatic && !(c.picks && c.picks.length)) throw new Error(perfume ? 'اختر اسم عطر واحدًا من قائمة النتائج.' : 'اختر عطرًا واحدًا على الأقل من قائمة النتائج.');
    var values = { min: c.min, max: c.max };
    FILTERS.forEach(function (f) { values[f[0]] = (c.filters || {})[f[0]] || ''; });
    var t = c.timer || {};
    var body = sectionBody({
      name: perfume ? c.picks[0].name : String(c.name).trim(),
      purpose: perfume ? 'perfume' : String(c.purpose).trim(),
      mode: automatic ? 'automatic' : 'manual',
      filters: buildFilters(values, c.labels || {}),
      picks: c.picks || [],
      timer: timerPayload({ enabled: t.enabled, mode: t.timing, start: t.start, end: t.end, count: t.count, unit: t.unit })
    });
    if (perfume) body.filters = {};      // the filters only helped to find the name: the card is that one perfume, not a store's offer of it
    return body;
  }
  /* A saved section's filters (names, as the storefront keeps them) back into the panel's fields: the shown name per control, and the price limits. */
  function filtersFromSaved(saved) {
    var labels = {}, src = saved && typeof saved === 'object' ? saved : {};
    FILTERS.forEach(function (f) { var v = src[f[4]]; if (v !== undefined && v !== null && v !== '') labels[f[0]] = String(v); });
    return { labels: labels, min: src.min === undefined || src.min === null ? '' : String(src.min), max: src.max === undefined || src.max === null ? '' : String(src.max) };
  }
  /* The server's timer of a saved section back into the panel's timer fields. */
  function timerFromServer(t) {
    var base = { enabled: false, timing: 'dates', start: '', end: '', count: '1', unit: 'hours' };
    if (!t || !t.mode || t.mode === 'none') return base;
    if (t.mode === 'window') return Object.assign(base, { enabled: true, timing: 'dates', start: localCairo(t.starts_at), end: localCairo(t.ends_at) });
    var hours = Number(t.duration_hours) || 1, days = hours % 24 === 0;
    return Object.assign(base, { enabled: true, timing: 'duration', count: String(days ? hours / 24 : hours), unit: days ? 'days' : 'hours' });
  }

  var KINDS = { section: 1, brand: 1, store: 1, perfume: 1, perfumes: 1, occasion: 1, note: 1 };
  var NAME_KINDS = {
    brand: { key: 'brand', title: 'إنشاء كارت براند', dim: 'أبعاد كارت البراند', label: 'اسم البراند', required: 'اكتب اسم البراند', done: 'تم إنشاء كارت البراند.' },
    store: { key: 'store', title: 'إنشاء كارت متجر', dim: 'أبعاد كارت المتجر', label: 'اسم المتجر', required: 'اكتب اسم المتجر', done: 'تم إنشاء كارت المتجر.' },
    occasion: { key: 'occ', title: 'إنشاء كارت مناسبة', dim: 'أبعاد كارت المناسبة', label: 'اسم المناسبة', required: 'اكتب الاسم', done: 'تم إنشاء كارت المناسبة.' },
    note: { key: 'note', title: 'إنشاء كارت نوتة عطرية', dim: 'أبعاد كارت النوتة', label: 'اسم النوتة العطرية', required: 'اكتب الاسم', done: 'تم إنشاء كارت النوتة.' }
  };

  var helpers = { localCairo: localCairo, cairoUTC: cairoUTC, buildFilters: buildFilters, timerPayload: timerPayload, sectionBody: sectionBody, FILTERS: FILTERS, GROUP_MAX: GROUP_MAX, clampCount: clampCount, PER_MAX: PER_MAX, PICKS_MAX: PICKS_MAX, clampPer: clampPer, displayChoice: displayChoice, blankCard: blankCard, cardBody: cardBody, filtersFromSaved: filtersFromSaved, timerFromServer: timerFromServer };
  if (typeof module === 'object' && module && module.exports) module.exports = helpers;

  if (!root || !root.document) return;
  var doc = root.document;

  /* ---------- server calls ---------- */
  var ERRORS = {
    section_name_required: 'اكتب اسم السيكشن.',
    invalid_section_timer: 'مواعيد المؤقت غير صحيحة.',
    invalid_section_filter: 'أحد الفلاتر غير صالح.',
    invalid_perfume_filter: 'راجع قيم الفلاتر.',
    invalid_section_purpose: 'اكتب الغرض من السيكشن.',
    manual_section_items_required: 'اختر عطرًا واحدًا على الأقل.',
    section_item_not_available: 'أحد العطور المختارة لم يعد متاحًا.',
    catalog_name_required: 'اكتب اسمًا صحيحًا.',
    catalog_identity_conflict: 'هذا الاسم يتعارض مع سجل موجود.',
    data_provider_failed: 'تعذر قراءة بيانات الكتالوج.',
    unauthorized: 'انتهت الجلسة. أعد فتح المحرر.',
    forbidden: 'هذا الحساب غير مصرح له.'
  };
  /* The editor session (one open editor tab) the records created here belong to: a save keeps them, leaving without a save removes them. */
  function editorSession() { var live = root.elanLiveEditorBridge, s = live && typeof live.getState === 'function' ? live.getState().session : ''; return s || undefined; }
  function data(action, payload) {
    return root.fetch('/api/editor-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', cache: 'no-store', body: JSON.stringify(Object.assign({ action: action, session: editorSession() }, payload || {})) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok || !j.ok) throw new Error(ERRORS[j.error] || 'تعذر الاتصال بالكتالوج.');
          return j;
        });
      });
  }
  function rid() { var a = new Uint8Array(5); root.crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return (b % 36).toString(36); }).join(''); }

  /* Create the central section first, then the block that references it, inside the platform page through the bridge. */
  function commit(kind, section, at, size, extra) {
    var live = root.elanLiveEditorBridge;
    if (!live || typeof live.request !== 'function' || !live.getState().connected) return Promise.reject(new Error('وضع التحرير غير جاهز.'));
    var elementId = 'x-' + rid();
    section.element_id = elementId;
    return data('section.create', { section: section }).then(function (j) {
      if (!j.ref || j.ref !== elementId) throw new Error('لم يتم تأكيد إنشاء القسم المركزي.');
      return live.request('element.create', Object.assign({ kind: 'smart', ref: j.ref, semanticKind: kind, at: at || null, size: size || undefined }, extra || {}));
    });
  }

  /* Ask the platform page (through the bridge) to redraw with the catalog as it is now, and select the card it shows for the record just created. */
  function showInPage(action, payload) {
    var live = root.elanLiveEditorBridge;
    if (!live || typeof live.request !== 'function' || !live.getState().connected) return Promise.reject(new Error('وضع التحرير غير جاهز.'));
    return live.request(action, payload);
  }

  /* ---------- panel styling: the original editor's section panel rules, in the order the original loads them ---------- */
  var STYLE = [
    '.sectionPanelClean{width:760px;max-width:95vw;background:#fffdf8;color:#28251e;padding:22px}',
    '.sectionPanelClean h3{margin:0 0 18px;color:#866329}',
    '.sectionPanelClean .sectionGrid{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
    '.sectionPanelClean .filterGrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}',
    '.sectionPanelClean label{margin:0;display:flex;flex-direction:column;gap:6px;font-size:13px}',
    '.sectionPanelClean input,.sectionPanelClean select{width:100%;min-width:0;background:white;min-height:38px}',
    '.sectionPanelClean fieldset{margin:15px 0;padding:14px;border:1px solid #e0d0af;border-radius:12px}',
    '.sectionPanelClean legend{font-weight:bold;color:#8c6830;padding:0 7px}',
    '.sectionPanelClean .selectionList{display:grid;gap:7px;margin-top:12px}',
    '.sectionPanelClean .chosenPerfume{display:flex;align-items:center;gap:10px;border:1px solid #e4d7be;background:white;border-radius:8px;padding:9px;font-size:13px}',
    '.sectionPanelClean .chosenPerfume span{flex:1}',
    '.sectionPanelClean .notice{font-size:12px;color:#716344;line-height:1.7;padding:9px 0;background:none}',
    '.sectionPanelClean .actions{display:flex;gap:10px;margin-top:16px}.sectionPanelClean .actions button{flex:1}',
    '.sectionPanelClean .primary{background:#28241e;color:#efdeb8}',
    '.sectionPanelClean .toggle{display:flex;flex-direction:row;align-items:center;gap:8px}.sectionPanelClean .toggle input{width:auto;min-height:0}',
    '@media(max-width:560px){.sectionPanelClean .filterGrid{grid-template-columns:1fr 1fr}.sectionPanelClean{padding:14px}.sectionPanelClean .sectionGrid{grid-template-columns:1fr}}',
    '.sectionPanelClean [hidden]{display:none!important}',
    '.sectionPanelClean{width:1000px!important}.sectionPanelClean .manualLayout{display:grid;grid-template-columns:minmax(0,1fr) 270px;gap:14px}.sectionPanelClean .manualResults{border:1px solid #d7c29c;border-radius:12px;padding:12px;background:#fffaf0;max-height:420px;overflow:auto}.sectionPanelClean .manualResults h4{margin-top:0}.sectionPanelClean .manualResults label{display:flex;flex-direction:row;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid #e7ddc8}.sectionPanelClean .manualResults input{width:auto;min-height:0}.sectionPanelClean .modeHelp{font-size:12px;line-height:1.8;color:#756443;margin:8px 0}@media(max-width:700px){.sectionPanelClean .manualLayout{grid-template-columns:1fr}}',
    '.sectionPanelClean{width:min(790px,94vw)!important;max-height:92dvh!important;padding:20px!important;background:#fffdf9;color:#302b23;border:1px solid #c8ae79;border-radius:18px;box-shadow:0 24px 80px #0003;overflow:auto}',
    '.sectionPanelClean::backdrop{background:rgba(21,19,15,.45)}',
    '.sectionPanelClean h3{font-size:19px;font-weight:700;line-height:1.4;color:#86642e;margin:0 0 15px!important;padding-bottom:12px;border-bottom:1px solid #e9dec8}',
    '.sectionPanelClean label{font-size:12px;line-height:1.5;font-weight:500;gap:5px;min-width:0}',
    '.sectionPanelClean input,.sectionPanelClean select{width:100%;min-width:0;font:12px Tahoma,Arial;min-height:35px!important;height:35px;padding:7px 9px;border:1px solid #dccfb6;border-radius:7px;background:#fff;box-shadow:none;color:#302b23}',
    '.sectionPanelClean input:focus,.sectionPanelClean select:focus{outline:2px solid #cfb57966;outline-offset:1px;border-color:#ae8d4e}',
    '.sectionPanelClean input:disabled,.sectionPanelClean select:disabled{background:#f1eee7;color:#938977}',
    '.sectionPanelClean button{font:12px Tahoma,Arial;padding:8px 12px;border-radius:8px;min-height:34px}',
    '.sectionPanelClean fieldset{margin:12px 0;padding:12px;border:1px solid #e2d6bd;border-radius:12px;background:#faf7f0;min-width:0}',
    '.sectionPanelClean legend{font-size:13px;font-weight:700;color:#86642e;padding:0 7px}',
    '.sectionPanelClean .sectionGrid{display:grid;grid-template-columns:1fr 1fr;gap:10px}',
    '.sectionPanelClean .filterGrid{grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:9px}',
    '.sectionPanelClean .manualLayout{grid-template-columns:minmax(0,1fr) 225px;gap:12px;align-items:start}',
    '.sectionPanelClean .manualResults{padding:10px;max-height:255px!important;min-height:110px;border:1px solid #ddcba7;background:#fffdf8;border-radius:10px;overflow:auto}',
    '.sectionPanelClean .manualResults h4{font-size:13px;color:#76582a;margin:0 0 9px;padding-bottom:7px;border-bottom:1px solid #ece2cf}',
    '.sectionPanelClean .manualResults label{font-size:12px;padding:7px 0;gap:6px}',
    '.sectionPanelClean .manualResults p{font-size:12px;line-height:1.8;color:#827459;margin:6px 0}',
    '.sectionPanelClean .manualResults input[type=checkbox],.sectionPanelClean .toggle input{width:16px;height:16px;min-height:16px!important;padding:0;flex-shrink:0}',
    '.sectionPanelClean .selectionList{gap:6px;margin-top:9px;max-height:110px;overflow:auto}',
    '.sectionPanelClean .chosenPerfume{font-size:12px;padding:7px 9px;background:#fff;border-color:#e2d7c3}',
    '.sectionPanelClean .notice,.sectionPanelClean .modeHelp{font-size:11px;line-height:1.7;color:#827358;padding:5px 0;margin:5px 0}',
    '.sectionPanelClean .toggle{font-size:12px;margin-bottom:9px;gap:8px}',
    '.sectionPanelClean .actions{margin-top:14px;padding-top:12px;border-top:1px solid #e9dec8;gap:10px}',
    '.sectionPanelClean .actions button{min-height:39px;font-size:13px}',
    '.sectionPanelClean .primary{background:#30291f;color:#f1dfb7;border-color:#30291f}',
    '.sectionPanelClean [hidden]{display:none!important}',
    '@media(max-width:650px){.sectionPanelClean{width:94vw!important;padding:14px!important}.sectionPanelClean .manualLayout{grid-template-columns:1fr!important}.sectionPanelClean .filterGrid{grid-template-columns:repeat(2,minmax(0,1fr))!important}.sectionPanelClean .manualResults{max-height:190px!important}}',
    '.sectionPanelClean .groupField{margin:12px 0;padding:12px;border:1px solid #e2d6bd;border-radius:12px;background:#faf7f0;min-width:0}',
    '.sectionPanelClean .groupHead{font-size:13px;font-weight:700;color:#86642e;margin-bottom:8px}',
    '.sectionPanelClean .groupGrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}',
    '.sectionPanelClean .cardStepper{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.sectionPanelClean .cardStepper .stepLabel{flex:1;text-align:center;font-size:13px;font-weight:700;color:#86642e}',
    '.sectionPanelClean .cardChips{display:flex;flex-wrap:wrap;gap:5px;width:100%}',
    '.sectionPanelClean .cardChips button{min-width:34px;min-height:30px;padding:4px 8px}',
    '.sectionPanelClean .cardChips button.on{background:#f6ecd4;outline:2px solid #c8962a}',
    '@media(max-width:650px){.sectionPanelClean .groupGrid{grid-template-columns:repeat(2,minmax(0,1fr))}}',
    '.sectionPanelClean .manualResults{min-height:300px!important;max-height:420px!important}@media(max-width:650px){.sectionPanelClean .manualResults{min-height:220px!important;max-height:330px!important}}'
  ].join('\n');

  /* ---------- tiny DOM helper ---------- */
  function h(tag, attrs, kids) {
    var node = doc.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'style') node.style.cssText = value;
      else if (value === true) node.setAttribute(key, '');
      else if (value !== false && value != null) node.setAttribute(key, value);
    });
    (kids || []).forEach(function (kid) { if (kid != null) node.appendChild(typeof kid === 'string' ? doc.createTextNode(kid) : kid); });
    return node;
  }
  function option(value, text) { return h('option', { value: value, text: text }); }
  function fieldset(title) { return h('fieldset', {}, [h('legend', { text: title })]); }

  function toast(text) { if (typeof root.markBridge === 'function') root.markBridge(text); }

  var active = null;
  function closePanel() {
    if (!active) return;
    var dlg = active; active = null;
    try { if (dlg.open) dlg.close(); } catch (_) { /* already closed */ }
    if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
  }
  function mount(dlg) {
    closePanel();
    if (!doc.getElementById('elan-lc-style')) { var style = h('style', { id: 'elan-lc-style' }); style.textContent = STYLE; doc.head.appendChild(style); }
    dlg.addEventListener('close', function () { if (active === dlg) { active = null; if (dlg.parentNode) dlg.parentNode.removeChild(dlg); } });
    doc.body.appendChild(dlg);
    active = dlg;
    dlg.showModal();
  }
  function failure(host, before, text) {
    var box = host.querySelector('[data-error]');
    if (!text) { if (box) box.remove(); return; }
    if (!box) { box = h('div', { role: 'alert', 'data-error': 'true', style: 'margin-top:10px;font-size:12px;line-height:1.7;color:#a3281f' }); host.insertBefore(box, before); }
    box.textContent = text;
  }

  /* ---------- name-only panels: brand, store, occasion, note (the original's 380px panel) ---------- */
  function openName(kind, at, ratios) {
    var spec = NAME_KINDS[kind];
    /* «أبعاد كارت …»: automatic, or one of the common shapes. A brand card has none: it is made in the brand strip, whose cards all have one frame, and its picture is resized to fill it (2026-11-19, 2026-11-21). */
    var field = kind !== 'brand' && ratios && root.elanRatioField ? root.elanRatioField(ratios, spec.dim) : null;
    var dlg = h('dialog', { style: 'width:380px;max-width:92vw;padding:22px;background:#fffdf8;border:1px solid #c6aa70;border-radius:14px' });
    var title = h('h3', { text: spec.title, style: 'margin:0 0 18px;color:#87652d' });
    var input = h('input', { type: 'text', autocomplete: 'off', maxlength: '120', style: 'display:block;width:100%;margin-top:8px;padding:10px;background:white' });
    var label = h('label', {}, [spec.label, input]);
    var create = h('button', { text: 'إنشاء', style: 'flex:1;background:#29251e;color:#f0dfb9' });
    var cancel = h('button', { text: 'إلغاء', style: 'flex:1' });
    var actions = h('div', { style: 'display:flex;gap:10px;margin-top:18px' }, [create, cancel]);
    dlg.append(title, label); if (field) dlg.appendChild(field.node); dlg.appendChild(actions);
    function fail(text) { failure(dlg, actions, text); }
    input.addEventListener('input', function () { input.setCustomValidity(''); fail(''); });
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); create.click(); } });
    cancel.onclick = closePanel;
    create.onclick = function () {
      var value = input.value.trim();
      if (!value) { input.focus(); input.setCustomValidity(spec.required); input.reportValidity(); return; }
      create.disabled = cancel.disabled = true; create.textContent = 'جارٍ الإنشاء…'; fail('');
      data('catalog.create', { kind: kind, name: value }).then(function (catalog) {
        if (!catalog.record || !catalog.record.id || !catalog.record.name) throw new Error('لم يتم تأكيد مطابقة أو إنشاء سجل الكتالوج.');
        /* A brand card is the brand's own card in the brand strip, nothing else (owner, 2026-11-19): no block is made under the strip, and the strip shows it at once instead of at its next refresh. */
        if (kind === 'brand') return showInPage('catalog.show', { brand: String(catalog.record.name) });
        var filters = {}; filters[spec.key] = String(catalog.record.name);
        return commit(kind, { name: String(catalog.record.name), purpose: kind, selection_mode: 'auto', filters: filters, product_size_ids: [], timer: { mode: 'none' } }, at, field && field.get());
      }).then(function () { closePanel(); toast(spec.done + ' اضغط حفظ لنشرها.'); })
        .catch(function (e) { fail((e && e.message) || 'تعذر الإنشاء.'); create.disabled = cancel.disabled = false; create.textContent = 'إنشاء'; });
    };
    mount(dlg); input.focus();
  }

  /* ---------- section and perfume-card panel (the original's .sectionPanelClean dialog) ---------- */
  /* One panel makes ONE card, or several together (owner, 2026-11-30): «عدد الكروت» 1 to 12, shown as a grid of rows or as one strip, all of one size; the content of each card is chosen
     one by one in the same fields («كارت 1 من 4»). Made together they become one group in the page (the group.create action); one card is made exactly as before.
     With `edit` ({ ref }) the same panel opens on a card that exists («تعديل المحتوى»), filled with what it holds, and changes that record. */
  function openSection(kind, at, ratios, edit) {
    var perfume = kind === 'perfume', many = kind === 'perfumes', editing = !!(edit && edit.ref);
    /* «إنشاء سيكشن» and «إنشاء كارت عطر» each make CARDS in the page (owner, 2026-11-28): the card of a section holds its perfumes and opens their page, the card of a perfume is one perfume picked
       here by name and opens that perfume's own page; the owner chooses the cards' size below and puts a picture or a video on each from the menu. */
    /* «إنشاء كارت عطر» (kind perfumes, owner 2026-12-05) is the platform's own perfume cards for the perfumes picked here: their size is the platform's, so there is no size field, no name or purpose and no timer;
       the owner picks the perfumes (as many as he likes) and how they are laid out. The old single-perfume tool is now «إنشاء إعلان عطر» (kind perfume), made exactly as before. */
    var field = !editing && !many && ratios && root.elanRatioField ? root.elanRatioField(ratios, perfume ? 'أبعاد إعلان العطر' : 'أبعاد السيكشن') : null;      // automatic, or one of the common shapes
    var cards = [blankCard()], idx = 0, picks = cards[0].picks, results = [], serial = 0, made = [], optionsReady = false, original = null;

    var nameInput = h('input', { type: 'text', autocomplete: 'off', maxlength: '120' });
    var purposeInput = h('input', { type: 'text', autocomplete: 'off', maxlength: '80' });
    var basics = h('div', { class: 'sectionGrid' }, [h('label', {}, ['اسم السيكشن', nameInput]), h('label', {}, ['الغرض من السيكشن', purposeInput])]);
    if (perfume || many) basics.style.display = 'none';

    var content = fieldset('اختيار العطور');
    var mode = h('select', { 'aria-label': 'طريقة الاختيار' }, [option('manual', 'اختيار عطور محددة'), option('automatic', 'تلقائي حسب الفلاتر')]);
    var help = h('div', { class: 'modeHelp' });
    var controls = {};
    var grid = h('div', { class: 'filterGrid' });
    FILTERS.forEach(function (f) {
      var select = h('select', { title: 'قائمة الأسماء تأتي من سابابيس عند الربط' }, [option('', 'الكل')]); select.disabled = true; controls[f[0]] = select;
      grid.appendChild(h('label', {}, [f[1], select]));
    });
    var minInput = h('input', { type: 'number', min: '0', step: 'any' }), maxInput = h('input', { type: 'number', min: '0', step: 'any' });
    grid.appendChild(h('label', {}, ['السعر من', minInput])); grid.appendChild(h('label', {}, ['السعر إلى', maxInput]));
    var message = h('div', { class: 'notice', 'aria-live': 'polite' });
    var chosen = h('div', { class: 'selectionList' });
    var main = h('div', {}, [grid, message, chosen]);
    var sidebar = h('div', { class: 'manualResults' });
    var layout = h('div', { class: 'manualLayout' }, [main, sidebar]);
    var autoButton = h('button', { class: 'primary', type: 'button', text: 'إضافة العناصر' });
    var feedback = h('span', { style: 'font-size:12px;color:#79643f;display:none' });
    function tell(text) { feedback.textContent = text; feedback.style.display = text ? '' : 'none'; }
    var bar = h('div', { style: 'display:flex;align-items:center;gap:10px;margin-top:12px;flex-wrap:wrap' }, [autoButton, feedback]);
    var modeLabel = h('label', {}, [mode]);
    /* a perfume card is one perfume picked by hand: no choice of how, and the filters only help to find its name */
    if (perfume || many) { mode.value = 'manual'; modeLabel.hidden = true; }
    content.appendChild(modeLabel); content.appendChild(help); content.appendChild(layout); content.appendChild(bar);

    var timerBox = fieldset('توقيت السيكشن');
    var enabled = h('input', { type: 'checkbox' });
    var timing = h('select', {}, [option('dates', 'بداية ونهاية محددتان'), option('duration', 'مدة من أول حفظ للسيكشن')]);
    var timingLabel = h('label', {}, ['طريقة التوقيت', timing]);
    var startInput = h('input', { type: 'datetime-local' }), endInput = h('input', { type: 'datetime-local' });
    var dateGrid = h('div', { class: 'sectionGrid' }, [h('label', {}, ['البداية، توقيت مصر', startInput]), h('label', {}, ['النهاية، توقيت مصر', endInput])]);
    var countInput = h('input', { type: 'number', min: '1', step: '1', value: '1' });
    var unit = h('select', {}, [option('hours', 'ساعات'), option('days', 'أيام')]);
    var durationGrid = h('div', { class: 'sectionGrid' }, [h('label', {}, ['المدة', countInput]), h('label', {}, ['الوحدة', unit])]);
    timerBox.appendChild(h('label', { class: 'toggle' }, [enabled, 'تشغيل التوقيت'])); timerBox.appendChild(timingLabel); timerBox.appendChild(dateGrid); timerBox.appendChild(durationGrid);
    if (many) timerBox.style.display = 'none';

    /* how many cards, and how they are shown (.groupField: the part that is not in the original panel; it is only in the panel when cards are being made) */
    var howMany = h('input', { type: 'number', min: '1', max: String(GROUP_MAX), step: '1', value: '1', 'aria-label': 'عدد الكروت' });
    var howShow = h('select', { 'aria-label': 'طريقة العرض' }, [option('grid', 'شبكة (صفوف)'), option('strip', 'شريط واحد قابل للتمرير'), option('pager', 'صفحات كاملة بتمرير أفقي مع نقاط ترقيم'), option('focus', 'كاروسيل التركيز بجوانب مضبّبة'), option('hero', 'كاروسيل الكارت البطل'), option('center', 'صورة مركزية باسمها أسفلها')]);
    var rowsInput = h('input', { type: 'number', min: '1', max: String(GROUP_MAX), step: '1', value: '1', 'aria-label': 'عدد الصفوف' });
    var showLabel = h('label', {}, ['طريقة العرض', howShow]), rowsLabel = h('label', {}, ['عدد الصفوف', rowsInput]);
    var groupHelp = h('div', { class: 'notice' });
    var groupBox = h('div', { class: 'groupField' }, [h('div', { class: 'groupHead', text: 'عدد الكروت وطريقة عرضها' }), h('div', { class: 'groupGrid' }, [h('label', {}, ['عدد الكروت', howMany]), showLabel, rowsLabel]), groupHelp]);
    var prev = h('button', { type: 'button', text: 'السابق' }), next = h('button', { type: 'button', text: 'التالي' }), stepLabel = h('span', { class: 'stepLabel' }), chips = h('div', { class: 'cardChips' });
    var stepper = h('div', { class: 'groupField cardStepper', hidden: true }, [prev, stepLabel, next, chips]);
    /* how the picked perfumes are shown (kind perfumes): rows with N cards each, one row holding them all, or a horizontal strip with N cards showing; and how many were picked */
    var showHow = h('select', { 'aria-label': 'طريقة العرض' }, [option('rows', 'صفوف'), option('row', 'صف واحد'), option('strip', 'شريط أفقي قابل للتمرير'), option('glass', 'بطاقات زجاجية على خلفية صورة')]);
    var perInput = h('input', { type: 'number', min: '1', max: String(PER_MAX), step: '1', value: '2', 'aria-label': 'عدد العطور' });
    var perLabel = h('label', {}, ['عدد العطور في كل صف', perInput]);
    var pickedCount = h('div', { class: 'notice', 'data-picked-count': 'true', role: 'status' });
    var titleInput = h('input', { type: 'text', maxlength: '160', 'aria-label': 'عنوان فوق الصورة', placeholder: 'مثال: 4 عطور بسعر 1' });
    var titleLabel = h('label', { hidden: true }, ['عنوان فوق الصورة (اختياري)', titleInput]);
    var perfumesBox = h('div', { class: 'groupField perfumesBox' }, [h('div', { class: 'groupHead', text: 'طريقة عرض العطور' }), h('div', { class: 'groupGrid' }, [h('label', {}, ['طريقة العرض', showHow]), perLabel, titleLabel]), pickedCount]);
    /* «تعديل المحتوى» on a card that belongs to a group (owner, 11 Dec 2026): the group's own container can be edited too, how ALL its cards are laid out (rows, one strip, or full pages with dots); it is the group.update action, one undo step, and it is kept by the editor's «حفظ» like any change of the page */
    var grp = editing && edit.group && edit.group.id ? edit.group : null;
    var gShow = h('select', { 'aria-label': 'طريقة عرض المجموعة' }, [option('grid', 'شبكة (صفوف)'), option('strip', 'شريط واحد قابل للتمرير'), option('pager', 'صفحات كاملة بتمرير أفقي مع نقاط ترقيم'), option('focus', 'كاروسيل التركيز بجوانب مضبّبة'), option('hero', 'كاروسيل الكارت البطل'), option('center', 'صورة مركزية باسمها أسفلها')]);
    var gRows = h('input', { type: 'number', min: '1', max: String(grp ? Math.max(1, grp.cards) : 1), step: '1', value: '1', 'aria-label': 'عدد صفوف المجموعة' });
    var gRowsLabel = h('label', {}, ['عدد الصفوف', gRows]), gHelp = h('div', { class: 'notice' });
    var groupEditBox = h('div', { class: 'groupField groupEditBox' }, [h('div', { class: 'groupHead', text: 'طريقة عرض المجموعة كلها' }), h('div', { class: 'groupGrid' }, [h('label', {}, ['طريقة العرض', gShow]), gRowsLabel]), gHelp]);
    if (grp) { gShow.value = grp.mode; gRows.value = String(grp.rows || 1); }
    function groupChoice() { var rows = Math.min(Math.max(1, Math.round(+gRows.value) || 1), Math.max(1, grp ? grp.cards : 1)); return { mode: gShow.value, rows: gShow.value === 'grid' ? rows : 1 }; }
    function groupChanged() { if (!grp) return false; var c = groupChoice(); return c.mode !== grp.mode || (c.mode === 'grid' && c.rows !== (grp.rows || 1)); }
    function paintGroupEdit() {
      if (!grp) return;
      gRowsLabel.hidden = gShow.value !== 'grid';
      var c = groupChoice(), n = grp.cards, words = c.rows === 1 ? 'صف واحد' : c.rows === 2 ? 'صفين' : c.rows + ' صفوف';
      gHelp.textContent = (c.mode === 'strip' ? 'الـ' + n + ' كروت في صف واحد يتحرك بالسحب.' : c.mode === 'pager' ? 'الـ' + n + ' كروت، كل كارت في صفحة كاملة تتحرك بالسحب الأفقي، وتحتها نقطة لكل صفحة.' : CAROUSEL_HELP[c.mode] ? 'الـ' + n + ' كروت. ' + CAROUSEL_HELP[c.mode] : 'الـ' + n + ' كروت في شبكة من ' + words + '.') + ' التغيير بيشمل كروت المجموعة كلها، ويثبت بزر «حفظ» في المحرر.';
    }
    gShow.addEventListener('change', paintGroupEdit); gRows.addEventListener('input', paintGroupEdit); paintGroupEdit();
    var editNote = h('div', { class: 'groupField notice', role: 'status' }, [editing ? 'جارٍ تحميل محتوى الكارت…' : '']);
    editNote.hidden = !editing;

    var save = h('button', { class: 'primary', text: perfume ? 'حفظ إعلان العطر' : many ? 'حفظ كارت العطر' : 'حفظ السيكشن' });
    var cancel = h('button', { text: 'إلغاء' });
    var actions = h('div', { class: 'actions' }, [save, cancel]);
    var title = editing ? (perfume ? 'تعديل محتوى إعلان العطر' : many ? 'تعديل محتوى كارت العطر' : 'تعديل محتوى السيكشن') : (perfume ? 'إنشاء إعلان عطر' : many ? 'إنشاء كارت عطر' : 'إنشاء سيكشن');
    var dlg = h('dialog', { class: 'sectionPanelClean', style: 'width:760px;max-height:90vh' }, [
      h('h3', { text: title }), editing ? editNote : null, grp ? groupEditBox : null, many ? perfumesBox : editing ? null : groupBox, editing || many ? null : stepper, basics, content, timerBox].concat(field ? [field.node] : [], [actions]));

    function fail(text) { failure(dlg, actions, text); }
    function count() { return editing || many ? 1 : clampCount(howMany.value); }
    function showing() { var n = count(); return { mode: n > 1 && SHOW_MODES.indexOf(howShow.value) > 0 ? howShow.value : 'grid', rows: Math.min(n, clampCount(rowsInput.value)) }; }
    function saveLabel() { var n = count(); return editing ? 'حفظ التعديل' : n > 1 ? 'حفظ ' + n + ' كروت' : (perfume ? 'حفظ إعلان العطر' : many ? 'حفظ كارت العطر' : 'حفظ السيكشن'); }
    function filled(c) { return perfume || many ? c.picks.length > 0 : !!(c.name.trim() && c.purpose.trim() && (c.mode === 'automatic' || c.picks.length)); }
    function currentFilters() {
      var values = { min: minInput.value, max: maxInput.value }, labels = {};
      FILTERS.forEach(function (f) {
        var select = controls[f[0]], picked = select.options[select.selectedIndex];
        values[f[0]] = select.value; labels[f[0]] = picked ? picked.textContent : '';
      });
      return buildFilters(values, labels);
    }
    /* what the fields hold now goes into the card being shown, and back out when another card is shown */
    function saveCurrent() {
      var c = cards[idx];
      c.name = nameInput.value; c.purpose = purposeInput.value; c.mode = mode.value; c.min = minInput.value; c.max = maxInput.value; c.picks = picks;
      if (optionsReady) FILTERS.forEach(function (f) { var select = controls[f[0]], picked = select.options[select.selectedIndex]; c.filters[f[0]] = select.value; c.labels[f[0]] = picked ? picked.textContent : ''; });
      c.timer = { enabled: enabled.checked, timing: timing.value, start: startInput.value, end: endInput.value, count: countInput.value, unit: unit.value };
    }
    function loadCard(i) {
      idx = i; var c = cards[i];
      nameInput.value = c.name; purposeInput.value = c.purpose; mode.value = perfume || many ? 'manual' : c.mode; minInput.value = c.min; maxInput.value = c.max; picks = c.picks;
      if (optionsReady) FILTERS.forEach(function (f) { controls[f[0]].value = c.filters[f[0]] || ''; });
      enabled.checked = c.timer.enabled; timing.value = c.timer.timing; startInput.value = c.timer.start; endInput.value = c.timer.end; countInput.value = c.timer.count; unit.value = c.timer.unit;
      fail(''); applyMode(); applyTimer(); paintChosen(); paintGroup(); refresh();
    }
    function go(i) { saveCurrent(); loadCard(i); }
    function paintGroup() {
      var n = count(), many = n > 1, s = showing(), words = s.rows === 1 ? 'صف واحد' : s.rows === 2 ? 'صفين' : s.rows + ' صفوف';
      showLabel.hidden = !many; rowsLabel.hidden = !many || howShow.value !== 'grid';
      groupHelp.textContent = !many ? '' : s.mode === 'strip' ? n + ' كروت في صف واحد يتحرك بالسحب.' : s.mode === 'pager' ? n + ' كروت، كل كارت في صفحة كاملة تتحرك بالسحب الأفقي، وتحتها نقطة لكل صفحة.' : CAROUSEL_HELP[s.mode] ? n + ' كروت. ' + CAROUSEL_HELP[s.mode] : n + ' كروت في ' + words + '، بحد أقصى ' + Math.ceil(n / s.rows) + ' في الصف.';
      stepper.hidden = editing || !many;
      stepLabel.textContent = 'كارت ' + (idx + 1) + ' من ' + n; prev.disabled = idx === 0; next.disabled = idx >= n - 1;
      chips.textContent = '';
      for (var i = 0; i < n; i++) (function (at) {
        var chip = h('button', { type: 'button', 'data-card-chip': String(at), class: at === idx ? 'on' : '', 'aria-pressed': at === idx ? 'true' : 'false', text: (at + 1) + (filled(cards[at]) && at !== idx ? ' ✓' : '') });
        chip.onclick = function () { go(at); };
        chips.appendChild(chip);
      })(i);
      if (field) { var head = field.node.querySelector('.ratioHead'); if (head) head.textContent = many ? 'أبعاد الكروت (مقاس واحد لكلها)' : (perfume ? 'أبعاد إعلان العطر' : 'أبعاد السيكشن'); }
      if (!save.disabled) save.textContent = saveLabel();
    }
    /* the display box (kind perfumes): the number field says what its number means for the chosen way, the single row has none (it holds every perfume), and the count of picks is always in view */
    function paintPerfumes() {
      if (!many) return;
      var how = showHow.value, n = picks.length;
      perLabel.hidden = how === 'row';
      titleLabel.hidden = how !== 'glass';
      perLabel.firstChild.textContent = how === 'strip' || how === 'glass' ? 'عدد العطور الظاهرة في الشريط' : 'عدد العطور في كل صف';
      pickedCount.textContent = 'عدد العطور المختارة: ' + n + (how === 'row' && n > PER_MAX ? ' — الصف الواحد يتسع لـ ' + PER_MAX + ' عطور فقط' : '') + (how === 'glass' ? ' — ' + GLASS_HELP : '');
    }
    function paintChosen() {
      chosen.textContent = '';
      paintPerfumes();
      picks.forEach(function (p, index) {
        var remove = h('button', { type: 'button', text: 'إزالة' });
        remove.onclick = function () { picks.splice(index, 1); paintChosen(); paintResults(); paintPerfumes(); };
        chosen.appendChild(h('div', { class: 'chosenPerfume' }, [h('span', { text: p.name + (p.sizeLabel ? ' — ' + p.sizeLabel : '') }), remove]));
      });
    }
    /* One row per perfume with its own add button (the original turns its checkbox rows into these). */
    function paintResults() {
      sidebar.textContent = '';
      sidebar.appendChild(h('h4', { text: 'العطور الناتجة عن الفلترة' }));
      if (!results.length) { sidebar.appendChild(h('p', { text: 'لا توجد نتائج جاهزة، أو جارٍ تحميلها.' })); return; }
      results.slice(0, 500).forEach(function (p) {
        var added = picks.some(function (x) { return x.productSizeId === p.product_size_id; });
        var name = p.name + (p.size_label ? ' — ' + p.size_label : '');
        var button = h('button', { type: 'button', 'data-single-add': 'true', style: 'white-space:nowrap;padding:7px 10px;background:' + (added ? '#e3efe2' : '#fffaf0'), text: added ? (perfume ? '✓ تم الاختيار' : '✓ تمت الإضافة') : (perfume ? 'اختيار' : 'إضافة') });
        button.disabled = added;
        button.onclick = function (ev) {
          ev.preventDefault();
          var one = { productId: p.product_id, productSizeId: p.product_size_id, name: p.name, sizeLabel: p.size_label || null };
          if (perfume) picks = [one];      // one perfume only: choosing another replaces the first
          else if (many && picks.length >= (showHow.value === 'row' ? PER_MAX : PICKS_MAX) && !picks.some(function (x) { return x.productSizeId === p.product_size_id; })) {
            fail(showHow.value === 'row' ? 'الصف الواحد يتسع لـ ' + PER_MAX + ' عطور فقط. اختر «صفوف» أو «شريط أفقي» لعطور أكتر.' : 'الحد الأقصى ' + PICKS_MAX + ' عطرًا في الكارت الواحد.'); return;
          }
          else if (!picks.some(function (x) { return x.productSizeId === p.product_size_id; })) picks.push(one);
          cards[idx].picks = picks; fail(''); paintChosen(); paintResults(); paintGroup();
        };
        sidebar.appendChild(h('label', { 'data-per-perfume': 'true', 'data-perfume-name': name, style: 'display:flex' }, [h('span', { text: name, style: 'flex:1' }), button]));
      });
    }
    function validRows(rows) {
      return Array.isArray(rows) && !rows.some(function (p) { return !p.product_id || !p.product_size_id || !p.name; });
    }
    function refresh() {
      var seq = ++serial; results = []; paintResults();
      var f;
      try { f = currentFilters(); } catch (e) { message.textContent = e.message; return Promise.resolve(); }
      message.textContent = 'جارٍ قراءة نتائج الفلترة…';
      return data('perfumes', { filters: f.provider }).then(function (j) {
        if (seq !== serial) return;
        if (!validRows(j.rows)) throw new Error('bad rows');
        results = j.rows; message.textContent = 'عدد النتائج المتاحة: ' + results.length; paintResults();
      }).catch(function () {
        if (seq !== serial) return;
        results = []; message.textContent = 'تعذر قراءة النتائج؛ لم تُضف بيانات بديلة.'; paintResults();
      });
    }
    function loadOptions() {
      message.textContent = 'جارٍ تحميل قوائم سابابيس…';
      return data('options').then(function (j) {
        FILTERS.forEach(function (f) {
          var list = j.options && j.options[f[2]];
          if (!Array.isArray(list)) throw new Error('قائمة ناقصة');
          var select = controls[f[0]];
          select.textContent = ''; select.appendChild(option('', 'كل ' + f[1]));
          list.forEach(function (record) {
            var id = f[0] === 'size' ? record.size_ml : record.id;
            if (id === undefined || id === null || !record.name) return;
            select.appendChild(option(String(id), record.name));
          });
          select.disabled = false; select.onchange = refresh;
        });
        optionsReady = true;
        /* a card opened for editing names its filters by what they were called when it was saved: the options list gives the ids back */
        cards.forEach(function (c) { FILTERS.forEach(function (f) {
          if (c.filters[f[0]] || !c.labels[f[0]]) return;
          var found = Array.prototype.filter.call(controls[f[0]].options, function (o) { return f[0] === 'size' ? o.value === c.labels[f[0]] : o.textContent === c.labels[f[0]]; })[0];
          if (found) c.filters[f[0]] = found.value;
        }); });
        FILTERS.forEach(function (f) { controls[f[0]].value = cards[idx].filters[f[0]] || ''; });
        return refresh();
      }).catch(function () { message.textContent = 'تعذر تحميل قوائم سابابيس. لن يتم تعويضها بقيم وهمية.'; });
    }
    function applyMode() {
      var manual = mode.value === 'manual';
      sidebar.hidden = !manual; chosen.hidden = !manual; autoButton.hidden = manual; help.hidden = manual;      // the bar itself stays, as in the original (it has no height while its button is hidden)
      help.textContent = manual ? '' : 'كل العطور المطابقة للفلاتر تدخل في السيكشن تلقائيًا بعد الربط، بدون تحديد عطر فردي أو حد مختارات.';
      tell('');
      layout.style.gridTemplateColumns = manual ? 'minmax(0,1fr) 225px' : '1fr';
    }
    function applyTimer() {
      timingLabel.hidden = !enabled.checked;
      dateGrid.hidden = !enabled.checked || timing.value !== 'dates';
      durationGrid.hidden = !enabled.checked || timing.value !== 'duration';
    }
    mode.onchange = function () { fail(''); applyMode(); paintGroup(); };
    minInput.onchange = maxInput.onchange = refresh;
    enabled.onchange = timing.onchange = applyTimer;
    showHow.onchange = function () { fail(''); paintPerfumes(); };
    perInput.onchange = function () { perInput.value = String(clampPer(perInput.value)); };
    howMany.onchange = howShow.onchange = rowsInput.onchange = function () {
      /* the fields hold a whole number inside the limits; cards the owner already filled stay in memory when the number goes down and come back when it goes up again */
      howMany.value = String(clampCount(howMany.value)); rowsInput.value = String(Math.min(count(), clampCount(rowsInput.value)));
      saveCurrent(); while (cards.length < count()) cards.push(blankCard());
      if (idx > count() - 1) loadCard(count() - 1); else paintGroup();
    };
    prev.onclick = function () { if (idx > 0) go(idx - 1); };
    next.onclick = function () { if (idx < count() - 1) go(idx + 1); };
    applyMode(); applyTimer(); paintResults(); paintGroup(); paintPerfumes();

    /* "إضافة العناصر": count what the current filters match right now; the saved section keeps following them. */
    autoButton.onclick = function () {
      var f;
      try { f = currentFilters(); } catch (e) { tell(e.message); return; }
      autoButton.disabled = true; tell('جارٍ إضافة نتائج الفلترة…');
      data('perfumes', { filters: f.provider }).then(function (j) {
        if (!validRows(j.rows)) throw new Error('bad rows');
        tell('أضيفت ' + j.rows.length + ' نتيجة إلى إعداد السيكشن. اضغط ' + save.textContent + ' لاعتمادها.');
      }).catch(function () { tell('تعذر تحميل العناصر؛ لم تُعتمد نتائج بديلة.'); })
        .then(function () { autoButton.disabled = false; });
    };
    cancel.onclick = closePanel;
    /* Enter in the name or purpose box confirms, as it does in the small name panels; what is still missing is told in the panel's own words */
    [nameInput, purposeInput].forEach(function (box) { box.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && !save.disabled) { ev.preventDefault(); save.click(); } }); });
    save.onclick = function () {
      fail('');
      var n = count(), bodies = [];
      saveCurrent();
      try {
        for (var i = 0; i < n; i++) {
          try { bodies.push(cardBody(cards[i], perfume, many)); }
          catch (e) { if (n > 1) { go(i); throw new Error('كارت ' + (i + 1) + ': ' + e.message); } throw e; }
        }
      } catch (e) { fail(e.message); return; }
      var shown = many ? displayChoice(showHow.value, perInput.value, titleInput.value) : null;
      if (many && shown.layout === 'row' && picks.length > PER_MAX) { fail('الصف الواحد يتسع لـ ' + PER_MAX + ' عطور فقط. شيل ' + (picks.length - PER_MAX) + ' أو اختر «صفوف» أو «شريط أفقي».'); return; }
      /* a card opened for editing whose lists could not be read keeps the filters it had: they are not guessed from empty fields */
      if (editing && !optionsReady && original && !perfume && !many) bodies[0].filters = original.filters || {};
      save.disabled = cancel.disabled = true; save.textContent = editing ? 'جارٍ الحفظ…' : 'جارٍ الإنشاء…';
      var regroup = groupChanged() ? groupChoice() : null;
      var job = editing ? updateCard(edit.ref, bodies[0]).then(function () { return many && edit.id ? showInPage('perfumes.layout', { id: edit.id, layout: shown.layout, per: shown.per, title: shown.title }) : null; }).then(function () { return regroup ? showInPage('group.update', { id: grp.id, mode: regroup.mode, rows: regroup.rows }) : null; })
        : n === 1 ? commit(kind, bodies[0], at, field && field.get(), shown)
          : commitGroup(kind, bodies, made, at, field && field.get(), showing());
      job.then(function () { closePanel(); toast(editing ? (regroup ? 'تم تعديل محتوى الكارت وطريقة عرض المجموعة. المحتوى ظاهر في الموقع الآن، وطريقة العرض تثبت بزر حفظ.' : 'تم تعديل محتوى الكارت، وهو ظاهر في الموقع الآن.') : n > 1 ? 'تم إنشاء ' + n + ' كروت. اضغط حفظ لنشرها.' : (perfume ? 'تم إنشاء إعلان العطر.' : many ? 'تم إنشاء كارت العطر.' : 'تم إنشاء كارت السيكشن.') + ' اضغط حفظ لنشره.'); })
        .catch(function (e) {
          fail((e && e.message) || (editing ? 'تعذر حفظ التعديل.' : 'تعذر الإنشاء.'));
          save.disabled = cancel.disabled = false; save.textContent = saveLabel();
        });
    };

    mount(dlg);
    /* the section panel puts the cursor in its name box; the perfume card has no name box, and the original shows no focused field there */
    if (!perfume && !many) nameInput.focus(); else if (root.document.activeElement && root.document.activeElement.blur) root.document.activeElement.blur();
    loadOptions();
    if (editing) {
      save.disabled = true;
      data('section.get', { ref: edit.ref }).then(function (j) {
        var s = j.section, c = cards[0], dropped = 0, f = filtersFromSaved(s.filters);
        original = s;
        c.name = s.name || ''; c.purpose = perfume || many ? '' : (s.purpose || ''); c.mode = s.selection_mode === 'auto' ? 'automatic' : 'manual';
        c.picks = (s.items || []).filter(function (it) { if (!it.name) dropped++; return !!it.name; }).map(function (it) { return { productId: it.product_id, productSizeId: it.product_size_id, name: it.name, sizeLabel: it.size_label || null }; });
        c.labels = f.labels; c.filters = {}; c.min = f.min; c.max = f.max; c.timer = timerFromServer(s.timer);
        if (optionsReady) FILTERS.forEach(function (x) { var o = Array.prototype.filter.call(controls[x[0]].options, function (op) { return x[0] === 'size' ? op.value === c.labels[x[0]] : op.textContent === c.labels[x[0]]; })[0]; if (o) c.filters[x[0]] = o.value; });
        editNote.textContent = 'التعديل على محتوى الكارت بيظهر في الموقع فورًا، من غير ما تضغط حفظ.' + (dropped ? ' ' + dropped + ' عطر لم يعد متاحًا في الكتالوج وسيُحذف من الكارت عند الحفظ.' : '');
        if (many) { var back = displayChoice(edit.layout, edit.per); showHow.value = back.layout; perInput.value = String(back.per); titleInput.value = String((edit.title && (edit.title.ar || edit.title.en)) || ''); }
        loadCard(0); save.disabled = false; save.textContent = saveLabel();
      }).catch(function (e) { editNote.textContent = (e && e.message) || 'تعذر تحميل محتوى الكارت.'; });
    }
  }

  /* Saves a card opened for editing: the same record changes (so every card that shows it follows), then the page draws it again from the catalog and not from what it remembered. */
  function updateCard(ref, body) {
    return data('section.update', { ref: ref, section: body }).then(function () { return showInPage('section.refresh', { ref: ref }); });
  }
  /* Several cards: each section is made in the catalog (a card already made with the same content is not made twice when a retry follows a failure), then the page gets ONE group.create. */
  function commitGroup(kind, bodies, made, at, size, show) {
    var live = root.elanLiveEditorBridge;
    if (!live || typeof live.request !== 'function' || !live.getState().connected) return Promise.reject(new Error('وضع التحرير غير جاهز.'));
    var refs = [];
    return bodies.reduce(function (chain, body, i) {
      return chain.then(function () {
        var key = JSON.stringify(body);
        if (made[i] && made[i].key === key) { refs.push(made[i].ref); return null; }
        var elementId = 'x-' + rid();
        return data('section.create', { section: Object.assign({}, body, { element_id: elementId }) }).then(function (j) {
          if (!j.ref || j.ref !== elementId) throw new Error('لم يتم تأكيد إنشاء القسم المركزي.');
          made[i] = { key: key, ref: j.ref }; refs.push(j.ref);
        }).catch(function (e) { throw new Error('كارت ' + (i + 1) + ': ' + ((e && e.message) || 'تعذر الإنشاء.')); });
      });
    }, Promise.resolve()).then(function () {
      return live.request('group.create', { semanticKind: kind, cards: refs.map(function (ref) { return { ref: ref }; }), mode: show.mode, rows: show.rows, size: size || undefined, at: at || null });
    });
  }

  function open(kind, at, ratios, edit) {
    if (!KINDS[kind]) throw new Error('نوع إنشاء غير مدعوم: ' + kind);
    if (NAME_KINDS[kind]) openName(kind, at, ratios); else openSection(kind, at, ratios, edit);
  }

  /* The host menu calls this for the tools whose ui is "create" (ids create_section, create_brand, ...). */
  root.elanLiveCreate = function (tool, at) {
    var match = /^create_(section|brand|store|perfumes|perfume|occasion|note)$/.exec(tool && tool.id || '');
    if (!match) throw new Error('أداة إنشاء غير معروفة.');
    open(match[1], at, tool && tool.sizes);
  };
  /* The host menu calls this for «تعديل المحتوى» (ui "edit_content") on a section or perfume card: the same panel, filled with what the card holds. */
  root.elanLiveEditContent = function (el) {
    var card = el && el.sectionCard;
    if (!card || !card.ref) throw new Error('الكارت ده مش كارت سيكشن ولا كارت عطر.');
    open(card.kind === 'perfume' ? 'perfume' : card.kind === 'perfumes' ? 'perfumes' : 'section', null, null, { ref: String(card.ref), id: card.id ? String(card.id) : '', layout: card.layout, per: card.per, title: card.title || null, group: card.group || null });
  };
  root.elanLiveCreatePanels = { open: open, close: closePanel, helpers: helpers };
})(typeof window !== 'undefined' ? window : null);
