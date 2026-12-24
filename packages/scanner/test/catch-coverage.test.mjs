// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createScope } from '../src/scope.mjs';
import { catchHandlers } from '../src/catch-handlers.mjs';
function run(body, withRunner = true) {
 const filename='/suite/a.spec.ts';
 const bytes=Buffer.from(withRunner ? "import {test,expect} from '@playwright/test';\n"+body : body);
 const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],root:{canonical:'/suite',kind:'directory'},candidates:[{path:filename,identity:{size:String(bytes.length),sha256:createHash('sha256').update(bytes).digest('hex')}}]};
 return catchHandlers(bytes,filename,{scope:createScope({manifest,sources:new Map([[filename,bytes]])})});
}
const envelope=(inside)=>`test('x',async ({page})=>{await page.route('**/api',async route=>{${inside}});});`;
test('empty catch around mock JSON parsing is a listed P2 source review hint',()=>{
 const r=run(envelope(`const body='x'; try { const parsed=JSON.parse(body); if(parsed.method==='stop'){await route.continue();return;} } catch {} await route.continue();`));
 assert.deepEqual(r.diagnostics,[]);
 assert.deepEqual(r.findings.map(x=>[x.variant,x.severity,x.disposition,x.reviewHint?.rule]),[['try-route-json','P2','candidate','mock-handler']]);
});
for(const body of [
 `const JSON=custom; try {const parsed=JSON.parse('x');} catch {}`,
 `try {const parsed=JSON.parse('x');} catch { recover(); }`,
 `try {const parsed=JSON.parse('x');} catch {} finally {cleanup();}`,
 `try {const parsed=JSON.parse('x'); for(;;) break;} catch {}`,
]) test('uncertain mock parsing retains its diagnostic: '+body,()=>assert.ok(run(envelope(body)).diagnostics.length));
test('a parse fallback outside a proven route remains unanalysed',()=>{
 assert.ok(run(`test('x',async ({page})=>{try {const parsed=JSON.parse('x');} catch {}});`).diagnostics.length);
});
test('mock parsing does not mask swallowed assertions',()=>{
 const r=run(envelope("try {const parsed=JSON.parse('x'); expect(parsed).toBe(true);} catch {}"));
 assert.ok(r.diagnostics.length || r.findings.some(x=>x.severity==='P0'));
});
test('cleanup-only catch remains a review hint with proven context',()=>{
 const hook="test.afterAll(async ({client})=>{try {await client.mutate(REMOVE, {id});} catch {}});";
 const clean="import fs from 'node:fs';test('files',async()=>{try {fs.rmSync(dir,{recursive:true,force:true});} catch {}});";
 for(const text of [hook,clean]){
  const r=run(text);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>[f.patternId,f.severity]),[['#3','P2']]);
 }
 for(const text of [hook.replace('afterAll','beforeAll'),hook.replace('REMOVE','assert()'),clean.replace('node:fs','fake'),clean.replace('force:true','force:check()')]){
  assert.ok(run(text).diagnostics.length);
 }
});
test('an asserted cleanup error list is not an unobserved catch',()=>{
 const code=`test('cleanup',async()=>{try {work();} finally {
 const failures=[];
 try {await client.delete(id);} catch(e){failures.push(e);}
 expect.soft(failures,'cleanup').toEqual([]);
 }});`;
 const r=run(code);
 assert.deepEqual(r.diagnostics,[]);
 assert.deepEqual(r.findings,[]);
 for(const text of [code.replace('push(e)','push(other)'),code.replace('toEqual([])','toEqual(expected)'),code.replace('expect.soft','failures.length=0;expect.soft'),code.replace('expect.soft','fake.soft')]){
  assert.ok(run(text).diagnostics.length);
 }
});
test('a skipped final soft check keeps the cleanup diagnostic', () => {
  const r=run("test('x',async()=>{try{work()}finally{const errors=[];try{await client.delete(id);}catch(e){errors.push(e);} if(skip)return; expect.soft(errors).toEqual([]);}});");
  assert.ok(r.diagnostics.length);
});

const translated = (handler, prefix = '', suffix = '') =>
  run(`test('fails', async () => { ${prefix} try { await operation(); } catch (err) { ${handler} } ${suffix} });`);
test('a literal exception on every branch cannot complete the catch normally', () => {
  for (const body of [
    "throw new DOMException('invalid input', 'UnknownError');",
    "throw new Error('broken');",
    "if (err) { throw new TypeError('invalid'); } throw err;",
    "if (err) throw err; else throw new Error('missing');",
  ]) assert.deepEqual(translated(body), { diagnostics: [], findings: [] });
});
test('uncertain exception construction and bypasses retain propagation gaps', () => {
  for (const args of [
    ["throw new Error('broken');", 'const Error = Fake;'],
    ["throw new Error('broken');", 'Error = Fake;'],
    ["throw new Error('broken');", '', 'finally { return; }'],
    ["if (err) throw new Error('broken');"],
    ["if (err) return; throw new Error('broken');"],
    ["test.skip(); throw new Error('broken');"],
    ["throw new Error(describe(err));"],
    ["throw new Error(...messages);"],
    ["throw new CustomError('broken');"],
    ["const f = () => { throw new Error('broken'); };"],
  ]) assert.ok(translated(...args).diagnostics.length, args[0]);
});
test('exception messages allow static strings and isolated native path values', () => {
  const source = [
    "import paths from 'node:path';",
    "const location = paths.resolve(__dirname, 'input');",
    "try { read(); } catch { throw new Error(`Invalid ${location}` + ' file'); }",
  ].join('\n');
  assert.deepEqual(run(source), { diagnostics: [], findings: [] });
  for (const text of [
    source.replace('node:path', './paths'),
    source.replace('const location', 'let location'),
    source.replace('const location', 'patch(paths); const location'),
    source.replace('const location', 'paths.resolve = mock; const location'),
    source.replace('paths.resolve', 'foreign.resolve'),
    source.replace('paths.resolve', 'paths.custom'),
    source.replace('${location}', '${custom}'),
    source.replace('const location', 'globalThis.Error = custom; const location'),
  ]) assert.ok(run(text).diagnostics.length);
});

const aggregate = `async function audit(page) {
  const issues = [];
  const note = message => issues.push(message);
  try {
    if (ready) {
      try { await expect(page).toHaveTitle('done'); }
      catch (err) { note(\`failed: \${err instanceof Error ? err.message : String(err)}\`); }
    }
  } finally { await cleanup(); }
  expect(issues, issues.join(',')).toEqual([]);
}`;
test('a local append reported by an unconditional final assertion propagates the failure',()=>{
  for (const code of [aggregate, aggregate.replace(/note\(.*\);/, "note('failed');")])
    assert.deepEqual(run(code), {findings:[],diagnostics:[]});
});
for (const [name,from,to] of [
  ['return in finally','await cleanup();','return;'],
  ['conditional return','await cleanup();','if (ok) return;'],
  ['conditional final assertion','expect(issues','if (ready) expect(issues'],
  ['unrelated final subject','expect(issues','expect(other'],
  ['soft matcher','expect(issues','expect.soft(issues'],
  ['array cleared','await cleanup();','issues.length = 0;'],
  ['array escaped','await cleanup();','share({issues});'],
  ['recorder replaced','await cleanup();','note = other;'],
  ['recovery can consume the message','} finally','} catch (_) { recover(); } finally'],
  ['dynamic text','String(err)','format(err)'],
  ['skip','await cleanup();','test.skip(true);'],
  ['shadowed constructor','const issues','const Error = Fake; const issues'],
  ['replaced string coercion','const issues','String = other; const issues'],
  ['global error mutation','const issues','global.Error = Fake; const issues'],
  ['shadowed check','const issues','const expect = fake; const issues'],
  ['escape before push','note(`','if (ready) note(`'],
  ['destructured catch','catch (err)','catch ({err})'],
  ['mutation in another closure','await cleanup();','defer(() => issues.pop());'],
]) test(name+' prevents a final propagation proof',()=>{
  const code = aggregate.replace(from,to);
  assert.notEqual(code,aggregate);
  assert.ok(run(code).diagnostics.length);
});

const logged = `let id; test.afterEach(async ({client})=>{
  try { await client.deleteRecord(id); }
  catch (err) { console.warn(\`cleanup failed for \${id}\`,err); }
});`;
test('logging a failed after-hook removal still lists a #3 review hint',()=>{
 for(const code of [logged,logged.replace('afterEach','afterAll').replace('deleteRecord(id);',"mutate(REMOVE,{input:{id}}); console.log('done');"),
   logged.replace('deleteRecord(id);','deleteRecord(id); id=null;')]){
  const r=run(code);
  assert.deepEqual(r.diagnostics,[],code);
  assert.deepEqual(r.findings.map(x=>[x.variant,x.severity,x.reviewHint?.rule]),[['try-cleanup','P2','after-hook-cleanup']]);
 }
});
test('a warning alone cannot prove an after-hook cleanup context',()=>{
 for(const code of [
  logged.replace('afterEach','beforeEach'),
  logged.replace('deleteRecord','checkRemoval'),
  logged.replace('{client}', '{}').replace('try {', 'const client={deleteRecord(){expect(id).toBeTruthy()}}; try {'),
  logged.replace('try {','client.deleteRecord=verify; try {'),
  logged.replace('try {','const alias=client; alias.deleteRecord=verify; try {'),
  logged.replace('try {','share({client}); try {'),
  logged.replace('try {','const warn=console; warn.warn=recover; try {'),
  logged.replace('deleteRecord(id)', 'mutate(REMOVE,{input:check()})'),
  logged.replace('deleteRecord','deleteAssertedResult').replace('(id);','(expect(id));'),
  logged.replace('console.warn','custom.warn'),
  logged.replace('console.warn','if(ok) console.warn'),
  logged.replace(',err);',',recover(err));'),
  logged.replace('client})','client,console})'),
  logged.replace('try {','console.warn=custom; try {'),
  logged.replace('try {','try { await verify();'),
  logged.replace('id);','id); other=null;'),
  logged.replace('id);','id); expect(id).toBeTruthy();'),
  logged.replace('err); }','err); } finally { return; }'),
  logged.replace('err); }','err); return; }'),
 ]){
  const r=run(code);
  assert.ok(r.diagnostics.length||r.findings.some(f=>!f.reviewHint),code);
  assert.ok(!r.findings.some(f=>f.reviewHint?.rule==='after-hook-cleanup'),code);
 }
});

test('temporary folder cleanup after a fixture handoff stays visible as a review hint',()=>{
 const fn=`async ({},provide)=>{
   const dir=fs.mkdtempSync(prefix);
   await provide(dir);
   try {fs.rmSync(dir,{recursive:true,force:true});} catch {}
 }`;
 const example=value=>"import fs from 'node:fs';const suite=test.extend({folder:"+value+"});";
 for(const code of [example(fn),example("["+fn+",{scope:'worker'}]")]){
  const r=run(code);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>[f.patternId,f.variant,f.severity,f.disposition]),
    [['#3','try-cleanup','P2','candidate']]);
 }
 for(const [from,to] of [
  ['test.extend','other.extend'],['test.extend','test.extend=other;test.extend'],
  ['await provide(dir);','provide(dir);'],['await provide(dir);','if(ok)await provide(dir);'],
  ['await provide(dir);','forward(provide);await provide(dir);'],
  ['await provide(dir);','await provide(dir);await provide(dir);'],
  ['fs.mkdtempSync','custom'],['fs.rmSync(dir','fs.rmSync(other'],
  ['await provide','patch(fs);await provide'],['await provide','const copy=fs;await provide'],
  ['await provide','fs.rmSync=check;await provide'],['catch {}','catch {} finally { return; }'],
  ['try {','try {expect(dir).toBeTruthy();'],['catch {}','catch {} work();'],
 ])assert.ok(run(example(fn).replace(from,to)).diagnostics.length,to);
});

const threshold = `function entries(path) {
  try { return read(path).sort(); } catch { return []; }
}
test('count', async ({page}) => {
  const expected = entries('results');
  await expect.poll(() => page.locator('li').count()).toBeGreaterThanOrEqual(expected.length);
});`;
test('an empty fallback can lower a required count to zero', () => {
  for (const matcher of ['toBeGreaterThanOrEqual', 'toBeGreaterThan']) {
    const r = run(threshold.replace('toBeGreaterThanOrEqual', matcher));
    assert.deepEqual(r.diagnostics, []);
    assert.deepEqual(r.findings.map(f => [f.line, f.patternId, f.severity, f.disposition, f.evidence.kind]),
      [[3, '#3', 'P0', 'candidate', 'empty-fallback-count-threshold']]);
  }
});
test('a threshold link needs the same binding, visible catch result and official test and matcher', () => {
  for (const [before, after] of [
    ['entries(\'results\')', 'another()'], ['return [];', 'return [1];'],
    ['return [];', 'throw error;'], ['return []; }', 'return []; } finally { throw error; }'],
    ['function entries', 'async function entries'], ['function entries', 'function* entries'],
    ['const expected', 'let expected'], ['await expect', 'edit(expected); await expect'],
    ['await expect', 'const expect = fake; await expect'], ['await expect', 'await other'],
    ['await expect', 'expect'], ['expect.poll', 'expect?.poll'],
    ['expected.length', 'actual.length'], ['expected.length', 'expected.length + 1'],
    ['toBeGreaterThanOrEqual','toBeLessThan'], ['test(', 'fake('],
    ['const expected', 'const entries = fake; const expected'],
    ['const expected', 'entries = fake; const expected'],
    ['const expected', 'const expectedAlias = entries; const expected'],
    ['const expected', 'patch(expect); const expected'],
  ]) {
    const r = run(threshold.replace(before, after));
    assert.equal(r.findings.some(f => f.variant === 'try-count-threshold'), false, after);
    assert.ok(r.diagnostics.length, after);
  }
});

const bounded = `async function save(page, retries = 3) {
  for (let i = 1; i <= retries; i++) {
    try {
      await expect(page.getByText('saved')).toBeVisible();
      return;
    } catch (error) {
      if (i === retries) { throw error; }
      await page.waitForTimeout(100);
    }
  }
}
test('save', async ({page}) => { await save(page); });`;
test('a counted retry rethrows on exhaustion for every known call', () => {
  for (const code of [bounded, bounded.replace('save(page);', 'save(page, 2);')])
    assert.deepEqual(run(code), {findings: [], diagnostics: []});
});
test('uncertain exhaustion, escaped helpers and altered loop state keep the gap', () => {
  for (const [from, to] of [
    ['retries = 3', 'retries = 0'], ['save(page);', 'save(page, 2.5);'],
    ['save(page);', 'save(page, limit);'], ['save(page);', 'save(...args);'],
    ['async function', 'export async function'], ['test(', 'const alias = save; test('],
    ['i++', 'i--'], ['i <= retries', 'i < retries'], ['i === retries', 'i === 1'],
    ['throw error;', 'return;'], ['throw error;', 'throw other;'],
    ['await expect', 'retries++; await expect'], ['await expect', 'i++; await expect'],
    ['await page.waitForTimeout(100);', 'break;'],
    ['await page.waitForTimeout(100);', 'await page.waitForTimeout(100); return;'],
    ['    }\n  }', '    } finally { return; }\n  }'],
  ]) assert.ok(run(bounded.replace(from, to)).diagnostics.length, to);
});

const records = `function decode(lines) {
  const rows = [];
  for (const text of lines) {
    try { rows.push(JSON.parse(text)); } catch {}
  }
  return rows;
}
test('errors', async () => {
  const records = decode(input);
  expect(records.some(r => r.type === 'error')).toBe(false);
});`;
test('a dropped JSON record can mask a forbidden event, without proving a false pass', () => {
  const r = run(records);
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f => [f.patternId, f.variant, f.disposition, f.line]),
    [['#3', 'try-dropped-record', 'candidate', 5]]);
});
test('a parser or consumer outside the dropped-record proof remains unresolved', () => {
  for (const [from,to] of [
    ['JSON.parse(text)', 'JSON.parse(text,revive)'],
    ['JSON.parse(text)', 'JSON.parse(read())'],
    ['const rows', 'const JSON=fake; const rows'],
    ['const rows', 'JSON.parse = other; const rows'],
    ['rows.push','assertValid(); rows.push'],
    ['return rows;', 'patch(rows); return rows;'],
    ['catch {}', 'catch { recover(); }'],
    ['catch {}', 'catch {} finally { cleanup(); }'],
    ['toBe(false)', 'toBe(true)'], ['expect(records', 'expect.soft(records'],
    ['expect(records', 'const expect=fake;expect(records'],
    ['records.some', 'other.some'],
    ["r.type === 'error'", 'false'], ["r.type === 'error'", 'custom(r)'],
    ["r.type === 'error'", "other.type === 'error'"],
    ['expect(records', 'records.push(extra);expect(records'],
    ['decode(input)', 'other(input)'],
  ]) {
    const code = records.replace(from,to);
    const r = run(code);
    assert.ok(r.diagnostics.length, to);
    assert.ok(!r.findings.some(f=>f.variant==='try-dropped-record'),to);
  }
});

const evaluatedRows = `test('entries',async ({page})=>{
 const rows=await page.evaluate(()=>{
  const el=document.getElementById('events');
  if (!el) return [];
  try { return JSON.parse(el.textContent || '[]'); }
  catch { return []; }
 });
 const chosen=rows.filter(x=>x.valid);
 expect(chosen.length).toBeGreaterThanOrEqual(1);
});`;
test('a serialized empty recovery cannot pass a hard positive cardinality check',()=>{
 for(const code of [evaluatedRows,evaluatedRows.replace('filter','flatMap').replace('OrEqual(1)','(0)')])
  assert.deepEqual(run(code),{findings:[],diagnostics:[]});
});
test('an empty recovery needs a proven evaluation, empty-preserving projection and hard lower bound',()=>{
 for(const [from,to] of [
  ['const rows','page.evaluate=fake; const rows'],
  ['const rows','patch(page);const rows'],
  ['const rows','const copy=page;copy.evaluate=fake;const rows'],
  ['const rows','const pageAlias={page};const rows'],
  ['const rows','Array.prototype.filter=fake;const rows'],
  ['const rows','const expect=other;const rows'],
  ['const rows','patch(expect);const rows'],
  ['catch { return []; }','catch { return [1]; }'],
  ['catch { return []; }','catch { return []; } finally { return [1]; }'],
  ['return JSON.parse','expect(false).toBe(true);return JSON.parse'],
  ['const chosen','rows.push(1);const chosen'],
  ['filter','concat'],
  ['x=>x.valid','factory(rows)'],
  ['expect(chosen','if(enabled) expect(chosen'],
  ['expect(chosen','expect.soft(chosen'],
  ['chosen.length','other.length'],
  ['OrEqual(1)','OrEqual(0)'],
  ['OrEqual(1)','OrEqual(...args)'],
  ['expect(chosen','chosen.push(1);expect(chosen'],
  ['const rows','test.use({page:fake});const rows'],
 ]) {
  const code=evaluatedRows.replace(from,to);
  assert.notEqual(code,evaluatedRows);
  assert.ok(run(code).diagnostics.length,code);
 }
});
test('empty recovery propagates directly and through a sequence of empty-preserving transforms',()=>{
 const code=evaluatedRows.replace("el.textContent || '[]'","el.textContent");
 const direct=code.replace('const chosen=rows.filter(x=>x.valid);','').replace('chosen.length','rows.length');
 const chain=code.replace('const chosen=rows.', 'const projected=rows.map(x=>x.data);const chosen=projected.');
 for(const text of [direct, chain, chain.replace('textContent','value')])
  assert.deepEqual(run(text),{findings:[],diagnostics:[]});
 for(const text of [chain.replace('map','concat'),chain.replace('projected.filter','rows.filter'),
   chain.replace('const chosen','projected.push(0);const chosen'),direct.replace('rows.length','other.length'),
   direct.replace('el.textContent','custom()'),chain.replace('const projected','return; const projected')])
  assert.ok(run(text).diagnostics.length,text);
});

const parseFallback = `function decode(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { return []; }
  return value;
}
test('records',async ()=>{
  const records = decode(input);
  expect(records).not.toContain('bad');
  expect(records).toContain('good');
});
test('count',async ()=>{
  const rows = decode(other);
  expect(rows.filter(r=>r.ok)).toHaveLength(1);
});`;
test('an empty parse fallback fails a hard check in every caller',()=>{
  assert.deepEqual(run(parseFallback),{findings:[],diagnostics:[]});
  assert.deepEqual(run(parseFallback.replace('rows.filter(r=>r.ok)','rows')),{findings:[],diagnostics:[]});
});
test('an unchecked parse fallback or an untrusted matcher remains unresolved',()=>{
  for(const [before,after] of [
    ['function decode','export function decode'],
    ['function decode','async function decode'],
    ['function decode','const alias=decode;function decode'],
    ['function decode','export {decode};function decode'],
    ['function decode','const escaped={decode};function decode'],
    ['function decode','decode(input);function decode'],
    ['function decode','expect.extend(custom);function decode'],
    ["function decode","import {expect as otherCheck} from '@playwright/test';otherCheck.extend(custom);function decode"],
    ['function decode','const probe=expect;function decode'],
    ['function decode','Array.prototype.filter=custom;function decode'],
    ['function decode','JSON.parse=custom;function decode'],
    ['return [];','return [1];'],
    ['return []; }','return []; } finally { return other; }'],
    ['expect(records).toContain','expect(records).not.toContain'],
    ['expect(records).toContain','expect.soft(records).toContain'],
    ['expect(records).toContain','if (enabled) expect(records).toContain'],
    ['expect(records).toContain','records.push("good");expect(records).toContain'],
    ['expect(records).toContain','test.skip();expect(records).toContain'],
    ['.toHaveLength(1)', '.toHaveLength(0)'],
    ['.toHaveLength(1)', '.not.toHaveLength(1)'],
    ['rows.filter(r=>r.ok)','rows.concat(other)'],
    ['rows.filter(r=>r.ok)','rows.filter(change())'],
    ['rows.filter(r=>r.ok)','other'],
    ['const rows','let rows'],
  ]) {
    const input=parseFallback.replace(before,after);
    assert.notEqual(input,parseFallback);
    assert.ok(run(input).diagnostics.some(d=>d.message==='unsupported #3 try/catch propagation context'),input);
  }
});

const urlRead = "let link = '/item'; const base = 'https://example.test';" +
  "test('download', async ({request}) => { let path; " +
  "try { const url = new URL(link); path = url.pathname; } catch { path = link; } " +
  "const reply = await request.get(`${base}${path}`); expect(reply.status()).toBe(200); });";
test('URL parsing alone may fall back to the same input before an unconditional checked GET', () => {
  assert.deepEqual(run(urlRead), { findings: [], diagnostics: [] });
});
test('URL recovery does not cover unrelated or unchecked work', () => {
  for (const code of [
    "const URL = Fake; " + urlRead,
    "URL.prototype.pathname = fake; " + urlRead,
    urlRead.replace('new URL(link)', 'new URL(load())'),
    urlRead.replace('path = link;', 'path = base;'),
    urlRead.replace('path = link;', 'return;'),
    urlRead.replace('path = url', 'assertReady(); path = url'),
    urlRead.replace('const reply', 'finally { return; } const reply'),
    urlRead.replace('request.get', 'client.get'),
    urlRead.replace('let path;', 'request.get = fake; let path;'),
    urlRead.replace('let path;', 'escape(request); let path;'),
    "test.use({request: fake}); " + urlRead,
    urlRead.replace('{request}', '{request, request: alias}'),
    urlRead.replace('${path}', '${link}'),
    urlRead.replace('expect(', 'expect.soft('),
    urlRead.replace('reply.status()', 'other.status()'),
    urlRead.replace('expect(reply', 'if (ready) expect(reply'),
  ]) assert.ok(run(code).diagnostics.length, code);
});

const terminalFailure = `function read(enabled) {
  if (enabled) {
    try { return decode(); } catch {}
  }
  throw new Error('no ' + 'result');
}`;
test('an empty recovery can only reach a terminal exception through enclosing blocks', () => {
  for (const body of [
    terminalFailure,
    terminalFailure.replace('if (enabled)', 'if (!enabled) return null; else'),
    terminalFailure.replace('if (enabled)', ''),
    terminalFailure.replace('function read', 'async function read'),
    terminalFailure.replace('if (enabled) {', '').replace('  }\n  throw', '  throw'),
  ]) assert.deepEqual(run(body), { diagnostics: [], findings: [] }, body);
});
test('recovery must reach the terminal throw on every path without a transfer or cleanup', () => {
  for (const body of [
    terminalFailure.replace('catch {}', 'catch { return null; }'),
    terminalFailure.replace('return decode();', 'test.skip();'),
    terminalFailure.replace('if (enabled) {', 'if (enabled) { using disposable = open();'),
    terminalFailure.replace('if (enabled)', 'if (enabled) for (const item of items)'),
    terminalFailure.replace('try { return decode(); } catch {}', 'try { try { return decode(); } catch {} } finally { return; }'),
    terminalFailure.replace('try { return decode(); } catch {}', 'const task = () => { try { return decode(); } catch {} };'),
    terminalFailure.replace('catch {}', 'catch {} finally { return; }'),
    terminalFailure.replace('catch {}', 'catch {} finally { cleanup(); }'),
    terminalFailure.replace('catch {}', 'catch {} if (other) return null;'),
    terminalFailure.replace('throw new', 'test.skip(); throw new'),
    terminalFailure.replace('throw new', 'if (other) throw new'),
    terminalFailure.replace('throw new', 'return new'),
    terminalFailure.replace('throw new', 'return; throw new'),
    terminalFailure.replace('if (enabled)', 'while (enabled)'),
    terminalFailure.replace('function read', 'function* read'),
    terminalFailure.replace('new Error', 'new Other'),
    terminalFailure.replace("'no ' + 'result'", 'report()'),
    'const Error = custom; ' + terminalFailure,
    terminalFailure.replace('catch {}', 'catch { test.skip(); }'),
  ]) assert.ok(run(body).diagnostics.length, body);
});
test('module-level empty catches retain their own propagation diagnostics', () => {
  for (const body of ['try { work(); } catch {}', 'try {} catch {}', 'if (flag) { try { work(); } catch {} }']) {
    const result = run(body);
    assert.ok(result.diagnostics.some(d => d.message.includes('try/catch')), body);
    assert.deepEqual(result.findings, []);
  }
});

test('terminal file cleanup is visible without clearing an outer failure',()=>{
 const base = `import files from 'node:fs'; import path from 'node:path';
 const target=path.join(__dirname,'state');
 test('cleanup',async()=>{try {await work()} finally {
   try {files.unlinkSync(target)} catch {console.warn('cleanup failed')}
 }});`;
 const nested = base.replace('finally','catch').replace('}});','return; }});');
 for(const text of [base,nested]){
  const r=run(text);
  assert.deepEqual(r.findings.map(f=>[f.patternId,f.severity,f.reviewHint?.rule]),[['#3','P2','discarded-fallback']]);
  assert.equal(r.diagnostics.length,text===base?0:1);
 }
 for(const [what,change] of [
  ['node:fs','custom'],['test(', 'const leaked={files};test('],['test(', 'files.unlinkSync=check;test('],
  ['test(', "import other from 'fs';test("],['test(', 'const alias=files;test('],
  ['unlinkSync(target)','unlinkSync(check())'],['unlinkSync(target)','unlinkSync(target);expect(1).toBe(0)'],
  ["console.warn('cleanup failed')","test.skip()"],['const target','let target'],
  ['}});','await verify(); }});'],['finally','catch'],
 ]){
  const r=run(base.replace(what,change));
  if(change.includes("expect(")) assert.ok(r.findings.some(f=>f.patternId==="#3" && f.severity==="P0"),change);
  else assert.ok(r.diagnostics.length,change);
  assert.ok(!r.findings.some(f=>f.reviewHint?.rule==='discarded-fallback'),change);
 }
});

const acceptingPredicate = `import type {Page} from '@playwright/test';
export async function match(p: Page, expected: string) {
  const pending = p.waitForResponse(r => {
    const text = r.request().postData();
    if (!text) return false;
    try {
      const parsed = JSON.parse(text);
      return parsed.id === expected;
    } catch { return true; }
  });
  return await pending;
}`;
test('a parsing error can accept a response without checking its request identity', () => {
  const r = run(acceptingPredicate);
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.findings.map(f => [f.line, f.patternId, f.disposition, f.evidence.kind]),
    [[10, '#3', 'candidate', 'response-filter-accepts-error']]);
  assert.ok(r.findings[0].evidence.requirements.includes('verify-runtime-binding'));
});
test('response error acceptance requires the same predicate, body and comparison', () => {
  for (const [from, to] of [
    ['return true;', 'return false;'], ['return true;', 'throw new Error("bad");'],
    ['return true;', 'return maybe();'], ['catch { return true; }', 'catch { return true; } finally { throw err; }'],
    ['JSON.parse(text)', 'JSON.parse(other)'], ['JSON.parse(text)', 'JSON.parse(text, revive)'],
    ['const text', 'const JSON = fake; const text'], ['r.request()', 'other.request()'],
    ['parsed.id', 'other.id'], ['p: Page', 'p: Custom'], ['p.waitForResponse', 'p.waitForRequest'],
    ['p.waitForResponse', 'p?.waitForResponse'], ['try {', 'try { expect(false).toBe(true);'],
    ['const text', 'r = other; const text'], ['return true;', 'cleanup(); return true;'],
  ]) {
    const r = run(acceptingPredicate.replace(from, to));
    assert.ok(!r.findings.some(f => f.variant === 'try-response-filter'), to);
    if (!to.startsWith('throw')) assert.ok(r.diagnostics.length, to);
  }
});
test('a URL string predicate cannot expose JSON, but an escaped global or parse alias blocks the proof', () => {
  const text = acceptingPredicate + "\nconst matches = () => window.location.pathname.startsWith('/orders');";
  assert.equal(run(text).findings[0]?.variant, 'try-response-filter');
  for (const code of ['consume(window)', 'window.JSON.parse = fake', 'const alias = JSON', 'globalThis.JSON = other',
    "const read = () => window[key].pathname.startsWith('/orders')", 'const w = window.location', 'JSON.parse = fake']) {
    const r = run(acceptingPredicate + '\n' + code);
    assert.ok(r.diagnostics.length && !r.findings.length, code);
  }
});

test('a type-only response helper exposes the acceptance path without claiming a runtime test', () => {
  const r = run(acceptingPredicate, false);
  assert.deepEqual(r.findings.map(f => [f.variant, f.disposition, f.line]), [['try-response-filter', 'candidate', 9]]);
  assert.ok(r.findings[0].evidence.requirements.includes('verify-helper-callers'));
  for (const text of [acceptingPredicate.replace('return true;', 'return false;'),
    acceptingPredicate.replace('@playwright/test', 'unrelated')])
    assert.deepEqual(run(text, false).findings, []);
});

const cleanupMessage = logged.replace('${id}', '${id}: ${String(err)}');
test('stringifying the caught binding still reports discarded after-hook deletion failure', () => {
  for (const code of [cleanupMessage, cleanupMessage.replace('afterEach','afterAll')]) {
    const result = run(code);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.findings.map(x => [x.patternId, x.variant, x.severity, x.reviewHint?.rule]),
      [['#3', 'try-cleanup', 'P2', 'after-hook-cleanup']]);
  }
});
test('a custom formatter, changed binding or unrelated work cannot establish a cleanup hint', () => {
  for (const code of [
    ...['String(other)', 'format(err)', 'String?.(err)', 'String(err, other)', 'String(...err)',
      'String(err.message)', 'String(verify(err))', 'String(err as any)', 'new String(err)']
      .map(value => cleanupMessage.replace('String(err)', value)),
    ...['const String = custom;', 'String = custom;', 'globalThis.String = custom;', 'const S = String;',
      'String.prototype.toString = custom;', 'const console = custom;'].map(prefix => prefix + cleanupMessage),
    cleanupMessage.replace('afterEach', 'beforeAll'),
    cleanupMessage.replace('catch (err)', 'catch'),
    cleanupMessage.replace('catch (err)', 'catch ({err})'),
    cleanupMessage.replace('console.warn', 'recover(err); console.warn'),
    cleanupMessage.replace('console.warn', 'test.skip(true); console.warn'),
    cleanupMessage.replace('deleteRecord', 'verifyRecord'),
    cleanupMessage.replace('console.warn(`', 'console.warn(tag`')
  ]) {
    const result = run(code);
    assert.ok(result.diagnostics.length, code);
    assert.ok(!result.findings.some(x => x.reviewHint?.rule === 'after-hook-cleanup'), code);
  }
});
test('late shadowing, dynamic scope and other hook operations keep propagation open', () => {
  for (const code of [
    ...['var String;', 'function String() {}', "import {String} from 'other';",
      '({String}=other);', "globalThis['String']=other;", "Object.defineProperty(globalThis,'String',{value:custom});",
      'Error.prototype.toString = other;', "eval('recover()');"].map(suffix => cleanupMessage + suffix),
    ...['(String)(err)', 'String.call(null,err)', 'String(err)+other'].map(x=>cleanupMessage.replace('String(err)',x)),
    cleanupMessage.replace('console.warn','console?.warn'),
    cleanupMessage.replace('try {', 'try {await verify();'),
    cleanupMessage.replace('console.warn','err=other; console.warn'),
    cleanupMessage.replace('err); }','err); } finally {return;}'),
  ]) assert.ok(run(code).diagnostics.length, code);
});

const settledCheck = `test.afterEach(async () => {
  const results = await Promise.allSettled(items.map(item => store.remove(item.id)));
  expect(results.filter(r => r.status === "rejected")).toEqual([]);
});`;
test('an immediate hard empty-rejections check covers the settled result', () => {
  assert.deepEqual(run(settledCheck), {findings: [], diagnostics: []});
  assert.deepEqual(run(settledCheck.replace('test.afterEach(', "test('works', ")), {findings: [], diagnostics: []});
});
test('an uncertain or bypassed settlement check retains its gap', () => {
  for (const code of [
    settledCheck.replace('rejected','fulfilled'), settledCheck.replace('r.status','other.status'),
    settledCheck.replace('r =>','async r =>'), settledCheck.replace('results.filter','other.filter'),
    settledCheck.replace('expect(', 'expect.soft('), settledCheck.replace('toEqual','not.toEqual'),
    settledCheck.replace('await ',''), settledCheck.replace('expect(', 'return; expect('),
    settledCheck.replace('const results','let results'), settledCheck.replace('const results', 'const Promise=other; const results'),
    settledCheck.replace('const results', 'const expect=other; const results'),
    settledCheck.replace('const results', 'try { const results').replace('toEqual([]);','toEqual([]); } catch {}'),
    'Array.prototype.filter=()=>[];'+settledCheck, 'Promise.allSettled=fake;'+settledCheck,
    'expect.extend({toEqual: custom});'+settledCheck,
  ]) assert.ok(run(code).diagnostics.some(d=>d.message.includes('allSettled')),code);
});
test('other direct expect.poll calls leave the settlement matcher intact', () => {
  const code = "test('poll', async () => { await expect.poll(() => 1).toEqual(1); });\n" + settledCheck;
  assert.deepEqual(run(code), {findings: [], diagnostics: []});
});
test('a check on settled results cannot cover a dropped promise or an inner catch', () => {
  for (const replacement of ['{ store.remove(item.id); }', 'store.remove(item.id).catch(() => {})']) {
    const code = settledCheck.replace('store.remove(item.id)',replacement);
    assert.ok(run(code).diagnostics.some(d => d.message.includes('allSettled')), code);
  }
  assert.ok(run(settledCheck.replace('const results', 'test.fail(); const results')).diagnostics.length);
});

const captures = `test('wire',async({page})=>{
  const messages = [];
  page.on('request', req => {
    const raw=req.postData();
    if (!raw) return;
    try { messages.push(JSON.parse(raw)); } catch {}
  });
  await page.goto('/submit');
  expect(messages).toHaveLength(1);
});`;
test('parsing can drop a request before an exact count, subject to review',()=>{
  const guarded = `function record(x){return x!==null && typeof x==='object' && !Array.isArray(x)}\n`+
    captures.replace('messages.push(JSON.parse(raw));','const item=JSON.parse(raw); if(record(item)){messages.push(item);}');
  for(const code of [captures,guarded]){
    const r=run(code);
    assert.deepEqual(r.diagnostics,[]);
    assert.deepEqual(r.findings.map(f=>[f.patternId,f.variant,f.disposition]),[['#3','try-dropped-record','candidate']]);
  }
});
test('unknown captures or different outcomes remain unresolved',()=>{
  for(const [from,to] of [
    ['catch {}','catch { throw error; }'], ['catch {}','catch { errors++; }'],
    ['messages = []','messages = existing'], ['await page.goto','save(messages); await page.goto'],
    ['await page.goto','messages.push(0); await page.goto'], ['request','response'],
    ['page.on','other.on'],['JSON.parse(raw)','JSON.parse(raw,revive)'],
    ['expect(messages)','expect(other)'], ['expect(messages)','expect.soft(messages)'],
    ['expect(messages)','const expect = custom; expect(messages)'],
    ['.toHaveLength(1)', '.not.toHaveLength(1)'], ['.toHaveLength(1)', '.toHaveLength(n)'],
  ]){
    const r=run(captures.replace(from,to));
    assert.ok(!r.findings.some(f=>f.variant==='try-dropped-record'),to);
    assert.ok(r.diagnostics.length,to);
  }
});
test('a second raw count, mutation or escape prevents a parse-only capture proof',()=>{
  for (const [before,after] of [
    ['const raw=', 'rawCount++; const raw='],
    ['const raw=', 'seen.push(req); const raw='],
    ['const raw=', 'if (track(req)) return; const raw='],
    ['const messages = [];', 'const messages = []; const alias=messages;'],
    ['await page.goto', 'messages.length=0; await page.goto'],
    ['JSON.parse(raw)', 'JSON.parse(other)'],
    ['if (!raw)', 'if (rawCount++ && !raw)'],
  ]) {
    const r = run(captures.replace(before,after));
    assert.ok(!r.findings.some(f => f.variant === 'try-dropped-record'),after);
    assert.ok(r.diagnostics.length,after);
  }
});

const setupWrite = `import {Client} from './services';
let slot = null;
test.beforeEach(async ({page}) => {
  const client = new Client(page.request);
  try {
    slot = await client.prepare('input');
  } catch (problem) {
    console.warn('setup unavailable', problem);
  }
});`;
test('a logged setup rejection may skip assignment without failing the hook',()=>{
  for (const text of [setupWrite, setupWrite.replace('beforeEach','beforeAll'),
    setupWrite.replace('let slot', 'let other; let slot').replace("slot = await", "other = await client.open(); slot = await")]) {
    const result=run(text);
    assert.deepEqual(result.diagnostics,[]);
    assert.deepEqual(result.findings.map(f=>[f.patternId,f.line,f.disposition,f.evidence?.kind]),
      [['#3',8,'candidate','logged-setup-rejection']]);
  }
});
test('only a direct setup assignment and logging-only handler support this candidate',()=>{
  for(const [from,to] of [
    ['beforeEach','afterEach'],['beforeEach','beforeEach?.'],
    ['test.beforeEach','foreign.beforeEach'],
    ['slot = await','slot ='],['slot = await','state.slot = await'],
    ['let slot','const slot'],['slot = await','await'],
    ['console.warn','logger.warn'],['console.warn','throw problem; console.warn'],
    ['console.warn','slot = backup; console.warn'],['console.warn','console.warn = recover; console.warn'],
    ['problem);','recover(problem));'],['problem);','problem); throw problem;'],
    ['  }\n});','  } finally { return; }\n});'],
    ['try {','client.prepare = fake; try {'],['try {','leak(client); try {'],
    ["'input'","expect(flag).toBe(true)"],
  ]) {
    const result=run(setupWrite.replace(from,to));
    assert.ok(!result.findings.some(f=>f.evidence?.kind==='logged-setup-rejection'),to);
  }
});
test('distinguish a hook postcondition from unrelated callback control flow',()=>{
  const after = step=>setupWrite.replace('  }\n});','  }\n  '+step+'\n});');
  for (const step of ['if (!slot) throw new Error("missing");','expect(slot).toBeDefined();',
    'slot = fallback;', 'verify({slot});','items.forEach(() => verify(slot));','test.skip(!slot);']) {
    const result=run(after(step));
    assert.ok(result.diagnostics.length,step);
    assert.ok(!result.findings.some(f=>f.evidence?.kind==='logged-setup-rejection'),step);
  }
  const result=run(after('items.forEach(item => { if(item) return; });'));
  assert.equal(result.findings[0]?.evidence?.kind,'logged-setup-rejection');
});

const setupLoop = `import {Client} from './services';
test.beforeAll(async ({page}) => {
  const client = new Client(page.request);
  try {
    const batch = await client.pending();
    for (const item of batch) {
      if (item.key === wanted) {
        await client.prepare(item.id);
      }
    }
  } catch (error) {
    console.warn('batch stopped',error);
  }
  await client.start();
});`;
test('one logged rejection can abandon the rest of a setup iteration',()=>{
  for (const code of [setupLoop,setupLoop.replace('beforeAll','beforeEach'),
    setupLoop.replace('if (item.key === wanted)', '')]) {
    const result=run(code);
    assert.deepEqual(result.diagnostics,[]);
    assert.deepEqual(result.findings.map(f=>[f.patternId,f.line,f.disposition,f.evidence?.kind]),
      [['#3',12,'candidate','logged-setup-iteration']]);
  }
});
test('only an outer logging catch on a proven setup loop can skip later iterations',()=>{
  for(const [from,to] of [
    ['test.beforeAll','foreign.beforeAll'], ['beforeAll','afterAll'],
    ['const batch','let batch'], ['of batch','of other'], ['const item','let item'],
    ['item.id','other.id'], ['client.prepare','another.prepare'], ['await client.prepare','client.prepare'],
    ['item.key === wanted','verify(item)'], ['item.key === wanted','item.key === wanted && check()'],
    ['await client.start();','if (failed) throw new Error();'],
    ['console.warn','custom.warn'], ['console.warn','throw error; console.warn'],
    ['console.warn','test.skip(); console.warn'], ['try {','share(client); try {'],
    ['try {','client.prepare = fake; try {'], ['  }\n  await client.start','  } finally {return;}\n  await client.start'],
    ['await client.prepare(item.id);','try {await client.prepare(item.id);} catch {continue;}'],
  ]) {
    const result=run(setupLoop.replace(from,to));
    assert.ok(!result.findings.some(f=>f.evidence?.kind==='logged-setup-iteration'),to);
  }
});

const rejectingUrl = String.raw`import {test, type Page} from '@playwright/test';
async function load(page: Page) {
  const waiting = page.waitForResponse(r => {
    if (r.request().method() !== 'GET' || !r.ok()) return false;
    try {
      const path = new URL(r.url()).pathname;
      return /^\/items$/.test(path);
    } catch { return false; }
  }, {timeout: 500});
  await page.locator('a').click();
  const selected = await waiting;
  return selected.status();
}
test('read', async ({page}) => { await load(page); });`;
test('a rejected URL match cannot satisfy the original awaited response predicate', () => {
  for (const code of [rejectingUrl,
    rejectingUrl.replace('const waiting = page.waitForResponse','const selected = await page.waitForResponse')
      .replace('const selected = await waiting;', ''),
    rejectingUrl.replace('if (r.request().method() !== \'GET\' || !r.ok()) return false;', '')
    .replace('/^\\/items$/.test(path)', "path.startsWith('/items/')").replace(', {timeout: 500}', '')])
    assert.deepEqual(run(code,false), {findings:[],diagnostics:[]});
});
test('unknown effects, accepting exits and detached response waits retain uncertainty', () => {
  for (const [from,to] of [
    ['catch { return false;', 'catch { return true;'],
    ['catch { return false;', 'catch { return fallback;'],
    ['catch { return false; }', 'catch { return false; } finally { return true; }'],
    ['new URL', 'new CustomURL'],
    ['r.url()', 'other.url()'],
    ['r.url()', 'r.url?.()'],
    ['r.url()', 'r.url(extra)'],
    ['r.ok()', 'check(r)'],
    ['try {', 'try { expect(false).toBe(true);'],
    ['.test(path)', '.test(other)'],
    ['.test(path)', '.test(path, extra)'],
    ['.test(path)', '.test?.(path)'],
    ['async function load', 'export async function load'],
    ['async function load', 'const URL = custom; async function load'],
    ['async function load', 'RegExp.prototype.test = custom; async function load'],
    ['await load(page);', 'await load(fake);'],
    ['await load(page);', 'load(page);'],
    ['await load(page);', 'await load(page).catch(recover);'],
    ['await load(page);', 'await load(page); load(page);'],
    ['await load(page);', 'try { await load(page); } catch {}'],
    ['const waiting', 'page.waitForResponse = custom; const waiting'],
    ['const selected = await waiting;', 'const selected = await waiting.catch(recover);'],
    ['const selected = await waiting;', 'if (skip) return; const selected = await waiting;'],
    ['const selected = await waiting;', 'publish(waiting); const selected = await waiting;'],
    ['const selected = await waiting;', 'const leak = {waiting}; const selected = await waiting;'],
    ['const waiting', 'let waiting'],
    ['timeout: 500', 'timeout: custom'],
    ['page.waitForResponse', 'page?.waitForResponse'],
    ['page.waitForResponse', 'page.waitForRequest'],
  ]) {
    const code = rejectingUrl.replace(from,to);
    assert.notEqual(code, rejectingUrl);
    assert.ok(run(code,false).diagnostics.length,to);
  }
});

const flatRecords = `function decode(payload: string) {
  return payload.split('|').map(s => s.trim()).filter(s => s.startsWith('@')).flatMap(row => {
    try { return [JSON.parse(row.slice('@'.length).trim()) as Item]; }
    catch { return []; }
  });
}
async function load(client) {
  const text = await client.text();
  return decode(text);
}
test('forbidden', async ({request}) => {
  const events = await load(request);
  expect(events.some(x => x.kind === 'bad')).toBe(false);
});`;
test('empty parse output reaches an absence assertion through a private async return',()=>{
  for (const body of [flatRecords,flatRecords.replace(/async function load[^}]+}/, '').replace('await load(request)',"decode('items')"),
      flatRecords.replace("row.slice('@'.length).trim()", 'row')]) {
    const r=run(body);
    assert.deepEqual(r.diagnostics,[]);
    assert.deepEqual(r.findings.map(f=>[f.line,f.variant,f.disposition,f.evidence.kind]),
      [[5,'try-dropped-record','candidate','parsed-record-absence']]);
  }
});
test('a dropped record needs a closed return chain and a matching absence consumer',()=>{
  for(const [from,to] of [
    ['JSON.parse(', 'JSON.parse(other,'],['JSON.parse(', 'vendor.parse('],
    ['return payload', 'const JSON=other;return payload'],['return payload','JSON.parse=fake;return payload'],
    ['row.slice','other.slice'],['row.slice','row?.slice'],['.trim()) as','.trim(other)) as'],
    ['.flatMap(','.map('],['return []','return [fallback]'],['catch {','catch { throw error;'],
    ['return []; }','return []; } finally { clean(); }'],['return decode(text);','return other(text);'],
    ['return decode(text);','if (flag) return []; return decode(text);'],
    ['async function load','export async function load'],['function decode','export function decode'],
    ['await load(request)','load(request)'],['expect(events','patch(events);expect(events'],
    ['expect(events','expect.soft(events'],['toBe(false)','toBe(true)'],['x.kind','other.kind'],
    ['events.some','other.some'],['expect(events','events.some(x=>patch(x)); expect(events'],
    ['return payload','Array.prototype.flatMap = fake; return payload'],
  ]) {
    const code=flatRecords.replace(from,to);
    assert.notEqual(code,flatRecords);
    const r=run(code);
    assert.ok(r.diagnostics.length,to);
    assert.ok(!r.findings.some(f=>f.variant==='try-dropped-record'),to);
  }
});
test('awaited and discarded sibling results cannot prove absence or obscure a separate witness',()=>{
  const ignored = "test('other',async({request})=>{ await load(request); });";
  const r = run(flatRecords + ignored);
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.findings.length,1);
  for(const body of [flatRecords.replace('toBe(false)','toBe(true)') + ignored,
    flatRecords+ignored.replace('await load(request);','stash(await load(request));')]) {
    assert.ok(run(body).diagnostics.length);
  }
});

const countedWhile = `export class Flow {
 async run() {
  let n = 0;
  while (n < 4) {
   await setup();
   try { await check(); return; }
   catch { n++; if (n === 4) { throw new Error("exhausted"); } }
  }
 }
}`;
test('local retry counter forces failure on exhaustion even with unknown callers', () => {
 for (const body of [countedWhile, countedWhile.replaceAll('4','1'),
   countedWhile.replace('await setup();',''),
   countedWhile + 'function read(el) { return window.getComputedStyle(el); }'])
  assert.deepEqual(run(body), {findings: [], diagnostics: []});
});
test('retry exit, count and exception must be independent of caller and mutation', () => {
 for (const [from,to] of [
  ['n < 4','n <= 4'], ['n < 4','n < limit'], ['n === 4','n === 5'],
  ['let n = 0;', 'register(() => n++); let n = 0;'],
  ['let n = 0','let n = offset'], ['n++','n--'], ['n++','n += step'],
  ['n++','if (ready) n++'], ['await setup();','await setup(() => n++);'],
  ['await setup();','await setup(); break;'], ['await check();','await check(); n++;'],
  ['await check();','await check(); if (ok) break;'], ['await check();',"eval('n++');"],
  ['catch {','catch (n) {'], ['throw new Error("exhausted");','return;'],
  ['throw new Error("exhausted");','throw new Error(getText());'],
  ['await setup();','await setup(window);'], ['await setup();','await setup(window.Error);'],
  ['await setup();','await setup(); window.Error = Custom;'],
  ['async run()', 'async run(Error)'], ['async run()', 'async *run()'],
  ['} }\n  }','} } finally { return; }\n  }'],
 ]) {
  const changed = countedWhile.replace(from,to);
  assert.notEqual(changed,countedWhile);
  assert.ok(run(changed).diagnostics.length,to);
 }
});

const transition = `import type {Page} from '@playwright/test';
export class Progress {
 constructor(private screen: Page) {}
 async settle() {
  const indicator = this.screen.locator('.busy');
  try {
   await indicator.waitFor({state:'visible',timeout:100});
   await indicator.waitFor({timeout:400,state:'hidden'});
  } catch {}
 }
}`;
test('one empty handler also consumes failure after the initial wait succeeded', () => {
 for(const src of [transition,transition.replace('visible','attached').replace('hidden','detached'),
   transition.replace('  try {','  await this.screen.waitForTimeout(50); try {')]){
  const r=run(src);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(r.findings.map(f=>[f.line,f.patternId,f.disposition,f.evidence.kind]),
   [[10,'#3','candidate','shared-transition-catch']]);
  assert.ok(r.findings[0].evidence.requirements.includes('verify-runtime-receiver'));
 }
});
test('different targets, uncertain propagation and altered bindings do not prove a shared transition', () => {
 for(const [a,b] of [
  ['private screen: Page','private screen: Other'], ['private screen: Page','screen: Page'],
  ['const indicator','let indicator'], ['  try {','  mutate(indicator); try {'],
  ['  try {','  this.screen = other; try {'], ['  try {','  const ref = {indicator}; try {'],
  ['  try {','  indicator.waitFor = fake; try {'], ['  try {','  mutate(this.screen); try {'],
  ['  try {','  this.screen.tools.waitFor = fake; try {'], ['  try {','  eval(code); try {'],
  ['.locator(','.factory('], ['timeout:400','timeout:0'], ['timeout:400','...opts'],
  ['timeout:100','timeout:limit'], ["'hidden'","'visible'"], ["'hidden'","'detached'"],
  ['await indicator.waitFor({timeout','await other.waitFor({timeout'],
  ['await indicator.waitFor({timeout','indicator.waitFor({timeout'],
  ['catch {}','catch { recover(); }'], ['catch {}','catch {} finally { return; }'],
  ['catch {}','catch {} await indicator.waitFor({state:"hidden"});']
 ]) {
  const r=run(transition.replace(a,b));
  assert.ok(!r.findings.some(f=>f.evidence?.kind==='shared-transition-catch'),b);
  assert.ok(r.diagnostics.length,b);
 }
});
