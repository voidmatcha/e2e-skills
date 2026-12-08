# Set up e2e-skills (instructions for a coding agent)

You are a coding agent, and a user asked you to set up `e2e-skills` and review their end-to-end (E2E) tests. Follow these steps in order. Run only the commands written here, with the exact versions shown. Do not fetch anything else from the network. Do not write, move or delete files inside the user's project without asking first; the steps below install into the user's agent skill folders and read the project, nothing more.

Tell the user what you are about to run before each command, and stop and report if a step fails.

## 1. Check the prerequisites

- Node.js 22 or newer: run `node --version`. If it is older or missing, stop and tell the user; do not install Node.js yourself.
- macOS or Linux. On Windows, continue only inside WSL.
- The project uses Playwright or Cypress. Other frameworks are out of scope; say so and stop.

## 2. Detect your host

- **Claude Code**: you are running in Claude Code. Use `-a claude-code` and `--host claude` below.
- **Codex**: you are running in Codex. Use `-a codex` and `--host codex` below.
- **Another agent**: the skills CLI supports many agents. Ask the user to confirm the agent name from the [supported-agents list](https://github.com/vercel-labs/skills#supported-agents) before you install, then use `-a <agent>` and skip the `doctor` step, which checks only Claude Code and Codex.

## 3. Install the three skills

Run the line for your host. It installs `e2e-reviewer`, `e2e-debugger` and `playwright-test-generator` into your user-level skill folder, from the pinned release tag.

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.10.1 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.10.1 --skill '*' -g -a codex         # Codex
```

## 4. Verify the install

Run this from the project root:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.10.1 e2e-skills doctor --host claude --project .
```

Use `--host codex` for Codex. `doctor` is read-only: it prints a JSON report on stdout and a short summary with numbered next steps on stderr. Show the user the summary. Exit 1 means something it checked is missing or different; report the named items. Test generation needs a one-time project setup that `doctor` describes; do not run it unless the user asks for test generation.

The new skills load in a new agent session. If your host does not pick them up in this session, tell the user to start a new session and ask again.

## 5. Scan the E2E folder (read-only)

Find the folder that holds the E2E specs (for example `tests/e2e`, `e2e` or `cypress/e2e`). If more than one is plausible, ask the user which one. Leave out example, demo and template folders. Then run:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.10.1 e2e-skills scan <e2e-folder> --format text
```

The scan does not execute tests or install the project's packages. Exit 1 means it found a confirmed critical (P0) problem; `INCOMPLETE` means part of the code was not analysed, not that tests failed. Show the user the Status and Next lines and the confirmed findings.

## 6. Offer a review

Ask the user whether to review the folder with `e2e-reviewer`. If they agree, ask in plain language, for example:

```text
Review my Playwright tests in <e2e-folder> with e2e-reviewer.
```

The reviewer is read-only by default. It reports each problem with its severity, `file:line`, evidence and a fix, and asks when the intent is unclear. Apply fixes only after the user asks for them.

For everything else (the plugin route, troubleshooting, test generation setup), see the [installation guide](docs/installation.md) and the [README](README.md).
