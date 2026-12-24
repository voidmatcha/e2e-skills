// SPDX-License-Identifier: Apache-2.0
// Raw, bounded #15/#16 findings. Suppression and adjudication belong to callers.
// Saved promises/arrays, POM fields and arbitrary wrappers are
// not lifetime analysis: unresolved consumption remains diagnostic/candidate.
import { createReceivers } from './receivers.mjs';
import { createCypressChains } from './cypress-chain-aliases.mjs';
import { member, unwrap, walkCalls, walk, ts } from './source.mjs';

const MATCHERS = new Set(('toBeAttached toBeChecked toBeDisabled toBeEditable toBeEmpty toBeEnabled toBeFocused toBeHidden toBeInViewport toBeOK toBeVisible toContainClass toContainText toHaveAccessibleDescription toHaveAccessibleErrorMessage toHaveAccessibleName toHaveAttribute toHaveCSS toHaveClass toHaveCount toHaveId toHaveJSProperty toHaveRole toHaveScreenshot toHaveText toHaveTitle toHaveURL toHaveValue toHaveValues toMatchAriaSnapshot').split(' '));
const ACTIONS = new Set(('click dblclick tap fill clear type press pressSequentially check uncheck setChecked selectOption setInputFiles hover focus blur dragTo drop dispatchEvent scrollIntoViewIfNeeded selectText screenshot waitFor goto reload waitForURL waitForNavigation goBack goForward').split(' '));
const AGGREGATES = new Set(['all', 'race', 'allSettled', 'any']);

export function promises(bytes, filename, { scope } = {}) {
  const receivers = createReceivers(bytes, filename, { scope });
  const { source, checker } = receivers;
  const diagnostics = [...receivers.diagnostics], findings = [];
  if (diagnostics.length) return { findings, diagnostics };
  if (!scope) return { findings, diagnostics: [{ message: 'pinned scope is required for promise provenance' }] };
  function diagnostic(node, message) {
    diagnostics.push({ start: node.getStart(source), length: node.end - node.getStart(source), message });
  }
  function receiver(node) {
    const value = receivers.expression(node);
    if (!value.complete) diagnostic(node, value.reasons.join('; '));
    return value;
  }
  let promiseWritten = false;
  walk(source, node => {
    let target;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) target = node.left;
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) target = node.operand;
    if (ts.isDeleteExpression(node)) target = node.expression;
    if (!target) return;
    target = unwrap(target);
    let access;
    while ((access = member(target))) target = unwrap(access.object);
    if (ts.isIdentifier(target) && target.text === 'Promise' && !checker.getSymbolAtLocation(target)) promiseWritten = true;
  });
  // Only climb transparent wrappers: an enclosing await must not consume a
  // floating operation inside its callback or an unrelated call argument.
  function transparent(node) {
    while (node.parent && unwrap(node.parent) === node) node = node.parent;
    return node;
  }
  function aggregate(node) {
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length !== 1) return false;
    const access = member(node.expression);
    if (!access || !AGGREGATES.has(access.name) || !ts.isPropertyAccessExpression(unwrap(node.expression))) return false;
    const object = unwrap(access.object);
    // The isolated compiler has no lib declarations: an unbound Promise is
    // the ambient intrinsic. A local declaration, even elsewhere, shadows it.
    return !promiseWritten && ts.isIdentifier(object) && object.text === 'Promise' && !checker.getSymbolAtLocation(object);
  }
  function context(node) {
    node = transparent(node);
    const parent = node.parent;
    if (!parent) return 'unresolved';
    if (ts.isAwaitExpression(parent) || ts.isReturnStatement(parent)) return 'consumed';
    if (ts.isArrowFunction(parent) && parent.body === node) return 'consumed';
    if (ts.isArrayLiteralExpression(parent)) {
      const array = transparent(parent), call = array.parent;
      if (ts.isCallExpression(call) && call.arguments[0] === array && aggregate(call)) {
        return context(call) === 'consumed' ? 'consumed' : 'unresolved';
      }
    }
    return ts.isExpressionStatement(parent) ? 'discarded' : 'unresolved';
  }
  function consumedCatchChain(node) {
    // A direct Promise.catch forwards settlement to its returned promise.
    // Follow only its receiver edge; handler bodies and unrelated arguments
    // cannot borrow an outer await. Saved and optional chains stay unresolved.
    node = transparent(node);
    const access = node.parent;
    if (!access || !ts.isPropertyAccessExpression(access) || access.expression !== node ||
        access.questionDotToken || access.name.text !== 'catch') return false;
    const call = access.parent;
    if (!call || !ts.isCallExpression(call) || call.expression !== access || call.questionDotToken) return false;
    return context(call) === 'consumed' || consumedCatchChain(call);
  }
  function expectationBinding(node) {
    // A namespace member is resolved by the same pinned scope as a named
    // import. Reject factory calls here; their returned objects are not module
    // namespaces. Optional/computed accesses retain candidate accounting.
    let root = unwrap(node), access, modified = false;
    while ((access = member(root))) {
      modified ||= Boolean(root.questionDotToken) || ts.isElementAccessExpression(root);
      root = unwrap(access.object);
    }
    if (!ts.isIdentifier(root)) return null;
    return { value: receiver(node), modified };
  }
  function expectation(node) {
    const matcher = member(node.expression);
    if (!matcher) return null;
    let base = unwrap(matcher.object), access, modifiedAccess = false;
    // A comma expression evaluates to its final operand. This is a receiver
    // value edge, not permission for earlier operands to borrow consumption.
    while (ts.isBinaryExpression(base) && base.operatorToken.kind === ts.SyntaxKind.CommaToken) base = unwrap(base.right);
    while ((access = member(base)) && access.name === 'not') {
      modifiedAccess ||= Boolean(base.questionDotToken) || ts.isElementAccessExpression(base);
      base = unwrap(access.object);
    }
    if (!ts.isCallExpression(base) || base.arguments.length < 1 || base.arguments.length > 2) return null;
    let callee = unwrap(base.expression);
    access = member(callee);
    // Retry assertions return promises even when their matcher (e.g. toBe)
    // is synchronous outside expect.poll. Keep them review candidates: this
    // establishes the factory binding, not arbitrary promise lifetimes.
    const retry = access?.name === 'poll' && /^to[A-Z]/.test(matcher.name);
    if (!retry && matcher.name !== 'toPass' && !MATCHERS.has(matcher.name)) return null;
    if (retry) callee = access.object;
    if (access?.name === 'soft') callee = access.object;
    const binding = expectationBinding(callee);
    if (binding?.value.kind !== 'expect') return null;
    // A floating retry assertion that outlives its test is resolved as passed
    // by Playwright (>= 1.33): its poll loop stops once the test is no longer
    // current. That silent pass is the P0 instance of #15.
    if (retry || matcher.name === 'toPass') return { patternId: '#15', uncertain: true, retry: true };
    if (!MATCHERS.has(matcher.name)) return null;
    const uncertain = modifiedAccess || binding.modified || node.questionDotToken || unwrap(node.expression).questionDotToken ||
      base.questionDotToken || unwrap(base.expression).questionDotToken ||
      ts.isElementAccessExpression(unwrap(node.expression)) ||
      (access && ts.isElementAccessExpression(unwrap(base.expression)));
    return { patternId: '#15', uncertain: Boolean(uncertain) };
  }
  // Array(length).fill(value) is synchronous even when length or value
  // comes from an unresolved call. Do not classify its elements as data
  // or change the consumption state of calls inside either argument.
  let arrayIsolated;
  function arrayFill(call, subject) {
    if (!ts.isCallExpression(subject) || subject.questionDotToken || subject.typeArguments ||
        !ts.isIdentifier(subject.expression) || subject.expression.text !== 'Array' ||
        subject.arguments.length !== 1 || ts.isSpreadElement(subject.arguments[0]) ||
        !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken ||
        call.questionDotToken || call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0])) return false;
    if (arrayIsolated !== undefined) return arrayIsolated;
    arrayIsolated = true;
    walk(source, ref => {
      if (ts.isWithStatement(ref) || ref.kind === ts.SyntaxKind.ThisKeyword ||
          ts.isElementAccessExpression(ref) && !ts.isNumericLiteral(ref.argumentExpression)) arrayIsolated = false;
      if (!arrayIsolated || !(ts.isIdentifier(ref) || ts.isStringLiteralLike(ref))) return;
      if (['prototype', 'constructor', '__proto__', 'getPrototypeOf', 'setPrototypeOf',
           'globalThis', 'global', 'self', 'eval', 'Function'].includes(ref.text)) arrayIsolated = false;
      if (ref.text === 'window') {
        // Reading an unrelated property does not expose the global object.
        let base = ref;
        while (ts.isAsExpression(base.parent) || ts.isParenthesizedExpression(base.parent)) base = base.parent;
        let depth = 0;
        while (ts.isPropertyAccessExpression(base.parent) && base.parent.expression === base) {
          base = base.parent;
          depth++;
          if (base.questionDotToken || ['Array', 'window', 'parent', 'top', 'frames', 'opener'].includes(base.name.text))
            arrayIsolated = false;
        }
        if (!ts.isIdentifier(ref) || depth < 2 || !ts.isCallExpression(base.parent) ||
            base.parent.expression !== base || base.parent.questionDotToken) arrayIsolated = false;
      }
      if (ref.text === 'Array' && (!ts.isIdentifier(ref) || checker.getSymbolAtLocation(ref) ||
          !ts.isCallExpression(ref.parent) || ref.parent.expression !== ref || ref.parent.questionDotToken)) arrayIsolated = false;
    });
    return arrayIsolated;
  }
  // A native DOM lookup returns an Element or null. Its synchronous
  // methods overlap Locator spellings. Prove the lookup and every use of
  // its result without a runtime proof of the enclosing evaluate receiver.
  // The lookup must still sit in a browser callback of a proven or
  // Playwright-typed owner: `document` names the DOM only there.
  const domActions = new Set(['focus', 'blur', 'click', 'dispatchEvent']);
  let domCalls;
  function directCall(id) {
    const access = id.parent, call = access.parent;
    return ts.isPropertyAccessExpression(access) && access.expression === id && !access.questionDotToken &&
      ts.isCallExpression(call) && call.expression === access && !call.questionDotToken ? call : null;
  }
  function elementBinding(id) {
    const call = directCall(id);
    if (!call || !['getElementById', 'querySelector'].includes(call.expression.name.text) ||
        call.arguments.length !== 1 || !ts.isStringLiteralLike(call.arguments[0])) return null;
    return lookupBinding(call);
  }
  function lookupBinding(call) {
    const decl = transparent(call).parent;
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Const) ||
        !ts.isVariableStatement(decl.parent.parent) || !ts.isBlock(decl.parent.parent.parent)) return null;
    const symbol = checker.getSymbolAtLocation(decl.name);
    return symbol?.declarations?.length === 1 && symbol.declarations[0] === decl ? symbol : null;
  }
  function synchronousDomAction(node, subject) {
    if (!ts.isIdentifier(subject) || !ts.isPropertyAccessExpression(node.expression) ||
        !domActions.has(node.expression.name.text)) return false;
    if (domCalls) return domCalls.has(node);
    const binding = checker.getSymbolAtLocation(subject);
    const declaration = binding?.declarations?.[0];
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
    const init = unwrap(declaration.initializer);
    if (!ts.isCallExpression(init) || !ts.isPropertyAccessExpression(init.expression) ||
        !ts.isIdentifier(init.expression.expression) || init.expression.expression.text !== 'document') return false;
    domCalls = new Set();
    if (!receivers.stablePrototypes()) return false;
    const elements = new Set(), selections = new Set(), calls = new Set();
    let safe = true;
    walk(source, id => {
      if (!safe || !(ts.isIdentifier(id) || ts.isStringLiteralLike(id))) return;
      if (['globalThis', 'global', 'self', 'eval', 'Function', 'ownerDocument', 'defaultView',
           'Document', 'Element', 'HTMLElement', 'constructor'].includes(id.text)) safe = false;
      if (id.text === 'window') {
        const call = ts.isIdentifier(id) && directCall(id);
        const key = call && !checker.getSymbolAtLocation(id) && call.expression.name.text === 'getSelection' &&
          !call.arguments.length && lookupBinding(call);
        if (key) selections.add(key);
        else safe = false;
      }
      if (id.text !== 'document') return;
      const key = ts.isIdentifier(id) && !checker.getSymbolAtLocation(id) && elementBinding(id);
      if (key) elements.add(key);
      else safe = false;
    });
    // Two lookups can return the same node. An escape or write through
    // either binding invalidates the proof for both.
    if (safe && elements.has(binding)) walk(source, id => {
      if (!safe || !ts.isIdentifier(id)) return;
      if (ts.isShorthandPropertyAssignment(id.parent)) {
        const ref = checker.getShorthandAssignmentValueSymbol(id.parent);
        if (elements.has(ref) || selections.has(ref)) safe = false;
      }
      const key = checker.getSymbolAtLocation(id);
      if (!elements.has(key) && !selections.has(key)) return;
      const decl = key.declarations[0];
      if (id === decl.name) return;
      if (ts.getContainingFunction(id) !== ts.getContainingFunction(decl) || id.pos < decl.end) {
        safe = false; return;
      }
      // Selection.anchorNode and focusNode can alias a queried element.
      if (selections.has(key)) {
        const field = id.parent;
        safe = ts.isPropertyAccessExpression(field) && field.expression === id &&
          ['isCollapsed', 'rangeCount', 'anchorOffset', 'focusOffset'].includes(field.name.text) &&
          ts.isBinaryExpression(field.parent) && field.parent.left === field &&
          field.parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken;
        return;
      }
      const call = directCall(id);
      if (call && domActions.has(call.expression.name.text) && ts.isExpressionStatement(call.parent) &&
          (call.expression.name.text === 'dispatchEvent' ? call.arguments.length === 1 &&
            !ts.isSpreadElement(call.arguments[0]) : !call.arguments.length)) {
        if (receivers.browserRealm(decl)) calls.add(call);
        return;
      }
      const access = id.parent;
      if (ts.isPropertyAccessExpression(access) && access.expression === id && !access.questionDotToken) {
        if (['scrollHeight', 'clientHeight', 'scrollWidth', 'clientWidth'].includes(access.name.text) &&
            ts.isBinaryExpression(access.parent) && [ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanToken]
              .includes(access.parent.operatorToken.kind)) return;
        const measure = access.name.text === 'parentElement' && directCall(transparent(access));
        if (measure && measure.expression.name.text === 'getBoundingClientRect' && !measure.arguments.length) return;
      }
      safe = false;
    });
    if (safe) domCalls = calls;
    return domCalls.has(node);
  }
  const chains = createCypressChains({ source, checker, scope, filename });
  walkCalls(source, node => {
    // Consumption makes missing-await analysis inapplicable even when the
    // receiver is unresolved. Nested callback operations are visited on their
    // own and cannot borrow their caller's await.
    const state = context(node);
    if (state === 'consumed') return;
    const access = member(node.expression);
    if (!access) return;
    const subject = unwrap(access.object);
    let hit = expectation(node);
    if (hit && consumedCatchChain(node)) return;
    if (!hit && ts.isCallExpression(subject)) {
      const factory = member(subject.expression);
      const retryRoot = factory?.name === 'poll' ? factory.object :
        access.name === 'toPass' ? subject.expression : null;
      if (retryRoot && expectationBinding(retryRoot)?.value.kind === 'expect') {
        diagnostic(node, 'retry assertion promise analysis is outside this bounded detector');
      }
    }
    if (!hit && ACTIONS.has(access.name)) {
      // Cypress commands are queued, not Playwright promises. Verify the
      // ambient root instead of asking Page provenance of cy.get(...).
      const cypress = chains.expression(access.object);
      if (!cypress.complete) { diagnostic(access.object, cypress.reasons.join('; ')); return; }
      if (cypress.kind === 'cypress-runtime') return;
      if (access.name === 'fill' && arrayFill(node, subject)) return;
      if (synchronousDomAction(node, subject)) return;
      const value = receiver(access.object);
      if (['page', 'locator', 'page-type', 'locator-type'].includes(value.kind)) {
        // Proven actions return promises too. Adopt only a direct catch
        // receiver edge; optional/computed actions retain candidate accounting.
        if (!node.questionDotToken && !unwrap(node.expression).questionDotToken &&
            ts.isPropertyAccessExpression(unwrap(node.expression)) && consumedCatchChain(node)) return;
        // Preserve legacy action-direct vs action-variable accounting. Stronger
        // AST alias proof must not silently promote the Locator/aliased arm.
        let root = unwrap(access.object), link;
        while (ts.isCallExpression(root) && (link = member(root.expression))) root = unwrap(link.object);
        const legacyDirect = ts.isIdentifier(root) && root.text === 'page' && receiver(root).kind === 'page';
        hit = { patternId: '#16', uncertain: !legacyDirect || value.kind.endsWith('-type') ||
          Boolean(node.questionDotToken || unwrap(node.expression).questionDotToken) ||
          ts.isElementAccessExpression(unwrap(node.expression)) };
      }
    }
    if (!hit) return;
    const start = node.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: hit.patternId, severity: hit.retry && state === 'discarded' ? 'P0' : 'P1',
      disposition: !hit.uncertain && state === 'discarded' ? 'confirmed' : 'candidate',
      origin: 'ast', file: filename, line: position.line + 1, column: position.character + 1,
      start, end: node.end });
  });
  return { findings, diagnostics };
}
