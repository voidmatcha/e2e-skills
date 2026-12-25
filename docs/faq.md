# Frequently asked questions

More answers about `e2e-skills`, moved here from the [README](../README.md#frequently-asked-questions) to keep it short. Each answer starts with its first sentence; the rest is detail and evidence.

## How is this different from eslint-plugin-playwright and eslint-plugin-cypress?

Use both. The ESLint plugins catch common test-code mistakes on every commit; this project contributed the `no-unnecessary-assertions` rule to both. On the two holdouts, ESLint with the Playwright, Cypress and Jest plugins flagged 70 of 128 false greens that pass silently; the scanner plus the tuned front-door ESLint configuration found 113 of 128, and 100 of 128 survived verification. A linter cannot tell whether a test named "shows a duplicate-name error" ever checks the error; the reviewer can ([ESLint as the front door](eslint-front-door.md)).

### The contributed rules and how the two detectors split the work

`eslint-plugin-playwright` and `eslint-plugin-cypress` catch common test-code mistakes. The `e2e-skills` scanner also uses these plugins as an optional checking layer.

This project also contributed the `no-unnecessary-assertions` rule to `eslint-plugin-playwright` ([mskelton/eslint-plugin-playwright#470](https://github.com/mskelton/eslint-plugin-playwright/pull/470), merged). It catches assertions that check only whether a Locator object exists, rather than application state. It also contributed a Cypress rule with the same name, released in `eslint-plugin-cypress` 7.2.0 ([cypress-io/eslint-plugin-cypress#400](https://github.com/cypress-io/eslint-plugin-cypress/pull/400), merged). It flags an outer Chai assertion on a queued Cypress chain, such as `expect(cy.get('.badge')).to.exist`. This is an assertion-clarity rule: the queued command still fails when the element is missing, so the test does not always pass.

Plugin execution requires your explicit permission; the bundled checks run without it. On top of the plugin rules, `e2e-skills` provides its own code checks to complement the plugin rules, and review of test intent and surrounding code for problems that require context.

A linter can catch a direct Locator truthiness assertion or missing `await`. It cannot decide whether a test named "shows a duplicate-name error" ever checks the error, whether a protected-route test forgot authentication, or whether an optimistic UI assertion proves the backend request happened. Use the plugins for continuous linting and `e2e-reviewer` for test trustworthiness.

The two work as one pipeline: **detect** with ESLint on every commit plus `e2e-skills scan` (bundled as `scan.sh` in the reviewer skill) for the shapes lint misses (swallowed Cypress fail handlers, value-returning `.catch` fallbacks, assertions hidden in page objects), then **judge** each candidate with `e2e-reviewer`. Proving a confirmed finding by flipping its assertion is optional and experimental, and a routine review does not run it. [ESLint as the front door](eslint-front-door.md) has the recommended config and the measured split between the two detectors ([detection figures](benchmarks/false-green-evidence-20261127.md#5-detection-eslint-and-the-scanner)).

## How is this different from Playwright best-practice skills?

They help an agent write tests; `e2e-skills` audits the tests you already have, with a scanner that also runs in CI. Use both. The detailed comparison with named skills, ESLint and Playwright's official agents, with its measured figures, is on one page: [which skills help with Playwright and Cypress E2E testing](claude-code-codex-skills-for-playwright-cypress.md).

## Are AI-written tests worse?

We found no evidence of it: AI-marked commits introduced 30% of the false greens we found and made 29% of the test commits in the same repositories ([method](benchmarks/false-green-evidence-20261127.md#3-ai-marked-and-other-commits)).

## How accurate is it, and what does a review cost?

145 of 179 held-out false greens were caught, and 57 of 314 lines labelled correct were also flagged (measured on 3.10.0; [holdout figures](benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). Those figures use the scanner plus the front-door ESLint configuration, with Claude Opus judging each candidate. With 3.10.0, a Claude Sonnet run on a 26-spec suite took 4 to 5 minutes and about $1.3 to $1.6, but on that suite and a 100-spec suite the reviewer read only part of the specs in full and reported it as `sampled`. 3.10.1 adds a pass meant to read every in-scope spec whole: in one Sonnet run each, it read 100 of 100 specs ($2.77, 6.4 minutes) and 24 of 26 ($1.06), and that small-suite report overstated its coverage as 26 of 26 ([end-to-end check](benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). 3.11.0 and 3.12.0 change what a review reads and reports; these cost and coverage figures were not re-measured on them.

From 3.12.0 the review skill is short. On 20 repositories with two Codex models it found as many known gaps as the same agent without it (34 of 40 each), used 0.87 to 1.16 times the output tokens, and put the gap in its top three in 28 of 40 reviews against 12. It does not find more; it shows the harmful ones first ([method and limits](benchmarks/reviewer-short-skill-20261224.md)).

### Evidence and limits

Those detection numbers need two detectors, the bundled scanner and the tuned [front-door ESLint configuration](eslint-front-door.md), which you add to your project yourself (the README install commands do not), then Claude Opus verification of each candidate. Counting only false greens that pass silently at runtime, 100 of 128 were caught. On the second set, the scanner alone detected 91 of 124 false greens before verification; with that ESLint configuration, 111. They were re-measured on 3.10.0: detection is unchanged from 3.9.0, and the judge result (3.9.0: 148 of 179) differs only by run-to-run noise.

**Review needs and cost:** A review reads the test and its surrounding code and verifies each finding with the strongest available model; batch reviews can use a cheaper first pass if every non-confirmation is rechecked. Model use has a cost.

**When they were written.** 4 in 5 of the critical false greens we found were written in the past year, but so were 74% of all E2E commits in those repositories, so this shows when tests were written, not a trend. In popular, human-maintained projects about 6 in 10 arrive in the same commit that creates the test file (84% across all repositories).

**Flags on correct lines.** Across both holdouts, the pipeline also confirmed 57 of 314 lines we had labeled correct. On the first holdout, an earlier run flagged 20 of 97, and two model reviews (no human) found a real issue behind each of those 20: 19 lower-severity problems and one critical bug our labels had missed. The second holdout's flagged correct lines were not checked this way.

**Verification can be cheaper.** In one benchmark of 174 findings, a cheaper first-pass judge cut Claude spend by about 40% with the same or better results (about 65% when the first pass runs on another vendor's model, not counted in that figure).

An earlier static audit also found 27 such tests in 10 open-source projects ([method, 3.11.0 archive](https://github.com/voidmatcha/e2e-skills/blob/v3.11.0/docs/benchmarks/oss-false-green-audit-20261126.md)). The projects in the sweep are not named because the cases have not been reported upstream yet. To test one of your own suites at runtime, [replay one real past bug](replay-past-bug.md).

Earlier prevalence sweep (2026-11-06; a different sample and definition from the 1 in 20 above, which counts only critical false greens in popular, human-maintained projects): Claude source review found at least one confirmed finding in 34/200 repositories (17.0%, 95% CI 12.4–22.8%); independent Claude/Codex agreement confirmed the same location in 32/200. The figures include a [timeout re-audit correction](../CHANGELOG.md#swallowed-wait-re-audit); the linked HF snapshot retains the original figures. [Scope and method](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks/blob/770f2de79848c65b80116219ce2d03747a3ae370/raw/oss-prevalence-and-reviewer-20261106/oss-cases/summary.md) · [Results](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks/blob/770f2de79848c65b80116219ce2d03747a3ae370/raw/oss-prevalence-and-reviewer-20261106/oss-cases/CODEX-EXPANDED-REPORT.md)

Memo and healer: in a prepared 16-regression study, app-code edits fell from 10/16 with a 136-word memo to 0/16 with memo v5, separately on Claude and Codex. The measured setup requires the memo in the project instruction file. [Setup and limits](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks/blob/5ba1d3e97f9dd810cf03ebc3b01dca54b12b4c6f/raw/evidence-20261106b/healer-memo-v5/tab2-results/memov5-heal-20261106.md) Development data, not held-out. See also a [separate development replication of the failure-handling note](test-authoring-memo.md#failure-handling).

Review cost: roughly $1–2 per repository in the recorded Claude `claude-sonnet-5-5`, high-effort runs of the 2026-11-06 skill (expanded set: $0.58–1.96). The detection figures at the top come from a different setup, Claude Opus judging each candidate separately, so this cost does not apply to them. [Cost table](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks/blob/770f2de79848c65b80116219ce2d03747a3ae370/raw/oss-prevalence-and-reviewer-20261106/reviewer-cost-table.md)

These are scoped observations, not general accuracy or causal claims: source judgments are not runtime proof, the sample is not random, and review results depend on model and project. [Data and limits](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks/tree/770f2de79848c65b80116219ce2d03747a3ae370/raw/oss-prevalence-and-reviewer-20261106)

The [3.0.0 validation record](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks/blob/2992d57564bb5b0d7eae0650a64f392481211d41/snapshots/git-93afd3b105b869b15589634c88676230c7d92254/benchmarks/release-readiness-v1/README.md) covers installation, scanner behavior, safety rules, and selected Playwright/Cypress runs, with retained evidence and result scope. Reviewer development results differ by model and do not establish scanner benefit or accuracy on unseen projects. See [benchmark status](../benchmarks/STATUS.md) for the model-specific results and limits. The entire frozen historical benchmark snapshot, including protocols, inputs, summaries and raw run artifacts, is pinned in [the evidence manifest](../benchmarks/external-evidence.json) and available from the [Hugging Face dataset](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks).

## Does it work on large test suites?

Review one directory at a time. The reviewer is told to read every spec in scope whole, so cost grows with the suite. The 3.12.0 skill was measured only on folders of up to 8 spec files, where it used 0.87 to 1.16 times the output tokens of the same agent without it ([method and limits](benchmarks/reviewer-short-skill-20261224.md)); large suites were not measured. For scale, the longer 3.10.1 skill read a 100-spec suite for $2.77 in one Sonnet run. The report lists any spec the reviewer did not read whole.

## Does it run my tests or change my code?

The reviewer is read-only by default. The debugger shows the exact test command and asks once before running it, and changes only test files. The generator runs only the specs it wrote, with your approved command. Runtime proofs (mutating an assertion, injecting an app fault) run only when you ask ([security and trust boundaries](../SECURITY.md)).

### Failure debugging and experimental runtime proof

**Failure debugging.** Ask in plain language ("This test is failing, fix it.") to use [`e2e-debugger`](../skills/e2e-debugger/SKILL.md). It shows the exact test command and asks once before running anything, unless your request already asked it to run the test. It then reruns the selected test three times with retries off (Playwright `--repeat-each=3 --retries=0 --workers=1`, judging each copy by its first attempt when the spec configures its own retries; Cypress three runs with `--config retries=0`) and reports FLAKY on mixed results, without editing anything. It reports suspected app regressions without changing product code and repairs only proven test defects without weakening assertions. A changed spec must pass its scanner check and three reruns; a scanner that cannot start because Node.js is unavailable does not block the repair, and the report says it was not run. See the [failure-handling memo](test-authoring-memo.md#failure-handling) for the rules and evidence; use `e2e-reviewer` for a test made green by weakening it.

**Experimental runtime proof (opt in).** `e2e-reviewer` starts with static review. It never offers or runs runtime proof unless you explicitly ask. For example, ask whether a selected green test catches a broken save operation. The experimental workflow can prepare an assertion-inversion check (V2) or a targeted application fault (V3) in disposable copies; multiple probes are offered as a batch only after an explicit request. Running target code requires a trusted checkout and approval of the exact commands. A result applies only to the selected test and fault, not the whole suite. A V3 survival needs proof that the selected test ran the changed code; otherwise the verdict is `CANNOT_VERIFY`. There are two real-app runs so far; benefit over static review is unproven. See the [runtime procedure](../skills/e2e-reviewer/references/runtime-probes.md) and [release notes](../CHANGELOG.md#experimental-reviewer-runtime-proof).

**Not a test runner.** This bundle reviews test quality, generates Playwright coverage and fixes a failing test with your approved test command; it does not replace Playwright or Cypress test execution.

## How do I check whether my Playwright tests actually catch bugs?

Break the behavior a test promises in a disposable copy, run only that test, and see whether it turns red. If it stays green, it is a false green only when the test passed before the break and you can show it ran the changed code; otherwise the result is undecided. Scan first for tests that can never fail, then ask `e2e-reviewer` to review intent, and prove the important tests by breaking one behavior at a time ([method](do-my-e2e-tests-catch-bugs.md), [replay a real past bug](replay-past-bug.md)).

## How do I do mutation testing for Playwright or Cypress E2E tests?

Use a few deliberate, targeted breaks instead of a full mutation run: StrykerJS has no Playwright or Cypress runner plugin, and its generic `command` runner runs the whole test command for every mutant, which is slow for browser suites. `e2e-reviewer` can inject one targeted application fault on request as an experimental runtime proof; it does not run automated mutation campaigns or compute a mutation score ([targeted mutation for E2E](mutation-testing-playwright-e2e.md)).

## How do I debug a flaky test with an AI coding agent?

Rerun only that test several times with retries off, name the cause before changing anything, and forbid longer timeouts, retries, skips and loosened assertions. `e2e-debugger` does this and reports FLAKY with a proposed fix instead of hiding the flake ([method and limits](debug-flaky-e2e-tests-with-ai-agent.md)).

## Is there a linter for tests that always pass?

For Playwright, yes: `eslint-plugin-playwright` (`missing-playwright-await`, `no-unnecessary-assertions`, `no-conditional-expect`, `expect-expect`). For Cypress, `eslint-plugin-cypress` targets command-chain misuse, and alone it caught none of the 10 confirmed Cypress false greens in our baseline; `eslint-plugin-mocha` and `eslint-plugin-chai-expect` cover part of the gap. The `e2e-skills` scanner adds the shapes these plugins miss ([what each one catches](eslint-front-door.md#is-there-a-linter-for-playwright-or-cypress-tests-that-always-pass)).

## Which agents and platforms are supported?

The skills CLI installs into 50+ agents; tested on Claude Code and Codex. macOS and Linux (Windows through WSL). Playwright and Cypress only ([installation](installation.md), [framework scope](framework-scope.md)).
