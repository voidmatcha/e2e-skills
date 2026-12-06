// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prioritizeFindings } from '../src/priority.mjs';

const root = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const cli = path.join(root, 'skills/e2e-reviewer/scripts/scanner/src/cli.mjs');
const fixture = path.join(root, 'scripts/ci/fixtures/codex-smoke/silent.spec.ts');
const run = (...flags) => spawnSync(process.execPath, [cli, '--scan', fixture, '--fail-on', 'none', ...flags],
  { encoding: 'utf8', timeout: 30_000 });

test('default JSON preserves the existing golden fields and binds the source bytes', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const { sourceHashes, ...originalFields } = JSON.parse(result.stdout);
  assert.deepEqual(sourceHashes, [{ file: fixture,
    sha256: createHash('sha256').update(readFileSync(fixture)).digest('hex') }]);
  // Preserve the pre-sourceHashes golden; only the independently checked
  // additive identity field is removed from this compatibility comparison.
  const normalized = `${JSON.stringify(originalFields, null, 2)}\n`.replaceAll(root, '<ROOT>');
  assert.equal(createHash('sha256').update(normalized).digest('hex'),
    'c1f2965296cb303fa35ee60e5c0fed2558a91b4f2df1fc555452bb5b8d0f3320');
});

test('--priority adds only fields, keeps every finding, and orders text by score', () => {
  const plain = run(), scored = run('--priority'), text = run('--priority', '--format', 'text');
  for (const result of [plain, scored, text]) assert.equal(result.status, 0, result.stderr);
  const baseline = JSON.parse(plain.stdout), ranked = JSON.parse(scored.stdout);
  assert.equal(ranked.findings.length, baseline.findings.length);
  assert.deepEqual(ranked.findings.map(({ priority, priorityRank, ...finding }) => finding), baseline.findings);
  assert.deepEqual(ranked.findings.map(finding => finding.priorityRank).sort((a, b) => a - b), [1, 2]);
  for (const finding of ranked.findings) {
    assert.equal(typeof finding.priority, 'number');
    assert.ok(finding.priority >= 0 && finding.priority <= 1);
  }
  const listed = [...text.stdout.matchAll(/: (#[\da-z-]+) \[P[012]\].*priority (\d\.\d{4}) \(rank (\d+)\)/g)];
  assert.deepEqual(listed.map(match => Number(match[3])), [1, 2]);
  assert.deepEqual(listed.map(match => match[1]),
    [...ranked.findings].sort((a, b) => a.priorityRank - b.priorityRank).map(finding => finding.patternId));
});

test('ties use file, line, then original index, without dropping duplicates', () => {
  const file = '/tmp/example.spec.ts';
  const findings = [3, 2, 2].map(line => ({ file, line, patternId: '#4f', severity: 'P0', disposition: 'confirmed' }));
  const output = prioritizeFindings(findings, new Map());
  assert.equal(output.length, findings.length);
  assert.deepEqual(output.map(finding => finding.priorityRank), [3, 1, 2]);
  assert.deepEqual(prioritizeFindings(findings, new Map()), output);
});

test('an ESLint finding uses its own ruleId feature', () => {
  const base = { file: '/tmp/example.spec.ts', line: 1, patternId: '#15', severity: 'P1', disposition: 'confirmed' };
  const scanner = prioritizeFindings([{ ...base, origin: 'ast' }], new Map())[0];
  const eslint = prioritizeFindings([{ ...base, origin: 'eslint', ruleId: 'playwright/missing-playwright-await' }], new Map())[0];
  assert.notEqual(scanner.priority, eslint.priority);
});

test('moving a checkout does not change path features, scores or ranks', () => {
  const scoreAt = root => {
    const findings = ['helpers/actions.ts', 'specs/payment.spec.ts'].map(relative => ({
      file: path.join(root, relative), line: 1, patternId: '#4f', severity: 'P0', disposition: 'confirmed',
    }));
    const sources = new Map(findings.map(finding => [finding.file, Buffer.from('expect(value).toBeTruthy();\n')]));
    return prioritizeFindings(findings, sources, [], { root }).map(({ priority, priorityRank }) => ({ priority, priorityRank }));
  };
  assert.deepEqual(scoreAt('/tmp/auth/support/checkout'), scoreAt('/tmp/plain/checkout'));
});
