// SPDX-License-Identifier: Apache-2.0
// Raw candidate-only #6/#10a slice; caller owns JUSTIFIED and deduplication.
// #6 proves an unshadowed document spelling in an E2E file, not whether a
// framework API can replace the query. Browser document aliases/window fields,
// POM return types and Cypress subject aliases are not claimed. Custom Cypress
// chains have explicit unresolved-subject evidence, never DOM identity proof.
// #10a still requires semantic review even with locator provenance.
import { createReceivers, UNPROVEN_MEMBER } from './receivers.mjs';
import { LOCATORS } from './summaries.mjs';
import { isWritten, member, unwrap, walkCalls, walk, ts } from './source.mjs';

const QUERIES = new Set(['querySelector', 'querySelectorAll', 'getElementById']);
const POSITIONAL = new Set(['nth', 'first', 'last']);
const CY_ROOTS = new Set(['get', 'contains']);
const CY_STEPS = new Set(['find', 'filter', 'first', 'last', 'eq']);
const CY_UNPROVEN_ORIGINS = new Set(['wrap', 'task', 'then', 'invoke', 'its', 'request',
  'wait', 'fixture', 'readFile', 'exec', 'window', 'document', 'location', 'url', 'title']);

// Cypress first/last accept only Loggable/Timeoutable options. Keep dynamic
// option values unresolved: a getter or spread can change the call at runtime.
function cypressPositionOptions(call) {
  if (call.arguments.length !== 1) return false;
  const options = unwrap(call.arguments[0]);
  if (!ts.isObjectLiteralExpression(options)) return false;
  const seen = new Set();
  for (const entry of options.properties) {
    if (!ts.isPropertyAssignment(entry) ||
        !(ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name))) return false;
    const name = entry.name.text, value = unwrap(entry.initializer);
    if (seen.has(name) || name === 'log' && value.kind !== ts.SyntaxKind.TrueKeyword && value.kind !== ts.SyntaxKind.FalseKeyword ||
        name === 'timeout' && !ts.isNumericLiteral(value) || !['log', 'timeout'].includes(name)) return false;
    seen.add(name);
  }
  return true;
}

export function domQueries(bytes, filename, { scope } = {}) {
  const receivers = createReceivers(bytes, filename, { scope });
  const { source, checker } = receivers;
  const findings = [], diagnostics = [...receivers.diagnostics];
  if (diagnostics.length) return { findings, diagnostics };
  if (!scope) return { findings, diagnostics: [{ message: 'pinned scope is required for DOM query provenance' }] };
  const context = scope.framework(filename);
  function diagnostic(node, message) {
    const start = node.getStart(source);
    diagnostics.push({ start, length: node.end - start, message });
  }
  function record(patternId, node, evidence) {
    const start = node.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId, severity: 'P1', disposition: 'candidate', origin: 'ast',
      file: filename, line: position.line + 1, column: position.character + 1, start, end: node.end,
      ...(evidence ? { evidence } : {}) });
  }
  let documentWritten = false;
  walk(source, node => {
    let target;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) target = node.left;
    if (ts.isDeleteExpression(node)) target = node.expression;
    if (!target) return;
    let root = unwrap(target), access;
    while ((access = member(root))) root = unwrap(access.object);
    if (ts.isIdentifier(root) && root.text === 'document' && !checker.getSymbolAtLocation(root)) documentWritten = true;
  });
  // Candidate evidence follows an exact source chain with a proven cy root.
  // Unknown command names do not establish a DOM subject. Explicit subject
  // replacements remain diagnostics rather than new positional candidates.
  function cypressSubject(node) {
    node = unwrap(node);
    const calls = [];
    let head = node, access;
    while (ts.isCallExpression(head) && (access = member(head.expression))) {
      calls.unshift({ node: head, access });
      head = unwrap(access.object);
    }
    if (!calls.length || !ts.isIdentifier(head) || head.text !== 'cy') return null;
    const proof = scope.cypressGlobal(filename, head);
    if (!proof.complete) { diagnostic(head, proof.reasons.join('; ')); return 'unsupported'; }
    if (proof.kind !== 'cypress-runtime') return null;
    if (calls.some(({ node: call }) => call.questionDotToken || call.expression.questionDotToken ||
        !ts.isPropertyAccessExpression(unwrap(call.expression)) || call.arguments.some(ts.isSpreadElement))) {
      diagnostic(node, 'optional, computed or spread Cypress subject is outside this slice'); return 'unsupported';
    }
    // Only a literal numeric wait proves a delay rather than an alias subject.
    // Alias and dynamic waits remain unresolved before a subsequent query.
    const subjectCalls = calls.length > 1 && calls[0].access.name === 'wait' &&
      calls[0].node.arguments.length > 0 && ts.isNumericLiteral(unwrap(calls[0].node.arguments[0])) &&
      CY_ROOTS.has(calls[1].access.name) ? calls.slice(1) : calls;
    if (subjectCalls.some(({ access: item }) => CY_UNPROVEN_ORIGINS.has(item.name))) {
      diagnostic(node, 'Cypress subject producer is outside the bounded DOM chain'); return 'unsupported';
    }
    return subjectCalls.every(({ access: item }, index) => (index === 0 ? CY_ROOTS : CY_STEPS).has(item.name))
      ? 'locator' : 'unresolved';
  }
  function locatorQuery(node) {
    if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments ||
        node.arguments.length < 1 || node.arguments.length > 2 || node.arguments.some(ts.isSpreadElement)) return null;
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken ||
        !LOCATORS.has(callee.name.text) || callee.name.text === 'frameLocator' ||
        (callee.name.text === 'getByTestId' && node.arguments.length !== 1)) return null;
    return callee;
  }
  // Keep the query attached to its original parameter. Do not infer a
  // Locator from a filter method or look through arbitrary option objects.
  function knownFilter(node) {
    if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments ||
        node.arguments.length !== 1 || !ts.isPropertyAccessExpression(node.expression) ||
        node.expression.questionDotToken || node.expression.name.text !== 'filter' ||
        !ts.isCallExpression(node.expression.expression)) return false;
    const options = node.arguments[0];
    if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false;
    const prop = options.properties[0];
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) return false;
    if (['has', 'hasNot'].includes(prop.name.text)) {
      const outer = locatorQuery(node.expression.expression), inner = locatorQuery(prop.initializer);
      if (!outer || !inner || !ts.isIdentifier(outer.expression) || !ts.isIdentifier(inner.expression)) return false;
      const owner = checker.getSymbolAtLocation(outer.expression);
      return Boolean(owner && owner === checker.getSymbolAtLocation(inner.expression));
    }
    if (!['hasText', 'hasNotText'].includes(prop.name.text)) return false;
    const text = prop.initializer;
    if (ts.isStringLiteralLike(text) || ts.isRegularExpressionLiteral(text)) return true;
    if (!ts.isIdentifier(text)) return false;
    const symbol = checker.getSymbolAtLocation(text), defs = symbol?.declarations;
    const param = defs?.length === 1 && defs[0];
    return Boolean(param && ts.isParameter(param) && ts.isIdentifier(param.name) &&
      !param.questionToken && !param.dotDotDotToken && param.type?.kind === ts.SyntaxKind.StringKeyword &&
      !isWritten(source, checker, symbol));
  }
  function simpleQuery(node, filtered = knownFilter(node)) {
    const outer = filtered ? node.expression.expression : node;
    const query = locatorQuery(outer);
    function simpleSelector(call) {
      const [arg] = call.arguments;
      return call.arguments.length === 1 &&
        (ts.isStringLiteralLike(arg) || ts.isIdentifier(arg) || ts.isRegularExpressionLiteral(arg));
    }
    if (!query || !simpleSelector(outer)) return null;
    if (filtered) {
      const inner = node.arguments[0].properties[0].initializer;
      if (ts.isCallExpression(inner) && !simpleSelector(inner)) return null;
    }
    if (!ts.isIdentifier(query.expression)) return null;
    return query.expression;
  }
  // The filter shape and the lifetime of the result are separate proofs.
  // Only the positional detector can consume this type-level evidence.
  function filteredAlias(id) {
    if (!ts.isIdentifier(id)) return false;
    const binding = checker.getSymbolAtLocation(id);
    const decl = binding?.declarations?.length === 1 && binding.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer ||
        !(decl.parent.flags & ts.NodeFlags.Const) || decl.end >= id.getStart(source)) return false;
    const filter = unwrap(decl.initializer);
    if (!knownFilter(filter)) return false;
    const owner = simpleQuery(filter, true);
    if (!owner || !receivers.stablePrototypes()) return false;
    const fn = ts.getContainingFunction(id);
    const root = checker.getSymbolAtLocation(owner);
    const param = root?.declarations?.length === 1 && root.declarations[0];
    if (!fn || !param || !ts.isParameter(param) || param.parent !== fn || !ts.isIdentifier(param.name) ||
        !param.type || param.initializer || param.dotDotDotToken || param.questionToken ||
        !ts.isVariableStatement(decl.parent.parent) || decl.parent.parent.parent !== fn.body ||
        isWritten(source, checker, binding, {properties: true}) ||
        isWritten(source, checker, root, {properties: true})) return false;
    const proof = receivers.expression(owner);
    if (!proof.complete || !['page-type', 'locator-type'].includes(proof.kind)) return false;
    const inner = filter.arguments[0].properties[0].initializer;
    const nested = ts.isCallExpression(inner) && inner.expression.expression;
    let safe = true;
    walk(fn, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === param.name || ref === decl.name ||
          ref === owner || ref === nested || ref === id) return;
      if (ref.text === 'arguments') { safe = false; return; }
      const access = ref.parent;
      const symbol = ts.isShorthandPropertyAssignment(access)
        ? checker.getShorthandAssignmentValueSymbol(access) : checker.getSymbolAtLocation(ref);
      if (symbol === root) safe = false;
      if (symbol !== binding) return;
      // A direct count can bound the index without exporting the Locator.
      safe = ts.getContainingFunction(ref) === fn && ref.pos >= decl.end &&
        ts.isPropertyAccessExpression(access) && access.expression === ref && !access.questionDotToken &&
        access.name.text === 'count' && ts.isCallExpression(access.parent) && access.parent.expression === access &&
        !access.parent.questionDotToken && !access.parent.typeArguments && !access.parent.arguments.length;
    });
    return safe;
  }
  // A suite-local hook may leave its Page type known even though the
  // query result is unresolved. Require the setup proof at this use site.
  function scopedHookQuery(node) {
    const owner = simpleQuery(node);
    if (!owner) return false;
    const page = receivers.expression(owner);
    return page.complete && page.kind === 'page-type' && receivers.hookPositionPage(owner);
  }
  // A locator query on an unmodified Page or Locator parameter carries type-only
  // evidence, just like an explicitly annotated Locator. Never infer a
  // runtime binding, or expose this narrow hint to other detectors.
  function positionalOwner(node) {
    const value = receivers.expression(node);
    // A parameter property is initialized on entry to the constructor
    // body. Other class methods stay with the POM review detector.
    if (!value.complete && value.reasons.length === 1 && UNPROVEN_MEMBER.has(value.reasons[0]) &&
        receivers.classLocatorHint(node, true))
      return { complete: true, kind: 'locator-type', fromTypedQuery: true };
    if (value.complete || value.reasons.length !== 1 ||
        !['unsupported provenance-producing call', 'mutable or unsupported destructured provenance', 'mutable receiver binding'].includes(value.reasons[0])) return value;
    if (value.reasons[0] === 'unsupported provenance-producing call' && receivers.helperWorkerLocatorHint(node))
      return { complete: true, kind: 'locator-type', fromTypedQuery: true };
    if (value.reasons[0] === 'unsupported provenance-producing call' && scopedHookQuery(node))
      return { complete: true, kind: 'locator-type', fromTypedQuery: true, fromHook: true };
    const worker = value.reasons[0] === 'mutable or unsupported destructured provenance';
    if (worker) {
      if (receivers.workerLocatorHint(node))
        return { complete: true, kind: 'locator-type', fromTypedQuery: true };
      const query = locatorQuery(node);
      const type = receivers.destructuredQueryType(query ? query.expression : node);
      return type === 'locator-type' || query && type === 'page-type'
        ? { complete: true, kind: 'locator-type', fromTypedQuery: true, fromBinding: true } : value;
    }
    const hooked = value.reasons[0] === 'mutable receiver binding';
    if (hooked) return receivers.hookLocatorHint(node)
      ? { complete: true, kind: 'locator-type', fromTypedQuery: true } : value;
    if (filteredAlias(node))
      return { complete: true, kind: 'locator-type', fromTypedQuery: true, fromFilter: true };
    const outer = locatorQuery(node);
    const filter = outer ? outer.expression : node;
    if (knownFilter(filter)) {
      node = filter.expression.expression;
      // A pinned helper summary has already checked every return against
      // this call's arguments. Preserve its type-only status through a filter.
      if (!outer && ts.isIdentifier(node.expression) && !node.questionDotToken &&
          !node.arguments.some(ts.isSpreadElement) && scope?.called?.(filename, node)) {
        const owner = receivers.expression(node);
        if (owner.complete && owner.kind === 'locator-type')
          return { ...owner, fromTypedQuery: true };
      }
    }
    // The receiver check above also rejects writes to the alias.
    if (ts.isIdentifier(node)) {
      const alias = checker.getSymbolAtLocation(node);
      const decl = alias?.declarations?.length === 1 && alias.declarations[0];
      if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const) ||
          !ts.isIdentifier(decl.name) || !decl.initializer) return value;
      node = unwrap(decl.initializer);
    }
    const callee = locatorQuery(node);
    if (!callee) return value;
    if (!ts.isIdentifier(callee.expression)) return value;
    const symbol = checker.getSymbolAtLocation(callee.expression);
    const parameter = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!parameter || !ts.isParameter(parameter) || !parameter.type || parameter.questionToken ||
        parameter.dotDotDotToken || parameter.initializer || !ts.isIdentifier(parameter.name)) return value;
    const owner = receivers.expression(callee.expression);
    return owner.complete && ['page-type', 'locator-type'].includes(owner.kind)
      ? { complete: true, kind: 'locator-type', fromTypedQuery: true } : value;
  }
  walkCalls(source, node => {
    const access = member(node.expression);
    if (!access) return;
    if (QUERIES.has(access.name)) {
      const object = unwrap(access.object);
      if (!ts.isIdentifier(object) || object.text !== 'document') {
        if (member(object)?.name === 'document') diagnostic(node, 'document property provenance is outside this bounded detector');
        return;
      }
      if (checker.getSymbolAtLocation(object)) return;
      if (!context.complete) { diagnostic(node, context.reasons.join('; ')); return; }
      if (!context.frameworks.length) return;
      if (documentWritten || node.questionDotToken || node.expression.questionDotToken ||
          !ts.isPropertyAccessExpression(unwrap(node.expression))) {
        diagnostic(node, 'mutated, optional or computed document query is outside this slice'); return;
      }
      record('#6', node);
    } else if (POSITIONAL.has(access.name)) {
      // Playwright Locator first/last take no arguments. Cypress accepts a
      // bounded literal options object; unrelated `.first(value)` stays out.
      const cypress = cypressSubject(access.object);
      const cypressOptions = access.name !== 'nth' && cypress && cypress !== 'unsupported' &&
        cypressPositionOptions(node);
      if (access.name !== 'nth' && node.arguments.length !== 0 && !cypressOptions) {
        const value = positionalOwner(access.object);
        if (cypress && cypress !== 'unsupported' || value.complete && ['locator', 'locator-type'].includes(value.kind))
          diagnostic(node, 'optional, computed or unsupported positional call shape');
        return;
      }
      if (cypress === 'unsupported') return;
      let hint;
      if (!cypress) {
        const value = positionalOwner(access.object);
        if (value.fromBinding) hint = 'typed-destructured-query';
        if (value.fromHook) hint = 'hook-locator-query';
        if (value.fromFilter) hint = 'typed-filtered-query';
        if (!value.complete && value.reasons.length === 1 && value.reasons[0] === 'mutable receiver binding' &&
            receivers.hookObjectPositionHint(access.object, node)) {
          record('#10a', node, { kind: 'hook-object-query',
            requirements: ['verify-runtime-binding', 'verify-positional-selection-intent'] });
          return;
        }
        if (!value.complete) { diagnostic(access.object, value.reasons.join('; ')); return; }
        if (!['locator', 'locator-type'].includes(value.kind)) return;
        if (value.fromTypedQuery && (node.typeArguments || access.name === 'nth' && node.arguments.length !== 1)) {
          diagnostic(node, 'unsupported positional call shape'); return;
        }
      }
      if (node.questionDotToken || node.expression.questionDotToken ||
          !ts.isPropertyAccessExpression(unwrap(node.expression)) ||
          node.arguments.some(ts.isSpreadElement) ||
          (access.name !== 'nth' && node.arguments.length !== 0 && !cypressOptions)) {
        diagnostic(node, 'optional, computed or unsupported positional call shape'); return;
      }
      record('#10a', node, hint ? {
        kind: hint,
        requirements: ['verify-runtime-binding', 'verify-positional-selection-intent'],
      } : cypress === 'unresolved' ? {
        kind: 'unresolved-cypress-subject',
        requirements: ['verify-cypress-command-subject', 'verify-positional-selection-intent'],
      } : undefined);
    }
  });
  return { findings, diagnostics };
}
