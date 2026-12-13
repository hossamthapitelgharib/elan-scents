// lib/catalog-intake.js: what a linked store sends, turned into the items the one door takes (see api/store-catalog-sync.js).
const assert = require('node:assert/strict');
const test = require('node:test');
const { prepareItems, prepareOne, offerTitles, MAX_ITEMS, MAX_WORDS_ITEMS, MAX_DESCRIPTION } = require('../lib/catalog-intake.js');

const base = { brand: 'LATTAFA', name: 'Nebras', size_ml: 100, price: 1500, stock_quantity: 5 };

test('the batch limits: 100 items, and 25 of them with words (the Worker has little processor time per request)', () => {
  assert.equal(MAX_ITEMS, 100);
  assert.equal(MAX_WORDS_ITEMS, 25);
  assert.deepEqual(prepareItems('x'), { error: 'items_must_be_an_array' });
  assert.deepEqual(prepareItems(Array.from({ length: 101 }, () => base)), { error: 'too_many_items', max: 100 });
  assert.deepEqual(prepareItems(Array.from({ length: 26 }, () => ({ ...base, words: {} }))), { error: 'too_many_items_with_words', max: 25 });
  assert.equal(prepareItems(Array.from({ length: 100 }, () => base)).items.length, 100);
  assert.equal(prepareItems(Array.from({ length: 25 }, () => ({ ...base, words: {} }))).items.length, 25);
});

test('positions are kept: a value that is not an object goes through for the door to refuse, in the same place', () => {
  const out = prepareItems([base, 'oops', null, [1], { ...base, name: 'Yara' }]).items;
  assert.equal(out.length, 5);
  assert.equal(out[1], 'oops');
  assert.equal(out[2], null);
  assert.deepEqual(out[3], [1]);
  assert.equal(out[4].name, 'Yara');
});

test('an item without words is only filtered to the door\'s own fields', () => {
  const out = prepareOne({ ...base, gender: 'men', available: true, product_url: 'https://s.example/n', junk: 1, words_extra: 2, id: 'x' });
  assert.deepEqual(Object.keys(out).sort(), ['available', 'brand', 'gender', 'name', 'price', 'product_url', 'size_ml', 'stock_quantity']);
});

test('words: the store said nothing NOW => the platform clears what it kept from this store (empty arrays and false, not "untouched")', () => {
  const out = prepareOne({ ...base, words: { title: 'Nebras', description: 'A lovely scent.', sections: ['Perfumes'], tags: ['men'] } });
  assert.deepEqual(out.note_keys, []);
  assert.deepEqual(out.occasion_keys, []);
  assert.equal(out.new_arrival, false);
  assert.equal(out.coming_soon, false);
  assert.deepEqual(out.offers, []);
  assert.equal(out.description, 'A lovely scent.');
  assert.equal(out.image_url, undefined, 'no picture is invented');
});

test('"coming soon" and "new" come only from a section or label whose WHOLE name says so', () => {
  assert.equal(prepareOne({ ...base, words: { sections: ['Coming Soon'] } }).coming_soon, true);
  assert.equal(prepareOne({ ...base, words: { tags: ['new arrivals'] } }).new_arrival, true);
  const near = prepareOne({ ...base, words: { sections: ['New Year Collection'], tags: ['not so new'], description: 'Our newest fragrance is coming soon to you.' } });
  assert.equal(near.new_arrival, false);
  assert.equal(near.coming_soon, false);
});

test('offers are the store\'s own sections / labels that carry an offer word, as written, once each', () => {
  assert.deepEqual(offerTitles({ sections: ['Eid Offers', { title: 'Summer Sale', handle: 'summer-sale' }, 'Men', { handle: 'black-friday' }], tags: ['Eid Offers', 'عروض الصيف', 'woody'] }),
    ['Eid Offers', 'Summer Sale', 'black-friday', 'عروض الصيف']);
});

test('the description is plain text, capped, and a huge text cannot make the Worker work for long', () => {
  const html = '<p>' + 'oud '.repeat(100000) + '</p>';
  const out = prepareOne({ ...base, words: { description: html } });
  assert.ok(out.description.length <= MAX_DESCRIPTION);
  assert.doesNotMatch(out.description, /<p>/);
  assert.deepEqual(out.note_keys, ['oud']);
});

test('pictures: the store\'s first by position, linked as is; a bad entry is ignored', () => {
  const out = prepareOne({ ...base, words: { images: [null, 5, { src: 'not a link' }, { src: 'https://cdn.example/b.jpg', position: 2 }, 'https://cdn.example/a.jpg'] } });
  assert.match(out.image_url, /^https:\/\/cdn\.example\/[ab]\.jpg$/);
  assert.equal(prepareOne({ ...base, image_url: 'https://cdn.example/own.jpg', words: { images: ['https://cdn.example/a.jpg'] } }).image_url, 'https://cdn.example/own.jpg');
});

test('words that are not an object, or have odd shapes, never throw', () => {
  for (const words of ['x', 5, [], { tags: 'oud', sections: 7, images: 'a' }, { tags: [1, null, 'oud'], sections: [1, null, {}, 'Eid'] }]) {
    assert.doesNotThrow(() => prepareOne({ ...base, words }));
  }
});

test('words: the category comes from the store\'s own words, an explicit gender wins, and no statement leaves it untouched', () => {
  const base = { brand: 'ASSAF', name: 'Zahwa', size_ml: 100, price: 2750, stock_quantity: 5 };
  const read = (extra, words) => prepareItems([{ ...base, ...extra, words }]).items[0];
  assert.equal(read({}, { title: 'Zahwa', description: 'ZAHWA – Eau de Parfum – 100 ML – Women By ASSAF' }).gender, 'women');
  assert.equal(read({}, { title: 'Zahwa', tags: ['unisex'] }).gender, 'unisex');
  assert.equal(read({ gender: 'men' }, { title: 'Zahwa', tags: ['unisex'] }).gender, 'men');
  // the words say nothing or disagree: no gender key at all (the door leaves the platform's value alone)
  assert.equal('gender' in read({}, { title: 'Zahwa', description: 'A warm amber perfume' }), false);
  assert.equal('gender' in read({}, { title: 'Zahwa', tags: ['men', 'women'] }), false);
  // a bundle has no category
  assert.equal('gender' in prepareItems([{ kind: 'bundle', source_key: 'b', title: 'Duo', price: 10, stock_quantity: 1, words: { tags: ['men'] } }]).items[0], false);
});

test('best sellers: the store\'s own best-sellers section gives best_seller (and its place); a store that sends words and finds nothing says false NOW, which clears the mark', () => {
  const sec = (title, position) => ({ title, handle: 'h', position });
  const yes = prepareOne({ ...base, words: { sections: [sec('Best Sellers', 3), sec('Men')] } });
  assert.equal(yes.best_seller, true);
  assert.equal(yes.best_seller_rank, 3);
  // the same phrase in the other ways a store writes it, and a label
  assert.equal(prepareOne({ ...base, words: { sections: [sec('الأكثر مبيعًا', 1)] } }).best_seller_rank, 1);
  assert.equal(prepareOne({ ...base, words: { tags: ['bestseller'] } }).best_seller, true);
  // a section without a place: "in it" and nothing invented
  const noPlace = prepareOne({ ...base, words: { sections: ['Best Sellers'] } });
  assert.equal(noPlace.best_seller, true);
  assert.equal('best_seller_rank' in noPlace, false);
  // the store says nothing about it now: false (clears), and no place
  const no = prepareOne({ ...base, words: { sections: [sec('Men', 2)], tags: ['Most Popular'] } });
  assert.equal(no.best_seller, false);
  assert.equal('best_seller_rank' in no, false);
  // a name that only CONTAINS the phrase is a collection with its own name
  assert.equal(prepareOne({ ...base, words: { sections: [sec('Best Sellers of Oud', 1)] } }).best_seller, false);
  // without words nothing is touched
  assert.equal('best_seller' in prepareOne({ ...base }), false);
  assert.equal('best_seller_rank' in prepareOne({ ...base }), false);
  // a bad position never reaches the door
  for (const bad of [0, -2, 1.5, '4', 100001, NaN, null]) assert.equal('best_seller_rank' in prepareOne({ ...base, words: { sections: [sec('Best Sellers', bad)] } }), false, String(bad));
});

test('best sellers: an explicit field the store sent wins over what is read from its words', () => {
  const words = { sections: [{ title: 'Best Sellers', handle: 'h', position: 2 }] };
  // the store says it is NOT in its section (even though a section says so): the store's own field wins, and there is no place
  const off = prepareOne({ ...base, best_seller: false, words });
  assert.equal(off.best_seller, false);
  assert.equal('best_seller_rank' in off, false);
  // the store gives its own place: it wins over the position read from the section
  const own = prepareOne({ ...base, best_seller: true, best_seller_rank: 9, words });
  assert.equal(own.best_seller, true);
  assert.equal(own.best_seller_rank, 9);
  // the store says "in it" without a place and its section gives one: the place is added
  assert.equal(prepareOne({ ...base, best_seller: true, words }).best_seller_rank, 2);
  // without words the two fields go to the door as the store wrote them (the door validates them)
  assert.deepEqual(prepareOne({ ...base, best_seller: true, best_seller_rank: 5 }), { ...base, best_seller: true, best_seller_rank: 5 });
});
