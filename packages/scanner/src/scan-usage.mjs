// SPDX-License-Identifier: Apache-2.0
// User-facing usage for the scan contract: `e2e-skills scan` and the installed scan.sh.
// The development-mode help stays in cli.mjs.
export const SCAN_HELP = `Usage: e2e-skills scan PATH [--format json|text] [--fail-on none|any|p0|p0-candidate] [--allow-incomplete] [--priority]
       [--verbose] [--trust-module <specifier>=<path>]... [--report-file <new-file>] [--project-eslint --trust-project]
Statically scans Playwright and Cypress tests under PATH without running tests or browsers.
The installed skill's scan.sh takes the same flags; it defaults to PATH . and --format text.
--format text prints the readable report; the default is JSON.
Exit 0: the --fail-on policy was not reached; 1: it was; 2: INCOMPLETE, some code was not analysed,
or nothing to scan (PATH does not exist or holds no JavaScript or TypeScript file).
--fail-on (default p0, or E2E_SMELL_FAIL_ON): p0 gates confirmed P0 findings, p0-candidate also gates
P0 candidates, any gates every confirmed finding, none only reports.
--allow-incomplete (CI): unresolved analysis no longer forces exit 2; that code is NOT checked and the
report counts it. Missing inputs and source-integrity failures still exit 2.
--priority orders findings for review without filtering them; JSON adds a score and rank.
JSON review options (the full scan and process exit stay unchanged):
--explain adds pattern guidance and next steps for diagnostic codes.
--changed-lines FILE:START-END selects finding anchor lines for a separate gate. Repeat for multiple ranges.
--review-call NAME adds advisory checks for direct calls with this name. Repeat for more names.
--previous-review reads prior scan JSON on stdin and marks repeated findings on unchanged files.
--verbose lists every hit in the text report. --report-file writes the full text report to a new file.
--trust-module follows a workspace package import to one source file inside PATH.
--project-eslint --trust-project runs the project's installed ESLint with its configuration (executes project code).
LLM-TRIAGE findings and P0 candidates are unconfirmed; review them with the e2e-reviewer skill.
`;

// Short form printed after a scan argument mistake.
export const SCAN_USAGE = `Usage: e2e-skills scan PATH [--format json|text] [--fail-on none|any|p0|p0-candidate] [--allow-incomplete]
       (installed skill: scan.sh PATH with the same flags)
Example: e2e-skills scan tests/ --format text
Run with --help for every option.
`;
