# Narrow the rerun command

Read the original command and any package.json script or wrapper before composing a rerun. Preserve required configuration, environment and project options; use no-install local tooling. Do not widen the authorized execution scope.

## Playwright

Replace existing positional file filters with the failing `<spec>:<line>`; never append it to a broad filter such as `tests`. Replace broad filters inside package.json scripts too, or use an equivalent direct local command. Keep the intended project/configuration and inspect project dependencies and hooks for wider execution. With an opaque wrapper that cannot be safely narrowed, report a proposed command and do not execute it.

Verify selection with the narrowed command's `--list` before running. Require one unique test in the intended project (repeated attempts are not distinct tests); zero or multiple tests means stop and resolve the selector. A suite line, parameterized test or ambiguous title may select more than one test. Preserve the named test's identity across all three attempts and the post-fix rerun.

## Cypress

`--spec` selects a file, not a test. Inspect the spec and hooks, then use an already-installed title filter only after verifying its configured behavior selects the exact full title. A sole test in the spec also qualifies if its scope is verified. Do not invent a generic Cypress title flag.

If title isolation cannot be verified, stop and report the proposed spec-level command, the other tests it would run and any side effects; require explicit approval before that wider run. Do not install a filter or add `.only` to obtain isolation.

For an approved wider run, keep each attempt's named test result separate from other tests and the spec exit status. Judge only the named test's outcomes: unrelated failures do not make it FLAKY. If it is skipped, not collected or blocked by a hook, report missing evidence as UNCLEAR; do not count that as a pass or failure of the target.

## After a repair: prove the test can fail

The first approval covers creating, running and deleting the copy below only if you named it there, with its command line. Otherwise ask before this step, or list it under NOT done.

Three passes show that the repaired test runs, not that it would catch the failure. After they pass, copy the repaired spec next to the original as `<name>.prove-fail.<ext>`, keeping the ending that the project's `testMatch` or `specPattern` selects. In the copy, change only the expected value of the assertion that carries the test's promise to one the app cannot produce, or invert it.

Run the narrowed command once with the copy's path in place of the original's, for example `<name>.prove-fail.spec.ts:<line>`. Check first with `--list` (Playwright) that it selects exactly that one test in the copy.

- The copy must fail at that assertion. This is the wanted result, not a failed repair. A failure earlier in the test proves nothing; report it as not proven.
- If the copy passes, first confirm that the changed copy is what ran. Then the assertion checks nothing: fix it only within the repair rules of `SKILL.md`; otherwise undo the repair and report UNCLEAR.
- Delete the copy and any file its run created, whatever the result, and confirm with `git status` that only the intended files changed.

This proves the assertion, not every product failure. If the test polls, retries or sits on a page that refreshes itself, say that a failed first load could still be hidden. Do not run the copy when it needs a shared account or a wider run than approved, or when the changed assertion is a screenshot or snapshot, which could write a baseline. List the check under NOT done instead.
