# Frequently asked questions

## How is this different from eslint-plugin-playwright and eslint-plugin-cypress?

Use both. The ESLint plugins catch common test-code mistakes on every commit; this project contributed the `no-unnecessary-assertions` rule to both. On the two holdouts, ESLint with the Playwright, Cypress and Jest plugins flagged 70 of 128 false greens that pass silently; the scanner plus the tuned front-door ESLint configuration found 113 of 128, and 100 of 128 survived verification. A linter cannot tell whether a test named "shows a duplicate-name error" ever checks the error; the reviewer can ([ESLint as the front door](eslint-front-door.md)).

The contributed Playwright rule catches assertions that only check that a Locator object exists ([#470](https://github.com/mskelton/eslint-plugin-playwright/pull/470)). The Cypress rule with the same name flags an outer assertion on a queued chain, which is unclear but still fails when the element is missing ([#400](https://github.com/cypress-io/eslint-plugin-cypress/pull/400)). The scanner runs your project's ESLint only when you allow it.

## How is this different from Playwright best-practice skills?

They help an agent write tests; `e2e-skills` audits the tests you already have, with a scanner that also runs in CI. Use both. The detailed comparison with named skills, ESLint and Playwright's official agents, with its measured figures, is on one page: [which skills help with Playwright and Cypress E2E testing](claude-code-codex-skills-for-playwright-cypress.md).

## Are AI-written tests worse?

We found no evidence of it: AI-marked commits introduced 30% of the false greens we found and made 29% of the test commits in the same repositories ([method](benchmarks/false-green-evidence-20261127.md#3-ai-marked-and-other-commits)).

## How accurate is it, and what does a review cost?

**The review skill.** Version 3.13.0 found no more gaps than the same agent without it: 71.7% of 20 planted gaps against 73.3%, at $0.69 against $0.56 per review of eight specs with Claude Sonnet. The sample cannot show differences smaller than about 15 points ([method and limits](benchmarks/reviewer-value-20270101.md)). An earlier check of version 3.12.0 on 20 repositories with two Codex models also found equal detection, 34 of 40 each, but the skill put the known gap in its top three 28 times against 12 ([method and limits](benchmarks/reviewer-short-skill-20261224.md)). We have since cut the skill to one short page.

**The short version.** On the same 20 gaps, we saw no large drop after the cut. The short skill found 80.0% and the longer one 71.7%; 3.3% of findings were false alarms for both; a review cost $0.65 against $0.66. This does not show that the short version is better. The check covers 20 gaps, three apps, one model and reviews with a supplied scanner report, and results on these same gaps had already informed the cut. By the independent auditor's reading of borderline findings the difference is +3.3 points, with a 95% interval of 0 to +6.7. We did not run the short version against an agent without a skill ([details](benchmarks/reviewer-value-20270101.md#the-short-version)).

**An older, fuller setup (3.10.0).** The scanner plus the [front-door ESLint configuration](eslint-front-door.md), with Claude Opus judging every candidate, caught 145 of 179 held-out false greens and also flagged 57 of 314 lines labelled correct ([holdout figures](benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). You add that ESLint configuration yourself, and these figures do not describe the scanner or the skill alone.

**Cost.** One Claude Sonnet run with 3.10.1 read a 100-spec suite for $2.77 in 6.4 minutes.

These results come from a limited set of projects and models. They are not a general accuracy rate, and a review of the source is not proof at runtime. The full record, including failed runs, is in [benchmark status](../benchmarks/STATUS.md).

## Does it work on large test suites?

Review one directory at a time. The reviewer reads each spec in full and lists any it could not finish. The [3.12.0 study](benchmarks/reviewer-short-skill-20261224.md) covered folders of up to eight specs. See [costs and limits](#how-accurate-is-it-and-what-does-a-review-cost) for an older 100-spec run.

## Does it run my tests or change my code?

- **Review** is read-only by default. The review skill runs nothing but the scanner, and that only when you ask for a scan.
- **[Experimental runtime probes](runtime-probes.md)** are a separate command in the npm package. They need a disposable copy and your approval of the exact commands, and test one fault at a time. We have no comparison with static review.
- **Debugging** runs one local test three times with retries off. The debugger shows the command and asks once unless you already approved or requested it. Mixed results stop the run as FLAKY. It reports suspected app bugs and edits only tests. A [repair](test-authoring-memo.md#failure-handling) must preserve the checks and pass three reruns.
- **Generation** runs only the specs it wrote with your [approved command](../SECURITY.md).

## How do I check whether my Playwright tests actually catch bugs?

Break the behavior a test promises in a disposable copy, run only that test, and see whether it turns red. If it stays green, it is a false green only when the test passed before the break and you can show it ran the changed code; otherwise the result is undecided. Scan first for tests that can never fail, then ask `e2e-reviewer` to review intent, and prove the important tests by breaking one behavior at a time ([method](do-my-e2e-tests-catch-bugs.md)).

## How do I do mutation testing for Playwright or Cypress E2E tests?

Use a few deliberate, targeted breaks instead of a full mutation run: StrykerJS has no Playwright or Cypress runner plugin, and its generic `command` runner runs the whole test command for every mutant, which is slow for browser suites. The npm package has an experimental [probe runner](runtime-probes.md) that injects one targeted application fault after you approve it; it does not run automated mutation campaigns or compute a mutation score ([how to do it](do-my-e2e-tests-catch-bugs.md#is-this-mutation-testing)).

## How do I debug a flaky test with an AI coding agent?

Rerun only that test several times with retries off, name the cause before changing anything, and forbid longer timeouts, retries, skips and loosened assertions. `e2e-debugger` does this and reports FLAKY with a proposed fix instead of hiding the flake ([method and limits](debug-flaky-e2e-tests-with-ai-agent.md)).

## Is there a linter for tests that always pass?

For Playwright, yes: `eslint-plugin-playwright` (`missing-playwright-await`, `no-unnecessary-assertions`, `no-conditional-expect`, `expect-expect`). For Cypress, `eslint-plugin-cypress` targets command-chain misuse, and alone it caught none of the 10 confirmed Cypress false greens in our baseline; `eslint-plugin-mocha` and `eslint-plugin-chai-expect` cover part of the gap. The `e2e-skills` scanner adds the shapes these plugins miss ([what each one catches](eslint-front-door.md#is-there-a-linter-for-playwright-or-cypress-tests-that-always-pass)).

## Which agents and platforms are supported?

The skills CLI installs into 50+ agents; tested on Claude Code and Codex. macOS and Linux (Windows through WSL). Playwright and Cypress only ([installation](installation.md), [framework scope](framework-scope.md)).
