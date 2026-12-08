/* Measures the backdrop of the stores' real product pictures with the SAME function the storefront uses (img-white.js `analyse`), so the thresholds are set
   on data. Runs on a GitHub runner (the Claude sandbox cannot reach the stores' CDN). Needs `sharp` on NODE_PATH and the public product pages in FEEDS_DIR
   (written by scripts/store-feed-gap.js). It reads only public pictures, writes nothing and never fails the run.

   Prints:  IMG|store|handle|action|why|r,g,b|flat|spread     one line per product (first picture)
            SUM|store|n|whiten=..|already-white=..|not-flat=..|dark=..|tinted=..|transparent=..|unreadable=..                                          */
'use strict';
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { analyse, probeUrl } = require('../img-white.js');

const dir = process.env.FEEDS_DIR || 'feeds';
const limit = Math.max(1, +process.env.SURVEY_LIMIT || 100000);

function products() {
  const out = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const m = /^(.+)-page-\d+\.json$/.exec(f);
    if (!m) continue;
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { continue; }
    for (const p of (j.products || [])) {
      const src = p.images && p.images[0] && p.images[0].src;
      if (src) out.push({ store: m[1], handle: p.handle, src });
    }
  }
  return out.slice(0, limit);
}

async function read(p) {
  const url = probeUrl(p.src, 'https://example.invalid/');
  if (!url) return { action: 'keep', why: 'host', r: 0, g: 0, b: 0, flat: 0, spread: 0 };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return { action: 'keep', why: 'unreadable', r: 0, g: 0, b: 0, flat: 0, spread: 0 };
    const buf = Buffer.from(await res.arrayBuffer());
    const { data, info } = await sharp(buf).resize({ width: 48, withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return analyse(data, info.width, info.height);
  } catch (e) {
    return { action: 'keep', why: 'unreadable', r: 0, g: 0, b: 0, flat: 0, spread: 0 };
  }
}

(async () => {
  const list = products();
  const sums = {};
  let next = 0;
  const workers = Array.from({ length: 8 }, async () => {
    while (next < list.length) {
      const p = list[next++];
      const r = await read(p);
      console.log(['IMG', p.store, p.handle, r.action, r.why, [r.r, r.g, r.b].join(','), r.flat.toFixed(2), r.spread].join('|'));
      const s = (sums[p.store] = sums[p.store] || { n: 0 });
      s.n++;
      s[r.why] = (s[r.why] || 0) + 1;
    }
  });
  await Promise.all(workers);
  for (const [store, s] of Object.entries(sums)) {
    console.log('SUM|' + store + '|' + s.n + '|' + Object.entries(s).filter(([k]) => k !== 'n').map(([k, v]) => k + '=' + v).join('|'));
  }
})().catch((e) => { console.log('SURVEYFAIL|' + (e && e.message)); });
