'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { keysOf, check, SUPABASE_PUBLIC } = require('../scripts/media-migration-check.js');

const KEY = 'uploads/2026/0123456789abcdef0123.png';
const BYTES = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 251));
const SITE = 'https://shop.example.test';

function fakeFetch(mode) {
  return async (url, init) => {
    const headers = (init && init.headers) || {};
    if (String(url).startsWith(SUPABASE_PUBLIC)) return new Response(BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
    if (mode === 'redirect') return new Response(null, { status: 302, headers: { location: SUPABASE_PUBLIC + KEY } });
    if (headers['if-none-match']) return new Response(null, { status: 304 });
    const body = mode === 'altered' ? Buffer.concat([BYTES.subarray(0, 299), Buffer.from([1])]) : BYTES;
    const common = { 'content-type': 'image/png', 'cache-control': mode === 'nocache' ? 'public, max-age=60' : 'public, max-age=31536000, immutable', etag: '"x"' };
    if (headers.range) return new Response(body.subarray(0, 100), { status: 206, headers: common });
    return new Response(body, { status: 200, headers: common });
  };
}

test('keys are read from either kind of address and listed once', () => {
  const text = JSON.stringify({ a: SUPABASE_PUBLIC + KEY, b: '/media/' + KEY, c: '/media/uploads/2026/ffffffffffffffffffff.mp4', d: '/assets/x.png' });
  assert.deepEqual(keysOf(text), [KEY, 'uploads/2026/ffffffffffffffffffff.mp4']);
  const design = fs.readFileSync(path.join(__dirname, '..', 'design', 'home.json'), 'utf8');
  assert.ok(keysOf(design).length > 0 || /\/media\//.test(design) === false);
});

test('a copy identical to the original passes, and every kind of difference is named', async () => {
  const run = async (mode) => (await check(SITE, [KEY], { fetch: fakeFetch(mode) }))[0];
  const ok = await run('same'); assert.equal(ok.ok, true, ok.notes.join()); assert.equal(ok.bytes, 300);
  assert.match((await run('altered')).notes.join(), /bytes differ/);
  assert.match((await run('redirect')).notes.join(), /redirect to Supabase/);
  assert.match((await run('nocache')).notes.join(), /not cached for a year/);
});

test('with the Supabase original gone, the bucket copy is judged on its own', async () => {
  /* Supabase answers a file it no longer holds with 400 (its body says statusCode 404); other hosts say 404 */
  const gone = (mode, status) => async (url, init) => {
    if (String(url).startsWith(SUPABASE_PUBLIC)) return new Response('{}', { status: status || 404 });
    return fakeFetch(mode)(url, init);
  };
  const run = async (mode) => (await check(SITE, [KEY], { fetch: gone(mode) }))[0];
  const ok = await run('same');
  assert.equal(ok.ok, true, ok.notes.join()); assert.equal(ok.compared, false); assert.equal(ok.bytes, 300);
  assert.match((await run('nocache')).notes.join(), /not cached for a year/);
  assert.match((await run('redirect')).notes.join(), /redirect to Supabase/);
  const as400 = (await check(SITE, [KEY], { fetch: gone('same', 400) }))[0];
  assert.equal(as400.ok, true, as400.notes.join()); assert.equal(as400.compared, false);
  const missing = (await check(SITE, [KEY], { fetch: async () => new Response('{}', { status: 404 }) }))[0];
  assert.equal(missing.ok, false); assert.match(missing.notes.join(), /answered 404/);
});
