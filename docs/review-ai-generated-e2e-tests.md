# How to review AI-generated Playwright and Cypress tests

Ask one question of every test: **would it turn red if the behavior in its title broke?** AI-written tests usually compile, read well and pass on the first run, so a green result tells you little. A test that stays green while the feature is broken is a **false green**.

## The five-minute review

1. **Read the title as a promise.** "Logging out ends the session" promises something about the session, not about the page you land on.
2. **Find the line that proves it.** If the only checks are a message, a URL or a visible button, the promise is unproven.
3. **Imagine the server says "success" and does nothing.** If the test would still pass, it needs a check of the real result: read the data again, reload from the server, or try the old session or password.
4. **Look for ways it cannot fail:** an assertion inside an `if`, an empty `catch`, a missing `await`, a check on a Locator object.
5. **Break it once.** For the flows that matter most, break the feature in a disposable copy and run the test. [Step-by-step guide](do-my-e2e-tests-catch-bugs.md#step-2-break-one-behavior-and-run-the-test).

## Example: a logout test that proves nothing about the session

```ts
test('logging out ends the session', async ({ page }) => {
  // ...sign in...
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('status')).toHaveText('You are logged out.');
});
```

This passes even if the server never ends the session, so a copied cookie still opens the account. The stronger test keeps the cookies from before the logout and tries them again:

```ts
const cookies = await page.context().cookies(); // before the logout
// ...log out as above...
await page.context().addCookies(cookies);
const response = await page.goto('/payslip');
expect(response?.status()).toBe(401); // whatever your app answers without a session
```

The [logout demo](../examples/logout-demo/README.md) is a small app with this bug, the weak test and a stronger one that `e2e-reviewer` suggested.

## What to check

| Ask | Warning sign |
| --- | --- |
| Does it check the result, not only the message? | A toast, a redirect or "Saved" is the last check |
| Is the expected value independent? | It was copied from what the app shows today |
| Did a repair weaken the test? | An assertion was removed, loosened, skipped or moved into an `if` |
| Does it hide errors? | An empty `catch`, or a Cypress `uncaught:exception` handler that ignores everything |
| Is "nothing was saved" based on fresh data? | It looks at a screen that was never refreshed |
| Does it test a mock of the feature itself? | The test stubs the request and then checks the stubbed answer |

The [24 E2E test smells](e2e-test-smells.md) and the [false-green casebook](false-green-casebook.md) show more shapes.

## After a test-writing or test-healing agent

A generator writes tests from what it sees on the page, so it can turn a bug into the expected result. A healer's job is to get a failing test green, so check that it fixed the test and not the evidence: compare the old and new assertions, and look for new skips. This applies to [Playwright Test Agents](https://playwright.dev/docs/test-agents), [Cypress AI Skills](https://docs.cypress.io/app/tooling/ai-skills) and general coding agents alike.

To make the agent cover these cases while it writes, add [these rules to `CLAUDE.md` or `AGENTS.md`](test-authoring-memo.md#the-memo).

## Let an agent do the first pass

[Install the skills](installation.md), then ask Claude Code or Codex:

```text
Review the AI-generated Playwright tests in tests/e2e with e2e-reviewer.
```

For a pull request, name it in the prompt and ask which findings the change introduced. It works the same way for Cypress specs.

For shapes that can be found without AI, scan the folder. This is read-only and needs no install (Node.js 22+):

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills scan tests/e2e --format text
```

On the logout test above, the scan reports no critical (P0) problem, because no single line in it is wrong. Finding that gap takes a reader who compares the title with the checks.
