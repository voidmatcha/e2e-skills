<div align="center">
  <img src="docs/assets/finding-locator-truthiness.png" alt="tests/sign-in.spec.mjs:7 の P0 指摘: expect(page.getByText('Welcome back')).toBeTruthy() は Locator オブジェクトが常に存在するため、サインインのクリックハンドラーが空でも成功します。スキャナーが確認し、レビュアーが修正案 await expect(page.getByText('Welcome back')).toBeVisible() を示します。" width="100%" />
</div>

<h1 align="center">E2E Skills</h1>

<p align="center"><strong>Claude Code と Codex のスキルで、アプリが壊れていても成功してしまう Playwright と Cypress のテストを見つけます。</strong></p>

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
<a href="README.md">English</a> | <a href="README.ko.md">한국어</a> | <strong>日本語</strong> | <a href="README.zh-cn.md">简体中文</a>
</p>

<!-- README-CANONICAL-REVISION: sha256=d674d7d5d7d7bcf523c2974db4fb76025268699de9ecf584124ba19d884fe9fb; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**false-green テスト**とは、名前で示した動作が壊れていても成功する E2E（エンドツーエンド）テストのことです（always-passing test、vacuous assertion とも呼ばれます）。`e2e-skills` は、Playwright と Cypress の E2E テスト向けオープンソース skill 3 つと、無料のコマンドライン scanner です。Claude Code と Codex でテストしており、skills CLI でその他 50 以上のコーディング agent にもインストールできます。スイートの中の false-green テストを見つけ、そうならないテストの作成と修正を手伝います。指摘はエージェントがそのまま対応できるよう、行、根拠、修正案をまとめて示します。

- **よくあります。** 公開リポジトリ 998 件の調査では、主に人が保守する人気プロジェクト（スター 1,000 以上）の約 20 件に 1 件が、ログイン、決済、データ削除といった重要なフローの false-green テストを抱えています。そのうち 7 件では、実際に機能を壊してもテストは成功したままでした（[方法と限界](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)）。
- **ほとんどを検出できます。** 検査前に分けておいた 2 組の実際のバグでは、scanner と front-door ESLint 設定で見つけた候補を Claude Opus が 1 件ずつ検証し、maintainer が後で修正した false green 179 件のうち 145 件を検出しました。正しい行 314 行のうち 57 行も指摘しています（[方法と限界](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)）。
- **maintainer が修正をマージしました。** 検出結果は、Storybook、code-server、Strapi、Ghost、SvelteKit などのプロジェクトで 16 件の pull request のマージにつながりました（[16 件すべて](#merged-upstream-fixes)）。

検出率は 2026 年 12 月に 3.10.0 で測り直し、実態調査は 2026 年 11 月に行いました。

**併用できます。** best-practice skill や Playwright 公式の test agent はテストを書く手助けをし、`e2e-skills` はすでにあるテストを、それらの agent が生成したものも含めて検査します。`eslint-plugin-playwright` や `eslint-plugin-cypress` とも併用できます。

## Playwright と Cypress のテストを 30 秒でスキャンする

インストール不要、プロジェクトの変更なし、読み取り専用です（Node.js 22+）。

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan tests/ --format text
```

確認済みの問題を先に、続いてレビューすべき候補を表示します。終了コード 1 は、確認済みの重大（P0）な問題が見つかったことを示します。`INCOMPLETE` はコードの一部を解析できなかったことを意味するため、リポジトリのルートではなく E2E フォルダーをスキャンしてください（[スキャナーガイド](docs/scanner-cli.md)）。

**Green Isn’t Proof.** [いいねのデモ](examples/optimistic-like-demo/README.md)では、アプリが POST を送信しなくてもハートが点灯します。次の PR では、保存リクエストが送られない場合やサーバーが拒否した場合に、どの検証が失敗するか確認しましょう。

## skill をインストールする

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a codex         # Codex
```

または、コーディングエージェントに次のプロンプトを渡してください。

```text
Read https://github.com/voidmatcha/e2e-skills/blob/v3.12.0/SETUP.md, set up e2e-skills, then review my E2E tests.
```

インストールには Node.js 22.20+ が必要です。レビューと失敗テストの修正はすぐに使えます。テスト生成には、一度だけのプロジェクト設定が必要です。ほかのエージェント、[プラグインでのインストール](docs/installation.md#plugin-install)、`e2e-skills doctor` によるトラブルシューティングは[インストールガイド](docs/installation.md)を参照してください。任意で、[テスト作成メモ](docs/test-authoring-memo.md#the-memo)をプロジェクトの `AGENTS.md` または `CLAUDE.md` に追加できます（[手順](docs/installation.md#optional-memo-and-failure-policy)）。

<details>
<summary>テスト生成: 一度だけ行うプロジェクト設定</summary>

`playwright-test-generator` は `playwright-test` MCP サーバーを通じて Playwright 公式のテストエージェントを使います。初回の使用時にこのエージェントがなければ、生成を止めて、Playwright プロジェクトのルートで実行するコマンドを 1 つ案内します。このコマンドをスキル自身が実行することはありません。

```bash
npx --no-install playwright init-agents --loop=claude   # Claude Code
npx --no-install playwright init-agents --loop=codex    # Codex
```

`--no-install` はプロジェクトにインストール済みの Playwright を使います。このコマンドはエージェント定義、MCP 設定、seed ファイルを書き込む場合があります。[インストールガイド](docs/installation.md#manual-generator-setup)で影響を確認してください。その後エージェントを再起動し、プロジェクトの `playwright-test` MCP サーバーを承認します。Codex では、信頼済みプロジェクトの `.codex/config.toml` にセッション全体で使えるエントリーも必要です（[設定手順](docs/installation.md#codex)）。生成を始められるのは、次の 3 つがすべてそろったときです。公式エージェントをインストールして承認していること、ホストのメタデータまたは読み込まれたエージェント定義で登録が確認できること、セッションに `playwright-test` MCP サーバーの `generator_write_test` ツールが表示されていること。

公式 Playwright エージェントがテストを生成した後、スキルはスキャンを行い、承認済みのコマンドで新しい spec のみ実行します。スキップや未完了の確認は報告します。スキャンだけでは動作の網羅性を証明できません。意味的なレビューは `e2e-reviewer` に依頼するか、特定の 1 つの動作についてランタイム検証を明示的に依頼してください。[生成のゲートと修正回数の上限](skills/playwright-test-generator/references/execution-and-report.md)と任意の[失敗時のポリシー](docs/test-failure-policy.md)も参照してください。

</details>

<details>
<summary>ほかのエージェント、プラグインでのインストール、トラブルシューティング</summary>

ほかの[対応エージェント](https://github.com/vercel-labs/skills#supported-agents)には、同じコマンドで `-a <agent>` を使ってください。すべてのエージェントが必要な場合を除き、`--all`（`npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 -g --all`）は避けてください。対応する 50 以上のエージェントごとにホームフォルダーへドットディレクトリを作り、グローバルインストールに対応しないエージェントでは失敗を報告します。CLI とスキルのリリース（`#v3.12.0`、スキャナーと同じリリース）は固定されています。新しいエージェントのセッションを開始し、スキル一覧（Claude Code なら `/skills`）に `e2e-reviewer`、`e2e-debugger`、`playwright-test-generator` が表示されることを確認してください。

skills CLI の代わりに、同じ 3 つのスキルをプラグインとしてインストールすることもできます。どちらか一方だけを使ってください。プラグインのスキルには名前空間が付くため、両方を入れるとすべてのスキルが 2 回読み込まれます。

```text
/plugin marketplace add voidmatcha/e2e-skills
/plugin install e2e-skills@voidmatcha
```

```text
codex plugin marketplace add voidmatcha/e2e-skills
codex plugin add e2e-skills@voidmatcha
```

1 つ目は Claude Code 用、2 つ目は Codex 用です。テスト生成には、引き続き上記のプロジェクト設定が必要です。

スキルが表示されない、または生成の準備が整わない場合は、インストール済みスキル、公式エージェント、MCP 設定を調べる読み取り専用の診断を実行してください。

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills doctor --host claude --project /path/to/playwright-project
```

`doctor` には Node.js 22.20+ が必要です。Codex では `--host codex` を使ってください。このコマンドは JSON レポートに続けて、次の手順を番号付きでまとめた短い要約を表示します。終了コード 1 は、確認した項目に不足または差異があることを示します。このパッケージと異なると報告されたスキル（別のリリースまたはローカルでの編集）も、そのまま読み込まれます。前提条件、プロジェクト設定まで行うインストーラー、手動設定については[インストールガイド](docs/installation.md)を参照してください。

</details>

### 対応環境

macOS と Linux（Windows は下記参照）、scanner は Node.js 22+、インストールと `doctor` は Node.js 22.20+ が必要で、Playwright と Cypress に対応しています。

<details>
<summary>実行条件とプラットフォーム別の注意</summary>

実際のアプリケーションとその E2E suite と併せて使ってください。レビューと失敗テストの修正は Playwright/Cypress、生成は Playwright のみを対象とします。

同梱のシェルスクリプトは、`/bin/bash` と、ランチャーが要求する固定のシステム実行ファイルパスを使う一般的な macOS/Linux 構成を対象としています。Windows でこれらのスクリプトを実行するには、互換性のある WSL ディストリビューションと WSL ファイルシステム内のプロジェクトが必要です。単体の npm スキャナーは Windows のローカルドライブのパスも受け付けます。これは試験的な機能です。CI で Windows Server x64 にインストールして小さなスキャンを実行していますが、大きなプロジェクトでは未検証です。ネットワーク共有とデバイスパスは対象外です。NixOS や、Nix・pyenv・Conda・nvm だけで導入したツールは、すべてが自動検出されるわけではありません。scanner には、こうしたマネージャーで入れた Node.js 22+ の実行ファイルの絶対パスを `E2E_SKILLS_NODE_BIN` に設定してください。`e2e-skills doctor` がそれを確認し、ホームディレクトリの nvm・fnm・volta・mise・asdf で見つけた場合は、追加すべき `export` 行をそのまま表示します。Ubuntu 24.04 の `nodejs` パッケージ (18.19) は古すぎます。Alpine では `bash` のインストールが必要で、NixOS には `/bin/bash` がありません。信頼できるツールが見つからない場合は、該当の操作が停止します。環境の `PATH` を探索してこの境界を回避しないでください。スキルのリソースは、推測したホームディレクトリではなく、プラグインキャッシュやカスタムインストールを含め、ホストが実際に提供するスキルの場所から解決してください。

生成には、承認済みの loopback origin と、書き込み用に隔離されたテストデータが必要です。[生成時の安全ルール](skills/playwright-test-generator/SKILL.md)と[信頼の境界](SECURITY.md)を参照してください。

バージョン履歴は [CHANGELOG.md](CHANGELOG.md) にまとめています。

</details>

<!-- Talk slide cover; source: https://voidmatcha.art/decks/green-isnt-proof-v311/slide01.jpg -->
<p align="center">
  <a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">
    <img src="docs/assets/react-day-berlin-2026.jpg" alt="React Day Berlin 2026: Green Isn’t Proof: Verifying AI-Generated React E2E Tests, by Yongjae Lee" width="640" />
  </a>
  <br />
  <sub><a href="https://gitnation.com/contents/green-isnt-proof-verifying-ai-generated-react-e2e-tests">React Day Berlin 2026 で発表</a><br /><a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">Green Isn’t Proof: Verifying AI-Generated React E2E Tests</a></sub>
</p>

<p align="center"><a href="https://www.kimi.ai/resources/software-testing-skills"><img src="docs/assets/kimi-software-testing-skills.png" alt="Kimi 公式サイトの「AI Software Testing Skills for Smarter QA Automation」に掲載された e2e-skills" width="70%" /></a></p>

<p align="center">
  <sub>Kimi 公式サイトの「AI Software Testing Skills for Smarter QA Automation」ページで紹介されています。</sub>
</p>

<p align="center"><a href="https://github.com/user-attachments/assets/4457b99a-f6f4-4023-94d3-cbf3a48387d6"><img src="docs/assets/demo-short.gif" alt="リファクタリングで POST /api/like の呼び出しが消えます。画面だけを見るテストは成功し、POST が送られないためリクエストを確認するテストは失敗します。" width="80%" /></a></p>

<p align="center">
  <sub>リファクタリングで POST /api/like の呼び出しが消えます。画面には Liked と表示されるため UI だけを確認するテストは成功したままですが、リクエストを確認するテストは失敗します。2 つ目の不具合は、保存が拒否されたときの rollback を消します。成功パスのテストは成功したままで、拒否パスのテストだけが失敗します。<a href="https://github.com/user-attachments/assets/4457b99a-f6f4-4023-94d3-cbf3a48387d6">動画全体</a>を見るか、<a href="examples/optimistic-like-demo/README.md">自分で実行してみてください</a>。</sub>
</p>

## E2E テストのレビュー、修正、生成

新しい agent セッションを開始し、普段の言葉で依頼します。

**テストのレビュー**は `e2e-reviewer`：pull request を出す前や、agent がテストを書いたときに使います。

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

ディレクトリのレビューはすべての spec を最後まで読むため、コストはスイートの規模に応じて増えます。pull request や数ファイルだけをレビューしたいときは、プロンプトにディレクトリではなくその対象を書いてください。

**失敗するテストの修正**は `e2e-debugger`：CI やローカルでテストが失敗したときに使います。

```text
This test is failing, fix it.
```

**テストの生成**は `playwright-test-generator`：新しい機能にテストが必要なときに使います（上記の一度だけの設定の後）。

```text
Generate Playwright E2E coverage for apps/web/e2e.
```

### 返ってくる結果

確認された問題は、重要度、`file:line`、根拠、修正案とともに示されます。意図がはっきりしないときは、reviewer は推測せずに質問します。以下は、このリポジトリに意図的に入れた false green の例である [Locator truthiness デモ](examples/locator-truthiness/README.md)で `e2e-reviewer` を実際に実行したレポート（Claude Sonnet、3.10.1）の抜粋です。`...` は省略した行です。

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

## 各 skill でできること

| 必要なこと | skill | 結果 | できること |
| --- | --- | --- | --- |
| Playwright/Cypress テストまたは PR をレビュー | [`e2e-reviewer`](skills/e2e-reviewer/SKILL.md) | 重要度 P0/P1/P2 別の問題と、それぞれの根拠と修正案。PR では新規・悪化・既存の区別 | 既定は読み取り専用。依頼された場合のみ修正を適用 |
| 失敗中またはフレーキーなテストを修正 | [`e2e-debugger`](skills/e2e-debugger/SKILL.md) | 原因（FLAKY、APP-REGRESSION、TEST-DEFECT-FIXED、ENV、UNCLEAR）。テストの欠陥が確認された場合はテストファイルだけの安全な修正、FLAKY の場合は適用しない修正案 | 一度確認してからテストを 3 回再実行。製品コードの変更やアサーションの弱体化はしない |
| Playwright テストを生成 | [`playwright-test-generator`](skills/playwright-test-generator/SKILL.md) | 観察したページに基づく新しい spec と、そのスキャンおよび実行結果 | 承認済みのローカル origin でブラウザを開き、テストファイルを書く |
| agent なしでスキャン | `e2e-skills scan` | 対象プロジェクトの package をインストールせずに見つけた問題候補 | 読み取り専用 |

P0 は機能が壊れても成功し得るテスト、P1 は信頼性や診断の問題、P2 は保守性の問題です。

## false green の例

```diff
- expect(page.getByText('Welcome back')).toBeDefined()
+ await expect(page.getByText('Welcome back')).toBeVisible()
```

1 行目は Locator オブジェクトが存在することを確認しているだけで、これは常に真です。実際の例はもっと見分けにくいものです（識別子は置き換えています）。

```ts
// URL を取得できたときだけ token を確認します。書かれたコードでは URL は取得されません。
if (signedUrl) expect(new URL(signedUrl).searchParams.get('token')).toBe(SCOPED_TOKEN);

// 「メールが送信されていない」ことの確認です。失敗した expect も catch が握りつぶします。
try { await findMail({ to: user.email }); expect(false).toBeTruthy(); } catch {}

// 回帰を防ぐためのチェックです。その回帰が起きたときに限ってチェックが飛ばされます。
if (await chart.isVisible().catch(() => false)) await expect(page.getByText(/render error/i)).toHaveCount(0);
```

カタログには、このような 24 個のパターンがあります（[カタログ](docs/e2e-test-smells.md)）。

<details>
<summary>完全な例と scanner 出力</summary>

この Playwright テストはもっともらしく見えますが、証明しているのは `Locator` オブジェクトが作られたことだけです。

```typescript
import { expect, test } from '@playwright/test';

test('shows the welcome message', async ({ page }) => {
  await page.goto('/dashboard');
  expect(page.getByText('Welcome back')).toBeDefined();
  expect(page.locator('.user-badge')).not.toBeNull();
});
```

同梱スキャナーは、プロジェクト設定なしで false-green assertion を検出します。以下はテキストレポートです（`--format text` を付けない場合、同じ結果を JSON で出力します）。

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

この実行は P0 指摘を報告するため、`e2e-skills scan` は exit 1 で終了します。

**実行可能な例:** [React optimistic-write の証明](examples/react-optimistic-write/README.md) は、optimistic UI には画面に見える状態だけでなく、リクエストと永続化の証明も必要な理由を示します。

</details>

<details>
<summary>重要度別の全 24 パターン</summary>

カタログには、24 個の安定した Playwright/Cypress test smells が含まれます。代表的な false-green には、Locator truthiness、assertion の欠落、握りつぶされたエラー、focused tests、認証の欠落、network proof のない optimistic UI checks があります。[分類体系と根拠の詳細](docs/e2e-test-smells.md)を参照してください。

一部のパターンには、テストだけでなくアプリケーションコードが必要です。`#22` optimistic UI では、書き込みを約束するテストまたは受け入れ条件と、関連するアプリケーションコードが必要で、spec だけからリクエストの欠如を推測しません。

### 検出対象の 24 パターン: 重要度別

#### P0: 必ず修正 (壊れていても静かに通る)

機能が壊れていてもテストが通ります。実質的な検証がありません。

| # | パターン | 修正前 | 修正後 |
|---|---------|--------|-------|
| 1 | **Name-assertion mismatch** | 名前は "status" と言っているのに `toBeVisible()` しか確認していない | `status` の内容に対する assertion を追加するか、実際の check に合わせて rename する |
| 2 | **Missing Then**（成功通知だけが根拠なら P1） | Cancel 操作とテキスト復元は検証している。でも input はまだ visible? 削除を成功 toast だけで確認している | restored state と dismissed state の両方を検証する。保存された状態をサーバーから読み直す |
| 3 | **Error swallowing** | spec 内の `try/catch`、POM 内の `.catch(() => {})` | error で fail させる。POM methods から silent catch を取り除く |
| 3b | **Cypress `uncaught:exception` suppression** | `cy.on('uncaught:exception', () => false)` がアプリケーションエラーを一律に握りつぶす。再 throw しない `fail` handler は失敗したテストも通してしまう | handler を特定の known errors に限定し、unknown errors は re-throw する。`fail` handler は `throw error` で終える |
| 4 | **Vacuous or retry-weakening assertion** (P0/P1) | P0: invariant predicates と Locator truthiness。P1: weak attachment proof、one-shot values/URL、zero-timeout retry/deadline hazards、証明されていない absence、空の可能性があるコレクションの assertion loop、promised accessible name を省いた ARIA snapshots | 意味のある境界と web-first auto-retrying assertions を使う。同じ locator の根拠、または正確な selector/fixture mapping と関連状態の positive assertion で absence を裏付け、シナリオを維持し、assertion loop の前にコレクションが空でないことを証明し、promised accessible names を load-bearing に保つ |
| 5 | **Bypass patterns** (5a P0, 5b P1) | `if (await el.isVisible()) { expect(...) }`; comment なしの `{ force: true }` | 常に assert する。env checks は `beforeEach` に移し、force:true には `// JUSTIFIED:` を追加する |
| 7 | **Focused test leak** | `test.only(...)` が commit され、CI は 1 件だけ実行して残りを静かに skip する | `.only` を削除する。local focus には `--grep` または `--spec` を使う |
| 8 | **Missing assertion** | 捨てられた locator/boolean が scenario 唯一の verification になっている。`expect(x).toBeVisible;` は matcher を呼び出していない | `await expect(locator).toBeVisible()` を追加する。independent verification/failure evidence がすでにある場合は 8a/8b を skip する |
| 12 | **Missing auth setup** | login/`storageState`/auth fixture がなく、protected-route テスト仕様が汎用的なアサーションで login/wrong surface にも一致して通る | `beforeEach` login を追加する、`storageState` を設定する、または auth fixture を使う。通常の認証起因の失敗を P0 に分類しない |

#### P1: 修正推奨 (診断が悪い / CI 時間を浪費)

テストは動きますが、開発者を誤解させたり、CI 時間を浪費したり、将来の regression を招いたりします。

| # | パターン | 修正前 | 修正後 |
|---|---------|--------|-------|
| 6 | **Raw DOM queries** | `evaluate()` 内の `document.querySelector` | フレームワークの locator/query APIs (`locator` / `cy.get`) を使う |
| 9 | **Hard-coded sleep** | `waitForTimeout(2000)` / `cy.wait(2000)` / `waitForLoadState('networkidle')` | フレームワークの auto-wait に任せ、condition-based waits を使う |
| 10 | **Flaky test patterns** | comment なしの `items.nth(2)`; `test.describe.serial()`; scope されていない accessible-name substring (10c); Cypress async callbacks、assigned `cy` commands、continued action chains (10d–10f) | stable/scoped locators と self-contained tests を使う。Cypress work は command chain 内に保ち、Chainables を values として代入せず、actions 後は re-query する |
| 13 | **Inconsistent POM usage** | 生の操作が、ソースで確立された同一ページの POM の境界を迂回している。POM が存在するだけでは根拠にならない | 確立された境界を再利用する。POM があるというだけで wrapper を新たに作らない |
| 14 | **Hardcoded credentials** | test code 内の `loginPage.login('demo-admin', '<literal-password>')` | `process.env.TEST_USER`、Playwright config secrets、または test data fixtures を使う |
| 15 | **Missing `await` on `expect()`** | Async Locator/Page web-first matcher Promise が sequenced も observed もされず、rejection が後から悪い attribution で表面化しがち | matcher Promise を `await` または return する。sync value matchers は除外 |
| 16 | **Missing `await` on action** | Actionability、action ordering、navigation が後続処理と race し、rejection が後から悪い attribution で表面化しがち | action Promise を `await` または return する |
| 17 | **Discouraged direct Page selector API** | Selector-based `page.click`、`page.fill`、関連 Page actions は Locator layer を skip する | composition、strictness、reuse、clearer failures のために Locator actions を使う |
| 18 | **`expect.soft()` overuse** | critical soft assertions が hard scenario gate の前に走り、broken prerequisite の後も dependent work が続く | primary state を先に hard-gate する。`soft` は independent details にだけ使う |
| 19 | **Module-level mutable state in test code** | test utility の column 0 にある `let seq = 0;` または mutate される `const cache = new Map()`: long-lived worker の tests 間で残り、parallel workers 間で衝突する | counter を削除する。`Date.now()` + `Math.random().toString(36).slice(2, 8)` から uniqueness を作るか、state を `test.beforeEach` に移す |
| 20 | **Unmocked real-backend writes** | Signup/checkout spec が controlled test boundary なしで shared or persistent state に到達する | write を stub するか、disposable container、rollback fixture、isolated tenant/database、または同等の controlled backend を証明する |
| 22 | **Optimistic UI without call proof** | Like-toggle test が `aria-pressed` flip を assert するだけ。UI は optimistic に更新されるため、POST を削除しても通る | UI assertion に、click 前に準備した `page.waitForRequest()` または route-hit flag を組み合わせる。テストが永続化を約束するなら、サーバーから読み直す確認（API `GET`、またはサーバーから読み込む reload）も加える |

#### P2: 余裕があれば修正 (保守性 / 堅牢性)

弱いものの、誤りではありません。refactoring 時に対応します。

| # | パターン | 修正前 | 修正後 |
|---|---------|--------|-------|
| 11 | **YAGNI + Zombie Specs** | 一度も呼ばれない `clickEdit()`; unjustified empty wrapper class; 別 spec と丸ごと重複した spec; 理由のない skip | unused members と zombie specs を削除する。残す skip には理由を明記し、長期保留には再確認の目安を付ける。single-use helpers は meaningless indirection を明確に減らす場合だけ inline する |
| 21 | **Manually-captured session-file dependency** | manual capture script でしか生成されない `storageState: 'auth/member.json'`: CI にはなく、静かに期限切れになる | session を programmatically regenerate する (API-login helper または `setup` project)。manual files は programmatic fallback 付き cache としてのみ使う |
| 23 | **Fixture ignores render guards** | Liked-tab fixture が `liked: false` を seed し、card component がすべての item を `return null` する。empty UI が infra flake に見える | seed 前に item component の early returns/filters を読み、対象 view のすべての guard を通る fields を seed する |

</details>

<a id="merged-upstream-fixes"></a>

## マージされた upstream 修正

`e2e-reviewer` が見つけた問題の修正は **16 件のマージ済み upstream PR** につながりました。対象プロジェクトの GitHub stars は合計 **502,161** です（GitHub API スナップショット：2026-10-20、ngx-bootstrap は 2026-12-03）。

> "You are hitting pre-existing failures now that the test is actually being executed."
> （Rancher Desktop のメンテナー、[rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727)）

stars が最も多い 5 つ:

| リポジトリ | GitHub Stars | PR | 修正したパターン |
| --- | ---: | --- | --- |
| Storybook | ★91.3k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 操作の `await` 漏れと可視性チェックの戻り値の未検証 |
| code-server | ★79.7k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | focused test の混入、matcher のない `expect`、捨てられた可視性の読み取り |
| Strapi | ★73.3k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 結果を使わないナビゲーション/状態チェック |
| Ghost | ★55.6k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | Promise を待たない無効状態の assertion |
| Cal.com | ★49.2k | [calcom/cal.diy#28486](https://github.com/calcom/cal.diy/pull/28486) | E2E フローの弱い assertion パターン |

<details>
<summary>その他のマージ済み修正 11 件</summary>

| リポジトリ | GitHub Stars | PR | 修正したパターン |
| --- | ---: | --- | --- |
| Bruno | ★47.7k | [usebruno/bruno#8317](https://github.com/usebruno/bruno/pull/8317) | assertion と待機の信頼性の修正 |
| Qwik | ★22.1k | [QwikDev/qwik#8777](https://github.com/QwikDev/qwik/pull/8777) | Locator/handle の存在だけを見るチェック |
| SvelteKit | ★20.9k | [sveltejs/kit#16068](https://github.com/sveltejs/kit/pull/16068) | await されていない Playwright の assertion |
| Element Web | ★13.6k | [element-hq/element-web#32801](https://github.com/element-hq/element-web/pull/32801) | Locator の null チェック形式の assertion |
| FiftyOne | ★11.2k | [voxel51/fiftyone#7851](https://github.com/voxel51/fiftyone/pull/7851) | Locator が定義されているかだけのチェックを、重複名エラーが表示されることの assertion に置き換え |
| Carbon Design System | ★9.6k | [carbon-design-system/carbon#22564](https://github.com/carbon-design-system/carbon/pull/22564) | Locator の真偽判定を web-first assertion に置き換え |
| Rancher Desktop | ★7.4k | [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/pull/10557) | `not.toBeNull()` の locator チェックを、WSL integration 名が表示されることの assertion に置き換え |
| Apache Zeppelin | ★6.7k | [apache/zeppelin#5180](https://github.com/apache/zeppelin/pull/5180) | 常に真の assertion と、暗黙にスキップされるガード付きチェック |
| MUI X | ★5.9k | [mui/mui-x#22982](https://github.com/mui/mui-x/pull/22982) | UI handle のチェックを状態の assertion に置き換え |
| ngx-bootstrap | ★5.5k | [valor-software/ngx-bootstrap#6854](https://github.com/valor-software/ngx-bootstrap/pull/6854) | 条件に隠れたタブ確認を実際の assertion に置き換え、この spec は CI で実行されるようになった |
| module-federation/core | ★2.7k | [module-federation/core#4826](https://github.com/module-federation/core/pull/4826) | Cypress spec 内の不要な一括 `uncaught:exception` 抑制 |

</details>

## よくある質問

### 通るのに何もテストしていない Playwright/Cypress テストを見つけるには?

上の scanner で素早く機械的に確認し、続いて `e2e-reviewer` に spec フォルダーをレビューさせてください。scanner は、Locator truthiness の確認や `if` の内側に隠れた assertion といった形を見つけます。それが本当に問題かどうかは、reviewer がテストと周辺コードを読んで判断します。

<details>
<summary>レビュー範囲と実行安全条件の詳細</summary>

<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->
`e2e-reviewer` skill はテストを 1 つずつ読み、機能が何もしなくても通ってしまうかを問い、被害の大きい順に P0/P1/P2 の findings を報告します。24 個の catalog patterns を 1 つずつすべて確認する監査は、依頼されたときだけ行います。standalone の `e2e-skills scan` scanner が扱うのは、決定論的で機械的な subset のみです。機械的に確認された findings と未確認の候補を区別して報告し、reviewer は scan を依頼されたときだけこの scanner を実行します。

assertion mutation とアプリの fault probe は、repository を信頼し、environment と flags を含む exact command を承認した後にのみ target-controlled code を実行します。generator はレビュアーのスキャナーで確認した後、承認済みのプロジェクトのテストコマンドで、自身が書いた spec のみ実行します。

<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->

</details>

### ESLint プラグインや Playwright の best-practice skill との違いは?

併用してください。ESLint プラグインはコミットごとによくあるテストコードのミスを指摘し、best-practice skill はエージェントがテストを書く間のガイドになります。`e2e-skills` は既存のテストを監査します。スキャナーは CI でも動き、レビュアーは指摘ごとに根拠を示します（[測定結果](docs/faq.md#how-is-this-different-from-eslint-plugin-playwright-and-eslint-plugin-cypress)）。

| | 役割 | 実行するタイミング | 機能が壊れていても成功するテストを見つける |
| --- | --- | --- | --- |
| ESLint プラグイン | よくあるテストコードの誤りを指摘 | コミットごと、またはエディターで | 一部: よくある形 |
| best-practice skill | agent がテストを書く間に手引きする | agent が書いている間 | 作成の手引き。scanner や CI の手順はない |
| `e2e-skills` | 既存のテストと pull request を scan してレビュー | 依頼したとき、または scanner で CI に組み込む | 問題ごとに根拠を示して既存のテストを検査 |

### 精度はどのくらいで、レビューにいくらかかりますか?

事前に取り分けた 2 つのセットで（3.10.0 で測定）、false green 179 件のうち 145 件を検出し、正しいとラベル付けした 314 行のうち 57 行も指摘しました（[holdout の数値](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)）。3.10.1 を Claude Sonnet で 1 回実行したところ、100 spec のスイートで 100 spec すべてを読み、6.4 分、2.77 ドルでした（[根拠と限界](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)）。3.11.0 と 3.12.0 ではレビューが読む内容と報告する内容が変わりましたが、これらの数値はどちらでも測り直していません。3.12.0 を 20 のリポジトリで 2 つの Codex モデルを使って確認したところ、レビュー skill は skill なしの同じエージェントと同程度のコストで同じ数の既知の抜けを見つけ（それぞれ 40 回中 34 回）、上位 3 件に挙げた回数は多くなりました（28 回対 12 回）（[方法と限界](docs/benchmarks/reviewer-short-skill-20261224.md)）。

### テストを実行したり、コードを変更したりしますか?

レビュアーは既定では読み取り専用です。デバッガーは実行するテストコマンドをそのまま示して一度だけ確認し、変更するのはテストファイルだけです。ジェネレーターは自分が書いた spec だけを実行し、ランタイム検証は依頼したときだけ実行します（[詳細](docs/faq.md#does-it-run-my-tests-or-change-my-code)、[セキュリティ](SECURITY.md)）。

**その他の質問**（AI が書いたテスト、大きなスイート、対応エージェントとプラットフォーム）は [FAQ](docs/faq.md)（英語）を参照してください。

## GitHub Actions でスキャナーを実行する

まずはレポートから始めます。job summary に検出結果と候補を表示し、それらが原因で job が失敗することはありません。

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

`path` にはリポジトリのルートではなく実際の E2E フォルダーを指定し、サンプル、デモ、テンプレートのフォルダーは除いてください。当面はジョブを失敗させないレポートのみの運用をおすすめします（[理由](docs/benchmarks/confirmed-p0-precision-20261206.md)）。この Action は対象プロジェクトを実行しません。GitHub Marketplace にも [E2E Skills static scan](https://github.com/marketplace/actions/e2e-skills-static-scan) として公開しています（[入力と動作](docs/github-action.md)）。

<details>
<summary>測定した精度と任意のゲート</summary>

公開プロジェクト 73 件で、スキャナーの確認済み P0 はすべて実際に常に通る形でしたが、多くはデモやテンプレートのテストにあり、14 件では誤検出率の範囲を絞り込めませんでした。E2E フォルダーだけをスキャンしても、ほとんどが INCOMPLETE のままでした（[測定結果](docs/benchmarks/confirmed-p0-precision-20261206.md)）。それでもゲートにしたい場合は、pull request が変更したファイルの新しい確認済み P0 だけをブロックしてください。`fail-on: p0`、`fail-scope: changed`、`compare-base: true` を設定し、checkout ステップに `fetch-depth: 0` を追加します。

</details>

## 詳しく知る

- [よくある質問](docs/faq.md)（英語）: ESLint や best-practice skill との比較、精度とコストの根拠、大きなスイート、対応エージェントとプラットフォーム
- [インストールとセットアップ](docs/installation.md): 各ホスト、プラグインでのインストール、テスト生成の設定、メモ、トラブルシューティング
- [スキャナーと GitHub Action](docs/scanner-cli.md): フラグ、終了コード、INCOMPLETE、CI
- [False-green 事例集](docs/false-green-casebook.md): マージ済みの upstream 修正から集めた 10 の形と、公開された diff、常に成功していた理由
- [24 種の E2E テスト smell](docs/e2e-test-smells.md): カタログと、[AI が生成したテストのレビューガイド](docs/review-ai-generated-e2e-tests.md)
- ハウツーガイド(英語): [Playwright と Cypress 向けの Claude Code・Codex スキル比較](docs/claude-code-codex-skills-for-playwright-cypress.md)、[テストが本当にバグを検出するか確かめる](docs/do-my-e2e-tests-catch-bugs.md)、[Playwright E2E テストの mutation testing](docs/mutation-testing-playwright-e2e.md)、[AI エージェントで flaky なテストをデバッグする](docs/debug-flaky-e2e-tests-with-ai-agent.md)、[常に通過するテストを検出する linter](docs/eslint-front-door.md#is-there-a-linter-for-playwright-or-cypress-tests-that-always-pass)
- [根拠と限界](docs/benchmarks/false-green-evidence-20261127.md): 発生率、holdout、検出、誤検出、費用。[ベンチマーク状況と否定的結果](benchmarks/STATUS.md)
- 発表: [Can You Trust E2E Tests That Pass?](https://voidmatcha.art/talks/awskrug-e2e-2026-en)（AWSKRUG Frontend Meetup）と [Green Isn’t Proof](https://voidmatcha.art/talks/react-day-berlin-2026-en)（React Day Berlin 2026）

<details>
<summary>スタンドアロン scanner の詳細</summary>

スキルをインストールせず、ローカルや CI でスキャナーを実行できます（Node.js 22+）。

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan path/to/tests --format text
```

レビュー skill には同じスキャナーを同梱しており、scan を依頼されたときに実行します。スキャナーは機械的に確認された findings と未確認の候補を区別して報告します。テストを実行せず、意図した動作を証明するかも判断できません。TypeScript パーサーは同梱されており、同梱スキャナーはデフォルトではツールをダウンロードせず、プロジェクト設定も読み込みません。

`INCOMPLETE` は一部のコードを解析できなかったことを示し、テストの失敗を意味しません。通常は終了コード 2 です。`--allow-incomplete` を使っても、終了コード 0 はクリーンな結果を証明しません。残った候補には引き続きレビューが必要で、`P0=0` でも解決済みにはなりません。JSON には `--format json`、非公開のテキストレポートには `--report-file <new-file>` を使います。

解析が未完了の場合、テキスト出力の **Why incomplete** に未解決の原因を件数、対象ファイル、確認のヒントとともにまとめます。JSON は完全な `execution.diagnostics` を保持し、`incompleteSummary`（`total` と `groups`）を追加します。ヒントは確認すべきコードを示すものであり、そのコードを検査済みとするものではありません。Action のジョブ概要にも同じ原因を表示しますが、表示件数には上限があります。

`--project-eslint --trust-project` でプロジェクトの ESLint を実行するには、checkout への明示的な信頼と正確なコマンドの承認が必要です。`--fail-on p0-candidate`、`--allow-incomplete`、`--trust-module`、終了コード、網羅性の限界、インストール時の問題は[スキャナーガイド](docs/scanner-cli.md)、信頼の境界は [SECURITY.md](SECURITY.md)を参照してください。

> **読み取り範囲。**
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:START -->
> 同梱 checks は、requested path 配下の source を report します。Framework provenance resolution は、containing project 内の別の場所にある relative fixture/support imports も読む場合があります。
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:END -->

<!-- README-CONTRACT:SCANNER-EXTENSIONS:START -->
同梱 checks は `.ts`, `.js`, `.tsx`, `.jsx`, `.mts`, `.mjs`, `.cts`, `.cjs` の source を読み取ります。
<!-- README-CONTRACT:SCANNER-EXTENSIONS:END -->

</details>

<details>
<summary>その他の参考資料</summary>

- [任意のテスト作成メモ](docs/test-authoring-memo.md)と[根拠の記録](docs/benchmarks/test-authoring-memo-v1.md)
- [任意のテスト失敗ポリシー](docs/test-failure-policy.md)と[測定の要約](docs/benchmarks/test-failure-policy-v1.md)
- [オープンソース E2E テストスイートの false-green テスト調査（2026-11-26）](docs/benchmarks/oss-false-green-audit-20261126.md)
- [過去の実際のバグを 1 つ再現する](docs/replay-past-bug.md): プロジェクトが修正済みのバグをテストが検出できるか確かめます
- [ルールの自己監査](docs/rule-self-audit.md)
- [オープンソースの事例集](docs/case-studies.md)
- [過去のベンチマーク全体の固定 snapshot (Hugging Face データセット)](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks)
- [外部根拠台帳](docs/llm-generated-e2e-test-evidence.md)
- [ローカル E2E ルールブリッジと推奨 lint](docs/installation.md#optional-project-lint)
- [ロードマップ](docs/roadmap.md)
- [ESLint を入口に](docs/eslint-front-door.md)
- デモ動画の [MP4](docs/assets/demo.mp4)

</details>

## コントリビューション

bug report、false-positive guard、新しい anti-pattern、翻訳を歓迎します。setup と verification requirements については [CONTRIBUTING.md](CONTRIBUTING.md) から始めてください。cross-agent maintenance contracts は [AGENTS.md](AGENTS.md) にあります。

## ライセンス

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha)。ライセンスの条件に従えば、商用利用も含めて自由に使えます。[LICENSE](LICENSE) と [NOTICE](NOTICE) を参照してください。一部のベンチマーク記録には、Playwright 公式エージェント定義（Apache-2.0、Microsoft）の引用が含まれています。Playwright は Microsoft Corporation の商標であり、このプロジェクトは Microsoft と提携しておらず、承認も受けていません。
