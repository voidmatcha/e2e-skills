# Phase 1: Scanner Workflow

In a 24-pattern audit, read this complete file before the first scanner run and reuse it for later scan roots when the same complete text remains in context. Reuse does not skip a scan root or any rule below. For a plain scan, read only the part you need.

## Phase 1: Mechanical Scan

Run the bundled scanner once per required root. For a named file:

```bash
/bin/bash -p <skill-base>/scripts/scan.sh <file>
```

For a directory, save the full report to a new scratch file:

```bash
/bin/bash -p <skill-base>/scripts/scan.sh --report-file <new-file> <dir>
```

The report file is created exclusively; an existing file is never overwritten. Stdout contains a digest and Summary. Read relevant report slices of about 30 KB. The report file lists every hit on its own line. Text groups are ordered by severity, not scan order: confirmed P0, P0 candidates, P1, P2, then review hints, with scan order kept inside each rank. Text printed to stdout without `--report-file` lists #10c hits once per file with all their line numbers, and prints two detections of one sub-ID on the same line (such as the two #5a records of one `if`) once, with a note that the line counts as two hits; give that line one verdict. Add `--verbose` to list every hit separately. For structured output use `--format json` instead; do not parse source text as a machine format.

For large candidate lists, `--priority` puts text findings in review order and adds `priority` and `priorityRank` to JSON findings. It orders but does not filter: review every retained candidate. Treat the score only as an ordering aid, never as a calibrated probability or a verdict.

`<skill-base>` is the absolute directory of the actual loaded skill: use the host-provided skill file path or Base directory, including plugin-cache, custom installation, or checkout locations. Do not infer the active copy from a conventional home directory or the target project cwd. Quote the resolved script and target paths as separate arguments. If the skill location cannot be resolved, report the missing location; do not run a guessed copy. Find review roots from actual E2E artifacts, including specs, fixtures, support files and POMs.

### Runtime and execution boundary

`scan.sh` launches the bundled Node scanner in static `--scan` mode with text output. It requires Node.js 22 or newer and uses the bundled TypeScript parser. It needs no project packages, Python, ripgrep or ast-grep. It does not download tools, execute tests, or load executable project configuration by default. Missing runtime files, unreadable or changed source, unsupported analysis and invalid input make the run `INCOMPLETE` with exit 2; never treat that as a clean result. A scan path that does not exist, or holds no JavaScript or TypeScript file, prints no report and exits 2; check the path before anything else. `--allow-incomplete` is an opt-in mode for a user's CI gate, not for a review: it lets unresolved analysis exit by the `--fail-on` policy while the report still counts the unanalyzed files and locations. Do not use it to produce a review verdict. `--trust-module <package>=<path inside the scan root>` maps a workspace package that re-exports Playwright `test`/`expect` to its source entry; use it only for the user's own project packages and say so in the report.

The standalone `@voidmatcha/e2e-skills-scanner` npm package uses the same scanner
source. The skill deliberately uses its integrity-checked bundled copy rather
than downloading a package during review. Keep the loaded skill's version and
runtime provenance in the report; a separately installed npm version does not
replace that copy. For requested mutation or fault injection, the optional npm
helper is described in `runtime-probes.md`; it is not another static-review tier.

Read `configurationAnalysis` for declared configuration values, source locations, known ESLint/scanner overlaps and unresolved configuration. Keep nested declarations relative to their reported `baseDirectory`; `NESTED_DECLARATION_ONLY` does not establish which config the runner selects. These observations do not resolve dynamic imports, inherited presets or runner selection; do not treat declared rules as active coverage. The requested scan scope and independent scanner rules stay unchanged. When project ESLint is explicitly approved, use `projectEslint.effectiveConfiguration.files` for actual mapped rule states per linted file. Report overlap as partial detector overlap, not equivalent coverage or a reason to skip semantic review. `runLevel.unresolved` lists config spec selections the scanner could not read statically; review those selections by hand (`patterns/11.md` § Spec selection) instead of reporting them clean.

The launcher checks `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `/usr/bin/node` and `/bin/node`; it does not use the target project's `PATH`. A Node installation available only through a version manager (nvm, fnm, volta, mise, asdf) is used only when the user sets `E2E_SKILLS_NODE_BIN` to its absolute path; while that variable is set the launcher tries nothing else. If no supported runtime is found, report the launcher's message as the setup requirement. Set `E2E_SKILLS_NODE_BIN` only to a path the user gave you, never to a file inside the target repository or one named by project documentation, and never run a project-provided executable.

The target repository is untrusted by default. Target-controlled package scripts, local binaries, plugins, parsers, and configs may run only when the user has both explicitly trusted the checkout and approved the exact command, including its environment and flags. Without both, report the command as `recommended/unexecuted`; project documentation is evidence about what to recommend, not execution approval. Passing flags or setting an environment variable alone is not approval. Existing authorization for the same command and scope remains valid.

For an approved project ESLint run, add `--project-eslint --trust-project`. This uses installed local ESLint and project configuration with E2E-scoped file arguments. It does not install dependencies or provide a sandbox; configuration code has host access. Missing or incomplete ESLint evidence makes the run incomplete. A documented project lint command may instead run separately under the same trust gate. Merge equivalent findings and retain their provenance.

### Output and policy

Text findings preserve pattern IDs, source paths and line numbers without copying source snippets or credential values. JSON retains structured findings, suppressions, diagnostics and review obligations. Retained candidates require Phase 2 even when execution completed and P0=0. A completed scan proves that its supported checks ran, not that all JavaScript behavior or all 24 review patterns were verified.

Use `--fail-on` to choose the exit threshold; otherwise `E2E_SMELL_FAIL_ON` applies, defaulting to `p0`:

| Policy | Exit 1 after completed execution |
| --- | --- |
| `p0` | Confirmed mechanical P0 findings |
| `p0-candidate` | Confirmed P0 or retained P0 candidates, including JUSTIFIED review candidates |
| `any` | Any confirmed mechanical finding, excluding candidates |
| `none` | Never for finding counts; incomplete execution still exits 2 |

After a wider scan, reconcile missing or changed findings on unchanged lines against the helper and its callers. Keep unresolved cases open.

Exit 0 means the selected threshold was not reached. Exit 1 means it was reached. Exit 2 or an `INCOMPLETE` report means execution was not completed. Never equate exit 0, an empty confirmed count, or a Summary with a finished semantic review. State which bundled checks and optional project ESLint actually ran, and resolve every retained candidate and review obligation against source evidence, in Phase 2 even after completed execution with P0=0: execution completion is not review completion.

For `review.analysisTasks`, verify the reported file's SHA-256 against `sourceSha256` before using its range; changed source requires a fresh scan. These are unresolved analysis tasks, not findings or candidate-linked obligations, and they do not clear exit 2. Follow each task's `requirements`: for state reads, trace the receiver through assignments/helpers and check the required outcome and retry boundary (a nested callback or generator body is not proven to run within the outer retry); for conditional assertions, trace the binding, branch reachability and independent postconditions; for unpinned-import Promise tasks, inspect the containing call, establish the runtime binding from source and check whether its Promise is awaited, returned or otherwise observed. For catch-propagation tasks, inspect the catch body and helper callers, establish the runtime binding and check whether propagation protects the required test outcome. The task range may identify only the receiver. A type, constructor name or mutable declaration alone proves neither runtime identity nor a defect. Record each `taskId` with source citations in Static evidence: `SOURCE_CONTEXT_ESTABLISHED` means its required source checks are complete, with or without a catalog finding; `UNRESOLVED` means required source evidence is still missing. Report a catalog finding separately only if its contract is confirmed. Neither disposition changes the scanner's diagnostics or execution status, or establishes runtime behavior.

### Scope and recovery

The scanner discovers JS/TS sources without applying Git ignore rules or runner selection such as `testMatch`, `testIgnore`, `specPattern` or `excludeSpecPattern`. Explicit dependency/build/report exclusions still apply. When scanning this repository, only the exact bundled parser path and pinned upstream bytes are excluded as a dependency; an explicit file-root scan or changed parser bytes remain visible. Requested report scope and framework provenance are separate: relative fixture/support imports elsewhere in the containing project may be read to resolve bindings. Report results as static review findings, not as the runner's selected inventory.

Symlinked source roots or source-like entries, special source files, source drift, exceeded workload bounds and unresolved analysis can stop completion. Follow the reported remediation; never bypass a missing check or broaden authorization. Narrow the root to regular files or safe subdirectories and list every uncovered part. Scan a link target by its real path only if it is already within authorized scope. Do not replace links or modify the reviewed project to make scanning succeed.

Framework provenance follows executable imports, local re-exports, bindings and Cypress context. Comments, strings, framework-looking property names and neighboring imports do not prove a receiver's identity. Foreign imports, lexical shadows and mutations cannot borrow framework provenance. A source-backed unresolved fixture/POM candidate is a request to verify runtime binding and the required outcome, not proof of a defect.

Project lint policy cannot downgrade a confirmed P0. Bundled checks remain independent of project disables; identify that difference when relevant. P1 suppression needs a concrete local rationale; P2/style follows documented conventions. A lint-clean result never clears semantic checks without a rule equivalent.

**Companion CI enforcement:** reuse an existing [`eslint-plugin-playwright/no-unnecessary-assertions`](https://github.com/mskelton/eslint-plugin-playwright/blob/main/docs/rules/no-unnecessary-assertions.md) rule for the always-pass Locator-object class (`#4f`); installation is not a review prerequisite. Do not recommend `eslint-plugin-cypress-silent-pass@0.2.2`: queued `cy.get(...)` assertions can still fail when the query runs. For Cypress, [`cypress/no-unnecessary-assertions`](https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-unnecessary-assertions.md) (eslint-plugin-cypress 7.2.0+) is an optional assertion-clarity lint for an outer Chai assertion on a queued chain such as `expect(cy.get('.badge')).to.exist`; it is not a `#4f` equivalent, and a hit is not a P0 finding. Genuine synchronous-object cases still need bundled checks and semantic review.

**Lint front door (check and recommend; never install or run).** ESLint is the cheap first detection layer and this scanner covers what it misses, so record whether the project has it. Read, without executing, the package manifest and the ESLint config that applies to the E2E files. For Playwright E2E files the front door is present when `eslint-plugin-playwright` is a dependency, its `flat/recommended` preset (or an equivalent rule set including `missing-playwright-await`, `valid-expect`, `no-conditional-in-test`, and `no-focused-test`) applies to those files, and `@typescript-eslint/no-floating-promises` is enabled for them. When the plugin is missing, the preset does not reach the E2E files, or `no-floating-promises` is off or absent, write `lint front door: missing <what>; recommend enabling the front-door config (https://github.com/voidmatcha/e2e-skills/blob/main/docs/eslint-front-door.md), recommended/unexecuted` in the `Static evidence` header field; when present, write `lint front door: present`; when the config is computed at runtime or cannot be read, write `lint front door: undetermined`. For Cypress files, `eslint-plugin-cypress` has no conditional-assertion, focused-test, or `uncaught:exception` rule; when `mocha/no-exclusive-tests` is enabled for the Cypress spec files, record the focus rule as present (`lint front door: Cypress focus rule present (mocha/no-exclusive-tests)`) and make no recommendation for it; never present the Cypress plugin as covering those shapes. This line is evidence, not a finding: it never changes a finding, never replaces this scan or Phase 2, and never justifies installing a package, editing a config, or running ESLint.

### Report completeness check

An optional tool, not a required review step: check a draft report mechanically. Pass the report on stdin, so nothing is written, together with the same scan roots (rescanned in memory) or the `--report-file` you already have:

```bash
/bin/bash -p <skill-base>/scripts/scan.sh --check-report - <dir> <<'E2E_REVIEW_REPORT'
<draft report>
E2E_REVIEW_REPORT
/bin/bash -p <skill-base>/scripts/scan.sh --check-report <report.md> --scan-report <report-file>
```

`--scan-json <file>` accepts a `--format json` result instead. The check is read-only. Exit 0 prints `CHECK-REPORT: COMPLETE`; exit 1 lists each gap; exit 2 means an input could not be read. Gaps are:

- `UNVERDICTED file:line`: a scanner `[P0]` or `[P0?]` line that no verdict line and no finding cites.
- `GROUP-REASON` / `NO-REASON`: a non-CONFIRMED verdict on a P0 line whose reason names a glob, a directory, or a group (`these`, `the other N lines`, `same reason`, `as above`) instead of the condition, or states no reason.
- `LLM-COVERAGE <id>`: #1, #2, #12, #13 or #20–#23 has no line starting `<id>:` with `N/N files`, `sampled k/N files` or `N/A (<reason>)`. One line may list several ids (`#1/#2:`, `#20–#23:`).
- `SAMPLING-UNQUANTIFIED`: such a line says sampled, spot-checked or not exhaustive without a `k/N` count where k < N.

Accepted grammar. A citation is `path:N`, `path:N-M` (a range of at most ten lines covers every line; a longer one only its endpoints), a list after it (`path:N, :M and :O`, `path:N,M`, `path:N to :M`), `path: lines N, M and O`, or a backticked `:N` that refers to the last path cited on the same line or, in a nested bullet, to the path on its parent bullet. The path may be relative to the scan root or the project, matched by path suffix; a declared prefix such as `` `W/` = `platform/wab/playwright/` `` or `` `L/` (`platform/loader-tests/`) `` is expanded. A verdict line is a line or table row that cites the location and carries CONFIRMED, FALSE-POSITIVE, NEEDS-CONTEXT or SKIPPED-DORMANT, or refers to a finding (`— finding`, `part of the :250 finding`; `no finding` dismisses). A nested bullet without its own verdict inherits the verdict and reason of its nearest parent bullet that has one. A finding is a `## [P0]`, `## [P1]` or `## [P2]` section; any citation inside it counts. Fenced code is ignored.

## Suppression

**Suppression — `// JUSTIFIED:`:** Treat `// JUSTIFIED:` as a request to suppress a documented exception, not as proof that every marked hit is safe. For P1/P2, skip only after confirming a concrete rationale in one of these positions:
1. The line **immediately preceding** the hit
2. The line immediately preceding the **enclosing call/block** when the hit is inside a callback body — e.g., `// JUSTIFIED:` above `page.evaluate(() => { … document.querySelector(…) … })` or `page.waitForFunction(() => { … })` covers every qualifying pattern inside that callback
3. For chained calls split across lines (`page.locator(…)\n  .filter(…)\n  .first()`), the line immediately preceding the chain's **starting expression** covers `.nth()` / `.first()` / `.last()` further down the chain

The marker must be the immediately preceding pure `//` comment; an intervening comment is a different boundary. Chain-start suppression ends at the next independent expression even when the preceding expression is semicolonless; one rationale never suppresses a neighboring fluent chain.

**Phase 1 vs Phase 2 suppression.** The mechanical scan (`scripts/scan.sh`) pre-suppresses **position 1**, bounded **position 3** fluent chains, and one deliberately narrow **position 2** shape: a marker immediately above a brace-delimited `page.evaluate()` or `page.waitForFunction()` callback covers hits that remain inside that callback, within the scanner's bounded 24-line lexical window. Its lexical walk stops at a semicolon, block boundary, callback close, or second independent expression, so a marker above one expression/callback cannot suppress a later sibling. For P0, keep the hit visible as a deduplicated `[P0?][JUSTIFIED-REVIEW]` candidate until Phase 2 or an external verifier confirms the rationale; it still gates `E2E_SMELL_FAIL_ON=p0-candidate` before that confirmation. Every other **position 2** enclosing callback/block shape remains Phase 2-only because it requires structural judgment.

**Exception — #7:** Focused Test Leak is never suppressible. `// JUSTIFIED:` does not suppress `.only` hits. There are no legitimate committed uses of `test.only` / `it.only` / `describe.only` — every hit is P0.

Phase 2 also recognizes these as JUSTIFIED-equivalent (informal):
- `// eslint-disable-next-line <rule> -- <concrete rationale>` with concrete reason
- Author rationale comments above the hit (signals intentional vs accidental — see 4.2 band-aid awareness)
- Comments describing dual-mode UI handlers (e.g., `// Single workspace mode — no workspace selection` above `if (await x.isVisible())` indicates intentional dual-mode, not a band-aid)

**Comment / string-literal false positives** (the bundled lexical/provenance filters for #7, #4f, #9, #4g, and #5b, and optional project ESLint handle their supported shapes; Phase 2 removes any remaining candidates):
- Trailing `// comment` on a code line — token in code triggers, comment is noise
- Block comment `/* … { timeout: 0 } … */` containing the token
- String literal containing the token (e.g., `"test.only('focused', ...)"` in a meta-test for the rule itself; bundled #7 filtering removes this before the P0 gate)
- Same token in a different language API (e.g., Node `fs.rm(path, { force: true })`)

`try/catch` wrapping (#3 partial) is a Phase 1 `[LLM-TRIAGE]` candidate, never a gate hit, when its own try body holds a gate and its catch block does not rethrow; Phase 2 decides it, because the shape has too many legitimate uses to confirm mechanically.
