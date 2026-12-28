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
  assert.match(core, /\(desc\?'<p class="pdt" dir="auto">'\+dirLines\(desc\)\+'<\/p>':''\)/, 'descPane puts the description in the paragraph, each line in a box of its own and the words untouched (the part the description icon opens)');
  assert.match(core, /function dirLines\(t\)\{var L=String\(t\)\.split\(\/\\r\\n\|\\r\|\\n\/\);return L\.map\(function\(x,i\)\{return '<span class="pdln" dir="'\+lineDir\(x\)\+'">'\+x\+\(i<L\.length-1\?'\\n':''\)\+'<\/span>'\}\)\.join\(''\)\}/, 'a line is wrapped as it is, with its own line break after it, nothing added or cut');
  assert.match(core, /txt=descPane\(p\.sd,p\.desc,p\.comp,l\)/, 'the page hands descPane p.desc as it is');
  assert.doesNotMatch(core, /p\.desc\s*\.\s*(slice|substring|substr|replace|split)/, 'no code cuts or rewrites the description');
});
