'use strict';
/* The browser tests' harness must answer the site's own pictures (/media/<key>) itself, with a 404, and never pass them to the test server: the server answers a
   redirect to Supabase, a redirect handed over by a fulfilled route is followed outside the route, and in CI it reached the real storage (a real photo in a card where
   a test had put a white picture, and the home page's pictures downloaded from Supabase's free quota on every run). Found 20 Dec 2026 after the pictures moved to /media/. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const harness = fs.readFileSync(path.join(__dirname, 'browser', 'harness.js'), 'utf8');

test('the browser harness answers /media/ with a 404 before anything reaches the local server or the network', () => {
  const media = harness.indexOf("url.pathname.startsWith('/media/')");
  const local = harness.indexOf("if (url.hostname === 'elan.test') {");
  assert.ok(media > 0, 'the harness has a rule for /media/');
  assert.ok(local > 0 && media < local, 'the /media/ rule comes before the rule that sends elan.test to the local server');
  const rule = harness.slice(media, harness.indexOf('\n', media));
  assert.match(rule, /status:\s*404/, 'and it answers 404');
  assert.ok(!/route\.(fetch|continue)/.test(rule), 'it neither fetches from the local server nor lets the request go on');
});
