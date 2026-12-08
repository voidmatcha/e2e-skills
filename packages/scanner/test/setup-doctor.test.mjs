// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { doctor } from '../src/setup-cli.mjs';
import * as setup from '../../../scripts/dev/setup.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-doctor-')));
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }));
let sequence = 0;
function fixture() { const home = path.join(temp, `home-${sequence++}`); fs.mkdirSync(home); return { home }; }

test('doctor discovers Codex user registered roles and MCP without claiming session readiness', async () => {
  const f = fixture(), project = path.join(f.home, 'project'), user = path.join(f.home, '.codex');
  fs.mkdirSync(project); fs.mkdirSync(path.join(user, 'agents'), { recursive: true });
  for (const role of ['planner', 'generator', 'healer']) fs.writeFileSync(path.join(user, 'agents', `custom-${role}.toml`), `name = "playwright-test-${role}"\ndescription = "official role"\ndeveloper_instructions = "inspect"\n`);
  fs.writeFileSync(path.join(user, 'config.toml'), '[mcp_servers.playwright-test]\ncommand = "must-not-execute"\nargs = ["sensitive-value-not-in-report"]\n');
  const report = await doctor(repo, setup, { host: 'codex', project }, { HOME: f.home }, () => assert.fail('server executed'));
  const output = JSON.stringify(report);
  assert.equal(report.project_agents.every(entry => entry.status === 'MISSING'), true);
  assert.equal(report.official_agents.every(entry => entry.status === 'PRESENT_UNVERIFIED' && entry.candidates[0].scope === 'user'), true);
  assert.equal(report.requirements.some(entry => entry.component === 'official_agent'), false);
  assert.equal(report.mcp_configuration.find(entry => entry.scope === 'user').status, 'CONFIGURED_UNVERIFIED');
  assert.equal(report.mcp_configuration.find(entry => entry.scope === 'project').status, 'ABSENT');
  assert.equal(report.runtime_resolution, 'UNKNOWN'); assert.equal(report.readiness, 'UNKNOWN'); assert.equal(report.session_tools, 'UNKNOWN'); assert.equal(report.approval, 'UNKNOWN');
  assert.equal(output.includes('sensitive-value-not-in-report'), false);
  assert.equal(fs.existsSync(path.join(project, '.codex')), false);
});
test('doctor resolves registered config_file paths and reports broken or unsafe registrations', async () => {
  const f = fixture(), project = path.join(f.home, 'project'), user = path.join(f.home, '.codex');
  fs.mkdirSync(project); fs.mkdirSync(path.join(user, 'roles'), { recursive: true });
  fs.writeFileSync(path.join(user, 'roles/generator.toml'), 'developer_instructions = "registered role"');
  fs.symlinkSync(path.join(user, 'roles/generator.toml'), path.join(user, 'roles/healer.toml'));
  fs.writeFileSync(path.join(user, 'config.toml'), '[agents.playwright_test_generator]\nconfig_file="roles/generator.toml"\n[agents.playwright_test_planner]\nconfig_file="roles/missing.toml"\n[agents.playwright_test_healer]\nconfig_file="roles/healer.toml"\n');
  const report = await doctor(repo, setup, { host: 'codex', project }, { HOME: f.home }, () => assert.fail('server executed'));
  const byRole = Object.fromEntries(report.official_agents.map(entry => [entry.role, entry]));
  assert.equal(byRole.generator.status, 'PRESENT_UNVERIFIED');
  assert.equal(byRole.generator.candidates[0].path, path.join(user, 'roles/generator.toml'));
  assert.equal(byRole.planner.candidates[0].status, 'MISSING'); assert.equal(byRole.healer.candidates[0].status, 'UNSAFE');
  assert.equal(report.requirements.filter(entry => entry.component === 'official_agent').length, 2);
});
test('doctor preserves project and user scope evidence for Claude and never exposes config values', async () => {
  const f = fixture(), project = path.join(f.home, 'project');
  for (const directory of [path.join(project, '.claude/agents'), path.join(f.home, '.claude/agents')]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(project, '.claude/agents/playwright-test-generator.md'), '---\nname: playwright-test-generator\n---\nrole');
  fs.writeFileSync(path.join(f.home, '.claude/agents/renamed.md'), '---\nname: playwright-test-generator\n---\nrole');
  fs.writeFileSync(path.join(project, '.mcp.json'), '{"mcpServers":{"playwright-test":{"enabled":false,"command":"do-not-execute"}}}');
  fs.writeFileSync(path.join(f.home, '.claude.json'), '{"mcpServers":{"playwright-test":{"command":"private-command"}}}');
  const report = await doctor(repo, setup, { host: 'claude', project }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.deepEqual(report.official_agents.find(entry => entry.role === 'generator').candidates.map(entry => entry.scope), ['project', 'user']);
  assert.equal(report.mcp_configuration.find(entry => entry.scope === 'project').status, 'DISABLED');
  assert.equal(report.mcp_configuration.find(entry => entry.scope === 'user').status, 'CONFIGURED_UNVERIFIED');
  assert.equal(JSON.stringify(report).includes('private-command'), false);
});
test('disk inspection keeps malformed configs and unsafe agent directories explicit', async () => {
  const f = fixture(), project = path.join(f.home, 'project'), user = path.join(f.home, '.codex');
  fs.mkdirSync(project); fs.mkdirSync(user);
  fs.writeFileSync(path.join(user, 'config.toml'), '[broken');
  fs.symlinkSync(project, path.join(user, 'agents'));
  const report = await doctor(repo, setup, { host: 'codex', project }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(report.mcp_configuration.find(entry => entry.scope === 'user').status, 'INVALID');
  assert.deepEqual(report.registration_errors, [{ scope: 'user', path: path.join(user, 'agents'), status: 'UNSAFE_OR_UNREADABLE' }]);
  assert.equal(report.official_agents.every(entry => entry.status === 'MISSING'), true);
  assert.equal(report.readiness, 'UNKNOWN');
});
test('only explicit check-server uses discovery and never upgrades session readiness', async () => {
  const f = fixture(), project = path.join(f.home, 'project'); fs.mkdirSync(project);
  let calls = 0;
  const discover = async () => { calls++; return { status: 'SERVER_VERIFIED', server: 'connected' }; };
  await doctor(repo, setup, { host: 'codex', project }, { HOME: f.home }, discover);
  assert.equal(calls, 0);
  const report = await doctor(repo, setup, { host: 'codex', project, checkServer: true }, { HOME: f.home }, discover);
  assert.equal(calls, 1); assert.equal(report.server, 'connected');
  for (const key of ['readiness', 'runtime_resolution', 'session_tools', 'approval', 'browser']) assert.equal(report[key], 'UNKNOWN');
});
test('Claude custom config directory owns the user MCP config instead of the default HOME file', async () => {
  const f = fixture(), project = path.join(f.home, 'project'), custom = path.join(f.home, 'custom-claude');
  fs.mkdirSync(project); fs.mkdirSync(custom);
  const target = path.join(custom, '.claude.json'), defaultPath = path.join(f.home, '.claude.json');
  const inspect = () => doctor(repo, setup, { host: 'claude', project }, { HOME: f.home, CLAUDE_CONFIG_DIR: custom }, () => assert.fail('server executed'));
  fs.writeFileSync(target, '{"mcpServers":{"playwright-test":{"command":"custom-server"}}}');
  fs.writeFileSync(defaultPath, '{"mcpServers":{"playwright-test":{"enabled":false}}}');
  let report = await inspect();
  assert.deepEqual(report.mcp_configuration.find(entry => entry.scope === 'user'), { scope: 'user', path: target, status: 'CONFIGURED_UNVERIFIED', server: 'playwright-test' });
  fs.writeFileSync(target, '{"mcpServers":{"playwright-test":{"enabled":false}}}');
  fs.writeFileSync(defaultPath, '{"mcpServers":{"playwright-test":{"command":"default-server"}}}');
  report = await inspect();
  assert.equal(report.mcp_configuration.find(entry => entry.scope === 'user').status, 'DISABLED');
  assert.equal(report.readiness, 'UNKNOWN'); assert.equal(report.session_tools, 'UNKNOWN');
});
function skillCopy(directory, version, extra = '') {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'SKILL.md'), `---\nname: ${path.basename(directory)}\ndescription: d\nmetadata:\n  author: a\n  version: "${version}"\n---\nbody${extra}\n`);
}
function snapshot(root) {
  const out = [];
  (function walk(directory) { for (const name of fs.readdirSync(directory).sort()) { const target = path.join(directory, name); out.push(target); if (fs.lstatSync(target).isDirectory()) walk(target); } })(root);
  return out;
}
test('doctor warns, without changing any file, when a Claude plugin copy and a user copy differ', async () => {
  const f = fixture(), plugin = path.join(f.home, '.claude/plugins/cache/voidmatcha/e2e-skills/3.4.1');
  skillCopy(path.join(plugin, 'skills/e2e-reviewer'), '3.4.1');
  skillCopy(path.join(f.home, '.claude/skills/e2e-reviewer'), '3.3.0');
  fs.writeFileSync(path.join(f.home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'e2e-skills@voidmatcha': [{ scope: 'user', installPath: plugin, version: '3.4.1' }] } }));
  const before = snapshot(f.home);
  const report = await doctor(repo, setup, { host: 'claude' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.deepEqual(snapshot(f.home), before);
  const warning = report.warnings.find(entry => entry.skill === 'e2e-reviewer');
  assert.equal(warning.kind, 'DUPLICATE_SKILL_COPIES');
  assert.deepEqual(warning.copies, [
    { path: path.join(f.home, '.claude/skills/e2e-reviewer'), version: '3.3.0' },
    { path: path.join(plugin, 'skills/e2e-reviewer'), version: '3.4.1' }]);
  for (const text of [path.join(f.home, '.claude/skills/e2e-reviewer'), '3.3.0', path.join(plugin, 'skills/e2e-reviewer'), '3.4.1', 'scripts/dev/reinstall-skills.sh'])
    assert.equal(warning.message.includes(text), true, text);
  assert.equal(report.warnings.length, 1);
  // The warning changes no files; the plugin's old version is a requirement of its own (update the plugin).
  assert.deepEqual(report.requirements.filter(entry => JSON.stringify(entry).includes('3.4.1')).map(entry => [entry.component, entry.status, entry.installed_version]), [['plugin_skill', 'PLUGIN_VERSION_DIFFERS', '3.4.1']]);
});
test('doctor duplicate warnings: identical copies, symlinked projections and inactive plugin caches stay quiet', async () => {
  const f = fixture(), plugin = path.join(f.home, '.claude/plugins/cache/voidmatcha/e2e-skills/3.4.1');
  skillCopy(path.join(plugin, 'skills/e2e-reviewer'), '3.4.1');
  skillCopy(path.join(f.home, '.claude/skills/e2e-reviewer'), '3.4.1');
  skillCopy(path.join(f.home, '.agents/skills/playwright-test-generator'), '3.3.0');
  fs.symlinkSync(path.join(f.home, '.agents/skills/playwright-test-generator'), path.join(f.home, '.claude/skills/playwright-test-generator'));
  // No installed_plugins.json entry: the cached plugin is not loaded.
  skillCopy(path.join(f.home, '.claude/plugins/cache/voidmatcha/e2e-skills/3.0.0/skills/playwright-test-generator'), '3.0.0');
  let report = await doctor(repo, setup, { host: 'claude' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.deepEqual(report.warnings, []);
  fs.writeFileSync(path.join(f.home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'e2e-skills@voidmatcha': [{ scope: 'user', installPath: plugin, version: '3.4.1' }] } }));
  report = await doctor(repo, setup, { host: 'claude' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.deepEqual(report.warnings, []);
  // Same version, different contents still warns.
  fs.appendFileSync(path.join(plugin, 'skills/e2e-reviewer/SKILL.md'), 'edited\n');
  report = await doctor(repo, setup, { host: 'claude' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.deepEqual(report.warnings.map(entry => entry.skill), ['e2e-reviewer']);
});
test('doctor warns about a stale Codex legacy copy that shadows the canonical store', async () => {
  const f = fixture();
  skillCopy(path.join(f.home, '.agents/skills/playwright-test-generator'), '3.4.1');
  skillCopy(path.join(f.home, '.codex/skills/playwright-test-generator'), '2.0.1');
  const before = snapshot(f.home);
  const report = await doctor(repo, setup, { host: 'codex' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.deepEqual(snapshot(f.home), before);
  assert.deepEqual(report.warnings.map(entry => [entry.skill, entry.copies.map(copy => copy.version)]), [['playwright-test-generator', ['3.4.1', '2.0.1']]]);
});
test('doctor excludes disabled Codex plugins and historical cache versions from loaded duplicates', async () => {
  const f = fixture(), user = path.join(f.home, 'custom-codex');
  skillCopy(path.join(f.home, '.agents/skills/e2e-reviewer'), '3.5.0');
  for (const version of ['3.3.0', '3.4.1'])
    skillCopy(path.join(user, 'plugins/cache/voidmatcha/e2e-skills', version, 'skills/e2e-reviewer'), version);
  fs.writeFileSync(path.join(user, 'config.toml'), '[plugins."e2e-skills@voidmatcha"]\nenabled = false # retained cache\n');
  const before = snapshotFiles(f.home);
  const report = await doctor(repo, setup, { host: 'codex' }, { HOME: f.home, CODEX_HOME: user }, () => assert.fail('server executed'));
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(snapshotFiles(f.home), before);
});
test('doctor reports enabled Codex cache versions as unverified rather than loaded duplicates', async () => {
  const f = fixture(), user = path.join(f.home, '.codex');
  skillCopy(path.join(f.home, '.agents/skills/e2e-reviewer'), '3.5.0');
  for (const version of ['3.3.0', '3.4.1', '3.5.0'])
    skillCopy(path.join(user, 'plugins/cache/voidmatcha/e2e-skills', version, 'skills/e2e-reviewer'), version);
  fs.writeFileSync(path.join(user, 'config.toml'), '[plugins."e2e-skills@voidmatcha"]\nenabled = true\n');
  const before = snapshotFiles(f.home);
  const report = await doctor(repo, setup, { host: 'codex' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(report.warnings.some(entry => entry.kind === 'DUPLICATE_SKILL_COPIES'), false);
  const warning = report.warnings.find(entry => entry.kind === 'PLUGIN_CACHE_UNVERIFIED');
  assert.ok(warning);
  assert.equal(warning.plugin, 'e2e-skills@voidmatcha');
  assert.equal(warning.status, 'UNKNOWN');
  assert.match(warning.message, /active version and loading are unverified/);
  assert.equal(report.warnings.length, 1);
  assert.equal(report.runtime_resolution, 'UNKNOWN');
  assert.deepEqual(snapshotFiles(f.home), before);
});
test('doctor keeps invalid Codex plugin configuration uncertain and does not interpret nested enabled flags', async () => {
  const f = fixture(), user = path.join(f.home, '.codex');
  skillCopy(path.join(f.home, '.agents/skills/e2e-reviewer'), '3.5.0');
  skillCopy(path.join(user, 'plugins/cache/voidmatcha/e2e-skills/3.4.1/skills/e2e-reviewer'), '3.4.1');
  for (const config of [
    '[plugins."e2e-skills@voidmatcha"]\nenabled = false\nenabled = true\n',
    '[plugins."e2e-skills@voidmatcha".mcp_servers.docs]\nenabled = false\n',
  ]) {
    fs.writeFileSync(path.join(user, 'config.toml'), config);
    const report = await doctor(repo, setup, { host: 'codex' }, { HOME: f.home }, () => assert.fail('server executed'));
    assert.equal(report.warnings.some(entry => entry.kind === 'DUPLICATE_SKILL_COPIES'), false);
    assert.ok(report.warnings.some(entry => entry.kind === 'PLUGIN_CACHE_UNVERIFIED' && entry.status === 'UNKNOWN'));
  }
});
test('doctor never follows a project skill symlink and bounds what it reads from skill copies', async () => {
  const f = fixture(), project = path.join(f.home, 'project'), secret = path.join(f.home, 'secret');
  fs.mkdirSync(path.join(project, '.claude/skills'), { recursive: true });
  fs.mkdirSync(secret); fs.writeFileSync(path.join(secret, 'SKILL.md'), '---\nmetadata:\n  version: "9.9.9"\n---\ncredential\n');
  fs.symlinkSync(secret, path.join(project, '.claude/skills/e2e-reviewer'));
  skillCopy(path.join(f.home, '.claude/skills/e2e-reviewer'), '3.4.1');
  let report = await doctor(repo, setup, { host: 'claude', project }, { HOME: f.home }, () => assert.fail('server executed'));
  const skipped = report.warnings.find(entry => entry.kind === 'SKILL_COPY_NOT_INSPECTED');
  assert.equal(skipped.path, path.join(project, '.claude/skills/e2e-reviewer'));
  assert.match(skipped.message, /symlink, not inspected/);
  assert.equal(JSON.stringify(report).includes('9.9.9'), false);
  assert.equal(report.warnings.some(entry => entry.kind === 'DUPLICATE_SKILL_COPIES'), false);
  // A FIFO SKILL.md and an oversized file are refused without hanging.
  fs.unlinkSync(path.join(project, '.claude/skills/e2e-reviewer'));
  const fifo = path.join(project, '.claude/skills/e2e-reviewer');
  fs.mkdirSync(fifo);
  spawnSync('mkfifo', [path.join(fifo, 'SKILL.md')]);
  fs.writeFileSync(path.join(fifo, 'large.bin'), Buffer.alloc(6 * 1024 * 1024));
  const started = Date.now();
  report = await doctor(repo, setup, { host: 'claude', project }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.ok(Date.now() - started < 10_000);
  const duplicate = report.warnings.find(entry => entry.kind === 'DUPLICATE_SKILL_COPIES');
  assert.deepEqual(duplicate.copies, [{ path: path.join(f.home, '.claude/skills/e2e-reviewer'), version: '3.4.1' }, { path: fifo, version: null }]);
});
function snapshotFiles(root) {
  const out = {};
  const walk = directory => { for (const name of fs.readdirSync(directory).sort()) { const target = path.join(directory, name), stat = fs.lstatSync(target); if (stat.isDirectory()) walk(target); else out[target] = [stat.size, fs.readFileSync(target, 'utf8')]; } };
  walk(root);
  return out;
}
test('doctor reports the monorepo config owner and optional lint without loading or writing project files', async () => {
  const f = fixture(), project = path.join(f.home, 'repo'), app = path.join(project, 'apps/web');
  fs.mkdirSync(app, { recursive: true }); fs.mkdirSync(path.join(project, 'node_modules/dep'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), '{"name":"root","private":true}');
  fs.writeFileSync(path.join(app, 'package.json'), '{"name":"@acme/web","devDependencies":{"@playwright/test":"1.64.0"}}');
  fs.writeFileSync(path.join(app, 'playwright.config.ts'), 'throw new Error("config must not be loaded");\n');
  fs.writeFileSync(path.join(project, 'node_modules/dep/playwright.config.ts'), 'ignored');
  const before = snapshotFiles(project);
  const root = await doctor(repo, setup, { host: 'claude', project }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(root.playwright_config.status, 'IN_SUBDIRECTORIES');
  assert.deepEqual(root.playwright_config.candidates, [{ path: path.join(app, 'playwright.config.ts'), owning_package: { path: app, name: '@acme/web' } }]);
  assert.equal(root.next_steps.some(step => step.includes('package that owns')), true);
  const pkg = await doctor(repo, setup, { host: 'claude', project: app }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(pkg.playwright_config.status, 'FOUND');
  assert.deepEqual(pkg.playwright_config.configs[0].owning_package, { path: app, name: '@acme/web' });
  assert.equal(pkg.lint.eslint_plugin_playwright, 'NOT_LISTED');
  assert.equal(pkg.next_steps.some(step => step.startsWith('Optional: eslint-plugin-playwright is not listed')), true);
  // False-positive guard: a listed plugin is never suggested for reinstallation, and a single config needs no owner question.
  fs.writeFileSync(path.join(app, 'package.json'), '{"name":"@acme/web","devDependencies":{"eslint-plugin-playwright":"2.0.0"}}');
  const listed = await doctor(repo, setup, { host: 'claude', project: app }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(listed.lint.eslint_plugin_playwright, 'LISTED');
  assert.equal(listed.next_steps.some(step => step.includes('rather than installing it again')), true);
  assert.equal(listed.next_steps.some(step => step.includes('package that owns') || step.includes('Several playwright.config')), false);
  fs.writeFileSync(path.join(app, 'package.json'), '{"name":"@acme/web","devDependencies":{"@playwright/test":"1.64.0"}}');
  assert.deepEqual(snapshotFiles(project), before);
});
test('doctor names a missing e2e-reviewer as the scanner-gate install step and stays silent when it is current', async () => {
  const f = fixture(), project = path.join(f.home, 'project'); fs.mkdirSync(project);
  const report = await doctor(repo, setup, { host: 'codex', project }, { HOME: f.home }, () => assert.fail('server executed'));
  const step = report.next_steps.find(entry => entry.startsWith('e2e-reviewer is MISSING'));
  assert.ok(step); assert.match(step, /scanner gate/); assert.match(step, /e2e-skills install --host codex/);
  // False-positive guard: a current canonical copy produces no reviewer step.
  const canonical = path.join(f.home, '.agents/skills/e2e-reviewer');
  fs.cpSync(path.join(repo, 'skills/e2e-reviewer'), canonical, { recursive: true });
  const current = await doctor(repo, setup, { host: 'codex', project }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(current.skills.find(entry => entry.path === canonical).status, 'CURRENT');
  assert.equal(current.next_steps.some(entry => entry.startsWith('e2e-reviewer is')), false);
});
test('doctor reports a leftover dedicated agent from an older install as a warning only', async () => {
  const f = fixture(), legacy = path.join(f.home, '.codex/agents/e2e-finding-verifier.toml');
  fs.mkdirSync(path.dirname(legacy), { recursive: true }); fs.writeFileSync(legacy, '# e2e-skills Codex native agent: e2e-finding-verifier\n');
  const before = fs.readFileSync(legacy, 'utf8');
  const report = await doctor(repo, setup, { host: 'codex' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.deepEqual(report.warnings.filter(entry => entry.kind === 'LEGACY_AGENT_COPY').map(entry => entry.path), [legacy]);
  assert.equal(report.requirements.some(entry => JSON.stringify(entry).includes('e2e-finding-verifier')), false);
  assert.equal(fs.readFileSync(legacy, 'utf8'), before);
  // False-positive guard: no leftover file, no warning, and the report has no dedicated-agent section.
  const clean = await doctor(repo, setup, { host: 'codex' }, { HOME: fixture().home }, () => assert.fail('server executed'));
  assert.equal(clean.warnings.some(entry => entry.kind === 'LEGACY_AGENT_COPY'), false);
  assert.equal('agents' in clean, false);
});
test('doctor reports leftover copies of the removed debugger skills as warnings and deletes nothing', async () => {
  const f = fixture();
  skillCopy(path.join(f.home, '.agents/skills/playwright-debugger'), '3.4.1');
  skillCopy(path.join(f.home, '.claude/skills/cypress-debugger'), '3.4.1');
  skillCopy(path.join(f.home, '.codex/skills/cypress-debugger'), '3.3.0');
  const before = snapshot(f.home);
  const claude = await doctor(repo, setup, { host: 'claude' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.deepEqual(snapshot(f.home), before);
  const removed = claude.warnings.filter(entry => entry.kind === 'REMOVED_SKILL_COPY');
  assert.deepEqual(removed.map(entry => [entry.skill, entry.path]), [
    ['playwright-debugger', path.join(f.home, '.agents/skills/playwright-debugger')],
    ['cypress-debugger', path.join(f.home, '.codex/skills/cypress-debugger')],
    ['cypress-debugger', path.join(f.home, '.claude/skills/cypress-debugger')]]);
  for (const entry of removed) {
    assert.match(entry.message, /removed from e2e-skills and replaced by e2e-debugger/);
    assert.match(entry.message, new RegExp(`skills@1\\.5\\.21 remove ${entry.skill} -g`));
    assert.match(entry.message, /Doctor changed nothing/);
  }
  // Warnings only: the removed skills are never requirements.
  assert.equal(claude.requirements.some(entry => /(?:playwright|cypress)-debugger/.test(JSON.stringify(entry))), false);
  // Codex does not load ~/.claude/skills, so that copy is not reported there.
  const codex = await doctor(repo, setup, { host: 'codex' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(codex.warnings.filter(entry => entry.kind === 'REMOVED_SKILL_COPY').length, 2);
  // False-positive guard: a home without them gets no such warning.
  const clean = await doctor(repo, setup, { host: 'claude' }, { HOME: fixture().home }, () => assert.fail('server executed'));
  assert.equal(clean.warnings.some(entry => entry.kind === 'REMOVED_SKILL_COPY'), false);
});
test('doctor checks the scanner Node.js the way scan.sh does and names the opt-in', async () => {
  const { scannerNode, SCANNER_NODE_PATHS } = await import('../src/setup-cli.mjs');
  assert.deepEqual(SCANNER_NODE_PATHS, ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node', '/bin/node']);
  const launcher = fs.readFileSync(path.join(repo, 'skills/e2e-reviewer/scripts/scan.sh'), 'utf8');
  assert.ok(launcher.includes(`for scanner_candidate in ${SCANNER_NODE_PATHS.join(' ')}; do`), 'doctor and scan.sh must list the same paths');
  const f = fixture(), bin = path.join(f.home, 'bin'), probed = [];
  fs.mkdirSync(bin);
  const good = path.join(bin, 'node'); fs.writeFileSync(good, '#!/bin/sh\nexit 0\n'); fs.chmodSync(good, 0o755);
  const link = path.join(bin, 'node-link'); fs.symlinkSync(good, link);
  const shared = path.join(bin, 'shared-node'); fs.writeFileSync(shared, '#!/bin/sh\nexit 0\n'); fs.chmodSync(shared, 0o775);
  const probe = file => { probed.push(file); return true; };
  assert.deepEqual(scannerNode(link, probe), { status: 'FOUND', path: good, source: 'E2E_SKILLS_NODE_BIN' });
  for (const rejected of ['node', 'bin/node', shared, path.join(bin, 'absent')]) assert.equal(scannerNode(rejected, probe).status, 'OVERRIDE_REJECTED');
  assert.equal(scannerNode(good, () => false).status, 'OVERRIDE_REJECTED');
  assert.deepEqual(probed, [good], 'a rejected path is never executed');
  // PATH is never an input; with nothing at the fixed paths the report says where it looked.
  const none = scannerNode('', () => false);
  assert.deepEqual(none, { status: 'MISSING', checked: SCANNER_NODE_PATHS });
  const report = await doctor(repo, setup, { host: 'claude', scannerNode: () => none }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(report.scanner_node.status, 'MISSING');
  assert.equal(report.warnings.some(entry => entry.kind === 'SCANNER_NODE_MISSING'), true);
  const step = report.next_steps.find(entry => entry.includes('E2E_SKILLS_NODE_BIN'));
  for (const token of [...SCANNER_NODE_PATHS, 'never uses node from PATH', 'exits 2 (INCOMPLETE)', 'node -p process.execPath']) assert.ok(step.includes(token), token);
  const rejected = await doctor(repo, setup, { host: 'codex', nodeOverride: 'node' }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(rejected.scanner_node.status, 'OVERRIDE_REJECTED');
  assert.ok(rejected.next_steps.some(entry => entry.startsWith('E2E_SKILLS_NODE_BIN=node is not an absolute path')));
  const found = await doctor(repo, setup, { host: 'claude', scannerNode: () => ({ status: 'FOUND', path: '/usr/bin/node', source: 'standard path' }) }, { HOME: f.home }, () => assert.fail('server executed'));
  assert.equal(found.warnings.some(entry => entry.kind.startsWith('SCANNER_NODE')), false);
});
test('doctor recommends a version-manager Node.js 22+ for E2E_SKILLS_NODE_BIN without setting it', async () => {
  const { managerNode } = await import('../src/setup-cli.mjs');
  const f = fixture(), home = f.home, executed = path.join(home, 'EXECUTED');
  const put = (relative, mode, text = `#!/bin/sh\necho v${relative.match(/(\d+\.\d+\.\d+)/)[1]}\n`) => {
    const file = path.join(home, relative); fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text); fs.chmodSync(file, mode); return file;
  };
  const nvm = put('.nvm/versions/node/v24.1.0/bin/node', 0o755);
  put('.nvm/versions/node/v20.9.0/bin/node', 0o755, `#!/bin/sh\ntouch "${executed}"\n`);
  // Newer but group-writable (directly or behind a symlink): never executed, never recommended.
  put('.local/share/fnm/node-versions/v26.0.0/installation/bin/node', 0o775, `#!/bin/sh\ntouch "${executed}"\necho v26.0.0\n`);
  const shared = put('shared/node-25.0.0', 0o757, `#!/bin/sh\ntouch "${executed}"\necho v25.0.0\n`);
  fs.mkdirSync(path.join(home, '.volta/tools/image/node/25.0.0/bin'), { recursive: true });
  fs.symlinkSync(shared, path.join(home, '.volta/tools/image/node/25.0.0/bin/node'));
  put('.asdf/installs/nodejs/lts/bin/node', 0o755, `#!/bin/sh\ntouch "${executed}"\n`);
  const probed = [];
  const version = file => { probed.push(file); return spawnSync(file, ['--version'], { encoding: 'utf8' }).stdout.trim(); };
  assert.deepEqual(managerNode(home, version), { manager: 'nvm', path: nvm, version: 'v24.1.0', line: `export E2E_SKILLS_NODE_BIN="${nvm}"` });
  assert.deepEqual(probed, [nvm], 'only the recommended candidate is run, with --version');
  assert.equal(fs.existsSync(executed), false, 'a group-writable or older candidate was executed');
  // The default probe runs the candidate with --version only.
  assert.equal(managerNode(home).path, nvm);
  // A binary whose --version disagrees with its directory is not recommended; neither is a relative HOME.
  assert.equal(managerNode(home, () => 'v20.9.0'), null);
  assert.equal(managerNode('relative/home', version), null);
  // Other managers' layouts are found too.
  const other = fixture().home, mise = path.join(other, '.local/share/mise/installs/node/22.20.0/bin/node');
  fs.mkdirSync(path.dirname(mise), { recursive: true }); fs.writeFileSync(mise, '#!/bin/sh\necho v22.20.0\n'); fs.chmodSync(mise, 0o700);
  assert.equal(managerNode(other).manager, 'mise');
  // Doctor prints the exact line as a next step, keeps the full path in the summary, and changes nothing.
  const none = { status: 'MISSING', checked: ['/opt/homebrew/bin/node'] };
  const report = await doctor(repo, setup, { host: 'claude', scannerNode: () => ({ ...none }) }, { HOME: home }, () => assert.fail('server executed'));
  assert.equal(report.scanner_node.suggestion.path, nvm);
  assert.ok(report.next_steps.some(step => step.endsWith(`export E2E_SKILLS_NODE_BIN="${nvm}"`) && step.includes('doctor did not set it')));
  const { doctorSummary } = await import('../src/setup-cli.mjs');
  assert.ok(doctorSummary(report, home).includes(`export E2E_SKILLS_NODE_BIN="${nvm}"`), 'summary must keep the absolute path');
  const rejected = await doctor(repo, setup, { host: 'codex', nodeOverride: 'node' }, { HOME: home }, () => assert.fail('server executed'));
  assert.equal(rejected.scanner_node.suggestion.path, nvm);
  // False-positive guards: nothing is suggested when scan.sh already finds Node.js, or when HOME has only unsafe copies.
  const found = await doctor(repo, setup, { host: 'claude', scannerNode: () => ({ status: 'FOUND', path: '/usr/bin/node', source: 'standard path' }), managerNode: () => assert.fail('searched although Node.js was found') }, { HOME: home }, () => assert.fail('server executed'));
  assert.equal(found.next_steps.some(step => step.includes('E2E_SKILLS_NODE_BIN')), false);
  fs.chmodSync(nvm, 0o775);
  const unsafe = await doctor(repo, setup, { host: 'claude', scannerNode: () => ({ ...none }) }, { HOME: home }, () => assert.fail('server executed'));
  assert.equal(unsafe.scanner_node.suggestion, undefined);
  assert.equal(unsafe.next_steps.some(step => step.startsWith('Found Node.js')), false);
  assert.equal(fs.existsSync(executed), false);
});

const availableNode = () => ({ status: 'FOUND', path: '/usr/bin/node', source: 'test fixture' });
function installReviewer(home, host) {
  const target = path.join(home, host === 'claude' ? '.claude/skills' : '.agents/skills', 'e2e-reviewer');
  fs.cpSync(path.join(repo, 'skills/e2e-reviewer'), target, { recursive: true });
  return target;
}
for (const host of ['codex', 'claude']) {
  test(host + ' review readiness does not inherit generation dependencies or unrelated missing skills', async () => {
    const f = fixture(), project = path.join(f.home, 'cypress-project'); fs.mkdirSync(project);
    installReviewer(f.home, host);
    fs.writeFileSync(path.join(project, 'cypress.config.js'), 'throw new Error("must not execute");');
    const before = snapshotFiles(f.home);
    const report = await doctor(repo, setup, { host, project, scannerNode: availableNode }, { HOME: f.home }, () => assert.fail('server executed'));
    assert.equal(report.project.status, 'DEPENDENCIES_MISSING');
    assert.ok(report.requirements.length > 0, 'aggregate doctor retains its compatibility contract');
    assert.deepEqual(report.capabilities.review, { status: 'FILES_READY', blockers: [], session: 'UNKNOWN' });
    assert.equal(report.capabilities.generation.status, 'BLOCKED');
    assert.equal(report.capabilities.scan.status, 'FILES_READY');
    assert.equal(report.readiness, 'UNKNOWN');
    assert.ok(report.next_steps.some(step => step.includes('invoke e2e-reviewer now without asking again')));
    assert.ok(report.next_steps.some(step => step.startsWith('Restart the selected host only if')));
    assert.deepEqual(snapshotFiles(f.home), before, 'readiness neither loads project code nor writes setup');
  });
  test(host + ' review readiness names missing, modified and runtime blockers independently', async () => {
    const f = fixture();
    const run = scanner => doctor(repo, setup, { host, scannerNode: scanner }, { HOME: f.home }, () => assert.fail('server executed'));
    const missing = await run(availableNode);
    assert.equal(missing.capabilities.review.status, 'BLOCKED');
    assert.ok(missing.capabilities.review.blockers.some(entry => entry.component === 'reviewer' && entry.status === 'MISSING' && entry.path.endsWith('/e2e-reviewer')));
    assert.equal(missing.capabilities.scan.status, 'FILES_READY');
    const target = installReviewer(f.home, host);
    const noRuntime = await run(() => ({ status: 'MISSING', checked: [] }));
    assert.deepEqual(noRuntime.capabilities.review.blockers, [{ component: 'scanner_node', status: 'MISSING' }]);
    const rejected = await run(() => ({ status: 'OVERRIDE_REJECTED', override: 'node' }));
    assert.equal(rejected.capabilities.review.blockers[0].status, 'OVERRIDE_REJECTED');
    fs.appendFileSync(path.join(target, 'SKILL.md'), '\nlocal user edit\n');
    const before = snapshotFiles(f.home), modified = await run(availableNode);
    assert.ok(modified.capabilities.review.blockers.some(entry => entry.path === target && entry.status === 'FOREIGN_OR_MODIFIED'));
    assert.ok(modified.next_steps.some(step => step.includes('Do not overwrite or delete existing skill copies automatically')));
    assert.deepEqual(snapshotFiles(f.home), before);
  });
}
test('review readiness verifies plugin content even when its metadata version matches', async () => {
  const f = fixture(), plugin = path.join(f.home, '.claude/plugins/cache/e2e-skills/current');
  fs.cpSync(path.join(repo, 'skills/e2e-reviewer'), path.join(plugin, 'skills/e2e-reviewer'), { recursive: true });
  fs.writeFileSync(path.join(f.home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: {
    'e2e-skills@voidmatcha': [{ scope: 'user', installPath: plugin }] } }));
  const run = () => doctor(repo, setup, { host: 'claude', scannerNode: availableNode }, { HOME: f.home });
  assert.equal((await run()).capabilities.review.status, 'FILES_READY');
  fs.appendFileSync(path.join(plugin, 'skills/e2e-reviewer/SKILL.md'), '\nmodified without version change\n');
  const report = await run();
  assert.equal(report.plugin_skills[0].version, report.plugin_skills[0].bundled_version);
  assert.deepEqual(report.capabilities.review.blockers, [{ component: 'reviewer', path: path.join(plugin, 'skills/e2e-reviewer'), status: 'PLUGIN_CONTENT_DIFFERS' }]);
});
test('a canonical copy alone does not establish Claude projection readiness', async () => {
  const f = fixture(); installReviewer(f.home, 'codex');
  const report = await doctor(repo, setup, { host: 'claude', scannerNode: availableNode }, { HOME: f.home });
  assert.equal(report.capabilities.review.status, 'BLOCKED');
  assert.ok(report.capabilities.review.blockers.some(entry => entry.path === path.join(f.home, '.claude/skills/e2e-reviewer') && entry.status === 'MISSING'));
});
test('a project reviewer with the same version but different content blocks ambiguous loading', async () => {
  const f = fixture(), project = path.join(f.home, 'project');
  installReviewer(f.home, 'codex');
  const local = path.join(project, '.agents/skills/e2e-reviewer');
  fs.cpSync(path.join(repo, 'skills/e2e-reviewer'), local, { recursive: true });
  fs.appendFileSync(path.join(local, 'SKILL.md'), '\nproject override\n');
  const report = await doctor(repo, setup, { host: 'codex', project, scannerNode: availableNode }, { HOME: f.home });
  assert.equal(report.capabilities.review.status, 'BLOCKED');
  assert.ok(report.capabilities.review.blockers.some(entry => entry.status === 'DUPLICATE_SKILL_COPIES' && entry.copies.some(copy => copy.path === local)));
});
// Stub the trusted runtime's project planning only: these tests isolate the
// capability dependency contract from dependency installation and MCP startup.
const generationSetup = {
  ...setup,
  inspectHostConfiguration: () => ({ official_agents: ['planner', 'generator', 'healer'].map(role => ({ role, status: role === 'healer' ? 'MISSING' : 'PRESENT_UNVERIFIED' })), mcp_configuration: [] }),
  projectDependencies: () => ({}),
  planMcp: () => {},
};
for (const host of ['codex', 'claude']) {
  test(host + ' generation does not require the standalone debugger or unused healer', async () => {
    const f = fixture(), project = path.join(f.home, 'project'); fs.mkdirSync(project);
    installReviewer(f.home, host);
    const generator = path.join(f.home, host === 'claude' ? '.claude/skills' : '.agents/skills', 'playwright-test-generator');
    fs.cpSync(path.join(repo, 'skills/playwright-test-generator'), generator, { recursive: true });
    const run = () => doctor(repo, generationSetup, { host, project, scannerNode: availableNode }, { HOME: f.home });
    const ready = await run();
    assert.equal(ready.project.status, 'CURRENT');
    assert.ok(ready.requirements.some(entry => entry.path?.endsWith('/e2e-debugger')));
    assert.ok(ready.requirements.some(entry => entry.component === 'official_agent' && entry.role === 'healer'));
    assert.deepEqual(ready.capabilities.generation, { status: 'FILES_READY', blockers: [], session: 'UNKNOWN' });
    fs.appendFileSync(path.join(generator, 'SKILL.md'), '\nlocal generator edit\n');
    const modified = await run();
    assert.equal(modified.capabilities.review.status, 'FILES_READY');
    assert.deepEqual(modified.capabilities.generation.blockers, [{ component: 'generator', path: generator, status: 'FOREIGN_OR_MODIFIED' }]);
  });
}
test('generation verifies same-version plugin content independently of reviewer readiness', async () => {
  const f = fixture(), project = path.join(f.home, 'project'), plugin = path.join(f.home, '.claude/plugins/cache/e2e-skills/current'); fs.mkdirSync(project);
  for (const name of ['e2e-reviewer', 'playwright-test-generator']) fs.cpSync(path.join(repo, 'skills', name), path.join(plugin, 'skills', name), { recursive: true });
  fs.writeFileSync(path.join(f.home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: {
    'e2e-skills@voidmatcha': [{ scope: 'user', installPath: plugin }] } }));
  const run = () => doctor(repo, generationSetup, { host: 'claude', project, scannerNode: availableNode }, { HOME: f.home });
  assert.equal((await run()).capabilities.generation.status, 'FILES_READY');
  fs.appendFileSync(path.join(plugin, 'skills/playwright-test-generator/SKILL.md'), '\nchanged generator\n');
  const report = await run();
  assert.equal(report.capabilities.review.status, 'FILES_READY');
  assert.deepEqual(report.capabilities.generation.blockers, [{ component: 'generator', path: path.join(plugin, 'skills/playwright-test-generator'), status: 'PLUGIN_CONTENT_DIFFERS' }]);
});
test('generation blocks a differing project generator that could shadow the current user copy', async () => {
  const f = fixture(), project = path.join(f.home, 'project'); installReviewer(f.home, 'codex');
  const source = path.join(repo, 'skills/playwright-test-generator'), local = path.join(project, '.agents/skills/playwright-test-generator');
  fs.cpSync(source, path.join(f.home, '.agents/skills/playwright-test-generator'), { recursive: true });
  fs.cpSync(source, local, { recursive: true });
  fs.appendFileSync(path.join(local, 'SKILL.md'), '\nproject generator override\n');
  const report = await doctor(repo, generationSetup, { host: 'codex', project, scannerNode: availableNode }, { HOME: f.home });
  assert.equal(report.capabilities.review.status, 'FILES_READY');
  assert.equal(report.capabilities.generation.status, 'BLOCKED');
  assert.ok(report.capabilities.generation.blockers.some(entry => entry.component === 'generator' && entry.status === 'DUPLICATE_SKILL_COPIES'));
});

test('Codex reports exact disabled skill directives without claiming effective session readiness', async () => {
  const f = fixture(), reviewer = installReviewer(f.home, 'codex'), config = path.join(f.home, '.codex/config.toml');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  const prefix = '[private_service]\ntoken="do-not-print-secret"\n';
  fs.writeFileSync(config, prefix + '[[skills.config]]\nname="e2e-reviewer"\nenabled=false\n');
  const before = snapshotFiles(f.home);
  const report = await doctor(repo, setup, { host: 'codex', scannerNode: availableNode }, { HOME: f.home });
  assert.equal(report.capabilities.review.status, 'FILES_READY', 'file readiness is separate from session configuration');
  assert.equal(report.capabilities.review.session, 'UNKNOWN');
  assert.equal(report.session_configuration.status, 'CHECK_REQUIRED');
  assert.equal(report.session_configuration.effective_session, 'UNKNOWN');
  assert.ok(report.session_configuration.checks.some(entry => entry.path === config && entry.skill_path === path.join(reviewer, 'SKILL.md') && entry.status === 'DISABLED' && entry.selector === 'name'));
  assert.ok(report.session_configuration.required_probes.every(entry => entry.status === 'NOT_RUN'));
  assert.equal(JSON.stringify(report).includes('do-not-print-secret'), false);
  assert.ok(report.next_steps.some(step => step.includes('observed host configuration needs verification before invoking')));
  assert.equal(report.next_steps.some(step => step.includes('invoke e2e-reviewer now without asking again')), false);
  assert.deepEqual(snapshotFiles(f.home), before);
});
test('Codex last matching name/path skill rule wins inside a config, with project scope kept conditional', async () => {
  const f = fixture(), reviewer = installReviewer(f.home, 'codex'), config = path.join(f.home, '.codex/config.toml'), project = path.join(f.home, 'project');
  fs.mkdirSync(path.dirname(config), { recursive: true }); fs.mkdirSync(path.join(project, '.codex'), { recursive: true });
  const target = path.join(reviewer, 'SKILL.md');
  fs.writeFileSync(config, `[[skills.config]]\nname="e2e-reviewer"\nenabled=false\n[[skills.config]]\npath=${JSON.stringify(target)}\nenabled=true\n`);
  fs.writeFileSync(path.join(project, '.codex/config.toml'), '[[skills.config]]\nname="e2e-reviewer"\nenabled=false\n');
  const report = await doctor(repo, setup, { host: 'codex', project, scannerNode: availableNode }, { HOME: f.home });
  const checks = report.session_configuration.checks.filter(entry => entry.skill_path === target);
  assert.deepEqual(checks.map(({ scope, status, rule_index }) => ({ scope, status, rule_index })), [
    { scope: 'user', status: 'ENABLED', rule_index: 1 }, { scope: 'project', status: 'DISABLED', rule_index: 0 }]);
  assert.equal(report.session_configuration.effective_session, 'UNKNOWN');
  assert.ok(report.session_configuration.unobserved.some(item => item.includes('project trust')));
});
test('a generator-only disabled rule does not tell a ready reviewer to stop', async () => {
  const f = fixture(); installReviewer(f.home, 'codex');
  fs.mkdirSync(path.join(f.home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(f.home, '.codex/config.toml'), '[[skills.config]]\nname="playwright-test-generator"\nenabled=false\n');
  const report = await doctor(repo, setup, { host: 'codex', scannerNode: availableNode }, { HOME: f.home });
  assert.equal(report.session_configuration.status, 'CHECK_REQUIRED');
  assert.ok(report.session_configuration.checks.every(entry => entry.skill === 'playwright-test-generator'));
  assert.ok(report.next_steps.some(step => step.includes('invoke e2e-reviewer now without asking again')));
});
test('invalid skill selectors and unsafe config files stay unknown without leaking file contents', async () => {
  const f = fixture(), config = path.join(f.home, '.codex/config.toml'); installReviewer(f.home, 'codex');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  const run = () => doctor(repo, setup, { host: 'codex', scannerNode: availableNode }, { HOME: f.home });
  for (const content of ['[[skills.config]]\npath="relative/SKILL.md"\nenabled=false\n', '[[skills.config]]\nname="e2e-reviewer"\npath="/tmp/SKILL.md"\nenabled=false\n', '[skills]\nconfig="do-not-print-invalid-value"\n']) {
    fs.writeFileSync(config, content);
    const report = await run();
    assert.ok(report.session_configuration.checks.some(entry => entry.path === config && entry.status === 'INVALID_SKILL_RULES'));
    assert.equal(JSON.stringify(report.session_configuration).includes('do-not-print-invalid-value'), false);
    assert.equal(report.capabilities.review.session, 'UNKNOWN');
  }
  fs.unlinkSync(config);
  const secret = path.join(f.home, 'secret'); fs.writeFileSync(secret, 'do-not-read-secret'); fs.symlinkSync(secret, config);
  const unsafe = await run();
  assert.ok(unsafe.session_configuration.checks.some(entry => entry.path === config && entry.status === 'UNREADABLE_OR_INVALID'));
  assert.equal(JSON.stringify(unsafe).includes('do-not-read-secret'), false);
});
test('Claude plugin switches are observed by scope and do not attest the selected running plugin', async () => {
  const f = fixture(), project = path.join(f.home, 'project'); installReviewer(f.home, 'claude');
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
  const user = path.join(f.home, '.claude/settings.json'), local = path.join(project, '.claude/settings.local.json');
  fs.writeFileSync(user, '{"enabledPlugins":{"e2e-skills@voidmatcha":false},"env":{"SECRET":"do-not-print"}}');
  fs.writeFileSync(local, '{"enabledPlugins":{"e2e-skills@voidmatcha":true}}');
  const report = await doctor(repo, setup, { host: 'claude', project, scannerNode: availableNode }, { HOME: f.home });
  assert.deepEqual(report.session_configuration.checks.map(({ scope, path: file, status, plugin }) => ({ scope, path: file, status, plugin })), [
    { scope: 'user', path: user, status: 'DISABLED', plugin: 'e2e-skills@voidmatcha' }, { scope: 'project', path: local, status: 'ENABLED', plugin: 'e2e-skills@voidmatcha' }]);
  assert.equal(report.session_configuration.effective_session, 'UNKNOWN');
  assert.equal(JSON.stringify(report).includes('do-not-print'), false);
});
test('a clean config inspection requests explicit runtime probes and never promotes UNKNOWN', async () => {
  const f = fixture(); installReviewer(f.home, 'codex');
  const report = await doctor(repo, setup, { host: 'codex', scannerNode: availableNode }, { HOME: f.home });
  assert.equal(report.session_configuration.status, 'NO_OBSERVED_BLOCKERS');
  assert.deepEqual(report.session_configuration.checks, []);
  assert.equal(report.session_configuration.effective_session, 'UNKNOWN');
  assert.equal(report.readiness, 'UNKNOWN'); assert.equal(report.session_tools, 'UNKNOWN');
  assert.ok(report.session_configuration.required_probes.some(entry => entry.capability === 'review' && entry.action.includes('loaded skill path') && entry.status === 'NOT_RUN'));
  const { doctorSummary } = await import('../src/setup-cli.mjs');
  assert.match(doctorSummary(report, f.home), /Session configuration: NO_OBSERVED_BLOCKERS; effective running session UNKNOWN/);
  assert.match(doctorSummary(report, f.home), /Session probes NOT_RUN/);
});
