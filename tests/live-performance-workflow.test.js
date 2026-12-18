const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./browser-fixture');

test('live performance workflow audits production weekly and manually, never on every push, without deploying', () => {
  const workflow = read('.github/workflows/live-performance.yml');

  assert.doesNotMatch(workflow, /^  (push|pull_request|workflow_run):/m, 'no run per push: three runs of the whole home page, about 80 MB each, made about 95% of the storage traffic (owner, 18 Dec 2026)');
  assert.match(workflow, /^  schedule:\s*\n    - cron: '17 4 \* \* 1'\s*$/m);
  assert.match(workflow, /^  workflow_dispatch:\s*$/m);
  assert.match(workflow, /https:\/\/elan-scents\.hossamthapitelgharib\.workers\.dev\//);
  assert.match(workflow, /uses: treosh\/lighthouse-ci-action@v13/);
  assert.match(workflow, /uploadArtifacts:\s*true/);
  assert.match(workflow, /temporaryPublicStorage:\s*false/);
  assert.match(workflow, /permissions:\s*\n\s*contents: read/);
  assert.doesNotMatch(workflow, /wrangler deploy|cloudflare pages deploy|publish production/i);
});

test('live performance budgets are warning-only and use three Lighthouse runs', () => {
  const config = JSON.parse(read('lighthouserc.json'));
  const { collect, assert: lhciAssert } = config.ci;
  const assertions = lhciAssert.assertions;

  assert.equal(collect.numberOfRuns, 3);
  assert.deepEqual(assertions['categories:performance'], ['warn', { minScore: 0.7 }]);
  assert.deepEqual(assertions['largest-contentful-paint'], ['warn', { maxNumericValue: 4000 }]);
  assert.deepEqual(assertions['cumulative-layout-shift'], ['warn', { maxNumericValue: 0.15 }]);
  assert.deepEqual(assertions['total-blocking-time'], ['warn', { maxNumericValue: 500 }]);
  assert.ok(Object.values(assertions).every(([level]) => level === 'warn'), 'no live-site performance threshold blocks CI');
});
