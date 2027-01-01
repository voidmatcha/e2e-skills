# Pattern Reference

The exact contract for each of the 24 patterns — detection semantics, severity rationale, false-positive exclusions, JUSTIFIED handling. `pattern-ids.md` is the at-a-glance ID/severity index (the Quick Reference); this file is the authority for per-pattern behavior. CI parity (scripts/ci/review.sh Checks 3b/3c) validates the `### P0/P1/P2 —` section placement and `#### <id>.` headers in THIS file against that table.

Detailed specification for the 24 anti-patterns that Phase 1, Phase 2, and Phase 2.5 execute. Do **not** re-run these checks as a separate pass — the phases above already cover them. When emitting a finding, consult the matching section here for the canonical Symptom / Rule / Fix wording. Grouped by severity: P0 items are silent always-pass bugs, P1 items waste CI time or mislead developers, P2 items are maintenance concerns.

**Important:** `test.skip()` with a reason comment or reason string is intentional — do NOT flag or remove these. Only flag assertions gated behind a runtime `if` check that cause the test to pass silently (see #5a).

---

<!-- Manual index: keep in sync with pattern-ids.md. CI 3b/3c does not validate this block. -->
## Pattern index

Navigation aid only — `pattern-ids.md` and the per-pattern sections below are authoritative for severity; if this table ever disagrees, they win. Find a pattern here, then read its section below. Sub-IDs are documented inside their base block: `#4a–#4k` in `#### 4.`, `#5a`/`#5b` in `#### 5.`, `#8a`/`#8b` in `#### 8.`, `#9b`/`#9c` in `#### 9.`, `#11a`–`#11c` in `#### 11.`, `#10a`–`#10f` in `#### 10.` (`#4`, `#5`, and `#10` span two severities — the base section carries both).

| Severity | Pattern IDs |
|----------|-------------|
| **P0 — Must Fix** (silent always-pass) | #1 name-assertion mismatch, #2 missing Then, #3 error swallowing, #3b Cypress uncaught:exception, #4 invariant/vacuous-object assertions (#4a/#4f), #5a conditional bypass (in #5), #7 focused-test leak, #8 missing assertion (#8a/#8b), #12 missing auth |
| **P1 — Should Fix** (poor diagnostics or retry robustness) | #4 non-retrying/weak assertions (#4b–#4e/#4g–#4k), #5b force:true (in #5), #6 raw DOM query, #9 hard-coded sleep (#9b/#9c), #10 flaky patterns (#10a–#10f), #13 inconsistent POM, #14 hardcoded creds, #15 missing await on expect, #16 missing await on action, #17 discouraged direct Page selector API, #18 expect.soft overuse, #19 module-level state, #20 unmocked writes, #22 optimistic UI |
| **P2 — Nice to Fix** (maintenance) | #11 YAGNI + zombie specs (#11a/#11b) + reason-less skips (#11c), #21 manual session file, #23 fixture render guards |

### P0 — Must Fix (silent always-pass)

Tests pass when the feature is broken. No real verification is happening. Always check these.

#### 1. Name-Assertion Alignment `[LLM-only]`

**Symptom:** Test name promises something the assertions don't verify.

```typescript
// BAD — name promises a specific status value but only checks visibility
test('should display account status Active', async ({ page }) => {
  await expect(status).toBeVisible();  // no status content check
});
```

**Rule:** Every explicit promised outcome, state transition, or acceptance clause in the test name must have corresponding evidence. Add it or narrow the title.

When an explicit output promise is supported only by a progress or health indicator, trace what produces that indicator; if it advances without observing the promised output, it proves progress or health rather than that output. When progress or health itself is the promised outcome, those checks suffice; retain the rendering-only visibility exception.

Visibility can prove a rendering-only promise; require content, identity, or value assertions only when the title or acceptance contract promises them. A fixture that makes an existing rendering assertion fail does not make that assertion absent: report a confirmed render-guard mismatch under #23 without inventing #1.

Interpret nouns by the user-visible contract, not as isolated implementation tokens. A success confirmation can substantiate that a submit action completed; do not also report #1 merely because the test does not inspect the request directly. Missing route isolation or request proof belongs to #20/#22 unless the title explicitly promises a specific payload, status, or request shape.

**Procedure:**
1. Parse the title into user-visible promises.
2. Trace each promise to an assertion, request proof, redirect, or equivalent
   observable evidence.
3. A promise with no evidence is a finding; implementation nouns and helper
   steps that are not promised outcomes are not.

**Severity:** P0 when no promised outcome in the title has evidence: a status code, navigation, or visibility check that observes none of the promised nouns leaves the test green while the feature is broken. When the test really verifies at least one promised outcome and a further promise goes unchecked, such as "should update X and Y" asserting X only, report #1 at P1, following the P0 boundary in `references/reporting.md`. Judge each title separately; one partial title does not lower another title's P0.

**Primary line:** Anchor #1 to the test/setup declaration whose title contains the unverified promise. A constant or unrelated assertion that fails to prove the noun is supporting evidence, not a second #1 finding.

**Common patterns:** "should display the saved status value" with only `toBeVisible()` (no value check), "should update X and Y" with assertion for X but not Y, "should validate form" with only happy-path assertion. Rendering-only promises can be satisfied by visibility.

#### 2. Missing Then `[LLM-only]`

**Symptom:** Test acts but doesn't verify the final expected state.

```typescript
// BAD — toggles but doesn't verify the dismissed state
test('should cancel edit on Escape', async ({ page }) => {
  await input.click();
  await page.keyboard.press('Escape');
  await expect(text).toBeVisible();
  // input still hidden?
});
```

**Rule:** For toggle/cancel/close actions that the title or acceptance contract promises, verify both the restored state AND the dismissed state. Helper actions used only to reach another asserted outcome do not each create a separate Then obligation.

**Procedure:**
1. Identify the action verb (toggle, cancel, close, delete, submit, undo)
2. List the expected state changes (element appears/disappears, text changes, count changes)
3. Check that BOTH sides of the state change are asserted

**Common patterns:** Cancel/Escape without verifying input is hidden, delete without verifying which entities were removed, submit without verifying form resets, tab switch without verifying previous tab content is hidden.

**Partial updates:** An untested edit is a coverage gap, not a finding against another scenario. If the scenario promises to preserve omitted fields, check a fresh read of the same record for both the change and a known preserved value. For example, changing tags alone could erase the body while the new tags still appear. Respect full replacement and explicit clears. A redacted response cannot prove loss. Use an authorized observable without exposing secrets, or state what remains unverified.

**Check the promised state:** A cleared highlight can leave a chip and its submitted value intact. Prove prior presence. If the list reloads, wait for the updated rows or a successful empty state before checking absence. A loading skeleton can hide every row. Verify the remaining items and any promised form value. For “select all”, a single option cannot distinguish all from first or last. Use multiple distinct options when the scenario allows them. A form value alone cannot prove server persistence.

**Exact outcomes:** A substring like `2 items` also matches `12 items`. Match the whole counter or parse the quantity when the number matters. If initial focus is promised, check it before `fill` can move focus. If the active filter itself matters, verify its selected state even when two filters show identical rows. Do not add these requirements to scenarios that promise only the resulting text or rows.

**Subset removal identity:** A count is a valid removal check only when the action removes every matching item or the items cannot be told apart. For a subset of distinguishable entities, require the identity of the survivors or of the removed items. Selecting 2 of 3 named rows, deleting, then asserting only `toHaveCount(1)` still passes when the wrong two rows are deleted; report #2 at the delete action. A re-fetched count that proves the request ran satisfies #22's call proof, not this identity proof.

```typescript
// BAD — 2 of 3 distinguishable rows deleted; any 2 deletions leave count 1
await row('A').check(); await row('B').check();
await page.getByRole('button', { name: 'Delete' }).click();
await expect(rows).toHaveCount(1);

// GOOD — the survivor's identity is asserted
await expect(rows).toHaveText(['C']);
```

**Session-ending actions (logout, session revocation, password change):** the promised outcome is that the server rejects the old credential. A redirect to `/login`, a hidden avatar, or a protected page loaded in the same browser context after logout proves only the client effect: the client already dropped the cookie or token, so the server still rejects the next request when server-side invalidation is deleted. When the title or contract promises logout, sign-out, revocation, or session invalidation and the only checks are those client effects, report #2 P0 at the logout/revoke action: the client effect is not the session end the title promises. Proof is one of: the saved cookies or token replayed in a fresh context (`browser.newContext({ storageState })`, `request.newContext` with the old `Authorization` header) and rejected, or a session-validate/`/me` API called with the old credential expecting `401`/`403`. Do NOT flag a test that replays old cookies or the old token and asserts rejection, a test that calls a validate API with the old credential expecting `401`, or a UI test whose title promises only navigation (`logout button navigates to /login`) and asserts that navigation.

**Acknowledgment-only proof:** a success toast, flash message, alert, or redirect to the list proves that the client saw a success response, not the state the title promises. The client shows it after any 2xx, so a server that answers 200 without deleting the branch, removing the member, storing the new amount, or disabling 2FA still passes. When the title or contract promises the resulting server-held state (`removes the member`, `updates the coupon amount`, `disables email 2FA`) and every check is such an acknowledgment, report #2 P1 at the action, and fix it by reading the state back: the row or value after `page.reload()`, a re-opened edit form, or an API `GET`. **Precedence (one rule for every acknowledgment, URL checks included):** P1 is the floor; P0 needs evidence that the checked toast, message or navigation appears whether or not the write succeeds: the source runs it in a `finally`, before the request is awaited, or after a caught and ignored error, or the test navigates there itself. Then the check is not even an acknowledgment, and when it is the only check of a promised delete or save, report #2 P0. The assertion's syntax decides nothing: a negative URL check (`not.toHaveURL(editUrl)`) that fails when the write fails, because the app leaves the edit page only on success, is P1, and a positive `toHaveURL(listUrl)` after an unconditional redirect in `finally` is P0. When the handler is unavailable, report P1 and record whether it is P0 as `NEEDS-CONTEXT` in `Limitations/exclusions`. Tie-break with #22: a toast or message the client renders from a real success response is this #2 P1; UI state set without using the write's response (optimistic, or after an awaited call whose result is ignored) is #22 P1 at the same action. Report one finding per action, not both. Do NOT flag a test whose title promises only the message or the navigation (`a toast appears`, `navigates back to the list`), or a test that also reads the promised state back.

**Negative-only filter.** `expect(page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first()).toBeVisible()` passes on any notice that lacks the excluded word, including one unrelated to the action, so it is not even an acknowledgment: the negative filter is itself the evidence that the check passes whether or not the write succeeds. When it is the only check of the action's outcome, report #2 P0 at the action; fix it by naming the expected text (`getByText('Refund processed successfully')`) and reading the state back. The scanner lists this shape as a P2 review hint (`reviewHint.rule: negative-filter-oracle`), outside the P0 counts.

**Ends on the action.** The title promises a create, save, update, delete or similar change, and the last thing the test does is click the control that should make it: `await dialog.getByRole('button', { name: 'Update password' }).click();`, perhaps followed by a fixed wait. Nothing after the click can fail, so a rejected form or a server that does nothing passes. Report #2 P0 at that action, unless something the test runs later does check it: a fixture teardown or `afterEach` that reads the state, or the next test of a suite that keeps its state. An earlier assertion that the button was visible is not such a check. Do not report a final click that only restores or cleans up after an outcome the test already asserted. The scanner lists this shape only for titles that promise a removal, as a P2 review hint (`reviewHint.rule: unverified-final-removal`) outside the P0 counts; look for the other changes yourself. It follows `test.step`, `.within` and `.then` callbacks, and helpers, page objects and Cypress commands it can resolve, and stays silent on an unresolved call.

**Guard rejection by status class:** a test that promises a specific guard rejects a request (CSRF token, missing session, role check, account lockout, rate limit) and asserts only a class of failure (`expect(res.status()).toBeGreaterThanOrEqual(400)`, `expect(res.ok()).toBe(false)`, `.not.toBe(200)`, a list such as `[401, 423]`) also passes when the guard is gone and the request fails for another reason: an unknown action answering 400, a wrong password answering 401 instead of the lockout's 423. Report #2 at the request. It is P0 when the source or the test itself shows the request fails without the guard (an invalid action, payload or route, the same 401 the attempts before the lockout already received); otherwise P1. Fix it by asserting the guard's exact status and, when the app sends one, its error body (`toBe(403)` with `{ error: 'invalid CSRF token' }`). Do NOT flag a test that asserts the exact code, a contract that promises only some failure (`rejects malformed input`), or a range the API documents as the guard's response.

**Negated full-text match:** `toHaveText` with a string compares the element's whole normalized text. `expect(userInfo).not.toHaveText('Admin')` on a panel that also holds a name, username and email is never exactly `Admin`, so it passes whether or not the role is still listed. When such a check is the only proof of a removal or change, report #2 P0 at the action (the assertion passes in either state); fix it with `not.toContainText('Admin')` on the element that lists roles, after a positive anchor that it rendered. Do NOT flag it on an element whose whole text equals the compared value in the wrong state: a button label, a status badge, a select trigger that reads `Select a model` until a model is chosen, or `not.toHaveText('')` on a value cell.

**Hidden option text in a container match:** `toContainText`, `toHaveText` with a regex, Cypress `contain.text` and `should('contain', ...)` read `textContent` by default, which includes the labels of every `<option>` in a `<select>` and text in hidden or screen-reader-only elements. `expect(memberRow).toContainText('Admin')` on a row that holds a role `<select>` with `<option>Admin</option>` passes whatever role is stored, because the option label is always there. Before reporting, check the matcher against the wrong-state DOM: (1) its effective text source: with `useInnerText: true` Playwright reads `innerText`, so `display:none`, `hidden` and other unrendered text does not count, while visually hidden but rendered (sr-only) text still does; (2) its whole predicate: a substring must appear in the counted text, and a regex must match that text as a whole (`/Current role: Admin/` is not satisfied by an option labelled `Admin`). Report #2 P0 at the action (the assertion proves nothing, as with a negated full-text match) only when the source shows that text the matcher counts satisfies the complete predicate with the promised change absent, and the match is the only proof of the change; fix it by asserting the selected value (`expect(row.getByRole('combobox')).toHaveValue('admin')`, or the selected option) after `page.reload()`, or by scoping the match to the visible badge or cell that shows only the current value. Do NOT flag `toHaveValue` or a selected-option check on the select, a match scoped to a badge or cell outside the select, expected text that differs from every option label and hidden text in the container, hidden text that `useInnerText: true` excludes, or a regex or longer string that the hidden text alone cannot satisfy.

**Unsubmitted form edit:** inside an edit form with a Save or Update button, a remove or edit control often changes only local form state (a `useFieldArray` `remove()`, a row dropped from component state); the server sees the change only when the form is submitted. A test whose title promises deleting or changing a persisted item (`can delete the secondary email`) that clicks such a control, never submits, and asserts only that the field or row is gone wrote nothing at all, so it passes with the server's delete removed. Report #2 P0 at the remove or edit action only with affirmative evidence that persistence depends on the submission the test never performs: the source shows the handler touches only form state, and nothing else persists it (no API call in the handler, no autosave effect or save-on-change subscription). It is #2, not #22, because no write is sent at all. An unclicked Save/Update button alone is not that evidence: the same form may delete a row at once through its own API call, or autosave. When the handler or the form's implementation is unavailable, record the action as `NEEDS-CONTEXT` in `Limitations/exclusions` with this question, not as P0. Fix a confirmed case by submitting, waiting for the save response, reloading, and asserting the item is gone. Do NOT flag a test whose title promises only the form behavior (`removes the row from the form`), a control whose handler calls the API itself, a form that autosaves the change, or a test that submits and re-reads later. An immediate API delete or an autosave may still need #22's call proof.

**Stubbed write claimed as the server effect:** the test fulfils the write it is about with `page.route`/`context.route` `route.fulfill(...)` or a `cy.intercept` static response (a POST, PUT, PATCH or DELETE, or a create, save, update or delete URL), and its title or steps promise the server-side result: `creates a backup`, `updates the business profile`, `renames the account`, `deletes the session`. The stub answers success whatever the server would do, so the response can prove only how the client reacts. When every check is the stubbed response, a toast or alert rendered from it, or a bare `cy.wait('@alias')` (it shows a matching request left the client, not what it carried or what the server did), report #2 P1 at the action. Report #2 P0 when the proof would pass even if the client never sent the write: a stubbed read-back (`GET` fulfilled with the new name, a fixture list that already holds the created record) echoes the value the test then asserts, or the toast appears before or regardless of the stubbed call. Fix by asserting the request the client sent (method, URL and body through `waitForRequest`, `route.request().postDataJSON()` or `cy.wait('@alias').its('request.body')`) and naming the test for that client contract, or by running against a disposable backend and reading the state back. Do NOT flag: a test whose stub returns an error, a delay, a timeout or a boundary value and whose checks are the error, loading, retry or validation UI (most route stubs on writes are these); a test whose title promises only UI behavior (`shows the success toast`, `disables Save while saving`); a test that asserts the request body or URL of the stubbed write, which is the strongest proof a stubbed test can give; and a pass-through or spy handler (`route.continue()`, `route.fetch()`, `cy.intercept` without a static response) that lets the real write reach the server. This is consistent with #20, which asks for a stub or another isolation boundary on real writes: stubbing is right, claiming the server effect is not. When the UI under the stub is optimistic and nothing proves the call at all, it is #22 at the same action; report one finding per action.

**Do NOT flag (Phase 2 accept-criteria): the verification is often non-obvious; confirm it is *truly* absent before flagging.** These bullets do not clear a test that matches § Acknowledgment-only proof, § Stubbed write claimed as the server effect, § Negated full-text match, § Hidden option text in a container match or § Unsubmitted form edit above; those paragraphs decide it. Otherwise a delete/remove test is fine when any of these is present:

- **API / request test:** a `request('DELETE')` / `request.delete()` followed by a GET asserting `status()` is `404` — the 404 *is* the removal assertion (not a missing-then).
- **Cleanup / teardown:** the delete sits in `afterEach`/`afterAll`/`after()` or a test titled `Cleanup:`/`teardown` — its job is teardown, not user-facing verification (the create test owns that assertion).
- **Helper-embedded assertion:** the delete runs through a shared helper (e.g. `deleteElement(name)`, `deleteRancherResource(...)`) that asserts removal internally — read the helper before flagging.
- **Non-standard negative assertion:** `toHaveCount(0)`, `toBeEmpty()`, `toBeNull()`, or `isVisible()` captured into a variable then `toBe(false)` are all valid absence checks — **provided the locator was proven able to match** (it was asserted present or acted on somewhere in that test's execution path, before or after the absence check). An absence assertion on a locator that never matched anything satisfies #2 while proving nothing; that is #4i, not an accept-criterion.
- **Non-entity "remove":** editor text/image, a CSS class/style, diacritics, or whitespace being "removed" is not entity deletion — judge by the noun in the title, not the verb.
- **Different promised outcome:** a helper closes, toggles, or navigates while
  the title promises another final state that is asserted. Do not invent a
  second acceptance criterion for the helper action.
- **Already-true end state:** if the final-state assertion is real but the start state already satisfied it (switching to the language already shown, a badge an earlier step already showed), report P1, the same weakness as #4i, not P0.
- **Write-contract overlap:** the user-visible result is asserted, but the
  source, helper, or fixture confirms a real backend write or optimistic UI
  without request proof. Report #20/#22, not an additional #1/#2. An action
  name alone is not evidence that a backend call or optimistic update exists.

Only flag a delete/remove candidate when the test performs a real entity-delete
action (a click/dispatch on a delete/trash/remove control) and **none** of the
above verifications follow.
A success toast, snackbar or redirect after the delete is not on this list: it is
an acknowledgment, decided by § Acknowledgment-only proof (P1 when the title
promises server-held state, P0 only when it appears whether or not the write
succeeds).
Anchor the finding to the action line whose promised result lacks proof.
If the same missing effect also makes the title incomplete, classify it once as
#2 at this causal action. Reserve #1 for title-promised outcomes that do not
reduce to a more specific state-changing action with a missing postcondition.

#### 3. Error Swallowing `[grep-detectable + LLM]`

**Runner lifecycle exit (Playwright/Cypress):** A configured Playwright `globalSetup` or `globalTeardown` module that calls `process.exit(0)` or `process.exit()` can terminate the runner before it reports failed tests. The same risk applies to a Cypress `setupNodeEvents` `after:run` handler. Classify this as #3 P0 when the zero exit can run after failures: the process reports success regardless of test results. Anchor at the exit call. The scanner resolves literal string paths (including arrays) from `playwright.config.*` and reports zero-exit calls in the code those pinned modules run (top-level statements, the exported setup/teardown function and the local functions it calls) or in a direct or locally named Cypress `after:run` callback as #3 candidates. An exit inside a signal handler (`process.on('SIGINT'|'SIGTERM', ...)`, any literal `SIG*` name) or a `require.main === module` (or `import.meta.main`) block runs only on a signal or a direct execution and is not reported; an `exit`, `beforeExit` or error-event listener runs on every exit and is reported. A nonzero exit or setting `process.exitCode = 1` on a failure path is not this smell; neither is an exit in an unrelated child-process script or a lifecycle file without an exit. Prefer returning from setup/teardown and letting the runner set its final status.

**CI ignores the E2E failure (run level):** a GitHub Actions step or job that runs the E2E suite and cannot turn red hides every failing test the same way. The scanner reads `.github/workflows/*.yml` and the project's `package.json` scripts, never runs them, and finds an E2E run (`playwright test`, `cypress run`, the `cypress-io/github-action` step, or an `npm`/`pnpm`/`yarn`/`bun` script that reaches one of them) whose failure is discarded by `continue-on-error: true` on the step or the job, by `|| true`, `|| :`, `|| exit 0` or `|| echo ...` after the command, or by `; exit 0` where the shell keeps going after an error (a package.json script, or a step after `set +e`; GitHub's default `bash -e` stops at the failing command first). A later step that reads `steps.<id>.outcome` or `steps.<id>.conclusion`, or another job that reads `needs.<job>.result`, decides the result and clears the step-level or job-level ignore. `|| echo ... >> $GITHUB_OUTPUT` records the exit code, so it is a review hint, not an ignore. Classify it as #3 P0 (variant `ci-ignored-e2e-failure`, a P0 candidate) only when the ignore is unconditional and the run is the only gate: the workflow runs on `push`, `pull_request`, `pull_request_target`, `merge_group` or `schedule`, and every E2E run in such workflows ignores its failure. Otherwise (another E2E run still fails on error, the workflow is manual or reusable, or `continue-on-error` is an expression such as `${{ matrix.experimental }}`) it is listed as a P2 review hint (`ci-ignore-not-sole-gate`). `--pass-with-no-tests` on an E2E command is always a P2 hint (`ci-pass-with-no-tests`): it hides only an empty selection. A `# JUSTIFIED: <reason>` comment on the line directly above the reported line documents an advisory, quarantine or soak lane: the P2 hint is suppressed, and a P0 candidate stays listed as `JUSTIFIED-REVIEW` like any other P0. Anchor at the `continue-on-error` line, the command line, or the package.json script that holds the ignore. Not this smell: `npx playwright install ... || true`, `playwright test --list`, and a run whose failure a later step or job checks. Fix by removing the ignore, or by making the advisory lane explicit (a separate non-required job with a `# JUSTIFIED:` reason) while a required job still runs the suite.

**Symptom (POM — grep):** empty/fallback Promise catch callbacks such as `.catch(() => {})`, optional-call `.catch?.(() => {})`, `.catch(function () {})`, or `.catch(() => false)` on awaited operations — caller never sees the failure. Async, named, and parameterized function-expression callbacks carry the same semantics and must not bypass review.

**Symptom (spec — LLM):** `try/catch` wrapping assertions — test passes on error instead of failing.

```typescript
// BAD POM — caller thinks execution succeeded
await loadingSpinner.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});

// BAD spec — silent pass on assertion failure
try { await expect(header).toBeVisible(); }
catch { console.log('skipped'); }
```

**Rule (POM):** Remove `.catch(() => {})` / `.catch(() => false)` from wait/assertion methods. If the operation can legitimately fail, the caller should decide how to handle it. Only keep catch for UI stabilization like `input.click({ force: true }).catch(() => textarea.focus())`.

**Rule (spec):** Never wrap assertions in `try/catch`. Use `test.skip()` in `beforeEach` if the test can't run. A real assertion on a swallowed catch path is P0 unless the identical check is re-asserted unswallowed later, control flow makes the test fail regardless, or a `// JUSTIFIED:` marker directly above the `catch` line documents the intent; a prose comment calling the check soft, a bonus, optional or best-effort is not that marker, and a later assertion on a different fact does not excuse it. For swallowed non-assertion operations, judge the exemption by consequence, not by where the code sits: `try/catch` is **exempt only when the swallowed failure cannot change what the test proves** — best-effort teardown, cache cleanup, an optional element nothing asserts on. Classify by API, not by stated purpose: a web-first `expect(...)` matcher (including `expect.poll` and `toPass`) used as a wait or readiness gate is still a real assertion and follows the assertion rule above. By the same measure **a swallowed wait, gate, or status check that a later assertion depends on is in scope**, even though it is not itself an assertion, because suppressing it lets the test reach that assertion in a state it never verified, or skip it. Dependence is judged by outcome. It covers:

- a fallback value (`.then(() => true).catch(() => false)`, a caught flag, a swallowed `isVisible`/`count` read) that gates later assertions or sends the test to an early `return`. The catch path skips them, which is a silent pass. Judge that gate by the #5a load-bearing test and report it once.
- a fallback that replaces the action under test with another route to the same state (`page.goBack()`, `page.goto(url)`, `page.evaluate`, an API call). A later assertion on that state is not independent verification, because the fallback produced it. Only stabilization fallbacks that still exercise the same control, such as a force-click or focusing the same input, stay exempt.

It does not cover an assertion that passes for every value of the swallowed result, such as `expect(x || true).toBeTruthy()`, or `expect(n).toBeGreaterThanOrEqual(0)` when `n` is a count or length that cannot be negative (a helper that can return `-1` is not covered). Report that as #4 at the assertion line and return FALSE-POSITIVE for the #3 candidate.

**Scanner tiering:** the rule above is the review contract; the deterministic scanner emits empty catches as `[LLM-TRIAGE]`, including attached catches on hard asynchronous assertions. Custom or shadowed receivers and recorded soft failures need contextual review because the candidate may not be a real catchable assertion. A synchronous matcher followed by an attached Promise `.catch()` throws before that `.catch()` can attach, but a synchronous assertion inside a surrounding `try/catch` is swallowed. A real swallowed assertion is P0 unless the identical check is re-asserted unswallowed later, control flow makes the test fail regardless, or a `// JUSTIFIED:` marker directly above the `catch` line documents the intent; a prose comment calling the check soft, a bonus, optional or best-effort is not that marker, and a later assertion on a different fact does not excuse it. For swallowed non-assertion operations — action, navigation, query, readiness, status, and cleanup catches — Phase 2 must establish that a later assertion depends on the operation (by outcome, as defined in the Rule) without independent meaningful verification before confirming P0; otherwise they remain candidates, not counted defects. Independent verification means an unswallowed assertion that would fail if the swallowed operation had failed: an exact-name `toBeVisible()` on an element that exists only in the intended state counts, while text, a URL prefix or a count that also holds without the promised outcome does not. If the consuming code is not visible (the calling spec, the `.feature` scenario, or the shared step definitions), the verdict is NEEDS-CONTEXT, never CONFIRMED; a dependency guessed from step or helper names does not count. Judge each catch path separately. A timeout path is covered when an earlier unswallowed check already fails the test whenever the target is absent. A non-timeout path (strict-mode violation, closed page, detached frame) confirms P0 only when the staged code shows it is reachable, for example a locator that demonstrably matches more than one element. The scanner emits no candidate where no later assertion can depend on the swallowed operation: a non-assertion `.catch()` inside the `finally` of a Playwright test's last statement, or in an `afterEach`/`afterAll` hook, with no `expect` after it in that callback; and a `locator.waitFor()` whose `.catch()` is followed in the same block by an awaited web-first assertion on the same locator that proves the waited state. The Node scanner reports a `try/catch` as a candidate when the catch is empty, only logs (`console.*`, `Cypress.log`) or returns nothing or a literal, and the try body calls a proven `expect` matcher (awaited when it is web-first; not `expect.soft`) inside a test, hook or step callback, or calls the enclosing helper's own function parameter while some same-file caller, or a caller in a pinned module that imports the helper, passes an asserting callback. It also reports `.then(onFulfilled, onRejected)` on an assertion, `.catch(handler)` with a same-file named handler, a discarded `await Promise.allSettled([...])` of proven expect matchers in a test body, and, in a helper module that tests import, only a swallowing catch around an assertion, a called callback or a promise parameter. An unawaited web-first matcher rejects outside the try and is #15 instead. A catch that calls `test.skip()`, `test.fixme()`, `testInfo.skip()` or `this.skip()` ends the test as skipped, so it swallows the failure even when a `throw` follows. The legacy scanner also emits a `try/catch` as `[LLM-TRIAGE]` when the catch's own try body, paired by brace balance, holds a web-first matcher, a readiness or network wait, a poll, an `expect`, a Cypress `wait`/`get`/`contains`, a Page Object helper named for a check (`verifyX`, `ensureX`, `xVisible`), or a `throw`, unless it proves all-path propagation or a named application-error allowlist; assertion candidates follow the assertion rule and non-assertion candidates follow the dependency rule. An inverse guard that swallows the framework's timeout or assertion failure remains a Phase 2 candidate. A guard `throw` inside the try body also qualifies, so a try that only validates input can be a candidate. The hit line is the `catch` line, so a `// JUSTIFIED:` marker for it goes on a comment line directly above the `catch` line; anchor a confirmed finding at the protected assertion or non-assertion operation. Pairing runs on lexed source (comments, string and template contents, and regex literals removed), so a brace inside a literal or a `throw` in a comment does not change the verdict; it looks back at most 400 lines from the catch, and a try that starts further up leaves the catch to the bounded sweep. Quotes in simple same-line JSX text bounded by matching ordinary opening and closing tags, such as `<p>Don't panic</p>`, are inert. Quotes in multiline JSX text, fragments, or text following a nested child can still unbalance this deliberately bounded lexer and leave a catch unpaired; the bounded sweep covers those cases.

**#3 review hint:** the scanner lists `await x.act().catch(() => undefined);` as `[P2?][REVIEW-HINT]`, not as a P0 candidate, when the result is discarded (an expression statement, optionally awaited or `void`), the handler takes no parameter, and the receiver is a direct method call that is not a wait or navigation, a state check (`isVisible` and the other boolean reads), `count()`, a matcher, `toPass`, `poll`, `test.step`, a Promise combinator, `then`/`finally`, an assertion-named helper (`expect*`, `assert*`, `verify*`, `check*`, `ensure*`, `should*`, `validate*`, `wait*`) or a call that takes a callback. Nothing reads the fallback, so the only open question is whether a later step depends on the swallowed call. An empty block body (`() => {}`), a stored or returned result and every other fallback keep the P0 candidate.

**#3 optional-click hint:** the scanner also lists `if (await x.isVisible().catch(() => false)) { await x.click(); }` as `[P2?][REVIEW-HINT]` (`reviewHint.rule: optional-click`) when the swallowed `isVisible()` read is on a proven Locator, the handler takes no parameter and returns `false`, and the read is the whole, un-negated condition of an `if` without `else`, either directly or through one `const` that nothing else reads. Every statement of the branch must be a click (`click`, `dblclick`, `tap`) on that Locator or on a Locator chained from it (`box.getByRole('button', ...).click()`), or a fixed `page.waitForTimeout(...)`. It dismisses or opens an optional control, so the only review question is whether the click is the step under test. A negated read, an `else`, a `return`, `continue`, navigation, assertion or helper call in the branch, or a read used more than once keeps the P0 candidate.

**Effective timeout (Playwright swallowed wait or action) — refute first:** a `.catch` or `try/catch` around a Playwright wait or action can swallow a `TimeoutError` only when that call has a finite timeout. Establish it before any silent-pass verdict: (1) an explicit `{ timeout: N }` option with N > 0; (2) config `use.actionTimeout` > 0 for actions and `waitFor`, `waitForSelector`, `waitForResponse`, `waitForRequest`, `waitForEvent`, `waitForFunction`, or `use.navigationTimeout` > 0 for `goto`, `reload`, `waitForURL`, `waitForLoadState`, `waitForNavigation` (`actionTimeout` does not bound navigation); (3) `page.setDefaultTimeout` / `context.setDefaultTimeout` or `setDefaultNavigationTimeout` in scope, or `test.use({ actionTimeout })`; (4) for an expect-based wait, `expect.timeout` or its 5000 ms default. Playwright Test defaults `actionTimeout` and `navigationTimeout` to 0 (no limit). Read the config the runner actually uses (a `--config` script, a `projects[].use` override), not only `playwright.config.*`. With no finite timeout, a target that never arrives keeps waiting until the test timeout fails the test, and a test timeout cannot be caught, so the catch fires only on non-timeout errors (closed page, detached frame, strict-mode violation). Then the silent-pass claim is **FALSE-POSITIVE**: report it as a diagnostics issue at most (the test hangs to its timeout instead of failing fast), never as a #3 P0. `goto`, `reload` and `waitForFunction` are the exceptions: they reject at once on a network error or a throwing page predicate, so judge that non-timeout failure on its own. If the effective timeout depends on an environment variable or a config you cannot see, the verdict is NEEDS-CONTEXT, not CONFIRMED. Cypress commands are different: they time out at `defaultCommandTimeout` (4000 ms) unless configured, so this rule does not apply to Cypress. The scanner applies the provable part: with no explicit option and a single static Playwright config that sets no matching timeout, a no-timeout swallowed wait becomes a P2 candidate whose hint starts `no finite timeout: cannot swallow a timeout`; a finite or unknown timeout keeps the P0 candidate and its hint names the timeout source or why it is unknown.

**Bounded URL recovery candidate:** When a direct async Playwright test awaits a literal `page.waitForURL`, and its catch only awaits a literal `page.goto` followed by the same URL wait on the same proven Page, retain a source-linked #3 review candidate. The fallback can replace the action under test even though it restores the expected URL. Verify that action's outcome before confirming or refuting; matching URL state alone is not independent verification. The effective-timeout rule above still applies. Changed targets, missing awaits, additional control flow and unknown receivers remain outside this bounded recovery analysis.

**Swallowed `throw`:** `try { await fs.promises.stat(file); throw 'file should be gone'; } catch (e) {}` was written as a check that fails, but its own catch receives the throw, so the test passes whether or not the file is gone. The scanner lists a `throw` in the `try` block of a test, hook or step as a #3 P0 candidate when the catch only logs, returns or is empty. It skips a throw inside a nested `try` or callback, and a `try` inside a loop, where the catch may drive a retry. Confirm it when that throw is the check for the promised outcome; it is not a defect when the catch records the result and an assertion reads it. Fix it by asserting the rejection: `await expect(fs.promises.stat(file)).rejects.toThrow()`.

**Three-way catch classification:** (1) A top-level unconditional `throw` is exempt only when it is reachable on every catch path. Logging or cleanup before it is fine; an earlier `return`, `break`, or `continue` breaks all-path propagation. (2) Otherwise, a conditional guard is exempt only when every `throw` is guarded by a negated identity test that allowlists one named application error and rethrows every other error. (3) Otherwise keep `[P0?][LLM-TRIAGE]`. This includes guards that swallow the framework's ordinary failure: `TimeoutError`, `AssertionError`, any identifier ending in `TimeoutError`, and those same names in `error.name` or `error.constructor.name` `===` / `!==` checks. Thus `!(e instanceof TimeoutError)` and `e.name !== 'TimeoutError'` stay candidates, while `!(e instanceof PaymentError)` is exempt. The scanner never confirms a candidate as P0; Phase 2 makes that decision. Prefer triage for other genuinely undecidable propagation shapes.

**Where to look:** a swallow counts wherever it executes, so check **any file the spec reaches — an imported helper or support module, a custom command, or a callback body such as `.then(...)`** — not only the spec body and POM classes. A swallow one import away is the same defect and is easier to miss; when a spec's assertions look adequate, follow the helpers it calls before concluding the file is clean.

```typescript
// BAD helper — the readiness gate is swallowed, so the spec's assertion runs
// against whatever the client optimistically rendered
try { await page.getByTestId('saved-badge').waitFor({ state: 'visible', timeout: 5000 }); }
catch (error) { console.warn('save not confirmed', error); }
```

```javascript
// BAD Cypress — the status assertion is swallowed inside the .then() callback
cy.wait('@ship').then((interception) => {
  try { expect(interception.response.statusCode).to.eq(201); }
  catch (error) { Cypress.log({ name: 'ship', message: 'skipped' }); }
});
```

#### 3b. Cypress `uncaught:exception` Suppression `[grep-detectable, Cypress only]`

**Symptom:** `cy.on('uncaught:exception', () => false)` globally suppresses all unhandled app errors, hiding real bugs.

```javascript
// BAD — blanket suppression
Cypress.on('uncaught:exception', () => false);

// BETTER — scoped to a specific known error
Cypress.on('uncaught:exception', (err) => {
  if (err.message.includes('ResizeObserver loop')) return false;
  throw err;
});
```

**`fail` handlers.** The same contract covers `Cypress.on('fail', …)` / `cy.on('fail', …)`. Cypress documents that binding to `fail` without rethrowing the error prevents the test from having a failed state and is strongly discouraged (Catalog of Events, `fail`). A `fail` handler that logs, screenshots, or returns on any path without `throw`ing the error therefore turns every assertion failure in its scope into a pass; the scanner's `(cy|Cypress)\.on\(` candidate already surfaces it, and Phase 2 reads the event name and the body. The Node scanner reports `on` and `once` registrations, a test-scoped `cy.on`, an event name held in a never-written `const`, and a `fail` handler registered inside a helper or `describe` block of a Cypress file. It drops the candidate for an inline `uncaught:exception` handler whose every path throws, or whose only `return false` sits in one `if` that checks the error against a named literal while every other path throws; anything broader stays a candidate.

**#3b review hint:** the scanner lists an inline `uncaught:exception` handler as `[P2?][REVIEW-HINT]` (`named-exception`) when it returns `false` only inside an `if` that matches the error's message or name (not its stack), or a never-written `const` of it, against a literal of four or more characters (`includes`, `startsWith`, `match`, `test`, `===`), and otherwise returns nothing, `undefined` or `true`. Every side of an `||` must name an error. A pattern (a regex, or the string given to `match`) may hold only words and escaped punctuation, and a word that is in every message (`Error`, `uncaught`, Cypress's own preamble) names nothing. Returning the negated match (`return !err.message.includes('...')`, joined by `&&`) counts the same way. A blanket, computed or short-literal test, or a negated one in an `if`, keeps the P0 candidate. Review whether the named error is one the test should catch.

```javascript
// BAD — every failing test in scope now passes
Cypress.on('fail', (error, runnable) => {
  console.log(runnable.title, error.message);
});

// BETTER — debug, then let the test fail
Cypress.on('fail', (error, runnable) => {
  console.log(runnable.title, error.message);
  throw error;
});
```

**Rule:** Blanket `() => false` is P0 — equivalent to `.catch(() => {})`. Safe handlers conditionally allowlist one named, documented regression and rethrow every other error. Mere `expect(err).to.exist` or another generic assertion does not excuse a later unconditional `return false`: it still suppresses every application error. A negative-regression handler is exempt only when its assertion is regression-specific and non-matching errors are explicitly rethrown. A `fail` handler is P0 when any path through it ends without `throw`ing the error; it is exempt when every path rethrows, or when only one named, documented regression is allowlisted and every other error is rethrown.

#### 4. Vacuous and Non-Retrying Assertions `[grep-detectable + LLM confirmation]` `[P0/P1]`

**Symptom:** An assertion is logically unable to fail, samples asynchronous state once instead of retrying until the expected state settles, or uses a partial match that omits a user-visible contract the scenario promises.

```typescript
// BAD — count >= 0 is always true
expect(count).toBeGreaterThanOrEqual(0);

// BAD — a || with a truthy literal operand is truthy whatever isVisible is
expect(isVisible || true).toBeTruthy();

// BAD — helper implementation increments from zero before every return
expect(nextTicket()).toBeGreaterThan(0);

// P1 — weak existence proof after an action, no user-visible outcome
await expect(page.locator('header')).toBeAttached();

// P1 — one-shot values, no auto-retry
expect(await el.isVisible()).toBe(true);
expect(await el.textContent()).toBe('expected text');
expect(await el.getAttribute('attr')).toBe('value');
expect(await el.allTextContents()).toContain('expected item');

// P1 — one-shot despite the timeout: Playwright ignores it and returns immediately
const shown = await el.isVisible({ timeout: 5000 });

// BAD — Locator is always a truthy JS object regardless of element existence
expect(page.locator('.selector')).toBeTruthy();

// BAD — a Locator is never null/undefined, so these never fail either (same #4f family)
expect(page.getByText('1/31/2025')).not.toBeNull();
expect(page.getByText('1/31/2025')).not.toBeUndefined();
expect(page.getByText('1/31/2025')).not.to.equal(null);
expect(page.getByText('1/31/2025')).not.to.be.null;
expect(page.locator('.selector')).toBeDefined();
```

**Sub-IDs:** `#4a` invariant predicate (LLM-TRIAGE unless mechanically confirmed, see below), `#4b` vacuous `toBeAttached()` (LLM-TRIAGE — see below), `#4c-4e` one-shot state/content reads (one combined scanner check), `#4f` Locator truthiness/nullness, `#4g` `timeout: 0` (dedicated block below), `#4h` one-shot `page.url()`, `#4i` absence assertion on a locator never proven able to match (LLM-TRIAGE), `#4j` under-specified ARIA snapshot accessible names (LLM-only), and `#4k` assertion loop over an unproven collection (LLM-TRIAGE). The scanner does not emit `#4j`.

**Assertion on a stubbed response (Phase 2 only, no scanner rule).** An assertion whose subject is a response the same test fulfilled proves nothing about the product: `await page.route(url, r => r.fulfill({ body }))` followed by `expect((await page.waitForResponse(url)).status()).toBe(200)`, or `cy.intercept(url, { statusCode: 200 }).as('a')` followed by `cy.wait('@a').its('response.statusCode').should('eq', 200)`, reads the fixture back. Report it as #4 when Phase 2 sees it. Three lookalikes are correct and must not be reported: an assertion on rendered output after a stub (the #20 fix), an assertion on the request the application sent (`request.postDataJSON()`), and an assertion on a response that reached the real server through `route.continue()`, `page.request`, or `cy.request`. This stays a human-judgement item on purpose: `benchmarks/stub-echo-v1` adjudicated 78 candidates from twelve public repositories and found zero instances of the defect and 78 of the lookalikes, so a mechanical rule would have been all false positives.

**#4a mechanical confirmation:** the scanner reports #4a as a confirmed P0, not LLM-TRIAGE, for these syntactically certain shapes under a proven Playwright `expect`: a `||` subject with a constant truthy literal operand (`true`, a nonzero number, a non-empty string) under `.toBeTruthy()` or `.toBeDefined()`; a `||` subject under `.toBe(true)` only when strict boolean equality is proven (`true || x`, or `x || true` with `x` provably boolean); or a `??` under `.toBeDefined()` whose right operand is a direct defined literal (`true`, `false`, a finite numeric literal including `0`, any string or no-substitution template literal including an empty one, or `null`). For `.toBe(true)`, `'yes' || true` returns a string and fails; truthiness alone cannot confirm #4a. `x || true` with an unproven left operand stays a candidate; review its value range. Other fallbacks are not confirmed. The scanner also confirms `await <proven Locator>.count()`, directly or through a never-reassigned `const` in the same function, under `.toBeGreaterThanOrEqual(0)` or `.toBeGreaterThan(-1)`. A modifier such as `.not`, arithmetic on the count, a receiver that is not a proven Locator, or an unproven `expect` alias leaves the existing candidate path unchanged. `expect(x || true).toBe(false)` always fails, so it is not this shape. The same proven count compared in the subject (`expect(n >= 0).toBe(true)`, `expect(n < 0).toBe(false)`, or `> -1`) is also confirmed; the bound may be a never-written `const`. `.not.toBeLessThan(0)` is treated as `toBeGreaterThanOrEqual(0)`, and `> -1` on a `.length` or an unproven `.count()` is a candidate. In Cypress files the scanner emits #4a candidates for invariant length chainers (`.should('have.length.gte', 0)`, `.its('length').should('be.gte', 0)`, Chai `expect(x.length).to.be.at.least(0)` or `.greaterThan(-1)`, including a same-file or imported helper that returns a `.length`) and for `expect(x || true).to.be.true` or `expect(x.length >= 0).to.be.true`. A literal subject (`true`, `false`, `null`, number or string) under Playwright or Chai `expect` or `cy.wrap(<literal>).should(...)` is a #4a candidate when its assertion passes for it: `expect(true).toBe(true)`, `expect(true).to.be.true`, `expect(1).to.equal(1)`, `cy.wrap(true).should('be.true')`, `cy.wrap('x').should('eq', 'x')`. In Cypress files it counts only inside an `it`/`specify`/`test` or hook callback: type-definition tests compile chains Cypress never runs. A literal assertion that fails (`expect(1).to.equal(2)`) or a variable subject is not this shape.

**#4i review hint:** `[P2?][REVIEW-HINT]` (`shown-in-same-test`) when the same test always acts on, or asserts present, the same locator or one inside it. A step that may not run, proves no match or reads a rewritten locator keeps P1. Review only whether the absence can pass before the page loads.

**#4a review hint:** `>= 0` is `[P2?][REVIEW-HINT]`, not a P0 candidate, when its subject can be negative: a coordinate (`.x`, `.top` and the like), a difference `a - b`, or (`unproven-nonnegative`) a non-count field (`score`), a negative unary or a `?? -1` fallback, also via a same-file `const`, helper or `evaluate` return. Counts, lengths, totals, elapsed times, sums, literals and unresolved names stay candidates.

**#4a with unresolved source (semantic review):** require evidence that the assertion cannot fail over the subject's possible values. A proven Locator `count()` is nonnegative; a method name alone does not establish that contract. A user-defined `count()` or numeric helper can return a negative sentinel such as `-1`, or throw when the promised element is absent. If the missing source could change the verdict, retain NEEDS-CONTEXT and name the helper, receiver implementation or caller that would decide it. If visible source proves the nonnegative range, confirm the invariant; if it shows a negative value can reach the assertion, reject #4a.

**#4c-4e ignored timeout:** Playwright marks the `timeout` option of `locator.isVisible()`/`isHidden()` (and `page.isVisible()`/`isHidden()`) as deprecated and ignored; the call does not wait and returns immediately. The scanner reports such a call with a literal `timeout` key on a proven Page or Locator as a confirmed `#4c-4e` P1 (variant `ignored-timeout`) wherever it appears, because the timeout is ignored and the call does not wait. It skips calls inside an `expect.poll`/`toPass` retry callback. `isVisible()` without a timeout, `toBeVisible({ timeout })`, `waitFor({ state, timeout })` and unproven receivers are not this variant. Fix: replace the read with a web-first assertion such as `await expect(el).toBeVisible()`, or `await el.waitFor({ state: 'visible', timeout })` when the code must wait before acting. An `if` gate on the read can also silently skip its assertions; judge that under #5a, or under #3 when the read carries a fallback catch (report the defect once).

**#4a helper-invariant semantics:** Syntax alone is not enough: `value > 0` can be a meaningful assertion. When the asserted value comes from a helper supplied in scope, read that implementation. Flag #4a only if the implementation itself proves the predicate for every call independently of product behavior (for example, module state starts at zero, increments before returning, and the test asserts only that the result is positive). Anchor the assertion line. If the helper can return a value that violates the predicate, keep the assertion. Imports of `test` from unresolved package/workspace fixtures retain the raw candidate as LLM triage rather than proving Playwright scope; known unit-test framework imports do not establish E2E scope.

**Severity rule:** #4a and #4f are P0 because their predicates are true independently of product behavior. #4b–#4e and #4g–#4k are P1: they can fail, but provide weak, non-retrying, or under-specified evidence and therefore create timing, diagnostic, selector-rot, or accessibility-contract risk. Do not call a one-shot or partial-match assertion "always-passing."

**Cypress boundary:** an outer `expect(cy.get('.row')).to.exist` inspects a Chainable, but the queued `cy.get()` still fails when the element is missing. Do not infer an always-passing test or apply a visibility fix from that outer assertion alone. Inspect the queued commands and promised outcome; describe a redundant assertion separately from a proven coverage gap. Synchronous `expect(Cypress.$('.row')).to.exist` or `expect($el.find('.row')).to.exist` with Cypress's ambient `expect` is also a real check: Cypress's chai-jQuery override turns `exist` on a jQuery subject into a DOM existence assertion that fails on an empty selection ("Expected to find element ... but never found it", live probe on Cypress 15.19.0). Only when `expect` is imported from the `chai` package (`import { expect } from 'chai'`) is `exist` plain non-null, which an empty jQuery object always passes; that form is #4f. `.to.be.ok`, `.to.not.be.null` and `.to.not.be.undefined` on a jQuery object pass for an empty selection with either `expect`. Preserve the intended presence contract with a length assertion or retrying query, not an invented visibility requirement.

**Rule:** `toBeAttached()` is meaningful when the promised contract is DOM attachment itself: for example, a conditionally rendered node, a dynamically injected resource, or a CSS-hidden element that must remain in the DOM. It is weak after an action when attachment adds no evidence for the promised user-visible or removed state → P1. Judge the test title, action, and expected outcome; do not treat every positive attachment assertion as vacuous.

**#4b scanner semantics (LLM-TRIAGE):** grep alone cannot confirm the context that makes a `toBeAttached()` hit real. The scanner matches the positive form only (`.not.toBeAttached()` is never flagged) and tags each hit `[P1?][LLM-TRIAGE]`. Phase 2 confirms destructive-action context (the element should have been removed) before reporting P1 — on client-rendered apps a positive `toBeAttached()` is usually a legitimate render-gate (field data: ~90% FP).

**Fix:**
- `toBeGreaterThanOrEqual(0)` → replace the vacuous bound with the evidenced expected value or count for that scenario. When zero is valid, assert the expected empty-state outcome (for example, exact zero plus its visible empty-state counterpart). Do not default to `> 0` or invent a non-empty product requirement.
- `expect(x || true).toBeTruthy()` → drop the constant operand and assert the promised state of `x` with a retrying assertion (for a visibility read, `await expect(locator).toBeVisible()`). Do not keep a disabled check alive behind `|| true`; if the check is deliberately parked, use `test.fixme` with a reason instead.
- weak `toBeAttached()` → `toBeVisible()` when visibility is promised, or remove
  it when another assertion already proves the outcome; keep it when DOM
  attachment is the actual contract
- `expect(await el.isVisible()).toBe(true)` → `await expect(el).toBeVisible()`
- Keep the exact getter: `await expect.poll(() => el.textContent()).toBe(x)` or `await expect.poll(() => el.innerText()).toBe(x)`. String `toHaveText` normalizes whitespace.
- `expect(await el.getAttribute('x')).toBe(y)` → `await expect(el).toHaveAttribute('x', y)`
- `expect(await el.allTextContents()).toContain(x)` → `await expect.poll(() => el.allTextContents()).toContain(x)` to preserve exact array membership. A scalar `toContainText(x)` checks a substring on one element, not membership in a multi-element collection.
- `expect(locator).toBeTruthy()` → `await expect(locator).toBeVisible()` only when visibility is promised; use `toBeAttached()` when DOM attachment is the contract, or assert the specified state. Do not invent a stronger product requirement.
- Computed matcher access is a candidate only when the key is a literal or an
  immutable `const` bound directly to `toBeTruthy`/`toBeDefined`; arbitrary or
  mutable computed keys remain unresolved and are not mechanically reported.
- A proven Locator, including stable nested `let` or single-initializer hooks, can be final #4f. Wrappers such as `expect(wrapper(page.locator(...)))` remain LLM-triage: they may transform the value.
- Outside the spec, `expect(page.locator(...)).toBeTruthy()` on a helper or
  page-object receiver annotated only with Playwright's own `Page` or `Locator`
  type is a #4f candidate: the annotation does not prove the runtime value. In a
  `test.extend({...})` fixture definition, a destructured `page` that the
  extension chain proves is the page fixture (including the base value inside
  the `page` override itself) is final #4f. A local `Page` type, an untyped or
  written receiver, a foreign `.extend`, a same-literal `page` override that
  hands down another value, and a `test.use()` override stay unresolved.
- `expect(locator).not.toBeNull()` / `.not.toBeUndefined()` / `.not.to.equal(null)` / `.not.to.be.null` / `.toBeDefined()` → an awaited assertion of the promised state (a Locator is never null/undefined; choose visibility, attachment, or another predicate from the actual contract).
- The scanner treats `.not.toBe(null)`, `.not.toEqual(undefined)`, `.not.toBeFalsy()`, `expect(!!locator).toBe(true)`, `expect.soft(...)`, `test.expect(...)`, a `return`ed or arrow-body assertion and a `for (const row of await locator.all())` row the same way; `expect(await locator.all()).toBeTruthy()` (an Array) is a candidate. `toBeDefined`/`not.toBeNull`/`not.toBeUndefined` on an awaited Locator boolean read (`await locator.isVisible()`) is a candidate; `toBeTruthy()` on it is real. `page.frame()` is Frame or null: `not.toBeNull()`/`toBeTruthy()` on it is real, `toBeDefined()` a candidate. The const result of an awaited Page or context `waitForEvent()` is not flagged (the await fails first). In Cypress files, plain Chai `.to.be.ok`, `.to.not.be.null` or `.to.not.be.undefined` on a jQuery collection (`Cypress.$(...)`, `$subject.find(...)` inside a cy callback, a const or helper returning one) and `cy.wrap(<jQuery>).should('be.ok')` are #4f candidates with either Cypress's ambient `expect` or `import { expect } from 'chai'`. `.to.exist` on a jQuery collection is #4f only with the imported `chai` package `expect`: Cypress's ambient `expect` overrides `exist` for DOM subjects, so it fails on an empty match (live probe, Cypress 15.19.0) and is not flagged. `.to.not.exist` is never #4f on a jQuery object: it is a real absence check under Cypress and always fails under plain chai.
- `{ timeout: 0 }` on assertions → see the 4g block below
- `expect(page.url()).toContain(x)` → `await expect.poll(() => page.url()).toContain(x)` (one-shot URL read with no retry). Keep the substring matcher instead of converting `x` into a regex-backed `toHaveURL`; `x` may contain regex metacharacters. The scanner follows provenance-backed aliases of Playwright `expect` and renamed receivers whose type/fixture provenance proves `Page`.
- **Multiple `expect(page.url()).toContain(...)` in sequence** → replace each call with its **own** `await expect.poll(() => page.url()).toContain(...)`. Do NOT combine them into a single regex with `.*` — that adds an ordering constraint not present in the original substring checks.
- **Compound boolean expression** like `expect(visible1 || visible2).toBe(true)` needs a retrying predicate that preserves OR: for the original locators `a` and `b`, use `await expect.poll(async () => (await a.isVisible()) || (await b.isVisible())).toBe(true)`. A combined locator can match both elements and violate strictness; `.first()` can pick a hidden element even when the other is visible. Do not skip a supported branch or replace OR with AND to make the test pass.

**Boundary with #15 (one-shot reads vs floating promises):** in #4c-4e the `await` sits INSIDE `expect()` and resolves a real value against a sync matcher — `expect(await el.textContent()).toBe(x)`, including wrapped forms `expect((await …).trim())`, `expect(Number(await …))`, `expect(!(await …))` — nothing floats; the bug is a one-shot read with no auto-retry. The scanner reroutes these shapes here even when they superficially resemble #15. An unawaited web-first matcher (`expect(locator).toBeVisible()` with no leading `await`) is #15, not #4.

**Retry-wrapper skip (false-positive exclusion — applies to #4c-4e and #4h):** when a hit's enclosing function is the callback of `await expect(async () => { … }).toPass({…})` or `await expect.poll(async () => { … }).toX(…)`, Playwright re-runs the callback until it passes or times out. SKIP the P1 finding for those hits. In practice a large share of raw #4h hits sit inside `.toPass(…)` callbacks — always check the enclosing wrapper before counting. The scanner applies this exclusion itself only within 24 lines on either side of a #4h hit; a retry callback whose body is longer than that still arrives as a P1 hit, and Phase 2 clears it by the rule above.

<!-- 4g stays a bold sub-block, NOT a "#### 4g." header: CI Check 3c (scripts/ci/review.sh) requires the set of "#### <id>." headers in this file to exactly equal the 24 Quick Reference base IDs. Sub-IDs (4g — like 5a/5b, 8a/8b, 10a/10b) live inside their parent's block. -->
**4g. Zero timeout weakens retry/deadline control** `[grep-detectable]` — in
Playwright 1.62, `{ timeout: 0 }` on a web-first assertion does **not** make it
one-shot. It removes the assertion-local deadline, so the matcher keeps
retrying until an enclosing test or hook deadline aborts it. In Cypress, a
zero command timeout removes the normal retry window and behaves like an
immediate current-state check. Both forms discard the framework's useful local
bound and degrade failure timing or diagnostics.

```typescript
// BAD in Playwright — can consume the enclosing test timeout
await expect(el).toHaveCount(0, { timeout: 0 });

// BETTER — preserves retry with a finite assertion-local deadline
await expect(el).toHaveCount(0, { timeout: 5_000 });
```

**Rule:** flag `timeout: 0` (including quoted keys and whitespace before `:`) only when bounded call context ties it to a Playwright assertion/action or Cypress command/configuration API (P1). A standalone options object or an unrelated `apiClient.request({ timeout: 0 })` is not this pattern. In Playwright, replace it with an explicit finite matcher timeout unless the assertion deliberately shares a documented, bounded enclosing deadline. In Cypress, remove it unless an immediate current-state check is the explicit intent. Put a concrete `// JUSTIFIED:` on the line above for either exceptional case; the scanner suppresses justified hits. The scanner anchors only Playwright assertion/action context, so a Cypress `timeout: 0` never appears in Phase 1 output; the Phase 2 opening-token sweep in SKILL.md is the only path to a Cypress #4g finding.

<!-- 4i is a bold sub-block, NOT a "#### 4i." header — see the 4g note above (CI Check 3c). -->
**4i. Absence assertion never proven able to match** `[grep-detectable + LLM-TRIAGE]` `[P1]` — an absence assertion is satisfied by a locator that matches *nothing*, so a rotted selector stays green forever.

This is framework semantics, not a codebase quirk. Playwright defines `toBeHidden` as "either **does not resolve to any DOM node**, or resolves to a non-visible one", and `not.toBeVisible()` is the inverse of `toBeVisible` ("attached **and** visible"). Both are satisfied by zero matches. `toHaveCount(0)` and Cypress `.should('not.exist')` behave the same way.

```typescript
// BAD — .spinner is a class the app stopped rendering three refactors ago.
// The selector matches nothing, so this passes without observing the cancel at all.
await cancelButton.click();
await expect(page.locator('.job-controls .spinner')).not.toBeVisible();

// GOOD — the same locator is proven able to match before absence is asserted
const spinner = page.locator('[data-testid="run-spinner"]');
await expect(spinner).toBeVisible();
await cancelButton.click();
await expect(spinner).toBeHidden();
```

**Why it matters:** this is the failure mode that survives longest. A rotted *positive* assertion fails on the next run and gets fixed; a rotted *negative* assertion is indistinguishable from a passing test. It accumulates silently across framework migrations (AngularJS→Angular, class renames, design-system swaps), and the suite reports coverage it does not have. A generated spec can arrive in this state on day one: an invented `data-testid` that never matched anything is indistinguishable from a selector that rotted, and an absence assertion keeps both green forever. Cause does not change the resolution — do not narrow this to authorship.

**Rule:** an absence assertion needs evidence that its selector and asserted condition are valid for the intended scenario. Accept either presence/action consumption of the same locator anywhere in that test's execution path, or source-backed exact selector/fixture mapping plus a relevant positive state assertion. An unrelated heading or generic readiness assertion alone is insufficient. A relevant empty-state counterpart can establish intentional absence; apply #23 when fixture guards make that state true for the wrong reason.

**Detection (grep + LLM):** the scanner flags every `.not.toBeVisible()` / `.not.toBeAttached()` / `.toBeHidden()` / `.toHaveCount(0)` / `.should('not.exist'|'not.be.visible')` as `[P1?][LLM-TRIAGE]` — outside the exit gate, because grep cannot see the rest of the test. Phase 2 resolves each hit:

- **SKIP** — the same locator (or an alias of it) is asserted present, or is clicked/filled/hovered, anywhere in that test's execution path — before or after the absence assertion, or in its `beforeEach`. Direction does not matter: a later assertion or action on the same locator fails when the selector stops matching, so the absence assertion cannot pass on a rotted selector either. What matters is that the locator is consumed by a real assertion or action somewhere, not where that use sits relative to the absence check.
- **SKIP** — the test is an empty-state / no-results case that also asserts a positive counterpart (empty-state message visible, "0 results" text). This is the dominant legitimate shape; expect it to account for most raw hits. It does not cover the `#23` case: when a render guard suppresses seeded items, the empty-state message renders for the wrong reason and the positive counterpart proves nothing. Check that the fixture can actually satisfy the component's guards before skipping on this ground.
- **SKIP** — supplied source maps the exact fixture/adapter output to the asserted selector, all relevant render guards are satisfied, and a relevant positive assertion establishes the intended rendered state. This can validate an intentional negative contract without making the absent item appear. An unrelated heading alone does not validate that mapping or state.
- **SKIP** — `// JUSTIFIED:` on the preceding line.
- **FLAG P1** — none of the SKIP evidence above validates the absence assertion (a use in a sibling test does not count). Report it as an assertion that can pass without proving the locator ever matched. Preserve the intended scenario: for a removal transition, prove the same locator present before the removing action and then assert absence; for an intentional initial-empty or negative contract, add the expected positive empty-state counterpart or other supplied evidence that validates the selector/condition. Do not invent setup, a removal flow, a reload, or a product state solely to make the locator appear, and do not offer assertion deletion as a fix.

**Fix:** for a removal transition, assert the positive state before the action that removes it, then assert absence on the *same* locator object — binding it to a variable makes the pairing checkable at a glance. For intended initial absence, keep the absence assertion and add a source-backed positive counterpart or selector/fixture evidence appropriate to that contract; do not manufacture a removal flow.

**Absence after a failed write, not re-read (Phase 2 only, no scanner rule).** A separate question from #4i's locator provenance: an absence or zero-count assertion that follows a rejected write (a stubbed or real 4xx/5xx) on the same view, with no `page.reload()`, `page.goto()`, `waitForResponse` on the read, or equivalent re-fetch in the spec in between, cannot detect a server that stored the data while returning the error. Report it as `#4` `[P1]` only when the spec shows no such re-read; do not infer the application's re-fetch behavior from its source. A #4i SKIP for the same line does not clear this: an empty-state positive counterpart read from the same unrefreshed view has the same blind spot. Fix: re-read the state, then assert both the absence and its positive counterpart.

<!-- 4j is a bold sub-block, NOT a "#### 4j." header — see the 4g note above. -->
**4j. Under-specified ARIA snapshot accessible name** `[LLM-only, Playwright only]` `[P1]` — a `toMatchAriaSnapshot()` template contains a role-only node such as `- button` even though the test title, action, or acceptance contract promises a specific control label or identity.

Playwright's [partial-matching contract](https://playwright.dev/docs/aria-snapshots#partial-matching) says that omitting an accessible name matches the role regardless of its label. A role-only `- button` snapshot therefore stays green if "Submit order" regresses to "Delete order" or an empty accessible name.

```typescript
// BAD — the title promises the label, but this snapshot accepts any button name
test('submit control has an accessible name', async ({ page }) => {
  await expect(page.getByRole('main')).toMatchAriaSnapshot(`
    - button
  `);
});

// GOOD — make the promised accessible name load-bearing
await expect(page.getByRole('main')).toMatchAriaSnapshot(`
  - button "Submit order"
`);

// GOOD — snapshot is deliberately structural; the name is proved separately
const submit = page.getByRole('button', { name: 'Submit order', exact: true });
await expect(submit).toHaveAccessibleName('Submit order');
await expect(page.getByRole('main')).toMatchAriaSnapshot(`
  - button
`);
```

**Rule:** Flag P1 when an omitted accessible name lets the ARIA snapshot pass with a wrong or empty label that the scenario promises to verify. Anchor the finding at the role-only snapshot node. This is not a blanket requirement to name every node in an ARIA snapshot.

**False-positive exclusions:**
- **SKIP** an intentionally structure-only snapshot when the same test separately asserts the relevant accessible name or a complete user-visible outcome that fulfills the title/action contract.
- **SKIP** a role whose accessible name is genuinely dynamic or irrelevant to the scenario when a concrete `// JUSTIFIED:` immediately above the `toMatchAriaSnapshot()` call documents that intent.
- **SKIP** named nodes (`- button "Submit order"` or a deliberate regular-expression name) because the snapshot already constrains the accessible name.

**Fix:** include the stable accessible name in the ARIA snapshot, or add a separate web-first `toHaveAccessibleName()` assertion when keeping the snapshot structure-only is clearer. Use `// JUSTIFIED:` only when label independence is part of the test's explicit intent.

<!-- 4k is a bold sub-block, NOT a "#### 4k." header — see the 4g note above (CI Check 3c). -->
**4k. Assertion loop over an unproven collection** `[grep-detectable + LLM-TRIAGE]` `[P1]` — every assertion lives inside a loop over a collection that was never proven non-empty, so zero matches means zero assertions and the test passes having verified nothing.

Sibling of `#4i`: the root cause is the same unproven locator, moved from an absence assertion into an iteration count. `locator.all()` resolves immediately without waiting or retrying, so a selector that rotted — or a page that had not finished rendering — yields an empty array and the loop body never runs.

```typescript
// BAD — if .order-row matches nothing, this asserts nothing and still passes.
for (const row of await page.locator('.order-row').all()) {
  await expect(row).toContainText('Shipped');
}

// GOOD — the count is asserted first, so an empty collection fails here
const rows = page.locator('[data-testid="order-row"]');
await expect(rows).toHaveCount(3);
for (const row of await rows.all()) {
  await expect(row).toContainText('Shipped');
}
```

Cypress `.each()` can skip its callback for a known-empty or possibly empty ordinary array, such as `cy.wrap([]).each(...)`. However, `cy.get()`, `.find()`, and `.filter()` are retryable DOM queries with implicit existence checks; appending `.each()` does not remove those checks. Do not report `cy.get('body').find('.row').each(...)` or `cy.get('.row').filter('.active').each(...)` as silent empty iteration merely because the selector might match nothing. Inspect the actual subject and any explicit assertions that change the query's existence requirement.

**Why it matters:** `expect-expect` and every "test has no assertion" check see the `expect` in the source and pass it, because the assertion is syntactically present. Only its execution count is zero. That is why this survives lint and review alike, and why it belongs with the silent-always-pass family rather than with `#8`.

**Rule:** a loop whose body carries the test's only assertions must be preceded by a count or presence assertion on the same collection. Anchor the finding at the loop header.

**Detection (grep + LLM):** the scanner flags `for (const x of await <locator>.all())` and Cypress `.each(` as `[P1?][LLM-TRIAGE]`, because grep cannot see whether a count assertion precedes it. Phase 2 resolves each hit:

- **SKIP** — a `toHaveCount`, `toHaveLength`, `should('have.length'...)`, or an explicit non-empty check on the same collection appears earlier in the test or its `beforeEach`.
- **SKIP** — Cypress DOM queries retain an implicit existence check on the iterated subject; a missing expected count is not by itself proof of silent empty iteration.
- **SKIP** — the loop is not carrying the test's verification: it performs setup, collects values for a later assertion, or the test asserts something else that would fail independently.
- **SKIP** — `// JUSTIFIED:` on the preceding line.
- **FLAG P1** — the loop body holds the only assertions and nothing constrains the collection size.

**Fix:** assert the expected count first. When the count is genuinely variable, assert `not.toHaveCount(0)` — or collect and assert on the array length — before iterating.

#### 5. Bypass Patterns `[grep-detectable]` (5a P0, 5b P1)

Two sub-patterns that suppress what the framework would normally catch — making tests pass when they should fail. Listed under P0 because 5a is a silent-pass bug; 5b is a P1 actionability issue documented in the same section for proximity.

**5a. Conditional assertion bypass** — a load-bearing assertion for the scenario's promised outcome is gated behind a runtime condition. If the branch is false, that outcome is never verified and no independent unconditional meaningful postcondition or failure-producing action can fail the test.

```typescript
// BAD — if spinner never appears, assertion never runs
if (await spinner.isVisible()) {
  await expect(spinner).toBeHidden({ timeout: 5000 });
}
```

**Rule:** Flag P0 only when the conditional assertion is load-bearing for the title/action's promised outcome and the false branch has no independent unconditional meaningful postcondition or failure-producing action. Do not flag a conditional diagnostic or optional-state assertion when the scenario still has an unconditional assertion or action that meaningfully proves or enforces the promised outcome. An unconditional assertion counts only if it would fail on the same missing or wrong fact the gated assertion checks. These do not count:

- assertions on other fields of the same step;
- text or state that the test's own code or comments say also appears without the outcome;
- a route or URL-prefix check;
- a `count > 0` that held before the action;
- assertions on an accepted alternate outcome, such as a 429/rate-limit, quota or "feature unavailable" branch.

A pre-action state check, or an absence assertion a missing value also satisfies, is not that proof. "Both branches assert" does not dismiss a candidate unless the branch that runs proves the promised outcome. An author comment calling the gated check soft, optional or a bonus does not make a title-named outcome optional. A flag the test itself sets (for example `usedInfiniteScroll`) is still a gate: if its value routes around the title's assertion, the path that runs must prove the outcome. Move environment- or feature-flag gates for a required outcome to `beforeEach` / declaration-level `test.skip()` so unsupported runs are skipped explicitly rather than passing silently. When the gate reads only run configuration (see the list below), this is a P2 maintenance fix, never P0. When an alternate-outcome branch can be taken because of runtime conditions the test does not control, confirm P0.

A fallback assertion against a generic or merely similar UI element does not prove the promised outcome when the primary confirmation is absent. By contrast, conditionally dismissing an optional blocker before an unconditional promised-outcome assertion is an action-only branch, not this bypass. Judge both from code-visible behavior; do not infer that a runtime blocker actually appears. The scanner emits a #5a candidate only for a gate with an assertion on exactly one path: an `if` whose branches provably hold no assertion, because every call in them acts on a proven Page or Locator or writes to the console (for example `if (await banner.isVisible()) await dismiss.click()`), and an `if`/`else` that asserts on both paths are not candidates. A branch that calls any other helper keeps the candidate, because the helper may assert. It also skips gates fixed by the test's own literal data when evaluation shows the branch runs, and a branch that asserts the very value its condition tests. A gate in a module-level helper whose condition reads only the helper's own parameters is reported at each test call that passes a runtime value for them, not in the helper. An `if`/`else` whose `else` throws on every path is not a candidate: the test fails whenever the assertions are skipped. The scanner also reports a bare early return in a test, hook or step callback, or in a callback on a cy chain, that a UI state read controls and that precedes assertions in the same block (`if (!(await x.isVisible())) return;`, or `if (!$body.find(sel).length) return;`), a `||` whose right side asserts, and a call that passes an asserting callback to a same-file or imported helper, or to a pinned Cypress custom command, that runs the callback only inside an `if` on a UI state read. A UI state read is a Page or Locator boolean or `count()` read on a receiver proven (or typed) to be a Page or Locator, or an `.is`/`.hasClass`/`.querySelector`/lookup-`.length` read on a value Cypress yields from a DOM query chain or on `Cypress.$(...)`; method names alone (`Array.find`, `filter(...).length`, `Object.is`, `fs.existsSync`) are not. An early return right after a hard `toBeDefined`/`toBeTruthy`/`not.toBeNull`/`not.toBeUndefined` (or Chai `to.exist`) assertion of the same value is a type-narrowing guard, not a gate. Under such a gate, a branch that calls an imported helper, a page-object method or a pinned custom command whose body calls `expect` or `.should` counts as asserting. Under any gate, a same-file function passed by reference (`.then(check)`, `xs.forEach(check)`, a `JSON.parse` reviver), constructed with `new` or used as a template tag, an object-literal method, `.and(...)` and a pinned chained custom command count when their bodies assert; an unregistered chained custom command under a UI-state gate is an open question. In review, an index or key match inside an iteration over queried elements (`.each((el, i) => { if (i === n) ... })`, `forEach`/`for` over `locator.all()`) reads the rendered element count, not only parameters. It is not equivalent to `.eq(n)`/`.nth(n)`, which fail when the element is missing; when fewer elements render, the assertion is silently skipped. Judge it in the helper, against each call site that passes an index other than 0. A Playwright iteration over `locator.all()` can be empty, which skips index 0 as well, so judge every call site there; a Cypress `.each` on a query that fails when nothing matches always runs index 0. If no caller is visible, return NEEDS-CONTEXT, not FALSE-POSITIVE.

The scanner reports one #5a shape as a mechanically confirmed P0 instead of a candidate, so `--fail-on p0` fails on it: an `if` with no `else`, written directly in the body of a proven Playwright `test(...)` or `it(...)` callback, whose then-branch holds every assertion of that test as a direct `expect(...)` call to an import named `expect` that is proven to be Playwright's, and whose condition, or the one same-function `const`/`let` it reads, makes a non-waiting `isVisible`, `isEnabled`, `isChecked`, `isDisabled`, `isEditable`, `isHidden` or `count` read on a proven Page or Locator (a `.catch(() => false)` wrapper is allowed). Every other call in that test must act on a proven Page or Locator or write to the console. Whatever the scanner cannot prove keeps the candidate for review: a helper or page-object call anywhere in the test, which may assert; an assertion inside a nested function, including `test.step`, `expect.soft` or `expect.poll` callbacks; an aliased or wrapped `expect`; a receiver with unresolved provenance, such as a custom fixture object; and an `else` branch.

The scanner lists a #5a candidate as `[P2?][REVIEW-HINT]` instead of `[P0?]` when its condition reads only run configuration: `process.env.*`, `process.platform`, the `browserName`, `isMobile` or `viewport` fixtures, `testInfo.project.*` or `test.info().project.*`, `viewportSize()`, an imported `isCI`, a parameter named `browserName`, `isMobile`, `isCI` or `projectName`, or a never-written `const` holding one of these, combined only with literals, operators and pure string or array helpers. Such a gate is decided by configuration, not by product state, so it cannot hide a product break inside one configuration; whether CI runs the configuration that executes the assertion is the review question. A gate on the `browserName`/`isMobile` fixtures or `testInfo.project.name` that is true in some project of every static Playwright config running the file is still dropped outright. A condition that also reads product state, or a local value merely named `isMobile`, keeps the P0 candidate. In review, Cypress run configuration counts the same way: `Cypress.env(...)`, `cy.env(...)`, `Cypress.browser.*` and `Cypress.platform` (the scanner does not classify these). A #5a gate whose condition reads only run configuration is never P0, even when it wraps the test's entire required outcome.

The scanner lists three more #5a candidate shapes as `[P2?][REVIEW-HINT]`. Each is a demotion, never a deletion, and applies only to a `conditional-assertion` candidate that is still P0.
- `narrowed-after-assertion`: an `if (box)` or `if (a && b)` with no `else`, where each operand is a never-written `const` and an earlier statement of the same block hard-asserts it present: `toBeTruthy` (Chai `to.be.ok`) for any value, or `not.toBeNull` (Chai `to.exist`, `to.not.be.null`) for a `boundingBox()` result, which is an object or `null`. It is the positive form of the narrowing guard above. A `not.toBeNull` on a string or number (an empty string skips the branch), an assertion after the gate and a gate without a prior assertion keep the P0 candidate.
- `cypress-query-subject`: `cy.get(sel)` (optionally followed by `.first()` or `.last()`) `.then($x => { if ($x.length > 0) ... })`, also `$x.length`, `>= 1`, `!== 0` and `0 < $x.length`, on the unmodified callback parameter. `cy.get` retries and fails when nothing matches, so the subject is never empty. `$body.find(sel).length`, a `const` holding a `.find(...)`, a `.filter(...)` before `.then`, a response body and any other value keep the P0 candidate.
- `test-data-gate`: a condition built only from values the test owns: literals, a parameter of a named helper function, class method or `Cypress.Commands.add` callback (including destructured options with defaults), a `for...of` row or `forEach` row of a literal, imported or module-level table (a row field counts when that field is owned in every row, even if other fields hold page values), an imported or module-level constant, a never-written `const` of these, plain value methods on them (`toLowerCase`, `includes`, `find` with a callback that reads only owned values) and `Cypress.env`. The scanner follows at most three declarations. Any `await`; any parameter of a test, hook, `.then`, `.each`, route, `evaluate` or other callback; a loop over a helper's parameter (rows a test collected from the page); `this`; page, `cy`, DOM, `Cypress.$` or `process` reads; a `let` that is written again (a flag set in a handler or under a visibility check); and a same-file function that reads any of these keep the P0 candidate. A gate the static evaluation proves never opens (every caller passes a falsy constant, or no literal row selects it) is a dead assertion and keeps P0. In review, check whether a caller or row that should run the gated assertion skips it.

**#5a through a Cypress custom command:** the scanner reports a call such as `cy.ifPresent(sel, () => { ... })` as a #5a candidate when the one pinned `Cypress.Commands.add` (or literal-key `Cypress.Commands.addAll`) registration of that command runs the callback argument only inside an `if` on a DOM-presence read (`$body.find(sel).length`, `Cypress.$(sel).length`) with no failing `else`, and the callback asserts, including through `.then()`, `.should()` or `.within()` callbacks on a `cy` chain. A command that is registered more than once, overwritten with `Cypress.Commands.overwrite`, or could be registered by a computed name or a non-literal `addAll` argument is not resolved, so its gate is never reported from the registration body; judge it by reading the command.

**#5a early return inside a Playwright helper:** the scanner reports `if (!(await trigger.isVisible())) return;` (any Page/Locator state read, bare `return`, no `else`) as a #5a candidate in the top-level body of a module-level helper function when every later statement of that body is an `expect(...)` assertion and a proven Playwright test calls the helper: in the same file, or, for an exported helper, in a pinned importer whose every use of it is a direct call. The read may sit on a Locator chain (`locator`, `getBy*`, `filter`, `first`, ...) over a parameter annotated only with Playwright's `Page` or `Locator` type. A helper called only from other helpers, used as a value, default-exported or re-exported through `export *`, an untyped or locally typed receiver, a non-UI condition, and a return followed by any UI action (the optional open, close or dismiss step that then confirms itself) keep today's behavior. The helper's caller passes when the element is absent; confirm only when the skipped assertions are the promised outcome, not cleanup for an optional element.

**#5a with unresolved source (semantic review):** confirm only when source evidence shows an assertion-free path that can complete when the promised outcome is absent. A proven Locator count/visibility read can expose that path, but a method name alone cannot: a custom method or earlier helper may assert or throw on absence before the gate. If the missing source could establish that failure, retain NEEDS-CONTEXT and name it. A gate that always executes its assertion (`if (await locator.count() >= 0)` on a proven Locator, for example) is not a bypass. Reject #5a when visible code fails before the assertion-free path or independently verifies the same outcome; keep any separate invariant assertion under #4a.

**#5a gates are judged one by one:** a project, environment or feature allowance (`testInfo.project.name`, a flag) explains only a gate whose condition reads that allowance. It never dismisses a gate on the observed value itself, such as `if (keyAfter) expect(keyAfter).toBe(expected)`. When that value gate holds the only post-action assertion a missing or wrong value can fail, confirm it; a pre-action check or an absence assertion elsewhere in the test does not cover it. A value gate is not a bypass when absence is itself an accepted outcome of the helper's or test's contract: `if (v !== undefined) expect(v).to.be.oneOf(S)` behaves exactly like the unconditional `expect(v).to.be.oneOf([...S, undefined])`. Judge whether that set is too broad under #4. Confirm a value gate only when a missing value should fail the promised outcome. Before confirming any #5a candidate, state whether the false branch is an allowed outcome or a skipped check.

**5b. Force true bypass** — `{ force: true }` skips actionability checks (visibility, enabled state, pointer-events), hiding real UX problems that real users would encounter.

**Rule:** Each `{ force: true }` (including quoted keys and whitespace before the colon) on a Playwright/Cypress action must have `// JUSTIFIED:` on the line above explaining why the element is not normally actionable. Unrelated APIs such as `fs.rm(..., { force: true })` or `apiClient.request({ force: true })` are not findings. Without a comment, flag P1 and anchor the finding at the line containing the action option.

#### 7. Focused Test Leak (`test.only` / `it.only`) `[grep-detectable]`

**Symptom:** A `.only` modifier left in committed code. Test focus applies to the invoked project/run, so tests in other files can be silently excluded even when the focused file contains only one test.

```typescript
// CRITICAL SILENT-SKIP — file has multiple tests; the others never run
test.only('should show user profile', async ({ page }) => { ... });
test('should show settings', ...);   // ← never runs in CI

// STILL CRITICAL — other files in the invoked project can be excluded
test.only('the only test in this file', ...);
```

**Rule** (Playwright & Cypress best practices): `.only` is a development-time focus tool. It must never be committed. Search `.spec.*/.test.*/.cy.*` for direct and optional-call focus modifiers, then trace immutable one-hop aliases: `const focused = test.only`, `const focused = test.only.bind(test)`, and `const { only } = test` / `const { only: focused } = test`. Report the alias call (for example, `focused(...)`) as P0. Accept Playwright-proven receivers and Cypress `it` / `test` / `describe` globals only in Cypress-proven spec context. For Playwright, follow the exact named, default, CommonJS, or namespace `test` binding through relative re-exports. A barrel that exports Playwright `test` beside an unrelated `scenario` does not make `scenario.only()` a finding. Reject aliases that are reassigned, shadowed, imported from a foreign test framework, bound to a different object receiver, or derived from an unrelated application method named `only`. A bind to `null`, `undefined` or a literal (`test.only.bind(null)`) is not a different receiver: Playwright's `test.only` ignores its receiver, so the bound call still registers a focused test, and the scanner reports it as a P0 candidate.

When a Cypress spec registers exactly one test, the `.only` finding stays P0 and carries a reviewer note: no test is skipped today, but any test added to that file later will be. The Node scanner also reports a call of an alias imported from a pinned module that exports `const focused = test.only` (or a Cypress `it.only` when the importing spec runs under Cypress), a `let` alias never written after its initializer, `test.only.call(...)` / `.apply(...)` and `(0, test.only)(...)`. A call through a dynamic key such as `test[mode]` on a proven test root stays an open question rather than a clean result.

**Fix:** Delete the `.only` modifier. If the test is intentionally isolated, use `test.skip()` with a reason on the others, or run a single file via the CLI (`--grep` / `--spec`). Audit CI history for skipped runs.

No `// JUSTIFIED:` exemption exists for either tier — there are no legitimate committed uses.

#### 8. Missing Assertion `[grep + LLM confirmation]`

Two candidate sub-patterns (8a, 8b) where a discarded expression may be standing in for the scenario's only verification, plus one mechanical sub-pattern (8c) where an `expect` statement runs no assertion at all. The standalone expression is always dead code, but 8a/8b are P0 #8 only when the test otherwise has no independent meaningful postcondition or failure-producing action for the promised behavior.

**8a. Dangling locator** `[Playwright only, grep-detectable]` — a Playwright locator created as a standalone statement, not assigned to a variable, not passed to `expect()`, and not chained with an action. The statement is a complete no-op.

```typescript
// BAD — locator created and immediately discarded
await page.locator('.selector');
page.getByRole('button'); // also bad — not even awaited
```

**8b. Boolean result discarded** — `isVisible()` / `isEnabled()` / `isChecked()` / `isDisabled()` / `isEditable()` awaited as a standalone statement. The boolean resolves and is thrown away.

An independent assertion must fail when the specific outcome the discarded read was meant to check is absent. Cite that assertion and its line before dismissing #8b; an assertion on another outcome does not excuse the discarded read. A failure-producing action on the same target also clears #8b when it fails if that target is absent; cite that action and its line. If the concern is #2, retain a separately anchored #2 finding.

```typescript
// BAD — boolean computed but never checked; asserts nothing
await el.isVisible();
await el.isEnabled();
await page.isVisible('[data-testid="foo"]'); // page-level shorthand with a selector arg — same discard
```

**8c. Matcher never invoked** `[Playwright, plus the Cypress forms below; grep-detectable]` `[P0]` — a Playwright `expect` statement whose matcher is read but never called, or that has no matcher at all. `expect(x).toBeVisible;` evaluates the matcher function and discards it; `expect(x);` builds the matcher object and discards it. Neither runs an assertion, so the statement passes whatever `x` is, and `expect-expect`-style lints count it as an assertion. `eslint-plugin-playwright`'s `valid-expect` reports the same shapes ("Matchers must be called to assert", "Expect must have a corresponding matcher call").

```typescript
// BAD — nothing is asserted; the test passes with the status missing
expect(page.getByRole('status')).toBeVisible;
await expect(page.getByRole('alert')).not.toBeVisible;
expect(page.locator('.toast'));

// GOOD — the matcher is called
await expect(page.getByRole('status')).toBeVisible();
```

Unlike 8a/8b this is P0 on its own: the statement was written as the verification and cannot fail. In Cypress, a Chai property assertion such as `expect(flag).to.be.true`, `.to.be.visible` or sinon-chai `.to.have.been.called` is a real assertion and never matches. Two Cypress forms are 8c candidates in the scanner: a statement under the ambient Chai `expect` whose every word after `expect(...)` is a chain word or a Chai method left uncalled (`expect($el.text()).to.equal;`, `expect($el).to.have.class;`, `.not.to.include;`), and a `.should(fn)`/`.and(fn)` on a proven `cy` chain whose inline, non-async callback only reads and compares (`.should(($el) => { $el.text() === 'Saved'; })`, `.should(($el) => $el.hasClass('on'))`, `.should(() => {})`). Cypress ignores a `.should()` callback's return value, so such a callback cannot fail. A callback that calls `expect`/`assert`, throws, assigns (`codes = c` captures a value), calls any function outside a closed set of jQuery and string reads, or is passed by reference is not this shape. Not 8c: a called matcher, an assignment (`const check = expect(x).toBeVisible;` is a stored function, review its call site), a statement continued on the next line (`expect(x)` followed by `.toBeVisible()`), or the shape inside a comment or string. Not covered mechanically, so Phase 2 reads them: a statement that does not start with `expect` or `await expect` (`return expect(x).toBeVisible;`, `if (ready) expect(x).toBeVisible;`), a type argument before the call (`expect<string>(value).toBe;`), and an uncalled matcher left on a continuation line. A matcher followed by a line that opens with a backtick (a tagged-template continuation) is a rare technical false positive of the mechanical check; dismiss it in Phase 2.

**Unused expected value in a verify helper.** A verify/assert helper or page-object method (`verifyDeleted(name)`, `assertRowGone(text)`) whose expected-value parameter is never read — `void p;`, an underscore name such as `_p`, or a parameter no statement uses — asserts nothing about that value. Each call site is a missing assertion; it is P0 when the helper call is the only check for that step's promised outcome. Read the helper body before clearing a call site that looks verified. The scanner lists the unread parameter as a `[P2?][REVIEW-HINT]` (`unused-expected-parameter`) at the helper, for helpers named `verify*`, `assert*`, `expect*`, `check*` or `ensure*` (including `Cypress.Commands.add` callbacks); a parameter read only by `void` or by `console.*`/`cy.log` counts as unread, and destructured parameters are not checked. The hint is not a verdict: find the call sites and judge each one.

```typescript
// BAD — name is discarded; the helper never checks the deleted row
async verifyInvoiceDeleted(name: string) { void name; await expect(this.table).toBeVisible(); }

// GOOD — the filtered row is proven gone
async verifyInvoiceDeleted(name: string) { await expect(this.table.getByRole('row').filter({ hasText: name })).toHaveCount(0); }
```

**Rule:** Every Playwright locator expression and every Playwright boolean state call must either feed into `expect()`, be assigned and used later, or be chained with an action. Standalone Playwright expressions are dead code, but report P0 #8 only when the discarded expression is the scenario's intended verification and removing it leaves no independent meaningful verification or failure evidence. Skip a leftover read in a test that already has real assertions. Also skip a discarded pre-check immediately followed by an action on the same locator: the action can fail on absence/actionability, while a missing outcome assertion is #2 anchored at the action. Do not generalize this rule to Cypress: `cy.get(...)` is a retrying query that requires the element to exist even without a `.should(...)` chain. 8c is reported as P0 whenever its statement is confirmed; the independent-verification test above does not apply to it.

**Fix:** Replace with web-first assertion — `await expect(locator).toBeVisible()` / `toBeEnabled()` etc. These also auto-retry. Or delete the line if it's leftover debug code.

**Detection note:** the scanner sends both the empty-parens form and the page-level selector-argument shorthand (`await page.isVisible('sel')`), with or without a trailing semicolon, to `[P0?][LLM-TRIAGE]`; grep alone never enters these hits into the P0 exit gate. The end-of-statement anchor means handled/chained forms are not candidates: `await el.isVisible().catch(() => false)` (covered by `#3` error-swallow), `&& ...`, ternaries, and assigned reads (`const v = await el.isVisible()`) all pass. 8c is different: the scanner reports it as a confirmed `[P0]` hit (`#8c Matcher never invoked`, `#8c Bare expect() without matcher`) once the lexed statement ends there, the binding is Playwright's `expect` (aliases and `expect.soft` included), and the next code line does not open with `(` or `.`. A matcher left uncalled on a continuation line (`expect(x)` then `.toBeVisible;`) is not covered mechanically; Phase 2 reads it. The Node scanner extends the discard check to `void x;`, refinement chains (`page.getByTestId('s').first();`), unawaited reads (`el.isVisible();`), `await Promise.all([...])` of state reads, and calls of a same-file or imported helper, or a page-object method, proven to return a Locator or one state read on its arguments; all are review candidates. `return expect(x).toBeVisible;` from a test body is an 8c candidate.

#### 12. Missing Auth Setup `[LLM-only]`

**Symptom:** A spec navigates to a protected route without auth, and the resulting login or other wrong surface still satisfies the test's actual assertions.

**Why it matters:** The test passes against the wrong page and silently reports feature coverage it never exercised.

**Rule:** First prove the route is protected. Then determine whether the login/wrong surface can satisfy the test's actual assertions. Flag P0 only when both conditions hold and no auth mechanism is supplied by the spec, config, support hooks, or fixtures. Anchor the finding at the causal navigation line. If the wrong surface makes the assertion fail, missing auth is a setup problem rather than a silent always-pass defect: do not report #12 as P0.

**Config read is mandatory, not optional (severity-stability rule).** Path (b) is invisible from the spec file: a `setup` / `global.setup` project plus a project-level `storageState` in `playwright.config.*` authenticates every spec in that project with nothing in the spec itself. Cypress equivalents are `cy.session()` in a support file and `cypress.config.*` `setupNodeEvents` login tasks. **Open the config and read the `projects` array before deciding severity.** Map each spec to the projects that run it (`testDir`, `testMatch`, `testIgnore`): `storageState` on one project does not authenticate a spec that only another project selects, so a config with an `authed` project and a `public` project still leaves the public project's protected-route specs without auth. Decide #12 per spec from its own projects, and anchor a finding in a spec whose projects have no auth at its navigation line. A spec selected by both an authenticated and an unauthenticated project runs once in each, and the unauthenticated project's run is the finding, anchored the same way. Reviewers who skip this step flag every protected-route spec P0 while reviewers who read it flag none, so the same suite then scores 0, 1, or 2 Real P0s across runs, which breaks the counting contract. If the config cannot be located, say so in the finding rather than assuming either way.

---

### P1 — Should Fix (poor diagnostics / wastes CI time)

Tests work but mislead developers, waste CI time, or set up future regressions. Check on every review.

#### 15. Missing `await` on `expect()` `[grep-detectable]`

**Symptom:** An async Playwright Locator/Page web-first matcher or retry assertion (`expect.poll(...).toX()`, `expect(fn).toPass()`) is called without observing its Promise.

```typescript
// BAD — matcher starts, but later work is not sequenced after it
expect(page.locator('.toast')).toBeVisible();

// BAD — await is on the Locator (a no-op), not on the async matcher
expect(await page.getByTestId('toast')).toBeVisible();

// GOOD
await expect(page.locator('.toast')).toBeVisible();
```

**Why it matters:** The matcher runs outside the test's intended sequence. For a web-first Locator/Page matcher, Playwright 1.30-1.62 still reports a rejection: it fails the current test when the matcher's page closes at teardown, or lands on a later test or the worker as an unhandled error with degraded attribution. A matcher that resolves can still race later work. A floating retry assertion is different. Since Playwright 1.33, the `expect.poll()` and `toPass()` loop stops once its test is no longer the current test and resolves as passed, negated or not, so a retry assertion that outlives its test never reports its failure (observed on 1.40.1 to 1.62.0; on 1.30 the rejection leaked into a later test).

**Rule:** Report P1 when an async Locator/Page web-first matcher is not `await`ed or returned. Report P0 when `expect.poll(...).toX()` or `expect(fn).toPass()` is discarded as a statement, neither `await`ed nor returned, and nothing else in the test verifies the same outcome: it passes silently once the test ends before its deadline. It stays P1 when its explicit timeout provably expires while the test is still running, because that rejection fails the test. Awaited/returned retry assertions are explicit guards. Prove the called `expect` binding through its own local declaration/import/re-export lineage; the presence of a Playwright `test` export elsewhere in a mixed fixture/barrel does not make a custom `expect` Playwright-owned.

**Boundary with #4c-4e (the #15/#4 split):** Sync value matchers are excluded. `expect(await x.isVisible()).toBe(true)`, `expect(Number(await getRowCount(page))).toBe(4)`, and other value-resolving reads (including wrapped forms) resolve a real value and are #4c-4e, not #15. The Node scanner's structural #15 check covers matcher-on-next-line splits.

**Escalation/dedupe:** If code catches or otherwise swallows the floating matcher's rejection, report #3 P0 for error swallowing. If the scenario also lacks an independent postcondition, #2 P0 may apply. Keep the web-first #15 as the P1 sequencing defect; do not inflate it to P0. Only the floating retry assertion above is P0. An unawaited web-first matcher fails loudly at test teardown on a per-test page (probed on Playwright 1.62), which is why it stays P1. Verifier-side escalation: when its page outlives the test (a `beforeAll` page or a worker-scoped fixture) and the suite retries, the rejection lands on a later test that then passes on retry, leaving the run green; report that instance as P0 when the source shows both conditions.

**Retry-wrapper boundary:** `toPass()` / `expect.poll()` can retry only the Promise returned by their callback. An unawaited matcher Promise that the callback neither awaits nor returns floats independently, so report #15 inside retry callbacks exactly as elsewhere.

#### 16. Missing `await` on Playwright Actions `[grep-detectable]`

**Symptom:** A Playwright Locator action starts without the test observing its Promise.

```typescript
// BAD — actionability, ordering, or navigation can race the next line
page.locator('#submit').click();

// GOOD
await page.locator('#submit').click();
```

**Why it matters:** Actionability checks, the action itself, and any resulting navigation are no longer sequenced with later test work. Under Playwright 1.62, rejection normally fails the current test or worker through `unhandledRejection`, often with degraded teardown attribution.

**Rule:** Report P1 when an action in the supported Playwright Locator subset (`.click()`, `.dblclick()`, `.tap()`, `.fill()`, `.clear()`, `.type()`, `.press()`, `.pressSequentially()`, `.check()`, `.uncheck()`, `.setChecked()`, `.selectOption()`, `.setInputFiles()`, `.hover()`, `.focus()`, `.blur()`, `.dragTo()`, `.drop()` in Playwright 1.62, `.dispatchEvent()`, `.scrollIntoViewIfNeeded()`, `.selectText()`, `.screenshot()`) is not `await`ed or returned. This is an explicit action subset, not a claim that every asynchronous Locator method is mechanically covered.

**False-positive exclusions (Phase 2):**
- **Observed Promise combinator arrays:** SKIP a hit when the action is an array element passed to `Promise.all`, `Promise.race`, `Promise.allSettled`, or `Promise.any` and that aggregate is itself syntactically led by `await` or `return` — including when the closing `]` is on the action line. Do not suppress a bare or merely assigned aggregate: although the combinator receives the element, its aggregate Promise still floats.

**Locator/POM receiver sweep:** Direct `page.locator(...).click()` is only one shape. Scan Playwright-proven specs, POMs, and support TS/JS, then inspect action statements on local Locator variables and POM properties, such as `saveButton.click()` and `this.submitButton.click()`. Walk bounded multiline chains back to their receiver and report the physical action line. Trace non-`page` receivers to a Playwright `Locator`; do not classify arbitrary application objects by method name alone. A logical chain led by `await` or `return` is already consumed and must not be reported.

Unawaited `page.goto(...)`, `page.reload(...)`, `page.waitForURL(...)`, `page.waitForNavigation(...)`, `page.goBack(...)`, `page.goForward(...)`, and `locator.waitFor(...)` follow the same #16 Promise-observation contract; their awaited/returned forms are excluded.

**Escalation/dedupe:** If code catches or otherwise swallows the action rejection, report #3 P0. If the flow lacks an independent postcondition after the action, #2 P0 may also apply. Keep #16 as the P1 action-ordering defect.

**Retry-wrapper boundary:** A retry wrapper does not exempt #16. If its callback neither awaits nor returns an action Promise, the wrapper has nothing to observe or retry.

#### 6. Raw DOM Queries (Bypassing Framework API) `[grep-detectable]`

**Symptom:** Test or POM uses `document.querySelector*` / `document.getElementById` inside `evaluate()` or `waitForFunction()` when the framework's element API could do the same job. Check both spec files and POM files — raw DOM in a POM helper is equally harmful since it bypasses the same auto-wait guarantees.

**Why it matters:** No auto-waiting, no retry, boolean trap, framework error messages lost.

```typescript
// BAD
await page.waitForFunction(() => document.querySelectorAll('.item').length > 0);
const has = await page.evaluate(() => !!document.querySelector('.result'));

// GOOD
await page.locator('.item').waitFor({ state: 'attached' });
await expect(page.locator('.result')).toBeVisible();
```

**Rule:** Use the framework's element API instead of raw DOM:
- **Playwright:** `locator.waitFor({ state: 'attached' })` replaces `waitForFunction(() => querySelector(...) !== null)`; `page.locator()` + web-first assertions replaces `evaluate(() => querySelector(...))`
- **Cypress:** `cy.get()` / `cy.find()` — avoid `cy.window().then(win => win.document.querySelector(...))`

Only use `evaluate`/`waitForFunction` when the framework API genuinely can't express the condition: multi-condition AND/OR logic, `getComputedStyle`, `children.length`, cross-element DOM relationships, or `body.textContent` checks. Add `// JUSTIFIED:` explaining why.

#### 9. Hard-coded Sleeps `[grep-detectable]`

**Symptom:** Explicit sleep calls pause execution for a fixed duration instead of waiting for a condition.

Sub-variants share this entry: `#9` Playwright `waitForTimeout`, `#9b` Cypress `cy.wait(ms)` (same-file immutable numeric constants and bounded addition, subtraction, multiplication, division and unary signs are resolved only to finite nonnegative durations; other plain identifier arguments remain LLM-triage, while unsupported duration expressions retain source-linked diagnostics), `#9c` Playwright `waitForLoadState('networkidle')` — networkidle is explicitly discouraged by Playwright docs as unreliable on modern SPAs; replace with a web-first assertion on the element the test actually needs.

```typescript
// BAD — arbitrary delay; still races if render takes longer
await page.waitForTimeout(2000);
cy.wait(1000);

// GOOD — wait for condition
await expect(modal).toBeVisible();
cy.get('[data-testid="modal"]').should('be.visible');
```

**Rule:** Never use explicit framework sleep (`Page.waitForTimeout` / `cy.wait(ms)`) — rely on framework auto-wait or condition-based waits. The scanner requires Page fixture/type provenance before making `waitForTimeout` gate-ready, so an unrelated `fakeClock.waitForTimeout()` is not a finding.

Note: `timeout` option values in `waitFor({ timeout: N })` or `toBeVisible({ timeout: N })` are NOT flagged — these are bounds, not sleeps.

#### 10. Flaky Test Patterns `[LLM-only + grep]`

Two sub-patterns that cause tests to fail intermittently in CI or parallel runs.

**10a. Positional selectors** — locator `nth()`, `first()`, and `last()` without a comment break when DOM order changes. The scanner deliberately emits broad method-name candidates as `[P1?][LLM-TRIAGE]`; Phase 2 must first prove the receiver is a Playwright/Cypress locator. Unrelated methods such as a database query builder's `.first()` are not findings.

Scan Playwright/Cypress-proven POM/support files as well as specs for positional locators. POM encapsulation is not an exemption: moving a positional locator into a semantically named Page Object method does not make it stable. Only a method name that explicitly promises positional access may use the method-name exemption. When a positional locator targets a collection that is conditionally rendered or reordered by viewport, feature flags, permissions, or state, inspect those render conditions before resolving the candidate.

```typescript
// BAD — breaks if DOM order changes
await expect(items.nth(2)).toContainText('expected text');
```

**Rule:** Prefer `data-testid`, role-based, or attribute selectors. If `nth()` is unavoidable, add `// JUSTIFIED:` explaining why.

**Exemptions (no `// JUSTIFIED:` needed):**
- **Method-name self-documents intent** — when the enclosing method's name explicitly conveys positional access (e.g., `getParagraphByIndex(index) { return this.paragraphs.nth(index); }`, `nthRowOf(...)`, `firstResult()`). The name documents the intent.
- **Fallback selector loops** — `.first()` inside `for (const selector of fallbackSelectors) { … this.page.locator(selector).first() … }`. Here `.first()` means "any match for this candidate selector", not "the first of multiple known elements".
- **Single-result `toHaveCount(1)` adjacent** — `await expect(items).toHaveCount(1); const only = items.first();` (the count assertion documents that exactly one element exists).

**Selector guidance** (see [Playwright docs](https://playwright.dev/docs/best-practices#use-locators)): prefer user-facing locators such as `getByRole` and `getByLabel`, or explicit test IDs, when they express the intended target. Class and generic selectors can be DOM-coupled, but are not standalone #10a findings without a positional locator.

**10b. Serial test ordering** `[Playwright only]` — `test.describe.serial()` and `test.describe.configure({ mode: 'serial' })`, including multiline configuration objects, make tests order-dependent: a single failure cascades to all subsequent tests, and the suite can't be sharded.

**Rule:** Replace serial suites with self-contained tests using `beforeEach` for shared setup. If sequential flow is genuinely required, use a single test with `test.step()` blocks. If serial is unavoidable, add `// JUSTIFIED:` on the line above `test.describe.serial(`.

**10c. Unscoped accessible-name substring match** `[grep + LLM]` — a page-scoped Playwright `getByRole` / `getByLabel` / `getByPlaceholder` with a `name` and **no `exact: true`**, or a Cypress Testing Library role query with a genuinely broad name matcher (see the framework boundary below). Per [Playwright docs](https://playwright.dev/docs/locators#locate-by-role), the `name` option matches the accessible name as a **case-insensitive substring** by default. When the page also renders user- or data-controlled text (note names, search results, list rows, folder titles), that text can contain the same word, so the locator resolves to 2+ elements and Playwright throws a **strict-mode violation** — thrown immediately, no timeout, so it reads as a hard failure or (when the dynamic content only sometimes collides) an intermittent flake.

```typescript
// BAD — 'Job' is a substring of a note named "Nightly Job Report", so this
//       resolves to the header link AND the note-list link → strict-mode violation
await page.getByRole('link', { name: 'Job' }).click();

// GOOD — exact accessible name, scoped to the container it lives in
await page.getByRole('navigation').getByRole('link', { name: 'Job', exact: true }).click();
```

**Rule:** A `getByRole`/`getByLabel`/`getByPlaceholder` with a `name` should either be **scoped to a container locator** (`page.locator('.header').getByRole(...)`) or use **`exact: true`** — ideally both — whenever the surrounding page can render dynamic text that might contain the name as a substring. This is the official disambiguation guidance for strict-mode collisions.

**Fix:** Add `exact: true` to the `name` option, and/or chain the accessor off a stable container locator that bounds the search subtree.

**Exemptions (skip in Phase 2 — no `// JUSTIFIED:` needed):**
- **Already scoped:** the accessor is chained off a non-`page` locator (`someContainer.getByRole(...)`) — the subtree already bounds the match.
- **Already exact:** the call includes `exact: true`.
- **Regex name:** `name: /^Job$/` — an anchored regex is as precise as `exact`.
- **Static-only surface:** the suite under test renders no user- or data-controlled text that could contain the name (e.g. a fixed marketing page). Judge by whether the app paints dynamic list/entity text, not by the word alone — a distinctive multi-word name like `"Switch to Classic UI"` is low-risk; a short common word (`"Job"`, `"Run"`, `"Save"`, `"New"`) on a page with dynamic content is the real hit.

**#10c review hint:** the scanner lists a page-scoped Playwright name that is a string literal of two or more words (`{ name: 'Cerrar sesión' }`) as `[P2?][REVIEW-HINT]` (`reviewHint.rule: multi-word-name`), not as a P1 candidate, unless another literal `name:` in the same file contains it after case folding and whitespace collapsing (`'Create VPC'` next to `'Create VPC subnet'`). A one-word name, a regex, a template with a value and any dynamic name stay P1 candidates.

**Cypress Testing Library boundary:** `cy.findByRole('link', { name: 'Job' })` uses exact string matching and must not be flagged for omitting `exact: true`; ByRole has no `exact` option for the accessible name. Label and placeholder text queries also default to exact string matching. A genuinely broad matcher such as `cy.findByRole('link', { name: /Job/ })` can match both "Job" and "Nightly Job Report". Confirm the dynamic-content collision and lack of container scope before reporting that regex as #10c; use the exact string, a suitably anchored regex such as `/^Job$/`, or `.within()` to preserve the intended target. The scanner nominates same-line unanchored regex literals in `cy.findByRole`; Phase 2 handles other broad matcher shapes. Do not recommend adding `exact: true` to ByRole. See [ByRole](https://testing-library.com/docs/queries/byrole/) and [TextMatch precision](https://testing-library.com/docs/queries/about/#precision).

**10d. Cypress async callback** `[Cypress only]` `[grep + LLM-TRIAGE]` — an `async` test or hook callback that also queues `cy` commands mixes a returned Promise with Cypress's command queue. The bundled scanner recognizes common arrow/function callback starts and confirms `cy.*` in a bounded body window; Phase 2 confirms nested/multi-line callback boundaries. Remove `async`/`await` and keep Cypress work in the command chain; use `cy.then()` for a real Promise boundary. Do not flag a native-Promise-only async callback as this command-queue smell.

**10e. Assigned Cypress command return** `[Cypress only]` — `const value = cy.get(...)` stores a Chainable, not the yielded DOM/application value. The bundled scanner covers same-line declarations, including TypeScript annotations; Phase 2 checks split declarations. Keep dependent assertions in `.then()`/`.should()` or use an alias. Do not flag ordinary application-value assignment or Cypress's synchronous Sinon utilities `cy.spy()`/`cy.stub()`, which intentionally return the created test double.

**10f. Unsafe continued Cypress action chain** `[Cypress only]` `[grep + LLM-TRIAGE]` — an action such as `.click()` or `.type()` is followed by another assertion/action in the same chain. The bundled scanner reconstructs bounded same-line and multiline chains; Phase 2 confirms the subject-stability risk. Cypress retries queries and assertions but not the action, so the continued chain can retain a detached/stale subject. End the chain and re-query the intended post-action state. Skip when project evidence proves the subject remains stable and the chain is intentionally atomic.

#### 13. Inconsistent POM Usage `[LLM-only]`

**Decision revision:** v2 (2026-09-24). Apply this ownership test before reporting #13; historical evaluations using the broader missing-method rule are not evidence for this revision.

**Symptom:** A raw spec action bypasses a source-established interaction boundary for the same page.

**Why it matters:** Duplicating an established interaction or selector makes UI changes require parallel maintenance in the POM and spec. Merely introducing a wrapper does not establish this cost.

**Rule:** Flag P1 only when supplied source proves ownership through an existing equivalent method or locator, duplicated selectors/workflow, or an explicit project convention assigning this interaction to that POM. Cite both the raw action and the ownership evidence. A navigation-only POM, a nearby route, or a missing method alone is not ownership evidence; neither are imports, class names, or construction alone. Without ownership evidence, skip #13 rather than inventing an architectural requirement. Exclude generic assertions, fixture/setup calls, and global overlays outside the demonstrated page boundary.

**Fix:** Reuse an equivalent method; add one only when the established boundary requires it. Do not introduce a new abstraction solely to satisfy #13. Reconcile with #11: a single-use wrapper is not justified by POM existence, while a meaningful existing domain boundary or explicit project convention can justify keeping one.

**Consolidation and primary line:** Report one #13 finding per duplicated interaction workflow, anchored at its first bypassing raw action; later steps are supporting evidence. When a source-equivalent POM member satisfies this ownership test and is the proposed reuse target, do not also emit a competing #11 deletion for that member. Resolve the ownership and maintenance tradeoff once, before proposing either fix.

#### 14. Hardcoded Credentials `[grep-detectable]`

**Symptom:** String literals used as usernames, passwords, or API keys directly in test code.

```typescript
// BAD — credentials as string literals
await loginPage.login('demo-admin', '<literal-password>');
await page.fill('#password', '<literal-secret>');
```

**Why it matters:** Security risk if repo is public, couples tests to specific credentials, prevents running tests against different environments.

**Rule:** Use environment variables (`process.env.TEST_USER`), Playwright config secrets, or test data fixtures. Flag P1.

**Scope — only flag actual credentials, not input test data:**
- **Flag** literals passed to authentication operations: `loginPage.login('demo-admin', '<literal-password>')`, `page.locator('#password').fill('<literal-password>')` followed by submit, API calls posting credentials, fixtures named `validUser` / `testAdmin`.
- **Do NOT flag** literals used only to verify form input behavior (no auth attempt follows): `passwordInput.fill('anyText'); await expect(passwordInput).toHaveValue('anyText');` — this is input-acceptance testing, not credential storage. Intentional invalid-creds fixtures with dummy username/password values are also fine because they document a negative-path scenario.

When grep flags a literal, read 2–3 lines below to confirm a login/auth call follows. If none, skip.

The bundled scanner emits these as `[P1?][LLM-TRIAGE]` candidates. Its lexical filter requires a credential-shaped field/auth call plus a literal-shaped value and drops `process.env`, `import.meta.env`, `Cypress.env()`, `cy.env()` (its Cypress 16 replacement for secrets), `Deno.env`, and `Bun.env` values. For `.fill()`/`.type()` the field, selector, variable, helper, or value must itself be credential-shaped (password, token, secret, api key, username, login, email, otp) and the literal non-empty; other form literals are not candidates. This reduces obvious false positives but does not replace the authentication-context check above.

API auth payloads and reusable positive fixtures such as `validUser` and `testAdmin` are included in this candidate sweep. They remain triage because negative-path dummy credentials and form-input test data are legitimate.

#### 17. Discouraged Direct Page Selector API `[grep-detectable, Playwright only]`

**Symptom:** Using selector-based Page actions such as `page.click('#button')` or `page.fill('#input', 'text')` instead of the locator-based API. These APIs are discouraged in favor of Locators; do not describe them as deprecated.

Scan Playwright-proven POM/support TS/JS as well as specs. A direct `page.*` call is final only when lexical fixture/type provenance proves that receiver is a Playwright `Page`; a locally shadowed application object named `page` remains LLM triage. Literal `this.page.*`, renamed parameters, and other receivers are also triage until their declaration/import proves a Playwright `Page` (including aliased `Page` types), at which point the scanner can promote the hit. Do not classify arbitrary object methods from the action name alone.

```typescript
// BAD — direct page action
await page.click('#submit');
await page.fill('#email', 'user@test.com');

// GOOD — locator composition, strictness, and clearer failures
await page.locator('#submit').click();
await page.locator('#email').fill('user@test.com');
```

**Why it matters:** `page.click(selector)` skips the Locator layer, losing locator composition and producing worse review/error context. Playwright docs recommend locator-based actions.

**Rule:** Flag P1 for selector-based `page.click`, `page.dblclick`, `page.tap`, `page.fill`, `page.type`, `page.press`, `page.check`, `page.uncheck`, `page.setChecked`, `page.selectOption`, `page.setInputFiles`, `page.hover`, `page.focus`, `page.dispatchEvent`, and `page.dragAndDrop`. Literal selectors on fixture/type-proven Page receivers can be final. Variable selector arguments, Page-shaped POM receivers, and unresolved package fixtures remain LLM-triage until receiver provenance is confirmed. Suggest migrating to Locator actions. Do not map this finding to `playwright/no-element-handle`; that rule checks a different API shape.

#### 18. `expect.soft()` Overuse `[grep-detectable + LLM]`

**Symptom:** A scenario-critical `expect.soft()` (including a provenance-backed alias of Playwright `expect`) is a prerequisite for a later action or check, so the test continues into that dependent work when the prerequisite is broken. Playwright still records each soft assertion error and fails the test at the end; this is a diagnostic/control-flow problem, not error swallowing.

```typescript
// BAD — edit depends on the profile form that was only soft-checked
test('should edit profile', async ({ page }) => {
  const form = page.getByTestId('profile-form');
  await expect.soft(form).toBeVisible();
  await form.getByLabel('Display name').fill('Alice');
  await form.getByRole('button', { name: 'Save' }).click();
});

// GOOD — hard gate, then an all-soft terminal set of independent details
test('should display profile', async ({ page }) => {
  await expect(page.locator('.profile')).toBeVisible();          // hard gate
  await expect.soft(page.locator('.name')).toHaveText('Alice');  // independent detail
  await expect.soft(page.locator('.email')).toHaveText('a@b.c'); // independent detail
  await expect.soft(page.locator('.locale')).toHaveText('en-US');// independent detail
});
```

**Rule:** Flag P1 only when a scenario-critical soft assertion is a prerequisite for a later action or check and that dependent work runs without an intervening hard assertion proving the prerequisite. Independent terminal details are legitimate even when every detail assertion is soft. Do not use a numeric soft-assertion count or ratio as the verdict. Anchor the finding at the soft prerequisite line.

#### 19. Module-Level Mutable State In Test Utilities `[grep-detectable + LLM]`

**Symptom:** Top-level (column-0) mutable state in a test utility, helper, or POM file — state that persists across test invocations within the same worker. The binding keyword does not decide it: an initialised `let`, a `var`, and a `const` holding a container that is mutated later (`const seen = new Set()`, `const cache = new Map()`) all survive a worker unchanged. The scanner emits only the initialised `let`; the other two reach Phase 2 through the mandatory sweep.

```typescript
// BAD — module-level counter; survives across tests in the worker
let testNotebookSequence = 0;

export async function createTestNotebook(page: Page) {
  testNotebookSequence += 1;
  const name = `notebook_${testNotebookSequence}_${Date.now()}`;
  // ...
}

// GOOD — derive uniqueness from data that's already unique
export async function createTestNotebook(page: Page) {
  const name = `notebook_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  // ...
}
```

**Why it matters:** Playwright/Cypress run specs across multiple worker processes in parallel. Module-level mutable state survives across tests within a long-lived worker but is independent across workers — so the same counter value can appear in two specs running concurrently in different workers, breaking the "unique" contract the variable was supposed to provide. Playwright discards a failed test's worker before retrying in a fresh worker; this rule is about cross-test persistence and cross-worker collisions, not retry survival. These bugs surface as intermittent name collisions or flake.

**Rule:** Flag P1 for unjustified module-level mutable test state: an initialized `let`, a `var`, or a `const` container mutated after declaration. The scanner emits only initialized `let` candidates; inspect the other forms in Phase 2. Declaration-only bindings such as `let page: Page;` are not findings, and a concrete `// JUSTIFIED: [reason]` can explain intentionally shared worker-scoped state.

**Phase 2 confirmation:** the scanner has already removed pure type declarations such as `let page: Page;` and `let context: BrowserContext;`. For emitted initialized lets such as `let counter = 0;`, `let cache = new Map();`, or `let lastResult: Result | null = null;`, confirm the binding is test-shared mutable state rather than a justified worker-scoped cache.

**Fix pattern:** Replace counter-based uniqueness with `Date.now()` + `Math.random().toString(36).slice(2, 8)`, or use Playwright's `testInfo.workerIndex` for worker-scoped uniqueness, or move the state into a `test.beforeEach` so it's per-test rather than per-worker.

---

#### 20. Unmocked Real-Backend Writes `[LLM-only]`

**Symptom:** A source-confirmed backend write reaches shared or persistent state without a stub or another isolation boundary.

**Why it matters:** On an uncontrolled backend, repeated CI runs can create real accounts, orders, or charges: shared-environment data pollution, rate-limit and quota flakiness, and PII/credential exposure in backend or third-party logs. Backend state can also make the test non-deterministic.

```typescript
// BAD — every run registers a real account on the shared backend
await signUpPage.fillForm(`test+${Date.now()}@corp.com`, 'hunter22!');
await signUpPage.submitButton.click();

// GOOD — the write is stubbed; the test asserts the app's handling of the response
await page.route('**/api/auth/join**', r =>
  r.fulfill({ status: 200, contentType: 'application/json', body: '{"result":"SUCCESS"}' }));
await signUpPage.fillForm('user@example.com', 'hunter22!');
await signUpPage.submitButton.click();
```

**Rule:** A write test must prove that its backend boundary is controlled. A route stub is one valid strategy, but documented disposable containers, transaction rollback fixtures, isolated test tenants/databases, and dedicated ephemeral backends are also valid. Flag only when repository evidence shows the write can reach shared, persistent, chargeable, rate-limited, or otherwise uncontrolled state. Mark intentional full-stack strategies with a concrete `// JUSTIFIED:` rationale or repository-level test-environment documentation.

**Detection (LLM):** In each spec, list actions that submit forms or trigger mutation-shaped requests (signup/login/checkout/save/delete). Confirm from the component, handler, helper, request assertion, or fixture contract that the action really fires a backend write; an action name alone is insufficient. Then trace the isolation strategy across route helpers, fixtures, configs, container setup, tenant/database lifecycle, and cleanup/rollback hooks. Flag only when the available repository evidence establishes an uncontrolled boundary.

**Primary line:** Anchor #20 to the submit/click/action that triggers the unstubbed write. The missing route is repository context, not a source line to invent.

#### 22. Optimistic UI Without Call Proof `[LLM-only]`

**Symptom:** A test whose stated contract includes a backend write or persisted result clicks a write control and asserts only UI state that supplied implementation evidence shows is updated *optimistically*, before or regardless of the network call. The assertion can pass even if the promised write never occurs.

**Why it matters:** This is a false positive specific to write interactions: the visible behavior under test is produced client-side, so the test proves the click handler ran, not that the write reached the backend contract. A regression that drops the API call (refactor, early return, swallowed promise) ships green.

```typescript
// BAD — aria-pressed flips optimistically; passes with the POST deleted
await likeToggle.click();
await expect(likeToggle).toHaveAttribute('aria-pressed', 'true');

// GOOD — request proof + UI state
const call = page.waitForRequest(r =>
  r.method() === 'POST' && r.url().includes('/user/sentence/like'));
await likeToggle.click();
await call;
await expect(likeToggle).toHaveAttribute('aria-pressed', 'true');
```

**Rule:** Flag P1 only when the test or supplied acceptance contract promises a backend call or persisted result, repository evidence proves the asserted UI state is optimistic or survives deleting the write call (set after an awaited write without using its result), and no assertion proves the promised backend effect. Match the proof to the promise: a request/response observation, route-handler hit, or mocked-request capture can prove a promised call, but a promised persisted result needs equivalent persistence evidence from a server-backed reload/re-fetch assertion or independent persisted-state observation against a disposable backend. A stubbed or merely captured request does not prove persistence. Set up a request observer before the click when that is the chosen proof so a fast response cannot race it. Do not require a request assertion from every write-shaped interaction: a test scoped to client-visible UI state may intentionally prove only that state, and request details may be covered by a separate test.

**Detection (LLM):** First identify the outcome the test promises. Keep requirement evidence separate from implementation and environment evidence: cite the test title or supplied acceptance clause that promises a backend call or persisted result, then cite the optimistic update in the component, handler, helper, or fixture. A POST in application source or a comment describing persistent/shared infrastructure does not establish that promised outcome. Only when the promise exists, confirm that the asserted UI state updates optimistically before or regardless of the request, or would still appear if the write call were deleted. Flag when that optimistic state is the only proof and the spec lacks evidence for the specific promise: call evidence for a call, persisted-state evidence for persistence. Recommend a fix with the same distinction; do not offer a route stub or request capture alone as a persistence fix. Do not infer a backend contract or optimistic behavior from a write-shaped action name alone. Tests of pure client-side state and UI-only interaction tests that do not claim persistence are not hits.

**Write-evidence question (mandatory #22 discovery):** For every like/save/submit/delete click or form submit followed only by client-visible assertions (text, toast, count, or `aria-pressed`), inspect the handler and helpers even when the title does not mention a request. Ask: "What proves this write beyond the optimistic UI?" Then apply the **removed-call check** to every assertion offered as write evidence: would it still pass if the write call were deleted from the code path (not made to fail)? UI state set after `await <write>()` without using its result is not write evidence: with the call deleted nothing is awaited and the state appears at once. Trace evidence for the same action: an awaited matching request/response, an asserted mocked request or route-handler hit, server-backed reload/re-fetch or API state assertion, or a failure-path assertion tied to the rejected write. Mere route setup, an unrelated request, or reload without an outcome assertion is not proof. The evidence must be in the same test or its hooks/fixtures; a sibling test that covers the call may be cited but does not clear this one. If such evidence exists, do not raise this question as a missing-call gap; do not demand persistence unless the contract promises it. Skip explicitly UI-only/client-only contracts. If source proves optimism, or the asserted state survives the removed-call check, but the backend promise is unspecified, record `NEEDS-CONTEXT` with the action's `file:line` and this question in `Limitations/exclusions`, not as a confirmed finding or count. If source or helpers are unavailable, identify that missing evidence there. Apply #22 P1 only after its contract is confirmed; never infer a write or optimism from the button label alone. Failure-path coverage proves only the exercised failure, not successful persistence.

**Primary line:** Anchor #22 to the write-control action. The following UI-only assertion explains why the test is insufficient but is not the causal line.

---

### P2 — Nice to Fix (maintenance / robustness)

Weak but not wrong. Address when refactoring or before adopting wider conventions.

#### 11. YAGNI + Zombie Specs `[LLM-only; 11c grep-detectable]`

Three sub-patterns: unused code in Page Objects, zombie spec files, and skips that record no reason.

**11a. YAGNI in Page Objects and Utility Modules** — POM or utility/helper file has locators, methods, or exported functions never referenced by any spec or other module. A single-use member is only a review candidate: report it when inlining clearly removes indirection without duplicating meaningful setup, erasing stable domain vocabulary, or violating an established repository boundary. Or a POM class extends a parent with zero additional members and no documented convention justifies the type boundary.

**Procedure:**
1. List all public members of each changed POM file AND all exported symbols of each changed utility module (`utils.ts`, `helpers.ts`, `fixtures.ts`, etc.)
2. Grep each member/export across all test files, POMs, and other utility modules
3. Classify: USED / INTERNAL-ONLY (`private` for POMs, non-`export` for utility modules) / UNUSED (delete) / SINGLE-USE (inline at the call site)
4. For a single-use symbol, inspect complexity, domain meaning, and repository
   conventions before deciding whether inlining is an improvement.
5. Check if any POM class has zero members beyond what it inherits — empty
   wrappers add no value unless the convention is intentional.

Before emitting an UNUSED deletion, apply #13's consolidation rule: an established source-equivalent interaction selected for reuse must not also receive a competing deletion finding. This does not preserve speculative members without demonstrated ownership.

**Common patterns:** Convenience wrappers (`clickEdit()` when specs use `editButton.click()`), getter methods (`getCount()` when specs use `toHaveCount()`), state checkers (`isVisible()` when specs assert on locators directly), pre-built "just in case" locators, empty subclass created for future expansion. In utility modules: single-use auth helpers (`isLoginPageVisible()` called by exactly one other utility), single-use REST helpers (`getDefaultInterpreterGroup()` called by exactly one create function), single-use waits (`waitForNotebookParagraphVisible()` invoked from one navigation helper).

**Single-use Util wrappers** — a separate `*Util` / `*Helper` class OR a standalone exported function called from only one place warrants inspection, not automatic deletion. Inline only when the wrapper adds no stable domain vocabulary, reusable validation, non-trivial setup boundary, or documented architectural role.

**Rule:** Delete unused members and exports. Make internal-only POM members `private`; drop the `export` keyword from utility functions used only inside their own module. Treat usage count as evidence, not the verdict: recommend inlining a single-use helper only when the resulting code is simpler and the boundary carries no independent meaning. Flag empty wrapper classes for review when no documented convention explains them.

**11b. Zombie spec files** — An entire spec file whose tests are semantically covered by another spec file **and** whose execution purpose, configuration, environment, and cadence are the same. Overlapping assertions alone do not establish redundancy.

**Procedure:** After reviewing all files in scope, cross-check spec files with similar names or feature coverage. For a deletion finding, show that every test in file A is covered in file B and verify from repository evidence that both files serve the same purpose and run under the same relevant projects/browsers/devices, fixtures/environment, tags/gates, and schedule or trigger. If execution metadata is absent or differs, do not prescribe deletion.

**Common patterns:** An accidental copy whose tests, configuration, tags, and scheduled job duplicate a comprehensive suite. A small smoke, release gate, canary, or browser/device matrix remains independently useful when it has a distinct execution purpose or cadence, even if a broader regression suite covers the same user behavior.

**Rule:** Delete only proven operational duplicates. Preserve smoke/release checks and browser/device/project variants whose distinct execution contract is evidenced in the repository. If any behavior or execution role is not covered elsewhere, migrate or preserve it before consolidation; uncertainty is not deletion evidence.

**Output:**
```
| File | Member | Used In | Status |
|------|--------|---------|--------|
| modal-page.ts | openModal() | (none) | DELETE |
| modal-page.ts | closeButton | internal only | PRIVATE |
| search-page.ts | (class body empty) | — | REVIEW |
| basic.spec.ts | (entire file) | covered by full.spec.ts | DELETE |
```

**11c. Skip without a reason or an expiry** `[grep-detectable + LLM-TRIAGE]` — a committed `test.skip()` / `test.fixme()` / `it.skip` / `xit` carries no reason comment, reason string, or tracking reference, so nothing records why the coverage was dropped or when it should come back.

A skipped test is a zombie in the same sense as `11b`: it looks like coverage in the file and contributes none. The difference from `#7` is visibility — a leaked `.only` silently disables the rest of the suite, while a skip is counted in every run report. That is why this is P2 maintenance and not a P0 always-pass bug: the signal exists, but nothing forces anyone to act on it, so a quarantine meant to last a sprint outlives the bug it was hiding.

```typescript
// BAD — no reason, no ticket, no date. Nothing says when this comes back.
test.skip('checkout applies the promo code', async ({ page }) => { /* … */ });

// GOOD — reasoned skips are intentional and must not be flagged
// JUSTIFIED: promo service has no sandbox; tracked in PROJ-4821, revisit 2026-Q4
test.skip('checkout applies the promo code', async ({ page }) => { /* … */ });

// GOOD — a conditional skip whose reason is the condition itself
test.skip(({ browserName }) => browserName === 'webkit', 'clipboard API unsupported');
```

**Rule:** A concrete reason is sufficient to avoid a #11c finding; recommend a revisit anchor for long-lived skips, but do not require one to clear #11c. A ticket, date, or condition that can stop being true makes a quarantine easier to revisit. This does not weaken the standing guidance elsewhere in this file that recommends `test.skip()` as a fix: those recommendations mean a *reasoned* skip.

**Detection (grep + LLM):** the scanner flags `test.skip(` / `test.fixme(` / `it.skip(` / `describe.skip(` / `xit(` / `xdescribe(` as `[P2?][LLM-TRIAGE]` unless the call passes a non-empty literal reason as its last argument or a non-empty comment sits directly above the statement or after it on the same line. Phase 2 resolves each remaining hit:

- **SKIP** — a reason string is passed to the call, or a conditional form gates it.
- **SKIP** — a comment on the preceding line explains why, especially one naming a ticket or a date.
- **SKIP** — `// JUSTIFIED:` on the preceding line.
- **FLAG P2** — nothing in the call, the preceding comment, or the test title explains the skip.

**Fix:** add a concrete reason; preferably include a revisit anchor for a long-lived skip. If nobody can justify keeping it skipped, delete the test so the coverage gap is honest.

**Note:** `eslint-plugin-playwright`'s `no-skipped-test` flags every skip including reasoned ones, so a project that already enables it does not need this check for Playwright. It has no Cypress equivalent, and it cannot distinguish a reasoned skip from an abandoned one.



**Spec selection that leaves specs out (run level)** `[grep-detectable]`: the runner's spec selection, read only from literal values in `playwright.config.*` (`testDir`, `testMatch`, `testIgnore`) or `cypress.config.*` (`e2e.specPattern`, `e2e.excludeSpecPattern`), drops spec files that exist on disk. Like a skip without a reason it is coverage that looks present and never runs, and unlike a skip it does not appear in any run report, so the scanner lists it as #11 P2 (`spec-pattern-*` variants) with up to five of the files left out:

- `spec-pattern-extension-mismatch`: a file is left out that the pattern would select with another script extension, for example `specPattern: 'cypress/e2e/**/*.cy.js'` next to `.cy.ts` specs. `.ts` against `.tsx` (or `.js` against `.jsx`) is not reported: that is usually a component spec.
- `spec-pattern-matches-nothing`: the declared pattern selects no file at all while spec-named files exist under `testDir` (Playwright) or the config directory (Cypress). Both runners fail an empty run unless `--pass-with-no-tests` is set, so the risk is a config that no CI job uses.
- `spec-pattern-ignores-spec`: `testIgnore` or `excludeSpecPattern` removes spec-named files that the inclusion pattern selects, with no comment on or directly above the field. A comment there is the recorded reason, as for #11c. Example specs from a Cypress scaffold (`examples/`, `1-getting-started/`, `2-advanced-examples/`) are not reported, and neither is a project that has another runner config for the same framework or a workflow or script that passes `--spec`, `--config` or `--config-file`: those can run the files the ignore list leaves out.

The scanner never executes configuration. A selection key that is computed (`process.env.SMOKE ? ... : ...`, a regex, an imported object, a spread), named more than once in the file (a project override, a later assignment), set inside a `projects` entry built from a spread or an import, or written with glob syntax it does not model (`+(...)`, `!(...)`, `{1..3}`, escapes) is recorded as `runLevel.unresolved` in the JSON report and never becomes a finding. A `// JUSTIFIED: <reason>` comment above the field suppresses all three variants. Review each listing: confirm the left-out files are specs the project means to run (not fixtures or helpers), and that no other runner invocation picks them up. Fix by correcting the extension or pattern, deleting the dead specs, or recording why they are excluded and where they run.

#### 21. Manually-Captured Session-File Dependency `[LLM-only]`

**Symptom:** A spec, fixture, or project config loads a `storageState` JSON (e.g. `auth/member.json`) that only a manual capture script or a developer's one-off login produces — nothing in the automated test setup can regenerate it.

**Why it matters:** The file is absent on fresh clones and CI, and silently expires. The suite then fails — or worse, soft-skips — for reasons unrelated to the code under test, and nobody trusts the signal. A committed `storageState` file is also a credential leak, not just an unreproducible fixture: it holds live session cookies — and any bearer tokens the app keeps in origin storage — for whatever account captured it. #14 does not reach this — its scope is string literals in test code.

**Rule:** Session state must be reproducible from code: an API-login helper or a `setup` project that writes `storageState` before dependent specs run. A committed or manually captured file may serve only as a cache with a programmatic fallback.

**Detection (LLM):** For each `storageState:` reference (spec, fixture, or `playwright.config` project), trace what writes that path. If only a manual script — or nothing in-repo — produces it, flag. `storageState:` is Playwright-only, so sweep the Cypress equivalents too: a session JSON loaded through `cy.fixture(` and replayed with `cy.setCookie`/`cy.setAllCookies`/`localStorage` restore, or a `cy.session()` setup whose callback reads a committed file instead of logging in. The defect is the same — the file is absent on a fresh clone and expires silently — and the rule is not framework-scoped.

#### 23. Fixture Ignores Conditional Render Guards `[LLM-only]`

**Symptom:** A seeded list/item fixture satisfies the API type but not the *render guards* of the component that displays it — e.g. a "Liked" tab whose item component does `if (tabIsLiked && !item.liked) return null;`, while the fixture seeds `liked: false`. The UI renders an empty container; the test fails with "element not found" that looks like infra flake, or—worse—a negative assertion (`toHaveCount(0)`, empty-state check) passes for the wrong reason.

**Why it matters:** Type-correct fixtures aren't render-correct fixtures. Components self-hide on field+view-state combinations (`liked` in a liked view, `enabled`, `membershipOnly`, date windows, `items.slice(1)` init drops), and these guards live in the component, not the API contract. Hours go to debugging "flaky" tests whose mock data was simply unrenderable.

**Severity:** P2 for the usual case, where the guard leaves the container empty and the test fails with a confusing "element not found". Report the variant this pattern calls worse — a negative assertion or empty-state check that passes because the guard suppressed the seeded items — at P0: nothing the test promised is verified, and it stays green while the feature is broken.

**Rule:** Before seeding a list fixture, read the item component's early returns and filters; seed fields so the item passes every guard for the view under test. Document each discovered guard next to the fixture (e.g. "Like-tab items must seed `liked: true`") so the next generated test doesn't rediscover it.

**Detection (LLM):** For each fixture consumed by a conditionally-rendered component, open the component and collect conditions that suppress rendering (early `return null`, `.filter()`, `.slice()`, a template guard such as `@if`/`v-if`/`{cond && …}` around the whole subtree). Cross-check the seeded values against them. Flag mismatches, and flag negative assertions whose truth could come from a guard-suppressed render rather than the intended state.

**Primary line:** Anchor #23 to the fixture field that violates the render guard. The negative assertion or missing-element failure it causes is supporting evidence, not the causal line.

**Scope note:** the guard need not sit on a list/card item — the same failure appears whenever a *container* is gated on a value the test controls indirectly. A results panel wrapped in `@if (result.type === TABLE)` suppresses every control inside it when the fixture produces a different result type, so a test targeting a toolbar button inside that panel fails with "element not found" and looks like infra flake. When a control the test needs is missing, walk up the template to the nearest guard before suspecting the selector.

---
