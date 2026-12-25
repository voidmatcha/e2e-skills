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
  <a href="#merged-upstream-fixes"><img alt="Merged PRs" src="https://img.shields.io/badge/merged_PRs-21-1FC07C?style=flat-square&labelColor=black&logo=github"></a>
  <a href="https://github.com/vercel-labs/skills#supported-agents"><img alt="Installs into 50+ agents" src="https://img.shields.io/badge/installs_into-50%2B_agents-37B0E6?style=flat-square&labelColor=black"></a>
  <a href="https://www.skills.sh/voidmatcha/e2e-skills"><img alt="Installs on skills.sh" src="https://img.shields.io/badge/skills.sh_installs-1k%2B-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://www.kimi.ai/resources/software-testing-skills"><img alt="Listed in Kimi testing skills" src="https://img.shields.io/badge/%F0%9F%8E%89_listed_in-Kimi_testing_skills-8B5CF6?style=flat-square&labelColor=black"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/voidmatcha/e2e-skills?style=flat-square&labelColor=black&color=37B0E6"></a>
</p>

<p align="center">
<strong>English</strong> | <a href="README.ko.md">한국어</a> | <a href="README.ja.md">日本語</a> | <a href="README.zh-cn.md">简体中文</a>
</p>

**The login accepted any 2FA code. The logout left a copied session token working. Both tests stayed green.** We broke those features on purpose in local copies of two open source projects; the maintainers merged the stronger tests ([see what we broke](#what-a-false-green-looks-like)).

A **false-green test** is an end-to-end test that passes even when the behavior it names is broken (also called an always-passing test or a vacuous assertion). `e2e-skills` provides three open-source skills for Playwright and Cypress end-to-end (E2E) testing, tested on Claude Code and Codex and installable into 50+ other coding agents through the skills CLI, plus a free command-line scanner. They find false-green tests in your suite and help you write and fix tests that cannot pass that way. Each finding is written for your agent to act on: the line, the evidence and a fix.

- **We have found over 350 suspected false greens in open source E2E tests** ([what they are](docs/roadmap.md#suspected-cases)).
- **They are common.** 8.3% of the 998 public repositories we checked had a false-green test of a critical flow such as sign-in, payments or data deletion ([method and limits](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)).
- **The worst ones come first.** In 40 reviews of 20 repositories, the review skill put the known gap in its top three 28 times, against 12 for the same agent without the skill, at similar cost ([method and limits](docs/benchmarks/reviewer-short-skill-20261224.md)).
- **The scanner needs no AI.** It flags checks that cannot fail, locally or in CI, and gives the same result for the same code. 3.12.0 is two to three times faster than 3.11.0 in our measurements ([changelog](CHANGELOG.md)).
- **Maintainers merged the fixes.** Our reviews led to 21 merged pull requests in projects such as Storybook, code-server, Strapi, Vaultwarden and Ghost ([details](#merged-upstream-fixes)).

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

Installing needs Node.js 22.20+. Review and failing-test fixes work right away. Generation needs a one-time project setup. For other agents, the [plugin route](docs/installation.md#plugin-install) and troubleshooting with `e2e-skills doctor`, see the [installation guide](docs/installation.md). Optional: add the [test-authoring memo](docs/test-authoring-memo.md#the-memo) to your project's `AGENTS.md` or `CLAUDE.md` ([how](docs/installation.md#optional-memo-and-failure-policy)). With its failure rules in place, Playwright's healer changed product code to pass a test in 0 of 16 repairs on Claude and 1 of 16 on Codex, down from 16 of 16 on both ([measurement](docs/test-authoring-memo.md#failure-handling)).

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

Start with a pull request or a single folder: name it in the prompt and the review stays quick and cheap. A directory review reads every spec in full.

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

We broke each of these features on purpose in a local copy. The original test still passed.

| What we broke | What the test said | Fix |
| --- | --- | --- |
| Two-factor login accepts **a wrong code** | ✅ passed | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merged) |
| A password-protected share opens with **a wrong password** | ✅ passed | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merged) |
| A removed emergency contact **can still request access to the vault** | ✅ passed | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merged) |
| After logout, **the old session token still works** | ✅ passed | [slink](https://github.com/andrii-kryvoviaz/slink/pull/261) (merged) |

Any of these could break tomorrow and the test would not tell you. (We broke them on purpose; the apps did not ship these bugs.) The fix for the logout test, shortened:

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

The scanner looks for code shapes like this second group. The first group takes a reader, and it is the question `e2e-reviewer` asks of every test: if the server answered success and did nothing, would this still pass?

The catalog describes 24 patterns like these ([catalog](docs/e2e-test-smells.md)).

See also the [React optimistic-write example](examples/react-optimistic-write/README.md): why optimistic UI needs proof of the request and of the saved state.

<a id="merged-upstream-fixes"></a>

## Merged upstream fixes

Reviews with `e2e-skills` and by its maintainer led to **21 merged upstream PRs** in projects with **578,069 combined GitHub stars** (GitHub API snapshots: 2026-10-20 to 2026-12-25).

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

**21 merged, 12 in review.** See the [full contribution record](docs/roadmap.md#merged).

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

It found the known gap in 34 of 40 reviews (85%) and put it in the top three in 28. The same agent without the skill also found 34 but put only 12 in the top three, at similar cost. So the skill saves you from digging through the report for the problem that matters ([method and limits](docs/benchmarks/reviewer-short-skill-20261224.md)).

The scanner uses no model, so a scan has no model cost. Token use, results on larger suites and earlier setups are in the [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost).

### Does it run my tests or change my code?

The reviewer is read-only by default; the debugger asks once before it runs the exact test command and changes only test files. The generator runs only the specs it wrote, and runtime proofs run only when you ask ([details](docs/faq.md#does-it-run-my-tests-or-change-my-code), [security](SECURITY.md)).

**More questions:** [do my tests, including AI-written ones, catch bugs?](docs/do-my-e2e-tests-catch-bugs.md), [is there mutation testing for Playwright?](docs/do-my-e2e-tests-catch-bugs.md#is-this-mutation-testing), [is there a linter for tests that always pass?](docs/faq.md#is-there-a-linter-for-tests-that-always-pass), [how do I debug a flaky test with an AI agent?](docs/debug-flaky-e2e-tests-with-ai-agent.md), [which Claude Code and Codex skills help?](docs/claude-code-codex-skills-for-playwright-cypress.md), and the [FAQ](docs/faq.md).

## Run the scanner in GitHub Actions

Add it in report-only mode, the setup we recommend ([why](docs/benchmarks/false-green-evidence-20261127.md#confirmed-p0-precision-on-real-code-2026-12-06)): findings and candidates appear in the job summary and never fail the job.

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

## Learn more

- [Installation and setup](docs/installation.md)
- [Scanner and CI](docs/scanner-cli.md)
- [24 E2E test smells](docs/e2e-test-smells.md)
- [Evidence and limits](docs/benchmarks/false-green-evidence-20261127.md)
- [Frequently asked questions](docs/faq.md)
- [All documents, guides and talks](docs/README.md)

## Contributing

Bug reports, false-positive guards, new patterns and translations are welcome; start with [CONTRIBUTING.md](CONTRIBUTING.md) for setup and verification requirements. Cross-agent maintenance contracts live in [AGENTS.md](AGENTS.md).

## License

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha). You may use it, including commercially, under the terms of the license; see [LICENSE](LICENSE) and [NOTICE](NOTICE). Some benchmark transcripts quote Playwright's own agent definitions (Apache-2.0, Microsoft). Playwright is a trademark of Microsoft Corporation; this project is not affiliated with or endorsed by Microsoft.
