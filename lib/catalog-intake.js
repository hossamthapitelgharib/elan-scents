'use strict';
/* What a linked store sends to POST /api/store-catalog-sync, turned into the items the ONE door public.catalog_receive_items takes.

   A store may send an item in the door's own shape (brand, name, size_ml, price, stock_quantity, gender, available, currency, product_url, and the optional
   content fields image_url, description, note_keys, occasion_keys, new_arrival, coming_soon, best_seller, best_seller_rank, offers). It may also add `words`: the store's OWN words about
   the product, and the platform then reads the filters from them with the rules it already has (lib/catalog-describe.js, lib/catalog-classify.js), so a
   store does not have to know the platform's dictionaries:

     words: { title, description (html or text), tags: [..], sections: [ "name" | {title, handle, position} ], images: [ "https://.." | {src, position} ], created_at }

   * description  : the store's text, as plain text (markup only is removed), up to 20,000 characters;
   * image_url    : the store's own first picture, linked as it is (the version tail "?v=" dropped);
   * gender       : men / women / unisex only when the store's own words state it outright (header line, "Men / Women: .." line, section, label, title);
   * note_keys / occasion_keys : from the store's words only; accuracy before coverage (a store that says nothing gets nothing);
   * new_arrival / coming_soon : only when a section or a label is, as a whole, the store's word for it;
   * best_seller / best_seller_rank : only when a section or a label is, as a whole, the store's word for "the products that sell the most" (best sellers, best selling,
                     most sold, الأكثر مبيعًا, أفضل مبيعًا ... see BEST_NAME in lib/catalog-describe.js); the place is the product's `position` (1 = first) in that
                     section when the store gives it, and nothing is invented when it does not;
   * offers       : the store's sections or labels that carry an offer word, written as the store wrote them.
   An explicit field the store sent always wins over what is read from `words`. With `words`, a field that is read and finds nothing is sent as an empty
   array / false (the store said nothing about it NOW, so what the platform kept from this store is cleared); without `words` nothing is touched.
   Nothing here reads a price. The door validates every field again and refuses a bad item on its own, so a wrong value cannot reach the catalog. */
const { htmlToText, contentsList, OFFER_WORDS } = require('./catalog-classify.js');
const { describeProduct, genderOf } = require('./catalog-describe.js');
const { firstImage } = require('./catalog-content.js');

// The most items one call may carry. Reading the words of an item costs about 0.07 ms of processor time and the Worker's free plan gives 10 ms per request,
// so a call whose items carry `words` holds at most 25 of them; items that already carry their own filters (no `words`) go up to 100 per call.
const MAX_ITEMS = 100;
const MAX_WORDS_ITEMS = 25;
const MAX_DESCRIPTION = 20000;
const MAX_WORDS_TEXT = 200000;

const PERFUME_KEYS = ['kind', 'brand', 'name', 'size_ml', 'price', 'stock_quantity', 'gender', 'available', 'currency', 'product_url', 'image_url', 'description',
  'note_keys', 'occasion_keys', 'new_arrival', 'coming_soon', 'best_seller', 'best_seller_rank', 'offers'];
const BUNDLE_KEYS = ['kind', 'source_key', 'title', 'description', 'price', 'stock_quantity', 'available', 'currency', 'bundle', 'reasons', 'pieces', 'brand',
  'image_url', 'offers', 'product_url'];

const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const plain = (s) => String(s || '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
const list = (x, max) => (Array.isArray(x) ? x.slice(0, max) : []);
const text = (x, max) => (typeof x === 'string' ? x.slice(0, max) : '');

function cleanWords(w) {
  if (!isObject(w)) return null;
  return {
    title: text(w.title, 500),
    description: text(w.description, MAX_WORDS_TEXT),
    tags: list(w.tags, 50).filter((t) => typeof t === 'string').map((t) => t.slice(0, 200)),
    sections: list(w.sections, 50).map((s) => (typeof s === 'string' ? s.slice(0, 200)
      : isObject(s) ? { title: text(s.title, 200), handle: text(s.handle, 200), position: Number.isInteger(s.position) && s.position >= 1 && s.position <= 100000 ? s.position : undefined }
      : null)).filter(Boolean),
    images: list(w.images, 20).map((i) => (typeof i === 'string' ? { src: i } : isObject(i) ? { src: i.src, position: i.position } : null)).filter(Boolean),
    createdAt: typeof w.created_at === 'string' ? w.created_at : undefined,
  };
}

// the store's sections / labels that carry an offer word, as the store wrote them (the same rule as lib/catalog-classify.js)
function offerTitles(words) {
  const out = [];
  for (const s of words.sections) {
    const title = String(typeof s === 'string' ? s : s.title || s.handle || '').trim();
    const probe = typeof s === 'string' ? plain(s) : plain(s.title) + ' ' + plain(s.handle);
    if (title && OFFER_WORDS.test(probe) && !out.includes(title)) out.push(title);
  }
  for (const t of words.tags) {
    const title = t.trim();
    if (title && OFFER_WORDS.test(plain(title)) && !out.includes(title)) out.push(title);
  }
  return out;
}

function prepareOne(item) {
  if (!isObject(item)) return item;                       // the door refuses it on its own: not_an_object
  const isBundle = item.kind === 'bundle';
  const out = {};
  for (const k of (isBundle ? BUNDLE_KEYS : PERFUME_KEYS)) if (item[k] !== undefined) out[k] = item[k];
  const words = cleanWords(item.words);
  if (!words) return out;

  const body = words.description ? htmlToText(words.description) : '';
  if (out.description === undefined && body) out.description = body.slice(0, MAX_DESCRIPTION);
  if (out.image_url === undefined) {
    const img = firstImage({ images: words.images });
    if (img) out.image_url = img;
  }
  if (out.offers === undefined) out.offers = offerTitles(words);

  if (isBundle) {
    if (out.pieces === undefined && body) { const p = contentsList(body); if (p.length) out.pieces = p; }
    return out;
  }
  const d = describeProduct({ title: words.title || out.name, text: body, description: words.description, sections: words.sections, tags: words.tags, createdAt: words.createdAt });
  // the category (men / women / unisex) only when the store's own words state it; when they say nothing or disagree the platform's value is left as it is
  if (out.gender === undefined) {
    const g = genderOf({ title: words.title || out.name, text: body, sections: words.sections, tags: words.tags });
    if (g.gender) out.gender = g.gender;
  }
  if (out.note_keys === undefined) out.note_keys = d.notes;
  if (out.occasion_keys === undefined) out.occasion_keys = d.occasions;
  if (out.new_arrival === undefined) out.new_arrival = !!d.newArrival;
  if (out.coming_soon === undefined) out.coming_soon = !!d.comingSoon;
  // the store's own best-sellers section: said now (true) or not said now (false, which clears what the platform kept from this store); the place only when the store gave one
  if (out.best_seller === undefined) out.best_seller = !!d.bestSeller;
  if (out.best_seller !== false && out.best_seller_rank === undefined && d.bestSeller && d.bestSellerRank !== null) out.best_seller_rank = d.bestSellerRank;
  return out;
}

// items: the array a store sent. Returns { items } (same order and length, so the door's positions are the store's positions) or { error }.
function prepareItems(items) {
  if (!Array.isArray(items)) return { error: 'items_must_be_an_array' };
  if (items.length > MAX_ITEMS) return { error: 'too_many_items', max: MAX_ITEMS };
  if (items.filter((i) => isObject(i) && isObject(i.words)).length > MAX_WORDS_ITEMS) return { error: 'too_many_items_with_words', max: MAX_WORDS_ITEMS };
  return { items: items.map(prepareOne) };
}

module.exports = { MAX_ITEMS, MAX_WORDS_ITEMS, MAX_DESCRIPTION, PERFUME_KEYS, BUNDLE_KEYS, prepareItems, prepareOne, offerTitles };
