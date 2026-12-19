// SPDX-License-Identifier: Apache-2.0
// Run-level checks that no spec file shows:
//   #3  a CI step or package.json script that ignores the E2E run's failure;
//   #11 a statically declared spec selection that leaves existing spec files out.
// Reads GitHub Actions workflow YAML, package.json scripts and literal config
// fields only. It never executes project configuration, scripts or workflows.
import fs from 'node:fs';
import path from 'node:path';
import { ts } from './source.mjs';
import { applyJustified } from './justified.mjs';
import { demoteToReviewHint } from './review-hints.mjs';

const MAX_BYTES = 1024 * 1024;
const WALK_LIMIT = 20000;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', 'playwright-report', 'test-results', '.next']);
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const CODE_EXTENSIONS = ['.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs', '.mts', '.cts'];
const SCAFFOLD = /(?:^|\/)(?:examples?|1-getting-started|2-advanced-examples)\//;
const SPEC_LIKE = /\.(?:spec|test|cy|e2e)\.[cm]?[jt]sx?$/;
const GATING = new Set(['push', 'pull_request', 'pull_request_target', 'merge_group', 'schedule']);
const PLAYWRIGHT_DEFAULT_MATCH = '**/*.@(spec|test).?(c|m)[jt]s?(x)';
const CYPRESS_DEFAULT_SPEC = 'cypress/e2e/**/*.cy.{js,jsx,ts,tsx}';
const CYPRESS_DEFAULT_EXCLUDE = '*.hot-update.js';
const PACKAGE_BUILTINS = new Set(['install', 'i', 'add', 'remove', 'rm', 'uninstall', 'exec', 'dlx', 'x', 'ci', 'why',
  'info', 'init', 'create', 'link', 'publish', 'pack', 'audit', 'outdated', 'upgrade', 'up', 'update', 'list', 'ls',
  'config', 'cache', 'set', 'version', 'workspace', 'workspaces', 'node', 'bin', 'store', 'import', 'rebuild', 'prune',
  'patch', 'dedupe', 'env', 'help', 'login', 'logout']);
const SCRIPT_RUNNERS = new Set(['start-server-and-test', 'server-test', 'run-s', 'run-p', 'npm-run-all', 'concurrently']);
const UNRESOLVED_FLAGS = /^(?:--prefix|-C|--dir|--cwd|--filter|-F|--workspace|-w|--workspaces|-ws|--recursive|-r)(?:=|$)/;

function readText(file) {
  let stat;
  try { stat = fs.lstatSync(file); } catch { return null; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES || fs.constants.O_NOFOLLOW === undefined) return null;
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const bytes = fs.readFileSync(fd);
    return bytes.includes(0) ? null : bytes.toString('utf8');
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// ---------- glob matching (the subset of minimatch the runners' defaults use) ----------

class UnsupportedGlob extends Error {}
function compileGlob(glob) {
  let i = 0;
  const special = /[.^$+()|{}[\]\\/]/;
  function alternatives(separator, close) {
    const result = [];
    for (;;) {
      result.push(sequence([separator, close]));
      if (glob[i] === separator) { i++; continue; }
      if (glob[i] === close) { i++; return result; }
      throw new UnsupportedGlob('unclosed group');
    }
  }
  function sequence(stops) {
    let out = '';
    while (i < glob.length) {
      const c = glob[i];
      if (stops.includes(c)) return out;
      if (c === '*' && glob[i + 1] === '*') {
        const start = i === 0 || glob[i - 1] === '/', slash = glob[i + 2] === '/', end = i + 2 === glob.length;
        if (start && (slash || end)) { i += slash ? 3 : 2; out += slash ? '(?:.*/)?' : '.*'; continue; }
        i += 2; out += '[^/]*'; continue;
      }
      if ('?@*+!'.includes(c) && glob[i + 1] === '(') {
        if (c !== '?' && c !== '@') throw new UnsupportedGlob('extglob');
        i += 2;
        out += `(?:${alternatives('|', ')').join('|')})${c === '?' ? '?' : ''}`;
        continue;
      }
      if (c === '*') { i++; out += '[^/]*'; continue; }
      if (c === '?') { i++; out += '[^/]'; continue; }
      if (c === '{') {
        i++;
        const options = alternatives(',', '}');
        if (options.length < 2) throw new UnsupportedGlob('brace range');
        out += `(?:${options.join('|')})`;
        continue;
      }
      if (c === '[') {
        const close = glob.indexOf(']', i + 2);
        let body = close < 0 ? '' : glob.slice(i + 1, close);
        if (!body || /[\\[/]/.test(body)) throw new UnsupportedGlob('class');
        if (body[0] === '!') body = '^' + body.slice(1);
        out += `[${body}]`; i = close + 1; continue;
      }
      if (c === '\\') throw new UnsupportedGlob('escape');
      out += c === '/' ? '/' : special.test(c) ? '\\' + c : c;
      i++;
    }
    return out;
  }
  const body = sequence([]);
  if (i !== glob.length) throw new UnsupportedGlob('trailing');
  return body;
}
function matcher(patterns, { prefixAny = false, nocase = false, matchBase = false } = {}) {
  const list = (Array.isArray(patterns) ? patterns : [patterns]).map(pattern => {
    let glob = pattern.replace(/\/{2,}/g, '/').replace(/^\.\//, '');
    if (prefixAny && !glob.startsWith('**/')) glob = '**/' + glob;
    const base = matchBase && !glob.includes('/');
    return { base, regex: new RegExp(`^${compileGlob(glob)}$`, nocase ? 'i' : '') };
  });
  return file => list.some(({ base, regex }) => regex.test(base ? path.posix.basename(file) : file));
}

// ---------- spec selection (#11) ----------

function walkFiles(root) {
  const files = [];
  let visited = 0, truncated = false;
  (function visit(dir) {
    if (truncated) return;
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (++visited > WALK_LIMIT) { truncated = true; return; }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) visit(full); }
      else if (entry.isFile() && !/\.d\.[cm]?ts$/.test(entry.name)) files.push(full);
    }
  })(root);
  return { files, truncated };
}

const SELECTION_FIELDS = {
  playwright: ['testDir', 'testMatch', 'testIgnore'],
  cypress: ['specPattern', 'excludeSpecPattern'],
};
const OBJECT_UNKNOWNS = new Set(['CONFIG_PARSE_INVALID', 'CONFIG_COMPLEXITY_LIMIT', 'CONFIG_DYNAMIC_OBJECT', 'CONFIG_SPREAD_UNRESOLVED',
  'CONFIG_PROPERTY_UNSUPPORTED', 'CONFIG_EXPORT_UNRESOLVED', 'CONFIG_CALL_UNRESOLVED', 'CONFIG_READ_UNAVAILABLE', 'CONFIG_FORMAT_UNSUPPORTED']);

// How often each selection key is named in the file, outside a Cypress
// `component` block. A second mention (a project override, an assignment, a
// computed copy) means the literal top-level value may not be the one used.
function keyMentions(text, file, keys) {
  const counts = Object.fromEntries(keys.map(key => [key, 0]));
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let opaque = false;
  const named = (node, name) => ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === name;
  (function visit(node) {
    if (named(node, 'component')) return;
    // A project built from an imported object or a spread can carry its own
    // selection keys; `...devices['Desktop Chrome']` is browser options only.
    if (named(node, 'projects')) {
      const value = node.initializer;
      opaque ||= !ts.isArrayLiteralExpression(value) || value.elements.some(element => !ts.isObjectLiteralExpression(element) ||
        element.properties.some(property => ts.isSpreadAssignment(property)));
    }
    if (named(node, 'use')) return;
    if ((ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isPrivateIdentifier(node)) &&
        Object.hasOwn(counts, node.text)) counts[node.text]++;
    ts.forEachChild(node, visit);
  })(source);
  return { counts, opaque };
}

function commentNear(lines, line) {
  const own = lines[line - 1] ?? '';
  const above = (lines[line - 2] ?? '').trim();
  return /\/\/|\/\*/.test(own.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""')) || /^(?:\/\/|\/\*|\*)/.test(above);
}

function otherRunnerConfig(files, framework, configPath) {
  return files.some(file => file !== configPath && new RegExp(`^${framework}(?:[.-][\\w-]+)*\\.config(?:[.-][\\w-]+)*\\.[cm]?[jt]s$`).test(path.basename(file)));
}

function specSelection({ configurationAnalysis, sources, projectRoot, runsWithOverride }) {
  const findings = [], unresolved = [];
  const records = (configurationAnalysis?.configurations ?? []).filter(record => ['playwright', 'cypress'].includes(record.framework));
  if (!records.length) return { findings, suppressed: [], unresolved };
  const walks = new Map();
  const walkOf = dir => { if (!walks.has(dir)) walks.set(dir, walkFiles(dir)); return walks.get(dir); };
  for (const record of records) {
    const keys = SELECTION_FIELDS[record.framework];
    const prefix = record.framework === 'cypress' ? 'e2e.' : '';
    const observed = new Map((record.observations ?? []).filter(item => keys.some(key => item.field === prefix + key)).map(item => [item.field.slice(prefix.length), item]));
    const text = sources?.get(record.path)?.toString('utf8') ?? readText(record.path);
    if (text === null) continue;
    const { counts: mentions, opaque } = keyMentions(text, record.path, keys);
    if (!keys.some(key => mentions[key] > 0)) continue;
    const objectUnknown = (record.unknowns ?? []).some(item => OBJECT_UNKNOWNS.has(item.code) || ['projects', 'e2e'].includes(item.field) && item.code !== 'CONFIG_NESTED_OR_RUNTIME_SCOPE');
    const problem = opaque ? 'projects' : keys.find(key => (record.unknowns ?? []).some(item => item.field === prefix + key) ||
      (observed.has(key) ? mentions[key] !== 1 : mentions[key] > 0) || (!observed.has(key) && objectUnknown));
    if (problem) {
      const location = observed.get(problem)?.location ?? (record.unknowns ?? []).find(item => item.field === prefix + problem)?.location;
      unresolved.push({ code: 'SPEC_SELECTION_UNRESOLVED', file: record.path, field: prefix + problem, ...(location ? { line: location.line } : {}) });
      continue;
    }
    const base = record.baseDirectory;
    const value = key => observed.get(key)?.value;
    const lines = text.split('\n');
    let include, exclude, includeKey, excludeKey, searchRoot, relative;
    try {
      if (record.framework === 'playwright') {
        const testDir = path.resolve(base, value('testDir') ?? '.');
        if (projectRoot && path.relative(projectRoot, testDir).startsWith('..')) { unresolved.push({ code: 'SPEC_SELECTION_OUTSIDE_PROJECT', file: record.path, field: 'testDir' }); continue; }
        searchRoot = testDir;
        relative = file => file.split(path.sep).join('/').replace(/^\//, '');
        include = matcher(value('testMatch') ?? PLAYWRIGHT_DEFAULT_MATCH, { prefixAny: true, nocase: true });
        exclude = value('testIgnore') === undefined ? () => false : matcher(value('testIgnore'), { prefixAny: true, nocase: true });
        includeKey = 'testMatch'; excludeKey = 'testIgnore';
      } else {
        searchRoot = base;
        relative = file => path.relative(base, file).split(path.sep).join('/');
        include = matcher(value('specPattern') ?? CYPRESS_DEFAULT_SPEC);
        exclude = matcher(value('excludeSpecPattern') ?? CYPRESS_DEFAULT_EXCLUDE, { matchBase: true });
        includeKey = 'specPattern'; excludeKey = 'excludeSpecPattern';
      }
    } catch (error) {
      if (!(error instanceof UnsupportedGlob)) throw error;
      unresolved.push({ code: 'SPEC_SELECTION_GLOB_UNSUPPORTED', file: record.path });
      continue;
    }
    // Walk the config directory (and a testDir outside it), not the whole repository.
    const walk = walkOf(path.relative(base, searchRoot).startsWith('..') ? searchRoot : base);
    if (walk.truncated) { unresolved.push({ code: 'SPEC_SELECTION_WALK_LIMIT', file: record.path }); continue; }
    // Selection counts every file (a `*.feature` pattern selects feature files);
    // only code files are reported as specs left out.
    const everything = walk.files.filter(file => !path.relative(searchRoot, file).startsWith('..'));
    const inRoot = everything.filter(file => CODE.test(file));
    const selected = everything.filter(file => include(relative(file)) && !exclude(relative(file)));
    const display = file => path.relative(projectRoot ?? base, file).split(path.sep).join('/');
    const evidence = list => ({ count: list.length, files: list.slice(0, 5).map(display) });
    const push = (variant, key, list, extra = {}) => {
      const location = observed.get(key).location;
      findings.push({ patternId: '#11', severity: 'P2', disposition: 'candidate', origin: 'ast', variant,
        file: record.path, line: location.line, column: location.column, evidence: { kind: variant, field: prefix + key, ...evidence(list), ...extra } });
    };
    if (observed.has(includeKey)) {
      // A spec whose name matches the pattern except for its extension: a
      // `*.cy.js` pattern next to `.cy.ts` specs.
      const swapped = inRoot.filter(file => !include(relative(file)) && !exclude(relative(file)) &&
        CODE_EXTENSIONS.some(extension => {
          // .ts against .tsx (or .js against .jsx) is usually a component spec, not a typo.
          const own = path.extname(file);
          if (own.replace(/x$/, '') === extension.replace(/x$/, '')) return false;
          return include(relative(file.slice(0, -own.length) + extension));
        }));
      if (swapped.length) push('spec-pattern-extension-mismatch', includeKey, swapped, { selected: selected.length });
      else if (!selected.length) {
        const specs = inRoot.filter(file => SPEC_LIKE.test(file));
        if (specs.length) push('spec-pattern-matches-nothing', includeKey, specs);
      }
    }
    if (observed.has(excludeKey) && !commentNear(lines, observed.get(excludeKey).location.line) &&
        !otherRunnerConfig(walkOf(base).files, record.framework, record.path) && !runsWithOverride.has(record.framework)) {
      // Spec-named files only, and not the example specs a Cypress scaffold adds.
      const dropped = inRoot.filter(file => SPEC_LIKE.test(file) && !SCAFFOLD.test(relative(file)) && include(relative(file)) && exclude(relative(file)));
      if (dropped.length) push('spec-pattern-ignores-spec', excludeKey, dropped, { selected: selected.length });
    }
  }
  const justified = [], suppressed = [];
  for (const file of new Set(findings.map(item => item.file))) {
    const text = sources?.get(file) ?? Buffer.from(readText(file) ?? '');
    const result = applyJustified(text, file, findings.filter(item => item.file === file));
    justified.push(...result.findings); suppressed.push(...result.suppressed);
  }
  return { findings: justified, suppressed, unresolved };
}

// ---------- workflow and package.json scripts (#3) ----------

function yamlLines(text) {
  return text.split('\n').map((raw, index) => {
    const line = raw.replace(/\r$/, '');
    const indent = line.match(/^ */)[0].length;
    const body = line.slice(indent);
    return { n: index + 1, raw: line, indent, body, blank: !body.trim() || body.startsWith('#') };
  });
}
function stripComment(value) {
  value = value.trim();
  if (/^["']/.test(value)) {
    const quote = value[0], close = value.indexOf(quote, 1);
    return close > 0 ? value.slice(1, close) : value;
  }
  return value.replace(/\s+#.*$/, '').trim();
}
function keyValue(body) {
  const match = /^(?:"([^"]+)"|'([^']+)'|([^\s"'#:-][^:#]*?|-[^\s:#][^:#]*?))\s*:(?:\s+(.*))?$/.exec(body);
  return match ? { key: (match[1] ?? match[2] ?? match[3]).trim(), value: match[4] === undefined ? '' : match[4] } : null;
}
function entries(lines, from = 0, to = lines.length) {
  let depth = -1;
  for (let i = from; i < to; i++) if (!lines[i].blank) { depth = lines[i].indent; break; }
  const result = [];
  if (depth < 0) return result;
  for (let i = from; i < to; i++) {
    const line = lines[i];
    if (line.blank || line.indent !== depth || line.body.startsWith('- ') || line.body === '-') continue;
    const pair = keyValue(line.body);
    if (!pair) continue;
    let end = i + 1;
    while (end < to && (lines[end].blank || lines[end].indent > depth || lines[end].indent === depth && /^-(?:\s|$)/.test(lines[end].body))) end++;
    result.push({ ...pair, index: i, start: i + 1, end });
  }
  return result;
}
// Each `- ` item of a sequence, as a line list whose first key sits at the
// column after the dash, so `entries` can read it like any mapping.
function items(lines, from, to) {
  let depth = -1;
  for (let i = from; i < to; i++) if (!lines[i].blank) { depth = lines[i].indent; break; }
  const result = [];
  let current = null;
  for (let i = from; i < to; i++) {
    const line = lines[i];
    if (!line.blank && line.indent === depth && /^-(?:\s|$)/.test(line.body)) {
      const rest = line.body.replace(/^-\s*/, '');
      current = [{ ...line, indent: depth + (line.body.length - rest.length), body: rest, blank: !rest.trim() }];
      result.push(current);
    } else if (current) current.push(line);
  }
  return result;
}
function scalar(lines, entry) {
  const value = entry.value.trim();
  if (/^[|>][-+0-9]*\s*(?:#.*)?$/.test(value)) {
    const body = [];
    for (let i = entry.start; i < entry.end; i++) body.push({ n: lines[i].n, text: lines[i].raw.trim() });
    if (value[0] !== '>') return body.filter(item => item.text);
    const words = body.filter(item => item.text);
    return words.length ? [{ n: words[0].n, text: words.map(item => item.text).join(' ') }] : [];
  }
  const parts = [{ n: lines[entry.index].n, text: stripComment(value) }];
  for (let i = entry.start; i < entry.end; i++) if (!lines[i].blank) parts[0].text += ' ' + lines[i].raw.trim();
  return parts.filter(item => item.text);
}
function field(list, key) { return list.find(item => item.key === key); }
function triggers(lines, top) {
  const on = top.find(item => ['on', 'true'].includes(item.key));
  if (!on) return new Set();
  const inline = stripComment(on.value);
  if (inline) return new Set(inline.replace(/^\[|\]$/g, '').split(',').map(item => item.trim().replace(/^["']|["']$/g, '')).filter(Boolean));
  const keys = entries(lines, on.start, on.end).map(item => item.key);
  const listed = items(lines, on.start, on.end).map(item => stripComment(item[0].body));
  return new Set([...keys, ...listed]);
}

// Split one shell line at `||`, `&&`, `;` and `|` outside quotes.
function segments(text) {
  const result = [];
  let start = 0, quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; else if (c === '\\' && quote === '"') i++; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) { result.push({ text: text.slice(start, i), op: null }); return result; }
    const two = text.slice(i, i + 2);
    const op = two === '||' || two === '&&' ? two : c === ';' || c === '|' ? c : null;
    if (op) { result.push({ text: text.slice(start, i), op }); i += op.length - 1; start = i + 1; }
  }
  result.push({ text: text.slice(start), op: null });
  return result;
}
function logicalLines(parts) {
  const result = [];
  let pending = null;
  for (const part of parts) {
    if (/^\s*#/.test(part.text)) continue;
    const text = part.text.replace(/\\$/, '');
    pending = pending ? { n: pending.n, text: pending.text + ' ' + text } : { n: part.n, text };
    if (!/\\$/.test(part.text)) { result.push(pending); pending = null; }
  }
  if (pending) result.push(pending);
  return result;
}

const DIRECT = /(?:^|[\s/"'`(])(?:playwright\s+test|cypress\s+run)(?=\s|$|["'`)])/;
function directRun(text) {
  return DIRECT.test(text) && !/\s--(?:list|help)\b|\s-h(?:\s|$)/.test(text);
}
const unquote = token => token.replace(/^["']|["']$/g, '');
// Script names a segment runs through a package manager, or null when the
// segment uses a workspace or directory flag this check does not resolve.
function scriptCalls(text, scripts) {
  let tokens = text.trim().split(/\s+/).map(unquote).filter(Boolean);
  while (tokens.length && (/^[A-Za-z_][\w]*=/.test(tokens[0]) || ['env', 'cross-env', 'dotenv', 'time', 'xvfb-run', '--', 'sudo', 'exec'].includes(tokens[0]) ||
    /^-/.test(tokens[0]) && tokens.length > 1)) tokens = tokens.slice(1);
  const [tool, ...rest] = tokens;
  if (!tool) return [];
  if (SCRIPT_RUNNERS.has(tool)) return rest.map(item => item.replace(/^npm:/, '')).filter(name => Object.hasOwn(scripts, name));
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(tool)) return [];
  const args = [];
  for (const token of rest) {
    if (UNRESOLVED_FLAGS.test(token)) return null;
    if (!args.length && /^-/.test(token)) continue;
    args.push(token);
  }
  const [command, name] = args;
  if (!command) return [];
  if (['run', 'run-script', 'rr'].includes(command)) return name ? [name] : [];
  if (['test', 't', 'tst'].includes(command)) return ['test'];
  if (tool === 'npm') return command === 'start' ? ['start'] : [];
  return !PACKAGE_BUILTINS.has(command) && Object.hasOwn(scripts, command) ? [command] : [];
}

// What follows the E2E command on its line decides whether a failure is ignored.
function ignoreAfter(list, index, { exitZeroCounts }) {
  const here = list[index];
  if (here.op === '||') {
    const next = list[index + 1]?.text.trim() ?? '';
    const after = list.slice(index + 2).map(item => item.text).join(' ');
    if (/\bexit\s+(?:[1-9]|\$)|\bfalse\b/.test(after) && list[index + 1]?.op !== '||') return null;
    if (/^(?:true|:)$/.test(next)) return 'or-true';
    if (/^exit\s+0$/.test(next)) return 'or-exit-0';
    if (/^(?:echo|printf)\b/.test(next)) return /GITHUB_(?:OUTPUT|ENV)/.test(next) ? 'or-record' : 'or-echo';
  }
  if (here.op === ';' && exitZeroCounts && /^exit\s+0$/.test(list[index + 1]?.text.trim() ?? '')) return 'semicolon-exit-0';
  return null;
}

function analyzePackage(text) {
  let scripts = {};
  try { const json = JSON.parse(text); if (json && typeof json.scripts === 'object' && json.scripts) scripts = json.scripts; } catch { return null; }
  scripts = Object.fromEntries(Object.entries(scripts).filter(([, value]) => typeof value === 'string'));
  const lines = text.split('\n');
  const scriptsLine = lines.findIndex(line => /"scripts"\s*:/.test(line));
  const lineOf = name => {
    const key = JSON.stringify(name);
    const index = lines.findIndex((line, i) => i > scriptsLine && line.includes(`${key}:`) || i > scriptsLine && line.includes(`${key} :`));
    return index < 0 ? 1 : index + 1;
  };
  const memo = new Map();
  function info(name, stack = []) {
    if (memo.has(name)) return memo.get(name);
    if (stack.includes(name) || stack.length > 5 || !Object.hasOwn(scripts, name)) return { runs: false, open: false, ignores: [] };
    const result = { runs: false, open: false, ignores: [], passWithNoTests: false };
    for (const line of scripts[name].split(/\n/)) {
      const list = segments(line);
      list.forEach((segment, index) => {
        let runs = directRun(segment.text), open = runs;
        if (runs && /--pass-?[wW]ith-?[nN]o-?[tT]ests\b/.test(segment.text)) result.passWithNoTests = true;
        const nested = [];
        for (const called of scriptCalls(segment.text, scripts) ?? []) {
          const inner = info(called, [...stack, name]);
          if (inner.runs) { runs = true; open ||= inner.open; if (inner.passWithNoTests) result.passWithNoTests = true; nested.push(...inner.ignores); }
        }
        if (!runs) return;
        result.runs = true;
        const kind = ignoreAfter(list, index, { exitZeroCounts: true });
        if (kind && kind !== 'or-record') result.ignores.push({ script: name, kind });
        else {
          result.ignores.push(...nested);
          if (open) result.open = true;
        }
      });
    }
    memo.set(name, result);
    return result;
  }
  return { scripts, info, lineOf };
}

function parseWorkflow(text) {
  const lines = yamlLines(text);
  const top = entries(lines);
  const on = triggers(lines, top);
  const jobsEntry = field(top, 'jobs');
  const jobs = [];
  if (!jobsEntry) return { lines, on, jobs };
  for (const job of entries(lines, jobsEntry.start, jobsEntry.end)) {
    const fields = entries(lines, job.start, job.end);
    const steps = [];
    const stepsEntry = field(fields, 'steps');
    const defaults = field(fields, 'defaults');
    const defaultRun = defaults && field(entries(lines, defaults.start, defaults.end), 'run');
    const jobDirectory = defaultRun && field(entries(lines, defaultRun.start, defaultRun.end), 'working-directory');
    if (stepsEntry) for (const item of items(lines, stepsEntry.start, stepsEntry.end)) {
      const keys = entries(item);
      const get = key => field(keys, key);
      const withEntry = get('with');
      const withKeys = withEntry ? entries(item, withEntry.start, withEntry.end) : [];
      steps.push({ item, keys, get, with: key => field(withKeys, key), line: item[0].n, endLine: item.at(-1).n,
        directory: get('working-directory') ? stripComment(get('working-directory').value) : jobDirectory ? stripComment(jobDirectory.value) : null });
    }
    jobs.push({ id: job.key, line: lines[job.index].n, fields, steps, start: job.start, end: job.end,
      text: lines.slice(job.start, job.end).map(line => line.raw).join('\n') });
  }
  return { lines, on, jobs };
}

function justifiedAbove(lines, line) {
  return /^\s*#\s*JUSTIFIED:\s*\S/.test(lines[line - 2]?.raw ?? '');
}

function ciIgnores({ projectRoot }) {
  const findings = [], suppressed = [], runs = [];
  if (!projectRoot) return { findings, suppressed };
  const packages = new Map();
  const packageAt = directory => {
    const file = path.join(projectRoot, directory ?? '', 'package.json');
    if (path.relative(projectRoot, file).startsWith('..')) return null;
    if (!packages.has(file)) { const text = readText(file); packages.set(file, text === null ? null : { file, ...analyzePackage(text) }); }
    const result = packages.get(file);
    return result?.scripts ? result : null;
  };
  const workflowDir = path.join(projectRoot, '.github', 'workflows');
  let names = [];
  try { names = fs.readdirSync(workflowDir).filter(name => /\.ya?ml$/.test(name)).sort(); } catch { names = []; }
  for (const name of names.slice(0, 200)) {
    const file = path.join(workflowDir, name);
    const text = readText(file);
    if (text === null) continue;
    let workflow;
    try { workflow = parseWorkflow(text); } catch { continue; }
    const gating = [...workflow.on].some(event => GATING.has(event));
    for (const job of workflow.jobs) {
      const jobIgnore = field(job.fields, 'continue-on-error');
      const jobValue = jobIgnore ? stripComment(jobIgnore.value) : null;
      const jobChecked = workflow.jobs.some(other => other !== job && new RegExp(`needs\\.${job.id.replace(/[^\w-]/g, '')}\\.result|needs\\[['"]${job.id.replace(/[^\w-]/g, '')}['"]\\]\\.result`).test(other.text));
      job.steps.forEach((step, stepIndex) => {
        const id = step.get('id') && stripComment(step.get('id').value);
        const later = job.steps.slice(stepIndex + 1).map(other => other.item.map(line => line.raw).join('\n')).join('\n');
        const stepChecked = Boolean(id && new RegExp(`steps\\.${id.replace(/[^\w-]/g, '')}\\.(?:outcome|conclusion)`).test(later));
        const shell = step.get('shell') ? stripComment(step.get('shell').value) : 'bash';
        const uses = step.get('uses') ? stripComment(step.get('uses').value) : '';
        const invocations = [];
        let text = [];
        if (step.get('run') && /^(?:bash|sh)\b/.test(shell)) text = scalar(step.item, step.get('run'));
        else if (/^cypress-io\/github-action@/.test(uses)) {
          const command = step.with('command');
          const runTests = step.with('runTests') ?? step.with('run-tests');
          if (command) text = scalar(step.item, command);
          else if (!runTests || stripComment(runTests.value) !== 'false') invocations.push({ line: step.line, open: true, ignore: null, script: null });
        }
        let plusE = false;
        for (const logical of logicalLines(text)) {
          if (/^\s*set\s+[+]\w*e/.test(logical.text)) plusE = true;
          if (/^\s*set\s+-\w*e/.test(logical.text)) plusE = false;
          const list = segments(logical.text);
          list.forEach((segment, index) => {
            let runs = directRun(segment.text), open = runs, script = null, passWithNoTests = /--pass-?[wW]ith-?[nN]o-?[tT]ests\b/.test(segment.text) && runs;
            const pkg = packageAt(step.directory);
            for (const called of pkg ? scriptCalls(segment.text, pkg.scripts) ?? [] : []) {
              const info = pkg.info(called);
              if (!info.runs) continue;
              runs = true; open ||= info.open; script ??= { pkg, name: called, info };
              if (/--pass-?[wW]ith-?[nN]o-?[tT]ests\b/.test(segment.text) || info.passWithNoTests) passWithNoTests = true;
            }
            if (!runs) return;
            const ignore = ignoreAfter(list, index, { exitZeroCounts: plusE });
            invocations.push({ line: logical.n, open, ignore, script, passWithNoTests });
          });
        }
        if (!invocations.length) return;
        const stepIgnore = step.get('continue-on-error');
        const stepValue = stepIgnore ? stripComment(stepIgnore.value) : null;
        const sources = [];
        if (stepValue && stepValue !== 'false' && !stepChecked) sources.push({ kind: 'continue-on-error', line: step.item[stepIgnore.index].n, conditional: stepValue !== 'true' });
        if (jobValue && jobValue !== 'false' && !jobChecked) sources.push({ kind: 'job-continue-on-error', line: workflow.lines[jobIgnore.index].n, conditional: jobValue !== 'true' });
        for (const invocation of invocations) {
          const own = invocation.ignore && invocation.ignore !== 'or-record' ? [{ kind: invocation.ignore, line: invocation.line, conditional: false }] :
            invocation.ignore === 'or-record' ? [{ kind: invocation.ignore, line: invocation.line, conditional: true }] : [];
          const ignored = sources.length > 0 || own.length > 0 || !invocation.open;
          runs.push({ file, gating, ignored, invocation });
          for (const source of [...sources, ...own]) findings.push({ file, lines: workflow.lines, gating, source, invocation });
          if (invocation.passWithNoTests) findings.push({ file, lines: workflow.lines, gating, source: { kind: 'pass-with-no-tests', line: invocation.line, conditional: true }, invocation });
          if (!sources.length && !own.length && invocation.script && invocation.script.info.ignores.length)
            for (const ignore of invocation.script.info.ignores)
              findings.push({ file: invocation.script.pkg.file, gating, source: { kind: `script-${ignore.kind}`, line: invocation.script.pkg.lineOf(ignore.script), conditional: false, script: ignore.script }, invocation });
        }
      });
    }
  }
  // A package.json script that ignores its E2E failure and that no workflow runs.
  const rootPackage = packageAt(null);
  if (rootPackage) for (const name of Object.keys(rootPackage.scripts)) {
    const info = rootPackage.info(name);
    const own = info.ignores.find(item => item.script === name);
    if (!own || findings.some(item => item.source.script === name)) continue;
    findings.push({ file: rootPackage.file, gating: false, source: { kind: `script-${own.kind}`, line: rootPackage.lineOf(name), conditional: true, script: name }, invocation: null });
  }
  const gate = runs.filter(run => run.gating);
  const result = [], seen = new Set();
  for (const item of findings) {
    const key = `${item.file}:${item.source.line}:${item.source.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const finding = { patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'heuristic',
      variant: item.source.kind === 'pass-with-no-tests' ? 'ci-pass-with-no-tests' : 'ci-ignored-e2e-failure',
      file: item.file, line: item.source.line, column: 1, evidence: { kind: item.source.kind, ...(item.source.script ? { script: item.source.script } : {}) } };
    const soleGate = item.gating && !item.source.conditional && gate.length > 0 &&
      gate.every(run => run.ignored);
    if (item.source.kind === 'pass-with-no-tests') demoteToReviewHint(finding, 'pass-with-no-tests');
    else if (!soleGate) demoteToReviewHint(finding, 'ci-ignore-not-sole-gate');
    if (item.lines && justifiedAbove(item.lines, item.source.line)) {
      const justified = { ...finding, justification: { line: item.source.line, markerLine: item.source.line - 1, kind: 'yaml-comment' } };
      if (justified.severity === 'P0') result.push({ ...justified, disposition: 'justified-review' });
      else suppressed.push(justified);
      continue;
    }
    result.push(finding);
  }
  return { findings: result, suppressed };
}

// Workflows or scripts that pick specs or configs themselves (`--spec`,
// `--config`) can run what a config's ignore list leaves out.
function overrideRunners(projectRoot) {
  const frameworks = new Set();
  if (!projectRoot) return frameworks;
  const texts = [];
  const pkg = readText(path.join(projectRoot, 'package.json'));
  if (pkg) texts.push(pkg);
  try {
    const dir = path.join(projectRoot, '.github', 'workflows');
    for (const name of fs.readdirSync(dir).filter(item => /\.ya?ml$/.test(item)).slice(0, 200)) texts.push(readText(path.join(dir, name)) ?? '');
  } catch { /* no workflows */ }
  for (const text of texts) {
    if (/playwright\s+test\b[^\n]*\s(?:--config|-c)(?:[\s=])/.test(text)) frameworks.add('playwright');
    if (/cypress\s+run\b[^\n]*\s(?:--spec|-s|--config-file|-C)(?:[\s=])/.test(text) || /cypress-io\/github-action@[\s\S]*?\n\s+(?:spec|config-file):/.test(text)) frameworks.add('cypress');
  }
  return frameworks;
}

export function runLevel({ projectRoot, configurationAnalysis, sources } = {}) {
  const ci = ciIgnores({ projectRoot });
  const selection = specSelection({ configurationAnalysis, sources, projectRoot, runsWithOverride: overrideRunners(projectRoot) });
  return { findings: [...ci.findings, ...selection.findings], suppressed: [...ci.suppressed, ...selection.suppressed],
    report: { schema: 'node-run-level-v1', unresolved: selection.unresolved } };
}
