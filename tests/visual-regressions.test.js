const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');

test('hero media uses the uploaded pixels without a blurred duplicate or dark veil', () => {
  assert.match(css, /html\.hero-img #hero::before\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(css, /html\.hero-img #hero::after\s*\{\s*background-size:\s*contain;\s*\}/);
  assert.match(css, /html\.hero-img #hero \.hero-overlay\s*\{\s*background:\s*transparent\s*!important;\s*\}/);
});

test('art cards have no blanket fade over the uploaded artwork', () => {
  assert.match(css, /\.card\.art::after\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

test('horizontal perfume rows have scroll-edge insets and no auto-margin crop', () => {
  assert.match(css, /\.elan-pcards\[data-elan-layout="row"\] \.grid\.section-perfume-grid,[\s\S]*?padding-inline:\s*var\(--cp, 16px\)\s*!important;/);
  assert.match(css, /\.elan-pcards\[data-elan-layout="strip"\] \.grid\.section-perfume-grid > \.card\.pf:last-child[\s\S]*?margin-inline:\s*0\s*!important;/);
});

test('empty art cards retain the same explicit white card surface', () => {
  assert.match(css, /\.card\.art\[data-no-media\]\s*\{[\s\S]*?background:\s*#fff\s*!important;[\s\S]*?transform:\s*none\s*!important;[\s\S]*?z-index:\s*auto\s*!important;/);
  assert.match(css, /\.card\.art\[data-no-media\]:after\s*\{[\s\S]*?display:\s*none\s*!important;/);
});
