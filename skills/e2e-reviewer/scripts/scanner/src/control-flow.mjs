// SPDX-License-Identifier: Apache-2.0
// Raw #3b and #11c candidates only. Scoped handlers remain candidates: their
// semantic adjudication belongs to review. A skip that records its reason (a
// literal reason argument, or a comment directly above or on the same line)
// is not #11c by the pattern contract, so it is not emitted.
import { sourceModel, unwrap, literalString, walk, isWritten, ts } from './source.mjs';

export function controlFlow(bytes, filename, { scope } = {}) {
  const { source, checker, diagnostics: parseErrors } = sourceModel(bytes, filename);
  const findings = [], diagnostics = [...parseErrors];
  if (diagnostics.length) return { findings, diagnostics };
  if (!scope) return { findings, diagnostics: [{ message: 'pinned scope is required for control-flow provenance' }] };

  function diagnostic(node, message) {
    const start = node.getStart(source);
    diagnostics.push({ start, length: node.end - start, message });
  }
  function cypressGlobal(node) {
    node = unwrap(node);
    const value = scope.cypressGlobal(filename, node);
    if (!value.complete) diagnostic(node, value.reasons.join('; '));
    return value.complete && ['cypress-runtime','cypress-test'].includes(value.kind);
  }
  function testRoot(node) {
    const value = scope.expression(filename, node);
    if (!value.complete) diagnostic(node, value.reasons.join('; '));
    return value.complete && ['playwright-test', 'cypress-test'].includes(value.kind);
  }
  function record(patternId, severity, node) {
    const start = node.expression.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId, severity, disposition: 'candidate', origin: 'ast',
      file: filename, line: position.line + 1, column: position.character + 1, start, end: node.end });
  }
  // The pattern contract clears a skip with a concrete reason: a non-empty
  // literal last argument (`test.skip(cond, 'why')`) or a comment on the
  // line above the statement or after it on the same line.
  function reasoned(node) {
    const last = node.arguments.length >= 2 ? unwrap(node.arguments[node.arguments.length - 1]) : null;
    if (last && (literalString(last) ?? '').trim()) return true;
    let statement = node;
    while (statement.parent && !ts.isExpressionStatement(statement) && !ts.isSourceFile(statement.parent) &&
      !ts.isBlock(statement.parent)) statement = statement.parent;
    const text = source.text;
    const leading = ts.getLeadingCommentRanges(text, statement.pos) ?? [];
    const startLine = source.getLineAndCharacterOfPosition(statement.getStart(source)).line;
    if (leading.some(range => source.getLineAndCharacterOfPosition(range.end).line >= startLine - 1 &&
      text.slice(range.pos, range.end).replace(/^\/\/|^\/\*|\*\/$/g, '').trim())) return true;
    const endLine = source.getLineAndCharacterOfPosition(statement.end).line;
    const trailing = ts.getTrailingCommentRanges(text, statement.end) ?? [];
    return trailing.some(range => source.getLineAndCharacterOfPosition(range.pos).line === endLine &&
      text.slice(range.pos, range.end).replace(/^\/\/|^\/\*|\*\/$/g, '').trim());
  }
  // A string literal, or a never-written const bound to one.
  function eventName(node) {
    node = unwrap(node);
    const literal = literalString(node);
    if (literal !== null || !ts.isIdentifier(node)) return literal;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true })) return null;
    return literalString(unwrap(declaration.initializer));
  }
  function exits(node, depth = 0) {
    if (depth > 32) return new Set(['unknown']);
    if (ts.isThrowStatement(node)) return new Set(['throw']);
    if (ts.isReturnStatement(node)) return new Set(['return']);
    // `this.skip()` / `test.skip()` ends the test as skipped: not a rethrow.
    if (ts.isExpressionStatement(node) && ts.isCallExpression(unwrap(node.expression)) &&
        ['skip', 'fixme'].includes(unwrap(unwrap(node.expression).expression)?.name?.text)) return new Set(['return']);
    if (ts.isIfStatement(node)) return new Set([
      ...exits(node.thenStatement, depth + 1),
      ...(node.elseStatement ? exits(node.elseStatement, depth + 1) : ['normal']),
    ]);
    if (ts.isBlock(node)) {
      let result = new Set(['normal']);
      for (const statement of node.statements) {
        if (!result.delete('normal')) break;
        result = new Set([...result, ...exits(statement, depth + 1)]);
      }
      return result;
    }
    if (ts.isExpressionStatement(node) || ts.isVariableStatement(node) || ts.isEmptyStatement(node)) return new Set(['normal']);
    return new Set(['unknown']);
  }
  // The contract-exempt handler shape: every path throws, except at most one
  // `if (<check of the error naming a regression>) return false;` allowlist.
  // Anything else stays a candidate for review.
  function rethrowsOutsideAllowlist(handler) {
    handler = unwrap(handler);
    if (!(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) || handler.asteriskToken ||
        handler.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword) || !ts.isBlock(handler.body)) return false;
    const parameter = handler.parameters[0];
    if (!parameter || !ts.isIdentifier(parameter.name)) return false;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    if (!symbol || isWritten(source, checker, symbol, { properties: true })) return false;
    const outcomes = exits(handler.body);
    if (outcomes.has('unknown') || outcomes.has('normal')) return false;
    const returns = [];
    (function visit(item) {
      if (item !== handler.body && ts.isFunctionLike(item)) return;
      if (ts.isReturnStatement(item)) returns.push(item);
      ts.forEachChild(item, visit);
    })(handler.body);
    if (!returns.length) return true;
    if (returns.length !== 1) return false;
    const [exit] = returns;
    if (!exit.expression || unwrap(exit.expression).kind !== ts.SyntaxKind.FalseKeyword) return false;
    let guard = exit.parent;
    if (ts.isBlock(guard) && guard.statements.length === 1) guard = guard.parent;
    if (!ts.isIfStatement(guard) || guard.elseStatement || guard.parent !== handler.body) return false;
    let readsError = false, named = false, broad = false;
    walk(guard.expression, item => {
      if (ts.isIdentifier(item) && checker.getSymbolAtLocation(item) === symbol) readsError = true;
      if (ts.isStringLiteral(item) || ts.isNoSubstitutionTemplateLiteral(item) || ts.isRegularExpressionLiteral(item)) named = named || item.text.length > 0;
      if (ts.isBinaryExpression(item) && item.operatorToken.kind === ts.SyntaxKind.BarBarToken) broad = true;
      if (item.kind === ts.SyntaxKind.TrueKeyword) broad = true;
    });
    return readsError && named && !broad;
  }
  // `const C = Cypress; C.on(...)` (a never-written const alias of the
  // global) and `window.Cypress.on(...)` in a proven Cypress file.
  const WINDOW_CYPRESS = Symbol('window.Cypress');
  function cypressReceiver(receiver) {
    receiver = unwrap(receiver);
    if (ts.isIdentifier(receiver) && !['cy', 'Cypress'].includes(receiver.text)) {
      const symbol = checker.getSymbolAtLocation(receiver);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true })) return receiver;
      const initial = unwrap(declaration.initializer);
      return ts.isIdentifier(initial) && ['cy', 'Cypress'].includes(initial.text) ? initial : receiver;
    }
    if (ts.isPropertyAccessExpression(receiver) && !receiver.questionDotToken && receiver.name.text === 'Cypress') {
      const host = unwrap(receiver.expression);
      if (!ts.isIdentifier(host) || !['window', 'globalThis'].includes(host.text) || checker.getSymbolAtLocation(host)) return receiver;
      const context = scope.framework(filename);
      if (!context.complete) { diagnostic(receiver, context.reasons.join('; ')); return null; }
      return context.frameworks.includes('cypress') ? WINDOW_CYPRESS : receiver;
    }
    return receiver;
  }
  walk(source, node => {
    if (!ts.isCallExpression(node)) return;
    const callee = unwrap(node.expression);
    if (ts.isIdentifier(callee)) {
      if (!node.questionDotToken && ['xit', 'xdescribe'].includes(callee.text) && cypressGlobal(callee) && !reasoned(node)) record('#11c', 'P2', node);
      return;
    }
    // `on`/`once` through a dot, an optional dot or a literal computed key.
    // Aliases of the method itself are not in this bounded surface.
    let receiver, method;
    if (ts.isPropertyAccessExpression(callee)) { receiver = unwrap(callee.expression); method = callee.name.text; }
    else if (ts.isElementAccessExpression(callee)) { receiver = unwrap(callee.expression); method = literalString(callee.argumentExpression); }
    else return;
    if (['on', 'once'].includes(method)) receiver = cypressReceiver(receiver);
    if (['on', 'once'].includes(method) && receiver && (receiver === WINDOW_CYPRESS || ts.isIdentifier(receiver) && ['cy', 'Cypress'].includes(receiver.text))) {
      if (receiver !== WINDOW_CYPRESS && !cypressGlobal(receiver)) return;
      const event = node.arguments.length ? eventName(node.arguments[0]) : null;
      if (event === null) { diagnostic(node, 'Cypress event name is not statically known'); return; }
      // Legacy's broad cy.on grep also emits unrelated events. Exclude those
      // known false positives explicitly; a dynamic name stays unresolved.
      if (event !== 'uncaught:exception') return;
      if (node.arguments.length < 2) { diagnostic(node, 'Cypress exception handler is missing'); return; }
      if (rethrowsOutsideAllowlist(node.arguments[1])) return;
      record('#3b', 'P0', node);
    } else if (node.questionDotToken || !ts.isPropertyAccessExpression(callee) || callee.questionDotToken) {
      return;
    } else if (['skip', 'fixme'].includes(method)) {
      if ((testRoot(receiver) || (ts.isIdentifier(receiver) && receiver.text === 'suite' && cypressGlobal(receiver))) && !reasoned(node)) {
        record('#11c', 'P2', node);
      }
    }
  });
  return { findings, diagnostics };
}
