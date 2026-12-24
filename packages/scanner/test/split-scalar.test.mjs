// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createScope } from '../src/scope.mjs';
import { assertions } from '../src/assertions.mjs';
function run(text) {
 const filename='/pinned/case.spec.ts',bytes=Buffer.from(text);
 const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],root:{canonical:'/pinned',kind:'directory'},candidates:[{path:filename,identity:{size:String(bytes.length),sha256:createHash('sha256').update(bytes).digest('hex')}}]};
 return assertions(bytes,filename,{scope:createScope({manifest,sources:new Map([[filename,bytes]])})});
}
const text = `import {test,expect} from '@playwright/test';
test('link', async ({page})=>{
  const href = await page.locator('a').first().getAttribute('href');
  const id = href?.split('/').pop();
  expect(id, 'link id').toBeTruthy();
  await page.goto(\`/doc/\${id}\`);
});`;
test('a fresh split of a proven string yields scalar end elements', () => {
  for(const method of ['pop','shift'])
    assert.deepEqual(run(text.replace('pop',method)),{findings:[],diagnostics:[]});
});
test('no proof for custom splitters, escaped arrays or patched methods', () => {
  for (const example of [
    text.replace("'/')","separator)"),
    text.replace("page.locator('a').first()","unknown"),
    text.replace('const href', 'Object.getPrototypeOf([]).pop=custom; const href'),
    text.replace('const href', 'Array.prototype.pop=custom; const href'),
    text.replace('const href', 'String.prototype.split=custom; const href'),
    text.replace('const id = href?.split(\'/\').pop()', "const pieces=href?.split('/'); pieces.push(page.locator('x')); const id=pieces.pop()"),
    text.replace('const href = await', 'let href = await').replace('const id', 'href=custom; const id'),
  ]) assert.ok(run(example).diagnostics.length,example);
});
test('a real locator remains a #4f finding',()=>{
  assert.ok(run(text.replace("href?.split('/').pop()", "page.locator('a')")).findings.some(f=>f.patternId==='#4f'));
});

const predicate = `import {test,expect} from '@playwright/test';
test('membership', async ({page})=>{
  const values = new Set(await readValues());
  expect(values.has('a')).toBeTruthy();
  expect(values.has('b')).not.toBeFalsy();
  expect(Array.isArray(await readValues())).toBeTruthy();
});`;
test('boolean membership checks are meaningful even for opaque input data',()=>{
  assert.deepEqual(run(predicate),{findings:[],diagnostics:[]});
});
for(const [what,patch] of [
  ['shadowed Set','const Set=fake;'],
  ['shadowed Array','const Array=fake;'],
  ['constructor alias','const C=Array; C.isArray=fake;'],
  ['prototype alias','const proto=Set.prototype; proto.has=fake;'],
  ['global replacement','globalThis.Array = fake;'],
  ['reflection','Object.getPrototypeOf(new Set()).has=fake;'],
  ['dynamic lexical scope','eval(code);'],
]) test(what+' leaves the predicate unresolved',()=>{
  assert.ok(run(predicate.replace('const values',patch+' const values')).diagnostics.length);
});
for(const [what,patch] of [
  ['replacement','values.has = fake;'],
  ['constant alias','const other = values; other.has = fake;'],
  ['shorthand escape','replace({values});'],
  ['deferred escape','later(()=>replace(values));'],
  ['computed mutation','values[key] = fake;'],
]) test(what+' invalidates Set membership proof',()=>{
  assert.ok(run(predicate.replace('expect(values',patch+' expect(values')).diagnostics.length);
});
test('nullness and real Locator subjects keep their own proof paths',()=>{
  assert.ok(run(predicate.replaceAll('toBeTruthy','toBeDefined')).diagnostics.length);
  assert.ok(run(predicate.replace("values.has('a')","page.getByTestId('item')")).findings.some(f=>f.patternId==='#4f'));
});
test('an unresolved type-only Array reference does not replace the runtime constructor',()=>{
  const typed = 'type Values = Array<unknown>;\n'+predicate;
  assert.deepEqual(run(typed),{findings:[],diagnostics:[]});
  for (const change of ['Array.isArray = fake;', 'Object.assign(Array,{isArray:fake});',
    'const Array = other;', 'const ref = Array; use(ref);','globalThis.Array = other;'])
    assert.ok(run(typed.replace('const values',change+' const values')).diagnostics.length);
});

const grouped = `import {test,expect} from '@playwright/test';
test('area', async ({page}): Promise<void> => {
  const loc = page.locator('a');
  const [box] = await Promise.all([loc.boundingBox()]);
  expect(box).not.toBeNull();
});`;
test('a type-only Promise name preserves the joint data proof',()=>{
  assert.deepEqual(run(grouped),{findings:[],diagnostics:[]});
});
for(const [name,value] of [
  ['direct patch','Promise.all=custom;'],
  ['constructor alias','const P=Promise; P.all=custom;'],
  ['shadowed constructor','const Promise=custom;'],
  ['dynamic replacement','eval(code);'],
  ['reflection','Object.assign(Promise, {all: custom});'],
]) test(name+' prevents grouped reads from proving a scalar',()=>{
  assert.ok(run(grouped.replace('const loc',value+' const loc')).diagnostics.length);
});
test('a grouped Locator never inherits the bounding box evidence',()=>{
  const result=run(grouped.replace('loc.boundingBox()', 'loc'));
  assert.ok(result.diagnostics.length || result.findings.some(f=>f.patternId==='#4f'));
});

const withBrowserCode = code => grouped.replace('const loc',code+' const loc');
test('browser window reads are separate from the test Promise constructor',()=>{
  for (const body of [
    "await page.evaluate(() => window.innerWidth);",
    "async function read(view:Page){return view.evaluate(() => window.innerWidth);} await read(page);",
    "await page.addInitScript(() => window.localStorage.setItem('a','b'));",
    "await page.evaluate(() => (window as unknown as View).layout);",
  ]) assert.deepEqual(run(withBrowserCode(body)),{findings:[],diagnostics:[]});
});
for (const [name,code] of [
  ['late constructor patch','page.evaluate(() => window.innerWidth); Promise.all = fake;'],
  ['patched through alias','const p=page; p.evaluate=fake; page.evaluate(() => window.innerWidth);'],
  ['computed invocation',"page['evaluate'](() => window.innerWidth);"],
  ['indirect callback','const read=()=>window.innerWidth; page.evaluate(read);'],
  ['unproven object','other.evaluate(() => window.innerWidth);'],
  ['wrong argument','page.evaluate(() => 1,window.innerWidth);'],
  ['host window','read(window);'],
  ['inline write','window.Promise.all = custom;'],
  ['mixed realms','page.evaluate(() => window.innerWidth); change(window);'],
  ['patched evaluation','page.evaluate = fake; page.evaluate(() => window.innerWidth);'],
  ['optional call','page.evaluate?.(() => window.innerWidth);'],
  ['type only','async function read(view:Page){await view.evaluate(() => window.innerWidth);}'],
  ['ambiguous helper','function read(view){view.evaluate(() => window.innerWidth);} read(page); read(other);'],
]) test(name+' cannot establish separation of globals',()=>{
  assert.ok(run(withBrowserCode(code)).diagnostics.length);
});

const controls = `import {test,expect} from '@playwright/test';
test('controls',async({page})=>{
  for(const control of [page.getByTestId('ok'),page.locator('button')]){
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
  }
});`;
test('all direct Locator queries in a fresh for-of list yield nullable rectangles',()=>{
  assert.deepEqual(run(controls),{findings:[],diagnostics:[]});
});
test('unknown iteration, non-Locators, and escaped controls retain uncertainty',()=>{
  for(const code of [
    controls.replace('page.locator', 'page.frameLocator'),
    controls.replace('page.locator', 'page?.locator'),
    controls.replace("page.locator('button')", "page.locator(...args)"),
    controls.replace("page.locator('button')", 'fake'),
    controls.replace("page.locator('button')", '...others'),
    controls.replace("page.locator('button')", ','),
    controls.replace("page.locator('button')", 'page'),
    controls.replace('for(', 'Array.prototype[Symbol.iterator]=custom; for('),
    controls.replace('for(', 'for await('),
    controls.replace('const control','let control'),
    controls.replace('const box','rewrite({control}); const box'),
    controls.replace('const box','control.boundingBox=custom; const box'),
    controls.replace('const box','const other=control; other.boundingBox=custom; const box'),
  ]) assert.ok(run(code).diagnostics.length,code);
});

const fetched = `import {test,expect} from '@playwright/test';
let key: string;
test.beforeAll(async()=>{
  const reply = await fetch('/records',{method:'POST'});
  expect(reply.ok).toBe(true);
  const payload = (await reply.json()) as {key:string};
  key = payload.key;
  expect(key).toBeTruthy();
});`;
test('a checked property just read from a fresh native fetch body may be absent',()=>{
 for(const code of [fetched,fetched.replace('let key: string;', '').replace('key =','const key =')])
  assert.deepEqual(run(code),{findings:[],diagnostics:[]});
});
test('alternate producers, intervening mutation and escape retain the gap',()=>{
 for(const code of [
  fetched.replace('let key','const fetch = fake;let key'),
  fetched.replace('let key','globalThis.fetch = custom;let key'),
  fetched.replace('let key','Response.prototype.json = custom;let key'),
  fetched.replace('let key','const host=globalThis;host.fetch=custom;let key'),
  fetched.replace('await fetch','fetch'),
  fetched.replace('await reply','reply'),
  fetched.replace('reply.json()', 'reply.custom()'),
  fetched.replace('reply.json()', 'reply.json(revive)'),
  fetched.replace('const payload','patch({reply});const payload'),
  fetched.replace('const payload','reply.json = custom; const payload'),
  fetched.replace('key = payload', 'mutate(payload);key = payload'),
  fetched.replace('key = payload', 'if (ready) key = payload'),
  fetched.replace('expect(key)','key = fake;expect(key)'),
  fetched.replace('expect(key)','defer(()=>expect(key).toBeTruthy()); return; expect(other)'),
  fetched.replace('payload.key','payload[keyName()]'),
 ]) {
   const r=run(code);
   assert.ok(r.diagnostics.length||r.findings.length,code);
 }
});
test('the JSON proof applies only to the immediately following check',()=>{
 const code=fetched.replace('expect(key).toBeTruthy();',
   'expect(key).toBeTruthy(); key = other; expect(key).toBeTruthy();');
 const r=run(code);
 assert.equal(r.diagnostics.length,1);
 assert.equal(r.diagnostics[0].start,code.lastIndexOf('key)'));
});
test('response method replacement through computed prototype paths keeps a gap',()=>{
 for (const patch of ["Response['proto'+'type'].json=custom;", "Reflect.get(Response, name).json=custom;"])
   assert.ok(run(fetched.replace('let key',patch+' let key')).diagnostics.length,patch);
});
test('explicitly erased imports do not touch the native response constructor',()=>{
 for(const prefix of ["import {type Response} from './types';","import type {Response} from './types';"])
   assert.deepEqual(run(prefix+'function helper(r:Response){}\n'+fetched),{findings:[],diagnostics:[]});
 for(const prefix of ["import {Response} from './client';","import type {Response} from './types'; Response.prototype.json=custom;"])
   assert.ok(run(prefix+'\n'+fetched).diagnostics.length);
});

const capture = `import {test,expect} from '@playwright/test';
let saved: string;
test('route',async({page})=>{
 const href=page.url();
 const parts=href.match(/item-(.+)$/);
 expect(parts).not.toBeNull();
 saved=(parts as RegExpMatchArray)[1];
});`;
test('storing a numeric regexp capture does not hand out the match array',()=>{
 for(const code of [capture,capture.replace('(parts as RegExpMatchArray)[1]', 'parts![0]')])
  assert.deepEqual(run(code), {findings:[],diagnostics:[]});
});
test('unknown matchers, non-scalar projections and writes remain unresolved',()=>{
 for (const [from,to] of [
  ['[1]', '[key]'], ['[1]', "['groups']"], ['[1]', ''],
  ['/item-(.+)$/','custom'], ['page.url()', 'other.url()'],
  ['const href', 'patch(page);const href'],
  ['const href', 'page.url = fake;const href'],
  ['const href', 'String.prototype.match = fake;const href'],
  ['const href', 'RegExp.prototype[Symbol.match]=fake;const href'],
  ['expect(parts)', 'patch(parts);expect(parts)'],
  ['expect(parts)', 'parts[1]=other;expect(parts)'],
  ['expect(parts)', 'parts.push(other);expect(parts)'],
 ]) {
  const code=capture.replace(from,to);
  assert.notEqual(code,capture);
  assert.ok(run(code).diagnostics.length,code);
 }
});
const editor = `import type { Page } from '@playwright/test';
const opts={base:'/demo'};
class Editor {
 constructor(protected page: Page, private config: Options) {}
 async edit(rows: Row[]) {
  for (const row of rows) {
   switch (row.kind) {
    case 'toggle':
      await this.toggle(row.enabled as boolean);
      break;
    default: await this.fill(row.value);
   }
  }
 }
 async fill(v: string){ await this.page.locator('input').fill(v); }
 async toggle(v: boolean){ const checkbox=this.page.getByRole('checkbox'); await checkbox.setChecked(v); }
 async ready(re?: RegExp){
   if (re) { await expect(this.page.locator('button').filter({hasText:re})).toBeVisible(); }
   else { await expect(this.page.getByRole('button')).toBeVisible(); }
   await expect(this.page).not.toHaveURL(/blank/);
   await expect(this.page).toHaveURL(new RegExp(this.config.base));
 }
}` + capture.replace('const href',`
 const editor=new Editor(page,opts);
 await editor.edit([{value:'abc'}]);
 await editor.ready(/save/);
 const href`);
test('page object UI methods and URL assertions preserve a numeric capture',()=>{
 assert.deepEqual(run(editor),{findings:[],diagnostics:[]});
});
test('every page object branch and constructor must preserve the URL read',()=>{
 for(const [from,to] of [
  ['const checkbox=', 'this.page.url=fake;const checkbox='],
  ['const checkbox=', 'external(this.page);const checkbox='],
  ['const checkbox=', 'external(this);const checkbox='],
  ['this.toggle(row.enabled as boolean)', 'patch(this.page)'],
  ['if (re)', 'if (patch(this.page))'],
  ['toHaveURL(/blank/)', 'custom(/blank/)'],
  ['await editor.edit', 'patch(editor);await editor.edit'],
  ['class Editor', 'function RegExp(){return other;}class Editor'],
  ['class Editor', 'external(opts);class Editor'],
  ['protected page: Page', 'protected page: any'],
 ]) {
  const code=editor.replace(from,to);
  assert.notEqual(code,editor);
  assert.ok(run(code).diagnostics.length,code);
 }
});
test('a loop over an opaque iterable cannot prove a page object safe',()=>{
 for(const replacement of ['rows','makeRows()','[{get value(){return other;}}]','[{...row}]']) {
  const code=editor.replace("[{value:'abc'}]",replacement);
  assert.ok(run(code).diagnostics.length,replacement);
 }
});
test('method cache cannot mix loop calls with different arguments',()=>{
 for(const extra of [
  'await editor.edit(rows);', 'await editor.edit(...args);',
 ]) {
  for(const before of [true,false]){
   const line="await editor.edit([{value:'abc'}]);";
   const code=editor.replace(line,before ? extra+line : line+extra);
   assert.ok(run(code).diagnostics.length,code);
  }
 }
 const indirect=editor.replace('if (re)', 'await this.edit(re);if (re)');
 assert.ok(run(indirect).diagnostics.length);
});

const immediate = `import {test,expect,type Page} from '@playwright/test';
class Results {
 constructor(private page: Page) {}
 entries() { return this.page.getByRole('row'); }
}
test.describe('group',()=>{
 let key: string;
 test('open',async({page})=>{
  const list=new Results(page);
  await list.entries().first().getByRole('link').click();
  await expect(page).toHaveURL(/items/);
  key=page.url().match(/item-(.+)$/)?.[1] ?? '';
  expect(key).toBeTruthy();
 });
});`;
test('a shared key just written from a native URL capture can be empty',()=>{
 assert.deepEqual(run(immediate),{findings:[],diagnostics:[]});
 const sibling=immediate.replace(' let key: string;', " let key: string; test('later',()=>{expect(key).toBeTruthy();});");
 const result=run(sibling);
 assert.equal(result.diagnostics.length,1);
 assert.equal(result.diagnostics[0].start,sibling.indexOf('key).toBeTruthy()'));
});
test('a shared URL key needs a direct reaching assignment and unmodified receiver',()=>{
 for (const [from,to] of [
  ['key=page','if(flag)key=page'],
  ['expect(key)', 'await other();expect(key)'],
  ['expect(key)', 'key=unknown;expect(key)'],
  ['key=page','patch(page);key=page'],
  ['key=page','page.url=fake;key=page'],
  ['page.url()', 'unknown.url()'],
  ['/item-(.+)$/', 'matcher'],
  ['?.[1]', '?.[index]'],
  ["?? ''", "?? fallback"],
  ['toHaveURL', 'customMatcher'],
  ['.click()', '.page().on("request",change)'],
  ['return this.page', 'patch(this.page);return this.page'],
  ['key=page', 'String.prototype.match=fake;key=page'],
 ]) {
  const code=immediate.replace(from,to);
  assert.notEqual(code,immediate);
  assert.ok(run(code).diagnostics.length,code);
 }
});

const nullableRecord = `import {test,expect} from '@playwright/test';
function choose(rows) {
 for (const row of rows) {
   if (row.ok) return {title:row.title, check:arg=>{return arg.value}};
 }
 if (rows.length) return {count:rows.length};
 return null;
}
test('presence', async ({page})=>{
 const item = choose(rows);
 expect(item).toBeTruthy();
});`;
test('truthiness after a local record-or-null factory checks presence',()=>{
 assert.deepEqual(run(nullableRecord),{findings:[],diagnostics:[]});
});
test('an uncertain factory, hidden locator or delayed observation keeps its review',()=>{
 for(const [from,to] of [
  ['function choose','async function choose'],
  ['function choose','function* choose'],
  ['return {count:rows.length}', 'return page.locator("a")'],
  ['return {count:rows.length}', 'return other()'],
  ['return {count:rows.length}', 'return {then:callback}'],
  ['return {count:rows.length}', 'return {...other}'],
  ['return {count:rows.length}', 'return {__proto__:other}'],
  ['const item', 'choose=foreign; const item'],
  ['const item', 'eval(code); const item'],
  ['expect(item)', 'mutate(item); expect(item)'],
  ['const item', 'let item'],
 ]) {
  const text=nullableRecord.replace(from,to);
  assert.notEqual(text,nullableRecord);
  const r=run(text);
  assert.ok(r.diagnostics.length||r.findings.length,text);
 }
});

test('an object on every return path makes a presence assertion invariant',()=>{
 const text=nullableRecord.replace('return null;', 'return {};');
 const report=run(text);
 assert.deepEqual(report.findings.map(f=>[f.patternId,f.disposition,f.start]),
   [['#4a','candidate',text.indexOf('expect(item)')]]);
 assert.deepEqual(report.diagnostics,[]);
});

const accumulated = `import {test,expect} from '@playwright/test';
function build(input) {
 const result=[];
 for (const item of input) result.push(item.label());
 return result;
}
test('selection', async ()=>{
 const names=build(await load()).map(x=>x.trim());
 expect(names.some(x=>x.endsWith('.txt'))).toBeTruthy();
 expect(names.every(x=>x.length>0)).not.toBeFalsy();
});`;
test('a private array accumulator supports native predicate results, not element identity',()=>{
 for(const code of [accumulated, accumulated.replace('.map(x=>x.trim())','')])
   assert.deepEqual(run(code),{findings:[],diagnostics:[]});
 const r=run(accumulated.replace("names.some(x=>x.endsWith('.txt'))", "names[0]"));
 assert.ok(r.diagnostics.length);
});
test('an array predicate must retain the original receiver and method',()=>{
 for (const [from,to] of [
  ['const result=[]','const result=foreign()'],
  ['return result;', 'publish({result}); return result;'],
  ['return result;', 'result.map = custom; return result;'],
  ['return result;', 'if (alt) return foreign(); return result;'],
  ['function build','async function build'],
  ['function build','function* build'],
  ['const names', 'Array.prototype.some=fake; const names'],
  ['const names', 'Object.getPrototypeOf([]).every=fake; const names'],
  ['const names', 'const C=Array; replace(C); const names'],
  ['const names', 'eval(command); const names'],
  ['x=>x.trim()', '(x,i,list)=>publish(list)'],
  ['expect(names.some', 'publish(names); expect(names.some'],
  ['expect(names.some', 'patch({names}); expect(names.some'],
  ['expect(names.some', 'names.some=fake; expect(names.some'],
  ['expect(names.some', 'const alias=names;alias.every=fake; expect(names.some'],
  ['x=>x.endsWith', 'async x=>x.endsWith'],
  ['x=>x.endsWith', '(x,i,list)=>list.push(x) && x.endsWith'],
  ["x=>x.endsWith('.txt')", 'function(x){return arguments[2]}'],
 ]) {
   const code=accumulated.replace(from,to);
   assert.notEqual(code,accumulated);
   const r=run(code);
   assert.ok(r.diagnostics.length||r.findings.length,code);
 }
});

const filtered = `import {test,expect} from '@playwright/test';
test('visible rows', async ({request})=>{
 const response=await request.get('/rows');
 const payload=await response.json();
 const rows=(payload.items ?? []).filter(x=>x.active);
 expect(rows.length).toBeGreaterThan(0);
 const keys=new Set(rows.map(x=>x.key).filter(x=>typeof x==="string"));
 expect(rows.some(x=>x.flag)).toBeTruthy();
});`;
test('a native filter on a fresh JSON field yields an array if the call succeeds',()=>{
 assert.deepEqual(run(filtered),{findings:[],diagnostics:[]});
});
test('array identity cannot come from arbitrary JSON wrappers or exposed filter results',()=>{
 for(const [from,to] of [
  ['request.get','unknown.get'],
  ['const payload','response.json=custom; const payload'],
  ['const rows','patch(payload);const rows'],
  ['payload.items','payload.constructor'],
  ['?? []','?? alternative'],
  ['.filter(x=>x.active)', '.filter(filterRow)'],
  ['rows.map(x=>x.key)','rows.map((x,index,self)=>publish(self))'],
  ['const keys','Object.assign(rows,replacements);const keys'],
  ['const keys','Object.defineProperty(Array,Symbol.species,{value:fake});const keys'],
  ['const keys','const other=rows;const keys'],
 ]) {
  const text=filtered.replace(from,to);
  assert.notEqual(text,filtered);
  assert.ok(run(text).diagnostics.length,text);
 }
});

const decoded = `import { test, expect } from '@playwright/test';
function decode(text) { return text.split('|').filter(x=>x).map(x=>JSON.parse(x)); }
function ids(list) { return list.filter(x=>x.ok).map(x=>x.id); }
function kind(x) { return x.kind; }
test('stream', async ({request})=>{
 const res = await request.post('/data');
 const items = decode(await res.text());
 const kinds = items.map(kind);
 expect(ids(items)).toEqual(['one']);
 expect(items.every(x=>x.id)).toBeTruthy();
 const last = items[items.length-1];
});`;
test('a private response text pipeline preserves native boolean predicates',()=>{
 for(const method of ['some','every'])
  assert.deepEqual(run(decoded.replace('every',method)),{findings:[],diagnostics:[]});
});
test('reject untrusted text, custom split, array escapes and helper substitution',()=>{
 for(const [from,to] of [
  ['request.post','unknown.post'],
  ['const items', 'res.text=custom; const items'],
  ["split('|')",'split(separator)'],
  ['function decode','async function decode'],
  ['return text','text=fake; return text'],
  ['const items','String.prototype.split=custom;const items'],
  ['const items','Array.prototype.every=custom;const items'],
  ['const items','decode=custom;const items'],
  ['const kinds','publish(items);const kinds'],
  ['const kinds','items.every=custom;const kinds'],
  ['return list','publish(list);return list'],
  ['return list','return arguments[0] && list'],
  ['x=>x.ok','(x,i,a)=>publish(a)'],
  ['return x.kind','return arguments[2].every=custom'],
  ['items.map(kind)','items.map(unknown)'],
  ['const last', 'const saved=()=>items;const last'],
 ]) {
  const input=decoded.replace(from,to);
  assert.notEqual(input,decoded);
  assert.ok(run(input).diagnostics.some(d=>d.start===input.indexOf('items.every(') && ['unsupported provenance-producing call','mutable receiver binding'].includes(d.message)),JSON.stringify(run(input))+input);
 }
});

const filteredControls = controls.replace("page.locator('button')", "page.locator('button').filter({hasText:'OK'})");
const namedControls = controls.replace('for(', "const action=page.locator('button'); await action.click(); for(")
  .replace(",page.locator('button')]", ",action]")
  .replace('expect(box)', 'if(control===action) void 0; expect(box)');
test('a fresh loop can mix direct queries, text filters and stable local Locators',()=>{
  for(const code of [filteredControls,namedControls,namedControls.replace('control===action','action!==control')])
    assert.deepEqual(run(code),{findings:[],diagnostics:[]},code);
});
test('an unproven filter or shared loop binding keeps the geometry diagnostic',()=>{
  for(const code of [
    filteredControls.replace('hasText:', '...options,hasText:'),
    filteredControls.replace('hasText:', 'has:'),
    filteredControls.replace("hasText:'OK'",'hasText:other'),
    filteredControls.replace('.filter(','.filter?.('),
    filteredControls.replace('page.locator','fake.locator'),
    namedControls.replace('const action','let action'),
    namedControls.replace('page.locator', 'page.frameLocator'),
    namedControls.replace('control===action','control==action'),
    namedControls.replace('action.click()', 'patch(action)'),
    namedControls.replace('action.click()', 'patch({action})'),
    namedControls.replace('action.click()', 'action.boundingBox = fake'),
    namedControls.replace('action.click()', 'action.custom()'),
    namedControls.replace('action.click()', 'later(()=>action.click())'),
  ]) assert.ok(run(code).diagnostics.length,code);
});

test('an adjacent template write makes a shared label truthy only at this check', () => {
 const input = "import {test,expect} from '@playwright/test';\n" +
  "const label = `sample-${value}`; let saved=null;\n" +
  "test('case',async()=>{saved=label;\nexpect(saved).toBeTruthy();});";
 for (const code of [input,input.replace('saved=label','saved=`${value}-end`')]) {
  const r=run(code);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>[f.line,f.patternId,f.severity,f.disposition]),[[4,'#4a','P0','candidate']]);
 }
 for (const [from,to] of [
  ['sample-',''], ['`sample','tag`sample'], ['const label','let label'],
  ['saved=label','if(ok) saved=label'], ['saved=label','saved=other'],
  ['saved=label','saved=label; await change()'], ['saved=label','saved=label; saved=external'],
  ['saved=label','{let saved; saved=label;}'], ['saved=label','eval(code);saved=label'],
  ['expect(saved)','expect.soft(saved)'], ['toBeTruthy()', 'toBeFalsy()'],
 ]) {
  const r=run(input.replace(from,to));
  assert.ok(!r.findings.some(f=>f.patternId==='#4a'),to);
 }
 const later=run(input+"test('next',()=>{expect(saved).toBeTruthy();});");
 assert.equal(later.findings.filter(f=>f.patternId==='#4a').length,1);
 assert.ok(later.diagnostics.length);
});

const observedControls = namedControls.replace('action.click()', 'expect(action).toBeVisible()');
test('a standalone locator observation preserves the nullable geometry of a fresh loop',()=>{
 for(const code of [
   observedControls,
   observedControls.replace('toBeVisible()', 'not.toBeHidden()'),
   namedControls.replace('action.click()', 'action.scrollIntoViewIfNeeded()'),
 ]) assert.deepEqual(run(code),{findings:[],diagnostics:[]},code);
});
test('a mutable locator, unverified assertion, or escaped matcher keeps the geometry gap',()=>{
 for(const replacement of [
   'await unrelated(action).toBeVisible()',
   'await expect(action).custom()',
   'await expect(action).toBeVisible(options)',
   'const saved = expect(action)',
   'const saved = await expect(action).toBeVisible()',
   'await expect(action).toBeVisible(); action.boundingBox=fake',
   'await action.scrollIntoViewIfNeeded(opts)',
   'await action.scrollIntoViewIfNeeded?.()',
   'await action.scrollIntoViewIfNeeded(); escape(action)',
   'await (async()=>expect(action).toBeVisible())()',
 ]){
   const code=namedControls.replace('await action.click()',replacement);
   assert.ok(run(code).diagnostics.length,code);
 }
});

test('focus and enabled checks preserve the receiver in a locator loop', () => {
  const observed = namedControls.replace('await action.click()',
    'await expect(action).toBeFocused(); await expect(action).toBeEnabled()');
  assert.deepEqual(run(observed), {findings: [], diagnostics: []});
  for (const mutation of [
    'await expect(action).toBeFocused(options)',
    'await expect(action).toBeFocused?.()',
    'await expect(action).toBeFocused(); patch(action)',
    'await expect(action).toBeEnabled(); action.boundingBox = fake',
    'await foreign(action).toBeFocused()',
  ]) {
    const code = observed.replace('await expect(action).toBeFocused()', mutation);
    assert.ok(run(code).diagnostics.length, code);
  }
});

test('a nested geometry read does not expose the locator, but storing it does', () => {
  const body = namedControls.replace('await action.click()',
    'await expect.poll(async () => (await action.boundingBox())?.height).toBe(32)');
  assert.deepEqual(run(body), {findings: [], diagnostics: []});
  for (const expr of ['send(action)', 'action.boundingBox.call(action)', 'action.boundingBox(opts)',
    'action.boundingBox?.()', 'action.boundingBox = custom', 'action.click()'])
    assert.ok(run(body.replace('action.boundingBox()', expr)).diagnostics.length, expr);
});

const tupleGeometry = grouped.replace("const loc = page.locator('a');",
  "const [left, loc] = [page.locator('a'), page.getByTestId('right')]; await expect(loc).toBeVisible();")
  .replace('[box]', '[first, box]').replace('[loc.boundingBox()', '[left.boundingBox(), loc.boundingBox()')
  .replace('expect(box)', 'expect(first).not.toBeNull(); expect(box)');
test('ordered literal Locator bindings keep grouped geometry nullable', () => {
  assert.deepEqual(run(tupleGeometry), {findings: [], diagnostics: []});
});
test('ambiguous tuples and escaped locators do not establish geometry', () => {
  for (const [from, to] of [
    ['const [left', 'let [left'], ['left, loc]', 'left, ...loc]'], ['left, loc]', 'left, loc = fallback]'],
    ["page.locator('a')", '...extra'], ["page.locator('a')", 'other'], ["page.locator('a')", ''],
    ['await expect(loc)', 'patch(loc); await expect(loc)'],
    ['await expect(loc)', 'left.boundingBox = fake; await expect(loc)'],
    ['await expect(loc)', 'const leak = {loc}; await expect(loc)'],
    ['await expect(loc)', 'Array.prototype[Symbol.iterator] = other; await expect(loc)'],
    ['loc.boundingBox()', 'loc'],
  ]) assert.ok(run(tupleGeometry.replace(from, to)).diagnostics.length, to);
});

const sharedCapture = `import {test,expect} from '@playwright/test';
test.describe.serial('items', () => {
  let key: string | null = null;
  test('create', async ({page}) => {
    await page.waitForURL(/items/);
    const parts = page.url().match(/items-([a-z]+)/);
    expect(parts?.[1]).toBeTruthy();
    key = parts![1];
  });
  test('read', async () => { expect(key).toBeTruthy(); });
});`;
test('all writes to a nullable shared URL capture preserve scalar shape across callbacks', () => {
  assert.deepEqual(run(sharedCapture), {findings:[],diagnostics:[]});
  assert.deepEqual(run(sharedCapture.replace('key = parts', 'key = null; key = parts')), {findings:[],diagnostics:[]});
});
test('a mutable capture, untrusted page or extra write keeps the shared subject unresolved', () => {
  for (const item of [
    'parts[1] = page.locator("a");', 'escape(parts);', 'escape(page);', 'page.url = fake;',
    'key = page.locator("a");','({key} = other);','[key] = other;', 'key ||= other;',
    'for (key of others) {}', 'eval(code);','RegExp.prototype.exec = fake;',
    'test.use({page: fake});','test.beforeEach(({page}) => patch(page));'
  ]) {
    const text = item.startsWith('test.') ? sharedCapture.replace('let key', item + ' let key') :
      sharedCapture.replace('key = parts', item + ' key = parts');
    const result = run(text);
    assert.ok(result.diagnostics.some(d => d.start === text.lastIndexOf('key)')), item);
  }
});

function reviewContext(text, helper) {
  const filename = '/pinned/case.spec.ts';
  const sources = new Map([[filename,Buffer.from(text)],['/pinned/fixture.ts',Buffer.from(helper)]]);
  const candidates = Array.from(sources, ([path,b]) => ({path,identity:{
    size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
  const manifest = {schema:'node-candidate-inventory-v1',complete:true,errors:[],
    root:{canonical:'/pinned',kind:'directory'},candidates};
  return assertions(sources.get(filename),filename,{scope:createScope({manifest,sources})});
}
test('a pinned pass-through context and cleanup preserve native URL semantics only in isolation', () => {
  const spec = sharedCapture.replace("'@playwright/test'", "'./fixture'").replace('test,expect','test,expect,cleanup') +
    "\nimport path from 'node:path'; test.afterAll(() => { cleanup(); });";
  const fixture = `import {test as base} from '@playwright/test';
export * from '@playwright/test';
export function cleanup() { return 1; }
export const test = base.extend({context: async ({context},use) => { await use(context); }});`;
  assert.deepEqual(reviewContext(spec,fixture),{findings:[],diagnostics:[]});
  for (const [text,helper] of [
    [spec,fixture.replace('use(context)','use(fake)')],
    [spec,fixture.replace('await use','patch(context); await use')],
    [spec.replace('cleanup();','cleanup(other);'),fixture],
    [spec.replace('afterAll','beforeAll'),fixture],
    [spec.replace('node:path','./opaque'),fixture],
    [spec + '\ntest.beforeAll(({browser}) => patch(browser));',fixture],
    [spec + '\ntest.use({page: fake});',fixture],
  ]) assert.ok(reviewContext(text,helper).diagnostics.some(d => d.start === text.lastIndexOf('key)')),text);
});

test('a separate browser setup does not replace a directly imported page fixture', () => {
  const setup = "test.describe.configure({mode:'serial'}); test.beforeAll(async ({browser}) => { await prepare(browser); });";
  assert.deepEqual(run(capture + setup), {findings:[],diagnostics:[]});
  assert.ok(run(capture + "test.beforeEach(({page}) => patch(page));").diagnostics.length);
});

const optionalFactory = `export function make(input) {
  if (!input.enabled) return {card: null};
  const card = {title: input.title, ...(input.extra && {detail: 'yes'})};
  if (input.short) return {card};
  return {card, other: input};
}`;
const optionalUse = `import {expect} from '@playwright/test';
import {make as build} from './factory';
function check() {
  const result = build({enabled: flag});
  expect(result.other).toBeUndefined();
  expect(result.card).not.toBeNull();
}`;
function checkOptional(factory, text = optionalUse) {
  const filename = '/pinned/case.spec.ts';
  const sources = new Map([[filename,Buffer.from(text)],['/pinned/factory.ts',Buffer.from(factory)]]);
  const candidates = Array.from(sources, ([path,b]) => ({path,identity:{
    size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
  const manifest = {schema:'node-candidate-inventory-v1',complete:true,errors:[],
    root:{canonical:'/pinned',kind:'directory'},candidates};
  return assertions(sources.get(filename),filename,{scope:createScope({manifest,sources})});
}
test('an imported factory returns a fresh nullable record field on every path', () => {
  assert.deepEqual(checkOptional(optionalFactory),{findings:[],diagnostics:[]});
});
test('no field proof for escaped or overwritten records and incomplete return paths', () => {
  for (const [from,to] of [
    ['function make','async function make'],['function make','function* make'],
    ['if (input.short)', 'patch(card); if (input.short)'],
    ['if (input.short)', 'const copy = {card}; if (input.short)'],
    ['if (input.short)', 'card.then = patched; if (input.short)'],
    ['return {card};','return {card: input.locator};'],
    ['return {card};','return;'],['return {card};','return {other: card};'],
    ['return {card};','return {get card(){return input;}};'],
    ['return {card};','return {card, ...input};'],
    ['return {card};','return {card, card: input};'],
    ['return {card};','return {card, [key]: input};'],
    ['return {card};','return {card, __proto__: input};'],
    ['card: null','card: {}'],['input.extra && {detail: \'yes\'}','input.extra'],
    ['const card', 'eval(code); const card'],
  ]) {
    const altered = optionalFactory.replace(from,to);
    assert.notEqual(altered,optionalFactory);
    assert.ok(checkOptional(altered).diagnostics.length, to);
  }
  for (const edit of ['patch(result);','result.card = other;', 'const alias = result;', 'await pause();']) {
    const text = optionalUse.replace('function check','async function check').replace('expect(result.card)',edit+' expect(result.card)');
    assert.ok(checkOptional(optionalFactory,text).diagnostics.length,edit);
  }
});
test('a locator returned on a single branch cannot borrow the record proof', () => {
  const factory = optionalFactory.replace('return {card};', "return {card: input.page.locator('button')};");
  assert.ok(checkOptional(factory).diagnostics.some(d => d.start === optionalUse.indexOf('result.card')));
  const local = `import {test,expect} from '@playwright/test';
test('control', async ({page}) => {
  expect(page.locator('button')).not.toBeNull();
});`;
  assert.ok(run(local).findings.some(f => f.patternId === '#4f'));
});

const asyncControls = `import {expect,type Page} from '@playwright/test';
export async function controls(page: Page) {
  await page.goto('/settings');
  const search = page.getByRole('textbox', {name:'Search'});
  await search.fill('new');
  await page.keyboard.press('Enter');
  await expect(search).toHaveValue('new');
  return {search, reset: page.getByRole('button', {name:'Reset'})};
}`;
const measureControls = `import {test,expect} from '@playwright/test';
import {controls} from './factory';
test('measure', async ({page}) => {
  const {search, reset} = await controls(page);
  for (const control of [search, reset]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
  }
  await reset.click();
  await expect(search).toHaveValue('');
});`;
test('an awaited record of verified queries keeps geometry in a local loop', () => {
  assert.deepEqual(checkOptional(asyncControls, measureControls),{findings:[],diagnostics:[]});
});
test('query replacement, thenables, escapes and unproven arguments keep geometry open', () => {
  for (const [from,to] of [
    ['return {search,','return {then: search, search,'],
    ['return {search,','return {...data, search,'],
    ['return {search,','return {search: external,'],
    ['return {search,','return {search, search,'],
    ['return {search,','if (flag) return other; return {search,'],
    ['await search.fill', 'escape(search); await search.fill'],
    ['await search.fill', 'search.boundingBox = other; await search.fill'],
    ['await search.fill', 'await search.custom'],
    ['await search.fill', 'await page.keyboard.patch(search); await search.fill'],
    ['expect(search)', 'custom(search)'],
    ['await page.goto', 'patch(page); await page.goto'],
    ['const search', 'Object.prototype.then = other; const search'],
  ]) assert.ok(checkOptional(asyncControls.replace(from,to),measureControls).diagnostics.length,to);
  for (const [from,to] of [
    ['await controls(page)','controls(page)'],['controls(page)','controls(other)'],
    ['{search, reset}', '{search, reset = fake}'],['for (const','escape(reset); for (const'],
    ['for (const','const alias = {search}; for (const'],
    ['await reset.click()', 'reset.boundingBox = changed'],
    ['[search, reset]', '[search, custom]'], ['await reset.click()', 'await reset.click(search)'],
    ['await reset.click()', 'await expect(reset).toHaveValue(search)'],
  ]) assert.ok(checkOptional(asyncControls,measureControls.replace(from,to)).diagnostics.length,to);
});
test('geometry requires a real unmodified Page and unambiguous query bindings', () => {
  for (const edit of [
    'page.getByRole = fake;', 'Object.defineProperty(page, "getByRole", {value: fake});',
    'eval(code);', 'Object.prototype.then = fake;', 'expect.extend({toHaveValue: verify});',
  ]) assert.ok(checkOptional(asyncControls,measureControls.replace('const {search',edit+' const {search')).diagnostics.length, edit);
  for (const [from,to] of [
    ['@playwright/test', './unresolved'], ['await search.fill', 'await expect.extend({}); await search.fill'],
    ['return {search,','return {other: 42, search,'],
    ['return {search,','return {get other() {return search}, search,'],
    ['await search.fill', 'await page.goto(search); await search.fill'],
    ['await search.fill', 'await search.fill(escape(search)); await search.fill'],
    ['async function controls','async function* controls'],
  ]) assert.ok(checkOptional(asyncControls.replace(from,to),measureControls).diagnostics.length,to);
});

const directBody = fetched.replace('let key: string;', '')
  .replace('key = payload.key;\n  expect(key)', 'expect(payload.key)');
test('an immediate native JSON property read needs no intermediate binding', () => {
  for (const code of [directBody, directBody.replace('toBeTruthy();', 'toBeTruthy(); consume(payload);')])
    assert.deepEqual(run(code), {findings:[], diagnostics:[]});
});
test('direct JSON fields require a fresh unmodified native body', () => {
  for (const code of [
    directBody.replace('await reply.json()', 'fake()'),
    directBody.replace('await reply.json()', 'reply.json()'),
    directBody.replace('reply.json()', 'reply.json(revive)'),
    directBody.replace('const payload', 'share(reply); const payload'),
    directBody.replace('const payload', 'reply.json = fake; const payload'),
    directBody.replace('const payload', 'let payload'),
    directBody.replace('expect(payload', 'swap(payload); expect(payload'),
    directBody.replace('payload.key', 'payload[key()]'),
    directBody.replace('payload.key', 'payload.constructor'),
    directBody.replace('payload.key', 'payload.toString'),
    directBody.replace('await fetch', 'await custom'),
    directBody.replace('test.beforeAll', 'globalThis.fetch = custom; test.beforeAll'),
  ]) {
    const r = run(code);
    assert.ok(r.diagnostics.some(d => d.code !== 'parse-invalid'), code);
  }
});

const routed = `import {test,expect} from '@playwright/test';
let key: string | null = null;
async function install(page, enabled) {
  await page.route('/flags', r => r.fulfill({json:{enabled}}));
}
test.afterEach(async () => { if (!key) return; key = null; });
test('other',async ({page}) => {
  key = page.url().match(/items-([a-z]+)/)?.[1] ?? null;
});
test('open',async ({page}) => {
  await install(page, true);
  await page.route('/data', r => r.fulfill({body:'demo'}));
  await page.waitForURL(/items/);
  key = page.url().match(/items-([a-z]+)/)?.[1] ?? null;
  expect(key).toBeTruthy();
});`;
test('an immediate URL capture can be absent after isolated route setup', () => {
  assert.deepEqual(run(routed), {findings:[],diagnostics:[]});
});
test('route helpers, page overrides and interruptions must not provide a URL proof', () => {
  for (const [from,to] of [
    ['await page.route', 'share(page); await page.route'],
    ['await page.route', 'share(arguments); await page.route'],
    ['await install', 'page.url = custom; await install'],
    ['await install', 'install = custom; await install'],
    ['r.fulfill', 'patch(r)'],
    ['body:', 'page,body:'],
    ['async () =>', 'async ({page}) =>'],
    ['  key = page.url().match(/items-([a-z]+)/)?.[1] ?? null;\n  expect', '  key = other;\n  expect'],
    ['?? null;\n  expect', '?? replacement;\n  expect'],
    ['expect(key)', 'await next(); expect(key)'],
    ['expect(key)', 'key = other; expect(key)'],
    ['let key', 'test.use({page: other}); let key'],
    ['let key', 'RegExp.prototype.exec = custom; let key'],
  ]) {
    const text = routed.replace(from,to);
    assert.notEqual(text,routed);
    assert.ok(run(text).diagnostics.some(d => d.start === text.lastIndexOf('key)')), to);
  }
});

test('immediate URL reads require pinned hooks without Page access', () => {
  const spec = routed.replace("'@playwright/test'", "'./fixture'")
    .replace('test,expect', 'test,expect,type Page,load')
    .replace('if (!key)', 'load(); if (!key)') + "\ntest.beforeAll(async () => { load(); });";
  const fixture = `import {test as base} from '@playwright/test';
export * from '@playwright/test';
export function load() { return 1; }
export const test = base.extend({context: async ({context},use) => { await use(context); }});`;
  assert.deepEqual(reviewContext(spec,fixture), {findings:[],diagnostics:[]});
  for (const [text,helper] of [
    [spec.replace('load();', 'load(other);'),fixture],
    [spec.replace('async () => { load();', 'async ({page}) => { patch(page); load();'),fixture],
    [spec.replace('beforeAll(async ()', 'beforeAll(async ({page})'),fixture],
    [spec.replace('type Page','Page'),fixture],
    [spec,fixture.replace('use(context)', 'use(fake)')],
    [spec,fixture.replace('return 1;', 'base.use({page: fake}); return 1;')],
  ]) {
    assert.ok(reviewContext(text,helper).diagnostics.length, text);
  }
});
