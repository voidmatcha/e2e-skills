// SPDX-License-Identifier: Apache-2.0
// Bounded #7 detector: shared Playwright provenance and proven Cypress globals.
// Without shared scope, only the direct-import fallback is available.
import { sourceModel, member, unwrap, walk, isWritten, literalString, ts, PLAYWRIGHT_TEST_MODULES } from './source.mjs';

export function focusedTests(bytes, filename, { scope } = {}) {
  const model = sourceModel(bytes, filename);
  if (model.diagnostics.length) return { findings: [], diagnostics: model.diagnostics };
  const { source, checker } = model;
  const diagnostics = [];
  const tests = new Set(), namespaces = new Set();
  const foreignModules = new Set(['vitest', 'jest', '@jest/globals', 'node:test', 'bun:test', 'mocha', '@wdio/globals']);
  const globals = new Set(['test', 'it', 'describe', 'context', 'specify']);
  let hasCypressModule = false, hasForeignModule = false, hasCypressRuntime = false;
  function runtimeImport(statement) {
    const clause = statement.importClause;
    if (!clause) return true;
    if (clause.isTypeOnly) return false;
    const named = clause.namedBindings;
    return Boolean(clause.name || !named || ts.isNamespaceImport(named) || named.elements.some(binding => !binding.isTypeOnly));
  }
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !runtimeImport(statement)) continue;
    hasCypressModule ||= statement.moduleSpecifier.text === 'cypress';
    hasForeignModule ||= foreignModules.has(statement.moduleSpecifier.text);
  }
  walk(source, node => {
    if (!ts.isCallExpression(node)) return;
    const called = unwrap(node.expression);
    if ((called.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(called) && called.text === 'require' && !checker.getSymbolAtLocation(called))) &&
        node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
      hasCypressModule ||= node.arguments[0].text === 'cypress';
      hasForeignModule ||= foreignModules.has(node.arguments[0].text);
    }
    let access = member(node.expression);
    if (!access) return;
    let root = unwrap(access.object);
    while ((access = member(root))) root = unwrap(access.object);
    if (ts.isIdentifier(root) && ['cy', 'Cypress'].includes(root.text) && !checker.getSymbolAtLocation(root)) hasCypressRuntime = true;
  });
  const cypressScope = (hasCypressModule || hasCypressRuntime ||
    /(?:^|[\\/])cypress[\\/]/.test(filename) || /\.cy\.[^\\/]+$/.test(filename)) &&
    (!hasForeignModule || hasCypressModule || hasCypressRuntime);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !PLAYWRIGHT_TEST_MODULES.has(statement.moduleSpecifier.text) ||
        !statement.importClause || statement.importClause.isTypeOnly) continue;
    const bindings = statement.importClause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(checker.getSymbolAtLocation(bindings.name));
    else if (bindings && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        if (!binding.isTypeOnly && (binding.propertyName || binding.name).text === 'test') tests.add(checker.getSymbolAtLocation(binding.name));
      }
    }
  }
  tests.delete(undefined); namespaces.delete(undefined);
  // An untyped parameter of a same-file function: the argument nodes every
  // same-file direct call passes at its index, plus whether other callers can
  // exist (exported, escaping or never called here). null for anything else.
  const parameterMemo = new Map();
  function parameterArguments(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return null;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isParameter(declaration) || declaration.type || declaration.dotDotDotToken || !ts.isIdentifier(declaration.name) ||
        isWritten(source, checker, symbol)) return null;
    if (parameterMemo.has(declaration)) return parameterMemo.get(declaration);
    parameterMemo.set(declaration, null);
    const fn = declaration.parent, index = fn.parameters.indexOf(declaration);
    let name = null, exported = false;
    const exportedNode = item => Boolean(item?.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword));
    if (ts.isFunctionDeclaration(fn) && fn.name) { name = fn.name; exported = exportedNode(fn); }
    else if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) && fn.parent.initializer === fn &&
        ts.isIdentifier(fn.parent.name) && fn.parent.parent.flags & ts.NodeFlags.Const) {
      name = fn.parent.name; exported = exportedNode(fn.parent.parent.parent);
    } else return null;
    const fnSymbol = checker.getSymbolAtLocation(name);
    const args = [];
    let open = exported;
    walk(source, item => {
      if (!ts.isIdentifier(item) || item === name || checker.getSymbolAtLocation(item) !== fnSymbol) return;
      const call = item.parent;
      if (ts.isCallExpression(call) && call.expression === item && !call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) {
        if (call.arguments.length > index) args.push(call.arguments[index]);
      } else open = true;
    });
    const value = { args, open: open || !args.length };
    parameterMemo.set(declaration, value);
    return value;
  }
  // Focus through a parameter holds when every same-file call passes a test
  // root; with no such call (or other possible callers) it stays unresolved.
  // Memoized per parameter declaration and check; a parameter reached again
  // while its own arguments are being resolved (recursive forwarding) is not
  // proven by that path.
  const parameterFocus = new Set(), parameterVerdicts = new Map(), resolvingParameters = new Set();
  function parameterRoot(node, check) {
    const info = parameterArguments(node);
    if (!info) return false;
    const symbol = checker.getSymbolAtLocation(unwrap(node));
    const key = symbol && `${symbol.declarations?.[0]?.pos}:${check === isTest ? 'test' : 'root'}`;
    let verdict = key ? parameterVerdicts.get(key) : undefined;
    if (verdict === undefined) {
      if (key && resolvingParameters.has(key)) return false;
      if (key) resolvingParameters.add(key);
      try { verdict = Boolean(info.args.length) && info.args.every(arg => check(arg)); }
      finally { if (key) resolvingParameters.delete(key); }
      if (key) parameterVerdicts.set(key, verdict);
    }
    if (verdict) { parameterFocus.add(unwrap(node)); return true; }
    if (!info.args.length) diagnostics.push({ message: 'focus call on an unresolved test parameter' });
    return false;
  }
  function isPlaywrightRoot(node) {
    node = unwrap(node);
    if (scope) {
      const provenance = scope.expression(filename, node);
      if (!provenance.complete) diagnostics.push({ message: provenance.reasons.join('; ') });
      if (provenance.complete && provenance.kind === 'none' && parameterRoot(node, isPlaywrightRoot)) return true;
      return provenance.kind === 'playwright-test' && provenance.complete;
    }
    if (ts.isIdentifier(node)) return tests.has(checker.getSymbolAtLocation(node));
    const access = member(node);
    if (!access) return false;
    if (access.name === 'test' && ts.isIdentifier(unwrap(access.object))) {
      return namespaces.has(checker.getSymbolAtLocation(unwrap(access.object)));
    }
    return false;
  }
  // `const t = it; t.only(...)`: a never-written const alias is the value it
  // was initialized with, so it is a test exactly when that value is one.
  function constAlias(node) {
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) ||
        !declaration.initializer || !ts.isVariableDeclarationList(declaration.parent) ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true })) return null;
    const value = unwrap(declaration.initializer);
    return ts.isIdentifier(value) || member(value) ? value : null;
  }
  function isTest(node, depth = 0) {
    if (isPlaywrightRoot(node)) return true;
    const unwrapped = unwrap(node);
    if (scope && parameterArguments(unwrapped) && parameterRoot(unwrapped, isTest)) return true;
    if (ts.isIdentifier(unwrapped) && depth < 8) {
      const alias = constAlias(unwrapped);
      if (alias && isTest(alias, depth + 1)) return true;
    }
    if (ts.isIdentifier(unwrapped) && globals.has(unwrapped.text)) {
      if (scope) {
        const value = scope.cypressGlobal(filename, unwrapped);
        if (!value.complete) diagnostics.push({message:value.reasons.join('; ')});
        if (value.complete && value.kind==='cypress-test') return true;
        if (value.complete && value.kind === 'none' && !checker.getSymbolAtLocation(unwrapped) && cypressHelperImport())
          diagnostics.push({ message: 'focus on an unbound test global in a file that imports Cypress helpers' });
      } else if (cypressScope && !checker.getSymbolAtLocation(unwrapped)) return true;
    }
    const access = member(node);
    if (!access) return false;
    if (access.name === 'describe' || access.name === 'fail') return isPlaywrightRoot(access.object);
    if (['serial', 'parallel'].includes(access.name)) {
      const parent = member(access.object);
      return parent?.name === 'describe' && isPlaywrightRoot(parent.object);
    }
    return false;
  }
  // No membership of its own, but a relative runtime import whose own file
  // is a Cypress file: the global may be Cypress's.
  let helperImport;
  function cypressHelperImport() {
    if (helperImport !== undefined) return helperImport;
    helperImport = false;
    if (hasForeignModule || typeof scope.resolve !== 'function') return false;
    const context = scope.framework(filename);
    if (!context.complete || context.frameworks.length) return false;
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !runtimeImport(statement) || !statement.moduleSpecifier.text.startsWith('.')) continue;
      const resolved = scope.resolve(filename, statement.moduleSpecifier.text);
      if (resolved?.error || !resolved?.file) continue;
      const imported = scope.framework(resolved.file);
      if (imported.complete && imported.frameworks.includes('cypress')) helperImport = true;
    }
    return helperImport;
  }
  function sameReceiver(a, b) {
    a = unwrap(a); b = unwrap(b);
    if (ts.isIdentifier(a) && ts.isIdentifier(b)) {
      const left = checker.getSymbolAtLocation(a), right = checker.getSymbolAtLocation(b);
      return left ? left === right : !right && a.text === b.text;
    }
    const left = member(a), right = member(b);
    return Boolean(left && right && left.name === right.name && sameReceiver(left.object, right.object));
  }
  // A focus value bound with another receiver (`test.only.bind(null)`)
  // still registers a focused test: Playwright binds its own methods.
  const reboundAliases = new Set();
  function isFocused(node) {
    const access = member(node);
    if (access?.name === 'only' && isTest(access.object)) return true;
    node = unwrap(node);
    // `(0, test.only)`
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken) return isFocused(node.right);
    if (!ts.isCallExpression(node) || node.arguments.length < 1 || node.arguments.some(ts.isSpreadElement)) return false;
    const bind = member(node.expression);
    const focused = bind?.name === 'bind' && member(bind.object);
    if (!(focused?.name === 'only' && isTest(focused.object))) return false;
    if (node.arguments.length === 1 && sameReceiver(focused.object, node.arguments[0])) return true;
    // Another receiver: only an unambiguous non-test value (null, undefined
    // or a literal) is accepted, as a review candidate.
    const receiver = unwrap(node.arguments[0]);
    if (receiver.kind === ts.SyntaxKind.NullKeyword || ts.isLiteralExpression(receiver) ||
        ts.isIdentifier(receiver) && receiver.text === 'undefined' && !checker.getSymbolAtLocation(receiver)) {
      reboundAliases.add(node); return true;
    }
    return false;
  }
  const aliases = new Map();
  walk(source, node => {
    // A `let`/`var` alias that is never written after its initializer is
    // as fixed as a const one.
    if (!ts.isVariableDeclaration(node) || !node.initializer || !ts.isVariableDeclarationList(node.parent) ||
        !(node.parent.flags & ts.NodeFlags.Const) && !(ts.isIdentifier(node.name) && checker.getSymbolAtLocation(node.name) &&
          !isWritten(source, checker, checker.getSymbolAtLocation(node.name)))) return;
    if (ts.isIdentifier(node.name) && isFocused(node.initializer)) {
      aliases.set(checker.getSymbolAtLocation(node.name), node);
    } else if (ts.isObjectBindingPattern(node.name)) {
      // Resolve provenance only when this binding could extract a focused alias.
      // Rest and uncertain keys still require the existing conservative analysis.
      if (node.name.elements.every(element => {
        const key = element.propertyName || element.name;
        return !element.dotDotDotToken &&
          (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key)) && key.text !== 'only';
      })) return;
      if (!isTest(node.initializer)) return;
      for (const element of node.name.elements) {
        if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name)) continue;
        const key = element.propertyName || element.name;
        if ((ts.isIdentifier(key) || ts.isStringLiteral(key)) && key.text === 'only') aliases.set(checker.getSymbolAtLocation(element.name), node);
      }
    }
  });
  aliases.delete(undefined);
  // `const api = { run: test.only }` read as `api.run(...)`: a never-written
  // const object literal whose named entry is a focus value.
  const objectAliases = new Map();
  walk(source, node => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer ||
        !(node.parent.flags & ts.NodeFlags.Const)) return;
    const object = unwrap(node.initializer);
    if (!ts.isObjectLiteralExpression(object)) return;
    const symbol = checker.getSymbolAtLocation(node.name);
    if (!symbol || isWritten(source, checker, symbol, { properties: true })) return;
    if (!object.properties.every(item => (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item) || ts.isMethodDeclaration(item)) &&
        item.name && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)))) return;
    const names = object.properties.map(item => item.name.text);
    // Merely storing and returning an object does not call its entries. Only
    // resolve focus provenance for entries read through this binding here.
    const readNames = new Set();
    walk(source, item => {
      const access = member(item);
      if (access?.name && item.getStart(source) > node.end && ts.isIdentifier(unwrap(access.object)) &&
          checker.getSymbolAtLocation(unwrap(access.object)) === symbol) readNames.add(access.name);
    });
    for (const item of object.properties) {
      if (ts.isPropertyAssignment(item) && readNames.has(item.name.text) &&
          names.filter(name => name === item.name.text).length === 1 && isFocused(item.initializer))
      { if (!objectAliases.has(symbol)) objectAliases.set(symbol, { node, names: new Set() }); objectAliases.get(symbol).names.add(item.name.text); }
    }
  });
  function objectAlias(expression) {
    const access = member(expression);
    if (!access?.name || !ts.isIdentifier(unwrap(access.object))) return null;
    const symbol = checker.getSymbolAtLocation(unwrap(access.object));
    const entry = symbol && objectAliases.get(symbol);
    return entry?.names.has(access.name) && expression.getStart(source) > entry.node.end ? entry : null;
  }
  // A const alias written only inside a nested function keeps its value:
  // assigning a const throws, so the alias can never hold anything else.
  const constOnlyNested = new Set();
  for (const [symbol, declaration] of aliases) {
    if (!(declaration.parent.flags & ts.NodeFlags.Const) || !ts.isIdentifier(declaration.name)) continue;
    let topLevelWrite = false;
    walk(source, node => {
      if (!(ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(unwrap(node.left)) &&
          checker.getSymbolAtLocation(unwrap(node.left)) === symbol)) return;
      if (ts.getContainingFunction(node) === ts.getContainingFunction(declaration)) topLevelWrite = true;
    });
    if (!topLevelWrite) constOnlyNested.add(symbol);
  }
  // Even syntactically accepted writes to const aliases disqualify inference.
  const writtenNested = new Set();
  function discardWritten(node) {
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (constOnlyNested.has(symbol)) writtenNested.add(symbol);
      else aliases.delete(symbol);
    }
    else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(discardWritten);
    else if (ts.isObjectLiteralExpression(node)) {
      for (const entry of node.properties) {
        if (ts.isShorthandPropertyAssignment(entry)) aliases.delete(checker.getShorthandAssignmentValueSymbol(entry) || checker.getSymbolAtLocation(entry.name));
        else if (ts.isPropertyAssignment(entry)) discardWritten(entry.initializer);
        else if (ts.isSpreadAssignment(entry)) discardWritten(entry.expression);
      }
    }
  }
  walk(source, node => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) discardWritten(node.left);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) discardWritten(node.operand);
    if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      if (!ts.isVariableDeclarationList(node.initializer)) discardWritten(node.initializer);
    }
  });
  // `import { focused } from './helpers'` where the helper exports
  // `const focused = test.only` (or `it.only`) on its own proven test root.
  const importedAliases = new Map(), namespaceKeys = new Map();
  function importedFocus(expression) {
    if (!scope || typeof scope.importedConst !== 'function') return false;
    // `import * as helpers from './helpers'; helpers.focus(...)`.
    let exportedName = null, holder = expression;
    const access = member(expression);
    if (access?.name && ts.isIdentifier(unwrap(access.object))) { holder = unwrap(access.object); exportedName = access.name; }
    else if (!ts.isIdentifier(expression)) return false;
    const symbol = checker.getSymbolAtLocation(holder);
    if (!symbol) return false;
    if (exportedName !== null && !namespaceKeys.has(symbol)) namespaceKeys.set(symbol, new Map());
    if (exportedName !== null && !namespaceKeys.get(symbol).has(exportedName)) namespaceKeys.get(symbol).set(exportedName, {});
    const key = exportedName === null ? symbol : namespaceKeys.get(symbol).get(exportedName);
    if (importedAliases.has(key)) return importedAliases.get(key);
    importedAliases.set(key, false);
    const declaration = symbol.declarations?.length === 1 ? symbol.declarations[0] : null;
    let statement = null;
    if (exportedName === null) statement = declaration && ts.isImportSpecifier(declaration) && !declaration.isTypeOnly ? declaration.parent?.parent?.parent : null;
    else if (declaration && ts.isNamespaceImport(declaration) && !isWritten(source, checker, symbol, { properties: true })) statement = declaration.parent?.parent;
    if (!statement || !ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) return false;
    const target = scope.importedConst(filename, statement.moduleSpecifier.text, exportedName ?? (declaration.propertyName || declaration.name).text);
    const initial = target && unwrap(target.node), only = initial && member(initial);
    const root = only?.name === 'only' && unwrap(only.object);
    let focused = false;
    if (root) {
      const value = scope.expression(target.file, root);
      if (value.complete && value.kind === 'playwright-test') focused = true;
      // A Cypress global spelled in a helper module: the importing spec must
      // itself run under Cypress, and the helper must not bind the name.
      else if (ts.isIdentifier(root) && globals.has(root.text) && !target.model.checker.getSymbolAtLocation(root)) {
        const context = scope.framework(filename);
        focused = Boolean(context.complete && context.frameworks.includes('cypress'));
      }
    }
    importedAliases.set(key, focused);
    return focused;
  }
  // Whether this Cypress spec registers exactly one test (top level or
  // directly in describe/context callbacks; a test in a loop or helper
  // callback may run many times). Used only for the reviewer note.
  const CYPRESS_TESTS = new Set(['it', 'specify', 'test']), CYPRESS_SUITES = new Set(['describe', 'context']);
  function cypressGlobalRoot(node) {
    node = unwrap(node);
    if (!scope || !ts.isIdentifier(node) || !globals.has(node.text) || checker.getSymbolAtLocation(node)) return null;
    const value = scope.cypressGlobal(filename, node);
    return value.complete && value.kind === 'cypress-test' ? node.text : null;
  }
  let singleTestFile;
  function singleCypressTest() {
    if (singleTestFile !== undefined) return singleTestFile;
    let count = 0, plain = true;
    walk(source, node => {
      if (!ts.isCallExpression(node)) return;
      let callee = unwrap(node.expression), access;
      while ((access = member(callee)) && ['only', 'skip'].includes(access.name)) callee = unwrap(access.object);
      const name = cypressGlobalRoot(callee);
      if (!name || !CYPRESS_TESTS.has(name)) return;
      count++;
      for (let parent = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
        if (ts.isExpressionStatement(parent) || ts.isBlock(parent)) continue;
        if ((ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) && ts.isCallExpression(parent.parent) &&
            parent.parent.arguments.at(-1) === parent) {
          let suite = unwrap(parent.parent.expression), step;
          while ((step = member(suite)) && ['only', 'skip'].includes(step.name)) suite = unwrap(step.object);
          if (CYPRESS_SUITES.has(cypressGlobalRoot(suite) ?? '')) { parent = parent.parent; continue; }
        }
        plain = false; break;
      }
    });
    singleTestFile = count === 1 && plain;
    return singleTestFile;
  }
  const findings = [];
  walk(source, node => {
    if (!ts.isCallExpression(node)) return;
    const access = member(node.expression);
    const expression = unwrap(node.expression);
    const alias = ts.isIdentifier(expression) && aliases.get(checker.getSymbolAtLocation(expression));
    let direct = access?.name === 'only' && isTest(access.object);
    // `test.only.call(test, ...)` / `.apply(...)` and `(0, test.only)(...)`.
    const forwarded = ['call', 'apply'].includes(access?.name) && member(access.object);
    if (!direct && forwarded?.name === 'only' && isTest(forwarded.object)) direct = true;
    if (!direct && ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      const last = member(expression.right);
      if (last?.name === 'only' && isTest(last.object)) direct = true;
    }
    // `test[mode](...)` on a proven test root with a non-literal key.
    const keyed = ts.isElementAccessExpression(expression) && literalString(expression.argumentExpression) === null &&
      !ts.isNumericLiteral(unwrap(expression.argumentExpression)) &&
      (ts.isIdentifier(unwrap(expression.expression)) || ts.isPropertyAccessExpression(unwrap(expression.expression))) ? expression : null;
    if (!direct && keyed && scope) {
      // Proven test roots only: an unrelated `handlers[type]()` adds nothing.
      const root = scope.expression(filename, unwrap(keyed.expression));
      if (root.complete && root.kind === 'playwright-test') {
        diagnostics.push({ message: 'dynamic test method key may select only' });
        return;
      }
    }
    const objectEntry = !direct && !alias ? objectAlias(expression) : null;
    if (!direct && !(alias && node.getStart(source) > alias.end) && !objectEntry && !importedFocus(expression)) return;
    // Proof through call-site arguments, a rebound or nested-written alias,
    // or an object entry is a review candidate.
    const root = direct && (access?.name === 'only' ? access.object : forwarded ? forwarded.object : null);
    const weak = objectEntry || (alias && (writtenNested.has(checker.getSymbolAtLocation(expression)) || reboundAliases.has(unwrap(alias.initializer)))) ||
      (root && [...parameterFocus].some(item => root.getStart(source) <= item.getStart(source) && item.end <= root.end));
    const position = source.getLineAndCharacterOfPosition(node.expression.getStart(source));
    // A Cypress spec runs on its own, so with exactly one test the `.only`
    // skips nothing today; it stays a P0 leak (the next test added is
    // skipped), with a note for the reviewer. Severity is unchanged.
    const single = direct && access?.name === 'only' && cypressGlobalRoot(access.object) && singleCypressTest();
    findings.push({ patternId: '#7', severity: 'P0', disposition: weak ? 'candidate' : 'confirmed', origin: 'ast',
      file: filename, line: position.line + 1, column: position.character + 1,
      start: node.expression.getStart(source), end: node.expression.end,
      ...(single ? { triage: { hint: 'no test is skipped today; any test added to this file later will be skipped',
        probe: 'this Cypress spec registers exactly one test' } } : {}) });
  });
  return { findings, diagnostics: [...new Map(diagnostics.map(item => [item.message, item])).values()] };
}
