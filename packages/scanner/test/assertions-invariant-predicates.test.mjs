// SPDX-License-Identifier: Apache-2.0
// #4a confirmed invariant predicates: an always-truthy `||` subject and a
// proven Locator count compared against a bound no count can violate.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { assertions } from '../src/assertions.mjs';
import { inventory } from '../src/inventory.mjs';
import { createScope } from '../src/scope.mjs';

function run(text, additional = {}, name = 'example.spec.ts') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-node-invariants-')));
  const filename = path.join(root, name);
  for (const [entryName, content] of Object.entries({ [name]: text, ...additional })) {
    fs.writeFileSync(path.join(root, entryName), content);
  }
  const manifest = inventory(root);
  assert.equal(manifest.complete, true, JSON.stringify(manifest.errors));
  const sources = new Map(manifest.candidates.map(item => [item.path, fs.readFileSync(item.path)]));
  const scope = createScope({ manifest, sources });
  return assertions(sources.get(filename), filename, { scope });
}

const header = "import {test, expect} from '@playwright/test';\n";
const body = text => header + `test('x',async({page})=>{\n${text}\n});\n`;
const rows = result => result.findings.filter(f => f.patternId === '#4a')
  .map(f => [f.patternId, f.severity, f.disposition, f.line]);

test('#4a confirms an always-truthy || subject under truthiness matchers', () => {
  const result = run(body([
    "const isVisible = await page.getByText('a').isVisible();",
    'expect(isVisible || true).toBeTruthy(); // Always pass for now',
    'expect(isVisible || true).toBe(true);',
    'expect(isVisible || 1).toBeDefined();',
    "expect(isVisible || 'yes').toBeTruthy();",
    'expect(true || isVisible).toBeTruthy();',
    'expect.soft(isVisible || true).toBeTruthy();',
    'expect(isVisible ?? false).toBeDefined();',
  ].join('\n')));
  assert.deepEqual(rows(result), [4, 5, 6, 7, 8, 9, 10].map(line => ['#4a', 'P0', 'confirmed', line]));
});

test('#4a confirms defined nullish fallbacks independently of their truthiness', () => {
  const result = run(body([
    "const value = await page.locator('.result').getAttribute('data-value');",
    'expect(value ?? false).toBeDefined();',
    'expect(value ?? 0).toBeDefined();',
    "expect(value ?? '').toBeDefined();",
    'expect(value ?? ``).toBeDefined();',
    'expect(value ?? null).toBeDefined();',
    'expect.soft(value ?? false).toBeDefined();',
    'expect((value ?? (0))).toBeDefined();',
  ].join('\n')));
  assert.deepEqual(rows(result), [4, 5, 6, 7, 8, 9, 10].map(line => ['#4a', 'P0', 'confirmed', line]));
});

test('#4a nullish definedness leaves unknown values, changed matchers and modifiers alone', () => {
  const result = run(body([
    "const value = await page.locator('.result').getAttribute('data-value');",
    'const fallback = value;',
    'expect(value ?? undefined).toBeDefined();',
    'expect(value ?? void 0).toBeDefined();',
    'expect(value ?? fallback).toBeDefined();',
    'expect(value ?? (() => fallback)()).toBeDefined();',
    'expect(value ?? false).toBeTruthy();',
    'expect(value ?? 0).toBeTruthy();',
    'expect(value ?? null).toBeTruthy();',
    'expect(value ?? false).not.toBeDefined();',
    'expect(Promise.resolve(value ?? false)).resolves.toBeDefined();',
    "expect(value ?? false)['toBeDefined']();",
    'expect(value ?? -1).toBeDefined();',
    'expect(value ?? -0).toBeDefined();',
    'expect(value ?? +0).toBeDefined();',
  ].join('\n')));
  // Signed numeric syntax is outside this direct-literal proof slice.
  assert.deepEqual(rows(result), []);
});

test('#4a nullish definedness requires a proven Playwright expect binding', () => {
  const shadowed = run(body('const value = undefined;\n' +
    '{ const expect = value => ({ toBeDefined() {} }); expect(value ?? false).toBeDefined(); }'));
  assert.deepEqual(rows(shadowed), []);
  const unit = run("import {test, expect} from 'vitest';\n" +
    "test('x', () => { const value = undefined; expect(value ?? false).toBeDefined(); });\n");
  assert.deepEqual(rows(unit), []);
});

test('#4a always-truthy guards: non-literal operand, other matchers, nesting, falsy literals', () => {
  const result = run(body([
    "const a = await page.getByText('a').isVisible();",
    "const b = await page.getByText('b').isVisible();",
    'expect(a || b).toBeTruthy();',
    'expect(a || true).toBe(false);',
    'expect(`${a || true}`).toBeTruthy();',
    'expect(() => a || true).toBeTruthy();',
    "expect(a || '').toBeTruthy();",
    'expect(a || 0).toBeTruthy();',
    'expect(a ?? true).toBeTruthy();',
    'expect(a || true).not.toBeTruthy();',
    'expect(a && true).toBeTruthy();',
  ].join('\n')));
  assert.deepEqual(rows(result), []);
});

test('#4a always-truthy needs Playwright expect provenance', () => {
  const unproven = run("import {test} from '@playwright/test';\nimport {check} from 'assertion-kit';\n" +
    "test('x',async({page})=>{\nconst a = await page.getByText('a').isVisible();\ncheck(a || true).toBeTruthy();\n});\n");
  assert.deepEqual(rows(unproven), []);
  const unit = run("import {test, expect} from 'vitest';\ntest('x',()=>{\nconst a = Math.random() > 1;\nexpect(a || true).toBeTruthy();\n});\n");
  assert.deepEqual(rows(unit), []);
});

test('#4a confirms count >= 0 and > -1 on a proven Locator', () => {
  const result = run(body([
    "const items = page.locator('.row');",
    'expect(await items.count()).toBeGreaterThanOrEqual(0);',
    'const n = await items.count();',
    'expect(n).toBeGreaterThanOrEqual(0);',
    "expect(await page.getByRole('row').count()).toBeGreaterThan(-1);",
    'expect(n).toBeGreaterThan(-1);',
  ].join('\n')));
  assert.deepEqual(rows(result), [4, 6, 7, 8].map(line => ['#4a', 'P0', 'confirmed', line]));
});

test('#4a count guards: >= 1, .not, arithmetic and user objects stay unconfirmed', () => {
  const result = run(body([
    "const items = page.locator('.row');",
    'expect(await items.count()).toBeGreaterThanOrEqual(1);',
    'expect(await items.count()).not.toBeGreaterThanOrEqual(0);',
    'expect((await items.count()) + 1).toBeGreaterThanOrEqual(0);',
    'const store = { count: async () => 3 };',
    'expect(await store.count()).toBeGreaterThanOrEqual(0);',
    'expect(await store.count()).toBeGreaterThan(-1);',
    'let m = await items.count();',
    'm = m - 2;',
    'expect(m).toBeGreaterThanOrEqual(0);',
  ].join('\n')));
  // Unproven >= 0 shapes stay the existing #4a candidate; > -1 on a user
  // object is not a candidate surface at all.
  assert.deepEqual(rows(result), [[ '#4a', 'P0', 'candidate', 5 ], [ '#4a', 'P0', 'candidate', 6 ],
    [ '#4a', 'P0', 'candidate', 8 ], [ '#4a', 'P0', 'candidate', 12 ]]);
});

test('#4a count const declared in another function stays a candidate', () => {
  const result = run(header + "let shared;\ntest.beforeEach(async({page})=>{\nconst c = await page.locator('.row').count();\nshared = c;\n});\n" +
    "test('x',async({page})=>{\nconst c = await page.locator('.row').count();\nconst check = () => expect(c).toBeGreaterThanOrEqual(0);\ncheck();\n});\n");
  assert.deepEqual(rows(result), [['#4a', 'P0', 'candidate', 9]]);
});


test('nested OR fallbacks retain invariant truthiness through grouping and either operand', () => {
  const result = run(body([
    'expect((value || true) || fallback).toBeTruthy();',
    'expect(value || (fallback || "present")).toBeTruthy();',
    'expect.soft((value || 1) || fallback).toBeDefined();',
    'expect(((value || false) || fallback) || (other || true)).toBeTruthy();',
  ].join('\n')));
  assert.deepEqual(result.findings.filter(f => f.patternId === '#4a')
    .map(f => [f.line, f.severity, f.disposition]),
    [3, 4, 5, 6].map(line => [line, 'P0', 'confirmed']));
  assert.deepEqual(result.diagnostics, []);
});

test('nested OR proof excludes falsy leaves, intervening AND, negation and strict boolean mismatches', () => {
  const result = run(body([
    'expect((value || false) || fallback).toBeTruthy();',
    'expect((value || true) && fallback).toBeTruthy();',
    'expect(value || ((fallback || true) && other)).toBeTruthy();',
    'expect((value || true) || fallback).not.toBeTruthy();',
    'expect((value || "present") || fallback).toBe(true);',
    'expect((value || true) || fallback).toBe(false);',
    'function local(expect) { expect((value || true) || fallback).toBeTruthy(); }',
  ].join('\n')));
  assert.deepEqual(result.findings.filter(f => f.patternId === '#4a'), []);
});


test('nested OR proof respects imported expect identity and its recursion budget', () => {
  const foreign = run("import {test, expect} from 'vitest';\n" +
    "test('x', () => { expect((value || true) || fallback).toBeTruthy(); });");
  assert.deepEqual(rows(foreign), []);
  const mutated = run(body('expect = replacement;\nexpect((value || true) || fallback).toBeTruthy();'));
  assert.deepEqual(rows(mutated), []);
  assert.ok(mutated.diagnostics.length);
  let deep = 'true';
  for (let i = 0; i < 24; i++) deep = `(${deep} || fallback)`;
  assert.deepEqual(rows(run(body(`expect(${deep}).toBeTruthy();`))), []);
});

test('Playwright nested OR proof does not expand Cypress Chai candidate semantics', () => {
  const result = run([
    "it('x', () => { cy.visit('/');",
    'expect(value || true).to.be.true;',
    'expect((value || true) || fallback).to.be.true;',
    'expect((value || "present") || fallback).to.equal(true);',
    'expect((value || true) || fallback).to.be.ok;',
    '});',
  ].join('\n'), {}, 'example.cy.ts');
  assert.deepEqual(rows(result), [['#4a', 'P0', 'candidate', 2]]);
});

test('#4a retains a literal subject whose Playwright assertion always passes as a candidate', () => {
  const lines = [
    'expect(true).toBe(true);',
    'expect(true).toBeTruthy();',
    'expect(1).toBeTruthy();',
    'expect(1).toBe(1);',
    "expect('saved').toEqual('saved');",
    'expect(false).toBeFalsy();',
    'expect(null).toBeNull();',
    'expect(false).toBeDefined();',
    'expect(true).toStrictEqual(true);',
    'expect(true).not.toBe(false);',
    'expect(true).not.toBeNull();',
    'expect.soft(true).toBe(true);',
    "expect(true, 'placeholder').toBe(true);",
  ];
  const result = run(body(lines.join('\n')));
  assert.deepEqual(rows(result), lines.map((_, index) => ['#4a', 'P0', 'candidate', index + 3]));
  assert.deepEqual(result.diagnostics, []);
});

test('#4a leaves literal assertions that fail, variable subjects and foreign expects alone', () => {
  const result = run(body([
    'expect(true).toBe(false);',
    'expect(false).toBe(true);',
    'expect(false).toBeTruthy();',
    'expect(0).toBeTruthy();',
    'expect(1).toBe(2);',
    'expect(1).not.toBe(1);',
    'expect(null).not.toBeNull();',
    "expect('saved').toHaveLength(5);",
    'const saved = await page.getByText("Saved").isVisible();',
    'expect(saved).toBe(true);',
    'await expect(page).toHaveURL("/done");',
  ].join('\n')));
  assert.deepEqual(rows(result), []);
  const foreign = run("import {test, expect} from 'vitest';\ntest('x',()=>{\nexpect(true).toBe(true);\n});\n");
  assert.deepEqual(rows(foreign), []);
});
