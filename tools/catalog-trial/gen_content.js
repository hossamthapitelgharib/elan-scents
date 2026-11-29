#!/usr/bin/env node
'use strict';
/* The store's own picture, notes, occasions and "new" / "coming soon" flags for the products that are ALREADY in the database. Writes NOTHING to any
   database: it reads the stores' public pages and prints a compact payload that a dry run (begin ... rollback) and then the real load take to
   public.catalog_apply_content (perfumes), store_bundles.image_url (bundles) and catalog_waiting_items (perfumes waiting for their brand card).

   Run:  CATALOG_FEEDS_DIR=feeds CATALOG_KEYS=keys.txt CATALOG_OUT=out node tools/catalog-trial/gen_content.js
   CATALOG_FEEDS_DIR : <store>-page-N.json (or <store>-products-page-N.json): the store's products.json pages;
                       <store>-section-*.json (or <store>-col-*.json): {handle, title, products:[{handle}]}, the store's own sections that were read
   CATALOG_KEYS      : lines "<P|B|W> <store slug> <key>,<key>,..." — the keys (lib/catalog-content.js handleKey) of what the database holds:
                       P = perfumes on sale, B = bundles, W = perfumes waiting for their brand card. A product that is in no list is not touched.
   CATALOG_NEW_DAYS  : optional; only if the store says nothing, a product created in the last N days counts as new (owner's fallback, off by default)
   Output (CATALOG_OUT): payload_<P|B|W>_<store>.txt, one line per product: key|picture|notes|occasions|flag
     picture   : the file name after the first line's "# <address prefix>" (a full address when it is elsewhere), empty when the store gave none
     notes / occasions : bit masks over NOTE_ORDER / OCCASION_ORDER (lib/catalog-content.js)
     flag      : 0 nothing, 1 the store says new, 2 the store says coming soon
   and prints the numbers. */
const fs = require('node:fs');
const path = require('node:path');
const { handleKey, contentFor, mask, NOTE_ORDER, OCCASION_ORDER } = require('../../lib/catalog-content.js');

const FEEDS = process.env.CATALOG_FEEDS_DIR || 'feeds';
const KEYS = process.env.CATALOG_KEYS || 'keys.txt';
const OUT = process.env.CATALOG_OUT || 'out';
const NEW_DAYS = process.env.CATALOG_NEW_DAYS ? Number(process.env.CATALOG_NEW_DAYS) : undefined;
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const files = (re) => fs.readdirSync(FEEDS).filter((f) => re.test(f)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const asList = (d) => (Array.isArray(d) ? d : Object.keys(d).every((k) => /^\d+$/.test(k)) ? Object.values(d) : d.products);

const wanted = { P: {}, B: {}, W: {} };
for (const line of fs.readFileSync(KEYS, 'utf8').split('\n')) {
  const m = line.trim().match(/^([PBW])\s+(\S+)\s+(\S+)$/);
  if (m) wanted[m[1]][m[2]] = new Set([...(wanted[m[1]][m[2]] || []), ...m[3].split(',').filter(Boolean)]);
}
const stores = [...new Set(['P', 'B', 'W'].flatMap((k) => Object.keys(wanted[k])))];
fs.mkdirSync(OUT, { recursive: true });

const report = {};
for (const store of stores) {
  const products = [];
  for (const f of files(new RegExp('^' + store + '-(?:products-)?page-\\d+\\.json$'))) products.push(...asList(readJson(path.join(FEEDS, f))));
  const memberOf = new Map();
  for (const f of files(new RegExp('^' + store + '-(?:section|col)-.*\\.json$'))) {
    const c = readJson(path.join(FEEDS, f));
    for (const p of c.products || []) memberOf.set(p.handle, [...(memberOf.get(p.handle) || []), { title: c.title || c.handle, handle: c.handle }]);
  }
  const byKey = new Map();
  for (const p of products) byKey.set(handleKey(store, p.handle), p);

  for (const kind of ['P', 'B', 'W']) {
    const keys = wanted[kind][store];
    if (!keys) continue;
    let prefix = null;
    const lines = [];
    const stat = { in_database: keys.size, found_in_feed: 0, not_in_feed: 0, with_picture: 0, with_notes: 0, with_occasions: 0, notes_total: 0, occasions_total: 0, new: 0, soon: 0 };
    const missing = [];
    for (const k of [...keys].sort()) {
      const p = byKey.get(k);
      if (!p) { stat.not_in_feed++; missing.push(k); continue; }
      stat.found_in_feed++;
      const c = contentFor(p, memberOf.get(p.handle) || [], { newWithinDays: NEW_DAYS });
      let pic = '';
      if (c.image) {
        const cut = c.image.lastIndexOf('/') + 1;
        if (prefix === null) { prefix = c.image.slice(0, cut); }
        pic = c.image.startsWith(prefix) ? c.image.slice(prefix.length) : c.image;
        stat.with_picture++;
      }
      const nm = kind === 'B' ? 0 : mask(c.notes, NOTE_ORDER);
      const om = kind === 'B' ? 0 : mask(c.occasions, OCCASION_ORDER);
      if (nm) stat.with_notes++;
      if (om) stat.with_occasions++;
      stat.notes_total += kind === 'B' ? 0 : c.notes.length;
      stat.occasions_total += kind === 'B' ? 0 : c.occasions.length;
      const flag = kind === 'B' ? 0 : c.comingSoon ? 2 : c.newArrival ? 1 : 0;
      if (flag === 1) stat.new++;
      if (flag === 2) stat.soon++;
      lines.push([k, pic, nm, om, flag].join('|'));
    }
    fs.writeFileSync(path.join(OUT, 'payload_' + kind + '_' + store + '.txt'), '# ' + (prefix || '') + '\n' + lines.join('\n') + '\n');
    report[kind + ' ' + store] = { ...stat, not_in_feed_keys: missing };
  }
}
console.log(JSON.stringify(report, null, 1));
