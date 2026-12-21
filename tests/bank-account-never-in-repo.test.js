const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/* The platform's real bank account is recorded in the database only (owner decision of 19 Dec 2026; the repository is public). Every place a file calls
   platform_set_bank_account with literal text must be a synthetic account that says so, so a real bank name or number typed into a test, a doc or a script by mistake fails here. */
const root = path.join(__dirname, '..');
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString('utf8').split('\0')
  .filter(file => /\.(js|sql|md|html|json|jsonc|yml|yaml|txt)$/.test(file) && !file.startsWith('vendor/') && !file.startsWith('node_modules/') && fs.existsSync(path.join(root, file)));
const CALL = /platform_set_bank_account\(\s*(?:\$\w*\$)?\s*'([^']*)'\s*,\s*(null|'[^']*')\s*,\s*(null|'[^']*')/g;
const SYNTHETIC_BANK = /^(Test Bank|First Test Bank|  Second Test Bank  |Bank One|)$/;
const SYNTHETIC_NUMBER = /^(null|'0000-0000-TEST'|'0000-1111-2222'|'1234-5678'|'12'|'')$/;

test('every literal call that records a platform bank account is a synthetic one', () => {
  assert.ok(files.length > 100, 'the repository files were listed');
  const found = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const match of text.matchAll(CALL)) found.push({ file, bank: match[1], holder: match[2], number: match[3] });
  }
  assert.ok(found.length >= 6, 'the synthetic calls in the tests were found');
  const real = found.filter(call => !SYNTHETIC_BANK.test(call.bank) || !/^(null|'(Test Holder|X|)')$/.test(call.holder) || !SYNTHETIC_NUMBER.test(call.number));
  assert.deepEqual(real, [], 'a call that is not plainly synthetic (never write the real account in a file)');
});

test('the repository never holds the real bank account: the page and the door carry no account number or IBAN literal', () => {
  for (const file of ['platform-dashboard.html', 'admin-claims.js', 'api/platform-commission-claims.js', 'stores-dashboard.js']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(text, /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/, `${file}: no IBAN literal`);
    assert.doesNotMatch(text, /\b\d{1,4}-\d{3}-\d{3}-\d{4,}\b/, `${file}: no account number literal`);
  }
});
