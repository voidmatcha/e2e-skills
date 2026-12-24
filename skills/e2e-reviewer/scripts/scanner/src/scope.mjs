// SPDX-License-Identifier: Apache-2.0
// Source-only, bounded provenance. This module never reads a target project.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { builtinModules } from 'node:module';
import { createSummaries, LOCATORS, REFINEMENTS } from './summaries.mjs';
import { sourceModel, member, unwrap, walk, isWritten, objectMutationTarget, propertyWriteNames, ts, PLAYWRIGHT_TEST_MODULES } from './source.mjs';

const EXTENSIONS = ['ts', 'tsx', 'js', 'jsx', 'mts', 'mjs', 'cts', 'cjs'];
const FOREIGN = new Set(['vitest', 'jest', '@jest/globals', 'node:test', 'bun:test', 'mocha', '@wdio/globals']);
// Node built-ins are known non-Playwright modules: no export is a test,
// expect, Page or Locator, and Playwright's loader never path-maps them.
// node:assert can fail a test, so assertion modules stay unresolved.
const NODE_ASSERT = new Set(['assert', 'assert/strict']);
const NODE_BUILTINS = new Set(builtinModules.flatMap(name => name.startsWith('node:') ? [name] : [name, `node:${name}`])
  .filter(name => !NODE_ASSERT.has(name.replace(/^node:/, '')) && !FOREIGN.has(name)));
// Out-of-scope runner package (docs/framework-scope.md): files importing it are skipped, never analysed
const OUT_OF_SCOPE_RUNNER = 'nightwatch';
const outOfScopeRunner = specifier => specifier === OUT_OF_SCOPE_RUNNER || specifier.startsWith(`${OUT_OF_SCOPE_RUNNER}/`) ||
  specifier.startsWith(`@${OUT_OF_SCOPE_RUNNER}/`);
const GLOBAL_TESTS = new Set(['test', 'it', 'describe', 'context', 'specify']);
const CYPRESS_HOOKS = new Set(['before', 'beforeEach', 'after', 'afterEach']);
const CYPRESS_GLOBALS = new Set(['cy', 'Cypress', ...GLOBAL_TESTS, ...CYPRESS_HOOKS, 'xit', 'xdescribe', 'suite']);
const EXCLUDED = new Set(['node_modules', '.git', 'playwright-report', 'test-results', 'dist', 'build', '.next', 'out', 'coverage', '.yarn']);
// Built-in expect members and matchers an `expect.extend` object must not redefine.
const BUILT_IN_MATCHERS = new Set(('not resolves rejects soft poll configure extend any anything arrayContaining ' +
  'objectContaining stringContaining stringMatching closeTo toBe toBeCloseTo toBeDefined toBeFalsy toBeGreaterThan ' +
  'toBeGreaterThanOrEqual toBeInstanceOf toBeLessThan toBeLessThanOrEqual toBeNaN toBeNull toBeTruthy toBeUndefined ' +
  'toContain toContainEqual toEqual toHaveLength toHaveProperty toMatch toMatchObject toStrictEqual toThrow toThrowError ' +
  'toBeAttached toBeChecked toBeDisabled toBeEditable toBeEmpty toBeEnabled toBeFocused toBeHidden toBeInViewport ' +
  'toBeVisible toContainClass toContainText toHaveAccessibleDescription toHaveAccessibleErrorMessage toHaveAccessibleName ' +
  'toHaveAttribute toHaveClass toHaveCount toHaveCSS toHaveId toHaveJSProperty toHaveRole toHaveScreenshot toHaveText ' +
  'toHaveTitle toHaveURL toHaveValue toHaveValues toMatchAriaSnapshot toMatchSnapshot toBeOK toPass').split(' '));
const verdict = (kind, reasons = []) => ({ kind, complete: reasons.length === 0, reasons });
const unknown = reason => verdict('unknown', [reason]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const isExcludedPath = file => file.split(path.sep).some(part => EXCLUDED.has(part)) || /(?:^|\/)cypress\/reports(?:\/|$)/.test(file.split(path.sep).join('/')) || /\.min\.(?:js|ts)$/.test(file);

/** sources must contain bytes read through the inventory's integrity boundary.
 * Caller revalidates the filesystem manifest around the consuming operation;
 * validate() below proves only this in-memory snapshot, never live disk state.
 */
export function createScope({ manifest, sources, trustedModules, aliases, packages, sourcePool } = {}) {
  const failures = [];
  const records = new Map();
  const models = new Map();
  const active = new Set();
  const globalWrites = new WeakMap();
  const commonJsAssignmentLists = new WeakMap();
  const root = manifest?.root?.canonical;
  // Exclusions match only segments below the scan root (a root under an
  // `out/` or `build/` directory is still scanned).
  const exclusions = new Map();
  const isExcluded = file => {
    if (exclusions.has(file)) return exclusions.get(file);
    const excluded = computeExclusion(file);
    if (exclusions.size < 4096) exclusions.set(file, excluded);
    return excluded;
  };
  const computeExclusion = file => {
    const relative = root ? path.relative(root, file) : file;
    return isExcludedPath(!root || relative.startsWith('..') || path.isAbsolute(relative) ? file : relative);
  };
  const rootKind = manifest?.root?.kind;
  const within = file => typeof root === 'string' && (rootKind === 'file' ? file === root : file === root || file.startsWith(root === path.sep ? path.sep : root + path.sep));
  if (manifest?.schema !== 'node-candidate-inventory-v1' || manifest.complete !== true || !path.isAbsolute(root || '') ||
      !['directory', 'file'].includes(rootKind) || path.normalize(root) !== root || !Array.isArray(manifest.candidates) || !Array.isArray(manifest.errors) || manifest.errors.length || !(sources instanceof Map)) {
    failures.push('a complete inventory and pinned source Map are required');
  } else {
    for (const item of manifest.candidates) {
      const file = item?.path;
      const bytes = sources.get(file);
      if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file) !== file || !within(file) || records.has(file) ||
          !Buffer.isBuffer(bytes) || !/^[a-f0-9]{64}$/.test(item.identity?.sha256 || '') ||
          String(bytes.length) !== item.identity?.size || hash(bytes) !== item.identity.sha256) {
        failures.push(`source identity mismatch: ${String(file)}`); continue;
      }
      records.set(file, { bytes: Buffer.from(bytes), sha256: item.identity.sha256 });
    }
    if ([...sources.keys()].some(file => !records.has(file))) failures.push('source Map contains unpinned paths');
  }
  let sourceTexts = null;
  const summaries = createSummaries({ model,
    expectExport(file) {
      const match = exportedBinding(file, 'expect');
      return match.complete && match.kind === 'playwright-expect';
    },
    resolveModule: (file, specifier) => resolveModule(file, specifier),
    official: (file, specifier) => official(file, specifier) || specifier === 'playwright' || FOREIGN.has(specifier) || NODE_BUILTINS.has(specifier) || specifier === 'cypress',
    texts: () => sourceTexts ??= [...records.values()].map(record => record.bytes.toString('utf8')) });
  function validate() {
    const reasons = [...failures];
    for (const [file, record] of records) if (hash(record.bytes) !== record.sha256) reasons.push(`pinned source drift: ${file}`);
    return { complete: reasons.length === 0, reasons };
  }
  function model(file) {
    if (failures.length) return null;
    if (!records.has(file) || isExcluded(file)) return null;
    if (!models.has(file)) {
      try { models.set(file, sourceModel(records.get(file).bytes, file, sourcePool)); }
      catch { failures.push(`source parsing unavailable: ${file}`); return null; }
    }
    const result = models.get(file);
    return result.diagnostics.length ? null : result;
  }
  function runtimeImport(node) {
    const clause = node.importClause;
    if (!clause) return true;
    if (clause.isTypeOnly) return false;
    const named = clause.namedBindings;
    return Boolean(clause.name || !named || ts.isNamespaceImport(named) || named.elements.some(binding => !binding.isTypeOnly));
  }
  const relativeModules = new Map();
  let cachedModules = 0;
  function resolveModule(file, specifier) {
    // A user-declared --trust-module maps a bare specifier to one pinned file.
    if (trustedModules instanceof Map && trustedModules.has(specifier)) {
      const trusted = trustedModules.get(specifier);
      return records.has(trusted) && !isExcluded(trusted) ? { file: trusted } : { error: `missing pinned module: ${specifier}` };
    }
    // A tsconfig/jsconfig `paths` mapping the import snapshot proved for
    // this importer, to one pinned in-scope file. No mapping is guessed here.
    const aliased = aliases instanceof Map ? aliases.get(`${file}\0${specifier}`) : undefined;
    if (aliased !== undefined) return records.has(aliased) && !isExcluded(aliased) ? { file: aliased } : { error: `missing pinned module: ${specifier}` };
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) return { error: `unsupported package/path alias: ${specifier}` };
    if (specifier.includes('\\') || /[:\n\0]/.test(specifier)) return { error: `unsupported module path: ${specifier}` };
    // Only pinned records below this point. Always recheck explicit mappings above.
    let cache = relativeModules.get(file);
    if (cache?.has(specifier)) return { ...cache.get(specifier) };
    const resolved = resolveRelative(file, specifier);
    if (cachedModules < 4096 && specifier.length <= 1024) {
      if (!cache) relativeModules.set(file, cache = new Map());
      cache.set(specifier, { ...resolved });
      cachedModules++;
    }
    return resolved;
  }
  function resolveRelative(file, specifier) {
    const candidate = path.resolve(path.dirname(file), specifier);
    if (!within(candidate) || isExcluded(candidate)) return { error: `module leaves pinned project scope: ${specifier}` };
    const base = /\.(?:js|jsx|mjs|cjs)$/.test(candidate) ? candidate.slice(0, candidate.lastIndexOf('.')) : candidate;
    const alternatives = [...new Set([candidate, ...EXTENSIONS.map(ext => `${base}.${ext}`), ...EXTENSIONS.map(ext => path.join(candidate, `index.${ext}`))])];
    const matches = alternatives.filter(name => records.has(name) && !isExcluded(name));
    // Legacy uses ordered alternatives. Refuse ambiguity rather than silently
    // choose one until the caller supplies a pinned resolution policy.
    if (matches.length !== 1) return { error: `${matches.length ? 'ambiguous' : 'missing'} pinned module: ${specifier}` };
    // A directory package.json "main" wins over index.* at runtime.
    if (path.dirname(matches[0]) === candidate && /^index\./.test(path.basename(matches[0])) && records.has(path.join(candidate, 'package.json')))
      return { error: `ambiguous pinned module: ${specifier}` };
    return { file: matches[0] };
  }
  // Official launchers: the Electron launcher and the three BrowserTypes.
  const launcherVerdict = name => name === '_electron' ? verdict('playwright-electron') :
    ['chromium', 'firefox', 'webkit'].includes(name) ? verdict('playwright-browser-type') : null;
  // A pinned path mapping can shadow a package name with a local file.
  const official = (file, specifier) => PLAYWRIGHT_TEST_MODULES.has(specifier) && !(aliases instanceof Map && aliases.has(`${file}\0${specifier}`));
  function moduleBinding(file, specifier, exported) {
    // The package's default export is `test` itself.
    if (official(file, specifier)) return exported === 'default' ? { ...verdict('playwright-test'), defaultImport: true } : exported === 'test' ? verdict('playwright-test') : exported === 'expect' ? verdict('playwright-expect') :
      exported === '*' ? verdict('playwright-namespace') : launcherVerdict(exported) ?? verdict('none');
    // The library package exports the same launchers; its other exports
    // (devices, selectors, ...) stay unresolved.
    if (specifier === 'playwright' && !(aliases instanceof Map && aliases.has(`${file}\0${specifier}`)) && launcherVerdict(exported)) return launcherVerdict(exported);
    if (FOREIGN.has(specifier)) return verdict('foreign');
    if (NODE_BUILTINS.has(specifier)) return verdict('none');
    if (specifier === 'cypress') return verdict('none'); // Cypress test APIs are globals, not package exports.
    const resolved = resolveModule(file, specifier);
    if (resolved.error) return unknown(resolved.error);
    if (exported === '*') return { ...verdict('module-namespace'), module: resolved.file };
    return exportedBinding(resolved.file, exported);
  }
  function cycle(key, work) {
    if (active.has(key)) return unknown(`cyclic provenance: ${key}`);
    if (active.size >= 64) return unknown('provenance depth exceeds 64');
    active.add(key);
    try { return work(); } finally { active.delete(key); }
  }
  function requireSpecifier(m, node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length !== 1 ||
        !ts.isIdentifier(unwrap(node.expression)) || unwrap(node.expression).text !== 'require' ||
        lexicalGlobalShadow(m, node, 'require') || writtenGlobal(m, 'require') ||
        !(ts.isStringLiteral(node.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))) return null;
    return node.arguments[0].text;
  }
  function awaitedOfficialImport(m, node) {
    node = unwrap(node);
    if (!ts.isAwaitExpression(node)) return null;
    const call = unwrap(node.expression);
    if (!ts.isCallExpression(call) || call.questionDotToken || call.expression.kind !== ts.SyntaxKind.ImportKeyword ||
        call.arguments.length !== 1 || !(ts.isStringLiteral(call.arguments[0]) ||
          ts.isNoSubstitutionTemplateLiteral(call.arguments[0])) || !PLAYWRIGHT_TEST_MODULES.has(call.arguments[0].text)) return null;
    // Only a const initialized unconditionally at module top level can expose
    // the awaited namespace. No nested/conditional import or unawaited Promise
    // is a framework namespace. This reads syntax, never executes the import.
    let initializer = node;
    while (initializer.parent && unwrap(initializer.parent) === node) initializer = initializer.parent;
    const variable = initializer.parent, list = variable?.parent, statement = list?.parent;
    if (!variable || !ts.isVariableDeclaration(variable) || variable.initializer !== initializer ||
        !list || !ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const) ||
        !statement || !ts.isVariableStatement(statement) || statement.parent !== m.source) return null;
    return call.arguments[0].text;
  }
  // The JS binder may point at the module identifier itself for
  // shorthand object exports, and at the assignment for other exports.
  function syntheticCommonJsDeclaration(declaration) {
    return ts.isBinaryExpression(declaration) ||
      (ts.isIdentifier(declaration) && member(declaration.parent)?.object === declaration);
  }
  function lexicalGlobalShadow(m, location, name) {
    // CJS binding synthesizes require without declarations and module/exports
    // from assignment expressions. Neither is a local lexical declaration.
    // A `declare const Cypress: any` (or any ambient declaration) only types
    // the global; it creates no runtime binding.
    return m.checker.getSymbolsInScope(location, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
      .some(symbol => symbol.name === name && symbol.declarations?.some(declaration =>
        !syntheticCommonJsDeclaration(declaration) &&
        !(declaration.flags & ts.NodeFlags.Ambient)));
  }
  function writtenGlobal(m, name, { properties = false } = {}) {
    if (!globalWrites.has(m)) globalWrites.set(m, new Map());
    const cached = globalWrites.get(m);
    const key = `${name}:${properties}`;
    if (cached.has(key)) return cached.get(key);
    let found = false;
    // An unbound global has no checker symbol. Seed its explicit declaration/assignment
    // aliases here; shared isWritten follows their same-file symbol graph.
    // Alias rebinding is not a mutation of the global object.
    function globalReference(node) {
      node = unwrap(node);
      if (ts.isIdentifier(node)) return node.text === name && !lexicalGlobalShadow(m, node, name);
      const access = member(node);
      if (!access) return false;
      const object = unwrap(access.object);
      if (ts.isIdentifier(object) && ['globalThis','global','window'].includes(object.text) &&
          !lexicalGlobalShadow(m, object, object.text)) return access.name === name;
      return globalReference(object);
    }
    function target(node) {
      node = unwrap(node);
      if (ts.isIdentifier(node) && node.text === name && !lexicalGlobalShadow(m, node, name)) found = true;
      else if (properties && member(node)) {
        const access = member(node), object = unwrap(access.object);
        if ((access.name === name || access.name === null) && ts.isIdentifier(object) && ['globalThis', 'global', 'window'].includes(object.text) &&
            !lexicalGlobalShadow(m, object, object.text)) found = true;
        else target(object);
      }
      else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(target);
      else if (ts.isObjectLiteralExpression(node)) for (const entry of node.properties) {
        if (ts.isShorthandPropertyAssignment(entry)) target(entry.name);
        else if (ts.isPropertyAssignment(entry)) target(entry.initializer);
        else if (ts.isSpreadAssignment(entry)) target(entry.expression);
      }
    }
    walk(m.source, node => {
      if (properties && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isIdentifier(unwrap(node.left)) && globalReference(node.right)) {
        const symbol = m.checker.getSymbolAtLocation(unwrap(node.left));
        if (symbol && isWritten(m.source, m.checker, symbol, { properties: true, propertyOnly: true })) found = true;
      }
      if (properties && ts.isVariableDeclaration(node) && node.initializer && globalReference(node.initializer)) {
        const names = ts.isIdentifier(node.name) ? [node.name] : ts.isObjectBindingPattern(node.name) ?
          node.name.elements.filter(entry => ts.isIdentifier(entry.name) && !entry.dotDotDotToken && !entry.initializer).map(entry => entry.name) : [];
        for (const identifier of names) {
          const symbol = m.checker.getSymbolAtLocation(identifier);
          if (symbol && isWritten(m.source, m.checker, symbol, { properties: true, propertyOnly: true })) found = true;
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) target(node.left);
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) target(node.operand);
      if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) target(node.initializer);
      if (properties && ts.isDeleteExpression(node)) target(node.expression);
      if (properties) {
        const mutated = objectMutationTarget(node);
        if (mutated) target(mutated);
      }
    });
    cached.set(key, found);
    return found;
  }
  function objectLiteralMember(value, name) {
    return cycle(`${value.file}:object-literal:${value.node.pos}:${name}`, () => objectLiteralMemberUncached(value, name));
  }
  function objectLiteralMemberUncached(value, name) {
    const m = model(value.file);
    if (!m || name === null) return unknown('dynamic exported object property');
    const entries = [];
    for (const item of value.node.properties) {
      if (!(ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item) || ts.isMethodDeclaration(item)) ||
          !(ts.isIdentifier(item.name) || ts.isStringLiteral(item.name))) return unknown('unsupported exported object entry');
      if (item.name.text === name) entries.push(item);
    }
    if (entries.length !== 1) return entries.length ? unknown(`ambiguous exported object entry: ${name}`) : verdict('none');
    const [entry] = entries;
    if (ts.isShorthandPropertyAssignment(entry)) return symbolBinding(value.file, m.checker.getShorthandAssignmentValueSymbol(entry));
    return ts.isPropertyAssignment(entry) ? expressionBinding(value.file, entry.initializer) : verdict('none');
  }
  function namespaceMember(value, name) {
    if (!value.complete) return value;
    if (value.kind === 'playwright-namespace') return name === 'test' ? verdict('playwright-test') : name === 'expect' ? verdict('playwright-expect') :
      launcherVerdict(name) ?? verdict('none');
    if (value.kind === 'module-namespace') return exportedBinding(value.module, name);
    // `test.expect` is the same expect the package exports. The CommonJS
    // module is `Object.assign(test, exports)`, so the default import also
    // carries `.test` (itself) and `.expect`.
    if (value.kind === 'playwright-test' && name === 'expect') return verdict('playwright-expect');
    if (value.kind === 'playwright-test' && name === 'test' && value.defaultImport) return verdict('playwright-test');
    // `export default { test, expect }`: a named entry of the exported literal.
    if (value.kind === 'object-literal') return objectLiteralMember(value, name);
    return value.kind === 'foreign' ? value : verdict('none');
  }
  function importedDeclaration(file, declaration) {
    let current = declaration;
    while (current && !ts.isImportDeclaration(current)) current = current.parent;
    if (!current || !runtimeImport(current) || declaration.isTypeOnly) return verdict('none');
    const specifier = current.moduleSpecifier.text;
    if (ts.isNamespaceImport(declaration)) return moduleBinding(file, specifier, '*');
    if (ts.isImportSpecifier(declaration)) return moduleBinding(file, specifier, (declaration.propertyName || declaration.name).text);
    if (ts.isImportClause(declaration)) return moduleBinding(file, specifier, 'default');
    return verdict('none');
  }
  function written(m, symbol) {
    return isWritten(m.source, m.checker, symbol, { properties: true });
  }
  function symbolBinding(file, symbol) {
    if (!symbol) return verdict('none');
    const m = model(file);
    const declarations = symbol.declarations || [];
    if (!m || declarations.length !== 1) return unknown(`ambiguous or unavailable binding: ${symbol.name}`);
    return cycle(`${file}:symbol:${symbol.name}:${declarations[0].pos}`, () => {
      const declaration = declarations[0];
      if (ts.isImportSpecifier(declaration) || ts.isNamespaceImport(declaration) || ts.isImportClause(declaration)) {
        if (written(m, symbol)) return unknown(`mutated import binding: ${symbol.name}`);
        return importedDeclaration(file, declaration);
      }
      if (ts.isImportEqualsDeclaration(declaration)) {
        if (declaration.isTypeOnly) return verdict('none');
        const reference = declaration.moduleReference;
        if (!ts.isExternalModuleReference(reference) || !reference.expression || !ts.isStringLiteral(reference.expression)) return unknown('unsupported import-equals reference');
        const localRequire = lexicalGlobalShadow(m, declaration, 'require');
        if (localRequire || writtenGlobal(m, 'require') || written(m, symbol)) return unknown('shadowed require or mutated import-equals binding');
        return moduleBinding(file, reference.expression.text, '*');
      }
      if (ts.isBindingElement(declaration)) {
        const pattern = declaration.parent;
        const variable = pattern.parent;
        if (!ts.isObjectBindingPattern(pattern) || !ts.isVariableDeclaration(variable) || !variable.initializer ||
            !(variable.parent.flags & ts.NodeFlags.Const) || declaration.dotDotDotToken || declaration.initializer || written(m, symbol)) return unknown('mutable or unsupported destructured provenance');
        const key = declaration.propertyName || declaration.name;
        if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return unknown('dynamic destructured property');
        const specifier = requireSpecifier(m, variable.initializer);
        if (specifier !== null) return moduleBinding(file, specifier, key.text);
        const namespace = expressionBinding(file, variable.initializer);
        if (namespace.complete && namespace.kind === 'playwright-namespace') return namespaceMember(namespace, key.text);
        return unknown('destructured provenance requires a literal require or pinned awaited official namespace');
      }
      if (ts.isVariableDeclaration(declaration)) {
        if (!declaration.initializer) return verdict('none');
        if (!(declaration.parent.flags & ts.NodeFlags.Const) || written(m, symbol)) return unknown(`mutable binding: ${symbol.name}`);
        return expressionBinding(file, declaration.initializer);
      }
      // Parameters, local functions/classes and other lexical declarations cannot
      // inherit an outer imported test solely from their spelling.
      return verdict('none');
    });
  }
  function expressionBinding(file, node) {
    const m = model(file);
    if (!m) return unknown(`source unavailable or syntactically invalid: ${file}`);
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      const symbol = m.checker.getSymbolAtLocation(node);
      if (symbol) return symbolBinding(file, symbol);
      if (GLOBAL_TESTS.has(node.text) || CYPRESS_HOOKS.has(node.text)) {
        return cypressGlobalPinned(file, node);
      }
      return verdict('none');
    }
    if (ts.isAwaitExpression(node)) {
      const specifier = awaitedOfficialImport(m, node);
      if (specifier !== null) return moduleBinding(file, specifier, '*');
      const awaited = unwrap(node.expression);
      // Module provenance must fail closed; ordinary awaited factory results
      // retain their prior non-module identity so receiver diagnostics describe
      // the exact unsupported operation rather than an invented import failure.
      return ts.isCallExpression(awaited) && awaited.expression.kind === ts.SyntaxKind.ImportKeyword
        ? unknown('unsupported awaited module provenance') : verdict('none');
    }
    const access = member(node);
    if (access) {
      const parent = expressionBinding(file, access.object);
      if (!parent.complete) return parent;
      if (access.name === null) return unknown('dynamic namespace property');
      return namespaceMember(parent, access.name);
    }
    if (ts.isCallExpression(node)) {
      const required = requireSpecifier(m, node);
      if (required !== null) return moduleBinding(file, required, '*');
      const method = member(node.expression);
      if (method?.name === 'extend') {
        const base = expressionBinding(file, method.object);
        // An extension can override any built-in fixture, so the result keeps
        // the test identity but marks that fixture values need their own proof.
        if (base.kind === 'playwright-test') return { ...base, extended: true };
        // expect.extend({ ... }) is still Playwright's expect when the literal
        // matcher object only adds names, never redefining a built-in matcher.
        if (base.complete && base.kind === 'playwright-expect') return addedMatchers(node) ? base : unknown('expect.extend matcher set is not proven additive');
        return base.complete ? unknown('extend receiver is not proven Playwright') : base;
      }
      return unknown('unsupported provenance-producing call');
    }
    return verdict('none');
  }
  function addedMatchers(call) {
    const matchers = call.arguments.length === 1 && unwrap(call.arguments[0]);
    return Boolean(matchers && ts.isObjectLiteralExpression(matchers) && matchers.properties.every(item =>
      (ts.isMethodDeclaration(item) || ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) &&
      (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && !BUILT_IN_MATCHERS.has(item.name.text)));
  }
  function commonJsAssignments(m) {
    if (commonJsAssignmentLists.has(m)) return commonJsAssignmentLists.get(m);
    const commonJsExports = [];
    walk(m.source, node => {
      if (!ts.isBinaryExpression(node) || node.operatorToken.kind < ts.SyntaxKind.FirstAssignment || node.operatorToken.kind > ts.SyntaxKind.LastAssignment) return;
      let access = member(node.left);
      if (!access) return;
      let base = unwrap(access.object);
      while ((access = member(base))) base = unwrap(access.object);
      if (ts.isIdentifier(base) && ['module', 'exports'].includes(base.text)) {
        const symbol = m.checker.getSymbolAtLocation(base);
        if (!lexicalGlobalShadow(m, base, base.text) && (!symbol || symbol.declarations?.every(syntheticCommonJsDeclaration))) commonJsExports.push(node);
      }
    });
    commonJsAssignmentLists.set(m, Object.freeze(commonJsExports));
    return commonJsExports;
  }
  // Memoized per (module, name) except verdicts cut short by the active
  // traversal (cycles, depth), which depend on the caller.
  const exportedBindings = new Map();
  function exportedBinding(file, name) {
    const key = `${file}\0${name}`;
    if (exportedBindings.has(key)) return exportedBindings.get(key);
    const value = exportedBindingUncached(file, name);
    if (!value.reasons.some(reason => /^cyclic provenance|depth exceeds/.test(reason))) exportedBindings.set(key, value);
    return value;
  }
  function exportedBindingUncached(file, name) {
    const m = model(file);
    if (!m) return unknown(`source unavailable or syntactically invalid: ${file}`);
    return cycle(`${file}:export:${name}`, () => {
      const matches = [];
      const stars = [];
      const commonJsExports = commonJsAssignments(m);
      if (commonJsExports.length) {
        if (m.source.statements.some(statement => ts.isExportDeclaration(statement) || ts.isExportAssignment(statement) ||
            statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword))) return unknown('mixed CommonJS and ESM exports');
        const assignment = commonJsExports[0];
        const target = member(assignment.left);
        const direct = target?.name === 'exports' && ts.isIdentifier(unwrap(target.object)) && unwrap(target.object).text === 'module';
        const specifier = requireSpecifier(m, assignment.right);
        if (commonJsExports.length !== 1 || !direct || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
            !ts.isExpressionStatement(assignment.parent) || assignment.parent.parent !== m.source || specifier === null) {
          return unknown('CommonJS exports require one unconditional literal whole-module re-export');
        }
        return moduleBinding(file, specifier, name);
      }
      for (const node of m.source.statements) {
        if (ts.isExportDeclaration(node)) {
          if (node.isTypeOnly) continue;
          if (!node.exportClause && node.moduleSpecifier) stars.push(node.moduleSpecifier.text);
          else if (node.exportClause && ts.isNamespaceExport(node.exportClause) && node.exportClause.name.text === name) {
            matches.push(() => unknown('namespace re-export binding is not ported'));
          } else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
            for (const element of node.exportClause.elements) if (!element.isTypeOnly && element.name.text === name) {
              matches.push(() => node.moduleSpecifier ? moduleBinding(file, node.moduleSpecifier.text, (element.propertyName || element.name).text) :
                localBinding(file, (element.propertyName || element.name).text));
            }
          }
        } else if (ts.isExportAssignment(node) && node.isExportEquals) return unknown('export-equals provenance is not ported');
        else if (ts.isExportAssignment(node) && !node.isExportEquals && name === 'default') matches.push(() =>
          ts.isObjectLiteralExpression(unwrap(node.expression)) ? { ...verdict('object-literal'), file, node: unwrap(node.expression) } :
            expressionBinding(file, node.expression));
        else if (node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
          if (ts.isVariableStatement(node)) for (const declaration of node.declarationList.declarations) {
            // Exported destructuring binds each leaf name. Route every leaf
            // through the same lexical/mutation proof as a local binding;
            // unsupported patterns must stay unknown, never disappear as none.
            function exportedNames(binding) {
              if (ts.isIdentifier(binding)) {
                if (binding.text === name) matches.push(() => symbolBinding(file, m.checker.getSymbolAtLocation(binding)));
              } else if (ts.isObjectBindingPattern(binding) || ts.isArrayBindingPattern(binding)) {
                for (const element of binding.elements) if (ts.isBindingElement(element)) exportedNames(element.name);
              }
            }
            exportedNames(declaration.name);
          }
          else if (node.name?.text === name) matches.push(() => verdict('none'));
        }
      }
      if (matches.length > 1) return unknown(`ambiguous export: ${name}`);
      if (matches.length === 1) return matches[0]();
      if (name === 'default' || !stars.length) return verdict('none');
      const values = [];
      for (const specifier of stars) {
        const result = moduleBinding(file, specifier, name);
        if (result.kind !== 'none') values.push(result);
        if (values.length > 1) return unknown(`ambiguous star export: ${name}`);
      }
      return values[0] || verdict('none');
    });
  }
  function localBinding(file, name, position) {
    const m = model(file);
    if (!m) return unknown(`source unavailable or syntactically invalid: ${file}`);
    if (position !== undefined) {
      let selected;
      walk(m.source, node => { if (ts.isIdentifier(node) && node.text === name && node.getStart(m.source) === position) selected = node; });
      return selected ? expressionBinding(file, selected) : unknown('binding position did not identify source');
    }
    const symbol = m.checker.getSymbolsInScope(m.source, ts.SymbolFlags.Value | ts.SymbolFlags.Alias).find(item => item.name === name);
    if (!symbol && (GLOBAL_TESTS.has(name) || CYPRESS_HOOKS.has(name))) {
      return cypressGlobalPinned(file, m.source, name);
    }
    return symbolBinding(file, symbol);
  }
  const RUNNER_NAMES = new Set(['test', 'it', 'describe']);
  // `holder.test(...)` / `holder.it(...)` / `holder.describe(...)` (also
  // through `.only`/`.skip` and friends) somewhere in the file.
  function runnerMemberCall(m, holder) {
    const symbol = m.checker.getSymbolAtLocation(holder);
    let found = false;
    walk(m.source, node => {
      if (found || !ts.isCallExpression(node)) return;
      let callee = unwrap(node.expression), access;
      while ((access = member(callee)) && ['only', 'skip', 'fixme', 'serial', 'parallel'].includes(access.name)) callee = unwrap(access.object);
      access = member(callee);
      const root = access && unwrap(access.object);
      if (access && RUNNER_NAMES.has(access.name) && ts.isIdentifier(root) && m.checker.getSymbolAtLocation(root) === symbol) found = true;
    });
    return found;
  }
  // Membership depends on the pinned scope. Never reuse a verdict reached
  // inside another provenance traversal or after a model failure.
  const memberships = new Map();
  function framework(file) {
    if (active.size || failures.length || !records.has(file)) return computeFramework(file);
    if (!memberships.has(file)) {
      const value = computeFramework(file);
      if (failures.length || value.reasons.some(reason => /^cyclic provenance|depth exceeds/.test(reason))) return value;
      memberships.set(file, value);
    }
    const { complete, frameworks, reasons } = memberships.get(file);
    return { complete, frameworks: [...frameworks], reasons: [...reasons] };
  }
  function computeFramework(file) {
    const m = model(file);
    if (!m) return { complete: false, frameworks: [], reasons: [`source unavailable or syntactically invalid: ${file}`] };
    let cypress = false, foreign = false, runtime = false, playwright = false;
    const uncertainRuntime = new Set();
    const reasons = [];
    for (const node of m.source.statements) if (ts.isImportDeclaration(node) && runtimeImport(node)) {
      const specifier = node.moduleSpecifier.text;
      cypress ||= specifier === 'cypress'; foreign ||= FOREIGN.has(specifier);
      playwright ||= PLAYWRIGHT_TEST_MODULES.has(specifier);
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) if (!element.isTypeOnly) {
          const imported = (element.propertyName || element.name).text;
          const result = moduleBinding(file, specifier, imported);
          playwright ||= result.kind === 'playwright-test';
          if (RUNNER_NAMES.has(imported) && !result.complete) reasons.push(...result.reasons);
        }
      }
      // `import base from '<pkg>'` / `import * as base from '<pkg>'` read as
      // `base.test(...)`: an unresolved module may hand out the test API.
      const holder = node.importClause?.name ?? (named && ts.isNamespaceImport(named) ? named.name : null);
      if (holder && !node.importClause.isTypeOnly) {
        const result = moduleBinding(file, specifier, node.importClause.name ? 'default' : '*');
        if (!result.complete && runnerMemberCall(m, holder)) reasons.push(...result.reasons);
      }
    }
    // `const { test, it } = require('<pkg>')` from an unresolved module.
    walk(m.source, node => {
      if (!ts.isVariableDeclaration(node) || !node.initializer || !ts.isObjectBindingPattern(node.name)) return;
      const specifier = requireSpecifier(m, node.initializer);
      if (specifier === null) return;
      for (const element of node.name.elements) {
        const key = element.propertyName || element.name;
        if (!(ts.isIdentifier(key) || ts.isStringLiteral(key)) || !RUNNER_NAMES.has(key.text)) continue;
        const result = moduleBinding(file, specifier, key.text);
        if (!result.complete) reasons.push(...result.reasons);
      }
    });
    for (const node of m.source.statements) if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly) {
      const value = symbolBinding(file, m.checker.getSymbolAtLocation(node.name));
      playwright ||= value.kind === 'playwright-namespace';
    }
    walk(m.source, node => {
      if (!ts.isCallExpression(node)) return;
      const call = unwrap(node.expression);
      if ((call.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(call) && call.text === 'require' && !lexicalGlobalShadow(m, node, 'require') && !writtenGlobal(m, 'require'))) &&
          node.arguments.length === 1 && (ts.isStringLiteral(node.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))) {
        cypress ||= node.arguments[0].text === 'cypress'; foreign ||= FOREIGN.has(node.arguments[0].text);
        playwright ||= PLAYWRIGHT_TEST_MODULES.has(node.arguments[0].text);
      }
      let root = member(node.expression)?.object;
      if (!root) return;
      while (member(root)) root = member(root).object;
      root = unwrap(root);
      if (ts.isIdentifier(root) && ['cy', 'Cypress'].includes(root.text) && !lexicalGlobalShadow(m, root, root.text)) {
        if (writtenGlobal(m, root.text, {properties:true})) uncertainRuntime.add(root.text);
        else runtime = true;
      }
    });
    const conventional = /(?:^|[\\/])cypress[\\/]/.test(file) || /\.cy\.[^\\/]+$/.test(file);
    if (!cypress && !conventional && !runtime && uncertainRuntime.size) reasons.push(`mutated Cypress runtime context: ${[...uncertainRuntime].join(', ')}`);
    const frameworks = (cypress || runtime || conventional) && (!foreign || cypress || runtime) ? ['cypress'] : [];
    if (playwright) frameworks.push('playwright');
    // File membership never substitutes for a specific binding's provenance.
    return { complete: reasons.length === 0, frameworks, reasons };
  }
  // A file that imports an out-of-scope runner (docs/framework-scope.md)
  // and has no Playwright or Cypress membership is
  // not analysed: it is reported as out of scope, never as INCOMPLETE. Any
  // incomplete membership keeps the file in the analysed set.
  function outOfScopeFramework(file) {
    const m = model(file);
    if (!m) return null;
    let found = null, other = false;
    // Any runtime import of another module (a local re-export of a Playwright
    // test, an unpinned package) may carry the test API through a default,
    // namespace or require binding that membership does not model: such a
    // file stays analysed. Type-only imports and Node built-ins carry none.
    const check = (specifier, typeOnly = false) => {
      if (outOfScopeRunner(specifier)) found = OUT_OF_SCOPE_RUNNER;
      else if (!typeOnly && !NODE_BUILTINS.has(specifier)) other = true;
    };
    for (const node of m.source.statements) {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) check(node.moduleSpecifier.text, Boolean(node.importClause?.isTypeOnly));
      if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) &&
          ts.isStringLiteral(node.moduleReference.expression)) check(node.moduleReference.expression.text);
    }
    walk(m.source, node => {
      if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) check(node.arguments[0].text);
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) check(node.argument.literal.text);
    });
    if (!found || other) return null;
    const membership = framework(file);
    return membership.complete && membership.frameworks.length === 0 ? found : null;
  }
  function cypressGlobalPinned(file, node, name = node.text) {
    const m = model(file);
    if (!m) return unknown(`source unavailable or syntactically invalid: ${file}`);
    if (!CYPRESS_GLOBALS.has(name) || lexicalGlobalShadow(m, node, name)) return verdict('none');
    if (writtenGlobal(m, name, {properties:true})) return unknown(`mutated Cypress global: ${name}`);
    const context = framework(file);
    if (!context.complete) return unknown(context.reasons.join('; '));
    return context.frameworks.includes('cypress') ? verdict(['cy','Cypress'].includes(name) ? 'cypress-runtime' : CYPRESS_HOOKS.has(name) ? 'cypress-hook' : 'cypress-test') : verdict('none');
  }
  // One span index per pinned model: the deepest node for each source
  // span, exactly the node a full walk in visit order would select last.
  const spanIndexes = new WeakMap();
  function pinnedExpression(file, node) {
    const m = model(file);
    if (!m || !node) return null;
    const start = typeof node.getStart === 'function' ? node.getStart() : node.start;
    let index = spanIndexes.get(m);
    if (!index) {
      index = new Map();
      walk(m.source, item => { index.set(`${item.getStart(m.source)}:${item.end}`, item); });
      spanIndexes.set(m, index);
    }
    return index.get(`${start}:${node.end}`);
  }
  // test.extend chains, as pinned source nodes: the outermost extend first.
  // Anything not provably a chain of literal extend objects returns null.
  function extendChain(file, node, depth = 0) {
    const m = model(file);
    if (!m || depth > 16) return null;
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      const symbol = m.checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || written(m, symbol)) return null;
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const)
        return extendChain(file, declaration.initializer, depth + 1);
      if (ts.isImportSpecifier(declaration) && !declaration.isTypeOnly) {
        const statement = declaration.parent.parent.parent, imported = (declaration.propertyName || declaration.name).text;
        if (statement.importClause?.isTypeOnly) return null;
        if (official(file, statement.moduleSpecifier.text)) return imported === 'test' ? [] : null;
        const resolved = resolveModule(file, statement.moduleSpecifier.text);
        if (resolved.error) return null;
        const exported = exportedNode(resolved.file, imported, depth + 1);
        return exported && (exported.official ? [] : extendChain(exported.file, exported.node, depth + 1));
      }
      return null;
    }
    const access = ts.isCallExpression(node) && !node.questionDotToken && member(node.expression);
    if (!access || access.name !== 'extend' || node.arguments.length !== 1) return null;
    const object = unwrap(node.arguments[0]);
    if (!ts.isObjectLiteralExpression(object)) return null;
    const base = extendChain(file, access.object, depth + 1);
    return base && [{ file, object }, ...base];
  }
  // A request-only test does not ask for a lazy browser context. Check
  // the extension's module effects separately: even an unused fixture
  // cannot protect a runner passed to an initializer or a registration hook.
  function isolatedContextExtension(file, object) {
    if (object.properties.length !== 1) return false;
    const entry = object.properties[0];
    if (!ts.isPropertyAssignment(entry) || !ts.isIdentifier(entry.name) || entry.name.text !== 'context') return false;
    const fn = entry.initializer;
    if (!ts.isArrowFunction(fn) || !ts.isBlock(fn.body) || ![2, 3].includes(fn.parameters.length) ||
        fn.parameters.some(p => p.initializer || p.dotDotDotToken)) return false;
    const [deps, use, info] = fn.parameters;
    if (!ts.isObjectBindingPattern(deps.name) || !ts.isIdentifier(use.name) || info && !ts.isIdentifier(info.name) ||
        !deps.name.elements.every(e => !e.initializer && !e.dotDotDotToken && !e.propertyName &&
          ts.isIdentifier(e.name) && ['context', 'storageState'].includes(e.name.text))) return false;
    const m = model(file), extension = object.parent;
    if (!ts.isCallExpression(extension) || extension.questionDotToken ||
        !ts.isPropertyAccessExpression(extension.expression) || extension.expression.questionDotToken ||
        !ts.isIdentifier(extension.expression.expression)) return false;
    const symbol = id => m.checker.getSymbolAtLocation(id);
    const base = extension.expression.expression;
    const paths = new Set(), scalars = new Set(), classes = new Set();
    let imported, exported;
    function scalar(value, locals = null) {
      if (ts.isStringLiteral(value) || ts.isNumericLiteral(value) ||
          value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword) return true;
      if (ts.isIdentifier(value)) {
        const key = symbol(value);
        return key ? scalars.has(key) || !!locals?.has(key) : value.text === '__dirname';
      }
      if (ts.isTemplateExpression(value)) return value.templateSpans.every(span => scalar(span.expression, locals));
      if (!ts.isCallExpression(value) || value.questionDotToken) return false;
      const prop = value.expression;
      return ts.isPropertyAccessExpression(prop) && !prop.questionDotToken && ts.isIdentifier(prop.expression) &&
        paths.has(symbol(prop.expression)) && ['join', 'dirname', 'basename'].includes(prop.name.text) &&
        value.arguments.every(arg => scalar(arg, locals));
    }
    // Pure configuration holders may initialize their own fields from
    // primitive constructor arguments. No inheritance, setters or static code.
    function configurationClass(item) {
      if (!item.name || item.heritageClauses || item.modifiers?.length) return false;
      let ctor;
      for (const part of item.members) {
        if (ts.isConstructorDeclaration(part)) {
          if (ctor || !part.body || part.parameters.some(p => p.initializer || p.dotDotDotToken ||
              !ts.isIdentifier(p.name) || p.name.text === '__proto__')) return false;
          ctor = part;
        } else if (!(ts.isMethodDeclaration(part) || ts.isPropertyDeclaration(part) && !part.initializer) ||
            !ts.isIdentifier(part.name) || part.name.text === '__proto__') return false;
      }
      if (!ctor) return false;
      const locals = new Set(ctor.parameters.map(p => symbol(p.name)));
      return ctor.body.statements.every(line => {
        const op = ts.isExpressionStatement(line) && line.expression;
        return op && ts.isBinaryExpression(op) && op.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(op.left) && op.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          op.left.name.text !== '__proto__' && scalar(op.right, locals);
      });
    }
    for (const item of m.source.statements) {
      if (ts.isTypeAliasDeclaration(item) || ts.isInterfaceDeclaration(item) || ts.isFunctionDeclaration(item)) continue;
      if (ts.isImportDeclaration(item)) {
        const name = item.moduleSpecifier.text, clause = item.importClause;
        if (!clause || !name || aliases instanceof Map && aliases.has(`${file}\0${name}`)) return false;
        if (clause.isTypeOnly) continue;
        if (official(file, name)) {
          if (clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return false;
          for (const spec of clause.namedBindings.elements) {
            if (spec.isTypeOnly) continue;
            if (imported || (spec.propertyName || spec.name).text !== 'test') return false;
            imported = spec.name;
          }
        } else {
          if (!NODE_BUILTINS.has(name) || !clause.name || clause.namedBindings) return false;
          if (['path', 'node:path'].includes(name)) paths.add(symbol(clause.name));
        }
        continue;
      }
      if (ts.isExportDeclaration(item) && item.moduleSpecifier && !item.exportClause &&
          official(file, item.moduleSpecifier.text)) continue;
      if (ts.isClassDeclaration(item) && configurationClass(item)) { classes.add(symbol(item.name)); continue; }
      if (!ts.isVariableStatement(item) || !(item.declarationList.flags & ts.NodeFlags.Const)) return false;
      for (const decl of item.declarationList.declarations) {
        const init = decl.initializer;
        if (!init || !ts.isIdentifier(decl.name)) return false;
        if (init === extension) exported = decl.name;
        else if (scalar(init)) scalars.add(symbol(decl.name));
        else if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression) || !classes.has(symbol(init.expression)) ||
                 !init.arguments?.every(arg => scalar(arg))) return false;
      }
    }
    if (!imported || !exported || symbol(imported)?.declarations?.length !== 1 ||
        symbol(imported) !== symbol(base) || symbol(exported)?.declarations?.length !== 1) return false;
    const runner = symbol(exported), original = symbol(imported);
    let safe = true;
    walk(m.source, item => {
      if (item.kind === ts.SyntaxKind.Decorator || ts.isWithStatement(item) ||
          ts.isIdentifier(item) && ['eval','require','globalThis','global','prototype','__proto__'].includes(item.text) ||
          ts.isCallExpression(item) && item.expression.kind === ts.SyntaxKind.ImportKeyword) safe = false;
      if (!safe || !ts.isIdentifier(item) || item === imported || item === exported || item === base) return;
      const access = item.parent;
      const key = ts.isShorthandPropertyAssignment(access) ? m.checker.getShorthandAssignmentValueSymbol(access) : symbol(item);
      if (key === runner) safe = false;
      if (key === original && !(ts.isPropertyAccessExpression(access) && access.expression === item &&
          access.name.text === 'info' && ts.isCallExpression(access.parent) && access.parent.expression === access &&
          !access.parent.arguments.length)) safe = false;
    });
    return safe;
  }
  // A lazy context wrapper is not evidence for an active one. Require
  // exactly one handoff of the original binding and inspect every use,
  // including a local listener installer and shorthand property escapes.
  function observedContext(file, object) {
    if (!isolatedContextExtension(file, object)) return false;
    const m = model(file), fn = object.properties[0].initializer;
    const bindings = fn.parameters[0].name.elements.filter(e => e.name.text === 'context');
    if (bindings.length !== 1) return false;
    const symbol = id => m.checker.getSymbolAtLocation(id);
    const use = symbol(fn.parameters[1].name);
    let handoffs = 0;
    function responseListener(listener) {
      if (!ts.isArrowFunction(listener) || listener.parameters.length !== 1) return false;
      const param = listener.parameters[0];
      if (param.initializer || param.dotDotDotToken || !ts.isIdentifier(param.name)) return false;
      const response = symbol(param.name);
      if (response?.declarations?.length !== 1) return false;
      let safe = true;
      walk(listener.body, id => {
        if (!safe || !ts.isIdentifier(id)) return;
        const access = id.parent;
        if (ts.isShorthandPropertyAssignment(access) && m.checker.getShorthandAssignmentValueSymbol(access) === response)
          safe = false;
        if (symbol(id) !== response) return;
        safe = ts.isPropertyAccessExpression(access) && access.expression === id && !access.questionDotToken &&
          ['url', 'status', 'ok', 'json'].includes(access.name.text) && ts.isCallExpression(access.parent) &&
          access.parent.expression === access && !access.parent.questionDotToken && !access.parent.arguments.length;
      });
      return safe;
    }
    function inspect(owner, id) {
      const key = symbol(id);
      if (key?.declarations?.length !== 1 || written(m, key)) return false;
      let safe = true;
      walk(owner, ref => {
        if (!safe || ref === id || !ts.isIdentifier(ref)) return;
        const parent = ref.parent;
        if (owner === fn && ref !== fn.parameters[1].name && symbol(ref) === use &&
            !(ts.isCallExpression(parent) && parent.expression === ref && parent.arguments.length === 1 &&
              ts.isIdentifier(parent.arguments[0]) && symbol(parent.arguments[0]) === key)) {
          safe = false; return;
        }
        if (ref.text === 'arguments' || ref.text === 'newPage' ||
            ts.isShorthandPropertyAssignment(parent) && [key, use].includes(m.checker.getShorthandAssignmentValueSymbol(parent))) {
          safe = false; return;
        }
        if (symbol(ref) !== key) return;
        safe = false;
        if (ts.getContainingFunction(ref) !== owner) return;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === ref && !parent.questionDotToken) {
          const call = parent.parent;
          if (!ts.isCallExpression(call) || call.expression !== parent || call.questionDotToken) return;
          if (parent.name.text === 'storageState' && ts.isAwaitExpression(call.parent) &&
              ts.isExpressionStatement(call.parent.parent)) { safe = true; return; }
          const [event, listener] = call.arguments;
          safe = parent.name.text === 'on' && ts.isExpressionStatement(call.parent) &&
            call.arguments.length === 2 && ts.isStringLiteral(event) && event.text === 'response' &&
            responseListener(listener);
          return;
        }
        if (owner !== fn || !ts.isCallExpression(parent) || parent.questionDotToken ||
            parent.arguments.length !== 1 || parent.arguments[0] !== ref || !ts.isIdentifier(parent.expression)) return;
        const target = symbol(parent.expression);
        if (target === use) {
          handoffs++;
          safe = ts.isAwaitExpression(parent.parent) && ts.isExpressionStatement(parent.parent.parent);
          return;
        }
        const helper = target?.declarations?.length === 1 && target.declarations[0];
        if (!helper || !ts.isFunctionDeclaration(helper) || helper.parent !== m.source || !helper.body ||
            helper.asteriskToken || written(m, target) || helper.parameters.length !== 1 ||
            !ts.isExpressionStatement(parent.parent)) return;
        const param = helper.parameters[0];
        safe = !param.initializer && !param.dotDotDotToken && ts.isIdentifier(param.name) && inspect(helper, param.name);
      });
      return safe;
    }
    return use?.declarations?.length === 1 && inspect(fn, bindings[0].name) && handoffs === 1;
  }
  // Prove inheritance only through a directly imported extension module.
  // Allow independent scalar metadata or an unused context extension.
  // Neither may install hooks or run arbitrary module initializers.
  function independentExtension(file, selected, siblings, activeContext = false, capture = false, immediate = false) {
    if (!ts.isIdentifier(selected)) return false;
    const caller = model(file);
    const symbol = caller.checker.getSymbolAtLocation(selected);
    const spec = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!spec || !ts.isImportSpecifier(spec)) return false;
    const chain = extendChain(file, selected);
    if (!chain || (chain.length !== 1 && !(activeContext && chain.length === 0))) return false;
    const {file: origin, object} = chain[0] ?? {};
    const statement = spec.parent.parent.parent;
    const imports = statement.importClause.namedBindings;
    // A cleanup-only helper cannot receive the test's page. Keep this
    // exception local to capture provenance, never request or child-page proofs.
    function cleanupOnly(entry) {
      if (!capture || !object || !model(origin).source.statements.some(fn =>
        ts.isFunctionDeclaration(fn) && fn.name?.text === (entry.propertyName || entry.name).text &&
        fn.body && !fn.parameters.length && fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))) return false;
      const key = caller.checker.getSymbolAtLocation(entry.name);
      let safe = !!key && key.declarations?.length === 1;
      walk(caller.source, id => {
        if (!safe || !ts.isIdentifier(id) || id === entry.name) return;
        if (ts.isShorthandPropertyAssignment(id.parent) && caller.checker.getShorthandAssignmentValueSymbol(id.parent) === key)
          safe = false;
        if (caller.checker.getSymbolAtLocation(id) !== key) return;
        const invoke = id.parent, fn = ts.getContainingFunction(id), hook = fn?.parent;
        safe = ts.isCallExpression(invoke) && invoke.expression === id && !invoke.arguments.length &&
          !!hook && ts.isCallExpression(hook) && ts.isPropertyAccessExpression(hook.expression) &&
          (hook.expression.name.text === 'afterAll' || immediate && ['beforeAll', 'afterEach'].includes(hook.expression.name.text) &&
            ts.isArrowFunction(fn) && !fn.parameters.length && hook.arguments.length === 1 && hook.arguments[0] === fn) &&
          caller.checker.getSymbolAtLocation(hook.expression.expression) === symbol;
      });
      return safe;
    }
    if (statement.importClause.name || !ts.isNamedImports(imports) ||
        imports.elements.some(entry => entry !== spec && !(immediate && entry.isTypeOnly) &&
          (entry.propertyName || entry.name).text !== 'expect' && !cleanupOnly(entry)) ||
        (object ? resolveModule(file, statement.moduleSpecifier.text).file !== origin :
          !official(file, statement.moduleSpecifier.text))) return false;
    let safe = true;
    walk(caller.source, item => {
      if (!safe) return;
      if (ts.isImportDeclaration(item) && item !== statement && !item.importClause?.isTypeOnly &&
          !(capture && NODE_BUILTINS.has(item.moduleSpecifier.text) && item.importClause?.name &&
            !item.importClause.namedBindings && !(aliases instanceof Map && aliases.has(`${file}\0${item.moduleSpecifier.text}`)))) safe = false;
      if (ts.isCallExpression(item) && (item.expression.kind === ts.SyntaxKind.ImportKeyword ||
          ts.isIdentifier(item.expression) && item.expression.text === 'require')) safe = false;
      if (!ts.isIdentifier(item) || item === spec.name) return;
      if (caller.checker.getSymbolAtLocation(item) !== symbol &&
          !(ts.isShorthandPropertyAssignment(item.parent) &&
            caller.checker.getShorthandAssignmentValueSymbol(item.parent) === symbol)) return;
      const ref = item.parent;
      if (ts.isCallExpression(ref) && ref.expression === item) return;
      if (ts.isPropertyAccessExpression(ref) && ref.expression === item &&
          ts.isCallExpression(ref.parent) && ref.parent.expression === ref &&
          ['describe', 'only', 'skip', 'fixme', 'fail'].includes(ref.name.text)) return;
      if (capture && ts.isPropertyAccessExpression(ref) && ref.expression === item && !ref.questionDotToken &&
          ts.isCallExpression(ref.parent) && ref.parent.expression === ref && !ref.parent.questionDotToken) {
        const args = ref.parent.arguments;
        if (ref.name.text === 'slow' && !args.length) return;
        if ((['beforeAll', 'afterAll'].includes(ref.name.text) || immediate && ref.name.text === 'afterEach') && args.length === 1 &&
            ts.isArrowFunction(args[0]) && !args[0].parameters.length) return;
      }
      if (activeContext && ts.isPropertyAccessExpression(ref) && ref.expression === item &&
          !ref.questionDotToken && ref.name.text === 'describe' && ts.isPropertyAccessExpression(ref.parent) &&
          !ref.parent.questionDotToken && ref.parent.name.text === 'serial' &&
          ts.isCallExpression(ref.parent.parent) && ref.parent.parent.expression === ref.parent) return;
      safe = false;
    });
    if (!safe) return false;
    if (activeContext) return !object || observedContext(origin, object);
    if (!siblings.length && isolatedContextExtension(origin, object)) return true;
    const m = model(origin);
    const constants = new Set();
    const scalar = node => ts.isStringLiteral(node) || ts.isNumericLiteral(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword;
    let found = false;
    for (const item of m.source.statements) {
      if (ts.isTypeAliasDeclaration(item) || ts.isInterfaceDeclaration(item)) continue;
      if (ts.isImportDeclaration(item) || ts.isExportDeclaration(item)) {
        if (!item.moduleSpecifier || !official(origin, item.moduleSpecifier.text)) return false;
        continue;
      }
      if (!ts.isVariableStatement(item) || !(item.declarationList.flags & ts.NodeFlags.Const)) return false;
      for (const decl of item.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) return false;
        if (scalar(decl.initializer)) constants.add(decl.name.text);
        else if (decl.initializer === object.parent && ts.isCallExpression(decl.initializer) &&
                 ts.isPropertyAccessExpression(decl.initializer.expression) &&
                 ts.isIdentifier(decl.initializer.expression.expression)) found = true;
        else return false;
      }
    }
    if (!found) return false;
    const keys = new Set();
    return object.properties.every(entry => {
      if (!ts.isPropertyAssignment(entry) || !ts.isIdentifier(entry.name) ||
          BUILT_IN_FIXTURES.has(entry.name.text) || entry.name.text.startsWith('_') ||
          keys.has(entry.name.text)) return false;
      keys.add(entry.name.text);
      let fn = entry.initializer;
      if (ts.isArrayLiteralExpression(fn)) {
        const [body, options] = fn.elements;
        if (fn.elements.length !== 2 || !ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false;
        const scope = options.properties[0];
        if (!ts.isPropertyAssignment(scope) || !ts.isIdentifier(scope.name) || scope.name.text !== 'scope' ||
            !ts.isStringLiteral(scope.initializer) || !['test', 'worker'].includes(scope.initializer.text)) return false;
        fn = body;
      }
      if (!ts.isArrowFunction(fn) || !ts.isBlock(fn.body) || ![2, 3].includes(fn.parameters.length) ||
          fn.parameters.some(p => p.initializer || p.dotDotDotToken)) return false;
      const [deps, use, info] = fn.parameters;
      if (!ts.isObjectBindingPattern(deps.name) || deps.name.elements.length || !ts.isIdentifier(use.name) ||
          (info && !ts.isIdentifier(info.name))) return false;
      const data = new Set(constants);
      data.delete(use.name.text);
      if (info) data.delete(info.name.text);
      const value = expr => scalar(expr) || (ts.isIdentifier(expr) && data.has(expr.text)) ||
        (info && ts.isTemplateExpression(expr) && expr.templateSpans.every(({expression: part}) =>
          ts.isPropertyAccessExpression(part) && ts.isIdentifier(part.expression) &&
          part.expression.text === info.name.text && ['workerIndex', 'parallelIndex', 'testId', 'retry'].includes(part.name.text)));
      const statements = fn.body.statements;
      for (const local of statements.slice(0, -1)) {
        if (!ts.isVariableStatement(local) || !(local.declarationList.flags & ts.NodeFlags.Const)) return false;
        for (const d of local.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer || !value(d.initializer)) return false;
          data.add(d.name.text);
        }
      }
      const last = statements.at(-1);
      if (!last || !ts.isExpressionStatement(last) || !ts.isAwaitExpression(last.expression)) return false;
      const call = last.expression.expression;
      return ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === use.name.text &&
        call.arguments.length === 1 && value(call.arguments[0]);
    }) && siblings.every(name => keys.has(name));
  }
  // Memoized per (module, name): layered `export *` graphs stay linear.
  const exportedNodes = new Map();
  function exportedNode(file, name, depth) {
    const key = `${file}\0${name}`;
    if (exportedNodes.has(key)) return exportedNodes.get(key);
    exportedNodes.set(key, null); // a cycle resolves to unproven
    const value = exportedNodeUncached(file, name, depth);
    exportedNodes.set(key, value);
    return value;
  }
  function exportedNodeUncached(file, name, depth) {
    const m = model(file);
    if (!m || depth > 16) return null;
    const found = [], stars = [];
    for (const statement of m.source.statements) {
      if (ts.isVariableStatement(statement) && statement.modifiers?.some(item => item.kind === ts.SyntaxKind.ExportKeyword)) {
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
            found.push(() => declaration.initializer && statement.declarationList.flags & ts.NodeFlags.Const ? { file, node: declaration.initializer } : null);
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && !statement.exportClause && statement.moduleSpecifier) {
        stars.push(statement.moduleSpecifier.text);
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          if (element.isTypeOnly || element.name.text !== name) continue;
          const local = (element.propertyName || element.name).text;
          if (statement.moduleSpecifier) found.push(() => {
            if (official(file, statement.moduleSpecifier.text)) return local === 'test' ? { official: true } : null;
            const resolved = resolveModule(file, statement.moduleSpecifier.text);
            return resolved.error ? null : exportedNode(resolved.file, local, depth + 1);
          });
          else found.push(() => ({ file, node: element.propertyName || element.name, local: true }));
        }
      } else if (statement.modifiers?.some(item => item.kind === ts.SyntaxKind.ExportKeyword) && statement.name?.text === name) {
        found.push(() => null);
      }
    }
    if (found.length > 1) return null;
    if (!found.length) {
      // `export * from` mirrors exportedBinding: exactly one star module may
      // supply the name; any ambiguity or unresolved star stays unproven.
      if (name === 'default' || !stars.length) return null;
      const results = [];
      for (const specifier of stars) {
        if (official(file, specifier)) { if (name === 'test') results.push({ official: true }); if (results.length > 1) return null; continue; }
        const resolved = resolveModule(file, specifier);
        if (resolved.error) return null;
        const value = exportedBinding(resolved.file, name);
        if (value.complete && value.kind === 'none') continue;
        results.push(exportedNode(resolved.file, name, depth + 1));
        if (results.length > 1) return null; // ambiguous: stop exploring
      }
      return results.length === 1 ? results[0] : null;
    }
    const result = found[0]();
    if (result?.local) {
      // `export { test }`: the local binding's own declaration or import.
      const symbol = m.checker.getExportSpecifierLocalTargetSymbol(result.node.parent);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || written(m, symbol)) return null;
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const)
        return { file, node: declaration.initializer };
      if (ts.isImportSpecifier(declaration)) return { file, node: declaration.name };
      return null;
    }
    return result;
  }
  // The one function a module exports under `name`: an exported function
  // declaration, an exported const bound to an arrow or function expression,
  // or a named re-export of one. Anything ambiguous, reassigned or
  // star-exported is null. The result's nodes belong to the pinned model.
  const exportedFunctions = new Map();
  // Every pinned file that names `target` in an import, export-from,
  // import-equals, require() or import(), as [{ file, model, references }],
  // or null when a reference cannot be ruled out: a computed require() or
  // import(), an ambiguous relative specifier, a trusted bare module that
  // maps to it, or an unparsable file that may name it.
  const importerCache = new Map();
  // Every importer is visible only when the scan covers the whole project
  // root (the nearest Git root or project marker): a scan of a subdirectory
  // cannot see importers elsewhere in the repository.
  const context = manifest?.projectContext;
  const closedWorld = Boolean(context?.complete && context.requested?.kind === 'directory' &&
    typeof context.scanRoot === 'string' && context.scanRoot === context.projectRoot);
  // The package names (package.json `name`) of the directories holding
  // `target`; null when one of them is unknown.
  function packageNamesOf(target) {
    if (!(packages instanceof Map)) return null;
    const names = new Set();
    if (!packages.has(path.dirname(target))) return null;
    for (let directory = path.dirname(target); ; directory = path.dirname(directory)) {
      if (!packages.has(directory)) break;
      const name = packages.get(directory);
      if (name === null) return null;
      if (name) names.add(name);
      if (path.dirname(directory) === directory) break;
    }
    return names;
  }
  function sideEffectUse(file, fixture, seen) {
    if (seen.has(file) || seen.size > 32) return false;
    seen.add(file);
    const m = model(file);
    if (!m) return false;
    for (const statement of m.source.statements) {
      if (!ts.isImportDeclaration(statement) || statement.importClause || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const resolved = resolveModule(file, statement.moduleSpecifier.text);
      if (resolved.error) continue;
      const target = model(resolved.file);
      if (!target) return true;
      let uses = false;
      walk(target.source, node => {
        const access = !uses && ts.isCallExpression(node) && member(node.expression);
        if (!access || access.name !== 'use') return;
        const options = node.arguments.length === 1 && unwrap(node.arguments[0]);
        if (!options || !ts.isObjectLiteralExpression(options) || !options.properties.every(item =>
          (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) &&
          (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text !== fixture)) uses = true;
      });
      if (uses || sideEffectUse(resolved.file, fixture, seen)) return true;
    }
    return false;
  }
  let commandIndex = null, commandsDynamic = false;
  const overwritten = new Set();
  function cypressCommand(name) {
    if (!commandIndex) {
      commandIndex = new Map();
      for (const [file, record] of records) {
        if (isExcluded(file) || !record.bytes.toString('utf8').includes('Commands')) continue;
        const m = model(file);
        if (!m) continue;
        walk(m.source, node => {
          if (!ts.isCallExpression(node) || node.arguments.length < 1) return;
          const add = member(unwrap(node.expression));
          const commands = add && member(unwrap(add.object));
          const root = commands && unwrap(commands.object);
          if (!['add', 'overwrite', 'addAll'].includes(add?.name) || commands?.name !== 'Commands' || !ts.isIdentifier(root) || root.text !== 'Cypress') return;
          // `addAll({ name() {...} })` registers each literal key; a computed
          // key, spread or non-literal argument may register any command.
          if (add.name === 'addAll') {
            const object = unwrap(node.arguments.at(-1));
            if (!ts.isObjectLiteralExpression(object)) { commandsDynamic = true; return; }
            for (const item of object.properties) {
              const key = item.name && (ts.isIdentifier(item.name) || ts.isStringLiteralLike(item.name)) ? item.name.text : null;
              if (key === null || !(ts.isPropertyAssignment(item) || ts.isMethodDeclaration(item))) { commandsDynamic = true; return; }
              const fn = ts.isMethodDeclaration(item) ? null : unwrap(item.initializer);
              const entry = fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? { file, fn, model: m } : null;
              commandIndex.set(key, commandIndex.has(key) ? null : entry);
            }
            return;
          }
          const key = unwrap(node.arguments[0]);
          if (!ts.isStringLiteralLike(key)) { commandsDynamic = true; return; }
          // An overwritten command no longer runs the registered body.
          if (add.name === 'overwrite') { overwritten.add(key.text); return; }
          if (node.arguments.length < 2) return;
          const fn = unwrap(node.arguments.at(-1));
          const entry = (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? { file, fn, model: m } : null;
          commandIndex.set(key.text, commandIndex.has(key.text) ? null : entry);
        });
      }
    }
    if (commandsDynamic || overwritten.has(name)) return null;
    return commandIndex.get(name) ?? null;
  }
  function importersOf(target) {
    if (failures.length || !records.has(target) || !closedWorld) return null;
    if (!importerCache.has(target)) importerCache.set(target, importersOfUncached(target));
    return importerCache.get(target);
  }
  function importersOfUncached(target) {
    if (trustedModules instanceof Map && [...trustedModules.values()].includes(target)) return null;
    const stem = path.basename(target).replace(/\.[^.]+$/, '');
    const hint = stem === 'index' ? path.basename(path.dirname(target)) : stem;
    const mapped = new Set();
    if (aliases instanceof Map) for (const [key, value] of aliases) if (value === target) mapped.add(key.split('\0')[0]);
    const importers = [];
    // A bare import of a package that holds the target reaches it through a
    // linked install unless the import snapshot resolved it.
    const names = packageNamesOf(target);
    const packageOf = specifier => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
    for (const [file, record] of records) {
      if (file === target || isExcluded(file)) continue;
      const text = record.bytes.toString('utf8');
      const named = names === null || [...names].some(name => text.includes(name));
      if (!named && !text.includes(hint) && !mapped.has(file) && !/\b(?:import|require)\s*\(/.test(text)) continue;
      const fileModel = model(file);
      if (!fileModel) return null;
      const references = [];
      let open = false;
      walk(fileModel.source, node => {
        if (open) return;
        let specifier;
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
          if (!ts.isStringLiteralLike(node.moduleSpecifier)) { open = true; return; }
          specifier = node.moduleSpecifier.text;
        } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
          if (!ts.isStringLiteralLike(node.moduleReference.expression)) { open = true; return; }
          specifier = node.moduleReference.expression.text;
        } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
          const argument = node.arguments[0] && unwrap(node.arguments[0]);
          if (!argument || !ts.isStringLiteralLike(argument)) { open = true; return; }
          specifier = argument.text;
        } else return;
        const resolved = resolveModule(file, specifier);
        if (resolved.file === target) references.push(node);
        else if (resolved.error && /^ambiguous /.test(resolved.error)) open = true;
        else if (resolved.error && !specifier.startsWith('.') && !specifier.startsWith('/') && !official(file, specifier) &&
            !NODE_BUILTINS.has(specifier) && !FOREIGN.has(specifier) && (names === null || names.has(packageOf(specifier)))) open = true;
      });
      if (open) return null;
      if (references.length) importers.push({ file, model: fileModel, references });
    }
    return importers;
  }
  // ---- Playwright projects (for gates on browserName / project name) ----
  // Every pinned file that could be a Playwright config (its name says so or
  // it calls defineConfig), each parsed statically: an inline object literal
  // default export, literal testDir, literal project names and `use`
  // browserName/isMobile from literals or known `devices[...]` entries, and no
  // testMatch/testIgnore/grep/grepInvert or spread anywhere that could change
  // which tests or projects run. `projectsFor(file)` lists, for every config
  // whose (project) testDir contains `file`, its projects as
  // [{ name, browserName, isMobile }]; null when anything is unknown.
  const DEVICE_FAMILIES = [[/^Desktop (Chrome|Edge)( HiDPI)?$/, 'chromium', false], [/^Desktop Firefox( HiDPI)?$/, 'firefox', false],
    [/^Desktop Safari$/, 'webkit', false], [/^(Pixel|Galaxy|Nexus|Moto) /, 'chromium', true], [/^(iPhone|iPad) /, 'webkit', true]];
  const FILTER_KEYS = new Set(['testMatch', 'testIgnore', 'grep', 'grepInvert']);
  let parsedConfigs;
  function configFiles() {
    const found = [];
    for (const [file, record] of records) {
      if (isExcluded(file)) continue;
      const name = path.basename(file), text = record.bytes.toString('utf8');
      // A defineConfig of another tool (vite, vitest, ...) is not a Playwright
      // config; one imported from a Playwright package is, whatever its name.
      if (/playwright.*config/i.test(name)) { found.push(file); continue; }
      if (!/\bdefineConfig\b/.test(text)) continue;
      const m = model(file);
      if (!m) return null;
      if (m.source.statements.some(statement => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) &&
          official(file, statement.moduleSpecifier.text) && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings) &&
          statement.importClause.namedBindings.elements.some(item => (item.propertyName || item.name).text === 'defineConfig'))) found.push(file);
    }
    return found;
  }
  function useOptions(m, file, node, base) {
    const out = { ...base };
    node = unwrap(node);
    if (!ts.isObjectLiteralExpression(node)) return null;
    for (const item of node.properties) {
      if (ts.isSpreadAssignment(item)) {
        const spread = unwrap(item.expression);
        if (!ts.isElementAccessExpression(spread) || !ts.isIdentifier(unwrap(spread.expression)) ||
            !ts.isStringLiteralLike(spread.argumentExpression)) return null;
        const binding = expressionBinding(file, unwrap(spread.expression));
        const declaration = m.checker.getSymbolAtLocation(unwrap(spread.expression))?.declarations?.[0];
        if (!binding.complete || !declaration || !ts.isImportSpecifier(declaration) || (declaration.propertyName || declaration.name).text !== 'devices') return null;
        let statement = declaration;
        while (statement && !ts.isImportDeclaration(statement)) statement = statement.parent;
        if (!statement || !official(file, statement.moduleSpecifier.text)) return null;
        const family = DEVICE_FAMILIES.find(([pattern]) => pattern.test(spread.argumentExpression.text));
        if (!family) return null;
        out.browserName = family[1]; out.isMobile = family[2];
        continue;
      }
      if (ts.isShorthandPropertyAssignment(item)) {
        if (['browserName', 'isMobile'].includes(item.name.text)) return null;
        continue;
      }
      if (!ts.isPropertyAssignment(item) || !(ts.isIdentifier(item.name) || ts.isStringLiteral(item.name))) return null;
      const key = item.name.text, value = unwrap(item.initializer);
      if (key === 'browserName') { if (!ts.isStringLiteralLike(value)) return null; out.browserName = value.text; }
      if (key === 'isMobile') {
        if (![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(value.kind)) return null;
        out.isMobile = value.kind === ts.SyntaxKind.TrueKeyword;
      }
    }
    return out;
  }
  function parseConfig(file) {
    const m = model(file);
    if (!m) return null;
    const defaults = m.source.statements.filter(item => ts.isExportAssignment(item) && !item.isExportEquals);
    if (defaults.length !== 1) return null;
    let value = unwrap(defaults[0].expression);
    if (ts.isCallExpression(value)) {
      const callee = unwrap(value.expression);
      const declaration = ts.isIdentifier(callee) && m.checker.getSymbolAtLocation(callee)?.declarations?.[0];
      let statement = declaration;
      while (statement && !ts.isImportDeclaration(statement)) statement = statement.parent;
      if (!declaration || !ts.isImportSpecifier(declaration) || (declaration.propertyName || declaration.name).text !== 'defineConfig' ||
          !statement || !official(file, statement.moduleSpecifier.text) || value.arguments.length !== 1) return null;
      value = unwrap(value.arguments[0]);
    }
    if (!ts.isObjectLiteralExpression(value)) return null;
    const top = {};
    for (const item of value.properties) {
      // `{ webServer }`: a shorthand is the binding, never a literal value.
      if (ts.isShorthandPropertyAssignment(item)) { top[item.name.text] = item.name; continue; }
      if (!ts.isPropertyAssignment(item) || !(ts.isIdentifier(item.name) || ts.isStringLiteral(item.name))) return null;
      top[item.name.text] = item.initializer;
    }
    // Filters and unknown options matter only for projects that would run
    // the file: they mark those projects unknown instead of the whole config.
    const topFiltered = [...FILTER_KEYS].some(key => key in top);
    const literalDir = node => node === undefined ? '.' : ts.isStringLiteralLike(unwrap(node)) ? unwrap(node).text : null;
    const testDir = literalDir(top.testDir);
    if (testDir === null) return null;
    const use = top.use === undefined ? { browserName: 'chromium', isMobile: false } : useOptions(m, file, top.use, { browserName: 'chromium', isMobile: false });
    const root = path.resolve(path.dirname(file), testDir);
    if (top.projects === undefined) return [{ name: '', testDir: root, ...(use ?? {}), unknown: topFiltered || !use }];
    const list = unwrap(top.projects);
    if (!ts.isArrayLiteralExpression(list)) return null;
    const projects = [];
    for (const element of list.elements) {
      const project = unwrap(element);
      if (!ts.isObjectLiteralExpression(project)) return null;
      const fields = {};
      for (const item of project.properties) {
        if (ts.isShorthandPropertyAssignment(item)) { fields[item.name.text] = item.name; continue; }
        if (!ts.isPropertyAssignment(item) || !(ts.isIdentifier(item.name) || ts.isStringLiteral(item.name))) return null;
        fields[item.name.text] = item.initializer;
      }
      const filtered = topFiltered || [...FILTER_KEYS].some(key => key in fields);
      const name = fields.name === undefined ? '' : ts.isStringLiteralLike(unwrap(fields.name)) ? unwrap(fields.name).text : null;
      const dir = fields.testDir === undefined ? root : literalDir(fields.testDir) === null ? null : path.resolve(path.dirname(file), literalDir(fields.testDir));
      const options = !use ? null : fields.use === undefined ? use : useOptions(m, file, fields.use, use);
      if (dir === null) return null;
      projects.push({ name, testDir: dir, browserName: options?.browserName, isMobile: options?.isMobile, unknown: filtered || name === null || !options });
    }
    return projects;
  }
  function loadConfigs() {
    if (parsedConfigs === undefined) {
      parsedConfigs = [];
      const files = configFiles();
      for (const config of files ?? [null]) {
        const projects = parseConfig(config);
        if (!projects) { parsedConfigs = null; break; }
        parsedConfigs.push(projects);
      }
    }
    return parsedConfigs;
  }
  function projectsFor(file) {
    if (failures.length || !closedWorld || !/\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file)) return null;
    if (!loadConfigs()) return null;
    const inside = (dir, target) => target.startsWith(dir === path.sep ? dir : dir + path.sep);
    const runs = parsedConfigs.map(projects => projects.filter(project => inside(project.testDir, file)))
      .filter(projects => projects.length);
    if (runs.some(projects => projects.some(project => project.unknown))) return null;
    return runs.length ? runs.map(projects => projects.map(({ name, browserName, isMobile }) => ({ name, browserName, isMobile }))) : null;
  }
  // (f) A file that no parsed Playwright config's (project) testDir
  // contains, whose framework membership is complete and names neither
  // Playwright nor Cypress, and that no Playwright or Cypress file reaches
  // through relative imports: not an E2E file of this project (a unit test or
  // a script). Every config must parse to a literal testDir and at least one
  // must exist; anything unknown answers false.
  function outsideE2EScope(file) {
    if (failures.length || !closedWorld || !records.has(file)) return false;
    if (!loadConfigs()?.length) return false;
    const inside = (dir, target) => target.startsWith(dir === path.sep ? dir : dir + path.sep);
    const queue = [file], seen = new Set();
    while (queue.length) {
      const item = queue.shift();
      if (seen.has(item)) continue;
      seen.add(item);
      if (seen.size > 32) return false;
      if (parsedConfigs.some(projects => projects.some(project => inside(project.testDir, item)))) return false;
      const membership = framework(item);
      if (!membership.complete || membership.frameworks.length) return false;
      const importers = importersOf(item);
      if (!importers) return false;
      queue.push(...importers.map(entry => entry.file));
    }
    return true;
  }
  // The initializer of an exported never-written const named `name`, as
  // { file, node, model }, through `export const` or a local export list.
  function exportedConst(file, name) {
    const m = model(file);
    if (!m) return null;
    const found = [];
    const local = identifier => {
      const symbol = m.checker.getSymbolAtLocation(identifier);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer || !ts.isIdentifier(declaration.name) ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(m.source, m.checker, symbol, { properties: true })) return null;
      return { file, node: declaration.initializer, model: m };
    };
    for (const statement of m.source.statements) {
      if (ts.isVariableStatement(statement) && statement.modifiers?.some(item => item.kind === ts.SyntaxKind.ExportKeyword)) {
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name) found.push(local(declaration.name));
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && !statement.moduleSpecifier && statement.exportClause &&
          ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          if (element.isTypeOnly || element.name.text !== name) continue;
          const symbol = m.checker.getExportSpecifierLocalTargetSymbol(element);
          const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
          found.push(declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) ? local(declaration.name) : null);
        }
      }
    }
    return found.length === 1 ? found[0] : null;
  }
  // Follow one explicit binding at a time. Cache the final answer for the
  // entire path, never a caller-dependent depth failure. A repeated pair
  // is a cycle; a derived export is not a forwarding edge.
  function exportedFunction(file, name) {
    const path = new Set();
    let result = null;
    for (;;) {
      const key = file + '\0' + name;
      if (path.has(key)) break;
      if (exportedFunctions.has(key)) {
        result = exportedFunctions.get(key);
        break;
      }
      path.add(key);
      const edge = functionExportEdge(file, name);
      if (!edge || edge.fn) {
        result = edge;
        break;
      }
      file = edge.file;
      name = edge.name;
    }
    for (const key of path) exportedFunctions.set(key, result);
    return result;
  }
  function functionExportEdge(file, name) {
    const m = model(file);
    if (!m) return null;
    const exported = node => node.modifiers?.some(item => item.kind === ts.SyntaxKind.ExportKeyword) &&
      !node.modifiers.some(item => item.kind === ts.SyntaxKind.DefaultKeyword);
    const local = identifier => {
      const symbol = m.checker.getSymbolAtLocation(identifier);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || isWritten(m.source, m.checker, symbol)) return null;
      if (ts.isFunctionDeclaration(declaration) && declaration.body && !declaration.asteriskToken) return declaration;
      const initial = ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const && declaration.initializer && unwrap(declaration.initializer);
      return initial && (ts.isArrowFunction(initial) || ts.isFunctionExpression(initial)) && !initial.asteriskToken ? initial : null;
    };
    const forward = (statement, original) => {
      if (!ts.isStringLiteral(statement.moduleSpecifier) || statement.attributes ||
          official(file, statement.moduleSpecifier.text)) return null;
      const resolved = resolveModule(file, statement.moduleSpecifier.text);
      return resolved.file ? { file: resolved.file, name: original } : null;
    };
    const found = [];
    for (const statement of m.source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name && exported(statement)) found.push(() => local(statement.name));
      else if (ts.isVariableStatement(statement) && exported(statement)) {
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name) found.push(() => local(declaration.name));
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          if (element.isTypeOnly || element.name.text !== name) continue;
          const original = (element.propertyName || element.name).text;
          if (statement.moduleSpecifier) found.push(() => forward(statement, original));
          else found.push(() => {
            const symbol = m.checker.getExportSpecifierLocalTargetSymbol(element);
            const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
            if (declaration && ts.isImportSpecifier(declaration)) {
              const clause = declaration.parent.parent;
              if (declaration.isTypeOnly || clause.isTypeOnly || !ts.isImportDeclaration(clause.parent) ||
                  isWritten(m.source, m.checker, symbol, { properties: true })) return null;
              return forward(clause.parent, (declaration.propertyName ?? declaration.name).text);
            }
            const binding = declaration && (ts.isFunctionDeclaration(declaration) ? declaration.name : ts.isVariableDeclaration(declaration) ? declaration.name : null);
            return binding && ts.isIdentifier(binding) ? local(binding) : null;
          });
        }
      }
    }
    if (found.length !== 1) return null;
    const result = found[0]();
    return result && ts.isFunctionLike(result) ? { file, fn: result, model: m } : result;
  }
  // Built-in fixtures whose value kind the receiver model tracks. Every other
  // built-in or custom name has no proven kind unless an extension proves it.
  const BUILT_IN_FIXTURES = new Map([['page', 'page'], ['context', 'context'], ['request', 'request'], ['browser', 'browser'], ['playwright', 'playwright']]);
  // What a fixture name holds for a test built by extend: a kind only when
  // every `use(...)` of its definition passes a value of that one proven kind:
  // a destructured base fixture (down to Playwright's own built-in), a const
  // alias of one, or `await <context>.newPage()` on a proven BrowserContext.
  // Any other value, including a fixture object or a helper result, is null.
  const fixtureMemo = new WeakMap(), propertyWrites = new Map(), pageObjectKinds = new Map();
  function workerFieldType(instance, field) {
    const info = instance.pageObject;
    const summary = summaries.member(info, field);
    const source = summary?.chain;
    if (!source?.root || source.instance ||
        instance.args[source.root.parameter] !== 'page') return null;
    let expected = 'Page';
    for (const step of source.steps) {
      if (step === 'frameLocator' || !(LOCATORS.has(step) || expected === 'Locator' && REFINEMENTS.has(step))) return null;
      expected = 'Locator';
    }
    const property = info.node.members.find(item => (ts.isPropertyDeclaration(item) ||
      ts.isGetAccessorDeclaration(item)) && memberKey(item.name) === field);
    if (!property || property.questionToken ||
        ts.isPropertyDeclaration(property) && !property.modifiers?.some(m => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
        !property.type || !ts.isTypeReferenceNode(property.type) || property.type.typeArguments ||
        !ts.isIdentifier(property.type.typeName)) return null;
    const definitions = info.m.checker.getSymbolAtLocation(property.type.typeName)?.declarations;
    const spec = definitions?.length === 1 && definitions[0];
    if (!spec || !ts.isImportSpecifier(spec) || (spec.propertyName || spec.name).text !== expected) return null;
    const statement = spec.parent.parent.parent;
    return ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) &&
      PLAYWRIGHT_TEST_MODULES.has(statement.moduleSpecifier.text) &&
      official(info.file, statement.moduleSpecifier.text) ? expected : null;
  }
  // A second fixture may configure the browser through evaluate(). The
  // callback executes in the page, and the discarded result cannot hand
  // a worker reference to use(). Require the same pinned Page field proof
  // as at the candidate and reject every other read of this binding.
  function setupEvaluations(file, fn, element, worker) {
    if (!worker || worker.file !== file || !ts.isArrowFunction(fn) || !ts.isBlock(fn.body) ||
        fn.parameters.some(p => p.initializer || p.dotDotDotToken) ||
        element.initializer || !ts.isIdentifier(element.name)) return false;
    const m = model(file), symbol = m.checker.getSymbolAtLocation(element.name);
    if (!symbol || symbol.declarations?.length !== 1 || written(m, symbol)) return false;
    let safe = true, seen = false;
    walk(fn, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === element.name) return;
      if (ref.text === 'arguments' || ref.text === 'eval' ||
          ts.isShorthandPropertyAssignment(ref.parent) &&
          m.checker.getShorthandAssignmentValueSymbol(ref.parent) === symbol) safe = false;
      if (m.checker.getSymbolAtLocation(ref) !== symbol) return;
      seen = true;
      const field = ref.parent, method = field.parent, call = method.parent;
      if (!ts.isPropertyAccessExpression(field) || field.expression !== ref || field.questionDotToken ||
          workerFieldType(worker.instance, field.name.text) !== 'Page' ||
          !ts.isPropertyAccessExpression(method) || method.expression !== field || method.questionDotToken ||
          method.name.text !== 'evaluate' || !ts.isCallExpression(call) || call.expression !== method ||
          call.questionDotToken || ![1, 2].includes(call.arguments.length) ||
          !ts.isArrowFunction(call.arguments[0]) || call.arguments.some(ts.isSpreadElement) ||
          !ts.isAwaitExpression(call.parent) || !ts.isExpressionStatement(call.parent.parent) ||
          call.parent.parent.parent !== fn.body) safe = false;
    });
    return seen && safe;
  }
  // Whether another fixture of the chain consumes `name`: it could mutate
  // the shared page object before the test reads it.
  function dependents(chain, name, worker = null) {
    return chain.some(({ file, object }) => object.properties.some(item => {
      let fn = ts.isMethodDeclaration(item) ? item : ts.isPropertyAssignment(item) ? unwrap(item.initializer) : null;
      if (fn && ts.isArrayLiteralExpression(fn)) fn = fn.elements.length ? unwrap(fn.elements[0]) : null;
      if (!fn || !ts.isFunctionLike(fn)) return false;
      const pattern = fn.parameters[0]?.name;
      if (!pattern) return false;
      if (!ts.isObjectBindingPattern(pattern)) return true;
      return pattern.elements.some(element => element.dotDotDotToken || !element.propertyName && !ts.isIdentifier(element.name) ||
        element.propertyName && memberKey(element.propertyName) === '\0computed' ||
        (element.propertyName || element.name).text === name && !setupEvaluations(file, fn, element, worker));
    }));
  }
  const memberKey = key => ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : '\0computed';
  // A suite hook can receive a Page directly from a worker. Check
  // the whole producer chain separately from the runtime fixture memo.
  // This supports a review hint only: another spec may share the worker.
  function workerHandoffs(chain, names) {
    const seen = new Set();
    for (const { file, object } of chain) {
      const m = model(file);
      for (const entry of object.properties) {
        if (!ts.isPropertyAssignment(entry)) return false;
        const name = memberKey(entry.name), value = unwrap(entry.initializer);
        if (!ts.isArrayLiteralExpression(value) || value.elements.length !== 2) return false;
        const fn = unwrap(value.elements[0]);
        if (!ts.isArrowFunction(fn) || !ts.isBlock(fn.body) || fn.parameters.length < 2 ||
            !ts.isObjectBindingPattern(fn.parameters[0].name) || !ts.isIdentifier(fn.parameters[1].name) ||
            fn.parameters.some(p => p.initializer || p.dotDotDotToken)) return false;
        const use = m.checker.getSymbolAtLocation(fn.parameters[1].name);
        if (!use || written(m, use)) return false;
        const tracked = new Set();
        for (const param of fn.parameters[0].name.elements) {
          if (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer) return false;
          if (names.has(memberKey(param.propertyName || param.name))) tracked.add(m.checker.getSymbolAtLocation(param.name));
        }
        const producer = names.has(name);
        if (!producer && !tracked.size) continue;
        if (seen.has(name)) return false;
        seen.add(name);
        const options = unwrap(value.elements[1]);
        if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false;
        const config = options.properties[0];
        if (!ts.isPropertyAssignment(config) || memberKey(config.name) !== 'scope' ||
            !ts.isStringLiteral(config.initializer) || config.initializer.text !== 'worker') return false;
        const handoffs = fn.body.statements.flatMap(line => {
          if (!ts.isExpressionStatement(line) || !ts.isAwaitExpression(line.expression)) return [];
          const call = line.expression.expression;
          return ts.isCallExpression(call) && ts.isIdentifier(call.expression) &&
            m.checker.getSymbolAtLocation(call.expression) === use ? [call] : [];
        });
        const [call] = handoffs;
        if (handoffs.length !== 1 || call.questionDotToken || call.arguments.length !== 1) return false;
        const arg = call.arguments[0];
        if (producer) {
          if (!ts.isIdentifier(arg)) return false;
          const binding = m.checker.getSymbolAtLocation(arg);
          const decl = binding?.declarations?.length === 1 && binding.declarations[0];
          if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
              decl.parent.parent.parent !== fn.body || !decl.initializer || !ts.isAwaitExpression(decl.initializer) ||
              !ts.isCallExpression(decl.initializer.expression)) return false;
          tracked.add(binding);
        } else {
          const info = ts.isNewExpression(arg) && summaries.constructed(file, arg);
          if (!info || info.base || !info.constructor || !arg.arguments ||
              arg.arguments.some(ts.isSpreadElement)) return false;
          for (const [i, item] of arg.arguments.entries()) {
            if (ts.isIdentifier(item) && tracked.has(m.checker.getSymbolAtLocation(item)) &&
                info.parameterIndex.get(info.constructor.parameters[i]) !== i) return false;
          }
        }
        for (const binding of tracked) if (!binding || written(m, binding)) return false;
        let safe = true;
        walk(fn.body, ref => {
          if (!safe || !ts.isIdentifier(ref)) return;
          const parent = ref.parent;
          const binding = ts.isShorthandPropertyAssignment(parent) ?
            m.checker.getShorthandAssignmentValueSymbol(parent) : m.checker.getSymbolAtLocation(ref);
          if (ref.text === 'eval' || ref.text === 'arguments' || binding === use && ref !== call.expression) safe = false;
          if (!tracked.has(binding) || ref === arg || ref === binding.declarations[0].name) return;
          if (!producer && parent === arg && arg.arguments?.includes(ref)) return;
          if (!ts.isPropertyAccessExpression(parent) || parent.expression !== ref || parent.questionDotToken ||
              !['firstWindow', 'newPage', 'newContext', 'waitForSelector', 'waitForLoadState', 'evaluate', 'close'].includes(parent.name.text) ||
              !ts.isCallExpression(parent.parent) || parent.parent.expression !== parent || parent.parent.questionDotToken) safe = false;
        });
        if (!safe) return false;
      }
    }
    return [...names].every(name => seen.has(name));
  }
  function cachedPropertyWrites(m, symbol) {
    if (!propertyWrites.has(symbol)) propertyWrites.set(symbol, propertyWriteNames(m.source, m.checker, symbol));
    return propertyWrites.get(symbol);
  }
  // Plain property writes on a handed-down fixture (a patched page.goto,
  // say) are collected in `patched`; the caller decides whether they matter.
  // The exact own keys an expression's object has, or null: an object
  // literal with only plain keys (and spreads of such), a never-written
  // const or exported const bound to one, or
  // `Object.fromEntries(Object.entries(x).map(([k, v]) => [k, ...]))`, which
  // keeps the keys of x.
  function literalKeys(file, node, depth) {
    const m = model(file);
    if (!m || depth > 8) return null;
    node = unwrap(node);
    if (ts.isObjectLiteralExpression(node)) {
      const keys = new Set();
      for (const item of node.properties) {
        if (ts.isSpreadAssignment(item)) {
          const inner = literalKeys(file, item.expression, depth + 1);
          if (!inner) return null;
          inner.forEach(key => keys.add(key));
        } else if (item.name && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name) || ts.isNumericLiteral(item.name))) keys.add(item.name.text);
        else return null;
      }
      return keys;
    }
    if (ts.isIdentifier(node)) {
      const symbol = m.checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || written(m, symbol)) return null;
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const)
        return literalKeys(file, declaration.initializer, depth + 1);
      if (ts.isImportSpecifier(declaration) && !declaration.isTypeOnly) {
        const statement = declaration.parent.parent.parent;
        if (statement.importClause?.isTypeOnly || official(file, statement.moduleSpecifier.text)) return null;
        const resolved = resolveModule(file, statement.moduleSpecifier.text);
        if (resolved.error) return null;
        const exported = exportedNode(resolved.file, (declaration.propertyName || declaration.name).text, depth + 1);
        return exported?.node && !exported.official ? literalKeys(exported.file, exported.node, depth + 1) : null;
      }
      return null;
    }
    // Object.fromEntries(Object.entries(x).map(([k, v]) => [k, value]))
    const global = (expression, name) => {
      const access = member(expression), root = access && unwrap(access.object);
      return access?.name === name && ts.isIdentifier(root) && root.text === 'Object' && !m.checker.getSymbolAtLocation(root);
    };
    if (!ts.isCallExpression(node) || node.arguments.length !== 1 || !global(node.expression, 'fromEntries')) return null;
    const map = unwrap(node.arguments[0]), mapAccess = ts.isCallExpression(map) && map.arguments.length === 1 && member(map.expression);
    const entries = mapAccess?.name === 'map' && unwrap(mapAccess.object);
    if (!entries || !ts.isCallExpression(entries) || entries.arguments.length !== 1 || !global(entries.expression, 'entries')) return null;
    const mapper = unwrap(map.arguments[0]);
    if (!(ts.isArrowFunction(mapper) || ts.isFunctionExpression(mapper)) || ts.isBlock(mapper.body) || !mapper.parameters.length) return null;
    const pattern = mapper.parameters[0].name, pair = unwrap(mapper.body);
    const key = ts.isArrayBindingPattern(pattern) && pattern.elements[0] && ts.isBindingElement(pattern.elements[0]) &&
      !pattern.elements[0].dotDotDotToken && ts.isIdentifier(pattern.elements[0].name) ? pattern.elements[0].name : null;
    const first = ts.isArrayLiteralExpression(pair) && pair.elements.length === 2 && unwrap(pair.elements[0]);
    if (!key || !first || !ts.isIdentifier(first) || m.checker.getSymbolAtLocation(first) !== m.checker.getSymbolAtLocation(key) ||
        written(m, m.checker.getSymbolAtLocation(key))) return null;
    return literalKeys(file, entries.arguments[0], depth + 1);
  }
  // extendChain builds a new array for every query, so the per-chain memo
  // below never served a second query: each fixture read walked every
  // definition again. A proven chain is one sequence of extend objects, so a
  // whole proof is shared per (objects, fixture name) and checked against the
  // sequence before reuse. Each proof still starts from an empty memo: a
  // verdict cut by a self-reference depends on the fixture it started from.
  const fixtureRoots = new WeakMap(), officialRoots = new Map();
  function rootProof(chain, name) {
    const head = chain[0]?.object;
    let proofs = head ? fixtureRoots.get(head) : officialRoots;
    if (!proofs) fixtureRoots.set(head, proofs = new Map());
    const prior = proofs.get(name);
    if (prior && prior.chain.length === chain.length &&
        prior.chain.every((item, i) => item.object === chain[i].object && item.file === chain[i].file)) return prior;
    const patched = new Set(), names = new Set();
    const kind = fixtureKindFrom(chain, 0, name, 0, patched, names);
    const proof = { chain, kind, patched: [...patched], names: [...names] };
    proofs.set(name, proof);
    return proof;
  }
  function fixtureKindFrom(chain, index, name, depth, patched = new Set(), names = new Set()) {
    names.add(name);
    // One verdict per (chain position, name) within a chain: repeated use()
    // branches reuse it instead of re-walking the definitions.
    if (!fixtureMemo.has(chain)) fixtureMemo.set(chain, new Map());
    const memo = fixtureMemo.get(chain), key = `${index}\0${name}`;
    if (memo.has(key)) {
      const hit = memo.get(key);
      for (const item of hit.patched) patched.add(item);
      for (const item of hit.names) names.add(item);
      return hit.kind;
    }
    memo.set(key, { kind: null, patched: [], names: [name] }); // a recursive self-reference is unproven
    const own = new Set(), ownNames = new Set([name]);
    const kind = fixtureKindUncached(chain, index, name, depth, own, ownNames);
    memo.set(key, { kind, patched: [...own], names: [...ownNames] });
    for (const item of own) patched.add(item);
    for (const item of ownNames) names.add(item);
    return kind;
  }
  function fixtureKindUncached(chain, index, name, depth, patched, names, workerHint = false) {
    if (depth > 16) return null;
    for (let i = index; i < chain.length; i++) {
      const { file, object } = chain[i];
      if (object.properties.some(item => item.name && ts.isComputedPropertyName(item.name))) return null;
      // A spread may define any fixture name unless its keys are proven: a
      // spread that can supply this name leaves the fixture unproven.
      for (const item of object.properties) {
        if (!ts.isSpreadAssignment(item)) continue;
        const keys = literalKeys(file, item.expression, 0);
        if (!keys || keys.has(name)) return null;
      }
      const matches = object.properties.filter(item => item.name && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === name);
      if (!matches.length) continue;
      if (matches.length !== 1) return null;
      const m = model(file), entry = matches[0];
      let fn = ts.isMethodDeclaration(entry) ? entry : ts.isPropertyAssignment(entry) ? unwrap(entry.initializer) : null;
      // A fixture with options (worker scope, auto) may share its value
      // beyond one test, so only a plain definition hands out a page object.
      const plain = !(fn && ts.isArrayLiteralExpression(fn));
      // A shared object can support a declared-field hint only. Never
      // allow it through the normal test-scoped fixture proof or its memo.
      if (workerHint) {
        if (plain || fn.elements.length !== 2) return null;
        const options = unwrap(fn.elements[1]);
        if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return null;
        const entry = options.properties[0];
        if (!ts.isPropertyAssignment(entry) || memberKey(entry.name) !== 'scope' ||
            !ts.isStringLiteral(entry.initializer) || entry.initializer.text !== 'worker') return null;
      }
      if (fn && ts.isArrayLiteralExpression(fn)) fn = fn.elements.length ? unwrap(fn.elements[0]) : null;
      if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn)) || !fn.body ||
          fn.asteriskToken || fn.parameters.length < 2 || !ts.isIdentifier(fn.parameters[1].name)) return null;
      const fixtures = fn.parameters[0].name, use = m.checker.getSymbolAtLocation(fn.parameters[1].name);
      if (!ts.isObjectBindingPattern(fixtures) || !use || written(m, use)) return null;
      // A fixture sees overrides from its own extend object; only a fixture
      // that depends on its own name gets the base definition below it.
      const producerWritten = node => {
        node = unwrap(node);
        if (!ts.isIdentifier(node)) return false;
        const symbol = m.checker.getSymbolAtLocation(node);
        return !symbol || written(m, symbol);
      };
      const valueKind = (node, steps = 0) => {
        node = unwrap(node);
        if (steps > 8) return null;
        // `use(new C(<proven page>))`: a page object of a proven class. The
        // kind is one interned object per construction site and argument kinds.
        if (ts.isNewExpression(node) && (plain || workerHint) && steps === 0 && (workerHint || !dependents(chain, name))) {
          const info = summaries.constructed(file, node);
          if (!info) return null;
          const args = (node.arguments ?? []).map(argument => ts.isSpreadElement(argument) ? null : valueKind(argument, steps + 1));
          if (args.some(item => item && typeof item !== 'string')) return null;
          const key = `${file}\0${node.pos}\0${args.join(',')}`;
          if (!pageObjectKinds.has(key)) pageObjectKinds.set(key, Object.freeze({ pageObject: info, args: Object.freeze(args) }));
          return pageObjectKinds.get(key);
        }
        // The request factory belongs to the actual playwright fixture.
        // Reject all producer writes, including writes to nested members.
        if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'request' &&
            ts.isIdentifier(unwrap(node.expression))) {
          const owner = unwrap(node.expression), symbol = m.checker.getSymbolAtLocation(owner);
          if (!symbol || written(m, symbol)) return null;
          // The producer must be a direct fixture binding used only at
          // this site. An alias can replace newContext without writing it here.
          const binding = symbol.declarations?.length === 1 && symbol.declarations[0];
          if (!binding || !ts.isBindingElement(binding) || binding.parent !== fixtures ||
              !ts.isIdentifier(binding.name) || valueKind(owner, steps + 1) !== 'playwright') return null;
          let escaped = false;
          walk(fn.body, item => {
            if (!ts.isIdentifier(item) || item === owner || item.text !== owner.text) return;
            if (m.checker.getSymbolAtLocation(item) === symbol || ts.isShorthandPropertyAssignment(item.parent)) escaped = true;
          });
          return escaped ? null : 'request-factory';
        }
        if (ts.isAwaitExpression(node)) {
          const call = unwrap(node.expression);
          const access = ts.isCallExpression(call) && !call.questionDotToken && !call.expression.questionDotToken && member(call.expression);
          if (!access || call.arguments.some(ts.isSpreadElement)) return null;
          // A producer whose binding is written (`context.newPage = ...`)
          // is not Playwright's method, whatever its owner's kind.
          if (['newPage', 'newContext', 'firstWindow'].includes(access.name) && producerWritten(access.object)) return null;
          if (['newPage', 'newContext'].includes(access.name) && call.arguments.length <= 1) {
            const owner = valueKind(access.object, steps + 1);
            if (access.name === 'newPage') return owner === 'browser' || owner === 'context' && !call.arguments.length ? 'page' : null;
            return owner === 'browser' ? 'context' : owner === 'request-factory' ? 'request' : null;
          }
          // Electron: _electron.launch() opens an ElectronApplication whose
          // firstWindow() is a Page.
          if (access.name === 'firstWindow' && call.arguments.length <= 1) return valueKind(access.object, steps + 1) === 'electron-app' ? 'page' : null;
          if (access.name === 'launch' && call.arguments.length <= 1) {
            const launcher = expressionBinding(file, access.object);
            return launcher.complete && launcher.kind === 'playwright-electron' ? 'electron-app' :
              launcher.complete && launcher.kind === 'playwright-browser-type' ? 'browser' : null;
          }
          return null;
        }
        if (!ts.isIdentifier(node)) return null;
        const symbol = m.checker.getSymbolAtLocation(node);
        const binding = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
        if (!binding) return null;
        if (ts.isBindingElement(binding)) {
          if (binding.parent !== fixtures || binding.dotDotDotToken || binding.initializer ||
              binding.propertyName && !ts.isIdentifier(binding.propertyName) && !ts.isStringLiteral(binding.propertyName)) return null;
          if (written(m, symbol)) {
            const names = cachedPropertyWrites(m, symbol);
            if (!names) return null;
            for (const item of names) patched.add(item);
          }
          const base = (binding.propertyName || binding.name).text;
          return fixtureKindFrom(chain, base === name ? i + 1 : i, base, depth + 1, patched, names);
        }
        if (written(m, symbol)) return null;
        if (ts.isVariableDeclaration(binding) && ts.isIdentifier(binding.name) && binding.initializer &&
            binding.parent.flags & ts.NodeFlags.Const) {
          // Only a const declared in this fixture body, never an outer binding.
          for (let parent = binding.parent; parent; parent = parent.parent) if (parent === fn) return valueKind(binding.initializer, steps + 1);
        }
        return null;
      };
      let kind, calls = 0;
      walk(fn.body, item => {
        if (kind === null || !ts.isIdentifier(item) || m.checker.getSymbolAtLocation(item) !== use) return;
        const call = item.parent;
        if (!ts.isCallExpression(call) || call.expression !== item || call.arguments.length !== 1) { kind = null; return; }
        calls++;
        const value = valueKind(call.arguments[0]);
        if (!value || (kind && kind !== value)) kind = null;
        else kind = value;
      });
      return calls && kind ? kind : null;
    }
    return BUILT_IN_FIXTURES.get(name) ?? null;
  }
  return {
    binding(file, name, position) { return failures.length ? unknown(failures.join('; ')) : localBinding(file, name, position); },
    expression(file, node) {
      const selected = pinnedExpression(file, node);
      return selected ? expressionBinding(file, selected) : unknown('expression is not in pinned source');
    },
    cypressGlobal(file, node) {
      const selected = pinnedExpression(file, node);
      if (!selected) return unknown('Cypress global expression is not in pinned source');
      const identifier = unwrap(selected);
      return ts.isIdentifier(identifier) ? cypressGlobalPinned(file, identifier) : verdict('none');
    },
    // The proven kind of a fixture for a test registration: page, context or
    // request, or null when the extension chain does not prove one.
    // `patched` lists plain property writes on the handed-down value; a
    // patched member is not the Playwright method.
    workerPageHint(file, node, name) {
      const selected = !failures.length && pinnedExpression(file, node);
      const chain = selected && extendChain(file, selected);
      if (!chain) return null;
      const patched = new Set(), names = new Set([name]);
      const kind = fixtureKindUncached(chain, 0, name, 0, patched, names, true);
      return kind === 'page' && !patched.size && workerHandoffs(chain, names) ? [...names] : null;
    },
    workerMemberHint(file, node, name, field) {
      const selected = !failures.length && pinnedExpression(file, node);
      const chain = selected && extendChain(file, selected);
      if (!chain) return null;
      const patched = new Set(), names = new Set([name]);
      const instance = fixtureKindUncached(chain, 0, name, 0, patched, names, true);
      const info = instance?.pageObject;
      if (!info || patched.size) return null;
      const shared = dependents(chain, name);
      if (shared && dependents(chain, name, { file, instance })) return null;
      const type = workerFieldType(instance, field);
      return type ? { names: [...names], type, shared } : null;
    },
    captureContext(file, node, immediate = false) {
      const selected = !failures.length && pinnedExpression(file, node);
      return Boolean(selected && independentExtension(file, selected, [], true, true, immediate));
    },
    childPageContext(file, node) {
      const selected = !failures.length && pinnedExpression(file, node);
      return Boolean(selected && independentExtension(file, selected, [], true));
    },
    inheritsRequest(file, node, siblings = []) {
      const selected = !failures.length && pinnedExpression(file, node);
      return Boolean(selected && independentExtension(file, selected, siblings));
    },
    fixtureProof(file, node, name) {
      const selected = pinnedExpression(file, node);
      const chain = selected && failures.length === 0 ? extendChain(file, selected) : null;
      const proof = chain ? rootProof(chain, name) : null, kind = proof?.kind;
      // `names`: every fixture the proof read, so a caller can reject it when
      // test.use replaces any of them.
      if (kind && typeof kind === 'object') return { kind: 'page-object', instance: kind, patched: [...proof.patched], names: [...proof.names] };
      return kind ? { kind, patched: [...proof.patched], names: [...proof.names] } : null;
    },
    framework, validate,
    // Page-object and helper summaries (summaries.mjs): proven shapes only.
    constructed(file, node) { const selected = !failures.length && pinnedExpression(file, node); return selected ? summaries.constructed(file, selected) : null; },
    // The proven class info of a pinned class declaration, for `this` reads
    // inside its body.
    classOf(file, node) { const selected = !failures.length && pinnedExpression(file, node); return selected ? summaries.classOf(file, selected) : null; },
    member(info, name) { return info ? summaries.member(info, name) : null; },
    jsonClient(info, names) { return summaries.jsonClient(info, names); },
    requestView(info, uses, optionCount) { return summaries.requestView(info, uses, optionCount); },
    quietConstruction(info) { return summaries.quietConstruction(info); },
    dataMember(info, name) { return Boolean(info) && summaries.dataMember(info, name); },
    requestHelper(file, node) {
      const selected = !failures.length && pinnedExpression(file, node);
      return selected ? summaries.requestHelper(file, selected) : null;
    },
    queryRecord(file, node, awaited = false) {
      const selected = !failures.length && pinnedExpression(file, node);
      return selected ? summaries.queryRecord(file, selected, awaited) : null;
    },
    // A test-scoped, freshly constructed client with exclusive access to
    // the built-in request. A fixture type or an arbitrary factory cannot
    // supply the same evidence.
    requestRecord(file, root, name, instance, methods, field) {
      const selected = !failures.length && pinnedExpression(file, root);
      const chain = selected && extendChain(file, selected);
      if (chain?.length !== 1 || name === 'request' || instance.args[0] !== 'request') return false;
      const { file: origin, object } = chain[0], m = model(origin);
      const entry = object.properties[0];
      if (!m || object.properties.length !== 1 || !ts.isPropertyAssignment(entry) ||
          memberKey(entry.name) !== name || !ts.isArrowFunction(entry.initializer)) return false;
      const fn = entry.initializer, [param, use] = fn.parameters;
      if (fn.parameters.length !== 2 || !ts.isBlock(fn.body) || !ts.isObjectBindingPattern(param.name) ||
          param.name.elements.length !== 1 || !ts.isIdentifier(use.name) ||
          fn.parameters.some(p => p.dotDotDotToken || p.initializer)) return false;
      const binding = param.name.elements[0], last = fn.body.statements.at(-1);
      if (!last || !ts.isExpressionStatement(last) || !ts.isAwaitExpression(last.expression) ||
          !ts.isIdentifier(binding.name) || binding.initializer || binding.dotDotDotToken ||
          memberKey(binding.propertyName ?? binding.name) !== 'request') return false;
      const call = last.expression.expression;
      if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression) ||
          call.arguments.length !== 1 || !ts.isNewExpression(call.arguments[0])) return false;
      const creation = call.arguments[0], args = creation.arguments;
      if (!args?.length || !args.every(ts.isIdentifier) ||
          summaries.constructed(origin, creation) !== instance.pageObject) return false;
      const exclusive = (id, ref) => {
        const symbol = m.checker.getSymbolAtLocation(id);
        if (!symbol || symbol.declarations?.length !== 1 || m.checker.getSymbolAtLocation(ref) !== symbol) return false;
        let safe = true;
        walk(fn, item => {
          if (!ts.isIdentifier(item) || item === id || item === ref) return;
          if (['eval','arguments'].includes(item.text) || m.checker.getSymbolAtLocation(item) === symbol ||
              ts.isShorthandPropertyAssignment(item.parent) &&
              m.checker.getShorthandAssignmentValueSymbol(item.parent) === symbol) safe = false;
        });
        return safe;
      };
      if (!exclusive(binding.name, args[0]) || !exclusive(use.name, call.expression)) return false;
      let safe = true;
      walk(m.source, item => {
        if (['use', 'beforeEach', 'afterEach'].includes(member(item)?.name) ||
            ts.isElementAccessExpression(item) || ts.isIdentifier(item) && item.text === 'eval') safe = false;
      });
      return safe && summaries.requestRecord(instance.pageObject, methods, field);
    },
    dataReadChains(file, node) {
      const selected = !failures.length && pinnedExpression(file, node);
      return selected ? summaries.called(file, selected, true, true)?.chains : null;
    },
    called(file, node, awaited = false) {
      const selected = !failures.length && pinnedExpression(file, node);
      return selected ? summaries.called(file, selected, awaited) : null;
    },
    // Boolean state-read summaries: a helper call or page-object method whose
    // every return is `<chain>.isVisible()`-style read on its arguments.
    calledStateRead(file, node) { const selected = !failures.length && pinnedExpression(file, node); return selected ? summaries.calledStateRead(file, selected) : null; },
    memberStateRead(info, name) { return info && !failures.length ? summaries.memberStateRead(info, name) : null; },
    outOfScopeFramework(file) { return failures.length ? null : outOfScopeFramework(file); },
    outsideE2EScope(file) { return outsideE2EScope(file); },
    // False when a pinned path mapping shadows the official package name.
    officialSpecifier(file, specifier) { return official(file, specifier); },
    // The function a relative or mapped import names, as { file, fn, model },
    // or null. Only resolution through pinned sources; nothing is executed.
    importedConst(file, specifier, name) {
      if (failures.length || official(file, specifier)) return null;
      const resolved = resolveModule(file, specifier);
      return resolved.error ? null : exportedConst(resolved.file, name);
    },
    importedFunction(file, specifier, name) {
      if (failures.length || official(file, specifier)) return null;
      const resolved = resolveModule(file, specifier);
      return resolved.error ? null : exportedFunction(resolved.file, name);
    },
    // Ordered candidates are visible for differential resolver checks. No file
    // is opened or executable configuration evaluated by this operation.
    resolve(file, specifier) { return resolveModule(file, specifier); },
    // Positive witnesses only. Unlike importersOf this index cannot
    // establish that a helper has no other callers, even for a full scan.
    *namedImportSources(target, name) {
      if (failures.length || !records.has(target) || isExcluded(target)) return;
      for (const [file, record] of records) {
        if (file === target || isExcluded(file) || !record.bytes.includes(name)) continue;
        const m = model(file);
        if (!m) continue;
        for (const line of m.source.statements) {
          if (!ts.isImportDeclaration(line) || !ts.isStringLiteral(line.moduleSpecifier) ||
              !line.importClause || line.importClause.isTypeOnly) continue;
          const bindings = line.importClause.namedBindings;
          if (!bindings || !ts.isNamedImports(bindings) || !bindings.elements.some(item =>
              !item.isTypeOnly && (item.propertyName || item.name).text === name)) continue;
          const specifier = line.moduleSpecifier.text;
          if (official(file, specifier) || resolveModule(file, specifier).file !== target) continue;
          yield { file, bytes: Buffer.from(record.bytes) };
          break;
        }
      }
    },
    importersOf(target) { return importersOf(target); },
    // The one pinned `Cypress.Commands.add('<name>', fn)` registration of a
    // custom command, as { file, fn, model }, or null (none, several, an
    // overwrite of that name, a dynamic implementation, or any addAll() or
    // computed-name registration that could define it).
    cypressCommand(name) { return failures.length ? null : cypressCommand(name); },
    // Whether a pinned module this file imports only for its side effects
    // (`import './setup'`, transitively) calls `<x>.use(...)` with options
    // that may name `fixture`: test.use there applies to this file's tests.
    sideEffectUse(file, fixture) { return failures.length ? true : sideEffectUse(file, fixture, new Set()); },
    // Projects of every statically parsed Playwright config that runs `file`.
    projectsFor(file) { return projectsFor(file); },
  };
}
