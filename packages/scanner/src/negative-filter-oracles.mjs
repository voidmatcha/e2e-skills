// SPDX-License-Identifier: Apache-2.0
// #2 review hint: a presence assertion whose Locator is narrowed only by
// `filter({ hasNotText })` or `filter({ hasNot })` matches any element that
// lacks the excluded text, so a success check such as
// `expect(toasts.filter({ hasNotText: /error/i }).first()).toBeVisible()`
// also passes on an unrelated or empty notice. The scanner cannot see which
// outcome the test promises, so the assertion is listed at P2 with reviewHint
// `negative-filter-oracle`, outside the P0 counts and gates.
//
// Contract:
// - The subject is written inline in `expect(...)` / `expect.soft(...)` and
//   its call chain holds at least one `filter({...})` with `hasNotText` or
//   `hasNot` and no `hasText` or `has`.
// - Every other call in the chain is `locator('<css>')`, `first()`, `last()`
//   or `nth(n)`, and no `locator` string names text (`text=`, `:has-text(`,
//   `:text(`, `>> text`). Any text-narrowing call (`getByText`, `getByRole`,
//   a positive filter) means the assertion names what it expects, so it is
//   skipped.
// - The matcher is a positive presence check: `toBeVisible()`,
//   `toBeAttached()` or `toHaveCount(n)` with a literal n > 0, without `.not`.
//   Options to `toBeVisible`/`toBeAttached` must be an object literal with
//   plain keys and no `visible` or `attached` key, quoted or not; an options
//   variable, a spread or a computed key is skipped.
import { demoteToReviewHint } from './review-hints.mjs';
import { unwrap, walk, literalString, ts } from './source.mjs';

const STRUCTURAL = new Set(['first', 'last', 'nth']);
const TEXT_SELECTOR = /(?:^|>>\s*)text\s*=|:has-text\(|:text(?:-is|-matches)?\(/i;

function negativeOnlyFilter(call) {
  const [options] = call.arguments;
  if (call.arguments.length !== 1 || !options || !ts.isObjectLiteralExpression(unwrap(options))) return null;
  const names = unwrap(options).properties.map(prop => prop.name && ts.isIdentifier(prop.name) ? prop.name.text : null);
  if (names.includes(null) || names.includes('hasText') || names.includes('has')) return false;
  return names.includes('hasNotText') || names.includes('hasNot');
}

// Returns true when the chain is structural except for negative-only filters,
// with at least one such filter.
function negativeOnlyChain(node) {
  let negative = false;
  for (node = unwrap(node); ts.isCallExpression(node); ) {
    const callee = unwrap(node.expression);
    if (!ts.isPropertyAccessExpression(callee) || node.questionDotToken || callee.questionDotToken) return false;
    const name = callee.name.text;
    if (name === 'filter') {
      const verdict = negativeOnlyFilter(node);
      if (!verdict) return false;
      negative = true;
    } else if (name === 'locator') {
      const selector = node.arguments.length === 1 ? literalString(node.arguments[0]) : null;
      if (selector === null || TEXT_SELECTOR.test(selector)) return false;
    } else if (!STRUCTURAL.has(name)) return false;
    node = unwrap(callee.expression);
  }
  return negative && (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || node.kind === ts.SyntaxKind.ThisKeyword);
}

function expectSubject(node) {
  node = unwrap(node);
  if (!ts.isCallExpression(node) || node.arguments.length < 1) return null;
  const callee = unwrap(node.expression);
  const isExpect = ts.isIdentifier(callee) ? callee.text === 'expect'
    : ts.isPropertyAccessExpression(callee) && callee.name.text === 'soft' &&
      ts.isIdentifier(unwrap(callee.expression)) && unwrap(callee.expression).text === 'expect';
  return isExpect ? node.arguments[0] : null;
}

// `visible: false` / `attached: false` turn the matcher into an absence
// check, so options pass only as an object literal whose keys are all
// spelled out (identifier or quoted) and include neither. A variable, a
// spread or a computed key could carry either key, so it is skipped.
function plainPresenceOptions(options) {
  if (!ts.isObjectLiteralExpression(options)) return false;
  return options.properties.every(prop => {
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return false;
    const key = prop.name;
    if (!ts.isIdentifier(key) && !ts.isStringLiteral(key) && !ts.isNoSubstitutionTemplateLiteral(key)) return false;
    return key.text !== 'visible' && key.text !== 'attached';
  });
}

function presenceMatcher(call) {
  const callee = unwrap(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const name = callee.name.text, receiver = unwrap(callee.expression);
  if (ts.isPropertyAccessExpression(receiver)) return null; // `.not.` or another modifier
  if (name === 'toBeVisible' || name === 'toBeAttached') {
    const [options] = call.arguments;
    return !options || plainPresenceOptions(unwrap(options)) ? receiver : null;
  }
  if (name === 'toHaveCount' && call.arguments.length >= 1) {
    const count = unwrap(call.arguments[0]);
    return ts.isNumericLiteral(count) && Number(count.text) > 0 ? receiver : null;
  }
  return null;
}

// Called by reviewCandidates with its parsed source.
export function negativeFilterOracles(source, filename) {
  const findings = [];
  walk(source, node => {
    if (!ts.isCallExpression(node)) return;
    const receiver = presenceMatcher(node);
    const subject = receiver && expectSubject(receiver);
    if (!subject || !negativeOnlyChain(subject)) return;
    const start = receiver.getStart(source), position = source.getLineAndCharacterOfPosition(start);
    findings.push({ patternId: '#2', severity: 'P0', disposition: 'candidate', origin: 'ast', file: filename,
      line: position.line + 1, column: position.character + 1, start, end: node.end,
      evidence: { kind: 'negative-filter-oracle', requirements: ['verify-required-test-outcome'] } });
    demoteToReviewHint(findings.at(-1), 'negative-filter-oracle');
  });
  return findings;
}
