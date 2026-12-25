// SPDX-License-Identifier: Apache-2.0
// Bounded raw #8a/#8b/#8c and #4a/#4b/#4f detectors.
// Suppression, semantic adjudication and dedupe belong to callers.
import { createReceivers, UNPROVEN_MEMBER } from './receivers.mjs';
import { dot, unwrap, walk, member, literalString, isWritten, objectMutationTarget, ts } from './source.mjs';
import { demoteToReviewHint } from './review-hints.mjs';
import { returnExpressions } from './summaries.mjs';

const MODIFIERS = new Set(['not', 'resolves', 'rejects']);
const BOOLEAN_STATE = new Set(['isVisible', 'isEnabled', 'isChecked', 'isDisabled', 'isEditable', 'isHidden']);

export function assertions(bytes, filename, { scope } = {}) {
  const receivers = createReceivers(bytes, filename, { scope });
  const { source } = receivers;
  const diagnostics = [...receivers.diagnostics], findings = [];
  if (diagnostics.length) return { findings, diagnostics };
  if (!scope) return { findings, diagnostics: [{ message: 'pinned scope is required for assertion provenance' }] };

  function proven(node, kind) {
    const value = receivers.expression(node);
    if (!value.complete) {
      const start = node.getStart(source);
      diagnostics.push({ start, length: node.end - start, message: value.reasons.join('; ') });
      return false;
    }
    return (Array.isArray(kind) ? kind : [kind]).includes(value.kind);
  }
  function diagnostic(node, message) {
    const start = node.getStart(source);
    diagnostics.push({ start, length: node.end - start, message });
  }

  // Ambient spelling is only a bounded candidate precondition. Reject lexical
  // shadows and explicit same-file writes, including writes through aliases.
  // Arbitrary external call effects are not runtime identity proof.
  function localBinding(node, name) {
    return receivers.checker.getSymbolsInScope(node, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
      .some(symbol => symbol.name === name && symbol.declarations?.some(declaration =>
        !ts.isBinaryExpression(declaration) && !(ts.isIdentifier(declaration) && member(declaration.parent)?.object === declaration)));
  }
  const ambientWrites = new Map();
  function ambient(node, name) {
    if (localBinding(node, name)) return false;
    if (!ambientWrites.has(name)) {
      let written = false;
      const host = value => ts.isIdentifier(value) && ['globalThis', 'global', 'window'].includes(value.text) && !localBinding(value, value.text);
      function reference(value) {
        value = unwrap(value);
        if (ts.isIdentifier(value)) return value.text === name && !localBinding(value, name);
        const access = member(value);
        return Boolean(access && ((host(unwrap(access.object)) && (access.name === name || access.name === null)) || reference(access.object)));
      }
      function target(value) {
        value = unwrap(value);
        if (reference(value)) written = true;
        else if (ts.isArrayLiteralExpression(value)) value.elements.forEach(target);
        else if (ts.isObjectLiteralExpression(value)) for (const entry of value.properties) {
          if (ts.isShorthandPropertyAssignment(entry)) target(entry.name);
          else if (ts.isPropertyAssignment(entry)) target(entry.initializer);
          else if (ts.isSpreadAssignment(entry)) target(entry.expression);
        }
      }
      walk(source, item => {
        let aliases = [], initial;
        if (ts.isVariableDeclaration(item)) {
          initial = item.initializer;
          aliases = ts.isIdentifier(item.name) ? [item.name] : ts.isObjectBindingPattern(item.name) ?
            item.name.elements.filter(entry => ts.isIdentifier(entry.name) && !entry.dotDotDotToken && !entry.initializer).map(entry => entry.name) : [];
        }
        if (ts.isBinaryExpression(item) && item.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(unwrap(item.left))) {
          aliases = [unwrap(item.left)]; initial = item.right;
        }
        if (initial && (reference(initial) || host(unwrap(initial)))) {
          for (const alias of aliases) {
            const symbol = receivers.checker.getSymbolAtLocation(alias);
            if (symbol && isWritten(source, receivers.checker, symbol, { properties: true, propertyOnly: true })) written = true;
          }
        }
        if (ts.isBinaryExpression(item) && item.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && item.operatorToken.kind <= ts.SyntaxKind.LastAssignment) target(item.left);
        if ((ts.isPrefixUnaryExpression(item) || ts.isPostfixUnaryExpression(item)) &&
            [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(item.operator)) target(item.operand);
        if ((ts.isForInStatement(item) || ts.isForOfStatement(item)) && !ts.isVariableDeclarationList(item.initializer)) target(item.initializer);
        if (ts.isDeleteExpression(item)) target(item.expression);
        const mutation = objectMutationTarget(item);
        if (mutation) { target(mutation); if (host(unwrap(mutation))) written = true; }
      });
      ambientWrites.set(name, written);
    }
    if (!ambientWrites.get(name)) return true;
    diagnostic(node, `#4f mutated ambient ${name} cannot establish the candidate binding`);
    return false;
  }

  function booleanLocator(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments || node.arguments.length !== 1 ||
        ts.isSpreadElement(node.arguments[0]) || !ts.isIdentifier(unwrap(node.expression)) || unwrap(node.expression).text !== 'Boolean') return null;
    if (!ambient(unwrap(node.expression), 'Boolean')) return false;
    const subject = unwrap(node.arguments[0]);
    if (ts.isAwaitExpression(subject)) return false;
    return proven(subject, 'locator');
  }

  function computedMatcher(access) {
    const key = unwrap(access.argumentExpression);
    const literal = literalString(key);
    if (literal !== null) return literal;
    if (ts.isIdentifier(key)) {
      const symbol = receivers.checker.getSymbolAtLocation(key);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer &&
          (declaration.parent.flags & ts.NodeFlags.Const) &&
          !isWritten(source, receivers.checker, symbol, { properties: true })) {
        const value = literalString(declaration.initializer);
        if (value !== null) return value;
      }
    }
    return null;
  }

  // Optional invocation and constant/immutable computed matcher syntax are
  // triage surfaces, never promoted to the direct confirmed proof below.
  function truthinessCandidate(node) {
    if (!ts.isCallExpression(node)) return;
    const callee = unwrap(node.expression), matcher = member(callee);
    if (!matcher) return;
    const computed = ts.isElementAccessExpression(callee);
    const name = computed ? computedMatcher(callee) : matcher.name;
    let base = unwrap(matcher.object), negated = false;
    const modifier = member(base);
    if (modifier?.name === 'not' && ts.isPropertyAccessExpression(base) && !base.questionDotToken) {
      negated = true; base = unwrap(modifier.object);
    }
    if (!ts.isCallExpression(base) || base.arguments.length < 1 || base.arguments.length > 2 ||
        base.arguments.some(ts.isSpreadElement)) return;
    const optional = Boolean(node.questionDotToken || callee.questionDotToken || base.questionDotToken);
    if (!computed && !optional) return;
    if (name !== null && (node.arguments.length ||
        !(negated ? ['toBeNull','toBeUndefined'] : ['toBeTruthy','toBeDefined']).includes(name))) return;
    if (!proven(base.expression, 'expect')) return;
    if (computed && name === null) {
      diagnostic(callee, '#4f dynamic or mutable computed matcher is outside this constant-key slice'); return;
    }
    const subject = unwrap(base.arguments[0]);
    // Awaited values are scalar reads, not Locator objects (#4c-4e).
    if (ts.isAwaitExpression(subject)) return;
    const value = receivers.expression(subject);
    if (!value.complete) { diagnostic(subject, value.reasons.join('; ')); return; }
    if (value.kind !== 'locator') {
      if (value.kind === 'locator-type' || value.kind === 'page-type' || ts.isCallExpression(subject)) {
        diagnostic(subject, '#4f optional/computed subject needs runtime Locator proof; wrappers/POMs remain unsupported');
      } else untypedParameter(subject, '#4f truthiness on an untyped parameter needs runtime Locator proof');
      return;
    }
    record('#4f', base, node.end, 'candidate');
  }

  function expectCall(node, { soft = false, relevant = false } = {}) {
    node = unwrap(node);
    // `expect(...args).toBeTruthy()`: the subject is not visible here.
    if (relevant && ts.isCallExpression(node) && !node.questionDotToken && node.arguments.some(ts.isSpreadElement) &&
        ts.isIdentifier(unwrap(node.expression)) && receivers.expression(unwrap(node.expression)).kind === 'expect') {
      diagnostic(node, 'spread expect subject needs a visible argument for a P0 matcher check');
      return null;
    }
    if (!ts.isCallExpression(node) || node.questionDotToken ||
        node.arguments.length < 1 || node.arguments.length > 2 ||
        node.arguments.some(ts.isSpreadElement)) return null;
    let callee = unwrap(node.expression);
    if (callee.questionDotToken) return null;
    const access = dot(callee);
    if (soft && access?.name === 'soft') callee = access.object;
    // An outer matcher call is not a bare expect call. Do not ask scope to
    // resolve expect(subject).matcher as an imported function binding.
    let root = callee, parent;
    while ((parent = dot(root))) root = unwrap(parent.object);
    if (!ts.isIdentifier(root)) return null;
    // Unresolved helpers and registrations are not potential bare assertions
    // merely because they take one or two arguments. Preserve diagnostics for
    // an expect spelling or a source-linked expect alias, then let shared
    // scope decide whether that binding is actually the framework API.
    function expectReference(reference, seen = new Set()) {
      reference = unwrap(reference);
      const access = dot(reference);
      if (access) return access.name === 'expect';
      if (!ts.isIdentifier(reference)) return false;
      const symbol = receivers.checker.getSymbolAtLocation(reference);
      if (reference.text === 'expect') {
        const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
        if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer &&
            (declaration.parent.flags & ts.NodeFlags.Const) &&
            !isWritten(source, receivers.checker, symbol, { properties: true })) {
          const initial = unwrap(declaration.initializer);
          // An explicitly local factory named expect is not an unresolved
          // official import. Keep unknown aliases and mutations diagnostic.
          if (ts.isCallExpression(initial) && !initial.questionDotToken &&
              ts.isIdentifier(unwrap(initial.expression)) &&
              unwrap(initial.expression).text !== 'expect') return false;
        }
        return true;
      }
      if (!symbol || seen.has(symbol)) return false;
      seen.add(symbol);
      const declarations = symbol.declarations;
      if (declarations?.length !== 1) return false;
      const declaration = declarations[0];
      if (ts.isImportSpecifier(declaration)) return (declaration.propertyName ?? declaration.name).text === 'expect';
      return ts.isVariableDeclaration(declaration) && declaration.initializer
        ? expectReference(declaration.initializer, seen) : false;
    }
    const identity = receivers.expression(callee);
    if (!identity.complete && !expectReference(callee)) {
      // An unresolved import (an unpinned package, say) read as
      // `<binding>(x).<P0 matcher>` may be the framework expect.
      if (relevant && importedBinding(callee)) diagnostic(callee, identity.reasons.join('; '));
      return null;
    }
    return proven(callee, 'expect') ? node : null;
  }

  function importedBinding(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration) return false;
    if (ts.isImportSpecifier(declaration) || ts.isImportClause(declaration)) return !declaration.isTypeOnly;
    // `const { verify } = require('<pkg>')`
    return ts.isBindingElement(declaration) && ts.isVariableDeclaration(declaration.parent.parent) &&
      Boolean(declaration.parent.parent.initializer) && ts.isCallExpression(unwrap(declaration.parent.parent.initializer)) &&
      ts.isIdentifier(unwrap(unwrap(declaration.parent.parent.initializer).expression)) &&
      unwrap(unwrap(declaration.parent.parent.initializer).expression).text === 'require';
  }
  function uncalled(node) {
    // A called matcher, assigned reference or ASI continuation is not an
    // uncalled matcher expression statement in the AST.
    if (ts.isCallExpression(node)) {
      const callee = dot(node.expression);
      if (callee) {
        const receiver = receivers.expression(callee.object);
        // A proven Page/Locator action is not a bare expect invocation. Keep
        // imported/namespace expect aliases and unresolved bindings on their
        // existing provenance path.
        if (receiver.complete && ['page', 'locator'].includes(receiver.kind)) return null;
      }
      return expectCall(node, { soft: true });
    }
    let matcher = dot(node);
    // `expect(x)['toBeVisible'];` reads the matcher through a literal key.
    const keyed = unwrap(node);
    if (!matcher && ts.isElementAccessExpression(keyed) && !keyed.questionDotToken && literalString(keyed.argumentExpression) !== null)
      matcher = { object: keyed.expression, name: literalString(keyed.argumentExpression) };
    if (!matcher || !/^to[A-Z][A-Za-z0-9_$]*$/.test(matcher.name)) return null;
    let base = matcher.object, modifier;
    while ((modifier = dot(base)) && MODIFIERS.has(modifier.name)) base = modifier.object;
    return expectCall(base, { soft: true, relevant: true });
  }

  function literalDestructuredScalar(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const binding = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!binding || !ts.isBindingElement(binding) || binding.initializer || binding.dotDotDotToken ||
        !ts.isObjectBindingPattern(binding.parent) || isWritten(source, receivers.checker, symbol, { properties: true })) return false;
    const declaration = binding.parent.parent, key = binding.propertyName || binding.name;
    if (!(ts.isIdentifier(key) || ts.isStringLiteral(key)) || !ts.isVariableDeclaration(declaration) ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || !declaration.initializer) return false;
    const object = unwrap(declaration.initializer);
    if (!ts.isObjectLiteralExpression(object) || object.properties.some(property =>
      !ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)))) return false;
    const properties = object.properties.filter(property => property.name.text === key.text);
    if (properties.length !== 1) return false;
    const value = unwrap(properties[0].initializer);
    return ts.isNumericLiteral(value) || ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(value.kind);
  }
  function unknownFactoryQuery(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.some(ts.isSpreadElement)) return false;
    const query = dot(node.expression);
    if (!query || !['getByRole', 'getByLabel', 'getByPlaceholder', 'getByTestId', 'getByText', 'getByTitle', 'getByAltText'].includes(query.name)) return false;
    let factory = unwrap(query.object);
    if (ts.isIdentifier(factory)) {
      const symbol = receivers.checker.getSymbolAtLocation(factory);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, receivers.checker, symbol, { properties: true })) return false;
      factory = unwrap(declaration.initializer);
    }
    if (!ts.isCallExpression(factory) || factory.questionDotToken || factory.arguments.some(ts.isSpreadElement)) return false;
    const callee = unwrap(factory.expression);
    // A known local/custom implementation must be analyzed on its own terms.
    return ts.isIdentifier(callee) && !receivers.checker.getSymbolAtLocation(callee);
  }

  function unknownFactoryIdentifier(node, call) {
    node = unwrap(node);
    if (!ts.isIdentifier(node) || !/(?:Locator|Button|Link|Input|Field|Checkbox|Radio|Select|Dialog|Modal|Toast|Banner|Heading|Label|Tab|Menu|Item|Row|Cell|Element)$/.test(node.text) || !insideTest(call)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, receivers.checker, symbol, { properties: true })) return false;
    const factory = unwrap(declaration.initializer);
    if (!ts.isCallExpression(factory) || factory.questionDotToken || factory.arguments.some(ts.isSpreadElement)) return false;
    const callee = unwrap(factory.expression);
    return ts.isIdentifier(callee) && !receivers.checker.getSymbolAtLocation(callee);
  }

  // `!!x`: a boolean that is true exactly when x is truthy.
  function doubleNegation(node) {
    node = unwrap(node);
    if (!ts.isPrefixUnaryExpression(node) || node.operator !== ts.SyntaxKind.ExclamationToken) return null;
    const inner = unwrap(node.operand);
    return ts.isPrefixUnaryExpression(inner) && inner.operator === ts.SyntaxKind.ExclamationToken ? unwrap(inner.operand) : null;
  }
  // `await <Locator>.all()`: an Array, truthy and defined even when empty.
  function awaitedLocatorList(node) {
    node = unwrap(node);
    if (!ts.isAwaitExpression(node)) return false;
    const call = unwrap(node.expression);
    const access = ts.isCallExpression(call) && !call.questionDotToken && !call.arguments.length && dot(call.expression);
    if (!access || access.name !== 'all') return false;
    const owner = receivers.expression(access.object);
    return owner.complete && ['locator', 'locator-type'].includes(owner.kind);
  }
  // `await <Locator>.isVisible()` (or another boolean state read): a
  // boolean, never null or undefined, so only a nullness matcher is vacuous.
  function awaitedLocatorBoolean(node) {
    node = unwrap(node);
    if (!ts.isAwaitExpression(node)) return false;
    const call = unwrap(node.expression);
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length > 1 || call.arguments.some(ts.isSpreadElement)) return false;
    const access = dot(call.expression);
    if (!access || !BOOLEAN_STATE.has(access.name)) return false;
    const owner = receivers.expression(access.object);
    return owner.complete && ['locator', 'locator-type'].includes(owner.kind);
  }
  // A const, never-written binding's declaration, else the node itself.
  function constBinding(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return { node };
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !(ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration))) return null;
    let list = declaration.parent;
    while (list && !ts.isVariableDeclarationList(list)) list = list.parent;
    if (!list || !(list.flags & ts.NodeFlags.Const) || isWritten(source, receivers.checker, symbol, { properties: true })) return null;
    return { declaration };
  }
  // `<Page or BrowserContext>.waitForEvent(...)`, unawaited and unoptional.
  function eventWait(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || !node.arguments.length || node.arguments.length > 2 ||
        node.arguments.some(ts.isSpreadElement)) return false;
    const access = dot(node.expression);
    if (!access || access.name !== 'waitForEvent') return false;
    const owner = receivers.expression(access.object);
    return owner.complete && ['page', 'context'].includes(owner.kind);
  }
  // The awaited result of a Page or BrowserContext waitForEvent: an event
  // object (a popup Page, a Download, ...). The await rejects when the event
  // never comes, so a truthiness or nullness check on it adds nothing and
  // misses nothing. Only const bindings of `await <wait>`, of `await p` for a
  // const `p = <wait>`, or of an element of `await Promise.all([...])` count.
  function awaitedEvent(node) {
    const bound = constBinding(node);
    if (!bound?.declaration) return false;
    const { declaration } = bound;
    const awaited = value => {
      value = unwrap(value);
      if (!value || !ts.isAwaitExpression(value)) return null;
      return unwrap(value.expression);
    };
    const waited = value => {
      if (eventWait(value)) return true;
      const inner = constBinding(value);
      return Boolean(inner?.declaration && ts.isVariableDeclaration(inner.declaration) &&
        ts.isIdentifier(inner.declaration.name) && inner.declaration.initializer && eventWait(inner.declaration.initializer));
    };
    if (ts.isVariableDeclaration(declaration)) {
      const value = ts.isIdentifier(declaration.name) && declaration.initializer && awaited(declaration.initializer);
      return Boolean(value && waited(value));
    }
    // `const [popup] = await Promise.all([page.waitForEvent('popup'), ...])`
    const pattern = declaration.parent;
    if (!ts.isArrayBindingPattern(pattern) || declaration.dotDotDotToken || declaration.initializer ||
        !ts.isIdentifier(declaration.name) || !ts.isVariableDeclaration(pattern.parent) || !pattern.parent.initializer) return false;
    const all = awaited(pattern.parent.initializer);
    const access = all && ts.isCallExpression(all) && !all.questionDotToken && all.arguments.length === 1 && dot(all.expression);
    if (!access || access.name !== 'all' || !ts.isIdentifier(unwrap(access.object)) || unwrap(access.object).text !== 'Promise' ||
        !ambient(unwrap(access.object), 'Promise')) return false;
    const list = unwrap(all.arguments[0]);
    const index = pattern.elements.indexOf(declaration);
    if (!ts.isArrayLiteralExpression(list) || list.elements.slice(0, index + 1).some(ts.isSpreadElement)) return false;
    return Boolean(list.elements[index] && waited(list.elements[index]));
  }
  // `<Page>.frame(nameOrOptions)`: a Frame or null, never undefined.
  function frameLookup(node) {
    let value = unwrap(node);
    const bound = constBinding(value);
    if (!bound) return false;
    if (bound.declaration) {
      if (!ts.isVariableDeclaration(bound.declaration) || !ts.isIdentifier(bound.declaration.name) || !bound.declaration.initializer) return false;
      value = unwrap(bound.declaration.initializer);
    }
    if (!ts.isCallExpression(value) || value.questionDotToken || value.arguments.length !== 1 || ts.isSpreadElement(value.arguments[0])) return false;
    const access = dot(value.expression);
    if (!access || access.name !== 'frame') return false;
    const owner = receivers.expression(access.object);
    return owner.complete && owner.kind === 'page';
  }
  function truthiness(node) {
    let base, chain = [], trueMatcher = false, nullnessOnly = false, undefinedOnly = false;
    if (ts.isCallExpression(node) && !node.questionDotToken) {
      const matcher = dot(node.expression);
      if (!matcher) return null;
      base = matcher.object;
      chain = [matcher.name];
      let modifier;
      while ((modifier = dot(base))) { chain.unshift(modifier.name); base = modifier.object; }
      const name = chain.join('.');
      const noArguments = node.arguments.length === 0;
      const argument = node.arguments.length === 1 && !ts.isSpreadElement(node.arguments[0]) ? unwrap(node.arguments[0]) : null;
      // `.not.toBe(null)`, `.not.toEqual(undefined)` and `.not.toBeFalsy()`
      // are the same nullness/truthiness checks under other spellings.
      const nullish = argument && (argument.kind === ts.SyntaxKind.NullKeyword ||
        ts.isIdentifier(argument) && argument.text === 'undefined' && !localBinding(argument, 'undefined'));
      trueMatcher = Boolean(argument && argument.kind === ts.SyntaxKind.TrueKeyword &&
        ['toBe', 'toEqual', 'toStrictEqual'].includes(name));
      nullnessOnly = (noArguments && ['toBeDefined', 'not.toBeNull', 'not.toBeUndefined'].includes(name)) ||
        Boolean(nullish && ['not.toBe', 'not.toEqual', 'not.toStrictEqual'].includes(name));
      undefinedOnly = (noArguments && ['toBeDefined', 'not.toBeUndefined'].includes(name)) ||
        Boolean(nullish && argument.kind !== ts.SyntaxKind.NullKeyword && ['not.toBe', 'not.toEqual', 'not.toStrictEqual'].includes(name));
      if (!((noArguments && ['toBeTruthy', 'toBeDefined', 'not.toBeNull', 'not.toBeUndefined', 'not.toBeFalsy'].includes(name)) ||
          (nullish && ['not.toBe', 'not.toEqual', 'not.toStrictEqual'].includes(name)) || trueMatcher ||
          (name === 'not.to.equal' && node.arguments.length === 1 && unwrap(node.arguments[0]).kind === ts.SyntaxKind.NullKeyword))) return null;
    } else {
      base = node;
      let modifier;
      while ((modifier = dot(base))) { chain.unshift(modifier.name); base = modifier.object; }
      if (chain.join('.') !== 'not.to.be.null') return null;
    }
    const call = expectCall(base, { soft: true, relevant: true });
    if (!call) return null;
    const negated = doubleNegation(call.arguments[0]);
    if (negated) return proven(negated, 'locator') ? { call, disposition: 'confirmed' } : null;
    // `toBe(true)` on anything but a boolean coercion is a real comparison.
    if (trueMatcher) return null;
    if (awaitedLocatorList(call.arguments[0])) return { call, disposition: 'candidate' };
    if (nullnessOnly && awaitedLocatorBoolean(call.arguments[0])) return { call, disposition: 'candidate' };
    // `expect(x.isVisible()).toBeTruthy()`: the subject is a Promise, which
    // is always truthy and never null.
    const promised = stateReadCall(call.arguments[0]);
    if (promised) return { call, disposition: promised, evidence: { kind: 'promise-subject' } };

    const wrapped = booleanLocator(call.arguments[0]);
    if (wrapped !== null) return wrapped ? { call, disposition: 'candidate' } : null;
    if (literalDestructuredScalar(call.arguments[0])) return null;
    const choice = locatorChoice(call.arguments[0]);
    if (choice) return { call, disposition: choice };
    // `page.frame()` is null when no frame matches: a null or truthiness
    // check is real, and only an undefined check always passes.
    if (frameLookup(call.arguments[0])) return undefinedOnly ? { call, disposition: 'candidate' } : null;
    if (awaitedEvent(call.arguments[0])) return null;
    const before = diagnostics.length;
    if (proven(call.arguments[0], 'locator')) return { call, disposition: 'confirmed' };
    // A value only declared Locator (a typed parameter, or a page-object
    // member built from one) is a review candidate, never a silent pass.
    if (diagnostics.length === before && receivers.expression(call.arguments[0]).kind === 'locator-type')
      return { call, disposition: 'candidate', evidence: { kind: 'unresolved-locator',
        requirements: ['verify-runtime-binding', 'verify-required-test-outcome'] } };
    if (diagnostics.length > before) {
      const query = unknownFactoryQuery(call.arguments[0]);
      if (query || unknownFactoryIdentifier(call.arguments[0], call)) {
        return { call, disposition: 'candidate', evidence: { kind: query ? 'unresolved-query' : 'unresolved-locator',
          requirements: ['verify-runtime-binding', 'verify-required-test-outcome'] } };
      }
      // An unproven page-object member keeps the POM gap message, which
      // links the retained #4f review candidate.
      if (diagnostics.length === before + 1 && UNPROVEN_MEMBER.has(diagnostics.at(-1).message) && pomTruthinessGap(call, false)) {
        diagnostics.pop();
        pomTruthinessGap(call);
      }
    }
    if (diagnostics.length === before) pomTruthinessGap(call);
    if (diagnostics.length === before) untypedParameter(call.arguments[0], '#4f truthiness on an untyped parameter needs runtime Locator proof');
    // `expect(this.page.locator('x')).toBeTruthy()` in a page object, helper
    // or fixture whose receiver is unresolved (not mutated): the call yields
    // a Locator object, so the truthiness check cannot fail. The diagnostic
    // stays; the candidate is added.
    if (diagnostics.length > before && locatorFactoryCall(call.arguments[0]))
      return { call, disposition: 'candidate', evidence: { kind: 'unresolved-locator', requirements: ['verify-runtime-binding', 'verify-required-test-outcome'] } };
    return null;
  }
  // `cond ? <Locator> : <Locator>` is a Locator either way; `<Locator> ?? x`
  // and `<Locator> || x` are the Locator itself (an object is never nullish
  // or falsy). Confirmed when every chosen operand is a proven Locator.
  function locatorChoice(node, depth = 0) {
    node = unwrap(node);
    if (depth > 4) return null;
    const value = node => {
      const choice = locatorChoice(node, depth + 1);
      if (choice) return choice;
      const result = receivers.expression(node);
      return result.complete && result.kind === 'locator' ? 'confirmed' : null;
    };
    if (ts.isConditionalExpression(node)) {
      const left = value(node.whenTrue), right = left && value(node.whenFalse);
      return left && right ? (left === 'confirmed' && right === 'confirmed' ? 'confirmed' : 'candidate') : null;
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind))
      return value(node.left);
    return null;
  }

  // `return expect(locator).toBeTruthy();` asserts exactly what the same
  // expression statement does.
  function returnedTruthiness(value) {
    if (ts.isAwaitExpression(value)) value = unwrap(value.expression);
    const vacuous = truthiness(value);
    if (vacuous) {
      record('#4f', vacuous.call, value.end, vacuous.disposition);
      if (vacuous.evidence) findings.at(-1).evidence = vacuous.evidence;
    }
  }
  function testRegistration(call) {
    if (!ts.isCallExpression(call) || call.questionDotToken) return false;
    let root = unwrap(call.expression), access;
    while ((access = dot(root)) && ['only', 'skip', 'fixme', 'fail'].includes(access.name)) root = unwrap(access.object);
    const value = scope.expression(filename, root);
    return value.complete && value.kind === 'playwright-test';
  }
  // The last argument of a proven test registration or `test.step(...)`.
  function runnerCallback(fn) {
    const call = fn.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.at(-1) !== fn) return false;
    if (testRegistration(call)) return true;
    const step = dot(call.expression);
    if (step?.name !== 'step') return false;
    const value = scope.expression(filename, unwrap(step.object));
    return value.complete && value.kind === 'playwright-test';
  }
  function insideTest(node) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if ((ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) &&
          testRegistration(parent.parent) && parent.parent.arguments.at(-1) === parent) return true;
    }
    return false;
  }
  // The statement belongs directly to a proven Playwright test callback.
  function testBody(node) {
    const fn = ts.getContainingFunction(node);
    return Boolean(fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
      testRegistration(fn.parent) && fn.parent.arguments.at(-1) === fn);
  }
  // Records the POM gap diagnostic for a matching shape; with emit false it
  // only reports whether the shape matches.
  function pomTruthinessGap(call, emit = true) {
    const subject = unwrap(call.arguments[0]), field = dot(subject);
    if (!field || !/(?:Button|Link|Input|Field|Checkbox|Radio|Select|Dialog|Modal|Toast|Banner|Heading|Label|Tab|Menu|Item|Row|Cell|Locator|Element)$/.test(field.name)) return false;
    const root = unwrap(field.object);
    let declaration;
    if (ts.isIdentifier(root) && /Page$/.test(root.text) && insideTest(call)) {
      const symbol = receivers.checker.getSymbolAtLocation(root);
      const variable = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!variable || !ts.isVariableDeclaration(variable) || !variable.initializer ||
          !(variable.parent.flags & ts.NodeFlags.Const)) return false;
      const constructor = unwrap(variable.initializer);
      if (!ts.isNewExpression(constructor) || !ts.isIdentifier(constructor.expression) ||
          !/Page$/.test(constructor.expression.text)) return false;
      const definitions = receivers.checker.getSymbolAtLocation(constructor.expression)?.declarations;
      if (definitions?.length) {
        if (definitions.length !== 1 || !(ts.isClassDeclaration(definitions[0]) || ts.isImportSpecifier(definitions[0]))) return false;
        if (ts.isClassDeclaration(definitions[0])) declaration = definitions[0];
      }
    } else if (root.kind === ts.SyntaxKind.ThisKeyword) {
      for (let parent = subject.parent; parent; parent = parent.parent) {
        if (ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)) return false;
        if (ts.isClassDeclaration(parent)) { declaration = parent; break; }
      }
      if (!declaration?.name || !/Page$/.test(declaration.name.text)) return false;
      let hasTest = false;
      walk(source, node => { if (testRegistration(node)) hasTest = true; });
      if (!hasTest) return false;
    } else return false;
    // A known scalar/object field is ordinary state, even when its spelling
    // resembles a POM handle. Naming alone never establishes a Locator.
    const property = declaration?.members.find(item => item.name &&
      (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === field.name);
    if (property) {
      if (!ts.isPropertyDeclaration(property)) return false;
      const initial = property.initializer && unwrap(property.initializer);
      if (initial && (ts.isLiteralExpression(initial) || ts.isObjectLiteralExpression(initial) ||
          ts.isArrayLiteralExpression(initial) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword,
            ts.SyntaxKind.NullKeyword].includes(initial.kind))) return false;
    }
    if (emit) diagnostic(subject, '#4f POM member truthiness requires unsupported runtime Locator provenance');
    return true;
  }

  // Shared scope calls an untyped parameter `none` without proof. A dropped
  // query or state read on one stays an open question, not a clean pass.
  function untypedParameter(node, message) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    // `({ page }) => ...` of a callback that no proof registers as a test,
    // or `declare const page: any`: neither proves what the value holds.
    let destructured = false;
    if (declaration && ts.isBindingElement(declaration) && ts.isIdentifier(declaration.name) && !declaration.initializer &&
        ts.isObjectBindingPattern(declaration.parent) && ts.isParameter(declaration.parent.parent) && !declaration.parent.parent.type) destructured = true;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.flags & ts.NodeFlags.Ambient) destructured = true;
    if (declaration && (destructured || ts.isParameter(declaration) && !declaration.type && ts.isIdentifier(declaration.name))) {
      const value = receivers.expression(node);
      if (value.complete && value.kind === 'none') diagnostic(node, message);
    }
  }
  // `<x>.locator(...)` / `<x>.getByRole(...)` (also awaited, which yields the
  // same object), on a receiver not proven to be something else.
  const LOCATOR_FACTORIES = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId', 'getByTitle', 'getByAltText']);
  function locatorFactoryCall(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || !node.arguments.length || node.arguments.some(ts.isSpreadElement)) return false;
    const access = dot(node.expression);
    if (!access || !LOCATOR_FACTORIES.has(access.name) || syncUserMethod(node)) return false;
    // Only an unresolved receiver, or one only declared Page/Locator (a typed
    // helper, fixture or page-object parameter); a mutated one
    // (`page.locator = custom`, Object.assign, an alias write) can return
    // anything.
    const owner = receivers.expression(access.object), value = receivers.expression(node);
    if (owner.complete && !['page-type', 'locator-type'].includes(owner.kind)) return false;
    if ([...(owner.reasons ?? []), ...(value.reasons ?? [])].some(reason => /mutab|mutat|written/i.test(reason))) return false;
    if (unknownFactoryQuery(node)) return false;
    // A receiver annotated with Playwright's own Page or Locator type names
    // Playwright already; only an unresolved one needs the file's runner.
    if (owner.complete) return true;
    const context = scope.framework(filename);
    return !(context.complete && !context.frameworks.includes('playwright'));
  }
  // A later statement of the same function, on an unconditional path (only
  // blocks and try blocks between it and the function body), that acts on
  // the same locator expression (click/fill/check/press/... wait for the
  // element to be visible and enabled) or asserts it with a web-first
  // matcher implying the read state.
  const ENFORCING_ACTIONS = new Set(['click', 'dblclick', 'tap', 'fill', 'check', 'uncheck', 'press', 'pressSequentially', 'selectOption']);
  function enforcedLater(read, access) {
    const target = access.object.getText(source).replace(/\s+/g, '');
    let statement = read;
    while (statement.parent && !ts.isExpressionStatement(statement)) statement = statement.parent;
    const fn = ts.getContainingFunction(read);
    if (!fn?.body || !ts.isBlock(fn.body)) return false;
    const unconditional = node => {
      for (let parent = node.parent; parent && parent !== fn.body; parent = parent.parent) {
        if (!(ts.isBlock(parent) || ts.isTryStatement(parent) && parent.tryBlock === node || ts.isExpressionStatement(parent))) return false;
        node = parent;
      }
      return true;
    };
    let found = false;
    walk(fn.body, item => {
      if (found || item.pos < statement.end || !ts.isExpressionStatement(item) || !unconditional(item)) return;
      let call = unwrap(item.expression);
      if (ts.isAwaitExpression(call)) call = unwrap(call.expression);
      if (!ts.isCallExpression(call)) return;
      const method = dot(call.expression);
      if (method && ENFORCING_ACTIONS.has(method.name) && method.object.getText(source).replace(/\s+/g, '') === target) { found = true; return; }
      const implied = access.name === 'isEnabled' ? ['toBeEnabled'] : ['toBeVisible'];
      const base = method && implied.includes(method.name) && unwrap(method.object);
      if (base && ts.isCallExpression(base) && base.arguments.length && unwrap(base.arguments[0]).getText(source).replace(/\s+/g, '') === target &&
          !dot(base.expression)) found = true;
    });
    return found;
  }
  // The called method resolves (same file) to a declaration that is not async
  // and is not declared to return a Promise: a synchronous user predicate, not
  // a Playwright read.
  function syncUserMethod(call) {
    const symbol = receivers.checker.getSymbolAtLocation(unwrap(call.expression).name ?? unwrap(call.expression));
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || declaration.getSourceFile() !== source) return false;
    const fn = ts.isPropertyAssignment(declaration) || ts.isPropertyDeclaration(declaration) ? declaration.initializer && unwrap(declaration.initializer) : declaration;
    if (!fn || !ts.isFunctionLike(fn)) return false;
    if (fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    return !(fn.type && /\bPromise\b/.test(fn.type.getText(source)));
  }
  // `<x>.isVisible()` (or another boolean state read) whose receiver is not
  // proven to be anything else: a Playwright read returns a Promise.
  // 'confirmed' on a proven or typed Page/Locator, 'candidate' when the
  // receiver is unresolved or untyped, null for a resolvable synchronous user
  // method or a receiver proven to be something else.
  function stateReadCall(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length > 1 || node.arguments.some(ts.isSpreadElement)) return null;
    const access = dot(node.expression);
    if (!access || !BOOLEAN_STATE.has(access.name)) return null;
    const owner = receivers.expression(access.object);
    if (owner.complete && ['page', 'locator'].includes(owner.kind)) return 'confirmed';
    if (owner.complete && ['page-type', 'locator-type'].includes(owner.kind)) return 'candidate';
    if (syncUserMethod(node)) return null;
    // Unproven receivers only in a Playwright file or one whose runner
    // membership is itself unresolved, never in a foreign runner's file.
    const context = scope.framework(filename);
    if (context.complete && !context.frameworks.includes('playwright')) return null;
    if (!owner.complete) return 'candidate';
    // Complete 'none': only an untyped parameter or its member keeps the read open.
    let root = unwrap(access.object);
    while (dot(root)) root = unwrap(dot(root).object);
    if (!ts.isIdentifier(root)) return null;
    const symbol = receivers.checker.getSymbolAtLocation(root);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    return declaration && (ts.isParameter(declaration) && !declaration.type || ts.isBindingElement(declaration)) ? 'candidate' : null;
  }
  function discarded(node, awaited) {
    if (!ts.isCallExpression(node) || node.questionDotToken) return null;
    const access = dot(node.expression);
    if (access && (access.name === 'locator' || /^getBy[A-Za-z]+$/.test(access.name))) {
      // A receiver only declared Page or Locator (a typed parameter or
      // page-object member) supports the same review candidate as #8b.
      const owner = receivers.expression(access.object);
      if (owner.complete && ['page-type', 'locator-type', 'locator'].includes(owner.kind)) return '#8a';
      if (proven(access.object, 'page') && proven(node, 'locator')) return '#8a';
      untypedParameter(access.object, '#8a discarded query on an untyped parameter needs runtime Page/Locator proof');
    }
    // Direct Playwright annotations support a review candidate, never the
    // stronger runtime receiver proof used for confirmed #4f findings. An
    // unawaited read discards its boolean just the same.
    if (access && BOOLEAN_STATE.has(access.name)) {
      // A dropped boolean read is the defect whatever the receiver is,
      // unless the method is a resolvable synchronous user predicate, or a
      // dropped isEnabled()/isVisible() whose state a later unconditional
      // action or web-first assertion on the same locator enforces anyway.
      if (['isEnabled', 'isVisible'].includes(access.name) && enforcedLater(node, access)) return null;
      return stateReadCall(node) ? '#8b' : null;
    }
    // `Promise.all([a.isVisible(), b.isEnabled()])` whose result is dropped.
    // `Promise.race([a.isVisible(), page.waitForTimeout(1000)])` likewise
    // drops whichever boolean settles: state reads, optionally raced
    // against a fixed wait on a proven Page.
    if (['all', 'race', 'any'].includes(access?.name) && node.arguments.length === 1 && ts.isIdentifier(unwrap(access.object)) &&
        unwrap(access.object).text === 'Promise' && !localBinding(unwrap(access.object), 'Promise')) {
      const list = unwrap(node.arguments[0]);
      const fixedWait = item => {
        item = unwrap(item);
        const wait = ts.isCallExpression(item) && !item.questionDotToken && dot(item.expression);
        if (wait?.name !== 'waitForTimeout') return false;
        const owner = receivers.expression(wait.object);
        return owner.complete && owner.kind === 'page';
      };
      if (ts.isArrayLiteralExpression(list) && list.elements.length && list.elements.every(item => !ts.isSpreadElement(item)) &&
          list.elements.some(item => receivers.stateRead(item)) &&
          list.elements.every(item => receivers.stateRead(item) || access.name !== 'all' && fixedWait(item))) return '#8b';
      return null;
    }
    // A Locator refinement chain, a helper or a page-object method proven to
    // return a Locator, or a helper or method proven to return one boolean
    // state read: the produced value is dropped. Quiet lookups only, so an
    // unresolved call statement adds no diagnostic here.
    const value = receivers.expression(node);
    if (value.complete && value.kind === 'locator') return '#8a';
    if (receivers.stateRead(node)) return '#8b';
    return null;
  }

  // A value that can be nullish by its own shape: an optional chain, an
  // index or property read, or a lookup method that returns undefined/null
  // on a miss. Anything else (a count, a length, a literal, an unknown call)
  // is not proven nullable, so its fallback keeps the #4a candidate.
  const NULLABLE_LOOKUPS = new Set(['get', 'find', 'findLast', 'at', 'match', 'exec', 'getAttribute', 'getItem', 'textContent', 'pop', 'shift']);
  function maybeNullish(node, depth = 0) {
    node = unwrap(node);
    if (depth > 8) return false;
    if (ts.isIdentifier(node)) {
      const symbol = receivers.checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) &&
        declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const &&
        !isWritten(source, receivers.checker, symbol) && maybeNullish(declaration.initializer, depth + 1));
    }
    if (ts.isAwaitExpression(node)) return maybeNullish(node.expression, depth + 1);
    if (ts.isOptionalChain(node) || ts.isElementAccessExpression(node)) return true;
    if (ts.isCallExpression(node)) {
      const access = member(node.expression);
      return Boolean(access && NULLABLE_LOOKUPS.has(access.name));
    }
    // A missing property reads undefined; a length or size never does.
    if (ts.isPropertyAccessExpression(node)) return !['length', 'size'].includes(node.name.text);
    return false;
  }
  // `x.prop ?? -1` where only the property read makes `x.prop` possibly
  // nullish: whether the fallback can ever be taken depends on a value type
  // the scanner does not resolve. Keep the dropped candidate open.
  function unresolvedFallback(node) {
    node = unwrap(node);
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) return;
    const left = unwrap(node.left);
    if (!ts.isPropertyAccessExpression(left) || left.questionDotToken || searchResult(left)) return;
    let root = left;
    while (ts.isPropertyAccessExpression(root) && !root.questionDotToken) root = unwrap(root.expression);
    const owner = receivers.expression(root);
    if (owner.complete && ['page', 'locator', 'page-type', 'locator-type'].includes(owner.kind)) return;
    diagnostic(node, '#4a `>= 0` over a nullish fallback depends on an unresolved value type');
  }
  function searchResult(node, depth = 0) {
    node = unwrap(node);
    if (depth > 8) return false;
    if (ts.isIdentifier(node)) {
      const symbol = receivers.checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) &&
        declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const &&
        !isWritten(source, receivers.checker, symbol) && searchResult(declaration.initializer, depth + 1));
    }
    const SEARCH = ['indexOf', 'lastIndexOf', 'findIndex', 'findLastIndex', 'search'];
    // `x ?? -1`: the negative fallback itself fails `>= 0`, but only when
    // `x` can be nullish. A fallback that cannot be reached (a Locator
    // count, a length, a literal) leaves the assertion always-pass.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      const right = unwrap(node.right);
      return ts.isPrefixUnaryExpression(right) && right.operator === ts.SyntaxKind.MinusToken &&
        ts.isNumericLiteral(unwrap(right.operand)) && Number(unwrap(right.operand).text) > 0 &&
        (maybeNullish(node.left) || searchResult(node.left, depth + 1));
    }
    // `await locator.evaluateAll(items => items.findIndex(...))`: the browser
    // callback searches its Element array, which yields -1 on no match. The
    // same holds for `evaluate(() => [...nodes].findIndex(...))` on an array
    // literal or `Array.from(...)` built inside the browser callback.
    if (ts.isAwaitExpression(node)) {
      const call = unwrap(node.expression), access = ts.isCallExpression(call) && member(call.expression);
      const callback = ['evaluate', 'evaluateAll'].includes(access?.name) && call.arguments.length >= 1 && unwrap(call.arguments[0]);
      if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return false;
      const items = access.name === 'evaluateAll' && callback.parameters[0] && ts.isIdentifier(callback.parameters[0].name)
        ? callback.parameters[0].name.text : null;
      const owner = receivers.expression(access.object);
      if (!owner.complete || !['page', 'locator'].includes(owner.kind)) return false;
      const values = [];
      if (!ts.isBlock(callback.body)) values.push(callback.body);
      else {
        const last = callback.body.statements.at(-1);
        if (!last || !ts.isReturnStatement(last)) return false;
        let bare = false;
        (function returns(item) {
          if (item !== callback.body && ts.isFunctionLike(item)) return;
          if (ts.isReturnStatement(item)) { if (item.expression) values.push(item.expression); else bare = true; }
          ts.forEachChild(item, returns);
        })(callback.body);
        if (bare) return false;
      }
      return values.every(value => {
        value = unwrap(value);
        const search = ts.isCallExpression(value) && member(value.expression);
        const receiver = search && unwrap(search.object);
        return Boolean(search && SEARCH.includes(search.name) && receiver &&
          (items !== null && ts.isIdentifier(receiver) && receiver.text === items || browserArray(receiver)));
      });
    }
    if (!ts.isCallExpression(node)) return false;
    const access = member(node.expression);
    return Boolean(access && SEARCH.includes(access.name) && (receivers.data(access.object) || searchable(access.object)));
  }
  // Inside a browser callback: an array literal, or Array.from(...) on the
  // unshadowed global, is a real Array whose search methods yield -1.
  function browserArray(node) {
    node = unwrap(node);
    if (ts.isArrayLiteralExpression(node)) return true;
    const access = ts.isCallExpression(node) && !node.questionDotToken && member(node.expression);
    const root = access && unwrap(access.object);
    return Boolean(access?.name === 'from' && ts.isIdentifier(root) && root.text === 'Array' &&
      !receivers.checker.getSymbolAtLocation(root)?.declarations?.length);
  }
  // A value that is a built-in Array or string (or throws when read): text
  // and serialized evaluate results from a proven Page/Locator, and Array or
  // string methods applied to such a value. Its search methods are the
  // built-ins, which yield -1 on no match.
  const TEXT_READS = new Set(['allTextContents', 'allInnerTexts', 'textContent', 'innerText', 'innerHTML', 'inputValue', 'getAttribute']);
  const SERIALIZED_READS = new Set(['evaluate', 'evaluateAll', '$eval', '$$eval']);
  const DERIVED = new Set(['map', 'filter', 'slice', 'concat', 'flat', 'flatMap', 'sort', 'reverse', 'toSorted', 'toReversed',
    'split', 'trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase', 'replace', 'replaceAll', 'substring']);
  // The binding never escapes: every use reads one of its members, so no
  // other code can redefine its search methods.
  function memberUsesOnly(symbol, name) {
    let only = true;
    walk(source, node => {
      if (!only || !ts.isIdentifier(node) || node === name || receivers.checker.getSymbolAtLocation(node) !== symbol) return;
      let use = node;
      while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
      if (!(ts.isPropertyAccessExpression(use.parent) && use.parent.expression === use)) only = false;
    });
    return only;
  }
  function searchable(node, depth = 0) {
    node = unwrap(node);
    if (depth > 8) return false;
    if (ts.isIdentifier(node)) {
      const symbol = receivers.checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) &&
        declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const &&
        !isWritten(source, receivers.checker, symbol, { properties: true }) && memberUsesOnly(symbol, declaration.name) &&
        searchable(declaration.initializer, depth + 1));
    }
    if (ts.isArrayLiteralExpression(node)) return true;
    if (ts.isAwaitExpression(node)) {
      const call = unwrap(node.expression);
      const access = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
      if (!access || !(TEXT_READS.has(access.name) || SERIALIZED_READS.has(access.name))) return false;
      const owner = receivers.expression(access.object);
      return owner.complete && (owner.kind === 'locator' || owner.kind === 'page' && access.name !== 'allTextContents' && access.name !== 'allInnerTexts');
    }
    const access = ts.isCallExpression(node) && !node.questionDotToken && dot(node.expression);
    return Boolean(access && DERIVED.has(access.name) && searchable(access.object, depth + 1));
  }
  // `box.x` / `box.y` of `const box = await locator.boundingBox()`, or of
  // `(await locator.boundingBox())!` directly: Playwright reports page
  // coordinates, which are negative for an element scrolled or positioned
  // off-screen, so `>= 0` can fail and is not a #4a invariant. The receiver
  // must be a proven Locator or a parameter annotated with Playwright's
  // Locator type; width and height are never negative and stay candidates.
  function boundingBoxCall(node) {
    const awaited = unwrap(node);
    const call = ts.isAwaitExpression(awaited) && unwrap(awaited.expression);
    const access = call && ts.isCallExpression(call) && !call.questionDotToken && !call.arguments.length && dot(call.expression);
    if (!access || access.name !== 'boundingBox') return false;
    const owner = receivers.expression(access.object);
    return owner.complete && ['locator', 'locator-type'].includes(owner.kind);
  }
  function boxCoordinate(node) {
    node = unwrap(node);
    if (!ts.isPropertyAccessExpression(node) || !['x', 'y'].includes(node.name.text)) return false;
    const box = unwrap(node.expression);
    if (ts.isAwaitExpression(box)) return boundingBoxCall(box);
    if (!ts.isIdentifier(box)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(box);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, receivers.checker, symbol, { properties: true })) return false;
    return boundingBoxCall(declaration.initializer);
  }
  // A positional coordinate (`.x`, `.y`, `.top`, `.left`, `.right`,
  // `.bottom` of any value) or a difference `a - b`: both can be negative,
  // so `>= 0` is a real check, not invariant math. Review hint, not P0.
  // Width and height are never negative and stay candidates.
  const POSITIONS = new Set(['x', 'y', 'top', 'left', 'right', 'bottom']);
  function signedSubject(node) {
    node = unwrap(node);
    if (ts.isPropertyAccessExpression(node)) return POSITIONS.has(node.name.text);
    return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.MinusToken;
  }
  // A subject that can go negative by its source, followed through
  // never-written same-file bindings and the return values of same-file
  // helpers and `evaluate` callbacks: a field that is not a count or a size
  // (a score, a balance), a difference, or a negative fallback such as
  // `?? -1`. An unresolved name stays a candidate.
  const COUNT_FIELD = /^(?:length|size|count|width|height|total|duration|elapsed|latency|byteLength|childElementCount|[a-z]\w*(?:Count|Length|Size|Width|Height|Total|Duration|Elapsed|Latency|Ms))$/;
  // `Date.now() - start` and `performance.now() - start`: elapsed time.
  const clockRead = node => {
    node = unwrap(node);
    const access = ts.isCallExpression(node) && !node.arguments.length && dot(node.expression);
    return Boolean(access && access.name === 'now' && ts.isIdentifier(unwrap(access.object)) && ['Date', 'performance'].includes(unwrap(access.object).text));
  };
  function returnedValues(fn) {
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const values = [];
    (function visit(node) {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) values.push(node.expression);
      ts.forEachChild(node, visit);
    })(fn.body);
    return values;
  }
  function localFunction(identifier) {
    const symbol = receivers.checker.getSymbolAtLocation(identifier);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || declaration.getSourceFile() !== source) return null;
    if (ts.isFunctionDeclaration(declaration)) return declaration;
    const initial = ts.isVariableDeclaration(declaration) && declaration.initializer && unwrap(declaration.initializer);
    return initial && (ts.isArrowFunction(initial) || ts.isFunctionExpression(initial)) && !isWritten(source, receivers.checker, symbol) ? initial : null;
  }
  function negativeCapable(node, depth = 0) {
    node = unwrap(node);
    if (depth > 3) return false;
    const K = ts.SyntaxKind;
    if (ts.isNonNullExpression(node)) return negativeCapable(node.expression, depth);
    // A literal subject (`expect(-1)`) is a literal comparison, not this hint.
    if (ts.isPrefixUnaryExpression(node)) return node.operator === K.MinusToken && (depth > 0 || !ts.isNumericLiteral(unwrap(node.operand)));
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator === K.MinusToken) return !clockRead(node.left);
      if ([K.QuestionQuestionToken, K.BarBarToken].includes(operator)) return negativeCapable(node.left, depth) || negativeCapable(node.right, depth);
      return false;
    }
    if (ts.isConditionalExpression(node)) return negativeCapable(node.whenTrue, depth) || negativeCapable(node.whenFalse, depth);
    if (ts.isPropertyAccessExpression(node)) return POSITIONS.has(node.name.text) || !COUNT_FIELD.test(node.name.text);
    if (ts.isAwaitExpression(node)) return negativeCapable(node.expression, depth);
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression), access = dot(callee);
      // `locator.evaluate(el => a - b)` and `page.evaluate(() => ...)`.
      if (access && ['evaluate', '$eval'].includes(access.name)) {
        const fn = unwrap(node.arguments[access.name === '$eval' ? 1 : 0] ?? node);
        return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && returnedValues(fn).some(item => negativeCapable(item, depth + 1));
      }
      const fn = ts.isIdentifier(callee) && localFunction(callee);
      return Boolean(fn) && returnedValues(fn).some(item => negativeCapable(item, depth + 1));
    }
    if (!ts.isIdentifier(node)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
        isWritten(source, receivers.checker, symbol, { properties: true })) return false;
    return negativeCapable(declaration.initializer, depth + 1);
  }
  function nonNegativeHint(subject) {
    return signedSubject(subject) ? 'position-not-invariant' : !nonNegative(subject) && negativeCapable(subject) ? 'unproven-nonnegative' : null;
  }
  // expect.poll(fn).toBeGreaterThanOrEqual(0) passes on its first sample
  // when the polled value cannot be negative, so it never waits.
  function pollCall(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || !node.arguments.length || node.arguments.length > 2) return false;
    const access = member(node.expression);
    return Boolean(access?.name === 'poll' && ts.isIdentifier(unwrap(access.object)) && proven(access.object, 'expect'));
  }
  // `await <proven Locator>.count()` directly, or through a same-function,
  // never-written const bound to exactly that awaited call. A count is a
  // nonnegative integer, so `>= 0` and `> -1` cannot fail.
  function locatorCount(node) {
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      const symbol = receivers.checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) ||
          !declaration.initializer || !(declaration.parent.flags & ts.NodeFlags.Const) ||
          isWritten(source, receivers.checker, symbol, { properties: true }) ||
          ts.getContainingFunction(declaration) !== ts.getContainingFunction(node)) return false;
      node = unwrap(declaration.initializer);
    }
    if (!ts.isAwaitExpression(node)) return false;
    const call = unwrap(node.expression);
    const access = ts.isCallExpression(call) && !call.questionDotToken && !call.arguments.length && dot(call.expression);
    if (!access || access.name !== 'count') return false;
    const owner = receivers.expression(access.object);
    return owner.complete && owner.kind === 'locator';
  }
  // A numeric literal, a negated one, or a never-written const bound to one.
  function numberValue(node, depth = 0) {
    node = unwrap(node);
    if (depth > 4) return null;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(unwrap(node.operand)))
      return -Number(unwrap(node.operand).text);
    if (!ts.isIdentifier(node)) return null;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, receivers.checker, symbol, { properties: true })) return null;
    return numberValue(declaration.initializer, depth + 1);
  }
  function negativeOne(node) { return numberValue(node) === -1; }
  // A value that cannot be negative by shape: a proven Locator count, a
  // `.length`, any `await <x>.count()`, or a never-written same-function
  // const bound to one of these. 'confirmed' for the proven count.
  function nonNegative(node, depth = 0) {
    node = unwrap(node);
    if (depth > 4) return null;
    if (locatorCount(node)) return 'confirmed';
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'length') return 'candidate';
    // `await x.count()` on an unresolved or Locator-typed receiver; a
    // receiver proven to be something else (a user object) is not one.
    if (ts.isAwaitExpression(node)) {
      const call = unwrap(node.expression);
      const access = ts.isCallExpression(call) && !call.questionDotToken && !call.arguments.length && dot(call.expression);
      if (access?.name !== 'count') return null;
      const owner = receivers.expression(access.object);
      return !owner.complete || ['locator', 'locator-type'].includes(owner.kind) ? 'candidate' : null;
    }
    if (!ts.isIdentifier(node)) return null;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    // A const, or a `let` that is never written after its initializer.
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
        !ts.isVariableDeclarationList(declaration.parent) || isWritten(source, receivers.checker, symbol, { properties: true })) return null;
    const value = nonNegative(declaration.initializer, depth + 1);
    // Read from another function (a step callback, say): a review candidate.
    return value && ts.getContainingFunction(declaration) !== ts.getContainingFunction(node) ? 'candidate' : value;
  }
  // `n >= 0`, `n > -1`, `0 <= n`, `-1 < n` (always true) or `n < 0`,
  // `n <= -1` (always false) for a nonnegative n: { value, disposition }.
  function invariantComparison(node) {
    node = unwrap(node);
    if (!ts.isBinaryExpression(node)) return null;
    const K = ts.SyntaxKind, operator = node.operatorToken.kind;
    const forms = [
      [K.GreaterThanEqualsToken, 'left', 0, true], [K.GreaterThanToken, 'left', -1, true],
      [K.LessThanEqualsToken, 'right', 0, true], [K.LessThanToken, 'right', -1, true],
      [K.LessThanToken, 'left', 0, false], [K.LessThanEqualsToken, 'left', -1, false],
      [K.GreaterThanToken, 'right', 0, false], [K.GreaterThanEqualsToken, 'right', -1, false],
    ];
    for (const [kind, side, bound, value] of forms) {
      if (operator !== kind) continue;
      const subject = side === 'left' ? node.left : node.right, limit = side === 'left' ? node.right : node.left;
      if (numberValue(limit) !== bound) continue;
      const disposition = nonNegative(subject);
      if (disposition) return { value, disposition };
    }
    return null;
  }
  // `expect(x || true).toBeTruthy()`: a `||` with a truthy literal operand is
  // truthy whatever `x` is. `x ?? <defined literal>` is never undefined.
  function truthyOrOperand(node, depth = 0) {
    node = unwrap(node);
    if (depth > 16) return false;
    // Grouping another OR does not change its always-truthy result. Require
    // the same literal proof at a leaf; AND, nullish coalescing, calls and
    // named values cannot inherit that proof from one nested operand.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      return truthyOrOperand(node.left, depth + 1) || truthyOrOperand(node.right, depth + 1);
    return truthyLiteral(node);
  }
  // Keep Chai's candidate-only literal slice independent of the recursive
  // Playwright truthiness proof; strict Chai booleans have different semantics.
  function truthyLiteral(node) {
    node = unwrap(node);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (ts.isNumericLiteral(node)) { const value = Number(node.text); return Number.isFinite(value) && value !== 0; }
    return (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text.length > 0;
  }
  // Definedness includes falsy literals: `x ?? false` can never be undefined.
  // Keep this separate from truthiness so `||` and other matchers retain their
  // existing proof boundary. Identifiers, calls and unary expressions stay out.
  function definedLiteral(node) {
    node = unwrap(node);
    if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return true;
    if (ts.isNumericLiteral(node)) return Number.isFinite(Number(node.text));
    return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  }
  // A value that is always a boolean: a boolean literal, a negation, a
  // comparison, an awaited state read on a proven Page/Locator, or a
  // never-written same-function const bound to one of these.
  const STATE_BOOLEANS = new Set([...BOOLEAN_STATE]);
  function booleanValue(node, depth = 0) {
    node = unwrap(node);
    if (depth > 8) return false;
    if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(node.kind)) return true;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return true;
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken,
      ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken].includes(node.operatorToken.kind)) return true;
    if (ts.isIdentifier(node)) {
      const symbol = receivers.checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer &&
        declaration.parent.flags & ts.NodeFlags.Const && !isWritten(source, receivers.checker, symbol) &&
        ts.getContainingFunction(declaration) === ts.getContainingFunction(node) && booleanValue(declaration.initializer, depth + 1));
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(node.operatorToken.kind))
      return booleanValue(node.left, depth + 1) && booleanValue(node.right, depth + 1);
    if (!ts.isAwaitExpression(node)) return false;
    let call = unwrap(node.expression);
    // `read().catch(() => false)`: the fallback is a boolean literal too.
    const fallback = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression)?.name === 'catch' &&
      call.arguments.length === 1 && unwrap(call.arguments[0]);
    if (fallback && ts.isArrowFunction(fallback) && !ts.isBlock(fallback.body) &&
        [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(unwrap(fallback.body).kind)) call = unwrap(dot(call.expression).object);
    const access = ts.isCallExpression(call) && !call.questionDotToken && dot(call.expression);
    if (!access || !STATE_BOOLEANS.has(access.name)) return false;
    const owner = receivers.expression(access.object);
    return owner.complete && ['page', 'locator'].includes(owner.kind);
  }
  function alwaysTruthyAssertion(node) {
    if (!ts.isCallExpression(node) || node.questionDotToken) return;
    const matcher = dot(node.expression);
    if (!matcher) return;
    const name = matcher.name;
    // `expect(count >= 0).toBe(true)` / `expect(count < 0).toBe(false)`:
    // a comparison no nonnegative count or length can change.
    const base0 = unwrap(matcher.object);
    if (ts.isCallExpression(base0) && !base0.questionDotToken && base0.arguments.length >= 1 && base0.arguments.length <= 2) {
      const comparison = invariantComparison(base0.arguments[0]);
      const argument = node.arguments.length === 1 ? unwrap(node.arguments[0]).kind : null;
      const expects = comparison && (comparison.value
        ? (['toBeTruthy', 'toBeDefined'].includes(name) && !node.arguments.length) ||
          (['toBe', 'toEqual', 'toStrictEqual'].includes(name) && argument === ts.SyntaxKind.TrueKeyword)
        : (name === 'toBeFalsy' && !node.arguments.length) ||
          (['toBe', 'toEqual', 'toStrictEqual'].includes(name) && argument === ts.SyntaxKind.FalseKeyword));
      if (expects && expectCall(base0, { soft: true, relevant: true })) {
        record('#4a', base0, node.end, comparison.disposition);
        return;
      }
    }
    if (!((['toBeTruthy', 'toBeDefined'].includes(name) && !node.arguments.length) ||
        (name === 'toBe' && node.arguments.length === 1 && unwrap(node.arguments[0]).kind === ts.SyntaxKind.TrueKeyword))) return;
    const base = unwrap(matcher.object);
    // Any modifier (.not, .resolves, .rejects) changes the meaning.
    if (!ts.isCallExpression(base) || base.questionDotToken || base.arguments.length < 1 || base.arguments.length > 2) return;
    const subject = unwrap(base.arguments[0]);
    if (!ts.isBinaryExpression(subject)) return;
    const operator = subject.operatorToken.kind;
    // `||` returns an operand, not a boolean: `'yes' || true` is 'yes', which
    // fails toBe(true). Truthiness matchers pass on any truthy literal side;
    // toBe(true) only when the result is provably the boolean true, that is
    // `true || x`, or `x || true` with x provably boolean.
    const isTrue = node => unwrap(node).kind === ts.SyntaxKind.TrueKeyword;
    const vacuous = operator === ts.SyntaxKind.BarBarToken
      ? name === 'toBe' ? isTrue(subject.left) || isTrue(subject.right) && booleanValue(subject.left)
        : truthyOrOperand(subject.right) || truthyOrOperand(subject.left)
      : operator === ts.SyntaxKind.QuestionQuestionToken && name === 'toBeDefined' && definedLiteral(subject.right);
    // `x || true` under toBe(true) with x not provably boolean passes for
    // every boolean or falsy x: a review candidate, not a confirmed defect.
    const likely = !vacuous && operator === ts.SyntaxKind.BarBarToken && name === 'toBe' && isTrue(subject.right);
    if (!(vacuous || likely) || !expectCall(base, { soft: true, relevant: true })) return;
    record('#4a', base, node.end, vacuous ? 'confirmed' : 'candidate');
  }
  // `expect(true).toBe(true)`, `expect(1).toBeTruthy()`: a literal subject
  // whose assertion passes whatever the product does. It is a candidate, as in
  // Cypress files: the line may be a placeholder next to a real check.
  function literalAssertion(node) {
    if (!ts.isCallExpression(node) || node.questionDotToken) return;
    const matcher = dot(node.expression);
    if (!matcher) return;
    let base = unwrap(matcher.object);
    const negated = dot(base)?.name === 'not';
    if (negated) base = unwrap(dot(base).object);
    if (!ts.isCallExpression(base) || base.questionDotToken || base.arguments.length < 1 || base.arguments.length > 2) return;
    const subject = literalValue(base.arguments[0]);
    if (!subject) return;
    const { value } = subject;
    let result;
    if (!node.arguments.length) {
      const checks = { toBeTruthy: Boolean(value), toBeFalsy: !value, toBeDefined: true, toBeUndefined: false, toBeNull: value === null };
      if (!Object.hasOwn(checks, matcher.name)) return;
      result = checks[matcher.name];
    } else {
      if (node.arguments.length !== 1 || !['toBe', 'toEqual', 'toStrictEqual'].includes(matcher.name)) return;
      const expected = literalValue(node.arguments[0]);
      if (!expected) return;
      result = Object.is(value, expected.value);
    }
    if (result === negated || !expectCall(base, { soft: true, relevant: true })) return;
    record('#4a', base, node.end, 'candidate');
  }
  function matcherCandidate(node) {
    if (!ts.isCallExpression(node) || node.questionDotToken) return;
    const matcher = dot(node.expression);
    if (matcher?.name === 'toBeGreaterThan' && node.arguments.length === 1 && negativeOne(node.arguments[0]) &&
        ts.isCallExpression(unwrap(matcher.object))) {
      const call = expectCall(matcher.object, { soft: true, relevant: true });
      if (call && locatorCount(call.arguments[0])) record('#4a', unwrap(node.expression).name, node.end, 'confirmed');
      // `> -1` on another nonnegative shape (a length, an unproven count).
      else if (call && nonNegative(call.arguments[0])) record('#4a', unwrap(node.expression).name, node.end, 'candidate');
      // `await <untyped parameter>.count()`: whether it is a Locator count
      // depends on the callers.
      else if (call) {
        const awaited = unwrap(call.arguments[0]);
        const counted = ts.isAwaitExpression(awaited) && unwrap(awaited.expression);
        const access = counted && ts.isCallExpression(counted) && !counted.arguments.length && dot(counted.expression);
        if (access?.name === 'count') untypedParameter(access.object, '#4a `> -1` on a count of an untyped parameter needs runtime Locator proof');
      }
      return;
    }
    // `.not.toBeLessThan(0)` is `toBeGreaterThanOrEqual(0)` spelled with a negation.
    const negatedLess = matcher?.name === 'toBeLessThan' && node.arguments.length === 1 && Object.is(numberValue(node.arguments[0]), 0) &&
      dot(matcher.object)?.name === 'not' && ts.isPropertyAccessExpression(unwrap(matcher.object)) &&
      ts.isCallExpression(unwrap(dot(matcher.object).object));
    if (negatedLess) {
      const call = expectCall(dot(matcher.object).object, { soft: true, relevant: true });
      if (!call || searchResult(call.arguments[0]) || boxCoordinate(call.arguments[0])) return;
      const confirmed = locatorCount(call.arguments[0]);
      record('#4a', unwrap(node.expression).name, node.end, confirmed ? 'confirmed' : 'candidate');
      const rule = !confirmed && nonNegativeHint(call.arguments[0]);
      if (rule) demoteToReviewHint(findings.at(-1), rule);
      return;
    }
    if (!matcher || !['toBeGreaterThanOrEqual', 'toBeAttached'].includes(matcher.name)) return;
    let base = matcher.object, modifier;
    const modifiers = [];
    while ((modifier = dot(base)) && MODIFIERS.has(modifier.name)) {
      modifiers.push(modifier.name);
      base = modifier.object;
    }
    if (matcher.name === 'toBeGreaterThanOrEqual') {
      // The legacy shape is a candidate even when the subject can be negative
      // or a modifier changes its meaning. Nonnegativity needs semantic review.
      if (node.arguments.length !== 1 || !Object.is(numberValue(node.arguments[0]), 0)) return;
    } else if (modifiers.includes('not')) return;
    const call = expectCall(base, { soft: true, relevant: true });
    if (!call && !(matcher.name === 'toBeGreaterThanOrEqual' && pollCall(base))) return;
    // A built-in search result on plain data is -1 when nothing matches, so
    // `>= 0` can fail and is not a #4a invariant.
    if (call && matcher.name === 'toBeGreaterThanOrEqual' && !modifiers.length &&
        (searchResult(call.arguments[0]) || boxCoordinate(call.arguments[0]))) {
      unresolvedFallback(call.arguments[0]);
      return;
    }
    const confirmed = call && matcher.name === 'toBeGreaterThanOrEqual' && !modifiers.length && locatorCount(call.arguments[0]);
    record(matcher.name === 'toBeAttached' ? '#4b' : '#4a', unwrap(node.expression).name,
      node.end, confirmed ? 'confirmed' : 'candidate', matcher.name === 'toBeAttached' ? 'P1' : 'P0');
    const rule = !confirmed && call && matcher.name === 'toBeGreaterThanOrEqual' && !modifiers.length && nonNegativeHint(call.arguments[0]);
    if (rule) demoteToReviewHint(findings.at(-1), rule);
  }

  // An ambient, unmodified Chai expect plus proven Cypress context supplies a
  // review candidate. It does not establish a confirmed runtime defect.
  function cypressJqueryCandidate(node) {
    let base = unwrap(node), chain = [], access;
    if (ts.isCallExpression(base)) {
      if (base.questionDotToken || base.arguments.length) return;
      base = unwrap(base.expression);
    }
    while ((access = dot(base))) {
      chain.unshift(access.name); base = unwrap(access.object);
    }
    // `to.exist` is not here: with the ambient Cypress expect, chai-jQuery
    // turns it into a DOM existence check that fails on an empty collection
    // (live probe, Cypress 15.19.0). Only an imported chai keeps plain
    // `exist` (see chaiStatement).
    if (!['to.be.ok', 'toBeTruthy'].includes(chain.join('.')) ||
        !ts.isCallExpression(base) || base.questionDotToken || base.arguments.length !== 1) return;
    const expect = unwrap(base.expression);
    if (!ts.isIdentifier(expect) || expect.text !== 'expect') return;
    const subject = unwrap(base.arguments[0]);
    if (!ts.isCallExpression(subject) || subject.questionDotToken || subject.arguments.length !== 1 ||
        subject.typeArguments || ts.isSpreadElement(subject.arguments[0])) return;
    const aliased = ts.isIdentifier(unwrap(subject.expression)) && constInitializer(unwrap(subject.expression), true);
    const jquery = dot(aliased || unwrap(subject.expression));
    if (jquery?.name !== '$') return;
    const root = unwrap(jquery.object);
    if (!ts.isIdentifier(root) || root.text !== 'Cypress') return;
    if (!ambient(expect, 'expect')) return;
    const proof = scope.cypressGlobal(filename, root);
    if (!proof.complete) { diagnostic(root, proof.reasons.join('; ')); return; }
    if (proof.kind === 'cypress-runtime') {
      record('#4f', base, node.end, 'candidate');
    }
  }

  // ---- Cypress/Chai invariant and jQuery truthiness candidates ----
  // Chai language chains that do not change an assertion's meaning.
  const CHAI_FILLER = new Set(['to', 'be', 'been', 'is', 'that', 'which', 'and', 'has', 'have', 'with', 'at', 'of', 'same', 'but', 'does', 'still', 'also', 'a', 'an']);
  let cypressFile;
  function cypressContext() {
    if (cypressFile === undefined) {
      const context = scope.framework(filename);
      cypressFile = Boolean(context.complete && context.frameworks.includes('cypress'));
    }
    return cypressFile;
  }
  // A call chain rooted at the proven Cypress `cy` global.
  function cypressChain(node) {
    let current = unwrap(node);
    while (ts.isCallExpression(current) || ts.isPropertyAccessExpression(current)) {
      if (current.questionDotToken) return false;
      current = unwrap(current.expression);
    }
    if (!ts.isIdentifier(current) || current.text !== 'cy' || localBinding(current, 'cy')) return false;
    const proof = scope.cypressGlobal(filename, current);
    return proof.complete && proof.kind === 'cypress-runtime';
  }
  // The function a same-file declaration, a never-written const function or
  // a relative named import binds to the callee identifier, or null.
  function calleeFunction(call) {
    const callee = unwrap(call.expression);
    if (!ts.isIdentifier(callee)) return null;
    const symbol = receivers.checker.getSymbolAtLocation(callee);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration) return null;
    if (ts.isImportSpecifier(declaration)) {
      const statement = declaration.parent?.parent?.parent;
      if (declaration.isTypeOnly || !statement || !ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly ||
          typeof scope.importedFunction !== 'function') return null;
      return scope.importedFunction(filename, statement.moduleSpecifier.text, (declaration.propertyName || declaration.name).text)?.fn ?? null;
    }
    if (isWritten(source, receivers.checker, symbol, { properties: true })) return null;
    if (ts.isFunctionDeclaration(declaration) && declaration.body && !declaration.asteriskToken) return declaration;
    const initial = ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const &&
      declaration.initializer && unwrap(declaration.initializer);
    return initial && (ts.isArrowFunction(initial) || ts.isFunctionExpression(initial)) && !initial.asteriskToken ? initial : null;
  }
  // Every completion of the called helper returns a value of `shape`.
  function helperReturnsAll(call, shape) {
    const fn = ts.isCallExpression(call) && !call.questionDotToken ? calleeFunction(call) : null;
    if (!fn || fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    const values = returnExpressions(fn);
    return Boolean(values?.length) && values.every(value => shape(unwrap(value)));
  }
  // A never-written const in the same function bound to `node`'s value.
  function constInitializer(node, anyFunction = false) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return null;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
        !(declaration.parent.flags & ts.NodeFlags.Const) || isWritten(source, receivers.checker, symbol, { properties: true }) ||
        (!anyFunction && ts.getContainingFunction(declaration) !== ts.getContainingFunction(node))) return null;
    return unwrap(declaration.initializer);
  }
  // A length read: `<x>.length`, a const bound to one, or a helper call
  // whose every return is one. Cannot be negative.
  function lengthValue(node, depth = 0) {
    node = unwrap(node);
    if (depth > 4) return false;
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'length') return true;
    const initial = constInitializer(node);
    if (initial) return lengthValue(initial, depth + 1);
    return ts.isCallExpression(node) && helperReturnsAll(node, value => lengthValue(value, depth + 1));
  }
  // `Cypress.$(...)` on the proven runtime global.
  function cypressQuery(node) {
    node = unwrap(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length < 1) return false;
    // `const $ = Cypress.$;` then `$(selector)`.
    const alias = node.getSourceFile() === source && ts.isIdentifier(unwrap(node.expression)) && constInitializer(unwrap(node.expression), true);
    const access = dot(alias || node.expression);
    const root = access?.name === '$' && unwrap(access.object);
    if (!root || !ts.isIdentifier(root) || root.text !== 'Cypress') return false;
    // A helper body in another pinned file is proven against that file.
    const file = root.getSourceFile() === source ? filename : root.getSourceFile().fileName;
    if (file === filename && localBinding(root, 'Cypress')) return false;
    const proof = scope.cypressGlobal(file, root);
    return proof.complete && proof.kind === 'cypress-runtime';
  }
  // A parameter of a callback passed to `.then`/`.should`/`.within` on a cy
  // chain: Cypress yields the jQuery subject.
  function yieldedSubject(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node)) return false;
    const symbol = receivers.checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isParameter(declaration) || declaration.parent.parameters[0] !== declaration ||
        isWritten(source, receivers.checker, symbol, { properties: true })) return false;
    const fn = declaration.parent, call = fn.parent;
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !ts.isCallExpression(call) || call.arguments.at(-1) !== fn) return false;
    const access = dot(call.expression);
    return Boolean(access && ['then', 'should', 'within'].includes(access.name) && cypressChain(access.object));
  }
  // A jQuery collection: `Cypress.$(...)`, `<yielded subject>.find(...)`,
  // a const bound to one, or a helper whose every return is one. Truthy and
  // non-null even when nothing matched.
  function jqueryValue(node, depth = 0) {
    node = unwrap(node);
    if (depth > 4) return false;
    if (cypressQuery(node)) return true;
    if (ts.isCallExpression(node) && !node.questionDotToken) {
      const access = dot(node.expression);
      if (access && ['find', 'filter', 'children', 'closest', 'parents'].includes(access.name) &&
          (yieldedSubject(access.object) || jqueryValue(access.object, depth + 1))) return true;
      if (helperReturnsAll(node, value => jqueryValue(value, depth + 1))) return true;
    }
    const initial = constInitializer(node);
    return Boolean(initial && jqueryValue(initial, depth + 1));
  }
  // Chai chain tokens after the subject, with filler words removed, and the
  // final call's arguments (null for a property assertion).
  function chaiChain(node) {
    let current = unwrap(node), args = null;
    if (ts.isCallExpression(current)) {
      if (current.questionDotToken) return null;
      args = current.arguments;
      current = unwrap(current.expression);
    }
    const tokens = [];
    let access;
    while ((access = dot(current))) { tokens.unshift(access.name); current = unwrap(access.object); }
    if (!ts.isCallExpression(current) || current.questionDotToken || current.arguments.length < 1 || current.arguments.length > 2) return null;
    const callee = unwrap(current.expression);
    if (!ts.isIdentifier(callee) || callee.text !== 'expect' || !tokens.length) return null;
    return { callee, subject: unwrap(current.arguments[0]), tokens: tokens.filter(token => !CHAI_FILLER.has(token)), args };
  }
  const GTE = new Set(['gte', 'least', 'greaterThanOrEqual']), GT = new Set(['gt', 'above', 'greaterThan']);
  const LT = new Set(['lt', 'below', 'lessThan']), LTE = new Set(['lte', 'most', 'lessThanOrEqual']);
  // A comparator that no nonnegative number fails against `bound`.
  function invariantComparator(tokens, bound) {
    if (bound === null || tokens.length < 1 || tokens.length > 2) return false;
    const negated = tokens.length === 2 && tokens[0] === 'not';
    if (tokens.length === 2 && !negated) return false;
    const name = tokens.at(-1);
    return negated ? (LT.has(name) && bound <= 0) || (LTE.has(name) && bound < 0)
      : (GTE.has(name) && bound <= 0) || (GT.has(name) && bound < 0);
  }
  function cypressCandidate(patternId, node) {
    record(patternId, node, node.end, 'candidate');
  }
  // A literal subject counts only inside an it/specify/test or hook callback:
  // type-definition tests compile top-level chains that Cypress never runs.
  const CYPRESS_RUNNABLE = new Set(['it', 'specify', 'test', 'before', 'beforeEach', 'after', 'afterEach']);
  function cypressRunnable(node) {
    for (let fn = node.parent; fn; fn = fn.parent) {
      if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) continue;
      const call = fn.parent;
      if (!ts.isCallExpression(call) || call.arguments.at(-1) !== fn) continue;
      let root = unwrap(call.expression), access;
      while ((access = dot(root)) && ['only', 'skip'].includes(access.name)) root = unwrap(access.object);
      if (ts.isIdentifier(root) && CYPRESS_RUNNABLE.has(root.text)) return true;
    }
    return false;
  }
  // `cy...should('have.length.gte', 0)`, `.its('length').should('be.gte', 0)`
  // and `cy.wrap(<jQuery>).should('be.ok')` on a proven cy chain.
  function cypressShould(node) {
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length < 1) return;
    const access = dot(node.expression);
    if (!access || !['should', 'and'].includes(access.name)) return;
    const chainer = literalString(node.arguments[0]);
    if (chainer === null || !cypressContext() || !cypressChain(access.object)) return;
    let tokens = chainer.split('.').filter(token => !CHAI_FILLER.has(token));
    // `should('contain', '')`: every string contains the empty string.
    if (node.arguments.length === 2 && [['contain'], ['include'], ['contains'], ['includes'], ['contain', 'text'], ['include', 'text'],
        ['contain', 'value'], ['include', 'value']].some(form => form.join('.') === tokens.join('.'))) {
      const value = unwrap(node.arguments[1]);
      if ((ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) && value.text === '') cypressCandidate('#4a', node);
      return;
    }
    const previous = unwrap(access.object), step = ts.isCallExpression(previous) && dot(previous.expression);
    // `cy.wrap(true).should('be.true')`: a literal subject decides the result.
    if (step?.name === 'wrap' && ts.isIdentifier(unwrap(step.object)) && previous.arguments.length >= 1 &&
        literalPasses(previous.arguments[0], tokens, node.arguments.length === 2 ? [node.arguments[1]] : null) && cypressRunnable(node)) {
      cypressCandidate('#4a', node); return;
    }
    const itsLength = step?.name === 'its' && previous.arguments.length === 1 && literalString(previous.arguments[0]) === 'length';
    if (node.arguments.length === 2) {
      const lengthChain = tokens[0] === 'length' || tokens[0] === 'lengthOf';
      if (lengthChain === itsLength) return;
      if (lengthChain) tokens = tokens.slice(1);
      if (invariantComparator(tokens, numberValue(node.arguments[1]))) cypressCandidate('#4a', node);
      return;
    }
    // `cy.wrap(Cypress.$(sel)).should('be.ok')`: a wrapped jQuery object.
    if (node.arguments.length === 1 && step?.name === 'wrap' && previous.arguments.length >= 1 &&
        ts.isIdentifier(unwrap(step.object)) && jqueryValue(previous.arguments[0]) &&
        ['ok', 'not.null', 'not.undefined'].includes(tokens.join('.'))) cypressCandidate('#4f', node);
  }
  // Chai `expect(...)` statements in a Cypress file: invariant length
  // bounds, always-true booleans and jQuery truthiness.
  // `expect` bound by `import { expect } from 'chai'` (a value import, never
  // written): the chai package itself, without Cypress's chai-jQuery
  // overrides, so `exist` is plain non-null on a jQuery object.
  function chaiPackageExpect(callee) {
    const symbol = receivers.checker.getSymbolAtLocation(callee);
    const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : null;
    if (!declaration || !ts.isImportSpecifier(declaration) || declaration.isTypeOnly ||
        (declaration.propertyName || declaration.name).text !== 'expect') return false;
    const statement = declaration.parent.parent.parent;
    return Boolean(ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly &&
      ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === 'chai' &&
      !isWritten(source, receivers.checker, symbol, { properties: true }));
  }
  function chaiStatement(node) {
    const chain = chaiChain(node);
    if (!chain || !cypressContext()) return;
    if (!ambient(chain.callee, 'expect')) {
      // The imported chai package: only jQuery truthiness/nullness, where
      // `exist` is plain non-null too (live probe, Cypress 15.19.0).
      if (!chaiPackageExpect(chain.callee) || chain.args) return;
      if (['ok', 'exist', 'not.null', 'not.undefined'].includes(chain.tokens.join('.')) && jqueryValue(chain.subject))
        cypressCandidate('#4f', node);
      return;
    }
    const { subject, tokens, args } = chain;
    const bound = args?.length === 1 ? numberValue(args[0]) : null;
    // `expect(x.length).to.be.at.least(0)` / `expect(list).to.have.length.gte(0)`.
    if (args?.length === 1) {
      const lengthChain = tokens[0] === 'length' || tokens[0] === 'lengthOf';
      if ((lengthChain || lengthValue(subject)) && invariantComparator(lengthChain ? tokens.slice(1) : tokens, bound)) {
        cypressCandidate('#4a', node); return;
      }
    }
    const truthy = (!args && ['true'].includes(tokens.join('.'))) || (!args && tokens.join('.') === 'ok') ||
      (args?.length === 1 && ['equal', 'eq', 'equals'].includes(tokens.join('.')) && unwrap(args[0]).kind === ts.SyntaxKind.TrueKeyword);
    const falsy = (!args && ['false', 'not.ok'].includes(tokens.join('.'))) ||
      (args?.length === 1 && ['equal', 'eq', 'equals'].includes(tokens.join('.')) && unwrap(args[0]).kind === ts.SyntaxKind.FalseKeyword);
    // `expect(x || true).to.be.true` and `expect(n >= 0).to.be.true`.
    if (truthy || falsy) {
      const comparison = invariantComparison(subject);
      const orTrue = truthy && ts.isBinaryExpression(subject) && subject.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
        (truthyLiteral(subject.left) || truthyLiteral(subject.right));
      if (orTrue || (comparison && comparison.value === truthy) ||
          (lengthComparison(subject) === truthy)) { cypressCandidate('#4a', node); return; }
    }
    // `expect(true).to.be.true`, `expect(1).to.equal(1)`: literal subject.
    if (literalPasses(subject, tokens, args) && cypressRunnable(node)) { cypressCandidate('#4a', node); return; }
    // Plain Chai truthiness/nullness of a jQuery collection. `exist` is not
    // here: Cypress's ambient expect overrides it for DOM subjects, so it
    // fails on an empty collection (live probe, Cypress 15.19.0).
    const name = tokens.join('.');
    const nullCheck = ['ok', 'not.null', 'not.undefined'].includes(name) && !args ||
      (['not.equal', 'not.eq', 'not.equals'].includes(name) && args?.length === 1 && unwrap(args[0]).kind === ts.SyntaxKind.NullKeyword);
    if (nullCheck && !(cypressQuery(subject) && name === 'ok') && jqueryValue(subject)) cypressCandidate('#4f', node);
  }
  // The value of a literal assertion subject (`true`, `false`, `null`, a
  // number or a string).
  function literalValue(node) {
    node = unwrap(node);
    const K = ts.SyntaxKind;
    if (node.kind === K.TrueKeyword) return { value: true };
    if (node.kind === K.FalseKeyword) return { value: false };
    if (node.kind === K.NullKeyword) return { value: null };
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { value: node.text };
    if (ts.isNumericLiteral(node)) return { value: Number(node.text) };
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && ts.isNumericLiteral(unwrap(node.operand)))
      return { value: -Number(unwrap(node.operand).text) };
    return null;
  }
  function literalPasses(subjectNode, tokens, args) {
    const subject = literalValue(subjectNode);
    if (!subject) return false;
    const value = subject.value;
    let name = tokens.join('.');
    const negated = name.startsWith('not.');
    if (negated) name = name.slice(4);
    if (name.startsWith('deep.')) name = name.slice(5);
    let result;
    if (!args) {
      const checks = { true: value === true, false: value === false, null: value === null, ok: Boolean(value), exist: value !== null };
      if (!Object.hasOwn(checks, name)) return false;
      result = checks[name];
    } else {
      if (args.length !== 1 || !['equal', 'equals', 'eq', 'eql', 'eqls', 'strictEqual'].includes(name)) return false;
      const expected = literalValue(args[0]);
      if (!expected) return false;
      result = Object.is(value, expected.value) || value === expected.value;
    }
    return negated ? !result : result;
  }
  // Chai method assertions and chainable words. Reading one without calling
  // it asserts nothing; a property assertion (`ok`, `true`, `visible`,
  // `exist`, sinon-chai `called`, ...) asserts when read and is excluded.
  const CHAI_UNCALLED = new Set([...CHAI_FILLER, 'not', 'deep', 'nested', 'own', 'ordered', 'any', 'all',
    'include', 'includes', 'contain', 'contains', 'length', 'lengthOf', 'equal', 'equals', 'eq', 'eql', 'eqls',
    'above', 'gt', 'greaterThan', 'least', 'gte', 'greaterThanOrEqual', 'below', 'lt', 'lessThan', 'most', 'lte',
    'lessThanOrEqual', 'within', 'instanceof', 'instanceOf', 'property', 'ownProperty', 'haveOwnProperty',
    'ownPropertyDescriptor', 'match', 'matches', 'string', 'keys', 'key', 'throw', 'throws', 'Throw', 'respondTo',
    'respondsTo', 'satisfy', 'satisfies', 'closeTo', 'approximately', 'members', 'oneOf', 'change', 'changes',
    'increase', 'increases', 'decrease', 'decreases', 'by', 'attr', 'css', 'data', 'class', 'id', 'html', 'text',
    'value', 'descendants', 'prop']);
  // `expect(x).to.equal;` / `expect($el).to.have.class;` as a statement in a
  // Cypress file: every word after `expect(...)` is a chain word or an
  // uncalled method, so no assertion runs.
  function chaiUncalled(node) {
    let current = unwrap(node), access;
    const names = [];
    while ((access = dot(current))) { names.unshift(access.name); current = unwrap(access.object); }
    if (!names.length || !names.every(name => CHAI_UNCALLED.has(name)) || !ts.isCallExpression(current) ||
        current.questionDotToken || current.arguments.length < 1 || current.arguments.length > 2) return false;
    const callee = unwrap(current.expression);
    return ts.isIdentifier(callee) && callee.text === 'expect' && cypressContext() && ambient(callee, 'expect');
  }
  // `.should(($el) => { $el.text() === 'x'; })`: Cypress ignores the
  // callback's return value, so a callback that only reads and compares can
  // never fail. Reads are property accesses and a closed set of jQuery and
  // string read methods; any other call, assignment, throw or `expect` bails.
  const INERT_READS = new Set(['text', 'val', 'attr', 'prop', 'hasClass', 'is', 'html', 'css', 'data', 'trim', 'includes',
    'startsWith', 'endsWith', 'indexOf', 'toLowerCase', 'toUpperCase', 'find', 'eq', 'first', 'last', 'get', 'toString',
    'children', 'parent', 'closest', 'filter', 'match', 'test', 'replace', 'split', 'join', 'slice', 'toArray']);
  const INERT_OPERATORS = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.LessThanToken,
    ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken]);
  function inertExpression(node, depth = 0) {
    node = unwrap(node);
    const K = ts.SyntaxKind;
    if (depth > 16) return false;
    if (ts.isIdentifier(node)) return !['expect', 'assert', 'chai', 'cy', 'Cypress'].includes(node.text);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node) ||
        ts.isRegularExpressionLiteral(node) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(node.kind)) return true;
    if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => inertExpression(span.expression, depth + 1));
    if (ts.isPropertyAccessExpression(node)) return inertExpression(node.expression, depth + 1);
    if (ts.isElementAccessExpression(node)) return inertExpression(node.expression, depth + 1) && inertExpression(node.argumentExpression, depth + 1);
    if (ts.isPrefixUnaryExpression(node)) return [K.ExclamationToken, K.MinusToken].includes(node.operator) && inertExpression(node.operand, depth + 1);
    if (ts.isBinaryExpression(node)) return INERT_OPERATORS.has(node.operatorToken.kind) &&
      inertExpression(node.left, depth + 1) && inertExpression(node.right, depth + 1);
    if (ts.isConditionalExpression(node)) return [node.condition, node.whenTrue, node.whenFalse].every(part => inertExpression(part, depth + 1));
    if (ts.isCallExpression(node)) {
      const access = dot(node.expression);
      return Boolean(access && INERT_READS.has(access.name) && inertExpression(access.object, depth + 1) &&
        node.arguments.every(argument => inertExpression(argument, depth + 1)));
    }
    return false;
  }
  function cypressInertCallback(node) {
    if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length !== 1) return;
    const access = dot(node.expression), fn = unwrap(node.arguments[0]);
    if (!access || !['should', 'and'].includes(access.name) || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
        fn.asteriskToken || fn.modifiers?.some(item => item.kind === ts.SyntaxKind.AsyncKeyword)) return;
    const inert = ts.isBlock(fn.body)
      ? fn.body.statements.every(statement => ts.isEmptyStatement(statement) ||
        (ts.isExpressionStatement(statement) && inertExpression(statement.expression)) ||
        (ts.isReturnStatement(statement) && (!statement.expression || inertExpression(statement.expression))))
      : inertExpression(fn.body);
    if (inert && cypressContext() && cypressChain(access.object)) record('#8c', node, node.end, 'candidate');
  }
  // `len >= 0` (true) or `len < 0` (false) over a length read.
  function lengthComparison(node) {
    node = unwrap(node);
    if (!ts.isBinaryExpression(node)) return null;
    const K = ts.SyntaxKind, operator = node.operatorToken.kind;
    const left = lengthValue(node.left), right = lengthValue(node.right);
    const l = numberValue(node.left), r = numberValue(node.right);
    if (left && ((operator === K.GreaterThanEqualsToken && r === 0) || (operator === K.GreaterThanToken && r === -1))) return true;
    if (right && ((operator === K.LessThanEqualsToken && l === 0) || (operator === K.LessThanToken && l === -1))) return true;
    if (left && ((operator === K.LessThanToken && r === 0) || (operator === K.LessThanEqualsToken && r === -1))) return false;
    if (right && ((operator === K.GreaterThanToken && l === 0) || (operator === K.GreaterThanEqualsToken && l === -1))) return false;
    return null;
  }

  function record(patternId, call, end, disposition = 'confirmed', severity = 'P0') {
    const start = call.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId, severity, disposition, origin: 'ast',
      file: filename, line: position.line + 1, column: position.character + 1, start, end });
  }

  walk(source, node => {
    // Called matcher candidates also occur inside returns, callback expressions
    // and template substitutions; the discarded-expression rules below do not.
    matcherCandidate(node);
    alwaysTruthyAssertion(node);
    literalAssertion(node);
    cypressShould(node);
    cypressInertCallback(node);
    // A concise arrow body is an expression statement of its own.
    if ((ts.isArrowFunction(node)) && !ts.isBlock(node.body)) chaiStatement(unwrap(node.body));
    if (ts.isReturnStatement(node) && node.expression) {
      // `return expect(x).toBeVisible;` from a test body returns the matcher
      // function itself; the runner ignores the value.
      const value = unwrap(node.expression);
      const missing = !ts.isCallExpression(value) && testBody(node) && uncalled(value);
      if (missing) record('#8c', missing, value.end, 'candidate');
      else returnedTruthiness(value);
      return;
    }
    // A concise arrow body returns its assertion like a return statement.
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      const body = unwrap(node.body);
      // `test.step('x', () => expect(x).toBeVisible)`: the step returns the
      // matcher function; nothing calls it.
      const missing = !ts.isCallExpression(body) && runnerCallback(node) && uncalled(body);
      if (missing) record('#8c', missing, body.end, 'candidate');
      else returnedTruthiness(body);
    }
    if (!ts.isExpressionStatement(node)) return;
    let expression = unwrap(node.expression);
    // `void x;` evaluates and drops x exactly like `x;`.
    if (ts.isVoidExpression(expression)) expression = unwrap(expression.expression);
    const awaited = ts.isAwaitExpression(expression);
    if (awaited) expression = unwrap(expression.expression);
    cypressJqueryCandidate(expression);
    if (!awaited) chaiStatement(expression);
    if (!awaited && chaiUncalled(expression)) { record('#8c', expression, expression.end, 'candidate'); return; }
    // A bare ambient Chai `expect(<cy chain>);` in a Cypress file: no
    // matcher runs. Other bare subjects (a yielded `$el`) are left alone.
    const bareSubject = !awaited && ts.isCallExpression(expression) && !expression.questionDotToken && expression.arguments.length >= 1 &&
      ts.isIdentifier(unwrap(expression.expression)) && unwrap(expression.expression).text === 'expect' ? unwrap(expression.arguments[0]) : null;
    const booleanSubject = bareSubject && (ts.isBinaryExpression(bareSubject) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken,
      ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(bareSubject.operatorToken.kind) ||
      ts.isPrefixUnaryExpression(bareSubject) && bareSubject.operator === ts.SyntaxKind.ExclamationToken);
    if (bareSubject && cypressContext() && (booleanSubject || cypressChain(bareSubject) || constInitializer(bareSubject, true) && cypressChain(constInitializer(bareSubject, true))) &&
        ambient(unwrap(expression.expression), 'expect')) {
      record('#8c', expression, expression.end, 'candidate'); return;
    }
    const unused = discarded(expression, awaited);
    if (unused) { record(unused, node.expression, expression.end, 'candidate'); return; }
    const missing = uncalled(expression);
    if (missing) { record('#8c', missing, expression.end); return; }
    const vacuous = truthiness(expression);
    if (vacuous) {
      record('#4f', vacuous.call, expression.end, vacuous.disposition);
      if (vacuous.evidence) findings.at(-1).evidence = vacuous.evidence;
    }
    else truthinessCandidate(expression);
  });
  return { findings, diagnostics };
}
