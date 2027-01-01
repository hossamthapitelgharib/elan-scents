#!/usr/bin/env node
'use strict';
/* From a GitHub runner (the Claude sandbox cannot reach the stores): turns chosen products of the stores' PUBLIC pages into the items the ONE door
   public.catalog_receive_items takes, WITH the content a linked store sends (picture, the store's description as it is, notes, occasions, new / coming soon,
   offer sections, best-seller section and place), read by the very same code the real link uses (lib/catalog-intake.js prepareOne). It writes nothing anywhere and never fails the run.

   Env: FEEDS_DIR  folder of <store-slug>-page-<n>.json written by scripts/store-feed-gap.js
        ITEMS_FILE the lines `ITEM|<json [brand, name, size_ml, price, available 1/0, gender, handle, store]>` of tools/catalog-trial/print_items.py
        HANDLES    comma-separated product handles to turn into items (nothing is printed when it is empty)
        FORCE_BRAND  optional: the brand text to give a handle the trial rules left out only for "no brand on the page" (the owner's own decision, when the
                     store itself lists the product under that brand's section). Such a handle still has to pass every other gate of the rules (a plain perfume,
                     a size that its page states without conflict, a price); what it fails is printed as REFUSED with the reasons. The page as the extractor
                     read it is printed as REC for review. EXTRACTED_FILE is the extractor's extracted.json (default work/extracted.json).
   Lines: DOOR|<json item>   (product_url is added; one line per handle)   DOORSUM|<count>|<bytes>   NOHANDLE|<handle>
          REC|<handle>|<kind>|<flags>|<size>|<size source>|<conc>|<gender>|<name>|<price>|<available>   REFUSED|<handle>|<reasons> */
const fs = require('fs');
const path = require('path');
const { prepareOne } = require('../lib/catalog-intake.js');

const FEEDS = process.env.FEEDS_DIR || 'feeds';
const HANDLES = String(process.env.HANDLES || '').split(',').map((s) => s.trim()).filter(Boolean);
const FORCE_BRAND = String(process.env.FORCE_BRAND || '').trim();
const BASE = { 'Afnan Egypt': ['afnan-egypt', 'https://egypt.afnan.com'], 'Emarati Scents': ['emarati-scents', 'https://emaratiscents.com'] };
// only the store's sections whose name can carry a flag the platform reads (new / soon / offers / best sellers / gift ...): the others say nothing the rules use
const SECTION_WORDS = /new|soon|coming|deal|sale|offer|best|sell|sold|gift|bundle|set\b|must|latest|arrival|launch|discount|hot|popular|trend|favou?rite|demand|loved|wanted|ordered|buy|مبيع|بيع|سيلر|شراء|طلب|رواج|رائج|شعبي|مفضل|ترند|تريند/i;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; elan-catalog-check)', accept: 'application/json' } });
      if (r.ok) return await r.json();
    } catch (_) { /* retry */ }
    await wait(1200 * i);
  }
  return null;
}

(async () => {
  if (!HANDLES.length) return;
  const itemsByHandle = new Map();
  for (const line of fs.readFileSync(process.env.ITEMS_FILE || 'items.txt', 'utf8').split('\n')) {
    if (!line.startsWith('ITEM|')) continue;
    const a = JSON.parse(line.slice(5));
    itemsByHandle.set(a[6], a);
  }
  const extractedBy = new Map();
  const extractedFile = process.env.EXTRACTED_FILE || 'work/extracted.json';
  if (FORCE_BRAND && fs.existsSync(extractedFile)) {
    for (const recs of Object.values(JSON.parse(fs.readFileSync(extractedFile, 'utf8')))) for (const r of recs) extractedBy.set(r.handle, r);
  }
  const raw = new Map();
  for (const f of fs.readdirSync(FEEDS)) {
    const m = /^(.+)-page-\d+\.json$/.exec(f);
    if (!m) continue;
    for (const p of JSON.parse(fs.readFileSync(path.join(FEEDS, f), 'utf8')).products) raw.set(m[1] + '/' + p.handle, p);
  }
  // the store's sections that matter, with the handles they hold
  const sections = {};
  for (const slug of new Set(Object.values(BASE).map((b) => b[0]))) {
    const base = Object.values(BASE).find((b) => b[0] === slug)[1];
    const list = await get(base + '/collections.json?limit=250');
    sections[slug] = new Map();
    for (const c of (list && list.collections) || []) {
      if (!SECTION_WORDS.test((c.title || '') + ' ' + (c.handle || ''))) continue;
      for (let n = 1; n <= 4; n++) {
        const d = await get(base + '/collections/' + c.handle + '/products.json?limit=250&page=' + n);
        const ps = (d && d.products) || [];
        // `position`: the product's place in this section as the store lists it (1 = first), read only for a best-sellers section
        ps.forEach((p, i) => sections[slug].set(p.handle, [...(sections[slug].get(p.handle) || []), { title: c.title, handle: c.handle, position: (n - 1) * 250 + i + 1 }]));
        if (ps.length < 250) break;
        await wait(300);
      }
    }
  }
  let bytes = 0;
  let n = 0;
  for (const h of HANDLES) {
    let a = itemsByHandle.get(h);
    if (!a && FORCE_BRAND) {
      const r = extractedBy.get(h);
      if (r) {
        const why = [];
        if (r.kind !== 'perfume') why.push('kind:' + r.kind);
        if (!r.size_ml) why.push('no size');
        if ((r.flags || []).includes('size-conflict')) why.push('size conflict');
        if ((r.flags || []).includes('brand-conflict')) why.push('brand conflict');
        if (!r.price || r.price <= 0) why.push('no price');
        // the store's own page name carries the size or the concentration after the name ("BLACK CARBON DIAMOND 150 ML", "PINK DIAMOND Eau de Parfum"): the size is its own field
        const name = String(r.name || r.title || '').replace(/[\u2018\u2019]/g, "'").replace(/\s*\b\d{2,3}\s*ML\b/ig, '').replace(/\s*[\u2013-]?\s*(?:extrait\s+de\s+parfum|eau\s+de\s+parfum)\s*$/i, '').replace(/\s+/g, ' ').trim();
        console.log('REC|' + [h, r.kind, (r.flags || []).join('+'), r.size_ml, r.size_src, r.conc, r.gender, name, r.price, r.available].join('|'));
        if (why.length) {
          console.log('REFUSED|' + h + '|' + why.join('+'));
          const pg = raw.get((BASE[r.store] || [''])[0] + '/' + h);
          if (pg) {
            const text = String(pg.body_html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            console.log('REFUSEDBODY|' + h + '|' + text.slice(0, 600));
            // every place the page says a volume in any form (the extractor reads only the header, a "SIZE:" line and the title): printed, never guessed from
            const hints = [...text.matchAll(/.{0,40}\b\d{1,3}(?:\.\d+)?\s*(?:ml|mL|ML|مل|ملل)\b.{0,30}/g)].map((m) => m[0].trim());
            const opts = (pg.variants || []).map((v) => [v.title, v.option1, v.option2, v.option3].filter(Boolean).join('/'));
            console.log('SIZEHINTS|' + h + '|text=' + JSON.stringify(hints.slice(0, 6)) + '|variants=' + JSON.stringify(opts.slice(0, 4)) + '|title=' + String(pg.title || ''));
          }
          continue;
        }
        a = [FORCE_BRAND, name, Math.round(r.size_ml), r.price, r.available ? 1 : 0, r.gender || '', h, r.store];
      }
    }
    if (!a) { console.log('NOHANDLE|' + h); continue; }
    const [slug, base] = BASE[a[7]];
    const p = raw.get(slug + '/' + h);
    if (!p) { console.log('NOHANDLE|' + h); continue; }
    const item = prepareOne({
      brand: a[0], name: a[1], size_ml: a[2], price: a[3], available: a[4] === 1, gender: a[5] || undefined, product_url: base + '/products/' + h,
      words: { title: p.title, description: p.body_html || '', tags: Array.isArray(p.tags) ? p.tags : String(p.tags || '').split(',').map((t) => t.trim()).filter(Boolean),
        sections: sections[slug].get(h) || [], images: (p.images || []).map((i) => ({ src: i.src, position: i.position })), created_at: p.created_at }
    });
    const line = JSON.stringify(item);
    bytes += line.length; n++;
    console.log('DOOR|' + line);
  }
  console.log('DOORSUM|' + n + '|' + bytes);
})().catch((e) => { console.log('ERR|items|' + String(e).slice(0, 200)); });
