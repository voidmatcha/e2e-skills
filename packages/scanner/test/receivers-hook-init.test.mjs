// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { scan, pw } from './recall-harness.mjs';

function inspect(t, body) {
  return scan(t, { 'case.spec.ts': pw + body }).report;
}
const truthy = "expect(screen.getByRole('button')).toBeTruthy();";
const hits = report => report.findings.filter(f => f.patternId === '#4f' && f.disposition === 'confirmed');

test('single unconditional beforeEach initializes a suite Page or Locator', t => {
  for (const [params, value] of [['page', 'page'], ['browser', 'await browser.newPage()'], ['page', "page.locator('main')"]]) {
    const body = `let screen;test.beforeEach(async({${params}})=>{screen=${value};});test('case',async()=>{${truthy}});`;
    assert.equal(hits(inspect(t, body)).length, 1, value);
    assert.equal(hits(inspect(t, `test.describe('suite',()=>{${body}});`)).length, 1, value);
  }
});

test('conditional setup, multiple writes, aliases, dynamic execution and custom fixtures stay unproven', t => {
  const cases = [
    "let screen;test.beforeEach(async({page})=>{if(true){screen=page;}});",
    "let screen;test.beforeEach(async({page})=>{screen=page;});test.beforeEach(()=>{screen=custom;});",
    "let screen;test.beforeEach(async({page})=>{screen=page;});const escape=()=>mutate(screen);",
    "let screen;test.beforeEach(async({page})=>{screen=page;});const alias=screen;",
    "let screen;test.beforeEach(async({page})=>{screen=page;});const escape=()=>patch(screen.__proto__);",
    "let screen;test.beforeEach(async({page})=>{screen=page;screen.getByRole=custom;});",
    "let screen;function patch(p){p.getByRole=()=>false;}test.beforeEach(async({page})=>{screen=page;patch(page);});",
    "let screen;test.beforeEach(async({page})=>{screen=page;});test.beforeEach(async({page})=>{patch(page);});",
    "let screen;test.beforeEach(async({page})=>{screen=page;});test(\'other\',async({page})=>{patch(page);});",
    "let screen;test.beforeEach(async({page})=>{screen=page;eval('screen=custom');});",
    "let screen;test.beforeEach(async({page})=>{return;screen=page;});",
    "let screen;test.beforeAll(async({browser})=>{screen=await browser.newPage();if(screen){}});",
    "let screen;test.beforeAll(async({browser})=>{screen=await browser.newPage();});test.beforeAll(()=>{screen.goto('/');});const run=()=>helper(screen);",
    "let screen;test.beforeAll(async({browser})=>{const context=await browser.newContext();screen=await context.newPage();track(context);});",
    "let screen;test.beforeAll(async({browser})=>{if(skip)return;screen=await browser.newPage();});",
    "let screen;test.beforeEach(async({page})=>{screen=screen;});",
    "let screen;test.use({page:custom});test.beforeEach(async({page})=>{screen=page;});",
  ];
  for (const setup of cases) {
    const report = inspect(t, setup + `test('case',async()=>{${truthy}});`);
    assert.equal(hits(report).length, 0, setup);
    assert.equal(report.status, 'INCOMPLETE', setup);
  }
});

test('hook identity proof is local to the owning suite and executing callback', t => {
  for (const body of [
    `let screen;test.describe('other',()=>{test.beforeEach(async({page})=>{screen=page;});});test('case',async()=>{${truthy}});`,
    `let screen;test.beforeEach(async({page})=>{screen=page;});test('case',async()=>{const later=()=>{${truthy}};later();});`,
    `let screen;test.beforeEach(()=>{${truthy}});test.beforeEach(async({page})=>{screen=page;});`,
    `let screen;test.beforeEach(async({page})=>{screen=page;});test.beforeAll(()=>{${truthy}});`,
    `let screen;test.describe('other',()=>{test.beforeEach(async({page})=>{screen=page;});test('case',async()=>{${truthy}});});`,
  ]) assert.equal(hits(inspect(t, body)).length, 0, body);
});

test('reads after assignment inside the initializing hook are proven, earlier hooks never inherit cache', t => {
  const body = `let screen;
test.beforeEach(()=>{${truthy}});
test.beforeEach(async({page})=>{screen=page;${truthy}});
test('case',async()=>{${truthy}});`;
  const report = inspect(t, body);
  assert.equal(hits(report).length, 2);
  assert.equal(report.status, 'INCOMPLETE');
});

test('a fresh page from one beforeAll is proven for later hooks, nested suites and test.step reads', t => {
  for (const setup of [
    "test.beforeAll(async({browser})=>{screen=await browser.newPage();});",
    "test.beforeAll(async({browser})=>{const context=await browser.newContext();screen=await context.newPage();});",
    "test.beforeAll(async({browser})=>{await setup();screen=await browser.newPage();});",
  ]) {
    const body = `let screen;${setup}test.afterAll(async()=>{await screen?.close();});`;
    for (const reader of [
      `test('case',async()=>{await screen.keyboard.press('A');await expect(screen).toHaveURL('/');${truthy}});`,
      `test.describe('nested',()=>{test('case',async()=>{await test.step('step',async()=>{${truthy}});});});`,
      `test.beforeEach(async()=>{${truthy}});`,
      `test('case',async()=>{await login(screen);await open({ page: screen });new Panel(screen);${truthy}});`,
    ]) assert.equal(hits(inspect(t, body + reader)).length, 1, setup + reader);
  }
  // A later beforeAll of the same suite reads after the assignment; an earlier one does not.
  assert.equal(hits(inspect(t, `let screen;test.beforeAll(async({browser})=>{screen=await browser.newPage();});test.beforeAll(()=>{${truthy}});`)).length, 1);
  assert.equal(hits(inspect(t, `let screen;test.beforeAll(()=>{${truthy}});test.beforeAll(async({browser})=>{screen=await browser.newPage();});`)).length, 0);
  // A beforeEach value is not available to beforeAll or afterAll.
  assert.equal(hits(inspect(t, `let screen;test.beforeEach(async({page})=>{screen=page;});test.afterAll(()=>{${truthy}});`)).length, 0);
});

// A Page-annotated suite let written once in a setup hook from a helper the
// file cannot see (`({ page } = await initPage())`, `page = await open()`)
// proves only the declared type: candidates, never confirmed findings.
const typed = "import type { Page } from '@playwright/test';\nimport { setup } from './setup';\n";
const typedTruthy = "expect(screen.locator('main')).toBeTruthy();";
const typedHits = report => report.findings.filter(f => f.patternId === '#4f');
const mutable = report => report.execution.diagnostics.filter(item => item.code === 'binding-mutable');
function inspectTyped(t, body) {
  return scan(t, { 'case.spec.ts': pw + typed + body, 'setup.ts': 'export async function setup(): Promise<any> { return {}; }\n' }).report;
}

test('a typed suite let set once in a setup hook from a helper proves the declared type only', t => {
  for (const setup of [
    "test.beforeAll(async()=>{;({ screen } = await setup());});",
    "test.beforeEach(async()=>{const ready=true;({ screen, other } = await setup(ready));});",
    "test.beforeAll(async()=>{screen=await setup();});",
    "const { beforeAll, describe } = test;beforeAll(async()=>{;({ screen } = await setup());});",
  ]) {
    const report = inspectTyped(t, `let screen: Page;let other;test.describe('suite',()=>{});${setup}test('case',async()=>{${typedTruthy}});`);
    assert.deepEqual(typedHits(report).map(f => f.disposition), ['candidate'], setup);
    assert.equal(mutable(report).length, 0, setup);
  }
  // Destructured describe/beforeAll aliases of the official test register the suite.
  const aliased = inspectTyped(t, "const { beforeAll, describe } = test;describe('suite',()=>{let screen: Page;" +
    `beforeAll(async()=>{;({ screen } = await setup());});test('case',async()=>{${typedTruthy}});});`);
  assert.deepEqual(typedHits(aliased).map(f => f.disposition), ['candidate']);
  assert.equal(mutable(aliased).length, 0);
});

test('untyped, conditional, repeated, defaulted or foreign-alias setup writes stay unresolved', t => {
  for (const body of [
    "let screen;test.beforeAll(async()=>{;({ screen } = await setup());});",
    "let screen: Page;test.beforeAll(async()=>{if(ready){({ screen } = await setup());}});",
    "let screen: Page;test.beforeAll(async()=>{;({ screen } = await setup());});test.beforeEach(async()=>{screen=await setup();});",
    "let screen: Page;test.beforeAll(async()=>{;({ screen = fallback } = await setup());});",
    "let screen: Page;test.beforeAll(async()=>{;({ screen } = await setup());});const alias=screen;",
    "let screen: Page;test('setup',async()=>{;({ screen } = await setup());});",
    "const custom = { beforeAll: test.beforeAll };const { beforeAll } = custom;let screen: Page;beforeAll(async()=>{;({ screen } = await setup());});",
    "let { beforeAll } = test;let screen: Page;beforeAll(async()=>{;({ screen } = await setup());});",
    "const { describe: beforeAll } = test;let screen: Page;beforeAll(async()=>{;({ screen } = await setup());});",
  ]) {
    const report = inspectTyped(t, body + `test('case',async()=>{${typedTruthy}});`);
    assert.equal(typedHits(report).length, 0, body);
    assert.equal(report.status, 'INCOMPLETE', body);
  }
});
