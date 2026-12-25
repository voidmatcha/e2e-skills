# Set up e2e-skills (instructions for a coding agent)

You are a coding agent, and a user asked you to set up `e2e-skills` and review their end-to-end (E2E) tests. Follow these steps in order. For installation and the first diagnosis (steps 1 to 5), run only the commands written here, with the exact versions shown, and do not fetch anything else from the network. Once the installed `e2e-reviewer` is loaded (step 6), follow its own instructions: the local, read-only checks it needs (listing and reading files, running its bundled scanner when a scan is requested, writing a temporary report outside the project) are allowed; running project tests, installing packages or editing files still needs the user's request. Do not write, move or delete files inside the user's project without asking first; the steps below install into the user's agent skill folders and read the project, nothing more.

Tell the user what you are about to run before each command. Do not treat every nonzero exit as an installation failure. Use the outcome rules below; stop on a failed install or an unreadable diagnostic report, and report any execution error without claiming setup or review succeeded.

## 1. Check the prerequisites

- Node.js 22.20 or newer: run `node --version`. The pinned skills CLI and the `doctor` check need 22.20+; the scanner alone needs 22+. If it is older than 22.20 or missing, stop and tell the user; do not install Node.js yourself.
- macOS or Linux. On Windows, continue only inside WSL; the experimental native path covers the standalone npm scanner only.
- The project uses Playwright or Cypress. Other frameworks are out of scope; say so and stop.

## 2. Detect your host

- **Claude Code**: you are running in Claude Code. Use `-a claude-code` and `--host claude` below.
- **Codex**: you are running in Codex. Use `-a codex` and `--host codex` below.
- **Another agent**: the skills CLI supports many agents. Ask the user to confirm the agent name from the [supported-agents list](https://github.com/vercel-labs/skills#supported-agents) before you install, then use `-a <agent>` and skip the `doctor` step, which checks only Claude Code and Codex.

## 3. Check for existing copies, then install

Installing over an existing copy can replace it: the skills CLI may overwrite a skill folder of the same name without asking when it runs under an agent, so check first.

- **Claude Code or Codex**: run the `doctor` command from step 4 now, before installing. It is read-only, and it exits 1 when skills are missing, which is expected here. In its JSON, look at the status of each `e2e-reviewer`, `e2e-debugger` and `playwright-test-generator` entry:
  - `FOREIGN_OR_MODIFIED` for any of them: a copy from another release or with local edits is there. Stop, show the user its path and status, and do not run `skills add`. If the user wants to replace it, they move that folder away themselves first, or use the installer, which refuses to overwrite a differing copy: `npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills install --host <claude|codex> --dry-run`, then without `--dry-run`.
  - `CURRENT` for all three: this release is already installed; skip the install and continue with step 4.
  - Otherwise (`MISSING` or an optional skill absent, and none `FOREIGN_OR_MODIFIED`): nothing to protect; install below.
- If `doctor` reports the skills as provided by the Claude Code plugin, do not install them again: Claude Code would load each skill twice.
- **Another agent**: `doctor` does not check it. List the agent's skill folder (for example `ls -la ~/.agents/skills`). If a folder named `e2e-reviewer`, `e2e-debugger` or `playwright-test-generator` already exists, stop and ask the user before installing.

Then run the line for your host. It installs `e2e-reviewer`, `e2e-debugger` and `playwright-test-generator` into your user-level skill folder, from the pinned release tag.

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a codex         # Codex
```

## 4. Verify the install

Run this from the project root (the same command as the pre-install check in step 3):

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills doctor --host claude --project .
```

Use `--host codex` for Codex. `doctor` is read-only: it prints a JSON report on stdout and a short summary with numbered next steps on stderr. Show the user the summary and inspect the JSON, not just the exit code or overall readiness. Exit 1 means something it checked is missing or different; report the named items and route them by capability:

When the report includes `capabilities`, use `capabilities.review.blockers` for review setup and `capabilities.generation.blockers` only for generation. `FILES_READY` means the installed files and scanner runtime passed their checks, not that the current session loaded the skill; `session` remains `UNKNOWN`. Older scanner releases omit these fields: apply the individual checks below instead.

When present, inspect `session_configuration.checks` as well. It reports observed Codex skill enable/disable rules and Claude plugin switches, with their source file and scope; unreadable or invalid settings require inspection. `CHECK_REQUIRED` is a diagnostic about those files, not proof that the running session is disabled. Project trust, parent project settings, CLI/profile overrides and managed settings can change what applies. A disabled generator alone does not prevent review; resolve observations affecting `e2e-reviewer`, its plugin or unreadable shared configuration before invoking it. Do not change configuration automatically.

`session_configuration.required_probes` lists checks that `doctor` has **not run**. In the current host session, verify the reviewer is available, load the installed skill and record its actual path, then perform the requested read-only review and retain the scan status and limitations. For generation, separately verify the official planner/generator roles, MCP tools, approvals and browser startup. `NO_OBSERVED_BLOCKERS`, `FILES_READY` and a successful server check do not prove these session checks passed. Report any runtime probe that cannot be completed as unresolved; do not replace `UNKNOWN` with a ready claim from configuration files alone.

- Missing generation-only setup does not block review. Missing official Playwright agents, project MCP setup, browser readiness or session tool approval affect generation; continue with the read-only scan and review. Do not run generation setup unless the user asks for test generation.
- A missing or rejected scanner runtime blocks the scan, not the review: `e2e-reviewer` reads the source itself and runs the scanner only for a scan, a CI check or a full audit. `doctor` still lists the runtime under `capabilities.review.blockers`. Inspect `scanner_node`, report its next steps, and say in the review that no scan was run. Do not claim that a successful `node --version` proves the bundled scanner can find Node.js. Do not edit shell profiles or install a runtime automatically.
- A missing, disabled, unreadable or unexpected reviewer copy blocks invoking that skill until resolved. Report the exact path and status; do not overwrite, move or delete an existing copy yourself. An unrelated missing generator or debugger does not prevent a review with a verified reviewer.
- Warnings and UNKNOWN session readiness are not by themselves failures. Check whether this session can actually load `e2e-reviewer`; `doctor` cannot prove that.

If the host cannot load the newly installed reviewer in this session, finish the read-only scan when possible, then use the continuation instructions in step 6. Do not substitute an unverified review for invoking the installed skill.

## 5. Scan the E2E folder (read-only)

Find the folder that holds the E2E specs (for example `tests/e2e`, `e2e` or `cypress/e2e`). If more than one is plausible, ask the user which one. Leave out example, demo and template folders. Then run:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan <e2e-folder> --format text
```

The scan does not execute tests or install the project's packages. Show the user the Status and Next lines, confirmed findings and coverage limitations.

- Exit 1 with confirmed findings is a successful scan result, not a setup failure. Continue to review the findings in source context.
- `INCOMPLETE` means part of the code was not analysed. If a report was produced, continue only within the reviewer's coverage and reporting rules, explicitly listing the omitted files or analysis limitations. Preserve INCOMPLETE in the final report; a bounded review does not turn it into a clean or complete scan.
- If the scanner could not start, crashed, or produced no usable report, report the execution error and continue with the source review in step 6. Do not interpret an empty result as no findings.

## 6. Continue the requested review

If the user already requested a review, continue without asking again. Invoke the available `e2e-reviewer` skill for the selected folder, following its source-reading, verification and coverage rules. If the user requested installation only, report setup and scan results and offer a review without starting it.

If a new session is required, state that installation and scanning do not mean the review is complete. Provide a copyable continuation prompt with the actual absolute project and E2E folder paths, detected host, installed release, completed steps, scan status and unresolved limitations. Include the original read-only scope; omit credentials and private file contents. For example, replace every placeholder before showing:

```text
In <absolute-project>, use e2e-reviewer to review <absolute-e2e-folder> read-only. The previous session installed e2e-skills <release> for <host> and completed <steps>. Scanner status: <status>; unresolved limitations: <limitations>. Verify that the installed skill is available and follow its required checks. Do not reinstall unless needed; do not modify files or run project tests without my request.
```

The reviewer is read-only by default. It reports each problem with its severity, `file:line`, evidence and a fix, and asks when the intent is unclear. Apply fixes only after the user asks for them.

For everything else (the plugin route, troubleshooting, test generation setup), see the [installation guide](docs/installation.md) and the [README](README.md).
