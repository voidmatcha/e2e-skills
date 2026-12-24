// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createScope } from '../src/scope.mjs';
import { assertions } from '../src/assertions.mjs';
import { collections } from '../src/collections.mjs';
function run(text, name = 'case.spec.ts') {
  const filename = '/pinned/' + name, bytes = Buffer.from(text);
  const manifest = { schema: 'node-candidate-inventory-v1', complete: true, errors: [],
    root: { canonical: '/pinned', kind: 'directory' }, candidates: [{ path: filename,
      identity: { size: String(bytes.length), sha256: createHash('sha256').update(bytes).digest('hex') } }] };
  return collections(bytes, filename, { scope: createScope({ manifest, sources: new Map([[filename, bytes]]) }) });
}
const sample = (value, use, extra = '') => run(`import {test,expect} from '@playwright/test';
async function helper(p) {
  const row = p.locator('tr').nth(0);
  ${extra}
  return ${value};
}
test('rows', async ({page}) => {
  ${use}
  await expect(target.locator('img')).toHaveCount(0);
});`);
const read = 'const {row: target} = await helper(page);';
test('awaited closed helper supports direct and destructured locator fields', () => {
  for (const use of [read, 'const result = await helper(page); const target = result.row;']) {
    const r = sample('{row}', use);
    assert.deepEqual(r.diagnostics, []);
    assert.deepEqual(r.findings.map(f => [f.patternId, f.line, f.disposition]), [['#4i', 9, 'candidate']]);
  }
});
for (const [name, value, use = read, extra] of [
  ['thenable', '{row, then: other}'], ['prototype', '{row, __proto__: other}'],
  ['spread', '{row, ...other}'], ['duplicate', '{row, row}'],
  ['mixed returns', '{row}', read, 'if (cond) return {row: other};'],
  ['unawaited', '{row}', 'const {row: target} = helper(page);'],
  ['escaped', '{row}', 'const r = await helper(page); mutate(r); const target = r.row;'],
  ['overwritten', '{row}', 'const r = await helper(page); r.row = other; const target = r.row;'],
  ['untrusted call', '{row}', 'await helper(other); ' + read],
]) test('no locator proof for ' + name, () => {
  const r = sample(value, use, extra);
  assert.equal(r.findings.length, 0);
  assert.ok(r.diagnostics.length);
});
test('await preserves a pinned synchronous helper returning a fresh Locator', () => {
  const check = body => run(`import {test,expect} from '@playwright/test';
export function rows(p){ ${body} }
test('rows',async ({page}) => {
  const items = await rows(page);
  await expect(items).toHaveCount(0);
});`);
  assert.deepEqual(check("return p.locator('tr');").findings.map(f => [f.line, f.patternId]), [[5, '#4i']]);
  for (const body of ["return {then: other};", "if(flag) return other; return p.locator('tr');"]) {
    const r = check(body);
    assert.equal(r.findings.length, 0);
    assert.ok(r.diagnostics.length);
  }
});

const sourceHelper = `import {expect, type Page} from '@playwright/test';
export async function open(p: Page) {
  await p.goto('/settings');
  const panel=p.getByTestId('panel');
  await expect(panel).toBeVisible({timeout:2000});
  return panel;
}`;
const sourceSpec = `import {test,expect} from '@playwright/test';
import {open as show} from './open';
test('panel',async({page})=>{
 const panel=await show(page);
 await expect(panel.getByText('error')).toHaveCount(0);
});`;
function crossFile(helper=sourceHelper,spec=sourceSpec, detector=collections, bridge){
 const file='/pinned/a.spec.ts', bytes=Buffer.from(spec);
 const sources=new Map([[file,bytes],['/pinned/open.ts',Buffer.from(helper)]]);
 if (bridge) sources.set("/pinned/bridge.ts", Buffer.from(bridge));
 const candidates=[...sources].map(([path,b])=>({path,identity:{
  size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
 const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],
   root:{canonical:'/pinned',kind:'directory'},candidates};
 return detector(bytes,file,{scope:createScope({manifest,sources})});
}
test('awaited imported helpers return a fresh query after a visibility check',()=>{
 for(const helper of [sourceHelper,sourceHelper.replace('return panel;', "return p.locator('li');")]){
  const r=crossFile(helper);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>[f.patternId,f.line]),[['#4i',5]]);
 }
});
for(const [why,from,to] of [
 ['any parameter','p: Page','p: any'],
 ['local type','p: Page','p: LocalPage'],
 ['replaced then','return panel;', 'panel.then=other;return panel;'],
 ['escaped','return panel;', 'expose(panel);return panel;'],
 ['shorthand','return panel;', 'expose({panel});return panel;'],
 ['mixed','return panel;', 'if(flag)return custom;return panel;'],
 ['bare','return panel;', 'if(flag)return;return panel;'],
 ['fake matcher','toBeVisible','mutate'],
 ['shadow matcher','await expect','const expect=fake;await expect'],
 ['patched matcher','await expect','expect.extend(patch);await expect'],
 ['patched root','await p.goto','p.getByTestId=custom;await p.goto'],
 ['escaped root','await p.goto','patch({p});await p.goto'],
 ['indirect root','await p.goto','patch(arguments[0]);await p.goto'],
 ['custom root','p.getByTestId','factory'],
 ['generator','function open','function* open'],
 ['frame','p.getByTestId','p.frameLocator'],
]) test('no awaited query proof for '+why,()=>{
 const helper=sourceHelper.replace(from,to);
 assert.notEqual(helper,sourceHelper);
 const r=crossFile(helper);
 assert.deepEqual(r.findings,[]);
 assert.ok(r.diagnostics.length);
});
test('the asynchronous call itself and a foreign argument are not proven Locators',()=>{
 for(const code of [sourceSpec.replace('await show','show'),sourceSpec.replace('show(page)','show(other)'),
    sourceSpec.replace('show(page)','show(...args)')]){
  assert.deepEqual(crossFile(sourceHelper,code).findings,[]);
 }
});
test('an unrelated poll does not change the official visibility check',()=>{
 const other="async function poll(){await expect.poll(()=>1).toBe(1);}";
 assert.equal(crossFile(sourceHelper+other).findings.length,1);
 for(const addition of ["expect.poll=custom;","expect.extend(custom);","patch({expect});","const alias=expect;alias.extend(custom);"])
  assert.ok(crossFile(sourceHelper+other+addition).diagnostics.length,addition);
});
test('a cached awaited summary does not prove the promise or vice versa',()=>{
 const sync="await expect(show(page).getByText('error')).toHaveCount(0);";
 for(const code of [sourceSpec.replace('const panel=',sync+'\n const panel='),
                    sourceSpec.replace('});',sync+'\n});')]){
  const result=crossFile(sourceHelper,code);
  assert.equal(result.findings.length,1);
  assert.equal(result.findings[0].start,code.indexOf('expect(panel.'));
 }
});

const repeatedResult = sourceHelper.replace('return panel;', `
  if (compact) {
    await expect(panel).toContainText(/ready/i);
    return panel;
  }
  await expect(panel).toContainText('loaded');
  return panel;`);
const geometry = sourceSpec.replace("await expect(panel.getByText('error')).toHaveCount(0);",
  "const box=await panel.boundingBox(); expect(box).not.toBeNull(); expect(box!.x).toBeGreaterThanOrEqual(0);");
test('multiple exits prove only the awaited geometry data and retain the position review', () => {
  for (const helper of [repeatedResult, repeatedResult.replace(/await expect\(panel\)\.toContainText[^;]+;/g, '')]) {
    const report = crossFile(helper, geometry, assertions);
    assert.deepEqual(report.diagnostics, []);
    assert.deepEqual(report.findings.map(f => f.patternId), ['#4a']);
    assert.ok(crossFile(helper).diagnostics.length);
  }
});
test('geometry evidence requires an intact local result and proven argument', () => {
  for (const change of ['patch(panel);', 'const alias=panel;', 'panel.boundingBox=fake;', 'save({panel});']) {
    const spec = geometry.replace('const box=', change+'const box=');
    assert.ok(crossFile(repeatedResult, spec, assertions).diagnostics.length, change);
  }
  for (const arg of ['other','...args','']) {
    assert.ok(crossFile(repeatedResult, geometry.replace('show(page)', 'show('+arg+')'), assertions).diagnostics.length);
  }
});
test('a nested return, an untrusted check or a changed branch keeps the locator unresolved', () => {
  for (const [from,to] of [
    ['return panel;', 'return other;'],
    ['return panel;', 'return;'],
    ['return panel;', 'panel.then = fake; return panel;'],
    ['return panel;', 'save({panel}); return panel;'],
    ['return panel;', 'const leak = () => { return panel; }; return panel;'],
    ['return panel;', 'if (other) return panel.then; return panel;'],
    ['toContainText(/ready/i)', 'custom(/ready/i)'],
    ['toContainText(/ready/i)', 'toContainText(other)'],
    ['toContainText(/ready/i)', 'toContainText(...args)'],
    ['toContainText(/ready/i)', 'toContainText(/ready/i, options)'],
    ['await expect(panel).toContainText', 'expect(panel).toContainText'],
    ['await expect(panel).toContainText', 'await foreign(panel).toContainText'],
  ]) {
    const changed = repeatedResult.replace(from, to);
    assert.notEqual(changed, repeatedResult);
    const report = crossFile(changed, geometry, assertions);
    assert.ok(report.diagnostics.length, to);
    assert.deepEqual(report.findings.map(f => f.patternId), ['#4a']);
  }
});

const bridge = "export { expect } from '@playwright/test';";
const inlinePage = sourceHelper.replace("import {expect, type Page} from '@playwright/test';",
  "import {expect} from './bridge';").replace('p: Page', "p: import('@playwright/test').Page");
const children = geometry.replace('const box=await panel.boundingBox();', `
 const list = panel.getByTestId('items');
 const row = list.getByRole('button', {name:/go/});
 await list.evaluate(el => el.scrollHeight);
 await expect.poll(() => list.evaluate(el => el.scrollHeight)).toBeGreaterThan(0);
 const box = await row.boundingBox();`);
test('geometry follows immutable queries through a pinned direct matcher re-export', () => {
  for (const spec of [geometry, children]) {
    const r = crossFile(inlinePage, spec, assertions, bridge);
    assert.deepEqual(r.diagnostics, []);
    assert.deepEqual(r.findings.map(f=>f.patternId), ['#4a']);
  }
});
test('geometry rejects unproven re-exports, type-only origins and escaped child queries', () => {
  const check = (helper, spec, reexport, label) => {
    const r = crossFile(helper, spec, assertions, reexport);
    assert.ok(r.diagnostics.length, label);
  };
  for (const bad of [undefined, "export const expect = fake;", bridge.replace('export', 'export type'),
    bridge.replace('expect', 'custom as expect'), bridge.replace('@playwright/test', 'custom'),
    bridge + "import {expect as e} from '@playwright/test'; e.extend(extra);", bridge+bridge])
    check(inlinePage, children, bad, String(bad));
  for (const bad of [inlinePage.replace('@playwright/test', 'fake'), inlinePage.replace('.Page', '.Other'),
    inlinePage.replace('await expect','expect.extend(extra);await expect')])
    check(bad, children, bridge, bad);
  for (const bad of ['save(row);','save({list});','row.boundingBox = fake;', 'list.getByRole = fake;',
    'panel.getByTestId = fake;', 'const alias = panel;', 'patch(list);'])
    check(inlinePage, children.replace('const box =', bad+'const box ='), bridge, bad);
  for (const [from,to] of [['show(page)', 'show(custom)'], ['list.getByRole', 'list.fake'],
    ['list.getByRole', 'list?.getByRole'], ['const row', 'let row'], ['panel.getByTestId', 'factory']])
    check(inlinePage, children.replace(from,to), bridge, to);
});

const queryRecord = `import type { Page } from '@playwright/test';
export function open(p: Page) {
  const root = p.getByTestId('panel');
  return { root, confirm: root.getByRole('button', { name: /confirm/i }) };
}`;
const recordSpec = geometry.replace('await show(page)', 'show(page)')
  .replace('panel.boundingBox()', 'panel.confirm.boundingBox()')
  .replace('const box=', 'await expect(panel.root).toHaveCount(1); const box=')
  .replace('});', 'await panel.confirm.tap(); });');
test('fresh locator record fields yield nullable geometry and keep signed coordinate review', () => {
  const r = crossFile(queryRecord, recordSpec, assertions);
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f => f.patternId), ['#4a']);
});
test('uncertain query records keep the geometry obligation', () => {
  for (const [from, to] of [['const root', 'let root'], ['return {', 'patch(root); return {'],
    ['return {', 'return { ...extra,'], ['root, confirm:', 'root, confirm: fake, confirm:'],
    ['root, confirm:', 'root, get confirm() { return fake; }, other:'], ['root.getByRole', 'fake.getByRole'],
    ['root.getByRole', 'root?.getByRole'], ['/confirm/i', 'patch(root)'], ['function open', 'async function open']])
    assert.ok(crossFile(queryRecord.replace(from, to), recordSpec, assertions).diagnostics.length, to);
  for (const change of ['patch(panel);', 'patch({panel});', 'const alias = panel.confirm;',
    'panel.confirm = fake;', 'panel.confirm.boundingBox = fake;', 'panel[x] = fake;', 'later(() => patch(panel));'])
    assert.ok(crossFile(queryRecord, recordSpec.replace('const box=', change+'const box='), assertions).diagnostics.length, change);
  for (const [from,to] of [['show(page)', 'show(fake)'], ['show(page)', 'show(...args)'],
    ['show(page)', 'show?.(page)'], ['show(page)', 'fakeRecord'],
    ['panel.confirm.boundingBox', 'panel.missing.boundingBox'], ['const panel', 'let panel']])
    assert.ok(crossFile(queryRecord, recordSpec.replace(from,to), assertions).diagnostics.length, to);
});

const prepared = sourceHelper.replace("import {expect, type Page} from '@playwright/test';",
  "import type {Page} from '@playwright/test'; import {expect} from './bridge';")
  .replace('export async function open', 'async function query') + `
export async function open(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto('/reports');
  await page.waitForLoadState('networkidle');
  expect(errors).toEqual([]);
  return query(page);
}`;
test('a setup helper can forward an intact Page to an awaited query', () => {
  const r = crossFile(prepared, sourceSpec, collections, bridge);
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f=>[f.patternId,f.line]), [['#4i',5]]);
});
test('a changed helper, listener, matcher or argument preserves uncertainty', () => {
  for (const [from,to] of [
    ['query(page)', 'query(other)'], ['query(page)', 'query(...args)'],
    ['query(page)', 'open(page)'], ['query(page)', 'query(page).then(other)'],
    ['return query', 'query = other;return query'],
    ['return query', 'if (flag) return other;return query'],
    ['return query', 'patch({page});return query'],
    ['err.message', 'patch(page)'], ['err.message', 'patch(arguments[0])'],
    ['err.message', 'page.getByTestId = fake'], ['pageerror','request'],
    ['return panel;', 'panel.then = fake;return panel;'],
  ]) {
    const code = prepared.replace(from,to);
    assert.notEqual(code, prepared);
    const r = crossFile(code,sourceSpec,collections,bridge);
    assert.ok(r.diagnostics.length,to);
    assert.deepEqual(r.findings,[],to);
  }
  for (const bad of [undefined, bridge.replace('expect','custom as expect'), bridge+bridge])
    assert.ok(crossFile(prepared,sourceSpec,collections,bad).diagnostics.length);
});

import { domQueries } from '../src/dom-queries.mjs';
const innerQuery = `import {expect, type Page} from '@playwright/test';
async function find(p: Page, text: string) {
  return p.getByLabel(text, {exact:true}).first();
}
export async function open(p: Page, title: string) {
  const card = await find(p, title);
  await expect(card).toBeVisible();
  await card.getByRole('button').click();
  const panel = p.getByRole('dialog');
  await expect(panel).toBeVisible();
  return panel;
}`;
const outerUse = sourceSpec.replace('show(page)', "show(page,'Settings')")
  .replace("await expect(panel.getByText('error')).toHaveCount(0);", "await panel.getByRole('switch').first().click();");
test('a closed query may borrow the root before a fresh awaited Locator is returned', () => {
  for (const helper of [innerQuery,innerQuery.replace('.first()', '.nth(0)'),
      innerQuery.replace('find(p, title)',"find(p, 'fixed')")]) {
    const r = crossFile(helper,outerUse,domQueries);
    assert.deepEqual(r.diagnostics,[]);
    assert.deepEqual(r.findings.map(f=>[f.patternId,f.line,f.disposition]),[['#10a',5,'candidate']]);
  }
});
test('a borrowed root needs a read-only inner chain and the original call-site binding', () => {
  for (const [from,to] of [
    ['return p.getByLabel','mutate(p); return p.getByLabel'],
    ['return p.getByLabel','p.getByRole = other; return p.getByLabel'],
    ['return p.getByLabel','return fake.getByLabel'],
    ['p.getByLabel(text','p.getByLabel(change(p)'],
    ['exact:true','exact:change(p)'],
    ['exact:true','exact:change(arguments)'],
    ['.first()', '.nth(change(p))'],
    ['.first()', '.first?.()'],
    ['.first()', '.then(change)'],
    ['p.getByLabel','p.frameLocator'],
    ['async function find','async function* find'],
    ['text: string','text = change(p)'],
    ['find(p, title)', 'find(p,...args)'],
    ['find(p, title)', 'find(p, p)'],
    ['find(p, title)', 'find(p, mutate(p))'],
    ['await find', 'await find?.bind(null)(p); await find'],
    ['const card =', 'find = other; const card ='],
    ['return panel;', 'panel.then = custom; return panel;'],
    ['return panel;', 'leak(p); return panel;'],
  ]) {
    const helper=innerQuery.replace(from,to);
    assert.notEqual(helper,innerQuery);
    const r = crossFile(helper,outerUse,domQueries);
    assert.deepEqual(r.findings,[],to);
    assert.ok(r.diagnostics.length,to);
  }
  for (const code of [outerUse.replace('show(page','show(foreign'),outerUse.replace('await show','show')])
    assert.deepEqual(crossFile(innerQuery,code,domQueries).findings,[]);
});
test('a borrowed Locator cannot be used as a back door to replace the Page', () => {
  for (const change of ['card.page().getByRole = fake;', 'mutate(card);', 'mutate({card});',
    'card.getByRole = other;', 'const alias = card;', 'void card.page();']) {
    const r = crossFile(innerQuery.replace('const panel',change+' const panel'),outerUse,domQueries);
    assert.deepEqual(r.findings,[],change);
    assert.ok(r.diagnostics.length,change);
  }
});
test('a negative assertion on the returned query stays a candidate only', () => {
  const code=sourceSpec.replace('show(page)', "show(page,'Dialog')");
  const r=crossFile(innerQuery,code);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>[f.patternId,f.disposition]),[['#4i','candidate']]);
  const unsafe=crossFile(innerQuery.replace('return panel;', 'patch(panel); return panel;'),code);
  assert.deepEqual(unsafe.findings,[]);
  assert.ok(unsafe.diagnostics.length);
});
