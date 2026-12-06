#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Assertion-flip check for Cypress (prototype, opt-in). The Cypress counterpart of flip.mjs.
//
//   node scripts/rotten-green/cypress-flip.mjs --cwd <cypress project dir> \
//     [--scan scan.json] [--target file:line[,file:line...]] [--spec spec[,spec...]] \
//     [--config-file cypress.config.ts] [--support-file path|false] [--browser electron] \
//     [--env '{"k":"v"}'] [--timeout 600] [--flip-timeout s] [--typescript path] \
//     [--format json|text] [--output file]
//   node scripts/rotten-green/cypress-flip.mjs --cwd <dir> --record spec[,spec...]
//   node scripts/rotten-green/cypress-flip.mjs --recover --cwd <dir>
//
// Candidates are the scanner's P0 findings (--scan) and/or explicit --target lines. The app under
// test must already be running; this tool only runs `cypress run` (the project's own Cypress,
// through its Module API), headless, one spec at a time, with retries, video and screenshots off.
// It needs Cypress 10 or later (the `e2e.supportFile` configuration).
//
// What runs, per candidate kind:
//   assertion flip  (#5a, #3, #4a, #4f, --target on an assertion)
//     `.should('be.visible')` <-> `.should('not.be.visible')` (also `.and`), Chai
//     `expect(x).to...` <-> `expect(x).not.to...`, including expects inside `.should(cb)` and
//     `.then(cb)` callbacks. Verdicts are the same as flip.mjs:
//       flipped-still-passes / flipped-fails-as-expected / flip-error / not-reached / flip-excluded
//   gate flip       (#5a) the guarding condition is forced to its skip branch:
//       gate-skippable / gate-required / gate-error / gate-unsupported (assertions on both
//       branches, or a condition outside the supported source-screened probe shapes)
//   handler disable (#3b: cy.on / Cypress.on 'fail' and 'uncaught:exception') the handler is
//     disabled by renaming its event, and the reaching tests rerun:
//       handler-masks-failure  a test that passed now fails: the handler was hiding a real error
//       handler-inert          the tests still pass: the handler swallowed nothing in this run
//       handler-error          timeout or unclean run (inconclusive)
//   focus removal   (#7: it.only / describe.only) every `.only` in the spec is removed for one run:
//       only-hides-tests       lists the tests the `.only` kept from running, with their result
//       only-hides-nothing     the spec runs the same tests without it
//       only-error             timeout or unclean run (inconclusive)
//
// Runtime evidence comes from a recorder injected through a TEMPORARY support file (it imports the
// project's own support file first and is deleted after each run). The recorder listens to
// `command:enqueued` / `command:start` / `command:end`, `log:added` / `log:changed` (assertion
// logs) and `uncaught:exception` (passively: it never returns false), and receives the markers
// that the flipped spec carries at each inverted site. --record runs spec(s) UNMODIFIED with only
// the recorder and reports, per passing test, how many assertions ran, failed assertion logs
// (a swallowed failure) and swallowed uncaught exceptions.
//
// Safety is shared with flip.mjs: the per-project lock, the on-disk journal written before a spec
// is modified, restore-only-if-unchanged, `--recover`, and the adaptive timeout (flipped runs get
// --flip-timeout, or max(120, 3 x the measured original run + 60) seconds). A timeout is always an
// error verdict, never a pass or fail. Only test code inside --cwd is modified; never node_modules.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SourceIndex, ts, real, flaggedRegion, setTypeScriptPath } from './match.mjs';
import { FlipError, STATE_DIR, stateRoot, acquireLock, releaseLock, recover, withRewrittenFile, applyEdits, planGateFlip, staticReach } from './flip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, 'cypress-run.mjs');
const SCHEMA = 'e2e-skills-rotten-green-cypress-flip-v1';
const RECORD_SCHEMA = 'e2e-skills-rotten-green-cypress-v1';
export const CY_MODES = { '#5a': 'gated', '#3': 'swallow', '#4a': 'vacuous', '#4f': 'vacuous', '#3b': 'handler', '#7': 'only', target: 'target' };
const HANDLER_EVENTS = new Set(['fail', 'uncaught:exception']);
const SPEC_FILE = /\.(cy|spec|test)\.[cm]?[jt]sx?$/;
const DISABLED_PREFIX = 'rg-disabled:';
// Chainers that pass on any subject when their argument is the empty string.
const SUBSTRING_CHAINERS = new Set(['contain', 'contains', 'include', 'includes', 'contain.text', 'include.text', 'have.string', 'contain.html', 'include.html', 'contain.value', 'include.value']);
// Read-only probes a Cypress gate condition may call, with the largest argument count that is
// still a read: jQuery traversal and getters, Cypress.env / Cypress.config / Cypress.$.
// Only proven query subjects/Cypress.$ results are jQuery. A $ name alone is
// insufficient; a queued cy.get(...).find(...) is still a command.
const jqueryReceiver = origin => origin === 'jquery';
const cypressGlobal = origin => origin === 'cypress';
// These overloads write when their single argument is an object, including an object held in a
// variable. A spread can also supply setter arguments. Only literal string keys prove a read;
// dynamic keys remain unsupported, even when they happen to contain a string at runtime.
const literalKeys = args => args.every(argument => ts.isStringLiteralLike(argument));
const literalQuery = args => args.every(argument => ts.isStringLiteralLike(argument) || ts.isNumericLiteral(argument));
export const CYPRESS_READ_ONLY = new Map([
  ...['find', 'children', 'closest', 'parent', 'parents', 'siblings', 'next', 'prev', 'is', 'hasClass', 'eq', 'not', 'index']
    .map(name => [name, { max: 1, receiver: jqueryReceiver, arguments: literalQuery }]),
  // $(html) constructs DOM. Refuse decoded '<', including escapes and templates;
  // this conservatively excludes selectors whose attribute value contains '<'.
  ['$', { max: 1, receiver: cypressGlobal, arguments: args => args.every(argument => ts.isStringLiteralLike(argument) && !argument.text.includes('<')) }],
  ...['attr', 'prop', 'css', 'data']
    .map(name => [name, { max: 1, receiver: jqueryReceiver, arguments: literalKeys }]),
  ...['text', 'val', 'html', 'width', 'height'].map(name => [name, { max: 0, receiver: jqueryReceiver }]),
  ...['env', 'config'].map(name => [name, { max: 1, receiver: cypressGlobal, arguments: literalKeys }]),
]);
const ABSENCE_CHAINERS = new Set(['be.hidden', 'be.empty', 'be.disabled', 'be.null', 'be.undefined', 'be.false']);

// ------------------------------------------------------------- recorder (runs in the browser)
// Written into the temporary support file; it never runs in Node. ES5 on purpose: it is compiled
// by whatever preprocessor the project uses.
// Kept as text (not as a function) so that the repository's own scanner does not read this
// browser-side code as a Cypress spec; test-cypress-flip.py checks that it still parses.
export const RECORDER_SOURCE = String.raw`function recorder(CFG) {
  var data = { schema: CFG.schema, cypress: Cypress.version, spec: Cypress.spec && Cypress.spec.relative, tests: [] };
  var cur = null, pending = null, running = [];
  function fresh() { return { sites: {}, reach: {}, commands: {}, lastOfChain: {}, logs: {}, uncaught: [] }; }
  function rec() { return cur || (cur = fresh()); }
  function site(id) { var t = rec(); return t.sites[id] || (t.sites[id] = { enqueued: 0, in: 0, out: 0, commands: [] }); }
  globalThis.__rgSite = function (id) { pending = id; site(id).enqueued++; };
  // An inverted expect: __rgIn before it, __rgEnd after it (when it is a statement). The command
  // that is running when it throws tells a failure that ended the test from a swallowed one.
  globalThis.__rgIn = function (id) { var s = site(id); s.in++; s.during = running.length ? running[running.length - 1] : null; };
  globalThis.__rgEnd = function (id) { site(id).out++; };
  globalThis.__rgReach = function (id) { var t = rec(); t.reach[id] = (t.reach[id] || 0) + 1; };
  Cypress.on('command:enqueued', function (attrs) {
    if (!cur || !attrs || !attrs.id) return;
    var assertion = attrs.name === 'should' || attrs.name === 'and';
    var command = { name: attrs.name, started: false, ended: false, owner: null };
    if (assertion) {
      // Cypress folds .should() into the command before it in the chain: that command retries
      // until the assertion passes, and the .should() command itself may never start.
      command.owner = cur.lastOfChain[attrs.chainerId] || null;
      if (pending !== null) { site(pending).commands.push(attrs.id); pending = null; }
    } else {
      cur.lastOfChain[attrs.chainerId] = attrs.id;
    }
    cur.commands[attrs.id] = command;
  });
  function mark(field) {
    return function (command) {
      var id = command && command.get && command.get('id');
      var entry = cur && cur.commands[id];
      if (entry) entry[field] = true;
      if (field === 'started') running.push(id);
      else if (running.indexOf(id) !== -1) running.splice(running.indexOf(id), 1);
    };
  }
  Cypress.on('command:start', mark('started'));
  Cypress.on('command:end', mark('ended'));
  Cypress.on('log:added', function (attrs) {
    if (cur && attrs && attrs.name === 'assert') cur.logs[attrs.id] = { passed: attrs.passed, message: String(attrs.message).slice(0, 200) };
  });
  Cypress.on('log:changed', function (attrs) {
    if (cur && attrs && attrs.name === 'assert' && cur.logs[attrs.id]) cur.logs[attrs.id].passed = attrs.passed;
  });
  // Passive: returns undefined, so it never suppresses an exception.
  Cypress.on('uncaught:exception', function (error) {
    if (cur) cur.uncaught.push(String(error && error.message).slice(0, 400));
  });
  if (CFG.only) {
    // Test selection: a test whose own title is not selected is registered without a callback,
    // which Mocha reports as pending. (it.skip would call the global it again.)
    var selected = function (title) { return CFG.only.indexOf(title) !== -1; };
    ['it', 'specify'].forEach(function (name) {
      var original = globalThis[name];
      if (typeof original !== 'function') return;
      var wrapped = function (title) { return selected(title) ? original.apply(this, arguments) : original.call(this, title); };
      for (var key in original) wrapped[key] = original[key];
      // An unselected .only stays exclusive (as a pending test), so a selected test that the
      // .only hides in a normal run stays hidden here too.
      wrapped.only = function (title) { return selected(title) ? original.only.apply(this, arguments) : original.only.call(this, title); };
      globalThis[name] = wrapped;
    });
  }
  beforeEach(function () { cur = cur || fresh(); });
  afterEach(function () {
    var test = this.currentTest, t = rec();
    cur = null; pending = null; running = [];
    var sites = {};
    Object.keys(t.sites).forEach(function (id) {
      var s = t.sites[id];
      var during = s.during ? t.commands[s.during] : null;
      sites[id] = { enqueued: s.enqueued, in: s.in, out: s.out,
        // Where the last expect ran: outside any command, in a command that never finished, or in one that did.
        thrown: s.in > s.out ? (!s.during ? 'sync' : during && during.started && !during.ended ? 'unfinished' : 'finished') : null,
        results: s.commands.map(function (commandId) {
        var command = t.commands[commandId] || {};
        if (command.started) return command.ended ? 'passed' : 'unfinished';
        var owner = command.owner && t.commands[command.owner];
        if (!owner) return 'unknown';
        return owner.ended ? 'passed' : owner.started ? 'unfinished' : 'queued';
      }) };
    });
    var logs = Object.keys(t.logs).map(function (id) { return t.logs[id]; });
    var out = { title: test.titlePath(), state: test.state, sites: sites, reach: t.reach, asserts: logs.length,
      assertsFailed: logs.filter(function (l) { return l.passed === false; }).map(function (l) { return l.message; }),
      uncaught: t.uncaught,
      unfinished: Object.keys(t.commands).filter(function (id) { return t.commands[id].started && !t.commands[id].ended; }).map(function (id) { return t.commands[id].name; }) };
    var error = test.err;
    if (error) {
      var frame = error.codeFrame || {};
      out.err = { message: String(error.message).slice(0, 400), line: frame.line || null, column: frame.column || null, file: frame.absoluteFile || frame.originalFile || null };
    }
    data.tests.push(out);
  });
  // One line per spec: a run of several specs appends, it never overwrites.
  after(function () { cy.writeFile(CFG.out, JSON.stringify(data) + '\n', { log: false, flag: 'a+' }); });
}`;

// ------------------------------------------------------------- static analysis
const literalText = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
const isFn = node => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

function chainRoot(node) {
  let current = node;
  while (current) {
    if (ts.isCallExpression(current) || ts.isPropertyAccessExpression(current) || ts.isNonNullExpression(current) ||
        ts.isParenthesizedExpression(current) || ts.isElementAccessExpression(current)) current = current.expression;
    else break;
  }
  return current && ts.isIdentifier(current) ? current.text : null;
}

// describe/context/it/specify call -> { kind, only, skip }
function mochaCall(node) {
  if (!ts.isCallExpression(node)) return null;
  const callee = node.expression;
  const root = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : null;
  const member = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
  if (!root || (member && !['only', 'skip'].includes(member))) return null;
  const kind = ['describe', 'context', 'xdescribe', 'xcontext'].includes(root) ? 'suite'
    : ['it', 'specify', 'xit', 'xspecify'].includes(root) ? 'test' : null;
  if (!kind) return null;
  return { kind, focused: member === 'only', skip: member === 'skip' || root.startsWith('x'),
    onlyNode: member === 'only' ? callee.name : null, onlyFrom: member === 'only' ? callee.expression.getEnd() : null };
}

// The spec's suite/test tree with Mocha's `.only` filter applied (Suite#filterOnly).
export function testTree(source) {
  const root = { kind: 'suite', title: null, children: [], focused: false, skip: false };
  const onlySites = [];
  const walk = (node, parent) => {
    const call = mochaCall(node);
    if (call) {
      const callback = node.arguments.find(isFn) ?? null;
      const entry = { kind: call.kind, title: literalText(node.arguments[0]), focused: call.focused, skip: call.skip || parent.skip,
        line: source.position(node.getStart(source.ast)).line, node, callback, children: [], parent };
      parent.children.push(entry);
      if (call.onlyNode) onlySites.push({ start: call.onlyFrom, end: call.onlyNode.getEnd(), ...source.position(call.onlyNode.getStart(source.ast)) });
      if (call.kind === 'suite' && callback) ts.forEachChild(callback, child => walk(child, entry));
      return;
    }
    ts.forEachChild(node, child => walk(child, parent));
  };
  walk(source.ast, root);
  const tests = [];
  const collect = suite => { for (const child of suite.children) { if (child.kind === 'test') tests.push(child); else collect(child); } };
  collect(root);
  const hasOnly = suite => suite.children.some(child => child.focused || (child.kind === 'suite' && hasOnly(child)));
  const kept = new Set();
  const keepAll = suite => { for (const child of suite.children) { if (child.kind === 'test') kept.add(child); else keepAll(child); } };
  const filterOnly = suite => {
    const onlyTests = suite.children.filter(child => child.kind === 'test' && child.focused);
    if (onlyTests.length) { onlyTests.forEach(test => kept.add(test)); return true; }
    let any = false;
    for (const child of suite.children.filter(child => child.kind === 'suite')) {
      if (child.focused) { if (hasOnly(child)) filterOnly(child); else keepAll(child); any = true; }
      else if (hasOnly(child) && filterOnly(child)) any = true;
    }
    return any;
  };
  const focused = hasOnly(root);
  if (focused) filterOnly(root); else keepAll(root);
  const titlePath = test => { const parts = []; for (let current = test; current && current.parent; current = current.parent) parts.unshift(current.title); return parts; };
  return { tests: tests.map(test => ({ title: test.title, titlePath: titlePath(test), line: test.line, skip: test.skip, node: test.node, callback: test.callback,
    runs: !test.skip && kept.has(test), hiddenByOnly: focused && !test.skip && !kept.has(test) })), onlySites, focused };
}

// The it(...) whose callback contains the node, and whether the node runs synchronously in it.
function enclosingTest(tree, node) {
  let direct = true;
  for (let current = node.parent; current; current = current.parent) {
    if (isFn(current) || ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current)) {
      const test = tree.tests.find(entry => entry.callback === current);
      if (test) return { test, direct };
      direct = false;
    }
  }
  return null;
}

const mark = (name, id) => `(globalThis.${name}&&globalThis.${name}(${id}),`;

// Assertion sites in [start, end): `.should()` / `.and()` with a chainer string, and Chai expect
// chains (which covers the expects inside `.should(cb)` and `.then(cb)` callbacks).
// Each site carries the edits that invert it and tag it for the recorder.
export function cypressSites(source, ranges) {
  const found = [], excluded = [];
  const inRange = offset => ranges.some(range => offset >= range.start && offset < range.end);
  const position = offset => source.position(offset);
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['should', 'and'].includes(node.expression.name.text)) {
      const name = node.expression.name, offset = name.getStart(source.ast), first = node.arguments[0];
      if (inRange(offset) && first && !isFn(first) && (chainRoot(node) === 'cy' || name.text === 'should')) {
        const chainer = literalText(first);
        const label = { kind: 'should', ...position(offset) };
        if (chainer === null) excluded.push({ ...label, reason: 'the chainer is not a string literal' });
        else {
          const tokens = chainer.split('.');
          const negated = tokens.includes('not');
          const inverted = negated ? tokens.filter((token, index) => index !== tokens.indexOf('not')).join('.') : `not.${chainer}`;
          const base = tokens.filter(token => token !== 'not').join('.');
          const second = node.arguments[1];
          const emptyString = SUBSTRING_CHAINERS.has(base) && literalText(second) === '';
          found.push(id => ({ id, ...label, offset, endOffset: name.getEnd(), from: chainer, to: inverted,
            vacuityRisk: negated || ABSENCE_CHAINERS.has(base) || (base === 'have.length' && second?.getText(source.ast) === '0'),
            ...(emptyString ? { staticVacuity: `'${chainer}' with an empty string passes on any subject` } : {}),
            edits: [
              { start: first.getStart(source.ast), end: first.getStart(source.ast), text: mark('__rgSite', id) },
              { start: first.getStart(source.ast) + 1, end: first.getEnd() - 1, text: inverted, invert: true },
              { start: first.getEnd(), end: first.getEnd(), text: ')' },
            ] }));
        }
      }
    }
    if (ts.isCallExpression(node) && ((ts.isIdentifier(node.expression) && node.expression.text === 'expect') ||
        (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'expect' && chainRoot(node.expression) === 'chai'))) {
      let top = node;
      const names = [];
      while (top.parent && ((ts.isPropertyAccessExpression(top.parent) && top.parent.expression === top) ||
        (ts.isCallExpression(top.parent) && top.parent.expression === top))) {
        top = top.parent;
        if (ts.isPropertyAccessExpression(top)) names.push(top.name);
      }
      const offset = node.getStart(source.ast);
      if (inRange(offset) && names.length && node.arguments.length && ts.isSpreadElement(node.arguments[0])) {
        excluded.push({ kind: 'expect', ...position(offset), reason: 'expect with a spread argument' });
      } else if (inRange(offset) && names.length && node.arguments.length) {
        const not = names.find(name => name.text === 'not');
        const argument = node.arguments[0];
        const tail = ts.isExpressionStatement(top.parent);
        const text = names.map(name => name.text).join('.');
        const end = top.getEnd();
        found.push(id => ({ id, kind: 'expect', ...position(offset), offset, endOffset: end, from: text, to: not ? text.replace(/(^|\.)not(\.|$)/, (m, a, b) => (a && b ? '.' : '')) : `not.${text}`,
          vacuityRisk: Boolean(not), tail, edits: [
            // The marker fires after the argument was evaluated, so an argument that throws is
            // never counted as the assertion.
            { start: argument.getStart(source.ast), end: argument.getStart(source.ast), text: `((__rgValue)=>${mark('__rgIn', id)}__rgValue))(` },
            { start: argument.getEnd(), end: argument.getEnd(), text: ')' },
            not ? { start: not.getStart(source.ast) - 1, end: not.getEnd(), text: '', invert: true } : { start: node.getEnd(), end: node.getEnd(), text: '.not', invert: true },
            ...(tail ? [{ start: end, end, text: `,(globalThis.__rgEnd&&globalThis.__rgEnd(${id}))` }] : []),
          ] }));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source.ast);
  // Ids follow source order (the walk meets the last call of a chain first).
  const sites = found.map(build => build(0)).sort((a, b) => a.offset - b.offset).map((site, index) => found[found.findIndex(build => build(0).offset === site.offset)](index + 1));
  return { sites, excluded };
}

// A marker that proves the flagged region was entered: in the gate condition, or first in a try block.
function reachEdit(source, region) {
  const node = region.node;
  const condition = ts.isIfStatement(node) ? node.expression : ts.isConditionalExpression(node) ? node.condition
    : ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind) ? node.left : null;
  if (condition) return [{ start: condition.getStart(source.ast), end: condition.getStart(source.ast), text: mark('__rgReach', 0) }, { start: condition.getEnd(), end: condition.getEnd(), text: ')' }];
  if (ts.isBlock(node)) return [{ start: node.getStart(source.ast) + 1, end: node.getStart(source.ast) + 1, text: 'globalThis.__rgReach&&globalThis.__rgReach(0);' }];
  return [];
}

// cy.on / Cypress.on / .once ('fail' | 'uncaught:exception', handler) calls overlapping [start, end).
export function handlerSites(source, start, end) {
  const found = [];
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['on', 'once'].includes(node.expression.name.text) &&
        ['cy', 'Cypress'].includes(chainRoot(node.expression.expression)) && HANDLER_EVENTS.has(literalText(node.arguments[0])) &&
        node.getStart(source.ast) < end && node.getEnd() > start) {
      const event = node.arguments[0];
      found.push({ event: event.text, scope: chainRoot(node.expression.expression), ...source.position(node.getStart(source.ast)), node,
        edit: { start: event.getStart(source.ast) + 1, end: event.getStart(source.ast) + 1, text: DISABLED_PREFIX } });
    }
    ts.forEachChild(node, visit);
  };
  visit(source.ast);
  return found;
}

// The e2e support file: --support-file, a literal `supportFile` in the config, or Cypress's default.
export function findSupportFile(cwd, option = null, configFile = null) {
  if (option === 'false') return null;
  if (option) return real(path.resolve(cwd, option));
  const config = configFile ? path.resolve(cwd, configFile)
    : ['ts', 'js', 'mjs', 'cjs', 'mts'].map(ext => path.join(cwd, `cypress.config.${ext}`)).find(file => fs.existsSync(file));
  if (config && fs.existsSync(config)) {
    const source = new SourceIndex(config);
    let hit;
    const visit = (node, scope) => {
      if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
        const name = node.name.text;
        if (name === 'supportFile' && scope !== 'component' && (hit === undefined || scope === 'e2e')) {
          const text = literalText(node.initializer);
          hit = node.initializer.kind === ts.SyntaxKind.FalseKeyword ? { value: null } : text !== null ? { value: text } : { dynamic: true };
        }
        ts.forEachChild(node, child => visit(child, name === 'e2e' || name === 'component' ? name : scope));
        return;
      }
      ts.forEachChild(node, child => visit(child, scope));
    };
    visit(source.ast, null);
    if (hit?.dynamic) throw new FlipError(`the supportFile in ${config} is not a literal; pass --support-file <path|false>`, 2);
    if (hit?.value === null) return null;
    if (hit) {
      const file = path.resolve(cwd, hit.value);
      if (fs.existsSync(file)) return real(file);
      if (!/[*{[]/.test(hit.value)) throw new FlipError(`supportFile ${hit.value} from ${config} does not exist; pass --support-file <path|false>`, 2);
    }
  }
  const fallback = ['js', 'jsx', 'ts', 'tsx'].map(ext => path.join(cwd, 'cypress/support', `e2e.${ext}`)).find(file => fs.existsSync(file));
  return fallback ? real(fallback) : null;
}

// ------------------------------------------------------------- running
const key = title => JSON.stringify(title);
const show = title => title.join(' > ');

// Temporary files of the run in progress; also removed when a signal handler exits the process
// (flip.mjs restores the spec and releases the lock on SIGINT/SIGTERM/SIGHUP).
const temporary = new Set();
process.on('exit', () => { for (const file of temporary) try { fs.rmSync(file, { force: true }); } catch { /* best effort */ } });

// One bounded cypress run with the recorder injected. Returns the tests with recorder data.
function runCypress({ cwd, specs, only = null, supportFile, configFile, browser, env, timeout, processEnv }) {
  // `cypress run --spec` is a comma-separated list and a comma cannot be escaped in it.
  const comma = specs.find(spec => path.relative(cwd, spec).includes(','));
  if (comma) {
    return { timedOut: false, seconds: 0, tests: [], executed: [], clean: false, cypress: null,
      problem: `cypress could not select ${path.relative(cwd, comma)}: a comma in a spec path cannot be passed to --spec` };
  }
  const tag = `${process.pid}-${Date.now()}`;
  // The lock and the journal live at the repository root (flip.mjs stateRoot); the run's own
  // temporary files stay inside the Cypress project, where its preprocessor resolves them.
  const runDir = path.join(cwd, STATE_DIR);
  fs.mkdirSync(runDir, { recursive: true });
  const temp = name => path.join(runDir, `cypress-${name}-${tag}`);
  const support = `${temp('support')}${supportFile ? path.extname(supportFile) : '.js'}`;
  const events = `${temp('events')}.json`, job = `${temp('job')}.json`, result = `${temp('result')}.json`, log = `${temp('log')}.txt`;
  // `group` records the run's process group and its owner, so --recover can stop a run that
  // outlived a killed flipper.
  const group = `${temp('group')}.json`;
  const files = [support, events, job, result, `${result}.tmp`, log, group];
  const cleanup = () => {
    for (const file of files) { fs.rmSync(file, { force: true }); temporary.delete(file); }
    try { fs.rmdirSync(runDir); } catch { /* not empty: it also holds the lock when cwd is the repository root */ }
  };
  try {
    for (const file of files) temporary.add(file);
    fs.writeFileSync(support, `// @ts-nocheck\n${supportFile ? `import ${JSON.stringify(supportFile)};\n` : ''};(${RECORDER_SOURCE})(${JSON.stringify({ schema: RECORD_SCHEMA, out: events, only })});\n`);
    fs.writeFileSync(job, JSON.stringify({ cwd, specs: specs.map(spec => path.relative(cwd, spec)), browser, configFile, env, timeout, result, log, group,
      // No retries (a flipped assertion must fail once), and nothing is written to or removed from
      // the project's screenshot/video folders.
      config: { supportFile: support, retries: 0, video: false, screenshotOnRunFailure: false, trashAssetsBeforeRuns: false } }));
    const started = Date.now();
    const run = spawnSync(process.execPath, [RUNNER, job], { cwd, env: processEnv, encoding: 'utf8', timeout: (timeout + 60) * 1000, killSignal: 'SIGTERM' });
    let outcome = null, recorded = null;
    try { outcome = JSON.parse(fs.readFileSync(result, 'utf8')); } catch { /* crashed or killed */ }
    try {
      const lines = fs.readFileSync(events, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      recorded = { cypress: lines[0]?.cypress ?? null, tests: lines.flatMap(line => line.tests.map(test => ({ ...test, spec: line.spec ? real(path.resolve(cwd, line.spec)) : null }))) };
    } catch { /* no test ran or the spec crashed */ }
    let tail = '';
    try { tail = fs.readFileSync(log, 'utf8').trim().split('\n').slice(-4).join('\n'); } catch { /* no log */ }
    const timedOut = Boolean(outcome?.timedOut) || run.error?.code === 'ETIMEDOUT';
    // Tests are identified by spec and title path (the same title may exist in two specs).
    const byKey = new Map((recorded?.tests ?? []).map(test => [`${test.spec}\n${key(test.title)}`, test]));
    const tests = (outcome?.runs ?? []).flatMap(specRun => {
      const spec = specRun.spec ? real(specRun.spec) : null;
      return specRun.tests.map(test => ({ title: test.title, key: `${spec}\n${key(test.title)}`, state: test.state, error: test.error, spec,
        record: byKey.get(`${spec}\n${key(test.title)}`) ?? null }));
    });
    const executed = tests.filter(test => test.state === 'passed' || test.state === 'failed');
    const specErrors = [...(outcome?.runs ?? []).map(specRun => specRun.error).filter(Boolean),
      // Cypress reports an error thrown while the spec loads as a generated test.
      ...tests.filter(test => /uncaught error was detected outside of a test/i.test(test.title.join(' '))).map(test => test.error ?? 'error outside of a test')];
    // Two tests with the same spec and title path cannot be told apart in the results.
    const duplicate = tests.find((test, index) => tests.findIndex(other => other.key === test.key) !== index);
    // Clean: Cypress ran, no spec crashed, and every executed test has recorder data whose state
    // agrees with Cypress's own result.
    const clean = !timedOut && outcome !== null && !outcome.launchError && specErrors.length === 0 && !duplicate &&
      executed.every(test => test.record && test.record.state === test.state);
    return { timedOut, seconds: (Date.now() - started) / 1000, tests, executed, clean,
      problem: timedOut ? 'timeout' : outcome === null ? `cypress did not report a result: ${tail}` : outcome.launchError ? `cypress could not run: ${outcome.launchError}`
        : specErrors.length ? `spec error: ${String(specErrors[0]).slice(0, 300)}` : duplicate ? `two tests share the title path "${show(duplicate.title)}"; their results cannot be told apart`
        : clean ? null : 'recorder data is missing for an executed test',
      cypress: recorded?.cypress ?? null };
  } finally {
    cleanup();
  }
}

// Per-test verdict for an assertion flip (the Cypress counterpart of flip.mjs judgeTest).
export function judgeCypressTest({ state, record, sites, reachedStatically, runClean }) {
  if (!record) return ['error', 'no recorder data for this test'];
  const seen = sites.map(site => ({ site, data: record.sites?.[site.id] ?? { enqueued: 0, in: 0, out: 0, results: [] } }));
  if (state !== 'passed') {
    // Attribution comes from the recorder, not from the error's code frame (code frames are
    // unreliable with TypeScript preprocessors): a `.should()` whose command never finished, or
    // an expect that threw in a command that never finished. An expect that threw in a command
    // which then finished was swallowed, so the failure is somewhere else.
    const at = seen.find(({ site, data }) => site.kind === 'should' ? data.results.includes('unfinished') : data.in > data.out && data.thrown !== 'finished');
    if (at) return ['live', 'the inverted assertion failed the test'];
    const error = record.err ?? {};
    return ['error', `the flipped test failed elsewhere${error.line ? ` (reported at line ${error.line}:${error.column})` : ''}`];
  }
  if (!runClean) return ['error', 'the flipped run was not clean while its tests passed'];
  const swallowed = seen.some(({ site, data }) => site.kind === 'should' ? data.results.includes('unfinished')
    : data.in > 0 && data.out === 0 && site.tail);
  if (swallowed) return ['not-live', 'an assertion failure at the site was swallowed and the test passed'];
  const passed = seen.some(({ site, data }) => site.kind === 'should' ? data.results.includes('passed') : data.out > 0 || data.in > 0);
  if (passed) return ['error', 'both polarities passed at the same site (retry/timing or vacuous)'];
  if (seen.some(({ data }) => data.results.includes('queued'))) {
    return ['not-live', 'the inverted assertion was queued but never ran: the command queue stopped earlier and the test still passed'];
  }
  if (seen.some(({ data }) => data.enqueued > 0)) return ['error', 'the inverted assertion was queued but the recorder could not follow it'];
  if (reachedStatically || (record.reach?.[0] ?? 0) > 0) return ['not-live', 'the inverted assertion never ran in a test that reached the code'];
  return ['not-reached', 'no evidence that this test reached the flagged code'];
}

// ------------------------------------------------------------- main check
export function cypressFlip(options) {
  const cwd = real(options.cwd);
  acquireLock(cwd);
  try {
    return flipLocked({ ...options, cwd });
  } finally {
    releaseLock();
  }
}

function lineTarget(source, line) {
  const start = source.lineStarts[line - 1];
  if (start === undefined) return null;
  const raw = source.text.slice(start, source.lineStarts[line] ?? source.text.length);
  const from = start + (raw.length - raw.trimStart().length), to = start + raw.trimEnd().length;
  if (to <= from) return null;
  // The outermost statement that starts on this line.
  let best = null;
  const visit = node => {
    const nodeStart = node.getStart(source.ast);
    if (!best && nodeStart >= from && nodeStart < to && (ts.isStatement(node) || ts.isExpression(node))) { best = node; return; }
    if (nodeStart <= to && node.getEnd() >= from) ts.forEachChild(node, visit);
  };
  ts.forEachChild(source.ast, visit);
  while (best && !ts.isStatement(best) && best.parent) best = best.parent;
  return best ? { start: best.getStart(source.ast), end: best.getEnd(), node: best } : null;
}

function flipLocked({ scan = null, targets = [], cwd, specs: specOption = [], configFile = null, supportFile: supportOption = null, browser = null,
  env = {}, timeout = 600, flipTimeout = null, processEnv = process.env }) {
  const supportFile = findSupportFile(cwd, supportOption, configFile);
  const base = { cwd, supportFile, configFile, browser, env, processEnv };
  const optionSpecs = specOption.map(spec => real(path.resolve(cwd, spec)));
  const findings = [
    ...(scan?.findings ?? []).filter(finding => finding.severity === 'P0').map(finding => ({ ...finding, mode: CY_MODES[finding.patternId] ?? null })),
    ...targets.map(target => ({ patternId: 'target', file: path.resolve(cwd, target.file), line: target.line, column: 1, mode: 'target' })),
  ];
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : SPEC_FILE.test(entry.name) ? [real(full)] : [];
  });
  let allSpecs = null;
  let runs = 0, seconds = 0, cypressVersion = null;
  const originals = new Map(), sources = new Map(), cache = new Map();
  const sourceOf = file => sources.get(file) ?? sources.set(file, new SourceIndex(file)).get(file);
  let launchRetries = 0;
  const run = options => {
    let result = runCypress({ ...base, timeout, ...options });
    runs++; seconds += result.seconds;
    // Cypress sometimes exits without results ("Could not find Cypress test run results").
    // Such a run executed no test and says nothing about the spec: run it once more.
    if (!result.timedOut && result.tests.length === 0 && /^cypress (could not run:|did not report)/.test(result.problem ?? '')) {
      launchRetries++;
      result = runCypress({ ...base, timeout, ...options });
      runs++; seconds += result.seconds;
    }
    cypressVersion = result.cypress ?? cypressVersion;
    return result;
  };
  const originalRun = (specs, only) => {
    const id = `${specs.join('|')}#${only ? only.join('|') : '*'}`;
    if (!originals.has(id)) originals.set(id, run({ specs, only }));
    return originals.get(id);
  };
  const summary = result => ({ clean: result.clean, seconds: result.seconds, timedOut: result.timedOut, ...(result.problem ? { problem: result.problem } : {}) });
  // Edits are offsets into the text that was parsed: flip.mjs refuses (per-file lock, planned
  // hash) a file whose bytes are no longer the ones that were planned on.
  const rewritten = (file, edits, options) => {
    const source = sourceOf(file);
    return withRewrittenFile(file, applyEdits(source.text, edits), () => run(options), crypto.createHash('sha256').update(source.bytes).digest('hex'));
  };

  const check = finding => {
    const file = real(finding.file);
    const baseRow = { patternId: finding.patternId, file: finding.file, line: finding.line, column: finding.column };
    const done = (verdict, reason, extra = {}) => ({ ...baseRow, flip: verdict, reason, ...extra });
    if (!finding.mode) return done('flip-excluded', 'pattern has no Cypress check');
    if (!file.startsWith(cwd + path.sep) || file.split(path.sep).includes('node_modules')) {
      return done('flip-excluded', 'file is outside the test project; product code is never modified');
    }
    if (!fs.existsSync(file)) return done('flip-error', 'file not found');
    const source = sourceOf(file);
    const tree = testTree(source);
    const isSpec = SPEC_FILE.test(file) || optionSpecs.includes(file) || /[\\/]cypress[\\/](e2e|integration)[\\/]/.test(file);
    let mode = finding.mode, span;
    if (mode === 'target') {
      span = lineTarget(source, finding.line);
      if (!span) return done('flip-excluded', 'no code on the target line');
      if (handlerSites(source, span.start, span.end).some(site => source.position(site.node.getStart(source.ast)).line === finding.line)) mode = 'handler';
      else if (tree.onlySites.some(site => site.line === finding.line)) mode = 'only';
      else if (ts.isIfStatement(span.node)) mode = 'gated';
    } else {
      span = { start: finding.start, end: finding.end };
    }
    baseRow.mode = mode === 'target' || mode === 'gated' || mode === 'swallow' || mode === 'vacuous' ? 'assertion' : mode;

    // Which specs and tests exercise this code.
    const select = node => {
      if (isSpec) {
        const enclosing = node ? enclosingTest(tree, node) : null;
        if (enclosing && enclosing.test.title !== null) return { specs: [file], tests: [enclosing.test.title], enclosing, selectionSource: 'enclosing test' };
        return { specs: [file], tests: null, enclosing, selectionSource: 'spec file' };
      }
      if (optionSpecs.length) return { specs: optionSpecs, tests: null, enclosing: null, selectionSource: '--spec' };
      allSpecs ??= walk(cwd);
      const reaching = [...new Set(staticReach(file, allSpecs).map(target => target.file))];
      return { specs: reaching, tests: null, enclosing: null, selectionSource: 'static import graph' };
    };

    // ------------------------------------------------------- focus removal (#7)
    if (mode === 'only') {
      if (!isSpec) return done('flip-excluded', 'a .only outside a spec file is not checked');
      if (!tree.onlySites.length) return done('flip-excluded', 'no .only found in this spec');
      const id = `only:${file}`;
      if (cache.has(id)) return { ...cache.get(id), ...baseRow, duplicateOf: cache.get(id).line };
      const staticHidden = tree.tests.filter(test => test.hiddenByOnly).map(test => ({ title: show(test.titlePath.map(part => part ?? '<dynamic>')), line: test.line }));
      const meta = { onlySites: tree.onlySites.map(site => site.line), staticHidden };
      const original = originalRun([file], null);
      meta.originalRun = { ...summary(original), ran: original.executed.map(test => show(test.title)) };
      const row = (() => {
        if (original.timedOut) return done('only-error', `timeout: the original run exceeded ${timeout}s; raise --timeout`, meta);
        if (!original.executed.length) return done('only-error', `the original run executed no test: ${original.problem ?? 'nothing ran'}`, meta);
        const bound = flipTimeout ?? Math.max(120, Math.ceil(3 * original.seconds + 60));
        const removed = rewritten(file, tree.onlySites.map(site => ({ start: site.start, end: site.end, text: '' })), { specs: [file], only: null, timeout: bound });
        meta.focusRemovedRun = summary(removed); meta.flipTimeoutSeconds = bound;
        if (removed.timedOut) return done('only-error', `timeout: the run without .only exceeded ${bound}s; raise --flip-timeout`, meta);
        if (!removed.executed.length || !removed.clean) return done('only-error', `the run without .only is not clean: ${removed.problem ?? 'no test ran'}`, meta);
        const ran = new Set(original.executed.map(test => test.key));
        const lineOf = title => tree.tests.find(test => key(test.titlePath) === key(title))?.line ?? null;
        const hidden = removed.executed.filter(test => !ran.has(test.key)).map(test => ({ title: show(test.title), line: lineOf(test.title), state: test.state,
          ...(test.state === 'failed' ? { error: (test.record?.err?.message ?? test.error ?? '').split('\n')[0].slice(0, 300) } : {}) }));
        meta.hiddenTests = hidden;
        if (!hidden.length) return done('only-hides-nothing', 'the spec runs the same tests without .only', meta);
        const failing = hidden.filter(test => test.state === 'failed').length;
        const focusedGreen = original.executed.every(test => test.state === 'passed');
        return done('only-hides-tests', `.only keeps ${hidden.length} test(s) in this spec from running (${hidden.length - failing} pass, ${failing} fail when it is removed)` +
          (focusedGreen ? ': a break they guard stays green' : '; the focused test(s) are not all green themselves'), meta);
      })();
      cache.set(id, row);
      return row;
    }

    // ------------------------------------------------------- handler disable (#3b)
    if (mode === 'handler') {
      const handlers = handlerSites(source, span.start, span.end).filter(site => finding.mode !== 'target' || site.line === finding.line);
      if (!handlers.length) return done('flip-excluded', "no cy.on / Cypress.on 'fail' or 'uncaught:exception' handler here");
      const handler = handlers[0];
      const id = `handler:${file}:${handler.node.getStart(source.ast)}`;
      if (cache.has(id)) return { ...cache.get(id), ...baseRow, duplicateOf: cache.get(id).line };
      const selection = select(handler.node);
      const meta = { handler: { event: handler.event, scope: handler.scope, line: handler.line }, selectionSource: selection.selectionSource,
        specs: selection.specs.map(spec => path.relative(cwd, spec)) };
      const row = (() => {
        if (!selection.specs.length) return done('not-reached', 'no spec is known to load this handler; pass --spec', meta);
        const original = originalRun(selection.specs, selection.tests);
        const green = original.executed.filter(test => test.state === 'passed');
        const passive = field => green.filter(test => (test.record?.[field] ?? []).length).map(test => ({ test: show(test.title), [field]: test.record[field].slice(0, 3) }));
        meta.originalRun = { ...summary(original), passed: green.length, failed: original.executed.length - green.length,
          swallowedUncaughtExceptions: passive('uncaught'), failedAssertionsInPassingTests: passive('assertsFailed') };
        if (original.timedOut) return done('handler-error', `timeout: the original run exceeded ${timeout}s; raise --timeout`, meta);
        if (!original.executed.length) return done('not-reached', `the original run executed no test: ${original.problem ?? 'nothing ran'}`, meta);
        if (!green.length || !original.clean) return done('handler-error', `original run is not usable: ${original.problem ?? 'no test passed'}`, meta);
        const bound = flipTimeout ?? Math.max(120, Math.ceil(3 * original.seconds + 60));
        const disabled = rewritten(file, [handler.edit], { specs: selection.specs, only: selection.tests, timeout: bound });
        meta.disabledRun = summary(disabled); meta.flipTimeoutSeconds = bound;
        if (disabled.timedOut) return done('handler-error', `timeout: the run without the handler exceeded ${bound}s; raise --flip-timeout`, meta);
        const after = new Map(disabled.tests.map(test => [test.key, test]));
        const broken = green.filter(test => after.get(test.key)?.state === 'failed').map(test => ({ test: show(test.title),
          error: (after.get(test.key).record?.err?.message ?? after.get(test.key).error ?? '').split('\n').filter(Boolean).slice(0, 3).join(' ').slice(0, 300) }));
        const missing = green.filter(test => !['passed', 'failed'].includes(after.get(test.key)?.state));
        if (broken.length) {
          return done('handler-masks-failure', `${broken[0].test}: passes only because the '${handler.event}' handler swallows an error (${broken.length} of ${green.length} passing test(s) fail without it)` +
            (disabled.clean ? '' : `; note: the run without the handler was not clean (${disabled.problem})`), { ...meta, maskedTests: broken });
        }
        if (missing.length || !disabled.clean) return done('handler-error', `the run without the handler is not clean: ${disabled.problem ?? 'a test did not run'}`, meta);
        return done('handler-inert', `all ${green.length} passing test(s) still pass without the '${handler.event}' handler: it swallowed nothing in this run`, meta);
      })();
      cache.set(id, row);
      return row;
    }

    // ------------------------------------------------------- assertion flip (+ gate flip)
    const region = mode === 'target' ? { node: span.node, start: span.start, end: span.end, kind: ts.SyntaxKind[span.node.kind] }
      : mode === 'gated' && finding.mode === 'target' ? { node: span.node, start: span.start, end: span.end, kind: 'IfStatement' }
      : flaggedRegion(source, { ...finding, start: span.start, end: span.end }, mode === 'vacuous' ? 'vacuous' : mode);
    const ranges = region.ranges ?? [{ start: region.start, end: region.end }];
    const plan = cypressSites(source, ranges);
    const edits = [...plan.sites.flatMap(site => site.edits), ...reachEdit(source, region)];
    const publicSites = plan.sites.map(({ edits: siteEdits, offset, endOffset, id, ...rest }) => rest);
    const staticVacuity = plan.sites.length && plan.sites.every(site => site.staticVacuity) ? plan.sites[0].staticVacuity : null;
    baseRow.executionIsEvidence = mode !== 'vacuous' && !staticVacuity;
    if (!plan.sites.length) {
      return done('flip-excluded', plan.excluded.length ? plan.excluded.map(entry => entry.reason).join('; ') : 'no assertion site (.should / .and / expect) in the flagged region',
        { excludedSites: plan.excluded });
    }
    const id = `flip:${file}:${ranges.map(range => `${range.start}-${range.end}`).join(',')}`;
    if (cache.has(id)) return { ...cache.get(id), ...baseRow, duplicateOf: cache.get(id).line };
    const selection = select(region.node);
    const meta = { selectionSource: selection.selectionSource, specs: selection.specs.map(spec => path.relative(cwd, spec)),
      ...(selection.tests ? { tests: selection.tests } : {}), flippedSites: publicSites, excludedSites: plan.excluded, ...(staticVacuity ? { staticVacuity } : {}) };
    const row = (() => {
      if (!selection.specs.length) return done('not-reached', 'no spec is known to reach the flagged code; pass --spec', meta);
      const original = originalRun(selection.specs, selection.tests);
      // With an enclosing test, only that test (spec + full title path) is judged: the selection is
      // by leaf title, so a same-titled test in another describe also ran and is not this code's test.
      const own = selection.tests && selection.enclosing && !selection.enclosing.test.titlePath.includes(null)
        ? `${file}\n${key(selection.enclosing.test.titlePath)}` : null;
      const green = original.executed.filter(test => test.state === 'passed' && (!own || test.key === own));
      meta.originalRun = { ...summary(original), green: green.length > 0 && original.clean, relevantTests: green.map(test => show(test.title)),
        ignoredOriginalFailures: original.executed.filter(test => test.state !== 'passed').map(test => show(test.title)),
        swallowedFailures: green.filter(test => test.record?.assertsFailed.length || test.record?.unfinished.length || test.record?.uncaught.length)
          .map(test => ({ test: show(test.title), failedAssertions: test.record.assertsFailed.slice(0, 3), unfinishedCommands: test.record.unfinished, uncaughtExceptions: test.record.uncaught.slice(0, 3) })) };
      if (original.timedOut) return done('flip-error', `timeout: the original run exceeded ${timeout}s; raise --timeout`, meta);
      if (!original.executed.length) {
        return done(original.problem ? 'flip-error' : 'not-reached', original.problem ? `original run: ${original.problem}`
          : `the selected test(s) did not run (skipped, or hidden by a .only): ${(selection.tests ?? selection.specs.map(spec => path.basename(spec))).join(', ')}`, meta);
      }
      if (own && !original.executed.some(test => test.key === own)) return done('not-reached', `the enclosing test did not run (skipped, or hidden by a .only): ${show(selection.enclosing.test.titlePath)}`, meta);
      if (!green.length || !original.clean) return done('flip-error', `original run of the reaching test(s) is not green${original.problem ? `: ${original.problem}` : ''}`, meta);
      const bound = flipTimeout ?? Math.max(120, Math.ceil(3 * original.seconds + 60));
      meta.flipTimeoutSeconds = bound;
      const options = { specs: selection.specs, only: selection.tests, timeout: bound };
      const flipped = rewritten(file, edits, options);
      meta.flippedRun = summary(flipped);

      if (flipped.timedOut) return done('flip-error', `timeout: the flipped run exceeded ${bound}s (max(120, 3 x original + 60)); raise --flip-timeout`, meta);
      if (!flipped.tests.length) return done('flip-error', `the flipped run reported no test (load error or Cypress crash): ${flipped.problem ?? ''}`, meta);

      const after = new Map(flipped.tests.map(test => [test.key, test]));
      const perTest = green.map(test => {
        const now = after.get(test.key);
        if (!now || !['passed', 'failed'].includes(now.state)) return { key: test.key, test: show(test.title), status: now?.state ?? 'missing', verdict: 'error', why: 'the test did not run in the flipped run' };
        const reachedStatically = Boolean(own && selection.enclosing.direct && test.key === own);
        const [verdict, why] = judgeCypressTest({ state: now.state, record: now.record, sites: plan.sites, reachedStatically, runClean: flipped.clean });
        const failure = now.state === 'failed' ? { message: (now.record?.err?.message ?? now.error ?? '').split('\n')[0].slice(0, 200),
          line: now.record?.err?.line ?? null, column: now.record?.err?.column ?? null } : null;
        return { key: test.key, test: show(test.title), status: now.state, verdict, why, ...(failure ? { failure } : {}) };
      });
      // Gate flip (#5a): one more run with the guarding condition forced to its skip branch. It is
      // skipped when no reaching test evaluated the gate.
      const gate = mode === 'gated' ? planGateFlip(source, region, plan.sites, CYPRESS_READ_ONLY) : null;
      if (!gate) meta.gateFlip = { verdict: 'not-applicable', reason: 'not a #5a candidate' };
      else if (gate.unsupported) meta.gateFlip = { verdict: 'gate-unsupported', reason: gate.unsupported, ...(gate.condition ? { condition: gate.condition } : {}) };
      else if (perTest.every(entry => entry.verdict === 'not-reached')) meta.gateFlip = { verdict: 'not-applicable', reason: 'no reaching test evaluated the gate' };
      else {
        const gated = rewritten(file, [gate], options);
        const after = new Map(gated.tests.map(test => [test.key, test]));
        const failing = green.filter(test => after.get(test.key)?.state === 'failed');
        const missing = green.filter(test => !['passed', 'failed'].includes(after.get(test.key)?.state));
        meta.gateFlip = { condition: gate.condition, forced: gate.forced, seconds: gated.seconds,
          ...(gated.timedOut ? { verdict: 'gate-error', reason: `timeout: the gate run exceeded ${bound}s; raise --flip-timeout` }
            : failing.length ? { verdict: 'gate-required', reason: 'skipping the gate fails a reaching test', tests: failing.map(test => show(test.title)),
              ...(gated.clean ? {} : { uncleanRun: gated.problem }) }
            : missing.length || !gated.clean ? { verdict: 'gate-error', reason: `the gate run is not clean: ${gated.problem ?? 'a test did not run'}` }
            : { verdict: 'gate-skippable', reason: `with \`${gate.condition}\` forced ${gate.forced} (the skip branch) the reaching test(s) still pass: a feature break that skips the gate stays green`,
              tests: green.map(test => show(test.title)) }) };
      }
      const of = verdict => perTest.filter(entry => entry.verdict === verdict);
      // "Both polarities passed" in a test whose ORIGINAL run already carried a swallowed failure:
      // one trace run (markers only, nothing inverted) shows whether that failure is at this site.
      // Only then is it a verdict; a swallowed failure elsewhere in the test proves nothing here.
      const suspects = perTest.filter(entry => entry.verdict === 'error' && entry.status === 'passed' && flipped.clean &&
        green.some(test => test.key === entry.key && (test.record?.assertsFailed.length || test.record?.unfinished.length)));
      if (suspects.length && !of('live').length) {
        const traced = rewritten(file, edits.filter(edit => !edit.invert), options);
        meta.traceRun = summary(traced);
        const byKey = new Map(traced.tests.map(test => [test.key, test]));
        for (const entry of suspects) {
          const now = byKey.get(entry.key);
          const swallowedAtSite = traced.clean && now?.state === 'passed' && plan.sites.some(site => {
            const data = now.record?.sites?.[site.id];
            return data && (site.kind === 'should' ? data.results.includes('unfinished') : data.in > 0 && data.out === 0 && site.tail);
          });
          if (swallowedAtSite) {
            entry.verdict = 'not-live';
            entry.why = 'the original assertion fails at this site and the failure is swallowed (trace run); the inverted one passes';
          }
        }
      }
      // Row verdict. Any test that fails at the inverted site makes the assertion live; an
      // inconclusive test is never turned into a verdict; "still passes" needs every reaching
      // test to pass cleanly without it.
      // `key` (spec + title path) identifies a test internally; the report shows the title only.
      meta.perTest = perTest.map(({ key: testKey, ...rest }) => rest);
      const live = of('live').map(entry => entry.test), still = of('not-live').map(entry => entry.test);
      if (live.length) {
        return done('flipped-fails-as-expected', `${of('live')[0].test}: ${of('live')[0].why}${staticVacuity ? ` (but ${staticVacuity}: running is not evidence)` : ''}`
          + (still.length ? ` (mixed: ${still.length} other reaching test(s) pass without running it)` : ''),
          { ...meta, ...(still.length ? { mixed: true, liveTests: live, stillPassingTests: still } : {}) });
      }
      if (of('error').length) return done('flip-error', `inconclusive: ${[...new Set(of('error').map(entry => entry.why))].join('; ')}`, meta);
      if (still.length) return done('flipped-still-passes', `${of('not-live')[0].test}: ${of('not-live')[0].why}`, { ...meta, stillPassingTests: still });
      return done('not-reached', [...new Set(perTest.map(entry => entry.why))].join('; '), meta);
    })();
    cache.set(id, row);
    return row;
  };
  // A file that changed after it was planned on (flip.mjs code 5) is an error row, not a crash:
  // nothing was modified.
  const rows = findings.map(finding => {
    try { return check(finding); } catch (error) {
      if (!(error instanceof FlipError) || error.code !== 5) throw error;
      return { patternId: finding.patternId, file: finding.file, line: finding.line, column: finding.column, flip: 'flip-error', reason: error.message };
    }
  });
  const counts = {};
  for (const row of rows) counts[row.flip] = (counts[row.flip] ?? 0) + 1;
  return { schema: SCHEMA, scope: 'Cypress e2e only; one run per check; evidence about this run, not a proof about other data', cypress: cypressVersion,
    supportFile: supportFile ? path.relative(cwd, supportFile) : null, cost: { runs, seconds: Math.round(seconds * 10) / 10, launchRetries }, counts, candidates: rows };
}

// --record: run spec(s) unmodified with the recorder only and report what each test executed.
export function cypressRecord({ cwd: cwdOption, specs, configFile = null, supportFile: supportOption = null, browser = null, env = {}, timeout = 600, processEnv = process.env }) {
  const cwd = real(cwdOption);
  acquireLock(cwd);
  try {
    const result = runCypress({ cwd, specs: specs.map(spec => real(path.resolve(cwd, spec))), only: null,
      supportFile: findSupportFile(cwd, supportOption, configFile), configFile, browser, env, timeout, processEnv });
    return { schema: RECORD_SCHEMA, cypress: result.cypress, clean: result.clean, ...(result.problem ? { problem: result.problem } : {}), seconds: Math.round(result.seconds * 10) / 10,
      tests: result.tests.map(test => {
        const record = test.record;
        const flags = [];
        if (test.state === 'passed' && record) {
          if (record.asserts === 0) flags.push('passed-without-explicit-assertion');
          if (record.assertsFailed.length || record.unfinished.length) flags.push('passed-with-swallowed-failure');
          if (record.uncaught.length) flags.push('passed-with-swallowed-uncaught-exception');
        }
        return { spec: test.spec ? path.relative(cwd, test.spec) : null, title: show(test.title), state: test.state, flags,
          ...(record ? { assertions: record.asserts, failedAssertions: record.assertsFailed, unfinishedCommands: record.unfinished, uncaughtExceptions: record.uncaught } : {}) };
      }) };
  } finally {
    releaseLock();
  }
}

// --recover: restore a spec left modified by a killed run, and drop leftover temporary files.
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

export function cypressRecover(cwd) {
  const dirs = [...new Set([path.join(real(cwd), STATE_DIR), path.join(stateRoot(cwd), STATE_DIR)])];
  // Never follow a symlinked state directory: recover deletes and restores through it.
  for (const dir of dirs) {
    let stat = null;
    try { stat = fs.lstatSync(dir); } catch { /* no state directory */ }
    if (stat?.isSymbolicLink()) throw new FlipError(`${dir} is a symbolic link; refusing to recover through it`, 3);
  }
  // A Cypress run whose flipper was killed keeps running in its own process group: stop it before
  // its spec is restored. Hold the project lock while checking the dead owner and exact job path.
  let groupsKilled = 0;
  const result = recover(cwd, () => {
    for (const dir of dirs) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch { /* no state directory */ }
      for (const name of names.filter(entry => /^cypress-group-\d+-/.test(entry))) {
        let record = null;
        try { record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { /* unreadable */ }
        const job = path.join(dir, name.replace('cypress-group-', 'cypress-job-'));
        if (!Number.isInteger(record?.pgid) || record.pgid <= 1 || !Number.isInteger(record.owner) || pidAlive(record.owner) || record.job !== job) continue;
        const fullCommandFlags = process.platform === 'linux' ? '-af' : '-fl';
        const members = spawnSync('pgrep', ['-g', String(record.pgid), fullCommandFlags], { encoding: 'utf8' }).stdout ?? '';
        const jobArgument = new RegExp(`(?:^|\\s)${job.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
        if (!members.split('\n').some(line => jobArgument.test(line))) continue;
        try { process.kill(-record.pgid, 'SIGKILL'); groupsKilled++; } catch { /* already gone */ }
      }
    }
  });
  let removed = 0;
  for (const dir of dirs) {
    try {
      for (const name of fs.readdirSync(dir)) {
        // cypress-<kind>-<pid>-<time>: leave the files of a run that is alive (it may have started
        // after recover() released the lock).
        const pid = Number(/^cypress-[a-z]+-(\d+)-/.exec(name)?.[1]);
        if (pid && !pidAlive(pid)) { fs.rmSync(path.join(dir, name), { force: true }); removed++; }
      }
    } catch { /* no state directory */ }
  }
  return { ...result, temporaryFilesRemoved: removed, processGroupsKilled: groupsKilled };
}

function text(report) {
  if (report.schema === RECORD_SCHEMA) {
    return report.tests.map(test => `${test.spec} :: ${test.title} ${test.state} assertions=${test.assertions ?? 'n/a'}${test.flags.length ? ` ${test.flags.join(',')}` : ''}`).join('\n') + '\n';
  }
  const lines = [`cypress assertion-flip (Cypress ${report.cypress ?? 'unknown'}): ${report.cost.runs} runs, ${report.cost.seconds}s`];
  for (const c of report.candidates) {
    const gate = c.gateFlip && c.gateFlip.verdict !== 'not-applicable' ? ` gate=${c.gateFlip.verdict}` : '';
    lines.push(`${c.file}:${c.line}:${c.column} ${c.patternId} ${c.flip}${gate} — ${c.reason}`);
    for (const hidden of c.hiddenTests ?? []) lines.push(`    hidden: ${hidden.title} (line ${hidden.line ?? '?'}) ${hidden.state}${hidden.error ? `: ${hidden.error}` : ''}`);
    for (const masked of c.maskedTests ?? []) lines.push(`    masked: ${masked.test}: ${masked.error}`);
  }
  lines.push(`counts: ${JSON.stringify(report.counts)}`);
  return lines.join('\n') + '\n';
}

function main(argv) {
  const allowed = ['--scan', '--target', '--spec', '--record', '--cwd', '--config-file', '--support-file', '--browser', '--env', '--timeout', '--flip-timeout',
    '--format', '--output', '--typescript'];
  if (argv[0] === '--recover') {
    const cwd = argv[1] === '--cwd' && argv[2];
    if (!cwd || argv.length !== 3) { process.stderr.write('usage: cypress-flip.mjs --recover --cwd <project>\n'); return 2; }
    const result = cypressRecover(cwd);
    process.stdout.write(JSON.stringify(result) + '\n');
    return result.status === 'conflict' ? 4 : 0;
  }
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!allowed.includes(argv[i]) || argv[i + 1] === undefined) {
      process.stderr.write(`usage: cypress-flip.mjs ${allowed.map(a => `[${a} …]`).join(' ')}\n`);
      return 2;
    }
    const name = argv[i].slice(2);
    args[name] = ['target', 'spec', 'record'].includes(name) && args[name] ? `${args[name]},${argv[i + 1]}` : argv[i + 1];
  }
  if (!args.cwd || !(args.scan || args.target || args.record)) { process.stderr.write('cypress-flip.mjs: --cwd and one of --scan, --target, --record are required\n'); return 2; }
  if (args.typescript) setTypeScriptPath(args.typescript);
  const list = value => (value ? value.split(',').filter(Boolean) : []);
  const common = { cwd: args.cwd, configFile: args['config-file'] ?? null, supportFile: args['support-file'] ?? null, browser: args.browser ?? null,
    env: args.env ? JSON.parse(args.env) : {}, timeout: Number(args.timeout ?? 600) };
  const report = args.record ? cypressRecord({ ...common, specs: list(args.record) }) : cypressFlip({ ...common,
    scan: args.scan ? JSON.parse(fs.readFileSync(args.scan, 'utf8')) : null,
    targets: list(args.target).map(target => { const at = target.lastIndexOf(':'); return { file: target.slice(0, at), line: Number(target.slice(at + 1)) }; }),
    specs: list(args.spec), flipTimeout: args['flip-timeout'] ? Number(args['flip-timeout']) : null });
  const body = (args.format ?? 'json') === 'text' ? text(report) : JSON.stringify(report, null, 1) + '\n';
  if (args.output) fs.writeFileSync(args.output, body); else process.stdout.write(body);
  return 0;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) {
    releaseLock();
    process.stderr.write(`cypress-flip.mjs: ${error.message}\n`);
    process.exitCode = error instanceof FlipError ? error.code : 2;
  }
}
