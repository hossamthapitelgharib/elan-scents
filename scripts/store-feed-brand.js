#!/usr/bin/env node
'use strict';
/* Reads, from a GitHub runner (the Claude sandbox cannot reach the stores), every product a trial store lists under a BRAND, by two independent routes, so the
   platform's holding of that brand can be set against what the store really shows:
     (1) the store's own sections (Shopify /collections.json, then /collections/<handle>/products.json) whose title or handle carries a word,
     (2) the store's whole products.json, any product whose handle, title, tags, type or description carries a word.
   Each product prints with the verdict of the owner's own rule (lib/catalog-classify.js): bundle yes / review / no, and why. It reads no secret, writes nothing anywhere
   and never fails the run.

   Usage:  node scripts/store-feed-brand.js [store-slug] [word,word,...]      (defaults: emarati-scents  ibraq,qurashi)
   Lines:  COLL|<store>|<handle>|<title>|store says <n>|read <n>
           PROD|<store>|<via>|<handle>|avail=<0|1>|price=<min>|variants=<n>|<product_type>|bundle=<yes|review|no>|<title>|tags=<…>|why=<…>
           SUM|<store>|via_section=<n>|via_text=<n>|union=<n> */
const { classifyProduct } = require('../lib/catalog-classify.js');

const STORES = { 'afnan-egypt': 'https://egypt.afnan.com', 'emarati-scents': 'https://emaratiscents.com' };
const slug = process.argv[2] || 'emarati-scents';
const words = String(process.argv[3] || 'ibraq,qurashi').toLowerCase().split(',').map((w) => w.trim()).filter(Boolean);
const base = STORES[slug];
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; elan-catalog-check)', accept: 'application/json' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => String(s == null ? '' : s).replace(/[|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
const has = (s) => { const t = String(s || '').toLowerCase().replace(/[-_]+/g, ' '); return words.some((w) => t.includes(w)); };

async function json(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.ok) return await r.json();
      console.log('ERR|' + url + '|status ' + r.status);
      if (r.status === 404) return null;
    } catch (e) { console.log('ERR|' + url + '|' + String(e).slice(0, 120)); }
    await wait(1500 * attempt);
  }
  return null;
}
async function pages(urlOf, key, max) {
  let all = [];
  for (let n = 1; n <= max; n++) {
    const d = await json(urlOf(n));
    const rows = d && d[key] ? d[key] : [];
    if (!rows.length) break;
    all = all.concat(rows);
    await wait(300);
  }
  return all;
}
const line = (via, p, sections) => {
  const vs = Array.isArray(p.variants) ? p.variants : [];
  const prices = vs.map((v) => Number(v && v.price)).filter((x) => Number.isFinite(x));
  const tags = Array.isArray(p.tags) ? p.tags : String(p.tags || '').split(',');
  const r = classifyProduct({ title: p.title, description: p.body_html, sections: sections || [], tags, variants: vs.map((x) => x.title) });
  return ['PROD', slug, via, clean(p.handle), 'avail=' + (vs.some((v) => v && v.available) ? 1 : 0), 'price=' + (prices.length ? Math.min(...prices) : ''), 'variants=' + vs.length,
    clean(p.product_type), 'bundle=' + r.bundle, clean(p.title).slice(0, 70), 'tags=' + clean(tags.join(',')).slice(0, 80), 'why=' + clean((r.reasons || []).join(' ; ')).slice(0, 120)].join('|');
};

(async () => {
  if (!base) { console.log('ERR|unknown store ' + slug); return; }
  const seen = new Map();
  let viaSection = 0, viaText = 0;
  const cols = await pages((n) => base + '/collections.json?limit=250&page=' + n, 'collections', 10);
  for (const c of cols.filter((x) => has(x.handle) || has(x.title))) {
    const prods = await pages((n) => base + '/collections/' + c.handle + '/products.json?limit=250&page=' + n, 'products', 10);
    console.log(['COLL', slug, c.handle, clean(c.title), 'store says ' + c.products_count, 'read ' + prods.length].join('|'));
    for (const p of prods) if (!seen.has(p.handle)) { seen.set(p.handle, { p, via: 'section:' + c.handle, sections: [{ title: c.title, handle: c.handle }] }); viaSection++; }
  }
  const all = await pages((n) => base + '/products.json?limit=250&page=' + n, 'products', 20);
  for (const p of all) {
    const text = [p.handle, p.title, p.product_type, Array.isArray(p.tags) ? p.tags.join(' ') : p.tags, String(p.body_html || '').replace(/<[^>]+>/g, ' ')].join(' ');
    if (has(text) && !seen.has(p.handle)) { seen.set(p.handle, { p, via: 'text', sections: [] }); viaText++; }
  }
  for (const { p, via, sections } of seen.values()) console.log(line(via, p, sections));
  console.log(['SUM', slug, 'via_section=' + viaSection, 'via_text=' + viaText, 'union=' + seen.size, 'store_products=' + all.length].join('|'));
})().catch((e) => { console.log('ERR|fatal|' + String(e).slice(0, 200)); });
