<h1 align="center">E2E Skills</h1>

<p align="center"><strong>E2E Skills 帮你找出功能出错时仍会通过的 Playwright 和 Cypress 测试。</strong><br />一份简短的备忘帮助编程智能体写出能发现更多缺陷的测试。扫描器无需 AI，也不运行测试，直接检查测试代码。另有三个可选的技能。</p>

<div align="center">
  <a href="docs/assets/false-green-demo.mp4"><img src="docs/assets/false-green-demo.gif" alt="左右分屏。左侧是测试看到的：退出登录、双重验证、密码保护的分享、移除紧急联系人全部通过。右侧是功能被弄坏后实际发生的：旧会话仍能打开工资单，错误的验证码可以登录，错误的密码能打开分享，已移除的联系人仍能申请访问密码库。随后 e2e-reviewer 发现退出登录测试的漏洞，它建议的测试会一直失败，直到应用修好。最后展示两个数字：在开源项目中发现的 350 多个疑似案例，以及视频制作时已合并的 24 个 PR。" width="100%" /></a>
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
<a href="README.md">English</a> | <a href="README.ko.md">한국어</a> | <a href="README.ja.md">日本語</a> | <strong>简体中文</strong>
</p>
<!-- README-CANONICAL-REVISION: sha256=99181d010d79dc396358123d4fbfea2d42eededa0a8ddc2fe901777c595dc18d; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**错误的 2FA 验证码也能登录。退出登录后，复制的会话令牌依然有效。而两个测试都通过了。** 这是我们在两个开源项目的本地副本中故意弄坏功能后得到的结果；加强后的测试都已被合并（[看看我们弄坏了什么](#false-green-是什么样子)）。

<!-- Talk slide cover; source: https://voidmatcha.art/decks/green-isnt-proof-v311/slide01.jpg -->
<p align="center">
  <a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">
    <img src="docs/assets/react-day-berlin-2026.jpg" alt="React Day Berlin 2026: Green Isn’t Proof: Verifying AI-Generated React E2E Tests, by Yongjae Lee" width="640" />
  </a>
  <br />
  <sub><a href="https://gitnation.com/contents/green-isnt-proof-verifying-ai-generated-react-e2e-tests">React Day Berlin 2026 演讲</a><br /><a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">Green Isn’t Proof: Verifying AI-Generated React E2E Tests</a></sub>
</p>

如果要验证的功能出了问题，测试却仍然通过，就会出现 **false green**。`e2e-skills` 是用于 Playwright 和 Cypress 端到端（E2E）测试的开源工具：一份放进编程智能体指令文件的[备忘](docs/test-authoring-memo.md)，一个无需 AI、可在本地或 CI 中运行的扫描器，以及三个可选的技能。这些技能已在 Claude Code 和 Codex 上验证过，也可以通过 skills CLI 安装到其他 50 多种编程智能体中。

<p align="center"><a href="https://www.kimi.ai/resources/software-testing-skills"><img src="docs/assets/kimi-software-testing-skills.png" alt="Kimi 官方网站的《AI Software Testing Skills for Smarter QA Automation》中收录的 e2e-skills" width="100%" /></a></p>

<p align="center">
  <sub>已收录于 Kimi 官方网站的《AI Software Testing Skills for Smarter QA Automation》页面。</sub>
</p>

- **加入备忘后，agent 编写的测试能发现更多缺陷。** 我们在 3 个小型开源应用的 6 个功能中注入 58 个缺陷进行测量，检出率从 61.5% 提高到 76.1%。其中一半是错误路径上的缺陷，几乎所有提升都来自这部分（[测量方法和局限](docs/benchmarks/memo-real-apps-20270102.md)）。
- **scanner 不需要 AI。** 它在本地或 CI 中找出不可能失败的检查，相同的代码得到相同的结果。在我们的测量中，3.12.0 的速度是 3.11.0 的 2 到 3 倍（[变更记录](CHANGELOG.md)）。
- **我们从开源 E2E 测试中选取了 248 个疑似 false green 的案例，确认了其中 241 个。** 其中 5 个案例需要先修复测试才能运行。（[查看验证方法](docs/roadmap.md#suspected-cases)）
- **它们很常见。** 在我们调查的 998 个公开仓库中，8.3% 存在检验登录、支付或数据删除等关键流程的 false green 测试（[测量方法](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)）。
- **维护者合并了这些修复。** 这些发现促成了 26 个已合并的 pull request，涉及 Storybook、code-server、Apache Superset、Strapi 和 Vaultwarden 等项目（[详情](#merged-upstream-fixes)）。
- **我们的 lint 规则已收录于 `eslint-plugin-playwright` 和 `eslint-plugin-cypress`。** Playwright 规则 `no-unnecessary-assertions` 能找出永远不会失败的检查，在推荐配置中默认启用（[#470](https://github.com/mskelton/eslint-plugin-playwright/pull/470)）。同名的 Cypress 规则可按需启用（[#400](https://github.com/cypress-io/eslint-plugin-cypress/pull/400)）。

## 为编程 agent 添加备忘

[测试编写备忘](docs/test-authoring-memo.md#the-memo)是一段约 200 词的英文，放在 `CLAUDE.md` 或 `AGENTS.md` 中。它要求 agent 也测试服务器拒绝请求的情况，并且不要靠修改应用或削弱检查来让失败的测试通过。在项目根目录运行与你的 agent 对应的那一行，或者自行复制内容。加上 `--dry-run` 可以先查看改动。

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host claude --project . --memo   # CLAUDE.md
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host codex --project . --memo    # AGENTS.md
```

没有备忘中的失败处理规则时，Playwright healer 在 16 次修复中有 16 次修改了产品代码；加入规则后，Claude 为 0 次，Codex 为 1 次（[测量](docs/test-authoring-memo.md#failure-handling)）。

## 用一条命令检查 Playwright 和 Cypress 测试

使用 Node.js 22 或更高版本即可在项目根目录运行以下命令，无需单独安装。扫描器不会修改文件，也不会运行测试。扫描时间取决于测试规模。

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills scan tests/ --format text
```

它会先输出已确认的问题，再输出待审查的候选。请把 `tests/` 换成你的 E2E 目录（[scanner 指南](docs/scanner-cli.md)）。

## 安装 skill

skill 是可选的：不安装也能使用 scanner 和备忘。如果你想用平常的话请 agent 审查、修复或编写测试，再安装它们。

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a codex         # Codex
```

或者，把下面这段提示交给你的编码 agent：

```text
Read https://github.com/voidmatcha/e2e-skills/blob/v3.14.0/SETUP.md, set up e2e-skills, then review my E2E tests.
```

安装后即可审查测试并修复失败的测试（Node.js 22.20+）。其他 agent 和插件方式请参阅[安装指南](docs/installation.md)。

## 审查、修复和生成 E2E 测试

开启一个新的 agent 会话，用平常的话提出请求。

提交 PR 前，或在智能体写完测试后，用 `e2e-reviewer` **审查测试**。

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

先从一个 pull request 或一个文件夹开始：在提示词中写明目标，审查就又快又省。

如果测试在本地或 CI 中失败，用 `e2e-debugger` **修复失败的测试**。

```text
This test is failing, fix it.
```

要**生成 Playwright 测试**，请先按[Playwright 官方智能体配置指南](docs/installation.md#manual-generator-setup)设置 planner 和 generator 两个智能体以及 `playwright-test` MCP 服务器。每个项目只需配置一次，之后就可以用 `playwright-test-generator` 为新功能编写测试。

```text
Generate Playwright E2E coverage for apps/web/e2e.
```

### 你会得到什么

每个问题都会给出 `file:line`、测试会漏掉的产品故障和修复建议。下面摘自用 `e2e-reviewer` 实际审查[退出登录演示应用](examples/logout-demo/README.md)的结果（Claude Sonnet，3.12.0；当时较长的版本还会标出严重程度和判定）。

```text
**1 finding (P0): your logout test passes even though logout doesn't end the session on the server.** I found this by reading the code; I didn't run any tests.

### P0, CONFIRMED: `tests/logout.spec.mjs:3`, "logging out ends the session"

**What still passes:** the test only checks the URL and the "You are logged out." message (lines 12–13). Neither shows that the session is gone:

- The handler at `server.mjs:47-48` never calls `sessions.delete(...)`. It only tells the browser to drop its cookie, so a copy of that cookie still opens `/payslip`, with the employee name, net pay and account digits.
...
**Smallest fix:** keep the existing checks, and confirm that the payslip is closed both to this browser and to the old cookie:
...
```

## false green 是什么样子

我们在本地副本中逐一故意弄坏了下面的功能，原来的测试依然通过。

| 弄坏的功能 | 测试结果 | 修复 |
| --- | --- | --- |
| 双重验证接受**错误的验证码** | ✅ 通过 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (已合并) |
| 受密码保护的分享用**错误的密码**就能打开 | ✅ 通过 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (已合并) |
| 已移除的紧急联系人**仍可请求访问密码库** | ✅ 通过 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (已合并) |
| 退出登录后，**旧的会话令牌仍然有效** | ✅ 通过 | [slink](https://github.com/andrii-kryvoviaz/slink/pull/261) (已合并) |

这些功能明天就算坏掉，测试也不会告诉你。退出登录测试的修复如下（有删减）：

```diff
  await logOut(page);
  // 修复前：退出登录会清除此浏览器的 cookie，所以即使服务器从未结束会话，测试也会通过。
  await page.goto('/profile');
  await expect(page).toHaveURL(/login/);
+ // 修复后：询问服务器旧令牌是否仍然有效。
+ const res = await request.post('/api/auth/refresh', { data: { refresh_token: oldToken } });
+ expect(res.status()).toBe(400);
```

还有一些测试根本不可能失败（标识符已更改）：

```ts
// 永远为真：Locator 对象总是存在。
expect(page.getByText('Welcome back')).toBeDefined();

// 只有取得 URL 时才检查令牌。而按现在的写法，永远不会取得。
if (signedUrl) expect(new URL(signedUrl).searchParams.get('token')).toBe(SCOPED_TOKEN);

// “没有发送邮件”的检查。catch 把失败的 expect 也吞掉了。
try { await findMail({ to: user.email }); expect(false).toBeTruthy(); } catch {}
```

scanner 寻找第二组这样的代码形态。第一组需要阅读测试背后的代码，并提出这个问题：如果服务器只返回成功却什么都没做，这个测试还会通过吗？你可以向任何编程 agent 提出它；`e2e-reviewer` 就是围绕这个问题设计的。

目录中收录了 24 种这样的模式（[目录](docs/e2e-test-smells.md)）。

[React 乐观写入示例](examples/react-optimistic-write/README.md)说明了为什么检查乐观 UI 时还需要确认请求和保存后的状态。

## 每个 skill 做什么

| 你想要 | Skill | 你得到 | 工作方式 |
| --- | --- | --- | --- |
| 审查 Playwright 或 Cypress 测试，或一个 PR | [`e2e-reviewer`](skills/e2e-reviewer/SKILL.md) | 按危害从大到小排列的问题，每条附测试会漏掉的故障和修复建议 | 默认只读，仅在被要求时应用修复 |
| 修复失败或不稳定的测试 | [`e2e-debugger`](skills/e2e-debugger/SKILL.md) | 原因（FLAKY、APP-REGRESSION、TEST-DEFECT-FIXED、ENV 或 UNCLEAR）；确认是测试缺陷时给出只改测试的安全修复，不稳定时给出供你审查的修复建议 | 关闭自动重试后将测试重跑 3 次；从不修改产品代码，也不削弱断言 |
| 生成 Playwright 测试 | [`playwright-test-generator`](skills/playwright-test-generator/SKILL.md) | 根据实际页面编写的新 spec，并经过扫描和运行 | 在获批的本地 origin 上打开浏览器；写入测试文件 |
| 不通过 agent 直接扫描 | `e2e-skills scan` | 无需安装目标项目 package 即可得到已确认的问题和待审查的候选 | 只读 |

在 scanner 的结果中，P0 表示测试在功能损坏时仍能通过；P1 涉及可靠性或诊断；P2 涉及维护。

<a id="merged-upstream-fixes"></a>

## 已合入上游的修复

使用 `e2e-skills` 以及由维护者进行的审查促成了 **26 个合入上游的 PR**，涉及项目的 GitHub star 合计 **717,863**（GitHub API 快照：2027-01-01）。

在 [Apache Airflow #79841](https://github.com/apache/airflow/pull/79841) 中，即使变量值存错、描述丢失，导入测试也能通过。现在测试会通过 API 重新读取并核对这两个字段。

> "You are hitting pre-existing failures now that the test is actually being executed."
> （Rancher Desktop 维护者，[rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727)）

star 最多的 5 个项目：

| 仓库 | GitHub Stars | PR | 已修复模式 |
| --- | ---: | --- | --- |
| Storybook | ★92.1k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 操作缺失 `await`，且未验证可见性查询的返回值 |
| code-server | ★80.2k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | Focused test 泄漏、没有 matcher 的 `expect`、被丢弃的可见性读取 |
| Apache Superset | ★76.2k | [apache/superset#48853](https://github.com/apache/superset/pull/48853) | 筛选器测试被跳过，或打开任意抽屉都能通过 |
| Strapi | ★73.7k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 被丢弃的导航/状态检查 |
| Vaultwarden | ★73.6k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | 未在服务器端验证错误的密码和验证码、恢复后的登录以及已移除的联系人 |

见[完整贡献记录](docs/roadmap.md#merged)。

## 我们如何测量

- **先准备已知答案。** 我们故意弄坏一个功能，再看测试或审查能否发现。
- **能运行就运行。** 备忘的结果来自在弄坏的应用上运行测试，而不是模型的意见。
- **隐藏条件后评分。** 需要模型判断时，由两个模型在不知道来自哪种条件的情况下逐条评分。
- **先定规则，再看结果。** 我们在正式运行之前固定通过标准。
- **不如预期的结果也公开。** 我们未能证明审查 skill 比不使用 skill 的同一 agent 发现更多漏洞，因此把它缩减为几句话。

测量记录（英文）：[备忘](docs/benchmarks/memo-real-apps-20270102.md)、[审查 skill](docs/benchmarks/reviewer-minimal-20270102.md)、[开源项目中的 false green](docs/benchmarks/false-green-evidence-20261127.md)

## 常见问题

### 什么是 false green 测试？

false green 测试是指名称所写的功能已经坏掉，却仍然通过的测试。例如，只检查“您已退出登录”提示的退出登录测试，即使旧会话仍能打开账户也会通过。修复方法是检查真正重要的结果：在这个例子中，就是确认旧会话会被拒绝。

### 如何找到那些能通过但什么也没测的 Playwright 或 Cypress 测试？

运行上面的 scanner 做一次快速的机械检查，再让你的编程 agent 或 `e2e-reviewer` 审查 spec 目录。scanner 能发现 Locator 真值判断、藏在 `if` 后面的断言等形态；agent 会阅读测试及其周边代码，判断每一处是否真的有问题。

<details>
<summary>审查范围和执行安全条件详情</summary>

<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->
`e2e-reviewer` Skill 会逐个阅读测试，判断功能什么都不做时测试是否仍会通过，并按危害从大到小报告发现。独立的 `e2e-skills scan` 扫描器会快速检查目录的 24 个模式中可由固定规则判定的部分，并区分报告机械确认的 P0/P1/P2 发现和未经确认的候选项。reviewer 不会运行它，需要扫描时请单独提出。扫描结果中的 `INCOMPLETE` 表示部分代码未被分析，请同时审查这部分。

npm 包中的实验性 assertion mutation 和应用 fault probe，只有在你信任该仓库并批准精确命令（包括其 environment 和 flags）之后，才会执行 target-controlled code。generator 先运行审查器扫描器，再用已获批准的项目测试命令，仅执行自己写的 spec。

<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->

</details>

### 它和 ESLint 插件、Playwright best-practice skill 有什么不同？

一起使用。ESLint 插件在每次提交时标出常见的测试代码错误，best-practice skill 在 agent 编写测试时提供指导。`e2e-skills` 审查你已有的测试，包括 Playwright 官方 agent 生成的测试：scanner 也能在 CI 中运行，reviewer 为每个发现给出证据（[测量结果](docs/faq.md#how-is-this-different-from-eslint-plugin-playwright-and-eslint-plugin-cypress)）。

### 它的准确率如何，一次审查要花多少钱？

我们尚未确认审查 skill 有额外效果。在最近的测量中，只用一句普通的话请 agent 审查时，对 43 个特意制造的漏洞，使用 skill 的发现率为 68.2%，不使用为 62.0%，差异的 95% 区间从 0 开始（[测量方法和局限](docs/benchmarks/reviewer-minimal-20270102.md)）。使用 skill 时，Claude 的审查费用高出 17%。

scanner 不使用模型，因此没有模型费用。token 用量、大型测试套件和早期配置的结果见 [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)（英文）。

### 它会运行我的测试或修改我的代码吗？

reviewer 默认只读；debugger 只修改测试文件。除非你已要求或批准运行测试，否则它会在运行前列出具体的测试命令并征求一次确认。generator 只运行它自己写的 spec（[详情](docs/faq.md#does-it-run-my-tests-or-change-my-code)，[安全](SECURITY.md)）。

**更多问题**（英文）：[如何审查 AI 编写的测试](docs/review-ai-generated-e2e-tests.md)、[我的测试能发现 bug 吗](docs/do-my-e2e-tests-catch-bugs.md)、[Playwright E2E 测试的 mutation testing](docs/do-my-e2e-tests-catch-bugs.md#is-this-mutation-testing)、[找出总是通过的测试的 linter](docs/faq.md#is-there-a-linter-for-tests-that-always-pass)、[用 AI agent 调试 flaky 测试](docs/debug-flaky-e2e-tests-with-ai-agent.md)、[Claude Code 与 Codex skill 对比](docs/claude-code-codex-skills-for-playwright-cypress.md)、[FAQ](docs/faq.md)

## 在 GitHub Actions 中运行 scanner

无需阻断现有 CI 即可直接接入：结果和候选会显示在 job summary 中。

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

请把 `path` 指向你真正的 E2E 目录，而不是仓库根目录，并排除示例、演示和模板目录。此 Action 从不执行你的项目。它也已在 GitHub Marketplace 上架：[E2E Skills static scan](https://github.com/marketplace/actions/e2e-skills-static-scan)（[输入和行为](docs/github-action.md)）。

## 支持环境

支持 macOS 和 Linux。在 Windows 上请使用兼容的 WSL 发行版，并将项目放在 WSL 文件系统内（[平台说明](docs/installation.md)）。

## 了解更多

- [安装与设置](docs/installation.md)
- [scanner 与 CI](docs/scanner-cli.md)
- [测试编写备忘](docs/test-authoring-memo.md)
- [24 种 E2E test smell](docs/e2e-test-smells.md)
- [基准测试结果与方法](docs/benchmarks/false-green-evidence-20261127.md)
- [常见问题](docs/faq.md)
- [全部文档、指南和演讲](docs/README.md)

## 贡献

欢迎提交 bug 报告、误报防护、新模式和翻译；请从 [CONTRIBUTING.md](CONTRIBUTING.md) 开始了解设置和验证要求。

## 许可证

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha)。在遵守许可证条款的前提下，可以自由使用，包括商业用途；参见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。部分基准测试记录引用了 Playwright 官方 agent 定义（Apache-2.0，Microsoft）。Playwright 是 Microsoft Corporation 的商标，本项目与 Microsoft 没有关联，也未获其认可。
