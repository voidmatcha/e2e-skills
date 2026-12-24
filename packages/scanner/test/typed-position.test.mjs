// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {createScope} from '../src/scope.mjs';
import {reviewCandidates} from '../src/review-candidates.mjs';
import {domQueries} from '../src/dom-queries.mjs';
function analyze(text, both=false){
  const file='/suite/case.spec.ts', bytes=Buffer.from(text);
  const manifest={schema:'node-candidate-inventory-v1',complete:true,root:{canonical:'/suite',kind:'directory'},errors:[],
    candidates:[{path:file,identity:{size:String(bytes.length),sha256:createHash('sha256').update(bytes).digest('hex')}}]};
  const scope=createScope({manifest,sources:new Map([[file,bytes]])});
  const strict = domQueries(bytes,file,{scope});
  if (both) strict.findings.push(...reviewCandidates(bytes,file,{scope}).findings.filter(f=>f.patternId==='#10a'));
  return strict;
}
const header="import type { Page as PW } from '@playwright/test';\n";
test('positional methods on a declared Page locator are review candidates only',()=>{
 const r=analyze(header+'export function f(p: PW, s: string, i: number) {\n p.locator(s).nth(i);\n p.locator("x").last();\n p.locator("x").first();\n}');
 assert.deepEqual(r.diagnostics,[]);
 assert.deepEqual(r.findings.map(x=>[x.line,x.patternId,x.disposition,x.severity]),[3,4,5].map(i=>[i,'#10a','candidate','P1']));
});
for(const expr of ['p?.locator("x").first()', 'p["locator"]("x").first()', 'p.locator(...args).last()', 'p.locator("x").nth(...args)', 'p.locator("x").first?.()', 'p.locator = other; p.locator("x").first()', 'p = other; p.locator("x").first()', 'p.locator("x").nth()', 'p.locator("x").last(1)']){
 test('preserve uncertainty on line 2: '+expr,()=>{
  const r=analyze(header+'export function f(p: PW){'+expr+'}');
  assert.equal(r.findings.length,0);
  assert.ok(r.diagnostics.length);
 });
}
for(const intro of ["import type { Page as PW } from 'custom';",'interface PW { locator(x:string):unknown }']){
 test('foreign type on line 2: '+intro,()=>{
  const r=analyze(intro+'\nexport function f(p: PW){ p.locator("x").first(); }');
  assert.equal(r.findings.length,0);
  assert.ok(r.diagnostics.length);
 });
}
test('type-only getBy queries retain candidate status through a const alias', () => {
  const r = analyze(header + "export function f(p: PW){\n const rows = p.getByTestId('row');\n rows.first();\n p.getByRole('list').last();\n}");
  assert.deepEqual(r.findings.map(x => [x.line, x.disposition]), [[4,'candidate'], [5,'candidate']]);
  assert.deepEqual(r.diagnostics, []);
});
for (const code of ["const rows=p.getByText('x'); rows.first=custom; rows.first()", "p.getByTestId('x', {}).last()", "p.frameLocator('x').first()", "p.getByRole?.('list').last()"]) {
  test('no positional evidence for ' + code, () => {
    const r = analyze(header + 'export function f(p: PW){' + code + '}');
    assert.equal(r.findings.length, 0);
    assert.ok(r.diagnostics.length);
  });
}

const assigned = header + `export class Screen {
  readonly view: PW;
  constructor(p: PW) { this.view = p; }
  row() { return this.view.getByRole('row').first(); }
}`;
const stored = header + `export class Screen {
  constructor(private view: PW) {
    this.row = this.view.locator('div').getByRole('row').nth(0);
  }
}`;
for (const [name, text, line] of [
  ['direct assignment', assigned, 5],
  ['parameter property in constructor body', stored, 4],
  ['readonly parameter property', stored.replace('private','readonly'), 4],
  ['lexical this', assigned.replace('return this.view','return () => this.view'), 5],
]) test('typed position candidate from '+name, () => {
  const r = analyze(text, true);
  if (line === 5) {
    assert.ok(r.diagnostics.length);
    assert.equal(r.findings[0].evidence.kind, 'unresolved-locator');
  } else assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f=>[f.line,f.patternId,f.disposition,f.severity]), [[line,'#10a','candidate','P1']]);
});
for (const [name, text] of [
  ['unknown type', assigned.replace('@playwright/test','foreign')],
  ['wrong source', assigned.replace('this.view = p','this.view = other')],
  ['assignment after read', assigned.replace('this.view = p;', "this.view.locator('x').first(); this.view = p;").replace('  row()', '  unused()').replace("return this.view.getByRole('row').first();", '')],
  ['unassigned field initializer', stored.replace('  constructor(private view: PW) {', '  constructor(private view: PW) {}').replace('this.row =','readonly row =').replace('  }\n}', '}')],
  ['method patch', assigned.replace('  row()', '  change() { this.view.getByRole = fake; } row()')],
  ['field escape', assigned.replace('  row()', '  change() { mutate(this.view); } row()')],
  ['escaped instance', assigned.replace('  row()', '  change() { mutate(this); } row()')],
  ['shadowed receiver', stored.replace('private view: PW', 'private view: Custom')],
  ['parameter replacement', stored.replace('this.row =', 'this.view = fake; this.row =')],
  ['optional method', assigned.replace('getByRole(', 'getByRole?.(')],
  ['computed method', stored.replace('.locator(', "['locator'](")],
  ['spread', stored.replace("locator('div')",'locator(...args)')],
  ['optional parameter', stored.replace('private view: PW','private view?: PW')],
  ['dynamic receiver', stored.replace('this.view.locator', 'this[key].locator')],
]) test('no positional promotion for '+name, () => {
  const r = analyze(text);
  assert.deepEqual(r.findings, []);
  assert.ok(r.diagnostics.length);
});

const independent = assigned.replace('row()', 'change() { this.busy = true; } row()');
test('a write to a separate field leaves one review obligation on the exact call', () => {
  const {findings, diagnostics} = analyze(independent, true);
  assert.equal(diagnostics.length, 1);
  assert.equal(findings.length, 1);
  const [f] = findings;
  assert.equal(independent.slice(f.start, f.end), "this.view.getByRole('row').first()");
  assert.deepEqual(f.evidence, {kind:'unresolved-locator', requirements:['verify-runtime-binding','verify-required-test-outcome']});
});
for (const [name, text] of [
  ['returns field', independent.replace('this.busy = true;', 'this.busy = true; return this.view;')],
  ['dynamic read', independent.replace('this.busy = true;', 'this.busy = true; return this[key];')],
  ['explicit this', independent.replace('row()', 'row(this: Custom)')],
  ['parameter substitution', independent.replace('this.view = p;', 'p=custom; this.view = p;')],
  ['nested mutation', independent.replace('this.busy = true;', 'this.view.getByRole = foreign;')],
  ['index API', independent.replace('row()', 'rowAtIndex()')],
  ['unrelated constructor', independent.replace('constructor(p: PW)', 'constructor(p: Custom)')],
  ['getter', independent.replace('readonly view: PW;', 'get view(): PW { return other; }')],
  ['unproven type', independent.replace('@playwright/test','foreign')],
]) test('no fallback through '+name, () => {
  const r = analyze(text, true);
  assert.deepEqual(r.findings, []);
  assert.ok(r.diagnostics.length);
});

import {pageReads} from '../src/page-reads.mjs';
const selectorHelper=header+"export const choose=(p:PW)=>p.click('#save');";
const selectorCaller=`import {test} from '@playwright/test';
import {choose as trigger} from './actions';
test('save',async ({page})=>{await trigger(page);});`;
function selectorAnalysis(helper,caller){
 const file='/suite/actions.ts', bytes=Buffer.from(helper);
 const sources=new Map([[file,bytes],['/suite/use.spec.ts',Buffer.from(caller)]]);
 const candidates=[...sources].map(([path,b])=>({path,identity:{size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
 const manifest={schema:'node-candidate-inventory-v1',complete:true,root:{canonical:'/suite',kind:'directory'},errors:[],candidates};
 return pageReads(bytes,file,{scope:createScope({manifest,sources})});
}
test('a pinned Page fixture call witnesses a selector candidate without closing the helper to other callers',()=>{
 for(const helper of [selectorHelper,header+"export async function choose(p:PW){await p.click('#save');}"]){
  const r=selectorAnalysis(helper,selectorCaller);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(x=>[x.line,x.patternId,x.severity,x.disposition,x.evidence.kind]),
   [[2,'#17','P1','candidate','unresolved-page']]);
 }
});
test('an exported signature or unrelated use cannot prove a Page call',()=>{
 for(const [from,to] of [
   ['trigger(page)','trigger(fake)'],['trigger(page)','trigger({...page})'],
   ['trigger(page)','trigger(...args)'],['await trigger(page);',''],
   ['await trigger','patch(page);await trigger'],['await trigger','page.click=fake;await trigger'],
   ['await trigger','const alias=page;alias.click=fake;await trigger'],
   ['await trigger','trigger=replace;await trigger'],['await trigger','const trigger=other;await trigger'],
   ['test(', 'test.use({page:other});test('],['./actions','./other'],
   ['import {choose','import type {choose'],['@playwright/test','./runner'],
 ]) {
  const caller=selectorCaller.replace(from,to);
  assert.notEqual(caller,selectorCaller);
  const r=selectorAnalysis(selectorHelper,caller);
  assert.deepEqual(r.findings,[],caller);
  assert.ok(r.diagnostics.length,caller);
 }
 for(const text of ["patch(p);", "p.click=fake;", "const alias=p;alias.click=fake;", "publish({p});"]){
  const r=selectorAnalysis(header+"export async function choose(p:PW){"+text+"await p.click('#save');}",selectorCaller);
  assert.deepEqual(r.findings,[],text);
  assert.ok(r.diagnostics.length,text);
 }
});
test('a setup hook or overridden fixture can replace the method outside the helper module',()=>{
 for (const caller of [
  selectorCaller.replace("test('save'", "test.beforeEach(async ({page})=>{page.click=other});test('save'"),
  selectorCaller.replace("test('save'", "install(test);test('save'"),
  selectorCaller.replace("test('save'", "const t=test.extend({page:async({page},use)=>{page.click=other;await use(page)}});t('save'"),
  selectorCaller.replace("test('save'", "const t=test;t.beforeEach(({page})=>{page.click=other});test('save'"),
  selectorCaller.replace("test('save'", "test['beforeEach'](({page})=>{page.click=other});test('save'"),
 ]) {
  const r=selectorAnalysis(selectorHelper,caller);
  assert.deepEqual(r.findings,[],caller);
  assert.ok(r.diagnostics.length,caller);
 }
});

const filtered = header + `export function rows(p: PW, text: string) {
  p.getByRole('row').filter({hasText: text}).first();
}`;
test('a text filter on a typed query preserves only positional review evidence', () => {
  for (const code of [filtered, filtered.replace('hasText: text', "hasNotText: 'done'").replace('first()', 'last()'),
    filtered.replace('hasText: text', 'hasText: /active/').replace('first()', 'nth(1)')]) {
    const r = analyze(code, true);
    assert.deepEqual(r.diagnostics, []);
    assert.deepEqual(r.findings.map(f => [f.line, f.patternId, f.severity, f.disposition]), [[3, '#10a', 'P1', 'candidate']]);
  }
});
test('opaque filter options, mutations and custom receivers stay unresolved', () => {
  for (const code of [
    filtered.replace('p.getByRole', 'p.getByRole = other; p.getByRole'),
    filtered.replace('p.getByRole', 'fake.getByRole'),
    filtered.replace('@playwright/test', 'custom'),
    filtered.replace('filter(', 'filter?.('),
    filtered.replace('.filter', "['filter']"),
    filtered.replace('hasText: text', '...options'),
    filtered.replace('hasText: text', 'hasText: compute()'),
    filtered.replace('hasText: text', 'hasText: text, hasText: text'),
    filtered.replace('hasText: text', 'where: text'),
    filtered.replace('first()', 'nth()'),
  ]) {
    const r = analyze(code);
    assert.ok(r.diagnostics.length, code);
    assert.deepEqual(r.findings, [], code);
  }
});
const nested = header + `export function section(p: PW, other: PW) {
  p.locator('div').filter({has: p.getByText('name', {exact: true})}).locator('button').last();
}`;
test('nested filter queries require a common typed owner and standard methods', () => {
  const result = analyze(nested, true);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.findings.map(f => [f.patternId, f.disposition]), [['#10a', 'candidate']]);
  for (const code of [
    nested.replace('has: p', 'has: other'),
    nested.replace('has: p', 'has: fake'),
    nested.replace('p.getByText', 'p.custom'),
    nested.replace('p.getByText', 'p?.getByText'),
    nested.replace(".locator('button')", ".map('button')"),
    nested.replace(".locator('button')", ".locator(...args)"),
    filtered.replace("p.getByRole", "text = change(); p.getByRole"),
  ]) {
    const r = analyze(code);
    assert.ok(r.diagnostics.length, code);
    assert.deepEqual(r.findings, [], code);
  }
});

const filteredHelper = header + `export function rows(p: PW) { return p.getByRole('row'); }
export function select(p: PW, text: string) {
  return rows(p).filter({ hasText: text }).first();
}`;
test('filtered helper returns preserve positional evidence only', () => {
  for (const code of [filteredHelper, filteredHelper.replace('first()', 'nth(2)').replace('hasText: text', 'hasNotText: /old/')]) {
    const r = analyze(code, true);
    assert.deepEqual(r.diagnostics, []);
    assert.deepEqual(r.findings.map(f => [f.line, f.patternId, f.disposition]), [[4, '#10a', 'candidate']]);
  }
});
test('a filter cannot establish the origin of an opaque helper return', () => {
  for (const code of [
    filteredHelper.replace("p.getByRole('row')", 'other()'),
    filteredHelper.replace('return p.', 'if (flag) return fake; return p.'),
    filteredHelper.replace('return p.', 'p.getByRole = other; return p.'),
    filteredHelper.replace('hasText: text', '...options'),
    filteredHelper.replace('rows(p)', 'rows?.(p)'),
    filteredHelper.replace('function rows', 'async function rows'),
    filteredHelper.replace('rows(p)', 'rows(...args)'),
    filteredHelper.replace('@playwright/test', 'custom'),
  ]) {
    const r = analyze(code);
    assert.ok(r.diagnostics.length, code);
    assert.deepEqual(r.findings, [], code);
  }
});

const fields = header + `export function choose({view: local, enabled = true}: {view: PW; enabled?: boolean}) {
  return local.getByRole('row').nth(1);
}`;
test('a destructured query keeps its source key and remains candidate-only', () => {
  for (const text of [fields, fields.replace('view: PW', "view: import('@playwright/test').Page"),
    fields.replace('view: PW', "view: import('@playwright/test').Locator").replace(".getByRole('row')", ''),
    fields.replace('view: local', "'view': local")]) {
    const r = analyze(text, true);
    assert.deepEqual(r.diagnostics, [], text);
    assert.deepEqual(r.findings.map(f => [f.line, f.patternId, f.severity, f.disposition]), [[3, '#10a', 'P1', 'candidate']]);
    assert.deepEqual(r.findings[0].evidence.requirements, ['verify-runtime-binding', 'verify-positional-selection-intent']);
  }
});
test('destructuring cannot manufacture a locator from a name or a mutable binding', () => {
  for (const text of [
    fields.replace('view: PW', 'view: Other; local: PW'),
    fields.replace('view: PW', 'view?: PW'), fields.replace('view: PW', 'view: PW | Custom'),
    fields.replace('view: PW', 'view: PW; view: Custom'),
    fields.replace('view: local', 'view: local = other'), fields.replace('view: local', '[key]: local'),
    fields.replace('return local', 'local = other; return local'),
    fields.replace('return local', 'local.getByRole = fake; return local'),
    fields.replace('return local', "eval('local = fake'); return local"),
    fields.replace('@playwright/test', 'other'), fields.replace(".getByRole('row')", ''),
    fields.replace("getByRole('row')", 'getByRole(...args)'), fields.replace('nth(1)', 'nth()'),
    fields.replace('choose(', 'choose<PW>('),
  ]) {
    const r = analyze(text);
    assert.deepEqual(r.findings, [], text);
    assert.ok(r.diagnostics.length, text);
  }
});

test('type shadows and writes in other parameter initializers or closures defeat the field hint', () => {
  for (const text of [
    fields.replace('choose(', 'choose<PW extends { getByRole(s: string): unknown }>('),
    fields.replace('enabled = true', 'enabled = ((local = fake as any), false)'),
    fields.replace('return local', 'function reset() { local = fake; } reset(); return local'),
    fields.replace('return local', 'const alias = local; alias.getByRole = fake; return local'),
    fields.replace('return local', 'function read(local: Other) { return local.getByRole("row").nth(0); } return 0; // local'),
  ]) {
    const r = analyze(text);
    assert.deepEqual(r.findings, [], text);
    assert.ok(r.diagnostics.length, text);
  }
});

const ordered = `import type {Page as View, Locator as Item} from '@playwright/test';
export class Shelf {
  readonly panel: Item;
  readonly selection: Item;
  constructor(view: View) {
    this.panel = view.getByTestId('shelf');
    this.selection = this.panel.getByRole('button', {name: /choose/}).first();
  }
}`;
test('a constructor can refine a previously initialized readonly query as a positional candidate', () => {
  const r = analyze(ordered);
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f => [f.line, f.patternId, f.disposition]), [[7, '#10a', 'candidate']]);
});
test('constructor position requires ordered initialization, unmodified fields and a pinned query', () => {
  const init = "this.panel = view.getByTestId('shelf');";
  for (const [before, after] of [
    [init, ''], [init, init+' '+init],
    [init, 'if (ok) '+init], [init, 'this.panel = fake;'],
    [init, 'this.panel = view.frameLocator("iframe");'],
    [init, init+' mutate(this.panel);'], [init, init+' mutate(this);'],
    [init, init+' this.panel.getByRole = fake;'],
    [init, init+' this.panel = fake;'],
    [init, init+' this.other = patch(this.panel);'],
    ['readonly panel', 'panel'], ['panel: Item', 'panel: Other'],
    ['view: View', 'view: Foreign'], ['@playwright/test', 'external'],
    ['this.panel.getByRole', 'this.panel?.getByRole'],
    ['this.panel.getByRole', 'this.panel["getByRole"]'],
    ['name: /choose/', 'name: mutate(this.panel)'],
    ['class Shelf', 'class Shelf extends Base'],
  ]) {
    const code = ordered.replace(before, after);
    assert.notEqual(code, ordered);
    const r = analyze(code);
    assert.deepEqual(r.findings, [], code);
    assert.ok(r.diagnostics.length, code);
  }
  const lines = ordered.split('\n');
  [lines[5], lines[6]] = [lines[6], lines[5]];
  const result = analyze(lines.join('\n'));
  assert.deepEqual(result.findings, []);
  assert.ok(result.diagnostics.length);
});

test('an official observation after construction is distinct from passing the field to a helper', () => {
  const observed = "import {expect} from '@playwright/test';\n" +
    ordered.replace('  constructor', '  async visible() { await expect(this.panel).toBeVisible(); }\n  constructor');
  const r = analyze(observed);
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f => [f.patternId, f.disposition]), [['#10a','candidate']]);
  for (const code of [
    observed.replace("import {expect} from '@playwright/test'", "import {expect} from 'other'"),
    observed.replace('toBeVisible()', 'custom()'),
    observed.replace('expect(this.panel)', 'inspect(this.panel)'),
    observed.replace('async visible()', 'async visible(expect)'),
    observed.replace("view.getByTestId('shelf')", "view.getByTestId()"),
    observed.replace("view.getByTestId('shelf')", "view.getByTestId(...args)"),
  ]) {
    assert.notEqual(code, observed);
    const result = analyze(code);
    assert.deepEqual(result.findings, [], code);
    assert.ok(result.diagnostics.length, code);
  }
});

const selection = header + `export async function select(p: PW, i: number) {
  const rows = p.locator('article').filter({hasNot:p.getByText('closed')});
  const size = await rows.count();
  return rows.nth(i).textContent();
}`;
test('a local filtered query retains review evidence through a read-only alias', () => {
  for (const text of [selection, selection.replace('hasNot:', 'has:'),
    selection.replace("hasNot:p.getByText('closed')", "hasText:'open'")]) {
    const r = analyze(text);
    assert.deepEqual(r.diagnostics, []);
    assert.deepEqual(r.findings.map(f => [f.patternId, f.line, f.disposition, f.evidence]),
      [['#10a',5,'candidate',{kind:'typed-filtered-query',
        requirements:['verify-runtime-binding','verify-positional-selection-intent']}]]);
  }
});
test('filter aliases require the same unmodified parameter and local nonescaping reads', () => {
  for (const [from,to] of [
    ['hasNot:p.', 'hasNot:other.'],['hasNot:p.', 'hasNot:p?.'],
    ["'closed'",'read()'],["'article'",'selector()'],['.filter(','.filter?.('],
    ['const rows','patch(arguments[0]); const rows'],['const rows','patch(p); const rows'],['const rows','const q=p; q.locator=f; const rows'],
    ['const size','patch(rows); const size'],['const size','stash({rows}); const size'],
    ['const size','rows.nth=custom; const size'],['const size','const f=()=>rows.count(); const size'],
    ['const size','eval(code); const size'],['const size','const q=rows; q.nth=f; const size'],
    ['@playwright/test','other'],['.nth(i)', '.nth(...args)'],['.nth(i)', '.nth?.(i)'],
  ]) {
    const code=selection.replace(from,to);
    assert.notEqual(code,selection);
    const r=analyze(code);
    assert.deepEqual(r.findings,[],to);
    assert.ok(r.diagnostics.length,to);
  }
});
