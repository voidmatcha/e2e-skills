// SPDX-License-Identifier: Apache-2.0
// Narrow, single-file origin checks for experimental gate probes. Never loads
// project imports/configuration. Unknown helpers, fixtures and escapes refuse.
import { ts, checkerFor } from './match.mjs';

const LOCATORS = new Set(['locator', 'getByRole', 'getByText', 'getByTestId', 'getByLabel',
  'getByPlaceholder', 'getByAltText', 'getByTitle']);
const REFINEMENTS = new Set(['first', 'last', 'nth', 'filter', 'and', 'or']);
const LOCATOR_READS = new Set(['isVisible', 'isHidden', 'isEnabled', 'isDisabled', 'isChecked',
  'isEditable', 'count', 'textContent', 'innerText', 'innerHTML', 'inputValue', 'getAttribute',
  'allTextContents', 'allInnerTexts', 'boundingBox', 'waitFor']);
const REGISTRATIONS = new Set(['only', 'skip', 'fixme', 'fail', 'beforeEach', 'afterEach']);
const QUERIES = new Set(['find', 'children', 'closest', 'parent', 'parents', 'siblings', 'next',
  'prev', 'eq', 'not', 'filter', 'first', 'last']);
const STRINGS = new Set(['includes', 'startsWith', 'endsWith', 'trim', 'toLowerCase', 'toUpperCase', 'at']);
// Inherited Object methods and jQuery's instance extend() can replace a probe
// or return the same object under an untracked alias. Direct calls are not enough.
const RECEIVER_ESCAPES = new Set(['__defineGetter__', '__defineSetter__', 'valueOf', 'extend']);
const cache = new WeakMap();

export function gateProbes(source) {
  if (cache.has(source)) return cache.get(source);
  const checker = checkerFor(source);
  const ids = [];
  const walk = node => { if (ts.isIdentifier(node)) ids.push(node); ts.forEachChild(node, walk); };
  walk(source.ast);
  const unwrap = node => {
    while (node && (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ||
      ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node))) node = node.expression;
    return node;
  };
  const symbol = node => checker?.getSymbolAtLocation(node);
  const declaration = node => {
    const declarations = symbol(node)?.declarations;
    return declarations?.length === 1 ? declarations[0] : null;
  };
  const official = (node, name) => {
    const d = declaration(node);
    return d && ts.isImportSpecifier(d) && !d.isTypeOnly && !d.parent.parent.isTypeOnly &&
      (d.propertyName ?? d.name).text === name &&
      ['@playwright/test', 'playwright/test'].includes(d.parent.parent.parent.moduleSpecifier?.text);
  };
  const refs = node => ids.filter(id => symbol(node) ? symbol(id) === symbol(node) : !symbol(id) && id.text === node.text);
  const active = new Set();
  // A local assignment or escape can replace methods on an otherwise genuine
  // receiver. Accept direct calls, official expect(), and closed const aliases.
  const closed = node => {
    const key = symbol(node) ?? node.text;
    if (active.has(key)) return false;
    active.add(key);
    const okay = refs(node).every(id => {
      const p = id.parent;
      if ((ts.isVariableDeclaration(p) || ts.isBindingElement(p) || ts.isParameter(p) || ts.isImportSpecifier(p)) && p.name === id) return true;
      if (ts.isPropertyAccessExpression(p) && p.expression === id && ts.isCallExpression(p.parent) && p.parent.expression === p)
        return !RECEIVER_ESCAPES.has(p.name.text);
      if (ts.isCallExpression(p) && p.expression === id) return true;
      if (ts.isVariableDeclaration(p) && p.initializer === id && ts.isIdentifier(p.name) &&
        (p.parent.flags & ts.NodeFlags.Const)) return closed(p.name);
      if (ts.isCallExpression(p) && p.arguments.includes(id) && ts.isIdentifier(p.expression) && official(p.expression, 'expect')) return true;
      return false;
    });
    active.delete(key);
    return okay;
  };
  const global = (node, name) => ts.isIdentifier(node) && node.text === name && !symbol(node) && closed(node);
  // Computed writes/aliases of the ambient object are not resolved here.
  // Their presence refuses globals, rather than overlooking a local override.
  const ambient = ids.some(id => ['globalThis', 'window', 'self', 'global'].includes(id.text));
  const unchanged = names => !ambient && ids.filter(id => names.includes(id.text) && !symbol(id)).every(closed);
  const testRegistration = call => {
    let callee = call.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      if (!REGISTRATIONS.has(callee.name.text)) return false;
      callee = callee.expression;
    }
    if (!ts.isIdentifier(callee) || !official(callee, 'test')) return false;
    // Any use/extend, computed access, alias or escape invalidates this file's
    // built-in fixture proof, even when it appears after the tested callback.
    return refs(callee).every(id => {
      const p = id.parent;
      if (ts.isImportSpecifier(p)) return true;
      if (ts.isCallExpression(p) && p.expression === id) return true;
      return ts.isPropertyAccessExpression(p) && p.expression === id && REGISTRATIONS.has(p.name.text) &&
        ts.isCallExpression(p.parent) && p.parent.expression === p;
    });
  };
  const resolving = new Set();
  function kind(input) {
    const node = unwrap(input);
    if (!node || !checker || source.ast.parseDiagnostics.length || resolving.has(node)) return null;
    resolving.add(node);
    const result = resolve(node);
    resolving.delete(node);
    return result;
  }
  function resolve(node) {
    if (ts.isAwaitExpression(node)) return kind(node.expression) === 'promise' ? 'value' : kind(node.expression);
    if (ts.isIdentifier(node)) {
      if (unchanged(['Cypress', 'cy']) && global(node, 'Cypress')) return 'cypress';
      if (unchanged(['Cypress', 'cy']) && global(node, 'cy')) return 'cy';
      const d = declaration(node);
      if (!d || !closed(node)) return null;
      if (ts.isVariableDeclaration(d) && d.initializer && (d.parent.flags & ts.NodeFlags.Const)) return kind(d.initializer);
      if (ts.isBindingElement(d) && !d.initializer && !d.dotDotDotToken &&
        (d.propertyName ?? d.name).text === 'page' && ts.isObjectBindingPattern(d.parent)) {
        const parameter = d.parent.parent, fn = parameter.parent, call = fn.parent;
        if (ts.isParameter(parameter) && !parameter.initializer && fn.parameters?.[0] === parameter &&
          ts.isCallExpression(call) && call.arguments.includes(fn) && testRegistration(call)) return 'page';
      }
      if (ts.isParameter(d) && !d.initializer && !d.dotDotDotToken) {
        const fn = d.parent, call = fn.parent;
        if (fn.parameters?.[0] === d && ts.isCallExpression(call) && call.arguments[0] === fn &&
          ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'then' &&
          kind(call.expression.expression) === 'cy-query') return 'jquery';
      }
      return null;
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null;
    const name = node.expression.name.text, owner = kind(node.expression.expression);
    if (['page', 'locator'].includes(owner) && LOCATORS.has(name)) return 'locator';
    if (owner === 'locator' && REFINEMENTS.has(name)) return 'locator';
    if (owner === 'locator' && LOCATOR_READS.has(name)) return 'promise';
    if (owner === 'page' && name === 'title') return 'promise';
    if (owner === 'page' && name === 'url') return 'value';
    if (owner === 'promise' && ['then', 'catch'].includes(name)) return 'promise';
    // cy.get('@alias') can yield arbitrary objects created by cy.wrap().
    if (owner === 'cy' && name === 'get' && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) &&
      !node.arguments[0].text.startsWith('@')) return 'cy-query';
    if (owner === 'cy-query' && QUERIES.has(name)) return 'cy-query';
    if (owner === 'cypress' && name === '$') return 'jquery';
    if (owner === 'jquery' && QUERIES.has(name)) return 'jquery';
    return null;
  }
  function builtin(call) {
    const c = call.expression, args = call.arguments;
    if (!unchanged(['Array', 'Boolean', 'String', 'Number', 'RegExp'])) return false;
    if (args.some(ts.isSpreadElement)) return false;
    const literal = n => ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(n.kind);
    if (ts.isIdentifier(c) && !symbol(c) && closed(c)) {
      if (c.text === 'Boolean') return args.length === 1;
      if (['String', 'Number'].includes(c.text)) return args.every(literal);
    }
    if (!ts.isPropertyAccessExpression(c)) return false;
    const owner = unwrap(c.expression), name = c.name.text;
    if (name === 'isArray' && global(owner, 'Array')) return args.length === 1;
    if (ts.isStringLiteralLike(owner) && STRINGS.has(name)) return args.every(literal);
    // Stateful g/y regexes and object-to-string coercion are not reads.
    return ts.isRegularExpressionLiteral(owner) && name === 'test' && !/[gy]/.test(owner.text.slice(owner.text.lastIndexOf('/') + 1)) &&
      args.length === 1 && ts.isStringLiteralLike(args[0]);
  }
  const api = { kind, builtin };
  cache.set(source, api);
  return api;
}
