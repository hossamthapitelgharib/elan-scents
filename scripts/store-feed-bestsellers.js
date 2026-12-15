#!/usr/bin/env node
'use strict';
/* DRY RUN of the "best sellers" load (owner, 12–15 Dec 2026). From a GitHub runner (the Claude sandbox cannot reach the stores): reads every section of the two trial
   stores, keeps the ones the platform's own word list calls "best sellers" (lib/catalog-describe.js, decided with the owner 13 Dec), reads the products of those
   sections IN THE STORE'S ORDER, and runs each product through the very same `describeProduct` the real link uses, so the count is what the real load would send.
   It reads no secret, writes nothing anywhere (no database, no file but the log) and never fails the run.

   Env: FEEDS_DIR   folder of <store-slug>-page-<n>.json (scripts/store-feed-gap.js) to read the products' labels (tags) from
        ITEMS_FILE  the lines `ITEM|…` and `REJ|…` of tools/catalog-trial/print_items.py: what the platform's trial rules accept / refuse (optional)
   Lines:  SEC|<store>|<handle>|<title>|products=<n>|available=<n>     a section the word list accepts
           OUT|<store>|<handle>|<title>|products=<n>                    a section that has a best-sellers-looking word but is NOT accepted (the owner's exclusions and "contains" names)
           TAG|<store>|<label>|products=<n>                             a label (tag) the word list accepts
           BEST|<store>|<handle>|rank=<n|->|via=<sections / labels>|avail=<0|1>|accepted=<yes|no:<reason>>|<brand>|<name>|<size>
           DOOR|<store>|<json>                                          the minimal item for the ONE door (brand, name, size, price, available, product_url, best_seller, best_seller_rank) of an accepted flagged product
           SUM|<store>|flagged=<n>|accepted=<n>|accepted_available=<n>|refused=<n>|perfumes=<n>|brands=<n>|brand_list=<a;b;c>   */
const fs = require('fs');
const path = require('path');
const { describeProduct } = require('../lib/catalog-describe.js');

const STORES = [
  { slug: 'emarati-scents', name: 'Emarati Scents', base: 'https://emaratiscents.com' },
  { slug: 'afnan-egypt', name: 'Afnan Egypt', base: 'https://egypt.afnan.com' }
];
const FEEDS = process.env.FEEDS_DIR || 'feeds';
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; elan-catalog-check)', accept: 'application/json' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => String(s == null ? '' : s).replace(/[|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
// whether the platform's own rule calls a section title / a label "best sellers": asked of the real describeProduct, never re-implemented here
const isBest = (title, asTag) => describeProduct(asTag ? { text: '', tags: [title] } : { text: '', sections: [{ title }] }).bestSeller;
// a section that LOOKS like it is about sales, popularity or rating: what the owner should see even when the word list leaves it out
const LOOKS = /best|top|sell|sold|popular|trend|favou?rite|demand|loved|wanted|bought|buy|hot|sale|rated|مبيع|بيع|سيلر|شراء|طلب|رواج|رائج|شعبي|مفضل|ترند|تريند|تقييم/i;

async function get(url) {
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

// what the platform's trial rules accept or refuse (tools/catalog-trial/print_items.py)
function readItems() {
  const accepted = new Map(); // handle -> {brand, name, size, avail}
  const refused = new Map();  // handle -> reason
  const file = process.env.ITEMS_FILE;
  if (!file || !fs.existsSync(file)) return { accepted, refused, have: false };
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('ITEM|')) {
      try { const a = JSON.parse(line.slice(5)); accepted.set(a[6], { brand: a[0], name: a[1], size: a[2], price: a[3], avail: a[4] === 1, store: a[7] }); } catch (_) { /* skip */ }
    } else if (line.startsWith('REJ|')) {
      const p = line.split('|'); // REJ|store|handle|reasons|title
      refused.set(p[2], p[3] || 'other');
    }
  }
  return { accepted, refused, have: true };
}

function readFeedTags(slug) {
  const tags = new Map(); // handle -> [labels]
  if (!fs.existsSync(FEEDS)) return tags;
  for (const f of fs.readdirSync(FEEDS)) {
    const m = /^(.+)-page-\d+\.json$/.exec(f);
    if (!m || m[1] !== slug) continue;
    for (const p of JSON.parse(fs.readFileSync(path.join(FEEDS, f), 'utf8')).products || []) {
      tags.set(p.handle, Array.isArray(p.tags) ? p.tags : String(p.tags || '').split(',').map((t) => t.trim()).filter(Boolean));
    }
  }
  return tags;
}

(async () => {
  const { accepted, refused, have } = readItems();
  for (const st of STORES) {
    const sections = []; // collections the word list accepts
    const all = [];
    for (let n = 1; n <= 4; n++) {
      const d = await get(st.base + '/collections.json?limit=250&page=' + n);
      const cs = (d && d.collections) || [];
      all.push(...cs);
      if (cs.length < 250) break;
      await wait(300);
    }
    console.log('COLLECTIONS|' + st.slug + '|count=' + all.length);
    for (const c of all) {
      if (isBest(c.title, false)) { sections.push(c); continue; }
      if (LOOKS.test((c.title || '') + ' ' + (c.handle || ''))) {
        console.log('OUT|' + st.slug + '|' + clean(c.handle) + '|' + clean(c.title) + '|products=' + (c.products_count == null ? '?' : c.products_count));
      }
    }

    // the products of every accepted section, in the store's order (place = position, 1 = first)
    const bySection = new Map(); // product handle -> [{ title, handle, position }]
    for (const c of sections) {
      let pos = 0; let avail = 0; let total = 0;
      for (let n = 1; n <= 8; n++) {
        const d = await get(st.base + '/collections/' + c.handle + '/products.json?limit=250&page=' + n);
        const ps = (d && d.products) || [];
        for (const p of ps) {
          pos++; total++;
          if ((p.variants || []).some((v) => v && v.available)) avail++;
          bySection.set(p.handle, [...(bySection.get(p.handle) || []), { title: c.title, handle: c.handle, position: pos }]);
        }
        if (ps.length < 250) break;
        await wait(300);
      }
      console.log('SEC|' + st.slug + '|' + clean(c.handle) + '|' + clean(c.title) + '|products=' + total + '|available=' + avail);
    }

    // labels (tags) the word list accepts, from the stores' product pages
    const tags = readFeedTags(st.slug);
    const tagCount = new Map();
    for (const list of tags.values()) for (const t of list) if (isBest(t, true)) tagCount.set(t, (tagCount.get(t) || 0) + 1);
    for (const [t, n] of tagCount) console.log('TAG|' + st.slug + '|' + clean(t) + '|products=' + n);

    // every product a section or a label flags, through the real describeProduct
    const handles = new Set([...bySection.keys(), ...[...tags].filter(([, l]) => l.some((t) => isBest(t, true))).map(([h]) => h)]);
    let flagged = 0; let acc = 0; let accAvail = 0; let ref = 0;
    const perfumes = new Set(); const brands = new Set();
    for (const h of [...handles].sort()) {
      const d = describeProduct({ text: '', sections: bySection.get(h) || [], tags: tags.get(h) || [] });
      if (!d.bestSeller) continue;
      flagged++;
      const via = [...(bySection.get(h) || []).map((s) => s.handle + '#' + s.position), ...(tags.get(h) || []).filter((t) => isBest(t, true)).map((t) => 'label:' + t)].join(' / ');
      const it = accepted.get(h);
      let verdict = 'unknown';
      if (have) verdict = it ? 'yes' : 'no:' + (refused.get(h) || 'not in the trial rules output');
      if (it) { acc++; if (it.avail) accAvail++; perfumes.add(it.brand + '||' + it.name); brands.add(it.brand); } else if (have) ref++;
      // what the ONE door takes for this product, carrying ONLY what the load changes: the flag and the place (the store's own words) beside the price and availability the door always needs.
      // No gender, no description, no picture: a field not sent is not touched. Printed so the load can be tried and made from exactly these lines; this script itself writes nothing.
      if (it) {
        const door = { brand: it.brand, name: it.name, size_ml: it.size, price: it.price, available: it.avail, product_url: st.base + '/products/' + h, best_seller: true };
        if (d.bestSellerRank !== null) door.best_seller_rank = d.bestSellerRank;
        console.log('DOOR|' + st.slug + '|' + JSON.stringify(door));
      }
      console.log(['BEST', st.slug, clean(h), 'rank=' + (d.bestSellerRank == null ? '-' : d.bestSellerRank), 'via=' + via, 'avail=' + (it ? (it.avail ? 1 : 0) : '?'),
        'accepted=' + verdict, it ? clean(it.brand) : '', it ? clean(it.name) : '', it ? it.size : ''].join('|'));
    }
    console.log(['SUM', st.slug, 'flagged=' + flagged, 'accepted=' + acc, 'accepted_available=' + accAvail, 'refused=' + ref, 'perfumes=' + perfumes.size, 'brands=' + brands.size,
      'brand_list=' + [...brands].sort().join(';')].join('|'));
  }
})().catch((e) => console.log('ERR|fatal|' + String(e).slice(0, 200)));
