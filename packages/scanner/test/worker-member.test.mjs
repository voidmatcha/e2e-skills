// SPDX-License-Identifier: Apache-2.0
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createScope} from '../src/scope.mjs';
import {stateReads} from '../src/state-reads.mjs';
import {collections} from '../src/collections.mjs';
import {waits} from '../src/waits.mjs';
import {domQueries} from '../src/dom-queries.mjs';
import {createReceivers} from '../src/receivers.mjs';
import {ts,walk} from '../src/source.mjs';

const fixture = `import {test as base, Page, _electron} from '@playwright/test';
class Shell {
  readonly view: Page;
  constructor(page: Page) { this.view = page; }
}
export const test=base.extend({
  desktop:[async({},use)=>{const app=await _electron.launch({}); await use(app);},{scope:'worker'}],
  window:[async({desktop},use)=>{const page=await desktop.firstWindow(); await use(page);},{scope:'worker'}],
  shell:[async({window},use)=>{await use(new Shell(window));},{scope:'worker'}]
});`;
const consumer = `import {test} from './fixtures';
test('x',async({shell})=>{
  await shell.view.waitForTimeout(500);
  await shell.view.getByText('x').first().click();
});`;
function run(definition=fixture, text=consumer, absence=false) {
  const file='/suite/example.spec.ts', bytes=Buffer.from(text);
  const sources=new Map([[file,bytes],['/suite/fixtures.ts',Buffer.from(definition)]]);
  const candidates=[...sources].map(([path,b])=>({path,identity:{
    size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
  const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],
    root:{canonical:'/suite',kind:'directory'},candidates};
  const scope=createScope({manifest,sources});
  const rx=createReceivers(bytes,file,{scope});
  walk(rx.source, node=>{
    if(ts.isPropertyAccessExpression(node)&&node.name.text==='view')
      assert.notEqual(rx.expression(node).kind,'page');
  });
  if (absence==='state') return stateReads(bytes,file,{scope});
  if (absence) return collections(bytes,file,{scope});
  return [waits(bytes,file,{scope}),domQueries(bytes,file,{scope})];
}
test('a readonly Page field on a worker object supports candidates only',()=>{
  const results=run();
  assert.deepEqual(results.map(r=>r.findings.map(f=>[f.patternId,f.line,f.disposition])),
    [[['#9',3,'candidate']],[['#10a',4,'candidate']]]);
  for(const r of results) assert.deepEqual(r.diagnostics,[]);
});
for(const [name,def,text] of [
  ['mutable field',fixture.replace('readonly ','')],
  ['different annotation',fixture.replace('view: Page','view: Custom')],
  ['unproven constructor input',fixture.replace('Shell(window)','Shell(unknown)')],
  ['assignment',fixture,consumer.replace('await shell','shell.view=unknown; await shell')],
  ['escaped',fixture,consumer.replace('await shell','external(shell); await shell')],
  ['untrusted base',fixture.replace('@playwright/test','custom')],
  ['fixture override',fixture,consumer.replace("test('x'", "test.use({window: custom});test('x'")],
  ['unresolved options',fixture.replaceAll("{scope:'worker'}",'options')],
]) test(name+' stays unresolved',()=>{
  for(const r of run(def,text)) {
    assert.equal(r.findings.length,0);
    assert.ok(r.diagnostics.length);
  }
});
test('a declared Locator getter needs a matching constructor-based chain',()=>{
  const def = fixture.replace('Page, _electron','Page, Locator, _electron').replace(
    'readonly view: Page;', "readonly view: Page; get rows(): Locator {return this.view.locator('li');}");
  const use = consumer.replace("shell.view.getByText('x')", "shell.rows");
  assert.deepEqual(run(def,use)[1].findings.map(x=>[x.patternId,x.disposition]),[['#10a','candidate']]);
  for (const bad of [def.replace("this.view.locator('li')","foreign"), def.replace('(): Locator','(): Custom')])
    assert.ok(run(bad,use)[1].diagnostics.length);
});

const query = "shell.view.getByText('x')";
const withAlias = body => consumer.replace("await "+query+".first().click();", body);
const alias = "const rows = "+query+"; rows.first().click();";
test('worker locator aliases and nested queries stay candidate-only', () => {
  for (const text of [
    alias, alias.replace('rows.first()', "rows.locator('span').first()"),
    alias.replace('rows.first()', "rows.filter({visible:true}).last()"),
    alias.replace('rows.first()', 'rows.count(); rows.nth(0)'),
  ]) {
    const r = run(fixture, withAlias(text))[1];
    assert.deepEqual(r.findings.map(f => [f.patternId,f.line,f.disposition]), [['#10a',4,'candidate']]);
    assert.deepEqual(r.diagnostics, []);
  }
});
for (const text of [
  'rows.first = custom;', 'mutate(rows);', 'const other = rows;', 'mutate({rows});',
  'rows[method]();', 'rows.custom();', 'Object.assign(rows, patch);',
]) test('unproven alias use retains uncertainty: '+text, () => {
  const r = run(fixture, withAlias(alias.replace('rows.first()', text+' rows.first()')))[1];
  assert.equal(r.findings.length, 0);
  assert.ok(r.diagnostics.length);
});
const helperCase = body => 'const observe = (obj) => { '+body+' };\n'+consumer.replace('await shell', 'observe(shell); await shell');
test('a local helper can call methods on a worker field without taking the fixture', () => {
  for (const r of run(fixture, helperCase("obj.view.keyboard.press('Escape');"))) {
    assert.equal(r.findings.length, 1);
    assert.deepEqual(r.diagnostics, []);
  }
});
for (const body of [
  'return obj.view;', 'mutate(obj.view);', 'obj.view.locator = custom;', 'obj.view = custom;',
  'const other = obj;', 'return arguments[0];', 'obj.view[method]();', 'obj.view.__proto__.patch();',
]) test('worker helper remains unresolved: '+body, () => {
  for (const r of run(fixture, helperCase(body))) {
    assert.equal(r.findings.length, 0);
    assert.ok(r.diagnostics.length);
  }
});
test('worker helper proof never leaks into runtime fixture consumers', () => {
  const local = fixture.replace("shell:[async({window},use)=>{await use(new Shell(window));},{scope:'worker'}]",
    "shell:async({page},use)=>{await use(new Shell(page));}");
  for (const result of run(local, helperCase("obj.view.keyboard.press('Escape');"))) {
    assert.deepEqual(result.findings, []);
    assert.ok(result.diagnostics.length);
  }
});
for (const body of ['return obj.valueOf();', 'return obj.view.valueOf();', 'obj.view.locator.call(obj.view);']) {
  test('indirect calls are not field evidence: ' + body, () => {
    for (const r of run(fixture, helperCase(body))) assert.ok(r.diagnostics.length);
  });
}
const observed = withAlias(alias.replace('rows.first()', 'await expect(rows).not.toBeVisible(); rows.first()'));
const standard = "import {expect} from '@playwright/test';\n";
test('an official assertion may observe the same alias before a positional query', () => {
  const r = run(fixture, standard + observed)[1];
  assert.deepEqual(r.findings.map(f => [f.patternId, f.line]), [['#10a',5]]);
  assert.deepEqual(r.diagnostics, []);
});
for (const text of [
  "const expect = foreign;\n" + observed,
  standard + observed.replace('toBeVisible', 'toMutate'),
  standard + observed.replace('expect(rows).not.toBeVisible()', 'expect(rows)'),
  standard + "expect.extend(custom);\n" + observed,
]) test('only a proven built-in assertion can observe a worker alias: '+text.slice(0,30), () => {
  const r = run(fixture, text)[1];
  assert.deepEqual(r.findings, []);
  assert.ok(r.diagnostics.length);
});

const absenceCase = body => "import {expect} from '@playwright/test';\n"+withAlias(body);
const absence = "await expect(shell.view.getByText('x')).toBeHidden();";
test('a worker Page query supports #4i review without runtime identity',()=>{
 for(const code of [absence,absence.replace('toBeHidden()', 'not.toBeVisible()'),
   absence.replace('toBeHidden()', 'not.toBeAttached()'),
   "const row = shell.view.locator('a'); await expect(row).toHaveCount(0);"]){
  const result=run(fixture,absenceCase(code),true);
  assert.deepEqual(result.diagnostics,[]);
  assert.deepEqual(result.findings.map(f=>[f.patternId,f.severity,f.disposition,f.line]),
    [['#4i','P1','candidate',5]]);
  assert.ok(result.findings[0].evidence.requirements.includes('verify-runtime-binding'));
 }
});
test('a worker hint cannot authorize custom queries, writes, replacements or iteration',()=>{
 for(const [def,body] of [
   [fixture.replace('readonly ',''),absence],
   [fixture.replace('Shell(window)','Shell(custom)'),absence],
   [fixture.replace('view: Page','view: Other'),absence],
   [fixture,'shell.view=other; '+absence],
   [fixture,'mutate(shell); '+absence],
   [fixture,"const row=shell.view.locator('a'); leak(row);await expect(row).toBeHidden();"],
   [fixture,"for(const row of await shell.view.locator('a').all()){}"],
   [fixture,absence.replace('getByText','custom')],
   [fixture,absence.replace('getByText','frameLocator')],
 ]){
  const result=run(def,absenceCase(body),true);
  assert.deepEqual(result.findings,[],body);
  assert.ok(result.diagnostics.length,body);
 }
 const override=absenceCase(absence).replace("test('x'", "test.use({desktop:custom});test('x'");
 assert.ok(run(fixture,override,true).diagnostics.length);
 const foreign=absenceCase(absence).replace('@playwright/test','other');
 assert.deepEqual(run(fixture,foreign,true).findings,[]);
});
test('exposing the shared Page or replacing a query keeps absence unresolved',()=>{
 for(const code of ['patch(shell.view);', 'const copy=shell.view;copy.getByText=fake;',
   'shell.view.getByText=fake;', 'Object.assign(shell.view,patch);',
   'const {view}=shell;patch(view);']){
  const result=run(fixture,absenceCase(code+absence),true);
  assert.deepEqual(result.findings,[],code);
  assert.ok(result.diagnostics.length,code);
 }
});
test('official text and CSS expectations read a worker Locator alias',()=>{
 for(const step of ["toContainText('item')","toHaveCSS('color','red')"]){
  const body="const row=shell.view.locator('a');await expect(row)."+step+"; await expect(row).toBeHidden();";
  const result=run(fixture,absenceCase(body),true);
  assert.equal(result.findings.length,1);
  assert.deepEqual(result.diagnostics,[]);
  const custom=run(fixture,absenceCase(body.replace(step,'custom()')),true);
  assert.ok(custom.diagnostics.length);
 }
});
test('absence review follows a closed reader but rejects escapes from sibling hooks',()=>{
 const helper = body => 'function read(x){'+body+'}\n'+absenceCase('read(shell);'+absence);
 assert.equal(run(fixture,helper("x.view.keyboard.press('Escape');"),true).findings.length,1);
 for(const code of [helper('patch(x.view);'),helper('return x.view;'),
   absenceCase(absence)+"test.afterEach(async({shell:other})=>{mutate(other.view);});"]){
  const r=run(fixture,code,true);
  assert.deepEqual(r.findings,[]);
  assert.ok(r.diagnostics.length);
 }
});
test('a readonly Locator getter has to resolve to a query and stay read-only',()=>{
 const getter=fixture.replace('Page, _electron','Page, Locator, _electron').replace(
  'readonly view: Page;', "readonly view: Page; get rows(): Locator {return this.view.locator('li');}");
 const check=absenceCase("const rows=shell.rows; await expect(rows.getByText('x')).toBeHidden();");
 for(const body of [check,absenceCase("await expect(shell.rows).toHaveCount(0);")])
   assert.equal(run(getter,body,true).findings.length,1);
 for(const [def,code] of [
  [getter.replace("this.view.locator('li')",'foreign'),check],
  [getter,check.replace('const rows','patch(shell.rows);const rows')],
  [getter,check.replace('const rows','const copy=shell.rows;copy.getByText=fake;const rows')],
  [getter,check.replace("test('x'", "expect.extend(custom);test('x'")],
 ]) assert.ok(run(def,code,true).diagnostics.length);
});
test('a CSS observation does not replace a positional query on the same worker alias',()=>{
 const code=standard+withAlias("const row=shell.view.locator('a'); await expect(row).toHaveCSS('color','red'); row.first();");
 assert.deepEqual(run(fixture,code)[1].findings.map(f=>[f.patternId,f.disposition]),[['#10a','candidate']]);
 assert.ok(run(fixture,code.replace('toHaveCSS','custom'))[1].diagnostics.length);
});

test('an awaited browser factory nominates absence only for a traceable fresh page',()=>{
 const panel=`import {Page} from '@playwright/test';
 export class Panel {constructor(private page:Page){} async open(){await this.page.goto('/');}}`;
 const code=`import {Browser, Page, test, expect} from '@playwright/test';
 import {Panel} from './fixtures';
 async function setup(b:Browser){
   const ctx=await b.newContext({storageState:{cookies:[],origins:[]}});
   const view=await ctx.newPage();
   return {ctx,view,panel:new Panel(view)};
 }
 async function intercept(p:Page){await p.route('*',route=>route.continue());}
 test('x',async({browser})=>{
   const {ctx,view:tab,panel}=await setup(browser);
   await intercept(tab);
   await panel.open();
   await expect(tab).not.toHaveURL(/login/);
   await expect(tab.locator('div').filter({hasText:'warning'})).toHaveCount(0);
   await ctx.close();
 });`;
 const result=run(panel,code,true);
 assert.deepEqual(result.diagnostics,[]);
 assert.deepEqual(result.findings.map(f=>[f.patternId,f.disposition,f.evidence.kind]),
   [['#4i','candidate','context-locator-query']]);
 for(const [from,to] of [['async function setup','export async function setup'],['await setup','setup'],
   ['setup(browser)','setup(fake)'],['test(', 'test.use({browser:fake}); test('],
   ['view,panel:new','view:fake,panel:new'],['return {ctx','patch(view);return {ctx'],
   ['ctx,view:tab','ctx,...rest,view:tab'],['await ctx.newPage','ctx.newPage'],
   ['await p.route','patch(p);await p.route'],['await ctx.close','leak(ctx);await ctx.close'],
   ['await panel.open','patch(panel);await panel.open'],['await intercept','tab.locator=fake;await intercept'],
   ['await intercept','leak({tab}); await intercept'],['test(', 'expect.extend(custom); test('],
   ['route.continue()', 'patch(route.request().frame().page())'],
   ['const {ctx,view:', 'patch(browser);const {ctx,view:'],
   ['new Panel(view)','new Other(view)']]){
  const r=run(panel,code.replace(from,to),true);
  assert.deepEqual(r.findings,[],to);
  assert.ok(r.diagnostics.length,to);
 }
 assert.ok(run(panel.replace("goto('/')","on('request',patch)"),code,true).diagnostics.length);
});

test('worker fields retain candidate-only evidence in direct setup and teardown hooks',()=>{
 for(const hook of ['beforeEach','afterEach','beforeAll','afterAll']){
  const code=consumer.replace("test('x',", 'test.'+hook+'(');
  const results=run(fixture,code);
  assert.deepEqual(results.map(r=>r.findings.map(f=>[f.patternId,f.disposition])),
    [[['#9','candidate']],[['#10a','candidate']]]);
  for(const result of results) assert.deepEqual(result.diagnostics,[]);
 }
});
test('hook aliases, replacement, unsupported registration and worker escapes stay unresolved',()=>{
 const code=consumer.replace("test('x',",'test.beforeEach(');
 for(const text of [
  code.replace('test.beforeEach','test.describe'), code.replace('test.beforeEach','test?.beforeEach'),
  code.replace('test.beforeEach','test.beforeEach=other;test.beforeEach'),
  code.replace('test.beforeEach','const copy=test;copy.beforeEach=fake;test.beforeEach'),
  code.replace('test.beforeEach','patch(test);test.beforeEach'),
  code.replace('test.beforeEach','test.use({desktop:fake});test.beforeEach'),
  code.replace('test.beforeEach','test.beforeEach(untrusted,'),
  code.replace('await shell','patch(shell.view);await shell'),
  code.replace('await shell','shell.view.waitForTimeout=custom;await shell'),
 ]) for(const result of run(fixture,text)){
  assert.deepEqual(result.findings,[],text);
  assert.ok(result.diagnostics.length,text);
 }
});

test('local fixture setup can evaluate on a worker Page without taking the object',()=>{
 const use=consumer.replace("import {test} from './fixtures';",`import {test as base} from './fixtures';
 const test=base.extend({
   folder:async({shell},use)=>{
     const dir='tmp';
     await shell.view.evaluate(value=>window.path=value,dir);
     await use(dir);
   }
 });`);
 const results=run(fixture,use);
 assert.deepEqual(results.map(r=>r.findings.map(f=>f.patternId)),[['#9'],['#10a']]);
 for(const r of results)assert.deepEqual(r.diagnostics,[]);
 for(const r of run(fixture,use.replace('await shell.view.wait', 'patch(shell.view);await shell.view.wait'))){
  assert.deepEqual(r.findings,[]);
  assert.ok(r.diagnostics.length);
 }
 for(const edit of ['patch(shell.view);','const alias=shell;', 'publish({shell});',
    'shell.view.evaluate=custom;', 'await shell.view.goto("/");','leak(arguments);',
    'eval(input);', 'await use(shell);', 'await shell.other.evaluate(()=>0);',
    'const leaked=await shell.view.evaluate(()=>0);', 'await shell.view.evaluate(other);']){
  const code=use.replace("const dir='tmp';",edit+"const dir='tmp';");
  for(const r of run(fixture,code)){
   assert.deepEqual(r.findings,[],edit);
   assert.ok(r.diagnostics.length,edit);
  }
 }
});

test('worker query counts retain explicit runtime and retry review requirements',()=>{
 const setup=fixture.replace('Page, _electron','Page, Locator, _electron')
   .replace('readonly view: Page;', 'readonly view: Page; readonly rows: Locator;')
   .replace('this.view = page;', "this.view = page; this.rows = page.locator('li');");
 const code=`import {test} from './fixtures';
 import {expect} from '@playwright/test';
 test('x',async({shell})=>{
   const items=shell.view.locator('li');
   expect(await items.count()).toBeGreaterThan(0);
   expect(await shell.rows.count()).toBe(4);
 });`;
 const r=run(setup,code,'state');
 assert.deepEqual(r.diagnostics,[]);
 assert.deepEqual(r.findings.map(f=>[f.patternId,f.disposition,f.evidence.kind]),
   Array(2).fill(['#4c-4e','candidate','worker-locator-count']));
 for(const [from,to] of [['const items','mutate(shell);const items'],
   ['const items','test.use({window:fake});const items'],['const items','expect.extend(extra);const items'],
   ['expect(await items','patch(items);expect(await items'],
   ['expect(await shell.rows','patch(shell.rows);expect(await shell.rows'],
   ['toBeGreaterThan(0)', 'toBeCustom(0)'], ['toBe(4)', 'toBe(...args)'],
   ['items.count()', 'items.count(options)'],['shell.rows.count()', 'shell.rows.count(options)']]){
   const unknown=run(setup,code.replace(from,to),'state');
   assert.ok(unknown.diagnostics.length,to);
   assert.ok(unknown.findings.length<2,to);
 }
 assert.ok(run(setup.replace('new Shell(window)','new Shell(fake)'),code,'state').diagnostics.length);
 const retry=code.replace('expect(await items', 'await expect(async()=>{expect(await items')
   .replace('toBe(4);', 'toBe(4);}).toPass();');
 assert.deepEqual(run(setup,retry,'state'),{findings:[],diagnostics:[]});
});

const windowHook=`import {test} from './fixtures';
test.beforeAll(async ({window: screen})=>{
 await screen.waitForSelector('button');
 await screen.waitForTimeout(200);
});`;
test('a directly supplied worker Page in a suite hook supports only a fixed wait review',()=>{
 for(const code of [windowHook,windowHook.replace('beforeAll','afterAll')]){
  const r=run(fixture,code)[0];
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>[f.line,f.patternId,f.severity,f.disposition,f.evidence.kind]),
   [[4,'#9','P1','candidate','unresolved-page']]);
 }
});
test('a worker scope and a direct unmodified Page handoff are required for the hook wait',()=>{
 for (const def of [
   fixture.replace('await desktop.firstWindow()','custom()'),
   fixture.replace('await use(page);','leak(page);await use(page);'),
   fixture.replace('await use(page);','page.waitForTimeout=custom;await use(page);'),
   fixture.replace('await use(page);','await use(page);await use(page);'),
   fixture.replace('await use(app);','patch(app);await use(app);'),
   fixture.replace('const page=', 'patch(desktop);const page='),
   fixture.replace('await _electron.launch','await thirdParty.launch'),
   fixture.replaceAll("scope:'worker'","scope:'test'"),
   fixture.replace("scope:'worker'","scope:'test'"),
   fixture.replace('await use(new Shell(window));','window.waitForTimeout=custom;await use(new Shell(window));')
 ]) {
  assert.notEqual(def,fixture);
  const r=run(def,windowHook)[0];
  assert.deepEqual(r.findings,[],def);
  assert.ok(r.diagnostics.length,def);
 }
 for (const code of [
   windowHook.replace('test.beforeAll','test.beforeAll=other;test.beforeAll'),
   windowHook.replace('test.beforeAll','test.use({window:other});test.beforeAll'),
   windowHook.replace('test.beforeAll','test.use({desktop:other});test.beforeAll'),
   windowHook.replace('await screen','share(screen);await screen'),
   windowHook.replace('await screen','screen.waitForTimeout=custom;await screen'),
   windowHook.replace('screen})','screen=custom})'),
   windowHook.replace('beforeAll','describe'),
   windowHook.replace('test.beforeAll','install(test);test.beforeAll'),
 ]) assert.deepEqual(run(fixture,code)[0].findings,[],code);
});
test('a dependent worker cannot hand the Page to a mutating or escaping constructor',()=>{
 for(const statement of ['patch(page);','page.waitForTimeout=other;','const x=page;x.waitForTimeout=other;']){
  const def=fixture.replace('this.view = page;',statement+'this.view = page;');
  const r=run(def,windowHook)[0];
  assert.deepEqual(r.findings,[],statement);
  assert.ok(r.diagnostics.length);
 }
});

const delegated = `import {test} from './fixtures';
async function observe(obj, label) {
  await obj.view.waitForTimeout(500);
  const row = obj.view.getByText(label).first();
  await row.click();
}
test('x',async({shell})=>{ await observe(shell,'x'); });
test('y',async({shell: other})=>{ await observe(other,'y'); });`;
test('closed worker helper contributes review candidates without runtime provenance',()=>{
  const results=run(fixture,delegated);
  assert.deepEqual(results.map(r=>r.findings.map(f=>[f.patternId,f.line,f.disposition])),
    [[['#9',3,'candidate']],[['#10a',4,'candidate']]]);
  for(const r of results) assert.deepEqual(r.diagnostics,[]);
});
test('worker helper requires every caller and a stable, unescaped receiver',()=>{
  for(const code of [
    delegated.replace("other,'y'", "foreign,'y'"),
    delegated.replace("other,'y'", "...args"),
    delegated.replace("observe(other", "observe?.(other"),
    delegated.replace("await observe(other", "other.view = foreign; await observe(other"),
    delegated.replace('const row', 'leak(obj); const row'),
    delegated.replace('const row', 'leak(arguments); const row'),
    delegated + '\nexport {observe};',
    delegated + "\n{ const shell = {view: fake}; await observe(shell, 'z'); }",
    delegated + '\nregister(observe);',
  ]) {
    const results=run(fixture,code);
    assert.equal(results.flatMap(r=>r.findings).length,0,code);
    assert.ok(results[1].diagnostics.length,code);
  }
});

test('matching classes cannot bridge a change in fixture lifetime',()=>{
  const dual=fixture.replace("shell:[", "local:[async({window},use)=>{await use(new Shell(window));},{scope:'test'}],\n  shell:[");
  const positive=delegated.replace('{shell: other}', '{shell: other, local}');
  assert.deepEqual(run(dual,positive).map(r=>r.findings.length),[1,1]);
  for (const input of [
    positive.replace("observe(other,", "observe(local,"),
    positive.replace("await observe(other,", "const alias=other; await observe(alias,"),
    positive.replace("test('x'", "test.use({window:custom}); test('x'"),
  ]) {
    const result=run(dual,input);
    assert.deepEqual(result.map(r=>r.findings.length),[0,0]);
    assert.ok(result[1].diagnostics.length);
  }
});
