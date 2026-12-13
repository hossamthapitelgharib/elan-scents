'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const runtimeFiles = require('../lib/editor-runtime-files.js');
const htmlPath = path.join(root, 'editor', 'elan-editor.html');

function runtimeScriptPaths() {
  const html = fs.readFileSync(htmlPath, 'utf8');
  return [...html.matchAll(/<script\s+src="\/editor\/runtime\/([^\"]+)"\s*><\/script>/g)].map((match) => match[1]);
}
function runtimeScripts() {
  return runtimeScriptPaths().map((name) => fs.readFileSync(path.join(root, 'editor', 'runtime', name), 'utf8'));
}
function readEditorPage() {
  const html = fs.readFileSync(htmlPath, 'utf8');
  return html + '\n' + runtimeScripts().join('\n');
}

module.exports = { runtimeFiles, runtimeScriptPaths, runtimeScripts, readEditorPage };
