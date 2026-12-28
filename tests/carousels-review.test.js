'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

/* Owner, 28 Dec 2026: «تجرب وتشوف تنفيذهم عامل ازاى … استخدم سيرفير جيت هاب». The Claude sandbox cannot reach the live site, a GitHub runner can: the review of the three carousels runs there,
   reads only the public site, and reports in the log (text lines the sandbox can read back with `gh run view --log`). */
test('the carousels review workflow runs by hand or when its own files change, never on every push, and only reads', () => {
  const wf = read('.github/workflows/carousels-review.yml');
  assert.match(wf, /^  workflow_dispatch:\s*$/m);
  assert.doesNotMatch(wf, /^  (pull_request|schedule|workflow_run):/m, 'it loads the carousels\' pictures from the live site: not on a schedule and not on every pull request');
  const push = /^  push:\s*\n    paths:\s*\n((?:      - .+\n)+)/m.exec(wf);
  assert.ok(push, 'a push trigger limited to paths');
  assert.deepEqual(push[1].trim().split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim()), ['scripts/carousels-review.js', '.github/workflows/carousels-review.yml']);
  assert.match(wf, /permissions:\s*\n\s*contents: read/);
  assert.doesNotMatch(wf, /secrets\./, 'it reads no secret');
  assert.doesNotMatch(wf, /wrangler deploy|supabase|git push/i);
  assert.match(wf, /node scripts\/carousels-review\.js "\$SITE_URL" carousels-shots/);
});

test('the review script reads no secret, tries real finger swipes, and its IMG| lines decode back into the pictures', () => {
  const src = read('scripts/carousels-review.js');
  assert.doesNotMatch(src, /process\.env|SERVICE_ROLE|apikey/i);
  assert.match(src, /Input\.dispatchTouchEvent/, 'real touch events, not scrollLeft');
  for (const mode of ['focus', 'hero', 'center']) assert.match(src, new RegExp(mode + ':'), mode + ' has its reference shape');
  assert.match(src, /elan-car-arrow/, 'it checks that no arrow is left');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-review-'));
  const bytes = Buffer.from('not-a-real-jpeg-but-bytes-123');
  const b64 = bytes.toString('base64');
  const log = path.join(dir, 'run.log'), out = path.join(dir, 'out');
  fs.writeFileSync(log, [`2026-12-28T10:00:00Z IMG|hero-1-rest|1|2|${b64.slice(10)}`, 'noise', `2026-12-28T10:00:00Z IMG|hero-1-rest|0|2|${b64.slice(0, 10)}`].join('\n'));
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/carousels-review.js'), '--decode', log, out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readFileSync(path.join(out, 'hero-1-rest.jpg')), bytes);
});
