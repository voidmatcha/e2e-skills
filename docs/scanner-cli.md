# e2e-skills scanner: CLI reference

Static Playwright and Cypress test review with configuration context. The scanner reports mechanically confirmed findings and unconfirmed candidates; an LLM checks intent and context before its final semantic verdict. Runtime proof is EXPERIMENTAL, requires an explicit user request and approval, and is never offered during an ordinary review. Scanning never starts a probe.

The commands below pin `3.12.0` and work after that version is published.

Requires Node.js 22+. The scan, check and unified CLIs do not require Python. Probe execution additionally requires a trusted, prepared project.

## Run with npx

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills-scan --scan /absolute/project/tests --format text
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills-check discover --explain assertion /absolute/project tests/example.spec.ts
```

Or install locally:

```bash
npm install --save-dev @voidmatcha/e2e-skills-scanner@3.12.0
npx e2e-skills-scan --scan ./tests --format json
npx e2e-skills-check --help
```

To validate the local package, run `npm pack --pack-destination /absolute/external/output` from `packages/scanner` in this source checkout, then install the resulting tarball in a separate consumer project. The author-side `prepack` hook builds the setup payload; do not skip that hook unless the payload has already been built and checked. Consumer installation has no setup lifecycle hook. Packing creates a local artifact without publishing it.

Scanning does not run tests or probes. The LLM selects a candidate, supplies source-backed inputs and interprets evidence; the CLI validates inputs and preserves reproducible execution evidence. Missing inputs are reported rather than guessed.

The reviewer skill includes its own scanner, so reviewing an existing project does not require this npm package. Use the unified CLI below to install skills and host agents without cloning the repository.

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

The unified CLI provides `e2e-skills install`, `doctor`, `guidance`, `scan` and `check`:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills install --host codex --project /absolute/playwright-project --dry-run
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills install --host codex --project /absolute/playwright-project
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills doctor --host codex --project /absolute/playwright-project
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills guidance --host codex --project /absolute/playwright-project --memo --policy --dry-run
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan /absolute/playwright-project/tests --format json
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills check --help
```

Command and option parsing for `install`, `doctor` and `guidance` uses the pinned MIT-licensed [Commander.js](https://github.com/tj/commander.js) package. Scanner and check arguments are passed through to their existing CLIs.

Use `--host claude` for Claude Code. The setup commands require Node.js 22.20 or newer and reuse the existing installer from a bundled payload. The payload includes the three skills and pinned installer dependencies; no extra source archive is fetched. Installation can download the verified skills CLI and its locked dependencies. `--dry-run` previews installation without writes or project execution. Unknown conflicting files are preserved and require manual resolution.

Existing skill copies must match this package exactly. Older versions and local edits stop installation; review the reported paths before retrying.

The default `doctor` returns JSON checks of project and user agent registrations and MCP configuration, including candidate paths, missing requirements and next steps, and ends with a short plain-language summary on stderr. A skill copy that differs from the bundled one is `FOREIGN_OR_MODIFIED` with its `installed_version` and `bundled_version`; it still loads, and `install` never overwrites it. With `--host claude`, skills provided by an installed e2e-skills Claude Code plugin are listed under `plugin_skills` and are not counted as missing, and the next step says not to run `install` on top of the plugin. A `warnings` list names every e2e-skills skill that the selected host would load from more than one location (user, legacy Codex, project or active plugin copies) with different `metadata.version` values or contents, with each path and version, and a `LEGACY_AGENT_COPY` warning names an `e2e-finding-verifier` or `e2e-failure-classifier` agent file left by an older install (the skills no longer use them); warnings do not change the exit status. With `--project`, it also lists the `playwright.config.*` files it finds (in a monorepo, candidates in subdirectories) with their owning package, names a missing `e2e-reviewer` as the step the generator's scanner gate needs, and reports whether `eslint-plugin-playwright` is listed as an optional recommendation; it reads these files as data and never loads the config. It does not install anything, delete a stale copy, execute project code or contact MCP; finding a registration does not prove active-session readiness. Add `--check-server` only for an explicitly approved trusted-project check: it starts the configured local MCP server and performs initialization and tool listing. Server tools, active-session tools, host approval and browser readiness are distinct; the CLI cannot complete or establish the last three. It never changes host trust, grants permissions or restarts the host. See the [installation guide](https://github.com/voidmatcha/e2e-skills/blob/main/docs/installation.md#cli-installer) for setup details.

`guidance` is opt-in: it writes only what `--memo` (the [test-authoring memo](https://github.com/voidmatcha/e2e-skills/blob/main/docs/test-authoring-memo.md)) or `--policy` (the [test-failure policy](https://github.com/voidmatcha/e2e-skills/blob/main/docs/test-failure-policy.md)) requests, into `AGENTS.md` (codex) or `CLAUDE.md` (claude) in the `--project` directory. The bundled texts are byte-identical to the documented blocks and are inserted unchanged between HTML comment markers; a rerun replaces only the text between the markers and never changes other bytes. Symlinked, hard-linked or non-regular instruction files and malformed markers are refused. `--dry-run` prints the JSON report and the text without writing; in that report `CREATED`, `ADDED` and `UPDATED` describe what a real run would do. After the JSON, one line on stderr says in plain words whether the file was created, updated, left unchanged, or (dry run) not written. `install` and `doctor` never write either text.

`scan` and `check` delegate to the existing implementations. Neither command installs skills or starts setup. The separate `e2e-skills-scan` and `e2e-skills-check` commands remain available.

## Review a pull request

Use a reviewed installation of the CLI. For example, if a pull request adds lines 7 through 12 and line 30 of a spec, pass those ranges relative to your working directory. Repeat the option for other files. The scanner reads the entire target.

```bash
e2e-skills explain '#4f'
e2e-skills scan tests/ --format json --explain --changed-lines tests/checkout.spec.ts:7-12 --changed-lines tests/checkout.spec.ts:30
```

Both options add a `reviewView` to JSON. The original findings, full-scan policy and process exit remain intact. Use `--explain` alone for one explanation and suggested repair per pattern and next steps for unresolved diagnostic codes. For individual patterns, quote the ID in the shell.

- **Changed lines.** `changedLines.indexes` refers to zero-based indexes in `findings`. Each reported anchor line must fall inside a supplied inclusive range. Supply the current lines yourself. This does not compute a merge base or catch changes whose anchor lies elsewhere. The separate `changedLines.exitCode` applies the selected failure policy only to matches and is always 2 on incomplete analysis. Missing reports or invalid ranges must fail the integration. For base comparison, use the [GitHub Action](github-action.md).

## Installed scanner

The `scan.sh` entry point launches the bundled Node scanner and verifies its runtime manifest before loading it. The bundle includes the pinned TypeScript parser and licenses. It requires Node.js 22 or newer at `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `/usr/bin/node` or `/bin/node`, or at the absolute path set in `E2E_SKILLS_NODE_BIN` (for a version manager such as nvm, fnm, volta, mise or asdf). The override must not be writable by group or other users, and while it is set no other path is tried. `e2e-skills doctor` reports which Node the scanner will use. It does not select a project executable from `PATH`, download tools, execute project configuration by default or start a probe. Missing or damaged runtime files and an unavailable supported Node executable fail with exit 2.

From the repository root, or using the corresponding installed skill path:

```bash
/bin/bash -p skills/e2e-reviewer/scripts/scan.sh /absolute/project/tests
/bin/bash -p skills/e2e-reviewer/scripts/scan.sh /absolute/project/tests --format json
/bin/bash -p skills/e2e-reviewer/scripts/scan.sh /absolute/project/tests --fail-on p0-candidate
```

The launcher defaults to the current directory and text output. `--format json` selects the canonical report; `--report-file /absolute/new-file` writes a private text report without overwriting an existing path. Confirmed findings and candidates remain separate. Candidates require contextual review and do not become confirmed defects through formatting or policy selection. A missing input (a path that does not exist or holds no JavaScript or TypeScript file) exits 2 with no report. By default, exit 0 means the selected policy found no violation within completed analysis, exit 1 means that policy found a violation, and exit 2 means required analysis or execution evidence remains incomplete. With `--allow-incomplete`, unresolved source analysis can instead return the policy exit while the report remains incomplete; see the flag below. None of these outcomes establishes full JavaScript coverage or general test quality.

For `--scan`, text output adds a capped **Why incomplete** section after findings when unresolved diagnostics exist. It displays up to seven detector/reason groups, their counts, up to three affected files per displayed known analysis cause, and a source-shape or manual-review hint. An `Other` row counts omitted groups. Unrecognized labels are replaced, and file paths for unrecognized or inventory causes are withheld from text; the structured JSON retains the original diagnostics. The code at those locations was **not checked**; a hint does not establish safety. JSON adds `incompleteSummary` with `total` and every cause in `groups` (`detector`, `code`, `count`, `topFiles`, `hint`, `specificHint`) alongside the unchanged `execution.diagnostics` list. Group counts sum to `total`, which counts diagnostic records, not distinct files. When there are no diagnostics, JSON contains `{ "total": 0, "groups": [] }` and text omits the section. `--verbose` and saved reports retain the existing detail.

Limits are fixed: each parsed source file is limited to 16 MiB; relative-import expansion adds at most 128 helper files, 16 MiB of helper bytes and 32 import levels. These helper budgets do not cap already inventoried test files. Symlinks, excluded trees, ambiguous resolution and imports outside the pinned project boundary are not followed. A symbolic link under the scan root whose real path is a directory or file the scan already inventories (such as `.claude/skills -> ../agents/skills`) is listed under `aliased` and as `Linked:` in text output; it is not followed and does not make the run incomplete. Any other link (outside the scan root, dangling, into an excluded tree such as `node_modules`, or to anything not inventoried) and any other special entry is listed as not analysed and keeps the run INCOMPLETE (exit 2, which `--allow-incomplete` does not cover); the regular files beside it are still scanned. Unsupported imports, syntax, provenance and drift remain explicit uncertainty. Retired backend, executable and limit environment overrides are rejected; `E2E_SMELL_FAIL_ON` remains supported.

Explicit relative default imports of `.json` files are validated and hash-pinned as data dependencies within those same file and byte budgets. They are not parsed as JavaScript or used to infer framework bindings or fixture values; unresolved consumers still report `INCOMPLETE`. Known credential and agent-configuration paths are refused before reading, including case variants. This named-path guard is not a general secret detector. Named, namespace, dynamic and CommonJS JSON imports remain unsupported.

## LLM and CLI responsibilities

After an explicit request for experimental runtime proof, the LLM reads the project instructions and intended behavior, selects a candidate, prepares a source-backed plan, and interprets the evidence. The CLI discovers supported source shapes, checks candidate identity and plan inputs, and runs only an explicitly approved probe. See the [runtime proof contract](../skills/e2e-reviewer/references/runtime-probes.md) for request and batch limits.

| Stage | CLI contract | LLM responsibility |
| --- | --- | --- |
| `discover` | Structured source candidates with locations and hashes; no execution | Decide whether a candidate tests the intended behavior |
| `bind` | Recheck the selected candidate and assemble a plan from supplied inputs | Supply the test command, expected failure, behavior promise and, for POST omission, independent observer |
| `probe` | Validate the full plan, preview approval, then run normal/changed/restored copies and collect evidence | Review the plan and approval, interpret the verdict and remaining uncertainty |

Assertion mutation measures assertion sensitivity (V2); POST omission probes one promised behavior (V3). Neither operation establishes general test quality. Assertion discovery requires the direct named `expect` import from `@playwright/test` and a unique standalone `await expect(page.getByTestId('literal')).toHaveText('literal')`. Aliases, helper imports, other locators, `.not`, `.soft` and extra arguments are unsupported. POST discovery supports standalone awaited `fetch('/literal-path', {method: 'POST', body: data})`, or a separate operator for a standalone direct `fetch(...).then(...)` chain with one to three callbacks. Both require explicit properties and reject spreads or custom fetch bindings. The chain operator removes the request and all chained callbacks together; it is not an isolated network-only fault. Assigned or returned responses and other chain methods are unsupported. The CLI does not invent commands, observers, faults or missing project setup. Source preservation is checked; execution still has host access.

Explicit POST discovery also accepts a `.svelte` file containing one plain `<script>` block at the beginning, with optional leading whitespace and an exact `</script>` closing tag. Only the existing `omit-awaited-post-statement-v1` operator applies. Attributes, module/lang scripts, multiple blocks and ambiguous script delimiter spellings (including in strings or comments) are rejected. Non-script text is blanked for parsing while preserving UTF-16 positions and newlines; candidate hashes, bytes and edits refer to the complete original file. This container adapter does not expand assertion discovery or directory inventory, and does not establish general Svelte support or runtime behavior.

## How a scan decides

`--scan` runs the bundled detectors directly on the source. JSON output uses the `e2e-skills-node-scan-v1` schema.

- **`COMPLETE`** means the mechanical checks finished within the declared scope. It does not mean the tests are correct: `coverage.complete` stays false, and `review.required` is true while candidates or unresolved locations need a reader.
- **`INCOMPLETE`** (exit 2) means some code could not be decided, for example because an import could not be followed. Findings are still listed. Each diagnostic names its file and line and marks a gap, not a defect.
- **P0 candidates** never become confirmed P0 by themselves. They fail a run only under the `p0-candidate` policy.
- The policy is `E2E_SMELL_FAIL_ON` when set, otherwise `p0`; `--fail-on` overrides it. An invalid policy exits 2.

When the scanner cannot tell who owns `expect` or `page`, it still lists three written shapes as candidates: a Locator checked with `toBeTruthy()`, `toBeDefined()` or `not.toBeNull()` (`#4f`), a matcher that is never called (`#8c`), and a web-first assertion without `await` (`#15`). The scan stays `INCOMPLETE`.

### Accept unresolved code in CI

`--allow-incomplete` lets the exit code follow `--fail-on` even when some code was not decided. The report keeps `status: "INCOMPLETE"`, adds the number of affected files and locations, and the text view says that this code is not checked. Missing files, source changes during the scan, scope errors and a failed ESLint run still exit 2.

### Help the scanner follow your code

The scanner follows relative imports, `test.extend` fixtures, page objects built with `new C(page)`, workspace packages declared by the project root, and `tsconfig` or `jsconfig` `paths`. A value it cannot prove stays unresolved instead of being guessed.

- Scan from the project root when helpers are shared: an exported helper is judged by its callers only when every importer is in scope.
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

## Glossary

The text report prints its groups in the order of the `Next` list: confirmed P0 first, then P0 candidates, then P1 and P2 findings and candidates, then review hints. The lines under `Details` are reference for reviews and tooling; `Status` and `Next` above them are the result. When an INCOMPLETE directory scan has most of its unresolved locations outside the E2E-named folders that hold scanned files (`e2e`, `e2e-tests`, `tests`, `cypress` or `playwright`), the `Next` list says so and names up to three of those folders to scan instead; the status stays INCOMPLETE and the exit code does not change.

Terms used in the text report, one line each:

- **P0 candidate** (`[P0?]`): an unconfirmed candidate that would be P0 if confirmed; it fails the run only with `--fail-on p0-candidate`.
- **LLM-TRIAGE**: a candidate the scanner could not confirm mechanically; confirm or reject it with the `e2e-reviewer` skill or by hand.
- **REVIEW-HINT** (`[P2?][REVIEW-HINT]`): a candidate shape that source review showed is rarely the defect its pattern names, such as `>= 0` on a coordinate or difference, a discarded `undefined` catch fallback on a supported action, an assertion gate based only on run configuration, a catch or self-checking cleanup gate in an after-hook, mock dispatch or plumbing inside a `page.route`/`cy.intercept` handler, a catch inside a `toPass`/`expect.poll` retry whose own check still has to pass, a recovery or optional-prompt gate followed by an unconditional assertion, or a file outside every Playwright `testDir` that neither framework uses and no E2E file imports. A verify/assert helper parameter the helper never reads (`unused-expected-parameter`, #8) is listed the same way, because the defect it points to sits at each call site, which the scanner does not judge. A presence check narrowed only by `filter({ hasNotText })` or `filter({ hasNot })` (`negative-filter-oracle`, #2) is listed the same way, because whether it is the test's only proof of the outcome needs review. A CI step that ignores an E2E failure while another E2E run still gates, or that runs only on a manual or reusable trigger or through a `continue-on-error` expression (`ci-ignore-not-sole-gate`, #3), and an E2E command with `--pass-with-no-tests` (`pass-with-no-tests`, #3) are listed the same way. A swallowed `isVisible()` that only decides whether to click an optional control (`optional-click`, #3), `>= 0` on a value whose source can go negative (`unproven-nonnegative`, #4a), a #5a gate that narrows a value an earlier hard assertion proved present (`narrowed-after-assertion`), tests `.length` of the subject `cy.get` yields (`cypress-query-subject`) or reads only values the test owns, such as helper options or rows of a literal table (`test-data-gate`), and a multi-word literal Playwright accessible name that no other name in the file contains (`multi-word-name`, #10c, from P1) are listed the same way. It stays listed under its pattern ID with the reason, but at P2, outside the P0 candidate count and all `--fail-on` gates, including `any`, which counts only confirmed findings. JSON marks it with `reviewHint: { rule, reason }`.
- **Coverage: BOUNDED**: the scan runs a fixed set of rule checks, not the full 24-pattern taxonomy; `discovery` says whether those checks finished on all requested code.
- **INCOMPLETE**: some locations were not analysed, so they were not checked; exit 0 with `--allow-incomplete` is not a clean result for them.
- **analysis-unknown**: the analyser met a source shape it does not support, so that location was not analysed.
- **propagation-unsupported**: the scanner could not trace whether a `try`/`catch` passes an error on or swallows it, so that catch was not checked.
- **provenance-unsupported**: the scanner could not prove where a value such as `page`, a locator or `expect` comes from (for example a page-object member or an ambiguous import), so code using it was not checked.
- **replacement scan**: the `--scan` static-review contract (JSON `e2e-skills-node-scan-v1`) that replaces the legacy shell analyzer; a complete one finished discovery on every requested file.
- **canonical report view**: the text report is a rendering of the same canonical report that `--format json` prints; it adds no findings of its own.
- **compatibility contract: DEVELOPMENT**: the `source-review-v1` report contract is still in development; its fields can change between releases.

The text report starts with the status, the counts of confirmed P0 findings, P0 candidates and unresolved locations, and what to do next; the `Summary` line at the end keeps the full counts. `--format json` lists every unresolved location under `execution.diagnostics`.

## Older detail

Implementation notes, the preview modes and earlier validation runs are in the [3.11.0 version of this page](https://github.com/voidmatcha/e2e-skills/blob/v3.11.0/docs/scanner-cli.md#discover-bind-and-preview).
