// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {createScope} from '../src/scope.mjs';
import {domQueries} from '../src/dom-queries.mjs';
import {createReceivers} from '../src/receivers.mjs';
import {ts,walk} from '../src/source.mjs';
import {accessibleNames} from '../src/accessible-names.mjs';
import {waits} from '../src/waits.mjs';
import {pageReads} from '../src/page-reads.mjs';
import {collections} from '../src/collections.mjs';
function analyze(text, helper, selectors = false){
  const file='/suite/case.spec.ts', bytes=Buffer.from(text);
  const sources = new Map([[file,bytes]]);
  if (helper) sources.set('/suite/helper.ts',Buffer.from(helper));
  const manifest={schema:'node-candidate-inventory-v1',complete:true,root:{canonical:'/suite',kind:'directory'},errors:[],
    candidates:[...sources].map(([path,data])=>({path,identity:{size:String(data.length),
      sha256:createHash('sha256').update(data).digest('hex')}}))};
  const scope=createScope({manifest,sources});
  const rx=createReceivers(bytes,file,{scope});
  walk(rx.source,item=>{
    if (ts.isIdentifier(item) && item.text==='screen' && ts.isPropertyAccessExpression(item.parent))
      assert.notEqual(rx.expression(item).kind,'page');
  });
  if (selectors==='names') return accessibleNames(bytes,file,{scope});
  if (selectors==='absence') return collections(bytes,file,{scope});
  if (selectors) return pageReads(bytes,file,{scope});
  return [domQueries(bytes,file,{scope}), waits(bytes,file,{scope})];
}

const read = "screen.locator('x').nth(1); await screen.waitForTimeout(200);";
const sample = `import {test, type Page as View, type BrowserContext} from '@playwright/test';
let screen: View;
let context: BrowserContext;
test.describe('outer', () => {
  test.beforeEach(async ({browser}) => {
    context = await browser.newContext();
    screen = await context.newPage();
  });
  test.describe('nested', () => {
    test('use', async () => { ${read} });
  });
});`;
function candidates(text){
  const results=analyze(text);
  assert.deepEqual(results.map(r=>r.findings.map(f=>[f.patternId,f.disposition])),
    [[['#10a','candidate']],[['#9','candidate']]]);
  return results;
}
test('a nested setup hook supports only typed review candidates',()=>{
  for(const r of candidates(sample)) assert.deepEqual(r.diagnostics,[]);
});
test('sibling suite reads never reuse a nested setup proof in either order',()=>{
  const sibling = `test.describe('other',()=>{test('outside',async()=>{ ${read} });});`;
  for(const text of [sample+sibling,sample.replace("test.describe('outer'",sibling+"test.describe('outer'")]){
    for(const r of candidates(text)) assert.equal(r.diagnostics.length,1);
  }
});
test('a teardown request argument cannot confer runtime identity',()=>{
  const text=sample.replace('beforeEach','beforeAll').replace("test.describe('nested'",
    "test.afterAll(async()=>{await cleanup(screen.request);}); test.describe('nested'");
  for(const r of candidates(text)) assert.deepEqual(r.diagnostics,[]);
});
for(const [name,text] of [
  ['conditional',sample.replace('screen =','if (ready) screen =')],
  ['foreign type',sample.replace('screen: View','screen: Custom')],
  ['untyped',sample.replace('screen: View','screen')],
  ['overwritten',sample.replace('screen =','screen = fake; screen =')],
  ['patched',sample.replace(read,'screen.locator = custom; '+read)],
  ['foreign registration',sample.replaceAll('test.', 'fake.')],
  ['custom producer',sample.replace('context.newPage()', 'custom()')],
  ['dynamic suite',sample.replace("outer', ()", "outer', async ()")],
  ['wrong fixture phase',sample.replace("test('use',","test.beforeAll(")],
  ['aliased',sample.replace(read,'const other=screen; other.locator=custom; '+read)],
]) test(name+' stays unresolved',()=>{
  for(const r of analyze(text)){
    assert.deepEqual(r.findings,[]);
    assert.ok(r.diagnostics.length);
  }
});

test('skipped definitions retain the same type-only review and no runtime identity',()=>{
  for (const text of [
    sample.replace("test('use'", "test.skip('use'"),
    sample.replace('test.describe(', 'test.describe.skip('),
  ]) for(const r of candidates(text)) assert.deepEqual(r.diagnostics,[]);
});
for (const [name,text] of [
  ['context replaced',sample.replace('screen =', 'context = other; screen =')],
  ['context uninitialized',sample.replace('context = await browser.newContext();','')],
  ['context initialized conditionally',sample.replace('context =','if(ok) context =')],
  ['context method changed',sample.replace('screen =','context.newPage = custom; screen =')],
  ['dynamic skip condition', sample.replace("test('use'",'test.skip(flag')],
  ['teardown changes the binding', sample.replace("test.describe('nested'", "test.afterAll(()=>{screen=other;});test.describe('nested'")],
]) test(name+' cannot become a type-only hint',()=>{
  for (const r of analyze(text)) {
    assert.deepEqual(r.findings,[]);
    assert.ok(r.diagnostics.length);
  }
});
test('a context helper needs a pinned official browser and result signature',()=>{
  const text="import {make} from './helper';\n"+sample.replace('browser.newContext()', 'make(browser)');
  const helper=`import type { Browser, BrowserContext } from '@playwright/test';
    export async function make(b: Browser): Promise<BrowserContext> { return b.newContext(); }`;
  for (const r of analyze(text,helper)) {
    assert.deepEqual(r.diagnostics,[]);
    assert.deepEqual(r.findings.map(f=>f.disposition),['candidate']);
  }
  for(const [code,source] of [
    [text,undefined],
    [text,"type Promise<T> = T; "+helper],
    [text+"test.use({browser: fake});",helper],
    [text.replace('make(browser)', 'make(...args)'),helper],
    [text,helper.replace('@playwright/test','foreign')],
    [text,helper.replace('Promise<BrowserContext>', 'Promise<Custom>')],
    [text.replace('make(browser)','make(fake)'),helper],
    [sample.replace('browser.newContext()', 'fake.newContext()'),undefined],
    [sample.replace('browser.newContext()', 'fake()'),undefined],
  ]) for (const r of analyze(code,source)) {
    assert.deepEqual(r.findings,[]);
    assert.ok(r.diagnostics.length);
  }
});

const queryAlias = "const items = screen.getByTestId('item'); await items.count(); items.first();";
test('a hook-derived locator may be read through an isolated local constant',()=>{
  for (const code of [queryAlias, "screen.locator('list').getByRole('row').last();"]) {
    const [dom] = analyze(sample.replace(read,code));
    assert.deepEqual(dom.diagnostics,[]);
    assert.deepEqual(dom.findings.map(f=>[f.patternId,f.disposition]),[['#10a','candidate']]);
  }
});
for (const [name,code] of [
  ['escaped',queryAlias+' handOff(items);'],
  ['patched alias',queryAlias+' items.first = replaced;'],
  ['captured in another callback',queryAlias.replace('items.first();','later(() => items.first());')],
  ['conditional setup',queryAlias],
]) test(name+' prevents alias review from a hook',()=>{
  const text=sample.replace(read,code);
  const [dom]=analyze(name==='conditional setup'?text.replace('screen =','if(ok) screen ='):text);
  assert.deepEqual(dom.findings,[]);
  assert.ok(dom.diagnostics.length);
});

test('a fresh nested hook page supports only a selector review candidate', () => {
  const click = "await screen.click('button');";
  const direct = sample.replace(read, click);
  const configured = "import {setup} from './helper';\n" +
    direct.replace(click, "await setup(screen, 'demo'); " + click);
  const helper = "import type {Page} from '@playwright/test'; " +
    "export const setup = async (p:Page, name:string) => {await p.route(/api/, route => send(route,name));};";
  for (const source of [direct, configured]) {
    const {findings,diagnostics} = analyze(source, helper, true);
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(findings.map(f => [f.patternId, f.disposition, f.evidence.kind]),
      [['#17', 'candidate', 'unresolved-page']]);
  }
  // Optional calls are outside the direct selector slice.
  assert.deepEqual(analyze(direct.replace('screen.click', 'screen?.click'), undefined, true),
    {findings: [], diagnostics: []});
  for (const [source, dependency] of [
    [configured], [configured, helper.replace('send(route,name)', 'patch(p)')],
    [configured, helper.replace('p.route', 'p.fake')],
    [configured, helper.replace('send(route,name)', 'patch(arguments[0])')],
    [direct.replace(click, "const alias = screen.on('load', fn); patch(alias); " + click)],
    [direct.replace(click, 'patch(screen); ' + click)],
    [direct.replace(click, 'screen.click = fake; ' + click)],
    [direct.replace('context =', 'if (ready) context =')],
    [direct.replace('screen =', 'patch({context}); screen =')],
    [direct.replace('context =', 'patch({browser}); context =')],
    [direct.replace('context =', 'patch(browser); context =')],
    [direct.replace('screen =', 'patch(context); screen =')],
    [direct.replace('beforeEach', 'beforeAll')],
    [direct.replace('test.beforeEach', 'test.use({browser: fake}); test.beforeEach')],
    [direct.replace("'button'", 'dynamic')],
    [direct.replace("'button'", '...args')],
    [direct.replace('screen =', 'screen = fake; screen =')]
  ]) {
    const r = analyze(source, dependency, true);
    assert.deepEqual(r.findings, [], source);
    assert.ok(r.diagnostics.length, source);
  }
});

const absenceRead = "await expect(screen.getByTestId('message')).not.toBeVisible();";
const absent = sample.replace('test, type','test, expect, type').replace(read,absenceRead);
const checkAbsence = code => analyze(code,null,'absence');
test('fresh hook query nominates #4i without promoting a shared Page',()=>{
  const result=checkAbsence(absent.replace(absenceRead,
    "await screen.click('x'); await screen.keyboard.press('Enter'); await screen.evaluate(()=>true); "+absenceRead));
  assert.deepEqual(result.diagnostics,[]);
  assert.deepEqual(result.findings.map(f=>[f.patternId,f.disposition,f.evidence?.kind]),
    [['#4i','candidate','hook-locator-query']]);
});
test('hook absence requires an isolated setup, direct use and unmodified binding',()=>{
  for(const [from,to] of [
    ['screen: View','screen: Foreign'],
    ['context.newPage()','custom()'],
    ['context.newPage()','context.newPage(); screen=other'],
    ['context = await','publish(browser); context = await'],
    ['screen = await','patch(context); screen = await'],
    ['let screen:', 'test.beforeEach=custom; let screen:'],
    ['let screen:', 'const run=test; run.beforeEach=custom; let screen:'],
    ['let screen:', 'test.use({browser:fake}); let screen:'],
    ['let screen:', 'const inspect=expect; inspect.extend(custom); let screen:'],
    ['let screen:', 'patch(test); let screen:'],
    ['beforeEach','beforeAll'],
    [absenceRead,'patch(screen); '+absenceRead],
    [absenceRead,'screen.getByTestId = custom; '+absenceRead],
    [absenceRead,"const alias=screen.on('x',cb); "+absenceRead],
    [absenceRead,'if (flag) '+absenceRead],
    [absenceRead,'expect.extend(custom); '+absenceRead],
    [absenceRead,'const s=screen; patch(s); '+absenceRead],
  ]) {
    const code=absent.replace(from,to);
    assert.notEqual(code,absent);
    const result=checkAbsence(code);
    assert.deepEqual(result.findings,[],code);
    assert.ok(result.diagnostics.length,code);
  }
});

const observer = `import {test as base} from '@playwright/test';
export * from '@playwright/test';
function listen(ctx) { ctx.on('response', r => log(r.url())); }
export const test = base.extend({ context: async ({context}, use) => {
  listen(context);
  await use(context);
}});`;
const child = `import {test,expect} from './helper';
test.describe.serial('suite', () => {
 test('child',async ({page})=>{
  await page.request.post('/prepare');
  const tab = await page.context().newPage();
  await tab.goto('/detail');
  await expect(tab.getByText('missing')).not.toBeVisible();
  expect(tab.url()).toContain('/detail');
  await tab.close();
 });
});`;
test('a direct child tab of an observed unchanged browser context retains its Page source', () => {
  for(const [text,helper] of [[child,observer],[child.replace('./helper','@playwright/test'),null]]) {
    const r=analyze(text,helper,'absence');
    assert.deepEqual(r.diagnostics,[]);
    assert.deepEqual(r.findings.map(f=>[f.patternId,f.line,f.disposition]),[['#4i',7,'candidate']]);
  }
});
test('context identity does not survive replacement, method writes, aliasing or unknown consumers',()=>{
  for (const [text,helper] of [
    [child,observer.replace('use(context)','use(fake)')],
    [child,observer.replace('listen(context);','publish(use);')],
    [child,observer.replace('listen(context);','publish({use});')],
    [child,observer.replace('log(r.url())','escape(r)')],
    [child.replace('await tab.goto', "escape(tab.locator('x').page()); await tab.goto"),observer],
    [child,observer.replace('listen(context);','context.newPage = fake;')],
    [child,observer.replace('listen(context);','publish(context);')],
    [child,observer.replace('ctx.on','ctx.newPage=fake; ctx.on')],
    [child,observer.replace('log(r.url())','escape(ctx)')],
    [child,observer.replace('ctx.on', 'leak(arguments); ctx.on')],
    [child,observer.replace('ctx.on', 'return ctx.on')],
    [child.replace('const tab','page.context().newPage = fake; const tab'),observer],
    [child.replace('const tab','const ctx = page.context(); patch(ctx); const tab'),observer],
    [child.replace('const tab','test.use({ context: fake }); const tab'),observer],
    [child.replace('const tab','publish(page); const tab'),observer],
    [child.replace('await tab.goto','escape(tab); await tab.goto'),observer],
    [child.replace('page.context()', 'page.context?.()'),observer],
    [child.replace('page.context()', 'page.context(arg)'),observer],
    [child.replace('newPage()', 'newPage(options)'),observer],
  ]) {
    const r=analyze(text,helper,'absence');
    assert.ok(r.diagnostics.length,text+helper);
    assert.deepEqual(r.findings,[]);
  }
});

const paired = `import {test,type Page as View,type BrowserContext} from '@playwright/test';
test.describe('windows',()=>{
 let screen:View;
 let current:View;
 let session:BrowserContext;
 test.beforeAll(async({browser})=>{
   session=await browser.newContext();
   screen=await session.newPage();
   current=screen;
 });
 test.afterEach(async()=>{
   const active=current || screen;
   await active.video()?.path();
 });
 test('navigate',async()=>{
   const next=session.waitForEvent('page',{timeout:1000}).catch(()=>null);
   await screen.getByRole('link').click();
   const tab=await next;
   if(tab){
     await tab.waitForLoadState('domcontentloaded');
     current=tab;
   }else{
     current=screen;
   }
   await current.waitForTimeout(80);
   await screen.waitForTimeout(20);
 });
});`;
test('paired setup and event pages give wait candidates only, even for skipped definitions',()=>{
 for(const code of [paired,paired.replace("test('navigate'","test.skip('navigate'"),
   paired.replace(',{timeout:1000}','').replace('beforeAll','beforeEach')]){
  const [,r]=analyze(code);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>[f.patternId,f.disposition,f.evidence.kind]),
   Array(2).fill(['#9','candidate','unresolved-page']));
 }
 const withSelector=paired.replace('await current.waitForTimeout(80);',"await current.click('button');");
 assert.ok(analyze(withSelector,undefined,true).diagnostics.length);
});
test('paired wait proof rejects escapes, reassignment, wrong producers and unguarded events',()=>{
 for(const [from,to] of [
  ['current:View','current:Other'],['screen:View','screen:Other'],
  ['session:BrowserContext','session:Foreign'], ['session.newPage()', 'other.newPage()'],
  ['session.waitForEvent','other.waitForEvent'],["'page',","'close',"],
  ['timeout:1000','...settings'],['()=>null','()=>custom()'],['if(tab)','if(other)'],
  ['current=tab','current=foreign'],['current=tab','if(flag) current=tab; current=other'],
  ['current=tab','patch(tab);current=tab'],['const tab','leak(next);const tab'],
  ['current=tab','current=tab; leak(current)'], ['current=tab','current=tab; current.waitForTimeout=custom'],
  ['current=tab','current=tab; screen.waitForTimeout=custom'],
  ['current=tab','current=tab; session.waitForEvent=custom'],
  ['const next=', 'mutate(session);const next='],
  ['const next=', 'const leak={session};const next='],
  ['const next=', 'const alias=session;alias.waitForEvent=custom;const next='],
  ['session=await', 'browser.newContext=custom;session=await'],
  ['current=tab','current=tab; ({current}=external)'],
  ['current=tab','current=tab; [current]=external'],
  ['current=tab','current=tab; eval(code)'],
  ['active.video()?.path()', 'external(active)'],
  ['screen=await','if(flag) screen=await'],
  ['session=await','session=other;session=await'],
  ['current=screen;', 'if(flag) current=screen;'],
 ]){
  const input=paired.replace(from,to);
  assert.notEqual(input,paired,from);
  const [,r]=analyze(input);
  assert.ok(r.diagnostics.length,to);
  assert.deepEqual(r.findings,[],to);
 }
});

test('a paired setup page only nominates a literal role and name with runtime review',()=>{
 const call="page.getByRole('button',{name:'Save draft'})";
 const input=paired.replaceAll('screen','page').replace("page.getByRole('link')",call);
 const run=text=>analyze(text,undefined,'names');
 // Optional calls are outside the direct method index.
 assert.deepEqual(run(input.replace('getByRole(', 'getByRole?.(')),{findings:[],diagnostics:[]});
 const r=run(input);
 assert.deepEqual(r.diagnostics,[]);
 assert.equal(r.findings.length,1);
 const [f]=r.findings;
 assert.deepEqual([f.patternId,f.severity,f.disposition,input.slice(f.start,f.end)],['#10c','P1','candidate',call]);
 assert.deepEqual(f.evidence,{kind:'unresolved-page',requirements:['verify-runtime-binding','verify-required-test-outcome']});
 assert.deepEqual(run(input.replace("Save draft'}","Save draft',exact:true}")),{findings:[],diagnostics:[]});
 for(const text of [
   input.replace('session.newPage()', 'foreign.newPage()'),
   input.replace('current=tab','current=other'),
   input.replace('current=page;', 'current=page;page.getByRole=other;'),
   input.replaceAll('page','original').replaceAll('current','page').replace("'original',","'page',").replace('original.getByRole','page.getByRole'),
   input.replace("'Save draft'",'label'),input.replace("'button'",'role'),
   input.replace('{name:', '{...other,name:'),
 ]){
   const bad=run(text);
   assert.ok(bad.diagnostics.length,text);
   assert.deepEqual(bad.findings,[]);
 }
});

const viewModule = `import type {Page, Locator} from '@playwright/test';
export class Panel {
  warning: Locator;
  constructor(private page: Page) { this.warning = this.page.getByTestId('warning'); }
}`;
const viewCheck = "await expect(panel.warning).not.toBeVisible();";
const viewSuite = `import {test, expect, type Page, type BrowserContext} from '@playwright/test';
import {Panel} from './helper';
test.describe('panel', () => {
  let context: BrowserContext;
  let page: Page;
  let panel: Panel;
  test.beforeAll(async ({browser}) => {
    context = await browser.newContext();
    page = await context.newPage();
    panel = new Panel(page);
  });
  test('transition', async () => {
    await expect(panel.warning).toContainText('Unavailable');
    ${viewCheck}
  });
});`;
test('a hook-created object with a pinned Locator field supplies only an absence candidate', () => {
  const r = analyze(viewSuite, viewModule, 'absence');
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f => [f.patternId, f.disposition, f.evidence]), [
    ['#4i', 'candidate', {kind:'hook-object-query',
      requirements:['verify-runtime-binding','verify-required-test-outcome']}],
  ]);
});
test('a changed field, escaped object, foreign factory or unpaired observation stays unresolved', () => {
  for (const code of [
    'panel = other;', 'panel.warning = fake;', 'patch(panel);', 'patch(panel.warning);',
    'patch(page);', 'patch(context);', 'patch(Panel);', 'patch(test);', 'patch(expect);',
    'const alias = panel;', 'page = other;', 'page.getByTestId = fake;', 'context.newPage = fake;',
    'test.use({browser: custom});', 'expect.extend(custom);',
  ]) {
    const r = analyze(viewSuite.replace(viewCheck, code + viewCheck), viewModule, 'absence');
    assert.ok(r.diagnostics.length && !r.findings.length, code);
  }
  for (const [code, helper] of [
    [viewSuite.replace('new Panel(page)', 'new Panel(fake)'), viewModule],
    [viewSuite.replace('context.newPage()', 'other()'), viewModule],
    [viewSuite.replace('context = await', 'patch(browser); context = await'), viewModule],
    [viewSuite.replace('panel = new Panel(page);', 'patch(page); panel = new Panel(page);'), viewModule],
    [viewSuite.replace('panel.warning).toContainText', 'panel.other).toContainText'), viewModule],
    [viewSuite.replace('panel = new Panel(page);', 'panel = new Panel(page); panel = new Panel(page);'), viewModule],
    [viewSuite, viewModule.replace("this.page.getByTestId('warning')", 'foreign()')],
    [viewSuite, viewModule.replace('private page: Page', 'private page: Other')],
    [viewSuite, undefined],
  ]) {
    const r = analyze(code, helper, 'absence');
    assert.ok(r.diagnostics.length && !r.findings.length, code);
  }
});

test('a declaration without a setup assignment cannot supply hook evidence', () => {
  const code = viewSuite.replace('panel = new Panel(page);', '');
  assert.deepEqual(analyze(code, viewModule, 'absence').findings, []);
});

const queryModule = viewModule.replace('warning: Locator;',
  'warning: Locator; item(name: string): Locator { return this.page.getByTestId(name); }');
const queryCheck = "await expect(panel.item('alert').first()).toBeVisible();";
const querySuite = viewSuite.replace(viewCheck, queryCheck);
const positions = (code, helper = queryModule) => analyze(code, helper)[0];
test('a pinned hook method can nominate positional selection for review only', () => {
  for (const call of ['first()', 'last()', 'nth(2)']) {
    const r = positions(querySuite.replace('first()', call));
    assert.deepEqual(r.diagnostics, []);
    assert.deepEqual(r.findings.map(f => [f.patternId, f.disposition, f.evidence]), [
      ['#10a', 'candidate', {kind:'hook-object-query',
        requirements:['verify-runtime-binding','verify-positional-selection-intent']}],
    ]);
  }
});
test('a positional hint cannot transfer from a replaced or unverified method', () => {
  for (const [from, to] of [
    [queryCheck, 'panel.item = fake; ' + queryCheck],
    [queryCheck, 'patch(panel); ' + queryCheck],
    [queryCheck, 'const alias = panel.item; ' + queryCheck],
    [queryCheck, 'patch(page); ' + queryCheck],
    [queryCheck, 'panel = new Panel(page); ' + queryCheck],
    ['expect(panel.item', 'other(panel.item'],
    ['await expect(panel.item', 'void expect(panel.item'],
    ["item('alert')", "item?.('alert')"],
    ['first()', 'nth(index)'],
    ['new Panel(page)', 'new Panel(other)'],
  ]) {
    const r = positions(querySuite.replace(from, to));
    assert.ok(r.diagnostics.length && !r.findings.length, to);
  }
  for (const value of ['fake()', 'this.page', 'flag ? this.page.getByTestId(name) : fake()']) {
    const r = positions(querySuite, queryModule.replace('this.page.getByTestId(name)', value));
    assert.ok(r.diagnostics.length && !r.findings.length, value);
  }
});

test('position evidence is local to the positional call, including negated visibility', () => {
  const code = querySuite.replace('.first()).toBeVisible()', '.first()).not.toBeVisible()');
  const r = positions(code);
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.findings.length, 1);
  const absence = analyze(code, queryModule, 'absence');
  assert.deepEqual(absence.findings, []);
  assert.ok(absence.diagnostics.length);
});

const selectedButton = "const target = panel.item('Save').first(); await target.click();";
const clickSuite = querySuite.replace(queryCheck, selectedButton);
test('a positional selection immediately consumed by a click remains a review candidate', () => {
  for (const selector of ['first()', 'last()', 'nth(0)']) {
    const r = positions(clickSuite.replace('first()', selector));
    assert.deepEqual(r.diagnostics, []);
    assert.deepEqual(r.findings.map(f => [f.patternId, f.disposition, f.evidence]), [
      ['#10a', 'candidate', {kind:'hook-object-query',
        requirements:['verify-runtime-binding','verify-positional-selection-intent']}],
    ]);
  }
});
test('positional click requires a fresh immutable binding and exactly one direct use', () => {
  for (const [from, to] of [
    ['const target', 'let target'], ['const target', 'panel.item = fake; const target'],
    ['const target', 'patch(panel); const target'], ['await target', 'target.click = fake; await target'],
    ['await target', 'pass(target); await target'], ['await target', 'await other'],
    ['await target', 'if (enabled) await target'], ['await target', 'target'],
    ['target.click()', 'target.click?.()'], ['target.click()', 'target.click(opts)'],
    ['target.click()', 'target.click(); pass({target})'],
    ['target.click()', 'target.click(); const keep = () => target'],
    ['target.click()', 'target.click(); await target.click()'],
    ["panel.item('Save')", "panel.item(...args)"],
    ['new Panel(page)', 'new Panel(custom)'],
  ]) {
    const r = positions(clickSuite.replace(from, to));
    assert.ok(r.diagnostics.length && !r.findings.length, to);
  }
});

test('a standalone numeric test timeout preserves positional evidence without permitting runner aliases', () => {
  const withSetup = line => positions(clickSuite.replace(selectedButton, line + selectedButton));
  const r = withSetup('test.setTimeout(12000);');
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.findings.length, 1);
  for (const setup of [
    'test.setTimeout(timeout);', 'test.setTimeout = fake;', 'test.setTimeout?.(12000);',
    'const saved = test.setTimeout(12000);', 'test.setTimeout(...args);', 'test.setTimeout(12000, other);',
    'const other = test; other.setTimeout(12000);',
  ]) {
    const result = withSetup(setup);
    assert.ok(result.diagnostics.length && !result.findings.length, setup);
  }
});

const positionRead = 'await expect(panel.warning.first()).toBeVisible();';
const positionAction = "await panel.warning.filter({hasText:'Ready'}).first().click();";
const fieldSuite = viewSuite.replace("await expect(panel.warning).toContainText('Unavailable');", positionRead)
  .replace(viewCheck, 'await expect(panel.warning).toHaveCount(0); ' + positionAction);
test('stored locator selection and subsequent empty count have separate review obligations', () => {
  const dom = positions(fieldSuite, viewModule);
  const absence = analyze(fieldSuite, viewModule, 'absence');
  assert.deepEqual(dom.diagnostics, []);
  assert.deepEqual(absence.diagnostics, []);
  assert.deepEqual(dom.findings.map(f => [f.patternId, f.evidence.requirements]),
    Array(2).fill(['#10a', ['verify-runtime-binding', 'verify-positional-selection-intent']]));
  assert.deepEqual(absence.findings.map(f => [f.patternId, f.evidence.requirements]),
    [['#4i', ['verify-runtime-binding', 'verify-required-test-outcome']]]);
});
test('field aliases, modified selection, and opaque filters do not supply hook evidence', () => {
  for (const [from, to] of [
    [positionRead, 'pass(panel.warning); ' + positionRead],
    [positionRead, 'const alias = panel.warning; ' + positionRead],
    [positionRead, 'panel.warning.first = custom; ' + positionRead],
    [positionRead, 'panel.warning = other; ' + positionRead],
    [positionRead, 'Object.assign(panel.warning, custom); ' + positionRead],
    ["{hasText:'Ready'}", '{...opts}'], ["{hasText:'Ready'}", '{hasText:dynamic}'],
    ["{hasText:'Ready'}", "{hasText:'Ready',has:other}"], ['.filter(', '.filter?.('],
    ['.click()', '.click(opts)'], ['.click()', '.click?.()'],
  ]) {
    const code = fieldSuite.replace(from, to);
    for (const result of [positions(code, viewModule), analyze(code, viewModule, 'absence')])
      assert.ok(result.diagnostics.length && !result.findings.length, to);
  }
});
test('a missing, conditional, negated or filtered observation cannot prove a prior visible match', () => {
  for (const read of ['', 'if(flag) ' + positionRead, positionRead.replace('.toBeVisible', '.not.toBeVisible'),
    positionRead.replace('.first()', ".filter({hasText:'Other'}).first()")]) {
    const r = analyze(fieldSuite.replace(positionRead, read), viewModule, 'absence');
    assert.ok(r.diagnostics.length && !r.findings.length, read);
  }
});

test('parenthesized count access does not inherit a direct matcher proof', () => {
  const r = analyze(fieldSuite.replace('expect(panel.warning).toHaveCount(0)',
    '(expect(panel.warning).toHaveCount)(0)'), viewModule, 'absence');
  assert.deepEqual(r.findings, []);
  assert.ok(r.diagnostics.length);
});

const prepare = `async function enter(view: View, text: string) {
  const field = view.getByLabel('Name');
  const submit = view.getByRole('button', { name: 'Submit' });
  await field.fill(text, { timeout: 100 });
  await expect(submit).toBeEnabled({ timeout: 500 });
  await submit.click();
}`;
const prepared = absent.replace('let screen:', prepare+'\nlet screen:')
  .replace(absenceRead, "await enter(screen, 'name'); "+absenceRead);
test('local locator actions preserve a shared page absence hint only', () => {
  const result = checkAbsence(prepared);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.findings.map(f => [f.patternId, f.disposition, f.evidence.kind]),
    [['#4i', 'candidate', 'hook-locator-query']]);
});
test('a local setup cannot publish, mutate or substitute the receiver', () => {
  for (const [from,to] of [
    ['view: View','view: Foreign'],
    ['timeout: 100', 'timeout: leak(view)'],
    ['timeout: 100', '...other'],
    ['timeout: 100', '[leak(view)]: 0'],
    ['timeout: 100', 'get value(){return view}'],
    ['await submit.click();','save(view);'],
    ['await submit.click();','view.getByTestId = fake;'],
    ['await submit.click();','await submit.click(view);'],
    ['await submit.click();','return submit;'],
    ['await submit.click();','await submit[method]();'],
    ['await enter(', 'enter('],
    ['await enter(', 'enter = custom; await enter('],
    ['await enter(', 'const enter = custom; await enter('],
    ['await enter(', 'await enter.call(null, '],
    ['await enter(', 'await enter?.('],
    ['await enter(', 'await enter(screen, screen); await enter('],
  ]) {
    const code = prepared.replace(from,to);
    assert.notEqual(code,prepared);
    const result = checkAbsence(code);
    assert.deepEqual(result.findings,[],code);
    assert.ok(result.diagnostics.length,code);
  }
});

test('a pinned named action helper is checked in its own module at the call site', () => {
  const use = prepared.replace(prepare, "import { enter } from './helper';");
  const helper = "import { expect, type Page as View } from '@playwright/test'; export "+prepare;
  const positive = analyze(use,helper,'absence');
  assert.deepEqual(positive.diagnostics,[]);
  assert.deepEqual(positive.findings.map(f=>[f.patternId,f.disposition]),[['#4i','candidate']]);
  for (const [text,body] of [
    [use,helper.replace('@playwright/test','other')],
    [use,helper.replace('submit.click();','submit.click(); save(view);')],
    [use,helper.replace('submit.click();','submit.click(); return () => view;')],
    [use,helper+"\npatch(expect);"],
    [use,helper.replace('expect,','fake as expect,')],
    [use.replace("import { enter }","import type { enter }"),helper],
    [use.replace('./helper','./not-pinned'),helper],
  ]) {
    const result = analyze(text,body,'absence');
    assert.deepEqual(result.findings,[],body);
    assert.ok(result.diagnostics.length,body);
  }
});

const observedVisible = "await expect(panel.warning).toBeVisible();";
const visibleSuite = viewSuite.replace("await expect(panel.warning).toContainText('Unavailable');", observedVisible);
test('a direct positive observation of a hook-created field witnesses a later absence candidate', () => {
  const r = analyze(visibleSuite, viewModule, 'absence');
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f => [f.patternId, f.disposition, f.evidence.kind]),
    [['#4i','candidate','hook-object-query']]);
});
test('visibility of a different field, in another path or after the check cannot witness absence', () => {
  for (const earlier of [
    'await expect(panel.other).toBeVisible();',
    'await expect(panel.warning).not.toBeVisible();',
    'await expect(panel.warning).toBeVisible({visible:false});',
    'expect(panel.warning).toBeVisible();',
    'if (enabled) '+observedVisible,
    'async function later() { '+observedVisible+' }',
    'await foreign(panel.warning).toBeVisible();',
    observedVisible+' patch(panel);',
  ]) {
    const r = analyze(visibleSuite.replace(observedVisible, earlier), viewModule, 'absence');
    assert.deepEqual(r.findings, [], earlier);
    assert.ok(r.diagnostics.length, earlier);
  }
  const after = analyze(visibleSuite.replace(observedVisible,'').replace(viewCheck, viewCheck+observedVisible),viewModule,'absence');
  assert.deepEqual(after.findings, []);
  assert.ok(after.diagnostics.length);
});

test('a skipped definition keeps a source-level absence candidate without assuming execution', () => {
  const code = visibleSuite.replace("test('transition'", "test.skip('transition'")
    .replace(observedVisible, 'test.setTimeout(2500); '+observedVisible);
  const r = analyze(code, viewModule, 'absence');
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f => [f.patternId, f.disposition]), [['#4i','candidate']]);
  for (const mutated of [
    code.replace('test.skip(', 'test.skip?.('),
    code.replace("skip('transition'", 'skip(flag'),
    code.replace('2500', 'unknown'),
    code.replace('test.setTimeout', 'test.setTimeout = other; test.setTimeout'),
    code.replace('test.setTimeout', 'test.skip(flag, "dynamic"); test.setTimeout'),
  ]) {
    const check = analyze(mutated, viewModule, 'absence');
    assert.deepEqual(check.findings, [], mutated);
    assert.ok(check.diagnostics.length, mutated);
  }
});

test('an independent asymmetric matcher does not escape the assertion binding', () => {
  const withUse = expr => analyze(visibleSuite.replace(observedVisible, 'const shape = {id: '+expr+'}; '+observedVisible), viewModule, 'absence');
  const good = withUse('expect.any(String)');
  assert.deepEqual(good.diagnostics, []);
  assert.deepEqual(good.findings.map(f => f.patternId), ['#4i']);
  for (const expr of ['expect.any','expect.any?.(String)','expect.any(custom)','expect.any(String, extra)','expect.any = custom']) {
    const result = withUse(expr);
    assert.ok(result.diagnostics.length, expr);
    assert.deepEqual(result.findings, [], expr);
  }
});

const scopedHook = `import {test,type BrowserContext,type Page} from '@playwright/test';
import {make} from './helper';
test.describe('reports',()=>{
  let screen: Page;
  let ctx: BrowserContext;
  test.beforeAll(async ({browser})=>{
    ctx=await make(browser);
    screen=await ctx.newPage();
  });
  test('read',async()=>{
    const first=screen.getByText('Title').first();
    const nested=screen.locator('li').filter({has:screen.locator('a')}).nth(1);
    const last=screen.locator('li').filter({hasText:'Ready'}).last();
  });
  test.afterAll(async()=>{await ctx.close();});
});`;
const scopedFactory = `import type {Browser,BrowserContext} from '@playwright/test';
export async function make(b: Browser): Promise<BrowserContext>{return b.newContext();}`;
test('a suite-local hook supports positional review with explicit runtime obligations',()=>{
  const [dom]=analyze(scopedHook,scopedFactory);
  assert.deepEqual(dom.diagnostics,[]);
  assert.deepEqual(dom.findings.map(f=>[f.line,f.patternId,f.disposition,f.evidence]),[11,12,13].map(n=>
    [n,'#10a','candidate',{kind:'hook-locator-query',requirements:['verify-runtime-binding','verify-positional-selection-intent']}]));
});
test('hook position evidence requires the same owner, isolated setup and supported queries',()=>{
  for (const [from,to] of [
    ["getByText('Title')", "getByText(read())"], ["locator('a')", "locator(read())"],
    ["locator('li')", "locator('li', options)"],
    ['has:screen.', 'has:other.'],['has:screen.', 'has:screen?.'],
    ['hasText:\'Ready\'','hasText:read()'],['.nth(1)', '.nth(...args)'],
    ['.nth(1)', '.nth?.(1)'],['getByText(\'Title\')','getByText(...args)'],
    ['ctx.newPage()', 'other.newPage()'], ['make(browser)', 'make(other)'],
    ['screen=await', 'if(enabled) screen=await'],['screen=await', 'screen=fake;screen=await'],
    ['const first=', 'patch(screen);const first='], ['const first=', 'screen.getByText=fake;const first='],
    ['const first=', 'patch(ctx);const first='], ['ctx=await', 'patch(browser);ctx=await'],
    ['const first=', 'new Foreign(screen);const first='],
  ]) {
    const code=scopedHook.replace(from,to);
    assert.notEqual(code,scopedHook);
    const [dom]=analyze(code,scopedFactory);
    assert.ok(dom.diagnostics.length,to);
    assert.ok(dom.findings.length<3,to);
  }
  for(const factory of [undefined,scopedFactory.replace('@playwright/test','other'),scopedFactory.replace('Promise<BrowserContext>','Promise<Foreign>')]){
    const [dom]=analyze(scopedHook,factory);
    assert.deepEqual(dom.findings,[]);
    assert.ok(dom.diagnostics.length);
  }
});
