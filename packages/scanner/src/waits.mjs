// SPDX-License-Identifier: Apache-2.0
// Bounded raw #9/#9b slice. Suppression, full Page lineage and tier dedupe are
// intentionally caller responsibilities; this is not a standalone verdict.
import { member, unwrap, walk, isWritten, ts, PLAYWRIGHT_TEST_MODULES } from './source.mjs';
import { createReceivers } from './receivers.mjs';

// Common fixed-duration units (`2 * 1000`, `1000 + 500`) are still sleeps.
// Resolve same-file immutable const aliases as well, but never parameters,
// imports, coercion, calls or mutable bindings. Shared depth/work budgets bound
// both long alias chains and repeatedly expanded arithmetic trees.
function fixedDuration(node, source, checker, state = { remaining: 128, seen: new Set() }, depth = 0) {
  node = unwrap(node);
  if (depth > 16 || --state.remaining < 0) return null;
  if (ts.isNumericLiteral(node)) {
    const value = Number(node.text);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (ts.isIdentifier(node)) {
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) ||
        declaration.getSourceFile() !== source || !declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || declaration.end > node.getStart(source) ||
        state.seen.has(symbol) || isWritten(source, checker, symbol)) return null;
    state.seen.add(symbol);
    const value = fixedDuration(declaration.initializer, source, checker, state, depth + 1);
    state.seen.delete(symbol);
    return value;
  }
  if (!ts.isBinaryExpression(node) ||
      ![ts.SyntaxKind.PlusToken, ts.SyntaxKind.AsteriskToken].includes(node.operatorToken.kind)) return null;
  const left = fixedDuration(node.left, source, checker, state, depth + 1);
  const right = fixedDuration(node.right, source, checker, state, depth + 1);
  if (left === null || right === null) return null;
  const value = node.operatorToken.kind === ts.SyntaxKind.PlusToken ? left + right : left * right;
  return Number.isFinite(value) ? value : null;
}

export function waits(bytes, filename, { scope } = {}) {
  const receivers = createReceivers(bytes, filename, { scope });
  if (receivers.diagnostics.length) return { findings: [], diagnostics: receivers.diagnostics };
  if (!scope) return { findings: [], diagnostics: [{ message: 'pinned project scope is required for wait provenance' }] };
  const { source, checker } = receivers;
  const findings = [], diagnostics = [];
  function diagnostic(node, message) {
    const start = node.getStart(source);
    diagnostics.push({ start, length: node.end - start, message });
  }
  function fixturePage(node) {
    const value = receivers.expression(node);
    if (!value.complete) diagnostic(node, value.reasons.join('; '));
    return value.complete ? value.kind : null;
  }
  function declaredPageType(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return false;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const) ||
        !declaration.parent.parent.modifiers?.some(item => item.kind === ts.SyntaxKind.DeclareKeyword) ||
        isWritten(source, checker, symbol, { properties: true })) return false;
    const type = declaration.type;
    if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) || type.typeArguments?.length) return false;
    const definitions = checker.getSymbolAtLocation(type.typeName)?.declarations;
    if (definitions?.length !== 1 || !ts.isImportSpecifier(definitions[0])) return false;
    const imported = definitions[0], statement = imported.parent.parent.parent;
    return ts.isImportDeclaration(statement) && PLAYWRIGHT_TEST_MODULES.has(statement.moduleSpecifier.text) &&
      (imported.propertyName || imported.name).text === 'Page';
  }
  walk(source, node => {
    if (!ts.isCallExpression(node) || node.questionDotToken) return;
    const access = member(node.expression);
    if (!access || node.expression.questionDotToken) return;
    let patternId, disposition = 'confirmed';
    if (access.name === 'waitForTimeout') {
      const kind = fixturePage(access.object);
      if (kind === 'page') patternId = '#9';
      else if (kind === 'page-type' || declaredPageType(access.object)) {
        patternId = '#9'; disposition = 'candidate';
      }
    }
    else if (access.name === 'wait' && ts.isIdentifier(unwrap(access.object)) &&
      unwrap(access.object).text === 'cy' && node.arguments.length) {
      const provenance = scope.cypressGlobal(filename, access.object);
      if (!provenance.complete) diagnostic(access.object, provenance.reasons.join('; '));
      if (provenance.kind !== 'cypress-runtime' || !provenance.complete) return;
      const value = unwrap(node.arguments[0]);
      if (ts.isNumericLiteral(value) || fixedDuration(value, source, checker) !== null) patternId = '#9b';
      else if (ts.isIdentifier(value) && node.arguments.length === 1) { patternId = '#9b'; disposition = 'candidate'; }
    }
    if (!patternId) return;
    const start = node.expression.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId, severity: 'P1', disposition, origin: 'ast', file: filename,
      line: position.line + 1, column: position.character + 1, start, end: node.expression.end,
      ...(patternId === '#9' && disposition === 'candidate' ? { evidence: { kind: 'unresolved-page',
        requirements: ['verify-runtime-binding', 'verify-required-test-outcome'] } } : {}) });
  });
  return { findings, diagnostics };
}
