# How do I do mutation testing for Playwright end-to-end tests?

For E2E suites, mutate deliberately, not exhaustively: pick one behavior a test promises, break it in the product code, and confirm the test goes red. That is the core idea of mutation testing (a test suite is only as good as the changes it detects), applied to a handful of hand-picked changes instead of thousands of generated ones. Full automated mutation runs, such as StrykerJS, are built for fast unit tests and are rarely practical for browser suites that take minutes per run.

## Mutation testing in one paragraph

A mutation testing tool such as [StrykerJS](https://stryker-mutator.io/) makes many small changes ("mutants") to your source code, for example flipping `>` to `>=` or replacing a function body, and runs your tests against each one. A mutant that makes a test fail is "killed"; one that leaves every test green "survived", which points at behavior no test checks. The mutation score is the share of mutants killed.

## Why full mutation runs do not fit E2E suites

- **Cost multiplies.** Each mutant needs a test run. A medium-sized app produces hundreds to thousands of mutants; at even one minute per E2E run, that is days of browser time.
- **No Playwright or Cypress runner plugin.** StrykerJS ships runner plugins for Jest, Vitest, Mocha, Jasmine, Karma, Tap and Cucumber. Anything else uses its generic `command` runner, which runs your command for every mutant and decides pass or fail from the exit code. The StrykerJS docs say this runner cannot do coverage analysis, so it runs all tests for all mutants ([configuration: testRunner and coverageAnalysis](https://stryker-mutator.io/docs/stryker-js/configuration/)).
- **The app runs elsewhere.** An E2E test drives a running server, often a built bundle. Getting each mutant into that server, and restarting it between mutants, is extra setup the unit-test flow does not need.
- **Most mutants are noise for E2E.** Many generated mutants change code no end-to-end flow is meant to guard, or break the app so badly that every test fails for the wrong reason.

For unit and component tests, a full mutation run is still worth considering. For E2E, a few deliberate, well-chosen breaks give most of the signal.

## Targeted mutation for one E2E test

1. **Choose a test and the outcome it promises**, from its title, the requirement or the acceptance criteria: "deleting a project removes it from the list and the database".
2. **Make one meaningful break in product code** in a disposable branch or worktree: skip the delete query, return success without deleting, or drop the request.
3. **Confirm the break outside the test**: the row is still in the database, or the server log shows no delete request. This separates "the test missed the bug" from "my change never reached the app".
4. **Run only that test with retries off**, for example `npx playwright test tests/e2e/projects.spec.ts:40 --retries=0` or `npx cypress run --spec cypress/e2e/projects.cy.ts --config retries=0`.
5. **Record killed or survived.** Killed means the assertion tied to the outcome failed (not a build error or unrelated timeout). Survived means the test is a false green for this break.
6. **Restore the product code**, and fix a surviving test by strengthening its assertion:

```diff
  await page.getByRole('button', { name: 'Delete project' }).click();
- await expect(page.getByRole('dialog')).toBeHidden();
+ await expect(page.getByRole('row', { name: projectName })).toHaveCount(0);
+ const res = await request.get(`/api/projects/${projectId}`);
+ expect(res.status()).toBe(404);
```

The original only proved the confirm dialog closed, which happens whether or not anything was deleted.

A second, cheaper check is **assertion mutation**: invert one load-bearing assertion in a copy of the test and confirm it fails. That shows the assertion can fail at all, but not that the test detects a product bug.

## What e2e-skills does for it

- [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) finds the tests most likely to survive a break (assertions that can never fail, checks behind an `if`, optimistic UI checked only on screen) by static review, so you know where to aim.
- On explicit request, its experimental runtime proof runs one targeted break in a disposable copy: an assertion mutation (V2) or a sourced app fault with an independent observer of the broken behavior (V3), reported as `DETECTED` or `SURVIVED`. It runs project code only after you trust the checkout and approve the exact commands ([runtime procedure](../skills/e2e-reviewer/references/runtime-probes.md)).
- [Replay one real past bug](replay-past-bug.md) is the same idea with a bug your project already had.

```text
Prove that my "delete project" Playwright test catches a delete that never reaches the database.
```

Install with `npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.10.4 --skill '*' -g -a claude-code` (or `-a codex`); see the [installation guide](installation.md) for other agents.

## What we found by doing this

In a December 2026 check of public projects, we broke one guarded behavior in each and confirmed with server or database evidence that the existing E2E test stayed green in 45 cases across 40 open-source projects; 25 of them involved sign-in, permissions, money or security. Two independent reviews accepted the evidence for each case. The projects were found by searching for likely candidates, so this is not a prevalence rate.

## Limits

- Targeted mutation gives no mutation score. A few killed breaks say nothing about behavior you did not break.
- The choice of break decides the answer. A trivial or unreachable change proves nothing; a break that crashes the whole app is caught by every test.
- `e2e-reviewer`'s runtime proof is experimental, one test and one fault per probe, and its benefit over static review is unproven.
- StrykerJS details here come from its public configuration docs; check them against the version you use.
