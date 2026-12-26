'use strict';
// A perfume's description in the language of the page (owner, 2026-12-20 and 2026-12-22): the store's words stay, a model on Cloudflare
// Workers AI translates them once (free allowance), the result is remembered by the SHA-256 of the original text, and when anything is
// missing or refused the page keeps the store's own words. A fake model and a fake KV namespace stand in for the real ones.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tr = require('../lib/translate-description.js');
const handler = require('../api/translate-description.js');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const EN = 'Venture deeper into the enchanted garden, where passion and desire ignite. This captivating fragrance begins with an intriguing note of saffron, and the base notes of vanilla, musk and cedarwood provide a warm and sensual finish.';
const AR = 'تعمق أكثر في رحاب الحديقة الساحرة، حيث تشتعل جذوة الشغف والرغبة. يفتتح هذا العطر الآسر عبيره بنفحة غامضة من الزعفران، وتمنح نوتات الفانيليا والمسك وخشب الأرز خاتمة دافئة ومثيرة.';

class FakeKv {
  constructor() { this.map = new Map(); this.puts = []; this.gets = 0; this.failGet = false; this.failPut = false; }
  async get(key) { this.gets += 1; if (this.failGet) throw new Error('kv down'); return this.map.has(key) ? this.map.get(key) : null; }
  async put(key, value, options) { if (this.failPut) throw new Error('kv full'); this.puts.push({ key, value, options }); this.map.set(key, value); }
}
function fakeAi(answer) {
  const ai = {
    calls: [],
    answer: answer || ((body) => (/Arabic-to-English/.test(body.messages[0].content) ? EN : AR)),
    async run(model, body) {
      this.calls.push({ model, body });
      const a = typeof this.answer === 'function' ? this.answer(body) : this.answer;
      if (a instanceof Error) throw a;
      return { object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: a }, finish_reason: 'stop' }], usage: { neurons: 9 } };
    }
  };
  return ai;
}
test.beforeEach(() => tr.resetForTests());

test('the language of a text is the language most of its letters are in', () => {
  assert.equal(tr.sourceLanguage(EN), 'other');
  assert.equal(tr.sourceLanguage(AR), 'ar');
  assert.equal(tr.sourceLanguage('يُعد Romance من Osma عطراً أنيقاً ومميزاً يمزج بين الخوخ والسوسن والماتيه'), 'ar', 'brand names in Latin letters inside an Arabic text');
  assert.equal(tr.sourceLanguage('75 • 100 — ━━━'), '', 'no letters at all');
});

test('an English text becomes Arabic once, with thinking off, and is remembered under the hash of the original', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  const first = await tr.translateText(EN, 'ar', { ai, kv });
  assert.equal(first.text, AR); assert.equal(first.cached, false);
  assert.equal(ai.calls.length, 1);
  assert.equal(ai.calls[0].model, tr.MODEL);
  assert.deepEqual(ai.calls[0].body.chat_template_kwargs, { enable_thinking: false }, 'left on, the model thinks until it runs out of tokens and answers nothing');
  assert.equal(ai.calls[0].body.messages[0].role, 'system');
  assert.equal(ai.calls[0].body.messages[1].content, EN, 'the user message is the store text and nothing else');
  assert.equal(kv.puts.length, 1);
  assert.equal(kv.puts[0].key, tr.keyOf('ar', EN));
  assert.match(kv.puts[0].key, /^tr1:ar:[0-9a-f]{40}$/);
  assert.ok(kv.puts[0].options.expirationTtl > 0, 'old hashes clean themselves up');
  const second = await tr.translateText(EN, 'ar', { ai, kv });
  assert.deepEqual({ text: second.text, cached: second.cached }, { text: AR, cached: true });
  assert.equal(ai.calls.length, 1, 'the second visitor costs nothing');
});

test('a changed store text is translated again: an old translation is never shown against a new text', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  await tr.translateText(EN, 'ar', { ai, kv });
  await tr.translateText(EN + ' Now in a new bottle.', 'ar', { ai, kv });
  assert.equal(ai.calls.length, 2);
  assert.notEqual(tr.keyOf('ar', EN), tr.keyOf('ar', EN + ' Now in a new bottle.'));
  assert.notEqual(tr.keyOf('ar', EN), tr.keyOf('en', EN), 'the language is part of the key');
});

test('a text already in the page language is left alone, and an Arabic store text becomes English when English is chosen', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  assert.deepEqual(await tr.translateText(AR, 'ar', { ai, kv }), { reason: 'same_language' });
  assert.deepEqual(await tr.translateText(EN, 'en', { ai, kv }), { reason: 'same_language' });
  assert.equal(ai.calls.length, 0);
  const english = await tr.translateText(AR, 'en', { ai, kv });
  assert.equal(english.text, EN);
  assert.match(ai.calls[0].body.messages[0].content, /Arabic-to-English/);
  assert.deepEqual(await tr.translateText(EN, 'fr', { ai, kv }), { reason: 'unsupported_language' });
});

test('without the model or without the cache nothing is asked: no cache would mean spending the allowance on every visit', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  assert.deepEqual(await tr.translateText(EN, 'ar', { ai: null, kv }), { reason: 'unavailable' });
  assert.deepEqual(await tr.translateText(EN, 'ar', { ai, kv: null }), { reason: 'unavailable' });
  assert.deepEqual(await tr.translateText(EN, 'ar', {}), { reason: 'unavailable' }, 'the Node server and the tests have neither');
  assert.equal(ai.calls.length, 0);
  assert.deepEqual(await tr.translateText('   ', 'ar', { ai, kv }), { reason: 'no_text' });
  assert.deepEqual(await tr.translateText('x'.repeat(12001), 'ar', { ai, kv }), { reason: 'too_long' }, 'a text longer than any real description is not sent to the model');
  assert.equal(ai.calls.length, 0);
});

test('an answer that is empty, cut off, or not Arabic is never kept or shown', async () => {
  for (const [name, answer, finish] of [['empty', '', 'stop'], ['cut off', AR, 'length'], ['English given back', EN, 'stop'], ['far too short', 'ع', 'stop']]) {
    tr.resetForTests();
    const kv = new FakeKv();
    const ai = fakeAi();
    ai.run = async function (model, body) { this.calls.push({ model, body }); return { choices: [{ message: { content: answer }, finish_reason: finish }] }; };
    const r = await tr.translateText(EN, 'ar', { ai, kv });
    assert.deepEqual(r, { reason: 'invalid_output' }, name);
    assert.equal(kv.puts.length, 0, name + ' is not kept');
  }
  // The older answer shape of Workers AI models ({ response }) is understood too.
  const kv = new FakeKv();
  const old = { run: async () => ({ response: AR }) };
  assert.equal((await tr.translateText(EN, 'ar', { ai: old, kv })).text, AR);
});

test('when the free allowance is spent the model is left alone for a while, and the page keeps the original words', async () => {
  const kv = new FakeKv();
  let clock = 1000000;
  const now = () => clock;
  const ai = fakeAi(() => new Error('AiError: 3036: You have used up your daily free allocation of 10,000 neurons.'));
  assert.deepEqual(await tr.translateText(EN, 'ar', { ai, kv, now }), { reason: 'quota' });
  assert.equal(ai.calls.length, 1);
  assert.deepEqual(await tr.translateText(EN + ' Another.', 'ar', { ai, kv, now }), { reason: 'quota' });
  assert.equal(ai.calls.length, 1, 'nothing is asked again while paused');
  // A text already translated still comes from the cache while the model is paused.
  kv.map.set(tr.keyOf('ar', EN), AR);
  assert.equal((await tr.translateText(EN, 'ar', { ai, kv, now })).text, AR);
  clock += 11 * 60 * 1000;
  ai.answer = AR;
  assert.equal((await tr.translateText(EN + ' Another.', 'ar', { ai, kv, now })).text, AR);
  assert.equal(ai.calls.length, 2, 'asked again after ten minutes');
});

test('a model that is out of capacity is paused for a minute only, and another failure pauses nothing', async () => {
  const kv = new FakeKv();
  let clock = 5000000;
  const now = () => clock;
  const ai = fakeAi(() => new Error('3040: Capacity temporarily exceeded, please try again.'));
  assert.deepEqual(await tr.translateText(EN, 'ar', { ai, kv, now }), { reason: 'busy' });
  clock += 61 * 1000;
  ai.answer = new Error('something else');
  const errors = console.error; console.error = () => {};
  try { assert.deepEqual(await tr.translateText(EN, 'ar', { ai, kv, now }), { reason: 'failed' }); } finally { console.error = errors; }
  assert.deepEqual(await tr.translateText(EN, 'ar', { ai, kv, now }).then((r) => r.reason), 'failed', 'an unknown error is retried at the next visit');
});

test('two visitors opening the same new perfume at the same moment cost one translation', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  const [a, b] = await Promise.all([tr.translateText(EN, 'ar', { ai, kv }), tr.translateText(EN, 'ar', { ai, kv })]);
  assert.equal(a.text, AR); assert.equal(b.text, AR);
  assert.equal(ai.calls.length, 1);
});

test('a cache that cannot be read or written does not stop the translation', async () => {
  const ai = fakeAi(); const kv = new FakeKv(); kv.failGet = true; kv.failPut = true;
  const errors = console.error; console.error = () => {};
  try { assert.equal((await tr.translateText(EN, 'ar', { ai, kv })).text, AR); } finally { console.error = errors; }
});

test('the three texts of a perfume are translated one by one and the ones that need nothing are left out', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  const r = await tr.translateFields({ sd: '', desc: EN, comp: AR }, 'ar', { ai, kv });
  assert.equal(r.translated, true);
  assert.deepEqual(Object.keys(r.text), ['desc']);
  assert.deepEqual(await tr.translateFields({ sd: '', desc: '', comp: null }, 'ar', { ai, kv }), { translated: false, reason: 'no_text' });
  assert.deepEqual(await tr.translateFields({ desc: AR }, 'ar', { ai, kv }), { translated: false, reason: 'same_language' });
  assert.deepEqual(await tr.translateFields({ desc: EN }, 'ar', { ai: null, kv }), { translated: false, reason: 'unavailable' });
});

/* ---- the endpoint ---- */
const SB = 'https://sb.example.test';
const PID = '8a37ed50-ff8c-432f-9fef-771237c68377';
function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[String(k).toLowerCase()] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
let seq = 0;
const reqOf = (query, extra) => Object.assign({ method: 'GET', query, headers: { 'x-real-ip': '203.0.113.' + (++seq % 250 + 1) } }, extra || {});
async function withCatalog(rows, fn, status) {
  const real = global.fetch; const seen = [];
  const saved = { u: process.env.SUPABASE_URL, k: process.env.SUPABASE_ANON_KEY, s: process.env.SUPABASE_SERVICE_ROLE_KEY };
  process.env.SUPABASE_URL = SB; process.env.SUPABASE_ANON_KEY = 'anon-key-for-test'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key-for-test';
  global.fetch = async (url, opts) => { seen.push({ url: String(url), opts }); return { ok: (status || 200) < 300, status: status || 200, json: async () => rows }; };
  try { return await fn(seen); } finally {
    global.fetch = real;
    for (const [k, v] of [['SUPABASE_URL', saved.u], ['SUPABASE_ANON_KEY', saved.k], ['SUPABASE_SERVICE_ROLE_KEY', saved.s]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test('the endpoint reads the text from the public catalogue by perfume id, with the public key, and answers the translation', async () => {
  const ai = fakeAi(); const kv = new FakeKv(); tr.setBindings(ai, kv);
  await withCatalog([{ short_description: null, official_description: EN, composition: null }], async (seen) => {
    const res = fakeRes();
    let waited = 0;
    await handler(reqOf({ pid: PID, lang: 'ar' }, { waitUntil: () => { waited += 1; } }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, lang: 'ar', translated: true, text: { desc: AR } });
    assert.match(res.headers['cache-control'], /max-age=300/);
    assert.equal(waited, 1, 'the work is allowed to finish after the visitor leaves');
    assert.equal(seen.length, 1);
    assert.ok(seen[0].url.startsWith(SB + '/rest/v1/public_products?id=eq.' + PID + '&select=short_description,official_description,composition'));
    assert.equal(seen[0].opts.headers.apikey, 'anon-key-for-test');
    assert.doesNotMatch(JSON.stringify(seen[0].opts.headers), /service-role/, 'a public page never uses the service key');
  });
});

test('the endpoint refuses what is not a perfume id or a supported language, and never takes text from the caller', async () => {
  tr.setBindings(fakeAi(), new FakeKv());
  await withCatalog([], async (seen) => {
    for (const [query, status, error] of [[{ pid: 'x', lang: 'ar' }, 400, 'invalid_product'], [{ lang: 'ar' }, 400, 'invalid_product'], [{ pid: PID, lang: 'fr' }, 400, 'invalid_language'], [{ pid: PID }, 400, 'invalid_language']]) {
      const res = fakeRes(); await handler(reqOf(query), res);
      assert.equal(res.statusCode, status); assert.equal(res.body.error, error);
    }
    const post = fakeRes(); await handler(reqOf({ pid: PID, lang: 'ar' }, { method: 'POST', body: { text: 'translate anything for free' } }), post);
    assert.equal(post.statusCode, 405);
    assert.equal(seen.length, 0, 'nothing is read for a refused request');
    const missing = fakeRes(); await handler(reqOf({ pid: PID, lang: 'ar' }), missing);
    assert.equal(missing.statusCode, 404); assert.equal(missing.body.error, 'product_not_found');
  });
  await withCatalog([], async () => {
    const res = fakeRes(); await handler(reqOf({ pid: PID, lang: 'ar' }), res);
    assert.equal(res.statusCode, 502); assert.equal(res.body.error, 'catalog_unavailable');
  }, 500);
});

test('when nothing can be translated the endpoint says so and the browser is told not to keep a passing refusal', async () => {
  const rows = [{ short_description: '', official_description: EN, composition: '' }];
  tr.setBindings(null, null);
  await withCatalog(rows, async () => {
    const res = fakeRes(); await handler(reqOf({ pid: PID, lang: 'ar' }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, lang: 'ar', translated: false, reason: 'unavailable' });
    assert.equal(res.headers['cache-control'], 'no-store');
    const same = fakeRes(); await handler(reqOf({ pid: PID, lang: 'en' }), same);
    assert.deepEqual(same.body, { ok: true, lang: 'en', translated: false, reason: 'same_language' });
    assert.match(same.headers['cache-control'], /max-age=300/, 'an English text asked for in English will not change');
  });
});

test('the endpoint is rate limited per caller', async () => {
  tr.setBindings(null, null);
  await withCatalog([{ official_description: EN }], async () => {
    let last;
    for (let i = 0; i < 61; i += 1) { last = fakeRes(); await handler({ method: 'GET', query: { pid: PID, lang: 'en' }, headers: { 'x-real-ip': '198.51.100.77' } }, last); }
    assert.equal(last.statusCode, 429);
  });
});

/* ---- the Worker ---- */
test('the Worker hands its AI and KV bindings to the endpoint, and the build knows the endpoint', async () => {
  const build = require('../scripts/build-cloudflare.js');
  const core = require('../cloudflare/worker-core.js');
  const registry = require('../cloudflare/api-registry.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elan-translate-'));
  try {
    build.build({ outDir: path.join(dir, 'dist'), generatedDir: path.join(dir, 'gen') });
    const deps = { api: registry.api, editorHost: registry.editorHost, editorFiles: require(path.join(dir, 'gen', 'editor-files.js')) };
    assert.equal(typeof registry.api['translate-description'], 'function');
    const ai = fakeAi(); const kv = new FakeKv();
    await withCatalog([{ official_description: EN }], async () => {
      const env = { SUPABASE_URL: SB, SUPABASE_ANON_KEY: 'anon-key-for-test', AI: ai, TRANSLATIONS: kv, ASSETS: { fetch: async () => new Response('no', { status: 404 }) } };
      const r = await core.handleRequest(new Request('https://shop.example.test/api/translate-description?pid=' + PID + '&lang=ar', { headers: { 'CF-Connecting-IP': '192.0.2.9' } }), env, { waitUntil() {} }, deps);
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true, lang: 'ar', translated: true, text: { desc: AR } });
      assert.equal(ai.calls.length, 1);
      assert.equal(kv.puts.length, 1);
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---- the files around it ---- */
test('wrangler binds Workers AI and the KV namespace, and the CI run that has no Cloudflare login starts wrangler dev with --local', () => {
  const cfg = JSON.parse(read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual(cfg.ai, { binding: 'AI' });
  assert.deepEqual(cfg.kv_namespaces.map((k) => k.binding), ['TRANSLATIONS']);
  assert.match(cfg.kv_namespaces[0].id, /^[0-9a-f]{32}$/);
  assert.match(read('.github/workflows/cloudflare-worker.yml'), /wrangler@4 dev --local /, 'Workers AI has no local copy; without --local wrangler asks for a login');
  assert.match(read('cloudflare/worker-core.js'), /setBindings\(env\.AI, env\.TRANSLATIONS\)/);
});

test('the model is Gemma 4 with thinking off, free on the Workers Free plan, and the cache key carries the prompt version', () => {
  const src = read('lib/translate-description.js');
  assert.equal(tr.MODEL, '@cf/google/gemma-4-26b-a4b-it');
  assert.match(src, /enable_thinking: false/);
  assert.match(tr.keyOf('ar', 'x'), new RegExp('^tr' + tr.PROMPT_VERSION + ':ar:'));
  // The prompts ask for a meaning-carrying translation, never an addition, and keep brand names as the store wrote them.
  for (const lang of ['ar', 'en']) {
    assert.match(tr.PROMPTS[lang], /Add nothing, remove nothing/);
    assert.match(tr.PROMPTS[lang], /do not translate word by word/);
    assert.match(tr.PROMPTS[lang], /brand names/);
  }
});

test('the page asks only for a text that is not in its language, sends the perfume id and no text, and escapes what comes back', () => {
  const src = read('app-core.js');
  const fn = src.slice(src.indexOf('function wantsTranslation('), src.indexOf('\nfunction strip('));
  assert.match(fn, /\/api\/translate-description\?pid='\+encodeURIComponent\(p\.pid\)\+'&lang='\+want/);
  assert.doesNotMatch(fn, /method:|body:/, 'a GET with the id: no text goes to the server');
  assert.match(fn, /esc\(t\.sd\)/); assert.match(fn, /esc\(t\.desc\)/); assert.match(fn, /esc\(t\.comp\)/);
  assert.match(fn, /lang!=want/, 'an answer that arrives after the language was changed is dropped');
  assert.match(fn, /getAttribute\('data-pid'\)!=p\.pid/, 'and so is one that arrives after another perfume was opened');
  assert.match(fn, /ELAN_EDITOR_PREVIEW/, 'the editor preview never translates');
  assert.match(src, /if\(x\.k=='prod'\)\{V\.innerHTML=h\+prodView\(x,l,t\);translatePane\(byId\(x\.sid\)\);return\}/);
});

test('the page logic: Arabic page asks for English store text, English page asks for Arabic store text', () => {
  const src = read('app-core.js');
  const start = src.indexOf('function wantsTranslation(');
  const body = src.slice(start, src.indexOf('\nfunction translatePane(', start));
  const make = (lang) => new Function('lang', body + '; return wantsTranslation;')(lang);
  assert.equal(make('ar')({ desc: EN }), true);
  assert.equal(make('ar')({ desc: AR }), false);
  assert.equal(make('en')({ desc: EN }), false);
  assert.equal(make('en')({ desc: AR }), true);
  assert.equal(make('ar')({ sd: '', desc: '', comp: '' }), false);
});
