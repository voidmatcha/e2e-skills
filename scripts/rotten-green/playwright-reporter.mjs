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
// The reporter reads only named source files to record observed byte identities.
// These snapshots do not attest loaded modules or transitive dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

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
    this.sourceStates = new WeakMap();
    this.retainedSources = [];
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
    this.partialFile = `${this.outputFile}.partial.jsonl`;
    fs.mkdirSync(path.dirname(this.outputFile), { recursive: true });
    fs.rmSync(this.outputFile, { force: true });
    fs.writeFileSync(this.partialFile, JSON.stringify({ schema: `${SCHEMA}-partial`, begin: true, rootDir: this.rootDir ?? null }) + '\n');
  }

  sourceFile(file) {
    if (typeof file !== 'string' || !/\.[cm]?[jt]sx?$/.test(file)) throw new Error('not a supported source file');
    const canonical = fs.realpathSync(file);
    if (!/\.[cm]?[jt]sx?$/.test(canonical) || !fs.statSync(canonical).isFile()) throw new Error('not a regular source file');
    return canonical;
  }

  observe(state, file) {
    try {
      const canonical = this.sourceFile(file);
      if (!state.files.has(canonical)) state.files.set(canonical, createHash('sha256').update(fs.readFileSync(canonical)).digest('hex'));
    } catch {
      state.errors.set(path.resolve(file), 'source identity unavailable');
    }
  }

  verify(state, record = null) {
    for (const [file, hash] of state.files) {
      try {
        if (this.sourceFile(file) !== file || createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== hash)
          state.errors.set(file, 'source changed during execution');
      } catch { state.errors.set(file, 'source identity unavailable at completion'); }
    }
    if (record) {
      record.sourceHashes = [...state.files].filter(([file]) => !state.errors.has(file)).map(([file, sha256]) => ({ file, sha256 }));
      record.sourceHashErrors = [...state.errors].map(([file, reason]) => ({ file, reason }));
    }
  }

  onTestBegin(test, result) {
    const state = { files: new Map(), errors: new Map() };
    this.sourceStates.set(result, state);
    this.observe(state, test.location.file);
    const candidate = process.env.E2E_ROTTEN_GREEN_SOURCE_FILE;
    if (candidate) {
      try {
        const file = this.sourceFile(candidate);
        const root = fs.realpathSync(process.env.E2E_ROTTEN_GREEN_SOURCE_ROOT || this.rootDir);
        if (!file.startsWith(root + path.sep)) throw new Error('outside the explicitly owned source root');
        this.observe(state, file);
      } catch { state.errors.set(path.resolve(candidate), 'explicit candidate source is unsupported or outside its owned root'); }
    }
  }

  onStepBegin(test, result, step) {
    const state = this.sourceStates.get(result);
    if (state && RECORDED.has(step.category) && step.location) this.observe(state, step.location.file);
  }

  onTestEnd(test, result) {
    const state = this.sourceStates.get(result) ?? { files: new Map(), errors: new Map([[path.resolve(test.location.file), 'test begin source identity missing']]) };
    const steps = [];
    const visit = (step, insideRetry) => {
      const retrying = insideRetry || (step.category === 'expect' && RETRYING.test(step.title));
      if (RECORDED.has(step.category) && step.location) {
        try {
          const file = this.sourceFile(step.location.file);
          if (!state.files.has(file)) state.errors.set(file, 'step begin source identity missing');
        } catch { state.errors.set(path.resolve(step.location.file), 'step source identity unavailable'); }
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
    const record = {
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
    };
    this.verify(state, record);
    this.retainedSources.push({ state, record });
    this.results.push(record);
    if (this.partialFile) fs.appendFileSync(this.partialFile, JSON.stringify({ test: record }) + '\n');
  }

  onEnd(result) {
    for (const { state, record } of this.retainedSources) this.verify(state, record);
    const report = {
      schema: SCHEMA,
      playwrightVersion: this.version ?? null,
      rootDir: this.rootDir ?? null,
      runStatus: result.status,
      globalErrors: this.globalErrors,
      tests: this.results,
    };
    fs.mkdirSync(path.dirname(this.outputFile), { recursive: true });
    const tmp = `${this.outputFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(report, null, 1) + '\n');
    fs.renameSync(tmp, this.outputFile);
    if (this.partialFile) fs.rmSync(this.partialFile, { force: true });
  }
}
