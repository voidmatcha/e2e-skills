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
  <a href="#merged-upstream-fixes"><img alt="Merged PRs" src="https://img.shields.io/badge/merged_PRs-16-1FC07C?style=flat-square&labelColor=black&logo=github"></a>
  <a href="https://github.com/vercel-labs/skills#supported-agents"><img alt="Installs into 50+ agents" src="https://img.shields.io/badge/installs_into-50%2B_agents-37B0E6?style=flat-square&labelColor=black"></a>
  <a href="https://www.skills.sh/voidmatcha/e2e-skills"><img alt="Installs on skills.sh" src="https://img.shields.io/badge/skills.sh_installs-1k%2B-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://www.kimi.ai/resources/software-testing-skills"><img alt="Listed in Kimi testing skills" src="https://img.shields.io/badge/%F0%9F%8E%89_listed_in-Kimi_testing_skills-8B5CF6?style=flat-square&labelColor=black"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/voidmatcha/e2e-skills?style=flat-square&labelColor=black&color=37B0E6"></a>
</p>

<p align="center">
<a href="README.md">English</a> | <a href="README.ko.md">한국어</a> | <a href="README.ja.md">日本語</a> | <strong>简体中文</strong>
</p>
<!-- README-CANONICAL-REVISION: sha256=d674d7d5d7d7bcf523c2974db4fb76025268699de9ecf584124ba19d884fe9fb; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**false green 测试**指的是，即使它所命名的行为已经损坏，测试仍然通过的端到端测试（也称为 always-passing test 或 vacuous assertion）。`e2e-skills` 提供三个面向 Playwright 和 Cypress 端到端（E2E）测试的开源 skill，已在 Claude Code 和 Codex 上测试，也可以通过 skills CLI 安装到 50 多种其他 AI 编程 agent，另附一个免费的命令行 scanner。它们帮你找出测试集中的 false green 测试，并协助编写和修复不会这样通过的测试。每条发现都写给 agent 直接处理：包含行号、证据和修复方法。

- **它们很常见。** 在对 998 个公开仓库的调查中，主要由人维护的热门项目（1k+ star）约每 20 个就有 1 个存在检验登录、支付或数据删除等关键流程的 false green 测试；其中 7 个项目里，我们弄坏了功能，测试依然是绿的（[方法与局限](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)）。
- **大多数都能检出。** 在测试前留出的两组真实缺陷上，scanner 加 front-door ESLint 配置找出候选，再由 Claude Opus 逐个验证，检出了维护者后来修复的 179 个 false green 中的 145 个，同时也标记了 314 行正确代码中的 57 行（[方法与局限](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)）。
- **维护者合并了这些修复。** 这些发现促成了 16 个已合并的 pull request，涉及 Storybook、code-server、Strapi、Ghost 和 SvelteKit 等项目（[全部 16 个](#merged-upstream-fixes)）。

检出率于 2026 年 12 月用 3.10.0 重新测量；普遍性调查于 2026 年 11 月进行。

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

<details>
<summary>测试生成：一次性的项目设置</summary>

`playwright-test-generator` 通过 `playwright-test` MCP 服务器驱动 Playwright 官方测试 agent。首次使用时，如果缺少这些 agent，它会停止，并告诉你在 Playwright 项目根目录运行一条命令。它从不自行运行这条命令：


```bash
npx --no-install playwright init-agents --loop=claude   # Claude Code
npx --no-install playwright init-agents --loop=codex    # Codex
```


`--no-install` 使用项目中已安装的 Playwright。该命令可能写入 agent 定义、MCP 配置和 seed 文件；请先在[安装指南](docs/installation.md#manual-generator-setup)中查看其影响。然后重启 agent，并批准项目的 `playwright-test` MCP 服务器。Codex 还需要在受信任项目的 `.codex/config.toml` 中添加会话级条目（[设置步骤](docs/installation.md#codex)）。只有三项都满足时才能开始生成：你已安装并批准官方 agent，宿主元数据或已加载的 agent 定义确认其已注册，且会话中出现 `playwright-test` MCP 服务器的 `generator_write_test` 工具。

官方 Playwright agent 生成测试后，skill 会扫描这些测试，并仅用你批准的命令运行新 spec；跳过或未完成的检查都会报告。仅凭扫描不能证明行为覆盖：请让 `e2e-reviewer` 做语义审查，或明确选择对某项行为做运行时验证。参见[生成门禁和修复次数限制](skills/playwright-test-generator/references/execution-and-report.md)以及可选的[失败策略](docs/test-failure-policy.md)。

</details>

<details>
<summary>其他 agent、插件安装和故障排查</summary>

对于其他[支持的 agent](https://github.com/vercel-labs/skills#supported-agents)，请在同一命令中使用 `-a <agent>`。除非确实需要所有 agent，否则请避免 `--all`（`npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 -g --all`）：它会在主目录中为 50 多个受支持的 agent 各创建一个点目录，并对不支持全局安装的 agent 报告失败。CLI 和 skill 版本（`#v3.12.0`，与 scanner 为同一版本）均已固定。开启一个新的 agent 会话，然后确认 skill 列表（例如 Claude Code 中的 `/skills`）里出现了 `e2e-reviewer`、`e2e-debugger` 和 `playwright-test-generator`。

除了 skills CLI，也可以把同样的三个 skill 作为插件安装。两种方式只选一种：插件 skill 带有命名空间，同时安装会让每个 skill 加载两次。

```text
/plugin marketplace add voidmatcha/e2e-skills
/plugin install e2e-skills@voidmatcha
```

```text
codex plugin marketplace add voidmatcha/e2e-skills
codex plugin add e2e-skills@voidmatcha
```

第一组用于 Claude Code，第二组用于 Codex。测试生成仍然需要上面的项目设置。

如果 skill 没有出现，或生成一直未就绪，请运行只读诊断，检查已安装的 skill、官方 agent 和 MCP 配置：


```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills doctor --host claude --project /path/to/playwright-project
```

`doctor` 需要 Node.js 22.20+。Codex 请使用 `--host codex`。该命令先输出 JSON 报告，再输出一段带编号后续步骤的简短摘要。退出码 1 表示所检查的内容有缺失或不一致；被报告为与本软件包不同的 skill（其他版本或本地修改）仍会正常加载。前提条件、可同时完成项目设置的安装器以及手动设置，请参阅[安装指南](docs/installation.md)。

</details>

### 支持环境

支持 macOS 和 Linux（Windows 见下文），scanner 需要 Node.js 22+，安装和 `doctor` 需要 Node.js 22.20+，支持 Playwright 和 Cypress。

<details>
<summary>执行条件和各平台说明</summary>

请用这些 skill 配合真实应用及其 E2E 测试集使用。审查和修复失败测试支持 Playwright 与 Cypress，生成仅支持 Playwright。

随附的 shell 脚本面向常规的 macOS/Linux 布局，使用 `/bin/bash` 以及启动器所需的固定系统可执行文件路径。要在 Windows 上运行这些脚本，请使用兼容的 WSL 发行版，并将项目放在 WSL 文件系统内。独立的 npm 扫描器也接受 Windows 本地驱动器路径。这是实验性功能：CI 会在 Windows Server x64 上安装并运行一次小型扫描，尚未在大型项目上测试。不支持网络共享和设备路径。NixOS，以及仅通过 Nix、pyenv、Conda 或 nvm 安装的工具，并不都能被自动发现。对于 scanner，请把 `E2E_SKILLS_NODE_BIN` 设为这类管理器安装的 Node.js 22+ 可执行文件的绝对路径；`e2e-skills doctor` 会检查它，并在主目录下的 nvm、fnm、volta、mise 或 asdf 中找到时，打印需要添加的完整 `export` 行。Ubuntu 24.04 的 `nodejs` 软件包（18.19）版本过旧。Alpine 需要先安装 `bash`；NixOS 没有 `/bin/bash`。缺少受信任的工具时，相关操作会停止；不要通过环境中的 `PATH` 查找绕过这一边界。请从宿主实际提供的 skill 位置解析 skill 资源，包括插件缓存和自定义安装位置，而不是猜测的主目录。

生成需要获批的 loopback origin，写入还需要隔离的测试数据；请参阅[生成安全规则](skills/playwright-test-generator/SKILL.md)和[信任边界](SECURITY.md)。

版本历史见 [CHANGELOG.md](CHANGELOG.md)。

</details>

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

**生成测试**用 `playwright-test-generator`：新功能需要测试覆盖时使用（需先完成上面的一次性设置）。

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

<details>
<summary>完整示例和 scanner 输出</summary>

这个 Playwright 测试看起来合理，但它只证明 `Locator` 对象被创建了：

```typescript
import { expect, test } from '@playwright/test';

test('shows the welcome message', async ({ page }) => {
  await page.goto('/dashboard');
  expect(page.getByText('Welcome back')).toBeDefined();
  expect(page.locator('.user-badge')).not.toBeNull();
});
```

内置 scanner 无需项目配置即可捕获这些 false green 断言。下面是文本报告（不加 `--format text` 时，scanner 以 JSON 输出相同结果）：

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

由于这次运行报告了 P0 发现，`e2e-skills scan` 会以退出码 1 结束。

**可执行示例：** [React 乐观写入证明](examples/react-optimistic-write/README.md) 展示了为什么乐观 UI 需要请求和持久化证明，而不只是可见状态。

</details>

<details>
<summary>按严重程度查看全部 24 个模式</summary>

该目录包含 24 个稳定的 Playwright/Cypress 测试异味。最常见的 false green 形态包括 Locator 真值判断、缺失断言、吞掉错误、focused tests、缺失认证，以及没有网络调用证明的乐观 UI 检查。参见[完整分类与依据](docs/e2e-test-smells.md)。

有些模式需要应用代码，而不仅是测试。对于 `#22` 乐观 UI，审查需要承诺写入的测试或验收约定，以及相关应用代码；不会仅凭 spec 推断请求缺失。

### 检测到的 24 个模式：按严重程度分组

#### P0：必须修复（静默恒绿）

功能损坏时测试仍会通过，因为没有发生真实验证。

| # | 模式 | 修改前 | 修改后 |
|---|---------|--------|-------|
| 1 | **名称与断言不匹配** | 名称说的是 "status"，但只检查 `toBeVisible()` | 添加 status 内容断言，或重命名为匹配实际检查 |
| 2 | **Then 缺失**（唯一证据是成功提示时为 P1） | 执行 cancel action，验证文本已恢复，但输入框仍然可见？删除只用成功 toast 确认 | 同时验证已恢复状态和已关闭状态；从服务器重新读取已保存的状态 |
| 3 | **吞掉错误** | spec 中的 `try/catch`，POM 中的 `.catch(() => {})` | 让错误导致失败；从 POM methods 中移除 silent catch |
| 3b | **Cypress `uncaught:exception` 抑制** | `cy.on('uncaught:exception', () => false)` 会忽略所有应用错误；不重新抛出错误的 `fail` handler 也会让失败的测试通过 | 将 handler 限定到特定已知错误；重新抛出未知错误；`fail` handler 必须以 `throw error` 结束 |
| 4 | **空洞或削弱重试的断言** (P0/P1) | P0：不变量谓词和 Locator 真值判断。P1：较弱的挂载证明；一次性读取的值/URL；zero-timeout 重试/截止时间风险；未证明的缺失状态；可能为空的集合上的断言循环；遗漏已承诺 accessible name 的 ARIA snapshots | 使用有意义的边界和 web-first 自动重试断言；通过同一 locator 的证据，或精确的 selector/fixture 映射及相关状态的正向断言验证缺失状态，保持原场景，在断言循环前证明集合非空，并让已承诺的 accessible names 保持 load-bearing |
| 5 | **绕过模式** (5a P0, 5b P1) | `if (await el.isVisible()) { expect(...) }`；没有注释的 `{ force: true }` | 始终断言；把环境检查移到 `beforeEach`；给 force:true 添加 `// JUSTIFIED:` |
| 7 | **Focused test 泄漏** | 提交了 `test.only(...)`: CI 只运行一个测试，默默跳过其余测试 | 删除 `.only`；使用 `--grep` 或 `--spec` 做本地聚焦 |
| 8 | **断言缺失** | 被丢弃的 locator/boolean 是该场景唯一的验证，或像 `expect(x).toBeVisible;` 一样未调用 matcher | 添加 `await expect(locator).toBeVisible()`；当已存在独立的验证或失败证据时，跳过 8a/8b |
| 12 | **认证设置缺失** | 缺少 login/`storageState`/auth fixture 时，protected-route spec 会通过，因为泛化断言也匹配 login/wrong surface | 添加 `beforeEach` login，配置 `storageState`，或使用 auth fixture；不要把正常的 auth-caused failure 归类为 P0 |

#### P1：应修复（诊断质量差 / 浪费 CI 时间）

测试能运行，但会误导开发者、浪费 CI 时间，或埋下未来回归。

| # | 模式 | 修改前 | 修改后 |
|---|---------|--------|-------|
| 6 | **直接 DOM 查询** | `evaluate()` 中的 `document.querySelector` | 使用框架的 locator/query API（`locator` / `cy.get`） |
| 9 | **硬编码等待** | `waitForTimeout(2000)` / `cy.wait(2000)` / `waitForLoadState('networkidle')` | 依赖框架自动等待；使用基于条件的等待 |
| 10 | **不稳定测试模式** | 没有注释的 `items.nth(2)`；`test.describe.serial()`；未限定作用域的 accessible-name substring（10c）；Cypress async callbacks、被赋值的 `cy` commands，或继续串接的 action chains（10d–10f） | 使用稳定且限定作用域的 locators 和自包含测试；让 Cypress 工作留在其 command chain 中，不要把 Chainables 赋值为普通值，并在 actions 后重新查询 |
| 13 | **POM 使用不一致** | 原始操作绕过了源码中已确立的同页面 POM 边界；仅有 POM 存在并不足够 | 复用已证实的边界；不要仅因为存在 POM 就凭空创建 wrapper |
| 14 | **硬编码凭据** | 测试代码中的 `loginPage.login('demo-admin', '<literal-password>')` | 使用 `process.env.TEST_USER`、Playwright config secrets 或 test data fixtures |
| 15 | **`expect()` 缺失 `await`** | Async Locator/Page web-first matcher Promise 没有被排序或观察；rejection 通常稍后才暴露，归因更差 | `await` 或 return matcher Promise；sync value matchers 被排除 |
| 16 | **action 缺失 `await`** | Actionability、action ordering 或 navigation 可能与后续工作竞态；rejection 通常稍后才暴露，归因更差 | `await` 或 return action Promise |
| 17 | **不建议直接使用 Page selector API** | 基于 selector 的 `page.click`、`page.fill` 及相关 Page actions 跳过 Locator 层 | 使用 Locator actions，以获得组合性、strictness、复用和更清晰的 failure |
| 18 | **过度使用 `expect.soft()`** | 关键 soft assertions 在 hard scenario gate 之前运行，因此前置条件损坏后 dependent work 仍会继续 | 先对主要状态做 hard-gate；仅对独立细节使用 `soft` |
| 19 | **测试代码中的模块级可变状态** | 测试工具中第 0 列的 `let seq = 0;` 或被修改的 `const cache = new Map()`，它会在长生命周期 worker 中跨测试保留，并在并行 workers 间冲突 | 删除 counter；从 `Date.now()` + `Math.random().toString(36).slice(2, 8)` 派生唯一性，或把状态移入 `test.beforeEach` |
| 20 | **未 mock 的真实后端写入** | Signup/checkout spec 触达共享或持久状态，却没有受控测试边界 | Stub 该写入，或证明存在 disposable container、rollback fixture、isolated tenant/database 或等价的受控 backend |
| 22 | **乐观 UI 缺少调用证明** | Like-toggle test 断言 `aria-pressed` 翻转: UI 乐观更新，POST 被删除时仍会通过 | 将 UI assertion 与 `page.waitForRequest()`（点击前 armed）或 route-hit flag 配对；测试承诺持久化时，再加上从服务器重新读取的检查（API `GET`，或从服务器读取的 reload） |

#### P2：可择机修复（维护性 / 鲁棒性）

弱但不一定错误；重构时处理。

| # | 模式 | 修改前 | 修改后 |
|---|---------|--------|-------|
| 11 | **YAGNI + Zombie Specs** | `clickEdit()` 从未被调用；无理由的空 wrapper class；整个 spec 被另一个 spec 重复；没有理由的 skip | 删除未使用成员和 zombie specs；为保留的 skip 说明理由，并为长期跳过项设置复查节点；只有在确实能移除无意义间接层时，才内联 single-use helpers |
| 21 | **手动捕获的 session 文件依赖** | `storageState: 'auth/member.json'` 只由手动 capture script 生成；CI 上会缺失，也会悄悄过期 | 以编程方式重新生成 session（API-login helper 或 `setup` project）；manual files 只作为带 programmatic fallback 的 cache |
| 23 | **Fixture 忽略渲染保护条件** | Liked-tab fixture seed 了 `liked: false`；card component 对每个 item 都 `return null`，让空 UI 看起来像 infra flake | 在 seeding 前读取 item component 的 early returns/filters；seed fields 以通过被测 view 的每个 guard |


</details>

<a id="merged-upstream-fixes"></a>

## 已合入上游的修复

`e2e-reviewer` 发现的问题促成了 **16 个合入上游的 PR**，涉及项目的 GitHub star 合计 **502,161**（GitHub API 快照：2026-10-20，ngx-bootstrap 为 2026-12-03）。

> "You are hitting pre-existing failures now that the test is actually being executed."
> （Rancher Desktop 维护者，[rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727)）

star 最多的 5 个项目：

| 仓库 | GitHub Stars | PR | 已修复模式 |
| --- | ---: | --- | --- |
| Storybook | ★91.3k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 操作缺失 `await`，且未验证可见性查询的返回值 |
| code-server | ★79.7k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | Focused test 泄漏、没有 matcher 的 `expect`、被丢弃的可见性读取 |
| Strapi | ★73.3k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 被丢弃的导航/状态检查 |
| Ghost | ★55.6k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | Promise 值的禁用状态断言 |
| Cal.com | ★49.2k | [calcom/cal.diy#28486](https://github.com/calcom/cal.diy/pull/28486) | E2E 流程中的弱断言模式 |

<details>
<summary>另外 11 个已合入的修复</summary>

| 仓库 | GitHub Stars | PR | 已修复模式 |
| --- | ---: | --- | --- |
| Bruno | ★47.7k | [usebruno/bruno#8317](https://github.com/usebruno/bruno/pull/8317) | 断言与等待可靠性修复 |
| Qwik | ★22.1k | [QwikDev/qwik#8777](https://github.com/QwikDev/qwik/pull/8777) | Locator/handle 存在性检查 |
| SvelteKit | ★20.9k | [sveltejs/kit#16068](https://github.com/sveltejs/kit/pull/16068) | 未等待的 Playwright 断言 |
| Element Web | ★13.6k | [element-hq/element-web#32801](https://github.com/element-hq/element-web/pull/32801) | Locator null-check 风格断言 |
| FiftyOne | ★11.2k | [voxel51/fiftyone#7851](https://github.com/voxel51/fiftyone/pull/7851) | Locator 定义检查改为可见的 duplicate-name 错误断言 |
| Carbon Design System | ★9.6k | [carbon-design-system/carbon#22564](https://github.com/carbon-design-system/carbon/pull/22564) | Locator 真值判断改为 web-first 断言 |
| Rancher Desktop | ★7.4k | [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/pull/10557) | `not.toBeNull()` Locator 检查改为可见的 WSL integration-name 断言 |
| Apache Zeppelin | ★6.7k | [apache/zeppelin#5180](https://github.com/apache/zeppelin/pull/5180) | 恒为真的断言与静默跳过的守卫检查 |
| MUI X | ★5.9k | [mui/mui-x#22982](https://github.com/mui/mui-x/pull/22982) | UI handle 检查改为状态断言 |
| ngx-bootstrap | ★5.5k | [valor-software/ngx-bootstrap#6854](https://github.com/valor-software/ngx-bootstrap/pull/6854) | 将条件中隐藏的标签页检查改为真实断言，该 spec 现在会在 CI 中运行 |
| module-federation/core | ★2.7k | [module-federation/core#4826](https://github.com/module-federation/core/pull/4826) | Cypress spec 中冗余的 blanket `uncaught:exception` 抑制 |

</details>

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

| | 作用 | 运行时机 | 找出功能出问题时仍通过的测试 |
| --- | --- | --- | --- |
| ESLint 插件 | 标出常见的测试代码错误 | 每次提交时或在编辑器中 | 部分：常见形态 |
| best-practice skill | 在 agent 编写测试时提供指导 | agent 编写时 | 指导编写；没有 scanner 或 CI 步骤 |
| `e2e-skills` | 扫描并审查现有测试和 pull request | 按需运行，或用 scanner 在 CI 中运行 | 为每个问题附上证据，审查现有测试 |

### 它的准确率如何，一次审查要花多少钱？

在两组预先留出的数据上（基于 3.10.0 测量），它抓到了 179 个 false green 中的 145 个，同时也标记了 314 行标注为正确的代码中的 57 行（[holdout 数据](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)）。在一次 3.10.1 的 Claude Sonnet 运行中，审查读完了一个 100 个 spec 的测试集中的全部 100 个，用时 6.4 分钟，花费 2.77 美元（[证据与限制](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)）。3.11.0 和 3.12.0 改变了审查读取和报告的内容，但这些数字没有在这两个版本上重新测量。用两个 Codex 模型在 20 个仓库上检查 3.12.0 时，审查 skill 以相近的成本找到了与不使用 skill 的同一 agent 一样多的已知漏洞（各为 40 次中的 34 次），并且更常把它们列入前三项（28 次对 12 次）（[方法与限制](docs/benchmarks/reviewer-short-skill-20261224.md)）。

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

<details>
<summary>测得的精确度和可选的门禁</summary>

在 73 个公开项目中，scanner 报告的已确认 P0 都是真正总会通过的写法，但大多在演示或模板测试里；14 条结果太少，无法限定误报率的范围。即使只扫描 E2E 目录，大多数扫描仍是 INCOMPLETE（[测量结果](docs/benchmarks/confirmed-p0-precision-20261206.md)）。如果仍想设置门禁，只阻止 pull request 所改文件中新出现的已确认 P0：设置 `fail-on: p0`、`fail-scope: changed` 和 `compare-base: true`，并在 checkout 步骤中加入 `fetch-depth: 0`。

</details>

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
<summary>独立 scanner 详情</summary>

无需安装 skill，即可在本地或 CI 中运行 scanner（需要 Node.js 22+）：

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan path/to/tests --format text
```

审查 skill 内置了相同的 scanner，在你要求扫描时运行。它会区分报告机械确认的发现和未经确认的候选项，不执行测试，也无法判断测试是否证明了预期行为。TypeScript 解析器已随附；内置 scanner 默认不下载工具，也不加载项目配置。

`INCOMPLETE` 表示部分代码未被分析，并不表示测试失败，通常对应退出码 2。即使使用 `--allow-incomplete`，退出码 0 仍不能证明结果干净。保留的候选仍需审查；`P0=0` 不能清除这些候选。JSON 报告使用 `--format json`，私有文本报告使用 `--report-file <new-file>`。

分析未完成时，文本输出会在 **Why incomplete** 中按原因汇总未解决的诊断，并显示数量、涉及文件和检查提示。JSON 保留完整的 `execution.diagnostics`，并新增 `incompleteSummary`（`total` 和 `groups`）。提示只指出需要检查的代码，不代表该代码已经检查。Action 作业摘要也显示这些原因，但会限制显示数量。

使用 `--project-eslint --trust-project` 执行项目 ESLint 需要明确信任 checkout，并批准准确的命令。`--fail-on p0-candidate`、`--allow-incomplete`、`--trust-module`、退出码、覆盖限制和安装故障排查见 [scanner 指南](docs/scanner-cli.md)，信任边界见 [SECURITY.md](SECURITY.md)。


> **读取边界。**
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:START -->
> Bundled checks 会报告请求路径下的 source。Framework provenance resolution 也可能读取同一项目其他位置的相对 fixture/support imports。
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:END -->

<!-- README-CONTRACT:SCANNER-EXTENSIONS:START -->
内置检查读取 `.ts`、`.js`、`.tsx`、`.jsx`、`.mts`、`.mjs`、`.cts`、`.cjs` 源文件。
<!-- README-CONTRACT:SCANNER-EXTENSIONS:END -->

</details>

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
