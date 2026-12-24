<div align="center">
  <img src="docs/assets/finding-locator-truthiness.png" alt="A P0 finding at tests/sign-in.spec.mjs:7: expect(page.getByText('Welcome back')).toBeTruthy() always passes because a Locator object always exists, even though the sign-in click handler is empty. The scanner confirms it and the reviewer gives the fix: await expect(page.getByText('Welcome back')).toBeVisible()." width="100%" />
</div>

<h1 align="center">E2E Skills</h1>

<p align="center"><strong>Claude Code and Codex skills that find the Playwright and Cypress tests that pass while your app is broken.</strong></p>

<p align="center">
  <a href="https://github.com/voidmatcha/e2e-skills"><img alt="Agent Skills" src="https://img.shields.io/badge/Agent_Skills-3-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://claude.com/product/claude-code"><img alt="Claude Code" src="https://img.shields.io/badge/Claude_Code-compatible-D97757?style=flat-square&labelColor=black&logo=anthropic&logoColor=white"></a>
  <a href="https://github.com/openai/codex"><img alt="Codex" src="https://img.shields.io/badge/Codex-compatible-412991?style=flat-square&labelColor=black&logo=openai&logoColor=white"></a>
  <a href="https://playwright.dev"><img alt="Playwright | Cypress" src="https://img.shields.io/badge/Playwright_%7C_Cypress-supported-2EAD33?style=flat-square&labelColor=black&logo=playwright&logoColor=white"></a>
  <a href="#merged-upstream-fixes"><img alt="Merged PRs" src="https://img.shields.io/badge/merged_PRs-16-1FC07C?style=flat-square&labelColor=black&logo=github"></a>
  <a href="https://github.com/vercel-labs/skills#supported-agents"><img alt="Installs into 50+ agents" src="https://img.shields.io/badge/installs_into-50%2B_agents-37B0E6?style=flat-square&labelColor=black"></a>
  <a href="https://www.skills.sh/voidmatcha/e2e-skills"><img alt="Installs on skills.sh" src="https://img.shields.io/badge/skills.sh_installs-1k%2B-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://www.kimi.ai/resources/software-testing-skills"><img alt="Listed in Kimi testing skills" src="https://img.shields.io/badge/%F0%9F%8E%89_listed_in-Kimi_testing_skills-8B5CF6?style=flat-square&labelColor=black"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/voidmatcha/e2e-skills?style=flat-square&labelColor=black&color=37B0E6"></a>
</p>

<p align="center">
<strong>English</strong> | <a href="README.ko.md">한국어</a> | <a href="README.ja.md">日本語</a> | <a href="README.zh-cn.md">简体中文</a>
</p>

A **false-green test** is an end-to-end test that passes even when the behavior it names is broken (also called an always-passing test or a vacuous assertion). `e2e-skills` provides three open-source skills for Playwright and Cypress end-to-end (E2E) testing, tested on Claude Code and Codex and installable into 50+ other coding agents through the skills CLI, plus a free command-line scanner. They find false-green tests in your suite and help you write and fix tests that cannot pass that way. Each finding is written for your agent to act on: the line, the evidence and a fix.

- **They are common.** In a sweep of 998 public repositories, about 1 in 20 popular, human-maintained projects (1k+ stars) ships a false-green test of a critical flow such as sign-in, payments or data deletion; in seven of them we broke the feature and the test stayed green ([method and limits](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)).
- **It catches most of them.** On two sets of real bugs set aside before testing, the scanner with the front-door ESLint setup and Claude Opus verifying each candidate caught 145 of 179 false greens that maintainers later fixed, and also flagged 57 of 314 correct lines ([method and limits](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)).
- **Maintainers merged the fixes.** Findings led to 16 merged pull requests in projects such as Storybook, code-server, Strapi, Ghost and SvelteKit ([all 16](#merged-upstream-fixes)).

The catch rate was re-measured with 3.10.0 in December 2026; the prevalence sweep ran in November 2026.

**Works with** best-practice skills and Playwright's official test agents, which help you write tests: `e2e-skills` checks the tests you already have, including the ones those agents generate. It also runs alongside `eslint-plugin-playwright` and `eslint-plugin-cypress`.

## Scan Playwright and Cypress tests in 30 seconds

No install, no project changes, read-only (Node.js 22+):

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan tests/ --format text
```

It prints confirmed problems first, then candidates for review. Exit 1 means it found a confirmed critical (P0) problem. `INCOMPLETE` means part of the code was not analysed; scan your E2E folder rather than the repository root ([scanner guide](docs/scanner-cli.md)).

**Green Isn’t Proof.** [Try the Like demo](examples/optimistic-like-demo/README.md). The heart can fill even when the app sends no POST. On your next PR, ask which assertion would fail if the write disappeared or the server rejected it.

## Install the skills

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a codex         # Codex
```

Or give your coding agent this prompt:

```text
Read https://github.com/voidmatcha/e2e-skills/blob/v3.12.0/SETUP.md, set up e2e-skills, then review my E2E tests.
```

Installing needs Node.js 22.20+. Review and failing-test fixes work right away. Generation needs a one-time project setup. For other agents, the [plugin route](docs/installation.md#plugin-install) and troubleshooting with `e2e-skills doctor`, see the [installation guide](docs/installation.md). Optional: add the [test-authoring memo](docs/test-authoring-memo.md#the-memo) to your project's `AGENTS.md` or `CLAUDE.md` ([how](docs/installation.md#optional-memo-and-failure-policy)).

<details>
<summary>Test generation: one-time project setup</summary>

`playwright-test-generator` drives Playwright's official test agents through the `playwright-test` MCP server. On first use, if those agents are missing, it stops and tells you to run one command in your Playwright project's root. It never runs the command itself:

```bash
npx --no-install playwright init-agents --loop=claude   # Claude Code
npx --no-install playwright init-agents --loop=codex    # Codex
```

`--no-install` uses the Playwright already installed in the project. The command can write agent definitions, MCP configuration and seed files; review its effects in the [installation guide](docs/installation.md#manual-generator-setup). Then restart the agent and approve the project's `playwright-test` MCP server. Codex also needs a session-wide entry in the trusted project's `.codex/config.toml` ([setup](docs/installation.md#codex)). Generation is ready only when all three hold: you installed and approved the official agents, the host's metadata or the loaded agent definitions show they are registered, and the session shows the `generator_write_test` tool from the `playwright-test` MCP server.

After the official Playwright agents generate tests, the skill scans them and runs only the new specs with your approved command; skipped or incomplete checks are reported. A scan alone does not establish behavior coverage: request `e2e-reviewer` for semantic review or explicitly opt into runtime proof for one behavior. See the [generation gates and repair limits](skills/playwright-test-generator/references/execution-and-report.md) and optional [failure policy](docs/test-failure-policy.md).

</details>

<details>
<summary>Other agents, plugin install and troubleshooting</summary>

For another [supported agent](https://github.com/vercel-labs/skills#supported-agents), use the same command with `-a <agent>`. Avoid `--all` (`npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 -g --all`) unless you want every agent: it creates a dot-directory in your home folder for each of the 50+ supported agents and reports failures for agents that cannot install globally. The CLI and the skills release (`#v3.12.0`, the same release as the scanner) are pinned. Start a new agent session, then check that `e2e-reviewer`, `e2e-debugger` and `playwright-test-generator` appear in its skill list (for example `/skills` in Claude Code).

Instead of the skills CLI, you can install the same three skills as a plugin. Use one method, not both: plugin skills are namespaced, so both would load every skill twice.

```text
/plugin marketplace add voidmatcha/e2e-skills
/plugin install e2e-skills@voidmatcha
```

```text
codex plugin marketplace add voidmatcha/e2e-skills
codex plugin add e2e-skills@voidmatcha
```

The first pair is for Claude Code, the second for Codex. Test generation still needs the project setup above.

If a skill does not appear or generation stays not ready, run the read-only diagnostic for installed skills, official agents and MCP configuration:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills doctor --host claude --project /path/to/playwright-project
```

`doctor` needs Node.js 22.20+. Use `--host codex` for Codex. The command prints a JSON report, then a short plain-language summary with numbered next steps. Exit 1 means something it checks is missing or differs; a skill reported as differing from this package (another release or a local edit) still loads. See the [installation guide](docs/installation.md) for prerequisites, an installer that also prepares the project setup, and manual setup.

</details>

### Supported environments

macOS and Linux (Windows: see below), Node.js 22+ for the scanner and 22.20+ for installing and `doctor`, Playwright and Cypress.

<details>
<summary>Requirements and platform notes</summary>

Use the skills alongside a real application and its E2E suite. Review and failing-test fixes support Playwright and Cypress; generation supports Playwright only.

The bundled shell scripts target conventional macOS/Linux layouts with `/bin/bash` and the fixed system executable paths required by their launchers. For these scripts, Windows users need a compatible WSL distribution and projects inside the WSL filesystem. The standalone npm scanner accepts local drive paths on native Windows; this is experimental: CI installs it on Windows Server x64 and runs a small scan, and larger projects are untested there. Network shares and device paths are unsupported. NixOS and Nix-, pyenv-, Conda-, or nvm-only tool installations are not universally auto-discovered. For the scanner, set `E2E_SKILLS_NODE_BIN` to the absolute path of a Node.js 22+ binary from such a manager; `e2e-skills doctor` checks it and, if it finds one under nvm, fnm, volta, mise or asdf in your home directory, prints the exact `export` line to add. The `nodejs` package of Ubuntu 24.04 (18.19) is too old. Alpine needs `bash` installed; NixOS has no `/bin/bash`. Missing trusted tools stop the affected operation; do not bypass that boundary with ambient `PATH` lookup. Resolve skill resources from the actual host-provided skill location, including plugin caches and custom installs, not a guessed home directory.

Generation requires approved loopback origins and isolated test data for writes; see the [generator safety rules](skills/playwright-test-generator/SKILL.md) and [trust boundaries](SECURITY.md).

Version history is documented in [CHANGELOG.md](CHANGELOG.md).

</details>

<!-- Talk slide cover; source: https://voidmatcha.art/decks/green-isnt-proof-v311/slide01.jpg -->
<p align="center">
  <a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">
    <img src="docs/assets/react-day-berlin-2026.jpg" alt="React Day Berlin 2026: Green Isn’t Proof: Verifying AI-Generated React E2E Tests, by Yongjae Lee" width="640" />
  </a>
  <br />
  <sub><a href="https://gitnation.com/contents/green-isnt-proof-verifying-ai-generated-react-e2e-tests">Presented at React Day Berlin 2026</a><br /><a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">Green Isn’t Proof: Verifying AI-Generated React E2E Tests</a></sub>
</p>

<p align="center"><a href="https://www.kimi.ai/resources/software-testing-skills"><img src="docs/assets/kimi-software-testing-skills.png" alt="Kimi's official website listing e2e-skills in AI Software Testing Skills for Smarter QA Automation" width="70%" /></a></p>

<p align="center">
  <sub>Listed on Kimi's official “AI Software Testing Skills for Smarter QA Automation” page.</sub>
</p>

<p align="center"><a href="https://github.com/user-attachments/assets/4457b99a-f6f4-4023-94d3-cbf3a48387d6"><img src="docs/assets/demo-short.gif" alt="A refactor drops the POST /api/like call. The screen-only test passes; the request-aware test fails because no POST was sent." width="80%" /></a></p>

<p align="center">
  <sub>A refactor drops the POST /api/like call. The UI-only test still passes because the screen says Liked; the request-aware test fails. A second fault removes the rollback of a rejected save: the success-path tests stay green and only the rejection test fails. <a href="https://github.com/user-attachments/assets/4457b99a-f6f4-4023-94d3-cbf3a48387d6">Full video</a>, or <a href="examples/optimistic-like-demo/README.md">run it yourself</a>.</sub>
</p>

## Review, fix and generate E2E tests

Start a new agent session and ask in plain language.

**Review tests** with `e2e-reviewer`: before you open a pull request, or when an agent wrote the tests.

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

A directory review reads every spec in full, so its cost grows with the size of the suite. To review a pull request or a few files, name them in the prompt instead of the directory.

**Fix a failing test** with `e2e-debugger`: a test is red in CI or on your machine.

```text
This test is failing, fix it.
```

**Generate tests** with `playwright-test-generator`: a new feature needs coverage (after the one-time setup above).

```text
Generate Playwright E2E coverage for apps/web/e2e.
```

### What you get back

Each confirmed problem comes with its severity, `file:line`, evidence and a fix; when the intent is unclear, the reviewer asks instead of guessing. This excerpt is from a real `e2e-reviewer` run (Claude Sonnet, 3.10.1) on this repository's [Locator truthiness demo](examples/locator-truthiness/README.md), a deliberate false green; `...` marks lines left out:

```text
| Sev | Count | Top Issue | Affected Files |
|-----|-------|-----------|----------------|
| P0  | 1     | #4f truthiness assertion on a Locator | `tests/sign-in.spec.mjs` |
...
### `shows the welcome message after sign-in`
- **Location:** `tests/sign-in.spec.mjs:7`
- **Issue:** `expect(page.getByText("Welcome back")).toBeTruthy()` only proves that a Locator object exists, so it never checks that the welcome message appears. The click handler at `index.html:15` is empty and nothing on the page renders "Welcome back", so this assertion passes while the greeting is missing.
- **Fix:** Replace it with an awaited visibility assertion. Against the current app this should make the test fail, which is correct: fix the sign-in handler rather than loosening the assertion.
...
- **Coverage:** 1/1 specs
```

## What each skill does

| You want to | Skill | You get | It may |
| --- | --- | --- | --- |
| Review Playwright or Cypress tests, or a PR | [`e2e-reviewer`](skills/e2e-reviewer/SKILL.md) | Problems ranked P0/P1/P2, each with evidence and a fix; for a PR, whether the change introduced each one | Read only by default; applies fixes only when asked |
| Fix a failing or flaky test | [`e2e-debugger`](skills/e2e-debugger/SKILL.md) | The cause (FLAKY, APP-REGRESSION, TEST-DEFECT-FIXED, ENV or UNCLEAR); a safe test-only fix for a proven test defect, or a proposed fix it does not apply for FLAKY | Ask once, then rerun the test 3 times; never edits product code or weakens assertions |
| Generate Playwright tests | [`playwright-test-generator`](skills/playwright-test-generator/SKILL.md) | New specs based on the observed page, scanned and run | Open a browser on approved local origins; write test files |
| Scan without an agent | `e2e-skills scan` | Possible code problems, without installing the target project's packages | Read only |

P0 means a test can pass while the feature is broken; P1 is reliability or diagnosis; P2 is maintenance.

## What a false green looks like

```diff
- expect(page.getByText('Welcome back')).toBeDefined()
+ await expect(page.getByText('Welcome back')).toBeVisible()
```

The first line checks that a Locator object exists, which is always true. Real cases are less obvious (identifiers changed):

```ts
// A token check that runs only if the URL was captured. As written, it never is.
if (signedUrl) expect(new URL(signedUrl).searchParams.get('token')).toBe(SCOPED_TOKEN);

// A "no mail was sent" check. The catch also swallows the failing expect.
try { await findMail({ to: user.email }); expect(false).toBeTruthy(); } catch {}

// A regression guard that is skipped exactly when the regression happens.
if (await chart.isVisible().catch(() => false)) await expect(page.getByText(/render error/i)).toHaveCount(0);
```

The catalog describes 24 patterns like these ([catalog](docs/e2e-test-smells.md)).

<details>
<summary>Full example and scanner output</summary>

This Playwright test looks reasonable but proves only that `Locator` objects were created:

```typescript
import { expect, test } from '@playwright/test';

test('shows the welcome message', async ({ page }) => {
  await page.goto('/dashboard');
  expect(page.getByText('Welcome back')).toBeDefined();
  expect(page.locator('.user-badge')).not.toBeNull();
});
```

The bundled scanner catches the false-green assertions without project configuration. Here is the text report (without `--format text` the scanner prints the same result as JSON):

```console
$ npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan tests/ --format text
Node source scan (canonical report view)
Status: COMPLETE; confirmed P0: 2, P0 candidates: 0, unresolved locations: 0.
Next:
  - Fix 2 confirmed P0 finding(s) ([P0][CONFIRMED] below).
Terms: https://github.com/voidmatcha/e2e-skills/blob/main/docs/scanner-cli.md#glossary

Details (for reviews and tooling; the Status and Next lines above are the result):
Coverage: BOUNDED; discovery: COMPLETE.
Semantic review: no LLM-triage candidates or source-linked analysis tasks; compatibility contract: DEVELOPMENT.
Review obligations: 0 unresolved location(s) covered by reviewing a retained candidate.
Unresolved analysis: 0 location(s) in 0 file(s), not findings; 0 of them are source-linked review tasks; execution status unchanged.
Project configuration: UNAVAILABLE; declared settings only, runner selection unchanged.
Configuration files: 0; unresolved configuration observations: 1.
Project ESLint effective rule states: NOT EXECUTED; static declarations do not establish active rules.

[P0][CONFIRMED] #4f Static finding (2 hits)
  Pattern: #4 Vacuous / Retry-Weakening Assertions
  Check: #4f truthiness assertion on a Locator or element object, which always exists
  "login.spec.ts":5: #4f
  "login.spec.ts":6: #4f

AST-origin total: 2 hit(s); retained findings, not ast-grep execution.

Summary: 2 total hit(s), 2 P0, 0 P1/P2 heuristic, 0 LLM-triage, 0 P0 candidate; 2 AST-origin hit(s), canonical retained findings.
```

Because this run reports P0 findings, `e2e-skills scan` exits 1.

**Executable example:** [React optimistic-write proof](examples/react-optimistic-write/README.md) shows why optimistic UI needs request and persistence proof, not just visible state.

</details>

<details>
<summary>All 24 patterns by severity</summary>

The catalog contains 24 stable Playwright/Cypress test smells. The most common false-green shapes include Locator truthiness, missing assertions, swallowed errors, focused tests, missing authentication, and optimistic UI checks without network proof. See the [full taxonomy and rationale](docs/e2e-test-smells.md).

Some patterns need application code, not just tests. For `#22` optimistic UI, a review needs a test or acceptance contract that promises the write and relevant application code; it does not infer a missing request from the spec alone.

### 24 Patterns Detected: Grouped by Severity

#### P0: Must Fix (silent always-pass)

Tests pass when the feature is broken. No real verification is happening.

| # | Pattern | Before | After |
|---|---------|--------|-------|
| 1 | **Name-assertion mismatch** | Name says "status" but only checks `toBeVisible()` | Add assertion for status content, or rename to match actual check |
| 2 | **Missing Then** (P1 when the only proof is a success acknowledgment) | Cancel action, verify text restored: but input still visible? A delete checked only by a success toast | Verify both restored state and dismissed state; read the stored state back from the server |
| 3 | **Error swallowing** | `try/catch` in spec, `.catch(() => {})` in POM | Let errors fail; remove silent catch from POM methods |
| 3b | **Cypress `uncaught:exception` suppression** | `cy.on('uncaught:exception', () => false)` blanket-swallows app errors; a `fail` handler that never rethrows passes every failing test | Scope handler to specific known errors; re-throw unknown errors; end `fail` handlers with `throw error` |
| 4 | **Vacuous or retry-weakening assertion** (P0/P1) | P0: invariant predicates and Locator truthiness. P1: weak attachment proof; one-shot values/URL; zero-timeout retry/deadline hazards; unproven absence; assertion loops over possibly empty collections; ARIA snapshots that omit a promised accessible name | Use meaningful bounds and web-first auto-retrying assertions; validate absence using same-locator evidence or exact selector/fixture mapping plus a relevant positive state check, preserve the scenario, prove collections non-empty before assertion loops, and keep promised accessible names load-bearing |
| 5 | **Bypass patterns** (5a P0, 5b P1) | `if (await el.isVisible()) { expect(...) }`; `{ force: true }` without comment | Always assert; move env checks to `beforeEach`; add `// JUSTIFIED:` to force:true |
| 7 | **Focused test leak** | `test.only(...)` committed: CI runs one test, silently skips the rest | Delete `.only`; use `--grep` or `--spec` for local focus |
| 8 | **Missing assertion** | Discarded locator/boolean is the scenario's only verification; `expect(x).toBeVisible;` never calls the matcher | Add `await expect(locator).toBeVisible()`; skip 8a/8b when independent verification/failure evidence already exists |
| 12 | **Missing auth setup** | With no login/`storageState`/auth fixture, a protected-route spec passes because its generic assertion also matches the login/wrong surface | Add `beforeEach` login, configure `storageState`, or use an auth fixture; do not classify a normal auth-caused failure as P0 |

#### P1: Should Fix (poor diagnostics / wastes CI time)

Tests work but mislead developers, waste CI time, or set up future regressions.

| # | Pattern | Before | After |
|---|---------|--------|-------|
| 6 | **Raw DOM queries** | `document.querySelector` in `evaluate()` | Use framework locator/query APIs (`locator` / `cy.get`) |
| 9 | **Hard-coded sleep** | `waitForTimeout(2000)` / `cy.wait(2000)` / `waitForLoadState('networkidle')` | Rely on framework auto-wait; use condition-based waits |
| 10 | **Flaky test patterns** | `items.nth(2)` without comment; `test.describe.serial()`; unscoped accessible-name substring (10c); Cypress async callbacks, assigned `cy` commands, or continued action chains (10d–10f) | Use stable/scoped locators and self-contained tests; keep Cypress work in its command chain, do not assign Chainables as values, and re-query after actions |
| 13 | **Inconsistent POM usage** | Raw actions bypass a source-established same-page POM boundary; existence alone is insufficient | Reuse the proven boundary; do not invent a wrapper merely because a POM exists |
| 14 | **Hardcoded credentials** | `loginPage.login('demo-admin', '<literal-password>')` in test code | Use `process.env.TEST_USER`, Playwright config secrets, or test data fixtures |
| 15 | **Missing `await` on `expect()`** | Async Locator/Page web-first matcher Promise is not sequenced or observed; rejection usually surfaces later with worse attribution | `await` or return the matcher Promise; sync value matchers are excluded |
| 16 | **Missing `await` on action** | Actionability, action ordering, or navigation can race later work; rejection usually surfaces later with worse attribution | `await` or return the action Promise |
| 17 | **Discouraged direct Page selector API** | Selector-based `page.click`, `page.fill`, and related Page actions skip the Locator layer | Use Locator actions for composition, strictness, reuse, and clearer failures |
| 18 | **`expect.soft()` overuse** | Critical soft assertions run before a hard scenario gate, so dependent work continues after a broken prerequisite | Hard-gate the primary state first; use `soft` only for independent details |
| 19 | **Module-level mutable state in test code** | `let seq = 0;` or a mutated `const cache = new Map()` at column 0 in a test utility: persists across tests in a long-lived worker and collides across parallel workers | Drop the counter; derive uniqueness from `Date.now()` + `Math.random().toString(36).slice(2, 8)`, or move state into `test.beforeEach` |
| 20 | **Unmocked real-backend writes** | Signup/checkout spec reaches shared or persistent state with no controlled test boundary | Stub the write or prove a disposable container, rollback fixture, isolated tenant/database, or equivalent controlled backend |
| 22 | **Optimistic UI without call proof** | Like-toggle test asserts `aria-pressed` flip: UI updates optimistically, passes with the POST deleted | Pair UI assertion with `page.waitForRequest()` (armed before the click) or a route-hit flag; when the test promises persistence, add a server-backed re-fetch (an API `GET`, or a reload that reads from the server) |

#### P2: Nice to Fix (maintenance / robustness)

Weak but not wrong: addressed when refactoring.

| # | Pattern | Before | After |
|---|---------|--------|-------|
| 11 | **YAGNI + Zombie Specs** | `clickEdit()` never called; unjustified empty wrapper class; entire spec duplicated by another; unexplained skip | Delete unused members and zombie specs; explain remaining skips and add revisit anchors for long-lived ones; inline single-use helpers only when that clearly removes meaningless indirection |
| 21 | **Manually-captured session-file dependency** | `storageState: 'auth/member.json'` produced only by a manual capture script: absent on CI, silently expires | Regenerate session programmatically (API-login helper or `setup` project); manual files only as a cache with a programmatic fallback |
| 23 | **Fixture ignores render guards** | Liked-tab fixture seeds `liked: false`; the card component `return null`s every item: empty UI looks like infra flake | Read the item component's early returns/filters before seeding; seed fields to pass every guard for the view under test |

</details>

<a id="merged-upstream-fixes"></a>

## Merged upstream fixes

`e2e-reviewer` findings led to **16 merged upstream PRs** in projects with **502,161 combined GitHub stars** (GitHub API snapshots: 2026-10-20, ngx-bootstrap 2026-12-03).

> "You are hitting pre-existing failures now that the test is actually being executed."
> (a Rancher Desktop maintainer, [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727))

The five most-starred:

| Repository | GitHub Stars | PR | Pattern fixed |
| --- | ---: | --- | --- |
| Storybook | ★91.3k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Missing `await` on Playwright actions; discarded visibility checks |
| code-server | ★79.7k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | Focused test leak, matcher-less `expect`, discarded visibility read |
| Strapi | ★73.3k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | Discarded navigation/state checks |
| Ghost | ★55.6k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | Promise-valued disabled-state assertion |
| Cal.com | ★49.2k | [calcom/cal.diy#28486](https://github.com/calcom/cal.diy/pull/28486) | Weak assertion patterns in E2E flow |

<details>
<summary>11 more merged fixes</summary>

| Repository | GitHub Stars | PR | Pattern fixed |
| --- | ---: | --- | --- |
| Bruno | ★47.7k | [usebruno/bruno#8317](https://github.com/usebruno/bruno/pull/8317) | Assertion and wait reliability fixes |
| Qwik | ★22.1k | [QwikDev/qwik#8777](https://github.com/QwikDev/qwik/pull/8777) | Locator/handle existence checks |
| SvelteKit | ★20.9k | [sveltejs/kit#16068](https://github.com/sveltejs/kit/pull/16068) | Floating Playwright assertions |
| Element Web | ★13.6k | [element-hq/element-web#32801](https://github.com/element-hq/element-web/pull/32801) | Locator null-check style assertions |
| FiftyOne | ★11.2k | [voxel51/fiftyone#7851](https://github.com/voxel51/fiftyone/pull/7851) | Locator-defined check replaced with a visible duplicate-name error assertion |
| Carbon Design System | ★9.6k | [carbon-design-system/carbon#22564](https://github.com/carbon-design-system/carbon/pull/22564) | Locator truthiness replaced with web-first assertions |
| Rancher Desktop | ★7.4k | [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/pull/10557) | `not.toBeNull()` locator checks replaced with visible WSL integration-name assertions |
| Apache Zeppelin | ★6.7k | [apache/zeppelin#5180](https://github.com/apache/zeppelin/pull/5180) | Always-true assertions and guarded checks that silently skipped |
| MUI X | ★5.9k | [mui/mui-x#22982](https://github.com/mui/mui-x/pull/22982) | UI handle checks replaced with state assertions |
| ngx-bootstrap | ★5.5k | [valor-software/ngx-bootstrap#6854](https://github.com/valor-software/ngx-bootstrap/pull/6854) | Guarded tab-presence checks replaced with real assertions; the spec now runs in CI |
| module-federation/core | ★2.7k | [module-federation/core#4826](https://github.com/module-federation/core/pull/4826) | Redundant blanket `uncaught:exception` suppression in a Cypress spec |

</details>

## Frequently asked questions

### How do I find Playwright or Cypress tests that pass but test nothing?

Run the scanner above for a fast mechanical pass, then ask `e2e-reviewer` to review the spec folder. The scanner finds shapes such as Locator truthiness checks and assertions behind an `if`; the reviewer reads the test and the code around it to decide whether each one is real.

<details>
<summary>Review coverage and execution safety details</summary>

<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->
The `e2e-reviewer` skill reads each test and asks whether it would still pass if the feature did nothing, then reports P0/P1/P2 findings with the worst harm first. It checks all 24 catalog patterns one by one only when you ask for that audit. The standalone `e2e-skills scan` scanner covers only a deterministic mechanical subset: it reports mechanically confirmed findings and unconfirmed candidates, and the reviewer runs it only when you ask for a scan.

Assertion-mutation and app-fault probes execute target-controlled code only after you trust the repository and approve the exact command, including its environment and flags. The generator runs the reviewer scanner, then executes only the specs it wrote with the approved project test command.

<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->

</details>

### How is this different from ESLint plugins and Playwright best-practice skills?

Use them together: ESLint plugins flag common test-code mistakes on every commit, and best-practice skills guide an agent while it writes tests. `e2e-skills` audits the tests you already have, with a scanner that also runs in CI and a reviewer that gives evidence for each finding ([measurements](docs/faq.md#how-is-this-different-from-eslint-plugin-playwright-and-eslint-plugin-cypress)).

| | What it does | When it runs | Finds tests that pass while the feature is broken |
| --- | --- | --- | --- |
| ESLint plugins | Flags common test-code mistakes | On every commit or in the editor | Partly: common shapes |
| Best-practice skills | Guide an agent while it writes tests | While the agent writes | Guides writing; no scanner or CI step |
| `e2e-skills` | Scans and reviews existing tests and pull requests | On request, or in CI with the scanner | Audits existing tests with evidence per finding |

### How accurate is it, and what does a review cost?

On two held-out sets (measured on 3.10.0), it caught 145 of 179 false greens and also flagged 57 of 314 lines labelled correct ([holdout figures](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). In one 3.10.1 Claude Sonnet run, a review read all 100 specs of a 100-spec suite in 6.4 minutes for $2.77 ([evidence and limits](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)). These figures were not re-measured on 3.11.0 or 3.12.0, which change what a review reads and reports. In a 3.12.0 check on 20 repositories with two Codex models, the review skill found as many known gaps as the same agent without it (34 of 40 each), at similar cost, and put them in its top three more often (28 against 12) ([method and limits](docs/benchmarks/reviewer-short-skill-20261224.md)).

### Does it run my tests or change my code?

The reviewer is read-only by default; the debugger asks once before it runs the exact test command and changes only test files. The generator runs only the specs it wrote, and runtime proofs run only when you ask ([details](docs/faq.md#does-it-run-my-tests-or-change-my-code), [security](SECURITY.md)).

**More questions** (AI-written tests, large suites, supported agents and platforms): see the [FAQ](docs/faq.md).

## Run the scanner in GitHub Actions

Start with a report: the job summary lists findings and candidates, and the job never fails on them.

```yaml
permissions:
  contents: read
jobs:
  e2e-review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - uses: voidmatcha/e2e-skills@v3
        with:
          path: tests/e2e
          fail-on: none
```

Point `path` at your real E2E folder, not the repository root, and leave out example, demo and template folders. Keep the job report-only for now ([why](docs/benchmarks/confirmed-p0-precision-20261206.md)). The action never executes your project. It is also listed on the GitHub Marketplace as [E2E Skills static scan](https://github.com/marketplace/actions/e2e-skills-static-scan) ([inputs and behavior](docs/github-action.md)).

<details>
<summary>Measured precision and an optional gate</summary>

On 73 public projects, the scanner's confirmed P0 findings were all real always-pass shapes but mostly in demo or template tests, and 14 findings are too few to bound the false-alarm rate; most scans also stayed INCOMPLETE, even on the E2E folder ([measurement](docs/benchmarks/confirmed-p0-precision-20261206.md)). If you want a gate anyway, block only new confirmed P0 findings in the files a pull request changes: set `fail-on: p0`, `fail-scope: changed` and `compare-base: true`, and add `fetch-depth: 0` to the checkout step.

</details>

## Learn more

- [Frequently asked questions](docs/faq.md): ESLint and best-practice skills compared, accuracy and cost evidence, large suites, supported agents and platforms
- [Installation and setup](docs/installation.md): every host, the plugin route, test generation setup, the memo, troubleshooting
- [Scanner and GitHub Action](docs/scanner-cli.md): flags, exit codes, INCOMPLETE, CI
- [False-green casebook](docs/false-green-casebook.md): ten shapes from merged upstream fixes, each with the published diff and why it always passed
- [24 E2E test smells](docs/e2e-test-smells.md): the catalog, with a guide to [reviewing AI-generated tests](docs/review-ai-generated-e2e-tests.md)
- How-to guides: [which Claude Code and Codex skills to use for Playwright and Cypress](docs/claude-code-codex-skills-for-playwright-cypress.md), [check whether your tests catch bugs](docs/do-my-e2e-tests-catch-bugs.md), [mutation testing for Playwright E2E tests](docs/mutation-testing-playwright-e2e.md), [debug a flaky test with an AI agent](docs/debug-flaky-e2e-tests-with-ai-agent.md), [a linter for tests that always pass](docs/eslint-front-door.md#is-there-a-linter-for-playwright-or-cypress-tests-that-always-pass)
- [Evidence and limits](docs/benchmarks/false-green-evidence-20261127.md): prevalence, holdouts, detection, false alarms, cost; [benchmark status and negative results](benchmarks/STATUS.md)
- Talks: [Can You Trust E2E Tests That Pass?](https://voidmatcha.art/talks/awskrug-e2e-2026-en) (AWSKRUG Frontend Meetup) and [Green Isn’t Proof](https://voidmatcha.art/talks/react-day-berlin-2026-en) (React Day Berlin 2026)

<details>
<summary>Standalone scanner details</summary>

Run the scanner locally or in CI without installing the skills (Node.js 22+):

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan path/to/tests --format text
```

The review skill bundles the same scanner and runs it when you ask for a scan. It reports mechanically confirmed findings and unconfirmed candidates, does not execute tests, and cannot decide whether they prove the intended behavior. The TypeScript parser is bundled; the bundled scanner does not download tools or load project configuration by default.

`INCOMPLETE` means some code was not analysed, not that tests failed, and normally means exit 2. With `--allow-incomplete`, exit 0 still does not establish a clean result. Retained candidates still need review; `P0=0` does not clear them. Use `--format json` for JSON or `--report-file <new-file>` for a private text report.

When analysis is incomplete, text output groups unresolved causes under **Why incomplete** with counts, affected files and hints. JSON adds `incompleteSummary` (`total` and `groups`) while retaining the full `execution.diagnostics` list. These hints identify code to inspect; they do not mean it was checked. The Action job summary shows the same causes with a display cap.

Executing project ESLint with `--project-eslint --trust-project` requires explicit checkout trust and approval of the exact command. See the [scanner guide](docs/scanner-cli.md) for `--fail-on p0-candidate`, `--allow-incomplete`, `--trust-module`, exit codes, coverage limits and installation troubleshooting, and [SECURITY.md](SECURITY.md) for trust boundaries.

> **Read boundary.**
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:START -->
> Bundled checks report source beneath the requested path. Framework provenance resolution may also read relative fixture/support imports elsewhere in the containing project.
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:END -->

<!-- README-CONTRACT:SCANNER-EXTENSIONS:START -->
Bundled checks read `.ts`, `.js`, `.tsx`, `.jsx`, `.mts`, `.mjs`, `.cts`, and `.cjs` sources.
<!-- README-CONTRACT:SCANNER-EXTENSIONS:END -->

</details>

<details>
<summary>More references</summary>

- [Optional test-authoring memo](docs/test-authoring-memo.md) and its [evidence record](docs/benchmarks/test-authoring-memo-v1.md)
- [Optional test-failure policy](docs/test-failure-policy.md) and its [measurement summary](docs/benchmarks/test-failure-policy-v1.md)
- [False-green tests in open-source E2E suites (2026-11-26)](docs/benchmarks/oss-false-green-audit-20261126.md)
- [Replay one real past bug](docs/replay-past-bug.md) to check whether a test catches a bug the project already fixed
- [Self-audit of the rules](docs/rule-self-audit.md)
- [Open-source case studies](docs/case-studies.md)
- [Frozen historical benchmark snapshot (Hugging Face dataset)](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks)
- [External evidence ledger](docs/llm-generated-e2e-test-evidence.md)
- [Local E2E rule bridge and recommended lint](docs/installation.md#optional-project-lint)
- [Roadmap](docs/roadmap.md)
- [ESLint as the front door](docs/eslint-front-door.md)
- Demo video as [MP4](docs/assets/demo.mp4)

</details>

## Contributing

Bug reports, false-positive guards, new patterns and translations are welcome; start with [CONTRIBUTING.md](CONTRIBUTING.md) for setup and verification requirements. Cross-agent maintenance contracts live in [AGENTS.md](AGENTS.md).

## License

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha). You may use it, including commercially, under the terms of the license; see [LICENSE](LICENSE) and [NOTICE](NOTICE). Some benchmark transcripts quote Playwright's own agent definitions (Apache-2.0, Microsoft). Playwright is a trademark of Microsoft Corporation; this project is not affiliated with or endorsed by Microsoft.
