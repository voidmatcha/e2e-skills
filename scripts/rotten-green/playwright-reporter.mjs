// SPDX-License-Identifier: Apache-2.0
// Opt-in Playwright reporter for rotten-green evidence (Delplanque et al., ICSE 2019).
//
// It records, per test result, every located `expect` step (including
// `expect.soft`, `expect.poll` and `toPass`), every located `pw:api` and
// `test.step` step, with file:line:column and pass/fail, plus the test status.
// Locations are Playwright's own: the first user frame, so assertions inside
// helper and page-object files are attributed to those files.
//
// Usage (in addition to the project's own reporters):
//   E2E_ROTTEN_GREEN_OUTPUT=steps.json npx playwright test \
//     --reporter=line,/abs/path/scripts/rotten-green/playwright-reporter.mjs
// or in playwright.config: reporter: [['line'], ['/abs/.../playwright-reporter.mjs', { outputFile: 'steps.json' }]]
//
// The reporter never changes test behavior and never reads project secrets.
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = 'e2e-skills-rotten-green-playwright-v1';
const RECORDED = new Set(['expect', 'pw:api', 'test.step']);
// Inner attempts of these retrying assertions may fail while the outer
// assertion still passes; they are not swallowed failures.
const RETRYING = /^Expect "(?:toPass|poll\b)/;

export default class RottenGreenReporter {
  constructor(options = {}) {
    this.outputFile = options.outputFile || process.env.E2E_ROTTEN_GREEN_OUTPUT || 'rotten-green-steps.json';
    this.results = [];
    this.globalErrors = 0;
  }

  // Errors outside any test (global setup/teardown, worker teardown, config/load errors).
  onError() {
    this.globalErrors++;
  }

  printsToStdio() {
    return false;
  }

  onBegin(config) {
    this.rootDir = config.rootDir;
    this.version = config.version;
    this.outputFile = path.resolve(config.rootDir ?? process.cwd(), this.outputFile);
  }

  onTestEnd(test, result) {
    const steps = [];
    const visit = (step, insideRetry) => {
      const retrying = insideRetry || (step.category === 'expect' && RETRYING.test(step.title));
      if (RECORDED.has(step.category) && step.location) {
        steps.push({
          category: step.category,
          title: step.title,
          file: step.location.file,
          line: step.location.line,
          column: step.location.column,
          error: Boolean(step.error),
          insideRetry: Boolean(insideRetry),
        });
      }
      for (const child of step.steps ?? []) visit(child, retrying);
    };
    for (const step of result.steps ?? []) visit(step, false);
    this.results.push({
      id: test.id,
      title: test.titlePath().filter(Boolean).join(' > '),
      project: test.parent?.project()?.name ?? '',
      file: test.location.file,
      line: test.location.line,
      column: test.location.column,
      retry: result.retry,
      status: result.status,
      expectedStatus: test.expectedStatus,
      steps,
    });
  }

  onEnd(result) {
    const report = {
      schema: SCHEMA,
      playwrightVersion: this.version ?? null,
      rootDir: this.rootDir ?? null,
      runStatus: result.status,
      globalErrors: this.globalErrors,
      tests: this.results,
    };
    fs.mkdirSync(path.dirname(this.outputFile), { recursive: true });
    fs.writeFileSync(this.outputFile, JSON.stringify(report, null, 1) + '\n');
  }
}
