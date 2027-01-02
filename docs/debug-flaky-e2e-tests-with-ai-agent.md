# How do I debug a flaky Playwright or Cypress test with an AI coding agent?

First make the agent observe the flake: rerun exactly one test several times with retries off, and treat mixed results as a flake, not as a bug to patch. Then have it name the cause (the app, the test, the environment or a race) before it changes anything, and forbid the usual shortcuts: longer timeouts, added retries, `force: true`, skipped tests and loosened assertions. Those make the test green without fixing it, and some make it a test that can never fail. The [`e2e-debugger`](../skills/e2e-debugger/SKILL.md) skill packages these rules for Claude Code, Codex and other agents.

## The method

### Step 1: rerun exactly one test

Rerunning a whole file or every browser project mixes in other tests' failures and browser differences, which look like flakiness but are not.

**Playwright.** Select the test by `file:line` (or `-g` with its full title) and one project, check the selection with `--list`, then repeat it:

```bash
npx playwright test tests/e2e/cart.spec.ts:27 --project=chromium --list
npx playwright test tests/e2e/cart.spec.ts:27 --project=chromium --repeat-each=10 --retries=0 --workers=1
```

`--list` must show exactly one test. A line number that points at a `describe` selects every test in it, and a loop or parameterized test declared on that line selects each test it generates. `--workers=1` runs the repeats one after another: by default they can run in parallel workers and collide on shared data such as the same user or database row, which looks like flakiness but is a different problem. `--retries=0` overrides the config, but not `test.describe.configure({ retries: N })` inside the spec, which takes precedence in Playwright 1.62; check the spec for it, and read each attempt's result rather than the final status.

**Cypress.** `--spec` selects a whole file, not a test. If the spec has only one test, or the project already has a title filter (such as `@cypress/grep`) that you have checked selects exactly the full test title, use that. Otherwise run the file and judge only the named test's result in each run, not the spec's exit code. Do not add `.only` to the spec to get isolation. Cypress has no repeat flag, so loop it:

```bash
for i in 1 2 3 4 5; do npx cypress run --spec cypress/e2e/cart.cy.ts --config retries=0; done
```

**Read the runs as observations.** Mixed results show the test is flaky. All failures mean it fails reliably under these conditions, so find out whether the app or the test is wrong; a rare flake can still hide behind that. All passes mean the flake did not show up, not that there is none: if a test fails 10% of the time, it passes three runs in a row about 73% of the time (0.9 cubed), and ten runs in a row about 35% of the time.

### Step 2: collect evidence from a failing attempt

- **Playwright:** run with `--trace on` and open the trace with `npx playwright show-trace`.
- **Cypress:** `cypress run` takes a screenshot when a test fails (`screenshotOnRunFailure`, on by default). Video is off by default since Cypress 13; set `video: true` to record. Each `cypress run` clears the screenshots and videos folders first (`trashAssetsBeforeRuns`, on by default), so copy a failing run's artifacts before the next loop iteration.

Note the failing assertion, what the page showed, and which network requests were still in flight.

### Step 3: name the race

Typical causes: an assertion on a one-shot value instead of a web-first assertion, a missing `await`, a click before the element is ready, test data that parallel workers share through the same backend, an unscoped locator that matches a second element, or a fixed sleep that is sometimes too short.

### Step 4: fix the cause, not the symptom

```diff
- await page.getByRole('button', { name: 'Add to cart' }).click();
- await page.waitForTimeout(1000);
- expect(await page.locator('.cart-count').textContent()).toBe('1');
+ await page.getByRole('button', { name: 'Add to cart' }).click();
+ await expect(page.locator('.cart-count')).toHaveText('1');
```

The original read the count once after a fixed delay, so it failed whenever the update took longer than a second. The web-first assertion retries until the text matches or the timeout ends.

### Step 5: check the fix

Rerun the same narrowed command, more times than you needed to see the flake: every attempt must pass. That is evidence, not proof; a passing streak only makes a remaining flake less likely. Also check that the assertion still fails when the behavior is broken ([how](do-my-e2e-tests-catch-bugs.md)).

## What not to let the agent do

- Raise timeouts, add `retries`, `test.slow()` or sleeps to hide the flake.
- Add `force: true`, `.skip`, `.fixme` or `test.fail`, or update snapshots to match a wrong screen.
- Loosen or delete an assertion so it can pass both ways.
- Change product code to make the test pass when the app may be wrong.

These are the same shortcuts that turn a flaky test into a [false green](false-green-casebook.md).

## What e2e-debugger does

Ask in plain language, for example `This test is flaky, find out why.` or `This test is failing, fix it.` The skill:

- narrows the command to the one named test (Playwright `file:line`, checked with `--list`; for Cypress, a verified title filter or a sole test in the spec, otherwise it stops and asks before a wider run);
- shows the exact narrowed command and asks once before the first run, unless your request already approved it;
- reruns the test three times with retries off: Playwright `--repeat-each=3 --retries=0 --workers=1` (one worker, so the copies cannot collide on shared data; when the spec sets `describe.configure({ retries })`, which overrides `--retries=0`, it judges each copy by its first attempt), Cypress three runs with `--config retries=0`;
- on mixed results, reports **FLAKY** with the suspected race and a proposed fix for you to approve, and changes nothing;
- on three passes, reports UNCLEAR (not reproduced) and stops;
- on three failures, classifies the cause as APP-REGRESSION (reported, product code untouched), ENV, UNCLEAR, or a test defect it repairs in test files only, without weakening any assertion; a repaired spec must not gain new P0 scanner findings and must pass three more reruns. If the scanner cannot start because Node.js is unavailable, that scan does not block the repair and the report says it was not run.

To find flaky patterns across a suite before they fail in CI, [scan the folder](scanner-cli.md), then ask your agent to check each candidate. The patterns to look for are hard-coded sleeps (`#9`), flaky locators and order-dependent tests (`#10`), missing `await` on assertions and actions (`#15`, `#16`) and module-level mutable state (`#19`), which persists across tests in one Playwright worker while each parallel worker keeps its own copy ([catalog](e2e-test-smells.md)).

## Install

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a codex         # Codex
```

Start a new session after installing. Other agents and the plugin route are in the [installation guide](installation.md). The optional [test-authoring memo](test-authoring-memo.md#failure-handling) puts the same failure-handling rules in your project's `AGENTS.md` or `CLAUDE.md` for every agent session. For how `e2e-debugger` compares with Playwright's healer agent and other debugging skills, see [which skills help with Playwright and Cypress E2E testing](claude-code-codex-skills-for-playwright-cypress.md).

## Limits

- Three reruns are an observation, not proof: they catch a frequent flake, not a rare one. If `e2e-debugger` reports UNCLEAR because all three passed, rerun with a larger `--repeat-each` yourself.
- `e2e-debugger` does not apply a fix for a flaky test; it proposes one and stops, because a timing fix needs your judgment.
- It runs only against loopback targets (`localhost`), installs nothing, and refuses remote, shared or production environments.
- Playwright and Cypress only.
