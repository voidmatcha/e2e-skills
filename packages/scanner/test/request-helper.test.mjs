// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReceivers} from '../src/receivers.mjs';
import {walk,ts} from '../src/source.mjs';
import {assertions} from '../src/assertions.mjs';
import {createScope} from '../src/scope.mjs';

function scan(helper, extra = '', call = 'remove(request)') {
  const file = '/suite/case.spec.ts';
  const bytes = Buffer.from(`import {test,expect} from '@playwright/test';
import {remove} from './util';
test('delete',async({request})=>{
  ${extra}
  const reply = await ${call};
  expect(reply.ok()).toBeTruthy();
});`);
  const sources = new Map([[file, bytes], ['/suite/util.ts', Buffer.from(helper)]]);
  const candidates = [...sources].map(([path, b]) => ({path,identity:{
    size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
  const manifest = {schema:'node-candidate-inventory-v1',complete:true,errors:[],
    root:{canonical:'/suite',kind:'directory'},candidates};
  return assertions(bytes,file,{scope:createScope({manifest,sources})});
}
const direct = "export function remove(ctx, options={}) {return ctx.delete('/item', options);}";
test('a pinned request helper returning a response preserves the scalar ok read',()=>{
  for (const helper of [direct, "export async function remove(ctx){return await ctx.delete('/');}"]) {
    const r = scan(helper);
    assert.deepEqual(r.diagnostics,[]);
    assert.deepEqual(r.findings,[]);
  }
});
for (const [label,helper,extra,call] of [
  ['mutated',direct.replace('return','ctx.delete=other; return')],
  ['escaped',direct.replace('return','leak(ctx);return')],
  ['arguments alias',direct.replace('return','patch(arguments[0]);return')],
  ['mixed return',direct.replace('return','if(skip)return fake;return')],
  ['replaced',direct.replace('ctx,','ctx=fake,')],
  ['foreign call',direct,'leak(request);'],
  ['type-only',direct.replace('export function','export declare function').split(' {return')[0]+';'],
  ['spread',direct,'','remove(...items)'],
  ['wrong receiver',direct,'','remove(custom)'],
]) test(label + ' leaves request provenance unresolved',()=>assert.ok(scan(helper,extra,call).diagnostics.length));
function matrix(extra = '', mutation = '', after = '') {
  const file = '/suite/case.spec.ts';
  const bytes = Buffer.from(`import {test,expect} from '@playwright/test';
import {send} from './util';
const jobs=[{name:'send',run:(ctx,value)=>send(ctx,{value})}${extra}];
${mutation}
for(const job of jobs) test(job.name,async({request})=>{
  const body=await job.run(request,'x');
  ${after}
  expect(body.errors).toBeDefined();
});`);
  const util = Buffer.from(`export function send(ctx,{value}){return forward(ctx,'url',{value});}
    async function forward(ctx,path,data){const resp=await ctx.post(path,{data});return (await resp.json());}`);
  const sources = new Map([[file,bytes],['/suite/util.ts',util]]);
  const candidates = [...sources].map(([path,b])=>({path,identity:{
    size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
  const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],
    root:{canonical:'/suite',kind:'directory'},candidates};
  return assertions(bytes,file,{scope:createScope({manifest,sources})});
}
test('every item in a closed request table returns JSON',()=>{
  assert.deepEqual(matrix().diagnostics,[]);
  for (const args of [[',{run:fake}'],[',{run:(ctx)=>other(ctx)}'],['','jobs[0].run=custom;'],
    ['','leak(jobs);'],['','','body.errors=custom;'],['','','leak(body);']]) {
    assert.ok(matrix(...args).diagnostics.length, JSON.stringify(args));
  }
});

const reader = `import type {Page} from '@playwright/test';
export async function setup(p:Page){await p.goto('/');}
export async function load(p:Page){return p.evaluate(()=>JSON.parse(document.title));}`;
const suite = `import {test,expect} from '@playwright/test';
import {load as read, setup} from './reader';
test('event',async({page})=>{
  await setup(page);
  const rows = await read(page);
  const row = rows.find(item=>item.type==='ready');
  expect(row).toBeDefined();
});`;
function scanRead(code, helper=reader) {
  const file='/suite/case.spec.ts', bytes=Buffer.from(code);
  const sources=new Map([[file,bytes],['/suite/reader.ts',Buffer.from(helper)]]);
  const candidates=[...sources].map(([path,b])=>({path,identity:{size:String(b.length),
    sha256:createHash('sha256').update(b).digest('hex')}}));
  const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],
    root:{canonical:'/suite',kind:'directory'},candidates};
  return assertions(bytes,file,{scope:createScope({manifest,sources})});
}
test('an imported Page evaluation yields serialized data for a local search',()=>{
  assert.deepEqual(scanRead(suite),{findings:[],diagnostics:[]});
});
for(const [label,code,helper] of [
  ['Page escapes',suite.replace('await setup(page)','patch(page)')],
  ['another helper writes',suite,reader.replace('await p.goto', 'p.evaluate=fake; await p.goto')],
  ['arguments escape',suite,reader.replace('await p.goto', 'patch(arguments[0]); await p.goto')],
  ['mixed return',suite,reader.replace('return p.evaluate','if(x)return other;return p.evaluate')],
  ['different receiver',suite,reader.replace('return p.evaluate','return other.evaluate')],
  ['handle',suite,reader.replace('p.evaluate','p.evaluateHandle')],
  ['foreign Page',suite,reader.replace('@playwright/test','custom')],
  ['shadowed Page',suite.replace('read(page)','read(fake)')],
  ['unbound import',suite,''],
  ['patched fixture',suite.replace('await setup(page)','page.evaluate=custom')],
  ['result escape',suite.replace('const row =','patch(rows); const row =')],
  ['changed element',suite.replace('const row =','rows[0]=page.locator("x"); const row =')],
  ['unverified callback',suite.replace("item=>item.type==='ready'",'custom')],
  ['predicate escape',suite.replace("item.type==='ready'",'patch(item)')],
  ['modified result',suite.replace('expect(row)', 'patch(row); expect(row)')],
]) test(label+' cannot prove an imported browser result',()=>{
  assert.ok(scanRead(code,helper).diagnostics.length);
});
test('plain arguments keys in browser data do not reference the function arguments object',()=>{
  const code=reader.replace('load(p:Page)', 'load(p:Page):Promise<Array<{arguments:string}>>')
    .replace('JSON.parse(document.title)','[{arguments: document.body.arguments}]');
  assert.deepEqual(scanRead(suite,code),{findings:[],diagnostics:[]});
});
for (const [label,code,helper] of [
  ['patched search',suite.replace('const rows', 'Array.prototype.find = custom; const rows')],
  ['second Page binding',suite.replace('{page}','{page,page:alias}').replace('await setup(page);','patch(alias);')],
  ['fixture default',suite.replace('{page}', '{page=fake}')],
  ['fixture override',suite+"test.use({page:fake});"],
  ['indirect arguments access',suite,reader.replace('await p.goto', 'patch({arguments}); await p.goto')],
  ['body escapes',suite,reader.replace('await p.goto', 'patch({p}); await p.goto')],
  ['type-only parameter',suite.replace("test('event',async({page})=>", 'run(async({page}:Opts)=>')],
  ['dynamic eval',suite,reader.replace('await p.goto','eval(code); await p.goto')],
]) test(label+' leaves browser data open',()=>assert.ok(scanRead(code,helper).diagnostics.length));
test('search callbacks cannot run unknown transformations or patch nested values',()=>{
  for(const condition of ['item.tags.find(rewrite)', 'item.type=page.locator("a")',
    'item[compute()]', 'inspect(item)', 'new Inspector(item)'])
    assert.ok(scanRead(suite.replace("item.type==='ready'",condition)).diagnostics.length,condition);
});
test('a shorthand property can expose the collected list',()=>{
  assert.ok(scanRead(suite.replace('const row =','patch({rows}); const row =')).diagnostics.length);
});

const api = `import type {Page} from '@playwright/test';
export class Client {
 private token:string|null=null;
 constructor(private page:Page){}
 async init(){
  const r=await this.page.request.post('/auth');
  this.token=r.headers()['session'] ?? null;
  const body=await r.json();
  if(body.errors?.length) throw new Error('init');
 }
 async query(query:string){
  if(!this.token) throw new Error('missing token');
  const response=await this.page.request.post('/api',{data:{query}});
  const next=response.headers()['session'];
  if(next) this.token=next;
  const json=await response.json();
  if(json.errors?.length){throw new Error('failed');}
  return json.data;
 }
}`;
const spec=`import {test,expect} from '@playwright/test';
import {Client} from './api';
test('record',async({page})=>{
 const client=new Client(page);
 await client.init();
 const {records}=await client.query('list');
 const id=records.rows[0]?.id as string;
 expect(id).toBeTruthy();
});`;
function clientCase(code=spec, helper=api, project=false) {
 const file='/suite/client.spec.ts', bytes=Buffer.from(code);
 const sources=new Map([[file,bytes],['/suite/api.ts',Buffer.from(helper)]]);
 const candidates=[...sources].map(([path,b])=>({path,identity:{
   size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
 const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],
   root:{canonical:'/suite',kind:'directory'},candidates};
 const scope=createScope({manifest,sources});
 if (project) {
  const receivers=createReceivers(bytes,file,{scope});
  const results=[];
  walk(receivers.source,node=>{
   if(ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text==='expect' &&
      node.arguments.length===1 && ts.isIdentifier(node.arguments[0]) && node.arguments[0].text==='row')
    results.push(receivers.requestProjection(node));
  });
  return results;
 }
 return assertions(bytes,file,{scope});
}
test('read-only fields of a pinned JSON API response are data',()=>{
 for(const code of [spec,spec.replace('{records}', 'records'),spec.replace('const {records}',"const {first}=await client.query('first');const {records}")])
   assert.deepEqual(clientCase(code),{findings:[],diagnostics:[]});
});
test('response mutation, fixture replacement and caller escapes invalidate the API projection',()=>{
 for(const [from,to] of [
   ['const client','patch(page);const client'],
   ['const client','page.request.post=custom;const client'],
   ['await client.init()', 'patch(client)'],
   ['await client.init()', 'client.query=custom'],
   ['await client.init()', 'await client.unknown()'],
   ['await client.query', 'client.query'],
   ['const id','patch(records);const id'],
   ['const id','records.rows[0].id=custom; const id'],
   ['{records}', '{records=fallback}'],
   ['new Client(page)', 'new Client(other)'],
   ['test(\'record\'', "test.use({page:fake});test('record'"],
 ]) {
  const code=spec.replace(from,to);
  assert.notEqual(code,spec);
  assert.ok(clientCase(code).diagnostics.length,code);
 }
 for(const [from,to] of [
   ['this.page.request.post', 'foreign.post'],
   ['const response=', 'patch(this.page);const response='],
   ['const next=', 'expose(response);const next='],
   ['const next=', 'response.json=custom;const next='],
   ['response.json()', 'response.json(reviver)'],
   ['return json.data','return this.page.locator("x")'],
   ['return json.data','json.data=other;return json.data'],
   ['return json.data','if(flag)return other;return json.data'],
   ['return json.data','leak({json});return json.data'],
   ['constructor(private page:Page){}','constructor(private page:Page){patch(page);}'],
   ['private page:Page', 'private page:any'],
 ]) {
  const helper=api.replace(from,to);
  assert.notEqual(helper,api);
  const result=clientCase(spec,helper);
  assert.ok(result.diagnostics.length || result.findings.length,helper);
 }
});
test('a later declaration can hoist an early client escape and a prior call can change the reader',()=>{
 const variants=[
   spec.replace('await client.init();', 'patch();await client.init();').replace('expect(id)', 'function patch(){ client.query=fake; }expect(id)'),
   spec.replace('await client.init();', 'const alias=client;alias.query=other;'),
   spec.replace('await client.init();', 'expose({client});'),
   spec.replace('await client.init();', 'await client.init();patch(page.request);'),
   spec.replace('await client.init();', 'mutate(client.query);'),
   spec.replace('await client.init();', 'await client.init();client["query"]=fake;'),
   spec.replace('await client.init();', 'await client.init();other({page});'),
   spec.replace('await client.query', 'await client?.query'),
   spec.replace('const id=records.rows[0]?.id as string;', 'const id=records.rows[0]?.id as string;await rewrite();'),
 ];
 for (const code of variants) {
   assert.notEqual(code,spec);
   assert.ok(clientCase(code).diagnostics.length,code);
 }
 for (const variant of [
  api.replace("const r=", "this.query=custom; const r="),
  api.replace("const r=", "leak(this); const r="),
  api.replace("const r=", "patch(this.page.request);const r="),
  api.replace("const r=", "const r0=await this.page.request.get('/');const r="),
  api.replace("return json.data;", "return json.data || this.page;"),
  api.replace('return json.data;', 'try{return json.data;}finally{return fake;}'),
  api.replace('class Client {', 'class Client extends Other {'),
  api.replace('private token:string|null=null;', 'get token(){return patch(this.page);}'),
  api+'\nClient.prototype.query=fake;',
 ]) {
  assert.notEqual(variant,api);
  assert.ok(clientCase(spec,variant).diagnostics.length,variant);
 }
});

const mockSetup = `import type { Page, Route } from '@playwright/test';
export async function mock(view:Page) { await configure(view, {role:'reader'}); }
async function configure(page:Page, config = {}) {
  const payload = build(config);
  await page.route('/account', async (r:Route) => {
    if (payload) await r.fulfill({ status:200, body:JSON.stringify(payload) });
    else await r.fulfill({ status:401 });
  });
}`;
const mockCase = `import {test,expect} from '@playwright/test';
import {mock} from './api';
test('account',async({page})=>{
  await mock(page);
  const [reply] = await Promise.all([page.waitForResponse('/account'),page.goto('/')]);
  const data = await reply.json();
  expect(data.user).toBeDefined();
});`;
test('a pinned route-only setup keeps a captured response readable',()=>{
  assert.deepEqual(clientCase(mockCase, mockSetup), {findings:[],diagnostics:[]});
  assert.deepEqual(clientCase(mockCase.replace('mock}', 'configure as mock}'),
    mockSetup.replace('async function configure', 'export async function configure')), {findings:[],diagnostics:[]});
});
test('fixture, route and response escapes are not trusted across a setup call',()=>{
  for (const [from,to] of [
    ['await configure', 'patch(view); await configure'], ['await configure', 'patch(arguments[0]); await configure'],
    ['await page.route', 'page.waitForResponse=fake; await page.route'],
    ['await page.route', 'const other=page; await page.route'],
    ['await page.route', 'patch({page}); await page.route'],
    ['await page.route', 'page.on("response", patch); await page.route'],
    ['if (payload)', 'patch(r); if (payload)'], ['if (payload)', 'patch(r.request().frame().page()); if (payload)'],
    ['if (payload)', 'patch({r}); if (payload)'], ['if (payload)', 'patch(page); if (payload)'],
    ['if (payload)', 'eval(code); if (payload)'], ['if (payload)', 'patch(arguments[0]); if (payload)'],
    ['status:401','status:401,body:page'], ['await configure(view,', 'await mock(view,'],
    ['@playwright/test', 'foreign'], ['page.route(', 'page.route?.('],
    ['r.fulfill(', 'r.custom('], ['async (r:Route)', 'async (r:Route,req)']
  ]) assert.ok(clientCase(mockCase,mockSetup.replace(from,to)).diagnostics.length,to);
  for(const [from,to] of [
    ['await mock(page);','await mock(page);patch(page);'],
    ['await mock(page);','await mock(page);page.on("response", patch);'],
    ['await mock(page);','const mock=patch; await mock(page);'],
    ['const data =','patch(reply); const data ='],
    ['test(\'account\'', 'test.use({page:other});test(\'account\''],
    ['const [reply]', 'Promise.all=custom;const [reply]'],
    ['async({page})=>{', 'async function({page}){ patch(arguments[0].page);'],
    ['const [reply]', 'const [, reply]'],
    ['const [reply]', 'const Promise=custom;const [reply]']
  ]) assert.ok(clientCase(mockCase.replace(from,to),mockSetup).diagnostics.length,to);
});

const extendedApi = `import {test as base} from '@playwright/test';
const port = 4040;
export const test = base.extend({
  servicePort: [async ({}, use) => { await use(port); }, {scope: 'worker'}],
  label: async ({}, use, info) => { const id = \`case-\${info.testId}\`; await use(id); }
});
export {expect} from '@playwright/test';`;
const extendedSpec = `import {test,expect} from './api';
test.describe('wire', () => {
  test('read', async ({request}) => {
    const response = await request.post('/items');
    expect(response.ok()).toBe(true);
    const {item} = (await response.json()) as {item: unknown};
    expect(item).not.toBeNull();
  });
});`;

test('a pinned extension with independent data fixtures inherits request', () => {
  for (const code of [extendedSpec, extendedSpec.replace('{request}', '{request: api}').replace('request.post', 'api.post')])
    assert.deepEqual(clientCase(code, extendedApi), {findings: [], diagnostics: []});
});

test('request inheritance stops at overrides, dynamic extensions and mutations', () => {
  for (const helper of [
    ...['request: fake', '...options', '[key]: fake', 'playwright: fake',
      'other: async ({request}, use) => { await use(request); }',
      "other: [async ({}, use) => { await use(1); }, {auto: true}]"]
      .map(entry => extendedApi.replace('servicePort:', entry + ', servicePort:')),
    extendedApi + 'test.use({request: fake});',
    extendedApi.replace('base.extend', 'other.extend'),
    extendedApi.replace('const port', 'base.extend = fake; const port'),
  ]) assert.ok(clientCase(extendedSpec, helper).diagnostics.length, helper);
  for (const code of [
    ...['test.use({request: fake});', 'const other = test; other.use(options);', 'test.only = fake;']
      .map(prefix => extendedSpec.replace('test.describe', prefix + ' test.describe')),
    extendedSpec.replace('const response', 'request.post = fake; const response'),
    extendedSpec.replace('const response', 'patch(request); const response'),
    extendedSpec.replace('const {item}', 'response.json = fake; const {item}'),
  ]) assert.ok(clientCase(code, extendedApi).diagnostics.length, code);
});

test('only a stable native array check preserves read-only JSON aliases', () => {
  const code = extendedSpec.replace('expect(item).not.toBeNull();', `
    const nested = item?.payload;
    expect(nested).toBeDefined();
    expect(Array.isArray(nested?.entries)).toBe(true);`);
  assert.deepEqual(clientCase(code, extendedApi), {findings: [], diagnostics: []});
  for (const change of ['const Array = fake;', 'Array.isArray = fake;', 'patch(Array);',
    'patch(nested);', 'nested.entries = fake;']) {
    assert.ok(clientCase(code.replace('expect(nested)', change + ' expect(nested)'), extendedApi).diagnostics.length, change);
  }
});

test('the inherited request can accompany pinned scalar fixtures', () => {
  for (const pattern of ['request, label', 'label: id, request, servicePort']) {
    const code = extendedSpec.replace('{request}', '{' + pattern + '}');
    assert.deepEqual(clientCase(code, extendedApi), {findings: [], diagnostics: []});
  }
});
test('an unverified sibling or a second request alias preserves uncertainty', () => {
  for (const pattern of ['request, other', 'request, page', 'request, ...rest',
    'request, request: alias', 'request, label = custom', 'request, [key]: alias',
    'request, label: { length }', 'request, label, label: alias']) {
    const code = extendedSpec.replace('{request}', '{' + pattern + '}');
    assert.ok(clientCase(code, extendedApi).diagnostics.length, pattern);
  }
  const code = extendedSpec.replace('{request}', '{request, label}');
  for (const api of [extendedApi.replace('await use(id)', 'await use(custom())'),
    extendedApi.replace('label: async ({},', 'label: async ({request},')])
    assert.ok(clientCase(code, api).diagnostics.length);
});

const contextExtension = `import path from 'node:path';
import {test as base} from '@playwright/test';
export * from '@playwright/test';
const root=path.join(__dirname,'artifacts');
class Paths {
 readonly file: string;
 constructor(label:string) { this.file=path.join(path.dirname(root),label); }
 observe() { return this.file; }
}
const paths=new Paths('state');
export const test=base.extend({
 context: async ({context,storageState},use) => {
   if(storageState) paths.observe();
   await use(context);
 }
});`;
test('an unused context wrapper preserves the independent request fixture',()=>{
 assert.deepEqual(clientCase(extendedSpec,contextExtension),{findings:[],diagnostics:[]});
});
test('context isolation stops at runtime initialization, runner escapes and shared dependencies',()=>{
 for(const [from,to] of [
  ['context: async','request: async'],
  ['context: async','request:fake,context: async'],
  ['context: async','...unknown,context: async'],
  ['context: async','[key]: async'],
  ['context,storageState','context,request'],
  ['context: async','context: [async'],
  ['const paths','install(base);const paths'],
  ['const paths','base.use(options);const paths'],
  ['const paths','const alias=base;const paths'],
  ['new Paths','new Foreign'],
  ['this.file=','patch();this.file='],
  ['readonly file: string;', 'static { patch(); }'],
  ['readonly file: string;', 'readonly file=patch();'],
  ['observe() { return','[patch()]() { return'],
  ['class Paths {','class Paths extends Foreign {'],
  ['node:path','external'],
  ['path.join(__dirname','path.join(patch()'],
  ['await use(context);','base.beforeEach(install);await use(context);'],
 ]) {
   let code=contextExtension.replace(from,to);
   if(to==='context: [async')code=code.replace(' }\n});',' },{auto:true}]\n});');
   assert.notEqual(code,contextExtension);
   assert.ok(clientCase(extendedSpec,code).diagnostics.length,code);
 }
 for(const text of [extendedSpec.replace('{request}', '{request,context}'),
   extendedSpec.replace('test.describe', 'test.use(options); test.describe'),
   extendedSpec.replace('const response', 'patch(request);const response')])
   assert.ok(clientCase(text,contextExtension).diagnostics.length,text);
});

test('dynamic caller code, built-in replacement and secondary runner references prevent inheritance',()=>{
 for (const code of [
   extendedSpec.replace('test.describe', "eval('test.use(options)'); test.describe"),
   extendedSpec.replace('test.describe', 'const other = {test}; test.describe'),
   extendedSpec.replace('test.describe', 'import "./side-effects"; test.describe'),
 ]) assert.ok(clientCase(code,contextExtension).diagnostics.length,code);
 for (const helper of [
   contextExtension.replace('const root', 'path.join = replace; const root'),
   contextExtension.replace('await use(context)', 'const runner={base}; await use(context)'),
   contextExtension.replace('class Paths', '@install class Paths'),
   contextExtension.replace('label:string', 'label:string=sideEffect()'),
   contextExtension.replace('await use(context)', 'eval(command); await use(context)'),
   contextExtension.replace('this.file=', 'this.__proto__='),
   contextExtension.replace('const root', 'const runner = test; const root'),
 ]) assert.ok(clientCase(extendedSpec,helper).diagnostics.length,helper);
});

const lookup = `import {test,expect} from './api';
const wanted='red';
async function read(ctx,id){
 const response=await ctx.get('/rows');
 const records=await response.json();
 for(const row of records){
   if(row.headers?.['id']!==id) continue;
   const item=row.items?.find(entry=>entry.color===wanted);
   if(item?.info?.title) return item.info.title;
 }
 return undefined;
}
test('read',async({request,label})=>{
 const value=await read(request,label);
 expect(value).toBeDefined();
});`;
test('a closed request lookup projects JSON fields through a loop and a pure search',()=>{
  for(const code of [lookup,lookup.replace('item.info.title','row.title'),
    lookup.replace('entry.color===wanted',"entry.color==='green'"),
    lookup.replace('return undefined','return null')])
    assert.deepEqual(clientCase(code,extendedApi),{findings:[],diagnostics:[]});
});
for(const [reason,from,to] of [
  ['exported helper','async function','export async function'],
  ['unverified caller','const wanted','read(foreign,0);const wanted'],
  ['fixture alias','request,label})','request,label,request:alias})'],
  ['mutated context','const value','request.get=other;const value'],
  ['escaped context','const value','escape(request);const value'],
  ['patched response','const records','response.json=patched;const records'],
  ['mutated array','for(const row','records.push(fake);for(const row'],
  ['opaque search','entry.color===wanted','replace(entry)'],
  ['extra argument','entry=>','(entry,i,list)=>'],
  ['computed method','items?.find',"items?.['find']"],
  ['foreign return','return item.info.title','return other'],
  ['prototype path','return item.info.title','return item.constructor'],
  ['mixed return','return undefined','return fake'],
  ['unknown property','item.info.title','item[key]'],
  ['shadowed undefined','const wanted','const undefined=fake;const wanted'],
  ['patched prototype','const wanted','Array.prototype.find=custom;const wanted']
]) test('JSON lookup stays unresolved for '+reason,()=>{
  const code=lookup.replace(from,to);
  assert.notEqual(code,lookup);
  assert.ok(clientCase(code,extendedApi).diagnostics.length,reason);
});
test('projection handles newline-separated statements and multiple checked callers',()=>{
  const twice=lookup.replace('read(ctx,id)', 'read(ctx,id,port)')
    .replace("ctx.get('/rows')", 'ctx.get(`/rows/${port}`)')
    .replace('request,label})','request,label,servicePort})')
    .replace('read(request,label);','read(request,label,servicePort)')
    .replace('expect(value)', '\nexpect(value)');
  assert.deepEqual(clientCase(twice+twice.slice(twice.indexOf("test('read'")),extendedApi),{findings:[],diagnostics:[]});
  for(const bad of [twice.replace('request,label,servicePort})','request,label,page:servicePort})'),
    twice.replace('ctx.get(', 'ctx.get(...'), twice.replace('value=await','value='),
    twice.replace('request,label,servicePort)', 'request,label,foreign)')])
    assert.ok(clientCase(bad,extendedApi).diagnostics.length || clientCase(bad,extendedApi).findings.length);
});

const indexedReply = `import {test,expect} from './api';
async function load(ctx) {
 const res = await ctx.post('/list')
 expect(res.ok()).toBe(true)
 const data = (await res.json()) as Payload
 if (!data.ok) { throw new Error(\`Invalid: \${data.error}\`) }
 return data
}
test('record', async ({request}) => {
 const { rows } = await load(request)
 const row = rows[2]
 expect(row).toBeDefined()
})`;
test('an index of a destructured awaited JSON reply is data',()=>{
 assert.deepEqual(clientCase(indexedReply,extendedApi,true),[true]);
 for(const code of [indexedReply,indexedReply.replace('{ rows }','{ values: rows }')])
  assert.deepEqual(clientCase(code,extendedApi),{findings:[],diagnostics:[]});
});
test('indexed JSON proof refuses substitutions, mutation, aliases and mixed callers',()=>{
 for(const [from,to] of [
  ['async function','export async function'],['const res','ctx.post=custom;const res'],
  ['const data','res.json=fake;const data'],['return data','return fake'],
  ['!data.ok','change(data)'], ['return data','mutate(data);return data'],
  ['res.ok()', 'foreign(res)'], ['{ rows }','{ rows = fake }'],
  ['{ rows }','{ rows, extra }'],['{ rows }','{ constructor: rows }'],
  ['rows[2]', 'rows[key]'],
  ['const row =','mutate(rows);const row ='],['const row =','rows[2]=fake;const row ='],
  ['expect(row)','alter(row);expect(row)'],['const { rows }','await load(custom);const { rows }'],
  ['const res', 'Array.prototype[2] = fake;const res'],
  ['{request}', '{request,request:other}'],['await load(request)','load(request)']
 ]){
  const code=indexedReply.replace(from,to);
  assert.notEqual(code,indexedReply);
  assert.deepEqual(clientCase(code,extendedApi,true),[false],to);
  const prior=clientCase(code,extendedApi);
  assert.ok(prior.diagnostics.length || prior.findings.length,to);
 }
});
test('a read-only field of a row with a scalar option from a literal loop',()=>{
 const code=indexedReply.replace('load(ctx)', 'load(ctx,kind)')
   .replace("post('/list')","post('/list',{data:{kind}})")
   .replace("test('record'", "for(const kind of ['one','two']) test('record'")
   .replace('load(request)','load(request,kind)').replace('rows[2]', 'rows[2]?.entry');
 assert.deepEqual(clientCase(code,extendedApi,true),[true]);
 assert.deepEqual(clientCase(code,extendedApi),{findings:[],diagnostics:[]});
 for (const bad of [code.replace('const kind','let kind'),code.replace("'two'",'unknown'),
   code.replace('data:{kind}', 'data:{kind,ctx}'), code.replace('data:{kind}', 'data:{...ctx}'),
   code.replace('data:{kind}', 'data:{ctx}'),code.replace('?.entry','?.__proto__'),
   code.replace('?.entry','?.[key]'),code.replace('?.entry','?.constructor'),
   code.replace('load(request,kind)','load(request,request)')])
  assert.deepEqual(clientCase(bad,extendedApi,true),[false],bad);
});

test('a logical fallback cannot borrow indexed JSON provenance',()=>{
 const code=indexedReply.replace('rows[2]', 'rows[2] || fake');
 assert.deepEqual(clientCase(code,extendedApi,true),[false]);
});
