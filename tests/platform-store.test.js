// The owner's decision (31 Dec 2026): Élan Store is the platform's own store. It is never linked as a merchant, owes no commission to itself and
// (until its cycle is built and he has answered the open decisions) takes no orders. The behaviour is tested against the live database by
// tests/platform-store.test.sql; this file pins the migration's shape, the test file's convention and the places where the exception is written down.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const code = (text) => text.replace(/--[^\n]*/g, '');

const NAME = 'platform_store_marker';
const migrationFile = fs.readdirSync(path.join(root, 'supabase', 'migrations')).find((f) => f.endsWith(`_${NAME}.sql`));

test('the marker migration exists with its rollback under the same version', () => {
  assert.ok(migrationFile, 'the migration file exists');
  assert.ok(fs.existsSync(path.join(root, 'supabase', 'rollback', migrationFile)), 'a rollback file has the same name');
});

test('the marker is a boolean that is false by default, and only one store can carry it', () => {
  const sql = code(read('supabase', 'migrations', migrationFile));
  assert.match(sql, /add column if not exists is_platform_store boolean not null default false/i);
  assert.match(sql, /create unique index if not exists stores_one_platform_store on public\.stores \(\(true\)\) where is_platform_store/i);
});

test('the platform owes itself no commission, and is never linked as a merchant', () => {
  const sql = code(read('supabase', 'migrations', migrationFile));
  assert.match(sql, /check \(not is_platform_store or commission_rate = 0\)/i, 'the mark needs commission 0');
  assert.match(sql, /create trigger guard_platform_store_integration before insert or update of store_id on public\.store_integrations/i,
    'no integration row can be written for the platform store');
  assert.match(sql, /create trigger guard_platform_store_flag before update of is_platform_store on public\.stores/i,
    'the mark cannot be flipped once the store has an integration or orders');
  assert.match(sql, /revoke all on function private\.guard_platform_store_flag\(\), private\.guard_platform_store_integration\(\) from public, anon, authenticated/i,
    'the guards are not callable by customers or visitors');
});

test('the live-database test runs inside a transaction that is rolled back', () => {
  const sql = read('tests', 'platform-store.test.sql');
  const lines = sql.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('--'));
  assert.equal(lines[0], 'begin;');
  assert.equal(lines[lines.length - 1], 'rollback;');
});

test('the exception is written down where a later session will read the rules it changes', () => {
  const doc = read('docs', 'platform-store.ar.md');
  assert.match(doc, /Élan Store هيكون متجر خاص بالمنصة/, 'the owner\'s words are in the document');
  for (const d of ['د1', 'د2', 'د3', 'د4', 'د5']) assert.ok(doc.includes(d), `the open decision ${d} is listed`);
  assert.match(read('docs', 'catalog-ingestion.ar.md'), /استثناء واحد بقرار المالك \(31 ديسمبر 2026\).*Élan Store/s);
  assert.match(read('docs', 'purchase-flow-final.ar.md'), /استثناء واحد بقرار المالك \(31 ديسمبر 2026\): Élan Store/);
  assert.match(read('CLAUDE.md'), /Élan Store: متجر المنصة نفسها \(قرار المالك 31 ديسمبر 2026/);
});

test('the platform store is never given a merchant integration by a migration', () => {
  const dir = path.join(root, 'supabase', 'migrations');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
    const sql = code(read('supabase', 'migrations', f));
    if (f === migrationFile) continue;
    assert.doesNotMatch(sql, /insert\s+into\s+public\.store_integrations[^;]*elan-store/i, `${f} does not link the platform store`);
  }
});
