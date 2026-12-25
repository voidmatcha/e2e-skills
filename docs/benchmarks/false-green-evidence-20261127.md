# False-green evidence behind the README (2026-11-27)

This page is the source for every number in the README opening and its frequently asked questions. It covers two studies: a prevalence sweep of public repositories and an out-of-sample holdout of fixed false greens. Repositories are not named, because the cases have not been reported upstream. Each headline rate below comes with its sample and a 95% confidence interval (Wilson unless noted); supporting figures are given with their counts.

A **false green** here is an E2E test that can pass while the behavior it names is broken. A false green is **critical** when the test guards a critical flow: sign-in (authentication, session, MFA), sign-up, permissions (authorization, roles, tenant isolation), payments (billing, refunds, checkout, money movement), data deletion or data loss, or security settings (secrets, API keys, encryption). Generic UI, layout, search, rendering of non-sensitive data, and test setup or cleanup are not critical. This is the definition the sweep's triage applied; the judgment was made by a model reading the test title, its describe blocks and the code under test, and the coordinator checked it only on disagreements and top cases.

## 1. Prevalence sweep

**Claim:** 1 in 20 popular, human-maintained projects (1k+ stars) ships at least one critical false green. We broke the feature in seven of them and the tests stayed green.

**Frame.** GitHub repository search across 10 application domains, 5 star buckets and four query types (980 searches, 16,729 unique repositories), filtered to active, non-archived repositories pushed after 2025-06-01 that contain a `playwright.config.*`, `cypress.config.*` or `cypress.json`. A stratified round-robin over domain and star bucket gave 998 repositories after removing renames and mirrors. The frame favors repositories whose description or README mentions their domain and E2E stack; it is not all of GitHub.

**Popular, human-maintained.** At least 1,000 stars, and fewer than 30% of the last 30 default-branch commits carry an agent marker (a co-author trailer or tool signature of an AI coding agent). 274 repositories meet both conditions. Commit markers are often stripped, so this group still includes some agent-written code.

**Detection and judging.** Each repository's E2E directories were scanned with the bundled scanner and an ESLint configuration. Candidates were triaged for criticality, then judged by two models (Codex gpt-6-sol and Claude Opus) under the shipped verification contract; a case counts when both confirmed it, or one confirmed it and the coordinator verified it.

**Result.** 15 of the 274 popular, human-maintained repositories ship at least one critical false green: 5.5% (95% CI 3.3-8.8), about 1 in 20, with an interval from about 1 in 30 to 1 in 11. Across all 998 repositories the share is 8.3% (6.8-10.2); smaller and agent-maintained repositories run higher.

**Execution.** In 7 of the 15 (47%), the project's own E2E test was run locally: a minimal, natural break in the product code removed the promised behavior, the unchanged test stayed green, and a minimal test-only fix failed on the broken build and passed on the working one. Across all 83 repositories with a hit in the sweep, 16 (19%) are proven this way. Of the 4 executed rows that rest on a global Cypress `uncaught:exception` handler (`#3b`), 2 reproduce the handler itself hiding the break; the other 2 are false greens through a missing assertion, with the handler not shown to be the cause. One more of the 15 reproduced only under an artificial break and is not counted as executed; without it the rate is 14/274 = 5.1% (3.1-8.4). The other 7 rest on the two models reading the code; they were not executed.

**Limits.** Within-repository recall is capped (at most 40 and 25 candidates per repository in the two triage phases), the scanner leaves part of large repositories unanalysed, and the second judge never re-checked cases the first judge rejected, so detection coverage is a floor for the frame. The counted cases themselves are less certain than that: 8 of the 15 are not proven by a natural break (7 read only by the two models, 1 reproduced only under an artificial break), one judge verdict stood for each family of similar lines, and some counted repositories hold only a suite-wide Cypress `uncaught:exception` suppression rather than a specific critical assertion (excluding those also gives 14/274 = 5.1%, CI 3.1-8.4). Criticality is a model triage judgment. The result does not generalize beyond active public Playwright and Cypress repositories found by this search.

## 2. When false greens arrive

**Claim:** This is not legacy debt. 4 in 5 of the critical false greens we found were written in the past year, and even in test suites older than that, 2 in 5 were. Most (84%) arrive in the same commit that creates the test file.

**Method.** For each confirmed family of cases in the sweep (188 families in 83 repositories), the commit that introduced it was identified from the repository history.

**Result.** 155 of 188 families (82.4%, CI 76.4-87.2) were introduced in the 12 months before the sweep. In repositories whose E2E directory has a commit before 2025-01-01, 14 of 34 (41.2%, CI 26.4-57.8). 158 of 188 (84.0%, CI 78.1-88.6) were introduced in the commit that created the test file; in popular, human-maintained repositories that share is 17 of 29 (59%), so for that group the accurate phrase is "about 6 in 10".

**Limits.** This describes when the tests were written, not a trend: 74% of all E2E-directory commits in the same repositories are from the same 12 months, and in the older suites the 41% matches their 45% share of recent commits. Fixed or deleted false greens are not visible, so older cases are undercounted.

## 3. AI-marked and other commits

**Claim:** We found no evidence that AI-written tests are worse. AI-marked commits introduced 30% of the false greens and made 29% of the test commits in the same repos.

**Method.** The share of introducing commits that carry an AI marker, compared with the AI-marked share of all E2E-directory commits in the same repository and quarter (180 families from 2023 on).

**Result.** 54 AI-marked introducing commits against 51.8 expected (ratio 1.04, repository-cluster bootstrap 95% CI 0.75-1.39; two-sided p = 0.53). The data cannot exclude AI-marked commits being about 40% more or 25% less likely to introduce one.

**Limits.** This is a commit-share comparison, not a per-test or per-line defect rate. Markers undercount AI use on both sides (squash merges, unmarked tools). It does not show that AI-written tests are equally safe.

## 4. Holdout: catching false greens the tools have not seen

**Claim:** Catches about 8 in 10 real false greens it has never seen: 145 of 179 bugs that maintainers later fixed, across two holdouts frozen in advance (100 of 128 if you count only the ones that pass silently at runtime). These are the 3.10.0 figures; the 3.9.0 measurement below gave 148 and 101.

**Pooled, 3.9.0 measurement.** Over both holdouts (holdout8 and holdout9), the pipeline kept 148 of 179 false greens CONFIRMED-only (82.7%, CI 76.5-87.5); counting only the false greens that pass silently at runtime, 101 of 128 (78.9%, CI 71.0-85.1). Each holdout was frozen before any tool ran on it, and nothing was tuned on either. Holdout8 is described first, then holdout9.

**3.10.0 re-measure.** The 3.10.0 scanner produced byte-identical findings, judge cells and per-row detection on both holdouts: none of its new checks fires on a holdout file. Re-judging all 528 cells with Opus under the 3.10.0 reviewer contract kept 145 of 179 false greens CONFIRMED-only (81.0%, CI 74.6-86.1) and passed 57 of 314 correct lines; silent-only 100 of 128 (78.1%, CI 70.2-84.4); Cypress assertion-level 16 of 27. The change from 148 is within run-to-run noise: verdicts flipped on 5.5% of cells whose pattern text changed and on 7.3% of cells whose text did not.

**Repeated judge runs on holdout9.** Two further complete Opus runs on the 3.9.0 contract kept 99 and 100 of 124 false greens (original 98); the three-run majority is 98 of 124 (79.0%) with 38 of 217 correct lines passed, and the pooled majority over both holdouts is 148 of 179. Single runs differ by up to two rows, and 16 of 341 rows (4.7%) change verdict between runs, mostly CONFIRMED versus NEEDS-CONTEXT, so the 80% gate outcome on holdout9 depends on run noise. Post hoc, counting a row kept if any of the three runs confirmed it gives 103 of 124 at 40 of 217 correct lines passed; this rule was not pre-registered and is not the shipped behavior.

**3.10.0 new shapes.** None of the scanner shapes added in 3.10.0 has a held-out gain. A fix-mined Cypress holdout (10 false greens and 29 correct lines after one pre-registered relabelling amendment) gave 7 of 10 and 6 of 29 on both 3.9.0 and a 3.10.0 candidate from before the last two scanner fixes. A fix-mined holdout for Playwright `#4f` in helpers and page objects found no eligible row and failed to collect; on three such rows from an already-used development project, 3.10.0 reports all three as candidates and 3.9.0 none. A real-code check on public files found the Cypress `to.exist` fix removing three false positives, and the literal-subject `#4a` shape firing only on deliberate placeholder assertions and on a type-definition test, which is now excluded. The other five shapes were not found by code search. A whole-repository scan of 189 public projects added 27 findings and removed none: 16 literal assertions in demo or placeholder tests, 5 in skipped tests, 6 false (one `#4a`, five `#10a` reads of the newest item in a fixture helper), and no always-pass in a test of real behavior.

**End-to-end check of the shipped skill.** The holdout figures measure one judge call per located candidate, not the workflow a user runs. We also ran the shipped `e2e-reviewer` workflow as a user would, on a 26-spec Cypress suite and a 100-spec Playwright suite that are in no holdout (Claude Sonnet and Opus, four runs, $1.3 to $3.9 and 4 to 8 minutes each). The 2026-12-05 runs reported full sweeps on the small suite, but 2026-12-07 reruns that measured coverage from tool output found 2 to 11 of 26 specs read whole, and 0 to about 26 of 100 on the large suite (correction dated 2026-12-07); reports disclose this as `sampled`. On the 100-spec suite the 3.10.0 reports of both models wrote `sampled 30/100`; whole-file reads measured from tool output in the 2026-12-07 reruns were lower, 0 to about 26 of 100, so findings in the other specs were not looked for; neither run ran out of budget. 3.10.1 adds a spec pass that reads every in-scope spec whole. In one Sonnet run each (2026-12-07), it read 100 of 100 specs on the large suite and found 10 of 10 known P0 ($2.77, 6.4 minutes), and read 24 of 26 on the small suite and found 5 of 5 known P0 ($1.06); that small-suite report overstated its coverage as 26/26. Of 10 critical findings checked by hand (one reader, not adjudicated), 9 were correct and 1 unclear. On the 26-spec suite, the two Sonnet runs cost $1.27 and $1.60 and took 4.3 and 4.5 minutes. Opus cost 2.3 times Sonnet on the large suite, and 8 of its 10 critical findings matched. For large suites, review one directory at a time.

**Holdout.** 152 lines from fix commits in public repositories: 55 false greens (lines a maintainer later fixed) from 28 repositories and 97 correct lines. The protocol was frozen before any tool ran on it. One deviation is recorded: the scanner arms were rerun on a byte-identical re-staged copy because the first staging path contained an `out` directory, which the scanner excluded (fixed in 3.9.0); no tool, prompt or metric changed.

**Pipeline.** Detection by the 3.9.0 candidate scanner plus the front-door ESLint configuration ([ESLint as the front door](../eslint-front-door.md)), then Claude Opus verifying every candidate with `e2e-reviewer`'s inline contract. Only CONFIRMED verdicts count; lines no detector found count as missed.

**Result.** 50 of 55 false greens kept (90.9%, CI 80.4-96.1), with the identical set of rows in three independent judge runs. On established projects (at least 50 stars and 5 contributors) 36 of 38. Of the 5 missed, 3 were found by no detector and 2 were judged NEEDS-CONTEXT.

**Silent-only stratum.** 15 of the 55 false greens are an unawaited web-first assertion (`expect(locator).toBeVisible()` and similar, pattern `#15`). The fix-mined labels count them as false greens, because a maintainer fixed the line, but live Playwright probes show that they usually do not pass silently: on Playwright 1.30, 1.40, 1.50 and 1.62, an unawaited web-first matcher that fails made the run red in every probe, either by failing the test, failing the next test, or raising a worker error. The one silent case found was a page shared across tests combined with retries, where the failure is absorbed as a flaky retry. Counting only the 40 false greens that pass silently at runtime: detection 37 of 40, and 35 of 40 kept after verification (87.5%, CI 73.9-94.5), identical in all three judge runs; on established projects 23 of 25. The 97 correct lines and the 20/97 figure are unchanged. By contrast, a discarded `expect.poll(...)` or `expect(fn).toPass()` did pass silently in the probes (Playwright 1.33 and later stop their retry loop and report success once the owning test has ended).

**Holdout9.** 341 lines from fix commits in public repositories: 124 false greens and 217 correct lines, from 70 established projects, with 26 Cypress assertion-level false greens and 10 `.only` leftovers. The protocol was frozen before any tool ran on it; one run; same pipeline, with the scanner at the final 3.9.0 candidate (2077834e) and the judge on the candidate's shipped contract. Detection: scanner plus front-door ESLint found 111 of 124 (89.5%, CI 82.9-93.8); the scanner alone went from 85 (3.8.0) to 91 of 124, and ESLint with the three plugins found 86. After Claude Opus verification, 98 of 124 were kept CONFIRMED-only (79.0%, CI 71.0-85.3); with a Sonnet first pass (the batch cascade) 100 of 124 (80.6%). Counting only the 88 that pass silently at runtime: 66 of 88 with Opus, 68 of 88 with the cascade. Cypress assertion-level false greens: detection 21 of 26, 17 of 26 kept (65.4%, CI 46.2-80.6); the scanner alone went from 10 (3.8.0) to 15 of 26. All 10 `.only` leftovers were detected. Correct lines passed: 37 of 217 (17.1%, CI 12.6-22.6); these were not adjudicated as they were on holdout8.

**Pre-registered gates on holdout9.** G1, at least 80% kept with Opus: missed at 79.0%, one row short (the cascade reached 80.6%, but G1 names Opus). G2, at least 60% of Cypress assertion-level false greens kept: passed at 65.4%. G3, cascade non-inferiority: passed. Because single judge runs differ by up to two rows, a gate one or two rows from its threshold is decided by run noise. From 3.10.0 on, a judge-based gate is scored on the majority verdict of three complete judge runs. A single run is reported, but it does not decide the gate. Under that rule G1 on holdout9 is still missed: the three-run majority is 98 of 124 (79.0%).

**Judge drop on holdout9.** The judge rejected or left unresolved 13 of the 111 detected false greens (98 kept), against 2 of 52 on holdout8. The cause is being investigated on development data only; holdout9 is not used for tuning.

**Limits.** Holdout8 is one holdout of 55 false greens; its interval floor is about 80%. Holdout9 was judged once on the 3.10.0 contract and three times on the 3.9.0 contract. Fix-mined rows favor defects someone noticed. Holdout8 holds only one Cypress assertion-level false green, and no arm caught it; holdout9 adds 26 (17 kept). An earlier holdout gave 39 of 45 (87%; 27 of 33 silent-only), but the scanner had been tuned on it.

## 5. Detection: ESLint and the scanner

**Claim:** On the two holdouts, ESLint's Playwright and Cypress plugins alone flag about half of the false greens that pass silently (70 of 128); with our scanner, 113 of 128, and 101 of 128 survive verification.

**Result (same holdout, a detector hit within two lines of the labeled line).** ESLint with the Playwright, Cypress and Jest plugins: 34 of 55 (61.8%, CI 48.6-73.5). The tuned front-door ESLint configuration alone: 42 of 55 (76.4%). Scanner plus front-door ESLint: 52 of 55 (94.5%, CI 85.1-98.1). After verification: 50 of 55 (91%). Counting only the 40 false greens that pass silently at runtime (see section 4): ESLint with the three plugins 19 of 40 (47.5%, CI 32.9-62.5), the front-door configuration 27 of 40, scanner plus front-door ESLint 37 of 40 (92.5%, CI 80.1-97.4), and 35 of 40 after verification. On established projects, 12 of 25 and 23 of 25. Holdout9: ESLint with the three plugins 86 of 124 (69.4%) and 51 of 88 silent-only; scanner plus front-door ESLint 111 of 124 (89.5%) and 76 of 88 silent-only; 98 of 124 and 66 of 88 after verification. Pooled silent-only over both holdouts: ESLint 70 of 128 (54.7%, CI 46.1-63.0), scanner plus ESLint 113 of 128 (88.3%, CI 81.6-92.8), 101 of 128 after verification. Pooled over all false greens: 120 of 179 (67.0%) and 163 of 179 (91.1%).

**Limits.** These are candidate counts before review; both detectors also fire on correct lines, which is why the review step exists.

## 6. False alarms

**Claim (holdout8):** On 97 lines we had labeled clean, it flagged 20. Two independent model reviews found a real issue behind every one: 19 lower-severity problems and one critical bug our own labels had missed. Zero were noise.

**Method.** Each of the 20 lines was given to two models (Claude Opus and Codex gpt-6-sol), blind to the label and to the pipeline's verdict, with the file excerpt, the detectors' output and the pattern contracts only. They agreed on all 20.

**Result.** 19 lines had a real lower-severity (P1) issue at or near the line; 1 had a real critical issue on the neighbouring line that the labels had missed; 0 were noise; 0 labels were wrong. The pipeline's CONFIRMED verdict means "a real instance of a reviewer pattern", including P1, so 20/97 is not a false-alarm rate.

**Limits.** The reviewers are models using the same contract as the pipeline and saw an excerpt, not the whole project. No human adjudicated these lines.

## 7. Verification cost

**Claim:** In one benchmark of 174 findings, a cheaper first-pass judge cut Claude spend by about 40% with the same or better results (about 65% when the first pass runs on another vendor's model, not counted in that figure).

**Method.** On the holdout's 174 detector findings, a first-pass judge (Claude Sonnet, or Codex gpt-6-sol) kept only its CONFIRMED verdicts and Claude Opus re-judged everything else. This rule was the second pre-registration, made after a first rule failed on the development set and an earlier holdout.

**Result.** Row outcomes matched Opus alone when NEEDS-CONTEXT counts as kept; counting CONFIRMED only, Sonnet first kept one more false green (51 of 55 against 50). Claude spend fell 37-44% with Sonnet first and 64-65% with Codex first, against three Opus-alone runs; the Codex usage itself is not counted.

**Limits.** One holdout and one first-pass run. On a curated set of hard cases the same cascades sent about 90% of findings to Opus and saved nothing, so the saving depends on how often the first pass confirms. It is guidance for batch verification, not a shipped default.

## Confirmed P0 precision on real code (2026-12-06)

A pre-registered follow-up asked how often a `[P0][CONFIRMED]` finding from the 3.10.0 scanner is wrong on public code, to decide whether a blocking CI gate can be recommended. It reached 14 findings from 73 repositories, short of the 60 it targeted: none was wrong, 5 were in tests of real behavior and 9 in demo, sample or template tests. The false-alarm upper bound (21.5%) is too wide, so the CI advice stays report-only. Details, labels and INCOMPLETE rates: [confirmed P0 precision](https://github.com/voidmatcha/e2e-skills/blob/v3.11.0/docs/benchmarks/confirmed-p0-precision-20261206.md).

## Comparison with Playwright best-practice skills (2026-12-07)

A pre-registered comparison gave Claude Sonnet 5.5 the same task on 38 real test files: "review these E2E tests for tests that pass even when the feature is broken; list file:line findings". Four setups ran, one run per file: no skill, two public Playwright best-practice skills (Markdown only, used unmodified), and `e2e-reviewer` 3.10.1. The files hold 31 lines with confirmed false greens and 34 correct lines used as guards, drawn by file from holdouts 8 and 9 (Playwright: 19 and 19 in 20 files; Cypress: 12 and 15 in 18 files). A finding counted when it named the file and a line within 2 of the labeled one. All 152 cells were valid: each skill arm read its `SKILL.md` in every cell, and `e2e-reviewer` ran its scanner in 28 of 38.

| Setup | False greens found | Correct lines flagged | Findings per file | Cost per file |
| --- | ---: | ---: | ---: | ---: |
| No skill | 29/31 | 7/34 | 6.4 | $0.05 |
| Best-practice skill 1 | 31/31 | 8/34 | 6.2 | $0.12 |
| Best-practice skill 2 | 31/31 | 10/34 | 8.5 | $0.10 |
| `e2e-reviewer` | 30/31 | 3/34 | 4.9 | $0.23 |

**Result.** `e2e-reviewer` flagged the fewest correct lines, 3 of 34 against 7 to 10, while finding 30 of 31 false greens. Every setup, including no skill, found nearly all false greens, with no detectable difference in recall (exact McNemar, all p = 1.0). On correct lines, only the difference against the second best-practice skill was significant (p = 0.016), and against the others it was not (p = 0.22 and 0.062). On Playwright files alone, all four setups found 19 of 19.

**Limits.** Recall is at the ceiling (94 to 100% in every setup), so this set cannot rank recall; harder or whole-suite cases are needed. `e2e-reviewer` also reported fewer findings overall, which may explain part of its lower flag rate on correct lines, and findings outside the labeled lines were not adjudicated. This project built holdouts 8 and 9 and has measured `e2e-reviewer` on them before, so the set is not neutral. One model, one run per file, single files without their imports or page objects (the scanner often reported INCOMPLETE). Do not read this as `e2e-reviewer` finding more than a best-practice skill: it did not.
