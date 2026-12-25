# How do I check whether my Playwright tests actually catch bugs?

Break the behavior a test claims to check, run only that test, and see whether it turns red. A green run only tells you that the test did not fail; it does not tell you that the test can fail. A test that still passes with the feature broken is a **false green**. This matters most for tests written or repaired by an AI agent, because they usually arrive green.

The same method works for Cypress. This page uses Playwright in the examples.

## My test passes but the feature is broken: why?

Usually because the test never checks the outcome it is named after:

```ts
// Checks that a Locator object exists, which is always true.
expect(page.getByText('Welcome back')).toBeTruthy();

// Skipped exactly when the feature breaks.
if (await banner.isVisible()) await expect(banner).toHaveText('Saved');

// The screen updates optimistically, so this passes even when nothing is saved.
await page.getByRole('button', { name: 'Like' }).click();
await expect(page.getByRole('button', { name: 'Liked' })).toBeVisible();
```

The fix is an assertion that can pass only when the behavior happened:

```ts
await expect(page.getByText('Welcome back')).toBeVisible();

await expect(banner).toHaveText('Saved');

const likeResponse = page.waitForResponse(
  r => r.url().endsWith('/api/like') && r.request().method() === 'POST',
  { timeout: 3000 }, // shorter than the test timeout, so a missing request fails here
);
await page.getByRole('button', { name: 'Like' }).click();
expect((await likeResponse).ok()).toBe(true);
await page.reload();
await expect(page.getByRole('button', { name: 'Liked' })).toBeVisible();
```

The reload counts only when the page reads the state from the server again. If it uses local storage or a client cache, read the state through an API `GET` instead.

The [false-green casebook](false-green-casebook.md) has ten more shapes from merged fixes.

## Step 1: find tests that cannot fail

Scan the E2E folder. It is read-only, takes seconds and needs no install (Node.js 22+):

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.1 e2e-skills scan tests/e2e --format text
```

A scan finds shapes, not intent. Ask [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) whether each test checks what its title promises:

```text
Review the AI-generated Playwright tests in tests/e2e with e2e-reviewer.
```

When you review a generated or "healed" test, ask:

- Does it check the result, or only that a message or button appeared?
- Did a repair loosen, skip or remove an assertion?
- Does it hide errors with an empty `catch`, a blanket Cypress `uncaught:exception` handler or a skip?
- Does "nothing was saved" come from fresh data, or from a screen that was never refreshed?

## Step 2: break one behavior and run the test

Do this in a disposable branch or worktree, never against a shared or production environment.

1. **Pick one test and what it promises**, for example "deleting a project removes it".
2. **Run it once on the working code.** It must pass.
3. **Make the smallest change that breaks the promise** in the product code: skip the delete, or return success without deleting.
4. **Confirm the break outside the test**, for example the row is still in the database.
5. **Run only that test**, with retries off. Add `--list` first to check that exactly one test is selected:

   ```bash
   npx playwright test tests/e2e/projects.spec.ts:40 --project=chromium --retries=0
   ```

6. **Read the result.**
   - **Red on the assertion for that promise:** the test catches this bug.
   - **Green:** a false green, if you can also show that the test ran the code you changed, for example with a log line. Without that, the result is undecided.
   - **Red for another reason**, such as a build error or an unrelated timeout: not a catch.
7. **Restore the product code**, strengthen the assertion if needed, and run the test again.

`e2e-reviewer` can do this for you as an experimental runtime proof, in a disposable copy and only after you approve the exact commands ([procedure](../skills/e2e-reviewer/references/runtime-probes.md)):

```text
Prove that my "delete project" test catches a delete that never reaches the database.
```

### Replay a real past bug

Instead of inventing a break, bring back one that your project already fixed:

```bash
git worktree add --detach ../replay HEAD
cd ../replay
git checkout <fix-sha>^ -- <production paths changed by the fix>
```

Install dependencies there, keep the current test files, and run the test that should cover the fix. If it passes, it does not catch that bug. Remove the copy with `git worktree remove --force ../replay`.

## Is this mutation testing?

Yes, a small, manual form of it. Tools such as [StrykerJS](https://stryker-mutator.io/) make many small code changes and run the tests against each one. That suits unit tests. For E2E it is slow: at one minute per run, 1,000 changes take about 17 hours. StrykerJS also has no Playwright or Cypress runner plugin, so its generic `command` runner [runs the whole command for every change](https://stryker-mutator.io/docs/stryker-js/configuration/).

For E2E, break a few behaviors that matter. This gives no mutation score and says nothing about behavior you did not break.

## Try it on a demo

The [optimistic Like demo](../examples/optimistic-like-demo/README.md) has scripts that break and restore a small React app. Its README reports:

| State | Test that checks only the screen | Test that waits for the POST | Rollback test |
| --- | --- | --- | --- |
| Normal | Passes | Passes | Passes |
| The POST is removed | **Passes** (false green) | Fails after 3 seconds | Test timeout, not a catch |
| The rollback is removed | Passes | Passes | Fails at the assertion |

For how common false greens are, see [Evidence and limits](benchmarks/false-green-evidence-20261127.md). To install the skills, see the [installation guide](installation.md).
