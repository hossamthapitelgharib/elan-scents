'use strict';
/* Élan Scents — pictures and videos of the owner editor served from our own Cloudflare R2 bucket at /media/<key>.

   Why (owner, 2026-12-17/18): the card pictures were served from Supabase Storage, whose free plan caps transfer at 5 GB a month and was
   exceeded (251%). R2 has no transfer fee, and the bytes stay exactly as uploaded (no re-encoding, quality is not negotiable).
   The address /media/<key> is relative on purpose: when the site moves to its own domain on Cloudflare nothing saved in the design has to change.

   Three situations, all answered here:
   - the Worker has the bucket binding (env.MEDIA): the picture comes from R2 (byte ranges, validators, a year of caching);
   - the key is not in the bucket yet (a picture uploaded before the move): it is copied once from the Supabase public address, then served;
   - there is no binding (the Node server, tests, a deploy before the bucket exists): the visitor is sent to the Supabase address.
   Keys are the ones the editor creates (uploads/<year>/<20 hex>.<ext>), checked strictly: nothing else can be read through this route. */

const KEY = /^uploads\/\d{4}\/[0-9a-f]{20}\.(mp4|webm|jpg|png|webp|gif|avif)$/;
const TYPES = { mp4: 'video/mp4', webm: 'video/webm', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };
const PREFIX = '/media/';
const BUCKET = 'site-media'; // the Supabase Storage bucket the older pictures live in
/* Every stored name is random and never replaced, so a browser may keep the file for good. */
const FOREVER = 'public, max-age=31536000, immutable';
const SHORT = 'public, max-age=300';
const MISSING = 'public, max-age=60';
/* Copying an older picture from Supabase buffers it in the Worker (128 MB of memory): anything bigger is sent to Supabase instead. */
const MAX_COPY_BYTES = 25 * 1024 * 1024;

/* The bucket binding of the running Worker. It is one object for the life of the Worker (not request data), set at the start of each request
   so the editor upload code, which has no access to env, can write to it. */
let held = null;
function usable(bucket) {
  return !!bucket && typeof bucket.get === 'function' && typeof bucket.put === 'function' && typeof bucket.head === 'function';
}
function setBucket(bucket) { held = usable(bucket) ? bucket : null; }
function getBucket() { return held; }

/* "/media/uploads/2026/<hex>.png" → "uploads/2026/<hex>.png", or null when it is anything else. */
function keyOf(pathname) {
  const p = String(pathname || '');
  if (p.indexOf(PREFIX) !== 0) return null;
  let key;
  try { key = decodeURIComponent(p.slice(PREFIX.length)); } catch (_) { return null; }
  return KEY.test(key) ? key : null;
}
const typeOf = (key) => TYPES[String(key).slice(String(key).lastIndexOf('.') + 1)] || 'application/octet-stream';
const pathOf = (key) => PREFIX + key;
const originUrl = (supabaseUrl, key) => String(supabaseUrl || '').replace(/\/+$/, '') + '/storage/v1/object/public/' + BUCKET + '/' + key;

function plain(status, text, cache) {
  const headers = { 'Content-Type': 'text/plain; charset=utf-8' };
  if (cache) headers['Cache-Control'] = cache;
  return new Response(text, { status, headers });
}

function redirectToOrigin(supabaseUrl, key) {
  if (!supabaseUrl) return plain(404, 'Not found', MISSING);
  return new Response(null, { status: 302, headers: { Location: originUrl(supabaseUrl, key), 'Cache-Control': SHORT } });
}

/* Copies a picture that is still only in Supabase into the bucket. Returns 'ok', 'missing' (Supabase does not have it either),
   'big' (too large to buffer here) or 'failed'. */
async function copyFromOrigin(bucket, key, supabaseUrl, fetchImpl) {
  if (!supabaseUrl) return 'missing';
  let r;
  try { r = await fetchImpl(originUrl(supabaseUrl, key)); } catch (_) { return 'failed'; }
  if (r.status === 400 || r.status === 404) return 'missing';
  if (!r.ok) return 'failed';
  const declared = Number(r.headers.get('content-length') || 0);
  if (declared > MAX_COPY_BYTES) return 'big';
  let bytes;
  try { bytes = await r.arrayBuffer(); } catch (_) { return 'failed'; }
  if (bytes.byteLength > MAX_COPY_BYTES) return 'big';
  if (!bytes.byteLength) return 'missing';
  try { await bucket.put(key, bytes, { httpMetadata: { contentType: typeOf(key), cacheControl: FOREVER } }); } catch (_) { return 'failed'; }
  return 'ok';
}

/* The part of a stored object's range that was sent: R2 reports it as { offset, length } or { suffix }. */
function sentRange(range, size) {
  if (!range) return null;
  let offset; let length;
  if (typeof range.suffix === 'number') { length = Math.min(range.suffix, size); offset = size - length; }
  else { offset = range.offset || 0; length = typeof range.length === 'number' ? range.length : (typeof range.end === 'number' ? range.end - offset + 1 : size - offset); }
  return { offset, length: Math.min(length, size - offset) };
}

function headersFor(key, object) {
  const headers = new Headers();
  headers.set('Content-Type', typeOf(key)); // the extension is the authority, never what a client claimed
  headers.set('Cache-Control', FOREVER);
  headers.set('Accept-Ranges', 'bytes');
  if (object.httpEtag) headers.set('ETag', object.httpEtag);
  return headers;
}

async function serveFromBucket(request, bucket, key, ctx) {
  const wanted = request.headers.get('range');
  // A client holding part of a picture asks "is it still the same one?" in If-Range; answering with the whole file is always allowed.
  const useRange = !!wanted && !request.headers.get('if-range');
  if (request.method === 'HEAD') {
    const head = await bucket.head(key);
    if (!head) return null;
    const headers = headersFor(key, head);
    headers.set('Content-Length', String(head.size));
    return new Response(null, { status: 200, headers });
  }
  const options = { onlyIf: request.headers };
  if (useRange) options.range = request.headers;
  let object;
  try { object = await bucket.get(key, options); }
  catch (e) {
    // R2 refuses a range that starts after the end of the file (error code 10039); the standard answer is 416 with the real size.
    if (/\(10039\)\s*$/.test(String(e && e.message))) {
      const head = await bucket.head(key);
      if (!head) return null;
      const headers = headersFor(key, head);
      headers.set('Content-Range', 'bytes */' + head.size);
      return new Response(null, { status: 416, headers });
    }
    throw e;
  }
  if (!object) return null;
  const headers = headersFor(key, object);
  if (!object.body) return new Response(null, { status: 304, headers }); // the validators said the visitor already has it
  const part = useRange ? sentRange(object.range, object.size) : null;
  if (part) {
    headers.set('Content-Range', 'bytes ' + part.offset + '-' + (part.offset + part.length - 1) + '/' + object.size);
    headers.set('Content-Length', String(part.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(object.size));
  return new Response(object.body, { status: 200, headers });
}

/* GET/HEAD /media/<key>. Always answers with a Response (never throws). `bucket` is env.MEDIA or null. */
async function serve(request, bucket, options) {
  const o = options || {};
  const fetchImpl = o.fetchImpl || fetch;
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed');
  const key = keyOf(new URL(request.url).pathname);
  if (!key) return plain(404, 'Not found', MISSING);
  if (!usable(bucket)) return redirectToOrigin(o.supabaseUrl, key);
  try {
    let response = await serveFromBucket(request, bucket, key);
    if (response) return response;
    const copied = await copyFromOrigin(bucket, key, o.supabaseUrl, fetchImpl);
    if (copied === 'missing') return plain(404, 'Not found', MISSING);
    if (copied !== 'ok') return redirectToOrigin(o.supabaseUrl, key);
    response = await serveFromBucket(request, bucket, key);
    return response || redirectToOrigin(o.supabaseUrl, key);
  } catch (e) {
    console.error('media error', e && e.message);
    return redirectToOrigin(o.supabaseUrl, key);
  }
}

/* The editor upload: stores the bytes under `key` (a name from newKey). Returns true when the bucket has them. */
async function put(key, bytes, type) {
  if (!held || !KEY.test(key)) return false;
  try { await held.put(key, bytes, { httpMetadata: { contentType: type || typeOf(key), cacheControl: FOREVER } }); return true; }
  catch (e) { console.error('media put failed', e && e.message); return false; }
}

/* «حذف نهائي» of a library file: removes the stored copy (a name that is not one the editor makes is never touched). Returns true when it is gone or was never there. */
async function remove(key) {
  if (!held || !KEY.test(key)) return !held;
  try { await held.delete(key); return true; }
  catch (e) { console.error('media delete failed', e && e.message); return false; }
}

module.exports = { KEY, PREFIX, BUCKET, MAX_COPY_BYTES, FOREVER, setBucket, getBucket, keyOf, typeOf, pathOf, originUrl, serve, put, remove, usable };
