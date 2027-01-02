<h1 align="center">E2E Skills</h1>

<p align="center"><strong>E2E Skills helps you find Playwright and Cypress tests that pass even when a feature breaks.</strong><br />A short memo helps coding agents write tests that catch more. A scanner checks test code without running it and without AI. Three optional skills are included.</p>

<div align="center">
  <a href="docs/assets/false-green-demo.mp4"><img src="docs/assets/false-green-demo.gif" alt="Split screen. Left, what the test sees: logout, two-factor login, a password-protected share and a removed emergency contact all pass. Right, what really happens once each feature is broken: the old session still opens the payslip, a wrong code gets in, a wrong password opens the share, and the removed contact can still ask for the vault. Then e2e-reviewer finds the logout gap, and its suggested test fails until the app is fixed. It ends with two numbers: over 350 suspected false greens found in open source, and 24 merged pull requests when the video was made." width="100%" /></a>
</div>

<p align="center">
  <a href="https://github.com/voidmatcha/e2e-skills"><img alt="Agent Skills" src="https://img.shields.io/badge/Agent_Skills-3-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://claude.com/product/claude-code"><img alt="Claude Code" src="https://img.shields.io/badge/Claude_Code-compatible-D97757?style=flat-square&labelColor=black&logo=anthropic&logoColor=white"></a>
  <a href="https://github.com/openai/codex"><img alt="Codex" src="https://img.shields.io/badge/Codex-compatible-412991?style=flat-square&labelColor=black&logo=openai&logoColor=white"></a>
  <a href="https://playwright.dev"><img alt="Playwright | Cypress" src="https://img.shields.io/badge/Playwright_%7C_Cypress-supported-2EAD33?style=flat-square&labelColor=black&logo=playwright&logoColor=white"></a>
  <a href="#merged-upstream-fixes"><img alt="Merged PRs" src="https://img.shields.io/badge/merged_PRs-26-1FC07C?style=flat-square&labelColor=black&logo=github"></a>
  <a href="https://github.com/vercel-labs/skills#supported-agents"><img alt="Installs into 50+ agents" src="https://img.shields.io/badge/installs_into-50%2B_agents-37B0E6?style=flat-square&labelColor=black"></a>
  <a href="https://www.npmjs.com/package/@voidmatcha/e2e-skills-scanner"><img alt="npm downloads" src="https://img.shields.io/npm/dm/%40voidmatcha%2Fe2e-skills-scanner?style=flat-square&label=npm&labelColor=black&color=CB3837&logo=npm"></a>
  <a href="https://www.skills.sh/voidmatcha/e2e-skills"><img alt="Installs on skills.sh" src="https://img.shields.io/badge/skills.sh_installs-1k%2B-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://www.kimi.ai/resources/software-testing-skills"><img alt="Listed in Kimi testing skills" src="https://img.shields.io/badge/%F0%9F%8E%89_listed_in-Kimi_testing_skills-8B5CF6?style=flat-square&labelColor=black"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/voidmatcha/e2e-skills?style=flat-square&labelColor=black&color=37B0E6"></a>
</p>

<p align="center">
<strong>English</strong> | <a href="README.ko.md">한국어</a> | <a href="README.ja.md">日本語</a> | <a href="README.zh-cn.md">简体中文</a>
</p>

**The login accepted any 2FA code. The logout left a copied session token working. Both tests stayed green.** We broke those features on purpose in local copies of two open source projects; the maintainers merged the stronger tests ([see what we broke](#what-a-false-green-looks-like)).

<!-- Talk slide cover; source: https://voidmatcha.art/decks/green-isnt-proof-v311/slide01.jpg -->
<p align="center">
  <a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">
    <img src="docs/assets/react-day-berlin-2026.jpg" alt="React Day Berlin 2026: Green Isn’t Proof: Verifying AI-Generated React E2E Tests, by Yongjae Lee" width="640" />
  </a>
  <br />
  <sub><a href="https://gitnation.com/contents/green-isnt-proof-verifying-ai-generated-react-e2e-tests">Presented at React Day Berlin 2026</a><br /><a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">Green Isn’t Proof: Verifying AI-Generated React E2E Tests</a></sub>
</p>

A **false-green test** passes even when the behavior it claims to check is broken. `e2e-skills` is an open-source toolkit for Playwright and Cypress end-to-end (E2E) testing: a [memo](docs/test-authoring-memo.md) for the instruction file of your coding agent, a scanner that runs locally or in CI without AI, and three optional skills. We tested the skills on Claude Code and Codex. You can install them in 50+ other coding agents through the skills CLI.

<p align="center"><a href="https://www.kimi.ai/resources/software-testing-skills"><img src="docs/assets/kimi-software-testing-skills.png" alt="Kimi's official website listing e2e-skills in AI Software Testing Skills for Smarter QA Automation" width="100%" /></a></p>

<p align="center">
  <sub>Listed on Kimi's official “AI Software Testing Skills for Smarter QA Automation” page.</sub>
</p>

- **The memo helps agents write tests that catch more.** In 6 features of 3 small open source apps, adding it raised detection of 58 injected faults from 61.5% to 76.1%. Half of the faults were on error paths, where nearly all of the gain was ([method and limits](docs/benchmarks/memo-real-apps-20270102.md)).
- **The scanner needs no AI.** It flags checks that cannot fail, locally or in CI, and gives the same result for the same code. 3.12.0 is two to three times faster than 3.11.0 in our measurements ([changelog](CHANGELOG.md)).
- **We confirmed 241 of 248 suspected false greens in a selected sample of open source E2E tests.** In five cases we had to repair the test before it could run. ([How we checked them](docs/roadmap.md#suspected-cases))
- **They are common.** 8.3% of the 998 public repositories we checked had a false-green test of a critical flow such as sign-in, payments or data deletion ([how we measured](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)).
- **Maintainers merged the fixes.** Our reviews led to 26 merged pull requests in projects such as Storybook, code-server, Apache Superset, Strapi and Vaultwarden ([details](#merged-upstream-fixes)).
- **Our lint rule ships in `eslint-plugin-playwright` and `eslint-plugin-cypress`.** The Playwright rule, `no-unnecessary-assertions`, catches checks that can never fail and is on in the recommended config ([#470](https://github.com/mskelton/eslint-plugin-playwright/pull/470)). The Cypress rule of the same name is opt-in ([#400](https://github.com/cypress-io/eslint-plugin-cypress/pull/400)).

## Add the memo to your coding agent

The [test-authoring memo](docs/test-authoring-memo.md#the-memo) is about 200 words for `CLAUDE.md` or `AGENTS.md`. It tells the agent to test what happens when the server refuses, and not to make a failing test pass by changing the app or weakening the check. Run the line for your agent from the project root, or copy the text yourself. Add `--dry-run` to see the change first.

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host claude --project . --memo   # CLAUDE.md
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host codex --project . --memo    # AGENTS.md
```

Playwright’s healer changed product code in 16 of 16 repairs without the failure rules in this memo, and in 0 (Claude) and 1 (Codex) of 16 with them ([measurement](docs/test-authoring-memo.md#failure-handling)).

## Scan Playwright and Cypress tests with one command

Run this command from your project root with Node.js 22 or later. No separate installation is needed. The scanner reads your tests without changing files or running the tests. Scan time depends on the size of your suite.

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills scan tests/ --format text
```

It prints confirmed problems first, then candidates for review. Replace `tests/` with your E2E folder ([scanner guide](docs/scanner-cli.md)).

## Install the skills

The skills are optional: the scanner and the memo work without them. Install them if you want to ask for a review, a repair or new tests in plain language.

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a codex         # Codex
```

Or give your coding agent this prompt:

```text
Read https://github.com/voidmatcha/e2e-skills/blob/v3.14.0/SETUP.md, set up e2e-skills, then review my E2E tests.
```

Review tests and fix failing ones right after installing (Node.js 22.20+). For other agents and the plugin route, see the [installation guide](docs/installation.md).

## Review, fix and generate E2E tests

Start a new agent session and ask in plain language.

**Review tests** with `e2e-reviewer` before opening a pull request or after an agent writes tests.

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

Start with a pull request or a single folder: name it in the prompt and the review stays quick and cheap.

**Fix a failing test** with `e2e-debugger` when a test fails locally or in CI.

```text
This test is failing, fix it.
```

To **generate Playwright tests**, [set up Playwright’s official agents](docs/installation.md#manual-generator-setup) once per project. You need the planner and generator agents plus the `playwright-test` MCP server. Then use `playwright-test-generator` to write tests for a new feature.

```text
Generate Playwright E2E coverage for apps/web/e2e.
```

### What you get back

Each finding gives its `file:line`, the product failure that would still pass, and a fix. This is an excerpt from a real `e2e-reviewer` run on our [logout demo app](examples/logout-demo/README.md) (Claude Sonnet, 3.12.0; that longer version also added severity and verdict labels):

```text
**1 finding (P0): your logout test passes even though logout doesn't end the session on the server.** I found this by reading the code; I didn't run any tests.

### P0, CONFIRMED: `tests/logout.spec.mjs:3`, "logging out ends the session"

**What still passes:** the test only checks the URL and the "You are logged out." message (lines 12–13). Neither shows that the session is gone:

- The handler at `server.mjs:47-48` never calls `sessions.delete(...)`. It only tells the browser to drop its cookie, so a copy of that cookie still opens `/payslip`, with the employee name, net pay and account digits.
...
**Smallest fix:** keep the existing checks, and confirm that the payslip is closed both to this browser and to the old cookie:
...
```

## What a false green looks like

We broke each of these features on purpose in a local copy. The original test still passed.

| What we broke | What the test said | Fix |
| --- | --- | --- |
| Two-factor login accepts **a wrong code** | ✅ passed | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merged) |
| A password-protected share opens with **a wrong password** | ✅ passed | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merged) |
| A removed emergency contact **can still request access to the vault** | ✅ passed | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merged) |
| After logout, **the old session token still works** | ✅ passed | [slink](https://github.com/andrii-kryvoviaz/slink/pull/261) (merged) |

Any of these could break tomorrow and the test would not tell you. The fix for the logout test, shortened:

```diff
  await logOut(page);
  // Before: logout clears this browser's cookies, so this passes even if the server never ends the session.
  await page.goto('/profile');
  await expect(page).toHaveURL(/login/);
+ // After: ask the server whether the old token still works.
+ const res = await request.post('/api/auth/refresh', { data: { refresh_token: oldToken } });
+ expect(res.status()).toBe(400);
```

Others cannot fail at all (identifiers changed):

```ts
// Always true: a Locator object always exists.
expect(page.getByText('Welcome back')).toBeDefined();

// A token check that runs only if the URL was captured. As written, it never is.
if (signedUrl) expect(new URL(signedUrl).searchParams.get('token')).toBe(SCOPED_TOKEN);

// A "no mail was sent" check. The catch also swallows the failing expect.
try { await findMail({ to: user.email }); expect(false).toBeTruthy(); } catch {}
```

The scanner looks for code shapes like this second group. The first group needs someone to read the code behind the test and ask: if the server answered success and did nothing, would this still pass? You can put that question to any coding agent; `e2e-reviewer` is built around it.

The catalog describes 24 patterns like these ([catalog](docs/e2e-test-smells.md)).

See also the [React optimistic-write example](examples/react-optimistic-write/README.md): why optimistic UI needs proof of the request and of the saved state.

## What each skill does

| You want to | Skill | You get | How it works |
| --- | --- | --- | --- |
| Review Playwright or Cypress tests, or a PR | [`e2e-reviewer`](skills/e2e-reviewer/SKILL.md) | Problems with the worst harm first, each with the failure it would miss and a fix | Read only by default; applies fixes only when asked |
| Fix a failing or flaky test | [`e2e-debugger`](skills/e2e-debugger/SKILL.md) | The cause (FLAKY, APP-REGRESSION, TEST-DEFECT-FIXED, ENV or UNCLEAR); a safe test-only fix for a proven test defect, or a suggested fix for you to review when it is flaky | Reruns the test 3 times with retries off; never edits product code or weakens assertions |
| Generate Playwright tests | [`playwright-test-generator`](skills/playwright-test-generator/SKILL.md) | New specs based on the observed page, scanned and run | Open a browser on approved local origins; write test files |
| Scan without an agent | `e2e-skills scan` | Confirmed problems and candidates to review, without installing the target project's packages | Read only |

In scanner output, P0 means a test can pass while the feature is broken; P1 is reliability or diagnosis; P2 is maintenance.

<a id="merged-upstream-fixes"></a>

## Merged upstream fixes

Reviews with `e2e-skills` and by its maintainer led to **26 merged upstream PRs** in projects with **717,863 combined GitHub stars** (GitHub API snapshot: 2027-01-01).

In [Apache Airflow #79841](https://github.com/apache/airflow/pull/79841), the import test passed even when the app stored the wrong value and lost the description. It now reads both fields back through the API.

> "You are hitting pre-existing failures now that the test is actually being executed."
> (a Rancher Desktop maintainer, [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727))

The five most-starred:

| Repository | GitHub Stars | PR | Pattern fixed |
| --- | ---: | --- | --- |
| Storybook | ★92.1k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Missing `await` on Playwright actions; discarded visibility checks |
| code-server | ★80.2k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | Focused test leak, matcher-less `expect`, discarded visibility read |
| Apache Superset | ★76.2k | [apache/superset#48853](https://github.com/apache/superset/pull/48853) | Filter drawer tests skipped or accepted any open drawer |
| Strapi | ★73.7k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | Discarded navigation/state checks |
| Vaultwarden | ★73.6k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | Wrong passwords and codes, recovery login and a removed contact were not checked against the server |

See the [full contribution record](docs/roadmap.md#merged).

## How we measure it

- **Known answers first.** We break a feature on purpose, then check whether the test or the review catches it.
- **Run it when we can.** Memo results come from running the tests against broken apps, not from a model's opinion.
- **Blind scoring.** Where a model has to judge, two models score each finding without knowing which setup wrote it.
- **Rules before results.** We fix the pass criteria before the main run.
- **We publish what didn't work.** We could not show that the review skill finds more gaps than the same agent without it, so we cut it to a few sentences.

The records: [memo](docs/benchmarks/memo-real-apps-20270102.md), [review skill](docs/benchmarks/reviewer-minimal-20270102.md), [false greens in open source](docs/benchmarks/false-green-evidence-20261127.md).

## Frequently asked questions

### What is a false-green test?

A false-green test is a test that passes even though the feature it names is broken. For example, a logout test that only looks for a "You are logged out" message stays green even if the old session still opens the account. The fix is to check the result that matters: here, that the old session is rejected.

### How do I find Playwright or Cypress tests that pass but test nothing?

Run the scanner above for a fast mechanical pass, then ask your coding agent or `e2e-reviewer` to review the spec folder. The scanner finds shapes such as Locator truthiness checks and assertions behind an `if`; the agent reads the test and the code around it to decide whether each one is real.

<details>
<summary>Review coverage and execution safety details</summary>

<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->
The `e2e-reviewer` skill reads each test and asks whether it would still pass if the feature did nothing, then reports findings with the worst harm first. The standalone `e2e-skills scan` scanner quickly checks those of the 24 catalog patterns that fixed rules can decide: it reports P0/P1/P2 findings it confirmed mechanically and unconfirmed candidates separately. The reviewer does not run it, so ask for a scan separately. `INCOMPLETE` in a scan means part of the code was not analysed, so review that part too.

The experimental assertion-mutation and app-fault probes in the npm package execute target-controlled code only after you trust the repository and approve the exact command, including its environment and flags. The generator runs the reviewer scanner, then executes only the specs it wrote with the approved project test command.

<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->

</details>

### How is this different from ESLint plugins and Playwright best-practice skills?

Use them together: ESLint plugins flag common test-code mistakes on every commit, and best-practice skills guide an agent while it writes tests. `e2e-skills` audits the tests you already have, including those Playwright's official agents generate, with a scanner that also runs in CI and a reviewer that gives evidence for each finding ([measurements](docs/faq.md#how-is-this-different-from-eslint-plugin-playwright-and-eslint-plugin-cypress)).

### How accurate is it, and what does a review cost?

We have not confirmed that the review skill adds anything. In our latest check, agents given one plain request found 68.2% of 43 planted gaps with the skill and 62.0% without it, and the 95% interval for the difference starts at zero ([method and limits](docs/benchmarks/reviewer-minimal-20270102.md)). Claude reviews cost 17% more with it.

The scanner uses no model, so a scan has no model cost. Token use, results on larger suites and earlier setups are in the [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost).

### Does it run my tests or change my code?

The reviewer is read-only by default. The debugger edits only test files. Unless you already requested or approved the run, it shows the exact test command and asks once before running it. The generator runs only the specs it wrote ([details](docs/faq.md#does-it-run-my-tests-or-change-my-code), [security](SECURITY.md)).

**More questions:** [how do I review AI-generated tests?](docs/review-ai-generated-e2e-tests.md), [do my tests catch bugs?](docs/do-my-e2e-tests-catch-bugs.md), [is there mutation testing for Playwright?](docs/do-my-e2e-tests-catch-bugs.md#is-this-mutation-testing), [is there a linter for tests that always pass?](docs/faq.md#is-there-a-linter-for-tests-that-always-pass), [how do I debug a flaky test with an AI agent?](docs/debug-flaky-e2e-tests-with-ai-agent.md), [which Claude Code and Codex skills help?](docs/claude-code-codex-skills-for-playwright-cypress.md), and the [FAQ](docs/faq.md).

## Run the scanner in GitHub Actions

Add it without blocking your CI: findings and candidates appear in the job summary.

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

Point `path` at your real E2E folder, not the repository root, and leave out example, demo and template folders. The action never executes your project. It is also listed on the GitHub Marketplace as [E2E Skills static scan](https://github.com/marketplace/actions/e2e-skills-static-scan) ([inputs and behavior](docs/github-action.md)).

## Supported environments

macOS and Linux. Windows users need a compatible WSL distribution, with projects inside the WSL filesystem ([platform notes](docs/installation.md)).

## Learn more

- [Installation and setup](docs/installation.md)
- [Scanner and CI](docs/scanner-cli.md)
- [Test-authoring memo](docs/test-authoring-memo.md)
- [24 E2E test smells](docs/e2e-test-smells.md)
- [Benchmark results and method](docs/benchmarks/false-green-evidence-20261127.md)
- [Frequently asked questions](docs/faq.md)
- [All documents, guides and talks](docs/README.md)

## Contributing

Bug reports, false-positive guards, new patterns and translations are welcome; start with [CONTRIBUTING.md](CONTRIBUTING.md) for setup and verification requirements.

## License

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha). You may use it, including commercially, under the terms of the license; see [LICENSE](LICENSE) and [NOTICE](NOTICE). Some benchmark transcripts quote Playwright's own agent definitions (Apache-2.0, Microsoft). Playwright is a trademark of Microsoft Corporation; this project is not affiliated with or endorsed by Microsoft.
