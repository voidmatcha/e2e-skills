# Phases 2.5 and 3, and Review Output

For an audit against all 24 patterns: read this file after findings are verified and before writing the report. An ordinary or PR review follows `SKILL.md` alone. This file contains the full systemic/coverage procedure and every output template and discipline rule.

**Contents:** Phase 2.5: Systemic Issues · Phase 3: Coverage Gap Analysis (After Review) · Output Format · Output discipline

## Phase 2.5: Systemic Issues

After individual findings are catalogued, synthesize cross-cutting patterns that affect the test suite as a whole. Check for:

| Issue | How to check | Sev |
|-------|-------------|-----|
| **No authentication strategy** (suite-level rollup of #12) | 3+ confirmed #12 P0 cases across the suite pass against a login/wrong surface because auth is absent. Always emit a single rollup line here; do not enumerate per-file findings — those belong in Phase 2. | P0 |
| **No stable user-facing selectors** | [Playwright] Zero uses of `getByRole` / `getByTestId` / `getByLabel` / `getByPlaceholder` / `getByText` across all files. [Cypress] Zero uses of `[data-cy=]` / `[data-testid=]` selectors and no `cy.findBy*` calls (cypress-testing-library). | P2 |
| **Missing `beforeEach`** | 3+ tests in a `describe` repeat the same setup code (POM instantiation + navigation) | P2 |

**Deduplication rule:** Phase 2.5 issues are *suite-wide* findings. If an issue is already raised once per file in Phase 2 (e.g. #12 Missing Auth Setup), do not also list each file under Phase 2.5 — emit a single rollup line with the affected file count.

Output as a dedicated section:
```markdown
## Systemic Issues
- **No authentication strategy:** N tests pass against a login/wrong surface because auth setup is absent. Add `storageState` or an auth fixture. (Rolls up confirmed #12 P0 cases across N files.)
- **No stable user-facing selectors:** [Playwright] 0 uses of getByRole/getByTestId across N files. [Cypress] 0 uses of `[data-cy=]`/`[data-testid=]` across N files. Migrate to user-facing locators.
```

Only report systemic issues that are actually present. Skip this section if none apply.

---

## Phase 3: Coverage Gap Analysis (After Review)

After completing Phase 1 + 2 + 2.5, identify scenarios the test suite does NOT cover. Scan the page/feature under test and flag missing:

| Gap Type | What to look for |
|----------|-----------------|
| Error paths | Form validation errors, API failure states (4xx/5xx), network offline, timeout retry, partial-success batches |
| Edge cases | Empty state, max-length input, special characters, zero-result lists, very-long content (overflow/truncation) |
| Race / concurrent | Optimistic-update rollback, double-click submit, in-flight request when user navigates away, stale-while-revalidate display |
| Accessibility | Keyboard navigation order, screen reader labels (`aria-label`/`aria-describedby`), focus management after modal close, focus trap on dialog |
| Auth boundaries | Unauthorized redirect (`/login?from=...`), expired session mid-action, role-based UI visibility, multi-tenant scope leak |
| Responsive / device | Mobile viewport (< 768px), touch vs hover interactions, locale-dependent formatting (date/currency/RTL) |

**Context-aware suggestions are mandatory.** Each gap must reference a SPECIFIC finding from Phase 1/2 — pattern ID (`#4a`), file:line, or assertion target. Generic suggestions ("add error path tests") that could apply to any test suite are LOW value and should be omitted. If you can't tie a gap to an observed pattern, don't list it.

**Triage rule**: gaps that "interact with" a P0 finding are highest value. Example: a #5a conditional bypass observed in profile.spec.ts → suggest a coverage gap test for the OPPOSITE branch (the one the `if` skipped) — that branch was the unintentional silent-pass surface.

**Output:** List up to 5 highest-value missing scenarios as suggestions, not requirements. Format:

```markdown
## Coverage Gaps (Suggestions)
1. **[Edge case]** No test for empty dashboard state — currently `toBeGreaterThanOrEqual(0)` masks this (see #4a-1). Verify empty-state message when no metrics exist.
2. **[Error path]** No test for form submission with server error — the profile update test (settings:9) has no error path at all.
3. **[Race]** `if (await spinner.isVisible())` at checkout.spec.ts:42 (see #5a above) skips the slow-network branch entirely — add a route-throttled variant that forces the spinner path.
```

---

## Output Format

For a complete semantic review, start with the Review Summary counts table below, then `Questions to answer before merging` when any item is NEEDS-CONTEXT, then findings grouped by severity, then Top Priorities, and end with this evidence header as the last section, so the reader meets the findings first. A clean result puts its no-findings statement where the findings would be. Targeted results start with this evidence header and retain their existing counting restrictions:

```markdown
## Review Scope and Evidence
- **Mode:** [full mode | diff mode; evidence route: semantic review | scanner-only | targeted assessment | V2/V3 probe]
- **Behavior under review:** [suite/root behavior or PR/diff behavior]
- **Coverage:** [<read whole>/<total> specs, followed by `sampled` whenever read whole < total]
- **Diff base/range:** [base...head, patch source, changed-file list, or N/A]
- **Changed E2E artifacts:** [changed Playwright/Cypress specs, POMs, support, fixtures, custom commands, and E2E config artifacts; or none]
- **Context-only files consulted:** [unchanged imports/POMs/fixtures/support/app files read as evidence]
- **Static evidence:** [scanner tier coverage and semantic checks, or none]
- **Runtime evidence:** [command/result, or "not executed"; state when runtime was not executed]
- **Independent verification:** [V1-V6 evidence or recommended/unexecuted]
- **Limitations/exclusions:** [out-of-scope files, missing base, skipped runtime, or none]
```

Every field is mandatory; use `none`, `unavailable`, or `not executed`. `Coverage` counts in-scope spec files only, never page objects, helpers or the scanner's file totals, as exact integers in the form `Coverage: <k>/<N> specs` (never `about`, never a literal `N`). k is the final `Spec pass: k/N specs read` count of `SKILL.md` § Spec pass: a spec counts only when it was read whole, and one read only around scanner hits does not count. Whenever k < N, write `sampled` after the count (for example `Coverage: 30/100 specs sampled`) and never call the review clean or complete. `Static evidence` records scanner tier coverage and semantic checks. List each bounded-sweep row for a framework in scope as `<id>: <hits>`, and list each LLM-only procedure as `<id>: N/N files` or `<id>: N/A (<reason>)`. When the specs in scope use only one framework, list none of the other framework's rows, not even as `N/A`, and write at most one line such as `Playwright-only sweep rows: skipped (no Playwright specs in scope)`. Decide this from the specs Phase 0 classified, not from imports alone: a Playwright spec may import `test` from a local fixtures file or playwright-bdd instead of `@playwright/test`; an unrun row is unfinished work, not a `Limitations/exclusions` entry. `Runtime evidence` means target-controlled project runtime, never the bundled scanner. In diff mode, identify context-only files; when runtime was not executed, say so. For a complete semantic review, recommend the relevant E2E run when runtime was not executed. For a targeted assessment, recommend runtime only when it is needed to answer the requested question. For an explicit scanner-only request, report runtime as `not executed` without recommending a native E2E run or a probe. Recommendations never authorize execution; requested probes retain their existing trust and exact-command approval gates. Emit the section even for `no in-scope E2E diff`.

**Targeted evidence results:** retain every header field, naming the selected route
and the exact question tested. Mark omitted scan, semantic and runtime work as
`not executed`; do not imply that omitted checks passed. Scanner-only output keeps
candidate counts separate from confirmed findings and never emits `Real P0` or a
semantic clean verdict. A probe reports only its V2/V3 result; a focused assessment
reports its disposition, source comparison and unresolved inputs. Use the catalog
finding template below only for a confirmed finding. Summary tables, priorities,
systemic rollups and coverage-gap suggestions below belong to the complete semantic
review and are not required for targeted results. Do not recommend or offer a
probe after an explicit scanner-only request. A missing requirement/diff is
`NEEDS_INPUT`, missing runtime proof is `CANNOT_VERIFY`; neither licenses `FAITHFUL`
or a whole-suite correctness claim.

When `review.analysisTasks` is present, include its task IDs, source-backed dispositions and remaining uncertainty in Static evidence (group repeated contexts when useful). A completed source review does not turn an `INCOMPLETE` scan into `COMPLETE` or establish runtime behavior; keep those evidence states separate.

For an executed portable probe, include its mode, frozen plan/digest, exact native selector, normal/changed/restored results, linked failure or observer artifacts, phase app provenance, approved commands/environment, original-input checks, and retained workspace paths in `Runtime evidence`. V2 `ASSERTION_SENSITIVE` proves assertion sensitivity only; it is not V3 `DETECTED`. Leave unmeasured V1–V6 rules explicitly unverified. For a batch, add the one-row-per-probe table from `runtime-probes.md` § Run a batch, including rows not run. Missing prepared runner or evidence means `recommended/unexecuted` or `CANNOT_VERIFY`, not a fabricated result.

For V3, include the sourced behavior promise and `DETECTED` / `SURVIVED` / `CANNOT_VERIFY`. Missing promise, approval or evidence means `recommended/unexecuted` or `CANNOT_VERIFY`; do not manufacture a runtime result. `SURVIVED` alone never creates a catalog finding or changes severity. A valid `DETECTED` result proves only the exercised fault. Keep inconclusive runs and non-catalog observations in the evidence header rather than inventing a finding.

**Questions to answer before merging:** every NEEDS-CONTEXT verdict, from any phase, appears here once, as `- path:line — #ID: <the one question the missing context must answer>`. Keep the supporting reasoning where it already lives (Static evidence or Limitations); this list only surfaces the question so it is not missed. Confirmed findings, FALSE-POSITIVE and SKIPPED-DORMANT verdicts never appear here, and a question is never counted as a finding. Omit the section when there is no NEEDS-CONTEXT item.

Present findings grouped by severity:

```markdown
## [P0/P1/P2] [filename] — #[pattern ID] [issue type]

### `[test name or POM method]`
- **Location:** [path:line]
- **Issue:** Proves [observed behavior]; misses [contract-backed outcome].
- **Confidence:** [high | medium; one short evidence-based reason]
- **Attribution (diff mode):** [introduced | worsened | pre-existing | N/A in full mode]
- **Fix:** [single smallest change that closes this finding]
- **Verification:** [smallest applicable V1–V6 proof from `references/verification-rules.md`, or `N/A`; state `recommended` unless an actual command/result proves it ran]
- **§4.1 row:** [REQUIRED whenever **Code:** is present — quote the AVOID → USE row for this pattern verbatim from `references/fix-replacements.md` or `references/applying-fixes.md` §4.1 (or its conditional `references/rtl-jest-dom-fixes.md` row for RTL #4f), or write `no row (judgement call)` if the table has none]
- **Code:**
  ```typescript
  // concrete code to add or change
  ```
```

Every finding heading names its pattern ID from the Quick Reference, such as `## [P0] tests/login.spec.ts — #5a Conditional assertion bypass`; a heading with only a prose title cannot be matched to the catalog by readers or tools. When one block reports several patterns, list every ID, such as `#9 #10a`.
Every finding heading is a level-2 heading starting at the beginning of its line with `## [`, exactly as the template shows; never nest it under another heading such as `## Findings` or use `### [P`. Test-case subheadings inside a finding remain `###`.

**Keep maintenance findings short:** #9, #10, #13, #17 and every P2 hide no product failure by themselves. Put them after all other findings and keep each to its heading, **Location**, **Attribution** in diff mode, **Fix** and **Verification**, one line each. One block may cover one pattern in one file.

Keep each finding short: one sentence each for Issue, Confidence and Fix; retain Attribution and Verification. Include Code only when needed to make the fix unambiguous; when included, retain the mandatory §4.1 row. Confidence never substitutes for confirmation: unresolved candidates remain outside findings and counts.

Every diff finding must include the explicit `Attribution (diff mode)` field; attribution only in a heading is insufficient.

When one finding block covers several confirmed occurrences of the same pattern, list each confirmed occurrence in **Location** as its own `path:line` (`spec.ts:106`, `spec.ts:264`, `spec.ts:340`); after ten, add `and N more`. Never replace the occurrence lines with a count or only the first occurrence, because readers and fix tools act on the cited lines.

Cite every location as a full `path:line` relative to the repository root, such as `apps/web/playwright/login.e2e.ts:42`. Do not cite absolute paths, which expose the reviewer's local directories when a review is shared, or shortened suffixes such as `tasks/login.ts:42`, which can match more than one file.

The **§4.1 row** field is a slot, not a reminder: it cannot be filled without opening `references/fix-replacements.md` or `references/applying-fixes.md` (or its conditional `references/rtl-jest-dom-fixes.md` row for RTL #4f), which is the point. A fix emitted with that field blank or paraphrased was written without the canonical replacement table and must be redone against it.

**Put this summary table first in a complete semantic review; put Top Priorities after the findings and the `Review Scope and Evidence` section after Top Priorities. Do not repeat the counts at the end:**

```markdown
## Review Summary

| Sev | Count | Top Issue | Affected Files |
|-----|-------|-----------|----------------|
| P0  | 3     | Missing Then | auth.spec.ts, form.spec.ts |
| P1  | 5     | Flaky Selectors | settings.spec.ts |
| P2  | 2     | Unused POM Members | settings-page.ts |

**Total: 10 issues across 4 files.**

### Top 3 Priorities
1. **Remove `test.only`** in auth.spec.ts — CI is running only 1 of 6 tests
2. **Remove try/catch** around assertion in settings.spec.ts — test can never fail
3. **Add assertions** to 4 tests with zero verification (redirect, export, toggle, notification)
```

The "Top N Priorities" section should list up to 3 highest-impact fixes in concrete, actionable terms. This helps developers know where to start without scanning all P0 findings. Order them by the harm of the product failure the test would miss, not by severity alone: a confirmed P0 or P1 where a sign-out, password change, permission, deletion, payment or stored secret can fail unnoticed comes before a finding about display, navigation or timing. When more than three confirmed findings have that harm, add one line, `Also high harm:`, that lists the `path:line` of the rest. Any other confirmed P0, such as `test.only` or a swallowed assertion, comes before a P1 without that harm. Severity itself does not change.

### Output discipline

These constrain what the review says, not what it detects. They never change a pattern's ID, severity, or framework scope, and none of them is satisfied by reporting less than the catalog requires.

- **Clean result:** report that no catalog findings were confirmed, and carry the evidence header's scope and limitation fields unchanged; still list NEEDS-CONTEXT items under `Questions to answer before merging`. Emit no findings rows, no `Coverage Gaps` list, and no selector, payload, coverage, style, or general-improvement advice — Phase 3 requires every gap to cite a confirmed Phase 1/2 finding, so a clean result has nothing to cite.
- **Demo paths:** a finding whose file sits under an `examples/`, `example/`, `samples/`, `demo/` or `docs/` path segment carries a `(demo path)` tag after its filename in the finding heading, because such files are often deliberate placeholders rather than regression tests. The tag never changes the pattern ID or severity.
- **Positive result:** report only confirmed catalog findings. Keep limitations in the `Limitations/exclusions` header field, never inside a finding or the summary. Do not relabel speculative advice as a non-blocking observation, nit, or optional improvement to get it past this rule: if it is not a confirmed catalog finding, it does not ship.
- **One fix per finding:** give the single minimal evidence-backed fix. Add a second only when the pattern contract genuinely requires coordinated changes across files, and then say which change forces the other.
- **Concrete patch consistency:** Before recommending code, trace the unchanged test input through the actual source predicate and proposed fixture to the expected output. Check every proposed positive sample satisfies all retained guards and every negative sample is excluded for the intended reason; preserve case sensitivity, normalization, types and exact selector text. For example, with unchanged input `note` and predicate `title.includes(query)`, `Note draft` is not a matching positive fixture; `note draft` is. Do not change the input or predicate merely to make the sample pass, or infer a new requirement from the current implementation. If the necessary source or requirement is missing, state the gap and omit an unsupported concrete patch. This source consistency check is not runtime proof and does not require execution or broaden a scanner-only request.
- **No weakening alternatives:** never offer an alternative that reduces what the test proves — relaxing a matcher, widening a timeout, deleting the assertion instead of proving the locator, or adding `force: true` to get past an actionability failure.
- **Calibrated causal language:** write `always` only when the evidence proves an unconditional outcome (a locator that matches nothing under `toHaveCount(0)` does always pass). Otherwise write `can`, `may`, or `when <condition>`.

**Final follow-up:** If you recommend useful, unexecuted V2/V3 probes, append one question **after** the review, priorities and evidence section: name each test and mode, the bounded benefit, and the additional token/execution-time cost; several candidates go in that one question as a capped batch (`runtime-probes.md` § Run a batch). A `Verification: recommended` bullet alone does not satisfy this step. State that execution has not occurred. Omit the question for explicit static-only requests, no meaningful candidate, or runtime work already authorized; proceed with existing authorization instead. This scoped offer is permitted by output discipline and is not another finding.

**Severity classification:**
- **P0 (Must fix):** Test silently passes when the feature is broken — no real verification happening. Both halves are required. Passing while the feature is broken is not enough on its own: if the test really verifies something it promised, and only a second promised effect goes unchecked, that is P1. `#22` sits there — the optimistic UI assertion does verify client behavior, and the unverified part is the write. A pattern's severity is its usual case; an instance can be reported higher when it meets the P0 definition outright, the way `#12` already conditions P0 on the wrong surface actually satisfying the test's assertions. In a multi-step scenario (BDD steps, `test.step`), a step whose title names an irreversible action (delete, refund, pay, revoke) is its own promise: if that step's own check is empty or proves nothing about that outcome (a confirm-dialog-closed wait, a verify helper that ignores its expected value), it is P0 even when other steps verify other outcomes. It is not P0 when a later step's assertion covers that step's outcome (a later step asserts the deleted row is gone). For other steps in a scenario, apply the Scenario unit rule below.
  - **Scenario unit (BDD steps, `test.step`):** the test is the Scenario, and each Examples row is a separate test. An irreversible step (delete, refund, pay, revoke) follows the P0 rule above. Any other step (add, edit, make default, invite, state change) whose promised outcome no step in that scenario verifies is P1, unless the scenario verifies none of its promised outcomes or the source shows the effect cannot occur (for example, edits discarded before save); then it is P0. Apply this the same way to every step of that kind. A later step that repeats the same action and asserts its result proves that action: report the earlier unchecked repetition as P1, not P0.
- **P1 (Should fix):** Test works but gives poor diagnostics, wastes CI time, or misleads developers
- **P2 (Nice to fix):** Weak but not wrong — maintenance and robustness improvements
