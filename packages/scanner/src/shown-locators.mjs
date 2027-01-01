// SPDX-License-Identifier: Apache-2.0
// Same-test evidence about a locator, for review hints only. An absence
// assertion is #4i when nothing shows that its locator can match; a step or a
// positive assertion on the same locator (or inside it) in the same test is
// that evidence. Only steps that always run count: one under a condition,
// in a loop, in a try with a catch, or with its own .catch proves nothing.
import { dot, isWritten, unwrap, walk, ts } from './source.mjs';

const TEST_ROOTS = new Set(['test', 'it', 'specify']);
const ACTIONS = new Set(['click', 'dblclick', 'tap', 'fill', 'type', 'press', 'pressSequentially', 'check', 'uncheck', 'selectOption',
  'setInputFiles', 'hover', 'focus', 'scrollIntoViewIfNeeded', 'dragTo', 'clear']);
// Cypress commands that fail when their subject is missing, queries that narrow
// it, and chainers that no missing element satisfies.
const CY_ACTIONS = new Set(['click', 'dblclick', 'rightclick', 'type', 'clear', 'check', 'uncheck', 'select', 'selectFile', 'trigger', 'focus', 'blur',
  'submit', 'scrollIntoView']);
const CY_QUERIES = new Set(['get', 'contains', 'find', 'first', 'last', 'eq', 'filter']);
const CY_PRESENT = /^(?:exist|be\.(?:visible|checked|disabled|enabled|focused|selected)|contain(?:\.text)?|include\.text|have\.(?:text|value|class|attr|css|id|prop|data))$/;
// Calls that build a Locator, inside another one's arguments.
const BUILDERS = /^(?:locator|frameLocator|getBy\w+|filter|first|last|nth|and|or)$/;
// A Locator built from two alternatives shows that one of them matched, not which.
const WIDENING = new Set(['or']);
// Matchers on a Locator that fail when nothing matches it.
const PRESENT = /^to(?:Be(?:Visible|Attached|Checked|Disabled|Editable|Empty|Enabled|Focused|InViewport)|ContainText|ContainClass|Have(?:Accessible(?:Description|ErrorMessage|Name)|Attribute|Class|CSS|Id|JSProperty|Role|Text|Values?)|MatchAriaSnapshot)$/;
// These accept a list, and an empty list matches nothing.
const LISTED = new Set(['toContainText', 'toContainClass', 'toHaveClass', 'toHaveText', 'toHaveValues']);

export function shownLocators({ source, checker }) {
  const texts = new Map(), written = new Map();
  function squash(node) {
    // Only line breaks in a chain are layout: '.a .b' is not '.a.b'.
    if (!texts.has(node)) texts.set(node, node.getText(source).replace(
      /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|\s*\n\s*/g, (space, text) => text ?? ''));
    return texts.get(node);
  }
  function rewritten(symbol) {
    if (!written.has(symbol)) written.set(symbol, isWritten(source, checker, symbol, { properties: true }));
    return written.get(symbol);
  }
  const outer = node => {
    while (node.parent && (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent) || ts.isNonNullExpression(node.parent) ||
      ts.isSatisfiesExpression(node.parent))) node = node.parent;
    return node;
  };
  function callSite(fn) {
    const node = outer(fn), call = node.parent;
    return ts.isCallExpression(call) && call.arguments.includes(node) ? call : null;
  }
  // 'test' for the body of test(...)/it(...), 'inline' for a callback that
  // always runs as part of it, otherwise null.
  function bodyKind(fn) {
    const call = (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && callSite(fn);
    if (!call) return null;
    const callee = unwrap(call.expression), access = dot(callee);
    if (access?.name === 'step' || access?.name === 'within') return 'inline';
    if (ts.isIdentifier(callee) && callee.text === 'expect') return dot(outer(call).parent)?.name === 'toPass' ? 'inline' : null;
    const root = access ? unwrap(access.object) : callee;
    return ts.isIdentifier(root) && TEST_ROOTS.has(root.text) && (!access || ['only', 'fail', 'skip', 'fixme'].includes(access.name)) ? 'test' : null;
  }
  // An unawaited `test.step(...)` or `expect(...).toPass()` can outlive the test.
  const settledSteps = new Map();
  function settled(fn) {
    if (!settledSteps.has(fn)) settledSteps.set(fn, runsToEnd(fn));
    return settledSteps.get(fn);
  }
  function runsToEnd(fn) {
    let call = callSite(fn), skips = false;
    // `step.skip(condition)` leaves the step without running the rest of it.
    walk(fn, item => { if (ts.isCallExpression(item) && dot(item.expression)?.name === 'skip') skips = true; });
    if (skips) return false;
    if (dot(call.expression)?.name === 'within') return true;
    if (ts.isIdentifier(unwrap(call.expression))) call = outer(call).parent.parent;
    const parent = outer(call).parent;
    return ts.isAwaitExpression(parent) || ts.isReturnStatement(parent) || ts.isArrowFunction(parent);
  }
  // The `.within(...)` or `cy.origin(...)` callback that scopes a Cypress query.
  function withinScope(node) {
    for (let item = node.parent; item; item = item.parent)
      if (ts.isFunctionLike(item) && (ts.isArrowFunction(item) || ts.isFunctionExpression(item)) && ['within', 'origin'].includes(dot(callSite(item)?.expression ?? item)?.name)) return item;
    return null;
  }
  let returns;
  // A `return` that can end the test after the absence check, or with it, and
  // before the step.
  function cutOff(step, node) {
    if (!returns) {
      returns = new Map();
      walk(source, item => {
        if (!ts.isReturnStatement(item)) return;
        const fn = ts.getContainingFunction(item);
        if (!returns.has(fn)) returns.set(fn, []);
        returns.get(fn).push(item);
      });
    }
    for (let fn = ts.getContainingFunction(step); fn; fn = ts.getContainingFunction(fn)) {
      const around = node.pos >= fn.pos && node.end <= fn.end;
      if (returns.get(fn)?.some(item => item.end <= step.pos && (!around || item.end >= node.end))) return true;
      if (bodyKind(fn) === 'test') break;
    }
    return false;
  }
  // The test body around `node`. With `always`, null unless the node runs
  // whenever the test gets that far.
  function testBody(node, always) {
    for (let child = node, item = node.parent; item; child = item, item = item.parent) {
      if (ts.isFunctionLike(item)) {
        const kind = bodyKind(item);
        if (kind === 'test') return item;
        if (always && (kind !== 'inline' || !settled(item))) return null;
      } else if (always && (ts.isIfStatement(item) && child !== item.expression || ts.isConditionalExpression(item) && child !== item.condition ||
          ts.isIterationStatement(item, false) || ts.isCaseBlock(item) || ts.isCatchClause(item) ||
          ts.isTryStatement(item) && item.catchClause && child === item.tryBlock ||
          ts.isBinaryExpression(item) && child === item.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.QuestionQuestionToken].includes(item.operatorToken.kind) ||
          ts.isPropertyAccessExpression(item) && item.expression === child && item.name.text === 'catch')) return null;
    }
    return null;
  }
  function identifiers(node) {
    const found = [];
    walk(node, item => {
      if (ts.isIdentifier(item) && !(ts.isPropertyAccessExpression(item.parent) && item.parent.name === item) &&
          !(ts.isPropertyAssignment(item.parent) && item.parent.name === item)) found.push(item);
    });
    return found;
  }
  // `names[0]`, `nth(await rows.count() - 1)` and `getByText(names.at(0))` may
  // name another element the next time they are read.
  function steady(node) {
    let moves = false;
    (function visit(item, argument) {
      if (moves) return;
      if (ts.isElementAccessExpression(item) || ts.isAwaitExpression(item) ||
          argument && ts.isCallExpression(item) && !BUILDERS.test(dot(item.expression)?.name ?? '')) { moves = true; return; }
      if (ts.isCallExpression(item)) {
        visit(item.expression, argument);
        for (const value of item.arguments) visit(value, true);
      } else ts.forEachChild(item, child => visit(child, argument));
    })(node, false);
    return !moves;
  }
  const symbolOf = node => checker.getSymbolAtLocation(node);
  // The same text (compared by the caller) read through the same never-rewritten bindings.
  function same(left, right) {
    const a = identifiers(left), b = identifiers(right);
    return a.length === b.length && a.every((item, index) => {
      const symbol = symbolOf(item);
      return symbol === symbolOf(b[index]) && (!symbol || !rewritten(symbol));
    });
  }
  function constValue(node) {
    const declarations = symbolOf(node)?.declarations ?? [];
    const declaration = declarations.length === 1 ? declarations[0] : null;
    return declaration && ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const && ts.isIdentifier(declaration.name) &&
      declaration.initializer ? unwrap(declaration.initializer) : null;
  }
  // Every expression `node` is built on: `dialog.getByRole(...).first()` also
  // shows `dialog.getByRole(...)` and `dialog`, through const aliases too.
  function bases(node) {
    const found = [];
    for (let item = unwrap(node), hops = 0; item;) {
      found.push(item);
      if (ts.isCallExpression(item)) {
        const access = dot(item.expression);
        if (!access || item.questionDotToken || WIDENING.has(access.name)) break;
        item = unwrap(access.object);
      } else if (ts.isIdentifier(item) && hops++ < 3) item = constValue(item);
      else break;
    }
    return found;
  }
  const literalCount = call => call.arguments.length && ts.isNumericLiteral(unwrap(call.arguments[0])) ? Number(unwrap(call.arguments[0]).text) : null;
  function cypressRoot(node) {
    let item = unwrap(node);
    while (ts.isCallExpression(item) || ts.isPropertyAccessExpression(item)) item = unwrap(item.expression);
    return ts.isIdentifier(item) && item.text === 'cy';
  }
  // No options, or one literal whose keys can all be read and pass `accept`.
  function plainOptions(args, accept) {
    if (!args.length) return true;
    const options = unwrap(args[0]);
    return args.length === 1 && ts.isObjectLiteralExpression(options) &&
      options.properties.every(item => ts.isPropertyAssignment(item) && ts.isIdentifier(item.name)) && accept(options.properties);
  }
  // A text, a pattern or a list with an entry; an unread name may be an empty list.
  function givenText(node) {
    node = unwrap(node);
    // A named list can be emptied before it is read, so only a literal one counts.
    const held = ts.isIdentifier(node) && constValue(node);
    const value = held && !ts.isArrayLiteralExpression(held) ? held : node;
    return ts.isStringLiteralLike(value) || ts.isTemplateExpression(value) || ts.isRegularExpressionLiteral(value) ||
      ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken ||
      ts.isNewExpression(value) && ts.isIdentifier(value.expression) && value.expression.text === 'RegExp' ||
      ts.isArrayLiteralExpression(value) && value.elements.length > 0 && !value.elements.some(ts.isSpreadElement);
  }
  // The subject of a step that fails unless it matches.
  function evidence(call) {
    if (call.questionDotToken) return null;
    const access = dot(call.expression);
    if (!access) return null;
    if (cypressRoot(call)) {
      // The whole chain, once: `cy.get(x)` fails by default when nothing matches.
      if (ts.isPropertyAccessExpression(outer(call).parent) && outer(call).parent.expression === outer(call)) return null;
      const calls = [];
      for (let item = call, step; ts.isCallExpression(item) && (step = dot(item.expression)); item = unwrap(step.object)) calls.unshift({ call: item, name: step.name });
      let subject = null;
      for (const step of calls) {
        if (CY_QUERIES.has(step.name)) subject = step.call;
        else if (CY_ACTIONS.has(step.name)) break;
        else if (['should', 'and'].includes(step.name)) {
          const chainer = step.call.arguments.length ? unwrap(step.call.arguments[0]) : null;
          if (!chainer || !ts.isStringLiteralLike(chainer)) return null;
          const size = step.call.arguments.length > 1 && ts.isNumericLiteral(unwrap(step.call.arguments[1])) ? Number(unwrap(step.call.arguments[1]).text) : 0;
          if (!CY_PRESENT.test(chainer.text) && !(chainer.text === 'have.length' && size)) return null;
        } else return null;
      }
      return subject;
    }
    if (ACTIONS.has(access.name) || access.name === 'waitFor' && plainOptions(call.arguments, options => {
      const state = options.find(item => item.name.text === 'state');
      return !state || ts.isStringLiteralLike(unwrap(state.initializer)) && ['visible', 'attached'].includes(unwrap(state.initializer).text);
    })) return access.object;
    if (access.name !== 'toHaveCount' && !PRESENT.test(access.name)) return null;
    const base = unwrap(access.object);
    if (!ts.isCallExpression(base) || !base.arguments.length || !ts.isIdentifier(unwrap(base.expression)) || unwrap(base.expression).text !== 'expect') return null;
    if (['toBeVisible', 'toBeAttached'].includes(access.name) &&
        !plainOptions(call.arguments, options => !options.some(item => ['visible', 'attached'].includes(item.name.text)))) return null;
    if (LISTED.has(access.name) && !(call.arguments.length && givenText(call.arguments[0]))) return null;
    if (access.name === 'toHaveCount') {
      const size = literalCount(call);
      return size ? base.arguments[0] : null;
    }
    return base.arguments[0];
  }
  let steps;
  function collect() {
    steps = new Map();
    walk(source, node => {
      if (!ts.isCallExpression(node)) return;
      const found = evidence(node);
      // An unawaited Playwright step is not known to run to its end.
      if (!found || !cypressRoot(node) && !ts.isAwaitExpression(outer(node).parent)) return;
      const body = testBody(node, true);
      if (!body) return;
      if (!steps.has(body)) steps.set(body, new Map());
      const index = steps.get(body);
      for (const base of bases(found)) {
        const key = squash(base);
        if (!index.has(key)) index.set(key, []);
        index.get(key).push({ node, base });
      }
    });
  }
  /** The same test acts on, or positively asserts, the locator the absence assertion `node` names. */
  function shown(node, subject) {
    subject = unwrap(subject);
    const body = testBody(node, false);
    if (!body || !steady(subject)) return false;
    if (!steps) collect();
    return (steps.get(body)?.get(squash(subject)) ?? []).some(step => step.node !== node &&
      withinScope(step.node) === withinScope(node) && !cutOff(step.node, node) && same(step.base, subject));
  }
  return { shown };
}
