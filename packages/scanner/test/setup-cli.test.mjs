// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildSetupRuntime } from '../scripts/build-setup-runtime.mjs';
import { main, verifyRuntime, requireSetupNode } from '../src/setup-cli.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-npm-setup-')));
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }));
const runtime = path.join(temp, 'runtime');
buildSetupRuntime(repo, runtime);
let sequence = 0;
function fixture() {
  const home = path.join(temp, `home-${sequence++}`); fs.mkdirSync(home);
  return { runtimeRoot: runtime, cleanEnv: () => ({ HOME: home, PATH: '/usr/bin:/bin' }), home, install: () => assert.fail('installer executed'), run: () => assert.fail('project code executed') };
}
async function capture(call) { const before = console.log, lines = []; console.log = (...args) => lines.push(args.join(' ')); try { return { result: await call(), output: lines.join('\n') }; } finally { console.log = before; } }
test('help has no payload requirement or writes; flags and Node floor fail before import', async () => {
  const f = fixture(), options = { ...f, runtimeRoot: '/missing' };
  assert.equal((await capture(() => main(['--help'], options))).result, 0);
  assert.equal((await capture(() => main(['doctor', '--help'], options))).result, 0);
  for (const args of [['install'], ['doctor', '--host', 'other'], ['doctor', '--host', 'codex', '--check-server'], ['install', '--host', 'codex', '--check-server'], ['doctor', '--host', 'codex', '--dry-run'], ['install', '--host', 'codex', '--host', 'claude']]) await assert.rejects(main(args, options), /host|requires|unknown|duplicate/);
  await assert.rejects(main(['doctor', '--host', 'codex'], { ...options, nodeVersion: '22.19.9' }), /22.20/);
  requireSetupNode('22.20.0'); requireSetupNode('23.0.0');
  assert.deepEqual(fs.readdirSync(f.home), []);
});
test('Commander rejects ambiguous input before payload access and normalizes equals options', async () => {
  const f = fixture(), options = { ...f, runtimeRoot: '/missing' };
  for (const args of [
    ['install', '--host=codex', '--host', 'claude'],
    ['install', '--host', 'codex', '--dry-run', '--dry-run'],
    ['doctor', '--host', 'codex', '--project=x', '--project=y'],
    ['doctor', '--host', 'codex', '--check-server', '--check-server'],
    ['doctor', '--host', 'codex', 'unexpected'],
    ['install', '--host', 'codex', '--unknown'],
    ['doctor', '--host'],
    ['install', '--host', 'codex', '--project='],
    ['install', '--host', 'codex', '--project=-missing'],
  ]) await assert.rejects(main(args, options), /duplicate|unexpected|too many|unknown|required|requires|argument missing/);
  const help = await capture(() => main(['install', '--help'], options));
  assert.equal(help.result, 0); assert.match(help.output, /--host <host>/); assert.match(help.output, /--dry-run/);
  assert.deepEqual(fs.readdirSync(f.home), []);
  const dry = await capture(() => main(['install', '--host=codex', '--dry-run'], f));
  assert.equal(dry.result, 0); assert.match(dry.output, /Dry run: no files changed/);
  assert.deepEqual(fs.readdirSync(f.home), []);
});
test('scan/check forward exact arguments and exit status without loading installer', async () => {
  for (const [args, expected] of [[['scan', 'tests with spaces', '--json'], ['--scan', 'tests with spaces', '--json']], [['check', 'verify', '--input', 'x'], ['verify', '--input', 'x']]]) {
    const calls = [];
    assert.equal(await main(args, { spawnSync: (node, argv) => { calls.push(argv); return { status: 7 }; }, runtimeRoot: '/missing' }), 7);
    assert.deepEqual(calls[0].slice(1), expected);
  }
});
test('scan --help shows the e2e-skills scan usage without running the scanner', async () => {
  for (const args of [['scan', '--help'], ['scan', '-h'], ['scan', 'tests', '--help']]) {
    const help = await capture(() => main(args, { spawnSync: () => assert.fail('scanner executed'), runtimeRoot: '/missing' }));
    assert.equal(help.result, 0);
    assert.match(help.output, /^Usage: e2e-skills scan PATH /);
    assert.match(help.output, /--allow-incomplete/);
    assert.doesNotMatch(help.output, /e2e-skills-scan|--experimental-|--bounded-static/);
  }
});
test('release builder works without the setup CLI or its dependencies', () => {
  const standalone = path.join(temp, 'standalone-builder');
  for (const name of ['scripts/build-setup-runtime.mjs', 'src/setup-runtime-integrity.mjs']) {
    const target = path.join(standalone, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repo, 'packages/scanner', name), target);
  }
  const builder = pathToFileURL(path.join(standalone, 'scripts/build-setup-runtime.mjs')).href;
  const output = path.join(temp, 'standalone-runtime');
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval',
    `const { buildSetupRuntime } = await import(${JSON.stringify(builder)}); buildSetupRuntime(process.argv[1], process.argv[2]);`,
    repo, output], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(verifyRuntime(output), output);
});
test('payload content, missing, unexpected, empty directory and symlink tampering fail closed', () => {
  for (const mutation of ['content', 'missing', 'extra', 'empty', 'symlink']) {
    const copy = path.join(temp, 'tamper-' + mutation); fs.cpSync(runtime, copy, { recursive: true });
    const file = path.join(copy, 'scripts/dev/setup.mjs');
    if (mutation === 'content') fs.appendFileSync(file, '\nthrow Error("must not import")');
    if (mutation === 'missing') fs.unlinkSync(file);
    if (mutation === 'extra') fs.writeFileSync(path.join(copy, 'unexpected'), 'x');
    if (mutation === 'empty') fs.mkdirSync(path.join(copy, 'unexpected'));
    if (mutation === 'symlink') { fs.unlinkSync(file); fs.symlinkSync(path.join(runtime, 'scripts/dev/setup.mjs'), file); }
    assert.throws(() => verifyRuntime(copy), /integrity|symlink|unexpected/);
  }
  assert.equal(verifyRuntime(runtime), runtime);
  buildSetupRuntime(repo, runtime, { check: true });
});
for (const host of ['codex', 'claude']) {
  test(host + ' dry-run reuses installer with no writes; foreign collision blocks before children', async () => {
    const f = fixture();
    const dry = await capture(() => main(['install', '--host', host, '--dry-run'], f));
    assert.equal(dry.result, 0); assert.match(dry.output, /Dry run: no files changed/); assert.deepEqual(fs.readdirSync(f.home), []);
    const copies = [...dry.output.matchAll(/^Copy: (\S+) -> (\S+)$/gm)].map(match => match[2]);
    const skillRoots = host === 'claude' ? ['.agents/skills', '.claude/skills'] : ['.agents/skills'];
    assert.deepEqual(copies, skillRoots.flatMap(root => ['e2e-debugger', 'e2e-reviewer', 'playwright-test-generator'].map(name => root + '/' + name)).map(rel => path.join(f.home, rel)));
    assert.equal(dry.output.includes('/agents/e2e-'), false, 'no dedicated agent copies are planned');
    const foreign = path.join(f.home, '.agents/skills/e2e-reviewer'); fs.mkdirSync(foreign, { recursive: true }); fs.writeFileSync(path.join(foreign, 'SKILL.md'), '---\nname: e2e-reviewer\n---\nforeign');
    await assert.rejects(main(['install', '--host', host], f), /foreign or modified/);
    assert.equal(fs.readFileSync(path.join(foreign, 'SKILL.md'), 'utf8').includes('foreign'), true);
  });
  test(host + ' doctor default is read-only, reports missing requirements and unknown readiness', async () => {
    const f = fixture();
    const result = await capture(() => main(['doctor', '--host', host], { ...f, checkSetup: () => assert.fail('server spawned'), spawnSync: () => assert.fail('spawned') }));
    const report = JSON.parse(result.output);
    assert.equal(result.result, 1); assert.equal('agents' in report, false); assert.equal(report.session_tools, 'UNKNOWN'); assert.equal(report.approval, 'UNKNOWN'); assert.equal(report.browser, 'UNKNOWN'); assert.equal(report.server, 'NOT_CHECKED'); assert.ok(report.requirements.length); assert.ok(report.next_steps.length); assert.deepEqual(fs.readdirSync(f.home), []);
  });
}
test('doctor checks project config without executing it; explicit server check routes existing discovery only', async () => {
  const f = fixture(), project = path.join(f.home, 'project'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'playwright.config.cjs'), 'throw Error("must not execute")');
  const pkg = path.join(project, 'node_modules/playwright'); fs.mkdirSync(pkg, { recursive: true }); fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"playwright"}'); fs.writeFileSync(path.join(pkg, 'cli.js'), 'throw Error("must not execute")');
  let checked = 0;
  const hooks = { ...f, checkSetup: async (actual, host) => { checked++; assert.equal(actual, project); assert.equal(host, 'codex'); return { status: 'SERVER_VERIFIED', server: 'connected' }; } };
  await capture(() => main(['doctor', '--host', 'codex', '--project', project], hooks)); assert.equal(checked, 0);
  const { output } = await capture(() => main(['doctor', '--host', 'codex', '--project', project, '--check-server'], hooks));
  const report = JSON.parse(output); assert.equal(checked, 1); assert.equal(report.server, 'connected'); assert.equal(report.session_tools, 'UNKNOWN'); assert.equal(report.project.status, 'CONFIG_MISSING'); assert.equal(fs.existsSync(path.join(project, '.codex')), false);
});
test('pack allowlist includes payload, bin and retained public licensing', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'packages/scanner/package.json'), 'utf8'));
  assert.equal(pkg.bin['e2e-skills'], 'src/setup-cli.mjs'); assert.ok(pkg.files.includes('setup-runtime/'));
  for (const entry of ['install.sh', 'LICENSE', 'NOTICE', 'scripts/dev/vendor/smol-toml/LICENSE', 'skills/e2e-reviewer/scripts/scanner/src/cli.mjs']) assert.ok(fs.statSync(path.join(runtime, entry)).isFile());
});
test('builder preserves modes, refuses unrelated output and ancestor symlinks, checks stale sources', () => {
  const unrelated = path.join(temp, 'unrelated'); fs.mkdirSync(unrelated); fs.writeFileSync(path.join(unrelated, 'keep'), 'owned elsewhere');
  assert.throws(() => buildSetupRuntime(repo, unrelated), /inventory|ENOENT/); assert.equal(fs.readFileSync(path.join(unrelated, 'keep'), 'utf8'), 'owned elsewhere');
  const link = path.join(temp, 'linked'); fs.symlinkSync(unrelated, link);
  assert.throws(() => buildSetupRuntime(repo, path.join(link, 'child')), /symlinked output/);
  assert.equal(fs.statSync(path.join(runtime, 'install.sh')).mode & 0o777, fs.statSync(path.join(repo, 'install.sh')).mode & 0o777);
  const bad = path.join(temp, 'mode-tamper'); fs.cpSync(runtime, bad, { recursive: true }); fs.chmodSync(path.join(bad, 'install.sh'), 0o600); assert.throws(() => verifyRuntime(bad), /integrity/);
});
test('Claude projection is required; missing Codex shadow remains optional', async () => {
  const f = fixture();
  for (const name of ['e2e-debugger', 'e2e-reviewer', 'playwright-test-generator']) fs.cpSync(path.join(runtime, 'skills', name), path.join(f.home, '.agents/skills', name), { recursive: true });
  const claude = JSON.parse((await capture(() => main(['doctor', '--host', 'claude'], f))).output);
  assert.equal(claude.requirements.filter(entry => entry.path.includes('/.claude/skills/')).length, 3);
  const codex = JSON.parse((await capture(() => main(['doctor', '--host', 'codex'], f))).output);
  assert.equal(codex.requirements.filter(entry => entry.path.includes('/.codex/skills/')).length, 0);
});
test('doctor marks only host-required skill paths MISSING; a present shadow is still checked', async () => {
  const f = fixture(), codexHome = path.join(f.home, 'codex-home'), hooks = { ...f, cleanEnv: () => ({ HOME: f.home, CODEX_HOME: codexHome, PATH: '/usr/bin:/bin' }) };
  const statuses = (report, fragment) => [...new Set(report.skills.filter(entry => entry.path.includes(fragment)).map(entry => entry.status))];
  const claude = JSON.parse((await capture(() => main(['doctor', '--host', 'claude'], hooks))).output);
  assert.deepEqual(statuses(claude, '/.agents/skills/'), ['MISSING']); assert.deepEqual(statuses(claude, '/.claude/skills/'), ['MISSING']);
  assert.deepEqual(statuses(claude, '/.codex/skills/'), ['NOT_USED_BY_HOST']); assert.deepEqual(statuses(claude, '/codex-home/skills/'), ['NOT_USED_BY_HOST']);
  const codex = JSON.parse((await capture(() => main(['doctor', '--host', 'codex'], hooks))).output);
  assert.deepEqual(statuses(codex, '/.agents/skills/'), ['MISSING']); assert.equal(statuses(codex, '/.claude/skills/').length, 0);
  assert.deepEqual(statuses(codex, '/.codex/skills/'), ['ABSENT_OPTIONAL']); assert.deepEqual(statuses(codex, '/codex-home/skills/'), ['ABSENT_OPTIONAL']);
  for (const report of [claude, codex]) {
    assert.equal(report.requirements.some(entry => entry.path.includes('/.codex/skills/') || entry.path.includes('/codex-home/skills/')), false);
    assert.equal(report.skills.every(entry => entry.required === (entry.path.includes('/.agents/skills/') || entry.path.includes('/.claude/skills/'))), true);
  }
  const shadow = path.join(f.home, '.codex/skills/e2e-reviewer'); fs.mkdirSync(shadow, { recursive: true }); fs.writeFileSync(path.join(shadow, 'SKILL.md'), 'stale');
  for (const host of ['claude', 'codex']) {
    const report = JSON.parse((await capture(() => main(['doctor', '--host', host], hooks))).output);
    assert.deepEqual(report.requirements.filter(entry => entry.path === shadow), [{ path: shadow, status: 'FOREIGN_OR_MODIFIED' }]);
    await assert.rejects(main(['install', '--host', host, '--dry-run'], hooks), /foreign or modified/);
  }
});
test('symlinked ancestors of HOME are resolved; symlinked HOME and host destinations still fail closed', async () => {
  const real = path.join(temp, 'ancestor-real'), link = path.join(temp, 'ancestor-link'); fs.mkdirSync(path.join(real, 'home'), { recursive: true }); fs.symlinkSync(real, link);
  const home = path.join(link, 'home'), hooks = { ...fixture(), cleanEnv: () => ({ HOME: home, PATH: '/usr/bin:/bin' }) };
  for (const host of ['claude', 'codex']) {
    const dry = await capture(() => main(['install', '--host', host, '--dry-run'], hooks));
    assert.equal(dry.result, 0); assert.match(dry.output, /Dry run: no files changed/);
    const report = JSON.parse((await capture(() => main(['doctor', '--host', host], hooks))).output);
    assert.equal(report.skills.every(entry => entry.path.startsWith(path.join(real, 'home') + path.sep)), true);
  }
  assert.deepEqual(fs.readdirSync(path.join(real, 'home')), []);
  const outside = path.join(temp, 'ancestor-outside'); fs.mkdirSync(outside);
  for (const [host, folder] of [['claude', '.claude'], ['codex', '.agents']]) {
    const f = fixture(); fs.symlinkSync(outside, path.join(f.home, folder));
    await assert.rejects(main(['install', '--host', host, '--dry-run'], f), /refusing symlinked destination/);
  }
  const linkedHome = path.join(temp, 'linked-home'); fs.symlinkSync(path.join(real, 'home'), linkedHome);
  await assert.rejects(main(['install', '--host', 'claude', '--dry-run'], { ...fixture(), cleanEnv: () => ({ HOME: linkedHome, PATH: '/usr/bin:/bin' }) }), /refusing symlinked destination/);
  assert.deepEqual(fs.readdirSync(outside), []);
});
test('project official agent presence is reported without execution; config conflict guidance is specific', async () => {
  const f = fixture(), project = path.join(f.home, 'project'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'playwright.config.cjs'), 'throw Error("never execute")');
  const pkg = path.join(project, 'node_modules/playwright'); fs.mkdirSync(pkg, { recursive: true }); fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"playwright"}'); fs.writeFileSync(path.join(pkg, 'cli.js'), 'throw Error("never execute")');
  fs.mkdirSync(path.join(project, '.codex/agents'), { recursive: true }); fs.writeFileSync(path.join(project, '.codex/agents/playwright_test_planner.toml'), '# existing official output is not executed');
  fs.writeFileSync(path.join(project, '.codex/config.toml'), '[mcp_servers.playwright-test]\ncommand="foreign"\n');
  const report = JSON.parse((await capture(() => main(['doctor', '--host', 'codex', '--project', project], f))).output);
  assert.equal(report.project.status, 'CONFIG_CONFLICT');
  assert.equal(report.project_agents[0].status, 'PRESENT_UNVERIFIED');
  assert.equal(report.requirements.filter(entry => entry.component === 'official_agent').length, 2);
  assert.equal(report.next_steps.some(line => line.includes('Install the project')), false);
});
test('project agent directories and special files are unsafe requirements', async () => {
  const f = fixture(), project = path.join(f.home, 'project');
  const agents = path.join(project, '.codex/agents'); fs.mkdirSync(agents, { recursive: true });
  fs.mkdirSync(path.join(agents, 'playwright_test_planner.toml'));
  fs.symlinkSync(path.join(runtime, 'install.sh'), path.join(agents, 'playwright_test_generator.toml'));
  const report = JSON.parse((await capture(() => main(['doctor', '--host', 'codex', '--project', project], f))).output);
  assert.equal(report.project_agents[0].status, 'UNSAFE'); assert.equal(report.project_agents[1].status, 'UNSAFE');
  assert.equal(report.requirements.filter(entry => entry.component === 'official_agent').length, 3);
});
test('author payload excludes Python caches and other generated/private entries', () => {
  const source = path.join(temp, 'cache-source'); fs.cpSync(runtime, source, { recursive: true });
  for (const name of ['__pycache__/module.cpython-314.pyc', '.cache/state', 'node_modules/private/index.js', 'test-results/result.json', 'playwright-report/index.html', '.npmrc', 'private.local.md', '.DS_Store']) {
    const target = path.join(source, 'skills/e2e-reviewer/scripts', name); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, 'generated private fixture');
  }
  const output = path.join(temp, 'cache-output'); buildSetupRuntime(source, output);
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'inventory.json'), 'utf8'));
  for (const name of ['__pycache__/module.cpython-314.pyc', '.cache/state', 'node_modules/private/index.js', 'test-results/result.json', 'playwright-report/index.html', '.npmrc', 'private.local.md', '.DS_Store']) assert.equal(Object.hasOwn(manifest.files, 'skills/e2e-reviewer/scripts/' + name), false);
  verifyRuntime(output);
});
test('doctor ends with a plain summary on stderr and never sends a differing copy to the installer that refuses it', async () => {
  const f = fixture(), stderr = [], before = console.error;
  const run = async args => { console.error = (...args) => stderr.push(args.join(' ')); try { return await capture(() => main(args, f)); } finally { console.error = before; } };
  const fresh = await run(['doctor', '--host', 'claude']);
  const freshReport = JSON.parse(fresh.output);
  assert.equal(fresh.result, 1);
  assert.match(stderr.join('\n'), /e2e-skills doctor \(Claude Code\): 6 item\(s\) need attention \(exit 1\)/);
  assert.match(stderr.join('\n'), /e2e-reviewer: not installed: ~\/\.agents\/skills\/e2e-reviewer, ~\/\.claude\/skills\/e2e-reviewer/);
  assert.match(freshReport.next_steps[0], /^Run npx --yes --package=@voidmatcha\/e2e-skills-scanner@\S+ e2e-skills install --host claude to set up what is missing/);
  const foreign = path.join(f.home, '.agents/skills/e2e-reviewer'); fs.mkdirSync(foreign, { recursive: true });
  fs.writeFileSync(path.join(foreign, 'SKILL.md'), '---\nname: e2e-reviewer\nmetadata:\n  version: "0.0.1"\n---\nolder');
  stderr.length = 0;
  const differing = await run(['doctor', '--host', 'claude']);
  const report = JSON.parse(differing.output), entry = report.skills.find(skill => skill.path === foreign);
  assert.equal(entry.status, 'FOREIGN_OR_MODIFIED'); assert.equal(entry.installed_version, '0.0.1'); assert.match(entry.bundled_version, /^\d+\.\d+\.\d+$/);
  assert.match(report.next_steps[0], /1 skill copy differs from the \d+\.\d+\.\d+ skills in this package .*installed: 0\.0\.1.*never overwrites them/);
  assert.equal(report.next_steps.some(step => /^Run npx --yes --package=@voidmatcha\/e2e-skills-scanner@\S+ e2e-skills install|until it is installed with/.test(step)), false, 'no step sends the user to an install that refuses');
  assert.match(stderr.join('\n'), /e2e-reviewer: differs from this package \(installed 0\.0\.1, bundled \d+\.\d+\.\d+; still loads\): ~\/\.agents\/skills\/e2e-reviewer; not installed: ~\/\.claude\/skills\/e2e-reviewer/);
  assert.match(stderr.join('\n'), /Doctor reads files only/);
  await assert.rejects(main(['install', '--host', 'claude'], f), /foreign or modified \(installed 0\.0\.1, this package bundles \d+\.\d+\.\d+\); install never overwrites it\. Keep it as it is, or move that directory away/);
  assert.equal(fs.readFileSync(path.join(foreign, 'SKILL.md'), 'utf8').endsWith('older'), true);
});
const bundledVersion = name => /^\s+version:\s*"?([^"\s]+)/m.exec(fs.readFileSync(path.join(runtime, 'skills', name, 'SKILL.md'), 'utf8'))[1];
const ALL_SKILLS = ['e2e-debugger', 'e2e-reviewer', 'playwright-test-generator'];
// A Claude Code plugin install in the shape doctor reads; `version` null means each skill's bundled version.
function pluginInstall(f, names, version = null, key = 'e2e-skills@market') {
  const install = path.join(f.home, `.claude/plugins/cache/market/e2e-skills/${version ?? 'bundled'}`);
  for (const name of names) {
    fs.mkdirSync(path.join(install, 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(install, 'skills', name, 'SKILL.md'), `---\nname: ${name}\nmetadata:\n  version: "${version ?? bundledVersion(name)}"\n---\nbody`);
  }
  fs.mkdirSync(path.join(f.home, '.claude/plugins'), { recursive: true });
  fs.writeFileSync(path.join(f.home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { [key]: [{ scope: 'user', installPath: install }], 'other@market': [{ scope: 'user', installPath: install }] } }));
  return install;
}
async function doctorRun(f, args) {
  const stderr = [], before = console.error;
  console.error = (...a) => stderr.push(a.join(' '));
  try { const out = await capture(() => main(args, f)); return { result: out.result, report: JSON.parse(out.output), stderr: stderr.join('\n') }; } finally { console.error = before; }
}
test('doctor reads a current Claude Code plugin install as installed and does not send the user to a second install', async () => {
  const f = fixture(), install = pluginInstall(f, ALL_SKILLS);
  const plugin = await doctorRun(f, ['doctor', '--host', 'claude']), report = plugin.report;
  assert.equal(plugin.result, 0);
  assert.deepEqual(report.requirements, []);
  // The user-level paths stay MISSING in the JSON; the plugin copies are listed beside them.
  assert.equal(report.skills.filter(entry => entry.required).every(entry => entry.status === 'MISSING'), true);
  assert.deepEqual(report.plugin_skills.map(entry => entry.name), ALL_SKILLS);
  assert.match(report.next_steps[0], /^The e2e-skills Claude Code plugin \(\d+\.\d+\.\d+\) already provides e2e-debugger, e2e-reviewer, playwright-test-generator, .*Do not also run e2e-skills install/);
  assert.equal(report.next_steps.some(step => /^Run npx --yes --package=@voidmatcha\/e2e-skills-scanner@\S+ e2e-skills install|until it is installed with/.test(step)), false);
  assert.match(plugin.stderr, /nothing missing in the files doctor can read \(exit 0\)/);
  assert.match(plugin.stderr, /e2e-reviewer: provided by the Claude Code plugin \(\d+\.\d+\.\d+\): ~\/\.claude\/plugins\/cache\/market\/e2e-skills\/bundled\/skills\/e2e-reviewer/);
  // Codex does not record which plugin copy is active, so nothing changes there.
  const codex = (await doctorRun(f, ['doctor', '--host', 'codex'])).report;
  assert.equal(codex.plugin_skills, undefined);
  assert.equal(codex.requirements.length, 3);
  // A plugin that lacks one skill: the missing item is that skill, and the advice is to update the plugin, not to install.
  fs.rmSync(path.join(install, 'skills/e2e-reviewer'), { recursive: true });
  const partial = await doctorRun(f, ['doctor', '--host', 'claude']);
  assert.equal(partial.result, 1);
  assert.equal(partial.report.requirements.length, 2);
  const steps = partial.report.next_steps.join('\n');
  assert.match(steps, /already provides e2e-debugger, playwright-test-generator,/);
  assert.doesNotMatch(steps.split('\n')[0], /e2e-reviewer/);
  assert.match(steps, /The plugin does not provide e2e-reviewer; it is probably an older plugin release\. Update the e2e-skills plugin/);
  assert.doesNotMatch(steps, /What is still missing is project setup|^Run npx --yes --package=@voidmatcha\/e2e-skills-scanner@\S+ e2e-skills install|until it is installed with/m);
});
test('doctor treats a plugin version that differs from the bundled one like a differing copy', async () => {
  const f = fixture(); pluginInstall(f, ALL_SKILLS, '1.2.3');
  const old = await doctorRun(f, ['doctor', '--host', 'claude']);
  assert.equal(old.result, 1);
  assert.equal(old.report.requirements.filter(entry => entry.status === 'PLUGIN_VERSION_DIFFERS').length, 3);
  assert.deepEqual(old.report.requirements[0].installed_version, '1.2.3');
  assert.match(old.report.next_steps.join('\n'), /The plugin copy of e2e-debugger, e2e-reviewer, playwright-test-generator is 1\.2\.3, but this package bundles .*Update the e2e-skills plugin/);
  assert.match(old.stderr, /3 item\(s\) need attention \(exit 1\)/);
  assert.match(old.stderr, /e2e-reviewer: provided by the Claude Code plugin \(1\.2\.3, this package bundles \d+\.\d+\.\d+; update the plugin\)/);
});
test('doctor ignores a plugin that settings.json disables', async () => {
  const f = fixture(); pluginInstall(f, ALL_SKILLS);
  fs.writeFileSync(path.join(f.home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'e2e-skills@market': false } }));
  const off = await doctorRun(f, ['doctor', '--host', 'claude']);
  assert.equal(off.result, 1);
  assert.equal(off.report.plugin_skills, undefined);
  assert.equal(off.report.requirements.length, 6);
  // Re-enabled by the project's local settings.
  const project = path.join(f.home, 'proj'); fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude/settings.local.json'), JSON.stringify({ enabledPlugins: { 'e2e-skills@market': true } }));
  assert.equal((await doctorRun(f, ['doctor', '--host', 'claude', '--project', project])).report.plugin_skills.length, 3);
  // Enabled by default when settings do not mention the plugin.
  fs.writeFileSync(path.join(f.home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'other@market': false } }));
  assert.equal((await doctorRun(f, ['doctor', '--host', 'claude'])).result, 0);
});
test('doctor tells a plugin user to remove a stale user-level copy, not to install again', async () => {
  const f = fixture(); pluginInstall(f, ALL_SKILLS);
  for (const base of ['.agents/skills', '.claude/skills']) {
    const dir = path.join(f.home, base, 'e2e-reviewer'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: e2e-reviewer\nmetadata:\n  version: "3.4.0"\n---\nold');
  }
  const run = await doctorRun(f, ['doctor', '--host', 'claude']), steps = run.report.next_steps.join('\n');
  assert.equal(run.result, 1);
  assert.match(steps, /already provides e2e-debugger, playwright-test-generator,/);
  assert.doesNotMatch(steps.split('\n')[0], /e2e-reviewer/);
  assert.match(steps, /Claude Code loads e2e-reviewer from the plugin and also from the user-level copy at .*Remove the user-level copy yourself.*do not run e2e-skills install/);
  assert.doesNotMatch(steps, /move its directory away first, then run/);
  assert.doesNotMatch(run.stderr, /e2e-reviewer: .*not installed/);
  assert.match(run.stderr, /e2e-reviewer: differs from this package \(installed 3\.4\.0, .*; also provided by the Claude Code plugin/);
});
test('doctor treats a current Claude-only copy (the README skills command) as complete for Claude Code', async () => {
  const f = fixture(), stderr = [], before = console.error;
  const run = async args => { console.error = (...args) => stderr.push(args.join(' ')); try { return await capture(() => main(args, f)); } finally { console.error = before; } };
  for (const name of ['e2e-debugger', 'e2e-reviewer', 'playwright-test-generator']) fs.cpSync(path.join(runtime, 'skills', name), path.join(f.home, '.claude/skills', name), { recursive: true });
  const claude = await run(['doctor', '--host', 'claude']), report = JSON.parse(claude.output);
  assert.equal(claude.result, 0);
  assert.deepEqual(report.requirements, []);
  // The JSON still reports the canonical path as MISSING and says which copy covers it.
  const canonical = report.skills.filter(entry => entry.path.includes('/.agents/skills/'));
  assert.equal(canonical.every(entry => entry.status === 'MISSING' && entry.satisfied_by.includes('/.claude/skills/')), true);
  assert.equal(report.next_steps.some(step => /^Run npx --yes --package=@voidmatcha\/e2e-skills-scanner@\S+ e2e-skills install|until it is installed with/.test(step)), false);
  assert.match(stderr.join('\n'), /nothing missing in the files doctor can read \(exit 0\)/);
  assert.match(stderr.join('\n'), /e2e-reviewer: matches this package: ~\/\.claude\/skills\/e2e-reviewer \(nothing in ~\/\.agents\/skills, which only Codex reads/);
  // Codex reads only the canonical store, so the same copies do not satisfy it.
  assert.equal(JSON.parse((await run(['doctor', '--host', 'codex'])).output).requirements.length, 3);
  // A differing Claude copy still covers the canonical path; only the copy itself is reported.
  fs.writeFileSync(path.join(f.home, '.claude/skills/e2e-reviewer/SKILL.md'), 'changed');
  assert.deepEqual(JSON.parse((await run(['doctor', '--host', 'claude'])).output).requirements.map(entry => entry.path),
    [path.join(f.home, '.claude/skills/e2e-reviewer')]);
});
test('doctor after an upgrade from 3.9.0 reports the older Claude copies as outdated, not the canonical path as missing', async () => {
  const f = fixture(), stderr = [], before = console.error;
  const run = async args => { console.error = (...args) => stderr.push(args.join(' ')); try { return await capture(() => main(args, f)); } finally { console.error = before; } };
  for (const name of ['e2e-debugger', 'e2e-reviewer', 'playwright-test-generator']) {
    const target = path.join(f.home, '.claude/skills', name);
    fs.cpSync(path.join(runtime, 'skills', name), target, { recursive: true });
    const skill = path.join(target, 'SKILL.md'), text = fs.readFileSync(skill, 'utf8');
    assert.match(text, /version: "\d+\.\d+\.\d+"/);
    fs.writeFileSync(skill, text.replace(/version: "\d+\.\d+\.\d+"/, 'version: "3.9.0"'));
  }
  const claude = await run(['doctor', '--host', 'claude']), report = JSON.parse(claude.output), summary = stderr.join('\n');
  assert.equal(claude.result, 1);
  assert.deepEqual(report.requirements.map(entry => [path.relative(f.home, entry.path), entry.status]).sort(), [
    ['.claude/skills/e2e-debugger', 'FOREIGN_OR_MODIFIED'], ['.claude/skills/e2e-reviewer', 'FOREIGN_OR_MODIFIED'],
    ['.claude/skills/playwright-test-generator', 'FOREIGN_OR_MODIFIED']]);
  assert.equal(report.skills.filter(entry => entry.path.includes('/.agents/skills/')).every(entry => entry.satisfied_by?.includes('/.claude/skills/')), true);
  assert.equal(report.next_steps.some(step => /is MISSING|until it is installed with/.test(step)), false);
  assert.match(report.next_steps[0], /3 skill copies differ .*installed: 3\.9\.0.*To update, rerun the skills command you installed them with \(for example npx --yes skills@1\.5\.21 add voidmatcha\/e2e-skills#v\d+\.\d+\.\d+ --skill '\*' -g -a claude-code\)/);
  assert.doesNotMatch(summary, /not installed: ~\/\.agents/);
  assert.match(summary, /e2e-reviewer: differs from this package \(installed 3\.9\.0, bundled \d+\.\d+\.\d+; still loads\): ~\/\.claude\/skills\/e2e-reviewer \(nothing in ~\/\.agents\/skills/);
});
test('doctor names a missing --project plainly and orders the project dependencies before the install step', async () => {
  const f = fixture();
  await assert.rejects(main(['doctor', '--host', 'claude', '--project', path.join(f.home, 'nope')], f), /^Error: Project path not found: ".*nope"\. Pass an existing project directory with --project\.$/);
  const project = path.join(f.home, 'app'); fs.mkdirSync(project);
  const report = JSON.parse((await capture(() => main(['doctor', '--host', 'claude', '--project', project], f))).output);
  assert.equal(report.project.status, 'DEPENDENCIES_MISSING');
  const deps = report.next_steps.findIndex(step => step.startsWith("Install the project's Playwright dependencies"));
  const install = report.next_steps.findIndex(step => /^Run npx --yes --package=@voidmatcha\/e2e-skills-scanner@\S+ e2e-skills install --host claude --project /.test(step));
  assert.ok(deps === 0 && install > deps, report.next_steps.join('\n'));
});
test('doctor summary shortens the home directory in every line except inside a quoted command', async () => {
  const f = fixture(), stderr = [], before = console.error;
  const project = path.join(f.home, 'work', 'app'); fs.mkdirSync(project, { recursive: true });
  console.error = (...args) => stderr.push(args.join(' '));
  try { await capture(() => main(['doctor', '--host', 'claude', '--project', project], f)); } finally { console.error = before; }
  const text = stderr.join('\n');
  assert.match(text, /e2e-reviewer is MISSING at ~\/\.agents\/skills\/e2e-reviewer/);
  assert.doesNotMatch(text, new RegExp(f.home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?!/work/app")'));
  assert.ok(text.includes(`e2e-skills install --host claude --project "${project}"`), 'the copyable command keeps the full path');
});
test('--version prints the package version without loading the setup payload', async () => {
  for (const flag of ['--version', '-V']) {
    const shown = await capture(() => main([flag], { runtimeRoot: '/missing' }));
    assert.equal(shown.result, 0);
    assert.equal(shown.output, JSON.parse(fs.readFileSync(path.join(repo, 'packages/scanner/package.json'), 'utf8')).version);
  }
});
