'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/* A link the server hands the panel (a signed address of a payment document) is opened only when it is https. The guard is read from the source because
   the click handlers live inside the panels' closures; the error text for a refused link must exist so the admin sees a sentence, not a code. */
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('the claims page opens a signed document link only when it is https', () => {
  const source = read('admin-claims.js');
  const open = source.indexOf("window.open(data.url");
  assert.ok(open > 0, 'the page opens the signed link');
  const before = source.slice(Math.max(0, open - 220), open);
  assert.match(before, /\^https:\\\/\\\/\/i\.test\(String\(data\.url/, 'the link is tested for https right before it is opened');
  assert.match(before, /evidence_link_invalid/);
  assert.match(source, /evidence_link_invalid: '[^']+'/, 'a refused link has an Arabic sentence');
  assert.match(source, /window\.open\(data\.url, '_blank', 'noopener,noreferrer'\)/, 'the new tab gets no opener and no referrer');
});

test('the settlements page opens a signed document link only when it is https', () => {
  const source = read('platform-dashboard.js');
  assert.match(source, /if \(\/\^https:\\\/\\\/\/i\.test\(String\(result\.url\)\)\) window\.open\(result\.url, '_blank', 'noopener,noreferrer'\)/);
});

test('the payment window sends the customer only to an https address', () => {
  const source = read('pay-window.js');
  assert.match(source, /\/\^https:\\\/\\\/\/i\.test\(answer\.url\)/);
});
