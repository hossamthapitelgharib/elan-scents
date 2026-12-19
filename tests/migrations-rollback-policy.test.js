'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/* npm test never ran `npm run check:migrations`, so a migration pushed without its rollback (or a stale irreversible exception) turned CI red only
   after the push. This runs the same script inside npm test, so it is red on the developer's machine first. */
test('every migration has a rollback file or a documented irreversible exception', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'check-migrations.js')], { encoding: 'utf8' });
  assert.equal(result.status, 0, `check-migrations failed:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /migration rollback policy OK/);
});
