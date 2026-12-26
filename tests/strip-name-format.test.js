'use strict';
/* Owner, 23 Dec 2026: the name under the title of Notes and of Occasions takes the text choices of the mouse menu, and the menu has the metallic gold of the word «Élan» (the menu page).
   The behaviour is in tests/browser/text-format.chromium.js; this is the plumbing that has to stay in step: the schema accepts the effect, the editor offers it, the name is an element of the
   editor whose words cannot be typed over (the strip writes them), and the gold is the one of the logo. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ED = require('../design-schema.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the design schema accepts the effect «logo» on any text, and still refuses an unknown one', () => {
  assert.ok(ED.EFFECTS.includes('logo'));
  for (const id of ['sec:notes:name', 'sec:occ:name']) {
    const ok = ED.normalize({ version: 1, edits: { all: { [id]: { style: { effect: 'logo', fontSize: 28, color: '#112233' } } } } }, { strict: true });
    assert.ok(ok.ok, id + ': ' + JSON.stringify(ok.errors));
    assert.equal(ok.design.edits.all[id].style.effect, 'logo');
  }
  assert.equal(ED.normalize({ version: 1, edits: { all: { 'sec:occ:name': { style: { effect: 'neon' } } } } }, { strict: true }).ok, false);
});

test('the editor\'s format panel offers the gold of the logo, and the layer paints the gradient of the word «Élan»', () => {
  assert.match(read('editor/runtime/00-editor-core.js'), /\['logo','ذهبي اللوجو'\]/, 'an option of the effect list');
  const layer = read('design-layer.js'), css = read('style-3.css');
  const stops = 'linear-gradient(180deg,#e9c46a 0%,#c8962a 48%,#8a5e0c 52%,#b8861b 100%)';
  assert.ok(layer.includes(stops), 'the gradient painted on the letters');
  assert.ok(css.includes('.logo b.gold{background:' + stops), 'it is the logo\'s own gradient (if the logo changes, this changes with it)');
  assert.match(layer, /st\.effect === 'logo'[^\n]*background-clip[^\n]*drop-shadow\(0 1px 0 rgba\(90,55,0,\.35\)\)/, 'clipped to the letters, with the one-pixel edge of the logo');
});

test('the name under the title is an element of the editor with a text to format, and the keyboard cannot rewrite it', () => {
  const layer = read('design-layer.js'), mode = read('edit-mode.js');
  assert.match(layer, /add\('sec:' \+ c\.id \+ ':name', nm, 'strip-name'/, 'listed per section');
  assert.match(layer, /e\.kind === 'strip-name'\) return e\.el/, 'its text is the label itself');
  assert.match(mode, /'strip-name': 'text'/, 'a text for the editor');
  assert.match(mode, /id: 'edit_text'[^\n]*i\.kind !== 'strip-name'/, 'no «تعديل النص بالكيبورد» for it: the strip writes its words as it moves');
});
