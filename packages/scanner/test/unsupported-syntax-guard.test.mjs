// SPDX-License-Identifier: Apache-2.0
// Guard for the pinned TypeScript 6 parser: source it cannot parse must leave
// the scan INCOMPLETE with parse-invalid diagnostics for that file, never a
// crash or a silent clean result, while other files are still scanned.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { sourceModel } from '../src/source.mjs';

const cli = new URL('../src/cli.mjs', import.meta.url);
// The Hack-style pipeline operator (a TC39 proposal) is not parsed by the pinned TypeScript 6.0.3.
const PIPELINE_SPEC = "import {test,expect} from '@playwright/test';\n" +
  "test('pipe', async ({page}) => {\n  const v = [1] |> f(%);\n" +
  "  expect(page.locator('x')).toBeTruthy();\n});\n";
const VALID_SPEC = "import {test,expect} from '@playwright/test';\n" +
  "test.only('ok', async ({page}) => {\n  expect(page.locator('x')).toBeTruthy();\n});\n";

test('pinned TypeScript 6 reports the pipeline operator as a syntax error', () => {
  assert.match(ts.version, /^6\./);
  const parsed = sourceModel(Buffer.from(PIPELINE_SPEC), '/guard/pipeline.spec.ts');
  assert.ok(parsed.diagnostics.length > 0);
  assert.ok(parsed.diagnostics.every(item => item.code === 'parse-invalid'));
  assert.ok(parsed.diagnostics.some(item => item.message === 'Expression expected.'));
  assert.deepEqual(sourceModel(Buffer.from(VALID_SPEC), '/guard/valid.spec.ts').diagnostics, []);
});

test('an unparseable spec leaves the scan incomplete while a valid spec is still scanned', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-node-syntax-guard-')));
  try {
    const bad = path.join(root, 'pipeline.spec.ts'), good = path.join(root, 'valid.spec.ts');
    fs.writeFileSync(bad, PIPELINE_SPEC);
    fs.writeFileSync(good, VALID_SPEC);
    for (const failOn of ['p0', 'none']) {
      const result = spawnSync(process.execPath, [fileURLToPath(cli), '--scan', root, '--format', 'json', '--fail-on', failOn],
        { encoding: 'utf8' });
      assert.equal(result.status, 2, result.stderr || result.stdout);
      const report = JSON.parse(result.stdout);
      assert.equal(report.status, 'INCOMPLETE');
      assert.equal(report.execution.complete, false);
      assert.equal(report.coverage.complete, false);
      assert.equal(report.files, 2);
      const parseDiagnostics = report.execution.diagnostics.filter(item => item.code === 'parse-invalid');
      assert.ok(parseDiagnostics.length > 0, result.stdout);
      assert.ok(parseDiagnostics.every(item => item.file === bad), result.stdout);
      assert.ok(report.incompleteSummary.groups.some(group => group.code === 'parse-invalid' &&
        group.topFiles.some(entry => entry.file === bad)), result.stdout);
      // The unparsed file contributes no findings; the valid one is scanned normally.
      assert.ok(!report.findings.some(item => item.file === bad), result.stdout);
      const goodIds = report.findings.filter(item => item.file === good).map(item => item.patternId).sort();
      assert.deepEqual(goodIds, ['#4f', '#7']);
      assert.ok(!report.execution.diagnostics.some(item => item.file === good), result.stdout);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
