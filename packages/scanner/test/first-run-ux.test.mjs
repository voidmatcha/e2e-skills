// SPDX-License-Identifier: Apache-2.0
// What a first-time user sees: pattern names, a mistyped path or flag, and a
// directory with no source file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CHECK_NOTES, PATTERN_TITLES, checkNote, patternLabel } from '../src/pattern-titles.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const setup = path.join(here, '../src/setup-cli.mjs');
const cli = path.join(here, '../src/cli.mjs');
const run = (entry, args, cwd) => spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', timeout: 60000, cwd });

function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scanner-first-run-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'tests'));
  fs.mkdirSync(path.join(root, 'empty'));
  fs.writeFileSync(path.join(root, 'tests/a.spec.ts'), [
    "import { test, expect } from '@playwright/test';",
    "test('status', async ({ page }) => {",
    "  expect(page.getByRole('status')).toBeTruthy();",
    '  await page.waitForTimeout(2000);',
    '});', ''].join('\n'));
  return root;
}

test('a sub-ID is labelled with its parent pattern title', () => {
  assert.equal(patternLabel('#4f'), '#4 Vacuous / Retry-Weakening Assertions');
  assert.equal(patternLabel('#4c-4e'), '#4 Vacuous / Retry-Weakening Assertions');
  assert.equal(patternLabel('#10c'), '#10 Flaky Test Patterns');
  assert.equal(patternLabel('#3b'), '#3b Cypress uncaught:exception suppression');
  assert.equal(patternLabel('#7'), '#7 Focused Test Leak');
  assert.equal(patternLabel('#99'), null);
  assert.equal(patternLabel(undefined), null);
  assert.equal(Object.keys(PATTERN_TITLES).length, 24);
});

test('each text group names its pattern and keeps header and hit lines', t => {
  const root = project(t);
  const result = run(setup, ['scan', 'tests', '--format', 'text'], root);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^\[P0\]\[CONFIRMED\] #4f Static finding \(1 hit\)\n {2}Pattern: #4 Vacuous \/ Retry-Weakening Assertions\n {2}Check: #4f [^\n]+\n {2}"a\.spec\.ts":3: #4f$/m);
  assert.match(result.stdout, /^\[P1\]\[CONFIRMED\] #9 Static finding \(1 hit\)\n {2}Pattern: #9 Hard-coded Sleeps\n {2}"a\.spec\.ts":4: #9$/m);
});

test('text groups print confirmed P0 first, then P0 candidates, then P1 and P2', t => {
  const root = project(t);
  fs.writeFileSync(path.join(root, 'tests/b.spec.ts'), [
    "import { test, expect } from '@playwright/test';",
    "test('total', async ({ page }) => {",
    '  await page.waitForTimeout(2000);',
    "  await page.locator('.pay').click().catch(() => {});",
    "  expect(await page.locator('.item').count()).toBeGreaterThanOrEqual(0);",
    '});', ''].join('\n'));
  const result = run(setup, ['scan', 'tests/b.spec.ts', '--format', 'text'], root);
  const headers = result.stdout.split('\n').filter(line => line.startsWith('['));
  assert.deepEqual(headers.map(line => line.split(' ')[0]), ['[P0][CONFIRMED]', '[P0?][LLM-TRIAGE]', '[P1][CONFIRMED]', '[P1?][LLM-TRIAGE]']);
  // The source order differs, so the order above comes from the report.
  const lineOf = id => Number(result.stdout.match(new RegExp(`"b\\.spec\\.ts":(\\d+): ${id}$`, 'm'))[1]);
  assert.ok(lineOf('#9') < lineOf('#3') && lineOf('#3') < lineOf('#4a'));
});

test('a path that does not exist fails fast: no report, the reason and the scan usage, exit 2', t => {
  const root = project(t);
  for (const format of ['text', 'json']) {
    const result = run(setup, ['scan', 'nope/', '--format', format, '--allow-incomplete'], root);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.startsWith('Path not found: "nope/". Nothing was scanned; pass an existing test file or directory.\nUsage: e2e-skills scan PATH '), result.stderr);
    assert.doesNotMatch(result.stderr, /INCOMPLETE|inventory-unavailable/);
  }
  const launcher = spawnSync('/bin/bash', ['-p', path.join(here, '../../../skills/e2e-reviewer/scripts/scan.sh'), 'nope/'], { encoding: 'utf8', timeout: 60000, cwd: root });
  assert.equal(launcher.status, 2);
  assert.equal(launcher.stdout, '');
  assert.match(launcher.stderr, /^Path not found: "nope\/"/);
  const existing = run(setup, ['scan', 'tests', '--format', 'json'], root);
  assert.doesNotMatch(existing.stderr, /Path not found/);
});

test('every Check note names an ID the scanner source can emit', () => {
  const sources = fs.readdirSync(path.join(here, '../src')).filter(name => name.endsWith('.mjs') && name !== 'pattern-titles.mjs')
    .map(name => fs.readFileSync(path.join(here, '../src', name), 'utf8')).join('\n');
  for (const id of Object.keys(CHECK_NOTES)) assert.ok(sources.includes(id), `${id} has a Check note but no scanner source mentions it`);
});

test('the Next line counts distinct lines, not pattern and line pairs', t => {
  const root = project(t);
  fs.writeFileSync(path.join(root, 'tests/mixed.spec.ts'), [
    "import { test, expect } from '@playwright/test';",
    "test('mixed', async ({ page }) => {",
    "  await page.goto('/');",
    "  const banner = page.locator('.banner');",
    '  if (await banner.isVisible()) {',
    "    await page.getByText('x').click().catch(() => {});",
    "    await expect(banner).toHaveText('Hello');",
    '  }',
    '});', ''].join('\n'));
  const json = JSON.parse(run(setup, ['scan', 'tests/mixed.spec.ts', '--format', 'json'], root).stdout);
  const candidates = json.findings.filter(finding => finding.severity === 'P0' && finding.disposition !== 'confirmed');
  const distinct = new Set(candidates.map(finding => `${finding.file}:${finding.line}`)).size;
  assert.ok(candidates.length > distinct, 'fixture must put two patterns on one line');
  const text = run(setup, ['scan', 'tests/mixed.spec.ts', '--format', 'text'], root).stdout;
  assert.match(text, new RegExp(`Confirm or reject ${candidates.length} P0 candidate\\(s\\) on ${distinct} line\\(s\\)`));
});

test('--help anywhere is help; an option value named --help is not', t => {
  const root = project(t);
  for (const args of [['tests', '--help'], ['--format', 'text', '-h'], ['--help', 'tests']]) {
    const result = spawnSync('/bin/bash', ['-p', path.join(here, '../../../skills/e2e-reviewer/scripts/scan.sh'), ...args], { encoding: 'utf8', timeout: 60000, cwd: root });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /unexpected argument/);
    assert.match(result.stdout, /^Usage: e2e-skills scan PATH /);
    assert.doesNotMatch(result.stdout, /--experimental-focused|--bounded-static/);
  }
  const value = run(cli, ['--scan', 'tests', '--format', '--help'], root);
  assert.equal(value.status, 2);
  assert.match(value.stderr, /invalid --format/);
});

test('a directory with no JavaScript or TypeScript file is a missing input in every format (exit 2)', t => {
  const root = project(t);
  fs.writeFileSync(path.join(root, 'empty/notes.md'), '# not a test\n');
  for (const args of [['--format', 'text'], ['--format', 'json'], ['--format', 'text', '--fail-on', 'any'],
    ['--format', 'json', '--fail-on', 'none', '--allow-incomplete']]) {
    const result = run(setup, ['scan', 'empty', ...args], root);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.startsWith('No JavaScript or TypeScript files found under "empty" (node_modules/, dist/, build/ and other output directories are never scanned). Nothing was scanned; pass the directory that holds your Playwright or Cypress tests.\nUsage: e2e-skills scan PATH '), result.stderr);
  }
  // JavaScript only in directories every scan skips is the same missing input.
  fs.mkdirSync(path.join(root, 'built/dist'), { recursive: true });
  fs.mkdirSync(path.join(root, 'built/node_modules/pkg'), { recursive: true });
  fs.writeFileSync(path.join(root, 'built/dist/app.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(root, 'built/node_modules/pkg/index.js'), 'module.exports = 2;\n');
  const output = run(setup, ['scan', 'built', '--format', 'json', '--fail-on', 'any'], root);
  assert.equal(output.status, 2);
  assert.equal(output.stdout, '');
  assert.match(output.stderr, /^No JavaScript or TypeScript files found under "built" \(node_modules\/, dist\//);
  // False-positive guards: a directory with tests still scans, and a missing path keeps its own message.
  const scanned = run(setup, ['scan', 'tests', '--format', 'json'], root);
  assert.equal(scanned.stderr, '');
  assert.equal(JSON.parse(scanned.stdout).files, 1);
  const missing = run(setup, ['scan', 'nope/', '--format', 'json'], root);
  assert.doesNotMatch(missing.stderr, /No JavaScript or TypeScript files/);
});

test('a single file root that is not JavaScript or TypeScript is a missing input (exit 2)', t => {
  const root = project(t);
  fs.writeFileSync(path.join(root, 'notes.md'), 'hello\n');
  for (const args of [['--format', 'text'], ['--format', 'json'], ['--format', 'text', '--allow-incomplete'],
    ['--format', 'json', '--fail-on', 'none', '--allow-incomplete']]) {
    const result = run(setup, ['scan', 'notes.md', ...args], root);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stdout, /COMPLETE/);
    assert.ok(result.stderr.startsWith('No JavaScript or TypeScript files found under "notes.md" (node_modules/, dist/, build/ and other output directories are never scanned). Nothing was scanned; pass the directory that holds your Playwright or Cypress tests.\nUsage: e2e-skills scan PATH '), result.stderr);
  }
  // False-positive guards: a TypeScript spec and a JavaScript spec given as the root still scan.
  fs.writeFileSync(path.join(root, 'tests/b.spec.js'), [
    "const { test, expect } = require('@playwright/test');",
    "test('status', async ({ page }) => {",
    "  await expect(page.getByRole('status')).toBeVisible();",
    '});', ''].join('\n'));
  for (const file of ['tests/a.spec.ts', 'tests/b.spec.js']) {
    const scanned = run(setup, ['scan', file, '--format', 'json', '--fail-on', 'none'], root);
    assert.doesNotMatch(scanned.stderr, /No JavaScript or TypeScript files/, file);
    assert.equal(JSON.parse(scanned.stdout).files, 1, file);
  }
});

test('scan argument mistakes get the scan usage, not the development-mode help', t => {
  const root = project(t);
  for (const [args, message] of [
    [['scan'], 'missing PATH: pass one test file or directory to scan'],
    [['scan', '--format', 'text'], 'missing PATH: pass one test file or directory to scan'],
    [['scan', 'tests', '--fromat', 'text'], 'unexpected argument: --fromat'],
    [['scan', 'tests', '--format', 'html'], 'invalid --format: use json or text'],
  ]) {
    const result = run(setup, args, root);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.startsWith(`${message}\nUsage: e2e-skills scan PATH `), result.stderr);
    assert.doesNotMatch(result.stderr, /--experimental-focused/);
    assert.ok(result.stderr.split('\n').length <= 7);
  }
  // Without the scan contract, the entry point keeps its full mode help.
  const direct = run(cli, ['tests'], root);
  assert.equal(direct.status, 2);
  assert.match(direct.stderr, /^require an explicit scan mode and one source path\nUsage: e2e-skills-scan --experimental-focused/);
  // An explicit mode passed through the unified command is kept.
  const bounded = run(setup, ['scan', '--bounded-static', 'tests', '--format', 'text'], root);
  assert.match(bounded.stdout, /^Summary \[PARTIAL COVERAGE\]:/m);
});

test('a lettered sub-ID group says what the check looks at', t => {
  assert.equal(checkNote('#4f'), 'truthiness assertion on a Locator or element object, which always exists');
  assert.equal(checkNote('#7'), null);
  assert.equal(checkNote('toString'), null);
  // Every note belongs to a sub-ID of a known pattern and is one short line.
  for (const [id, note] of Object.entries(CHECK_NOTES)) {
    assert.ok(patternLabel(id), id);
    assert.match(note, /^[^\n]{10,90}$/, id);
  }
  const root = project(t);
  const result = run(setup, ['scan', 'tests', '--format', 'text'], root);
  assert.match(result.stdout, /^\[P0\]\[CONFIRMED\] #4f Static finding \(1 hit\)\n {2}Pattern: #4 [^\n]+\n {2}Check: #4f truthiness assertion [^\n]+\n {2}"a\.spec\.ts":3: #4f$/m);
  // #9 has no letter: the pattern title is the whole description.
  assert.match(result.stdout, /^\[P1\]\[CONFIRMED\] #9 Static finding \(1 hit\)\n {2}Pattern: #9 Hard-coded Sleeps\n {2}"a\.spec\.ts":4: #9$/m);
});

test('two detections on one line print once and the Next line counts lines', t => {
  const root = project(t);
  fs.writeFileSync(path.join(root, 'tests/gate.spec.ts'), [
    "import { test, expect } from '@playwright/test';",
    "test('banner', async ({ page }) => {",
    "  await page.goto('/');",
    "  await expect(page.getByRole('heading')).toBeVisible();",
    "  const banner = page.locator('.banner');",
    '  if (await banner.isVisible()) {',
    "    await expect(banner).toHaveText('Hello');",
    '  }',
    '});', ''].join('\n'));
  const json = JSON.parse(run(setup, ['scan', 'tests/gate.spec.ts', '--format', 'json'], root).stdout);
  const gates = json.findings.filter(finding => finding.patternId === '#5a');
  // The canonical report keeps both detections; only the default text view folds them.
  assert.deepEqual(gates.map(finding => [finding.line, finding.variant]), [[6, 'inline-visibility-condition'], [6, 'conditional-assertion']]);
  assert.equal(json.counts.p0Candidate, 2);
  const text = run(setup, ['scan', 'tests/gate.spec.ts', '--format', 'text'], root).stdout;
  assert.equal(text.match(/^ {2}"gate\.spec\.ts":6: #5a$/gm).length, 1);
  assert.match(text, /^\[P0\?\]\[LLM-TRIAGE\] #5a Static candidate \(2 hits\)$/m);
  assert.match(text, /^ {2}"gate\.spec\.ts":6: #5a\n {4}2 detections on this line, counted as 2 hits; review it once\.$/m);
  assert.match(text, /^ {2}- Confirm or reject 2 P0 candidate\(s\) on 1 line\(s\) \(\[P0\?\]\[LLM-TRIAGE\] below\)/m);
  assert.match(text, /^Status: COMPLETE; confirmed P0: 0, P0 candidates: 2, unresolved locations: 0\.$/m);
  // The report file is the full artifact: one line per hit.
  const target = path.join(root, 'full.txt');
  run(setup, ['scan', 'tests/gate.spec.ts', '--format', 'text', '--report-file', target], root);
  assert.equal(fs.readFileSync(target, 'utf8').match(/^ {2}"gate\.spec\.ts":6: #5a$/gm).length, 2);
  // --priority folds the same pair at its best rank and names both ranks; --verbose keeps one row per hit.
  const ranked = run(setup, ['scan', 'tests/gate.spec.ts', '--format', 'text', '--priority'], root).stdout;
  assert.equal(ranked.match(/^ {2}"gate\.spec\.ts":6: #5a \[P0\]\[candidate\] priority \d\.\d{4} \(rank \d+\)$/gm).length, 1);
  assert.match(ranked, /\(rank (\d+)\)\n {4}2 detections on this line \(ranks \1, \d+\), counted as 2 hits; review it once\.$/m);
  const everyRow = run(setup, ['scan', 'tests/gate.spec.ts', '--format', 'text', '--priority', '--verbose'], root).stdout;
  assert.equal(everyRow.match(/^ {2}"gate\.spec\.ts":6: #5a \[P0\]\[candidate\] priority/gm).length, 2);
  assert.doesNotMatch(everyRow, /detections on this line/);
});
