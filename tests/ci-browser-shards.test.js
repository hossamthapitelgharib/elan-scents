'use strict';
/* The real-browser tests run in CI as four quarters (owner, 1 Dec 2026: «ci check, browser test بياخدوا وقت طويل جدا»; one runner took about 4.5 minutes while every other job took under 30 seconds).
   Splitting is only safe while the matrix and the `--test-shard=i/N` agree: if N says 4 and the matrix lists three numbers, a quarter of the files would never run and nothing would turn red.
   So this fails when they drift apart, when a shard number is missing or repeated, or when the job stops running the whole folder. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'tests.yml'), 'utf8');
const job = workflow.slice(workflow.indexOf('\n  browser:'), workflow.indexOf('\n  load:'));

test('the browser job is split in shards that together cover every file once', () => {
  const matrix = /shard:\s*\[([^\]]+)\]/.exec(job);
  assert.ok(matrix, 'the browser job has a shard matrix');
  const shards = matrix[1].split(',').map((x) => Number(x.trim()));
  const run = /node --test[^\n]*--test-shard=\$\{\{ matrix\.shard \}\}\/(\d+)[^\n]*tests\/browser\/\*\.chromium\.js/.exec(job);
  assert.ok(run, 'the job runs every file of tests/browser with --test-shard=<matrix shard>/<total>');
  const total = Number(run[1]);
  assert.deepEqual(shards, Array.from({ length: total }, (_, i) => i + 1), 'the matrix lists exactly 1..' + total + ', once each, so no quarter of the files is left out');
  assert.match(job, /fail-fast:\s*false/, 'one failing quarter does not hide the result of the others');
  const names = fs.readdirSync(path.join(__dirname, 'browser')).filter((f) => f.endsWith('.chromium.js'));
  assert.ok(names.length >= total, 'there are at least as many files as shards, or a shard would be empty');
});
