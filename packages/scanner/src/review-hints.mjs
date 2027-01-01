// SPDX-License-Identifier: Apache-2.0
// Review hints: P0 candidate shapes that source review showed are not the
// defect their pattern describes. The finding stays listed with its pattern
// ID and candidate disposition, at P2 and outside the P0 counts and gates,
// with the reason. Confirmed findings are never demoted.
// `unused-expected-parameter` lists a P0 shape the scanner cannot prove at
// the helper itself (the defect is at each call site) the same way, and
// `negative-filter-oracle` a presence check whose only content constraint
// is a negative filter (the scanner cannot see the promised outcome).
// `unverified-final-removal` lists a test that ends on the removal its title
// promises, for the same reason.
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
  'unverified-final-removal': 'the title promises a removal and the test ends on the click that should make it: nothing after the click can fail. ' +
    'Review whether a check the scan cannot see (a fixture teardown, the next test of a stateful suite) covers it; otherwise it is #2 at the action.',
  'ci-ignore-not-sole-gate': 'the ignored E2E run is not the only gate: another E2E run in a push, pull-request or merge-queue workflow still fails on error, ' +
    'this run is not on those events, or the ignore depends on an expression or records the exit code. Review whether a failing test still turns a required check red.',
  'pass-with-no-tests': 'the E2E command passes when it finds no tests, so a selection that matches nothing (a renamed tag, folder or project) stays green. ' +
    'Review whether the selection can come up empty.',
  'narrowed-after-assertion': 'every value the gate tests was asserted present (`not.toBeNull`, `toBeDefined`, `toBeTruthy`) by an earlier hard assertion in the same block, ' +
    'so the gate is a type-narrowing guard that runs whenever the test gets that far. Review only if the value can change between the assertion and the gate.',
  'cypress-query-subject': 'the gate tests `.length` of the subject `cy.get(...)` yields to `.then`; `cy.get` already fails when nothing matches, so the branch runs. ' +
    'Review only if the query can yield an empty subject (a `.filter` or `.find` before `.then`).',
  'unproven-nonnegative': 'the subject is not a count, a length, a width or a height, so `>= 0` can fail when the value goes negative; not an always-true #4a assertion. ' +
    'Review only if the subject cannot be negative.',
  'optional-click': 'the swallowed `isVisible()` read only decides whether to click an optional control (the same Locator or one inside it), with no else, exit or assertion in the branch. ' +
    'Review whether the click is the step under test or whether a later assertion proves the outcome.',
  'multi-word-name': 'the literal accessible name has several words, so a substring collision with another control of the same role is unlikely. ' +
    'Review only if the page has a longer name that contains this one.',
  'test-data-gate': 'the gate reads only values the test owns (literals, helper parameters, loop rows of a literal table, imported constants or literal flags), not page, response or callback state. ' +
    'Review whether some row or caller skips the assertion it is meant to run.',
  'shown-in-same-test': 'the same test acts on, or positively asserts, the locator this absence assertion names (or one inside it), so the locator can match. ' +
    'Review only if the absence can pass before the page has loaded.',
  'named-exception': 'the handler returns false only for errors whose text matches a literal it names; any other uncaught error still fails the test. ' +
    'Review whether the named error is one the test should catch.',
};
// Rules that also list a P1 candidate as a P2 hint.
const P1_RULES = new Set(['multi-word-name', 'shown-in-same-test']);

export const REVIEW_HINT_RULES = Object.freeze(Object.keys(REASONS));

/** Demote one P0 candidate (a P1 one for a P1 rule) to a listed P2 review hint. */
export function demoteToReviewHint(finding, rule) {
  if (!Object.hasOwn(REASONS, rule)) throw new TypeError('unknown review hint rule');
  if (!finding || finding.disposition !== 'candidate' || !(finding.severity === 'P0' || finding.severity === 'P1' && P1_RULES.has(rule))) return finding;
  finding.severity = 'P2';
  finding.reviewHint = { rule, reason: REASONS[rule] };
  return finding;
}
