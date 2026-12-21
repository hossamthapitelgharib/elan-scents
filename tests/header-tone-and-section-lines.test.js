/* Header and strip colours that follow the hero, the black tagline, no gold lines between sections, no empty pill under "Contact us",
   and the phone field on the right of the Arabic form. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const index = read('index.html');
const core = read('app-core.js');
const base = read('style-3.css');
const top = read('style.css');

function tone({ heroBottom, headerTop = 40, headerHeight = 54, hero = true, classes = [], scrollY = 0 }) {
  const set = new Set(classes), changes = [];
  const body = { classList: { contains: (c) => set.has(c), toggle: (c, on) => { changes.push(c); if (on) set.add(c); else set.delete(c); } } };
  const document = {
    body,
    getElementById: (id) => (id === 'hero' && hero ? { getBoundingClientRect: () => ({ bottom: heroBottom }) } : null),
    querySelector: (selector) => (selector === 'header' ? { getBoundingClientRect: () => ({ top: headerTop, height: headerHeight }) } : null),
  };
  const fn = core.match(/var ly=0,hdC=[^\n]*\n[\s\S]*?\nfunction hdTone\(\)\{[^\n]*\n/)[0];
  const ctx = { document, scrollY: 0 };
  vm.runInNewContext(fn + ';this.hdC=hdC', ctx);
  ctx.scrollY = scrollY;
  vm.runInNewContext('hdMeasure();hdTone()', ctx);
  return { set, changes, ctx };
}

test('the legacy hero-position state still tracks scrolling for layout, while the final header palette is independent', () => {
  // header middle = 40 + 27 = 67
  assert.deepEqual([...tone({ heroBottom: 600 }).set].sort(), ['bar-over', 'hd-over']);
  assert.deepEqual([...tone({ heroBottom: 80 }).set].sort(), ['bar-over', 'hd-over']);
  assert.deepEqual([...tone({ heroBottom: 50 }).set].sort(), ['bar-over'], 'header already below the hero, the strip still over it');
  assert.deepEqual([...tone({ heroBottom: 10 }).set], [], 'both below the hero: gold');
  assert.deepEqual([...tone({ heroBottom: -3000 }).set], [], 'far down the page and over the footer: gold');
});

test('the scroll handler uses the hero position measured once, not a fresh measurement on every scroll event', () => {
  // measured at scroll 0: the hero ends 700px down the page; after scrolling 640px it ends 60px from the top of the screen
  const t = tone({ heroBottom: 700 });
  assert.equal(t.ctx.hdC.hb, 700);
  t.ctx.scrollY = 640;
  vm.runInNewContext('hdTone()', t.ctx);
  assert.deepEqual([...t.set].sort(), ['bar-over'], '700 - 640 = 60: under the strip, above the header middle (67)');
  t.ctx.scrollY = 700;
  vm.runInNewContext('hdTone()', t.ctx);
  assert.deepEqual([...t.set], []);
  const handler = core.match(/addEventListener\('scroll',function\(\)\{[^\n]*\n/)[0];
  assert.doesNotMatch(handler, /getBoundingClientRect|offsetHeight|offsetTop/, 'nothing in the scroll handler forces a layout');
});

test('hidden or absent hero states refresh cleanly without changing the final header palette', () => {
  assert.deepEqual([...tone({ hero: false, classes: ['hd-over', 'bar-over'] }).set].sort(), ['bar-over', 'hd-over'], 'no hero element at all: left as it was, never thrown');
  assert.deepEqual([...tone({ heroBottom: 0, classes: ['hd-over', 'bar-over'] }).set], [], 'a hidden hero reports 0: gold');
  assert.deepEqual(tone({ heroBottom: 600, classes: ['hd-over', 'bar-over'] }).changes, [], 'same state: no class write, so the observer cannot loop');
});

test('the hero position is measured again when the page changes shape: resize, load, a body class change (inner page) and a size change of the hero or header', () => {
  assert.match(core, /addEventListener\('resize',hdRefresh\);addEventListener\('load',hdRefresh\);/);
  assert.match(core, /new MutationObserver\(hdRefresh\)\.observe\(document\.body,\{attributes:true,attributeFilter:\['class'\]\}\)/);
  assert.match(core, /new ResizeObserver\(hdRefresh\)/);
  assert.match(core, /function hdRefresh\(\)\{hdMeasure\(\);hdTone\(\);hdWashMeasure\(\);hdSoon\(\)\}/, 'the tagline edge is remeasured with the responsive header');
  assert.match(core, /document\.addEventListener\('transitionend',[^;]*hdWashMeasure\(\)/, 'the wash follows the end of the compact-header transition');
  /* owner, 21 Dec 2026: «الاسكرول لفوق وتحت تقيل». hdUnder() is six hit tests of the whole page; every 90 ms of scrolling it was a dropped frame on a phone (measured: 2.1 s of a 6.6 s main thread in a 9 s scroll). */
  assert.match(core, /function hdSoon\(\)\{if\(!hdUT\)hdUT=setTimeout\(function\(\)\{hdUT=0;hdUAt=Date\.now\(\);hdUnder\(\)\},Math\.max\(90,250-\(Date\.now\(\)-hdUAt\)\)\);clearTimeout\(hdUS\);hdUS=setTimeout\(function\(\)\{hdUS=0;hdUAt=Date\.now\(\);hdUnder\(\)\},140\)\}/, 'hdUnder() runs at most once per 250ms while the page moves, and once more 140ms after it stops');
  assert.match(core, /on=b\.classList\.contains\('hd-pic'\);for\(i=0;i<n;i\+\+\)\{st=document\.elementsFromPoint\(/, 'the state is read first, so that the points can stop as soon as the answer cannot change');
  assert.match(core, /pic\+=hit;if\(on\?\(pic>=2\|\|pic\+n-i-1<2\):\(pic>=3\|\|pic\+n-i-1<3\)\)break\}want=on\?pic>=2:pic>=3;/, 'the points stop once the answer is settled (the same answer as with all six)');
  assert.match(core, /!document\.elementsFromPoint\|\|document\.hidden\)return;/, 'a hidden page is not measured');
});

test('header icons, logo, tagline and strip stay white over the darker single wash ending with the tagline', () => {
  const final = top.slice(top.lastIndexOf('/* ---------- Storefront header: softened continuous Afnan-style wash ----------'));
  assert.match(top, /body::before\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?height:\s*var\(--header-wash-height, 120px\);[\s\S]*?rgba\(22, 23, 23, \.506\)[\s\S]*?rgba\(63, 63, 61, \.407\)[\s\S]*?rgba\(135, 133, 127, \.264\)[\s\S]*?rgba\(231, 230, 226, \.044\)/, 'one fixed wash ends with the tagline; each stop is 10% above its original opacity');
  assert.match(final, /#bar\s*\{[^}]*background:\s*transparent !important/);
  assert.match(final, /header\s*\{[^}]*background:\s*transparent !important/);
  assert.doesNotMatch(final, /backdrop-filter:\s*blur\(/, 'no frosted-glass surface');
  const colors = final.slice(final.indexOf('#bar .gold,'), final.indexOf('}', final.indexOf('#bar .gold,')) + 1);
  assert.match(colors, /header \.logo b\.gold/);
  assert.match(colors, /header \.logo span/);
  assert.match(colors, /header \.logo small/);
  assert.match(colors, /color: #fff !important/);
  assert.match(colors, /-webkit-text-fill-color: #fff !important/);
  assert.match(final, /header \.ic svg \{ stroke: #fff !important/);
  const headerHtml = index.slice(index.indexOf('<header>'), index.indexOf('</header>'));
  assert.doesNotMatch(headerHtml, /url\(#gh\)/, 'the existing header markup and icon order remain intact');
});

test('the final header tagline is white while the menu and About taglines keep their own black baseline', () => {
  const rule = base.match(/header \.logo small,#menu \.logo small,\.alogo \.logo small\{[^}]*\}/)[0];
  assert.match(rule, /color:#000!important/);
  assert.match(rule, /-webkit-text-fill-color:#000!important/);
  assert.match(rule, /background:none!important/);
  assert.match(rule, /filter:none!important/);
  assert.match(rule, /text-shadow:none!important/);
  assert.doesNotMatch(rule, /footer/);
  const final = top.slice(top.lastIndexOf('/* ---------- Storefront header: softened continuous Afnan-style wash ----------'));
  assert.match(final, /header \.logo small/);
  assert.match(final, /color: #fff !important/);
  assert.match(final, /-webkit-text-stroke: \.5px #fff !important/);
});

test('no gold hairline before each section and no gold border on top of the footer', () => {
  assert.doesNotMatch(base + top, /section\+section:before/);
  for (const css of [base, top]) {
    for (const rule of css.match(/(?:^|\})\s*footer\s*\{[^}]*\}/g) || []) assert.doesNotMatch(rule, /border-top:\s*1px/, rule);
  }
});

test('the contact section has no empty pill under its title, and the phone field sits on the right', () => {
  const contact = index.slice(index.indexOf('<section id="contact">'), index.indexOf('</section>', index.indexOf('<section id="contact">')));
  assert.match(contact, /<h3 data-i="contactT"><\/h3>\s*<form/);
  assert.doesNotMatch(contact, /class="sub"/);
  assert.match(base, /\[dir=rtl\] input\[type=tel\]\{direction:ltr;text-align:right\}/);
});
