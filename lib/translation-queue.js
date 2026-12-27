'use strict';
/* Élan Scents — the store's descriptions translated IN ADVANCE, after every catalog intake (owner, 2026-12-27: "ابنى الترجمة التلقائى بعد كل استقبال كتالوج").

   Until now a description was translated on the first visit that asked for it (api/translate-description.js, which stays and is still the answer when a visitor
   gets there first). Now the database queues every perfume whose text arrived or changed (a trigger on public.products, supabase/migrations/20261227165117_description_translation_queue.sql),
   and this module, called by the Worker's Cron every minute, translates the queue a few perfumes at a time with the SAME function and the SAME Workers KV cache
   as the visitor path (lib/translate-description.js), so a visitor who comes later finds the translation already waiting, and a text translated here is never paid for twice.

   What is translated: every text of the perfume (short description, description, composition) into the OTHER language than the one it is written in: an English text
   becomes Arabic (the Arabic page), an Arabic text becomes English (the English page). The page that already matches needs nothing.

   Costs nothing and cannot raise a bill. The database decides how much may be asked each UTC day (a cap of texts, one number in the migration, about half of the model's
   free 10,000 Neurons and a quarter of the cache's 1,000 daily writes) and is told the moment the model says its allowance is spent: nothing more is handed out until
   00:02 UTC. This module never retries on its own and never asks without a claim from the database. Without the model and the cache (the Node server, a deploy that lacks
   them) it does nothing at all and claims nothing. The first fill of the whole catalogue therefore takes a few days; after that an intake only brings what changed. */
const translator = require('./translate-description');

const BATCH = 3;
const TEXT_FIELDS = ['sd', 'desc', 'comp'];

async function rpc(context, name, body, fetchImpl) {
  const response = await fetchImpl(`${context.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`rpc ${name} failed (${response.status}) ${text.slice(0, 200)}`);
  }
  return response.json().catch(() => null);
}

/* One perfume: each of its texts into the other language. Answers { outcome, translated }:
   outcome 'done' (every text is translated or needed nothing), 'quota' / 'busy' (the model refused: stop everything), 'failed' (an answer was refused or broke:
   the database tries this perfume again later); translated counts the texts that cost a model call (a text already in the cache does not). */
async function translatePerfume(row, options) {
  const opts = options || {};
  let translated = 0;
  let outcome = 'done';
  for (const field of TEXT_FIELDS) {
    const text = row && row[field];
    const from = translator.sourceLanguage(text);
    if (!from) continue;
    let result;
    try { result = await translator.translateText(text, from === 'ar' ? 'en' : 'ar', opts); }
    catch (_) { result = { reason: 'failed' }; }
    if (result.text) { if (!result.cached) translated += 1; continue; }
    if (result.reason === 'quota' || result.reason === 'busy') return { outcome: result.reason, translated };
    // A text that needs no translation here (same language, no letters, too long for the model) is not a failure.
    if (result.reason === 'same_language' || result.reason === 'no_text' || result.reason === 'too_long' || result.reason === 'unsupported_language') continue;
    outcome = 'failed';
  }
  return { outcome, translated };
}

/* One run of the Cron: claims a few perfumes from the database, translates them, reports each. Never throws. */
async function runTranslationQueue(context, options) {
  const opts = options || {};
  const summary = { claimed: 0, translated: 0, done: 0, failed: 0, stopped: '', skipped: '', error: null };
  if (!context) { summary.error = 'supabase_service_configuration_missing'; return summary; }
  const bound = translator.getBindings();
  const ai = opts.ai !== undefined ? opts.ai : bound.ai;
  const kv = opts.kv !== undefined ? opts.kv : bound.kv;
  // Without the model and its cache a translation would be asked for again every minute, so nothing is claimed.
  if (!ai || typeof ai.run !== 'function' || !kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') { summary.skipped = 'no_model_or_cache'; return summary; }
  const fetchImpl = opts.fetchImpl || fetch;

  let rows;
  try { rows = await rpc(context, 'claim_description_translations', { p_limit: opts.limit || BATCH }, fetchImpl); }
  catch (error) { summary.error = String(error && error.message || error).slice(0, 200); return summary; }
  if (!Array.isArray(rows) || !rows.length) return summary;
  summary.claimed = rows.length;

  const report = async (row, outcome, translated) => {
    try { await rpc(context, 'finish_description_translation', { p_product_id: row.productId, p_outcome: outcome, p_translated: translated }, fetchImpl); }
    catch (error) { console.error('translation report failed', row.productId, error && error.message); }
  };

  for (const row of rows) {
    // After the model refused, the perfumes still in hand are handed back at once (the database keeps the pause).
    if (summary.stopped) { await report(row, summary.stopped, 0); continue; }
    let result;
    try { result = await translatePerfume(row, { ai, kv, now: opts.now }); }
    catch (_) { result = { outcome: 'failed', translated: 0 }; }
    summary.translated += result.translated;
    if (result.outcome === 'quota' || result.outcome === 'busy') summary.stopped = result.outcome;
    else if (result.outcome === 'failed') summary.failed += 1;
    else summary.done += 1;
    await report(row, result.outcome, result.translated);
  }
  console.log('description translations', JSON.stringify({ claimed: summary.claimed, translated: summary.translated, done: summary.done, failed: summary.failed, stopped: summary.stopped }));
  return summary;
}

module.exports = { BATCH, translatePerfume, runTranslationQueue };
