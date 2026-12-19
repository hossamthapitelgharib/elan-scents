// Bundles and offers in the storefront (owner rules of 2026-11-14/15 and the agreement of 2026-11-17): the page is «باقات وعروض».
// An OFFER is a promotional message from the store and never changes a price; the platform has NO discount concept (the word is gone from the storefront and a
// perfume is never tagged or ranked by one); a number a store types as "price before / after" is never read. A bundle shows its cheapest eligible offer and,
// until the order flow is ready, has no way to be bought. Everything a store wrote is escaped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = fs.readFileSync(path.join(__dirname, '..', 'app-core.js'), 'utf8');
const start = core.indexOf('/* Bundles and offers');
const end = core.indexOf('\nfunction strip(id)', start);
const block = core.slice(start, end);
const escLine = core.split('\n').find((line) => line.startsWith('function esc('));
const searchLines = core.slice(core.indexOf('function qKey('), core.indexOf('\n', core.indexOf('function qHit(')));

function sandbox({ lang = 'ar', F = { sec: '', q: '', cat: '', br: '', st: '', oc: '', nt: '', sort: 0 }, offerFor = () => null, perfumes = [], ready = true } = {}) {
  const context = vm.createContext({ lang, F, platformEligibleOffer: offerFor, PHB: '<svg class="phb"></svg>', PERFUMES: perfumes, DATA_READY: ready, T: () => ({ view: 'استعرض' }), Math, Number, String, Date, isNaN, Object, Array });
  vm.runInContext(escLine + '\n' + searchLines + '\n' + block, context);
  return context;
}
const run = (context, code) => vm.runInContext(code, context);

// A bundle row has the STORE's own title and description and its pieces are plain text (brand, name, size in ml): no link to the perfume catalog.
const bundleRows = () => ({
  po: [
    { store_bundle_id: 'sb2', bundle_id: 'b2', store_id: 's2', store_name: 'متجر باء', title: 'باقة بقطعة إضافية', description: null, price: '450.00', currency: 'EGP', stock_quantity: 2 },
    { store_bundle_id: 'sb1', bundle_id: 'b1', store_id: 's1', store_name: 'متجر ألف', title: 'باقة <b>الهدايا</b>', description: 'السطر الأول\nالسطر الثاني <script>x</script>', price: '300.00', currency: 'EGP', stock_quantity: 5 },
    { store_bundle_id: 'sb3', bundle_id: 'b3', store_id: 's1', store_name: 'متجر ألف', title: 'نفدت', description: '', price: '100.00', currency: 'EGP', stock_quantity: 0 },
    { store_bundle_id: 'sb4', bundle_id: 'b4', store_id: 's1', store_name: 'متجر ألف', title: 'دولار', description: '', price: '90.00', currency: 'USD', stock_quantity: 4 },
    { store_bundle_id: 'sb5', bundle_id: 'b5', store_id: 's1', store_name: 'متجر ألف', title: 'بلا بنود', description: '', price: '80.00', currency: 'EGP', stock_quantity: 4 },
    { store_bundle_id: 'sb6', bundle_id: 'b1', store_id: 's2', store_name: 'متجر باء', title: 'عنوان متجر باء', description: 'وصف آخر', price: '250.00', currency: 'EGP', stock_quantity: 4 }
  ],
  pb: [
    { id: 'b1', brand_name: 'ماركة', name: 'اسم داخلي', has_extra_items: false },
    { id: 'b2', brand_name: null, name: 'باقة بقطعة إضافية (اسم المنصة)', has_extra_items: true },
    { id: 'b3', brand_name: 'ماركة', name: 'نفدت', has_extra_items: false },
    { id: 'b4', brand_name: 'ماركة', name: 'دولار', has_extra_items: false },
    { id: 'b5', brand_name: 'ماركة', name: 'بلا بنود', has_extra_items: false }
  ],
  pi: [
    { bundle_id: 'b1', quantity: 2, brand_name: 'ماركة', product_name: 'عطر <img src=x onerror=alert(1)>', size_ml: 100 },
    { bundle_id: 'b1', quantity: 1, brand_name: null, product_name: 'عطر ثان', size_ml: 30 },
    { bundle_id: 'b1', quantity: 1, brand_name: 'ماركة', product_name: '', size_ml: 5 },
    { bundle_id: 'b2', quantity: 3, brand_name: null, product_name: 'عطر ثالث', size_ml: null },
    { bundle_id: 'b3', quantity: 1, brand_name: null, product_name: 'x', size_ml: 1 },
    { bundle_id: 'b4', quantity: 1, brand_name: null, product_name: 'x', size_ml: 1 }
  ]
});

test('the block is the only place the storefront reads offers, bundles and discounts, and never touches a number a store typed', () => {
  assert.ok(block.length > 1000, 'the offers block is found between prodView and strip');
  assert.doesNotMatch(block, /discount_value|discount_type|discount_percentage|original_price|compare_at/, 'a claimed old price or discount number is never read');
  const loader = core.slice(core.indexOf('async function loadData(){'), core.indexOf('\nvar FT=', core.indexOf('async function loadData(){')));
  assert.doesNotMatch(loader, /original_price|discount_percentage|discount_value|discount_type/, 'the loader never asks for them');
  for (const view of ['catalog_platform_bundle_offers', 'public_bundles', 'public_bundle_items', 'catalog_offer_messages']) {
    assert.match(loader, new RegExp("ga\\('" + view + "\\?select=[^']*'\\)\\.catch\\(function\\(e\\)\\{console\\.error\\('[a-z_]+_unavailable',e&&e\\.message\\);return\\[\\]\\}\\)"), view + ' is requested and a failure leaves the page working');
  }
  assert.match(loader, /buildOfferData\(d\[17\],d\[18\],d\[19\],d\[20\]\)/);
  assert.match(core, /h\+=\(x\.id=='soon'\?'':x\.id=='master'\?chips\(\):filterPanel\(l,fmode\)\)\+'<div id="res" class="grid"><\/div>'\+\(x\.id=='offers'&&x\.i=='offers'\?'<div id="offx">'\+offersExtra\(\)\+'<\/div>':''\)/, 'the store-wide messages sit below the page of the «عروض» card only, in a box the «عروض» chip shows and hides; the bundles are cards of the results grid');
  assert.match(core, /ox=document\.getElementById\('offx'\)/);
  assert.match(core, /if\(ox\)ox\.hidden=!F\.off;/, 'turning «عروض» off takes the store messages away with the offers');
});

test('bundles: only real offers with pieces, one per bundle, cheapest first, no way to buy yet', () => {
  const c = sandbox();
  const { po, pb, pi } = bundleRows();
  c.__po = po; c.__pb = pb; c.__pi = pi;
  run(c, 'buildOfferData(__po,__pb,__pi,[])');
  assert.deepEqual(JSON.parse(run(c, 'JSON.stringify(BUNDLES.map(function(b){return[b.id,b.price,b.store]}))')), [['b1', 300, 'متجر ألف'], ['b2', 450, 'متجر باء']],
    'sold out, non-EGP, piece-less rows never show; the first (cheapest, as the database ordered it) offer per bundle wins');
  const html = run(c, 'BUNDLES.map(bundleCard).join("")');
  assert.doesNotMatch(html, /data-add|cartb|<button|<li|<details|bitems|bdesc/, 'a bundle card has no cart button, no list of pieces and no description: it is a card of a perfume (owner, 2026-11-27)');
  assert.equal((html.match(/data-go="bundle\|b[12]"/g) || []).length, 2, 'a card opens the page of its own bundle');
  assert.equal((html.match(/class="card pf bf"/g) || []).length, 2, 'the card is a card of a perfume (.pf)');
  assert.equal((html.match(/<div class="pim">/g) || []).length, 2, 'with the picture area of a perfume card');
  assert.equal((html.match(/otag btag">باقة<\/span>/g) || []).length, 2, 'tagged «باقة» as a perfume is tagged «عرض»');
  assert.match(html, /<p class="pmeta"><span>ماركة<\/span><span>لدى متجر ألف<\/span><\/p>/, 'brand and store, as the card of a perfume');
  assert.match(html, /<span class="price">300<small>EGP<\/small><\/span>/);
  // the pieces are on the page of the bundle
  const page = run(c, 'bundlePage({id:"b1"})') + run(c, 'bundlePage({id:"b2"})');
  assert.match(page, /<b>2×<\/b> <span class="bbr">ماركة<\/span> عطر .* · 100 مل<\/li>/, 'a piece shows its quantity, brand, name and size exactly as the store listed it');
  assert.match(page, /<b>1×<\/b> عطر ثان · 30 مل<\/li>/, 'a piece with no brand shows no empty brand tag');
  assert.match(page, /<b>3×<\/b> عطر ثالث<\/li>/, 'a piece with no size leaves no dangling separator');
  assert.equal((page.match(/<li><b>/g) || []).length, 3, 'a piece with no name is skipped');
  assert.equal((page.match(/bextra/g) || []).length, 1, 'only the package that has extra pieces says so');
  assert.match(page, /<h4 class="pdh">محتويات الباقة<\/h4>/);
  assert.doesNotMatch(page, /data-add|cartb|<button/, 'a bundle still cannot be bought until the order flow is ready');
  assert.match(run(c, 'bundlePage({id:"nope"})'), /لا توجد باقات متاحة الآن/, 'a page of a bundle that is gone says so instead of breaking');
});

test('a bundle is shown with the store\'s OWN title and its FULL description, never a platform wording', () => {
  const c = sandbox();
  const { po, pb, pi } = bundleRows();
  c.__po = po; c.__pb = pb; c.__pi = pi;
  run(c, 'buildOfferData(__po,__pb,__pi,[])');
  const html = run(c, 'BUNDLES.map(bundleCard).join("")');
  const page = run(c, 'bundlePage({id:"b1"})') + run(c, 'bundlePage({id:"b2"})');
  assert.match(html, /<h4>باقة &lt;b&gt;الهدايا&lt;\/b&gt;<\/h4>/, 'the title is the store\'s, not the platform\'s internal name');
  assert.doesNotMatch(html + page, /اسم داخلي|عنوان متجر باء/, 'neither the platform name nor the title of a store whose offer is not shown');
  assert.match(html, /<h4>باقة بقطعة إضافية<\/h4>/);
  assert.match(page, /<h2 class="pdn">باقة &lt;b&gt;الهدايا&lt;\/b&gt;<\/h2>/, 'the page carries the same title');
  assert.match(page, /<h4 class="pdh">تفاصيل الباقة كما كتبها المتجر<\/h4><div class="btext">السطر الأول\nالسطر الثاني &lt;script&gt;x&lt;\/script&gt;<\/div>/,
    'the description is kept whole on the page of the bundle, with its line breaks, escaped, as the store wrote it');
  assert.equal((page.match(/class="btext"/g) || []).length, 1, 'a bundle whose store wrote no description has no description block');
  assert.doesNotMatch(html, /btext|details/, 'the description is never on the card');
  const noTitle = sandbox();
  noTitle.__po = [{ store_bundle_id: 'x', bundle_id: 'b1', store_id: 's1', store_name: 'متجر', title: null, description: null, price: '10', currency: 'EGP', stock_quantity: 1 }];
  noTitle.__pb = [pb[0]]; noTitle.__pi = [pi[0]];
  run(noTitle, 'buildOfferData(__po,__pb,__pi,[])');
  assert.match(run(noTitle, 'BUNDLES.map(bundleCard).join("")'), /<h4>اسم داخلي<\/h4>/, 'only if the offer carries no title at all does the card fall back to the bundle\'s own name');
});

test('everything a store wrote is escaped: bundle titles, descriptions, pieces, store names, messages', () => {
  const c = sandbox({ offerFor: () => ({ storeId: 's1' }) });
  const { po, pb, pi } = bundleRows();
  c.__po = po; c.__pb = pb; c.__pi = pi;
  c.__om = [
    { offer_id: 'o1', store_id: 's1', store_name: 'متجر <script>x</script>', product_size_id: null, kind: 'offer', title: '<img src=x onerror=alert(1)>', description: '<b>x</b>', ends_at: null },
    { offer_id: 'o2', store_id: 's1', store_name: 'متجر ألف', product_size_id: 'z1', kind: 'offer', title: '"><svg onload=alert(1)>', description: '', ends_at: null }
  ];
  run(c, 'buildOfferData(__po,__pb,__pi,__om)');
  const all = run(c, 'BUNDLES.map(bundleCard).join("")+bundlePage({id:"b1"})+bundlePage({id:"b2"})+offersExtra()+offerNote({id:"z1"})');
  assert.doesNotMatch(all, /<img|<script|<svg(?! class="phb")|<b>الهدايا|<b>x<\/b>/, 'no markup from a store survives');
  assert.match(all, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('messages: a perfume shows the message of the store whose offer it shows, and nothing else', () => {
  const offer = { storeId: 's2', store: 'متجر باء', price: 80 };
  const c = sandbox({ offerFor: (p) => (p && p.id === 'z1' ? offer : null) });
  c.__om = [
    { offer_id: 'o1', store_id: 's1', store_name: 'متجر ألف', product_size_id: 'z1', title: 'عرض المتجر ألف', description: '', ends_at: null },
    { offer_id: 'o2', store_id: 's2', store_name: 'متجر باء', product_size_id: 'z1', title: 'هدية مع كل عبوة', description: 'غلاف هدايا', ends_at: null },
    { offer_id: 'o3', store_id: 's2', store_name: 'متجر باء', product_size_id: 'z1', title: 'شحن مجاني', description: '', ends_at: null },
    { offer_id: 'o4', store_id: 's2', store_name: 'متجر باء', product_size_id: 'z1', title: 'عينة مع الطلب', description: '', ends_at: null },
    { offer_id: 'o5', store_id: 's2', store_name: 'متجر باء', product_size_id: 'zz', title: 'عطر آخر', description: '', ends_at: null },
    { offer_id: 'o6', store_id: 's2', store_name: 'متجر باء', product_size_id: null, title: 'توصيل لكل المحافظات', description: '', ends_at: null },
    { offer_id: 'o7', store_id: null, store_name: '', product_size_id: 'z1', title: 'بلا متجر', description: '', ends_at: null },
    { offer_id: 'o8', store_id: 's2', store_name: 'متجر باء', product_size_id: 'z1', title: '', description: '', ends_at: null }
  ];
  run(c, 'buildOfferData([],[],[],__om)');
  assert.deepEqual(JSON.parse(run(c, 'JSON.stringify(offerMsgFor({id:"z1"}).map(function(m){return m.id}))')), ['o2', 'o3', 'o4'],
    'the other store\'s message is hidden, and a message with no store or no title is dropped');
  assert.equal(run(c, 'offerMsgFor({id:"nobody"}).length'), 0, 'a perfume with no offer shows no message');
  assert.equal(run(c, 'offerTag({id:"z1"})'), '<span class="otag">عرض</span>', 'every message is tagged «عرض», nothing else');
  assert.equal(run(c, 'offerTag({id:"nobody"})'), '');
  assert.match(run(c, 'offerNote({id:"z1"})'), /هدية مع كل عبوة<\/span> <small>غلاف هدايا<\/small>/);
  assert.equal((run(c, 'offerNote({id:"z1"})').match(/class="pdo"/g) || []).length, 3, 'the page shows the three messages of its store');
  assert.deepEqual(JSON.parse(run(c, 'JSON.stringify(OFFER_MSGS.store.map(function(m){return m.title}))')), ['توصيل لكل المحافظات'], 'a store-wide message has no perfume and is listed on the offers page');
  assert.doesNotMatch(run(c, 'offersExtra()'), /بلا متجر|عطر آخر/);
});

test('the offer line of a card shows on the page of the «عروض» filter as on the old offers page', () => {
  const offer = { storeId: 's2', store: 'متجر باء', price: 80 };
  const msgs = [{ offer_id: 'o2', store_id: 's2', store_name: 'متجر باء', product_size_id: 'z1', kind: 'offer', title: 'هدية مع كل عبوة', description: '', ends_at: null }];
  const on = sandbox({ F: { sec: '', off: true }, offerFor: () => offer });
  on.__om = msgs; run(on, 'buildOfferData([],[],[],__om)');
  assert.equal(run(on, 'offerLine({id:"z1"})'), '<p class="pmsg">هدية مع كل عبوة</p>');
});

test('the word «خصم» is gone from the storefront: the page is «باقات وعروض» and no code path tags, sorts or reads a discount', () => {
  const code = block.slice(block.indexOf('*/') + 2);
  assert.doesNotMatch(code, /خصم|discount|otag-d/i, 'the offers block has no discount tag, sort or column');
  assert.doesNotMatch(core, /otag-d|ou\(\)\.discount|kind==='discount'/, 'the storefront never branches on a discount');
  const texts = fs.readFileSync(path.join(__dirname, '..', 'texts.js'), 'utf8');
  assert.doesNotMatch(texts, /عروض وخصومات|Offers & Discounts/, 'the old title is gone from both languages');
  assert.equal((texts.match(/باقات وعروض/g) || []).length, 2, 'the Arabic menu entry and the Arabic section title');
  assert.equal((texts.match(/Bundles & Offers/g) || []).length, 2, 'the English menu entry and the English section title');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'style-3.css'), 'utf8'), /\.otag-d/, 'the discount style is gone');
  assert.match(core, /catalog_offer_messages\?select=offer_id,store_id,store_name,product_size_id,title,description,ends_at/, 'the storefront no longer reads the kind column');
});

test('the card carries the message text only on the offers page; the tag shows everywhere', () => {
  const offer = { storeId: 's2', store: 'متجر باء', price: 80 };
  const msgs = [{ offer_id: 'o2', store_id: 's2', store_name: 'متجر باء', product_size_id: 'z1', kind: 'offer', title: 'هدية مع كل عبوة', description: '', ends_at: null }];
  const home = sandbox({ F: { sec: '' }, offerFor: () => offer });
  home.__om = msgs; run(home, 'buildOfferData([],[],[],__om)');
  assert.match(run(home, 'offerTag({id:"z1"})'), /otag/);
  assert.equal(run(home, 'offerLine({id:"z1"})'), '');
  const page = sandbox({ F: { sec: 'offers' }, offerFor: () => offer });
  page.__om = msgs; run(page, 'buildOfferData([],[],[],__om)');
  assert.equal(run(page, 'offerLine({id:"z1"})'), '<p class="pmsg">هدية مع كل عبوة</p>');
  const bare = vm.createContext({ lang: 'ar', platformEligibleOffer: () => offer, Math, Number, String, Date, isNaN, Object, Array });
  vm.runInContext(escLine + '\n' + block, bare);
  assert.equal(vm.runInContext('offerLine({id:"z1"})', bare), '', 'with no filter state at all the line is simply absent');
});

test('the end date is shown as day/month, and the English page speaks English', () => {
  const c = sandbox({ lang: 'en' });
  c.__om = [{ offer_id: 'o1', store_id: 's1', store_name: 'Store', product_size_id: null, kind: 'offer', title: 'Free shipping', description: '', ends_at: '2026-12-24T10:00:00Z' }];
  run(c, 'buildOfferData([],[],[],__om)');
  const html = run(c, 'offersExtra()');
  assert.match(html, /<h4 class="pdh osec">Store offers<\/h4>/);
  assert.doesNotMatch(html, /Bundles|No bundles/, 'the bundles are not in this block any more: they are cards of the results');
  assert.match(html, /Until 24\/12/);
});

test('with no data at all the pages still render (nothing breaks when the new views are unavailable)', () => {
  const c = sandbox();
  run(c, 'buildOfferData(undefined,undefined,undefined,undefined)');
  assert.equal(run(c, 'BUNDLES.length'), 0);
  assert.equal(run(c, 'offersExtra()'), '', 'no store-message heading when there is no message');
  assert.equal(run(c, 'bundleList().length'), 0);
  assert.match(run(c, 'bundlePage({id:"x"})'), /لا توجد باقات متاحة الآن/);
});

test('the English page says «ml» and the details label in English', () => {
  const c = sandbox({ lang: 'en' });
  const { po, pb, pi } = bundleRows();
  c.__po = po; c.__pb = pb; c.__pi = pi;
  run(c, 'buildOfferData(__po,__pb,__pi,[])');
  const page = run(c, 'bundlePage({id:"b1"})');
  assert.match(page, / · 100 ml<\/li>/);
  assert.match(page, /<h4 class="pdh">The bundle details, as written by the store<\/h4>/);
  assert.match(page, /<h4 class="pdh">What is in the bundle<\/h4>/);
  assert.match(run(c, 'BUNDLES.map(bundleCard).join("")'), /At متجر ألف/);
});

test('the filters «باقات» and «عروض»: the bundles answer the words, brand, store, size, price and sort; a category, occasion or note leaves no bundle', () => {
  const c = sandbox();
  const { po, pb, pi } = bundleRows();
  c.__po = po; c.__pb = pb; c.__pi = pi;
  run(c, 'buildOfferData(__po,__pb,__pi,[])');
  const names = (f) => JSON.parse(run(c, 'F=Object.assign({q:"",cat:"",br:"",st:"",oc:"",nt:"",sort:0},' + JSON.stringify(f) + ');JSON.stringify(bundleList().map(function(b){return b.id}))'));
  assert.deepEqual(names({}), ['b2', 'b1'], 'no filter: every bundle, the dearest first (owner, 2026-12-17)');
  assert.deepEqual(names({ sort: 2 }), ['b1', 'b2'], 'the cheapest first only when the customer picks it');
  assert.deepEqual(names({ q: 'ثالث' }), ['b2'], 'the words reach the pieces too');
  assert.deepEqual(names({ q: 'هدايا' }), ['b1'], 'and the store\'s title');
  assert.deepEqual(names({ st: 's2' }), ['b2'], 'a store');
  assert.deepEqual(names({ br: 'ماركة' }), ['b1'], 'a brand of the bundle or of one of its pieces');
  assert.deepEqual(names({ cat: 'men' }), [], 'a bundle has no category');
  assert.deepEqual(names({ oc: 'night' }), [], 'no occasion');
  assert.deepEqual(names({ nt: 'oud' }), [], 'no note');
});

test('the filter panel carries the two buttons and the home block is two cards, 5:7, for the bundles and the offers', () => {
  const chips = core.slice(core.indexOf('function kindChips()'), core.indexOf('function filterPanel(l,mode)'));
  assert.equal((chips.match(/data-okind=/g) || []).length, 1, 'one template makes both buttons');
  assert.match(chips, /\[\['bun',u\.bundles\],\['off',u\.offersW\]\]/, 'the buttons are «باقات» and «عروض»');
  assert.match(core, /<div class="filter-grid">'\+kindChips\(\)\+sel\('br'/, 'inside the filter panel: the first two cells of the grid, before the selects (البراند is the first)');
  const c = sandbox({ perfumes: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }], offerFor: (p) => ({ flags: p.id === 'p3' ? [] : ['offers'] }) });
  const { po, pb, pi } = bundleRows();
  c.__po = po; c.__pb = pb; c.__pi = pi;
  run(c, 'buildOfferData(__po,__pb,__pi,[])');
  const cards = run(c, 'offerPairCards()');
  assert.deepEqual([...cards.matchAll(/data-go="([^"]+)"/g)].map((m) => m[1]), ['col|offers|bundles', 'col|offers|offers'], 'a card for the bundles and a card for the offers, each opens its own page');
  assert.equal((cards.match(/class="card wide art opair"/g) || []).length, 2, 'two cards of the same kind as the other cards of the home page, with a picture the owner can replace');
  assert.equal((cards.match(/class="artbg"/g) || []).length, 2);
  assert.match(cards, /<h4>باقات<\/h4><small>باقتان<\/small>/);
  assert.match(cards, /<h4>عروض<\/h4><small>عرضان<\/small>/, 'the offers card counts the perfumes a store promotes');
  assert.doesNotMatch(run(sandbox({ ready: false }), 'offerPairCards()'), /<small>/, 'no count is written before the data has arrived');
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
  assert.match(css, /#offers \.strip\.offer-pair \.card\.opair,[^{]*\{[^}]*aspect-ratio: 5 \/ 7 !important;/, 'the cards of the pair are 5:7');
});

test('the storefront asks for exactly the columns of the stand-alone bundle views and builds pieces without any catalog id', () => {
  const loader = core.slice(core.indexOf('async function loadData(){'), core.indexOf('\nvar FT=', core.indexOf('async function loadData(){')));
  assert.ok(loader.includes("ga('catalog_platform_bundle_offers?select=store_bundle_id,bundle_id,store_id,store_name,title,description,image_url,price,currency,stock_quantity,price_includes_tax,price_includes_shipping&order=bundle_id.asc')"));
  assert.ok(loader.includes("ga('public_bundles?select=id,brand_name,name,slug,has_extra_items&order=id.asc')"));
  assert.ok(loader.includes("ga('public_bundle_items?select=bundle_id,quantity,brand_name,product_name,size_ml&order=bundle_id.asc,product_name.asc,size_ml.asc')"));
  const line = block.split('\n').find((l) => l.startsWith('(pi||[]).forEach('));
  assert.ok(line, 'the piece-building line is found');
  assert.doesNotMatch(line, /product_size_id|size_label/, 'a piece has no link to the perfume catalog');
});

// The store's own picture (owner, 2026-11-28: "link to the store's picture directly"): a bundle card is the card of a perfume, so it shows the picture the store
// gave the bundle, and a perfume or a bundle shows the store's CDN copy no wider than the card or the page needs.
test('a bundle card and page show the store\'s picture, linked as it is and sized for the card; an address that is not plain https is dropped', () => {
  const c = sandbox();
  const { po, pb, pi } = bundleRows();
  po[0].image_url = 'https://cdn.shopify.com/s/files/1/0731/6396/4672/files/b2.webp';
  po[1].image_url = 'javascript:alert(1)';
  po[5].image_url = 'https://cdn.example.com/s/b1.png" onerror="alert(1)';
  c.__po = po; c.__pb = pb; c.__pi = pi;
  run(c, 'buildOfferData(__po,__pb,__pi,[])');
  const b2 = run(c, 'bundleCard(bundleById("b2"))'), b1 = run(c, 'bundleCard(bundleById("b1"))');
  assert.match(b2, /<div class="pim"><img src="https:\/\/cdn\.shopify\.com\/s\/files\/1\/0731\/6396\/4672\/files\/b2\.webp\?width=480" alt="" loading="lazy">/, 'the card shows the store\'s picture at card width');
  assert.match(run(c, 'bundlePage({id:"b2"})'), /<div class="pdi"><img src="https:\/\/cdn\.shopify\.com\/[^"]+\?width=900" alt="">/, 'the page shows it larger');
  assert.match(b1, /<div class="pim"><svg class="phb">/, 'a bundle whose address is not plain https keeps the placeholder');
  assert.doesNotMatch(b1 + run(c, 'bundlePage({id:"b1"})'), /javascript:|cdn\.example\.com|" onerror="/, 'nothing of that address reaches the page');
});

test('sizedImg asks only the store\'s Shopify CDN for a smaller copy, once, and leaves any other address as it is', () => {
  const c = sandbox();
  assert.equal(run(c, 'sizedImg("https://cdn.shopify.com/s/files/1/0/files/a.png",480)'), 'https://cdn.shopify.com/s/files/1/0/files/a.png?width=480');
  assert.equal(run(c, 'sizedImg("https://cdn.shopify.com/s/files/1/0/files/a.png?v=1",480)'), 'https://cdn.shopify.com/s/files/1/0/files/a.png?v=1&width=480');
  assert.equal(run(c, 'sizedImg("https://cdn.shopify.com/s/files/1/0/files/a.png?width=300",480)'), 'https://cdn.shopify.com/s/files/1/0/files/a.png?width=300', 'a size that is already asked for is kept');
  assert.equal(run(c, 'sizedImg("https://x.supabase.co/storage/v1/a.png",480)'), 'https://x.supabase.co/storage/v1/a.png');
  assert.equal(run(c, 'sizedImg("",480)'), '');
  assert.equal(run(c, 'safeImg("http://cdn.shopify.com/a.png")'), '', 'plain http is not let through');
});

test('the section of the newest perfumes is «وصل حديثًا» in the page and in the menu (owner, 2026-11-28)', () => {
  const texts = fs.readFileSync(path.join(__dirname, '..', 'texts.js'), 'utf8');
  assert.match(texts, /\['new','وصل حديثًا','e'\]/);
  assert.match(texts, /'باقات وعروض','وصل حديثًا','MASTERPIECES'/);
  assert.doesNotMatch(texts, /أحدث الإصدارات/);
});
