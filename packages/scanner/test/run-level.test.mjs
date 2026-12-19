// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { scan } from './recall-harness.mjs';

const workflow = (on, steps, job = '') => [
  'name: e2e',
  `on: ${on}`,
  'jobs:',
  '  e2e:',
  '    runs-on: ubuntu-latest',
  ...(job ? [job] : []),
  '    steps:',
  '      - uses: actions/checkout@v4',
  ...steps,
  '',
].join('\n');
const spec = "import { test, expect } from '@playwright/test';\ntest('t', async ({ page }) => { await expect(page).toHaveTitle('x'); });\n";
const rows = (report, variant) => report.findings.filter(item => item.variant === variant)
  .map(item => `${path.basename(item.file)}:${item.line}:${item.severity}${item.reviewHint ? `:${item.reviewHint.rule}` : ''}${item.disposition === 'justified-review' ? ':justified' : ''}`);

test('#3 run level: continue-on-error on the only push E2E step is a P0 candidate', t => {
  const { report } = scan(t, {
    'tests/a.spec.ts': spec,
    '.github/workflows/e2e.yml': workflow('[push, pull_request]', [
      '      - name: Run Playwright',
      '        continue-on-error: true',
      '        run: npx playwright test',
    ]),
  });
  assert.deepEqual(rows(report, 'ci-ignored-e2e-failure'), ['e2e.yml:9:P0']);
  assert.equal(report.findings.find(item => item.variant === 'ci-ignored-e2e-failure').patternId, '#3');
});

test('#3 run level: a later outcome check keeps continue-on-error silent', t => {
  const { report } = scan(t, {
    'tests/a.spec.ts': spec,
    '.github/workflows/e2e.yml': workflow('pull_request', [
      '      - id: e2e',
      '        continue-on-error: true',
      '        run: npx playwright test',
      '      - run: exit 1',
      "        if: steps.e2e.outcome == 'failure'",
    ]),
  });
  assert.deepEqual(rows(report, 'ci-ignored-e2e-failure'), []);
});

test('#3 run level: shell fallbacks after the test command, not after install', t => {
  const { report } = scan(t, {
    'tests/a.spec.ts': spec,
    '.github/workflows/e2e.yml': workflow('pull_request', [
      '      - run: npx playwright install --with-deps || true',
      '      - run: npx playwright test --grep @smoke || true',
      '      - run: |',
      '          npx cypress run || echo "No tests found"',
      '          npx playwright test || (echo failed; exit 1)',
      '          npx playwright test; exit 0',
    ]),
  });
  assert.deepEqual(rows(report, 'ci-ignored-e2e-failure'), ['e2e.yml:9:P2:ci-ignore-not-sole-gate', 'e2e.yml:11:P2:ci-ignore-not-sole-gate']);
});

test('#3 run level: every gating run ignored makes each ignore P0', t => {
  const { report } = scan(t, {
    'tests/a.spec.ts': spec,
    '.github/workflows/e2e.yml': workflow('pull_request', [
      '      - run: npx playwright test || true',
      '      - run: |',
      '          set +e',
      '          npx playwright test --project=firefox; exit 0',
    ]),
  });
  assert.deepEqual(rows(report, 'ci-ignored-e2e-failure'), ['e2e.yml:8:P0', 'e2e.yml:11:P0']);
});

test('#3 run level: a package.json script that ignores the failure, run by CI', t => {
  const { report } = scan(t, {
    'package.json': JSON.stringify({ scripts: { 'test:e2e': 'playwright test || true', e2e: 'npm run test:e2e' } }, null, 2) + '\n',
    'tests/a.spec.ts': spec,
    '.github/workflows/e2e.yml': workflow('push', ['      - run: npm run e2e']),
  });
  assert.deepEqual(rows(report, 'ci-ignored-e2e-failure'), ['package.json:3:P0']);
});

test('#3 run level: conditional, manual and JUSTIFIED ignores', t => {
  const { report } = scan(t, {
    'tests/a.spec.ts': spec,
    '.github/workflows/e2e.yml': workflow('pull_request', [
      '      - run: npx playwright test',
      '      - name: experimental',
      '        continue-on-error: ${{ matrix.experimental }}',
      '        run: npx playwright test --project=webkit',
      '      - name: advisory',
      '        # JUSTIFIED: visual lane is advisory until the baseline lands',
      '        continue-on-error: true',
      '        run: npx playwright test --project=visual',
      '      - run: npx playwright test --grep "$GREP" --pass-with-no-tests',
    ]),
    '.github/workflows/manual.yml': workflow('workflow_dispatch', ['      - run: npx cypress run || true']),
  });
  assert.deepEqual(rows(report, 'ci-ignored-e2e-failure').sort(), ['e2e.yml:10:P2:ci-ignore-not-sole-gate', 'manual.yml:8:P2:ci-ignore-not-sole-gate']);
  assert.deepEqual(rows(report, 'ci-pass-with-no-tests'), ['e2e.yml:16:P2:pass-with-no-tests']);
  assert.deepEqual(report.suppressed.filter(item => item.variant === 'ci-ignored-e2e-failure').map(item => item.line), [14]);
});

test('#3 run level: job-level continue-on-error and the cypress action', t => {
  const { report } = scan(t, {
    'cypress/e2e/a.cy.js': "describe('s', () => { it('t', () => { cy.visit('/'); cy.contains('x'); }); });\n",
    '.github/workflows/e2e.yml': workflow('push', ['      - uses: cypress-io/github-action@v6'], '    continue-on-error: true'),
  });
  assert.deepEqual(rows(report, 'ci-ignored-e2e-failure'), ['e2e.yml:6:P0']);
});

test('#11 run level: a spec pattern whose extension misses the specs', t => {
  const { report } = scan(t, {
    'cypress.config.js': "import { defineConfig } from 'cypress';\nexport default defineConfig({\n  e2e: {\n    specPattern: 'cypress/e2e/**/*.cy.js',\n  },\n});\n",
    'cypress/e2e/a.cy.ts': "describe('s', () => { it('t', () => { cy.visit('/'); cy.contains('x'); }); });\n",
    'cypress/e2e/b.cy.js': "describe('s', () => { it('t', () => { cy.visit('/'); cy.contains('y'); }); });\n",
  });
  assert.deepEqual(rows(report, 'spec-pattern-extension-mismatch'), ['cypress.config.js:4:P2']);
  const finding = report.findings.find(item => item.variant === 'spec-pattern-extension-mismatch');
  assert.equal(finding.patternId, '#11');
  assert.deepEqual(finding.evidence.files, ['cypress/e2e/a.cy.ts']);
});

test('#11 run level: an ignore list that drops existing specs, unless a comment gives the reason', t => {
  const config = comment => `import { defineConfig } from '@playwright/test';\nexport default defineConfig({\n  testDir: 'tests',\n${comment}  testIgnore: ['**/admin/**'],\n  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],\n});\n`;
  const files = { 'tests/a.spec.ts': spec, 'tests/admin/b.spec.ts': spec };
  const bare = scan(t, { 'playwright.config.ts': config(''), ...files }).report;
  assert.deepEqual(rows(bare, 'spec-pattern-ignores-spec'), ['playwright.config.ts:4:P2']);
  const reasoned = scan(t, { 'playwright.config.ts': config('  // admin specs need the staging tenant; run by admin.yml\n'), ...files }).report;
  assert.deepEqual(rows(reasoned, 'spec-pattern-ignores-spec'), []);
});

test('#11 run level: computed selection is unresolved, never a finding', t => {
  const { report } = scan(t, {
    'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nexport default defineConfig({\n  testDir: 'tests',\n  testMatch: process.env.SMOKE ? '**/*.smoke.ts' : '**/*.spec.js',\n});\n",
    'tests/a.spec.ts': spec,
  });
  assert.deepEqual(report.findings.filter(item => item.patternId === '#11'), []);
  assert.deepEqual(report.runLevel.unresolved.map(item => item.field), ['testMatch']);
});

test('#11 run level: a JUSTIFIED marker above the field suppresses the listing', t => {
  const { report } = scan(t, {
    'cypress.config.ts': "import { defineConfig } from 'cypress';\nexport default defineConfig({\n  e2e: {\n    // JUSTIFIED: the TypeScript specs are being ported and run from cypress.ts.config.ts\n    specPattern: 'cypress/e2e/**/*.cy.js',\n  },\n});\n",
    'cypress/e2e/a.cy.ts': "describe('s', () => { it('t', () => { cy.visit('/'); cy.contains('x'); }); });\n",
  });
  assert.deepEqual(rows(report, 'spec-pattern-extension-mismatch'), []);
  assert.deepEqual(report.suppressed.filter(item => item.variant === 'spec-pattern-extension-mismatch').map(item => item.line), [5]);
});

test('#3 run level: an exit code recorded for a later step is a hint, not an ignore', t => {
  const { report } = scan(t, {
    'tests/a.spec.ts': spec,
    '.github/workflows/e2e.yml': workflow('push', ['      - run: npx playwright test || echo "failed=true" >> "$GITHUB_OUTPUT"']),
  });
  assert.deepEqual(rows(report, 'ci-ignored-e2e-failure'), ['e2e.yml:8:P2:ci-ignore-not-sole-gate']);
});
