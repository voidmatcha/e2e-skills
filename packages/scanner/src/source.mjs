// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');

export const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
export function validateSourceBytes(bytes) {
  if (!Buffer.isBuffer(bytes)) throw new TypeError('source must be bytes');
  if (bytes.length > MAX_SOURCE_BYTES) throw new RangeError('source exceeds the 16 MiB parser limit');
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new TypeError('invalid UTF-8 source');
  return text;
}

// Only synchronous detector batches opt in. Never cache scope, suppressions,
// findings or a project graph. The same Buffer may be edited between calls.
const batches = new WeakMap();
export function sharedReceivers(bytes, filename, scope, build) {
  const batch = batches.get(bytes);
  if (!batch || !scope) return build();
  const prior = batch.receivers;
  if (prior && prior.scope === scope && prior.filename === filename && batch.snapshot?.equals(bytes) &&
      prior.value.source === batch.model.source) return prior.value;
  const value = build();
  batch.receivers = { scope, filename, value };
  return value;
}
export function resetReceivers(bytes) {
  const batch = batches.get(bytes);
  if (batch) batch.receivers = undefined;
}
export function withSharedSource(bytes, run, index, models) {
  const saved = active;
  active = undefined;
  const previous = batches.get(bytes);
  batches.set(bytes, { index, models });
  try { return run(); }
  finally {
    active = saved;
    if (previous) batches.set(bytes, previous);
    else batches.delete(bytes);
  }
}

// The compiler host contains exactly the supplied source. It never consults
// tsconfig, imports, dependencies or executable configuration in the project.
// One scan owns this pool. Limit retained programs even if an import graph
// is large. An exact text match is required across independent byte copies.
export function createSourcePool() {
  const entries = new Map();
  let remaining = 2 * 1024 * 1024;
  return (text, canonical, size) => {
    const prior = entries.get(canonical);
    if (prior && prior.text === text) return prior;
    const model = parseSource(text, canonical);
    if (!prior && size <= remaining && entries.size < 256) {
      remaining -= size;
      entries.set(canonical, model);
    }
    return model;
  };
}

function copyModel(model) {
  return { ...model, diagnostics: model.diagnostics.map(item => ({ ...item })) };
}

export function sourceModel(bytes, filename, models) {
  const batch = batches.get(bytes);
  if (batch?.snapshot && batch.filename === filename && batch.snapshot.equals(bytes)) return copyModel(batch.model);
  const text = validateSourceBytes(bytes);
  const canonical = path.resolve(filename);
  if (!batch) return models ? copyModel(models(text, canonical, bytes.length)) : parseSource(text, canonical);
  if (batch.canonical !== canonical || batch.model.text !== text) {
    const model = batch.models ? batch.models(text, canonical, bytes.length) : parseSource(text, canonical);
    if (batch.index && !model.diagnostics.length) hints.set(model.source, batch.index);
    batch.canonical = canonical;
    batch.model = model;
    batch.filename = filename;
    batch.snapshot = bytes.length <= 1024 * 1024 ? Buffer.from(bytes) : undefined;
  }
  return copyModel(batch.model);
}

function parseSource(text, canonical) {
  const options = { noLib: true, noResolve: true, allowJs: true, checkJs: false,
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext };
  // TypeScript normalizes Windows drive paths to forward slashes before host lookup.
  const compilerPath = process.platform === 'win32' ? canonical.replaceAll('\\', '/') : canonical;
  const source = ts.createSourceFile(compilerPath, text, options.target, true);
  const host = {
    getSourceFile: name => name === compilerPath ? source : undefined,
    getDefaultLibFileName: () => '', writeFile: () => { throw new Error('read-only host'); },
    getCurrentDirectory: () => path.dirname(canonical), getDirectories: () => [],
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n', fileExists: name => name === compilerPath,
    readFile: name => name === compilerPath ? text : undefined,
  };
  const program = ts.createProgram([compilerPath], options, host);
  const errors = program.getSyntacticDiagnostics(source);
  return { source, checker: program.getTypeChecker(), text,
    diagnostics: errors.map(item => ({ code: 'parse-invalid', start: item.start, length: item.length,
      message: ts.flattenDiagnosticMessageText(item.messageText, '\n') })) };
}

// If an arithmetic expression completes, its result is a primitive,
// even when + concatenates strings. It cannot supply an options object.
// Never infer a numeric coordinate, selector, or receiver type from this.
const arithmeticOperators = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken]);
export function arithmeticValue(node) {
  return ts.isBinaryExpression(node) && arithmeticOperators.has(node.operatorToken.kind) ||
    ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusToken || node.operator === ts.SyntaxKind.MinusToken);
}

export function unwrap(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) {
    node = node.expression;
  }
  return node;
}

export function literalString(node) {
  node = unwrap(node);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalString(node.left), right = literalString(node.right);
    if (left !== null && right !== null) return left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let result = node.head.text;
    for (const span of node.templateSpans) {
      const part = literalString(span.expression);
      if (part === null) return null;
      result += part + span.literal.text;
    }
    return result;
  }
  return null;
}

// Direct non-optional property access only; unlike member(), this never accepts computed access.
export function dot(node) {
  node = unwrap(node);
  return ts.isPropertyAccessExpression(node) && !node.questionDotToken
    ? { object: node.expression, name: node.name.text } : null;
}

export function member(node) {
  node = unwrap(node);
  if (ts.isPropertyAccessExpression(node)) return { object: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && node.argumentExpression) return { object: node.expression, name: literalString(node.argumentExpression) };
  return null;
}

// Reuse only the active file's validated pre-order, never an arbitrary subtree.
let active;
export function walk(node, visit) {
  if (active && node === active.source) {
    for (const item of active.nodes) visit(item);
    return;
  }
  visitTree(node, visit);
}
function visitTree(node, visit) {
  visit(node);
  ts.forEachChild(node, child => visitTree(child, visit));
}

// Only the npm entry point installs a provider. A rejected batch cannot
// suppress a diagnostic or change a project's completeness.
let provider;
export function setCallIndexProvider(run) { provider = run; }
export function prepareCallIndexes(sources) {
  try { return provider?.(sources) ?? new Map(); }
  catch { return new Map(); }
}

const hints = new WeakMap();
const callsBySource = new WeakMap();
function directSoft(node) {
  const callee = unwrap(node.expression);
  return ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && callee.name.text === 'soft';
}

const methodKinds = new Map(Object.entries({"wait": 4, "waitForTimeout": 4, "goto": 5, "waitForURL": 5, "reload": 5, "goBack": 5, "goForward": 5, "waitForLoadState": 5, "getByRole": 6, "getByLabel": 6, "getByPlaceholder": 6, "findByRole": 6, "click": 7, "dblclick": 7, "tap": 7, "fill": 7, "clear": 7, "type": 7, "press": 7, "pressSequentially": 7, "check": 7, "uncheck": 7, "setChecked": 7, "selectOption": 7, "setInputFiles": 7, "hover": 7, "focus": 7, "dragTo": 7, "drop": 7, "dispatchEvent": 7, "scrollIntoViewIfNeeded": 7, "selectText": 7, "serial": 8, "configure": 8}));
function methodKind(node) {
  if (node.questionDotToken) return 0;
  const callee = unwrap(node.expression);
  if (ts.isElementAccessExpression(callee)) return 3;
  if (!ts.isPropertyAccessExpression(callee)) return 1;
  const name = callee.name.text;
  if (!callee.questionDotToken && name === 'soft') return 2;
  return methodKinds.get(name) ?? (/^to[A-Z]/.test(name) ? 9 : 1);
}

export function walkMethodCalls(source, kind, visit) {
  const calls = callsFor(source);
  for (const node of calls.buckets?.[kind] ?? calls.direct) visit(node);
}

// Require agreement on every span, order and bucket before trusting a
// native index. Otherwise use the complete TypeScript traversal for this file.
function callsFor(source) {
  const previous = callsBySource.get(source);
  if (previous) return previous;
  const all = [];
  const nodes = [];
  walk(source, node => {
    if (nodes.length <= 65536) nodes.push(node);
    if (ts.isCallExpression(node)) all.push(node);
  });
  const hint = hints.get(source);
  hints.delete(source);
  const rows = hint?.rows;
  const accepted = Array.isArray(rows) && rows.length === all.length && all.every((node, i) => {
    const row = rows[i];
    return Array.isArray(row) && row.length === 3 && row[0] === node.getStart(source) &&
      row[1] === node.end && row[2] === methodKind(node);
  });
  const direct = all.filter((node, i) => accepted ? rows[i][2] !== 0 : !node.questionDotToken);
  const soft = accepted ? all.filter((_, i) => rows[i][2] === 2) : direct.filter(directSoft);
  if (accepted && nodes.length <= 65536) active = {source, nodes};
  const buckets = accepted ? Array.from({length:10}, () => []) : null;
  if (buckets) {
    for (let i = 0; i < rows.length; i++) {
      const kind = rows[i][2];
      if (kind === 3) {
        for (let k = 4; k <= 9; k++) buckets[k].push(all[i]);
      } else if (kind >= 4) buckets[kind].push(all[i]);
    }
  }
  const calls = { all, direct, soft, buckets };
  callsBySource.set(source, calls);
  if (hint) hint.record?.(accepted);
  return calls;
}

export function walkCalls(source, visit) {
  for (const node of callsFor(source).all) visit(node);
}
export function walkDirectCalls(source, visit) {
  for (const node of callsFor(source).direct) visit(node);
}
export function walkSoftCalls(source, visit) {
  for (const node of callsFor(source).soft) visit(node);
}

// Explicit standard object-mutation shapes only. A locally shadowed Object or
// Reflect may still mutate its target, so it cannot establish immutability.
// This is a conservative invalidation guard, not proof of builtin identity.
export function objectMutationTarget(node) {
  if (!ts.isCallExpression(node)) return null;
  const access = member(node.expression);
  if (!access) return null;
  const object = unwrap(access.object);
  if (!ts.isIdentifier(object)) return null;
  const arity = object.text === 'Object' ? {
    assign: 2, defineProperty: 3, defineProperties: 2, setPrototypeOf: 2,
  } : object.text === 'Reflect' ? {
    set: 3, deleteProperty: 2, defineProperty: 3, setPrototypeOf: 2,
  } : {};
  return Object.hasOwn(arity, access.name) && node.arguments.length >= arity[access.name]
    ? node.arguments[0] : null;
}

// One mutation index per parsed file and checker: every write site and alias
// edge is resolved once, and each query is a lookup. A checker owns some
// symbols (arguments, globalThis, undefined), so facts resolved through one
// checker never answer for another. A source model is immutable for one
// analysis; weak ownership releases the index with its AST. No provenance or
// depth verdict is stored here.
//
// Same-file aliases can mutate a shared object through a different symbol.
// Track explicit declarations and simple assignments; no project code or
// inferred call results. Edges describe possible object sharing, not binding
// writes: rebinding an alias alone must not invalidate the original binding.
const mutationIndexes = new WeakMap();
function mutationIndex(source, checker) {
  let byChecker = mutationIndexes.get(source);
  if (!byChecker) mutationIndexes.set(source, byChecker = new WeakMap());
  let index = byChecker.get(checker);
  if (index) return index;
  // Binding writes seen without and with property sites, owners of a plain
  // `binding.<name> = value` assignment, and owners of any other property write.
  const plain = new Set(), direct = new Set(), named = new Map(), otherOwners = new Set();
  const parents = new Map();
  function component(symbol) {
    let root = symbol;
    while (parents.has(root)) root = parents.get(root);
    while (parents.has(symbol)) { const next = parents.get(symbol); parents.set(symbol, root); symbol = next; }
    return root;
  }
  function link(left, right) {
    if (!left || !right || left === right) return;
    const a = component(left), b = component(right);
    if (a !== b) parents.set(a, b);
  }
  function rootSymbol(node) {
    node = unwrap(node);
    while (member(node)) node = unwrap(member(node).object);
    return ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : null;
  }
  // Binding identity, including assignment patterns, matters more than
  // spelling. An unresolved name is recorded as undefined, as a query for an
  // unresolved symbol has always matched it.
  // Without `owners`, property and element targets are not followed.
  function collect(node, bindings, owners, property = false) {
    node = unwrap(node);
    if (ts.isIdentifier(node)) (property ? owners : bindings).add(checker.getSymbolAtLocation(node));
    else if (owners && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) collect(node.expression, bindings, owners, true);
    else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(entry => collect(entry, bindings, owners));
    else if (ts.isObjectLiteralExpression(node)) for (const entry of node.properties) {
      if (ts.isShorthandPropertyAssignment(entry)) bindings.add(checker.getShorthandAssignmentValueSymbol(entry));
      else if (ts.isPropertyAssignment(entry)) collect(entry.initializer, bindings, owners);
      else if (ts.isSpreadAssignment(entry)) collect(entry.expression, bindings, owners);
    }
  }
  function target(node) {
    collect(node, plain, null);
    collect(node, direct, otherOwners);
  }
  walk(source, node => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      collect(node.left, plain, null);
      const left = unwrap(node.left);
      if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left) &&
          !left.questionDotToken && ts.isIdentifier(unwrap(left.expression))) {
        const owner = checker.getSymbolAtLocation(unwrap(left.expression));
        if (!named.has(owner)) named.set(owner, new Set());
        named.get(owner).add(left.name.text);
      } else collect(node.left, direct, otherOwners);
      if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(left)) {
        link(checker.getSymbolAtLocation(left), rootSymbol(node.right));
      }
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) target(node.operand);
    if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) target(node.initializer);
    if (ts.isDeleteExpression(node)) collect(node.expression, direct, otherOwners);
    const mutated = objectMutationTarget(node);
    if (mutated) collect(mutated, direct, otherOwners, true);
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    const original = rootSymbol(node.initializer);
    if (ts.isIdentifier(node.name)) link(checker.getSymbolAtLocation(node.name), original);
    else if (ts.isObjectBindingPattern(node.name)) {
      for (const entry of node.name.elements) if (ts.isIdentifier(entry.name) && !entry.dotDotDotToken && !entry.initializer) {
        link(checker.getSymbolAtLocation(entry.name), original);
      }
    }
  });
  // Per alias component: a property write of any shape, a property write
  // other than a plain named assignment, and how many members have the latter.
  const written = new Set(), other = new Set(), plainOwners = new Map();
  for (const symbol of otherOwners) { written.add(component(symbol)); other.add(component(symbol)); }
  for (const symbol of named.keys()) {
    const root = component(symbol);
    written.add(root);
    plainOwners.set(root, (plainOwners.get(root) ?? 0) + 1);
  }
  index = { plain, direct, named, written, other, plainOwners, component };
  byChecker.set(checker, index);
  return index;
}

// This deliberately treats any write in the file as unresolved provenance.
export function isWritten(source, checker, symbol, { properties = false, propertyOnly = false } = {}) {
  const index = mutationIndex(source, checker);
  if (!properties) return !propertyOnly && index.plain.has(symbol);
  return !propertyOnly && index.direct.has(symbol) || index.written.has(index.component(symbol));
}

// Every write to `symbol` or a property alias of it is a plain
// `symbol.<name> = value` assignment on the binding itself: the property
// names written, or null for any other write (reassignment, computed or
// compound writes, deletes, Object.assign-style mutation, alias writes).
export function propertyWriteNames(source, checker, symbol) {
  const index = mutationIndex(source, checker);
  if (index.plain.has(symbol) || index.direct.has(symbol)) return null;
  const root = index.component(symbol), own = index.named.get(symbol);
  if (index.other.has(root) || (index.plainOwners.get(root) ?? 0) > (own ? 1 : 0)) return null;
  return new Set(own);
}

// Playwright Test's two official entrypoints: the same API and objects.
export const PLAYWRIGHT_TEST_MODULES = new Set(['@playwright/test', 'playwright/test']);

export { ts };
