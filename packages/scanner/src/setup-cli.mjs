#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { SCAN_HELP } from './scan-usage.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const HELP = 'Usage: e2e-skills install --host codex|claude [--project PATH] [--dry-run]\n       e2e-skills doctor --host codex|claude [--project PATH] [--check-server]\n       e2e-skills guidance --host codex|claude --project PATH [--memo] [--policy] [--dry-run]\n       e2e-skills scan PATH [scanner flags]\n       e2e-skills check [check subcommands/flags]\n       e2e-skills --version\nDoctor is read-only. --check-server executes trusted project code for MCP initialize/tools/list only. Session tools, approvals and browser readiness remain UNKNOWN.\nGuidance writes only the requested --memo/--policy text, between marker comments, into the project\'s CLAUDE.md (claude) or AGENTS.md (codex); no other command writes it.\n';
const skills = ['e2e-debugger', 'e2e-reviewer', 'playwright-test-generator'];
// Next steps print the runnable form the README uses: `e2e-skills` is not on PATH after an npx run.
function npxCommand(args) {
  let version = null;
  try { version = JSON.parse(fs.readFileSync(path.join(here, '../package.json'), 'utf8')).version; } catch { /* unknown */ }
  return `npx --yes --package=@voidmatcha/e2e-skills-scanner${version ? '@' + version : ''} e2e-skills ${args}`;
}
// Skills an older bundle shipped; a leftover copy is reported, never deleted.
export const REMOVED_SKILLS = ['playwright-debugger', 'cypress-debugger'];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
// Pinned to the blocks in docs/test-authoring-memo.md and docs/test-failure-policy.md.
export const GUIDANCE = {
  memo: { name: 'test-authoring-memo', sha256: '10b500f843c0daa3c0f3383b0891c16c604401c754f0427708bdd89fc9213999' },
  policy: { name: 'test-failure-policy', sha256: 'e9f906cc241a6a8dcd629c418fd72cbb62c4d369567be32b5ee3ff65266503b3' },
};
function inventory(folder, directories = []) {
  const result = {};
  function walk(directory, prefix = '') {
    if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw Error(`not a regular directory: ${directory}`);
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix + name, target = path.join(directory, name), stat = fs.lstatSync(target);
      if (stat.isDirectory()) { directories.push(relative); walk(target, relative + '/'); }
      else if (stat.isFile()) result[relative] = hash(fs.readFileSync(target));
      else throw Error(`refusing symlink or special entry: ${target}`);
    }
  }
  walk(folder);
  return result;
}
export function verifyRuntime(root = path.resolve(here, '../setup-runtime')) {
  const directories = [];
  const actual = inventory(root, directories);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'inventory.json'), 'utf8'));
  delete actual['inventory.json'];
  const expectedDirectories = new Set(Object.keys(actual).flatMap(name => { const parts = name.split('/'); return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/')); }));
  if (directories.some(name => !expectedDirectories.has(name))) throw Error('unexpected empty directory in setup-runtime');
  if (manifest.version !== 1 || !manifest.files || Array.isArray(manifest.files) || Object.keys(actual).length !== Object.keys(manifest.files).length || Object.entries(actual).some(([name, digest]) => manifest.files[name]?.sha256 !== digest || manifest.files[name]?.size !== fs.statSync(path.join(root, name)).size || manifest.files[name]?.mode !== (fs.statSync(path.join(root, name)).mode & 0o777))) throw Error('setup-runtime integrity mismatch; reinstall the package or rebuild from a reviewed checkout');
  for (const required of ['scripts/dev/setup.mjs', 'install.sh', ...skills.map(name => `skills/${name}/SKILL.md`)]) if (!actual[required]) throw Error(`setup-runtime inventory missing required file: ${required}`);
  return root;
}
export function requireSetupNode(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  if (!(major > 22 || (major === 22 && minor >= 20))) throw Error('install/doctor require Node.js 22.20+');
}
async function parse(args, command) {
  const { Command, Option, InvalidArgumentError } = await import('commander');
  const seen = new Set();
  const once = flag => value => {
    if (seen.has(flag)) throw new InvalidArgumentError(`duplicate argument: ${flag}`);
    seen.add(flag);
    if (flag === '--project' && (!value || value.startsWith('-'))) throw new InvalidArgumentError('--project requires a non-empty path; prefix dash-leading paths with ./');
    return value;
  };
  const cli = new Command()
    .name(`e2e-skills ${command}`)
    .exitOverride()
    .configureOutput({ writeOut: text => console.log(text.trimEnd()), writeErr: () => {} })
    .allowExcessArguments(false)
    .addOption(new Option('--host <host>', 'agent host').choices(['codex', 'claude']).makeOptionMandatory())
    .addOption(new Option('--project <path>', command === 'guidance' ? 'existing project directory' : 'existing Playwright project').argParser(once('--project')));
  // Preserve fail-closed duplicate rejection rather than Commander's last-value-wins default.
  cli.on('option:host', once('--host'));
  const flags = {
    install: [['--dry-run', 'preview without changes']],
    doctor: [['--check-server', 'check trusted MCP server']],
    guidance: [['--memo', 'write the test-authoring memo'], ['--policy', 'write the test-failure policy'], ['--dry-run', 'print the report and text without writing']],
  }[command];
  for (const [flag, description] of flags) cli.addOption(new Option(flag, description).argParser(once(flag)));
  try { cli.parse(args, { from: 'user' }); }
  catch (error) { if (error.code === 'commander.helpDisplayed') return null; throw error; }
  const opts = { project: null, dryRun: false, checkServer: false, memo: false, policy: false, ...cli.opts() };
  if (opts.checkServer && !opts.project) throw Error('--check-server requires --project');
  if (command === 'guidance' && !opts.project) throw Error('guidance requires --project');
  if (command === 'guidance' && !opts.memo && !opts.policy) throw Error('guidance requires --memo, --policy or both');
  return opts;
}
const exists = target => { try { fs.lstatSync(target); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
function sameTree(a, b) { return JSON.stringify(inventory(a)) === JSON.stringify(inventory(b)); }
export function skillStatus(root, host, env) {
  return skills.flatMap(name => {
    // Both hosts read the canonical store; Claude also needs its projection. The installer never
    // writes the legacy Codex locations, but checks a present copy because it can shadow the store.
    const canonical = path.join(env.HOME, '.agents/skills', name);
    const destinations = [[canonical, true], [path.join(env.HOME, '.codex/skills', name), false]];
    if (env.CODEX_HOME && env.CODEX_HOME !== path.join(env.HOME, '.codex')) destinations.push([path.join(env.CODEX_HOME, 'skills', name), false]);
    if (host === 'claude') destinations.push([path.join(env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude'), 'skills', name), true]);
    return destinations.map(([target, required]) => {
      if (!exists(target)) return { name, path: target, required, status: required ? 'MISSING' : host === 'codex' ? 'ABSENT_OPTIONAL' : 'NOT_USED_BY_HOST' };
      try {
        // CLI-managed projections may link only to the canonical installed tree.
        const linked = fs.lstatSync(target).isSymbolicLink();
        if (linked && (target === canonical || fs.realpathSync(target) !== fs.realpathSync(canonical))) throw Error('foreign projection');
        const resolved = linked ? fs.realpathSync(target) : target;
        return { name, path: target, required, status: sameTree(resolved, path.join(root, 'skills', name)) ? 'CURRENT' : 'FOREIGN_OR_MODIFIED' };
      } catch { return { name, path: target, required, status: 'FOREIGN_OR_MODIFIED' }; }
    });
  });
}
// Read one regular file without following a final symlink, refusing special
// files (FIFOs, devices) and anything over `limit` bytes. null when refused.
function boundedRead(file, limit) {
  let fd;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > limit) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.size > limit || opened.ino !== stat.ino || opened.dev !== stat.dev) return null;
    const buffer = Buffer.alloc(opened.size);
    let offset = 0, count;
    while (offset < buffer.length && (count = fs.readSync(fd, buffer, offset, buffer.length - offset, offset)) > 0) offset += count;
    return buffer.subarray(0, offset);
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
const MAX_SKILL_MD = 256 * 1024, MAX_COPY_FILES = 2000, MAX_COPY_BYTES = 5 * 1024 * 1024;
// The reviewer includes its scanner runtime; its verified tree exceeds 5 MiB.
const MAX_REVIEWER_BYTES = 32 * 1024 * 1024;
// Content digest of a skill copy: regular files and directories only, never
// following symlinks, bounded in file count and total bytes. null when refused.
function boundedDigest(folder, maxBytes = MAX_COPY_BYTES) {
  const result = {};
  let files = 0, bytes = 0;
  function walk(directory, prefix = '') {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory()) throw Error('not a regular directory');
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix + name, target = path.join(directory, name), entry = fs.lstatSync(target);
      if (entry.isDirectory()) { walk(target, relative + '/'); continue; }
      if (!entry.isFile()) throw Error('refusing symlink or special entry');
      if (++files > MAX_COPY_FILES || (bytes += entry.size) > maxBytes) throw Error('skill copy too large');
      const content = boundedRead(target, maxBytes);
      if (!content) throw Error('unreadable entry');
      result[relative] = hash(content);
    }
  }
  try { walk(folder); return hash(JSON.stringify(result)); } catch { return null; }
}
// `metadata.version` from a SKILL.md frontmatter, or null when absent or unreadable.
function skillVersion(directory) {
  try {
    const content = boundedRead(path.join(directory, 'SKILL.md'), MAX_SKILL_MD);
    if (!content) return null;
    const text = content.toString('utf8');
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
    const block = /^metadata:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(front)?.[1] ?? '';
    return /^[ \t]+version:[ \t]*["']?([^"'\s#]+)/m.exec(block)?.[1] ?? null;
  } catch { return null; }
}
// Claude records install paths. Codex's cache directories do not identify its
// selected version: report them as uncertain, never as loaded duplicate skills.
function pluginSkillRoots(host, env, project, parseToml, warnings) {
  const roots = [];
  try {
    if (host === 'claude') {
      const base = env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude');
      const data = JSON.parse(fs.readFileSync(path.join(base, 'plugins/installed_plugins.json'), 'utf8'));
      // Later settings files win: user, then the project's shared and local files. Only `false` disables.
      const enabled = {};
      for (const file of [path.join(base, 'settings.json'), ...(project ? [path.join(project, '.claude/settings.json'), path.join(project, '.claude/settings.local.json')] : [])]) {
        const raw = boundedRead(file, MAX_SKILL_MD);
        let settings = null; try { settings = raw ? JSON.parse(raw.toString('utf8')) : null; } catch { /* unreadable settings: nothing to honor */ }
        if (settings?.enabledPlugins && typeof settings.enabledPlugins === 'object') Object.assign(enabled, settings.enabledPlugins);
      }
      for (const [key, entries] of Object.entries(data?.plugins ?? {})) {
        if (!key.startsWith('e2e-skills@') || !Array.isArray(entries) || enabled[key] === false) continue;
        for (const entry of entries) {
          if (typeof entry?.installPath !== 'string' || !path.isAbsolute(entry.installPath)) continue;
          if (entry.scope !== 'user' && !(project && typeof entry.projectPath === 'string' && path.resolve(entry.projectPath) === project)) continue;
          roots.push(path.join(entry.installPath, 'skills'));
        }
      }
    } else {
      const base = env.CODEX_HOME ?? path.join(env.HOME, '.codex');
      const configPath = path.join(base, 'config.toml');
      if (!exists(configPath)) return roots;
      const uncertain = (where, plugin) => warnings.push({ kind: 'PLUGIN_CACHE_UNVERIFIED', status: 'UNKNOWN', path: where,
        ...(plugin ? { plugin } : {}),
        message: `Codex plugin cache may contain retained copies; active version and loading are unverified at ${where}. ` +
          'Verify the effective plugin configuration and selected installed version before removing copies. Doctor changed nothing.' });
      let config;
      try {
        const source = boundedRead(configPath, MAX_SKILL_MD);
        if (!source || !parseToml) throw Error('configuration unreadable');
        config = parseToml(source.toString('utf8'));
      } catch { if (exists(path.join(base, 'plugins/cache'))) uncertain(path.join(base, 'plugins/cache')); return roots; }
      for (const [plugin, settings] of Object.entries(config.plugins ?? {})) {
        const match = /^e2e-skills@([A-Za-z0-9._-]+)$/.exec(plugin);
        if (!match || settings?.enabled === false) continue;
        const cache = path.join(base, 'plugins/cache', match[1], 'e2e-skills');
        if (exists(cache)) uncertain(cache, plugin);
      }
    }
  } catch { /* absent or unreadable plugin metadata: nothing to compare */ }
  return roots;
}
// Read-only: the same e2e-skills skill name loaded from more than one place
// with different versions or contents means the host may run a stale copy.
export function duplicateSkillWarnings(host, env, project = null, parseToml = null) {
  const roots = host === 'claude'
    ? [path.join(env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude'), 'skills')]
    : [path.join(env.HOME, '.agents/skills'), path.join(env.HOME, '.codex/skills'),
      ...(env.CODEX_HOME ? [path.join(env.CODEX_HOME, 'skills')] : [])];
  // The project's own skill directory is project-controlled: its entries are
  // never followed through a symlink.
  const projectRoot = project ? path.join(project, host === 'claude' ? '.claude/skills' : '.agents/skills') : null;
  if (projectRoot) roots.push(projectRoot);
  const warnings = [];
  roots.push(...pluginSkillRoots(host, env, project, parseToml, warnings));
  for (const name of skills) {
    const copies = [], seen = new Set(), skipped = [];
    for (const root of roots) {
      const target = path.join(root, name);
      let real;
      if (root === projectRoot) {
        try {
          const stat = fs.lstatSync(target), parent = fs.lstatSync(root);
          if (stat.isSymbolicLink() || parent.isSymbolicLink() || fs.realpathSync(root) !== root) { skipped.push(target); continue; }
          if (!stat.isDirectory()) continue;
          real = target;
        } catch { continue; }
      } else {
        try { real = fs.realpathSync(target); if (!fs.statSync(real).isDirectory()) continue; } catch { continue; }
      }
      if (seen.has(real)) continue;
      seen.add(real);
      // An unreadable or oversized tree compares as unknown content.
      copies.push({ path: target, version: skillVersion(real), digest: boundedDigest(real, name === 'e2e-reviewer' ? MAX_REVIEWER_BYTES : MAX_COPY_BYTES) });
    }
    for (const target of skipped) warnings.push({ kind: 'SKILL_COPY_NOT_INSPECTED', skill: name, path: target,
      message: `${target}: symlink, not inspected. Doctor does not follow project-controlled skill links; doctor changed nothing.` });
    if (copies.length < 2) continue;
    // An unreadable tree is unknown content, not proof of a difference.
    const versions = new Set(copies.map(copy => copy.version)), digests = new Set(copies.map(copy => copy.digest).filter(Boolean));
    if (versions.size < 2 && digests.size < 2) continue;
    const listed = copies.map(copy => `${copy.path} (${copy.version ?? 'unknown version'})`).join(', ');
    warnings.push({ kind: 'DUPLICATE_SKILL_COPIES', skill: name,
      copies: copies.map(({ path: where, version }) => ({ path: where, version })),
      message: `${name} is installed in ${copies.length} locations that ${host === 'claude' ? 'Claude Code' : 'Codex'} loads, with different versions or contents: ${listed}. ` +
        'Remove the stale copy, or run scripts/dev/reinstall-skills.sh from an e2e-skills checkout. Doctor changed nothing.' });
  }
  return warnings;
}
const CONFIG_NAMES = ['.ts', '.js', '.mts', '.mjs', '.cts', '.cjs'].map(ext => 'playwright.config' + ext);
const readJson = target => { try { return JSON.parse(fs.readFileSync(target, 'utf8')); } catch { return null; } };
// Read-only and bounded: lists configs by name without loading them and reads package.json as data.
export function projectLayout(project, maxDepth = 3, maxEntries = 2000) {
  const regular = target => { try { const stat = fs.lstatSync(target); return stat.isFile() && !stat.isSymbolicLink(); } catch { return false; } };
  const configs = CONFIG_NAMES.map(name => path.join(project, name)).filter(regular);
  const candidates = [];
  if (!configs.length) {
    let seen = 0;
    const walk = (directory, depth) => {
      if (depth > maxDepth || seen > maxEntries) return;
      let names; try { names = fs.readdirSync(directory).sort(); } catch { return; }
      for (const name of names) {
        if (++seen > maxEntries || name === 'node_modules' || name.startsWith('.')) continue;
        const target = path.join(directory, name);
        let stat; try { stat = fs.lstatSync(target); } catch { continue; }
        if (stat.isDirectory()) walk(target, depth + 1);
        else if (stat.isFile() && CONFIG_NAMES.includes(name)) candidates.push(target);
      }
    };
    walk(project, 1);
  }
  const owner = config => {
    for (let directory = path.dirname(config); ; directory = path.dirname(directory)) {
      if (regular(path.join(directory, 'package.json'))) { const data = readJson(path.join(directory, 'package.json')); return { path: directory, name: typeof data?.name === 'string' ? data.name : null }; }
      if (directory === project || path.dirname(directory) === directory) return null;
    }
  };
  const describe = config => ({ path: config, owning_package: owner(config) });
  const pkg = configs.length ? owner(configs[0])?.path : regular(path.join(project, 'package.json')) ? project : null;
  const manifest = pkg ? readJson(path.join(pkg, 'package.json')) : null;
  const listed = manifest && ['dependencies', 'devDependencies'].some(key => manifest[key] && Object.hasOwn(manifest[key], 'eslint-plugin-playwright'));
  return {
    playwright_config: { status: configs.length > 1 ? 'MULTIPLE' : configs.length ? 'FOUND' : candidates.length ? 'IN_SUBDIRECTORIES' : 'MISSING', configs: configs.map(describe), candidates: candidates.map(describe) },
    lint: { eslint_plugin_playwright: !manifest ? 'UNKNOWN' : listed ? 'LISTED' : 'NOT_LISTED' },
  };
}
// Read-only: copies of removed skills in the user-level locations the host loads.
export function removedSkillCopies(host, env) {
  const roots = [path.join(env.HOME, '.agents/skills'), path.join(env.HOME, '.codex/skills'),
    ...(env.CODEX_HOME ? [path.join(env.CODEX_HOME, 'skills')] : []),
    ...(host === 'claude' ? [path.join(env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude'), 'skills')] : [])];
  const found = [], seen = new Set();
  for (const root of roots) for (const skill of REMOVED_SKILLS) {
    const target = path.join(root, skill);
    if (seen.has(target)) continue;
    seen.add(target);
    try { fs.lstatSync(target); found.push({ skill, path: target }); } catch { /* absent */ }
  }
  return found;
}
// The bundled scanner (skills/e2e-reviewer/scripts/scan.sh) never takes node from PATH. It tries these
// paths in order, or only E2E_SKILLS_NODE_BIN when that is set; doctor applies the same rules.
export const SCANNER_NODE_PATHS = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node', '/bin/node'];
const nodeVersionProbe = file => spawnSync(file, ['-e', 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 2)'],
  { env: { PATH: '/usr/bin:/bin' }, stdio: 'ignore', timeout: 10000 }).status === 0;
export function scannerNode(override = '', probe = nodeVersionProbe) {
  if (override) {
    try {
      if (!path.isAbsolute(override)) throw Error('relative');
      const resolved = fs.realpathSync(override), stat = fs.statSync(resolved);
      if (!stat.isFile() || stat.mode & 0o022) throw Error('unsafe');
      fs.accessSync(resolved, fs.constants.X_OK);
      if (probe(resolved)) return { status: 'FOUND', path: resolved, source: 'E2E_SKILLS_NODE_BIN' };
    } catch { /* rejected below */ }
    return { status: 'OVERRIDE_REJECTED', override, checked: [override] };
  }
  for (const candidate of SCANNER_NODE_PATHS) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
    } catch { continue; }
    if (probe(candidate)) return { status: 'FOUND', path: candidate, source: 'standard path' };
  }
  return { status: 'MISSING', checked: [...SCANNER_NODE_PATHS] };
}
// When scan.sh would find no Node.js, doctor looks (read-only) in the usual version-manager trees under
// HOME for a Node.js 22+ to recommend for E2E_SKILLS_NODE_BIN. It never sets the variable. Only a
// directory named for a 22+ release is considered, its real file must be a regular executable that
// group and other users cannot write, owned by the user or root, and the only thing ever run is
// `<candidate> --version` on a file that passed those checks.
export function managerNodeRoots(home) {
  return [
    ['nvm', '.nvm/versions/node', 'bin/node'],
    ['fnm', '.local/share/fnm/node-versions', 'installation/bin/node'],
    ['fnm', 'Library/Application Support/fnm/node-versions', 'installation/bin/node'],
    ['fnm', '.fnm/node-versions', 'installation/bin/node'],
    ['volta', '.volta/tools/image/node', 'bin/node'],
    ['mise', '.local/share/mise/installs/node', 'bin/node'],
    ['asdf', '.asdf/installs/nodejs', 'bin/node'],
  ].map(([manager, root, bin]) => ({ manager, root: path.join(home, root), bin }));
}
const nodeVersionOutput = file => {
  const result = spawnSync(file, ['--version'], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
  return result.status === 0 ? String(result.stdout).trim() : null;
};
export function managerNode(home, version = nodeVersionOutput, uid = process.getuid?.()) {
  if (!home || !path.isAbsolute(home)) return null;
  const candidates = [];
  for (const { manager, root, bin } of managerNodeRoots(home)) {
    let names;
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const name of names) {
      const release = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(name);
      if (release && Number(release[1]) >= 22) candidates.push({ manager, file: path.join(root, name, bin), release: release.slice(1).map(Number) });
    }
  }
  candidates.sort((a, b) => b.release[0] - a.release[0] || b.release[1] - a.release[1] || b.release[2] - a.release[2]);
  for (const candidate of candidates) {
    try {
      const resolved = fs.realpathSync(candidate.file), stat = fs.statSync(resolved);
      if (!stat.isFile() || stat.mode & 0o022 || (uid !== undefined && stat.uid !== uid && stat.uid !== 0)) continue;
      // The recommendation is printed inside double quotes; never suggest a path the shell would rewrite.
      if (!path.isAbsolute(resolved) || /["$`\\\n\r]/.test(resolved)) continue;
      fs.accessSync(resolved, fs.constants.X_OK);
      const reported = version(resolved), major = /^v(\d+)\.\d+\.\d+$/.exec(reported ?? '');
      if (major && Number(major[1]) >= 22) return { manager: candidate.manager, path: resolved, version: reported, line: `export E2E_SKILLS_NODE_BIN="${resolved}"` };
    } catch { /* not recommended */ }
  }
  return null;
}
// These observations describe selected configuration files, not the effective
// configuration of a running host. CLI/profile/managed settings and project
// trust can change which rules actually apply.
function sessionConfiguration(report, opts, env, setup, parseToml) {
  const checks = [];
  const base = opts.host === 'codex' ? env.CODEX_HOME ?? path.join(env.HOME, '.codex') : env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude');
  const project = opts.project ? fs.realpathSync(opts.project) : null;
  const sources = opts.host === 'codex'
    ? [{ scope: 'user', path: path.join(base, 'config.toml') }, ...(project ? [{ scope: 'project', path: path.join(project, '.codex/config.toml') }] : [])]
    : [{ scope: 'user', path: path.join(base, 'settings.json') }, ...(project ? ['settings.json', 'settings.local.json'].map(name => ({ scope: 'project', path: path.join(project, '.claude', name) })) : [])];
  const note = (source, status, detail = {}) => checks.push({ ...source, status, ...detail });
  for (const source of sources) {
    if (!exists(source.path)) continue;
    let parsed;
    try {
      setup.safePath(source.path);
      const raw = boundedRead(source.path, MAX_SKILL_MD);
      if (!raw) { note(source, 'UNREADABLE'); continue; }
      parsed = opts.host === 'codex' ? parseToml(raw.toString('utf8')) : JSON.parse(raw.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('invalid configuration');
    } catch { note(source, 'UNREADABLE_OR_INVALID'); continue; }
    if (opts.host === 'codex') {
      const rules = parsed.skills?.config;
      if (rules === undefined) continue;
      if (!Array.isArray(rules)) { note(source, 'INVALID_SKILL_RULES'); continue; }
      const invalid = rules.some(rule => !rule || typeof rule !== 'object' || Array.isArray(rule) ||
        (typeof rule.path === 'string') === (typeof rule.name === 'string') ||
        (rule.path !== undefined && (typeof rule.path !== 'string' || !path.isAbsolute(rule.path))) ||
        (rule.name !== undefined && (typeof rule.name !== 'string' || !rule.name)) || typeof rule.enabled !== 'boolean');
      if (invalid) { note(source, 'INVALID_SKILL_RULES'); continue; }
      for (const name of skills) {
        const targets = report.skills.filter(entry => entry.name === name).map(entry => path.join(entry.path, 'SKILL.md'));
        if (project) targets.push(path.join(project, '.agents/skills', name, 'SKILL.md'));
        for (const target of [...new Set(targets)]) {
          // Last matching entry wins within one config file. A name matches
          // every copy of that skill; a path selects exactly one SKILL.md.
          const matches = rules.map((rule, index) => ({ rule, index })).filter(({ rule }) => rule.name === name || (rule.path && path.resolve(rule.path) === target));
          if (!matches.length) continue;
          const { rule, index } = matches.at(-1);
          note(source, rule.enabled ? 'ENABLED' : 'DISABLED', { skill: name, skill_path: target, rule_index: index, selector: rule.name ? 'name' : 'path' });
        }
      }
    } else {
      const plugins = parsed.enabledPlugins;
      if (plugins === undefined) continue;
      if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) { note(source, 'INVALID_PLUGIN_RULES'); continue; }
      for (const [plugin, enabled] of Object.entries(plugins)) {
        if (!plugin.startsWith('e2e-skills@')) continue;
        note(source, typeof enabled !== 'boolean' ? 'INVALID_PLUGIN_RULES' : enabled ? 'ENABLED' : 'DISABLED', { plugin });
      }
    }
  }
  return {
    status: checks.some(entry => entry.status !== 'ENABLED') ? 'CHECK_REQUIRED' : 'NO_OBSERVED_BLOCKERS',
    effective_session: 'UNKNOWN', checks,
    unobserved: ['running session skill loading', 'CLI and profile overrides', 'managed settings', 'ancestor project configuration and project trust', 'tool approvals and browser state'],
    required_probes: [
      { capability: 'review', status: 'NOT_RUN', action: 'In the selected host session, verify e2e-reviewer is available and invoke it for the requested E2E folder read-only. Record the loaded skill path, scan status and limitations.' },
      { capability: 'generation', status: 'NOT_RUN', action: 'In the selected host session, verify the official planner and generator roles and required MCP tools are visible, approvals are granted and the browser can start before generating tests.' },
    ],
  };
}
// Filesystem readiness is capability-specific. It never attests that a running
// host has loaded a skill, granted approvals, or opened a browser.
function capabilityReadiness(report, root) {
  const state = blockers => ({ status: blockers.length ? 'BLOCKED' : 'FILES_READY', blockers, session: 'UNKNOWN' });
  const runtime = report.scanner_node.status === 'FOUND' ? [] : [{ component: 'scanner_node', status: report.scanner_node.status }];
  const skillBlockers = name => {
    const component = name === 'e2e-reviewer' ? 'reviewer' : 'generator';
    const copies = report.skills.filter(entry => entry.name === name);
    const plugin = (report.plugin_skills ?? []).find(entry => entry.name === name);
    const blockers = [];
    for (const entry of copies.filter(entry => entry.status === 'FOREIGN_OR_MODIFIED')) blockers.push({ component, path: entry.path, status: entry.status });
    if (plugin) {
      // The reviewer includes its scanner runtime and exceeds the default
      // duplicate-warning budget. Both comparisons retain finite bounds.
      const limit = name === 'e2e-reviewer' ? MAX_REVIEWER_BYTES : MAX_COPY_BYTES;
      const expected = boundedDigest(path.join(root, 'skills', name), limit);
      const actual = boundedDigest(plugin.path, limit);
      if (!expected || actual !== expected) blockers.push({ component, path: plugin.path, status: 'PLUGIN_CONTENT_DIFFERS' });
    } else {
      for (const entry of copies.filter(entry => entry.required && !entry.satisfied_by && entry.status === 'MISSING')) blockers.push({ component, path: entry.path, status: 'MISSING' });
    }
    for (const warning of report.warnings.filter(entry => entry.skill === name && ['DUPLICATE_SKILL_COPIES', 'SKILL_COPY_NOT_INSPECTED'].includes(entry.kind))) blockers.push({ component, status: warning.kind, ...(warning.path ? { path: warning.path } : { copies: warning.copies }) });
    return blockers;
  };
  const review = [...runtime, ...skillBlockers('e2e-reviewer')];
  // The generator uses the reviewer gate and official planner/generator roles.
  // The standalone debugger and healer are not generation dependencies.
  const generation = [...review, ...skillBlockers('playwright-test-generator'), ...report.requirements.filter(entry => entry.component === 'project' || (entry.component === 'official_agent' && ['planner', 'generator'].includes(entry.role)))];
  if (report.project.status === 'NOT_REQUESTED') generation.push({ component: 'project', status: 'NOT_REQUESTED' });
  if (report.server_check && report.server_check.status !== 'SERVER_VERIFIED') generation.push({ component: 'server_check', status: report.server_check.status });
  return { scan: state(runtime), review: state(review), generation: state(generation) };
}

export async function doctor(root, setup, opts, env, check = setup.checkSetup) {
  const installed = skillStatus(root, opts.host, env);
  const base = opts.host === 'codex' ? env.CODEX_HOME ?? path.join(env.HOME, '.codex') : env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude');
  // The dedicated verifier/classifier agents are no longer shipped; a copy left by an older install is only reported.
  const legacyAgents = ['e2e-finding-verifier', 'e2e-failure-classifier'].map(name => path.join(base, 'agents', name + (opts.host === 'codex' ? '.toml' : '.md')))
    .filter(target => { try { return fs.lstatSync(target).isFile(); } catch { return false; } });
  const hostConfiguration = setup.inspectHostConfiguration(opts.project ? fs.realpathSync(opts.project) : null, opts.host, env);
  // Warnings never change the exit status; only requirements do.
  // Reuse the trusted setup runtime's TOML parser; no project code is loaded.
  const parseToml = opts.host === 'codex'
    ? (await import(pathToFileURL(path.join(root, 'scripts/dev/vendor/smol-toml/index.cjs')).href)).default.parse : null;
  const warnings = duplicateSkillWarnings(opts.host, env, opts.project ? fs.realpathSync(opts.project) : null, parseToml);
  for (const target of legacyAgents) warnings.push({ kind: 'LEGACY_AGENT_COPY', path: target,
    message: `${target} is a dedicated agent from an older e2e-skills install; the skills no longer use it and reach the same verdicts inline. Delete it if you do not use it yourself. Doctor changed nothing.` });
  for (const entry of removedSkillCopies(opts.host, env)) warnings.push({ kind: 'REMOVED_SKILL_COPY', skill: entry.skill, path: entry.path,
    message: `${entry.path} is a copy of ${entry.skill}, a skill removed from e2e-skills and replaced by e2e-debugger; it is no longer updated. Remove it yourself if you do not use it (for example: npx --yes skills@1.5.21 remove ${entry.skill} -g). Doctor changed nothing.` });
  const report = { host: opts.host, skills: installed, ...hostConfiguration, readiness: 'UNKNOWN', project: { status: 'NOT_REQUESTED' }, server: 'NOT_CHECKED', session_tools: 'UNKNOWN', approval: 'UNKNOWN', browser: 'UNKNOWN', requirements: [], warnings, next_steps: [] };
  report.scanner_node = (opts.scannerNode ?? scannerNode)(opts.nodeOverride ?? '');
  if (report.scanner_node.status !== 'FOUND') {
    const where = report.scanner_node.status === 'MISSING'
      ? `Node.js 22 or newer was not found at ${SCANNER_NODE_PATHS.join(', ')}, the only places the bundled scanner looks (it never uses node from PATH)`
      : `E2E_SKILLS_NODE_BIN=${report.scanner_node.override} is not an absolute path to a Node.js 22+ executable that group and other users cannot write, and while it is set the scanner tries nothing else`;
    warnings.push({ kind: 'SCANNER_NODE_' + report.scanner_node.status, message: `${where}. Doctor changed nothing.` });
    report.next_steps.push(`${where}. Without it every scan by e2e-reviewer, e2e-debugger and the generator's check exits 2 (INCOMPLETE), so no review or repair can finish. Install Node.js 22+ at one of those paths (for example with Homebrew or your system package manager), or point E2E_SKILLS_NODE_BIN at your version manager's binary in the shell your agent starts from: export E2E_SKILLS_NODE_BIN="$(node -p process.execPath)".`);
    const suggestion = (opts.managerNode ?? managerNode)(env.HOME);
    if (suggestion) {
      report.scanner_node.suggestion = suggestion;
      report.next_steps.push(`Found Node.js ${suggestion.version} installed by ${suggestion.manager}. Add this line to your shell profile (for example ~/.zshrc or ~/.bashrc), then start your agent from a new shell; doctor did not set it: ${suggestion.line}`);
    }
  }
  if (opts.project) {
    const project = fs.realpathSync(opts.project);
    if (!fs.statSync(project).isDirectory()) throw Error('--project is not a directory');
    report.project_agents = ['planner', 'generator', 'healer'].map(role => {
      const target = path.join(project, opts.host === 'codex' ? '.codex/agents' : '.claude/agents', opts.host === 'codex' ? `playwright_test_${role}.toml` : `playwright-test-${role}.md`);
      let status = 'MISSING';
      try { setup.safePath(target); if (exists(target)) status = 'PRESENT_UNVERIFIED'; } catch { status = 'UNSAFE'; }
      return { role, path: target, status };
    });
    try {
      const deps = setup.projectDependencies(project), plan = new Map();
      setup.planMcp(plan, project, opts.host, deps.node, deps.cli, deps.config);
      report.project = { path: project, status: [...plan.values()].every(entry => entry.before !== null && entry.before.equals(entry.content)) ? 'CURRENT' : 'CONFIG_MISSING' };
    } catch (error) { report.project = { path: project, status: /MCP differs|configuration|MCP TOML/.test(error.message) ? 'CONFIG_CONFLICT' : 'DEPENDENCIES_MISSING', detail: error.message }; }
    Object.assign(report, projectLayout(project));
    if (opts.checkServer) { report.server_check = await check(project, opts.host, env); report.server = report.server_check.server; }
  }
  // A Claude Code plugin install keeps the skills in the plugin's own directory, so the
  // user-level skill paths are legitimately absent. Codex does not record which plugin copy is active.
  const pluginSkills = opts.host !== 'claude' ? [] : skills.flatMap(name => {
    for (const pluginRoot of pluginSkillRoots('claude', env, opts.project ? fs.realpathSync(opts.project) : null, null, [])) {
      const target = path.join(pluginRoot, name);
      try { if (fs.statSync(path.join(target, 'SKILL.md')).isFile()) return [{ name, path: target, version: skillVersion(target), bundled_version: skillVersion(path.join(root, 'skills', name)) }]; } catch { /* not in this plugin copy */ }
    }
    return [];
  });
  if (pluginSkills.length) report.plugin_skills = pluginSkills;
  const fromPlugin = new Set(pluginSkills.map(entry => entry.name));
  // A plugin whose skill version differs from the bundled one is treated like a differing copy.
  const stale = pluginSkills.filter(entry => entry.version !== entry.bundled_version);
  for (const entry of stale) report.requirements.push({ component: 'plugin_skill', name: entry.name, path: entry.path, status: 'PLUGIN_VERSION_DIFFERS', installed_version: entry.version, bundled_version: entry.bundled_version });
  // `skills add -a claude-code` (the README command) copies only into the Claude config directory and
  // never creates ~/.agents/skills, which Claude Code does not read. Any copy there covers that path for
  // Claude; an older release or a local edit is reported once, on the copy itself.
  if (opts.host === 'claude') for (const entry of installed) {
    if (!entry.required || entry.status !== 'MISSING' || entry.path !== path.join(env.HOME, '.agents/skills', entry.name)) continue;
    const own = installed.find(other => other.name === entry.name && other.path === path.join(base, 'skills', entry.name));
    if (own && own.status !== 'MISSING') entry.satisfied_by = own.path;
  }
  for (const entry of installed.filter(entry => entry.required || entry.status === 'FOREIGN_OR_MODIFIED')) if (entry.status !== 'CURRENT' && !entry.satisfied_by && !(entry.status === 'MISSING' && fromPlugin.has(entry.name))) report.requirements.push({ path: entry.path, status: entry.status });
  if (opts.project) for (const entry of report.official_agents) if (entry.status !== 'PRESENT_UNVERIFIED') report.requirements.push({ component: 'official_agent', ...entry });
  if (!['CURRENT', 'NOT_REQUESTED'].includes(report.project.status)) report.requirements.push({ component: 'project', ...report.project });
  const installCommand = npxCommand(`install --host ${opts.host}${opts.project ? ' --project ' + JSON.stringify(opts.project) : ''}`);
  // The installer refuses to overwrite a differing copy, so never send the user straight to it.
  const differing = installed.filter(entry => entry.status === 'FOREIGN_OR_MODIFIED');
  for (const entry of differing) { entry.installed_version = skillVersion(entry.path); entry.bundled_version = skillVersion(path.join(root, 'skills', entry.name)); }
  const covered = installed.filter(entry => entry.required && entry.status === 'MISSING' && fromPlugin.has(entry.name));
  const coveredNames = [...new Set(covered.map(entry => entry.name))];
  const pluginMode = pluginSkills.length > 0;
  const unknown = value => value ?? 'unknown version';
  if (coveredNames.length) report.next_steps.push(`The e2e-skills Claude Code plugin (${[...new Set(pluginSkills.filter(entry => coveredNames.includes(entry.name)).map(entry => unknown(entry.version)))].join(', ')}) already provides ${coveredNames.join(', ')}, so the MISSING user-level copies of ${coveredNames.length === 1 ? 'that skill' : 'those skills'} are not needed. Do not also run e2e-skills install for them: Claude Code would then load each skill twice.`);
  if (stale.length) report.next_steps.push(`The plugin copy of ${stale.map(entry => entry.name).join(', ')} is ${[...new Set(stale.map(entry => unknown(entry.version)))].join(', ')}, but this package bundles ${[...new Set(stale.map(entry => unknown(entry.bundled_version)))].join(', ')}. Update the e2e-skills plugin in Claude Code; doctor cannot update it.`);
  const differingOwn = differing.filter(entry => !fromPlugin.has(entry.name)), differingPlugin = differing.filter(entry => fromPlugin.has(entry.name));
  if (differingOwn.length) {
    // A copy from another release is an update; the same version with other bytes is a local edit.
    const older = differingOwn.some(entry => entry.installed_version && entry.bundled_version && entry.installed_version !== entry.bundled_version);
    const update = older ? ` To update, rerun the skills command you installed them with (for example npx --yes skills@1.5.21 add voidmatcha/e2e-skills${differingOwn[0].bundled_version ? '#v' + differingOwn[0].bundled_version : ''} --skill '*' -g -a ${opts.host === 'claude' ? 'claude-code' : 'codex'}).` : '';
    report.next_steps.push(`${differingOwn.length} skill ${differingOwn.length === 1 ? 'copy differs' : 'copies differ'} from the ${differingOwn[0].bundled_version ?? 'bundled'} skills in this package (FOREIGN_OR_MODIFIED: ${older ? 'an older or other release' : 'another release or a local edit'}; installed: ${[...new Set(differingOwn.map(entry => unknown(entry.installed_version)))].join(', ')}). The host still loads them.${update} ${installCommand} never overwrites them: to replace one with the bundled copy, move its directory away first, then run that command.`);
  }
  if (differingPlugin.length) report.next_steps.push(`Claude Code loads ${[...new Set(differingPlugin.map(entry => entry.name))].join(', ')} from the plugin and also from the user-level copy at ${differingPlugin.map(entry => entry.path).join(', ')} (${[...new Set(differingPlugin.map(entry => unknown(entry.installed_version)))].join(', ')}). Remove the user-level copy yourself if you keep the plugin; do not run e2e-skills install, which would copy the skills again. Doctor changed nothing.`);
  const lacking = installed.filter(entry => entry.required && entry.status === 'MISSING' && !entry.satisfied_by && !fromPlugin.has(entry.name));
  if (pluginMode) {
    if (lacking.length) report.next_steps.push(`The plugin does not provide ${[...new Set(lacking.map(entry => entry.name))].join(', ')}; it is probably an older plugin release. Update the e2e-skills plugin in Claude Code. Do not run e2e-skills install for it: it copies every skill and Claude Code would then load each one twice.`);
    if (report.requirements.some(entry => entry.component === 'project' || entry.component === 'official_agent')) report.next_steps.push(`What is still missing is project setup for test generation. ${installCommand} sets it up but also copies the skills to the user-level paths; if you run it, keep either the plugin or those copies so that each skill loads once. Add --dry-run to preview it first.`);
  } else if (!differingOwn.length && report.requirements.length) report.next_steps.push(`Run ${installCommand} to set up what is missing; add --dry-run to preview it first.`);
  const reviewer = installed.find(entry => entry.name === 'e2e-reviewer' && entry.required && entry.status !== 'CURRENT' && !entry.satisfied_by);
  if (reviewer && !pluginMode && !reviewer.satisfied_by && reviewer.status !== 'FOREIGN_OR_MODIFIED' && !fromPlugin.has('e2e-reviewer')) report.next_steps.push(`e2e-reviewer is ${reviewer.status} at ${reviewer.path}: the generator reports its scanner gate as skipped and the work as not complete until it is installed with ${npxCommand(`install --host ${opts.host}`)}.`);
  if (opts.project) {
    const layout = report.playwright_config;
    if (layout.status === 'IN_SUBDIRECTORIES') report.next_steps.push('No playwright.config.* in --project; rerun doctor with --project set to the package that owns one of the listed candidates (monorepo).');
    if (layout.status === 'MULTIPLE') report.next_steps.push('Several playwright.config.* files were found; name the one the generator should use.');
    if (report.lint.eslint_plugin_playwright === 'NOT_LISTED') report.next_steps.push('Optional: eslint-plugin-playwright is not listed in the owning package; its recommended configuration, scoped to E2E files, can be added in a separate setup task. Generation and the bundled scanner do not need it.');
    if (report.lint.eslint_plugin_playwright === 'LISTED') report.next_steps.push('Optional: eslint-plugin-playwright is listed; enable its recommended preset for E2E files rather than installing it again.');
  }
  // The installer refuses a project without its Playwright dependencies, so that step comes first.
  if (opts.project && report.project.status === 'DEPENDENCIES_MISSING') report.next_steps.unshift("Install the project's Playwright dependencies and review its playwright.config.* using the official Playwright setup guidance; doctor installs nothing. Do this before any install step below.");
  if (report.mcp_configuration.some(entry => entry.scope === 'user' && entry.status === 'CONFIGURED_UNVERIFIED')) report.next_steps.push('User-scoped playwright-test configuration was found. The project status describes the installer-managed project config only; verify the active host configuration before changing setup.');
  report.capabilities = capabilityReadiness(report, root);
  report.session_configuration = sessionConfiguration(report, opts, env, setup, parseToml);
  const reviewConfigurationChecks = report.session_configuration.checks.filter(entry => entry.status !== 'ENABLED' && (!entry.skill || entry.skill === 'e2e-reviewer'));
  if (report.session_configuration.status === 'CHECK_REQUIRED') report.next_steps.push('Observed host configuration needs a session check: inspect session_configuration.checks for disabled, invalid or unreadable settings at the exact reported paths. A file directive is not proof of the effective running configuration; verify project trust and overrides in the selected host. Doctor changed nothing.');
  if (report.capabilities.review.status === 'FILES_READY' && reviewConfigurationChecks.length) report.next_steps.push('The reviewer files and scanner runtime passed their checks, but observed host configuration needs verification before invoking the reviewer. Use session_configuration.checks and required_probes; do not reinstall or restart automatically.');
  else if (report.capabilities.review.status === 'FILES_READY') report.next_steps.push('The reviewer files and scanner runtime are ready for a read-only review. Generation-only requirements do not block it. If a review was already requested, invoke e2e-reviewer now without asking again; verify the skill is available in this session.');
  else report.next_steps.push('Scanner-backed review is blocked by capabilities.review.blockers; resolve only those named runtime or reviewer items first. Do not overwrite or delete existing skill copies automatically.');
  report.next_steps.push('Restart the selected host only if this session cannot load the installed skill or after a configuration change that requires it. If restarting, carry forward the absolute project and E2E folder paths, host, installed release, completed steps, scan status and limitations in a copyable read-only continuation prompt. Installation and scanning alone do not complete a review. For generation, review MCP approvals and session tools and verify browser availability separately.');
  return report;
}
// A short plain-language reading of the doctor report for the terminal. The JSON on stdout stays
// the complete record; this goes to stderr so `doctor | jq` keeps working.
export function doctorSummary(report, home = null) {
  const short = target => home && (target === home || target.startsWith(home + path.sep)) ? '~' + target.slice(home.length) : target;
  const words = { CURRENT: 'matches this package', MISSING: 'not installed', FOREIGN_OR_MODIFIED: 'differs from this package' };
  const lines = [], required = report.skills.filter(entry => entry.required || entry.status === 'FOREIGN_OR_MODIFIED');
  const blocking = report.requirements.length + (report.server_check && report.server_check.status !== 'SERVER_VERIFIED' ? 1 : 0);
  lines.push(`e2e-skills doctor (${report.host === 'claude' ? 'Claude Code' : 'Codex'}): ${blocking ? `${blocking} item(s) need attention (exit 1)` : 'nothing missing in the files doctor can read (exit 0)'}. The JSON above is the full report.`);
  if (report.capabilities) for (const [name, capability] of Object.entries(report.capabilities)) lines.push(`${name}: ${capability.status}${capability.blockers.length ? ` (${capability.blockers.map(entry => entry.component + ': ' + entry.status).join('; ')})` : '; session loading remains UNKNOWN'}.`);
  if (report.session_configuration) {
    lines.push(`Session configuration: ${report.session_configuration.status}; effective running session UNKNOWN.`);
    for (const entry of report.session_configuration.checks) lines.push(`  ${entry.scope} ${entry.skill ?? entry.plugin ?? 'configuration'}: ${entry.status} at ${short(entry.path)}${entry.skill_path ? ` (skill ${short(entry.skill_path)})` : ''}.`);
    lines.push('Session probes NOT_RUN: load and invoke the installed reviewer read-only; for generation also verify official roles, MCP tools, approvals and browser startup.');
  }
  lines.push('Skills:');
  for (const name of [...new Set(required.map(entry => entry.name))]) {
    const satisfied = required.find(entry => entry.name === name && entry.satisfied_by);
    const plugin = (report.plugin_skills ?? []).find(entry => entry.name === name);
    // A path the plugin makes unnecessary is not worth listing as "not installed".
    const copies = required.filter(entry => entry.name === name && !entry.satisfied_by && !(plugin && entry.status === 'MISSING')), states = [...new Set(copies.map(entry => entry.status))];
    const detail = states.map(status => {
      const group = copies.filter(entry => entry.status === status), versions = [...new Set(group.map(entry => entry.installed_version).filter(Boolean))];
      return `${words[status] ?? status}${status === 'FOREIGN_OR_MODIFIED' ? ` (installed ${versions.join(', ') || 'unknown version'}, bundled ${group[0].bundled_version ?? 'unknown'}; still loads)` : ''}: ${group.map(entry => short(entry.path)).join(', ')}`;
    });
    const provided = plugin ? `provided by the Claude Code plugin (${plugin.version ?? 'unknown version'}${plugin.version !== plugin.bundled_version ? `, this package bundles ${plugin.bundled_version ?? 'unknown version'}; update the plugin` : ''}): ${short(plugin.path)}` : null;
    if (satisfied) lines.push(`  ${name}: ${detail.join('; ')} (nothing in ${short(path.dirname(satisfied.path))}, which only Codex reads; Claude Code does not need it)`);
    else if (plugin) lines.push(`  ${name}: ${detail.length ? detail.join('; ') + '; also ' : ''}${provided}`);
    else lines.push(`  ${name}: ${detail.join('; ')}`);
  }
  if (report.project_agents) {
    const absent = report.official_agents.filter(entry => entry.status !== 'PRESENT_UNVERIFIED').map(entry => entry.role);
    lines.push(`Test generation only (review and debugging do not need this): official Playwright agents ${absent.length ? `not found for ${absent.join(', ')}; run npx --no-install playwright init-agents --loop=${report.host} in the project` : 'found'}.`);
    if (!['CURRENT', 'NOT_REQUESTED'].includes(report.project.status)) lines.push(`  Project ${report.project.status}${report.project.detail ? ': ' + report.project.detail : ''}.`);
    if (report.server_check) lines.push(`  MCP server check: ${report.server_check.status}.`);
  }
  if (report.scanner_node) lines.push(`Scanner Node.js 22+: ${report.scanner_node.status === 'FOUND' ? `${report.scanner_node.path} (${report.scanner_node.source})` : report.scanner_node.status === 'MISSING' ? 'not found; see Next' : 'E2E_SKILLS_NODE_BIN rejected; see Next'}.`);
  if (report.warnings.length) lines.push(`Warnings (do not change the exit status): ${report.warnings.length}; see "warnings" in the JSON.`);
  lines.push('Next:');
  report.next_steps.forEach((step, index) => lines.push(`  ${index + 1}. ${step}`));
  lines.push('Doctor reads files only. It cannot see a running agent session, so session tools, approvals and the browser are always UNKNOWN.');
  // Home becomes ~ in every line, except inside double quotes, where the shell would not expand it.
  const tilde = home ? new RegExp('(?<!")' + home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=/|$|[\\s.,;:)])', 'g') : null;
  return lines.map(line => tilde ? line.replace(tilde, '~') : line).join('\n');
}
export function guidanceText(key, root = path.resolve(here, '../guidance')) {
  const { name, sha256 } = GUIDANCE[key], bytes = fs.readFileSync(path.join(root, name + '.txt'));
  if (hash(bytes) !== sha256) throw Error(`bundled ${name} text does not match its pinned SHA-256; reinstall the package`);
  return bytes.toString('utf8');
}
const MARKER = /^<!-- (\/?)e2e-skills:([a-z0-9-]+)(?: sha256=([0-9a-f]{64}))? -->\r?$/gm;
export function markedBlocks(content) {
  // Every marker-like comment must be an exact whole-line marker; anything else fails closed.
  const markers = [...content.matchAll(MARKER)], names = new Set(Object.values(GUIDANCE).map(entry => entry.name)), blocks = new Map();
  if (markers.length !== (content.match(/<!--\s*\/?\s*e2e-skills:/g)?.length ?? 0)) throw Error('malformed e2e-skills marker line');
  let open = null;
  for (const marker of markers) {
    const [line, close, name, digest] = marker;
    if (!names.has(name) || Boolean(close) === Boolean(digest)) throw Error(`malformed e2e-skills marker: ${line.trim()}`);
    if (!close) {
      if (open) throw Error(`nested e2e-skills marker inside ${open[2]}: ${name}`);
      if (blocks.has(name)) throw Error(`duplicate e2e-skills block: ${name}`);
      open = marker;
    } else {
      if (!open || open[2] !== name) throw Error(`e2e-skills end marker without its start: ${name}`);
      blocks.set(name, { start: open.index, end: marker.index + line.replace(/\r$/, '').length, inner: content.slice(open.index + open[0].length + 1, marker.index), digest: open[3] });
      open = null;
    }
  }
  if (open) throw Error(`e2e-skills start marker without its end: ${open[2]}`);
  return blocks;
}
export function planGuidance(content, texts) {
  let next = content;
  const blocks = Object.entries(texts).map(([key, text]) => {
    const { name } = GUIDANCE[key], sha256 = hash(text);
    const block = `<!-- e2e-skills:${name} sha256=${sha256} -->\n${text}<!-- /e2e-skills:${name} -->`;
    const existing = markedBlocks(next).get(name);
    let status = 'CURRENT';
    if (!existing) { next += (next === '' || next.endsWith('\n\n') ? '' : next.endsWith('\n') ? '\n' : '\n\n') + block + '\n'; status = 'ADDED'; }
    else if (existing.inner !== text || existing.digest !== sha256) { next = next.slice(0, existing.start) + block + next.slice(existing.end); status = 'UPDATED'; }
    return { name, sha256, status, text: block + '\n' };
  });
  return { content: next, blocks };
}
function writeAtomic(target, content, before) {
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.e2e-skills-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    const fd = fs.openSync(temporary, 'wx', before ? before.mode & 0o777 : 0o666);
    try { fs.writeFileSync(fd, content); if (before) fs.fchmodSync(fd, before.mode & 0o777); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    const now = exists(target) ? fs.lstatSync(target) : null;
    if (Boolean(now) !== Boolean(before) || (now && ['dev', 'ino', 'size', 'mtimeMs'].some(key => now[key] !== before[key]))) throw Error(`instruction file changed during update; nothing written: ${target}`);
    // A new file is linked without replacement so a concurrently created file is never overwritten.
    if (before) fs.renameSync(temporary, target); else { fs.linkSync(temporary, target); fs.rmSync(temporary); }
  } catch (error) { fs.rmSync(temporary, { force: true }); throw error; }
}
export function guidance(opts, root) {
  const project = fs.realpathSync(opts.project);
  if (!fs.statSync(project).isDirectory()) throw Error('--project is not a directory');
  const target = path.join(project, opts.host === 'claude' ? 'CLAUDE.md' : 'AGENTS.md');
  const before = exists(target) ? fs.lstatSync(target) : null;
  if (before?.isSymbolicLink()) throw Error(`refusing symlinked instruction file: ${target}`);
  if (before && !before.isFile()) throw Error(`instruction file is not a regular file: ${target}`);
  if (before && (before.nlink > 1 || fs.realpathSync(target) !== target)) throw Error(`instruction file resolves outside the project or has other hard links: ${target}`);
  const raw = before ? fs.readFileSync(target) : Buffer.alloc(0), content = raw.toString('utf8');
  if (!Buffer.from(content, 'utf8').equals(raw)) throw Error(`instruction file is not valid UTF-8: ${target}`);
  markedBlocks(content);
  const plan = planGuidance(content, Object.fromEntries(['memo', 'policy'].filter(key => opts[key]).map(key => [key, guidanceText(key, root)])));
  const changed = plan.content !== content;
  if (changed && !opts.dryRun) writeAtomic(target, plan.content, before);
  return {
    host: opts.host, project, target, dry_run: opts.dryRun,
    file: !before ? 'CREATED' : changed ? 'UPDATED' : 'CURRENT',
    blocks: plan.blocks.map(({ text, ...entry }) => ({ ...entry, status: before ? entry.status : 'CREATED', ...(opts.dryRun && entry.status !== 'CURRENT' ? { text } : {}) })),
    next_steps: [opts.dryRun ? 'Dry run: no files changed. Rerun without --dry-run to write the listed blocks.' : 'Review the instruction file; the text between the markers is the unchanged documented text.', 'Check your own tests as the memo and policy documents describe.'],
  };
}
/** One plain stderr line for people; the JSON report on stdout is unchanged. */
export function guidanceSummary(report) {
  const names = report.blocks.map(block => block.name).join(' and ');
  const file = path.basename(report.target);
  const pending = report.blocks.filter(block => block.status !== 'CURRENT').map(block => block.name).join(' and ');
  if (!pending) return `No change: ${file} already holds the current ${names} text (${report.target}).`;
  const action = report.file === 'CREATED' ? 'create' : 'update';
  if (report.dry_run) return `Dry run: nothing was written. Without --dry-run this would ${action} ${file} with the ${pending} text shown above (${report.target}).`;
  return `${action === 'create' ? 'Created' : 'Updated'} ${file} with the ${pending} text (${report.target}). Your coding agent reads this file at the start of a session; text outside the e2e-skills markers was not touched.`;
}
export async function main(args = process.argv.slice(2), hooks = {}) {
  const [command, ...rest] = args;
  if (!command || command === '--help' || command === '-h') { console.log(HELP); return 0; }
  if (command === '--version' || command === '-V') { console.log(JSON.parse(fs.readFileSync(path.join(here, '../package.json'), 'utf8')).version); return 0; }
  if (command === 'scan' && rest.some(arg => arg === '--help' || arg === '-h')) { console.log(SCAN_HELP.trimEnd()); return 0; }
  if (command === 'scan' || command === 'check') {
    // `scan` always means the installed scan contract, so a missing PATH or a
    // mistyped flag is reported against this command; an explicit mode is kept.
    const modes = ['--scan', '--experimental-focused', '--experimental-static', '--bounded-static', '--check-report'];
    const forwarded = command === 'scan' && !rest.some(arg => modes.includes(arg)) ? ['--scan', ...rest] : rest;
    const result = (hooks.spawnSync ?? spawnSync)(process.execPath, [path.join(here, command === 'scan' ? 'cli.mjs' : 'check-cli.mjs'), ...forwarded], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.signal) { process.kill(process.pid, result.signal); return 2; }
    return result.status ?? 2;
  }
  if (!['install', 'doctor', 'guidance'].includes(command)) throw Error(`unknown command: ${command}`);
  const opts = await parse(rest, command);
  if (!opts) return 0;
  if (opts.project && !exists(opts.project)) throw Error(`Project path not found: ${JSON.stringify(opts.project)}. Pass an existing project directory with --project.`);
  if (command === 'guidance') { const report = guidance(opts, hooks.guidanceRoot); console.log(JSON.stringify(report, null, 2)); console.error('\n' + guidanceSummary(report)); return 0; }
  requireSetupNode(hooks.nodeVersion);
  const root = verifyRuntime(hooks.runtimeRoot);
  const setup = await import(pathToFileURL(path.join(root, 'scripts/dev/setup.mjs')).href);
  const env = setup.canonicalEnv((hooks.cleanEnv ?? setup.cleanEnv)());
  if (command === 'doctor') {
    const report = await doctor(root, setup, { ...opts, nodeOverride: process.env.E2E_SKILLS_NODE_BIN ?? '', scannerNode: hooks.scannerNode }, env, hooks.checkSetup);
    console.log(JSON.stringify(report, null, 2));
    console.error('\n' + doctorSummary(report, env.HOME));
    return report.requirements.length || (opts.checkServer && report.server_check.status !== 'SERVER_VERIFIED') ? 1 : 0;
  }
  const foreign = skillStatus(root, opts.host, env).find(entry => entry.status === 'FOREIGN_OR_MODIFIED');
  if (foreign) throw Error(`existing skill is foreign or modified (installed ${skillVersion(foreign.path) ?? 'unknown version'}, this package bundles ${skillVersion(path.join(root, 'skills', foreign.name)) ?? 'unknown version'}); install never overwrites it. Keep it as it is, or move that directory away and rerun install: ${foreign.path}`);
  const installArgs = ['--host', opts.host, ...(opts.project ? ['--project', opts.project] : []), ...(opts.dryRun ? ['--dry-run'] : [])];
  return setup.main(installArgs, { ...hooks, cleanEnv: () => env, nextCommand: npxCommand('doctor').split(' ') });
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); } catch (error) { console.error('e2e-skills: ' + error.message); process.exitCode = 2; }
}
