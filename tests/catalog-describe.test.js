'use strict';
/* What the merchant's own words say about a perfume (lib/catalog-describe.js): notes, occasions, "new", "coming soon".
   The store pages are the public sample pages kept in tools/catalog-trial/fixtures (no customer data, no keys); the short texts are invented. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describeProduct: describe, genderOf } = require('../lib/catalog-describe.js');

const FIX = path.join(__dirname, '..', 'tools', 'catalog-trial', 'fixtures');
const page = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')).products;
const byTitle = (list, title) => list.find((p) => p.title === title);
const of = (p, extra = {}) => describe({ title: p.title, description: p.body_html, sections: [], tags: p.tags, ...extra });
const text = (t, extra = {}) => describe({ title: 'x', description: t, ...extra });

const afnan = page('afnan-egypt-page-1.json');
const emarati = page('emarati-scents-page-1.json').concat(page('emarati-scents-page-2.json'));

test('notes: read from the merchant\'s own note lists and prose (real store pages)', () => {
  // Afnan: "Top Notes: Bergamot, Oregano and Pepper / Middle: Amber, Labdanum / Base: Leather, Sandalwood, Patchouli and Oud"
  assert.deepEqual(of(byTitle(afnan, 'SUPREMACY INCENSE')).notes.sort(), ['amber', 'citrus', 'oud', 'woody']);
  // "Agarwood" is oud; saffron / lavender / musk / patchouli are not in the platform's dictionary
  assert.deepEqual(of(byTitle(afnan, 'SUPREMACY IN OUD 100 ML')).notes, ['oud']);
  // Emarati: "Notes: Top: Cardamom , Pepper / Base: Oud , Amber , Moss , Musk"
  assert.deepEqual(of(byTitle(emarati, 'SIMPLY OUD')).notes.sort(), ['amber', 'cardamom', 'oud']);
  // "Mandarin Orange" and "Amber" in the merchant's prose
  assert.deepEqual(of(byTitle(emarati, 'NEBRAS')).notes.sort(), ['amber', 'citrus']);
});

test('notes: only the merchant\'s explicit word counts; a perfume the merchant does not describe has none', () => {
  assert.deepEqual(text('').notes, []);
  assert.deepEqual(text('A lovely fragrance with vanilla and musk.').notes, []);
  // "orange flower / orange blossom" is a floral note, not citrus
  assert.deepEqual(text('Top: Pear. Heart: Orange Flower and Jasmine.').notes, []);
  assert.deepEqual(text('Heart: Orange Blossom').notes, []);
  assert.deepEqual(text('Top: Orange, Lemon').notes, ['citrus']);
  // the TITLE is not read: a name that contains a note word proves nothing about the contents
  assert.deepEqual(describe({ title: 'SUPREMACY IN OUD', description: 'A fresh scent.' }).notes, []);
  // Arabic words
  assert.deepEqual(text('نوتات من العود والعنبر والهيل').notes.sort(), ['amber', 'cardamom', 'oud']);
});

test('notes: each derived note says which word of the merchant it came from', () => {
  const r = text('Base: Sandalwood and Oud');
  assert.deepEqual(r.notes.sort(), ['oud', 'woody']);
  assert.equal(r.reasons.notes.oud.toLowerCase(), 'oud');
  assert.equal(r.reasons.notes.woody.toLowerCase(), 'sandalwood');
});

test('occasions: only what the merchant says (real store pages)', () => {
  // "Perfect for both day and night"
  assert.deepEqual(of(byTitle(afnan, 'SUPREMACY GALA - LUXURY COLLECTION')).occasions.sort(), ['daytime', 'evening']);
  // "an excellent choice for both everyday wear and evening occasions"
  assert.deepEqual(of(byTitle(emarati, 'THE KINGDOM (MEN)')).occasions.sort(), ['daytime', 'evening']);
  // "any occasion" names no occasion of the platform
  assert.deepEqual(of(byTitle(afnan, '9 AM - Pour Femme')).occasions, []);
  // a structured line "Time of use: Daily"
  assert.deepEqual(of(byTitle(emarati, 'SAPPHIRE by DKHOON')).occasions, ['daytime']);
});

test('occasions: work, date and gift need the merchant\'s explicit phrase; a gift SET is not a gift occasion', () => {
  assert.deepEqual(text('Ideal for the office and business meetings.').occasions, ['work']);
  assert.deepEqual(text('A romantic evening fragrance, made for date night.').occasions.sort(), ['date', 'evening']);
  assert.deepEqual(text('This makes a perfect gift for him.').occasions, ['gift']);
  assert.deepEqual(text('Gift Set: 100 ML + 12 ML + Shower Gel').occasions, []);
  assert.deepEqual(text('It works beautifully on skin.').occasions, []);
  assert.deepEqual(text('Updated on 11/11, the date is shown.').occasions, []);
  assert.deepEqual(text('للمكتب والاجتماعات').occasions, ['work']);
});

test('new: only a merchant section or label that IS the phrase says it; the product title and a section handle are never read', () => {
  const sec = (title, handle) => ({ title, handle: handle || title.toLowerCase().replace(/\s+/g, '-') });
  for (const name of ['New Arrivals', 'NEW IN', 'Latest Release', 'Latest', 'Just Landed', 'NewLaunch', 'وصل حديثًا', 'وصل حديثاً', 'إصدارات جديدة', 'أحدث الإصدارات'])
    assert.equal(describe({ title: 'x', description: '', sections: [sec(name)] }).newArrival, true, name);
  // every way of saying it counts (owner, 1 Dec 2026: «اخر اصدار = الاصدار الاخير = وصل حديثا = بعد طول انتظار = جديد = أول عرض في الأسواق … وغيره من التعبيرات اللي تحتوي على نفس الهدف»)
  for (const name of ['Latest Releases', 'The Latest Release', 'Last Release', 'Newest Release', 'New Releases', 'Latest Arrivals', 'Fresh Arrivals', 'Brand New', 'Newly Arrived', 'Recently Added', 'Just In', 'Just Launched',
    'Long Awaited', 'Long-Awaited Perfumes', 'The Wait Is Over', 'Finally Here', 'Worth the Wait', 'First in the Market', 'World Premiere', 'Debut', "What's New",
    'آخر إصدار', 'اخر الإصدارات', 'الإصدار الأخير', 'أحدث إصدار', 'جديد', 'جديدنا', 'وصل للتو', 'وصلنا مؤخرًا', 'أخيرًا وصل', 'بعد طول انتظار', 'طال انتظاره', 'أول عرض في الأسواق', 'لأول مرة في الأسواق', 'إطلاق جديد', 'أحدث الإطلاقات'])
    assert.equal(describe({ title: 'x', description: '', sections: [sec(name)] }).newArrival, true, name);
  for (const tag of ['new', 'New', 'NewLaunch', 'NEW ARRIVALS'])
    assert.equal(describe({ title: 'x', description: '', sections: [], tags: [tag] }).newArrival, true, tag);
  // ordinary sections and the title do not; a collection that merely has "new" in ITS OWN name is not a statement that its products are new
  for (const name of ['Best Sellers', 'Lattafa', 'For Him', 'Renew', 'Sunset', 'NEW IBRAQ SUMMER COLLECTION', 'The New Arah', 'New Zealand Honey', 'Newton', 'Last', 'Recent', 'Fresh', 'Fresh Citrus', 'Latest Trends in Oud', 'Debut Collection by Lattafa', 'الجديد في العود', 'أخيرا'])
    assert.equal(describe({ title: 'x', description: '', sections: [sec(name)] }).newArrival, false, name);
  assert.equal(describe({ title: 'THE NEW KING\'S BUNDLE', description: 'a new scent', sections: [] }).newArrival, false);
  assert.equal(describe({ title: 'x', description: '', tags: ['BFS_26', 'EDP', 'Mens', 'best'] }).newArrival, false);
  // the section HANDLE is a URL slug: "the-new-arah" would match a loose word search, and a handle never counts
  assert.equal(describe({ title: 'x', description: '', sections: [{ title: 'MAMLAKAT AL OUD', handle: 'the-new-arah' }] }).newArrival, false);
  assert.equal(describe({ title: 'x', description: '', sections: [{ title: 'Specials', handle: 'new-arrivals' }] }).newArrival, false);
});

test('coming soon: a merchant section or label that IS the phrase says it, and then the product is not "new"', () => {
  const sec = (title) => ({ title, handle: title.toLowerCase().replace(/\s+/g, '-') });
  for (const name of ['Coming Soon', 'Upcoming', 'Pre-Order', 'قريبًا', 'قريباً', 'إصدارات مرتقبة']) {
    const r = describe({ title: 'x', description: '', sections: [sec(name)] });
    assert.equal(r.comingSoon, true, name);
    assert.equal(r.newArrival, false, name);
  }
  for (const name of ['Soon After Dark', 'Upcoming Events Calendar', 'Preorder Policy']) assert.equal(describe({ title: 'x', description: '', sections: [sec(name)] }).comingSoon, false, name);
  const both = describe({ title: 'x', description: '', sections: [sec('New Arrivals'), sec('Coming Soon')] });
  assert.equal(both.comingSoon, true);
  assert.equal(both.newArrival, false);
  assert.equal(describe({ title: 'x', description: 'coming soon to our store', sections: [] }).comingSoon, false);
});

test('notes: a merchant label that IS a note ("Amber", "Woody", "Oud") gives that note; other families are not in the dictionary', () => {
  const r = describe({ title: 'x', description: '', tags: ['BFS_26', 'EDP', 'Amber', 'Woody', 'Floral', 'Fruity', 'Musk', 'Spicy'] });
  assert.deepEqual(r.notes.sort(), ['amber', 'woody']);
  assert.match(r.reasons.notes.amber, /label says: Amber/);
  assert.deepEqual(describe({ title: 'x', description: '', tags: ['Oud', 'Citrus'] }).notes.sort(), ['citrus', 'oud']);
  // a label that only CONTAINS the word is a collection name, not a note
  assert.deepEqual(describe({ title: 'x', description: '', tags: ['Oud Collection', 'AMBER NIGHTS', 'SUPREMACY IN OUD'] }).notes, []);
  // a label and the prose agree without duplicating the note
  assert.deepEqual(describe({ title: 'x', description: 'Base: Amber and Oud', tags: ['Amber'] }).notes.sort(), ['amber', 'oud']);
  // the real Afnan page: SUPREMACY INCENSE is tagged and described
  const p = byTitle(afnan, 'SUPREMACY INCENSE');
  assert.deepEqual(of(p).notes.sort(), ['amber', 'citrus', 'oud', 'woody']);
});

test('new by creation date: off unless the caller allows a window, and never for a "coming soon" product', () => {
  const now = '2026-11-28T10:00:00Z';
  const base = { title: 'x', description: '', sections: [], now };
  assert.equal(describe({ ...base, createdAt: '2026-11-20T00:00:00Z' }).newArrival, false);
  assert.equal(describe({ ...base, createdAt: '2026-11-20T00:00:00Z', newWithinDays: 30 }).newArrival, true);
  assert.equal(describe({ ...base, publishedAt: '2026-11-20T00:00:00Z', newWithinDays: 30 }).newArrival, true);
  assert.equal(describe({ ...base, createdAt: '2026-09-01T00:00:00Z', newWithinDays: 30 }).newArrival, false);
  assert.equal(describe({ ...base, createdAt: '2026-12-20T00:00:00Z', newWithinDays: 30 }).newArrival, false);
  assert.equal(describe({ ...base, createdAt: 'not a date', newWithinDays: 30 }).newArrival, false);
  assert.equal(describe({ ...base, sections: [{ title: 'Coming Soon' }], createdAt: '2026-11-20T00:00:00Z', newWithinDays: 30 }).newArrival, false);
});

test('a missing product or text answers nothing instead of failing', () => {
  for (const p of [undefined, null, {}, { description: null }]) {
    const r = describe(p);
    assert.deepEqual([r.notes, r.occasions, r.newArrival, r.comingSoon], [[], [], false, false]);
  }
});

test('the category (men / women / unisex) is read only from what the merchant\'s words state outright', () => {
  // the header line of a description: NAME – EDP – SIZE – GENDER [By BRAND]
  assert.equal(genderOf({ title: 'Zahwa', description: '<p>ZAHWA – Eau de Parfum – 100 ML – Women By ASSAF ━━ DESCRIPTION</p>' }).gender, 'women');
  assert.equal(genderOf({ title: 'x', description: 'NAME – EDP – 100 ML – Pour Homme' }).gender, 'men');
  // a structured line
  assert.equal(genderOf({ title: 'x', description: 'Men / Women: Unisex' }).gender, 'unisex');
  assert.equal(genderOf({ title: 'x', description: 'Gender: Men' }).gender, 'men');
  // the merchant's own sections and labels (whole word), in Arabic too
  assert.equal(genderOf({ title: 'x', tags: ['رجالي'] }).gender, 'men');
  assert.equal(genderOf({ title: 'x', sections: [{ title: 'Women', handle: 'women' }] }).gender, 'women');
  assert.equal(genderOf({ title: 'x', tags: ['للجنسين'] }).gender, 'unisex');
  // the title when it says it with a preposition ("pour femme"), never a bare name such as "Journey Woman"
  assert.equal(genderOf({ title: '9 AM - Pour Femme' }).gender, 'women');
  assert.equal(genderOf({ title: 'Journey Woman' }).gender, null);
});

test('the category: words that disagree, or say nothing, give no category (unknown is better than wrong)', () => {
  assert.equal(genderOf({ title: 'x', tags: ['Men', 'unisex'] }).gender, null);
  assert.match(genderOf({ title: 'x', tags: ['Men', 'Women'] }).reason, /disagree/);
  assert.equal(genderOf({ title: 'x', description: 'A warm amber perfume for every day' }).gender, null);
  assert.equal(genderOf({}).gender, null);
  assert.equal(genderOf(undefined).gender, null);
  // a tag that only CONTAINS the word is not the word (a collection name is not a statement)
  assert.equal(genderOf({ title: 'x', tags: ['Best sellers for men and women'] }).gender, null);
});

test('best sellers: a section or label whose WHOLE name says "sells the most" counts, in every phrasing (owner, 12 Dec 2026: «أكثر مبيعا = أفضل مبيعا = best seller = أي عبارة بهذا المعنى»)', () => {
  const sec = (title) => ({ title, handle: title.toLowerCase().replace(/\s+/g, '-') });
  const said = (name) => describe({ title: 'x', description: '', sections: [sec(name)] });
  for (const name of ['Best Sellers', 'Best-Sellers', 'best seller', 'BestSellers', 'Bestseller', 'best selling', 'Best Selling Perfumes', 'Top Sellers', 'Top Selling', 'Top 10 Best Sellers',
    'Most Sold', 'Most Sold Perfumes', 'Highest Selling', 'Hot Sellers', 'Fast Selling', 'Most Bought', 'Most Purchased', 'Our Best Sellers', 'The Best Sellers Collection', 'All Time Best Sellers',
    'الأكثر مبيعًا', 'الأكثر مبيعاً', 'أكثر مبيعا', 'أفضل مبيعًا', 'الأفضل مبيعا', 'الأعلى مبيعًا', 'أفضل المبيعات', 'أعلى المبيعات', 'الأكثر بيعًا', 'أكثر العطور مبيعا', 'العطور الأكثر مبيعا',
    'المنتجات الأكثر مبيعًا', 'منتجاتنا الأكثر مبيعا', 'عطورنا الأفضل مبيعًا', 'بيست سيلر', 'بست سيلرز',
    // 13 Dec 2026 (owner): best buy, trending, most popular, favourites say the same thing as "best seller"
    'Best Buy', 'Best Buys', 'Most Popular', 'Popular', 'Popular Perfumes', 'Trending', 'Trending Now', 'Now Trending', "What's Trending", 'Top 10 Trending', 'Most Ordered', 'Most Wanted',
    'Most Requested', 'In Demand', 'Most Loved', 'Favorites', 'Favourites', 'Customer Favorites', "Customers' Favourites", 'Fan Favorites', "People's Favorites", 'Our Favorites',
    'الأكثر رواجًا', 'الأكثر طلبًا', 'الأكثر شعبية', 'الأكثر شراءً', 'أفضل شراء', 'الأكثر تفضيلا', 'الرائج', 'الرائجة', 'ترند', 'التريند', 'المفضلة', 'مفضلة العملاء', 'مفضل لدى العملاء', 'العطور الرائجة'])
    assert.equal(said(name).bestSeller, true, name);
  for (const tag of ['bestseller', 'Best Sellers', 'الأكثر مبيعا'])
    assert.equal(describe({ title: 'x', description: '', sections: [], tags: [tag] }).bestSeller, true, 'label ' + tag);
  // "Sale" is a deal (the offers rule) and "Top Rated" is a rating (it stays as the database has it); a name that merely CONTAINS a phrase is a collection with its own name
  for (const name of ['Top Rated', 'Highest Rated', 'Best Sales', 'Hot Sales', 'Sale', 'Selling', 'Seller', 'New Arrivals', 'Best Oud', 'Trending Oud', 'Popular Brands',
    'Best Sellers of Oud', 'Bestseller Oud Collection', 'Lattafa Best Sellers', 'Lattafa Favorites', 'الأعلى تقييمًا', 'الأكثر تقييمًا', 'الأكثر تميزا', 'مبيعات', 'عطور الأكثر مبيعا للرجال', 'الأكثر مبيعا في العود',
    'عروض الأسبوع', 'تخفيضات'])
    assert.equal(said(name).bestSeller, false, name);
  // the title, the description and a section HANDLE are never read
  assert.equal(describe({ title: 'BEST SELLER', description: 'our best seller, the most sold perfume', sections: [] }).bestSeller, false);
  assert.equal(describe({ title: 'x', description: '', sections: [{ title: 'Specials', handle: 'best-sellers' }] }).bestSeller, false);
  assert.match(said('Best Sellers').reasons.bestSeller, /Best Sellers/);
  assert.equal(said('Lattafa').reasons.bestSeller, null);
});

test('best sellers: the place is the best (lowest) whole-number position a best-sellers SECTION gives; a label or a section without one says "in it" and no more', () => {
  const sec = (title, position) => ({ title, handle: 'h', position });
  assert.equal(describe({ title: 'x', description: '', sections: [sec('Best Sellers', 7)] }).bestSellerRank, 7);
  // two best-sellers sections of one store (Afnan has «best-seller» and «best-sellers»): the best place wins; a section that is not a best-sellers one is ignored
  assert.equal(describe({ title: 'x', description: '', sections: [sec('Best Seller', 9), sec('Best Sellers', 3), sec('New Arrivals', 1), sec('Men', 1)] }).bestSellerRank, 3);
  assert.equal(describe({ title: 'x', description: '', sections: [sec('Best Sellers'), sec('Top Sellers', 4)] }).bestSellerRank, 4, 'a section that gives none does not hide one that does');
  const none = describe({ title: 'x', description: '', sections: [sec('Best Sellers')] });
  assert.equal(none.bestSeller, true);
  assert.equal(none.bestSellerRank, null);
  assert.equal(describe({ title: 'x', description: '', sections: [], tags: ['bestseller'] }).bestSellerRank, null);
  // a bad position is no position: 0, negative, fractional, text, huge, and a plain-string section
  for (const bad of [0, -1, 1.5, '3', 100001, null, undefined, NaN])
    assert.equal(describe({ title: 'x', description: '', sections: [sec('Best Sellers', bad)] }).bestSellerRank, null, String(bad));
  assert.equal(describe({ title: 'x', description: '', sections: ['Best Sellers'] }).bestSeller, true);
  assert.equal(describe({ title: 'x', description: '', sections: ['Best Sellers'] }).bestSellerRank, null);
  // a position on a section that is not a best-sellers section is never a place
  assert.equal(describe({ title: 'x', description: '', sections: [sec('Men', 2)] }).bestSellerRank, null);
  assert.equal(describe({ title: 'x', description: '', sections: [sec('Men', 2)] }).bestSeller, false);
});
