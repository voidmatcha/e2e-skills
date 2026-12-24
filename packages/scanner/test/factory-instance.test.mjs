// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {createScope} from '../src/scope.mjs';
import {domQueries} from '../src/dom-queries.mjs';
import {pageReads} from '../src/page-reads.mjs';
function analyze(text, helper, detector=domQueries){
  const file='/suite/case.spec.ts', bytes=Buffer.from(text);
  const sources = new Map([[file,bytes]]);
  if (helper) sources.set('/suite/helper.ts',Buffer.from(helper));
  const manifest={schema:'node-candidate-inventory-v1',complete:true,root:{canonical:'/suite',kind:'directory'},errors:[],
    candidates:[...sources].map(([path,data])=>({path,identity:{size:String(data.length),
      sha256:createHash('sha256').update(data).digest('hex')}}))};
  const scope=createScope({manifest,sources});
  return detector(bytes,file,{scope});
}
const helper = `export class Grid {
  constructor(page, options) { this.table = page.locator('table'); }
  rows() { return this.table.locator('tr'); }
}`;
const fixture = `import {test} from '@playwright/test';
import {Grid} from './helper';
const make = (page) => new Grid(page, {title:'Open'});
test('list',async({page})=>{
  const grid = make(page);
  grid.rows().filter({hasText:'A'}).first();
});`;
test('a synchronous factory passes the caller argument into the pinned class',()=>{
  for(const text of [fixture,fixture.replace('grid.rows()', 'make(page).rows()'),
    fixture.replace('const make = (page) => new Grid(page, {title:\'Open\'});',
      'function make(page){return new Grid(page, {});}'),
    fixture.replace('(page) => new Grid(page', '(other, input) => new Grid(input').replace('make(page)','make(custom,page)')]){
    const r=analyze(text,helper);
    assert.deepEqual(r.diagnostics,[]);
    assert.deepEqual(r.findings.map(f=>[f.line,f.patternId,f.disposition]),[[6,'#10a','candidate']]);
  }
});
for (const [name,text,model=helper] of [
  ['effectful argument',fixture.replace('make(page)','make(page, patch(page))')],
  ['mixed argument',fixture.replace('make(page)','make(flag ? page : custom)')],
  ['foreign input',fixture.replace('make(page)','make(custom)')],
  ['promise',fixture.replace('= (page)', '= async (page)')],
  ['ambiguous',fixture.replace('=> new', '=> flag ? custom : new')],
  ['spread',fixture.replace('make(page)','make(...args)')],
  ['spread constructor',fixture.replace('Grid(page','Grid(...page')],
  ['mutable owner',fixture.replace('const grid','let grid')],
  ['reassigned',fixture.replace('grid.rows()', 'grid.rows=custom;grid.rows()')],
  ['escaped',fixture.replace('grid.rows()', 'mutate(grid);grid.rows()')],
  ['shadowed class',fixture.replace('(page) =>','(page,Grid) =>').replace('make(page)','make(page,foreign)')],
  ['patched class',fixture,helper+';Grid.prototype.rows=other;'],
  ['unknown member',fixture,helper.replace("this.table.locator('tr')","external()")],
  ['side effect',fixture.replace('=> new','=> (patch(page), new').replace("Open'});","Open'}));")],
  ['default',fixture.replace('(page) =>','(page=custom) =>')],
  ['effectful configuration',fixture.replace("title:'Open'","title:patch(page)")],
]) test(name+' preserves unresolved provenance',()=>{
  const r=analyze(text,model);
  assert.deepEqual(r.findings,[]);
  assert.ok(r.diagnostics.length);
});
test('factory field queries reuse the constructor chain at each call site',()=>{
  const text=fixture.replace('grid.rows()', 'grid.table.locator("tr")');
  const r=analyze(text.replace('const grid', 'const fake=make(other); fake.table.locator("td").last(); const grid'), helper);
  assert.deepEqual(r.findings.map(f=>[f.line,f.patternId]),[[6,'#10a']]);
  assert.equal(r.diagnostics.length,1);
});
test('a declared page-object action is distinct from a Page selector call',()=>{
  const model=helper.replace('rows() {', 'async selectOption(field,value) { await this.table.click(); } rows() {');
  const text=fixture.replace("grid.rows().filter({hasText:'A'}).first();",
    "grid.selectOption('Region','North');\n  page.selectOption('#region','north');");
  const r=analyze(text,model,pageReads);
  assert.deepEqual(r.findings.map(f=>[f.line,f.patternId,f.disposition]),[[7,'#17','confirmed']]);
  assert.deepEqual(r.diagnostics,[]);
  for(const [bad,definition] of [
    [text,helper],
    [text,model.replace('this.table =','return foreign; this.table =')],
    [text,model.replace('async selectOption','static async selectOption')],
    [text.replace('grid.selectOption','grid.selectOption=custom;grid.selectOption'),model],
    [text.replace('grid.selectOption','patch(grid);grid.selectOption'),model],
    [text.replace('new Grid(page,','unknown(page,'),model],
  ]) assert.ok(analyze(bad,definition,pageReads).diagnostics.length);
});
const shared = `import {test} from '@playwright/test';
import {Grid} from './helper';
function inspect(obj) { obj.rows().last(); }
test('one',async({page})=>{
  const box=new Grid(page,{});
  inspect(box);
  box.rows().first();
});`;
test('closed local member-only helper keeps its argument and caller provenance',()=>{
  const r=analyze(shared,helper);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>f.line),[3,7]);
  const mixed=analyze(shared+'inspect(foreign);',helper);
  assert.deepEqual(mixed.findings.map(f=>f.line),[7]);
  assert.ok(mixed.diagnostics.some(d=>d.start===shared.indexOf('obj.rows')));
});
for(const [name,code] of [
  ['escaped argument','mutate(obj);'],
  ['direct mutation','obj.rows=unknown;'],
  ['implicit arguments','arguments[0].rows=unknown;'],
  ['aliased argument','const tmp=obj; tmp.rows=unknown;'],
  ['argument default',''],
]) test(name+' disallows caller and helper proof',()=>{
  const text=code ? shared.replace('obj.rows()',code+'obj.rows()') : shared.replace('inspect(obj)','inspect(obj=other)');
  const r=analyze(text,helper);
  assert.deepEqual(r.findings,[]);
  assert.ok(r.diagnostics.length);
});
