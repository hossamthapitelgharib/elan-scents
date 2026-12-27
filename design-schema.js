/* Élan Scents — design file schema (design/home.json).
   One source of truth used by the storefront layer (browser) and the editor API (Node).
   The design file only ever holds layout/text/media references. It never holds prices, stock or customer data. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ElanDesign = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = 1;
  var BUILTIN = ['brands', 'offers', 'new', 'cats', 'master', 'occ', 'notes', 'soon', 'stores'];
  var TEXT_KEYS = ['magic', 'view', 'explore', 'contactT', 'send'];
  var TYPES = ['text', 'banner', 'image', 'smart'];
  var PERFUMES_LAYOUTS = ['row', 'rows', 'strip', 'glass'], PERFUMES_PER_MAX = 20;
  var SIZES = ['sm', 'md', 'lg', 'xl'];
  var ALIGNS = ['start', 'center', 'end'];
  var LIMITS = { bytes: 200000, blocks: 60, order: 100, text: 600, title: 160, url: 500 };
  var MEDIA_PREFIXES = [
    '/assets/',
    'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/',
    '/media/'
  ];
  var PAGE_KEY_RE = /^(?:sec:(?:brands|stores|cats|occ|notes|all|offers|new|master|soon)|col:(?:cats|occ|notes):\d{1,3}|brand:[^|"'<>\\\u0000-\u001F]{1,80}|store:[^|"'<>\\\u0000-\u001F]{1,80}|prod:(?:\*|[a-zA-Z0-9_-]{1,80}))$/;
  var MAX_PAGES = 40;
  /* A default page (`prod:*`, `brand:*`, `store:*`) is the design every page of that kind starts from; a page of its own overrides it. */
  var DEFAULT_KEY_RE = /^(brand|store|prod):(.+)$/;
  function defaultKeyOf(key) { var m = typeof key === 'string' ? DEFAULT_KEY_RE.exec(key) : null; return m && m[2] !== '*' ? m[1] + ':*' : null; }
  function isDefaultKey(key) { return typeof key === 'string' && /^(?:brand|store|prod):\*$/.test(key); }
  var REF_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/;
  var BLOCK_ID_RE = /^x-[a-z0-9_-]{1,36}$/;
  /* A group of cards made together («إنشاء سيكشن» / «إنشاء كارت عطر» with more than one card, owner 2026-11-30): its cards stay separate blocks (each with its own picture, its own size, its own place in
     `order`) and name the group in `group`; the layout (a grid of `rows` rows, or one strip) and the shape all of them take unless one is resized on its own live once in `groups`. */
  var GROUP_ID_RE = /^g-[a-z0-9_-]{1,36}$/;
  /* grid, strip and pager are the first three ways; focus, hero and center are the carousels the owner chose on 15 Dec 2026 from the screenshots of a reference site: «كاروسيل التركيز بجوانب مضبّبة»
     (Blurred-Edge Focus Carousel), «كاروسيل الكارت البطل» (Hero Card Carousel) and «صورة مركزية باسمها أسفلها» (Centered Picture with Caption). */
  var GROUP_MODES = ['grid', 'strip', 'pager', 'focus', 'hero', 'center'];
  var GROUP_LIMITS = { cards: 12, rows: 12, ratio: 64 };
  var COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
  var HREF_RE = /^(?:\/(?!\/)|#|https:\/\/)[^\s"'<>\\]*$/;
  var LANGS = ['ar', 'en'];
  /* Free-form edits made in the visual editor. Optional, so older files and older readers keep working.
     Buckets: "all" applies everywhere, then the bucket for the current screen size overrides it. */
  var DEVICES = ['all', 'desktop', 'tablet', 'mobile'];
  var EDIT_ID_RE = /^[a-z0-9:_-]{1,60}$/;
  var WEIGHTS = [400, 500, 600, 700];
  /* Device fonts, the fonts the site already ships, and the extra Arabic/English families the editor offers. */
  var DEVICE_FONTS = ['Tahoma', 'Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Trebuchet MS', 'Courier New', 'system-ui'];
  var LOCAL_FONTS = ['El Messiri', 'IBM Plex Sans Arabic', 'Playfair Display'];
  var WEB_FONTS = ['Cairo', 'Tajawal', 'Almarai', 'Amiri', 'Changa', 'Noto Kufi Arabic', 'Noto Naskh Arabic', 'Noto Sans Arabic', 'Reem Kufi', 'Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Cormorant Garamond', 'Libre Baskerville', 'Merriweather'];
  var FONTS = DEVICE_FONTS.concat(LOCAL_FONTS, WEB_FONTS);
  var EFFECTS = ['none', 'soft', 'gold', 'deep', 'logo'];   // 'logo' = the metallic gold of the word «Élan» in the menu page (owner, 23 Dec 2026)
  var EDIT_LIMITS = { ids: 400, offset: 4000, size: 4000, minSize: 16, font: [8, 120], radius: 80 };
  var BREAKPOINTS = { mobile: 640, tablet: 1024 };
  /* Order of the cards inside one container (a home section, or the open inner page as "view"): the automatic displacement
     the editor does when a card is dropped between others. Ids are the same element ids that edits use. */
  var CONTAINER_RE = /^[a-z][a-z0-9_-]{0,39}$/;
  var CARD_ORDER_LIMITS = { containers: 20, cards: 100 };
  /* The owner's own sizes, kept next to the standard ones in the editor's size chooser (the standard list lives in editor/editor-geometry.js).
     They travel with the design file so they follow the owner to every device; the storefront never reads them. The smallest size is the one the editor
     itself accepts for an element (ElanEditorGeometry.MIN_WIDTH/MIN_HEIGHT). */

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function str(v, max) {
    if (typeof v !== 'string') return '';
    return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
  }

  function loc(v, max) {
    var out = {};
    if (!isObj(v)) return out;
    LANGS.forEach(function (l) {
      var s = str(v[l], max);
      if (s) out[l] = s;
    });
    return out;
  }

  /* A picture or a video the page may show: a file of ours (/assets/), one in the site-media storage bucket, or one our own Worker serves from its media bucket (/media/, the picture's home since 2026-12-19). The type is
     decided by the extension, and only those listed: nothing from another host, no traversal, no scripts. */
  function fileUrl(v, ext) {
    if (typeof v !== 'string' || v.length > LIMITS.url || /[\u0000-\u0020\u007f"'<>\\]/.test(v) || v.indexOf('..') !== -1) return '';
    try { var decoded = decodeURIComponent(v.split(/[?#]/)[0]); if (decoded.indexOf('..') !== -1 || /[\u0000-\u0020\u007f"'<>\\]/.test(decoded)) return ''; } catch (_) { return ''; }
    if (!ext.test(v)) return '';
    for (var i = 0; i < MEDIA_PREFIXES.length; i++) if (v.indexOf(MEDIA_PREFIXES[i]) === 0 && v.length > MEDIA_PREFIXES[i].length) return v;
    return '';
  }
  var IMAGE_EXT = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i, VIDEO_EXT = /\.(?:mp4|webm)(?:[?#]|$)/i;
  function mediaUrl(v) { return fileUrl(v, IMAGE_EXT); }
  function videoUrl(v) { return fileUrl(v, VIDEO_EXT); }
  function anyMediaUrl(v) { return mediaUrl(v) || videoUrl(v); }
  function isVideoUrl(v) { return typeof v === 'string' && VIDEO_EXT.test(v); }

  function hrefUrl(v) {
    if (typeof v !== 'string' || v.length > LIMITS.url) return '';
    return HREF_RE.test(v) ? v : '';
  }

  function oneOf(v, list, dflt) { return list.indexOf(v) !== -1 ? v : dflt; }

  function blockOf(raw, errors, idx) {
    var where = 'blocks[' + idx + ']';
    if (!isObj(raw)) { errors.push(where + ': not an object'); return null; }
    var id = typeof raw.id === 'string' ? raw.id : '';
    if (!BLOCK_ID_RE.test(id)) { errors.push(where + ': invalid id'); return null; }
    var type = raw.type;
    if (TYPES.indexOf(type) === -1) { errors.push(where + ': invalid type'); return null; }
    var b = { id: id, type: type };
    var style = {};
    var rs = isObj(raw.style) ? raw.style : {};
    style.align = oneOf(rs.align, ALIGNS, 'center');
    style.size = oneOf(rs.size, SIZES, 'md');
    if (typeof rs.color === 'string') {
      if (COLOR_RE.test(rs.color)) style.color = rs.color; else errors.push(where + ': invalid color');
    }
    if (typeof rs.background === 'string') {
      if (COLOR_RE.test(rs.background)) style.background = rs.background; else errors.push(where + ': invalid background');
    }
    b.style = style;
    if (type === 'text') {
      b.text = loc(raw.text, LIMITS.text);
      if (!b.text.ar && !b.text.en) { errors.push(where + ': empty text'); return null; }
      if (raw.float === true) b.float = true;  // a free text laid over the page: it takes no room in the flow, so nothing is displaced
    } else if (type === 'banner') {
      b.title = loc(raw.title, LIMITS.title);
      b.subtitle = loc(raw.subtitle, LIMITS.text);
      if (raw.image !== undefined && raw.image !== '') {
        var img = mediaUrl(raw.image);
        if (img) b.image = img; else errors.push(where + ': image not allowed');
      }
      if (raw.video !== undefined && raw.video !== '') {
        var vid = videoUrl(raw.video);
        if (vid) b.video = vid; else errors.push(where + ': video not allowed');
      }
      if (raw.href !== undefined && raw.href !== '') {
        var h = hrefUrl(raw.href);
        if (h) b.href = h; else errors.push(where + ': link not allowed');
      }
    } else if (type === 'smart') {
      if (typeof raw.ref !== 'string' || !REF_RE.test(raw.ref)) { errors.push(where + ': invalid section reference'); return null; }
      b.ref = raw.ref;
      /* «إنشاء سيكشن» and «إنشاء كارت عطر» make a CARD (owner, 2026-11-28), not a strip of perfumes dropped on the page: the card of a section opens the page of its perfumes, the card of a
         perfume opens that perfume's page, and the owner puts a picture or a video on it (a banner's own fields) and chooses its size. The other smart blocks (store, occasion, note) stay what they were. */
      if (raw.kind === 'section' || raw.kind === 'perfume') {
        b.kind = raw.kind;
        if (raw.image !== undefined && raw.image !== '') {
          var cimg = mediaUrl(raw.image);
          if (cimg) b.image = cimg; else errors.push(where + ': image not allowed');
        }
        if (raw.video !== undefined && raw.video !== '') {
          var cvid = videoUrl(raw.video);
          if (cvid) b.video = cvid; else errors.push(where + ': video not allowed');
        }
        if (raw.group !== undefined) {
          if (typeof raw.group === 'string' && GROUP_ID_RE.test(raw.group)) b.group = raw.group; else errors.push(where + ': invalid group');
        }
      } else if (raw.kind === 'perfumes') {
        /* «إنشاء كارت عطر» (owner, 2026-12-05): the perfumes the owner picked, drawn as the platform's own perfume cards (picture, price, cart, favourites; a click opens the perfume's page), in one row, in rows
           with a number of cards in each, or in a horizontal strip with a number of cards showing; `per` is that number (cards per row, or cards showing in the strip), unused by the single row. */
        b.kind = 'perfumes';
        b.layout = PERFUMES_LAYOUTS.indexOf(raw.layout) !== -1 ? raw.layout : 'rows';
        if (raw.layout !== undefined && PERFUMES_LAYOUTS.indexOf(raw.layout) === -1) errors.push(where + ': invalid layout');
        var per = raw.per === undefined ? 2 : intIn(raw.per, 1, PERFUMES_PER_MAX);
        if (per === null) errors.push(where + ': invalid cards per row'); else b.per = per;
        /* «بطاقات زجاجية على خلفية صورة» (`glass`, owner 2026-12-15): the strip's cards over a picture or a video the owner puts behind them (a banner's own fields); ignored by the other layouts */
        if (raw.image !== undefined && raw.image !== '') {
          var pimg = mediaUrl(raw.image);
          if (pimg) b.image = pimg; else errors.push(where + ': image not allowed');
        }
        if (raw.video !== undefined && raw.video !== '') {
          var pvid = videoUrl(raw.video);
          if (pvid) b.video = pvid; else errors.push(where + ': video not allowed');
        }
        /* a title of the owner's over the photo of the glass cards (27 Dec 2026, from his screenshots: «4 عطور بسعر 1»), a banner's own `{ ar, en }`; only the glass layout has a photo to put it on */
        if (b.layout === 'glass' && raw.title !== undefined) { var gtitle = loc(raw.title, LIMITS.title); if (gtitle.ar || gtitle.en) b.title = gtitle; }
        if (raw.group !== undefined) errors.push(where + ': a perfumes card cannot be in a group');
      } else if (raw.group !== undefined) errors.push(where + ': only a section or perfume card can be in a group');
    } else {
      var src = anyMediaUrl(raw.src);   // an image block shows a picture or a video
      if (!src) { errors.push(where + ': image src not allowed'); return null; }
      b.src = src;
      b.alt = loc(raw.alt, LIMITS.title);
      if (raw.href !== undefined && raw.href !== '') {
        var h2 = hrefUrl(raw.href);
        if (h2) b.href = h2; else errors.push(where + ': link not allowed');
      }
    }
    return b;
  }

  function intIn(v, min, max) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    var n = Math.round(v);
    return n < min || n > max ? null : n;
  }

  function editOf(raw, errors, where) {
    var out = {};
    if (!isObj(raw)) { errors.push(where + ': not an object'); return null; }
    Object.keys(raw).forEach(function (k) {
      var v = raw[k], n;
      if (k === 'dx' || k === 'dy') {
        n = intIn(v, -EDIT_LIMITS.offset, EDIT_LIMITS.offset);
        if (n === null) errors.push(where + '.' + k + ': out of range'); else if (n !== 0) out[k] = n;
      } else if (k === 'w' || k === 'h') {
        n = intIn(v, EDIT_LIMITS.minSize, EDIT_LIMITS.size);
        if (n === null) errors.push(where + '.' + k + ': out of range'); else out[k] = n;
      } else if (k === 'beside') {
        /* Placed in the same row as another element of the page (the one named here), right after it: the row keeps the platform's fixed gaps (design-layer.js, rows). */
        if (typeof v === 'string' && EDIT_ID_RE.test(v)) out.beside = v; else errors.push(where + '.beside: invalid');
      } else if (k === 'hidden') {
        if (v === true) out.hidden = true; else if (v !== false) errors.push(where + '.hidden: invalid');
      } else if (k === 'archived') {
        if (v === true) out.archived = true; else if (v !== false) errors.push(where + '.archived: invalid');
      } else if (k === 'noMedia') {
        /* The card's own picture was deleted: the card shows its white base until a picture or a video is added. */
        if (v === true) out.noMedia = true; else if (v !== false) errors.push(where + '.noMedia: invalid');
      } else if (k === 'media') {
        errors.push(where + '.media: unsupported; use style.media for an image or a video');
      } else if (k === 'text') {
        var t = loc(v, LIMITS.text);
        if (t.ar || t.en) out.text = t;
      } else if (k === 'style') {
        if (!isObj(v)) { errors.push(where + '.style: not an object'); return; }
        var st = {};
        Object.keys(v).forEach(function (sk) {
          var sv = v[sk];
          if (sk === 'color' || sk === 'background') {
            if (typeof sv === 'string' && COLOR_RE.test(sv)) st[sk] = sv; else errors.push(where + '.style.' + sk + ': invalid color');
          } else if (sk === 'fontSize') {
            n = intIn(sv, EDIT_LIMITS.font[0], EDIT_LIMITS.font[1]);
            if (n === null) errors.push(where + '.style.fontSize: out of range'); else st.fontSize = n;
          } else if (sk === 'radius') {
            n = intIn(sv, 0, EDIT_LIMITS.radius);
            if (n === null) errors.push(where + '.style.radius: out of range'); else st.radius = n;
          } else if (sk === 'weight') {
            if (WEIGHTS.indexOf(sv) !== -1) st.weight = sv; else errors.push(where + '.style.weight: invalid');
          } else if (sk === 'align') {
            if (ALIGNS.indexOf(sv) !== -1 || sv === 'left' || sv === 'right') st.align = sv; else errors.push(where + '.style.align: invalid');
          } else if (sk === 'fontFamily') {
            if (FONTS.indexOf(sv) !== -1) st.fontFamily = sv; else errors.push(where + '.style.fontFamily: invalid');
          } else if (sk === 'effect') {
            if (EFFECTS.indexOf(sv) !== -1) st.effect = sv; else errors.push(where + '.style.effect: invalid');
          } else if (sk === 'opacity') {
            if (typeof sv === 'number' && sv >= 0.1 && sv <= 1) st.opacity = Math.round(sv * 100) / 100; else errors.push(where + '.style.opacity: invalid');
          } else if (sk === 'media') {
            if (sv === null || sv === '') return;
            var media = anyMediaUrl(sv);
            if (media) st.media = media; else errors.push(where + '.style.media: invalid media URL');
          } else errors.push(where + '.style.' + sk + ': not editable');
        });
        if (Object.keys(st).length) out.style = st;
      } else errors.push(where + '.' + k + ': not editable');
    });
    return Object.keys(out).length ? out : null;
  }

  function editsOf(raw, errors) {
    var out = {};
    if (!isObj(raw)) { errors.push('edits must be an object'); return out; }
    var count = 0;
    Object.keys(raw).forEach(function (dev) {
      if (DEVICES.indexOf(dev) === -1) { errors.push('edits.' + dev + ': unknown screen size'); return; }
      if (!isObj(raw[dev])) { errors.push('edits.' + dev + ': not an object'); return; }
      var bucket = {};
      Object.keys(raw[dev]).forEach(function (id) {
        if (!EDIT_ID_RE.test(id)) { errors.push('edits.' + dev + ': invalid element id'); return; }
        if (++count > EDIT_LIMITS.ids) { if (count === EDIT_LIMITS.ids + 1) errors.push('too many edits'); return; }
        var e = editOf(raw[dev][id], errors, 'edits.' + dev + '.' + id);
        if (e) bucket[id] = e;
      });
      if (Object.keys(bucket).length) out[dev] = bucket;
    });
    return out;
  }

  /* groups: { "g-abc": { mode: 'grid' | 'strip' | 'pager' | 'focus' | 'hero' | 'center', rows: 1..12, ratio: [w, h] } } (a pager is one card to a full page, swiped sideways, with a dot for each page; the three carousels
     show the card in the middle big and its neighbours smaller at the sides); the ratio is optional (without it the cards keep the card's own 4:3, or the shape that carousel is drawn in) */
  function groupsOf(raw, errors) {
    var out = {};
    if (raw === undefined) return out;
    if (!isObj(raw)) { errors.push('groups must be an object'); return out; }
    var ids = Object.keys(raw);
    if (ids.length > LIMITS.blocks) errors.push('too many groups');
    ids.slice(0, LIMITS.blocks).forEach(function (id) {
      var g = raw[id], where = 'groups.' + id;
      if (!GROUP_ID_RE.test(id)) { errors.push(where + ': invalid id'); return; }
      if (!isObj(g)) { errors.push(where + ': not an object'); return; }
      var d = { mode: oneOf(g.mode, GROUP_MODES, 'grid'), rows: 1 };
      if (g.mode !== undefined && GROUP_MODES.indexOf(g.mode) === -1) errors.push(where + '.mode: invalid');
      if (g.rows !== undefined) {
        if (typeof g.rows === 'number' && g.rows % 1 === 0 && g.rows >= 1 && g.rows <= GROUP_LIMITS.rows) d.rows = g.rows; else errors.push(where + '.rows: invalid');
      }
      if (g.ratio !== undefined) {
        var r = g.ratio;
        if (Array.isArray(r) && r.length === 2 && r.every(function (n) { return typeof n === 'number' && n % 1 === 0 && n >= 1 && n <= GROUP_LIMITS.ratio; })) d.ratio = [r[0], r[1]]; else errors.push(where + '.ratio: invalid');
      }
      out[id] = d;
    });
    return out;
  }
  function cardOrderOf(raw, errors, where) {
    var out = {};
    if (!isObj(raw)) { errors.push(where + ': not an object'); return out; }
    var keys = Object.keys(raw);
    if (keys.length > CARD_ORDER_LIMITS.containers) errors.push(where + ': too many containers');
    keys.slice(0, CARD_ORDER_LIMITS.containers).forEach(function (key) {
      if (!CONTAINER_RE.test(key)) { errors.push(where + '.' + key + ': invalid container'); return; }
      if (!Array.isArray(raw[key])) { errors.push(where + '.' + key + ': not a list'); return; }
      if (raw[key].length > CARD_ORDER_LIMITS.cards) errors.push(where + '.' + key + ': too many cards');
      var seen = {}, ids = [];
      raw[key].slice(0, CARD_ORDER_LIMITS.cards).forEach(function (id) {
        if (typeof id !== 'string' || !EDIT_ID_RE.test(id)) { errors.push(where + '.' + key + ': invalid card id'); return; }
        if (seen[id]) { errors.push(where + '.' + key + ': duplicate card id'); return; }
        seen[id] = true; ids.push(id);
      });
      if (ids.length > 1) out[key] = ids;
    });
    return out;
  }

  /* Which bucket matches a screen width. */
  function deviceOf(width) {
    return width < BREAKPOINTS.mobile ? 'mobile' : width < BREAKPOINTS.tablet ? 'tablet' : 'desktop';
  }

  /* Merged edit for one element on one screen size: "all" first, then the size-specific bucket on top. */
  function editFor(design, device, id) {
    var ed = design && design.edits;
    if (!ed) return null;
    var a = ed.all && ed.all[id], b = ed[device] && ed[device][id];
    if (!a && !b) return null;
    var out = {};
    [a, b].forEach(function (e) {
      if (!e) return;
      Object.keys(e).forEach(function (k) {
        if (k === 'style') out.style = Object.assign({}, out.style || {}, e.style);
        else out[k] = e[k];
      });
    });
    return out;
  }

  /* normalize(input, {strict}) -> {ok, design, errors}
     Strict mode (server): any problem makes ok=false so nothing invalid is ever committed.
     Lenient mode (storefront): invalid parts are skipped so the page never breaks. */
  function normalize(input, opts) {
    var strict = !!(opts && opts.strict);
    var errors = [];
    var design = { version: VERSION, sections: {}, order: [], blocks: [], texts: {} };
    if (!isObj(input)) return { ok: false, design: design, errors: ['design must be an object'] };
    if (input.version !== VERSION) errors.push('unsupported version');

    if (isObj(input.sections)) {
      Object.keys(input.sections).forEach(function (id) {
        if (BUILTIN.indexOf(id) === -1) { errors.push('sections.' + id + ': unknown section'); return; }
        var e = input.sections[id];
        if (!isObj(e)) { errors.push('sections.' + id + ': not an object'); return; }
        var out = {};
        if (e.hidden === true) out.hidden = true;
        var t = loc(e.title, LIMITS.title);
        if (t.ar || t.en) out.title = t;
        if (out.hidden || out.title) design.sections[id] = out;
      });
    } else if (input.sections !== undefined) errors.push('sections must be an object');

    var seen = {};
    if (Array.isArray(input.blocks)) {
      if (input.blocks.length > LIMITS.blocks) errors.push('too many blocks');
      input.blocks.slice(0, LIMITS.blocks).forEach(function (raw, i) {
        var b = blockOf(raw, errors, i);
        if (!b) return;
        if (seen[b.id]) { errors.push('blocks[' + i + ']: duplicate id'); return; }
        seen[b.id] = true;
        design.blocks.push(b);
      });
    } else if (input.blocks !== undefined) errors.push('blocks must be an array');

    if (isObj(input.pages)) {
      var keys = Object.keys(input.pages);
      if (keys.length > MAX_PAGES) errors.push('too many pages');
      keys.slice(0, MAX_PAGES).forEach(function (key) {
        if (!PAGE_KEY_RE.test(key)) { errors.push('pages.' + key + ': unknown page'); return; }
        var pg = input.pages[key];
        if (!isObj(pg) || (pg.blocks !== undefined && !Array.isArray(pg.blocks))) { errors.push('pages.' + key + ': blocks must be an array'); return; }
        var list = [];
        (pg.blocks || []).forEach(function (raw, i) {
          var b = blockOf(raw, errors, 'pages.' + key + '[' + i + ']');
          if (!b) return;
          if (seen[b.id]) { errors.push('pages.' + key + '[' + i + ']: duplicate id'); return; }
          seen[b.id] = true; b.slot = isObj(raw) && raw.slot === 'bottom' ? 'bottom' : 'top';
          list.push(b);
        });
        var pageEdits = pg.edits !== undefined ? editsOf(pg.edits, errors) : {};
        var pageCards = pg.cardOrder !== undefined ? cardOrderOf(pg.cardOrder, errors, 'pages.' + key + '.cardOrder') : {};
        if (list.length || Object.keys(pageEdits).length || Object.keys(pageCards).length) {
          design.pages = design.pages || {}; design.pages[key] = { blocks: list };
          if (Object.keys(pageEdits).length) design.pages[key].edits = pageEdits;
          if (Object.keys(pageCards).length) design.pages[key].cardOrder = pageCards;
        }
      });
      var total = design.blocks.length + Object.keys(design.pages || {}).reduce(function (n, k) { return n + design.pages[k].blocks.length; }, 0);
      if (total > LIMITS.blocks) errors.push('too many blocks');
    } else if (input.pages !== undefined) errors.push('pages must be an object');

    if (Array.isArray(input.order)) {
      if (input.order.length > LIMITS.order) errors.push('order too long');
      var inOrder = {};
      input.order.slice(0, LIMITS.order).forEach(function (id) {
        if (typeof id !== 'string' || (BUILTIN.indexOf(id) === -1 && !seen[id])) { errors.push('order: unknown id'); return; }
        if (inOrder[id]) { errors.push('order: duplicate id'); return; }
        inOrder[id] = true;
        design.order.push(id);
      });
    } else if (input.order !== undefined) errors.push('order must be an array');

    if (isObj(input.texts)) {
      LANGS.forEach(function (l) {
        if (!isObj(input.texts[l])) return;
        var out = {};
        Object.keys(input.texts[l]).forEach(function (k) {
          if (TEXT_KEYS.indexOf(k) === -1) { errors.push('texts.' + l + '.' + k + ': key not editable'); return; }
          var s = str(input.texts[l][k], LIMITS.title);
          if (s) out[k] = s;
        });
        if (Object.keys(out).length) design.texts[l] = out;
      });
    } else if (input.texts !== undefined) errors.push('texts must be an object');

    if (input.edits !== undefined) {
      var ed = editsOf(input.edits, errors);
      if (Object.keys(ed).length) design.edits = ed;
    }
    if (input.cardOrder !== undefined) {
      var cards = cardOrderOf(input.cardOrder, errors, 'cardOrder');
      if (Object.keys(cards).length) design.cardOrder = cards;
    }
    var gs = groupsOf(input.groups, errors);
    /* a card names a group that exists (and groups live on the home page only); a group nobody is in is dropped */
    var used = {};
    design.blocks.forEach(function (b) {
      if (b.group === undefined) return;
      if (!has(gs, b.group)) { errors.push('blocks.' + b.id + ': group "' + b.group + '" is not defined'); delete b.group; return; }
      used[b.group] = (used[b.group] || 0) + 1;
    });
    Object.keys(design.pages || {}).forEach(function (key) {
      (design.pages[key].blocks || []).forEach(function (b) { if (b.group !== undefined) { errors.push('pages.' + key + ': a group is on the home page only'); delete b.group; } });
    });
    Object.keys(gs).forEach(function (id) { if (used[id]) { design.groups = design.groups || {}; design.groups[id] = gs[id]; } });
    if (design.groups && Object.keys(used).some(function (id) { return used[id] > GROUP_LIMITS.cards; })) errors.push('a group holds ' + GROUP_LIMITS.cards + ' cards at most');

    var ok = isObj(input) && input.version === VERSION && (!strict || errors.length === 0);
    return { ok: ok, design: design, errors: errors };
  }

  function isEmpty(design) {
    return !design || (!Object.keys(design.sections || {}).length && !(design.blocks || []).length &&
      !(design.order || []).length && !Object.keys(design.texts || {}).length && !Object.keys(design.pages || {}).length &&
      !Object.keys(design.edits || {}).length && !Object.keys(design.cardOrder || {}).length && !Object.keys(design.groups || {}).length);
  }

  /* Canonical text that gets committed. Throws if it would be unsafe to commit. */
  function serialize(design) {
    var n = normalize(design, { strict: true });
    if (!n.ok) throw new Error('invalid design: ' + n.errors.slice(0, 3).join('; '));
    var text = JSON.stringify(n.design, null, 2) + '\n';
    if (text.length > LIMITS.bytes) throw new Error('design too large');
    return text;
  }

  /* plan(): pure description of what the storefront layer must do. */
  function plan(design, presentIds, lang) {
    var l = lang === 'en' ? 'en' : 'ar';
    var out = { hide: [], titles: {}, blocks: [], order: [] };
    if (isEmpty(design)) return out;
    Object.keys(design.sections || {}).forEach(function (id) {
      if (presentIds.indexOf(id) === -1) return;
      var e = design.sections[id];
      if (e.hidden) out.hide.push(id);
      var t = e.title && (e.title[l] || e.title.ar || e.title.en);
      if (t) out.titles[id] = t;
    });
    out.blocks = (design.blocks || []).slice();
    var blockIds = out.blocks.map(function (b) { return b.id; });
    var all = presentIds.concat(blockIds);
    var seq = [];
    (design.order || []).forEach(function (id) { if (all.indexOf(id) !== -1 && seq.indexOf(id) === -1) seq.push(id); });
    all.forEach(function (id) { if (seq.indexOf(id) === -1) seq.push(id); });
    out.order = seq;
    return out;
  }

  function applyTexts(texts, design) {
    var n = 0;
    if (!texts || !design || !design.texts) return n;
    LANGS.forEach(function (l) {
      if (!design.texts[l] || !isObj(texts[l])) return;
      Object.keys(design.texts[l]).forEach(function (k) {
        if (TEXT_KEYS.indexOf(k) !== -1) { texts[l][k] = design.texts[l][k]; n++; }
      });
    });
    return n;
  }

  return {
    VERSION: VERSION, BUILTIN: BUILTIN, TEXT_KEYS: TEXT_KEYS, LIMITS: LIMITS, isVideoUrl: isVideoUrl,
    GROUP_ID_RE: GROUP_ID_RE, GROUP_LIMITS: GROUP_LIMITS, GROUP_MODES: GROUP_MODES, PERFUMES_LAYOUTS: PERFUMES_LAYOUTS, PERFUMES_PER_MAX: PERFUMES_PER_MAX,
    DEVICES: DEVICES, FONTS: FONTS, DEVICE_FONTS: DEVICE_FONTS, LOCAL_FONTS: LOCAL_FONTS, WEB_FONTS: WEB_FONTS, EFFECTS: EFFECTS, BREAKPOINTS: BREAKPOINTS, EDIT_ID_RE: EDIT_ID_RE,
    normalize: normalize, isEmpty: isEmpty, serialize: serialize, plan: plan, applyTexts: applyTexts,
    deviceOf: deviceOf, editFor: editFor,
    isRef: function (r) { return typeof r === 'string' && REF_RE.test(r); },
    isPageKey: function (k) { return typeof k === 'string' && PAGE_KEY_RE.test(k); },
    defaultKeyOf: defaultKeyOf, isDefaultKey: isDefaultKey
  };
});
