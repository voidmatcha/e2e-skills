# Frequently asked questions

More answers about `e2e-skills`, moved here from the [README](../README.md#frequently-asked-questions) to keep it short. Each answer starts with its first sentence; the rest is detail and evidence.

## How is this different from eslint-plugin-playwright and eslint-plugin-cypress?

Use both. The ESLint plugins catch common test-code mistakes on every commit; this project contributed the `no-unnecessary-assertions` rule to both. On the two holdouts, ESLint with the Playwright, Cypress and Jest plugins flagged 70 of 128 false greens that pass silently; the scanner plus the tuned front-door ESLint configuration found 113 of 128, and 100 of 128 survived verification. A linter cannot tell whether a test named "shows a duplicate-name error" ever checks the error; the reviewer can ([ESLint as the front door](eslint-front-door.md)).

The contributed Playwright rule catches assertions that only check that a Locator object exists ([#470](https://github.com/mskelton/eslint-plugin-playwright/pull/470)). The Cypress rule with the same name flags an outer assertion on a queued chain, which is unclear but still fails when the element is missing ([#400](https://github.com/cypress-io/eslint-plugin-cypress/pull/400)). The scanner runs your project's ESLint only when you allow it.

## How is this different from Playwright best-practice skills?

They help an agent write tests; `e2e-skills` audits the tests you already have, with a scanner that also runs in CI. Use both. The detailed comparison with named skills, ESLint and Playwright's official agents, with its measured figures, is on one page: [which skills help with Playwright and Cypress E2E testing](claude-code-codex-skills-for-playwright-cypress.md).

## Are AI-written tests worse?

We found no evidence of it: AI-marked commits introduced 30% of the false greens we found and made 29% of the test commits in the same repositories ([method](benchmarks/false-green-evidence-20261127.md#3-ai-marked-and-other-commits)).

## How accurate is it, and what does a review cost?

**The review skill (3.12.0).** It found the known gap in 34 of 40 reviews (85%) and put it in its top three in 28. The same agent without the skill also found 34 but put only 12 in the top three. The skill used 0.87 to 1.16 times the output tokens. The check covered 20 repositories with two Codex models ([method and limits](benchmarks/reviewer-short-skill-20261224.md)).

**An older, fuller setup (3.10.0).** The scanner plus the [front-door ESLint configuration](eslint-front-door.md), with Claude Opus judging every candidate, caught 145 of 179 held-out false greens and also flagged 57 of 314 lines labelled correct ([holdout figures](benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). You add that ESLint configuration yourself, and these figures do not describe the scanner or the skill alone.

**Cost.** One Claude Sonnet run with 3.10.1 read a 100-spec suite for $2.77 in 6.4 minutes. Cost was not measured on later versions with Claude.

These results come from a limited set of projects and models. They are not a general accuracy rate, and a review of the source is not proof at runtime. The full record, including failed runs, is in [benchmark status](../benchmarks/STATUS.md).

## Does it work on large test suites?

Yes, one directory at a time. The reviewer is told to read every spec in scope whole, so a smaller scope is quicker and cheaper. The 3.12.0 skill was measured only on folders of up to 8 spec files, where it used 0.87 to 1.16 times the output tokens of the same agent without it ([method and limits](benchmarks/reviewer-short-skill-20261224.md)); large suites were not measured. For scale, the longer 3.10.1 skill read a 100-spec suite for $2.77 in one Sonnet run. The report lists any spec the reviewer did not read whole.

## Does it run my tests or change my code?

The reviewer is read-only by default. The debugger shows the exact test command and asks once before running it, and changes only test files. The generator runs only the specs it wrote, with your approved command. Runtime proofs (mutating an assertion, injecting an app fault) run only when you ask ([security and trust boundaries](../SECURITY.md)).

`e2e-debugger` reruns a failing test three times with retries off, reports FLAKY on mixed results, and reports a suspected app bug instead of changing product code. A repair must not weaken the test and must pass three reruns ([failure rules](test-authoring-memo.md#failure-handling)).

A runtime proof runs in a disposable copy after you approve the exact commands. It shows whether one test really catches one fault. This feature is experimental, and we have not measured whether it beats reading the code ([procedure](../skills/e2e-reviewer/references/runtime-probes.md)).

## How do I check whether my Playwright tests actually catch bugs?

Break the behavior a test promises in a disposable copy, run only that test, and see whether it turns red. If it stays green, it is a false green only when the test passed before the break and you can show it ran the changed code; otherwise the result is undecided. Scan first for tests that can never fail, then ask `e2e-reviewer` to review intent, and prove the important tests by breaking one behavior at a time ([method](do-my-e2e-tests-catch-bugs.md)).

## How do I do mutation testing for Playwright or Cypress E2E tests?

Use a few deliberate, targeted breaks instead of a full mutation run: StrykerJS has no Playwright or Cypress runner plugin, and its generic `command` runner runs the whole test command for every mutant, which is slow for browser suites. `e2e-reviewer` can inject one targeted application fault on request as an experimental runtime proof; it does not run automated mutation campaigns or compute a mutation score ([how to do it](do-my-e2e-tests-catch-bugs.md#is-this-mutation-testing)).

## How do I debug a flaky test with an AI coding agent?

Rerun only that test several times with retries off, name the cause before changing anything, and forbid longer timeouts, retries, skips and loosened assertions. `e2e-debugger` does this and reports FLAKY with a proposed fix instead of hiding the flake ([method and limits](debug-flaky-e2e-tests-with-ai-agent.md)).

## Is there a linter for tests that always pass?

For Playwright, yes: `eslint-plugin-playwright` (`missing-playwright-await`, `no-unnecessary-assertions`, `no-conditional-expect`, `expect-expect`). For Cypress, `eslint-plugin-cypress` targets command-chain misuse, and alone it caught none of the 10 confirmed Cypress false greens in our baseline; `eslint-plugin-mocha` and `eslint-plugin-chai-expect` cover part of the gap. The `e2e-skills` scanner adds the shapes these plugins miss ([what each one catches](eslint-front-door.md#is-there-a-linter-for-playwright-or-cypress-tests-that-always-pass)).

## Which agents and platforms are supported?

The skills CLI installs into 50+ agents; tested on Claude Code and Codex. macOS and Linux (Windows through WSL). Playwright and Cypress only ([installation](installation.md), [framework scope](framework-scope.md)).
