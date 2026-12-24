// SPDX-License-Identifier: Apache-2.0
import { dot, unwrap, walk, isWritten, ts } from './source.mjs';

export function pollingProof(source, checker) {
  // Native stat reads and a direct Promise timer resolver cannot run a
  // test assertion. Keep argument evaluation in the normal body traversal.
  let utilityGlobalsReplaced;
  return function nativeUtilityCall(call, timerOnly = false) {
    const callee = unwrap(call.expression), access = dot(callee);
    if (timerOnly || access?.name !== 'statSync') {
      if (!ts.isIdentifier(callee) || callee.text !== 'setTimeout') return false;
    }
    // A native name may have been replaced without a lexical declaration.
    if (utilityGlobalsReplaced === undefined) {
      let replaced = false;
      const roots = new Set(['Promise', 'setTimeout', 'globalThis', 'global', 'Object', 'Reflect']);
      walk(source, item => {
        if (replaced) return;
        let target;
        if (ts.isBinaryExpression(item) && item.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            item.operatorToken.kind <= ts.SyntaxKind.LastAssignment) target = item.left;
        if (ts.isDeleteExpression(item) || ts.isPrefixUnaryExpression(item) || ts.isPostfixUnaryExpression(item)) target = item.expression ?? item.operand;
        if (target) {
          target = unwrap(target);
          while (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) target = unwrap(target.expression);
          if (ts.isIdentifier(target) && roots.has(target.text)) replaced = true;
        }
        if (ts.isCallExpression(item)) {
          const method = dot(item.expression);
          if (method && ts.isIdentifier(unwrap(method.object)) && ['Object', 'Reflect'].includes(unwrap(method.object).text) &&
              ['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf'].includes(method.name)) replaced = true;
        }
      });
      utilityGlobalsReplaced = replaced;
    }
    if (utilityGlobalsReplaced) return false;
    if (access?.name === 'statSync' && ts.isIdentifier(unwrap(access.object)) &&
        !call.questionDotToken && !callee.questionDotToken && call.arguments.length === 1 &&
        !call.arguments.some(ts.isSpreadElement)) {
      const symbol = checker.getSymbolAtLocation(unwrap(access.object));
      const decl = symbol?.declarations?.length === 1 && symbol.declarations[0];
      const statement = decl && (ts.isNamespaceImport(decl) ? decl.parent.parent :
        ts.isImportClause(decl) ? decl.parent : null);
      if (!statement || !decl.name) return false;
      let escaped = false;
      walk(source, item => {
        if (escaped || !ts.isIdentifier(item) || item === decl.name || item.text !== decl.name.text) return;
        if (ts.isShorthandPropertyAssignment(item.parent)) { escaped = true; return; }
        if (checker.getSymbolAtLocation(item) !== symbol) return;
        const method = item.parent, invocation = method.parent;
        if (!ts.isPropertyAccessExpression(method) || method.questionDotToken || method.expression !== item ||
            !['statSync', 'readFileSync', 'writeFileSync'].includes(method.name.text) ||
            !ts.isCallExpression(invocation) || invocation.expression !== method || invocation.questionDotToken) escaped = true;
      });
      return Boolean(!escaped && ts.isImportDeclaration(statement) &&
        !statement.importClause?.isTypeOnly && ts.isStringLiteral(statement.moduleSpecifier) &&
        ['fs', 'node:fs'].includes(statement.moduleSpecifier.text) &&
        !isWritten(source, checker, symbol, { properties: true }));
    }
    if (!ts.isIdentifier(callee) || callee.text !== 'setTimeout' || checker.getSymbolAtLocation(callee) ||
        call.questionDotToken || call.arguments.length !== 2 || !ts.isIdentifier(call.arguments[0]) ||
        !ts.isNumericLiteral(call.arguments[1])) return false;
    const line = call.parent;
    const fn = ts.isArrowFunction(line) ? line : ts.isExpressionStatement(line) &&
      ts.isBlock(line.parent) && line.parent.statements.length === 1 && line.parent.parent;
    if (!fn || !ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1 ||
        !ts.isIdentifier(fn.parameters[0].name) || fn.parameters[0].initializer || fn.parameters[0].dotDotDotToken) return false;
    const promise = fn.parent;
    if (!ts.isNewExpression(promise) || promise.arguments?.length !== 1 || promise.arguments[0] !== fn ||
        !ts.isIdentifier(promise.expression) || promise.expression.text !== 'Promise' ||
        checker.getSymbolAtLocation(promise.expression)) return false;
    return checker.getSymbolAtLocation(call.arguments[0]) === checker.getSymbolAtLocation(fn.parameters[0].name);
  };
}

// Used only for the effect of calls in same-file assertion helpers. No
// filesystem access: prove the native bindings and the local JSON data flow.
export function fileReadProof(source, checker) {
  const symbol = node => checker.getSymbolAtLocation(node);
  const declaration = node => {
    const ds = symbol(node)?.declarations;
    return ds?.length === 1 ? ds[0] : null;
  };
  const method = (node, name) => ts.isCallExpression(node) && !node.questionDotToken &&
    ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken &&
    node.expression.name.text === name && node.expression.expression;
  const parse = call => {
    const id = method(call, 'parse');
    return id && ts.isIdentifier(id) && id.text === 'JSON' && !symbol(id) && call.arguments.length === 1;
  };
  let ambient;
  function intact() {
    if (ambient !== undefined) return ambient;
    ambient = true;
    walk(source, ref => {
      if (ref.kind === ts.SyntaxKind.ImportKeyword) ambient = false;
      if (!ambient || !ts.isIdentifier(ref)) return;
      if (['eval','require','global','globalThis','Reflect','Object','String','Array','__proto__','prototype'].includes(ref.text)) ambient = false;
      if (ref.text === 'JSON' && (!ts.isPropertyAccessExpression(ref.parent) ||
          parse(ref.parent.parent) !== true || ref.parent.expression !== ref)) ambient = false;
    });
    return ambient;
  }
  const checked = new Map();
  function native(node, name) {
    if (!node || !ts.isIdentifier(node)) return false;
    const decl = declaration(node);
    if (!decl || !(ts.isImportClause(decl) || ts.isNamespaceImport(decl))) return false;
    const clause = ts.isNamespaceImport(decl) ? decl.parent : decl;
    const module = clause.parent.moduleSpecifier;
    if (clause.isTypeOnly || (clause.name && clause.namedBindings) || !module || !ts.isStringLiteral(module) ||
        ![name, 'node:' + name].includes(module.text)) return false;
    if (checked.has(decl)) return checked.get(decl);
    const allowed = name === 'fs' ? ['existsSync','readFileSync'] : ['join'];
    let safe = true;
    walk(source, ref => {
      if (ts.isImportDeclaration(ref) && ref !== clause.parent && ts.isStringLiteral(ref.moduleSpecifier) &&
          [name,'node:' + name].includes(ref.moduleSpecifier.text)) safe = false;
      if (!ts.isIdentifier(ref) || ref === decl.name || ref.text !== node.text) return;
      const access = ref.parent;
      if (!ts.isPropertyAccessExpression(access) || !allowed.includes(access.name.text) ||
          method(access.parent, access.name.text) !== ref) safe = false;
    });
    checked.set(decl,safe);
    return safe;
  }
  function path(arg) {
    if (ts.isStringLiteralLike(arg)) return true;
    if (!ts.isIdentifier(arg)) return false;
    const decl = declaration(arg);
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer) return false;
    const init = decl.initializer;
    return ts.isStringLiteralLike(init) || (native(method(init, 'join'), 'path') &&
      init.arguments.length > 0 && init.arguments.every(x => ts.isStringLiteralLike(x) ||
        ts.isIdentifier(x) && x.text === '__dirname' && !symbol(x)));
  }
  function read(call) {
    return native(method(call, 'readFileSync'), 'fs') && call.arguments.length === 2 &&
      path(call.arguments[0]) && ts.isStringLiteralLike(call.arguments[1]) && /^utf-?8$/i.test(call.arguments[1].text);
  }
  function fresh(id, depth = 0) {
    if (!ts.isIdentifier(id) || depth > 6) return false;
    const decl = declaration(id);
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || isWritten(source, checker, symbol(id), {properties:true})) return false;
    let clean = true;
    walk(source, ref => {
      if (!clean || !ts.isIdentifier(ref) || ref === decl.name || ref.text !== id.text) return;
      if (ts.isShorthandPropertyAssignment(ref.parent)) { clean = false; return; }
      if (symbol(ref) !== symbol(id)) return;
      const field = ref.parent;
      if (!ts.isPropertyAccessExpression(field) || field.expression !== ref) { clean = false; return; }
      const use = field.parent;
      if (ts.isPrefixUnaryExpression(use) && use.operator === ts.SyntaxKind.ExclamationToken ||
          parse(use) && use.arguments[0] === field ||
          ts.isPropertyAccessExpression(use) && method(use.parent,'startsWith') === field) return;
      if (ts.isBinaryExpression(use) && use.left === field && use.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
          ts.isArrayLiteralExpression(use.right) && !use.right.elements.length &&
          ts.isForOfStatement(use.parent) && use.parent.expression === use && !use.parent.awaitModifier &&
          ts.isVariableDeclarationList(use.parent.initializer) && ref === id) return;
      clean = false;
    });
    if (!clean) return false;
    if (decl.initializer) return parse(decl.initializer) && read(decl.initializer.arguments[0]);
    const loop = decl.parent.parent;
    if (!ts.isForOfStatement(loop)) return false;
    const expr = loop.expression;
    return ts.isBinaryExpression(expr) && ts.isPropertyAccessExpression(expr.left) &&
      fresh(expr.left.expression, depth + 1);
  }
  // Never let a verified fs call make another, unproven method in the
  // same helper appear harmless through a looser generic data check.
  const helpers = new Map();
  return call => {
    if (!ts.isPropertyAccessExpression(call.expression) ||
        !['existsSync', 'readFileSync', 'startsWith'].includes(call.expression.name.text)) return false;
    const fn = ts.getContainingFunction(call);
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.parameters.length || !fn.body || !intact()) return false;
    if (helpers.has(fn)) return helpers.get(fn);
    let clean = true, reads = false;
    walk(fn.body, node => {
      if (!clean) return;
      if (ts.isFunctionLike(node) || ts.isTaggedTemplateExpression(node) || ts.isSpreadElement(node) ||
          ts.isSpreadAssignment(node) || ts.isNewExpression(node) &&
          (!ts.isIdentifier(node.expression) || node.expression.text !== 'Error' || symbol(node.expression))) {
        clean = false;
        return;
      }
      if (!ts.isCallExpression(node)) return;
      if (native(method(node, 'existsSync'), 'fs')) {
        clean = node.arguments.length === 1 && path(node.arguments[0]);
      } else if (read(node)) {
        reads = true;
        clean = parse(node.parent) && node.parent.arguments[0] === node;
      } else if (parse(node)) {
        const arg = node.arguments[0];
        clean = read(arg) || (ts.isPropertyAccessExpression(arg) && fresh(arg.expression));
      } else {
        const field = method(node, 'startsWith');
        clean = !!field && ts.isPropertyAccessExpression(field) && node.arguments.length === 1 &&
          ts.isStringLiteralLike(node.arguments[0]) && fresh(field.expression);
      }
    });
    helpers.set(fn, clean && reads);
    return clean && reads;
  };
}
