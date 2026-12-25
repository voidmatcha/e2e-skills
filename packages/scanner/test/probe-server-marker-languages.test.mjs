// SPDX-License-Identifier: Apache-2.0
// Experimental server markers. PHP and Ruby run a real HTTP service through
// their interpreter. Go, Java and Kotlin use a stub build (it copies the edited
// file into out/, or fails on BUILD_FAIL) and a stub service that performs the
// marker writes the built file declares, so the build-after-approval and
// rebuild-proof rules run without a compiler. One optional test each runs real
// Go and Java. A test whose tool is missing is skipped with the reason.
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
const which = name => { const result = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }); return result.status === 0 ? result.stdout.trim() : null; };
// macOS /usr/bin/java and javac are stubs that need JAVA_HOME, which the probe
// does not pass on, so use the JDK's own binaries.
const javaHome = (() => { const result = spawnSync('java', ['-XshowSettings:properties', '-version'], { encoding: 'utf8' }); return /java\.home = (.+)/.exec(result.stderr ?? '')?.[1]?.trim() ?? null; })();
const tool = name => ['java', 'javac'].includes(name) && javaHome && fs.existsSync(path.join(javaHome, 'bin', name)) ? path.join(javaHome, 'bin', name) : which(name);
// One Go build cache for the whole file, removed when the process exits.
const goCache = fs.mkdtempSync(path.join(os.tmpdir(), 'server-marker-gocache-'));
process.on('exit', () => { spawnSync('chmod', ['-R', 'u+w', goCache]); fs.rmSync(goCache, { recursive: true, force: true }); });
const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0,'127.0.0.1',() => { const {port} = server.address(); server.close(() => resolve(port)); }); });

// Each service reads policy.txt and PORT, answers /ready, and runs the edited
// action on /target ('setup' also runs it once at startup).
const LANGUAGES = {
  php: { tools: ['php'], edit: 'app.php', before: "$saved = 'transfer';", after: "$saved = 'old';", bad: "$saved = ('old';",
    files: { 'app.php': `<?php\n// Caf\u00e9 \u{1F680}\ndeclare(strict_types=1);\n\nnamespace App;\n\nfunction action(): string\n{\n    $saved = 'transfer';\n    return $saved;\n}\n`,
      'server.php': `<?php\nrequire __DIR__ . '/app.php';\nif (parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) === '/target') {\n    try { \\App\\action(); } catch (\\Throwable $e) { http_response_code(500); }\n}\necho 'ok';\n` },
    argv: tools => [tools.php, '-n', '-S', '127.0.0.1:PORT', 'server.php'] },
  ruby: { tools: ['ruby'], edit: 'app.rb', before: "saved = 'transfer'", after: "saved = 'old'", bad: "saved = ('old'",
    files: { 'app.rb': `# frozen_string_literal: true\n\nmodule App\n  def self.action\n    saved = 'transfer'\n    saved\n  end\nend\n`,
      'server.rb': `require 'socket'\nrequire_relative 'app'\nApp.action if File.read('policy.txt') == 'setup'\nserver = TCPServer.new('127.0.0.1', ENV['PORT'].to_i)\nloop do\n  client = server.accept\n  target = client.gets.to_s.split[1]\n  while (line = client.gets) && line != "\\r\\n"; end\n  status = 200\n  if target == '/target'\n    begin\n      App.action\n    rescue StandardError\n      status = 500\n    end\n  end\n  client.write("HTTP/1.1 #{status} OK\\r\\nContent-Length: 2\\r\\nConnection: close\\r\\n\\r\\nok")\n  client.close\nend\n` },
    argv: tools => [tools.ruby, 'server.rb'] },
  go: { tools: ['go'], compiled: true, edit: 'app.go', before: 'saved := "transfer"', after: 'saved := "old"', bad: 'saved := ("old"',
    files: { 'go.mod': 'module app\n\ngo 1.22\n', 'app.go': 'package main\n\nfunc action() string {\n\tsaved := "transfer"\n\treturn saved\n}\n',
      'main.go': `package main\n\nimport (\n\t"net/http"\n\t"os"\n)\n\nfunc main() {\n\tpolicy, _ := os.ReadFile("policy.txt")\n\tif string(policy) == "setup" {\n\t\taction()\n\t}\n\thttp.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {\n\t\tif r.URL.Path == "/target" {\n\t\t\tdefer func() {\n\t\t\t\tif recover() != nil {\n\t\t\t\t\tw.WriteHeader(500)\n\t\t\t\t}\n\t\t\t}()\n\t\t\taction()\n\t\t}\n\t\tw.Write([]byte("ok"))\n\t})\n\thttp.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), nil)\n}\n` },
    build: (tools, cache) => [tools.env, `GOCACHE=${cache}`, 'GOFLAGS=-mod=mod', 'GOTOOLCHAIN=local', tools.go, 'build', '-o', 'server', '.'],
    argv: () => ['./server'] },
  java: { tools: ['javac', 'java'], compiled: true, edit: 'App.java', before: 'String saved = "transfer";', after: 'String saved = "old";', bad: 'String saved = ("old";',
    files: { 'App.java': 'public class App {\n    static void ready() {\n    }\n\n    static String action() {\n        String saved = "transfer";\n        return saved;\n    }\n}\n',
      'Server.java': `import com.sun.net.httpserver.HttpServer;\nimport java.net.InetSocketAddress;\nimport java.nio.file.Files;\nimport java.nio.file.Path;\n\npublic class Server {\n    public static void main(String[] args) throws Exception {\n        App.ready();\n        if (Files.readString(Path.of("policy.txt")).equals("setup")) App.action();\n        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", Integer.parseInt(System.getenv("PORT"))), 0);\n        server.createContext("/", exchange -> {\n            int status = 200;\n            if (exchange.getRequestURI().getPath().equals("/target")) {\n                try { App.action(); } catch (Throwable error) { status = 500; }\n            }\n            exchange.sendResponseHeaders(status, 2);\n            exchange.getResponseBody().write("ok".getBytes());\n            exchange.close();\n        });\n        server.start();\n    }\n}\n` },
    build: tools => [tools.javac, '-d', 'out', 'App.java', 'Server.java'],
    argv: tools => [tools.java, '-cp', 'out', 'Server'] },
};
const STUB_BUILD = `import fs from 'node:fs';
const [file] = process.argv.slice(2), text = fs.readFileSync(file, 'utf8');
if (text.includes('BUILD_FAIL')) { console.error('stub compiler: ' + file + ' does not compile'); process.exit(1); }
fs.mkdirSync('out', { recursive: true }); fs.writeFileSync('out/' + file, text);
`;
// Every marker statement names the marks file and then its "<nonce>:<index>:"
// prefix; the stub runs those writes where the compiled code would.
const STUB_SERVICE = `import fs from 'node:fs'; import http from 'node:http';
const built = process.argv[2], text = fs.existsSync(built) ? fs.readFileSync(built, 'utf8') : '';
const marks = [...text.matchAll(/"([^"\\n]*marks\\.log)"[^\\n]*?"([0-9a-f]+):(\\d+|load):"/g)];
const mark = index => { for (const [, file, nonce, at] of marks) if (at === index) try { fs.appendFileSync(file, nonce + ':' + at + ':' + (BigInt(Date.now()) * 1000000n) + '\\n'); } catch {} };
const throws = /\\b(?:panic|RuntimeException)\\(/.test(text);
const action = () => { mark('0'); if (throws) throw new Error('control'); };
mark('load');
if (fs.readFileSync('policy.txt', 'utf8') === 'setup') try { action(); } catch {}
http.createServer((q, r) => { if (q.url === '/target') { try { action(); } catch { r.statusCode = 500; } } r.end('ok'); }).listen(Number(process.env.PORT), '127.0.0.1');
`;
const stub = (language, edit, before, after, files) => ({ language, tools: language === 'go' ? ['gofmt'] : [], compiled: true, stub: true, edit, before, after, bad: after + ' // BUILD_FAIL',
  files: { ...files, 'build.mjs': STUB_BUILD, 'service.mjs': STUB_SERVICE },
  build: () => [process.execPath, 'build.mjs', edit], noop: [process.execPath, '-e', '0'], argv: () => [process.execPath, 'service.mjs', 'out/' + edit] });
LANGUAGES['go (stub build)'] = stub('go', 'app.go', LANGUAGES.go.before, LANGUAGES.go.after, { 'app.go': LANGUAGES.go.files['app.go'] });
LANGUAGES['java (stub build)'] = stub('java', 'App.java', LANGUAGES.java.before, LANGUAGES.java.after, { 'App.java': LANGUAGES.java.files['App.java'] });
LANGUAGES['kotlin (stub build)'] = stub('kotlin', 'App.kt', 'val saved = "transfer"', 'val saved = "old"', { 'App.kt': 'class App {\n    fun action(): String {\n        val saved = "transfer"\n        return saved\n    }\n}\n' });
for (const [name, lang] of Object.entries(LANGUAGES)) { lang.language ??= name; lang.real = !lang.stub && !!lang.compiled; }
const observer = `import fs from 'node:fs'; import { createHash } from 'node:crypto';
const broken = /\\bold\\b/.test(fs.readFileSync(process.argv[2], 'utf8'));
fs.writeFileSync('observed.json', JSON.stringify({ actual: broken ? 'old' : 'transfer' }));
console.log(JSON.stringify({ project: process.cwd(), promised_effect: !broken, fault_reached: false, evidence: [{ path: 'observed.json', sha256: createHash('sha256').update(fs.readFileSync('observed.json')).digest('hex') }] }));
`;
const fakePlaywright = `import fs from 'node:fs'; import path from 'node:path';
const list = process.argv.includes('--list'), policy = fs.readFileSync('policy.txt', 'utf8'), port = fs.readFileSync('port.txt', 'utf8').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms)), hit = () => fetch('http://127.0.0.1:' + port + '/target').then(r => r.text());
const spec = { id: 'id', title: 'copies content', file: 'test.spec.ts', line: 1, column: 1, tests: [{ projectName: 'chromium', expectedStatus: 'passed', results: [] }] };
const write = () => fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ config: { rootDir: process.cwd(), workers: 1 }, suites: [{ specs: [spec] }], errors: [] }));
if (list) { write(); process.exit(0); }
const file = process.argv.find(a => a.startsWith('--reporter=')).split(',')[1], reporter = new (await import(file)).default();
if (policy === 'pwsetup') await hit();
const before = Date.now(); await sleep(200); const start = Date.now();
if (policy === 'pwbody') { await sleep(150); await hit(); }
await sleep(200); const after = Date.now();
await sleep(200);
spec.tests[0].results = [{ status: 'passed', retry: 0, errors: [] }]; write();
reporter.onTestEnd({ title: 'copies content', location: { file: path.resolve('test.spec.ts'), line: 1 } }, { status: 'passed', steps: [{ title: 'Before Hooks', category: 'hook', startTime: new Date(before), duration: start - before }, { title: 'After Hooks', category: 'hook', startTime: new Date(after), duration: 200 }] });
reporter.onEnd();`;
const nativeFor = argv => `import fs from 'node:fs';
const { withServices, runPlaywright } = await import(process.env.E2E_PROBE_RUNNER);
const port = fs.readFileSync('port.txt', 'utf8').trim(), argv = ${JSON.stringify(argv)}.map(arg => arg.replace('PORT', port));
process.exitCode = await withServices([{ argv, cwd: process.cwd(), env: { ...process.env, PORT: port }, ready: { url: 'http://127.0.0.1:' + port + '/ready', timeoutMs: 30000 } }], () => runPlaywright());
`;
async function fixture(t, lang, policy, { after = lang.after, build = true, prebuilt = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-marker-lang-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), deps = path.join(root, 'deps'); fs.mkdirSync(source); fs.mkdirSync(deps);
  fs.writeFileSync(path.join(deps, 'cli.mjs'), fakePlaywright);
  const native = nativeFor(lang.argv(lang.paths));
  const entries = { ...lang.files, 'native.mjs': native, 'observer.mjs': observer, 'test.spec.ts': 'assert transfer', 'README.md': 'copy transfers content', 'policy.txt': policy, 'port.txt': String(await freePort()) };
  for (const [name, value] of Object.entries(entries)) fs.writeFileSync(path.join(source, name), value);
  const buildArgv = lang.build?.(lang.paths, goCache);
  // A healthy binary built before the run: with a no-op build command the
  // service runs it instead of the edited source.
  if (prebuilt) assert.equal(spawnSync(buildArgv[0], buildArgv.slice(1), { cwd: source, encoding: 'utf8' }).status, 0);
  const noop = lang.noop ?? ['/usr/bin/true'];
  const plan = { version: 1, source, test_selector: 'copies content', test_paths: ['test.spec.ts'], mode: 'behavior-fault',
    reachability: { kind: 'browser-binding', edit_path: lang.edit, server_marker: true, test_run_marker: false,
      ...(lang.compiled && build ? { server_build: { argv: prebuilt ? noop : buildArgv, timeout_seconds: 300 } } : {}) },
    promise: { path: 'README.md', quote: entries['README.md'], sha256: sha(entries['README.md']) },
    edits: [{ path: lang.edit, before: lang.before, after, sha256: sha(lang.files[lang.edit]), kind: 'source' }],
    dependency_dirs: [{ path: 'node_modules', target: deps }], playwright: { cli: 'node_modules/cli.mjs', file: 'test.spec.ts', line: 1 },
    test: { argv: [process.execPath, 'native.mjs'], timeout_seconds: 120, source: { path: 'native.mjs', sha256: sha(native) } },
    observer: { argv: [process.execPath, 'observer.mjs', lang.edit], source: { path: 'observer.mjs', sha256: sha(observer) } },
    report: { format: 'playwright-json', path: 'native-report.json' },
    expected_failure: { spec: 'test.spec.ts', title: 'copies content', locator: { location: 'test.spec.ts:25:3' }, kind: 'assertion', values: { expected: { type: 'string', value: 'transfer' }, actual: { type: 'string', relation: 'different' } } } };
  let count = 0;
  const invoke = (flags = []) => { const planPath = path.join(root, 'plan.json'); fs.writeFileSync(planPath, JSON.stringify(plan));
    const result = spawnSync(process.execPath, [cli.pathname, 'probe', '--plan', planPath, '--output-dir', path.join(root, `output${++count}`), ...flags], { encoding: 'utf8', timeout: 300000 });
    assert.equal(result.error, undefined); assert.ok(result.stdout.trim(), result.stderr); return { out: path.join(root, `output${count}`), ...JSON.parse(result.stdout) }; };
  const run = () => { const preview = invoke(); assert.equal(preview.verdict, 'PREVIEW', preview.error); return invoke(['--execute', '--trust-checkout', '--approve-sha256', preview.approval_sha256]); };
  return { plan, invoke, run };
}
for (const [name, lang] of Object.entries(LANGUAGES)) {
  lang.paths = Object.fromEntries([...lang.tools, 'env'].map(name => [name, tool(name)]));
  const missing = lang.tools.filter(tool => !lang.paths[tool]);
  // The real JDK is found through java.home; the /usr/bin stubs need JAVA_HOME.
  if (name === 'java' && !javaHome) missing.push('a JDK (java.home not found)');
  const skip = missing.length ? `${missing.join(', ')} not installed` : false;
  test(`${name} server marker inside the test body proves reach for survival`, { skip }, async t => {
    const result = (await fixture(t, lang, 'pwbody')).run(); const marker = result.phases.fault?.server_marker; assert.ok(marker, result.error);
    assert.equal(result.verdict, 'SURVIVED', result.error + ' ' + JSON.stringify(marker)); assert.equal(result.survival_reach, 'server-timestamp-marker');
    assert.equal(marker.language, lang.language); assert.equal(marker.status, 'available'); assert.equal(marker.module_loaded, true); assert.equal(marker.counts_in_window[0], 1);
  });
  // Real compilers: only the in-body case, as an optional end-to-end check.
  if (lang.real) continue;
  test(`${name} server marker before the test body only passes the gate`, { skip }, async t => {
    const result = (await fixture(t, lang, 'pwsetup')).run(); const marker = result.phases.fault?.server_marker; assert.ok(marker, result.error);
    assert.equal(marker.complete, true); assert.equal(marker.complete_in_window, false);
    assert.deepEqual(result.fault_reach, ['server-timestamp-marker']); assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.equal(result.behavior_proof, false);
  });
  test(`${name} server marker: an edit the test never calls is not reached`, { skip }, async t => {
    const result = (await fixture(t, lang, 'pwnone')).run(); const marker = result.phases.fault?.server_marker; assert.ok(marker, result.error);
    assert.equal(marker.status, 'available'); assert.equal(marker.module_loaded, true); assert.deepEqual(marker.edits_reached, []);
    assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /fault was not reached/);
  });
  test(`${name} server marker refuses a faulted file that fails its ${lang.compiled ? 'build' : 'syntax check'}`, { skip }, async t => {
    const f = await fixture(t, lang, 'pwbody', { after: lang.bad });
    if (lang.compiled) { const result = f.run(); assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /server build failed/); return; }
    const preview = f.invoke(); assert.notEqual(preview.verdict, 'PREVIEW'); assert.match(preview.error, /fails its syntax check/);
  });
  if (!lang.compiled) continue;
  if (lang.language === 'go') test(`${name} server marker refuses a faulted Go file that fails gofmt in preview`, { skip }, async t => {
    const preview = (await fixture(t, lang, 'pwbody', { after: 'saved := ("old"' })).invoke();
    assert.notEqual(preview.verdict, 'PREVIEW'); assert.match(preview.error, /faulted Go file fails its syntax check/);
  });
  test(`${name} server marker without a build command is unavailable, not unreached`, { skip }, async t => {
    const result = (await fixture(t, lang, 'pwbody', { build: false, prebuilt: true })).run(); const marker = result.phases.fault?.server_marker; assert.ok(marker, result.error);
    assert.equal(marker.status, 'unavailable'); assert.equal(marker.build, false); assert.equal(marker.lines, 0);
    assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /no server_build, so the compiled service carries no marker/);
  });
  test(`${name} server marker: a service not rebuilt from the edited source cannot verify`, { skip }, async t => {
    const result = (await fixture(t, lang, 'pwbody', { prebuilt: true })).run(); const marker = result.phases.fault?.server_marker; assert.ok(marker, result.error);
    assert.equal(marker.module_loaded, false); assert.equal(marker.status, 'unavailable');
    assert.equal(result.verdict, 'CANNOT_VERIFY'); assert.match(result.error, /server not rebuilt from edited source/);
  });
}
test('kotlin server marker: the plan previews without a syntax check (the build checks it after approval)', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-marker-kt-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = 'class App {\n    fun action(): String {\n        val saved = "transfer"\n        return saved\n    }\n}\n', native = 'process.exitCode = 0;\n';
  fs.writeFileSync(path.join(root, 'App.kt'), app); fs.writeFileSync(path.join(root, 'native.mjs'), native); fs.writeFileSync(path.join(root, 'test.spec.ts'), 'x'); fs.writeFileSync(path.join(root, 'README.md'), 'copy');
  const plan = { version: 1, source: root, test_selector: 'copies content', test_paths: ['test.spec.ts'], mode: 'behavior-fault',
    reachability: { kind: 'browser-binding', edit_path: 'App.kt', server_marker: true, test_run_marker: false, server_build: { argv: ['gradle', 'build'] } },
    promise: { path: 'README.md', quote: 'copy', sha256: sha('copy') }, edits: [{ path: 'App.kt', before: 'val saved = "transfer"', after: 'val saved = "old"', sha256: sha(app), kind: 'source' }],
    test: { argv: [process.execPath, 'native.mjs'], timeout_seconds: 60, source: { path: 'native.mjs', sha256: sha(native) } },
    observer: { argv: [process.execPath, 'native.mjs'], source: { path: 'native.mjs', sha256: sha(native) } },
    report: { format: 'playwright-json', path: 'native-report.json' },
    expected_failure: { spec: 'test.spec.ts', title: 'copies content', locator: { location: 'test.spec.ts:1:1' }, kind: 'assertion', values: { expected: { type: 'string', value: 'transfer' }, actual: { type: 'string', relation: 'different' } } } };
  const planPath = path.join(root, '..', path.basename(root) + '-plan.json'); fs.writeFileSync(planPath, JSON.stringify(plan)); t.after(() => fs.rmSync(planPath, { force: true }));
  const result = spawnSync(process.execPath, [cli.pathname, 'probe', '--plan', planPath, '--output-dir', path.join(root, '..', path.basename(root) + '-out')], { encoding: 'utf8' });
  for (const suffix of ['-out', '-out2']) t.after(() => fs.rmSync(path.join(root, '..', path.basename(root) + suffix), { recursive: true, force: true }));
  const preview = JSON.parse(result.stdout); assert.equal(preview.verdict, 'PREVIEW', preview.error);
  plan.reachability.server_build = { argv: [] }; fs.writeFileSync(planPath, JSON.stringify(plan));
  assert.match(JSON.parse(spawnSync(process.execPath, [cli.pathname, 'probe', '--plan', planPath, '--output-dir', path.join(root, '..', path.basename(root) + '-out2')], { encoding: 'utf8' }).stdout).error, /server_build.argv must be a non-empty list/);
});

// Java/Kotlin load-line anchor: the first top-level type body, past comments,
// strings and text blocks; after an enum's constants; never an interface.
test('server marker load line: Java and Kotlin type bodies', async () => {
  const { typeBodyOffset } = await import('../scripts/run-probe.mjs');
  const at = (text, language) => text.slice(0, typeBodyOffset(text, language));
  assert.match(at('/** class Fake { */\n// class Line {\n@Doc("""\n  class Block {\n  """)\n@SuppressWarnings({"a", "class Str {"})\npublic class App {\n}\n', 'java'), /public class App \{$/);
  assert.match(at('public class Outer {\n    static class Inner {\n    }\n}\n', 'java'), /class Outer \{$/);
  assert.match(at('interface Api {\n    void run();\n}\nrecord Point(int x) implements Api {\n    public void run() { }\n}\n', 'java'), /record Point\(int x\) implements Api \{$/);
  assert.match(at("enum Color {\n    RED { int x() { return 1; } },\n    BLUE;\n    int x() { return 0; }\n}\n", 'java'), /BLUE;$/);
  assert.throws(() => typeBodyOffset('enum Color {\n    RED, BLUE\n}\n', 'java'), /Java enum needs a ';' after its constants/);
  assert.throws(() => typeBodyOffset('interface Api {\n    void run();\n}\n', 'java'), /needs a Java class, record or enum body/);
  assert.match(at('object Registry {\n    val items = mutableListOf<String>()\n}\n', 'kotlin'), /object Registry \{$/);
  assert.match(at('val label = "class X { ${1} }"\nclass Holder(val a: Int)\n\nfun helper() {}\n\nclass Service {\n    companion object {\n    }\n}\n', 'kotlin'), /class Service \{$/);
  assert.match(at('enum class Mode {\n    ON, OFF;\n    fun flip() = if (this == ON) OFF else ON\n}\n', 'kotlin'), /ON, OFF;$/);
  assert.throws(() => typeBodyOffset('fun interface Check {\n    fun ok(): Boolean\n}\n', 'kotlin'), /needs a Kotlin class or object body/);
});
