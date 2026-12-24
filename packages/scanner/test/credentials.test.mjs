// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { credentials } from '../src/credentials.mjs';
const file = '/virtual/credential-test.spec.ts';
const scan = text => credentials(Buffer.from(text), file);

test('three legacy literal contexts produce location-only P1 candidates', () => {
  const result = scan(`loginPage.login('fake-user','NOT_A_REAL_PASSWORD_A');
page.getByLabel('Password').fill('NOT_A_REAL_PASSWORD_B');
const validUser={username:'fake-user',password:'NOT_A_REAL_PASSWORD_C'};
request.post('/login',{data:{email:'fake@example.test',password:'NOT_A_REAL_PASSWORD_D'}});`);
  assert.deepEqual(result.findings.map(x => x.line), [1,2,3,4]);
  assert.ok(result.findings.every(x => x.patternId === '#14' && x.severity === 'P1' && x.disposition === 'candidate'));
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.findings.every(x => Object.keys(x).sort().join(',') === 'column,disposition,end,file,line,origin,patternId,severity,start'));
});

test('six own-statement environment forms exclude candidates without sibling/ancestor leakage', () => {
  for (const env of ['process.env.PASSWORD','import.meta.env.PASSWORD',"Cypress.env('PASSWORD')","cy.env('PASSWORD')",'Deno.env.PASSWORD','Bun.env.PASSWORD']) {
    assert.deepEqual(scan(`login('fake-user','FAKE_LITERAL',${env});`).findings, [], env);
    assert.deepEqual(scan(`request.post('/login',{data:{email:'fake@example.test',password:${env}}});`).findings, [], env);
  }
  const result = scan(`cy.env(['PASSWORD']).then(({PASSWORD})=>cy.login('fake-user',PASSWORD));
cy.env(['PASSWORD']).then(({PASSWORD})=>{
cy.request('POST','/login',{email:'fake@example.test',password:PASSWORD});
});
login('fake-user','FAKE_LITERAL',agency.env('TENANT'));
const fromEnv=process.env.PASSWORD; login('fake-user','FAKE_LITERAL');`);
  assert.deepEqual(result.findings.map(x => x.line), [3,5,6]);
});

test('ordinary values, empty form arguments, function declarations and token boundaries stay clean', () => {
  const result = scan(`page.getByLabel('Author').fill('Jane');
tokenizer.fill('abc');
titleInput.fill('ordinary text');
passwordInput.fill('');
passwordInput.type();
function login(user='fake',password='fake'){}
class Page { login(user='fake',password='fake'){} }
const quoted="login('fake','fake')";
// passwordInput.fill('fake');
const password='FAKE_LITERAL';`);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.diagnostics, []);
});

test('credential-shaped selector/variable/value and multiline chains retain the legacy candidate sweep', () => {
  const result = scan(`page.getByLabel('Authorization').fill('FAKE_BEARER');
input.fill('NOT_A_REAL_secret_value');
cy.get(usernameSelector)
.type('fake-user');
cy.get('[name=password]')
.should('be.visible')
.type('FAKE_PASSWORD');`);
  assert.deepEqual(result.findings.map(x => x.line), [1,2,4,7]);
});

test('unsupported dynamic and multiline shapes produce fixed diagnostics without promotion', () => {
  const result = scan("passwordInput.fill('FAKE_' + suffix);\nlogin('fake', `FAKE_${suffix}`);\nrequest.post('/login',{\ndata:{password:'FAKE_PASSWORD'}\n});\npasswordInput['fill']('FAKE_PASSWORD');\npasswordInput.fill(\n'FAKE_PASSWORD');");
  assert.deepEqual(result.findings, []);
  assert.ok(result.diagnostics.length >= 5);
});

test('immutable fake sentinels never escape through findings or any diagnostic', () => {
  const sentinels = ['NOT_A_REAL_SECRET_SENTINEL_ONE_34819','NOT_A_REAL_SECRET_SENTINEL_TWO_76352'];
  for (const text of [
    `login('fake','${sentinels[0]}');passwordInput.fill('${sentinels[1]}');`,
    `// JUSTIFIED: ${sentinels[0]}\npasswordInput.fill('${sentinels[1]}' + suffix);`,
    `const password = "${sentinels[0]}\nBROKEN_SYNTAX_${sentinels[1]}`,
    `request.post('/login',{\n password:'${sentinels[0]}',token:'${sentinels[1]}'\n});`,
  ]) {
    const bytes = Buffer.from(text), original = Buffer.from(bytes), result = credentials(bytes, file);
    const serialized = JSON.stringify(result);
    for (const sentinel of sentinels) assert.ok(!serialized.includes(sentinel));
    assert.ok(bytes.equals(original));
  }
});

test('a multiline native request policy alone is not a hardcoded API credential', () => {
  for (const mode of ['omit', 'include', 'same-origin']) {
    const code = "fetch(url, {\n  credentials: '" + mode + "',\n  headers: { authorization: token }\n});";
    assert.deepEqual(scan(code), { findings: [], diagnostics: [] });
  }
});
test('custom fetch, nested fields, overrides and other credential literals remain visible', () => {
  const request = "fetch(url, {\n credentials: 'include'\n});";
  for (const code of [
    'function f(fetch){'+request+'}', 'globalThis.fetch=custom;'+request,
    'fetch=custom;'+request, 'client.'+request, 'const copy=fetch;'+request,
    request.replace('include','dummy'), request.replace('credentials','credentialsKey'),
    request.replace("credentials: 'include'", "headers: {credentials: 'include'}"),
    request.replace('credentials:', '...settings, credentials:'),
    request.replace('credentials:', "password:'dummy', credentials:"),
    request.replace('credentials:', "headers:{authorization:'dummy'}, credentials:"),
  ]) {
    const r = scan(code);
    assert.ok(r.diagnostics.length || r.findings.length,code);
    assert.ok(!JSON.stringify(r).includes('dummy'));
  }
  assert.equal(scan("fetch(url,{credentials:'include'})").findings.length,1);
});

test('a timestamp in a credential-shaped literal remains redacted for review',()=>{
 const code = "page.getByLabel('Email').fill(`FAKE_MARKER-${Date.now()}@example.org`);";
 const result=scan(code);
 assert.deepEqual(result.diagnostics,[]);
 assert.deepEqual(result.findings.map(f=>[f.patternId,f.disposition,f.line]),[['#14','candidate',1]]);
 assert.ok(!JSON.stringify(result).includes('FAKE_MARKER'));
 for(const input of [
   'const Date=custom;'+code,'Date.now=custom;'+code,'const clock=Date;'+code,
   code.replace('Date.now()', 'value'), code.replace('Date.now()', 'Date.now(other)'),
   code.replace('Date.now()', 'Date["now"]()'), code.replace('Date.now()', 'processValue()'),
 ]) {
   const unresolved=scan(input);
   assert.equal(unresolved.findings.length,0);
   assert.ok(unresolved.diagnostics.length);
   assert.ok(!JSON.stringify(unresolved).includes('FAKE_MARKER'));
 }
 assert.deepEqual(scan(code.replace('Email','Title')),{findings:[],diagnostics:[]});
});

test('multiline inline tokens report only the field span and never echo a value', () => {
  const marker = 'SYNTHETIC_ONLY_TEST_MARKER';
  for (const field of [
    "headers: {\n 'Authorization': 'Bearer " + marker + "' }",
    "data: { nested: { id,\n token: '" + marker + "' } }",
    "body: {\n token: `" + marker + "` }",
  ]) {
    const text = "client.post('/demo', {\n " + field + "\n});";
    const result = scan(text);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.findings.map(f => [f.line,f.patternId,f.severity,f.disposition]), [[3,'#14','P1','candidate']]);
    assert.ok(!JSON.stringify(result).includes(marker));
    assert.ok(text.slice(result.findings[0].start,result.findings[0].end).includes(marker));
  }
});
test('multiline token evidence rejects overwrites and ambiguous paths', () => {
  for (const fields of [
    "headers: { Authorization:'FAKE', ...later }",
    "headers: { Authorization:'FAKE', authorization: other }",
    "headers: { authorization:'FAKE' }, [other]: value",
    "headers: { authorization:'FAKE' }, headers: other",
    "data: { token: 'FAKE', password: 'FAKE' }",
    "data: { token: 'FAKE', get x(){return 1} }",
    "data: { token: 'FAKE' }, ...opts",
    "data: { token: 'FAKE', __proto__: other }",
    "metadata: { token: 'FAKE' }",
    "headers: { x: { authorization: 'FAKE' } }",
  ]) {
    const r = scan("client.put('/demo', {\n " + fields + "\n});");
    assert.equal(r.findings.length, 0, fields);
    assert.equal(r.diagnostics.length, 1, fields);
    assert.ok(!JSON.stringify(r).includes('FAKE'));
  }
});

test('a multiline inline login pair has one location and no values', () => {
  for (const root of ['form', 'data', 'body']) {
    for (const pair of [
      "username: 'SYNTHETIC_TEST_USER',\n password: 'SYNTHETIC_TEST_PASSWORD'",
      "'passwd': `SYNTHETIC_TEST_PASSWORD`, email: 'SYNTHETIC_TEST_USER'",
    ]) {
      const text = "client.post('/demo', {\n " + root + ": {\n " + pair + " }\n});";
      const result = scan(text);
      assert.deepEqual(result.diagnostics, []);
      assert.deepEqual(result.findings.map(f => [f.line, f.patternId, f.severity, f.disposition]),
        [[3, '#14', 'P1', 'candidate']]);
      const [hit] = result.findings;
      assert.equal(text.slice(hit.start, hit.end), pair);
      assert.ok(!JSON.stringify(result).includes('SYNTHETIC_TEST'));
    }
  }
});

test('ambiguous login pairs retain their diagnostic and never promote policy fields', () => {
  for (const options of [
    "form: { username:'a' }, data: { password:'b' }",
    "form: { username:'a', password:'b', ...later }",
    "form: { username:'a', password:'b', username: replacement }",
    "form: { email:'a', password:'b' }, [other]: override",
    "form: { userName:'a', password:'b' }, ...more",
    "form: { username:'a', password: runtime }",
    "form: { username:'a', password:'b', token:'c' }",
    "form: { username:'a', password:' ' }",
    "headers: { username:'a', password:'b' }",
    "data: { auth_mode:'custom', auth_type:'external' }",
  ]) {
    const r = scan("client.post('/demo', {\n " + options + "\n});");
    assert.deepEqual(r.findings, [], options);
    assert.equal(r.diagnostics.length, 1, options);
  }
});
