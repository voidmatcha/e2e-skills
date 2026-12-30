# e2e-skills scanner: CLI reference

A read-only check of Playwright and Cypress tests. It needs Node.js 22+, runs no tests and uses no model. It reports confirmed findings and candidates that a person or [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) should judge.

The commands below pin `3.13.0` for reproducible scans.

## Run with npx

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.13.0 e2e-skills scan tests/e2e --format text
```

Or install it in the project:

```bash
npm install --save-dev @voidmatcha/e2e-skills-scanner@3.13.0
npx e2e-skills scan tests/e2e --format text
```

Point it at your E2E folder, not the repository root.

| Exit | Meaning |
| --- | --- |
| 0 | Analysis finished and nothing matched the `--fail-on` policy |
| 1 | A finding matched the policy |
| 2 | Some code could not be analysed (`INCOMPLETE`), or the input or the run was invalid |

## What a scan covers

It reports mechanically confirmed findings and unconfirmed candidates; it cannot decide whether a test proves the intended behavior. The TypeScript parser is bundled, and the bundled scanner does not download tools or load project configuration by default.

`INCOMPLETE` means some code was not analysed, not that tests failed, and normally means exit 2. With `--allow-incomplete`, exit 0 still does not establish a clean result. Retained candidates still need review; `P0=0` does not clear them. Use `--format json` for JSON or `--report-file <new-file>` for a private text report.

Executing project ESLint with `--project-eslint --trust-project` requires explicit checkout trust and approval of the exact command.

> **Read boundary.**
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:START -->
> Bundled checks report source beneath the requested path. Framework provenance resolution may also read relative fixture/support imports elsewhere in the containing project.
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:END -->

<!-- README-CONTRACT:SCANNER-EXTENSIONS:START -->
Bundled checks read `.ts`, `.js`, `.tsx`, `.jsx`, `.mts`, `.mjs`, `.cts`, and `.cjs` sources.
<!-- README-CONTRACT:SCANNER-EXTENSIONS:END -->

## Unified CLI

| Command | What it does |
| --- | --- |
| `e2e-skills scan <path>` | Scans tests |
| `e2e-skills explain '#4f'` | Explains one pattern and its usual fix |
| `e2e-skills install --host claude` | Installs the three skills; add `--project` to set up test generation |
| `e2e-skills doctor --host claude` | Checks the installation without changing it |
| `e2e-skills guidance --host claude --project . --memo` | Adds the [test-authoring memo](test-authoring-memo.md) to the project; `--policy` adds the [failure policy](test-failure-policy.md) |
| `e2e-skills check --help` | Experimental probes, described below |

Use `--host codex` for Codex and `--dry-run` to preview `install` and `guidance`. Setup details are in the [installation guide](installation.md#cli-installer).

The review skill carries its own copy of the scanner, so a review needs no npm package. To run that copy yourself:

```bash
/bin/bash -p skills/e2e-reviewer/scripts/scan.sh /absolute/project/tests --format json
```

It looks for Node.js at fixed system paths or at `E2E_SKILLS_NODE_BIN`, never on `PATH` ([platform notes](installation.md#nodejs-and-platforms)).

## Review a pull request

Give the changed line ranges yourself:

```bash
e2e-skills scan tests/ --format json --explain --changed-lines tests/checkout.spec.ts:7-12 --changed-lines tests/checkout.spec.ts:30
```

The JSON gets a `reviewView`. `changedLines.indexes` points at the findings whose reported line is inside a range, and `changedLines.exitCode` applies the policy to those only. The scan still reads the whole path, and its own exit code does not change. A problem reported on another line is not matched. To compare with the base branch, use the [GitHub Action](github-action.md).

## How a scan decides

`--scan` runs the bundled detectors directly on the source. JSON output uses the `e2e-skills-node-scan-v1` schema.

- **`COMPLETE`** means the mechanical checks finished within the declared scope. It does not mean the tests are correct: `coverage.complete` stays false, and `review.required` is true while candidates or unresolved locations need a reader.
- **`INCOMPLETE`** (exit 2) means some code could not be decided, for example because an import could not be followed. Findings are still listed. Each diagnostic names its file and line and marks a gap, not a defect.
- **P0 candidates** fail a run only under `--fail-on p0-candidate` or the equivalent environment setting. For example, an empty or logging-only `catch` can swallow the test's own `throw` (`#3`). Check whether the test can still fail when the condition is wrong.
- **P2 review hints** never fail a run. If “deletes a card” ends with a click on Delete (`#2`, `unverified-final-removal`), verify that the card existed, wait for any list refresh and check that the same card is gone. The scanner includes returned clicks and boxed steps, skips explicit actionability trials and ignores checks in sibling suites.

When the scanner cannot tell who owns `expect` or `page`, it still lists three written shapes as candidates: a Locator checked with `toBeTruthy()`, `toBeDefined()` or `not.toBeNull()` (`#4f`), a matcher that is never called (`#8c`), and a web-first assertion without `await` (`#15`). The scan stays `INCOMPLETE`.

### Choose when the CLI fails

| `--fail-on` | Findings that cause exit 1 |
| --- | --- |
| `p0` (default) | Confirmed P0 findings |
| `p0-candidate` | Confirmed P0 findings and P0 candidates |
| `any` | Confirmed findings of any severity |
| `none` | None. Incomplete scans can still exit 2. |

A scan with only a P0 candidate exits 0 under `any` and 1 under `p0-candidate` if analysis completes. The [GitHub Action](github-action.md) accepts `p0`, `p0-candidate` and `none`. The CLI flag overrides `E2E_SMELL_FAIL_ON`. An invalid policy exits 2.

### Accept unresolved code in CI

`--allow-incomplete` lets the exit code follow `--fail-on` even when some code was not decided. The report keeps `status: "INCOMPLETE"`, adds the number of affected files and locations, and the text view says that this code is not checked. Missing files, source changes during the scan, scope errors and a failed ESLint run still exit 2.

### Help the scanner follow your code

The scanner follows relative imports, `test.extend` fixtures, page objects built with `new C(page)`, workspace packages declared by the project root, and `tsconfig` or `jsconfig` `paths`. A value it cannot prove stays unresolved instead of being guessed.

- For `import-unpinned` on a workspace package, check the workspace declaration at the project root and the entry the tests load. The scanner does not resolve workspace packages through `exports` maps. If the tests load a built file, verify that it matches the source before trusting a mapping.
- For `import-unpinned` on a Playwright alias such as `@fixtures/pages`, check the Playwright config, the nearest `tsconfig.json` or `jsconfig.json` with the `paths` mapping, and the mapped source. Restore only approved files from the same revision and rescan. If the Playwright config selects a single `tsconfig`, the scanner leaves the alias unresolved. Review it manually.
- For `import-missing`, check the relative path first. If a sparse checkout omitted the helper, restore only the approved source at the same revision and scan again. A wider scan cannot recover absent files. After restoring a file, check which diagnostics remain. The scanner may still be unable to trace a fixture or helper. Keep those results `INCOMPLETE`.
- If only a `.d.ts` declaration exists, check whether the test uses the import at runtime. Use `import type` only for types, and check the project's emitted JavaScript for changes. With `verbatimModuleSyntax`, switching to `import type` can remove an import that runs side effects.
- If a single-file scan reports `import-outside-scope` or `import-out-of-scope`, try the smallest approved directory containing the test and its helper. For example, scan `e2e/` for `e2e/specs/cart.spec.ts` and `e2e/helpers/cart.ts`. Compare both reports on the same test revision. Recheck any finding that disappears or changes severity or confirmation status against the helper and its callers. Review excluded imports manually. Judging an exported helper by its callers requires every importer in scope.
- `--trust-module <specifier>=<path>` (repeatable) maps a package name, such as an internal library that re-exports Playwright's `test` and `expect`, to one source file inside the scan root. The report lists each mapping in `trustedModules`.

### Reports

- `--format text` prints a report with source links; `--verbose` lists every hit. `--report-file <new-file>` writes the text report to a new private file and never replaces one.
- A path that does not exist, or holds no JavaScript or TypeScript file, prints a short error on stderr, no report, and exits 2.
- JSON consumers should read the pattern, severity, disposition and location fields. `sourceHashes` lists the SHA-256 of each scanned file; compare it before reusing a location. `review.analysisTasks` lists the unresolved locations that need a reader.

## Configuration and CI checks

The scanner reads Playwright, Cypress and ESLint configuration as text and never executes it. `configurationAnalysis` lists the literal settings it found; computed values and presets are listed as unknown.

`runLevel` reports two problems that no spec file shows:

- **An E2E run whose failure CI ignores** (`#3`), such as `continue-on-error: true` or `|| true`. It is a P0 candidate only when every E2E run in the push, pull request, merge queue and scheduled workflows ignores failure. A `# JUSTIFIED: <reason>` comment on the line above applies.
- **Spec files that the runner configuration leaves out** (`#11`, P2), from literal `testDir`, `testMatch`, `testIgnore`, `specPattern` and `excludeSpecPattern` values.

These existing ESLint rules overlap with the scanner:

| ESLint rule | Scanner pattern |
| --- | --- |
| `playwright/no-focused-test`, `mocha/no-exclusive-tests` | `#7` |
| `playwright/no-unnecessary-assertions` | `#4f` |
| `playwright/missing-playwright-await` | `#15` |
| `playwright/no-wait-for-timeout` | `#9` |
| `cypress/no-unnecessary-waiting` | `#9b` |

### Run the project's own ESLint

```bash
e2e-skills scan /absolute/project/tests --project-eslint --trust-project
```

Use this only for a project you trust: its ESLint configuration and plugins run with your host and network access, and the time limit is not a sandbox. Both flags are required. The scanner uses the ESLint already installed in the project (8.21 to 8.x with a root legacy config, or 9 to 10 with a root flat config), downloads nothing and fixes nothing. The six rules above contribute findings, and duplicates are merged. A missing dependency, ignored file or failed run leaves the scan `INCOMPLETE`.

## Experimental: change one thing and run one test

A static finding says that a test can pass while the feature is broken. A probe checks one case by running it. These commands run from `packages/scanner/` in a source checkout; most readers should ask `e2e-reviewer` for a runtime proof instead ([contract and plan format](../skills/e2e-reviewer/references/runtime-probes.md)).

```bash
node src/check-cli.mjs discover --explain assertion /absolute/project tests/status.spec.ts
node src/check-cli.mjs discover post /absolute/project src/client.js
node src/check-cli.mjs bind /absolute/selected-candidate.json /absolute/binding.json
node src/check-cli.mjs probe \
  --plan /absolute/plan.json --output-dir /absolute/new-preview --preview
node src/check-cli.mjs probe \
  --plan /absolute/plan.json --output-dir /absolute/new-execution \
  --execute --trust-checkout --approve-sha256 REVIEWED_PREVIEW_DIGEST
```

1. `discover` lists supported places to change. An empty list does not mean that the tests are sound.
2. `bind` combines the chosen place with the test command, the expected failure and, for an omitted POST, an independent observer. Use the [templates](../packages/scanner/examples/README.md). Missing input returns `NEEDS_INPUT` and exits 2.
3. `probe` runs a normal, a changed and a restored copy after you approve the previewed digest. Commands keep host and network access, and nothing is installed or guessed.

`SURVIVED` means that the test ran the changed code and still passed; without proof that it ran, the verdict is `CANNOT_VERIFY`. Read the verdict, not only the exit status.

## Limits

- A source file can be up to 16 MiB. Outside the scanned path, the scanner reads at most 128 helper files, 16 MiB in total and 32 imports deep.
- Links are not followed. A link to something the scan does not already cover keeps the result `INCOMPLETE`.
- `node_modules`, `dist`, `build` and similar folders are skipped. Known credential files are never read.

## Glossary

- **P0 candidate** (`[P0?]`): would be P0 if confirmed. It fails the run only with `--fail-on p0-candidate`.
- **LLM-TRIAGE**: the scanner could not confirm it. Judge it with `e2e-reviewer` or by hand.
- **REVIEW-HINT** (`[P2?][REVIEW-HINT]`): a shape that is rarely a real problem. It is listed with a reason and never fails the run.
- **Coverage: BOUNDED**: the scan runs a fixed set of checks, not all 24 patterns.
- **INCOMPLETE**: some locations were not analysed, so they were not checked. Exit 0 with `--allow-incomplete` is not a clean result for them.
- **analysis-unknown**: the scanner does not support the code shape at that location.
- **propagation-unsupported**: the scanner could not tell whether a `try`/`catch` passes the error on.
- **provenance-unsupported**: the scanner could not prove where a value such as `page` or `expect` comes from.
- **replacement scan** and **canonical report view**: the text report shows the same result that `--format json` prints.
- **compatibility contract: DEVELOPMENT**: report fields can still change between releases.

## Older detail

Implementation notes, the preview modes and earlier validation runs are in the [3.11.0 version of this page](https://github.com/voidmatcha/e2e-skills/blob/v3.11.0/docs/scanner-cli.md#discover-bind-and-preview).
