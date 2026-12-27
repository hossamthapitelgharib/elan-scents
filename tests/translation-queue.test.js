'use strict';
// The store's descriptions translated IN ADVANCE after every catalog intake (owner, 2026-12-27). The database queues a perfume whose text arrived or changed
// (supabase/migrations/20261227165117_description_translation_queue.sql, tested on the live database by tests/description-translation-queue.test.sql); the Worker's Cron
// calls lib/translation-queue.js, which takes a few perfumes, translates each text into the OTHER language with the same function and the same cache as the visitor path,
// and reports each perfume back. A fake model, a fake KV namespace and a fake database stand in for the real ones.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const tr = require('../lib/translate-description.js');
const queue = require('../lib/translation-queue.js');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const EN = 'Venture deeper into the enchanted garden, where passion and desire ignite. This captivating fragrance opens with an intriguing note of saffron and rests on vanilla, musk and cedar.';
const AR = 'تعمّق أكثر في الحديقة الساحرة حيث يشتعل الشغف والرغبة. يفتتح هذا العطر الآسر بنفحة غامضة من الزعفران ويستقر على الفانيلا والمسك والأرز.';
const AR_STORE = 'عطر شرقي دافئ يجمع بين العود والعنبر والتوابل، يمنحك حضورًا لا يُنسى في كل مناسبة تختارها لنفسك.';
const EN_OF_AR_STORE = 'A warm oriental fragrance that brings together oud, amber and spices, giving you an unforgettable presence on every occasion you choose for yourself.';

class FakeKv {
  constructor() { this.map = new Map(); this.puts = []; }
  async get(key) { return this.map.has(key) ? this.map.get(key) : null; }
  async put(key, value, options) { this.puts.push({ key, value, options }); this.map.set(key, value); }
}
function fakeAi(answers) {
  return {
    calls: [],
    answers: answers || {},
    async run(model, body) {
      this.calls.push({ model, body });
      const toArabic = /English-to-Arabic/.test(body.messages[0].content);
      const user = body.messages[1].content;
      const a = this.answers[user] !== undefined ? this.answers[user] : (toArabic ? AR : EN_OF_AR_STORE);
      if (a instanceof Error) throw a;
      return { object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: a }, finish_reason: 'stop' }] };
    }
  };
}
// A database that hands out the rows it is given on the first claim and records every call.
function fakeDatabase(rows, options) {
  const opts = options || {};
  const calls = [];
  const fetchImpl = async (url, init) => {
    const name = String(url).split('/rpc/')[1];
    const body = JSON.parse(init.body);
    calls.push({ name, body, headers: init.headers });
    if (name === 'claim_description_translations') {
      if (opts.failClaim) return { ok: false, status: 500, text: async () => 'boom', json: async () => null };
      return { ok: true, json: async () => rows };
    }
    if (opts.failFinish) return { ok: false, status: 500, text: async () => 'down', json: async () => null };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}
const context = { supabaseUrl: 'https://db.example.invalid', serviceRoleKey: 'service-key-for-tests' };
const quotaError = () => new Error('AiError: 3036: you have used up your daily free allocation of 10,000 neurons');

test.beforeEach(() => tr.resetForTests());

test('a text is translated into the OTHER language than the one it is written in, and what costs a model call is counted', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  const got = await queue.translatePerfume({ productId: 'p1', sd: null, desc: EN, comp: null }, { ai, kv });
  assert.deepEqual(got, { outcome: 'done', translated: 1 });
  assert.match(ai.calls[0].body.messages[0].content, /English-to-Arabic/, 'an English text goes to Arabic');
  const arabic = await queue.translatePerfume({ productId: 'p2', desc: AR_STORE }, { ai, kv });
  assert.deepEqual(arabic, { outcome: 'done', translated: 1 });
  assert.match(ai.calls[1].body.messages[0].content, /Arabic-to-English/, 'an Arabic text goes to English');
  const again = await queue.translatePerfume({ productId: 'p1', desc: EN }, { ai, kv });
  assert.deepEqual(again, { outcome: 'done', translated: 0 }, 'a text already in the cache costs nothing and is not counted');
  assert.equal(ai.calls.length, 2, 'and does not ask the model again');
});

test('the three texts of a perfume are each translated, in the direction of their own language', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  const got = await queue.translatePerfume({ productId: 'p3', sd: AR_STORE, desc: EN, comp: '75 • 100 — ━━━' }, { ai, kv });
  assert.deepEqual(got, { outcome: 'done', translated: 2 }, 'a text with no letters is skipped');
  assert.equal(ai.calls.length, 2);
  assert.match(ai.calls[0].body.messages[0].content, /Arabic-to-English/);
  assert.match(ai.calls[1].body.messages[0].content, /English-to-Arabic/);
});

test('a perfume with no text at all is done at once and costs nothing', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  assert.deepEqual(await queue.translatePerfume({ productId: 'p4', sd: null, desc: '  \n ', comp: '' }, { ai, kv }), { outcome: 'done', translated: 0 });
  assert.equal(ai.calls.length, 0);
});

test('the model refusing stops the perfume with the reason, and the texts done before it are still counted', async () => {
  const kv = new FakeKv();
  const ai = fakeAi({ [AR_STORE]: quotaError() });
  const got = await queue.translatePerfume({ productId: 'p5', sd: EN, desc: AR_STORE }, { ai, kv });
  assert.deepEqual(got, { outcome: 'quota', translated: 1 });
  tr.resetForTests();
  const busy = fakeAi({ [EN]: new Error('3040: model is out of capacity') });
  assert.deepEqual(await queue.translatePerfume({ productId: 'p6', desc: EN }, { ai: busy, kv: new FakeKv() }), { outcome: 'busy', translated: 0 });
});

test('an answer that is not a translation (the English given back) is a failure of that perfume, not of the run', async () => {
  const ai = fakeAi({ [EN]: EN });
  const got = await queue.translatePerfume({ productId: 'p7', desc: EN }, { ai, kv: new FakeKv() });
  assert.equal(got.outcome, 'failed');
  assert.equal(got.translated, 0);
});

test('a run claims a few perfumes, translates them, and reports each one back with the number of texts it cost', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  const db = fakeDatabase([{ productId: 'a1', sd: null, desc: EN, comp: null }, { productId: 'a2', sd: null, desc: AR_STORE, comp: null }]);
  const log = console.log; console.log = () => {};
  let summary;
  try { summary = await queue.runTranslationQueue(context, { ai, kv, fetchImpl: db }); } finally { console.log = log; }
  assert.equal(summary.claimed, 2); assert.equal(summary.translated, 2); assert.equal(summary.done, 2); assert.equal(summary.failed, 0); assert.equal(summary.error, null);
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_description_translations', 'finish_description_translation', 'finish_description_translation']);
  assert.deepEqual(db.calls[0].body, { p_limit: queue.BATCH });
  assert.deepEqual(db.calls[1].body, { p_product_id: 'a1', p_outcome: 'done', p_translated: 1 });
  assert.deepEqual(db.calls[2].body, { p_product_id: 'a2', p_outcome: 'done', p_translated: 1 });
  assert.equal(db.calls[0].headers.apikey, context.serviceRoleKey, 'it speaks to the database with the service key, as the Cron does');
  assert.equal(kv.puts.length, 2, 'the translations are kept in the cache');
});

test('what the run translated is what a visitor finds: the same cache key, no second model call', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  const db = fakeDatabase([{ productId: 'b1', sd: null, desc: EN, comp: null }]);
  const log = console.log; console.log = () => {};
  try { await queue.runTranslationQueue(context, { ai, kv, fetchImpl: db }); } finally { console.log = log; }
  const calls = ai.calls.length;
  const visitor = await tr.translateFields({ sd: null, desc: EN, comp: null }, 'ar', { ai, kv });
  assert.equal(visitor.translated, true);
  assert.equal(visitor.text.desc, AR);
  assert.equal(ai.calls.length, calls, 'the visitor is answered from the cache');
});

test('when the model refuses, the perfumes still in hand are handed back at once and nothing more is asked', async () => {
  const kv = new FakeKv();
  const ai = fakeAi({ [EN]: quotaError() });
  const db = fakeDatabase([{ productId: 'c1', desc: EN }, { productId: 'c2', desc: AR_STORE }, { productId: 'c3', desc: AR }]);
  const log = console.log; console.log = () => {};
  let summary;
  try { summary = await queue.runTranslationQueue(context, { ai, kv, fetchImpl: db }); } finally { console.log = log; }
  assert.equal(summary.stopped, 'quota');
  assert.equal(ai.calls.length, 1, 'only the first perfume reached the model');
  const finishes = db.calls.filter((c) => c.name === 'finish_description_translation').map((c) => c.body);
  assert.deepEqual(finishes, [
    { p_product_id: 'c1', p_outcome: 'quota', p_translated: 0 },
    { p_product_id: 'c2', p_outcome: 'quota', p_translated: 0 },
    { p_product_id: 'c3', p_outcome: 'quota', p_translated: 0 }
  ]);
});

test('without the model or its cache nothing is claimed (the Node server, a deploy that lacks them)', async () => {
  const db = fakeDatabase([{ productId: 'd1', desc: EN }]);
  assert.equal((await queue.runTranslationQueue(context, { ai: null, kv: new FakeKv(), fetchImpl: db })).skipped, 'no_model_or_cache');
  assert.equal((await queue.runTranslationQueue(context, { ai: fakeAi(), kv: null, fetchImpl: db })).skipped, 'no_model_or_cache');
  assert.equal((await queue.runTranslationQueue(context, { fetchImpl: db })).skipped, 'no_model_or_cache', 'and by default the bindings the Worker holds are used');
  assert.equal(db.calls.length, 0, 'the database was never asked');
  assert.equal((await queue.runTranslationQueue(null, {})).error, 'supabase_service_configuration_missing');
});

test('a database that cannot be reached ends the run quietly; a report that is lost does not stop the next perfume', async () => {
  const ai = fakeAi(); const kv = new FakeKv();
  const down = await queue.runTranslationQueue(context, { ai, kv, fetchImpl: fakeDatabase([], { failClaim: true }) });
  assert.match(down.error, /claim_description_translations failed \(500\)/);
  assert.equal(down.claimed, 0);
  const log = console.log; const err = console.error; console.log = () => {}; console.error = () => {};
  let summary;
  try { summary = await queue.runTranslationQueue(context, { ai, kv, fetchImpl: fakeDatabase([{ productId: 'e1', desc: EN }, { productId: 'e2', desc: AR_STORE }], { failFinish: true }) }); }
  finally { console.log = log; console.error = err; }
  assert.equal(summary.done, 2, 'both perfumes were translated although neither report arrived (the claim comes back by itself after ten minutes)');
});

test('an empty queue is an empty run', async () => {
  const db = fakeDatabase([]);
  const summary = await queue.runTranslationQueue(context, { ai: fakeAi(), kv: new FakeKv(), fetchImpl: db });
  assert.equal(summary.claimed, 0);
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_description_translations']);
});

test('the Cron runs the queue after the order work, with the Worker\'s own model and cache, and a failure there never touches the order work', async () => {
  const core = require('../cloudflare/worker-core.js');
  const ai = fakeAi(); const kv = new FakeKv();
  const order = [];
  const dispatcher = {
    serviceContext: (env) => ({ supabaseUrl: env.SUPABASE_URL, serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY }),
    runScheduled: async () => { order.push('orders'); return { sent: 1, error: null }; }
  };
  const seen = [];
  const translations = () => ({ runTranslationQueue: async (ctx) => { order.push('translations'); seen.push({ ctx, bound: tr.getBindings() }); return { claimed: 2 }; } });
  const env = { SUPABASE_URL: 'https://cron.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'cron-key', AI: ai, TRANSLATIONS: kv };
  const summary = await core.handleScheduled(env, {}, { scheduled: () => dispatcher, translations });
  assert.deepEqual(order, ['orders', 'translations']);
  assert.deepEqual(summary, { sent: 1, error: null, translations: { claimed: 2 } });
  assert.deepEqual(seen[0].ctx, { supabaseUrl: 'https://cron.supabase.co', serviceRoleKey: 'cron-key' });
  assert.equal(seen[0].bound.ai, ai); assert.equal(seen[0].bound.kv, kv);

  const err = console.error; console.error = () => {};
  try {
    const failed = await core.handleScheduled(env, {}, { scheduled: () => dispatcher, translations: () => ({ runTranslationQueue: async () => { throw new Error('model down'); } }) });
    assert.equal(failed.sent, 1, 'the order work is reported as it was');
    assert.deepEqual(failed.translations, { error: 'translation_run_failed' });
  } finally { console.error = err; }
  const without = await core.handleScheduled(env, {}, { scheduled: () => dispatcher });
  assert.deepEqual(without, { sent: 1, error: null }, 'a Worker built without the queue answers as before');
});

test('the Worker knows the queue: the registry, the entry file and the Cron every minute', () => {
  const registry = require('../cloudflare/api-registry.js');
  assert.equal(typeof registry.translations().runTranslationQueue, 'function');
  assert.match(read('cloudflare/index.mjs'), /translations: registry\.translations/);
  const wrangler = read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, '');
  assert.deepEqual(JSON.parse(wrangler).triggers, { crons: ['* * * * *'] });
});

test('the migration queues by a trigger on products, caps the day, stops on the model\'s refusal, and every table and call is server-only', () => {
  const sql = read('supabase/migrations/20261227165117_description_translation_queue.sql');
  assert.match(sql, /create trigger products_queue_description_translation\s+after insert or update of short_description, official_description, composition, status, is_active on public\.products/);
  assert.match(sql, /private\.description_translation_daily_cap\(\)[^$]*\$\$ select 250 \$\$/, 'the cap is one number');
  assert.match(sql, /when 'quota' then/, 'a refusal for the allowance pauses the run until the next UTC day');
  assert.match(sql, /for update of q skip locked/, 'two runs never take the same perfume');
  assert.match(sql, /revoke all on table public\.description_translation_queue, public\.description_translation_control from public, anon, authenticated, service_role/);
  assert.match(sql, /grant execute on function public\.claim_description_translations\(integer\), public\.finish_description_translation\(uuid, text, integer\), public\.description_translation_status\(\) to service_role/);
  assert.doesNotMatch(sql, /grant [^;]*to (anon|authenticated)/, 'nothing is granted to a customer or a visitor');
  assert.ok(fs.existsSync(path.join(root, 'supabase/rollback/20261227165117_description_translation_queue.sql')));
  assert.match(read('tests/rls-attack-surface.test.sql'), /'description_translation_queue', 'description_translation_control'/, 'the attack test covers both tables');
});

test('the module asks the model only through the visitor path\'s function and never spends without a claim', () => {
  const code = read('lib/translation-queue.js');
  assert.match(code, /translator\.translateText\(/);
  assert.doesNotMatch(code, /\.run\(/, 'it never calls the model itself');
  assert.doesNotMatch(code, /\.put\(/, 'and never writes the cache itself');
  assert.ok(code.indexOf("'claim_description_translations'") < code.indexOf('translatePerfume(row, {'), 'the claim comes first');
});
