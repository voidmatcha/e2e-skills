// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { incompleteSummary, publicCause } from '../src/incomplete-summary.mjs';
import { formatLegacyReport } from '../src/compat-report.mjs';
import { summarize } from '../src/report.mjs';
import fs from 'node:fs';
import { ts } from '../src/source.mjs';
import { IMPORT_DIAGNOSTIC_CODES, PROJECT_ESLINT_DIAGNOSTIC_CODES, PROJECT_ESLINT_WORKER_CODES } from '../src/diagnostic-codes.mjs';

test('groups every unresolved location deterministically and caps top files', () => {
  const diagnostics = [
    ...['/root/b.ts', '/root/a.ts', '/root/c.ts', '/root/d.ts', '/root/a.ts'].map(file =>
      ({ detector: 'promises', code: 'provenance-unsupported', file })),
    { detector: 'importSnapshot', code: 'import-missing', file: '/root/b.ts' },
    { detector: 'newDetector', code: 'future-reason' },
  ];
  const result = incompleteSummary(diagnostics);
  assert.equal(result.total, 7);
  assert.equal(result.groups.reduce((total, group) => total + group.count, 0), 7);
  assert.deepEqual(result.groups[0].topFiles, [
    { file: '/root/a.ts', count: 2 }, { file: '/root/b.ts', count: 1 }, { file: '/root/c.ts', count: 1 },
  ]);
  assert.equal(result.groups[0].specificHint, true);
  assert.match(result.groups[0].hint, /not checked/);
  assert.equal(result.groups.at(-1).specificHint, false);
  assert.match(result.groups.at(-1).hint, /No specific remediation is known/);
  assert.deepEqual(incompleteSummary([...diagnostics].reverse()), result);
  assert.deepEqual(incompleteSummary([]), { total: 0, groups: [] });
  assert.deepEqual(publicCause('promises', 'provenance-unsupported'),
    { detector: 'promises', code: 'provenance-unsupported', showFiles: true });
  assert.deepEqual(publicCause('PRIVATE_DETECTOR', 'PRIVATE_REASON'),
    { detector: 'unrecognized-detector', code: 'unrecognized-reason', showFiles: false });
});

test('text summary follows findings, counts hidden groups, and stays below 40 lines', () => {
  const diagnostics = Array.from({ length: 12 }, (_, index) => ({
    detector: `detector${String(index).padStart(2, '0')}`, code: 'new-reason', file: `/root/file${index}.ts`,
  }));
  const incomplete = ['analysis incomplete: fixture'];
  const summary = summarize([], { incomplete, diagnostics });
  const report = {
    schema: 'e2e-skills-node-scan-v1', status: 'INCOMPLETE', compatibility: { contract: 'source-review-v1', status: 'development' },
    review: { required: false, candidates: 0, obligations: [], analysisTasks: [] },
    execution: { complete: false, incomplete, diagnostics, exitCode: summary.exitCode },
    coverage: { complete: false }, failOn: 'p0', counts: summary.counts, findings: [],
  };
  const text = formatLegacyReport(report, { root: '/root' }).text;
  const section = text.slice(text.indexOf('Why incomplete:'), text.indexOf('AST-origin total:'));
  assert.ok(section.split('\n').length <= 40);
  assert.match(section, /Other 5 cause group\(s\): 5 location\(s\)/);
  assert.match(section, /12 unresolved location\(s\)/);
  assert.match(section, /remains unchecked/);
  assert.ok(text.indexOf('Why incomplete:') > text.indexOf('Project ESLint effective rule states:'));
});

test('all analyzer-owned cause labels stay public while unknown and inventory paths stay withheld', () => {
  for (const detector of ['cypressAssignment', 'cypressCallbacks', 'reviewCandidates', 'scope', 'readCandidate', 'analysis']) {
    assert.deepEqual(publicCause(detector, 'shape-unsupported'),
      { detector, code: 'shape-unsupported', showFiles: true });
    assert.deepEqual(publicCause(detector, 'candidate-unavailable'),
      { detector, code: 'candidate-unavailable', showFiles: false });
  }
  assert.deepEqual(publicCause('injected|detector', 'shape-unsupported'),
    { detector: 'unrecognized-detector', code: 'shape-unsupported', showFiles: false });
  assert.deepEqual(publicCause('inventory', 'inventory-unavailable'),
    { detector: 'inventory', code: 'inventory-unavailable', showFiles: false });
});

test('scanner diagnostic emitters expose every reportable code', () => {
  const source = name => fs.readFileSync(new URL(`../src/${name}.mjs`, import.meta.url), 'utf8');
  const emitted = (text, pattern) => [...text.matchAll(pattern)].map(match => match[1]);
  const importSource = source('import-snapshot');
  const importTree = ts.createSourceFile('import-snapshot.mjs', importSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const importCodes = new Set();
  const recordCode = expression => {
    if (ts.isStringLiteral(expression)) { importCodes.add(expression.text); return; }
    if (ts.isConditionalExpression(expression)) {
      recordCode(expression.whenTrue);
      recordCode(expression.whenFalse);
      return;
    }
    assert.fail(`nonliteral import diagnostic at ${importTree.getLineAndCharacterOfPosition(expression.pos).line + 1}`);
  };
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'add') {
      assert.ok(node.arguments.length > 0, 'import diagnostic code is required');
      recordCode(node.arguments[0]);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.getText(importTree) === 'result' && node.expression.name.text === 'push') {
      const value = node.arguments[0];
      assert.ok(ts.isObjectLiteralExpression(value), 'revalidation diagnostic must be an object');
      const code = value.properties.find(property => ts.isPropertyAssignment(property) &&
        property.name.getText(importTree) === 'code');
      if (code) recordCode(code.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(importTree);
  assert.deepEqual([...importCodes].sort(), [...IMPORT_DIAGNOSTIC_CODES].sort());
  const eslintSource = source('project-eslint');
  const eslintCodes = new Set([
    ...emitted(eslintSource, /\bresult\('([^']+)'/g),
    ...emitted(eslintSource, /\bstop\('([^']+)'/g),
    ...emitted(eslintSource, /\bcode:\s*'([^']+)'/g),
    ...emitted(eslintSource, /\b(?:error|failure):\s*'([^']+)'/g),
    ...emitted(source('cli'), /\bcode:\s*'(eslint-[^']+)'/g),
  ]);
  // The declared set also covers the worker's validated diagnostic strings.
  for (const code of eslintCodes) assert.ok(PROJECT_ESLINT_DIAGNOSTIC_CODES.has(code), code);
  for (const code of [...IMPORT_DIAGNOSTIC_CODES, ...PROJECT_ESLINT_DIAGNOSTIC_CODES]) {
    assert.equal(publicCause('importSnapshot', code).code, code);
  }
  assert.equal(PROJECT_ESLINT_WORKER_CODES.has('project-eslint-not-enabled'), false);
  // JUSTIFIED's internal invalid-finding-context becomes analysis-unknown in
  // analysisDiagnostic, so that implementation-only code is deliberately private.
  assert.equal(publicCause('analysis', 'invalid-finding-context').code, 'unrecognized-reason');
  assert.equal(publicCause('inventory', 'inventory-unknown').code, 'inventory-unknown');
  assert.equal(publicCause('projectEslint', 'eslint-scope-incomplete').code, 'eslint-scope-incomplete');
  assert.deepEqual(publicCause('importSnapshot', 'import-parse-invalid'),
    { detector: 'importSnapshot', code: 'import-parse-invalid', showFiles: true });
  assert.deepEqual(publicCause('projectEslint', 'eslint-file-not-linted'),
    { detector: 'projectEslint', code: 'eslint-file-not-linted', showFiles: true });
});

test('known Cypress unresolved assignment retains its detector and file in canonical text', () => {
  const diagnostics = [{ detector: 'cypressAssignment', code: 'shape-unsupported', file: '/root/fixture.cy.js', line: 1 }];
  const incomplete = ['analysis incomplete: assignment shape'];
  const summary = summarize([], { incomplete, diagnostics });
  const report = {
    schema: 'e2e-skills-node-scan-v1', status: 'INCOMPLETE', compatibility: { contract: 'source-review-v1', status: 'development' },
    review: { required: false, candidates: 0, obligations: [], analysisTasks: [] },
    execution: { complete: false, incomplete, diagnostics, exitCode: summary.exitCode },
    coverage: { complete: false }, failOn: 'p0', counts: summary.counts, findings: [],
  };
  const text = formatLegacyReport(report, { root: '/root' }).text;
  assert.match(text, /cypressAssignment\/shape-unsupported: 1/);
  assert.match(text, /fixture\.cy\.js.*: 1/);
  assert.doesNotMatch(text, /unrecognized-detector|File paths withheld/);
});

test('a relative import beyond scope suggests a bounded rescan without exposing more files', () => {
  const diagnostics = [
    { detector: 'importSnapshot', code: 'import-outside-scope', file: '/root/card.spec.ts' },
    { detector: 'assertions', code: 'import-out-of-scope', file: '/root/card.spec.ts' },
  ];
  const result = incompleteSummary(diagnostics);
  assert.equal(result.total, 2);
  for (const group of result.groups) {
    assert.equal(group.specificHint, true);
    assert.match(group.hint, /smallest.*directory.*test.*helper/);
    assert.match(group.hint, /excluded.*manually/);
    assert.match(group.hint, /not checked/);
    assert.doesNotMatch(group.hint, /--trust|--allow-incomplete|card\.spec/);
  }
  assert.equal(publicCause('assertions', 'import-out-of-scope').showFiles, false);
  assert.equal(publicCause('importSnapshot', 'import-outside-scope').showFiles, true);
});

test('missing and forbidden imports do not recommend widening the scan', () => {
  const { groups } = incompleteSummary(['import-missing', 'import-data-path-forbidden'].map(code =>
    ({ detector: 'importSnapshot', code })));
  assert.match(groups.find(group => group.code === 'import-missing').hint, /missing relative/);
  for (const group of groups) assert.doesNotMatch(group.hint, /smallest.*directory/);
});

test('missing imports distinguish sparse checkout recovery from expanding the scan', () => {
  const { groups: [missing] } = incompleteSummary([
    { detector: 'importSnapshot', code: 'import-missing', file: '/root/cart.spec.ts' },
  ]);
  assert.match(missing.hint, /sparse checkout/i);
  assert.match(missing.hint, /same revision/);
  assert.match(missing.hint, /not checked/);
  assert.match(missing.hint, /remaining diagnostics/);
});

test('distinguish Playwright alias inputs from explicit trust for reviewed packages', () => {
  const { groups } = incompleteSummary(['import-unpinned', 'import-missing'].map(code => ({
    code, file: '/root/a.spec.ts', detector: 'domQueries',
  })));
  const hint = groups.find(group => group.code === 'import-unpinned').hint;
  assert.match(hint, /workspace declaration and the runtime entry/);
  assert.match(hint, /For a Playwright path alias/);
  assert.match(hint, /Playwright config.*tsconfig or jsconfig.*mapped source.*same revision/);
  assert.match(hint, /--trust-module only for a reviewed package entry/);
  assert.doesNotMatch(groups.find(group => group.code === 'import-missing').hint, /--trust-module|path alias/);
});
