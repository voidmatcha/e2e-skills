// SPDX-License-Identifier: Apache-2.0
// Bounded #3 inline .catch callbacks and direct assertion try statements.
// These are review candidates; broader propagation analysis remains diagnostic.
import { failureCollector } from './failure-collector.mjs';
import { pollingProof } from './polling-proof.mjs';
import { createReceivers } from './receivers.mjs';
import { isWritten, member, objectMutationTarget, unwrap, walkDirectCalls, walk, ts } from './source.mjs';
import { demoteToReviewHint } from './review-hints.mjs';
import { outcomeContexts } from './outcome-contexts.mjs';

export function catchHandlers(bytes, filename, { scope, waitTimeouts } = {}) {
  const receivers = createReceivers(bytes, filename, { scope });
  const { source, diagnostics: parseErrors } = receivers;
  const findings = [], diagnostics = [...parseErrors];
  if (diagnostics.length) return { findings, diagnostics };
  if (!scope) return { findings, diagnostics: [{ message: 'pinned scope is required for catch candidate file membership' }] };
  let relevant = false;
  // `promise[key](handler)` with `const key = 'catch'` (a never-written
  // const bound to the literal) is the same rejection handler.
  function constCatchKey(node) {
    node = unwrap(node);
    if (!ts.isElementAccessExpression(node) || !node.argumentExpression || !ts.isIdentifier(unwrap(node.argumentExpression))) return false;
    const symbol = receivers.checker.getSymbolAtLocation(unwrap(node.argumentExpression));
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer || !ts.isIdentifier(declaration.name) ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, receivers.checker, symbol, { properties: true })) return false;
    const value = unwrap(declaration.initializer);
    return (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) && value.text === 'catch';
  }
  walk(source, node => {
    if (ts.isTryStatement(node)) relevant = true;
    if (!ts.isCallExpression(node)) return;
    const access = member(unwrap(node.expression));
    if (constCatchKey(node.expression)) relevant = true;
    if (access?.name === 'catch' || access?.name === 'then' && node.arguments.length === 2 || access?.name === 'allSettled' &&
        ts.isIdentifier(unwrap(access.object)) && unwrap(access.object).text === 'Promise') relevant = true;
  });
  if (!relevant) return { findings, diagnostics };
  const framework = scope.framework(filename);
  if (!framework.complete) {
    uncertainFixtureCatches();
    return { findings, diagnostics: [{ message: framework.reasons.join('; ') }] };
  }
  const runtimeFramework = framework.frameworks.some(name => name === 'playwright' || name === 'cypress');
  function diagnostic(node, message) {
    const start = node.getStart(source);
    diagnostics.push({ start, length: node.end - start, message });
  }
  const supported = new Set();
  const { reportedCatch } = failureCollector(receivers);
  function proven(node, expected, receiver = false) {
    const value = receiver ? receivers.expression(node) : scope.expression(filename, node);
    if (!value.complete) diagnostic(node, value.reasons.join('; '));
    return value.complete && value.kind === expected;
  }
  function dot(node) {
    node = unwrap(node);
    return ts.isPropertyAccessExpression(node) && !node.questionDotToken ? node : null;
  }
  function plainBinding(node) {
    node = unwrap(node);
    const access = dot(node);
    return ts.isIdentifier(node) || (access && plainBinding(access.expression));
  }
  // Deliberately no helper traversal or inferred control flow: the try is a
  // direct statement in a proven test callback, containing an awaited known
  // hard Locator assertion. Custom matchers, soft and unawaited calls stay gaps.
  function registeredTest(callback, requireAsync = true) {
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
        callback.asteriskToken || requireAsync && !callback.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
        !ts.isCallExpression(callback.parent) || callback.parent.questionDotToken ||
        callback.parent.arguments.length !== 2 || callback.parent.arguments[1] !== callback ||
        !plainBinding(callback.parent.expression) ||
        !proven(callback.parent.expression, 'playwright-test')) return false;
    return true;
  }
  function directTestStatement(statement) {
    const callback = statement.parent?.parent;
    return statement.parent === callback?.body && registeredTest(callback);
  }
  function directAssertion(statement) {
    if (!directTestStatement(statement)) return false;
    if (statement.tryBlock.statements.length !== 1) return false;
    const line = statement.tryBlock.statements[0];
    if (!ts.isExpressionStatement(line) || !ts.isAwaitExpression(unwrap(line.expression))) return false;
    return hardLocatorAssertion(unwrap(unwrap(line.expression).expression));
  }
  function literalOption(node) {
    node = unwrap(node);
    return ts.isStringLiteral(node) || ts.isNumericLiteral(node) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(node.kind);
  }
  function assertionOptions(node, names) {
    node = unwrap(node);
    return ts.isObjectLiteralExpression(node) && node.properties.every(property =>
      ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      names.includes(property.name.text) && literalOption(property.initializer));
  }
  function matcherShape(call) {
    call = unwrap(call);
    if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments?.length) return null;
    const matcher = dot(call.expression);
    if (!matcher) return null;
    const args = call.arguments, name = matcher.name.text;
    const text = node => ts.isStringLiteral(unwrap(node)) || ts.isNoSubstitutionTemplateLiteral(unwrap(node)) ||
      ts.isRegularExpressionLiteral(unwrap(node));
    if (name === 'toBeVisible' && (args.length === 0 || args.length === 1 &&
        assertionOptions(args[0], ['timeout', 'visible']))) return matcher;
    if (name === 'toHaveText' && args.length >= 1 && args.length <= 2 && text(args[0]) &&
        (args.length === 1 || assertionOptions(args[1], ['timeout', 'ignoreCase', 'useInnerText']))) return matcher;
    if (name === 'toHaveAttribute' && args.length >= 2 && args.length <= 3 && ts.isStringLiteral(unwrap(args[0])) &&
        text(args[1]) && (args.length === 2 || assertionOptions(args[2], ['timeout', 'ignoreCase']))) return matcher;
    return null;
  }
  function hardLocatorAssertion(call, locator = node => proven(node, 'locator', true)) {
    const matcher = matcherShape(call);
    if (!matcher) return false;
    const expect = unwrap(matcher.expression);
    return ts.isCallExpression(expect) && !expect.questionDotToken && !expect.typeArguments?.length &&
      expect.arguments.length === 1 && plainBinding(expect.expression) && proven(expect.expression, 'expect', true) &&
      locator(expect.arguments[0]);
  }
  // A fallback navigation followed by the original URL wait proves a bounded
  // review shape, never a clean test: goto may replace the action under test.
  // Keep a source-linked candidate and the existing effective-timeout policy.
  function recoveredUrlWait(statement) {
    const clause = statement.catchClause;
    if (!clause || statement.finallyBlock || !directTestStatement(statement) ||
        statement.tryBlock.statements.length !== 1 || clause.block.statements.length !== 2) return false;
    function operation(line, name) {
      if (!ts.isExpressionStatement(line)) return null;
      const awaited = unwrap(line.expression);
      if (!ts.isAwaitExpression(awaited)) return null;
      const call = unwrap(awaited.expression);
      if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments?.length || call.arguments.length !== 1) return null;
      const access = dot(call.expression), argument = unwrap(call.arguments[0]);
      if (!access || access.name.text !== name || !ts.isIdentifier(access.expression) || !ts.isStringLiteral(argument)) return null;
      const symbol = receivers.checker.getSymbolAtLocation(access.expression);
      const proof = receivers.expression(access.expression);
      if (!symbol || !proof.complete || proof.kind !== 'page') return null;
      return { symbol, target: argument.text, call, name, object: access.expression };
    }
    const original = operation(statement.tryBlock.statements[0], 'waitForURL');
    const navigate = operation(clause.block.statements[0], 'goto');
    const retry = operation(clause.block.statements[1], 'waitForURL');
    if (!original || !navigate || !retry || original.symbol !== navigate.symbol ||
        original.symbol !== retry.symbol || original.target !== retry.target) return false;
    supported.add(clause);
    sourceCandidate(clause, 'try-url-recovery', 'fallback-navigation-rechecks-url', ['verify-required-test-outcome']);
    const timeout = effectiveTimeout(original);
    const inert = timeout.effective === 'none';
    const finding = findings.at(-1);
    finding.severity = inert ? 'P2' : 'P0';
    finding.triage = { shape: 'url-recovery', timeout: { ...timeout, ...(inert ? { inert: true } : {}) },
      hint: (inert ? 'no finite timeout: cannot swallow a timeout. ' :
        timeout.effective === 'unknown' ? 'Effective timeout unknown: establish a finite timeout before a silent-pass claim. ' : '') +
        'The fallback navigates and rechecks the same URL, but may replace the action under test. Verify that the original action still determines the required outcome; URL state alone is not independent verification.' };
    return true;
  }
  function directTry(statement) {
    const final = statement.finallyBlock;
    const cleanup = !statement.catchClause && final?.statements.length === 1 &&
      ts.isExpressionStatement(final.statements[0]) && unwrap(final.statements[0].expression);
    // A plain call's normal completion preserves a pending throw from any
    // try body; its own throw also fails the test. Keep registration proof,
    // and leave awaited, nested and control-flow cleanup shapes unresolved.
    if (cleanup && ts.isCallExpression(cleanup) && !cleanup.questionDotToken &&
        plainBinding(cleanup.expression) && directTestStatement(statement)) {
      supported.add(final); return;
    }
    if (!directAssertion(statement)) return;
    const emptyCatch = statement.catchClause && !statement.finallyBlock &&
      statement.catchClause.block.statements.length === 0 &&
      (!statement.catchClause.variableDeclaration || ts.isIdentifier(statement.catchClause.variableDeclaration.name));
    // The returned expression can itself throw/reject. Report the override
    // shape for review, never claim that the whole test necessarily passes.
    const finalReturn = !statement.catchClause && final?.statements.length === 1 &&
      ts.isReturnStatement(final.statements[0]) &&
      statement.parent?.parent && ts.isArrowFunction(statement.parent.parent);
    const catchBlock = statement.catchClause?.block;
    const directThrow = !final && catchBlock?.statements.length === 1 &&
      ts.isThrowStatement(catchBlock.statements[0]);
    // A direct throw does not discard an assertion rejection.
    if (directThrow) { supported.add(statement.catchClause); return; }
    if (!(emptyCatch || finalReturn)) return;
    const node = emptyCatch ? statement.catchClause : final;
    supported.add(node);
    const start = node.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'ast',
      variant: emptyCatch ? 'try-empty-catch' : 'finally-return', file: filename,
      line: position.line + 1, column: position.character + 1, start, end: node.end });
  }
  // Preserve source-linked handoffs from the shell scanner without claiming
  // runtime failure or whole-program propagation. Only the first direct try
  // statement supplies the gate; deferred bodies and nested tries cannot lend
  // their assertions to an enclosing catch. Following statements have no line
  // window, so a long try still pairs with its own catch.
  function dependentContext(statement) {
    if (directTestStatement(statement)) return true;
    const callback = statement.parent?.parent;
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
        callback.asteriskToken || statement.parent !== callback.body) return false;
    const parent = callback.parent;
    if (ts.isPropertyAssignment(parent) && parent.initializer === callback &&
        ts.isObjectLiteralExpression(parent.parent)) {
      const object = parent.parent, call = object.parent;
      const extension = ts.isCallExpression(call) && dot(call.expression);
      return Boolean(extension && extension.name.text === 'extend' && !call.questionDotToken &&
        call.arguments.length === 1 && call.arguments[0] === object &&
        plainBinding(extension.expression) && proven(extension.expression, 'playwright-test'));
    }
    if (!ts.isCallExpression(parent) || parent.questionDotToken ||
        parent.arguments.length !== 1 || parent.arguments[0] !== callback) return false;
    const then = dot(parent.expression), request = then && unwrap(then.expression);
    const wait = request && ts.isCallExpression(request) && dot(request.expression);
    if (!then || then.name.text !== 'then' || !wait || wait.name.text !== 'waitForRequest' ||
        request.questionDotToken || !proven(wait.expression, 'page', true)) return false;
    let enclosing = parent.parent;
    while (enclosing && !ts.isFunctionLike(enclosing)) enclosing = enclosing.parent;
    return registeredTest(enclosing);
  }
  function dependentGate(statement) {
    const first = statement.tryBlock.statements[0];
    if (!first || !ts.isExpressionStatement(first)) return false;
    let call = unwrap(first.expression);
    const awaited = ts.isAwaitExpression(call);
    if (awaited) call = unwrap(call.expression);
    if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments?.length) return false;
    const access = dot(call.expression);
    if (!access) return false;
    if (access.name.text === 'waitFor') return awaited && call.arguments.length <= 1 &&
      proven(access.expression, 'locator', true);
    if (awaited && hardLocatorAssertion(call)) return true;
    // A sync payload equality assertion can throw inside a request callback.
    // A poll assertion rejects only when awaited. Soft/custom matchers and
    // arbitrary expect factories stay outside this slice.
    const expectation = unwrap(access.expression);
    if (!ts.isCallExpression(expectation) || expectation.questionDotToken || expectation.typeArguments?.length ||
        expectation.arguments.length !== 1 || call.arguments.length !== 1) return false;
    const factory = dot(expectation.expression);
    if (factory?.name.text === 'poll') return awaited && access.name.text === 'toBe' &&
      plainBinding(factory.expression) && proven(factory.expression, 'expect', true);
    return access.name.text === 'toEqual' && plainBinding(expectation.expression) &&
      proven(expectation.expression, 'expect', true);
  }
  function logArgument(node) {
    node = unwrap(node);
    return ts.isIdentifier(node) || ts.isLiteralExpression(node) ||
      ts.isTemplateExpression(node) && node.templateSpans.every(span =>
        ts.isIdentifier(unwrap(span.expression)) || ts.isLiteralExpression(unwrap(span.expression)));
  }
  // The unbound global `console`, or `<w>.console` where `w` is the unbound
  // global window/globalThis or the window a Cypress `cy.window().then(win
  // => ...)` callback receives: a logger that never rethrows.
  function consoleObject(node) {
    node = unwrap(node);
    if (ts.isIdentifier(node)) return node.text === 'console' && !receivers.checker.getSymbolAtLocation(node);
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || node.name.text !== 'console') return false;
    const host = unwrap(node.expression);
    if (!ts.isIdentifier(host)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(host);
    if (!symbol) return ['window', 'globalThis'].includes(host.text);
    const declaration = symbol.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isParameter(declaration) || isWritten(source, receivers.checker, symbol)) return false;
    const fn = declaration.parent;
    if (fn.parameters[0] !== declaration || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !ts.isCallExpression(fn.parent) ||
        fn.parent.arguments[0] !== fn) return false;
    const then = member(unwrap(fn.parent.expression));
    const yielded = then?.name === 'then' && unwrap(then.object);
    const windowCall = yielded && ts.isCallExpression(yielded) && !yielded.arguments.length && member(unwrap(yielded.expression));
    const cy = windowCall?.name === 'window' && unwrap(windowCall.object);
    if (!cy || !ts.isIdentifier(cy) || cy.text !== 'cy') return false;
    const proof = scope.cypressGlobal(filename, cy);
    return proof.complete && proof.kind === 'cypress-runtime';
  }
  function loggingOnly(block) {
    return block.statements.every(statement => {
      if (!ts.isExpressionStatement(statement)) return false;
      const call = unwrap(statement.expression), access = ts.isCallExpression(call) && dot(call.expression);
      if (!access || call.questionDotToken || !['log', 'warn', 'error', 'info', 'debug'].includes(access.name.text) ||
          !consoleObject(access.expression)) return false;
      // Calling recovery code from a log argument is not logging-only.
      return call.arguments.every(logArgument);
    });
  }
  function dependentTry(statement) {
    const clause = statement.catchClause;
    if (!clause || supported.has(clause) || statement.finallyBlock ||
        !dependentContext(statement) || !dependentGate(statement)) return;
    const propagation = outcomes(clause.block);
    if (propagation.size === 1 && propagation.has('throw')) { supported.add(clause); return; }
    if ((clause.variableDeclaration && !ts.isIdentifier(clause.variableDeclaration.name)) ||
        !loggingOnly(clause.block)) return;
    supported.add(clause);
    const start = clause.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'ast',
      variant: 'try-dependent', file: filename, line: position.line + 1,
      column: position.character + 1, start, end: clause.end });
  }
  function sourceCandidate(clause, variant, kind, requirements) {
    const start = clause.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'ast',
      variant, file: filename, line: position.line + 1, column: position.character + 1, start, end: clause.end,
      evidence: { kind, requirements } });
  }
  // Unknown fixture packages cannot prove framework or Promise semantics.
  // Preserve only an exact aliased-expect/Locator empty-catch source shape
  // tied to a named test import and registration. Membership stays unknown.
  function uncertainFixtureCatches() {
    const bindings = new Map(), checker = receivers.checker;
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly ||
          !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text.startsWith('.')) continue;
      const named = statement.importClause?.namedBindings;
      if (!named || !ts.isNamedImports(named)) continue;
      for (const entry of named.elements) {
        const role = (entry.propertyName || entry.name).text, symbol = checker.getSymbolAtLocation(entry.name);
        if (entry.isTypeOnly || !['test', 'expect'].includes(role) || !symbol ||
            isWritten(source, checker, symbol, { properties: true })) continue;
        const proof = scope.expression(filename, entry.name);
        if (!proof.complete && proof.reasons.length && proof.reasons.every(reason => reason.startsWith('unsupported package/path alias:')))
          bindings.set(symbol, { role, module: statement.moduleSpecifier.text });
      }
    }
    const binding = node => ts.isIdentifier(unwrap(node)) && bindings.get(checker.getSymbolAtLocation(unwrap(node)));
    const registrations = new Map();
    for (const statement of source.statements) {
      if (!ts.isExpressionStatement(statement)) continue;
      const call = unwrap(statement.expression);
      if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 2) continue;
      const access = dot(call.expression), owner = binding(access?.name.text === 'only' ? access.expression : call.expression);
      const callback = call.arguments[1];
      if (owner?.role === 'test' && ts.isStringLiteral(call.arguments[0]) &&
          (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && !callback.asteriskToken)
        registrations.set(callback, owner.module);
    }
    if (!registrations.size) return;
    walkDirectCalls(source, node => {
      if (node.typeArguments?.length || node.arguments.length !== 1) return;
      const access = dot(node.expression), handler = node.arguments[0];
      if (!access || access.name.text !== 'catch' || !ts.isArrowFunction(handler) || handler.parameters.length ||
          handler.modifiers?.length || !ts.isBlock(handler.body) || handler.body.statements.length) return;
      const target = unwrap(access.expression);
      if (!ts.isCallExpression(target) || target.questionDotToken || target.typeArguments?.length) return;
      let line = node;
      if (ts.isAwaitExpression(line.parent)) line = line.parent;
      if (!ts.isExpressionStatement(line.parent)) return;
      line = line.parent;
      let accepted = false;
      {
        const callback = line.parent?.parent, module = registrations.get(callback), matcher = dot(target.expression);
        const expectation = matcher && unwrap(matcher.expression);
        if (!module || callback.body !== line.parent || !matcher || matcher.name.text !== 'toBeVisible' || target.arguments.length ||
            !ts.isCallExpression(expectation) || expectation.questionDotToken || expectation.typeArguments?.length || expectation.arguments.length !== 1) return;
        const expect = binding(expectation.expression), locator = unwrap(expectation.arguments[0]);
        const query = ts.isCallExpression(locator) && dot(locator.expression);
        if (expect?.role !== 'expect' || expect.module !== module || !query || query.name.text !== 'locator' ||
            locator.questionDotToken || locator.typeArguments?.length || locator.arguments.length !== 1 ||
            !ts.isStringLiteral(locator.arguments[0]) || !ts.isIdentifier(query.expression)) return;
        const symbol = checker.getSymbolAtLocation(query.expression), declarations = symbol?.declarations;
        const element = declarations?.length === 1 && declarations[0];
        accepted = Boolean(element && ts.isBindingElement(element) && (element.propertyName || element.name).text === 'page' &&
          ts.isObjectBindingPattern(element.parent) && ts.isParameter(element.parent.parent) &&
          element.parent.parent.parent === callback && !element.initializer && !element.dotDotDotToken &&
          !isWritten(source, checker, symbol, { properties: true }));
      }
      if (!accepted) return;
      const start = access.name.getStart(source), position = source.getLineAndCharacterOfPosition(start);
      findings.push({ patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'ast',
        variant: 'unresolved-fixture-empty-catch', file: filename, line: position.line + 1,
        column: position.character + 1, start, end: node.end,
        evidence: { kind: 'unresolved-fixture-empty-catch', requirements:
          ['verify-test-fixture-membership', 'verify-runtime-catch-contract', 'verify-required-test-outcome'] } });
    });
  }
  // Two source-linked response paths only: an awaited page.request.get().then
  // whose inline callback returns a hard ok() assertion, and a finished().then
  // callback over a same-test const response from await waitForResponse().
  // The local source link is evidence for review, not whole-program response
  // provenance or a claim that an endpoint/branch actually ran.
  function immutableSymbol(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return null;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    return symbol?.declarations?.length === 1 && !isWritten(source, receivers.checker, symbol, { properties: true })
      ? symbol : null;
  }
  // A detached rejection observer does not replace the original Promise.
  // Admit only a direct const Playwright wait plus adjacent await in the
  // same registered test; aliases, derived promises and races stay outside.
  function observedOriginalAwait(call) {
    const statement = call.parent;
    if (!ts.isExpressionStatement(statement) || statement.expression !== call ||
        !directTestStatement(statement) || call.questionDotToken) return false;
    const access = dot(call.expression), name = access && unwrap(access.expression);
    const symbol = name && immutableSymbol(name), declaration = symbol?.declarations[0];
    if (!declaration || !ts.isVariableDeclaration(declaration) ||
        !ts.isIdentifier(declaration.name) || !declaration.initializer ||
        !ts.isVariableDeclarationList(declaration.parent) || declaration.parent.declarations.length !== 1 ||
        !(declaration.parent.flags & ts.NodeFlags.Const) ||
        declaration.parent.parent.parent !== statement.parent) return false;
    const initial = unwrap(declaration.initializer), wait = ts.isCallExpression(initial) && dot(initial.expression);
    if (!wait || initial.questionDotToken || initial.typeArguments?.length ||
        !['waitForURL', 'waitForResponse', 'waitForRequest', 'waitForEvent'].includes(wait.name.text) ||
        !proven(wait.expression, 'page', true)) return false;
    const lines = statement.parent.statements, index = lines.indexOf(statement);
    // Keep the original declaration immediately before the observer. This
    // excludes intervening escapes or calls that could replace its methods.
    if (index < 1 || declaration.parent.parent !== lines[index - 1]) return false;
    const next = lines[index + 1];
    if (!next || !ts.isExpressionStatement(next)) return false;
    const awaited = unwrap(next.expression);
    return ts.isAwaitExpression(awaited) && immutableSymbol(awaited.expression) === symbol;
  }
  function inlineThen(call) {
    call = unwrap(call);
    if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments?.length || call.arguments.length !== 1) return null;
    const then = dot(call.expression), callback = call.arguments[0];
    if (!then || then.name.text !== 'then' || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
        callback.asteriskToken || callback.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return null;
    return { promise: unwrap(then.expression), callback };
  }
  function responseAssertion(node, responseSymbol, method, matcherName) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments?.length) return false;
    const matcher = dot(node.expression);
    if (!matcher || matcher.name.text !== matcherName ||
        (matcherName === 'toBeTruthy' ? node.arguments.length !== 0 :
          node.arguments.length !== 1 || !ts.isNumericLiteral(unwrap(node.arguments[0])))) return false;
    const expect = unwrap(matcher.expression);
    if (!ts.isCallExpression(expect) || expect.questionDotToken || expect.typeArguments?.length ||
        expect.arguments.length !== 1 || !plainBinding(expect.expression) || !proven(expect.expression, 'expect', true)) return false;
    const value = unwrap(expect.arguments[0]), read = ts.isCallExpression(value) && dot(value.expression);
    return Boolean(read && read.name.text === method && !value.questionDotToken && !value.typeArguments?.length &&
      value.arguments.length === 0 && immutableSymbol(read.expression) === responseSymbol);
  }
  function requestThenGate(statement) {
    if (!directTestStatement(statement) || statement.tryBlock.statements.length !== 1) return false;
    const line = statement.tryBlock.statements[0];
    if (!ts.isExpressionStatement(line) || !ts.isAwaitExpression(unwrap(line.expression))) return false;
    const chain = inlineThen(unwrap(unwrap(line.expression).expression));
    if (!chain || chain.callback.parameters.length !== 1) return false;
    const request = chain.promise, get = ts.isCallExpression(request) && dot(request.expression);
    const context = get && dot(get.expression);
    if (!context || context.name.text !== 'request' || get.name.text !== 'get' || request.questionDotToken ||
        request.typeArguments?.length || request.arguments.length !== 1 || !ts.isStringLiteral(unwrap(request.arguments[0])) ||
        !proven(context.expression, 'page', true)) return false;
    const parameter = chain.callback.parameters[0];
    if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken) return false;
    const symbol = immutableSymbol(parameter.name);
    if (!symbol) return false;
    let assertion = chain.callback.body;
    if (ts.isBlock(assertion)) {
      if (assertion.statements.length !== 1 || !ts.isReturnStatement(assertion.statements[0]) ||
          !assertion.statements[0].expression) return false;
      assertion = assertion.statements[0].expression;
    }
    return responseAssertion(assertion, symbol, 'ok', 'toBeTruthy');
  }
  function localConst(node, callback, before) {
    const symbol = immutableSymbol(node), declaration = symbol?.declarations[0];
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer || declaration.end > before ||
        !ts.isIdentifier(declaration.name) || !ts.isVariableDeclarationList(declaration.parent) ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(declaration.parent.parent) ||
        declaration.parent.parent.parent !== callback.body) return null;
    return declaration;
  }
  function waitedResponse(node, callback) {
    const response = localConst(node, callback, node.getStart(source));
    if (!response || !ts.isAwaitExpression(unwrap(response.initializer))) return null;
    const initializer = unwrap(unwrap(response.initializer).expression);
    const pending = localConst(initializer, callback, response.getStart(source));
    // Only the original two-binding form, or its direct await equivalent.
    const request = pending ? unwrap(pending.initializer) : initializer;
    const wait = ts.isCallExpression(request) && dot(request.expression);
    if (!wait || wait.name.text !== 'waitForResponse' || request.questionDotToken || request.typeArguments?.length ||
        request.arguments.length !== 1 || !ts.isStringLiteral(unwrap(request.arguments[0])) ||
        !proven(wait.expression, 'page', true)) return null;
    return immutableSymbol(node);
  }
  function finishedThenGate(statement) {
    const callback = statement.parent?.parent;
    if (!callback || statement.parent !== callback.body || callback.parameters?.length !== 0) return false;
    const call = callback.parent;
    if (!ts.isCallExpression(call)) return false;
    const chain = inlineThen(call);
    if (!chain || chain.callback !== callback) return false;
    const awaited = call.parent, line = awaited?.parent;
    if (!ts.isAwaitExpression(awaited) || !ts.isExpressionStatement(line) || !directTestStatement(line)) return false;
    const finished = chain.promise, method = ts.isCallExpression(finished) && dot(finished.expression);
    if (!method || method.name.text !== 'finished' || finished.questionDotToken || finished.typeArguments?.length ||
        finished.arguments.length !== 0) return false;
    const symbol = waitedResponse(method.expression, line.parent.parent);
    if (!symbol || statement.tryBlock.statements.length !== 1) return false;
    const first = statement.tryBlock.statements[0];
    return ts.isExpressionStatement(first) && responseAssertion(first.expression, symbol, 'status', 'toBe');
  }
  function responseTry(statement) {
    const clause = statement.catchClause;
    if (!clause || supported.has(clause) || statement.finallyBlock ||
        !(requestThenGate(statement) || finishedThenGate(statement))) return;
    const propagation = outcomes(clause.block);
    if (propagation.size === 1 && propagation.has('throw')) { supported.add(clause); return; }
    if (clause.variableDeclaration && !ts.isIdentifier(clause.variableDeclaration.name) || !loggingOnly(clause.block)) return;
    supported.add(clause);
    sourceCandidate(clause, 'try-response-chain', 'source-linked-response-chain',
      ['verify-response-chain-execution', 'verify-required-test-outcome']);
  }
  // A caught error is observed when a finally block collects it in a fresh
  // local array, used only for appends and a final soft empty-array check.
  function assertedCleanup(statement) {
    const clause = statement.catchClause, error = clause?.variableDeclaration?.name;
    if (!error || !ts.isIdentifier(error) || statement.finallyBlock || clause.block.statements.length !== 1) return false;
    const line = clause.block.statements[0];
    const push = ts.isExpressionStatement(line) && line.expression;
    const list = push && ts.isCallExpression(push) && !push.questionDotToken && dot(push.expression);
    if (!list || list.name.text !== 'push' || !ts.isIdentifier(list.expression) || push.arguments.length !== 1 ||
        !ts.isIdentifier(push.arguments[0]) || push.arguments[0].text !== error.text) return false;
    const checker = receivers.checker, symbol = checker.getSymbolAtLocation(list.expression);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.declarations.length !== 1 ||
        !decl.initializer || !ts.isArrayLiteralExpression(decl.initializer) || decl.initializer.elements.length) return false;
    const block = decl.parent.parent.parent;
    if (!ts.isBlock(block) || !ts.isTryStatement(block.parent) || block.parent.finallyBlock !== block ||
        block.statements[0] !== decl.parent.parent || !directTestStatement(block.parent)) return false;
    // Do not cross closures, deferred work or other exception handlers.
    for (let p = statement.parent; p !== block; p = p.parent) {
      if (!p || !(ts.isBlock(p) || ts.isIfStatement(p) || ts.isForOfStatement(p))) return false;
    }
    const last = block.statements.at(-1);
    const call = ts.isExpressionStatement(last) && last.expression;
    const matcher = call && ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
    if (!matcher || matcher.name.text !== 'toEqual' || call.arguments.length !== 1 ||
        !ts.isArrayLiteralExpression(call.arguments[0]) || call.arguments[0].elements.length) return false;
    const check = matcher.expression;
    const soft = ts.isCallExpression(check) && !check.questionDotToken && dot(check.expression);
    if (!soft || soft.name.text !== 'soft' || ![1, 2].includes(check.arguments.length) ||
        check.arguments.length === 2 && !ts.isStringLiteral(check.arguments[1]) ||
        !ts.isIdentifier(check.arguments[0]) || checker.getSymbolAtLocation(check.arguments[0]) !== symbol) return false;
    const owner = scope.expression(filename, soft.expression);
    if (!owner.complete || owner.kind !== 'playwright-expect') return false;
    let safe = true;
    walk(block, item => {
      if (ts.isReturnStatement(item) || ts.isBreakStatement(item) || ts.isContinueStatement(item) ||
          ts.isFunctionLike(item) || ts.isClassLike(item)) safe = false;
      if (!ts.isIdentifier(item) || item.text !== decl.name.text || item === decl.name || item === check.arguments[0]) return;
      const access = dot(item.parent);
      if (!access || access.expression !== item || access.name.text !== 'push' ||
          !ts.isCallExpression(access.parent) || access.parent.expression !== access) safe = false;
    });
    return safe;
  }
  // An after-hook can log a failed removal and continue. Retain a #3
  // review hint even if the success path clears the resource id.
  let stableLogger;
  // Only extend the source-level cleanup hint. String(error) can invoke
  // conversion hooks, just like interpolation, so it cannot prove propagation.
  let directStringUses;
  function cleanupInterpolation(value, caught) {
    if (logArgument(value)) return true;
    if (!caught || !ts.isTemplateExpression(value)) return false;
    const checker = receivers.checker, binding = checker.getSymbolAtLocation(caught);
    if (!binding || binding.declarations?.length !== 1 || !receivers.stablePrototypes()) return false;
    return value.templateSpans.every(({expression: part}) => {
      if (ts.isIdentifier(part) || ts.isLiteralExpression(part)) return true;
      if (!ts.isCallExpression(part) || part.questionDotToken || !ts.isIdentifier(part.expression) ||
          !receivers.ambientString(part.expression) || part.arguments.length !== 1 ||
          !ts.isIdentifier(part.arguments[0]) || checker.getSymbolAtLocation(part.arguments[0]) !== binding) return false;
      if (directStringUses === undefined) {
        directStringUses = true;
        walk(source, node => {
          if (ts.isIdentifier(node) && node.text === 'String' &&
              !(ts.isCallExpression(node.parent) && node.parent.expression === node && !node.parent.questionDotToken))
            directStringUses = false;
        });
      }
      return directStringUses;
    });
  }
  function hookLog(line, caught) {
    const call = ts.isExpressionStatement(line) && line.expression;
    const access = call && ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
    if (!access || !ts.isIdentifier(access.expression) || !consoleObject(access.expression) ||
        !['warn', 'log', 'error', 'info'].includes(access.name.text) || !call.arguments.every(arg => cleanupInterpolation(arg, caught))) return false;
    if (stableLogger === undefined) {
      stableLogger = true;
      walk(source, node => {
        if (!stableLogger) return;
        if (ts.isWithStatement(node)) stableLogger = false;
        if (!ts.isIdentifier(node)) return;
        if (['globalThis', 'global', 'self', 'window', 'eval'].includes(node.text)) stableLogger = false;
        if (node.text !== 'console') return;
        const prop = node.parent, use = prop.parent;
        if (!ts.isPropertyAccessExpression(prop) || prop.expression !== node ||
            !ts.isCallExpression(use) || use.expression !== prop) stableLogger = false;
      });
    }
    return stableLogger;
  }
  function simplePayload(payload) {
    let simple = ts.isObjectLiteralExpression(payload);
    walk(payload, item => {
      if (!(ts.isObjectLiteralExpression(item) || ts.isPropertyAssignment(item) ||
            ts.isShorthandPropertyAssignment(item) || ts.isIdentifier(item))) simple = false;
    });
    return simple;
  }
  function cleanupClient(node, fn) {
    const checker = receivers.checker, symbol = checker.getSymbolAtLocation(node);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || isWritten(source, checker, symbol, { properties: true })) return false;
    let isolated = true;
    walk(fn, ref => {
      if (!isolated || ref === decl.name || !ts.isIdentifier(ref)) return;
      const access = ref.parent;
      if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)
        isolated = false;
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref ||
          !ts.isCallExpression(access.parent) || access.parent.expression !== access ||
          ts.getContainingFunction(ref) !== fn) isolated = false;
    });
    if (!isolated) return false;
    if (ts.isBindingElement(decl)) return !decl.initializer && !decl.dotDotDotToken &&
      ts.isObjectBindingPattern(decl.parent) && decl.parent.parent === fn.parameters[0] &&
      !fn.parameters[0].initializer;
    if (!ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const) ||
        !decl.initializer || !ts.isNewExpression(decl.initializer) || !ts.isIdentifier(decl.initializer.expression) ||
        ts.getContainingFunction(decl) !== fn || decl.end >= node.getStart(source)) return false;
    const ctor = checker.getSymbolAtLocation(decl.initializer.expression);
    const spec = ctor?.declarations?.length === 1 && ctor.declarations[0];
    return spec && ts.isImportSpecifier(spec) && !spec.isTypeOnly && !spec.parent.parent.isTypeOnly &&
      !isWritten(source, checker, ctor, { properties: true });
  }
  function loggedRemoval(statement) {
    const clause = statement.catchClause, lines = statement.tryBlock.statements;
    const fn = ts.getContainingFunction(statement);
    if (!fn || clause.block.statements.length !== 1 ||
        clause.variableDeclaration && !ts.isIdentifier(clause.variableDeclaration.name) ||
        !lines.length || lines.length > 2 || !contexts.afterHook(fn) ||
        !hookLog(clause.block.statements[0], clause.variableDeclaration?.name)) return false;
    const first = lines[0];
    const call = ts.isExpressionStatement(first) && ts.isAwaitExpression(first.expression) && first.expression.expression;
    const access = call && ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
    if (!access || !ts.isIdentifier(access.expression) || checkingChain(call) ||
        !cleanupClient(access.expression, fn)) return false;
    const [arg, payload] = call.arguments;
    if (!arg || !ts.isIdentifier(arg)) return false;
    if (access.name.text === 'mutate') {
      if (call.arguments.length !== 2 || !ts.isObjectLiteralExpression(payload) ||
          !/^(?:DELETE|REMOVE)(?:_|[A-Z]|$)/.test(arg.text)) return false;
      if (!simplePayload(payload)) return false;
    } else if (call.arguments.length !== 1 || !/^(?:delete|remove)(?:[A-Z]|$)/.test(access.name.text)) return false;
    if (lines.length === 2 && !hookLog(lines[1])) {
      const reset = ts.isExpressionStatement(lines[1]) && lines[1].expression;
      const symbol = receivers.checker.getSymbolAtLocation(arg);
      if (!symbol || !reset || !ts.isBinaryExpression(reset) || reset.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          !ts.isIdentifier(reset.left) || receivers.checker.getSymbolAtLocation(reset.left) !== symbol ||
          reset.right.kind !== ts.SyntaxKind.NullKeyword) return false;
    }
    return true;
  }
  // A fixture may discard a cleanup error after handing its value to
  // Playwright. Require one direct awaited use and the same fs import
  // and temporary directory on both sides of the handoff.
  function fixtureTempCleanup(statement, fs, dir) {
    const fn = statement.parent.parent, checker = receivers.checker;
    if (!ts.isArrowFunction(fn) || fn.body !== statement.parent || !ts.isBlock(fn.body) ||
        !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
        fn.parameters.length !== 2 || !ts.isObjectBindingPattern(fn.parameters[0].name) ||
        !ts.isIdentifier(fn.parameters[1].name) || fn.parameters.some(p => p.initializer || p.dotDotDotToken)) return false;
    let entry = fn;
    if (ts.isArrayLiteralExpression(fn.parent)) {
      entry = fn.parent;
      const options = entry.elements[1];
      if (entry.elements.length !== 2 || entry.elements[0] !== fn || !ts.isObjectLiteralExpression(options) ||
          options.properties.length !== 1) return false;
      const prop = options.properties[0];
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || prop.name.text !== 'scope' ||
          !ts.isStringLiteral(prop.initializer) || !['test', 'worker'].includes(prop.initializer.text)) return false;
    }
    const field = entry.parent, object = field.parent, call = object.parent;
    if (!ts.isPropertyAssignment(field) || field.initializer !== entry || !ts.isIdentifier(field.name) ||
        !ts.isObjectLiteralExpression(object) || object.properties.length !== 1 ||
        !ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 ||
        call.arguments[0] !== object || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || call.expression.name.text !== 'extend' ||
        !ts.isIdentifier(call.expression.expression)) return false;
    const root = call.expression.expression, test = scope.expression(filename, root);
    if (!test.complete || test.kind !== 'playwright-test') return false;
    const testSymbol = checker.getSymbolAtLocation(root);
    const use = checker.getSymbolAtLocation(fn.parameters[1].name);
    const temp = checker.getSymbolAtLocation(dir);
    const decl = temp?.declarations?.length === 1 && temp.declarations[0];
    if (!testSymbol || !use || use.declarations?.length !== 1 || fs.declarations[0].namedBindings ||
        !decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.parent.parent !== fn.body ||
        !decl.initializer || !ts.isCallExpression(decl.initializer) || decl.initializer.questionDotToken ||
        decl.initializer.arguments.length !== 1 || ts.isSpreadElement(decl.initializer.arguments[0]) ||
        [testSymbol, use, temp].some(sym => isWritten(source, checker, sym, { properties: true }))) return false;
    const init = dot(decl.initializer.expression);
    if (!init || init.name.text !== 'mkdtempSync' || !ts.isIdentifier(init.expression) ||
        checker.getSymbolAtLocation(init.expression) !== fs) return false;
    let safe = true, calls = 0;
    walk(source, ref => {
      if (!safe || ts.isWithStatement(ref)) { safe = false; return; }
      if (ts.isStringLiteralLike(ref) && ['node:fs', 'fs'].includes(ref.text) &&
          ref !== fs.declarations[0].parent.moduleSpecifier) safe = false;
      if (!ts.isIdentifier(ref)) return;
      const parent = ref.parent;
      if (['eval', 'require', 'Function'].includes(ref.text) ||
          ts.isShorthandPropertyAssignment(parent) &&
          [fs, use, testSymbol].includes(checker.getShorthandAssignmentValueSymbol(parent))) safe = false;
      const symbol = checker.getSymbolAtLocation(ref);
      if (symbol === use && ref !== fn.parameters[1].name) {
        calls++;
        if (!ts.isCallExpression(parent) || parent.expression !== ref || parent.questionDotToken ||
            parent.arguments.length !== 1 || ts.isSpreadElement(parent.arguments[0]) ||
            !ts.isAwaitExpression(parent.parent) || !ts.isExpressionStatement(parent.parent.parent) ||
            parent.parent.parent.parent !== fn.body || parent.pos < decl.end || parent.end >= statement.pos) safe = false;
      }
      if (symbol === testSymbol && ref !== root && !ts.isImportSpecifier(parent)) safe = false;
      if (symbol !== fs || ref === fs.declarations[0].name) return;
      if (!ts.isPropertyAccessExpression(parent) || parent.expression !== ref || parent.questionDotToken ||
          !['mkdtempSync', 'rmSync', 'statSync', 'readFileSync', 'readdirSync', 'unlinkSync'].includes(parent.name.text) ||
          !ts.isCallExpression(parent.parent) || parent.parent.expression !== parent || parent.parent.questionDotToken) safe = false;
    });
    return safe && calls === 1;
  }
  // A final unlink can fail silently. Keep the cleanup review hint while
  // leaving the enclosing try/catch and finally to their own analysis.
  function terminalUnlink(statement, call, access) {
    const block = statement.parent, clause = statement.catchClause;
    if (access.name.text !== 'unlinkSync' || call.arguments.length !== 1 ||
        !ts.isBlock(block) || clause.variableDeclaration || clause.block.statements.length > 1 ||
        clause.block.statements.some(line => !hookLog(line) ||
          !line.expression.arguments.every(arg => ts.isStringLiteralLike(arg)))) return false;
    const parent = block.parent, last = block.statements.at(-1);
    const terminal = ts.isTryStatement(parent) && parent.finallyBlock === block &&
      last === statement && parent.parent.statements?.at(-1) === parent && directTestStatement(parent);
    const exiting = ts.isCatchClause(parent) && directTestStatement(parent.parent) &&
      !parent.parent.finallyBlock && block.statements.at(-2) === statement &&
      ts.isReturnStatement(last) && !last.expression;
    if (!terminal && !exiting) return false;
    const checker = receivers.checker, arg = call.arguments[0];
    if (!ts.isIdentifier(arg) || !exceptionText(arg)) return false;
    const symbol = checker.getSymbolAtLocation(access.expression);
    const binding = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!binding || !ts.isImportClause(binding) || binding.isTypeOnly || binding.namedBindings ||
        !ts.isImportDeclaration(binding.parent) || !['fs','node:fs'].includes(binding.parent.moduleSpecifier.text) ||
        isWritten(source, checker, symbol, { properties: true })) return false;
    let isolated = true;
    walk(source, item => {
      if (!isolated || item === binding.name) return;
      if (ts.isWithStatement(item) || item.kind === ts.SyntaxKind.ImportKeyword ||
          ts.isStringLiteralLike(item) && item !== binding.parent.moduleSpecifier &&
          ['fs', 'node:fs'].includes(item.text)) isolated = false;
      if (!ts.isIdentifier(item)) return;
      if (['require','eval','Function','globalThis','global','process'].includes(item.text)) isolated = false;
      if (item.text !== binding.name.text) return;
      const use = item.parent;
      if (checker.getSymbolAtLocation(item) !== symbol || !ts.isPropertyAccessExpression(use) ||
          use.expression !== item || use.questionDotToken ||
          !['existsSync','readFileSync','unlinkSync'].includes(use.name.text) ||
          !ts.isCallExpression(use.parent) || use.parent.expression !== use || use.parent.questionDotToken) isolated = false;
    });
    return isolated;
  }
  // A rejection inside a sequential loop reaches its outer catch before
  // the next item. This is a control-flow candidate, not a claim that
  // multiple items exist or that the operation is required.
  function setupIteration(lines, fn) {
    if (lines.length !== 2) return false;
    const [first, loop] = lines;
    if (!ts.isVariableStatement(first) || !ts.isForOfStatement(loop) || loop.awaitModifier ||
        !ts.isVariableDeclarationList(loop.initializer) || !ts.isIdentifier(loop.expression)) return false;
    const checker = receivers.checker;
    function binding(list) {
      const decl = list.flags & ts.NodeFlags.Const && list.declarations.length === 1 && list.declarations[0];
      const key = decl && ts.isIdentifier(decl.name) && checker.getSymbolAtLocation(decl.name);
      return key?.declarations?.length === 1 ? decl : null;
    }
    const batch = binding(first.declarationList), item = binding(loop.initializer);
    if (!batch || !batch.initializer || !ts.isAwaitExpression(batch.initializer) ||
        checker.getSymbolAtLocation(batch.name) !== checker.getSymbolAtLocation(loop.expression) ||
        !item || item.initializer) return false;
    const read = batch.initializer.expression;
    const origin = ts.isCallExpression(read) && !read.questionDotToken && !read.arguments.length && dot(read.expression);
    if (!origin || !ts.isIdentifier(origin.expression) || checkingChain(read) ||
        !cleanupClient(origin.expression, fn)) return false;
    const client = checker.getSymbolAtLocation(origin.expression);
    const key = checker.getSymbolAtLocation(item.name);
    const field = node => ts.isPropertyAccessExpression(node) && !node.questionDotToken &&
      ts.isIdentifier(node.expression) && checker.getSymbolAtLocation(node.expression) === key;
    let step = loop.statement;
    while (ts.isBlock(step) && step.statements.length === 1) step = step.statements[0];
    if (ts.isIfStatement(step)) {
      const test = step.expression;
      if (step.elseStatement || !ts.isBinaryExpression(test) ||
          ![ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(test.operatorToken.kind) ||
          !field(test.left) || !(ts.isIdentifier(test.right) || ts.isLiteralExpression(test.right))) return false;
      step = step.thenStatement;
      if (ts.isBlock(step) && step.statements.length === 1) step = step.statements[0];
    }
    const op = ts.isExpressionStatement(step) && ts.isAwaitExpression(step.expression) && step.expression.expression;
    const access = op && ts.isCallExpression(op) && !op.questionDotToken && dot(op.expression);
    return Boolean(access && ts.isIdentifier(access.expression) && checker.getSymbolAtLocation(access.expression) === client &&
      !checkingChain(op) && op.arguments.length === 1 && field(op.arguments[0]));
  }
  // A rejected await skips the assignment. In a setup hook the next
  // test may see an old value even when the warning completed normally.
  // No claim about what the client does or whether the setup is required.
  function loggedSetup(statement) {
    const clause = statement.catchClause, lines = statement.tryBlock.statements;
    if (!clause || statement.finallyBlock || supported.has(clause) || !lines.length ||
        clause.block.statements.length !== 1 || !clause.variableDeclaration ||
        !ts.isIdentifier(clause.variableDeclaration.name) || !ts.isBlock(statement.parent)) return false;
    const fn = statement.parent.parent;
    if (!fn || !ts.isArrowFunction(fn) || fn.body !== statement.parent ||
        !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    const site = contexts.site(fn);
    if (!site || site.index !== 0 || site.call.arguments.length !== 1) return false;
    const hook = dot(site.call.expression);
    if (!hook || !['beforeEach', 'beforeAll'].includes(hook.name.text) || !ts.isIdentifier(hook.expression)) return false;
    const runner = scope.expression(filename, hook.expression), checker = receivers.checker;
    const test = checker.getSymbolAtLocation(hook.expression);
    if (!runner.complete || runner.kind !== 'playwright-test' || !test ||
        isWritten(source, checker, test, { properties: true }) || !receivers.stablePrototypes() ||
        !hookLog(clause.block.statements[0], clause.variableDeclaration.name)) return false;
    const slots = new Set();
    const iteration = setupIteration(lines, fn);
    if (!iteration) for (const line of lines) {
      const write = ts.isExpressionStatement(line) && line.expression;
      if (!write || !ts.isBinaryExpression(write) || write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          !ts.isIdentifier(write.left) || !ts.isAwaitExpression(write.right)) return false;
      const slot = checker.getSymbolAtLocation(write.left);
      const decl = slot?.declarations?.length === 1 && slot.declarations[0];
      if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
          !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Let) ||
          decl.end >= fn.getStart(source) || slots.has(slot)) return false;
      slots.add(slot);
      const call = write.right.expression;
      const access = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
      if (!access || !ts.isIdentifier(access.expression) || checkingChain(call) ||
          !cleanupClient(access.expression, fn)) return false;
      let direct = true;
      for (const arg of call.arguments) walk(arg, node => {
        if (ts.isFunctionLike(node) || ts.isSpreadElement(node) || ts.isAwaitExpression(node) ||
            ts.isIdentifier(node) && ['assert', 'expect', 'should', 'skip', 'fixme'].includes(node.text)) direct = false;
      });
      if (!direct) return false;
    }
    // A fallback, postcondition or explicit exit needs separate analysis.
    let open = true;
    for (const next of fn.body.statements.slice(fn.body.statements.indexOf(statement) + 1)) {
      walk(next, node => {
        const nestedControl = ts.isReturnStatement(node) || ts.isIfStatement(node);
        if (nestedControl && ts.getContainingFunction(node) === fn || ts.isThrowStatement(node) ||
            ts.isIdentifier(node) && (slots.has(checker.getSymbolAtLocation(node)) ||
              ts.isShorthandPropertyAssignment(node.parent) && slots.has(checker.getShorthandAssignmentValueSymbol(node.parent)) ||
              ['assert', 'expect', 'skip', 'fixme'].includes(node.text))) open = false;
      });
    }
    if (!open) return false;
    supported.add(clause);
    if (iteration) sourceCandidate(clause, 'try-setup-loop', 'logged-setup-iteration',
      ['verify-rejection-reachability', 'verify-skipped-iterations', 'verify-required-test-outcome']);
    else sourceCandidate(clause, 'try-setup', 'logged-setup-rejection',
      ['verify-rejection-reachability', 'verify-setup-postcondition', 'verify-required-test-outcome']);
    return true;
  }
  function cleanupTry(statement) {
    const clause = statement.catchClause;
    if (!clause || supported.has(clause) || statement.finallyBlock) return;
    if (loggedRemoval(statement)) {
      supported.add(statement.catchClause);
      sourceCandidate(statement.catchClause, 'try-cleanup', 'discarded-cleanup-error', ['verify-cleanup-outcome']);
      demoteToReviewHint(findings.at(-1), 'after-hook-cleanup');
      return true;
    }
    if (statement.tryBlock.statements.length !== 1) return;
    const line = statement.tryBlock.statements[0];
    if (!ts.isExpressionStatement(line)) return;
    const awaited = ts.isAwaitExpression(line.expression);
    const call = awaited ? line.expression.expression : line.expression;
    const access = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
    if (!access || !ts.isIdentifier(access.expression)) return;
    if (awaited && assertedCleanup(statement)) { supported.add(clause); return true; }
    let rule;
    if (!awaited && terminalUnlink(statement, call, access)) rule = 'discarded-fallback';
    else if (clause.variableDeclaration || clause.block.statements.length) return;
    else if (awaited && access.name.text === 'mutate') {
      const fn = ts.getContainingFunction(statement);
      if (!fn || call.arguments.length !== 2 || !ts.isIdentifier(call.arguments[0]) ||
          !ts.isObjectLiteralExpression(call.arguments[1]) || !contexts.afterHook(fn)) return;
      if (!simplePayload(call.arguments[1])) return;
      rule = 'after-hook-cleanup';
    } else if (!awaited && access.name.text === 'rmSync' && call.arguments.length === 2 &&
        ts.isIdentifier(call.arguments[0]) && ts.isObjectLiteralExpression(call.arguments[1])) {
      const options = call.arguments[1].properties;
      if (options.length !== 2 || !['recursive','force'].every(key => options.some(item => ts.isPropertyAssignment(item) &&
          ts.isIdentifier(item.name) && item.name.text === key && item.initializer.kind === ts.SyntaxKind.TrueKeyword))) return;
      const symbol = receivers.checker.getSymbolAtLocation(access.expression);
      const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
      if (!decl || !ts.isImportClause(decl) || decl.isTypeOnly || !ts.isImportDeclaration(decl.parent) ||
          !['fs','node:fs'].includes(decl.parent.moduleSpecifier.text) ||
          isWritten(source, receivers.checker, symbol, { properties: true }) ||
          !ts.isBlock(statement.parent) || statement.parent.statements.at(-1) !== statement ||
          !(directTestStatement(statement) || fixtureTempCleanup(statement, symbol, call.arguments[0]))) return;
      rule = 'discarded-fallback';
    } else return;
    supported.add(clause);
    sourceCandidate(clause, 'try-cleanup', 'discarded-cleanup-error', ['verify-cleanup-outcome']);
    demoteToReviewHint(findings.at(-1), rule);
    return true;
  }
  // A failed filesystem probe retries; the only successful return follows
  // a fresh stat and comparison. Exhausting the loop always throws.
  const nativeUtilityCall = pollingProof(source, receivers.checker);
  function fileStatRetry(statement) {
    const clause = statement.catchClause, block = statement.parent;
    if (!clause || clause.variableDeclaration || clause.block.statements.length || statement.finallyBlock ||
        !ts.isBlock(block) || block.statements.length !== 2 || block.statements[0] !== statement) return false;
    const loop = block.parent, fn = ts.getContainingFunction(statement);
    if (!ts.isWhileStatement(loop) || loop.statement !== block || !fn || fn.asteriskToken ||
        !fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword) || !ts.isBlock(fn.body) ||
        loop.parent !== fn.body || fn.body.statements.at(-2) !== loop ||
        !ts.isThrowStatement(fn.body.statements.at(-1))) return false;
    const lines = statement.tryBlock.statements;
    if (lines.length !== 2 || !ts.isVariableStatement(lines[0]) ||
        !(lines[0].declarationList.flags & ts.NodeFlags.Const) || lines[0].declarationList.declarations.length !== 1) return false;
    const declaration = lines[0].declarationList.declarations[0];
    if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return false;
    const call = unwrap(declaration.initializer), access = ts.isCallExpression(call) && dot(call.expression);
    if (!access || call.questionDotToken || call.typeArguments?.length || call.arguments.length !== 1 ||
        !(ts.isIdentifier(call.arguments[0]) || ts.isStringLiteral(call.arguments[0])) || access.name.text !== 'statSync' ||
        !ts.isIdentifier(access.expression)) return false;
    const checker = receivers.checker;
    if (!nativeUtilityCall(call)) return false;
    const branch = lines[1], condition = ts.isIfStatement(branch) && unwrap(branch.expression);
    const field = condition && ts.isBinaryExpression(condition) && dot(condition.left);
    if (!field || branch.elseStatement || condition.operatorToken.kind !== ts.SyntaxKind.GreaterThanToken ||
        field.name.text !== 'mtimeMs' || !ts.isIdentifier(field.expression) ||
        checker.getSymbolAtLocation(field.expression) !== checker.getSymbolAtLocation(declaration.name) ||
        !ts.isIdentifier(condition.right) || !ts.isReturnStatement(branch.thenStatement) || branch.thenStatement.expression) return false;
    const delay = block.statements[1];
    const awaited = ts.isExpressionStatement(delay) && ts.isAwaitExpression(delay.expression) && delay.expression.expression;
    if (!awaited || !ts.isNewExpression(awaited) || !ts.isIdentifier(awaited.expression) || awaited.expression.text !== 'Promise' ||
        checker.getSymbolAtLocation(awaited.expression) || awaited.arguments?.length !== 1) return false;
    const executor = awaited.arguments[0];
    if (!ts.isArrowFunction(executor) || !ts.isCallExpression(executor.body) ||
        !nativeUtilityCall(executor.body, true)) return false;
    supported.add(clause);
    return true;
  }
  function eventComparison(predicate) {
    if (!ts.isArrowFunction(predicate) || predicate.modifiers?.length || predicate.parameters.length !== 1) return false;
    const param = predicate.parameters[0], body = unwrap(predicate.body);
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken ||
        !ts.isBinaryExpression(body) || body.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
        !ts.isStringLiteralLike(body.right)) return false;
    const field = dot(body.left);
    return field && ts.isIdentifier(field.expression) &&
      receivers.checker.getSymbolAtLocation(field.expression) === receivers.checker.getSymbolAtLocation(param.name);
  }
  // A private helper can forward a list through synchronous returns or
  // awaited async calls. Follow only direct, unique returns. Each caller
  // must bind the result itself or return it unchanged.
  function recordBindings(fn, seen = new Set()) {
    if (seen.has(fn) || seen.size >= 8 || !ts.isFunctionDeclaration(fn) || !fn.body ||
        fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return null;
    const calls = receivers.helperCalls(fn);
    if (!calls?.length) return null;
    seen.add(fn);
    const bindings = [];
    for (const call of calls) {
      if (call.arguments.length !== fn.parameters.length || call.arguments.some(ts.isSpreadElement)) return null;
      const async = fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword);
      if (async && !ts.isAwaitExpression(call.parent)) return null;
      const value = async ? call.parent : call, parent = value.parent;
      if (async && ts.isExpressionStatement(parent) && directTestStatement(parent)) continue;
      if (ts.isVariableDeclaration(parent) && parent.initializer === value && ts.isIdentifier(parent.name) &&
          parent.parent.flags & ts.NodeFlags.Const && parent.parent.declarations.length === 1 &&
          ts.isVariableStatement(parent.parent.parent) && directTestStatement(parent.parent.parent)) {
        bindings.push(parent);
        continue;
      }
      if (!ts.isReturnStatement(parent) || parent.expression !== value) return null;
      const owner = ts.getContainingFunction(parent);
      if (!owner || owner.body !== parent.parent || owner.body.statements.at(-1) !== parent ||
          !owner.body.statements.slice(0,-1).every(s => ts.isVariableStatement(s) || ts.isExpressionStatement(s))) return null;
      const next = recordBindings(owner, seen);
      if (!next) return null;
      bindings.push(...next);
    }
    return bindings;
  }
  // A singleton on success and an empty list on failure remove exactly
  // the failed item from a flatMap. Only track a local string pipeline.
  function flatRecord(statement) {
    const clause = statement.catchClause, cb = statement.parent.parent;
    if (!clause || clause.variableDeclaration || statement.finallyBlock || !cb || !ts.isArrowFunction(cb) ||
        cb.body !== statement.parent || cb.body.statements.length !== 1 || !receivers.stablePrototypes()) return false;
    function parameter(fn) {
      if (fn.parameters.length !== 1 || fn.modifiers?.length) return null;
      const p = fn.parameters[0];
      return ts.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken &&
        receivers.checker.getSymbolAtLocation(p.name);
    }
    function same(id, symbol) {
      return symbol && ts.isIdentifier(id) && receivers.checker.getSymbolAtLocation(id) === symbol;
    }
    function receiver(call, method, count = 1) {
      if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments ||
          call.arguments.length !== count || call.arguments.some(ts.isSpreadElement)) return null;
      const access = dot(call.expression);
      return access?.name.text === method ? access.expression : null;
    }
    function array(block) {
      const [line] = block.statements;
      return block.statements.length === 1 && ts.isReturnStatement(line) && line.expression &&
        ts.isArrayLiteralExpression(line.expression) ? line.expression.elements : null;
    }
    const items = array(statement.tryBlock);
    if (items?.length !== 1 || array(clause.block)?.length !== 0) return false;
    const parse = unwrap(items[0]);
    if (!receivers.nativeParse(parse) || !receivers.isolatedBuiltin('JSON')) return false;
    const input = parse.arguments[0], row = receiver(input, 'trim', 0) || input;
    const text = receiver(row, 'slice');
    if (text) {
      const offset = row.arguments[0], length = dot(offset);
      if (!ts.isNumericLiteral(offset) && !(length?.name.text === 'length' && ts.isStringLiteralLike(length.expression))) return false;
    }
    if (!same(text || row, parameter(cb))) return false;
    const flat = cb.parent;
    let chain = receiver(flat, 'flatMap');
    if (!chain || flat.arguments[0] !== cb || !ts.isReturnStatement(flat.parent)) return false;
    const fn = ts.getContainingFunction(flat);
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.parent !== source || fn.body !== flat.parent.parent ||
        fn.body.statements.length !== 1 || !parameter(fn)) return false;
    for (const [op, method] of [['filter','startsWith'], ['map','trim']]) {
      const prev = receiver(chain, op);
      if (!prev) continue;
      const arg = chain.arguments[0];
      if (!ts.isArrowFunction(arg)) return false;
      const id = receiver(arg.body, method, op === 'map' ? 0 : 1);
      if (!id || !same(id, parameter(arg)) || op === 'filter' && !ts.isStringLiteralLike(arg.body.arguments[0])) return false;
      chain = prev;
    }
    const raw = receiver(chain, 'split');
    if (!raw || !same(raw, parameter(fn)) || !ts.isStringLiteralLike(chain.arguments[0])) return false;
    return recordBindings(fn)?.some(decl => recordAbsence(decl, clause, true)) ?? false;
  }
  function recordAbsence(decl, clause, strict = false) {
    const checker = receivers.checker;
    const binding = checker.getSymbolAtLocation(decl.name), body = decl.parent.parent.parent;
    if (!binding || isWritten(source, checker, binding, { properties: true })) return false;
    for (const line of body.statements) {
      if (line.pos < decl.end || !ts.isExpressionStatement(line)) continue;
      const match = line.expression, method = ts.isCallExpression(match) && dot(match.expression);
      if (!method || match.questionDotToken || method.name.text !== 'toBe' || match.arguments.length !== 1 ||
          match.arguments[0].kind !== ts.SyntaxKind.FalseKeyword) continue;
      const check = method.expression;
      if (!ts.isCallExpression(check) || check.questionDotToken || ![1,2].includes(check.arguments.length) ||
          !ts.isIdentifier(check.expression)) continue;
      const read = check.arguments[0], some = ts.isCallExpression(read) && dot(read.expression);
      if (!some || some.name.text !== 'some' || read.questionDotToken || read.arguments.length !== 1 ||
          !eventComparison(read.arguments[0]) || !ts.isIdentifier(some.expression) ||
          checker.getSymbolAtLocation(some.expression) !== binding) continue;
      const matcher = scope.expression(filename, check.expression);
      if (!matcher.complete || matcher.kind !== 'playwright-expect') continue;
      let intact = true;
      walk(body, item => {
        if (!ts.isIdentifier(item) || item === decl.name || item === some.expression || item.pos >= line.end) return;
        const prop = item.parent;
        if (ts.isShorthandPropertyAssignment(prop) && checker.getShorthandAssignmentValueSymbol(prop) === binding)
          intact = false;
        if (checker.getSymbolAtLocation(item) !== binding) return;
        if (!ts.isPropertyAccessExpression(prop) || prop.expression !== item || prop.questionDotToken ||
            !['find', 'filter', 'some'].includes(prop.name.text) || !ts.isCallExpression(prop.parent) ||
            prop.parent.expression !== prop || prop.parent.arguments.length !== 1 ||
            !ts.isArrowFunction(prop.parent.arguments[0]) || prop.parent.arguments[0].parameters.length !== 1 ||
            strict && (prop.parent.questionDotToken || !eventComparison(prop.parent.arguments[0]))) intact = false;
      });
      if (!intact) continue;
      supported.add(clause);
      sourceCandidate(clause, 'try-dropped-record', 'parsed-record-absence',
        ['verify-runtime-binding', 'verify-catch-propagation', 'verify-helper-callers', 'verify-required-test-outcome']);
      return true;
    }
    return false;
  }
  // A failed parse skips an append. An absence check over the returned
  // list can therefore pass on incomplete data. No assumption about the
  // wire format, actual lost events, or other checks in the test.
  function droppedRecord(statement) {
    const clause = statement.catchClause, loop = statement.parent.parent;
    if (!clause || statement.finallyBlock || clause.variableDeclaration || clause.block.statements.length ||
        !ts.isBlock(statement.parent) || !ts.isForOfStatement(loop) || loop.statement !== statement.parent ||
        loop.statement.statements.at(-1) !== statement ||
        loop.awaitModifier) return false;
    const fn = ts.getContainingFunction(statement), checker = receivers.checker;
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.parent !== source || loop.parent !== fn.body) return false;
    const lines = statement.tryBlock.statements;
    let append = lines[0], parse;
    if (lines.length === 2 && ts.isVariableStatement(append) &&
        append.declarationList.declarations.length === 1 && ts.isIfStatement(lines[1]) && !lines[1].elseStatement) {
      const decl = append.declarationList.declarations[0];
      if (!decl.initializer || !ts.isIdentifier(decl.name) || !ts.isCallExpression(lines[1].expression) ||
          lines[1].expression.arguments.length !== 1 || !ts.isIdentifier(lines[1].expression.arguments[0]) ||
          checker.getSymbolAtLocation(lines[1].expression.arguments[0]) !== checker.getSymbolAtLocation(decl.name)) return false;
      parse = decl.initializer;
      append = lines[1].thenStatement;
    } else if (lines.length !== 1) return false;
    const push = ts.isExpressionStatement(append) && append.expression;
    const access = push && ts.isCallExpression(push) && dot(push.expression);
    if (!access || access.name.text !== 'push' || !ts.isIdentifier(access.expression) || push.arguments.length !== 1) return false;
    // jsonRecords checks the fresh array, native one-argument parse,
    // optional pure shape predicate, and all references to the accumulator.
    if (parse && (!ts.isIdentifier(push.arguments[0]) ||
        checker.getSymbolAtLocation(push.arguments[0]) !== checker.getSymbolAtLocation(lines[0].declarationList.declarations[0].name)))
      return false;
    parse = unwrap(parse || push.arguments[0]);
    if (!ts.isCallExpression(parse) || parse.arguments.length !== 1 || !ts.isIdentifier(parse.arguments[0])) return false;
    for (const call of receivers.helperCalls(fn) ?? []) {
      const decl = call.parent;
      if (!ts.isVariableDeclaration(decl) || decl.initializer !== call || !ts.isIdentifier(decl.name) ||
          !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.declarations.length !== 1 ||
          !ts.isVariableStatement(decl.parent.parent) || !directTestStatement(decl.parent.parent)) continue;
      const result = receivers.jsonRecords(call);
      if (!result || checker.getSymbolAtLocation(result) !== checker.getSymbolAtLocation(access.expression)) continue;
      if (recordAbsence(decl, clause)) return true;
    }
    return false;
  }
  // A request-count assertion observes only the records that survived
  // parsing. A malformed extra request can be lost. Whether it should have
  // counted is a review question, not a confirmed failure.
  function requestRecordCount(statement) {
    const clause = statement.catchClause, callback = ts.getContainingFunction(statement);
    if (!clause || statement.finallyBlock || clause.variableDeclaration || clause.block.statements.length ||
        !callback || !ts.isArrowFunction(callback) || callback.modifiers?.length || callback.parameters.length !== 1 ||
        callback.body !== statement.parent || callback.body.statements.at(-1) !== statement) return false;
    const registration = callback.parent, line = registration.parent, req = callback.parameters[0];
    if (!ts.isCallExpression(registration) || registration.questionDotToken || registration.arguments.length !== 2 ||
        !ts.isStringLiteral(registration.arguments[0]) || registration.arguments[0].text !== 'request' ||
        registration.arguments[1] !== callback || !ts.isExpressionStatement(line) || !ts.isBlock(line.parent) ||
        !ts.isIdentifier(req.name) || req.initializer || req.dotDotDotToken) return false;
    const on = dot(registration.expression);
    if (!on || on.name.text !== 'on' || !ts.isIdentifier(on.expression)) return false;
    const page = receivers.expression(on.expression);
    if (!page.complete || page.kind !== 'page' || !directTestStatement(line)) return false;
    const checker = receivers.checker;
    const same = (a, b) => ts.isIdentifier(a) && checker.getSymbolAtLocation(b) &&
      checker.getSymbolAtLocation(a) === checker.getSymbolAtLocation(b);
    function constant(s) {
      if (!s || !ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.Const) ||
          s.declarationList.declarations.length !== 1) return null;
      const d = s.declarationList.declarations[0];
      return ts.isIdentifier(d.name) && d.initializer && d;
    }
    const body = line.parent.statements, index = body.indexOf(line);
    const list = constant(body[index - 1]);
    if (!list || !ts.isArrayLiteralExpression(list.initializer) || list.initializer.elements.length) return false;
    const inputs = callback.body.statements.map(constant).filter(Boolean);
    const raw = inputs.find(d => {
      const call = d.initializer;
      const read = ts.isCallExpression(call) && !call.questionDotToken && !call.arguments.length && dot(call.expression);
      return read && read.name.text === 'postData' && same(read.expression, req.name);
    });
    if (!raw || !receivers.isolatedBuiltin('JSON') || !receivers.isolatedBuiltin('Array')) return false;
    // Do not count a parse-only capture when the listener already
    // accounts for raw requests, or writes to a second collection.
    for (const step of callback.body.statements) {
      if (step === statement || step === raw.parent.parent) continue;
      if (!ts.isIfStatement(step) || step.elseStatement || !ts.isReturnStatement(step.thenStatement) ||
          step.thenStatement.expression) return false;
      let filter = true;
      walk(step.expression, item => {
        if (ts.isCallExpression(item)) {
          const method = dot(item.expression);
          if (!method || item.questionDotToken) { filter = false; return; }
          if (['method', 'url'].includes(method.name.text) && !item.arguments.length &&
              same(method.expression, req.name)) return;
          if (['startsWith', 'endsWith', 'includes'].includes(method.name.text) &&
              ts.isCallExpression(method.expression) && item.arguments.length === 1 &&
              ts.isStringLiteralLike(item.arguments[0])) return;
          filter = false;
        }
        if (ts.isBinaryExpression(item) && item.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            item.operatorToken.kind <= ts.SyntaxKind.LastAssignment ||
            ts.isPostfixUnaryExpression(item) || ts.isPrefixUnaryExpression(item) &&
            item.operator !== ts.SyntaxKind.ExclamationToken) filter = false;
      });
      if (!filter) return false;
    }
    const lines = statement.tryBlock.statements;
    let append = lines[0], parsed;
    if (lines.length === 2) {
      parsed = constant(lines[0]);
      const gate = lines[1];
      if (!parsed || !ts.isIfStatement(gate) || gate.elseStatement || !ts.isBlock(gate.thenStatement) ||
          gate.thenStatement.statements.length !== 1 || !ts.isCallExpression(gate.expression) ||
          !receivers.recordPredicate(gate.expression) || !same(gate.expression.arguments[0], parsed.name)) return false;
      append = gate.thenStatement.statements[0];
    } else if (lines.length !== 1) return false;
    const push = ts.isExpressionStatement(append) && append.expression;
    const add = push && ts.isCallExpression(push) && !push.questionDotToken && push.arguments.length === 1 && dot(push.expression);
    if (!add || add.name.text !== 'push' || !same(add.expression, list.name) ||
        parsed && !same(push.arguments[0], parsed.name)) return false;
    const parse = unwrap(parsed ? parsed.initializer : push.arguments[0]);
    const api = ts.isCallExpression(parse) && !parse.questionDotToken && parse.arguments.length === 1 && dot(parse.expression);
    if (!api || api.name.text !== 'parse' || !ts.isIdentifier(api.expression) || api.expression.text !== 'JSON' ||
        checker.getSymbolAtLocation(api.expression) || !same(parse.arguments[0], raw.name)) return false;
    for (const next of body.slice(index + 1)) {
      const call = ts.isExpressionStatement(next) && next.expression;
      const method = call && ts.isCallExpression(call) && !call.questionDotToken && call.arguments.length === 1 && dot(call.expression);
      if (!method || method.name.text !== 'toHaveLength' || !ts.isNumericLiteral(call.arguments[0]) ||
          !Number.isSafeInteger(Number(call.arguments[0].text))) continue;
      const check = method.expression;
      if (!ts.isCallExpression(check) || check.questionDotToken || check.arguments.length !== 1 ||
          !ts.isIdentifier(check.expression) || !same(check.arguments[0], list.name)) continue;
      const matcher = scope.expression(filename, check.expression);
      if (!matcher.complete || matcher.kind !== 'playwright-expect') return false;
      if (isWritten(source, checker, checker.getSymbolAtLocation(list.name), { properties: true })) return false;
      let intact = true;
      walk(line.parent, item => {
        if (!intact || !ts.isIdentifier(item) || item === list.name || item === add.expression ||
            item === check.arguments[0] || item.text !== list.name.text) return;
        const parent = item.parent;
        if (ts.isShorthandPropertyAssignment(parent)) { intact = false; return; }
        if (!same(item, list.name)) return;
        if (item.pos < next.end || !ts.isElementAccessExpression(parent) ||
            parent.expression !== item || !ts.isNumericLiteral(parent.argumentExpression)) intact = false;
      });
      if (!intact) return false;
      supported.add(clause);
      sourceCandidate(clause, 'try-dropped-record', 'parsed-record-absence',
        ['verify-runtime-binding', 'verify-catch-propagation', 'verify-helper-callers', 'verify-required-test-outcome']);
      return true;
    }
    return false;
  }
  // A parse failure returns true directly from the response predicate,
  // bypassing its identity comparison. Only this control flow is established.
  // A Page annotation does not prove runtime binding or a wrong response.
  function acceptingResponseFilter(statement) {
    const clause = statement.catchClause, fn = ts.getContainingFunction(statement);
    if (!clause || statement.finallyBlock || clause.variableDeclaration || clause.block.statements.length !== 1 ||
        !fn || !ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1 ||
        statement.parent !== fn.body || fn.body.statements.at(-1) !== statement) return false;
    const fallback = clause.block.statements[0], response = fn.parameters[0];
    if (!ts.isReturnStatement(fallback) || fallback.expression?.kind !== ts.SyntaxKind.TrueKeyword ||
        !ts.isIdentifier(response.name) || response.initializer || response.dotDotDotToken) return false;
    const wait = fn.parent;
    if (!ts.isCallExpression(wait) || wait.questionDotToken || wait.arguments.length !== 1 || wait.arguments[0] !== fn) return false;
    const api = dot(wait.expression);
    if (!api || api.name.text !== 'waitForResponse' || !ts.isIdentifier(api.expression)) return false;
    const page = receivers.expression(api.expression);
    if (!page.complete || !['page', 'page-type'].includes(page.kind)) return false;
    const checker = receivers.checker;
    const symbol = id => ts.isIdentifier(id) && checker.getSymbolAtLocation(id);
    function constant(line) {
      if (!ts.isVariableStatement(line) || !(line.declarationList.flags & ts.NodeFlags.Const) ||
          line.declarationList.declarations.length !== 1) return null;
      const decl = line.declarationList.declarations[0];
      return ts.isIdentifier(decl.name) && decl.initializer && decl;
    }
    const lines = statement.tryBlock.statements;
    if (lines.length !== 2 || !ts.isReturnStatement(lines[1]) || !lines[1].expression) return false;
    const parsed = constant(lines[0]), compare = unwrap(lines[1].expression);
    if (!parsed || !ts.isBinaryExpression(compare) || compare.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
        !(ts.isIdentifier(compare.right) || ts.isStringLiteralLike(compare.right))) return false;
    const field = dot(compare.left);
    if (!field || !symbol(parsed.name) || symbol(field.expression) !== symbol(parsed.name)) return false;
    const parse = unwrap(parsed.initializer), access = ts.isCallExpression(parse) && !parse.questionDotToken && dot(parse.expression);
    if (!access || access.name.text !== 'parse' || !ts.isIdentifier(access.expression) || access.expression.text !== 'JSON' ||
        symbol(access.expression) || !receivers.jsonParseSpelling() || parse.arguments.length !== 1) return false;
    const input = symbol(parse.arguments[0]), decl = input?.declarations?.length === 1 && input.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || decl.parent.parent.parent !== fn.body ||
        constant(decl.parent.parent) !== decl || decl.end > statement.pos || isWritten(source, checker, input)) return false;
    function receiver(call, method) {
      const op = call && ts.isCallExpression(call) && !call.questionDotToken && !call.arguments.length && dot(call.expression);
      return op && op.name.text === method ? op.expression : null;
    }
    const origin = receiver(receiver(unwrap(decl.initializer), 'postData'), 'request');
    if (!origin || !symbol(response.name) || symbol(origin) !== symbol(response.name) ||
        isWritten(source, checker, symbol(response.name), { properties: true })) return false;
    supported.add(clause);
    sourceCandidate(clause, 'try-response-filter', 'response-filter-accepts-error',
      ['verify-runtime-binding', 'verify-catch-propagation', 'verify-helper-callers', 'verify-required-test-outcome']);
    return true;
  }
  // A route handler may parse an optional JSON envelope and retain the raw
  // body on failure. The empty catch certainly consumes errors in this block,
  // but mock plumbing alone does not establish the scenario's outcome.
  function routeJsonTry(statement) {
    const clause = statement.catchClause, fn = ts.getContainingFunction(statement);
    if (!clause || supported.has(clause) || statement.finallyBlock || clause.block.statements.length ||
        clause.variableDeclaration || !fn || !contexts.routeHandler(fn)) return;
    const first = statement.tryBlock.statements[0];
    if (!first || !ts.isVariableStatement(first) || first.declarationList.declarations.length !== 1) return;
    const value = first.declarationList.declarations[0].initializer;
    const call = value && unwrap(value), access = call && ts.isCallExpression(call) && dot(call.expression);
    if (!access || call.questionDotToken || call.typeArguments?.length || call.arguments.length !== 1 ||
        call.arguments.some(ts.isSpreadElement) || access.name.text !== 'parse' ||
        !ts.isIdentifier(access.expression) || access.expression.text !== 'JSON' ||
        receivers.checker.getSymbolAtLocation(access.expression)) return;
    const parsed = first.declarationList.declarations[0].name;
    if (!ts.isIdentifier(parsed) || !ts.isIdentifier(call.arguments[0]) ||
        !(first.declarationList.flags & ts.NodeFlags.Const)) return;
    // Only the optional route continuation can follow the parse. An
    // assertion or any other call in this block needs its own analysis.
    const lines = statement.tryBlock.statements;
    if (lines.length > 1) {
      const branch = lines[1], route = fn.parameters[0]?.name;
      if (lines.length !== 2 || !ts.isIfStatement(branch) || branch.elseStatement ||
          !ts.isBlock(branch.thenStatement) || !route || !ts.isIdentifier(route)) return;
      const cond = branch.expression;
      const property = ts.isBinaryExpression(cond) && dot(cond.left);
      if (!property || cond.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
          !ts.isStringLiteral(cond.right) || !ts.isIdentifier(property.expression) || property.expression.text !== parsed.text) return;
      const body = branch.thenStatement.statements;
      if (body.length !== 2 || !ts.isReturnStatement(body[1]) || body[1].expression ||
          !ts.isExpressionStatement(body[0]) || !ts.isAwaitExpression(body[0].expression)) return;
      const next = body[0].expression.expression;
      const method = ts.isCallExpression(next) && !next.questionDotToken && !next.arguments.length && dot(next.expression);
      if (!method || method.name.text !== 'continue' || !ts.isIdentifier(method.expression) ||
          receivers.checker.getSymbolAtLocation(method.expression) !== receivers.checker.getSymbolAtLocation(route)) return;
    }
    // Preserve gaps for constructs whose completion behavior is not modelled.
    if (outcomes(statement.tryBlock).has('unknown')) return;
    supported.add(clause);
    sourceCandidate(clause, 'try-route-json', 'mock-json-parse-fallback',
      ['verify-mock-response-path', 'verify-required-test-outcome']);
    demoteToReviewHint(findings.at(-1), 'mock-handler');
    return true;
  }
  // This synchronous slice does not borrow promise rejection semantics. Only
  // a direct, proven hard equality assertion over literal values is admitted.
  function synchronousTry(statement) {
    const clause = statement.catchClause, callback = statement.parent?.parent;
    if (!clause || supported.has(clause) || statement.finallyBlock || statement.parent !== callback?.body ||
        !registeredTest(callback, false) || statement.tryBlock.statements.length !== 1) return;
    const line = statement.tryBlock.statements[0];
    if (!ts.isExpressionStatement(line)) return;
    const call = unwrap(line.expression), matcher = ts.isCallExpression(call) && dot(call.expression);
    if (!matcher || matcher.name.text !== 'toBe' || call.questionDotToken || call.typeArguments?.length ||
        call.arguments.length !== 1 || !literalOption(call.arguments[0])) return;
    const expect = unwrap(matcher.expression);
    if (!ts.isCallExpression(expect) || expect.questionDotToken || expect.typeArguments?.length ||
        expect.arguments.length !== 1 || !literalOption(expect.arguments[0]) || !plainBinding(expect.expression) ||
        !proven(expect.expression, 'expect', true)) return;
    const propagation = outcomes(clause.block);
    if (propagation.size === 1 && propagation.has('throw')) { supported.add(clause); return; }
    if (clause.variableDeclaration && !ts.isIdentifier(clause.variableDeclaration.name) || !loggingOnly(clause.block)) return;
    supported.add(clause);
    sourceCandidate(clause, 'try-sync-assertion', 'hard-sync-assertion', ['verify-required-test-outcome']);
  }
  // An imported Page annotation identifies a review surface, not a runtime
  // receiver. Limit this lane to top-level async helpers and their own direct
  // try, or a direct try in one for-loop. Never promote this evidence to a
  // proven Locator, and retain a diagnostic even for an emitted candidate.
  function typedHelperContext(statement) {
    let body = statement.parent;
    if (ts.isBlock(body) && ts.isForStatement(body.parent) && body.parent.statement === body) body = body.parent.parent;
    const fn = body?.parent;
    return ts.isBlock(body) && ts.isFunctionDeclaration(fn) && fn.body === body && fn.parent === source &&
      !fn.asteriskToken && fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? fn : null;
  }
  function typedLocator(node, fn) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments?.length || !node.arguments.length) return false;
    const access = dot(node.expression);
    if (!access || !['locator', 'getByRole', 'getByText', 'getByLabel', 'getByTestId',
      'getByPlaceholder', 'getByAltText', 'getByTitle'].includes(access.name.text)) return false;
    const root = unwrap(access.expression);
    if (!ts.isIdentifier(root)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(root), declarations = symbol?.declarations;
    const parameter = declarations?.length === 1 && declarations[0];
    if (!parameter || !ts.isParameter(parameter) || parameter.parent !== fn || parameter.initializer ||
        parameter.dotDotDotToken || !ts.isIdentifier(parameter.name)) return false;
    const proof = receivers.expression(root);
    // Call-site proof of an annotated Page parameter is stronger evidence for
    // the same review lane; it never discharges the helper-outcome diagnostic.
    return proof.complete && (proof.kind === 'page-type' || proof.kind === 'page' && Boolean(parameter.type));
  }
  function typedHelperTry(statement) {
    const clause = statement.catchClause, fn = typedHelperContext(statement);
    if (!clause || supported.has(clause) || !fn || statement.finallyBlock ||
        clause.variableDeclaration && !ts.isIdentifier(clause.variableDeclaration.name) || !loggingOnly(clause.block)) return;
    const first = statement.tryBlock.statements[0];
    if (!first || !ts.isExpressionStatement(first) || !ts.isAwaitExpression(unwrap(first.expression))) return;
    const call = unwrap(unwrap(first.expression).expression), access = ts.isCallExpression(call) && dot(call.expression);
    if (!access || call.questionDotToken || call.typeArguments?.length) return;
    const gate = access.name.text === 'waitFor' && call.arguments.length <= 1 && typedLocator(access.expression, fn) ||
      hardLocatorAssertion(call, node => typedLocator(node, fn));
    if (!gate) return;
    sourceCandidate(clause, 'try-typed-helper', 'typed-playwright-helper',
      ['verify-runtime-receiver', 'verify-helper-callers', 'verify-required-test-outcome']);
    diagnostic(clause, 'unresolved #3 typed helper runtime provenance and required outcome; Page annotation is not runtime proof');
  }
  // The ordinary timeout branch can consume a wait failure even while all
  // other error classes rethrow. Match this exact lexical allowlist; unrelated
  // application error names and general conditional recovery remain gaps.
  function timeoutTry(statement) {
    const clause = statement.catchClause;
    if (!clause || supported.has(clause) || statement.finallyBlock || !directTestStatement(statement) ||
        !dependentGate(statement) || !clause.variableDeclaration ||
        !ts.isIdentifier(clause.variableDeclaration.name) || clause.block.statements.length !== 1) return;
    const error = receivers.checker.getSymbolAtLocation(clause.variableDeclaration.name);
    const sameError = node => ts.isIdentifier(unwrap(node)) && receivers.checker.getSymbolAtLocation(unwrap(node)) === error;
    if (!error || isWritten(source, receivers.checker, error, { properties: true })) return;
    const branch = clause.block.statements[0];
    if (!ts.isIfStatement(branch) || branch.elseStatement) return;
    const condition = unwrap(branch.expression);
    if (!ts.isPrefixUnaryExpression(condition) || condition.operator !== ts.SyntaxKind.ExclamationToken) return;
    const and = unwrap(condition.operand);
    if (!ts.isBinaryExpression(and) || and.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) return;
    const instance = unwrap(and.left), name = unwrap(and.right);
    if (!ts.isBinaryExpression(instance) || instance.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword ||
        !sameError(instance.left) || !ts.isIdentifier(instance.right) || instance.right.text !== 'Error' ||
        receivers.checker.getSymbolAtLocation(instance.right) || !ts.isBinaryExpression(name) ||
        name.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return;
    const property = dot(name.left);
    if (!property || property.name.text !== 'name' || !sameError(property.expression) ||
        !ts.isStringLiteral(unwrap(name.right)) || unwrap(name.right).text !== 'TimeoutError') return;
    const rethrow = ts.isBlock(branch.thenStatement) && branch.thenStatement.statements.length === 1
      ? branch.thenStatement.statements[0] : branch.thenStatement;
    if (!ts.isThrowStatement(rethrow) || !sameError(rethrow.expression)) return;
    supported.add(clause);
    sourceCandidate(clause, 'try-timeout-filter', 'consumed-timeout-branch', ['verify-required-test-outcome']);
  }
  // A known hard assertion plus an exact error-name allowlist is a review
  // anchor, not proof of the runtime error's class, getters or branch outcome.
  // Keep the ordinary propagation diagnostic: this lane never marks supported.
  function namedErrorTry(statement) {
    const clause = statement.catchClause;
    if (!clause || supported.has(clause) || statement.finallyBlock || !directAssertion(statement) ||
        !clause.variableDeclaration || !ts.isIdentifier(clause.variableDeclaration.name) ||
        clause.block.statements.length !== 1) return;
    const error = receivers.checker.getSymbolAtLocation(clause.variableDeclaration.name);
    const sameError = node => ts.isIdentifier(unwrap(node)) && receivers.checker.getSymbolAtLocation(unwrap(node)) === error;
    if (!error || isWritten(source, receivers.checker, error, { properties: true })) return;
    const branch = clause.block.statements[0];
    if (!ts.isIfStatement(branch) || branch.elseStatement) return;
    const rethrow = ts.isBlock(branch.thenStatement) && branch.thenStatement.statements.length === 1
      ? branch.thenStatement.statements[0] : branch.thenStatement;
    if (!ts.isThrowStatement(rethrow) || !sameError(rethrow.expression)) return;
    let condition = unwrap(branch.expression), negated = false;
    if (ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken) {
      condition = unwrap(condition.operand); negated = true;
    }
    if (!ts.isBinaryExpression(condition)) return;
    const names = ['TimeoutError', 'BrowserTimeoutError', 'AssertionError'];
    if (condition.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) {
      const constructor = unwrap(condition.right);
      if (!negated || !sameError(condition.left) || !ts.isIdentifier(constructor) ||
          !names.includes(constructor.text) || receivers.checker.getSymbolAtLocation(constructor)) return;
      // An unresolved name is deliberately uncertain. Reject visible bindings,
      // writes, aliases and global-property references instead of trusting it.
      let otherReference = false;
      walk(source, node => {
        if (node === constructor || !(ts.isIdentifier(node) || ts.isStringLiteral(node)) || node.text !== constructor.text) return;
        if (ts.isIdentifier(node) && ts.isBinaryExpression(node.parent) && node.parent.right === node &&
            node.parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
            !receivers.checker.getSymbolAtLocation(node)) return;
        otherReference = true;
      });
      if (otherReference) return;
    } else {
      const expected = negated ? ts.SyntaxKind.EqualsEqualsEqualsToken : ts.SyntaxKind.ExclamationEqualsEqualsToken;
      const value = unwrap(condition.right), property = dot(condition.left);
      if (condition.operatorToken.kind !== expected || !ts.isStringLiteral(value) || !names.includes(value.text) ||
          !property || property.name.text !== 'name') return;
      const owner = unwrap(property.expression), constructor = dot(owner);
      if (!sameError(owner) && !(constructor?.name.text === 'constructor' && sameError(constructor.expression))) return;
    }
    sourceCandidate(clause, 'try-named-error-filter', 'hard-assertion-error-allowlist',
      ['verify-runtime-error-identity', 'verify-consumed-branch', 'verify-required-test-outcome']);
  }
  // These exact catch bodies expose a possible consumption path, but the
  // branch value and JSX factory can still throw. Retain propagation unknowns.
  function sourceCatchOutcome(statement) {
    const clause = statement.catchClause;
    if (!clause || supported.has(clause) || statement.finallyBlock || !directAssertion(statement)) return;
    const lines = clause.block.statements;
    if (clause.variableDeclaration && ts.isIdentifier(clause.variableDeclaration.name) && lines.length === 2) {
      const error = receivers.checker.getSymbolAtLocation(clause.variableDeclaration.name);
      const branch = lines[0], last = lines[1];
      if (!error || isWritten(source, receivers.checker, error, { properties: true }) ||
          !ts.isIfStatement(branch) || branch.elseStatement || !ts.isIdentifier(unwrap(branch.expression)) ||
          !ts.isThrowStatement(last) || !last.expression || !ts.isIdentifier(unwrap(last.expression)) ||
          receivers.checker.getSymbolAtLocation(unwrap(last.expression)) !== error) return;
      const exit = ts.isBlock(branch.thenStatement) && branch.thenStatement.statements.length === 1
        ? branch.thenStatement.statements[0] : branch.thenStatement;
      if (!ts.isReturnStatement(exit) || exit.expression) return;
      sourceCandidate(clause, 'try-conditional-return', 'hard-assertion-conditional-return',
        ['verify-return-branch-reachability', 'verify-required-test-outcome']);
    } else if (!clause.variableDeclaration && lines.length === 1 && ts.isVariableStatement(lines[0])) {
      const list = lines[0].declarationList;
      if (!(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1) return;
      const declaration = list.declarations[0], jsx = declaration.initializer && unwrap(declaration.initializer);
      if (!ts.isIdentifier(declaration.name) || !jsx || !ts.isJsxElement(jsx) ||
          !ts.isIdentifier(jsx.openingElement.tagName) || !/^[a-z]/.test(jsx.openingElement.tagName.text) ||
          jsx.openingElement.attributes.properties.length || jsx.openingElement.typeArguments?.length ||
          !ts.isIdentifier(jsx.closingElement.tagName) || jsx.closingElement.tagName.text !== jsx.openingElement.tagName.text ||
          !jsx.children.every(ts.isJsxText)) return;
      sourceCandidate(clause, 'try-jsx-literal', 'hard-assertion-catch-jsx',
        ['verify-jsx-runtime', 'verify-required-test-outcome']);
    }
  }
  // Type-only Page POMs have no runtime framework membership. Preserve the
  // original direct instance-method catch candidates via an exact constructor
  // parameter-property link, retaining uncertainty instead of proving Page.
  function typedPomRoot(root, call) {
    const access = dot(root);
    if (!access || unwrap(access.expression).kind !== ts.SyntaxKind.ThisKeyword) return false;
    let expression = call;
    if (ts.isAwaitExpression(expression.parent)) expression = expression.parent;
    const line = expression.parent, method = line?.parent?.parent;
    if (!(ts.isExpressionStatement(line) || ts.isReturnStatement(line)) || line.expression !== expression ||
        !method || !ts.isMethodDeclaration(method) || method.body !== line.parent || method.asteriskToken ||
        method.modifiers?.some(item => item.kind === ts.SyntaxKind.StaticKeyword) ||
        method.parameters.some(item => ts.isIdentifier(item.name) && item.name.text === 'this')) return false;
    const klass = method.parent;
    if (!ts.isClassDeclaration(klass) || !klass.name || klass.heritageClauses?.length) return false;
    const classSymbol = receivers.checker.getSymbolAtLocation(klass.name);
    if (!classSymbol || isWritten(source, receivers.checker, classSymbol, { properties: true })) return false;
    const constructors = klass.members.filter(ts.isConstructorDeclaration);
    if (constructors.length !== 1 || !constructors[0].body || constructors[0].body.statements.length) return false;
    const matches = constructors[0].parameters.filter(parameter => ts.isIdentifier(parameter.name) &&
      parameter.name.text === access.name.text && !parameter.initializer && !parameter.dotDotDotToken &&
      parameter.modifiers?.some(item => [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.PublicKeyword,
        ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.ReadonlyKeyword].includes(item.kind)));
    if (matches.length !== 1 || klass.members.some(item => item.name &&
        (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === access.name.text)) return false;
    const proof = receivers.expression(matches[0].name);
    if (!proof.complete || proof.kind !== 'page-type') return false;
    let unsafe = false;
    walk(klass, node => {
      if (node.kind !== ts.SyntaxKind.ThisKeyword) return;
      const field = node.parent;
      if (!ts.isPropertyAccessExpression(field) || field.expression !== node || field.questionDotToken) { unsafe = true; return; }
      if (field.name.text !== access.name.text) return;
      // The Page value must not escape, be aliased, or be replaced. Only an
      // immediate method call is admitted; property writes and getters remain
      // unresolved. The entire class is checked, including deferred methods.
      const operation = field.parent, invocation = operation?.parent;
      if (!ts.isPropertyAccessExpression(operation) || operation.expression !== field || operation.questionDotToken ||
          !ts.isCallExpression(invocation) || invocation.expression !== operation || invocation.questionDotToken) unsafe = true;
    });
    return !unsafe;
  }
  function typedPomCatch(call) {
    const access = dot(call.expression);
    if (!access || access.name.text !== 'catch' || call.questionDotToken || call.typeArguments?.length || call.arguments.length !== 1) return false;
    const operation = unwrap(access.expression), action = ts.isCallExpression(operation) && dot(operation.expression);
    if (!action || operation.questionDotToken || operation.typeArguments?.length ||
        !(action.name.text === 'goto' && operation.arguments.length === 1 && ts.isStringLiteral(unwrap(operation.arguments[0])) ||
          ['close', 'title'].includes(action.name.text) && operation.arguments.length === 0) ||
        !typedPomRoot(action.expression, call)) return false;
    const callback = call.arguments[0];
    if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.asteriskToken ||
        callback.parameters.length || callback.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    const empty = ts.isBlock(callback.body) && callback.body.statements.length === 0;
    if (!empty && ts.isBlock(callback.body) || returnedRejection(callback.body) || hasCleanup(call)) return false;
    const start = access.name.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'ast',
      variant: empty ? 'empty' : 'fallback', file: filename, line: position.line + 1,
      column: position.character + 1, start, end: call.end,
      evidence: { kind: 'typed-playwright-pom-catch',
        requirements: ['verify-runtime-receiver', 'verify-helper-callers', 'verify-required-test-outcome'] } });
    diagnostic(access.name, 'unresolved #3 typed POM runtime provenance and required outcome; Page annotation is not runtime proof');
    return true;
  }
  // A literal cy.get(...).then callback can contain a synchronous manual gate.
  // Pair only its own direct try/if/throw with a logging-only catch. The branch
  // may never execute: this is a source-linked review candidate, not a claim
  // about runtime failure or the effect of a Cypress command queue.
  function cypressGlobal(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node) || node.text !== 'cy') return false;
    const proof = scope.cypressGlobal(filename, node);
    if (!proof.complete) diagnostic(node, proof.reasons.join('; '));
    return proof.complete && proof.kind === 'cypress-runtime';
  }
  function cypressManualContext(statement) {
    const callback = statement.parent?.parent;
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
        callback.asteriskToken || callback.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
        statement.parent !== callback.body || callback.parameters.length !== 1 ||
        !ts.isIdentifier(callback.parameters[0].name) || callback.parameters[0].initializer ||
        callback.parameters[0].dotDotDotToken) return false;
    const call = callback.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 ||
        call.arguments[0] !== callback) return false;
    const then = dot(call.expression), query = then && unwrap(then.expression);
    const get = query && ts.isCallExpression(query) && dot(query.expression);
    return Boolean(then && then.name.text === 'then' && get && get.name.text === 'get' &&
      !query.questionDotToken && !query.typeArguments?.length && query.arguments.length === 1 &&
      ts.isStringLiteral(unwrap(query.arguments[0])) && cypressGlobal(get.expression));
  }
  function directManualThrow(statement) {
    if (statement.tryBlock.statements.length !== 1) return false;
    const gate = statement.tryBlock.statements[0];
    if (!ts.isIfStatement(gate) || gate.elseStatement) return false;
    const branch = ts.isBlock(gate.thenStatement) && gate.thenStatement.statements.length === 1
      ? gate.thenStatement.statements[0] : gate.thenStatement;
    if (!ts.isThrowStatement(branch) || !branch.expression) return false;
    const error = unwrap(branch.expression);
    return ts.isNewExpression(error) && ts.isIdentifier(error.expression) &&
      error.expression.text === 'Error' && !receivers.checker.getSymbolAtLocation(error.expression) &&
      !error.typeArguments?.length && (!error.arguments || error.arguments.length <= 1 &&
        error.arguments.every(arg => ts.isStringLiteral(unwrap(arg))));
  }
  function cypressManualTry(statement) {
    const clause = statement.catchClause;
    if (!clause || supported.has(clause) || statement.finallyBlock ||
        !cypressManualContext(statement) || !directManualThrow(statement)) return;
    const propagation = outcomes(clause.block);
    if (propagation.size === 1 && propagation.has('throw')) { supported.add(clause); return; }
    if (clause.variableDeclaration && !ts.isIdentifier(clause.variableDeclaration.name)) return;
    if (!clause.block.statements.length || !clause.block.statements.every(line => {
      if (!ts.isExpressionStatement(line)) return false;
      const call = unwrap(line.expression), log = ts.isCallExpression(call) && dot(call.expression);
      return log && log.name.text === 'log' && !call.questionDotToken && !call.typeArguments?.length &&
        call.arguments.length > 0 && call.arguments.every(arg => ts.isStringLiteral(unwrap(arg))) &&
        cypressGlobal(log.expression);
    })) return;
    supported.add(clause);
    const start = clause.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'ast',
      variant: 'try-cypress-manual-gate', file: filename, line: position.line + 1,
      column: position.character + 1, start, end: clause.end,
      evidence: { kind: 'cypress-manual-gate', requirements: ['verify-throw-reachability', 'verify-required-test-outcome'] } });
  }
  function ambientPromise(node) {
    node = unwrap(node);
    if (ts.isIdentifier(node)) return node.text === 'Promise' && !receivers.checker.getSymbolAtLocation(node);
    const access = member(node), root = access && unwrap(access.object);
    return access?.name === 'Promise' && ts.isIdentifier(root) &&
      ['globalThis', 'global', 'window'].includes(root.text) &&
      !receivers.checker.getSymbolAtLocation(root)?.declarations?.length;
  }
  let promiseMutated;
  function modifiedPromise() {
    if (promiseMutated !== undefined) return promiseMutated;
    promiseMutated = false;
    function reference(node) {
      node = unwrap(node);
      return ambientPromise(node) || Boolean(member(node) && reference(member(node).object));
    }
    function target(node) {
      node = unwrap(node);
      if (reference(node)) promiseMutated = true;
      else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(target);
      else if (ts.isObjectLiteralExpression(node)) for (const entry of node.properties) {
        if (ts.isShorthandPropertyAssignment(entry)) target(entry.name);
        else if (ts.isPropertyAssignment(entry)) target(entry.initializer);
        else if (ts.isSpreadAssignment(entry)) target(entry.expression);
      }
    }
    walk(source, node => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) target(node.left);
      if (ts.isDeleteExpression(node)) target(node.expression);
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
          [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) target(node.operand);
      if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) target(node.initializer);
      const mutation = objectMutationTarget(node);
      if (mutation) target(mutation);
      const alias = ts.isVariableDeclaration(node) && node.initializer && reference(node.initializer) ? node.name :
        ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && reference(node.right) ? node.left : null;
      if (alias && ts.isIdentifier(alias)) {
        const symbol = receivers.checker.getSymbolAtLocation(alias);
        if (symbol && isWritten(source, receivers.checker, symbol, { properties: true, propertyOnly: true })) promiseMutated = true;
      }
    });
    return promiseMutated;
  }
  // The settled array is inspected immediately in the same callback.
  // This proves only the check on returned rejections, not the behavior
  // of producers or any nested catches (which are still visited).
  function checkedSettled(node) {
    const method = node.expression, awaited = node.parent, decl = awaited.parent;
    if (!ts.isPropertyAccessExpression(method) || method.questionDotToken || node.questionDotToken ||
        !ts.isIdentifier(method.expression) || !ambientPromise(method.expression) ||
        node.arguments.length !== 1 || !ts.isAwaitExpression(awaited) || !ts.isVariableDeclaration(decl) ||
        decl.initializer !== awaited || !ts.isIdentifier(decl.name) || !ts.isVariableDeclarationList(decl.parent) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.declarations.length !== 1) return false;
    const line = decl.parent.parent, block = line.parent, fn = block.parent;
    if (!ts.isVariableStatement(line) || !ts.isBlock(block) || !ts.isArrowFunction(fn) || fn.body !== block ||
        !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) || !ts.isCallExpression(fn.parent) ||
        fn.parent.questionDotToken || fn.parent.arguments.at(-1) !== fn) return false;
    const registration = fn.parent.expression;
    const direct = ts.isIdentifier(registration) && fn.parent.arguments.length === 2;
    const hook = ts.isPropertyAccessExpression(registration) && !registration.questionDotToken &&
      ['afterEach', 'afterAll'].includes(registration.name.text) && fn.parent.arguments.length === 1 &&
      ts.isIdentifier(registration.expression);
    if (!direct && !hook) return false;
    const runner = scope.expression(filename, direct ? registration : registration.expression);
    if (!runner.complete || runner.kind !== 'playwright-test') return false;
    const lineAfter = block.statements[block.statements.indexOf(line) + 1];
    if (!lineAfter || !ts.isExpressionStatement(lineAfter)) return false;
    const unary = call => ts.isCallExpression(call) && !call.questionDotToken && call.arguments.length === 1;
    const invokes = (call, name) => unary(call) && ts.isPropertyAccessExpression(call.expression) &&
      !call.expression.questionDotToken && call.expression.name.text === name;
    // Only follow a directly returned operation, never a detached
    // callback body or an upstream handler that can convert failure.
    const input = node.arguments[0];
    if (!invokes(input, 'map') || !ts.isIdentifier(input.expression.expression)) return false;
    const producer = input.arguments[0];
    if (!ts.isArrowFunction(producer) || producer.modifiers?.length ||
        !ts.isCallExpression(producer.body) || producer.body.questionDotToken ||
        !ts.isPropertyAccessExpression(producer.body.expression) || producer.body.expression.questionDotToken ||
        !ts.isIdentifier(producer.body.expression.expression) ||
        ['then', 'catch', 'finally'].includes(producer.body.expression.name.text)) return false;
    const assertion = lineAfter.expression;
    if (!invokes(assertion, 'toEqual') || !ts.isArrayLiteralExpression(assertion.arguments[0]) ||
        assertion.arguments[0].elements.length) return false;
    const check = assertion.expression.expression;
    if (!unary(check) || !ts.isIdentifier(check.expression)) return false;
    const matcher = scope.expression(filename, check.expression);
    if (!matcher.complete || matcher.kind !== 'playwright-expect') return false;
    const filter = check.arguments[0], checker = receivers.checker;
    const same = (ref, name) => ts.isIdentifier(ref) && checker.getSymbolAtLocation(name) &&
      checker.getSymbolAtLocation(ref) === checker.getSymbolAtLocation(name);
    if (!invokes(filter, 'filter') || !same(filter.expression.expression, decl.name)) return false;
    const predicate = filter.arguments[0];
    if (!ts.isArrowFunction(predicate) || predicate.modifiers?.length || predicate.parameters.length !== 1) return false;
    const parameter = predicate.parameters[0], comparison = predicate.body;
    if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken ||
        !ts.isBinaryExpression(comparison) || comparison.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
        !ts.isStringLiteral(comparison.right) || comparison.right.text !== 'rejected' ||
        !ts.isPropertyAccessExpression(comparison.left) || comparison.left.questionDotToken ||
        comparison.left.name.text !== 'status' || !same(comparison.left.expression, parameter.name)) return false;
    if (!receivers.isolatedBuiltin('Array') || modifiedPromise()) return false;
    let stable = true;
    walk(source, item => {
      if (ts.isWithStatement(item) || (ts.isIdentifier(item) || ts.isStringLiteralLike(item)) &&
          ['fail', 'extend', 'configure'].includes(item.text)) stable = false;
      if (!ts.isIdentifier(item)) return;
      if (item.text === 'Promise' && item !== method.expression && !ts.isTypeReferenceNode(item.parent)) stable = false;

      if (item.text !== check.expression.text || !same(item, check.expression)) return;
      const parent = item.parent;
      if (ts.isImportSpecifier(parent) || ts.isCallExpression(parent) && parent.expression === item) return;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === item && !parent.questionDotToken &&
          parent.name.text === 'poll' && ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent && !parent.parent.questionDotToken) return;
      stable = false;
    });
    return stable;
  }
  function discardedSettled(node) {
    const callee = dot(node.expression);
    if (!callee || node.questionDotToken || node.typeArguments?.length || node.arguments.length !== 1 ||
        !ambientPromise(callee.expression) || modifiedPromise()) return false;
    let expression = node;
    while (expression.parent && unwrap(expression.parent) === expression) expression = expression.parent;
    if (!ts.isAwaitExpression(expression.parent)) return false;
    expression = expression.parent;
    while (expression.parent && unwrap(expression.parent) === expression) expression = expression.parent;
    const statement = expression.parent, items = unwrap(node.arguments[0]);
    if (!ts.isExpressionStatement(statement) || !directTestStatement(statement) ||
        !ts.isArrayLiteralExpression(items) || !items.elements.length ||
        !items.elements.every(item => hardLocatorAssertion(item))) return false;
    const start = node.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'ast',
      variant: 'all-settled', file: filename, line: position.line + 1, column: position.character + 1,
      start, end: node.end });
    return true;
  }
  // `await Promise.allSettled([<assertions>])` whose result is dropped: each
  // rejected assertion is collected and never rethrown.
  function settledAssertions(node) {
    const callee = dot(node.expression);
    if (!callee || node.questionDotToken || node.arguments.length !== 1 || !ambientPromise(callee.expression) || modifiedPromise()) return false;
    let expression = node;
    while (expression.parent && unwrap(expression.parent) === expression) expression = expression.parent;
    if (!ts.isAwaitExpression(expression.parent)) return false;
    expression = expression.parent;
    while (expression.parent && unwrap(expression.parent) === expression) expression = expression.parent;
    const items = unwrap(node.arguments[0]);
    // The discarded aggregate in a proven test body, as in the direct lane,
    // over any proven hard expect matcher (not only Locator visibility/text).
    if (!ts.isExpressionStatement(expression.parent) || !directTestStatement(expression.parent) || !ts.isArrayLiteralExpression(items) ||
        !items.elements.length || !items.elements.every(item => !ts.isSpreadElement(item) && assertionCall(item))) return false;
    record3(node, 'all-settled');
    return true;
  }
  // A proven afterEach/afterAll callback, or a proven test callback whose
  // final statement is a try with this catch in its finally block.
  function registeredHook(callback) {
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.asteriskToken ||
        !ts.isCallExpression(callback.parent) || callback.parent.questionDotToken || callback.parent.arguments.at(-1) !== callback) return false;
    const access = dot(callback.parent.expression);
    return Boolean(access && ['afterEach', 'afterAll'].includes(access.name.text) && plainBinding(access.expression) &&
      proven(access.expression, 'playwright-test'));
  }
  // Swallowing a cleanup failure after the test's assertions have run cannot
  // hide a failed outcome: nothing later in the callback reads an expect, and
  // the swallowed chain is not itself an assertion.
  // A same-file or imported helper whose body runs a hard Playwright expect
  // matcher (its `expect` resolves to the official one in its own file).
  function assertingHelperCall(node) {
    node = unwrap(node);
    if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isIdentifier(unwrap(node.expression))) return false;
    const callee = unwrap(node.expression);
    const symbol = receivers.checker.getSymbolAtLocation(callee);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    let target = null;
    if (declaration && ts.isImportSpecifier(declaration) && !declaration.isTypeOnly) {
      const statement = declaration.parent?.parent?.parent;
      if (statement && ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly && typeof scope.importedFunction === 'function')
        target = scope.importedFunction(filename, statement.moduleSpecifier.text, (declaration.propertyName || declaration.name).text);
    } else {
      const fn = namedFunction(callee);
      if (fn && fn !== callee) target = { file: filename, fn };
    }
    if (!target?.fn?.body) return false;
    let found = false;
    walk(target.fn.body, item => {
      if (found || !ts.isCallExpression(item)) return;
      const matcher = member(unwrap(item.expression));
      if (!matcher || !/^to[A-Z]/.test(matcher.name ?? '')) return;
      let base = unwrap(matcher.object), modifier;
      while ((modifier = member(base)) && ['not', 'resolves', 'rejects'].includes(modifier.name)) base = unwrap(modifier.object);
      if (!ts.isCallExpression(base) || !ts.isIdentifier(unwrap(base.expression))) return;
      const value = scope.expression(target.file, unwrap(base.expression));
      if (value.complete && value.kind === 'playwright-expect') found = true;
    });
    return found;
  }
  function trailingCleanup(call) {
    const mentionsExpect = node => { let found = false; walk(node, item => {
      if (ts.isIdentifier(item) && item.text === 'expect') found = true; }); return found; };
    if (mentionsExpect(call.expression)) return false;
    let finallyOf = null, fn = call.parent;
    for (; fn && !ts.isFunctionLike(fn); fn = fn.parent) {
      if (ts.isBlock(fn) && ts.isTryStatement(fn.parent) && fn.parent.finallyBlock === fn) finallyOf = fn.parent;
    }
    if (!fn?.body || !ts.isBlock(fn.body)) return false;
    const hook = registeredHook(fn);
    const trailing = finallyOf && finallyOf.parent === fn.body && fn.body.statements.at(-1) === finallyOf && registeredTest(fn, false);
    if (!hook && !trailing) return false;
    // No assertion may follow the swallowed operation in this callback.
    let later = false;
    walk(fn.body, item => { if (item.pos >= call.end && ts.isIdentifier(item) && item.text === 'expect') later = true; });
    if (later) return false;
    // A swallowed helper that asserts is not cleanup when it is the callback's
    // only check: nothing else in the test or hook calls expect. After other
    // assertions it is best-effort teardown (the try's failure propagates).
    let swallowed = unwrap(member(unwrap(call.expression))?.object ?? call.expression);
    while (ts.isCallExpression(swallowed) && member(unwrap(swallowed.expression)) &&
      ['then', 'finally'].includes(member(unwrap(swallowed.expression)).name)) swallowed = unwrap(member(unwrap(swallowed.expression)).object);
    if (assertingHelperCall(swallowed)) {
      let other = false;
      walk(fn.body, item => {
        if (other || item.pos >= call.pos && item.end <= call.end) return;
        if (ts.isIdentifier(item) && item.text === 'expect') other = true;
        else if (ts.isCallExpression(item) && item !== swallowed && assertingHelperCall(item)) other = true;
      });
      if (!other) return false;
    }
    return true;
  }
  // `await <locator>.waitFor(...).catch(...)` followed in the same block by an
  // awaited hard web-first assertion on the same locator expression re-checks
  // the waited state with retries, so the swallowed wait is not load-bearing.
  function reverifiedWait(call) {
    const wait = unwrap(dot(call.expression)?.expression);
    const waitAccess = wait && ts.isCallExpression(wait) && dot(wait.expression);
    if (!waitAccess || waitAccess.name.text !== 'waitFor' || !proven(waitAccess.expression, 'locator', true)) return false;
    const target = waitAccess.expression.getText(source).replace(/\s+/g, '');
    let statement = call;
    while (statement.parent && !ts.isBlock(statement.parent)) {
      if (ts.isFunctionLike(statement.parent)) return false;
      statement = statement.parent;
    }
    if (!ts.isExpressionStatement(statement)) return false;
    // The waited state, from a literal `state` option (default 'visible').
    const options = wait.arguments[0] && unwrap(wait.arguments[0]);
    let state = 'visible';
    if (wait.arguments.length > 1 || options && !ts.isObjectLiteralExpression(options)) return false;
    for (const item of options?.properties ?? []) {
      if (!ts.isPropertyAssignment(item) || !ts.isIdentifier(item.name)) return false;
      if (item.name.text === 'state') {
        if (!ts.isStringLiteral(unwrap(item.initializer))) return false;
        state = unwrap(item.initializer).text;
      }
    }
    // Matchers whose retried pass proves the waited state on that element.
    const proves = { visible: ['toBeVisible'], hidden: ['toBeHidden'],
      attached: ['toBeAttached', 'toBeVisible', 'toHaveText', 'toContainText', 'toHaveAttribute', 'toHaveValue'] }[state];
    if (!proves) return false;
    const block = statement.parent, index = block.statements.indexOf(statement);
    return block.statements.slice(index + 1).some(next => {
      if (!ts.isExpressionStatement(next)) return false;
      const awaited = unwrap(next.expression);
      const assertion = ts.isAwaitExpression(awaited) && unwrap(awaited.expression);
      const matcher = assertion && ts.isCallExpression(assertion) && !assertion.questionDotToken && dot(assertion.expression);
      const expectation = matcher && unwrap(matcher.expression);
      if (!matcher || !proves.includes(matcher.name.text) || !ts.isCallExpression(expectation) || expectation.questionDotToken ||
          expectation.arguments.length !== 1 || !plainBinding(expectation.expression) || !proven(expectation.expression, 'expect', true)) return false;
      // toBeVisible({ visible: false }) asserts the opposite state.
      if (matcher.name.text === 'toBeVisible' && assertion.arguments.length &&
          !(ts.isObjectLiteralExpression(unwrap(assertion.arguments[0])) && unwrap(assertion.arguments[0]).properties.every(item =>
            ts.isPropertyAssignment(item) && ts.isIdentifier(item.name) && item.name.text === 'timeout'))) return false;
      const subject = expectation.arguments[0];
      return unwrap(subject).getText(source).replace(/\s+/g, '') === target && proven(subject, 'locator', true);
    });
  }
  // `await op().catch(error => { errors.push(error); })` where `errors` is a
  // local const array that the same callback later asserts empty with a
  // direct `expect(errors).toEqual([])` statement: the caught error is
  // re-reported, not swallowed. Every other use of the array, a return that
  // could skip the assertion, or an unawaited chain keeps the candidate.
  function collectedErrors(call) {
    const checker = receivers.checker, callback = unwrap(call.arguments[0]);
    if (call.arguments.length !== 1 || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
        callback.parameters.length !== 1 || !ts.isIdentifier(callback.parameters[0].name) || callback.parameters[0].dotDotDotToken) return false;
    let line = callback.body;
    if (ts.isBlock(line)) {
      if (line.statements.length !== 1 || !ts.isExpressionStatement(line.statements[0])) return false;
      line = line.statements[0].expression;
    }
    line = unwrap(line);
    const push = ts.isCallExpression(line) && !line.questionDotToken && dot(line.expression);
    const errorSymbol = checker.getSymbolAtLocation(callback.parameters[0].name);
    if (!push || push.name.text !== 'push' || line.arguments.length !== 1 || !ts.isIdentifier(unwrap(line.arguments[0])) ||
        checker.getSymbolAtLocation(unwrap(line.arguments[0])) !== errorSymbol || !ts.isIdentifier(unwrap(push.expression))) return false;
    const list = checker.getSymbolAtLocation(unwrap(push.expression));
    const declaration = list?.declarations?.length === 1 ? list.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer ||
        !ts.isArrayLiteralExpression(unwrap(declaration.initializer)) || unwrap(declaration.initializer).elements.length ||
        !(declaration.parent.flags & ts.NodeFlags.Const)) return false;
    // The awaited chain sits in the function that declares the array.
    let awaited = call;
    while (ts.isParenthesizedExpression(awaited.parent)) awaited = awaited.parent;
    if (!ts.isAwaitExpression(awaited.parent)) return false;
    let fn = call.parent;
    for (; fn && !ts.isFunctionLike(fn); fn = fn.parent);
    let owner = declaration.parent;
    for (; owner && !ts.isFunctionLike(owner); owner = owner.parent);
    if (!fn || fn !== owner || !fn.body || !ts.isBlock(fn.body)) return false;
    let unsupported = false, assertion = null;
    walk(fn.body, node => {
      if (unsupported) return;
      if (ts.isReturnStatement(node)) {
        let inner = node.parent;
        for (; inner && inner !== fn && !ts.isFunctionLike(inner); inner = inner.parent);
        if (inner === fn) unsupported = true;
      }
      if (!ts.isIdentifier(node) || node === declaration.name || checker.getSymbolAtLocation(node) !== list) return;
      const parent = node.parent;
      if (dot(parent) && parent.expression === node && parent.name.text === 'push' && ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent) return;
      if (ts.isForOfStatement(parent) && parent.expression === node) return;
      const expectation = parent;
      const matcher = ts.isCallExpression(expectation) && expectation.arguments.length === 1 && expectation.arguments[0] === node &&
        dot(expectation.parent) && expectation.parent.expression === expectation && expectation.parent.parent;
      const statement = matcher && ts.isCallExpression(matcher) && !matcher.questionDotToken && matcher.parent;
      const empty = matcher && (['toEqual', 'toStrictEqual'].includes(expectation.parent.name.text) && matcher.arguments.length === 1 &&
        ts.isArrayLiteralExpression(unwrap(matcher.arguments[0])) && !unwrap(matcher.arguments[0]).elements.length ||
        expectation.parent.name.text === 'toHaveLength' && matcher.arguments.length === 1 && unwrap(matcher.arguments[0]).getText(source) === '0');
      if (empty && ts.isExpressionStatement(statement) && statement.parent === fn.body && statement.pos >= call.end &&
          ts.isIdentifier(expectation.expression) && proven(expectation.expression, 'expect', true)) { assertion = statement; return; }
      unsupported = true;
    });
    return !unsupported && Boolean(assertion);
  }
  // Quiet proofs for the narrowing rules below: an unresolved receiver keeps
  // the candidate without adding a diagnostic of its own.
  function quietKind(node, receiver = true) {
    const value = receiver ? receivers.expression(node) : scope.expression(filename, node);
    return value.complete ? value.kind : 'unknown';
  }
  function skipParens(node) {
    while (node.parent && ts.isParenthesizedExpression(node.parent)) node = node.parent;
    return node;
  }
  function primitiveLiteral(node) {
    node = unwrap(node);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { value: node.text };
    if (ts.isNumericLiteral(node)) return { value: Number(node.text) };
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(unwrap(node.operand)))
      return { value: -Number(unwrap(node.operand).text) };
    if (node.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
    if (node.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
    if (node.kind === ts.SyntaxKind.NullKeyword) return { value: null };
    if (ts.isIdentifier(node) && node.text === 'undefined' && !receivers.checker.getSymbolAtLocation(node)?.declarations?.length)
      return { value: undefined };
    return null;
  }
  // Review hint: `await x.act().catch(() => undefined);` as a statement. The
  // fallback is `undefined` and nothing reads it, so the only harm is a later
  // step that depends on the swallowed call, which is what review decides.
  // Kept at P0: an empty block body (`() => {}`), a stored or returned
  // result, any wait (swallowed waits have their own timeout triage), state
  // checks, count(), matchers, polls, toPass, test.step and other calls that
  // take a callback, Promise combinators, then/finally, assertion-named
  // helpers, and a receiver that is not a direct method call.
  const KEEP_RECEIVERS = new Set(['isVisible', 'isHidden', 'isEnabled', 'isDisabled', 'isChecked', 'isEditable', 'count',
    'waitForTimeout', 'toPass', 'poll', 'step', 'all', 'allSettled', 'any', 'race', 'then', 'finally', 'catch']);
  const ASSERTING_NAME = /^(?:to[A-Z]|expect|assert|verify|check|ensure|should|validate|wait|poll)/;
  function discardedFallback(call) {
    const fallback = literalFallback(call);
    if (!fallback || fallback.value !== undefined) return false;
    const handler = unwrap(call.arguments[0]);
    if (handler.parameters.length || !ts.isIdentifier(unwrap(handler.body))) return false;
    const receiver = receiverCall(call);
    if (!receiver || WAITS.has(receiver.name) || KEEP_RECEIVERS.has(receiver.name) || ASSERTING_NAME.test(receiver.name) ||
        receiver.call.arguments.some(argument => ts.isArrowFunction(unwrap(argument)) || ts.isFunctionExpression(unwrap(argument)))) return false;
    let value = skipParens(call);
    if (ts.isAwaitExpression(value.parent) || ts.isVoidExpression(value.parent)) value = skipParens(value.parent);
    return ts.isExpressionStatement(value.parent);
  }
  // The handler's fallback value when it is a concise-body primitive literal.
  function literalFallback(call) {
    const handler = unwrap(call.arguments[0]);
    if (!(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) || handler.asteriskToken ||
        handler.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword) || ts.isBlock(handler.body)) return null;
    return primitiveLiteral(handler.body);
  }
  function receiverCall(call) {
    const receiver = unwrap(unwrap(call.expression).expression);
    if (!ts.isCallExpression(receiver) || !ts.isPropertyAccessExpression(unwrap(receiver.expression))) return null;
    const access = unwrap(receiver.expression);
    return { call: receiver, name: access.name.text, object: access.expression, optional: Boolean(access.questionDotToken || receiver.questionDotToken) };
  }
  // C: `animation.finished.catch(...)` mapped over `getAnimations()` inside a
  // proven browser callback. Animation.finished rejects only when the
  // animation is cancelled, after which nothing is animating, and browser
  // code cannot swallow a Playwright assertion or timeout.
  function animationSettle(call) {
    if (!receivers.inBrowserCallback(call)) return false;
    const finished = unwrap(unwrap(call.expression).expression);
    if (!ts.isPropertyAccessExpression(finished) || finished.questionDotToken || finished.name.text !== 'finished' ||
        !ts.isIdentifier(unwrap(finished.expression))) return false;
    const symbol = receivers.checker.getSymbolAtLocation(unwrap(finished.expression));
    const parameter = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    const mapper = parameter && ts.isParameter(parameter) && ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken ? parameter.parent : null;
    if (!mapper || !(ts.isArrowFunction(mapper) || ts.isFunctionExpression(mapper)) || mapper.parameters[0] !== parameter ||
        ts.isBlock(mapper.body) || isWritten(source, receivers.checker, symbol)) return false;
    let body = unwrap(mapper.body);
    if (ts.isAwaitExpression(body)) body = unwrap(body.expression);
    if (body !== call) return false;
    const map = mapper.parent;
    if (!ts.isCallExpression(map) || map.questionDotToken || map.arguments.length !== 1 || map.arguments[0] !== mapper) return false;
    const access = dot(map.expression);
    if (!access || access.name.text !== 'map') return false;
    return animationList(access.expression, 0);
  }
  // A receiver whose getAnimations() is the DOM method: the unshadowed
  // `document`, its body/documentElement, a document.querySelector(...) or
  // getElementById(...) result (through an unwritten const), or the element
  // parameter of a callback passed to evaluate() on a proven Locator. A user
  // object with a getAnimations member is not one.
  function nativeAnimatable(node, depth = 0) {
    node = unwrap(node);
    if (depth > 4) return false;
    const unboundDocument = item => ts.isIdentifier(item) && item.text === 'document' && !receivers.checker.getSymbolAtLocation(item);
    if (unboundDocument(node)) return true;
    if (ts.isPropertyAccessExpression(node) && ['body', 'documentElement'].includes(node.name.text)) return unboundDocument(unwrap(node.expression));
    if (ts.isCallExpression(node)) {
      const access = dot(node.expression);
      return Boolean(access && ['querySelector', 'getElementById'].includes(access.name.text) && unboundDocument(unwrap(access.expression)));
    }
    if (!ts.isIdentifier(node)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || isWritten(source, receivers.checker, symbol, { properties: true })) return false;
    if (ts.isVariableDeclaration(declaration))
      return Boolean(declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const && nativeAnimatable(declaration.initializer, depth + 1));
    if (!ts.isParameter(declaration) || declaration.dotDotDotToken) return false;
    const fn = declaration.parent, call = fn.parent;
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters[0] !== declaration ||
        !ts.isCallExpression(call) || call.arguments[0] !== fn) return false;
    const evaluate = dot(call.expression);
    return Boolean(evaluate && evaluate.name.text === 'evaluate' && quietKind(evaluate.expression) === 'locator');
  }
  function animationList(node, depth) {
    node = unwrap(node);
    if (depth > 8) return false;
    if (ts.isIdentifier(node)) {
      const symbol = receivers.checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer &&
        declaration.parent.flags & ts.NodeFlags.Const && !isWritten(source, receivers.checker, symbol, { properties: true }) &&
        receivers.inBrowserCallback(declaration) && animationList(declaration.initializer, depth + 1));
    }
    // `element?.getAnimations() ?? []`
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      const right = unwrap(node.right);
      return ts.isArrayLiteralExpression(right) && !right.elements.length && animationList(node.left, depth + 1);
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(unwrap(node.expression))) return false;
    const access = unwrap(node.expression), name = access.name.text;
    if (name === 'getAnimations') return node.arguments.length <= 1 && nativeAnimatable(access.expression);
    return name === 'filter' && !node.questionDotToken && !access.questionDotToken && animationList(access.expression, depth + 1);
  }
  // J: a discarded `.catch` on closing or unrouting a proven Playwright
  // object. A failed teardown leaves a resource alive; it cannot make a
  // later assertion on the product pass.
  const TEARDOWN = new Map([['close', ['page', 'context', 'browser', 'electron-app']], ['dispose', ['request']],
    ['unroute', ['page', 'context']], ['unrouteAll', ['page', 'context']]]);
  function teardownCatch(call) {
    const receiver = receiverCall(call);
    if (!receiver || !TEARDOWN.has(receiver.name) || !TEARDOWN.get(receiver.name).includes(quietKind(receiver.object))) return false;
    let holder = skipParens(call).parent;
    if (ts.isAwaitExpression(holder) || ts.isVoidExpression(holder)) holder = skipParens(holder).parent;
    return ts.isExpressionStatement(holder);
  }
  // I: a proven response body read (`res.json()`/`res.text()`) whose literal
  // fallback reaches only failure messages: a template or `+` operand of a
  // `throw new Error(...)` message, an `expect(subject, message)` message or a
  // `console.*` argument, directly or through a const read only there. A
  // message cannot change whether a test passes, so swallowing the parse
  // error hides nothing.
  const MESSAGE_ERRORS = new Set(['Error', 'TypeError', 'RangeError']);
  function messageUse(node) {
    for (;;) {
      const parent = node.parent;
      if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent) ||
          ts.isTemplateSpan(parent) || ts.isTemplateExpression(parent) ||
          ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken) { node = parent; continue; }
      // `body.slice(0, 300)`, `JSON.stringify(body)`, `String(body)`.
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node && !parent.questionDotToken &&
          ['slice', 'substring', 'trim'].includes(parent.name.text) && ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent && parent.parent.arguments.every(item => primitiveLiteral(item))) { node = parent.parent; continue; }
      if (ts.isCallExpression(parent) && parent.arguments.length === 1 && parent.arguments[0] === node) {
        const callee = unwrap(parent.expression), access = dot(callee);
        const global = (item, name) => ts.isIdentifier(unwrap(item)) && unwrap(item).text === name && !receivers.checker.getSymbolAtLocation(unwrap(item));
        if (global(callee, 'String') || access && access.name.text === 'stringify' && global(access.expression, 'JSON')) { node = parent; continue; }
      }
      break;
    }
    const parent = node.parent;
    if (ts.isNewExpression(parent) && parent.arguments?.[0] === node && ts.isIdentifier(unwrap(parent.expression)) &&
        MESSAGE_ERRORS.has(unwrap(parent.expression).text) && !receivers.checker.getSymbolAtLocation(unwrap(parent.expression)) &&
        ts.isThrowStatement(skipParens(parent).parent)) return true;
    if (ts.isCallExpression(parent) && parent.arguments.length === 2 && parent.arguments[1] === node && !parent.questionDotToken &&
        quietKind(parent.expression) === 'expect') return true;
    const consoleCall = ts.isCallExpression(parent) && parent.arguments.includes(node) && dot(parent.expression);
    return Boolean(consoleCall && ts.isIdentifier(unwrap(consoleCall.expression)) && unwrap(consoleCall.expression).text === 'console' &&
      !receivers.checker.getSymbolAtLocation(unwrap(consoleCall.expression)));
  }
  function messageOnlyBody(call) {
    const receiver = receiverCall(call);
    if (!receiver || receiver.optional || !['json', 'text'].includes(receiver.name) || receiver.call.arguments.length ||
        receivers.inBrowserCallback(call) || !receivers.data(receiver.call)) return false;
    const handler = unwrap(call.arguments[0]);
    if (!(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) || handler.asteriskToken || ts.isBlock(handler.body) ||
        handler.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    const fallback = unwrap(handler.body);
    if (!primitiveLiteral(fallback) && !(ts.isObjectLiteralExpression(fallback) && !fallback.properties.length) &&
        !(ts.isArrayLiteralExpression(fallback) && !fallback.elements.length)) return false;
    let value = skipParens(call);
    if (ts.isAwaitExpression(value.parent)) value = value.parent;
    while (ts.isParenthesizedExpression(value.parent) || ts.isAsExpression(value.parent) || ts.isNonNullExpression(value.parent)) value = value.parent;
    const declaration = value.parent;
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== value) return messageUse(value);
    if (!ts.isIdentifier(declaration.name) || !(declaration.parent.flags & ts.NodeFlags.Const)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(declaration.name);
    if (!symbol || isWritten(source, receivers.checker, symbol, { properties: true })) return false;
    let only = true, uses = 0;
    walk(source, item => {
      if (!only || !ts.isIdentifier(item) || item === declaration.name || receivers.checker.getSymbolAtLocation(item) !== symbol) return;
      uses++;
      if (!messageUse(item)) only = false;
    });
    return only && uses > 0;
  }
  // H triage (no verdict change): for a swallowed wait or navigation, name
  // what was waited for and whether any later assertion in the same function
  // re-checks it, and how a behavior-fault probe would decide it at runtime.
  const WAITS = new Set(['waitFor', 'waitForLoadState', 'waitForURL', 'waitForSelector', 'waitForResponse', 'waitForRequest',
    'waitForFunction', 'waitForEvent', 'waitForNavigation', 'goto']);
  // Index of the options argument for each wait, and the timeout family
  // Playwright Test applies when no `timeout` option is given.
  const WAIT_OPTIONS = { waitFor: [0, 'action'], waitForSelector: [1, 'action'], waitForResponse: [1, 'action'],
    waitForRequest: [1, 'action'], waitForEvent: [1, 'action'], waitForFunction: [2, 'action'],
    waitForLoadState: [1, 'navigation'], waitForURL: [1, 'navigation'], waitForNavigation: [0, 'navigation'], goto: [1, 'navigation'] };
  // These can reject at once on a non-timeout failure (a network error, a
  // throwing page predicate), so no timeout does not make the catch inert.
  const IMMEDIATE_REJECTION = new Set(['goto', 'waitForFunction']);
  // A `.catch` can swallow a TimeoutError only when the call has a finite
  // timeout. With none, a target that never arrives fails at the test timeout.
  function effectiveTimeout(receiver) {
    const [index, family] = WAIT_OPTIONS[receiver.name];
    const unknown = reason => ({ effective: 'unknown', reason });
    const argument = receiver.call.arguments[index] && unwrap(receiver.call.arguments[index]);
    if (argument && !(receiver.name === 'waitForEvent' && (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)))) {
      if (!ts.isObjectLiteralExpression(argument)) return unknown('the options argument is not an object literal');
      if (argument.properties.some(item => !ts.isPropertyAssignment(item) && !ts.isShorthandPropertyAssignment(item)))
        return unknown('the options object has a spread or computed member');
      const entry = argument.properties.find(item => item.name && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === 'timeout');
      if (entry) {
        const value = ts.isPropertyAssignment(entry) ? unwrap(entry.initializer) : null;
        if (!value || !ts.isNumericLiteral(value)) return unknown('the timeout option is not a numeric literal');
        return Number(value.text) > 0 ? { effective: 'finite', source: 'option', ms: Number(value.text) } :
          { effective: 'none', source: 'option timeout: 0' };
      }
    }
    if (!framework.frameworks.includes('playwright') || framework.frameworks.includes('cypress'))
      return unknown('the file is not proven Playwright-only');
    const owner = receivers.expression(receiver.object);
    if (!owner.complete || !['page', 'locator'].includes(owner.kind)) return unknown('the receiver is not a proven Playwright page or locator');
    if (!waitTimeouts?.known) return unknown(waitTimeouts?.reason || 'the project configuration was not analyzed');
    const field = family === 'navigation' ? 'navigationTimeout' : 'actionTimeout';
    return waitTimeouts[field] > 0 ? { effective: 'finite', source: `${waitTimeouts.config} use.${field}`, ms: waitTimeouts[field] } :
      { effective: 'none', source: `${waitTimeouts.config} sets no use.${field}; the Playwright Test default is 0 (no limit)` };
  }
  function swallowedWaitTriage(call) {
    const receiver = receiverCall(call);
    if (!receiver || !WAITS.has(receiver.name)) return null;
    const text = node => node.getText(source).replace(/\s+/g, '');
    const clip = value => value.length > 80 ? `${value.slice(0, 77)}...` : value;
    const target = receiver.name === 'waitFor' ? text(receiver.object) : `${text(receiver.object)}.${receiver.name}(...)`;
    let state = null;
    if (receiver.name === 'waitFor') {
      state = 'visible';
      const options = receiver.call.arguments[0] && unwrap(receiver.call.arguments[0]);
      const entry = options && ts.isObjectLiteralExpression(options) && options.properties.find(item =>
        ts.isPropertyAssignment(item) && ts.isIdentifier(item.name) && item.name.text === 'state');
      if (entry) state = ts.isStringLiteral(unwrap(entry.initializer)) ? unwrap(entry.initializer).text : 'dynamic';
    }
    let fn = call.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    const reasserted = [];
    let later = 0;
    if (fn?.body) walk(fn.body, item => {
      if (item.pos < call.end || !ts.isCallExpression(item) || !ts.isIdentifier(unwrap(item.expression)) || unwrap(item.expression).text !== 'expect') return;
      later++;
      if (receiver.name === 'waitFor' && item.arguments.length && text(item.arguments[0]) === text(receiver.object))
        reasserted.push(source.getLineAndCharacterOfPosition(item.getStart(source)).line + 1);
    });
    const subject = receiver.name === 'waitFor' ? `waited locator ${clip(target)} (state '${state}')` : `swallowed ${clip(target)}`;
    const hint = receiver.name === 'waitFor' && reasserted.length ?
      `${subject} is re-asserted only at line ${reasserted.join(', ')}, not unconditionally in the same block after the catch` :
      `${subject} is ${receiver.name === 'waitFor' ? 'never re-asserted' : 'not re-checked'} after the catch in this function; ` +
      (later ? `check whether the ${later} later assertion(s) there depend on it` : 'no assertion follows it in this function; for a helper, check what its callers assert next');
    const probe = `an e2e-skills-check probe in behavior-fault mode whose source edit keeps ${receiver.name === 'waitFor' ?
      `${clip(target)} from reaching '${state}'` : `${receiver.name} from completing`}; SURVIVED with fault_reached confirms the swallowed wait, a linked failure (DETECTED) refutes it`;
    const timeout = effectiveTimeout(receiver);
    // Only a provable no-timeout wait whose sole failure mode is waiting is
    // downgraded; goto and waitForFunction can still reject at once.
    const inert = timeout.effective === 'none' && !IMMEDIATE_REJECTION.has(receiver.name);
    const timeoutHint = timeout.effective === 'finite' ? `; finite timeout ${timeout.ms} ms (${timeout.source}), so the catch can swallow a TimeoutError` :
      inert ? `no finite timeout: cannot swallow a timeout (${timeout.source}). A target that never ${receiver.name === 'waitFor' ? `reaches '${state}'` : 'arrives'} fails at the test timeout instead of passing silently; only non-timeout errors such as a strict-mode violation or a closed page reach the catch, so this is a diagnostics issue at most. ` :
      timeout.effective === 'none' ? `; no finite timeout (${timeout.source}), but ${receiver.name} can still reject at once on a non-timeout failure` :
      `; effective timeout unknown (${timeout.reason}): establish a finite timeout before treating this as a silent pass`;
    return { shape: 'swallowed-wait', target: clip(target), ...(state ? { state } : {}), reassertedLines: reasserted, laterAssertions: later,
      timeout: { ...timeout, ...(inert ? { inert: true } : {}) }, hint: inert ? timeoutHint + hint : hint + timeoutHint, probe };
  }
  // F: the `.catch` result is what an awaited `expect.poll` callback returns,
  // and its literal fallback cannot satisfy the literal matcher, so a
  // persistent error keeps the poll failing until it times out.
  function pollFallback(call) {
    const fallback = literalFallback(call);
    if (!fallback) return false;
    let value = skipParens(call);
    if (ts.isAwaitExpression(value.parent)) value = skipParens(value.parent);
    let callback = value.parent;
    if (ts.isReturnStatement(callback)) {
      callback = callback.parent;
      while (callback && !ts.isFunctionLike(callback)) callback = callback.parent;
    } else if (!((ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && callback.body === value)) return false;
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.asteriskToken) return false;
    const poll = skipParens(callback).parent;
    if (!ts.isCallExpression(poll) || poll.questionDotToken || poll.arguments[0] !== skipParens(callback) && unwrap(poll.arguments[0]) !== callback ||
        poll.arguments.length > 2) return false;
    const pollAccess = dot(poll.expression);
    if (!pollAccess || pollAccess.name.text !== 'poll' || !ts.isIdentifier(unwrap(pollAccess.expression)) ||
        quietKind(pollAccess.expression) !== 'expect') return false;
    let chain = skipParens(poll).parent, negated = false;
    if (ts.isPropertyAccessExpression(chain) && chain.name.text === 'not' && !chain.questionDotToken) { negated = true; chain = skipParens(chain).parent; }
    if (!ts.isPropertyAccessExpression(chain) || chain.questionDotToken) return false;
    const matcher = chain.name.text, assertion = chain.parent;
    if (!ts.isCallExpression(assertion) || assertion.expression !== chain || assertion.questionDotToken || !assertion.arguments.length ||
        assertion.arguments.length > 2 || !ts.isAwaitExpression(skipParens(assertion).parent)) return false;
    const expected = primitiveLiteral(assertion.arguments[0]);
    if (!expected) return false;
    const F = fallback.value, V = expected.value;
    if (['toBe', 'toEqual', 'toStrictEqual'].includes(matcher)) return negated ? Object.is(F, V) : !Object.is(F, V) && F !== V;
    if (matcher === 'toBeGreaterThan' && !negated) return typeof V === 'number' && (typeof F !== 'number' || F <= V);
    return false;
  }
  // Review hints for a `.catch` whose swallowed chain checks nothing (it
  // names no expect/assert and is not an asserting or check-named helper)
  // and that sits where it cannot decide the scenario's own outcome: in an
  // after-hook, in a route/intercept handler, or in a retry callback whose
  // own check still has to pass (a later toPass assertion, or a poll matcher
  // that the literal fallback cannot satisfy).
  const contexts = outcomeContexts({ scope, filename, receivers });
  function checkingChain(call) {
    let chain = unwrap(member(unwrap(call.expression))?.object ?? call.expression), named = false;
    walk(chain, item => { if (ts.isIdentifier(item) && ['expect', 'assert', 'should'].includes(item.text)) named = true; });
    if (named) return true;
    while (ts.isCallExpression(chain) && member(unwrap(chain.expression)) &&
      ['then', 'finally'].includes(member(unwrap(chain.expression)).name)) chain = unwrap(member(unwrap(chain.expression)).object);
    if (ts.isAwaitExpression(chain)) chain = unwrap(chain.expression);
    if (!ts.isCallExpression(chain)) return false;
    const callee = unwrap(chain.expression), name = ts.isIdentifier(callee) ? callee.text : member(callee)?.name ?? '';
    return /^(?:to[A-Z]|expect|assert|verify|check|ensure|should|validate)/.test(name) || assertingHelperCall(chain);
  }
  function retryChecked(call, fn, wrapper) {
    if (wrapper.wrapper === 'toPass') {
      // A hard expect statement later in the same callback body decides
      // whether this attempt passes.
      // The catch value is discarded (a statement), so it cannot steer a
      // branch or an early return past that assertion.
      if (!ts.isBlock(fn.body)) return false;
      let held = skipParens(call);
      if (ts.isAwaitExpression(held.parent) || ts.isVoidExpression(held.parent)) held = skipParens(held.parent);
      if (!ts.isExpressionStatement(held.parent) || held.parent.parent !== fn.body) return false;
      let statement = call;
      while (statement.parent && statement.parent !== fn.body) statement = statement.parent;
      const later = fn.body.statements.slice(fn.body.statements.indexOf(statement) + 1);
      return later.some(item => {
        if (!ts.isExpressionStatement(item)) return false;
        let value = unwrap(item.expression);
        if (ts.isAwaitExpression(value)) value = unwrap(value.expression);
        let base = value;
        while (ts.isCallExpression(base) || ts.isPropertyAccessExpression(base)) base = unwrap(base.expression);
        return value !== base && ts.isIdentifier(base) && base.text === 'expect' && quietKind(base) === 'expect' &&
          ts.isCallExpression(value) && /^to[A-Z]/.test(member(unwrap(value.expression))?.name ?? '') &&
          !value.getText(source).includes('.soft(');
      });
    }
    // poll: a positive literal matcher that the falsy literal fallback
    // (or an empty handler's undefined) can never satisfy, whatever path the
    // fallback takes through the callback, as long as every return of the
    // callback is the catch value or a literal that also fails the matcher.
    if (wrapper.negated) return false;
    const handler = unwrap(call.arguments[0]);
    const fallback = literalFallback(call) ?? (ts.isBlock(handler.body) && !handler.body.statements.length ? { value: undefined } : null);
    if (!fallback || fallback.value) return false;
    const args = wrapper.assertion.arguments;
    const expected = args.length ? primitiveLiteral(args[0]) : null;
    const fails = value => wrapper.matcher === 'toBeTruthy' ? !value :
      ['toBe', 'toEqual', 'toStrictEqual'].includes(wrapper.matcher) && expected !== null && Boolean(expected.value) && value !== expected.value;
    if (wrapper.matcher !== 'toBeTruthy' && !(expected && ['toBe', 'toEqual', 'toStrictEqual'].includes(wrapper.matcher))) return false;
    if (!fails(fallback.value)) return false;
    // The callback must return the catch value itself.
    let value = skipParens(call);
    if (ts.isAwaitExpression(value.parent)) value = skipParens(value.parent);
    if (fn.body === value) return true;
    if (!ts.isReturnStatement(value.parent)) return false;
    let other = false;
    (function visit(node) {
      if (other || (node !== fn && ts.isFunctionLike(node))) return;
      if (ts.isReturnStatement(node) && node !== value.parent) {
        const returned = node.expression ? primitiveLiteral(node.expression) : { value: undefined };
        if (!returned || !fails(returned.value)) other = true;
      }
      ts.forEachChild(node, visit);
    })(fn.body);
    return !other;
  }
  // `if (await l.isVisible().catch(() => false)) { await l.click(); }`, or
  // the same through one const read only by that `if`: the swallowed read
  // decides only whether an optional control (the same Locator or one inside
  // it) is clicked. The `if` has no else, its condition is the read alone
  // and not negated, and every branch statement is a click on that Locator
  // or a fixed sleep: no exit, assertion, navigation or helper call.
  const CLICKS = new Set(['click', 'dblclick', 'tap']);
  const prop = node => {
    node = unwrap(node);
    return ts.isPropertyAccessExpression(node) && !node.questionDotToken ? { object: node.expression, name: node.name.text } : null;
  };
  const squash = node => node.getText(source).replace(/\s+/g, '');
  function optionalClick(call) {
    const read = unwrap(call.expression.expression);
    const access = ts.isCallExpression(read) && !read.questionDotToken && !read.arguments.length && prop(read.expression);
    if (access?.name !== 'isVisible' || quietKind(access.object) !== 'locator') return false;
    const callback = unwrap(call.arguments[0]);
    if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.parameters.length ||
        unwrap(callback.body).kind !== ts.SyntaxKind.FalseKeyword) return false;
    let awaited = skipParens(call);
    if (!ts.isAwaitExpression(awaited.parent)) return false;
    awaited = skipParens(awaited.parent);
    let gate = awaited.parent;
    if (ts.isVariableDeclaration(gate) && gate.initializer === awaited && ts.isIdentifier(gate.name) &&
        gate.parent.flags & ts.NodeFlags.Const) {
      const symbol = receivers.checker.getSymbolAtLocation(gate.name), uses = [];
      walk(source, node => {
        if (ts.isIdentifier(node) && node !== gate.name && receivers.checker.getSymbolAtLocation(node) === symbol) uses.push(node);
      });
      if (uses.length !== 1) return false;
      awaited = skipParens(uses[0]);
      gate = awaited.parent;
    }
    if (!ts.isIfStatement(gate) || gate.expression !== awaited || gate.elseStatement) return false;
    const target = squash(unwrap(access.object));
    const statements = ts.isBlock(gate.thenStatement) ? gate.thenStatement.statements : [gate.thenStatement];
    let clicks = 0;
    const ok = statements.every(statement => {
      if (!ts.isExpressionStatement(statement)) return false;
      let step = unwrap(statement.expression);
      if (ts.isAwaitExpression(step)) step = unwrap(step.expression);
      const action = ts.isCallExpression(step) && !step.questionDotToken && prop(step.expression);
      if (!action) return false;
      const receiver = unwrap(action.object), text = squash(receiver);
      if (action.name === 'waitForTimeout') return quietKind(receiver) === 'page';
      if (!CLICKS.has(action.name) || !(text === target || text.startsWith(target + '.')) || quietKind(receiver) !== 'locator') return false;
      clicks++;
      return true;
    });
    return ok && clicks > 0;
  }
  function outcomeNeutralCatch(call) {
    if (checkingChain(call)) return null;
    const fns = contexts.functions(call);
    if (fns.some(fn => contexts.afterHook(fn))) return 'after-hook-cleanup';
    if (fns.some(fn => contexts.routeHandler(fn))) return 'mock-handler';
    const wrapper = fns.length ? contexts.retryWrapper(fns[0]) : null;
    if (wrapper && retryChecked(call, fns[0], wrapper)) return 'retry-wrapper';
    if (optionalClick(call)) return 'optional-click';
    return null;
  }
  function abruptFinally(block) {
    let abrupt = false;
    (function visit(node) {
      if (abrupt || node !== block && ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) || ts.isBreakStatement(node) || ts.isContinueStatement(node)) abrupt = true;
      ts.forEachChild(node, visit);
    })(block);
    return abrupt;
  }
  // A binding imported or required from Node's file-system modules; a name
  // spelled `rm` or `fs` alone proves nothing about what it does.
  const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'fs-extra']);
  function fsBinding(identifier) {
    const symbol = receivers.checker.getSymbolAtLocation(identifier);
    // An unbound name keeps the legacy spelling-based cleanup exemption.
    if (!symbol) return true;
    const declaration = symbol.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration) return false;
    let statement = declaration;
    while (statement && !ts.isImportDeclaration(statement) && !ts.isVariableDeclaration(statement)) statement = statement.parent;
    if (statement && ts.isImportDeclaration(statement)) return FS_MODULES.has(statement.moduleSpecifier.text);
    const initial = statement?.initializer && unwrap(statement.initializer);
    const required = initial && ts.isCallExpression(initial) && ts.isIdentifier(unwrap(initial.expression)) &&
      unwrap(initial.expression).text === 'require' && initial.arguments.length === 1 && ts.isStringLiteralLike(unwrap(initial.arguments[0]));
    return Boolean(required && FS_MODULES.has(unwrap(initial.arguments[0]).text));
  }
  function hasCleanup(call) {
    let found = false;
    walk(call, node => {
      if (!ts.isCallExpression(node)) return;
      const expression = unwrap(node.expression), access = member(expression);
      if ((ts.isIdentifier(expression) && ['rm','unlink'].includes(expression.text) && fsBinding(expression)) ||
        (access && ts.isIdentifier(unwrap(access.object)) && unwrap(access.object).text === 'fs' && ['rm','unlink'].includes(access.name) &&
          fsBinding(unwrap(access.object)))) found = true;
    });
    return found;
  }
  function returnedRejection(node) {
    node = unwrap(node);
    if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    if (!ts.isCallExpression(node)) return false;
    const access = member(node.expression);
    return access?.name === 'reject' && ts.isIdentifier(unwrap(access.object)) && unwrap(access.object).text === 'Promise';
  }
  // Local completion proof only; do not infer helper callers or outer handling.
  // A retry can recover only on a fresh successful pass. Prove that every
  // caller supplies a positive integral limit and the last failure escapes.
  // Local retry invariant: at the loop head the counter equals the number
  // of failures. Each failure increments it exactly once, and the Nth
  // throws before the loop can fall through. No caller supplies the bound.
  function localRetry(clause) {
    const attempt = clause.parent, block = attempt.parent, loop = block.parent;
    if (clause.variableDeclaration || attempt.finallyBlock || !ts.isBlock(block) ||
        !ts.isWhileStatement(loop) || loop.statement !== block || !ts.isBlock(loop.parent) ||
        block.statements.at(-1) !== attempt) return false;
    const fn = loop.parent.parent, lines = loop.parent.statements;
    if (!(ts.isMethodDeclaration(fn) || ts.isFunctionDeclaration(fn)) || fn.asteriskToken ||
        !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) || lines.at(-1) !== loop ||
        lines.length < 2) return false;
    const init = lines.at(-2);
    if (!ts.isVariableStatement(init) || !(init.declarationList.flags & ts.NodeFlags.Let) ||
        init.declarationList.declarations.length !== 1) return false;
    const counter = init.declarationList.declarations[0];
    if (!ts.isIdentifier(counter.name) || !counter.initializer || !ts.isNumericLiteral(counter.initializer) ||
        Number(counter.initializer.text) !== 0) return false;
    const awaited = line => ts.isExpressionStatement(line) && ts.isAwaitExpression(line.expression) &&
      ts.isCallExpression(line.expression.expression) && !line.expression.expression.questionDotToken;
    const body = attempt.tryBlock.statements;
    if (!block.statements.slice(0, -1).every(awaited) || body.length < 2 ||
        !body.slice(0, -1).every(awaited) || !ts.isReturnStatement(body.at(-1)) || body.at(-1).expression) return false;
    const [step, guard] = clause.block.statements;
    if (clause.block.statements.length !== 2 || !ts.isExpressionStatement(step) ||
        !ts.isPostfixUnaryExpression(step.expression) || step.expression.operator !== ts.SyntaxKind.PlusPlusToken ||
        !ts.isIfStatement(guard) || guard.elseStatement || !ts.isBlock(guard.thenStatement) ||
        guard.thenStatement.statements.length !== 1) return false;
    const head = loop.expression, test = guard.expression;
    if (!ts.isBinaryExpression(head) || head.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
        !ts.isBinaryExpression(test) || test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
        !ts.isNumericLiteral(head.right) || !ts.isNumericLiteral(test.right) ||
        !Number.isSafeInteger(Number(head.right.text)) || Number(head.right.text) < 1 ||
        Number(head.right.text) !== Number(test.right.text)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(counter.name);
    const refs = new Set([head.left, step.expression.operand, test.left]);
    if (symbol?.declarations?.length !== 1 || ![...refs].every(n => ts.isIdentifier(n) &&
        receivers.checker.getSymbolAtLocation(n) === symbol)) return false;
    const last = guard.thenStatement.statements[0];
    if (!ts.isThrowStatement(last) || !last.expression || !ts.isNewExpression(last.expression) ||
        !receivers.ambientError(last.expression.expression) || last.expression.arguments?.length !== 1 ||
        !ts.isStringLiteral(last.expression.arguments[0])) return false;
    let safe = true;
    walk(source, n => {
      if (ts.isWithStatement(n)) safe = false;
      if (!ts.isIdentifier(n)) return;
      if (n.pos >= fn.body.pos && n.end <= fn.body.end && n.text === counter.name.text &&
          n !== counter.name && !refs.has(n)) safe = false;
      if (['eval', 'globalThis', 'self', 'global'].includes(n.text)) safe = false;
      const parent = n.parent;
      if (n.text === 'Error' && !(ts.isNewExpression(parent) && parent.expression === n)) safe = false;
      // Reading a style does not expose the global object or Error binding.
      if (n.text === 'window' && !(ts.isPropertyAccessExpression(parent) && parent.expression === n &&
          parent.name.text === 'getComputedStyle' && ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent && !receivers.checker.getSymbolAtLocation(n))) safe = false;
    });
    return safe;
  }
  function boundedRetry(clause) {
    const statement = clause.parent, block = statement.parent, loop = block.parent;
    if (statement.finallyBlock || !ts.isBlock(block) || block.statements.length !== 1 ||
        !ts.isForStatement(loop) || loop.statement !== block || !ts.isBlock(loop.parent)) return false;
    const fn = loop.parent.parent;
    if (!ts.isFunctionDeclaration(fn) || !fn.name || fn.asteriskToken || fn.parent !== source ||
        fn.modifiers?.length !== 1 || fn.modifiers[0].kind !== ts.SyntaxKind.AsyncKeyword ||
        !fn.parameters.length || fn.parameters.some(p => p.dotDotDotToken || !ts.isIdentifier(p.name) ||
          p.name.text === 'this') || fn.body.statements.at(-1) !== loop) return false;
    const limit = fn.parameters.at(-1);
    const positive = n => n && ts.isNumericLiteral(n) && Number.isSafeInteger(Number(n.text)) && Number(n.text) > 0;
    if (!positive(limit.initializer)) return false;
    const init = loop.initializer, test = loop.condition, step = loop.incrementor;
    if (!init || !ts.isVariableDeclarationList(init) || !(init.flags & ts.NodeFlags.Let) ||
        init.declarations.length !== 1 || !test || !ts.isBinaryExpression(test) ||
        test.operatorToken.kind !== ts.SyntaxKind.LessThanEqualsToken || !step ||
        !ts.isPostfixUnaryExpression(step) || step.operator !== ts.SyntaxKind.PlusPlusToken) return false;
    const counter = init.declarations[0], error = clause.variableDeclaration;
    if (!ts.isIdentifier(counter.name) || !positive(counter.initializer) || Number(counter.initializer.text) !== 1 ||
        !error || !ts.isIdentifier(error.name)) return false;
    const [branch, delay] = clause.block.statements;
    if (clause.block.statements.length !== 2 || !ts.isIfStatement(branch) || branch.elseStatement ||
        !ts.isBinaryExpression(branch.expression) || branch.expression.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
        !ts.isBlock(branch.thenStatement) || branch.thenStatement.statements.length !== 1 ||
        !ts.isExpressionStatement(delay) || !ts.isAwaitExpression(delay.expression)) return false;
    const rethrow = branch.thenStatement.statements[0], wait = delay.expression.expression;
    if (!ts.isThrowStatement(rethrow) || !rethrow.expression || !ts.isCallExpression(wait) ||
        !ts.isPropertyAccessExpression(wait.expression) || !ts.isIdentifier(wait.expression.expression) ||
        wait.expression.name.text !== 'waitForTimeout' || wait.arguments.length !== 1 || !positive(wait.arguments[0]) ||
        wait.questionDotToken || wait.expression.questionDotToken) return false;
    const lines = statement.tryBlock.statements;
    if (!lines.length || !ts.isReturnStatement(lines.at(-1)) || lines.at(-1).expression ||
        !lines.slice(0, -1).every(line => ts.isVariableStatement(line) ||
          (ts.isExpressionStatement(line) && ts.isAwaitExpression(line.expression)))) return false;
    const checker = receivers.checker;
    const matches = (decl, refs) => {
      const sym = checker.getSymbolAtLocation(decl.name);
      return sym?.declarations?.length === 1 && sym.declarations[0] === decl &&
        refs.every(ref => ts.isIdentifier(ref) && checker.getSymbolAtLocation(ref) === sym);
    };
    const counters = [test.left, step.operand, branch.expression.left];
    const limits = [test.right, branch.expression.right];
    if (!matches(counter, counters) || !matches(limit, limits) || !matches(error, [rethrow.expression]) ||
        !matches(fn, [])) return false;
    const allowed = new Set([counter.name, limit.name, ...counters, ...limits]);
    let safe = true, calls = 0;
    walk(source, item => {
      if (!safe) return;
      if (ts.isWithStatement(item) || ts.isExportDeclaration(item) && !item.moduleSpecifier) safe = false;
      if (!ts.isIdentifier(item)) return;
      if (item.text === 'eval' || item.text === 'arguments') safe = false;
      if (item.pos >= fn.pos && item.end <= fn.end &&
          (item.text === counter.name.text || item.text === limit.name.text) && !allowed.has(item)) safe = false;
      if (item === fn.name || item.text !== fn.name.text) return;
      const call = item.parent;
      if (!ts.isCallExpression(call) || call.expression !== item || call.questionDotToken ||
          !ts.isAwaitExpression(call.parent) || !matches(fn, [item]) || call.arguments.some(ts.isSpreadElement) ||
          !(call.arguments.length === fn.parameters.length - 1 ||
            call.arguments.length === fn.parameters.length && positive(call.arguments.at(-1)))) safe = false;
      else calls++;
    });
    return safe && calls > 0;
  }
  function trivialRethrow(clause) {
    if (!ts.isTryStatement(clause.parent) || clause.parent.finallyBlock ||
        !clause.variableDeclaration || !ts.isIdentifier(clause.variableDeclaration.name) ||
        clause.block.statements.length !== 1) return false;
    const line = clause.block.statements[0];
    if (!ts.isThrowStatement(line) || !line.expression || !ts.isIdentifier(line.expression) ||
        line.expression.text !== clause.variableDeclaration.name.text) return false;
    for (let parent = clause.parent; parent; parent = parent.parent) {
      if (ts.isFunctionLike(parent)) return !parent.asteriskToken;
    }
    return true;
  }
  // An exception may be translated without preserving its identity. Prove
  // local abrupt completion separately from the provenance of the try body.
  // Exclude arbitrary calls (including runner skips) even before a final throw.
  const stableConstructors = new Map();
  function stableException(name) {
    if (stableConstructors.has(name)) return stableConstructors.get(name);
    let stable = true;
    walk(source, node => {
      if (!stable) return;
      if (ts.isWithStatement(node)) stable = false;
      if (!ts.isIdentifier(node)) return;
      if (['globalThis', 'global', 'window', 'self', 'eval'].includes(node.text)) stable = false;
      if (node.text !== name) return;
      const owner = node.parent;
      if (ts.isNewExpression(owner) && owner.expression === node ||
          ts.isBinaryExpression(owner) && owner.right === node && owner.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) return;
      stable = false;
    });
    stableConstructors.set(name, stable);
    return stable;
  }
  const PATH_STRINGS = new Set(['join', 'resolve', 'basename', 'dirname', 'extname', 'normalize', 'relative']);
  // Template coercion can execute user code. Only fold strings and
  // previously computed strings from an unescaped built-in path module.
  function exceptionText(node, depth = 0) {
    if (depth > 12) return false;
    node = unwrap(node);
    if (ts.isStringLiteralLike(node)) return true;
    if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => exceptionText(span.expression, depth + 1));
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return exceptionText(node.left, depth + 1) && exceptionText(node.right, depth + 1);
    if (!ts.isIdentifier(node)) return false;
    const checker = receivers.checker;
    const symbol = checker.getSymbolAtLocation(node);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer ||
        decl.end >= node.getStart(source) || isWritten(source, checker, symbol)) return false;
    const init = unwrap(decl.initializer);
    if (!ts.isCallExpression(init)) return exceptionText(init, depth + 1);
    const access = dot(init.expression);
    if (!access || init.questionDotToken || !ts.isIdentifier(access.expression) ||
        !PATH_STRINGS.has(access.name.text)) return false;
    const module = checker.getSymbolAtLocation(access.expression);
    const imp = module?.declarations?.length === 1 && module.declarations[0];
    if (!imp || !ts.isImportClause(imp) || imp.isTypeOnly || imp.namedBindings ||
        !ts.isImportDeclaration(imp.parent) || !['path', 'node:path'].includes(imp.parent.moduleSpecifier.text)) return false;
    let isolated = true;
    walk(source, item => {
      if (ts.isStringLiteralLike(item) && item !== imp.parent.moduleSpecifier &&
          ['node:path', 'path', 'path/posix', 'path/win32', 'node:path/posix', 'node:path/win32'].includes(item.text)) isolated = false;
      if (!isolated || item === imp.name || !ts.isIdentifier(item) || item.text !== access.expression.text) return;
      const use = item.parent;
      if (checker.getSymbolAtLocation(item) !== module || !ts.isPropertyAccessExpression(use) ||
          use.expression !== item || !ts.isCallExpression(use.parent) || use.parent.expression !== use ||
          !PATH_STRINGS.has(use.name.text)) isolated = false;
    });
    return isolated;
  }
  // Follow only transparent block exits. An empty catch at the end of
  // an if arm falls through to the same next statement as the if itself.
  // A loop, outer try, disposer or intervening statement breaks that proof.
  function terminalThrow(clause) {
    if (clause.block.statements.length || clause.variableDeclaration) return null;
    let bypass = false;
    walk(clause.parent.tryBlock, node => {
      if (ts.isCallExpression(node) && ['skip', 'fixme'].includes(member(unwrap(node.expression))?.name))
        bypass = true;
    });
    if (bypass) return null;
    let step = clause.parent;
    for (let depth = 0; depth < 16; depth++) {
      const parent = step.parent;
      if (ts.isIfStatement(parent) && (parent.thenStatement === step || parent.elseStatement === step)) {
        step = parent;
        continue;
      }
      if (!ts.isBlock(parent) || parent.statements.some(line =>
          ts.isVariableStatement(line) && line.declarationList.flags & ts.NodeFlags.Using)) return null;
      const last = parent.statements.at(-1);
      if (ts.isFunctionLike(parent.parent) && parent.parent.body === parent) {
        return parent.statements.at(-2) === step && ts.isThrowStatement(last) ? last : null;
      }
      if (last !== step) return null;
      step = parent;
    }
    return null;
  }
  function translatedFailure(clause) {
    if (clause.parent.finallyBlock) return false;
    const caught = clause.variableDeclaration?.name;
    if (caught && !ts.isIdentifier(caught)) return false;
    for (let parent = clause.parent; parent; parent = parent.parent) {
      if (!ts.isFunctionLike(parent)) continue;
      if (parent.asteriskToken) return false;
      break;
    }
    const same = node => caught && ts.isIdentifier(node) && node.text === caught.text &&
      receivers.checker.getSymbolAtLocation(node) === receivers.checker.getSymbolAtLocation(caught);
    let translated = false;
    function safe(line) {
      if (ts.isBlock(line)) return line.statements.every(safe);
      if (ts.isIfStatement(line)) return same(unwrap(line.expression)) &&
        safe(line.thenStatement) && (!line.elseStatement || safe(line.elseStatement));
      if (!ts.isThrowStatement(line) || !line.expression) return false;
      const value = line.expression;
      if (same(value)) return true;
      if (!ts.isNewExpression(value) || !ts.isIdentifier(value.expression) ||
          !['Error', 'TypeError', 'RangeError', 'SyntaxError', 'DOMException'].includes(value.expression.text) ||
          receivers.checker.getSymbolAtLocation(value.expression) ||
          !value.arguments?.every(arg => exceptionText(arg))) return false;
      translated = true;
      return stableException(value.expression.text);
    }
    const terminal = terminalThrow(clause);
    if (terminal) return safe(terminal) && translated;
    if (!safe(clause.block) || !translated) return false;
    const exits = outcomes(clause.block);
    return exits.size === 1 && exits.has('throw');
  }
  // Only prove simple lexical all-path throws. A return before the final throw
  // can resolve the catch; a nested callback throw says nothing about this one.
  // Promise.reject needs additional global/mutation proof and stays a gap.
  // `test.skip(...)`, `test.fixme(...)`, `test.info().skip()`, `testInfo.skip()`
  // or `this.skip()`: the runner ends the test as skipped, so a catch that
  // reaches one has swallowed the failure even if a throw follows.
  function skipCall(statement) {
    const call = ts.isExpressionStatement(statement) && unwrap(statement.expression);
    if (!call || !ts.isCallExpression(call)) return false;
    const access = member(unwrap(call.expression));
    if (!access || !['skip', 'fixme'].includes(access.name)) return false;
    const receiver = unwrap(access.object);
    if (receiver.kind === ts.SyntaxKind.ThisKeyword) return true;
    if (ts.isIdentifier(receiver) && /testinfo/i.test(receiver.text)) return true;
    if (ts.isCallExpression(receiver) && member(unwrap(receiver.expression))?.name === 'info') return true;
    const value = scope.expression(filename, receiver);
    return value.complete && value.kind === 'playwright-test';
  }
  function outcomes(statement) {
    if (skipCall(statement)) return new Set(['return']);
    if (ts.isThrowStatement(statement)) return new Set(['throw']);
    if (ts.isReturnStatement(statement)) return new Set([
      statement.expression && returnedRejection(statement.expression) ? 'unknown' : 'return',
    ]);
    if (ts.isBlock(statement)) {
      const result = new Set(['next']);
      for (const child of statement.statements) {
        if (!result.delete('next')) break;
        for (const value of outcomes(child)) result.add(value);
      }
      return result;
    }
    if (ts.isIfStatement(statement)) return new Set([
      ...outcomes(statement.thenStatement),
      ...(statement.elseStatement ? outcomes(statement.elseStatement) : ['next']),
    ]);
    if (ts.isExpressionStatement(statement) || ts.isVariableStatement(statement) ||
        ts.isEmptyStatement(statement) || ts.isFunctionDeclaration(statement)) return new Set(['next']);
    return new Set(['unknown']);
  }
  // ---- swallowed assertions and callbacks (try/catch, rejection handlers) ----
  const ASYNC_MATCHERS = new Set(['toBeVisible', 'toBeHidden', 'toHaveText', 'toContainText', 'toHaveCount', 'toBeEnabled',
    'toBeDisabled', 'toBeChecked', 'toBeEditable', 'toBeEmpty', 'toHaveValue', 'toHaveValues', 'toHaveAttribute', 'toHaveClass',
    'toHaveCSS', 'toHaveId', 'toHaveJSProperty', 'toBeAttached', 'toBeFocused', 'toBeInViewport', 'toHaveURL', 'toHaveTitle',
    'toHaveScreenshot', 'toHaveAccessibleName', 'toHaveAccessibleDescription', 'toHaveRole', 'toMatchAriaSnapshot', 'toContainClass', 'toPass']);
  let cypressFile;
  function chaiGlobal(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node) || !['expect', 'assert'].includes(node.text) || receivers.checker.getSymbolAtLocation(node)) return false;
    if (cypressFile === undefined) cypressFile = framework.frameworks.includes('cypress');
    return cypressFile;
  }
  // An assertion call: a Playwright `expect(...)` matcher (also soft/poll and
  // modifiers), or an ambient Chai `expect(...)`/`assert(...)` in a Cypress
  // file. A cy command is queued, never thrown synchronously, so it is not one.
  function assertionCall(node) {
    node = unwrap(node);
    if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    if (!ts.isCallExpression(node)) return false;
    const callee = unwrap(node.expression);
    if (chaiGlobal(callee)) return true;
    const access = member(callee);
    if (access && chaiGlobal(access.object)) return unwrap(access.object).text === 'assert';
    if (!access || !/^to[A-Z]/.test(access.name ?? '')) return false;
    let base = unwrap(access.object), modifier, rejecting = false;
    while ((modifier = member(base)) && ['not', 'resolves', 'rejects'].includes(modifier.name)) {
      if (modifier.name !== 'not') rejecting = true;
      base = unwrap(modifier.object);
    }
    if (!ts.isCallExpression(base)) return false;
    let root = unwrap(base.expression);
    const wrapper = member(root);
    // A soft assertion records its failure without throwing: nothing to swallow.
    if (wrapper?.name === 'soft') return false;
    if (wrapper?.name === 'poll') { root = unwrap(wrapper.object); rejecting = true; }
    const value = receivers.expression(root);
    if (!value.complete || value.kind !== 'expect') return false;
    // An unawaited web-first matcher rejects later, outside any try block:
    // 'pending' (still an assertion for .then/.catch/allSettled handlers).
    if (rejecting || ASYNC_MATCHERS.has(access.name)) {
      const outer = skipParens(node).parent;
      if (!outer || !ts.isAwaitExpression(outer)) return 'pending';
    }
    return true;
  }
  // The enclosing function's own plain parameter, called as a function.
  function parameterCall(node, fn) {
    node = unwrap(node);
    if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    if (!ts.isCallExpression(node) || !ts.isIdentifier(unwrap(node.expression))) return false;
    const symbol = receivers.checker.getSymbolAtLocation(unwrap(node.expression));
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    return Boolean(declaration && ts.isParameter(declaration) && declaration.parent === fn && ts.isIdentifier(declaration.name) &&
      !declaration.dotDotDotToken && !isWritten(source, receivers.checker, symbol));
  }
  // What a try block runs that a swallowing catch would hide: 'assertion',
  // 'callback' (a helper invoking its function parameter), or null.
  function guardedWork(block) {
    const fn = ts.getContainingFunction(block);
    let found = null;
    const indices = new Set();
    (function visit(node) {
      if (found === 'assertion') return;
      if (node !== block && ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node)) {
        if (assertionCall(node) === true) { found = 'assertion'; return; }
        if (fn && parameterCall(node, fn)) {
          found = 'callback';
          const declaration = receivers.checker.getSymbolAtLocation(unwrap(node.expression))?.declarations?.[0];
          if (declaration) indices.add(fn.parameters.indexOf(declaration));
        }
      }
      ts.forEachChild(node, visit);
    })(block);
    if (found === 'callback' && !callbackAsserts(fn, indices)) return null;
    return found;
  }
  // Syntactic: a function body that calls `expect(...)`, `expect.soft/poll`,
  // `assert...` or a `.should(...)`; used for callers in other files too.
  function assertsSyntactically(body) {
    let found = false;
    walk(body, node => {
      if (found || !ts.isCallExpression(node)) return;
      let callee = unwrap(node.expression);
      const access = member(callee);
      if (access && ['should', 'and'].includes(access.name)) { found = true; return; }
      while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) callee = unwrap(callee.expression);
      if (ts.isIdentifier(callee) && ['expect', 'assert'].includes(callee.text)) found = true;
    });
    return found;
  }
  // The wrapper swallows a failure only if some caller hands it an asserting
  // callback: a same-file call, or a call in a pinned module that imports it.
  function callbackAsserts(fn, indices) {
    if (!fn || !indices.size) return false;
    let name = null, owner = null;
    if (ts.isFunctionDeclaration(fn) && fn.name) name = fn.name;
    else if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) name = fn.parent.name;
    else if ((ts.isMethodDeclaration(fn) || (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isPropertyAssignment(fn.parent)) &&
        ts.isObjectLiteralExpression((ts.isMethodDeclaration(fn) ? fn : fn.parent).parent)) {
      const property = ts.isMethodDeclaration(fn) ? fn : fn.parent, object = property.parent;
      if (ts.isVariableDeclaration(object.parent) && ts.isIdentifier(object.parent.name) && property.name && ts.isIdentifier(property.name)) {
        owner = receivers.checker.getSymbolAtLocation(object.parent.name); name = property.name;
      }
    }
    if (!name) return false;
    const target = owner ? null : receivers.checker.getSymbolAtLocation(name);
    const asserting = (argument, sameFile) => {
      const value = argument && unwrap(argument);
      if (!value) return false;
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return assertsSyntactically(value.body);
      if (!sameFile || !ts.isIdentifier(value)) return false;
      const declaration = receivers.checker.getSymbolAtLocation(value)?.declarations?.[0];
      const body = declaration && (ts.isFunctionDeclaration(declaration) ? declaration.body :
        ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isFunctionLike(unwrap(declaration.initializer)) ? unwrap(declaration.initializer).body : null);
      return Boolean(body && assertsSyntactically(body));
    };
    let found = false;
    walk(source, node => {
      if (found || !ts.isCallExpression(node)) return;
      const callee = unwrap(node.expression), access = member(callee);
      const match = owner ? access?.name === name.text && ts.isIdentifier(unwrap(access.object)) && receivers.checker.getSymbolAtLocation(unwrap(access.object)) === owner
        : ts.isIdentifier(callee) && receivers.checker.getSymbolAtLocation(callee) === target;
      if (match && [...indices].some(index => asserting(node.arguments[index], true))) found = true;
    });
    if (found || owner) return found;
    // Importers: calls of the binding each import names, matched by text.
    const importers = typeof scope.importersOf === 'function' ? scope.importersOf(filename) : null;
    for (const importer of importers ?? []) {
      const locals = new Set();
      for (const reference of importer.references) {
        const bindings = ts.isImportDeclaration(reference) && reference.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements)
          if ((item.propertyName || item.name).text === name.text) locals.add(item.name.text);
        // `const { name } = require('./helpers')`.
        const holder = ts.isCallExpression(reference) && reference.parent;
        if (holder && ts.isVariableDeclaration(holder) && ts.isObjectBindingPattern(holder.name)) for (const item of holder.name.elements)
          if (ts.isIdentifier(item.name) && ((item.propertyName && ts.isIdentifier(item.propertyName) ? item.propertyName : item.name).text === name.text)) locals.add(item.name.text);
      }
      if (!locals.size) continue;
      walk(importer.model.source, node => {
        if (found || !ts.isCallExpression(node) || !ts.isIdentifier(unwrap(node.expression)) || !locals.has(unwrap(node.expression).text)) return;
        if ([...indices].some(index => asserting(node.arguments[index], false))) found = true;
      });
      if (found) break;
    }
    return found;
  }
  // Inside (at any depth) a callback registered on a proven Playwright test
  // object, or on an unbound Cypress test/hook global.
  function testContext(node) {
    for (let fn = node.parent; fn; fn = fn.parent) {
      if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !ts.isCallExpression(fn.parent) || fn.parent.arguments.at(-1) !== fn) continue;
      if (fn.asteriskToken) return false;
      let root = unwrap(fn.parent.expression), access;
      while ((access = member(root)) && ['only', 'skip', 'fixme', 'fail', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'step'].includes(access.name))
        root = unwrap(access.object);
      const value = scope.expression(filename, root);
      if (value.complete && value.kind === 'playwright-test') return true;
      if (ts.isIdentifier(root) && ['it', 'test', 'specify', 'before', 'beforeEach', 'after', 'afterEach'].includes(root.text)) {
        const proof = scope.cypressGlobal(filename, root);
        if (proof.complete && ['cypress-test', 'cypress-hook'].includes(proof.kind)) return true;
      }
    }
    return false;
  }
  let helperOnly = false;
  // A Playwright/Cypress file (a page object or helper module) imported by a
  // pinned test file: a swallowed proven assertion there hides a failure from
  // the importing test, as in a helper module of tests.
  let testImporters;
  function importedByTests() {
    if (testImporters === undefined) {
      const importers = scope.importersOf?.(filename);
      testImporters = Boolean(importers?.some(item => scope.framework(item.file).frameworks.some(name => ['playwright', 'cypress'].includes(name))));
    }
    return testImporters;
  }
  function record3(node, variant, patternId = '#3') {
    const start = node.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId, severity: 'P0', disposition: 'candidate', origin: 'ast', variant,
      file: filename, line: position.line + 1, column: position.character + 1, start, end: node.end });
  }
  // On the catch path an empty serialized list stays empty through a
  // native map, filter or flatMap. None invokes its callback on an empty list.
  // Require the hard assertion immediately, before either list can escape.
  function emptyRecoveryFails(clause) {
    const attempt = clause.parent, block = attempt.parent, fn = block.parent;
    if (attempt.finallyBlock || clause.variableDeclaration || clause.block.statements.length !== 1 ||
        !fn || !ts.isArrowFunction(fn) || fn.body !== block || fn.modifiers?.length || fn.parameters.length ||
        !ts.isBlock(block) || block.statements.at(-1) !== attempt || attempt.tryBlock.statements.length !== 1) return false;
    const fallback = clause.block.statements[0], read = attempt.tryBlock.statements[0];
    if (!ts.isReturnStatement(fallback) || !fallback.expression || !ts.isArrayLiteralExpression(fallback.expression) ||
        fallback.expression.elements.length || !ts.isReturnStatement(read) || !read.expression ||
        !ts.isCallExpression(read.expression) || read.expression.questionDotToken) return false;
    const parse = dot(read.expression.expression);
    if (!parse || parse.name.text !== 'parse' || !ts.isIdentifier(parse.expression) || parse.expression.text !== 'JSON' ||
        receivers.checker.getSymbolAtLocation(parse.expression) || read.expression.arguments.length !== 1) return false;
    let raw = unwrap(read.expression.arguments[0]);
    if (ts.isBinaryExpression(raw) && ts.isStringLiteralLike(raw.right) &&
        [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(raw.operatorToken.kind))
      raw = unwrap(raw.left);
    if (!ts.isIdentifier(raw) && !(ts.isPropertyAccessExpression(raw) && ts.isIdentifier(raw.expression))) return false;
    const call = fn.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 ||
        call.arguments[0] !== fn || !ts.isAwaitExpression(call.parent)) return false;
    const access = dot(call.expression);
    if (!access || access.name.text !== 'evaluate' || !receivers.isolatedPage(access.expression) ||
        !receivers.isolatedBuiltin('Array') || !receivers.isolatedBuiltin('JSON')) return false;
    function constant(line) {
      if (!line || !ts.isVariableStatement(line) || !(line.declarationList.flags & ts.NodeFlags.Const) ||
          line.declarationList.declarations.length !== 1) return null;
      const decl = line.declarationList.declarations[0];
      return ts.isIdentifier(decl.name) && decl.initializer ? decl : null;
    }
    const rows = call.parent.parent;
    if (!ts.isVariableDeclaration(rows) || rows.initializer !== call.parent) return false;
    const line = rows.parent.parent;
    if (constant(line) !== rows || !directTestStatement(line)) return false;
    const lines = line.parent.statements, index = lines.indexOf(line);
    const checker = receivers.checker;
    const same = (id, decl) => ts.isIdentifier(id) && checker.getSymbolAtLocation(id)?.declarations?.length === 1 &&
      checker.getSymbolAtLocation(id).declarations[0] === decl;
    let result = rows, cursor = index + 1;
    for (let next; (next = constant(lines[cursor])); cursor++) {
      const project = next.initializer;
      if (!ts.isCallExpression(project) || project.questionDotToken || project.arguments.length !== 1 ||
          !ts.isArrowFunction(project.arguments[0])) return false;
      const op = dot(project.expression);
      if (!op || !['map', 'filter', 'flatMap'].includes(op.name.text) || !same(op.expression, result)) return false;
      result = next;
    }
    const check = lines[cursor];
    if (!check || !ts.isExpressionStatement(check)) return false;
    const match = check.expression;
    if (!ts.isCallExpression(match) || match.questionDotToken || match.arguments.length !== 1 ||
        !ts.isNumericLiteral(match.arguments[0])) return false;
    const method = dot(match.expression), bound = Number(match.arguments[0].text);
    if (!method || !Number.isSafeInteger(bound) ||
        !(method.name.text === 'toBeGreaterThan' && bound >= 0 ||
          method.name.text === 'toBeGreaterThanOrEqual' && bound > 0)) return false;
    const subject = method.expression;
    if (!ts.isCallExpression(subject) || subject.questionDotToken || subject.arguments.length !== 1 ||
        !ts.isIdentifier(subject.expression) || quietKind(subject.expression, false) !== 'playwright-expect') return false;
    const length = dot(subject.arguments[0]), expect = checker.getSymbolAtLocation(subject.expression);
    if (!length || length.name.text !== 'length' || !same(length.expression, result) ||
        !expect || isWritten(source, checker, expect, { properties: true })) return false;
    let safe = true;
    walk(source, ref => {
      if (!safe || !ts.isIdentifier(ref)) return;
      const use = ref.parent;
      if (ts.isShorthandPropertyAssignment(use) && checker.getShorthandAssignmentValueSymbol(use) === expect) safe = false;
      if (checker.getSymbolAtLocation(ref) !== expect || ts.isImportSpecifier(use)) return;
      if (!ts.isCallExpression(use) || use.expression !== ref) safe = false;
    });
    return safe;
  }

  // A synchronous response predicate returning false rejects this response.
  // Check only local non-acceptance and consumption of the original wait.
  // This says nothing about whether a later response is the intended one.
  function rejectedUrlMatch(clause) {
    const attempt = clause.parent, fn = attempt.parent.parent;
    const caught = clause.block.statements;
    if (attempt.finallyBlock || clause.variableDeclaration || caught.length !== 1 ||
        !ts.isReturnStatement(caught[0]) || caught[0].expression?.kind !== ts.SyntaxKind.FalseKeyword ||
        !fn || !ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1 ||
        fn.body !== attempt.parent || fn.body.statements.at(-1) !== attempt) return false;
    const response = fn.parameters[0], wait = fn.parent;
    if (!ts.isIdentifier(response.name) || response.initializer || response.dotDotDotToken ||
        !ts.isCallExpression(wait) || wait.arguments[0] !== fn || wait.arguments.length > 2 ||
        wait.questionDotToken || wait.typeArguments) return false;
    const api = dot(wait.expression), options = wait.arguments[1];
    if (!api || api.name.text !== 'waitForResponse' || !ts.isIdentifier(api.expression) ||
        quietKind(api.expression) !== 'page' || !immutableSymbol(api.expression)) return false;
    if (options) {
      if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false;
      const prop = options.properties[0];
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || prop.name.text !== 'timeout' ||
          !ts.isNumericLiteral(prop.initializer)) return false;
    }
    const checker = receivers.checker, binding = immutableSymbol(response.name);
    if (!binding || !receivers.stablePrototypes() || !receivers.isolatedBuiltin('URL')) return false;
    const same = node => ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === binding;
    function method(node, name) {
      if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length || node.typeArguments) return false;
      const access = dot(node.expression);
      return access && access.name.text === name && access.expression;
    }
    function rejection(node) {
      if (ts.isBinaryExpression(node)) {
        if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken) return rejection(node.left) && rejection(node.right);
        if (node.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
            !ts.isStringLiteral(node.right)) return false;
        const request = method(node.left, 'method');
        const owner = request && method(request, 'request');
        return owner && same(owner);
      }
      const owner = ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken &&
        method(node.operand, 'ok');
      return owner && same(owner);
    }
    for (const line of fn.body.statements.slice(0, -1)) {
      if (!ts.isIfStatement(line) || line.elseStatement || !rejection(line.expression)) return false;
      const body = line.thenStatement;
      const ret = ts.isBlock(body) ? body.statements.length === 1 && body.statements[0] : body;
      if (!ret || !ts.isReturnStatement(ret) || ret.expression?.kind !== ts.SyntaxKind.FalseKeyword) return false;
    }
    function constant(line) {
      if (!ts.isVariableStatement(line) || line.declarationList.declarations.length !== 1 ||
          (line.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return null;
      const d = line.declarationList.declarations[0];
      return ts.isIdentifier(d.name) && d.initializer ? d : null;
    }
    const lines = attempt.tryBlock.statements;
    if (lines.length !== 2 || !ts.isReturnStatement(lines[1])) return false;
    const path = constant(lines[0]), read = path && dot(path.initializer);
    const url = read && read.expression;
    if (!url || !['pathname','host','hostname','origin'].includes(read.name.text) ||
        !ts.isNewExpression(url) || url.typeArguments || url.arguments?.length !== 1 ||
        !ts.isIdentifier(url.expression) || url.expression.text !== 'URL' || checker.getSymbolAtLocation(url.expression)) return false;
    const owner = method(url.arguments[0], 'url'), result = lines[1].expression;
    if (!owner || !same(owner) || !result || !ts.isCallExpression(result) || result.questionDotToken ||
        result.typeArguments || result.arguments.length !== 1) return false;
    const match = dot(result.expression), value = immutableSymbol(path.name);
    if (!match || !value) return false;
    const isPath = node => ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === value;
    if (match.name.text === 'test') {
      if (!ts.isRegularExpressionLiteral(match.expression) || !isPath(result.arguments[0]) ||
          !receivers.isolatedBuiltin('RegExp')) return false;
    } else if (!['startsWith','endsWith','includes'].includes(match.name.text) || !isPath(match.expression) ||
        !ts.isStringLiteral(result.arguments[0]) || !receivers.isolatedBuiltin('String')) return false;
    // Follow a single closed helper boundary. An ignored helper result
    // or a derived Promise need not propagate a timeout to its test.
    function consumed(awaited) {
      const parent = awaited.parent;
      if (ts.isExpressionStatement(parent)) return parent;
      if (!ts.isVariableDeclaration(parent)) return null;
      const line = parent.parent.parent;
      return constant(line)?.initializer === awaited ? line : null;
    }
    function observed(line) {
      if (directTestStatement(line)) return true;
      const helper = ts.getContainingFunction(line);
      if (!helper || helper.body !== line.parent || helper.asteriskToken ||
          !helper.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return false;
      const calls = receivers.helperCalls(helper);
      return calls?.length > 0 && calls.every(call => {
        const site = ts.isAwaitExpression(call.parent) && consumed(call.parent);
        return site && directTestStatement(site);
      });
    }
    if (ts.isAwaitExpression(wait.parent)) {
      const site = consumed(wait.parent);
      return site && observed(site);
    }
    const decl = wait.parent;
    if (!ts.isVariableDeclaration(decl)) return false;
    const start = decl.parent.parent, block = start.parent;
    if (constant(start) !== decl || !ts.isBlock(block) || ts.getContainingFunction(wait)?.body !== block) return false;
    const promise = immutableSymbol(decl.name);
    if (!promise) return false;
    let awaited = null, isolated = true;
    walk(block, ref => {
      if (!ts.isIdentifier(ref) || ref === decl.name) return;
      if (ts.isShorthandPropertyAssignment(ref.parent) &&
          checker.getShorthandAssignmentValueSymbol(ref.parent) === promise) isolated = false;
      if (checker.getSymbolAtLocation(ref) !== promise) return;
      if (awaited || !ts.isAwaitExpression(ref.parent)) isolated = false;
      else awaited = ref.parent;
    });
    if (!isolated || !awaited) return false;
    for (const line of block.statements.slice(block.statements.indexOf(start) + 1)) {
      if (consumed(awaited) === line) return observed(line);
      if (!ts.isExpressionStatement(line) || !ts.isAwaitExpression(line.expression) ||
          !ts.isCallExpression(line.expression.expression)) return false;
    }
    return false;
  }
  // Only trace the exceptional edge. A fresh [] from a private parser
  // cannot satisfy a positive membership or nonzero length requirement.
  // Every use must reach such a check, including after a negative membership
  // check which would pass on an empty array by itself.
  // Absolute and relative inputs take different paths through URL parsing.
  // Only the synchronous conversion is protected. Both branches feed the
  // same awaited request and hard status check outside the catch.
  function checkedUrlFallback(clause) {
    const statement = clause.parent, lines = statement.parent.statements;
    if (!lines || statement.finallyBlock || clause.variableDeclaration || clause.block.statements.length !== 1 ||
        statement.tryBlock.statements.length !== 2) return false;
    const index = lines.indexOf(statement);
    function variable(line, flag) {
      if (!line || !ts.isVariableStatement(line) || !(line.declarationList.flags & flag) ||
          line.declarationList.declarations.length !== 1) return null;
      const decl = line.declarationList.declarations[0];
      return ts.isIdentifier(decl.name) ? decl : null;
    }
    const target = variable(lines[index - 1], ts.NodeFlags.Let);
    const parsed = variable(statement.tryBlock.statements[0], ts.NodeFlags.Const);
    const init = parsed?.initializer;
    if (!target || target.initializer || !init || !ts.isNewExpression(init) ||
        !ts.isIdentifier(init.expression) || init.expression.text !== 'URL' ||
        receivers.checker.getSymbolAtLocation(init.expression) || !stableException('URL') ||
        !receivers.isolatedBuiltin('Object') || init.arguments?.length !== 1 ||
        !ts.isIdentifier(init.arguments[0])) return false;
    const binding = node => {
      const symbol = ts.isIdentifier(node) && receivers.checker.getSymbolAtLocation(node);
      return symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    };
    const input = binding(init.arguments[0]);
    if (!input || !ts.isVariableDeclaration(input) || !ts.isIdentifier(input.name) ||
        input === target || input.end >= statement.pos) return false;
    function assignment(line) {
      const expr = ts.isExpressionStatement(line) && line.expression;
      return expr && ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        binding(expr.left) === target ? expr.right : null;
    }
    const success = assignment(statement.tryBlock.statements[1]);
    const fallback = assignment(clause.block.statements[0]);
    if (!success || !ts.isPropertyAccessExpression(success) || success.questionDotToken ||
        success.name.text !== 'pathname' || binding(success.expression) !== parsed ||
        !fallback || binding(fallback) !== input) return false;
    const result = variable(lines[index + 1], ts.NodeFlags.Const), check = lines[index + 2];
    const call = result?.initializer && ts.isAwaitExpression(result.initializer) && result.initializer.expression;
    const get = call && ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
    if (!get || get.name.text !== 'get' || !ts.isIdentifier(get.expression) || call.arguments.length !== 1 ||
        !check || !ts.isExpressionStatement(check)) return false;
    const url = call.arguments[0], symbol = immutableSymbol(result.name);
    if (!ts.isTemplateExpression(url) || url.templateSpans.length !== 2 || url.head.text ||
        url.templateSpans.some(span => span.literal.text) || !ts.isIdentifier(url.templateSpans[0].expression) ||
        binding(url.templateSpans[1].expression) !== target || !symbol) return false;
    const fixture = binding(get.expression), callback = statement.parent.parent;
    if (index !== 1 || !fixture || !ts.isBindingElement(fixture) || fixture.initializer ||
        fixture.dotDotDotToken || !ts.isObjectBindingPattern(fixture.parent) ||
        fixture.parent.elements.length !== 1 || !ts.isArrowFunction(callback) ||
        callback.parameters.length !== 1 || callback.parameters[0] !== fixture.parent.parent ||
        !immutableSymbol(get.expression)) return false;
    const request = receivers.expression(get.expression);
    return request.complete && request.kind === 'request' && directTestStatement(statement) &&
      responseAssertion(check.expression, symbol, 'status', 'toBe');
  }
  function checkedParseFallback(clause) {
    const statement = clause.parent, body = statement.parent, fn = body.parent;
    if (statement.finallyBlock || clause.variableDeclaration || clause.block.statements.length !== 1 ||
        !fn || !ts.isFunctionDeclaration(fn) || fn.body !== body || fn.parent !== source ||
        fn.modifiers?.length || fn.asteriskToken || statement.tryBlock.statements.length !== 1) return false;
    const fallback = clause.block.statements[0], line = statement.tryBlock.statements[0];
    if (!ts.isReturnStatement(fallback) || !fallback.expression || !ts.isArrayLiteralExpression(fallback.expression) ||
        fallback.expression.elements.length || !ts.isExpressionStatement(line)) return false;
    const assign = line.expression;
    if (!ts.isBinaryExpression(assign) || assign.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isIdentifier(assign.left) || !ts.isCallExpression(assign.right) || assign.right.questionDotToken ||
        assign.right.arguments.length !== 1 || !ts.isIdentifier(assign.right.arguments[0])) return false;
    const parse = dot(assign.right.expression), checker = receivers.checker;
    if (!parse || parse.name.text !== 'parse' || !ts.isIdentifier(parse.expression) ||
        parse.expression.text !== 'JSON' || checker.getSymbolAtLocation(parse.expression) ||
        !receivers.isolatedBuiltin('JSON') || !receivers.isolatedBuiltin('Array')) return false;
    const calls = receivers.helperCalls(fn);
    if (!calls?.length) return false;
    const expects = new Set();
    function checked(call) {
      const decl = call.parent;
      if (!ts.isVariableDeclaration(decl) || decl.initializer !== call || !ts.isIdentifier(decl.name) ||
          !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Const) ||
          decl.parent.declarations.length !== 1 || !ts.isVariableStatement(decl.parent.parent) ||
          !directTestStatement(decl.parent.parent)) return false;
      const symbol = checker.getSymbolAtLocation(decl.name);
      if (symbol?.declarations?.length !== 1 || isWritten(source, checker, symbol, { properties: true })) return false;
      const lines = decl.parent.parent.parent.statements;
      for (let i = lines.indexOf(decl.parent.parent) + 1; i < lines.length; i++) {
        const step = lines[i];
        if (!ts.isExpressionStatement(step)) return false;
        const match = step.expression;
        if (!ts.isCallExpression(match) || match.questionDotToken || match.arguments.length !== 1) return false;
        const method = dot(match.expression);
        if (!method) return false;
        const negation = dot(method.expression);
        if (negation && negation.name.text !== 'not') return false;
        const check = negation ? negation.expression : method.expression;
        if (!ts.isCallExpression(check) || check.questionDotToken || check.arguments.length !== 1 ||
            !ts.isIdentifier(check.expression) || quietKind(check.expression, false) !== 'playwright-expect') return false;
        const expect = checker.getSymbolAtLocation(check.expression);
        if (!expect || isWritten(source, checker, expect, { properties: true })) return false;
        expects.add(expect);
        let value = check.arguments[0];
        if (ts.isCallExpression(value)) {
          const filter = dot(value.expression);
          if (!filter || filter.name.text !== 'filter' || value.questionDotToken ||
              value.arguments.length !== 1 || !ts.isArrowFunction(value.arguments[0])) return false;
          value = filter.expression;
        }
        if (!ts.isIdentifier(value) || checker.getSymbolAtLocation(value) !== symbol) return false;
        const target = match.arguments[0];
        if (method.name.text === 'toContain' && ts.isStringLiteralLike(target)) {
          if (negation) continue;
          return true;
        }
        return !negation && method.name.text === 'toHaveLength' && ts.isNumericLiteral(target) &&
          Number.isSafeInteger(Number(target.text)) && Number(target.text) > 0;
      }
      return false;
    }
    if (!calls.every(checked)) return false;
    // Another import of the matcher factory can extend the same singleton.
    let safe = true;
    walk(source, ref => {
      if (!safe) return;
      if (ts.isNamespaceImport(ref) || ts.isImportEqualsDeclaration(ref) ||
          ts.isImportSpecifier(ref) && !ref.isTypeOnly &&
          ((ref.propertyName ?? ref.name).text === 'expect' || quietKind(ref.name, false) === 'playwright-expect') &&
          !expects.has(checker.getSymbolAtLocation(ref.name))) safe = false;
      if (ts.isPropertyAccessExpression(ref) && ref.name.text === 'expect' ||
          ts.isElementAccessExpression(ref) && ts.isStringLiteralLike(ref.argumentExpression) &&
          ref.argumentExpression.text === 'expect') safe = false;
      if (!ts.isIdentifier(ref)) return;
      const use = ref.parent;
      if (ts.isShorthandPropertyAssignment(use) && expects.has(checker.getShorthandAssignmentValueSymbol(use))) safe = false;
      if (expects.has(checker.getSymbolAtLocation(ref)) && !ts.isImportSpecifier(use) &&
          !(ts.isCallExpression(use) && use.expression === ref)) safe = false;
    });
    return safe;
  }

  // A failed read returns a fresh empty array. Its length can lower a
  // hard lower bound to zero. The callee inside the try is immaterial:
  // only the exceptional edge is traced, never its success value.
  function countThresholdFallback(clause) {
    const statement = clause.parent, body = statement.parent, fn = body.parent;
    if (statement.finallyBlock || clause.variableDeclaration || clause.block.statements.length !== 1 ||
        !fn || !ts.isFunctionDeclaration(fn) || !fn.name || fn.modifiers?.length || fn.asteriskToken ||
        fn.parent !== source || fn.body !== body || body.statements.length !== 1 ||
        statement.tryBlock.statements.length !== 1) return false;
    const fallback = clause.block.statements[0], read = statement.tryBlock.statements[0];
    if (!ts.isReturnStatement(fallback) || !fallback.expression || !ts.isArrayLiteralExpression(fallback.expression) ||
        fallback.expression.elements.length || !ts.isReturnStatement(read) || !read.expression ||
        !ts.isCallExpression(read.expression) || read.expression.questionDotToken) return false;

    const checker = receivers.checker;
    const symbolOf = id => ts.isShorthandPropertyAssignment(id.parent)
      ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
    const helper = symbolOf(fn.name);
    if (helper?.declarations?.length !== 1 || isWritten(source, checker, helper, { properties: true })) return false;
    let safe = true, linked = false;
    const refs = new Map();
    walk(source, item => {
      if (ts.isWithStatement(item)) safe = false;
      if (!ts.isIdentifier(item)) return;
      if (item.text === 'eval') safe = false;
      const symbol = symbolOf(item);
      if (!symbol) return;
      if (!refs.has(symbol)) refs.set(symbol, []);
      refs.get(symbol).push(item);
    });
    if (!safe) return false;
    for (const id of refs.get(helper) ?? []) {
      if (id === fn.name) continue;
      const call = id.parent;
      if (!ts.isCallExpression(call) || call.expression !== id || call.questionDotToken) return false;
      const decl = call.parent;
      if (!ts.isVariableDeclaration(decl) || decl.initializer !== call || !ts.isIdentifier(decl.name) ||
          !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Const) ||
          decl.parent.declarations.length !== 1) continue;
      const line = decl.parent.parent;
      if (!ts.isVariableStatement(line) || !ts.isBlock(line.parent) || !directTestStatement(line)) continue;
      const lines = line.parent.statements, next = lines[lines.indexOf(line) + 1];
      const check = next && ts.isExpressionStatement(next) && ts.isAwaitExpression(next.expression) && next.expression.expression;
      const matcher = check && ts.isCallExpression(check) && !check.questionDotToken && dot(check.expression);
      if (!matcher || !['toBeGreaterThan', 'toBeGreaterThanOrEqual'].includes(matcher.name.text) ||
          check.arguments.length !== 1) continue;
      const length = dot(check.arguments[0]), result = symbolOf(decl.name);
      if (!length || length.name.text !== 'length' || !ts.isIdentifier(length.expression) ||
          !result || symbolOf(length.expression) !== result || refs.get(result)?.length !== 2) continue;
      const poll = matcher.expression;
      const access = ts.isCallExpression(poll) && !poll.questionDotToken && dot(poll.expression);
      if (!access || access.name.text !== 'poll' || !ts.isIdentifier(access.expression) ||
          ![1, 2].includes(poll.arguments.length) || !ts.isArrowFunction(poll.arguments[0]) ||
          poll.arguments.length === 2 && !ts.isObjectLiteralExpression(poll.arguments[1])) continue;
      const proof = scope.expression(filename, access.expression), expect = symbolOf(access.expression);
      if (!proof.complete || proof.kind !== 'playwright-expect' || !expect ||
          isWritten(source, checker, expect, { properties: true })) continue;
      if (refs.get(expect)?.every(ref => {
        if (ts.isImportSpecifier(ref.parent)) return true;
        const target = ts.isPropertyAccessExpression(ref.parent) && ref.parent.expression === ref ? ref.parent : ref;
        return ts.isCallExpression(target.parent) && target.parent.expression === target;
      })) linked = true;
    }
    if (!linked) return false;
    sourceCandidate(clause, 'try-count-threshold', 'empty-fallback-count-threshold',
      ['verify-read-failure-path', 'verify-required-test-outcome']);
    return true;
  }
  // A catch that can complete without throwing around an assertion or a
  // called callback swallows that failure: a review candidate in place of
  // the unresolved propagation diagnostic.
  // The same empty handler consumes errors at two distinct stages. Even
  // when initial absence is optional, rejection after the first await
  // succeeds is also discarded. This is a control-flow witness only:
  // neither runtime Locator identity nor a required outcome is inferred.
  function transitionCatch(statement) {
    const clause = statement.catchClause, lines = statement.tryBlock.statements;
    if (!clause || clause.variableDeclaration || clause.block.statements.length || statement.finallyBlock ||
        lines.length !== 2 || !framework.frameworks.includes('playwright') || !ts.isBlock(statement.parent)) return false;
    const body = statement.parent, method = body.parent;
    if (!ts.isMethodDeclaration(method) || method.body !== body || method.asteriskToken ||
        !method.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
        method.modifiers.some(m => m.kind === ts.SyntaxKind.StaticKeyword) ||
        method.parameters.some(p => ts.isIdentifier(p.name) && p.name.text === 'this') ||
        !ts.isClassDeclaration(method.parent) || method.parent.heritageClauses?.length) return false;
    const invoked = line => ts.isExpressionStatement(line) && ts.isAwaitExpression(line.expression) &&
      ts.isCallExpression(line.expression.expression) && !line.expression.expression.questionDotToken &&
      line.expression.expression;
    const finite = n => ts.isNumericLiteral(n) && Number.isSafeInteger(Number(n.text)) &&
      Number(n.text) > 0 && Number(n.text) <= 2147483647;
    function stage(line) {
      const call = invoked(line), op = call && dot(call.expression);
      if (!op || op.name.text !== 'waitFor' || !ts.isIdentifier(op.expression) || call.arguments.length !== 1 ||
          !ts.isObjectLiteralExpression(call.arguments[0])) return null;
      const opts = call.arguments[0].properties;
      if (opts.length !== 2 || !opts.every(x => ts.isPropertyAssignment(x) && ts.isIdentifier(x.name))) return null;
      const state = opts.find(x => x.name.text === 'state')?.initializer;
      const timeout = opts.find(x => x.name.text === 'timeout')?.initializer;
      return state && ts.isStringLiteral(state) && timeout && finite(timeout) && { ref: op.expression, state: state.text };
    }
    const first = stage(lines[0]), last = stage(lines[1]);
    if (!first || !last || !(first.state === 'visible' && last.state === 'hidden' ||
        first.state === 'attached' && last.state === 'detached')) return false;
    const checker = receivers.checker, sym = checker.getSymbolAtLocation(first.ref);
    if (sym?.declarations?.length !== 1 || checker.getSymbolAtLocation(last.ref) !== sym) return false;
    const decl = sym.declarations[0];
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer ||
        !ts.isCallExpression(decl.initializer) || decl.initializer.questionDotToken ||
        !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Const) ||
        decl.parent.declarations.length !== 1 || decl.parent.parent.parent !== body) return false;
    const query = dot(decl.initializer.expression), field = query && dot(query.expression);
    if (!field || field.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !['getByTestId', 'getByText', 'locator'].includes(query.name.text) ||
        decl.initializer.arguments.length !== 1 || !ts.isStringLiteral(decl.initializer.arguments[0])) return false;
    const owner = receivers.expression(field);
    if (!owner.complete || !['page-type', 'page'].includes(owner.kind)) return false;
    const between = body.statements.indexOf(statement) - body.statements.indexOf(decl.parent.parent) - 1;
    if (between === 1) {
      const delay = invoked(body.statements[body.statements.indexOf(statement) - 1]);
      const op = delay && dot(delay.expression), target = op && dot(op.expression);
      if (!target || target.expression.kind !== ts.SyntaxKind.ThisKeyword || target.name.text !== field.name.text ||
          op.name.text !== 'waitForTimeout' || delay.arguments.length !== 1 || !finite(delay.arguments[0])) return false;
    } else if (between !== 0) return false;
    let safe = true;
    walk(method.parent, n => {
      if (ts.isWithStatement(n) || ts.isIdentifier(n) && n.text === 'eval') safe = false;
      if (n.kind === ts.SyntaxKind.ThisKeyword) {
        const slot = n.parent;
        if (!ts.isPropertyAccessExpression(slot) || slot.expression !== n || slot.questionDotToken) safe = false;
        else if (slot.name.text === field.name.text) {
          let target = slot;
          while (ts.isPropertyAccessExpression(target.parent) && target.parent.expression === target &&
              !target.parent.questionDotToken) target = target.parent;
          if (target === slot || !ts.isCallExpression(target.parent) || target.parent.expression !== target ||
              target.parent.questionDotToken || ['call', 'apply', 'bind'].includes(target.name.text)) safe = false;
        }
      }
      if (ts.isIdentifier(n) && n.pos >= body.pos && n.end <= body.end && n.text === decl.name.text &&
          n !== decl.name && n !== first.ref && n !== last.ref) safe = false;
    });
    if (!safe) return false;
    supported.add(clause);
    sourceCandidate(clause, 'try-state-transition', 'shared-transition-catch',
      ['verify-runtime-receiver', 'verify-helper-callers', 'verify-required-test-outcome']);
    return true;
  }
  function swallowedTry(statement) {
    const clause = statement.catchClause;
    if (!clause || supported.has(clause) || statement.finallyBlock) return;
    const propagation = outcomes(clause.block);
    if (propagation.has('unknown') || !(propagation.has('next') || propagation.has('return'))) return;
    // Only an unconditional swallow: a catch with any throw (a conditional
    // rethrow or an allowlist) keeps the existing propagation analysis.
    // Recovery code (state writes, other calls) may still fail the test
    // later; only an empty, logging-only or bare-return catch is a swallow.
    if (!swallowOnly(clause.block)) return;
    const work = guardedWork(statement.tryBlock);
    // A swallowed assertion needs a proven test, hook or step context (or a
    // helper module of tests); a helper swallowing its own callback is the
    // reusable wrapper shape wherever it is declared.
    // In an imported page object, `try { expect; return x } catch { return y }`
    // is a probe whose result the caller reads, not a swallowed outcome.
    const probe = () => {
      const valued = block => block.statements.some(item => ts.isReturnStatement(item) && item.expression);
      return valued(statement.tryBlock) && valued(clause.block);
    };
    if (work === 'callback' || work === 'assertion' && (helperOnly || testContext(statement) || importedByTests() && !probe())) {
      supported.add(clause); record3(clause, `try-swallows-${work}`); return;
    }
    // `try { await x.waitFor() } catch { return; }` directly in a test body
    // skips every assertion after it when x never appears: a #5a gate.
    if (!propagation.has('return') || propagation.has('next') || !runtimeFramework) return;
    const fn = ts.getContainingFunction(statement);
    if (!fn || statement.parent !== fn.body || !ts.isCallExpression(fn.parent) || fn.parent.arguments.at(-1) !== fn) return;
    const callee = scope.expression(filename, unwrap(fn.parent.expression));
    if (!callee.complete || callee.kind !== 'playwright-test') return;
    const waits = statement.tryBlock.statements.length > 0 && statement.tryBlock.statements.every(item => {
      const call = ts.isExpressionStatement(item) && unwrap(item.expression);
      const awaited = call && ts.isAwaitExpression(call) && unwrap(call.expression);
      const access = awaited && ts.isCallExpression(awaited) && member(awaited.expression);
      if (!access || !/^waitFor/.test(access.name ?? '')) return false;
      const owner = receivers.expression(access.object);
      return owner.complete && ['page', 'locator'].includes(owner.kind);
    });
    const after = fn.body.statements.slice(fn.body.statements.indexOf(statement) + 1);
    let asserts = false;
    for (const item of after) walk(item, node => { if (!asserts && ts.isCallExpression(node) && assertionCall(node)) asserts = true; });
    if (waits && asserts) { supported.add(clause); record3(clause, 'catch-return-gate', '#5a'); }
  }
  // Every statement only logs (unbound console, or Cypress.log of plain
  // values) or returns nothing or a literal.
  function swallowOnly(block) {
    const plain = node => {
      node = unwrap(node);
      if (ts.isIdentifier(node) || ts.isLiteralExpression(node) || ts.isNoSubstitutionTemplateLiteral(node) ||
          [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return true;
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) return plain(node.expression);
      if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => plain(span.expression));
      if (ts.isCallExpression(node) && ts.isIdentifier(unwrap(node.expression)) && unwrap(node.expression).text === 'String' &&
          !receivers.checker.getSymbolAtLocation(unwrap(node.expression))) return node.arguments.every(plain);
      if (ts.isObjectLiteralExpression(node)) return node.properties.every(item => ts.isPropertyAssignment(item) && plain(item.initializer));
      return false;
    };
    const end = block.statements.findIndex(skipCall);
    return block.statements.slice(0, end < 0 ? undefined : end + 1).every(statement => {
      if (ts.isEmptyStatement(statement) || skipCall(statement)) return true;
      if (ts.isReturnStatement(statement)) return !statement.expression || ts.isLiteralExpression(unwrap(statement.expression)) ||
        [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(unwrap(statement.expression).kind) ||
        ts.isIdentifier(unwrap(statement.expression)) && unwrap(statement.expression).text === 'undefined';
      if (!ts.isExpressionStatement(statement)) return false;
      const call = unwrap(statement.expression), access = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
      if (!access) return false;
      if (consoleObject(access.expression)) return ['log', 'warn', 'error', 'info', 'debug'].includes(access.name.text) && call.arguments.every(plain);
      if (!ts.isIdentifier(access.expression) || receivers.checker.getSymbolAtLocation(access.expression)) return false;
      const logger = access.expression.text === 'Cypress' && access.name.text === 'log';
      return logger && call.arguments.every(plain);
    });
  }
  // A same-file function bound to a never-written const or declaration.
  function namedFunction(node) {
    node = unwrap(node);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
    if (!ts.isIdentifier(node)) return null;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || isWritten(source, receivers.checker, symbol, { properties: true })) return null;
    if (ts.isFunctionDeclaration(declaration) && declaration.body) return declaration;
    const initial = ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const &&
      declaration.initializer && unwrap(declaration.initializer);
    return initial && (ts.isArrowFunction(initial) || ts.isFunctionExpression(initial)) ? initial : null;
  }
  // Whether a rejection handler can complete without rethrowing; null when
  // its propagation is unknown.
  function swallows(handler) {
    if (!handler || handler.asteriskToken || !handler.body) return null;
    if (handler.parameters.some(item => !ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer)) return null;
    const propagation = ts.isBlock(handler.body) ? outcomes(handler.body) :
      new Set([returnedRejection(handler.body) ? 'unknown' : 'return']);
    if (propagation.has('unknown')) return null;
    return !(propagation.size === 1 && propagation.has('throw'));
  }
  // `<assertion>.then(onFulfilled, onRejected)`: the second handler catches
  // the assertion's rejection just like `.catch(onRejected)`.
  function rejectionHandler(node) {
    const access = member(unwrap(node.expression));
    if (access?.name !== 'then' || node.arguments.length !== 2 || node.questionDotToken) return false;
    if (!assertionCall(access.object)) return false;
    const handler = namedFunction(node.arguments[1]);
    const swallowed = swallows(handler);
    if (swallowed === null) { diagnostic(node, 'unsupported #3 rejection handler'); return true; }
    if (swallowed) record3(node, 'then-rejection');
    return true;
  }
  // A helper module imported by a test: only swallowed assertions, called
  // callbacks, accepting response filters and promise parameters are candidates; everything else keeps
  // its previous (unanalysed) status.
  function helperModuleCatches() {
    walk(source, node => {
      if (ts.isTryStatement(node)) {
        if (!acceptingResponseFilter(node)) { typedHelperTry(node); swallowedTry(node); }
        return;
      }
      if (!ts.isCallExpression(node)) return;
      if (typedPomCatch(node)) return;
      if (rejectionHandler(node)) return;
      const access = member(unwrap(node.expression));
      if (access?.name !== 'catch' || node.arguments.length !== 1) return;
      const fn = ts.getContainingFunction(node);
      const receiver = unwrap(access.object);
      const parameter = ts.isIdentifier(receiver) && (() => {
        const symbol = receivers.checker.getSymbolAtLocation(receiver);
        const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
        return Boolean(declaration && ts.isParameter(declaration) && declaration.parent === fn);
      })();
      if (!parameter && !assertionCall(receiver) && !(fn && parameterCall(receiver, fn))) return;
      if (swallows(namedFunction(node.arguments[0]))) record3(node, 'helper-catch');
    });
  }
  if (!runtimeFramework) {
    const importers = framework.complete ? scope.importersOf?.(filename) : null;
    if (importers?.some(item => scope.framework(item.file).frameworks.some(name => ['playwright', 'cypress'].includes(name)))) {
      helperOnly = true;
      helperModuleCatches();
      return { findings, diagnostics };
    }
    walk(source, node => {
      if (ts.isTryStatement(node) && !acceptingResponseFilter(node)) typedHelperTry(node);
      if (ts.isCallExpression(node)) typedPomCatch(node);
    });
    return { findings, diagnostics };
  }
  walk(source, node => {
    if (ts.isTryStatement(node)) {
      if (fileStatRetry(node) || droppedRecord(node) || flatRecord(node) || requestRecordCount(node) || acceptingResponseFilter(node) || routeJsonTry(node) || loggedSetup(node) || cleanupTry(node) || recoveredUrlWait(node) || transitionCatch(node)) return;
      directTry(node); dependentTry(node); responseTry(node); synchronousTry(node); typedHelperTry(node); timeoutTry(node); namedErrorTry(node); sourceCatchOutcome(node); cypressManualTry(node); swallowedTry(node);
    }
    if (ts.isCatchClause(node)) {
      // This catch alone preserves the same thrown value. Outer catch/finally
      // constructs are still visited and keep their independent evidence.
      if (!supported.has(node) && !trivialRethrow(node) && !translatedFailure(node) && !reportedCatch(node) &&
          !boundedRetry(node) && !localRetry(node) && !emptyRecoveryFails(node) && !checkedParseFallback(node) && !checkedUrlFallback(node) && !rejectedUrlMatch(node) &&
          !countThresholdFallback(node)) diagnostic(node, 'unsupported #3 try/catch propagation context');
      return;
    }
    // A finally that completes normally rethrows the pending error after it
    // runs, so it can only swallow through return, break or continue.
    if (ts.isTryStatement(node) && node.finallyBlock && !supported.has(node.finallyBlock) && !abruptFinally(node.finallyBlock)) supported.add(node.finallyBlock);
    if (ts.isTryStatement(node) && node.finallyBlock && !supported.has(node.finallyBlock)) diagnostic(node.finallyBlock, 'unsupported #3 finally context');
    if (!ts.isCallExpression(node)) return;
    const callee = unwrap(node.expression), access = member(callee);
    if (access?.name === 'allSettled' && ts.isIdentifier(unwrap(access.object)) && unwrap(access.object).text === 'Promise') {
      // Stored/returned results may be checked elsewhere. A diagnostic is not
      // a swallowing finding or a claim that those paths preserve failure.
      if (!discardedSettled(node) && !settledAssertions(node) && !checkedSettled(node)) diagnostic(node, 'unsupported #3 Promise.allSettled context');
      return;
    }
    if (rejectionHandler(node)) return;
    if (constCatchKey(callee)) { diagnostic(node, 'unsupported #3 computed catch access'); return; }
    if (access?.name !== 'catch') return;
    if (typedPomCatch(node)) return;
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken || node.arguments.length !== 1) {
      diagnostic(node, 'unsupported #3 catch access or argument layout'); return;
    }
    let callback = unwrap(node.arguments[0]);
    // `.catch(ignore)` with `const ignore = () => {}` in this file.
    const named = ts.isIdentifier(callback) ? namedFunction(callback) : null;
    if (named && !named.asteriskToken) callback = named;
    else if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
      diagnostic(node, 'unsupported #3 non-inline catch handler'); return;
    }
    // Parenthesized callback expressions and generators are not in the legacy
    // direct callback regex. No receiver spelling proves Promise semantics.
    if ((!named && callback !== node.arguments[0]) || callback.asteriskToken) {
      diagnostic(node, 'unsupported #3 callback syntax'); return;
    }
    const start = callee.name.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    if (hasCleanup(node) || trailingCleanup(node) || reverifiedWait(node) || collectedErrors(node) || observedOriginalAwait(node)) return;
    if (animationSettle(node) || teardownCatch(node) || pollFallback(node) || messageOnlyBody(node)) return;
    const parameterized = callback.parameters.length > 0;
    if (parameterized) {
      if (callback.parameters.length !== 1 || !ts.isIdentifier(callback.parameters[0].name) ||
          callback.parameters[0].dotDotDotToken || callback.parameters[0].initializer) {
        diagnostic(callback, 'unsupported #3 parameterized catch binding layout'); return;
      }
      const propagation = ts.isBlock(callback.body) ? outcomes(callback.body) :
        new Set([returnedRejection(callback.body) ? 'unknown' : 'return']);
      if (propagation.size === 1 && propagation.has('throw')) return;
      if (propagation.has('unknown')) {
        diagnostic(callback, 'unsupported #3 parameterized catch propagation context'); return;
      }
    }
    const variant = parameterized ? 'parameterized' :
      ts.isBlock(callback.body) && callback.body.statements.length === 0 ? 'empty' : 'fallback';
    const triage = swallowedWaitTriage(node);
    // A provably no-timeout swallowed wait cannot silently pass: P2 diagnostics.
    findings.push({ patternId: '#3', severity: triage?.timeout.inert ? 'P2' : 'P0', disposition: 'candidate', origin: 'ast', variant,
      file: filename, line: position.line + 1, column: position.character + 1, start, end: node.end, ...(triage ? { triage } : {}) });
    if (variant === 'fallback' && !triage && discardedFallback(node)) demoteToReviewHint(findings.at(-1), 'discarded-fallback');
    else {
      const rule = outcomeNeutralCatch(node);
      if (rule) demoteToReviewHint(findings.at(-1), rule);
    }
  });
  return { findings, diagnostics };
}
