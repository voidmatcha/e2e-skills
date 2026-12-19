// SPDX-License-Identifier: Apache-2.0
// Server-side reach through V8 precise coverage. The service is a real Node
// process started by withServices(); the native report is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const sha = value => createHash('sha256').update(value).digest('hex');
const cli = new URL('../src/check-cli.mjs', import.meta.url);
const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0,'127.0.0.1',() => { const {port} = server.address(); server.close(() => resolve(port)); }); });
const app = `function action() {\n  globalThis.saved = 'transfer';\n}\nmodule.exports = { action };\n`;
// 'setup' runs the edited code once at service startup, before readiness.
const server = `const fs = require('node:fs'), http = require('node:http');
const policy = fs.readFileSync('policy.txt', 'utf8');
// 'noload': the service runs a copy of the logic, never the edited file.
// 'bundled': the service runs a generated bundle whose inline source map names app.js.
function bundle() {
  fs.mkdirSync('dist', { recursive: true });
  const map = Buffer.from(JSON.stringify({ version: 3, sources: ['../app.js'], names: [], mappings: '' })).toString('base64');
  fs.writeFileSync('dist/bundle.js', fs.readFileSync('app.js', 'utf8') + '\\n//# sourceMappingURL=data:application/json;base64,' + map + '\\n');
  return require('./dist/bundle.js');
}
const { action } = policy === 'noload' ? { action() {} } : policy === 'bundled' ? bundle() : require('./app.js');
if (policy === 'setup') action();
http.createServer((q, r) => { if (q.url === '/target') { try { action(); } catch { r.statusCode = 500; } } r.end('ok'); }).listen(Number(process.env.PORT), '127.0.0.1');
`;
const native = `import fs from 'node:fs';
const { withServices } = await import(process.env.E2E_PROBE_RUNNER);
const policy = fs.readFileSync('policy.txt', 'utf8'), port = fs.readFileSync('port.txt', 'utf8').trim();
await withServices([{ argv: [process.execPath, 'server.js'], cwd: process.cwd(), env: { ...process.env, PORT: port }, ready: { url: 'http://127.0.0.1:' + port + '/ready', timeoutMs: 15000 } }], async () => {
  if (['reached', 'detected'].includes(policy)) await fetch('http://127.0.0.1:' + port + '/target').then(r => r.text());
});
const broken = fs.readFileSync('app.js', 'utf8').includes("'old'"), failed = broken && policy === 'detected';
fs.writeFileSync(process.env.E2E_PROBE_REPORT, JSON.stringify({ config: { workers: 1 }, suites: [{ specs: [{ title: 'copies content', file: 'test.spec.ts', tests: [{ expectedStatus: 'passed', results: [{ status: failed ? 'failed' : 'passed', retry: 0, errors: failed ? [{ message: 'AssertionError: expected transfer but received old at test.spec.ts:25:3' }] : [] }] }] }] }] }));
process.exitCode = failed ? 1 : 0;
`;
// The observer sees the broken state but cannot reach server code through its page binding.
const observer = `import fs from 'node:fs'; import { createHash } from 'node:crypto';
const broken = fs.readFileSync('app.js', 'utf8').includes("'old'");
fs.writeFileSync('observed.json', JSON.stringify({ actual: broken ? 'old' : 'transfer' }));
console.log(JSON.stringify({ project: process.cwd(), promised_effect: !broken, fault_reached: false, evidence: [{ path: 'observed.json', sha256: createHash('sha256').update(fs.readFileSync('observed.json')).digest('hex') }] }));
`;
async function fixture(t, policy, reachability = { server_coverage: true, test_run_marker: false }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-coverage-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'); fs.mkdirSync(source);
  const entries = { 'app.js': app, 'server.js': server, 'native.mjs': native, 'observer.mjs': observer, 'test.spec.ts': 'assert transfer', 'README.md': 'copy transfers content', 'policy.txt': policy, 'port.txt': String(await freePort()) };
  for (const [name, value] of Object.entries(entries)) fs.writeFileSync(path.join(source, name), value);
  const plan = { version: 1, source, test_selector: 'copies content', test_paths: ['test.spec.ts'], mode: 'behavior-fault',
    reachability: { kind: 'browser-binding', edit_path: 'app.js', ...reachability },
    promise: { path: 'README.md', quote: entries['README.md'], sha256: sha(entries['README.md']) },
    edits: [{ path: 'app.js', before: "globalThis.saved = 'transfer';", after: "globalThis.saved = 'old';", sha256: sha(app), kind: 'source' }],
    test: { argv: [process.execPath, 'native.mjs'], timeout_seconds: 60, source: { path: 'native.mjs', sha256: sha(native) } },
    observer: { argv: [process.execPath, 'observer.mjs'], source: { path: 'observer.mjs', sha256: sha(observer) } },
    report: { format: 'playwright-json', path: 'native-report.json' },
    expected_failure: { spec: 'test.spec.ts', title: 'copies content', locator: { location: 'test.spec.ts:25:3' }, kind: 'assertion', values: { expected: { type: 'string', value: 'transfer' }, actual: { type: 'string', relation: 'different' } } } };
  let count = 0;
  const invoke = (flags = []) => { const planPath = path.join(root, 'plan.json'); fs.writeFileSync(planPath, JSON.stringify(plan));
    const result = spawnSync(process.execPath, [cli.pathname, 'probe', '--plan', planPath, '--output-dir', path.join(root, `output${++count}`), ...flags], { encoding: 'utf8', timeout: 120000 });
    assert.equal(result.error, undefined); assert.ok(result.stdout.trim(), result.stderr); return { out: path.join(root, `output${count}`), ...JSON.parse(result.stdout) }; };
  const run = () => { const preview = invoke(); assert.equal(preview.verdict, 'PREVIEW'); return invoke(['--execute', '--trust-checkout', '--approve-sha256', preview.approval_sha256]); };
  return { plan, invoke, run };
}
test('server coverage: a server edit the test run calls passes the reach gate, but survival still needs the tagged control', async t => {
  const result = (await fixture(t, 'reached')).run();
  const coverage = result.phases.fault.server_coverage;
  assert.equal(coverage.complete, true, JSON.stringify(coverage)); assert.ok(coverage.sessions >= 1); assert.deepEqual(coverage.edits_reached, [0]); assert.equal(coverage.counts[0], 1);
  assert.deepEqual(result.fault_reach, ['server-v8-coverage']);
  // The server catches the control throw and the test passes: no attributable control, no survival.
  assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /reachability control/); assert.equal(result.behavior_proof, false);
});
test('server coverage: a linked failure with a covered server edit is a detection', async t => {
  const result = (await fixture(t, 'detected')).run();
  assert.equal(result.verdict, 'DETECTED', result.error); assert.deepEqual(result.fault_reach, ['server-v8-coverage']);
});
test('server coverage: a server edit the test run never calls is not reached', async t => {
  const result = (await fixture(t, 'unreached')).run();
  assert.equal(result.phases.fault.server_coverage.complete, false); assert.ok(result.phases.fault.server_coverage.sessions >= 1); assert.deepEqual(result.phases.fault.server_coverage.edits_reached, []);
  assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /fault was not reached.*server coverage edits reached: \[\]/);
});
test('server coverage: an edit run only during service startup is not reached', async t => {
  const result = (await fixture(t, 'setup')).run();
  assert.deepEqual(result.phases.fault.server_coverage.edits_reached, []); assert.equal(result.phases.fault.server_coverage.counts[0], 0);
  assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /fault was not reached/);
});
test('server coverage is opt-in and bound into the approval', async t => {
  const f = await fixture(t, 'reached', { test_run_marker: false });
  const off = f.invoke(); f.plan.reachability.server_coverage = true; const on = f.invoke();
  assert.notEqual(off.approval_sha256, on.approval_sha256);
  f.plan.reachability.server_coverage = false; const result = f.run();
  assert.equal(result.phases.fault.server_coverage, undefined); assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /fault was not reached/);
  assert.equal(fs.readdirSync(path.join(result.out, 'fault')).includes('server-coverage'), false);
  f.plan.reachability.server_coverage = 'yes'; assert.match(f.invoke().error, /server_coverage must be a boolean/);
});

// Synthetic Playwright CLI: loads the executor's window reporter and feeds it
// Before/After Hooks steps; the request to the real service runs inside the
// body ('pwbody', 'noload'), before it ('pwsetup') or after it ('pwteardown').
const fakePlaywright = `import fs from 'node:fs'; import path from 'node:path';
const list = process.argv.includes('--list'), policy = fs.readFileSync('policy.txt', 'utf8'), port = fs.readFileSync('port.txt', 'utf8').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms)), hit = () => fetch('http://127.0.0.1:' + port + '/target').then(r => r.text());
const spec = { id: 'id', title: 'copies content', file: 'test.spec.ts', line: 1, column: 1, tests: [{ projectName: 'chromium', expectedStatus: 'passed', results: [] }] };
const write = () => fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ config: { rootDir: process.cwd(), workers: 1 }, suites: [{ specs: [spec] }], errors: [] }));
if (list) { write(); process.exit(0); }
const file = process.argv.find(a => a.startsWith('--reporter=')).split(',')[1], reporter = new (await import(file)).default();
if (policy === 'pwsetup') await hit();
const before = Date.now(); await sleep(400); const start = Date.now();
// A request in the first sampling interval of the body straddles its start and is dropped.
if (['pwbody', 'noload', 'bundled'].includes(policy)) { await sleep(250); await hit(); }
await sleep(400); const after = Date.now();
if (policy === 'pwteardown') await hit();
await sleep(300);
spec.tests[0].results = [{ status: 'passed', retry: 0, errors: [] }]; write();
reporter.onTestEnd({ title: 'copies content', location: { file: path.resolve('test.spec.ts'), line: 1 } }, { status: 'passed', steps: [{ title: 'Before Hooks', category: 'hook', startTime: new Date(before), duration: start - before }, { title: 'After Hooks', category: 'hook', startTime: new Date(after), duration: 300 }] });
reporter.onEnd();`;
const pwNative = `import fs from 'node:fs';
const { withServices, runPlaywright } = await import(process.env.E2E_PROBE_RUNNER);
const port = fs.readFileSync('port.txt', 'utf8').trim();
process.exitCode = await withServices([{ argv: [process.execPath, 'server.js'], cwd: process.cwd(), env: { ...process.env, PORT: port }, ready: { url: 'http://127.0.0.1:' + port + '/ready', timeoutMs: 15000 } }], () => runPlaywright());
`;
async function playwrightFixture(t, policy) {
  const f = await fixture(t, policy), deps = path.join(path.dirname(f.plan.source), 'deps'); fs.mkdirSync(deps); fs.writeFileSync(path.join(deps, 'cli.mjs'), fakePlaywright);
  fs.writeFileSync(path.join(f.plan.source, 'native.mjs'), pwNative);
  Object.assign(f.plan, { dependency_dirs: [{ path: 'node_modules', target: deps }], playwright: { cli: 'node_modules/cli.mjs', file: 'test.spec.ts', line: 1 },
    test: { argv: [process.execPath, 'native.mjs'], timeout_seconds: 60, source: { path: 'native.mjs', sha256: sha(pwNative) } } });
  return f;
}
test('server coverage inside the Playwright test body proves reach for survival', async t => {
  const result = (await playwrightFixture(t, 'pwbody')).run(), coverage = result.phases.fault.server_coverage;
  assert.equal(result.verdict, 'SURVIVED', result.error); assert.equal(result.survival_reach, 'server-v8-coverage'); assert.equal(result.reach_control, undefined);
  assert.equal(coverage.status, 'available'); assert.equal(coverage.bounded, true); assert.equal(coverage.complete_in_window, true); assert.equal(coverage.counts_in_window[0], 1);
});
for (const [policy, when] of [['pwsetup', 'before the test body (global setup or fixtures)'], ['pwteardown', 'after the test body (teardown)']]) test(`server coverage ${when} is not body reach`, async t => {
  const result = (await playwrightFixture(t, policy)).run(), coverage = result.phases.fault.server_coverage;
  assert.equal(coverage.complete, true); assert.equal(coverage.complete_in_window, false); assert.equal(coverage.counts_in_window[0], 0);
  assert.deepEqual(result.fault_reach, ['server-v8-coverage']); assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /reachability control/); assert.equal(result.behavior_proof, false);
});
test('server coverage is unavailable when the service never loads the edited file', async t => {
  const result = (await playwrightFixture(t, 'noload')).run(), coverage = result.phases.fault.server_coverage;
  assert.equal(coverage.status, 'unavailable'); assert.equal(coverage.edit_file_loaded, false); assert.equal(coverage.complete, false);
  assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /fault was not reached/);
});
test('server coverage maps a bundled service back to the edited file through its source map', async t => {
  const result = (await playwrightFixture(t, 'bundled')).run(), coverage = result.phases.fault.server_coverage;
  assert.equal(coverage.edit_file_loaded, true); assert.equal(coverage.status, 'available');
  assert.equal(result.verdict, 'SURVIVED', JSON.stringify(coverage)); assert.equal(result.survival_reach, 'server-v8-coverage');
});
