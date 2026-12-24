// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createScope } from '../src/scope.mjs';
import { createReceivers } from '../src/receivers.mjs';
import { assertions } from '../src/assertions.mjs';
import { walk, ts } from '../src/source.mjs';

const head = "import { test, expect } from '@playwright/test';\n";
function analyze(body, prefix = head, fixtures = 'request,page', registration = 'test') {
  const text = prefix + `${registration}('case', async ({${fixtures}}) => {\n${body}\n});`;
  const filename = '/pinned/response.spec.ts', bytes = Buffer.from(text);
  const manifest = { schema: 'node-candidate-inventory-v1', complete: true, errors: [], root: { canonical: '/pinned', kind: 'directory' },
    candidates: [{ path: filename, identity: { size: String(bytes.length), sha256: createHash('sha256').update(bytes).digest('hex') } }] };
  const scope = createScope({ manifest, sources: new Map([[filename, bytes]]) });
  const receivers = createReceivers(bytes, filename, { scope });
  const values = [];
  walk(receivers.source, node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'inspect')
      values.push(receivers.data(node.arguments[0]));
  });
  return { values, report: assertions(bytes, filename, { scope }) };
}

const capture = `const pending = page.waitForRequest(
  req => req.method() === 'POST' && (req.postData() ?? '').includes('Save'),
  {timeout: 1000});
const sent = await pending;
const input = sent.postDataJSON()?.variables?.input;
expect(input).toBeTruthy();
expect(Object.keys(input).sort()).toEqual(['id']);`;
test('JSON from a read-only captured request is data',()=>{
  for(const body of [
    capture,
    capture.replace('const sent = await pending;', '').replace('sent.', '(await pending).'),
    "const sent=await page.waitForRequest('/save');expect(sent.postDataJSON()?.id).toBeTruthy();",
  ]) assert.deepEqual(analyze(body).report, { findings:[],diagnostics:[] });
});
for(const [name,text] of [
  ['unawaited',capture.replace('await pending','pending')],
  ['unknown page',capture.replace('page.', 'foreign.')],
  ['wrong event',capture.replace('waitForRequest','waitForResponse')],
  ['shadowed fixture', 'page.waitForRequest=custom;'+capture],
  ['fixture escape','modify(page);'+capture],
  ['alias patch', 'const p=page; p.waitForRequest=custom;'+capture],
  ['mutated promise',capture.replace('const sent', 'pending.then=other; const sent')],
  ['mutable request',capture.replace('const sent','let sent')],
  ['request patch',capture.replace('const input','sent.postDataJSON=custom; const input')],
  ['escaped request',capture.replace('const input','external(sent); const input')],
  ['escaped predicate',capture.replace('req.method()', 'external(req)')],
  ['predicate mutation',capture.replace('req.method()', '(req.postDataJSON=fn,req.method())')],
  ['predicate alias',capture.replace('req.method()', 'external({req})')],
  ['unknown predicate',capture.replace(/req => .*Save'\)/, 'matcher')],
  ['custom JSON reader',capture.replace('postDataJSON()', 'postDataJSON(reviver)')],
  ['escaped payload',capture.replace('expect(input)', 'modify(input); expect(input)')],
  ['mutated payload',capture.replace('expect(input)', 'input.id=page.locator("div"); expect(input)')],
]) test(name+' stays unresolved',()=>{
  const {report}=analyze(text);
  assert.ok(report.diagnostics.length,text);
  assert.deepEqual(report.findings,[]);
});
test('request proof cannot transfer to locator or override',()=>{
  assert.ok(analyze(capture,head+'test.use({page:custom});').report.diagnostics.length);
  assert.ok(analyze(capture+'expect(page.locator("a")).toBeTruthy();').report.findings.some(f=>f.patternId==='#4f'));
});
test('another observer can replace the request reader', () => {
  for (const prefix of [
    "page.on('request', modify);",
    "page.waitForRequest(other);",
    "page.route('**/*', handler);",
    "page['on']('request', modify);",
  ]) assert.ok(analyze(prefix + capture).report.diagnostics.length);
  assert.ok(analyze('modify(other);' + capture, head, 'page,page:other').report.diagnostics.length);
});

const view = `class View {
  readonly submit: Locator;
  constructor(protected root: Page) {
    this.submit = root.getByRole('button');
  }
  field(name: string) { return this.root.locator(name); }
  async fill(name: string) { await this.field(name).fill('text'); }
  async send() { await expect(this.submit).toBeEnabled(); await this.submit.click(); }
}`;
const form = 'const ui = new View(page); await ui.fill("input");\n' +
  capture.replace('const sent', 'await ui.send(); const sent');
const pinned = head + "import type {Page, Locator} from '@playwright/test';\n" + view;
test('a page object restricted to UI calls preserves request ownership', () => {
  assert.deepEqual(analyze(form,pinned).report,{findings:[], diagnostics:[]});
});
for (const [reason, change] of [
  ['constructor listener', "root.on('request', patch);"],
  ['page alias', 'external(root);'],
  ['argument alias', 'external(arguments);'],
  ['shorthand', 'external({root});'],
  ['member alias', 'external(this.root);'],
  ['nested route', "this.root.route('**', patch);"],
]) test('request body remains unresolved with '+reason, () => {
  assert.ok(analyze(form,pinned.replace('this.submit =',change+'this.submit =')).report.diagnostics.length);
});
test('a page object cannot install listeners through methods or escape the caller', () => {
  for (const code of [
    pinned.replace('await this.field', "this.root.on('request',patch);await this.field"),
    pinned.replace('return this.root', 'patch(this.root);return this.root'),
    pinned.replace('await this.submit', 'this.listen();await this.submit').replace('async send', "listen(){this.root.on('request',patch)} async send"),
    pinned.replace('this.submit.click()', 'this.submit.page().on("request",patch)'),
    pinned+'\nView.prototype.send = patch;',
  ]) assert.ok(analyze(form,code).report.diagnostics.length,code);
  for(const extra of ['modify(ui);','ui.send=patch;','modify({ui});','ui.root.on("request",patch);','ui[x]();'])
    assert.ok(analyze(form.replace('await ui.send()',extra+'await ui.send()'),pinned).report.diagnostics.length,extra);
});
test('a returned Locator cannot hand out the fixture to another listener', () => {
  for (const code of [
    "ui.field('x').page().on('request',patch);",
    "patch(ui.field('x'));",
    "const field=ui.field('x');",
    "ui.field('x').custom();",
    "const {root}=ui;",
    "await expect(ui.field('x')).custom();",
  ]) assert.ok(analyze(form.replace('await ui.send()',code+'await ui.send()'),pinned).report.diagnostics.length,code);
  for(const change of [
    "patch(this.root.locator('x'));", "patch(this.submit);",
    "this.extra=foreign;this.extra();", "this.submit.page().on('request',patch);",
    "this.root.on('request',patch);",
  ]) assert.ok(analyze(form,pinned.replace('await this.submit',change+'await this.submit')).report.diagnostics.length,change);
});

const withConfig = pinned.replace('root: Page','root: Page, protected config: Config')
 .replace('async send()', 'async cleanup(){ this.root.on("request",patch); } async open(){ await this.root.goto(this.config.path); } async send()') +
 "\nconst makeView=(p:Page)=>new View(p,{path:'/edit'});";
const factoryForm = form.replace('new View(page);','makeView(page); await ui.open();') +
  "\nawait ui.cleanup(); if (done) { const client = new Client(page); }";
test('a local factory and later cleanup follow the same request timeline',()=>{
  assert.deepEqual(analyze(factoryForm,withConfig).report,{findings:[],diagnostics:[]});
});
test('a deferred capture or observer and custom factories keep request uncertainty',()=>{
 for(const code of [
    'const client = new Client(page);'+factoryForm,
    factoryForm.replace('const input', 'await ui.cleanup();const input'),
    factoryForm+'\nfunction install(){const client=new Client(page);}',
    'for(const entry of entries){'+factoryForm+'}',
    factoryForm.replace('makeView(page)','makeView(...[page])'),
 ]) assert.ok(analyze(code,withConfig).report.diagnostics.length,code);
 for(const code of [
   withConfig.replace('=>new View','=>patch(p) || new View'),
   withConfig.replace('=>new View(p','=>new View(other'),
   withConfig.replace("path:'/edit'",'path:leak(p)'),
   withConfig.replace('const makeView','let makeView'),
   withConfig.replace('this.root.goto','this.root.route'),
 ]) assert.ok(analyze(factoryForm,code).report.diagnostics.length,code);
});

test('request ownership ends at a discarded UI action or a built-in locator check', () => {
  const code = form.replace('await ui.fill', "await expect(ui.field('input').getByRole('textbox')).toBeVisible(); await ui.fill");
  assert.deepEqual(analyze(code,pinned).report, {findings:[],diagnostics:[]});
  for (const source of [
    pinned.replace('protected root: Page', 'protected root: any'),
    pinned.replace('readonly submit: Locator;', 'get submit(){return external(this.root);}'),
    pinned.replace('async send()', 'async send(extra = patch(this.root))'),
    pinned.replace('this.root.locator(name)', 'this.root.locator(name).page()'),
  ]) assert.ok(analyze(code,source).report.diagnostics.length,source);
});
test('the second capture cannot reuse a first capture proof across a listener', () => {
  const both = capture + "\npage.on('request', patch);\n" +
    capture.replaceAll('pending','next').replaceAll('sent','second').replaceAll('input','data');
  const result=analyze(both).report;
  assert.equal(result.diagnostics.length,1);
  assert.ok(result.diagnostics[0].start > (head+both).indexOf('page.on('));
});

const searchView = head + `import type { Page, Locator } from '@playwright/test';
class Search {
  readonly field: Locator;
  readonly action: Locator;
  constructor(protected page: Page, protected cfg: Options) {
    this.field = page.getByRole('textbox').first();
    this.action = page.getByRole(cfg.role ?? 'button', {name: cfg.title});
  }
  async search(term: string) {
    await Promise.all([
      this.page.waitForResponse(reply => reply.url().includes('/items') && reply.status() === 200),
      this.field.fill(term),
    ]);
  }
  async select(name: string) { await this.action.getByText(name, {exact:true}).click(); }
  async pick(name: string) { await this.action.getByRole('link',{name}).first().click(); }
}
const searchUI = (p:Page) => new Search(p, {title:'Results'});
async function navigate(browser: Page){
  const ui = searchUI(browser);
  await ui.search('example');
  await ui.select('first');
  await ui.pick('chosen');
  await expect(browser).toHaveURL(/items/);
  await browser.waitForLoadState('networkidle');
  await expect(browser.getByTestId('ready')).toBeDisabled();
}
`;
const searchBody = 'await navigate(page); const url=page.url();\n'+capture;
test('a completed navigation may pair a UI action with a passive response predicate',()=>{
  for (const body of [searchBody, "const ui=searchUI(page);await ui.search('item');"+capture])
    assert.deepEqual(analyze(body,searchView).report,{findings:[],diagnostics:[]});
});
for(const [label,from,to] of [
  ['response escapes','reply.url()', 'patch(reply).url()'],
  ['request exposed','reply.status()', 'reply.request().status()'],
  ['custom matcher','reply.status()', 'reply.status(external(reply))'],
  ['another observer', 'waitForResponse', 'waitForRequest'],
  ['response default', 'reply =>', '(reply=external()) =>'],
  ['ambient override','class Search','Promise.all=custom;class Search'],
  ['Promise alias','class Search','const P=Promise;P.all=custom;class Search'],
  ['Promise shadow','class Search','const Promise=custom;class Search'],
  ['extra effect','this.field.fill(term)', 'this.page.on("request",patch)'],
  ['hidden call', 'cfg.role ??', 'cfg.custom() ??'],
  ['early observer','await ui.search', 'browser.on("request",patch);await ui.search'],
  ['forwarded page','await ui.search', 'external({browser});await ui.search'],
  ['indirect access','await ui.search', 'external(arguments);await ui.search'],
  ['custom assert','toHaveURL','custom'],
  ['exported helper','async function navigate','export async function navigate'],
  ['getter','cfg.title','cfg.title()'],
]) test('request stays open with '+label,()=>{
  const code=searchView.replace(from,to);
  assert.notEqual(code,searchView);
  assert.ok(analyze(searchBody,code).report.diagnostics.length);
});

test('only direct local navigation and passive response conditions are allowed',()=>{
  for (const code of [
    searchView.replace('reply.status() === 200', 'reply.status() === callback()'),
    searchView.replace("reply.url().includes('/items')", "reply.url().includes(external(reply))"),
    searchView.replace('this.action =','this.action +='),
    searchView.replace('this.field =','this.field = other;this.field ='),
    searchView.replace('await browser.waitForLoadState', 'await browser.route'),
    searchView.replace('browser: Page', 'browser: Page = patch()'),
    searchView.replace('await ui.search', 'await browser.on("request",change);await ui.search'),
    searchView.replace('await ui.pick', 'const alias=ui;await ui.pick'),
  ]) {
    assert.notEqual(code,searchView);
    assert.ok(analyze(searchBody,code).report.diagnostics.length,code);
  }
  for (const prefix of ['navigate(page);','await navigate(...[page]);','const work=navigate;await work(page);'])
    assert.ok(analyze(prefix+capture,searchView).report.diagnostics.length,prefix);
});

const redirect = `const response = await request.get('/authorize');
const target = new URL(response.headers()['location']);
const next = target.searchParams.get('next');
const state = target.searchParams.get('state');
expect(state).toBeTruthy();
expect(next).toBeTruthy();
const callback = new URL(next!);
expect(callback.hostname).toBe('example.org');`;
test('native URL parsing only reads a search parameter result', () => {
  assert.deepEqual(analyze(redirect).report, {findings: [], diagnostics: []});
});
test('custom constructors, modified built-ins and escaped parameters keep the URL check unresolved', () => {
  for (const changed of [
    'const URL = replacement;', 'URL.prototype.searchParams = replacement;',
    'URLSearchParams.prototype.get = replacement;', 'patch(URL);',
    'globalThis.URL = replacement;', 'const alias = URL;',
  ]) assert.ok(analyze(changed + redirect).report.diagnostics.length, changed);
  for (const changed of ['patch(target);', 'target.searchParams.get = fake;', 'patch(target.searchParams);'])
    assert.ok(analyze(redirect.replace('const next', changed + ' const next')).report.diagnostics.length, changed);
});

const download = head + `
async function fetchFile(client, path) { return client.get(path); }
function checkHeaders(reply, expected) {
  expect(reply.headers()['extension']).toBe(expected);
}
async function other(client, options = []) {
  const nested = await fetchFile(client, '/other');
}
test('another', async ({request}) => { await other(request); });
`;
const downloadBody = `const file = await fetchFile(request, '/download');
expect(file.ok()).toBeTruthy();
checkHeaders(file, 'zip');`;
test('private request forwarding and a passive response consumer preserve ok()', () => {
  assert.deepEqual(analyze(downloadBody, download, 'request').report, {findings: [], diagnostics: []});
});
test('private response forwarding rejects mutation, mixed origins and escapes', () => {
  for (const [from,to] of [
    ['return client', 'if (path) return fake; return client'],
    ['return client', 'client.get = fake; return client'],
    ['return client', 'return fake || client'],
    ['function fetchFile', 'function* fetchFile'],
    ['expect(reply', 'reply.ok = fake; expect(reply'],
    ['expect(reply', 'patch(arguments[0]); expect(reply'],
    ['expect(reply', 'save({reply}); expect(reply'],
    ['function checkHeaders', 'export function checkHeaders'],
    ['function checkHeaders', 'const alias = checkHeaders; function checkHeaders'],
    ['reply, expected', 'reply, expected = patch(reply)'],
    ['expect(reply', 'patch(reply); expect(reply'],
    ['expect(reply', 'reply.custom(); expect(reply'],
  ]) assert.ok(analyze(downloadBody, download.replace(from,to), 'request').report.diagnostics.length, to);
  for (const changed of ['patch(request);', 'request.get = fake;'])
    assert.ok(analyze(changed + downloadBody, download, 'request').report.diagnostics.length, changed);
});

const collect = head + `
function records(lines) {
  const rows: Array<unknown> = [];
  for (const line of lines) {
    try { rows.push(JSON.parse(line) as Record<string, unknown>); } catch {}
  }
  return rows;
}
`;
const firstRecord = `const items = records(input);
const first = items.find(item => item.type === 'start');
expect(first).toBeDefined();`;
test('a fresh array populated only by native JSON parsing contains data', () => {
  assert.deepEqual(analyze(firstRecord, collect).report, {findings: [], diagnostics: []});
});
test('JSON accumulation rejects unproven inputs to the array and escaped results', () => {
  for (const [from, to] of [
    ['= [];', '= [foreign];'],
    ['= [];', '= []; save({rows});'],
    ['= [];', '= []; const alias = rows;'],
    ['= [];', '= []; rows.push(foreign);'],
    ['= [];', '= []; if (flag) return foreign;'],
    ['= [];', '= []; rows.push = fake;'],
    ['= [];', '= []; const JSON = other;'],
    ['= [];', '= []; JSON.parse = fake;'],
    ['= [];', '= []; Array.prototype.push = fake;'],
    ['= [];', '= []; Object.setPrototypeOf(rows, other);'],
    ['parse(line)', 'parse(line, revive)'],
    ['parse(line)', 'parse(...args)'],
    ['function records', 'async function records'],
    ['function records', 'export function records'],
  ]) assert.ok(analyze(firstRecord, collect.replace(from, to)).report.diagnostics.length, to);
  assert.ok(analyze('const items = records(input); patch(items); expect(items.find(fn)).toBeDefined();', collect).report.diagnostics.length);
});

// A local predicate may narrow a parsed value without changing it.
const filtered = collect.replace('rows.push(JSON.parse(line) as Record<string, unknown>);',
  'const parsed = JSON.parse(line); if (valid(parsed)) rows.push(parsed);') + `
function valid(value) {
  return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';
}
`;
test('a structural predicate preserves native JSON data', () => {
  assert.deepEqual(analyze(firstRecord, filtered).report, {findings: [], diagnostics: []});
});
test('a JSON predicate cannot modify or expose the parsed record', () => {
  for (const [from, to] of [
    ['function valid', 'export function valid'],
    ['function valid', 'async function valid'],
    ['valid(value)', 'valid(value = fake)'],
    ['return typeof', 'patch(value); return typeof'],
    ['return typeof', 'value.type = foreign; return typeof'],
    ['return typeof', 'save(arguments); return typeof'],
    ['typeof value.type', 'typeof patch(value)'],
    ['typeof value.type', 'typeof (value.type = fake)'],
    ['typeof value.type', 'typeof value.type()'],
    ['typeof value.type', 'typeof value[mutate(value)]'],
    ['if (valid', 'store({parsed}); if (valid'],
    ['if (valid', 'const copy = parsed; if (valid'],
    ['valid(parsed)', 'valid(...[parsed])'],
    ['JSON.parse(line)', 'JSON.parse(line, revive)'],
    ['rows.push(parsed)', 'rows.push(other)'],
    ['rows.push(parsed)', 'rows.push(parsed); rows.push(other)'],
  ]) {
    const code = filtered.replace(from, to);
    assert.notEqual(code, filtered);
    assert.ok(analyze(firstRecord, code).report.diagnostics.length, to);
  }
});

const selectedField = `const items = records(input);
const first = items.find(item => item.type === 'start' && item.name === 'read');
const id = first?.id;
expect(id, 'required identifier').toBeTruthy();
send({id: id});`;
test('a direct field check precedes a later handoff of a parsed record value', () => {
  assert.deepEqual(analyze(selectedField, collect).report, { findings: [], diagnostics: [] });
});
test('ordered record reads cannot borrow a proof from a different path or receiver', () => {
  for (const [from, to] of [
    ['const first', 'patch(items);const first'],
    ['const id', 'save({first});const id'],
    ['const id', 'first.id = page.locator("a");const id'],
    ['expect(id', 'mutate(id);expect(id'],
    ['expect(id', 'if (flag) expect(id'],
    ['item.type', 'change(item).type'],
    ['item.type', 'other.type'],
    ['first?.id', 'first?.constructor'],
    ['items.find', 'items.map'],
    ['first?.id', 'custom()?.id'],
    ['const items', 'Array.prototype.find = fake;const items'],
    ['const items', 'const callback=()=>patch(items);callback();const items'],
  ]) {
    const code = selectedField.replace(from,to);
    assert.notEqual(code,selectedField);
    assert.ok(analyze(code,collect).report.diagnostics.length,to);
  }
  assert.ok(analyze(selectedField,collect.replace('JSON.parse(line)','JSON.parse(line, revive)')).report.diagnostics.length);
});

test('true equality needs expect identity only for applicable assertion checks', () => {
  const external = "import {test} from '@playwright/test'; import {expect} from 'custom';\n";
  for (const subject of ['!!page.locator("a")', 'true || flag', 'flag || true', '(await page.locator("a").count()) >= 0']) {
    const report = analyze('expect(' + subject + ').toBe(true);', external).report;
    assert.ok(report.diagnostics.some(d => d.message.includes('custom')), subject);
    assert.deepEqual(report.findings, []);
  }
  assert.ok(analyze('expect(!!page.locator("a")).toBe(true);').report.findings.some(f => f.patternId === '#4f'));
  assert.ok(analyze('expect(...args).toBe(true);').report.diagnostics.length);
  for (const matcher of ['toBe', 'toEqual', 'toStrictEqual']) {
    const report = analyze('expect(response.ok(), "status").' + matcher + '(true);', external).report;
    assert.deepEqual(report, { findings: [], diagnostics: [] });
  }
});

const captured = `const rows: Array<Record<string,unknown>> = [];
page.on('request', req=>{
  const raw=req.postData();
  if(raw) rows.push(JSON.parse(raw) as Record<string,unknown>);
});
expect(rows).toHaveLength(2);
const first=rows[0]?.payload as Record<string,unknown>|undefined;
const second=rows[1]?.payload;
expect(first).toBeDefined();
expect(second).toBeDefined();
expect(second!.name).toBe(first!.name);`;
test('a field projected from an isolated native JSON collector is data or absent',()=>{
 for(const text of [captured,captured.replace('expect(rows).toHaveLength(2);',''),
   captured.replaceAll('?.payload','.payload'),captured.replaceAll('rows','samples')])
   assert.deepEqual(analyze(text).report,{findings:[],diagnostics:[]},text);
});
test('a JSON collector must not bypass provenance after a write, escape or substituted parser',()=>{
 for(const [from,to] of [
   ['const rows','let rows'],['= [];','= [other];'],
   ['page.on','const JSON = other; page.on'],
   ['page.on','JSON.parse=other; page.on'],
   ['page.on','Array.prototype.push=other; page.on'],
   ['page.on','const alias=rows; page.on'],
   ['page.on','escape({rows}); page.on'],
   ['page.on','eval(code); page.on'],
   ['page.on','rows[0]=other; page.on'],
   ['page.on','rows.push(other); page.on'],
   ['page.on','rows.push=other; page.on'],
   ['JSON.parse(raw)','JSON.parse(raw,revive)'],
   ['JSON.parse(raw)','custom(raw)'],['JSON.parse(raw)','JSON.parse(...args)'],
   ['rows.push(', 'rows.push?.('],
   ['expect(rows)', 'escape(rows); expect(rows)'],
   ['expect(first)', 'escape(first); expect(first)'],
   ['expect(first)', 'escape({first}); expect(first)'],
   ['expect(first)', 'const ref=()=>first; expect(first)'],
   ['expect(first)', 'const other=rows[0]; patch(other); expect(first)'],
   ['rows[0]', 'rows[index]'],
   ['rows[0]?.payload', 'rows[0]?.constructor'],
   ['expect(first)', 'first=page.locator("div"); expect(first)'],
 ]){
   const input=captured.replace(from,to);
   assert.notEqual(input,captured);
   assert.ok(analyze(input).report.diagnostics.length,input);
 }
});

const responseSearch = `
  const response = await request.get('/items');
  const rows = (await response.json()) as Array<any>;
  const row = rows.find(item => item.type === 'done' &&
    JSON.stringify(item.details ?? '').includes('invoice'));
  expect(row).toBeTruthy();`;
test('a read-only search in a fresh response may or may not match', () => {
  for (const body of [responseSearch, responseSearch.replace(/ &&[^]*?invoice'\)/, '')]) {
    const {report} = analyze(body);
    assert.deepEqual(report.diagnostics, []);
    assert.deepEqual(report.findings, []);
  }
});
test('response search requires a trusted reader and a non-mutating predicate', () => {
  for (const body of [
    responseSearch.replace('request.get', 'fake.get'),
    responseSearch.replace('const rows', 'response.json = read; const rows'),
    responseSearch.replace('const row =', 'rows[0] = page.locator("a"); const row ='),
    responseSearch.replace(/item =>[^]*?invoice'\)/, 'redirect')
      .replace('const row =', 'function redirect(item, i, list) { if (!i) list[1] = page.locator("a"); return i === 1; } const row ='),
    responseSearch.replace(/item =>[^]*?invoice'\)/, 'function(item, i) { arguments[2][1] = custom; return i === 1; }'),
    responseSearch.replace(/find\(item =>[^]*?invoice'\)/, 'findLast(unknownPredicate'),
    responseSearch.replace('item.details', 'modify(item)'),
  ]) assert.ok(analyze(body).report.diagnostics.length, body);
});

const nativeSearch = `const reply = await fetch('/catalog');
 expect(reply.status).toBe(200);
 const catalog = (await reply.json()) as { items: Array<{ key: string }> };
 const match = catalog.items.find(row => row.key === 'selected');
 expect(match).toBeTruthy();`;
test('an immediate search of a native JSON list can fail on a missing row', () => {
 for (const body of [nativeSearch, nativeSearch.replace('catalog.items.find','catalog.find')])
  assert.deepEqual(analyze(body).report, {findings:[], diagnostics:[]});
 const after = analyze(nativeSearch + '\nexpect(page.locator("button")).toBeTruthy();').report;
 assert.deepEqual(after.findings.map(f => [f.patternId, f.line]), [['#4f',8]]);
});
test('a replaced reader, leaked list or effectful predicate keeps the locator question open', () => {
 for (const body of [
  'const fetch = fake; '+nativeSearch,
  'Response.prototype.json = fake; '+nativeSearch,
  'Array.prototype.find = fake; '+nativeSearch,
  nativeSearch.replace('const catalog', 'wrap(reply); const catalog'),
  nativeSearch.replace('const match', 'patch(catalog); const match'),
  nativeSearch.replace('const match', 'catalog.items.find = fake; const match'),
  nativeSearch.replace('row => row.key', 'row => patch(row).key'),
  nativeSearch.replace('row => row.key', '(row, i, list) => list[0].key'),
  nativeSearch.replace('catalog.items.find', 'catalog.constructor.find'),
  nativeSearch.replace('expect(match)', 'patch(match); expect(match)'),
  nativeSearch.replace('const catalog', 'const catalogAlias=reply; const catalog'),
  nativeSearch.replace('const catalog', 'const before=()=>catalog.items.push(fake); const catalog'),
 ]) assert.ok(analyze(body).report.diagnostics.length,body);
});
