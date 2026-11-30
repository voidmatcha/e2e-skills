#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Rotten-green matcher (prototype, opt-in): joins scanner P0 candidates with the
// runtime evidence of a Playwright run and classifies each candidate.
//
//   node scripts/rotten-green/match.mjs --scan scan.json --steps steps.json \
//     [--v8-coverage <NODE_V8_COVERAGE dir>] [--format json|text] [--output file]
//
// Inputs:
//   scan.json   scan.sh --format json output (schema e2e-skills-node-scan-v1)
//   steps.json  playwright-reporter.mjs output (schema e2e-skills-rotten-green-playwright-v1)
//   --v8-coverage  optional NODE_V8_COVERAGE directory from the SAME run; it proves that a
//               helper or page-object function was entered when no Playwright step did.
//
// Classifications (per candidate):
//   never-executed-in-passing-run   a passing test entered the code that holds the flagged
//                                   assertion but no assertion step in the flagged region ran:
//                                   a proven rotten green for that test.
//   executed-failed-in-passing-run  an assertion (or action, for #3) in the flagged region failed
//                                   and the test still passed: a proven swallowed failure.
//   executed                        the flagged assertion ran (and passed) in a passing test.
//                                   For #4a/#4f execution is not evidence (vacuous by construction).
//   not-covered                     no passing test is proven to have reached the flagged code.
//   not-applicable                  the pattern has no assertion whose execution could be observed
//                                   (#8a, #8b, #8c) or is not Playwright (#3b).
// The result is evidence about ONE run. It never proves that a candidate is safe on other data.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

// TypeScript parser. Resolution order (first hit wins), so the tool also works when copied
// outside this repository:
//   1. setTypeScriptPath(path) / --typescript <path> / E2E_SKILLS_TYPESCRIPT
//   2. a vendored copy beside this file or in a sibling scanner runtime
//      (vendor/typescript/typescript.cjs, ../scanner/vendor/..., this repo's skills/e2e-reviewer copy)
//   3. an installed e2e-reviewer skill (~/.claude/skills, ~/.agents/skills, ~/.codex/skills)
//   4. the `typescript` package resolvable from the current working directory
const VENDORED = 'vendor/typescript/typescript.cjs';
export const typeScriptCandidates = () => {
  const home = process.env.HOME || '';
  return [
    process.env.E2E_SKILLS_TYPESCRIPT,
    path.join(HERE, VENDORED),
    path.join(HERE, '../scanner', VENDORED),
    path.join(HERE, '../../skills/e2e-reviewer/scripts/scanner', VENDORED),
    ...['.claude/skills', '.agents/skills', '.codex/skills'].map(root => home && path.join(home, root, 'e2e-reviewer/scripts/scanner', VENDORED)),
  ].filter(Boolean);
};
export let ts = null;
let typeScriptOverride = null;
export function setTypeScriptPath(file) { typeScriptOverride = file; ts = null; }
export function loadTypeScript() {
  if (ts) return ts;
  const tried = [];
  for (const candidate of typeScriptOverride ? [typeScriptOverride] : typeScriptCandidates()) {
    tried.push(candidate);
    if (fs.existsSync(candidate)) { ts = require(path.resolve(candidate)); return ts; }
  }
  if (!typeScriptOverride) {
    try { ts = createRequire(path.join(process.cwd(), 'package.json'))('typescript'); return ts; } catch { tried.push('typescript (from cwd)'); }
  }
  throw new Error(`TypeScript parser not found; pass --typescript <typescript.js|typescript.cjs> or set E2E_SKILLS_TYPESCRIPT (tried: ${tried.join(', ')})`);
}

const SCHEMA = 'e2e-skills-rotten-green-match-v1';
const STEPS_SCHEMA = 'e2e-skills-rotten-green-playwright-v1';
export const MODES = {
  '#5a': 'gated',
  '#3': 'swallow',
  '#4a': 'vacuous',
  '#4f': 'vacuous',
  '#8a': 'not-applicable',
  '#8b': 'not-applicable',
  '#8c': 'not-applicable',
  '#3b': 'not-applicable',
};

// ---------------------------------------------------------------- utilities
export const real = file => {
  try { return fs.realpathSync(file); } catch { return path.resolve(file); }
};

export class SourceIndex {
  constructor(file) {
    loadTypeScript();
    this.file = file;
    // One read: callers hash `bytes` to prove they plan on exactly the text that was parsed.
    this.bytes = fs.readFileSync(file);
    this.text = this.bytes.toString('utf8');
    this.lineStarts = [0];
    for (let i = 0; i < this.text.length; i++) if (this.text.charCodeAt(i) === 10) this.lineStarts.push(i + 1);
    const ext = path.extname(file).toLowerCase();
    const kind = ext === '.ts' || ext === '.mts' || ext === '.cts' ? ts.ScriptKind.TS
      : ext === '.tsx' ? ts.ScriptKind.TSX : ext === '.jsx' ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
    this.ast = ts.createSourceFile(file, this.text, ts.ScriptTarget.Latest, true, kind);
  }
  // 1-based line/column (Playwright and the scanner use 1-based columns).
  offset(line, column) { return (this.lineStarts[line - 1] ?? Infinity) + column - 1; }
  position(offset) {
    let lo = 0, hi = this.lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.lineStarts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return { line: lo + 1, column: offset - this.lineStarts[lo] + 1 };
  }
  smallestContaining(start, end) {
    let best = this.ast;
    const visit = node => {
      if (node.getStart(this.ast) <= start && node.getEnd() >= end) {
        best = node;
        ts.forEachChild(node, visit);
      }
    };
    ts.forEachChild(this.ast, visit);
    return best;
  }
}

const isFunctionLike = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);

export function enclosingFunction(node) {
  for (let current = node.parent; current; current = current.parent) if (isFunctionLike(current)) return current;
  return null;
}

// Root of a call/property chain: expect(x).not.toBe(...) -> the expect(...) call.
function chainHasExpect(node) {
  let current = node;
  while (current) {
    if (ts.isCallExpression(current)) {
      const callee = current.expression;
      if (ts.isIdentifier(callee) && callee.text === 'expect') return true;
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'expect') return true;
      current = callee;
    } else if (ts.isPropertyAccessExpression(current) || ts.isParenthesizedExpression(current) ||
      ts.isAwaitExpression(current) || ts.isNonNullExpression(current)) {
      current = current.expression;
    } else return false;
  }
  return false;
}

// Assertion sites: matcher calls whose receiver chain starts at expect(...).
// The site offset is the matcher name, which is where V8 and Playwright place the step.
export function assertionSites(source, region) {
  const sites = [];
  for (const { node: root, start, end } of [{ node: region.node, start: region.start, end: region.end }, ...(region.dependents ?? [])]) {
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
          chainHasExpect(node.expression.expression)) {
        const name = node.expression.name;
        const offset = name.getStart(source.ast);
        if (offset >= start && offset < end && !sites.some(site => site.offset === offset)) {
          sites.push({ offset, matcher: name.text, ...source.position(offset) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(root);
  }
  return sites;
}

// The expect(...) / expect.soft(...) / expect.poll(...) call at the root of a matcher chain.
function expectRoot(node) {
  let current = node;
  while (current) {
    if (ts.isCallExpression(current)) {
      const callee = current.expression;
      if ((ts.isIdentifier(callee) && callee.text === 'expect') ||
          (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'expect')) return current;
      current = callee;
    } else if (ts.isPropertyAccessExpression(current) || ts.isParenthesizedExpression(current) ||
      ts.isAwaitExpression(current) || ts.isNonNullExpression(current)) current = current.expression;
    else return null;
  }
  return null;
}

// Binding resolution for one file: a single-file program (no lib, no imports) whose checker maps
// identifiers to symbols, so a shadowing declaration in an inner block or callback is a different
// binding. Returns null when the program cannot be built; callers then refuse to follow names.
function checkerFor(source) {
  if (source.checker !== undefined) return source.checker;
  try {
    const target = path.resolve(source.file);
    const host = {
      getSourceFile: name => (path.resolve(name) === target ? source.ast : undefined),
      getDefaultLibFileName: () => 'lib.d.ts', writeFile() {}, getCurrentDirectory: () => path.dirname(target),
      getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n',
      fileExists: name => path.resolve(name) === target, readFile: () => undefined,
      directoryExists: () => true, getDirectories: () => [],
    };
    const program = ts.createProgram({ rootNames: [target],
      options: { allowJs: true, noLib: true, noResolve: true, types: [], skipLibCheck: true, noEmit: true }, host });
    source.checker = program.getTypeChecker();
  } catch {
    source.checker = null;
  }
  return source.checker;
}

// `const v = await x.catch(() => false); ... expect(v)...`: the swallowed read is only observable
// through the assertions that read its binding afterwards. Returns those matcher calls and the
// fallback expression. References are resolved by symbol, so shadowing bindings are excluded.
export function fallbackReaders(source, catchCall) {
  let expr = catchCall;
  while (expr.parent && (ts.isAwaitExpression(expr.parent) || ts.isParenthesizedExpression(expr.parent) ||
    ts.isAsExpression(expr.parent) || ts.isNonNullExpression(expr.parent))) expr = expr.parent;
  const parent = expr.parent;
  let name = null, after = expr.getEnd();
  if (parent && ts.isVariableDeclaration(parent) && parent.initializer === expr && ts.isIdentifier(parent.name)) {
    name = parent.name.text; after = parent.getEnd();
  } else if (parent && ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === expr && ts.isIdentifier(parent.left)) {
    name = parent.left.text; after = parent.getEnd();
  }
  if (!name) return { binding: null, readers: [] };
  const checker = checkerFor(source);
  const bindingNode = ts.isVariableDeclaration(parent) ? parent.name : parent.left;
  const symbol = checker?.getSymbolAtLocation(bindingNode);
  if (!symbol) return { binding: name, fallback: null, readers: [], resolution: 'unresolved' };
  const handler = catchCall.arguments[0];
  const fallback = handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) && !ts.isBlock(handler.body)
    ? handler.body.getText(source.ast) : null;
  const scope = enclosingFunction(catchCall)?.body ?? source.ast;
  const readers = [];
  const mentions = node => (ts.isIdentifier(node) && node.text === name && checker.getSymbolAtLocation(node) === symbol) ||
    Boolean(ts.forEachChild(node, mentions));
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.getStart(source.ast) >= after) {
      const root = expectRoot(node.expression.expression);
      if (root && root.arguments.some(mentions)) readers.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return { binding: name, fallback, readers, resolution: 'symbol' };
}

// A falsy fallback satisfies toBeFalsy()/not.toBeTruthy()/toBe(<same literal>): the read can
// fail and the assertion still passes.
function fallbackSatisfies(source, fallback, reader) {
  if (!fallback || !['false', 'null', 'undefined', '0', "''", '""'].includes(fallback)) return false;
  const name = reader.expression.name.text;
  const negated = ts.isPropertyAccessExpression(reader.expression.expression) && reader.expression.expression.name.text === 'not';
  const argument = reader.arguments[0]?.getText(source.ast);
  return (!negated && name === 'toBeFalsy') || (negated && name === 'toBeTruthy') ||
    (!negated && ['toBe', 'toEqual', 'toStrictEqual'].includes(name) && argument === fallback) ||
    (fallback === 'false' && !negated && name === 'toBe' && argument === 'false');
}

// The code whose execution the candidate is about.
export function flaggedRegion(source, finding, mode) {
  const node = source.smallestContaining(finding.start, finding.end);
  if (mode === 'swallow') {
    for (let current = node; current; current = current.parent) {
      if (ts.isCatchClause(current) && ts.isTryStatement(current.parent)) {
        const block = current.parent.tryBlock;
        return { node: block, start: block.getStart(source.ast), end: block.getEnd(), kind: 'try-block',
          entry: block.statements[0] ?? block, handler: current.block };
      }
      if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression) &&
          current.expression.name.text === 'catch') {
        const receiver = current.expression.expression;
        const { binding, fallback, readers } = fallbackReaders(source, current);
        const dependents = readers.map(node => ({ node, start: node.getStart(source.ast), end: node.getEnd() }));
        const start = receiver.getStart(source.ast), end = receiver.getEnd();
        return { node: receiver, start, end, kind: dependents.length ? 'catch-receiver+fallback-read' : 'catch-receiver',
          entry: receiver, dependents, ranges: [{ start, end }, ...dependents], handler: current.arguments[0] ?? null,
          fallbackRead: binding ? { binding, fallback, readers: readers.length,
            fallbackSatisfiesAssertion: readers.some(reader => fallbackSatisfies(source, fallback, reader)) } : null };
      }
      if (ts.isSourceFile(current) || isFunctionLike(current)) break;
    }
  }
  let entry = node;
  if (ts.isIfStatement(node)) entry = node.thenStatement;
  else if (ts.isConditionalExpression(node)) entry = node.whenTrue;
  else if (ts.isBinaryExpression(node)) entry = node.right;
  return { node, start: node.getStart(source.ast), end: node.getEnd(), kind: ts.SyntaxKind[node.kind], entry };
}

// ---------------------------------------------------------------- V8 coverage
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

function decodeMappings(mappings) {
  const segments = [];
  let srcIdx = 0, srcLine = 0, srcCol = 0, name = 0;
  mappings.split(';').forEach((lineText, genLine) => {
    let genCol = 0;
    for (const segmentText of lineText.split(',')) {
      if (!segmentText) continue;
      const values = [];
      let value = 0, shift = 0;
      for (const ch of segmentText) {
        const digit = B64_INDEX.get(ch);
        if (digit === undefined) throw new Error('invalid source map');
        value += (digit & 31) << shift;
        if (digit & 32) shift += 5;
        else {
          values.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = 0; shift = 0;
        }
      }
      genCol += values[0];
      if (values.length >= 4) {
        srcIdx += values[1]; srcLine += values[2]; srcCol += values[3];
        if (values.length >= 5) name += values[4];
        segments.push({ genLine, genCol, srcIdx, srcLine, srcCol });
      }
    }
  });
  return segments;
}

class ProcessScript {
  constructor(functions, sourceMap) {
    this.functions = functions;
    this.ranges = [];
    for (const fn of functions) fn.ranges.forEach((range, index) => this.ranges.push({ ...range, isFunction: index === 0 }));
    if (sourceMap) {
      const lineLengths = sourceMap.lineLengths;
      this.genLineStarts = [0];
      for (const length of lineLengths) this.genLineStarts.push(this.genLineStarts.at(-1) + length + 1);
      this.byOriginalLine = new Map();
      for (const segment of decodeMappings(sourceMap.data.mappings ?? '')) {
        if (segment.srcIdx !== 0) continue;
        if (!this.byOriginalLine.has(segment.srcLine)) this.byOriginalLine.set(segment.srcLine, []);
        this.byOriginalLine.get(segment.srcLine).push(segment);
      }
    }
  }
  // original 1-based line/column -> generated offset (null when unmapped)
  generated(line, column) {
    if (!this.byOriginalLine) return null;
    const segments = this.byOriginalLine.get(line - 1);
    if (!segments?.length) return null;
    const col = column - 1;
    let best = null;
    for (const s of segments) {
      if (s.srcCol <= col && (!best || s.srcCol > best.srcCol ||
          (s.srcCol === best.srcCol && (s.genLine < best.genLine || (s.genLine === best.genLine && s.genCol < best.genCol))))) best = s;
    }
    if (!best) best = segments.reduce((a, b) => (b.srcCol < a.srcCol ? b : a));
    return this.genLineStarts[best.genLine] + best.genCol;
  }
  count(offset, functionsOnly) {
    let best = null;
    for (const range of this.ranges) {
      if (functionsOnly && !range.isFunction) continue;
      if (range.startOffset <= offset && offset < range.endOffset &&
          (!best || range.endOffset - range.startOffset <= best.endOffset - best.startOffset)) best = range;
    }
    return best ? best.count : null;
  }
}

function loadV8(directory, wanted) {
  const scripts = new Map(); // real path -> ProcessScript[]
  for (const name of fs.readdirSync(directory).sort()) {
    if (!name.endsWith('.json')) continue;
    const data = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
    const maps = data['source-map-cache'] ?? {};
    for (const script of data.result ?? []) {
      if (!script.url?.startsWith('file:')) continue;
      const file = real(fileURLToPath(script.url));
      if (!wanted.has(file)) continue;
      const map = maps[script.url];
      const sourceMap = map?.data?.mappings !== undefined && Array.isArray(map.lineLengths) ? map : null;
      if (!scripts.has(file)) scripts.set(file, []);
      scripts.get(file).push({ script: new ProcessScript(script.functions ?? [], sourceMap), mapped: Boolean(sourceMap) });
    }
  }
  return {
    // Sum over processes of the innermost-range count at an original position; null = no data.
    count(file, source, offset, functionsOnly = false) {
      const entries = scripts.get(file);
      if (!entries) return null;
      const { line, column } = source.position(offset);
      let total = null;
      for (const { script, mapped } of entries) {
        const generated = mapped ? script.generated(line, column) : offset;
        if (generated === null) continue;
        const value = script.count(generated, functionsOnly);
        if (value !== null) total = (total ?? 0) + value;
      }
      return total;
    },
  };
}

// ---------------------------------------------------------------- matcher
// How often the innermost function around `offset` ran in a NODE_V8_COVERAGE directory
// (summed over processes); null when the directory has no data for the file.
export function v8FunctionCount(directory, file, offset) {
  const target = real(file);
  const source = new SourceIndex(target);
  return loadV8(directory, new Set([target])).count(target, source, offset, true);
}

export function match({ scan, steps, v8Directory = null }) {
  if (scan?.schema !== 'e2e-skills-node-scan-v1') throw new Error('unsupported scan schema');
  if (steps?.schema !== STEPS_SCHEMA) throw new Error('unsupported steps schema');
  const findings = (scan.findings ?? []).filter(f => f.severity === 'P0' && Object.hasOwn(MODES, f.patternId));
  const sources = new Map();
  const sourceFor = file => {
    if (!sources.has(file)) sources.set(file, new SourceIndex(file));
    return sources.get(file);
  };
  const results = (steps.tests ?? []).map(test => ({
    ...test,
    file: real(test.file),
    steps: (test.steps ?? []).map(step => ({ ...step, file: real(step.file) })),
  }));
  const passing = results.filter(test => test.status === 'passed' && test.expectedStatus === 'passed');
  const runAllPassed = results.length > 0 && results.every(test => test.status === 'skipped' || (test.status === 'passed' && test.expectedStatus === 'passed'));
  const v8 = v8Directory ? loadV8(v8Directory, new Set(findings.map(f => real(f.file)))) : null;

  const candidates = findings.map(finding => {
    const file = real(finding.file);
    const mode = MODES[finding.patternId];
    const base = { patternId: finding.patternId, variant: finding.variant ?? null, disposition: finding.disposition,
      file: finding.file, line: finding.line, column: finding.column, mode };
    if (mode === 'not-applicable') {
      return { ...base, classification: 'not-applicable', executionIsEvidence: false,
        reason: finding.patternId === '#3b' ? 'Cypress-only pattern' : 'no assertion call to observe at this site' };
    }
    const source = sourceFor(file);
    const region = flaggedRegion(source, finding, mode);
    const sites = assertionSites(source, region);
    const fn = enclosingFunction(region.node);
    const fnRange = fn ? { start: fn.getStart(source.ast), end: fn.getEnd() } : { start: 0, end: source.text.length };
    // A test callback: test('name', async () => {...}) at the reporter's test location.
    const testCall = fn && ts.isCallExpression(fn.parent) && fn.parent.arguments.includes(fn) ? fn.parent : null;
    const testCallLine = testCall ? source.position(testCall.getStart(source.ast)).line : null;
    const inRange = (step, range) => step.file === file && (o => (range.ranges ?? [range]).some(r => o >= r.start && o < r.end))(source.offset(step.line, step.column));

    const perTest = passing.map(test => {
      const own = test.steps;
      const regionSteps = own.filter(step => (step.category === 'expect' || (mode === 'swallow' && step.category === 'pw:api')) && inRange(step, region));
      const regionAssertions = regionSteps.filter(step => step.category === 'expect');
      const swallowed = regionSteps.filter(step => step.error && !step.insideRetry);
      const entered = (testCallLine !== null && test.file === file && test.line === testCallLine) ? 'test-callback'
        : own.some(step => inRange(step, fnRange)) ? 'step-in-enclosing-function' : null;
      return { test, entered, executed: regionAssertions.length > 0, swallowed,
        executedSites: sites.filter(site => regionAssertions.some(step => source.offset(step.line, step.column) === site.offset)) };
    });

    // V8 (run-level) evidence.
    let v8Evidence = null;
    if (v8) {
      const functionCount = v8.count(file, source, region.start, true);
      const gateCount = v8.count(file, source, region.start);
      const entryCount = v8.count(file, source, region.entry.getStart(source.ast));
      const siteCounts = sites.map(site => v8.count(file, source, site.offset));
      // How often the swallowing handler ran: a .catch callback or a catch block. Playwright emits
      // no step for reads such as textContent/isVisible, so this is the only view of their failures.
      const handler = region.handler;
      const handlerCount = !handler ? null
        : ts.isBlock(handler) ? v8.count(file, source, handler.getStart(source.ast))
        : v8.count(file, source, (handler.body ?? handler).getStart(source.ast), Boolean(handler.body));
      v8Evidence = { functionCount, gateCount, entryCount, siteCounts, handlerCount };
    }
    const v8SiteRan = v8Evidence ? v8Evidence.siteCounts.some(c => c > 0) || (!sites.length && v8Evidence.entryCount > 0) : false;

    const summary = list => list.map(entry => entry.test.title + (entry.test.project ? ` [${entry.test.project}]` : ''));
    const swallowedIn = perTest.filter(entry => entry.swallowed.length);
    const covering = perTest.filter(entry => entry.entered || entry.executed);
    const rottenIn = covering.filter(entry => !entry.executed);
    const executedIn = perTest.filter(entry => entry.executed);
    const evidence = { region: { kind: region.kind, ...source.position(region.start), endLine: source.position(region.end).line,
      ...(region.fallbackRead ? { fallbackRead: region.fallbackRead } : {}) },
      sites: sites.map(({ line, column, matcher }) => ({ line, column, matcher })), v8: v8Evidence };

    let classification, reason;
    if (swallowedIn.length) {
      classification = 'executed-failed-in-passing-run';
      const step = swallowedIn[0].swallowed[0];
      reason = `${step.category} "${step.title}" at ${step.line}:${step.column} failed but the test passed`;
      evidence.tests = summary(swallowedIn);
      const missed = sites.filter(site => !perTest.some(entry => entry.executedSites.includes(site)));
      if (missed.length) evidence.unexecutedSites = missed.map(({ line, column, matcher }) => ({ line, column, matcher }));
    } else if (v8Evidence?.handlerCount > 0 && runAllPassed && passing.length) {
      classification = 'executed-failed-in-passing-run';
      reason = `V8 coverage: the swallowing handler ran ${v8Evidence.handlerCount} time(s) in an all-passing run`;
      evidence.tests = summary(passing.map(test => ({ test })));
    } else if (rottenIn.length && sites.length && !(v8SiteRan && !executedIn.length)) {
      // v8SiteRan without any reporter step would mean our location join is wrong: stay conservative.
      classification = 'never-executed-in-passing-run';
      reason = `entered by ${rottenIn.length} passing test(s) (${rottenIn[0].entered}) but no assertion in the flagged region ran`;
      evidence.tests = summary(rottenIn);
      evidence.executedInOtherTests = summary(executedIn);
    } else if (executedIn.length) {
      classification = 'executed';
      reason = `${executedIn.length} passing test(s) ran the flagged assertion`;
      evidence.tests = summary(executedIn);
      const missed = sites.filter(site => !executedIn.some(entry => entry.executedSites.includes(site)));
      if (missed.length) evidence.unexecutedSites = missed.map(({ line, column, matcher }) => ({ line, column, matcher }));
    } else if (v8Evidence && runAllPassed && v8Evidence.functionCount > 0 && !v8SiteRan &&
               (sites.length ? v8Evidence.siteCounts.every(c => c === 0) : v8Evidence.entryCount === 0)) {
      classification = 'never-executed-in-passing-run';
      reason = 'V8 coverage: the enclosing function ran in an all-passing run but the flagged assertion never did';
      evidence.tests = summary(passing.map(test => ({ test })));
    } else if (v8SiteRan && runAllPassed) {
      classification = 'executed';
      reason = 'V8 coverage: the flagged region ran in an all-passing run (no attributable step)';
    } else {
      classification = 'not-covered';
      reason = !passing.length ? 'no passing test in the run'
        : !sites.length ? 'no static assertion site in the flagged region and no V8 evidence'
        : v8Evidence && !runAllPassed ? 'no passing test is proven to reach the flagged code (V8 evidence is run-level and the run had non-passing tests)'
        : 'no passing test is proven to reach the flagged code';
    }
    const executionIsEvidence = mode !== 'vacuous';
    if (!executionIsEvidence && classification === 'executed') reason += '; vacuous by construction, so execution is not evidence of a real check';
    // Passing tests proven to reach the flagged code (for targeted reruns such as flip.mjs).
    const reachingTests = covering.map(({ test }) => ({ file: test.file, line: test.line, title: test.title, project: test.project }));
    return { ...base, classification, executionIsEvidence, reason, evidence, reachingTests };
  });

  const counts = {};
  for (const candidate of candidates) counts[candidate.classification] = (counts[candidate.classification] ?? 0) + 1;
  return {
    schema: SCHEMA,
    scope: 'one Playwright run; evidence, not a proof of absence on other data',
    run: { tests: results.length, passing: passing.length, allPassed: runAllPassed, v8Coverage: Boolean(v8) },
    counts,
    candidates,
  };
}

function text(report) {
  const lines = [`rotten-green: ${report.run.passing}/${report.run.tests} passing test results; V8 coverage ${report.run.v8Coverage ? 'on' : 'off'}`];
  for (const c of report.candidates) {
    lines.push(`${c.file}:${c.line}:${c.column} ${c.patternId} ${c.classification} — ${c.reason}`);
  }
  lines.push(`counts: ${JSON.stringify(report.counts)}`);
  return lines.join('\n') + '\n';
}

function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!['--scan', '--steps', '--v8-coverage', '--format', '--output', '--typescript'].includes(key) || argv[i + 1] === undefined) {
      process.stderr.write('usage: match.mjs --scan scan.json --steps steps.json [--v8-coverage dir] [--format json|text] [--output file] [--typescript path]\n');
      return 2;
    }
    args[key.slice(2)] = argv[i + 1];
  }
  if (!args.scan || !args.steps) {
    process.stderr.write('match.mjs: --scan and --steps are required\n');
    return 2;
  }
  if (args.typescript) setTypeScriptPath(args.typescript);
  const report = match({
    scan: JSON.parse(fs.readFileSync(args.scan, 'utf8')),
    steps: JSON.parse(fs.readFileSync(args.steps, 'utf8')),
    v8Directory: args['v8-coverage'] ?? null,
  });
  const body = (args.format ?? 'json') === 'text' ? text(report) : JSON.stringify(report, null, 1) + '\n';
  if (args.output) fs.writeFileSync(args.output, body); else process.stdout.write(body);
  return 0;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) {
    process.stderr.write(`match.mjs: ${error.message}\n`);
    process.exitCode = 2;
  }
}
