'use strict';
/* Élan Scents — the store's description of a perfume in the language the visitor chose (owner, 2026-12-20 and 2026-12-22).

   What the owner decided: the words stay the store's own. When the page is in Arabic a store text written in English is shown in Arabic
   (a translation that carries the meaning, not word by word), and when the page is in English a text a store wrote in Arabic is shown
   in English. Claude does not write or store any translation by hand: a model on Cloudflare Workers AI does it, once per text, and the
   result is remembered in a Workers KV namespace under the SHA-256 of the original text. When the store changes its text the hash
   changes, so the next visitor gets a fresh translation and an old one can never be shown against a new text.

   Costs nothing: the free allowance is 10,000 Neurons a day (a description costs about 10–30). When it is spent the model refuses until
   00:00 UTC; this module then answers "not translated" for a few minutes and the page keeps showing the store's original words.
   Nothing here can raise a bill, and nothing here is ever required: without the bindings (the Node server, tests, a deploy that has
   neither) the answer is simply "not translated".

   The model is Gemma 4 with its thinking switched off: left on, it spent a thousand tokens thinking about a 500-character text and answered
   nothing (measured 2026-12-25: 35 Neurons and an empty answer, against 8 Neurons and a good answer with thinking off). */
const crypto = require('crypto');

const MODEL = '@cf/google/gemma-4-26b-a4b-it';
/* Part of every cache key: change the instructions below and bump it, so the texts are translated again with the new ones. */
const PROMPT_VERSION = '1';
const CACHE_SECONDS = 60 * 60 * 24 * 180;
const MAX_CHARS = 12000;
const MIN_ARABIC_RATIO = 0.5;

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;
const LATIN = /[A-Za-z]/g;

const PROMPTS = {
  ar: [
    'You are a professional English-to-Arabic translator for a luxury perfume store.',
    'Translate the WHOLE text the user sends into natural, elegant Modern Standard Arabic, the way a good Arabic perfume store would write it: carry the meaning of each sentence, do not translate word by word.',
    'Every line must be translated, including headings, labels and lists. Never leave an English sentence or a second copy of the English text in the output, and never output the same content twice.',
    'Add nothing, remove nothing, explain nothing, add no notes. Keep the same line breaks, blank lines, bullets and separator lines in the same places.',
    'Keep brand names and perfume names exactly as written in Latin letters (for example Osma, Romance, Sedra). Keep numbers and sizes (75 ML becomes 75 مل).',
    'Use these terms: Top Notes = النوتات العليا; Middle Notes and Heart Notes = نوتات القلب; Base Notes = نوتات القاعدة; Eau De Parfum = أو دو بارفان; Unisex = للجنسين; Men = رجالي; Women = نسائي; Details = التفاصيل; Description = الوصف.',
    'Translate fragrance ingredient names into their usual Arabic names (bergamot = البرغموت, musk = المسك, agarwood = العود).',
    'Output only the Arabic translation.'
  ].join(' '),
  en: [
    'You are a professional Arabic-to-English translator for a luxury perfume store.',
    'Translate the WHOLE text the user sends into natural, elegant English, the way a good perfume store would write it: carry the meaning of each sentence, do not translate word by word.',
    'Every line must be translated, including headings, labels and lists. Never leave an Arabic sentence or a second copy of the Arabic text in the output, and never output the same content twice.',
    'Add nothing, remove nothing, explain nothing, add no notes. Keep the same line breaks, blank lines, bullets and separator lines in the same places.',
    'Keep brand names and perfume names as the store wrote them. Keep numbers and sizes (75 مل becomes 75 ML).',
    'Use these terms: النوتات العليا = Top Notes; نوتات القلب = Heart Notes; نوتات القاعدة = Base Notes; أو دو بارفان = Eau De Parfum; للجنسين = Unisex.',
    'Output only the English translation.'
  ].join(' ')
};

/* The bindings of the running Worker (not request data), set at the start of each request like the media bucket (lib/media-store.js). */
let held = { ai: null, kv: null };
const usableAi = (ai) => !!ai && typeof ai.run === 'function';
const usableKv = (kv) => !!kv && typeof kv.get === 'function' && typeof kv.put === 'function';
function setBindings(ai, kv) { held = { ai: usableAi(ai) ? ai : null, kv: usableKv(kv) ? kv : null }; }
function getBindings() { return held; }

/* After the free allowance is spent (error 3036) or the model is out of capacity (3040) nothing is asked again for a while. */
let pausedUntil = 0;
let pauseReason = '';
const inFlight = new Map();

function letters(text) {
  const s = String(text || '');
  return { ar: (s.match(ARABIC) || []).length, la: (s.match(LATIN) || []).length };
}
/* 'ar' when the text is mostly Arabic, 'other' when it is mostly anything else (English), '' when it has no letters at all. */
function sourceLanguage(text) {
  const c = letters(text);
  if (!c.ar && !c.la) return '';
  return c.ar / (c.ar + c.la) >= MIN_ARABIC_RATIO ? 'ar' : 'other';
}
const normalise = (text) => String(text == null ? '' : text).replace(/\r\n?/g, '\n').trim();
const keyOf = (target, text) => 'tr' + PROMPT_VERSION + ':' + target + ':' + crypto.createHash('sha256').update(text).digest('hex').slice(0, 40);

function pick(result) {
  if (!result) return { text: '', finish: '' };
  if (typeof result === 'string') return { text: result, finish: '' };
  const choice = Array.isArray(result.choices) && result.choices[0];
  if (choice && choice.message) return { text: String(choice.message.content || ''), finish: String(choice.finish_reason || '') };
  if (typeof result.response === 'string') return { text: result.response, finish: '' };
  if (result.result && typeof result.result.response === 'string') return { text: result.result.response, finish: '' };
  return { text: '', finish: '' };
}

/* The answer must be a whole translation into the wanted language, not an empty answer, a cut-off one, or the English given back. */
function acceptable(original, answer, finish, target) {
  const out = normalise(answer);
  if (!out || finish === 'length') return '';
  if (out.length < original.length * 0.25 || out.length > original.length * 3) return '';
  const c = letters(out);
  const total = c.ar + c.la;
  if (!total) return '';
  if (target === 'ar' && c.ar / total < MIN_ARABIC_RATIO) return '';
  if (target === 'en' && c.la / total < MIN_ARABIC_RATIO) return '';
  return out;
}

const errorText = (e) => String((e && (e.message || e.name)) || e || '');
function pauseFor(error, now) {
  const text = errorText(error);
  if (/3036|daily free allocation|exceeded.*allocation|\b429\b/i.test(text)) { pausedUntil = now + 10 * 60 * 1000; pauseReason = 'quota'; return 'quota'; }
  if (/3040|out of capacity|capacity temporarily/i.test(text)) { pausedUntil = now + 60 * 1000; pauseReason = 'busy'; return 'busy'; }
  return 'failed';
}

async function ask(ai, original, target) {
  const result = await ai.run(MODEL, {
    messages: [{ role: 'system', content: PROMPTS[target] }, { role: 'user', content: original }],
    max_tokens: Math.min(8000, Math.max(600, Math.ceil(original.length * 1.2))),
    temperature: 0.2,
    chat_template_kwargs: { enable_thinking: false }
  });
  return pick(result);
}

/* One text into the wanted language. Answers { text } with the translation, or { reason } when the original should be shown as it is:
   same_language, no_text, too_long, unavailable (no model or no cache here), quota, busy, invalid_output, failed. */
async function translateText(text, target, options) {
  const opts = options || {};
  const now = opts.now || Date.now;
  const original = normalise(text);
  if (target !== 'ar' && target !== 'en') return { reason: 'unsupported_language' };
  if (!original) return { reason: 'no_text' };
  const from = sourceLanguage(original);
  if (!from) return { reason: 'no_text' };
  if ((target === 'ar' && from === 'ar') || (target === 'en' && from !== 'ar')) return { reason: 'same_language' };
  if (original.length > MAX_CHARS) return { reason: 'too_long' };

  const ai = opts.ai !== undefined ? opts.ai : held.ai;
  const kv = opts.kv !== undefined ? opts.kv : held.kv;
  // Without a cache every visit would spend the allowance again, so no cache means no translation.
  if (!usableAi(ai) || !usableKv(kv)) return { reason: 'unavailable' };

  const key = keyOf(target, original);
  try {
    const kept = await kv.get(key);
    if (kept) return { text: String(kept), cached: true };
  } catch (e) { console.error('translation cache read failed', errorText(e)); }

  if (now() < pausedUntil) return { reason: pauseReason || 'busy' };
  if (inFlight.has(key)) return inFlight.get(key);
  const job = (async () => {
    try {
      const got = await ask(ai, original, target);
      const clean = acceptable(original, got.text, got.finish, target);
      if (!clean) return { reason: 'invalid_output' };
      try { await kv.put(key, clean, { expirationTtl: CACHE_SECONDS }); } catch (e) { console.error('translation cache write failed', errorText(e)); }
      return { text: clean, cached: false };
    } catch (e) {
      const reason = pauseFor(e, now());
      if (reason === 'failed') console.error('translation failed', errorText(e));
      return { reason };
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, job);
  return job;
}

/* The three texts of a perfume ({ sd, desc, comp }, any of them may be empty). Answers { translated, text } with the translated ones
   (a text that needed none is left out and shown as it is), or { translated:false, reason }. */
async function translateFields(fields, target, options) {
  const names = ['sd', 'desc', 'comp'].filter((n) => normalise(fields && fields[n]));
  if (!names.length) return { translated: false, reason: 'no_text' };
  const text = {};
  let reason = 'same_language';
  for (const name of names) {
    const r = await translateText(fields[name], target, options);
    if (r.text) text[name] = r.text; else if (r.reason !== 'same_language') reason = r.reason;
  }
  // A perfume translated in part (one text refused) is shown with the translated parts and the rest in the original.
  return Object.keys(text).length ? { translated: true, text } : { translated: false, reason };
}

function resetForTests() { pausedUntil = 0; pauseReason = ''; inFlight.clear(); held = { ai: null, kv: null }; }

module.exports = { MODEL, PROMPT_VERSION, PROMPTS, setBindings, getBindings, sourceLanguage, translateText, translateFields, keyOf, resetForTests };
