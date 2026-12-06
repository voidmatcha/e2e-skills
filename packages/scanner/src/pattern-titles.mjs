// SPDX-License-Identifier: Apache-2.0
// Display names for the text report. They repeat the reviewer taxonomy titles
// (scripts/ci/lib/reviewer_taxonomy_contract.py); CI fails when they differ.
// A detector sub-ID such as #4f or #10c is shown under its parent pattern.
export const PATTERN_TITLES = Object.freeze({
  '1': 'Name-Assertion',
  '2': 'Missing Then',
  '3': 'Error Swallowing',
  '3b': 'Cypress uncaught:exception suppression',
  '4': 'Vacuous / Retry-Weakening Assertions',
  '5': 'Bypass Patterns',
  '7': 'Focused Test Leak',
  '8': 'Missing Assertion',
  '12': 'Missing Auth Setup',
  '6': 'Raw DOM Queries',
  '9': 'Hard-coded Sleeps',
  '10': 'Flaky Test Patterns',
  '13': 'Inconsistent POM Usage',
  '14': 'Hardcoded Credentials',
  '15': 'Missing await on expect',
  '16': 'Missing await on action',
  '17': 'Discouraged direct Page selector API',
  '18': '`expect.soft()` dependency leak',
  '19': 'Module-Level Mutable State',
  '20': 'Unmocked Real-Backend Writes',
  '22': 'Optimistic UI Without Call Proof',
  '11': 'YAGNI + Zombie Specs',
  '21': 'Manual Session-File Dependency',
  '23': 'Fixture Ignores Render Guards',
});

/** The parent pattern of a finding ID, as `#4 Title`, or null when unknown. */
export function patternLabel(patternId) {
  const id = typeof patternId === 'string' ? patternId.replace(/^#/, '') : '';
  const parent = Object.hasOwn(PATTERN_TITLES, id) ? id : /^[0-9]+/.exec(id)?.[0];
  return parent && Object.hasOwn(PATTERN_TITLES, parent) ? `#${parent} ${PATTERN_TITLES[parent]}` : null;
}

// What each detector sub-ID looks at, in a few plain words. It names the
// source shape, not a verdict: a candidate still needs review. IDs without a
// letter are covered by the pattern title above. Keys carry the leading `#`.
export const CHECK_NOTES = Object.freeze({
  '#4a': 'assertion whose condition is true for any value (for example a count >= 0)',
  '#4b': 'positive toBeAttached(); it passes while the element is anywhere in the DOM',
  '#4c-4e': 'state or content read once, then asserted without retrying',
  '#4f': 'truthiness assertion on a Locator or element object, which always exists',
  '#4g': 'timeout: 0 on an assertion, action or command (no retry, or no deadline)',
  '#4h': 'page.url() read once, then asserted without retrying',
  '#4i': 'absence assertion on an element never shown to be able to match',
  '#4k': 'assertions inside a loop over a collection that may be empty',
  '#5a': 'assertion that runs only when a condition holds',
  '#5b': 'force: true, which skips the actionability checks',
  '#8a': 'locator statement with no action or assertion',
  '#8b': 'boolean state read (such as isVisible()) whose result is not used',
  '#8c': 'expect() or a .should() callback that never calls a matcher',
  '#9b': 'Cypress cy.wait() with a fixed time',
  '#9c': 'waiting for network idle as a readiness check',
  '#10a': 'positional selector (such as first(), last() or nth())',
  '#10b': 'serial Playwright suite',
  '#10c': 'accessible name matched as a substring, not exactly',
  '#10d': 'Cypress async callback mixing promises with queued commands',
  '#10e': 'Cypress command return value assigned to a variable',
  '#10f': 'Cypress chain that continues after an action',
  '#11c': 'skipped test without a reason',
});

/** The plain note for a detector sub-ID, or null when the pattern title already says it. */
export function checkNote(patternId) {
  return typeof patternId === 'string' && Object.hasOwn(CHECK_NOTES, patternId) ? CHECK_NOTES[patternId] : null;
}
