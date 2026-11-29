'use strict';
/* The store's own PICTURE, NOTES, OCCASIONS and its "new" / "coming soon" words for one product of a Shopify-style products.json, in the shape the
   catalog entry point and the content backfill expect (supabase/migrations/20261128205113_catalog_store_content.sql).

   The picture is the store's own CDN address, linked as it is (owner, 28 Nov 2026: "link to the store's picture directly"): nothing is copied or
   re-hosted. The version tail (?v=...) is dropped: it is a cache buster the store appends to the address, the plain address serves the current file.
   Notes, occasions and the new / coming-soon flags come from the merchant's own words (lib/catalog-describe.js); nothing here reads a price. */
const crypto = require('node:crypto');
const { describeProduct } = require('./catalog-describe.js');

// the bit of each key in the compact payload (tools/catalog-trial/gen_content.js); the order is part of the format
const NOTE_ORDER = ['oud', 'amber', 'cardamom', 'citrus', 'woody'];
const OCCASION_ORDER = ['date', 'daytime', 'evening', 'gift', 'work'];

// the key that links a store's product to its row in the database: the first 8 characters of md5("<store slug>/<product handle>")
const handleKey = (slug, handle) => crypto.createHash('md5').update(String(slug) + '/' + String(handle)).digest('hex').slice(0, 8);

// first picture of the product (the store's own order: position 1), as an https address without its version tail; null if it has none
function firstImage(product) {
  const list = Array.isArray(product && product.images) ? product.images : [];
  const sorted = list.filter((i) => i && typeof i.src === 'string').slice().sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
  for (const im of sorted) {
    const base = im.src.split('?')[0].split('#')[0].trim();
    if (/^https:\/\/[^\s/]+\/\S+$/.test(base)) return base;
  }
  return null;
}

const mask = (keys, order) => order.reduce((m, k, i) => (keys.includes(k) ? m | (1 << i) : m), 0);
const unmask = (m, order) => order.filter((_, i) => (m >> i) & 1);

// sections: [{title, handle}] the product is in (the store's own sections, only the TITLE is read)
function contentFor(product, sections, opts = {}) {
  const d = describeProduct({
    title: product.title,
    description: product.body_html,
    sections: sections || [],
    tags: product.tags || [],
    createdAt: product.created_at,
    now: opts.now,
    newWithinDays: opts.newWithinDays,
  });
  return {
    image: firstImage(product),
    notes: d.notes,
    occasions: d.occasions,
    newArrival: d.newArrival,
    comingSoon: d.comingSoon,
    reasons: d.reasons,
  };
}

module.exports = { NOTE_ORDER, OCCASION_ORDER, handleKey, firstImage, contentFor, mask, unmask };
