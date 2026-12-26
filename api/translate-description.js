'use strict';

const { createLimiter, clientIp, setRateLimitHeaders } = require('../lib/rate-limit');
const { translateFields } = require('../lib/translate-description');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const limiter = createLimiter({ max: 60, windowMs: 60 * 1000 });
/* A translation that is final (done, or the page language already matches) may be kept by the browser a few minutes;
   a refusal that may pass (allowance spent, model busy) must not be. */
const FINAL = new Set(['same_language', 'no_text', 'too_long', 'unsupported_language']);

function reply(res, status, body, cache) {
  res.setHeader('Cache-Control', cache || 'no-store');
  return res.status(status).setHeader('Content-Type', 'application/json').json(body);
}
const queryValue = (query, key) => {
  const value = query && query[key];
  return value === undefined || value === null ? '' : String(Array.isArray(value) ? value[0] : value);
};

/* GET /api/translate-description?pid=<perfume id>&lang=ar|en — the perfume's description in the language the page is in.
   The page sends only the perfume's id: the text is read here, from the public catalogue, so this cannot be used to translate anything
   else and each perfume costs the free allowance at most once (until its store changes the text). The answer is
   { ok, lang, translated:true, text:{ sd, desc, comp } } with the parts that were translated, or { ok, lang, translated:false, reason }
   and the page keeps the store's own words. */
module.exports = async function translateDescription(req, res) {
  if (req.method !== 'GET') return reply(res, 405, { ok: false, error: 'method_not_allowed' });
  const limit = limiter(clientIp(req));
  if (!limit.allowed) { setRateLimitHeaders(res, limit, 60); return reply(res, 429, { ok: false, error: 'rate_limited' }); }
  const pid = queryValue(req.query, 'pid').trim();
  const lang = queryValue(req.query, 'lang').trim().toLowerCase();
  if (!UUID.test(pid)) return reply(res, 400, { ok: false, error: 'invalid_product' });
  if (lang !== 'ar' && lang !== 'en') return reply(res, 400, { ok: false, error: 'invalid_language' });

  const url = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '';
  if (!url || !key) return reply(res, 503, { ok: false, error: 'catalog_unavailable' });
  let row;
  try {
    const response = await fetch(`${url}/rest/v1/public_products?id=eq.${pid}&select=short_description,official_description,composition&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' }
    });
    if (!response.ok) return reply(res, 502, { ok: false, error: 'catalog_unavailable' });
    const rows = await response.json();
    row = Array.isArray(rows) ? rows[0] : null;
  } catch (_) {
    return reply(res, 502, { ok: false, error: 'catalog_unavailable' });
  }
  if (!row) return reply(res, 404, { ok: false, error: 'product_not_found' });

  // The work goes on after the visitor leaves the page, so the translation is kept for the next one instead of being thrown away.
  const job = translateFields({ sd: row.short_description, desc: row.official_description, comp: row.composition }, lang);
  if (typeof req.waitUntil === 'function') req.waitUntil(job.catch(() => {}));
  const result = await job;
  if (result.translated) return reply(res, 200, { ok: true, lang, translated: true, text: result.text }, 'public, max-age=300');
  return reply(res, 200, { ok: true, lang, translated: false, reason: result.reason }, FINAL.has(result.reason) ? 'public, max-age=300' : 'no-store');
};
