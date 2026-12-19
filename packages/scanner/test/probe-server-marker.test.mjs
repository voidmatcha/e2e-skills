// SPDX-License-Identifier: Apache-2.0
// Server-side reach through a timestamped marker line in a non-Node server
// file. The service is a real Python process started by withServices(); the
// Playwright CLI is synthetic and feeds the executor's window reporter.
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
const python = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout?.trim();
const skip = python ? false : 'python3 is not installed';
const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0,'127.0.0.1',() => { const {port} = server.address(); server.close(() => resolve(port)); }); });
const app = `"""Copy logic."""
from __future__ import annotations
STATE = {}


def action():
    if True:
        STATE['saved'] = 'transfer'
    return STATE
`;
// 'pwsetup' style startup reach: 'setup' runs the edited code once before readiness.
// 'noload': the service runs a copy of the logic and never imports the edited module.
const server = `import http.server, os
policy = open('policy.txt').read()
if policy == 'noload':
    class app:
        action = staticmethod(lambda: None)
else:
    import app
if policy == 'setup':
    app.action()


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        status = 200
        if self.path == '/target':
            try:
                app.action()
            except Exception:
                status = 500
        self.send_response(status)
        self.end_headers()
        self.wfile.write(b'ok')

    def log_message(self, *args):
        pass


http.server.ThreadingHTTPServer(('127.0.0.1', int(os.environ['PORT'])), Handler).serve_forever()
`;
// With a third argument the observer also runs the edited server code itself.
const observer = `import fs from 'node:fs'; import { createHash } from 'node:crypto'; import { spawnSync } from 'node:child_process';
if (process.argv[3] === 'call') spawnSync(${JSON.stringify(python ?? 'python3')}, ['-c', 'import app; app.action()'], { stdio: 'inherit' });
const broken = fs.readFileSync(process.argv[2], 'utf8').includes("'old'");
fs.writeFileSync('observed.json', JSON.stringify({ actual: broken ? 'old' : 'transfer' }));
console.log(JSON.stringify({ project: process.cwd(), promised_effect: !broken, fault_reached: false, evidence: [{ path: 'observed.json', sha256: createHash('sha256').update(fs.readFileSync('observed.json')).digest('hex') }] }));
`;
// The request to the real service runs inside the body ('pwbody'), before it
// ('pwsetup'), after it ('pwteardown') or never ('pwnone', 'setup').
const fakePlaywright = `import fs from 'node:fs'; import path from 'node:path';
const list = process.argv.includes('--list'), policy = fs.readFileSync('policy.txt', 'utf8'), port = fs.readFileSync('port.txt', 'utf8').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms)), hit = () => fetch('http://127.0.0.1:' + port + '/target').then(r => r.text());
const spec = { id: 'id', title: 'copies content', file: 'test.spec.ts', line: 1, column: 1, tests: [{ projectName: 'chromium', expectedStatus: 'passed', results: [] }] };
const write = () => fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ config: { rootDir: process.cwd(), workers: 1 }, suites: [{ specs: [spec] }], errors: [] }));
if (list) { write(); process.exit(0); }
const file = process.argv.find(a => a.startsWith('--reporter=')).split(',')[1], reporter = new (await import(file)).default();
if (policy === 'pwsetup') await hit();
const before = Date.now(); await sleep(200); const start = Date.now();
if (['pwbody', 'noload'].includes(policy)) { await sleep(150); await hit(); }
await sleep(200); const after = Date.now();
if (policy === 'pwteardown') await hit();
await sleep(200);
spec.tests[0].results = [{ status: 'passed', retry: 0, errors: [] }]; write();
reporter.onTestEnd({ title: 'copies content', location: { file: path.resolve('test.spec.ts'), line: 1 } }, { status: 'passed', steps: [{ title: 'Before Hooks', category: 'hook', startTime: new Date(before), duration: start - before }, { title: 'After Hooks', category: 'hook', startTime: new Date(after), duration: 200 }] });
reporter.onEnd();`;
const native = `import fs from 'node:fs';
const { withServices, runPlaywright } = await import(process.env.E2E_PROBE_RUNNER);
const port = fs.readFileSync('port.txt', 'utf8').trim();
process.exitCode = await withServices([{ argv: [${JSON.stringify(python ?? 'python3')}, 'server.py'], cwd: process.cwd(), env: { ...process.env, PORT: port }, ready: { url: 'http://127.0.0.1:' + port + '/ready', timeoutMs: 15000 } }], () => runPlaywright());
`;
async function fixture(t, policy, { editPath = 'app.py', after = "STATE['saved'] = 'old'", reachability = { server_marker: true, test_run_marker: false }, observerCalls = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-marker-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), deps = path.join(root, 'deps'); fs.mkdirSync(source); fs.mkdirSync(deps);
  fs.writeFileSync(path.join(deps, 'cli.mjs'), fakePlaywright);
  const entries = { [editPath]: app, 'server.py': server, 'native.mjs': native, 'observer.mjs': observer, 'test.spec.ts': 'assert transfer', 'README.md': 'copy transfers content', 'policy.txt': policy, 'port.txt': String(await freePort()) };
  if (editPath !== 'app.py') entries['app.py'] = app;
  for (const [name, value] of Object.entries(entries)) fs.writeFileSync(path.join(source, name), value);
  const plan = { version: 1, source, test_selector: 'copies content', test_paths: ['test.spec.ts'], mode: 'behavior-fault',
    reachability: { kind: 'browser-binding', edit_path: editPath, ...reachability },
    promise: { path: 'README.md', quote: entries['README.md'], sha256: sha(entries['README.md']) },
    edits: [{ path: editPath, before: "STATE['saved'] = 'transfer'", after, sha256: sha(app), kind: 'source' }],
    dependency_dirs: [{ path: 'node_modules', target: deps }], playwright: { cli: 'node_modules/cli.mjs', file: 'test.spec.ts', line: 1 },
    test: { argv: [process.execPath, 'native.mjs'], timeout_seconds: 60, source: { path: 'native.mjs', sha256: sha(native) } },
    observer: { argv: [process.execPath, 'observer.mjs', editPath, ...(observerCalls ? ['call'] : [])], source: { path: 'observer.mjs', sha256: sha(observer) } },
    report: { format: 'playwright-json', path: 'native-report.json' },
    expected_failure: { spec: 'test.spec.ts', title: 'copies content', locator: { location: 'test.spec.ts:25:3' }, kind: 'assertion', values: { expected: { type: 'string', value: 'transfer' }, actual: { type: 'string', relation: 'different' } } } };
  let count = 0;
  const invoke = (flags = []) => { const planPath = path.join(root, 'plan.json'); fs.writeFileSync(planPath, JSON.stringify(plan));
    const result = spawnSync(process.execPath, [cli.pathname, 'probe', '--plan', planPath, '--output-dir', path.join(root, `output${++count}`), ...flags], { encoding: 'utf8', timeout: 120000 });
    assert.equal(result.error, undefined); assert.ok(result.stdout.trim(), result.stderr); return { out: path.join(root, `output${count}`), ...JSON.parse(result.stdout) }; };
  const run = () => { const preview = invoke(); assert.equal(preview.verdict, 'PREVIEW', preview.error); return invoke(['--execute', '--trust-checkout', '--approve-sha256', preview.approval_sha256]); };
  return { plan, invoke, run };
}
test('server marker inside the Playwright test body proves reach for survival', { skip }, async t => {
  const result = (await fixture(t, 'pwbody')).run(), marker = result.phases.fault.server_marker;
  assert.equal(result.verdict, 'SURVIVED', result.error); assert.equal(result.survival_reach, 'server-timestamp-marker'); assert.equal(result.reach_control, undefined);
  assert.deepEqual(result.fault_reach, ['server-timestamp-marker']);
  assert.equal(marker.status, 'available'); assert.equal(marker.language, 'python'); assert.equal(marker.bounded, true); assert.equal(marker.complete_in_window, true);
  assert.equal(marker.counts[0], 1); assert.equal(marker.counts_in_window[0], 1); assert.equal(marker.ignored, 0); assert.equal(marker.module_loaded, true);
  const lines = fs.readFileSync(path.join(result.out, 'fault', 'server-marker', 'marks.log'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2); assert.match(lines[0], /^[0-9a-f]{16}:load:\d{19}$/); assert.match(lines[1], /^[0-9a-f]{16}:0:\d{19}$/);
});
for (const [policy, when] of [['pwsetup', 'before the test body (global setup or fixtures)'], ['pwteardown', 'after the test body (teardown)']]) test(`server marker ${when} only passes the gate`, { skip }, async t => {
  const result = (await fixture(t, policy)).run(), marker = result.phases.fault.server_marker;
  assert.equal(marker.complete, true); assert.equal(marker.complete_in_window, false); assert.equal(marker.counts_in_window[0], 0);
  assert.deepEqual(result.fault_reach, ['server-timestamp-marker']); assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /reachability control/); assert.equal(result.behavior_proof, false);
});
test('server marker: an edit run only at service startup is gate reach, not body reach', { skip }, async t => {
  const result = (await fixture(t, 'setup')).run(), marker = result.phases.fault.server_marker;
  assert.equal(marker.counts[0], 1); assert.equal(marker.counts_in_window[0], 0); assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.equal(result.behavior_proof, false);
});
test('server marker: an edit the test run never calls is not reached', { skip }, async t => {
  const result = (await fixture(t, 'pwnone')).run(), marker = result.phases.fault.server_marker;
  assert.equal(marker.status, 'available'); assert.equal(marker.module_loaded, true); assert.equal(marker.lines, 1); assert.deepEqual(marker.edits_reached, []);
  assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /fault was not reached.*server marker \(available\) edits reached: \[\]/);
});
test('server marker ignores marks written after the native command (the observer)', { skip }, async t => {
  const result = (await fixture(t, 'pwnone', { observerCalls: true })).run(), marker = result.phases.fault.server_marker;
  assert.deepEqual(marker.edits_reached, []); assert.equal(marker.complete, false);
  assert.match(fs.readFileSync(path.join(result.out, 'fault', 'server-marker', 'marks.log'), 'utf8'), /:0:\d+\n$/);
  assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /fault was not reached/);
});
test('server marker is unavailable, not unreached, for a language without a marker', { skip }, async t => {
  const result = (await fixture(t, 'pwbody', { editPath: 'app.rs' })).run(), marker = result.phases.fault.server_marker;
  assert.equal(marker.status, 'unavailable'); assert.equal(marker.language, null); assert.equal(marker.complete, false);
  assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /server marker \(unavailable\)/);
});
test('server marker is unavailable, not unreached, when the service never loads the edited module', { skip }, async t => {
  const result = (await fixture(t, 'noload')).run(), marker = result.phases.fault.server_marker;
  assert.equal(marker.language, 'python'); assert.equal(marker.module_loaded, false); assert.equal(marker.status, 'unavailable'); assert.equal(marker.lines, 0);
  assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /server marker \(unavailable\)/);
});
test('server marker refuses a faulted Python file that does not compile', { skip }, async t => {
  const preview = (await fixture(t, 'pwbody', { after: "STATE['saved'] = (" })).invoke();
  assert.notEqual(preview.verdict, 'PREVIEW'); assert.match(preview.error, /faulted Python file fails its syntax check/);
});
test('server marker is opt-in: a Python edit without it is refused', { skip }, async t => {
  const f = await fixture(t, 'pwbody', { reachability: { test_run_marker: false } });
  assert.match(f.invoke().error, /set reachability.server_marker/);
  f.plan.reachability.server_marker = 'yes'; assert.match(f.invoke().error, /server_marker must be a boolean/);
  f.plan.reachability.server_marker = true; assert.equal(f.invoke().verdict, 'PREVIEW');
});
