// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assertions} from '../src/assertions.mjs';
import {createScope} from '../src/scope.mjs';
function scan(body, setup='') {
 const filename='/suite/case.spec.ts';
 const text=`import {test as base, expect} from '@playwright/test';
 const test=base.extend({apiContext:async({playwright},use)=>{
 ${setup}
 const context=await playwright.request.newContext({});await use(context);await context.dispose();
 }});
 test('api',async({apiContext})=>{${body}});`;
 const bytes=Buffer.from(text);
 const manifest={schema:'node-candidate-inventory-v1',complete:true,root:{canonical:'/suite',kind:'directory'},errors:[],candidates:[{path:filename,identity:{size:String(bytes.length),sha256:createHash('sha256').update(bytes).digest('hex')}}]};
 return assertions(bytes,filename,{scope:createScope({manifest,sources:new Map([[filename,bytes]])})});
}
const body="const response=await apiContext.post('/');expect(response.ok()).toBeTruthy();";
test('custom context from official playwright fixture yields a scalar ok read',()=>{
 const r=scan(body);assert.deepEqual(r.diagnostics,[]);assert.deepEqual(r.findings,[]);
});
for(const [label,value,setup] of [
 ['mutated response',body.replace('expect(', 'response.ok=custom;expect('),''],
 ['escaped context','external(apiContext);'+body,''],
 ['patched producer',body,'playwright.request.newContext=custom;'],
 ['replaced fixture',body,"playwright=custom;"],
 ['unawaited response',body.replace('await apiContext','apiContext'),''],
]) test(label+' stays unresolved',()=>{assert.ok(scan(value,setup).diagnostics.length);});
test('only proven response slots in awaited Promise.all arrays produce scalar ok reads', () => {
 const pair = "const [a,b]=await Promise.all([apiContext.get('/'),apiContext.post('/')]);expect(b.ok()).toBeTruthy();";
 assert.deepEqual(scan(pair).diagnostics, []);
 for (const code of ['const Promise=custom;'+pair, pair.replace('await ',''), pair.replace('apiContext.post','foreign.post'),
   pair.replace('apiContext.get','...apiContext.get'), pair.replace('expect(', 'b.ok=other;expect(')]) {
   assert.ok(scan(code).diagnostics.length, code);
 }
});
test('an escaped request factory cannot prove a response', () => {
  assert.ok(scan(body, "const factory=playwright.request; factory.newContext=custom;").diagnostics.length);
});

const clientSource = `export class Client {
  constructor(private transport: APIRequestContext) {}
  async send(input) {
    const reply = await this.transport.post('/query', { data: input });
    const status = reply.status();
    if (!reply.ok()) throw new Error('failed');
    const body = await reply.json();
    return { status, body };
  }
  async read(input) {
    const { status, body } = await this.send(input);
    if (!body.item) throw new Error('missing');
    return { status, value: body.item };
  }
  load(input) { return this.read(input); }
}`;
const fixtureSource = `import {test as base, expect} from '@playwright/test';
import { Client } from './client';
export const test = base.extend({ api: async ({ request }, use) => {
  await use(new Client(request));
}});
export { expect };`;
const querySource = `import {test,expect} from './fixture';
test('read', async ({api}) => {
  const { value: result, status } = await api.load('query');
  expect(status).toBe(200);
  expect(result.id).toBeTruthy();
});`;
function clientReport(client=clientSource, fixture=fixtureSource, spec=querySource) {
  const filename='/suite/api.spec.ts';
  const sources=new Map([[filename,Buffer.from(spec)],['/suite/fixture.ts',Buffer.from(fixture)],['/suite/client.ts',Buffer.from(client)]]);
  const candidates=[...sources].map(([path,b])=>({path,identity:{size:String(b.length),sha256:createHash('sha256').update(b).digest('hex')}}));
  const manifest={schema:'node-candidate-inventory-v1',complete:true,root:{canonical:'/suite',kind:'directory'},errors:[],candidates};
  return assertions(sources.get(filename),filename,{scope:createScope({manifest,sources})});
}
test('a fresh request fixture yields projected JSON through pinned client methods',()=>{
  const r=clientReport();
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings,[]);
});
test('unproven transports, altered clients and escaping results keep the diagnostic',()=>{
  for(const [from,to] of [
    ['body.item };','input };'], ['reply.json()', 'fake.json()'], ['reply.json()', 'reply.json(transform)'],
    ['const status', 'patch(reply); const status'], ['const status', 'reply.json=fake; const status'],
    ['return { status, body','body.item=fake; return { status, body'],
    ['return { status, body','patch(body); return { status, body'],
    ['this.read(input)','this.load(input)'], ['this.read(input)','custom(input)'],
    ['return { status, value', 'if(flag)return fake; return { status, value'],
    ['value: body.item','value: body.item, ...extra'], ['value: body.item','get value(){return fake;}'],
    ['APIRequestContext) {}','APIRequestContext) {patch(transport);}'],
    ['Client {','Client extends Other {'], ['Client {','Client { then(resolve){resolve(fake);}']
  ]) {
    assert.notEqual(clientSource.replace(from,to),clientSource);
    assert.ok(clientReport(clientSource.replace(from,to)).diagnostics.length,to);
  }
  for(const text of ['patch(request); await use(new Client(request));','await use(new Client(fake));',
    'await use(new Client(...args));','await use(new Client(request)); await use(fake);'])
    assert.ok(clientReport(clientSource,fixtureSource.replace('await use(new Client(request));',text)).diagnostics.length,text);
  for(const text of ['api.load=fake;', 'patch(api);', 'const copy=api.transport; patch(copy);','api.other();'])
    assert.ok(clientReport(clientSource,fixtureSource,querySource.replace('const { value',text+'const { value')).diagnostics.length,text);
  for(const text of ['patch(result);','result.id=fake;','const alias=result; patch(alias);'])
    assert.ok(clientReport(clientSource,fixtureSource,querySource.replace('expect(status)',text+'expect(status)')).diagnostics.length,text);
  assert.ok(clientReport(clientSource,fixtureSource,"test.use({request:fake});"+querySource).diagnostics.length);
});
test('the same decoded value cannot escape through another field or fixture hook',()=>{
  const shared = clientSource.replace('value: body.item','value: body.item, other: body.item');
  for (const entry of ['value: alias','other: alias','...alias']) {
    const code=querySource.replace('result, status','result, status, '+entry).replace('expect(status)','patch(alias); expect(status)');
    assert.ok(clientReport(shared,fixtureSource,code).diagnostics.length,entry);
  }
  for (const code of ["test['beforeEach'](({api})=>patch(api));","test.beforeEach(({request})=>patch(request));"])
    assert.ok(clientReport(clientSource,fixtureSource,querySource+code).diagnostics.length,code);
  assert.ok(clientReport(clientSource,fixtureSource+"test['use']({ request: fake });").diagnostics.length);
});

const savedItem = querySource.replace('expect(result.id).toBeTruthy();',
  'const row = result.entry; expect(row.id).toBeTruthy(); saved = row.id;');
test('a later handoff of a decoded field cannot change an earlier assertion in the same body',()=>{
  for (const code of [savedItem, savedItem.replace('saved = row.id;', 'ids.push(row.id);'),
    savedItem.replace('const row = result.entry;', 'const row = result;'),
    savedItem.replace('const row = result.entry;', 'const list=result.list; expect(list.length).toBe(2); const row=result.entry;'),
    querySource.replace('expect(result.id).toBeTruthy();','expect(result.id).toBeTruthy(); saved = result.id;')]) {
    const r=clientReport(clientSource,fixtureSource,code);
    assert.deepEqual(r.diagnostics,[],code);
    assert.deepEqual(r.findings,[]);
  }
});
test('ordered data reads reject earlier escapes, hoisted captures, loops and unproven clients',()=>{
  for (const [from,to] of [
    ['const row', 'patch(result); const row'], ['const row', 'const other=result.entry; patch(other); const row'],
    ['const row', 'const other=result.entry; save({other}); const row'],
    ['expect(row.id)', 'list.push(row); expect(row.id)'], ['expect(row.id)', 'row.id=fake; expect(row.id)'],
    ['expect(row.id)', 'expect(row).custom(); expect(row.id)'],
    ['expect(row.id)', 'patch({row}); expect(row.id)'],
    ['saved = row.id;', 'function later(){ patch(row); } saved=row.id;'],
    ['expect(row.id).toBeTruthy(); saved = row.id;', 'later(); expect(row.id).toBeTruthy(); function later(){patch(row);}'],
    ['saved = row.id;', 'save(() => patch(row)); saved=row.id;'],
    ['expect(row.id)', 'const copy = row; patch(copy); expect(row.id)'],
    ['saved = row.id;', 'class Later { run(){patch(result);} } saved=row.id;'],
    ['expect(row.id).toBeTruthy(); saved = row.id;', 'while(flag){expect(row.id).toBeTruthy(); saved=row.id;}'],
    ['const row', 'patch(api);const row'], ['api.load', 'custom.load'],
    ['const row','let row'], ['result.entry','result[patch(result)]']
  ]) {
    const code=savedItem.replace(from,to);
    assert.notEqual(code,savedItem);
    assert.ok(clientReport(clientSource,fixtureSource,code).diagnostics.length,to);
  }
  const repeated=savedItem.replace('saved = row.id;', 'patch(row); expect(row.id).toBeTruthy();');
  const r=clientReport(clientSource,fixtureSource,repeated);
  assert.equal(r.diagnostics.length,1);
  assert.equal(r.diagnostics[0].start,repeated.lastIndexOf('row.id'));
});

const encodedClient = clientSource.replace('send(input) {', `send(input, key = 'item') {
    const mark = 'blob-' + Date.now();
    const header = JSON.stringify({ key, items: [input] });
    const buffers: Buffer[] = [];
    const append = (s) => { buffers.push(Buffer.from(s)); };
    append(mark);
    append(header);
    buffers.push(input);
    const payload = Buffer.concat(buffers);`).replace('{ data: input }', '{ data: payload }');
test('buffer assembly before a direct request preserves decoded response identity',()=>{
  for(const code of [encodedClient,encodedClient.replace('append(header);','buffers.push(Buffer.from(header));'),
    clientSource.replace('const reply', 'const bytes = Buffer.from(input); const reply').replace('data: input','data: bytes')]) {
    assert.deepEqual(clientReport(code).diagnostics,[]);
    assert.deepEqual(clientReport(code,fixtureSource,savedItem).diagnostics,[]);
  }
});
test('encoded input is neither response evidence nor permission for arbitrary setup',()=>{
  for(const [from,to] of [
    ['key = \'item\'', 'key = patch(this.transport)'],
    ['buffers.push(input);', 'buffers.push(this.transport);'],
    ['append(mark);', 'patch(this.transport); append(mark);'],
    ['append(header);', 'append(header); return fake;'],
    ['append(header);', 'append(header); leak(buffers);'],
    ['append(header);', 'append(header); buffers.push = patch;'],
    ['Buffer.from(s)', 'Buffer.from(this.transport)'],
    ['Buffer.from(s)', 'Buffer.from(patch(s))'],
    ['Buffer.from(s)', 'Buffer.from(...s)'],
    ['Buffer.concat(buffers)', 'other.concat(buffers)'],
    ['const mark', 'const Buffer=custom; const mark'],
    ['const mark', 'Buffer.concat = custom; const mark'],
    ['const mark', 'const Date=custom; const mark'],
    ['items: [input]', 'items: [this]'],
    ['return { status, body }','return { status, body: payload }'],
    ['const body = await reply.json()', 'const body = payload'],
    ['const reply = await', 'const reply ='],
    ['buffers.push(Buffer.from(s));', 'patch(this); buffers.push(Buffer.from(s));']
  ]) {
    const changed=encodedClient.replace(from,to);
    assert.notEqual(changed,encodedClient);
    assert.ok(clientReport(changed).diagnostics.length,to);
  }
});
