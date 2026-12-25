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
  <a href="#merged-upstream-fixes"><img alt="Merged PRs" src="https://img.shields.io/badge/merged_PRs-20-1FC07C?style=flat-square&labelColor=black&logo=github"></a>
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
- **The worst ones come first.** In 40 reviews of 20 repositories with two Codex models, the review skill put the known gap in its top three 28 times; the same agent without the skill did so 12 times. Each found the gap 34 times, at similar cost ([method and limits](docs/benchmarks/reviewer-short-skill-20261224.md)).
- **The scanner needs no AI.** It flags checks that cannot fail, locally or in CI, and gives the same result for the same code. 3.12.0 is two to three times faster than 3.11.0 in our measurements ([changelog](CHANGELOG.md)).
- **Maintainers merged the fixes.** Our reviews led to 20 merged pull requests in projects such as Storybook, code-server, Strapi, Vaultwarden and Ghost ([details](#merged-upstream-fixes)).

The prevalence sweep ran in November 2026.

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

### Supported environments

macOS and Linux, with Node.js 22+ for the scanner and 22.20+ for installing. Review and failing-test fixes support Playwright and Cypress; generation supports Playwright only. For the bundled shell scripts, Windows users need a compatible WSL distribution and projects inside the WSL filesystem; the npm scanner also runs on native Windows, which is experimental. See [platform notes and troubleshooting](docs/installation.md).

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

**Generate tests** with `playwright-test-generator`: a new feature needs coverage (after a [one-time project setup](docs/installation.md#manual-generator-setup)).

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

See also the [React optimistic-write example](examples/react-optimistic-write/README.md): why optimistic UI needs proof of the request and of the saved state.

<a id="merged-upstream-fixes"></a>

## Merged upstream fixes

Reviews with `e2e-skills` and by its maintainer led to **20 merged upstream PRs** in projects with **577,862 combined GitHub stars** (GitHub API snapshots: 2026-10-20 to 2026-12-25).

> "You are hitting pre-existing failures now that the test is actually being executed."
> (a Rancher Desktop maintainer, [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727))

The five most-starred:

| Repository | GitHub Stars | PR | Pattern fixed |
| --- | ---: | --- | --- |
| Storybook | ★91.3k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Missing `await` on Playwright actions; discarded visibility checks |
| code-server | ★79.7k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | Focused test leak, matcher-less `expect`, discarded visibility read |
| Strapi | ★73.3k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | Discarded navigation/state checks |
| Vaultwarden | ★73.3k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | Wrong passwords and codes, recovery login and a removed contact were not checked against the server |
| Ghost | ★55.6k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | Promise-valued disabled-state assertion |

12 more are in review. The other 15 merged ones are in the [contribution ledger](docs/roadmap.md#merged), with the pull requests that were closed without a merge.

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

### How accurate is it, and what does a review cost?

In a 3.12.0 check on 20 repositories with two Codex models, the review skill found as many known gaps as the same agent without it (34 of 40 each), at similar cost, and put them in its top three more often (28 against 12). It does not find more; it shows the harmful ones first ([method and limits](docs/benchmarks/reviewer-short-skill-20261224.md)).

An older, different setup, the 3.10.0 scanner and ESLint with Claude Opus judging every candidate, caught 145 of 179 false greens and also flagged 57 of 314 correct lines ([holdout figures](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). Do not read those figures as the accuracy of today's review skill or of the scanner alone. More on accuracy and cost is in the [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost).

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
