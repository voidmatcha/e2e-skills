// SPDX-License-Identifier: Apache-2.0
// #3: a test's own `throw` (the hand-written failure) inside a try whose catch
// only logs or does nothing can never fail the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { catchHandlers } from '../src/catch-handlers.mjs';
import { inventory } from '../src/inventory.mjs';
import { createScope } from '../src/scope.mjs';

function run(body, head = "import { test, expect } from '@playwright/test';\nimport fs from 'node:fs';\n") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-node-3-throw-')));
  const filename = path.join(root, 'a.spec.ts');
  fs.writeFileSync(filename, head + body.join('\n') + '\n');
  const manifest = inventory(root);
  const sources = new Map(manifest.candidates.map(item => [item.path, fs.readFileSync(item.path)]));
  return catchHandlers(sources.get(filename), filename, { scope: createScope({ manifest, sources }) }).findings
    .filter(item => item.variant === 'try-swallows-throw').map(item => [item.line, item.patternId, item.severity, item.disposition]);
}

test('a throw swallowed by its own catch is a #3 P0 candidate', () => {
  assert.deepEqual(run([
    "test('deletes a note', async ({ page }) => {",                                       // 3
    '  try {',
    "    await fs.promises.stat('note.md');",
    "    throw 'Should not get here: file should be gone.';",
    '  }',
    '  catch (e) {',                                                                      // 8
    '    // Expect this',
    '  }',
    '});',
    "test('rejects a token', async ({ request }) => {",                                   // 12
    '  try {',
    "    const res = await request.get('/me');",
    "    if (res.status() !== 401) throw new Error('still valid');",
    "  } catch (error) { console.warn('skipped', error); }",                              // 16
    '});',
  ]), [[8, '#3', 'P0', 'candidate'], [16, '#3', 'P0', 'candidate']]);
});

test('a throw that can still fail the test, or drives a retry, is silent', () => {
  assert.deepEqual(run([
    "test('guards', async ({ request }) => {",
    "  try { await request.get('/a'); throw new Error('no'); } catch (e) { throw e; }",
    '  let gone = false;',
    "  try { await request.get('/b'); throw new Error('no'); } catch { gone = true; }",
    '  expect(gone).toBe(true);',
    "  try { await request.get('/c'); throw new Error('no'); } catch (e) { expect(String(e)).toContain('404'); }",
    '  for (let i = 0; i < 3; i++) {',
    "    try { const r = await request.get('/d'); if (!r.ok()) throw new Error('retry'); break; } catch (e) { console.log(e); }",
    '  }',
    "  try { [1].map(() => { throw new Error('callback'); }); } catch (e) { console.log(e); }",
    '});',
    "async function load() { try { throw new Error('x'); } catch (e) { console.log(e); } }", // not in a test
  ]), []);
});
