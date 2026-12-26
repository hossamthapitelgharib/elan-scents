'use strict';
/* The perfume page shows the store's description as the store wrote it (owner, 5 Dec 2026: "no addition or edit from us"):
   the text goes through the escape function only (so a store's markup cannot run) and the paragraph keeps the store's own lines. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(root, 'app-core.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');

test('the description paragraph keeps the store\'s own lines', () => {
  assert.match(css, /\.pd \.pdt\s*\{[^}]*white-space:\s*pre-line/);
});

test('the page prints the stored description as is: escaped once, not shortened, not wrapped in words of ours', () => {
  assert.match(core, /desc:esc\(p\.official_description\)/, 'the description comes from the product\'s official_description through esc()');
  assert.match(core, /\(desc\?'<p class="pdt" dir="auto">'\+desc\+'<\/p>':''\)/, 'descPane puts the description in the paragraph untouched (the part the description icon opens)');
  assert.match(core, /txt=descPane\(p\.sd,p\.desc,p\.comp,l\)/, 'the page hands descPane p.desc as it is');
  assert.doesNotMatch(core, /p\.desc\s*\.\s*(slice|substring|substr|replace|split)/, 'no code cuts or rewrites the description');
});
