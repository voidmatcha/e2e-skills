// SPDX-License-Identifier: Apache-2.0
import { isWritten, walk, ts } from './source.mjs';

export function failureCollector({ source, checker, expression, data, helperCalls, ambientError, ambientString }) {
  function quietKind(node) {
    const value = expression(node);
    return value.complete ? value.kind : 'unknown';
  }
  // A local collector appends a message. The assertion on the
  // collection is outside the branch. This proves only the branch body,
  // never that execution reaches the final assertion.
  const collectors = new Map();
  function appendOnly(branch) {
    const line = ts.isBlock(branch) && branch.statements.length === 1 ? branch.statements[0] : branch;
    if (!ts.isExpressionStatement(line) || !collectorCall(line)) return false;
    const message = line.expression.arguments[0];
    return ts.isStringLiteralLike(message) || ts.isTemplateExpression(message) &&
      message.templateSpans.every(span => measuredPart(span.expression, line));
  }
  // Never infer safety from template syntax alone. Allow local awaited
  // data, or a numeric field of a non-escaping Locator bounding box.
  function evaluated(call) {
    if (!ts.isCallExpression(call) || call.questionDotToken) return false;
    if (ts.isIdentifier(call.expression)) {
      const binding = checker.getSymbolAtLocation(call.expression);
      const fn = binding?.declarations?.length === 1 && binding.declarations[0];
      if (!fn || !ts.isFunctionDeclaration(fn) || fn.body?.statements.length !== 1 ||
          !helperCalls(fn)?.includes(call)) return false;
      const result = fn.body.statements[0];
      if (!ts.isReturnStatement(result) || !result.expression || !ts.isCallExpression(result.expression)) return false;
      call = result.expression;
    }
    return !call.questionDotToken && ts.isPropertyAccessExpression(call.expression) &&
      !call.expression.questionDotToken && call.expression.name.text === 'evaluate' &&
      ['page', 'locator'].includes(quietKind(call.expression.expression));
  }
  function measuredPart(part, line) {
    const field = ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      ts.isNumericLiteral(part.right) && ts.isPropertyAccessExpression(part.left) && part.left.questionDotToken &&
      ['x', 'y', 'width', 'height'].includes(part.left.name.text) && part.left;
    const id = field ? field.expression : part;
    if (!ts.isIdentifier(id)) return false;
    const symbol = checker.getSymbolAtLocation(id);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || decl.end >= line.pos ||
        ts.getContainingFunction(decl) !== ts.getContainingFunction(line) ||
        !decl.initializer || !ts.isAwaitExpression(decl.initializer) ||
        isWritten(source, checker, symbol, {properties: true})) return false;
    if (!field) return data(id) && evaluated(decl.initializer.expression);
    const call = decl.initializer.expression;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length ||
        !ts.isPropertyAccessExpression(call.expression) || call.expression.questionDotToken ||
        call.expression.name.text !== 'boundingBox' || quietKind(call.expression.expression) !== 'locator' ||
        !data(decl.initializer)) return false;
    let safe = true;
    walk(source, ref => {
      if (!safe || !ts.isIdentifier(ref) || ref === decl.name) return;
      const parent = ref.parent;
      if (ts.isShorthandPropertyAssignment(parent) && checker.getShorthandAssignmentValueSymbol(parent) === symbol)
        safe = false;
      if (checker.getSymbolAtLocation(ref) !== symbol) return;
      if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) return;
      // In a && box && b the box is tested, never handed to b.
      let use = ref;
      while (ts.isBinaryExpression(use.parent) &&
             use.parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        if (use.parent.left === use) return;
        use = use.parent;
      }
      safe = ts.isPropertyAccessExpression(parent) && parent.expression === ref &&
        ['x', 'y', 'width', 'height'].includes(parent.name.text);
    });
    return safe;
  }
  function collectorCall(line) {
    const call = line.expression;
    if (!call || !ts.isCallExpression(call) || call.questionDotToken || call.typeArguments ||
        !ts.isIdentifier(call.expression) || call.arguments.length !== 1) return false;
    const symbol = checker.getSymbolAtLocation(call.expression);
    const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
    const owner = ts.getContainingFunction(line);
    if (!owner || !owner.body || !ts.isBlock(owner.body) || !decl || !ts.isVariableDeclaration(decl) ||
        !ts.isIdentifier(decl.name) || !(decl.parent.flags & ts.NodeFlags.Const) ||
        decl.parent.parent.parent !== owner.body || decl.end >= line.getStart(source)) return false;
    if (!collectors.has(symbol)) collectors.set(symbol, isolatedCollector(decl, owner.body, symbol));
    return collectors.get(symbol);
  }
  function isolatedCollector(decl, body, symbol) {
    const fn = decl.initializer;
    if (!fn || !ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1 ||
        isWritten(source, checker, symbol, { properties: true })) return false;
    const param = fn.parameters[0], push = fn.body;
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken ||
        !ts.isCallExpression(push) || push.questionDotToken || push.arguments.length !== 1 ||
        !ts.isIdentifier(push.arguments[0]) || checker.getSymbolAtLocation(push.arguments[0]) !== checker.getSymbolAtLocation(param.name) ||
        !ts.isPropertyAccessExpression(push.expression) || push.expression.questionDotToken ||
        push.expression.name.text !== 'push' || !ts.isIdentifier(push.expression.expression)) return false;
    const list = push.expression.expression, binding = checker.getSymbolAtLocation(list);
    const init = binding?.declarations?.length === 1 && binding.declarations[0];
    if (!init || !ts.isVariableDeclaration(init) || !ts.isIdentifier(init.name) ||
        !(init.parent.flags & ts.NodeFlags.Const) || init.parent.parent.parent !== body ||
        init.end >= decl.getStart(source) || !init.initializer ||
        !ts.isArrayLiteralExpression(init.initializer) || init.initializer.elements.length) return false;
    const last = body.statements.at(-1);
    const matcher = ts.isExpressionStatement(last) && last.expression;
    if (!matcher || !ts.isCallExpression(matcher) || matcher.questionDotToken ||
        matcher.arguments.length !== 1 || !ts.isArrayLiteralExpression(matcher.arguments[0]) ||
        matcher.arguments[0].elements.length || !ts.isPropertyAccessExpression(matcher.expression) ||
        matcher.expression.questionDotToken || matcher.expression.name.text !== 'toEqual') return false;
    const check = matcher.expression.expression;
    const same = node => ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === binding;
    if (!ts.isCallExpression(check) || check.questionDotToken || !ts.isIdentifier(check.expression) ||
        quietKind(check.expression) !== 'expect' || ![1, 2].includes(check.arguments.length) ||
        !same(check.arguments[0])) return false;
    const join = check.arguments[1];
    if (join && (!ts.isCallExpression(join) || join.questionDotToken ||
        !ts.isPropertyAccessExpression(join.expression) || join.expression.questionDotToken ||
        join.expression.name.text !== 'join' || !same(join.expression.expression) ||
        join.arguments.length !== 1 || !ts.isStringLiteralLike(join.arguments[0]))) return false;
    let safe = true;
    walk(source, item => {
      if (!safe) return;
      if (ts.isWithStatement(item) || ts.isElementAccessExpression(item) && !ts.isNumericLiteral(item.argumentExpression) ||
          ts.isIdentifier(item) && ['eval', 'prototype', '__proto__', 'getPrototypeOf', 'globalThis'].includes(item.text)) safe = false;
      if (!ts.isIdentifier(item) || item === init.name || item === list ||
          item === check.arguments[0] || item === join?.expression.expression) return;
      if (same(item) || ts.isShorthandPropertyAssignment(item.parent) &&
          checker.getShorthandAssignmentValueSymbol(item.parent) === binding) safe = false;
    });
    return safe;
  }
  // Local propagation only. On a normal return this function must execute
  // the hard empty-list check. A throw while formatting or in cleanup also
  // leaves the function exceptionally. Do not infer how callers handle it.
  const normalPaths = new Map();
  function reportedCatch(clause) {
    if (clause.block.statements.length !== 1 || clause.parent.finallyBlock ||
        clause.variableDeclaration && !ts.isIdentifier(clause.variableDeclaration.name)) return false;
    const line = clause.block.statements[0], call = ts.isExpressionStatement(line) && line.expression;
    if (!call || !ts.isCallExpression(call) || call.arguments.length !== 1) return false;
    const owner = ts.getContainingFunction(clause);
    if (!owner || !ts.isFunctionDeclaration(owner) || owner.asteriskToken ||
        !owner.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    const message = call.arguments[0];
    if (!ts.isStringLiteralLike(message) && !(ts.isTemplateExpression(message) &&
        message.templateSpans.every(span => messagePart(span.expression, clause)))) return false;
    if (!collectorCall(line)) return false;
    for (let parent = clause.parent.parent; parent !== owner.body; parent = parent.parent) {
      if (ts.isTryStatement(parent) && !parent.catchClause) continue;
      if (!ts.isIfStatement(parent) && !ts.isBlock(parent)) return false;
    }
    if (normalPaths.has(owner)) return normalPaths.get(owner);
    let safe = true;
    function visit(item) {
      if (!safe || ts.isFunctionLike(item)) return;
      if (ts.isReturnStatement(item) || ts.isBreakStatement(item) || ts.isContinueStatement(item) ||
          ts.isIdentifier(item) && ['skip', 'fixme', 'exit', 'abort'].includes(item.text)) safe = false;
      ts.forEachChild(item, visit);
    }
    visit(owner.body);
    normalPaths.set(owner, safe);
    return safe;
  }

  function messagePart(node, clause) {
    if (ts.isIdentifier(node)) return true;
    const error = clause.variableDeclaration?.name;
    if (!error || !ts.isConditionalExpression(node)) return false;
    const caught = checker.getSymbolAtLocation(error);
    const same = item => caught && ts.isIdentifier(item) && checker.getSymbolAtLocation(item) === caught;
    const { condition, whenTrue, whenFalse } = node;
    if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword ||
        !same(condition.left) || !ts.isIdentifier(condition.right) || condition.right.text !== 'Error' ||
        !ambientError(condition.right) || !ts.isPropertyAccessExpression(whenTrue) ||
        whenTrue.questionDotToken || !same(whenTrue.expression) || whenTrue.name.text !== 'message' ||
        !ts.isCallExpression(whenFalse) || whenFalse.questionDotToken || whenFalse.arguments.length !== 1 ||
        !same(whenFalse.arguments[0]) || !ts.isIdentifier(whenFalse.expression) ||
        whenFalse.expression.text !== 'String' || !ambientString(whenFalse.expression)) return false;
    return true;
  }
  return { appendOnly, reportedCatch };
}
