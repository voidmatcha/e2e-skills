// SPDX-License-Identifier: Apache-2.0
// Source-only member and return summaries over pinned scope models. A summary
// states what a page-object member or a helper call returns as a function of
// the constructor or call arguments; it never assumes an argument's kind, so
// no closed world is needed. Anything not proven by shape returns null.
import { unwrap, walk, isWritten, ts } from './source.mjs';

export const REQUEST_METHODS = new Set(['get', 'post', 'put', 'patch', 'head', 'delete', 'fetch']);
export const LOCATORS = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByTestId',
  'getByPlaceholder', 'getByAltText', 'getByTitle', 'frameLocator']);
export const REFINEMENTS = new Set(['filter', 'first', 'last', 'nth', 'and', 'or']);
// One-shot boolean state reads of a Page or Locator.
export const STATE_READS = new Set(['isVisible', 'isEnabled', 'isChecked', 'isDisabled', 'isEditable', 'isHidden']);
// `[await] <base>.<state read>(...)`: the base expression, or null.
function stateReadBase(node) {
  node = unwrap(node);
  if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
  if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.some(ts.isSpreadElement)) return null;
  const callee = unwrap(node.expression);
  return ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && STATE_READS.has(callee.name.text)
    ? unwrap(callee.expression) : null;
}
// Text that could patch a class or its prototype from any pinned file.
const PROTOTYPE_PATCH = /\bprototype\b|\bdefineProperty\b|\bdefineProperties\b|\bsetPrototypeOf\b|__proto__|\bReflect\s*\.\s*set\b/;
const MAX_DEPTH = 16;

const hasModifier = (node, kind) => Boolean(node.modifiers?.some(item => item.kind === kind));
const decorated = node => Boolean(node.modifiers?.some(item => item.kind === ts.SyntaxKind.Decorator));
const isStatic = node => hasModifier(node, ts.SyntaxKind.StaticKeyword);
const isAsync = node => hasModifier(node, ts.SyntaxKind.AsyncKeyword);
const PARAMETER_PROPERTY = [ts.SyntaxKind.PublicKeyword, ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword,
  ts.SyntaxKind.ReadonlyKeyword];
function memberName(name) {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}
// `this.x` / `this.#x` / `this['x']`: the instance member name, or undefined
// when the access is not on `this`, or null for a dynamic key.
function thisMember(node) {
  node = unwrap(node);
  if (ts.isPropertyAccessExpression(node) && unwrap(node.expression).kind === ts.SyntaxKind.ThisKeyword) return node.name.text;
  if (ts.isElementAccessExpression(node) && unwrap(node.expression).kind === ts.SyntaxKind.ThisKeyword)
    return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
  return undefined;
}
// Every completion returns a value: the last statement returns, and no
// return in this body (outside nested functions and classes) is bare.
export function returnExpressions(fn) {
  if (!fn.body) return null;
  if (!ts.isBlock(fn.body)) return [fn.body];
  const last = fn.body.statements.at(-1);
  if (!last || !ts.isReturnStatement(last)) return null;
  const values = [];
  let bare = false;
  (function returns(item) {
    if (item !== fn.body && (ts.isFunctionLike(item) || ts.isClassLike(item))) return;
    if (ts.isReturnStatement(item)) { if (item.expression) values.push(item.expression); else bare = true; }
    ts.forEachChild(item, returns);
  })(fn.body);
  return bare ? null : values;
}

// A literal that holds no object reference beyond nested literals: strings,
// templates (a string whatever their substitutions), numbers, booleans,
// null, regular expressions, and array/object literals of those.
export function plainLiteral(node, depth = 0) {
  node = unwrap(node);
  if (depth > MAX_DEPTH) return false;
  switch (node.kind) {
    case ts.SyntaxKind.StringLiteral: case ts.SyntaxKind.NumericLiteral: case ts.SyntaxKind.BigIntLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral: case ts.SyntaxKind.TemplateExpression:
    case ts.SyntaxKind.RegularExpressionLiteral: case ts.SyntaxKind.TrueKeyword: case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
      return true;
  }
  if (ts.isPrefixUnaryExpression(node)) return ts.isNumericLiteral(unwrap(node.operand)) || node.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(item => !ts.isSpreadElement(item) && !ts.isOmittedExpression(item) && plainLiteral(item, depth + 1));
  if (ts.isObjectLiteralExpression(node)) return node.properties.every(item => ts.isPropertyAssignment(item) &&
    !ts.isComputedPropertyName(item.name) && plainLiteral(item.initializer, depth + 1));
  return false;
}

// Whether every use of `symbol` inside `body` only reads a member of it
// (`p.locator(...)`), or is one of the `allowed(node)` uses. Passing the
// value to a call, aliasing or storing it lets other code replace its
// methods before the summarized chain runs.
function onlyMemberUses(body, checker, symbol, allowed = () => false) {
  let only = true;
  walk(body, item => {
    if (!only || !ts.isIdentifier(item) || checker.getSymbolAtLocation(item) !== symbol) return;
    if (ts.isParameter(item.parent) && item.parent.name === item) return;
    let node = item;
    while (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent) || ts.isNonNullExpression(node.parent) ||
        ts.isSatisfiesExpression(node.parent) || ts.isTypeAssertionExpression(node.parent)) node = node.parent;
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return;
    if (!allowed(node)) only = false;
  });
  return only;
}
// A `this.x` read that hands the value elsewhere: a call or `new` argument
// (other than super(...)), an initializer, an assignment source, an array or
// object literal element or a spread.
function escapingThisRead(node, officialExpect = () => false) {
  let item = node;
  while (ts.isParenthesizedExpression(item.parent) || ts.isAsExpression(item.parent) || ts.isNonNullExpression(item.parent) ||
      ts.isSatisfiesExpression(item.parent)) item = item.parent;
  const parent = item.parent;
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(item))
    return !(ts.isCallExpression(parent) && (parent.expression.kind === ts.SyntaxKind.SuperKeyword || officialExpect(parent.expression)));
  if (ts.isVariableDeclaration(parent) && parent.initializer === item) return true;
  if (ts.isBinaryExpression(parent) && parent.right === item && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return true;
  return ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) ||
    ts.isPropertyAssignment(parent) && parent.initializer === item || ts.isShorthandPropertyAssignment(parent);
}

/** model(file) returns the pinned scope model; resolveModule(file, specifier)
 * resolves a pinned relative/alias import; texts() lists pinned source texts. */
export function createSummaries({ model, resolveModule, official, texts, expectExport }) {
  const classes = new Map(), exports = new Map(), functions = new Map(), patched = new Map();
  const active = new Set(), members = new Map();
  let patching = null;
  function guard(key, work) {
    if (active.has(key) || active.size >= 64) return null;
    active.add(key);
    try { return work(); } finally { active.delete(key); }
  }
  function single(m, node) {
    const symbol = m.checker.getSymbolAtLocation(node);
    return symbol?.declarations?.length === 1 ? { symbol, declaration: symbol.declarations[0] } : null;
  }
  function runtimeImport(declaration) {
    let statement = declaration;
    while (statement && !ts.isImportDeclaration(statement)) statement = statement.parent;
    if (!statement || statement.importClause?.isTypeOnly || declaration.isTypeOnly || !ts.isStringLiteral(statement.moduleSpecifier)) return null;
    return statement.moduleSpecifier.text;
  }
  // The declaration a module exports as `name`: direct, `export { x }`,
  // named re-exports and exactly one `export *` supplier. Ambiguity is null.
  function exported(file, name, depth = 0) {
    const key = `${file}\0${name}`;
    if (exports.has(key)) return exports.get(key);
    if (depth > MAX_DEPTH) return null;
    exports.set(key, null); // a cycle resolves to unproven
    const value = exportedUncached(file, name, depth);
    exports.set(key, value);
    return value;
  }
  function exportedUncached(file, name, depth) {
    const m = model(file);
    if (!m) return null;
    const found = [], stars = [];
    for (const statement of m.source.statements) {
      if (ts.isExportAssignment(statement)) {
        if (statement.isExportEquals) return null;
        if (name === 'default') found.push(() => ts.isIdentifier(unwrap(statement.expression)) ? local(file, unwrap(statement.expression)) : null);
      } else if (ts.isExportDeclaration(statement)) {
        if (statement.isTypeOnly) continue;
        if (!statement.exportClause) { if (statement.moduleSpecifier) stars.push(statement.moduleSpecifier.text); continue; }
        if (ts.isNamespaceExport(statement.exportClause)) { if (statement.exportClause.name.text === name) return null; continue; }
        for (const element of statement.exportClause.elements) {
          if (element.isTypeOnly || element.name.text !== name) continue;
          const original = (element.propertyName || element.name).text;
          if (statement.moduleSpecifier) found.push(() => {
            if (!ts.isStringLiteral(statement.moduleSpecifier) || official(file, statement.moduleSpecifier.text)) return null;
            const resolved = resolveModule(file, statement.moduleSpecifier.text);
            return resolved.error ? null : exported(resolved.file, original, depth + 1);
          });
          else found.push(() => {
            const symbol = m.checker.getExportSpecifierLocalTargetSymbol(element);
            return symbol?.declarations?.length === 1 ? declarationTarget(file, m, symbol, symbol.declarations[0], depth) : null;
          });
        }
      } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
        const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
        if ((ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) &&
            (isDefault ? name === 'default' : statement.name?.text === name)) {
          found.push(() => statement.name ? declarationTarget(file, m, m.checker.getSymbolAtLocation(statement.name), statement, depth) :
            null);
        } else if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
            found.push(() => declarationTarget(file, m, m.checker.getSymbolAtLocation(declaration.name), declaration, depth));
        }
      }
    }
    if (found.length > 1) return null;
    if (found.length === 1) return found[0]();
    if (name === 'default' || !stars.length) return null;
    const values = [];
    for (const specifier of stars) {
      if (official(file, specifier)) continue;
      const resolved = resolveModule(file, specifier);
      if (resolved.error) return null; // an unknown star could supply the name
      const value = exported(resolved.file, name, depth + 1);
      if (value) values.push(value);
      else if (exportsName(resolved.file, name)) return null;
      if (values.length > 1) return null;
    }
    return values[0] ?? null;
  }
  // Whether a module syntactically declares or re-exports `name` (a star
  // supplier whose binding is unproven must not be skipped as absent).
  function exportsName(file, name, depth = 0) {
    const m = model(file);
    if (!m || depth > MAX_DEPTH) return true;
    for (const statement of m.source.statements) {
      if (ts.isExportAssignment(statement)) { if (statement.isExportEquals || name === 'default') return true; continue; }
      if (ts.isExportDeclaration(statement)) {
        if (!statement.exportClause) {
          if (!statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) return true;
          const resolved = resolveModule(file, statement.moduleSpecifier.text);
          if (resolved.error || exportsName(resolved.file, name, depth + 1)) return true;
        } else if (ts.isNamespaceExport(statement.exportClause)) { if (statement.exportClause.name.text === name) return true; }
        else if (statement.exportClause.elements.some(element => element.name.text === name)) return true;
      } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
        if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword) && name === 'default') return true;
        if (statement.name?.text === name) return true;
        if (ts.isVariableStatement(statement)) return true; // destructuring could bind any name
      }
    }
    return false;
  }
  // A local binding that is a class, a function declaration, a const arrow
  // or function expression, or an import of one: { file, node }.
  function declarationTarget(file, m, symbol, declaration, depth) {
    if (!symbol) return null;
    if (ts.isImportSpecifier(declaration) || ts.isImportClause(declaration)) {
      const specifier = runtimeImport(declaration);
      if (specifier === null || official(file, specifier) || isWritten(m.source, m.checker, symbol, { properties: true })) return null;
      const resolved = resolveModule(file, specifier);
      if (resolved.error) return null;
      return exported(resolved.file, ts.isImportClause(declaration) ? 'default' : (declaration.propertyName || declaration.name).text, depth + 1);
    }
    // A class or function binding that is reassigned or has a property
    // written in its own module is not the declared one. Outside an ES
    // module a top-level declaration may be a global other files replace.
    if (!ts.isExternalModule(m.source) || isWritten(m.source, m.checker, symbol, { properties: true })) return null;
    if (ts.isClassDeclaration(declaration) && declaration.name && !hasModifier(declaration, ts.SyntaxKind.DeclareKeyword))
      return { file, node: declaration };
    if (ts.isFunctionDeclaration(declaration) && declaration.body && !hasModifier(declaration, ts.SyntaxKind.DeclareKeyword))
      return { file, node: declaration };
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer &&
        ts.isVariableDeclarationList(declaration.parent) && declaration.parent.flags & ts.NodeFlags.Const) {
      const value = declaration.initializer;
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return { file, node: value };
    }
    return null;
  }
  function local(file, identifier, depth = 0) {
    const m = model(file);
    const found = m && single(m, identifier);
    return found ? declarationTarget(file, m, found.symbol, found.declaration, depth) : null;
  }
  // Whether a pinned file could patch the class prototype by name.
  function prototypePatched(name) {
    if (patched.has(name)) return patched.get(name);
    const word = new RegExp(`(?:^|[^\\w$])${name.replace(/[$]/g, '\\$')}(?![\\w$])`);
    if (!patching) patching = texts().filter(text => PROTOTYPE_PATCH.test(text));
    const found = patching.some(text => word.test(text));
    patched.set(name, found);
    return found;
  }

  // ---- classes ----
  // One class of a proven chain: its members, constructor and writes.
  function classInfo(target) {
    if (classes.has(target.node)) return classes.get(target.node);
    classes.set(target.node, null); // recursive inheritance is unproven
    const info = guard(`class:${target.file}:${target.node.pos}`, () => classInfoUncached(target));
    classes.set(target.node, info);
    return info;
  }
  function classInfoUncached({ file, node }) {
    const m = model(file);
    if (!m || !node.name || decorated(node) || prototypePatched(node.name.text)) return null;
    // Bare `this` (returned, passed or spread) lets the instance escape.
    let escapes = false, dynamic = false;
    const writes = new Map(), escaped = new Set();
    // `expect(...)` / `expect.soft(...)` of the official package only reads
    // its subject.
    const officialExpect = callee => {
      callee = unwrap(callee);
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'soft') callee = unwrap(callee.expression);
      if (!ts.isIdentifier(callee)) return false;
      const found = single(m, callee), declaration = found?.declaration;
      if (!declaration || !ts.isImportSpecifier(declaration) || (declaration.propertyName || declaration.name).text !== 'expect' ||
          isWritten(m.source, m.checker, found.symbol, { properties: true })) return false;
      const specifier = runtimeImport(declaration);
      return Boolean(specifier && official(file, specifier));
    };
    const write = target => {
      const name = thisMember(target);
      if (name === null) dynamic = true;
      else if (name !== undefined) writes.set(name, (writes.get(name) || 0) + 1);
      else {
        target = unwrap(target);
        if (ts.isArrayLiteralExpression(target)) target.elements.forEach(item => write(ts.isSpreadElement(item) ? item.expression : item));
        else if (ts.isObjectLiteralExpression(target)) for (const entry of target.properties) {
          if (ts.isPropertyAssignment(entry)) write(entry.initializer);
          else if (ts.isSpreadAssignment(entry)) write(entry.expression);
        }
        else if ((ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
            unwrap(target.expression).kind === ts.SyntaxKind.SuperKeyword) dynamic = true;
        else if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
          // A write under a stored member (`this.page.locator = f`,
          // `delete this.x[k]`) changes what that member's chain reaches:
          // count it as a write of the member itself.
          let object = unwrap(target.expression);
          while (thisMember(object) === undefined && (ts.isPropertyAccessExpression(object) || ts.isElementAccessExpression(object)))
            object = unwrap(object.expression);
          if (thisMember(object) !== undefined) write(object);
        }
      }
    };
    walk(node, item => {
      if (item !== node && ts.isClassLike(item)) { dynamic = true; return; }
      if (decorated(item)) dynamic = true;
      if (item.kind === ts.SyntaxKind.ThisKeyword) {
        const parent = item.parent;
        if (!((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === item)) escapes = true;
        else if (escapingThisRead(parent, officialExpect)) {
          const name = thisMember(parent);
          if (typeof name === 'string') escaped.add(name); else dynamic = true;
        }
      }
      if (ts.isBinaryExpression(item) && item.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          item.operatorToken.kind <= ts.SyntaxKind.LastAssignment) write(item.left);
      if ((ts.isPrefixUnaryExpression(item) || ts.isPostfixUnaryExpression(item)) &&
          [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(item.operator)) write(item.operand);
      if (ts.isDeleteExpression(item)) write(item.expression);
      if ((ts.isForInStatement(item) || ts.isForOfStatement(item)) && !ts.isVariableDeclarationList(item.initializer)) write(item.initializer);
    });
    if (escapes || dynamic) return null;
    let base = null;
    const heritage = node.heritageClauses?.find(item => item.token === ts.SyntaxKind.ExtendsKeyword);
    if (heritage) {
      const expression = heritage.types.length === 1 && unwrap(heritage.types[0].expression);
      if (!expression || !ts.isIdentifier(expression)) return null; // mixins and computed bases
      const target = local(file, expression);
      if (!target || !ts.isClassDeclaration(target.node)) return null;
      base = classInfo(target);
      if (!base) return null; // an unproven base could define setters for any name
    }
    const constructors = node.members.filter(item => ts.isConstructorDeclaration(item));
    const constructor = constructors.find(item => item.body) ?? null;
    if (constructors.filter(item => item.body).length > 1) return null;
    const parameters = constructor ? constructor.parameters : [];
    if (parameters.some(item => !ts.isIdentifier(item.name))) return null;
    // Keyed by the parameter declaration: a parameter property has a
    // separate property symbol at its name, the variable symbol at uses.
    const parameterIndex = new Map();
    for (const [index, parameter] of parameters.entries()) {
      const symbol = PARAMETER_PROPERTY.some(kind => hasModifier(parameter, kind)) ?
        m.checker.getSymbolsOfParameterPropertyDeclaration(parameter, parameter.name.text)?.[0] : m.checker.getSymbolAtLocation(parameter.name);
      // The parameter may only be member-read, stored by `this.x = p` or
      // forwarded to super(...): passing it to other code could replace
      // its methods before a stored chain is built.
      const stored = node => ts.isBinaryExpression(node.parent) && node.parent.right === node &&
        node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && typeof thisMember(node.parent.left) === 'string' ||
        ts.isCallExpression(node.parent) && node.parent.expression.kind === ts.SyntaxKind.SuperKeyword;
      if (symbol && !parameter.dotDotDotToken && !parameter.initializer && !parameter.questionToken &&
          !isWritten(m.source, m.checker, symbol, { properties: true }) &&
          (!constructor || onlyMemberUses(constructor.body, m.checker, symbol, stored))) parameterIndex.set(parameter, index);
    }
    // A constructor that returns an object replaces the instance.
    let replaced = false;
    if (constructor) (function returns(item) {
      if (item !== constructor.body && (ts.isFunctionLike(item) || ts.isClassLike(item))) return;
      if (ts.isReturnStatement(item) && item.expression) replaced = true;
      ts.forEachChild(item, returns);
    })(constructor.body);
    if (replaced) return null;
    // Map this constructor's parameters onto the base constructor's: an
    // explicit super(...) must be the first statement, the only super call,
    // and pass unwritten parameters (no spread) at the proven indices.
    let baseArguments = null;
    if (base) {
      if (!constructor) baseArguments = 'forward';
      else {
        let superCalls = 0;
        walk(constructor.body, item => { if (ts.isCallExpression(item) && item.expression.kind === ts.SyntaxKind.SuperKeyword) superCalls++; });
        const first = constructor.body.statements[0];
        const call = first && ts.isExpressionStatement(first) && unwrap(first.expression);
        if (superCalls !== 1 || !call || !ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.SuperKeyword) return null;
        baseArguments = [];
        for (const argument of call.arguments) {
          if (ts.isSpreadElement(argument)) break;
          const found = ts.isIdentifier(unwrap(argument)) ? single(m, unwrap(argument)) : null;
          baseArguments.push(found && parameterIndex.has(found.declaration) ? parameterIndex.get(found.declaration) : null);
        }
      }
    }
    // Own instance members by name: each a list of declarations.
    const own = new Map();
    const add = (name, entry) => { if (name === null) return false; if (!own.has(name)) own.set(name, []); own.get(name).push(entry); return true; };
    for (const [index, parameter] of parameters.entries()) {
      if (PARAMETER_PROPERTY.some(kind => hasModifier(parameter, kind)) && !add(parameter.name.text, { kind: 'parameter', index, parameter })) return null;
    }
    let order = 0;
    for (const item of node.members) {
      if (ts.isConstructorDeclaration(item) || ts.isSemicolonClassElement(item) || ts.isIndexSignatureDeclaration(item)) continue;
      if (ts.isClassStaticBlockDeclaration(item)) continue;
      if (isStatic(item)) continue;
      const name = memberName(item.name);
      if (name === null) return null; // computed member names
      if (ts.isPropertyDeclaration(item)) {
        if (hasModifier(item, ts.SyntaxKind.DeclareKeyword) && !item.initializer) continue;
        if (!add(name, { kind: 'field', node: item, order: order++ })) return null;
      } else if (ts.isGetAccessorDeclaration(item) || ts.isSetAccessorDeclaration(item)) {
        if (!add(name, { kind: ts.isGetAccessorDeclaration(item) ? 'getter' : 'setter', node: item })) return null;
      } else if (ts.isMethodDeclaration(item)) {
        if (!item.body) continue; // overload signature
        if (!add(name, { kind: 'method', node: item })) return null;
      } else return null;
    }
    // Top-level `this.x = value;` statements of the constructor body.
    const assigned = new Map();
    if (constructor) for (const [index, statement] of constructor.body.statements.entries()) {
      const expression = ts.isExpressionStatement(statement) && unwrap(statement.expression);
      if (!expression || !ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      const name = thisMember(expression.left);
      if (typeof name === 'string') assigned.set(name, assigned.has(name) ? null : { index, value: expression.right });
    }
    // A constructor or field initializer that calls a `this` member can run
    // instance code (a subclass override, too) before the fields are set.
    let selfCalls = false;
    const calls = item => walk(item, call => {
      if (ts.isCallExpression(call) && typeof thisMember(call.expression) === 'string') selfCalls = true;
    });
    if (constructor) calls(constructor.body);
    for (const entries of own.values()) for (const entry of entries) if (entry.kind === 'field' && entry.node.initializer) calls(entry.node.initializer);
    return { file, m, node, base, baseArguments, parameterIndex, constructor, own, assigned, writes, escaped, selfCalls };
  }
  // Classes from the instantiated class up to the root base.
  function lineage(info) {
    const list = [];
    for (let item = info; item; item = item.base) { list.push(item); if (list.length > MAX_DEPTH) return null; }
    return list;
  }
  // The total number of `this.name` writes across the lineage.
  function writesOf(list, name) { return list.reduce((total, item) => total + (item.writes.get(name) || 0), 0); }
  // Map a class's constructor parameter index up to the instantiated
  // class's parameter index, or null when it is not forwarded.
  function forward(list, level, index) {
    for (let i = level; i > 0; i--) {
      const derived = list[i - 1];
      if (derived.baseArguments === 'forward') continue;
      index = derived.baseArguments?.[index];
      if (index === null || index === undefined) return null;
    }
    return index;
  }
  // The member `name` resolved over the lineage of `top`: exactly one class
  // declares it, in one accepted shape, and no other write reaches it.
  function memberEntry(list, name, escapes = false) {
    if (!escapes && list.some(info => info.escaped.has(name))) return null; // handed to other code
    let owner = null;
    for (const [level, info] of list.entries()) {
      if (info.own.has(name) || info.assigned.has(name)) {
        if (owner) return null; // redeclared or overridden in the lineage
        owner = { level, info };
      }
    }
    if (!owner) return null;
    const { info } = owner, entries = info.own.get(name) ?? [], assignment = info.assigned.get(name);
    const writes = writesOf(list, name);
    if (assignment === null) return null;
    if (assignment) {
      // `name: T;` plus one constructor assignment, or the assignment alone.
      if (writes !== 1 || entries.some(item => item.kind !== 'field' || item.node.initializer) || entries.length > 1) return null;
      return { ...owner, kind: 'assigned', assignment };
    }
    if (entries.length !== 1 || writes !== 0) return null;
    return { ...owner, ...entries[0] };
  }
  // A chain value inside class `info` of the lineage, as a summary over the
  // instantiated class's constructor parameters: { root, steps } or
  // { instance, args }. `context` bounds which `this` members are ready.
  function chain(list, level, expression, context, depth) {
    if (depth > MAX_DEPTH) return null;
    const info = list[level], m = info.m;
    expression = unwrap(expression);
    if (ts.isIdentifier(expression)) {
      if (context.kind !== 'constructor') return null;
      const found = single(m, expression);
      if (!found || !info.parameterIndex.has(found.declaration)) return null;
      const index = forward(list, level, info.parameterIndex.get(found.declaration));
      return index === null ? null : { root: { parameter: index }, steps: [], quiet: true };
    }
    const name = thisMember(expression);
    if (typeof name === 'string') {
      const entry = memberEntry(list, name);
      if (!entry) return null;
      // Ordering: a field initializer runs before the constructor body; a
      // constructor statement runs after base constructors and parameter
      // properties, and after the statements before it.
      if (entry.level === level && context.kind === 'field' &&
          !(entry.kind === 'parameter' || entry.kind === 'field' && entry.order < context.order)) return null;
      if (entry.level === level && context.kind === 'constructor' && entry.kind === 'assigned' && entry.assignment.index >= context.index) return null;
      if (entry.level === level && context.kind === 'constructor' && entry.kind === 'field') {
        // a field initializer runs before the body; fine
      }
      const value = valueOf(list, entry, depth + 1);
      // Reading a stored value runs no code; a getter runs its own chain.
      return value && value.kind === 'value' ? { ...value.chain, quiet: entry.kind !== 'getter' || value.chain.quiet } : null;
    }
    if (ts.isCallExpression(expression) && !expression.questionDotToken) {
      const callee = unwrap(expression.expression);
      if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return null;
      const step = callee.name.text;
      if (!LOCATORS.has(step) && !REFINEMENTS.has(step)) return null;
      const base = chain(list, level, callee.expression, context, depth + 1);
      return base?.root ? { root: base.root, steps: [...base.steps, step],
        quiet: base.quiet && expression.arguments.every(item => quietArgument(list, level, item, 0)) } : null;
    }
    if (ts.isNewExpression(expression) && ts.isIdentifier(unwrap(expression.expression)) && context.kind !== 'method') {
      const target = local(info.file, unwrap(expression.expression));
      const nested = target && ts.isClassDeclaration(target.node) && classInfo(target);
      if (!nested) return null;
      const args = [];
      let quiet = pureConstruction(nested);
      for (const argument of expression.arguments ?? []) {
        if (ts.isSpreadElement(argument)) { quiet = false; break; }
        const value = chain(list, level, argument, context, depth + 1);
        args.push(value?.root ? value : null);
        quiet &&= value ? Boolean(value.quiet) : quietArgument(list, level, argument, 0);
      }
      return { instance: nested, args, quiet };
    }
    return null;
  }
  // { kind: 'value', chain } for a field or getter, { kind: 'call', chains }
  // for a synchronous method whose every completion returns a chain.
  function valueOf(list, entry, depth) {
    return guard(`member:${entry.info.file}:${entry.info.node.pos}:${entry.kind}:${entry.node?.pos ?? entry.index ?? entry.assignment?.index}`, () => {
      const { level } = entry;
      if (entry.kind === 'parameter') {
        const index = forward(list, level, entry.index);
        if (index === null || !entry.info.parameterIndex.has(entry.parameter)) return null;
        return { kind: 'value', chain: { root: { parameter: index }, steps: [], quiet: true } };
      }
      if (entry.kind === 'assigned') {
        const value = chain(list, level, entry.assignment.value, { kind: 'constructor', index: entry.assignment.index }, depth);
        return value ? { kind: 'value', chain: value } : null;
      }
      if (entry.kind === 'field') {
        const initializer = entry.node.initializer && unwrap(entry.node.initializer);
        if (!initializer) return null;
        if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) return method(list, level, initializer, depth);
        const value = chain(list, level, initializer, { kind: 'field', order: entry.order }, depth);
        return value ? { kind: 'value', chain: value } : null;
      }
      if (entry.kind === 'getter') {
        const statements = entry.node.body?.statements ?? [];
        if (statements.length !== 1 || !ts.isReturnStatement(statements[0]) || !statements[0].expression) return null;
        const value = chain(list, level, statements[0].expression, { kind: 'method' }, depth);
        return value?.root ? { kind: 'value', chain: value, quietRead: Boolean(value.quiet) } : null;
      }
      if (entry.kind === 'method') return method(list, level, entry.node, depth);
      return null;
    });
  }
  // An argument whose evaluation runs no code: literals, binding reads,
  // plain object/array literals of those, and stored `this` members.
  function quietArgument(list, level, node, depth) {
    node = unwrap(node);
    if (depth > MAX_DEPTH) return false;
    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral: case ts.SyntaxKind.NumericLiteral: case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.RegularExpressionLiteral: case ts.SyntaxKind.TrueKeyword: case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.NullKeyword: case ts.SyntaxKind.Identifier:
        return true;
    }
    if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => quietArgument(list, level, span.expression, depth + 1));
    if (ts.isPrefixUnaryExpression(node) && [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.ExclamationToken].includes(node.operator))
      return ts.isNumericLiteral(node.operand) || node.operator === ts.SyntaxKind.ExclamationToken && quietArgument(list, level, node.operand, depth + 1);
    if (ts.isArrayLiteralExpression(node)) return node.elements.every(item => !ts.isSpreadElement(item) && quietArgument(list, level, item, depth + 1));
    if (ts.isObjectLiteralExpression(node)) return node.properties.every(item =>
      ts.isPropertyAssignment(item) && !ts.isComputedPropertyName(item.name) ? quietArgument(list, level, item.initializer, depth + 1) :
        ts.isShorthandPropertyAssignment(item) && !item.objectAssignmentInitializer);
    const name = thisMember(node);
    if (typeof name === 'string') {
      const entry = memberEntry(list, name);
      return Boolean(entry && ['parameter', 'field', 'assigned'].includes(entry.kind));
    }
    return false;
  }
  // Constructing an instance runs no assertion or other user effect: each
  // class of the lineage has only parameter properties, quiet field
  // initializers (chains, quiet literals, functions) and a constructor of a
  // leading super(...) plus top-level `this.x = <quiet value>;` statements.
  const pure = new Map();
  function pureConstruction(info) {
    if (pure.has(info)) return pure.get(info);
    pure.set(info, false);
    const list = lineage(info);
    let value = Boolean(list);
    for (const [level, item] of (list ?? []).entries()) {
      if (!value) break;
      for (const entries of item.own.values()) for (const entry of entries) {
        if (entry.kind !== 'field' || !entry.node.initializer) continue;
        const initializer = unwrap(entry.node.initializer);
        if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) continue;
        if (quietArgument(list, level, initializer, 0)) continue;
        const result = chain(list, level, initializer, { kind: 'field', order: entry.order }, 0);
        if (!result?.quiet) value = false;
      }
      const statements = item.constructor?.body.statements ?? [];
      for (const [index, statement] of statements.entries()) {
        const expression = ts.isExpressionStatement(statement) && unwrap(statement.expression);
        if (!expression) { value = false; break; }
        if (index === 0 && ts.isCallExpression(expression) && expression.expression.kind === ts.SyntaxKind.SuperKeyword) {
          if (!expression.arguments.every(argument => !ts.isSpreadElement(argument) && quietArgument(list, level, argument, 0))) value = false;
          continue;
        }
        if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
            typeof thisMember(expression.left) !== 'string') { value = false; break; }
        if (quietArgument(list, level, expression.right, 0)) continue;
        const result = chain(list, level, expression.right, { kind: 'constructor', index }, 0);
        if (!result?.quiet) { value = false; break; }
      }
    }
    pure.set(info, value);
    return value;
  }
  function method(list, level, fn, depth) {
    if (fn.asteriskToken || isAsync(fn)) return null; // a Promise is not a Locator (v1)
    const values = returnExpressions(fn);
    if (!values?.length) return null;
    const chains = [];
    for (const value of values) {
      const result = chain(list, level, value, { kind: 'method' }, depth);
      if (!result?.root) return null;
      chains.push(result);
    }
    return { kind: 'call', chains };
  }
  // Resolve the class a `new C(...)` (in a pinned scope model) constructs.
  function constructed(file, node) {
    const m = model(file);
    if (!m || !ts.isNewExpression(node)) return null;
    const callee = unwrap(node.expression);
    if (!ts.isIdentifier(callee)) return null;
    const target = local(file, callee);
    return target && ts.isClassDeclaration(target.node) ? classInfo(target) : null;
  }
  // The summary of member `name` on an instance of `info`.
  function member(info, name) {
    if (!members.has(info)) members.set(info, new Map());
    const cache = members.get(info);
    if (cache.has(name)) return cache.get(name);
    const list = lineage(info);
    const entry = list && memberEntry(list, name);
    const value = entry && entry.kind !== 'setter' ? valueOf(list, entry, 0) : null;
    cache.set(name, value);
    return value;
  }

  // ---- functions ----
  // A type annotation is an additional constraint. The caller's actual
  // argument must independently resolve to a runtime receiver.
  function officialQueryParameter(file, m, type) {
    if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) || type.typeArguments) return false;
    const spec = single(m, type.typeName)?.declaration;
    if (!spec || !ts.isImportSpecifier(spec) || !['Page', 'Locator'].includes((spec.propertyName || spec.name).text)) return false;
    const statement = spec.parent.parent.parent;
    return ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === '@playwright/test' && official(file, statement.moduleSpecifier.text);
  }
  function inlineQueryType(file, type) {
    return type && ts.isImportTypeNode(type) && !type.isTypeOf && !type.typeArguments && !type.attributes &&
      ts.isLiteralTypeNode(type.argument) && ts.isStringLiteral(type.argument.literal) &&
      type.argument.literal.text === '@playwright/test' && official(file, type.argument.literal.text) &&
      type.qualifier && ts.isIdentifier(type.qualifier) && ['Page', 'Locator'].includes(type.qualifier.text);
  }
  // A direct named re-export introduces no local matcher binding. Require
  // both the normal scope resolution and this exact, unambiguous shape.
  function forwardsExpect(file, module) {
    if (!module || !module.startsWith('.')) return false;
    const target = resolveModule(file, module).file;
    const m = target && model(target);
    if (!m || !expectExport?.(target)) return false;
    let found = false, safe = true;
    walk(m.source, item => {
      if (!safe) return;
      if (ts.isImportDeclaration(item) && item.importClause?.namedBindings &&
          ts.isNamespaceImport(item.importClause.namedBindings)) safe = false;
      if (ts.isCallExpression(item) && (item.expression.kind === ts.SyntaxKind.ImportKeyword ||
          ts.isIdentifier(item.expression) && ['require','eval'].includes(item.expression.text))) safe = false;
      if (!(ts.isIdentifier(item) || ts.isStringLiteralLike(item)) || item.text !== 'expect') return;
      const spec = item.parent, statement = spec.parent?.parent;
      if (found || !ts.isExportSpecifier(spec) || spec.name !== item || spec.propertyName || spec.isTypeOnly ||
          !ts.isExportDeclaration(statement) || statement.isTypeOnly || !statement.moduleSpecifier ||
          !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== '@playwright/test' ||
          !official(target, statement.moduleSpecifier.text)) safe = false;
      found = true;
    });
    return found && safe;
  }
  const visibilityMatchers = new Map();
  function builtinVisibility(file, m, callee, allowReexport = false) {
    const binding = single(m, callee), spec = binding?.declaration;
    const module = spec && ts.isImportSpecifier(spec) && runtimeImport(spec);
    if (!module || (spec.propertyName || spec.name).text !== 'expect') return false;
    if (module !== '@playwright/test' || !official(file, module)) {
      if (!allowReexport || !forwardsExpect(file, module)) return false;
    }
    if (visibilityMatchers.has(spec)) return visibilityMatchers.get(spec);
    let safe = !isWritten(m.source, m.checker, binding.symbol, { properties: true });
    walk(m.source, item => {
      if (!safe || !ts.isIdentifier(item) || item === spec.name) return;
      const parent = item.parent;
      if (ts.isShorthandPropertyAssignment(parent) && m.checker.getShorthandAssignmentValueSymbol(parent) === binding.symbol)
        safe = false;
      if (m.checker.getSymbolAtLocation(item) !== binding.symbol) return;
      if (ts.isCallExpression(parent) && parent.expression === item) return;
      if (!ts.isPropertyAccessExpression(parent) || parent.expression !== item || parent.questionDotToken ||
          parent.name.text !== 'poll' || !ts.isCallExpression(parent.parent) ||
          parent.parent.expression !== parent || parent.parent.questionDotToken) safe = false;
    });
    visibilityMatchers.set(spec, safe);
    return safe;
  }
  function checkedRead(name, args, dataOnly) {
    if (name === 'toBeVisible') return args.length <= 1 && args.every(arg => plainLiteral(arg));
    return dataOnly && name === 'toContainText' && args.length === 1 &&
      (ts.isStringLiteralLike(args[0]) || ts.isRegularExpressionLiteral(args[0]));
  }
  // Awaiting a thenable can replace the returned object. Accept a local
  // result only when it stays inside the helper until return, apart from
  // direct built-in reads on the very same binding. Each returned expression
  // is checked separately. Nested functions cannot add a permitted exit.
  function checkedLocator(target, m, value, exits) {
    const found = single(m, value), decl = found?.declaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !decl.initializer || !(decl.parent.flags & ts.NodeFlags.Const) ||
        decl.parent.parent.parent !== target.node.body || decl.end >= value.getStart(m.source)) return null;
    return isolatedLocatorUses(target, m, decl, ref => exits?.has(ref) || ref === value, Boolean(exits))
      ? unwrap(decl.initializer) : null;
  }
  function isolatedLocatorUses(target, m, decl, allowed, dataOnly) {
    const found = single(m, decl.name);
    if (found?.declaration !== decl) return false;
    let safe = true;
    walk(target.node, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === decl.name) return;
      const call = ref.parent;
      if (ts.isShorthandPropertyAssignment(call) &&
          m.checker.getShorthandAssignmentValueSymbol(call) === found.symbol) safe = false;
      if (m.checker.getSymbolAtLocation(ref) !== found.symbol || allowed(ref)) return;
      const method = call.parent, check = method.parent;
      if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1 ||
          call.arguments[0] !== ref || !ts.isIdentifier(call.expression) ||
          !ts.isPropertyAccessExpression(method) || method.expression !== call || method.questionDotToken ||
          !ts.isCallExpression(check) || check.questionDotToken ||
          check.expression !== method || !ts.isAwaitExpression(check.parent) ||
          !checkedRead(method.name.text, check.arguments, dataOnly)) { safe = false; return; }
      if (!builtinVisibility(target.file, m, call.expression, true)) safe = false;
    });
    return safe;
  }
  // Compose a single local tail call. The outer parameter must still
  // resolve at the actual call site. Its type alone proves no receiver.
  function forwardedQuery(target, m, call, dataOnly) {
    const fn = target.node;
    if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression) ||
        call.arguments.length !== 1 || !ts.isIdentifier(call.arguments[0]) || fn.parameters.length !== 1) return null;
    const arg = call.arguments[0], parameter = fn.parameters[0];
    if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.questionToken ||
        parameter.dotDotDotToken || !officialQueryParameter(target.file, m, parameter.type)) return null;
    const binding = single(m, arg);
    if (binding?.declaration !== parameter || isWritten(m.source, m.checker, binding.symbol, { properties: true }) ||
        !directParameter(fn, m, binding.symbol, arg)) return null;
    const inner = local(target.file, call.expression);
    if (!inner || inner.file !== target.file || !ts.isFunctionDeclaration(inner.node) ||
        inner.node.parent !== m.source || !isAsync(inner.node) || inner.node.parameters.length !== 1) return null;
    const summary = functionSummary(inner, dataOnly);
    return summary?.chains.every(chain => chain.root.parameter === 0) ? summary : null;
  }
  // Passing a Page into a query is normally an escape. Keep the original
  // receiver only for a pinned, single-return lookup with no other effects.
  // The lookup's result never supplies the outer function's return proof.
  function borrowedQuery(target, m, ref) {
    const call = ref.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments ||
        !ts.isIdentifier(call.expression) || !ts.isAwaitExpression(call.parent)) return false;
    const slot = call.parent.parent;
    if (!ts.isVariableDeclaration(slot) || !ts.isIdentifier(slot.name) || slot.initializer !== call.parent ||
        (slot.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
        slot.parent.parent.parent !== target.node.body) return false;
    const inner = local(target.file, call.expression);
    if (!inner || inner.file !== target.file || inner.node === target.node ||
        !ts.isFunctionDeclaration(inner.node) || inner.node.parent !== m.source ||
        !isAsync(inner.node) || inner.node.asteriskToken || inner.node.body.statements.length !== 1 ||
        inner.node.parameters.length !== call.arguments.length) return false;
    const ret = inner.node.body.statements[0];
    if (!ts.isReturnStatement(ret) || !ret.expression) return false;
    const index = call.arguments.indexOf(ref);
    if (index < 0) return false;
    const root = inner.node.parameters[index];
    const scalar = new Set();
    for (const [i, param] of inner.node.parameters.entries()) {
      if (!ts.isIdentifier(param.name) || param.name.text === 'this' || param.dotDotDotToken ||
          param.initializer || param.questionToken || decorated(param)) return false;
      const binding = single(m, param.name);
      if (binding?.declaration !== param) return false;
      if (param === root) {
        if (!officialQueryParameter(inner.file, m, param.type)) return false;
      } else {
        const arg = call.arguments[i];
        const sourceParam = ts.isIdentifier(arg) && single(m, arg)?.declaration;
        if (param.type?.kind !== ts.SyntaxKind.StringKeyword ||
            !(ts.isStringLiteralLike(arg) || sourceParam && ts.isParameter(sourceParam) &&
              sourceParam.parent === target.node && sourceParam.type?.kind === ts.SyntaxKind.StringKeyword)) return false;
        scalar.add(binding.symbol);
      }
    }
    const literal = node => ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ||
      ts.isRegularExpressionLiteral(node) || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword;
    // Check the entire chain in both directions. A Locator exposes its
    // owning Page, so an unchecked use of the temporary is an escape too.
    function query(node, base) {
      let depth = 0;
      while (ts.isCallExpression(node)) {
        const access = node.expression, args = node.arguments;
        if (++depth > MAX_DEPTH || node.questionDotToken || node.typeArguments ||
            !ts.isPropertyAccessExpression(access) || access.questionDotToken) return false;
        const name = access.name.text;
        if (LOCATORS.has(name) && name !== 'frameLocator') {
          if (!args.length || args.length > 2 || !(literal(args[0]) ||
              ts.isIdentifier(args[0]) && scalar.has(single(m, args[0])?.symbol))) return false;
          if (args[1] && !(ts.isObjectLiteralExpression(args[1]) && args[1].properties.every(prop =>
            ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text !== '__proto__' &&
            literal(prop.initializer)))) return false;
        } else if (!((name === 'first' || name === 'last') && !args.length ||
            name === 'nth' && args.length === 1 && ts.isNumericLiteral(args[0]))) return false;
        if (ts.isIdentifier(access.expression))
          return (base !== root || LOCATORS.has(name)) && single(m, access.expression)?.declaration === base;
        node = access.expression;
      }
      return false;
    }
    function action(id) {
      let node = id;
      while (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node &&
             !node.parent.questionDotToken && ts.isCallExpression(node.parent.parent) &&
             node.parent.parent.expression === node.parent) {
        const call = node.parent.parent;
        if (ts.isAwaitExpression(call.parent))
          return !call.arguments.length && !call.questionDotToken && !call.typeArguments &&
            ['click', 'focus', 'hover', 'check', 'uncheck'].includes(node.parent.name.text) &&
            (node === id || query(node, slot));
        node = call;
      }
      return false;
    }
    return query(ret.expression, root) && isolatedLocatorUses(target, m, slot, action, false);
  }
  function directParameter(fn, m, symbol, forwarded, borrowed) {
    let safe = true;
    walk(fn, ref => {
      if (!safe || !ts.isIdentifier(ref)) return;
      if (ref.text === 'eval' || ref.text === 'arguments') { safe = false; return; }
      const access = ref.parent;
      if (ts.isShorthandPropertyAssignment(access) && m.checker.getShorthandAssignmentValueSymbol(access) === symbol)
        safe = false;
      if (m.checker.getSymbolAtLocation(ref) !== symbol || ts.isParameter(access) && access.name === ref) return;
      if (ref === forwarded || borrowed?.has(ref)) return;
      const call = access.parent;
      // A pageerror listener receives the error, not the page. The
      // traversal still checks captures, shorthand, eval and arguments.
      if (forwarded && ts.isPropertyAccessExpression(access) && access.expression === ref &&
          !access.questionDotToken && access.name.text === 'on' && ts.isCallExpression(call) &&
          call.expression === access && !call.questionDotToken && call.arguments.length === 2 &&
          ts.isStringLiteral(call.arguments[0]) && call.arguments[0].text === 'pageerror' &&
          ts.isArrowFunction(call.arguments[1]) && ts.isExpressionStatement(call.parent)) return;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
          !ts.isCallExpression(call) || call.expression !== access || call.questionDotToken ||
          !(LOCATORS.has(access.name.text) || ['goto', 'waitForLoadState'].includes(access.name.text))) safe = false;
    });
    return safe;
  }
  // A function whose every completion returns a Locator chain
  // rooted at one of its own unwritten parameters: { chains }.
  // Multi-exit helpers with additional matcher reads provide only a
  // data-read proof. Keep it out of the general receiver cache.
  const dataFunctions = new Map();
  function functionSummary(target, dataOnly = false) {
    const cache = dataOnly ? dataFunctions : functions;
    if (cache.has(target.node)) return cache.get(target.node);
    cache.set(target.node, null);
    const value = guard(`function:${target.file}:${target.node.pos}`, () => {
      const fn = target.node, m = model(target.file);
      if (!m || fn.asteriskToken || !fn.body) return null;
      const asyncResult = isAsync(fn);
      if (asyncResult && PROTOTYPE_PATCH.test(m.source.text)) return null;
      // A TypeScript `this` parameter is erased and would shift indices.
      if (fn.parameters[0] && ts.isIdentifier(fn.parameters[0].name) && fn.parameters[0].name.text === 'this') return null;
      const parameters = new Map();
      for (const [index, parameter] of fn.parameters.entries()) {
        if (!ts.isIdentifier(parameter.name)) continue;
        const symbol = m.checker.getSymbolAtLocation(parameter.name);
        const borrowed = new Set();
        const lookup = ref => {
          if (!asyncResult || !ts.isIdentifier(ref) || !borrowedQuery(target, m, ref)) return false;
          borrowed.add(ref);
          return true;
        };
        if (symbol && !parameter.dotDotDotToken && !parameter.initializer && !parameter.questionToken &&
            !isWritten(m.source, m.checker, symbol, { properties: true }) && onlyMemberUses(fn.body, m.checker, symbol, lookup) &&
            (!asyncResult || ((officialQueryParameter(target.file, m, parameter.type) ||
              dataOnly && inlineQueryType(target.file, parameter.type)) && directParameter(fn, m, symbol, null, borrowed)))) parameters.set(symbol, index);
      }
      const values = returnExpressions(fn);
      if (!values?.length) return null;
      if (asyncResult && values.length === 1) {
        const forwarded = forwardedQuery(target, m, values[0], dataOnly);
        if (forwarded) return forwarded;
      }
      const chains = [];
      const exits = dataOnly ? new Set(values.map(value => unwrap(value))) : null;
      for (const value of values) {
        const steps = [];
        let node = unwrap(value);
        if (asyncResult && ts.isIdentifier(node)) {
          node = checkedLocator(target, m, node, exits);
          if (!node) return null;
        }
        while (ts.isCallExpression(node) && !node.questionDotToken) {
          const callee = unwrap(node.expression);
          if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken ||
              !(LOCATORS.has(callee.name.text) || REFINEMENTS.has(callee.name.text))) return null;
          if (asyncResult && (node.arguments.some(ts.isSpreadElement) || callee.name.text === 'frameLocator')) return null;
          steps.unshift(callee.name.text);
          node = unwrap(callee.expression);
        }
        const found = ts.isIdentifier(node) ? single(m, node) : null;
        if (!found || !parameters.has(found.symbol) || !steps.length) return null;
        chains.push({ root: { parameter: parameters.get(found.symbol) }, steps });
      }
      return { chains };
    });
    cache.set(target.node, value);
    return value;
  }
  // A function (synchronous or async) whose every completion returns a
  // boolean state read on a Locator chain rooted at one of its own unwritten
  // parameters: { chains }. The caller applies the chains to the call-site
  // arguments; the result is the read's boolean, never a Locator.
  const stateFunctions = new Map();
  function functionStateRead(target) {
    if (stateFunctions.has(target.node)) return stateFunctions.get(target.node);
    stateFunctions.set(target.node, null);
    const value = guard(`state:${target.file}:${target.node.pos}`, () => {
      const fn = target.node, m = model(target.file);
      if (!m || fn.asteriskToken || !fn.body) return null;
      if (fn.parameters[0] && ts.isIdentifier(fn.parameters[0].name) && fn.parameters[0].name.text === 'this') return null;
      const parameters = new Map();
      for (const [index, parameter] of fn.parameters.entries()) {
        if (!ts.isIdentifier(parameter.name)) continue;
        const symbol = m.checker.getSymbolAtLocation(parameter.name);
        if (symbol && !parameter.dotDotDotToken && !parameter.initializer && !parameter.questionToken &&
            !isWritten(m.source, m.checker, symbol, { properties: true }) && onlyMemberUses(fn.body, m.checker, symbol)) parameters.set(symbol, index);
      }
      const values = returnExpressions(fn);
      if (!values?.length) return null;
      const chains = [];
      for (const value of values) {
        let node = stateReadBase(value);
        if (!node) return null;
        const steps = [];
        while (ts.isCallExpression(node) && !node.questionDotToken) {
          const callee = unwrap(node.expression);
          if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken ||
              !(LOCATORS.has(callee.name.text) || REFINEMENTS.has(callee.name.text))) return null;
          steps.unshift(callee.name.text);
          node = unwrap(callee.expression);
        }
        const found = ts.isIdentifier(node) ? single(m, node) : null;
        if (!found || !parameters.has(found.symbol)) return null;
        chains.push({ root: { parameter: parameters.get(found.symbol) }, steps });
      }
      return { chains };
    });
    stateFunctions.set(target.node, value);
    return value;
  }
  function calledStateRead(file, node) {
    const m = model(file);
    if (!m || !ts.isCallExpression(node) || node.questionDotToken) return null;
    const callee = unwrap(node.expression);
    if (!ts.isIdentifier(callee)) return null;
    const target = local(file, callee);
    return target && !ts.isClassDeclaration(target.node) ? functionStateRead(target) : null;
  }
  // A method (synchronous or async) of a proven instance whose every
  // completion returns a boolean state read on a member or constructor chain:
  // { chains } over the instantiated class's constructor arguments.
  const stateMembers = new Map();
  function memberStateRead(info, name) {
    if (!info) return null;
    if (!stateMembers.has(info)) stateMembers.set(info, new Map());
    const cache = stateMembers.get(info);
    if (cache.has(name)) return cache.get(name);
    cache.set(name, null);
    const list = lineage(info);
    const entry = list && memberEntry(list, name);
    let value = null;
    if (entry && entry.kind === 'method' && !entry.node.asteriskToken) {
      const values = returnExpressions(entry.node);
      const chains = [];
      for (const item of values ?? []) {
        const base = stateReadBase(item);
        const result = base && chain(list, entry.level, base, { kind: 'method' }, 0);
        if (!result?.root) { chains.length = 0; break; }
        chains.push(result);
      }
      if (chains.length && chains.length === values.length) value = { chains };
    }
    cache.set(name, value);
    return value;
  }
  // Track the first argument of a pinned request helper. A parameter
  // annotation does not establish what its caller passed. The caller must
  // prove the API context and independently check the response's uses.
  // A data table can dispatch through different callbacks. Only a private,
  // non-escaping literal with one loop and a single call site qualifies.
  function requestTable(file, call) {
    if (call.questionDotToken || !call.arguments.length || call.arguments.some(ts.isSpreadElement) ||
        !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken) return null;
    const row = call.expression.expression, key = call.expression.name.text;
    if (!ts.isIdentifier(row) || key === '__proto__') return null;
    const m = model(file), binding = single(m, row);
    const decl = binding?.declaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !ts.isForOfStatement(decl.parent.parent)) return null;
    const loop = decl.parent.parent;
    if (loop.awaitModifier || !ts.isIdentifier(loop.expression) || isWritten(m.source, m.checker, binding.symbol, {properties: true})) return null;
    const table = single(m, loop.expression)?.declaration;
    if (!table || !ts.isVariableDeclaration(table) || !ts.isIdentifier(table.name) ||
        !(table.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(table.parent.parent) ||
        table.parent.parent.modifiers?.length || !table.initializer || !ts.isArrayLiteralExpression(table.initializer) ||
        table.initializer.elements.length === 0 || table.initializer.elements.length > 64) return null;
    const fields = new Set();
    let safe = true;
    walk(m.source, item => {
      if (!safe || !ts.isIdentifier(item)) return;
      if (item.text === table.name.text && item !== table.name && item !== loop.expression) safe = false;
      if (item.text !== row.text || item === decl.name || item === row) return;
      const access = item.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== item ||
          access.name.text === key) safe = false;
      else fields.add(access.name.text);
    });
    if (!safe) return null;
    for (const value of table.initializer.elements) {
      if (!ts.isObjectLiteralExpression(value)) return null;
      const props = new Map();
      for (const prop of value.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) ||
            prop.name.text === '__proto__' || props.has(prop.name.text)) return null;
        props.set(prop.name.text, prop.initializer);
      }
      for (const name of fields) if (!props.has(name) || !ts.isStringLiteral(props.get(name))) return null;
      const fn = props.get(key);
      if (!fn || !ts.isArrowFunction(fn) || !ts.isCallExpression(fn.body) ||
          !ts.isIdentifier(fn.body.expression) || !forwardsContext(m, fn, fn.body) ||
          !requestHelper(file, fn.body)?.json) return null;
    }
    return {json: true, response: false};
  }
  function forwardsContext(m, fn, call) {
    const param = fn.parameters[0], arg = call.arguments[0];
    if (!param || !ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer ||
        !arg || !ts.isIdentifier(arg) || arg.text !== param.name.text || arg.text === 'this' ||
        m.checker.getSymbolAtLocation(param.name) !== m.checker.getSymbolAtLocation(arg)) return false;
    let safe = true;
    walk(fn, item => {
      if (ts.isIdentifier(item) && item !== param.name && item !== arg &&
          [arg.text, 'arguments', 'eval'].includes(item.text)) safe = false;
    });
    return safe;
  }
  const requestHelpers = new Map();
  function requestHelper(file, call, depth = 0) {
    if (depth > 8) return null;
    if (!depth && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)) return requestTable(file, call);
    if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression) ||
        !call.arguments.length || call.arguments.some(ts.isSpreadElement)) return null;
    const target = local(file, call.expression);
    if (!target || ts.isClassDeclaration(target.node)) return null;
    const fn = target.node, parameter = fn.parameters[0];
    if (requestHelpers.has(fn)) return requestHelpers.get(fn);
    requestHelpers.set(fn, null);
    if (!fn.body || fn.asteriskToken || !parameter || parameter.initializer || parameter.questionToken ||
        parameter.dotDotDotToken || !ts.isIdentifier(parameter.name) || parameter.name.text === 'this') return null;
    const m = model(target.file), binding = single(m, parameter.name);
    if (!binding || isWritten(m.source, m.checker, binding.symbol, {properties: true})) return null;
    const lines = ts.isBlock(fn.body) ? fn.body.statements : null;
    const forward = lines?.length === 1 && ts.isReturnStatement(lines[0]) && lines[0].expression;
    if (forward && ts.isCallExpression(forward) && ts.isIdentifier(forward.expression) &&
        forwardsContext(m, fn, forward)) {
      const nested = requestHelper(target.file, forward, depth + 1);
      requestHelpers.set(fn, nested);
      return nested;
    }
    let safe = true, used = false;
    const direct = node => ts.isCallExpression(node) && !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken &&
      ts.isIdentifier(node.expression.expression) &&
      m.checker.getSymbolAtLocation(node.expression.expression) === binding.symbol &&
      REQUEST_METHODS.has(node.expression.name.text) && !node.arguments.some(ts.isSpreadElement);
    walk(fn, node => {
      if (!safe || !ts.isIdentifier(node) || node === parameter.name) return;
      if (node.text === 'arguments' || node.text === 'eval') { safe = false; return; }
      if (node.text !== parameter.name.text) return;
      if (ts.isShorthandPropertyAssignment(node.parent)) { safe = false; return; }
      if (m.checker.getSymbolAtLocation(node) !== binding.symbol) return;
      if (!ts.isPropertyAccessExpression(node.parent) || node.parent.expression !== node ||
          !direct(node.parent.parent) || ts.getContainingFunction(node) !== fn) safe = false;
      else used = true;
    });
    if (!safe || !used) return null;
    const values = returnExpressions(fn);
    const response = !!values?.length && values.every(value => {
      const node = unwrap(value);
      return direct(ts.isAwaitExpression(node) ? unwrap(node.expression) : node);
    });
    let json = false;
    if (lines?.length === 2 && ts.isVariableStatement(lines[0]) && ts.isReturnStatement(lines[1]) && lines[1].expression) {
      const list = lines[0].declarationList, decl = list.declarations[0];
      let read = unwrap(lines[1].expression);
      if (ts.isAwaitExpression(read)) read = unwrap(read.expression);
      json = Boolean(list.flags & ts.NodeFlags.Const && list.declarations.length === 1 && ts.isIdentifier(decl.name) &&
        decl.initializer && ts.isAwaitExpression(decl.initializer) && direct(unwrap(decl.initializer.expression)) &&
        ts.isCallExpression(read) && !read.questionDotToken && !read.arguments.length &&
        ts.isPropertyAccessExpression(read.expression) && !read.expression.questionDotToken &&
        read.expression.name.text === 'json' && ts.isIdentifier(read.expression.expression) &&
        m.checker.getSymbolAtLocation(read.expression.expression) === m.checker.getSymbolAtLocation(decl.name));
    }
    const result = Object.freeze({ response, json });
    requestHelpers.set(fn, result);
    return result;
  }
  // The summary for a call `f(...)` (in a pinned scope model) whose callee
  // identifier resolves to one pinned function.
  // A factory can return a fresh record of fresh queries.
  // Admit only straight-line query construction with inert selector options.
  // The caller must still prove the argument and all uses of the record.
  function queryRecord(file, node, awaited = false) {
    if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isIdentifier(node.expression) ||
        node.arguments.length !== 1 || ts.isSpreadElement(node.arguments[0])) return null;
    const target = local(file, node.expression), fn = target?.node;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || fn.asteriskToken || isAsync(fn) !== awaited ||
        fn.parameters.length !== 1 || PROTOTYPE_PATCH.test(fn.getSourceFile().text)) return null;
    const m = model(target.file), p = fn.parameters[0];
    if (!m || !ts.isIdentifier(p.name) || p.name.text === 'this' || p.dotDotDotToken ||
        p.initializer || p.questionToken || !officialQueryParameter(target.file, m, p.type)) return null;
    const param = single(m, p.name);
    if (!param) return null;
    const queries = new Map([[param.symbol, []]]);
    const atom = arg => ts.isStringLiteralLike(arg) || ts.isNumericLiteral(arg) ||
      ts.isRegularExpressionLiteral(arg) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(arg.kind);
    const inert = arg => atom(arg) || ts.isObjectLiteralExpression(arg) &&
      arg.properties.every(prop => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) &&
        prop.name.text !== '__proto__' && atom(prop.initializer));
    function query(expr, depth = 0) {
      if (depth > MAX_DEPTH) return null;
      if (ts.isIdentifier(expr)) return queries.get(single(m, expr)?.symbol);
      if (!ts.isCallExpression(expr) || expr.questionDotToken || !ts.isPropertyAccessExpression(expr.expression) ||
          expr.expression.questionDotToken || !expr.arguments.length || expr.arguments.length > 2 ||
          !expr.arguments.every(inert)) return null;
      const name = expr.expression.name.text;
      if (!LOCATORS.has(name) || name === 'frameLocator') return null;
      const base = query(expr.expression.expression, depth + 1);
      return base && base.length < MAX_DEPTH ? [...base, name] : null;
    }
    // For an awaited factory, every intermediate statement must consume
    // only known queries and inert arguments. No arbitrary callbacks,
    // custom matchers, writes, or alternate return paths.
    function observation(line) {
      if (!ts.isExpressionStatement(line) || !ts.isAwaitExpression(line.expression)) return false;
      const call = line.expression.expression;
      if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression) ||
          call.expression.questionDotToken || !call.arguments.every(atom)) return false;
      const receiver = call.expression.expression, method = call.expression.name.text;
      const page = ref => ts.isIdentifier(ref) && m.checker.getSymbolAtLocation(ref) === param.symbol;
      if (page(receiver)) return method === 'goto' && call.arguments.length === 1;
      if (ts.isPropertyAccessExpression(receiver) && !receiver.questionDotToken &&
          receiver.name.text === 'keyboard' && page(receiver.expression))
        return ['press', 'type'].includes(method) && call.arguments.length === 1;
      if (query(receiver)?.length)
        return ['click', 'focus'].includes(method) && !call.arguments.length ||
          method === 'fill' && call.arguments.length === 1;
      if (!ts.isCallExpression(receiver) || receiver.questionDotToken || !ts.isIdentifier(receiver.expression) ||
          receiver.arguments.length !== 1 || !query(receiver.arguments[0])?.length ||
          !builtinVisibility(target.file, m, receiver.expression)) return false;
      return ['toBeVisible', 'toBeFocused'].includes(method) && !call.arguments.length ||
        ['toHaveValue', 'toHaveCount', 'toContainText'].includes(method) && call.arguments.length === 1 ||
        method === 'toHaveAttribute' && call.arguments.length === 2;
    }
    const lines = fn.body.statements, last = lines.at(-1);
    if (!last || !ts.isReturnStatement(last) || !last.expression || !ts.isObjectLiteralExpression(last.expression)) return null;
    for (const line of lines.slice(0, -1)) {
      if (awaited && observation(line)) continue;
      if (!ts.isVariableStatement(line) || line.declarationList.flags & ts.NodeFlags.Using ||
          !(line.declarationList.flags & ts.NodeFlags.Const)) return null;
      for (const decl of line.declarationList.declarations) {
        const binding = ts.isIdentifier(decl.name) && single(m, decl.name);
        const steps = decl.initializer && query(decl.initializer);
        if (!binding || !steps?.length) return null;
        queries.set(binding.symbol, steps);
      }
    }
    const fields = new Map();
    for (const prop of last.expression.properties) {
      if (!(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) ||
          !ts.isIdentifier(prop.name) || prop.name.text === '__proto__' || awaited && prop.name.text === 'then' || fields.has(prop.name.text)) return null;
      const steps = ts.isPropertyAssignment(prop) ? query(prop.initializer) :
        !prop.objectAssignmentInitializer && queries.get(m.checker.getShorthandAssignmentValueSymbol(prop));
      if (!steps?.length) return null;
      fields.set(prop.name.text, { root: { parameter: 0 }, steps });
    }
    return fields;
  }
  // A synchronous query may choose a narrower search scope before
  // applying the same locator suffix. Preserve BOTH chains: the receiver
  // model must apply each to the actual argument and agree on the result.
  function scopedQuery(target, call) {
    const fn = target.node, m = model(target.file);
    if (!m || !fn.body || !ts.isBlock(fn.body) || fn.body.statements.length !== 2 ||
        fn.asteriskToken || isAsync(fn) || PROTOTYPE_PATCH.test(m.source.text) ||
        call.arguments.length > fn.parameters.length || call.arguments.some(ts.isSpreadElement)) return null;
    const [init, exit] = fn.body.statements;
    if (!ts.isVariableStatement(init) || init.modifiers?.length ||
        (init.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
        init.declarationList.declarations.length !== 1 || !ts.isReturnStatement(exit) || !exit.expression) return null;
    const local = init.declarationList.declarations[0];
    if (!ts.isIdentifier(local.name) || !local.initializer) return null;
    const choice = unwrap(local.initializer);
    if (!ts.isConditionalExpression(choice)) return null;
    const params = new Map();
    for (const [index, p] of fn.parameters.entries()) {
      if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || p.modifiers?.length ||
          ['this', 'arguments', 'eval'].includes(p.name.text) || single(m, p.name)?.declaration !== p) return null;
      params.set(p, index);
    }
    // No references to the receiver in computed keys, interpolation,
    // options or helper calls. Only primitive arguments may supply data.
    function scalar(node) {
      if (ts.isIdentifier(node)) {
        const index = params.get(single(m, node)?.declaration);
        return index !== undefined && (index >= call.arguments.length || primitive(call.arguments[index]));
      }
      return primitive(node);
    }
    function primitive(node) {
      return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ||
        node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword;
    }
    function input(node) {
      return scalar(node) || ts.isTemplateExpression(node) && node.templateSpans.every(span => scalar(span.expression)) ||
        ts.isObjectLiteralExpression(node) && node.properties.every(item =>
          ts.isPropertyAssignment(item) && ts.isIdentifier(item.name) &&
          item.name.text !== '__proto__' && scalar(item.initializer));
    }
    function path(expression) {
      let node = unwrap(expression);
      const steps = [];
      while (ts.isCallExpression(node)) {
        const access = node.expression;
        if (steps.length >= MAX_DEPTH || node.questionDotToken || !ts.isPropertyAccessExpression(access) ||
            access.questionDotToken || !node.arguments.every(input)) return null;
        const name = access.name.text;
        if (LOCATORS.has(name)) {
          if (name === 'frameLocator' || !node.arguments.length || node.arguments.length > 2) return null;
        } else if (!(['first', 'last'].includes(name) && !node.arguments.length ||
            name === 'nth' && node.arguments.length === 1 && ts.isNumericLiteral(node.arguments[0]))) return null;
        steps.unshift(name);
        node = unwrap(access.expression);
      }
      const declaration = ts.isIdentifier(node) && single(m, node)?.declaration;
      return declaration ? { declaration, steps } : null;
    }
    if (!scalar(choice.condition)) return null;
    const suffix = path(exit.expression);
    if (suffix?.declaration !== local || !LOCATORS.has(suffix.steps[0])) return null;
    const branches = [path(choice.whenTrue), path(choice.whenFalse)];
    const root = branches[0]?.declaration, parameter = params.get(root);
    if (parameter === undefined || root.questionToken || parameter >= call.arguments.length ||
        branches[1]?.declaration !== root || !ts.isIdentifier(call.arguments[parameter]) ||
        call.arguments.some((arg, i) => i !== parameter && !primitive(arg))) return null;
    return { chains: branches.map(branch => ({ root: { parameter }, steps: [...branch.steps, ...suffix.steps] })) };
  }
  function called(file, node, awaited = false, dataOnly = false) {
    const m = model(file);
    if (!m || !ts.isCallExpression(node) || node.questionDotToken) return null;
    const callee = unwrap(node.expression);
    if (!ts.isIdentifier(callee)) return null;
    const target = local(file, callee);
    if (!target || ts.isClassDeclaration(target.node) || isAsync(target.node) && !awaited) return null;
    if (dataOnly && !isAsync(target.node)) return null;
    return functionSummary(target, dataOnly) ?? (dataOnly ? null : scopedQuery(target, node));
  }
  // The proven class info of a pinned class declaration itself, for `this`
  // inside its own body: the same checks as a `new C(...)` callee.
  function classOf(file, node) {
    if (!ts.isClassDeclaration(node) || !node.name) return null;
    const target = local(file, node.name);
    const info = target?.node === node ? classInfo(target) : null;
    // A method may run from a constructor before the members it reads exist.
    return info && lineage(info)?.every(item => !item.selfCalls) ? info : null;
  }
  // Whether `new` of this proven class runs only quiet construction code.
  // A request may be intercepted even by methods that never write to the
  // instance. Accept only a closed graph of locator builders, UI actions
  // and built-in checks. No receiver or action result may be handed out.
  function requestView(info, uses, optionCount) {
    if (!info || info.base || !info.constructor || info.selfCalls) return false;
    const { m, node, constructor: ctor } = info;
    const parameter = ctor.parameters[0];
    if (ctor.parameters.length !== optionCount + 1 || !parameter || info.parameterIndex.get(parameter) !== 0 ||
        !officialQueryParameter(info.file, m, parameter.type) || parameter.type.typeName.text !== 'Page' ||
        !PARAMETER_PROPERTY.some(kind => hasModifier(parameter, kind))) return false;
    const field = parameter.name.text;
    if (info.writes.has(field) || info.own.has('then') || ctor.parameters.some(p => p.initializer || p.dotDotDotToken) ||
        node.members.some(item => ts.isGetAccessorDeclaration(item) || ts.isSetAccessorDeclaration(item) ||
          ts.isPropertyDeclaration(item) && item.initializer) ||
        [...info.own.values()].some(entries => entries.length !== 1)) return false;
    const fields = new Set(), checked = new Map();
    // Promise.all must consume only ordinary UI actions and native
    // response waits. A user-defined combinator can observe the response.
    let isolatedPromise;
    function isolatedAll() {
      if (isolatedPromise !== undefined) return isolatedPromise;
      let safe = true;
      walk(m.source, item => {
        if (!safe || !(ts.isIdentifier(item) || ts.isStringLiteralLike(item))) return;
        if (['globalThis', 'global', 'self', 'window', 'eval', 'prototype', '__proto__', 'constructor'].includes(item.text))
          safe = false;
        if (item.text !== 'Promise') return;
        const access = item.parent;
        if (!ts.isIdentifier(item) || m.checker.getSymbolAtLocation(item) ||
            !ts.isPropertyAccessExpression(access) || access.expression !== item || access.questionDotToken ||
            access.name.text !== 'all' || !ts.isCallExpression(access.parent) || access.parent.expression !== access)
          safe = false;
      });
      isolatedPromise = safe;
      return safe;
    }
    function passiveResponse(predicate) {
      if (!ts.isArrowFunction(predicate) || predicate.modifiers?.length || predicate.parameters.length !== 1) return false;
      const param = predicate.parameters[0];
      if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return false;
      function read(expr, method) {
        if (!ts.isCallExpression(expr) || expr.questionDotToken || expr.arguments.length) return false;
        const op = expr.expression;
        return ts.isPropertyAccessExpression(op) && !op.questionDotToken && op.name.text === method &&
          ts.isIdentifier(op.expression) && single(m, op.expression)?.declaration === param;
      }
      function condition(expr, depth) {
        if (depth > 12) return false;
        if (ts.isBinaryExpression(expr)) {
          if (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
            return condition(expr.left, depth + 1) && condition(expr.right, depth + 1);
          return expr.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
            read(expr.left, 'status') && ts.isNumericLiteral(expr.right);
        }
        return ts.isCallExpression(expr) && !expr.questionDotToken && expr.arguments.length === 1 &&
          ts.isStringLiteralLike(expr.arguments[0]) && ts.isPropertyAccessExpression(expr.expression) &&
          !expr.expression.questionDotToken && expr.expression.name.text === 'includes' &&
          read(expr.expression.expression, 'url');
      }
      return condition(predicate.body, 0);
    }
    const locals = new Map(), internal = new Set(), loops = new Set();
    function value(expr, fn, depth) {
      if (depth > 24) return null;
      if (ts.isAsExpression(expr)) return value(expr.expression, fn, depth + 1);
      if (ts.isNewExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'RegExp' &&
          !m.checker.getSymbolAtLocation(expr.expression) && expr.arguments?.length === 1 &&
          value(expr.arguments[0], fn, depth + 1) === 'data' && !PROTOTYPE_PATCH.test(m.source.text)) return 'data';
      if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) || ts.isRegularExpressionLiteral(expr) ||
          expr.kind === ts.SyntaxKind.TrueKeyword || expr.kind === ts.SyntaxKind.FalseKeyword) return 'data';
      if (ts.isIdentifier(expr)) {
        const decl = single(m, expr)?.declaration;
        if (locals.has(decl)) return locals.get(decl);
        if (!decl || !fn.parameters.includes(decl)) return null;
        return decl === parameter ? 'page' : 'data';
      }
      if (fn === ctor && ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
          ts.isStringLiteralLike(expr.right)) return value(expr.left, fn, depth + 1) === 'data' ? 'data' : null;
      if (ts.isObjectLiteralExpression(expr)) return expr.properties.every(p =>
        ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer ?
          fn.parameters.includes(m.checker.getShorthandAssignmentValueSymbol(p)?.declarations?.[0]) &&
            m.checker.getShorthandAssignmentValueSymbol(p)?.declarations?.[0] !== parameter :
        ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text !== '__proto__' &&
        ['data', 'locator'].includes(value(p.initializer, fn, depth + 1))) ? 'data' : null;
      if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken &&
          expr.expression.kind === ts.SyntaxKind.ThisKeyword)
        return expr.name.text === field ? 'page' : fields.has(expr.name.text) ? 'locator' : null;
      if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken) {
        if (ts.isIdentifier(expr.expression) && locals.get(single(m, expr.expression)?.declaration) === 'row') return 'data';
        if (expr.name.text === 'not' && value(expr.expression, fn, depth + 1) === 'page-expect') return 'page-expect';
        if (fn === ctor && ts.isIdentifier(expr.expression)) {
          const slot = info.parameterIndex.get(single(m, expr.expression)?.declaration);
          if (slot > 0) return 'data';
        }
        const key = thisMember(expr.expression);
        const slot = typeof key === 'string' && info.own.get(key)?.[0];
        if (slot?.kind === 'parameter' && slot.index > 0 && !info.writes.has(key)) return 'data';
      }
      if (!ts.isCallExpression(expr) || expr.questionDotToken) return null;
      const op = expr.expression;
      if (ts.isIdentifier(op) && expr.arguments.length === 1 && builtinVisibility(info.file, m, op)) {
        const target = value(expr.arguments[0], fn, depth + 1);
        return target === 'locator' ? 'expect' : target === 'page' ? 'page-expect' : null;
      }
      if (!ts.isPropertyAccessExpression(op) || op.questionDotToken) return null;
      if (op.name.text === 'all' && ts.isIdentifier(op.expression) && op.expression.text === 'Promise' &&
          expr.arguments.length === 1 && ts.isArrayLiteralExpression(expr.arguments[0]) && isolatedAll()) {
        const kinds = expr.arguments[0].elements.map(element => value(element, fn, depth + 1));
        return kinds.includes('response') && kinds.every(kind => kind === 'response' || kind === 'action') ? 'action' : null;
      }
      if (op.name.text === 'waitForResponse' && expr.arguments.length === 1 &&
          value(op.expression, fn, depth + 1) === 'page' && passiveResponse(expr.arguments[0])) return 'response';
      if (!expr.arguments.every(arg => value(arg, fn, depth + 1) === 'data')) return null;
      const key = op.name.text;
      if (op.expression.kind === ts.SyntaxKind.ThisKeyword) {
        internal.add(key);
        return methodResult(key, depth + 1);
      }
      const owner = value(op.expression, fn, depth + 1);
      if ((owner === 'page' || owner === 'locator') && LOCATORS.has(key) && key !== 'frameLocator' ||
          owner === 'locator' && REFINEMENTS.has(key)) return 'locator';
      if (owner === 'page' && key === 'goto' || owner === 'locator' && ['click', 'fill', 'setChecked'].includes(key) ||
          owner === 'page-expect' && key === 'toHaveURL' ||
          owner === 'expect' && ['toBeEnabled', 'toBeVisible'].includes(key)) return 'action';
      return null;
    }
    // Check all paths, including dispatch cases not taken by a particular
    // input. Only local Locator aliases and read-only loop rows are tracked.
    function action(line, fn, depth) {
      if (depth > 24) return false;
      const next = child => action(child, fn, depth + 1);
      const read = expr => value(expr, fn, depth + 1);
      if (ts.isBlock(line)) return line.statements.every(next);
      if (ts.isIfStatement(line)) return read(line.expression) === 'data' &&
        next(line.thenStatement) && (!line.elseStatement || next(line.elseStatement));
      if (ts.isSwitchStatement(line)) return read(line.expression) === 'data' &&
        line.caseBlock.clauses.every(clause => (!ts.isCaseClause(clause) || ts.isStringLiteral(clause.expression)) &&
          clause.statements.every(child => ts.isBreakStatement(child) && !child.label || next(child)));
      if (ts.isVariableStatement(line) || ts.isForOfStatement(line)) {
        const loop = ts.isForOfStatement(line);
        const list = loop ? line.initializer : line.declarationList;
        if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1)
          return false;
        const decl = list.declarations[0];
        if (!ts.isIdentifier(decl.name)) return false;
        if (loop) {
          if (line.awaitModifier || decl.initializer || !ts.isIdentifier(line.expression)) return false;
          const index = fn.parameters.indexOf(single(m, line.expression)?.declaration);
          const name = memberName(fn.name);
          if (index < 0 || !uses.some(([key]) => key === name) ||
              uses.some(([key, , records]) => key === name && !records?.[index])) return false;
          loops.add(name);
          locals.set(decl, 'row');
          return next(line.statement);
        }
        if (!decl.initializer || read(decl.initializer) !== 'locator') return false;
        locals.set(decl, 'locator');
        return true;
      }
      return ts.isExpressionStatement(line) && ts.isAwaitExpression(line.expression) && read(line.expression.expression) === 'action';
    }
    function methodResult(name, depth) {
      if (checked.has(name)) return checked.get(name);
      checked.set(name, null);
      const entry = info.own.get(name)?.[0];
      if (depth > 24 || entry?.kind !== 'method' || info.writes.has(name)) return null;
      const fn = entry.node;
      if (fn.asteriskToken || fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return null;
      const lines = fn.body.statements;
      let result = null;
      if (!isAsync(fn) && lines.length === 1 && ts.isReturnStatement(lines[0]) && lines[0].expression &&
          value(lines[0].expression, fn, depth + 1) === 'locator') result = 'locator';
      if (isAsync(fn) && lines.every(line => action(line, fn, depth + 1))) result = 'action';
      checked.set(name, result);
      return result;
    }
    for (const line of ctor.body.statements) {
      if (!ts.isExpressionStatement(line) || !ts.isBinaryExpression(line.expression) ||
          line.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          !ts.isPropertyAccessExpression(line.expression.left) ||
          line.expression.left.expression.kind !== ts.SyntaxKind.ThisKeyword) return false;
      const name = thisMember(line.expression.left);
      if (typeof name !== 'string' || name === field || name === 'then' || name === '__proto__' ||
          info.own.get(name)?.[0]?.kind !== 'field' || fields.has(name) ||
          value(line.expression.right, ctor, 0) !== 'locator') return false;
      fields.add(name);
    }
    return uses.every(([name, result]) => methodResult(name, 0) === result) &&
      ![...loops].some(name => internal.has(name));
  }
  // Track local input construction separately from response values.
  // Only a fresh list can be appended to, and a local writer has exactly
  // one effect: appending an encoded input to such a list.
  function requestPayload(m, fn) {
    const inputs = new Set(fn.parameters), lists = new Set(), writers = new Map();
    const binding = id => ts.isIdentifier(id) && single(m, id)?.declaration;
    const primitives = new Map([['Date', ['now']], ['Buffer', ['from', 'concat']], ['JSON', ['stringify']]]);
    const stable = new Map();
    function builtin(id, name) {
      if (!ts.isIdentifier(id) || !primitives.get(id.text)?.includes(name) ||
          m.checker.getSymbolAtLocation(id)) return false;
      if (stable.has(id.text)) return stable.get(id.text);
      let safe = true;
      walk(m.source, ref => {
        if (!safe || !ts.isIdentifier(ref) || ref.text !== id.text) return;
        const access = ref.parent;
        if (ts.isTypeReferenceNode(access) && access.typeName === ref) return;
        if (!ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
            !primitives.get(id.text).includes(access.name.text) || !ts.isCallExpression(access.parent) ||
            access.parent.expression !== access || access.parent.questionDotToken) safe = false;
      });
      stable.set(id.text, safe);
      return safe;
    }
    function part(node, params = [], depth = 0) {
      if (depth > MAX_DEPTH) return false;
      const next = arg => part(arg, params, depth + 1);
      if (ts.isIdentifier(node)) return inputs.has(binding(node)) || params.includes(binding(node));
      if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => next(span.expression));
      if (ts.isBinaryExpression(node)) return node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        next(node.left) && next(node.right);
      if (ts.isObjectLiteralExpression(node)) return node.properties.every(item =>
        ts.isPropertyAssignment(item) ? (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) &&
          item.name.text !== '__proto__' && next(item.initializer) :
          ts.isShorthandPropertyAssignment(item) && !item.objectAssignmentInitializer &&
          inputs.has(m.checker.getShorthandAssignmentValueSymbol(item)?.declarations?.[0]));
      if (ts.isArrayLiteralExpression(node)) return node.elements.every(next);
      if (ts.isCallExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(node.expression) &&
          !node.expression.questionDotToken) {
        const id = node.expression.expression, name = node.expression.name.text;
        if (!builtin(id, name)) return false;
        if (name === 'now') return !node.arguments.length;
        return node.arguments.length === 1 && (name === 'concat' ?
          lists.has(binding(node.arguments[0])) : next(node.arguments[0]));
      }
      return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node);
    }
    function append(stmt, params) {
      const call = ts.isExpressionStatement(stmt) && stmt.expression;
      if (!call || !ts.isCallExpression(call) || call.questionDotToken) return false;
      const access = call.expression;
      if (!params && writers.has(binding(access))) return call.arguments.length === writers.get(binding(access)) &&
        call.arguments.every(arg => part(arg));
      return ts.isPropertyAccessExpression(access) && !access.questionDotToken && access.name.text === 'push' &&
        lists.has(binding(access.expression)) && call.arguments.length === 1 && part(call.arguments[0], params);
    }
    function accept(stmt) {
      if (ts.isExpressionStatement(stmt)) return append(stmt);
      if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const) ||
          stmt.declarationList.declarations.length !== 1) return false;
      const decl = stmt.declarationList.declarations[0], init = decl.initializer;
      if (!init || !ts.isIdentifier(decl.name) || binding(decl.name) !== decl) return false;
      if (ts.isArrayLiteralExpression(init) && !init.elements.length) lists.add(decl);
      else if (ts.isArrowFunction(init) && !init.modifiers && ts.isBlock(init.body) &&
          init.body.statements.length === 1 && init.parameters.every(p =>
            ts.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken) &&
          append(init.body.statements[0], init.parameters)) writers.set(decl, init.parameters.length);
      else if (part(init)) inputs.add(decl);
      else return false;
      return true;
    }
    return { accept, contains: id => inputs.has(binding(id)) };
  }
  // Summarize a closed chain of record projections. A request input never
  // doubles as a response. Only status and decoded JSON enter the output.
  function requestRecord(info, methods, field) {
    const { constructor: ctor, m, own, writes } = info;
    if (!ctor || info.base || info.selfCalls || PROTOTYPE_PATCH.test(m.source.text) ||
        own.has('then') || ctor.parameters.some(p => p.dotDotDotToken || p.initializer &&
          !(ts.isObjectLiteralExpression(p.initializer) && !p.initializer.properties.length))) return false;
    const first = ctor.parameters[0], transport = first?.name.text;
    if (!first || info.parameterIndex.get(first) !== 0 || own.get(transport)?.[0]?.kind !== 'parameter' ||
        writes.has(transport) || info.escaped.has(transport)) return false;
    const fields = new Set();
    for (const [name, entries] of own) {
      if (entries.length !== 1 || ['__proto__', 'prototype', 'constructor'].includes(name)) return false;
      const entry = entries[0];
      if (entry.kind === 'method') continue;
      if (!(entry.kind === 'parameter' || entry.kind === 'field' && !entry.node.initializer)) return false;
      if (name !== transport) fields.add(name);
    }
    for (const stmt of ctor.body.statements) {
      const op = ts.isExpressionStatement(stmt) && stmt.expression;
      if (!op || !ts.isBinaryExpression(op) || op.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          !fields.has(thisMember(op.left)) || !ts.isBinaryExpression(op.right) ||
          op.right.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken ||
          !ts.isIdentifier(op.right.left) || !ts.isIdentifier(op.right.right)) return false;
    }
    let intact = true;
    walk(m.source, item => {
      if (!ts.isIdentifier(item)) return;
      if (['eval','arguments','globalThis','global'].includes(item.text)) intact = false;
      if (item.text === 'JSON') {
        const access = item.parent;
        if (m.checker.getSymbolAtLocation(item) || !ts.isPropertyAccessExpression(access) ||
            access.name.text !== 'stringify' || !ts.isCallExpression(access.parent) ||
            access.parent.expression !== access) intact = false;
      }
    });
    if (!intact) return false;
    const seen = new Map();
    function method(name, depth) {
      if (depth > 8 || writes.has(name)) return null;
      if (seen.has(name)) return seen.get(name);
      seen.set(name, null);
      const entry = own.get(name)?.[0];
      if (entry?.kind !== 'method') return null;
      const fn = entry.node, lines = fn.body.statements, last = lines.at(-1);
      if (!last || !ts.isReturnStatement(last) || !last.expression || fn.asteriskToken ||
          fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer && !ts.isStringLiteralLike(p.initializer) ||
            p.dotDotDotToken)) return null;
      const locals = new Map(), payload = requestPayload(m, fn);
      const get = id => ts.isIdentifier(id) && locals.get(single(m, id)?.symbol);
      const key = id => ts.isIdentifier(id) && !['__proto__','prototype','constructor','then'].includes(id.text);
      function input(node, level = 0) {
        if (level > 12) return false;
        if (ts.isIdentifier(node)) return payload.contains(node);
        if (ts.isPropertyAccessExpression(node)) return fields.has(thisMember(node));
        if (ts.isTemplateExpression(node)) return node.templateSpans.every(s => input(s.expression, level + 1));
        if (ts.isObjectLiteralExpression(node)) return node.properties.every(p =>
          ts.isPropertyAssignment(p) ? (key(p.name) || ts.isStringLiteral(p.name) && p.name.text !== '__proto__') &&
            input(p.initializer, level + 1) : ts.isShorthandPropertyAssignment(p) ? !p.objectAssignmentInitializer &&
            fn.parameters.includes(m.checker.getShorthandAssignmentValueSymbol(p)?.declarations?.[0]) :
            ts.isSpreadAssignment(p) && fields.has(thisMember(p.expression)));
        return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node);
      }
      function value(node, level = 0) {
        if (level > 12) return null;
        node = unwrap(node);
        if (ts.isIdentifier(node)) return get(node);
        if (ts.isPropertyAccessExpression(node) && key(node.name)) {
          const from = value(node.expression, level + 1);
          return from === 'json' ? 'json' : from instanceof Map && from.get(node.name.text);
        }
        const awaited = ts.isAwaitExpression(node), call = awaited ? unwrap(node.expression) : node;
        if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression) ||
            call.expression.questionDotToken || call.arguments.some(ts.isSpreadElement)) return null;
        const base = call.expression.expression, member = call.expression.name.text;
        if (awaited && thisMember(base) === transport && REQUEST_METHODS.has(member) &&
            call.arguments.every(arg => input(arg))) return 'response';
        if (get(base) === 'response' && !call.arguments.length) {
          if (awaited && member === 'json') return 'json';
          if (!awaited && member === 'status') return 'number';
        }
        if (base.kind === ts.SyntaxKind.ThisKeyword && call.arguments.every(arg => input(arg)) &&
            (awaited || node === last.expression)) return method(member, depth + 1);
        return null;
      }
      function guardOnly(line) {
        if (line.elseStatement) return false;
        const cond = line.expression, test = ts.isPrefixUnaryExpression(cond) &&
          cond.operator === ts.SyntaxKind.ExclamationToken ? cond.operand : cond;
        if (value(test) !== 'json' && !(ts.isCallExpression(test) && !test.arguments.length &&
            ts.isPropertyAccessExpression(test.expression) && test.expression.name.text === 'ok' &&
            get(test.expression.expression) === 'response')) return false;
        const body = ts.isBlock(line.thenStatement) ? line.thenStatement.statements : [line.thenStatement];
        if (body.length === 1 && ts.isExpressionStatement(body[0])) {
          const log = body[0].expression;
          if (!ts.isCallExpression(log) || !ts.isPropertyAccessExpression(log.expression) ||
              !ts.isIdentifier(log.expression.expression) || log.expression.expression.text !== 'console' ||
              log.expression.name.text !== 'error') return false;
          return log.arguments.every(arg => ts.isStringLiteralLike(arg) || ts.isCallExpression(arg) &&
            ts.isPropertyAccessExpression(arg.expression) && ts.isIdentifier(arg.expression.expression) &&
            arg.expression.expression.text === 'JSON' && arg.expression.name.text === 'stringify' &&
            arg.arguments.length >= 1 && value(arg.arguments[0]) === 'json' &&
            arg.arguments.slice(1).every(x => ts.isNumericLiteral(x) || x.kind === ts.SyntaxKind.NullKeyword));
        }
        // A terminating failure path cannot supply a result. Reject any
        // access to the client itself, or an alternate exit on that path.
        if (!body.length || !ts.isThrowStatement(body.at(-1))) return false;
        let terminal = true;
        walk(line.thenStatement, item => {
          if (item.kind === ts.SyntaxKind.ThisKeyword || ts.isReturnStatement(item) ||
              ts.isBreakStatement(item) || ts.isContinueStatement(item)) terminal = false;
        });
        return terminal;
      }
      for (const line of lines.slice(0,-1)) {
        if (!locals.size && payload.accept(line)) continue;
        if (ts.isIfStatement(line) && guardOnly(line)) continue;
        if (!ts.isVariableStatement(line) || !(line.declarationList.flags & ts.NodeFlags.Const) ||
            line.declarationList.declarations.length !== 1) return null;
        const decl = line.declarationList.declarations[0], kind = decl.initializer && value(decl.initializer);
        if (!kind) return null;
        if (ts.isIdentifier(decl.name)) {
          const local = single(m, decl.name);
          if (!local) return null;
          locals.set(local.symbol, kind);
        } else if (ts.isObjectBindingPattern(decl.name) && kind instanceof Map) {
          for (const part of decl.name.elements) {
            const prop = part.propertyName ?? part.name;
            if (part.dotDotDotToken || part.initializer || !key(prop) || !ts.isIdentifier(part.name) ||
                !kind.has(prop.text)) return null;
            const local = single(m, part.name);
            if (!local) return null;
            locals.set(local.symbol, kind.get(prop.text));
          }
        } else return null;
      }
      const out = last.expression;
      let record;
      if (ts.isObjectLiteralExpression(out) && isAsync(fn)) {
        record = new Map();
        for (const item of out.properties) {
          if (!item.name || !key(item.name) || record.has(item.name.text)) return null;
          const kind = ts.isShorthandPropertyAssignment(item) && !item.objectAssignmentInitializer ?
            locals.get(m.checker.getShorthandAssignmentValueSymbol(item)) :
            ts.isPropertyAssignment(item) && value(item.initializer);
          if (!['json','number'].includes(kind)) return null;
          record.set(item.name.text, kind);
        }
      } else record = value(out);
      if (!(record instanceof Map)) return null;
      seen.set(name, record);
      return record;
    }
    const result = method(methods[0], 0);
    return !!result?.has(field) && methods.every(name => method(name, 0));
  }
  // Summarize a straight-line request client. Each preceding call must
  // preserve the Page and instance, and the final call must return a
  // projection of a freshly parsed response. No naming conventions.
  function jsonClient(info, names) {
    if (!info || info.base || !info.constructor || info.constructor.body.statements.length ||
        info.constructor.parameters.length !== 1 || PROTOTYPE_PATCH.test(info.m.source.text)) return false;
    const {m, file, constructor: ctor} = info, param = ctor.parameters[0];
    if (info.parameterIndex.get(param) !== 0 || !officialQueryParameter(file, m, param.type) ||
        (single(m, param.type.typeName).declaration.propertyName || param.type.typeName).text !== 'Page' ||
        !PARAMETER_PROPERTY.some(kind => hasModifier(param, kind))) return false;
    const page = param.name.text, fields = new Set();
    if (info.writes.has(page) || info.own.has('then')) return false;
    for (const [name, entries] of info.own) {
      if (entries.length !== 1) return false;
      const entry = entries[0];
      if (entry.kind === 'field' && entry.node.initializer?.kind === ts.SyntaxKind.NullKeyword &&
          !['__proto__', 'constructor'].includes(name)) fields.add(name);
      else if (name !== page && entry.kind !== 'method') return false;
    }
    function method(name, needData) {
      const entry = info.own.get(name)?.[0];
      if (entry?.kind !== 'method' || info.writes.has(name)) return false;
      const fn = entry.node;
      if (!isAsync(fn) || fn.asteriskToken || fn.parameters.some(p => !ts.isIdentifier(p.name) ||
          p.dotDotDotToken || p.initializer && !ts.isStringLiteralLike(p.initializer))) return false;
      let response, body;
      const headers = new Set();
      const from = (id, decl) => !!decl && ts.isIdentifier(id) && single(m,id)?.declaration === decl;
      const safeKey = key => !['__proto__', 'prototype', 'constructor'].includes(key);
      function input(expr, depth = 0) {
        if (depth > 16) return false;
        if (ts.isIdentifier(expr)) {
          const d = single(m,expr)?.declaration;
          return !!d && (fn.parameters.includes(d) || ts.isVariableDeclaration(d) &&
            !!(d.parent.flags & ts.NodeFlags.Const) && ts.isSourceFile(d.parent.parent.parent) &&
            d.initializer && (ts.isStringLiteralLike(d.initializer) || ts.isTemplateExpression(d.initializer)));
        }
        if (ts.isTemplateExpression(expr)) return expr.templateSpans.every(s => input(s.expression, depth + 1));
        if (ts.isObjectLiteralExpression(expr)) return expr.properties.every(p =>
          ts.isShorthandPropertyAssignment(p) ? !p.objectAssignmentInitializer && safeKey(p.name.text) &&
            fn.parameters.includes(m.checker.getShorthandAssignmentValueSymbol(p)?.declarations?.[0]) :
          ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
            safeKey(p.name.text) && input(p.initializer, depth + 1));
        return ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) || fields.has(thisMember(expr));
      }
      function header(expr) {
        if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
            expr.right.kind === ts.SyntaxKind.NullKeyword) expr = expr.left;
        if (!ts.isElementAccessExpression(expr) || !ts.isStringLiteralLike(expr.argumentExpression) ||
            !safeKey(expr.argumentExpression.text)) return false;
        const call = expr.expression;
        return ts.isCallExpression(call) && !call.questionDotToken && !call.arguments.length &&
          ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'headers' &&
          from(call.expression.expression, response);
      }
      const store = expr => ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        fields.has(thisMember(expr.left)) && (header(expr.right) ||
          ts.isIdentifier(expr.right) && headers.has(single(m,expr.right)?.declaration));
      const lines = fn.body.statements;
      for (const line of lines) {
        if (ts.isVariableStatement(line)) {
          const list = line.declarationList, d = list.declarations[0];
          if (list.declarations.length !== 1 || !(list.flags & ts.NodeFlags.Const) ||
              !ts.isIdentifier(d.name) || !d.initializer) return false;
          if (header(d.initializer)) { headers.add(d); continue; }
          const call = ts.isAwaitExpression(d.initializer) && d.initializer.expression;
          if (!call || !ts.isCallExpression(call) || call.questionDotToken ||
              !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken) return false;
          const owner = call.expression.expression, key = call.expression.name.text;
          if (!response && ts.isPropertyAccessExpression(owner) && !owner.questionDotToken &&
              owner.name.text === 'request' && thisMember(owner.expression) === page && REQUEST_METHODS.has(key) &&
              call.arguments.length >= 1 && call.arguments.length <= 2 && call.arguments.every(arg => input(arg))) response = d;
          else if (!body && from(owner, response) && key === 'json' && !call.arguments.length) body = d;
          else return false;
        } else if (ts.isIfStatement(line) && !line.elseStatement) {
          const test = line.expression, branch = line.thenStatement;
          const stmt = ts.isBlock(branch) && branch.statements.length === 1 ? branch.statements[0] : branch;
          if (ts.isIdentifier(test) && headers.has(single(m,test)?.declaration) &&
              ts.isExpressionStatement(stmt) && store(stmt.expression)) continue;
          if (!ts.isThrowStatement(stmt)) return false;
          if (ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken &&
              fields.has(thisMember(test.operand))) continue;
          if (!ts.isPropertyAccessExpression(test) || test.name.text !== 'length' ||
              !ts.isPropertyAccessExpression(test.expression) || !safeKey(test.expression.name.text) ||
              !from(test.expression.expression, body)) return false;
        } else if (ts.isReturnStatement(line) && line === lines.at(-1) && line.expression) {
          const value = line.expression;
          return ts.isPropertyAccessExpression(value) && safeKey(value.name.text) && from(value.expression, body);
        } else if (!ts.isExpressionStatement(line) || !store(line.expression)) return false;
      }
      return !needData && !!response;
    }
    return names.every((name, index) => method(name, index === names.length - 1));
  }
  function quietConstruction(info) { return Boolean(info) && pureConstruction(info); }
  // Member `name` of a proven instance is plain data or a function, never a
  // Page or Locator: a method, a field or single constructor assignment of a
  // literal (or a function), or a single-return getter of a literal. Any
  // other shape, a parameter-held value and an undeclared name are unproven.
  function dataMember(info, name) {
    const list = info && lineage(info);
    if (!list) return false;
    // Declared, assigned or written nowhere in the lineage: the read is
    // undefined (prototype patches and dynamic writes reject the class).
    if (list.every(item => !item.own.has(name) && !item.assigned.has(name) && !item.writes.has(name))) return true;
    // A handed-out primitive or function cannot gain a Locator; a handed-out
    // object or array literal can be filled by the code that received it.
    const escaped = list.some(info => info.escaped.has(name));
    const entry = memberEntry(list, name, true);
    if (!entry) return false;
    if (entry.kind === 'method') return true;
    const value = entry.kind === 'field' ? entry.node.initializer :
      entry.kind === 'assigned' ? entry.assignment.value :
      entry.kind === 'getter' && entry.node.body?.statements.length === 1 && ts.isReturnStatement(entry.node.body.statements[0]) ?
        entry.node.body.statements[0].expression : null;
    if (!value) return false;
    const node = unwrap(value);
    if (escaped && (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node))) return false;
    return (entry.kind !== 'getter' && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))) || plainLiteral(node, 0);
  }
  return { requestRecord, queryRecord, constructed, requestView, jsonClient, classOf, member, called, requestHelper, quietConstruction, dataMember, calledStateRead, memberStateRead };
}
