// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createScope} from '../src/scope.mjs';
import {actions} from '../src/actions.mjs';
import {analysisDiagnostic} from '../src/diagnostics.mjs';
function run(text,name='example.spec.ts') {
  const file='/pinned-project/'+name, bytes=Buffer.from(text);
  const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],root:{canonical:'/pinned-project',kind:'directory'},candidates:[{path:file,identity:{size:String(bytes.length),sha256:createHash('sha256').update(bytes).digest('hex')}}]};
  return actions(bytes,file,{scope:createScope({manifest,sources:new Map([[file,bytes]])})});
}
const header="import {test} from '@playwright/test';\ntest('x',async({page})=>{\n";
test('Playwright locator/page actions use exact option positions and force-property locations',()=>{
  const result=run(header+"await page.getByRole('button').click({force:true});\nawait page.locator('input').fill('text',{\n 'force': true\n});\nawait page.click('button',{force:true});\nawait page.locator('input').fill({force:true});\nawait page.locator('button').click({force:false});\n});");
  assert.deepEqual(result.findings.map(item=>[item.patternId,item.severity,item.disposition,item.line]),[['#5b','P1','confirmed',3],['#5b','P1','confirmed',5],['#5b','P1','confirmed',7]]);
  assert.deepEqual(result.diagnostics,[]);
});
test('unaliased Cypress cy chains require shared framework and unshadowed root',()=>{
  const result=run("cy.get('button').click({force:true});\ncy.get('input').type('text',{force:true});\ncy.get('button').click(10,20,{force:true});\ncy.get('input').type('text');\nfunction local(cy){cy.get('button').click({force:true});}\n",'example.cy.ts');
  assert.deepEqual(result.findings.map(item=>item.line),[1,2,3]);
  assert.equal(run("const cy=custom;cy.get('button').click({force:true});",'example.cy.ts').findings.length,0);
});
test('strings, nonactions, custom receivers, foreign tests and lexical page shadows do not become findings',()=>{
  for (const text of ["const text='page.click({force:true})';\n", "const custom={click(){}};custom.click({force:true});\n", "fs.rm({force:true});\n", "function local(page){page.locator('x').click({force:true});}\n"]) {
    assert.equal(run(header+text+'});').findings.length,0,text);
  }
  assert.equal(run("import {test} from 'vitest';test('unit',async({page})=>{page.locator('x').click({force:true});});").findings.length,0);
});
test('spread, duplicate, dynamic and aliased options remain diagnosed without findings',()=>{
  for(const options of ["{force:true,...other}","{...other,force:true}","{force:true,force:false}","{force:setting}",'options']) {
    const result=run(header+`await page.locator('button').click(${options});\n});`);
    assert.deepEqual(result.findings,[],options);
    assert.ok(result.diagnostics.length,options);
  }
});
test('mutable page bindings, missing scope and parse errors remain explicit',()=>{
  const result=run(header+"page=custom;await page.locator('x').click({force:true});\n});");
  assert.deepEqual(result.findings,[]);
  assert.ok(result.diagnostics.some(item=>/mutable/.test(item.message)));
  assert.ok(actions(Buffer.from(''),'/example.ts').diagnostics.length);
  assert.ok(run(header+'(').diagnostics.length);
});

test('shared Cypress mutation proof invalidates action chains without changing unrelated lexical globals',()=>{
  for(const write of ['cy=custom;', 'cy.get=custom;', '({cy}=custom);', 'globalThis.cy=custom;']) {
    const result=run(write+"\ncy.get('button').click({force:true});",'example.cy.ts');
    assert.deepEqual(result.findings,[],write);
    assert.ok(result.diagnostics.some(item=>/mutated Cypress global/.test(item.message)),write);
  }
  assert.equal(run("function f(cy){cy.get=custom;}\ncy.get('button').click({force:true});",'example.cy.ts').findings.length,1);
});

// Long formatting must not erase an AST-proven action option.
test('force options beyond eight lines retain exact provenance and P1 severity',()=>{
  const gap='\n'.repeat(10);
  const result=run(header+`await page.locator('button').click({${gap}force:true});\n});`);
  assert.deepEqual(result.findings.map(x=>[x.patternId,x.severity,x.line]),[['#5b','P1',13]]);
  assert.deepEqual(result.diagnostics,[]);
  for (const body of [
    `await page.locator('button').click({${gap}force:false});`,
    `await page.locator('input').fill({${gap}force:true});`,
    `const custom={click(){}};custom.click({${gap}force:true});`,
  ]) assert.deepEqual(run(header+body+'\n});').findings,[],body);
});


test('independent unsupported action sites retain exact source locations in report diagnostics',()=>{
  const text=header+"  await page.locator('first').click(options);\n  await page.locator('second').click(options);\n});";
  const result=run(text);
  assert.deepEqual(result.findings,[]);
  assert.equal(result.diagnostics.length,2);
  const expected=[text.indexOf('options'),text.lastIndexOf('options')];
  assert.deepEqual(result.diagnostics.map(item=>[item.start,item.length]),expected.map(start=>[start,7]));
  assert.deepEqual(result.diagnostics.map(item=>analysisDiagnostic(item,'actions','/pinned-project/example.spec.ts',Buffer.from(text))),[
    {code:'shape-unsupported',detector:'actions',file:'/pinned-project/example.spec.ts',start:expected[0],end:expected[0]+7,line:3,column:37},
    {code:'shape-unsupported',detector:'actions',file:'/pinned-project/example.spec.ts',start:expected[1],end:expected[1]+7,line:4,column:38},
  ]);
});

test('all node-specific action diagnostics carry a nonempty source span',()=>{
  for (const body of [
    "page=custom;await page.locator('x').click({force:true});",
    "await page.locator('x').click({...options,force:true});",
    "await page.locator('x').click({force:setting});",
  ]) {
    const text=header+body+'\n});',result=run(text);
    assert.ok(result.diagnostics.length,body);
    for(const item of result.diagnostics) {
      assert.ok(Number.isSafeInteger(item.start)&&item.start>=header.length,body);
      assert.ok(Number.isSafeInteger(item.length)&&item.length>0,body);
      assert.ok(item.start+item.length<=text.length,body);
    }
  }
  const cypress=run("cy=custom;\ncy.get('button').click({force:true});",'example.cy.ts');
  assert.ok(cypress.diagnostics.length);
  for(const item of cypress.diagnostics) {
    assert.equal(item.start,11);
    assert.equal(item.length,36);
  }
});

test('positional values alone cannot carry force even when the receiver is unresolved', () => {
  for (const call of ["page.locator('x').fill(data)", "page.locator('x').type(text)", "page.locator('x').press(key)",
    "page.locator('x').click('button')", "page.locator('x').click(10, 20)", "page.locator('x').fill('input', 'value')"]) {
    const result = run(header + 'page=custom; await ' + call + ';\n});');
    assert.deepEqual(result.diagnostics, [], call);
    assert.deepEqual(result.findings, [], call);
  }
});

test('possible action options on an unknown receiver still need provenance', () => {
  for (const call of ["page.locator('x').click({force:true})", "page.locator('x').click('selector', opts)",
    "page.locator('x').type('x', opts)", "page.locator('x').fill('input', data, {force:true})",
    "page.locator('x').click(10,20,{force:true})", "page.locator('x').fill(...args)"]) {
    const result = run(header + 'page=custom; await ' + call + ';\n});');
    assert.ok(result.diagnostics.length, call);
    assert.deepEqual(result.findings, [], call);
  }
});

test('positional action still reports an unresolved test framework', () => {
  const result = run("const {test}=require('/external/runner');\n" +
    "test('x',async({page})=>{const editor=page.getByRole('textbox'); await editor.fill(value);});");
  assert.equal(result.findings.length, 0);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0].message, 'unsupported package/path alias: /external/runner');
});

test('zero arguments always exclude force, including unpinned runners', () => {
  const result = run("const {test}=require('/external/runner');\n" +
    "test('x',async({page})=>{await page.getByRole('button').click();});");
  assert.deepEqual(result, { findings: [], diagnostics: [] });
});
