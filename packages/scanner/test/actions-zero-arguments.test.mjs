// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {actions} from '../src/actions.mjs';
import {createScope} from '../src/scope.mjs';

function run(text, name = 'zero-arguments.spec.ts') {
  const file = '/pinned-project/' + name, bytes = Buffer.from(text);
  const manifest = {
    schema: 'node-candidate-inventory-v1', complete: true, errors: [],
    root: {canonical: '/pinned-project', kind: 'directory'},
    candidates: [{path: file, identity: {
      size: String(bytes.length), sha256: createHash('sha256').update(bytes).digest('hex'),
    }}],
  };
  return actions(bytes, file, {scope: createScope({manifest, sources: new Map([[file, bytes]])})});
}

test('unresolved no-argument action cannot contain a force option', () => {
  const result = run('makeButton().click();');
  assert.deepEqual(result, {findings: [], diagnostics: []});
});

test('POM parameter-property no-argument action needs no receiver proof', () => {
  const result = run(`import {Page} from '@playwright/test';
class LoginPage {
  constructor(private page: Page) {}
  async submit() { await this.page.getByRole('button', {name: 'Submit'}).click(); }
}`);
  assert.deepEqual(result, {findings: [], diagnostics: []});
});

test('unresolved action with literal force stays diagnosed', () => {
  const result = run('makeButton().click({force:true});');
  assert.deepEqual(result.findings, []);
  assert.ok(result.diagnostics.some(item => /unsupported/.test(item.message)));
});

test('proven Playwright literal force remains a confirmed finding beside no-argument action', () => {
  const result = run(`import {test} from '@playwright/test';
test('submit', async ({page}) => {
  makeButton().click();
  await page.getByRole('button').click({force:true});
});`);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.findings.map(item => [item.patternId, item.severity, item.disposition, item.line]),
    [['#5b', 'P1', 'confirmed', 4]]);
});

test('unresolved spread arguments still require receiver proof', () => {
  const result = run('makeButton().click(...options);');
  assert.deepEqual(result.findings, []);
  assert.ok(result.diagnostics.length);
});

test('proven Playwright spread options remain diagnosed', () => {
  const result = run(`import {test} from '@playwright/test';
test('submit', async ({page}) => {
  await page.getByRole('button').click({...options});
});`);
  assert.deepEqual(result.findings, []);
  assert.ok(result.diagnostics.some(item => /spread/.test(item.message)));
});

test('mutated Cypress chain no-argument action cannot contain a force option', () => {
  const result = run("cy.get=custom; cy.get('button').click();", 'zero-arguments.cy.ts');
  assert.deepEqual(result, {findings: [], diagnostics: []});
});

test('mutated Cypress chain with literal force stays diagnosed', () => {
  const result = run("cy.get=custom; cy.get('button').click({force:true});", 'zero-arguments.cy.ts');
  assert.deepEqual(result.findings, []);
  assert.ok(result.diagnostics.length);
});

test('no force slot for a required value or literal selector alone', () => {
  const result = run(`getApp().keyboard.press('Escape');
getPanel().field.fill(value);
getButton().click('text=Go');
getPage().fill('input', 'text');
getButton().click({timeout: 200});`);
  assert.deepEqual(result, {findings: [], diagnostics: []});
});
test('either Page or Locator options and ambiguous shapes need provenance', () => {
  for (const expression of [
    "click(1,2,{force:true})", "click({force:true})", "click('selector',{force:true})", "click(...args)",
    "fill(...args)", "fill('x', dynamic)", "fill('x','y',{force:true})", "click({...props})",
    "click({[key]:true})", "click({force})", "click({get force(){return true;}})",
    "click({__proto__: custom})", "click({force: false, force: true})",
  ]) {
    const r = run('getButton().'+expression+';');
    assert.equal(r.findings.length,0);
    assert.ok(r.diagnostics.length, expression);
  }
});
test('Cypress final options still need checking after positional arguments', () => {
  const r = run("cy.get('button').click(1,2,{force:true});", 'x.cy.ts');
  assert.deepEqual(r.findings.map(x=>x.patternId), ['#5b']);
});

test('arithmetic cannot produce an options object even with an unknown receiver',()=>{
  for(const args of ['box.x+1, box.y-2', 'x*scale, y/2', '(x+1) as number, -y']){
    assert.deepEqual(run('getTarget().click('+args+');'),{findings:[],diagnostics:[]});
  }
  for(const args of ['x+1,opts','x+1, {force:true}', 'x||opts,1', 'x??opts,1',
    '(x,opts),2', 'x?1:opts,2', '...params', 'opts as number,1', 'x+1,y+2,{force:true}']){
    assert.ok(run('getTarget().click('+args+');').diagnostics.length,args);
  }
  const nested=run("import {test} from '@playwright/test';test('t',async({page})=>{getTarget().click(page.click('x',{force:true})+1,y+2);});");
  assert.deepEqual(nested.findings.map(f=>f.patternId),['#5b']);
});
