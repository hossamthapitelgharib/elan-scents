'use strict';
// The owner editor's pictures are served from our own R2 bucket at /media/<key> (lib/media-store.js, owner 2026-12-18/19).
// A fake bucket that behaves like R2's Workers API stands in for the real one (conditional and range reads, error 10039, put/head/delete).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const store = require('../lib/media-store.js');

const root = path.resolve(__dirname, '..');
const SB = 'https://sb.example.test';
const KEY = 'uploads/2026/0123456789abcdef0123.png';
const URL_OF = (key) => 'https://shop.example.test/media/' + key;
const BYTES = Buffer.from(Array.from({ length: 200 }, (_, i) => i % 251));

class FakeBucket {
  constructor() { this.objects = new Map(); this.puts = []; this.gets = 0; this.failPut = false; this.failGet = false; }
  seed(key, bytes) { this.objects.set(key, { bytes: Buffer.from(bytes), httpEtag: '"etag-' + key.length + '-' + bytes.length + '"' }); }
  async head(key) { const o = this.objects.get(key); return o ? { size: o.bytes.length, httpEtag: o.httpEtag } : null; }
  async get(key, options) {
    this.gets += 1;
    if (this.failGet) throw new Error('internal error (10001)');
    const o = this.objects.get(key);
    if (!o) return null;
    const result = { size: o.bytes.length, httpEtag: o.httpEtag };
    const cond = options && options.onlyIf;
    if (cond && cond.get && cond.get('if-none-match') === o.httpEtag) return result;       // validators matched: no body
    let slice = o.bytes;
    if (options && options.range && options.range.get && options.range.get('range')) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(options.range.get('range'));
      let start; let end;
      if (m[1] === '') { start = Math.max(0, o.bytes.length - Number(m[2])); end = o.bytes.length - 1; }
      else { start = Number(m[1]); end = m[2] === '' ? o.bytes.length - 1 : Math.min(Number(m[2]), o.bytes.length - 1); }
      if (start >= o.bytes.length) throw new Error('The requested range is not satisfiable (10039)');
      slice = o.bytes.subarray(start, end + 1);
      result.range = { offset: start, length: slice.length };
    }
    result.body = new Response(slice).body;
    return result;
  }
  async put(key, value, options) {
    if (this.failPut) throw new Error('put failed');
    const bytes = Buffer.from(value);
    this.puts.push({ key, bytes, options });
    this.seed(key, bytes);
  }
  async delete(key) { this.objects.delete(key); }
}

const get = (key, headers, method) => new Request(URL_OF(key), { method: method || 'GET', headers: headers || {} });
const bytesOf = async (res) => Buffer.from(await res.arrayBuffer());

test('only the names the editor makes can be read through /media/', async () => {
  const bucket = new FakeBucket(); bucket.seed(KEY, BYTES);
  for (const bad of ['uploads/2026/short.png', 'uploads/2026/0123456789abcdef0123.svg', 'uploads/2026/0123456789ABCDEF0123.png', '../uploads/2026/0123456789abcdef0123.png', 'uploads/2026/0123456789abcdef0123.png/x', 'x/2026/0123456789abcdef0123.png', 'assets/hero.mp4', '']) {
    const res = await store.serve(get(bad), bucket, { supabaseUrl: SB });
    assert.equal(res.status, 404, bad);
  }
  assert.equal(store.keyOf('/media/' + KEY), KEY);
  assert.equal(store.keyOf('/media/uploads%2F2026%2F0123456789abcdef0123.png'), KEY, 'an encoded slash is still the same safe key');
  assert.equal(store.keyOf('/media/%E0%A4%A'), null, 'a broken escape is refused, not thrown');
  assert.equal(bucket.gets, 0, 'a refused name never reaches the bucket');
  assert.equal((await store.serve(new Request(URL_OF(KEY), { method: 'POST', body: 'x' }), bucket, { supabaseUrl: SB })).status, 405);
});

test('a stored picture is sent exactly as stored, kept by browsers for a year, with its own type', async () => {
  const bucket = new FakeBucket(); bucket.seed(KEY, BYTES);
  const res = await store.serve(get(KEY), bucket, { supabaseUrl: SB });
  assert.equal(res.status, 200);
  assert.deepEqual(await bytesOf(res), BYTES, 'byte for byte');
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(res.headers.get('content-length'), String(BYTES.length));
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.ok(res.headers.get('etag'));
  const types = { mp4: 'video/mp4', webm: 'video/webm', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };
  for (const [ext, type] of Object.entries(types)) {
    const key = 'uploads/2026/aaaaaaaaaaaaaaaaaaaa.' + ext; bucket.seed(key, BYTES);
    assert.equal((await store.serve(get(key), bucket, { supabaseUrl: SB })).headers.get('content-type'), type, ext);
  }
});

test('HEAD answers with the size and no body', async () => {
  const bucket = new FakeBucket(); bucket.seed(KEY, BYTES);
  const res = await store.serve(get(KEY, {}, 'HEAD'), bucket, { supabaseUrl: SB });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), String(BYTES.length));
  assert.equal((await bytesOf(res)).length, 0);
});

test('byte ranges (a video needs them) answer 206 with the right part, and 416 past the end', async () => {
  const bucket = new FakeBucket(); bucket.seed(KEY, BYTES);
  let res = await store.serve(get(KEY, { range: 'bytes=10-19' }), bucket, { supabaseUrl: SB });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 10-19/200');
  assert.equal(res.headers.get('content-length'), '10');
  assert.deepEqual(await bytesOf(res), BYTES.subarray(10, 20));
  res = await store.serve(get(KEY, { range: 'bytes=190-' }), bucket, { supabaseUrl: SB });
  assert.equal(res.headers.get('content-range'), 'bytes 190-199/200');
  res = await store.serve(get(KEY, { range: 'bytes=-5' }), bucket, { supabaseUrl: SB });
  assert.equal(res.headers.get('content-range'), 'bytes 195-199/200');
  assert.deepEqual(await bytesOf(res), BYTES.subarray(195));
  res = await store.serve(get(KEY, { range: 'bytes=500-600' }), bucket, { supabaseUrl: SB });
  assert.equal(res.status, 416);
  assert.equal(res.headers.get('content-range'), 'bytes */200');
  // a client that says "only if it is still this version" gets the whole file, which is always allowed
  res = await store.serve(get(KEY, { range: 'bytes=10-19', 'if-range': 'x' }), bucket, { supabaseUrl: SB });
  assert.equal(res.status, 200);
  assert.equal((await bytesOf(res)).length, 200);
});

test('a browser that already has the picture is told so (304)', async () => {
  const bucket = new FakeBucket(); bucket.seed(KEY, BYTES);
  const first = await store.serve(get(KEY), bucket, { supabaseUrl: SB });
  const res = await store.serve(get(KEY, { 'if-none-match': first.headers.get('etag') }), bucket, { supabaseUrl: SB });
  assert.equal(res.status, 304);
  assert.equal(res.headers.get('etag'), first.headers.get('etag'));
  assert.equal((await bytesOf(res)).length, 0);
});

test('a picture still only in Supabase is copied into the bucket once, byte for byte, then served from it', async () => {
  const bucket = new FakeBucket();
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return new Response(BYTES, { status: 200, headers: { 'content-type': 'image/png' } }); };
  let res = await store.serve(get(KEY), bucket, { supabaseUrl: SB, fetchImpl });
  assert.equal(res.status, 200);
  assert.deepEqual(await bytesOf(res), BYTES);
  assert.deepEqual(calls, [SB + '/storage/v1/object/public/site-media/' + KEY], 'asked Supabase for exactly that file');
  assert.equal(bucket.puts.length, 1);
  assert.deepEqual(bucket.puts[0].bytes, BYTES, 'the copy is the original bytes');
  assert.equal(bucket.puts[0].options.httpMetadata.contentType, 'image/png');
  assert.equal(bucket.puts[0].options.httpMetadata.cacheControl, 'public, max-age=31536000, immutable');
  res = await store.serve(get(KEY), bucket, { supabaseUrl: SB, fetchImpl });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1, 'the second visit never asks Supabase again');
});

test('when Supabase does not have the file either it is a 404, and any other trouble sends the visitor to the Supabase address', async () => {
  const origin = SB + '/storage/v1/object/public/site-media/' + KEY;
  const run = (fetchImpl, bucket) => store.serve(get(KEY), bucket || new FakeBucket(), { supabaseUrl: SB, fetchImpl });
  for (const status of [400, 404]) assert.equal((await run(async () => new Response('no', { status }))).status, 404, 'Supabase said ' + status);
  for (const [name, fetchImpl] of [
    ['Supabase 500', async () => new Response('x', { status: 500 })],
    ['Supabase unreachable', async () => { throw new Error('network'); }],
    ['file too big to hold here', async () => new Response(BYTES, { status: 200, headers: { 'content-length': String(store.MAX_COPY_BYTES + 1) } })]
  ]) {
    const res = await run(fetchImpl);
    assert.equal(res.status, 302, name);
    assert.equal(res.headers.get('location'), origin, name);
  }
  const broken = new FakeBucket(); broken.failPut = true;
  assert.equal((await run(async () => new Response(BYTES, { status: 200 }), broken)).status, 302, 'the bucket refusing the copy');
  const down = new FakeBucket(); down.failGet = true;
  assert.equal((await run(async () => new Response(BYTES, { status: 200 }), down)).status, 302, 'the bucket failing');
});

test('without a bucket the visitor goes to the Supabase address, and with no address either it is a 404', async () => {
  const res = await store.serve(get(KEY), null, { supabaseUrl: SB + '/' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), SB + '/storage/v1/object/public/site-media/' + KEY);
  assert.equal((await store.serve(get(KEY), null, {})).status, 404);
  assert.equal((await store.serve(get(KEY), {}, { supabaseUrl: SB })).status, 302, 'something that is not a bucket is not used');
});

test('the editor upload writes to, and «حذف نهائي» removes from, the bucket the Worker holds, and only for editor names', async () => {
  const bucket = new FakeBucket();
  store.setBucket(null);
  assert.equal(await store.put(KEY, BYTES, 'image/png'), false, 'no bucket: nothing is written');
  assert.equal(await store.remove(KEY), true, 'no bucket: nothing to remove');
  try {
    store.setBucket(bucket);
    assert.equal(await store.put('uploads/2026/not-a-key.png', BYTES, 'image/png'), false);
    assert.equal(await store.put(KEY, BYTES, 'image/png'), true);
    assert.equal(bucket.puts[0].options.httpMetadata.cacheControl, 'public, max-age=31536000, immutable');
    assert.equal(await store.remove('assets/hero.mp4'), false, 'a name that is not the editor\'s is never touched');
    assert.equal(await store.remove(KEY), true);
    assert.equal(bucket.objects.has(KEY), false);
    bucket.failPut = true;
    assert.equal(await store.put(KEY, BYTES, 'image/png'), false, 'a refused write is reported, not thrown');
  } finally { store.setBucket(null); }
});

test('the Node server (local run) sends /media/ to the Supabase copy; and the Worker serves it from its binding, ahead of the static files', async () => {
  const core = require('../cloudflare/worker-core.js');
  const registry = require('../cloudflare/api-registry.js');
  const bucket = new FakeBucket(); bucket.seed(KEY, BYTES);
  const assetCalls = [];
  const ASSETS = { async fetch(input) { assetCalls.push(new URL(new Request(input).url).pathname); return new Response('static', { status: 200 }); } };
  const deps = { api: registry.api, editorHost: registry.editorHost, editorFiles: {} };
  const saved = process.env.SUPABASE_URL;
  try {
    let res = await core.handleRequest(get(KEY), { ASSETS, MEDIA: bucket, SUPABASE_URL: SB }, {}, deps);
    assert.equal(res.status, 200);
    assert.deepEqual(await bytesOf(res), BYTES);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.ok(res.headers.get('x-content-type-options'), 'the Worker\'s usual security headers are on it');
    const realFetch = global.fetch;
    global.fetch = async () => new Response('no', { status: 404 });   // Supabase does not have it either
    try { res = await core.handleRequest(get('uploads/2026/aaaaaaaaaaaaaaaaaaaa.mp4', { range: 'bytes=0-9' }), { ASSETS, MEDIA: bucket, SUPABASE_URL: SB }, {}, deps); }
    finally { global.fetch = realFetch; }
    assert.equal(res.status, 404, 'a video that is nowhere is a 404 (the static-file range handler is not asked)');
    res = await core.handleRequest(get(KEY), { ASSETS, SUPABASE_URL: SB }, {}, deps);
    assert.equal(res.status, 302, 'before the bucket is bound the visitor still gets the picture, from Supabase');
    assert.equal(res.headers.get('location'), SB + '/storage/v1/object/public/site-media/' + KEY);
    assert.deepEqual(assetCalls.filter((p) => p.startsWith('/media/')), [], 'the static files were never asked');
  } finally { store.setBucket(null); if (saved === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = saved; }
});

test('the Node server answers /media/ with a redirect and nothing else', async () => {
  process.env.SUPABASE_URL = SB;
  const server = require('../railway/server.js');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    let res = await fetch(base + '/media/' + KEY, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), SB + '/storage/v1/object/public/site-media/' + KEY);
    res = await fetch(base + '/media/uploads/2026/x.png', { redirect: 'manual' });
    assert.equal(res.status, 404);
  } finally { server.close(); delete process.env.SUPABASE_URL; }
});

test('the Worker is configured for it: the bucket binding, and /media/* runs the Worker first', () => {
  const text = fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const cfg = JSON.parse(text);
  assert.deepEqual(cfg.r2_buckets, [{ binding: 'MEDIA', bucket_name: 'elan-media' }]);
  assert.ok(cfg.assets.run_worker_first.includes('/media/*'), 'without this the static layer would answer 404 for /media/ before the Worker is asked');
});

test('every list of file addresses the site accepts for a picture accepts /media/, and they stay equal', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const list = (src, name) => src.match(new RegExp(name + ' = \\[([\\s\\S]*?)\\];'))[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  const lists = [list(read('design-schema.js'), 'MEDIA_PREFIXES'), list(read('hero-early.js'), 'PREFIXES'), list(read('scripts/build-cloudflare.js'), 'HERO_PREFIXES')];
  for (const l of lists) assert.ok(l.includes('/media/'), l.join(' '));
  assert.deepEqual(lists[1], lists[0]); assert.deepEqual(lists[2], lists[0]);
  assert.equal(lists[2][1], 'https://sbgdtuqfrnfeggkwqtrw.supabase.co/storage/v1/object/public/site-media/', 'fetchHeroPictures reads the Supabase entry by this position');
  const schema = require('../design-schema.js');
  const picture = (image) => (schema.normalize({ version: 1, pages: { 'sec:brands': { blocks: [{ id: 'x-b', type: 'banner', title: { ar: 't' }, image }] } } }, { strict: false }).design.pages || {})['sec:brands'];
  const kept = (image) => { const page = picture(image); return !!(page && page.blocks.length && page.blocks[0].image === image); };
  assert.ok(kept('/media/' + KEY), 'a picture of the media bucket is a picture of the site');
  assert.equal(kept('/media/'), false, 'a bare prefix is not a file');
  assert.equal(kept('/media/../x.png'), false);
  assert.equal(kept('/media/' + KEY + '"onload="x'), false);
  assert.equal(kept('//evil.example/media/x.png'), false);
});
