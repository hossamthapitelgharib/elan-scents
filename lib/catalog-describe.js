'use strict';
/* What the MERCHANT's own words say about a perfume: its notes, the occasions it names, and whether the merchant calls it new, coming soon, or one of its best sellers.

   The platform does not own perfumes and does not invent facts about them (docs/catalog-ingestion.ar.md): a filter (note / occasion) is true for a
   perfume only when the merchant's description says it, and a perfume is "new" or "coming soon" only when the merchant itself says so (a section or a
   label that IS that word, or, when the caller allows it, a creation date within the last days). Nothing here reads a price.

   Precision over recall: a perfume that the merchant never describes simply has no note / no occasion, and does not appear under that filter. A wrong
   answer under a filter is worse than a missing one, so every pattern below needs the merchant's explicit word (for example "orange flower" is NOT
   citrus, "gift set" is NOT an occasion: that is a bundle, decided by lib/catalog-classify.js).

   describeProduct({ title, description, sections, tags, publishedAt, now, newWithinDays })
     description : the merchant's description (HTML or plain text)
     sections    : the merchant's sections / collections the product is in (strings, or {title, handle, position}); only the TITLE is read (a handle such as
                   "the-new-arah" is a URL slug, not a statement); `position` (optional whole number, 1 = first) is the product's place in that section as the
                   merchant lists it, read only for a best-sellers section
     tags        : the merchant's labels
     createdAt   : when the merchant created the product (ISO string; publishedAt is accepted too but a store refreshes it on every edit); used
                   only when newWithinDays is a number
   returns { notes: [key], occasions: [key], newArrival: bool, comingSoon: bool, bestSeller: bool, bestSellerRank: number|null,
             reasons: { notes: {key: word}, occasions: {key: word}, newArrival: word|null, comingSoon: word|null, bestSeller: word|null } }
   bestSellerRank is the best (lowest) place the product has in a best-sellers section that gave one; null when the merchant named the section but gave no place.
   The keys are the keys of the platform's own dictionaries (aromatic_notes.key and occasions.key); a key the dictionary does not have is dropped by the entry point. */

const { htmlToText } = require('./catalog-classify.js');

// notes: [key, pattern]. JS \b does not know Arabic, so Arabic words are matched without it.
const NOTE_RULES = [
  ['oud', /\b(oud|oudh|aoud|agarwood|agar\s*wood)\b|عود|عُود/i],
  ['amber', /\bamber\b|عنبر/i],
  ['cardamom', /\bcardamom\b|\bcardamon\b|هيل/i],
  // "orange flower / orange blossom" is a floral note, not a citrus one
  ['citrus', /\b(citrus|bergamot|mandarin(e)?|tangerine|clementine|grapefruit|lemon|lime|yuzu|bitter\s*orange|blood\s*orange)\b|\borange\b(?!\s*(flower|flowers|blossom|blossoms))|حمضي|ليمون|برتقال|برغموت|يوسفي|جريب\s*فروت/i],
  ['woody', /\b(woody|woods?|sandalwood|cedar(wood)?|vetiver|cypress|guaiac|oakwood|birch)\b|خشب|صندل|أرز\b|ارز\b/i],
];

// occasions the merchant names in its own words (the keys of the platform's occasions)
const OCCASION_RULES = [
  ['daytime', /\b(daytime|day\s*time|day\s*wear|everyday|every\s*day|daily\s+wear|morning|day\s+and\s+night|day\s+to\s+night|day\s+or\s+night)\b|نهاري|صباح/i],
  ['evening', /\b(evening|evenings|night\s*time|nighttime|night\s*out|night\s*wear|nights|after\s*dark|day\s+and\s+night|day\s+to\s+night|day\s+or\s+night|morning\s+to\s+night)\b|\bnight\b(?!\s*(blooming|jasmine|queen))|ليلي|مساء|سهرة|سهرات/i],
  ['work', /\b(office|workplace|work\s*wear|work\s*day|at\s+work|professional|business|corporate|meetings?)\b|مكتب|اجتماعات|بيئة\s*العمل/i],
  ['date', /\b(date\s*night|romantic\s+(date|dinner|evening|evenings|occasions?|nights?)|first\s+date|candle\s*lit|candlelit)\b|موعد\s*(رومانسي|غرامي)|عشاء\s*رومانسي/i],
  ['gift', /\b(perfect|ideal|great|thoughtful|wonderful|lovely|excellent|best)\s+(gift|present)\b|\bas\s+a\s+gift\b|\bgift\s+for\b|\bgifting\b|هدية\s*(مثالية|رائعة)|كهدية/i],
];

// A section name or a label says "new" / "coming soon" only when the WHOLE name is that phrase ("New Arrivals", "New In", "Latest Release", "NewLaunch",
// "وصل حديثًا"): "NEW IBRAQ SUMMER COLLECTION" or "The New Arah" is a collection with its own name, not the merchant saying every product in it is new.
// Every way a merchant says "this one just arrived" is the same statement (owner, 1 Dec 2026: «اخر اصدار = الاصدار الاخير = وصل حديثا = بعد طول انتظار = جديد = أول عرض في الأسواق … وغيره من التعبيرات
// اللي تحتوي على نفس الهدف»), so the platform reads all of them as «وصل حديثًا». Still whole-name only (see above), compared in the plain form `plain()` makes: lower case, no punctuation or Arabic marks,
// alef / ya / ta-marbuta folded, so the Arabic below is written folded.
const NEW_WORDS_EN = [
  '(?:new|newest|latest)(?: ?(?:arrivals?|in|releases?|launch(?:es)?|products?|perfumes?|fragrances?|scents?|additions?|drops?|editions?|collections?|items?))?',
  '(?:last|recent|fresh) ?(?:arrivals?|releases?|launch(?:es)?|products?|perfumes?|fragrances?|scents?|additions?|drops?|editions?|collections?|items?)', 'brand new',
  'just ?(?:landed|arrived|in|launched|dropped|added|released)', 'newly ?(?:arrived|launched|added|released|landed|introduced)', 'recently ?(?:added|arrived|released|launched)', 'now ?(?:in|arriving|launched)',
  'whats new', 'launched', '(?:the )?wait is over', '(?:long|much) ?awaited(?: ?(?:arrivals?|releases?|launch(?:es)?|perfumes?|fragrances?|scents?))?', 'finally ?(?:here|arrived|landed|launched|available)',
  'worth the wait', 'first in (?:the )?(?:market|markets|egypt|world|arab world)', 'world premiere', '(?:new )?debuts?'
];
const NEW_WORDS_AR = [
  'جديد|الجديد|جديدنا|جديد المتجر|وصل حديثا|وصلنا حديثا|وصلت حديثا|وصل جديد|وصل للتو|وصلت للتو|وصل مؤخرا|وصلنا مؤخرا|وصل اخيرا|وصلت اخيرا|اخيرا وصل|اخيرا وصلت|اخيرا وصلنا',
  'اخر اصدار|اخر الاصدارات|اخر اصداراتنا|الاصدار الاخير|الاصدارات الاخيره|احدث اصدار|احدث الاصدارات|احدث المنتجات|احدث العطور|احدث وصول|احدث الوصول|احدث الاطلاقات|احدث اطلاق|اطلاق جديد|اطلاقات جديده',
  'اصدارات جديده|اصدار جديد|منتجات جديده|عطور جديده|وصولات جديده|بعد طول انتظار|طال انتظاره|طال انتظارها|انتظرتموه|انتظرتموها|اول عرض في الاسواق|اول طرح في الاسواق|لاول مره في الاسواق|لاول مره'
];
const NEW_NAME = new RegExp('^(?:(?:the |our )?(?:' + NEW_WORDS_EN.join('|') + '))$|^(?:' + NEW_WORDS_AR.join('|') + ')$');
const SOON_NAME = /^(?:coming soon|upcoming(?: ?(?:releases?|arrivals?|launch(?:es)?|products?|perfumes?|fragrances?))?|pre ?orders?|soon)$|^(?:قريبا|قريبا جدا|وصولا قريبا|مرتقب|اصدارات مرتقبه|اصدارات مرتقب وصولها|عطور مرتقبه|سيصل قريبا|حجز مسبق)$/;

// "Best sellers": every way a merchant says "the products people buy most" is the same statement (owner, 12 Dec 2026: «أكثر مبيعا = أفضل مبيعا = best seller = أي عبارة تدور حول هذا
// المعنى»; and 13 Dec 2026 after the word list was shown to him: «best buy, trending, most popular, favourites دول بيعبروا عن مبيعات»). Same rule as "new": a section or a label counts only
// when its WHOLE name is that phrase, in the plain form `plain()` makes ("Best-Sellers" = "best sellers"; the Arabic is written folded: alef / ya / ta-marbuta). Counted: sold / selling /
// bought / purchased / ordered, best buy, popular, trending, favourites, wanted / requested / in demand / loved, and their Arabic (مبيعا، شراء، طلبا، رواجا، شعبية، مفضلة، رائج، ترند…).
// NOT counted, by the owner's decision: "Best Sales" / "Hot Sales" / "Sale" (the merchant's DEALS, which is the offers rule) and "Top Rated" / «الأعلى تقييما» (a RATING, which stays as
// it is in the database). A name that merely CONTAINS a phrase ("Best Sellers of Oud", "عطور الأكثر مبيعا للرجال") is a collection with its own name.
const BEST_WORDS_EN = [
  '(?:best|top|highest) ?(?:sellers?|selling|sold)', '(?:hot|fast|fastest) ?(?:sellers?|selling)', 'most ?(?:sold|selling|bought|purchased|ordered)',
  'best ?buys?',
  '(?:most )?popular', 'most ?(?:wanted|requested|loved)', '(?:in|high) demand',
  '(?:(?:now|currently) )?trending(?: now| today)?', '(?:whats|what is) trending',
  '(?:(?:customers?|clients?|fans?|shoppers?|buyers?|guests?|peoples?|community) )?favou?rites?'
];
const BEST_NOUN_EN = '(?: ?(?:products?|perfumes?|fragrances?|scents?|items?|collections?|picks?))?';
const BEST_NAME_EN = new RegExp('^(?:(?:the |our |all time )*(?:top \\d+ )?(?:' + BEST_WORDS_EN.join('|') + ')' + BEST_NOUN_EN + ')$');
const BEST_NOUN_AR = '(?:(?:ال)?(?:منتجات|عطور|اصدارات|اصناف)(?:نا)? )';
const BEST_NAME_AR = new RegExp(
  '^(?:' + BEST_NOUN_AR + '?(?:ال)?(?:اكثر|افضل|اعلي) ' + BEST_NOUN_AR + '?(?:ال)?(?:مبيعا|بيعا|مبيعات|شراء|مشتريات|طلبا|رواجا|شعبيه|تفضيلا|حبا)(?: لدينا| عندنا)?' +
  '|' + BEST_NOUN_AR + '?(?:ال)?(?:رائج|رائجه|رائجات|ترند|تريند|ترندات|تريندات|مفضل|مفضله|مفضلات)(?: (?:ال)?(?:عملاء|زبائن|جمهور|عملائنا|زبائننا|مشترين))?' +
  '|مفضل لدي (?:ال)?(?:عملاء|زبائن|جمهور)|(?:ال)?(?:بيست|بست) ?سيلرز?)$');
const BEST_NAME = { test: (key) => BEST_NAME_EN.test(key) || BEST_NAME_AR.test(key) };

// a label or a section whose whole name is one of the platform's notes ("Amber", "Woody", "Oud"): the merchant's own classification of the perfume
const NOTE_LABELS = {
  oud: /^(?:oud|oudh|aoud|agarwood|عود)$/,
  amber: /^(?:amber|عنبر)$/,
  cardamom: /^(?:cardamom|cardamon|هيل)$/,
  citrus: /^(?:citrus|citrusy|حمضيات|حمضي)$/,
  woody: /^(?:woody|woods|wood|خشبي|اخشاب)$/,
};

// names are compared in a plain form: lower case, no punctuation, no Arabic marks / tanwin, alef and ta-marbuta folded (so the Arabic patterns above are written folded)
const plain = (s) => String(s || '')
  .normalize('NFKC')
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')   // Arabic marks and tatweel
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .toLowerCase()
  .replace(/[’']/g, '')
  .replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ')
  .trim();
const titleOf = (x) => (typeof x === 'string' ? x : (x && (x.title || x.name)) || '');

function describeProduct(p) {
  // a caller that already turned the description into plain text (the store intake does, to keep it too) passes it as `text` so it is not converted twice
  const text = p && typeof p.text === 'string' ? p.text : htmlToText(p && p.description);
  const reasons = { notes: {}, occasions: {}, newArrival: null, comingSoon: null, bestSeller: null };

  const notes = [];
  for (const [key, re] of NOTE_RULES) {
    const m = text.match(re);
    if (m) { notes.push(key); reasons.notes[key] = m[0].trim(); }
  }
  const occasions = [];
  for (const [key, re] of OCCASION_RULES) {
    const m = text.match(re);
    if (m) { occasions.push(key); reasons.occasions[key] = m[0].trim(); }
  }
  // a store that writes a structured line "Time of use: Daily" / "Time of use: Night" says it outright
  const use = text.match(/time\s*of\s*use\s*:\s*([^\n]+)/i);
  if (use) {
    const v = use[1];
    if (/\b(daily|day|everyday|morning|all\s*day)\b/i.test(v) && !occasions.includes('daytime')) { occasions.push('daytime'); reasons.occasions.daytime = 'Time of use: ' + v.trim(); }
    if (/\b(night|evening|evenings)\b/i.test(v) && !occasions.includes('evening')) { occasions.push('evening'); reasons.occasions.evening = 'Time of use: ' + v.trim(); }
  }

  // the merchant's own section TITLES and labels (never a handle, never the product's title)
  const names = [];
  for (const sec of ((p && p.sections) || [])) { const t = titleOf(sec).trim(); if (t) names.push({ raw: t, from: 'section', position: sec && typeof sec === 'object' ? sec.position : undefined }); }
  for (const t of ((p && p.tags) || [])) { const raw = String(t).trim(); if (raw) names.push({ raw, from: 'label' }); }
  for (const n of names) n.key = plain(n.raw);

  // notes the merchant's labels name outright
  for (const n of names) {
    for (const [key, re] of Object.entries(NOTE_LABELS)) {
      if (re.test(n.key) && !notes.includes(key)) { notes.push(key); reasons.notes[key] = 'the merchant\'s ' + n.from + ' says: ' + n.raw; }
    }
  }

  let soonWord = null;
  let newWord = null;
  let bestWord = null;
  let bestRank = null;
  for (const n of names) {
    if (!soonWord && SOON_NAME.test(n.key)) soonWord = n.raw;
    if (!newWord && NEW_NAME.test(n.key)) newWord = n.raw;
    if (BEST_NAME.test(n.key)) {
      if (!bestWord) bestWord = n.raw;
      // the place in the merchant's own list (a whole number from 1); a section that gives none says "in it" and no more; the best place any best-sellers section gives
      if (n.from === 'section' && Number.isInteger(n.position) && n.position >= 1 && n.position <= 100000 && (bestRank === null || n.position < bestRank)) bestRank = n.position;
    }
  }
  // a product the merchant calls "coming soon" is not also "new": it is not here yet
  let newArrival = !!newWord && !soonWord;
  if (newArrival) reasons.newArrival = 'the merchant\'s section or label says: ' + newWord;
  const days = p && p.newWithinDays != null && Number.isFinite(Number(p.newWithinDays)) ? Number(p.newWithinDays) : null;
  const created = p && (p.createdAt || p.publishedAt);
  if (!newArrival && !soonWord && days != null && created) {
    const at = Date.parse(created);
    const now = p.now != null ? Date.parse(p.now) : Date.now();
    if (Number.isFinite(at) && Number.isFinite(now) && now - at >= 0 && now - at <= days * 86400000) {
      newArrival = true;
      reasons.newArrival = 'the merchant created it ' + Math.floor((now - at) / 86400000) + ' days ago (window ' + days + ' days)';
    }
  }
  if (soonWord) reasons.comingSoon = 'the merchant\'s section or label says: ' + soonWord;
  if (bestWord) reasons.bestSeller = 'the merchant\'s section or label says: ' + bestWord + (bestRank !== null ? ' (place ' + bestRank + ')' : '');
  return { notes, occasions, newArrival, comingSoon: !!soonWord, bestSeller: !!bestWord, bestSellerRank: bestRank, reasons };
}

// ---- the category (men / women / unisex): ONLY what the merchant's own words state outright -------------------------------------------------------
// Where a store says it: a header line of the description "NAME – EDP – 100 ML – Women By ASSAF" (one segment is the gender), a structured line
// "Men / Women: Unisex" or "Gender: Men", a section or label that IS the word (men, women, unisex, رجالي, نسائي, للجنسين), or a title that says
// "pour homme" / "for her". A perfume whose words say two different things (men AND women) has no category here: unknown is better than wrong.
const GENDER_WORD = [
  ['unisex', /^(?:unisex|uni sex|for both|for all|للجنسين|يونيسكس|لكلا الجنسين)$/],
  ['men', /^(?:men|mens|man|male|for men|for him|pour homme|homme|رجالي|رجاليه|للرجال|رجال)$/],
  ['women', /^(?:women|womens|woman|female|ladies|for women|for her|pour femme|femme|نسائي|نسائيه|للنساء|نساء|حريمي)$/]
];
const genderWord = (raw) => {
  let w = plain(raw).replace(/^(?:gender|category|الجنس|الفئه)\s+/, '').replace(/\s+by\s+.+$/, '');
  for (const [key, re] of GENDER_WORD) if (re.test(w)) return key;
  return null;
};
const GENDER_IN_TITLE = [
  ['unisex', /(?:^|\s)(?:unisex|للجنسين)(?:\s|$)/],
  ['men', /(?:^|\s)(?:pour homme|for men|for him|للرجال)(?:\s|$)/],
  ['women', /(?:^|\s)(?:pour femme|for women|for her|for ladies|للنساء)(?:\s|$)/]
];

// returns { gender: 'men'|'women'|'unisex'|null, reason } ; p = { title, text | description, sections, tags }
function genderOf(p) {
  const text = p && typeof p.text === 'string' ? p.text : htmlToText(p && p.description);
  const found = new Map();
  const note = (key, why) => { if (key && !found.has(key)) found.set(key, why); };
  // the header line of a description: segments cut by a dash, one of them is the gender word
  const head = String(text || '').slice(0, 400).split(/━|\bDESCRIPTION\b|\bCONTENTS\b/)[0];
  const segs = head.split(/\s[–—-]\s/).map((x) => x.trim()).filter(Boolean);
  for (const seg of segs.slice(1)) note(genderWord(seg.replace(/\s*\|.*$/, '')), 'the description\'s header says: ' + seg);
  const line = String(text || '').match(/(?:men\s*\/\s*women|gender|sex)\s*:\s*([^\n]+)/i);
  if (line) note(genderWord(line[1]), 'the description says: ' + line[0].trim());
  for (const sec of ((p && p.sections) || [])) { const t = titleOf(sec).trim(); if (t) note(genderWord(t), 'the merchant\'s section says: ' + t); }
  for (const t of ((p && p.tags) || [])) { const raw = String(t).trim(); if (raw) note(genderWord(raw), 'the merchant\'s label says: ' + raw); }
  const title = plain(p && p.title);
  for (const [key, re] of GENDER_IN_TITLE) if (re.test(title)) note(key, 'the title says: ' + (p && p.title));
  if (found.size !== 1) return { gender: null, reason: found.size ? 'the words disagree: ' + Array.from(found.keys()).join(' / ') : null };
  const [gender, reason] = Array.from(found.entries())[0];
  return { gender, reason };
}

module.exports = { describeProduct, genderOf, NOTE_RULES, OCCASION_RULES, NOTE_LABELS, NEW_NAME, SOON_NAME, BEST_NAME };
