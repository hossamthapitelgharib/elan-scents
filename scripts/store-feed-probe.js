#!/usr/bin/env node
'use strict';
/* Reads, from a GitHub runner, what a trial store's PUBLIC pages say about (1) its "best sellers" section and (2) its ratings, so the platform's «الأكثر مبيعًا» and
   «الأكثر تقييمًا» rankings can be fed from what the store really publishes and from nothing else. It reads no secret, writes nothing anywhere and never fails the run.

   Lines:  SECTION|<store>|<handle>|<title>|products=<n>|first=<handle,handle,handle>
           HOME|<store>|<heading text>|products=<n>|<first handles in the page order>
           SORT|<store>|<collection handle>|selected=<value>|options=<list>
           PAGE|<store>|<product handle>|ld_json_rating=<ratingValue/reviewCount or none>|apps=<review apps found>|rating_words=<count>|sold_words=<count>
           SNIP|<store>|<handle>|<a short piece of markup around the first rating-looking word>
   Usage: node scripts/store-feed-probe.js */
const STORES = [
  { slug: 'emarati-scents', base: 'https://emaratiscents.com', sections: ['best-sellers', 'new-in', 'must-try'] },
  { slug: 'afnan-egypt', base: 'https://egypt.afnan.com', sections: ['best-seller', 'best-sellers'] }
];
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; elan-catalog-check)', accept: 'text/html,application/json' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => String(s == null ? '' : s).replace(/[|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

async function get(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.ok) return await r.text();
      console.log('ERR|' + url + '|status ' + r.status);
      if (r.status === 404) return null;
    } catch (e) { console.log('ERR|' + url + '|' + String(e).slice(0, 120)); }
    await wait(1500 * attempt);
  }
  return null;
}
const json = async (url) => { const t = await get(url); try { return t ? JSON.parse(t) : null; } catch (e) { return null; } };

const APPS = [['judge.me', /jdgm|judge\.me/i], ['yotpo', /yotpo/i], ['stamped', /stamped\.io|stamped-/i], ['loox', /loox/i], ['okendo', /okendo/i], ['reviews.io', /reviews\.io/i],
  ['trustpilot', /trustpilot/i], ['shopify-spr', /shopify-product-reviews|spr-badge|\bspr-/i], ['rivyo/ali', /rivyo|alireviews|ali-reviews/i], ['growave', /growave/i], ['ssw/smart', /smartwishlist|sealsubscriptions/i]];

function ldRatings(html) {
  const out = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        if (o.aggregateRating) out.push('ratingValue=' + o.aggregateRating.ratingValue + ',reviewCount=' + (o.aggregateRating.reviewCount || o.aggregateRating.ratingCount));
        for (const k of Object.keys(o)) walk(o[k]);
      };
      walk(JSON.parse(m[1]));
    } catch (e) { /* not JSON */ }
  }
  return out;
}
const handlesIn = (html) => { const seen = []; const re = /\/products\/([a-z0-9][a-z0-9\-%_.]*)/gi; let m; while ((m = re.exec(html))) { const h = decodeURIComponent(m[1]); if (!seen.includes(h)) seen.push(h); } return seen; };

(async () => {
  for (const st of STORES) {
    // 1. the sections that look like "best sellers", in the store's own order
    const cols = (await json(st.base + '/collections.json?limit=250')) || {};
    const list = cols.collections || [];
    const want = list.filter((c) => st.sections.includes(c.handle) || /best.?sell|top.?rated|highest.?rated|most.?(loved|popular|reviewed)|trending|popular/i.test((c.handle || '') + ' ' + (c.title || '')));
    for (const c of want) {
      const j = await json(st.base + '/collections/' + c.handle + '/products.json?limit=250');
      const ps = (j && j.products) || [];
      console.log('SECTION|' + st.slug + '|' + c.handle + '|' + clean(c.title) + '|products=' + ps.length + '|first=' + ps.slice(0, 5).map((p) => p.handle).join(','));
      const html = await get(st.base + '/collections/' + c.handle);
      if (html) {
        const sel = /<select[^>]*(?:sort|SortBy)[^>]*>([\s\S]*?)<\/select>/i.exec(html);
        if (sel) {
          const opts = [...sel[1].matchAll(/<option([^>]*)>([^<]*)</gi)].map((o) => (/selected/i.test(o[1]) ? '*' : '') + clean(o[2]));
          console.log('SORT|' + st.slug + '|' + c.handle + '|selected=' + (opts.find((o) => o[0] === '*') || 'none') + '|options=' + opts.join(' / '));
        } else console.log('SORT|' + st.slug + '|' + c.handle + '|selected=no sort control|options=');
      }
    }
    // 2. the home page's own "best sellers" block: the headings that carry the words and the product links that follow them
    const home = await get(st.base + '/');
    if (home) {
      const re = />\s*([^<>]{0,60}(best\s*sell|top\s*rated|most\s*loved|bestsell)[^<>]{0,40})\s*</gi;
      let m; let n = 0;
      while ((m = re.exec(home)) && n < 4) {
        n++;
        const after = home.slice(m.index, m.index + 60000);
        const hs = handlesIn(after).slice(0, 12);
        console.log('HOME|' + st.slug + '|' + clean(m[1]) + '|products=' + hs.length + '|' + hs.join(','));
      }
      const rate = (home.match(/rating|stars?|review/gi) || []).length;
      console.log('HOME|' + st.slug + '|rating words on the home page|count=' + rate + '|');
    }
    // 3. a few product pages: do they carry a rating (structured data or a review app)?
    const best = want.length ? ((await json(st.base + '/collections/' + want[0].handle + '/products.json?limit=8')) || {}).products || [] : [];
    const any = ((await json(st.base + '/products.json?limit=4')) || {}).products || [];
    const handles = [...best.slice(0, 5).map((p) => p.handle), ...any.slice(0, 3).map((p) => p.handle)];
    for (const h of [...new Set(handles)]) {
      const html = await get(st.base + '/products/' + h);
      if (!html) continue;
      const lds = ldRatings(html);
      const apps = APPS.filter(([, re2]) => re2.test(html)).map(([n]) => n);
      const rw = (html.match(/\b(rating|ratingValue|reviewCount|review-count|star-rating|stars)\b/gi) || []).length;
      const sw = (html.match(/\b(sold in|units sold|people (are )?(viewing|bought)|bought in the past)\b/gi) || []).length;
      console.log('PAGE|' + st.slug + '|' + h + '|ld_json_rating=' + (lds.join(' ; ') || 'none') + '|apps=' + (apps.join(',') || 'none') + '|rating_words=' + rw + '|sold_words=' + sw);
      const k = /(jdgm|aggregateRating|ratingValue|star-rating|review-count|spr-badge)/i.exec(html);
      if (k) console.log('SNIP|' + st.slug + '|' + h + '|' + clean(html.slice(Math.max(0, k.index - 80), k.index + 220)));
      await wait(300);
    }
  }
})().catch((e) => console.log('ERR|probe|' + String(e).slice(0, 200)));
