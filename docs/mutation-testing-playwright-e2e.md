# How do I do mutation testing for Playwright end-to-end tests?

For E2E suites, mutate deliberately, not exhaustively: pick one behavior a test promises, break it in the product code, and confirm the test goes red. That is the core idea of mutation testing (a test suite is only as good as the changes it detects), applied to a handful of hand-picked changes instead of thousands of generated ones. Full automated mutation runs, such as StrykerJS, need one test run per mutant, which is expensive when each browser run takes minutes.

## Mutation testing in one paragraph

A mutation testing tool such as [StrykerJS](https://stryker-mutator.io/) makes many small changes ("mutants") to your source code, for example flipping `>` to `>=` or replacing a function body, and runs your tests against each one. A mutant that makes a test fail is "killed"; one that leaves every test green "survived", which usually points at behavior no test checks, though some survivors are equivalent mutants that do not change behavior at all. StrykerJS computes the mutation score as detected mutants (killed plus timed out) divided by valid mutants (detected plus undetected, leaving out compile and runtime errors) ([mutant states and metrics](https://stryker-mutator.io/docs/mutation-testing-elements/mutant-states-and-metrics/)).

## Why full mutation runs are hard for E2E suites

- **Cost multiplies.** Each mutant needs a test run. At one minute per E2E run, 1,000 mutants take about 17 hours if run one after another.
- **No Playwright or Cypress runner plugin.** StrykerJS ships runner plugins for Jest, Vitest, Mocha, Jasmine, Karma, Tap and Cucumber. Anything else uses its generic `command` runner, which runs your command for every mutant and decides pass or fail from the exit code. The StrykerJS docs say the `command` runner cannot do coverage analysis, so it runs all tests for every mutant; the plugin runners can limit each mutant to the tests that cover it ([configuration: testRunner and coverageAnalysis](https://stryker-mutator.io/docs/stryker-js/configuration/)).
- **The app runs elsewhere.** An E2E test drives a running server, often a built bundle. Getting each mutant into that server, and restarting it between mutants, is extra setup the unit-test flow does not need.
- **Many mutants miss the point.** Generated mutants can change code no end-to-end flow is meant to guard, or break the app so badly that every test fails for an unrelated reason.

For unit and component tests, a full mutation run is still worth considering. For E2E, a few deliberate breaks of the behaviors that matter are a practical start; they answer a narrower question than a mutation score.

## Targeted mutation for one E2E test

1. **Choose a test and the outcome it promises**, from its title, the requirement or the acceptance criteria: "deleting a project removes it from the list and the database".
2. **Make one meaningful break in product code** in a disposable branch or worktree: skip the delete query, return success without deleting, or drop the request.
3. **Confirm the break outside the test**: the row is still in the database, or the server log shows no delete request. This separates "the test missed the bug" from "my change never reached the app". Run the test once on the unbroken code first, too: a test that already fails proves nothing about the break.
4. **Run only that test with retries off**, for example `npx playwright test tests/e2e/projects.spec.ts:40 --project=chromium --retries=0`, after checking with `--list` that it selects exactly one test. Cypress `--spec` selects a whole file; see [rerun exactly one test](debug-flaky-e2e-tests-with-ai-agent.md#step-1-rerun-exactly-one-test).
5. **Record killed or survived.** Killed means the assertion tied to the outcome failed (not a build error or unrelated timeout). Survived counts as a false green only when the test passed on the unbroken code, the break was confirmed outside the test, and you can show that the test actually ran the changed code (a log line or breakpoint in the changed branch during that test). A pass without that proof is undecided: the test may never have reached the code you broke. After restoring, rerun the test once to confirm it passes again.
6. **Restore the product code**, and fix a surviving test by strengthening its assertion:

```diff
+ // Prove the project exists before deleting it, so the later 404 means something.
+ expect((await request.get(`/api/projects/${projectId}`)).status()).toBe(200);
  await page.getByRole('button', { name: 'Delete project' }).click();
- await expect(page.getByRole('dialog')).toBeHidden();
+ const dialog = page.getByRole('dialog', { name: 'Delete project' });
+ await expect(dialog).toBeVisible();
+ await dialog.getByRole('button', { name: 'Delete' }).click();
+ await expect(dialog).toBeHidden();
+ await expect(page.getByRole('row', { name: projectName })).toHaveCount(0);
+ expect((await request.get(`/api/projects/${projectId}`)).status()).toBe(404);
```

The original only checked that no dialog was visible, which is also true when the dialog never opened and nothing was deleted. The 404 counts only because the same request returned 200 before the delete, with the same credentials.

A second, cheaper check is **assertion mutation**: invert one load-bearing assertion in a copy of the test and confirm it fails. That measures sensitivity to inverting the assertion, which is weaker than it sounds: even an assertion that can never fail in its original form (a Locator checked for truthiness) usually fails when inverted. It does not show that the original assertion can fail, or that the test detects a product bug. For Playwright, the MIT-licensed [`playwright-mutation-gate`](https://github.com/VladyslavDmitriiev/playwright-mutation-gate) CLI automates this check in CI for the one assertion you mark as primary in each test; see [the skill and tool comparison](claude-code-codex-skills-for-playwright-cypress.md) for how it relates to `e2e-skills`.

## A worked example you can run

The [optimistic Like demo](../examples/optimistic-like-demo/README.md) in this repository is a small targeted-mutation setup: a React app, four Playwright tests, and scripts that each apply one fault to `src/LikeButton.jsx` and restore it. Its README states these results:

| State | UI-only test | `like-sends-post` | Success-path response test | Rollback test |
| --- | --- | --- | --- | --- |
| Normal | Passes | Passes | Passes | Passes |
| Fault 1: `./break-post.sh` removes the POST | **Survives** (passes) | Killed: its bounded `waitForRequest` fails after 3 seconds | Test timeout: not a catch | Test timeout: not a catch |
| Fault 2: `./break.sh` removes the rollback | Survives | Survives | Survives | Killed at `aria-pressed` |
| Restored: `./restore.sh` | Source is back to normal; rerun to confirm | | | |

A test timeout is not counted as a kill: the test failed because a wait without its own limit ran out the clock, not on an assertion tied to the promise. The two response tests wait for the response without a timeout; giving the wait one shorter than the test timeout, as `like-sends-post` does, turns that into a failure at the wait. Fault 2 surviving three tests is expected: they check the success path, and only the rollback test promises a rollback.

## What e2e-skills does for it

- [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) finds tests likely to survive a break (assertions that can never fail, checks behind an `if`, optimistic UI checked only on screen) by static review, so you know where to aim.
- On explicit request, its experimental runtime proof runs one targeted probe in a disposable copy ([runtime procedure](../skills/e2e-reviewer/references/runtime-probes.md)). It runs project code only after you trust the checkout and approve the exact commands.
  - **V2, assertion-inversion sensitivity:** inverts one load-bearing assertion. `ASSERTION_SENSITIVE` means the inverted assertion failed where expected; it does not show that the original assertion can fail, and it says nothing about catching a product bug.
  - **V3, targeted application fault:** changes one sourced app behavior in a disposable copy and checks it with a separate observer in normal, fault and restored phases; extra runs may follow those three phases. `DETECTED` means the unchanged test failed on the assertion tied to the promise. `SURVIVED` needs a healthy normal phase, the observer seeing the behavior broken, proof that the selected test ran the changed code, and a restored phase that passes again; when the run cannot show that the test reached the changed code, the verdict is `CANNOT_VERIFY`, not `SURVIVED`.
  - Without your approval of the exact commands, nothing runs and the probe stays recommended, not executed. Missing setup or evidence that does not decide the question, including a test timeout instead of a failed assertion, ends in `CANNOT_VERIFY` (or `ERROR`) with the reason, never a guessed result.
- [Replay one real past bug](replay-past-bug.md) is the same idea with a bug your project already had.

```text
Prove that my "delete project" Playwright test catches a delete that never reaches the database.
```

Install with `npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.10.6 --skill '*' -g -a claude-code` (or `-a codex`); see the [installation guide](installation.md) for other agents.

## Limits

- Targeted mutation gives no mutation score. A few killed breaks say nothing about behavior you did not break.
- The choice of break decides the answer. A trivial or unreachable change proves nothing; a break that crashes the whole app is caught by every test.
- `e2e-reviewer`'s runtime proof is experimental, one test and one fault per probe, and its benefit over static review is unproven.
- StrykerJS details here come from its public documentation; check them against the version you use.
