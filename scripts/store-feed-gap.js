#!/usr/bin/env node
'use strict';
/* Reads the PUBLIC product pages (Shopify `products.json`) of the two trial stores from a GitHub runner (the Claude sandbox cannot reach them) and prints one
   text line per product, so the stores' real catalogs can be set against what the platform holds (store_products, the waiting room, bundles).
   It reads no secret, writes nothing anywhere and never fails the run.

   Usage: node scripts/store-feed-gap.js            (FEEDS_DIR=<folder> also saves the raw pages there)
   Lines:  FEED|<store>|<handle>|avail=<0|1>|price=<min>|variants=<n>|imgs=<n>|<vendor>|<product_type>|<title, 50 characters>
           SUM|<store>|products=<n>|available=<n>|pages=<n>
           HASH|<store>|<md5(handle) first 8>   (a short key to compare with SQL: left(md5(handle), 8)) */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// When FEEDS_DIR is set the raw pages are also written there as <store>-page-<n>.json ({"products": [...]}), the shape tools/catalog-trial/extract.py reads.
const FEEDS_DIR = process.env.FEEDS_DIR || '';

const STORES = [
  { slug: 'afnan-egypt', base: 'https://egypt.afnan.com' },
  { slug: 'emarati-scents', base: 'https://emaratiscents.com' }
];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => String(s == null ? '' : s).replace(/[|\r\n]+/g, ' ').trim();

async function page(base, n) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(base + '/products.json?limit=250&page=' + n, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; elan-catalog-check)', accept: 'application/json' } });
      if (r.ok) return (await r.json()).products || [];
      console.log('ERR|' + base + '|page ' + n + '|status ' + r.status);
    } catch (e) { console.log('ERR|' + base + '|page ' + n + '|' + String(e).slice(0, 120)); }
    await wait(1500 * attempt);
  }
  return null;
}

(async () => {
  for (const st of STORES) {
    let all = [];
    let pages = 0;
    for (let n = 1; n <= 20; n++) {
      const rows = await page(st.base, n);
      if (rows === null) break;
      pages++;
      if (!rows.length) break;
      all = all.concat(rows);
      if (FEEDS_DIR) { fs.mkdirSync(FEEDS_DIR, { recursive: true }); fs.writeFileSync(path.join(FEEDS_DIR, st.slug + '-page-' + n + '.json'), JSON.stringify({ products: rows })); }
      await wait(400);
    }
    let avail = 0;
    for (const p of all) {
      const vs = Array.isArray(p.variants) ? p.variants : [];
      const a = vs.some((v) => v && v.available) ? 1 : 0;
      avail += a;
      const prices = vs.map((v) => Number(v && v.price)).filter((x) => Number.isFinite(x));
      console.log(['FEED', st.slug, clean(p.handle), 'avail=' + a, 'price=' + (prices.length ? Math.min(...prices) : ''), 'variants=' + vs.length,
        'imgs=' + (Array.isArray(p.images) ? p.images.length : 0), clean(p.vendor), clean(p.product_type), clean(p.title).slice(0, 50)].join('|'));
    }
    console.log(['SUM', st.slug, 'products=' + all.length, 'available=' + avail, 'pages=' + pages].join('|'));
    for (const p of all) console.log('HASH|' + st.slug + '|' + crypto.createHash('md5').update(String(p.handle || '')).digest('hex').slice(0, 8));
  }
})().catch((e) => { console.log('ERR|fatal|' + String(e).slice(0, 200)); });
