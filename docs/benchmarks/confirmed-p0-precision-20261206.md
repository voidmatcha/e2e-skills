# Confirmed P0 findings on real code (2026-12-06)

This page backs the "Run the scanner in GitHub Actions" advice in the README and [GitHub Action](../github-action.md). Question: when the 3.10.0 scanner reports a `[P0][CONFIRMED]` finding in a public project, how often is it wrong? The answer decides whether a blocking `fail-on: p0` gate can be recommended. Repositories are not named, because the cases have not been reported upstream.

**Result: inconclusive.** The pre-registered sample size was not reached, so the docs keep report-only as the recommended first and default step.

## Pre-registered rule

Written before any scan: if the share of confirmed P0 findings that are wrong (FALSE) is at most 5% and its Wilson 95% upper bound is at most 15%, the docs may recommend blocking on new confirmed P0 in changed files as a second step; otherwise they recommend report-only. Target: at least 60 confirmed P0 findings or 300 repositories.

## Sample

- Public GitHub repositories with at least 50 stars, pushed in 2026, not forks, not archived, whose default branch holds a `playwright.config.*` or `cypress.config.*`. Repositories used as holdout sources were excluded. The order was fixed in advance (seeded shuffle).
- Each repository was shallow, sparse-cloned (test directories only). Each E2E folder (Playwright `testDir`, else `e2e/`, `tests/` or `test/` next to the config; Cypress `cypress/` next to the config) was scanned with `e2e-skills scan <dir> --format json --allow-incomplete`.
- The walk stopped at **73 repositories** when a free-disk guard on the shared machine triggered: **14 confirmed P0 findings from 5 repositories**, against the target of 60.

## Labels

Each finding was labelled by reading the code: REAL (the test runs and can pass while the behavior it names is broken), DEMO/SKIPPED (the always-pass shape is real, but in a demo, sample, template or skipped test) or FALSE (not an always-pass). A second, blind pass by Claude Sonnet saw only code excerpts and the pattern title. Disagreements resolve conservatively (any FALSE wins, then DEMO/SKIPPED).

| Pattern | Findings | REAL | DEMO/SKIPPED | FALSE |
| --- | --- | --- | --- | --- |
| `#4a` | 2 | 2 | 0 | 0 |
| `#4f` | 1 | 1 | 0 | 0 |
| `#5a` | 3 | 2 | 1 | 0 |
| `#7` | 6 | 0 | 6 | 0 |
| `#8c` | 2 | 0 | 2 | 0 |
| **All** | **14** | **5** | **9** | **0** |

The two passes agreed on all 14 findings (Cohen's kappa 1.0), so no disagreement needed resolving. Two `#5a` findings point at the same line; counted once, the totals are 13 findings, 4 REAL, 0 FALSE (FALSE upper bound 22.8%).

- FALSE: 0 of 14 (0%, Wilson 95% CI 0 to 21.5%). The upper bound is above the 15% the rule requires, so the rule gives report-only.
- REAL: 5 of 14 (36%, CI 16.3 to 61.2%). Every finding showed the always-pass shape it named, but 9 were in demo, sample or template tests of tool and template repositories, where a blocking gate would add noise rather than catch a regression. Five of those 9 sat under an `example` or `examples` directory and one in a file named `*-samples.js`; the other 3 were in a plugin's own demo suite with no marker in the path. Pointing `path` at real E2E folders and leaving out example, demo, sample and template folders would have removed most of them.
- Effective sample: 5 repositories. Findings cluster (one template repository gave 4, one plugin repository gave 4, one application gave 4), so the per-repository picture is closer to n = 5 than n = 14. Two `#5a` findings in one application point at the same line.

## INCOMPLETE: E2E folder vs repository root

On the first 18 eligible repositories (small enough for a full shallow checkout), the root scan was INCOMPLETE in 16 (89%) and at least one E2E-folder scan was INCOMPLETE in 13 (72%). Unanalysed locations fell from 4,175 to 2,966 (29% fewer). In the main sample, 58 of 73 repositories (79%, CI 68.8 to 87.1%) had at least one INCOMPLETE E2E-folder scan. Scanning the E2E folder helps but does not make analysis complete; with `allow-incomplete`, a green job still leaves code unchecked. The target was 30 repositories; the same disk guard stopped this part at 18.

## Limits

- 14 findings from 5 repositories cannot bound a false-alarm rate tightly. A larger sample is needed before blocking can be recommended by default.
- One labeler is the author of this page; the second is a model, not a human.
- Sparse clones contain test directories only, so helpers elsewhere in the repository were unavailable and some findings may have been missed (not added).
