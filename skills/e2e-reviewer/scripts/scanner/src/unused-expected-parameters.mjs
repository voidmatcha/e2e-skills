// SPDX-License-Identifier: Apache-2.0
// #8 review hint: a verify/assert helper that never reads one of its
// parameters asserts nothing about that value, so each call site may be a
// missing assertion (P0 when the call is the step's only check). The scanner
// cannot see the call sites' outcome, so the helper is listed at P2 with
// reviewHint `unused-expected-parameter`, outside the P0 counts and gates.
//
// Contract:
// - Names start with verify, assert, expect, check or ensure followed by an
//   uppercase letter, a digit, `_` or the end (`verifyDeleted`, `assert_row`,
//   `check`; not `checkout` or `expectations`). Function declarations and
//   expressions, arrows, class and object methods, class properties and
//   `Cypress.Commands.add('<name>', fn)` callbacks qualify.
// - A plain identifier parameter is unused when no reference to it remains
//   after discarding `void p` statements and arguments of `console.*` and
//   `cy.log` calls: a value that is only logged reaches no check. Any other
//   read (a template string, a `test.step` title, a nested closure, a
//   shorthand property) counts as use.
// - Leading-underscore names are not exempt: `_text` in a verify helper is
//   the same unread expected value the #8 contract names.
// - Destructured parameters are skipped: option bags are often read in part
//   and the expected value inside them cannot be named. `this`, body-less
//   signatures and bodies that read `arguments` are skipped too.
import { demoteToReviewHint } from './review-hints.mjs';
import { unwrap, walk, ts } from './source.mjs';

const VERIFY_NAME = /^(?:verify|assert|expect|check|ensure)(?:[A-Z0-9_]|$)/;
const LOGGERS = new Set(['debug', 'error', 'info', 'log', 'trace', 'warn']);

function propertyName(name) {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) ||
      ts.isNoSubstitutionTemplateLiteral(name)) return name.text.replace(/^#/, '');
  return null;
}

function isFunctionLike(node) {
  node = unwrap(node);
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node) ? node : null;
}

function cypressCommandName(call) {
  const callee = unwrap(call.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'add') return null;
  const commands = unwrap(callee.expression);
  if (!ts.isPropertyAccessExpression(commands) || commands.name.text !== 'Commands') return null;
  const root = unwrap(commands.expression);
  if (!ts.isIdentifier(root) || root.text !== 'Cypress') return null;
  const [name] = call.arguments;
  return name && (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) ? name.text : null;
}

// Each helper is visited once, from the node that names it.
function namedHelpers(source) {
  const helpers = [];
  walk(source, node => {
    let name = null, fn = null;
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      name = propertyName(node.name); fn = node;
    } else if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) ||
        ts.isPropertyAssignment(node)) && node.initializer) {
      name = propertyName(node.name); fn = isFunctionLike(node.initializer);
    } else if (ts.isCallExpression(node)) {
      name = cypressCommandName(node);
      fn = name ? node.arguments.slice(1).map(isFunctionLike).find(Boolean) ?? null : null;
    }
    if (name && fn && fn.body && VERIFY_NAME.test(name)) helpers.push({ name, fn });
  });
  return helpers;
}

function discarded(node) {
  // `void p;` and the argument subtree of console.* / cy.log calls.
  for (let current = node; current; current = current.parent) {
    if (ts.isVoidExpression(current) && unwrap(current.expression) === node &&
        ts.isExpressionStatement(current.parent)) return true;
    if (ts.isCallExpression(current) && current.arguments.some(arg => arg.pos <= node.pos && node.end <= arg.end)) {
      const callee = unwrap(current.expression);
      if (ts.isPropertyAccessExpression(callee)) {
        const object = unwrap(callee.expression);
        if (ts.isIdentifier(object) && object.text === 'console' && LOGGERS.has(callee.name.text)) return true;
        if (ts.isIdentifier(object) && object.text === 'cy' && callee.name.text === 'log') return true;
      }
    }
    if (ts.isFunctionLike(current)) return false;
  }
  return false;
}

// Called by reviewCandidates with its parsed source and checker, so this
// slice adds no diagnostics of its own.
export function unusedExpectedParameters(source, checker, filename) {
  const findings = [];
  for (const { fn } of namedHelpers(source)) {
    const params = fn.parameters.filter(param => ts.isIdentifier(param.name) && param.name.text !== 'this');
    if (!params.length) continue;
    const symbols = new Map(params.map(param => [checker.getSymbolAtLocation(param.name), param]));
    const read = new Set();
    let usesArguments = false;
    walk(fn.body, node => {
      if (!ts.isIdentifier(node)) return;
      if (node.text === 'arguments') { usesArguments = true; return; }
      const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      if (symbol && symbols.has(symbol) && !discarded(node)) read.add(symbol);
    });
    // Defaults of later parameters can read an earlier one.
    for (const param of fn.parameters) if (param.initializer) walk(param.initializer, node => {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol && symbols.has(symbol)) read.add(symbol);
      }
    });
    if (usesArguments) continue;
    for (const [symbol, param] of symbols) {
      if (!symbol || read.has(symbol)) continue;
      const start = param.name.getStart(source), position = source.getLineAndCharacterOfPosition(start);
      findings.push({ patternId: '#8', severity: 'P0', disposition: 'candidate', origin: 'ast', file: filename,
        line: position.line + 1, column: position.character + 1, start, end: param.name.end,
        evidence: { kind: 'unused-expected-parameter', requirements: ['verify-helper-callers', 'verify-required-test-outcome'] } });
      demoteToReviewHint(findings.at(-1), 'unused-expected-parameter');
    }
  }
  return findings;
}
