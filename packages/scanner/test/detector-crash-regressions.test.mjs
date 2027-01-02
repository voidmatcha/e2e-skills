// SPDX-License-Identifier: Apache-2.0
// A source shape that used to stop the #5a detector with an exception.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createScope } from '../src/scope.mjs';
import { conditionalAssertions } from '../src/conditional-assertions.mjs';

const PW = "import { test, expect } from '@playwright/test';\n";
function run(text) {
  text = PW + text;
  const bytes = Buffer.from(text), filename = '/pinned/case.spec.ts';
  const manifest = { schema: 'node-candidate-inventory-v1', complete: true, errors: [], root: { canonical: '/pinned', kind: 'directory' },
    projectContext: { complete: true, requested: { kind: 'directory' }, scanRoot: '/pinned', projectRoot: '/pinned' },
    candidates: [{ path: filename, identity: { size: String(bytes.length), sha256: createHash('sha256').update(bytes).digest('hex') } }] };
  const scope = createScope({ manifest, sources: new Map([[filename, bytes]]) });
  return conditionalAssertions(bytes, filename, { scope });
}
const inTest = (body, before = '') => `${before}\ntest('t', async ({ page }) => {\n${body}\n});\n`;

test('an omitted argument with a default that is not a literal leaves the gate open', () => {
  const body = "{ if (check) expect(a.status).toBe('Paid'); }", call = inTest('f(await page.title());');
  const inputs = ['a, check = a.paid', 'a, check = off', 'a, check = process.env.X', 'a, check = []', 'a, check = { [a.status]: true }']
    .map(parameters => `const off = false;\nfunction f(${parameters}) ${body}\n${call}`);
  inputs.push(`function f(a, check = a.paid) ${body}\n${call}${inTest('f(await page.title(), !!process.env.CHECK);')}`);
  inputs.push(`function g(a, check) ${body}\nfunction f(a, flags = []) { g(a, flags); }\n${call}`);
  for (const text of inputs)
    assert.ok(run(text).diagnostics.some(item => /omitted argument/.test(item.message)), text);
});
