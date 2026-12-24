// SPDX-License-Identifier: Apache-2.0
// Source-shape #5a candidates, not a decision that a required assertion is bypassed.
import { failureCollector } from './failure-collector.mjs';
import { pollingProof, fileReadProof } from './polling-proof.mjs';
import { createReceivers } from './receivers.mjs';
import { dot, unwrap, walk, member, isWritten, objectMutationTarget, ts } from './source.mjs';
import { gateHelper, parameterGates, helperCallSites, staticArgument } from './parameter-gates.mjs';
import { demoteToReviewHint } from './review-hints.mjs';
import { outcomeContexts } from './outcome-contexts.mjs';
import { LOCATORS, REFINEMENTS } from './summaries.mjs';

const AWAITED_CONDITION = '#5a condition dataflow from an awaited variable is outside this inline slice';
const BOOLEAN_READS = new Set(['isVisible', 'isEnabled', 'isChecked', 'isDisabled', 'isEditable', 'isHidden']);
export function conditionalAssertions(bytes, filename, { scope } = {}) {
  const receivers = createReceivers(bytes, filename, { scope });
  const { source, checker } = receivers;
  const findings = [], diagnostics = [...receivers.diagnostics];
  if (diagnostics.length) return { findings, diagnostics };
  if (!scope) return { findings, diagnostics: [{ message: 'pinned scope is required for conditional assertion provenance' }] };
  // A framework-free utility file is not an uncertain E2E assertion merely
  // because it calls local functions inside conditions. Framework membership
  // alone is insufficient: expect-only re-exports, unknown expect aliases,
  // and typed Page/Locator reads can exist without a registered test here.
  const framework = scope.framework(filename);
  if (framework.complete && !framework.frameworks.length) {
    let relevant = false;
    walk(source, node => {
      if (relevant) return;
      if (ts.isImportSpecifier(node) && (node.propertyName || node.name).text === 'expect' && !node.isTypeOnly) {
        relevant = true; return;
      }
      // A named import of a pinned relative helper whose body asserts: a
      // branch here can assert through it.
      if (ts.isImportSpecifier(node) && !node.isTypeOnly && !node.parent.parent.isTypeOnly &&
          node.parent.parent.parent.moduleSpecifier.text.startsWith('.') && typeof scope.importedFunction === 'function') {
        const target = scope.importedFunction(filename, node.parent.parent.parent.moduleSpecifier.text, (node.propertyName || node.name).text);
        if (target?.fn?.body && bodyAsserts(target.fn.body)) { relevant = true; return; }
      }
      if ((ts.isBindingElement(node) && (node.propertyName || node.name).getText(source) === 'expect') ||
          member(node)?.name === 'expect') { relevant = true; return; }
      if (!ts.isCallExpression(node)) return;
      const callee = unwrap(node.expression), access = member(callee);
      if ((ts.isIdentifier(callee) && ['expect', 'assert', 'assertion'].includes(callee.text)) ||
          (access && (['expect', 'should', 'assert', 'soft', 'poll', 'configure'].includes(access.name) ||
            BOOLEAN_READS.has(access.name)))) { relevant = true; return; }
      const value = receivers.expression(callee);
      if (value.kind === 'expect') { relevant = true; return; }
      // An unresolved aliased expectation can expose only its matcher name.
      // Ordinary unknown function calls alone are not assertion evidence.
      if (access && /^to(?:Be|Have|Equal|StrictEqual|Match|Contain|Throw|Pass)/.test(access.name ?? '')) relevant = true;
    });
    if (!relevant) return { findings, diagnostics };
  }
  function diagnostic(node, message) {
    const start = node.getStart(source);
    diagnostics.push({ start, length: node.end - start, message });
  }
  function kind(node) {
    const value = receivers.expression(node);
    if (!value.complete) diagnostic(node, value.reasons.join('; '));
    return value.complete ? value.kind : 'unknown';
  }
  function record(node, variant) {
    const start = node.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#5a', severity: 'P0', disposition: 'candidate', origin: 'ast',
      file: filename, line: position.line + 1, column: position.character + 1, start, end: node.end, variant });
  }
  function cyChain(node) {
    let current = unwrap(node);
    while (ts.isCallExpression(current)) {
      const access = dot(current.expression);
      if (!access || current.questionDotToken) return false;
      current = unwrap(access.object);
    }
    if (!ts.isIdentifier(current) || current.text !== 'cy') return false;
    const value = scope.cypressGlobal(filename, current);
    if (!value.complete) diagnostic(current, value.reasons.join('; '));
    return value.complete && value.kind === 'cypress-runtime';
  }
  function localBinding(node, name) {
    return checker.getSymbolsInScope(node, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
      .some(symbol => symbol.name === name && symbol.declarations?.some(declaration =>
        !ts.isBinaryExpression(declaration) && !(ts.isIdentifier(declaration) && member(declaration.parent)?.object === declaration)));
  }
  let ambientExpectWritten;
  function ambientExpect(node) {
    if (!ts.isIdentifier(node) || node.text !== 'expect' || localBinding(node, 'expect')) return false;
    const context = scope.framework(filename);
    if (!context.complete || !context.frameworks.includes('cypress')) return false;
    if (ambientExpectWritten === undefined) {
      let written = false;
      const host = value => ts.isIdentifier(value) && ['globalThis', 'global', 'window'].includes(value.text) && !localBinding(value, value.text);
      function reference(value) {
        value = unwrap(value);
        if (ts.isIdentifier(value)) return value.text === 'expect' && !localBinding(value, 'expect');
        const access = member(value);
        return Boolean(access && ((host(unwrap(access.object)) && (access.name === 'expect' || access.name === null)) || reference(access.object)));
      }
      function target(value) {
        value = unwrap(value);
        if (reference(value)) written = true;
        else if (ts.isArrayLiteralExpression(value)) value.elements.forEach(target);
        else if (ts.isObjectLiteralExpression(value)) for (const entry of value.properties) {
          if (ts.isShorthandPropertyAssignment(entry)) target(entry.name);
          else if (ts.isPropertyAssignment(entry)) target(entry.initializer);
          else if (ts.isSpreadAssignment(entry)) target(entry.expression);
        }
      }
      walk(source, item => {
        let aliases = [], initial;
        if (ts.isVariableDeclaration(item)) {
          initial = item.initializer;
          aliases = ts.isIdentifier(item.name) ? [item.name] : ts.isObjectBindingPattern(item.name) ?
            item.name.elements.filter(entry => ts.isIdentifier(entry.name) && !entry.dotDotDotToken && !entry.initializer).map(entry => entry.name) : [];
        }
        if (ts.isBinaryExpression(item) && item.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(unwrap(item.left))) {
          aliases = [unwrap(item.left)]; initial = item.right;
        }
        if (initial && (reference(initial) || host(unwrap(initial)))) for (const alias of aliases) {
          const symbol = checker.getSymbolAtLocation(alias);
          if (symbol && isWritten(source, checker, symbol, { properties: true, propertyOnly: true })) written = true;
        }
        if (ts.isBinaryExpression(item) && item.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && item.operatorToken.kind <= ts.SyntaxKind.LastAssignment) target(item.left);
        if ((ts.isPrefixUnaryExpression(item) || ts.isPostfixUnaryExpression(item)) &&
            [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(item.operator)) target(item.operand);
        if ((ts.isForInStatement(item) || ts.isForOfStatement(item)) && !ts.isVariableDeclarationList(item.initializer)) target(item.initializer);
        if (ts.isDeleteExpression(item)) target(item.expression);
        const mutation = objectMutationTarget(item);
        if (mutation) { target(mutation); if (host(unwrap(mutation))) written = true; }
      });
      ambientExpectWritten = written;
    }
    if (ambientExpectWritten) diagnostic(node, '#5a mutated ambient expect cannot establish Cypress assertion provenance');
    return !ambientExpectWritten;
  }
  let gatedCallbackScan = false;
  function inlineCypressCallback(node) {
    if (!(ts.isArrowFunction(node) || ts.isFunctionExpression(node))) return false;
    const call = node.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.at(-1) !== node) return false;
    const access = dot(call.expression), callee = unwrap(call.expression);
    // `.within()` also runs its callback inline; it is counted only for the
    // callback a custom command gates (callbackGateCall), so other gates keep
    // their existing deferred-callback handling.
    if (access && (['then', 'should'].includes(access.name) || (access.name === 'within' && gatedCallbackScan))) return cyChain(access.object);
    if (!ts.isIdentifier(callee) || !['it', 'test', 'specify', 'describe', 'context'].includes(callee.text)) return false;
    const value = scope.cypressGlobal(filename, callee);
    if (!value.complete) diagnostic(callee, value.reasons.join('; '));
    return value.complete && value.kind === 'cypress-test';
  }
  // A deferred expression can call a local type guard without calling an
  // assertion. Prove the guard from its implementation, not its TS predicate
  // annotation. Do not generalize this to other calls in the callback.
  function typeFilter(fn) {
    const K = ts.SyntaxKind;
    function parameter(arrow) {
      if (!ts.isArrowFunction(arrow) || arrow.modifiers?.length || arrow.parameters.length !== 1 ||
          ts.isBlock(arrow.body)) return null;
      const p = arrow.parameters[0];
      return ts.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken && checker.getSymbolAtLocation(p.name);
    }
    for (let at = fn.parent; at; at = at.parent) if (ts.isWithStatement(at)) return false;
    const input = parameter(fn);
    if (!input) return false;
    const bound = (node, symbol) => ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol;
    function predicate(expr, symbol, outer, depth = 0) {
      if (depth > 12) return false;
      const node = unwrap(expr);
      if (outer && ts.isCallExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression) &&
          node.arguments.length === 1 && bound(node.arguments[0], symbol)) {
        const helper = localConst(node.expression);
        if (!helper || helper.end >= fn.pos || ['expect', 'assert', 'assertion'].includes(node.expression.text)) return false;
        const arg = parameter(helper);
        return !!arg && predicate(helper.body, arg, false, depth + 1);
      }
      if (!ts.isBinaryExpression(node)) return false;
      const op = node.operatorToken.kind;
      if (op === K.AmpersandAmpersandToken || op === K.BarBarToken)
        return predicate(node.left, symbol, outer, depth + 1) && predicate(node.right, symbol, outer, depth + 1);
      if (op !== K.EqualsEqualsEqualsToken && op !== K.ExclamationEqualsEqualsToken) return false;
      if (node.right.kind === K.NullKeyword) return bound(node.left, symbol);
      if (!ts.isTypeOfExpression(node.left) || !ts.isStringLiteral(node.right)) return false;
      const value = node.left.expression;
      return bound(value, symbol) || outer && ts.isPropertyAccessExpression(value) && !value.questionDotToken &&
        bound(value.expression, symbol) && jsonItems();
    }
    // A typeof property read can invoke a getter. For that case require
    // that the enclosing filter sees only freshly decoded JSON, with no
    // intervening writes, aliases to unknown code, or other producers.
    function jsonItems() {
      const every = fn.parent;
      if (!ts.isCallExpression(every) || every.arguments.length !== 1 || every.arguments[0] !== fn ||
          !ts.isPropertyAccessExpression(every.expression) || every.expression.name.text !== 'every') return false;
      const owner = ts.getContainingFunction(fn);
      if (!owner || !ts.isFunctionDeclaration(owner) || !owner.name || owner.parent !== source ||
          owner.modifiers?.length || owner.parameters.length !== 1 || owner.asteriskToken) return false;
      const param = owner.parameters[0];
      if (param.dotDotDotToken || param.initializer || !ts.isIdentifier(param.name)) return false;
      const symbol = n => checker.getSymbolAtLocation(n);
      const roots = new Set([symbol(param.name)]);
      function field(n) {
        while (ts.isPropertyAccessExpression(n)) n = n.expression;
        return ts.isIdentifier(n) && roots.has(symbol(n));
      }
      function safe(n, depth = 0) {
        if (depth > 16) return false;
        n = unwrap(n);
        if (n === every) return field(every.expression.expression);
        if (ts.isPrefixUnaryExpression(n)) return n.operator === K.ExclamationToken && safe(n.operand, depth + 1);
        if (ts.isBinaryExpression(n)) {
          if ([K.BarBarToken, K.AmpersandAmpersandToken].includes(n.operatorToken.kind))
            return safe(n.left, depth + 1) && safe(n.right, depth + 1);
          return n.operatorToken.kind === K.EqualsEqualsEqualsToken && field(n.left) &&
            (n.right.kind === K.NullKeyword || ts.isIdentifier(n.right) && n.right.text === 'undefined' && !symbol(n.right)?.declarations?.length);
        }
        if (!ts.isCallExpression(n) || n.questionDotToken || n.arguments.length !== 1 || !field(n.arguments[0])) return false;
        const callee = n.expression;
        if (ts.isPropertyAccessExpression(callee)) return callee.name.text === 'isArray' &&
          ts.isIdentifier(callee.expression) && callee.expression.text === 'Array' && !symbol(callee.expression);
        const value = ts.isIdentifier(callee) && localConst(callee);
        const arg = value && parameter(value);
        return !!arg && predicate(value.body, arg, false);
      }
      for (const stmt of owner.body.statements) {
        if (ts.isVariableStatement(stmt)) {
          const list = stmt.declarationList, decl = list.declarations[0];
          if (!(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1 ||
              !ts.isObjectBindingPattern(decl.name) || !decl.initializer || !field(decl.initializer)) return false;
          for (const part of decl.name.elements) {
            if (!ts.isIdentifier(part.name) || part.initializer || part.propertyName || part.dotDotDotToken) return false;
            roots.add(symbol(part.name));
          }
        } else if (ts.isIfStatement(stmt)) {
          const exit = stmt.thenStatement;
          if (!safe(stmt.expression) || stmt.elseStatement || !ts.isReturnStatement(exit) ||
              !exit.expression || ![K.TrueKeyword, K.FalseKeyword].includes(exit.expression.kind)) return false;
        } else if (!ts.isReturnStatement(stmt) || !stmt.expression || !safe(stmt.expression)) return false;
      }
      let closed = true, count = 0;
      walk(source, ref => {
        if (!closed || !ts.isIdentifier(ref) || ref === owner.name || ref.text !== owner.name.text) return;
        if (ts.isShorthandPropertyAssignment(ref.parent) || ts.isExportSpecifier(ref.parent)) closed = false;
        if (symbol(ref) !== symbol(owner.name)) return;
        count++;
        if (!receivers.jsonFilterSource(ref)) closed = false;
      });
      return closed && count > 0;
    }
    return predicate(fn.body, input, true);
  }
  function potentiallyAsserting(root) {
    let possible = false;
    walk(root, node => {
      if (!ts.isCallExpression(node)) return;
      const callee = unwrap(node.expression), access = dot(callee);
      if ((ts.isIdentifier(callee) && ['expect', 'assert', 'assertion'].includes(callee.text)) ||
          (access && ['expect', 'should', 'assert', 'soft', 'poll', 'configure'].includes(access.name)) ||
          kind(callee) === 'expect') possible = true;
      if (ts.isIdentifier(callee) && checker.getSymbolAtLocation(callee)?.declarations?.some(d =>
          ts.isFunctionDeclaration(d) || (ts.isVariableDeclaration(d) && d.initializer && ts.isFunctionLike(unwrap(d.initializer)))) &&
          !typeFilter(root)) possible = true;
    });
    return possible;
  }
  // A helper call that receivers resolve to a proven Locator/Page, whose body
  // is one returned expression built only from proven Locator/Page calls
  // (recursively through such helpers) and RegExp construction, runs no
  // assertion. Any other call or statement keeps the transitive diagnostic.
  function locatorOnlyCall(call, seen = new Set()) {
    const value = receivers.expression(call);
    if (!value.complete || !['page', 'locator'].includes(value.kind)) return false;
    const declaration = checker.getSymbolAtLocation(call.expression)?.declarations?.[0];
    const fn = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
    if (!fn || !ts.isFunctionLike(fn) || !fn.body || seen.has(fn)) return false;
    seen.add(fn);
    const body = ts.isBlock(fn.body) ? fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]) &&
      fn.body.statements[0].expression : fn.body;
    if (!body) return false;
    let clean = true;
    walk(body, node => {
      if (!clean) return;
      if (ts.isFunctionLike(node) || ts.isTaggedTemplateExpression(node)) clean = false;
      else if (ts.isNewExpression(node)) {
        const constructor = unwrap(node.expression);
        if (!ts.isIdentifier(constructor) || constructor.text !== 'RegExp' || checker.getSymbolAtLocation(constructor)) clean = false;
      } else if (ts.isCallExpression(node)) {
        const proof = receivers.expression(node);
        if (!proof.complete || !['page', 'locator'].includes(proof.kind)) clean = false;
        else if (ts.isIdentifier(unwrap(node.expression)) && !locatorOnlyCall(node, seen)) clean = false;
      }
    });
    return clean;
  }
  // Like kind(), but without recording a diagnostic for an unresolved node.
  function quietKind(node) {
    const value = receivers.expression(node);
    return value.complete ? value.kind : 'unknown';
  }
  function testRoot(node) {
    const value = scope.expression(filename, node);
    return value.complete && value.kind === 'playwright-test';
  }
  // test.step(title, fn) runs fn inline and awaits it.
  function stepCallback(fn) {
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.asteriskToken) return false;
    const call = fn.parent, access = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
    return Boolean(access && access.name === 'step' && call.arguments[1] === fn && testRoot(access.object));
  }
  function assertionCallback(fn) {
    const call = fn.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments[0] !== fn) return false;
    const callee = unwrap(call.expression), access = dot(callee);
    const expectCallee = ts.isIdentifier(callee) ? quietKind(callee) === 'expect' : access?.name === 'poll' && quietKind(access.object) === 'expect';
    return Boolean(expectCallee && ts.isPropertyAccessExpression(call.parent) && call.parent.expression === call);
  }
  const STANDARD_GLOBALS = new Set(['console', 'JSON', 'Math', 'Number', 'String', 'Object', 'Array', 'Date', 'Promise', 'Buffer', 'URL', 'encodeURIComponent', 'decodeURIComponent', 'setTimeout', 'parseInt', 'parseFloat']);
  // The Route handed to a proven page.route(url, handler) callback: its
  // fulfill/continue/abort/fallback/request methods never assert.
  function routeParameter(identifier) {
    const declaration = checker.getSymbolAtLocation(identifier)?.declarations;
    const parameter = declaration?.length === 1 ? declaration[0] : null;
    if (!parameter || !ts.isParameter(parameter) || !ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) return false;
    const handler = parameter.parent, call = handler.parent;
    if (!(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) || handler.parameters[0] !== parameter) return false;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments[1] !== handler) return false;
    const access = dot(unwrap(call.expression));
    return Boolean(access && access.name === 'route' && quietKind(access.object) === 'page' &&
      !isWritten(source, checker, checker.getSymbolAtLocation(identifier), { properties: true }));
  }
  // Only the inline parameter of a proven Page.waitForResponse receives
  // a Response. Check the whole predicate so a read cannot license an
  // additional method call, an alias or a write on another path.
  const responseFilters = new Map();
  function responseFilter(root, symbol) {
    const p = symbol.declarations?.length === 1 && symbol.declarations[0];
    if (!p || !ts.isParameter(p) || p.initializer || p.dotDotDotToken || !ts.isIdentifier(p.name)) return false;
    const fn = p.parent, call = fn.parent;
    if (!ts.isArrowFunction(fn) || fn.parameters.length !== 1 || !ts.isCallExpression(call) ||
        call.arguments[0] !== fn || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || call.expression.name.text !== 'waitForResponse') return false;
    if (!responseFilters.has(fn)) responseFilters.set(fn, proveResponseFilter(fn, call.expression.expression, symbol));
    return responseFilters.get(fn) && root.pos >= fn.body.pos && root.end <= fn.body.end;
  }
  function proveResponseFilter(fn, page, symbol) {
    if (!ts.isIdentifier(page) || quietKind(page) !== 'page' || !receivers.stablePrototypes()) return false;
    const binding = checker.getSymbolAtLocation(page);
    const param = binding?.declarations?.length === 1 && binding.declarations[0];
    if (!param || !ts.isParameter(param) || param.initializer || param.dotDotDotToken ||
        !ts.isIdentifier(param.name) || isWritten(source, checker, binding, { properties: true })) return false;
    const helper = gateHelper(param.parent);
    const sites = helper && helperCallSites(helper, { source, checker });
    if (!sites?.calls.length || sites.exported) return false;
    // Do not infer a Response when the helper itself leaks or replaces
    // the incoming Page before installing the predicate.
    let isolated = true;
    walk(param.parent.body, item => {
      if (!ts.isIdentifier(item)) return;
      if (item.text === 'arguments' || item !== page && checker.getSymbolAtLocation(item) === binding ||
          ts.isShorthandPropertyAssignment(item.parent) && checker.getShorthandAssignmentValueSymbol(item.parent) === binding)
        isolated = false;
    });
    if (!isolated) return false;
    const index = param.parent.parameters.indexOf(param);
    for (const site of sites.calls) {
      const arg = site.arguments[index];
      if (!arg || !ts.isIdentifier(arg) || site.arguments.some(ts.isSpreadElement) || quietKind(arg) !== 'page') return false;
      const origin = checker.getSymbolAtLocation(arg);
      if (!origin || origin.declarations?.length !== 1 || !ts.isBindingElement(origin.declarations[0]) ||
          isWritten(source, checker, origin, { properties: true })) return false;
    }
    function value(node) {
      if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) return 'response';
      if (ts.isStringLiteral(node)) return 'literal';
      if (ts.isParenthesizedExpression(node)) return value(node.expression);
      if (ts.isBinaryExpression(node)) {
        const left = value(node.left), right = value(node.right);
        if ([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind))
          return left === 'boolean' && right === 'boolean' && 'boolean';
        if ([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind))
          return left === 'string' && right === 'literal' && 'boolean';
        return false;
      }
      if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments ||
          !ts.isPropertyAccessExpression(node.expression) || node.expression.questionDotToken) return false;
      const receiver = value(node.expression.expression), name = node.expression.name.text;
      if (!node.arguments.length) {
        if (receiver === 'response' && name === 'request') return 'request';
        if (receiver === 'response' && name === 'url' || receiver === 'request' && name === 'method') return 'string';
      }
      return receiver === 'string' && ['includes', 'startsWith', 'endsWith'].includes(name) &&
        node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) && 'boolean';
    }
    return value(fn.body) === 'boolean';
  }
  // list.push(x) or seen.add(x) on a const array, Set or Map built in this
  // file: a built-in collection method never asserts.
  const COLLECTION_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'add', 'set', 'get', 'has', 'delete', 'clear', 'includes', 'indexOf', 'join', 'slice', 'concat']);
  function collectionCall(root, symbol) {
    const access = ts.isPropertyAccessExpression(root.parent) && root.parent.expression === root ? root.parent : null;
    const call = access?.parent;
    if (!access || !COLLECTION_METHODS.has(access.name.text) || !ts.isCallExpression(call) || call.expression !== access) return false;
    const declaration = symbol.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const)) return false;
    const value = unwrap(declaration.initializer);
    if (ts.isArrayLiteralExpression(value)) return true;
    const constructor = ts.isNewExpression(value) && unwrap(value.expression);
    return Boolean(constructor && ts.isIdentifier(constructor) && ['Set', 'Map'].includes(constructor.text) &&
      !checker.getSymbolAtLocation(constructor));
  }
  // A null branch can prevent execution but cannot dispatch an assertion.
  // Keep this local to the helper effect check: the binding is not a total
  // Locator, and must not be treated as one by the other detectors.
  function nullableLocatorCall(root, symbol) {
    const decl = symbol.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer) return false;
    const value = unwrap(decl.initializer);
    if (!ts.isConditionalExpression(value)) return false;
    const arms = [value.whenTrue, value.whenFalse].map(unwrap);
    const target = arms.find(arm => arm.kind !== ts.SyntaxKind.NullKeyword);
    if (!arms.some(arm => arm.kind === ts.SyntaxKind.NullKeyword) || !target ||
        !ts.isCallExpression(target) || quietKind(target) !== 'locator' ||
        isWritten(source, checker, symbol, { properties: true })) return false;
    const block = decl.parent.parent.parent;
    if (!ts.isBlock(block)) return false;
    let safe = true, called = false;
    walk(block, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === decl.name || ref.text !== root.text) return;
      const access = ref.parent;
      if (ts.isShorthandPropertyAssignment(access)) { safe = false; return; }
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      if (ts.isBinaryExpression(access) && access.left === ref &&
          access.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return;
      const call = access.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref ||
          !['click', 'count'].includes(access.name.text) || !ts.isCallExpression(call) ||
          call.expression !== access || call.arguments.length || !ts.isAwaitExpression(call.parent)) {
        safe = false;
      } else if (ref === root) called = true;
    });
    return safe && called;
  }
  // The root of a call chain inside a helper runs no assertion only when it
  // is a standard global, a proven Page/Locator, plain data, a page.route
  // handler's Route, or a same-file helper called directly (that call is
  // checked on its own). A parameter or object that might carry an asserting
  // method (a page object, an imported module) leaves the helper unknown.
  function quietRoot(root) {
    const symbol = checker.getSymbolAtLocation(root);
    if (!symbol) return STANDARD_GLOBALS.has(root.text);
    if ((symbol.declarations ?? []).some(item => ts.isImportSpecifier(item) || ts.isImportClause(item) ||
        ts.isNamespaceImport(item) || ts.isImportEqualsDeclaration(item))) return false;
    if (['page', 'locator'].includes(quietKind(root)) || receivers.data(root) || routeParameter(root) || responseFilter(root, symbol) || collectionCall(root, symbol) ||
        nullableLocatorCall(root, symbol)) return true;
    const call = root.parent;
    return ts.isCallExpression(call) && unwrap(call.expression) === root &&
      (symbol.declarations ?? []).length === 1 && symbol.declarations.some(d => ts.isFunctionDeclaration(d) ||
        (ts.isVariableDeclaration(d) && d.initializer && ts.isFunctionLike(unwrap(d.initializer))));
  }
  const nativeUtilityCall = pollingProof(source, checker);
  const fileRead = fileReadProof(source, checker);
  // A same-file helper's calls: 'asserts' when it calls a proven expect (or a
  // helper that does) in its own body, 'clean' when every call is rooted in
  // quietRoot(), and otherwise 'unknown'. An assertion inside a nested
  // function (other than test.step) may run later or never, so it is unknown.
  // Only a closed computation over primitives. A type annotation cannot
  // exclude a user-defined conversion hook or an assertion callback.
  let scalarGlobals;
  function scalarFormatter(call, fn) {
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || fn.modifiers?.length || fn.asteriskToken ||
        fn.parameters.length !== 1 || call.arguments.length !== 1 || call.questionDotToken ||
        !ts.isIdentifier(call.expression)) return false;
    const [param] = fn.parameters, [arg] = call.arguments;
    const symbol = id => checker.getSymbolAtLocation(id);
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken ||
        isWritten(source, checker, symbol(call.expression), { properties: true })) return false;
    // An untagged template always delivers a primitive string to the callee.
    // This proves only the helper body. Keep visiting argument expressions.
    if (ts.isStringLiteralLike(arg) || ts.isTemplateExpression(arg)) {
      // String replacement dispatches through RegExp. Reject aliases and
      // computed access even when the prototype key is built at runtime.
      if (!receivers.isolatedBuiltin('RegExp')) return false;
    } else {
      if (!ts.isIdentifier(arg) || !symbol(arg)) return false;
      const decl = symbol(arg).declarations?.length === 1 && symbol(arg).declarations[0];
      if (!decl || !(ts.isVariableDeclaration(decl) || ts.isParameter(decl)) || !ts.isIdentifier(decl.name) ||
          ts.getContainingFunction(decl) !== ts.getContainingFunction(call)) return false;
      const arithmetic = ts.isVariableDeclaration(decl) && (decl.parent.flags & ts.NodeFlags.Const) &&
        decl.initializer && ts.isBinaryExpression(decl.initializer) &&
        [ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken].includes(decl.initializer.operatorToken.kind) &&
        !isWritten(source, checker, symbol(arg));
      if (!arithmetic) {
        let stmt = call.parent;
        if (ts.isBinaryExpression(stmt) && stmt.right === call && ts.isIdentifier(stmt.left) &&
            stmt.operatorToken.kind === ts.SyntaxKind.EqualsToken) stmt = stmt.parent;
        if (!(ts.isReturnStatement(stmt) || ts.isExpressionStatement(stmt))) return false;
        const branch = ts.isBlock(stmt.parent) && stmt.parent.statements[0] === stmt ? stmt.parent : stmt;
        const gate = branch.parent;
        if (!ts.isIfStatement(gate) || gate.thenStatement !== branch) return false;
        const check = gate.expression;
        if (!ts.isCallExpression(check) || check.questionDotToken || check.arguments.length !== 1 ||
            !ts.isIdentifier(check.arguments[0]) || symbol(check.arguments[0]) !== symbol(arg) ||
            !ts.isPropertyAccessExpression(check.expression) || !ts.isIdentifier(check.expression.expression) ||
            check.expression.expression.text !== 'Number' || check.expression.questionDotToken ||
            !['isFinite', 'isInteger', 'isSafeInteger'].includes(check.expression.name.text)) return false;
      }
    }
    if (scalarGlobals === undefined) {
      scalarGlobals = receivers.stablePrototypes();
      walk(source, item => {
        if (!scalarGlobals || !(ts.isIdentifier(item) || ts.isStringLiteralLike(item))) return;
        if (['globalThis', 'global', 'window', 'self', 'constructor', 'Function', 'eval'].includes(item.text))
          scalarGlobals = false;
        if (!['String', 'Number'].includes(item.text)) return;
        const p = item.parent;
        if (!ts.isIdentifier(item) || symbol(item)) { scalarGlobals = false; return; }
        if (ts.isCallExpression(p) && p.expression === item) return;
        if (item.text === 'Number' && ts.isPropertyAccessExpression(p) && p.expression === item &&
            (['isSafeInteger', 'isInteger', 'isFinite'].includes(p.name.text) &&
              ts.isCallExpression(p.parent) && p.parent.expression === p ||
             ['EPSILON', 'MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER', 'POSITIVE_INFINITY', 'NEGATIVE_INFINITY'].includes(p.name.text))) return;
        scalarGlobals = false;
      });
    }
    if (!scalarGlobals) return false;
    const locals = new Set([symbol(param.name)]), matches = new Set();
    const literal = e => ts.isNumericLiteral(e) || ts.isStringLiteralLike(e);
    function scalar(e) {
      if (literal(e)) return true;
      if (ts.isIdentifier(e)) return locals.has(symbol(e));
      if (ts.isTemplateExpression(e)) return e.templateSpans.every(span => scalar(span.expression));
      if (ts.isConditionalExpression(e)) return scalar(e.condition) && scalar(e.whenTrue) && scalar(e.whenFalse);
      if (ts.isPrefixUnaryExpression(e)) return e.operator === ts.SyntaxKind.MinusToken && scalar(e.operand) ||
        e.operator === ts.SyntaxKind.ExclamationToken && ts.isIdentifier(e.operand) && matches.has(symbol(e.operand));
      if (ts.isBinaryExpression(e)) return [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.LessThanToken,
        ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken]
        .includes(e.operatorToken.kind) && scalar(e.left) && scalar(e.right);
      if (ts.isPropertyAccessExpression(e)) return e.name.text === 'length' && scalar(e.expression);
      if (!ts.isCallExpression(e) || e.questionDotToken) return false;
      const callee = e.expression, args = e.arguments;
      if (ts.isIdentifier(callee)) return ['Number', 'String'].includes(callee.text) && args.length === 1 && scalar(args[0]);
      if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken || !scalar(callee.expression)) return false;
      if (callee.name.text === 'replace') return args.length === 2 && ts.isRegularExpressionLiteral(args[0]) && literal(args[1]);
      return ['repeat', 'includes', 'slice', 'startsWith', 'endsWith'].includes(callee.name.text) && args.every(scalar);
    }
    function statement(s) {
      if (ts.isBlock(s)) return s.statements.every(statement);
      if (ts.isReturnStatement(s)) return !!s.expression && scalar(s.expression);
      if (ts.isIfStatement(s)) return scalar(s.expression) && statement(s.thenStatement) &&
        (!s.elseStatement || statement(s.elseStatement));
      if (ts.isExpressionStatement(s)) {
        const e = s.expression;
        return ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isIdentifier(e.left) && locals.has(symbol(e.left)) && scalar(e.right);
      }
      if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.BlockScoped)) return false;
      return s.declarationList.declarations.every(d => {
        const e = d.initializer;
        if (ts.isArrayBindingPattern(d.name)) {
          if (!e || !ts.isIdentifier(e) || !matches.has(symbol(e))) return false;
          return d.name.elements.every(part => {
            if (ts.isOmittedExpression(part)) return true;
            if (!ts.isIdentifier(part.name) || part.dotDotDotToken || part.initializer && !literal(part.initializer)) return false;
            locals.add(symbol(part.name));
            return true;
          });
        }
        if (!ts.isIdentifier(d.name)) return false;
        if (e && ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) &&
            e.expression.name.text === 'match' && e.arguments.length === 1 && ts.isRegularExpressionLiteral(e.arguments[0]) &&
            scalar(e.expression.expression)) matches.add(symbol(d.name));
        else {
          if (e && !scalar(e)) return false;
          locals.add(symbol(d.name));
        }
        return true;
      });
    }
    return statement(fn.body);
  }
  function helperAssertion(call, seen) {
    const declaration = checker.getSymbolAtLocation(call.expression)?.declarations;
    const single = declaration?.length === 1 ? declaration[0] : null;
    const fn = single && ts.isVariableDeclaration(single) ? single.initializer && unwrap(single.initializer) : single;
    const result = functionAssertion(fn, seen);
    return result === 'unknown' && scalarFormatter(call, fn) ? 'clean' : result;
  }
  // A same-file function or class an identifier names, run through a
  // reference (`xs.forEach(check)`, `.then(check)`, `new Checker()`, a tagged
  // template): its verdict, or null when the name is not such a declaration.
  function referenceAssertion(identifier, seen) {
    const symbol = checker.getSymbolAtLocation(identifier);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration) return null;
    if (ts.isClassDeclaration(declaration)) {
      const constructor = declaration.members.find(item => ts.isConstructorDeclaration(item) && item.body);
      const initializers = declaration.members.filter(item => ts.isPropertyDeclaration(item) && item.initializer);
      if (initializers.some(item => { let found = false; walk(item.initializer, n => { if (ts.isCallExpression(n)) found = true; }); return found; })) return 'unknown';
      return constructor ? functionAssertion(constructor, seen) : 'clean';
    }
    const fn = ts.isVariableDeclaration(declaration) && declaration.initializer ? unwrap(declaration.initializer) : declaration;
    return fn && (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? functionAssertion(fn, seen) : null;
  }
  function functionAssertion(fn, seen) {
    if (!fn || !ts.isFunctionLike(fn) || !fn.body || seen.has(fn) || seen.size > 16) return 'unknown';
    seen.add(fn);
    let asserts = false, unknown = false;
    const nested = node => {
      for (let item = node.parent; item && item !== fn; item = item.parent)
        if (ts.isFunctionLike(item) && !stepCallback(item)) return true;
      return false;
    };
    const noteAssertion = node => { if (nested(node)) unknown = true; else asserts = true; };
    walk(fn.body, node => {
      // `new Checker()` runs its constructor; a tagged template calls its tag.
      if (ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) {
        const target = unwrap(ts.isNewExpression(node) ? node.expression : node.tag);
        // Only same-file declarations are followed; built-ins (`new Error`)
        // and imported classes keep their previous, unexamined status.
        const result = ts.isIdentifier(target) ? referenceAssertion(target, seen) : null;
        if (result === 'asserts') noteAssertion(node); else if (result === 'unknown') unknown = true;
        return;
      }
      if (!ts.isCallExpression(node)) return;
      // A same-file function passed by reference may run here (forEach,
      // then, a JSON.parse reviver): it asserts if its body does.
      for (const argument of node.arguments) {
        const value = unwrap(argument);
        if (!ts.isIdentifier(value)) continue;
        const result = referenceAssertion(value, seen);
        if (result === 'asserts') noteAssertion(node); else if (result === 'unknown') unknown = true;
      }
      if (nativeUtilityCall(node) || fileRead(node)) return;
      const callee = unwrap(node.expression), access = dot(callee);
      if (ts.isIdentifier(callee) && quietKind(callee) === 'expect') { noteAssertion(node); return; }
      if (access && ['soft', 'poll'].includes(access.name) && ts.isIdentifier(unwrap(access.object)) && quietKind(access.object) === 'expect') { noteAssertion(node); return; }
      if (ts.isIdentifier(callee)) {
        const result = helperAssertion(node, seen);
        if (result === 'asserts') noteAssertion(node); else if (result !== 'clean') unknown = true;
        return;
      }
      let root = callee;
      while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root) || ts.isElementAccessExpression(root)) root = unwrap(root.expression);
      if (ts.isIdentifier(root) && (quietKind(root) === 'expect' || ambientExpect(root))) { noteAssertion(node); return; }
      if (!ts.isIdentifier(root) || !quietRoot(root)) unknown = true;
    });
    return asserts ? 'asserts' : unknown ? 'unknown' : 'clean';
  }
  // A same-file function passed by reference (`.then(check)`,
  // `xs.forEach(check)`) or an object-literal method (`checks.verify()`)
  // whose body asserts.
  function referencedAssertion(call) {
    // Like readable helper bodies, only under a UI state-read gate: data and
    // parameter gates in support code call these for setup.
    if (!stateGate) return false;
    for (const argument of call.arguments) {
      const value = unwrap(argument);
      if (ts.isIdentifier(value) && referenceAssertion(value, new Set()) === 'asserts') return true;
    }
    const access = dot(call.expression), owner = access && unwrap(access.object);
    if (!owner || !ts.isIdentifier(owner)) return false;
    const symbol = checker.getSymbolAtLocation(owner);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    const object = declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && unwrap(declaration.initializer);
    if (!object || !ts.isObjectLiteralExpression(object)) return false;
    const entry = object.properties.find(item => item.name && ts.isIdentifier(item.name) && item.name.text === access.name);
    const fn = entry && (ts.isMethodDeclaration(entry) ? entry : ts.isPropertyAssignment(entry) ? unwrap(entry.initializer) : null);
    return Boolean(fn && ts.isFunctionLike(fn) && functionAssertion(fn, new Set()) === 'asserts');
  }
  // A custom command chained on a proven cy chain: a pinned registration
  // whose body asserts counts; under a UI-state gate an unregistered one is
  // an open question, since it may assert.
  const CYPRESS_COMMANDS = new Set(('as and blur check children clear clearAllCookies clearAllLocalStorage clearAllSessionStorage clearCookie ' +
    'clearCookies clearLocalStorage click clock closest contains dblclick debug document each end eq exec filter find first fixture focus ' +
    'focused get getAllCookies getCookie getCookies go hash hover intercept invoke its last location log next nextAll nextUntil not origin ' +
    'parent parents parentsUntil pause prev prevAll prevUntil readFile reload request rightclick root screenshot scrollIntoView scrollTo ' +
    'select selectFile session setCookie shadow should siblings spread spy stub submit task then tick title trigger type uncheck url ' +
    'viewport visit wait window within wrap writeFile press').split(' '));
  function cypressCustomAssertion(call, access) {
    if (!stateGate || !access || CYPRESS_COMMANDS.has(access.name) || !cyChain(access.object)) return false;
    const command = typeof scope.cypressCommand === 'function' ? scope.cypressCommand(access.name) : null;
    if (command) return bodyAsserts(command.fn.body);
    if (stateGate) diagnostic(call, '#5a unresolved Cypress custom command in a gated branch');
    return false;
  }
  // Syntactic: a body (in any pinned file) that calls `expect(...)`,
  // `expect.soft(...)` or a `.should(...)`/`.and(...)` chain.
  function bodyAsserts(body) {
    let asserts = false;
    walk(body, node => {
      if (asserts || !ts.isCallExpression(node)) return;
      let callee = unwrap(node.expression);
      const access = member(callee);
      if (access && ['should', 'and'].includes(access.name)) { asserts = true; return; }
      if (access && ['soft', 'poll'].includes(access.name)) callee = unwrap(access.object);
      if (ts.isIdentifier(callee) && callee.text === 'expect') asserts = true;
    });
    return asserts;
  }
  // A call into code this file can read: a pinned Cypress custom command, an
  // imported function, or a method of a pinned page-object instance.
  // Set while the branches of an if gated on a UI state read are examined.
  let stateGate = false;
  function assertingCall(call) {
    if (call.questionDotToken || !stateGate) return false;
    const callee = unwrap(call.expression), access = dot(callee);
    if (access && ts.isIdentifier(unwrap(access.object)) && unwrap(access.object).text === 'cy' && typeof scope.cypressCommand === 'function') {
      const command = scope.cypressCommand(access.name);
      return Boolean(command && cyChain(access.object) && bodyAsserts(command.fn.body));
    }
    const imported = ts.isIdentifier(callee) ? checker.getSymbolAtLocation(callee)?.declarations :
      access && ts.isIdentifier(unwrap(access.object)) ? checker.getSymbolAtLocation(unwrap(access.object))?.declarations : null;
    const single = imported?.length === 1 ? imported[0] : null;
    if (single && ((ts.isImportSpecifier(single) && !single.isTypeOnly && ts.isIdentifier(callee)) || ts.isNamespaceImport(single))) {
      const helper = calledHelper(call);
      return Boolean(helper && !helper.local && helper.fn.body && bodyAsserts(helper.fn.body));
    }
    if (ts.isIdentifier(callee)) return false;
    // `this.expectBanner()` inside the class that declares it.
    if (access && unwrap(access.object).kind === ts.SyntaxKind.ThisKeyword) {
      let klass = call.parent;
      while (klass && !ts.isClassLike(klass)) klass = klass.parent;
      const methods = klass?.members.filter(item => ts.isMethodDeclaration(item) && item.name && ts.isIdentifier(item.name) && item.name.text === access.name);
      return Boolean(methods?.length === 1 && methods[0].body && bodyAsserts(methods[0].body));
    }
    if (!access || !ts.isIdentifier(unwrap(access.object)) || typeof scope.constructed !== 'function') return false;
    const symbol = checker.getSymbolAtLocation(unwrap(access.object));
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    const initial = declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && unwrap(declaration.initializer);
    if (!initial || !ts.isNewExpression(initial)) return false;
    for (let info = scope.constructed(filename, initial), depth = 0; info && depth < 8; info = info.base, depth++) {
      const entries = info.own?.get(access.name);
      if (!entries) continue;
      return entries.length === 1 && entries[0].kind === 'method' && Boolean(entries[0].node.body) && bodyAsserts(entries[0].node.body);
    }
    return false;
  }
  // A single zero-argument call to the captured native resolve function
  // can resume work, but is not itself an assertion. This says nothing about
  // what a continuation asserts or whether the surrounding test terminates.
  // Some callers give the resolver slot a no-op default. Both possible
  // values must be inert with respect to assertions, even on an early call.
  function signalSlot(decl) {
    if (!(decl.parent.flags & ts.NodeFlags.Let)) return false;
    const init = decl.initializer;
    if (!init) return true;
    if (!ts.isArrowFunction(init) || init.parameters.length || init.modifiers?.length) return false;
    const body = init.body;
    return ts.isBlock(body) && !body.statements.length ||
      ts.isIdentifier(body) && body.text === 'undefined' && !checker.getSymbolAtLocation(body)?.declarations?.length ||
      ts.isVoidExpression(body) && ts.isNumericLiteral(body.expression) && body.expression.text === '0';
  }
  let signalUses;
  function promiseSignal(call) {
    if (!ts.isIdentifier(call.expression) || call.arguments.length || call.typeArguments ||
        call.questionDotToken || !ts.isExpressionStatement(call.parent) ||
        ['assert', 'assertion', 'expect'].includes(call.expression.text)) return false;
    const symbol = checker.getSymbolAtLocation(call.expression);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !signalSlot(decl) ||
        !ts.isVariableStatement(decl.parent.parent)) return false;
    const body = decl.parent.parent.parent;
    if (!ts.isBlock(body) || !ts.isFunctionLike(body.parent) || !receivers.stablePrototypes()) return false;
    if (signalUses === undefined) signalUses = indexSignals();
    const uses = signalUses?.get(symbol);
    if (!uses || uses.length !== 2 || uses[1] !== call.expression) return false;
    const assignment = uses[0].parent;
    if (!ts.isBinaryExpression(assignment) || assignment.left !== uses[0] ||
        assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isIdentifier(assignment.right) ||
        !ts.isExpressionStatement(assignment.parent)) return false;
    const block = assignment.parent.parent, executor = block.parent;
    if (!ts.isBlock(block) || block.statements.length !== 1 || !ts.isArrowFunction(executor) ||
        executor.modifiers?.length || executor.parameters.length !== 1) return false;
    const [param] = executor.parameters, creation = executor.parent;
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken ||
        checker.getSymbolAtLocation(assignment.right)?.valueDeclaration !== param ||
        !ts.isNewExpression(creation) || !ts.isIdentifier(creation.expression) ||
        creation.expression.text !== 'Promise' || creation.arguments?.length !== 1 ||
        creation.arguments[0] !== executor) return false;
    const result = creation.parent;
    if (!ts.isVariableDeclaration(result) || !ts.isIdentifier(result.name) || result.initializer !== creation ||
        !(result.parent.flags & ts.NodeFlags.Const) || result.parent.parent.parent !== body ||
        decl.end >= creation.getStart(source) || call.getStart(source) <= result.end) return false;
    return true;
  }
  // Index eligible local lets once. A third use (even an alias or a
  // shorthand property) disqualifies the binding instead of expanding it.
  function indexSignals() {
    const uses = new Map();
    let safe = true;
    walk(source, id => {
      if (!safe || !(ts.isIdentifier(id) || ts.isStringLiteralLike(id))) return;
      const parent = id.parent;
      if (['globalThis', 'global', 'self', 'window', 'eval', 'constructor', 'Function'].includes(id.text))
        safe = false;
      if (id.text === 'Promise' && !(ts.isNewExpression(parent) && parent.expression === id &&
          ts.isIdentifier(id) && !checker.getSymbolAtLocation(id))) safe = false;
      if (!ts.isIdentifier(id)) return;
      const symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === id ?
        checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(id);
      const decl = symbol?.valueDeclaration;
      if (!decl || !ts.isVariableDeclaration(decl) || decl.name === id || !signalSlot(decl)) return;
      if (!uses.has(symbol)) uses.set(symbol, []);
      const refs = uses.get(symbol);
      if (refs.length < 3) refs.push(id);
    });
    return safe ? uses : null;
  }
  // Match the result of expect(subject), not a function called "assertion".
  // Only the immediately following if can consume it, once on each
  // present path. A missing else still represents a potential bypass.
  function storedMatchers(statement) {
    const block = statement.parent;
    if (!ts.isBlock(block)) return null;
    const previous = block.statements[block.statements.indexOf(statement) - 1];
    if (!previous || !ts.isVariableStatement(previous) ||
        !(previous.declarationList.flags & ts.NodeFlags.Const) ||
        previous.declarationList.declarations.length !== 1) return null;
    const decl = previous.declarationList.declarations[0], init = decl.initializer;
    if (!ts.isIdentifier(decl.name) || !init || !ts.isCallExpression(init) ||
        !ts.isIdentifier(init.expression) || init.arguments.length !== 1 ||
        ts.isSpreadElement(init.arguments[0]) || !directExpect(init)) return null;
    const binding = checker.getSymbolAtLocation(decl.name);
    const factory = checker.getSymbolAtLocation(init.expression);
    if (binding?.declarations?.length !== 1 || !factory || !receivers.stablePrototypes() ||
        isWritten(source, checker, factory, { properties: true })) return null;
    const spec = factory.declarations[0], origin = spec.parent.parent.parent;
    if (!ts.isImportDeclaration(origin) || !ts.isStringLiteral(origin.moduleSpecifier) ||
        origin.moduleSpecifier.text !== '@playwright/test' || source.statements.some(item =>
          item !== origin && ts.isImportDeclaration(item) && item.moduleSpecifier.text === origin.moduleSpecifier.text) ||
        spec.parent.elements.some(other => other !== spec && (other.propertyName ?? other.name).text === 'expect')) return null;
    const calls = new Set(), reads = new Set();
    for (const branch of [statement.thenStatement, statement.elseStatement]) {
      if (!branch) continue;
      const line = ts.isBlock(branch) && branch.statements.length === 1 ? branch.statements[0] : branch;
      if (!ts.isExpressionStatement(line) || !ts.isAwaitExpression(line.expression)) return null;
      const call = line.expression.expression;
      if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments ||
          !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken) return null;
      const method = call.expression.name.text;
      if (['toHaveClass', 'toHaveText', 'toContainText'].includes(method)) {
        if (call.arguments.length !== 1 || !(ts.isStringLiteralLike(call.arguments[0]) ||
            ts.isRegularExpressionLiteral(call.arguments[0]))) return null;
      } else if (!['toBeVisible', 'toBeHidden', 'toBeEnabled', 'toBeDisabled'].includes(method) ||
          call.arguments.length) return null;
      let owner = call.expression.expression;
      if (ts.isPropertyAccessExpression(owner) && !owner.questionDotToken && owner.name.text === 'not')
        owner = owner.expression;
      if (!ts.isIdentifier(owner) || checker.getSymbolAtLocation(owner) !== binding) return null;
      reads.add(owner);
      calls.add(call);
    }
    let closed = true;
    walk(source, id => {
      if (!closed || !ts.isIdentifier(id) || id === decl.name || reads.has(id)) return;
      const parent = id.parent;
      const symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === id ?
        checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(id);
      if (symbol === binding) closed = false;
      if (symbol !== factory || ts.isImportSpecifier(parent)) return;
      if (ts.isCallExpression(parent) && parent.expression === id && !parent.questionDotToken) return;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === id && !parent.questionDotToken &&
          ['poll', 'soft'].includes(parent.name.text) && ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent) return;
      closed = false;
    });
    if (!closed) return null;
    // Do not clear a two-arm gate on the strength of two matchers
    // when the test observes the state that selects its own expectation.
    // Limit that proof to a separate, locally unwritten parameter.
    function separateFlag() {
      const flag = statement.expression;
      if (!ts.isIdentifier(flag)) return null;
      const symbol = checker.getSymbolAtLocation(flag);
      const param = symbol?.declarations?.length === 1 && symbol.declarations[0];
      if (!param || !ts.isParameter(param) || !ts.isIdentifier(param.name) || param.dotDotDotToken ||
          param.parent !== ts.getContainingFunction(statement) ||
          param.initializer && ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(param.initializer.kind) ||
          isWritten(source, checker, symbol, { properties: true })) return null;
      let linked = false;
      walk(init.arguments[0], id => {
        if (ts.isIdentifier(id) && id.text === flag.text) linked = true;
      });
      return !linked;
    }
    if (statement.elseStatement && !separateFlag()) {
      // A negated matcher has an extra property access and can bypass
      // generic assertion-name checks. Keep the uncertainty at the gate.
      diagnostic(statement.expression, '#5a stored matcher branches require independent condition evidence');
      return null;
    }
    return calls;
  }
  function assertionIn(root, stored = null) {
    let found = false;
    function visit(node) {
      if (ts.isFunctionLike(node)) {
        if (inlineCypressCallback(node) || stepCallback(node)) visit(node.body);
        // The callback of expect(fn).toPass() or expect.poll(fn) belongs to
        // that assertion, which is already counted.
        else if (!assertionCallback(node) && potentiallyAsserting(node))
          diagnostic(node, '#5a deferred function/callback assertion analysis is outside this inline slice');
        return;
      }
      if (ts.isCallExpression(node) && !node.questionDotToken) {
        if (stored?.has(node)) found = true;
        if (promiseSignal(node)) return;
        const access = dot(node.expression);
        const callee = unwrap(node.expression);
        const expectShape = ts.isIdentifier(callee) ||
          (access?.name === 'expect' && ts.isIdentifier(unwrap(access.object)));
        if ((expectShape && (kind(callee) === 'expect' || ambientExpect(callee))) || (access?.name === 'should' && cyChain(access.object))) found = true;
        // `.and(...)` continues a should; `cy.contains(...)` retries until the
        // text exists; a pinned custom command or an imported helper or
        // page-object method whose body asserts asserts too.
        else if ((access?.name === 'and' || access?.name === 'contains' && stateGate) && cyChain(access.object) || assertingCall(node) ||
            referencedAssertion(node) || cypressCustomAssertion(node, access)) found = true;
        else {
          // expect.soft(x).matcher() and expect.poll(fn).matcher() assert:
          // a soft failure still fails the test. configure stays unresolved.
          if (access && ['soft', 'poll'].includes(access.name) && kind(access.object) === 'expect' &&
              ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) found = true;
          else if (access && ['soft', 'poll', 'configure'].includes(access.name) && kind(access.object) === 'expect')
            diagnostic(node, '#5a expect wrapper/modifier provenance is outside this direct-call slice');
          const name = unwrap(access?.object ?? node.expression);
          if (!stored?.has(node) && ts.isIdentifier(name) && ['assert', 'assertion'].includes(name.text))
            diagnostic(node, '#5a generic assert/assertion provenance is outside this proven-framework slice');
          if (ts.isIdentifier(node.expression) && !locatorOnlyCall(node)) {
            const declarations = checker.getSymbolAtLocation(node.expression)?.declarations ?? [];
            if (declarations.some(d => ts.isFunctionDeclaration(d) ||
                (ts.isVariableDeclaration(d) && d.initializer && ts.isFunctionLike(unwrap(d.initializer))))) {
              // A same-file helper that asserts counts as an assertion here; one
              // proven to act only on Page/Locator objects asserts nothing.
              const helper = helperAssertion(node, new Set());
              if (helper === 'asserts') found = true;
              else if (helper !== 'clean') diagnostic(node, '#5a transitive assertion helper analysis is outside this inline slice');
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(root);
    return found;
  }
  // A condition over only literal loop constants, literal consts and the
  // parameters of a closed same-file helper whose every call passes a literal
  // (or omits it) is fixed by the test's own data, not by application state.
  // It is excluded only when evaluating it over every value combination shows
  // the branch runs at least once; an always-false gate stays a candidate.
  const STATIC = Symbol('static-unknown');
  // A row field that is not literal data: reading it is never evaluated.
  const OPAQUE = Symbol('static-opaque');
  function literalValue(node, rows = false) {
    node = unwrap(node);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node) && node.text === 'undefined' && !checker.getSymbolAtLocation(node)?.declarations?.length) return undefined;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(unwrap(node.operand)))
      return -Number(unwrap(node.operand).text);
    // A data row such as { skin: 'dark', width: 2 }: literal fields only. As a
    // loop row, a non-literal field is opaque, and a tuple row is an array.
    if (ts.isObjectLiteralExpression(node)) {
      const row = Object.create(null);
      for (const item of node.properties) {
        if (!ts.isPropertyAssignment(item) || !(ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) ||
            Object.hasOwn(row, item.name.text)) return rows ? OPAQUE : STATIC;
        const value = literalValue(item.initializer, rows);
        if (value === STATIC) { if (!rows) return STATIC; row[item.name.text] = OPAQUE; continue; }
        row[item.name.text] = value;
      }
      return row;
    }
    if (rows && ts.isArrayLiteralExpression(node)) {
      return node.elements.map(item => ts.isSpreadElement(item) || ts.isOmittedExpression(item) ? OPAQUE :
        literalValue(item, true) === STATIC ? OPAQUE : literalValue(item, true));
    }
    return rows ? OPAQUE : STATIC;
  }
  const primitive = value => value === null || typeof value !== 'object';
  // Rows hold only primitive fields, so reading a field cannot leak a row.
  // The array itself may only be the source of a for...of. A row binding is
  // read solely as `row.<field>` unless every row is a primitive; a
  // destructured row binds each field once, with no default or rest element.
  function rowsOnlyIterated(symbol, declarationName, values) {
    let safe = true;
    walk(source, node => {
      if (!safe || !ts.isIdentifier(node) || node === declarationName || checker.getSymbolAtLocation(node) !== symbol) return;
      const loop = node.parent;
      if (!ts.isForOfStatement(loop) || loop.expression !== node || loop.awaitModifier || !ts.isVariableDeclarationList(loop.initializer) ||
          loop.initializer.declarations.length !== 1) { safe = false; return; }
      const binding = loop.initializer.declarations[0].name;
      if (ts.isIdentifier(binding)) { if (!values.every(primitive) && !fieldReadsOnly(binding, 0)) safe = false; }
      else if (!simplePattern(binding)) safe = false;
    });
    return safe;
  }
  function simplePattern(pattern) {
    return (ts.isObjectBindingPattern(pattern) || ts.isArrayBindingPattern(pattern)) && pattern.elements.every(item =>
      ts.isOmittedExpression(item) || ts.isBindingElement(item) && !item.dotDotDotToken && !item.initializer &&
        ts.isIdentifier(item.name) && !(item.propertyName && !ts.isIdentifier(item.propertyName) && !ts.isStringLiteral(item.propertyName)));
  }
  // The binding is only read as `binding.<field>`, or passed to a closed
  // same-file helper whose matching parameter obeys the same rule.
  function fieldReadsOnly(name, depth) {
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol || depth > 4 || isWritten(source, checker, symbol, { properties: true })) return false;
    let safe = true;
    walk(source, use => {
      if (!safe || !ts.isIdentifier(use) || use === name || checker.getSymbolAtLocation(use) !== symbol) return;
      const read = use.parent;
      if (ts.isPropertyAccessExpression(read) && read.expression === use &&
          !(ts.isCallExpression(read.parent) && read.parent.expression === read)) return;
      if (ts.isCallExpression(read) && read.expression !== use && ts.isIdentifier(unwrap(read.expression))) {
        const declaration = checker.getSymbolAtLocation(unwrap(read.expression))?.declarations?.[0];
        const fn = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
        const index = read.arguments.indexOf(use), parameter = fn && ts.isFunctionLike(fn) ? fn.parameters[index] : null;
        if (parameter && receivers.helperCalls(fn)?.includes(read) && !read.arguments.slice(0, index + 1).some(ts.isSpreadElement) &&
            ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken && fieldReadsOnly(parameter.name, depth + 1)) return;
      }
      safe = false;
    });
    return safe;
  }
  // The literal rows of a loop source: a direct array literal, or a const
  // array literal that is never written, including through its elements.
  function literalRows(node, binding) {
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true })) return null;
      const rows = literalRows(declaration.initializer, binding);
      return rows && rowsOnlyIterated(symbol, declaration.name, rows) ? rows : null;
    }
    if (!ts.isArrayLiteralExpression(node) || !node.elements.length) return null;
    // A row may hold opaque fields beside literal ones; only literal fields
    // are ever evaluated.
    const rows = node.elements.map(item => ts.isSpreadElement(item) ? STATIC : literalValue(item, true));
    return rows.includes(STATIC) || rows.includes(OPAQUE) ? null : rows;
  }
  // A loop whose body can stop or skip an iteration early (break, continue,
  // return) may never reach the gated branch, so its domain is not used.
  function earlyExit(loop) {
    let exits = false;
    (function visit(node, breakAbsorbed, continueAbsorbed) {
      if (exits || ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      if (ts.isReturnStatement(node) || ts.isBreakStatement(node) && (node.label || !breakAbsorbed) ||
          ts.isContinueStatement(node) && (node.label || !continueAbsorbed)) { exits = true; return; }
      const iteration = ts.isIterationStatement(node, false);
      ts.forEachChild(node, child => visit(child, breakAbsorbed || iteration || ts.isSwitchStatement(node), continueAbsorbed || iteration));
    })(loop.statement, false, false);
    return exits;
  }
  // `for (let i = A; i < B; i++)` with numeric literal bounds and no other
  // write to `i`: the indices the loop visits, at most 256 of them.
  function indexDomain(declaration, symbol) {
    const list = declaration.parent, loop = list.parent;
    if (!ts.isForStatement(loop) || loop.initializer !== list || list.declarations.length !== 1 || !declaration.initializer ||
        !loop.condition || !loop.incrementor || earlyExit(loop)) return null;
    const start = literalValue(declaration.initializer);
    const condition = unwrap(loop.condition), step = unwrap(loop.incrementor);
    if (typeof start !== 'number' || !Number.isInteger(start) || !ts.isBinaryExpression(condition) ||
        !ts.isIdentifier(unwrap(condition.left)) || checker.getSymbolAtLocation(unwrap(condition.left)) !== symbol) return null;
    const bound = literalValue(condition.right), operator = condition.operatorToken.kind;
    if (typeof bound !== 'number' || ![ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken].includes(operator)) return null;
    const increments = (ts.isPostfixUnaryExpression(step) || ts.isPrefixUnaryExpression(step)) && step.operator === ts.SyntaxKind.PlusPlusToken &&
      ts.isIdentifier(unwrap(step.operand)) && checker.getSymbolAtLocation(unwrap(step.operand)) === symbol ||
      ts.isBinaryExpression(step) && step.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken && ts.isIdentifier(unwrap(step.left)) &&
      checker.getSymbolAtLocation(unwrap(step.left)) === symbol && literalValue(step.right) === 1;
    if (!increments) return null;
    // No write to the index outside the incrementor.
    let written = false;
    walk(loop.statement, node => {
      if (written) return;
      const target = ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? node.left :
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
          [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator) ? node.operand : null;
      if (target && ts.isIdentifier(unwrap(target)) && checker.getSymbolAtLocation(unwrap(target)) === symbol) written = true;
    });
    if (written) return null;
    const values = [];
    for (let index = start; operator === ts.SyntaxKind.LessThanToken ? index < bound : index <= bound; index++) {
      if (values.length >= 256) return null;
      values.push(index);
    }
    return values.length ? { group: loop, values } : null;
  }
  // The value domain of one condition identifier, as { group, values }:
  // identifiers bound by the same loop share a group, whose values are taken
  // together from one iteration.
  function staticDomain(identifier, statement, depth = 0) {
    const symbol = checker.getSymbolAtLocation(identifier);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration) return null;
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && ts.isForStatement(declaration.parent.parent))
      return indexDomain(declaration, symbol);
    if (isWritten(source, checker, symbol)) return null;
    if (ts.isBindingElement(declaration) && ts.isIdentifier(declaration.name)) {
      const pattern = declaration.parent, variable = pattern.parent, list = variable?.parent, loop = list?.parent;
      if (!ts.isVariableDeclaration(variable) || variable.name !== pattern || !simplePattern(pattern) || !ts.isForOfStatement(loop) ||
          loop.initializer !== list || loop.awaitModifier || variable.initializer || earlyExit(loop)) return null;
      const rows = literalRows(loop.expression, pattern);
      if (!rows) return null;
      const key = ts.isArrayBindingPattern(pattern) ? pattern.elements.indexOf(declaration) :
        (declaration.propertyName ?? declaration.name).text;
      const values = rows.map(row => row !== null && typeof row === 'object' && Object.hasOwn(row, key) ? row[key] :
        row !== null && typeof row === 'object' ? undefined : OPAQUE);
      return { group: loop, values };
    }
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
      const list = declaration.parent, loop = list.parent;
      if (ts.isForOfStatement(loop) && loop.initializer === list && !loop.awaitModifier && !declaration.initializer) {
        if (earlyExit(loop)) return null;
        const rows = literalRows(loop.expression, declaration.name);
        return rows && { group: loop, values: rows };
      }
      if (list.flags & ts.NodeFlags.Const && declaration.initializer) {
        const value = literalValue(declaration.initializer);
        return value === STATIC ? null : { group: symbol, values: [value] };
      }
      return null;
    }
    if (ts.isParameter(declaration) && ts.isIdentifier(declaration.name) && !declaration.dotDotDotToken) {
      const fn = declaration.parent;
      // The parameter must belong to the function that contains the if.
      let owner = statement.parent;
      while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
      const calls = owner === fn ? receivers.helperCalls(fn) : null;
      if (!calls) return null;
      const index = fn.parameters.indexOf(declaration), domain = [];
      for (const call of calls) {
        if (call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return null;
        const argument = call.arguments.length > index ? unwrap(call.arguments[index]) : null;
        let value = argument ? literalValue(argument) : undefined;
        if (value === undefined && declaration.initializer) value = literalValue(declaration.initializer);
        // A caller may pass its own static value, e.g. a literal-row loop variable.
        if (value === STATIC && ts.isIdentifier(argument) && depth < 4) {
          const passed = staticDomain(argument, call, depth + 1);
          if (!passed) return null;
          domain.push(...passed.values);
          continue;
        }
        if (value === STATIC) return null;
        domain.push(value);
      }
      return { group: symbol, values: domain };
    }
    return null;
  }
  // `if (T.length > 0) expect(T).toHaveLength(0)` and similar: when the
  // condition is false the asserted value already holds, so skipping the
  // branch cannot hide a failure. Only these exact shapes are accepted.
  // An if/else that asserts on both paths is not a bypass, except when the
  // condition compares an observed value with a literal and a branch then
  // asserts that same value equals a different literal: the test explicitly
  // accepts two outcomes of what it observed, for example
  // `if (res.status() === 409) {...} else { expect(res.status()).toBe(200) }`.
  // A branch on a test parameter or fixture never asserts its own subject.
  function eitherOutcome(statement) {
    if (!statement.elseStatement || ts.isIfStatement(statement.elseStatement)) return false;
    const condition = unwrap(statement.expression), K = ts.SyntaxKind;
    if (!ts.isBinaryExpression(condition) || ![K.EqualsEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.ExclamationEqualsToken].includes(condition.operatorToken.kind)) return false;
    const text = node => unwrap(node).getText(source).replace(/\s+/g, '');
    const literal = node => ts.isNumericLiteral(unwrap(node)) || ts.isStringLiteralLike(unwrap(node));
    const [observed, value] = literal(condition.right) ? [condition.left, condition.right] : literal(condition.left) ? [condition.right, condition.left] : [];
    if (!observed || literal(observed)) return false;
    // The observed side reads a result through a call (res.status(), await rows.count());
    // a bare parameter, role or fixture property never qualifies.
    let reads = false;
    walk(observed, item => { if (ts.isCallExpression(item)) reads = true; });
    if (!reads) return false;
    const subject = text(observed), tested = text(value);
    let accepts = false;
    for (const branch of [statement.thenStatement, statement.elseStatement]) walk(branch, item => {
      if (accepts || !ts.isCallExpression(item)) return;
      const matcher = dot(item.expression);
      if (!matcher || !['toBe', 'toEqual', 'toStrictEqual'].includes(matcher.name) || item.arguments.length !== 1 || !literal(item.arguments[0])) return;
      const expectation = unwrap(matcher.object);
      if (!ts.isCallExpression(expectation) || !expectation.arguments.length || !ts.isIdentifier(unwrap(expectation.expression)) ||
          quietKind(expectation.expression) !== 'expect') return;
      if (text(expectation.arguments[0]) === subject && text(item.arguments[0]) !== tested) accepts = true;
    });
    return accepts;
  }
  function selfCheckingCondition(statement) {
    let branch = statement.thenStatement;
    if (ts.isBlock(branch)) { if (branch.statements.length !== 1) return false; branch = branch.statements[0]; }
    if (!ts.isExpressionStatement(branch)) return false;
    let call = unwrap(branch.expression);
    if (ts.isAwaitExpression(call)) call = unwrap(call.expression);
    const matcher = ts.isCallExpression(call) && dot(call.expression);
    const expectation = matcher && unwrap(matcher.object);
    if (!matcher || !ts.isCallExpression(expectation) || expectation.arguments.length < 1 || expectation.arguments.length > 2 ||
        !ts.isIdentifier(unwrap(expectation.expression)) || kind(expectation.expression) !== 'expect') return false;
    const text = node => unwrap(node).getText(source).replace(/\s+/g, '');
    const subject = text(expectation.arguments[0]), argument = call.arguments.length === 1 ? text(call.arguments[0]) : null;
    const zero = argument === '0', empty = argument === '[]';
    let condition = unwrap(statement.expression), tested = null;
    if (ts.isBinaryExpression(condition)) {
      const operator = condition.operatorToken.kind, left = text(condition.left), right = text(condition.right);
      if (right === '0' && [ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(operator)) tested = left;
      else if (left === '0' && operator === ts.SyntaxKind.LessThanToken) tested = right;
      else return false;
    } else tested = text(condition);
    if (!tested) return false;
    const length = /^(.+)\.length$/.exec(tested);
    if (length) {
      const array = length[1];
      return matcher.name === 'toHaveLength' && zero && subject === array ||
        ['toBe', 'toEqual', 'toStrictEqual'].includes(matcher.name) && (zero && subject === tested || empty && subject === array);
    }
    // A number tested against 0 with !== / != and asserted toBe(0).
    const binary = ts.isBinaryExpression(condition) && [ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(condition.operatorToken.kind);
    return binary && matcher.name === 'toBe' && zero && subject === tested;
  }
  // `const href = await row.locator('a[href^="/x/"]').first().getAttribute('href');
  // if (href) ...`: getAttribute waits for the one matching element and throws
  // when there is none, and the selector's own element must carry that
  // attribute with a nonempty value, so the condition is always truthy.
  const LOCATOR_KEEPS = new Set(['first', 'last', 'nth', 'filter']);
  function attributeGuaranteed(selector, name) {
    // Only a plain CSS selector: no engine prefix (text=, xpath=, internal:role=),
    // XPath, or chained >> parts.
    if (/^\s*[\w:-]+\s*=|^\s*(?:\/\/|\.\.|\()|>>/.test(selector)) return false;
    let depth = 0, quote = null, start = 0;
    for (let index = 0; index < selector.length; index++) {
      const char = selector[index];
      if (quote) { if (char === '\\') index++; else if (char === quote) quote = null; continue; }
      if (char === '"' || char === "'") quote = char;
      else if (char === '[' || char === '(') depth++;
      else if (char === ']' || char === ')') depth--;
      else if (!depth && char === ',') return false;
      else if (!depth && /[\s>+~]/.test(char)) start = index + 1;
    }
    if (depth || quote) return false;
    // Attribute tests on the final compound itself, not inside :not(...) or
    // any other parenthesized argument.
    const compound = selector.slice(start);
    let level = 0, top = '';
    for (const char of compound) {
      if (char === '(') level++;
      if (!level) top += char;
      if (char === ')') level--;
    }
    const pattern = /\[\s*([A-Za-z_][\w-]*)\s*([~|^$*]?=)\s*(?:"([^"\\]*)"|'([^'\\]*)'|([\w-]+))\s*(?:[is]\s*)?\]/g;
    for (const match of top.matchAll(pattern)) {
      const value = match[3] ?? match[4] ?? match[5] ?? '';
      if (match[1].toLowerCase() === name.toLowerCase() && value.length) return true;
    }
    return false;
  }
  function alwaysTruthyCondition(condition) {
    condition = unwrap(condition);
    if (!ts.isIdentifier(condition)) return false;
    const symbol = checker.getSymbolAtLocation(condition);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol)) return false;
    const awaited = unwrap(declaration.initializer);
    if (!ts.isAwaitExpression(awaited)) return false;
    const read = unwrap(awaited.expression), access = ts.isCallExpression(read) && !read.questionDotToken && dot(read.expression);
    if (!access || access.name !== 'getAttribute' || read.arguments.length !== 1) return false;
    const attribute = unwrap(read.arguments[0]);
    if (!(ts.isStringLiteral(attribute) || ts.isNoSubstitutionTemplateLiteral(attribute))) return false;
    const owner = receivers.expression(access.object);
    if (!owner.complete || owner.kind !== 'locator') return false;
    let node = unwrap(access.object);
    for (let hops = 0; hops < 16; hops++) {
      if (ts.isIdentifier(node)) {
        const alias = checker.getSymbolAtLocation(node);
        const binding = alias?.declarations?.length === 1 ? alias.declarations[0] : null;
        if (!binding || !ts.isVariableDeclaration(binding) || !binding.initializer || !(binding.parent.flags & ts.NodeFlags.Const) ||
            isWritten(source, checker, alias, { properties: true })) return false;
        node = unwrap(binding.initializer);
        continue;
      }
      const step = ts.isCallExpression(node) && !node.questionDotToken && dot(node.expression);
      if (!step) return false;
      if (LOCATOR_KEEPS.has(step.name)) { node = unwrap(step.object); continue; }
      const selector = step.name === 'locator' && node.arguments.length === 1 && unwrap(node.arguments[0]);
      return Boolean(selector && (ts.isStringLiteral(selector) || ts.isNoSubstitutionTemplateLiteral(selector)) &&
        attributeGuaranteed(selector.text, attribute.text));
    }
    return false;
  }
  // `includes` / `startsWith` / `endsWith` evaluated on literal strings and
  // arrays only; any other call keeps the condition unsupported.
  const STATIC_CALLS = new Set(['includes', 'startsWith', 'endsWith']);
  // 'reachable', 'unreachable' or 'unknown' for the same static evaluation.
  function staticVerdict(condition) { return reachableStaticCondition(condition, null, true); }
  function reachableStaticCondition(condition, fixed = null, verdict = false) {
    const statement = condition.parent, names = new Map();
    let supported = true;
    (function collect(node) {
      if (!supported) return;
      node = unwrap(node);
      if (literalValue(node) !== STATIC) return;
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (!symbol) { supported = false; return; }
        if (!names.has(symbol)) {
          const domain = fixed?.get(symbol) ?? staticDomain(node, statement);
          if (!domain) { supported = false; return; }
          names.set(symbol, domain);
        }
        return;
      }
      if (ts.isBinaryExpression(node) && ![ts.SyntaxKind.EqualsToken, ts.SyntaxKind.CommaToken].includes(node.operatorToken.kind) &&
          !(node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)) {
        collect(node.left); collect(node.right); return;
      }
      if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) { collect(node.operand); return; }
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) { collect(node.expression); return; }
      if (ts.isTypeOfExpression(node)) { collect(node.expression); return; }
      if (ts.isArrayLiteralExpression(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) {
        node.elements.forEach(item => { if (ts.isSpreadElement(item)) supported = false; else collect(item); }); return;
      }
      if (ts.isCallExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(unwrap(node.expression)) &&
          !unwrap(node.expression).questionDotToken && STATIC_CALLS.has(unwrap(node.expression).name.text) &&
          node.arguments.length === 1 && !ts.isSpreadElement(node.arguments[0])) {
        collect(unwrap(node.expression).expression); collect(node.arguments[0]); return;
      }
      supported = false;
    })(condition);
    if (!supported || !names.size) return verdict ? 'unknown' : false;
    // Identifiers bound by one loop take their values from the same iteration.
    const groups = new Map();
    for (const [symbol, domain] of names) {
      if (!groups.has(domain.group)) groups.set(domain.group, { size: domain.values.length, symbols: [] });
      const group = groups.get(domain.group);
      if (group.size !== domain.values.length) return verdict ? 'unknown' : false;
      group.symbols.push(symbol);
    }
    const order = [...groups.values()];
    if (order.reduce((total, group) => total * group.size, 1) > 256) return verdict ? 'unknown' : false;
    function evaluate(node, values) {
      const value = evaluateInner(node, values);
      if (value === OPAQUE) throw new Error('opaque static value');
      return value;
    }
    function evaluateInner(node, values) {
      node = unwrap(node);
      const literal = literalValue(node);
      if (literal !== STATIC) return literal;
      if (ts.isIdentifier(node)) return values.get(checker.getSymbolAtLocation(node));
      if (ts.isArrayLiteralExpression(node)) return node.elements.map(item => evaluate(item, values));
      if (ts.isCallExpression(node)) {
        const access = unwrap(node.expression), receiver = evaluate(access.expression, values), argument = evaluate(node.arguments[0], values);
        const name = access.name.text;
        if (typeof receiver === 'string' && typeof argument === 'string') return receiver[name](argument);
        if (Array.isArray(receiver) && name === 'includes' && primitive(argument) && receiver.every(primitive)) return receiver.includes(argument);
        throw new Error('unsupported static call');
      }
      if (ts.isPropertyAccessExpression(node)) {
        const row = evaluate(node.expression, values);
        if (row === null || typeof row !== 'object') throw new Error('static property of a non-row');
        return Object.hasOwn(row, node.name.text) ? row[node.name.text] : undefined;
      }
      if (ts.isPrefixUnaryExpression(node)) return !evaluate(node.operand, values);
      if (ts.isTypeOfExpression(node)) return typeof evaluate(node.expression, values);
      const left = evaluate(node.left, values);
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.AmpersandAmpersandToken: return left && evaluate(node.right, values);
        case ts.SyntaxKind.BarBarToken: return left || evaluate(node.right, values);
        case ts.SyntaxKind.QuestionQuestionToken: return left ?? evaluate(node.right, values);
      }
      const right = evaluate(node.right, values);
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.EqualsEqualsEqualsToken: return left === right;
        case ts.SyntaxKind.ExclamationEqualsEqualsToken: return left !== right;
        case ts.SyntaxKind.EqualsEqualsToken: return left == right;
        case ts.SyntaxKind.ExclamationEqualsToken: return left != right;
        case ts.SyntaxKind.LessThanToken: return left < right;
        case ts.SyntaxKind.LessThanEqualsToken: return left <= right;
        case ts.SyntaxKind.GreaterThanToken: return left > right;
        case ts.SyntaxKind.GreaterThanEqualsToken: return left >= right;
        case ts.SyntaxKind.PlusToken: return left + right;
        case ts.SyntaxKind.MinusToken: return left - right;
        case ts.SyntaxKind.AsteriskToken: return left * right;
        case ts.SyntaxKind.PercentToken: return left % right;
      }
      throw new Error('unsupported static operator');
    }
    function some(index, values) {
      if (index === order.length) return Boolean(evaluate(condition, values));
      const group = order[index];
      for (let row = 0; row < group.size; row++) {
        const next = new Map(values);
        for (const symbol of group.symbols) next.set(symbol, names.get(symbol).values[row]);
        if (some(index + 1, next)) return true;
      }
      return false;
    }
    try {
      const reachable = some(0, new Map());
      return verdict ? (reachable ? 'reachable' : 'unreachable') : reachable;
    } catch { return verdict ? 'unknown' : false; }
  }
  // G: a gate on the `browserName`/`isMobile` fixtures or `testInfo.project.name`
  // of the test callback that holds it. Every statically parsed Playwright
  // config that runs this file (scope.projectsFor) must have a project in
  // which the condition is true, so the assertion runs in every run that
  // runs the test. Skip/fixme/fail/use calls anywhere in the file, an
  // extended or modified test, or any other read of testInfo keep the gate.
  function projectGate(condition) {
    if (typeof scope?.projectsFor !== 'function' || /\b(?:skip|fixme|fail|use|slow)\s*\(/.test(source.text)) return false;
    let fn = condition.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    const call = fn?.parent;
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !ts.isCallExpression(call) || call.questionDotToken ||
        call.arguments.at(-1) !== fn || !ts.isIdentifier(unwrap(call.expression))) return false;
    const registration = scope.expression(filename, unwrap(call.expression));
    if (!registration.complete || registration.kind !== 'playwright-test' || registration.extended) return false;
    const fixtures = fn.parameters[0]?.name, info = fn.parameters[1]?.name, bound = new Map();
    if (fixtures && ts.isObjectBindingPattern(fixtures)) for (const element of fixtures.elements) {
      const key = element.propertyName ?? element.name;
      if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name) || !ts.isIdentifier(key)) continue;
      if (['browserName', 'isMobile'].includes(key.text)) bound.set(checker.getSymbolAtLocation(element.name), key.text);
    }
    if (info && ts.isIdentifier(info) && !fn.parameters[1].initializer && !fn.parameters[1].dotDotDotToken) bound.set(checker.getSymbolAtLocation(info), 'testInfo');
    for (const symbol of bound.keys()) if (!symbol || isWritten(source, checker, symbol, { properties: true })) return false;
    let used = false, shaped = true;
    walk(condition, node => {
      if (!ts.isIdentifier(node)) return;
      const role = bound.get(checker.getSymbolAtLocation(node));
      if (!role) return;
      used = true;
      if (role !== 'testInfo') return;
      const project = node.parent, name = project?.parent;
      if (!(ts.isPropertyAccessExpression(project) && project.expression === node && project.name.text === 'project' && !project.questionDotToken &&
          ts.isPropertyAccessExpression(name) && name.expression === project && name.name.text === 'name' && !name.questionDotToken)) shaped = false;
    });
    if (!used || !shaped) return false;
    const runs = scope.projectsFor(filename);
    if (!runs) return false;
    return runs.every(projects => {
      const group = {}, fixed = new Map();
      for (const [symbol, role] of bound) fixed.set(symbol, { group, values: projects.map(project =>
        role === 'testInfo' ? { project: { name: project.name } } : project[role]) });
      return reachableStaticCondition(condition, fixed);
    });
  }
  // Review hint: a gate that reads only run configuration, never product
  // state: `process.env.*`, `process.platform`, the `browserName`, `isMobile`
  // or `viewport` fixtures, `testInfo.project.*` / `test.info().project.*`,
  // `page.viewportSize()`, `isCI`, and a never-written const or a parameter
  // holding one of these, combined only with literals, operators and pure
  // string/array helpers. G above drops the gate outright when every
  // project that runs the file takes the assertion branch; this keeps the
  // rest listed at P2: which configurations CI runs is a review question.
  const CONFIG_FIXTURES = new Set(['browserName', 'isMobile', 'viewport']);
  const CONFIG_NAMES = new Set(['browserName', 'isMobile', 'isCI', 'projectName']);
  const PURE_METHODS = new Set(['includes', 'startsWith', 'endsWith', 'toLowerCase', 'toUpperCase', 'trim', 'match', 'test', 'split', 'some', 'every']);
  const PURE_FUNCTIONS = new Set(['Boolean', 'Number', 'String', 'parseInt', 'parseFloat']);
  function configurationCondition(condition) {
    let read = false;
    function config(node, depth) {
      node = unwrap(node);
      if (depth > 8) return false;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node) ||
          ts.isRegularExpressionLiteral(node) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind) ||
          ts.isIdentifier(node) && node.text === 'undefined' && !checker.getSymbolAtLocation(node)?.declarations?.length) return true;
      if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => config(span.expression, depth + 1));
      if (ts.isArrayLiteralExpression(node)) return node.elements.every(item => !ts.isSpreadElement(item) && config(item, depth + 1));
      if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return config(node.operand, depth + 1);
      if (ts.isTypeOfExpression(node)) return config(node.expression, depth + 1);
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator === ts.SyntaxKind.EqualsToken || operator === ts.SyntaxKind.CommaToken ||
            operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) return false;
        return config(node.left, depth + 1) && config(node.right, depth + 1);
      }
      if (ts.isConditionalExpression(node)) return config(node.condition, depth + 1) && config(node.whenTrue, depth + 1) && config(node.whenFalse, depth + 1);
      // process.env.X, process.env['X'], process.platform
      const root = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? unwrap(node.expression) : null;
      if (root && ts.isIdentifier(root) && root.text === 'process' && !checker.getSymbolAtLocation(root)?.declarations?.some(item => item.getSourceFile() === source)) {
        if (ts.isPropertyAccessExpression(node) && node.name.text === 'platform') return read = true;
        return false;
      }
      if (root && ts.isPropertyAccessExpression(root) && root.name.text === 'env' && ts.isIdentifier(unwrap(root.expression)) &&
          unwrap(root.expression).text === 'process' && !checker.getSymbolAtLocation(unwrap(root.expression))?.declarations?.some(item => item.getSourceFile() === source)) {
        if (ts.isElementAccessExpression(node) && !config(node.argumentExpression, depth + 1)) return false;
        return read = true;
      }
      // <testInfo>.project.<...> and test.info().project.<...>
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'project') {
        const owner = unwrap(node.expression);
        const info = ts.isCallExpression(owner) && !owner.arguments.length && dot(owner.expression)?.name === 'info' ||
          ts.isIdentifier(owner) && checker.getSymbolAtLocation(owner)?.declarations?.some(item => ts.isParameter(item) && ts.isIdentifier(item.name) &&
            ['testInfo', 'info', 'workerInfo'].includes(item.name.text));
        if (info) return read = true;
      }
      // <page>.viewportSize()
      if (ts.isCallExpression(node) && !node.arguments.length && dot(node.expression)?.name === 'viewportSize') return read = true;
      if (ts.isPropertyAccessExpression(node)) {
        // A member of a configuration value (`viewport.width`, `project.name.length`).
        return config(node.expression, depth + 1) && read;
      }
      if (ts.isCallExpression(node)) {
        if (node.arguments.some(argument => ts.isSpreadElement(argument) || !config(argument, depth + 1))) return false;
        const callee = unwrap(node.expression);
        if (ts.isIdentifier(callee)) return PURE_FUNCTIONS.has(callee.text) && !checker.getSymbolAtLocation(callee)?.declarations?.some(item => item.getSourceFile() === source);
        const access = ts.isPropertyAccessExpression(callee) ? callee : null;
        return Boolean(access && PURE_METHODS.has(access.name.text) && config(access.expression, depth + 1));
      }
      if (!ts.isIdentifier(node)) return false;
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || isWritten(source, checker, symbol, { properties: true })) return false;
      if (ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent) && ts.isParameter(declaration.parent.parent) &&
          !declaration.dotDotDotToken && !declaration.initializer) {
        const key = declaration.propertyName ?? declaration.name;
        return ts.isIdentifier(key) && CONFIG_FIXTURES.has(key.text) && (read = true);
      }
      if (ts.isParameter(declaration) && ts.isIdentifier(declaration.name) && !declaration.initializer && !declaration.dotDotDotToken)
        return CONFIG_NAMES.has(declaration.name.text) && (read = true);
      if (ts.isImportSpecifier(declaration)) return (declaration.propertyName ?? declaration.name).text === 'isCI' && (read = true);
      return Boolean(ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer &&
        declaration.parent.flags & ts.NodeFlags.Const && config(declaration.initializer, depth + 1));
    }
    return config(condition, 0) && read;
  }
  // A hook can attach an artifact without asserting on its contents.
  // Require the hook's own TestInfo and a single use. In particular, a
  // callback or helper that builds the attachment may itself assert.
  function attachmentOnly(branch) {
    if (!ts.isBlock(branch) || branch.statements.length !== 1) return false;
    const statement = branch.statements[0];
    if (!ts.isExpressionStatement(statement) || !ts.isAwaitExpression(statement.expression)) return false;
    const call = statement.expression.expression;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 2 ||
        !ts.isStringLiteral(call.arguments[0]) || !ts.isObjectLiteralExpression(call.arguments[1])) return false;
    const method = dot(call.expression);
    if (method?.name !== 'attach' || !ts.isIdentifier(method.object)) return false;
    const fields = new Set();
    for (const item of call.arguments[1].properties) {
      if (!ts.isPropertyAssignment(item) || !ts.isIdentifier(item.name) ||
          !['path', 'body', 'contentType'].includes(item.name.text) || fields.has(item.name.text) ||
          !(ts.isIdentifier(item.initializer) || ts.isStringLiteral(item.initializer))) return false;
      fields.add(item.name.text);
    }
    if (fields.has('path') === fields.has('body')) return false;
    const fn = branch.parent.parent?.parent;
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.asteriskToken ||
        fn.parameters.length !== 2 || fn.body !== branch.parent.parent) return false;
    const info = fn.parameters[1], registration = fn.parent;
    if (!ts.isIdentifier(info.name) || info.initializer || info.dotDotDotToken ||
        !ts.isCallExpression(registration) || registration.questionDotToken ||
        registration.arguments.length !== 1 || registration.arguments[0] !== fn) return false;
    const hook = dot(registration.expression);
    if (!hook || !['beforeEach', 'afterEach'].includes(hook.name) || !ts.isIdentifier(hook.object)) return false;
    const binding = checker.getSymbolAtLocation(hook.object);
    if (!binding || binding.declarations?.length !== 1 || !ts.isImportSpecifier(binding.declarations[0]) ||
        binding.declarations[0].isTypeOnly || binding.declarations[0].parent.parent.isTypeOnly) return false;
    const test = scope.expression(filename, hook.object);
    if (!test.complete || test.extended || test.kind !== 'playwright-test' ||
        isWritten(source, checker, binding, { properties: true })) return false;
    const symbol = checker.getSymbolAtLocation(info.name);
    if (!symbol || symbol.declarations?.length !== 1 || symbol !== checker.getSymbolAtLocation(method.object)) return false;
    let isolated = true;
    walk(fn, node => {
      if (!ts.isIdentifier(node) || node === info.name || node === method.object) return;
      if (node.text === info.name.text || node.text === 'arguments' || node.text === 'eval') isolated = false;
    });
    return isolated;
  }
  const { appendOnly } = failureCollector(receivers);
  // An awaited pass-through followed by a bare return has no assertion
  // on this path. Do not generalize this to other Route methods, custom
  // arguments or a Route that could escape to another function.
  function routePassThrough(branch) {
    if (!ts.isBlock(branch) || branch.statements.length !== 2) return false;
    const [line, exit] = branch.statements;
    if (!ts.isReturnStatement(exit) || exit.expression || !ts.isExpressionStatement(line) ||
        !ts.isAwaitExpression(line.expression)) return false;
    const call = line.expression.expression;
    if (!ts.isCallExpression(call) || call.questionDotToken ||
        !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken) return false;
    const route = call.expression.expression;
    if (!ts.isIdentifier(route) || !routeParameter(route)) return false;
    const symbol = checker.getSymbolAtLocation(route), param = symbol.declarations[0];
    const handler = param.parent;
    if (param.initializer) return false;
    if (call.expression.name.text === 'fulfill') {
      const options = call.arguments[0];
      if (call.arguments.length !== 1 || !ts.isObjectLiteralExpression(options) ||
          options.properties.length !== 1) return false;
      const prop = options.properties[0];
      if (!ts.isShorthandPropertyAssignment(prop) || prop.objectAssignmentInitializer || prop.name.text !== 'response')
        return false;
      const binding = checker.getShorthandAssignmentValueSymbol(prop);
      const response = binding?.declarations?.length === 1 && binding.declarations[0];
      if (!response || !ts.isVariableDeclaration(response) ||
          !(response.parent.flags & ts.NodeFlags.Const) || !response.initializer || !ts.isAwaitExpression(response.initializer) ||
          response.parent.parent.parent !== handler.body || response.end >= branch.pos) return false;
      const fetch = response.initializer.expression;
      if (!ts.isCallExpression(fetch) || fetch.questionDotToken || fetch.arguments.length ||
          !ts.isPropertyAccessExpression(fetch.expression) || fetch.expression.questionDotToken ||
          fetch.expression.name.text !== 'fetch' || checker.getSymbolAtLocation(fetch.expression.expression) !== symbol)
        return false;
    } else if (call.expression.name.text !== 'continue' || call.arguments.length !== 0) return false;
    let safe = true;
    walk(handler, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === param.name) return;
      const access = ref.parent;
      if (ref.text === 'arguments' || ref.text === 'eval' ||
          ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
          !['request','fetch','fallback','abort','continue','fulfill'].includes(access.name.text) ||
          !ts.isCallExpression(access.parent) || access.parent.expression !== access || access.parent.questionDotToken)
        safe = false;
    });
    return safe;
  }
  // Subtraction already produces a numeric value (or throws). Only
  // classify the surrounding native call, never its arguments or siblings.
  let mathIsolated;
  function absoluteDifference(call) {
    const access = call.expression;
    if (!ts.isPropertyAccessExpression(access) || access.questionDotToken || call.questionDotToken ||
        !ts.isIdentifier(access.expression) || access.expression.text !== 'Math' ||
        access.name.text !== 'abs' || call.arguments.length !== 1 || call.typeArguments) return false;
    const delta = call.arguments[0];
    if (!ts.isBinaryExpression(delta) || delta.operatorToken.kind !== ts.SyntaxKind.MinusToken) return false;
    if (mathIsolated !== undefined) return mathIsolated;
    let safe = true;
    walk(source, item => {
      if (!safe) return;
      if (ts.isWithStatement(item) || ts.isElementAccessExpression(item) ||
          ts.isIdentifier(item) && ['eval', 'Function', 'globalThis', 'global', 'self', 'prototype',
            '__proto__', 'getPrototypeOf', 'setPrototypeOf'].includes(item.text)) { safe = false; return; }
      if (!ts.isIdentifier(item)) return;
      if (item.text === 'window') {
        // A direct read of an unrelated named property is not a global
        // namespace alias. Reject window.Math, destructuring and escapes.
        let ref = item;
        while (ts.isAsExpression(ref.parent) || ts.isParenthesizedExpression(ref.parent)) ref = ref.parent;
        safe = ts.isPropertyAccessExpression(ref.parent) && ref.parent.expression === ref &&
          !['Math', 'globalThis', 'window', 'self'].includes(ref.parent.name.text);
        return;
      }
      if (item.text !== 'Math') return;
      const prop = item.parent;
      safe = !checker.getSymbolAtLocation(item) && ts.isPropertyAccessExpression(prop) &&
        prop.expression === item && !prop.questionDotToken &&
        (['E', 'LN2', 'LN10', 'LOG2E', 'LOG10E', 'PI', 'SQRT1_2', 'SQRT2'].includes(prop.name.text) &&
          ts.isPrefixUnaryExpression(prop.parent) &&
          [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(prop.parent.operator) ||
         prop.name.text === 'abs' && ts.isCallExpression(prop.parent) &&
          prop.parent.expression === prop && !prop.parent.questionDotToken);
    });
    mathIsolated = safe;
    return safe;
  }
  // A clean helper verdict alone does not prove that an awaited gate is
  // action-only. Check the entire statement sequence and all its callers.
  const interactions = new Map();
  function interactionCall(call) {
    if (call.questionDotToken || call.typeArguments || !ts.isIdentifier(call.expression) ||
        !ts.isAwaitExpression(call.parent) || !ts.isExpressionStatement(call.parent.parent)) return false;
    const declarations = checker.getSymbolAtLocation(call.expression)?.declarations;
    const decl = declarations?.length === 1 && declarations[0];
    const fn = decl && ts.isVariableDeclaration(decl) ? decl.initializer : decl;
    if (!fn || !gateHelper(fn) || !ts.isBlock(fn.body) ||
        !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
        !receivers.helperCalls(fn)?.includes(call)) return false;
    if (!interactions.has(fn)) interactions.set(fn, interactionSequence(fn));
    return interactions.get(fn);
  }
  function interactionSequence(fn) {
    const inputs = new Map();
    for (const param of fn.parameters) {
      if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken || param.questionToken) return false;
      const symbol = checker.getSymbolAtLocation(param.name);
      if (symbol?.declarations?.length !== 1) return false;
      inputs.set(symbol, fn.parameters.indexOf(param));
    }
    const sites = receivers.helperCalls(fn);
    if (sites.some(site => site.arguments.length !== inputs.size || site.arguments.some(ts.isSpreadElement))) return false;
    function receiver(ref, kind) {
      if (!ts.isIdentifier(ref)) return false;
      const index = inputs.get(checker.getSymbolAtLocation(ref));
      return index !== undefined && quietKind(ref) === kind &&
        sites.every(site => quietKind(site.arguments[index]) === kind);
    }
    const pending = new Set();
    let acted = false;
    for (const line of fn.body.statements) {
      if (ts.isVariableStatement(line)) {
        const list = line.declarationList;
        if ((list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const || list.declarations.length !== 1) return false;
        const {name, initializer: wait} = list.declarations[0];
        if (!ts.isIdentifier(name) || !wait || !ts.isCallExpression(wait) || wait.questionDotToken || wait.typeArguments ||
            !ts.isPropertyAccessExpression(wait.expression) || wait.expression.questionDotToken ||
            wait.expression.name.text !== 'waitForResponse' || !receiver(wait.expression.expression, 'page')) return false;
        const [filter, options] = wait.arguments;
        if (!filter || !ts.isArrowFunction(filter) || filter.parameters.length !== 1 || filter.modifiers?.length ||
            wait.arguments.length > 2) return false;
        if (options) {
          if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false;
          const prop = options.properties[0];
          if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || prop.name.text !== 'timeout' ||
              !ts.isNumericLiteral(prop.initializer)) return false;
        }
        const symbol = checker.getSymbolAtLocation(filter.parameters[0].name);
        const binding = checker.getSymbolAtLocation(name);
        if (!symbol || !responseFilter(filter.body, symbol) || binding?.declarations?.length !== 1) return false;
        pending.add(binding);
        continue;
      }
      if (!ts.isExpressionStatement(line) || !ts.isAwaitExpression(line.expression)) return false;
      const op = line.expression.expression;
      if (ts.isIdentifier(op) && pending.delete(checker.getSymbolAtLocation(op))) continue;
      if (!ts.isCallExpression(op) || op.questionDotToken || op.typeArguments || op.arguments.length ||
          !ts.isPropertyAccessExpression(op.expression) || op.expression.questionDotToken ||
          !['click','focus','blur','check','uncheck','hover','dblclick','tap'].includes(op.expression.name.text) ||
          !receiver(op.expression.expression, 'locator')) return false;
      acted = true;
    }
    return acted && !pending.size;
  }
  function proveActionOnly(branch) {
    if (routePassThrough(branch)) return true;
    let proven = true, checkedBuiltin = false, unknownConstruction = false;
    let difference = false, returns = false;
    walk(branch, node => {
      if (!proven) return;
      if (ts.isReturnStatement(node)) returns = true;
      if (ts.isNewExpression(node) && !receivers.ambientError(node.expression) ||
          ts.isTaggedTemplateExpression(node)) unknownConstruction = true;
      if (!ts.isCallExpression(node)) return;
      if (interactionCall(node)) { checkedBuiltin = true; return; }
      if (absoluteDifference(node)) { difference = true; return; }
      if (receivers.responseMessageRead(node)) { checkedBuiltin = true; return; }
      let root = unwrap(node.expression);
      while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root) || ts.isElementAccessExpression(root))
        root = unwrap(ts.isCallExpression(root) ? root.expression : root.expression);
      if (ts.isIdentifier(root) && root.text === 'console' && !checker.getSymbolAtLocation(root)) return;
      if (!ts.isIdentifier(root) || ts.isIdentifier(unwrap(node.expression))) { proven = false; return; }
      const value = receivers.expression(root);
      if (!value.complete || !['page', 'locator'].includes(value.kind)) proven = false;
    });
    if (!proven || ((checkedBuiltin || difference) && unknownConstruction)) return false;
    if (difference && returns) {
      // A successful tolerance check may return before a later assertion.
      // Only accept a fail-closed helper with no apparent assertion to skip.
      let fn = branch.parent;
      while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
      if (!fn?.body || !ts.isBlock(fn.body) || !fn.body.statements.length ||
          !ts.isThrowStatement(fn.body.statements.at(-1))) return false;
      // Only this branch may return successfully. Reject alternate exits
      // and assertion references without reclassifying unrelated receivers.
      walk(fn.body, node => {
        if (ts.isTryStatement(node) || ts.isReturnStatement(node) &&
            (node.expression || node.pos < branch.pos || node.end > branch.end) ||
            ts.isIdentifier(node) && ['expect', 'assert', 'assertion', 'should'].includes(node.text))
          proven = false;
      });
    }
    return proven;
  }
  // A direct skip with a literal true condition ends the current test as
  // skipped. On the other path the test continues normally. Neither path
  // can pass by returning early, irrespective of the condition's receiver.
  // Keep this separate from #3 catch recovery and #11c skip review.
  const runnerUses = new Map();
  function directRunner(symbol) {
    if (runnerUses.has(symbol)) return runnerUses.get(symbol);
    const spec = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly ||
        (spec.propertyName ?? spec.name).text !== 'test' ||
        spec.parent.parent.parent.moduleSpecifier.text !== '@playwright/test' ||
        isWritten(source, checker, symbol, { properties: true })) return false;
    let safe = true;
    walk(source, item => {
      if (!safe || item === spec.name) return;
      if (ts.isExportSpecifier(item) && (item.propertyName ?? item.name).text === spec.name.text ||
          ts.isImportDeclaration(item) && item.importClause?.name &&
          ['@playwright/test', 'playwright/test', 'playwright'].includes(item.moduleSpecifier.text) ||
          ts.isWithStatement(item) || ts.isCallExpression(item) && item.expression.kind === ts.SyntaxKind.ImportKeyword ||
          ts.isNamespaceImport(item) || ts.isImportEqualsDeclaration(item)) { safe = false; return; }
      if (!ts.isIdentifier(item)) return;
      const use = item.parent;
      if (['eval', 'require'].includes(item.text) || ts.isShorthandPropertyAssignment(use) &&
          checker.getShorthandAssignmentValueSymbol(use) === symbol) { safe = false; return; }
      if (ts.isImportSpecifier(use) && use !== spec && ['test', 'default'].includes((use.propertyName ?? use.name).text)) {
        safe = false; return;
      }
      if (checker.getSymbolAtLocation(item) !== symbol) return;
      let callee = item;
      if (ts.isPropertyAccessExpression(use) && use.expression === item && !use.questionDotToken &&
          ['describe','beforeEach','afterEach','beforeAll','afterAll','info','skip','fixme'].includes(use.name.text)) {
        callee = use;
        if (use.name.text === 'describe' && ts.isPropertyAccessExpression(use.parent) &&
            !use.parent.questionDotToken && use.parent.name.text === 'configure') callee = use.parent;
      }
      const call = callee.parent;
      if (!ts.isCallExpression(call) || call.expression !== callee || call.questionDotToken) safe = false;
    });
    runnerUses.set(symbol, safe);
    return safe;
  }
  function skipsCurrentTest(statement) {
    const branch = statement.thenStatement;
    if (statement.elseStatement || !ts.isBlock(branch) || branch.statements.length !== 2) return false;
    const [first, exit] = branch.statements;
    if (!ts.isReturnStatement(exit) || exit.expression || !ts.isExpressionStatement(first)) return false;
    const call = first.expression;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 2 ||
        call.arguments[0].kind !== ts.SyntaxKind.TrueKeyword || !ts.isStringLiteralLike(call.arguments[1]) ||
        !call.arguments[1].text.trim() || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || !['skip', 'fixme'].includes(call.expression.name.text)) return false;
    const runner = call.expression.expression, fn = statement.parent.parent;
    if (!ts.isIdentifier(runner) || !fn || !ts.isArrowFunction(fn) || fn.body !== statement.parent ||
        !ts.isCallExpression(fn.parent) || fn.parent.questionDotToken || fn.parent.arguments.length !== 2 ||
        fn.parent.arguments[1] !== fn || !ts.isStringLiteralLike(fn.parent.arguments[0]) ||
        !ts.isIdentifier(fn.parent.expression)) return false;
    const symbol = checker.getSymbolAtLocation(runner);
    return !!symbol && checker.getSymbolAtLocation(fn.parent.expression) === symbol &&
      testRoot(runner) && testRoot(fn.parent.expression) && directRunner(symbol);
  }
  function booleanCondition(statement, pending) {
    function visit(node) {
      if (ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node)) {
        const access = dot(node.expression);
        if (access && BOOLEAN_READS.has(access.name)) {
          const receiver = kind(access.object);
          if (receiver === 'page-type' || receiver === 'locator-type' || receiver === 'unknown') {
            diagnostic(node, '#5a boolean condition requires runtime Page/Locator provenance');
          } else if (['page', 'locator'].includes(receiver) && !node.questionDotToken) {
            const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
            const ifLine = source.getLineAndCharacterOfPosition(statement.getStart(source)).line;
            if (access.name === 'isVisible' && line === ifLine) pending.push([statement, 'inline-visibility-condition']);
            // Legacy boolean-if reports the standalone awaited read line, not the if line.
            const parent = node.parent;
            if (ts.isAwaitExpression(parent) && unwrap(statement.expression) === parent && line > ifLine) {
              const start = source.getPositionOfLineAndCharacter(line, 0);
              const end = source.text.indexOf('\n', start);
              const text = source.text.slice(start, end < 0 ? source.text.length : end);
              const expression = source.text.slice(parent.getStart(source), parent.end);
              if (text.trim().replace(/;?\s*(?:\/\/.*)?$/, '').trim() === expression.trim())
                pending.push([parent, 'multiline-boolean-condition']);
            }
          }
        }
      }
      if (ts.isIdentifier(node)) {
        const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
        if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer &&
            ts.isAwaitExpression(unwrap(declaration.initializer)))
          diagnostic(node, AWAITED_CONDITION);
      }
      ts.forEachChild(node, visit);
    }
    visit(statement.expression);
  }
  // Preserve the exact unbound assert.ok source anchor inside an official
  // test. Its spelling does not establish an assertion implementation; the
  // diagnostic from assertionIn remains authoritative about that uncertainty.
  function unboundAssertCandidate(statement) {
    const callback = statement.parent?.parent, testCall = callback?.parent;
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
        callback.asteriskToken || callback.body !== statement.parent ||
        !ts.isCallExpression(testCall) || testCall.questionDotToken || testCall.arguments.length !== 2 ||
        testCall.arguments[1] !== callback || statement.elseStatement ||
        !ts.isBlock(statement.thenStatement) || statement.thenStatement.statements.length !== 1) return;
    const testProof = scope.expression(filename, testCall.expression);
    if (!testProof.complete || testProof.kind !== 'playwright-test') return;
    const condition = dot(statement.expression);
    if (!condition || !ts.isIdentifier(unwrap(condition.object))) return;
    const line = statement.thenStatement.statements[0];
    if (!ts.isExpressionStatement(line)) return;
    const call = unwrap(line.expression), method = ts.isCallExpression(call) && dot(call.expression);
    if (!method || method.name !== 'ok' || call.questionDotToken || call.typeArguments?.length ||
        call.arguments.length !== 1 || !ts.isIdentifier(unwrap(method.object)) || unwrap(method.object).text !== 'assert' ||
        checker.getSymbolAtLocation(unwrap(method.object))) return;
    const argument = dot(call.arguments[0]);
    if (!argument || !ts.isIdentifier(unwrap(argument.object))) return;
    // No source-visible imported/local implementation, alias, mutation or
    // ambient-object override may borrow the unbound assertion spelling.
    let conflicting = false;
    walk(source, node => {
      if (node === unwrap(method.object)) return;
      if ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && node.text === 'assert') conflicting = true;
    });
    if (conflicting) return;
    record(statement, 'unresolved-assert-ok');
    findings.at(-1).evidence = { kind: 'unresolved-assert-ok',
      requirements: ['verify-runtime-assertion-binding', 'verify-branch-reachability', 'verify-required-test-outcome'] };
  }
  // pattern-reference #5a mechanical confirmation. The one promoted shape: an
  // else-less if directly in a proven Playwright test(...) callback body, whose
  // then-branch holds every assertion of that test as a direct, unaliased
  // expect(...), gated by a non-waiting state or count read on a proven
  // Page/Locator (inline, or through one same-function const/let). Anything the
  // scanner cannot prove, such as a helper that may assert, an assertion in a
  // nested function, an aliased or wrapped expect, or an unresolved receiver,
  // leaves the finding a candidate.
  const GATE_READS = new Set([...BOOLEAN_READS, 'count']);
  function chainRoot(node) {
    let root = unwrap(node);
    while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root) || ts.isElementAccessExpression(root)) root = unwrap(root.expression);
    return root;
  }
  function pageRooted(call) {
    if (call.questionDotToken || ts.isIdentifier(unwrap(call.expression))) return false;
    const root = chainRoot(call.expression);
    if (ts.isIdentifier(root) && root.text === 'console' && !checker.getSymbolAtLocation(root)) return true;
    if (ts.isIdentifier(root) && ['page', 'locator'].includes(quietKind(root))) return true;
    // A page-object read that runs no user code and yields a Page/Locator.
    for (let node = unwrap(call.expression); ts.isPropertyAccessExpression(node) || ts.isCallExpression(node) ||
        ts.isElementAccessExpression(node); node = unwrap(node.expression)) {
      if (ts.isPropertyAccessExpression(node) && receivers.quietPageObjectRead(node) && ['page', 'locator'].includes(quietKind(node))) return true;
    }
    return false;
  }
  function directExpect(call) {
    const root = chainRoot(call.expression);
    if (!ts.isIdentifier(root) || root.text !== 'expect' || quietKind(root) !== 'expect') return false;
    const declarations = checker.getSymbolAtLocation(root)?.declarations ?? [];
    if (declarations.length !== 1 || !ts.isImportSpecifier(declarations[0]) || declarations[0].isTypeOnly ||
        (declarations[0].propertyName ?? declarations[0].name).text !== 'expect') return false;
    // The chain must start with expect(...) itself, not expect.soft/poll/configure.
    let node = call;
    for (;;) {
      if (ts.isCallExpression(node)) {
        if (node.questionDotToken) return false;
        if (unwrap(node.expression) === root) return true;
      } else if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
      node = unwrap(node.expression);
    }
  }
  const falseCallback = fn => ts.isArrowFunction(fn) && !fn.parameters.length && !fn.asteriskToken &&
    unwrap(fn.body).kind === ts.SyntaxKind.FalseKeyword;
  // Every call is a proven Page/Locator call (or console); assertions only as
  // allowed; no function other than a `.catch(() => false)` callback; no throw.
  function provenStatements(root, { assertions, catchFalse }) {
    let proven = true, asserted = false;
    walk(root, node => {
      if (!proven) return;
      if (ts.isThrowStatement(node) || ts.isTaggedTemplateExpression(node) ||
          ts.isNewExpression(node) && !receivers.quietConstruction(node)) { proven = false; return; }
      if (ts.isFunctionLike(node)) {
        const call = node.parent;
        if (!(catchFalse && falseCallback(node) && ts.isCallExpression(call) && call.arguments.length === 1 &&
            call.arguments[0] === node && dot(call.expression)?.name === 'catch')) proven = false;
        return;
      }
      if (!ts.isCallExpression(node)) return;
      if (assertions && directExpect(node)) { asserted = true; return; }
      if (!pageRooted(node)) proven = false;
    });
    return proven && (!assertions || asserted);
  }
  function gateRead(condition) {
    let read = false;
    walk(condition, node => {
      if (read || !ts.isCallExpression(node) || node.questionDotToken) return;
      const access = dot(node.expression);
      if (access && GATE_READS.has(access.name) && !node.arguments.length && ['page', 'locator'].includes(quietKind(access.object))) read = true;
    });
    return read && provenStatements(condition, { assertions: false, catchFalse: true });
  }
  // A gate is bypassable only if it can be false. Confirm just the shapes
  // whose falsity is certain to be reachable: a boolean state read or its
  // negation, and a Locator count compared with a numeric literal in a way
  // some count fails. `count() >= 0`, `read || true` and any other compound
  // condition stay review candidates.
  function fallibleCondition(condition) {
    let node = unwrap(condition);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) node = unwrap(node.operand);
    const read = value => {
      value = unwrap(value);
      if (!ts.isAwaitExpression(value)) return null;
      let call = unwrap(value.expression);
      // `read().catch(() => <literal>)`: the read itself can still be false.
      const handler = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression)?.name === 'catch' &&
        call.arguments.length === 1 && unwrap(call.arguments[0]);
      if (handler && ts.isArrowFunction(handler) && !handler.parameters.length && !ts.isBlock(handler.body) &&
          [ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.NumericLiteral].includes(unwrap(handler.body).kind))
        call = unwrap(dot(call.expression).object);
      const access = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
      return access && GATE_READS.has(access.name) && !call.arguments.length && ['page', 'locator'].includes(quietKind(access.object)) ? access.name : null;
    };
    // A bare read is false for a hidden element or a zero count.
    if (read(node)) return true;
    if (!ts.isBinaryExpression(node)) return false;
    const number = value => {
      value = unwrap(value);
      if (ts.isNumericLiteral(value)) return Number(value.text);
      if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(unwrap(value.operand)))
        return -Number(unwrap(value.operand).text);
      return null;
    };
    const K = ts.SyntaxKind;
    let operator = node.operatorToken.kind, bound;
    if (read(node.left) === 'count' && (bound = number(node.right)) !== null) { /* count <op> n */ }
    else if (read(node.right) === 'count' && (bound = number(node.left)) !== null) {
      // n <op> count, rewritten as count <op'> n
      operator = { [K.LessThanToken]: K.GreaterThanToken, [K.LessThanEqualsToken]: K.GreaterThanEqualsToken,
        [K.GreaterThanToken]: K.LessThanToken, [K.GreaterThanEqualsToken]: K.LessThanEqualsToken }[operator] ?? operator;
    } else return false;
    // Some nonnegative integer count makes the comparison false.
    const holds = count => ({ [K.GreaterThanToken]: count > bound, [K.GreaterThanEqualsToken]: count >= bound,
      [K.LessThanToken]: count < bound, [K.LessThanEqualsToken]: count <= bound, [K.EqualsEqualsEqualsToken]: count === bound,
      [K.EqualsEqualsToken]: count == bound, [K.ExclamationEqualsEqualsToken]: count !== bound, [K.ExclamationEqualsToken]: count != bound })[operator];
    if (holds(0) === undefined) return false;
    // Counts are unbounded above, so only small counts and the bound itself matter.
    const probes = [0, 1, 2];
    if (Number.isInteger(bound) && bound >= 0) probes.push(bound, bound + 1);
    if (Number.isFinite(bound)) probes.push(Math.max(0, Math.ceil(bound) + 1), Math.max(0, Math.floor(bound)));
    probes.push(Number.MAX_SAFE_INTEGER);
    return probes.some(count => !holds(count));
  }
  function confirmedGate(statement) {
    if (statement.elseStatement) return false;
    const body = statement.parent, callback = body?.parent, call = callback?.parent;
    if (!body || !ts.isBlock(body) || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
        callback.body !== body || callback.asteriskToken || !ts.isCallExpression(call) || call.questionDotToken ||
        call.arguments.length < 2 || call.arguments.at(-1) !== callback) return false;
    const callee = unwrap(call.expression);
    if (!ts.isIdentifier(callee) || !['test', 'it'].includes(callee.text) || !testRoot(callee)) return false;
    if (!provenStatements(statement.thenStatement, { assertions: true, catchFalse: false })) return false;
    let condition = unwrap(statement.expression), variable = null;
    if (ts.isIdentifier(condition)) {
      const symbol = checker.getSymbolAtLocation(condition);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      const list = declaration?.parent, holder = list?.parent;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !ts.isVariableDeclarationList(list) || list.declarations.length !== 1 || !(list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) ||
          !ts.isVariableStatement(holder) || holder.parent !== body || holder.end > statement.getStart(source) ||
          isWritten(source, checker, symbol, { properties: true })) return false;
      variable = holder; condition = declaration.initializer;
    }
    if (!gateRead(condition) || !fallibleCondition(condition)) return false;
    // Every other statement of the test runs only proven, assertion-free calls.
    return body.statements.every(item => item === statement || item === variable ||
      provenStatements(item, { assertions: false, catchFalse: false }));
  }
  // fp shape B: a helper gate on the helper's own parameters. The helper's
  // candidate moves to each proven test call passing a runtime argument.
  function gateContext(file, gateSource, gateChecker) {
    const kindOf = node => scope.expression(file, node);
    return { file, source: gateSource, checker: gateChecker,
      isExpect: node => { const value = kindOf(node); return value.complete && value.kind === 'playwright-expect'; },
      isTest: node => { const value = kindOf(node); return value.complete && value.kind === 'playwright-test'; } };
  }
  const localGates = gateContext(filename, source, checker);
  // The call runs inside a callback registered on a proven Playwright test
  // object (a test, step or hook), not in another helper.
  function testCall(call, context) {
    let fn = call.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return false;
    let holder = fn;
    while (ts.isParenthesizedExpression(holder.parent)) holder = holder.parent;
    const registration = holder.parent;
    if (!ts.isCallExpression(registration) || registration.arguments.at(-1) !== holder) return false;
    let root = unwrap(registration.expression);
    while (ts.isPropertyAccessExpression(root)) root = unwrap(root.expression);
    return ts.isIdentifier(root) && context.isTest(root);
  }
  // A static argument: omitted, literal data, or (in this file) an
  // identifier the existing literal-data rule gives a domain.
  function staticCallArgument(call, index, local) {
    if (staticArgument(call, index)) return true;
    const argument = local && call.arguments.length > index ? unwrap(call.arguments[index]) : null;
    return Boolean(argument && ts.isIdentifier(argument) && !call.arguments.slice(0, index + 1).some(ts.isSpreadElement) &&
      staticDomain(argument, call));
  }
  // Whether the helper-side candidate for this gate is withheld: every
  // same-file call site is visible, and each one passing a runtime value
  // runs in a proven test, where it becomes the candidate instead. A closed
  // helper whose calls all pass literal data keeps the literal-data rule.
  function suppressedGate(fn, statement, context, local) {
    const helper = gateHelper(fn), indices = helper && parameterGates(fn, context).get(statement);
    const sites = indices && helperCallSites(helper, context);
    if (!sites) return null;
    // An exported helper's decision must not depend on this file's literal
    // domains, so an importer reaches the same verdict from pinned source.
    const runtime = sites.calls.filter(call => [...indices].some(index =>
      sites.exported ? !staticArgument(call, index) : !staticCallArgument(call, index, local)));
    if (!sites.exported && !runtime.length) return null;
    if (runtime.some(call => !testCall(call, context))) return null;
    const collected = [];
    if (sites.exported && !importerCallsTraced(context.file, sites.names, indices, new Set(), collected)) return null;
    // An exported helper whose every visible call (here and in importers)
    // passes a falsy constant to a bare-parameter gate never runs the
    // branch; with no visible call at all the gate is an open question.
    // A named re-export hands calls to importers this list may not reach,
    // so only direct importers are counted here.
    if (sites.exported && local && !collected.reexported) {
      // A call that can never run (inside `if (false)`, say) is no coverage.
      const calls = [...sites.calls.map(call => ({ call, checker: context.checker, source: context.source })), ...collected]
        .filter(item => !unreachableCall(item.call));
      const key = gateKey(fn, unwrap(statement.expression), indices);
      if (key !== undefined && !calls.length) return 'no-callers';
      // Only when the gated branch is a check, not a setup step (a UI action
      // followed by its own confirmation), and the gated assertion is the one
      // check of that subject: no later assertion in the helper or after any
      // caller's call checks the same subject.
      const subjects = gatedSubjects(statement.thenStatement);
      if (key !== undefined && subjects && calls.every(item => falsyConstant(item, [...indices][0], key)) &&
          !checksAfter(statement, subjects, fn) && calls.every(item => !checksAfter(item.call, subjects))) return 'never';
    }
    return indices;
  }
  // Inside a branch whose condition is a literal that never selects it.
  function unreachableCall(call) {
    const constant = node => {
      node = unwrap(node);
      if ([ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind) || ts.isNumericLiteral(node) && Number(node.text) === 0) return false;
      if (node.kind === ts.SyntaxKind.TrueKeyword || ts.isNumericLiteral(node) && Number(node.text) !== 0) return true;
      return null;
    };
    for (let child = call, parent = call.parent; parent && !ts.isFunctionLike(parent); child = parent, parent = parent.parent) {
      if (ts.isIfStatement(parent)) {
        const value = constant(parent.expression);
        if (value === false && parent.thenStatement === child || value === true && parent.elseStatement === child) return true;
      }
      if (ts.isConditionalExpression(parent)) {
        const value = constant(parent.condition);
        if (value === false && parent.whenTrue === child || value === true && parent.whenFalse === child) return true;
      }
      if (ts.isBinaryExpression(parent) && parent.right === child) {
        const value = constant(parent.left);
        if (value === false && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
            value === true && parent.operatorToken.kind === ts.SyntaxKind.BarBarToken) return true;
      }
    }
    return false;
  }
  // The expect subjects (normalized text) the gated branch checks, or null
  // when the branch is a setup step: it performs any call other than an
  // expect assertion (an action whose result it then confirms).
  function gatedSubjects(branch) {
    const subjects = new Set();
    let setup = false;
    const statements = ts.isBlock(branch) ? branch.statements : [branch];
    for (const statement of statements) {
      let expression = ts.isExpressionStatement(statement) ? unwrap(statement.expression) : null;
      if (expression && ts.isAwaitExpression(expression)) expression = unwrap(expression.expression);
      const subject = expression && expectSubject(expression);
      if (subject) subjects.add(subject); else setup = true;
    }
    return setup || !subjects.size ? null : subjects;
  }
  function expectSubject(call) {
    if (!ts.isCallExpression(call)) return null;
    let base = member(unwrap(call.expression))?.object;
    while (base && member(unwrap(base)) && ['not', 'resolves', 'rejects', 'soft'].includes(member(unwrap(base)).name)) base = member(unwrap(base)).object;
    base = base && unwrap(base);
    if (!base || !ts.isCallExpression(base) || !base.arguments.length) return null;
    const callee = unwrap(base.expression);
    const root = ts.isIdentifier(callee) ? callee : member(callee)?.name === 'soft' ? unwrap(member(callee).object) : null;
    return root && root.text === 'expect' ? base.arguments[0].getText().replace(/\s+/g, '') : null;
  }
  // A later expect in the same function (after `node`) on one of `subjects`.
  function checksAfter(node, subjects, fn = null) {
    let scopeFn = node.parent;
    while (scopeFn && !ts.isFunctionLike(scopeFn)) scopeFn = scopeFn.parent;
    if (fn && scopeFn !== fn) return true;
    if (!scopeFn?.body || !ts.isBlock(scopeFn.body)) return false;
    let found = false;
    walk(scopeFn.body, item => {
      if (found || item.pos < node.end || !ts.isCallExpression(item)) return;
      const subject = expectSubject(item);
      if (subject && subjects.has(subject)) found = true;
    });
    return found;
  }
  // What a bare gate reads from its one parameter: null for the parameter
  // itself (`if (check)`), a property name for `if (options.check)` or a
  // destructured `{ check }` without a default; undefined for anything else.
  function gateKey(fn, condition, indices) {
    if ([...indices].length !== 1) return undefined;
    const parameter = fn.parameters[[...indices][0]];
    if (!parameter || parameter.dotDotDotToken || parameter.initializer) return undefined;
    if (ts.isIdentifier(parameter.name)) {
      if (ts.isIdentifier(condition) && condition.text === parameter.name.text) return null;
      if (ts.isPropertyAccessExpression(condition) && !condition.questionDotToken && ts.isIdentifier(unwrap(condition.expression)) &&
          unwrap(condition.expression).text === parameter.name.text) return condition.name.text;
      return undefined;
    }
    if (ts.isObjectBindingPattern(parameter.name) && ts.isIdentifier(condition)) {
      const element = parameter.name.elements.find(item => ts.isIdentifier(item.name) && item.name.text === condition.text);
      const name = element && (element.propertyName ?? element.name);
      if (!element || element.initializer || element.dotDotDotToken || !name || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) return undefined;
      return name.text;
    }
    return undefined;
  }
  // The argument is omitted, a falsy literal, or a never-written const bound
  // to one in the call's own file. With a key, the argument is an object
  // literal whose entry for the key is absent or such a value.
  function falsyConstant({ call, checker: callChecker, source: callSource }, index, key = null) {
    if (call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return false;
    if (key !== null) {
      const object = call.arguments.length > index && unwrap(call.arguments[index]);
      if (!object || !ts.isObjectLiteralExpression(object) || !object.properties.every(item =>
        (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)))) return false;
      const entries = object.properties.filter(item => item.name.text === key);
      if (!entries.length) return true;
      if (entries.length > 1 || !ts.isPropertyAssignment(entries[0])) return false;
      return falsyConstant({ call: { arguments: [entries[0].initializer] }, checker: callChecker, source: callSource }, 0);
    }
    if (call.arguments.length <= index) return true;
    const falsy = node => {
      node = unwrap(node);
      return [ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind) ||
        ts.isNumericLiteral(node) && Number(node.text) === 0 || (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === '' ||
        ts.isIdentifier(node) && node.text === 'undefined' && !callChecker.getSymbolAtLocation(node);
    };
    const argument = unwrap(call.arguments[index]);
    if (falsy(argument)) return true;
    if (!ts.isIdentifier(argument)) return false;
    const symbol = callChecker.getSymbolAtLocation(argument);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer &&
      declaration.parent.flags & ts.NodeFlags.Const && !isWritten(callSource, callChecker, symbol, { properties: true }) && falsy(declaration.initializer));
  }
  // Every pinned importer of an exported helper reaches it only through
  // calls the caller-side rule (parameterGateCall) sees: `name(...)` from a
  // named import or `ns.name(...)` from a namespace import, each in a proven
  // test or passing literal data for every gating parameter. Named re-exports
  // are followed to their importers. `export *`, a default import,
  // require()/import(), an alias or any use of the function as a value is
  // out of sight, so the candidate stays at the helper.
  function importerCallsTraced(target, names, indices, seen, collected = []) {
    if (seen.has(target) || seen.size >= 16) return false;
    seen.add(target);
    const importers = scope?.importersOf?.(target);
    if (!importers) return false;
    for (const { file, model, references } of importers) {
      for (const reference of references) {
        if (!ts.isExportDeclaration(reference) || reference.isTypeOnly) continue;
        const clause = reference.exportClause;
        // scope.importedFunction resolves named re-exports only, so a call
        // through `export *` would not reach the caller-side rule.
        if (!clause || ts.isNamespaceExport(clause)) return false;
        const forwarded = new Set(clause.elements.filter(element => !element.isTypeOnly &&
          names.has((element.propertyName || element.name).text)).map(element => element.name.text));
        if (forwarded.has('default')) return false;
        if (forwarded.size) collected.reexported = true;
        if (forwarded.size && !importerCallsTraced(file, forwarded, indices, seen, collected)) return false;
      }
    }
    for (const { file, model, references } of importers) {
      const importerContext = gateContext(file, model.source, model.checker);
      const uses = name => {
        const symbol = model.checker.getSymbolAtLocation(name), found = [];
        if (!symbol) return null;
        walk(model.source, node => {
          if (ts.isIdentifier(node) && node !== name && !ts.isImportSpecifier(node.parent) && !ts.isNamespaceImport(node.parent) &&
              model.checker.getSymbolAtLocation(node) === symbol) found.push(node);
        });
        return found;
      };
      const calls = [];
      for (const reference of references) {
        if (ts.isExportDeclaration(reference)) continue; // followed above
        if (!ts.isImportDeclaration(reference)) return false;
        const clause = reference.importClause;
        if (!clause || clause.isTypeOnly) continue;
        if (clause.name) return false;
        const bindings = clause.namedBindings;
        if (!bindings) continue;
        if (ts.isNamespaceImport(bindings)) {
          const found = uses(bindings.name);
          if (!found) return false;
          for (const use of found) {
            const access = use.parent;
            if (!ts.isPropertyAccessExpression(access) || access.expression !== use) return false;
            if (!names.has(access.name.text)) continue;
            const call = access.parent;
            if (!ts.isCallExpression(call) || call.expression !== access || call.questionDotToken || access.questionDotToken) return false;
            calls.push(call);
          }
          continue;
        }
        for (const element of bindings.elements) {
          if (element.isTypeOnly || !names.has((element.propertyName || element.name).text)) continue;
          const found = uses(element.name);
          if (!found) return false;
          for (const use of found) {
            const call = use.parent;
            if (!ts.isCallExpression(call) || call.expression !== use || call.questionDotToken) return false;
            calls.push(call);
          }
        }
      }
      if (calls.some(call => [...indices].some(index => !staticArgument(call, index)) && !testCall(call, importerContext))) return false;
      for (const call of calls) collected.push({ call, checker: model.checker, source: model.source, file });
    }
    return true;
  }
  function helperParameterGate(statement) {
    let fn = statement.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    const suppressed = fn && suppressedGate(fn, statement, localGates, true);
    if (suppressed === 'no-callers') diagnostic(statement, '#5a exported helper parameter gate has no visible caller');
    return Boolean(suppressed) && suppressed !== 'never';
  }
  // The gated helper a call names, in this file or through a pinned import.
  function calledHelper(call) {
    const callee = unwrap(call.expression);
    if (call.questionDotToken) return null;
    // `ns.helper(...)` through `import * as ns from './helpers'`.
    if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && ts.isIdentifier(unwrap(callee.expression))) {
      const namespace = checker.getSymbolAtLocation(unwrap(callee.expression));
      const declaration = namespace?.declarations?.length === 1 ? namespace.declarations[0] : null;
      if (!declaration || !ts.isNamespaceImport(declaration) || declaration.parent.isTypeOnly) return null;
      const statement = declaration.parent.parent;
      const target = scope.importedFunction(filename, statement.moduleSpecifier.text, callee.name.text);
      return target && { fn: target.fn, context: gateContext(target.file, target.model.source, target.model.checker), local: false };
    }
    if (!ts.isIdentifier(callee)) return null;
    const symbol = checker.getSymbolAtLocation(callee);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration) return null;
    if (ts.isFunctionDeclaration(declaration)) return { fn: declaration, context: localGates, local: true };
    if (ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isFunctionLike(unwrap(declaration.initializer)))
      return { fn: unwrap(declaration.initializer), context: localGates, local: true };
    if (!ts.isImportSpecifier(declaration) || declaration.isTypeOnly || declaration.parent.parent.isTypeOnly) return null;
    const statement = declaration.parent.parent.parent;
    const target = scope.importedFunction(filename, statement.moduleSpecifier.text, (declaration.propertyName || declaration.name).text);
    return target && { fn: target.fn, context: gateContext(target.file, target.model.source, target.model.checker), local: false };
  }
  function parameterGateCall(call) {
    const helper = calledHelper(call);
    if (!helper || !gateHelper(helper.fn)) return;
    const gates = parameterGates(helper.fn, helper.context);
    if (!gates.size || !testCall(call, localGates)) return;
    for (const statement of gates.keys()) {
      const indices = suppressedGate(helper.fn, statement, helper.context, helper.local);
      if (indices instanceof Set && [...indices].some(index => !staticCallArgument(call, index, true))) { record(call, 'helper-parameter-gate'); return; }
    }
  }
  // ---- early-return guards, else-throw branches and callback gates ----
  function throwsOnEveryPath(node, depth = 0) {
    if (!node || depth > 32) return false;
    if (ts.isThrowStatement(node)) return true;
    if (ts.isBlock(node)) {
      for (const statement of node.statements) {
        if (throwsOnEveryPath(statement, depth + 1)) return true;
        if (!(ts.isExpressionStatement(statement) || ts.isVariableStatement(statement) || ts.isEmptyStatement(statement))) return false;
      }
      return false;
    }
    if (ts.isIfStatement(node)) return throwsOnEveryPath(node.thenStatement, depth + 1) && throwsOnEveryPath(node.elseStatement, depth + 1);
    return false;
  }
  // `return;` (or `return <value>;`) as the whole branch, with no throw.
  function onlyReturns(node) {
    if (ts.isBlock(node) && node.statements.length === 1) node = node.statements[0];
    return ts.isReturnStatement(node);
  }
  // A UI state read in a condition, proven by its receiver, not its name:
  // a Page/Locator boolean or count() read on a proven (or Page/Locator-typed)
  // receiver, or a jQuery/DOM read (`.is`, `.hasClass`, `.querySelector`,
  // `.length` of a lookup) on a value Cypress yields to a cy-chain callback
  // or on `Cypress.$(...)`. Verdict: 'proven', 'unknown' (the name matches
  // but the receiver is unproven) or false. A const in the condition is
  // followed once, through its own initializer only.
  const STATE_METHODS = new Set([...BOOLEAN_READS, 'count']);
  const DOM_READS = new Set(['is', 'hasClass', 'querySelector', 'querySelectorAll']);
  const JQ_LOOKUPS = new Set(['find', 'filter', 'children', 'closest', 'parents', 'not', 'first', 'last', 'eq']);
  const UI_KINDS = ['page', 'locator', 'page-type', 'locator-type'];
  // ctx: { file, checker, local, param(identifier) -> call-site argument or null }
  function stateRead(condition, ctx) {
    let verdict = false;
    const mark = value => { if (value === true) verdict = 'proven'; else if (value === 'unknown' && !verdict) verdict = 'unknown'; };
    const visit = (node, follow) => {
      if (verdict === 'proven' || ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && !node.questionDotToken) {
        const access = member(unwrap(node.expression));
        if (access && STATE_METHODS.has(access.name)) mark(uiReceiver(access.object, ctx));
        else if (access && DOM_READS.has(access.name)) mark(domValue(access.object, ctx, 0));
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'length') {
        const object = unwrap(node.expression);
        if (ts.isCallExpression(object) && (JQ_LOOKUPS.has(member(unwrap(object.expression))?.name) || cypressQuery(object, ctx))) mark(domValue(object, ctx, 0));
      }
      if (follow && ctx.local && ts.isIdentifier(node)) {
        const initial = localConst(node);
        if (initial) visit(unwrap(initial), false);
      }
      ts.forEachChild(node, child => visit(child, follow));
    };
    visit(condition, true);
    return verdict;
  }
  // A Page/Locator state method (isVisible, count, ...) whose receiver
  // provenance is unresolved, directly or through a local const.
  function unresolvedUiRead(condition) {
    let found = false;
    const visit = (node, follow) => {
      if (found || ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && !node.questionDotToken) {
        const access = member(unwrap(node.expression));
        if (access && STATE_METHODS.has(access.name) && !receivers.expression(access.object).complete) found = true;
      }
      if (follow && ts.isIdentifier(node)) {
        const initial = localConst(node);
        if (initial) visit(unwrap(initial), false);
      }
      ts.forEachChild(node, child => visit(child, follow));
    };
    visit(condition, true);
    return found;
  }
  function uiReceiver(node, ctx) {
    node = unwrap(node);
    const argument = ctx.param ? ctx.param(node) : null;
    if (argument) {
      const value = receivers.expression(argument);
      return value.complete ? UI_KINDS.includes(value.kind) : 'unknown';
    }
    if (!ctx.local) return 'unknown';
    const value = receivers.expression(node);
    return value.complete ? UI_KINDS.includes(value.kind) : 'unknown';
  }
  // `Cypress.$(...)` on the proven runtime global of the node's own file.
  function cypressQuery(node, ctx) {
    const access = ts.isCallExpression(node) && !node.questionDotToken && member(unwrap(node.expression));
    const root = access?.name === '$' && unwrap(access.object);
    if (!root || !ts.isIdentifier(root) || root.text !== 'Cypress' || ctx.checker.getSymbolAtLocation(root)) return false;
    const proof = scope.cypressGlobal(ctx.file, root);
    return proof.complete && proof.kind === 'cypress-runtime';
  }
  // A jQuery/DOM value: a lookup chain on one, `Cypress.$(...)`, a const bound
  // to one, or the first parameter of a callback passed to then/should/
  // within/each on a chain rooted at the proven `cy` global.
  function domValue(node, ctx, depth) {
    node = unwrap(node);
    if (depth > 8) return false;
    if (cypressQuery(node, ctx)) return true;
    if (ts.isCallExpression(node)) {
      const access = member(unwrap(node.expression));
      return access && JQ_LOOKUPS.has(access.name) ? domValue(access.object, ctx, depth + 1) : false;
    }
    if (!ts.isIdentifier(node)) return false;
    const symbol = ctx.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration) return node.text.startsWith('$') ? 'unknown' : false;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const)
      return domValue(declaration.initializer, ctx, depth + 1);
    if (!ts.isParameter(declaration) || declaration.parent.parameters[0] !== declaration) return node.text.startsWith('$') ? 'unknown' : false;
    const fn = declaration.parent, call = fn.parent;
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !ts.isCallExpression(call) || call.arguments.at(-1) !== fn) return false;
    const access = member(unwrap(call.expression));
    if (!access || !['then', 'should', 'within', 'each'].includes(access.name)) return false;
    // The chain must start with a DOM query: cy.wrap/fixture/request/task
    // yield data, not elements.
    let root = unwrap(access.object), first = null;
    while (ts.isCallExpression(root) || ts.isPropertyAccessExpression(root)) {
      if (ts.isPropertyAccessExpression(root)) first = root.name.text;
      root = unwrap(root.expression);
    }
    if (!ts.isIdentifier(root) || root.text !== 'cy' || ctx.checker.getSymbolAtLocation(root)) return false;
    if (!['get', 'contains', 'document', 'root', 'focused', 'find'].includes(first)) return false;
    const proof = scope.cypressGlobal(ctx.file, root);
    return proof.complete && proof.kind === 'cypress-runtime' ? true : 'unknown';
  }
  const localState = { file: filename, checker, local: true, param: null };
  function localConst(node) {
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    return declaration && ts.isVariableDeclaration(declaration) && declaration.initializer &&
      declaration.parent.flags & ts.NodeFlags.Const && !isWritten(source, checker, symbol) ? declaration.initializer : null;
  }
  // `if (!(await x.isVisible())) return;` followed by assertions in the same
  // block: every later assertion is skipped when the state read is false.
  // The block belongs to a proven Playwright test, hook or step callback, or
  // to a callback on a proven cy chain.
  function testScope(statement) {
    const fn = statement.parent?.parent;
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.body !== statement.parent ||
        !ts.isCallExpression(fn.parent) || fn.parent.arguments.at(-1) !== fn) return false;
    const access = dot(fn.parent.expression);
    if (access && ['then', 'should', 'within'].includes(access.name) && cyChain(access.object)) return true;
    let root = unwrap(fn.parent.expression), modifier;
    while ((modifier = dot(root)) && ['only', 'skip', 'fixme', 'fail', 'beforeEach', 'afterEach', 'step'].includes(modifier.name)) root = unwrap(modifier.object);
    return testRoot(root);
  }
  // `expect(box).not.toBeNull(); if (!box) return;`: a TypeScript narrowing
  // guard after a hard assertion that the value is present. The assertion
  // fails first, so the return never skips anything.
  function narrowingGuard(statement) {
    const condition = unwrap(statement.expression), K = ts.SyntaxKind;
    let subject = null;
    if (ts.isPrefixUnaryExpression(condition) && condition.operator === K.ExclamationToken) subject = unwrap(condition.operand);
    else if (ts.isBinaryExpression(condition) && [K.EqualsEqualsToken, K.EqualsEqualsEqualsToken].includes(condition.operatorToken.kind)) {
      const nullish = node => unwrap(node).kind === K.NullKeyword || ts.isIdentifier(unwrap(node)) && unwrap(node).text === 'undefined';
      subject = nullish(condition.right) ? unwrap(condition.left) : nullish(condition.left) ? unwrap(condition.right) : null;
    }
    if (!subject || !ts.isIdentifier(subject)) return false;
    const symbol = checker.getSymbolAtLocation(subject);
    if (!symbol) return false;
    const names = presenceAssertions(statement, symbol);
    return names.some(name => ['toBeDefined', 'toBeTruthy', 'not.toBeNull', 'not.toBeUndefined',
      'to.exist', 'to.be.ok', 'to.not.be.null', 'not.to.be.null', 'to.not.be.undefined'].includes(name));
  }
  // `expect(box).not.toBeNull(); if (box) { ... }` and `if (a && b) ...`
  // after a hard presence assertion on each operand: the positive form of
  // the narrowing guard above. Each operand is a never-written const, and a
  // null-only assertion counts only for a `boundingBox()` result, which is
  // an object or null (a falsy 0 or '' would still skip the branch).
  function positiveNarrowingGuard(statement) {
    if (statement.elseStatement || !ts.isBlock(statement.parent)) return false;
    const operands = [], K = ts.SyntaxKind;
    (function split(node) {
      node = unwrap(node);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.AmpersandAmpersandToken) { split(node.left); split(node.right); }
      else operands.push(node);
    })(statement.expression);
    return operands.every(operand => {
      if (!ts.isIdentifier(operand)) return false;
      const symbol = checker.getSymbolAtLocation(operand), initial = localConst(operand);
      if (!symbol || !initial) return false;
      const awaited = unwrap(initial), call = ts.isAwaitExpression(awaited) && unwrap(awaited.expression);
      const box = Boolean(call && ts.isCallExpression(call) && !call.arguments.length && dot(call.expression)?.name === 'boundingBox');
      return presenceAssertions(statement, symbol).some(name => ['toBeTruthy', 'to.be.ok'].includes(name) ||
        box && ['not.toBeNull', 'to.exist', 'to.not.be.null', 'not.to.be.null'].includes(name));
    });
  }
  // Matcher chains (`not.toBeNull`, `to.exist`) of hard, argument-free
  // expect statements on exactly `symbol` before `statement` in its block.
  function presenceAssertions(statement, symbol) {
    const block = statement.parent.statements;
    return block.slice(0, block.indexOf(statement)).map(item => {
      if (!ts.isExpressionStatement(item)) return null;
      let call = unwrap(item.expression);
      if (ts.isAwaitExpression(call)) call = unwrap(call.expression);
      const chain = [];
      let base = call;
      if (ts.isCallExpression(base)) { if (base.arguments.length) return false; base = unwrap(base.expression); }
      let access;
      while ((access = dot(base))) { chain.unshift(access.name); base = unwrap(access.object); }
      if (!ts.isCallExpression(base) || base.arguments.length < 1 || !ts.isIdentifier(unwrap(base.arguments[0])) ||
          checker.getSymbolAtLocation(unwrap(base.arguments[0])) !== symbol) return false;
      const callee = unwrap(base.expression);
      // A hard (not soft) proven Playwright expect, or the ambient Chai one.
      if (!ts.isIdentifier(callee) || !(kind(callee) === 'expect' || ambientExpect(callee))) return false;
      const name = chain.join('.');
      return ts.isCallExpression(call) && ['toBeDefined', 'toBeTruthy', 'not.toBeNull', 'not.toBeUndefined'].includes(name) ||
        !ts.isCallExpression(call) && ['to.exist', 'to.be.ok', 'to.not.be.null', 'not.to.be.null', 'to.not.be.undefined'].includes(name) ? name : null;
    }).filter(Boolean);
  }
  function earlyReturnGate(statement) {
    if (statement.elseStatement || !onlyReturns(statement.thenStatement) || !ts.isBlock(statement.parent)) return;
    const exit = ts.isBlock(statement.thenStatement) ? statement.thenStatement.statements[0] : statement.thenStatement;
    // `return value;` hands data back; only a bare return skips what follows.
    if (exit.expression) return;
    const inTest = testScope(statement);
    if (!inTest && !helperScope(statement)) return;
    if (stateRead(statement.expression, localState) !== 'proven' && (inTest || !typedStateRead(statement.expression))) return;
    if (narrowingGuard(statement)) return;
    const after = statement.parent.statements.slice(statement.parent.statements.indexOf(statement) + 1);
    // A probe that finds no assertion leaves the file exactly as before:
    // its own open questions are dropped with it.
    const mark = diagnostics.length;
    if (!after.length || !after.some(item => assertionIn(item))) { diagnostics.length = mark; return; }
    // In a helper, only a pure check tail: every later statement is an
    // `expect(...)` assertion. A UI action after the return (open, close,
    // dismiss, then confirm) makes it an optional setup step.
    if (!inTest && !after.every(expectStatement)) { diagnostics.length = mark; return; }
    if (reachableStaticCondition(statement.expression) || projectGate(statement.expression) || helperParameterGate(statement)) return;
    record(statement, 'early-return-gate');
    if (configurationCondition(statement.expression)) demoteToReviewHint(findings.at(-1), 'run-configuration-gate');
  }
  // A top-level body statement of a module-level helper function that a
  // proven test calls: in this file, or (for an exported helper) in a pinned
  // importer whose every use of the helper is a direct call. A helper used as
  // a value, re-exported through `export *` or default-exported is out of
  // sight and keeps today's behavior.
  function helperScope(statement) {
    const fn = statement.parent?.parent;
    if (!fn || fn.body !== statement.parent || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return false;
    const helper = gateHelper(fn), sites = helper && helperCallSites(helper, localGates);
    if (!sites) return false;
    if (sites.calls.some(call => testCall(call, localGates))) return true;
    if (!sites.exported) return false;
    const collected = [];
    if (!importerCallsTraced(filename, sites.names, new Set(), new Set(), collected)) return false;
    return collected.some(item => testCall(item.call, gateContext(item.file, item.source, item.checker)));
  }
  // A Page/Locator state read (isVisible, count, ...) on a Locator chain
  // built only from Locator factories and refinements over a receiver
  // declared with Playwright's Page or Locator type, directly or through
  // never-written same-function consts. Used only for a helper's early
  // return, where the helper parameter is the type-only receiver.
  function typedLocatorChain(node, depth = 0) {
    node = unwrap(node);
    if (depth > 12) return false;
    const value = receivers.expression(node);
    if (value.complete) return UI_KINDS.includes(value.kind);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true }) ||
          ts.getContainingFunction(declaration) !== ts.getContainingFunction(node)) return false;
      return typedLocatorChain(declaration.initializer, depth + 1);
    }
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.some(ts.isSpreadElement)) return false;
    const access = member(unwrap(node.expression));
    if (!access || unwrap(node.expression).questionDotToken || !(LOCATORS.has(access.name) || REFINEMENTS.has(access.name))) return false;
    return typedLocatorChain(access.object, depth + 1);
  }
  // `expect(...).<matcher>(...)`, `expect.soft(...)...`, `expect(...).not...`,
  // optionally awaited, as a whole statement, on a proven expect.
  function expectStatement(statement) {
    if (!ts.isExpressionStatement(statement)) return false;
    let node = unwrap(statement.expression);
    if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    if (!ts.isCallExpression(node) || node.questionDotToken) return false;
    let current = unwrap(node.expression);
    for (let depth = 0; depth < 8; depth++) {
      if (ts.isPropertyAccessExpression(current) && !current.questionDotToken) { current = unwrap(current.expression); continue; }
      if (!ts.isCallExpression(current) || current.questionDotToken) return false;
      const callee = unwrap(current.expression), access = dot(callee);
      if (ts.isIdentifier(callee)) return quietKind(callee) === 'expect';
      if (access && access.name === 'soft' && quietKind(access.object) === 'expect') return true;
      return false;
    }
    return false;
  }
  function typedStateRead(condition) {
    let found = false;
    const visit = node => {
      if (found || ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && !node.questionDotToken) {
        const access = member(unwrap(node.expression));
        if (access && STATE_METHODS.has(access.name) && typedLocatorChain(access.object)) found = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(condition);
    return found;
  }
  // Parameter indices of `fn` that it calls only inside an else-less `if`
  // whose condition reads runtime state: the helper gates that callback.
  function gatedCallbacks(fn, helperChecker, call, file) {
    const gated = new Set(), open = new Set();
    if (!fn?.body) return { gated, open };
    const parameters = new Map();
    for (const [index, parameter] of fn.parameters.entries()) {
      if (!ts.isIdentifier(parameter.name)) continue;
      const symbol = helperChecker.getSymbolAtLocation(parameter.name);
      if (symbol) parameters.set(symbol, index);
    }
    // The helper's own parameters stand for the call-site arguments.
    const ctx = { file, checker: helperChecker, local: file === filename && helperChecker === checker, param: node => {
      if (!ts.isIdentifier(node)) return null;
      const index = parameters.get(helperChecker.getSymbolAtLocation(node));
      return index === undefined || index >= call.arguments.length || call.arguments.slice(0, index + 1).some(ts.isSpreadElement) ? null : call.arguments[index];
    } };
    const calls = new Map();
    walk(fn.body, node => {
      if (!ts.isCallExpression(node) || !ts.isIdentifier(unwrap(node.expression))) return;
      const index = parameters.get(helperChecker.getSymbolAtLocation(unwrap(node.expression)));
      if (index === undefined) return;
      let guarded = false;
      for (let item = node, parent = node.parent; parent && item !== fn.body; item = parent, parent = parent.parent) {
        if (!ts.isIfStatement(parent) || parent.thenStatement !== item || parent.elseStatement) continue;
        const verdict = stateRead(parent.expression, ctx);
        if (verdict === 'proven') guarded = true;
        else if (verdict === 'unknown') open.add(index);
      }
      calls.set(index, (calls.get(index) ?? true) && guarded);
    });
    for (const [index, guarded] of calls) if (guarded) { gated.add(index); open.delete(index); }
    return { gated, open };
  }
  // A call passing an asserting inline callback to a helper (or a Cypress
  // custom command) that runs it only when a runtime state read is true.
  function callbackGateCall(call) {
    if (call.questionDotToken) return;
    let target = null;
    const callee = unwrap(call.expression), access = dot(callee);
    if (access && ts.isIdentifier(unwrap(access.object)) && unwrap(access.object).text === 'cy' && cyChain(access.object)) {
      target = typeof scope.cypressCommand === 'function' ? scope.cypressCommand(access.name) : null;
      // A custom command's own parameters follow cy's prevSubject handling;
      // only its callback position is compared, by argument index.
      if (target) target = { fn: target.fn, checker: target.model.checker, file: target.file };
    } else {
      const helper = calledHelper(call);
      if (helper) target = { fn: helper.fn, checker: helper.local ? checker : helper.context?.checker, file: helper.local ? filename : helper.context?.file };
    }
    if (!target?.fn || !target.checker || !target.file) return;
    const { gated, open } = gatedCallbacks(target.fn, target.checker, call, target.file);
    const asserting = index => {
      const argument = call.arguments[index] && unwrap(call.arguments[index]);
      if (!argument || !(ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))) return false;
      gatedCallbackScan = true;
      try { return assertionIn(argument.body); } finally { gatedCallbackScan = false; }
    };
    for (const index of gated) if (asserting(index)) { record(call, 'callback-gate'); return; }
    // A gate whose read the scanner cannot tie to UI state stays open.
    for (const index of open) if (asserting(index)) { diagnostic(call, '#5a helper gate on an unproven state read'); return; }
  }
  // Review hints for a gate whose context cannot decide the scenario's own
  // outcome. In an after-hook, the gated branch must verify only values it
  // produced itself (cleanup checking its own request); in a route or
  // intercept handler, the condition must read only the intercepted request
  // (mock dispatch by method, URL or body).
  const contexts = outcomeContexts({ scope, filename, receivers });
  const BUILTINS = new Set(['URL', 'URLSearchParams', 'JSON', 'Number', 'String', 'Boolean', 'decodeURIComponent', 'RegExp', 'Object', 'Array', 'undefined']);
  function freeIdentifiers(root) {
    const found = [];
    walk(root, item => {
      if (!ts.isIdentifier(item)) return;
      const parent = item.parent;
      if ((ts.isPropertyAccessExpression(parent) && parent.name === item) || (ts.isPropertyAssignment(parent) && parent.name === item) ||
          ts.isTypeReferenceNode(parent) || ts.isQualifiedName(parent)) return;
      found.push(item);
    });
    return found;
  }
  function localTo(identifier, root) {
    const declaration = checker.getSymbolAtLocation(identifier)?.declarations?.[0];
    return Boolean(declaration && declaration.getSourceFile() === source && declaration.pos >= root.pos && declaration.end <= root.end);
  }
  // A value the branch produced itself: a parameter of a callback inside it,
  // or a variable whose initializer makes a call (its own request or read).
  function producedIn(identifier, root) {
    if (!localTo(identifier, root)) return false;
    const declaration = checker.getSymbolAtLocation(identifier).declarations[0];
    if (ts.isParameter(declaration)) return true;
    if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
    let call = false;
    walk(declaration.initializer, item => { if (ts.isCallExpression(item)) call = true; });
    return call;
  }
  function selfVerifyingBranch(branch) {
    let subjects = 0, other = false;
    walk(branch, item => {
      if (other || !ts.isCallExpression(item)) return;
      const callee = unwrap(item.expression);
      if (ts.isIdentifier(callee) && (quietKind(callee) === 'expect' || callee.text === 'expect')) {
        subjects++;
        if (!item.arguments.length || !freeIdentifiers(item.arguments[0]).every(name => producedIn(name, branch))) other = true;
      } else if (ts.isIdentifier(callee) && !BUILTINS.has(callee.text) && !localTo(callee, branch)) {
        // An outside helper call may assert on test state.
        const declarations = checker.getSymbolAtLocation(callee)?.declarations ?? [];
        if (declarations.some(d => d.getSourceFile() === source || ts.isImportSpecifier(d) || ts.isImportClause(d))) other = true;
      }
    });
    return subjects > 0 && !other;
  }
  function handlerDispatch(condition, handler, seen = new Set()) {
    const names = freeIdentifiers(condition);
    return names.length > 0 && names.every(name => {
      const symbol = checker.getSymbolAtLocation(name), declarations = symbol?.declarations ?? [];
      if (BUILTINS.has(name.text) && declarations.every(item => item.getSourceFile() !== source)) return true;
      const declaration = declarations.length === 1 ? declarations[0] : null;
      if (!declaration || declaration.getSourceFile() !== source) return false;
      if (ts.isParameter(declaration)) return declaration.parent === handler;
      if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || ts.getContainingFunction(declaration) !== handler || seen.has(declaration)) return false;
      seen.add(declaration);
      return handlerDispatch(declaration.initializer, handler, seen);
    });
  }
  // (c)/(e) A gate on a Locator state read whose branch is a recovery or an
  // optional prompt step, and whose outcome is checked unconditionally after
  // the if: 'gate-rechecked' when a later hard assertion in the same block
  // re-asserts the very Locator the condition read; 'optional-prompt' when
  // the branch acts on that Locator and asserts only on it (or inside it),
  // and a later hard assertion in the same block still runs. The branch may
  // not leave the block (return, throw, break, continue) or call a helper.
  const squash = node => node.getText(source).replace(/\s+/g, '');
  function gatedLocators(condition, depth = 0) {
    const found = [];
    walk(condition, item => {
      if (ts.isCallExpression(item) && !item.questionDotToken) {
        const access = dot(item.expression);
        if (access && STATE_METHODS.has(access.name) && quietKind(access.object) === 'locator') found.push(unwrap(access.object));
      } else if (depth < 2 && ts.isIdentifier(item) && !(ts.isPropertyAccessExpression(item.parent) && item.parent.name === item)) {
        const initial = localConst(item);
        if (initial) found.push(...gatedLocators(initial, depth + 1));
      }
    });
    return found;
  }
  function leaves(branch) {
    let exit = false;
    (function visit(item) {
      if (exit || ts.isFunctionLike(item)) return;
      if (ts.isReturnStatement(item) || ts.isThrowStatement(item) || ts.isBreakStatement(item) || ts.isContinueStatement(item)) exit = true;
      ts.forEachChild(item, visit);
    })(branch);
    return exit;
  }
  // `await expect(subject).matcher(...)` as a whole statement on a proven,
  // hard expect; returns the subject.
  function hardExpectSubject(statement) {
    if (!expectStatement(statement)) return null;
    let call = unwrap(statement.expression);
    if (ts.isAwaitExpression(call)) call = unwrap(call.expression);
    let base = unwrap(call.expression);
    while (ts.isPropertyAccessExpression(base)) base = unwrap(base.expression);
    if (!ts.isCallExpression(base) || !ts.isIdentifier(unwrap(base.expression)) || base.arguments.length < 1) return null;
    return unwrap(base.arguments[0]);
  }
  function checkedAfter(statement) {
    const block = statement.parent.statements, later = [];
    for (const item of block.slice(block.indexOf(statement) + 1)) {
      if (ts.isReturnStatement(item) || ts.isThrowStatement(item) || ts.isBreakStatement(item) || ts.isContinueStatement(item)) break;
      const subject = hardExpectSubject(item);
      if (subject) later.push(squash(subject));
    }
    return later;
  }
  function promptStep(branch, targets) {
    const inside = text => targets.some(target => text === target || text.startsWith(target + '.'));
    let acts = false, clean = true, asserts = 0;
    walk(branch, item => {
      if (!clean || !ts.isCallExpression(item)) return;
      const callee = unwrap(item.expression), access = dot(callee);
      if (ts.isIdentifier(callee)) {
        if (quietKind(callee) === 'expect') { asserts++; if (!item.arguments.length || !inside(squash(unwrap(item.arguments[0])))) clean = false; }
        else clean = false;
        return;
      }
      if (access && quietKind(access.object) === 'locator' && inside(squash(unwrap(access.object))) &&
          ['click', 'fill', 'press', 'check', 'uncheck', 'selectOption', 'dblclick', 'tap', 'type', 'pressSequentially'].includes(access.name)) acts = true;
    });
    return clean && acts && asserts > 0;
  }
  function recheckedGate(statement) {
    if (!ts.isIfStatement(statement) || statement.elseStatement || !ts.isBlock(statement.parent) || leaves(statement.thenStatement)) return null;
    const targets = [...new Set(gatedLocators(statement.expression).map(squash))];
    if (!targets.length) return null;
    const later = checkedAfter(statement);
    if (!later.length) return null;
    if (later.some(subject => targets.includes(subject))) return 'gate-rechecked';
    return promptStep(statement.thenStatement, targets) ? 'optional-prompt' : null;
  }
  // `cy.get(sel).then($x => { if ($x.length > 0) ... })`, optionally with
  // `.first()` or `.last()` before `.then`: `cy.get` retries until something
  // matches and fails otherwise, so the yielded subject is never empty.
  function cypressQuerySubject(statement) {
    const condition = unwrap(statement.expression), K = ts.SyntaxKind;
    const lengthOf = node => {
      node = unwrap(node);
      return ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'length' && ts.isIdentifier(unwrap(node.expression)) ?
        unwrap(node.expression) : null;
    };
    const number = node => ts.isNumericLiteral(unwrap(node)) ? Number(unwrap(node).text) : null;
    let subject = lengthOf(condition);
    if (!subject && ts.isBinaryExpression(condition)) {
      const op = condition.operatorToken.kind, left = lengthOf(condition.left), right = lengthOf(condition.right);
      if (left && (op === K.GreaterThanToken && number(condition.right) === 0 || op === K.GreaterThanEqualsToken && number(condition.right) === 1 ||
          [K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken].includes(op) && number(condition.right) === 0)) subject = left;
      else if (right && op === K.LessThanToken && number(condition.left) === 0) subject = right;
    }
    if (!subject) return false;
    const symbol = checker.getSymbolAtLocation(subject), declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isParameter(declaration) || !ts.isIdentifier(declaration.name) || declaration.dotDotDotToken ||
        isWritten(source, checker, symbol)) return false;
    const fn = declaration.parent;
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters[0] !== declaration) return false;
    const call = fn.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 || call.arguments[0] !== fn) return false;
    const then = dot(call.expression);
    if (then?.name !== 'then') return false;
    let query = unwrap(then.object);
    const position = ts.isCallExpression(query) && !query.arguments.length && dot(query.expression);
    if (position && ['first', 'last'].includes(position.name)) query = unwrap(position.object);
    const get = ts.isCallExpression(query) && dot(query.expression);
    if (get?.name !== 'get' || !query.arguments.length || !ts.isIdentifier(unwrap(get.object))) return false;
    return cyChain(then.object);
  }
  // Stage of #5a provenance: a condition built only from values the test
  // owns (literals, helper or custom-command parameters, rows of a literal
  // table, imported or module-level constants, literal flags) cannot react
  // to the product, so it cannot hide a product break. Any await, any
  // parameter of a test, hook, `.then`/`.each`/route/evaluate callback, any
  // `this`, page, cy, DOM or Cypress.$ read makes the value product state.
  // Dependencies are followed through at most three declarations.
  const OWNED_GLOBALS = new Set(['undefined', 'NaN', 'Infinity', 'Math', 'Number', 'String', 'Boolean', 'JSON', 'Object', 'Array',
    'RegExp', 'parseInt', 'parseFloat', 'encodeURIComponent', 'decodeURIComponent']);
  const DOM_GLOBALS = new Set(['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'location', 'globalThis', 'cy', '$', 'jQuery']);
  const VALUE_METHODS = new Set(['toLowerCase', 'toUpperCase', 'trim', 'includes', 'startsWith', 'endsWith', 'find', 'findIndex', 'some', 'every',
    'filter', 'map', 'indexOf', 'has', 'toString', 'split', 'join', 'slice', 'at', 'keys', 'values', 'entries', 'replace', 'match', 'test',
    'concat', 'padStart', 'isArray', 'isInteger', 'parse', 'stringify', 'max', 'min', 'abs', 'round', 'floor', 'ceil']);
  const CYPRESS_CONFIG = new Set(['env', 'config', 'browser', 'platform', 'arch', 'version']);
  function ownedCommand(fn) {
    const call = fn.parent;
    if (!ts.isCallExpression(call) || call.arguments.at(-1) !== fn) return false;
    const add = dot(call.expression), commands = add && dot(add.object);
    return add?.name === 'add' && commands?.name === 'Commands' && ts.isIdentifier(unwrap(commands.object)) && unwrap(commands.object).text === 'Cypress';
  }
  function ownedParameter(declaration, depth, bound) {
    const fn = declaration.parent;
    if (!ts.isFunctionLike(fn) || !fn.body) return false;
    const call = fn.parent;
    if (ts.isCallExpression(call) && call.arguments.includes(fn)) {
      if (ownedCommand(fn)) return true;
      // `rows.forEach(row => ...)` over a literal table.
      const iterate = dot(call.expression);
      return Boolean(iterate && ['forEach', 'map'].includes(iterate.name) && call.arguments[0] === fn && fn.parameters[0] === declaration &&
        ownedTable(iterate.object, depth + 1, bound));
    }
    // A named helper: a function declaration, a function bound to a name or
    // property, or a class method.
    return ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) ||
      (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && (ts.isVariableDeclaration(call) || ts.isPropertyAssignment(call) ||
        ts.isPropertyDeclaration(call) || ts.isBinaryExpression(call) && call.operatorToken.kind === ts.SyntaxKind.EqualsToken);
  }
  function literalOnly(node) {
    node = unwrap(node);
    return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind) ||
      ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(unwrap(node.operand)) || ts.isIdentifier(node) && node.text === 'undefined';
  }
  function ownedIdentifier(identifier, depth, bound) {
    const symbol = checker.getSymbolAtLocation(identifier);
    if (symbol && bound.has(symbol)) return true;
    const declarations = symbol?.declarations ?? [];
    if (!declarations.length || declarations.every(item => item.getSourceFile() !== source)) {
      if (DOM_GLOBALS.has(identifier.text)) return false;
      return OWNED_GLOBALS.has(identifier.text) && !localBinding(identifier, identifier.text);
    }
    if (declarations.length !== 1 || depth > 3) return false;
    let declaration = declarations[0];
    if (ts.isImportSpecifier(declaration) || ts.isImportClause(declaration) || ts.isNamespaceImport(declaration)) return !declaration.isTypeOnly;
    if (ts.isFunctionDeclaration(declaration)) return true;
    if (ts.isParameter(declaration)) return ts.isIdentifier(declaration.name) && !declaration.dotDotDotToken && ownedParameter(declaration, depth, bound);
    // A destructured name: owned when its root binding is.
    if (ts.isBindingElement(declaration)) {
      let root = declaration;
      while (ts.isBindingElement(root) || ts.isObjectBindingPattern(root) || ts.isArrayBindingPattern(root)) root = root.parent;
      if (ts.isParameter(root)) return !root.dotDotDotToken && ownedParameter(root, depth, bound);
      if (!ts.isVariableDeclaration(root)) return false;
      if (declaration.initializer && !ownedValue(declaration.initializer, depth + 1, bound)) return false;
      declaration = root;
    }
    if (!ts.isVariableDeclaration(declaration)) return false;
    const list = declaration.parent, loop = list.parent;
    if (ts.isForOfStatement(loop) && loop.initializer === list) return !loop.awaitModifier && ownedTable(loop.expression, depth + 1, bound);
    if (ts.isForInStatement(loop) || ts.isForStatement(loop)) return false;
    if (!declaration.initializer) return false;
    // A `let` written later may record what the page did (a flag set in a
    // route handler or under a visibility check): never owned.
    if (!(list.flags & ts.NodeFlags.Const) && (!symbol || isWritten(source, checker, symbol))) return false;
    return ownedValue(declaration.initializer, depth + 1, bound);
  }
  // `for (const row of TABLE)` over a never-written const array of object
  // literals without spreads: the rows, so that `row.field` needs only that
  // field to be owned in every row (other fields may hold page values).
  function tableRows(identifier) {
    const symbol = checker.getSymbolAtLocation(identifier), declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || isWritten(source, checker, symbol)) return null;
    const list = declaration.parent, loop = list.parent;
    if (!ts.isForOfStatement(loop) || loop.initializer !== list || loop.awaitModifier) return null;
    let table = unwrap(loop.expression);
    if (ts.isIdentifier(table)) {
      const tableSymbol = checker.getSymbolAtLocation(table), tableDeclaration = tableSymbol?.declarations?.length === 1 ? tableSymbol.declarations[0] : null;
      if (!tableDeclaration || !ts.isVariableDeclaration(tableDeclaration) || !tableDeclaration.initializer ||
          !(tableDeclaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, tableSymbol, { properties: true })) return null;
      table = unwrap(tableDeclaration.initializer);
    }
    if (!ts.isArrayLiteralExpression(table) || !table.elements.length) return null;
    const rows = table.elements.map(unwrap);
    return rows.every(row => ts.isObjectLiteralExpression(row) && row.properties.every(item => !ts.isSpreadAssignment(item))) ? rows : null;
  }
  function ownedValue(node, depth = 0, bound = new Set()) {
    node = unwrap(node);
    if (depth > 3) return false;
    const owned = item => ownedValue(item, depth, bound);
    if (literalOnly(node) || ts.isRegularExpressionLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return true;
    if (ts.isIdentifier(node)) return ownedIdentifier(node, depth, bound);
    if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => owned(span.expression));
    if (ts.isPropertyAccessExpression(node)) {
      const root = unwrap(node.expression);
      if (ts.isIdentifier(root) && root.text === 'Cypress' && !localBinding(root, 'Cypress')) return CYPRESS_CONFIG.has(node.name.text);
      const rows = ts.isIdentifier(root) && tableRows(root);
      if (rows) return rows.every(row => {
        const field = row.properties.find(item => item.name && !ts.isComputedPropertyName(item.name) && item.name.text === node.name.text);
        return !field || (ts.isPropertyAssignment(field) ? ownedValue(field.initializer, depth + 1, bound) :
          ts.isShorthandPropertyAssignment(field) && ownedValue(field.name, depth + 1, bound));
      });
      return owned(node.expression);
    }
    if (ts.isElementAccessExpression(node)) return owned(node.expression) && owned(node.argumentExpression);
    if (ts.isPrefixUnaryExpression(node)) return owned(node.operand);
    if (ts.isTypeOfExpression(node)) return owned(node.expression);
    if (ts.isBinaryExpression(node)) return node.operatorToken.kind < ts.SyntaxKind.FirstAssignment || node.operatorToken.kind > ts.SyntaxKind.LastAssignment ?
      owned(node.left) && owned(node.right) : false;
    if (ts.isConditionalExpression(node)) return owned(node.condition) && owned(node.whenTrue) && owned(node.whenFalse);
    if (ts.isArrayLiteralExpression(node)) return node.elements.every(item => owned(ts.isSpreadElement(item) ? item.expression : item));
    if (ts.isObjectLiteralExpression(node)) return node.properties.every(item =>
      ts.isPropertyAssignment(item) ? !ts.isComputedPropertyName(item.name) && owned(item.initializer) :
        ts.isShorthandPropertyAssignment(item) ? owned(item.name) : ts.isSpreadAssignment(item) && owned(item.expression));
    // A callback inside the condition (`rows.find(row => row.id === id)`):
    // its own parameters are owned, its body must be.
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      if (node.asteriskToken || node.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword)) return false;
      const inner = new Set(bound);
      for (const parameter of node.parameters) {
        const names = [];
        (function collect(name) {
          if (ts.isIdentifier(name)) names.push(name);
          else for (const element of name.elements) if (!ts.isOmittedExpression(element)) collect(element.name);
        })(parameter.name);
        for (const name of names) { const symbol = checker.getSymbolAtLocation(name); if (symbol) inner.add(symbol); }
      }
      if (ts.isBlock(node.body)) {
        const returns = [];
        let plain = true;
        for (const statement of node.body.statements) {
          if (ts.isReturnStatement(statement) && statement.expression) returns.push(statement.expression);
          else plain = false;
        }
        return plain && returns.every(item => ownedValue(item, depth, inner));
      }
      return ownedValue(node.body, depth, inner);
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (!node.arguments.every(item => !ts.isSpreadElement(item) && owned(item))) return false;
      if (ts.isIdentifier(callee)) {
        if (callee.text === 'require') return node.arguments.length === 1 && ts.isStringLiteralLike(unwrap(node.arguments[0]));
        const declaration = checker.getSymbolAtLocation(callee)?.declarations?.[0];
        // A same-file helper must not read the page, the DOM or Cypress state.
        if (declaration && declaration.getSourceFile() === source) {
          const fn = ts.isFunctionDeclaration(declaration) ? declaration :
            ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isFunctionLike(unwrap(declaration.initializer)) ? unwrap(declaration.initializer) : null;
          if (!fn?.body || fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword)) return false;
          let reads = false;
          walk(fn.body, item => {
            if (ts.isAwaitExpression(item) || item.kind === ts.SyntaxKind.ThisKeyword ||
                ts.isIdentifier(item) && (DOM_GLOBALS.has(item.text) || item.text === 'Cypress' || item.text === 'page')) reads = true;
          });
          return !reads && ownedIdentifier(callee, depth + 1, bound);
        }
        return ownedIdentifier(callee, depth + 1, bound);
      }
      // Only plain value methods: a page, Locator or POM method on a helper
      // parameter is a product read.
      const access = dot(callee), receiver = access && unwrap(access.object);
      if (receiver && ts.isIdentifier(receiver) && receiver.text === 'Cypress' && !localBinding(receiver, 'Cypress')) return ['env', 'config'].includes(access.name);
      return Boolean(access && VALUE_METHODS.has(access.name)) && owned(access.object);
    }
    return false;
  }
  // The rows a loop walks: an array handed to a helper is often data the
  // test collected from the page, so a parameter (or a field of one) is
  // never an owned table; a literal, imported or module-level one is.
  function ownedTable(node, depth, bound) {
    let root = unwrap(node);
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isCallExpression(root) && dot(root.expression))
      root = unwrap(ts.isCallExpression(root) ? dot(root.expression).object : root.expression);
    if (ts.isIdentifier(root)) {
      const declaration = checker.getSymbolAtLocation(root)?.declarations?.[0];
      let top = declaration;
      while (top && (ts.isBindingElement(top) || ts.isObjectBindingPattern(top) || ts.isArrayBindingPattern(top))) top = top.parent;
      if (top && ts.isParameter(top)) return false;
    }
    return ownedValue(node, depth, bound);
  }
  function testDataGate(statement) {
    // A gate the static analysis decided can never open (every caller
    // passes a falsy constant, or no literal row selects it) is a dead
    // assertion: it keeps P0.
    if (staticVerdict(statement.expression) === 'unreachable') return false;
    let fn = statement.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    if (fn && suppressedGate(fn, statement, localGates, true) === 'never') return false;
    let names = 0;
    walk(statement.expression, item => { if (ts.isIdentifier(item)) names++; });
    return names > 0 && ownedValue(statement.expression);
  }
  function outcomeNeutralGate(statement, branch) {
    const fns = contexts.functions(statement);
    if (branch && fns.some(fn => contexts.afterHook(fn)) && selfVerifyingBranch(branch)) return 'after-hook-cleanup';
    const handler = fns.find(fn => contexts.routeHandler(fn));
    if (handler && ts.isIfStatement(statement) && handlerDispatch(statement.expression, handler)) return 'mock-handler';
    return recheckedGate(statement);
  }
  walk(source, node => {
    if (ts.isIfStatement(node)) earlyReturnGate(node);
    if (ts.isIfStatement(node)) {
      const before = diagnostics.length, pending = [];
      const terminalSkip = skipsCurrentTest(node);
      if (!terminalSkip) booleanCondition(node, pending);
      const conditionEnd = diagnostics.length;
      // Calls into readable helper, page-object and custom-command bodies
      // count as assertions only under a UI state-read gate.
      const gateRead = stateRead(node.expression, localState);
      stateGate = gateRead === 'proven';
      const stored = storedMatchers(node);
      const thenAssertion = assertionIn(node.thenStatement, stored);
      const elseAssertion = Boolean(node.elseStatement && !ts.isIfStatement(node.elseStatement) && assertionIn(node.elseStatement, stored));
      stateGate = false;
      // A state read the scanner cannot prove over a branch that asserts only
      // through a readable helper or page-object method: the gate stays open.
      if (gateRead === 'unknown' && !thenAssertion && unresolvedUiRead(node.expression)) {
        const probe = diagnostics.length;
        stateGate = true;
        const gated = assertionIn(node.thenStatement);
        stateGate = false;
        diagnostics.length = probe;
        if (gated) diagnostic(node, '#5a asserting helper under an unresolved UI state read');
      }
      // pattern-reference #5a: a bypass needs an assertion on exactly one
      // path. A boolean-read gate whose branches hold no assertion (dismissing
      // an optional blocker) and an if/else asserting on both paths are not
      // candidates; this intentionally diverges from the legacy scanner.
      // "Assertion-free" must be proven: every call in the branch acts on a
      // proven Page or Locator, or is console output. An unresolved helper
      // (an imported screenshot check, say) may assert, so it keeps the gate.
      const actionOnly = branch => !branch || proveActionOnly(branch) || attachmentOnly(branch) || appendOnly(branch);
      // An else that throws on every path fails the test whenever the
      // asserting branch is skipped, so the condition gates nothing.
      const elseFails = thenAssertion && !elseAssertion && throwsOnEveryPath(node.elseStatement);
      const notBypass = terminalSkip || thenAssertion && elseAssertion || elseFails ||
        !thenAssertion && !elseAssertion && actionOnly(node.thenStatement) && actionOnly(node.elseStatement);
      const recorded = findings.length;
      if (!notBypass) for (const [anchor, variant] of pending) record(anchor, variant);
      // Also not a bypass: a gate fixed by literal test data that runs the
      // branch, or a branch that asserts the very value its condition tests.
      const selfChecking = thenAssertion && !node.elseStatement && selfCheckingCondition(node);
      if (thenAssertion && !elseAssertion && !elseFails && !reachableStaticCondition(node.expression) && !selfChecking && !alwaysTruthyCondition(node.expression) &&
          !helperParameterGate(node) && !projectGate(node.expression))
        record(node, 'conditional-assertion');
      else if (thenAssertion && elseAssertion && eitherOutcome(node)) record(node, 'either-outcome');
      else if (!thenAssertion) unboundAssertCandidate(node);
      // Neither the self-checking shape nor an if/else asserting on both paths
      // depends on what the condition evaluates to, so an unresolved awaited
      // condition source is not an open question there.
      // An awaited condition source only matters while it is open whether
      // the if gates an assertion; once a candidate or a proven non-bypass is
      // decided, what the condition evaluates to does not change the result.
      if (thenAssertion || elseAssertion || notBypass) {
        for (let index = conditionEnd - 1; index >= before; index--)
          if (diagnostics[index].message === AWAITED_CONDITION) diagnostics.splice(index, 1);
      }
      // Promote only a decided candidate whose analysis left no open question,
      // together with the condition-read anchors recorded for the same if.
      const gated = findings.at(-1);
      if (gated?.variant === 'conditional-assertion' && gated.start === node.getStart(source) &&
          diagnostics.length === before && !stored && confirmedGate(node)) {
        for (const finding of findings.slice(recorded)) {
          finding.disposition = 'confirmed';
          finding.evidence = { kind: 'state-read-gates-every-assertion' };
        }
      }
      if (gated?.variant === 'conditional-assertion' && gated.start === node.getStart(source) && gated.disposition === 'candidate' &&
          configurationCondition(node.expression))
        for (const finding of findings.slice(recorded)) demoteToReviewHint(finding, 'run-configuration-gate');
      if (gated?.variant === 'conditional-assertion' && gated.start === node.getStart(source) && gated.disposition === 'candidate') {
        const rule = outcomeNeutralGate(node, node.thenStatement);
        if (rule) for (const finding of findings.slice(recorded)) demoteToReviewHint(finding, rule);
      }
      if (gated?.variant === 'conditional-assertion' && gated.start === node.getStart(source) && gated.disposition === 'candidate' &&
          gated.severity === 'P0') {
        // Probes for a hint only: they never add open questions of their own.
        const mark = diagnostics.length;
        const rule = positiveNarrowingGuard(node) ? 'narrowed-after-assertion' : cypressQuerySubject(node) ? 'cypress-query-subject' :
          testDataGate(node) ? 'test-data-gate' : null;
        diagnostics.length = mark;
        if (rule) for (const finding of findings.slice(recorded)) demoteToReviewHint(finding, rule);
      }
      // A recorded IfStatement spans both branches, so its existing review
      // candidate already covers a proven else assertion. Retain diagnostics
      // for deferred analysis within either branch and for else-only gaps.
      if (elseAssertion && !thenAssertion)
        diagnostic(node.elseStatement, '#5a else-body assertion mapping is outside this legacy if-body slice');
    } else if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)) {
      // `ready && assert()` and `skip || assert()` both run the right side
      // only for some values of the left. A `||` is mostly a default value:
      // a probe that finds no assertion there adds no open question.
      const mark = diagnostics.length;
      stateGate = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && stateRead(node.left, localState) === 'proven';
      const asserts = assertionIn(node.right);
      stateGate = false;
      if (!asserts && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) diagnostics.length = mark;
      if (asserts) {
        record(node, 'logical-assertion');
        if (configurationCondition(node.left)) demoteToReviewHint(findings.at(-1), 'run-configuration-gate');
      }
    } else if (ts.isCallExpression(node) && (ts.isIdentifier(unwrap(node.expression)) ||
        ts.isPropertyAccessExpression(unwrap(node.expression)) && ts.isIdentifier(unwrap(unwrap(node.expression).expression)))) {
      parameterGateCall(node);
      if (!findings.length || findings.at(-1).start !== node.getStart(source)) callbackGateCall(node);
    } else if (ts.isConditionalExpression(node)) {
      const yes = assertionIn(node.whenTrue), no = assertionIn(node.whenFalse);
      if (yes || no) {
        record(node, 'ternary-assertion');
        if (configurationCondition(node.condition)) demoteToReviewHint(findings.at(-1), 'run-configuration-gate');
      }
    }
  });
  return { findings, diagnostics };
}
