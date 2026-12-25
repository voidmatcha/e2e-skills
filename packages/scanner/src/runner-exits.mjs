// SPDX-License-Identifier: Apache-2.0
// #3: a zero exit in a configured runner lifecycle callback can hide failures.
// All input comes from the inventory's pinned source snapshot; config is not executed.
import path from 'node:path';
import { sourceModel, member, unwrap, walk, ts } from './source.mjs';

const CONFIG = /(?:^|[\\/])(playwright|cypress)\.config\.[cm]?[jt]s$/;
const EXTENSIONS = ['.ts', '.js', '.mts', '.mjs', '.cts', '.cjs'];

function name(node) {
  return node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : null;
}

function object(node) {
  if (!node) return null;
  node = unwrap(node);
  if (ts.isCallExpression(node) && node.arguments.length === 1 &&
      ts.isIdentifier(node.expression) && node.expression.text === 'defineConfig') node = unwrap(node.arguments[0]);
  return ts.isObjectLiteralExpression(node) ? node : null;
}

function property(value, key) {
  return value?.properties.find(item => name(item.name) === key);
}

function configObject(source) {
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement)) return object(statement.expression);
    if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) &&
        statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = member(statement.expression.left);
      if (left?.name === 'exports' && ts.isIdentifier(left.object) && left.object.text === 'module')
        return object(statement.expression.right);
    }
  }
  return null;
}

function stringPaths(node) {
  node = unwrap(node);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isArrayLiteralExpression(node)) {
    const entries = node.elements.flatMap(item => stringPaths(item) ?? []);
    return entries.length === node.elements.length ? entries : null;
  }
  return null;
}

function exitCalls(source, filename, root) {
  const findings = [];
  walk(root, node => {
    if (!ts.isCallExpression(node) || node.arguments.length > 1) return;
    const access = member(node.expression);
    if (access?.name !== 'exit' || !ts.isIdentifier(access.object) || access.object.text !== 'process') return;
    const code = node.arguments[0] && unwrap(node.arguments[0]);
    if (code && !(ts.isNumericLiteral(code) && Number(code.text) === 0)) return;
    const start = node.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#3', severity: 'P0', disposition: 'candidate', origin: 'ast',
      variant: 'runner-lifecycle-zero-exit', file: filename, line: position.line + 1,
      column: position.character + 1, start, end: node.end });
  });
  return findings;
}

const LISTENERS = new Set(['on', 'once', 'addListener', 'prependListener', 'prependOnceListener']);

function functionLike(node) {
  node = node && unwrap(node);
  return node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) ? node : null;
}

// `process.on('SIGINT', () => process.exit(0))` runs on a signal, not after a test failure.
// Only a literal signal name qualifies: 'exit', 'beforeExit', error events and computed
// names can run on every exit, so those listeners stay checked.
function signalListener(node) {
  const access = ts.isCallExpression(node) && member(node.expression);
  if (!access || !LISTENERS.has(access.name) || !ts.isIdentifier(access.object) || access.object.text !== 'process') return false;
  const event = node.arguments[0] && unwrap(node.arguments[0]);
  return Boolean(event && (ts.isStringLiteral(event) || ts.isNoSubstitutionTemplateLiteral(event)) && /^SIG[A-Z0-9]+$/.test(event.text));
}

// `if (require.main === module)` and its ESM forms run only when the file is executed directly.
function mainGuard(node) {
  node = unwrap(node);
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'main' && ts.isMetaProperty(node.expression)) return true;
  if (!ts.isBinaryExpression(node) || ![ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken]
    .includes(node.operatorToken.kind)) return false;
  const sides = [unwrap(node.left), unwrap(node.right)];
  const requireMain = item => { const access = member(item); return access?.name === 'main' && ts.isIdentifier(access.object) && access.object.text === 'require'; };
  const moduleName = item => ts.isIdentifier(item) && item.text === 'module';
  if (sides.some(requireMain) && sides.some(moduleName)) return true;
  const text = node.getText();
  return text.includes('import.meta.url') && text.includes('process.argv');
}

// Zero exits in code that runs while the runner uses the module: top-level statements,
// the exported setup/teardown function and the local functions it reaches. Signal
// listeners and direct-execution blocks are not part of that path.
function lifecycleExitCalls(source, filename) {
  const locals = new Map(), skip = new Set(), roots = [];
  let entry = false;
  const local = (key, fn) => { locals.set(key, locals.has(key) ? null : fn); skip.add(fn); };
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.body) {
      const exported = statement.modifiers?.some(item => item.kind === ts.SyntaxKind.DefaultKeyword);
      if (exported) { entry = true; roots.push(statement); skip.add(statement); }
      if (statement.name) local(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const fn = functionLike(declaration.initializer);
        if (fn && ts.isIdentifier(declaration.name)) local(declaration.name.text, fn);
      }
    } else if (ts.isExportAssignment(statement)) {
      entry = true;
      const fn = functionLike(statement.expression);
      if (fn) { roots.push(fn); skip.add(fn); }
    } else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause) &&
        statement.exportClause.elements.some(item => item.name.text === 'default')) {
      entry = true;
    } else if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) &&
        statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = statement.expression.left.getText().replace(/\s+/g, '');
      if (['module.exports', 'exports.default', 'module.exports.default'].includes(left)) {
        entry = true;
        const fn = functionLike(statement.expression.right);
        if (fn) { roots.push(fn); skip.add(fn); }
      }
    }
  }
  const reached = new Set(), queue = [];
  const reach = fn => { if (fn && !reached.has(fn)) { reached.add(fn); queue.push(fn); } };
  if (!entry) for (const fn of locals.values()) reach(fn);
  for (const fn of roots) reach(fn);
  const hits = [];
  function visit(node) {
    if (skip.has(node)) return;
    if (ts.isIfStatement(node) && mainGuard(node.expression)) {
      if (node.elseStatement) visit(node.elseStatement);
      return;
    }
    if (ts.isExportSpecifier(node)) {
      if (node.name.text === 'default') reach(locals.get((node.propertyName ?? node.name).text));
      return;
    }
    if (ts.isIdentifier(node) && locals.has(node.text)) {
      const parent = node.parent;
      const declares = (ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) && parent.name === node;
      const property = (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node);
      if (!declares && !property) reach(locals.get(node.text));
    }
    if (signalListener(node)) {
      visit(node.expression);
      for (const arg of node.arguments) if (!functionLike(arg) && !(ts.isIdentifier(unwrap(arg)) && locals.has(unwrap(arg).text))) visit(arg);
      return;
    }
    if (ts.isCallExpression(node)) hits.push(node);
    ts.forEachChild(node, visit);
  }
  for (const statement of source.statements) visit(statement);
  while (queue.length) { const fn = queue.shift(); if (fn.body) visit(fn.body); }
  const calls = new Set(hits.map(call => `${call.getStart(source)}:${call.end}`));
  return exitCalls(source, filename, source).filter(item => calls.has(`${item.start}:${item.end}`));
}

function callback(node, setupBody) {
  node = unwrap(node);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
  if (!ts.isIdentifier(node)) return null;
  const matches = [];
  walk(setupBody, child => {
    if (ts.isFunctionDeclaration(child) && child.name?.text === node.text) matches.push(child);
    if (ts.isVariableDeclaration(child) && name(child.name) === node.text && child.initializer) {
      const value = unwrap(child.initializer);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) matches.push(value);
    }
  });
  return matches.length === 1 ? matches[0] : null;
}

export function runnerExits(sources) {
  const findings = [], diagnostics = [];
  for (const [filename, bytes] of sources) {
    const match = CONFIG.exec(filename);
    if (!match) continue;
    const model = sourceModel(bytes, filename);
    if (model.diagnostics.length) { diagnostics.push(...model.diagnostics.map(item => ({ ...item, file: filename }))); continue; }
    const config = configObject(model.source);
    if (!config) continue;
    if (match[1] === 'playwright') {
      for (const field of ['globalSetup', 'globalTeardown']) {
        const entry = property(config, field);
        if (!entry || !ts.isPropertyAssignment(entry)) continue;
        for (const specifier of stringPaths(entry.initializer) ?? []) {
          if (!specifier.startsWith('.')) continue;
          const resolved = path.resolve(path.dirname(filename), specifier);
          const targets = path.extname(resolved) ? [resolved] : EXTENSIONS.map(ext => resolved + ext);
          for (const target of targets) {
            const linked = sources.get(target);
            if (!linked) continue;
            const parsed = sourceModel(linked, target);
            if (parsed.diagnostics.length) { diagnostics.push(...parsed.diagnostics.map(item => ({ ...item, file: target }))); continue; }
            findings.push(...lifecycleExitCalls(parsed.source, target));
            break;
          }
        }
      }
    } else {
      const setup = property(object(property(config, 'e2e')?.initializer), 'setupNodeEvents');
      const body = setup && (ts.isMethodDeclaration(setup) ? setup.body :
        ts.isPropertyAssignment(setup) ? unwrap(setup.initializer).body : null);
      if (!body) continue;
      walk(body, node => {
        if (!ts.isCallExpression(node) || node.arguments.length < 2 ||
            !ts.isStringLiteral(node.arguments[0]) || node.arguments[0].text !== 'after:run') return;
        if (!ts.isIdentifier(node.expression) || node.expression.text !== 'on') return;
        const handler = callback(node.arguments[1], body);
        if (handler?.body) findings.push(...exitCalls(model.source, filename, handler.body));
      });
    }
  }
  return { findings, diagnostics };
}
