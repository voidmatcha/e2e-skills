// SPDX-License-Identifier: Apache-2.0
// Shared harness for the recall-*.test.mjs suites: scan files through the real
// CLI; `// TP` lines must carry the P0 pattern and `// FP` lines no P0 at all.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
export function scan(t, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scanner-recall-variants-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries({ 'package.json': '{}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  const result = spawnSync(process.execPath, [cli, '--scan', root, '--format', 'json', '--fail-on', 'none'],
    { encoding: 'utf8', timeout: 60_000 });
  assert.ok([0, 2].includes(result.status), result.stderr);
  const report = JSON.parse(result.stdout);
  return { report, p0: file => report.findings.filter(f => f.severity === 'P0' && path.basename(f.file) === file)
    .map(f => `${f.patternId}:${f.line}`) };
}
export const pw = "import { test, expect } from '@playwright/test';\n";
// Lines of `text` (1-based) that contain `marker`.
const lines = (text, marker) => text.split('\n').flatMap((line, index) => line.includes(marker) ? [index + 1] : []);
export function expectRows(rows, text, pattern) {
  const hits = lines(text, '// TP').map(line => `${pattern}:${line}`);
  for (const hit of hits) assert.ok(rows.includes(hit), `missing ${hit} in ${rows}`);
  for (const line of lines(text, '// FP')) assert.ok(!rows.some(row => row.endsWith(`:${line}`)), `unexpected P0 on line ${line}: ${rows}`);
}

