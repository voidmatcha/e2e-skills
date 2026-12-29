// SPDX-License-Identifier: Apache-2.0
// #2 review hint: the title promises a removal (delete, remove, revoke ...) and
// the test ends on the click that should make it, so nothing in the test
// observes the result. The scanner cannot see whether an unlisted check covers
// it, so the action is listed at P2 with reviewHint `unverified-final-removal`,
// outside the P0 counts and gates. Create, save and update titles are left out:
// measured on unused repositories, most of those hits were steps or list views
// that another test checks.
//
// Contract:
// - The test is a proven Playwright `test(...)` / `test.only(...)`, an unbound
//   Cypress `it`/`test`/`specify`, or a `test` imported from a module the scan
//   cannot resolve whose callback destructures `page`. It has a literal title
//   and an inline callback.
// - Ignoring fixed waits, screenshots, logging, `waitForLoadState` and closing
//   the page or context, the last statement is `click`, `dblclick`, `tap` or
//   `submit`. It may be the last statement of an inline `test.step`, `.within`
//   or `.then` callback, or of a helper, page-object method or Cypress custom
//   command resolved in pinned source. Anything else at the end (an assertion,
//   a query, a `cy.wait('@alias')`, an unresolved call, a branch) is silent.
// - The control reads as a removal, "Confirm", "OK" or "Yes". A title that
//   denies, cancels or only opens something is silent, and so is a cancel,
//   close or menu control.
// - A step of a stateful suite is silent: the test does not take its own `page`
//   fixture, no beforeEach loads a page, and a later sibling test exists. That
//   test may be the one that observes the result.
// - A test with an asserting afterEach in scope, and a test that asserts in a page event,
//   route or intercept callback, are silent: that check can still fail later.
import path from 'node:path';
import { demoteToReviewHint } from './review-hints.mjs';
import { dot, isWritten, literalString, unwrap, walk, ts } from './source.mjs';

const ACTIONS = new Set(['click', 'dblclick', 'tap', 'submit']);
const REMOVAL_TITLE = /\b(?:(?:delet|remov|revok|archiv)(?:e|es|ed|ing)|removal|archival|destroy(?:s|ed|ing)?)\b/i;
const NOT_PROMISED = /\b(?:not|never|cannot|without|cancel\w*|abort\w*|dismiss\w*|open\w*|show\w*|display\w*|navigat\w*|smoke|setup|seed\w*|clean\w*|teardown)\b|n't\b/i;
const REMOVAL_CONTROL = /delet|remov|revok|destroy|archiv|trash|confirm|(?:\b|[-_])ok\b|\byes\b/i;
const OTHER_CONTROL = /cancel|close|dismiss|menu|dropdown|filter|\btabs?\b|toggle|\bdone\b/i;
const REVERSED_CONTROL = /\b(?:don['’]t|do\s+not|undo|never)\s+(?:delet|remov|revok|archiv|destroy|trash)|\bun(?:delete|archive)|(?:[-_'"`]|^)no(?=['"`]|$)/i;
const UPKEEP = /setup|tear-?down|clean-?up/i;
const RESTORES = /\b(?:clean(?:s|ing)?[ -]?up|restor\w*|revert\w*|undo\w*|(?:change|set|switch|put) (?:it |them )?back|next (?:test|run)|leave|reset(?:s|ting)?)\b/i;
const LOADS_PAGE = /^(?:visit|goto|reload|navigate|login|signIn|auth|open)/i;
const MAX_DEPTH = 3;

function awaited(node) {
  node = unwrap(node);
  return ts.isAwaitExpression(node) ? unwrap(node.expression) : node;
}
const isInline = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node);

function chainRoot(node) {
  node = awaited(node);
  while (ts.isPropertyAccessExpression(node) || ts.isCallExpression(node)) node = awaited(node.expression);
  return node;
}

// The static text of a literal or template title, or null.
function titleText(node) {
  node = unwrap(node);
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join(' ');
  return literalString(node);
}

function inert(statement) {
  if (ts.isEmptyStatement(statement)) return true;
  if (!ts.isExpressionStatement(statement)) return false;
  const call = awaited(statement.expression), access = ts.isCallExpression(call) && dot(call.expression);
  if (!access) return false;
  const root = unwrap(access.object);
  if (ts.isIdentifier(root) && root.text === 'console') return true;
  if (ts.isIdentifier(root) && root.text === 'cy') {
    if (access.name === 'wait') return call.arguments.length === 1 && ts.isNumericLiteral(unwrap(call.arguments[0]));
    return ['log', 'screenshot'].includes(access.name);
  }
  if (access.name === 'close') return ts.isIdentifier(root) && /^(?:page|context|ctx|browser)\d*$|(?:Page|Context)\d*$/.test(root.text);
  return ['waitForTimeout', 'waitForLoadState', 'screenshot'].includes(access.name);
}

function assertsSomewhere(node) {
  let found = false;
  (function visit(item) {
    if (found) return;
    if (ts.isCallExpression(item)) {
      const callee = unwrap(item.expression), access = dot(callee);
      if (ts.isIdentifier(callee) && /^(?:expect|assert|verify|check|ensure)/.test(callee.text) ||
          access && (['should', 'and'].includes(access.name) || /^(?:expect|assert|verify)/.test(access.name))) { found = true; return; }
    }
    ts.forEachChild(item, visit);
  })(node);
  return found;
}

// Called by reviewCandidates with its parsed source, receivers and scope, so
// this slice adds no diagnostics of its own.
export function unverifiedFinalRemovals({ source, checker, filename, scope, receivers }) {
  const findings = [], home = { file: filename, source, checker };

  function single(context, identifier) {
    const symbol = context.checker?.getSymbolAtLocation(identifier);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    return declaration && !isWritten(context.source, context.checker, symbol) ? declaration : null;
  }
  // The body one call runs, with the source that holds it, or null.
  function resolved(call, context) {
    const callee = unwrap(call.expression), access = dot(callee);
    const from = item => item?.fn?.body ? { body: item.fn.body, context: { file: item.file, source: item.model.source, checker: item.model.checker } } : null;
    if (ts.isIdentifier(callee)) {
      const declaration = single(context, callee);
      if (!declaration) return null;
      if (ts.isFunctionDeclaration(declaration)) return declaration.body ? { body: declaration.body, context } : null;
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && isInline(unwrap(declaration.initializer)))
        return { body: unwrap(declaration.initializer).body, context };
      if (!ts.isImportSpecifier(declaration)) return null;
      const specifier = declaration.parent.parent.parent.moduleSpecifier;
      return from(scope.importedFunction(context.file, specifier.text, (declaration.propertyName || declaration.name).text));
    }
    if (!access) return null;
    const object = unwrap(access.object);
    if (ts.isIdentifier(object) && object.text === 'cy') return from(scope.cypressCommand(access.name));
    if (context !== home || !ts.isIdentifier(object)) return null;
    const value = receivers.expression(object);
    let info = value.complete && value.kind === 'page-object' ? value.instance?.pageObject : null;
    if (!info) {
      const declaration = single(context, object);
      const initial = declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && unwrap(declaration.initializer);
      info = initial && ts.isNewExpression(initial) ? scope.constructed(context.file, initial) : null;
    }
    for (let depth = 0; info && depth < 8; info = info.base, depth++) {
      const entries = info.own?.get(access.name);
      if (!entries) continue;
      const method = entries.length === 1 && entries[0].kind === 'method' && entries[0].node;
      if (!method?.body) return null;
      return { body: method.body, context: { file: null, source: method.getSourceFile(), checker: null } };
    }
    return null;
  }
  // The control's own text plus the initializer of the const it is read from.
  function controlText(call, context) {
    const target = dot(call.expression).object, root = chainRoot(target);
    // Only a proven Page takes the control selector as the first argument.
    // Locator.click takes options and Cypress click can take a position.
    if (context === home && call.arguments.length && ts.isIdentifier(unwrap(target))) {
      const owner = receivers.expression(unwrap(target));
      if (owner.complete && owner.kind === 'page') return literalString(unwrap(call.arguments[0])) ?? '';
    }
    let text = target.getText(context.source);
    if (ts.isIdentifier(root) && context.checker) {
      const declaration = single(context, root);
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) text += ' ' + declaration.initializer.getText(context.source);
    }
    return text;
  }
  // The action that ends these statements: { call, text }, or null.
  function finalAction(body, context, depth = 0) {
    if (depth > MAX_DEPTH) return null;
    let expression = body;
    if (ts.isBlock(body)) {
      const statements = body.statements;
      let index = statements.length - 1;
      while (index >= 0 && inert(statements[index])) index--;
      const statement = statements[index];
      if (!statement || !(ts.isExpressionStatement(statement) || ts.isReturnStatement(statement) && statement.expression)) return null;
      const comments = statements.slice(Math.max(0, index - 3), index + 1)
        .flatMap(item => ts.getLeadingCommentRanges(context.source.text, item.pos) ?? []);
      if (comments.some(item => RESTORES.test(context.source.text.slice(item.pos, item.end)))) return null;
      expression = statement.expression;
    }
    const call = awaited(expression);
    if (!ts.isCallExpression(call) || call.questionDotToken) return null;
    const access = dot(call.expression), last = call.arguments.length ? unwrap(call.arguments.at(-1)) : null;
    // Playwright step(title, body, options?) keeps the callback in slot two.
    if (access?.name === 'step' && call.arguments.length >= 2) {
      const step = unwrap(call.arguments[1]);
      if (isInline(step)) return finalAction(step.body, context, depth);
    }
    if (access && ['step', 'within', 'then'].includes(access.name) && last && isInline(last)) return finalAction(last.body, context, depth);
    if (access && ACTIONS.has(access.name)) {
      if (last && ts.isObjectLiteralExpression(last) && last.properties.some(item =>
        ts.isPropertyAssignment(item) && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) &&
        item.name.text === 'trial' && unwrap(item.initializer).kind === ts.SyntaxKind.TrueKeyword)) return null;
      return { call, text: controlText(call, context) };
    }
    const target = resolved(call, context);
    const inner = target && finalAction(target.body, target.context, depth + 1);
    // `cy.dialogClick('Submit')`: the argument can name the control.
    return inner && { call, text: `${inner.text} ${call.arguments.map(item => item.getText(context.source)).join(' ')}` };
  }
  // Playwright hands each test that destructures `page` a fresh one.
  const ownPage = fn => {
    const pattern = fn.parameters[0]?.name;
    return Boolean(pattern && ts.isObjectBindingPattern(pattern) &&
      pattern.elements.some(item => (item.propertyName || item.name).getText(source) === 'page'));
  };
  function playwrightOrCypressTest(callee, fn) {
    const access = dot(callee);
    if (access) {
      if (access.name !== 'only') return false;
      callee = unwrap(access.object);
    }
    if (!ts.isIdentifier(callee)) return false;
    const value = scope.expression(filename, callee);
    if (value.complete && value.kind === 'playwright-test') return true;
    if (!['it', 'test', 'specify'].includes(callee.text)) return false;
    const proof = scope.cypressGlobal(filename, callee);
    if (proof.complete && proof.kind === 'cypress-test') return true;
    // `test` from a fixture module the scan cannot resolve: the destructured
    // `page` fixture still identifies a Playwright callback.
    const declaration = !value.complete && single(home, callee);
    return Boolean(declaration && ts.isImportSpecifier(declaration) &&
      (declaration.propertyName || declaration.name).text === 'test' && ownPage(fn));
  }
  function laterCheck(body) {
    let found = false;
    walk(body, node => {
      if (found || !ts.isCallExpression(node)) return;
      const access = dot(node.expression);
      if (access && ['on', 'once', 'route', 'intercept'].includes(access.name) &&
          node.arguments.some(item => isInline(unwrap(item)) && assertsSomewhere(unwrap(item)))) found = true;
    });
    return found;
  }
  const upkeepFile = UPKEEP.test(path.basename(filename));
  function upkeepBlock(node) {
    for (let parent = node.parent; parent; parent = parent.parent)
      if (ts.isCallExpression(parent) && parent.arguments.length > 1 && UPKEEP.test(titleText(parent.arguments[0]) ?? '')) return true;
    return false;
  }
  const loadsPage = node => {
    let found = false;
    walk(node, item => {
      if (found || !ts.isCallExpression(item)) return;
      const callee = unwrap(item.expression), name = ts.isIdentifier(callee) ? callee.text : dot(callee)?.name;
      if (name && LOADS_PAGE.test(name)) found = true;
    });
    return found;
  };
  const calls = (statement, names) => {
    const call = ts.isExpressionStatement(statement) && unwrap(statement.expression);
    if (!call || !ts.isCallExpression(call)) return null;
    const callee = unwrap(call.expression), access = dot(callee);
    if (ts.isIdentifier(callee)) return names.includes(callee.text) ? call : null;
    return access && names.includes(access.name) ? call : null;
  };
  // Whether a later test of the same block may go on from this one.
  function continued(node) {
    const statement = node.parent, block = statement?.parent;
    if (!block?.statements) return false;
    const later = block.statements.slice(block.statements.indexOf(statement) + 1);
    if (!later.some(item => calls(item, ['it', 'test', 'specify']))) return false;
    for (let scopeNode = block; scopeNode; scopeNode = scopeNode.parent)
      if (scopeNode.statements?.some(item => { const hook = calls(item, ['beforeEach']); return hook && loadsPage(hook); })) return false;
    return true;
  }
  function suiteCallback(fn) {
    if (!isInline(fn) || !ts.isCallExpression(fn.parent) || fn.parent.arguments.at(-1) !== fn) return false;
    let callee = unwrap(fn.parent.expression);
    while (ts.isPropertyAccessExpression(callee) && ['only', 'skip', 'serial', 'parallel'].includes(callee.name.text))
      callee = unwrap(callee.expression);
    return ts.isIdentifier(callee) ? ['describe', 'context'].includes(callee.text) : dot(callee)?.name === 'describe';
  }
  // Index hooks once, including those declared below the test. A sibling
  // suite's hook cannot check this test. Registration helpers can run in
  // another suite, so keep the conservative fallback for unknown callers.
  let assertingSuites;
  function afterEachAsserts(test) {
    if (!assertingSuites) {
      assertingSuites = new Set();
      walk(source, node => {
        if (!ts.isCallExpression(node)) return;
        const callee = unwrap(node.expression), name = ts.isIdentifier(callee) ? callee.text : dot(callee)?.name;
        if (name !== 'afterEach' || !node.arguments.some(assertsSomewhere)) return;
        let owner = node.parent;
        while (owner !== source && !suiteCallback(owner)) owner = owner.parent;
        assertingSuites.add(owner);
      });
    }
    if (!assertingSuites.size) return false;
    for (let parent = test.parent; parent; parent = parent.parent) {
      if (assertingSuites.has(parent) || (ts.isFunctionLike(parent) && !suiteCallback(parent))) return true;
    }
    return false;
  }

  if (!upkeepFile) walk(source, node => {
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length < 2) return;
    const fn = unwrap(node.arguments.at(-1));
    if (!isInline(fn)) return;
    const title = titleText(node.arguments[0]);
    if (title === null || NOT_PROMISED.test(title)) return;
    if (!REMOVAL_TITLE.test(title) || !playwrightOrCypressTest(unwrap(node.expression), fn)) return;
    const action = finalAction(fn.body, home);
    if (!action || OTHER_CONTROL.test(action.text) || REVERSED_CONTROL.test(action.text) || !REMOVAL_CONTROL.test(action.text)) return;
    const own = action.call.getText(source);
    let repeated = false;
    walk(fn.body, item => { if (item !== action.call && ts.isCallExpression(item) && item.getText(source) === own) repeated = true; });
    if (repeated || upkeepBlock(node) || !ownPage(fn) && continued(node) || afterEachAsserts(node) || laterCheck(fn.body)) return;
    const access = dot(action.call.expression);
    const start = action.call.getStart(source), at = access ? action.call.expression.name.getStart(source) : start;
    const position = source.getLineAndCharacterOfPosition(at);
    findings.push({ patternId: '#2', severity: 'P0', disposition: 'candidate', origin: 'ast', file: filename,
      line: position.line + 1, column: position.character + 1, start: at, end: action.call.end,
      evidence: { kind: 'unverified-final-removal', requirements: ['verify-required-test-outcome'] } });
    demoteToReviewHint(findings.at(-1), 'unverified-final-removal');
  });
  return findings;
}
