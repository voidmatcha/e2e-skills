<!-- SPDX-License-Identifier: Apache-2.0 -->
# Install e2e-skills for Claude Code, Codex and other agents

Install all three skills below or [compare them first](claude-code-codex-skills-for-playwright-cypress.md).

## Recommended setup

Run one command for your agent (Node.js 22.20+), then start a new session:

```bash
npx --yes skills@1.12.2 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a claude-code
npx --yes skills@1.12.2 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a codex
```

- **Only the reviewer:** replace `'*'` with `e2e-reviewer`.
- **Another agent:** use `-a <agent>`. The skills CLI supports 50+ agents; `e2e-skills` is tested on Claude Code and Codex. `-g --all` installs for all of them, but it creates a folder in your home directory for each one.
- **Updating:** change the tag and the scanner version together, so the skills match the scanner.
- **A copy you edited:** the skills CLI may replace a skill folder of the same name. Run [`doctor`](#cli-installer) first, or use the installer, which refuses to overwrite a different copy.

Review and debugging need no additional setup. To generate tests in Claude Code or Codex, [set up the official Playwright agents and the `playwright-test` MCP server](#manual-generator-setup) once per project.

## Plugin install

The same three skills are available as a plugin. Claude Code:

```text
/plugin marketplace add voidmatcha/e2e-skills
/plugin install e2e-skills@voidmatcha
```

Codex:

```bash
codex plugin marketplace add voidmatcha/e2e-skills
codex plugin add e2e-skills@voidmatcha
```

Use one method per host. A plugin plus a copied skill loads each skill twice.

## CLI installer

The npm CLI installs the skills and, with `--project`, prepares the official Playwright agents and the project's MCP configuration. Preview first with `--dry-run`:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills install --host codex --project /path/to/playwright-project --dry-run
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills install --host codex --project /path/to/playwright-project
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills doctor --host codex --project /path/to/playwright-project
```

Use `--host claude` for Claude Code, and leave out `--project` to install only the skills. The installer needs npm and npx at a standard system or Homebrew location. With `--project` it also needs Playwright installed and an existing `playwright.config.*`. It stops on conflicting configuration and on skill copies that differ from the package, and it never installs project dependencies or browsers. From a reviewed checkout of the release tag, `bash install.sh` takes the same options.

### Check the setup with doctor

`e2e-skills doctor --host claude` (or `codex`) is read-only and runs no project code. It prints JSON on stdout and a short summary with next steps on stderr.

| It reports | What to do |
| --- | --- |
| `FOREIGN_OR_MODIFIED` | The copy differs from this release. Move its folder away, then install again |
| `REMOVED_SKILL_COPY` | `playwright-debugger` or `cypress-debugger` is left from an old version. Remove it, for example `npx --yes skills@1.12.2 remove playwright-debugger -g` |
| `PRESENT_UNVERIFIED` | The agent files exist. Whether the session loaded and approved them is unknown |
| `FILES_READY` | Files and runtime are fine. Restart the agent if it does not show the skill |

`doctor --check-server` also starts the project's MCP server and lists its tools. That runs project code, so use it only for a project you trust. It calls no tools, opens no browser and runs no tests.

## Node.js and platforms

The scanner needs Node.js 22+ at `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `/usr/bin/node` or `/bin/node`. With nvm, fnm, volta, mise or asdf, set the path yourself; `doctor` prints the exact line for your machine:

```bash
export E2E_SKILLS_NODE_BIN="$(node -p process.execPath)"
```

- **Ubuntu and Debian:** the packaged `nodejs` can be older than 22, and the scan then ends as INCOMPLETE.
- **Alpine:** install `bash` first. **NixOS:** the bundled scripts need `/bin/bash`, so use a container.
- **Windows:** use WSL with the project inside the WSL filesystem. The npm scanner also accepts local drive paths on native Windows; this is experimental and tested only on small projects.

## Manual generator setup

`playwright-test-generator` uses Playwright's official planner and generator agents. The skill installs nothing itself. Run the command for your host in the root of a Playwright project you trust.

### Claude Code

```bash
npx --no-install playwright init-agents --loop=claude
```

This writes three agent files under `.claude/agents/`, and **replaces** `.mcp.json`, so back up other servers first. It may also write `specs/README.md` and a seed test. Then restart Claude Code in the project and approve the `playwright-test` MCP server.

### Codex

Run this once. Running it again adds the server a second time, which makes the file invalid.

```bash
npx --no-install playwright init-agents --loop=codex &&
cat >> .codex/config.toml <<'EOF'

[mcp_servers.playwright-test]
command = "npx"
args = ["--no-install", "playwright", "run-test-mcp-server"]
required = true
EOF
```

`playwright-test-generator` works only with a session-wide `playwright-test` MCP server. The first command writes three agent files under `.codex/agents/` but no session-wide server, so the second part adds it. If your config already has that server, run only the first command. Codex reads the project's `.codex/config.toml` only when you trust the project; you can put the same lines in `~/.codex/config.toml` instead.

Restart Codex in the project and approve the server.

We checked both setups with Playwright 1.66.1 in an empty project: each one offers the `generator_write_test` tool.

### Check that it is ready

Generation works when the agent session shows the `generator_write_test` tool. The general [Playwright MCP](https://github.com/microsoft/playwright-mcp) browser server is not a substitute. The generator asks before it runs your test command, uses your approved local app, and stops when something is missing. A project without Playwright needs the [official setup](https://playwright.dev/docs/intro) first; a project without spec files is fine. See also [Playwright Test Agents](https://playwright.dev/docs/test-agents#getting-started).

## Optional memo and failure policy

The [test-authoring memo](test-authoring-memo.md) and the [test-failure policy](test-failure-policy.md) are short texts for your project's `CLAUDE.md` or `AGENTS.md`. Neither is installed by default. The generator already passes the memo to the agents it uses, and `e2e-debugger` carries the [failure-handling rules](test-authoring-memo.md#failure-handling).

To add the memo, copy the [memo block](test-authoring-memo.md#the-memo) or run this in the project directory:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host codex --project . --memo
```

`--host codex` writes `AGENTS.md` and `--host claude` writes `CLAUDE.md`. Add `--policy` for the failure policy and `--dry-run` to preview. The text goes between two HTML comments; everything outside them is kept, and a rerun updates only that block.

## Optional project lint

The scanner does not need ESLint and never installs it. For checks on every commit, add [eslint-plugin-playwright](https://github.com/playwright-community/eslint-plugin-playwright) or `eslint-plugin-cypress` yourself; [ESLint as the front door](eslint-front-door.md) has a config. Lint does not replace a review: it cannot tell whether a test checks what its title promises.

## Manual Claude Code checkout

Keep the checkout outside `~/.claude/skills/` and link each skill:

```bash
(
git clone --branch v3.14.0 --depth 1 https://github.com/voidmatcha/e2e-skills.git "$HOME/.claude/e2e-skills" || exit 1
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

If one of the names already exists, nothing is linked. Run `/skills` in Claude Code and confirm that all three appear.
