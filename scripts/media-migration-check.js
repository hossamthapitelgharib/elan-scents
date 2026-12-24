#!/usr/bin/env node
/* Élan Scents — proves that every picture the design uses comes out of the media bucket (/media/<key>) byte for byte as it is in Supabase.
   Usage: node scripts/media-migration-check.js [site address] [design file]
   For each file of the design it downloads the original from Supabase Storage and the copy from <site>/media/<key> (the first request also fills
   the bucket: lib/media-store.js copies a file it does not hold yet), and compares the SHA-256 of both, the type, and the headers a browser needs
   (one-year cache, ETag, a 304 for a browser that already has it, a byte range). It reads nothing secret and writes nothing but a report.
   Since 20 Dec 2026 the originals are gone from Supabase (owner's decision: the bucket on Cloudflare is the only copy). When Supabase answers
   400 or 404 for a file the check judges the bucket copy on its own: it must answer 200 with a picture, the one-year cache, an ETag, a 304 and a byte
   range, and it can no longer be compared with an original. While an original still exists it is compared byte for byte, as before.
   Run by .github/workflows/media-migration-check.yml by hand: with originals still in Supabase it loads every picture twice, which counts against
   the Supabase transfer quota. */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SUPABASE_PUBLIC = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/';
const KEY_RE = /uploads\/\d{4}\/[0-9a-f]{20}\.(?:mp4|webm|jpg|png|webp|gif|avif)/g;
const TIMEOUT_MS = 90000;

/* Every distinct file key the design names, whether it still carries the Supabase address or the /media/ one. */
function keysOf(text) {
  const keys = new Set();
  for (const m of String(text).matchAll(KEY_RE)) keys.add(m[0]);
  return [...keys].sort();
}

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

async function get(doFetch, url, headers) {
  try {
    const res = await doFetch(url, { redirect: 'manual', headers: headers || {}, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const bytes = res.status === 304 || res.status === 302 ? Buffer.alloc(0) : Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, bytes };
  } catch (error) {
    return { status: 0, headers: new Headers(), bytes: Buffer.alloc(0), error: String((error && error.message) || error).slice(0, 100) };
  }
}

/* Judges one file. Returns { key, ok, bytes, notes[] }; `notes` says what is wrong (empty when everything matches). */
async function checkOne(site, key, doFetch) {
  const notes = [];
  let original = await get(doFetch, SUPABASE_PUBLIC + key);
  const originalGone = original.status === 404 || original.status === 400;   /* Supabase answers a missing public file with 400 (statusCode 404 in the body), a plain 404 elsewhere */
  if (original.status !== 200 && !originalGone) return { key, ok: false, bytes: 0, notes: ['Supabase original answered ' + (original.status || original.error)] };
  const url = site + '/media/' + key;
  const copy = await get(doFetch, url);
  if (originalGone) original = copy; /* nothing to compare with: the copy is judged by what a browser needs from it */
  if (copy.status === 302) notes.push('served by redirect to Supabase, not by the bucket (is the binding there?)');
  else if (copy.status !== 200) notes.push('answered ' + (copy.status || copy.error));
  else {
    if (!copy.bytes.length) notes.push('the copy is empty');
    if (originalGone) {
      if (!/^(image|video)\//.test(copy.headers.get('content-type') || '')) notes.push('type ' + copy.headers.get('content-type') + ' is not a picture or a video');
    } else {
      if (sha(copy.bytes) !== sha(original.bytes)) notes.push('bytes differ from the original (' + copy.bytes.length + ' vs ' + original.bytes.length + ')');
      const type = (original.headers.get('content-type') || '').split(';')[0];
      if (type && copy.headers.get('content-type') !== type) notes.push('type ' + copy.headers.get('content-type') + ' instead of ' + type);
    }
    if (!/immutable/.test(copy.headers.get('cache-control') || '') || !/max-age=31536000/.test(copy.headers.get('cache-control') || '')) notes.push('not cached for a year');
    const etag = copy.headers.get('etag');
    if (!etag) notes.push('no ETag');
    else if ((await get(doFetch, url, { 'if-none-match': etag })).status !== 304) notes.push('a browser that has it is not told 304');
    const part = await get(doFetch, url, { range: 'bytes=0-99' });
    if (original.bytes.length > 100 && (part.status !== 206 || !part.bytes.equals(original.bytes.subarray(0, 100)))) notes.push('byte range 0-99 is wrong (' + part.status + ')');
  }
  return { key, ok: notes.length === 0, bytes: original.bytes.length, notes, compared: !originalGone };
}

async function check(site, keys, options) {
  const doFetch = (options && options.fetch) || fetch;
  const base = String(site).replace(/\/+$/, '');
  const results = new Array(keys.length);
  let next = 0;
  const workers = Array.from({ length: Math.min((options && options.concurrency) || 3, keys.length || 1) }, async () => {
    while (next < keys.length) { const i = next++; results[i] = await checkOne(base, keys[i], doFetch); }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  const site = process.argv[2] || 'https://elan-scents.hossamthapitelgharib.workers.dev';
  const file = process.argv[3] || path.join(__dirname, '..', 'design', 'home.json');
  const keys = keysOf(fs.readFileSync(file, 'utf8'));
  console.log('Checking ' + keys.length + ' files of ' + path.basename(file) + ' against ' + site + '\n');
  const results = await check(site, keys);
  const total = results.reduce((sum, r) => sum + r.bytes, 0);
  const bad = results.filter((r) => !r.ok);
  const lines = ['| file | MB | result |', '|---|---|---|'].concat(results.map((r) => '| ' + r.key + ' | ' + (r.bytes / 1048576).toFixed(2) + ' | ' + (r.ok ? (r.compared ? 'identical' : 'served well') : r.notes.join('; ')) + ' |'));
  const alone = results.filter((r) => r.compared === false).length;
  const summary = results.length - bad.length + ' of ' + results.length + ' fine (' + (total / 1048576).toFixed(1) + ' MB)' + (alone ? '; ' + alone + ' have no Supabase original any more and were judged by what a browser needs from the bucket copy' : '; the rest are identical to the Supabase original');
  console.log(lines.join('\n') + '\n\n' + summary);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## Media bucket check\n\n' + summary + '\n\n' + lines.join('\n') + '\n');
  for (const r of bad) console.log('::error title=' + r.key + '::' + r.notes.join('; '));
  process.exit(bad.length || !results.length ? 1 : 0);
}

if (require.main === module) main().catch((error) => { console.error(error); process.exit(1); });
module.exports = { keysOf, check, checkOne, SUPABASE_PUBLIC };
