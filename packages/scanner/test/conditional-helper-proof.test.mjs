// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createScope } from '../src/scope.mjs';
import { conditionalAssertions } from '../src/conditional-assertions.mjs';
function run(text) {
 const filename='/pinned/case.spec.ts',bytes=Buffer.from(text);
 const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],root:{canonical:'/pinned',kind:'directory'},candidates:[{path:filename,identity:{size:String(bytes.length),sha256:createHash('sha256').update(bytes).digest('hex')}}]};
 return conditionalAssertions(bytes,filename,{scope:createScope({manifest,sources:new Map([[filename,bytes]])})});
}
const body = `import * as fs from 'node:fs';
import {test,expect} from '@playwright/test';
async function waitForRebuild(previous) {
 const start=Date.now();
 while(Date.now()-start<10000){
  try {const stat=fs.statSync('x');if(stat.mtimeMs>previous)return;}catch{}
  await new Promise(r=>setTimeout(r,250));
 }
 throw new Error('timeout');
}
test.beforeAll(async()=>{if(changed)await waitForRebuild(0);});`;
test('a source-visible native file polling helper contains no conditional assertion',()=>{
 assert.deepEqual(run(body).diagnostics,[]);
 assert.deepEqual(run(body).findings,[]);
});
for(const [name,code] of [
 ['foreign fs',body.replace('node:fs','custom')],
 ['patched fs',body.replace('async function','fs.statSync=custom;async function')],
 ['custom timeout',body.replace('async function','const setTimeout=custom;async function')],
 ['asserting callback',body.replace('setTimeout(r,250)','setTimeout(()=>expect(false).toBe(true),250)')],
 ['custom Promise',body.replace('async function','const Promise=custom;async function')],
 ['global timer replacement',body.replace('async function','globalThis.setTimeout=custom;async function')],
 ['global Promise replacement',body.replace('async function','globalThis.Promise=custom;async function')],
 ['escaping resolver',body.replace('setTimeout(r,250)','external(r);setTimeout(r,250)')],
]) test(name+' retains assertion or uncertainty',()=>{const r=run(code);assert.ok(r.diagnostics.length||r.findings.length);});

const attachment = `import {test,expect} from '@playwright/test';
test.afterEach(async ({}, info) => {
  const path = await getReport();
  if (path) {
    await info.attach('report', {path: path, contentType: 'text/plain'});
  }
});`;
test('a sole test-info attachment cannot gate an assertion', () => {
  assert.deepEqual(run(attachment), {findings:[], diagnostics:[]});
});
test('unknown, modified or escaped test info and nested calls remain open', () => {
  for (const text of [
    attachment.replace('@playwright/test','custom'),
    attachment.replace('import {test','import {type test'),
    attachment.replace('test.afterEach(async ({}, info) => {','').slice(0,-3),
    attachment.replace('afterEach','step'),
    attachment.replace('afterEach','afterAll'),
    attachment.replace('info) =>','info = custom) =>'),
    attachment.replace('const path', 'info.attach = custom; const path'),
    attachment.replace('const path', 'consume({info}); const path'),
    attachment.replace('const path', 'const alias = info; alias.attach = other; const path'),
    attachment.replace('path: path','path: snapshot()'),
    attachment.replace('path: path','...options'),
    attachment.replace('info.attach','other.attach'),
    attachment.replace('info.attach','info[method]'),
    attachment.replace('test.afterEach','test.afterEach = custom; test.afterEach'),
  ]) assert.ok(run(text).diagnostics.length, text);
});
test('a conditional assertion beside an attachment still gates a check', () => {
  const result=run(attachment.replace('await info.attach', 'expect(path).toBeTruthy(); await info.attach'));
  assert.ok(result.findings.some(x=>x.variant==='conditional-assertion'));
});

const apiFailure = `import {test,expect,request} from '@playwright/test';
async function load() {
  const ctx = await request.newContext();
  const res = await ctx.get('/resource');
  if (!res.ok()) {
    const text = await res.text();
    throw new Error(\`Failure \${res.status()} \${text}\`);
  }
  return res.json();
}`;
const fixtureFailure = apiFailure.replace('async function load() {\n  const ctx = await request.newContext();',
  "test('read',async ({request:ctx})=>{").replace(/}$/, '});');
test('official response reads in an error branch do not gate an assertion', () => {
  for (const source of [apiFailure, fixtureFailure, apiFailure.replace('const text = await res.text();','const text = res.statusText();')])
    assert.deepEqual(run(source), { findings: [], diagnostics: [] });
});
for (const [label, text] of [
  ['external response', apiFailure.replace('ctx.get', 'foreign.get')],
  ['not awaited', apiFailure.replace('await ctx.get','ctx.get').replace('if (!res.ok())', 'const failed = await check(); if (failed)')],
  ['mutable response', apiFailure.replace('const res','let res')],
  ['patched status', apiFailure.replace('if (!res', 'res.status = custom; if (!res')],
  ['escaped response', apiFailure.replace('if (!res', 'patch(res); if (!res')],
  ['patched producer', apiFailure.replace('const res', 'ctx.get = custom; const res')],
  ['escaped context', apiFailure.replace('const res', 'patch(ctx); const res')],
  ['unproven call', apiFailure.replace('await res.text()', 'await read(res.text())')],
  ['foreign module', apiFailure.replace('@playwright/test','custom')],
  ['overridden fixture', fixtureFailure.replace("test('read'", "test.use({request: foreign}); test('read'")],
  ['sibling fixture alias', fixtureFailure.replace('request:ctx', 'request:ctx, request:alias').replace('const res','patch(alias); const res')],
  ['patched constructor', apiFailure.replace('const ctx','request.newContext=custom; const ctx')],
  ['altered Error', apiFailure.replace('const res', 'const Error=custom; const res')],
]) test('keep conditional uncertainty for '+label, () => {
  assert.ok(run(text).diagnostics.some(d => d.message.includes('awaited variable')));
});
test('response data does not excuse a gated assertion', () => {
  const r = run(fixtureFailure.replace('const text = await res.text();', 'expect(res.status()).toBe(404);'));
  assert.ok(r.findings.some(f=>f.variant==='conditional-assertion'));
});
for (const [label, text] of [
  ['duplicate factory import', "import {request as other} from '@playwright/test'; other.newContext = fake;\n" + apiFailure],
  ['duplicate factory binding', apiFailure.replace('expect,request','expect,request,request as other').replace('const ctx','patch(other); const ctx')],
  ['namespace factory patch', "import * as pw from '@playwright/test'; patch(pw.request);\n" + apiFailure],
  ['response observer', apiFailure.replace('if (!res', 'expect(res).customMatcher(); if (!res')],
  ['direct factory escape', apiFailure.replace('const ctx', 'patch(request); const ctx')],
  ['computed response', apiFailure.replace('res.text()', "res['text']()")],
  ['tagged message', apiFailure.replace('new Error(', 'new Error(check')],
  ['mutated error constructor', apiFailure.replace('const ctx', 'globalThis.Error = custom; const ctx')],
]) test('a second path to the response stays open for ' + label, () => {
  assert.ok(run(text).diagnostics.some(d => d.message.includes('awaited variable')));
});
const pageFailure = apiFailure.replace("async function load() {\n  const ctx = await request.newContext();",
  'async function load(view) {').replace('ctx.get', 'view.request.get') +
  "\ntest('case', async ({page}) => { await load(page); });";
test('a closed helper may read a response through an unmodified Page fixture', () => {
  assert.deepEqual(run(pageFailure), { findings: [], diagnostics: [] });
  assert.deepEqual(run(pageFailure.replace('await load(page)', 'await page.waitForFunction(() => true); await load(page)')),
    { findings: [], diagnostics: [] });
});
for (const [label, text] of [
  ['mixed calls', pageFailure+'\nload(foreign);'],
  ['open helper', pageFailure.replace('async function load','export async function load')],
  ['patched API request',pageFailure.replace('await load(page)', 'page.request.get = foreign; await load(page)')],
  ['context alias',pageFailure.replace('await load(page)', 'const rq = page.request; patch(rq); await load(page)')],
  ['escaped fixture',pageFailure.replace('await load(page)', 'patch(page); await load(page)')],
  ['page override',pageFailure.replace("test('case'", "test.use({page: custom}); test('case'")],
  ['duplicate page',pageFailure.replace('{page}', '{page, page: alias}')],
  ['helper replaces API',pageFailure.replace('const res','patch(view.request); const res')],
  ['indirect invocation',pageFailure.replace('await load(page)', 'await load.call(null,page)')],
]) test('an open Page request keeps uncertainty for '+label, () => {
  assert.ok(run(text).diagnostics.some(d => d.message.includes('awaited variable')));
});

const collected = `import {expect} from '@playwright/test';
async function audit(){
  const messages = [];
  const note = value => messages.push(value);
  const bad = await check();
  if (bad) { note('broken'); }
  expect(messages, messages.join(',')).toEqual([]);
}`;
test('a conditional append leaves the assertion outside the branch',()=>{
  assert.deepEqual(run(collected),{findings:[],diagnostics:[]});
});
for (const [name,change] of [
  ['escaped list','share(messages);'],
  ['shorthand escape','share({messages});'],
  ['patched push','messages.push = assert;'],
  ['patched prototype','Array.prototype.push = assert;'],
  ['indirect prototype change','Object.getPrototypeOf([]).push = assert;'],
  ['modified collector','note = other;'],
  ['dynamic access','eval(code);'],
]) test(name+' leaves the helper unresolved',()=>{
  assert.ok(run(collected.replace('if (bad)',change+' if (bad)')).diagnostics.length);
});
test('a branch-local assertion or argument still counts',()=>{
  for (const code of [collected.replace("note('broken')","note(expect(x).toBe(1))"),
    collected.replace('messages.push(value)','expect(value).toBe(1)')])
    assert.ok(run(code).findings.some(f=>f.patternId==='#5a'));
});

test('the final check must use the same list and a proven matcher root',()=>{
  for (const text of [
    collected.replace('expect(messages,', 'expect(other,'),
    collected.replace('expect(messages,', 'custom(messages,'),
    collected.replace('toEqual([])', 'toEqual([1])'),
    collected.replace('messages.push(value)', 'messages.push(assert(value))'),
    collected.replace("note('broken')", 'note(getMessage())'),
    collected.replace('const messages = [];','const messages = existing;'),
  ]) assert.ok(run(text).diagnostics.length || run(text).findings.length, text);
});

const httpFailure = `import {test,expect} from '@playwright/test';
test.beforeAll(async()=>{
 const reply=await fetch('/records');
 if(!reply.ok && reply.status!==409){
   throw new Error(\`unexpected \${reply.status}: \${await reply.text()}\`);
 }
});`;
test('a native response error message does not gate an assertion',()=>{
 assert.deepEqual(run(httpFailure),{findings:[],diagnostics:[]});
});
test('custom response reads and additional checks remain subject to review',()=>{
 for(const code of [
  httpFailure.replace('const reply','const fetch=fake; const reply'),
  httpFailure.replace('if(!','patch({reply});if(!'),
  httpFailure.replace('if(!','reply.text=assertBody;if(!'),
  httpFailure.replace('if(!','Response.prototype.text=assertBody;if(!'),
  httpFailure.replace('reply.text()', 'reply.text(verify())'),
  httpFailure.replace('throw new Error','verify();throw new Error'),
  httpFailure.replace('throw new Error','expect(reply.status).toBe(400);throw new Error'),
  httpFailure.replace('new Error','new CustomError'),
 ]){
  const result=run(code);
  assert.ok(result.findings.length||result.diagnostics.length,code);
 }
});
const jsonFailure = `import {test,expect} from "@playwright/test";
async function read(url) {
 const res = await fetch(url);
 const payload = await res.json();
 if (payload.errors?.length) {
   throw new Error(\`Request failed: \${JSON.stringify(payload.errors)}\`);
 }
 return payload.data;
}`;
test('throwing a fresh JSON field as text cannot bypass an assertion', () => {
 for (const code of [jsonFailure,jsonFailure.replace('?.length) {','?.length)').replace('\n }','')])
  assert.deepEqual(run(code),{findings:[], diagnostics:[]});
});
test('custom serializers, replaced data and extra branch work stay open', () => {
 for (const code of [
  jsonFailure.replace('read(url)', 'read(url, JSON)'),
  jsonFailure.replace('read(url)', 'read(url, fetch)'),
  jsonFailure.replace('read(url)', 'read(url, Error)'),
  jsonFailure+'\nJSON.stringify = check;',
  jsonFailure+'\nconst alias=JSON;alias.stringify=check;',
  jsonFailure.replace('payload.errors)}','payload.errors, verify)}'),
  jsonFailure.replace('res.json()', 'other.json()'),
  jsonFailure.replace('const payload', 'patch(res);const payload'),
  jsonFailure.replace('if (','patch(payload);if ('),
  jsonFailure.replace('if (','if (patch(payload) && '),
  jsonFailure.replace('throw new','patch(payload);throw new'),
  jsonFailure.replace('throw new','verify();throw new'),
  jsonFailure.replace('payload.errors)}','other.errors)}'),
 ]) {
   assert.notEqual(code,jsonFailure);
   const r=run(code);
   assert.ok(r.diagnostics.length || r.findings.length,code);
 }
});

const routePass = `import {test,expect} from '@playwright/test';
test('proxy',async({page})=>{
 await page.route('/data',async route=>{
   const response=await route.fetch();
   const json=await response.json();
   if(json.errors?.some(e=>e.code==='EXPIRED')){
     await route.fulfill({response});
     return;
   }
   await route.fulfill({response,json});
 });
});`;
test('fulfilling a route with the prior response does not gate an assertion',()=>{
 assert.deepEqual(run(routePass),{findings:[],diagnostics:[]});
});
test('a route that can be replaced or run extra work cannot borrow the pass-through proof',()=>{
 for(const [from,to] of [
   ['page.route','custom.route'], ['await page.route','page.route=fake;await page.route'],
   ['async route=>','async (route=fake)=>'],
   ['const response','patch(route);const response'],
   ['const response','expose({route});const response'],
   ['const response','route.fulfill=verify;const response'],
   ['fulfill({response})','fulfill({response:verify()})'],
   ['fulfill({response})','custom({response})'],
   ['await route.fulfill','verify();await route.fulfill'],
   ['await route.fulfill','expect(json).toBeTruthy();await route.fulfill'],
 ]) {
   const code=routePass.replace(from,to);
   assert.notEqual(code,routePass);
   const result=run(code);
   assert.ok(result.findings.length||result.diagnostics.length,code);
 }
});

const requestGuard = `import { test } from '@playwright/test';
async function cleanup(client) {
  const reply = await client.delete('/resource');
  if (!reply.ok() && reply.status() !== 404) {
    throw new Error(\`failed: \${reply.status()}\`);
  }
}
async function inspect(client) { await client.get('/items'); }
test.afterAll(async ({request}) => {
  await inspect(request);
  await cleanup(request);
});`;
test('private request helper failures only read status across proven callers', () => {
  for (const code of [requestGuard, requestGuard.replace('afterAll', 'beforeAll'),
    requestGuard.replace('afterAll', 'afterEach'), requestGuard.replace('{request}', '{request: alias}').replaceAll('(request)', '(alias)')])
    assert.deepEqual(run(code), {findings: [], diagnostics: []});
});
test('request helper requires an intact context, a closed call graph and official registration', () => {
  for (const [from, to] of [
    ['async function cleanup', 'export async function cleanup'],
    ['test.afterAll', 'const escape = cleanup; test.afterAll'],
    ['test.afterAll', 'cleanup(foreign); test.afterAll'],
    ['test.afterAll', 'test.use({request: fake}); test.afterAll'],
    ['test.afterAll', 'test.afterAll = fake; test.afterAll'],
    ['test.afterAll', 'fake.afterAll'],
    ['{request}', '{request, request: alias}'],
    ['await inspect(request);', 'patch(request);'],
    ['await client.get', 'client.delete = fake; await client.get'],
    ['await client.get', 'patch(arguments[0]); await client.get'],
    ['await client.get', 'store({client}); await client.get'],
    ['await client.get', 'await inspect(client); await client.get'],
    ['const reply', 'client.delete = fake; const reply'],
    ['if (!reply', 'reply.status = fake; if (!reply'],
    ['cleanup(request)', 'cleanup(...[request])'],
  ]) assert.ok(run(requestGuard.replace(from, to)).diagnostics.some(d => d.message.includes('awaited variable')), to);
});

const skipGuard = `import { test, expect } from '@playwright/test';
test('panel', async () => {
  const control = getControl();
  if (!(await control.isVisible().catch(() => false))) {
    test.skip(true, 'panel unavailable');
    return;
  }
  expect(result).toBe(true);
});`;
test('an unconditional runner skip precludes a successful assertion bypass even for an unknown condition', () => {
  for (const code of [skipGuard, skipGuard.replaceAll('test(', 'check(').replace('test.skip', 'check.skip')
    .replace('{ test,', '{ test as check,'), skipGuard.replace('skip(true', 'fixme(true')]) {
    assert.deepEqual(run(code), { diagnostics: [], findings: [] });
  }
});
test('uncertain skip identity, reachability or arguments preserve the unknown UI gate', () => {
  for (const [from, to] of [
    ['true,', 'enabled,'], ['true,', 'false,'], ['true,', '...args,'],
    ["'panel unavailable'", 'reason()'], ['test.skip', 'test.skip?.call'], ['test.skip', 'other.skip'],
    ['test.skip', 'test?.skip'], ['test.skip', 'const test = fake; test.skip'],
    ['test.skip', 'test.skip = fake; test.skip'], ['test.skip', 'patch(test); test.skip'],
    ['test.skip', 'const alias = test; alias.skip = fake; test.skip'],
    ['test.skip', 'test["skip"] = fake; test.skip'], ['test.skip', 'test.skip.bind(test); test.skip'],
    ['test.skip', 'if (enabled) test.skip'], ['test.skip', 'expect(x).toBe(true); test.skip'],
    ['test.skip', 'try { test.skip(true, "oops"); } catch {} //'],
    ['return;', 'return work();'], ['if (!', 'if (flag) if (!'],
    ['test(\'panel\'', 'custom(\'panel\''], ['test(\'panel\'', 'test.step(\'panel\''],
    ['import { test,', "import other from '@playwright/test'; other.skip = fake; import { test,"],
    ['import { test,', "import { test as other } from '@playwright/test'; other.skip = fake; import { test,"],
    ['import { test,', "export {test as borrowed}; import { test,"],
    ['import { test,', 'import type { test,'], ['@playwright/test', './custom']
  ]) {
    const code = skipGuard.replace(from, to);
    assert.notEqual(code, skipGuard);
    assert.ok(run(code).diagnostics.length, to);
  }
  const other = skipGuard.replace('expect(result)', 'if(await control.isVisible()) expect(result)');
  assert.ok(run(other).diagnostics.length);
  assert.ok(run(other).findings.some(f => f.variant === 'conditional-assertion'));
});

const delayedHandoff = apiFailure.replace('const res', 'try { const res')
  .replace('return res.json();', 'if (ready) await consume(ctx); } finally { await ctx.dispose(); }');
test('response failure before a later context handoff has a stable status read', () => {
  for (const code of [delayedHandoff, apiFailure.replace('return res.json();', 'consume(ctx);'),
    delayedHandoff.replace('const res', "const previous = await ctx.post('/start'); const res")]) {
    assert.deepEqual(run(code), { diagnostics: [], findings: [] });
  }
});
test('a later spelling does not establish ordering through callbacks, loops, aliases or mutation', () => {
  for (const [from,to] of [
    ['const res', 'patch(ctx); const res'], ['const res', 'share({ctx}); const res'],
    ['const res', 'const copy=ctx; patch(copy); const res'], ['const res', 'ctx.get=fake; const res'],
    ['const res', 'ctx.on("response", patch); const res'], ['const res', 'eval(code); const res'],
    ['if (!res', 'patch(res); if (!res'], ['if (!res', 'res.status=fake; if (!res'],
    ['const ctx', 'const request = custom; const ctx'], ['await ctx.get', 'await ctx?.get'],
    ['const res', 'const res2 = await ctx.get(patch(ctx)); const res'],
    ['if (ready) await consume(ctx);', 'function later() { patch(ctx); }'],
    ['if (ready) await consume(ctx);', 'class Later { static run() { patch(ctx); } }'],
    ['if (ready) await consume(ctx);', 'register(() => patch(ctx));'],
    ['try {', 'while (ready) try {'], ['try {', 'for (;;) try {'],
    ['if (!res', 'expect(res).custom(); if (!res']
  ]) {
    const code = delayedHandoff.replace(from,to);
    assert.notEqual(code,delayedHandoff);
    assert.ok(run(code).diagnostics.some(d => d.message.includes('awaited variable')),to);
  }
  const actual = delayedHandoff.replace('const text =', 'expect(res.status()).toBe(401); const text =');
  assert.ok(run(actual).findings.some(f => f.variant === 'conditional-assertion'));
});

test('an unmodified route can continue without options and return', () => {
  const forward = routePass.replace('fulfill({response})', 'continue()');
  assert.deepEqual(run(forward), { findings: [], diagnostics: [] });
  for (const [from, to] of [
    ['page.route', 'custom.route'],
    ['async route=>', 'async (route=fake)=>'],
    ['const response', 'expose({route});const response'],
    ['const response', 'route.continue=verify;const response'],
    ['continue()', 'continue(verify())'],
    ['await route.continue()', 'expect(json).toBeTruthy();await route.continue()'],
    ['return;', 'return verify();'],
  ]) {
    const code = forward.replace(from, to);
    assert.notEqual(code, forward);
    const result = run(code);
    assert.ok(result.findings.length || result.diagnostics.length, code);
  }
});

const responseExit = `import {test} from '@playwright/test';
async function read(url) {
 const reply = await fetch(url);
 if (!reply.ok || !reply.body) {
   return {code: reply.status, failure: await reply.json()};
 }
 return consume(reply);
}`;
const errorExit = responseExit.replace('return {code: reply.status, failure: await reply.json()};',
  'throw new Error(`status ${reply.status}: ${await reply.text()}`);');
test('a later response handoff cannot change an earlier native failure read', () => {
 for (const text of [responseExit, errorExit])
   assert.deepEqual(run(text), { findings: [], diagnostics: [] });
});
test('a native failure read needs an isolated response and an intact branch', () => {
 for (const text of [responseExit,errorExit]) {
  for (const code of [
    text.replace('if (', 'publish(reply); if ('),
    text.replace('if (', 'if (mutate(reply) || '),
    text.replace('if (', 'if (mutate({reply}) || '),
    text.replace('fetch(url)', 'client.fetch(url)'),
    text.replace('if (', 'if (testBody(reply.body) || '),
    text.replace('const reply', 'const fetch=custom; const reply'),
    text.replace('return consume(reply);', 'function later(){return publish(reply)}'),
    text.replace('const reply', 'Response.prototype.json = fake; const reply'),
    text.replace('await reply.', 'await other.'),
    text.replace('await reply.', 'await verify() + await reply.'),
  ]) {
    const r=run(code);
    assert.ok(r.diagnostics.length || r.findings.length, code);
  }
 }
});

const readJson = `import {test,expect} from '@playwright/test';
async function poll(url) {
 for (let i=0;i<3;i++) {
  const reply = await fetch(url);
  if (reply.ok) {
   const row = (await reply.json()) as Record<string, unknown>;
   if (row.status === 'ok' && row.id) return row.id;
   if (row.status === 'failed') throw new Error('failed');
  }
 }
}`;
test('a direct JSON read under the same native response status cannot assert',()=>{
 for(const text of [readJson, readJson+'\nconst load = client => client.fetch();'])
  assert.deepEqual(run(text),{findings:[],diagnostics:[]});
});
test('a shadow, replacement or escaping JSON reader leaves the branch unresolved',()=>{
 for(const [from,to] of [
  ['await fetch(url)','await client.fetch(url)'],
  ['const reply','const fetch=custom;const reply'],
  ['const reply','globalThis.fetch=custom;const reply'],
  ['const reply','Response.prototype.json=custom;const reply'],
  ['const reply','fetch=custom;const reply'],
  ['if (reply.ok)','publish(reply);if (reply.ok)'],
  ['if (reply.ok)','patch({reply});if (reply.ok)'],
  ['if (reply.ok)','reply.json=custom;if (reply.ok)'],
  ['if (reply.ok)','const alias=reply;alias.json=custom;if (reply.ok)'],
  ['if (reply.ok)','if (reply.ok && other)'],
  ['reply.json()', 'reply.json(callback)'],
  ['reply.json()', 'other.json()'],
  ['reply.json()', 'reply?.json()'],
  ['const row', 'verify();const row'],
  ['return row.id','return check(row.id)'],
 ]) {
  const text=readJson.replace(from,to);
  assert.notEqual(text,readJson);
  assert.ok(run(text).diagnostics.some(d=>d.message.includes('awaited variable')),text);
 }
});
test('a guarded assertion after a native JSON read is still reviewed',()=>{
 const r=run(readJson.replace("if (row.status === 'ok' && row.id) return row.id;", "expect(row.id).toBe('ok');"));
 assert.ok(r.findings.some(f=>f.patternId==='#5a'));
});

test('a parameter method is never itself proof of a fetch response',()=>{
 for(const text of [
  readJson.replace('async function poll(url) {','const poll = async client => {')
    .replace('fetch(url)','client.fetch()'),
  readJson+'\nconst change = client => client.fetch=verify;',
  readJson.replace('return row.id','return new Validator(row)'),
  readJson.replace('return row.id','return tag`check`'),
 ]) assert.ok(run(text).diagnostics.some(d=>d.message.includes('awaited variable')), text);
});

const tolerance = `import {expect} from '@playwright/test';
export async function near(read, target) {
  const point = await read();
  if (point) {
    if (Math.abs(point.x - target) < 1) return;
  }
  throw new Error('outside tolerance');
}`;
test('an absolute difference alone does not gate an assertion', () => {
  assert.deepEqual(run(tolerance), {findings:[], diagnostics:[]});
});
test('an absolute difference keeps uncertain calls and constructors open', () => {
  for (const source of [
    'const Math = other; ' + tolerance,
    'Math.abs = other; ' + tolerance,
    'const m = Math; m.abs = other; ' + tolerance,
    'const { abs } = Math; ' + tolerance,
    'globalThis.Math.abs = other; ' + tolerance,
    'window.Math.abs = other; ' + tolerance,
    'Object.defineProperty(Math,"abs",descriptor); ' + tolerance,
    'eval(code); ' + tolerance,
    tolerance.replace('point.x - target','compute() - target'),
    tolerance.replace('point.x - target','...values'),
    tolerance.replace('Math.abs','Math?.abs'),
    tolerance.replace('Math.abs','custom.abs'),
    tolerance.replace('return;', 'return value;'),
    tolerance.replace('throw new Error', 'if (other) return; throw new Error'),
    tolerance.replace("throw new Error('outside tolerance');", "expect(result).toBe(true);"),
    tolerance.replace('throw new Error', 'expect(result).toBe(true); throw new Error'),
    tolerance.replace('if (Math', 'new Verifier(); if (Math'),
    tolerance.replace('if (Math', 'check`value`; if (Math'),
  ]) assert.ok(run(source).diagnostics.length, source);
  const checked = run(tolerance.replace('if (Math', 'expect(point.x).toBe(target); if (Math'));
  assert.ok(checked.findings.some(f=>f.patternId==='#5a'));
});

const observe = `import {test, expect} from '@playwright/test';
async function observe(page, button) {
  const pending = page.waitForResponse(r => r.url().includes('/items') && r.request().method() === 'POST');
  await button.click();
  await pending;
}
test('save', async ({page}) => {
  if (changed) await observe(page, page.locator('button'));
});`;
test('a private helper matching a response URL and HTTP method only observes', () => {
  assert.deepEqual(run(observe), {findings:[], diagnostics:[]});
});
test('response observations require closed callers and a read-only predicate', () => {
  for (const source of [
    'String.prototype.includes = other; ' + observe,
    observe.replace('const pending', 'expose(page); const pending'),
    observe.replace('const pending', 'change(arguments); const pending'),
    observe.replace('const pending', 'const leak = { page }; const pending'),
    observe.replace('async function', 'export async function'),
    observe.replace('if (changed)', 'page.waitForResponse = other; if (changed)'),
    observe.replace('if (changed)', 'const alias = page; alias.waitForResponse = other; if (changed)'),
    observe.replace('const pending', 'page.waitForResponse = other; const pending'),
    observe.replace('r =>', '(r = other) =>'),
    observe.replace('r =>', 'r => (r = other) &&'),
    observe.replace('r =>', 'r => check(r) &&'),
    observe.replace('r =>', 'r => expect(r.ok()).toBe(true) &&'),
    observe.replace('r.url()', 'r.custom()'),
    observe.replace('r.request()', 'r.request().custom()'),
    observe.replace('r.url()', 'r.url?.()'),
    observe.replace('includes', 'verify'),
    observe.replace("'/items'", 'predicate'),
    observe + '\nobserve(fake, other);',
  ]) {
    const result = run(source);
    assert.ok(result.diagnostics.length || result.findings.some(f => f.patternId === '#5a'), source);
  }
});

const measured = "import {test,expect} from '@playwright/test';\n"+
  "test('measure',async({page})=>{\n"+
  "const messages=[]; const note=value=>messages.push(value);\n"+
  "const item=page.locator('article'); const size=await item.boundingBox();\n"+
  "const lines=await item.evaluate(el=>el.clientHeight);\n"+
  "if(lines>2) note(\`too tall: \${lines}\`);\n"+
  "if(!size || size.width<20) note(\`width: \${size?.width ?? 0}\`);\n"+
  "expect(messages).toEqual([]);\n});";
test('interpolating measured data leaves the hard list assertion outside both branches',()=>{
  assert.deepEqual(run(measured),{findings:[],diagnostics:[]});
});
for(const [label,from,to] of [
  ['unresolved producer','item.evaluate(el=>el.clientHeight)','foreign()'],
  ['message call','${lines}','${format(lines)}'],
  ['getter','${lines}','${lines.hidden}'],
  ['modified measurement','if(!size','size.width=other; if(!size'],
  ['escaped measurement','if(!size','pass(size); if(!size'],
  ['indirect escape','if(!size','pass({size}); if(!size'],
  ['dynamic fallback','width ?? 0','width ?? report()'],
  ['foreign bounds','item.boundingBox()','external.boundingBox()'],
  ['untrusted collection','messages=[]','messages=other'],
  ['missing check','expect(messages).toEqual([]);','']
]) test('a formatted append remains unresolved for '+label,()=>{
  const result=run(measured.replace(from,to));
  assert.ok(result.diagnostics.some(d=>d.message.includes('awaited variable')),label);
});
test('an assertion evaluated while formatting a message still counts',()=>{
  assert.ok(run(measured.replace('${lines}','${expect(lines).toBe(3)}')).findings.some(f=>f.patternId==='#5a'));
});
test('a short-circuit truth test of a box does not expose it',()=>{
  const check=extra=>run(measured.replace('expect(messages)',extra+' expect(messages)'));
  assert.deepEqual(check('if(other && size && size.x>1) {}'),{findings:[],diagnostics:[]});
  for(const extra of ['pass(other && size);','const alias = other && size;', 'pass(size || other);',
      'const alias = other && size && size;', 'Object.assign(size,source);','delete size.width;'])
    assert.ok(check(extra).diagnostics.length,extra);
});
test('a private single-return evaluation can supply a message, an open helper cannot',()=>{
  const wrapped=measured.replace("test('measure'", "async function measure(root){return root.evaluate(()=>1);}\ntest('measure'")
    .replace('item.evaluate(el=>el.clientHeight)','measure(page)');
  assert.deepEqual(run(wrapped),{findings:[],diagnostics:[]});
  for(const text of [wrapped.replace('async function','export async function'),
    wrapped+'\nmeasure(untrusted);',wrapped.replace('return root.evaluate(()=>1)','return foreign()')])
    assert.ok(run(text).diagnostics.length);
});

const optionalTarget = `import {test,expect} from '@playwright/test';
async function choose(page, name) {
  const choice = name ? page.getByRole('option', {name}) : null;
  if (choice && await choice.count() > 0) await choice.click();
}
test('choose', async ({page}) => {
  if (enabled) await choose(page, 'a');
});`;
test('guarded count and click on a private nullable Locator are not assertions', () => {
  assert.deepEqual(run(optionalTarget), {findings:[], diagnostics:[]});
});
test('unknown alternatives, writes, escapes and custom calls remain uncertain', () => {
  for (const code of [
    optionalTarget.replace(': null', ': custom'),
    optionalTarget.replace('if (choice', 'choice.click = custom; if (choice'),
    optionalTarget.replace('if (choice', 'const alias = choice; if (choice'),
    optionalTarget.replace('choice.click()', 'choice.checkSomething()'),
    optionalTarget.replace("choose(page, 'a')", "choose(custom, 'a')"),
  ]) assert.ok(run(code).diagnostics.some(d => d.message.includes('transitive assertion')), code);
});
test('an assertion inside the guarded action is still detected', () => {
  const code = optionalTarget.replace('await choice.click()', 'expect(false).toBe(true)');
  const result = run(code);
  assert.ok(result.findings.length || result.diagnostics.length);
});

const localConfig = `import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'path';
const file = path.join(__dirname, 'config.json');
function lookup() {
 if (fs.existsSync(file)) {
   const state = JSON.parse(fs.readFileSync(file, 'utf8'));
   for (const group of state.groups ?? []) {
     for (const item of group.entries ?? []) {
       if (!item.name.startsWith('test') || !item.value) continue;
       const parsed = JSON.parse(item.value);
       return parsed;
     }
   }
 }
 throw new Error('missing');
}
test('lookup',()=>{ if (ready) lookup(); });`;
test('reading and filtering fresh local JSON has no assertion effect',()=>{
  assert.deepEqual(run(localConfig), {findings:[],diagnostics:[]});
});
test('custom readers, callbacks, escapes and mutated loop data remain uncertain',()=>{
  for (const [from,to] of [
    ['import fs from', 'import fs, {readFileSync as read} from'],
    ['function lookup', "const extra = import('fs'); function lookup"],
    ['node:fs','custom'], ["'path'","'custom'"], ['path.join(__dirname, \'config.json\')','external'],
    ['function lookup','fs.readFileSync = other; function lookup'],
    ['function lookup','const alias = fs; function lookup'],
    ['function lookup','JSON.parse = other; function lookup'],
    ['function lookup','String.prototype.startsWith = other; function lookup'],
    ["'utf8'))","'utf8'), revive)"], ['state.groups','other.groups'],
    ['group.entries ?? []','group.entries ?? custom'],
    ['if (!item','const alias = item; if (!item'],
    ['if (!item','const alias = {item}; if (!item'],
    ['if (!item','item.name = custom; if (!item'],
    ['for (const group','state.groups = custom; for (const group'],
    ['item.name.startsWith','item.name.verify'],
    ['if (!item','expect(item).toBeTruthy(); if (!item'],
  ]) {
    const code = localConfig.replace(from,to);
    assert.notEqual(code,localConfig);
    const result = run(code);
    assert.ok(result.diagnostics.length || result.findings.length, to);
  }
});

const recordFilter = `import {test,expect} from '@playwright/test';
const record = (input: unknown) => typeof input === 'object' && input !== null;
function valid(entries) {
  if (!entries) return false;
  return Array.isArray(entries) && entries.every(row => record(row) && typeof row === 'object');
}
test('valid',()=>expect(valid([])).toBe(true));`;
test('a local non-coercing type predicate inside a deferred callback cannot assert',()=>{
  assert.deepEqual(run(recordFilter),{findings:[],diagnostics:[]});
});
test('a callback with an unproven helper or another assertion still needs review',()=>{
  for (const [from, to] of [
    ['const record', 'let record'],
    ['input: unknown', 'input: unknown = verify()'],
    ["typeof input", "typeof input.verify()"],
    ['input !== null', 'input !== null && expect(input).toBeTruthy()'],
    ['input !== null', 'input !== null && external(input)'],
    ['record(row)', 'record(expect(row).toBeTruthy())'],
    ['record(row)', 'record(row) && expect(row).toBeTruthy()'],
    ['record(row)', 'record(row) && row.verify()'],
    ['record(row)', 'record(row) && new Check()'],
    ['record(row)', 'record(row) && verify`tag`'],
    ['record(row)', 'record(row) && row[dynamic]'],
  ]) {
    const code = recordFilter.replace(from,to);
    assert.notEqual(code,recordFilter);
    const r=run(code);
    assert.ok(r.diagnostics.length || r.findings.length,to);
  }
});

const decodedFilter = `import {test,expect} from '@playwright/test';
const record = (input: unknown) => typeof input === 'object' && input !== null;
function valid(entry) {
  if (!record(entry)) return false;
  const {body} = entry;
  if (body === null) return true;
  return Array.isArray(body.rows) && body.rows.every(row => record(row) && typeof row.role === 'string');
}
function client(request) {
  const read = async () => {
    const response = await request.get('/entries');
    const entries = await response.json();
    return (Array.isArray(entries) ? entries : []).filter(valid);
  };
  return {read};
}
test('rows',async ({request})=>{ const api=client(request); await api.read(); });`;
test('a record guard may read fields of isolated API JSON records',()=>{
  assert.deepEqual(run(decodedFilter),{findings:[],diagnostics:[]});
});
test('field access on unknown input or after mutation cannot borrow JSON provenance',()=>{
  for (const [from,to] of [
    ['function valid', 'export function valid'],
    ['function valid', 'valid({get body(){expect(false).toBeTruthy()}}); function valid'],
    ['const {body}', 'mutate(entry); const {body}'],
    ['const {body}', 'entry.body = other; const {body}'],
    ['return (Array','patch(entries); return (Array'],
    ['const entries', 'response.json = custom; const entries'],
    ['client(request);','client(fake);'],
    ['await response.json()', 'external'],
    ['.filter(valid)', '.map(wrap).filter(valid)'],
    ['record(row)', 'record(row) && expect(row).toBeTruthy()'],
    ['typeof row.role', 'typeof row.getRole()'],
    ['typeof input', 'typeof input.name'],
  ]) {
    const code = decodedFilter.replace(from,to);
    assert.notEqual(code,decodedFilter);
    const result=run(code);
    assert.ok(result.diagnostics.length || result.findings.length,to);
  }
});

const signal = `import {test,expect} from '@playwright/test';
test('reconnect', async ({page})=>{
  let announce!: () => void;
  const ready = new Promise<void>(resolve=>{announce = resolve;});
  await page.route('/events',async route=>{
    if (first) { announce(); await gate; }
    await route.continue();
  });
  await ready;
});`;
test('a single native Promise resolve call signals a continuation without asserting',()=>{
 for(const input of [signal,signal.replaceAll('announce','notify').replaceAll('resolve','done')])
   assert.deepEqual(run(input),{findings:[],diagnostics:[]});
 const mixed=run(signal.replace('announce();','announce(); expect(first).toBe(true);'));
 assert.ok(mixed.findings.some(f=>f.patternId==='#5a'));
});
test('mutable or foreign signals retain conditional assertion uncertainty',()=>{
 for(const [from,to] of [
   ['new Promise','new Custom'],['const ready','const Promise=custom;const ready'],
   ['const ready','globalThis.Promise=custom;const ready'],
   ['resolve=>','async resolve=>'],['announce = resolve','announce = custom'],
   ['announce = resolve','announce = resolve; announce = other'],
   ['announce = resolve','announce = resolve; audit()'],
   ['announce();','announce(arg);'],['announce();','announce(); announce();'],
   ['announce();','escape(announce);announce();'],['announce();','escape({announce});announce();'],
   ['announce();','eval(code);announce();'],['announce();','({announce}=other);announce();'],
   ['announce();','[announce]=other;announce();'],
   ['announce();','const saved=announce;announce();'],
   ['announce();','announce ||= other;announce();'],
   ['announce();','const alias={announce};announce();'],
   ['new Promise<void>(resolve=>','new Promise<void>((resolve, reject)=>'],
   ['new Promise<void>(resolve=>','new Promise<void>((resolve=other)=>'],
   ['const ready','Function(code)();const ready'],
   ['const ready','Promise.prototype.then=other;const ready'],
 ]){
   const input=signal.replace(from,to);
   assert.notEqual(input,signal);
   assert.ok(run(input).diagnostics.some(d=>d.start===input.lastIndexOf('announce(')),input);
 }
});

const numericText = `import {test, expect} from '@playwright/test';
function render(value) {
  const raw = String(value);
  const parts = raw.match(/(.*)e(.*)/);
  if (!parts) return raw;
  const [whole, digits, exponent = '0'] = parts;
  const places = Number(exponent);
  let label;
  if (places > 0) label = digits + '0'.repeat(places);
  else label = digits.slice(0, places);
  return label.replace(/0+$/, '');
}
function build(n) {
  if (Number.isSafeInteger(n)) return render(n);
  const delta = n - 2;
  if (flag) return render(delta);
}`;
test('numeric guards and primitive arithmetic support a closed scalar formatter', () => {
  assert.deepEqual(run(numericText), {findings:[], diagnostics:[]});
});
test('untrusted coercion, hidden calls and replacement methods stay open', () => {
  for (const [from,to] of [
    ['Number.isSafeInteger(n)', 'flag'], ['n - 2','external'],
    ['return raw;', 'return other(raw);'], ['return raw;', 'return new Wrapped(raw);'],
    ['String(value)', 'custom(value)'], ['(value)', '(value = other())'],
    ['const raw', 'String.prototype.slice = patch; const raw'],
    ['const raw', 'Number.isSafeInteger = custom; const raw'],
    ['label = digits.slice', 'label = external.slice'], ['(.*)e(.*)/);', '(.*)e(.*)/, callback);'],
    ['return label.replace', 'patch(parts); return label.replace'],
    ['return label.replace', 'return label.replace.bind(label)'],
    ['function build', 'render = other; function build'],
  ]) {
    const src = numericText.replace(from,to);
    assert.notEqual(src,numericText);
    assert.ok(run(src).diagnostics.length,to);
  }
  assert.ok(run(numericText.replace('return raw;', 'return expect(raw).toBeTruthy();')).findings.length);
});
test('numeric constants are inert, replaced guards and coercible input are not', () => {
  const constants = 'const limits = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];';
  assert.deepEqual(run(constants + numericText), {findings:[], diagnostics:[]});
  for (const src of [
    'const alias = Number; alias.isSafeInteger = patched;' + numericText,
    numericText.replace('return render(n);', '{ n = unknown; return render(n); }'),
    numericText.replace('n - 2', 'n + 2'),
    numericText.replace('String(value)', 'String({toString: verify})'),
    numericText.replace('return label.replace', 'return other.replace'),
    numericText.replace('Number(exponent)', 'Number(exponent, callback())'),
  ]) assert.ok(run(src).diagnostics.length, src);
});

const initializedSignal = signal.replace('announce!: () => void;', 'announce: () => void = () => undefined;');
test('a local inert placeholder followed by exactly one native resolve assignment is a signal', () => {
  for (const value of ['undefined', '{}', 'void 0']) {
    const code = initializedSignal.replace('=> undefined', '=> ' + value);
    assert.deepEqual(run(code), {findings:[],diagnostics:[]});
    const mixed = run(code.replace('announce();','announce(); expect(first).toBe(true);'));
    assert.ok(mixed.findings.some(f => f.patternId === '#5a'));
  }
});
test('do not treat arbitrary initializers or escaped initialized functions as resolver signals', () => {
  for (const [from,to] of [
    ['() => undefined','() => verify()'], ['() => undefined','() => { verify(); }'],
    ['() => undefined','() => void verify()'], ['() => undefined','(x = verify()) => undefined'],
    ['() => undefined','async () => undefined'], ['() => undefined','other'],
    ['let announce', 'const undefined = other; let announce'],
    ['new Promise', 'new Custom'], ['const ready', 'escape({announce}); const ready'],
    ['announce();', 'announce = verify; announce();'], ['announce();', 'announce(); announce();'],
    ['announce();', 'eval(code); announce();'], ['announce = resolve', 'announce = other'],
  ]) {
    const code = initializedSignal.replace(from,to);
    assert.notEqual(code,initializedSignal);
    assert.ok(run(code).diagnostics.some(d => d.start === code.lastIndexOf('announce(')),to);
  }
});

const formatText = "import {test,expect} from '@playwright/test';\n" +
  "function normalize(value: string) { const part=value.replace(/_+$/, ''); return part.endsWith('!') ? part : part+'!'; }\n" +
  "test('format', async()=>{ if (enabled) normalize(`prefix-${suffix}`); });";
test('a closed formatter receives a primitive from an untagged template or literal', () => {
  for (const arg of ['`prefix-${suffix}`', "'plain'", '`plain`'])
    assert.deepEqual(run(formatText.replace('`prefix-${suffix}`',arg)), {findings:[], diagnostics:[]});
});
test('formatter proof leaves conditional assertions in interpolations and either result arm visible', () => {
  for (const code of [formatText.replace('${suffix}', '${expect(enabled).toBe(true)}'),
    formatText.replace('? part', '? expect(enabled).toBe(true)'),
    formatText.replace(": part+'!'", ': expect(enabled).toBe(true)')])
    assert.ok(run(code).findings.some(x => x.patternId === '#5a'), code);
});
test('unproven inputs, callbacks, patched builtins and defaults cannot certify the formatter', () => {
  for (const code of [formatText.replace('`prefix-', 'tag`prefix-'), formatText.replace('`prefix-${suffix}`','suffix'),
    formatText.replace('? part', '? opaque()'),
    formatText.replace("$/, ''", "$/, callback"),
    formatText.replace('value: string','value: string = fallback()'),
    'String.prototype.endsWith = custom;'+formatText,
    'normalize = custom;'+formatText])
    assert.ok(run(code).diagnostics.length, code);
});
test('regular expression overrides and captured receivers cannot borrow scalar proof', () => {
  for (const code of [
    'RegExp.prototype.exec = custom;'+formatText,
    'RegExp.prototype[Symbol.replace] = custom;'+formatText,
    "Object.defineProperty(RegExp.prototype,'flags',{get:custom});"+formatText,
    formatText.replace('? part', '? this.value'),
    formatText.replace('? part', '? arguments[0]'),
    formatText.replace('? part', '? external'),
    formatText.replace('`prefix-', 'String.raw`prefix-')
  ]) assert.ok(run(code).diagnostics.length, code);
});
test('aliased operations, getter reads and duplicate declarations remain unresolved', () => {
  for (const code of [
    'Object.assign(RegExp.prototype, { exec: custom });'+formatText,
    'function normalize(s) { return s; }'+formatText,
    formatText.replace('? part', '? part.foo'),
    formatText.replace('? part', '? tag`x`'),
    formatText.replace("$/, ''", "$/, () => callback()")
  ]) assert.ok(run(code).diagnostics.length, code);
});
test('computed prototype access through a RegExp alias cannot certify a string replacement', () => {
  for (const patch of [
    "const R = RegExp; R['proto'+'type'].exec = custom;",
    "const key = 'proto'+'type'; RegExp[key][Symbol.replace] = custom;"
  ]) assert.ok(run(patch + formatText).diagnostics.length, patch);
});

const boundMatcher = `import {expect} from '@playwright/test';
async function check(selected, target) {
  const assertion = expect(target);
  if (selected) { await assertion.toHaveClass(/active/); } else { await assertion.not.toHaveClass(/active/); }
}`;
test('a pinned matcher object checks both branches even through .not',()=>{
  assert.deepEqual(run(boundMatcher),{findings:[],diagnostics:[]});
});
test('a one-sided stored matcher can bypass the assertion regardless of its alias',()=>{
  const text=boundMatcher.replace(' else { await assertion.not.toHaveClass(/active/); }','');
  for(const name of ['assertion','checkState']) {
    const result=run(text.replaceAll('assertion',name));
    assert.deepEqual(result.findings.map(f=>[f.patternId,f.line,f.disposition]),[['#5a',4,'candidate']]);
    assert.deepEqual(result.diagnostics,[]);
  }
});
test('foreign, mutable, escaped or indirect matcher objects retain uncertainty',()=>{
  for (const [from,to] of [
    ['@playwright/test','other'],
    ['const assertion','let assertion'],
    ['expect(target)','other(target)'],
    ['if (selected)', 'leak(assertion); if (selected)'],
    ['if (selected)', 'assertion.toHaveClass = fake; if (selected)'],
    ['.not.toHaveClass', '.not.custom'],
    ['await assertion.not', 'assertion.not'],
    ['const assertion', 'expect.extend({}); const assertion'],
    ['async function', 'expect = other; async function'],
    ['if (selected)', 'if (selected && leak(assertion))'],
    ['await assertion.not', 'await foreign.not'],
  ]) assert.ok(run(boundMatcher.replace(from,to)).diagnostics.length,to);
});
test('another assertion after a stored conditional check does not prove that check always runs',()=>{
  const code=boundMatcher.replace('else { await assertion.not.toHaveClass(/active/); }','await expect(target).toHaveCount(1);');
  assert.deepEqual(run(code).findings.map(f=>[f.patternId,f.disposition]),[['#5a','candidate']]);
  assert.ok(run(boundMatcher.replace('{expect}', '{expect, expect as second}')
    .replace('async function','second.extend({}); async function')).diagnostics.length);
});
test('a branch-local return cannot establish two checked paths',()=>{
  const text=boundMatcher.replace('await assertion.toHaveClass','if (skip) return; await assertion.toHaveClass');
  assert.ok(run(text).diagnostics.length);
});
test('an observed state must not settle its own expected outcome',()=>{
  const text=`import {expect, test} from '@playwright/test';
test('state', async({page})=>{
  const target=page.getByRole('dialog');
  const assertion=expect(target);
  if (await target.isVisible()) { await assertion.toBeVisible(); }
  else { await assertion.toBeHidden(); }
});`;
  for(const name of ['assertion','match']) {
    const result=run(text.replaceAll('assertion',name));
    assert.ok(result.diagnostics.length || result.findings.some(f=>f.patternId==='#5a'));
  }
});
test('a negated matcher on each side cannot prove an observed state independently',()=>{
  const text=`import {expect, test} from '@playwright/test';
test('state', async({page})=>{
  const target=page.getByRole('dialog');
  const assertion=expect(target);
  if (await target.isVisible()) { await assertion.not.toBeHidden(); }
  else { await assertion.not.toBeVisible(); }
});`;
  assert.ok(run(text).diagnostics.length);
});

const savedGate = observe.replace('if (changed)', "const state = await page.locator('input').getAttribute('value'); if (state)");
test('a stored condition guarding a closed interaction sequence does not gate an assertion', () => {
  for (const code of [savedGate, savedGate.replace("=== 'POST');", "=== 'POST', { timeout: 100 });"),
    savedGate.replace('await button.click();','await button.focus(); await button.click();')])
    assert.deepEqual(run(code), {findings:[],diagnostics:[]});
});
test('stored gates retain gaps for unresolved interactions and still report real assertions', () => {
  for (const [before, after] of [
    ['await button.click();','await button.click(); await custom();'],
    ['await button.click();','await button.click(); new Verifier();'],
    ['await button.click();','await button.click(); verify`text`;'],
    ['button.click()', 'button.verify()'],
    ['button.click()', 'button.click({force: unknown})'],
    ['async function', 'export async function'],
    ['r.url()', 'r.custom()'],
    ["=== 'POST');", "=== 'POST', options);"],
    ['if (state)', 'await observe(page, other); if (state)'],
    ['if (state)', 'const leak = { observe }; if (state)'],
    ['await pending;', 'await other;'],
    ['const pending', 'await using pending'],
    ['const pending', 'let pending'],
    ['await button.click();', 'button.click = custom; await button.click();'],
    ['await button.click();', 'await button.click?.();'],
    ['if (state)', 'external(observe); if (state)'],
    ['if (state)', 'const alt = page.locator("x"); alt.click = custom; await observe(page, alt); if (state)'],
    ['if (state)', 'await observe(...args); if (state)'],
    ['r =>', 'r => expect(r).toBeTruthy() &&'],
    ['r =>', 'r => changed(r) &&'],
    ['await pending;', 'return pending;'],
    ['button) {','button = custom) {'],
  ]) {
    const result = run(savedGate.replace(before, after));
    assert.ok(result.diagnostics.length, after);
  }
  const asserted = run(savedGate.replace('await button.click();', 'await expect(button).toBeVisible();'));
  assert.ok(asserted.findings.some(f => f.patternId === '#5a'));
});
