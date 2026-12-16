# How do I check whether my Playwright tests actually catch bugs?

Break the behavior a test claims to check, run only that test, and see whether it turns red. A green run only tells you the test did not fail; it does not tell you the test can fail. If the test still passes with the feature broken, it is a **false green**: the classic "my test passes but the feature is broken" case. Start with a quick static scan for the shapes that can never fail, then prove the important tests at runtime by breaking one behavior at a time.

The same method works for Cypress. This page uses Playwright in the examples.

## My test passes but the feature is broken: why?

Usually because the test never checks the outcome it is named after. Common shapes:

```ts
// Checks that a Locator object exists, which is always true.
expect(page.getByText('Welcome back')).toBeTruthy();

// Checks only when the element happens to be there; skipped exactly when the feature breaks.
if (await banner.isVisible()) await expect(banner).toHaveText('Saved');

// The screen updates optimistically, so this passes even when the save request is never sent.
await page.getByRole('button', { name: 'Like' }).click();
await expect(page.getByRole('button', { name: 'Liked' })).toBeVisible();
```

The fix is an assertion that can only pass when the behavior happened:

```ts
await expect(page.getByText('Welcome back')).toBeVisible();

await expect(banner).toHaveText('Saved');

const likeRequest = page.waitForRequest(r => r.url().endsWith('/api/like') && r.method() === 'POST');
await page.getByRole('button', { name: 'Like' }).click();
await likeRequest;
await expect(page.getByRole('button', { name: 'Liked' })).toBeVisible();
```

The [false-green casebook](false-green-casebook.md) has ten more shapes taken from merged upstream fixes, and the [24-pattern catalog](e2e-test-smells.md) lists them all.

## Step 1: scan for tests that cannot fail

A read-only scan takes seconds and needs no install (Node.js 22+):

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.10.4 e2e-skills scan tests/e2e --format text
```

It reports confirmed always-pass shapes (P0) first, then candidates that need a human or agent to judge. Point it at your E2E folder, not the repository root ([scanner guide](scanner-cli.md)).

A scan finds shapes, not intent. To decide whether a test named "shows a duplicate-name error" ever checks the error, ask the [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) skill to read the tests and the code around them:

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

## Step 2: break one behavior and run the test

Static review says a test *can* pass while the feature is broken. Breaking the feature shows whether it *does*. Do it in a disposable branch or worktree, never against shared or production environments.

1. **Pick one test and the behavior it promises.** For example, "saving a profile persists the new name".
2. **Make the smallest change that breaks that behavior** in the product code: skip the save call, return early from the handler, or drop the field from the request.
3. **Confirm the break is real** outside the test: the request is missing in the server log, or the database row is unchanged. Without this, a green test may mean your change did not reach the running app.
4. **Run only that test**, with retries off:

   ```bash
   npx playwright test tests/e2e/profile.spec.ts:12 --retries=0
   ```

5. **Read the result.** Red on the assertion tied to the behavior: the test catches this bug. Green: it is a false green for this bug; strengthen the assertion, not the product code. Red for an unrelated reason (build error, missing data) is not a catch.
6. **Restore the product code.** Never commit the break.

Two variants need no invented bug:

- **Replay a real past bug.** Restore the production code from before a merged fix and keep the current test ([how to replay one past bug](replay-past-bug.md)).
- **Ask the reviewer to do it.** `e2e-reviewer` has an experimental, opt-in runtime proof that breaks one sourced behavior in a disposable copy and checks whether the unchanged test fails. It runs only when you ask, after you approve the exact commands ([runtime procedure](../skills/e2e-reviewer/references/runtime-probes.md)):

  ```text
  Prove that my checkout test catches a broken order submission.
  ```

This is a manual, targeted form of mutation testing. For how it relates to tools such as StrykerJS, see [mutation testing for Playwright E2E tests](mutation-testing-playwright-e2e.md).

## How often does this happen?

In a December 2026 check of public projects, we broke one guarded behavior in each and confirmed with server or database evidence that the existing E2E test stayed green in 45 cases across 40 open-source projects; 25 of them involved sign-in, permissions, money or security. Two independent reviews accepted the evidence for each case. The projects were found by searching for likely candidates, so this is not a prevalence rate.

For the sampled prevalence figure and the catch rates on held-out cases, see [Evidence and limits](benchmarks/false-green-evidence-20261127.md).

## Install the skills

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.10.4 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.10.4 --skill '*' -g -a codex         # Codex
```

Other agents, the plugin route and troubleshooting are in the [installation guide](installation.md).

## Limits

- One broken behavior that turns a test red proves the test catches that bug, not every bug.
- A green result under a break is evidence only when you confirmed the break outside the test.
- The scanner covers a mechanical subset of the catalog; the reviewer's verdicts depend on the model and the project and can be wrong in both directions ([accuracy and cost](faq.md#how-accurate-is-it-and-what-does-a-review-cost)).
- The reviewer's runtime proof is experimental, runs one test and one fault at a time, and its benefit over static review is unproven.
