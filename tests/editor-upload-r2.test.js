'use strict';
// A picture the owner uploads from the editor goes into our R2 bucket and the library keeps only the relative address /media/<key>
// (owner 2026-12-18/19: Supabase Storage's free transfer quota was exceeded; the bytes stay exactly as chosen).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const store = require('../lib/media-store.js');
const media = require('../railway/editor-media.js');
const editorHost = require('../railway/editor-host.js');

const SB = 'https://sb.example.test';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(300)]);
const SESSION = { token: 'admin-token' };

function fakeBucket() { return { puts: [], deletes: [], fail: false, async get() { return null; }, async head() { return null; }, async put(key, value, options) { if (this.fail) throw new Error('boom'); this.puts.push({ key, bytes: Buffer.from(value), options }); }, async delete(key) { this.deletes.push(key); } }; }
function env() { process.env.SUPABASE_URL = SB; process.env.SUPABASE_ANON_KEY = 'anon'; delete process.env.IMAGEKIT_PRIVATE_KEY; }
function fakeSupabase(log, recordStatus) {
  const real = global.fetch;
  global.fetch = async (u, o) => {
    log.push({ url: String(u), method: (o && o.method) || 'GET', body: o && typeof o.body === 'string' ? o.body : undefined });
    const status = String(u).startsWith(SB + '/rest/v1/media_library') ? (recordStatus || 201) : 200;
    return { ok: status < 300, status, json: async () => ({}), text: async () => '' };
  };
  return () => { global.fetch = real; };
}
test.afterEach(() => { store.setBucket(null); });

test('a picture is stored in the bucket as it is, and the library row keeps only the relative address', async () => {
  env(); const log = []; const restore = fakeSupabase(log); const bucket = fakeBucket(); store.setBucket(bucket);
  try {
    const out = await media.upload(SESSION, PNG, 'image/png', 'صورة.png', 'banner');
    assert.equal(out.status, 200);
    assert.match(out.url, /^\/media\/uploads\/\d{4}\/[0-9a-f]{20}\.png$/);
    assert.equal(bucket.puts.length, 1);
    assert.deepEqual(bucket.puts[0].bytes, PNG, 'the bytes of the original, never redrawn');
    assert.equal('/media/' + bucket.puts[0].key, out.url);
    assert.equal(bucket.puts[0].options.httpMetadata.contentType, 'image/png');
    assert.equal(log.some((c) => c.url.includes('/storage/v1/object/')), false, 'nothing goes to Supabase Storage');
    const row = JSON.parse(log.find((c) => c.url === SB + '/rest/v1/media_library' && c.method === 'POST').body);
    assert.equal(row.file_url, out.url);
    assert.equal(row.storage_path, bucket.puts[0].key);
    assert.equal(row.size_bytes, PNG.length);
    assert.equal(row.category, 'banner');
    // the card face of a section is stored and used but not listed in the library (owner 2026-12-09)
    const before = log.length; const face = await media.upload(SESSION, PNG, 'image/png', 'x.png', 'section', true);
    assert.equal(face.status, 200);
    assert.equal(log.length, before, 'no library row, no other call');
    assert.equal(bucket.puts.length, 2);
  } finally { restore(); }
});

test('a picture the library cannot record is taken out of the bucket again, and a refusing bucket falls back to Supabase', async () => {
  env(); let log = []; let restore = fakeSupabase(log, 500); const bucket = fakeBucket(); store.setBucket(bucket);
  try {
    const out = await media.upload(SESSION, PNG, 'image/png', 'a.png', 'banner');
    assert.equal(out.status, 502); assert.equal(out.error, 'library_record_failed');
    assert.deepEqual(bucket.deletes, [bucket.puts[0].key], 'nothing keeps a file nobody lists');
  } finally { restore(); }
  log = []; restore = fakeSupabase(log); bucket.fail = true; bucket.puts.length = 0;
  try {
    const out = await media.upload(SESSION, PNG, 'image/png', 'a.png', 'banner');
    assert.equal(out.status, 200);
    assert.match(out.url, /^https:\/\/sb\.example\.test\/storage\/v1\/object\/public\/site-media\/uploads\/\d{4}\/[0-9a-f]{20}\.png$/, 'the older home still works when the bucket does not');
  } finally { restore(); }
});

test('the size a picture may have through the server follows the bucket, and a video is never sent through it', () => {
  env();
  const c = { imagekitPrivateKey: '' };
  assert.equal(media.uploadLimitFor(c, 'image/png'), media.MAX_BYTES, 'no bucket: the old 10 MB');
  assert.equal(editorHost.uploadLimit(), media.MAX_BYTES + 1);
  store.setBucket(fakeBucket());
  assert.equal(media.MAX_BUCKET_BYTES, 25 * 1024 * 1024);
  assert.equal(media.uploadLimitFor(c, 'image/png'), media.MAX_BUCKET_BYTES);
  assert.equal(media.uploadLimitFor(c, 'video/mp4'), media.MAX_VIDEO_BYTES);
  assert.equal(editorHost.uploadLimit(), media.MAX_BUCKET_BYTES + 1);
  assert.equal(media.uploadLimitFor({ imagekitPrivateKey: 'k' }, 'image/png'), media.MAX_BUCKET_BYTES, 'the bucket comes before ImageKit');
});

test('a picture of 12 MB (over the old limit) is accepted by the server once the bucket is there', async () => {
  env(); const log = []; const restore = fakeSupabase(log); const bucket = fakeBucket(); store.setBucket(bucket);
  try {
    const big = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(12 * 1024 * 1024)]);
    const out = await media.upload(SESSION, big, 'image/png', 'big.png', 'hero');
    assert.equal(out.status, 200);
    assert.equal(bucket.puts[0].bytes.length, big.length);
    const tooBig = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(media.MAX_BUCKET_BYTES)]);
    assert.equal((await media.upload(SESSION, tooBig, 'image/png', 'huge.png', 'hero')).status, 413, 'past the bucket limit it is the direct-upload path that takes it');
  } finally { restore(); }
});

test('the editor page tells the picker how much the server takes only when the bucket is there, and its script hash still covers it', () => {
  env();
  const hashOf = (code) => "'sha256-" + crypto.createHash('sha256').update(code).digest('base64') + "'";
  const flag = /window\.ELAN_MEDIA_SERVER_BYTES=(\d+);/;
  let page = editorHost.buildPage();
  assert.equal(flag.test(page.html), false, 'no bucket: the page is exactly what it was');
  store.setBucket(fakeBucket());
  page = editorHost.buildPage();
  assert.equal(Number(flag.exec(page.html)[1]), media.MAX_BUCKET_BYTES);
  const injected = /<script>(window\.ELAN_EDITOR_SITE_ORIGIN=[^<]*)<\/script>/.exec(page.html)[1];
  assert.ok(page.csp.includes(hashOf(injected)), 'the policy allows the script that carries it');
});
