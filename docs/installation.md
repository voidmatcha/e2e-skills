<!-- SPDX-License-Identifier: Apache-2.0 -->
# Install e2e-skills for Claude Code, Codex and other agents

This guide installs the three `e2e-skills` agent skills for Playwright and Cypress E2E testing (`e2e-reviewer`, `e2e-debugger` and `playwright-test-generator`) and sets up test generation. To compare them with other skills first, see [which skills help with Playwright and Cypress E2E testing](claude-code-codex-skills-for-playwright-cypress.md).

The standalone npm scanner accepts local drive paths on native Windows. This is experimental: CI installs it on Windows Server x64 and runs a small scan, and larger projects are untested there. Use a compatible WSL distribution with the project inside the WSL filesystem for the bundled shell scripts. It excludes network shares, device paths and alternate data streams.

## Install only the reviewer

If you already have tests, choose one host. This installs the reviewer and its bundled scanner. It does not install the generator or debugger.

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill e2e-reviewer -g -a claude-code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill e2e-reviewer -g -a codex
```

Start a new session and ask “Use e2e-reviewer on tests/checkout.spec.ts. Which broken outcomes would still pass?” If you use the marketplace plugin, skip this installation. If you see different results across sessions, run [doctor](scanner-cli.md#unified-cli) and compare the paths, versions and duplicate-copy warnings before changing anything. A missing generator or debugger is expected for a reviewer-only installation.

## Recommended setup

- **Install the skills.** Run the [skills CLI command](../README.md#install-the-skills) for your agent: `npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a claude-code` (Claude Code), `-a codex` (Codex) or `-a <agent>` for another agent. The skills CLI installs into 50+ agents; `e2e-skills` is tested on Claude Code and Codex. It needs Node.js 22.20+.
- **Why the tag.** The `#v3.12.0` ref installs that release tag rather than the moving `main` branch, so the copies match the pinned scanner and `e2e-skills doctor` reports them as current. When you update, change the tag and the scanner version together.
- **Existing copies.** The skills CLI may replace an existing skill folder of the same name. If you have a copy you changed, run `e2e-skills doctor` first (see [CLI installer](#cli-installer)), or use the installer, which refuses to overwrite a differing copy.
- **All agents at once.** `-g --all` installs for every supported agent, but it creates a dot-directory in your home folder for each of the 50+ agents and reports failures for agents without global installs.
- **What works where.** Reviewing tests (`e2e-reviewer`) and fixing a failing test (`e2e-debugger`) work in any agent the CLI installs into. Test generation needs Claude Code or Codex plus a one-time project setup: run `npx --no-install playwright init-agents --loop=claude` (or `--loop=codex`) in your Playwright project and approve its MCP server, as [Manual generator setup](#manual-generator-setup) below describes.
- **Alternatives.** The [e2e-skills installer](#cli-installer) installs the three skills for the selected host and, when a project is supplied, prepares the official Playwright agents and project MCP configuration. The [plugin marketplaces](#plugin-install) install the same skills as a Claude Code or Codex plugin.

After installation, check the setup with `e2e-skills doctor` (see [CLI installer](#cli-installer)), or with the follow-up command the installer prints when you supply a project. The check reports installation, the MCP server's tools, the tools in your current agent session and tool approval separately. If it says a restart is needed, restart the agent yourself, trust the project and approve the MCP server, then ask the agent to check again in the new session. Generation works only when the agent session shows the `generator_write_test` tool. Installation does not create your application, its API or database, install project dependencies or browsers, or run tests.

The installer requires Node.js 22.20+ with npm and npx at standard system or Homebrew locations. Node.js 24 LTS is recommended. Project setup also requires Playwright already installed in the project or workspace, plus an existing playwright.config.* file. It stops on conflicting configuration instead of overwriting it. Review the checkout and proposed project command before execution.

The reviewer includes its Node scanner and pinned TypeScript parser. Scanning, including the check after generation, requires Node.js 22+ at a standard system or Homebrew location (`/opt/homebrew/bin/node`, `/usr/local/bin/node`, `/usr/bin/node` or `/bin/node`), or at the absolute path in `E2E_SKILLS_NODE_BIN` for a version-manager install such as nvm (`export E2E_SKILLS_NODE_BIN="$(node -p process.execPath)"`); `e2e-skills doctor` checks it; it does not require ripgrep, ast-grep or Python. See the [scanner prerequisites](../skills/e2e-reviewer/references/scanner-workflow.md#phase-1-mechanical-scan).

When no Node.js 22+ is at those paths and `E2E_SKILLS_NODE_BIN` is unset or unusable, `e2e-skills doctor` looks read-only in the usual version-manager folders under your home directory (nvm, fnm, volta, mise and asdf). It considers only a release folder named 22 or newer whose real file is a regular executable owned by you or root that group and other users cannot write, runs only `--version` on it, and prints the exact line to add to your shell profile, for example `export E2E_SKILLS_NODE_BIN="<home>/.nvm/versions/node/v24.1.0/bin/node"`, with `<home>` spelled out as the absolute path of your home directory. It never sets the variable; start your agent from a new shell after adding it. When the scanner itself cannot find Node.js, its exit 2 (INCOMPLETE) message names any older `node` it found at a standard path and points to `e2e-skills doctor`.

Platform notes for the scanner (`/bin/bash -p .../scan.sh`):

- Ubuntu and Debian: the distribution `nodejs` package can be older than 22 (Ubuntu 24.04 ships 18.19), and the scanner then stops with INCOMPLETE. Install Node.js 22+ at `/usr/local/bin/node` or `/usr/bin/node` (for example from the official Node.js binaries), or point `E2E_SKILLS_NODE_BIN` at a version-manager install.
- Alpine: there is no `bash` by default; running the scanner then fails with `/bin/bash: not found` (exit 127). Install it with `apk add bash`. Running `scan.sh` with `sh` is not supported.
- NixOS: there is no `/bin/bash`, so the bundled scripts do not run as shipped. Use a container or a distribution with `/bin/bash`.
- macOS 12 and older: these do not ship `realpath`; the scanner no longer needs it. It has not been tested on macOS 12 itself, and you still need a Node.js 22+ build that runs there.
- Without `python3`, the reviewer's optional page-object lookup helper is skipped; the review continues with manual checks.

The installer and the runtime probe runner also use Node.js.

After this setup, do not repeat the manual steps below. They are alternatives for users who want to run the commands themselves or troubleshoot configuration.

## Plugin install

Instead of the skills CLI, you can install the same three skills as a plugin. Claude Code:

```text
/plugin marketplace add voidmatcha/e2e-skills
/plugin install e2e-skills@voidmatcha
```

Codex:

```bash
codex plugin marketplace add voidmatcha/e2e-skills
codex plugin add e2e-skills@voidmatcha
```

Pick one method per host. Plugin skills are namespaced, so a plugin install plus a skills CLI or installer copy loads each skill twice. `doctor --host claude` reads plugin skills as installed and tells you not to run `install` as well. The plugin does not set up test generation; follow [Manual generator setup](#manual-generator-setup).

## Direct installer commands

```bash
git clone --branch v3.12.0 --depth 1 https://github.com/voidmatcha/e2e-skills.git
cd e2e-skills
bash install.sh --host codex --project /path/to/playwright-project
```

Use `--host claude` for Claude Code. `--project` names the directory containing playwright.config.*. Omit it to install only the three skills. Add `--dry-run` to preview changes without executing installers or project code.

## CLI installer

The npm CLI installs the same skills without a repository clone. Preview the changes, then install and diagnose the selected host:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills install --host codex --project /path/to/playwright-project --dry-run
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills install --host codex --project /path/to/playwright-project
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills doctor --host codex --project /path/to/playwright-project
```

Use `--host claude` for Claude Code. Installation reuses the host installer described above; it does not create a project or install its dependencies or browsers. The default `doctor` checks project and user agent registrations and MCP configuration, returning candidate paths, missing requirements and next steps without executing project code. With `--project`, it also lists the `playwright.config.*` files it finds (in a monorepo, candidates in subdirectories) with their owning package, names a missing `e2e-reviewer` as the step the generator's scanner gate needs, and reports whether `eslint-plugin-playwright` is listed as an optional recommendation; it reads these files as data and never loads the config. A discovered registration is `PRESENT_UNVERIFIED`: active-session tools and approvals remain unknown.

Existing skill copies must match the package exactly. Older versions and local edits are preserved and stop installation; the error names the installed and bundled versions. `doctor` reports such a copy as `FOREIGN_OR_MODIFIED` with its `installed_version` and `bundled_version`: the host still loads it, and to replace it with the bundled copy you move its directory away, then run `install` again.

`doctor` prints its JSON report on stdout, then a short plain-language summary on stderr: one line per skill, what test generation still needs, and the numbered next steps. Piping stdout to a JSON tool is unaffected. If you installed the Claude Code plugin instead of the skill copies, `doctor --host claude` reads the plugin's skills as installed (`plugin_skills` in the JSON) and tells you not to run `install` as well, because Claude Code would load each skill twice. A plugin whose skill version differs from this package, or that is disabled in `enabledPlugins`, is not counted as providing the skill (the first is a requirement that says to update the plugin). A copy installed with the README `skills add ... -a claude-code` command (only `~/.claude/skills`) is complete for Claude Code too; `doctor` does not ask for the Codex path `~/.agents/skills` then, and marks it with `satisfied_by` in the JSON. In the summary `~` stands for your home directory, except inside the quoted command, which keeps the full path so you can copy it.

The `playwright-debugger` and `cypress-debugger` skills were removed from the bundle. Neither the installer nor `doctor` deletes a copy left by an older install: the installer prints a warning for each one, and `doctor` lists it as a `REMOVED_SKILL_COPY` warning without changing its exit status. Remove such a copy yourself if you no longer use it, for example `npx --yes skills@1.5.21 remove playwright-debugger -g`. To debug and safely fix a failing test, use `e2e-debugger`, which includes the [failure-handling rules](test-authoring-memo.md#failure-handling) without instruction-file setup; for a test made green by weakening it, use `e2e-reviewer`.

The doctor JSON has `capabilities.scan`, `capabilities.review` and `capabilities.generation`, each with `status`, `blockers` and `session`. `FILES_READY` checks the files and runtime only; active-session loading remains `UNKNOWN`. Missing generation setup does not block a verified reviewer. Review blockers include an unavailable scanner runtime, a missing or modified reviewer, and conflicting reviewer copies. Same-version plugin copies are checked by content, not just version. The `session_configuration` section records observed enable/disable rules, invalid or unreadable configuration paths and explicit `NOT_RUN` runtime probes; it does not attest the active session. Restart only when the session cannot load the installed skill or a configuration change requires it; carry the project, E2E folder, host, release, completed steps and limitations into the next session as described in [SETUP.md](../SETUP.md).

For a trusted project, explicitly add `--check-server` to `doctor` to start the configured MCP server and check `initialize` and `tools/list`. That check executes project code; it does not invoke MCP tools, launch a browser or run tests. A successful server check does not prove active-session readiness. Complete host restart, project trust and tool approval yourself where needed.

The same entry point forwards `scan PATH` to the existing scanner and `check ...` to the existing discovery, binding and probe CLI. These commands do not install skills or configure MCP. The existing `e2e-skills-scan` and `e2e-skills-check` commands remain available.

## Optional memo and failure policy

The [test-authoring memo](test-authoring-memo.md) and the [test-failure policy](test-failure-policy.md) are optional. They are not installed by `install` and not checked by `doctor`.

**When the generator offers the memo.** `playwright-test-generator` pastes the memo text into every planner and generator prompt it delegates, so generation does not depend on an instruction file. It offers to add the memo to an instruction file only when the requested feature has a server write or optimistic UI and the target file has neither the `# Test authoring notes` heading nor an `<!-- e2e-skills:test-authoring-memo` marker. The target is the E2E test directory's `CLAUDE.md` in Claude Code and the project root `AGENTS.md` in Codex. It writes only after you say yes. See the [generator setup guide](../skills/playwright-test-generator/references/setup-guide.md) for the exact wording.

**Adding it yourself.** To add the memo, copy the [memo block](test-authoring-memo.md#the-memo) into your project's `AGENTS.md` (Codex) or `CLAUDE.md` (Claude Code), keeping existing instructions, or insert it from the project directory (Node.js 22+). Use `--host claude` for `CLAUDE.md` and `--dry-run` to preview; the command writes the memo, not skills:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills guidance --host codex --project . --memo
```

The full options are below. To write them into a project's `CLAUDE.md` or `AGENTS.md` without pasting by hand, ask for them explicitly:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills guidance --host claude --project /path/to/project --memo --policy --dry-run
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills guidance --host claude --project /path/to/project --memo --policy
```

`--memo`, `--policy` or both are required. `--host claude` writes `CLAUDE.md` and `--host codex` writes `AGENTS.md` in the `--project` directory, creating the file if it is missing. Each text is inserted unchanged between two HTML comments, such as `<!-- e2e-skills:test-authoring-memo sha256=... -->` and `<!-- /e2e-skills:test-authoring-memo -->`. A new instruction file and its blocks are `CREATED`; a new block in an existing file is `ADDED`. A rerun leaves a matching block alone (`CURRENT`) or replaces the owned block, including its opening hash marker, when it differs (`UPDATED`). Content outside the owned block is preserved. The command refuses a symlinked, hard-linked or non-regular instruction file and malformed markers, and writes nothing in that case. `--dry-run` prints the JSON report, including the text it would insert, and writes nothing; the statuses in a dry-run report describe what a real run would do. After the JSON, one line on stderr says in plain words whether the file was created, updated, left unchanged or, in a dry run, not written.

## First Playwright project

If the project has no Playwright runner or configuration, follow the [official initial setup](https://playwright.dev/docs/intro) using its existing package manager. Review and authorize dependency installation, browser downloads and generated files separately; the generator skill does not perform this setup automatically. Confirm the project-native test command, Playwright configuration, required browsers and approved local development stack before rerunning `bash install.sh --host codex --project /path/to/playwright-project` (use `--host claude` for Claude Code).

A configured project with no spec files can generate its first tests; missing specs alone do not block generation. See the [generator setup guide](../skills/playwright-test-generator/references/setup-guide.md) for the separate runner, session-tool and execution requirements.

## Optional project lint

The bundled reviewer scanner does not require project ESLint configuration or rules. It uses its bundled checks and does not download ESLint. If compatible project lint is unavailable, report the optional ESLint stage as skipped, rather than claiming the generated tests are lint-clean; the scanner gate still applies.

For additional checks, consider [eslint-plugin-playwright](https://github.com/playwright-community/eslint-plugin-playwright) and its recommended configuration, scoped to your Playwright tests. `doctor --project` reports whether it is listed. Installing it or modifying existing lint configuration requires a separate setup decision; the generator does neither automatically. Preserve existing project lint rules.


Before running project lint, inspect the existing scripts, lint and test configuration, fixtures and project conventions. Run only an explicitly approved command in a trusted checkout, with its environment and flags recorded. Project documentation is not execution approval; otherwise report it as `recommended/unexecuted`.

Merge equivalent lint and reviewer results into one finding with both sources. Follow stronger safe project conventions, but keep semantic findings even when lint passes. P0 safety takes precedence; suppress P1 only with a concrete justification, and use documented project conventions for P2/style. Do not copy P0/P1 patterns from existing tests or install, scaffold or rewrite lint configuration without a separate request.

Bundled checks cover mechanical issues such as missing awaits, focused tests, Locator truthiness and arbitrary waits; the [pattern catalog](e2e-test-smells.md) describes their scope. Test intent, authentication preconditions and proof of backend effects still need semantic review. The local checks are independently implemented; upstream lint rules are references and optional additional enforcement.

## Diagnose the configured server

The normal installer prints this follow-up command when a project is supplied:

```bash
bash install.sh --host codex --project /path/to/playwright-project --check
```

Use `--host claude` for Claude Code. `--check` skips global installation and installer writes. It starts the installer-configured local Playwright MCP server and performs only `initialize` and `tools/list`: no tool calls, browser launch or tests. Starting the server executes project code and configuration, so use a trusted project and authorize the exact command before execution.

A successful check verifies the server's advertised tools, including `generator_write_test`; it does not prove the active host session exposes them or that host approval is complete. Treat session tools and approval as unknown until checked in that session. A missing tool alone does not identify an approval problem. Do not bypass trust or approval, edit global configuration, or restart the host automatically to resolve it.

## Manual generator setup

If you installed only the skills or plugin, run the steps below yourself. With a skills CLI install you can use the [e2e-skills installer](#cli-installer) with `--project` instead; with the Claude Code plugin, prefer the manual steps, because the installer also copies the skills and Claude Code would then load each one twice. The generator skill itself installs nothing and changes no agent or MCP configuration.

### Claude Code

In your trusted existing Playwright project root, follow the [official Playwright Test Agents setup](https://playwright.dev/docs/test-agents#getting-started): run `npx --no-install playwright init-agents --loop=claude`. In Playwright 1.62 it loads `playwright.config.*`, writes `.claude/agents/playwright-test-planner.md`, `playwright-test-generator.md` and `playwright-test-healer.md`, and writes `.mcp.json` with a `playwright-test` server (`npx playwright run-test-mcp-server`). It replaces an existing `.mcp.json` instead of merging it, so back up other servers first; the installer merges instead. Review the generated files, restart Claude Code in the project and approve the `playwright-test` MCP server. Unlike our installer, `init-agents` also writes `specs/README.md` when `specs/` is missing and a `seed.spec.ts` in the test directory when no seed test exists.

### Codex

`playwright-test-generator` works only with a session-wide `playwright-test` MCP server. In your trusted project root, run `npx --no-install playwright init-agents --loop=codex`, following the [official Playwright Test Agents setup](https://playwright.dev/docs/test-agents#getting-started). In Playwright 1.62 it writes `.codex/agents/playwright_test_planner.toml`, `playwright_test_generator.toml` and `playwright_test_healer.toml`; each declares `playwright-test` only inside its own agent file, and the command writes no `.codex/config.toml`. Then configure a session-wide `playwright-test` MCP entry in trusted-project `.codex/config.toml` or user `~/.codex/config.toml`, for example:

```toml
[mcp_servers.playwright-test]
command = "npx"
args = ["--no-install", "playwright", "run-test-mcp-server"]
required = true
```

Restart Codex in the project and approve the server. The installer with `--project` prepares the project entry instead.

The required server exposes `generator_write_test`. The general-purpose [Playwright MCP](https://github.com/microsoft/playwright-mcp) browser server is not a substitute. See the [generator setup steps](../skills/playwright-test-generator/SKILL.md#4-not-set-up) for exact requirements. Missing setup makes the generator show the guide and stop.

## Ready to generate

The `playwright-test` MCP server must expose `generator_write_test` in the active session. Ask the agent to generate coverage for a local project. It checks the project, test command and scenario-used services in the approved local development environment before browser work. Approve the exact project command before it runs; credentials and shared or production environments are not used. If configuration or safe execution cannot be established, it reports the missing requirement and stops.

Reuse an existing approved local dev server and its real test backend or mocks; no new mock server or deployment is required. Check only scenario-used services. Read-only scenarios need no reset; writes require isolated test data and cleanup/reset. The full behavior is defined by the [generator contract](../skills/playwright-test-generator/SKILL.md).

## Manual Claude Code checkout

Keep the checkout outside `~/.claude/skills/`, then link each public skill directory. The clone is pinned to the release tag, like the skills CLI command, so `doctor` reports the linked copies as current; to update, clone the new tag into a fresh directory.

```bash
(
git clone --branch v3.12.0 --depth 1 https://github.com/voidmatcha/e2e-skills.git "$HOME/.claude/e2e-skills" || exit 1
mkdir -p "$HOME/.claude/skills" || exit 1

skip_link=
for skill in playwright-test-generator e2e-reviewer e2e-debugger; do
  if [ -e "$HOME/.claude/skills/$skill" ] || [ -L "$HOME/.claude/skills/$skill" ]; then
    echo "Already exists, nothing linked: $HOME/.claude/skills/$skill" >&2
    skip_link=1
  fi
done

if [ -z "$skip_link" ]; then
  for skill in playwright-test-generator e2e-reviewer e2e-debugger; do
    ln -s "$HOME/.claude/e2e-skills/skills/$skill" "$HOME/.claude/skills/$skill" || exit 1
  done
else
  exit 1
fi
)
```

If any of the names already exists under `~/.claude/skills/`, the commands print that path, return a nonzero status and link nothing, so an existing skill is never replaced and no link is nested inside it. Run `/skills` in Claude Code and confirm all three names appear.
