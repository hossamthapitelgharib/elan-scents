'use strict';
/* THE GUARD of everything the owner asked for about pictures, videos and the text drawn over them (2026-11-21 to 2026-11-23), so a later change cannot bring the bad look back without a
   test failing. Each pin names the owner's decision it protects (recorded in CLAUDE.md under «الصورة تتكيّف…» and «ملاحظات المالك 22 نوفمبر»; the map is docs/media-guard.ar.md).
   The real-Chromium checks live in tests/browser/{card-fit,editor-sizes,editor-fit,text-format}.chromium.js; these are the quick ones that run with `npm test`, and they cover what
   the browser files only reach in CI (a mutation run on 2026-11-22 showed which changes slipped past `npm test`: these pins close those).
   They pin the NEED, not a layout value: when the owner decides otherwise, change the pin together with the decision in CLAUDE.md, never alone. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readEditorPage } = require('./editor-page-source.js');
const root = path.join(__dirname, '..');
const read = (f) => f === 'editor/elan-editor.html' ? readEditorPage() : fs.readFileSync(path.join(root, f), 'utf8');
const css = read('style.css'), layer = read('design-layer.js'), core = read('app-core.js'), mode = read('edit-mode.js'), boot = read('edit-boot.js'), media = read('editor/editor-media.js');
const schema = read('design-schema.js');
const G = require('../editor/editor-geometry.js');
const block = (text, selector) => { const i = text.indexOf(selector); assert.ok(i !== -1, 'missing: ' + selector); return text.slice(i, text.indexOf('}', i) + 1); };

test('a picture or a video fills the whole frame of its element: no cut, no cover (fill everywhere except the hero and the brand logos)', () => {
  for (const sel of ['.card.art .artbg video', '#cats > .cb > .card.art .artbg img', '.elan-banner > .elan-bgvideo']) assert.match(block(css, sel), /object-fit:\s*fill\s*!important/, sel + ' fills its frame (owner, 21 Nov: the picture adapts to the frame, stretching is accepted)');
  assert.match(block(css, '.elan-banner {'), /background-size:\s*100% 100%\s*!important/, 'a banner picture fills the banner');
  assert.match(layer, /\.elan-banner\{[^}]*background-size:100% 100%/, 'the page-injected banner css says the same');
  assert.match(layer, /\.elan-banner>\.elan-bgvideo\{[^}]*object-fit:fill/, 'and so does its video');
  assert.match(layer, /swap\.style\.cssText = '[^']*object-fit:fill'/, 'a picture uploaded to a card replaces the old one and fills the frame');
  assert.match(layer, /object-fit:fill;z-index:0;pointer-events:none/, 'a video uploaded to a card fills the frame');
  assert.match(layer, /fills \? '100% 100%' : 'contain'/, 'an element the owner gave a size draws its background to that size');
  assert.match(layer, /fills \? 'fill' : 'contain'/, 'and its picture');
});

test('the hero keeps its own look: the video covers the hero (it is not stretched, it is a full-width cover)', () => {
  assert.match(block(css, '#hero video,\n#heroVideo {'), /object-fit:\s*cover\s*!important/, 'the hero video covers the hero');
});

test('brand cards show the logo whole on a white card (never stretched), at one frame for every brand, and the brand name is for the editor only', () => {
  const brand = block(css, '.card.brandc {\n  background-color');
  assert.match(brand, /background-color:\s*#fff\s*!important/);
  assert.match(brand, /background-size:\s*contain\s*!important/, 'owner, 22 Nov: the logos of Armaf, Amouage, Maison Alhambra and Lattafa were squeezed');
  assert.match(block(css, '.card.brandc {\n  flex: 0 0 150px'), /width:\s*150px;\s*height:\s*120px/, 'one frame for all brands wherever a brand card is not in the pages (the pages size it by their cell: see the point on the brand pages)');
  assert.match(layer, /el\.classList\.contains\('brandc'\) \? 'contain'/, 'a logo set through the editor is contained too');
  assert.match(layer, /var fills = !el\.classList\.contains\('brandc'\) &&/, 'and a size given to a brand card does not stretch it');
  assert.match(css, /html:not\(\.elan-editing\) \.card\.brandc \.bcap h4 \{/, 'the name is hidden from visitors, and only while the editor is not open');
  assert.match(boot, /classList\.add\('elan-editing'\)/, 'the editor marks the page, so the names show there');
});

test('the category cards carry no writing, and the Masterpieces arrow is under its title, not under its card', () => {
  assert.match(css, /#cats > \.cb > \.card\.art h4,\s*#cats > \.cb > \.card\.art small,/, 'the writing of the category cards is hidden (it stays in the page for screen readers and the editor)');
  assert.match(css, /#cats > \.cb > \.card\.art::after \{ display: none !important; \}/, 'and so is the fade');
  const master = core.slice(core.indexOf('function masterBlock'), core.indexOf('\n', core.indexOf('function masterBlock')));
  assert.doesNotMatch(master, /class="sub"|class='sub'/, 'no arrow under the Masterpieces card');
  assert.match(core, /s\[0\]=='cats'\|\|s\[0\]=='notes'\|\|s\[0\]=='occ'\|\|s\[0\]=='offers'\|\|s\[0\]=='master'\?/, 'these titles hide their arrow, Masterpieces among them (owner, 6 Dec 2026: «delete the arrow and the oval under Masterpieces»; it showed it from 26 Nov, under its title; «باقات وعروض» joined on 2026-11-27: its section is its two cards, so the arrow would open the same two cards)');
  assert.match(css, /#master > \.cb \{ margin-top: 10px; \}/, 'and with no arrow between them the card sits 10px under the word Masterpieces (owner, 6 Dec 2026; section-titles.chromium.js measures the gap)');
});

test('a new banner is created empty, an empty banner is invisible to visitors and a plain frame in the editor, and a picture or video ends the emptiness', () => {
  assert.doesNotMatch(mode, /type: 'banner'[^;]{0,120}title: \{ ar: 'عنوان جديد' \}/, 'no placeholder title on a new banner');
  assert.doesNotMatch(mode, /سطر تعريفي قصير/, 'no placeholder line');
  assert.match(layer, /\.elan-banner\.elan-empty\{display:none\}/, 'visitors see nothing for an empty banner');
  assert.match(layer, /\.elan-empty-edit\{[^}]*min-height:140px/, 'the editor shows the frame');
  assert.match(layer, /if \(!t && !s && !b\.image && !b\.video\) root\.classList/, 'a banner with no words, picture or video is marked empty');
  assert.match(layer, /window\.ELAN_EDITOR_PREVIEW \? 'elan-empty-edit' : 'elan-empty'/, 'in the editor the mark is the one that shows the frame');
  assert.match(layer, /classList\.remove\('elan-empty', 'elan-empty-edit'\)/, 'a banner that gets a picture or video is no longer empty');
  assert.doesNotMatch(schema, /banner needs a title/, 'the design file accepts an empty banner');
});

test('the dimensions window marks the element\'s current size, lists a size that is in no list, and offers the shapes the owner measured on the reference stores', () => {
  const has = (w, h) => G.RATIOS.some((r) => r.w === w && r.h === h);
  assert.ok(has(1, 1) && has(5, 7) && has(11, 9), '1:1 (category card), 5:7 («تسوّق حسب احتياجك») and 11:9 (brand card) are in the list');
  assert.match(G.RATIOS.find((r) => r.w === 5 && r.h === 7).label, /تسوّق حسب احتياجك/);
  assert.match(G.RATIOS.find((r) => r.w === 11 && r.h === 9).label, /براند/);
  assert.match(mode, /d\.current = true/, 'the shape the element has is flagged');
  assert.match(mode, /keep: true, current: true/, 'a size that is none of the shapes is listed as the current one');
  assert.match(mode, /if \(cur && !now && !sizes\.some\(/, 'the entry is added only when no listed shape is the current one');
  assert.match(mode, /sizes\.splice\(own \? 1 : 0, 0, \{ keep: true/, 'right after «نفس شكل الصورة», which stays first');
  assert.match(media, /if \(size\.current\) \{ b\.classList\.add\('cur'\)/, 'the window shades the current size');
  assert.match(media, /المقاس الحالي/, 'and says so');
});

test('whatever the owner chooses for a text (size, colour, background, font, effect) is written with !important, so the page sheet cannot win, and is undone with the paint', () => {
  const paint = layer.slice(layer.indexOf('function tp(node, prop, value)'), layer.indexOf('function tp(node, prop, value)') + 1800);
  assert.match(layer, /function tp\(node, prop, value\) \{ node\.style\.setProperty\(prop, value, 'important'\); \}/, 'one writer, with !important');
  for (const prop of ['color', 'background-color', 'font-size', 'font-weight', 'text-align', 'font-family']) assert.ok(paint.includes("tp(visual, '" + prop + "'"), prop + ' goes through it (owner, 22 Nov: the size of «سحر الخليج بين يديك» did not change)');
  assert.match(paint, /var fx = entry\.kind === 'hero-text' \? visual : el;/, 'the effects reach the words of that title');
  assert.match(layer, /el\.__elanVis = \{ node: visual,/, 'the style of the inner text is remembered...');
  assert.match(layer, /if \(el\.__elanVis\) \{ var vis = el\.__elanVis;/, '...and given back when the paint is undone');
});

test('a card with its picture deleted is a white base, also when the picture is the card\'s own background (Masterpieces, brand cards)', () => {
  assert.match(block(css, '.card.art[data-no-media] {'), /background:\s*#fff\s*!important/);
  assert.match(css, /\.cb > \.card\.msel\[data-no-media\],\s*\.card\.brandc\[data-no-media\] \{\s*background-image:\s*none\s*!important/, 'owner, 23 Nov: the very old default picture came back after deleting one');
  assert.match(layer, /el\.setAttribute\('data-no-media', '1'\)/, 'the card is marked when its picture is deleted');
});

test('a picture that is still loading is never the one on screen: it is marked and hidden, so a browser that keeps the old picture of an <img> cannot show the card\'s first picture again (owner, 23 Nov)', () => {
  assert.match(css, /img\[data-elan-pending\] \{\s*visibility:\s*hidden\s*!important/, 'the rule that hides it');
  assert.match(layer, /img\.setAttribute\('data-elan-pending', '1'\)/, 'the layer marks the picture until it has loaded');
  assert.match(layer, /img\.removeAttribute\('data-elan-pending'\)/, 'and shows it when it has (and when the paint is undone)');
  assert.match(layer, /var hadPicture = img\.complete && img\.naturalWidth > 0;/, 'only when there is a loaded picture the browser could go on drawing');
  assert.doesNotMatch(layer, /img\.style\.setProperty\('visibility'/, 'not an inline style: fitMedia keeps a copy of the style attribute and puts it back on undo, which brought the hidden state back');
});

test('no gold line under a title or at the top of the footer, and a title the owner moves takes what is under it along (owner, 24 Nov)', () => {
  const s3 = read('style-3.css');
  assert.match(block(s3, 'h3:after{'), /background:\s*none/, 'the line under the titles is gone, and its box (the room it took) stays');
  assert.doesNotMatch(css, /footer \.fdiv \{\s*background:\s*linear-gradient/, 'no rule draws a gold line at the top of the footer');
  assert.match(css, /footer \.fdiv \{\s*background:\s*none\s*!important/, 'the footer divider draws nothing and keeps its place');
  assert.match(css, /#master > \.cb \{ margin-bottom: 0; \}/, 'the Masterpieces block adds no room of its own under its section, so the next section starts as far after it as after any other (the browser file section-titles measures it)');
  assert.match(layer, /entry\.kind === 'title' && ed\.dy\) el\.style\.marginBottom = titleRoomBelow\(el, ed\.dy\)/, 'the room under a title moves with it, so its arrow and cards follow');
  assert.match(layer, /function titleRoomBelow\(el, dy\)[\s\S]{0,900}Math\.max\(mb, mt\)/, 'and it counts margins that collapse, or lowering a title moves its arrow by less than the title (the browser file section-titles measures it)');
});

test('the room between two sections of the home page stays small and the same (owner, 25 Nov: «المسافات البينية كبيرة»), and the dimensions item of the right-click menu is never below the bottom of the menu', () => {
  assert.match(css, /#main > section:not\(#brands\) \{ padding-top: 28px; \}/, 'a section starts 28px under the one before it (it was 46px), brands excepted (the shelf of cards has its own place)');
  assert.match(css, /#main > section \.strip \{ padding-bottom: 12px; \}/, 'a strip of cards leaves 12px under itself (it was 22px)');
  assert.match(css, /#cats > \.cb:last-of-type \{[^}]*margin-bottom: 12px !important;/, 'and the last block of the categories leaves the same 12px');
  assert.match(read('edit-mode.js'), /var MENU_ORDER = \['size_preset', 'open', 'edit_content', 'edit_text',[^\]]*'create_store'\];/, '«أبعاد العنصر» is the first item of the mouse menu, then «فتح الصفحة», then «تعديل المحتوى», then the owner\'s order of 2026-11-11 (owner, 2026-11-30); it was the 19th of 21 and sat below the bottom of the menu on every window height (the browser file editor-menu-size opens the real menu)');
  for (const id of ['copy', 'library_download', 'row_join', 'row_split']) assert.match(read('edit-mode.js'), new RegExp("registerTool\\(\\{ id: '" + id + "'[^\\n]*show: function \\(\\) \\{ return false; \\}"), id + ' is not in the mouse menu (owner, 2026-11-30) and stays registered');
  assert.match(read('editor/elan-editor.html'), /#menu\{[^']*max-height:calc\(100vh - 16px\)!important[^']*\}#menu button\{margin:2px 0!important/, 'and the menu is compact and as tall as the window, so its items are seen');
});

test('the icons under the footer logo keep their room from the logo drawing on a narrow phone (owner, 25 Nov); the browser file footer-gap measures it from the artwork', () => {
  assert.match(css, /footer \{\s*padding-bottom: clamp\(30px, calc\(73\.8% - 206px\), 100px\) !important;\s*\}/, 'the footer\'s bottom padding gives way as the phone narrows (a percentage, not vw: a scrollbar must not skew it) and is never more than the 100px it was');
});

test('the page behind the open menu or a sheet is not clipped away, the menu page is pure white, and the sheets give the page back through app.js (owner, 25 Nov); the browser file menu-open-page measures it', () => {
  const lock = (css.match(/body\.sheet-open \{[^}]*\}/) || [''])[0];
  assert.match(lock, /position: fixed !important;/, 'the page is frozen by fixing the body (app.js puts it at top:-scrollY)');
  assert.doesNotMatch(lock, /height\s*:/, 'with no height of its own: a body one window high lifted out of the window left a blank page behind the menu anywhere but the top');
  assert.doesNotMatch(lock, /overflow\s*:/, 'and no overflow:hidden, which clipped everything else away');
  assert.match(css, /#menu \{ background: #fff !important; \}/, 'the menu page is pure white');
  const app = read('app.js'), core = read('app-core.js');
  assert.match(app, /window\.ElanPageLock=\{hold:function\(\)\{lockBodyScroll\(true\)\},release:function\(\)\{syncBodyScroll\(\)\}\};/, 'app.js (a closure) offers the page lock to the store script');
  assert.equal((core.match(/ElanPageLock\.hold\(\)/g) || []).length, 6, 'the sheets freeze the page through it (cart, favourites, account, notices, the new password, and from 29 Dec the picture of a perfume opened bigger), so the place the visitor was at is remembered');
  assert.match(core, /function closeSheet\(\)\{[^\n]*ElanPageLock\.release\(\)/, 'and closing a sheet gives it back through it (taking the class off by hand threw him to the top, and the menu closed with Escape too)');
  assert.match(app, /root\.style\.scrollBehavior='auto';\s*window\.scrollTo\(0,y\);/, 'the place is put back at once, not scrolled back smoothly from the top');
});

test('«الرئيسية» of the trail returns to the place the visitor left the home page from, and the Categories / Occasions / Notes pages are pages of cards (owner, 26 Nov); the browser file inner-trail measures it', () => {
  const core = read('app-core.js');
  assert.match(core, /if\(!bd\.classList\.contains\('inner'\)\)bd\.dataset\.homeY=String\(bd\.classList\.contains\('sheet-open'\)\?\(parseInt\(bd\.dataset\.scrollY\|\|'0',10\)\|\|0\):\(window\.scrollY\|\|0\)\);/, 'the place is kept only when the visitor arrives from the home page (never overwritten between inner pages), and under a frozen page it is the one the lock kept');
  assert.match(core, /if\(!i\)\{document\.body\.classList\.remove\('inner'\);jumpTo\(parseInt\(document\.body\.dataset\.homeY\|\|'0',10\)\|\|0\)\}/, '«الرئيسية» puts the home page back at that place (it threw the visitor to the hero with scrollTo(0,0))');
  assert.match(core, /function colKey\(id,i\)/, 'the home Categories cards link by position (col|cats|0, the owner\'s saved edits are keyed to the text) and the page goes by key');
  assert.match(core, /if\(x\.k=='sec'&&\(x\.id=='cats'\|\|x\.id=='occ'\|\|x\.id=='notes'\)\)\{var fallback=[^\n]*homeCards=document\.querySelectorAll\('#main #'\+x\.id\+' \.card:not\(\[data-elan-clone\]\)'\)/, 'the page of Categories, Occasions or Notes is a page of its cards (one for each real card, never for a copy of the strips\' loop), taken from the cards of the home page as they are drawn now');
  assert.match(core, /tg\.appendChild\(homeCardCopy\(c\)\)/, 'each card of that page is a copy of the home page\'s card (its size and the picture the owner gave it), not a new card drawn from the page\'s own defaults, which showed the first size and the first pictures (owner, 26 Nov 14:03)');
  assert.match(core, /function homeCardCopy\(c\)\{[^\n]*data-elan-[^\n]*\['transform','position','z-index'/, 'the copy drops the editor\'s marks and the offsets that belong to the home page\'s card alone');
  assert.match(core, /homeBrands=x\.id=='brands'\?document\.querySelectorAll\('#main #brands \.card\.brandc'\):\[\]/, 'the page of the Brands shows the brand cards of the home page, each with the logo the owner gave it (it showed no logo at all, owner 26 Nov 18:01)');
  assert.match(core, /bg\.appendChild\(homeCardCopy\(b\)\)/);
  assert.match(css, /#view \.taxo-grid \.card \{[^}]*aspect-ratio: 4 \/ 3 !important;/, 'a card of that page without a size of its own is shaped like the cards of the home page (4:3); a size the owner gave it is inline and wins');
  assert.match(core, /<div class="card wide art" data-go="col\|cats\|'\+i\+'"(?: data-no-media="1")?>/, 'and the home Categories cards still link by position, so the ids of the owner\'s saved edits (hashed from that text) do not change');
});

test('the logo keeps its metallic gold outside the header while the storefront header stays white in every state', () => {
  const s3 = read('style-3.css'), acct = read('account.css'), top = read('style.css');
  const stops = 'linear-gradient(180deg,#e9c46a 0%,#c8962a 48%,#8a5e0c 52%,#b8861b 100%)';
  assert.ok(s3.includes('.logo b.gold{background:' + stops + ';-webkit-background-clip:text;background-clip:text;filter:drop-shadow(0 1px 0 rgba(90,55,0,.35))}'), 'the menu and About logo retain their independent deeper metallic gold');
  assert.doesNotMatch(s3, /\.logo b\.gold\{[^}]*#ffe08a/, 'and the pale gold is gone from the word');
  assert.match(acct, /body\.acct \.acct-mark b \{[^}]*background: linear-gradient\(180deg, #e9c46a 0%, #c8962a 48%, #8a5e0c 52%, #b8861b 100%\)[^}]*filter: drop-shadow\(0 1px 0 rgba\(90, 55, 0, \.35\)\)/, 'the orders page carries the same stops');
  assert.doesNotMatch(acct.match(/body\.acct \.acct-mark b \{[^}]*\}/)[0], /#ffe08a|#f3c94f/i, 'and not the pale or the old ones');
  const final = top.slice(top.lastIndexOf('/* ---------- Storefront header: softened continuous Afnan-style wash ----------'));
  const colors = final.slice(final.indexOf('html:not(.elan-editing) #bar .gold,'), final.indexOf('}', final.indexOf('html:not(.elan-editing) #bar .gold,')) + 1);
  assert.match(colors, /header \.logo b\.gold/);
  assert.match(colors, /color: #fff !important/);
  assert.match(colors, /-webkit-text-fill-color: #fff !important/);
  assert.doesNotMatch(colors, /hd-over|hd-pic|bar-over|hero-img|hero-pending/);
  assert.doesNotMatch(s3, /header::before/, 'no shade behind the logo any more: the owner called it a dark halo (2 Dec)');
  assert.doesNotMatch(s3 + top + read('app-core.js'), /--hcut/, 'and the --hcut that cut it at the hero\'s edge is gone with it');
  assert.doesNotMatch(s3, /header \.logo::before/, 'no shade on .logo itself either');
  const tag = s3.match(/header \.logo small,#menu \.logo small,\.alogo \.logo small\{[^}]*\}/)[0];
  assert.match(tag, /-webkit-text-stroke:\.5px #000/, 'the tagline is thickened with a .5px stroke (IBM Plex Sans Arabic has no weight above 700; it was .25px)');
  assert.match(top, /header \.logo small \{\s*font-size: 10px !important;/, 'and 10px on desktop and tablet (9px before 2 Dec, 11px until 6 Dec when the owner asked for it «a little smaller»; header-logo-hero.chromium.js keeps the floors, not the number)');
});

test('«إنشاء سيكشن» and «إنشاء كارت عطر» make a CARD with a size and a picture or video, not perfumes dropped on the page; the section card opens the page of its perfumes and the perfume card opens that perfume\'s page (owner, 28 Nov; section-cards.chromium.js measures it)', () => {
  const css = read('style.css'), core = read('app-core.js');
  assert.match(css, /\.elan-block\.elan-smart\.elan-smartcard \{[^}]*max-width: 340px; aspect-ratio: 4 \/ 3;[^}]*border: 0;[^}]*background: #fff center \/ 100% 100% no-repeat;/, 'a card of 340 wide and 4:3 until the owner picks a size, whose picture is stretched over the whole frame with no border around it');
  assert.match(css, /\.elan-smartcard > \.elan-bgvideo \{[^}]*object-fit: fill !important;/, 'a video on it fills the frame too');
  assert.match(css, /\.elan-smartcard > h4,\s*\.elan-smartcard > small,\s*\.elan-smartcard > \.st \{/, 'the card is only its picture: its words are never drawn, for a visitor or in the editor, and stay in the page (owner, 2 Dec 2026 widened 28 Nov)');
  assert.match(css, /\.elan-block\.elan-smart\.elan-smartcard\.elan-unavail \{ display: none; \}/, 'a card with nothing to open is not a dead end for a visitor');
  assert.match(layer, /if \(isCardKind\(b\.kind\)\) \{ root\.classList\.add\('elan-smartcard'\);[^\n]*fillSmartCard\(root, b\); \}\n\s+else if \(b\.kind === 'perfumes'\) fillSmartPerfumes\(root, b\);\n\s+else fillSmart\(root, b\.ref\);/, 'only a block of kind section or perfume is a card, the perfume cards (kind perfumes, 5 Dec) are the platform\'s own cards; the store, occasion and note blocks stay the strip');
  assert.match(layer, /'sx\|' \+ b\.ref/, 'the card of a section opens its own page');
  assert.match(layer, /'prod\|' \+ first\.id/, 'and the card of a perfume opens the perfume\'s page, as a perfume card does');
  assert.match(core, /p=='sx'\?\{k:'sx',ref:a\[1\],n:''\}/, 'the page stack of a section card is الرئيسية › its name (a card of the home page: nothing in between, owner 18 Dec)');
  assert.match(core, /if\(x\.k=='sx'\)\{h\+='<div id="sxf"><\/div><div class="grid section-perfume-grid"><\/div>'/, 'and the page lists its perfumes (with its own filter above them since 20 Dec)');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'section-cards.chromium.js')), 'its browser test is there');
});

test('an uploaded video plays by itself on a phone: muted, looping, inline', () => {
  assert.match(layer, /v\.muted = true; v\.loop = true; v\.autoplay = true; v\.setAttribute\('playsinline', ''\);/, 'the video the owner uploads to a card plays inline (phones otherwise open it full screen)');
  assert.match(layer, /v\.setAttribute\('muted', ''\); v\.setAttribute\('loop', ''\); v\.setAttribute\('autoplay', ''\); v\.setAttribute\('playsinline', ''\)/);
});

test('cards beside each other keep the shape the owner picked, and rows are 80px apart as the owner wants (back from 54px on 2026-11-30); the filter panel is one family of chip-sized pills (owner, 2026-11-29)', () => {
  assert.match(layer, /e\.el\.style\.setProperty\('aspect-ratio', rw \+ ' \/ ' \+ rh, 'important'\); e\.el\.style\.setProperty\('height', 'auto', 'important'\)/, 'a sized member of a row: the height follows the width by the chosen ratio (1:1 stays 1:1 when the row narrows it)');
  assert.match(layer, /:root\{--elan-gap-y:80px;/, 'the gap between rows is 80px: the owner asked for it back on 2026-11-30 after 54px (29 Nov) felt too tight around his cards');
  assert.match(layer, /return v > 0 \? v : 80; \}/);
  assert.doesNotMatch(layer, /--elan-gap-y:54px/, '54px was the one-day rhythm the owner took back');
  const css3 = read('style-3.css'), core = read('app-core.js');
  assert.match(css3, /\.filter-panel input,\.filter-panel select\{[^}]*height:32px;[^}]*border-radius:999px/, 'every control of the filter panel is a chip-sized pill');
  assert.doesNotMatch(core, /sel\('size'|data-k="min"|data-k="max"|lbl\+' — '/, 'no price, no size, no «— الكل» in the filter panel');
  assert.match(css3, /@media \(hover:hover\)\{\.chip:hover\{/, 'no sticky hover after a tap on a phone');
});

test('the header menu has no «عن Élan Scents» or «تواصل معنا»; the mouse menu starts with «أبعاد العنصر», «فتح الصفحة», «تعديل المحتوى» and lost copy, download and the two row items (owner, 30 Nov; editor-menu-parity and editor-groups run it)', () => {
  const core = read('app-core.js'), mode = read('edit-mode.js');
  assert.match(core, /var MENU_ORDER=\[1,2,3,4,6,5,7,8,9,10\]/, 'the menu page lists only the ten entries it kept');
  assert.doesNotMatch(core, /MENU_ANCHOR/, 'no anchor entries (about, contact) in the menu');
  assert.match(mode, /var MENU_ORDER = \['size_preset', 'open', 'edit_content', 'edit_text'/, 'size, page, content first');
  assert.match(mode, /registerTool\(\{ id: 'size_preset', label: 'أبعاد العنصر'/);
  assert.match(mode, /registerTool\(\{ id: 'open', label: 'فتح الصفحة'/);
  assert.match(mode, /registerTool\(\{ id: 'edit_content', label: 'تعديل المحتوى', ui: 'edit_content', show: function \(i\) \{ return !!\(i && i\.sectionCard\); \}/, '«تعديل المحتوى» only on a section or perfume card');
  for (const id of ['copy', 'library_download', 'row_join', 'row_split']) assert.match(mode, new RegExp("registerTool\\(\\{ id: '" + id + "'[^\\n]*show: function \\(\\) \\{ return false; \\}"), id + ' is not in the menu any more');
  assert.match(mode, /delete copy\.group;/, 'a card saved to the library is one card, not a member of a group');
});

test('cards made together are ONE group: --cg inside, 80px around, every card its own block; the panel makes 1 to 12 of them in one undo step, and «تعديل المحتوى» changes the same record at once (owner, 30 Nov; section-groups, panels, editor-groups and editor-section-update run it)', () => {
  const css = layer, panel = read('editor/editor-live-create.js'), data = read('railway/editor-data.js'), mode = read('edit-mode.js'), schema = read('design-schema.js');
  assert.match(css, /\.elan-group-grid\{[^}]*gap:var\(--cg,16px\)/, 'the cards of a grid are a platform gap apart');
  assert.match(css, /\.elan-group-strip\{[^}]*gap:var\(--cg,16px\);overflow-x:auto/, 'a strip scrolls with the same gap');
  assert.match(css, /\.elan-group>\*\{margin:0!important/, 'no margin between the cards of a group: only the platform gap');
  assert.match(layer, /&& \(shown\(c\) \|\| c\.classList\.contains\('elan-plain'\)\); \}\);   \/\/ a visible plain card must stay in its group while its media\/display state settles/, 'visible plain cards stay grouped while media settles; archived cards stay out');
  assert.match(schema, /GROUP_LIMITS = \{ cards: 12,/, 'twelve cards at most in a group');
  assert.match(mode, /case 'group\.create': return createGroup\(p\);/);
  assert.match(mode, /mutate\(function \(d\) \{ made\.forEach\(function \(b\) \{ d\.blocks\.push\(b\); \}\); d\.order = order; d\.groups = d\.groups \|\| \{\}; d\.groups\[gid\] = def; \}\);/, 'all the blocks and the group in ONE mutation (one undo step)');
  assert.match(panel, /var GROUP_MAX = 12;/);
  for (const text of ['عدد الكروت', 'طريقة العرض', 'عدد الصفوف', 'شبكة (صفوف)', 'شريط واحد قابل للتمرير', "'كارت ' + (idx + 1) + ' من ' + n", 'تعديل محتوى السيكشن', 'تعديل محتوى إعلان العطر', 'تعديل محتوى كارت العطر', 'حفظ التعديل', 'فورًا']) assert.ok(panel.includes(text), text);
  assert.match(panel, /live\.request\('group\.create'/, 'several cards: one group.create after the sections are made');
  assert.match(panel, /live\.request\('element\.create', Object\.assign\(\{ kind: 'smart'/, 'one card: as before');
  assert.match(panel, /showInPage\('section\.refresh'/, 'after an edit the page draws the section again from the catalog');
  assert.match(data, /action === 'section\.update' && req\.method === 'POST'/);
  assert.match(data, /action === 'section\.get'/);
  assert.match(data, /'\?id=eq\.' \+ encodeURIComponent\(row\.id\), 'PATCH', patch/, 'the same record is patched, no second one is made');
  assert.match(read('elan-host-bridge.js'), /'element\.create','group\.create','group\.update','perfumes\.layout','section\.refresh'/, 'the page accepts the new actions from the editor (the layout one is the perfume cards\', 5 Dec; the group one is for editing a whole group, 11 Dec)');
  for (const f of ['section-groups.chromium.js', 'panels.chromium.js']) assert.ok(fs.existsSync(path.join(__dirname, 'browser', f)), f + ' is there');
});

test('the design the owner saves from the editor keeps passing the schema (a saved design that the page refuses is a page without his edits)', () => {
  const ED = require('../design-schema.js');
  const result = ED.normalize(JSON.parse(read('design/home.json')), { strict: true });
  assert.ok(result.ok, 'design/home.json: ' + JSON.stringify(result.errors || []).slice(0, 400));
});

test('«الصورة كما رفعتها» (owner, 2 Dec 2026): a picture goes up as its own bytes, the banner has no dark veil, and nothing is written on the face of a section or perfume card', () => {
  /* the picture is uploaded untouched: a redraw into WebP .85 made the hero 280 KB from 2.5 MB and changed single pixels by up to 100 of 255 */
  assert.doesNotMatch(media, /toBlob|createImageBitmap|createElement\('canvas'\)|\bslim\b/, 'no step re-encodes an uploaded picture');
  assert.match(media, /async function uploadPicture\(file, folder, onProgress, skipLibrary\) \{\s*if \(file\.size > VIA_SERVER\) return uploadDirect\(file, onProgress \|\| function \(\) \{\}, folder, skipLibrary\);\s*var headers = \{ 'Content-Type': file\.type/, 'the chosen file is what is sent, through the server up to 10 MB and straight to storage above it');
  /* a picture of full quality is never refused for its size short of the bucket's own 50 MB (owner, 2026-12-04: «لايقبل جودة عالية»; a 10 MB wall refused every big export) */
  assert.match(media, /var isVideo = \/\^video\\\/\/\.test\(file\.type\), limit = 50 \* 1024 \* 1024;/, 'the picker refuses a picture only above 50 MB');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'railway', 'editor-media.js'), 'utf8'), /MAX_IMAGE_DIRECT_BYTES = 50 \* 1024 \* 1024/, 'and so does the server');
  /* the banner shows its picture as it is: no veil over it, its words carry their own shadow */
  assert.doesNotMatch(layer, /\.elan-banner:before/, 'no dark layer over a banner picture');
  assert.match(layer, /\.elan-banner h3,\.elan-banner p\{[^}]*text-shadow:/, 'the words on a banner stay readable by their own shadow');
  /* a card of a section or a perfume: with a picture or video its words are never drawn (visitor or editor), no editor gradient; with neither it is a plain white card with its name once it holds something (owner, 4 Dec 2026), blank until then */
  assert.match(css, /\.elan-smartcard > h4,\s*\.elan-smartcard > small,\s*\.elan-smartcard > \.st \{[^}]*clip: rect\(0 0 0 0\)/, 'the words are always visually hidden, in the page for a screen reader');
  assert.doesNotMatch(css, /html\.elan-editing \.elan-smartcard\[data-elan-media\]/, 'the editor does not bring the words or a gradient back');
  assert.match(css, /\.elan-block\.elan-smart\.elan-smartcard\.elan-empty \{ display: none; \}/, 'a visitor sees nothing for an empty card');
  assert.match(css, /\.elan-smartcard\.elan-empty-edit \{ background-color: #fff; \}/, 'the editor shows a white frame, no beige (owner, 4 Dec 2026), and no dashed line inside the editor\'s own frame (owner, 2 Dec 2026)');
  assert.doesNotMatch(css, /\.elan-smartcard\.elan-empty-edit \{[^}]*rgba\(200, 150, 42/, 'no beige tint on a new card');
  assert.match(css, /\.elan-smartcard\.elan-plain > h4,[^{]*\{\s*position: static;/, 'a plain card (no picture, but it holds something) shows its name and its button');
  assert.match(layer, /if \(bare && count > 0\) \{ var was = root\.classList\.contains\('elan-plain'\); root\.classList\.remove\('elan-empty', 'elan-empty-edit'\); root\.classList\.add\('elan-plain'\); if \(!was\) regroupSoon\(\); \}/, 'a card with no picture that holds perfumes is shown, not hidden (owner, 4 Dec 2026)');
  assert.doesNotMatch(css, /\.elan-smartcard\.elan-empty-edit \{[^}]*(dashed|outline)/, 'a dashed outline inside the frame the editor already draws is a frame inside a frame');
  assert.match(layer, /if \(bare\) root\.classList\.add\(window\.ELAN_EDITOR_PREVIEW \? 'elan-empty-edit' : 'elan-empty'\)/, 'a card with neither picture nor video starts blank until it is known what it holds');
});

test('ملاحظات المالك 7 ديسمبر 2026: كارت العطر بعرض كارت المنصة وحد 20 وصفحات بنقاط ترقيم ونسب الشعار موحدة', () => {
  const schema = read('design-schema.js'), layer = read('design-layer.js'), panel = read('editor/editor-live-create.js');
  assert.match(schema, /GROUP_MODES = \['grid', 'strip', 'pager', 'focus', 'hero', 'center'\]/, 'a group can be shown as a pager or as one of the three carousels');
  assert.match(layer, /function wirePager\(track, dots\)/, 'the dots of a pager');
  assert.match(layer, /\.elan-pager-track>\*\{[^}]*scroll-snap-align:center/, 'a page snaps by its centre (a start snap would take the side margin off every page)');
  assert.match(panel, /option\('strip', 'شريط واحد قابل للتمرير'\), option\('pager', 'صفحات كاملة بتمرير أفقي مع نقاط ترقيم'\)/, 'the Arabic option is right under the strip');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'logo-proportions.chromium.js')), 'the logo proportions have their browser test');
});

test('الهيدر فوق الكروت: الغمامة السابقة أخف والعناصر البيضاء والكروت بلا كبسولات', () => {
  const s3 = read('style-3.css');
  const final = css.slice(css.lastIndexOf('/* ---------- Storefront header: softened continuous Afnan-style wash ----------'));
  assert.match(css, /body::before\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?height:\s*var\(--header-wash-height, 120px\);[\s\S]*?rgba\(22, 23, 23, \.506\)[\s\S]*?rgba\(63, 63, 61, \.407\)[\s\S]*?rgba\(135, 133, 127, \.264\)[\s\S]*?rgba\(231, 230, 226, \.044\)/, 'the single fixed wash follows the tagline and raises every stop by 10% relative to before');
  assert.doesNotMatch(css, /rgba\(22, 23, 23, \.58\)|rgba\(63, 63, 61, \.46\)|rgba\(135, 133, 127, \.30\)|rgba\(231, 230, 226, \.05\)|rgba\(22, 23, 23, \.72\)|rgba\(63, 63, 61, \.57\)|rgba\(135, 133, 127, \.38\)/, 'neither earlier opacity set returns');
  assert.match(final, /#bar\s*\{[^}]*background:\s*transparent !important[^}]*backdrop-filter:\s*none !important/);
  assert.match(final, /header\s*\{[^}]*background:\s*transparent !important[^}]*backdrop-filter:\s*none !important/);
  assert.match(final, /header\s*\{[^}]*backdrop-filter:\s*none !important/);
  assert.match(final, /color: #fff !important/);
  assert.match(final, /-webkit-text-fill-color: #fff !important/);
  assert.match(final, /header \.ic svg \{ stroke: #fff !important/);
  assert.match(final, /header button\[data-n\]:not\(\[data-n="0"\]\)::after\s*\{[^}]*background: none !important/);
  assert.doesNotMatch(final, /header \.ic:before|header \.logo:before/);
  assert.match(css, /@supports not \(backdrop-filter:blur\(1px\)\)\{#sheet\{/,'fallback does not create a white panel behind the header');
  assert.match(core, /function hdUnder\(\)\{/, 'legacy content detection may continue, but the final CSS no longer uses it to recolour the header');
  /* «Masterpieces» is the gold of Élan (the logo's gold outside the header) */
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'), /<linearGradient id="gh"[^>]*><stop offset="0" stop-color="#e6c35c"\/>/, 'the icons\' gold gradient is the original one');
  /* «Masterpieces» is the gold of Élan (the logo's gold for a white page) */
  assert.match(s3, /#master h3\{background:linear-gradient\(180deg,#e9c46a 0%,#c8962a 48%,#8a5e0c 52%,#b8861b 100%\);-webkit-background-clip:text;background-clip:text;color:transparent;/, 'the title of the Masterpieces section is the logo\'s gold');
  /* «Scents» is bigger in the header (owner, 2026-12-04), and still fits the logo column beside «Élan» on the narrowest phone */
  /* …and since 2026-12-07 the header's words are one set of variables that the menu, About and the discovery card share: «Élan» --hd-le, «Scents» and the tagline its parts (the lengths are the same: 48/27, 48/26, 40/22, 34/19, 34/17.5) */
  assert.match(css, /:root \{ --hd-le: 48px; --lg-s: calc\(27 \/ 48\); --lg-t: calc\(10 \/ 48\); \}/); assert.match(css, /--hd-le: 40px; --lg-s: calc\(22 \/ 40\)/); assert.match(css, /--hd-le: 34px; --lg-s: calc\(19 \/ 34\)/); assert.match(css, /--lg-s: calc\(17\.5 \/ 34\); --lg-t: calc\(7 \/ 34\)/);
  assert.match(css, /header \.logo b \{ font-size: var\(--hd-le\) !important; \}\s*header \.logo span \{ font-size: calc\(var\(--hd-le\) \* var\(--lg-s\)\) !important; \}/);
  /* «Élan» a bit bigger: the menu panel is no longer a 135px strip above 480px, the word grows with its room, the About words are 40px and 19px */
  assert.match(css, /#menu \{\s*padding-top: 64px !important;\s*width: 32% !important;\s*max-width: 190px !important;/, 'the menu panel is 190px at most, as on a phone, so the larger word has room');
  assert.match(s3, /#menu a\.mlogo\{container-type:inline-size\}/, 'the logo of the menu has the room of its panel to measure against');
  /* owner 2026-12-07: «Élan» of the menu and of About is .95 of the header's, «Scents» and the tagline are the HEADER's parts of «Élan» (--lg-s, --lg-t), so the proportions are the same everywhere and the header is the largest */
  assert.match(s3, /#menu a\.mlogo \.logo\{--le:calc\(var\(--hd-le\)\*\.95\)\}\s*@supports \(width:1cqw\)\{#menu a\.mlogo \.logo\{--le:min\(calc\(var\(--hd-le\)\*\.95\),22cqw\)\}\}/, 'the word in the menu is the header\'s, a little less, and never wider than the room the logo has');
  assert.match(s3, /#menu a\.mlogo \.logo>div span\{font-size:calc\(var\(--le\)\*var\(--lg-s\)\)!important\}\s*#menu a\.mlogo \.logo small\{font-size:calc\(var\(--le\)\*var\(--lg-t\)\)!important\}/, 'in the menu: «Scents» and the tagline in the header\'s parts of «Élan»');
  assert.match(s3, /\.alogo \.logo\{--le:calc\(var\(--hd-le\)\*\.95\/1\.25\)\}\s*\.alogo \.logo b\{font-size:var\(--le\)!important\}\s*\.alogo \.logo span\{font-size:calc\(var\(--le\)\*var\(--lg-s\)\)!important\}\s*\.alogo \.logo small\{font-size:calc\(var\(--le\)\*var\(--lg-t\)\)!important\}/, 'and in the About section (drawn 1.25 times, so its words are 1/1.25 of what is meant)');
  assert.match(s3, /\.disc h4\.gold \.sc\{font-size:calc\(1em\*var\(--lg-s\)\)\}/, 'and «Scents» of «اكتشف عطرك مع Élan Scents» is the same part of its «Élan»');
  assert.match(fs.readFileSync(path.join(root, 'app-core.js'), 'utf8'), /<h4 class="gold"><span class="el">Élan<\/span> <span class="sc">Scents<\/span><\/h4>/, 'two spans, so the two words can have two sizes');
  /* «اكتشف عطرك مع Élan Scents» has the logo's gold */
  assert.match(s3, /\.disc h4\.gold\{background:linear-gradient\(180deg,#e9c46a 0%,#c8962a 48%,#8a5e0c 52%,#b8861b 100%\);-webkit-background-clip:text;background-clip:text;filter:drop-shadow\(0 1px 0 rgba\(90,55,0,\.35\)\)\}/, 'the heading of the discovery card is the metallic gold of the logo');
  /* in the editor the frame of a card is called by what it holds (the owner only found out the name of a section by opening «تعديل المحتوى»), and the two cards of «باقات وعروض» have no writing on them */
  assert.match(layer, /function blockName\(b\) \{[\s\S]*'كارت عطر'[\s\S]*'كارت سيكشن'[\s\S]*'بلوك إضافي'/, 'a section card and a perfume card are named by their section or perfume, «بلوك إضافي» only for what has no name');
  assert.match(layer, /function cardName\(card, i\) \{[\s\S]*'Masterpieces'/, 'the Masterpieces card is called Masterpieces, not «كارت ١»');
  assert.match(css, /\.card\.opair h4,\s*\.card\.opair small,\s*\.card\.opair \.st \{[^}]*clip: rect\(0 0 0 0\)/, 'the cards of «باقات وعروض» draw no writing, it stays in the page');
  assert.match(css, /\.card\.opair::after \{ display: none !important; \}/, 'and no dark fade that only helped read it');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'header-over-cards.chromium.js')), 'the browser guard for the frosted glass, the sizes and the gold is there');
});

test('«وصل حديثًا» و«قريبًا» (owner, 30 Nov – 1 Dec 2026): a section with nothing to show is hidden with its menu entry, and no waiting sentence fills an empty strip', () => {
  /* the visitor never sees either section while it is empty, the editor sees it faded; nothing says "waiting" in a strip */
  assert.match(core, /function sectionEmpty\(id\)\{return id==='soon'\?!\(DATA_READY&&ANNOUNCEMENTS\.length\):id==='new'\?!\(DATA_READY&&flagged\('new'\)\.length\):false\}/, 'both sections are empty until the catalog holds something for them');
  assert.match(core, /\(s\[0\]=='soon'\|\|s\[0\]=='new'\)&&sectionEmpty\(s\[0\]\)\?' class="elan-nodata"'/, 'an empty one is marked elan-nodata (hidden for a visitor, faded in the editor)');
  assert.match(core, /MENU_ORDER\.filter\(function\(i\)\{return !\(i==4&&sectionEmpty\('new'\)\)\}\)/, 'its menu entry goes with it');
  const stripFn = (core.match(/function strip\(id\)\{[^\n]*\}/) || [''])[0];
  assert.ok(stripFn.length > 20, 'strip() is found');
  assert.doesNotMatch(stripFn, /بانتظار|wait/i, 'no strip writes a waiting sentence');
  /* an empty strip adds no padding, so the gap between any two sections stays equal when one of them is empty or absent */
  assert.match(css, /#main > section \.strip:empty \{ padding-top: 0; \}/, 'an empty strip takes no room');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'new-arrivals-section.chromium.js')), 'the browser guard for appearing and disappearing is there');
});
test('«إنشاء إعلان عطر» (the old single-perfume tool, renamed) and the NEW «إنشاء كارت عطر»: perfumes picked from the filters, laid out as rows, one row or a strip, drawn as the platform\'s own perfume cards (owner, 5 Dec 2026; perfume-cards, panels and the home order are run by their browser files)', () => {
  const panel = read('editor/editor-live-create.js'), mode = read('edit-mode.js'), schema = read('design-schema.js');
  assert.match(mode, /\['create_perfume', 'إنشاء إعلان عطر'\]/, 'the old tool keeps its id and function under the new name');
  assert.match(mode, /registerTool\(\{ id: 'create_perfumes', label: 'إنشاء كارت عطر', ui: 'create'/, 'and the new tool is «إنشاء كارت عطر» with a panel');
  assert.match(mode, /'create_section', 'create_perfume', 'create_perfumes', 'create_brand'/, 'right after the old one in the menu');
  assert.match(layer, /else if \(b\.kind === 'perfumes'\) fillSmartPerfumes\(root, b\);/);
  assert.match(layer, /g\.innerHTML = list\.map\(function \(x\) \{ return pc\(x\); \}\)\.join\(''\);/, 'its cards are the platform\'s own perfume cards (price, cart, favourites, picture, a click opens the perfume), not a copy of them');
  assert.match(schema, /PERFUMES_LAYOUTS = \['row', 'rows', 'strip', 'glass'\], PERFUMES_PER_MAX = 20/, 'a single row, rows with N cards each, or a strip with N showing, or glass cards on a picture (15 Dec): up to 20 on a line (owner 7 Dec 2026, it was 6)');
  assert.match(panel, /'عدد العطور في كل صف'/); assert.match(panel, /'عدد العطور الظاهرة في الشريط'/); assert.match(panel, /'عدد العطور المختارة: '/);
  assert.match(panel, /showInPage\('perfumes\.layout'/, '«تعديل المحتوى» changes the layout of the same block');
  assert.match(css, /\.elan-pcards \.grid\.section-perfume-grid \{[^}]*max-width: calc\(var\(--cols, 2\) \* var\(--cw\)/, 'the block is as wide as its cards need and is centred: the cards keep the platform\'s size');
  assert.match(css, /\.elan-pcards \.grid\.section-perfume-grid > \.card\.pf \{ width: var\(--cw\); min-width: 0; \}/, 'a card of these blocks is ALWAYS the platform\'s card width (owner 7 Dec: they came out squeezed): the number on a line never narrows it');
  assert.match(css, /\[data-elan-layout="strip"\] \.grid\.section-perfume-grid > \.card\.pf[^{]*\{ flex: 0 0 var\(--cw\) !important;/, 'a strip and a single row keep one line of full-size cards and swipe');
  for (const f of ['perfume-cards.chromium.js', 'panels.chromium.js']) assert.ok(fs.existsSync(path.join(__dirname, 'browser', f)), f);
});
test('the softened header wash does not change the counters and brands page order', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('<div id="hero">') < html.indexOf('<div id="stats">') && html.indexOf('<div id="stats">') < html.indexOf('<div id="intro">'), 'hero, counters, then the title block (the page moves the title after the brands)');
  assert.match(layer, /function placeIntro\(\)/, 'the design layer keeps the title block after the brands whatever order a design saves');
  const final = css.slice(css.lastIndexOf('/* ---------- Storefront header: softened continuous Afnan-style wash ----------'));
  assert.match(css, /body::before\s*\{[\s\S]*?height:\s*var\(--header-wash-height, 120px\);[\s\S]*?rgba\(22, 23, 23, \.506\)/, 'the existing single wash follows the tagline with a 10% relative opacity increase');
  assert.match(final, /#bar\s*\{[^}]*background:\s*transparent !important/);
  assert.match(final, /header\s*\{[^}]*background:\s*transparent !important/);
  assert.match(final, /header \.ic svg \{ stroke: #fff !important/);
  assert.doesNotMatch(final, /backdrop-filter:\s*blur\(/, 'no separate frosted-glass panel');
});
test('the notes and occasions cards show their picture as uploaded: no fade over it, and the name keeps a shadow of its own (owner, 6 Dec 2026; card-fit.chromium.js measures the pixels)', () => {
  const css = read('style.css');
  assert.match(css, /#notes \.card\.art::after,\s*#occ \.card\.art::after,\s*#view \.taxo-notes \.card\.art::after,\s*#view \.taxo-occ \.card\.art::after \{ display: none !important; \}/, 'the dark fade («the fog») is not drawn over a notes or occasions card, on the home page or on the section page');
  assert.match(css, /#view \.taxo-occ \.card\.art \.st \{ text-shadow: 0 1px 3px rgba\(0, 0, 0, \.85\)/, 'the name stays and is read by its own shadow, not by a fade');
});
test('store product pictures are shown on one white backdrop by a script that reads each picture (owner, 6 Dec 2026): only product pictures, never the owner\'s banners/cards/hero, and a picture that is not a plain light backdrop is left as sent (img-white.test.js and img-white.chromium.js run it)', () => {
  const white = read('img-white.js');
  assert.match(white, /var SELECTOR = '\.card\.pf \.pim img, \.pdi img';/, 'only the perfume card picture and the product page picture');
  assert.match(read('index.html'), /<script src="\/img-white\.js\?v=dev"><\/script>/, 'the storefront loads it');
  assert.match(white, /FLAT_SHARE = 0\.8;/); assert.match(white, /LIGHT_MIN = 190;/); assert.match(white, /NEUTRAL_SPREAD = 36;/);
  assert.match(white, /'transparent'/); assert.match(white, /'already-white'/); assert.match(white, /'tinted'/); assert.match(white, /'not-flat'/); assert.match(white, /'dark'/);
  assert.doesNotMatch(white, /localStorage|sessionStorage|fetch\(|XMLHttpRequest/, 'it edits nothing, stores nothing and uploads nothing');
  for (const f of ['img-white.chromium.js']) assert.ok(fs.existsSync(path.join(__dirname, 'browser', f)), f);
  assert.ok(fs.existsSync(path.join(__dirname, 'img-white.test.js')));
});
test('a perfume card shows the WHOLE picture, never a cut one (owner, 9 Dec 2026: «الكارت يحتوي مقاس صورة العطر بدون قص»): the photo frame stays fixed and the picture is fitted inside it with object-fit:contain on the frame\'s white; card-fit.chromium.js samples real pixels for a square, a wide and a tall picture', () => {
  const s3 = read('style-3.css');
  assert.match(s3, /\.card\.pf \.pim img\{[^}]*object-fit:contain;/, 'the perfume card picture is contained, not covered: four out of five store pictures are square and the frame is 541:674');
  assert.doesNotMatch(s3, /\.card\.pf \.pim img\{[^}]*object-fit:(cover|fill)/, 'no cover/fill on the perfume card picture (it cut a fifth off each side of the bottle)');
  assert.match(s3, /\.card\.pf \.pim\{[^}]*aspect-ratio:541\/674;[^}]*background:#fff;/, 'the frame itself is fixed and white, so the cards of one row stay identical and the bands beside a picture are not seen');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'card-fit.chromium.js')));
  assert.match(read('tests/browser/card-fit.chromium.js'), /a perfume card shows its WHOLE picture/, 'the pixel test exists');
});
test('ملاحظات المالك 9 ديسمبر 2026 على المكتبة: العنصر المحذوف يُصنَّف بما هو لا بمعرّفه ويُحذف نهائيًا من المحرر، وصور وجه كارت السيكشن والعطر لا تدخل المكتبة', () => {
  const lib = read('editor/editor-live-library.js'), edit = read('edit-mode.js'), bridge = read('elan-host-bridge.js'), media = read('editor/editor-media.js'), server = read('railway/editor-media.js');
  assert.match(lib, /function categoryOfBlock\(block\)/, 'a block of his own is placed by what it is (banner, text, picture, video, section card, perfume card)');
  assert.match(lib, /entry\.section = categoryOfBlock\(block\) \|\| 'other'/, 'so the archive is not one pile under «أخرى»');
  assert.match(lib, /entry\.purge \? onPurge\(entry\) : onDelete\(entry\)/, '«حذف نهائي» works for his own archived elements');
  assert.match(edit, /case 'archive\.purge':/); assert.match(bridge, /'archive\.purge'/);
  assert.match(edit, /\^x-\[A-Za-z0-9_-\]\+\$/, 'and only for them: a platform element can only be restored');
  assert.match(media, /var url = await window\.elanPickMedia\(\);/, 'a picture or video put on any element is not recorded in the library (owner, 2026-12-12: nothing uploaded goes to the library; it is filled by «حفظ العنصر في المكتبة»)');
  assert.match(media, /var skipLibrary = opts\.library !== true;/);
  assert.doesNotMatch(media, /KEEPS_IN_LIBRARY/);
  assert.match(server, /if \(skip\) return null;/, 'the server stores the file and records nothing');
  for (const f of ['editor-archive-purge.test.js', 'editor-card-face-upload.test.js']) assert.ok(fs.existsSync(path.join(__dirname, f)), f);
});
test('a group of cards that start blank joins its grid when they are shown, not one under the other (owner, 6 Dec 2026: «الأربع كروت أحيانًا بتنزل فوق بعض»; section-groups.chromium.js reproduces it with four cards with no picture whose sections arrive late)', () => {
  const dl = read('design-layer.js');
  assert.match(dl, /function regroupSoon\(\)/, 'a card that comes into view outside its group box repaints the layout once');
  assert.match(dl, /if \(!was\) regroupSoon\(\);/, 'when a blank card becomes plain');
  assert.match(read('tests/browser/section-groups.chromium.js'), /four cards with no picture yet still end up as two rows of two/, 'the browser test exists');
  assert.match(read('scripts/live-editor-check.js'), /data-lib-cat/, 'the live editor check looks at an empty library folder, not at the owner\'s archived section cards');
});
test('a horizontal strip scrolls freely, with no snapping to brake it (owner, 12 Dec 2026: «تحريك الاسكرول الأفقي... تقيل شوية مش سلس وفيه زي فرملة»): perfume, section-card, brand and category strips have no scroll-snap, and the heart button of a card has no backdrop blur of its own', () => {
  const s3 = read('style-3.css'), s1 = read('style.css'), dl = read('design-layer.js');
  assert.match(s3, /\n\.strip\{[^}]*scroll-snap-type:none;/, 'the home strips (brands, offers, notes, occasions…) are free scrollers');
  assert.match(s3, /\n\.category-cards\{[^}]*scroll-snap-type:none;/);
  assert.match(s3, /@media\(max-width:960px\)\{\s*\.category-cards\{[^}]*scroll-snap-type:none;/);
  assert.match(s1, /\.elan-pcards\[data-elan-layout="row"\] \.grid\.section-perfume-grid, [^{]*\{[^}]*scroll-snap-type: none;/, 'the perfume strip');
  assert.match(dl, /\.elan-group-strip\{[^}]*scroll-snap-type:none;/, 'the strip of a group of cards');
  for (const [name, css] of [['style-3.css', s3], ['style.css', s1]]) {
    assert.doesNotMatch(css, /(^|[^-])scroll-snap-type:\s*x\s+(mandatory|proximity)[^}]*\}\s*\n?\.(strip|category-cards)\b/, name + ': no snapping on a free strip');
  }
  assert.match(dl, /\.elan-pager-track\{[^}]*scroll-snap-type:x mandatory;/, 'the pager is the one that snaps: one whole page at a time is its point');
  assert.match(s3, /\n\.favb\{(?![^}]*backdrop-filter)[^}]*\}/, 'the heart button on every perfume card has no backdrop blur: it was re-blurred on every frame of a sideways scroll');
});
test('the brand cards are pages of three rows of three in one strip with a dot for each page, no oval arrow above it, the card filling its cell and following the shape picked for it by its height only, the gap one value across and down, and the page of Brands the same grid centred (owner, 13 Dec 2026: «نفس مقاس كارت الصورة… ٣ صفوف وشريط عرض واحد… نقط أسفل الحاوية أقلب كصفحة وكل صفحة ٩ كروت»، «الارتفاع يستجيب والعرض لا»، «المسافة يمين العمود أصغر من شماله»)', () => {
  const css = read('style.css'), core = read('app-core.js'), dl = read('design-layer.js');
  assert.match(css, /#brands \.bpager \{[^}]*display: flex;[^}]*overflow-x: auto;[^}]*scroll-snap-type: x mandatory;[^}]*max-width: 538px;[^}]*margin-inline: auto;[^}]*padding-inline: 0;/, 'a strip of pages: it turns a whole page at a time, with no side padding that would pull a tapped dot\'s page back');
  assert.match(css, /#brands \.brpage,\s*#view \.brands-grid \{\s*display: grid;\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);\s*gap: var\(--brand-gap\);/, 'a page is three columns, and the gap across and down is ONE value (so a lower card never leaves a wider gap under it)');
  assert.match(css, /#brands \.brpage \{ flex: 0 0 100%;[^}]*scroll-snap-stop: always; \}/, 'a page is as wide as the strip');
  assert.match(css, /#brands \.bpager\.jump \{ scroll-snap-type: none; \}/, 'a tap on a dot goes straight to its page (a stop at every page halted it at the second)');
  assert.match(css, /html #brands \.brpage \.card\.brandc,\s*html #view \.brands-grid \.card\.brandc \{\s*flex: none;\s*width: auto;\s*height: auto;[^}]*aspect-ratio: 5 \/ 4;/, 'a brand card fills its cell at 5:4 on the home page and on the page of Brands');
  assert.match(css, /#view \.brands-grid \{ max-width: 538px; margin-inline: auto; \}/, 'the page of Brands is centred: the room on both sides of the cards is the same');
  assert.match(css, /#brands \.bdot\.on \{ width: 22px; background: #c8962a; \}/, 'the dot of the page in view is the long gold one');
  assert.match(core, /\(s\[0\]=='brands'\?'':'<span class="sub" data-go="sec\|'/, 'the brands section draws no oval arrow');
  assert.match(core, /if\(s\[2\]=='b'\)inner=brandPages\(\);/, 'the brand cards are chunked into pages of nine');
  assert.match(core, /function wireBrandPager\(\)/, 'and a dot is drawn for each page');
  assert.match(dl, /function fitBrandCards\(\)/, 'a size picked for a brand card changes its height and not its width');
  assert.match(read('tests/browser/storefront.chromium.js'), /pages of three rows of three in one strip, a dot for each page turns to it/, 'the browser test exists (pages, dots, a tap on a card, the shape picked and the gaps, the page of Brands centred)');
});
test('one «near» gap: title ↔ arrow ↔ strip, and a card ↔ the strip of perfumes under it, is what Masterpieces has, 10px (owner, 12 Dec 2026: «اجعل المسافة بين كارت ماستر بيسز وشريط العطور مقياسًا ثابتًا… بين كارت للجنسين وشريطه وكارت المناسبات وشريطه»)', () => {
  const css = read('style.css'), dl = read('design-layer.js');
  assert.match(css, /:root \{ --elan-near-gap: 10px;/, 'one variable, the 10px that Masterpieces has between its card and its strip');
  assert.match(css, /#main > section > \.sub \{ margin: var\(--elan-near-gap\) auto 0; \}/, 'the oval arrow is that far under its title and that far above its strip (no 16–18px under it any more)');
  assert.match(css, /#intro \.magic p\.sub \{[^}]*margin: var\(--elan-near-gap\) auto 0;[^}]*\}/, 'and so is the arrow of «سحر الخليج بين يديك» (in its one rule, which storefront-owner-tweaks reads as the last one for that selector)');
  assert.match(css, /#main > section \.strip \{ padding-top: var\(--elan-near-gap\); \}/, 'the strip starts that far under whatever is above it (Masterpieces card, the arrow)');
  assert.match(dl, /var NEAR_AFTER = \{ intro: 1, cats: 1, occ: 1 \};/, 'a strip of perfumes right after «سحر الخليج»\'s arrow, the Categories cards or the Occasions strip');
  assert.match(dl, /gapBetween\(prev, u\) - prev\.airB - u\.airT/, 'sits that far under them (spaceRows), not the 80px of two different rows');
  assert.match(dl, /\} else root\.appendChild\(g\);\s*respace\(\);/, 'and the rows are spaced again once the cards of a strip are in (31 Dec: they arrive after the rest of the page, so the first spacing saw the block empty and left 8px too much under «سحر الخليج بين يديك»; it made near-gaps fail at random)');
  assert.match(read('tests/browser/near-gaps.chromium.js'), /one near gap: title ↔ arrow ↔ strip/, 'the browser test exists and measures every pair at three widths');
});
test('the cards of Notes and Occasions carry no writing; the name of the card in view shows ABOVE their strip, under the title, with a dot for each card under the cards, changing as it scrolls (owner, 12 Dec 2026; the dots 31 Dec: «واعمل نقط مبين السحب»; the name back above on 2 Jan 2027: «اجعلها فوق الكارت»)', () => {
  const css = read('style.css'), core = read('app-core.js');
  assert.match(css, /#notes \.strip \.card h4,\s*#notes \.strip \.card small,\s*#notes \.strip \.card \.st,\s*#occ \.strip \.card h4,[^{]*\{\s*position: absolute !important;[^}]*clip: rect\(0 0 0 0\) !important;/, 'the words on the cards are hidden visually, not deleted: a screen reader still reads them, and the pages of Notes and Occasions keep theirs');
  assert.match(css, /\.strip-name \{[^}]*margin: calc\(var\(--elan-near-gap\) - var\(--title-tail\) - var\(--name-ink\)\) auto 0;\s*min-height: 26px;/, 'the name line keeps its height even while empty, so nothing under it moves when the name changes; it is pulled up under the title as far as the arrow of «سحر الخليج» stands (2 Jan 2027: above the cards again)');
  assert.match(css, /:root \{ --elan-near-gap: 10px; --title-tail: 11px; --name-ink: 6px; \}/, 'the blank above the letters of a name (the average of the names) is one number, the one taken off the margin');
  assert.match(css, /\.strip-name \{[^}]*overflow-x: clip;\s*overflow-y: visible;/, 'a size or a font the owner gives the name from the editor (his saved Amiri 24) is not cut off at the top or the bottom of its line');
  assert.match(css, /\.strip-dots \{[^}]*margin: 4px 0 12px;/, 'the dots are 4px under the strip, and keep the 12px that every other section keeps under its last card, so the way to the next title is the usual one');
  assert.match(css, /\.strip-dot\[aria-current="true"\] \{ width: 22px; border-radius: 4px; background: #c8962a; \}/, 'the lit dot is the long gold one of the carousels');
  assert.match(core, /\(s\[0\]=='notes'\|\|s\[0\]=='occ'\?'<div class="strip-name" aria-live="polite"><\/div>':''\)\+\(s\[0\]=='cats'\?catBlocks\(\)/, 'the name (announced politely to a screen reader) stands before the strip, under the title, for notes and occasions');
  assert.match(core, /\(s\[0\]=='brands'\?'<div class="bdots"><\/div>':''\)\+\(s\[0\]=='notes'\|\|s\[0\]=='occ'\?'<div class="strip-dots" hidden><\/div>':''\)/, 'and the dots come after the strip, under the cards');
  assert.match(core, /function nameStrips\(\)/, 'and a scroll of the strip rewrites it with the card nearest its middle');
  assert.match(core, /var strip=label\.nextElementSibling;while\(strip&&!strip\.classList\.contains\('strip'\)\)strip=strip\.nextElementSibling;[\s\S]*var dots=strip\.nextElementSibling;/, 'the strip is the one after the name, and the dots the element after the strip');
  assert.match(core, /function stripDots\(strip,dots,best\)/, 'the same scroll lights the dot of that card');
  assert.match(core, /!c\.hasAttribute\('data-elan-clone'\)/, 'the copies of the loop are not counted: one dot for each real card');
  assert.match(core, /mine=strip\.querySelectorAll\('\.card:not\(\[data-elan-clone\]\)'\)\[k\][\s\S]*\(c\.__elanOf\|\|c\)!==mine/, 'and a tap on a dot brings the nearest copy of its card to the middle; the card is looked up when the dot is tapped (the page may have drawn the cards again since the dots were made, and a card kept from then matched nothing: the tap did nothing)');
  const se = read('tests/browser/strip-names.chromium.js');
  assert.match(se, /\['title', 'label', 'strip', 'dots'\]/, 'the browser test exists at three widths and holds the order: title, name, strip, dots');
  assert.match(se, /a tap on a dot brings its card to the middle/, 'and the tap on a dot');
});
test('the header wash goes on past the tagline: its height is the tagline bottom over .76, so the tagline sits on the 76% stop that is still .264 dark (owner, 11 Dec 2026: «الغمامة المتدرجة تنتهي قبل التاج لاين فخليها تنتهي بعد التاج لاين»)', () => {
  const core = read('app-core.js');
  assert.match(core, /var WASH_TAIL=\.76;/, 'one number: the stop of the gradient the tagline sits on');
  assert.match(core, /setProperty\('--header-wash-height',\(b\/WASH_TAIL\)\.toFixed\(2\)\+'px'\)/, 'the wash is taller than the tagline by the part of the gradient after that stop');
  assert.match(read('style.css'), /rgba\(135, 133, 127, \.264\) 76%,/, 'and that stop is where it is');
  assert.match(read('tests/browser/header-over-cards.chromium.js'), /the wash ends below the tagline, not at it/, 'the browser tests measure it at three widths in every state');
});
test('«تعديل المحتوى» on a card of a group also edits the group\'s container: one box, one `group.update`, one undo step, nothing sent when it was left alone (owner, 11 Dec 2026: «ممكن اعمل التعديل كمان على الحاوية»)', () => {
  const live = read('editor/editor-live-create.js'), em = read('edit-mode.js'), bridge = read('elan-host-bridge.js');
  assert.match(live, /class: 'groupField groupEditBox'/, 'the box is in the panel, as a .groupField like the other parts that are not in the original panel');
  assert.match(live, /showInPage\('group\.update', \{ id: grp\.id, mode: regroup\.mode, rows: regroup\.rows \}\)/, 'and saving sends the group\'s way of showing its cards');
  assert.match(live, /var regroup = groupChanged\(\) \? groupChoice\(\) : null;/, 'only when it was changed');
  assert.match(em, /function updateGroup\(p\)/, 'the editor changes the whole group in one step (mutate)');
  assert.match(em, /case 'group\.update': return updateGroup\(p\);/, 'it is an action of the page');
  assert.match(bridge, /'group\.create',\s*'group\.update'/, 'the host lets it through');
  assert.match(read('tests/browser/panels.chromium.js'), /shows the group\\'s way of showing its cards, and changing it changes the whole group/, 'the browser test exists');
});

test('«وصل حديثًا» and the name under the titles of Notes and Occasions stand as far under their title as the arrow of «سحر الخليج بين يديك» does, measured from the TEXT of the title, which the h3\'s invisible 11px must not add to (owner, 14 Dec 2026: «اجعل المسافة بين وصل حديثا والسهم… كما هي المسافة بين سحر الخليج بين يديك والسهم»، «المسافة بين عنوان السكاشن وبين اسم الكارت أسفلها كما هي…»)', () => {
  const css = read('style.css');
  assert.match(css, /:root \{ --elan-near-gap: 10px; --title-tail: 11px; --name-ink: 6px; \}/, 'the tail the h3 keeps under its text (h3:after, 2px + 9px of margin, kept so no spacing moved when the gold line went) is one number, not a guess in each rule');
  assert.match(css, /#main > section > \.sub \{ margin: var\(--elan-near-gap\) auto 0; \}/, 'the arrow keeps the near gap under whatever stands above it');
  assert.match(css, /#main > section > h3 \+ \.sub \{ margin-top: calc\(var\(--elan-near-gap\) - var\(--title-tail\)\); \}/, 'but under an h3 it takes the tail off, so «وصل حديثًا» ↔ its arrow reads as «سحر الخليج» ↔ its arrow (the h2 of #intro has no tail)');
  assert.match(read('style-3.css'), /h3:after\{content:'';display:block;width:42px;height:2px;margin:9px auto 0;background:none/, 'the tail is still the one the number says (style-3.css, 2px + 9px of margin): a change there changes --title-tail with it');
  const near = read('tests/browser/near-gaps.chromium.js');
  assert.match(near, /title text to arrow/, 'the browser test compares the two arrows from the text of their titles');
  assert.match(near, /the name above the cards of Notes and of Occasions stands as far under the title\\'s text as the arrow of «سحر الخليج بين يديك» does, the cards a near gap under it, and the dots 4px under the strip/, 'and the names of Notes and Occasions are measured again from the text of their title (above the cards, 2 Jan 2027; they were under the cards from 31 Dec), at three widths');
});
test('the brand cards keep the perfume cards\' gap across and down in the page, in the editor and while the sentence shows, whatever size the owner gives a card: the caption is written on the foot of the card, inside it (owner, 14 Dec 2026: «المسافات البينية بين صفوف وعمدان كروت البراندات… نفس المقاس الحالي بين كروت العطور… ولما اعدل مقاس كروت البراندات تظل ثابتة»)', () => {
  const css = read('style.css');
  assert.match(css, /:root \{ --brand-gap: var\(--cg\); \}/, 'the gap of the brand cards IS the gap of the perfume cards (--cg), not a number of its own');
  assert.match(css, /#brands \.brpage \.card\.brandc \.bcap,\s*#view \.brands-grid \.card\.brandc \.bcap \{[^}]*top: auto;[^}]*bottom: 3px;/, 'the name (editor) and the «بانتظار ربط كتالوج المتاجر» sentence sit on the foot of the card...');
  assert.doesNotMatch(css, /#brands \.brpage \.card\.brandc[^{]*\{[^}]*margin-bottom:\s*(26|32|54)px/, '...so no card keeps room under itself for them: a card never pushes the row under it down');
  const sf = read('tests/browser/storefront.chromium.js'), cf = read('tests/browser/card-fit.chromium.js');
  assert.match(sf, /the gaps between the brand cards are the gap between the perfume cards/, 'the browser test measures the gaps against --cg in the page');
  assert.match(sf, /and the gaps are still the perfume cards.{1,2} gap after the size was edited/, 'after a size is edited');
  assert.match(sf, /the row below does not leave extra room for the sentence/, 'while the sentence shows');
  assert.match(sf, /on the page of Brands the gaps are the perfume cards.{1,2} gap too/, 'and on the page of Brands');
  assert.match(cf, /it takes no room under the card, the row gap stays the perfume cards.{1,2} gap/, 'in the editor too');
});
test('a swipe turns exactly one page of brands, and one card of Notes or of Occasions, and the card stops in the middle under the title with its name above it (owner, 14 Dec 2026: «لما اسحب الصفحة يمين فالصفحة بالكامل تنسحب»، «الكارت يفرمل ويقف تحت العنوان وفوقه اسمه… ٥ سحبات لعرض الـ٥ كروت»)', () => {
  const css = read('style.css'), core = read('app-core.js');
  assert.match(css, /#brands \.bpager \.card \{ scroll-snap-align: none; \}/, 'the cards of a brand page are not stops: every card carries scroll-snap-align:center (style-3.css) and inside a snapping strip any descendant with a snap align is a stop, so the pager halted at the middle of a column, not at a page\'s edge (only a finger shows it)');
  assert.match(css, /html #main #notes \.strip,\s*html #main #occ \.strip \{\s*scroll-snap-type: x mandatory;\s*padding-inline: var\(--strip-pad, 0px\);/, 'the strips of Notes and Occasions stop on a card...');
  assert.match(css, /html #main #notes \.strip \.card,\s*html #main #occ \.strip \.card \{\s*scroll-snap-align: center;\s*scroll-snap-stop: always;/, '...in the middle, and a quick swipe does not run past the next one');
  assert.match(core, /pad=function\(\)\{var c=strip\.querySelector\('\.card'\)[^}]*setProperty\('--strip-pad',v\)\}/, 'the strip carries half of what is left beside a card (--strip-pad, read from the card, which the owner may resize), so the first and the last card can reach the middle');
  assert.match(read('style-3.css'), /\n\.strip\{[^}]*scroll-snap-type:none;/, 'the perfume strips keep the free scroll of 13 Dec');
  const t = read('tests/browser/swipe-pages.chromium.js');
  assert.match(t, /Input\.dispatchTouchEvent|touchSwipe/, 'the browser test uses a real touch sequence, not a scrollLeft written by a script');
  assert.match(t, /every swipe, short or long, slow or quick, turns exactly one whole page/, 'for the brand pages');
  assert.match(t, /the strip stops on a card in the middle, under the title, one card for each swipe/, 'and for Notes and Occasions');
  assert.match(t, /the perfume strips keep the free scroll/, 'and that the perfume strips are still free');
});

test('ملاحظات المالك 15 ديسمبر 2026: ثلاثة كاروسيلات بأسمائها العربية في «طريقة العرض»، سحبة = كارت، والاسم أسفل الكارت', () => {
  const schema = read('design-schema.js'), layer = read('design-layer.js'), panel = read('editor/editor-live-create.js'), mode = read('edit-mode.js');
  assert.match(schema, /GROUP_MODES = \['grid', 'strip', 'pager', 'focus', 'hero', 'center'\]/, 'the three carousels are group modes');
  ['كاروسيل التركيز بجوانب مضبّبة', 'كاروسيل الكارت البطل', 'صورة مركزية باسمها أسفلها'].forEach((name) => assert.ok(panel.includes(name), name + ' is an option in the panels (created and edited), by its Arabic name'));
  assert.match(panel, /GROUP_MODES|SHOW_MODES/, 'the panel reads the schema\'s own list of modes'); assert.match(mode, /ED\.GROUP_MODES/, 'and so does the editor action that creates and updates a group');
  assert.match(layer, /\.elan-car-track>\*\{[^}]*scroll-snap-align:center;scroll-snap-stop:always/, 'a card is a stop and a quick swipe does not run past the next one');
  assert.doesNotMatch(layer, /backdrop-filter/, 'no backdrop blur in the layer: it was the brake of the strips (owner, 13 Dec)');
  assert.match(layer, /filter:var\(--car-filter,none\)/, 'the soft sides are the cards\' own filter (blur and dimming of focus, none for the others), switched off in the editor');
  assert.match(layer, /html\.elan-editing \.elan-car-track>\*\{filter:none\}/, 'the editor shows the cards sharp');
  assert.doesNotMatch(layer, /T\(\)\.shop|elan-group-hero[^{]*>\.st\{/, 'the hero has no «تسوّق الآن» button (owner, 23 Dec 21:29: «احذف زر تسوق الان»)');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'carousel-modes.chromium.js')), 'the carousels have their browser test');
});

test('ملاحظات المالك 15 و27 ديسمبر 2026: «بطاقات زجاجية على خلفية صورة» تخطيط `glass` لكارت العطر، الصورة تملأ الإطار وكل كارت زجاج مُصنفر بنفسه (والتمويه لا يعمل إلا والكتلة قرب الشاشة) وعنوان المالك فوق الصورة', () => {
  const schema = read('design-schema.js'), layer = read('design-layer.js'), panel = read('editor/editor-live-create.js'), mode = read('edit-mode.js'), css = read('style.css');
  assert.match(schema, /PERFUMES_LAYOUTS = \['row', 'rows', 'strip', 'glass'\]/, 'glass is a layout of the perfume cards');
  assert.ok(panel.includes('بطاقات زجاجية على خلفية صورة'), 'it is an option of «إنشاء كارت عطر» (and of «تعديل المحتوى»), by its Arabic name');
  assert.match(mode, /b\.kind === 'perfumes' && b\.layout === 'glass'/, 'the picture or video behind the cards goes through the media-card flows (upload, delete, archive)');
  const glass = css.slice(css.indexOf('.elan-block.elan-pcards.elan-glass {'), css.indexOf('/* «قريبًا» / «إصدارات مرتقب وصولها»'));
  assert.ok(glass.length > 400, 'the glass block of style.css is found');
  assert.match(glass, /\.elan-glass > \.elan-glass-bg \{[^}]*background-size: 100% 100%[^}]*object-fit: fill/, 'the picture or video fills the frame (21 Nov)');
  /* 27 Dec 2026, the owner's six screenshots: each CARD is the pane (the tray under them is only a holder); the blur is on only while the block is near the screen, and the page's own white card rule (two ids) is beaten */
  const tray = glass.slice(glass.indexOf('.elan-glass .elan-glass-tray {'), glass.indexOf('\n', glass.indexOf('.elan-glass .elan-glass-tray {')));
  assert.doesNotMatch(tray, /backdrop-filter|filter:\s*blur/, 'the tray is only a holder: no frost on it any more');
  assert.match(glass, /\.elan-glass\.elan-glass-live \.grid\.section-perfume-grid > \.card\.pf:not\(#_f\):not\(#_g\) \{[^}]*backdrop-filter: blur\(16px\)/, 'each card blurs what is behind it, only under `.elan-glass-live`');
  assert.equal((glass.match(/backdrop-filter/g) || []).length, 4, 'the card\'s live rule and its prefixed twin, and the two names in the `@supports not` test; nowhere else in the glass block');
  assert.match(glass, /\.elan-pcards\.elan-glass \.grid\.section-perfume-grid > \.card\.pf:not\(#_f\):not\(#_g\) \{[^}]*border-radius: 22px !important[^}]*box-shadow:[^}]*!important/, 'the card says its own corners and shadow over the page\'s `.card:not(#_f):not(#_g)` rule');
  assert.match(layer, /function watchGlass\(root, on\)[\s\S]*new IntersectionObserver\([\s\S]*toggle\('elan-glass-live', e\.isIntersecting\)[\s\S]*rootMargin: '240px 0px'/, 'design-layer.js switches the frost on and off from an IntersectionObserver (the CSS owns the blur itself)');
  assert.match(layer, /elan-glass-title[\s\S]{0,80}role[\s\S]{0,200}textContent = String\(gtext\)/, 'the owner\'s title is set as text, never as html');
  assert.doesNotMatch(glass, /#f6ecd4|beige|rgba\(\s*20,\s*12,\s*4,\s*\.[3-9]/, 'no beige panel and no dark veil over the picture');
  assert.doesNotMatch(layer, /backdrop-filter/, 'still none in design-layer.js: the blur belongs to the stylesheet');
  assert.doesNotMatch(layer + css, /elan-car-arrow|elan-car-prev|elan-car-next|function wireGlass|function chevron/, 'no arrows in the glass layout either (owner, 23 Dec 21:29: «مفيش أسهم نهائي»): the cards are swiped');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'perfume-cards.chromium.js')), 'it has its browser test');
});

test('ملاحظة المالك 27 ديسمبر 2026: «الزجاجة خارجة من الإطار»: كارت الصورة المركزية بصورته شفاف تمامًا (لا أبيض ولا حلقة ولا ظل ولا قص) فتظهر PNG شفافة كما رُسمت، وكارت بلا صورة يبقى أبيض', () => {
  const layer = read('design-layer.js');
  assert.match(layer, /\.elan-group-center \.elan-car-track>\.elan-block\.elan-smartcard:not\(\.elan-plain\):not\(\.elan-empty-edit\)\{background-color:transparent;box-shadow:none\}/, 'a centre card with a picture has no white behind it and no ring');
  assert.match(layer, /\.elan-car-track>\.elan-block\.elan-smartcard\{overflow:visible/, 'and it clips nothing (nor does any card of the three carousels, since 28 Dec: the name is under the picture in all of them)');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'carousel-modes.chromium.js')), 'the browser test draws a transparent PNG and reads the pixels');
});

test('ملاحظات المالك 18 ديسمبر 2026: فحص Lighthouse أسبوعي وباليد فقط، لا مع كل رفعة (كان نحو 95% من نقل صور التخزين، من سيرفرات GitHub لا من زائر)', () => {
  const wf = read('.github/workflows/live-performance.yml');
  assert.doesNotMatch(wf, /^  (push|pull_request|workflow_run):/m, 'no run per push: each one loaded the whole home page three times from the storage host');
  assert.match(wf, /^  schedule:/m, 'the weekly run stays');
  assert.match(wf, /^  workflow_dispatch:/m, 'and so does the manual one');
  assert.ok(fs.existsSync(path.join(__dirname, 'live-performance-workflow.test.js')), 'it has its own test');
});

test('ملاحظات المالك 17 – 19 ديسمبر 2026: صور المحرر في حاوية R2 الخاصة بنا وتُخدَّم من `/media/` بنفس بايتاتها، لا من تخزين سبابيس الذي تجاوز حصة النقل (جودة الصور ثابتة لا يُتنازل عنها)', () => {
  const cfg = JSON.parse(read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual(cfg.r2_buckets, [{ binding: 'MEDIA', bucket_name: 'elan-media' }], 'the bucket the owner enabled R2 for');
  assert.ok(cfg.assets.run_worker_first.includes('/media/*'), 'the Worker is asked before the static layer');
  const core = read('cloudflare/worker-core.js');
  assert.ok(core.indexOf("media.PREFIX") !== -1 && core.indexOf('media.PREFIX') < core.indexOf('return serveAssetWithRange(request'), 'the media route comes before the range handler of the static files');
  const up = read('railway/editor-media.js');
  assert.ok(up.indexOf('await uploadToBucket(session, c, buf') < up.indexOf('await uploadToImageKit(c, buf'), 'the bucket is the first home of an uploaded picture, ImageKit and Supabase follow');
  assert.match(read('lib/media-store.js'), /cacheControl: FOREVER/, 'the stored file is cached for a year');
  assert.doesNotMatch(read('lib/media-store.js'), /require\(['"](?:sharp|canvas|jimp)|\.toBuffer\(|\.resize\(|OffscreenCanvas|createImageBitmap/, 'the bytes are never redrawn or recompressed on the way');
  for (const f of ['tests/media-store.test.js', 'tests/editor-upload-r2.test.js']) assert.ok(fs.existsSync(path.join(__dirname, '..', f)), f + ' exists');
});

test('ملاحظات المالك 18 ديسمبر 2026: تسلسل الدخول — كل كارت يضيف خطوته فقط (الرئيسية › رجالي › العطر) بلا «كل العطور» ولا «الفئات» ولا «البراندات»، وكل خطوة تعيد صفحتها بفلاترها ومكان التمرير، والرئيسية تعيد الكارت (page-trail.chromium.js)', () => {
  const core = read('app-core.js'), edit = read('edit-mode.js');
  assert.match(core, /function go\(g,el\)\{[^\n]*inPage=!!\(P\.length&&document\.body\.classList\.contains\('inner'\)&&el&&\(el===true\|\|\(el\.closest&&el\.closest\('#view'\)\)\)\)/, 'a card inside the page adds itself to the trail of the page; anything outside it (the menu, the header, a sheet, the quick search) starts one from the home page');
  assert.doesNotMatch(core, /P=p=='prod'\?\[H,\{k:'sec',id:'all'\}/, 'the generic «كل العطور» step is gone from the trail of a perfume');
  assert.doesNotMatch(core, /\[H,\{k:'sec',id:'brands'\},\{k:'brand'|\[H,\{k:'sec',id:'stores'\},\{k:'store'|\[H,\{k:'sec',id:'offers'\},\{k:'col',id:'offers',i:'bundles'\}/, 'and so are the steps of the brands, the stores and the bundles');
  assert.match(core, /cur\.F=keepF\(\);cur\.y=window\.scrollY\|\|0;cur\.fo=!!document\.querySelector\('#view \.filter-panel\[open\]'\);/, 'the page the visitor leaves keeps its filters, its place and whether the panel of the filters is open');
  assert.match(core, /if\(t\.k=='prod'&&cur\.k=='prod'\)base\.pop\(\)/, 'a perfume after a perfume replaces it');
  assert.match(core, /if\(back&&x\.F\)\{for\(var fk in x\.F\)F\[fk\]=x\.F\[fk\]\}/, 'coming back gives the page its filters before it is drawn');
  assert.match(core, /\{P=P\.slice\(0,i\+1\);openP\(true\)\}/, 'a step of the trail is opened as a way back, not as a new page');
  assert.match(core, /if\(x\.ry!=null\)\{jumpTo\(x\.ry\);x\.ry=null\}\}\);return\}/, 'the page of a section\'s card, which fills late, takes its place when it has filled');
  assert.match(edit, /window\.go\(g, e\.el\)/, 'the editor enters a page as the visitor does, with the card he pressed');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'page-trail.chromium.js')), 'its browser test is there');
});

test('ملاحظات المالك 20 – 21 ديسمبر 2026: ثقل فتح المنصة والسكرول — صورة التصميم تُطلب عند اقتراب عنصرها وبنفس عنوانها، وكارت الشريط يُراقَب بالنسبة لشريطه، وصور الكروت المدمجة تنتظر التصميم، وفحص الهيدر يُخفَّف', () => {
  const dl = read('design-layer.js'), core = read('app-core.js'), early = read('hero-early.js'), css = read('style.css');
  assert.match(dl, /function setBackground\(el, url, important\) \{\s*if \(!lazyOn\(\) \|\| shownUrls\[url\]\) \{/, 'a visitor\'s picture is held back until its element is near; the editor (lazyOn false) draws it at once, and so does a picture this page has already shown (22 Dec: a repaint must not flash it white)');
  assert.match(dl, /new IntersectionObserver\(function \(entries\) \{\s*entries\.forEach\(function \(e\) \{ if \(e\.isIntersecting\) showPicture\(e\.target\); \}\);\s*\}, \{ root: strip, rootMargin: STRIP_MARGIN \}\)/, 'the cards of a strip are watched against the strip itself, one by one');
  assert.match(dl, /rootMargin: '900px 700px'/, 'the strip (or the element) is first watched against the window with a margin');
  assert.doesNotMatch(dl, /\.url\s*\+\s*['"]\?|toDataURL|OffscreenCanvas|createImageBitmap/, 'the address of a picture is never changed and the picture never redrawn');
  assert.match(early, /root\.classList\.add\('elan-art-wait'\);\s*setTimeout\(artDone, 6000\)/, 'the built-in card pictures wait for the saved design, and never for more than six seconds');
  assert.match(dl, /function artReady\(\)/, 'and the design layer lets them go once the design is painted, missing or failed');
  assert.match(css, /html\.elan-art-wait \.card\.art \.artbg img/, 'the built-in pictures of the cards are hidden while it waits');
  assert.match(core, /Math\.max\(90,250-\(Date\.now\(\)-hdUAt\)\)/, 'the header looks at what is under it at most once per 250 ms while the page moves');
  assert.match(core, /pic\+=hit;if\(on\?\(pic>=2\|\|pic\+n-i-1<2\):\(pic>=3\|\|pic\+n-i-1<3\)\)break\}/, 'and stops as soon as the answer is settled');
  /* 26 Dec 2026: a style snapshot put back over a card must not take its picture (or the wait for it) away */
  assert.match(dl, /function blockPicture\(el, url\) \{ el\.__elanBlockPic = \{ url: url, important: false \}; setBackground\(el, url, false\); \}/, 'a block\'s own picture is kept on the element apart from its style');
  assert.match(dl, /function restorePicture\(el\) \{\s*var p = el && el\.__elanBlockPic;\s*if \(!p \|\| el\.__elanMediaPic\) return;\s*setBackground\(el, p\.url, p\.important\);/, 'and put back after a restore (not over an edit\'s own picture)');
  assert.match(dl, /else el\.setAttribute\('style', was\); restorePicture\(el\); \}\);/, 'after the rows are undone');
  assert.match(dl, /else n\.setAttribute\('style', was\); restorePicture\(n\); \}\); \}/, 'after a size window is closed');
  assert.match(dl, /delete el\.__elanMediaPic;\s*restorePicture\(el\);/, 'and after an edit is taken off');
  assert.equal((dl.match(/blockPicture\(root, b\.image\)/g) || []).length, 2, 'the cards of sections and perfumes, and the banners, use it');
  /* 27 Dec 2026: a carousel (focus, hero, centre) far down the page asked for its front card and two each side the moment it was wired: a phone asked for 33 of the design's 52 pictures at open */
  assert.match(dl, /var looped = !edit && real\.length >= 2[\s\S]*var twins = looped \? makeTwins\(track, real\) : \[\];[\s\S]*isNear = !lazyOn\(\)/, 'a carousel wakes its cards only once it is near the window (and always in the editor)');
  assert.match(dl, /track\.__elanOpen = function \(\) \{ if \(isNear\) return; isNear = true; var L = cards\(\);/, 'and it is the page\'s picture watch that opens it (the track of a carousel is a scroller again since 31 Dec, so the track itself is watched)');
  assert.match(dl, /if \(isNear\) wakeAround\(list, now\);/, 'paint() no longer asks for the front cards by itself');
  assert.match(dl, /function wake\(list, now\) \{ if \(isNear\) wakeAround\(list, now\); \}[\s\S]*wake\(list, now\);\s*\}\s*\/\* (?:the card that has just crossed|the whole paint)/, 'nor does commit(): every wake goes through the near check');
  assert.match(dl, /if \(t\.__elanOpen\) t\.__elanOpen\(\);/, 'the page\'s picture watch tells the carousel when it is near');
  /* 28 Dec 2026: the strips of Notes and Occasions (loopStrip) woke their middle card and two each side the moment they were wired: ten pictures at open, a screen and a half below the window */
  assert.match(dl, /var isNear = !lazyOn\(\);\s*strip\.__elanOpen = function \(\) \{ if \(isNear\) return; isNear = true; wake\(\); \};\s*function wake\(\) \{ if \(!isNear\) return;/, 'a looping strip wakes its cards only once it is near the window (and always in the editor)');
  for (const f of ['lazy-pictures', 'scroll-cost']) assert.ok(fs.existsSync(path.join(__dirname, 'browser', f + '.chromium.js')), f + ' browser test is there');
});

test('ملاحظات المالك 20 ديسمبر 2026: «الترتيب» بدل زر السعر في خمس صفحات، «باقات» و«عروض» تبادليان، فلتر لصفحة كارت السيكشن، وسهم الصعود العائم، والواتساب في الفوتر لا عائمًا', () => {
  const core = read('app-core.js'), html = read('index.html'), css = read('style-3.css');
  assert.match(core, /\{P\.length&&xs&&xs\.k=='sx'|var xs=P\[P\.length-1\];if\(xs&&xs\.k=='sx'\)\{sxPaint\(xs\);return\}/, 'the page of a section card is filtered and painted by its own function');
  assert.match(core, /if\(F\[key\]\)F\[key=='bun'\?'off':'bun'\]=false;/, 'the bundles and offers buttons are alternatives');
  assert.doesNotMatch(core, /closest\('#wa'\)/, 'the floating WhatsApp sign has no click handler any more');
  assert.doesNotMatch(html, /id="wa"/, 'and it is not in the page');
  assert.match(html, /<button id="totop" type="button"/, 'the floating back-to-top button is in the page');
  assert.match(html, /<script src="\/scroll-top\.js\?v=dev" defer><\/script>/, 'and its script is loaded');
  assert.match(read('vercel.json'), /scroll-top\.js/, 'and is fingerprinted with the other shared scripts');
  assert.match(css, /footer \.fcols \.fwa\{display:flex!important/, 'the WhatsApp entry of the footer beats the footer\'s block rule');
  assert.doesNotMatch(css, /#totop\{[^}]*safe-area-inset/, 'the button asks the browser for no safe-area inset');
  for (const f of ['scroll-top', 'storefront-offers-bundles']) assert.ok(fs.existsSync(path.join(__dirname, 'browser', f + '.chromium.js')), f + ' browser test is there');
});

test('ملاحظات المالك 20 ديسمبر 2026 (صفحة العطر): أيقونات تفتح كل منها ما يخصه بترتيب النوتات فالمناسبات فالفئات فوصف المتجر بكلامه وحده، وأسماؤها تتبع لغة الصفحة', () => {
  const core = read('app-core.js'), css = read('style-3.css');
  assert.match(core, /ks=\[nts\?\['notes',l\.fam,[^\]]*\]:null,occs\?\['occ',l\.ocs,[^\]]*\]:null,cats\?\['cats',l\.cats3,[^\]]*\]:null,txt\?\['desc',l\.desc,txt\]:null\]\.filter\(Boolean\)/, 'the icons come in the owner\'s order: notes, occasions, categories, the store\'s description');
  assert.match(core, /bar=ks\.length\?'<div class="pdx">'\+ks\.map\(function\(k\)\{return '<section class="pds" id="pds-'\+k\[0\]\+'"><h4 class="pdsh"><span class="pdsi">'\+ic\[k\[0\]\]\+'<\/span><span>'\+k\[1\]\+'<\/span><\/h4><div class="pdpane" id="pdp-'\+k\[0\]\+'">'\+k\[2\]\+'<\/div><\/section>'\}\)/, 'each part is a section with its small heading and its pane, all in sight (owner, 28 Dec: no buttons)');
  assert.doesNotMatch(core, /data-pdk|class="pdik"|aria-expanded="false" aria-controls="pdp-|\.pdic \[data-pdk\]/, 'the row of icon buttons and its click handler are gone');
  assert.match(core, /\(desc\?'<p class="pdt" dir="auto">'\+dirLines\(desc\)\+'<\/p>':''\)/, 'the store\'s description goes in untouched, each line in its own direction (descPane, owner 28 Dec: the paragraph\'s first letter no longer decides for every line)');
  assert.match(core, /function lineDir\(s\)\{[^}]*a>e\?'rtl':e>a\?'ltr':'auto'\}/, 'a line runs the way most of its words do: an Arabic sentence with English names from the right, an English title from the left');
  assert.match(read('style.css'), /\.pd \.pdln\s*\{\s*display:\s*block/, 'a line of the description is a box of its own, so its direction also decides where it starts');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'product-description-direction.chromium.js')), 'product-description-direction browser test is there');
  assert.match(core, /txt=descPane\(p\.sd,p\.desc,p\.comp,l\)/, 'the page hands the store\'s three texts to descPane as they are');
  assert.doesNotMatch(core, /<dl class="pdl">/, 'the old list of rows is gone');
  assert.match(core, /function nmOf\(k,id\)\{[^}]*CATALOG_KEYED_LABELS\[lang\]/, 'the name of a note, an occasion and a category is read in the language the page has now, not the one it had when the data came');
  assert.match(css, /\.pds\{padding:[^}]*border-top:1px solid #efe6d2\}/, 'a hairline between the parts, no boxes');
  assert.doesNotMatch(css, /\.pdik\b|\.pdpane\[hidden\]/, 'no style of the old icon buttons is left');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'product-page-parts.chromium.js')), 'product-page-parts browser test is there');
});

test('ملاحظات المالك 29 ديسمبر 2026 (صفحة العطر): «العائلة العطرية» بدل «النوتات»، وزر السلة بذهبي المنصة، وزرّا + و− للكمية، وصورة العطر تُكبَّر منفصلة وتُغلق بعلامة X', () => {
  const core = read('app-core.js'), css = read('style-3.css');
  assert.match(core, /fam:'العائلة العطرية'/, 'the first part is called the fragrance family');
  assert.match(core, /fam:'Fragrance family'/, 'and the same in English');
  assert.match(css, /\.pdadd\{[^}]*background:var\(--btn-gold\)[^}]*color:#fff/, 'the add-to-cart button is the gold of the platform\'s .btn, not the dark brown');
  assert.match(core, /data-qstep="-1"[^>]*disabled>\\u2212<\/button><input id="qty"[^>]*><button type="button" class="qb" data-qstep="1"/, 'the quantity has its − and its +, the number between them');
  assert.match(core, /function openZoom\(id\)\{[^}]*s\.dataset\.kind='zoom'[^}]*ElanPageLock\.hold\(\)/, 'the picture opens in the sheet (the page behind keeps its place, the back button and Escape close it)');
  assert.match(core, /<img src="'\+sizedImg\(p\.img,900\)\+'" alt="" data-zoom="'\+p\.id\+'"/, 'the picture of the page is the thing to press');
  assert.match(css, /#sheet\[data-kind="zoom"\] \.sheet-close\{position:fixed!important/, 'the X stays in the corner when the picture is taken to twice its size and moved about');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'product-page-buy.chromium.js')), 'product-page-buy browser test is there');
});

test('ملاحظات المالك 22 ديسمبر 2026: الصور المدمجة القديمة لكروت الفئات والمناسبات والنوتات محذوفة نهائيًا، وزر الرجوع يتبع تسلسل الدخول خطوة خطوة', () => {
  const core = read('app-core.js'), texts = read('texts.js'), app = read('app.js');
  for (const f of ['category-men', 'category-women', 'category-unisex', 'occasion-day', 'occasion-night', 'note-citrus']) {
    assert.ok(!fs.existsSync(path.join(__dirname, '..', 'assets', 'cards', f + '.webp')), f + '.webp is deleted for good');
    assert.ok(![core, texts, app, read('style.css'), read('style-3.css'), read('design-layer.js')].some((t) => t.includes(f + '.webp')), f + '.webp is not named anywhere');
  }
  assert.match(texts, /var ART=\{\};/, 'the built-in picture map is empty: a card shows only what the owner gave it');
  assert.doesNotMatch(app, /window\.ART\s*=\s*Object\.assign/, 'app.js no longer paints the old pictures over the map');
  assert.match(core, /data-no-media="1"/, 'a card without a picture of the owner is the plain white base, as before the owner uploads one');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'cards', 'masterpieces.webp')), 'the picture of Masterpieces was not on the owner\'s list and stays');
  /* Back: each step of the trail is an entry of the browser's history, an open menu or sheet is one more entry on top of its page */
  assert.match(core, /var TH=\(function\(\)\{/, 'the history follows the trail');
  assert.match(core, /function mark\(d,o\)\{return\{elan:1,d:d,o:o\?1:0\}\}/, 'an entry says how deep the trail is and whether something is open on it');
  assert.match(core, /window\.addEventListener\('popstate',function\(e\)\{/, 'Back and Forward are followed by the page');
  assert.match(core, /window\.ELAN_EDITOR_PREVIEW\|\|!window\.history/, 'the editor\'s preview never touches the history');
  assert.match(core, /if\(typeof TH!=='undefined'\)TH\.sync\(\)\}/, 'every page opened tells the history');
  assert.match(core, /a\[href\^="#"\]/, 'a link to a place on the page adds no entry of its own');
  assert.ok(fs.existsSync(path.join(__dirname, 'browser', 'back-trail.chromium.js')), 'its browser test is there');
});

test('ملاحظات المالك 23 ديسمبر 2026: الكاروسيلات الثلاثة على مقاسات لقطاته (التركيز والبطل والمركزية) وبلا أسهم على الجنبين', () => {
  const layer = read('design-layer.js');
  const vars = (mode) => (layer.match(new RegExp("\\.elan-group-" + mode + "\\{([^}]*)\\}")) || [])[1] || '';
  const num = (v, name) => parseFloat((v.match(new RegExp('--' + name + ':(-?[\\d.]+)')) || [])[1]);
  const fw = (v) => +v.match(/--fw:min\((\d+)px,(\d+)vw\)/)[2];
  const focus = vars('focus'), hero = vars('hero'), center = vars('center');
  // 23 Dec: measured on the owner's screenshots; 28 Dec: the middle card is 74% of the screen in all three («كبّر الكارت… نفس مقاس التصميم الثاني»)
  assert.ok(fw(focus) === 74 && fw(hero) === 74 && fw(center) === 74, 'the middle card is 74% of the screen in focus, hero and center');
  assert.match(focus, /--car-small:\.86 \.86/, 'focus: the neighbours are .86');
  assert.match(hero, /--car-small:\.78 \.78/, 'hero: the neighbours are .78');
  assert.match(center, /--car-small:1 1/, 'center: the neighbours are the same size as the middle one (owner, 25 Dec: «مقاسات الكروت تكون متساوية مثل النوتات والمناسبات»)');
  assert.match(focus, /--car-filter:blur\(3px\)/, 'focus: the neighbours are blurred a little and not DARKENED at all (owner, 25 Dec: «تعتيم الكارت اليمين والكارت الشمال»; 28 Dec: «التعتيم غامق قوي قوي» at .5 → .78; 30 Dec: «شديد قوي وغامق جدًا» at .92 with 5px; 31 Dec: «خفف تعتيم كروت الجانبية»)'); assert.doesNotMatch(focus, /brightness/, 'no brightness filter on any side card'); assert.match(focus, /--car-fade:1/, 'and not faded towards the page\'s white');
  assert.match(hero, /--car-filter:none/, 'hero: the neighbours are sharp'); assert.match(center, /--car-filter:none/, 'center: sharp and whole too (owner, 28 Dec: «ألغى التعتيم الكروت الجانبية»: the 9px blur over a dark poster was the dark smudge)');
  assert.match(center, /--car-fade:1/, 'center: not faded');
  assert.doesNotMatch(layer, /--car-dim|--car-blur/, 'one variable, --car-filter, carries the blur and the dimming of a mode');
  assert.match(layer, /filter:var\(--car-filter,none\)/, 'the dimming is a filter of the card itself, beside its blur (no veil, no backdrop filter)');
  /* a side card is tucked behind the middle one when the step between the two (1 + gap, in middle-card widths) is less than half the middle card plus half the side card: focus .88 < .93, hero .94 > .89, center 1.04 */
  assert.ok(num(focus, 'car-gap') < -0.07 && num(hero, 'car-gap') > -0.11 && num(center, 'car-gap') >= 0, 'only focus tucks its neighbours behind the middle card, and by a little; the others sit a short step apart. Every step is about one card wide, so that one swipe is one card (31 Dec: it was .39 of a card, and a swipe ran past three)');
  assert.match(layer, /\.elan-car-track>\*\+\*\{margin-inline-start:calc\(var\(--fw\) \* var\(--car-gap/, 'the step is a margin (a gap cannot be negative), so the first and last card still reach the middle');
  assert.match(layer, /CAROUSEL_SHAPE = \{ focus: '3 \/ 2', hero: '4 \/ 5', center: '16 \/ 9' \}/, 'the shapes: 3:2, 4:5 and 16:9');
  assert.doesNotMatch(layer, /mask-image/, 'no edge mask any more: the neighbours are the picture, not a fade');
  assert.match(layer, /opacity:var\(--car-fade,1\)/, 'the neighbours\' paleness is each mode\'s own variable');
  assert.match(layer, /var z = String\(20 - Math\.min\(19, Math\.abs\(i - now\)\)\)/, 'the nearer to the middle, the nearer to the eye');
  // owner 2026-12-23 09:36: «ألغى الأسهم اللي في الأجناب» — the three carousels have no round arrows (the glass layout keeps its own)
  const fn = layer.slice(layer.indexOf('function wireCarousel'), layer.indexOf('var CAROUSELS = '));
  assert.ok(fn.length > 500, 'found wireCarousel');
  assert.doesNotMatch(fn, /elan-car-arrow|elan-car-prev|elan-car-next|chevron\(/, 'wireCarousel makes no arrows');
  assert.doesNotMatch(layer + read('style.css'), /elan-car-arrow|elan-car-prev|elan-car-next|function wireGlass|function chevron/, 'no arrows anywhere, the glass layout included (owner, 23 Dec 21:29: «مفيش أسهم نهائي»)');
  // owner 2026-12-23 21:29: the hero has no button; 28 Dec: the name is UNDER the picture of the card in front in all three, not on it (it covered the poster's own printed words)
  assert.match(layer, /\.elan-car-track>\.elan-smartcard\.is-active:not\(\.elan-plain\)>h4\{position:absolute;top:calc\(100% \+ 16px\)/, 'the name of the card in front is written under its picture, in all three carousels');
  assert.doesNotMatch(layer, /\.elan-group-(focus|hero) \.elan-car-track>\.elan-smartcard:not\(\.elan-plain\)\{[^}]*justify-content:flex-end/, 'and no longer at the bottom OF the card');
  assert.match(layer, /\.elan-car-track\{[^}]*padding-block:14px 62px/, 'the track leaves room under the cards for it');
  assert.match(layer, /\.elan-car-track>\*\{[^}]*scroll-snap-align:center;scroll-snap-stop:always/, 'and one swipe stops on a card because the browser snaps to each card and may not run past one (stop: always), as the strips of Notes do (31 Dec)');
  const browserTest = fs.readFileSync(path.join(__dirname, 'browser', 'carousel-modes.chromium.js'), 'utf8');
  assert.ok(browserTest.includes('the three have the middle card of the same size'), 'a browser test compares the three side by side');
  assert.ok(browserTest.includes("assert.equal(m.arrows, 0"), 'and checks no arrow is left');
});

test('ملاحظات المالك 25 ديسمبر 2026: الكاروسيلات تكرر الكروت ولا تقف عند آخر كارت، ونسخها للعين وحدها وللزائر وحده، وكارت الصورة المركزية لا يقصّ اسمه إن أُعطي مقاسًا', () => {
  const layer = read('design-layer.js');
  const fn = layer.slice(layer.indexOf('function wireCarousel'), layer.indexOf('function wakeCard'));
  const shared = layer.slice(layer.indexOf('function scrubTree'), layer.indexOf('function wireCarousel'));   // what the carousels and the strips of Notes and Occasions share
  assert.match(fn, /function idle\(\)[\s\S]*jumpTrack\(track,/, 'a move that ends on a copy puts the track back on the same real card, one set over, once the track has stopped');
  assert.match(shared, /track\.insertBefore\(copy\(o\), real\[0\]\)[\s\S]*track\.appendChild\(copy\(o\)\)/, 'the cards stand three times: a copy of the set before the real cards and one after');
  assert.match(shared, /c\.setAttribute\('aria-hidden', 'true'\)/, 'a copy is hidden from a screen reader');
  assert.match(shared, /a\.name\.indexOf\('data-elan-'\) === 0\) x\.removeAttribute/, 'and has none of the editor\'s identity (the layer must never paint or list a copy as an element)');
  assert.match(fn, /var edit = !!\(window\.ELAN_EDITOR_PREVIEW \|\| document\.documentElement\.classList\.contains\('elan-editing'\)\);[\s\S]*var looped = !edit && real\.length >= 2/, 'the editor shows the cards once');
  assert.match(fn, /new MutationObserver\(/, 'a copy follows its original (words, picture, size) when the page changes it');
  assert.match(layer, /function wakeAround\(list, now\)[^\n]*if \(src && src\.__elanPic\) showPicture\(src\)/, 'the original of a copy in view gets its picture even when it is a whole set away');
  assert.match(layer, /\.elan-car-track\.elan-car-jump>\*\{transition:none!important\}/, 'the put-back does not animate (the card must not seem to change)');
  assert.match(layer, /var imp = function|imp\(el, 'overflow', 'hidden'\)/, 'fitMedia still clips a sized card');
  assert.match(layer, /el\.parentNode\.classList\.contains\('elan-car-track'\)\)\) imp\(el, 'overflow', 'hidden'\)/, 'but a card of a carousel is not clipped: its name is written under the picture (24 Dec, the owner\'s phone; all three since 28 Dec)');
  const t = fs.readFileSync(path.join(__dirname, 'browser', 'carousel-modes.chromium.js'), 'utf8');
  assert.ok(t.includes('the loop: the cards stand three times') && t.includes('after the last card the first one comes again') && t.includes('gave a size still shows its name'), 'the browser test covers the loop, the wrap both ways and the clipped name');
});

test('ملاحظات المالك 28 ديسمبر 2026 (الكاروسيلات على هاتفه): الأوسط 74% في الثلاثة، تعتيم واحد خفيف في التركيز وصفر في المركزية، الاسم تحت صورة الكارت الأمامي، السحب لا يُنازَع، والرجوع من صفحة داخلية يعيد الكارت الأمامي نفسه', () => {
  const layer = read('design-layer.js');
  const fn = layer.slice(layer.indexOf('function wireCarousel'), layer.indexOf('function wakeCard'));
  /* one size, one filter */
  for (const m of ['focus', 'hero', 'center']) assert.match(layer, new RegExp("\\.elan-group-" + m + "\\{--fw:min\\(480px,74vw\\)"), m + ': the middle card is the same size in the three');
  assert.match(layer, /\.elan-group-focus\{[^}]*--car-filter:blur\(3px\);/, 'focus: the sides are blurred a little and not dimmed (the owner: «غامق قوي قوي» at .78, «شديد قوي وغامق جدًا» on 30 Dec at .92, «خفف» on 31 Dec)');
  assert.match(layer, /\.elan-group-center\{[^}]*--car-filter:none/, 'center: no dimming and no blur on the sides');
  assert.ok(!/--car-dim|--car-blur/.test(layer), 'one variable for the sides\' filter, not two');
  /* the name under the picture of the front card, in the three */
  assert.match(layer, /\.elan-car-track>\.elan-smartcard\.is-active:not\(\.elan-plain\)>h4\{position:absolute;top:calc\(100% \+ 16px\)/, 'the name is written under the picture of the card in front');
  assert.match(layer, /\.elan-car-track\{[^}]*padding-block:14px 62px/, 'and the track keeps room for it (the track scrolls sideways, so it would be clipped otherwise)');
  assert.match(layer, /\.elan-car-track>\.elan-block\.elan-smartcard\{overflow:visible/, 'a card of a carousel is not clipped');
  assert.match(layer, /if \(car\) list\.forEach\(function \(el\) \{ el\.style\.removeProperty\('overflow'\); \}\);/, 'a size the owner gave the card (fitMedia writes overflow:hidden inline) does not clip the name under the picture, in focus and hero as well as in center (28 Dec: on his phone the name was cut)');
  /* a swipe is not fought */
  assert.ok(!/track\.scrollLeft\s*=\s*(?:gest|clampTo|lo|hi)/.test(fn.slice(fn.indexOf("addEventListener('scroll'"), fn.indexOf("addEventListener('scroll'") + 700)), 'the scroll handler does not write scrollLeft while a finger is down (the page pulled the card back every frame: the jitter)');
  assert.match(fn, /function idle\(\) \{\s*if \(touching\) \{ clearTimeout\(idleT\); idleT = setTimeout\(idle, 120\); return; \}/, 'what is shown as the card in front is settled once, when the track has stopped and the finger is up');
  assert.doesNotMatch(fn, /function restOnOne|function rein\(/, 'and there is no second correction after it (30 Dec: the track ran past a card and came back, the browser\'s snap and the page\'s own scrollTo fighting)');
  /* coming back from an inner page */
  assert.match(fn, /if \(!track\.clientWidth\) return;/, 'a hidden track (the home under an inner page) is not painted: every card measures 0 and the first would be «nearest»');
  assert.match(layer, /var FRONT_OF = \{\};/, 'the card in front is remembered for the life of the page');
  assert.match(fn, /if \(gid && FRONT_OF\[gid\] != null && real\[FRONT_OF\[gid\]\]\) keep = real\[FRONT_OF\[gid\]\];/, 'a page painted again under an open page puts the same card in front');
  assert.match(fn, /var place = function \(\)[\s\S]*var k = keep \? real\.indexOf\(keep\) : -1, to = m \+ Math\.max\(0, k\)/, 'and a track that is laid out again returns to it (the card in front is the one the page keeps, put in the middle set of the three)');
  const t = fs.readFileSync(path.join(__dirname, 'browser', 'carousel-modes.chromium.js'), 'utf8');
  assert.ok(t.includes('a drag of a card and a quarter is followed') && t.includes('a card that was opened is still the one in front') && t.includes("'scrolled-hidden'"), 'the browser tests cover the drag and the return (four ways of coming back, the three modes)');
});

test('ملاحظات المالك 30 – 31 ديسمبر 2026 (الكاروسيلات الثلاثة «ثقيلة جدًا» وفيها ذبذبة، والسحبة تمرّر كروتًا ثم ترجع، و«خليه زي النوتات سحبها ممتاز»): سحب أصلي بالتمرير والالتقاط كشريط النوتات، لا محرك تحويل ولا تصحيح من الصفحة أثناء الإصبع', () => {
  const layer = read('design-layer.js');
  const fn = layer.slice(layer.indexOf('function wireCarousel'), layer.indexOf('function wakeCard'));
  /* the 30 Dec engine (a transform drag, wireDrag) was pushed and the owner still found it heavy; the strips of Notes are a plain snapping scroller and he finds those excellent: the three carousels are that again */
  assert.doesNotMatch(layer, /function wireDrag|function wireScroll|translate3d|elan-car-drag|setPointerCapture/, 'no transform drag engine any more: nothing but the browser moves the cards while a finger is on them');
  assert.match(layer, /\.elan-car-track\{[^}]*overflow-x:auto;scroll-snap-type:x mandatory/, 'the track is a scroller that snaps to a card, as the strips of Notes are');
  assert.match(layer, /\.elan-car-track>\*\{[^}]*scroll-snap-align:center;scroll-snap-stop:always/, 'every card is a snap point and a swipe may not run past one');
  assert.doesNotMatch(fn, /rein\(|restOnOne|scrollTo\(\{ left: [^}]*behavior: 'smooth' \}\);\s*\}\s*\n\s*function settle/, 'the page does not correct the swipe after the browser');
  /* the page writes the scroll position only for a tap (a dot or a card at the side, smooth) and for the invisible jump of the loop and the first placing (instant, in quiet()) */
  const writes = fn.match(/track\.scrollTo\(|track\.scrollLeft [+]?=|jumpTrack\(/g) || [];
  assert.ok(writes.length <= 6, 'a few places write the scroll position, none of them while the finger is down: ' + writes.length);
  assert.match(fn, /track\.addEventListener\('touchstart', function \(\) \{ touching = true; userMoved = true; clearTimeout\(idleT\); \}/, 'a touch stops every pending correction');
  assert.match(fn, /function idle\(\) \{\s*if \(touching\)/, 'and the settling waits for the finger to lift');
  /* the card that crosses the middle takes the front at once (2 Jan), what needs the stop is settled when the track has STOPPED; nothing is measured or painted every frame */
  assert.match(fn, /clearTimeout\(idleT\); idleT = setTimeout\(idle, 90\);/, 'the scroll event restarts the wait for the stop');
  assert.match(fn, /if \(now === crossed\) return;\s*crossed = now; layers\(list, now\); wake\(list, now\); activate\(list, now\);/, 'and while it moves only the layers, the pictures and the card in front follow, and only when the nearest card changes (2 Jan: it used to wait for the stop, half a second after the finger)');
  assert.match(fn, /function activate\(list, now\)[\s\S]*classList\.add\('is-active'\)[\s\S]*paintDots\(dots, n, at, pickDot\)/, 'the card that crosses the middle takes the front at once: its class and its dot, nothing measured');
  assert.match(fn, /if \(to !== now\) jumpTrack\(track, [^\n]*\n\s*commit\(L, to\);/, 'the jump back off a copy and the front card move in one instant (the tween is off for the jump), so the card does not blink');
  assert.doesNotMatch(fn.slice(fn.indexOf('function idle()'), fn.indexOf("track.addEventListener('touchstart'")), /requestAnimationFrame/, 'and the settling is not put off two frames any more');
  assert.match(layer, /\.elan-car-track>\*\{[^}]*transition:scale \.24s ease\}/, 'the only thing that is tweened is the size; the filter and the opacity change in one step (they were tweened on every card before)');
  assert.doesNotMatch(layer, /\.elan-group-focus \.elan-car-track>\*\{transition/, 'focus does not animate its filter');
  /* the dimming of the sides in the focus design (owner 30 Dec: «شديد قوي وغامق جدًا», 31 Dec: «خفف») */
  assert.match(layer, /\.elan-group-focus\{[^}]*--car-filter:blur\(3px\);/, 'focus: a little blur and no dimming');
  assert.doesNotMatch(layer, /brightness\(\.(78|92)\)/, 'the .78 and the .92 that the owner found too dark do not come back');
  const t = fs.readFileSync(path.join(__dirname, 'browser', 'carousel-modes.chromium.js'), 'utf8');
  assert.ok(t.includes('a drag of a card and a quarter is followed') && t.includes('a flick of any length moves exactly one card'), 'the browser tests: a drag is followed by the track with no step back and no scroll written by the page, and a flick of any length moves one card');
});

test('ملاحظات المالك 23 ديسمبر 2026: شريطا النوتات والمناسبات يكرران كروتهما بلا مسافة بيضاء، واسم الكارت تحت العنوان يقبل التنسيق وفيه ذهبي اللوجو', () => {
  const layer = read('design-layer.js'), core = read('app-core.js');
  const strip = layer.slice(layer.indexOf('function wakeCard'), layer.indexOf('var CAROUSELS = '));
  assert.match(strip, /var twins = makeTwins\(strip, real\)/, 'the strip stands its cards three times (the same copies as the carousels: aria-hidden, no identity of the editor)');
  assert.match(strip, /function settle\(\)[\s\S]*jumpTrack\(strip,/, 'a swipe that has gone into a copy is put back on the same card one set over');
  assert.match(strip, /function place\(\)[\s\S]*L\[m\]/, 'the visitor starts on the real first card (a card on each side, no blank)');
  assert.match(strip, /wakeCard\(L\[now \+ d\]\)/, 'a copy near the middle gets the picture of its original');
  assert.match(strip, /querySelectorAll\('#notes \.strip, #occ \.strip'\)/, 'Notes and Occasions only');
  assert.match(strip, /if \(window\.ELAN_EDITOR_PREVIEW \|\| document\.documentElement\.classList\.contains\('elan-editing'\)/, 'the editor shows the cards once');
  assert.match(layer, /querySelectorAll\('\.card:not\(\[data-elan-clone\]\)'\)\)\.forEach\(function \(card, i\) \{\s*var base = 'card:'/, 'a copy is never an element of the editor (it would take the id of the card it copies and push the real one to «-1»)');
  assert.match(layer, /ED\.isEmpty\(design\)\) \{ placeIntro\(\); applyEdits\(\); loopStrips\(\); return; \}/, 'looped when the page has no saved design too');
  assert.match(core, /ElanDesignLayer\.loopStrips\)ElanDesignLayer\.loopStrips\(\)/, 'and every time the page draws the strips again');
  assert.match(core, /\.card:not\(\[data-elan-clone\]\)'\);\s*\/\*/, 'the page of Notes and Occasions is made of the real cards, not the copies');
  /* the name under the title */
  assert.match(layer, /add\('sec:' \+ c\.id \+ ':name', nm, 'strip-name'/, 'the name is an element of the editor');
  assert.match(layer, /e\.kind === 'strip-name'\) return e\.el/, 'whose text can be formatted');
  assert.match(read('edit-mode.js'), /id: 'edit_text'[^\n]*i\.kind !== 'strip-name'/, 'but not typed over (the strip writes the words)');
  assert.ok(layer.includes("linear-gradient(180deg,#e9c46a 0%,#c8962a 48%,#8a5e0c 52%,#b8861b 100%)") && /st\.effect === 'logo'/.test(layer), 'the gold of the logo as an effect');
  assert.match(read('editor/runtime/00-editor-core.js'), /\['logo','ذهبي اللوجو'\]/, 'offered in the format panel of the mouse menu');
  for (const f of ['strip-loop.chromium.js', 'text-format.chromium.js']) assert.ok(fs.existsSync(path.join(__dirname, 'browser', f)), f);
  const t = fs.readFileSync(path.join(__dirname, 'browser', 'strip-loop.chromium.js'), 'utf8');
  assert.ok(t.includes('does not stop at the last card') && t.includes('a real swipe past the last card') && t.includes('the editor sees the cards of'), 'the browser tests cover the wrap-around, a real swipe and the editor');
});
