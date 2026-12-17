// SPDX-License-Identifier: Apache-2.0
// Review hints: P0 candidate shapes that source review showed are not the
// defect their pattern describes. The finding stays listed with its pattern
// ID and candidate disposition, at P2 and outside the P0 counts and gates,
// with the reason. Confirmed findings are never demoted.
// `unused-expected-parameter` lists a P0 shape the scanner cannot prove at
// the helper itself (the defect is at each call site) the same way, and
// `negative-filter-oracle` a presence check whose only content constraint
// is a negative filter (the scanner cannot see the promised outcome).
const REASONS = {
  'position-not-invariant': 'a position or a difference can be negative, so `>= 0` can fail; not an always-true #4a assertion. ' +
    'Review only if the subject is really a count or a length.',
  'discarded-fallback': 'the catch discards the result of a call that is not a state check, wait, count or matcher, and nothing reads the fallback. ' +
    'Review whether a later step depends on the swallowed call.',
  'run-configuration-gate': 'the gate reads only run configuration (environment, browser, project, platform or viewport), not product state. ' +
    'Review whether some configuration that CI runs executes the assertion.',
  'after-hook-cleanup': 'the catch or gate is inside an afterEach/afterAll (Cypress after/afterEach) hook, after the test body has finished, and checks nothing itself. ' +
    'Review only if the hook asserts an outcome of the test rather than cleaning up.',
  'mock-handler': 'the catch or gate is inside a page.route/context.route or cy.intercept handler: mock plumbing that answers the app, not a check of the scenario. ' +
    'Review whether an assertion outside the handler still proves the request was made.',
  'retry-wrapper': 'the catch is inside a toPass or expect.poll callback whose own check still has to pass: a later hard assertion, or a poll matcher its fallback cannot satisfy. ' +
    'The wrapper fails at its timeout instead of passing silently.',
  'gate-rechecked': 'the branch is a recovery step gated on a Locator state, and a later hard assertion in the same block re-asserts that Locator whichever way the gate went. ' +
    'Review only if the branch holds the scenario\'s own outcome check.',
  'optional-prompt': 'the branch handles an optional prompt (it acts on the gated Locator and asserts only on it), and a later hard assertion in the same block still runs. ' +
    'Review whether that later assertion is the scenario\'s outcome.',
  'outside-e2e-scope': 'the file is outside every Playwright testDir in the project, uses neither Playwright nor Cypress, and no E2E file imports it: a unit test or script, not an E2E spec. ' +
    'Review only if another runner configuration not in the scan runs it as an E2E test.',
  'unused-expected-parameter': 'a verify/assert helper never reads this parameter (or only voids or logs it), so it checks nothing about the value its callers pass. ' +
    'Review each call site: it is a #8 missing assertion, P0 when the helper call is the step\'s only check.',
  'negative-filter-oracle': 'the Locator is narrowed only by `filter({ hasNotText })` or `filter({ hasNot })`, so any element without the excluded text satisfies this presence check, including an unrelated or empty notice. ' +
    'Review what the test promises: it is #2 at the action when this is the only proof of that outcome.',
};

export const REVIEW_HINT_RULES = Object.freeze(Object.keys(REASONS));

/** Demote one P0 candidate to a listed P2 review hint. */
export function demoteToReviewHint(finding, rule) {
  if (!Object.hasOwn(REASONS, rule)) throw new TypeError('unknown review hint rule');
  if (!finding || finding.disposition !== 'candidate' || finding.severity !== 'P0') return finding;
  finding.severity = 'P2';
  finding.reviewHint = { rule, reason: REASONS[rule] };
  return finding;
}
