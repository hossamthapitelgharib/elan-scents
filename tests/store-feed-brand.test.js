'use strict';
// scripts/store-feed-brand.js reads a trial store's PUBLIC pages from a GitHub runner and prints every product listed under a brand, with the owner's bundle rule's verdict.
// This test touches no network: an unknown store stops before any request, and the files must stay wired to the rule and to the workflow that runs them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = path.join(root, 'scripts', 'store-feed-brand.js');

test('an unknown store stops before any request and never fails the run', () => {
  const r = spawnSync(process.execPath, [script, 'no-such-store', 'x'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^ERR\|unknown store no-such-store/m);
});

test('it applies the owner\'s own bundle rule and writes nothing', () => {
  const src = fs.readFileSync(script, 'utf8');
  assert.match(src, /require\('\.\.\/lib\/catalog-classify\.js'\)/);
  assert.doesNotMatch(src, /writeFile|appendFile|SUPABASE|service_role|process\.env\./);
});

test('the workflow is manual, reads no secret and runs this script', () => {
  const wf = fs.readFileSync(path.join(root, '.github', 'workflows', 'store-feed-brand.yml'), 'utf8');
  assert.match(wf, /workflow_dispatch:/);
  assert.match(wf, /node scripts\/store-feed-brand\.js/);
  assert.doesNotMatch(wf, /secrets\./);
  assert.match(wf, /permissions:\s*\n\s*contents: read/);
});
