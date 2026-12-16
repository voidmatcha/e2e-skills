# How do I debug a flaky Playwright or Cypress test with an AI coding agent?

First make the agent prove the test is flaky: rerun only that test several times with retries off, and treat mixed results as a flake, not as a bug to patch. Then have it name the cause (the app, the test, the environment or a race) before it changes anything, and forbid the usual shortcuts: longer timeouts, added retries, `force: true`, skipped tests and loosened assertions. Those make the test green without fixing it, and some make it a test that can never fail. The [`e2e-debugger`](../skills/e2e-debugger/SKILL.md) skill packages these rules for Claude Code, Codex and other agents.

## The method

1. **Reproduce in isolation, with retries off.**

   ```bash
   # Playwright: one test, several attempts, no retries
   npx playwright test tests/e2e/cart.spec.ts:27 --repeat-each=10 --retries=0

   # Cypress: no repeat flag; run the spec in a loop with retries off
   for i in 1 2 3 4 5; do npx cypress run --spec cypress/e2e/cart.cy.ts --config retries=0; done
   ```

   All failures: it is not flaky, it is broken; find out whether the app or the test is wrong. All passes: the flake did not reproduce; do not "fix" it blind. Mixed: it is flaky.
2. **Collect evidence from a failing attempt.** Playwright: run with `--trace on` and open the trace with `npx playwright show-trace`. Cypress: screenshots and video from `cypress run`. Note the failing assertion, what the page showed, and which network requests were still in flight.
3. **Name the race.** Typical causes: an assertion on a one-shot value instead of a web-first assertion, a missing `await`, a click before the element is ready, test data shared between parallel workers, an unscoped locator that matches a second element, or a fixed sleep that is sometimes too short.
4. **Fix the cause, not the symptom.**

   ```diff
   - await page.getByRole('button', { name: 'Add to cart' }).click();
   - await page.waitForTimeout(1000);
   - expect(await page.locator('.cart-count').textContent()).toBe('1');
   + await page.getByRole('button', { name: 'Add to cart' }).click();
   + await expect(page.getByTestId('cart-count')).toHaveText('1');
   ```

   The original read the count once after a fixed delay, so it failed whenever the update took longer than a second. The web-first assertion retries until the text matches or the timeout ends.
5. **Prove the fix** with the same repeated command: every attempt must pass, and the assertion must still fail when the behavior is broken.

## What not to let the agent do

- Raise timeouts, add `retries`, `test.slow()` or sleeps to hide the flake.
- Add `force: true`, `.skip`, `.fixme` or `test.fail`, or update snapshots to match a wrong screen.
- Loosen or delete an assertion so it can pass both ways.
- Change product code to make the test pass when the app may be wrong.

These are the same shortcuts that turn a flaky test into a [false green](false-green-casebook.md).

## What e2e-debugger does

Ask in plain language, for example `This test is flaky, find out why.` or `This test is failing, fix it.` The skill:

- shows the exact narrowed test command and asks once before the first run, unless your request already approved it;
- reruns the one test three times with retries off (Playwright `--repeat-each=3 --retries=0`, Cypress three runs with `--config retries=0`);
- on mixed results, reports **FLAKY** with the suspected race and a proposed fix for you to approve, and changes nothing;
- on three failures, classifies the cause as APP-REGRESSION (reported, product code untouched), ENV, UNCLEAR, or a test defect it repairs in test files only, without weakening any assertion; a repaired spec must not gain new P0 scanner findings and must pass three more reruns.

To find flaky patterns across a suite before they fail in CI, ask [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) to review the folder. It flags hard-coded sleeps (`#9`), flaky locators and order-dependent tests (`#10`), missing `await` on assertions and actions (`#15`, `#16`) and module-level state shared across workers (`#19`) ([catalog](e2e-test-smells.md)).

## Install

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.10.4 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.10.4 --skill '*' -g -a codex         # Codex
```

Start a new session after installing. Other agents and the plugin route are in the [installation guide](installation.md). The optional [test-authoring memo](test-authoring-memo.md#failure-handling) puts the same failure-handling rules in your project's `AGENTS.md` or `CLAUDE.md` for every agent session.

## Limits

- Three reruns catch a frequent flake, not a rare one. If `e2e-debugger` reports UNCLEAR because all three passed, rerun with a larger `--repeat-each` yourself.
- `e2e-debugger` does not apply a fix for a flaky test; it proposes one and stops, because a timing fix needs your judgment.
- It runs only against loopback targets (`localhost`), installs nothing, and refuses remote, shared or production environments.
- Playwright and Cypress only.
