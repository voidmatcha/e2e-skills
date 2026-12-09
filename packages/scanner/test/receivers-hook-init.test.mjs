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
    "let screen;test.beforeAll(async({browser})=>{screen=await browser.newPage();});",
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
