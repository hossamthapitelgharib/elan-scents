/* Élan Scents — media for the owner editor: list the library and upload a picture or a video.
   Runs with the admin's own Supabase session (kept on the server), so the database and storage rules decide what is allowed.
   No service key is used here.
   A picture goes first into our own Cloudflare R2 bucket when the Worker has it (up to 25 MB through the server; lib/media-store.js serves it at /media/<key> and
   the library row keeps that relative address, owner 2026-12-18: Supabase Storage's free transfer quota was exceeded). Without the bucket:
   a picture up to 10 MB goes through the server. A video, and a picture over 10 MB (owner, 2026-12-04: «لايقبل جودة عالية»: a full-quality
   PNG of a phone or a design tool is often 12-30 MB), go straight from the browser to Supabase Storage: the server only signs the upload
   (signDirectUpload) and afterwards checks the stored file and records it in the library (finishDirectUpload), so the Worker never holds
   the file in memory and the only size limit is the storage bucket's own. */
const crypto = require('node:crypto');
const mediaStore = require('../lib/media-store.js');

const BUCKET = 'site-media';
const MAX_BYTES = 10 * 1024 * 1024;            // a picture sent through the server; a bigger one goes straight to storage (below)
/* A video: MP4 (H.264) or WebM, the two types the storage bucket accepts. 50 MB is the bucket's own ceiling (storage.buckets.file_size_limit
   of site-media, which Supabase enforces itself). To allow bigger videos raise that limit in Supabase (it may need a plan that allows it),
   then this number; nothing in the Worker depends on it. */
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
/* A picture sent straight to storage has the same ceiling: the bucket's. Bytes are stored exactly as chosen, never redrawn or re-saved. */
const MAX_IMAGE_DIRECT_BYTES = 50 * 1024 * 1024;
const DIRECT_PATH = /^uploads\/\d{4}\/[0-9a-f]{20}\.(mp4|webm|jpg|png|webp|gif|avif)$/;
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm' };
const TYPES = Object.assign({}, IMAGE_TYPES, VIDEO_TYPES);
/* The library window's twelve folders. A file uploaded from a folder is recorded in it (media_library.category); anything else, as before, is 'banners'. */
const FOLDERS = ['section', 'brand', 'store', 'perfume', 'banner', 'text', 'hero', 'image', 'video', 'occasion', 'note', 'text_block'];
const folderOf = (value) => (FOLDERS.indexOf(String(value || '')) !== -1 ? String(value) : 'banners');
const kindOf = (type) => (VIDEO_TYPES[type] ? 'video' : IMAGE_TYPES[type] ? 'image' : null);
const limitFor = (type) => (kindOf(type) === 'video' ? MAX_VIDEO_BYTES : MAX_BYTES);
/* With the R2 bucket (lib/media-store.js) a picture goes into it from the server: the Worker holds the file in memory while it does, so the limit is lower than the
   storage bucket's 50 MB; a bigger one still goes straight to Supabase (below). Without the bucket the older limits apply. */
const MAX_BUCKET_BYTES = mediaStore.MAX_COPY_BYTES;
const uploadLimitFor = (c, type) => (kindOf(type) !== 'image' ? limitFor(type) : mediaStore.getBucket() ? MAX_BUCKET_BYTES : c.imagekitPrivateKey ? MAX_IMAGE_DIRECT_BYTES : limitFor(type));
/* The most a file of this type may be when it goes straight to storage. */
const directLimitFor = (type) => (kindOf(type) === 'video' ? MAX_VIDEO_BYTES : kindOf(type) === 'image' ? MAX_IMAGE_DIRECT_BYTES : 0);
/* MP4 files whose first box declares one of these brands are plain video (not an AVIF/HEIC picture or audio-only file). */
const MP4_BRANDS = ['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'msdh', 'msnv', 'M4V '];

function cfg() {
  return {
    url: String(process.env.SUPABASE_URL || '').replace(/\/+$/, ''),
    anon: process.env.SUPABASE_ANON_KEY,
    imagekitPrivateKey: String(process.env.IMAGEKIT_PRIVATE_KEY || '').trim(),
    imagekitEndpoint: String(process.env.IMAGEKIT_URL_ENDPOINT || 'https://ik.imagekit.io/ntifme4dm').replace(/\/+$/, '')
  };
}
function headers(session, extra) { return Object.assign({ apikey: cfg().anon, Authorization: 'Bearer ' + session.token }, extra || {}); }

/* The bytes must really be the type (picture or video) that was claimed. */
function looksLike(buf, type) {
  if (!buf || buf.length < 12) return false;
  if (type === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (type === 'image/png') return buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (type === 'image/gif') return buf.slice(0, 4).toString('latin1') === 'GIF8';
  if (type === 'image/webp') return buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP';
  if (type === 'image/avif') return buf.slice(4, 12).toString('latin1') === 'ftypavif';
  if (type === 'video/mp4') return buf.slice(4, 8).toString('latin1') === 'ftyp' && MP4_BRANDS.indexOf(buf.slice(8, 12).toString('latin1')) !== -1;
  /* WebM is a Matroska (EBML) file whose header names the "webm" document type. */
  if (type === 'video/webm') return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3 && buf.slice(0, 64).toString('latin1').indexOf('webm') !== -1;
  return false;
}

async function list(session, offset, kind) {
  const c = cfg();
  if (!c.url || !c.anon) return { status: 503, error: 'supabase_service_configuration_missing' };
  const off = Math.max(0, Math.min(10000, Number(offset) || 0));
  let r;
  const filter = kind === 'video' ? 'file_type=eq.video' : kind === 'all' ? 'file_type=in.(image,video)' : 'file_type=eq.image';
  try { r = await fetch(c.url + '/rest/v1/media_library?select=id,file_url,file_type,title,category&' + filter + '&order=created_at.desc&limit=24&offset=' + off, { headers: headers(session) }); }
  catch (_) { return { status: 502, error: 'library_unreachable' }; }
  if (!r.ok) return { status: r.status === 401 || r.status === 403 ? r.status : 502, error: 'library_failed' };
  const rows = await r.json().catch(() => []);
  return { status: 200, items: (Array.isArray(rows) ? rows : []).map((x) => ({ id: x.id, url: x.file_url, kind: x.file_type === 'video' ? 'video' : 'image', title: x.title || '', category: x.category || '' })) };
}

const newPath = (ext) => 'uploads/' + new Date().getUTCFullYear() + '/' + crypto.randomBytes(10).toString('hex') + '.' + ext;
/* Every upload gets a new random name and is never replaced, so browsers may keep it for good. Without this header the storage server
   stores "no-cache" and every visitor asks it about the picture again on every visit before it can be drawn (a white hero on every opening). */
const FOREVER = 'max-age=31536000';
const publicUrl = (c, path) => c.url + '/storage/v1/object/public/' + BUCKET + '/' + path;

/* Adds the stored file to the media library. Returns an error answer, or null when it was recorded.
   `skip` (owner, 2026-12-09): the face of a section card or a perfume card is stored and used, but not listed in the library: nothing is recorded. */
async function record(session, c, url, path, type, size, fileName, folder, skip) {
  if (skip) return null;
  let row;
  try {
    row = await fetch(c.url + '/rest/v1/media_library', {
      method: 'POST', headers: headers(session, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
      body: JSON.stringify({ file_url: url, file_type: kindOf(type), source: 'device_upload', title: String(fileName || (kindOf(type) === 'video' ? 'فيديو' : 'صورة')).slice(0, 120), category: folderOf(folder), storage_path: path, mime_type: type, size_bytes: size, is_approved: true })
    });
  } catch (_) { return { status: 502, error: 'library_record_failed' }; }
  return row.ok ? null : { status: 502, error: 'library_record_failed' };
}

/* When configured, image bytes go to ImageKit and Supabase stores only the URL in media_library. */
async function uploadToImageKit(c, buf, type, fileName, folder) {
  if (!c.imagekitPrivateKey) return null;
  const body = new FormData();
  const safeName = String(fileName || 'image').replace(/[\\/\0\r\n]+/g, '-').slice(0, 180) || 'image';
  body.append('file', new Blob([buf], { type }), safeName);
  body.append('fileName', safeName);
  body.append('useUniqueFileName', 'true');
  body.append('folder', '/elan-scents/' + folderOf(folder));
  let response;
  try {
    response = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(c.imagekitPrivateKey + ':').toString('base64') },
      body
    });
  } catch (_) {
    return { status: 502, error: 'imagekit_unreachable' };
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.url !== 'string' || !/^https:\/\/ik\.imagekit\.io\//.test(result.url)) {
    return { status: 502, error: 'imagekit_upload_failed' };
  }
  return { status: 200, url: result.url, size: Number(result.size) || buf.length };
}

/* Our own R2 bucket (owner, 2026-12-18): the bytes are stored as they are under a new random name and served at /media/<key>. The library row keeps that
   relative address, so a move of the site to its own domain needs no change. Returns null when there is no bucket or it refused the file (the older stores follow). */
async function uploadToBucket(session, c, buf, type, fileName, folder, skip) {
  if (!mediaStore.getBucket()) return null;
  const key = newPath(TYPES[type]);
  if (!(await mediaStore.put(key, buf, type))) return null;
  const url = mediaStore.pathOf(key);
  const failed = await record(session, c, url, key, type, buf.length, fileName, folder, skip);
  if (failed) await mediaStore.remove(key); // not recorded in the library: nothing may keep pointing at a file nobody lists
  return failed || { status: 200, url };
}

/* A picture up to 10 MB, sent through the server. (A video, or a bigger picture, is too big for that: see signDirectUpload.) */
async function upload(session, buf, type, fileName, folder, skip) {
  const c = cfg();
  if (!c.url || !c.anon) return { status: 503, error: 'supabase_service_configuration_missing' };
  const ext = TYPES[type];
  if (!ext) return { status: 415, error: 'unsupported_type' };
  if (kindOf(type) === 'video') return { status: 415, error: 'video_needs_direct_upload' };
  if (!buf || !buf.length) return { status: 400, error: 'empty_file' };
  if (buf.length > uploadLimitFor(c, type)) return { status: 413, error: 'file_too_large' };
  if (!looksLike(buf, type)) return { status: 415, error: 'file_does_not_match_type' };
  const bucket = await uploadToBucket(session, c, buf, type, fileName, folder, skip);
  if (bucket) return bucket;
  const imagekit = await uploadToImageKit(c, buf, type, fileName, folder);
  if (imagekit) {
    if (imagekit.error) return imagekit;
    const failed = await record(session, c, imagekit.url, null, type, imagekit.size, fileName, folder, skip);
    return failed || { status: 200, url: imagekit.url };
  }
  const path = newPath(ext);
  let up;
  try { up = await fetch(c.url + '/storage/v1/object/' + BUCKET + '/' + path, { method: 'POST', headers: headers(session, { 'Content-Type': type, 'x-upsert': 'false', 'cache-control': FOREVER }), body: buf }); }
  catch (_) { return { status: 502, error: 'storage_unreachable' }; }
  if (!up.ok) return { status: up.status === 401 || up.status === 403 ? up.status : 502, error: 'upload_failed' };
  const url = publicUrl(c, path);
  const failed = await record(session, c, url, path, type, buf.length, fileName, folder, skip);
  return failed || { status: 200, url };
}

/* Step 1 of a direct upload (a video, or a picture the server would refuse for its size): a one-time signed address for a file path the
   server picks. The browser uploads to it directly, so nothing passes through the Worker. The signing runs as the admin's session, so
   only an admin can get one. */
async function signDirectUpload(session, type, size) {
  const c = cfg();
  if (!c.url || !c.anon) return { status: 503, error: 'supabase_service_configuration_missing' };
  if (!kindOf(type)) return { status: 415, error: 'unsupported_type' };
  const n = Number(size);
  if (!Number.isInteger(n) || n < 1) return { status: 400, error: 'empty_file' };
  if (n > directLimitFor(type)) return { status: 413, error: 'file_too_large' };
  const path = newPath(TYPES[type]);
  let r;
  try { r = await fetch(c.url + '/storage/v1/object/upload/sign/' + BUCKET + '/' + path, { method: 'POST', headers: headers(session, { 'Content-Type': 'application/json' }), body: '{}' }); }
  catch (_) { return { status: 502, error: 'storage_unreachable' }; }
  if (!r.ok) return { status: r.status === 401 || r.status === 403 ? r.status : 502, error: 'upload_failed' };
  const j = await r.json().catch(() => ({}));
  let u;
  try { u = new URL(c.url + '/storage/v1' + String((j && j.url) || '')); } catch (_) { return { status: 502, error: 'upload_failed' }; }
  // the address must be our own storage, for exactly the path asked for: never hand the browser anything else
  if (u.origin !== new URL(c.url).origin || u.pathname !== '/storage/v1/object/upload/sign/' + BUCKET + '/' + path || !u.searchParams.get('token')) return { status: 502, error: 'upload_failed' };
  return { status: 200, path, uploadUrl: u.toString(), apikey: c.anon };
}

/* The first `n` bytes of a response, without reading the rest of a large file. */
async function firstBytes(res, n) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader(); const parts = []; let got = 0;
    try { while (got < n) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value)); got += value.length; } }
    finally { try { await reader.cancel(); } catch (_) { /* already closed */ } }
    return Buffer.concat(parts).subarray(0, n);
  }
  return Buffer.from(await res.arrayBuffer()).subarray(0, n);
}

/* Step 2: the browser says the upload is done. Check what is really stored (size and the file's first bytes, which the browser could lie
   about) before it goes into the library; a file that fails is removed from storage again. */
async function finishDirectUpload(session, path, type, fileName, folder, skip) {
  const c = cfg();
  if (!c.url || !c.anon) return { status: 503, error: 'supabase_service_configuration_missing' };
  if (!kindOf(type)) return { status: 415, error: 'unsupported_type' };
  if (typeof path !== 'string' || !DIRECT_PATH.test(path) || !path.endsWith('.' + TYPES[type])) return { status: 400, error: 'invalid_path' };
  const url = publicUrl(c, path);
  let g;
  try { g = await fetch(url, { headers: { Range: 'bytes=0-255' } }); } catch (_) { return { status: 502, error: 'storage_unreachable' }; }
  if (g.status === 404 || g.status === 400) return { status: 404, error: 'upload_not_found' };
  if (!g.ok) return { status: 502, error: 'storage_unreachable' };
  const range = /\/(\d+)$/.exec(String(g.headers.get('content-range') || ''));
  const size = Number(range ? range[1] : g.status === 200 ? g.headers.get('content-length') : NaN);
  const head = await firstBytes(g, 256);
  if (!Number.isInteger(size) || size < 1) return { status: 502, error: 'upload_unverifiable' };
  const discard = async () => { try { await fetch(c.url + '/storage/v1/object/' + BUCKET + '/' + path, { method: 'DELETE', headers: headers(session) }); } catch (_) { /* best effort */ } };
  if (size > directLimitFor(type)) { await discard(); return { status: 413, error: 'file_too_large' }; }
  if (!looksLike(head, type)) { await discard(); return { status: 415, error: 'file_does_not_match_type' }; }
  const failed = await record(session, c, url, path, type, size, fileName, folder, skip);
  return failed || { status: 200, url };
}

/* The earlier names (the direct upload was for videos only): kept so nothing that calls them breaks. */
const signVideoUpload = signDirectUpload, finishVideoUpload = finishDirectUpload;

module.exports = { MAX_BUCKET_BYTES, FOLDERS, folderOf, list, upload, signDirectUpload, finishDirectUpload, signVideoUpload, finishVideoUpload, looksLike, kindOf, limitFor, uploadLimitFor, directLimitFor, MAX_BYTES, MAX_VIDEO_BYTES, MAX_IMAGE_DIRECT_BYTES, IMAGE_TYPES, VIDEO_TYPES, TYPES };
