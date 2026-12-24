// SPDX-License-Identifier: Apache-2.0
// Shared, source-only receiver proof. No type services or project code run.
import { sharedReceivers, sourceModel, unwrap, member, isWritten, walk, objectMutationTarget, ts, PLAYWRIGHT_TEST_MODULES } from './source.mjs';
import { REQUEST_METHODS, LOCATORS, REFINEMENTS, plainLiteral, returnExpressions } from './summaries.mjs';
// These official registrations receive test-scoped fixtures. describe/step do
// not, and beforeAll/afterAll cannot consume the built-in test-scoped Page.
const FIXTURE_REGISTRATIONS = new Set(['only', 'skip', 'fixme', 'fail', 'beforeEach', 'afterEach']);
const result = (kind, reasons = []) => ({ kind, complete: reasons.length === 0, reasons });
// Built-in fixtures with a tracked kind. browser, context and request are
// proven non-Page, non-Locator objects; their newPage() yields a Page.
const BUILT_IN_FIXTURES = new Set(['page', 'context', 'request', 'browser']);

// Reasons for a member read left unresolved only because its object is an
// unproven or partly proven class instance; detectors with a POM-specific
// review lane may still take it.
const UNPROVEN_INSTANCE = 'member of an unproven class instance', UNPROVEN_MEMBER_OF = 'page-object member is not proven';
export const UNPROVEN_MEMBER = new Set([UNPROVEN_INSTANCE, UNPROVEN_MEMBER_OF]);
// Index local spelling once per parsed source. Keep full semantic resolution
// for shadowing and shorthand, and use the old walk for unusual declarations.
const candidatesBySource = new WeakMap();
function walkLocal(source, symbol, name, visit) {
  const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
  if (!decl || !name || !ts.isIdentifier(name) || decl.name !== name ||
      decl.getSourceFile() !== source || symbol.escapedName !== name.escapedText ||
      !(ts.isVariableDeclaration(decl) || ts.isBindingElement(decl) || ts.isParameter(decl))) {
    walk(source, visit);
    return;
  }
  walkNamed(source, name, visit);
}

// Identifiers spelled like `name`, in walk order. A reference to a binding
// declared under that name is always spelled that way: aliases, shorthand
// keys and export specifiers keep the spelling or get a symbol of their own.
function walkNamed(source, name, visit) {
  let index = candidatesBySource.get(source);
  if (index === undefined) {
    let count = 0;
    index = new Map();
    walk(source, item => {
      if (!index || !ts.isIdentifier(item)) return;
      if (++count > 16384) { index = null; return; }
      const list = index.get(item.escapedText);
      if (list) list.push(item);
      else index.set(item.escapedText, [item]);
    });
    candidatesBySource.set(source, index);
  }
  if (!index) return walk(source, visit);
  for (const item of index.get(name.escapedText) ?? []) visit(item);
}

export function createReceivers(bytes, filename, { scope } = {}) {
  return sharedReceivers(bytes, filename, scope, () => buildReceivers(bytes, filename, scope));
}
function buildReceivers(bytes, filename, scope) {
  const model = sourceModel(bytes, filename);
  const { source, checker } = model;
  const diagnostics = [...model.diagnostics];
  const active = new Set();
  // test.use() in this file can replace a built-in fixture for its tests.
  // Literal options that do not name the fixture leave it unchanged.
  const useOverrides = new Map();
  function useOverride(fixture) {
    if (useOverrides.has(fixture)) return useOverrides.get(fixture);
    let overridden = false;
    walk(source, node => {
      const access = !overridden && ts.isCallExpression(node) && member(node.expression);
      if (!access || access.name !== 'use') return;
      const owner = scope.expression(filename, access.object);
      if (owner.complete && owner.kind !== 'playwright-test') return;
      const options = node.arguments.length === 1 && unwrap(node.arguments[0]);
      if (!options || !ts.isObjectLiteralExpression(options) || !options.properties.every(item =>
        (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) &&
        (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text !== fixture)) overridden = true;
    });
    // test.use() in a module imported for its side effects applies here too.
    if (!overridden && typeof scope?.sideEffectUse === 'function' && scope.sideEffectUse(filename, fixture)) overridden = true;
    useOverrides.set(fixture, overridden);
    return overridden;
  }
  // Playwright objects whose awaited methods never yield a Locator, and the
  // methods among them that can yield a Page or a Page producer.
  const PLAYWRIGHT_OBJECTS = new Set(['page', 'locator', 'context', 'browser', 'request', 'electron-app']);
  // Awaiting a non-thenable value yields it unchanged, so the synchronous
  // Locator and Page getters (`await page.getByRole(...)`, `await loc.page()`)
  // count as producers too.
  const PAGE_PRODUCERS = new Set(['newPage', 'newContext', 'opener', 'waitForEvent', 'firstWindow', 'launch',
    'launchPersistentContext', 'connect', 'connectOverCDP', 'pages', 'contexts', 'windows', 'context', 'frame', 'mainFrame',
    'page', 'owner', 'contentFrame', 'describe', 'frames', 'parentFrame', 'childFrames', ...LOCATORS, ...REFINEMENTS]);
  // `await import('@playwright/test')` and friends: module provenance.
  function awaitedOfficial(node) {
    const value = scope.expression(filename, node);
    return value.complete && value.kind !== 'none';
  }
  // Recognize only an immediate page.context().newPage() in a pinned
  // test. Do not give arbitrary context() calls a reusable Context kind.
  function childPage(call) {
    if (call.arguments.length || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.name.text !== 'newPage') return false;
    const context = call.expression.expression;
    if (!ts.isCallExpression(context) || context.questionDotToken || context.arguments.length ||
        !ts.isPropertyAccessExpression(context.expression) || context.expression.questionDotToken ||
        context.expression.name.text !== 'context') return false;
    const page = context.expression.expression, decl = call.parent.parent;
    if (!ts.isIdentifier(page) || !ts.isAwaitExpression(call.parent) ||
        !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || hasDynamicLexicalScope() || touchesPrototype(source) ||
        useOverride('page') || useOverride('context')) return false;
    const original = checker.getSymbolAtLocation(page), tab = checker.getSymbolAtLocation(decl.name);
    const binding = original?.declarations?.length === 1 && original.declarations[0];
    const cb = ts.getContainingFunction(call);
    if (!binding || !ts.isBindingElement(binding) || !ts.isObjectBindingPattern(binding.parent) ||
        binding.parent.elements.length !== 1 || binding.initializer || binding.dotDotDotToken ||
        (binding.propertyName || binding.name).text !== 'page' || !cb || !ts.isArrowFunction(cb) ||
        cb.parameters.length !== 1 || cb.parameters[0] !== binding.parent.parent ||
        !ts.isCallExpression(cb.parent) || cb.parent.arguments.at(-1) !== cb ||
        tab?.declarations?.length !== 1 || !scope.childPageContext?.(filename, cb.parent.expression)) return false;
    const owner = expression(page);
    if (!owner.complete || owner.kind !== 'page') return false;
    let safe = true;
    walk(cb, id => {
      if (!safe || !ts.isIdentifier(id) || id === binding.name || id === decl.name || id === page) return;
      const access = id.parent;
      const key = ts.isShorthandPropertyAssignment(access) ?
        checker.getShorthandAssignmentValueSymbol(access) : checker.getSymbolAtLocation(id);
      if (key !== original && key !== tab) return;
      safe = false;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== id || access.questionDotToken ||
          ts.getContainingFunction(id) !== cb) return;
      const method = key === original ? access.parent : access;
      if (key === original && access.name.text !== 'request') return;
      if (!ts.isPropertyAccessExpression(method) || method.questionDotToken ||
          !ts.isCallExpression(method.parent) || method.parent.expression !== method || method.parent.questionDotToken) return;
      if (key === original) { safe = REQUEST_METHODS.has(method.name.text); return; }
      const use = method.parent.parent;
      if (LOCATORS.has(method.name.text)) {
        // A locator can expose the Page again. Follow only a direct
        // assertion, optionally after a positional refinement.
        const refinement = ts.isPropertyAccessExpression(use) && !use.questionDotToken &&
          ['first', 'last', 'nth'].includes(use.name.text) && ts.isCallExpression(use.parent) &&
          use.parent.expression === use && !use.parent.questionDotToken;
        safe = locatorAssertion(refinement ? use.parent : method.parent);
      } else if (method.name.text === 'url') {
        const check = ts.isCallExpression(use) && use.arguments[0] === method.parent &&
          scope.expression(filename, use.expression);
        safe = check && check.complete && check.kind === 'playwright-expect';
      } else safe = ['goto', 'waitForLoadState', 'close'].includes(method.name.text) &&
        ts.isAwaitExpression(use) && ts.isExpressionStatement(use.parent);
    });
    return safe;
  }
  // A Page/Context producer is Playwright's method only on a binding with
  // no property write in this file (`context.newPage = ...` replaces it).
  function producerPatched(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return false;
    const symbol = checker.getSymbolAtLocation(node);
    return Boolean(symbol && isWritten(source, checker, symbol, { properties: true }));
  }
  // A fixture value proven through test.extend. A member the fixture patched
  // (`page.goto = ...`) is not the Playwright method, so any use of that
  // member name in this file keeps the value unresolved.
  let memberNames;
  const useSiteDependent = new Set();
  function fixtureProof(root, fixture, node, symbol) {
    const proof = typeof scope.fixtureProof === 'function' ? scope.fixtureProof(filename, root, fixture) : null;
    if (!proof) return null;
    // test.use() may replace the fixture itself or any fixture its proof
    // read (a custom `shell` handed the overridden `page`).
    if ([fixture, ...(proof.names ?? [])].some(useOverride)) return result('unknown', ['fixture override is not proven']);
    if (proof.patched.length) {
      // The verdict now depends on the use site: never cache it per binding.
      if (symbol) useSiteDependent.add(symbol);
      // A direct member access on the fixture binding: only the patched
      // names are not Playwright's.
      const access = node && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node ? node.parent : null;
      if (access) return proof.patched.includes(access.name.text) ? result('unknown', ['patched fixture member is used']) : result(proof.kind);
      if (!memberNames) {
        memberNames = new Set();
        // Fixture definitions (extend object literals) patch the member;
        // they are not its uses in this file's tests.
        (function visit(node) {
          const access = ts.isCallExpression(node) && member(node.expression);
          if (access?.name === 'extend' && node.arguments.length === 1 && ts.isObjectLiteralExpression(unwrap(node.arguments[0]))) {
            visit(node.expression);
            return;
          }
          if (ts.isPropertyAccessExpression(node)) memberNames.add(node.name.text);
          else if (ts.isElementAccessExpression(node)) {
            const name = member(node)?.name;
            memberNames.add(typeof name === 'string' ? name : '\0computed');
          } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
            const key = node.propertyName ?? node.name;
            memberNames.add(ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : '\0computed');
          }
          ts.forEachChild(node, visit);
        })(source);
      }
      if (memberNames.has('\0computed') || proof.patched.some(name => memberNames.has(name)))
        return result('unknown', ['patched fixture member is used']);
    }
    return proof.instance ? { ...result(proof.kind), instance: proof.instance } : result(proof.kind);
  }
  function annotation(type, requireOfficial = false) {
    if (!type) return null;
    let name;
    if (ts.isImportTypeNode(type) && !type.isTypeOf && ts.isLiteralTypeNode(type.argument) &&
        ts.isStringLiteral(type.argument.literal) && PLAYWRIGHT_TEST_MODULES.has(type.argument.literal.text) &&
        (!requireOfficial || scope?.officialSpecifier?.(filename, type.argument.literal.text)) &&
        type.qualifier && ts.isIdentifier(type.qualifier)) name = type.qualifier.text;
    else if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
      const symbol = checker.getSymbolAtLocation(type.typeName);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (declaration && ts.isImportSpecifier(declaration)) {
        const statement = declaration.parent.parent.parent;
        if (ts.isImportDeclaration(statement) && PLAYWRIGHT_TEST_MODULES.has(statement.moduleSpecifier.text) &&
            (!requireOfficial || scope?.officialSpecifier?.(filename, statement.moduleSpecifier.text))) {
          name = (declaration.propertyName || declaration.name).text;
        }
      }
    }
    // A declaration documents a type, not the runtime value. Keep a distinct
    // kind so detectors cannot silently promote it to proven Page/Locator.
    return name === 'Page' ? 'page-type' : name === 'Locator' ? 'locator-type' : null;
  }
  // The field annotation belongs to the original key, not the local alias.
  // Expose it only to positional review. It cannot certify a fixture at runtime.
  function destructuredQueryType(id) {
    if (!ts.isIdentifier(id) || hasDynamicLexicalScope()) return null;
    const symbol = checker.getSymbolAtLocation(id);
    const binding = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!binding || !ts.isBindingElement(binding) || binding.initializer || binding.dotDotDotToken ||
        !ts.isIdentifier(binding.name) || !ts.isObjectBindingPattern(binding.parent) ||
        isWritten(source, checker, symbol, { properties: true })) return null;
    const param = binding.parent.parent;
    if (!ts.isParameter(param) || param.initializer || param.questionToken || param.dotDotDotToken ||
        !param.type || !ts.isTypeLiteralNode(param.type)) return null;
    const key = binding.propertyName ?? binding.name;
    if (!(ts.isIdentifier(key) || ts.isStringLiteral(key))) return null;
    let field;
    for (const item of param.type.members) {
      if (!ts.isPropertySignature(item) || !(ts.isIdentifier(item.name) || ts.isStringLiteral(item.name))) return null;
      if (item.name.text !== key.text) continue;
      if (field) return null;
      field = item;
    }
    if (!field || field.questionToken || !field.type || field.type.typeArguments) return null;
    return annotation(field.type, true);
  }
  // A same-file helper is resolved only when the module is strict and closed:
  // one non-exported declaration whose every reference is a direct call. Its
  // parameters then hold exactly the call-site arguments. Anything else
  // returns null and keeps the unresolved or type-only result below.
  const helpers = new Map(), parameters = new Map();
  const resolvingParameters = new Set();
  let cutoffs = 0;
  function helperFunction(fn) {
    if (helpers.has(fn)) return helpers.get(fn);
    let value = null, name;
    const exported = node => node?.modifiers?.some(item => [ts.SyntaxKind.ExportKeyword,
      ts.SyntaxKind.DefaultKeyword, ts.SyntaxKind.DeclareKeyword].includes(item.kind));
    if (ts.isFunctionDeclaration(fn) && fn.name && fn.body && !exported(fn)) name = fn.name;
    else if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) && !fn.name) &&
        ts.isVariableDeclaration(fn.parent) && fn.parent.initializer === fn && ts.isIdentifier(fn.parent.name) &&
        ts.isVariableDeclarationList(fn.parent.parent) && fn.parent.parent.flags & ts.NodeFlags.Const &&
        ts.isVariableStatement(fn.parent.parent.parent) && !exported(fn.parent.parent.parent)) name = fn.parent.name;
    const symbol = name && checker.getSymbolAtLocation(name);
    if (symbol?.declarations?.length === 1 && !fn.asteriskToken && ts.isExternalModule(source)) {
      const calls = [];
      let closed = true;
      // Each reference this visitor acts on is spelled like the helper.
      walkNamed(source, name, node => {
        if (!closed || !ts.isIdentifier(node) || node === name) return;
        const parent = node.parent;
        if (checker.getSymbolAtLocation(node) !== symbol &&
            !(ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === symbol) &&
            !(ts.isExportSpecifier(parent) && (parent.propertyName || parent.name).text === name.text)) return;
        if (ts.isCallExpression(parent) && parent.expression === node && !parent.questionDotToken) calls.push(parent);
        else if (!ts.isTypeQueryNode(parent)) closed = false; // `typeof helper` in a type is erased
      });
      if (closed && calls.length) value = { calls };
    }
    helpers.set(fn, value);
    return value;
  }
  function helperParameter(declaration) {
    const fn = declaration.parent;
    if (!ts.isIdentifier(declaration.name) || declaration.dotDotDotToken || declaration.initializer ||
        declaration.questionToken || !ts.isFunctionLike(fn)) return null;
    const helper = helperFunction(fn), index = fn.parameters.indexOf(declaration);
    if (!helper) return null;
    if (parameters.has(declaration)) return parameters.get(declaration);
    if (resolvingParameters.has(declaration)) { cutoffs++; return null; }
    resolvingParameters.add(declaration);
    const before = cutoffs;
    let value = null;
    try {
      let kind = null;
      for (const call of helper.calls) {
        if (call.arguments.length <= index || call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) { kind = null; break; }
        const argument = expression(call.arguments[index]);
        if (!argument.complete || !['page', 'locator'].includes(argument.kind) || (kind && kind !== argument.kind)) { kind = null; break; }
        kind = argument.kind;
      }
      value = kind && result(kind);
    } finally { resolvingParameters.delete(declaration); }
    // A verdict cut short by recursion depends on the active traversal.
    if (cutoffs === before) parameters.set(declaration, value);
    return value && { ...value, reasons: [] };
  }
  // A field of a fresh object literal, reached through an unwritten const that
  // is only ever read as `binding.<name>`, or through a closed helper whose
  // every return is such an object, has the field initializer's proven kind.
  // Spreads, accessors, methods, computed or duplicate keys are not proven.
  const fieldOnly = new Map();
  function objectField(node, name, depth = 0) {
    node = unwrap(node);
    if (depth > 8) return null;
    if (ts.isObjectLiteralExpression(node)) {
      if (!node.properties.every(item => (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) &&
          (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)))) return null;
      const matches = node.properties.filter(item => item.name.text === name);
      if (matches.length !== 1) return null;
      let valueNode = matches[0].initializer;
      if (ts.isShorthandPropertyAssignment(matches[0])) {
        // The shorthand name resolves to the property; follow its value binding.
        const symbol = checker.getShorthandAssignmentValueSymbol(matches[0]);
        const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
        if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer ||
            !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true })) return null;
        valueNode = declaration.name;
      }
      const value = expression(valueNode);
      return value.complete && ['page', 'locator'].includes(value.kind) ? value : null;
    }
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true })) return null;
      if (!fieldOnly.has(symbol)) {
        let only = true;
        walkLocal(source, symbol, declaration.name, item => {
          if (!only || !ts.isIdentifier(item) || item === declaration.name) return;
          if (checker.getSymbolAtLocation(item) !== symbol &&
              !(ts.isShorthandPropertyAssignment(item.parent) && checker.getShorthandAssignmentValueSymbol(item.parent) === symbol)) return;
          const parent = item.parent;
          if (!ts.isPropertyAccessExpression(parent) || parent.expression !== item || parent.questionDotToken) only = false;
        });
        fieldOnly.set(symbol, only);
      }
      return fieldOnly.get(symbol) ? objectField(declaration.initializer, name, depth + 1) : null;
    }
    const values = objectReturns(node);
    if (!values) return null;
    let found = null;
    for (const value of values) {
      const field = objectField(value, name, depth + 1);
      if (!field || found && found.kind !== field.kind) return null;
      found = field;
    }
    return found;
  }
  // Every completion must return a value: the last statement returns, and
  // no return nested in this body (outside inner functions/classes) is bare.
  function returnExpressions(fn) {
    const values = [];
    if (!ts.isBlock(fn.body)) values.push(fn.body);
    else {
      const last = fn.body.statements.at(-1);
      if (!last || !ts.isReturnStatement(last)) return null;
      let bare = false;
      (function returns(item) {
        if (item !== fn.body && (ts.isFunctionLike(item) || ts.isClassLike(item))) return;
        if (ts.isReturnStatement(item)) { if (item.expression) values.push(item.expression); else bare = true; }
        ts.forEachChild(item, returns);
      })(fn.body);
      if (bare) return null;
    }
    return values;
  }
  // Return expressions of a closed, synchronous same-file helper call when
  // every completion returns an object literal of plain named fields.
  function objectReturns(node) {
    node = unwrap(node);
    const awaited = ts.isAwaitExpression(node);
    if (awaited) node = unwrap(node.expression);
    if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isIdentifier(node.expression)) return null;
    const declaration = checker.getSymbolAtLocation(node.expression)?.declarations?.[0];
    const fn = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
    if (!fn || !ts.isFunctionLike(fn) || !fn.body || fn.asteriskToken || !!fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword) !== awaited ||
        !helperFunction(fn)?.calls.includes(node)) return null;
    const values = returnExpressions(fn);
    if (!values) return null;
    return values.every(value => {
      value = unwrap(value);
      return ts.isObjectLiteralExpression(value) && value.properties.every(item =>
        (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) &&
        // Awaiting a thenable may substitute an unrelated value.
        (!awaited || !['then', '__proto__'].includes(item.name.text)));
    }) ? values : null;
  }
  function helperReturn(call) {
    const callee = call.expression;
    if (!ts.isIdentifier(callee)) return null;
    const declaration = checker.getSymbolAtLocation(callee)?.declarations?.[0];
    const fn = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
    if (!fn || !ts.isFunctionLike(fn) || !fn.body || fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword) ||
        !helperFunction(fn)?.calls.includes(call)) return null;
    const values = returnExpressions(fn);
    if (!values) return null;
    let kind = null;
    for (const node of values) {
      const value = expression(node);
      if (!value.complete || !['page', 'locator'].includes(value.kind) || (kind && kind !== value.kind)) return null;
      kind = value.kind;
    }
    return kind ? result(kind) : null;
  }
  // A function passed to these Page/Locator methods is serialized and runs in
  // the browser, so none of its expressions is a Node-side Page or Locator.
  const BROWSER_CALLBACKS = new Map([['evaluate', 0], ['evaluateAll', 0], ['evaluateHandle', 0],
    ['waitForFunction', 0], ['addInitScript', 0], ['$eval', 1], ['$$eval', 1]]);
  const browserFunctions = new Map();
  // What places a function in the browser: 'proven' when it is passed to one
  // of these methods of a runtime Page or Locator, 'typed' when only the
  // owner's Playwright annotation says so, null when nothing does.
  function browserOwner(fn) {
    if (!browserFunctions.has(fn)) {
      let argument = fn;
      while (argument.parent && unwrap(argument.parent) === fn && argument.parent !== fn) argument = argument.parent;
      const call = argument.parent, access = call && ts.isCallExpression(call) && !call.questionDotToken && member(call.expression);
      let evidence = null;
      if (access && BROWSER_CALLBACKS.has(access.name) && call.arguments[BROWSER_CALLBACKS.get(access.name)] === argument) {
        const owner = provenance(access.object);
        if (owner.complete && ['page', 'locator'].includes(owner.kind)) evidence = 'proven';
        else if (owner.complete && ['page-type', 'locator-type'].includes(owner.kind)) evidence = 'typed';
      }
      browserFunctions.set(fn, evidence);
    }
    return browserFunctions.get(fn);
  }
  function inBrowserCallback(node) {
    for (let parent = node.parent; parent; parent = parent.parent)
      if ((ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) && browserOwner(parent) === 'proven') return true;
    return false;
  }
  // A DOM global such as `document` names the DOM only where the code runs in
  // a browser. A typed owner places its callback there as far as the
  // annotation holds: the same evidence that makes a call on that owner a
  // candidate. An unresolved owner places it nowhere.
  function browserRealm(node) {
    for (let parent = node.parent; parent; parent = parent.parent)
      if ((ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) && browserOwner(parent)) return true;
    return false;
  }
  // A `let` Page/Locator binding whose initializer and every plain `=` write
  // have one proven kind holds that kind at every read. Other writes, any
  // property write, or a mixed kind keep the binding mutable. The kind is
  // checked inductively: each written value is resolved assuming the binding
  // already has the initializer's kind, and such verdicts are not memoized.
  const assumptions = new Map();
  function reassignedLocator(symbol, declaration) {
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) ||
        !declaration.initializer || !ts.isVariableDeclarationList(declaration.parent) ||
        declaration.parent.flags & ts.NodeFlags.Const || ts.isForOfStatement(declaration.parent.parent) ||
        ts.isForInStatement(declaration.parent.parent) ||
        isWritten(source, checker, symbol, { properties: true, propertyOnly: true })) return null;
    const writes = [];
    let simple = true;
    walkLocal(source, symbol, declaration.name, node => {
      if (!simple || !ts.isIdentifier(node) || node === declaration.name) return;
      const shorthand = ts.isShorthandPropertyAssignment(node.parent) && checker.getShorthandAssignmentValueSymbol(node.parent) === symbol;
      if (!shorthand && checker.getSymbolAtLocation(node) !== symbol) return;
      let use = node;
      while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent) || ts.isAsExpression(use.parent)) use = use.parent;
      const parent = use.parent;
      if (ts.isBinaryExpression(parent) && parent.left === use && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        if (parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) writes.push(parent.right); else simple = false;
        return;
      }
      if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
          [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator)) { simple = false; return; }
      // A reference nested in an array/object literal may be a destructuring target.
      for (let item = parent; item; item = item.parent) {
        if (ts.isArrayLiteralExpression(item) || ts.isObjectLiteralExpression(item)) {
          let outer = item;
          while (outer.parent && (ts.isArrayLiteralExpression(outer.parent) || ts.isObjectLiteralExpression(outer.parent) ||
              ts.isPropertyAssignment(outer.parent) || ts.isSpreadElement(outer.parent) || ts.isSpreadAssignment(outer.parent) ||
              ts.isParenthesizedExpression(outer.parent))) outer = outer.parent;
          if (ts.isBinaryExpression(outer.parent) && outer.parent.left === outer ||
              (ts.isForOfStatement(outer.parent) || ts.isForInStatement(outer.parent)) && outer.parent.initializer === outer) simple = false;
          break;
        }
        if (!ts.isPropertyAssignment(item) && !ts.isShorthandPropertyAssignment(item) && !ts.isSpreadElement(item) &&
            !ts.isSpreadAssignment(item)) break;
      }
    });
    if (!simple || !writes.length) return null;
    const initial = expression(declaration.initializer);
    if (!initial.complete || !['page', 'locator'].includes(initial.kind) || assumptions.has(symbol)) return null;
    assumptions.set(symbol, initial.kind);
    try {
      for (const write of writes) {
        const value = expression(write);
        if (!value.complete || value.kind !== initial.kind) return null;
      }
    } finally { assumptions.delete(symbol); }
    return result(initial.kind);
  }
  // ---- page objects and helper summaries (scope.constructed/member/called) ----
  // A page-object instance: `new C(...)` of a proven pinned class, an
  // unwritten const of one that is only ever read as `binding.<name>`, or a
  // member proven to hold a nested page object. Returns { info, argument }
  // for a proven instance, 'unproven' for an unproven `new` root, or null.
  const memberOnly = new Map();
  // An instance argument need not escape when a closed local helper
  // uses that parameter only as the receiver of direct method calls.
  // This proves no purity or return type for the helper itself.
  const instanceReads = new Map(), receiverParameters = new Map();
  const workerParameters = new Map();
  function methodParameter(param, worker = false) {
    const parameters = worker ? workerParameters : receiverParameters;
    if (parameters.has(param)) return parameters.get(param);
    const fn = param.parent;
    if (!ts.isIdentifier(param.name) || !fn.body || !helperFunction(fn) || hasDynamicLexicalScope() ||
        fn.parameters.some(p => !ts.isIdentifier(p.name) || p.name.text === 'this' ||
          p.dotDotDotToken || p.initializer || p.questionToken)) return false;
    const symbol = checker.getSymbolAtLocation(param.name);
    if (!symbol || symbol.declarations?.length !== 1 || isWritten(source, checker, symbol, { properties: true })) return false;
    let safe = true;
    walk(fn.body, item => {
      if (!safe || !ts.isIdentifier(item)) return;
      if (item.text === 'arguments') { safe = false; return; }
      if (item.text !== param.name.text) return;
      if (checker.getSymbolAtLocation(item) !== symbol) { safe = false; return; }
      // Worker hints also allow methods reached through fields. Never
      // accept a bare field read, an assignment or an argument escape.
      let target = item;
      while (ts.isPropertyAccessExpression(target.parent) && target.parent.expression === target) {
        target = target.parent;
        if (target.questionDotToken || /^(?:__|constructor$|prototype$)/.test(target.name.text)) {
          safe = false; return;
        }
        if (!worker) break;
        if (['valueOf', 'bind', 'apply', 'call'].includes(target.name.text)) { safe = false; return; }
      }
      const call = target.parent;
      if (target === item || !ts.isCallExpression(call) || call.expression !== target || call.questionDotToken) safe = false;
    });
    parameters.set(param, safe);
    return safe;
  }
  function memberArgument(call, item, worker = false) {
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.questionDotToken ||
        call.arguments.some(ts.isSpreadElement)) return false;
    const index = call.arguments.indexOf(item);
    if (index < 0) return false;
    const defs = checker.getSymbolAtLocation(call.expression)?.declarations;
    const decl = defs?.length === 1 && defs[0];
    if (!decl) return false;
    const fn = ts.isVariableDeclaration(decl) && decl.initializer ? decl.initializer : decl;
    return Boolean(ts.isFunctionLike(fn) && fn.parameters[index] && methodParameter(fn.parameters[index], worker));
  }
  const workerReads = new Map();
  function readsOnlyMembers(symbol, name, instance = false, worker = false) {
    const cache = worker ? workerReads : instance ? instanceReads : memberOnly;
    if (cache.has(symbol)) return cache.get(symbol);
    let only = true;
    walkLocal(source, symbol, name, item => {
      if (!only || !ts.isIdentifier(item) || item === name) return;
      if (checker.getSymbolAtLocation(item) !== symbol &&
          !(ts.isShorthandPropertyAssignment(item.parent) && checker.getShorthandAssignmentValueSymbol(item.parent) === symbol)) return;
      const parent = item.parent;
      if ((worker || instance) && memberArgument(parent, item, worker)) return;
      if (!ts.isPropertyAccessExpression(parent) || parent.expression !== item || parent.questionDotToken) only = false;
    });
    cache.set(symbol, only);
    return only;
  }
  // A member read on a same-file object literal that objectField() declined:
  // proven only for a closed literal of plain keys whose binding is a const
  // read solely as `binding.<member>`. A spread, accessor, method, computed
  // or duplicate key, an alias, an escape (fill(state, page)) or a write
  // leaves the read unresolved instead of a module-level 'none'.
  function literalOf(node, depth = 0) {
    node = unwrap(node);
    if (depth > 8) return null;
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer) return null;
      const initial = unwrap(declaration.initializer);
      if (ts.isObjectLiteralExpression(initial)) return { object: initial, open: !(declaration.parent.flags & ts.NodeFlags.Const) ||
        isWritten(source, checker, symbol, { properties: true }) || !readsOnlyMembers(symbol, declaration.name) };
      const aliased = (ts.isIdentifier(initial) || ts.isPropertyAccessExpression(initial)) && literalOf(initial, depth + 1);
      return aliased ? { object: aliased.object, open: true } : null;
    }
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return null;
    const parent = literalOf(node.expression, depth + 1);
    if (!parent) return null;
    const entry = parent.object?.properties.find(item => item.name && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) &&
      item.name.text === node.name.text);
    const value = entry && ts.isPropertyAssignment(entry) && unwrap(entry.initializer);
    return value && ts.isObjectLiteralExpression(value) ? { object: value, open: parent.open || !closedLiteral(parent.object, node.name.text) } :
      parent.open || !closedLiteral(parent.object, node.name.text) ? { object: null, open: true } : null;
  }
  function closedLiteral(object, name) {
    if (!object) return false;
    let matches = 0;
    for (const item of object.properties) {
      if (!(ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) ||
          ts.isComputedPropertyName(item.name)) return false;
      if ((ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === name) {
        if (ts.isShorthandPropertyAssignment(item)) return false;
        matches++;
      }
    }
    return matches <= 1;
  }
  function literalMember(node) {
    const owner = literalOf(node.expression);
    if (!owner) return null;
    const name = node.name.text;
    if (owner.open || !closedLiteral(owner.object, name)) return result('unknown', ['object literal member is not proven']);
    const entry = owner.object.properties.find(item => item.name.text === name);
    return entry ? expression(entry.initializer) : result('none');
  }
  // Every destructuring of the fixture name in this file (tests and hooks
  // share one test-scoped value) binds an unwritten name read only as
  // `binding.<member>`.
  const fixtureConsumers = new Map(), workerConsumers = new Map();
  function fixtureConsumersReadOnly(name, worker = false) {
    // A closed helper can support a review hint, never runtime fixture identity.
    const consumers = worker ? workerConsumers : fixtureConsumers;
    if (consumers.has(name)) return consumers.get(name);
    let safe = true;
    walk(source, item => {
      if (!safe || !ts.isBindingElement(item) || !ts.isObjectBindingPattern(item.parent)) return;
      const key = item.propertyName ?? item.name;
      const text = ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : null;
      if (text !== name && text !== null && !item.dotDotDotToken) return;
      if (item.dotDotDotToken || text === null || !ts.isIdentifier(item.name)) { safe = false; return; }
      const symbol = checker.getSymbolAtLocation(item.name);
      if (!symbol || isWritten(source, checker, symbol, { properties: true }) || !readsOnlyMembers(symbol, item.name, false, worker)) safe = false;
    });
    consumers.set(name, safe);
    return safe;
  }
  // Restricted to candidate-only consumers. A worker fixture may be
  // shared across test files and cannot establish runtime Page identity.
  const workerHints = new Map(), hookImports = new Map();
  // A hook uses the same worker producer as the importing test. Keep
  // the hook path separate from runtime fixture resolution. A replaced
  // registration method could supply arbitrary callback arguments.
  function workerHook(call) {
    const access = call.expression;
    if (!ts.isPropertyAccessExpression(access) || access.questionDotToken ||
        !['beforeEach', 'afterEach', 'beforeAll', 'afterAll'].includes(access.name.text) ||
        !ts.isIdentifier(access.expression) || !(call.arguments.length === 1 ||
          call.arguments.length === 2 && ts.isStringLiteralLike(call.arguments[0]))) return null;
    const root = access.expression, symbol = checker.getSymbolAtLocation(root);
    const spec = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly) return null;
    if (!hookImports.has(symbol)) {
      let safe = !hasDynamicLexicalScope() && !touchesPrototype(source) &&
        !isWritten(source, checker, symbol, { properties: true });
      walk(source, ref => {
        if (!safe || !ts.isIdentifier(ref) || ref === spec.name) return;
        if (ts.isShorthandPropertyAssignment(ref.parent) &&
            checker.getShorthandAssignmentValueSymbol(ref.parent) === symbol) safe = false;
        if (checker.getSymbolAtLocation(ref) !== symbol) return;
        let target = ref;
        while (ts.isPropertyAccessExpression(target.parent) && target.parent.expression === target) {
          target = target.parent;
          if (target.questionDotToken || !['beforeEach', 'afterEach', 'beforeAll', 'afterAll',
            'describe', 'configure', 'only', 'skip', 'fixme', 'fail', 'slow', 'step', 'use',
            'setTimeout', 'info', 'parallel', 'serial'].includes(target.name.text)) safe = false;
        }
        if (!ts.isCallExpression(target.parent) || target.parent.expression !== target ||
            target.parent.questionDotToken) safe = false;
      });
      hookImports.set(symbol, safe);
    }
    return hookImports.get(symbol) ? root : null;
  }
  function workerPageHint(node) {
    if (!scope?.workerPageHint || !ts.isIdentifier(node)) return false;
    const symbol = checker.getSymbolAtLocation(node);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isBindingElement(decl) || decl.initializer || decl.dotDotDotToken ||
        !ts.isIdentifier(decl.name) || decl.propertyName && !ts.isIdentifier(decl.propertyName) ||
        !ts.isObjectBindingPattern(decl.parent)) return false;
    const param = decl.parent.parent, fn = param.parent;
    if (!ts.isParameter(param) || param.initializer || param.dotDotDotToken ||
        !ts.isArrowFunction(fn) || fn.parameters[0] !== param || ts.getContainingFunction(node) !== fn ||
        !ts.isCallExpression(fn.parent) || fn.parent.questionDotToken || fn.parent.arguments.at(-1) !== fn) return false;
    const registration = workerHook(fn.parent);
    if (!registration || !['beforeAll', 'afterAll'].includes(fn.parent.expression.name.text)) return false;
    const name = (decl.propertyName || decl.name).text;
    if (!fixtureConsumersReadOnly(name) || !fixtureReadOnly(symbol, decl.name)) return false;
    const names = scope.workerPageHint(filename, registration, name);
    return Boolean(names && !names.some(useOverride));
  }
  function workerMemberHint(node) {
    if (!scope?.workerMemberHint || !ts.isPropertyAccessExpression(node) || node.questionDotToken ||
        !ts.isIdentifier(node.expression)) return false;
    return workerBindingHint(node.expression, node.name.text);
  }
  // A closed helper can justify a review candidate, never runtime Page provenance.
  function helperWorkerPageHint(node) {
    if (!scope?.workerMemberHint || !ts.isPropertyAccessExpression(node) || node.questionDotToken ||
        !ts.isIdentifier(node.expression)) return null;
    const defs = checker.getSymbolAtLocation(node.expression)?.declarations;
    const param = defs?.length === 1 && defs[0];
    if (!param || !ts.isParameter(param)) return null;
    const fn = param.parent;
    if (!ts.isFunctionDeclaration(fn) || fn.parent !== source || ts.getContainingFunction(node) !== fn ||
        !methodParameter(param, true) || touchesPrototype(source)) return null;
    const index = fn.parameters.indexOf(param);
    return helperFunction(fn).calls.every(call => {
      const arg = call.arguments[index];
      return ts.isAwaitExpression(call.parent) && call.arguments.length === fn.parameters.length &&
        !call.arguments.some(ts.isSpreadElement) && ts.isIdentifier(arg) &&
        workerBindingHint(arg, node.name.text, true) === 'Page';
    }) ? 'Page' : null;
  }
  function workerBindingHint(owner, field, checkReads = false) {
    const symbol = checker.getSymbolAtLocation(owner);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isBindingElement(decl) || decl.initializer || decl.dotDotDotToken ||
        !ts.isIdentifier(decl.name) || decl.propertyName && !ts.isIdentifier(decl.propertyName) ||
        !ts.isObjectBindingPattern(decl.parent)) return false;
    const param = decl.parent.parent, fn = param.parent;
    if (!ts.isParameter(param) || param.initializer || param.dotDotDotToken ||
        !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters[0] !== param ||
        !ts.isCallExpression(fn.parent) || fn.parent.questionDotToken || fn.parent.arguments.at(-1) !== fn) return false;
    const hook = !ts.isIdentifier(fn.parent.expression);
    const registration = hook ? workerHook(fn.parent) : fn.parent.expression;
    if (!registration) return false;
    const name = (decl.propertyName || decl.name).text;
    if (!fixtureConsumersReadOnly(name, true)) return false;
    if (!workerHints.has(symbol)) workerHints.set(symbol, new Map());
    const fields = workerHints.get(symbol);
    if (!fields.has(field)) {
      const hint = scope.workerMemberHint(filename, registration, name, field);
      fields.set(field, hint && !hint.names.some(useOverride) ? hint : null);
    }
    const hint = fields.get(field);
    if (!hint) return null;
    return hook || hint.shared || checkReads ? checkedWorkerField(owner, field, hint.type) : hint.type;
  }
  // A worker object can stay local while one of its fields escapes.
  // Inspect every binding of this fixture in the file before using a Page
  // query as evidence for an absence candidate. Never upgrade its kind.
  const workerFieldReads = new Map();
  function workerQueryField(node) {
    return checkedWorkerField(node.expression, node.name?.text, workerMemberHint(node));
  }
  function checkedWorkerField(owner, field, kind) {
    if (!kind || customMatchers()) return null;
    const decl = checker.getSymbolAtLocation(owner).declarations[0];
    const fixture = (decl.propertyName || decl.name).text;
    const key = JSON.stringify([fixture, field, kind]);
    if (workerFieldReads.has(key)) return workerFieldReads.get(key);
    let safe = true;
    walk(source, item => {
      if (!safe || !ts.isBindingElement(item) || !ts.isObjectBindingPattern(item.parent) ||
          (item.propertyName || item.name).text !== fixture) return;
      const symbol = checker.getSymbolAtLocation(item.name);
      walkLocal(source, symbol, item.name, ref => {
        if (!safe || ref === item.name || !ts.isIdentifier(ref) || checker.getSymbolAtLocation(ref) !== symbol) return;
        const read = ref.parent;
        if (memberArgument(read, ref, true)) return;
        if (!ts.isPropertyAccessExpression(read) || read.expression !== ref) { safe = false; return; }
        if (read.name.text !== field) return;
        if (kind === 'Locator') {
          if (directLocatorRead(read)) return;
          const alias = read.parent;
          const local = ts.isVariableDeclaration(alias) && alias.initializer === read &&
            alias.parent.flags & ts.NodeFlags.Const && ts.isIdentifier(alias.name) && checker.getSymbolAtLocation(alias.name);
          if (!local || local.declarations?.length !== 1 || isWritten(source, checker, local, { properties: true }) ||
              !locatorAliasReads(local, alias)) safe = false;
          return;
        }
        if (pageOperation(read)) return;
        const device = read.parent, action = device.parent, call = action.parent;
        if (!ts.isPropertyAccessExpression(device) || device.expression !== read || device.questionDotToken ||
            !['keyboard', 'mouse'].includes(device.name.text) || !ts.isPropertyAccessExpression(action) ||
            action.expression !== device || action.questionDotToken || !ts.isCallExpression(call) ||
            call.expression !== action || call.questionDotToken) safe = false;
      });
    });
    workerFieldReads.set(key, safe ? kind : null);
    return workerFieldReads.get(key);
  }
  // A returned field or computed read can pass the Page to a mutator.
  // Allow the one initialization already checked by the class summary.
  const positionalEscapes = new Map();
  const observedFieldEscapes = new WeakMap();
  function fieldEscapes(klass, name, allowObservation = false) {
    const cache = allowObservation ? observedFieldEscapes : positionalEscapes;
    if (!cache.has(klass)) {
      const escaped = new Set();
      walk(klass, item => {
        if (item.kind !== ts.SyntaxKind.ThisKeyword) return;
        const access = item.parent;
        if (!ts.isPropertyAccessExpression(access) || access.expression !== item || access.questionDotToken) {
          escaped.add(null); return;
        }
        const parent = access.parent;
        if (ts.isBinaryExpression(parent) && parent.left === access &&
            parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return;
        if (allowObservation && locatorAssertion(access) && officialExport(parent.expression, 'expect')) return;
        let target = access;
        while (ts.isPropertyAccessExpression(target.parent) && target.parent.expression === target &&
               !target.parent.questionDotToken) target = target.parent;
        const use = target.parent;
        if (target === access || !ts.isCallExpression(use) || use.expression !== target || use.questionDotToken ||
            ['bind', 'call', 'apply', 'valueOf'].includes(target.name.text)) escaped.add(access.name.text);
      });
      cache.set(klass, escaped);
    }
    const escaped = cache.get(klass);
    return escaped.has(null) || escaped.has(name);
  }
  // A #10a type hint, never runtime provenance. Consult the same class
  // summary as instance reads for escapes, overrides, writes and linkage.
  // Constructor reads may use a parameter property on entry, or a
  // readonly Locator whose unique assignment already ran in this body.
  function positionalField(node, constructorOnly) {
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken ||
        node.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
    let klass = thisClass(node.expression);
    const constructing = klass === 'unproven';
    if (constructing !== constructorOnly) return null;
    if (constructing) {
      let parent = node.parent;
      while (parent && !ts.isFunctionLike(parent) && !ts.isClassLike(parent) &&
             !ts.isDecorator(parent) && !ts.isComputedPropertyName(parent)) parent = parent.parent;
      if (!parent || !ts.isConstructorDeclaration(parent) || !parent.body ||
          node.pos < parent.body.pos || !ts.isClassDeclaration(parent.parent)) return null;
      klass = parent.parent;
    }
    if (!klass || klass.heritageClauses?.length || !scope?.classOf) return null;
    if (!constructing) {
      let owner = node.parent;
      while (owner && !ts.isMethodDeclaration(owner) && owner !== klass) owner = owner.parent;
      if (!owner || owner === klass || owner.parameters.some(param =>
          ts.isIdentifier(param.name) && param.name.text === 'this')) return null;
    }
    const info = scope.classOf(filename, klass);
    const summary = info && scope.member(info, node.name.text);
    if (summary?.kind !== 'value' || !summary.chain.root ||
        fieldEscapes(klass, node.name.text, constructing && summary.chain.steps.length > 0)) return null;
    const param = constructorParameter(klass, summary.chain.root.parameter);
    if (!param || param.initializer || param.dotDotDotToken || param.questionToken ||
        !ts.isIdentifier(param.name) || !officialType(param.type, 'Page')) return null;
    if (summary.chain.steps.length) {
      // Keep the existing method boundary. Only a direct constructor
      // statement after the write can consume this local ordering proof.
      if (!constructing || !summary.chain.quiet || !scope.quietConstruction(info) ||
          !LOCATORS.has(summary.chain.steps[0]) || summary.chain.steps.includes('frameLocator') ||
          touchesPrototype(source)) return null;
      const ctor = klass.members.find(item => ts.isConstructorDeclaration(item) && item.body);
      const write = info.assigned.get(node.name.text);
      if (!ctor || !write || ctor.parameters.some(p => p.initializer || p.dotDotDotToken)) return null;
      let stmt = node;
      while (stmt.parent && stmt.parent !== ctor.body) stmt = stmt.parent;
      if (ctor.body.statements.indexOf(stmt) <= write.index) return null;
      const init = ctor.body.statements[write.index];
      const op = ts.isExpressionStatement(init) && init.expression;
      if (!op || !ts.isBinaryExpression(op) || !ts.isPropertyAccessExpression(op.left) ||
          op.left.expression.kind !== ts.SyntaxKind.ThisKeyword || op.left.name.text !== node.name.text ||
          !positionalLocatorHint(op.right, ref => ts.isIdentifier(ref) &&
            checker.getSymbolAtLocation(ref)?.declarations?.[0] === param ? 'Page' : null)) return null;
      const field = klass.members.find(item => ts.isPropertyDeclaration(item) &&
        ts.isIdentifier(item.name) && item.name.text === node.name.text);
      return field && !field.questionToken && !field.initializer && officialType(field.type, 'Locator') &&
        !field.modifiers?.some(item => item.kind === ts.SyntaxKind.StaticKeyword) &&
        field.modifiers?.some(item => item.kind === ts.SyntaxKind.ReadonlyKeyword) ? 'Locator' : null;
    }
    const property = param.name.text === node.name.text && param.modifiers?.some(item =>
      [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword,
        ts.SyntaxKind.PublicKeyword, ts.SyntaxKind.ReadonlyKeyword].includes(item.kind));
    if (property) return 'Page';
    if (constructing) return null;
    const field = klass.members.find(item => ts.isPropertyDeclaration(item) &&
      ts.isIdentifier(item.name) && item.name.text === node.name.text);
    return field && !field.questionToken && !field.initializer && officialType(field.type, 'Page') &&
      field.modifiers?.some(item => item.kind === ts.SyntaxKind.ReadonlyKeyword) ? 'Page' : null;
  }
  // Follow typed fields only for positional review. A local
  // Locator alias must be a const whose uses cannot replace its methods.
  const locatorUses = new Set([...LOCATORS, ...REFINEMENTS, 'count', 'click', 'isVisible', 'textContent', 'boundingBox']);
  function locatorAssertion(item, ...additionalMatchers) {
    const subject = item.parent;
    if (!ts.isCallExpression(subject) || subject.questionDotToken || subject.arguments.length !== 1 ||
        subject.arguments[0] !== item || !ts.isIdentifier(subject.expression) || customMatchers()) return false;
    const proof = scope.expression(filename, subject.expression);
    if (!proof.complete || proof.kind !== 'playwright-expect') return false;
    let access = subject.parent;
    if (ts.isPropertyAccessExpression(access) && !access.questionDotToken && access.name.text === 'not')
      access = access.parent;
    return ts.isPropertyAccessExpression(access) && !access.questionDotToken &&
      (additionalMatchers.includes(access.name.text) ||
        ['toBeVisible', 'toBeAttached', 'toBeHidden', 'toHaveCount', 'toContainText', 'toHaveCSS', 'toHaveValue'].includes(access.name.text)) &&
      ts.isCallExpression(access.parent) && !access.parent.questionDotToken && access.parent.expression === access;
  }
  function directLocatorRead(item) {
    if (locatorAssertion(item)) return true;
    const access = item.parent, use = access.parent;
    return ts.isPropertyAccessExpression(access) && access.expression === item && !access.questionDotToken &&
      locatorUses.has(access.name.text) && ts.isCallExpression(use) && use.expression === access && !use.questionDotToken;
  }
  function locatorAliasReads(symbol, decl, site, geometry = false) {
    let safe = true;
    walkLocal(source, symbol, decl.name, item => {
      if (!safe || item === decl.name || !ts.isIdentifier(item)) return;
      const access = item.parent;
      if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(item) !== symbol) return;
      // Locator.evaluate serializes the callback. A direct observation,
      // including one inside a poll, does not expose the Node-side locator.
      if (geometry && ts.isPropertyAccessExpression(access) && access.expression === item &&
          !access.questionDotToken && access.name.text === 'evaluate') {
        const call = access.parent;
        if (ts.isCallExpression(call) && call.expression === access && !call.questionDotToken &&
            call.arguments.length === 1 && ts.isArrowFunction(call.arguments[0])) return;
      }
      // Keep setup-dependent reads in the callback whose ordering was proven.
      if (site && ts.getContainingFunction(item) !== site) safe = false;
      if (!directLocatorRead(item)) safe = false;
    });
    return safe;
  }
  // A fresh context and its page may be returned together. Follow only
  // this particular call, never promote all callers to a runtime Page.
  function contextPageHint(id) {
    if (!ts.isIdentifier(id) || customMatchers() || touchesPrototype(source) || useOverride('browser')) return null;
    function binding(ref) {
      const defs = checker.getSymbolAtLocation(ref)?.declarations;
      return defs?.length === 1 && defs[0];
    }
    const item = binding(id);
    if (!item || !ts.isBindingElement(item) || !ts.isObjectBindingPattern(item.parent)) return null;
    const decl = item.parent.parent;
    if (!ts.isVariableDeclaration(decl) || !decl.initializer || !(decl.parent.flags & ts.NodeFlags.Const) ||
        !ts.isVariableStatement(decl.parent.parent) || decl.end > id.pos) return null;
    function local(call, type) {
      if (!call || call.arguments.length !== 1 || !ts.isIdentifier(call.expression)) return null;
      const fn = binding(call.expression);
      if (!fn || !ts.isFunctionDeclaration(fn) || !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
          fn.parameters.length !== 1 || !helperFunction(fn)?.calls.includes(call)) return null;
      const param = fn.parameters[0];
      if (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer ||
          !officialType(param.type, type)) return null;
      let indirect = false;
      walk(fn.body, n => { if (ts.isIdentifier(n) && n.text === 'arguments') indirect = true; });
      return indirect ? null : fn;
    }
    const call = awaitedCall(decl.initializer), factory = local(call, 'Browser');
    if (!factory || factory.body.statements.length !== 3) return null;
    const browser = call.arguments[0];
    if (!ts.isIdentifier(browser) || !officialFixture(browser, 'browser', 0, ref => ref === browser)) return null;
    function method(ref) {
      const access = ref.parent, invoke = access.parent;
      return ts.isPropertyAccessExpression(access) && access.expression === ref && !access.questionDotToken &&
        ts.isCallExpression(invoke) && invoke.expression === access && !invoke.questionDotToken && invoke;
    }
    function literal(value) {
      let safe = plainLiteral(value);
      walk(value, n => {
        if (ts.isTemplateExpression(n) || ts.isPrefixUnaryExpression(n) ||
            ts.isPropertyAssignment(n) && n.name.text === '__proto__') safe = false;
      });
      return safe;
    }
    function created(stmt, owner, key, limit) {
      if (!ts.isVariableStatement(stmt)) return null;
      const variable = stmt.declarationList.declarations[0];
      if (!variable?.initializer || !ts.isIdentifier(variable.name) || singleVariable(variable.name) !== variable ||
          !(variable.parent.flags & ts.NodeFlags.Const)) return null;
      const op = awaitedCall(variable.initializer);
      if (!op || !ts.isPropertyAccessExpression(op.expression) || op.expression.questionDotToken ||
          op.expression.name.text !== key || !ts.isIdentifier(op.expression.expression) ||
          binding(op.expression.expression) !== owner || op.arguments.length > limit || !op.arguments.every(literal)) return null;
      return variable;
    }
    const [first, second, ret] = factory.body.statements;
    const context = created(first, factory.parameters[0], 'newContext', 1);
    const page = context && created(second, context, 'newPage', 0);
    if (!page || !ts.isReturnStatement(ret) || !ret.expression || !ts.isObjectLiteralExpression(ret.expression)) return null;
    const fields = new Map();
    let view;
    for (const prop of ret.expression.properties) {
      if (!prop.name || !ts.isIdentifier(prop.name) || ['then', '__proto__'].includes(prop.name.text) ||
          fields.has(prop.name.text)) return null;
      if (ts.isShorthandPropertyAssignment(prop) && !prop.objectAssignmentInitializer) {
        const target = checker.getShorthandAssignmentValueSymbol(prop)?.declarations?.[0];
        if (target !== context && target !== page) return null;
        fields.set(prop.name.text, target);
      } else if (!view && ts.isPropertyAssignment(prop) && ts.isNewExpression(prop.initializer)) {
        const expr = prop.initializer;
        if (!ts.isIdentifier(expr.expression) || expr.arguments?.length !== 1 ||
            !ts.isIdentifier(expr.arguments[0]) || binding(expr.arguments[0]) !== page) return null;
        view = scope.constructed?.(filename, expr);
        if (!view) return null;
        fields.set(prop.name.text, view);
      } else return null;
    }
    function reads(element, check) {
      const symbol = checker.getSymbolAtLocation(element.name);
      if (!symbol || binding(element.name) !== element || isWritten(source, checker, symbol, { properties: true })) return false;
      let ok = true;
      walkLocal(source, symbol, element.name, ref => {
        if (!ok || !ts.isIdentifier(ref) || ref === element.name) return;
        if (ts.isShorthandPropertyAssignment(ref.parent) &&
            checker.getShorthandAssignmentValueSymbol(ref.parent) === symbol) ok = false;
        if (checker.getSymbolAtLocation(ref) === symbol && !check(ref)) ok = false;
      });
      return ok;
    }
    function discarded(op) {
      return op && ts.isAwaitExpression(op.parent) && ts.isExpressionStatement(op.parent.parent);
    }
    const fixture = binding(browser);
    if (!fixture || !ts.isBindingElement(fixture) || !reads(fixture, ref => ref === browser)) return null;
    function routeHandler(handler) {
      if (!ts.isArrowFunction(handler) || handler.parameters.length !== 1) return false;
      const param = handler.parameters[0];
      return ts.isIdentifier(param.name) && !param.initializer && !param.dotDotDotToken && reads(param, ref => {
        const op = method(ref);
        if (!op || op.arguments.length) return false;
        if (['abort', 'continue'].includes(op.expression.name.text)) return true;
        const next = method(op);
        return op.expression.name.text === 'request' && next && !next.arguments.length &&
          ['postDataJSON', 'postData', 'url', 'method'].includes(next.expression.name.text);
      });
    }
    function pageRead(ref) {
      if (ref === id) return true;
      const parent = ref.parent;
      if (!ts.isCallExpression(parent) || parent.questionDotToken || parent.arguments[0] !== ref) return false;
      if (ts.isIdentifier(parent.expression) && expression(parent.expression).kind === 'expect') {
        let access = parent.parent;
        if (ts.isPropertyAccessExpression(access) && !access.questionDotToken && access.name.text === 'not')
          access = access.parent;
        return ts.isPropertyAccessExpression(access) && !access.questionDotToken && access.name.text === 'toHaveURL' &&
          ts.isCallExpression(access.parent) && access.parent.expression === access && !access.parent.questionDotToken &&
          discarded(access.parent);
      }
      const fn = local(parent, 'Page');
      return fn && ts.isAwaitExpression(parent.parent) && reads(fn.parameters[0], arg => {
        const op = method(arg);
        return discarded(op) && op.expression.name.text === 'route' && op.arguments.length === 2 &&
          ts.isStringLiteralLike(op.arguments[0]) && routeHandler(op.arguments[1]);
      });
    }
    const uses = [];
    for (const element of item.parent.elements) {
      const key = element.propertyName || element.name;
      if (element.initializer || element.dotDotDotToken || !ts.isIdentifier(element.name) || !ts.isIdentifier(key)) return null;
      const target = fields.get(key.text);
      if (!target || (element === item) !== (target === page)) return null;
      fields.delete(key.text);
      if (!reads(element, ref => {
        if (ts.getContainingFunction(ref) !== ts.getContainingFunction(decl)) return false;
        if (target === page) return pageRead(ref);
        const op = method(ref);
        if (!discarded(op)) return false;
        if (target === context) return op.expression.name.text === 'close' && !op.arguments.length;
        if (!op.arguments.every(literal)) return false;
        uses.push([op.expression.name.text, 'action', op.arguments.map(() => false)]);
        return true;
      })) return null;
    }
    return !fields.size && (!view || scope.requestView?.(view, uses, 0)) ? 'Page' : null;
  }
  function positionalLocatorHint(node, fieldHint, depth = 0, site = null) {
    if (depth > 8 || hasDynamicLexicalScope()) return false;
    if (ts.isPropertyAccessExpression(node)) return fieldHint(node) === 'Locator';
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
      if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
          !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer || decl.end >= node.getStart(source) ||
          site && ts.getContainingFunction(decl) !== site ||
          isWritten(source, checker, symbol, { properties: true })) return false;
      return locatorAliasReads(symbol, decl, site) && positionalLocatorHint(unwrap(decl.initializer), fieldHint, depth + 1, site);
    }
    if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments ||
        node.arguments.some(ts.isSpreadElement) || !ts.isPropertyAccessExpression(node.expression) ||
        node.expression.questionDotToken) return false;
    const owner = node.expression.expression, method = node.expression.name.text, count = node.arguments.length;
    const query = LOCATORS.has(method) && method !== 'frameLocator' && count >= 1 &&
      count <= (method === 'getByTestId' ? 1 : 2);
    if (query && fieldHint(owner) === 'Page') return true;
    if (method === 'filter' && count === 1 && plainLiteral(node.arguments[0]) ||
        (method === 'first' || method === 'last') && !count || method === 'nth' && count === 1 ||
        query)
      return positionalLocatorHint(owner, fieldHint, depth + 1, site);
    return false;
  }
  function instanceOf(node, depth = 0) {
    node = unwrap(node);
    if (depth > 8 || typeof scope?.constructed !== 'function') return null;
    if (node.kind === ts.SyntaxKind.ThisKeyword) return thisInstance(node);
    if (ts.isNewExpression(node)) {
      const info = scope.constructed(filename, node);
      if (!info) return 'unproven';
      const args = node.arguments ?? [];
      return { info, argument: index => index < args.length && !args.slice(0, index + 1).some(ts.isSpreadElement) ?
        expression(args[index]) : result('unknown', ['page object argument is not proven']) };
    }
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      // A test.extend fixture whose every definition is `use(new C(page))`.
      if (declaration && ts.isBindingElement(declaration)) {
        const value = expression(node);
        if (!value.complete || value.kind !== 'page-object' || !value.instance) return null;
        if (!fixtureConsumersReadOnly((declaration.propertyName || declaration.name).text)) return 'unproven';
        const { pageObject, args } = value.instance;
        return { info: pageObject, argument: index => args[index] && ['page', 'locator', 'context'].includes(args[index]) ?
          result(args[index]) : result('unknown', ['page object argument is not proven']) };
      }
      if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer) return null;
      const initial = unwrap(declaration.initializer);
      if (!ts.isNewExpression(initial)) return null;
      if (!(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true }) ||
          !readsOnlyMembers(symbol, declaration.name, true)) return 'unproven';
      return instanceOf(initial, depth + 1);
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      const owner = instanceOf(node.expression, depth + 1);
      if (!owner || owner === 'unproven') return owner;
      const summary = scope.member(owner.info, node.name.text);
      if (!summary?.chain?.instance) return null;
      const { instance, args } = summary.chain;
      return { info: instance, argument: index => args[index] ? applyChain(owner, args[index]) :
        result('unknown', ['page object argument is not proven']) };
    }
    return null;
  }
  // The kind of a summary chain for one owner's arguments. A chain on a
  // value only declared Page or Locator stays type-only.
  function applyChain(owner, chain) {
    const base = owner.argument(chain.root.parameter);
    if (!base.complete) return base;
    let kind = base.kind;
    for (const step of chain.steps) {
      if (LOCATORS.has(step) && ['page', 'locator'].includes(kind) || REFINEMENTS.has(step) && kind === 'locator') kind = 'locator';
      else if (LOCATORS.has(step) && ['page-type', 'locator-type'].includes(kind) || REFINEMENTS.has(step) && kind === 'locator-type') kind = 'locator-type';
      else return result('unknown', ['summary chain does not apply to the argument']);
    }
    return result(kind);
  }
  // The extension a fixture definition belongs to: the callback (or the
  // first element of its `[fn, options]` tuple, or a method) is the value of
  // a literal-keyed property of the only argument of a non-optional
  // `<base>.extend({...})` call. Anything else is null.
  function fixtureDefinition(callback) {
    if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback) || ts.isMethodDeclaration(callback))) return null;
    let entry = callback;
    if (!ts.isMethodDeclaration(callback)) {
      let value = callback;
      if (ts.isArrayLiteralExpression(callback.parent) && callback.parent.elements[0] === callback) value = callback.parent;
      entry = value.parent;
      if (!ts.isPropertyAssignment(entry) || entry.initializer !== value) return null;
    }
    if (!entry.name || !(ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name))) return null;
    const object = entry.parent;
    if (!ts.isObjectLiteralExpression(object)) return null;
    const call = object.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 || call.arguments[0] !== object) return null;
    const access = member(call.expression);
    if (!access || access.name !== 'extend' || call.expression.questionDotToken) return null;
    return { name: entry.name.text, base: access.object, call };
  }
  // ---- `this` inside a class body ----
  // The class whose instance `this` is: the nearest non-arrow function is a
  // non-static method or accessor of a class declaration. A constructor or
  // field initializer (members may be unassigned), a static member, a class
  // expression or a computed member name is 'unproven'; a plain function or
  // module-level `this` is null (unchanged).
  function thisClass(node) {
    for (let item = node, parent = node.parent; parent; item = parent, parent = parent.parent) {
      if (ts.isComputedPropertyName(parent) || ts.isDecorator(parent)) return 'unproven';
      if (ts.isArrowFunction(parent)) continue;
      const owner = parent.parent;
      if (ts.isPropertyDeclaration(parent) && parent.initializer === item ||
          (ts.isMethodDeclaration(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) ||
            ts.isConstructorDeclaration(parent)) && parent.body === item) {
        if (!owner || !ts.isClassLike(owner)) return null; // an object literal method
        if (parent.modifiers?.some(entry => entry.kind === ts.SyntaxKind.StaticKeyword) || !ts.isClassDeclaration(owner)) return 'unproven';
        // During construction a member may not be assigned yet.
        if (ts.isConstructorDeclaration(parent) || ts.isPropertyDeclaration(parent)) return 'unproven';
        return owner;
      }
      if (ts.isClassStaticBlockDeclaration(parent)) return 'unproven';
      if (ts.isFunctionLike(parent) || ts.isClassLike(parent) || ts.isSourceFile(parent)) return null;
    }
    return null;
  }
  // A closed class: a non-exported declaration of this ES module that no
  // other class extends and whose every reference is `new C(...)` (or a
  // type). Each instance is used only as `new C(...).m()`, discarded, or held
  // by an unwritten const read only as `x.<member>`, never rebound through
  // `.call`/`.apply`/`.bind`. Nothing outside this file can reach the class
  // or an instance, so every `this` is one of these constructions and no
  // other code writes its members. Returns the `new` sites, or null.
  const closedClasses = new Map();
  function closedClass(klass) {
    if (closedClasses.has(klass)) return closedClasses.get(klass);
    let sites = [];
    const symbol = klass.name && checker.getSymbolAtLocation(klass.name);
    if (!symbol || symbol.declarations?.length !== 1 || !ts.isExternalModule(source) ||
        klass.modifiers?.some(item => [ts.SyntaxKind.ExportKeyword, ts.SyntaxKind.DefaultKeyword, ts.SyntaxKind.DeclareKeyword].includes(item.kind)) ||
        isWritten(source, checker, symbol, { properties: true })) sites = null;
    const rebinding = access => {
      const parent = access.parent;
      return ts.isPropertyAccessExpression(parent) && parent.expression === access && ['call', 'apply', 'bind'].includes(parent.name.text);
    };
    // A method read as a value (`const f = p.m`, `[o].forEach(p.m)`) can be
    // called with any receiver later, so a member access naming a method
    // must be the callee of its own call. A computed method name could be
    // any member, so then every member access must be a callee.
    let computedMethod = false;
    const methods = new Set();
    for (const entry of klass.members) {
      if (!ts.isMethodDeclaration(entry) || entry.modifiers?.some(item => item.kind === ts.SyntaxKind.StaticKeyword)) continue;
      if (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name) || ts.isPrivateIdentifier(entry.name)) methods.add(entry.name.text);
      else computedMethod = true;
    }
    const calledAccess = access => {
      let item = access;
      while (ts.isParenthesizedExpression(item.parent) || ts.isNonNullExpression(item.parent)) item = item.parent;
      return ts.isCallExpression(item.parent) && item.parent.expression === item;
    };
    const extracted = access => !calledAccess(access) &&
      (computedMethod || ts.isElementAccessExpression(access) || methods.has(access.name.text));
    const instanceUse = site => {
      let item = site;
      while (ts.isParenthesizedExpression(item.parent) || ts.isAsExpression(item.parent) || ts.isNonNullExpression(item.parent) ||
          ts.isSatisfiesExpression(item.parent)) item = item.parent;
      const parent = item.parent;
      if (ts.isExpressionStatement(parent)) return true;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === item && !parent.questionDotToken)
        return ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
      if (!ts.isVariableDeclaration(parent) || parent.initializer !== item || !ts.isIdentifier(parent.name) ||
          !(parent.parent.flags & ts.NodeFlags.Const)) return false;
      const binding = checker.getSymbolAtLocation(parent.name);
      if (!binding || isWritten(source, checker, binding, { properties: true }) || !readsOnlyMembers(binding, parent.name)) return false;
      let fixed = true;
      walkLocal(source, binding, parent.name, use => {
        if (fixed && ts.isIdentifier(use) && use !== parent.name && checker.getSymbolAtLocation(use) === binding &&
            (rebinding(use.parent) || ts.isPropertyAccessExpression(use.parent) && extracted(use.parent))) fixed = false;
      });
      return fixed;
    };
    // The same holds for `this.m` / `this[k]` read as a value inside the class.
    if (sites) walk(klass, item => {
      if (!sites || item.kind !== ts.SyntaxKind.ThisKeyword || thisClass(item) !== klass) return;
      let access = item;
      while (ts.isParenthesizedExpression(access.parent) || ts.isNonNullExpression(access.parent)) access = access.parent;
      const parent = access.parent;
      if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === access &&
          (ts.isElementAccessExpression(parent) ? !calledAccess(parent) : extracted(parent))) sites = null;
    });
    if (sites) walk(source, item => {
      if (!sites || !ts.isIdentifier(item) || item === klass.name || checker.getSymbolAtLocation(item) !== symbol) return;
      const parent = item.parent;
      if (ts.isNewExpression(parent) && parent.expression === item) { if (instanceUse(parent)) sites.push(parent); else sites = null; }
      else if (!ts.isTypeReferenceNode(parent) && !ts.isTypeQueryNode(parent) &&
          !(ts.isBinaryExpression(parent) && parent.right === item && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword)) sites = null;
    });
    closedClasses.set(klass, sites);
    return sites;
  }
  // The constructor parameter at `index` that `new C(...)` binds: the
  // class's own constructor, or a same-file base's when it has none.
  function constructorParameter(klass, index, depth = 0) {
    if (depth > 8) return null;
    const constructor = klass.members.find(item => ts.isConstructorDeclaration(item) && item.body);
    if (constructor) return constructor.parameters[index] ?? null;
    const heritage = klass.heritageClauses?.find(item => item.token === ts.SyntaxKind.ExtendsKeyword);
    const base = heritage?.types.length === 1 && unwrap(heritage.types[0].expression);
    const declaration = base && ts.isIdentifier(base) && checker.getSymbolAtLocation(base)?.declarations;
    return declaration?.length === 1 && ts.isClassDeclaration(declaration[0]) ? constructorParameter(declaration[0], index, depth + 1) : null;
  }
  // `this` as a page-object owner. A constructor argument has the kind every
  // construction site of a closed class passes, or else the kind its
  // parameter is declared with (type-only); otherwise it is unresolved.
  function thisInstance(node) {
    // Code inside a closed class that is never constructed never runs (no
    // instance exists), so its `this` reads decide nothing: unchanged.
    let outer = node.parent;
    while (outer && !ts.isClassLike(outer)) outer = outer.parent;
    if (outer && ts.isClassDeclaration(outer) && closedClass(outer)?.length === 0) return null;
    const klass = thisClass(node);
    if (!klass) return null;
    if (klass === 'unproven' || typeof scope.classOf !== 'function') return 'unproven';
    const info = scope.classOf(filename, klass);
    if (!info) return 'unproven';
    const sites = closedClass(klass);
    return { info, self: true, closed: Boolean(sites), argument: index => {
      if (sites?.length) {
        let kind = null;
        for (const site of sites) {
          const args = site.arguments ?? [];
          if (index >= args.length || args.slice(0, index + 1).some(ts.isSpreadElement)) { kind = null; break; }
          const value = expression(args[index]);
          if (!value.complete || !['page', 'locator'].includes(value.kind) || kind && kind !== value.kind) { kind = null; break; }
          kind = value.kind;
        }
        if (kind) return result(kind);
      }
      const parameter = constructorParameter(klass, index);
      const declared = parameter && !parameter.dotDotDotToken && annotation(parameter.type);
      return declared ? result(declared) : result('unknown', [UNPROVEN_MEMBER_OF]);
    } };
  }
  function chainsKind(owner, chains) {
    let kind = null;
    for (const chain of chains) {
      const value = applyChain(owner, chain);
      if (!value.complete) return value;
      if (kind && kind !== value.kind) return result('unknown', ['summary returns differ in kind']);
      kind = value.kind;
    }
    return kind ? result(kind) : null;
  }
  // Only a proven member changes the verdict; any other member keeps the
  // existing result below, including the bounded POM review candidates.
  function pageObjectMember(node) {
    const owner = instanceOf(node.expression) ?? factoryInstance(node.expression);
    if (!owner || owner === 'unproven') return null;
    const summary = scope.member(owner.info, node.name.text);
    if (!summary) return null;
    // A method read as a value, or a nested page object, is neither. Inside
    // an open class body a subclass could redeclare it.
    if (summary.kind === 'call' || summary.chain.instance) return owner.self && !owner.closed ? result('unknown', [UNPROVEN_MEMBER_OF]) : result('none');
    return applyChain(owner, summary.chain);
  }
  // A member read on a proven page object that runs no user code: stored
  // fields and single-return quiet getters, through nested page objects,
  // from a const bound to a quietly constructed instance.
  function quietPageObjectRead(node, depth = 0) {
    node = unwrap(node);
    if (depth > 8 || !ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
    const owner = instanceOf(node.expression);
    if (!owner || owner === 'unproven') return false;
    const summary = scope.member(owner.info, node.name.text);
    if (summary?.kind !== 'value' || summary.quietRead === false) return false;
    const object = unwrap(node.expression);
    return ts.isIdentifier(object) || quietPageObjectRead(object, depth + 1);
  }
  // `new C(...)` of a proven class whose construction runs no user effect.
  function quietConstruction(node) {
    node = unwrap(node);
    if (!ts.isNewExpression(node) || typeof scope?.constructed !== 'function') return false;
    const info = scope.constructed(filename, node);
    return Boolean(info && scope.quietConstruction(info));
  }
  // A local synchronous factory may forward its parameters into a new
  // instance. Keep the argument mapping at the call site: two calls to
  // the same factory need not receive the same kind of object.
  function factoryInstance(node) {
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
      if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
          !decl.initializer || !(decl.parent.flags & ts.NodeFlags.Const)) return null;
      node = unwrap(decl.initializer);
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) ||
          isWritten(source, checker, symbol, { properties: true }) || !readsOnlyMembers(symbol, decl.name, true)) return null;
    }
    if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isIdentifier(node.expression) ||
        node.arguments.some(arg => !ts.isIdentifier(arg) && !ts.isStringLiteral(arg) && !ts.isNumericLiteral(arg)) ||
        hasDynamicLexicalScope()) return null;
    const binding = checker.getSymbolAtLocation(node.expression);
    const decl = binding?.declarations?.length === 1 && binding.declarations[0];
    if (!decl) return null;
    const fn = ts.isVariableDeclaration(decl) && decl.parent.flags & ts.NodeFlags.Const &&
      decl.initializer ? unwrap(decl.initializer) : decl;
    if (!(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
        !fn.body || fn.asteriskToken || fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
        fn.parameters.some(param => !ts.isIdentifier(param.name) || param.name.text === 'this' ||
          param.initializer || param.dotDotDotToken)) return null;
    let value = fn.body;
    if (ts.isBlock(value)) {
      const only = value.statements.length === 1 && value.statements[0];
      if (!only || !ts.isReturnStatement(only) || !only.expression) return null;
      value = only.expression;
    }
    const created = unwrap(value);
    if (!ts.isNewExpression(created) || !created.arguments || !ts.isIdentifier(created.expression) ||
        isWritten(source, checker, binding, { properties: true }) || typeof scope?.constructed !== 'function') return null;
    const info = scope.constructed(filename, created);
    if (!info) return null;
    const inputs = [];
    for (const arg of created.arguments) {
      if (ts.isIdentifier(arg)) {
        const symbol = checker.getSymbolAtLocation(arg);
        const index = symbol?.declarations?.length === 1 ? fn.parameters.indexOf(symbol.declarations[0]) : -1;
        if (index < 0 || index >= node.arguments.length) return null;
        inputs.push(node.arguments[index]);
      } else {
        if (!plainLiteral(arg)) return null;
        let safe = true;
        walk(arg, part => {
          if (ts.isTemplateExpression(part) || ts.isPrefixUnaryExpression(part) ||
              ts.isPropertyAssignment(part) && part.name.text === '__proto__') safe = false;
        });
        if (!safe) return null;
        inputs.push(null);
      }
    }
    return { info, argument: index => inputs[index] ? expression(inputs[index]) :
      result('unknown', ['factory argument is not proven']) };
  }
  // #17 concerns direct Page actions. A factory-built class with its
  // own method of that name is a wrapper, regardless of its return type.
  // This does not establish that the method is pure or assertion-free.
  function factoryOwnMethod(node, name) {
    const info = factoryInstance(node)?.info;
    const entries = info?.own.get(name);
    return Boolean(info && !info.base && entries?.length === 1 && entries[0].kind === 'method' &&
      !info.writes.has(name) && !info.escaped.has(name));
  }
  function parameterMethod(object, name) {
    if (!ts.isIdentifier(object)) return null;
    const defs = checker.getSymbolAtLocation(object)?.declarations;
    const param = defs?.length === 1 && defs[0];
    if (!param || !ts.isParameter(param) || !methodParameter(param)) return null;
    const index = param.parent.parameters.indexOf(param);
    let kind = null;
    for (const call of helperFunction(param.parent).calls) {
      if (index >= call.arguments.length || call.arguments.some(ts.isSpreadElement)) return null;
      const owner = instanceOf(call.arguments[index]);
      if (!owner || owner === 'unproven' || owner.self) return null;
      const summary = scope.member(owner.info, name);
      const value = summary?.kind === 'call' && chainsKind(owner, summary.chains);
      if (!value?.complete || !['page', 'locator'].includes(value.kind) || kind && kind !== value.kind) return null;
      kind = value.kind;
    }
    return kind ? result(kind) : null;
  }
  function pageObjectCall(node) {
    const callee = unwrap(node.expression);
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return null;
    const owner = instanceOf(callee.expression) ?? factoryInstance(callee.expression);
    if (!owner && !node.arguments.some(ts.isSpreadElement)) return parameterMethod(callee.expression, callee.name.text);
    if (!owner || owner === 'unproven') return null;
    const summary = scope.member(owner.info, callee.name.text);
    return summary?.kind === 'call' ? chainsKind(owner, summary.chains) : null;
  }
  // A call of a pinned function whose every return is a Locator chain on
  // one of its parameters: proven from the call-site arguments alone.
  function summaryReturn(node, awaited = false) {
    if (typeof scope?.called !== 'function' || !ts.isIdentifier(unwrap(node.expression))) return null;
    const summary = scope.called(filename, node, awaited);
    if (!summary) return null;
    const args = node.arguments;
    return chainsKind({ argument: index => index < args.length && !args.slice(0, index + 1).some(ts.isSpreadElement) ?
      expression(args[index]) : result('unknown', ['helper argument is not proven']) }, summary.chains);
  }
  // A member read that module provenance calls `none` is neither a Page
  // nor a Locator only when its object is proven not to hold one. An
  // unresolved object (an awaited helper result, say) keeps the read
  // unresolved, and so does a member of a page-object instance unless that
  // member is proven (above) or is plain data or a method.
  function memberRead(node) {
    const access = member(node);
    if (!access) return null;
    const owner = expression(access.object);
    if (!owner.complete) return owner;
    if (owner.kind !== 'none') return null;
    // `this.x` inside a class body: plain data only in a closed class, where
    // no subclass or outside write can replace the member.
    const instance = instanceOf(access.object);
    if (instance === 'unproven') return literalConstruction(access.object, access.name) ? null :
      result('unknown', [UNPROVEN_INSTANCE]);
    if (instance && (access.name === null || instance.self && !instance.closed || !scope.dataMember(instance.info, access.name)))
      return result('unknown', [UNPROVEN_MEMBER_OF]);
    return null;
  }
  // `const o = new F()` (unwritten, read only as `o.<member>`) of a same-file
  // function declaration whose every completion returns an object literal
  // holding `name` as a plain literal, or not at all: the instance is that
  // object.
  function literalConstruction(node, name) {
    node = unwrap(node);
    if (name === null || !ts.isIdentifier(node)) return false;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true }) ||
        !readsOnlyMembers(symbol, declaration.name)) return false;
    const call = declaration.initializer && unwrap(declaration.initializer);
    if (!call || !ts.isNewExpression(call) || !ts.isIdentifier(unwrap(call.expression))) return false;
    const target = checker.getSymbolAtLocation(unwrap(call.expression));
    const fn = target?.declarations?.length === 1 ? target.declarations[0] : null;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || fn.asteriskToken || fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword) || isWritten(source, checker, target, { properties: true })) return false;
    const values = returnExpressions(fn);
    return Boolean(values?.length) && values.every(value => {
      value = unwrap(value);
      if (!ts.isObjectLiteralExpression(value) || !value.properties.every(item => ts.isPropertyAssignment(item) &&
          (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)))) return false;
      const entries = value.properties.filter(item => item.name.text === name);
      return entries.length === 0 || entries.length === 1 && plainLiteral(entries[0].initializer);
    });
  }
  // `rows.forEach(row => ...)` (also map/filter/some/every/find/...) where
  // `rows` is `await <Locator>.all()` or a never-written same-function const
  // bound to it: the callback's first parameter is one of those Locators.
  const ROW_METHODS = new Set(['forEach', 'map', 'filter', 'some', 'every', 'find', 'findLast', 'flatMap']);
  function iteratedRow(declaration) {
    const fn = declaration.parent;
    if (fn.parameters[0] !== declaration || declaration.type || declaration.dotDotDotToken || declaration.initializer ||
        !ts.isIdentifier(declaration.name) || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return null;
    const call = fn.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments[0] !== fn) return null;
    const method = member(call.expression);
    if (!method || !ROW_METHODS.has(method.name) || call.expression.questionDotToken) return null;
    let list = unwrap(method.object);
    if (ts.isIdentifier(list)) {
      const symbol = checker.getSymbolAtLocation(list);
      const binding = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!binding || !ts.isVariableDeclaration(binding) || !binding.initializer || !ts.isIdentifier(binding.name) ||
          !(binding.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true })) return null;
      list = unwrap(binding.initializer);
    }
    const awaited = ts.isAwaitExpression(list) && unwrap(list.expression);
    const all = awaited && ts.isCallExpression(awaited) && !awaited.questionDotToken && !awaited.arguments.length && member(awaited.expression);
    if (all?.name !== 'all' || awaited.expression.questionDotToken) return null;
    const owner = expression(all.object);
    if (!owner.complete) return owner;
    return owner.kind === 'locator' ? result('locator') : owner.kind === 'locator-type' ? result('locator-type') : null;
  }
  // A lexical let can preserve its initializer's receiver identity only after
  // that statement has executed in this block. Closure execution and var
  // hoisting need control-flow proof that this bounded alias rule does not do.
  let dynamicLexicalScope;
  function hasDynamicLexicalScope() {
    // Direct eval can assign a let without an AST write site; with can replace
    // lexical lookup. Reject this new proof anywhere in such a source file,
    // including shadowed eval calls, instead of interpreting dynamic code.
    if (dynamicLexicalScope === undefined) {
      dynamicLexicalScope = false;
      walk(source, item => {
        const callee = ts.isCallExpression(item) && unwrap(item.expression);
        if (ts.isWithStatement(item) || callee && ts.isIdentifier(callee) && callee.text === 'eval')
          dynamicLexicalScope = true;
      });
    }
    return dynamicLexicalScope;
  }
  function initializedLetAt(declaration, node) {
    if (hasDynamicLexicalScope()) return false;
    const list = declaration.parent, statement = list?.parent;
    if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Let) ||
        !statement || !ts.isVariableStatement(statement) ||
        !(ts.isBlock(statement.parent) || ts.isSourceFile(statement.parent)) ||
        statement.end > node.getStart(source) ||
        ts.getContainingFunction(declaration) !== ts.getContainingFunction(node)) return false;
    // A declaration in an enclosing block dominates a later read in a child
    // block of the same function. Sibling blocks and closures stay unresolved.
    for (let parent = node.parent; parent; parent = parent.parent)
      if (parent === statement.parent) return true;
    return false;
  }
  // A deliberately narrow lifecycle proof: an uninitialized suite-local let
  // receives a Page/Locator in exactly one direct beforeEach or beforeAll of
  // that suite, at a top-level statement preceded only by plain declarations
  // and expression statements. Tests and hooks of that suite and its nested
  // suites (and test.step callbacks inside them) may read it after the hook
  // runs, as a call receiver, a property-read chain, an expect() subject or
  // a helper argument there. Other writes, property mutation, conditional
  // setup, reads outside those callbacks and cross-suite assumptions stay
  // unresolved. A fixture alias additionally
  // forbids other uses of that fixture; a fresh `newPage()` is no alias.
  const SETUP_HOOKS = new Set(['beforeEach', 'beforeAll']);
  const READ_HOOKS = { beforeEach: new Set(['beforeEach', 'afterEach']), beforeAll: new Set(['beforeAll', 'beforeEach', 'afterEach', 'afterAll']) };
  // Test-scoped hints are deliberately separate from runtime proof.
  // The declaration may live above the hook's suite. Only a test below
  // that hook may use the annotation, never a sibling suite or a hook.
  // This evidence nominates an absence assertion only. Never use it to
  // prove runtime Page identity or a nonempty iteration.
  // Follow one positional result only to the next statement. No aliases,
  // optional calls, callback captures, or other consumers of the binding.
  function immediatePositionClick(position) {
    const decl = position.parent;
    if (!ts.isVariableDeclaration(decl) || decl.initializer !== position ||
        singleVariable(decl.name) !== decl || !(decl.parent.flags & ts.NodeFlags.Const)) return null;
    const line = decl.parent.parent, block = line.parent;
    if (!ts.isBlock(block)) return null;
    const next = block.statements[block.statements.indexOf(line) + 1];
    if (!next || !ts.isExpressionStatement(next) || !ts.isAwaitExpression(next.expression)) return null;
    const call = next.expression.expression;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments || call.arguments.length ||
        !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken ||
        call.expression.name.text !== 'click' || !ts.isIdentifier(call.expression.expression)) return null;
    const target = call.expression.expression;
    const symbol = checker.getSymbolAtLocation(decl.name);
    if (!symbol || checker.getSymbolAtLocation(target) !== symbol) return null;
    let safe = true;
    walkLocal(source, symbol, decl.name, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === target || ref === decl.name) return;
      const key = ts.isShorthandPropertyAssignment(ref.parent) ?
        checker.getShorthandAssignmentValueSymbol(ref.parent) : checker.getSymbolAtLocation(ref);
      if (key === symbol) safe = false;
    });
    return safe ? call : null;
  }
  // Follow the stored field through a literal text filter and one
  // positional call. Reject aliases and all indirect consumers.
  function storedSelection(field) {
    function callOn(value, methods) {
      const member = value.parent, call = member.parent;
      return ts.isPropertyAccessExpression(member) && member.expression === value &&
        !member.questionDotToken && methods.includes(member.name.text) &&
        ts.isCallExpression(call) && call.expression === member && !call.questionDotToken &&
        !call.typeArguments ? call : null;
    }
    const filter = callOn(field, ['filter']);
    if (filter) {
      const options = filter.arguments[0];
      if (filter.arguments.length !== 1 || !ts.isObjectLiteralExpression(options) ||
          options.properties.length !== 1) return null;
      const entry = options.properties[0];
      if (!ts.isPropertyAssignment(entry) || !ts.isIdentifier(entry.name) ||
          entry.name.text !== 'hasText' || !ts.isStringLiteral(entry.initializer)) return null;
    }
    const position = callOn(filter ?? field, ['first', 'last', 'nth']);
    if (!position || (position.expression.name.text === 'nth' ?
        position.arguments.length !== 1 || !ts.isNumericLiteral(position.arguments[0]) :
        position.arguments.length !== 0)) return null;
    const click = callOn(position, ['click']);
    const observe = !click && locatorAssertion(position) && officialExport(position.parent.expression, 'expect') &&
      callOn(position.parent, ['toBeVisible']);
    const end = click || observe;
    if (!end || end.arguments.length || !ts.isAwaitExpression(end.parent) ||
        !ts.isExpressionStatement(end.parent.parent)) return null;
    return { position, end, visible: !filter && Boolean(observe) };
  }
  // A pinned Locator-producing method is enough to review an explicit
  // positional choice, not to establish runtime identity or absence.
  function hookObjectPositionHint(query, position) {
    const field = ts.isPropertyAccessExpression(query) ? query :
      ts.isCallExpression(query) && ts.isPropertyAccessExpression(query.expression) &&
      query.expression.name.text === 'filter' && query.expression.expression;
    if (field && ts.isPropertyAccessExpression(field)) {
      const selected = storedSelection(field);
      return selected?.position === position && hookObjectQuery(field, position, selected.end, true);
    }
    if (!ts.isCallExpression(query) || query.questionDotToken || query.typeArguments ||
        query.arguments.some(arg => !ts.isStringLiteral(arg) && !ts.isIdentifier(arg)) ||
        !ts.isPropertyAccessExpression(position.expression) || position.expression.expression !== query ||
        position.expression.questionDotToken || position.questionDotToken || position.typeArguments ||
        (position.expression.name.text === 'nth' ?
          position.arguments.length !== 1 || !ts.isNumericLiteral(position.arguments[0]) :
          !['first', 'last'].includes(position.expression.name.text) || position.arguments.length)) return false;
    if (ts.isVariableDeclaration(position.parent)) {
      const click = immediatePositionClick(position);
      return Boolean(click && hookObjectQuery(query.expression, position, click));
    }
    if (!locatorAssertion(position)) return false;
    const access = position.parent.parent;
    const op = access.name.text === 'not' ? access.parent : access;
    return op.name.text === 'toBeVisible' && hookObjectQuery(query.expression, position, op.parent);
  }
  // A shared page object is never a runtime Locator proof. Disappearance
  // also requires an earlier positive observation of the same field.
  function hookObjectQuery(subject, checked, matcher, stored = false) {
    const positional = checked !== subject;
    const click = positional && (ts.isVariableDeclaration(checked.parent) ||
      stored && ts.isPropertyAccessExpression(checked.parent) && checked.parent.name.text === 'click');
    const count = !positional && ts.isPropertyAccessExpression(matcher.expression) &&
      matcher.expression.name.text === 'toHaveCount' &&
      matcher.arguments.length === 1 && ts.isNumericLiteral(matcher.arguments[0]) && matcher.arguments[0].text === '0';
    if (!ts.isPropertyAccessExpression(subject) || subject.questionDotToken ||
        !ts.isIdentifier(subject.expression) || touchesPrototype(source) ||
        !ts.isAwaitExpression(matcher.parent) || !ts.isExpressionStatement(matcher.parent.parent) ||
        (!count && matcher.arguments.length) || !click && (!locatorAssertion(checked) ||
          !officialExport(checked.parent.expression, 'expect'))) return false;
    const fn = ts.getContainingFunction(subject);
    if (!fn || fn.body !== matcher.parent.parent.parent || !ts.isCallExpression(fn.parent)) return false;
    // Only a literal skipped definition has a test body. Its query is a
    // review candidate, never evidence that a hook or assertion executed.
    function skippedDefinition(access) {
      if (!ts.isPropertyAccessExpression(access) || access.questionDotToken || access.name.text !== 'skip') return false;
      const call = access.parent;
      return ts.isCallExpression(call) && call.expression === access && !call.questionDotToken &&
        !call.typeArguments && call.arguments.length === 2 && ts.isStringLiteral(call.arguments[0]) &&
        (ts.isArrowFunction(call.arguments[1]) || ts.isFunctionExpression(call.arguments[1])) &&
        ts.isBlock(call.arguments[1].body) && ts.isExpressionStatement(call.parent);
    }
    const targetTest = fn.parent.expression;
    const runnerId = skippedDefinition(targetTest) ? targetTest.expression : targetTest;
    if (!officialExport(runnerId, 'test')) return false;
    const key = checker.getSymbolAtLocation(subject.expression);
    const decl = key?.declarations?.length === 1 && key.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || decl.initializer || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Let) || !decl.type || !ts.isTypeReferenceNode(decl.type) ||
        !ts.isIdentifier(decl.type.typeName)) return false;
    const writes = identifierWrites().filter(site => site.symbol === key);
    const write = writes.length === 1 && writes[0].assignment && writes[0].node;
    if (!write || write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isExpressionStatement(write.parent) || !ts.isNewExpression(write.right) ||
        !ts.isIdentifier(write.right.expression) || write.right.arguments?.length !== 1 ||
        !ts.isIdentifier(write.right.arguments[0]) || decl.end > write.pos ||
        checker.getSymbolAtLocation(decl.type.typeName) !== checker.getSymbolAtLocation(write.right.expression)) return false;
    const info = scope.constructed(filename, write.right);
    if (!info || info.base || info.constructor?.parameters.length !== 1 ||
        !officialType(info.constructor.parameters[0].type, 'Page', info.m.checker, info.file) ||
        !scope.quietConstruction(info)) return false;
    const field = scope.member(info, subject.name.text);
    const chain = positional && !stored ? field?.kind === 'call' && field.chains.length === 1 &&
      field.chains[0].quiet && field.chains[0] :
      field?.kind === 'value' && field.quietRead !== false && field.chain;
    if (!chain || chain.root?.parameter !== 0 || chain.steps.length !== 1 ||
        !LOCATORS.has(chain.steps[0]) || chain.steps[0] === 'frameLocator') return false;
    const page = checker.getSymbolAtLocation(write.right.arguments[0]);
    const slot = page?.declarations?.length === 1 && page.declarations[0];
    if (!slot || !ts.isVariableDeclaration(slot) || !officialType(slot.type, 'Page') || slot.parent.parent.parent !== decl.parent.parent.parent ||
        hookInitializedAt(page, slot, subject, true, false, null, null, write)?.kind !== 'page-type') return false;
    let safe = true, observed = false;
    const ctor = checker.getSymbolAtLocation(write.right.expression);
    const runner = checker.getSymbolAtLocation(runnerId);
    const assertion = click ? null : checker.getSymbolAtLocation(checked.parent.expression);
    walk(source, ref => {
      if (!safe || !ts.isIdentifier(ref)) return;
      const use = ref.parent;
      const symbol = ts.isShorthandPropertyAssignment(use)
        ? checker.getShorthandAssignmentValueSymbol(use) : checker.getSymbolAtLocation(ref);
      if (ts.isImportSpecifier(use)) return;
      if (symbol === ctor && ref !== write.right.expression && ref !== decl.type.typeName) safe = false;
      if (symbol !== runner && symbol !== assertion) return;
      if (ts.isCallExpression(use) && use.expression === ref && !use.questionDotToken) return;
      // An asymmetric matcher constructs a value without exporting expect.
      if (assertion && symbol === assertion && ts.isPropertyAccessExpression(use) &&
          use.expression === ref && !use.questionDotToken && use.name.text === 'any' &&
          ts.isCallExpression(use.parent) && use.parent.expression === use &&
          !use.parent.questionDotToken && !use.parent.typeArguments && use.parent.arguments.length === 1 &&
          pureGlobal(use.parent.arguments[0], new Set(['String', 'Number', 'Boolean']))) return;
      if (symbol === runner && skippedDefinition(use) && use.expression === ref) return;
      if (symbol === runner && ts.isPropertyAccessExpression(use) && use.expression === ref &&
          !use.questionDotToken && use.name.text === 'setTimeout' && ts.isCallExpression(use.parent) &&
          use.parent.expression === use && !use.parent.questionDotToken && !use.parent.typeArguments &&
          use.parent.arguments.length === 1 && ts.isNumericLiteral(use.parent.arguments[0]) &&
          ts.isExpressionStatement(use.parent.parent)) return;
      if (symbol !== runner || !ts.isPropertyAccessExpression(use) || use.expression !== ref ||
          use.questionDotToken || !['describe','beforeAll','afterAll','beforeEach','afterEach','info'].includes(use.name.text)) {
        safe = false; return;
      }
      const target = use.name.text === 'describe' && ts.isPropertyAccessExpression(use.parent) &&
        !use.parent.questionDotToken && use.parent.name.text === 'configure' ? use.parent : use;
      if (!ts.isCallExpression(target.parent) || target.parent.expression !== target || target.parent.questionDotToken)
        safe = false;
    });
    walkLocal(source, key, decl.name, ref => {
      if (!safe || ref === decl.name || ref === write.left || !ts.isIdentifier(ref)) return;
      const access = ref.parent;
      if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === key)
        safe = false;
      if (checker.getSymbolAtLocation(ref) !== key) return;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken) {
        safe = false; return;
      }
      const use = access.parent;
      if ((stored || count) && access.name.text === subject.name.text) {
        const selected = storedSelection(access);
        if (selected) {
          if (selected.visible && selected.end.parent.parent.parent === fn.body &&
              selected.end.end < subject.pos) observed = true;
          return;
        }
        if (!locatorAssertion(access) || !officialExport(use.expression, 'expect')) safe = false;
        return;
      }
      if (positional && access.name.text === subject.name.text) {
        if (!ts.isCallExpression(use) || use.expression !== access || use.questionDotToken) safe = false;
        return;
      }
      if (access.name.text !== subject.name.text) {
        if ((stored || count) && ts.isPropertyAccessExpression(use) && use.expression === access &&
            !use.questionDotToken && ['click', 'inputValue'].includes(use.name.text) &&
            ts.isCallExpression(use.parent) && use.parent.expression === use &&
            !use.parent.questionDotToken && !use.parent.arguments.length && ts.isAwaitExpression(use.parent.parent)) return;
        if (positional && ts.isPropertyAccessExpression(use) && use.expression === access &&
            !use.questionDotToken && ['click', 'waitFor'].includes(use.name.text) &&
            ts.isCallExpression(use.parent) && use.parent.expression === use && !use.parent.questionDotToken) return;
        if (ts.isCallExpression(use) && use.expression === access && !use.questionDotToken) return;
        if (ts.isPropertyAccessExpression(use) && use.expression === access && use.name.text === 'fill' &&
            ts.isCallExpression(use.parent) && use.parent.expression === use) return;
        if (ts.isCallExpression(use) && use.arguments[0] === access && officialExport(use.expression, 'expect')) return;
        safe = false; return;
      }
      if (!locatorAssertion(access) || !officialExport(use.expression, 'expect')) { safe = false; return; }
      const op = use.parent;
      // Only a positive observation of this exact field in the same
      // straight-line test body can witness a later absence candidate.
      // Options may invert visibility, so require the zero-argument form.
      const visible = op.name.text === 'toBeVisible' && !op.parent.arguments.length;
      const text = op.name.text === 'toContainText' && op.parent.arguments.length === 1 &&
        ts.isStringLiteral(op.parent.arguments[0]) && op.parent.arguments[0].text;
      if (!visible && !text) return;
      const awaited = op.parent.parent;
      if (ts.isAwaitExpression(awaited) && ts.isExpressionStatement(awaited.parent) &&
          awaited.parent.parent === fn.body && awaited.end < subject.pos) observed = true;
    });
    return safe && (positional || observed);
  }
  function hookAbsenceHint(subject, matcher) {
    if (!ts.isCallExpression(subject) || !locatorAssertion(subject) || touchesPrototype(source) ||
        !ts.isAwaitExpression(matcher.parent) || !ts.isExpressionStatement(matcher.parent.parent)) return false;
    const check = subject.parent.expression;
    const registration = ts.getContainingFunction(subject)?.parent;
    if (!officialExport(check, 'expect') || !registration || !ts.isCallExpression(registration) ||
        !officialExport(registration.expression, 'test')) return false;
    const expect = checker.getSymbolAtLocation(check), runner = checker.getSymbolAtLocation(registration.expression);
    let isolated = true;
    walk(source, id => {
      if (!isolated) return;
      if (ts.isNamespaceImport(id) || ts.isImportEqualsDeclaration(id)) isolated = false;
      if (!ts.isIdentifier(id)) return;
      const parent = id.parent;
      const symbol = ts.isShorthandPropertyAssignment(parent) ?
        checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(id);
      if (ts.isImportSpecifier(parent)) {
        if (id === parent.name && ['test', 'expect'].includes((parent.propertyName ?? id).text) &&
            symbol !== expect && symbol !== runner) isolated = false;
        return;
      }
      if (symbol !== runner && symbol !== expect) return;
      const target = symbol === runner && ts.isPropertyAccessExpression(parent) &&
        parent.expression === id && !parent.questionDotToken &&
        ['describe', 'beforeEach', 'afterEach'].includes(parent.name.text) ? parent : id;
      if (!ts.isCallExpression(target.parent) || target.parent.expression !== target || target.parent.questionDotToken)
        isolated = false;
    });
    if (!isolated) return false;
    return positionalLocatorHint(subject, root => {
      if (!ts.isIdentifier(root)) return null;
      const symbol = checker.getSymbolAtLocation(root);
      const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
      if (!decl || !ts.isVariableDeclaration(decl) || !officialType(decl.type, 'Page')) return null;
      const hint = hookInitializedAt(symbol, decl, root, true, true, matcher.parent.parent);
      return hint?.kind === 'page-type' ? 'Page' : null;
    });
  }
  function priorPageRead(access) {
    if (access.questionDotToken) return false;
    if (access.name.text === 'keyboard') {
      const method = access.parent;
      if (!ts.isPropertyAccessExpression(method) || method.expression !== access ||
          method.questionDotToken || method.name.text !== 'press') return false;
      access = method;
    } else if (!['click', 'evaluate'].includes(access.name.text)) return false;
    const call = access.parent;
    return ts.isCallExpression(call) && call.expression === access && !call.questionDotToken &&
      ts.isAwaitExpression(call.parent);
  }
  // A shared Page slot can switch between the setup page and a page event
  // on its own BrowserContext. Both slots support fixed wait hints. Only
  // the original binding can support a literal role/name review hint.
  // Helpers can still affect either object, so neither proves a runtime Page.
  function pairedPageHint(node, rootOnly = false) {
    if (!ts.isIdentifier(node) || hasDynamicLexicalScope() || touchesPrototype(source)) return false;
    const target = singleVariable(node);
    if (!target || !officialType(target.type, 'Page')) return false;
    const selected = checker.getSymbolAtLocation(node);
    const copies = identifierWrites().filter(w => w.assignment && ts.isIdentifier(w.node.right) &&
      (w.symbol === selected || checker.getSymbolAtLocation(w.node.right) === selected));
    for (const {node: copy} of copies) {
      const line = copy.parent, block = line.parent;
      if (!ts.isExpressionStatement(line) || !ts.isBlock(block) ||
          copy.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      const before = block.statements[block.statements.indexOf(line) - 1];
      if (!before || !ts.isExpressionStatement(before) || !ts.isBinaryExpression(before.expression) ||
          !ts.isAwaitExpression(before.expression.right)) continue;
      const root = singleVariable(copy.right), slot = singleVariable(copy.left);
      if (!root || !slot || root === slot || rootOnly && target !== root || singleVariable(before.expression.left) !== root ||
          !officialType(root.type, 'Page') || !officialType(slot.type, 'Page') ||
          slot.initializer || !(slot.parent.flags & ts.NodeFlags.Let) ||
          slot.parent.parent.parent !== root.parent.parent.parent || slot.end >= before.getStart(source)) continue;
      return hookInitializedAt(checker.getSymbolAtLocation(root.name), root, node, true, false, null,
        { slot, copy, setup: before.expression })?.kind === 'page-type';
    }
    return false;
  }
  // The event promise is consumed exactly once. A rejected event may only
  // yield null, and the selected page must be guarded before assignment.
  function pageEventWrite(write, context) {
    const id = write.right, branch = write.parent.parent, guard = branch.parent;
    const page = singleVariable(id);
    if (!page?.initializer || !(page.parent.flags & ts.NodeFlags.Const) ||
        !ts.isAwaitExpression(page.initializer) || !ts.isBlock(branch) ||
        !ts.isIfStatement(guard) || guard.thenStatement !== branch ||
        singleVariable(guard.expression) !== page || page.parent.parent.parent !== guard.parent ||
        page.end >= guard.getStart(source)) return false;
    const input = page.initializer.expression, pending = singleVariable(input);
    if (!pending?.initializer || !(pending.parent.flags & ts.NodeFlags.Const) ||
        pending.parent.parent.parent !== guard.parent || pending.end >= page.getStart(source)) return false;
    const recover = pending.initializer;
    if (!ts.isCallExpression(recover) || recover.questionDotToken || recover.arguments.length !== 1 ||
        !ts.isPropertyAccessExpression(recover.expression) || recover.expression.questionDotToken ||
        recover.expression.name.text !== 'catch') return false;
    const fallback = recover.arguments[0], event = recover.expression.expression;
    if (!ts.isArrowFunction(fallback) || fallback.parameters.length || fallback.modifiers?.length ||
        fallback.body.kind !== ts.SyntaxKind.NullKeyword || !ts.isCallExpression(event) || event.questionDotToken ||
        !ts.isPropertyAccessExpression(event.expression) || event.expression.questionDotToken ||
        event.expression.name.text !== 'waitForEvent' || !ts.isIdentifier(event.expression.expression) ||
        checker.getSymbolAtLocation(event.expression.expression) !== context ||
        ![1, 2].includes(event.arguments.length) || !ts.isStringLiteral(event.arguments[0]) ||
        event.arguments[0].text !== 'page') return false;
    const options = event.arguments[1];
    if (options) {
      if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false;
      const prop = options.properties[0];
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) ||
          prop.name.text !== 'timeout' || !ts.isNumericLiteral(prop.initializer)) return false;
    }
    let safe = true;
    for (const decl of [pending, page]) {
      const symbol = checker.getSymbolAtLocation(decl.name);
      if (isWritten(source, checker, symbol, { properties: true })) return false;
      walkLocal(source, symbol, decl.name, ref => {
        if (!safe || !ts.isIdentifier(ref) || ref === decl.name) return;
        const parent = ref.parent;
        if (ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === symbol) safe = false;
        if (checker.getSymbolAtLocation(ref) !== symbol) return;
        if (decl === pending) { if (ref !== input) safe = false; return; }
        if (ref === guard.expression || ref === id) return;
        if (!ts.isPropertyAccessExpression(parent) || parent.expression !== ref || parent.questionDotToken ||
            !['url', 'waitForLoadState'].includes(parent.name.text) || !ts.isCallExpression(parent.parent) ||
            parent.parent.expression !== parent || parent.parent.questionDotToken) safe = false;
      });
    }
    return safe;
  }
  function hookPageHint(node, selector = false, position = false) {
    if (!ts.isIdentifier(node)) return false;
    const symbol = checker.getSymbolAtLocation(node);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    return Boolean(decl && ts.isVariableDeclaration(decl) && officialType(decl.type, 'Page') &&
      hookInitializedAt(symbol, decl, node, true, selector, null, null, null, position)?.kind === 'page-type');
  }
  function officialType(type, name, model = checker, file = filename) {
    if (!type || !ts.isTypeReferenceNode(type) || type.typeArguments || !ts.isIdentifier(type.typeName)) return false;
    const defs = model.getSymbolAtLocation(type.typeName)?.declarations;
    const spec = defs?.length === 1 && defs[0];
    if (!spec || !ts.isImportSpecifier(spec) || (spec.propertyName || spec.name).text !== name) return false;
    const statement = spec.parent.parent.parent;
    return ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) &&
      PLAYWRIGHT_TEST_MODULES.has(statement.moduleSpecifier.text) &&
      scope.officialSpecifier?.(file, statement.moduleSpecifier.text);
  }
  // A pinned helper signature can corroborate a type hint only. It says
  // nothing about the runtime implementation of the returned context.
  function typedContextFactory(call) {
    if (!ts.isIdentifier(call.expression) || call.arguments.some(ts.isSpreadElement)) return false;
    const binding = checker.getSymbolAtLocation(call.expression);
    const spec = binding?.declarations?.length === 1 && binding.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly ||
        isWritten(source, checker, binding, { properties: true })) return false;
    const statement = spec.parent.parent.parent;
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return false;
    const helper = scope.importedFunction?.(filename, statement.moduleSpecifier.text, (spec.propertyName || spec.name).text);
    if (!helper || helper.fn.asteriskToken || !helper.fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    const { fn, model, file } = helper, type = fn.type;
    return officialType(fn.parameters[0]?.type, 'Browser', model.checker, file) &&
      type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) &&
      type.typeName.text === 'Promise' && !model.checker.getSymbolAtLocation(type.typeName)?.declarations?.length &&
      type.typeArguments?.length === 1 && officialType(type.typeArguments[0], 'BrowserContext', model.checker, file);
  }
  // A fresh page can be configured before a selector action. Only allow
  // a pinned route registration that never hands the page to the handler.
  function routeSetup(id) {
    const call = id.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression) ||
        call.arguments.length !== 2 || call.arguments[0] !== id || !ts.isStringLiteral(call.arguments[1]) ||
        !ts.isAwaitExpression(call.parent) || !ts.isExpressionStatement(call.parent.parent)) return false;
    const defs = checker.getSymbolAtLocation(call.expression)?.declarations;
    const spec = defs?.length === 1 && defs[0];
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly) return false;
    const path = spec.parent.parent.parent.moduleSpecifier;
    if (!ts.isStringLiteral(path) || !path.text.startsWith('.')) return false;
    if (isWritten(source, checker, checker.getSymbolAtLocation(call.expression), { properties: true })) return false;
    const target = scope.importedFunction?.(filename, path.text, (spec.propertyName ?? spec.name).text);
    if (!target) return false;
    const { fn, model, file } = target;
    if (!ts.isBlock(fn.body) || fn.body.statements.length !== 1 || fn.parameters.length !== 2 ||
        fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) ||
        !officialType(fn.parameters[0].type, 'Page', model.checker, file)) return false;
    const stmt = fn.body.statements[0];
    const route = ts.isExpressionStatement(stmt) && ts.isAwaitExpression(stmt.expression) && stmt.expression.expression;
    if (!route || !ts.isCallExpression(route) || route.questionDotToken || !ts.isPropertyAccessExpression(route.expression) ||
        route.expression.questionDotToken || route.expression.name.text !== 'route' || route.arguments.length !== 2 ||
        !ts.isRegularExpressionLiteral(route.arguments[0]) || !ts.isArrowFunction(route.arguments[1])) return false;
    const page = route.expression.expression;
    if (!ts.isIdentifier(page) || fn.parameters[1].name.text === page.text || page.text !== fn.parameters[0].name.text) return false;
    let safe = true;
    walk(fn.body, n => {
      if (ts.isIdentifier(n) && (n.text === 'eval' || n.text === 'arguments' || n !== page && n.text === page.text)) safe = false;
    });
    return safe;
  }
  // For an absence hint only, follow an awaited pinned helper whose whole
  // body consists of locator creation, actions and direct observations.
  // No return, closure, receiver escape or dynamic dispatch is admitted.
  function locatorSetup(id) {
    const call = id.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression) ||
        call.arguments[0] !== id || !ts.isAwaitExpression(call.parent) ||
        !ts.isExpressionStatement(call.parent.parent) ||
        !call.arguments.slice(1).every(ts.isStringLiteralLike)) return false;
    const binding = checker.getSymbolAtLocation(call.expression);
    if (binding?.declarations?.length !== 1 ||
        isWritten(source, checker, binding, { properties: true })) return false;
    let fn = binding.declarations[0], tree = source, model = checker, file = filename;
    if (ts.isImportSpecifier(fn)) {
      const clause = fn.parent.parent, statement = clause.parent;
      if (fn.isTypeOnly || clause.isTypeOnly || !ts.isImportDeclaration(statement) || statement.attributes ||
          !ts.isStringLiteral(statement.moduleSpecifier)) return false;
      const helper = scope.importedFunction?.(filename, statement.moduleSpecifier.text, (fn.propertyName ?? fn.name).text);
      if (!helper || scope.resolve(filename, statement.moduleSpecifier.text).file !== helper.file) return false;
      ({ fn, file } = helper);
      tree = helper.model.source;
      model = helper.model.checker;
      // No executable top-level setup or additional dependency in the helper.
      if (touchesPrototype(tree) || !tree.statements.every(stmt => stmt === fn ||
          ts.isImportDeclaration(stmt) && !stmt.attributes && ts.isStringLiteral(stmt.moduleSpecifier) &&
          PLAYWRIGHT_TEST_MODULES.has(stmt.moduleSpecifier.text) && scope.officialSpecifier(file, stmt.moduleSpecifier.text)))
        return false;
    }
    if (!ts.isFunctionDeclaration(fn) || fn.parent !== tree || !fn.body || fn.asteriskToken ||
        !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
        fn.parameters.length !== call.arguments.length || !officialType(fn.parameters[0]?.type, 'Page', model, file) ||
        fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || p.modifiers?.length)) return false;
    const symbol = n => ts.isIdentifier(n) && model.getSymbolAtLocation(n);
    const page = symbol(fn.parameters[0].name);
    const inputs = new Set(fn.parameters.slice(1).map(p => symbol(p.name)));
    if (!page || inputs.has(page) || inputs.has(undefined) || inputs.size !== fn.parameters.length - 1) return false;
    const locators = new Set();
    const literal = n => ts.isStringLiteralLike(n) || inputs.has(symbol(n));
    const argumentsFit = (args, count) => args.length === count ||
      args.length === count + 1 && ts.isObjectLiteralExpression(args[count]) &&
      args[count].properties.every(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) &&
        p.name.text !== '__proto__' && (ts.isStringLiteralLike(p.initializer) ||
          ts.isNumericLiteral(p.initializer) || p.initializer.kind === ts.SyntaxKind.TrueKeyword ||
          p.initializer.kind === ts.SyntaxKind.FalseKeyword));
    let acted = false;
    for (const stmt of fn.body.statements) {
      if (ts.isVariableStatement(stmt)) {
        const list = stmt.declarationList;
        if ((list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const || list.declarations.length !== 1) return false;
        const decl = list.declarations[0], name = symbol(decl.name), init = decl.initializer;
        if (!name || name === page || inputs.has(name) || locators.has(name) ||
            !init || !ts.isCallExpression(init) || init.questionDotToken ||
            !ts.isPropertyAccessExpression(init.expression) || init.expression.questionDotToken ||
            symbol(init.expression.expression) !== page || !LOCATORS.has(init.expression.name.text) ||
            init.expression.name.text === 'frameLocator' || !argumentsFit(init.arguments, 1) ||
            !literal(init.arguments[0])) return false;
        locators.add(name);
        continue;
      }
      if (!ts.isExpressionStatement(stmt) || !ts.isAwaitExpression(stmt.expression)) return false;
      const op = stmt.expression.expression;
      if (!ts.isCallExpression(op) || op.questionDotToken || !ts.isPropertyAccessExpression(op.expression) ||
          op.expression.questionDotToken) return false;
      const receiver = op.expression.expression, method = op.expression.name.text;
      if (locators.has(symbol(receiver))) {
        if (!(method === 'click' && argumentsFit(op.arguments, 0) ||
            ['fill', 'press', 'pressSequentially'].includes(method) &&
            argumentsFit(op.arguments, 1) && literal(op.arguments[0]))) return false;
        acted = true;
      } else if (!ts.isCallExpression(receiver) || receiver.questionDotToken ||
          !ts.isIdentifier(receiver.expression) || !officialExport(receiver.expression, 'expect', model, tree, file) ||
          receiver.arguments.length !== 1 || !locators.has(symbol(receiver.arguments[0])) ||
          !['toBeEnabled', 'toBeVisible'].includes(method) || !argumentsFit(op.arguments, 0)) return false;
    }
    return acted;
  }
  function hookInitializedAt(symbol, declaration, node, hintOnly = false, selector = false, absence = null, pair = null, construction = null, position = false) {
    const isolated = construction || position;
    if (hasDynamicLexicalScope() || !declaration || !ts.isVariableDeclaration(declaration) ||
        !ts.isIdentifier(declaration.name) || declaration.initializer ||
        !ts.isVariableDeclarationList(declaration.parent) || !(declaration.parent.flags & ts.NodeFlags.Let) ||
        !ts.isVariableStatement(declaration.parent.parent) ||
        isWritten(source, checker, symbol, { properties: true, propertyOnly: true })) return null;
    const owner = declaration.parent.parent.parent;
    // method: null for test(title, fn), 'describe'/'step' for (title, fn), or a hook name.
    function registration(fn, method) {
      if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !ts.isBlock(fn.body) || fn.asteriskToken) return null;
      const call = fn.parent;
      if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.at(-1) !== fn) return null;
      let callee = unwrap(call.expression);
      // A skipped definition has a source-level body but no execution
      // guarantee. Only inspect it for a type hint, never runtime proof.
      if (hintOnly && (method === null || method === 'describe') && ts.isPropertyAccessExpression(callee) &&
          !callee.questionDotToken && callee.name.text === 'skip') callee = callee.expression;
      const access = member(callee);
      const root = method ? access?.name === method && ts.isPropertyAccessExpression(callee) &&
        !callee.questionDotToken && access.object : callee;
      if (!(root && officialExport(root, 'test')) && !(method && method !== 'step' && testAlias(callee, method))) return null;
      if (method && method !== 'describe' && method !== 'step' ? call.arguments.length !== 1 :
          call.arguments.length !== 2 || !ts.isStringLiteral(unwrap(call.arguments[0]))) return null;
      if (method !== 'step' && !ts.isExpressionStatement(call.parent)) return null;
      return { fn, call, method, owner: call.parent.parent };
    }
    // `const { describe, beforeAll } = test`: an unwritten const binding
    // destructured by its plain name from the official, unwritten test.
    function testAlias(callee, method) {
      if (!ts.isIdentifier(callee)) return false;
      const alias = checker.getSymbolAtLocation(callee);
      const binding = alias?.declarations?.length === 1 ? alias.declarations[0] : null;
      if (!binding || !ts.isBindingElement(binding) || binding.dotDotDotToken || binding.initializer ||
          !ts.isIdentifier(binding.name) || (binding.propertyName ?? binding.name).getText(source) !== method ||
          !ts.isObjectBindingPattern(binding.parent)) return false;
      const variable = binding.parent.parent;
      return ts.isVariableDeclaration(variable) && Boolean(variable.initializer) && ts.isVariableDeclarationList(variable.parent) &&
        Boolean(variable.parent.flags & ts.NodeFlags.Const) && officialExport(variable.initializer, 'test') &&
        !isWritten(source, checker, alias, { properties: true });
    }
    function suiteBlock(block) {
      if (!ts.isBlock(block)) return null;
      const suite = registration(block.parent, 'describe');
      return suite && !suite.fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? suite : null;
    }
    if (!ts.isSourceFile(owner)) {
      const suite = suiteBlock(owner);
      if (!suite || !(ts.isSourceFile(suite.owner) || suiteBlock(suite.owner))) return null;
    }
    // The read's test or hook, through test.step callbacks; then its suite
    // block must be the declaration's block or nested in it through describes.
    function siteOf(read) {
      let fn = ts.getContainingFunction(read);
      for (let depth = 0; fn && depth < 8; depth++) {
        const site = registration(fn, null) ?? [...READ_HOOKS.beforeAll].map(name => registration(fn, name)).find(Boolean);
        if (site) return within(site.owner) ? site : null;
        const step = registration(fn, 'step');
        if (!step) return null;
        fn = ts.getContainingFunction(step.call);
      }
      return null;
    }
    const use = siteOf(node);
    if (!use) return null;
    function within(block, target = owner) {
      for (let depth = 0; block && depth < 16; depth++) {
        if (block === target) return true;
        const suite = suiteBlock(block);
        if (!suite) return false;
        block = suite.owner;
      }
      return false;
    }
    // `({ page } = await setup())`: a plain shorthand target of an object
    // destructuring assignment. Its value comes from a helper this file
    // cannot see, so it proves at most the declared Page/Locator type.
    function destructuring(property) {
      if (!ts.isShorthandPropertyAssignment(property) || property.objectAssignmentInitializer) return null;
      const target = property.parent, parent = target.parent;
      return ts.isObjectLiteralExpression(target) && ts.isBinaryExpression(parent) && parent.left === target &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ? parent : null;
    }
    // Verify every read and write of the second slot before allowing the
    // setup binding's extra uses. Only a direct fallback video read is
    // permitted to retain a local alias in teardown.
    const pairedReads = pair && new Set();
    if (pair) {
      const {slot, copy, setup} = pair;
      const init = registration(ts.getContainingFunction(copy), 'beforeAll') ?? registration(ts.getContainingFunction(copy), 'beforeEach');
      if (!init || init.owner !== owner) return null;
      const other = checker.getSymbolAtLocation(slot.name);
      const create = setup.right.expression;
      if (!ts.isCallExpression(create) || !ts.isPropertyAccessExpression(create.expression) ||
          !ts.isIdentifier(create.expression.expression) || isWritten(source, checker, other,
            {properties: true, propertyOnly: true})) return null;
      const context = checker.getSymbolAtLocation(create.expression.expression);
      const isRoot = ref => ts.isIdentifier(ref) && checker.getSymbolAtLocation(ref) === symbol;
      let valid = true;
      walkLocal(source, other, slot.name, ref => {
        if (!valid || ref === slot.name || !ts.isIdentifier(ref)) return;
        const parent = ref.parent;
        if (ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === other)
          valid = false;
        if (checker.getSymbolAtLocation(ref) !== other) return;
        const site = siteOf(ref);
        if (parent === copy && ref === copy.left) { pairedReads.add(copy.right); return; }
        if (!site || ts.getContainingFunction(ref) !== site.fn) { valid = false; return; }
        if (ts.isBinaryExpression(parent) && parent.left === ref && parent.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
            isRoot(parent.right) && site.method === 'afterEach' && ts.isVariableDeclaration(parent.parent)) {
          const alias = parent.parent;
          if (!ts.isIdentifier(alias.name) || !(alias.parent.flags & ts.NodeFlags.Const)) { valid = false; return; }
          const key = checker.getSymbolAtLocation(alias.name);
          walkLocal(source, key, alias.name, use => {
            if (!ts.isIdentifier(use) || use === alias.name) return;
            const access = use.parent;
            if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === key) valid = false;
            if (checker.getSymbolAtLocation(use) !== key) return;
            if (!ts.isPropertyAccessExpression(access) || access.expression !== use || access.name.text !== 'video' ||
                !ts.isCallExpression(access.parent) || access.parent.expression !== access || access.parent.arguments.length) valid = false;
          });
          pairedReads.add(parent.right);
          return;
        }
        if (site.method !== null || !within(site.owner, init.owner)) { valid = false; return; }
        if (ts.isBinaryExpression(parent) && parent.left === ref &&
            parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isExpressionStatement(parent.parent)) {
          if (isRoot(parent.right)) pairedReads.add(parent.right);
          else if (!pageEventWrite(parent, context)) valid = false;
          return;
        }
        if (ts.isNewExpression(parent) && parent.arguments?.length === 1 && parent.arguments[0] === ref) return;
        if (!ts.isPropertyAccessExpression(parent) || parent.expression !== ref || parent.questionDotToken ||
            !['getByRole', 'waitForTimeout'].includes(parent.name.text) ||
            !ts.isCallExpression(parent.parent) || parent.parent.expression !== parent || parent.parent.questionDotToken) valid = false;
      });
      if (!valid || !pairedReads.has(copy.right)) return null;
    }
    let assignment = null, destructured = false, safe = true;
    walkLocal(source, symbol, declaration.name, item => {
      if (pair && pairedReads.has(item)) return;
      if (!safe || !ts.isIdentifier(item) || item === declaration.name) return;
      if (checker.getSymbolAtLocation(item) !== symbol &&
          !(ts.isShorthandPropertyAssignment(item.parent) && checker.getShorthandAssignmentValueSymbol(item.parent) === symbol)) return;
      const parent = item.parent;
      if (ts.isBinaryExpression(parent) && parent.left === item && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (assignment) safe = false;
        assignment = parent;
      } else if (destructuring(parent)) {
        if (assignment) safe = false;
        assignment = destructuring(parent);
        destructured = true;
      } else if (ts.isPropertyAccessExpression(parent) && parent.expression === item) {
        if (selector && item !== node) {
          const site = siteOf(item);
          // Earlier calls may return the page itself (e.g. EventEmitter.on).
          // A fresh per-test binding rules out effects from sibling tests.
          if (!site || site.method !== null || site.fn === use.fn && (ts.getContainingFunction(item) !== use.fn ||
              item.pos < node.pos && !LOCATORS.has(parent.name.text) && parent.name.text !== 'goto' &&
              !(absence && priorPageRead(parent)))) safe = false;
        }
        // A method call on the value or on a property-read chain of it
        // (`page.keyboard.press()`); property writes were rejected above.
        let top = parent;
        while (ts.isPropertyAccessExpression(top.parent) && top.parent.expression === top) top = top.parent;
        for (let link = top; link !== item; link = link.expression)
          if (/^(?:__\w*|constructor|prototype)$/.test(link.name.text)) safe = false;
        // A teardown may pass the request context to a cleanup helper.
        // This does not prove the shared object's runtime identity.
        if (hintOnly && top === parent && !top.questionDotToken && top.name.text === 'request' &&
            ts.isCallExpression(top.parent) && top.parent.arguments.includes(top) &&
            siteOf(item)?.method === 'afterAll') return;
        if (!ts.isCallExpression(top.parent) || top.parent.expression !== top) safe = false;
      } else if (ts.isCallExpression(parent) && parent.arguments.length === 1 && parent.arguments[0] === item && !parent.questionDotToken &&
          ts.isIdentifier(unwrap(parent.expression)) && officialExport(parent.expression, 'expect')) {
        // An expect() subject reads the value.
      } else if (siteOf(item) && (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(item) ||
          siteOf(item) && (ts.isShorthandPropertyAssignment(parent) || ts.isPropertyAssignment(parent) && parent.initializer === item) &&
            ts.isObjectLiteralExpression(parent.parent) && (ts.isCallExpression(parent.parent.parent) || ts.isNewExpression(parent.parent.parent)) &&
            parent.parent.parent.arguments?.includes(parent.parent)) {
        if (selector) {
          const site = siteOf(item);
          if (site.method !== null || site.fn === use.fn &&
              (ts.getContainingFunction(item) !== use.fn || item.pos < node.pos && !routeSetup(item) &&
               !(absence && locatorSetup(item)))) safe = false;
        }
        if (isolated && (!ts.isNewExpression(parent) || parent.arguments?.length !== 1 ||
            parent.arguments[0] !== item || !quietConstruction(parent))) safe = false;
        // Inside the suite's tests and hooks the value may be handed to a
        // helper, as a fixture `page` may: a helper cannot rebind this let.
      } else safe = false;
    });
    if (!safe || !assignment || pair && assignment !== pair.setup) return null;
    let statement = assignment.parent;
    while (destructured && ts.isParenthesizedExpression(statement)) statement = statement.parent;
    if (!ts.isExpressionStatement(statement)) return null;
    const assigner = ts.getContainingFunction(assignment);
    const hook = [...SETUP_HOOKS].map(name => registration(assigner, name)).find(Boolean);
    if (!hook || declaration.parent.parent.end > hook.call.getStart(source)) return null;
    if (hintOnly) {
      if (use.method !== null || !within(hook.owner) || !within(use.owner, hook.owner)) return null;
    } else if (hook.owner !== owner) return null;
    const statements = hook.fn.body.statements, index = statements.indexOf(statement);
    if (position && (hook.owner !== owner || use.call.pos < hook.call.end ||
        ts.getContainingFunction(node) !== use.fn)) return null;
    if (construction && (hook.owner !== owner || hook.method !== 'beforeAll' ||
        statements.indexOf(construction.parent) <= index || use.call.pos < hook.call.end)) return null;
    if (index < 0 || statements.slice(0, index).some(item => !ts.isVariableStatement(item) && !ts.isExpressionStatement(item) && !ts.isEmptyStatement(item))) return null;
    // A read in another hook must run after the assignment: an earlier
    // registration of the same hook kind in the same suite runs first.
    if (use.fn === hook.fn ? assignment.end >= node.getStart(source) :
        use.method !== null && (!READ_HOOKS[hook.method].has(use.method) ||
          use.method === hook.method && use.owner === hook.owner && use.call.getStart(source) < hook.call.end)) return null;
    // An initializer can depend on the hook's official fixtures, but cannot
    // recursively read the very binding whose initialization we are proving.
    let recursive = false;
    walk(assignment.right, item => {
      if (ts.isIdentifier(item) && checker.getSymbolAtLocation(item) === symbol) recursive = true;
    });
    if (recursive) return null;
    // Everything above fixes when and where the one write happens. When the
    // written value itself is not proven, a Page/Locator annotation on the
    // let still documents its type, exactly as on a parameter: type-only
    // kinds give candidates, never confirmed findings.
    const declared = annotation(declaration.type);
    const typed = declared ? result(declared) : null;
    if (hintOnly) {
      if (destructured || !ts.isAwaitExpression(assignment.right)) return null;
      const create = unwrap(assignment.right.expression);
      if (!ts.isCallExpression(create) || create.questionDotToken || create.arguments.length ||
          !ts.isPropertyAccessExpression(create.expression) || create.expression.questionDotToken ||
          create.expression.name.text !== 'newPage' || !ts.isIdentifier(create.expression.expression)) return null;
      const context = checker.getSymbolAtLocation(create.expression.expression);
      const decl = context?.declarations?.length === 1 && context.declarations[0];
      if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || decl.initializer ||
          !(decl.parent.flags & ts.NodeFlags.Let) || !officialType(decl.type, 'BrowserContext') ||
          isWritten(source, checker, context, { properties: true, propertyOnly: true })) return null;
      const writes = identifierWrites().filter(item => item.symbol === context);
      const setup = writes.length === 1 && writes[0].assignment && writes[0].node;
      if (!setup || setup.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          !ts.isExpressionStatement(setup.parent) || !statements.slice(0, index).includes(setup.parent) ||
          !ts.isAwaitExpression(setup.right) || !ts.isCallExpression(setup.right.expression) ||
          setup.right.expression.questionDotToken || setup.right.expression.expression.questionDotToken ||
          decl.end > setup.getStart(source)) return null;
      const factory = setup.right.expression;
      const direct = ts.isPropertyAccessExpression(factory.expression) && factory.expression.name.text === 'newContext';
      const input = direct ? factory.expression.expression : factory.arguments[0];
      const browser = input && fixtureOf(input);
      if (!browser || browser.name !== 'browser' || browser.declaration.initializer || browser.declaration.dotDotDotToken ||
          !ts.isObjectBindingPattern(browser.declaration.parent) || hook.fn.parameters[0].initializer ||
          isWritten(source, checker, browser.symbol, { properties: true }) || useOverride('browser') ||
          (!direct && !typedContextFactory(factory))) return null;
      if (isolated) {
        walkLocal(source, browser.symbol, browser.declaration.name, ref => {
          if (!safe || !ts.isIdentifier(ref) || ref === browser.declaration.name || ref === input) return;
          const key = ts.isShorthandPropertyAssignment(ref.parent)
            ? checker.getShorthandAssignmentValueSymbol(ref.parent) : checker.getSymbolAtLocation(ref);
          if (key === browser.symbol) safe = false;
        });
      }
      if (pair || isolated) {
        // Do not accept an event producer that escapes through another
        // alias or is accessed through an unknown method.
        walkLocal(source, context, decl.name, ref => {
          if (!safe || !ts.isIdentifier(ref) || ref === decl.name || ref === setup.left ||
              ref === create.expression.expression) return;
          const access = ref.parent;
          if (ts.isShorthandPropertyAssignment(access) &&
              checker.getShorthandAssignmentValueSymbol(access) === context) safe = false;
          if (checker.getSymbolAtLocation(ref) !== context) return;
          if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
              !['close', 'waitForEvent'].includes(access.name.text) || !ts.isCallExpression(access.parent) ||
              access.parent.expression !== access || access.parent.questionDotToken) safe = false;
        });
        if (!safe) return null;
      }
      if (selector) {
        if (!direct || factory.arguments.length || hook.method !== 'beforeEach' ||
            statements.at(-1) !== statement || statements[index - 1] !== setup.parent ||
            ts.getContainingFunction(node) !== use.fn || !use.fn.body.statements.includes(absence ?? node.parent.parent.parent.parent)) return null;
        // Exclude aliases and escapes of either factory receiver.
        const checkFactory = id => {
          if (!ts.isIdentifier(id)) return;
          const ref = ts.isShorthandPropertyAssignment(id.parent)
            ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
          if (ref === browser.symbol && id !== browser.declaration.name && id !== input) safe = false;
          if (ref !== context || id === decl.name || id === setup.left || id === create.expression.expression) return;
          const access = id.parent;
          if (!(ts.isPropertyAccessExpression(access) && access.expression === id && access.name.text === 'close' &&
                ts.isCallExpression(access.parent) && access.parent.expression === access && siteOf(id)?.method === 'afterEach')) safe = false;
        };
        walkLocal(source, browser.symbol, browser.declaration.name, checkFactory);
        walkLocal(source, context, decl.name, checkFactory);
        if (!safe) return null;
      }
      return typed;
    }
    if (destructured) return typed;
    function originOf(expression) {
      let origin = unwrap(expression);
      while (true) {
        if (ts.isAwaitExpression(origin)) { origin = unwrap(origin.expression); continue; }
        const access = ts.isCallExpression(origin) && member(origin.expression);
        if (access) { origin = unwrap(access.object); continue; }
        return origin;
      }
    }
    function fixtureOf(identifier) {
      const originSymbol = ts.isIdentifier(identifier) && checker.getSymbolAtLocation(identifier);
      const originDeclaration = originSymbol?.declarations?.length === 1 && originSymbol.declarations[0];
      if (!originDeclaration || !ts.isBindingElement(originDeclaration) ||
          originDeclaration.parent.parent !== hook.fn.parameters[0]) return null;
      const name = (originDeclaration.propertyName ?? originDeclaration.name).text;
      return ['page', 'context', 'browser'].includes(name) ? { symbol: originSymbol, declaration: originDeclaration, name } : null;
    }
    let right = unwrap(assignment.right);
    if (ts.isAwaitExpression(right)) right = unwrap(right.expression);
    const created = ts.isCallExpression(right) && !right.questionDotToken && member(right.expression);
    const fresh = created?.name === 'newPage' && !right.expression.questionDotToken;
    let origin = originOf(assignment.right), fixture = fixtureOf(origin);
    // A hook-local const context (`const context = await browser.newContext()`)
    // read only as the newPage() receiver is part of the same fresh setup.
    if (!fixture && fresh && ts.isIdentifier(origin)) {
      const local = checker.getSymbolAtLocation(origin), localDeclaration = local?.declarations?.length === 1 && local.declarations[0];
      if (!localDeclaration || !ts.isVariableDeclaration(localDeclaration) || !localDeclaration.initializer ||
          !(localDeclaration.parent.flags & ts.NodeFlags.Const) || !statements.slice(0, index).includes(localDeclaration.parent.parent)) return typed;
      let reads = 0;
      walk(hook.fn.body, item => {
        if (ts.isIdentifier(item) && item !== localDeclaration.name && checker.getSymbolAtLocation(item) === local) reads++;
      });
      if (reads !== 1) return typed;
      fixture = fixtureOf(originOf(localDeclaration.initializer));
    }
    if (!fixture) return typed;
    if (!fresh) {
      // The source fixture is another alias of the assigned object. Do not
      // prove the suite binding while that fixture can escape or be used to
      // obtain an alias elsewhere: conservatively reject other uses of it.
      const fixtureSymbols = new Set([fixture.symbol]), fixtureNames = new Set([fixture.declaration.name]);
      walk(source, item => {
        if (ts.isBindingElement(item) && (item.propertyName ?? item.name).text === fixture.name && ts.isIdentifier(item.name)) {
          fixtureSymbols.add(checker.getSymbolAtLocation(item.name));
          fixtureNames.add(item.name);
        }
      });
      let escaped = false;
      walk(source, item => {
        if (!ts.isIdentifier(item) || item === origin || fixtureNames.has(item)) return;
        const binding = ts.isShorthandPropertyAssignment(item.parent) ?
          checker.getShorthandAssignmentValueSymbol(item.parent) : checker.getSymbolAtLocation(item);
        if (binding && fixtureSymbols.has(binding)) escaped = true;
      });
      if (escaped) return typed;
    }
    const value = expression(assignment.right);
    return value.complete && ['page', 'locator'].includes(value.kind) ? value : typed;
  }
  function provenance(node) {
    if (diagnostics.length || !scope) return result('unknown', ['valid source and pinned scope are required']);
    node = unwrap(node);
    if (inBrowserCallback(node)) return result('none');
    if (active.has(node) || active.size >= 64) { cutoffs++; return result('unknown', ['cyclic or excessive receiver provenance']); }
    active.add(node);
    try {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
        // Let provenance depends on the read's position and execution scope;
        // a prior successful read must not prove a TDZ or closure read.
        if (symbol && declaration && ts.isVariableDeclaration(declaration) &&
            declaration.parent.flags & ts.NodeFlags.Let) useSiteDependent.add(symbol);
        if (symbol && assumptions.has(symbol)) { cutoffs++; return result(assumptions.get(symbol)); }
        if (symbol && isWritten(source, checker, symbol, { properties: true })) {
          const hook = hookInitializedAt(symbol, declaration, node);
          if (hook) return hook;
          const reassigned = reassignedLocator(symbol, declaration);
          return reassigned ?? result('unknown', ['mutable receiver binding']);
        }
        if (declaration && ts.isParameter(declaration)) {
          const argument = helperParameter(declaration);
          if (argument) return argument;
          const kind = annotation(declaration.type);
          if (kind) return result(kind);
          const row = iteratedRow(declaration);
          if (row) return row;
        }
        if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
          if (declaration.parent.flags & ts.NodeFlags.Const) return expression(declaration.initializer);
          if (!initializedLetAt(declaration, node)) return result('unknown', ['mutable receiver alias']);
          const initial = expression(declaration.initializer);
          return initial.complete && ['page', 'locator'].includes(initial.kind) ? initial :
            result('unknown', ['mutable receiver alias']);
        }
        // `for (const row of await <Locator>.all())`: each row is a Locator.
        if (declaration && ts.isVariableDeclaration(declaration) && !declaration.initializer && ts.isIdentifier(declaration.name) &&
            ts.isVariableDeclarationList(declaration.parent) && ts.isForOfStatement(declaration.parent.parent) &&
            declaration.parent.parent.initializer === declaration.parent && !declaration.parent.parent.awaitModifier) {
          const iterated = unwrap(declaration.parent.parent.expression);
          const call = ts.isAwaitExpression(iterated) && unwrap(iterated.expression);
          const access = call && ts.isCallExpression(call) && !call.questionDotToken && !call.arguments.length && member(call.expression);
          if (access?.name === 'all' && !call.expression.questionDotToken) {
            const owner = expression(access.object);
            if (!owner.complete) return owner;
            if (owner.kind === 'locator') return result('locator');
            if (owner.kind === 'locator-type') return result('locator-type');
          }
        }
        if (declaration && ts.isBindingElement(declaration)) {
          const pattern = declaration.parent, parameter = pattern.parent;
          // Direct destructuring of a fresh record from a closed async helper.
          if (ts.isObjectBindingPattern(pattern) && ts.isVariableDeclaration(parameter) &&
              parameter.parent.flags & ts.NodeFlags.Const && parameter.initializer &&
              ts.isAwaitExpression(unwrap(parameter.initializer)) &&
              pattern.elements.every(item => !item.dotDotDotToken && !item.initializer && ts.isIdentifier(item.name) &&
                (!item.propertyName || ts.isIdentifier(item.propertyName)))) {
            const keys = pattern.elements.map(item => (item.propertyName || item.name).text);
            if (new Set(keys).size === keys.length) {
              const field = objectField(parameter.initializer, (declaration.propertyName || declaration.name).text);
              if (field) return field;
            }
          }
          const callback = parameter.parent;
          if (ts.isObjectBindingPattern(pattern) && ts.isParameter(parameter) && !parameter.initializer &&
              !declaration.dotDotDotToken && !declaration.initializer &&
              (declaration.propertyName && !ts.isComputedPropertyName(declaration.propertyName) || ts.isIdentifier(declaration.name)) &&
              (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && callback.parameters[0] === parameter &&
              ts.isCallExpression(callback.parent) && callback.parent.arguments.at(-1) === callback) {
            const registration = unwrap(callback.parent.expression);
            if (callback.parent.questionDotToken || registration.questionDotToken) return result('unknown', ['optional fixture registration']);
            const access = member(registration);
            // beforeAll/afterAll receive worker-scoped fixtures; the built-in
            // browser is the only one with a tracked kind.
            const workerHook = (access?.name === 'beforeAll' || access?.name === 'afterAll') &&
              (declaration.propertyName || declaration.name).text === 'browser';
            let root = access && (FIXTURE_REGISTRATIONS.has(access.name) || workerHook) ? access.object : registration;
            // The official nested registration is specifically test.fail.only.
            // Do not accept arbitrary modifier chains such as test.only.only.
            const inner = member(root);
            if (access?.name === 'only' && inner?.name === 'fail') {
              if (root.questionDotToken) return result('unknown', ['optional fixture registration']);
              root = inner.object;
            }
            const fixture = (declaration.propertyName || declaration.name).text;
            if (!BUILT_IN_FIXTURES.has(fixture)) {
              // A custom fixture has a kind only when every test.extend
              // definition on the way down hands `use` a proven value.
              const proof = fixtureProof(root, fixture, node, symbol);
              if (proof) return proof;
            } else {
              const value = scope.expression(filename, root);
              if (!value.complete) return value;
              if (value.kind !== 'playwright-test') return result('none');
              if (useOverride(fixture)) return result('unknown', ['built-in fixture override is not proven']);
              // An extension may replace the built-in: its definition must
              // hand `use` a proven value of the same kind.
              if (!value.extended) return result(fixture);
              const proof = fixtureProof(root, fixture, node, symbol);
              return proof?.kind === fixture || proof && !proof.complete ? proof : result('unknown', ['built-in fixture override is not proven']);
            }
          }
          // A fixture definition, `T.extend({ name: async ({ page }, use) => ... })`:
          // its fixtures come from the same extension chain a test reads,
          // except that a definition of `page` itself reads the base below.
          const definition = ts.isObjectBindingPattern(pattern) && ts.isParameter(parameter) && !parameter.initializer &&
            !declaration.dotDotDotToken && !declaration.initializer &&
            (declaration.propertyName ? ts.isIdentifier(declaration.propertyName) || ts.isStringLiteral(declaration.propertyName) : ts.isIdentifier(declaration.name)) &&
            callback.parameters?.[0] === parameter && fixtureDefinition(callback);
          if (definition) {
            const fixture = (declaration.propertyName || declaration.name).text;
            const proof = fixtureProof(definition.name === fixture ? definition.base : definition.call, fixture, node, symbol);
            if (proof) return proof;
          }
        }
      }
      // A proven BrowserContext opens a new Page; any other awaited call keeps
      // the module-level verdict below.
      if (ts.isAwaitExpression(node)) {
        const call = unwrap(node.expression);
        const access = ts.isCallExpression(call) && !call.questionDotToken && member(call.expression);
        if (access && !call.expression.questionDotToken && !call.arguments.some(ts.isSpreadElement)) {
          // An unresolved owner keeps these Page-producing calls unresolved
          // instead of the generic awaited-call verdict below.
          if (['newPage', 'newContext'].includes(access.name) && call.arguments.length <= 1) {
            if (childPage(call)) return result('page');
            const owner = expression(access.object);
            if (!owner.complete) return owner;
            if (producerPatched(access.object)) return result('unknown', ['patched provenance-producing method']);
            if (access.name === 'newPage' && (owner.kind === 'context' && !call.arguments.length || owner.kind === 'browser')) return result('page');
            if (access.name === 'newContext' && owner.kind === 'browser') return result('context');
            // Any other owner (a user object, an unbound name) may still hand
            // back a Page: unresolved, never a proven non-Page.
            return result('unknown', ['unsupported provenance-producing call']);
          }
          // Electron: an ElectronApplication from the official _electron
          // launcher, and its firstWindow() Page. windows()[i] stays unproven.
          // A BrowserType from the official package launches a Browser.
          if (access.name === 'launch' && call.arguments.length <= 1) {
            const launcher = scope.expression(filename, access.object);
            if (launcher.complete && launcher.kind === 'playwright-electron') return result('electron-app');
            if (launcher.complete && launcher.kind === 'playwright-browser-type') return result('browser');
          }
          if (access.name === 'launchPersistentContext' && call.arguments.length <= 2) {
            const launcher = scope.expression(filename, access.object);
            if (launcher.complete && launcher.kind === 'playwright-browser-type') return result('context');
          }
          if (access.name === 'firstWindow' && call.arguments.length <= 1) {
            const owner = expression(access.object);
            if (!owner.complete) return owner;
            if (producerPatched(access.object)) return result('unknown', ['patched provenance-producing method']);
            if (owner.kind === 'electron-app') return result('page');
            return result('unknown', ['unsupported provenance-producing call']);
          }
        }
        // `await <Locator chain>` is that Locator: a Locator is not thenable.
        if (ts.isCallExpression(call) && !call.questionDotToken) {
          const chained = member(call.expression);
          if (chained && !call.expression.questionDotToken && (LOCATORS.has(chained.name) || REFINEMENTS.has(chained.name))) {
            const value = expression(call);
            if (value.complete && value.kind === 'locator') return value;
          }
        }
        // An awaited non-call value is the value itself unless it is a
        // thenable: a proven Page or Locator, or proven data, keeps its kind;
        // anything else may resolve to a Page or Locator.
        if (!ts.isCallExpression(call) && !awaitedOfficial(node)) {
          const value = expression(call);
          if (!value.complete || ['page', 'locator'].includes(value.kind)) return value;
          if (dataValue(call)) return result('none');
          return result('unknown', ['awaited value is not proven']);
        }
        // Any other awaited call may resolve to a Page or Locator (a helper
        // can return `page.locator(...)`), so its result is unresolved unless
        // it is proven plain data or a Playwright method whose result is never
        // a Page or Locator. Dynamic import() keeps its module verdict below.
        if (ts.isCallExpression(call) && call.expression.kind !== ts.SyntaxKind.ImportKeyword && !awaitedOfficial(node)) {
          // Only this awaited path can consume an async query summary.
          const returned = summaryReturn(call, true);
          if (returned?.complete && returned.kind === 'locator') return returned;
          if (awaitedData(call) || responseValue(node)) return result('none');
          const method = !call.questionDotToken && member(call.expression);
          if (method && !call.expression.questionDotToken && !PAGE_PRODUCERS.has(method.name)) {
            const owner = expression(method.object);
            if (owner.complete && PLAYWRIGHT_OBJECTS.has(owner.kind)) return result('none');
          }
          return result('unknown', ['unsupported provenance-producing call']);
        }
      }
      if (ts.isCallExpression(node) && !node.questionDotToken) {
        const access = member(node.expression);
        const method = pageObjectCall(node);
        if (method) return method;
        if (access && !node.expression.questionDotToken) {
          const parent = expression(access.object);
          if (!parent.complete) return parent;
          if (LOCATORS.has(access.name) && ['page', 'locator'].includes(parent.kind)) return result('locator');
          if (REFINEMENTS.has(access.name) && parent.kind === 'locator') return result('locator');
        }
        const returned = helperReturn(node) ?? summaryReturn(node);
        if (returned) return returned;
      }
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
        const field = objectField(node.expression, node.name.text);
        if (field) return field;
        const pom = pageObjectMember(node);
        if (pom) return pom;
        const literal = literalMember(node);
        if (literal) return literal;
      }
      // The object itself is neither a Page nor a Locator.
      if (ts.isCallExpression(node) && objectReturns(node)) return result('none');
      const value = scope.expression(filename, node);
      if (value.complete && value.kind === 'none') {
        const read = memberRead(node);
        if (read) return read;
      }
      if (value.complete) return result(value.kind === 'playwright-expect' ? 'expect' : 'none');
      // A property of a proven Page or Locator (page.keyboard, page.mouse,
      // page.request, ...) is a Playwright helper object, never a Page or
      // Locator itself; property writes already make the receiver mutable.
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
        const owner = expression(node.expression);
        if (owner.complete && ['page', 'locator'].includes(owner.kind)) return result('none');
      }
      return value;
    } finally { active.delete(node); }
  }
  // Plain data (primitives, JSON values, structured clones and Playwright
  // scalar reads) never holds a Page or Locator. This proof only replaces an
  // unresolved verdict with `none`; it never establishes a Playwright kind.
  const DATA_METHODS = new Set(['match', 'split', 'trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase',
    'slice', 'substring', 'replace', 'replaceAll', 'padStart', 'padEnd', 'at', 'indexOf', 'lastIndexOf',
    'includes', 'startsWith', 'endsWith', 'charAt', 'concat', 'join', 'find', 'findLast', 'filter', 'some',
    'every', 'findIndex', 'findLastIndex', 'toString', 'toFixed', 'flat', 'normalize', 'localeCompare', 'exec', 'test',
    'search', 'charCodeAt', 'codePointAt', 'repeat', 'toSorted', 'toReversed']);
  const DATA_GLOBALS = new Set(['Number', 'String', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
    'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI']);
  const DATA_NAMESPACES = new Map([['JSON', new Set(['parse', 'stringify'])], ['Math', null],
    ['Object', new Set(['keys', 'values', 'entries'])], ['Date', new Set(['now', 'parse'])]]);
  const DATA_CONSTRUCTORS = new Set(['Date', 'RegExp', 'URL', 'URLSearchParams']);
  const OBJECT_DATA_METHODS = new Set(['get', 'getAll', 'has', 'toJSON', 'toISOString', 'toUTCString', 'toDateString',
    'toTimeString', 'toLocaleDateString', 'toLocaleTimeString', 'toLocaleString', 'getTime', 'valueOf']);
  const PLAYWRIGHT_DATA = new Set(['evaluate', 'evaluateAll', '$eval', '$$eval', 'textContent', 'innerText',
    'innerHTML', 'inputValue', 'getAttribute', 'allTextContents', 'allInnerTexts', 'isVisible', 'isHidden',
    'isEnabled', 'isDisabled', 'isChecked', 'isEditable', 'count', 'boundingBox', 'title', 'content', 'ariaSnapshot', 'viewportSize']);
  const activeData = new Set();
  const trackedGlobals = new Set([...DATA_GLOBALS, ...DATA_NAMESPACES.keys(), ...DATA_CONSTRUCTORS, 'Array', 'Promise']);
  const ambientTypes = new Set();
  let globalNames;
  // An unbound global read, never declared or assigned anywhere in this file.
  function pureGlobal(node, names) {
    node = unwrap(node);
    if (!ts.isIdentifier(node) || !names.has(node.text) || checker.getSymbolAtLocation(node)) return false;
    if (!globalNames) {
      globalNames = new Set();
      walk(source, item => {
        // TypeScript creates an unresolved symbol for ambient type references
        // such as Array<T>. Only declarations and value uses can shadow a global.
        if (ts.isIdentifier(item) && !ts.isPropertyAccessExpression(item.parent) &&
            trackedGlobals.has(item.text)) {
          const symbol = checker.getSymbolAtLocation(item);
          if (symbol && ['Array', 'Promise'].includes(item.text) && ts.isTypeReferenceNode(item.parent) &&
              item.parent.typeName === item && !symbol.declarations?.length) ambientTypes.add(item.text);
          else if (symbol) globalNames.add(item.text);
        }
        if (ts.isBinaryExpression(item) && item.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            item.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
          let target = unwrap(item.left), first = null;
          while (member(target)) { first = member(target).name; target = unwrap(member(target).object); }
          if (ts.isIdentifier(target)) globalNames.add(target.text);
          // `globalThis.String = ...` replaces the global it names.
          if (ts.isIdentifier(target) && GLOBAL_HOSTS.has(target.text)) globalNames.add(first ?? '*');
        }
        const mutated = objectMutationTarget(item);
        if (mutated) { let target = unwrap(mutated); while (member(target)) target = unwrap(member(target).object);
          if (ts.isIdentifier(target)) globalNames.add(target.text);
          // Object.assign(globalThis, ...) / defineProperty(globalThis, ...) can replace any global.
          if (ts.isIdentifier(target) && GLOBAL_HOSTS.has(target.text)) globalNames.add('*'); }
      });
    }
    // Receiver resolution can itself consult global names. Finish collecting
    // writes before checking the realm of any callback.
    return !globalNames.has(node.text) && !globalNames.has('*') &&
      (!ambientTypes.has(node.text) || isolatedBuiltin(node.text));
  }
  const GLOBAL_HOSTS = new Set(['globalThis', 'global', 'window', 'self']);
  // Every use of a data binding only reads it: a read-only method, a property
  // read, or an expect() argument. Passing, aliasing or mutating methods could
  // place a Locator inside it, so they reject the binding.
  // Built-in data methods whose result is a primitive (number, string or boolean).
  const PRIMITIVE_METHODS = new Set(['indexOf', 'lastIndexOf', 'findIndex', 'findLastIndex', 'search', 'includes', 'some',
    'every', 'startsWith', 'endsWith', 'join', 'toString', 'toFixed', 'charAt', 'charCodeAt', 'codePointAt',
    'localeCompare', 'test', 'trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase', 'padStart', 'padEnd',
    'repeat', 'normalize', 'substring', 'replace', 'replaceAll']);
  // Methods that only read their receiver; callbacks still get checked.
  const READ_METHODS = new Set([...DATA_METHODS, ...OBJECT_DATA_METHODS, 'map', 'flatMap', 'forEach', 'reduce', 'reduceRight', 'entries', 'keys', 'values',
    'sort', 'reverse']); // sort and reverse reorder; they insert nothing
  const READ_MATCHERS = new Set(['toEqual', 'toStrictEqual', 'toBe', 'toContain', 'toContainEqual', 'toMatchObject',
    'toHaveLength', 'toHaveProperty', 'toMatch', 'toBeGreaterThan', 'toBeGreaterThanOrEqual', 'toBeLessThan',
    'toBeLessThanOrEqual', 'toBeCloseTo', 'toHaveText', 'toContainText', 'toHaveValue', 'toHaveValues',
    'toHaveAttribute', 'toHaveCount', 'toHaveURL', 'toHaveTitle']);
  let customMatcherFile;
  function customMatchers() {
    if (customMatcherFile === undefined) {
      customMatcherFile = false;
      walk(source, node => {
        const access = ts.isCallExpression(node) && member(node.expression);
        if (access?.name === 'extend' && ts.isIdentifier(unwrap(access.object)) && unwrap(access.object).text === 'expect') customMatcherFile = true;
      });
    }
    return customMatcherFile;
  }
  const readOnly = new Map();
  // A native regexp match stores only strings or undefined at numeric
  // indices. Assigning one of those cannot expose the result array.
  // With a user-provided Symbol.match even the result type is unknown.
  function storedCapture(node, symbol) {
    if (!ts.isElementAccessExpression(node) || node.questionDotToken || !ts.isNumericLiteral(node.argumentExpression) ||
        !/^(?:0|[1-9][0-9]{0,8})$/.test(node.argumentExpression.text)) return false;
    const write = node.parent, id = unwrap(node.expression);
    if (!ts.isBinaryExpression(write) || write.right !== node || !ts.isIdentifier(write.left) ||
        write.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isExpressionStatement(write.parent) ||
        !ts.isIdentifier(id) || checker.getSymbolAtLocation(id) !== symbol || hasDynamicLexicalScope() ||
        touchesPrototype(source)) return false;
    const decl = singleVariable(id);
    if (!decl?.initializer || !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.parent.parent !== write.parent.parent ||
        decl.end >= write.getStart(source)) return false;
    const call = unwrap(decl.initializer);
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 ||
        !ts.isRegularExpressionLiteral(call.arguments[0]) || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || call.expression.name.text !== 'match') return false;
    let input = unwrap(call.expression.expression);
    if (ts.isIdentifier(input)) {
      const origin = singleVariable(input);
      if (!origin?.initializer || !(origin.parent.flags & ts.NodeFlags.Const) ||
          origin.parent.parent.parent !== write.parent.parent || origin.end >= decl.getStart(source)) return false;
      input = unwrap(origin.initializer);
    }
    if (ts.isStringLiteralLike(input)) return true;
    if (!ts.isCallExpression(input) || input.questionDotToken || input.arguments.length ||
        !ts.isPropertyAccessExpression(input.expression) || input.expression.questionDotToken ||
        input.expression.name.text !== 'url') return false;
    const page = input.expression.expression;
    // A per-test hook can replace page.url before the callback starts.
    // The direct fixture already checks the registration and local uses.
    let hook = false;
    walk(source, item => {
      if ((ts.isIdentifier(item) || ts.isStringLiteralLike(item)) && item.text === 'beforeEach') hook = true;
    });
    return !hook && !useOverride('page') && ts.isIdentifier(page) && officialFixture(page, 'page', 0, ref =>
        requestViewArgument(ref, () => false)) && provenance(page).kind === 'page';
  }
  function readOnlyBinding(symbol, declarationName) {
    if (readOnly.has(symbol)) return readOnly.get(symbol);
    readOnly.set(symbol, false); // an alias cycle is not proven read-only
    const expectCallee = callee => {
      callee = unwrap(callee);
      while (member(callee)) callee = unwrap(member(callee).object);
      return ts.isIdentifier(callee) && callee.text === 'expect';
    };
    // A built-in matcher only reads its expected value. Not when the file
    // registers custom matchers, which could redefine any matcher name.
    const matcherArgument = callee => {
      callee = unwrap(callee);
      const matcher = member(callee);
      if (!matcher || !READ_MATCHERS.has(matcher.name) || customMatchers()) return false;
      let subject = unwrap(matcher.object);
      while (member(subject) && ['not', 'resolves', 'rejects'].includes(member(subject).name)) subject = unwrap(member(subject).object);
      return ts.isCallExpression(subject) && expectCallee(subject.expression);
    };
    const pureCall = callee => pureGlobal(callee, DATA_GLOBALS) || Boolean(member(callee) &&
      pureGlobal(member(callee).object, new Set(['JSON', 'Object'])) && ['parse', 'stringify', 'keys', 'values', 'entries'].includes(member(callee).name));
    // Callback parameters alias elements, so they obey the same rule. A
    // destructured parameter binds parts of an element, each checked alike.
    const parameterNames = name => ts.isIdentifier(name) ? [name] :
      (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) ? name.elements.flatMap(item =>
        ts.isOmittedExpression(item) ? [] : parameterNames(item.name)) : [null];
    const callbacks = call => call.arguments.every(argument => {
      argument = unwrap(argument);
      if (!ts.isArrowFunction(argument) && !ts.isFunctionExpression(argument)) return true;
      return argument.parameters.every(parameter => parameterNames(parameter.name).every(name => {
        const item = name && checker.getSymbolAtLocation(name);
        return item && !isWritten(source, checker, item, { properties: true }) && readOnlyBinding(item, name);
      }));
    });
    const LITERAL = node => ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node) ||
      ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) || ts.isSpreadElement(node) || ts.isSpreadAssignment(node);
    // `node` evaluates to the binding's data or part of it. Follow the value
    // until it is consumed by a read: a read-only method, an expect() or
    // built-in matcher argument, a pure global, a primitive operator, or a
    // discarded statement. Any store, pass or return rejects the binding.
    function readOnlyUse(node, depth = 0) {
      const parent = node.parent;
      if (!parent || depth > 24) return false;
      if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent) ||
          ts.isSatisfiesExpression(parent) || ts.isAwaitExpression(parent)) return readOnlyUse(parent, depth + 1);
      if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
        if (storedCapture(parent, symbol)) return true;
        const call = parent.parent;
        if (ts.isCallExpression(call) && call.expression === parent) {
          const method = member(parent);
          if (!method || !READ_METHODS.has(method.name) || !callbacks(call)) return false;
          // Search predicates see the live array. An opaque callback can
          // replace an unvisited entry before find returns it. Check inline
          // parameters above and exclude implicit aliases via arguments.
          if (method.name === 'find' || method.name === 'findLast') {
            const predicate = call.arguments.length && unwrap(call.arguments[0]);
            if (!predicate || !ts.isArrowFunction(predicate) && !ts.isFunctionExpression(predicate)) return false;
            if (ts.isFunctionExpression(predicate)) {
              let indirect = false;
              walk(predicate, ref => { if (ts.isIdentifier(ref) && ref.text === 'arguments') indirect = true; });
              if (indirect) return false;
            }
          }
          // A primitive result cannot carry the data onward.
          return PRIMITIVE_METHODS.has(method.name) || readOnlyUse(call, depth + 1);
        }
        if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length') return true;
        if (ts.isBinaryExpression(call) && call.left === parent && call.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            call.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return false;
        return readOnlyUse(parent, depth + 1);
      }
      if (ts.isElementAccessExpression(parent)) return true; // used as an index
      // URL consumes a string without retaining the query result. The
      // surrounding data proof checks every use of the URL and its aliases.
      if (ts.isNewExpression(parent) && parent.arguments?.length === 1 && parent.arguments[0] === node &&
          stableCollection(parent.expression, 'URL') && isolatedBuiltin('URLSearchParams')) {
        const value = singleVariable(unwrap(node));
        const read = value && value.parent.flags & ts.NodeFlags.Const && value.initializer;
        if (!read || !ts.isCallExpression(read) || read.questionDotToken || read.arguments.length !== 1 ||
            !ts.isStringLiteral(read.arguments[0]) || !ts.isPropertyAccessExpression(read.expression) ||
            read.expression.questionDotToken || read.expression.name.text !== 'get') return false;
        const params = read.expression.expression;
        if (!ts.isPropertyAccessExpression(params) || params.questionDotToken || params.name.text !== 'searchParams') return false;
        const url = singleVariable(params.expression);
        return Boolean(url && url.parent.flags & ts.NodeFlags.Const && url.initializer &&
          ts.isNewExpression(url.initializer) && stableCollection(url.initializer.expression, 'URL'));
      }
      if (ts.isCallExpression(parent)) return parent.expression !== node &&
        (expectCallee(parent.expression) || matcherArgument(parent.expression) || pureCall(parent.expression) ||
          (parent.arguments.length === 1 && !parent.questionDotToken &&
            ts.isPropertyAccessExpression(parent.expression) && !parent.expression.questionDotToken &&
            parent.expression.name.text === 'isArray' && stableCollection(parent.expression.expression, 'Array')) ||
          readOnlyParameter(parent, node));
      if (LITERAL(parent)) {
        if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
        let literal = parent;
        while (literal.parent && LITERAL(literal.parent)) literal = literal.parent;
        return (ts.isObjectLiteralExpression(literal) || ts.isArrayLiteralExpression(literal)) && readOnlyUse(literal, depth + 1);
      }
      if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name) &&
          parent.parent.flags & ts.NodeFlags.Const) {
        const alias = checker.getSymbolAtLocation(parent.name);
        return Boolean(alias && !isWritten(source, checker, alias, { properties: true }) && readOnlyBinding(alias, parent.name));
      }
      if (ts.isForOfStatement(parent) && parent.expression === node && ts.isVariableDeclarationList(parent.initializer) &&
          parent.initializer.declarations.length === 1) return parameterNames(parent.initializer.declarations[0].name).every(name => {
        const element = name && checker.getSymbolAtLocation(name);
        return element && !isWritten(source, checker, element, { properties: true }) && readOnlyBinding(element, name);
      });
      if (ts.isBinaryExpression(parent)) {
        const operator = parent.operatorToken.kind;
        // A plain write replaces the binding; dataBinding proves every write.
        if (operator === ts.SyntaxKind.EqualsToken && parent.left === node) return true;
        if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) return false;
        if ([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(operator) ||
            operator === ts.SyntaxKind.CommaToken && parent.right === node) return readOnlyUse(parent, depth + 1);
        return true; // comparison and arithmetic yield primitives
      }
      if (ts.isConditionalExpression(parent)) return parent.condition === node || readOnlyUse(parent, depth + 1);
      // A value returned by a callback of a read-only method flows only into
      // that method's result, which must itself be read-only.
      let returned = ts.isArrowFunction(parent) && parent.body === node ? parent : null;
      if (!returned && ts.isReturnStatement(parent)) {
        returned = parent.parent;
        while (returned && !ts.isFunctionLike(returned)) returned = returned.parent;
      }
      if (returned && (ts.isArrowFunction(returned) || ts.isFunctionExpression(returned))) {
        let argument = returned;
        while (ts.isParenthesizedExpression(argument.parent)) argument = argument.parent;
        const call = argument.parent, method = call && ts.isCallExpression(call) && call.arguments.includes(argument) && member(call.expression);
        return Boolean(method && READ_METHODS.has(method.name) && readOnlyUse(call, depth + 1));
      }
      if (ts.isTemplateSpan(parent) || ts.isTypeOfExpression(parent) || ts.isVoidExpression(parent) ||
          ts.isPrefixUnaryExpression(parent) && parent.operator !== ts.SyntaxKind.PlusPlusToken && parent.operator !== ts.SyntaxKind.MinusMinusToken ||
          ts.isExpressionStatement(parent) || ts.isIfStatement(parent) && parent.expression === node ||
          ts.isWhileStatement(parent) && parent.expression === node) return true;
      return false;
    }
    // An argument of a stable same-file function is read-only when the
    // matching parameter is, inside that function's body.
    function readOnlyParameter(call, argument) {
      const callee = unwrap(call.expression);
      if (!ts.isIdentifier(callee)) return false;
      const symbol = checker.getSymbolAtLocation(callee);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      const fn = declaration && ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const ?
        declaration.initializer : declaration;
      if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !fn.body ||
          isWritten(source, checker, symbol)) return false;
      const index = call.arguments.indexOf(argument);
      if (index < 0 || call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return false;
      const parameter = fn.parameters[index];
      if (!parameter || parameter.dotDotDotToken) return false;
      return parameterNames(parameter.name).every(name => {
        const item = name && checker.getSymbolAtLocation(name);
        return item && !isWritten(source, checker, item, { properties: true }) && readOnlyBinding(item, name);
      });
    }
    let safe = true;
    walkLocal(source, symbol, declarationName, node => {
      if (!safe || !ts.isIdentifier(node) || node === declarationName) return;
      if (checker.getSymbolAtLocation(node) !== symbol &&
          !(ts.isShorthandPropertyAssignment(node.parent) && checker.getShorthandAssignmentValueSymbol(node.parent) === symbol)) return;
      if (!readOnlyUse(node)) safe = false;
    });
    readOnly.set(symbol, safe);
    return safe;
  }
  // A binding whose own writes read it again (`s = s.trim()`) can only be
  // proved data by itself; answer false on re-entry instead of recursing.
  const activeBindings = new Set();
  // Binary assignments and unary expressions on a plain identifier, in walk
  // order with their symbols; collected once per file instead of per binding.
  let identifierSites = null;
  function identifierWrites() {
    if (identifierSites) return identifierSites;
    identifierSites = [];
    walk(source, item => {
      if (ts.isBinaryExpression(item) && item.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          item.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(unwrap(item.left))) {
        identifierSites.push({ assignment: true, node: item, symbol: checker.getSymbolAtLocation(unwrap(item.left)) });
      }
      if ((ts.isPrefixUnaryExpression(item) || ts.isPostfixUnaryExpression(item)) && ts.isIdentifier(unwrap(item.operand))) {
        identifierSites.push({ unary: true, node: item, symbol: checker.getSymbolAtLocation(unwrap(item.operand)) });
      }
      // `[x] = [...]`, `({ x } = {...})` and for-in/of heads write x with a
      // value this table does not track: never a plain data write.
      const pattern = ts.isBinaryExpression(item) && item.operatorToken.kind === ts.SyntaxKind.EqualsToken ? unwrap(item.left) :
        (ts.isForOfStatement(item) || ts.isForInStatement(item)) && !ts.isVariableDeclarationList(item.initializer) ? unwrap(item.initializer) : null;
      if (pattern && (ts.isArrayLiteralExpression(pattern) || ts.isObjectLiteralExpression(pattern) || ts.isForOfStatement(item) || ts.isForInStatement(item))) {
        (function targets(node) {
          node = unwrap(node);
          if (ts.isIdentifier(node)) identifierSites.push({ unary: true, node: item, symbol: checker.getSymbolAtLocation(node) });
          else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(targets);
          else if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) targets(node.expression);
          else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) targets(node.left);
          else if (ts.isObjectLiteralExpression(node)) for (const entry of node.properties) {
            if (ts.isShorthandPropertyAssignment(entry)) identifierSites.push({ unary: true, node: item,
              symbol: checker.getShorthandAssignmentValueSymbol(entry) ?? checker.getSymbolAtLocation(entry.name) });
            else if (ts.isPropertyAssignment(entry)) targets(entry.initializer);
            else if (ts.isSpreadAssignment(entry)) targets(entry.expression);
          }
        })(pattern);
      }
    });
    return identifierSites;
  }
  function dataBinding(node) {
    const symbol = checker.getSymbolAtLocation(node), declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration) return ['undefined', 'NaN', 'Infinity'].includes(node.text) && !symbol?.declarations?.length;
    if (activeBindings.has(symbol)) return false;
    activeBindings.add(symbol);
    try { return boundData(symbol, declaration); } finally { activeBindings.delete(symbol); }
  }
  // Only the selected field of a freshly returned record. Never promote the
  // class or its transport to a general receiver based on this data proof.
  function clientProjection(variable, binding) {
    if (!ts.isObjectBindingPattern(variable.name) || binding.parent !== variable.name ||
        !ts.isAwaitExpression(variable.initializer) || hasDynamicLexicalScope() ||
        touchesPrototype(source) || customMatchers()) return false;
    const call = variable.initializer.expression;
    if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || !ts.isIdentifier(call.expression.expression)) return false;
    const id = call.expression.expression, symbol = checker.getSymbolAtLocation(id);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isBindingElement(decl) || !ts.isObjectBindingPattern(decl.parent) ||
        decl.parent.elements.length !== 1 || !ts.isParameter(decl.parent.parent) ||
        !ts.isIdentifier(decl.name) || decl.initializer || decl.dotDotDotToken) return false;
    const name = (decl.propertyName ?? decl.name).text, fn = decl.parent.parent.parent;
    if (!ts.isArrowFunction(fn) || fn.parameters.length !== 1 || fn.parameters[0].initializer ||
        ts.getContainingFunction(variable) !== fn || !ts.isCallExpression(fn.parent) ||
        fn.parent.arguments.at(-1) !== fn || !ts.isIdentifier(fn.parent.expression) ||
        useOverride('request') || useOverride(name) || !fixtureConsumersReadOnly(name)) return false;
    const owner = expression(id);
    if (!owner.complete || !owner.instance || owner.kind !== 'page-object') return false;
    // Check siblings too: two distinct fields may alias the same decoded
    // object, and rest destructuring can retain the entire response.
    for (const item of variable.name.elements) {
      if (item.dotDotDotToken || item.initializer || !ts.isIdentifier(item.name) ||
          item.propertyName && !ts.isIdentifier(item.propertyName)) return false;
      if (item === binding) continue;
      const other = checker.getSymbolAtLocation(item.name);
      if (!other || other.declarations?.length !== 1 || isWritten(source, checker, other, { properties: true }) ||
          !readOnlyBinding(other, item.name)) return false;
    }
    const methods = new Set([call.expression.name.text]);
    let safe = true;
    walk(source, ref => {
      if (!safe) return;
      if (['beforeEach', 'afterEach', 'use'].includes(member(ref)?.name) ||
          ts.isElementAccessExpression(ref) && !ts.isStringLiteralLike(ref.argumentExpression) &&
          ts.isIdentifier(ref.expression) && ref.expression.text === fn.parent.expression.text) safe = false;
      if (!ts.isIdentifier(ref) || ref === decl.name || checker.getSymbolAtLocation(ref) !== symbol) return;
      const access = ref.parent, op = access.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
          !ts.isCallExpression(op) || op.expression !== access || op.questionDotToken ||
          op.arguments.some(ts.isSpreadElement) || ts.getContainingFunction(ref) !== fn) safe = false;
      else methods.add(access.name.text);
    });
    const key = binding.propertyName ?? binding.name;
    return safe && ts.isIdentifier(key) &&
      scope.requestRecord?.(filename, fn.parent.expression, name, owner.instance, [...methods], key.text);
  }
  // Point-in-time evidence for a single assertion, never a binding-wide
  // data classification. A later handoff cannot change a completed check.
  // Follow only direct field reads and same-block const aliases. Reject
  // captured references, including references in hoisted declarations.
  function orderedClientField(subject) {
    if (!scope?.requestRecord || diagnostics.length || subject.arguments.length !== 1 ||
        !ts.isIdentifier(subject.expression) || subject.questionDotToken) return false;
    function base(node) {
      while (ts.isPropertyAccessExpression(node) && !node.questionDotToken &&
          !['__proto__', 'constructor', 'prototype'].includes(node.name.text)) node = node.expression;
      return ts.isIdentifier(node) ? node : null;
    }
    const target = base(subject.arguments[0]);
    if (!target || target === subject.arguments[0]) return false;
    const fn = ts.getContainingFunction(target), block = fn?.body;
    if (!block || !ts.isBlock(block)) return false;
    function check(call) {
      if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 ||
          !ts.isIdentifier(call.expression)) return null;
      let access = call.parent;
      if (ts.isPropertyAccessExpression(access) && !access.questionDotToken && access.name.text === 'not')
        access = access.parent;
      if (!ts.isPropertyAccessExpression(access) || access.questionDotToken ||
          !['toBeTruthy','toBeDefined','toBeNull','toBeUndefined','toBeFalsy','toBe','toBeGreaterThanOrEqual'].includes(access.name.text))
        return null;
      const matcher = access.parent;
      if (!ts.isCallExpression(matcher) || matcher.expression !== access || matcher.questionDotToken ||
          !matcher.arguments.every(a => ts.isStringLiteralLike(a) || ts.isNumericLiteral(a) ||
            a.kind === ts.SyntaxKind.TrueKeyword || a.kind === ts.SyntaxKind.FalseKeyword) ||
          !ts.isExpressionStatement(matcher.parent) || matcher.parent.parent !== block) return null;
      const proof = scope.expression(filename, call.expression);
      return proof.complete && proof.kind === 'playwright-expect' ? matcher.parent : null;
    }
    const anchor = check(subject);
    if (!anchor) return false;
    let id = target, root;
    for (let depth = 0; depth < 12; depth++) {
      const s = checker.getSymbolAtLocation(id);
      const decl = s?.declarations?.length === 1 && s.declarations[0];
      if (!decl || decl.end >= id.getStart(source)) return false;
      if (ts.isBindingElement(decl)) { root = decl; break; }
      if (!ts.isVariableDeclaration(decl) || decl.parent.parent.parent !== block ||
          !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer || !ts.isIdentifier(decl.name)) return false;
      id = base(decl.initializer);
      if (!id) return false;
    }
    const variable = root?.parent.parent;
    if (!variable || !ts.isVariableDeclaration(variable) || !variable.initializer ||
        variable.parent.parent.parent !== block || !(variable.parent.flags & ts.NodeFlags.Const) ||
        !clientProjection(variable, root)) return false;
    let reached = false, safe = true, left = 64;
    function trace(name, depth) {
      const symbol = checker.getSymbolAtLocation(name);
      if (!symbol || depth > 12 || --left < 0 || isWritten(source, checker, symbol, { properties: true })) {
        safe = false; return;
      }
      walkLocal(source, symbol, name, ref => {
        if (!safe || ref === name || !ts.isIdentifier(ref)) return;
        if (ts.isShorthandPropertyAssignment(ref.parent) && checker.getShorthandAssignmentValueSymbol(ref.parent) === symbol) {
          safe = false; return;
        }
        if (checker.getSymbolAtLocation(ref) !== symbol) return;
        let line = ref;
        while (line) {
          if (ts.isFunctionLike(line) || ts.isClassLike(line) || ts.isModuleDeclaration(line)) { safe = false; return; }
          if (line.parent === block) break;
          line = line.parent;
        }
        if (!line || line.pos < variable.parent.parent.end) { safe = false; return; }
        if (line.pos >= anchor.end) return;
        if (ref === target) { reached = true; return; }
        let use = ref;
        while (ts.isPropertyAccessExpression(use.parent) && use.parent.expression === use &&
            !use.parent.questionDotToken) use = use.parent;
        const next = use.parent;
        if (ts.isVariableDeclaration(next) && next.initializer === use && ts.isIdentifier(next.name) &&
            next.parent.flags & ts.NodeFlags.Const && next.parent.declarations.length === 1 &&
            next.parent.parent === line && ts.isVariableStatement(line)) {
          trace(next.name, depth + 1); return;
        }
        if (!ts.isCallExpression(next) || next.arguments[0] !== use || check(next) !== line) safe = false;
      });
    }
    trace(root.name, 0);
    return safe && reached;
  }
  function boundData(symbol, declaration) {
    if (isWritten(source, checker, symbol, { properties: true, propertyOnly: true })) return false;
    let initial;
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
      const list = declaration.parent;
      if (ts.isForOfStatement(list.parent) && list.parent.initializer === list) {
        if (list.parent.awaitModifier || declaration.initializer) return false;
        initial = list.parent.expression;
      } else initial = declaration.initializer;
      if (!initial) return false;
      if (!(list.flags & ts.NodeFlags.Const)) {
        // Every write to a mutable binding must be a plain assignment of data.
        let writes = true;
        for (const item of identifierWrites()) {
          if (item.assignment && item.symbol === symbol &&
              (item.node.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !dataValue(item.node.right))) writes = false;
          if (item.unary && item.symbol === symbol) writes = false;
        }
        if (!writes || ts.isForOfStatement(list.parent)) return false;
      } else if (isWritten(source, checker, symbol)) return false;
      return dataValue(initial) && readOnlyBinding(symbol, declaration.name);
    }
    if (ts.isBindingElement(declaration) && !declaration.dotDotDotToken && ts.isIdentifier(declaration.name) &&
        !(declaration.propertyName && ts.isComputedPropertyName(declaration.propertyName))) {
      let root = declaration.parent;
      while (ts.isBindingElement(root.parent)) root = root.parent.parent;
      const variable = root.parent;
      if (!ts.isVariableDeclaration(variable) || !variable.initializer || !(variable.parent.flags & ts.NodeFlags.Const) ||
          isWritten(source, checker, symbol)) return false;
      return (dataValue(variable.initializer) || clientProjection(variable, declaration)) &&
        (!declaration.initializer || dataValue(declaration.initializer)) &&
        readOnlyBinding(symbol, declaration.name);
    }
    return false;
  }
  // The data proof reads only the callee's body, so the helper need not be
  // closed: a parameter is never plain data and never a proven receiver unless
  // the closed-helper rule proves it. The binding itself must be stable.
  function helperReturns(call) {
    const callee = unwrap(call.expression);
    if (!ts.isIdentifier(callee)) return null;
    const symbol = checker.getSymbolAtLocation(callee);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    // A const without initializer (a for-of binding) is not a function.
    const fn = declaration && ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const &&
      declaration.initializer && declaration.initializer === unwrap(declaration.initializer) ? declaration.initializer : declaration;
    if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !fn.body ||
        fn.modifiers?.some(item => item.kind === ts.SyntaxKind.DeclareKeyword) || isWritten(source, checker, symbol)) return null;
    if (!ts.isBlock(fn.body)) return { fn, values: [fn.body] };
    const values = [];
    (function returns(node) {
      if (node !== fn.body && (ts.isFunctionLike(node) || ts.isClassLike(node))) return;
      if (ts.isReturnStatement(node) && node.expression) values.push(node.expression);
      ts.forEachChild(node, returns);
    })(fn.body);
    return { fn, values };
  }
  // Response.ok() is a scalar only on an actual resolved Playwright response.
  // Keep this proof separate from scope's broader test.extend identity: an
  // extension can replace request with an arbitrary fixture.
  const activeResponses = new Set();
  function officialTest(node, namespace = false, depth = 0) {
    node = unwrap(node);
    if (depth > 16) return false;
    if (!namespace && ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'test')
      return officialTest(node.expression, true, depth + 1);
    if (!ts.isIdentifier(node)) return false;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || isWritten(source, checker, symbol, { properties: true })) return false;
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer &&
        declaration.parent.flags & ts.NodeFlags.Const) return officialTest(declaration.initializer, namespace, depth + 1);
    const imported = namespace ? ts.isNamespaceImport(declaration) : ts.isImportSpecifier(declaration) &&
      (declaration.propertyName || declaration.name).text === 'test' && !declaration.isTypeOnly;
    if (!imported) return false;
    let statement = declaration.parent;
    while (statement && !ts.isImportDeclaration(statement)) statement = statement.parent;
    return Boolean(statement && !statement.importClause?.isTypeOnly && ts.isStringLiteral(statement.moduleSpecifier) &&
      PLAYWRIGHT_TEST_MODULES.has(statement.moduleSpecifier.text) &&
      (typeof scope?.officialSpecifier !== 'function' || scope.officialSpecifier(filename, statement.moduleSpecifier.text)));
  }
  // A pinned helper can observe responses without exposing them. Restrict it
  // to a single listener registration and only primitive reads of its argument.
  function passiveContextObserver(context) {
    const call = context.parent;
    if (context.arguments.length || !ts.isCallExpression(call) || call.questionDotToken ||
        call.arguments.length !== 1 || call.arguments[0] !== context || !ts.isIdentifier(call.expression) ||
        !ts.isExpressionStatement(call.parent)) return false;
    const symbol = checker.getSymbolAtLocation(call.expression);
    const spec = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly ||
        isWritten(source, checker, symbol, { properties: true })) return false;
    const path = spec.parent.parent.parent.moduleSpecifier;
    if (!ts.isStringLiteral(path) || !path.text.startsWith('.')) return false;
    const target = scope.importedFunction?.(filename, path.text, (spec.propertyName ?? spec.name).text);
    if (!target || touchesPrototype(target.model.source)) return false;
    const { fn, model } = target;
    if (!ts.isFunctionDeclaration(fn) || fn.parameters.length !== 1 || fn.body?.statements.length !== 1) return false;
    const param = fn.parameters[0], line = fn.body.statements[0];
    if (param.initializer || param.dotDotDotToken || !ts.isIdentifier(param.name) || !ts.isExpressionStatement(line)) return false;
    const registration = line.expression;
    if (!ts.isCallExpression(registration) || registration.questionDotToken || registration.arguments.length !== 2) return false;
    const method = registration.expression, [event, listener] = registration.arguments;
    if (!ts.isPropertyAccessExpression(method) || method.questionDotToken || method.name.text !== 'on' ||
        !ts.isIdentifier(method.expression) || method.expression.text !== param.name.text ||
        !ts.isStringLiteral(event) || event.text !== 'response' || !ts.isArrowFunction(listener) ||
        listener.parameters.length !== 1) return false;
    const arg = listener.parameters[0];
    if (arg.initializer || arg.dotDotDotToken || !ts.isIdentifier(arg.name)) return false;
    const binding = model.checker.getSymbolAtLocation(arg.name);
    if (binding?.declarations?.length !== 1) return false;
    let safe = true;
    walk(listener.body, item => {
      if (ts.isWithStatement(item)) safe = false;
      if (!ts.isIdentifier(item)) return;
      if (['eval', 'arguments', param.name.text].includes(item.text)) safe = false;
      if (item.text !== arg.name.text) return;
      const field = item.parent, read = field.parent;
      if (model.checker.getSymbolAtLocation(item) !== binding || !ts.isPropertyAccessExpression(field) ||
          field.expression !== item || field.questionDotToken || !['status', 'url', 'ok', 'statusText'].includes(field.name.text) ||
          !ts.isCallExpression(read) || read.expression !== field || read.questionDotToken || read.arguments.length) safe = false;
    });
    return safe;
  }
  // A built-in fixture can be replaced through a shared reference even
  // without a visible property assignment. Permit const aliases and direct
  // method calls; passing, returning or storing the fixture is unresolved.
  const fixtureReads = new Map();
  function fixtureReadOnly(symbol, name, depth = 0, extraRead = null, responseSite = null) {
    const cache = extraRead || responseSite ? new Map() : fixtureReads;
    if (depth > 32) return false;
    if (cache.has(symbol)) return cache.get(symbol);
    cache.set(symbol, false);
    function use(node, wrappers = 0) {
      if (wrappers > 32) return false;
      const parent = node.parent;
      if (extraRead?.(node)) return true;
      if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent) ||
          ts.isSatisfiesExpression(parent)) return use(parent, wrappers + 1);
      if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name) &&
          parent.parent.flags & ts.NodeFlags.Const) {
        const alias = checker.getSymbolAtLocation(parent.name);
        return Boolean(alias && !isWritten(source, checker, alias, { properties: true }) &&
          fixtureReadOnly(alias, parent.name, depth + 1, null, responseSite));
      }
      if (ts.isCallExpression(parent) && parent.arguments[0] === node &&
          scope.requestHelper?.(filename, parent)) return true;
      // page.keyboard.press() is also a direct method call. The properties
      // cannot escape or become a mutable container along the way.
      if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
          parent.expression === node && !parent.questionDotToken) {
        const call = parent.parent;
        // A sibling waiter or listener can receive the same response,
        // including through a const alias of the page.
        if (responseSite && ts.isCallExpression(call) && call.expression === parent && call !== responseSite) {
          const method = member(parent)?.name;
          if (method === 'context') {
            if (passiveContextObserver(call)) return true;
            const field = call.parent, read = field.parent;
            return !call.arguments.length && ts.isPropertyAccessExpression(field) && field.expression === call &&
              !field.questionDotToken && ['cookies', 'storageState'].includes(field.name.text) &&
              ts.isCallExpression(read) && read.expression === field && !read.questionDotToken;
          }
          if (!method || ['waitForResponse', 'on', 'once', 'addListener', 'prependListener',
            'prependOnceListener', 'waitForEvent'].includes(method)) return false;
        }
        if (ts.isCallExpression(call) && call.expression === parent && !call.questionDotToken) return true;
        return use(parent, wrappers + 1);
      }
      return false;
    }
    let safe = true;
    walkLocal(source, symbol, name, node => {
      if (!safe || !ts.isIdentifier(node) || node === name) return;
      if (checker.getSymbolAtLocation(node) !== symbol &&
          !(ts.isShorthandPropertyAssignment(node.parent) && checker.getShorthandAssignmentValueSymbol(node.parent) === symbol)) return;
      if (!use(node)) safe = false;
    });
    cache.set(symbol, safe);
    return safe;
  }
  function officialFixture(node, fixture, depth = 0, extraRead = null, responseSite = null) {
    node = unwrap(node);
    if (depth > 16 || !ts.isIdentifier(node)) return false;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || isWritten(source, checker, symbol, { properties: true })) return false;
    if (!fixtureReadOnly(symbol, declaration.name, 0, extraRead, responseSite)) return false;
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer &&
        declaration.parent.flags & ts.NodeFlags.Const) return officialFixture(declaration.initializer, fixture, depth + 1, null, responseSite);
    if (!ts.isBindingElement(declaration) || declaration.dotDotDotToken || declaration.initializer ||
        !ts.isIdentifier(declaration.name) || declaration.propertyName && !ts.isIdentifier(declaration.propertyName) &&
          !ts.isStringLiteral(declaration.propertyName) || (declaration.propertyName || declaration.name).text !== fixture) return false;
    const pattern = declaration.parent, parameter = pattern.parent, callback = parameter.parent;
    if (!ts.isObjectBindingPattern(pattern) || !ts.isParameter(parameter) || parameter.initializer ||
        !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.parameters[0] !== parameter ||
        !ts.isCallExpression(callback.parent) || callback.parent.arguments.at(-1) !== callback || callback.parent.questionDotToken) return false;
    let registration = unwrap(callback.parent.expression);
    if (registration.questionDotToken) return false;
    const access = member(registration);
    if (access && FIXTURE_REGISTRATIONS.has(access.name)) {
      registration = unwrap(access.object);
      const inner = member(registration);
      if (access.name === 'only' && inner?.name === 'fail' && !registration.questionDotToken) registration = unwrap(inner.object);
    }
    if (responseSite && pattern.elements.some(item => item !== declaration &&
        (item.dotDotDotToken || !ts.isIdentifier(item.propertyName || item.name) ||
         ['page', 'context'].includes((item.propertyName || item.name).text)))) return false;
    if (!officialTest(registration)) {
      if (fixture !== 'request' || useOverride(fixture)) return false;
      // Any siblings must come from the same checked scalar extension.
      // A second request alias could mutate the shared context.
      const siblings = new Set();
      for (const item of pattern.elements) {
        if (item === declaration) continue;
        const key = item.propertyName ?? item.name;
        if (item.dotDotDotToken || item.initializer || !ts.isIdentifier(item.name) ||
            !ts.isIdentifier(key) || key.text === fixture || siblings.has(key.text) ||
            useOverride(key.text)) return false;
        siblings.add(key.text);
      }
      if (hasDynamicLexicalScope() || !scope.inheritsRequest?.(filename, registration, [...siblings])) return false;
      const value = provenance(node);
      return value.complete && value.kind === fixture;
    }
    // test.use can override a built-in fixture without creating an extension.
    // Literal options that do not name this fixture (e.g. baseURL) are safe.
    let overridden = false;
    walk(source, node => {
      const access = ts.isCallExpression(node) && member(node.expression);
      if (!access || access.name !== 'use' || !officialTest(access.object)) return;
      const options = node.arguments.length === 1 && unwrap(node.arguments[0]);
      if (!options || !ts.isObjectLiteralExpression(options) || !options.properties.every(item =>
        (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) &&
        (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text !== fixture)) overridden = true;
    });
    // ... and so can test.use() in a module imported for its side effects.
    if (!overridden && typeof scope?.sideEffectUse === 'function' && scope.sideEffectUse(filename, fixture)) overridden = true;
    return !overridden;
  }
  // Reject escaped response/promise bindings: an unknown function could
  // replace ok() through a shared reference. Stable aliases and awaiting a
  // promise preserve identity; official zero-argument reads consume it.
  const RESPONSE_READS = new Set(['ok', 'status', 'statusText', 'url', 'headers', 'allHeaders', 'headersArray',
    'body', 'text', 'json', 'finished', 'fromServiceWorker']);
  // A local consumer may inspect headers, but must never obtain a
  // writable alias of the response (including via arguments).
  function passiveConsumer(call) {
    if (!ts.isIdentifier(call.expression) || call.questionDotToken || call.arguments.some(ts.isSpreadElement) ||
        hasDynamicLexicalScope()) return false;
    const callee = checker.getSymbolAtLocation(call.expression);
    const decl = callee?.declarations?.length === 1 && callee.declarations[0];
    if (!decl) return false;
    let fn = decl;
    if (ts.isVariableDeclaration(decl)) {
      // The response is passed only to this local immutable arrow, never
      // to an imported reader or a callback chosen at runtime.
      const owner = ts.getContainingFunction(decl);
      if (!owner || !ts.isIdentifier(decl.name) || !decl.initializer || !ts.isArrowFunction(decl.initializer) ||
          decl.end >= call.pos || ts.getContainingFunction(call) !== owner || call.arguments.length !== 1 ||
          decl.initializer.parameters.length !== 1 || !ts.isVariableDeclarationList(decl.parent) ||
          !(decl.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(decl.parent.parent) ||
          decl.parent.parent.parent !== owner.body || !stablePrototypes()) return false;
      fn = decl.initializer;
    } else if (!ts.isFunctionDeclaration(decl) || decl.parent !== source) return false;
    if (!fn.parameters.length ||
        !helperFunction(fn)?.calls.includes(call) || fn.parameters.some(p => p.initializer || p.dotDotDotToken ||
          !ts.isIdentifier(p.name) || p.name.text === 'this')) return false;
    const first = fn.parameters[0], symbol = checker.getSymbolAtLocation(first.name);
    if (symbol?.declarations?.length !== 1 || symbol.declarations[0] !== first) return false;
    let safe = true;
    walk(fn, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === first.name) return;
      if (ref.text === 'arguments') { safe = false; return; }
      const access = ref.parent;
      if (checker.getSymbolAtLocation(ref) !== symbol &&
          !(ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)) return;
      safe = ts.isPropertyAccessExpression(access) && access.expression === ref && !access.questionDotToken &&
        RESPONSE_READS.has(access.name.text) && ts.isCallExpression(access.parent) &&
        access.parent.expression === access && !access.parent.questionDotToken && !access.parent.arguments.length;
    });
    return safe;
  }
  const responseReads = new Map();
  function responseReadOnly(symbol, name, depth = 0) {
    if (depth > 32) return false;
    if (responseReads.has(symbol)) return responseReads.get(symbol);
    responseReads.set(symbol, false);
    function use(node, wrappers = 0) {
      if (wrappers > 32) return false;
      const parent = node.parent;
      if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent) ||
          ts.isSatisfiesExpression(parent) || ts.isAwaitExpression(parent)) return use(parent, wrappers + 1);
      if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name) &&
          parent.parent.flags & ts.NodeFlags.Const) {
        const alias = checker.getSymbolAtLocation(parent.name);
        return Boolean(alias && !isWritten(source, checker, alias, { properties: true }) && responseReadOnly(alias, parent.name, depth + 1));
      }
      const access = member(parent);
      const call = parent?.parent;
      if (ts.isCallExpression(parent) && parent.arguments[0] === node && passiveConsumer(parent)) return true;
      // Playwright's expect() only reads its subject (toBeOK, toBeTruthy, ...).
      if (ts.isCallExpression(parent) && parent.arguments.length === 1 && parent.arguments[0] === node && !parent.questionDotToken) {
        const callee = scope.expression(filename, parent.expression);
        return callee.complete && callee.kind === 'playwright-expect';
      }
      return Boolean(access && access.object === node && RESPONSE_READS.has(access.name) && !parent.questionDotToken &&
        ts.isCallExpression(call) && call.expression === parent && !call.questionDotToken && !call.arguments.length);
    }
    let safe = true;
    walkLocal(source, symbol, name, node => {
      if (!safe || !ts.isIdentifier(node) || node === name) return;
      if (checker.getSymbolAtLocation(node) !== symbol &&
          !(ts.isShorthandPropertyAssignment(node.parent) && checker.getShorthandAssignmentValueSymbol(node.parent) === symbol)) return;
      if (!use(node)) safe = false;
    });
    responseReads.set(symbol, safe);
    return safe;
  }
  // waitForRequest passes the very same Request to its predicate.
  // A predicate that can store it or replace postDataJSON leaves the
  // captured value open, even if the resulting promise is only awaited.
  function requestMatcher(node) {
    return passiveMatcher(node, ['method', 'postData', 'url', 'resourceType']);
  }
  // waitForResponse also exposes the object later returned by the promise.
  // A predicate may overwrite ok() or leak the response before resolution.
  function passiveMatcher(node, reads) {
    if (ts.isStringLiteral(node) || ts.isRegularExpressionLiteral(node)) return true;
    if (!ts.isArrowFunction(node) || node.parameters.length !== 1 || ts.isBlock(node.body)) return false;
    const param = node.parameters[0];
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return false;
    const symbol = checker.getSymbolAtLocation(param.name);
    if (!symbol || symbol.declarations?.length !== 1) return false;
    let safe = true;
    walk(node.body, item => {
      if (!safe || !ts.isIdentifier(item) || item.text !== param.name.text) return;
      const access = item.parent, call = access.parent;
      if (checker.getSymbolAtLocation(item) !== symbol ||
          !ts.isPropertyAccessExpression(access) || access.expression !== item || access.questionDotToken ||
          !reads.includes(access.name.text) ||
          !ts.isCallExpression(call) || call.expression !== access || call.questionDotToken ||
          call.arguments.length) { safe = false; return; }
      // Request.response() can expose the original Response again.
      if (access.name.text === 'request') {
        const field = call.parent, read = field.parent;
        if (!ts.isPropertyAccessExpression(field) || field.expression !== call || field.questionDotToken ||
            !['method', 'url', 'resourceType'].includes(field.name.text) ||
            !ts.isCallExpression(read) || read.expression !== field || read.questionDotToken ||
            read.arguments.length) safe = false;
      }
    });
    return safe;
  }
  // Trace a single-use chain of const bindings backwards through await.
  // Neither the request nor its promise may have another consumer.
  function requestViewArgument(arg, later) {
    const site = arg.parent;
    let construct = site;
    if (ts.isCallExpression(site) && ts.isIdentifier(site.expression) && !site.questionDotToken &&
        site.arguments.length === 1 && site.arguments[0] === arg) {
      const binding = singleVariable(site.expression);
      const factory = binding?.initializer;
      if (!factory || !(binding.parent.flags & ts.NodeFlags.Const) || !ts.isArrowFunction(factory) ||
          factory.modifiers?.length || factory.parameters.length !== 1 || !ts.isNewExpression(factory.body)) return false;
      const parameter = factory.parameters[0];
      construct = factory.body;
      const first = construct.arguments?.[0];
      if (!first || !ts.isIdentifier(first) || !ts.isIdentifier(parameter.name) || parameter.initializer ||
          parameter.dotDotDotToken || checker.getSymbolAtLocation(first)?.declarations?.[0] !== parameter ||
          isWritten(source, checker, checker.getSymbolAtLocation(site.expression), { properties: true })) return false;
    } else if (!ts.isNewExpression(site) || site.arguments?.[0] !== arg) return false;
    const options = construct.arguments.slice(1);
    if (!options.every(value => {
      if (ts.isIdentifier(value)) {
        const binding = singleVariable(value);
        if (!binding?.initializer || !(binding.parent.flags & ts.NodeFlags.Const) ||
            binding.parent.parent.modifiers?.length || binding.end >= value.getStart(source) ||
            !ts.isIdentifier(construct.expression)) return false;
        const symbol = checker.getSymbolAtLocation(value), owner = checker.getSymbolAtLocation(construct.expression);
        if (!owner || isWritten(source, checker, symbol, { properties: true })) return false;
        let stable = true;
        walkLocal(source, symbol, binding.name, ref => {
          if (!stable || !ts.isIdentifier(ref) || ref === binding.name) return;
          const parent = ref.parent;
          if (ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === symbol)
            stable = false;
          if (checker.getSymbolAtLocation(ref) !== symbol) return;
          if (!ts.isNewExpression(parent) || parent.arguments?.indexOf(ref) !== construct.arguments.indexOf(value) ||
              checker.getSymbolAtLocation(parent.expression) !== owner) stable = false;
        });
        if (!stable) return false;
        value = binding.initializer;
      }
      return ts.isObjectLiteralExpression(value) && value.properties.every(p =>
        ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text !== '__proto__' &&
        ts.isStringLiteralLike(p.initializer));
    })) return false;
    const decl = site.parent;
    if (!ts.isVariableDeclaration(decl) || decl.initializer !== site || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const)) return false;
    const info = scope.constructed?.(filename, construct);
    if (!info) return false;
    const uses = [];
    const symbol = checker.getSymbolAtLocation(decl.name);
    if (!symbol || isWritten(source, checker, symbol, { properties: true })) return false;
    let safe = true;
    walkLocal(source, symbol, decl.name, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === decl.name) return;
      const access = ref.parent;
      if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
          !ts.isCallExpression(access.parent) || access.parent.expression !== access || access.parent.questionDotToken ||
          info.own.get(access.name.text)?.[0].kind !== 'method') { safe = false; return; }
      if (later(ref)) return;
      let call = access.parent;
      if (ts.isAwaitExpression(call.parent) && ts.isExpressionStatement(call.parent.parent)) {
        // Preserve argument evidence per call, since a for-of over an
        // arbitrary iterable may run callbacks before the next UI read.
        const records = call.arguments.map(arg => ts.isArrayLiteralExpression(arg) &&
          arg.elements.every(row => ts.isObjectLiteralExpression(row) && row.properties.every(p =>
            ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text !== '__proto__' &&
            (ts.isStringLiteralLike(p.initializer) || ts.isNumericLiteral(p.initializer) ||
             p.initializer.kind === ts.SyntaxKind.TrueKeyword || p.initializer.kind === ts.SyntaxKind.FalseKeyword))));
        uses.push([access.name.text, 'action', records]);
        return;
      }
      while (ts.isPropertyAccessExpression(call.parent) && !call.parent.questionDotToken &&
          (LOCATORS.has(call.parent.name.text) || REFINEMENTS.has(call.parent.name.text)) &&
          ts.isCallExpression(call.parent.parent) && !call.parent.parent.questionDotToken) call = call.parent.parent;
      const action = call.parent;
      if (ts.isPropertyAccessExpression(action) && !action.questionDotToken && action.name.text === 'click' &&
          ts.isCallExpression(action.parent) && action.parent.expression === action && !action.parent.questionDotToken &&
          !action.parent.arguments.length && ts.isAwaitExpression(action.parent.parent) &&
          ts.isExpressionStatement(action.parent.parent.parent)) {
        uses.push([access.name.text, 'locator']);
        return;
      }
      const check = call.parent;
      let matcher = check.parent;
      if (ts.isPropertyAccessExpression(matcher) && matcher.name.text === 'not' && !matcher.questionDotToken)
        matcher = matcher.parent;
      if (!ts.isCallExpression(check) || check.questionDotToken || check.arguments.length !== 1 ||
          check.arguments[0] !== call || !ts.isIdentifier(check.expression) || customMatchers() ||
          expression(check.expression).kind !== 'expect' || !ts.isPropertyAccessExpression(matcher) ||
          !['toBeVisible', 'toHaveValue'].includes(matcher.name.text) || !ts.isCallExpression(matcher.parent) ||
          matcher.parent.expression !== matcher || !ts.isAwaitExpression(matcher.parent.parent) ||
          !ts.isExpressionStatement(matcher.parent.parent.parent)) safe = false;
      uses.push([access.name.text, 'locator']);
    });
    return safe && scope.requestView?.(info, uses, options.length);
  }
  // A completed navigation helper cannot retain the Page if each use
  // belongs to a checked page object, built-in matcher or load-state wait.
  function requestNavigation(arg) {
    const site = arg.parent;
    if (!ts.isCallExpression(site) || site.questionDotToken || site.arguments.length !== 1 ||
        site.arguments[0] !== arg || !ts.isIdentifier(site.expression) ||
        !ts.isAwaitExpression(site.parent) || !ts.isExpressionStatement(site.parent.parent)) return false;
    const fn = checker.getSymbolAtLocation(site.expression)?.declarations?.[0];
    if (!fn || !ts.isFunctionDeclaration(fn) || !helperFunction(fn)?.calls.includes(site) ||
        !fn.modifiers?.some(mod => mod.kind === ts.SyntaxKind.AsyncKeyword) || fn.parameters.length !== 1) return false;
    const param = fn.parameters[0];
    if (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer) return false;
    const isPage = ref => ts.isIdentifier(ref) && checker.getSymbolAtLocation(ref)?.declarations?.[0] === param;
    const views = new Set();
    const isView = ref => ts.isIdentifier(ref) && views.has(checker.getSymbolAtLocation(ref));
    function literal(expr, depth = 0) {
      return depth < 8 && (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) ||
        ts.isRegularExpressionLiteral(expr) || expr.kind === ts.SyntaxKind.TrueKeyword ||
        expr.kind === ts.SyntaxKind.FalseKeyword || ts.isObjectLiteralExpression(expr) &&
        expr.properties.every(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) &&
          p.name.text !== '__proto__' && literal(p.initializer, depth + 1)));
    }
    function query(expr, depth = 0) {
      if (depth > 12 || !ts.isCallExpression(expr) || expr.questionDotToken ||
          !expr.arguments.every(item => literal(item))) return false;
      const op = expr.expression;
      return ts.isPropertyAccessExpression(op) && !op.questionDotToken && (isView(op.expression) ||
        LOCATORS.has(op.name.text) && isPage(op.expression) ||
        (LOCATORS.has(op.name.text) || REFINEMENTS.has(op.name.text)) && query(op.expression, depth + 1));
    }
    return fn.body.statements.every(line => {
      if (ts.isVariableStatement(line)) {
        const list = line.declarationList, decl = list.declarations[0], init = decl.initializer;
        if (!(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1 || !ts.isIdentifier(decl.name) ||
            !init || !(ts.isCallExpression(init) || ts.isNewExpression(init)) || !init.arguments?.length ||
            !isPage(init.arguments[0]) || !requestViewArgument(init.arguments[0], () => false)) return false;
        const symbol = checker.getSymbolAtLocation(decl.name);
        if (!symbol || symbol.declarations?.length !== 1) return false;
        views.add(symbol);
        return true;
      }
      if (!ts.isExpressionStatement(line) || !ts.isAwaitExpression(line.expression)) return false;
      const call = line.expression.expression;
      if (!ts.isCallExpression(call) || call.questionDotToken || !call.arguments.every(item => literal(item))) return false;
      const op = call.expression;
      if (!ts.isPropertyAccessExpression(op) || op.questionDotToken) return false;
      if (isView(op.expression)) return true; // All uses checked at the declaration.
      if (isPage(op.expression)) return op.name.text === 'waitForLoadState';
      const check = op.expression;
      if (!ts.isCallExpression(check) || check.questionDotToken || check.arguments.length !== 1 ||
          !ts.isIdentifier(check.expression) || customMatchers() || expression(check.expression).kind !== 'expect') return false;
      return isPage(check.arguments[0]) ? op.name.text === 'toHaveURL' :
        ['toHaveValue', 'toBeVisible', 'toBeEnabled', 'toBeDisabled'].includes(op.name.text) && query(check.arguments[0]);
    });
  }
  function requestBody(call) {
    if (call.arguments.length || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || call.expression.name.text !== 'postDataJSON' ||
        hasDynamicLexicalScope()) return false;
    // Expression provenance can follow an initializer independently of
    // dataBinding. Require the selected payload itself to stay read-only.
    let payload = call;
    while (ts.isPropertyAccessExpression(payload.parent) && payload.parent.expression === payload ||
           ts.isParenthesizedExpression(payload.parent)) payload = payload.parent;
    const target = payload.parent;
    if (ts.isVariableDeclaration(target) && target.initializer === payload &&
        ts.isIdentifier(target.name) && target.parent.flags & ts.NodeFlags.Const) {
      const symbol = checker.getSymbolAtLocation(target.name);
      if (!symbol || isWritten(source, checker, symbol, { properties: true }) ||
          !readOnlyBinding(symbol, target.name)) return false;
    } else if (!ts.isCallExpression(target) || target.arguments[0] !== payload ||
               !ts.isIdentifier(target.expression) || target.expression.text !== 'expect') return false;
    let current = unwrap(call.expression.expression), awaited = false;
    for (let depth = 0; depth < 16; depth++) {
      if (ts.isAwaitExpression(current)) {
        awaited = true;
        current = unwrap(current.expression);
        continue;
      }
      if (!ts.isIdentifier(current)) break;
      const symbol = checker.getSymbolAtLocation(current);
      const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
      if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
          !decl.initializer || !(decl.parent.flags & ts.NodeFlags.Const) ||
          decl.end >= current.getStart(source) || isWritten(source, checker, symbol, { properties: true })) return false;
      let escaped = false;
      walkLocal(source, symbol, decl.name, item => {
        if (item === current || item === decl.name || !ts.isIdentifier(item)) return;
        if (checker.getSymbolAtLocation(item) === symbol || ts.isShorthandPropertyAssignment(item.parent) &&
            checker.getShorthandAssignmentValueSymbol(item.parent) === symbol) escaped = true;
      });
      if (escaped) return false;
      current = unwrap(decl.initializer);
    }
    if (!awaited || !ts.isCallExpression(current) || current.questionDotToken ||
        !ts.isPropertyAccessExpression(current.expression) || current.expression.questionDotToken ||
        current.expression.name.text !== 'waitForRequest' || current.arguments.length < 1 ||
        current.arguments.length > 2 || !requestMatcher(current.arguments[0]) ||
        current.arguments.length === 2 && !plainLiteral(current.arguments[1])) return false;
    const page = current.expression.expression;
    if (!ts.isIdentifier(page)) return false;
    // A second listener or route could mutate the same Request. Limit
    // concurrent Page uses to locator creation and discarded navigations.
    const symbol = checker.getSymbolAtLocation(page);
    const binding = symbol?.declarations?.[0];
    if (!binding || !ts.isBindingElement(binding) || !binding.parent.elements.every(item =>
        item === binding || !item.dotDotDotToken && ts.isIdentifier(item.propertyName || item.name) &&
        (item.propertyName || item.name).text === 'request')) return false;
    // In a straight-line fixture body, a later statement cannot change a
    // JSON value already captured. Never use text order across callbacks,
    // loops, class bodies or function declarations.
    const callback = binding.parent.parent.parent;
    const captured = ts.isVariableDeclaration(target) && target.parent.parent;
    function later(ref) {
      if (!captured || !ts.isVariableStatement(captured) || captured.parent !== callback.body ||
          !ts.isBlock(callback.body) || ref.pos < captured.end) return false;
      for (let item = ref.parent; item && item !== callback.body; item = item.parent) {
        if (ts.isFunctionLike(item) || ts.isClassLike(item) || ts.isModuleDeclaration(item)) return false;
        if (item.parent === callback.body) return item.pos >= captured.end;
      }
      return false;
    }
    const views = new Map();
    function isolatedUse(ref) {
      if (!views.has(ref)) views.set(ref, later(ref) || requestViewArgument(ref, later) || requestNavigation(ref));
      return views.get(ref);
    }
    if (!officialFixture(page, 'page', 0, isolatedUse)) return false;
    let exclusive = true;
    walkLocal(source, symbol, binding.name, item => {
      if (item === page || item === binding.name || !ts.isIdentifier(item) ||
          checker.getSymbolAtLocation(item) !== symbol) return;
      if (isolatedUse(item)) return;
      const access = item.parent, use = access.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== item ||
          !ts.isCallExpression(use) || use.expression !== access ||
          !(LOCATORS.has(access.name.text) || access.name.text === 'url' && !use.arguments.length || access.name.text === 'goto' &&
            ts.isAwaitExpression(use.parent) && ts.isExpressionStatement(use.parent.parent))) exclusive = false;
    });
    if (!exclusive) return false;
    const value = provenance(page);
    return value.complete && value.kind === 'page';
  }
  // A pinned async setup can forward the Page once to a local function.
  // Check every Page and Route use. A response listener, a frame lookup
  // through request(), or a captured alias can replace the response reader.
  function routeOnlySetup(ref, owner) {
    const call = ref.parent;
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.questionDotToken ||
        call.arguments.length !== 1 || call.arguments[0] !== ref || !ts.isAwaitExpression(call.parent) ||
        !ts.isExpressionStatement(call.parent.parent) || call.parent.parent.parent !== owner.body) return false;
    const symbol = checker.getSymbolAtLocation(call.expression);
    const spec = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly ||
        isWritten(source, checker, symbol, { properties: true })) return false;
    const path = spec.parent.parent.parent.moduleSpecifier;
    if (!ts.isStringLiteral(path) || !path.text.startsWith('.')) return false;
    const target = scope.importedFunction?.(filename, path.text, (spec.propertyName ?? spec.name).text);
    if (!target || touchesPrototype(target.model.source)) return false;
    const { model, file } = target;
    function invocation(id) {
      const access = id.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== id || access.questionDotToken) return null;
      const op = access.parent;
      return ts.isCallExpression(op) && op.expression === access && !op.questionDotToken &&
        ts.isAwaitExpression(op.parent) && ts.isExpressionStatement(op.parent.parent) ? op : null;
    }
    function fulfillment(handler) {
      if (!ts.isArrowFunction(handler) || handler.parameters.length !== 1 || !ts.isBlock(handler.body)) return false;
      const arg = handler.parameters[0];
      if (!ts.isIdentifier(arg.name) || arg.initializer || arg.dotDotDotToken) return false;
      let count = 0, valid = true;
      walk(handler.body, item => {
        if (!ts.isIdentifier(item) || item.text !== arg.name.text) return;
        const op = invocation(item);
        if (!op || op.expression.name.text !== 'fulfill' || op.arguments.length !== 1 ||
            !ts.isObjectLiteralExpression(op.arguments[0]) || ts.getContainingFunction(item) !== handler) valid = false;
        count++;
      });
      return valid && count > 0;
    }
    function inspect(fn, forward) {
      if (!ts.isFunctionDeclaration(fn) || !fn.body || fn.asteriskToken || fn.parent !== model.source ||
          !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
          ![1, 2].includes(fn.parameters.length) || fn.parameters.some(p => !ts.isIdentifier(p.name) || p.dotDotDotToken)) return false;
      const [param, config] = fn.parameters;
      if (param.initializer || !officialType(param.type, 'Page', model.checker, file) ||
          config && (config.name.text === param.name.text || config.initializer &&
            (!ts.isObjectLiteralExpression(config.initializer) || config.initializer.properties.length))) return false;
      let valid = true, uses = 0;
      walk(fn.body, item => {
        if (!valid || !ts.isIdentifier(item)) return;
        if (item.text === 'eval' || item.text === 'arguments') { valid = false; return; }
        if (item.text !== param.name.text) return;
        uses++;
        const op = invocation(item);
        if (op && op.expression.name.text === 'route' && op.parent.parent.parent === fn.body &&
            op.arguments.length === 2 && ts.isStringLiteralLike(op.arguments[0]) && fulfillment(op.arguments[1])) return;
        const nested = item.parent;
        if (!forward || fn.body.statements.length !== 1 || !ts.isCallExpression(nested) || nested.questionDotToken ||
            !ts.isIdentifier(nested.expression) || nested.arguments[0] !== item || nested.arguments.length > 2 ||
            nested.arguments.length === 2 && !ts.isObjectLiteralExpression(nested.arguments[1]) ||
            !ts.isAwaitExpression(nested.parent) || !ts.isExpressionStatement(nested.parent.parent) ||
            nested.parent.parent.parent !== fn.body) { valid = false; return; }
        const local = model.checker.getSymbolAtLocation(nested.expression);
        valid = local?.declarations?.length === 1 && !isWritten(model.source, model.checker, local, { properties: true }) &&
          inspect(local.declarations[0], false);
      });
      return valid && uses > 0;
    }
    return inspect(target.fn, true);
  }
  function mockedResponsePage(id, responseSite) {
    const owner = ts.getContainingFunction(id);
    if (!owner || !ts.isArrowFunction(owner) || !ts.isIdentifier(id) || hasDynamicLexicalScope() ||
        touchesPrototype(source) || !isolatedBuiltin('Promise')) return false;
    const symbol = checker.getSymbolAtLocation(id);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isBindingElement(decl) || decl.parent.parent !== owner.parameters[0]) return false;
    let safe = true;
    const setups = new Set();
    walkLocal(source, symbol, decl.name, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === decl.name) return;
      const parent = ref.parent;
      if (ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === symbol) safe = false;
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      if (ts.getContainingFunction(ref) !== owner) { safe = false; return; }
      if (ts.isPropertyAccessExpression(parent) && parent.expression === ref && !parent.questionDotToken &&
          (parent.parent === responseSite || parent.name.text === 'goto') && ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent && !parent.parent.questionDotToken && parent.parent.arguments.length === 1 &&
          ts.isStringLiteralLike(parent.parent.arguments[0])) return;
      if (ref.end < id.pos && routeOnlySetup(ref, owner)) setups.add(ref);
      else safe = false;
    });
    return safe && setups.size > 0 && officialFixture(id, 'page', 0, ref => setups.has(ref));
  }
  function responseValue(node, awaited = false) {
    node = unwrap(node);
    if (activeResponses.has(node) || activeResponses.size >= 32) return false;
    activeResponses.add(node);
    try {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
        // A positional destructure from a literal Promise.all preserves
        // each response's provenance. No inference from adjacent slots.
        if (declaration && ts.isBindingElement(declaration) && ts.isArrayBindingPattern(declaration.parent) &&
            ts.isIdentifier(declaration.name) && !declaration.initializer && !declaration.dotDotDotToken) {
          const pattern = declaration.parent, decl = pattern.parent;
          if (!ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const) ||
              !decl.initializer || !ts.isAwaitExpression(decl.initializer)) return false;
          const call = unwrap(decl.initializer.expression);
          const method = ts.isCallExpression(call) && !call.questionDotToken && call.arguments.length === 1 &&
            ts.isPropertyAccessExpression(call.expression) && !call.expression.questionDotToken && member(call.expression);
          if (!method || method.name !== 'all' || !pureGlobal(method.object, new Set(['Promise']))) return false;
          const list = unwrap(call.arguments[0]), index = pattern.elements.indexOf(declaration);
          return ts.isArrayLiteralExpression(list) && index >= 0 && index < list.elements.length &&
            !list.elements.some(ts.isSpreadElement) && !isWritten(source, checker, symbol, { properties: true }) &&
            responseReadOnly(symbol, declaration.name) && responseValue(list.elements[index], true);
        }
        return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) &&
          declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const &&
          !isWritten(source, checker, symbol, { properties: true }) && responseReadOnly(symbol, declaration.name) &&
          responseValue(declaration.initializer, awaited));
      }
      if (ts.isAwaitExpression(node)) return responseValue(node.expression, true);
      if (!awaited || !ts.isCallExpression(node) || node.questionDotToken || node.expression.questionDotToken ||
          node.arguments.some(ts.isSpreadElement)) return false;
      const access = member(node.expression);
      if (!access) return Boolean(scope.requestHelper?.(filename, node)?.response && apiContext(node.arguments[0]));
      if (REQUEST_METHODS.has(access.name) && apiContext(access.object)) return true;
      if (access.name !== 'waitForResponse' || !node.arguments.length || node.arguments.length > 2 ||
          hasDynamicLexicalScope() || touchesPrototype(source) || !passiveMatcher(node.arguments[0], ['url', 'status', 'statusText', 'ok', 'request']) ||
          !officialFixture(access.object, 'page', 0, null, node) && !mockedResponsePage(access.object, node)) return false;
      const owner = provenance(access.object);
      return owner.complete && owner.kind === 'page';
    } finally { activeResponses.delete(node); }
  }
  // An APIRequestContext: the official request fixture, `page.request` or
  // `context.request` of a proven Page/BrowserContext, or an unwritten,
  // read-only const from `await request.newContext()` on the official
  // package export.
  // A request handed to a private helper may also be passed to siblings.
  // Trace every use of the shared context down to direct API calls, then
  // check every origin of the parameter whose response we are analyzing.
  const requestUses = new Map();
  function privateRequest(fn) {
    if (!ts.isFunctionDeclaration(fn) || fn.parent !== source || !fn.parameters.length ||
        fn.parameters.some(p => p.initializer || p.dotDotDotToken || !ts.isIdentifier(p.name) ||
          p.name.text === 'this') || !helperFunction(fn)) return null;
    return fn.parameters[0];
  }
  function contextUses(binding, depth = 0) {
    if (depth > 12) return false;
    if (requestUses.has(binding)) return requestUses.get(binding);
    requestUses.set(binding, false);
    const symbol = checker.getSymbolAtLocation(binding.name);
    if (!symbol || symbol.declarations?.length !== 1 || symbol.declarations[0] !== binding) return false;
    const owner = ts.isParameter(binding) ? binding.parent : binding.parent.parent.parent;
    let safe = true;
    walk(owner, item => {
      if (!safe || !ts.isIdentifier(item) || item === binding.name) return;
      if (item.text === 'arguments') { safe = false; return; }
      const parent = item.parent;
      if (checker.getSymbolAtLocation(item) !== symbol &&
          !(ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === symbol)) return;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === item && !parent.questionDotToken &&
          REQUEST_METHODS.has(parent.name.text) && ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent && !parent.parent.questionDotToken) return;
      if (ts.isCallExpression(parent) && !parent.questionDotToken && parent.arguments[0] === item &&
          !parent.arguments.some(ts.isSpreadElement) && ts.isIdentifier(parent.expression)) {
        const callee = checker.getSymbolAtLocation(parent.expression);
        const fn = callee?.declarations?.length === 1 && callee.declarations[0];
        const next = fn && privateRequest(fn);
        if (next && contextUses(next, depth + 1)) return;
      }
      safe = false;
    });
    requestUses.set(binding, safe);
    return safe;
  }
  // A positional read is data only when the container comes straight from
  // the helper and neither it nor the element can escape before the check.
  function indexedReplyCall(result, subject) {
    const value = unwrap(result.initializer);
    if (ts.isPropertyAccessExpression(value) &&
        ['constructor','prototype','__proto__'].includes(value.name.text)) return null;
    const read = ts.isPropertyAccessExpression(value) ? value.expression : value;
    if (!ts.isElementAccessExpression(read) || read.questionDotToken || !ts.isIdentifier(read.expression) ||
        !ts.isNumericLiteral(read.argumentExpression) || !/^\d+$/.test(read.argumentExpression.text)) return null;
    const sym = checker.getSymbolAtLocation(read.expression);
    const part = sym?.declarations?.length === 1 && sym.declarations[0];
    if (!part || !ts.isBindingElement(part) || part.initializer || part.dotDotDotToken ||
        !ts.isObjectBindingPattern(part.parent) || part.parent.elements.length !== 1 ||
        !ts.isIdentifier(part.name) || part.propertyName && !ts.isIdentifier(part.propertyName) ||
        ['constructor','prototype','__proto__'].includes((part.propertyName || part.name).text)) return null;
    const unpack = part.parent.parent;
    if (!ts.isVariableDeclaration(unpack) || !unpack.initializer || !ts.isVariableDeclarationList(unpack.parent) ||
        !(unpack.parent.flags & ts.NodeFlags.Const) || unpack.parent.declarations.length !== 1 ||
        !ts.isVariableStatement(unpack.parent.parent)) return null;
    const block = result.parent.parent.parent;
    if (!ts.isBlock(block) || block !== unpack.parent.parent.parent ||
        block !== ts.getContainingFunction(subject)?.body) return null;
    const index = block.statements.indexOf(result.parent.parent);
    const next = block.statements[index + 1];
    if (index < 1 || block.statements[index - 1] !== unpack.parent.parent ||
        !next || !ts.isExpressionStatement(next) || next.getStart(source) !== subject.getStart(source)) return null;
    return awaitedCall(unpack.initializer);
  }
  function literalLoopValue(id) {
    const sym = checker.getSymbolAtLocation(id);
    const decl = sym?.declarations?.length === 1 && sym.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || decl.initializer || isWritten(source, checker, sym)) return false;
    const loop = decl.parent.parent;
    return ts.isForOfStatement(loop) && !loop.awaitModifier && ts.isArrayLiteralExpression(loop.expression) &&
      loop.expression.elements.length > 0 && loop.expression.elements.every(ts.isStringLiteral) &&
      loop.statement.getStart(source) <= id.getStart(source) && id.end <= loop.statement.end;
  }
  function scalarDataOption(options, params) {
    if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false;
    const field = options.properties[0];
    if (!ts.isPropertyAssignment(field) || !ts.isIdentifier(field.name) || field.name.text !== 'data' ||
        !ts.isObjectLiteralExpression(field.initializer) || !field.initializer.properties.length) return false;
    return field.initializer.properties.every(item => ts.isShorthandPropertyAssignment(item) &&
      !item.objectAssignmentInitializer && item.name.text !== '__proto__' &&
      params.has(checker.getShorthandAssignmentValueSymbol(item)));
  }
  function returnedJson(fn, reply, constant, direct) {
    const lines = fn.body.statements;
    if (lines.length !== 5 || !ts.isExpressionStatement(lines[1])) return false;
    const check = lines[1].expression;
    if (!ts.isCallExpression(check) || check.questionDotToken || !ts.isPropertyAccessExpression(check.expression) ||
        check.expression.questionDotToken || check.expression.name.text !== 'toBe' ||
        check.arguments.length !== 1 || check.arguments[0].kind !== ts.SyntaxKind.TrueKeyword) return false;
    const assert = check.expression.expression;
    if (!ts.isCallExpression(assert) || assert.questionDotToken || !ts.isIdentifier(assert.expression) ||
        expression(assert.expression).kind !== 'expect' || assert.arguments.length !== 1) return false;
    const ok = assert.arguments[0];
    if (!ts.isCallExpression(ok) || ok.questionDotToken || !direct(ok, reply.name) ||
        ok.expression.name.text !== 'ok' || ok.arguments.length) return false;
    const data = constant(lines[2]);
    const json = data && awaitedCall(data.initializer);
    if (!direct(json, reply.name) || json.expression.name.text !== 'json' || json.arguments.length) return false;
    const own = id => ts.isIdentifier(id) && checker.getSymbolAtLocation(id) === checker.getSymbolAtLocation(data.name);
    const guard = lines[3], exit = lines[4];
    if (!ts.isReturnStatement(exit) || !exit.expression || !own(exit.expression) ||
        !ts.isIfStatement(guard) || guard.elseStatement || !ts.isPrefixUnaryExpression(guard.expression) ||
        guard.expression.operator !== ts.SyntaxKind.ExclamationToken ||
        !ts.isPropertyAccessExpression(guard.expression.operand) || !own(guard.expression.operand.expression)) return false;
    const failure = guard.thenStatement;
    return ts.isBlock(failure) && failure.statements.length === 1 && ts.isThrowStatement(failure.statements[0]);
  }

  // A private lookup can return a projection of response JSON or a missing
  // value. Keep the proof local to an awaited result, never the helper type.
  function requestProjection(subject) {
    if (!scope || diagnostics.length || subject.arguments.length !== 1) return false;
    const result = singleVariable(subject.arguments[0]);
    if (!result?.initializer || !(result.parent.flags & ts.NodeFlags.Const) ||
        result.end >= subject.getStart(source) || ts.getContainingFunction(result) !== ts.getContainingFunction(subject)) return false;
    const indexed = indexedReplyCall(result, subject);
    const call = indexed || awaitedCall(result.initializer);
    if (!call || !ts.isIdentifier(call.expression)) return false;
    const binding = id => checker.getSymbolAtLocation(id);
    const symbol = binding(call.expression);
    const fn = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
        !privateRequest(fn) || !stablePrototypes() || useOverride('request') ||
        isWritten(source, checker, binding(result.name), {properties:true})) return false;
    const calls = helperFunction(fn).calls;
    if (!calls.every(site => {
      const arg = site.arguments[0];
      const owner = ts.getContainingFunction(site);
      if (!owner || !ts.isArrowFunction(owner) || !arg || !ts.isIdentifier(arg) || site.arguments.length !== fn.parameters.length ||
          !ts.isAwaitExpression(site.parent)) return false;
      const request = binding(arg)?.declarations?.[0];
      if (!request || !ts.isBindingElement(request) || request.parent.parent.parent !== owner ||
          !contextUses(request) || !officialFixture(arg, 'request', 0, ref => ref === arg)) return false;
      const runner = owner.parent;
      if (!ts.isCallExpression(runner) || !ts.isIdentifier(runner.expression)) return false;
      const siblings = request.parent.elements.filter(p => p !== request).map(p => (p.propertyName ?? p.name).text);
      return scope.inheritsRequest?.(filename, runner.expression, siblings) && site.arguments.slice(1).every(id =>
        ts.isIdentifier(id) && (indexed && literalLoopValue(id) ||
          request.parent.elements.some(p => p !== request && binding(p.name) === binding(id) &&
            !isWritten(source, checker, binding(id)))));
    })) return false;
    const constant = line => {
      if (!line || !ts.isVariableStatement(line) || !(line.declarationList.flags & ts.NodeFlags.Const) ||
          line.declarationList.declarations.length !== 1) return null;
      const d = line.declarationList.declarations[0];
      return ts.isIdentifier(d.name) && d.initializer && d;
    };
    const [first, second, ...rest] = fn.body.statements;
    const reply = constant(first), payload = constant(second);
    const get = reply && awaitedCall(reply.initializer), json = payload && awaitedCall(payload.initializer);
    const direct = (op, id) => op && ts.isPropertyAccessExpression(op.expression) && !op.expression.questionDotToken &&
      ts.isIdentifier(op.expression.expression) && binding(op.expression.expression) === binding(id);
    const params = new Set(fn.parameters.slice(1).map(p => binding(p.name)));
    const url = get && get.arguments[0];
    if (!direct(get, fn.parameters[0].name) || !REQUEST_METHODS.has(get.expression.name.text) ||
        !(get.arguments.length === 1 || indexed && get.arguments.length === 2 &&
          scalarDataOption(get.arguments[1], params)) ||
        !(ts.isStringLiteralLike(url) || ts.isTemplateExpression(url) &&
          url.templateSpans.every(s => ts.isIdentifier(s.expression) && params.has(binding(s.expression))))) return false;
    if (indexed) return returnedJson(fn, reply, constant, direct);
    if (!direct(json, reply.name) || json.expression.name.text !== 'json' || json.arguments.length) return false;
    // No calls or aliases except direct searches over local data. Conditions
    // may compare with scalar fixtures but those never become return sources.
    const records = new Set([binding(payload.name)]);
    function path(node, depth = 0) {
      if (depth > 12) return false;
      if (ts.isIdentifier(node)) return !!binding(node) && records.has(binding(node));
      const key = ts.isPropertyAccessExpression(node) ? node.name :
        ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && node.argumentExpression;
      return !!key && !['constructor','prototype','__proto__'].includes(key.text) && path(node.expression, depth + 1);
    }
    function predicate(node, depth = 0) {
      if (depth > 12) return false;
      if (ts.isBinaryExpression(node)) return [ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,ts.SyntaxKind.AmpersandAmpersandToken].includes(node.operatorToken.kind) &&
        predicate(node.left, depth + 1) && predicate(node.right, depth + 1);
      if (path(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return true;
      if (!ts.isIdentifier(node)) return false;
      const decl = singleVariable(node);
      return params.has(binding(node)) || !!(decl?.initializer && decl.parent.flags & ts.NodeFlags.Const &&
        ts.isStringLiteralLike(decl.initializer) && !isWritten(source, checker, binding(node)));
    }
    let projected = false;
    function inspect(line, depth = 0) {
      if (depth > 12) return false;
      const child = s => inspect(s, depth + 1);
      if (ts.isBlock(line)) return line.statements.every(child);
      if (ts.isContinueStatement(line)) return !line.label;
      if (ts.isIfStatement(line)) return predicate(line.expression) && child(line.thenStatement) &&
        (!line.elseStatement || child(line.elseStatement));
      if (ts.isReturnStatement(line)) {
        const value = line.expression;
        if (!value || value.kind === ts.SyntaxKind.NullKeyword ||
            ts.isIdentifier(value) && value.text === 'undefined' && !binding(value)?.declarations?.length) return true;
        if (!path(value)) return false;
        projected = true;
        return true;
      }
      if (ts.isForOfStatement(line) && !line.awaitModifier && ts.isVariableDeclarationList(line.initializer) &&
          line.initializer.flags & ts.NodeFlags.Const && line.initializer.declarations.length === 1 &&
          path(line.expression)) {
        const item = line.initializer.declarations[0];
        if (!ts.isIdentifier(item.name) || item.initializer) return false;
        records.add(binding(item.name));
        return child(line.statement);
      }
      const decl = constant(line), search = decl && decl.initializer;
      if (!search || !ts.isCallExpression(search) || search.questionDotToken ||
          !ts.isPropertyAccessExpression(search.expression) || search.expression.name.text !== 'find' ||
          !path(search.expression.expression) || search.arguments.length !== 1) return false;
      const callback = search.arguments[0];
      if (!ts.isArrowFunction(callback) || callback.modifiers?.length || callback.parameters.length !== 1) return false;
      const param = callback.parameters[0];
      if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return false;
      records.add(binding(param.name));
      if (!predicate(callback.body)) return false;
      records.add(binding(decl.name));
      return true;
    }
    return rest.every(line => inspect(line)) && projected;
  }
  // A fresh JSON array fed directly to filter. Require consecutive
  // statements and a closed set of callers for the request producer.
  function jsonFilterSource(id) {
    const sym = x => checker.getSymbolAtLocation(x);
    const read = (call, name) => call && ts.isPropertyAccessExpression(call.expression) &&
      !call.expression.questionDotToken && call.expression.name.text === name && call.expression.expression;
    const op = id.parent;
    if (!ts.isCallExpression(op) || op.questionDotToken || op.arguments.length !== 1 ||
        op.arguments[0] !== id || !stablePrototypes() || !isolatedBuiltin('Array')) return false;
    const input = read(op, 'filter');
    if (!input) return false;
    const select = unwrap(input);
    if (!ts.isConditionalExpression(select) || !ts.isArrayLiteralExpression(select.whenFalse) ||
        select.whenFalse.elements.length || !ts.isCallExpression(select.condition)) return false;
    const test = select.condition, array = read(test, 'isArray');
    if (!array || !ts.isIdentifier(array) || array.text !== 'Array' || sym(array) || test.questionDotToken ||
        test.arguments.length !== 1 || !ts.isIdentifier(test.arguments[0])) return false;
    const entries = singleVariable(select.whenTrue);
    if (!entries?.initializer || !(entries.parent.flags & ts.NodeFlags.Const) ||
        sym(test.arguments[0]) !== sym(entries.name)) return false;
    const json = awaitedCall(entries.initializer), receiver = read(json, 'json');
    const response = receiver && singleVariable(receiver);
    if (!response?.initializer || !(response.parent.flags & ts.NodeFlags.Const) || json.arguments.length) return false;
    const request = read(awaitedCall(response.initializer), 'get');
    if (!request || !ts.isIdentifier(request)) return false;
    const block = response.parent.parent.parent;
    if (!ts.isBlock(block) || block !== entries.parent.parent.parent) return false;
    const i = block.statements.indexOf(response.parent.parent);
    const ret = block.statements[i + 2];
    if (i < 0 || block.statements[i + 1] !== entries.parent.parent || !ret || !ts.isReturnStatement(ret)) return false;
    let current = op;
    while (ts.isPropertyAccessExpression(current.parent) && current.parent.expression === current &&
           ts.isCallExpression(current.parent.parent) && current.parent.parent.expression === current.parent)
      current = current.parent.parent;
    if (current !== ret.expression) return false;
    const binding = sym(request)?.declarations?.[0];
    if (!binding) return false;
    if (ts.isBindingElement(binding)) return officialFixture(request, 'request') && contextUses(binding);
    if (!ts.isParameter(binding) || privateRequest(binding.parent) !== binding ||
        !contextUses(binding) || useOverride('request')) return false;
    return helperFunction(binding.parent).calls.every(call => {
      const arg = call.arguments[0];
      if (!arg || !ts.isIdentifier(arg) || call.arguments.some(ts.isSpreadElement)) return false;
      const fixture = sym(arg)?.declarations?.[0];
      return fixture && ts.isBindingElement(fixture) && contextUses(fixture) &&
        officialFixture(arg, 'request', 0, ref => ref === arg);
    });
  }
  function requestParameter(param) {
    if (hasDynamicLexicalScope() || privateRequest(param.parent) !== param ||
        useOverride('request') || !contextUses(param)) return false;
    return helperFunction(param.parent).calls.every(call => {
      const arg = call.arguments[0];
      if (!arg || !ts.isIdentifier(arg) || call.arguments.some(ts.isSpreadElement)) return false;
      const sym = checker.getSymbolAtLocation(arg);
      const binding = sym?.declarations?.length === 1 && sym.declarations[0];
      if (!binding || !ts.isBindingElement(binding) || binding.initializer || binding.dotDotDotToken ||
          !ts.isIdentifier(binding.name) || !ts.isIdentifier(binding.propertyName || binding.name) ||
          (binding.propertyName || binding.name).text !== 'request' ||
          !ts.isObjectBindingPattern(binding.parent) || binding.parent.elements.length !== 1) return false;
      const parameter = binding.parent.parent, callback = parameter.parent;
      if (!ts.isParameter(parameter) || parameter.initializer || parameter.dotDotDotToken ||
          !ts.isArrowFunction(callback) || callback.parameters[0] !== parameter ||
          ts.getContainingFunction(call) !== callback || !ts.isAwaitExpression(call.parent)) return false;
      const registration = callback.parent;
      if (!ts.isCallExpression(registration) || registration.questionDotToken ||
          registration.arguments.at(-1) !== callback) return false;
      const root = registration.expression;
      if (!ts.isPropertyAccessExpression(root) || root.questionDotToken ||
          !['beforeEach', 'afterEach', 'beforeAll', 'afterAll'].includes(root.name.text) ||
          !officialTest(root.expression)) return false;
      return contextUses(binding);
    });
  }
  const activeContexts = new Set();
  function apiContext(node, depth = 0) {
    node = unwrap(node);
    if (depth > 8 || activeContexts.has(node)) return false;
    activeContexts.add(node);
    try {
      if (officialFixture(node, 'request')) return true;
      // A custom fixture can hand use() a context created by a pinned
      // Playwright producer. Preserve override and mutation checks from
      // the common fixture proof, and require non-escaping reads here.
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const binding = symbol?.declarations?.length === 1 && symbol.declarations[0];
        if (binding && ts.isParameter(binding) && requestParameter(binding)) return true;
        if (binding && ts.isBindingElement(binding) && (binding.propertyName || binding.name).text !== 'request' &&
            fixtureReadOnly(symbol, binding.name)) {
          const value = provenance(node);
          if (value.complete && value.kind === 'request') return true;
        }
      }
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'request') {
        const owner = provenance(node.expression);
        return owner.complete && ['page', 'context'].includes(owner.kind);
      }
      if (!ts.isIdentifier(node)) return false;
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true }) ||
          !fixtureReadOnly(symbol, declaration.name)) return false;
      const awaited = unwrap(declaration.initializer);
      const call = ts.isAwaitExpression(awaited) && unwrap(awaited.expression);
      const access = call && ts.isCallExpression(call) && !call.questionDotToken && !call.expression.questionDotToken &&
        call.arguments.length <= 1 && !call.arguments.some(ts.isSpreadElement) && member(call.expression);
      return Boolean(access?.name === 'newContext' && officialExport(access.object, 'request'));
    } finally { activeContexts.delete(node); }
  }
  // An unwritten import of `name` from the official Playwright test package.
  function officialExport(node, name, model = checker, tree = source, file = filename) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return false;
    const symbol = model.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isImportSpecifier(declaration) || declaration.isTypeOnly ||
        (declaration.propertyName || declaration.name).text !== name || isWritten(tree, model, symbol, { properties: true })) return false;
    const statement = declaration.parent.parent.parent;
    return Boolean(ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly && ts.isStringLiteral(statement.moduleSpecifier) &&
      PLAYWRIGHT_TEST_MODULES.has(statement.moduleSpecifier.text) &&
      (typeof scope?.officialSpecifier !== 'function' || scope.officialSpecifier(file, statement.moduleSpecifier.text)));
  }
  function responseOk(node) {
    const access = ts.isCallExpression(node) && !node.questionDotToken && !node.expression.questionDotToken &&
      !node.arguments.length && member(node.expression);
    return Boolean(access?.name === 'ok' && responseValue(access.object));
  }
  // Every official zero-argument read of a proven APIResponse/Response is
  // data or a Promise of data (headers, status, text, json, body, ...).
  function responseRead(node) {
    const access = ts.isCallExpression(node) && !node.questionDotToken && !node.expression.questionDotToken &&
      !node.arguments.length && member(node.expression);
    return Boolean(access && RESPONSE_READS.has(access.name) && responseValue(access.object));
  }
  // An unrelated import can patch the same singleton factory.
  const isolatedFactories = new Map();
  function isolatedFactory(factory) {
    if (!ts.isIdentifier(factory)) return false;
    const symbol = checker.getSymbolAtLocation(factory);
    const spec = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec)) return false;
    if (isolatedFactories.has(symbol)) return isolatedFactories.get(symbol);
    let isolated = fixtureReadOnly(symbol, spec.name);
    walk(source, node => {
      if (!isolated || !ts.isStringLiteralLike(node) || !PLAYWRIGHT_TEST_MODULES.has(node.text)) return;
      const statement = node.parent;
      if (!ts.isImportDeclaration(statement) || !statement.importClause) { isolated = false; return; }
      const clause = statement.importClause;
      if (clause.isTypeOnly) return;
      const bindings = clause.namedBindings;
      if (clause.name || !bindings || !ts.isNamedImports(bindings) ||
          bindings.elements.some(item => item !== spec && !item.isTypeOnly &&
            (item.propertyName || item.name).text === 'request')) isolated = false;
    });
    isolatedFactories.set(symbol, isolated);
    return isolated;
  }
  // Page.request in a local helper must be backed by the actual Page
  // fixture at every call. The helper itself may not hand either object on.
  function messagePage(page, callers = null) {
    if (!ts.isIdentifier(page) || useOverride('page') || useOverride('context')) return false;
    const value = provenance(page);
    if (!value.complete || value.kind !== 'page') return false;
    const symbol = checker.getSymbolAtLocation(page);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isIdentifier(decl.name) || isWritten(source, checker, symbol, { properties: true })) return false;
    if (ts.isParameter(decl)) {
      if (callers || decl.initializer || decl.dotDotDotToken || decl.questionToken) return false;
      const fn = decl.parent, helper = helperFunction(fn), index = fn.parameters.indexOf(decl);
      if (!helper || !methodParameter(decl, true) || helper.calls.some(call =>
          call.arguments.some(ts.isSpreadElement) || call.arguments.length <= index)) return false;
      const argumentsAtIndex = new Set(helper.calls.map(site => site.arguments[index]));
      for (const argument of argumentsAtIndex) if (!messagePage(argument, argumentsAtIndex)) return false;
    } else if (!ts.isBindingElement(decl) || !ts.isObjectBindingPattern(decl.parent) ||
        !ts.isParameter(decl.parent.parent) || decl.initializer || decl.dotDotDotToken ||
        (decl.propertyName || decl.name).text !== 'page' ||
        !decl.parent.elements.every(item => item === decl || !item.dotDotDotToken &&
          ts.isIdentifier(item.propertyName || item.name) && !['page', 'context'].includes((item.propertyName || item.name).text))) return false;
    let safe = true;
    walkLocal(source, symbol, decl.name, item => {
      if (!safe || item === decl.name || !ts.isIdentifier(item) || callers?.has(item)) return;
      const parent = item.parent;
      if (ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(item) !== symbol) return;
      if (!ts.isPropertyAccessExpression(parent) || parent.expression !== item || parent.questionDotToken) {
        safe = false; return;
      }
      let target = parent;
      if (parent.name.text === 'request') {
        target = parent.parent;
        if (!ts.isPropertyAccessExpression(target) || target.questionDotToken ||
            !REQUEST_METHODS.has(target.name.text)) { safe = false; return; }
      } else if (!LOCATORS.has(parent.name.text) &&
          !BROWSER_CALLBACKS.has(parent.name.text) &&
          !['goto', 'reload', 'url', 'waitForTimeout', 'waitForSelector'].includes(parent.name.text)) {
        safe = false; return;
      }
      const call = target.parent;
      if (!ts.isCallExpression(call) || call.expression !== target || call.questionDotToken) safe = false;
    });
    return safe;
  }
  // A fresh request context can be handed off after the response check.
  // Order statements only in a single function body or its direct try block.
  // A function or class below the check can still run earlier via hoisting
  // or callbacks, so a capture never qualifies as a subsequent statement.
  function orderedResponseRead(call) {
    const id = call.expression.expression;
    if (call.questionDotToken || call.expression.questionDotToken || call.arguments.length ||
        touchesPrototype(source) || !ts.isIdentifier(id)) return false;
    const response = singleVariable(id);
    if (!response?.initializer || !(response.parent.flags & ts.NodeFlags.Const)) return false;
    const request = awaitedCall(response.initializer);
    if (!request || !ts.isPropertyAccessExpression(request.expression) || request.expression.questionDotToken ||
        !REQUEST_METHODS.has(request.expression.name.text) || request.arguments.some(ts.isSpreadElement)) return false;
    const context = request.expression.expression, decl = singleVariable(context);
    if (!decl?.initializer || !(decl.parent.flags & ts.NodeFlags.Const)) return false;
    const producer = awaitedCall(decl.initializer);
    if (!producer || !ts.isPropertyAccessExpression(producer.expression) || producer.expression.questionDotToken ||
        producer.expression.name.text !== 'newContext' || producer.arguments.length > 1 ||
        producer.arguments.some(ts.isSpreadElement) || !officialExport(producer.expression.expression, 'request') ||
        !isolatedFactory(producer.expression.expression)) return false;
    const owner = ts.getContainingFunction(decl), block = response.parent.parent.parent;
    if (!owner || owner.asteriskToken || decl.parent.parent.parent !== owner.body ||
        !ts.isBlock(block) || ts.getContainingFunction(call) !== owner ||
        decl.end >= response.getStart(source)) return false;
    if (block !== owner.body && (!ts.isTryStatement(block.parent) || block.parent.tryBlock !== block ||
        block.parent.parent !== owner.body)) return false;
    const gate = block.statements.find(line => line.pos <= call.pos && call.end <= line.end);
    if (!gate || !ts.isIfStatement(gate) || response.end >= gate.getStart(source)) return false;
    const result = checker.getSymbolAtLocation(id), symbol = checker.getSymbolAtLocation(context);
    if (!result || !symbol || isWritten(source, checker, result, { properties: true }) ||
        !responseReadOnly(result, response.name) || isWritten(source, checker, symbol, { properties: true })) return false;
    let safe = true;
    walkLocal(source, symbol, decl.name, ref => {
      if (!safe || ref === decl.name || !ts.isIdentifier(ref)) return;
      const access = ref.parent;
      if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      for (let item = ref; item && item !== owner.body; item = item.parent) {
        if (ts.isFunctionLike(item) || ts.isClassLike(item) || ts.isModuleDeclaration(item)) { safe = false; return; }
        if (item.parent === block && item.pos >= gate.end) return;
      }
      const op = access.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
          !ts.isCallExpression(op) || op.expression !== access || op.questionDotToken ||
          !(REQUEST_METHODS.has(access.name.text) || access.name.text === 'dispose' && !op.arguments.length)) safe = false;
    });
    return safe;
  }
  // Source-only #5a evidence. A data-producing helper can also assert,
  // so require a direct, awaited request and a non-escaping response.
  function responseMessageRead(call) {
    if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) &&
        call.expression.name.text === 'json' && (nativeJsonReturn(call) || nativeJsonBranch(call))) return true;
    if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) &&
        call.expression.name.text === 'stringify' && nativeJsonError(call)) return true;
    if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) &&
        call.expression.name.text === 'text' && nativeErrorText(call)) return true;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) ||
        !['status', 'statusText', 'text'].includes(call.expression.name.text) ||
        hasDynamicLexicalScope() || !(responseRead(call) || orderedResponseRead(call))) return false;
    const object = call.expression.expression;
    if (!ts.isIdentifier(object)) return false;
    const binding = checker.getSymbolAtLocation(object)?.declarations?.[0];
    if (!binding || !ts.isVariableDeclaration(binding) || !binding.initializer ||
        binding.end >= call.getStart(source) || !ts.isAwaitExpression(binding.initializer)) return false;
    // Matchers can be extended. Even an official expect() can hand the
    // response to arbitrary code, so allow only direct built-in reads here.
    const response = checker.getSymbolAtLocation(object);
    let direct = true;
    walkLocal(source, response, binding.name, item => {
      if (!direct || item === binding.name || !ts.isIdentifier(item) ||
          checker.getSymbolAtLocation(item) !== response) return;
      if (!ts.isPropertyAccessExpression(item.parent) || item.parent.expression !== item) direct = false;
    });
    if (!direct) return false;
    const request = unwrap(binding.initializer.expression);
    if (!ts.isCallExpression(request) || !ts.isPropertyAccessExpression(request.expression) ||
        !REQUEST_METHODS.has(request.expression.name.text)) return false;
    const context = request.expression.expression;
    if (ts.isPropertyAccessExpression(context) && !context.questionDotToken && context.name.text === 'request')
      return messagePage(context.expression);
    if (!ts.isIdentifier(context)) return false;
    const declaration = checker.getSymbolAtLocation(context)?.declarations?.[0];
    if (!declaration) return false;
    if (ts.isParameter(declaration)) return requestParameter(declaration);
    if (ts.isBindingElement(declaration)) {
      return officialFixture(context, 'request') && declaration.parent.elements.every(item =>
        item === declaration || !item.dotDotDotToken && ts.isIdentifier(item.propertyName || item.name) &&
        (item.propertyName || item.name).text !== 'request');
    }
    // Both context proofs checked the producer, import, writes and uses.
    if (!ts.isVariableDeclaration(declaration) || declaration.end >= request.getStart(source)) return false;
    const initializer = unwrap(declaration.initializer);
    const producer = ts.isAwaitExpression(initializer) && unwrap(initializer.expression);
    if (!producer || !ts.isCallExpression(producer) || !ts.isPropertyAccessExpression(producer.expression)) return false;
    return isolatedFactory(producer.expression.expression);
  }
  const errorGlobals = new Set(['Error']);
  const stringGlobals = new Set(['String']);
  function ambientString(node) {
    return pureGlobal(node, stringGlobals);
  }
  function ambientError(node) {
    return pureGlobal(node, errorGlobals);
  }
  // A single read of a loop binding over fresh Locator queries can be
  // classified without assigning a general receiver kind to the variable.
  function loopRectangle(call, item) {
    if (!ts.isIdentifier(item) || call.questionDotToken || call.arguments.length ||
        !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken) return false;
    const symbol = checker.getSymbolAtLocation(item);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        decl.initializer || !ts.isVariableDeclarationList(decl.parent) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.declarations.length !== 1) return false;
    const loop = decl.parent.parent;
    if (!ts.isForOfStatement(loop) || loop.awaitModifier || loop.initializer !== decl.parent ||
        item.pos < loop.statement.pos || hasDynamicLexicalScope() || touchesPrototype(source)) return false;
    const list = unwrap(loop.expression);
    if (!ts.isArrayLiteralExpression(list) || !list.elements.length || list.elements.length > 32) return false;
    const owner = ts.getContainingFunction(loop);
    const aliases = new Set(list.elements.filter(ts.isIdentifier).map(ref => checker.getSymbolAtLocation(ref)).filter(Boolean));
    function identity(ref, expected) {
      const op = ref.parent;
      if (!ts.isBinaryExpression(op) || ![ts.SyntaxKind.EqualsEqualsEqualsToken,
          ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(op.operatorToken.kind) ||
          ts.getContainingFunction(ref) !== owner || op.pos < loop.statement.pos || op.end > loop.statement.end) return false;
      const other = ref === op.left ? op.right : op.left;
      return ts.isIdentifier(other) && expected.has(checker.getSymbolAtLocation(other));
    }
    // Reconstruct every binding of an immediately destructured record.
    // The summary proves construction. The caller proves the actual Page
    // and rejects aliases or uses that could replace a Locator method.
    const checkedPatterns = new Set();
    function destructuredQuery(slot) {
      if (checkedPatterns.has(slot.parent)) return true;
      if (!owner || !ts.isObjectBindingPattern(slot.parent) || slot.parent.elements.length > 32 ||
          customMatchers() || !isolatedBuiltin('Array')) return false;
      const decl = slot.parent.parent;
      if (!ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const) ||
          decl.parent.flags & ts.NodeFlags.Using || decl.end >= loop.pos || ts.getContainingFunction(decl) !== owner ||
          !decl.initializer || !ts.isAwaitExpression(decl.initializer)) return false;
      const site = decl.initializer.expression;
      if (!ts.isCallExpression(site) || !ts.isIdentifier(site.expression) || site.arguments.length !== 1 ||
          !ts.isIdentifier(site.arguments[0])) return false;
      const page = provenance(site.arguments[0]);
      if (!page.complete || page.kind !== 'page') return false;
      const fields = scope?.queryRecord?.(filename, site, true);
      if (!fields?.size) return false;
      const value = chainsKind({ argument: () => page }, [...fields.values()]);
      if (!value.complete || value.kind !== 'locator') return false;
      const seen = new Set();
      for (const entry of slot.parent.elements) {
        if (!ts.isIdentifier(entry.name) || entry.propertyName || entry.initializer || entry.dotDotDotToken ||
            !fields.has(entry.name.text) || seen.has(entry.name.text)) return false;
        seen.add(entry.name.text);
        const key = checker.getSymbolAtLocation(entry.name);
        if (key?.declarations?.length !== 1 || key.declarations[0] !== entry) return false;
        let safe = true;
        walkLocal(source, key, entry.name, use => {
          if (!safe || use === entry.name || !ts.isIdentifier(use)) return;
          const access = use.parent;
          if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === key)
            safe = false;
          if (checker.getSymbolAtLocation(use) !== key || access === list) return;
          if (ts.getContainingFunction(use) !== owner) { safe = false; return; }
          if (locatorAssertion(use)) {
            const matcher = access.parent, invoke = matcher.parent;
            if (ts.isCallExpression(invoke) && ts.isAwaitExpression(invoke.parent) &&
                ts.isExpressionStatement(invoke.parent.parent) && invoke.arguments.every(ts.isStringLiteralLike) &&
                (matcher.name.text === 'toBeVisible' && !invoke.arguments.length ||
                 matcher.name.text === 'toHaveValue' && invoke.arguments.length === 1)) return;
          }
          if (!ts.isPropertyAccessExpression(access) || access.expression !== use || access.questionDotToken ||
              !['boundingBox', 'click'].includes(access.name.text) || !ts.isCallExpression(access.parent) ||
              access.parent.expression !== access || access.parent.questionDotToken || access.parent.arguments.length ||
              !ts.isAwaitExpression(access.parent.parent)) safe = false;
        });
        if (!safe) return false;
      }
      checkedPatterns.add(slot.parent);
      return true;
    }
    function localQuery(ref) {
      const binding = checker.getSymbolAtLocation(ref);
      const d = binding?.declarations?.length === 1 && binding.declarations[0];
      if (d && ts.isBindingElement(d)) return destructuredQuery(d);
      if (!owner || !d || !ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || !d.initializer ||
          !(d.parent.flags & ts.NodeFlags.Const) || d.end >= loop.pos || ts.getContainingFunction(d) !== owner ||
          !freshQuery(d.initializer)) return false;
      let safe = true;
      const current = new Set([symbol]);
      walkLocal(source, binding, d.name, use => {
        if (!safe || use === d.name || use === ref || !ts.isIdentifier(use)) return;
        const access = use.parent;
        if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === binding)
          safe = false;
        if (checker.getSymbolAtLocation(use) !== binding || identity(use, current)) return;
        // A direct geometry read returns data or null even inside a poll.
        // All other captures and mutations still invalidate this alias.
        if (ts.isPropertyAccessExpression(access) && access.expression === use && !access.questionDotToken &&
            access.name.text === 'boundingBox' && ts.isCallExpression(access.parent) &&
            access.parent.expression === access && !access.parent.questionDotToken && !access.parent.arguments.length) return;
        if (ts.getContainingFunction(use) !== owner) { safe = false; return; }
        // The official assertion consumes a Locator without exposing its
        // methods. Only admit a standalone awaited observation, never a
        // captured matcher object or an arbitrary call on the assertion.
        if (locatorAssertion(use, 'toBeFocused', 'toBeEnabled')) {
          const matcher = access.parent.name.text === 'not' ? access.parent.parent : access.parent;
          const statement = matcher.parent.parent;
          if (ts.isAwaitExpression(statement) && ts.isExpressionStatement(statement.parent) &&
              !matcher.parent.arguments.length) return;
        }
        if (!ts.isPropertyAccessExpression(access) ||
            access.expression !== use || access.questionDotToken ||
            !(['click', 'tap'].includes(access.name.text) ||
              access.name.text === 'scrollIntoViewIfNeeded' && ts.isAwaitExpression(access.parent.parent) &&
              ts.isExpressionStatement(access.parent.parent.parent)) ||
            !ts.isCallExpression(access.parent) || access.parent.expression !== access ||
            access.parent.questionDotToken || access.parent.arguments.length) safe = false;
      });
      return safe;
    }
    function freshQuery(query, allowFilter = true) {
      if (!ts.isCallExpression(query) || query.questionDotToken || !ts.isPropertyAccessExpression(query.expression) ||
          query.expression.questionDotToken || !query.arguments.length || query.arguments.length > 2 ||
          query.arguments.some(ts.isSpreadElement)) return false;
      const name = query.expression.name.text;
      if (name === 'filter' && allowFilter) {
        const options = query.arguments[0];
        if (query.arguments.length !== 1 || !ts.isObjectLiteralExpression(options) || options.properties.length !== 1)
          return false;
        const field = options.properties[0];
        if (!ts.isPropertyAssignment(field) || !ts.isIdentifier(field.name) ||
            !['hasText', 'hasNotText'].includes(field.name.text) || !ts.isStringLiteral(field.initializer) ||
            !freshQuery(query.expression.expression, false)) return false;
      } else if (!LOCATORS.has(name) || name === 'frameLocator') return false;
      const value = provenance(query);
      return value.complete && value.kind === 'locator';
    }
    let onlyRead = true;
    walkLocal(source, symbol, decl.name, ref => {
      if (!onlyRead || ref === item || ref === decl.name || !ts.isIdentifier(ref) || identity(ref, aliases)) return;
      if (checker.getSymbolAtLocation(ref) === symbol ||
          ts.isShorthandPropertyAssignment(ref.parent) && checker.getShorthandAssignmentValueSymbol(ref.parent) === symbol)
        onlyRead = false;
    });
    return onlyRead && list.elements.every(query => ts.isIdentifier(query) ? localQuery(query) : freshQuery(query));
  }
  // Verify the actual arguments and the lifetime of the returned binding.
  // This establishes only that the geometry read yields data or null.
  function recordRectangle(field) {
    if (field.questionDotToken || !ts.isIdentifier(field.expression)) return false;
    const symbol = checker.getSymbolAtLocation(field.expression);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    const owner = ts.getContainingFunction(field);
    if (!owner || !decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer || decl.end >= field.pos ||
        ts.getContainingFunction(decl) !== owner) return false;
    const site = decl.initializer;
    if (!ts.isCallExpression(site) || site.questionDotToken || !ts.isIdentifier(site.expression)) return false;
    const fields = scope?.queryRecord?.(filename, site);
    if (!fields?.has(field.name.text)) return false;
    const value = chainsKind({ argument: () => expression(site.arguments[0]) }, [...fields.values()]);
    if (!value.complete || value.kind !== 'locator') return false;
    let safe = true;
    walkLocal(source, symbol, decl.name, item => {
      if (!safe || item === decl.name || !ts.isIdentifier(item)) return;
      const read = item.parent;
      if (ts.isShorthandPropertyAssignment(read) && checker.getShorthandAssignmentValueSymbol(read) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(item) !== symbol) return;
      if (ts.getContainingFunction(item) !== owner || !ts.isPropertyAccessExpression(read) ||
          read.expression !== item || read.questionDotToken || !fields.has(read.name.text)) { safe = false; return; }
      if (locatorAssertion(read, 'toBeEnabled')) return;
      const access = read.parent, call = access.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== read || access.questionDotToken ||
          !['boundingBox', 'click', 'tap'].includes(access.name.text) || !ts.isCallExpression(call) ||
          call.expression !== access || call.questionDotToken || call.arguments.length) safe = false;
    });
    return safe;
  }
  // Pair every local binding with its own fresh query. This only proves
  // the nullable geometry read, never the tuple as a whole as plain data.
  function tupleRectangle(id) {
    if (!ts.isIdentifier(id)) return false;
    const symbol = checker.getSymbolAtLocation(id);
    const binding = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!binding || !ts.isBindingElement(binding) || !ts.isArrayBindingPattern(binding.parent)) return false;
    const pattern = binding.parent, decl = pattern.parent, owner = ts.getContainingFunction(id);
    if (!owner || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const) ||
        !decl.initializer || !ts.isArrayLiteralExpression(decl.initializer) || decl.end >= id.pos ||
        ts.getContainingFunction(decl) !== owner || pattern.elements.length > 32 ||
        pattern.elements.length !== decl.initializer.elements.length || !isolatedBuiltin('Array')) return false;
    return pattern.elements.every((slot, index) => {
      if (!ts.isBindingElement(slot) || !ts.isIdentifier(slot.name) || slot.initializer ||
          slot.propertyName || slot.dotDotDotToken) return false;
      const query = decl.initializer.elements[index];
      if (!ts.isCallExpression(query) || query.questionDotToken || !ts.isPropertyAccessExpression(query.expression) ||
          query.expression.questionDotToken || !LOCATORS.has(query.expression.name.text) ||
          query.expression.name.text === 'frameLocator' || !query.arguments.length ||
          query.arguments.length > 2 || query.arguments.some(ts.isSpreadElement)) return false;
      const value = provenance(query), key = checker.getSymbolAtLocation(slot.name);
      return value.complete && value.kind === 'locator' && key?.declarations?.length === 1 &&
        !isWritten(source, checker, key, { properties: true }) && locatorAliasReads(key, slot, owner, true);
    });
  }
  function helperRectangle(call, id) {
    if (call.questionDotToken || call.arguments.length ||
        !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken ||
        hasDynamicLexicalScope() || touchesPrototype(source) || customMatchers()) return false;
    if (ts.isPropertyAccessExpression(id)) return recordRectangle(id);
    return tupleRectangle(id) || geometryOrigin(id, ts.getContainingFunction(id), 0);
  }
  function geometryOrigin(id, owner, depth) {
    if (depth > 12 || !ts.isIdentifier(id)) return false;
    const symbol = checker.getSymbolAtLocation(id);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer ||
        decl.end >= id.pos || ts.getContainingFunction(decl) !== owner) return false;
    const init = decl.initializer;
    if (ts.isCallExpression(init) && !init.questionDotToken && ts.isPropertyAccessExpression(init.expression) &&
        !init.expression.questionDotToken && LOCATORS.has(init.expression.name.text) &&
        init.expression.name.text !== 'frameLocator' && init.arguments.length >= 1 &&
        init.arguments.length <= 2 && !init.arguments.some(ts.isSpreadElement)) {
      return locatorAliasReads(symbol, decl, owner, true) &&
        geometryOrigin(init.expression.expression, owner, depth + 1);
    }
    if (!ts.isAwaitExpression(init)) return false;
    const site = init.expression;
    if (!ts.isCallExpression(site) || site.questionDotToken || !ts.isIdentifier(site.expression) ||
        site.arguments.some(ts.isSpreadElement)) return false;
    const chains = scope?.dataReadChains?.(filename, site);
    if (!chains?.length || !locatorAliasReads(symbol, decl, owner, true)) return false;
    const value = chainsKind({ argument: index => index < site.arguments.length ?
      expression(site.arguments[index]) : result('unknown', ['missing argument']) }, chains);
    return value.complete && value.kind === 'locator';
  }
  function playwrightData(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node)) return false;
    const access = member(node.expression);
    if (!access) return false;
    if (['storageState', 'cookies'].includes(access.name)) {
      const context = unwrap(access.object);
      const owner = ts.isCallExpression(context) && !context.arguments.length && member(context.expression);
      if (!owner || owner.name !== 'context') return false;
      const value = provenance(owner.object);
      return value.complete && value.kind === 'page';
    }
    if (!PLAYWRIGHT_DATA.has(access.name)) return false;
    if (access.name === 'boundingBox' && loopRectangle(node, access.object)) return true;
    const value = provenance(access.object);
    if (value.complete && ['page', 'locator'].includes(value.kind)) return true;
    return access.name === 'boundingBox' && helperRectangle(node, access.object);
  }
  // The awaited value of node is plain data.
  function awaitedData(node) {
    node = unwrap(node);
    if (playwrightData(node)) return true;
    // `await Promise.all([...])` is the array of each element's awaited
    // value: data when every element awaits to data. No spread or hole.
    if (ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 1) {
      const access = member(node.expression), list = unwrap(node.arguments[0]);
      if (access?.name === 'all' && ts.isPropertyAccessExpression(unwrap(node.expression)) && pureGlobal(access.object, new Set(['Promise'])) &&
          ts.isArrayLiteralExpression(list) && list.elements.every(item => !ts.isSpreadElement(item) && !ts.isOmittedExpression(item) && awaitedData(item))) return true;
    }
    if (ts.isCallExpression(node)) {
      const helper = helperReturns(node);
      if (helper) return helper.values.every(awaitedData);
    }
    return dataValue(node);
  }
  // pop/shift mutate their receiver. Only the immediate result of
  // splitting a proven string with a literal separator is a fresh array
  // of strings. An arbitrary separator can implement Symbol.split.
  const prototypeAccess = new WeakMap();
  function splitElement(call) {
    if (call.arguments.length || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || !['pop', 'shift'].includes(call.expression.name.text)) return false;
    const split = unwrap(call.expression.expression);
    if (!ts.isCallExpression(split) || split.questionDotToken || split.arguments.length !== 1 ||
        !ts.isStringLiteral(split.arguments[0]) || !ts.isPropertyAccessExpression(split.expression) ||
        split.expression.name.text !== 'split') return false;
    let input = unwrap(split.expression.expression);
    if (ts.isIdentifier(input)) {
      const symbol = checker.getSymbolAtLocation(input);
      const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
      if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer ||
          !(decl.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol, { properties: true })) return false;
      input = unwrap(decl.initializer);
    }
    if (!ts.isStringLiteral(input)) {
      if (!ts.isAwaitExpression(input)) return false;
      const read = unwrap(input.expression);
      if (!ts.isCallExpression(read) || !ts.isPropertyAccessExpression(read.expression) ||
          !['getAttribute', 'textContent', 'innerText', 'innerHTML', 'inputValue'].includes(read.expression.name.text) ||
          !playwrightData(read)) return false;
    }
    return !touchesPrototype(source);
  }
  function touchesPrototype(tree) {
    if (!prototypeAccess.has(tree)) {
      let found = false;
      walk(tree, item => {
        if ((ts.isIdentifier(item) || ts.isStringLiteralLike(item)) &&
            ['prototype', '__proto__', 'getPrototypeOf', 'setPrototypeOf'].includes(item.text)) found = true;
      });
      prototypeAccess.set(tree, found);
    }
    return prototypeAccess.get(tree);
  }
  // The result is a boolean even when the iterable or element is opaque.
  // Keep this local to #4f truthiness. It says nothing about the elements
  // or about a nullness check on the same result.
  const builtinUses = new Map(), isolatedSets = new Map();
  function stableCollection(root, name) {
    return ts.isIdentifier(root) && root.text === name && pureGlobal(root, new Set([name])) && isolatedBuiltin(name);
  }
  // Only inline Page callbacks are serialized. Evaluating the arguments
  // themselves still happens in the test process.
  function browserWindowRead(item) {
    if (!ts.isIdentifier(item) || item.text !== 'window' || checker.getSymbolAtLocation(item) ||
        assumptions.size) return false;
    let ref = item;
    while (ts.isParenthesizedExpression(ref.parent) || ts.isAsExpression(ref.parent)) ref = ref.parent;
    if (!ts.isPropertyAccessExpression(ref.parent) || ref.parent.expression !== ref) return false;
    const fn = ts.getContainingFunction(item);
    if (!fn || !ts.isArrowFunction(fn)) return false;
    const call = fn.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments[0] !== fn ||
        !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken ||
        !['evaluate', 'addInitScript'].includes(call.expression.name.text) ||
        !ts.isIdentifier(call.expression.expression)) return false;
    const owner = provenance(call.expression.expression);
    return owner.complete && owner.kind === 'page';
  }
  // Type references do not consume a constructor. Check every value use
  // before admitting a name that also occurs in an ambient type.
  function isolatedBuiltin(name) {
    if (hasDynamicLexicalScope()) return false;
    if (builtinUses.has(name)) return builtinUses.get(name);
    builtinUses.set(name, false); // Recursive proof cannot establish isolation.
    const before = cutoffs;
    const safe = builtinReferences(name, browserWindowRead);
    if (before === cutoffs && !assumptions.size) builtinUses.set(name, safe);
    else builtinUses.delete(name);
    return safe;
  }
  function builtinReferences(name, windowRead) {
    let safe = true;
    walk(source, item => {
      if (!safe || !(ts.isIdentifier(item) || ts.isStringLiteralLike(item))) return;
      if (item.text === 'window' && windowRead(item)) return;
      if (['constructor', 'prototype', '__proto__', 'getPrototypeOf', 'setPrototypeOf',
        'globalThis', 'window', 'global', 'self', 'eval'].includes(item.text)) safe = false;
      if (item.text !== name) return;
      const parent = item.parent;
      if (ts.isTypeReferenceNode(parent) && parent.typeName === item) return;
      if (name === 'Response' && ts.isImportSpecifier(parent) &&
          (parent.isTypeOnly || parent.parent.parent.isTypeOnly)) return;
      // A method invoked on a local callback parameter is not a reference
      // to the ambient fetch binding. This grants no trust to its result.
      if (name === 'fetch' && ts.isPropertyAccessExpression(parent) && parent.name === item &&
          !parent.questionDotToken && ts.isIdentifier(parent.expression) &&
          ts.isCallExpression(parent.parent) && parent.parent.expression === parent && !parent.parent.questionDotToken) {
        const defs = checker.getSymbolAtLocation(parent.expression)?.declarations;
        if (defs?.length === 1 && ts.isParameter(defs[0]) && defs[0].parent === ts.getContainingFunction(parent) &&
            ts.isArrowFunction(defs[0].parent) && !defs[0].initializer && !defs[0].dotDotDotToken) return;
      }
      if (name === 'fetch' && ts.isCallExpression(parent) && parent.expression === item &&
          !checker.getSymbolAtLocation(item)) return;
      if ((name === 'Set' || name === 'URL') && ts.isNewExpression(parent) && parent.expression === item) return;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === item && !parent.questionDotToken &&
          (name === 'JSON' && ['parse', 'stringify'].includes(parent.name.text) ||
           name === 'Array' && parent.name.text === 'isArray' || name === 'Promise' && parent.name.text === 'all') &&
          ts.isCallExpression(parent.parent) && parent.parent.expression === parent) return;
      safe = false;
    });
    return safe;
  }
  // Source-level evidence for a parse call only. A direct string predicate
  // on a Location component neither accesses JSON nor passes the global
  // object to another function. Never cache this as runtime isolation.
  function jsonParseSpelling() {
    if (hasDynamicLexicalScope()) return false;
    return builtinReferences('JSON', item => {
      if (!ts.isIdentifier(item) || checker.getSymbolAtLocation(item)) return false;
      const location = item.parent, field = location.parent, method = field.parent, call = method?.parent;
      return ts.isPropertyAccessExpression(location) && location.expression === item && !location.questionDotToken &&
        location.name.text === 'location' && ts.isPropertyAccessExpression(field) && field.expression === location &&
        !field.questionDotToken && ['href', 'pathname', 'search', 'hash', 'hostname', 'origin'].includes(field.name.text) &&
        ts.isPropertyAccessExpression(method) && method.expression === field && !method.questionDotToken &&
        ['includes', 'startsWith', 'endsWith'].includes(method.name.text) && ts.isCallExpression(call) &&
        call.expression === method && !call.questionDotToken && call.arguments.length === 1 &&
        ts.isStringLiteralLike(call.arguments[0]) && ts.isArrowFunction(call.parent) && call.parent.body === call;
    });
  }
  function singleVariable(id) {
    if (!ts.isIdentifier(id)) return null;
    const sym = checker.getSymbolAtLocation(id);
    const decl = sym?.declarations?.length === 1 && sym.declarations[0];
    return decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) &&
      ts.isVariableDeclarationList(decl.parent) && decl.parent.declarations.length === 1 &&
      ts.isVariableStatement(decl.parent.parent) ? decl : null;
  }
  function awaitedCall(expr) {
    const value = unwrap(expr);
    const op = ts.isAwaitExpression(value) && unwrap(value.expression);
    return op && ts.isCallExpression(op) && !op.questionDotToken && op;
  }
  function nativeResponseRead(receiver, block, position, exitGate = null) {
    const response = singleVariable(receiver);
    if (!response || !response.initializer || !(response.parent.flags & ts.NodeFlags.Const) ||
        response.parent.parent.modifiers?.length || response.parent.parent.parent !== block ||
        response.end > position) return false;
    const producer = awaitedCall(response.initializer);
    if (!producer || !ts.isIdentifier(producer.expression) || producer.expression.text !== 'fetch' ||
        producer.arguments.length < 1 || producer.arguments.length > 2 || producer.arguments.some(ts.isSpreadElement) ||
        !pureGlobal(producer.expression, new Set(['fetch'])) || !isolatedBuiltin('fetch') ||
        !isolatedBuiltin('Response')) return false;
    // A direct return/throw ends the failure path. A later handoff in
    // this function body cannot affect the read on that path. Nested
    // declarations can be hoisted, so never order their captures by offset.
    const ordered = exitGate && !exitGate.elseStatement && ts.isFunctionLike(block.parent) &&
      block.parent.body === block && !block.parent.asteriskToken &&
      block.statements[block.statements.indexOf(exitGate) - 1] === response.parent.parent;
    // Only status reads may share the response. Otherwise a listener or
    // alias could replace the body reader before it runs.
    let safe = true;
    const symbol = checker.getSymbolAtLocation(response.name);
    walkLocal(source, symbol, response.name, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === response.name || ref === receiver) return;
      const access = ref.parent;
      if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      if (ordered && ref.pos >= exitGate.end) {
        for (let item = ref.parent; item !== block; item = item.parent) {
          if (!item || ts.isFunctionLike(item) || ts.isClassLike(item) || ts.isModuleDeclaration(item)) {
            safe = false; return;
          }
        }
        return;
      }
      if (ordered && ts.isPropertyAccessExpression(access) && access.expression === ref &&
          access.name.text === 'body' && ts.isPrefixUnaryExpression(access.parent) &&
          access.parent.operator === ts.SyntaxKind.ExclamationToken &&
          access.pos >= exitGate.expression.pos && access.end <= exitGate.expression.end) return;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref ||
          !['ok', 'status', 'statusText'].includes(access.name.text)) safe = false;
    });
    return safe && !isWritten(source, checker, symbol, { properties: true });
  }
  // A fresh native JSON result cannot supply a custom toJSON callback.
  // Require adjacent statements, a passive guard and a single throw so
  // nothing can replace its field or introduce an assertion before use.
  function nativeJsonError(call) {
    if (call.questionDotToken || call.expression.questionDotToken || call.arguments.length !== 1 ||
        !ts.isTemplateSpan(call.parent) || !ts.isIdentifier(call.expression.expression) ||
        call.expression.expression.text !== 'JSON' || !pureGlobal(call.expression.expression, new Set(['JSON'])) ||
        !isolatedBuiltin('JSON')) return false;
    const message = call.parent.parent, error = message.parent;
    if (message.templateSpans.length !== 1 || !ts.isNewExpression(error) || !ambientError(error.expression) ||
        error.arguments?.length !== 1 || error.arguments[0] !== message || !ts.isThrowStatement(error.parent)) return false;
    const branch = error.parent.parent;
    if (ts.isBlock(branch) && branch.statements.length !== 1) return false;
    const gate = ts.isBlock(branch) ? branch.parent : branch;
    if (!ts.isIfStatement(gate) || gate.elseStatement || !ts.isBlock(gate.parent)) return false;
    const field = call.arguments[0], test = gate.expression;
    if (!ts.isPropertyAccessExpression(field) || field.questionDotToken ||
        ['__proto__', 'prototype', 'constructor'].includes(field.name.text) ||
        !ts.isPropertyAccessExpression(test) || test.name.text !== 'length' ||
        !ts.isPropertyAccessExpression(test.expression) || test.expression.name.text !== field.name.text) return false;
    const body = singleVariable(field.expression), statements = gate.parent.statements;
    if (!body || body !== singleVariable(test.expression.expression) || !body.initializer ||
        !(body.parent.flags & ts.NodeFlags.Const) || body.parent.parent.modifiers?.length ||
        body.parent.parent !== statements[statements.indexOf(gate) - 1]) return false;
    const json = awaitedCall(body.initializer);
    return !!json && !json.arguments.length && ts.isPropertyAccessExpression(json.expression) &&
      !json.expression.questionDotToken && json.expression.name.text === 'json' &&
      nativeResponseRead(json.expression.expression, gate.parent, body.pos);
  }
  // This proves only the JSON call. The branch walker must still check
  // every other call and constructor before ruling out a gated assertion.
  function nativeJsonBranch(call) {
    if (call.arguments.length || call.questionDotToken || call.expression.questionDotToken ||
        !ts.isAwaitExpression(call.parent)) return false;
    const receiver = call.expression.expression;
    const reply = singleVariable(receiver);
    if (!reply) return false;
    let value = call.parent;
    while (ts.isAsExpression(value.parent) || ts.isParenthesizedExpression(value.parent))
      value = value.parent;
    const decl = value.parent;
    if (!ts.isVariableDeclaration(decl) || decl.initializer !== value || !ts.isIdentifier(decl.name) ||
        singleVariable(decl.name) !== decl || !(decl.parent.flags & ts.NodeFlags.Const)) return false;
    const branch = decl.parent.parent.parent;
    if (!ts.isBlock(branch) || branch.statements[0] !== decl.parent.parent) return false;
    const gate = branch.parent;
    if (!ts.isIfStatement(gate) || gate.thenStatement !== branch || !ts.isBlock(gate.parent) ||
        gate.parent.statements[gate.parent.statements.indexOf(gate) - 1] !== reply.parent.parent) return false;
    const status = gate.expression;
    return ts.isPropertyAccessExpression(status) && !status.questionDotToken && status.name.text === 'ok' &&
      singleVariable(status.expression) === reply && nativeResponseRead(receiver, gate.parent, gate.pos);
  }
  // A plain return record can carry native response data out of
  // a failure branch. Do not generalize to wrappers or custom readers.
  function nativeJsonReturn(call) {
    if (call.arguments.length || call.questionDotToken || call.expression.questionDotToken ||
        !ts.isAwaitExpression(call.parent) || !ts.isPropertyAssignment(call.parent.parent)) return false;
    const record = call.parent.parent.parent;
    if (!ts.isObjectLiteralExpression(record) || !ts.isReturnStatement(record.parent) ||
        !record.properties.every(prop => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) &&
          !['__proto__', 'then'].includes(prop.name.text) && (prop.initializer === call.parent ||
            ts.isPropertyAccessExpression(prop.initializer) && prop.initializer.name.text === 'status' &&
            singleVariable(prop.initializer.expression) === singleVariable(call.expression.expression)))) return false;
    const branch = record.parent.parent;
    if (!ts.isBlock(branch) || branch.statements.length !== 1) return false;
    const gate = branch.parent;
    return ts.isIfStatement(gate) && gate.thenStatement === branch && ts.isBlock(gate.parent) &&
      nativeResponseRead(call.expression.expression, gate.parent, gate.pos, gate);
  }
  // A direct text read interpolated into a thrown Error is diagnostic
  // data. Do not infer anything about other calls or gates in the branch.
  function nativeErrorText(call) {
    if (call.arguments.length || call.questionDotToken || call.expression.questionDotToken ||
        !ts.isAwaitExpression(call.parent) || !ts.isTemplateSpan(call.parent.parent)) return false;
    const message = call.parent.parent.parent, error = message.parent;
    if (!ts.isNewExpression(error) || !ambientError(error.expression) || error.arguments?.length !== 1 ||
        error.arguments[0] !== message || !ts.isThrowStatement(error.parent)) return false;
    const branch = error.parent.parent;
    const gate = ts.isBlock(branch) ? branch.parent : branch;
    return ts.isIfStatement(gate) && ts.isBlock(gate.parent) &&
      nativeResponseRead(call.expression.expression, gate.parent, gate.pos,
        ts.isBlock(branch) && branch.statements.length === 1 ? gate : null);
  }
  // Project from a const response immediately preceding the copied field.
  // Passing a client or its Page elsewhere before the read invalidates it.
  function clientField(field, block, index) {
    const lines = block.statements, before = lines[index - 2];
    if (!before || !ts.isVariableStatement(before) || before.declarationList.declarations.length !== 1 ||
        !(before.declarationList.flags & ts.NodeFlags.Const) || !scope?.jsonClient || touchesPrototype(source) ||
        hasDynamicLexicalScope()) return false;
    const result = before.declarationList.declarations[0];
    if (!result.initializer) return false;
    let node = field, count = 0;
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (++count > 12 || (ts.isPropertyAccessExpression(node) ?
          ['__proto__','constructor','prototype'].includes(node.name.text) :
          !ts.isNumericLiteral(node.argumentExpression))) return false;
      node = node.expression;
    }
    if (!count || !ts.isIdentifier(node)) return false;
    const key = checker.getSymbolAtLocation(node);
    if (key?.declarations?.length !== 1) return false;
    if (ts.isObjectBindingPattern(result.name)) {
      const part = result.name.elements[0];
      if (result.name.elements.length !== 1 || part.initializer || part.dotDotDotToken ||
          !ts.isIdentifier(part.name) || part.propertyName || key.declarations[0] !== part ||
          ['__proto__','constructor','prototype'].includes(part.name.text)) return false;
    } else if (!ts.isIdentifier(result.name) || key.declarations[0] !== result) return false;
    const call = awaitedCall(result.initializer);
    if (!call || !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken) return false;
    const client = singleVariable(call.expression.expression);
    if (!client?.initializer || !(client.parent.flags & ts.NodeFlags.Const) || client.parent.parent.parent !== block ||
        client.end >= before.getStart(source) || !ts.isNewExpression(client.initializer) ||
        client.initializer.arguments?.length !== 1) return false;
    const page = client.initializer.arguments[0];
    if (!ts.isIdentifier(page)) return false;
    const binding = checker.getSymbolAtLocation(page)?.declarations?.[0];
    if (!binding || !ts.isBindingElement(binding) || binding.parent.parent.parent.body !== block ||
        !binding.parent.elements.every(item => item === binding || !item.dotDotDotToken &&
          ts.isIdentifier(item.propertyName || item.name) && !['page','context','request'].includes((item.propertyName || item.name).text)))
      return false;
    function later(ref) {
      if (ref.pos < before.end) return false;
      for (let item = ref.parent; item && item !== block; item = item.parent) {
        if (ts.isFunctionDeclaration(item)) return false;
        if (item.parent === block) return item.pos >= before.end;
      }
      return false;
    }
    if (!officialFixture(page, 'page', 0, ref => ref === page || later(ref)) ||
        provenance(page).kind !== 'page') return false;
    const names = [], allowed = new Set([client.name, page, binding.name]);
    for (const line of lines.slice(lines.indexOf(client.parent.parent) + 1, index - 1)) {
      const expr = ts.isVariableStatement(line) && line.declarationList.declarations.length === 1 ?
        line.declarationList.declarations[0].initializer : ts.isExpressionStatement(line) && line.expression;
      const op = expr && awaitedCall(expr);
      if (!op || !ts.isPropertyAccessExpression(op.expression) || op.expression.questionDotToken ||
          singleVariable(op.expression.expression) !== client) continue;
      names.push(op.expression.name.text);
      allowed.add(op.expression.expression);
    }
    if (!names.length || !allowed.has(call.expression.expression)) return false;
    let safe = true;
    for (const id of [page, client.name]) {
      const symbol = checker.getSymbolAtLocation(id);
      walkLocal(source, symbol, id, ref => {
        if (!safe || !ts.isIdentifier(ref) || allowed.has(ref) || later(ref)) return;
        if (checker.getSymbolAtLocation(ref) === symbol ||
            ts.isShorthandPropertyAssignment(ref.parent) && checker.getShorthandAssignmentValueSymbol(ref.parent) === symbol)
          safe = false;
      });
    }
    return safe && scope.jsonClient(scope.constructed(filename, client.initializer), names);
  }
  // A freshly stored URL capture may be absent. A literal empty fallback
  // keeps that path falsy. Do not infer a value at a later use of the key.
  function urlCapture(field, immediate = false) {
    if (!ts.isBinaryExpression(field) || field.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken ||
        (immediate ? field.right.kind !== ts.SyntaxKind.NullKeyword :
          !ts.isStringLiteralLike(field.right) || field.right.text !== '') || touchesPrototype(source) ||
        hasDynamicLexicalScope()) return false;
    const read = field.left;
    if (!ts.isElementAccessExpression(read) || !read.questionDotToken ||
        !ts.isNumericLiteral(read.argumentExpression) || !/^(?:0|[1-9][0-9]{0,8})$/.test(read.argumentExpression.text))
      return false;
    const match = read.expression;
    if (!ts.isCallExpression(match) || match.questionDotToken || match.arguments.length !== 1 ||
        !ts.isRegularExpressionLiteral(match.arguments[0]) || !ts.isPropertyAccessExpression(match.expression) ||
        match.expression.questionDotToken || match.expression.name.text !== 'match') return false;
    const url = match.expression.expression;
    if (!ts.isCallExpression(url) || url.questionDotToken || url.arguments.length ||
        !ts.isPropertyAccessExpression(url.expression) || url.expression.questionDotToken ||
        url.expression.name.text !== 'url' || !ts.isIdentifier(url.expression.expression)) return false;
    const page = url.expression.expression;
    if (immediate) {
      const fn = ts.getContainingFunction(field);
      return !!fn && ts.isArrowFunction(fn) && fn.body === field.parent.parent.parent &&
        ts.isCallExpression(fn.parent) && fn.parent.arguments.at(-1) === fn &&
        fn.parameters.length === 1 && !fn.parameters[0].initializer && !fn.parameters[0].dotDotDotToken &&
        ts.isObjectBindingPattern(fn.parameters[0].name) && fn.parameters[0].name.elements.length === 1 &&
        checker.getSymbolAtLocation(page)?.declarations?.[0]?.parent === fn.parameters[0].name &&
        !!scope.captureContext?.(filename, fn.parent.expression, true) && isolatedPage(page, false, 'immediate');
    }
    function pageRead(ref) {
      if (requestViewArgument(ref, () => false)) return true;
      const check = ref.parent, method = check.parent;
      return ts.isCallExpression(check) && !check.questionDotToken && check.arguments.length === 1 &&
        check.arguments[0] === ref && ts.isIdentifier(check.expression) && !customMatchers() &&
        expression(check.expression).kind === 'expect' && ts.isPropertyAccessExpression(method) &&
        !method.questionDotToken && method.name.text === 'toHaveURL' && ts.isCallExpression(method.parent) &&
        method.parent.expression === method && !method.parent.questionDotToken &&
        ts.isAwaitExpression(method.parent.parent) && ts.isExpressionStatement(method.parent.parent.parent);
    }
    return officialFixture(page, 'page', 0, pageRead) && provenance(page).kind === 'page';
  }
  // A synchronous helper returning fresh object literals or null cannot
  // return a Locator or Promise. The caller checks only for presence, not
  // the contents of the record. Nested functions have their own returns.
  function freshRecordKind(check) {
    const subject = check.arguments[0], statement = check.parent.parent.parent;
    if (!ts.isIdentifier(subject) || check.arguments.length !== 1 ||
        !ts.isExpressionStatement(statement) || !ts.isBlock(statement.parent)) return null;
    const lines = statement.parent.statements, decl = singleVariable(subject);
    if (!decl?.initializer || !(decl.parent.flags & ts.NodeFlags.Const) ||
        decl.parent.parent !== lines[lines.indexOf(statement) - 1]) return null;
    const call = decl.initializer;
    if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression) ||
        hasDynamicLexicalScope() || touchesPrototype(source) || !ts.isExternalModule(source)) return null;
    const symbol = checker.getSymbolAtLocation(call.expression);
    const fn = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.parent !== source || fn.asteriskToken ||
        fn.modifiers?.length || isWritten(source, checker, symbol, { properties: true })) return null;
    const values = returnExpressions(fn);
    if (!values?.length) return null;
    let record = false, nullable = false;
    for (const value of values) {
      if (value.kind === ts.SyntaxKind.NullKeyword) { nullable = true; continue; }
      if (!ts.isObjectLiteralExpression(value) || !value.properties.every(prop =>
        (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
        ts.isIdentifier(prop.name) && !['__proto__', 'then'].includes(prop.name.text))) return null;
      record = true;
    }
    return !record ? null : nullable ? 'nullable' : 'always-object';
  }
  // An untagged template with fixed text always produces a nonempty
  // primitive string if evaluation finishes. Only use that fact at the
  // next hard truthiness check, never as a type for the shared variable.
  function assignedNonemptyTemplate(call) {
    if (call.arguments.length !== 1 || !ts.isIdentifier(call.expression) ||
        !ts.isIdentifier(call.arguments[0]) || call.questionDotToken) return false;
    const matcher = call.parent, check = matcher.parent, line = check.parent;
    if (!ts.isPropertyAccessExpression(matcher) || matcher.expression !== call ||
        matcher.questionDotToken || matcher.name.text !== 'toBeTruthy' ||
        !ts.isCallExpression(check) || check.expression !== matcher || check.questionDotToken ||
        check.arguments.length || !ts.isExpressionStatement(line) || !ts.isBlock(line.parent)) return false;
    const lines = line.parent.statements, prior = lines[lines.indexOf(line) - 1];
    if (!prior || !ts.isExpressionStatement(prior)) return false;
    const write = prior.expression;
    if (!ts.isBinaryExpression(write) || write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isIdentifier(write.left) || !ts.isExternalModule(source) || hasDynamicLexicalScope() ||
        customMatchers()) return false;
    const decl = singleVariable(call.arguments[0]);
    if (!decl || singleVariable(write.left) !== decl || !(decl.parent.flags & ts.NodeFlags.Let) ||
        decl.parent.parent.modifiers?.length || decl.end >= prior.getStart(source)) return false;
    let value = unwrap(write.right);
    if (ts.isIdentifier(value)) {
      const origin = singleVariable(value);
      if (!origin?.initializer || !(origin.parent.flags & ts.NodeFlags.Const) ||
          origin.end >= prior.getStart(source) || isWritten(source, checker, checker.getSymbolAtLocation(value)))
        return false;
      value = unwrap(origin.initializer);
    }
    return ts.isTemplateExpression(value) && (value.head.text.length > 0 ||
      value.templateSpans.some(span => span.literal.text.length > 0));
  }
  // A value copied immediately before a truthiness check can be missing.
  // This is a use-site proof, not a type for a shared let binding.
  // Across callbacks no ordering is implied. Prove only that every value
  // is null or a primitive capture, never that the capture actually exists.
  function nullableCapture(call) {
    const subject = call.arguments[0];
    if (ts.isElementAccessExpression(subject) && ts.isNumericLiteral(subject.argumentExpression) &&
        /^(?:0|[1-9][0-9]{0,8})$/.test(subject.argumentExpression.text) && ts.isIdentifier(subject.expression)) {
      const array = singleVariable(subject.expression);
      if (!array || !ts.isCallExpression(array.initializer ?? array)) return false;
      for (const site of identifierWrites()) {
        if (!site.assignment || !ts.isElementAccessExpression(site.node.right)) continue;
        const ref = unwrap(site.node.right.expression);
        if (ts.isIdentifier(ref) && singleVariable(ref) === array && sharedCapture(site.node.left)) return true;
      }
      return false;
    }
    return sharedCapture(subject);
  }
  function sharedCapture(id) {
    const decl = singleVariable(id);
    if (!decl || decl.initializer?.kind !== ts.SyntaxKind.NullKeyword || !(decl.parent.flags & ts.NodeFlags.Let) ||
        decl.parent.parent.modifiers?.length || !stablePrototypes() || customMatchers()) return false;
    const key = checker.getSymbolAtLocation(id);
    if (isWritten(source, checker, key, { properties: true, propertyOnly: true })) return false;
    let found = false;
    for (const site of identifierWrites()) {
      if (site.symbol !== key) continue;
      const write = site.node;
      if (!site.assignment || write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          !ts.isIdentifier(write.left) || !ts.isExpressionStatement(write.parent) || write.pos < decl.end) return false;
      if (write.right.kind === ts.SyntaxKind.NullKeyword) continue;
      const read = write.right;
      if (!ts.isElementAccessExpression(read) || !ts.isNumericLiteral(read.argumentExpression) ||
          !/^(?:0|[1-9][0-9]{0,8})$/.test(read.argumentExpression.text)) return false;
      const parts = unwrap(read.expression), binding = singleVariable(parts);
      if (!binding?.initializer || !(binding.parent.flags & ts.NodeFlags.Const) ||
          binding.parent.parent.parent !== write.parent.parent || binding.end >= write.getStart(source)) return false;
      const match = binding.initializer;
      if (!ts.isCallExpression(match) || match.questionDotToken || match.arguments.length !== 1 ||
          !ts.isRegularExpressionLiteral(match.arguments[0]) || !ts.isPropertyAccessExpression(match.expression) ||
          match.expression.questionDotToken || match.expression.name.text !== 'match') return false;
      const url = match.expression.expression;
      if (!ts.isCallExpression(url) || url.questionDotToken || url.arguments.length ||
          !ts.isPropertyAccessExpression(url.expression) || url.expression.questionDotToken ||
          url.expression.name.text !== 'url') return false;
      const page = url.expression.expression, fn = ts.getContainingFunction(write);
      if (!fn || !ts.isArrowFunction(fn) || fn.body !== write.parent.parent || !ts.isCallExpression(fn.parent) ||
          fn.parent.arguments.at(-1) !== fn || fn.parameters.length !== 1 || fn.parameters[0].initializer ||
          !ts.isObjectBindingPattern(fn.parameters[0].name) || fn.parameters[0].name.elements.length !== 1 ||
          !ts.isIdentifier(page) || checker.getSymbolAtLocation(page)?.declarations?.[0]?.parent !== fn.parameters[0].name ||
          !scope.captureContext?.(filename, fn.parent.expression) || !isolatedPage(page, false, true)) return false;
      const symbol = checker.getSymbolAtLocation(parts);
      let safe = true;
      walk(source, ref => {
        if (!safe || !ts.isIdentifier(ref) || ref === parts || ref === binding.name) return;
        const use = ref.parent;
        if (ts.isShorthandPropertyAssignment(use) && checker.getShorthandAssignmentValueSymbol(use) === symbol) safe = false;
        if (checker.getSymbolAtLocation(ref) !== symbol) return;
        // Reading an index for an assertion does not expose the match array.
        safe = ts.isElementAccessExpression(use) && use.expression === ref &&
          ts.isNumericLiteral(use.argumentExpression) && ts.isCallExpression(use.parent) &&
          use.parent.arguments[0] === use && ts.isIdentifier(use.parent.expression) &&
          expression(use.parent.expression).kind === 'expect';
      });
      if (!safe) return false;
      found = true;
    }
    return found;
  }
  // A direct null check on a fresh factory result. The selected field
  // must be an own data property on every return path. Do not infer any
  // shape for other fields or trust the declared return type.
  function nullableFactoryField(check) {
    const field = check.arguments[0];
    if (!ts.isPropertyAccessExpression(field) || field.questionDotToken || !ts.isIdentifier(field.expression) ||
        check.arguments.length !== 1 || !ts.isIdentifier(check.expression) || customMatchers() ||
        !stablePrototypes()) return false;
    const result = singleVariable(field.expression), init = result?.initializer;
    if (!init || !(result.parent.flags & ts.NodeFlags.Const) || !ts.isCallExpression(init) ||
        !ts.isIdentifier(init.expression) || init.questionDotToken) return false;
    const line = check.parent.parent.parent.parent, block = result.parent.parent.parent;
    if (!ts.isBlock(block) || !ts.isExpressionStatement(line) || line.parent !== block) return false;
    const index = block.statements.indexOf(result.parent.parent), end = block.statements.indexOf(line);
    if (index < 0 || end <= index) return false;
    // Permit only synchronous, zero-argument checks of sibling fields
    // through the same expect binding between construction and this read.
    for (const prior of block.statements.slice(index + 1, end)) {
      const matcher = ts.isExpressionStatement(prior) && prior.expression;
      if (!matcher || !ts.isCallExpression(matcher) || matcher.questionDotToken || matcher.arguments.length ||
          !ts.isPropertyAccessExpression(matcher.expression) || matcher.expression.questionDotToken ||
          !['toBeUndefined', 'toBeDefined'].includes(matcher.expression.name.text)) return false;
      const previous = matcher.expression.expression;
      if (!ts.isCallExpression(previous) || previous.questionDotToken || !ts.isIdentifier(previous.expression) ||
          checker.getSymbolAtLocation(previous.expression) !== checker.getSymbolAtLocation(check.expression) ||
          previous.arguments.length !== 1 || !ts.isPropertyAccessExpression(previous.arguments[0]) ||
          previous.arguments[0].questionDotToken || singleVariable(previous.arguments[0].expression) !== result) return false;
    }
    const key = checker.getSymbolAtLocation(init.expression);
    const spec = key?.declarations?.length === 1 && key.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly ||
        isWritten(source, checker, key, { properties: true })) return false;
    const path = spec.parent.parent.parent.moduleSpecifier;
    if (!ts.isStringLiteral(path) || !path.text.startsWith('.')) return false;
    const target = scope.importedFunction?.(filename, path.text, (spec.propertyName ?? spec.name).text);
    if (!target) return false;
    const { fn, model } = target;
    if (!ts.isFunctionDeclaration(fn) || fn.asteriskToken || !fn.body ||
        fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword) || touchesPrototype(model.source)) return false;
    const returns = returnExpressions(fn);
    if (!returns?.length) return false;
    const symbol = id => ts.isShorthandPropertyAssignment(id.parent) ?
      model.checker.getShorthandAssignmentValueSymbol(id.parent) : model.checker.getSymbolAtLocation(id);
    function data(prop) {
      return (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) && !prop.objectAssignmentInitializer) &&
        ts.isIdentifier(prop.name) && !['__proto__', 'then'].includes(prop.name.text);
    }
    function record(value) {
      return ts.isObjectLiteralExpression(value) && value.properties.every(prop => {
        if (data(prop)) return true;
        const spread = ts.isSpreadAssignment(prop) && unwrap(prop.expression);
        return !!spread && ts.isBinaryExpression(spread) && spread.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
          ts.isObjectLiteralExpression(spread.right) && spread.right.properties.every(data);
      });
    }
    const bindings = new Set(), uses = new Set();
    let nullable = false, fresh = false;
    for (const value of returns) {
      if (!ts.isObjectLiteralExpression(value) || !value.properties.every(data)) return false;
      const fields = value.properties.filter(prop => prop.name.text === field.name.text);
      if (fields.length !== 1) return false;
      const item = ts.isShorthandPropertyAssignment(fields[0]) ? fields[0].name : fields[0].initializer;
      if (item.kind === ts.SyntaxKind.NullKeyword) { nullable = true; continue; }
      if (ts.isIdentifier(item)) {
        const local = symbol(item), decl = local?.declarations?.length === 1 && local.declarations[0];
        if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer ||
            !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.parent.parent !== fn.body ||
            decl.end > value.pos || !record(decl.initializer)) return false;
        bindings.add(local);
        uses.add(decl.name);
        uses.add(item);
      } else if (!record(item)) return false;
      fresh = true;
    }
    if (!nullable || !fresh) return false;
    let safe = true;
    walk(model.source, id => {
      if (ts.isWithStatement(id) || ts.isIdentifier(id) &&
          (id.text === 'eval' || !uses.has(id) && bindings.has(symbol(id)))) safe = false;
    });
    return safe;
  }
  function freshJsonField(field, previous, block) {
    if (!ts.isPropertyAccessExpression(field) || field.questionDotToken ||
        ['__proto__', 'constructor', 'prototype'].includes(field.name.text)) return false;
    const body = singleVariable(field.expression);
    if (!body || body.parent.parent !== previous || !(body.parent.flags & ts.NodeFlags.Const) ||
        !body.initializer || body.parent.parent.modifiers?.length) return false;
    const json = awaitedCall(body.initializer);
    if (!json || json.arguments.length || !ts.isPropertyAccessExpression(json.expression) ||
        json.expression.questionDotToken || json.expression.name.text !== 'json') return false;
    return nativeResponseRead(json.expression.expression, block, body.pos);
  }
  // A native JSON result contains no callable own find method. On
  // successful return a direct array search yields data or undefined.
  // Keep this fact local to the first synchronous truthiness check.
  function freshJsonSearch(search, previous, block) {
    if (!ts.isCallExpression(search) || search.questionDotToken || search.arguments.length !== 1 ||
        !ts.isPropertyAccessExpression(search.expression) || search.expression.questionDotToken ||
        search.expression.name.text !== 'find' || !searchPredicate(search.arguments[0]) ||
        !stablePrototypes() || !isolatedBuiltin('Array') || customMatchers()) return false;
    let rows = search.expression.expression;
    if (ts.isPropertyAccessExpression(rows)) {
      if (rows.questionDotToken || [Object, Array, Number, Boolean, String].some(
          type => rows.name.text in type.prototype)) return false;
      rows = rows.expression;
    }
    const parsed = singleVariable(rows);
    if (!parsed || parsed.parent.parent !== previous || previous.modifiers?.length ||
        !(parsed.parent.flags & ts.NodeFlags.Const) || !parsed.initializer) return false;
    const read = awaitedCall(parsed.initializer);
    if (!read || read.arguments.length || !ts.isPropertyAccessExpression(read.expression) ||
        read.expression.questionDotToken || read.expression.name.text !== 'json' ||
        !nativeResponseRead(read.expression.expression, block, parsed.pos)) return false;
    const symbol = checker.getSymbolAtLocation(rows);
    let isolated = true;
    walkLocal(source, symbol, parsed.name, ref => {
      if (!isolated || ref === parsed.name || ref === rows || !ts.isIdentifier(ref)) return;
      const binding = ts.isShorthandPropertyAssignment(ref.parent) ?
        checker.getShorthandAssignmentValueSymbol(ref.parent) : checker.getSymbolAtLocation(ref);
      if (binding === symbol) isolated = false;
    });
    return isolated;
  }
  function freshScalarField(call) {
    const subject = call.arguments[0];
    if (!ts.isIdentifier(call.expression) || call.arguments.length !== 1) return false;
    const matcher = call.parent, check = matcher.parent;
    if (!ts.isPropertyAccessExpression(matcher) || matcher.expression !== call ||
        !ts.isCallExpression(check) || check.expression !== matcher || !ts.isExpressionStatement(check.parent) ||
        !ts.isBlock(check.parent.parent)) return false;
    const lines = check.parent.parent.statements;
    const index = lines.indexOf(check.parent);
    if (index < 1) return false;
    const copy = lines[index - 1];
    // No intervening statement can expose the parsed value before this read.
    // Exclude inherited names even when the JSON omits the requested key.
    if (ts.isPropertyAccessExpression(subject)) {
      return index >= 2 && ![Object, Array, String, Number, Boolean].some(
        type => subject.name.text in type.prototype) &&
        freshJsonField(subject, copy, check.parent.parent);
    }
    const decl = singleVariable(subject);
    if (!decl || decl.parent.parent.modifiers?.length) return false;
    let field;
    if (decl.parent.flags & ts.NodeFlags.Const) {
      if (decl.parent.parent !== copy || !decl.initializer) return false;
      field = unwrap(decl.initializer);
    } else {
      const write = ts.isExpressionStatement(copy) && copy.expression;
      if (!(decl.parent.flags & ts.NodeFlags.Let) || decl.end >= copy.pos ||
          !write || !ts.isBinaryExpression(write) || write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          singleVariable(write.left) !== decl) return false;
      // A shared nullable slot can change across callbacks. Only this
      // synchronous check consumes the immediately preceding assignment.
      if (decl.initializer) return decl.initializer.kind === ts.SyntaxKind.NullKeyword &&
        !customMatchers() && urlCapture(write.right, true);
      field = unwrap(write.right);
    }
    if (index >= 3 && (decl.parent.flags & ts.NodeFlags.Const) &&
        freshJsonSearch(field, lines[index - 2], check.parent.parent)) return true;
    if (urlCapture(field)) return true;
    if (index >= 3 && (decl.parent.flags & ts.NodeFlags.Const) && clientField(field, check.parent.parent, index)) return true;
    return index >= 3 && freshJsonField(field, lines[index - 2], check.parent.parent);
  }
  // Only the native predicate result is boolean. The array can contain
  // arbitrary objects, including Locators. Never classify its elements as data.
  function arrayPredicate(owner) {
    const decl = singleVariable(owner);
    if (!decl?.initializer || !(decl.parent.flags & ts.NodeFlags.Const) ||
        !ts.isBlock(decl.parent.parent.parent) || !ts.getContainingFunction(decl) ||
        !isolatedBuiltin('Array')) return false;
    function unaryCallback(call) {
      if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1) return false;
      const fn = call.arguments[0];
      if (!ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1) return false;
      const param = fn.parameters[0];
      return ts.isIdentifier(param.name) && !param.initializer && !param.dotDotDotToken;
    }
    // A local transform can receive the array itself. Require its sole use
    // to start a native pipeline. A callback may otherwise reach the source
    // array through its third argument or the implicit arguments object.
    function unaryDeclaration(fn) {
      if (!fn || !ts.isFunctionDeclaration(fn) || fn.modifiers?.length || fn.asteriskToken ||
          fn.parameters.length !== 1 || fn.body?.statements.length !== 1 ||
          !ts.isReturnStatement(fn.body.statements[0])) return false;
      const p = fn.parameters[0];
      if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) return false;
      let safe = true;
      walk(fn.body, node => {
        if (ts.isIdentifier(node) && ['arguments', 'caller'].includes(node.text)) safe = false;
      });
      return safe;
    }
    function pipeline(call, split) {
      if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression) ||
          call.arguments.length !== 1) return false;
      const fn = helperReturns(call)?.fn;
      if (!unaryDeclaration(fn)) return false;
      let value = fn.body.statements[0].expression;
      if (!value) return false;
      for (const method of ['map', 'filter']) {
        if (!unaryCallback(value) || !ts.isPropertyAccessExpression(value.expression) ||
            value.expression.questionDotToken || value.expression.name.text !== method) return false;
        value = value.expression.expression;
      }
      if (split) {
        const read = awaitedCall(call.arguments[0]);
        if (!read || !ts.isPropertyAccessExpression(read.expression) || read.expression.name.text !== 'text' ||
            !responseRead(read) || !isolatedBuiltin('String') ||
            !ts.isCallExpression(value) || value.questionDotToken || value.arguments.length !== 1 ||
            !ts.isStringLiteralLike(value.arguments[0]) || !ts.isPropertyAccessExpression(value.expression) ||
            value.expression.questionDotToken || value.expression.name.text !== 'split') return false;
        value = value.expression.expression;
      }
      const param = fn.parameters[0].name;
      const binding = checker.getSymbolAtLocation(param);
      if (!binding || !ts.isIdentifier(value) || checker.getSymbolAtLocation(value) !== binding) return false;
      let privateUse = true;
      walk(fn.body, node => {
        if (node !== value && ts.isIdentifier(node) && (checker.getSymbolAtLocation(node) === binding ||
            (ts.isShorthandPropertyAssignment(node.parent) &&
             checker.getShorthandAssignmentValueSymbol(node.parent) === binding))) privateUse = false;
      });
      return privateUse;
    }
    function projection(call) {
      if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 ||
          !ts.isIdentifier(call.arguments[0])) return false;
      const binding = checker.getSymbolAtLocation(call.arguments[0]);
      return binding?.declarations?.length === 1 && unaryDeclaration(binding.declarations[0]) &&
        !isWritten(source, checker, binding);
    }
    const fromText = pipeline(decl.initializer, true);
    let builder = decl.initializer;
    if (!ts.isCallExpression(builder) || builder.questionDotToken) return false;
    const access = builder.expression;
    if (ts.isPropertyAccessExpression(access) && !access.questionDotToken &&
        access.name.text === 'map' && unaryCallback(builder)) builder = access.expression;
    // JSON cannot carry a custom filter function. If this call returns,
    // the native filter produced a fresh array, regardless of element type.
    if (ts.isPropertyAccessExpression(access) && access.name.text === 'filter') {
      if (access.questionDotToken || !unaryCallback(builder)) return false;
      const base = unwrap(access.expression);
      if (!ts.isBinaryExpression(base) || base.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken ||
          !ts.isArrayLiteralExpression(base.right) || base.right.elements.length) return false;
      const field = base.left;
      if (!ts.isPropertyAccessExpression(field) || field.questionDotToken ||
          ['__proto__', 'constructor', 'prototype'].includes(field.name.text)) return false;
      const payload = singleVariable(field.expression);
      const lines = decl.parent.parent.parent.statements;
      if (!payload?.initializer || !(payload.parent.flags & ts.NodeFlags.Const) ||
          lines[lines.indexOf(decl.parent.parent) - 1] !== payload.parent.parent) return false;
      const json = awaitedCall(payload.initializer);
      if (!json || !ts.isPropertyAccessExpression(json.expression) ||
          json.expression.name.text !== 'json' || !responseRead(json)) return false;
      const binding = checker.getSymbolAtLocation(payload.name);
      let privateRead = true;
      walkLocal(source, binding, payload.name, ref => {
        if (ref === payload.name || ref === field.expression || !ts.isIdentifier(ref)) return;
        if (checker.getSymbolAtLocation(ref) === binding || (ts.isShorthandPropertyAssignment(ref.parent) &&
            checker.getShorthandAssignmentValueSymbol(ref.parent) === binding)) privateRead = false;
      });
      if (!privateRead) return false;
    } else if (!fromText) {
      if (!ts.isCallExpression(builder) || builder.questionDotToken || !ts.isIdentifier(builder.expression)) return false;
      const helper = helperReturns(builder);
      if (!helper || helper.fn.modifiers?.length || helper.fn.asteriskToken || !returnExpressions(helper.fn) ||
          !freshAccumulator(builder, helper, value => !ts.isSpreadElement(value))) return false;
    }
    const symbol = checker.getSymbolAtLocation(decl.name);
    let safe = !isWritten(source, checker, symbol, { properties: true });
    walkLocal(source, symbol, decl.name, ref => {
      if (!safe || ref === decl.name || !ts.isIdentifier(ref)) return;
      const prop = ref.parent;
      if (ts.isShorthandPropertyAssignment(prop) && checker.getShorthandAssignmentValueSymbol(prop) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      const call = prop.parent;
      if (ref.pos < decl.end || ts.getContainingFunction(ref) !== ts.getContainingFunction(decl)) {
        safe = false;
        return;
      }
      if (fromText) {
        if (ts.isCallExpression(prop) && prop.arguments[0] === ref && pipeline(prop, false)) return;
        if (ts.isElementAccessExpression(prop) && prop.expression === ref && !prop.questionDotToken) {
          const index = prop.argumentExpression;
          if (ts.isNumericLiteral(index) || (ts.isBinaryExpression(index) &&
              index.operatorToken.kind === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(index.right) &&
              ts.isPropertyAccessExpression(index.left) && index.left.name.text === 'length' &&
              ts.isIdentifier(index.left.expression) && checker.getSymbolAtLocation(index.left.expression) === symbol)) return;
        }
        if (ts.isPropertyAccessExpression(prop) && prop.expression === ref && !prop.questionDotToken &&
            prop.name.text === 'map' && call.expression === prop && projection(call)) return;
      }
      if (!ts.isPropertyAccessExpression(prop) || prop.expression !== ref || prop.questionDotToken ||
          (prop.name.text !== 'length' && (!['some', 'every', 'map'].includes(prop.name.text) ||
            !unaryCallback(call) || call.expression !== prop))) safe = false;
    });
    return safe;
  }
  function collectionBoolean(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments ||
        node.arguments.length !== 1 || ts.isSpreadElement(node.arguments[0]) ||
        !ts.isPropertyAccessExpression(node.expression) || node.expression.questionDotToken) return false;
    const owner = node.expression.expression, method = node.expression.name.text;
    if (method === 'isArray') return stableCollection(owner, 'Array');
    if (method === 'some' || method === 'every') return arrayPredicate(owner);
    if (method !== 'has' || !ts.isIdentifier(owner)) return false;
    const symbol = checker.getSymbolAtLocation(owner);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer ||
        !ts.isNewExpression(decl.initializer) || decl.end >= node.getStart(source) ||
        !ts.getContainingFunction(decl) || !stableCollection(decl.initializer.expression, 'Set')) return false;
    if (isolatedSets.has(symbol)) return isolatedSets.get(symbol);
    let safe = !isWritten(source, checker, symbol, { properties: true });
    walkLocal(source, symbol, decl.name, item => {
      if (!safe || item === decl.name || !ts.isIdentifier(item)) return;
      const access = item.parent, call = access.parent;
      if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(item) !== symbol) return;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== item || access.questionDotToken ||
          access.name.text !== 'has' || !ts.isCallExpression(call) || call.expression !== access ||
          call.questionDotToken || call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0])) safe = false;
    });
    isolatedSets.set(symbol, safe);
    return safe;
  }
  // A named import can wrap a Page read. Require the pinned function body,
  // not just its return annotation, and inspect other consumers of the Page.
  const pageHelpers = new Map(), serializedPages = new Map();
  const pageOperations = new Set([...LOCATORS, 'evaluate', 'goto', 'waitForSelector', 'waitForFunction',
    'waitForTimeout', 'focus', 'selectOption', 'click', 'fill', 'waitForLoadState', 'reload']);
  function pageOperation(item) {
    const access = item.parent, call = access.parent;
    return ts.isPropertyAccessExpression(access) && access.expression === item && !access.questionDotToken &&
      pageOperations.has(access.name.text) && ts.isCallExpression(call) && call.expression === access && !call.questionDotToken;
  }
  const selectorHelpers = new Map(), selectorPages = new Map();
  function pageHelper(call, selector = false) {
    if (call.questionDotToken || !ts.isIdentifier(call.expression) || call.arguments.some(ts.isSpreadElement)) return null;
    const symbol = checker.getSymbolAtLocation(call.expression);
    const spec = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly ||
        isWritten(source, checker, symbol, { properties: true })) return null;
    const cache = selector ? selectorHelpers : pageHelpers;
    if (cache.has(symbol)) return cache.get(symbol);
    cache.set(symbol, null);
    const statement = spec.parent.parent.parent;
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return null;
    const helper = scope.importedFunction?.(filename, statement.moduleSpecifier.text, (spec.propertyName || spec.name).text);
    if (!helper) return null;
    const { fn, model, file } = helper, param = fn.parameters[0];
    const directArrow = selector && ts.isArrowFunction(fn) && ts.isCallExpression(fn.body) &&
      ts.isPropertyAccessExpression(fn.body.expression) &&
      ts.isIdentifier(fn.body.expression.expression) && fn.parameters.length === 1;
    const asyncHelper = ts.isFunctionDeclaration(fn) && fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword);
    if (touchesPrototype(model.source) || !(directArrow || asyncHelper) || !fn.body ||
        !param || param.initializer || param.dotDotDotToken || param.questionToken || !ts.isIdentifier(param.name) ||
        !officialType(param.type, 'Page', model.checker, file)) return null;
    const binding = model.checker.getSymbolAtLocation(param.name);
    if (binding?.declarations?.length !== 1 || isWritten(model.source, model.checker, binding, { properties: true })) return null;
    let safe = true;
    walk(fn, item => {
      if (!safe || item === param.name) return;
      if (ts.isWithStatement(item)) safe = false;
      if (!ts.isIdentifier(item)) return;
      // A property name in serialized data is not an arguments-object read.
      if (item.text === 'arguments' || item.text === 'eval') {
        const parent = item.parent;
        if (!(ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) ||
            ts.isPropertySignature(parent)) || parent.name !== item) safe = false;
      }
      if (ts.isShorthandPropertyAssignment(item.parent) && model.checker.getShorthandAssignmentValueSymbol(item.parent) === binding)
        safe = false;
      if (model.checker.getSymbolAtLocation(item) === binding && !pageOperation(item)) safe = false;
    });
    if (!safe) return null;
    if (directArrow && model.checker.getSymbolAtLocation(fn.body.expression.expression) !== binding) return null;
    const line = ts.isBlock(fn.body) && fn.body.statements.length === 1 && fn.body.statements[0];
    const read = line && ts.isReturnStatement(line) && line.expression;
    const serialized = fn.parameters.length === 1 && read && ts.isCallExpression(read) && !read.questionDotToken &&
      ts.isPropertyAccessExpression(read.expression) && !read.expression.questionDotToken &&
      read.expression.name.text === 'evaluate' && ts.isIdentifier(read.expression.expression) &&
      model.checker.getSymbolAtLocation(read.expression.expression) === binding &&
      read.arguments.length === 1 && ts.isArrowFunction(read.arguments[0]) && !read.arguments[0].parameters.length;
    const proof = { serialized: Boolean(serialized), file, fn };
    cache.set(symbol, proof);
    return proof;
  }
  function searchPredicate(fn) {
    if (!ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1) return false;
    const [param] = fn.parameters;
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return false;
    const symbol = checker.getSymbolAtLocation(param.name);
    if (!symbol) return false;
    function part(node, depth = 0) {
      if (depth > 12) return false;
      node = unwrap(node);
      if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken,
          ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind))
        return part(node.left, depth + 1) && part(node.right, depth + 1);
      if (ts.isPropertyAccessExpression(node)) return part(node.expression, depth + 1);
      return (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) ||
        ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ||
        [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind);
    }
    return part(fn.body);
  }
  // A route callback can reach the Page through the request. Accept only
  // a direct fulfillment and reject aliases of the handler argument.
  function fulfillmentRoute(page) {
    const access = page.parent, op = access.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== page || access.questionDotToken ||
        access.name.text !== 'route' || !ts.isCallExpression(op) || op.expression !== access || op.questionDotToken ||
        op.arguments.length !== 2 || !ts.isStringLiteralLike(op.arguments[0]) ||
        !ts.isAwaitExpression(op.parent) || !ts.isExpressionStatement(op.parent.parent)) return false;
    const handler = op.arguments[1];
    if (!ts.isArrowFunction(handler) || handler.parameters.length !== 1) return false;
    const [param] = handler.parameters, call = handler.body;
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken ||
        !ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 ||
        !ts.isObjectLiteralExpression(call.arguments[0]) || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || call.expression.name.text !== 'fulfill' ||
        !ts.isIdentifier(call.expression.expression) || call.expression.expression.text !== param.name.text) return false;
    let safe = true;
    walk(call.arguments[0], id => {
      if (ts.isIdentifier(id) && [param.name.text, 'arguments'].includes(id.text)) safe = false;
    });
    return safe;
  }
  function localRouteSetup(page) {
    const op = page.parent;
    if (!ts.isCallExpression(op) || op.questionDotToken || !ts.isIdentifier(op.expression) ||
        op.arguments[0] !== page || op.arguments.length > 2 ||
        op.arguments.length === 2 && ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(op.arguments[1].kind) ||
        !ts.isAwaitExpression(op.parent) || !ts.isExpressionStatement(op.parent.parent)) return false;
    const defs = checker.getSymbolAtLocation(op.expression)?.declarations;
    const fn = defs?.length === 1 && defs[0];
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.parent !== source || !helperFunction(fn)?.calls.includes(op) ||
        fn.parameters.length !== op.arguments.length || !fn.parameters.every(p =>
          ts.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken && p.name.text !== 'this') ||
        fn.body.statements.length !== 1) return false;
    const [param] = fn.parameters;
    let valid = true, count = 0;
    walk(fn.body, item => {
      if (!ts.isIdentifier(item)) return;
      if (item.text === 'arguments') valid = false;
      if (item.text !== param.name.text) return;
      if (!fulfillmentRoute(item) || checker.getSymbolAtLocation(item)?.declarations?.[0] !== param ||
          item.parent.parent.parent.parent !== fn.body.statements[0]) valid = false;
      count++;
    });
    return valid && count === 1;
  }
  const immediatePages = new Map();
  const capturePages = new Map();
  function isolatedPage(page, selector = false, capture = false) {
    const cache = capture === 'immediate' ? immediatePages : capture ? capturePages : selector ? selectorPages : serializedPages;
    if (!ts.isIdentifier(page) || hasDynamicLexicalScope() || touchesPrototype(source)) return false;
    const symbol = checker.getSymbolAtLocation(page);
    const param = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!param || !ts.isBindingElement(param) || !ts.isIdentifier(param.name) ||
        !ts.isObjectBindingPattern(param.parent) || !ts.isParameter(param.parent.parent) ||
        !ts.isArrowFunction(param.parent.parent.parent) ||
        param.parent.elements.some(entry => entry.dotDotDotToken || entry.initializer ||
          entry.propertyName && !ts.isIdentifier(entry.propertyName)) ||
        param.parent.elements.filter(entry => (entry.propertyName || entry.name).text === 'page').length !== 1 ||
        (param.propertyName || param.name).text !== 'page') return false;
    const owner = provenance(page);
    if (!owner.complete || owner.kind !== 'page') return false;
    if (!cache.has(symbol)) {
      let safe = true;
      walkLocal(source, symbol, param.name, item => {
        if (!safe || item === param.name || !ts.isIdentifier(item)) return;
        const use = item.parent;
        if (ts.isShorthandPropertyAssignment(use) && checker.getShorthandAssignmentValueSymbol(use) === symbol) safe = false;
        if (checker.getSymbolAtLocation(item) !== symbol || pageOperation(item)) return;
        if (capture === 'immediate' && (fulfillmentRoute(item) || localRouteSetup(item))) return;
        if (capture) {
          if (!(ts.isPropertyAccessExpression(use) && use.expression === item && !use.questionDotToken &&
              ['url', 'waitForURL'].includes(use.name.text) && ts.isCallExpression(use.parent) &&
              use.parent.expression === use && !use.parent.questionDotToken)) safe = false;
        } else if (!ts.isCallExpression(use) || use.arguments[0] !== item || !pageHelper(use, selector)) safe = false;
      });
      cache.set(symbol, safe);
    }
    return cache.get(symbol);
  }
  const selectorRunners = new Map();
  function isolatedRunner(id) {
    const runner = checker.getSymbolAtLocation(id);
    if (!runner || runner.declarations?.length !== 1 || !ts.isImportSpecifier(runner.declarations[0])) return false;
    if (selectorRunners.has(runner)) return selectorRunners.get(runner);
    const test = scope.expression(filename, id);
    let safe = test.complete && test.kind === 'playwright-test' &&
      !scope.fixtureProof?.(filename, id, 'page')?.patched.length;
    walk(source, ref => {
      if (!safe || !ts.isIdentifier(ref)) return;
      const use = ref.parent;
      if (ref.text === 'beforeEach' || ref.text === 'beforeAll' ||
          ts.isShorthandPropertyAssignment(use) && checker.getShorthandAssignmentValueSymbol(use) === runner) safe = false;
      if (checker.getSymbolAtLocation(ref) !== runner || ts.isImportSpecifier(use)) return;
      if (ts.isCallExpression(use) && use.expression === ref) return;
      if (!ts.isPropertyAccessExpression(use) || use.expression !== ref ||
          !['describe', 'afterEach', 'afterAll', 'step', 'skip', 'setTimeout'].includes(use.name.text) ||
          !ts.isCallExpression(use.parent) || use.parent.expression !== use) safe = false;
    });
    selectorRunners.set(runner, safe);
    return safe;
  }
  // A direct awaited call witnesses one use of a helper. No claim is
  // made about other imports, reachability or the helper's return value.
  function selectorCaller(call, target, fn) {
    if (!ts.isAwaitExpression(call.parent) || !ts.isExpressionStatement(call.parent.parent) ||
        !call.arguments.length || !ts.isIdentifier(call.arguments[0])) return false;
    const block = call.parent.parent.parent, cb = block.parent;
    if (!ts.isBlock(block) || !cb || !ts.isArrowFunction(cb) || !ts.isCallExpression(cb.parent) ||
        cb.parent.questionDotToken || cb.parent.arguments.length !== 2 || cb.parent.arguments[1] !== cb ||
        !ts.isIdentifier(cb.parent.expression)) return false;
    const callee = pageHelper(call, true);
    if (!callee || callee.file !== target || callee.fn.pos !== fn.pos || callee.fn.end !== fn.end ||
        callee.fn.getSourceFile().text !== fn.getSourceFile().text) return false;
    const page = call.arguments[0], declaration = checker.getSymbolAtLocation(page)?.declarations?.[0];
    return isolatedRunner(cb.parent.expression) && declaration && ts.isBindingElement(declaration) &&
      declaration.parent.parent === cb.parameters[0] && isolatedPage(page, true);
  }
  function serializedRead(call, decl) {
    if (call.arguments.length !== 1 || !ts.isIdentifier(call.arguments[0]) ||
        !pageHelper(call)?.serialized || !isolatedPage(call.arguments[0])) return false;
    // Array search callbacks receive references to the elements and array.
    // An opaque predicate could replace them even if its return is boolean.
    const list = checker.getSymbolAtLocation(decl.name);
    if (list?.declarations?.length !== 1) return false;
    let safe = true;
    walkLocal(source, list, decl.name, item => {
      if (!safe || item === decl.name || !ts.isIdentifier(item)) return;
      if (ts.isShorthandPropertyAssignment(item.parent) && checker.getShorthandAssignmentValueSymbol(item.parent) === list) safe = false;
      if (checker.getSymbolAtLocation(item) !== list) return;
      const access = item.parent, search = access.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== item || access.questionDotToken) { safe = false; return; }
      if (access.name.text === 'length') return;
      if (access.name.text !== 'find' || !ts.isCallExpression(search) || search.expression !== access ||
          search.questionDotToken || search.arguments.length !== 1 || !searchPredicate(search.arguments[0])) safe = false;
    });
    return safe;
  }
  // A field of a captured JSON record may be absent. Prove only that
  // this definedness check does not assert on a Playwright Locator. The
  // event source, delivery count and order are independent obligations.
  function capturedJsonField(subject) {
    if (!scope || diagnostics.length || subject.arguments.length !== 1 ||
        !ts.isIdentifier(subject.expression) || subject.questionDotToken) return false;
    const method = subject.parent, test = method.parent, line = test.parent;
    if (!ts.isPropertyAccessExpression(method) || method.name.text !== 'toBeDefined' ||
        method.questionDotToken || method.expression !== subject ||
        !ts.isCallExpression(test) || test.questionDotToken || test.expression !== method ||
        test.arguments.length || !ts.isExpressionStatement(line) || !ts.isBlock(line.parent) ||
        line.parent !== ts.getContainingFunction(line)?.body) return false;
    const body = line.parent;
    const variable = id => {
      const d = singleVariable(id);
      return d?.initializer && d.parent.flags & ts.NodeFlags.Const &&
        d.parent.parent.parent === body && d.end < id.getStart(source) ? d : null;
    };
    const selected = variable(subject.arguments[0]);
    if (!selected) return false;
    const field = unwrap(selected.initializer);
    if (!ts.isPropertyAccessExpression(field) || !ts.isIdentifier(field.name) ||
        ['constructor', 'prototype', '__proto__'].includes(field.name.text)) return false;
    const index = field.expression;
    if (!ts.isElementAccessExpression(index) || index.questionDotToken ||
        !ts.isNumericLiteral(index.argumentExpression) || !/^(0|[1-9]\d{0,5})$/.test(index.argumentExpression.text)) return false;
    const list = variable(index.expression);
    if (!list || !ts.isArrayLiteralExpression(list.initializer) || list.initializer.elements.length ||
        !stablePrototypes() || !isolatedBuiltin('JSON') || !isolatedBuiltin('Array') || customMatchers()) return false;
    const proof = scope.expression(filename, subject.expression);
    if (!proof.complete || proof.kind !== 'playwright-expect') return false;
    const check = checker.getSymbolAtLocation(subject.expression);
    let safe = true, pushed = false, projections = 0;
    const key = checker.getSymbolAtLocation(list.name);
    walkLocal(source, key, list.name, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === list.name) return;
      const access = ref.parent;
      if (ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === key)
        safe = false;
      if (checker.getSymbolAtLocation(ref) !== key) return;
      if (ref.pos < list.end) { safe = false; return; }
      if (ts.isPropertyAccessExpression(access) && access.expression === ref && !access.questionDotToken &&
          access.name.text === 'push' && ts.isCallExpression(access.parent) && access.parent.expression === access &&
          !access.parent.questionDotToken && access.parent.arguments.length === 1 &&
          ts.isExpressionStatement(access.parent.parent) && nativeParse(unwrap(access.parent.arguments[0]))) {
        pushed = true;
        return;
      }
      // The collection may be observed for its length or projected into
      // const bindings. No other uses, including writes in callbacks.
      if (ts.isCallExpression(access) && access.arguments.length === 1 && access.arguments[0] === ref &&
          !access.questionDotToken && ts.isIdentifier(access.expression) &&
          checker.getSymbolAtLocation(access.expression) === check) {
        const op = access.parent, call = op.parent;
        if (ts.isPropertyAccessExpression(op) && !op.questionDotToken && op.name.text === 'toHaveLength' &&
            ts.isCallExpression(call) && !call.questionDotToken && call.expression === op &&
            call.arguments.length === 1 && ts.isNumericLiteral(call.arguments[0]) &&
            ts.isExpressionStatement(call.parent) && call.parent.parent === body) return;
      }
      if (!ts.isElementAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
          !ts.isNumericLiteral(access.argumentExpression) || !ts.isPropertyAccessExpression(access.parent) ||
          access.parent.expression !== access || !ts.isIdentifier(access.parent.name) ||
          ['constructor', 'prototype', '__proto__'].includes(access.parent.name.text)) { safe = false; return; }
      if (++projections > 32) { safe = false; return; }
      let value = access.parent;
      while (ts.isAsExpression(value.parent) || ts.isParenthesizedExpression(value.parent)) value = value.parent;
      const decl = value.parent;
      if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || decl.initializer !== value ||
          !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.parent.parent !== body ||
          decl.parent.declarations.length !== 1) { safe = false; return; }
      const binding = checker.getSymbolAtLocation(decl.name);
      walkLocal(source, binding, decl.name, use => {
        if (!safe || !ts.isIdentifier(use) || use === decl.name) return;
        const read = use.parent;
        if (ts.isShorthandPropertyAssignment(read) && checker.getShorthandAssignmentValueSymbol(read) === binding)
          safe = false;
        if (checker.getSymbolAtLocation(use) !== binding) return;
        if (ts.getContainingFunction(use) !== body.parent) { safe = false; return; }
        if (use.pos >= line.end) return;
        const op = read.parent, call = op.parent;
        if (!ts.isCallExpression(read) || read.questionDotToken || read.arguments.length !== 1 ||
            read.arguments[0] !== use || !ts.isIdentifier(read.expression) ||
            checker.getSymbolAtLocation(read.expression) !== check || !ts.isPropertyAccessExpression(op) ||
            op.questionDotToken || op.name.text !== 'toBeDefined' || !ts.isCallExpression(call) ||
            call.questionDotToken || call.expression !== op || call.arguments.length ||
            !ts.isExpressionStatement(call.parent) || call.parent.parent !== body) safe = false;
      });
    });
    return safe && pushed;
  }
  function nativeParse(parse) {
    return ts.isCallExpression(parse) && !parse.questionDotToken && parse.arguments.length === 1 &&
      !ts.isSpreadElement(parse.arguments[0]) && ts.isPropertyAccessExpression(parse.expression) &&
      !parse.expression.questionDotToken && parse.expression.name.text === 'parse' &&
      pureGlobal(parse.expression.expression, new Set(['JSON']));
  }
  // Narrowing is only a read when the whole predicate is a primitive
  // shape test. A type predicate annotation alone says nothing about writes.
  function shapePredicate(call, allowArrayExclusion = false) {
    if (!ts.isIdentifier(call.expression) || call.questionDotToken || call.arguments.length !== 1) return false;
    const callee = checker.getSymbolAtLocation(call.expression);
    const fn = callee?.declarations?.length === 1 && callee.declarations[0];
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.parent !== source || fn.parameters.length !== 1 ||
        fn.modifiers?.length || !helperFunction(fn)?.calls.includes(call) || fn.body.statements.length !== 1) return false;
    const p = fn.parameters[0], ret = fn.body.statements[0];
    if (!ts.isIdentifier(p.name) || p.dotDotDotToken || p.initializer || p.name.text === 'this' ||
        !ts.isReturnStatement(ret) || !ret.expression) return false;
    const symbol = checker.getSymbolAtLocation(p.name);
    if (symbol?.declarations?.length !== 1 || symbol.declarations[0] !== p) return false;
    function field(node) {
      return (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) ||
        (ts.isPropertyAccessExpression(node) && !node.questionDotToken &&
          ts.isIdentifier(node.expression) && checker.getSymbolAtLocation(node.expression) === symbol);
    }
    function check(node, depth = 0) {
      if (depth > 16) return false;
      node = unwrap(node);
      if (allowArrayExclusion && ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
        const test = node.operand;
        return ts.isCallExpression(test) && !test.questionDotToken && test.arguments.length === 1 &&
          ts.isPropertyAccessExpression(test.expression) && !test.expression.questionDotToken &&
          test.expression.name.text === 'isArray' && ts.isIdentifier(test.expression.expression) &&
          pureGlobal(test.expression.expression, new Set(['Array'])) && isolatedBuiltin('Array') &&
          ts.isIdentifier(test.arguments[0]) && checker.getSymbolAtLocation(test.arguments[0]) === symbol;
      }
      if (!ts.isBinaryExpression(node)) return false;
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken)
        return check(node.left, depth + 1) && check(node.right, depth + 1);
      if (op === ts.SyntaxKind.InKeyword) return ts.isStringLiteralLike(node.left) && field(node.right);
      if (op !== ts.SyntaxKind.EqualsEqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return false;
      if (ts.isTypeOfExpression(node.left)) return field(node.left.expression) && ts.isStringLiteralLike(node.right);
      return field(node.left) && (node.right.kind === ts.SyntaxKind.NullKeyword || ts.isStringLiteralLike(node.right));
    }
    return check(ret.expression);
  }
  function parsedBinding(id, fn) {
    const symbol = checker.getSymbolAtLocation(id);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer || !nativeParse(unwrap(decl.initializer)) ||
        ts.getContainingFunction(decl) !== fn || decl.end >= id.pos) return false;
    let safe = true;
    walk(fn.body, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === decl.name || ref === id) return;
      const parent = ref.parent;
      if (checker.getSymbolAtLocation(ref) !== symbol &&
          !(ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === symbol)) return;
      safe = ts.isCallExpression(parent) && parent.arguments[0] === ref &&
        ts.isIfStatement(parent.parent) && parent.parent.expression === parent && shapePredicate(parent);
    });
    return safe;
  }
  // Prove the element type of a fresh accumulator, independently of
  // whether parsing skipped records. Catch analysis still owns that risk.
  function jsonAccumulator(call, helper) {
    return freshAccumulator(call, helper, value => {
      const parse = unwrap(value);
      return isolatedBuiltin('JSON') && (nativeParse(parse) || ts.isIdentifier(parse) && parsedBinding(parse, helper.fn));
    });
  }
  function freshAccumulator(call, { fn, values }, accepts) {
    if (!ts.isFunctionDeclaration(fn) || fn.parent !== source || values.length !== 1 ||
        !ts.isIdentifier(values[0]) || fn.body.statements.at(-1) !== values[0].parent ||
        !helperFunction(fn)?.calls.includes(call)) return false;
    const symbol = checker.getSymbolAtLocation(values[0]);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || decl.parent.parent.parent !== fn.body ||
        !decl.initializer || !ts.isArrayLiteralExpression(decl.initializer) || decl.initializer.elements.length ||
        !isolatedBuiltin('Array')) return false;
    let safe = true, pushes = 0;
    walk(fn.body, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === values[0] || ref === decl.name) return;
      const access = ref.parent;
      if (checker.getSymbolAtLocation(ref) !== symbol &&
          !(ts.isShorthandPropertyAssignment(access) && checker.getShorthandAssignmentValueSymbol(access) === symbol)) return;
      const push = access.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
          access.name.text !== 'push' || !ts.isCallExpression(push) || push.expression !== access ||
          push.questionDotToken || push.arguments.length !== 1 || !ts.isExpressionStatement(push.parent) ||
          ts.getContainingFunction(push) !== fn) { safe = false; return; }
      safe = accepts(push.arguments[0]);
      pushes++;
    });
    return safe && pushes > 0;
  }
  function jsonRecords(call) {
    const helper = helperReturns(call);
    return helper && !helper.fn.asteriskToken && !helper.fn.modifiers?.length &&
      jsonAccumulator(call, helper) ? helper.values[0] : null;
  }
  // A later handoff cannot alter a completed read. Keep this proof
  // specific to the check, never cache it as a fact about future uses.
  function orderedRecordField(subject) {
    if (!scope || diagnostics.length || subject.questionDotToken || !ts.isIdentifier(subject.expression) ||
        ![1, 2].includes(subject.arguments.length) ||
        subject.arguments.length === 2 && !ts.isStringLiteralLike(subject.arguments[1])) return false;
    const method = subject.parent, matcher = method.parent, line = matcher.parent;
    if (!ts.isPropertyAccessExpression(method) || method.questionDotToken || method.name.text !== 'toBeTruthy' ||
        !ts.isCallExpression(matcher) || matcher.expression !== method || matcher.questionDotToken ||
        matcher.arguments.length || !ts.isExpressionStatement(line) ||
        line.parent !== ts.getContainingFunction(subject)?.body || !ts.isBlock(line.parent)) return false;
    const block = line.parent, at = block.statements.indexOf(line);
    if (at < 3) return false;
    const refs = new Map();
    function previous(id, offset) {
      const decl = singleVariable(id);
      if (!decl || decl.parent.parent !== block.statements[at - offset] ||
          !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer) return null;
      refs.set(checker.getSymbolAtLocation(id), [id, decl.name]);
      return decl.initializer;
    }
    const field = previous(subject.arguments[0], 1);
    if (!field || !ts.isPropertyAccessExpression(field) || !ts.isIdentifier(field.name) ||
        ['constructor', 'prototype', '__proto__'].includes(field.name.text)) return false;
    const search = previous(field.expression, 2);
    if (!search || !ts.isCallExpression(search) || search.questionDotToken ||
        !ts.isPropertyAccessExpression(search.expression) || search.expression.questionDotToken ||
        search.expression.name.text !== 'find' || search.arguments.length !== 1 ||
        !searchPredicate(search.arguments[0])) return false;
    const parse = previous(search.expression.expression, 3);
    if (!parse || !ts.isCallExpression(parse) || parse.questionDotToken || refs.size !== 3) return false;
    if (!jsonRecords(parse)) return false;
    const proof = scope.expression(filename, subject.expression);
    if (!proof.complete || proof.kind !== 'playwright-expect') return false;
    let safe = true;
    walk(block, ref => {
      if (!safe || !ts.isIdentifier(ref)) return;
      const key = ts.isShorthandPropertyAssignment(ref.parent) ?
        checker.getShorthandAssignmentValueSymbol(ref.parent) : checker.getSymbolAtLocation(ref);
      const allowed = refs.get(key);
      if (!allowed || allowed.includes(ref)) return;
      if (ref.pos < line.end || ts.getContainingFunction(ref) !== block.parent) safe = false;
    });
    return safe;
  }
  function dataValue(node) {
    node = unwrap(node);
    if (activeData.has(node) || activeData.size >= 64) return false;
    activeData.add(node);
    try {
      switch (node.kind) {
        case ts.SyntaxKind.StringLiteral: case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
        case ts.SyntaxKind.TemplateExpression: case ts.SyntaxKind.NumericLiteral: case ts.SyntaxKind.BigIntLiteral:
        case ts.SyntaxKind.RegularExpressionLiteral: case ts.SyntaxKind.TrueKeyword: case ts.SyntaxKind.FalseKeyword:
        case ts.SyntaxKind.NullKeyword: case ts.SyntaxKind.TypeOfExpression: case ts.SyntaxKind.VoidExpression:
        case ts.SyntaxKind.PrefixUnaryExpression:
          return true;
      }
      if (ts.isIdentifier(node)) return dataBinding(node);
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) return false;
        if ([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(operator))
          return dataValue(node.left) && dataValue(node.right);
        if (operator === ts.SyntaxKind.CommaToken) return dataValue(node.right);
        return true; // arithmetic, comparison, in and instanceof yield primitives
      }
      if (ts.isConditionalExpression(node)) return dataValue(node.whenTrue) && dataValue(node.whenFalse);
      if (ts.isArrayLiteralExpression(node)) return node.elements.every(item =>
        ts.isOmittedExpression(item) || dataValue(ts.isSpreadElement(item) ? item.expression : item));
      if (ts.isObjectLiteralExpression(node)) return node.properties.every(item =>
        ts.isPropertyAssignment(item) && !ts.isComputedPropertyName(item.name) ? dataValue(item.initializer) :
          ts.isShorthandPropertyAssignment(item) ? dataValue(item.name) :
            ts.isSpreadAssignment(item) && dataValue(item.expression));
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return dataValue(node.expression);
      if (ts.isAwaitExpression(node)) {
        const call = unwrap(node.expression);
        // Read-only data analysis checks aliases and escapes of the result.
        if (awaitedData(call)) return true;
        const decl = node.parent;
        if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
            !(decl.parent.flags & ts.NodeFlags.Const) || !ts.isCallExpression(call) ||
            !(serializedRead(call, decl) ||
              scope.requestHelper?.(filename, call)?.json && apiContext(call.arguments[0]))) return false;
        const symbol = checker.getSymbolAtLocation(decl.name);
        return Boolean(symbol && readOnlyBinding(symbol, decl.name));
      }
      if (ts.isNewExpression(node)) return pureGlobal(node.expression, DATA_CONSTRUCTORS);
      if (!ts.isCallExpression(node)) return false;
      if (responseOk(node) || responseRead(node) || requestBody(node) || splitElement(node)) return true;
      if (pureGlobal(node.expression, DATA_GLOBALS)) return true;
      // Array(n) or Array(...values) holds only its data arguments.
      if (pureGlobal(node.expression, new Set(['Array']))) return node.arguments.every(dataValue);
      const access = member(node.expression);
      if (access && pureGlobal(access.object, new Set(DATA_NAMESPACES.keys()))) {
        const methods = DATA_NAMESPACES.get(unwrap(access.object).text);
        if (methods && !methods.has(access.name)) return false;
        // A JSON.parse reviver returns whatever it likes, a Locator included.
        if (unwrap(access.object).text === 'JSON' && access.name === 'parse' && node.arguments.length > 1) return false;
        return unwrap(access.object).text !== 'Object' || access.name === 'keys' || node.arguments.every(dataValue);
      }
      if (access && DATA_METHODS.has(access.name) && dataValue(access.object)) return true;
      if (['url', 'viewportSize'].includes(access?.name) && !node.arguments.length) {
        const value = provenance(access.object);
        if (value.complete && value.kind === 'page') return true;
      }
      // Built-in URL, URLSearchParams and Date reads on proven data. Data
      // holds no functions (JSON, primitives, plain literals of data), so a
      // method found on it is a built-in one.
      if (access && OBJECT_DATA_METHODS.has(access.name) && dataValue(access.object) &&
          node.arguments.every(item => !ts.isSpreadElement(item) && dataValue(item))) return true;
      const helper = helperReturns(node);
      return Boolean(helper && !helper.fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword) &&
        !helper.fn.asteriskToken && (helper.values.every(dataValue) || jsonAccumulator(node, helper)));
    } finally { activeData.delete(node); }
  }
  function expression(node) {
    const value = provenance(node);
    return value.complete || !dataValue(node) ? value : result('none');
  }
  // Only outer queries are memoized. A lexical binding and a static dot path
  // have one source-only identity within this receiver model; spelling alone,
  // unbound globals, computed accesses and call results do not form cache keys.
  // Recursive resolution still runs with the original depth/cycle guards.
  const bindingResults = new Map();
  function cachedExpression(node) {
    let root = unwrap(node);
    const path = [];
    while (ts.isPropertyAccessExpression(root) && !root.questionDotToken) {
      path.unshift(root.name.text);
      root = unwrap(root.expression);
    }
    const symbol = ts.isIdentifier(root) ? checker.getSymbolAtLocation(root) : null;
    if (!symbol || useSiteDependent.has(symbol)) return expression(node);
    let results = bindingResults.get(symbol);
    if (!results) bindingResults.set(symbol, results = new Map());
    const key = JSON.stringify(path);
    if (results.has(key)) {
      const value = results.get(key);
      return { ...value, reasons: [...value.reasons] };
    }
    const value = expression(node);
    // These failures depend on the active traversal, not just the binding.
    if (!useSiteDependent.has(symbol) && !value.reasons.some(reason => /cyclic|excessive|depth exceeds/.test(reason)))
      results.set(key, { ...value, reasons: [...value.reasons] });
    return value;
  }
  // The kind of Page/Locator whose boolean state a call reads: a direct
  // `<x>.isVisible()`-style read, a helper whose every return is such a read
  // on its arguments, or a page-object method of that shape. Null otherwise.
  const STATE_READ_NAMES = new Set(['isVisible', 'isEnabled', 'isChecked', 'isDisabled', 'isEditable', 'isHidden']);
  const STATE_KINDS = ['page', 'locator', 'page-type', 'locator-type'];
  function stateRead(node) {
    if (diagnostics.length || !scope) return null;
    node = unwrap(node);
    if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.some(ts.isSpreadElement)) return null;
    const callee = unwrap(node.expression);
    const proven = value => value?.complete && STATE_KINDS.includes(value.kind) ? value.kind : null;
    if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken) {
      if (STATE_READ_NAMES.has(callee.name.text)) return proven(cachedExpression(callee.expression));
      if (typeof scope.memberStateRead !== 'function') return null;
      const owner = instanceOf(callee.expression);
      if (!owner || owner === 'unproven') return null;
      const summary = scope.memberStateRead(owner.info, callee.name.text);
      return summary ? proven(chainsKind(owner, summary.chains)) : null;
    }
    if (!ts.isIdentifier(callee) || typeof scope.calledStateRead !== 'function') return null;
    const summary = scope.calledStateRead(filename, node);
    if (!summary) return null;
    const args = node.arguments;
    return proven(chainsKind({ argument: index => index < args.length ? expression(args[index]) :
      result('unknown', ['helper argument is not proven']) }, summary.chains));
  }
  function stablePrototypes() {
    return !hasDynamicLexicalScope() && !touchesPrototype(source);
  }
  return { source, checker, diagnostics, capturedJsonField, jsonFilterSource, requestProjection, isolatedPage, isolatedBuiltin, jsonParseSpelling, stablePrototypes, selectorCaller, collectionBoolean, freshRecordKind, assignedNonemptyTemplate, nullableFactoryField, nullableCapture, freshScalarField, orderedRecordField, orderedClientField, responseMessageRead, ambientError, ambientString, expression: cachedExpression, factoryOwnMethod, workerMemberHint, workerPageHint, hookPageHint, pairedWaitHint: node => pairedPageHint(node),
    pairedRoleHint: node => pairedPageHint(node, true), hookObjectPositionHint, hookAbsenceHint, stateRead,
    hookObjectAbsenceHint: (field, matcher) => hookObjectQuery(field, field, matcher),
    hookPositionPage: node => hookPageHint(node, false, true),
    hookLocatorHint: node => positionalLocatorHint(node, field => hookPageHint(field) ? 'Page' : null,
      0, ts.getContainingFunction(node)),
    contextAbsenceHint: node => positionalLocatorHint(node, contextPageHint),
    workerLocatorQueryHint: node => positionalLocatorHint(node, workerQueryField),
    destructuredQueryType,
    helperWorkerPageHint,
    helperWorkerLocatorHint: node => positionalLocatorHint(node, helperWorkerPageHint, 0, ts.getContainingFunction(node)),
    workerLocatorHint: node => positionalLocatorHint(node, workerMemberHint),
    classLocatorHint: (node, constructorOnly = false) => positionalLocatorHint(node, field => positionalField(field, constructorOnly)),
    // Plain-data proof and closed same-file helper call sites, for detectors
    // that narrow a candidate only on positive proof.
    data: node => !diagnostics.length && Boolean(scope) && dataValue(node),
    jsonRecords, nativeParse,
    recordPredicate: call => shapePredicate(call, true),
    helperCalls: fn => helperFunction(fn)?.calls ?? null,
    // True inside a function passed to a proven Page/Locator evaluate-style
    // method, which is serialized and runs in the browser.
    inBrowserCallback,
    // The same, also accepting an owner known only by its Playwright type.
    browserRealm,
    // Page-object reads and constructions proven free of user effects.
    quietPageObjectRead: node => !diagnostics.length && Boolean(scope) && quietPageObjectRead(node),
    quietConstruction: node => !diagnostics.length && Boolean(scope) && quietConstruction(node) };
}
