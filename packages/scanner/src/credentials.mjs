// SPDX-License-Identifier: Apache-2.0
// Name-based, raw P1 candidates, not secret validation or authentication proof.
// Mirrors the legacy literal sweep without requiring framework receiver proof:
// login helpers, API clients and positive fixtures may be project-defined.
// Only direct literal arguments / literal auth fields are supported. Aliases,
// concatenation and general multiline auth objects are not resolved. A timestamp
// interpolation can retain a literal candidate without evaluating it.
// Never attach source text, values, names, snippets or parser error payloads.
import { sourceModel, member, unwrap, walk, ts } from './source.mjs';

const FORM = new Set(['fill', 'type']);
const AUTH = /^(login|signIn)$/i;
const POSITIVE = /^(validUser|testAdmin|adminUser)$/i;
const FIELD = /^(password|passwd|secret|credential|token|username|email|auth|validUser|testAdmin|adminUser)[A-Za-z0-9_$-]*$/i;
const SHAPED = /(password|passwd|passcode|passphrase|pwd|secret|credential|token([^i]|i[^z]|$)|api[_-]?key|username|user[_-]?name|user[_-]?id|login|sign[_-]?in|auth([^o]|o[^r]|$)|authoriz|email|otp)/i;
const literal = node => node && (ts.isStringLiteral(unwrap(node)) || ts.isNoSubstitutionTemplateLiteral(unwrap(node)));
const functionLike = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node);

export function credentials(bytes, filename) {
  let model;
  try { model = sourceModel(bytes, filename); }
  catch { return { findings: [], diagnostics: [{ message: 'credential source could not be parsed' }] }; }
  const { source } = model, findings = [], diagnostics = [], reported = new Set();
  if (model.diagnostics.length) return { findings, diagnostics: [{ message: 'credential source contains unsupported syntax' }] };
  const line = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  function diagnostic(node, message) {
    diagnostics.push({ start: node.getStart(source), length: node.end - node.getStart(source), message });
  }
  function record(node, startNode = node) {
    const start = startNode.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    if (reported.has(position.line)) return;
    reported.add(position.line);
    findings.push({ patternId: '#14', severity: 'P1', disposition: 'candidate', origin: 'ast',
      file: filename, line: position.line + 1, column: position.character + 1, start, end: node.end });
  }
  function statement(node) {
    while (node.parent && !ts.isStatement(node)) node = node.parent;
    return node;
  }
  function ownWalk(node, visit) {
    function next(child) {
      if (child !== node && functionLike(child)) return;
      visit(child); ts.forEachChild(child, next);
    }
    next(node);
  }
  function environment(node) {
    let found = false;
    ownWalk(node, part => {
      if (!ts.isPropertyAccessExpression(part) || part.name.text.toLowerCase() !== 'env') return;
      const object = unwrap(part.expression);
      if (ts.isIdentifier(object) && /^(process|Cypress|cy|Deno|Bun)$/i.test(object.text)) found = true;
      if (ts.isMetaProperty(object) && object.keywordToken === ts.SyntaxKind.ImportKeyword && object.name.text === 'meta') found = true;
    });
    return found;
  }
  function shaped(node) {
    let found = false;
    ownWalk(node, part => {
      if ((ts.isIdentifier(part) || literal(part)) && SHAPED.test(part.text)) found = true;
    });
    return found;
  }
  // Resolve only the previously unsupported multiline case. Keep the
  // legacy single-line candidate sweep unchanged. A native RequestInit
  // credentials policy controls transport, not the credential value.
  let isolatedFetch;
  function requestPolicyOnly(call, fields) {
    if (!ts.isIdentifier(call.expression) || call.expression.text !== 'fetch' ||
        call.arguments.length !== 2 || call.arguments.some(ts.isSpreadElement) || fields.length !== 1) return false;
    const options = call.arguments[1], field = fields[0];
    if (!ts.isObjectLiteralExpression(options) || field.parent !== options || field.name.text !== 'credentials' ||
        !['include', 'omit', 'same-origin'].includes(unwrap(field.initializer).text) ||
        !options.properties.every(item => ts.isPropertyAssignment(item) &&
          (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) &&
          (item === field || !['credentials', '__proto__'].includes(item.name.text)))) return false;
    if (isolatedFetch === undefined) {
      isolatedFetch = true;
      walk(source, ref => {
        if (ts.isWithStatement(ref)) isolatedFetch = false;
        if (!isolatedFetch || !(ts.isIdentifier(ref) || ts.isStringLiteralLike(ref))) return;
        if (['eval', 'Function', 'globalThis', 'global', 'self', 'window', 'constructor', 'prototype', '__proto__'].includes(ref.text))
          isolatedFetch = false;
        if (ref.text === 'fetch' && (!ts.isIdentifier(ref) || !ts.isCallExpression(ref.parent) ||
            ref.parent.expression !== ref || model.checker.getSymbolAtLocation(ref))) isolatedFetch = false;
      });
    }
    return isolatedFetch;
  }
  // Require a unique static path to the inline options argument. A sibling
  // spread, computed name or accessor could change the effective payload.
  function inlineCredential(call, fields) {
    if (call.arguments.length !== 2 || call.arguments.some(ts.isSpreadElement) ||
        !ts.isObjectLiteralExpression(call.arguments[1]) || fields.length > 2 ||
        fields.some(item => !unwrap(item.initializer).text.trim())) return null;
    const field = fields[0], key = field.name.text.toLowerCase();
    const pair = fields.length === 2;
    if (pair) {
      if (field.parent !== fields[1].parent) return null;
      const names = fields.map(item => item.name.text.toLowerCase());
      if (!names.some(name => ['username', 'email'].includes(name)) ||
          !names.some(name => ['password', 'passwd'].includes(name))) return null;
    } else if (!['token', 'authorization'].includes(key)) return null;
    let part = field;
    for (let depth = 0; depth < 12; depth++) {
      const object = part.parent;
      if (!ts.isObjectLiteralExpression(object)) return null;
      const names = new Set();
      for (const item of object.properties) {
        if (!(ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) ||
            !(ts.isIdentifier(item.name) || ts.isStringLiteral(item.name))) return null;
        const name = item.name.text.toLowerCase();
        if (name === '__proto__' || names.has(name) ||
            !fields.includes(item) && FIELD.test(item.name.text)) return null;
        names.add(name);
      }
      if (object === call.arguments[1]) {
        const root = part.name.text;
        // Keep the pair together as one review location, including when
        // the two fields occupy different lines. Never store either value.
        if (pair) return depth === 1 && ['form', 'data', 'body'].includes(root) ? fields[1] : null;
        if (key === 'authorization') return depth === 1 && root === 'headers' ? field : null;
        return depth >= 1 && ['data', 'body'].includes(root) ? field : null;
      }
      part = object.parent;
      if (!ts.isPropertyAssignment(part) || part.initializer !== object) return null;
    }
    return null;
  }
  // Date.now() changes the suffix but supplies no external credential.
  // Keep the literal portion for triage without storing any of its bytes.
  let nativeClock;
  function timestampLiteral(expr) {
    if (!ts.isTemplateExpression(expr) || expr.templateSpans.length !== 1 ||
        !(expr.head.text || expr.templateSpans[0].literal.text)) return false;
    const clock = expr.templateSpans[0].expression;
    if (!ts.isCallExpression(clock) || clock.arguments.length || clock.questionDotToken ||
        !ts.isPropertyAccessExpression(clock.expression) || clock.expression.questionDotToken ||
        clock.expression.name.text !== 'now' || !ts.isIdentifier(clock.expression.expression) ||
        clock.expression.expression.text !== 'Date') return false;
    if (nativeClock === undefined) {
      nativeClock = true;
      walk(source, ref => {
        if (ts.isWithStatement(ref)) nativeClock = false;
        if (!nativeClock || !(ts.isIdentifier(ref) || ts.isStringLiteralLike(ref))) return;
        if (['eval','globalThis','window','self','global','Function'].includes(ref.text)) nativeClock = false;
        if (ref.text !== 'Date') return;
        const access = ref.parent;
        if (!ts.isIdentifier(ref) || model.checker.getSymbolAtLocation(ref) ||
            !ts.isPropertyAccessExpression(access) || access.expression !== ref || access.questionDotToken ||
            access.name.text !== 'now' || !ts.isCallExpression(access.parent) || access.parent.expression !== access)
          nativeClock = false;
      });
    }
    return nativeClock;
  }
  function literalFields(node) {
    const fields = [];
    ownWalk(node, part => {
      if (ts.isPropertyAssignment(part) && (ts.isIdentifier(part.name) || ts.isStringLiteral(part.name)) &&
          FIELD.test(part.name.text) && literal(part.initializer)) fields.push(part);
    });
    return fields;
  }
  walk(source, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && POSITIVE.test(node.name.text) && node.initializer) {
      if (environment(statement(node))) return;
      const fields = literalFields(node.initializer);
      if (literal(node.initializer)) record(node, node.name);
      else if (fields.length) {
        if (fields.some(field => line(field) !== line(node.name))) diagnostic(node, 'multiline positive credential fixture is outside this slice');
        else record(node, node.name);
      }
      return;
    }
    if (!ts.isCallExpression(node)) return;
    const callee = unwrap(node.expression), access = member(callee);
    const name = (access?.name ?? (ts.isIdentifier(callee) ? callee.text : null))?.toLowerCase();
    if (!name || (!FORM.has(name) && !AUTH.test(name) && !['post','put','patch','request','fetch'].includes(name))) return;
    const owner = statement(node);
    if (environment(owner)) return;
    const anchor = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    if (node.questionDotToken || callee.questionDotToken || ts.isElementAccessExpression(callee)) {
      diagnostic(node, 'optional or computed credential operation is outside this slice'); return;
    }
    if (FORM.has(name)) {
      if (!shaped(owner)) return;
      const first = node.arguments[0];
      if (first && line(first) === line(anchor) && timestampLiteral(unwrap(first))) {
        record(node, anchor);
        return;
      }
      if (!literal(first)) {
        if (first && (ts.isTemplateExpression(unwrap(first)) || ts.isBinaryExpression(unwrap(first)))) diagnostic(node, 'dynamic credential form literal is outside this slice');
        return;
      }
      if (!unwrap(first).text) return;
      if (line(first) !== line(anchor)) { diagnostic(node, 'multiline credential form argument is outside this slice'); return; }
      record(node, anchor);
    } else if (AUTH.test(name)) {
      if (node.arguments.filter(literal).length >= 2) record(node, anchor);
      else if (node.arguments.some(arg => ts.isTemplateExpression(unwrap(arg)) || ts.isBinaryExpression(unwrap(arg)))) diagnostic(node, 'dynamic credential helper argument is outside this slice');
    } else {
      const fields = node.arguments.flatMap(literalFields);
      if (!fields.length) return;
      if (fields.some(field => line(field) !== line(anchor))) {
        const credential = inlineCredential(node, fields);
        if (credential) record(credential, fields[0]);
        else if (!requestPolicyOnly(node, fields)) diagnostic(node, 'multiline credential API payload is outside this slice');
        return;
      }
      record(node, anchor);
    }
  });
  return { findings, diagnostics };
}
