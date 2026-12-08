/* A store's product picture often sits on a light grey or cream studio backdrop. The platform shows every product on one white card, so this script
   brings the picture's own backdrop to white, in the browser, for any picture a store sends now or later (nothing is edited, stored or uploaded).

   How: for each product picture near the screen it reads a tiny copy of the same picture (48px wide) and looks at the picture's border ring.
   Only when that ring is one flat, light, nearly neutral colour (a studio backdrop) it scales each colour channel so that colour becomes exactly white
   (an SVG feComponentTransfer set on the <img> with CSSOM, which the page policy allows). A picture that is already white, transparent, dark, tinted,
   or whose border is a busy scene is left exactly as the store sent it. A copy that cannot be read (a host that does not send CORS headers) is left alone.

   Verified readable hosts: cdn.shopify.com (answers access-control-allow-origin: *) and this site. A store on another host is added to PROBE_HOSTS only after
   its headers were checked. Which pictures it touches: the product card picture and the product page picture, never the owner's banners, cards or hero. */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.document) root.ElanImgWhite = api;
}(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  var SELECTOR = '.card.pf .pim img, .pdi img';
  var PROBE_HOSTS = ['cdn.shopify.com'];
  var PROBE_WIDTH = 48;
  var RING = 2;            // border thickness, in pixels of the tiny copy
  var TOLERANCE = 16;      // a ring pixel is "the backdrop" when every channel is within this of the ring's median
  var FLAT_SHARE = 0.8;    // at least this share of the ring must be the backdrop (a product may touch the border)
  var LIGHT_MIN = 190;     // darkest channel of a backdrop that is turned white (scale at most 1.34)
  var NEUTRAL_SPREAD = 36; // largest gap between the backdrop's strongest and weakest channel
  var WHITE_MIN = 251;     // already white: nothing to do
  var TRANSPARENT_SHARE = 0.1;
  var MAX_PARALLEL = 4;
  var PROBE_TIMEOUT = 8000;

  /* Pure: RGBA bytes of the tiny copy -> what to do with the picture. */
  function analyse(data, w, h) {
    var ring = [], n = 0, clear = 0, x, y, i;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        if (x >= RING && y >= RING && x < w - RING && y < h - RING) continue;
        i = (y * w + x) * 4;
        n++;
        if (data[i + 3] < 250) { clear++; continue; }
        ring.push([data[i], data[i + 1], data[i + 2]]);
      }
    }
    var out = { action: 'keep', why: 'empty', r: 0, g: 0, b: 0, flat: 0, spread: 0 };
    if (!n) return out;
    if (clear / n > TRANSPARENT_SHARE || !ring.length) { out.why = 'transparent'; return out; }
    var med = [0, 1, 2].map(function (c) {
      var v = ring.map(function (p) { return p[c]; }).sort(function (a, b) { return a - b; });
      return v[v.length >> 1];
    });
    var near = 0;
    ring.forEach(function (p) {
      if (Math.abs(p[0] - med[0]) <= TOLERANCE && Math.abs(p[1] - med[1]) <= TOLERANCE && Math.abs(p[2] - med[2]) <= TOLERANCE) near++;
    });
    out.r = med[0]; out.g = med[1]; out.b = med[2];
    out.flat = near / ring.length;
    out.spread = Math.max(med[0], med[1], med[2]) - Math.min(med[0], med[1], med[2]);
    if (out.flat < FLAT_SHARE) { out.why = 'not-flat'; return out; }
    if (Math.min(med[0], med[1], med[2]) < LIGHT_MIN) { out.why = 'dark'; return out; }
    if (out.spread > NEUTRAL_SPREAD) { out.why = 'tinted'; return out; }
    if (Math.min(med[0], med[1], med[2]) >= WHITE_MIN) { out.why = 'already-white'; return out; }
    out.action = 'whiten';
    out.why = 'whiten';
    return out;
  }

  /* The address of the tiny copy, or '' when its pixels may not be read from this page. */
  function probeUrl(src, base) {
    var u;
    try { u = new URL(src, base || (root.location && root.location.href)); } catch (e) { return ''; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    var own = root.location && u.origin === root.location.origin;
    if (!own && PROBE_HOSTS.indexOf(u.hostname) < 0) return '';
    if (u.hostname === 'cdn.shopify.com') {
      u.searchParams.delete('height');
      u.searchParams.set('width', String(PROBE_WIDTH));
    }
    return u.href;
  }

  /* One picture's key: the address without the size the page asked for, so 480px and 900px copies share one reading. */
  function pictureKey(src, base) {
    try {
      var u = new URL(src, base || (root.location && root.location.href));
      u.searchParams.delete('width');
      u.searchParams.delete('height');
      return u.href;
    } catch (e) { return String(src); }
  }

  if (!root || !root.document || typeof root.Image !== 'function') {
    return { analyse: analyse, probeUrl: probeUrl, pictureKey: pictureKey, SELECTOR: SELECTOR };
  }

  var doc = root.document;
  var memo = {};           // pictureKey -> Promise of analyse() result
  var queue = [];
  var active = 0;
  var svg = null;
  var made = {};
  var io = null;

  function filterId(r, g, b) {
    // Round each channel DOWN to an even number: the backdrop then lands on 255 or a hair above (clamped), never a hair under.
    var q = [r, g, b].map(function (c) { return Math.max(1, c - (c % 2)); });
    var id = 'elan-white-' + q.join('-');
    if (made[id]) return id;
    if (!svg) {
      svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      svg.style.position = 'absolute';
      svg.style.width = '0';
      svg.style.height = '0';
      svg.style.overflow = 'hidden';
      (doc.body || doc.documentElement).appendChild(svg);
    }
    var ns = 'http://www.w3.org/2000/svg';
    var f = doc.createElementNS(ns, 'filter');
    f.setAttribute('id', id);
    f.setAttribute('color-interpolation-filters', 'sRGB');
    f.setAttribute('x', '0'); f.setAttribute('y', '0'); f.setAttribute('width', '100%'); f.setAttribute('height', '100%');
    var t = doc.createElementNS(ns, 'feComponentTransfer');
    ['R', 'G', 'B'].forEach(function (ch, k) {
      var fn = doc.createElementNS(ns, 'feFunc' + ch);
      fn.setAttribute('type', 'linear');
      fn.setAttribute('slope', (255 / q[k]).toFixed(4));
      fn.setAttribute('intercept', '0');
      t.appendChild(fn);
    });
    f.appendChild(t);
    svg.appendChild(f);
    made[id] = true;
    return id;
  }

  function readPicture(src) {
    var key = pictureKey(src);
    if (memo[key]) return memo[key];
    var url = probeUrl(src);
    memo[key] = new Promise(function (resolve) {
      if (!url) return resolve({ action: 'keep', why: 'host' });
      var im = new root.Image();
      var done = false;
      function finish(res) { if (done) return; done = true; im.onload = im.onerror = null; resolve(res); }
      var timer = root.setTimeout(function () { finish({ action: 'keep', why: 'timeout' }); }, PROBE_TIMEOUT);
      im.crossOrigin = 'anonymous';
      im.decoding = 'async';
      im.onerror = function () { root.clearTimeout(timer); finish({ action: 'keep', why: 'unreadable' }); };
      im.onload = function () {
        root.clearTimeout(timer);
        try {
          var s = Math.min(1, PROBE_WIDTH / (im.naturalWidth || PROBE_WIDTH));
          var w = Math.max(4, Math.round((im.naturalWidth || PROBE_WIDTH) * s));
          var h = Math.max(4, Math.round((im.naturalHeight || PROBE_WIDTH) * s));
          var c = doc.createElement('canvas');
          c.width = w; c.height = h;
          var x = c.getContext('2d', { willReadFrequently: true });
          x.drawImage(im, 0, 0, w, h);
          finish(analyse(x.getImageData(0, 0, w, h).data, w, h));
        } catch (e) { finish({ action: 'keep', why: 'tainted' }); }
      };
      im.src = url;
    });
    return memo[key];
  }

  function apply(img, key, res) {
    if (img.__ewKey !== key) return; // the picture was replaced while it was being read
    if (res.action === 'whiten') {
      img.style.filter = 'url(#' + filterId(res.r, res.g, res.b) + ')';
      img.setAttribute('data-white', 'on');
    } else {
      img.style.filter = '';
      img.setAttribute('data-white', res.why || 'keep');
    }
  }

  function pump() {
    while (active < MAX_PARALLEL && queue.length) {
      (function (img) {
        var src = img.getAttribute('src');
        var key = img.__ewKey;
        if (!src || !doc.contains(img)) return;
        active++;
        readPicture(src).then(function (res) { apply(img, key, res); }, function () {}).then(function () { active--; pump(); });
      }(queue.shift()));
    }
  }

  function enqueue(img) { queue.push(img); pump(); }

  function watch(img) {
    var src = img.getAttribute('src');
    if (!src) return;
    var key = src;
    if (img.__ewKey === key) return;
    if (img.__ewKey) { img.style.filter = ''; img.removeAttribute('data-white'); }
    img.__ewKey = key;
    if (io) io.observe(img); else enqueue(img);
  }

  function scan(rootEl) {
    if (!rootEl || rootEl.nodeType !== 1) return;
    if (rootEl.matches && rootEl.matches(SELECTOR)) watch(rootEl);
    var list = rootEl.querySelectorAll ? rootEl.querySelectorAll(SELECTOR) : [];
    for (var i = 0; i < list.length; i++) watch(list[i]);
  }

  function start() {
    if (typeof root.IntersectionObserver === 'function') {
      io = new root.IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (!e.isIntersecting) return;
          io.unobserve(e.target);
          enqueue(e.target);
        });
      // a card strip scrolls sideways, so the margin is wide on both axes: the next cards are read before they arrive
      }, { rootMargin: '400px 600px' });
    }
    scan(doc.body);
    if (typeof root.MutationObserver === 'function') {
      var pending = false;
      var batch = [];
      new root.MutationObserver(function (list) {
        list.forEach(function (m) {
          if (m.type === 'attributes') batch.push(m.target);
          else for (var i = 0; i < m.addedNodes.length; i++) batch.push(m.addedNodes[i]);
        });
        if (pending) return;
        pending = true;
        root.setTimeout(function () {
          pending = false;
          var b = batch; batch = [];
          b.forEach(scan);
        }, 0);
      }).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    }
  }

  if (doc.body) start(); else doc.addEventListener('DOMContentLoaded', start);

  return { analyse: analyse, probeUrl: probeUrl, pictureKey: pictureKey, SELECTOR: SELECTOR, scan: scan, memo: memo };
}));
