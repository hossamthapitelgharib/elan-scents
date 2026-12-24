'use strict';

// The one-off copy of the live Supabase project into a new one (owner's decision, 22 Dec 2026).
// The repository is public and so are the logs of every run, so these tests pin the safety properties:
// by hand only, secrets only through env, nothing printed but counts and terse errors, nothing ever written to the OLD database.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const workflow = read('.github/workflows/db-copy-oneoff.yml');
const script = read('scripts/db-copy/copy.sh');
const verify = read('scripts/db-copy/verify.sql');
const mirror = read('scripts/db-copy/mirror-privileges.sql');
const accepted = read('scripts/db-copy/accepted-differences.txt');
const scriptLines = script.split('\n');

test('the workflow runs by hand only and uploads nothing', () => {
  const on = workflow.split(/^on:\s*$/m)[1].split(/^permissions:/m)[0];
  assert.match(on, /workflow_dispatch:/);
  for (const trigger of ['push', 'pull_request', 'schedule', 'workflow_run', 'repository_dispatch']) {
    assert.ok(!new RegExp(`^\\s*${trigger}:`, 'm').test(on), `${trigger} must not trigger the copy`);
  }
  assert.ok(!/upload-artifact|actions\/cache/.test(workflow), 'a run must not leave artifacts that hold database content');
  assert.match(workflow, /permissions:\s*\n\s*contents: read/);
});

test('the only secrets are the two connection strings and they reach the script through env', () => {
  const used = [...workflow.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(used, ['NEW_DB_URL', 'OLD_DB_URL']);
  for (const line of workflow.split('\n').filter((l) => /secrets\./.test(l))) {
    assert.match(line, /^\s+(OLD|NEW)_DB_URL: \$\{\{ secrets\.(OLD|NEW)_DB_URL \}\}\s*$/);
  }
  // the typed inputs go through env too, never straight into a shell line
  for (const line of workflow.split('\n').filter((l) => /github\.event\.inputs/.test(l))) {
    assert.match(line, /^\s+(NEW_REF|MODE): \$\{\{ github\.event\.inputs\.(new_ref|mode) \}\}\s*$/);
  }
});

test('the script is valid bash', () => {
  const r = spawnSync('bash', ['-n', path.join(root, 'scripts/db-copy/copy.sh')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('the log never shows a row or a connection string', () => {
  assert.ok(!/set\s+-[a-z]*x|xtrace|--verbose|\bpg_dump\b[^\n]*\s-v\b/.test(script), 'no shell tracing and no verbose dump');
  assert.match(script, /VERBOSITY=terse/, 'psql must run terse so that no DETAIL or CONTEXT line quotes a row');
  assert.ok(!/\bcat\s+["$]/.test(script), 'no dump or result file is printed');
  for (const line of scriptLines.filter((l) => /_DB_URL/.test(l))) {
    assert.ok(!/\b(echo|printf|cat|tee)\b/.test(line) || /ref_of|fail\s+"/.test(line) && !/\$(OLD|NEW)_DB_URL\s*"?\s*[;|]?\s*$/.test(line.replace(/ref_of "\$[A-Z_]+"/g, '')),
      `a connection string must not be printed: ${line.trim()}`);
  }
  assert.ok(!/postgres(ql)?:\/\/[^\s"]*@/.test(script + workflow + verify), 'no connection string is written in a file');
});

test('it may only write to the new database the owner named, never to the old one', () => {
  assert.match(script, /\[ "\$NEW_REF" != "\$OLD_REF" \] \|\| fail/);
  assert.match(script, /\[ "\$\(ref_of "\$OLD_DB_URL"\)" = "\$OLD_REF" \] \|\| fail/);
  assert.match(script, /\[ "\$\(ref_of "\$NEW_DB_URL"\)" = "\$NEW_REF" \] \|\| fail/);
  // the old database is read with select and the compare file only
  for (const line of scriptLines.filter((l) => /\bold_sql\b/.test(l) && !/^\s*old_sql\(\)/.test(l))) {
    assert.match(line, /\bselect\b|verify\.sql|mirror-privileges\.sql/, `old_sql must only read: ${line.trim()}`);
  }
  for (const line of scriptLines.filter((l) => /\$OLD_DB_URL/.test(l))) {
    assert.match(line, /psql|pg_dump|ref_of/, `the old connection string only goes to psql, pg_dump or ref_of: ${line.trim()}`);
  }
  // the copy refuses a target that already holds data and a source that is empty
  assert.match(script, /run mode reset first/);
  assert.match(script, /refusing to copy an empty source/);
});

test('the dump leaves out what the new project owns and restores in sections', () => {
  assert.match(script, /--no-publications/, 'the realtime publication exists in a new project; it is filled by alter publication');
  assert.match(script, /--no-owner/);
  assert.match(script, /--section="\$section"/);
  for (const section of ['pre-data', 'data', 'post-data']) assert.ok(script.includes(section), section);
  assert.ok(script.indexOf('restore (new): accounts') < script.indexOf('restore (new): data'), 'accounts load before the data that points at them');
  assert.ok(script.indexOf('restore (new): data') < script.indexOf('restore (new): indexes'), 'constraints and triggers come after the data');
});

test('the compare file only reads catalogs, counts and hashes', () => {
  const sql = verify.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
  assert.ok(!/\b(insert|update|delete|drop|alter|truncate|grant|revoke|create)\b/i.test(sql), 'read only');
  assert.match(sql, /query_to_xml\(format\('select count\(\*\) as c from/);
  assert.ok(!/\bselect\s+\*/i.test(sql), 'no select *');
});

test('verify names every difference and compares privileges as effective, sorted lists', () => {
  const sql = verify.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
  for (const category of ['function', 'function_acl', 'relation_acl', 'default_acl', 'row_security', 'event_trigger', 'sequence', 'columns']) {
    assert.ok(sql.includes(`select '${category}'`), `one line per object for ${category}`);
  }
  assert.match(sql, /acldefault\(/, 'a null ACL is expanded to its default before comparing');
  assert.match(sql, /order by x/, 'entries are sorted so that the order of the grants never shows as a difference');
  // a "char" column must be cast before || (the first run failed on both databases with: operator is not unique: text || "char")
  assert.ok(!/\|\|\s*[a-z]+\.(relkind|defaclobjtype)\b(?!::)/i.test(sql), 'cast relkind and defaclobjtype to text before ||');
});

test('repair only writes privilege statements, only to the new database, and only after the old one was read', () => {
  const body = mirror.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
  assert.ok(!/\b(insert|update|delete|drop|truncate|create)\b/i.test(body), 'the generator holds no data statement');
  const bare = body.replace(/'[^']*'/g, "''"); // the ; inside the generated text is not a statement end
  for (const stmt of bare.split(';').map((x) => x.trim()).filter(Boolean)) {
    assert.match(stmt, /^(set search_path|select)\b/i, `the generator only selects: ${stmt.slice(0, 60)}`);
  }
  assert.match(script, /fail "the generated file holds something other than privilege statements/);
  assert.match(script, /new_sql -f "\$WORK\/mirror\.sql"/);
  assert.ok(!/old_sql -f "\$WORK\/mirror\.sql"/.test(script), 'the generated statements never go to the old database');
  for (const mode of ['verify', 'repair']) {
    assert.match(script, new RegExp(`\\b${mode}\\) do_${mode} ;;`));
    assert.match(workflow, new RegExp(`options: \\[[^\\]]*\\b${mode}\\b`));
  }
});

test('copy sets the privileges before it compares, and only the new project\'s own template differences are accepted', () => {
  const copyBody = script.slice(script.indexOf('do_copy() {'), script.indexOf('case "$MODE" in'));
  assert.ok(copyBody.lastIndexOf('apply_mirror') < copyBody.lastIndexOf('do_compare'), 'the privileges are mirrored before the final compare');
  const patterns = accepted.split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(patterns, [
    'function|public.rls_auto_enable()',
    'function_acl|public.rls_auto_enable()',
    'event_trigger|ensure_rls|',
    'row_security|public.customer_cart_revisions|',
    'schema_acl|public|',
    'default_acl|public:supabase_admin:',
  ], 'a new accepted difference is a decision: change this list on purpose');
  assert.ok(!patterns.some((p) => /^(relation_acl|column_grants|function_acl\|public\.(?!rls_auto_enable)|policies|rows|columns)/.test(p)), 'table, column and function privileges, policies and data are never accepted');
  assert.ok(patterns.filter((p) => p.startsWith('default_acl|')).every((p) => p === 'default_acl|public:supabase_admin:'), 'default privileges are accepted only for supabase_admin, whom postgres cannot change');
});

test('the report is cut into annotations that fit GitHub\'s 4096-character limit', () => {
  assert.match(workflow, /pieces = pieces\[-10:\]/);
  assert.match(workflow, /> 3000/);
  assert.match(workflow, /title=db-copy %d\/%d::/);
});

test('the mirror sets the column privileges again after REVOKE ALL ON TABLE wiped them (the storefront reads by column)', () => {
  assert.match(mirror, /grant %s \(%s\) on table %s to %s%s;/, 'column grants are generated');
  assert.match(mirror, /aclexplode\(t\.attacl\)/, 'from the column ACL of the old database');
  assert.ok(mirror.indexOf('grant %s (%s) on table') > mirror.indexOf("revoke all on %s %s from public, anon"), 'after the table-wide revoke');
  assert.match(script, /grant \[A-Z\]\+ \\\(/, 'the guard in copy.sh lets column grants through');
  assert.ok(script.indexOf("grant [A-Z]+ \\(") > -1);
});
