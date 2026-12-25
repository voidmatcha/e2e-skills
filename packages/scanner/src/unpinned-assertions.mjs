// SPDX-License-Identifier: Apache-2.0
// Assertions whose written shape cannot fail (or cannot be waited for), at a
// place where the strict detectors stopped because an import, fixture or
// mutable binding hides who owns `expect` or `page`. Each one is a candidate
// for review. The strict diagnostic stays, so this never completes a report.
import { LOCATOR_MATCHERS } from './names.mjs';
import { createReceivers } from './receivers.mjs';
import { dot, isWritten, unwrap, walk, ts } from './source.mjs';

const QUERIES = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByTestId',
  'getByPlaceholder', 'getByAltText', 'getByTitle']);
const NARROWING = new Set(['filter', 'first', 'last', 'nth', 'and', 'or']);
const PAGE_MATCHERS = new Set(['toHaveURL', 'toHaveTitle']);
const VALUE_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual', 'toBeTruthy', 'toBeFalsy', 'toBeNull',
  'toBeDefined', 'toBeUndefined', 'toContain', 'toContainEqual', 'toMatch', 'toMatchObject', 'toHaveLength',
  'toBeGreaterThan', 'toBeGreaterThanOrEqual', 'toBeLessThan', 'toBeLessThanOrEqual', 'toThrow']);
const ALWAYS = new Set(['toBeTruthy', 'toBeDefined']), ALWAYS_NOT = new Set(['toBeNull', 'toBeUndefined', 'toBeFalsy']);
// Runners and libraries whose `expect` or `page` follows other rules.
const FOREIGN = /^(?:vitest|vitest\/.*|@vitest\/.*|jest|@jest\/.*|node:test|bun:test|mocha|chai|@wdio\/.*|cypress|@testing-library\/.*|@storybook\/.*)$/;

export function unpinnedAssertions(bytes, filename, { scope, undecided = [], reported = [] } = {}) {
  const findings = [];
  if (!undecided.length) return { findings, diagnostics: [] };
  const { source, checker } = createReceivers(bytes, filename, { scope });
  if (source.statements.some(item => ts.isImportDeclaration(item) && ts.isStringLiteral(item.moduleSpecifier) &&
      FOREIGN.test(item.moduleSpecifier.text))) return { findings, diagnostics: [] };

  const declared = node => checker.getSymbolAtLocation(node)?.declarations ?? [];
  // `expect` must be imported by that name; a local or global one is not ours.
  function expectCall(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length < 1 || node.arguments.length > 2 ||
        node.arguments.some(ts.isSpreadElement)) return null;
    let callee = unwrap(node.expression);
    const soft = dot(callee);
    if (soft?.name === 'soft') callee = unwrap(soft.object);
    if (!ts.isIdentifier(callee)) return null;
    // Its owner may be known even where the page is not.
    const owner = scope?.expression(filename, callee);
    if (owner?.complete && owner.kind !== 'playwright-expect') return null;
    const [item, ...rest] = declared(callee);
    return item && !rest.length && ts.isImportSpecifier(item) && !item.isTypeOnly &&
      (item.propertyName ?? item.name).text === 'expect' ? node : null;
  }
  // A name is only a review hint, so where it comes from has to fit: a fixture
  // destructured by a callback, or a variable that is not written out here. A
  // plain parameter can be anything its callers pass. An untyped `this.page` is
  // enough for a missing await, not to claim what an awaited value is.
  function pageLike(node, awaited) {
    node = unwrap(node);
    const field = dot(node);
    if (field) return !awaited && /^page$|Page$/.test(field.name) && unwrap(field.object).kind === ts.SyntaxKind.ThisKeyword;
    if (!ts.isIdentifier(node) || !/^page$|Page$/.test(node.text)) return false;
    const [item, ...rest] = declared(node);
    if (!item || rest.length || isWritten(source, checker, checker.getSymbolAtLocation(node), { properties: true, propertyOnly: true })) return false;
    if (ts.isBindingElement(item)) {
      const parameter = item.parent.parent;
      return !item.initializer && ts.isParameter(parameter) && !parameter.type &&
        (ts.isArrowFunction(parameter.parent) || ts.isFunctionExpression(parameter.parent)) && ts.isCallExpression(parameter.parent.parent);
    }
    if (!ts.isVariableDeclaration(item)) return false;
    return item.initializer ? opensPage(item.initializer) : assigned(checker.getSymbolAtLocation(node)).every(opensPage);
  }
  // Values given to a variable declared without one (`let page; beforeEach(...)`).
  function assigned(symbol) {
    const values = [];
    walk(source, node => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isIdentifier(unwrap(node.left)) && checker.getSymbolAtLocation(unwrap(node.left)) === symbol) values.push(node.right);
    });
    return values;
  }
  function opensPage(value) {
    let initial = unwrap(value);
    // Opening a page is always asynchronous; `const page = render(...)` is not one.
    if (ts.isCallExpression(initial)) return false;
    if (ts.isAwaitExpression(initial)) initial = unwrap(initial.expression);
    // A page object (`new SettingsPage(page)`) may name its methods like
    // Playwright's; a function of this file may return anything.
    return !(ts.isObjectLiteralExpression(initial) || ts.isFunctionLike(initial) || ts.isNewExpression(initial) ||
      ts.isCallExpression(initial) && ts.isIdentifier(unwrap(initial.expression)) && declared(unwrap(initial.expression)).some(fn => !ts.isImportSpecifier(fn)));
  }
  function locatorShape(node, awaited, depth = 0) {
    node = unwrap(node);
    if (depth > 16) return false;
    if (ts.isIdentifier(node)) {
      const [item, ...rest] = declared(node);
      return Boolean(item && !rest.length && ts.isVariableDeclaration(item) && (item.parent.flags & ts.NodeFlags.Const) &&
        item.initializer && locatorShape(item.initializer, awaited, depth + 1));
    }
    if (!ts.isCallExpression(node) || node.questionDotToken) return false;
    const access = dot(node.expression);
    if (!access) return false;
    if (QUERIES.has(access.name)) return pageLike(access.object, awaited) || locatorShape(access.object, awaited, depth + 1);
    return NARROWING.has(access.name) && locatorShape(access.object, awaited, depth + 1);
  }
  const open = node => undecided.some(item => Number.isInteger(item.start) && item.start < node.end &&
    (item.end ?? item.start + 1) > node.getStart(source));
  function record(patternId, severity, node, statement) {
    const start = node.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    if (reported.some(item => item.patternId === patternId && item.start < statement.end && item.end > statement.getStart(source))) return;
    findings.push({ patternId, severity, disposition: 'candidate', origin: 'ast', file: filename,
      line: position.line + 1, column: position.character + 1, start, end: node.end,
      evidence: { kind: 'unresolved-fixture', requirements: ['verify-runtime-binding', 'verify-required-test-outcome'] } });
  }

  walk(source, statement => {
    if (!ts.isExpressionStatement(statement) || !open(statement)) return;
    let value = unwrap(statement.expression);
    const awaited = ts.isAwaitExpression(value);
    if (awaited) value = unwrap(value.expression);
    const called = ts.isCallExpression(value) && !value.questionDotToken;
    const matcher = dot(called ? value.expression : value);
    if (!matcher) return;
    let base = unwrap(matcher.object);
    const modifier = dot(base), negated = modifier?.name === 'not';
    if (negated) base = modifier.object;
    const expected = expectCall(base);
    if (!expected) return;
    if (!called) {
      if (LOCATOR_MATCHERS.has(matcher.name) || PAGE_MATCHERS.has(matcher.name) || VALUE_MATCHERS.has(matcher.name))
        record('#8c', 'P0', value, statement);
      return;
    }
    const subject = unwrap(expected.arguments[0]);
    if (!value.arguments.length && (negated ? ALWAYS_NOT : ALWAYS).has(matcher.name)) {
      const read = ts.isAwaitExpression(subject);
      if (locatorShape(read ? unwrap(subject.expression) : subject, read)) record('#4f', 'P0', value, statement);
      return;
    }
    if (!awaited && (LOCATOR_MATCHERS.has(matcher.name) && locatorShape(subject) ||
        PAGE_MATCHERS.has(matcher.name) && pageLike(subject))) record('#15', 'P1', value, statement);
  });
  return { findings, diagnostics: [] };
}
