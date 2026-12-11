const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const index = read('index.html');
const base = read('style-3.css');
const top = read('style.css');
const headerHtml = index.slice(index.indexOf('<header>'), index.indexOf('</header>'));
const px = (text, pattern) => Number((text.match(pattern) || [])[1]);

test('the final storefront override keeps white header elements flat over yesterday’s softened wash', () => {
  const i = top.lastIndexOf('/* ---------- Storefront header: softened continuous Afnan-style wash ----------');
  assert.ok(i >= 0, 'the final header layer is present');
  assert.match(top.slice(i), /html:not\(\.elan-editing\) #bar \.gold,/, 'the storefront override leaves the editor free to format its top bar');
  const rule = top.slice(top.indexOf('#bar .gold,', i), top.indexOf('}', top.indexOf('#bar .gold,', i)) + 1);
  assert.match(rule, /header \.logo small/);
  assert.match(rule, /background: none !important/);
  assert.match(rule, /color: #fff !important/);
  assert.match(rule, /-webkit-text-fill-color: #fff !important/);
  assert.match(top.slice(i), /#bar\s*\{[^}]*background: transparent !important/);
  assert.match(top.slice(i), /header\s*\{[^}]*background: transparent !important/);
  assert.match(top, /body::before\s*\{[^}]*height:\s*var\(--header-wash-height,\s*120px\);/);
  assert.match(top, /body::before\s*\{[\s\S]*?rgba\(22, 23, 23, \.506\)[\s\S]*?rgba\(63, 63, 61, \.407\)[\s\S]*?rgba\(135, 133, 127, \.264\)[\s\S]*?rgba\(231, 230, 226, \.044\)/);
  const core = read('app-core.js');
  assert.match(core, /function hdWashMeasure\(\)\{[^}]*querySelector\('header \.logo small'\)[^}]*getBoundingClientRect\(\)\.bottom[^}]*setProperty\('--header-wash-height'/, 'wash height follows the live tagline bottom edge');
  assert.match(core, /function hdRefresh\(\)\{hdMeasure\(\);hdTone\(\);hdWashMeasure\(\);hdSoon\(\)\}/, 'wash is remeasured with the other responsive header geometry');
  assert.doesNotMatch(top.slice(i), /backdrop-filter: blur\(/);
});

test('header icons and the language button are flat: no gradient stroke, shadow or filter', () => {
  const svgs = headerHtml.match(/<svg[^>]*>/g) || [];
  assert.equal(svgs.length, 5, 'menu, notifications, search, favourites and cart icons');
  for (const svg of svgs) assert.match(svg, /stroke="currentColor"/);
  assert.doesNotMatch(headerHtml, /url\(#gg\)/);
  assert.match(base, /\.ic button\{[^}]*color:#a37e2c/);
  for (const css of [base, top]) {
    for (const rule of css.match(/[^{}]*(?:header \.ic|\.ic button|#lg)[^{}]*\{[^}]*\}/g) || []) {
      for (const [, property, value] of rule.matchAll(/(filter|text-shadow|box-shadow)\s*:\s*([^;}]+)/gi)) {
        assert.equal(value.trim().split(/\s+/)[0], 'none', property + ' is either absent or explicitly reset: ' + rule);
      }
    }
  }
  const pulse = base.match(/@keyframes cartPulse\{[^@]*\}\}/)[0];
  assert.doesNotMatch(pulse, /drop-shadow|filter/);
});

test('legacy logo effects are neutralized in the final header layer without changing logo markup', () => {
  assert.match(base, /\.gold\{[^}]*filter:drop-shadow/);
  assert.match(headerHtml, /<b class="gold en">/);
  assert.match(base, /\.logo small\{[^}]*filter:drop-shadow/);
  const i = top.lastIndexOf('/* ---------- Storefront header: softened continuous Afnan-style wash ----------');
  assert.match(top.slice(i), /header \.logo b\.gold/);
  assert.match(top.slice(i), /filter: none !important/);
  assert.match(top.slice(i), /text-shadow: none !important/);
});

test('header icons and the language button are bigger than before and the logo box is not squeezed', () => {
  const phone = top.slice(top.indexOf('@media (max-width: 960px)'));
  assert.ok(px(phone, /header \.ic svg \{ width: (\d+)px/) >= 22);
  assert.ok(px(top, /@media \(max-width: 480px\) \{[\s\S]*?header \.ic svg \{ width: (\d+)px/) >= 22);
  assert.ok(px(base, /header \.ic svg\{width:(\d+)px/) >= 22);
  assert.ok(px(phone, /#lg \{ font-size: (\d+)px/) >= 12);
  assert.ok(px(base, /#lg\{font-size:(\d+)px/) >= 13);
  // The extra icon size moves into the icon itself on phones, so the logo and its tagline keep their room.
  assert.match(phone, /header \.ic button \{ padding: 0 !important; \}/);
});

test('menu items are slightly larger than the old 13px, and the menu logo word is larger than the 32px it had (tagline untouched)', () => {
  const rules = top.match(/#menu a:not\(\.mlogo\) \{[^}]*\}/g);
  assert.equal(rules.length, 2, 'base rule and phone rule');
  for (const rule of rules) assert.ok(px(rule, /font-size: (\d+)px/) >= 14, rule);
  assert.doesNotMatch(rules.join('\n'), /mlogo[^)]/);
  /* «Élan» was 32px here; the owner (2 Dec 2026) asked for it a bit bigger in the menu page: 36px where container units are missing, up to 40px otherwise (guarded on the pixels in header-over-cards.chromium.js) */
  assert.ok(px(base, /#menu a\.mlogo \.logo>div b\{font-size:(\d+)px!important\}/) >= 36, 'the word of the menu logo is larger than the 32px it had');
  /* the menu's tagline was 6.5px; the owner (2 Dec 2026) found the tagline small everywhere, so it is 7.5px or more (header-logo-hero.chromium.js checks it fits) */
  assert.ok(px(base, /#menu a\.mlogo \.logo small\{[^}]*font-size:([\d.]+)px!important/) >= 7.5);
  assert.match(base, /body\.sc header \.logo\{transform:none\}/, 'scrolling does not scale the main header logo');
});

test('the strip above the header is a little larger than the first flat version', () => {
  assert.ok(px(base, /#bar\{[^}]*font-size:([\d.]+)px/) >= 14);
  assert.ok(px(top, /#bar \{[^}]*font-size: ([\d.]+)px/) >= 13);
});

test('the header icons and the strip text use one rich gold family, not the yellowish golds and not brown', () => {
  assert.match(base, /\.ic button\{[^}]*color:#a37e2c/);
  assert.match(base.match(/#menu a\{[^}]*\}/)[0], /-webkit-text-fill-color:#a37e2c/);
  const stops = (index.match(/<linearGradient id="gh"[\s\S]*?<\/linearGradient>/)[0].match(/stop-color="(#[0-9a-f]{6})"/g) || []).map((x) => x.slice(12, 19));
  assert.ok(stops.length >= 3);
  for (const colour of [...stops, ...(base.match(/#bar \.gold\{[^}]*\}/)[0].match(/#[0-9a-f]{6}/gi) || [])]) {
    assert.doesNotMatch(colour, /^#(f0c04a|f3c94f|8a5e0c|9a6b10|a8770f|b8821a)$/i, colour + ' is a yellowish or brownish gold');
  }
  assert.doesNotMatch(base, /#a8770f|#b8821a/i, 'the older yellowish accent golds are gone from the storefront CSS');
  assert.doesNotMatch(base, /#8f6b25/, 'and so is the brownish gold');
});
