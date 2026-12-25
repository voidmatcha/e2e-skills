<div align="center">
  <img src="docs/assets/finding-locator-truthiness.png" alt="tests/sign-in.spec.mjs:7 的 P0 问题：expect(page.getByText('Welcome back')).toBeTruthy() 因为 Locator 对象总是存在，即使登录点击处理函数为空也会通过。scanner 确认了它，reviewer 给出修复：await expect(page.getByText('Welcome back')).toBeVisible()。" width="100%" />
</div>

<h1 align="center">E2E Skills</h1>

<p align="center"><strong>用于 Claude Code 和 Codex 的技能，找出在应用已经出问题时仍然通过的 Playwright 和 Cypress 测试。</strong></p>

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
<a href="README.md">English</a> | <a href="README.ko.md">한국어</a> | <a href="README.ja.md">日本語</a> | <strong>简体中文</strong>
</p>
<!-- README-CANONICAL-REVISION: sha256=f7591486d7d300901592eddc97e23e7d6468006b36b8234f0a214623ded6b474; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**false green 测试**指的是，即使它所命名的行为已经损坏，测试仍然通过的端到端测试（也称为 always-passing test 或 vacuous assertion）。`e2e-skills` 提供三个面向 Playwright 和 Cypress 端到端（E2E）测试的开源 skill，已在 Claude Code 和 Codex 上测试，也可以通过 skills CLI 安装到 50 多种其他 AI 编程 agent，另附一个免费的命令行 scanner。它们帮你找出测试集中的 false green 测试，并协助编写和修复不会这样通过的测试。每条发现都写给 agent 直接处理：包含行号、证据和修复方法。

- **它们很常见。** 在对 998 个公开仓库的调查中，主要由人维护的热门项目（1k+ star）约每 20 个就有 1 个存在检验登录、支付或数据删除等关键流程的 false green 测试；其中 7 个项目里，我们弄坏了功能，测试依然是绿的（[方法与局限](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)）。
- **危害最大的问题排在最前。** 我们用两个 Codex 模型对 20 个仓库共做了 40 次审查：审查 skill 有 28 次把已知漏洞列入前三，不使用 skill 的同一 agent 只有 12 次。两者找到漏洞的次数同为 34 次，成本也相近（[方法与局限](docs/benchmarks/reviewer-short-skill-20261224.md)）。
- **scanner 不需要 AI。** 它在本地或 CI 中找出不可能失败的检查，相同的代码得到相同的结果。在我们的测量中，3.12.0 的速度是 3.11.0 的 2 到 3 倍（[变更记录](CHANGELOG.md)）。
- **维护者合并了这些修复。** 这些发现促成了 20 个已合并的 pull request，涉及 Storybook、code-server、Strapi、Vaultwarden 和 Ghost 等项目（[详情](#merged-upstream-fixes)）。

普遍性调查于 2026 年 11 月进行。

**可以一起使用。** best-practice skill 和 Playwright 官方 test agent 帮你编写测试；`e2e-skills` 检查你已有的测试，包括这些 agent 生成的测试。它也可以与 `eslint-plugin-playwright` 和 `eslint-plugin-cypress` 一起使用。

## 30 秒扫描 Playwright 和 Cypress 测试

无需安装，不改动项目，只读（Node.js 22+）：

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan tests/ --format text
```

它会先输出已确认的问题，再输出待审查的候选。退出码 1 表示发现了已确认的严重（P0）问题。`INCOMPLETE` 表示部分代码未被分析；请扫描 E2E 目录，而不是仓库根目录（[scanner 指南](docs/scanner-cli.md)）。

**Green Isn’t Proof.** 在[点赞示例](examples/optimistic-like-demo/README.md)中，即使应用没有发送 POST 请求，爱心也会亮起。下次审查 PR 时，请检查如果没有发出保存请求或服务器拒绝请求，哪条断言会失败。

## 安装 skill

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a codex         # Codex
```

或者，把下面这段提示交给你的编码 agent：

```text
Read https://github.com/voidmatcha/e2e-skills/blob/v3.12.0/SETUP.md, set up e2e-skills, then review my E2E tests.
```

安装需要 Node.js 22.20+。审查和修复失败测试可以直接使用。测试生成需要一次性的项目设置。其他 agent、[插件方式](docs/installation.md#plugin-install)以及用 `e2e-skills doctor` 排查问题，请参阅[安装指南](docs/installation.md)。可选：把[测试编写备忘](docs/test-authoring-memo.md#the-memo)添加到项目的 `AGENTS.md` 或 `CLAUDE.md`（[方法](docs/installation.md#optional-memo-and-failure-policy)）。

### 支持环境

支持 macOS 和 Linux；scanner 需要 Node.js 22+，安装需要 22.20+。审查和修复失败的测试支持 Playwright 和 Cypress，生成测试只支持 Playwright。要在 Windows 上使用随附的 shell 脚本，需要兼容的 WSL 发行版，并将项目放在 WSL 文件系统内。npm scanner 也可以直接在 Windows 上运行，但这仍是实验性功能。请参阅[平台说明和故障排查](docs/installation.md)。

<!-- Talk slide cover; source: https://voidmatcha.art/decks/green-isnt-proof-v311/slide01.jpg -->
<p align="center">
  <a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">
    <img src="docs/assets/react-day-berlin-2026.jpg" alt="React Day Berlin 2026: Green Isn’t Proof: Verifying AI-Generated React E2E Tests, by Yongjae Lee" width="640" />
  </a>
  <br />
  <sub><a href="https://gitnation.com/contents/green-isnt-proof-verifying-ai-generated-react-e2e-tests">React Day Berlin 2026 演讲</a><br /><a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">Green Isn’t Proof: Verifying AI-Generated React E2E Tests</a></sub>
</p>

<p align="center"><a href="https://www.kimi.ai/resources/software-testing-skills"><img src="docs/assets/kimi-software-testing-skills.png" alt="Kimi 官方网站的《AI Software Testing Skills for Smarter QA Automation》中收录的 e2e-skills" width="70%" /></a></p>

<p align="center">
  <sub>已收录于 Kimi 官方网站的《AI Software Testing Skills for Smarter QA Automation》页面。</sub>
</p>

<p align="center"><a href="https://github.com/user-attachments/assets/4457b99a-f6f4-4023-94d3-cbf3a48387d6"><img src="docs/assets/demo-short.gif" alt="一次重构去掉了 POST /api/like 调用。只看界面的测试通过；检查请求的测试因为没有发出 POST 而失败。" width="80%" /></a></p>

<p align="center">
  <sub>一次重构删掉了 POST /api/like 调用。由于界面显示 Liked，仅检查 UI 的测试仍然通过；检查请求的测试则会失败。第二个故障删掉了保存被拒绝时的回滚：成功路径的测试仍然通过，只有拒绝路径的测试失败。观看<a href="https://github.com/user-attachments/assets/4457b99a-f6f4-4023-94d3-cbf3a48387d6">完整视频</a>，或<a href="examples/optimistic-like-demo/README.md">亲自运行</a>。</sub>
</p>

## 审查、修复和生成 E2E 测试

开启一个新的 agent 会话，用平常的话提出请求。

**审查测试**用 `e2e-reviewer`：在提交 pull request 之前，或者测试由 agent 编写时使用。

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

目录审查会完整读取每一个 spec，因此成本随测试套件的规模增长。若只想审查一个 pull request 或几个文件，请在提示中写明它们，而不是整个目录。

**修复失败的测试**用 `e2e-debugger`：测试在 CI 或本地失败时使用。

```text
This test is failing, fix it.
```

**生成测试**用 `playwright-test-generator`：新功能需要测试覆盖时使用（需先完成一次性的[项目设置](docs/installation.md#manual-generator-setup)）。

```text
Generate Playwright E2E coverage for apps/web/e2e.
```

### 你会得到什么

每个确认的问题都附带严重程度、`file:line`、证据和修复建议；意图不明确时，reviewer 会提问而不是猜测。下面摘自在本仓库特意放入的 false green 示例 [Locator truthiness 演示](examples/locator-truthiness/README.md)上实际运行 `e2e-reviewer` 的报告（Claude Sonnet，3.10.1）；`...` 表示省略的行。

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

## 每个 skill 做什么

| 你想要 | Skill | 你得到 | 可执行的操作 |
| --- | --- | --- | --- |
| 审查 Playwright 或 Cypress 测试，或一个 PR | [`e2e-reviewer`](skills/e2e-reviewer/SKILL.md) | 按 P0/P1/P2 排列的问题，每条附证据和修复建议；对 PR 区分新增、恶化和已有问题 | 默认只读，仅在被要求时应用修复 |
| 修复失败或不稳定的测试 | [`e2e-debugger`](skills/e2e-debugger/SKILL.md) | 原因（FLAKY、APP-REGRESSION、TEST-DEFECT-FIXED、ENV 或 UNCLEAR）；确认是测试缺陷时给出只改测试的安全修复，FLAKY 时给出不会自动应用的修复建议 | 经一次确认后将测试重跑 3 次；从不修改产品代码，也不削弱断言 |
| 生成 Playwright 测试 | [`playwright-test-generator`](skills/playwright-test-generator/SKILL.md) | 根据实际页面编写的新 spec，并经过扫描和运行 | 在获批的本地 origin 上打开浏览器；写入测试文件 |
| 不通过 agent 直接扫描 | `e2e-skills scan` | 无需安装目标项目 package 即可发现的可能问题 | 只读 |

P0 表示测试在功能损坏时仍能通过；P1 涉及可靠性或诊断；P2 涉及维护。

## false green 是什么样子

```diff
- expect(page.getByText('Welcome back')).toBeDefined()
+ await expect(page.getByText('Welcome back')).toBeVisible()
```

第一行只检查 Locator 对象是否存在，这永远为真。真实案例没有这么明显（已替换标识符）：

```ts
// 只有捕获到 URL 时才检查 token。按现有写法，URL 永远捕获不到。
if (signedUrl) expect(new URL(signedUrl).searchParams.get('token')).toBe(SCOPED_TOKEN);

// 检查“没有发送邮件”。失败的 expect 也会被 catch 吞掉。
try { await findMail({ to: user.email }); expect(false).toBeTruthy(); } catch {}

// 一个防回归检查，恰好在回归发生时被跳过。
if (await chart.isVisible().catch(() => false)) await expect(page.getByText(/render error/i)).toHaveCount(0);
```

目录中收录了 24 种这样的模式（[目录](docs/e2e-test-smells.md)）。

[React 乐观写入示例](examples/react-optimistic-write/README.md)说明了为什么检查乐观 UI 时还需要确认请求和保存后的状态。

<a id="merged-upstream-fixes"></a>

## 已合入上游的修复

使用 `e2e-skills` 以及由维护者进行的审查促成了 **20 个合入上游的 PR**，涉及项目的 GitHub star 合计 **577,862**（GitHub API 快照：2026-10-20 至 2026-12-25）。

> "You are hitting pre-existing failures now that the test is actually being executed."
> （Rancher Desktop 维护者，[rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727)）

star 最多的 5 个项目：

| 仓库 | GitHub Stars | PR | 已修复模式 |
| --- | ---: | --- | --- |
| Storybook | ★91.3k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 操作缺失 `await`，且未验证可见性查询的返回值 |
| code-server | ★79.7k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | Focused test 泄漏、没有 matcher 的 `expect`、被丢弃的可见性读取 |
| Strapi | ★73.3k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 被丢弃的导航/状态检查 |
| Vaultwarden | ★73.3k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | 未在服务器端验证错误的密码和验证码、恢复后的登录以及已移除的联系人 |
| Ghost | ★55.6k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | Promise 值的禁用状态断言 |

另有 12 个正在审查中。其余 15 个已合并的 PR，以及未合并就关闭的 PR，见[贡献记录](docs/roadmap.md#merged)。

## 常见问题

### 如何找到那些能通过但什么也没测的 Playwright 或 Cypress 测试？

运行上面的 scanner 做一次快速的机械检查，再让 `e2e-reviewer` 审查 spec 目录。scanner 能发现 Locator 真值判断、藏在 `if` 后面的断言等形态；reviewer 会阅读测试及其周边代码，判断每一处是否真的有问题。

<details>
<summary>审查范围和执行安全条件详情</summary>

<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->
`e2e-reviewer` Skill 会逐个阅读测试，判断功能什么都不做时测试是否仍会通过，并按危害从大到小报告 P0/P1/P2 发现。只有在你要求时，它才会逐一核对目录中的全部 24 个模式。独立的 `e2e-skills scan` 扫描器只覆盖确定性的机械子集，会区分报告机械确认的发现和未经确认的候选项；reviewer 只在你要求扫描时才运行它。

只有在你信任该仓库并批准精确命令（包括其 environment 和 flags）之后，assertion mutation 和应用 fault probe 才会执行 target-controlled code。generator 先运行审查器扫描器，再用已获批准的项目测试命令，仅执行自己写的 spec。

<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->

</details>

### 它和 ESLint 插件、Playwright best-practice skill 有什么不同？

一起使用。ESLint 插件在每次提交时标出常见的测试代码错误，best-practice skill 在 agent 编写测试时提供指导。`e2e-skills` 审查你已有的测试：scanner 也能在 CI 中运行，reviewer 为每个发现给出证据（[测量结果](docs/faq.md#how-is-this-different-from-eslint-plugin-playwright-and-eslint-plugin-cypress)）。

### 它的准确率如何，一次审查要花多少钱？

我们在 20 个仓库上用两个 Codex 模型检查了 3.12.0：审查 skill 与不使用 skill 的同一 agent 成本相近，找到的已知漏洞数量相同（各为 40 次中的 34 次），但把漏洞列入前三的次数更多（28 次对 12 次）。它不会找到更多问题，而是先展示危害大的问题（[方法与局限](docs/benchmarks/reviewer-short-skill-20261224.md)）。

此前还测量过另一种配置：由 Claude Opus 逐个判定 3.10.0 scanner 和 ESLint 给出的候选，检出了 179 个 false green 中的 145 个，同时标记了 314 行正确代码中的 57 行（[holdout 数据](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)）。这不是当前审查 skill 或单独使用 scanner 时的准确率。更多准确率和成本信息见 [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)（英文）。

### 它会运行我的测试或修改我的代码吗？

reviewer 默认只读；debugger 会先给出确切的测试命令并询问一次，且只修改测试文件。generator 只运行它自己写的 spec，运行时验证只在你要求时才运行（[详情](docs/faq.md#does-it-run-my-tests-or-change-my-code)，[安全](SECURITY.md)）。

**更多问题**（AI 编写的测试、大型测试集、支持的 agent 和平台）请参阅 [FAQ](docs/faq.md)（英文）。

## 在 GitHub Actions 中运行 scanner

先从报告开始：job summary 会列出发现和候选，job 永远不会因为它们而失败。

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

请把 `path` 指向你真正的 E2E 目录，而不是仓库根目录，并排除示例、演示和模板目录。目前建议保持只报告、不让任务失败（[原因](docs/benchmarks/confirmed-p0-precision-20261206.md)）。此 Action 从不执行你的项目。它也已在 GitHub Marketplace 上架：[E2E Skills static scan](https://github.com/marketplace/actions/e2e-skills-static-scan)（[输入和行为](docs/github-action.md)）。

## 了解更多

- [常见问题](docs/faq.md)（英文）：与 ESLint 和 best-practice skill 的比较、准确率与成本的证据、大型测试集、支持的 agent 和平台
- [安装与设置](docs/installation.md)：所有宿主、插件方式、测试生成设置、备忘录、故障排查
- [Scanner 和 GitHub Action](docs/scanner-cli.md)：flags、退出码、INCOMPLETE、CI
- [False-green 案例集](docs/false-green-casebook.md)：从已合并的上游修复中整理的 10 种形态，附公开的 diff 和它为何总是通过
- [24 个 E2E 测试异味](docs/e2e-test-smells.md)：完整目录，并附[审查 AI 生成测试](docs/review-ai-generated-e2e-tests.md)的指南
- 操作指南（英文）：[适用于 Playwright 和 Cypress 的 Claude Code 与 Codex 技能对比](docs/claude-code-codex-skills-for-playwright-cypress.md)、[检查测试是否真的能发现缺陷](docs/do-my-e2e-tests-catch-bugs.md)、[Playwright E2E 测试的变异测试](docs/mutation-testing-playwright-e2e.md)、[用 AI 编码代理调试不稳定的测试](docs/debug-flaky-e2e-tests-with-ai-agent.md)、[检出总是通过的测试的 linter](docs/eslint-front-door.md#is-there-a-linter-for-playwright-or-cypress-tests-that-always-pass)
- [证据与限制](docs/benchmarks/false-green-evidence-20261127.md)：出现比例、holdout、检出、误报、成本；[基准状态与负面结果](benchmarks/STATUS.md)
- 演讲：[通过的 E2E 测试值得信任吗？](https://voidmatcha.art/talks/awskrug-e2e-2026-en)（AWSKRUG Frontend Meetup，英文）和 [Green Isn’t Proof](https://voidmatcha.art/talks/react-day-berlin-2026-en)（React Day Berlin 2026，英文）

<details>
<summary>更多参考资料</summary>

- [可选的测试编写备忘](docs/test-authoring-memo.md)及其[证据记录](docs/benchmarks/test-authoring-memo-v1.md)
- [可选的测试失败策略](docs/test-failure-policy.md)及其[测量摘要](docs/benchmarks/test-failure-policy-v1.md)
- [开源 E2E 测试套件中的 false green 测试（2026-11-26）](docs/benchmarks/oss-false-green-audit-20261126.md)
- [重现一个真实的历史 bug](docs/replay-past-bug.md)：检查测试能否发现项目已经修复过的 bug
- [规则自审](docs/rule-self-audit.md)
- [开源案例研究](docs/case-studies.md)
- [完整历史基准冻结 snapshot（Hugging Face 数据集）](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks)
- [外部证据台账](docs/llm-generated-e2e-test-evidence.md)
- [本地 E2E 规则桥接与推荐 lint](docs/installation.md#optional-project-lint)
- [路线图](docs/roadmap.md)
- [以 ESLint 为第一道关口](docs/eslint-front-door.md)
- 演示视频：[MP4](docs/assets/demo.mp4)

</details>

## 贡献

欢迎提交 bug 报告、误报防护、新模式和翻译；请从 [CONTRIBUTING.md](CONTRIBUTING.md) 开始了解设置和验证要求。跨 agent 维护契约位于 [AGENTS.md](AGENTS.md)。

## 许可证

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha)。在遵守许可证条款的前提下，可以自由使用，包括商业用途；参见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。部分基准测试记录引用了 Playwright 官方 agent 定义（Apache-2.0，Microsoft）。Playwright 是 Microsoft Corporation 的商标，本项目与 Microsoft 没有关联，也未获其认可。
