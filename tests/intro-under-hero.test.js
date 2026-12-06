'use strict';
/* The title "سحر الخليج بين يديك", its arrow and the brand / store / perfume counters sit on the white page right under the hero
   (before the brands), not over the picture; plus the owner's header and menu colour requests of the same round. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { designBrowser } = require('./browser-fixture');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const core = read('app-core.js');
const top = read('style.css');
const base = read('style-3.css');

function luminance(hex) {
  const c = hex.replace('#', '').match(/../g).map((h) => parseInt(h, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrastOnWhite = (hex) => 1.05 / (luminance(hex) + 0.05);

test('the hero holds only the picture or video and its veil; the counters follow it, then the brands, then the title with its arrow (owner, 2026-12-05)', () => {
  const hero = html.slice(html.indexOf('<div id="hero">'), html.indexOf('<div id="stats">'));
  assert.match(hero, /<video id="heroVideo"/);
  assert.match(hero, /<div class="hero-overlay"><\/div>/);
  assert.doesNotMatch(hero, /magic|counters|cbn|csn|cnt/, 'nothing of the title or the counters is left on the hero');
  const stats = html.slice(html.indexOf('<div id="stats">'), html.indexOf('<div id="intro">'));
  assert.match(stats, /<b id="cbn">[^<]*<\/b><span data-i="cb">[\s\S]*<b id="csn">[^<]*<\/b><span data-i="cs">[\s\S]*<b id="cnt">[^<]*<\/b><span data-i="cp">/, 'brands, stores and perfumes counters, in that order, in a container of their own');
  assert.doesNotMatch(stats, /magic/, 'the title is not in the counters\' container');
  const intro = html.slice(html.indexOf('<div id="intro">'), html.indexOf('<main id="main">'));
  assert.match(intro, /<div class="magic" data-go="sec\|all"><h2 data-i="magic"><\/h2><p class="sub" data-i="view"><\/p><\/div>/, 'title and arrow, still opening the whole collection');
  assert.doesNotMatch(intro, /counters|cbn|csn|cnt/, 'and no counters in its container');
  assert.ok(html.indexOf('<div id="hero">') < html.indexOf('<div id="stats">') && html.indexOf('<div id="stats">') < html.indexOf('<div id="intro">') && html.indexOf('<div id="intro">') < html.indexOf('<main id="main">'), 'in the file: hero, counters, title, main');
  /* the page places the title block after the brands section every time it draws #main, so the order seen is hero, counters, brands (arrow and cards), title and its arrow, the rest */
  assert.match(core, /var introBox=window\.ELAN_INTRO\|\|\(window\.ELAN_INTRO=document\.getElementById\('intro'\)\),brandsSec=document\.getElementById\('brands'\);\s*if\(introBox&&brandsSec&&brandsSec\.parentNode\)brandsSec\.parentNode\.insertBefore\(introBox,brandsSec\.nextSibling\);/);
});

test('the intro is on the white page with readable colours instead of the white text it had over the picture', () => {
  const intro = (top.match(/#intro,\s*#stats \{[^}]*\}/) || [''])[0];
  assert.match(intro, /background: #fff/);
  const title = (top.match(/#intro \.magic h2 \{[^}]*\}/) || [''])[0];
  const colour = /color: (#[0-9a-f]{6})/.exec(title);
  assert.ok(colour, 'the title has its own colour');
  assert.ok(contrastOnWhite(colour[1]) >= 7, 'title is dark on white');
  const label = /#stats \.counters span \{[^}]*color: (#[0-9a-f]{6})/.exec(top);
  assert.ok(label && contrastOnWhite(label[1]) >= 4.5, 'counter words are readable on white');
  assert.match(top, /#stats \.counters b \{[^}]*linear-gradient\([^)]*#d4a940[^)]*#8a6a1f[^)]*\)[^}]*background-clip: text/, 'the numbers use the logo gold');
  assert.match(top, /#intro \.magic \{[^}]*animation: none/, 'the title no longer floats');
  for (const sel of ['#intro .magic h2', '#stats .counters b', '#stats .counters span']) {
    const block = new RegExp('\\n' + sel.replace(/[.]/g, '\\.') + ' \\{([^}]*)\\}').exec(top);
    assert.ok(block, sel);
    assert.doesNotMatch(block[1], /!important/, sel + ': no !important, so a colour chosen in the editor still wins');
  }
  assert.doesNotMatch(top, /#hero \.(?:magic|counters)/, 'no rule is left for text on the hero');
});

test('the veil over the hero only keeps the header readable now that no text sits at its bottom', () => {
  const veil = /#hero \.hero-overlay \{[^}]*\}/.exec(top)[0];
  assert.match(veil, /rgba\(20, 12, 4, 0\.35\) 0%/);
  assert.match(veil, /rgba\(20, 12, 4, 0\) 100%/, 'clear at the bottom');
});

test('the editor still finds the title and the counters under their old ids', () => {
  const layer = read('design-layer.js');
  assert.match(layer, /add\('hero:magic', document\.querySelector\('#intro \.magic'\), 'hero-text'/);
  assert.match(layer, /add\('hero:counters', document\.querySelector\('#stats \.counters'\), 'hero-counters'/);
  /* the design layer puts the sections back in the design's order, and that order must not drag the title block in front of the brands: it places it again after them, with and without a saved design */
  assert.match(layer, /function placeIntro\(\) \{[^}]*ELAN_INTRO[^}]*insertBefore\(intro, brands\.nextSibling\)/, 'one place that puts the title block after the brands section');
  assert.match(layer, /if \(ED\.isEmpty\(design\)\) \{ placeIntro\(\); applyEdits\(\); return; \}/, 'with no saved design');
  assert.match(layer, /plan\.order\.forEach\(function \(id\) \{ if \(nodes\[id\]\) main\.appendChild\(nodes\[id\]\); \}\);\s*placeIntro\(\);/, 'and after the design\'s order is applied');
  const b = designBrowser();
  b.layer.set({ version: 1, edits: { all: { 'hero:magic': { style: { fontFamily: 'Tahoma' } } } } });
  b.layer.applyEdits();
  /* Text formatting lands on the h2 inside the label (design-layer.js textTarget), not on the wrapper around it. */
  assert.match(b.document.querySelector('#intro .magic h2').style.fontFamily, /Tahoma/);
});

test('the saved home design carries no white colour or old offset for the moved title and counters', () => {
  /* Only the two things that came from the old place of these elements (over the hero picture): a white text colour and a moved position or size. The owner may still format the text
     (font, size, weight...) in the editor: on 22 Nov he set the title's font to Amiri and saving it must not turn main red. */
  const design = JSON.parse(read('design/home.json'));
  const WHITE = /^(#fff(?:fff)?|white|rgba?\(\s*255\s*,\s*255\s*,\s*255\b.*)$/i;
  for (const [device, edits] of Object.entries(design.edits)) {
    for (const id of ['hero:magic', 'hero:counters']) {
      const edit = edits[id] || {};
      for (const key of ['dx', 'dy', 'w', 'h']) assert.equal(edit[key], undefined, `${id} (${device}) keeps an old ${key} from when it sat over the picture`);
      const colour = edit.style && edit.style.color;
      assert.ok(!colour || !WHITE.test(String(colour).trim()), `${id} (${device}) was set for white text over the picture`);
    }
  }
});

test('header: the word Scents and the tagline are white over the hero and black after it', () => {
  // Black everywhere by default (header, menu page, About), exactly as before.
  assert.match(base, /header \.logo small,#menu \.logo small,\.alogo \.logo small\{[^}]*color:#000!important/);
  assert.match(base, /\.logo span\{font-size:16px;color:#111/);
  // White only in the same states as the icons: over a hero that has its picture/video and is not still loading.
  const gates = [
    'html:not(.hero-pending) body.hd-over:not(.inner):has(#hero[data-media]) header .logo',
    'html.hero-img:not(.hero-pending) body.hd-over:not(.inner) header .logo',
  ];
  for (const gate of gates) {
    /* with the hair-line shadow of the header counters (owner, 2 Dec 2026: no halo behind the logo, so the white words carry their own thin shadow) */
    assert.ok(base.includes(gate + ' span{color:#fff;-webkit-text-fill-color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.4)}'), gate + ' span');
    assert.ok(base.includes(gate + ' small{color:#fff!important;-webkit-text-fill-color:#fff!important;-webkit-text-stroke-color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.4)!important}'), gate + ' small');
  }
  assert.doesNotMatch(base, /#menu[^{]*\.logo (?:small|span)[^{]*hd-over/, 'the menu page keeps its black tagline');
});

test('the cart icon in the header is smaller than the others, the heart and the rest stay', () => {
  assert.match(base, /header \.ic button\[data-sheet="cart"\] svg\{width:20px!important;height:20px!important\}/);
  assert.match(top, /header \.ic svg \{ width: 24px !important; height: 24px !important; \}/, 'the other icons keep their size');
});

test('there are no lines between the menu page items', () => {
  const rule = (base.match(/\n#menu a\{[^}]*\}/) || [''])[0];
  assert.ok(rule, 'the menu items keep their rule');
  assert.doesNotMatch(rule, /border/, 'no border on a menu item');
  assert.doesNotMatch(base, /#menu a[^{]*\{[^}]*border-(?:bottom|top)/, 'and no later rule draws one');
  assert.doesNotMatch(top, /#menu a[^{]*\{[^}]*border-(?:bottom|top)/);
});

test('the close button of the menu page is the cart page\'s round close button', () => {
  // (core is read at the top of the file)
  const x = /var XBTN='([^']*)'/.exec(core);
  assert.ok(x, 'the menu has a close button');
  assert.match(x[1], /class="mx sheet-close"/, 'it is a .sheet-close like the one on the cart page');
  assert.match(x[1], />×<\/button>/, 'with the same × sign');
  assert.doesNotMatch(base, /\n\.mx\{/, 'its old stand-alone look is gone: .sheet-close draws it');
  assert.match(top, /\[dir=rtl\] \.mx\{left:12px!important;right:auto!important\}/, 'only its corner is the menu\'s own');
});
