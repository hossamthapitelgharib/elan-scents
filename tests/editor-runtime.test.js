'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'editor', 'elan-editor.html'), 'utf8');
const { runtimeFiles, runtimeScriptPaths } = require('./editor-page-source.js');

const scriptTags = [...html.matchAll(/<script\b([^>]*)><\/script>/g)].map((match) => match[1]);
const scriptSources = scriptTags.map((attrs) => {
  const match = attrs.match(/\bsrc="([^"]+)"/);
  return match && match[1];
});

test('editor runtime is external, preloaded in parallel, and retains the classic-script order', () => {
  const runtimePaths = runtimeScriptPaths();
  assert.deepEqual(runtimePaths, runtimeFiles, 'runtime source order matches the shared manifest');
  const expected = runtimeFiles.map((name) => '/editor/runtime/' + name);
  assert.deepEqual(scriptSources.filter((src) => src && src.startsWith('/editor/runtime/')), expected);
  assert.ok(scriptSources.every(Boolean), 'the shell contains no inline script blocks');
  assert.ok(scriptTags.every((attrs) => !/\b(?:async|defer|type)\s*=/.test(attrs)), 'runtime controllers keep classic synchronous semantics');

  const preloads = [...html.matchAll(/<link\s+rel="preload"\s+href="([^"]+)"\s+as="script">/g)].map((match) => match[1]);
  assert.deepEqual(preloads, expected, 'all protected scripts start loading in parallel before the shell reaches them');
});

test('each private runtime source exists and parses independently', () => {
  for (const [index, name] of runtimeFiles.entries()) {
    const file = path.join(root, 'editor', 'runtime', name);
    assert.ok(fs.existsSync(file), name);
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }), name + ' parses');
    assert.equal(runtimeScriptPaths()[index], name, name + ' is referenced by the page');
  }
});
