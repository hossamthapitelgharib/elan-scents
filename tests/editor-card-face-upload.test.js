const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const media = require('../railway/editor-media.js');

/* Owner, 9 Dec 2026: «الصور اللي بترفعها على وجه كارت السيكشن وكارت العطر مش لازم تتحفظ في المكتبة».
   A picture or a video put on the face of a section card or a perfume card is stored and used by the card, but it is not recorded in the media library
   (no media_library row). An upload from the library window or from the picker for a banner / image keeps being recorded, as before. */

const SB = 'https://sb.example.test';
const root = path.resolve(__dirname, '..');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(248, 7)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(240, 2)]);
const PATH = 'uploads/2026/0123456789abcdef0123';
const admin = { token: 'admin-token' };

function setEnv() {
  const previous = { url: process.env.SUPABASE_URL, anon: process.env.SUPABASE_ANON_KEY, fetch: global.fetch };
  process.env.SUPABASE_URL = SB; process.env.SUPABASE_ANON_KEY = 'anon-key-fake';
  return () => {
    global.fetch = previous.fetch;
    if (previous.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previous.url;
    if (previous.anon === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = previous.anon;
  };
}
/* a fake storage: it accepts an upload, answers the first bytes of a stored file, and records every call */
function fakeSupabase(stored) {
  const calls = [];
  global.fetch = async (url, init) => {
    url = String(url); init = init || {};
    const method = init.method || 'GET';
    calls.push({ url, method, body: init.body });
    if (method === 'POST' && url.startsWith(SB + '/storage/v1/object/site-media/')) return { ok: true, status: 200, json: async () => ({ Key: 'ok' }) };
    if (method === 'GET' && url.startsWith(SB + '/storage/v1/object/public/site-media/')) return new Response(stored.bytes.subarray(0, 256), { status: 206, headers: { 'content-range': 'bytes 0-255/' + stored.size } });
    if (method === 'POST' && url === SB + '/rest/v1/media_library') return { ok: true, status: 201, json: async () => ({}) };
    throw new Error('unexpected request ' + method + ' ' + url);
  };
  return calls;
}
const recorded = (calls) => calls.filter((c) => c.method === 'POST' && c.url === SB + '/rest/v1/media_library');

test('a picture sent through the server: with «skip» it is stored and answered with its address, and no library row is written', async () => {
  const restore = setEnv();
  try {
    let calls = fakeSupabase();
    const kept = await media.upload(admin, PNG, 'image/png', 'a.png', 'section', true);
    assert.equal(kept.status, 200);
    assert.match(kept.url, /^https:\/\/sb\.example\.test\/storage\/v1\/object\/public\/site-media\/uploads\/\d{4}\/[0-9a-f]{20}\.png$/);
    assert.equal(calls.filter((c) => c.url.startsWith(SB + '/storage/v1/object/site-media/')).length, 1, 'the file itself is stored');
    assert.equal(recorded(calls).length, 0, 'but no row is added to the media library');
    calls = fakeSupabase();
    assert.equal((await media.upload(admin, PNG, 'image/png', 'a.png', 'section')).status, 200);
    assert.equal(recorded(calls).length, 1, 'any other upload is recorded as before');
    calls = fakeSupabase();
    assert.equal((await media.upload(admin, PNG, 'image/png', 'a.png', 'section', false)).status, 200);
    assert.equal(recorded(calls).length, 1, '«skip» is only on when it is asked for');
  } finally { restore(); }
});

test('a direct upload (a video, or a big picture): with «skip» the stored file is checked and answered, and no library row is written', async () => {
  const restore = setEnv();
  try {
    let calls = fakeSupabase({ bytes: MP4, size: 20 * 1024 * 1024 });
    const r = await media.finishDirectUpload(admin, PATH + '.mp4', 'video/mp4', 'clip.mp4', '', true);
    assert.equal(r.status, 200);
    assert.equal(r.url, SB + '/storage/v1/object/public/site-media/' + PATH + '.mp4');
    assert.equal(recorded(calls).length, 0);
    calls = fakeSupabase({ bytes: MP4, size: 20 * 1024 * 1024 });
    assert.equal((await media.finishDirectUpload(admin, PATH + '.mp4', 'video/mp4', 'clip.mp4', '')).status, 200);
    assert.equal(recorded(calls).length, 1, 'without it the video is recorded as before');
    // a file that is not what it claims is still refused when it is not going to the library
    fakeSupabase({ bytes: PNG, size: 4000 });
    assert.equal((await media.finishDirectUpload(admin, PATH + '.mp4', 'video/mp4', 'x', '', true)).status, 415, 'the checks of the stored file do not depend on the library');
  } finally { restore(); }
});

test('the server routes read the flag: the header on an upload, and the field of the «done» call', () => {
  const host = fs.readFileSync(path.join(root, 'railway', 'editor-host.js'), 'utf8');
  assert.match(host, /media\.upload\(s, buf, type, name, String\(req\.headers\['x-media-category'\] \|\| ''\), String\(req\.headers\['x-media-library'\] \|\| ''\) === 'skip'\)/);
  assert.match(host, /media\.finishDirectUpload\(s, body\.path, type, String\(body\.name \|\| ''\), String\(body\.category \|\| ''\), body\.library === 'skip'\)/);
});

test('the editor sends it for every picture or video put on an element: nothing uploaded from the mouse menu or the picker is recorded in the library (owner, 2026-12-12)', () => {
  const client = fs.readFileSync(path.join(root, 'editor', 'editor-media.js'), 'utf8');
  assert.match(client, /headers\['X-Media-Library'\] = 'skip'/, 'a picture through the server');
  assert.match(client, /done\.library = 'skip'/, 'a direct upload');
  assert.match(client, /uploadDirect\(file, told, undefined, skipLibrary\) : await uploadPicture\(file, undefined, told, skipLibrary\)/, 'the picker passes it on for a video and for a picture');
  assert.match(client, /uploadDirect\(file, onProgress \|\| function \(\) \{\}, folder, skipLibrary\)/, 'a picture over 10 MB keeps it too');
  assert.match(client, /var url = await window\.elanPickMedia\(\);/, 'the mouse menu\'s «رفع صورة أو فيديو» asks for nothing special: the picker\'s own default is not to record');
  assert.match(client, /var skipLibrary = opts\.library !== true;/, 'the picker never records unless it is told to (nobody tells it to)');
  assert.doesNotMatch(client, /KEEPS_IN_LIBRARY|library: false/, 'no kind of element is left that is still recorded');
  assert.match(client, /ومش بيتسجّل في المكتبة/, 'the picker tells the owner the file is not kept in the library');
  assert.match(client, /حفظ العنصر في المكتبة/, 'and where the library is filled from');
  assert.match(client, /باقي حوالي/, 'the picker says how long is left');
  // the library window's upload goes through a different function and never sets it
  const library = fs.readFileSync(path.join(root, 'editor', 'editor-live-library.js'), 'utf8');
  assert.doesNotMatch(library, /skipLibrary|X-Media-Library/);
});
