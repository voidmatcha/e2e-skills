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
  <a href="#merged-upstream-fixes"><img alt="Merged PRs" src="https://img.shields.io/badge/merged_PRs-20-1FC07C?style=flat-square&labelColor=black&logo=github"></a>
  <a href="https://github.com/vercel-labs/skills#supported-agents"><img alt="Installs into 50+ agents" src="https://img.shields.io/badge/installs_into-50%2B_agents-37B0E6?style=flat-square&labelColor=black"></a>
  <a href="https://www.skills.sh/voidmatcha/e2e-skills"><img alt="Installs on skills.sh" src="https://img.shields.io/badge/skills.sh_installs-1k%2B-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://www.kimi.ai/resources/software-testing-skills"><img alt="Listed in Kimi testing skills" src="https://img.shields.io/badge/%F0%9F%8E%89_listed_in-Kimi_testing_skills-8B5CF6?style=flat-square&labelColor=black"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/voidmatcha/e2e-skills?style=flat-square&labelColor=black&color=37B0E6"></a>
</p>

<p align="center">
<a href="README.md">English</a> | <a href="README.ko.md">한국어</a> | <strong>日本語</strong> | <a href="README.zh-cn.md">简体中文</a>
</p>

<!-- README-CANONICAL-REVISION: sha256=f7591486d7d300901592eddc97e23e7d6468006b36b8234f0a214623ded6b474; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**false-green テスト**とは、名前で示した動作が壊れていても成功する E2E（エンドツーエンド）テストのことです（always-passing test、vacuous assertion とも呼ばれます）。`e2e-skills` は、Playwright と Cypress の E2E テスト向けオープンソース skill 3 つと、無料のコマンドライン scanner です。Claude Code と Codex でテストしており、skills CLI でその他 50 以上のコーディング agent にもインストールできます。スイートの中の false-green テストを見つけ、そうならないテストの作成と修正を手伝います。指摘はエージェントがそのまま対応できるよう、行、根拠、修正案をまとめて示します。

- **よくあります。** 公開リポジトリ 998 件の調査では、主に人が保守する人気プロジェクト（スター 1,000 以上）の約 20 件に 1 件が、ログイン、決済、データ削除といった重要なフローの false-green テストを抱えています。そのうち 7 件では、実際に機能を壊してもテストは成功したままでした（[方法と限界](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)）。
- **被害の大きい問題から示します。** 20 のリポジトリを 2 つの Codex モデルで計 40 回レビューしたところ、レビュー skill は既知の見落としを上位 3 件に 28 回挙げました。skill なしの同じエージェントでは 12 回でした。見つけた回数はどちらも 34 回で、コストも同程度です（[方法と限界](docs/benchmarks/reviewer-short-skill-20261224.md)）。
- **scanner に AI は不要です。** 失敗しえないチェックをローカルや CI で検出し、同じコードには同じ結果を返します。測定では、3.12.0 は 3.11.0 の 2～3 倍の速さでした（[変更履歴](CHANGELOG.md)）。
- **maintainer が修正をマージしました。** 検出結果は、Storybook、code-server、Strapi、Vaultwarden、Ghost などのプロジェクトで 20 件の pull request のマージにつながりました（[詳細](#merged-upstream-fixes)）。

実態調査は 2026 年 11 月に行いました。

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

### 対応環境

macOS と Linux に対応しています。scanner には Node.js 22 以降、インストールには 22.20 以降が必要です。レビューと失敗するテストの修正は Playwright と Cypress に、テスト生成は Playwright のみに対応します。同梱のシェルスクリプトを Windows で使うには、互換性のある WSL ディストリビューションと、WSL ファイルシステム内のプロジェクトが必要です。npm の scanner は Windows 上で直接実行することもできますが、試験的な機能です。[プラットフォーム別の注意とトラブルシューティング](docs/installation.md)を参照してください。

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

**テストの生成**は `playwright-test-generator`：新しい機能にテストが必要なときに使います（一度だけの[プロジェクト設定](docs/installation.md#manual-generator-setup)の後）。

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

[React の optimistic write の例](examples/react-optimistic-write/README.md)では、optimistic UI の検証にリクエストと保存後の状態の確認が必要な理由を示しています。

<a id="merged-upstream-fixes"></a>

## マージされた upstream 修正

`e2e-skills` とメンテナーによるレビューで見つけた問題の修正は **20 件のマージ済み upstream PR** につながりました。対象プロジェクトの GitHub stars は合計 **577,862** です（GitHub API スナップショット：2026-10-20～2026-12-25）。

> "You are hitting pre-existing failures now that the test is actually being executed."
> （Rancher Desktop のメンテナー、[rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727)）

stars が最も多い 5 つ:

| リポジトリ | GitHub Stars | PR | 修正したパターン |
| --- | ---: | --- | --- |
| Storybook | ★91.3k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 操作の `await` 漏れと可視性チェックの戻り値の未検証 |
| code-server | ★79.7k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | focused test の混入、matcher のない `expect`、捨てられた可視性の読み取り |
| Strapi | ★73.3k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 結果を使わないナビゲーション/状態チェック |
| Vaultwarden | ★73.3k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | 誤ったパスワードとコード、復旧後のログイン、削除した連絡先をサーバー側で確認していなかった |
| Ghost | ★55.6k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | Promise を待たない無効状態の assertion |

ほかに 12 件がレビュー中です。マージ済みの残り 15 件は、マージされずに閉じられた PR とあわせて[コントリビューションの記録](docs/roadmap.md#merged)にあります。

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

### 精度はどのくらいで、レビューにいくらかかりますか?

3.12.0 を 20 のリポジトリで 2 つの Codex モデルを使って確認したところ、レビュー skill は skill なしの同じエージェントと同程度のコストで同じ数の既知の見落としを見つけ（それぞれ 40 回中 34 回）、上位 3 件に挙げた回数は多くなりました（28 回対 12 回）。より多く見つけるのではなく、被害の大きい問題を先に示します（[方法と限界](docs/benchmarks/reviewer-short-skill-20261224.md)）。

以前に別の構成で測った結果もあります。3.10.0 の scanner と ESLint が挙げた候補をすべて Claude Opus が判定した場合、false green 179 件のうち 145 件を検出し、正しい行 314 行のうち 57 行も指摘しました（[holdout の数値](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)）。現在のレビュー skill や scanner 単体の精度ではありません。精度とコストの詳細は [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)（英語）にあります。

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
