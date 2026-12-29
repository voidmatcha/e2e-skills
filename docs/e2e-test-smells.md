# 24 E2E test smells in Playwright and Cypress

This catalog is the public reference behind `e2e-reviewer` and the Node scanner (`e2e-skills scan`). It focuses on tests that pass while proving little, tests that hide application bugs, and tests that fail for reasons unrelated to user behavior.

## Evidence Levels

Not every rule has the same kind of evidence. Treat mechanical checks as prompts for review, not as a replacement for reading the test.

| Evidence | Meaning | Examples |
|----------|---------|----------|
| Official practice | Matches Playwright/Cypress guidance or framework behavior. | Web-first assertions, user-facing locators, avoiding hard waits, avoiding focused tests in committed code. |
| Mechanical signal | Grep can reliably flag a suspicious pattern, but a reviewer may still need context. | `{ force: true }`, `.nth()`, `toBeAttached()`, `document.querySelector`. |
| Semantic heuristic | Requires human or LLM judgment over the test intent and surrounding code. | Name-assertion mismatch, missing Then, YAGNI POM members, zombie specs. |

The standalone scanner only fails CI on P0 findings by default. P1/P2 findings are review signals unless the project chooses a stricter threshold.

### Self-repository fixture exclusion (matters if you fork or vendor this repository)

This repository stores deliberate anti-patterns under `evals/files/`, `scripts/ci/fixtures/`, and `scripts/evals/skills/{e2e-reviewer,playwright-test-generator}/files/`, so scanning it would otherwise report its own fixtures as findings. A root scan silently skips all three path patterns, but only when the **scanned project** is an `e2e-skills` checkout, identified by `AGENTS.md`, `skills/e2e-reviewer/SKILL.md`, and `scripts/ci/test-reviewer-scanner.py` at its root. A directly requested fixture root or file is scanned. The decision never depends on where the scanner itself was installed, so a real copy, a symlink, and an in-repository run all agree.

A fork or vendored copy carries the same three files and is therefore treated as this repository. **If you add your own real tests under `evals/files/`, `scripts/ci/fixtures/`, or `scripts/evals/skills/{e2e-reviewer,playwright-test-generator}/files/` in a fork, a root scan will skip them without printing anything.** Put such tests on any other path or scan the fixture root or file directly. Every other directory is scanned normally, and projects that merely happen to use those names without the fingerprint files are unaffected.

## P0: Must Fix

| ID | Smell | Why it matters | Better pattern |
|----|-------|----------------|----------------|
| #1 | Name-assertion mismatch | The test name promises coverage the assertions never verify. | Add assertions for each important noun, or rename the test. |
| #2 | Missing Then | The test performs an action but never verifies the final user-visible state. P1 when the only proof is a success acknowledgment (toast, message, redirect) that would fail if the action failed but never reads the promised state back. | Assert the expected result and the dismissed/removed prior state; read server-held state back after a reload or through an API. |
| #3 | Error swallowing | `try/catch`, `.catch(() => {})` in POM/spec hide failures, including a test's own `throw` caught by its own `catch`. | Let the error fail the test; scope and justify known third-party noise. |
| #3b | Cypress `uncaught:exception` suppression | `cy.on('uncaught:exception', () => false)` globally swallows app errors; a `fail` handler that does not rethrow turns every failing test into a pass. Both can mask real production bugs. | Scope the handler to specific known errors and re-throw anything unexpected; end a `fail` handler with `throw error`. |
| #4 | Vacuous or retry-weakening assertion (P0/P1) | Invariant predicates, literals such as `expect(true).toBe(true)` and Locator-object truthiness are P0; weak attachment proof, one-shot values/URL, zero-timeout retry/deadline hazards, unproven absence, assertion loops over collections that may be empty, and an ARIA snapshot that omits a promised accessible name are P1. | Use web-first assertions such as `toBeVisible()`, `toHaveText()`, `toHaveURL()`, and `toHaveAccessibleName()` with finite local bounds; prove a collection is non-empty before its assertion loop. An assertion that reads back a response the same test stubbed belongs here too, but stays a Phase 2 judgement item with no scanner rule: [stub-echo v1](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks/blob/2992d57564bb5b0d7eae0650a64f392481211d41/snapshots/git-93afd3b105b869b15589634c88676230c7d92254/benchmarks/stub-echo-v1/README.md) adjudicated 78 candidates from twelve public repositories and found the defect in none of them. |
| #5 | Bypass pattern (5a P0, 5b P1) | Runtime `if (isVisible)` gates can skip the promised outcome entirely (P0), while `{ force: true }` bypasses actionability checks (P1). | Assert the condition directly; use `// JUSTIFIED:` for rare forced actions. |
| #7 | Focused test leak | `test.only`, `it.only`, or `describe.only` makes CI run a subset of the suite. | Remove `.only`; use CLI filters locally. |
| #8 | Missing assertion | A dangling locator or discarded boolean is the scenario's only intended verification, or a matcher is read but never called (`expect(x).toBeVisible;`, `expect(x);`). | Confirm no independent verification/failure evidence, then feed the locator into `expect()` or report the missing outcome as #2; call the matcher (`toBeVisible()`). |
| #12 | Missing auth setup | Protected-route tests can silently pass when a generic assertion also matches the login or another wrong surface. | Use `storageState`, auth fixtures, or explicit login setup; reserve P0 for demonstrated wrong-surface passes. |

## P1: Fix Before Trusting The Suite

| ID | Smell | Why it matters | Better pattern |
|----|-------|----------------|----------------|
| #6 | Raw DOM query | `document.querySelector` inside browser evaluation bypasses framework retry and actionability. | Use Playwright locators or Cypress queries. |
| #9 | Hard-coded sleep (incl. `cy.wait(ms)` #9b, `waitForLoadState('networkidle')` #9c) | Fixed waits are both slow and still racy. | Wait for UI state, URL state, or a specific network response. |
| #10 | Flaky selector/order pattern | `.nth()`, serial suites, unscoped accessible-name substrings, and Cypress async/assigned/continued action chains couple tests to unstable DOM, order, or command-queue state. | Use scoped semantic locators and self-contained setup; keep Cypress work in its command chain and re-query after actions. |
| #13 | Inconsistent POM usage | Raw spec actions duplicate an established same-page POM interaction boundary, proven by methods, selectors/workflow, or explicit convention. POM existence alone is insufficient. | Reuse the proven boundary; do not invent a wrapper merely because a POM exists. |
| #14 | Hardcoded credentials | Public repos leak secrets and private repos become tied to one environment. | Use environment variables, fixtures, or test accounts. |
| #15 | Missing await on Playwright expect | The async Locator/Page web-first assertion starts, but its Promise is not sequenced or observed; rejection is normally reported as an unhandled test/worker error with degraded attribution, while resolution can race later work. A discarded `expect.poll()`/`toPass()` is P0: Playwright resolves it as passed once its test ends. Sync value matchers are excluded. | `await expect(locator).toBeVisible()`. |
| #16 | Missing await on Playwright action | The action starts without an observed Promise, so actionability, ordering, and navigation can race later work; rejection is normally reported as an unhandled test/worker error with degraded attribution. | `await locator.click()` / `return Promise.all([locator.drop()])`. |
| #17 | Discouraged direct Page selector API | Selector-based Page actions give weaker locator composition, strictness, reuse, and error context. | Use `page.locator(selector).action()` or user-facing locators. |
| #18 | `expect.soft()` overuse | Critical soft assertions before a hard scenario gate let dependent work continue after a broken prerequisite. Playwright still fails the test at the end. | Hard-gate the scenario's primary state first; reserve soft assertions for independent details. |
| #19 | Module-level mutable state in test code | Top-level (column-0) mutable state in a test utility or POM (an initialised `let`, a `var`, or a mutated `const` container) persists across tests within a long-lived worker. Independent worker copies can generate the same supposedly unique value during parallel execution. | Move mutable state behind per-test setup (`beforeEach`, fixtures, or factories), or use runtime-unique values such as `Date.now()` plus random data or `testInfo`-scoped identifiers. |
| #20 | Unmocked real-backend writes | Confirmed writes reach shared or persistent state without a controlled test boundary. | Stub the write or document a disposable container, rollback fixture, isolated tenant/database, or equivalent controlled backend. |
| #22 | Optimistic UI without call proof | A write-control click asserted only via optimistically-updated UI can pass while the request never fires or fails server-side. | Pair the UI assertion with request proof: `page.waitForRequest()` / route-hit flag / `cy.wait('@alias')`. When the test promises persistence, add a server-backed re-fetch or an independent stored-state check; request proof alone does not show the write was kept. |

## P2: Maintainability

| ID | Smell | Why it matters | Better pattern |
|----|-------|----------------|----------------|
| #11 | YAGNI POM/util code + zombie specs | Unused locators, empty wrappers, single-use helpers, duplicated specs, and unexplained skips hide real coverage and slow review. | Delete unused members; inline single-use helpers; merge unique assertions into the stronger suite; explain remaining skips and add revisit anchors for long-lived ones. |
| #21 | Manually-captured session-file dependency | `storageState` JSON produced only by a human-run capture script rots silently: suites fail when the session expires and nobody remembers why. | Generate auth state programmatically in a setup project (API login + `storageState` write) on every run. |
| #23 | Fixture ignores render guards | A seeded fixture that fails the display component's early-return guards renders nothing, so the test asserts on an empty view. | Mirror every guard condition of the component under test in the fixture (e.g. `liked: true` for a Liked view). |

## Review Surface Beyond Grep

Some high-value checks need human or agent judgment:

- Does the suite cover error paths, empty states, edge cases, and role boundaries?
- Are third-party services mocked or avoided?
- Are route/intercept handlers registered before navigation or the triggering action?
- Can every test run alone, in parallel, and under sharding?
- Are accessibility semantics, keyboard navigation, and focus states covered for critical flows?
- Should visual appearance be covered by visual diffing instead of brittle CSS assertions?
