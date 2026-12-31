/* Élan Scents — storefront design layer.
   Reads /design/home.json and applies it on top of the existing page after every render().
   Safe by construction: if the file is missing, invalid or empty, the page is left exactly as it is. */
(function () {
  'use strict';
  var ED = window.ElanDesign;
  if (!ED) return;

  var design = null;
  var editing = false;
  var touched = [];
  var lastDevice = null;
  var SEC_NAMES = { brands: 'الماركات', offers: 'العروض', new: 'وصل حديثًا', cats: 'الأقسام', master: 'الأعلى مبيعًا', occ: 'المناسبات', notes: 'النوتات العطرية', soon: 'قريبًا', stores: 'المتاجر' };
  var STYLE_ID = 'elan-design-style';
  var CSS = [
    '.elan-block{max-width:900px;margin:18px auto;padding:0 16px;box-sizing:border-box}',
    '.elan-align-start{text-align:start}.elan-align-center{text-align:center}.elan-align-end{text-align:end}',
    '.elan-text p{margin:0;line-height:1.9;white-space:pre-line}',
    '.elan-size-sm p,.elan-size-sm h3{font-size:14px}.elan-size-md p,.elan-size-md h3{font-size:17px}',
    '.elan-size-lg p,.elan-size-lg h3{font-size:22px}.elan-size-xl p,.elan-size-xl h3{font-size:30px}',
    '.elan-banner{position:relative;overflow:hidden;isolation:isolate;border-radius:14px;padding:36px 20px;background-size:100% 100%;background-repeat:no-repeat;background-position:center}',
    '.elan-banner>.elan-bgvideo{position:absolute;inset:0;width:100%;height:100%;object-fit:fill;z-index:-1;pointer-events:none}',
    /* the picture of a banner is drawn as it is: no dark veil over it (owner, 2026-12-02: «البانر غامق جدا صورته عن الأصل»). Words on it, if the owner writes any, carry their own shadow. */
    '.elan-banner.elan-empty{display:none}',
    '.elan-banner.elan-empty-edit{min-height:140px;background-color:#f6ecd4;outline:1.5px dashed #c8962a;outline-offset:-5px}',
    '.elan-banner>*{position:relative}.elan-banner h3,.elan-banner p{margin:6px 0;color:#fff;text-shadow:0 1px 6px rgba(0,0,0,.55)}',
    '.elan-image img,.elan-image video{max-width:100%;height:auto;display:block;margin:0 auto;border-radius:12px}',
    '.elan-block a{color:inherit;text-decoration:none;display:block}',
    '.elan-smart{max-width:1200px}.elan-smart h3{margin:0 0 12px;text-align:start}',
    /* The top bar was hidden in the editor: the header, which sits just under it, goes up to the top. */
    'html body.elan-no-bar header{top:0!important}',
    /* A free text: a zero-height slot in the flow (nothing moves for it) and the text itself laid over the page from that slot. */
    /* The frame is the fixed thing and the picture or video adapts to it (owner, 2026-11-21): it is resized, larger or smaller, to the frame's own width and height and fills it whole, so nothing is cut and no colour or blurred copy is made up behind it. */
    '[data-elan-fit]{isolation:isolate}.elan-image[data-elan-fit]{overflow:hidden;border-radius:12px}',
    '[data-elan-fit] img,[data-elan-fit] video{display:block;object-fit:contain}',
    /* The platform's two fixed gaps (owner, 2026-11-12): the space between one row of the page and the next (--elan-gap-y: 80px; it was 14px + 22px + 46px of padding ≈ 80px on 2026-11-12. It was 54px for one day (29 Nov), and on 2026-11-30 the owner found the room around his cards too small (the perfume card under the brands, his four section cards, and the sections after them) and asked for the old one back: do not narrow it again unless he asks)
       and the space between two things in one row (--elan-gap-x: the gap the platform already leaves between its cards). Rows built by the editor use these and nothing else. */
    ':root{--elan-gap-y:80px;--elan-gap-x:var(--cg,16px)}',
    '.elan-row{display:flex;flex-wrap:nowrap;justify-content:center;align-items:flex-start;column-gap:var(--elan-gap-x);box-sizing:border-box;width:100%;max-width:1200px;margin-inline:auto;padding-inline:var(--cp,16px)}',
    '.elan-row>*{margin:0!important;min-width:0;max-width:100%;flex:1 1 0!important}',
    '.elan-row>.elan-block{padding-inline:0;max-width:100%}',
    /* A group of cards made together (owner, 2026-11-30): inside it the cards are the platform's own distance apart, both across and down (--cg, the gap between perfumes in a strip and in the page of all
       perfumes); the 80px (--elan-gap-y) is between the group and what is above and below it, set by spaceRows like every other row of the page. A grid keeps the card's width (up to 340) so the gap
       between two cards is exactly --cg, and a strip is one row that scrolls sideways, as the perfume strips do. */
    '.elan-group{box-sizing:border-box;width:100%;max-width:1200px;margin-inline:auto;padding:0 var(--cp,16px)}',
    '.elan-group>*{margin:0!important;min-width:0;max-width:none!important}',
    '.elan-group-grid{display:grid;grid-template-columns:repeat(var(--gcols,2),minmax(0,340px));justify-content:center;align-items:start;gap:var(--cg,16px)}',
    '.elan-group-grid>*{width:auto!important}',
    '.elan-group-strip{--elan-strip-w:min(340px,45.5vw);display:flex;flex-wrap:nowrap;gap:var(--cg,16px);overflow-x:auto;scroll-snap-type:none;-webkit-overflow-scrolling:touch;padding-block:6px}',
    '.elan-group-strip>*{flex:0 0 auto!important}',
    /* A pager (owner, 2026-12-07: «صفحات كاملة بتمرير أفقي مع نقاط ترقيم»): one card to a full page, swiped sideways, a dot under it for every page. Each card's slot is exactly the track's width (the card is at most 340 wide
       and sits in the middle of its slot by its own side margins, so it snaps by its centre: a snap by the start edge would take the side margin off every page), so the page snaps whole and the dot that is lit is the page that shows. */
    '.elan-pager-track{display:flex;flex-wrap:nowrap;overflow-x:auto;scroll-snap-type:x mandatory;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding-block:6px}',
    '.elan-pager-track::-webkit-scrollbar{display:none}',
    '.elan-pager-track>*{flex:0 0 auto!important;scroll-snap-align:center;scroll-snap-stop:always;margin-block:0!important;margin-inline:max(0px,calc((100% - 340px) / 2))!important}',
    '.elan-pager-dots{display:flex;justify-content:center;align-items:center;gap:8px;padding-top:12px}',
    '.elan-pager-dots[hidden]{display:none}',
    '.elan-pager-dot{width:8px;height:8px;min-width:0;min-height:0;padding:0;border:0;border-radius:50%;background:rgba(138,94,12,.28);cursor:pointer;transition:background-color .2s,width .2s,border-radius .2s}',
    '.elan-pager-dot[aria-current="true"]{width:22px;border-radius:4px;background:#c8962a}',
    /* The three carousels (owner, 2026-12-15, from the screenshots of a reference site: «كاروسيل التركيز بجوانب مضبّبة» = focus, «كاروسيل الكارت البطل» = hero, «صورة مركزية باسمها أسفلها» = center).
       Common to the three: one card is in the middle and is `.is-active` (wireCarousel); a swipe is one card (the track moves by a transform and never farther than the next card: wireDrag, 30 Dec), a tap on a side card brings it to the middle, a dot for each card (and NO arrows, owner 2026-12-23); the states are switched, not tweened with the scroll, so a swipe costs a class change and not a blur recomputed on every frame. The box runs edge to edge so the side cards come
       out of the screen's edge. The width is the card's (--fw) and the track's side padding is what leaves the first and the last card in the middle.
       **Measured on the owner's screenshots (2026-12-23, a phone 1189px wide; the owner asked «هل اللي انت نفذتهم همه دول»: the first build was from the names alone and the morning one moved away from them).**
       In those pictures the three DO share the idea (a big card in the middle, smaller ones at its sides): what tells them apart is HOW BIG the middle is, HOW SMALL the sides are, whether they are blurred and
       how far they go behind it. Each mode is four numbers, as a fraction of the middle card's width fw (the rest of the page does not know them):
         focus  — the sides .86, BLURRED (5px) and dimmed only a little (brightness .92: 30 Dec, «التعتيم شديد قوي وغامق جدًا» at .78 and at .5 before it), stacked BEHIND the middle one (box step -.61 fw: only a sliver of each shows, as in the picture);
         hero   — the sides .78, SHARP, a short step apart (-.06 fw leaves 44px between the pictures, 110px of each side card shows at the screen's edge);
         center — the sides the SAME size as the middle one, sharp, a small gap apart (+.04 fw).
       **28 Dec 2026 (owner, after trying the three on his phone): the middle card is 74% of the screen (min 480px) in ALL THREE** («كبّر الكارت… نفس مقاس التصميم الثاني»; focus was 58% and center 53%), **the dimming of focus is
       .78 not .5** («التعتيم غامق قوي قوي»), **center's sides are neither blurred nor faded** («ألغى التعتيم»: the 9px blur over a dark poster was what read as a dark smudge), and **in all three the name of the card in front is
       UNDER its picture** (see the rule below). The shape of each card is its own saved size, else the group's ratio, else CAROUSEL_SHAPE.
       The variables: --fw the card's width, --car-small the sides' scale, --car-filter their filter (blur and dimming; none when sharp), --car-fade their opacity, --car-gap the step between two boxes as a fraction of fw (negative = tucked behind:
       `gap` cannot be negative, so it is the margin of every card but the first, and the first and last card still reach the middle of the track). wireCarousel sets the z-index by the distance from the middle one. */
    '.elan-car{position:relative;max-width:none;padding-inline:0}',
    '.elan-group-focus{--fw:min(480px,74vw);--car-small:.86 .86;--car-filter:blur(5px) brightness(.92);--car-fade:1;--car-gap:-.61}',
    '.elan-group-hero{--fw:min(480px,74vw);--car-small:.78 .78;--car-filter:none;--car-fade:1;--car-gap:-.06}',
    '.elan-group-center{--fw:min(480px,74vw);--car-small:1 1;--car-filter:none;--car-fade:1;--car-gap:.04}',
    '.elan-car-track{display:flex;flex-wrap:nowrap;align-items:center;gap:0;overflow-x:auto;scroll-snap-type:x mandatory;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding-block:14px 62px;padding-inline:calc((100% - var(--fw)) / 2)}',
    '.elan-car-track::-webkit-scrollbar{display:none}',
    '.elan-car-track>*{flex:0 0 var(--fw)!important;max-width:none!important;margin:0!important;scroll-snap-align:center;scroll-snap-stop:always;scale:var(--car-small);opacity:var(--car-fade,1);filter:var(--car-filter,none);transition:scale .28s ease,opacity .28s ease}',
    '.elan-group-focus .elan-car-track>*{transition:scale .28s ease,opacity .28s ease,filter .28s ease}',
    '.elan-car-track>*+*{margin-inline-start:calc(var(--fw) * var(--car-gap,.05))!important}',
    '.elan-car-track>.is-active{scale:1;opacity:1;filter:none}',
    '.elan-car-track.elan-car-jump>*{transition:none!important}',
    /* the visitor's carousel is moved by a transform (wireDrag): the box clips, the track is not a scroller. `pan-y` leaves the page's own scrolling up and down to the browser and gives the sideways drag to the page */
    '.elan-car.elan-car-drag{overflow:hidden}',
    '.elan-car-drag>.elan-car-track{position:relative;overflow:visible;scroll-snap-type:none;touch-action:pan-y pinch-zoom;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;will-change:transform;transition:transform .34s cubic-bezier(.22,.8,.3,1)}',
    '.elan-car-drag>.elan-car-track>*{scroll-snap-align:none;scroll-snap-stop:normal}',
    '.elan-car-drag>.elan-car-track.is-dragging,.elan-car-drag>.elan-car-track.elan-car-jump{transition:none!important}',
    'html.elan-editing .elan-car-track>*{filter:none}',
    '.elan-car .elan-pager-dots{padding-top:2px}',
    /* the name of the card in front is written UNDER its picture, in the page's brown, in the three carousels (owner, 28 Dec 2026: «اسم الكارت مش مكتوب أسفل الكارت»; in focus and hero it was on the
       picture and covered the poster's own printed words, 23 Dec had put it «at the bottom of the card» and he meant under it, as center always had). One line (a name that does not fit is cut with …: a second line
       would run past the room the track leaves below the cards and the track would scroll up and down); the cards at the sides carry no name: they are mostly behind the one in front or at the screen's edge.
       The card lets its name out of its frame (the picture still has its rounded corners), and the track has 62px below the cards for it */
    '.elan-car-track>.elan-block.elan-smartcard{overflow:visible;border-radius:18px}',
    '.elan-car-track>.elan-smartcard.is-active:not(.elan-plain)>h4{position:absolute;top:calc(100% + 16px);inset-inline:0;width:auto;height:auto;max-width:90%;margin:0 auto;padding:0;overflow:hidden;clip:auto;clip-path:none;text-overflow:ellipsis;white-space:nowrap;background:none;color:#3a2a10;text-shadow:none;font:700 22px/1.4 "IBM Plex Sans Arabic",sans-serif;text-align:center}',
    /* «الزجاجة خارجة من الإطار» (owner, 2026-12-27, from his screenshot of a reference site): a PNG with a transparent margin, the bottle drawn rising above the rounded frame of the photo, shows as it was drawn: the card
       with a picture is only that picture (no white behind it, no ring or shadow round the box, no clipping), so what is transparent in the PNG is the page. The card takes the PNG's own shape («نفس شكل الصورة»
       in the dimensions window); the card without a picture keeps its white panel */
    '.elan-group-center .elan-car-track>.elan-block.elan-smartcard:not(.elan-plain):not(.elan-empty-edit){background-color:transparent;box-shadow:none}',
    '.elan-car-track>.elan-smartcard>.elan-bgvideo{border-radius:inherit}',
    '@media (prefers-reduced-motion:reduce){.elan-car-track>*{transition:none}.elan-car-drag>.elan-car-track{transition:none!important}}',
    '.elan-float{position:relative;height:0;max-width:none;margin:0;padding:0;overflow:visible;z-index:100}',
    '.elan-float p{position:absolute;top:0;inset-inline-start:16px;width:320px;min-height:90px;max-width:calc(100% - 32px);margin:0;padding:8px;box-sizing:border-box}'
  ].join('\n');

  function lang() { return document.documentElement.lang === 'en' ? 'en' : 'ar'; }
  function pick(o) { return o ? (o[lang()] || o.ar || o.en || '') : ''; }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function el(tag, cls) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    return e;
  }
  /* A video the owner put on the page: it plays by itself, muted and looping, like a moving picture (browsers refuse sound without a tap). */
  function videoNode(src) {
    var v = document.createElement('video');
    v.setAttribute('src', src); v.muted = true; v.loop = true; v.autoplay = true;
    v.setAttribute('muted', ''); v.setAttribute('loop', ''); v.setAttribute('autoplay', ''); v.setAttribute('playsinline', ''); v.setAttribute('preload', 'metadata');
    return v;
  }
  function playQuietly(v) { try { var pl = v.play && v.play(); if (pl && pl.catch) pl.catch(function () {}); } catch (_) { /* optional */ } }


  // ----- smart sections: definition + items live in Supabase (public read; RLS hides archived/expired ones) -----
  var smartCache = {};
  window.ElanPendingSections = window.ElanPendingSections || {};   // edit mode only: drafts not saved yet
  function perfumeBy(id) { try { return PERFUMES.filter(function (x) { return String(x.id) === String(id); })[0] || null; } catch (e) { return null; } }
  function sameCatalogName(value, filter) {
    var actual = String(value == null ? '' : value), wanted = String(filter == null ? '' : filter);
    if (actual === wanted) return true;
    try { return typeof esc === 'function' && actual === esc(wanted); } catch (e) { return false; }
  }
  function genderKey(value) {
    var s = String(value == null ? '' : value).toLowerCase();
    var aliases = { men: 'men', women: 'women', unisex: 'unisex' };
    return aliases[s] || s;
  }
  function taxonomyMatches(p, group, value) {
    if (!value) return true;
    if (group === 'cats' && ['men', 'women', 'unisex'].indexOf(String(value)) > -1) return String(p.gender || '') === String(value);
    var keysField = { cats: 'categoryKeys', occ: 'occasionKeys', notes: 'noteKeys' }[group];
    var idsField = { cats: 'categoryIds', occ: 'occasionIds', notes: 'noteIds' }[group];
    var keys = (p[keysField] || p[group === 'occ' ? 'occs' : group] || []).map(String);
    var ids = (p[idsField] || []).map(String), wanted = String(value);
    return keys.indexOf(wanted) > -1 || ids.indexOf(wanted) > -1;
  }
  /* «قريبًا» is an ANNOUNCEMENT (catalog_coming_soon_announcements): a size a store says it will offer, with no price, no stock and no cart.
     It is not a sale offer, so it never needs platformEligibleOffer; it has no price, so a price bound is ignored (it never removes an announcement). */
  function soonList(f) {
    var src = typeof ANNOUNCEMENTS !== 'undefined' && Array.isArray(ANNOUNCEMENTS) ? ANNOUNCEMENTS : [];
    return src.filter(function (p) {
      if (f.store && String(p.announcedById) !== String(f.store)) return false;
      if (f.brand && !sameCatalogName(p.brand, f.brand)) return false;
      if (f.size_ml != null && f.size_ml !== '' && Number(p.sizeMl) !== Number(f.size_ml)) return false;
      if (f.cat && !taxonomyMatches(p, 'cats', f.cat)) return false;
      if (f.occ && !taxonomyMatches(p, 'occ', f.occ)) return false;
      if (f.note && !taxonomyMatches(p, 'notes', f.note)) return false;
      return true;
    }).sort(function (a, b) { return (b.ts || 0) - (a.ts || 0) || (b.rel || 0) - (a.rel || 0); }).map(function (p) { return { p: p, b: null }; });
  }
  function autoList(f) {
    f = f || {};
    if (f.flag === 'soon') return soonList(f);
    var l = [];
    try {
      l = PERFUMES.map(function (p) {
        var offer = Object.prototype.hasOwnProperty.call(p, 'platformEligibleOffer') ? p.platformEligibleOffer : null;
        var matches = offer && offer.avail && (!f.store || String(offer.storeId) === String(f.store)) && (!f.flag || (offer.flags || []).indexOf(f.flag) > -1);
        return { p: p, b: matches ? offer : null };
      }).filter(function (x) { return x.b; });
    } catch (e) { return []; }
    l = l.filter(function (x) {
      var p = x.p;
      if (f.brand && !sameCatalogName(p.brand, f.brand)) return false;
      if (f.size_ml != null && f.size_ml !== '' && Number(p.sizeMl) !== Number(f.size_ml)) return false;
      if (f.cat && !taxonomyMatches(p, 'cats', f.cat)) return false;
      if (f.occ && !taxonomyMatches(p, 'occ', f.occ)) return false;
      if (f.note && !taxonomyMatches(p, 'notes', f.note)) return false;
      if (f.min !== undefined && f.min !== '' && x.b.price < +f.min) return false;
      if (f.max !== undefined && f.max !== '' && x.b.price > +f.max) return false;
      return true;
    });
    /* the dearest first unless the section asks for the cheapest first (owner, 2026-12-17) */
    if (f.sort === 'price_asc') l.sort(function (a, b) { return a.b.price - b.b.price; });
    /* «وصل حديثًا» is the newest arrival first (owner, 2026-12-19) */
    else if (f.flag === 'new') l.sort(function (a, b) { return (b.p.ts || 0) - (a.p.ts || 0) || b.b.price - a.b.price; });
    else l.sort(function (a, b) { return b.b.price - a.b.price; });
    return l;
  }
  function manualList(ids, f) {
    f = f || {};
    return ids.map(perfumeBy).filter(Boolean).map(function (p) {
      var offer = platformEligibleOffer(p);
      return { p: p, b: offer && (!f.store || String(offer.storeId) === String(f.store)) ? offer : null };
    }).filter(function (x) { return x.b; })
      /* a section the owner picked by hand is the dearest first too, not in the order he added them (owner, 2026-12-18, asked «أسيب ترتيبك ولا بالسعر؟»: «كلها بالسعر») */
      .sort(function (a, b) { return b.b.price - a.b.price; });
  }
  function paintSmart(root, name, list) {
    root.textContent = '';
    if (name) { var h = el('h3'); h.textContent = name; root.appendChild(h); }
    var g = el('div', 'grid section-perfume-grid');
    g.innerHTML = list.map(function (x) { return pc(x); }).join('');   // pc() output is built from the storefront's own escaped data
    root.appendChild(g);
  }
  /* The section a smart block points to, whichever way it picks its perfumes: done({ def, ids, list() }) or done(null) when the section is not there (or cannot be read).
     `def` is the row of editor_sections, `ids` the product-size ids of a manual one, and list() the perfume cards the section holds right now (read once a minute). */
  function loadSection(ref, done) {
    var fin = false, finish = function (hit) { if (fin) return; fin = true; done(hit); };
    var pend = window.ElanPendingSections[ref];
    if (pend) { var pd = { name: pend.name, selection_mode: pend.mode, filters: pend.filters }; finish({ def: pd, ids: pend.items || [], list: function () { return pend.mode === 'auto' ? autoList(pend.filters) : manualList(pend.items || [], pend.filters); } }); return; }
    if (typeof SB === 'undefined' || !SB || !SB.url) { finish(null); return; }
    var hit = smartCache[ref];
    if (hit && Date.now() - hit.t < 60000) { finish(hit.def ? hit : null); return; }
    var H = { apikey: SB.key, Authorization: 'Bearer ' + SB.key };
    fetch(SB.url + '/rest/v1/editor_sections?element_id=eq.' + encodeURIComponent(ref) + '&select=id,name,selection_mode,filters&limit=1', { headers: H })
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        if (!rows.length) { smartCache[ref] = { t: Date.now(), def: null }; finish(null); return null; }
        var def = rows[0];
        if (def.selection_mode === 'auto') { smartCache[ref] = { t: Date.now(), def: def, ids: [], list: function () { return autoList(def.filters); } }; finish(smartCache[ref]); return null; }
        return fetch(SB.url + '/rest/v1/editor_section_items?section_id=eq.' + def.id + '&select=product_size_id&order=sort_order', { headers: H })
          .then(function (r) { return r.ok ? r.json() : []; })
          .then(function (items) { var ids = items.map(function (i) { return i.product_size_id; }); smartCache[ref] = { t: Date.now(), def: def, ids: ids, list: function () { return manualList(ids, def.filters); } }; finish(smartCache[ref]); });
      })
      .catch(function () { finish(null); });
  }
  /* A card whose section is gone leaves the page. If it stood in a row, the row it leaves empty goes with it (an empty row kept its fixed gap above it: a hole of 28–54px on the page, and the
     editor's row tools found a «row» with nobody in it), and what is left is spaced again. */
  /* A card with no picture is hidden until the page knows what it holds (fillSmartCard), and buildGroups gathers only the cards that can be seen. So the cards of a group that were all blank when the
     page was painted were never gathered, and once each was shown (plain) they stood one under the other, full width (owner, 2026-12-06: «الأربع كروت أحيانًا بتنزل فوق بعض»). A card that comes
     into view while it is still a loose child of the page repaints the layout once, so it joins its group; a card already in its box, or one whose group is gone from the design, repaints nothing. */
  var regroupTimer = 0;
  function regroupSoon() {
    if (regroupTimer) return;
    regroupTimer = setTimeout(function () {
      regroupTimer = 0;
      var main = document.getElementById('main'), defs = design && design.groups;
      if (!main || !defs || document.body.classList.contains('inner')) return;
      var loose = Array.prototype.some.call(main.children, function (c) { return c.getAttribute && defs[c.getAttribute('data-elan-group')] && c.hasAttribute('data-elan-id') && (shown(c) || c.classList.contains('elan-plain')); });
      if (loose) { try { applyEdits(); } catch (e) { /* the cards stay where they are */ } }
    }, 0);
  }
  /* the track a pager or a carousel keeps its cards in (the group's box holds the track and the dots) */
  function isTrack(n) { return !!(n && n.classList && (n.classList.contains('elan-pager-track') || n.classList.contains('elan-car-track'))); }
  function dropCard(root) {
    /* The answer "no such section" can come from the cache at once, while the card is still being built and is not on the page yet: taking it off then does nothing, and the empty card (a dead
       340px square) would land on the page right after. It goes the moment it is on the page. */
    if (!root.parentNode) { Promise.resolve().then(function () { if (root.parentNode) dropCard(root); }); return; }
    var row = root.parentNode;
    if (row && isTrack(row)) row = row.parentNode;   // a pager's (or a carousel's) cards are in its track, inside the group's box
    root.remove();
    if (row && row.hasAttribute && (row.hasAttribute('data-elan-row') || row.hasAttribute('data-elan-group-box'))) {
      if (!membersOf(row).length && row.parentNode) row.parentNode.removeChild(row);
      else { var dots = row.querySelector && row.querySelector('.elan-pager-dots'); if (dots && dots.__elanPaint) dots.__elanPaint(); }   // one page fewer: one dot fewer
      respace();
    }
  }
  function fillSmart(root, ref) {
    loadSection(ref, function (hit) { if (hit) paintSmart(root, hit.def.name, hit.list()); else dropCard(root); });
  }

  /* «إنشاء سيكشن» and «إنشاء كارت عطر» (owner, 2026-11-28): the block is a CARD, not the perfumes themselves dropped on the page. The card of a section opens the page of its perfumes (sx|<ref>),
     the card of a perfume opens that perfume's own page (prod|<its size>), exactly as the card of a perfume does. Its size and its picture or video are the owner's (the editor's size window and
     «رفع صورة أو فيديو»); with a picture or video on it the card is only that picture (the words stay in the page for a screen reader and show in the editor). */
  function isCardKind(k) { return k === 'section' || k === 'perfume'; }
  function fillSmartCard(root, b) {
    var perfume = b.kind === 'perfume';
    function ready() { try { return typeof DATA_READY !== 'undefined' && !!DATA_READY; } catch (e) { return false; } }
    /* the words, the target and whether there is anything to open (the picture or the video of the card are not touched) */
    function say(name, sub, target, count) {
      Array.prototype.slice.call(root.children).forEach(function (n) { if (n.tagName !== 'VIDEO') root.removeChild(n); });
      var h4 = el('h4'); h4.textContent = name || ''; root.appendChild(h4);
      if (sub) { var sm = el('small'); sm.textContent = sub; root.appendChild(sm); }
      var st = el('span', 'st'); try { st.textContent = T().view; } catch (e) { st.textContent = 'عرض'; } root.appendChild(st);
      if (target) root.setAttribute('data-go', target); else root.removeAttribute('data-go');
      if (count !== undefined) root.setAttribute('data-elan-count', String(count)); else root.removeAttribute('data-elan-count');
      var gone = count === 0;   // nothing to open: a visitor does not see a dead end, the editor shows the card faded so the owner can fix it
      root.classList.toggle('elan-unavail', gone && !window.ELAN_EDITOR_PREVIEW);
      root.classList.toggle('elan-unavail-edit', gone && !!window.ELAN_EDITOR_PREVIEW);
    }
    if (b.image) { blockPicture(root, b.image); root.setAttribute('data-elan-media', 'image'); }
    if (b.video) { var bv = videoNode(b.video); bv.className = 'elan-bgvideo'; root.appendChild(bv); root.setAttribute('data-elan-media', 'video'); }
    /* a card is its picture or video and nothing is written on its face (owner, 2026-12-02: «من غير كتابة على وجهه مثل البانر»). A card with neither a picture nor a video is blank until it is known
       what it holds (a blank box is never drawn for a visitor while that is being read); once it holds something it is shown plain, with its name (owner, 2026-12-04: «ليه السيكشن بدون كارت
       لا يظهر بالمنصة على الرغم أن فيه محتوى»: the four section cards without a picture were hidden from visitors although each had perfumes), and a picture or video ends the plainness. */
    var bare = !b.image && !b.video;
    if (bare) root.classList.add(window.ELAN_EDITOR_PREVIEW ? 'elan-empty-edit' : 'elan-empty');
    say('', '', '', undefined);
    loadSection(b.ref, function (hit) {
      if (!hit) { dropCard(root); return; }
      var token = root.__elanFill = {};
      /* the catalogue may still be loading: ask again until it is there, so a plain card appears (and one with nothing to open goes) as soon as it is known */
      (function show(tries) {
        if (root.__elanFill !== token || (tries > 0 && !document.contains(root))) return;   // a newer filling of this card, or the card left the page
        var list = hit.list(), first = perfume ? (list[0] ? list[0].p : perfumeBy(hit.ids[0])) : null, count = ready() ? list.length : undefined;
        say(hit.def.name, perfume ? (first && first.brand ? String(first.brand) : '') : (count ? String(count) : ''), perfume ? (first && list.length ? 'prod|' + first.id : '') : 'sx|' + b.ref, count);
        if (bare && count > 0) { var was = root.classList.contains('elan-plain'); root.classList.remove('elan-empty', 'elan-empty-edit'); root.classList.add('elan-plain'); if (!was) regroupSoon(); }   // it was hidden when the groups were built, so it is not in its box yet
        if (count === undefined && tries < 120) setTimeout(function () { show(tries + 1); }, 250);
      })(0);
    });
  }
  /* «بطاقات زجاجية على خلفية صورة» (owner, 2026-12-15; made over on 2026-12-27 from his six screenshots): the picked perfumes' cards in a strip over a picture or a video the owner puts behind them, **each card
     a pane of frosted glass** (style.css, the block of `.elan-glass`: the blur, the tint and the white words belong to the CSS, never to this file) with `per` whole cards and a sliver of the next at the edge, and a
     title of the owner's (`b.title`, `{ ar, en }` like a banner's) big and white over the photo. **No arrows at the sides, here or in the carousels (owner 2026-12-23 21:29: «مفيش أسهم نهائي»)**: the finger is the way.
     A blurred card is heavier than a flat one, so the blur is on only while the block is near the screen (`watchGlass`: `.elan-glass-live`). */
  function watchGlass(root, on) {
    if (!on) { if (root.__elanGlassWatch && root.__elanGlassWatch.disconnect) root.__elanGlassWatch.disconnect(); delete root.__elanGlassWatch; root.classList.remove('elan-glass-live'); return; }
    if (root.__elanGlassWatch) return;
    if (typeof IntersectionObserver !== 'function') { root.__elanGlassWatch = true; root.classList.add('elan-glass-live'); return; }   // no way to tell: the glass is always on
    var io = new IntersectionObserver(function (entries) { entries.forEach(function (e) { root.classList.toggle('elan-glass-live', e.isIntersecting); }); }, { rootMargin: '240px 0px' });
    io.observe(root); root.__elanGlassWatch = io;
  }
  /* «إنشاء كارت عطر» (owner, 2026-12-05): the perfumes the owner picked, as the platform's own perfume cards (picture, price, favourites, cart; a click opens the perfume's page), laid out the way the owner chose:
     one row (every card in it), rows with `per` cards in each, or a horizontal strip with `per` cards showing and the rest a swipe away. The words and the data are the card's own (pc()), nothing is written on
     them by the editor. `--cols` is how many cards one line holds (the single row: all of them), and what it holds decides the widest the block gets: that many cards at the platform's card width, so on a wide
     screen the cards keep their size and the block is centred, and on a phone they share the width. A block with nothing to show leaves a visitor's page (the editor shows it faded). */
  function fillSmartPerfumes(root, b) {
    var glass = b.layout === 'glass', layout = glass || b.layout === 'strip' ? 'strip' : b.layout === 'row' ? 'row' : 'rows', per = Math.max(1, Math.min(20, Math.round(+b.per) || 2)), shown = -1;
    root.classList.add('elan-pcards'); root.setAttribute('data-elan-kind', 'perfumes'); root.setAttribute('data-elan-layout', layout);   // the glass cards ARE a strip (same scrolling, same card width); the glass is the look on top
    root.classList.toggle('elan-glass', glass);
    if (glass) { root.setAttribute('data-elan-glass', '1'); if (b.image) warm(b.image); if (b.image || b.video) root.setAttribute('data-elan-media', b.video ? 'video' : 'image'); } else { root.removeAttribute('data-elan-glass'); root.removeAttribute('data-elan-media'); }
    watchGlass(root, glass);
    function ready() { try { return typeof DATA_READY !== 'undefined' && !!DATA_READY; } catch (e) { return false; } }
    loadSection(b.ref, function (hit) {
      if (!hit) { dropCard(root); return; }
      var token = root.__elanFill = {};
      (function show(tries) {
        if (root.__elanFill !== token || (tries > 0 && !document.contains(root))) return;   // a newer filling of this block, or the block left the page
        var list = hit.list(), known = ready(), n = list.length;
        if (n !== shown) {   // painted again only when what it holds changed: a swipe in the strip is not undone every quarter of a second
          shown = n;
          var g = el('div', 'grid section-perfume-grid');
          g.innerHTML = list.map(function (x) { return pc(x); }).join('');   // pc() output is built from the storefront's own escaped data
          root.textContent = '';
          if (glass) {
            if (b.video) { var gv = videoNode(b.video); gv.className = 'elan-glass-bg'; root.appendChild(gv); playQuietly(gv); }
            else if (b.image) { var gi = el('div', 'elan-glass-bg'); setBackground(gi, b.image, false); root.appendChild(gi); }
            var gtext = pick(b.title); if (gtext) { var gt = el('div', 'elan-glass-title'); gt.setAttribute('role', 'heading'); gt.setAttribute('aria-level', '2'); gt.textContent = String(gtext); root.appendChild(gt); }   // the owner's own words, set as text
            var tray = el('div', 'elan-glass-tray'); tray.appendChild(g); root.appendChild(tray);
          } else root.appendChild(g);
        }
        root.style.setProperty('--cols', String(layout === 'row' ? Math.max(1, n) : per));
        if (known) root.setAttribute('data-elan-count', String(n)); else root.removeAttribute('data-elan-count');
        var gone = known && n === 0;
        root.classList.toggle('elan-unavail', gone && !window.ELAN_EDITOR_PREVIEW);
        root.classList.toggle('elan-unavail-edit', gone && !!window.ELAN_EDITOR_PREVIEW);
        if (!known && tries < 120) setTimeout(function () { show(tries + 1); }, 250);
      })(0);
    });
  }
  /* The editor changed what a section holds (its name, its perfumes): the answer kept for it (a minute) is dropped, so the next painting asks again. */
  function forgetSection(ref) { delete smartCache[ref]; }
  /* What the page of a section card lists: { name, list } read from the same place as the card, or null when the section is gone. */
  function sectionPage(ref, done) {
    loadSection(ref, function (hit) { done(hit ? { name: hit.def.name, list: hit.list() } : null); });
  }

  /* What the page shows for every smart section right now (the name, how many perfume cards it holds, and the filters that picked them).
     The editor asks this before publishing, so an empty brand card or an inactive store is caught while the owner can still fix it.
     count -1 means the cards are not painted yet (still loading): that is never reported as empty. Sections the owner hid are skipped. */
  function smartReport() {
    return Array.prototype.slice.call(document.querySelectorAll('.elan-smart[data-elan-id]')).filter(function (root) {
      try { return getComputedStyle(root).display !== 'none'; } catch (e) { return true; }
    }).map(function (root) {
      var ref = root.getAttribute('data-elan-ref') || '', hit = smartCache[ref], def = hit && hit.def;
      var grid = root.querySelector('.section-perfume-grid'), h = root.querySelector('h3') || root.querySelector('h4'), counted = root.getAttribute('data-elan-count');   // a card of a section or of a perfume says its count itself
      return { id: root.getAttribute('data-elan-id'), ref: ref, name: h && h.textContent ? h.textContent : (def && def.name) || '', count: grid ? grid.children.length : (counted !== null && counted !== '' ? Number(counted) : -1), mode: def ? def.selection_mode : '', filters: (def && def.filters) || {} };
    });
  }

  function buildBlock(b) {
    var st = b.style || {};
    var root = el('div', 'elan-block elan-' + b.type + ' elan-size-' + (st.size || 'md') + ' elan-align-' + (st.align || 'center'));
    root.setAttribute('data-elan-id', b.id);
    root.setAttribute('data-elan-custom', '1');
    if (st.color) root.style.color = st.color;
    if (st.background) root.style.backgroundColor = st.background;
    var inner = root;
    if (b.href && b.type !== 'smart') {
      var a = el('a');
      a.setAttribute('href', b.href);
      root.appendChild(a);
      inner = a;
    }
    if (b.type === 'smart') {
      root.classList.add('elan-smart');
      root.setAttribute('data-elan-ref', b.ref || '');
      if (b.group && isCardKind(b.kind)) root.setAttribute('data-elan-group', b.group);
      if (isCardKind(b.kind)) { root.classList.add('elan-smartcard'); root.setAttribute('data-elan-kind', b.kind); fillSmartCard(root, b); }
      else if (b.kind === 'perfumes') fillSmartPerfumes(root, b);
      else fillSmart(root, b.ref);
    } else if (b.type === 'text') {
      var p = el('p');
      p.textContent = pick(b.text);
      inner.appendChild(p);
      if (b.float) root.classList.add('elan-float');
    } else if (b.type === 'banner') {
      if (b.image) blockPicture(root, b.image);
      if (b.video) { var bv = videoNode(b.video); bv.className = 'elan-bgvideo'; root.appendChild(bv); }
      var t = pick(b.title);
      var s = pick(b.subtitle);
      if (t) { var h = el('h3'); h.textContent = t; inner.appendChild(h); }
      if (s) { var sp = el('p'); sp.textContent = s; inner.appendChild(sp); }
      /* nothing in it yet (no words, no picture, no video): visitors do not see an empty strip; the editor shows a plain frame to put the picture into */
      if (!t && !s && !b.image && !b.video) root.classList.add(window.ELAN_EDITOR_PREVIEW ? 'elan-empty-edit' : 'elan-empty');
    } else if (b.type === 'image') {
      if (ED.isVideoUrl && ED.isVideoUrl(b.src)) {
        var vv = videoNode(b.src);
        vv.setAttribute('aria-label', pick(b.alt));
        inner.appendChild(vv);
      } else {
        var img = el('img');
        img.setAttribute('src', b.src);
        img.setAttribute('alt', pick(b.alt));
        img.setAttribute('loading', 'lazy');
        inner.appendChild(img);
      }
    }
    return root;
  }

  function hash(str) { var h = 5381, i; for (i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0; return h.toString(36); }

  /* A free text has no box of its own (its slot is zero high), so the text inside is the element the editor selects and moves. */
  function blockNode(b) { return b.classList && b.classList.contains('elan-float') && b.firstElementChild ? b.firstElementChild : b; }

  /* The name the editor's frame wears (owner, 2026-12-02: a section card said «بلوك إضافي» and the Masterpieces card «كارت ١», so he had to open «تعديل المحتوى» just to learn which section it was):
     a card of a section or of a perfume carries the name of that section or perfume, the strip of a section its title, a card the words under its picture, and only a block with nothing
     to call it by stays «بلوك إضافي». The words are the page's own (hidden from sight, still there), so this reads them rather than keeping a second name. */
  function blockName(b) {
    var kind = b.getAttribute && b.getAttribute('data-elan-kind'), isSmart = b.classList && b.classList.contains('elan-smart');
    if (isSmart) {
      if (kind === 'perfumes') { var pn = b.querySelector('.card.pf h4'), cnt = b.querySelectorAll('.card.pf').length; return 'كارت عطر' + (pn ? ' ' + pn.textContent.trim().slice(0, 24) : '') + (cnt > 1 ? ' و' + (cnt - 1) + ' كمان' : ''); }
      var node = b.querySelector(kind ? 'h4' : 'h3'), t = node ? node.textContent.trim().slice(0, 24) : '';
      return (kind === 'perfume' ? 'إعلان عطر' : kind === 'section' ? 'كارت سيكشن' : 'سيكشن') + (t ? ' ' + t : '');
    }
    return 'بلوك إضافي';
  }
  function cardName(card, i) {
    var h4 = card.querySelector('h4'), t = h4 ? h4.textContent.trim() : '';
    if (!t && card.classList.contains('msel')) t = 'Masterpieces';   // the Masterpieces card is only its picture, with no words in it
    if (!t) t = (card.getAttribute('aria-label') || '').trim();
    return 'كارت ' + (t ? t.slice(0, 24) : (i + 1));
  }

  /* Every element the editor can touch, with a stable id that does not change between renders. */
  function elements() {
    var out = [], seen = {}, seenDefault = {};
    function add(id, el, kind, name, did) { if (!el || seen[id]) return; seen[id] = 1; out.push({ id: id, el: el, kind: kind, name: name, did: did }); }
    /* The scrolling bar at the very top of every page (its text is the site's own «bar» text). The header under it is not an editable element. */
    add('top:bar', document.getElementById('bar'), 'top-bar', 'الشريط العلوي');
    var hero = document.getElementById('hero');
    if (hero) {
      add('hero', hero, 'hero', 'الواجهة الرئيسية');
    }
    /* The counters sit just under the hero (#stats) and the title with its arrow (#intro) after the brands, but both keep the ids they had when they were one block under the hero so saved edits still match. */
    add('hero:magic', document.querySelector('#intro .magic'), 'hero-text', 'نص الواجهة');
    add('hero:counters', document.querySelector('#stats .counters'), 'hero-counters', 'العدّادات');
    var V = document.getElementById('view');
    if (V && document.body.classList.contains('inner')) {
      /* `did` is the same element's id on a default page (all products, all brands, all stores): it does not depend on which page it is,
         so a design saved once for the default finds its title, its cards and its blocks on every page of the kind. */
      var pk = hash(pageKey() || 'page'), vn = 0, dn = 0;
      var vt = V.querySelector('h3'); if (vt) add('pg:' + pk + ':title', vt, 'title', 'عنوان الصفحة', 'pg:_:title');
      Array.prototype.slice.call(V.querySelectorAll('[data-elan-custom]')).forEach(function (b) { var bid = b.getAttribute('data-elan-id'); add(bid, blockNode(b), 'block', blockName(b), bid); });
      Array.prototype.slice.call(V.querySelectorAll('.card')).forEach(function (card, i) {
        var tag = hash(card.getAttribute('data-go') || 'i' + i), base = 'pcard:' + pk + tag, id = base, dbase = 'pcard:_:' + tag, did = dbase;
        while (seen[id]) id = base + '-' + (++vn);
        while (seenDefault[did]) did = dbase + '-' + (++dn);
        seenDefault[did] = 1;
        add(id, card, 'card', cardName(card, i), did);
      });
    }
    /* The parts of the page below the sections: about, contact and every part of the footer. */
    if (!document.body.classList.contains('inner')) {
      add('about', document.getElementById('about'), 'section', 'قسم عن إيلان سينتس');
      Array.prototype.slice.call(document.querySelectorAll('#abIn p')).forEach(function (p, i) {
        add('about:p' + (i || ''), p, 'text-area', 'فقرة عن إيلان سينتس ' + (i + 1));
      });
      add('about:logo', document.querySelector('#about .alogo'), 'section', 'شعار عن إيلان سينتس');
      var ct = document.getElementById('contact');
      add('contact', ct, 'section', 'قسم تواصل معنا');
      add('contact:title', ct && ct.querySelector('h3'), 'title', 'عنوان تواصل معنا');
    }
    var ft = document.querySelector('footer');
    if (ft) {
      add('footer', ft, 'section', 'الفوتر');
      add('footer:logo', ft.querySelector('.footer-logo'), 'image-el', 'شعار الفوتر');
      add('footer:cols', document.getElementById('fcols'), 'group', 'روابط الفوتر');
      add('footer:channels', document.getElementById('fch'), 'group', 'قنوات التواصل');
      add('footer:phones', document.getElementById('fph'), 'group', 'أرقام الفوتر');
      add('footer:bar', document.getElementById('fbar'), 'group', 'شريط الفوتر');
      add('footer:credit', document.getElementById('fcr'), 'text-area', 'حقوق الفوتر');
      Array.prototype.slice.call(ft.querySelectorAll('#fcols h5')).forEach(function (h, i) { add('footer:h' + (i || ''), h, 'text-area', 'عنوان في الفوتر ' + (i + 1)); });
      Array.prototype.slice.call(ft.querySelectorAll('#fcols a')).forEach(function (l, i) { add('footer:l' + (i || ''), l, 'text-area', 'رابط في الفوتر: ' + l.textContent.trim().slice(0, 20)); });
      Array.prototype.slice.call(ft.querySelectorAll('#fbar span')).forEach(function (sp, i) { add('footer:b' + (i || ''), sp, 'text-area', 'نص شريط الفوتر ' + (i + 1)); });
    }
    var main = document.getElementById('main');
    if (!main) return out;
    topNodes(main).forEach(function (c) {
      if (c.hasAttribute('data-elan-custom')) { add(c.getAttribute('data-elan-id'), blockNode(c), 'block', blockName(c)); return; }
      if (c.tagName !== 'SECTION' || !c.id || ED.BUILTIN.indexOf(c.id) === -1) return;
      add('sec:' + c.id, c, 'section', 'سيكشن ' + (SEC_NAMES[c.id] || c.id));
      add('sec:' + c.id + ':title', c.querySelector('h3'), 'title', 'عنوان ' + (SEC_NAMES[c.id] || c.id));
      var n = 0;
      Array.prototype.slice.call(c.querySelectorAll('.card:not([data-elan-clone])')).forEach(function (card, i) {
        var base = 'card:' + hash(c.id + '|' + (card.getAttribute('data-go') || 'i' + i)), id = base;
        while (seen[id]) id = base + '-' + (++n);
        add(id, card, 'card', cardName(card, i));
      });
      /* the name that shows under the title of Notes and of Occasions (app-core.js nameStrips writes it as the strip moves): its look is the owner's to change (owner, 23 Dec 2026), its words are the card's */
      var nm = c.querySelector('.strip-name');
      if (nm) add('sec:' + c.id + ':name', nm, 'strip-name', 'اسم الكارت في ' + (SEC_NAMES[c.id] || c.id));
    });
    return out;
  }

  function textTarget(e) {
    if (e.kind === 'title' || e.kind === 'text-area' || e.kind === 'strip-name') return e.el;
    if (e.kind === 'hero-text') return e.el.querySelector('h2');
    if (e.kind === 'top-bar') return e.el.querySelector('#barT');
    if (e.kind === 'card') return e.el.querySelector('h4');
    if (e.kind === 'block') return e.el.matches && e.el.matches('p, h3') ? e.el : e.el.querySelector('p, h3');
    return null;
  }

  function unpaint(el) {
    forgetPicture(el);
    if (el.__elanBase !== undefined) {
      if (el.__elanBase) el.setAttribute('style', el.__elanBase); else el.removeAttribute('style');
      delete el.__elanBase; el.removeAttribute('data-elan-edited');
    }
    if (el.__elanMedia) { el.__elanMedia.forEach(function (u) { try { u(); } catch (_) { /* keep going */ } }); delete el.__elanMedia; }
    endLive(el);
    if (el.__elanText) {
      var t = el.__elanText; t.node.textContent = t.children && t.children.length ? '' : t.value;
      (t.children || []).forEach(function (child) { t.node.appendChild(child); }); delete el.__elanText;
    }
    if (el.__elanInner) { var inn = el.__elanInner; if (inn.base === null) inn.node.removeAttribute('style'); else inn.node.setAttribute('style', inn.base); delete el.__elanInner; }
    if (el.__elanVis) { var vis = el.__elanVis; if (vis.base === null) vis.node.removeAttribute('style'); else vis.node.setAttribute('style', vis.base); delete el.__elanVis; }   // after __elanInner: the node's own first style is what comes back
    if (el.__elanBar) { document.body.classList.remove('elan-no-bar'); delete el.__elanBar; }
    delete el.__elanOff; delete el.__elanApplied;
    delete el.__elanMediaPic;
    restorePicture(el);   // the style it goes back to is a snapshot, and the card's own picture is not in it
  }

  /* The bar's text runs as a marquee: the site draws its text four times in a row so the line never has a gap. A text chosen in the editor is drawn the same way. */
  function barText(t) { return (String(t) + '  •  ').repeat(4); }
  /* The page's own sheet sets the bar's height and size with !important on phones, so a size chosen here is drawn with !important too; the bar's words are
     a gold-gradient text of their own, so a colour chosen here has to reach them. */
  function paintBar(el, ed, st) {
    if (st.fontSize) el.style.setProperty('font-size', st.fontSize + 'px', 'important');
    if (ed.h) el.style.setProperty('height', ed.h + 'px', 'important');
    var inner = el.querySelector('#barT'), c = st.color || (st.effect === 'gold' ? '#ae852e' : '');
    if (inner && (c || el.style.textShadow)) {
      el.__elanInner = { node: inner, base: inner.getAttribute('style') };
      if (c) { inner.style.background = 'none'; inner.style.color = c; inner.style.setProperty('-webkit-text-fill-color', c); }
      if (el.style.textShadow) inner.style.textShadow = el.style.textShadow;
    }
  }

  /* A card moved inside a card strip stays inside it. A strip scrolls sideways only while it clips, so it is never opened up (overflow:visible, which is what
     used to be done: the moved card then showed in full but every visitor lost the sideways scroll). The offset that is drawn is the saved one limited to the
     strip's own box: along the strip within its scrollable length, across it within its height. The saved numbers are not changed; the editor starts the next
     move from what is drawn (__elanApplied). */
  function fitStripCards(list) {
    var cards = list.filter(function (c) { return c.__elanOff && c.closest('.strip'); });
    if (!cards.length) return;
    cards.forEach(function (c) { c.style.transform = ''; });                  // measure where the card sits without any offset
    var boxes = cards.map(function (c) { var s = c.closest('.strip'); return { c: c, s: s, r: c.getBoundingClientRect(), sr: s.getBoundingClientRect(), rtl: getComputedStyle(s).direction === 'rtl' }; });
    function limit(v, lo, hi) { return lo > hi ? 0 : Math.round(Math.max(lo, Math.min(hi, v))); }
    boxes.forEach(function (x) {
      var s = x.s, along = s.scrollLeft + (x.rtl ? s.scrollWidth - s.clientWidth : 0);   // scrolled distance counted from the left edge, in either direction
      var left = x.sr.left + s.clientLeft - along, right = left + s.scrollWidth, top = x.sr.top + s.clientTop, bottom = top + s.clientHeight;
      var dx = limit(x.c.__elanOff.dx, left - x.r.left, right - x.r.right), dy = limit(x.c.__elanOff.dy, top - x.r.top, bottom - x.r.bottom);
      x.c.__elanApplied = { dx: dx, dy: dy };
      x.c.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    });
  }

  /* ---------- rows: things side by side, and one fixed gap from row to row ----------
     Owner, 2026-11-12: two new sections placed side by side from the standard sizes, then the gap above that row differed from the gap below it, and the gap between the two
     sections was whatever the drag left. Moving by an offset can never keep gaps (the slot an element left stays in the flow, and every width has its own heights), so a thing
     placed beside another is laid out by the page itself instead: an edit {beside: <id>} puts it in the same row as that element, right after it (a flex row that keeps
     --elan-gap-x between the two), and every row of the page is then spaced from the one before it by --elan-gap-y between what can be SEEN (a section's own padding is air, a
     banner's edge is not), so the gap above a row equals the gap below it whatever sits next to it. Rows are rebuilt from the saved edits on every paint; nothing is saved but the {beside}. */
  var rowUndo = [], rowManaged = [];
  /* homeWiped: apply() has undone the groups and rows and the next applyEdits() must build them again even if an inner page is open. needSpace: they were built while the home page was hidden, so the spacing
     between its rows (which is measured on screen) waits for the moment the visitor is back on it: watchInner sees `inner` leave the body and sets it then. */
  var homeWiped = false, needSpace = false, innerWatched = false;
  function watchInner() {
    if (innerWatched || !window.MutationObserver || !document.body) return;
    innerWatched = true;
    new MutationObserver(function () {
      if (!needSpace || document.body.classList.contains('inner')) return;
      needSpace = false;
      try { spaceRows(); } catch (e) { /* keep the page usable */ }
      respace();
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }
  function unrows() { var u = rowUndo; rowUndo = []; rowManaged = []; for (var i = u.length - 1; i >= 0; i--) { try { u[i](); } catch (_) { /* keep going */ } } }
  function rowKeep(el) {
    if (el.__elanRowStyle !== undefined) return;
    var was = el.getAttribute('style'); el.__elanRowStyle = was;
    rowUndo.push(function () { delete el.__elanRowStyle; if (was === null) el.removeAttribute('style'); else el.setAttribute('style', was); restorePicture(el); });
  }
  /* The page's top-level things in the order they are read, a row's (or a group's) members in place of the row. */
  /* The things a row or a group box holds: its children, except in a pager, where they are the cards in its track (the box also holds the dots). */
  function membersOf(box) {
    var kids = Array.prototype.slice.call(box.children), track = kids.filter(isTrack)[0];
    return track ? Array.prototype.slice.call(track.children) : kids;
  }
  function topNodes(main) {
    var out = [];
    Array.prototype.forEach.call(main.children, function (c) {
      if (c.hasAttribute && (c.hasAttribute('data-elan-row') || c.hasAttribute('data-elan-group-box'))) membersOf(c).forEach(function (m) { out.push(m); });
      else out.push(c);
    });
    return out;
  }
  function shown(n) { return !!n && n.nodeType === 1 && getComputedStyle(n).display !== 'none'; }
  function px(v) { return parseFloat(v) || 0; }
  function gapY() { var v = px(getComputedStyle(document.documentElement).getPropertyValue('--elan-gap-y')); return v > 0 ? v : 80; }
  /* The «near» gap (owner, 2026-12-12; style.css --elan-near-gap, 10px): the gap that the card of Masterpieces has to the strip of perfumes under it. A strip of perfumes (a block of the editor's kind
     «perfumes») that comes right after «سحر الخليج بين يديك», the Categories cards or the Occasions strip sits that far under them, not 80px (--elan-gap-y) like a row that is a different thing. */
  var NEAR_AFTER = { intro: 1, cats: 1, occ: 1 };
  function nearGap() { var v = px(getComputedStyle(document.documentElement).getPropertyValue('--elan-near-gap')); return v > 0 ? v : 10; }
  function gapBetween(prev, u) { return prev && NEAR_AFTER[prev.el.id] && u.el.classList && u.el.classList.contains('elan-pcards') ? nearGap() : gapY(); }
  /* A box that can be seen on its own (a background, a border, a shadow, a banner): its edge is what the eye meets, so no padding of its own counts as empty room. */
  function painted(n, cs, top) {
    if (n.classList && n.classList.contains('elan-banner')) return true;
    if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
    if (n.hasAttribute && n.hasAttribute('data-elan-lazy-bg')) return true;   // its picture is chosen and only not asked for yet
    var bg = cs.backgroundColor;
    if (bg && bg !== 'transparent' && !/^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)$/.test(bg) && !/^rgb\(\s*255,\s*255,\s*255\s*\)$/.test(bg)) return true;
    if (cs.boxShadow && cs.boxShadow !== 'none') return true;
    var side = top ? 'Top' : 'Bottom';
    return px(cs['border' + side + 'Width']) > 0 && cs['border' + side + 'Style'] !== 'none';
  }
  function edgeChild(n, top) {
    var list = n.children, i = top ? 0 : list.length - 1, step = top ? 1 : -1;
    for (; i >= 0 && i < list.length; i += step) {
      var c = list[i], cs = getComputedStyle(c);
      if (/^(SCRIPT|STYLE|LINK|TEMPLATE)$/i.test(c.tagName) || cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed') continue;
      return c;
    }
    return null;
  }
  /* The empty room at the top (or the bottom) of an element before anything can be seen: its padding and the edge margins and paddings of what it starts (or ends) with, down to the
     first box that shows itself. A section of cards is 46px of padding above its title and 14px + the strip's 22px under its cards; a picture or a banner has none. */
  function airOf(node, top) {
    var sum = 0, n = node, depth = 0;
    while (n && depth < 5) {
      var cs = getComputedStyle(n);
      if (depth > 0) sum += px(top ? cs.marginTop : cs.marginBottom);
      if (painted(n, cs, top)) break;
      sum += px(top ? cs.paddingTop : cs.paddingBottom);
      n = edgeChild(n, top); depth++;
    }
    return sum;
  }
  /* The gap between one row and the next, set from what the two rows leave empty. A row is a section, a block or a flex row of them; only a row made of the editor's own things
     (an extra block, a row, a section the owner resized) is spaced, so a page nobody touched keeps its natural gaps exactly. */
  function spaceRows() {
    var main = document.getElementById('main');
    if (!main || document.body.classList.contains('inner')) return;
    var G = gapY(), units = [];
    Array.prototype.forEach.call(main.children, function (c) {
      if (!shown(c) || (c.classList && c.classList.contains('elan-float'))) return;
      var row = c.hasAttribute('data-elan-row');
      units.push({ el: c, row: row, managed: row || c.hasAttribute('data-elan-group-box') || c.hasAttribute('data-elan-custom') || rowManaged.indexOf(c) !== -1 });
    });
    units.forEach(function (u) {
      if (!u.row) { u.airT = airOf(u.el, true); u.airB = airOf(u.el, false); return; }
      var ms = Array.prototype.filter.call(u.el.children, shown), tops = ms.map(function (m) { return airOf(m, true); }), most = Math.max.apply(null, tops.concat(0)), seen = -Infinity;
      ms.forEach(function (m, i) { rowKeep(m); m.style.setProperty('margin-top', (most - tops[i]) + 'px', 'important'); });   // the members' visible tops line up
      var r = u.el.getBoundingClientRect();
      ms.forEach(function (m) { seen = Math.max(seen, m.getBoundingClientRect().bottom - airOf(m, false)); });
      u.airT = most; u.airB = seen === -Infinity ? 0 : Math.max(0, r.bottom - seen);
    });
    units.forEach(function (u, i) {
      var prev = units[i - 1];
      if (u.managed) { rowKeep(u.el); u.el.style.setProperty('margin-bottom', '0px', 'important'); }
      if (!(u.managed || (prev && prev.managed))) return;
      var want = prev ? gapBetween(prev, u) - prev.airB - u.airT : Math.max(0, G - u.airT);
      rowKeep(u.el); u.el.style.setProperty('margin-top', Math.round(want * 100) / 100 + 'px', 'important');
    });
  }
  /* The dots of a pager: one for every card that shows, the one of the page in view lit; a tap on a dot brings its page. Pages are as wide as the track, so the page in view is the scroll position over that width
     (a right-to-left track scrolls into negative numbers, hence the absolute value). */
  function wirePager(track, dots) {
    var raf = 0;
    function pages() { return Array.prototype.filter.call(track.children, shown); }
    function paint() {
      var n = pages().length, w = track.clientWidth || 1, now = Math.max(0, Math.min(n - 1, Math.round(Math.abs(track.scrollLeft) / w)));
      if (dots.children.length !== n) {
        dots.textContent = '';
        for (var i = 0; i < n; i++) (function (at) {
          var d = document.createElement('button'); d.type = 'button'; d.className = 'elan-pager-dot'; d.setAttribute('data-page', String(at));
          d.setAttribute('aria-label', 'الصفحة ' + (at + 1) + ' من ' + n);
          d.addEventListener('click', function () { var dir = getComputedStyle(track).direction === 'rtl' ? -1 : 1; try { track.scrollTo({ left: dir * at * track.clientWidth, behavior: 'smooth' }); } catch (_) { track.scrollLeft = dir * at * track.clientWidth; } });
          dots.appendChild(d);
        })(i);
      }
      dots.hidden = n < 2;
      Array.prototype.forEach.call(dots.children, function (d, i) { d.setAttribute('aria-current', i === now ? 'true' : 'false'); });
    }
    dots.__elanPaint = paint;
    track.addEventListener('scroll', function () { if (!raf) raf = requestAnimationFrame(function () { raf = 0; paint(); }); }, { passive: true });
    paint();
  }
  /* The dots and the card in the middle of a carousel (focus, hero, center). The card whose centre is nearest the middle of the track is the one in front (`.is-active`, `data-elan-active` on the
     box); a tap on a dot, or on a card at the side, brings that card to the middle (a scroll by the distance between the two centres, so it is the same in a right-to-left track, whose
     scroll positions are negative). Opening the card of a section or a perfume is only for the card in front, as in any carousel: the first tap on a card at the side is for bringing it forward. In the
     editor a tap selects the card, as everywhere else. */
  /* The endless loop (owner, 25 Dec 2026): the cards are there three times, the real ones between two copies of the set. What the carousels and the strips of Notes and Occasions share. A copy is for
     the eye only: no identity of the editor, hidden from a screen reader, and everything about it (class, style, attributes, words, picture) is its original's, which the page keeps level. */
  function scrubTree(n) { [n].concat(Array.prototype.slice.call(n.querySelectorAll('*'))).forEach(function (x) { Array.prototype.slice.call(x.attributes).forEach(function (a) { if (a.name.indexOf('data-elan-') === 0) x.removeAttribute(a.name); }); }); }
  function plainOf(t) { return String(t || '').replace(/\bis-active\b/g, '').replace(/z-index:[^;]*;?/g, '').replace(/\s+/g, ' ').trim(); }
  function mirrorTwin(c, deep) {
    var o = c.__elanOf; if (!o || !o.isConnected) return;
    if (plainOf(o.className) !== plainOf(c.className)) { var act = c.classList.contains('is-active'); c.className = plainOf(o.className); if (act) c.classList.add('is-active'); }
    if (plainOf(o.getAttribute('style')) !== plainOf(c.getAttribute('style'))) { var z = c.style.zIndex; c.setAttribute('style', o.getAttribute('style') || ''); if (z) c.style.zIndex = z; }
    /* the other attributes of the card (its target, data-no-media that the page takes off when a picture comes...) are its original's too */
    Array.prototype.slice.call(o.attributes).forEach(function (a) {
      if (a.name === 'class' || a.name === 'style' || a.name === 'aria-hidden' || a.name.indexOf('data-elan-') === 0) return;
      if (c.getAttribute(a.name) !== a.value) c.setAttribute(a.name, a.value);
    });
    Array.prototype.slice.call(c.attributes).forEach(function (a) {
      if (a.name === 'class' || a.name === 'style' || a.name === 'aria-hidden' || a.name.indexOf('data-elan-') === 0) return;
      if (!o.hasAttribute(a.name)) c.removeAttribute(a.name);
    });
    if (deep) { var html = o.innerHTML; if (c.__elanHtml !== html) { c.__elanHtml = html; c.innerHTML = html; Array.prototype.forEach.call(c.querySelectorAll('*'), function (x) { Array.prototype.slice.call(x.attributes).forEach(function (a) { if (a.name.indexOf('data-elan-') === 0) x.removeAttribute(a.name); }); }); } }
  }
  /* a copy of every real card before the first and after the last; the list of the copies comes back */
  function makeTwins(track, real) {
    var twins = [];
    function copy(o) { var c = o.cloneNode(true); scrubTree(c); c.setAttribute('data-elan-clone', '1'); c.setAttribute('aria-hidden', 'true'); c.__elanOf = o; c.__elanHtml = o.innerHTML; twins.push(c); return c; }
    real.forEach(function (o) { track.insertBefore(copy(o), real[0]); });
    real.forEach(function (o) { track.appendChild(copy(o)); });
    return twins;
  }
  function jumpTrack(track, by) {
    track.classList.add('elan-car-jump');
    try { track.scrollTo({ left: track.scrollLeft + by, behavior: 'instant' }); } catch (_) { track.scrollLeft += by; }
    requestAnimationFrame(function () { requestAnimationFrame(function () { track.classList.remove('elan-car-jump'); }); });
  }
  var FRONT_OF = {};   // group id → index of the card that was in front, for the life of the page (a page painted again builds its carousels anew)
  /* The dots of a carousel: one for each card (n of them), the lit one is `at`; a tap on a dot calls pick(which) */
  function paintDots(dots, n, at, pick) {
    if (dots.children.length !== n) {
      dots.textContent = '';
      for (var i = 0; i < n; i++) (function (which) {
        var d = document.createElement('button'); d.type = 'button'; d.className = 'elan-pager-dot'; d.setAttribute('data-page', String(which));
        d.setAttribute('aria-label', 'الكارت ' + (which + 1) + ' من ' + n);
        d.addEventListener('click', function () { pick(which); });
        dots.appendChild(d);
      })(i);
    }
    dots.hidden = n < 2;
    Array.prototype.forEach.call(dots.children, function (d, i) { d.setAttribute('aria-current', i === at ? 'true' : 'false'); });
  }
  /* a card the visitor is about to reach has its picture by then: the one in front and two each side (the clones ask for their original's, which may be a whole set away) */
  function wakeAround(list, now) { for (var d = -2; d <= 2; d++) { var nb = list[now + d], src = nb && (nb.__elanOf || nb); if (src && src.__elanPic) showPicture(src); } }
  function wireCarousel(track, dots, box) {
    var edit = !!(window.ELAN_EDITOR_PREVIEW || document.documentElement.classList.contains('elan-editing'));
    var real = Array.prototype.slice.call(track.children);
    if (!edit && real.length >= 2 && typeof MutationObserver === 'function') wireDrag(track, dots, box, real);
    else wireScroll(track, dots, box);
  }
  /* The editor's carousel (and a carousel of one card, which has nothing to turn): the cards once, in a track that scrolls and snaps by itself, as in any scroller; the card whose centre is nearest the middle
     of the track is the one in front (`.is-active`, `data-elan-active` on the box), a tap on a dot brings its card to the middle (a scroll by the distance between the two centres, so it is the same in a
     right-to-left track, whose scroll positions are negative). In the editor a tap selects the card, as everywhere else. */
  function wireScroll(track, dots, box) {
    var raf = 0, isNear = !lazyOn();
    function cards() { return Array.prototype.filter.call(track.children, shown); }
    function middle(r) { return r.left + r.width / 2; }
    function nearest(list) {
      var c = middle(track.getBoundingClientRect()), best = 0, bd = Infinity;
      list.forEach(function (n, i) { var d = Math.abs(middle(n.getBoundingClientRect()) - c); if (d < bd) { bd = d; best = i; } });
      return best;
    }
    function goTo(i) {
      var list = cards(), n = list[Math.max(0, Math.min(list.length - 1, i))];
      if (!n) return;
      var by = middle(n.getBoundingClientRect()) - middle(track.getBoundingClientRect());
      try { track.scrollTo({ left: track.scrollLeft + by, behavior: 'smooth' }); } catch (_) { track.scrollLeft += by; }
    }
    function paint() {
      var list = cards(), len = list.length, now = len ? nearest(list) : 0;
      paintDots(dots, len, now, goTo);
      if (!track.clientWidth) return;   // hidden (the home is under an inner page): every card measures 0 and the first would be "nearest"
      list.forEach(function (c, i) { c.classList.toggle('is-active', i === now); var z = String(20 - Math.min(19, Math.abs(i - now))); if (c.style.zIndex !== z) c.style.zIndex = z; });
      Array.prototype.forEach.call(track.children, function (c) { if (list.indexOf(c) === -1) c.classList.remove('is-active'); });
      box.setAttribute('data-elan-active', String(now));
      if (isNear) wakeAround(list, now);
    }
    track.__elanOpen = function () { if (isNear) return; isNear = true; var L = cards(); if (L.length) wakeAround(L, nearest(L)); };
    dots.__elanPaint = paint;
    track.addEventListener('scroll', function () { if (!raf) raf = requestAnimationFrame(function () { raf = 0; paint(); }); }, { passive: true });
    track.addEventListener('click', function (e) {
      if (window.ELAN_EDITOR_PREVIEW || document.documentElement.classList.contains('elan-editing')) return;
      var c = e.target && e.target.closest ? e.target.closest('.elan-smartcard') : null;
      if (!c || c.parentNode !== track || c.classList.contains('is-active')) return;
      var at = cards().indexOf(c);
      if (at < 0) return;
      e.preventDefault(); e.stopPropagation(); goTo(at);
    }, true);
    paint();
  }
  /* The visitor's carousel: **the cards are moved by a transform, not scrolled** (owner, 30 Dec 2026, after trying the three again on his phone: «عند سحب الكارت بيمرر الكروت ويرجع الكارت اللي عليه دور
     الظهور» in the first, «ذبذبة وتقيل جدًا جدًا» in the second, «ثقيل جدًا جدًا» in the third). The scroller it replaces had the browser's own snapping, the page's own smooth scroll (to bring a card back after a
     flick), the loop's jump back to the middle set and a repaint on every scroll event all working on one scroll position, each answering a frame after the other: the cards ran past one and came back, shook,
     and the page measured fifteen boxes on every frame. Now nothing is measured while the finger moves and only ONE element moves: the track.
       · The track is not a scroller (`overflow: visible`, clipped by the box) and is moved by `translate3d`, which the compositor does by itself: a finger drags it, a flick or a tap on a dot lets a CSS transition
         carry it, and the page's own thread is not in the way even if it is busy.
       · A swipe is ONE card whatever it does: the track follows the finger but never farther than the next card (a drag longer than a card does not pass it, so there is nothing to come back from); when the finger
         goes up the card is the neighbour on the side it was dragged towards if it was dragged some way (a fifth of a step, 24px at least) or flicked, else the same card.
       · The place of each card is measured once (offsetLeft: layout, no transform in it) when the track is laid out, so the front card is a number, not a search through rectangles.
       · The loop is the same three sets of cards, and when a move ends on a copy the track is put one set over, with no transition: the same card in the same place. It is done at the end of the move and again when a
         finger touches the track (so a swipe that follows quickly always starts on the middle set and has a card on each side).
       · The cards and the dots are as before: the card in front is `.is-active` (the sides smaller, in focus blurred), a tap on a card at the side brings it to the middle and a tap on the front card opens it. */
  function wireDrag(track, dots, box, real) {
    var gid = box.getAttribute('data-elan-group-box') || '', m = real.length, L = [], C = [], W = 0, idx = m, x = 0, anim = false, moveT = 0, jumpRaf = 0, dragging = null, suppress = false, wheelAcc = 0, wheelAt = 0, wheelT = 0, lastW = 0;
    var isNear = !lazyOn(), twins = makeTwins(track, real);
    box.classList.add('elan-car-drag');
    if (gid && FRONT_OF[gid] != null && FRONT_OF[gid] >= 0 && FRONT_OF[gid] < m) idx = m + FRONT_OF[gid];   // a page painted again (the catalogue finishing a reload under an open page) builds the box anew: the card that was in front is in front again
    function cards() { return Array.prototype.filter.call(track.children, shown); }
    /* where each card's centre is, in the track's own space: the track is the offsetParent, and offsetLeft has no transform in it, so this is the same whatever the track is doing */
    function measure() {
      var w = track.clientWidth;
      if (!w) return false;   // hidden (the home is under an inner page): keep what was measured
      L = cards(); W = w; C = L.map(function (n) { return n.offsetLeft + n.offsetWidth / 2; });
      return L.length > 0;
    }
    function tx(i) { return W / 2 - C[Math.max(0, Math.min(C.length - 1, i))]; }   // the translation that puts card i in the middle (the page is right to left, so the next card is the one on the left and the track moves to the right to bring it)
    function apply(px) { x = px; track.style.transform = 'translate3d(' + px + 'px,0,0)'; }
    function paint(now) {
      if (now == null) now = idx;
      var list = L.length ? L : (L = cards()), at = ((now % m) + m) % m;
      paintDots(dots, m, at, pickDot);
      list.forEach(function (c, i) { c.classList.toggle('is-active', i === now); var z = String(20 - Math.min(19, Math.abs(i - now))); if (c.style.zIndex !== z) c.style.zIndex = z; });   // the nearer to the middle, the nearer to the eye: the sides are tucked BEHIND the one in front
      Array.prototype.forEach.call(track.children, function (c) { if (list.indexOf(c) === -1) c.classList.remove('is-active'); });
      box.setAttribute('data-elan-active', String(at));
      if (now === idx && gid) FRONT_OF[gid] = at;
      if (isNear && now === idx) wakeAround(list, now);
    }
    box.__elanOpen = track.__elanOpen = function () { if (isNear) return; isNear = true; if (L.length || measure()) wakeAround(L, idx); };   // the page's picture watch watches the box (see watchTarget)
    dots.__elanPaint = function () { L = cards(); paint(); };
    /* put the track on card i without a move: the same picture in the same place, so nothing seems to change */
    function jumpTo(i) {
      track.classList.add('elan-car-jump'); track.classList.remove('is-dragging');
      clearTimeout(moveT); anim = false;
      idx = i; apply(tx(i)); paint();
      cancelAnimationFrame(jumpRaf); jumpRaf = requestAnimationFrame(function () { jumpRaf = requestAnimationFrame(function () { track.classList.remove('elan-car-jump'); }); });
    }
    function rewrap() {   // the card in front is on one of the copies: the same card on the middle set, with no move
      if (L.length < 3 * m || (idx >= m && idx < 2 * m)) return;
      jumpTo(idx < m ? idx + m : idx - m);
    }
    function go(i) {
      if (!measure() && !L.length) return;
      i = Math.max(0, Math.min(L.length - 1, i)); idx = i;
      var to = tx(i), dist = Math.abs(to - x);
      void track.offsetWidth;   // the place the track is at now is committed (its style is read) BEFORE the transition is allowed, or the move would start from an older one
      track.classList.remove('elan-car-jump'); track.classList.remove('is-dragging');
      if (dist < 1) { apply(to); paint(); afterMove(); return; }
      var dur = Math.round(Math.max(200, Math.min(420, 170 + dist * 0.8)));
      track.style.transitionDuration = dur + 'ms';
      anim = true; apply(to); paint();
      clearTimeout(moveT); moveT = setTimeout(afterMove, dur + 80);   // transitionend can fail to come (a hidden track, reduced motion, a move cut short): the timer is the net
    }
    function afterMove() { clearTimeout(moveT); anim = false; if (!dragging) rewrap(); }
    track.addEventListener('transitionend', function (e) { if (e.target === track && e.propertyName === 'transform') afterMove(); });
    function currentX() { try { var M = window.DOMMatrixReadOnly || window.WebKitCSSMatrix, t = getComputedStyle(track).transform; return t && t !== 'none' ? new M(t).m41 : x; } catch (_) { return x; } }
    function freeze() {   // a finger on a track that is still moving: it stays where the eye sees it, and the card nearest the middle is the one the next move starts from
      if (!anim) return;
      var cur = currentX(); anim = false; clearTimeout(moveT);
      track.classList.add('is-dragging'); apply(cur);
      var best = idx, bd = Infinity; C.forEach(function (_, i) { var d = Math.abs(tx(i) - cur); if (d < bd) { bd = d; best = i; } });
      idx = best; paint();
    }
    function pickDot(which) {   // in a loop the card of this dot is there three times: go to the nearest of them
      freeze(); measure();
      var best = which, k;
      for (k = which; k < L.length; k += m) if (Math.abs(k - idx) < Math.abs(best - idx)) best = k;
      go(best);
    }
    function neighbor(sign) { return idx + ((tx(idx + 1) - tx(idx)) * sign > 0 ? 1 : -1); }   // the card the track brings to the middle when it moves `sign` (+ to the right, − to the left)
    track.addEventListener('pointerdown', function (e) {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
      freeze(); if (!measure()) return; rewrap();
      var s = tx(idx + 1) - tx(idx);
      dragging = { id: e.pointerId, x0: e.clientX, y0: e.clientY, base: x, on: false, dx: 0, raf: 0, step: Math.abs(s) || 1, prov: idx, s: [{ t: e.timeStamp, x: e.clientX }] };
    });
    track.addEventListener('pointermove', function (e) {
      var d = dragging; if (!d || e.pointerId !== d.id) return;
      var dx = e.clientX - d.x0;
      if (!d.on) {
        var dy = e.clientY - d.y0;
        if (Math.abs(dx) < 7 && Math.abs(dy) < 7) return;
        if (Math.abs(dy) > Math.abs(dx)) { dragging = null; return; }   // up or down: the page scrolls (touch-action leaves that to it)
        d.on = true; d.x0 = e.clientX; dx = 0;
        try { track.setPointerCapture(e.pointerId); } catch (_) { /* a mouse that left the window */ }
        track.classList.add('is-dragging'); clearTimeout(moveT);
      }
      d.s.push({ t: e.timeStamp, x: e.clientX }); if (d.s.length > 8) d.s.shift();
      d.dx = Math.max(-d.step, Math.min(d.step, dx));   // never farther than the next card: one swipe is one card
      if (!d.raf) d.raf = requestAnimationFrame(function () {
        d.raf = 0; if (dragging !== d) return;
        apply(d.base + d.dx);
        var p = Math.abs(d.dx) >= d.step * 0.5 ? neighbor(d.dx > 0 ? 1 : -1) : idx;   // past the half of a step the next card is the one in front (a class change; the sizes glide by themselves)
        if (p !== d.prov) { d.prov = p; paint(p); }
      });
    });
    function release(e, cancelled) {
      var d = dragging; if (!d || (e && e.pointerId !== d.id)) return;
      dragging = null; cancelAnimationFrame(d.raf); d.raf = 0;
      try { track.releasePointerCapture(d.id); } catch (_) { /* already let go */ }
      if (!d.on) return;
      suppress = true; setTimeout(function () { suppress = false; }, 40);   // the tap that a mouse makes at the end of a drag is not a tap on a card
      var last = d.s[d.s.length - 1], first = d.s[0], k;
      for (k = 0; k < d.s.length; k++) if (last.t - d.s[k].t <= 120) { first = d.s[k]; break; }
      var v = last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0, dx = d.dx, to = idx;
      apply(d.base + dx);
      if (!cancelled && (Math.abs(dx) >= Math.max(24, d.step * 0.2) || (Math.abs(v) > 0.35 && Math.abs(dx) > 10))) to = neighbor((dx || v) > 0 ? 1 : -1);
      go(to);
    }
    track.addEventListener('pointerup', function (e) { release(e, false); });
    track.addEventListener('pointercancel', function (e) { release(e, true); });
    track.addEventListener('lostpointercapture', function (e) { if (e.target === track) release(e, true); });   // (a touch is held by the card it began on; handing it to the track makes the card lose it, and that event comes up to here too)
    track.addEventListener('dragstart', function (e) { e.preventDefault(); });
    track.addEventListener('wheel', function (e) {   // a trackpad's sideways swipe: one card for each
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      wheelAcc += e.deltaX; clearTimeout(wheelT); wheelT = setTimeout(function () { wheelAcc = 0; }, 160);
      var now = Date.now();
      if (Math.abs(wheelAcc) < 50 || now - wheelAt < 380) return;
      wheelAt = now; var sign = wheelAcc > 0 ? -1 : 1; wheelAcc = 0;
      freeze(); if (!measure()) return; rewrap(); go(neighbor(sign));
    }, { passive: false });
    track.addEventListener('click', function (e) {
      if (suppress) { e.preventDefault(); e.stopPropagation(); return; }
      var c = e.target && e.target.closest ? e.target.closest('.elan-smartcard') : null;
      if (!c || c.parentNode !== track) return;
      if (!L.length) measure();
      var at = L.indexOf(c);
      if (at < 0 || at === idx) return;   // the card in front opens as it always did
      e.preventDefault(); e.stopPropagation(); go(at);
    }, true);
    /* the copies follow their originals (the words, the picture, the size the page gives them later) */
    var watch = new MutationObserver(function (recs) {
      var deep = recs.some(function (r) { return r.type !== 'attributes' || real.indexOf(r.target) === -1; });
      twins.forEach(function (c) { mirrorTwin(c, deep); });
    });
    real.forEach(function (o) { watch.observe(o, { attributes: true, childList: true, subtree: true, characterData: true }); });
    /* laid out (the first time, after the page was hidden under an inner page, a window turned): the card in front is put in the middle, wherever the track was left */
    function place() {
      if (dragging && dragging.on) return;
      if (!measure()) return;
      lastW = W; if (idx < m || idx >= 2 * m) idx = idx < m ? idx + m : idx - m;
      jumpTo(Math.max(0, Math.min(L.length - 1, idx)));
    }
    if (typeof ResizeObserver === 'function') { try { new ResizeObserver(function () { if (track.clientWidth && track.clientWidth !== lastW) place(); }).observe(track); } catch (_) { /* the frames below still place it */ } }
    place(); paint();
    requestAnimationFrame(function () { place(); requestAnimationFrame(place); });
  }
  /* The strips of Notes and Occasions loop the same way (owner, 23 Dec 2026: «الشريط مش يقف عند آخر كارت لكن يرجع يجيب من الأول، ودائمًا الكارت الأساسي في المنتصف وجزء من السابق والتالي»): the
     visitor starts on the real first card with copies of the set on both sides (so there is no blank before the first card or after the last), and a swipe that has gone into a copy is put
     back, once the strip is still, onto the same card one set over. The strip keeps its own snapping (one swipe, one card) and its name label (app-core.js nameStrips); a card that has no
     picture yet asks for it when a copy of it is near the middle. The editor shows the cards once. */
  function wakeCard(card) {
    var o = card.__elanOf || card;
    [o].concat(Array.prototype.slice.call(o.querySelectorAll('*'))).forEach(function (x) { if (x.__elanPic) showPicture(x); });
  }
  function loopStrip(strip) {
    if (strip.__elanLoop) return;
    var real = Array.prototype.filter.call(strip.children, function (c) { return c.classList && c.classList.contains('card') && !c.hasAttribute('data-elan-clone'); });
    if (real.length < 2) return;
    strip.__elanLoop = true;
    var twins = makeTwins(strip, real), touching = false, userMoved = false, settleT = 0, raf = 0;
    function cards() { return Array.prototype.filter.call(strip.children, shown); }
    function per() { return Math.max(1, Math.round(cards().length / 3)); }
    function middle(r) { return r.left + r.width / 2; }
    function nearest(list) {
      var c = middle(strip.getBoundingClientRect()), best = 0, bd = Infinity;
      list.forEach(function (n, i) { var d = Math.abs(middle(n.getBoundingClientRect()) - c); if (d < bd) { bd = d; best = i; } });
      return best;
    }
    /* the cards around the middle one have their pictures by the time the visitor reaches them: but only once the strip is near the window. place() runs the moment the strip is wired, wherever it
       stands on the page, and a strip far down asked for its middle card and two each side (2–4 MB each) at open, the owner's complaint of 20–21 Dec (found 28 Dec: Notes and Occasions, ten
       pictures at open, a screen and a half away from the window). The page's picture watch (watchPictures) says when the strip is near, the same moment it opens the strip's cards one by one. */
    var isNear = !lazyOn();
    strip.__elanOpen = function () { if (isNear) return; isNear = true; wake(); };
    function wake() { if (!isNear) return; var L = cards(), now = nearest(L); for (var d = -2; d <= 2; d++) if (L[now + d]) wakeCard(L[now + d]); }
    function settle() {
      if (touching) { clearTimeout(settleT); settleT = setTimeout(settle, 160); return; }
      var L = cards(), m = per(); if (L.length < 3 * m) return;
      var now = nearest(L), to = now < m ? now + m : now >= 2 * m ? now - m : -1;
      if (to < 0) return;
      jumpTrack(strip, middle(L[to].getBoundingClientRect()) - middle(strip.getBoundingClientRect()));
    }
    function place() {
      if (userMoved) return;
      var L = cards(), m = per();
      if (!strip.clientWidth || L.length < 3 * m || !L[m].getBoundingClientRect().width) return;
      var by = middle(L[m].getBoundingClientRect()) - middle(strip.getBoundingClientRect());
      if (Math.abs(by) > 1) jumpTrack(strip, by);
      wake();
    }
    strip.addEventListener('touchstart', function () { touching = true; userMoved = true; clearTimeout(settleT); }, { passive: true });
    function lift() { touching = false; clearTimeout(settleT); settleT = setTimeout(settle, 160); }
    strip.addEventListener('touchend', lift, { passive: true }); strip.addEventListener('touchcancel', lift, { passive: true });
    strip.addEventListener('wheel', function () { userMoved = true; }, { passive: true });
    strip.addEventListener('scroll', function () {
      if (!raf) raf = requestAnimationFrame(function () { raf = 0; wake(); });
      clearTimeout(settleT); settleT = setTimeout(settle, 140);
    }, { passive: true });
    var watch = new MutationObserver(function (recs) {
      var deep = recs.some(function (r) { return r.type !== 'attributes' || real.indexOf(r.target) === -1; });
      twins.forEach(function (c) { mirrorTwin(c, deep); });
    });
    real.forEach(function (o) { watch.observe(o, { attributes: true, childList: true, subtree: true, characterData: true }); });
    if (typeof ResizeObserver === 'function') { try { var ro = new ResizeObserver(function () { place(); }); ro.observe(strip); ro.observe(real[0]); } catch (_) { /* the frames below still place it */ } }
    requestAnimationFrame(function () { place(); requestAnimationFrame(place); });
  }
  function loopStrips() {
    if (window.ELAN_EDITOR_PREVIEW || document.documentElement.classList.contains('elan-editing') || typeof MutationObserver !== 'function') return;
    Array.prototype.forEach.call(document.querySelectorAll('#notes .strip, #occ .strip'), loopStrip);
  }
  /* A group of cards made together: the cards that name a group in `group` are gathered, in the order they have on the page, into one box at the place of the first of them. A grid is `rows` rows
     (so ceil(cards / rows) columns), a strip one row that scrolls. Each card keeps its own picture and its own place in the page's order; the width is the box's and the shape is the card's own
     saved size if it has one, else the one the group was made with, else the card's usual 4:3. Everything done here is undone with the rows (unrows), and a card that leaves the page takes an empty box with it. */
  var CAROUSELS = ['focus', 'hero', 'center'], CAROUSEL_SHAPE = { focus: '3 / 2', hero: '4 / 5', center: '16 / 9' };   // the shape each carousel is drawn in until the owner picks another size
  function buildGroups(rebuild) {
    var main = document.getElementById('main'), defs = (design && design.groups) || {};
    if (!main || (document.body.classList.contains('inner') && !rebuild) || !Object.keys(defs).length) return;
    Object.keys(defs).forEach(function (gid) {
      var def = defs[gid], list = Array.prototype.filter.call(main.children, function (c) { return c.getAttribute && c.getAttribute('data-elan-group') === gid && c.hasAttribute('data-elan-id') && (shown(c) || c.classList.contains('elan-plain')); });   // a visible plain card must stay in its group while its media/display state settles
      if (!list.length) return;
      var car = CAROUSELS.indexOf(def.mode) !== -1, strip = def.mode === 'strip', pager = def.mode === 'pager', rows = Math.min(Math.max(1, def.rows || 1), list.length), box = document.createElement('div'), host = box;
      box.className = 'elan-group elan-group-' + (car || pager || strip ? def.mode : 'grid') + (car ? ' elan-car' : ''); box.setAttribute('data-elan-group-box', gid);
      if (!strip && !pager && !car) box.style.setProperty('--gcols', String(Math.ceil(list.length / rows)));
      if (pager || car) { host = document.createElement('div'); host.className = car ? 'elan-car-track' : 'elan-pager-track'; box.appendChild(host); }
      main.insertBefore(box, list[0]);
      var moved = list.map(function (el) { var ph = document.createComment('elan-group'); main.replaceChild(ph, el); host.appendChild(el); return { el: el, ph: ph }; });
      if (car) list.forEach(function (el) { el.style.removeProperty('overflow'); });   /* a size the owner gave the card clipped it (fitMedia); the name under the picture must show, in all three (28 Dec: it was only done for center, so focus and hero lost their name on the owner's phone, whose cards have sizes) */
      if (pager || car) { var dots = document.createElement('div'); dots.className = 'elan-pager-dots'; box.appendChild(dots); if (car) wireCarousel(host, dots, box); else wirePager(host, dots); }
      rowUndo.push(function () { moved.forEach(function (m) { if (!m.ph.parentNode) return; if (box.contains(m.el)) m.ph.parentNode.replaceChild(m.el, m.ph); else m.ph.parentNode.removeChild(m.ph); }); if (box.parentNode) box.parentNode.removeChild(box); });
      list.forEach(function (el) {
        rowKeep(el); el.style.transform = '';
        var rw = parseFloat(el.style.getPropertyValue('width')), rh = parseFloat(el.style.getPropertyValue('height'));
        var shape = rw > 0 && rh > 0 ? rw + ' / ' + rh : def.ratio ? def.ratio[0] + ' / ' + def.ratio[1] : car ? CAROUSEL_SHAPE[def.mode] : '';
        if (car) { el.style.setProperty('width', 'var(--fw)', 'important'); }
        else if (strip) el.style.setProperty('width', 'var(--elan-strip-w)', 'important');
        else if (pager) el.style.setProperty('width', 'min(340px, 100%)', 'important');
        else if (el.style.getPropertyValue('width')) el.style.setProperty('width', 'auto', 'important');
        if (el.style.getPropertyValue('height')) el.style.setProperty('height', 'auto', 'important');
        if (shape) el.style.setProperty('aspect-ratio', shape, 'important');
      });
    });
  }
  /* The brand cards are three to a row in pages (app-core.js brandPages, style.css «brand cards are pages»): a card is as wide as its cell. The size the owner chose from «أبعاد العنصر» is a shape
     (the menu keeps the width the card has and sets the height that gives the shape), so what is kept of it is the SHAPE: width : height, drawn as an aspect-ratio. The grid cell decides the width
     (a width in pixels would make the card span two cells, see gridSpan) and the gap between the cards stays the same whatever their height. */
  function fitBrandCards() {
    Array.prototype.forEach.call(document.querySelectorAll('#brands .brpage .card.brandc'), function (el) {
      var w = parseFloat(el.style.getPropertyValue('width')), h = parseFloat(el.style.getPropertyValue('height'));
      if (!(h > 0)) return;
      el.style.removeProperty('grid-column'); el.style.setProperty('width', 'auto', 'important'); el.style.setProperty('flex', 'none', 'important');
      if (w > 0) { el.style.setProperty('height', 'auto', 'important'); el.style.setProperty('aspect-ratio', w + ' / ' + h, 'important'); }
    });
  }
  /* Put every element that names another one in {beside} into one row with it. `managed` lists the built-in sections the owner resized (they are spaced like the rest). */
  function buildRows(beside, managed, rebuild) {
    var main = document.getElementById('main');
    if (!main || (document.body.classList.contains('inner') && !rebuild)) return;
    if (!main.__elanSpaced) { main.__elanSpaced = true; main.addEventListener('load', respace, true); }   // a picture that arrives late changes a row's height
    if (!Object.keys(beside).length && !Object.keys(managed).length) { spaceRows(); return; }
    var tops = elements().filter(function (e) { return (e.kind === 'section' || e.kind === 'block') && e.el.parentNode === main && shown(e.el); }), byId = {}, groups = {};
    tops.forEach(function (e, i) { e.pos = i; byId[e.id] = e; });
    rowManaged = tops.filter(function (e) { return managed[e.id]; }).map(function (e) { return e.el; });
    tops.forEach(function (e) {
      var anchor = beside[e.id];
      if (!anchor || anchor === e.id || !byId[anchor]) return;
      var root = anchor, hops = 0;
      while (beside[root] && byId[beside[root]] && hops < 12) { root = beside[root]; hops++; }
      if (hops >= 12 || root === e.id) return;                      // a loop (A beside B, B beside A): nobody in it is placed
      (groups[root] = groups[root] || [byId[root]]).push(e);
    });
    Object.keys(groups).forEach(function (rootId) {
      var list = groups[rootId].sort(function (a, b) { return a.pos - b.pos; }).slice(0, 4);
      if (list.length < 2) return;
      var row = document.createElement('div');
      row.className = 'elan-row'; row.setAttribute('data-elan-row', '1');
      main.insertBefore(row, list[0].el);
      var moved = list.map(function (e) {
        var ph = document.createComment('elan-row');
        main.replaceChild(ph, e.el); row.appendChild(e.el);
        return { el: e.el, ph: ph };
      });
      /* what is still in the row goes back where it was; what left it (a card whose section is not there is taken off the page) stays gone, it is not brought back as an empty card */
      rowUndo.push(function () { moved.forEach(function (m) { if (!m.ph.parentNode) return; if (m.el.parentNode === row) m.ph.parentNode.replaceChild(m.el, m.ph); else m.ph.parentNode.removeChild(m.ph); }); if (row.parentNode) row.parentNode.removeChild(row); });
      list.forEach(function (e) {
        rowKeep(e.el);
        e.el.style.transform = '';
        if (e.el.style.getPropertyValue('width')) e.el.style.setProperty('flex', '0 1 auto', 'important');   // a standard size: the row may shrink it a little so the two fit with the fixed gap
        /* ...and the shape the owner chose shrinks with it (owner, 2026-11-29: a 1:1 card beside another on a phone came out 170×340, a tall strip): the height follows the width by the ratio of the size
           he picked instead of staying the pixels he picked at a wider screen. Content taller than that still opens the box (an aspect ratio is a floor, not a clip). */
        var rw = parseFloat(e.el.style.getPropertyValue('width')), rh = parseFloat(e.el.style.getPropertyValue('height'));
        if (rw > 0 && rh > 0) { e.el.style.setProperty('aspect-ratio', rw + ' / ' + rh, 'important'); e.el.style.setProperty('height', 'auto', 'important'); }
      });
    });
    spaceRows();
  }
  var spaceTimer = null;
  function respace() { clearTimeout(spaceTimer); spaceTimer = setTimeout(function () { try { if (design) spaceRows(); Array.prototype.forEach.call(document.querySelectorAll('.elan-pager-dots'), function (d) { if (d.__elanPaint) d.__elanPaint(); }); } catch (_) { /* keep the page usable */ } }, 120); }

  /* A card's own artwork (a picture or a drawing) sits over the card; to show anything else, or to leave the white base, it is hidden.
     style.css gives the card its own !important rules, so only an inline !important wins. */
  function hideArt(el, undo) {
    var art = el.querySelector('.artbg');
    if (!art) return;
    var shown = art.style.display;
    art.style.setProperty('display', 'none', 'important');
    undo.push(function () { art.style.setProperty('display', shown || ''); });
  }

  /* Replace the picture or video of an element: the hero video, a card picture, or a section background. Reversible. */
  function paintMedia(entry, m) {
    if (entry.el && entry.el.classList) entry.el.classList.remove('elan-empty', 'elan-empty-edit', 'elan-plain');   // a banner or a card that gets a picture or video is no longer empty or plain
    if (typeof m === 'string') m = { src: m, kind: ED.isVideoUrl && ED.isVideoUrl(m) ? 'video' : 'image' };
    var el = entry.el, undo = el.__elanMedia = el.__elanMedia || [];
    /* A card of Categories, Occasions or Notes has no built-in picture, so the page draws it as its white base (data-no-media); with a picture or a video it is not that any more. Undo puts the mark back. */
    if (entry.kind === 'card' && el.hasAttribute && el.hasAttribute('data-no-media')) { el.removeAttribute('data-no-media'); undo.push(function () { el.setAttribute('data-no-media', '1'); }); }
    var video = entry.kind === 'hero' ? el.querySelector('#heroVideo, video') : null;
    if (video) {
      var prev = { src: video.getAttribute('src'), poster: video.getAttribute('poster'), display: video.style.display, srcs: Array.prototype.map.call(video.querySelectorAll('source'), function (n) { return [n, n.getAttribute('src')]; }) };
      /* The hero is a white slot; the picture or the video sits on top of it. data-media tells style.css so (it drops the white-slot
         look: the dark overlay and the dark text are only for a hero with nothing behind them to cover). */
      el.setAttribute('data-media', m.kind === 'video' ? 'video' : 'image');
      /* hero-early.js sizes the hero to a hero picture's own proportions (the whole picture shows); a video keeps the plain hero. */
      if (typeof window.ElanHeroFit === 'function') window.ElanHeroFit(m.kind === 'video' ? '' : m.src);
      undo.push(function () {
        if (typeof window.ElanHeroFit === 'function') window.ElanHeroFit('');
        el.removeAttribute('data-media');
        video.style.display = prev.display;
        if (prev.poster !== null) video.setAttribute('poster', prev.poster);
        prev.srcs.forEach(function (p) { p[0].setAttribute('src', p[1]); });
        if (prev.src === null) video.removeAttribute('src'); else video.setAttribute('src', prev.src);
        try { video.load(); var pl = video.play(); if (pl && pl.catch) pl.catch(function () {}); } catch (_) { /* optional */ }
      });
      if (m.kind === 'video') {
        prev.srcs.forEach(function (p) { p[0].setAttribute('src', m.src); });
        video.setAttribute('src', m.src); video.removeAttribute('poster');
        try { video.load(); var p2 = video.play(); if (p2 && p2.catch) p2.catch(function () {}); } catch (_) { /* optional */ }
      } else {
        try { video.pause(); } catch (_) { /* optional */ }
        /* style.css pins the video's display with !important, and a plain inline value loses to that (the old video kept playing over
           the picture). Only an inline !important wins; undo clears it again with `video.style.display = prev.display`.
           The picture itself is drawn by hero-early.js (ElanHeroFit above: class hero-img and --hero-img, the whole picture over a blurred
           copy of itself). Writing it here too, as a cropped background of the hero itself, made a third copy of the same picture that
           only showed at the hero's edges and only after this script had run: one more thing changing while the page opened. A page
           without hero-early.js (none today) still gets the plain background, so the picture is never lost. */
        video.style.setProperty('display', 'none', 'important');
        if (typeof window.ElanHeroFit !== 'function') {
          el.style.setProperty('background-image', 'url("' + m.src + '")', 'important');
          el.style.setProperty('background-size', 'cover', 'important');
          el.style.setProperty('background-position', 'center', 'important');
        }
      }
      return;
    }
    var img = el.tagName === 'IMG' ? el : el.querySelector('.artbg img, img');
    if (img && m.kind === 'video' && img.parentNode) {
      // the card's (or the element's) picture is swapped for the video in the same place; the picture itself stays, hidden, for undo
      var swap = videoNode(m.src), shown = img.style.display;
      swap.className = img.className; swap.style.cssText = 'display:block;width:100%;height:100%;object-fit:fill';
      img.style.display = 'none'; img.parentNode.insertBefore(swap, img.nextSibling);
      undo.push(function () { swap.remove(); img.style.display = shown; });
      playQuietly(swap);
      return;
    }
    if (img && m.kind !== 'video') {
      var old = { src: img.getAttribute('src'), srcset: img.getAttribute('srcset'), loading: img.getAttribute('loading') }, alive = true;
      undo.push(function () {
        alive = false; img.removeAttribute('data-elan-pending');
        img.setAttribute('src', old.src); if (old.srcset === null) img.removeAttribute('srcset'); else img.setAttribute('srcset', old.srcset);
        if (old.loading === null) img.removeAttribute('loading'); else img.setAttribute('loading', old.loading);
      });
      /* An <img> whose src changes keeps drawing the picture it had until the new one has arrived (Safari and Firefox do; Chromium draws nothing). Here the picture it had is the card's
         very first one, which the repaint has just put back under the new address, so after deleting a picture and uploading another the old one showed and the new one came over it
         (owner, 2026-11-23). So when the <img> has a picture on screen, the new one stays hidden until it has loaded. One that is already loaded (a repaint for any other edit) is not
         hidden at all: a separate Image() tells at once whether the browser has it (the card's own <img> says "not complete" for a moment either way, its pictures are loading="lazy").
         An <img> with nothing loaded yet (a card below the fold when the page opens) has nothing to keep drawing, so it is left alone and stays lazy. */
      var hadPicture = img.complete && img.naturalWidth > 0;   // a picture the browser could go on drawing
      img.removeAttribute('srcset'); img.setAttribute('src', m.src);
      if (hadPicture) {
        var probe = new Image(); probe.src = m.src;
        if (probe.complete && probe.naturalWidth > 0) img.setAttribute('loading', 'eager');   // already here: swap at once, nothing to wait for
        else {
          img.setAttribute('data-elan-pending', '1');   // style.css hides it; an attribute, not an inline style, because fitMedia keeps a copy of the style attribute and puts it back on undo
          img.addEventListener('load', function () { if (alive && img.getAttribute('src') === m.src) img.removeAttribute('data-elan-pending'); }, { once: true });
        }
      }
      return;
    }
    if (entry.kind === 'card') hideArt(el, undo);   // the card's drawing would otherwise stay on top of the new picture or video
    if (m.kind === 'video') {
      var v = document.createElement('video');
      v.src = m.src; v.muted = true; v.loop = true; v.autoplay = true; v.setAttribute('playsinline', '');
      v.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:fill;z-index:0;pointer-events:none';
      if (!el.style.position) el.style.position = 'relative';
      el.insertBefore(v, el.firstChild);
      undo.push(function () { v.remove(); });
      try { var p3 = v.play(); if (p3 && p3.catch) p3.catch(function () {}); } catch (_) { /* optional */ }
      return;
    }
    el.__elanMediaPic = true;   // an edit's picture is on this element now: the block's own is not put back over it (restorePicture)
    setBackground(el, m.src, true);
    /* a card or a banner has a frame of its own and the picture is resized to fill it whole (2026-11-21); a section keeps the cover it always had */
    el.style.setProperty('background-size', el.classList.contains('brandc') ? 'contain' : entry.kind === 'card' || entry.kind === 'block' ? '100% 100%' : 'cover', 'important');
    el.style.setProperty('background-position', 'center', 'important');
    el.style.setProperty('background-repeat', 'no-repeat', 'important');
  }

  /* Extra web fonts load only when a saved design really uses one; device and shipped fonts need nothing. */
  var loadedFonts = {};
  function loadFont(name) {
    if (!ED.WEB_FONTS || ED.WEB_FONTS.indexOf(name) === -1 || loadedFonts[name]) return;
    loadedFonts[name] = true;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=' + encodeURIComponent(name).replace(/%20/g, '+') + ':wght@400;700&display=swap';
    document.head.appendChild(l);
  }


  /* ---------- the size of an element, and everything around it ----------
     A width and a height chosen for an element (from the menu or by dragging its corner) are the element's size, whatever the page's own sheet says (an inline !important
     wins over one in a sheet): the hero's height, a card's minimum height and the 900px limit of a block no longer hold it. The page lays everything out again by itself, so the
     elements around it move aside to make room (a strip, a column of sections, a wrapping row): in a grid, an element wider than one cell takes as many cells as it needs
     (span), so the rest of the grid flows around it instead of the element lying over its neighbour. */
  function gridSpan(el, w) {
    var box = el.parentElement, cs;
    if (!box || !(w > 0)) return;
    try { cs = getComputedStyle(box); } catch (_) { return; }
    if (!/grid/.test(cs.display || '')) return;
    var tracks = String(cs.gridTemplateColumns || '').split(/\s+/).map(parseFloat).filter(function (n) { return n > 0; });
    if (!tracks.length) return;
    var gap = parseFloat(cs.columnGap) || 0, span = 1, room = tracks[0];
    while (span < tracks.length && w > room + 1) { room += gap + tracks[span]; span++; }
    el.style.setProperty('grid-column', 'span ' + span);
  }
  function sizeBox(el, w, h) {
    if (w) { el.style.setProperty('width', w + 'px', 'important'); el.style.setProperty('max-width', 'none', 'important'); el.style.setProperty('flex', '0 0 auto', 'important'); }
    if (h) { el.style.setProperty('height', h + 'px', 'important'); el.style.setProperty('min-height', '0', 'important'); el.style.setProperty('max-height', 'none', 'important'); }
    if (w) gridSpan(el, w);
  }

  /* ---------- a picture or a video in a resized element ----------
     Owner, 2026-11-21: the element (its width and height, the ones the page gives it or the ones he chose) is the fixed thing, and its picture or video adapts to it: the picture is resized,
     larger or smaller, to the element's own width and height and fills it whole (object-fit: fill, background-size: 100% 100%). Nothing is cut and no colour or blurred copy is made up
     behind it; a picture whose shape differs from the element's is stretched to it, which is what he asked for (a 9:16 picture in a 4:3 element fills the 4:3). */
  /* ---------- a picture is asked for when it is near the screen (visitors only) ----------
     Owner, 2026-12-20: «تحميل الصور على الكروت تقيل في فتح المتصفح». The saved design has 44 pictures of 2 – 4 MB, and the page asked for ALL of them the moment it opened (the cards' backgrounds
     and warm(), which loaded each one a second time only to learn its size), also those far down the page and in strips nobody had scrolled to: 77 MB on a phone before the first card was
     readable, with the little old default pictures of the cards showing for as long as the big ones took. The picture is the same file, byte for byte; only WHEN it is asked for changes: a
     background picture is written onto its element once the element comes within a screen or so of the window (the way loading="lazy" does it for an <img>), and nothing measures a picture for a
     visitor any more (the sizes are for the editor). The editor, and a browser without IntersectionObserver, keep asking at once, as before. */
  var pictureWatch = null, pictureQueue = [], pictureFlush = false;
  function lazyOn() {
    return !editing && !window.ELAN_EDITOR_PREVIEW && !document.documentElement.classList.contains('elan-editing') && typeof window.IntersectionObserver === 'function';
  }
  /* The pictures this page has already drawn once. A card drawn again (the page is built again when the catalogue arrives, or the design is painted again) asks for the same address, which the browser
     has by now, so it gets its picture at once instead of a white frame until the observer answers: a picture that was on screen must not blink out and back. */
  var shownUrls = {};
  function showPicture(el) {
    var p = el.__elanPic;
    if (!p) return;
    shownUrls[p.url] = 1;
    unwatchInStrip(el);
    delete el.__elanPic; delete el.__elanWatch; el.removeAttribute('data-elan-lazy-bg');
    el.style.setProperty('background-image', 'url("' + p.url + '")', p.important ? 'important' : '');
  }
  /* what is watched for one element: itself, or the strip it slides in when it sits in one (a card just past the strip's edge is not "on screen" for the browser, so the strip is what is
     watched against the window) */
  function watchTarget(el) {
    for (var p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      var ox = getComputedStyle(p).overflowX;
      if (p.classList.contains('elan-car-track') && p.parentNode && p.parentNode.classList && p.parentNode.classList.contains('elan-car-drag')) return p.parentNode;   // a visitor's carousel: the track is moved by a transform and is far off the window half the time (the browser would say it is not on screen), so what is watched is its box, which stays
      if (ox === 'auto' || ox === 'scroll') return p;
    }
    return el;
  }
  /* Once a strip is near the window its cards come one by one, with the strip itself as the frame: the cards on show and the one or two just past each edge (a card that slides in has its
     picture by then), not every card of the strip at once. The owner's strips hold five cards of 2–4 MB each: asking for all of them as the strip came near was the stutter of scrolling down
     the page (owner, 21 Dec 2026). The address is the same and nothing is resized; a card further along asks when the visitor swipes towards it. */
  var STRIP_MARGIN = '0px 420px';
  function openStrip(strip, group) {
    var sio = strip.__elanSIO;
    if (!sio) {
      sio = strip.__elanSIO = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) { if (e.isIntersecting) showPicture(e.target); });
      }, { root: strip, rootMargin: STRIP_MARGIN });
      strip.__elanSN = 0;
    }
    group.forEach(function (el) {
      if (!el.__elanPic) return;
      el.__elanStrip = strip; strip.__elanSN++;
      sio.observe(el);
    });
  }
  function unwatchInStrip(el) {
    var strip = el.__elanStrip;
    if (!strip) return;
    delete el.__elanStrip;
    try { if (strip.__elanSIO) strip.__elanSIO.unobserve(el); } catch (_) { /* optional */ }
    if (strip.__elanSN > 0 && --strip.__elanSN === 0 && strip.__elanSIO) { try { strip.__elanSIO.disconnect(); } catch (_) { /* optional */ } strip.__elanSIO = null; }
  }
  function watchPictures() {
    pictureFlush = false;
    var list = pictureQueue; pictureQueue = [];
    if (!pictureWatch) {
      pictureWatch = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (!e.isIntersecting) return;
          var t = e.target, group = t.__elanPics || [];
          pictureWatch.unobserve(t); t.__elanPics = null;
          var inner = group.filter(function (x) { return x !== t; });
          group.forEach(function (x) { if (x === t) showPicture(x); });   // the element itself
          if (inner.length) openStrip(t, inner);                         // a strip: its cards come one by one
          if (t.__elanOpen) t.__elanOpen();                              // a carousel: its front card and the two each side as well (the loop's copies ask for the originals)
        });
      }, { rootMargin: '900px 700px' });
    }
    list.forEach(function (el) {
      if (!el.__elanPic) return;   // shown or forgotten in the meantime
      var t = watchTarget(el);
      el.__elanWatch = t;
      if (t !== el && t.__elanSIO) { openStrip(t, [el]); return; }   // a card added to a strip that is already open
      (t.__elanPics = t.__elanPics || []).push(el);
      pictureWatch.observe(t);
    });
  }
  function setBackground(el, url, important) {
    if (!lazyOn() || shownUrls[url]) { forgetPicture(el); el.style.setProperty('background-image', 'url("' + url + '")', important ? 'important' : ''); if (!lazyOn()) warm(url); return; }
    forgetPicture(el);
    el.__elanPic = { url: url, important: !!important };
    el.setAttribute('data-elan-lazy-bg', url);   // the element has its picture (findMedia, painted()); it is only not asked for yet
    /* white until it comes: the little default picture a card may carry in the stylesheet is not drawn meanwhile (the owner's «not the old picture again») */
    el.style.setProperty('background-image', 'none', important ? 'important' : '');
    pictureQueue.push(el);
    if (!pictureFlush) { pictureFlush = true; (window.requestAnimationFrame || window.setTimeout)(watchPictures); }
  }
  /* The picture a block was built with (a card or a banner of the owner's, not one an edit of the page puts on an element). The page puts an element's style back to what it was in several places (the rows
     undone and built again, an edit taken off, a size window closed), each from a snapshot of the style attribute taken at some moment, and a picture that is only waiting to be asked for sits in that
     attribute as `background-image: none` (and as the real address once it has come). A snapshot taken in the first state put `none` back over a picture that had come, and the card forgot it had a picture
     to ask for: a white card, for good (owner, 26 Dec 2026: «لاحظت أن صور كروت السكاشن وإعلان العطر لا تظهر»; found on the live design: after the catalogue arrived, pages of a pager kept `none` with no
     picture asked for). So the block's own picture is kept on the element, apart from its style, and put back after every such restore. */
  function blockPicture(el, url) { el.__elanBlockPic = { url: url, important: false }; setBackground(el, url, false); }
  function restorePicture(el) {
    var p = el && el.__elanBlockPic;
    if (!p || el.__elanMediaPic) return;
    setBackground(el, p.url, p.important);   // a picture that has been shown before is written at once, the others wait for the screen again
  }
  function forgetPicture(el) {
    if (!el.__elanPic) return;
    unwatchInStrip(el);
    var t = el.__elanWatch;
    if (t && t.__elanPics) {
      t.__elanPics = t.__elanPics.filter(function (x) { return x !== el; });
      if (!t.__elanPics.length) { try { if (pictureWatch) pictureWatch.unobserve(t); } catch (_) { /* optional */ } t.__elanPics = null; }
    }
    delete el.__elanPic; delete el.__elanWatch; el.removeAttribute('data-elan-lazy-bg');
  }

  var sizeCache = {};
  function loadSize(url, then) {
    try {
      var im = new Image();
      im.onload = function () { if (im.naturalWidth > 0) { sizeCache[url] = { w: im.naturalWidth, h: im.naturalHeight }; if (then) then(sizeCache[url]); } };
      im.src = url;
    } catch (_) { /* optional */ }
  }
  function warm(url) { if (url && lazyOn() === false && sizeCache[url] === undefined) { sizeCache[url] = null; loadSize(url); } }   // a visitor's picture is not measured: that would ask for every picture at once
  function bgUrl(el) {
    var lazy = el.getAttribute && el.getAttribute('data-elan-lazy-bg');
    if (lazy) return lazy;   // chosen, not asked for yet (see setBackground)
    var re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']*))\s*\)/, m = re.exec(el.style.backgroundImage || '');
    /* a card's own picture can also come from the stylesheet (the masterpieces card) */
    if (!m && el.classList && el.classList.contains('card') && !el.classList.contains('pf')) { try { m = re.exec(getComputedStyle(el).backgroundImage || ''); } catch (_) { /* no styles: no picture */ } }
    return m ? (m[1] || m[2] || m[3] || '') : '';
  }
  function visibleMedia(n) { return !!n && n.style.display !== 'none'; }
  /* The picture or video an element shows as its own: { kind: 'img' | 'video' | 'bg', node | url, self }, or null. A section or a block of cards owns none (its cards do). */
  function findMedia(entry) {
    var el = entry.el, kind = entry.kind, i, list, n;
    if (kind === 'hero') {
      n = el.querySelector('#heroVideo, video');
      return n && n.getAttribute('src') && visibleMedia(n) ? { kind: 'video', node: n } : null;   // the hero's picture is drawn whole over its own blurred copy by the stylesheet
    }
    if (['card', 'block', 'image-el', 'section'].indexOf(kind) === -1) return null;
    if (el.classList && el.classList.contains('elan-smart') && !el.classList.contains('elan-smartcard')) return null;   // a strip of perfumes has no picture of its own, a card has
    if (el.tagName === 'IMG' || el.tagName === 'VIDEO') return { kind: el.tagName === 'IMG' ? 'img' : 'video', node: el, self: true };
    if (kind !== 'section') {
      n = kind === 'card' ? el.querySelector('.artbg video, .artbg img') : null;
      if (visibleMedia(n)) return { kind: n.tagName === 'VIDEO' ? 'video' : 'img', node: n };
      list = el.querySelectorAll('video, img');
      for (i = 0; i < list.length; i++) if (visibleMedia(list[i])) return { kind: list[i].tagName === 'VIDEO' ? 'video' : 'img', node: list[i] };
    }
    var url = bgUrl(el);
    return url ? { kind: 'bg', url: url } : null;
  }
  /* The picture's own pixels ({ w, h, video }), or null when there is none or it has not arrived yet. */
  function mediaSize(entry) {
    var f = entry && findMedia(entry), n = f && f.node;
    if (!f) { var hs = entry && entry.kind === 'hero' && typeof window.ElanHeroFit === 'function' && window.ElanHeroFit.size; return hs ? window.ElanHeroFit.size() : null; }
    if (f.kind === 'img') return n.naturalWidth > 0 ? { w: n.naturalWidth, h: n.naturalHeight } : null;
    if (f.kind === 'video') return n.videoWidth > 0 ? { w: n.videoWidth, h: n.videoHeight, video: true } : null;
    var known = sizeCache[f.url]; if (!known) warm(f.url);
    return known || null;
  }
  function whenSized(f, then) {
    var n = f.node, done = function () { var s = f.kind === 'img' ? { w: n.naturalWidth, h: n.naturalHeight } : { w: n.videoWidth, h: n.videoHeight }; if (s.w > 0 && s.h > 0) then(s); };
    if (f.kind === 'bg') { if (sizeCache[f.url]) then(sizeCache[f.url]); else if (lazyOn()) then({ w: 1, h: 1 }); else loadSize(f.url, then); return; }   // a visitor's page does not measure the picture (its size only decides what the editor offers)
    if (f.kind === 'img') { if (n.complete && n.naturalWidth > 0) done(); else n.addEventListener('load', done, { once: true }); return; }
    if (n.readyState >= 1 && n.videoWidth > 0) done(); else n.addEventListener('loadedmetadata', done, { once: true });
  }
  function keepStyle(n, undo) { var was = n.getAttribute('style'); undo.push(function () { if (was === null) n.removeAttribute('style'); else n.setAttribute('style', was); restorePicture(n); }); }
  function fitMedia(entry) {
    var f = findMedia(entry), el = entry.el;
    if (!f || el.__elanFitUndo) return;
    var undo = el.__elanFitUndo = [], token = {}, imp = function (n, k, v) { n.style.setProperty(k, v, 'important'); };
    el.__elanFit = token;
    el.setAttribute('data-elan-fit', '1');
    undo.push(function () { el.removeAttribute('data-elan-fit'); if (el.__elanFit === token) delete el.__elanFit; });
    try { if (getComputedStyle(el).position === 'static') el.style.position = 'relative'; } catch (_) { /* optional */ }
    if (el.classList.contains('elan-image')) imp(el, 'padding', '0');
    /* a card, a banner or a picture on its own has a frame and its picture is resized to fill it whole; the hero and a section keep showing their picture whole (the hero over its blurred copy) */
    /* a brand card is a logo on its white card: the whole logo shows, never stretched (owner, 2026-11-22), so it is not one that fills */
    var fills = !el.classList.contains('brandc') && (entry.kind === 'card' || entry.kind === 'block' || entry.kind === 'image-el');
    if (f.kind === 'bg') {
      keepStyle(el, undo);
      imp(el, 'background-size', fills ? '100% 100%' : 'contain');
      imp(el, 'background-position', 'center');
      imp(el, 'background-repeat', 'no-repeat');
    }
    var n = f.node;
    if (n) {
      keepStyle(n, undo);
      imp(n, 'width', '100%'); imp(n, 'height', '100%'); imp(n, 'max-width', 'none'); imp(n, 'object-fit', fills ? 'fill' : 'contain'); imp(n, 'margin', '0');
      for (var up = n.parentNode; up && up !== el; up = up.parentNode) { keepStyle(up, undo); imp(up, 'width', '100%'); imp(up, 'height', '100%'); }
    }
    whenSized(f, function (nat) {
      if (el.__elanFit !== token || el.isConnected === false) return;
      var r = el.getBoundingClientRect();
      if (r.width <= 0 || !nat.w || !nat.h) return;
      /* a card of «صورة مركزية باسمها أسفلها» writes its name UNDER the picture, outside its own frame: clipping it (what a card the owner gave a size is clipped with, to keep the picture inside its corners)
         made the name vanish on the owner's phone (24 Dec, his three screenshots). Its picture follows the corners by itself (the background clips to the radius, the video inherits it). */
      if (!(el.parentNode && el.parentNode.classList && el.parentNode.classList.contains('elan-car-track'))) imp(el, 'overflow', 'hidden');
      if (n && n.parentNode && n.parentNode !== el) imp(n.parentNode, 'height', '100%');
    });
  }
  /* The same while the corner is being dragged: the size is written straight onto the element, and the picture follows it. */
  function liveSize(entry, w, h) { sizeBox(entry.el, w, h); fitMedia(entry); }
  function endLive(el) { var u = el && el.__elanFitUndo; if (!u) return; delete el.__elanFitUndo; u.forEach(function (f) { try { f(); } catch (_) { /* keep going */ } }); }

  /* The bottom margin that leaves `dy` more room under a title than it has now. Margins that meet collapse (two positive ones count as the larger, a negative one is added), so adding dy to
     the margin is not enough when the arrow under the title has a margin of its own: lowering a title by 25px moved its arrow by only 15. A parent that lays its children out as a flex or a
     grid does not collapse anything, and there the margin simply grows by dy. */
  function titleRoomBelow(el, dy) {
    var mb = parseFloat(getComputedStyle(el).marginBottom) || 0, parent = el.parentNode, next = el.nextElementSibling;
    if (!parent || !/^(block|flow-root|list-item)$/.test(getComputedStyle(parent).display)) return mb + dy;
    while (next && getComputedStyle(next).display === 'none') next = next.nextElementSibling;   // an element that is not drawn has no margin
    var mt = next ? parseFloat(getComputedStyle(next).marginTop) || 0 : 0;
    var was = (mb >= 0 && mt >= 0) ? Math.max(mb, mt) : (mb < 0 && mt < 0) ? Math.min(mb, mt) : mb + mt, target = was + dy;
    if (mt >= 0) return target >= mt ? target : target - mt;
    return target >= mt ? target - mt : target;
  }

  function paint(entry, ed) {
    var el = entry.el, st = ed.style || {};
    el.__elanBase = el.getAttribute('style') || '';
    el.setAttribute('data-elan-edited', '1');
    if (ed.hidden || ed.archived) {
      if (entry.kind === 'hero') return;   // the hero is the page's white base: deleting it only removes what sat on top of it
      el.style.setProperty('display', 'none', 'important');
      if (entry.kind === 'top-bar') { document.body.classList.add('elan-no-bar'); el.__elanBar = true; }
      return;
    }
    if ((ed.dx || ed.dy) && !ed.beside) {
      el.style.transform = 'translate(' + (ed.dx || 0) + 'px,' + (ed.dy || 0) + 'px)';
      if (!el.style.position && getComputedStyle(el).position === 'static') el.style.position = 'relative';
      el.style.zIndex = '3';
      /* A section's title takes what is under it along (owner, 2026-11-24: the Masterpieces title was lifted and its arrow and picture stayed where they were, 60px away, and the arrow cannot
         be picked in the editor): the room under the title moves by the same amount, so the arrow, the cards and the next section follow it and every gap stays what it was. */
      if (entry.kind === 'title' && ed.dy) el.style.marginBottom = titleRoomBelow(el, ed.dy) + 'px';
      if (entry.kind === 'card' && el.closest('.strip')) el.__elanOff = { dx: ed.dx || 0, dy: ed.dy || 0 };   // limited to the strip once every size is painted (fitStripCards)
    }
    if (ed.w || ed.h) sizeBox(el, ed.w, ed.h);
    /* Apply text formatting to the actual text node. The hero magic label is a
       wrapper around h2, so styling only the wrapper is overridden by storefront CSS. */
    var visual = textTarget(entry) || el;
    /* The text sits inside a wrapper (the label of «سحر الخليج بين يديك», a card's name...): what is written on it is undone with the paint, like what is written on the wrapper. */
    if (visual !== el) el.__elanVis = { node: visual, base: visual.getAttribute('style') };
    /* Everything the owner chooses for a text is written with !important: the page's own sheet fixes the size, weight and colour of some texts with !important (on a phone the size of
       «سحر الخليج بين يديك» is fixed at 22px, the title has text-shadow:none), and a choice made in the editor has to win over it (owner, 2026-11-22: its size did not change). */
    function tp(node, prop, value) { node.style.setProperty(prop, value, 'important'); }
    if (st.color) tp(visual, 'color', st.color);
    if (st.background) tp(visual, 'background-color', st.background);
    if (st.media) paintMedia(entry, st.media);
    if (st.fontSize) tp(visual, 'font-size', st.fontSize + 'px');
    if (st.weight) tp(visual, 'font-weight', String(st.weight));
    if (st.radius !== undefined) el.style.borderRadius = st.radius + 'px';
    if (st.align) tp(visual, 'text-align', ({ start: 'start', end: 'end', center: 'center', left: 'left', right: 'right' })[st.align] || 'center');
    if (st.fontFamily) { loadFont(st.fontFamily); tp(visual, 'font-family', st.fontFamily === 'system-ui' ? 'system-ui, sans-serif' : '"' + st.fontFamily + '", sans-serif'); }
    /* The effects (soft, gold, deep) are drawn on the text itself when it is the label of a title that sets its own colour and shadow (hero-text); everywhere else on the element as before. */
    var fx = entry.kind === 'hero-text' ? visual : el;
    if (st.effect === 'soft') { tp(fx, 'text-shadow', '0 1px 0 #fff,0 3px 4px rgba(0,0,0,.22)'); tp(fx, 'box-shadow', '0 7px 18px rgba(0,0,0,.14)'); }
    if (st.effect === 'gold') { tp(fx, 'color', st.color || '#ae852e'); tp(fx, 'text-shadow', '0 1px 0 #fceab1,0 2px 0 #77541e,0 4px 6px rgba(80,52,0,.3)'); tp(fx, 'box-shadow', '0 2px 0 #d6bc79,0 9px 22px rgba(101,72,18,.22)'); }
    /* the metallic gold of the word «Élan» (the menu page, style-3.css `.logo b.gold`): light at the top of the letters, dark at the foot, a sharp horizon in the middle and a one-pixel edge. Painted on the letters, so the colour is the gradient's. */
    if (st.effect === 'logo') { tp(fx, 'color', 'transparent'); tp(fx, '-webkit-text-fill-color', 'transparent'); tp(fx, 'background-image', 'linear-gradient(180deg,#e9c46a 0%,#c8962a 48%,#8a5e0c 52%,#b8861b 100%)'); tp(fx, '-webkit-background-clip', 'text'); tp(fx, 'background-clip', 'text'); tp(fx, 'text-shadow', 'none'); tp(fx, 'filter', 'drop-shadow(0 1px 0 rgba(90,55,0,.35))'); }
    if (st.effect === 'deep') { tp(fx, 'text-shadow', '1px 1px 0 rgba(255,255,255,.6),2px 3px 3px rgba(0,0,0,.3)'); tp(fx, 'box-shadow', '0 4px 0 rgba(0,0,0,.13),0 14px 26px rgba(0,0,0,.2)'); }
    if (st.opacity !== undefined) el.style.opacity = String(st.opacity);
    if (entry.kind === 'top-bar') paintBar(el, ed, st);
    if (ed.media && ed.media.src) paintMedia(entry, ed.media);
    if (ed.noMedia && entry.kind === 'card' && !st.media && !(ed.media && ed.media.src)) {
      /* the card's own picture was deleted in the editor: the card is its white base until a picture or a video is added */
      el.__elanMedia = el.__elanMedia || [];
      var markedBefore = el.hasAttribute('data-no-media');   // the page may have drawn the card as its white base already; undo leaves it as it found it
      hideArt(el, el.__elanMedia); el.setAttribute('data-no-media', '1');
      el.__elanMedia.push(function () { if (!markedBefore) el.removeAttribute('data-no-media'); });
    }
    if (ed.text) {
      var node = textTarget(entry), t = ed.text[lang()] || ed.text.ar || ed.text.en;
      if (node && t) { el.__elanText = { node: node, value: node.textContent, children: Array.prototype.slice.call(node.childNodes) }; node.textContent = entry.kind === 'top-bar' ? barText(t) : t; }
    }
    if (ed.w || ed.h) fitMedia(entry);
  }

  function mergeEdit(base, over) {
    if (!over) return base;
    return Object.assign({}, base || {}, over, { style: Object.assign({}, base && base.style, over.style) });
  }

  /* Free-form edits for the current screen size. Idempotent: always undo the last paint first. */
  function applyEdits() {
    /* While an inner page is shown the home page is hidden and is left exactly as it is (what it was painted with, its rows and the fixed gaps between its sections). buildRows does nothing
       while the page is inner, so undoing them here (as every inner page used to) had no way of putting them back: the home page returns from the trail's «الرئيسية», the menu or the logo
       with only the `inner` class removed, and its sections came back closer together than the owner left them (a 52px gap lost on three sections) once his design had rows of its own,
       so the card the visitor had pressed sat somewhere else in the window. What the page's header and footer carry is painted again as before. */
    var inner = document.body.classList.contains('inner'), mainEl = document.getElementById('main'), hold = inner && !!design, held = [], fresh = [];
    /* A page painted again while an inner page is open (the catalogue finishing its load, say) has had its groups and rows undone by apply(), and what it leaves is every card one under the other: the home
       page comes back from the trail's «الرئيسية» as it was painted just now, not as it was before (owner, 2026-12-12: the four sections and the perfume ads «فرطت» and stood one behind the other).
       So a page that apply() has just wiped is built again here, structure only (the spacing between rows needs the page on screen and is set the moment it comes back, see watchInner). */
    var rebuild = !inner || homeWiped; homeWiped = false;
    if (inner && rebuild && design && (design.groups || design.edits)) needSpace = true;
    if (!hold) unrows();
    touched.forEach(function (el) { if (hold && mainEl && mainEl.contains(el)) held.push(el); else unpaint(el); });
    touched = held;
    if (!design) return;
    var beside = {}, managed = {};
    if (design.edits || design.pages) {
      var dev = ED.deviceOf(window.innerWidth);
      var key = pageKey(), pg = design.pages && design.pages[key], view = document.getElementById('view');
      var dpg = design.pages && design.pages[ED.defaultKeyOf(key)];
      elements().forEach(function (entry) {
        if (hold && held.indexOf(entry.el) !== -1) return;   // painted at home and still is
        var ed = ED.editFor(design, dev, entry.id), inView = !!(view && view.contains(entry.el));
        /* the page's own edits win over the default page's, which win over the site-wide ones */
        if (dpg && inView && entry.did) ed = mergeEdit(ed, ED.editFor(dpg, dev, entry.did));
        if (pg && inView) ed = mergeEdit(ed, ED.editFor(pg, dev, entry.id));
        if (!ed) return;
        if (!inView && !ed.hidden && !ed.archived) { if (ed.beside) beside[entry.id] = ed.beside; if (ed.beside || ed.w || ed.h) managed[entry.id] = true; }
        paint(entry, ed);
        touched.push(entry.el); fresh.push(entry.el);
      });
      fitStripCards(fresh);
    }
    try { buildGroups(rebuild); } catch (e) { /* groups are optional: the cards stay one under the other */ }
    try { fitBrandCards(); } catch (e) { /* the cards keep the size the stylesheet gives them */ }
    try { buildRows(beside, managed, rebuild); } catch (e) { /* rows are optional: the page stays as the edits left it */ }
  }

  /* «سحر الخليج بين يديك» (#intro) sits right after the brands section (owner, 2026-12-05); it is not one of the built-in sections, so putting the sections in the design's order leaves it where
     it was and, because each section is moved to the end in turn, in front of all of them: it is put back after the brands every time the order has been written. */
  function placeIntro() {
    var intro = window.ELAN_INTRO || document.getElementById('intro'), brands = document.getElementById('brands');
    if (intro && brands && brands.parentNode && brands.nextSibling !== intro) brands.parentNode.insertBefore(intro, brands.nextSibling);
  }
  function apply() {
    var main = document.getElementById('main');
    if (!main || !design) return;
    unrows(); homeWiped = true;
    if (ED.isEmpty(design)) { placeIntro(); applyEdits(); loopStrips(); return; }

    // Idempotent: drop what we added before, then re-apply on the freshly rendered page.
    Array.prototype.slice.call(main.querySelectorAll('[data-elan-custom]')).forEach(function (n) { n.remove(); });

    var nodes = {};
    var present = [];
    Array.prototype.slice.call(main.children).forEach(function (c) {
      if (c.tagName === 'SECTION' && c.id && ED.BUILTIN.indexOf(c.id) !== -1) { nodes[c.id] = c; present.push(c.id); }
    });

    var plan = ED.plan(design, present, lang());

    plan.hide.forEach(function (id) {
      nodes[id].setAttribute('data-elan-hidden', '1');
      if (editing) nodes[id].style.opacity = '.4'; else nodes[id].style.display = 'none';
    });
    Object.keys(plan.titles).forEach(function (id) {
      var h = nodes[id].querySelector('h3');
      if (h) h.textContent = plan.titles[id];
    });
    plan.blocks.forEach(function (b) { nodes[b.id] = buildBlock(b); });

    // Only touch the order when the design asks for it or adds blocks.
    plan.order.forEach(function (id) { if (nodes[id]) main.appendChild(nodes[id]); });
    placeIntro();
    applyCardOrder(); // the cards the owner dropped between others, in the order he dropped them
    applyEdits(); // free-form edits from the visual editor, for the current screen size
  }


  // Inner pages (brands, stores, categories, occasions, notes, collections): blocks go at the top or bottom of #view.
  function pageKey() {
    if (!document.body.classList.contains('inner')) return 'home';
    try {
      var x = P[P.length - 1];
      if (!x) return null;
      if (x.k === 'sec') return 'sec:' + x.id;
      if (x.k === 'col') return 'col:' + x.id + ':' + x.i;
      if (x.k === 'prod') return 'prod:' + x.sid;
      if (x.k === 'brand') return 'brand:' + x.n;
      if (x.k === 'store') return 'store:' + x.n;
    } catch (e) { /* no page stack yet */ }
    return null;
  }

  function applyPage() {
    var V = document.getElementById('view');
    if (!V || !design) return;
    Array.prototype.slice.call(V.querySelectorAll('[data-elan-custom]')).forEach(function (n) { n.remove(); });
    var key = pageKey(), pg = design.pages && key && design.pages[key], dpg = design.pages && key && design.pages[ED.defaultKeyOf(key)];
    if (!pg && !dpg) return;
    var all = ((dpg && dpg.blocks) || []).concat((pg && pg.blocks) || []);
    var top = all.filter(function (b) { return b.slot !== 'bottom'; });
    var bottom = all.filter(function (b) { return b.slot === 'bottom'; });
    var h = V.querySelector('h3') || V.querySelector('.bc'), ref = h || null;
    top.forEach(function (b) {
      var n = buildBlock(b);
      if (ref) { ref.parentNode.insertBefore(n, ref.nextSibling); ref = n; } else { V.insertBefore(n, V.firstChild); ref = n; }
    });
    bottom.forEach(function (b) { V.appendChild(buildBlock(b)); });
  }

  /* An element that opens another page when a visitor clicks it (cards, lists): its go-target, or null. */
  function goTargetOf(el) {
    var n = el && el.closest ? el.closest('[data-go]') : null;
    return n ? n.getAttribute('data-go') : null;
  }

  /* Automatic displacement saved by the editor: the cards of one container in the order the owner dropped them.
     Cards a saved list does not know about (a new product, say) keep their natural order after the listed ones.
     Cards swap places with each other, so buttons or other things that sit between them stay where they are. */
  function sortCards(root, ids, byDefaultId) {
    var cards = elements().filter(function (e) { return e.kind === 'card' && root.contains(e.el); });
    var idOf = function (e) { return byDefaultId ? e.did : e.id; };
    var groups = [];
    cards.forEach(function (e) {
      var parent = e.el.parentNode, g = groups.filter(function (x) { return x.parent === parent; })[0];
      if (!g) groups.push(g = { parent: parent, cards: [] });
      g.cards.push(e.el);
    });
    groups.forEach(function (g) {
      var rank = function (el) { var e = cards.filter(function (c) { return c.el === el; })[0], i = e ? ids.indexOf(idOf(e)) : -1; return i === -1 ? 1e6 : i; };
      var natural = Array.prototype.filter.call(g.parent.children, function (c) { return g.cards.indexOf(c) !== -1; });
      var wanted = natural.map(function (el, i) { return { el: el, i: i, r: rank(el) }; })
        .sort(function (a, b) { return a.r - b.r || a.i - b.i; }).map(function (x) { return x.el; });
      if (wanted.every(function (el, i) { return el === natural[i]; })) return;
      var slots = natural.map(function (el) { var m = document.createComment(''); g.parent.insertBefore(m, el); return m; });
      wanted.forEach(function (el, i) { g.parent.replaceChild(el, slots[i]); });
    });
  }
  function applyCardOrder() {
    if (!design) return;
    var inner = document.body.classList.contains('inner'), view = document.getElementById('view');
    if (!inner) {
      var map = design.cardOrder || {};
      Object.keys(map).forEach(function (key) {
        var section = document.getElementById(key);
        if (section && section.tagName === 'SECTION' && section.parentNode && section.parentNode.id === 'main') sortCards(section, map[key]);
      });
    } else if (view) {
      var pgKey = pageKey(), pg = design.pages && design.pages[pgKey], dpg = design.pages && design.pages[ED.defaultKeyOf(pgKey)];
      /* the page's own order replaces the default one; without it the default order (in default ids) applies */
      if (pg && pg.cardOrder && pg.cardOrder.view) sortCards(view, pg.cardOrder.view);
      else if (dpg && dpg.cardOrder && dpg.cardOrder.view) sortCards(view, dpg.cardOrder.view, true);
    }
  }

  function wrapView() {
    var orig = window.view;
    if (typeof orig !== 'function' || orig.__elanDesign) return;
    var wrapped = function () {
      var r = orig.apply(this, arguments);
      try { applyPage(); applyCardOrder(); applyEdits(); } catch (e) { console.error('design layer', e); }
      return r;
    };
    wrapped.__elanDesign = true;
    window.view = wrapped;
  }

  function waitFor(test, cb, timeoutMs) {
    var t0 = Date.now();
    (function tick() {
      if (test()) return cb();
      if (Date.now() - t0 > timeoutMs) return;
      setTimeout(tick, 60);
    })();
  }

  function wrapRender() {
    var orig = window.render;
    if (typeof orig !== 'function' || orig.__elanDesign) return;
    var wrapped = function () {
      var r = orig.apply(this, arguments);
      try { apply(); } catch (e) { console.error('design layer', e); }
      return r;
    };
    wrapped.__elanDesign = true;
    window.render = wrapped;
  }

  function start(json) {
    var n = ED.normalize(json, { strict: false });
    if (!n.ok || ED.isEmpty(n.design)) { artReady(); return; } // nothing to do: page stays untouched
    design = n.design;
    ensureStyle(); watchInner();
    if (typeof D === 'object' && D) ED.applyTexts(D, design);
    wrapRender(); wrapView();
    if (typeof window.render === 'function') window.render();
    if (document.body.classList.contains('inner') && typeof window.view === 'function') window.view();
    loopStrips();
    artReady();
  }
  /* the cards' built-in pictures may be drawn now (hero-early.js holds them back until the saved design is painted) */
  function artReady() { try { if (typeof window.ElanArtReady === 'function') window.ElanArtReady(); } catch (e) { /* optional */ } }

  // Used only by the editor's edit mode: swap in a draft design and redraw. Customers never call this.
  function set(json, opts) {
    var n = ED.normalize(json, { strict: false });
    if (!n.ok) return false;
    editing = !!(opts && opts.editing);
    design = n.design;
    ensureStyle(); watchInner();
    if (typeof D === 'object' && D) ED.applyTexts(D, design);
    wrapRender(); wrapView();
    if (typeof window.render === 'function') window.render();
    if (document.body.classList.contains('inner') && typeof window.view === 'function') window.view();
    return true;
  }

  window.ElanDesignLayer = { loopStrips: loopStrips, smartReport: smartReport, sectionPage: sectionPage, forgetSection: forgetSection, topNodes: topNodes, airOf: airOf, gapY: gapY, apply: apply, set: set, pageKey: pageKey, defaultKey: function () { var k = pageKey(); return k ? ED.defaultKeyOf(k) : null; }, current: function () { return design; }, applyEdits: applyEdits, elements: elements, textTarget: textTarget, goTargetOf: goTargetOf, mediaSize: mediaSize, liveSize: liveSize, endLive: function (entry) { endLive(entry && entry.el); } };

  // A different screen size means a different set of free-form edits.
  window.addEventListener('resize', function () {
    respace();
    if (!design || (!design.edits && !design.pages)) return;
    var d = ED.deviceOf(window.innerWidth);
    if (d !== lastDevice) { lastDevice = d; try { applyEdits(); } catch (e) { /* keep the page usable */ } }
  });
  lastDevice = ED.deviceOf(window.innerWidth);

  /* hero-early.js (in the page head) has usually asked for the design file already: take its answer instead of fetching it again. */
  (window.__elanDesignJson || fetch('/design/home.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }))
    .then(function (json) {
      if (!json) { artReady(); return; }
      waitFor(function () { return typeof window.render === 'function' && document.getElementById('main'); },
        function () { start(json); }, 15000);
    })
    .catch(function () { artReady(); /* design is optional */ });
})();
