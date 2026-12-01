const test = require('node:test');
const assert = require('node:assert/strict');
const editorData = require('../railway/editor-data.js');

/* «تعديل المحتوى» (owner, 2026-11-30): a section card made in the editor opens the panel it was made in, filled with what it holds, and what is changed there changes the same record
   (so every card that shows it follows). The data is fake and in memory; no real catalog is touched. */

const PRODUCT_1 = '10000000-0000-4000-8000-000000000001', SIZE_1 = '20000000-0000-4000-8000-000000000001';
const PRODUCT_2 = '10000000-0000-4000-8000-000000000002', SIZE_2 = '20000000-0000-4000-8000-000000000002';
const SECTION_ID = '30000000-0000-4000-8000-000000000003';

function makeRes() {
  return { statusCode: 200, headers: {}, body: null, status(code) { this.statusCode = code; return this; }, setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; }, json(value) { this.body = value; return this; } };
}

async function withCatalog(run) {
  const previous = { fetch: global.fetch, url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
  process.env.SUPABASE_URL = 'https://supabase.test'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
  const db = { sections: [], items: [], writes: [], failItemsOnce: false };
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(url), table = parsed.pathname.split('/').pop(), method = options.method || 'GET', q = parsed.searchParams;
    const ok = (status, body) => ({ ok: true, status, json: async () => body });
    if (table === 'products' && method === 'GET') return ok(200, [{ id: PRODUCT_1, name: 'Rose', brand_id: 'b', status: 'published', is_active: true }, { id: PRODUCT_2, name: 'Oud', brand_id: 'b', status: 'published', is_active: true }]);
    if (table === 'product_sizes' && method === 'GET') return ok(200, [{ id: SIZE_1, product_id: PRODUCT_1, size_ml: 100, size_label: '100 ml' }, { id: SIZE_2, product_id: PRODUCT_2, size_ml: 50, size_label: '50 ml' }]);
    if (parsed.pathname.includes('/rpc/') && method === 'GET') return ok(200, [{ product_id: PRODUCT_1, product_size_id: SIZE_1, name: 'Rose', size_ml: 100, size_label: '100 ml' }, { product_id: PRODUCT_2, product_size_id: SIZE_2, name: 'Oud', size_ml: 50, size_label: '50 ml' }]);
    if (['categories', 'product_categories', 'occasions', 'product_occasions', 'aromatic_notes', 'product_notes'].includes(table) && method === 'GET') return ok(200, []);
    if (table === 'editor_sections' && method === 'GET') {
      const ref = (q.get('element_id') || '').replace('eq.', '');
      return ok(200, db.sections.filter((s) => s.element_id === ref && s.status === 'active'));
    }
    if (table === 'editor_sections' && method === 'PATCH') {
      const id = (q.get('id') || '').replace('eq.', ''), row = db.sections.find((s) => s.id === id);
      db.writes.push(['PATCH sections', JSON.parse(options.body)]);
      Object.assign(row, JSON.parse(options.body));
      return ok(200, [row]);
    }
    if (table === 'editor_section_items' && method === 'GET') {
      const id = (q.get('section_id') || '').replace('eq.', '');
      return ok(200, db.items.filter((i) => i.section_id === id).sort((a, b) => a.sort_order - b.sort_order));
    }
    if (table === 'editor_section_items' && method === 'DELETE') {
      db.writes.push(['DELETE items']);
      const id = (q.get('section_id') || '').replace('eq.', ''); db.items = db.items.filter((i) => i.section_id !== id); return ok(204, []);
    }
    if (table === 'editor_section_items' && method === 'POST') {
      const rows = JSON.parse(options.body);
      if (db.failItemsOnce) { db.failItemsOnce = false; return { ok: false, status: 500, json: async () => ({ message: 'boom' }) }; }
      db.writes.push(['POST items', rows.map((r) => r.product_size_id)]);
      db.items.push(...rows); return ok(201, rows);
    }
    return { ok: false, status: 404, json: async () => ({ message: 'unexpected request: ' + method + ' ' + table }) };
  };
  try { await run(db); } finally {
    global.fetch = previous.fetch;
    if (previous.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previous.url;
    if (previous.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = previous.key;
  }
}
async function call(action, body) {
  const res = makeRes();
  await editorData({ method: 'POST', query: {}, body: Object.assign({ action }, body), headers: {}, __editorKeyAdmin: true }, res);
  return res;
}
const seed = (db, extra) => {
  db.sections.push(Object.assign({ id: SECTION_ID, element_id: 'x-card1', name: 'عروض', purpose: 'عروض', selection_mode: 'manual', filters: {}, timer_mode: 'none', starts_at: null, ends_at: null, duration_hours: null, status: 'active' }, extra));
  db.items.push({ section_id: SECTION_ID, product_size_id: SIZE_1, sort_order: 0 });
};

test('section.get hands back what a card holds: name, purpose, how it chooses, the filters, the timer and the perfumes with their names', () => withCatalog(async (db) => {
  seed(db, { filters: { brand: 'Atelier' }, timer_mode: 'duration', duration_hours: 24, ends_at: '2026-12-02T00:00:00.000Z' });
  const r = await call('section.get', { ref: 'x-card1' });
  assert.equal(r.statusCode, 200);
  const s = r.body.section;
  assert.equal(s.ref, 'x-card1'); assert.equal(s.name, 'عروض'); assert.equal(s.purpose, 'عروض'); assert.equal(s.selection_mode, 'manual');
  assert.deepEqual(s.filters, { brand: 'Atelier' });
  assert.deepEqual(s.timer, { mode: 'duration', duration_hours: 24, ends_at: '2026-12-02T00:00:00.000Z' });
  assert.deepEqual(s.items, [{ product_size_id: SIZE_1, product_id: PRODUCT_1, name: 'Rose', size_label: '100 ml' }]);
}));

test('a card whose perfume the catalog no longer offers still opens: that perfume comes back without a name', () => withCatalog(async (db) => {
  seed(db); db.items.push({ section_id: SECTION_ID, product_size_id: '20000000-0000-4000-8000-0000000000ff', sort_order: 1 });
  const r = await call('section.get', { ref: 'x-card1' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.section.items.length, 2);
  assert.equal(r.body.section.items[1].name, null);
}));

test('an unknown or malformed reference is refused; nothing is read for a reference that is not a section id', () => withCatalog(async (db) => {
  seed(db);
  assert.equal((await call('section.get', { ref: 'x-nothing' })).body.error, 'section_not_found');
  assert.equal((await call('section.get', { ref: '../etc' })).body.error, 'invalid_section_element_id');
  assert.equal((await call('section.get', {})).body.error, 'invalid_section_element_id');
  assert.equal((await call('section.update', { ref: 'x-nothing', section: { name: 'a', purpose: 'b' } })).body.error, 'section_not_found');
}));

test('section.update changes the same record: name, purpose, filters, and the set of perfumes in the order sent', () => withCatalog(async (db) => {
  seed(db);
  const r = await call('section.update', { ref: 'x-card1', section: { name: 'مختارات', purpose: 'جديد', selection_mode: 'manual', product_size_ids: [SIZE_2, SIZE_1], filters: {} } });
  assert.equal(r.statusCode, 200); assert.equal(r.body.itemCount, 2); assert.equal(r.body.ref, 'x-card1');
  assert.equal(db.sections.length, 1, 'no second record: the cards that show it follow');
  assert.equal(db.sections[0].name, 'مختارات'); assert.equal(db.sections[0].purpose, 'جديد'); assert.equal(db.sections[0].element_id, 'x-card1');
  assert.deepEqual(db.items.map((i) => [i.product_size_id, i.sort_order]), [[SIZE_2, 0], [SIZE_1, 1]]);
}));

test('the perfumes are left alone when they are the same, and an automatic section holds none', () => withCatalog(async (db) => {
  seed(db);
  await call('section.update', { ref: 'x-card1', section: { name: 'عروض 2', purpose: 'عروض', selection_mode: 'manual', product_size_ids: [SIZE_1], filters: {} } });
  assert.ok(!db.writes.some((w) => w[0] === 'DELETE items' || w[0] === 'POST items'), 'same perfumes: not deleted and written again');
  const auto = await call('section.update', { ref: 'x-card1', section: { name: 'تلقائي', purpose: 'عروض', selection_mode: 'auto', product_size_ids: [], filters: { brand: 'Atelier' } } });
  assert.equal(auto.statusCode, 200);
  assert.deepEqual(db.items, []); assert.equal(db.sections[0].selection_mode, 'auto'); assert.deepEqual(db.sections[0].filters, { brand: 'Atelier' });
}));

test('a wrong body is refused before anything is written, with the same rules as when the card was made', () => withCatalog(async (db) => {
  seed(db);
  const bad = [
    [{ name: '', purpose: 'x', selection_mode: 'auto' }, 'section_name_required'],
    [{ name: 'a', purpose: '', selection_mode: 'auto' }, 'invalid_section_purpose'],
    [{ name: 'a', purpose: 'x', selection_mode: 'auto', filters: { unexpected: 1 } }, 'invalid_section_filter'],
    [{ name: 'a', purpose: 'x', selection_mode: 'manual', product_size_ids: [] }, 'manual_section_items_required'],
    [{ name: 'a', purpose: 'x', selection_mode: 'manual', product_size_ids: ['40000000-0000-4000-8000-000000000004'] }, 'section_item_not_available'],
    [{ name: 'a', purpose: 'x', selection_mode: 'auto', timer: { mode: 'window', starts_at: 'x', ends_at: 'y' } }, 'invalid_section_timer']
  ];
  for (const [section, error] of bad) assert.equal((await call('section.update', { ref: 'x-card1', section })).body.error, error);
  assert.deepEqual(db.writes, [], 'nothing was written');
  assert.equal(db.sections[0].name, 'عروض');
}));

test('a timer of «a duration from the first save» that was not changed keeps the moment it counts to; a changed one starts again', () => withCatalog(async (db) => {
  seed(db, { timer_mode: 'duration', duration_hours: 24, ends_at: '2026-12-02T00:00:00.000Z' });
  const same = { name: 'عروض', purpose: 'عروض', selection_mode: 'manual', product_size_ids: [SIZE_1], filters: {} };
  await call('section.update', { ref: 'x-card1', section: Object.assign({ timer: { mode: 'duration', duration_hours: 24 } }, same) });
  assert.equal(db.sections[0].ends_at, '2026-12-02T00:00:00.000Z', 'the clock is not restarted by an edit of something else');
  await call('section.update', { ref: 'x-card1', section: Object.assign({ timer: { mode: 'duration', duration_hours: 48 } }, same) });
  assert.equal(db.sections[0].duration_hours, 48);
  assert.ok(new Date(db.sections[0].ends_at).getTime() > Date.now() + 47 * 3600 * 1000, 'a new length counts from now');
}));

test('if the new perfumes cannot be written the old ones are put back', () => withCatalog(async (db) => {
  seed(db); db.failItemsOnce = true;
  const r = await call('section.update', { ref: 'x-card1', section: { name: 'عروض', purpose: 'عروض', selection_mode: 'manual', product_size_ids: [SIZE_2], filters: {} } });
  assert.notEqual(r.statusCode, 200);
  assert.deepEqual(db.items.map((i) => i.product_size_id), [SIZE_1], 'the card holds what it held');
}));
