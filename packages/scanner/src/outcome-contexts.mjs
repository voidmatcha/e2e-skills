// SPDX-License-Identifier: Apache-2.0
// Callback contexts in which a swallowed error or a gated assertion cannot
// decide whether the test's own scenario passed: an after-hook (the test body
// has already finished), a Playwright route or Cypress intercept handler (mock
// plumbing that answers the app), and a toPass/expect.poll retry callback (the
// wrapper's own check still has to pass). Every answer is a source proof; an
// unresolved binding answers false, so the candidate keeps its P0 tier.
import { member, unwrap, ts } from './source.mjs';

export function outcomeContexts({ scope, filename, receivers }) {
  // Quiet proofs: an unresolved binding never adds a diagnostic here.
  const kind = (node, receiver = true) => {
    const value = receiver ? receivers.expression(node) : scope.expression(filename, node);
    return value.complete ? value.kind : 'unknown';
  };
  const outer = node => { while (node.parent && ts.isParenthesizedExpression(node.parent)) node = node.parent; return node; };
  // The call that receives `fn` as an argument, with the argument index.
  function site(fn) {
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.asteriskToken) return null;
    const node = outer(fn), call = node.parent;
    if (!ts.isCallExpression(call) || call.questionDotToken) return null;
    const index = call.arguments.indexOf(node);
    return index < 0 ? null : { call, index };
  }
  /** Function-like ancestors of `node`, innermost first. */
  function functions(node) {
    const found = [];
    for (let item = node.parent; item; item = item.parent) if (ts.isFunctionLike(item)) found.push(item);
    return found;
  }
  function cyRuntime(node) {
    node = unwrap(node);
    if (!ts.isIdentifier(node) || node.text !== 'cy') return false;
    const proof = scope.cypressGlobal(filename, node);
    return proof.complete && proof.kind === 'cypress-runtime';
  }
  /** The callback of a proven Playwright afterEach/afterAll or a Cypress afterEach/after hook. */
  function afterHook(fn) {
    const at = site(fn);
    if (!at || at.index !== at.call.arguments.length - 1) return false;
    const callee = unwrap(at.call.expression), access = member(callee);
    if (access && ['afterEach', 'afterAll'].includes(access.name) && ts.isIdentifier(unwrap(access.object)))
      return kind(access.object, false) === 'playwright-test';
    if (ts.isIdentifier(callee) && ['afterEach', 'after'].includes(callee.text)) {
      const proof = scope.cypressGlobal(filename, callee);
      return proof.complete && proof.kind === 'cypress-hook';
    }
    return false;
  }
  /** The handler of `page.route(url, handler)` / `context.route(...)` / `routeWebSocket`, or `cy.intercept(..., handler)`. */
  function routeHandler(fn) {
    const at = site(fn);
    if (!at) return false;
    const access = member(unwrap(at.call.expression));
    if (!access) return false;
    if (['route', 'routeWebSocket'].includes(access.name) && at.index === 1)
      return ['page', 'context'].includes(kind(access.object));
    if (access.name === 'intercept' && at.index === at.call.arguments.length - 1 && at.index > 0) return cyRuntime(access.object);
    return false;
  }
  /**
   * `expect(fn).toPass(...)` → { wrapper: 'toPass' }; `expect.poll(fn).<matcher>(...)`
   * → { wrapper: 'poll', matcher, negated, assertion }. Otherwise null.
   */
  function retryWrapper(fn) {
    const at = site(fn);
    if (!at || at.index !== 0) return null;
    const callee = unwrap(at.call.expression), access = member(callee);
    if (ts.isIdentifier(callee) && at.call.arguments.length === 1 && kind(callee) === 'expect') {
      const chain = outer(at.call).parent;
      if (!ts.isPropertyAccessExpression(chain) || chain.questionDotToken || chain.name.text !== 'toPass') return null;
      return ts.isCallExpression(chain.parent) && chain.parent.expression === chain ? { wrapper: 'toPass' } : null;
    }
    if (access?.name === 'poll' && ts.isIdentifier(unwrap(access.object)) && kind(access.object) === 'expect') {
      let chain = outer(at.call).parent, negated = false;
      if (ts.isPropertyAccessExpression(chain) && chain.name.text === 'not' && !chain.questionDotToken) { negated = true; chain = outer(chain).parent; }
      if (!ts.isPropertyAccessExpression(chain) || chain.questionDotToken || !ts.isCallExpression(chain.parent) || chain.parent.expression !== chain) return null;
      return { wrapper: 'poll', matcher: chain.name.text, negated, assertion: chain.parent };
    }
    return null;
  }
  return { functions, afterHook, routeHandler, retryWrapper, site };
}
