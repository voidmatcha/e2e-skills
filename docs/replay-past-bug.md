# Replay one real past bug

A static review says a test *can* pass while its behavior is broken. Replaying a bug the project already fixed shows whether it *does*. It takes one commit, one disposable worktree and one test run, and it needs no new fixtures.

## Steps

1. **Pick a merged fix commit.** Choose a fix whose bug the current E2E suite claims to cover, for example a test whose name matches the fixed behavior.
2. **Make a disposable worktree.** Do the replay in a separate worktree, never in your working checkout, so the restore and cleanup below cannot touch uncommitted work:

   ```bash
   git worktree add --detach ../replay-<fix-sha> HEAD
   cd ../replay-<fix-sha>
   ```

   Install dependencies there the way the project normally does; the worktree has no `node_modules` or build output of its own.
3. **Restore the bug and keep the current test.** Inside the worktree, check out the fix's production paths from its parent commit, so only product code goes back in time:

   ```bash
   git checkout <fix-sha>^ -- <production paths changed by the fix>
   ```

   Leave test files, fixtures and configuration at their current versions. If the parent version no longer builds against the current code, choose a different fix rather than editing the test.
4. **Run the test and record the result.** Run only the covering spec with the project's usual command, for example `npx playwright test path/to/spec.ts` or `npx cypress run --spec path/to/spec.cy.ts`. Record pass or fail, the command, and the commit you replayed.
5. **Read the result.**
   - **Fails:** the test catches the bug it is meant to guard.
   - **Passes:** the test is a false green for that bug. Review it with `e2e-reviewer` and fix the assertion in your working checkout, not the product code.
6. **Remove the worktree.** Go back to your working checkout and delete the replay copy, including its restored production code: `cd -` then `git worktree remove --force ../replay-<fix-sha>`. Never commit the restored production code.

## Limits

- One replay is one data point. A failure proves the test catches this bug, not every bug.
- A failure for an unrelated reason, such as a build error or missing data, is not a catch. Check that the failing assertion is the one tied to the bug.
- Run it in a local checkout or a disposable CI job, never against shared or production environments.
