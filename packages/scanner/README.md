# e2e-skills scanner

**Find Playwright and Cypress tests that can pass when the feature is broken.**

- Static scan: reads your test source and never runs your tests or a browser.
- Reports confirmed P0 findings and candidates for an LLM or a human to review.
- Node.js 22+, no Python.
- Part of [e2e-skills](https://github.com/voidmatcha/e2e-skills), the Agent Skills bundle for Playwright and Cypress test work.

## Quick start

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.10.3 e2e-skills scan path/to/tests --format text --fail-on p0 --allow-incomplete
```

`INCOMPLETE` means some code was not analysed: exit 0 with `INCOMPLETE` is not a clean result. The text report groups causes under **Why incomplete** and lists locations under "Unresolved analysis"; `--format json` adds `incompleteSummary` and retains all locations under `execution.diagnostics`. Terms are explained in the [glossary](https://github.com/voidmatcha/e2e-skills/blob/main/docs/scanner-cli.md#glossary).

If `npx` fails with `ETARGET` ("with a date before"), your `.npmrc` sets `min-release-age`; prefix the command with `npm_config_min_release_age=0`.

## Example

A spec with `expect(page.getByRole("status")).toBeTruthy()` passes whatever the page shows, because a Locator object is always truthy:

```text
[P0][CONFIRMED] #4f Static finding (1 hit)
  Pattern: #4 Vacuous / Retry-Weakening Assertions
  Check: #4f truthiness assertion on a Locator or element object, which always exists
  "counter.spec.ts":7: #4f

[P1?][LLM-TRIAGE] #4c-4e Static candidate (1 hit)
  Pattern: #4 Vacuous / Retry-Weakening Assertions
  Check: #4c-4e state or content read once, then asserted without retrying
  "counter.spec.ts":12: #4c-4e

[P1?][LLM-TRIAGE] #10c Static candidate (1 hit)
  Pattern: #10 Flaky Test Patterns
  Check: #10c accessible name matched as a substring, not exactly
  "counter.spec.ts": 1 hit, line 5: #10c

Summary: 3 total hit(s), 1 P0, 0 P1/P2 heuristic, 2 LLM-triage, 0 P0 candidate; 3 AST-origin hit(s), canonical retained findings.
```

The `Pattern:` line names the pattern each ID belongs to and the `Check:` line says what a lettered sub-ID such as `#4f` looks at; the [pattern catalog](https://github.com/voidmatcha/e2e-skills/blob/main/docs/e2e-test-smells.md) explains each one and its fix. `[P0][CONFIRMED]` marks a mechanically confirmed code pattern, such as a vacuous assertion; review the rest of the test before concluding that the whole test checks nothing. `LLM-TRIAGE` marks an unconfirmed candidate to confirm or reject with the `e2e-reviewer` skill or by hand.

## Exit codes

- `0`: the `--fail-on` policy was not reached.
- `1`: the policy was reached (by default, any confirmed P0).
- `2`: `INCOMPLETE` (some code was not analysed) or an input error.

## Options

- `--format json|text`: JSON is the default; `text` is the readable report.
- `--fail-on none|any|p0|p0-candidate`: what fails the run (default `p0`).
- `--allow-incomplete`: for CI, unresolved analysis no longer forces exit 2 (that code is not checked).
- `--priority`: add a 0–1 score and rank to each JSON finding, or list text findings in score order.
- `--report-file <new-file>`: write the full text report to a new file.

### Prioritizing large candidate lists

Use `--priority` to decide which candidates to review first. It orders but never filters findings; every candidate still needs review. In one historical prototype sweep, the top 20% held about 84% of confirmed cases. That result does not validate the shipped implementation, whose ranking quality has not been remeasured for 3.10.0. Scores are not calibrated probabilities or verdicts for individual findings.

Default JSON reports add `sourceHashes` in 3.10.0, independently of `--priority`. Each entry identifies the cached bytes of a selected source file; imported context and configuration are not a complete dependency receipt.

Run `e2e-skills scan --help` for the rest.

## Other commands

- `e2e-skills install --host codex|claude`: install the e2e-skills Agent Skills for a host.
- `e2e-skills doctor --host codex|claude`: read-only check of installed skills, registrations and MCP configuration. JSON on stdout, a short summary with next steps on stderr.
  The `capabilities` object separates scan, review and generation file readiness (`FILES_READY` or `BLOCKED`, with named `blockers`). Missing generation setup does not block review. `session: UNKNOWN` still requires checking that the running host can load the skill; restart only if needed. Aggregate exit codes remain unchanged.
- `e2e-skills --version`: print the package version.
- `e2e-skills guidance --host codex|claude --project PATH --memo --policy`: opt-in test-authoring memo and failure policy; `--memo`, `--policy`, or both are required.
- `e2e-skills check`: evidence-backed assertion and POST probes on a trusted project.

## Links

- [Full CLI reference](https://github.com/voidmatcha/e2e-skills/blob/main/docs/scanner-cli.md)
- [Repository](https://github.com/voidmatcha/e2e-skills)
- License: [Apache-2.0](https://github.com/voidmatcha/e2e-skills/blob/main/LICENSE)
