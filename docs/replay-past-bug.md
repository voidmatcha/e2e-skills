# Replay one real past bug

A static review says a test *can* pass while its behavior is broken. Replaying a bug the project already fixed shows whether it *does*. It takes one commit and one test run, and it needs no new fixtures.

## Steps

1. **Pick a merged fix commit.** Choose a fix whose bug the current E2E suite claims to cover, for example a test whose name matches the fixed behavior.
2. **Restore the bug and keep the current test.** Check out the fix's production paths from its parent commit, so only product code goes back in time:

   ```bash
   git switch -c replay/<fix-sha> HEAD
   git checkout <fix-sha>^ -- <production paths changed by the fix>
   ```

   Leave test files, fixtures and configuration at their current versions. If the parent version no longer builds against the current code, choose a different fix rather than editing the test.
3. **Run the test and record the result.** Run only the covering spec with the project's usual command, for example `npx playwright test path/to/spec.ts` or `npx cypress run --spec path/to/spec.cy.ts`. Record pass or fail, the command, and the commit you replayed.
4. **Read the result.**
   - **Fails:** the test catches the bug it is meant to guard.
   - **Passes:** the test is a false green for that bug. Review it with `e2e-reviewer` and fix the assertion, not the product code.

Afterward, restore the production paths before you leave the replay branch, because uncommitted changes follow `git switch`: run `git restore --source=HEAD --staged --worktree -- <production paths changed by the fix>`, then `git switch -` and `git branch -D replay/<fix-sha>`. A disposable worktree (`git worktree add`) avoids the issue. Never commit the restored production code.

## Limits

- One replay is one data point. A failure proves the test catches this bug, not every bug.
- A failure for an unrelated reason, such as a build error or missing data, is not a catch. Check that the failing assertion is the one tied to the bug.
- Run it in a local checkout or a disposable CI job, never against shared or production environments.
