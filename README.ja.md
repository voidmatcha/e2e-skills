<h1 align="center">E2E Skills</h1>

<p align="center"><strong>アプリが壊れていても通ってしまう Playwright や Cypress のテストを見つけます。AI が書いたテストも検査できます。</strong><br />このようなテストを <strong>false green</strong> と呼びます。E2E Skills には、コーディングエージェントが欠陥をより多く検出するテストを書けるようにする <code>CLAUDE.md</code>・<code>AGENTS.md</code> 用のメモ、AI を使わないスキャナー、必要に応じて使える 3 つのスキルがあります。</p>

<div align="center">
  <a href="docs/assets/false-green-demo.mp4"><img src="docs/assets/false-green-demo.webp" alt="すべてのテストが成功しているのに、アプリは壊れています。続いて 3 つの例が出ます。Vaultwarden では間違った 2 要素認証コードでログインでき、slink ではログアウト後も古いトークンが使え、Apache Superset ではクエリが間違った結果を返します。どの場合もテストは成功し、私たちのテスト修正はマージ済みです。最後に、Storybook、code-server、Vaultwarden、Strapi、Ghost などオープンソース 26 プロジェクトでテスト修正 27 件がマージされたことを示します。" width="100%" /></a>
</div>

<p align="center">
  <a href="https://github.com/voidmatcha/e2e-skills"><img alt="Agent Skills" src="https://img.shields.io/badge/Agent_Skills-3-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://claude.com/product/claude-code"><img alt="Claude Code" src="https://img.shields.io/badge/Claude_Code-compatible-D97757?style=flat-square&labelColor=black&logo=anthropic&logoColor=white"></a>
  <a href="https://github.com/openai/codex"><img alt="Codex" src="https://img.shields.io/badge/Codex-compatible-412991?style=flat-square&labelColor=black&logo=openai&logoColor=white"></a>
  <a href="https://playwright.dev"><img alt="Playwright | Cypress" src="https://img.shields.io/badge/Playwright_%7C_Cypress-supported-2EAD33?style=flat-square&labelColor=black&logo=playwright&logoColor=white"></a>
  <a href="#merged-upstream-fixes"><img alt="Merged PRs" src="https://img.shields.io/badge/merged_PRs-27-1FC07C?style=flat-square&labelColor=black&logo=github"></a>
  <a href="https://github.com/vercel-labs/skills#supported-agents"><img alt="Installs into 50+ agents" src="https://img.shields.io/badge/installs_into-50%2B_agents-37B0E6?style=flat-square&labelColor=black"></a>
  <a href="https://www.npmjs.com/package/@voidmatcha/e2e-skills-scanner"><img alt="npm downloads" src="https://img.shields.io/npm/dm/%40voidmatcha%2Fe2e-skills-scanner?style=flat-square&label=npm&labelColor=black&color=CB3837&logo=npm"></a>
  <a href="https://www.skills.sh/voidmatcha/e2e-skills"><img alt="Installs on skills.sh" src="https://img.shields.io/badge/skills.sh_installs-1k%2B-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://www.kimi.ai/resources/software-testing-skills"><img alt="Featured by Kimi" src="https://img.shields.io/badge/%F0%9F%8E%89_featured_by-Kimi-8B5CF6?style=flat-square&labelColor=black"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/voidmatcha/e2e-skills?style=flat-square&labelColor=black&color=37B0E6"></a>
</p>

<p align="center">
<a href="README.md">English</a> | <a href="README.ko.md">한국어</a> | <strong>日本語</strong> | <a href="README.zh-cn.md">简体中文</a>
</p>

<!-- README-CANONICAL-REVISION: sha256=88fc75fceb93f05a80a9efefd145529c7b9a35efcc58be792632d98b377eff8e; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**誤った 2FA コードでもログインできました。ログアウト後も、コピーしたセッショントークンは有効なままでした。それでもテストはどちらも成功しました。** 2 つのオープンソースプロジェクトのローカルコピーで、わざと機能を壊して確かめた結果です。強化したテストはどちらもマージされました（[何を壊したかを見る](#false-green-の例)）。

`e2e-skills` は、Playwright と Cypress の E2E テスト向けのオープンソースツールです。スキルは Claude Code と Codex で動作を確認済みです。skills CLI を使えば、ほかの 50 以上のコーディングエージェントにもインストールできます。

- **メモを入れると、エージェントの書いたテストがより多くの欠陥を検出します。** 小さなオープンソースアプリ 3 つの 6 機能に 58 件の欠陥を入れて測定したところ、検出率は 61.5% から 76.1% に上がりました。欠陥の半分はエラー時のもので、増えた検出のほぼすべてがそこから得られました（[測定方法と限界](docs/benchmarks/memo-real-apps-20270102.md)）。
- **scanner に AI は不要です。** 失敗しえないチェックをローカルや CI で検出し、同じコードには同じ結果を返します。
- **オープンソースの E2E テストから false green が疑われる事例を 248 件選び、うち 241 件を確認しました。** うち 5 件は、実行できるようにテストを修正してから検証しました。（[検証方法](docs/roadmap.md#suspected-cases)）
- **よくあります。** 公開リポジトリ 998 件を調査したところ、8.3% にログイン、決済、データ削除といった重要なフローの false-green テストがありました（[測定方法](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)）。
- **maintainer が修正をマージしました。** 私たちのレビューは、Storybook、code-server、Apache Superset、Strapi、Vaultwarden などのプロジェクトで 27 件の pull request のマージにつながりました（[詳細](#merged-upstream-fixes)）。
- **私たちの lint ルールが `eslint-plugin-playwright` と `eslint-plugin-cypress` に入っています。** Playwright 用の `no-unnecessary-assertions` は決して失敗しないチェックを検出し、推奨設定で有効になります（[#470](https://github.com/mskelton/eslint-plugin-playwright/pull/470)）。同名の Cypress 用ルールは、必要に応じて有効にできます（[#400](https://github.com/cypress-io/eslint-plugin-cypress/pull/400)）。

## コーディングエージェントにメモを追加する

[テスト作成メモ](docs/test-authoring-memo.md#the-memo)は、`CLAUDE.md` や `AGENTS.md` に入れる 200 語ほどの英文です。サーバーが要求を拒否した場合もテストすること、そしてアプリを変えたり検査を弱めたりしてテストを通さないことをエージェントに伝えます。プロジェクトのルートで、使っているエージェントの行を実行するか（Node.js 22 以降）、本文をコピーしてください。目印付きのブロックを 1 つ追加するだけで、ファイルのほかの内容は変えません。`--dry-run` を付けると、変更内容を先に確認できます。

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host claude --project . --memo
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host codex --project . --memo
```

小さなアプリにバグを仕込み、失敗したテストの修正を頼むと、Playwright の healer は Claude と Codex のどちらでも 16 回中 16 回アプリのコードを変更しました。バグは直りましたが、頼んでいない変更でした。このメモの失敗時ルールの以前の文面を入れると、16 回中 Claude で 0 回、Codex で 1 回に減りました（[測定](docs/test-authoring-memo.md#failure-handling)）。

## コマンドひとつで Playwright と Cypress のテストをチェックする

Node.js 22 以上があれば、追加のインストールは不要です。プロジェクトのルートで次のコマンドを実行します。スキャナーはファイルを変更せず、テストも実行しません。所要時間はテストの規模によって異なります。

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills scan tests/ --format text
```

確認済みの問題を先に、続いてレビューすべき候補を表示します。問題が出なくても、テストがバグを検出できるとは限りません。そもそも書かれていないチェックは、スキャナーには見つけられません。`tests/` はプロジェクトの E2E フォルダーのパスに置き換えてください（[スキャナーガイド](docs/scanner-cli.md)）。

## skill をインストールする

skill は任意です。scanner とメモは skill なしでも使えます。レビュー、修正、テスト作成を普段の言葉で頼みたい場合にインストールしてください。

```bash
npx --yes skills@1.12.2 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a claude-code
npx --yes skills@1.12.2 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a codex
```

または、コーディングエージェントに次のプロンプトを渡してください。

```text
Read https://github.com/voidmatcha/e2e-skills/blob/v3.14.0/SETUP.md, set up e2e-skills, then review my E2E tests.
```

インストールすれば、すぐにテストをレビューし、失敗するテストを修正できます（Node.js 22.20 以降）。ほかのエージェントやプラグインでのインストールは[インストールガイド](docs/installation.md)を参照してください。

<!-- Talk slide cover; source: https://voidmatcha.art/decks/green-isnt-proof-v311/slide01.jpg -->
<p align="center">
  <a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">
    <img src="docs/assets/react-day-berlin-2026.jpg" alt="React Day Berlin 2026: Green Isn’t Proof: Verifying AI-Generated React E2E Tests, by Yongjae Lee" width="640" />
  </a>
  <br />
  <sub><a href="https://gitnation.com/contents/green-isnt-proof-verifying-ai-generated-react-e2e-tests">React Day Berlin 2026 で発表</a><br /><a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">Green Isn’t Proof: Verifying AI-Generated React E2E Tests</a></sub>
</p>

<p align="center"><a href="https://www.kimi.ai/resources/software-testing-skills"><img src="docs/assets/kimi-software-testing-skills.png" alt="Kimi のソフトウェアテストガイドにあるオープンソース skill の表に載った e2e-skills。横に Featured by Kimi と書かれています。" width="100%" /></a></p>

<p align="center">
  <sub>Kimi のガイド「AI Software Testing Skills for Smarter QA Automation」で紹介されています。</sub>
</p>

## E2E テストのレビュー、修正、生成

新しいエージェントセッションを開始し、普段の言葉で依頼します。

プルリクエストを出す前や、エージェントがテストを書いた後は、`e2e-reviewer` で**テストをレビュー**します。

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

まずはプルリクエストやフォルダー 1 つから始めてください。プロンプトで対象を指定すれば、短時間かつ低コストでレビューできます。問題ごとに、`file:line`、テストが見逃す製品の不具合、修正案が示されます。小さなアプリで先に試すには、[ログアウトのデモ](examples/logout-demo/README.md)を使ってください。

ローカルや CI で**失敗したテストを修正する**には、`e2e-debugger` を使います。

```text
This test is failing, fix it.
```

**Playwright のテストを生成する**には、`playwright-test-generator` を使います。実行中のアプリを実際のブラウザーで開く、Playwright 公式エージェントを利用します。[プロジェクトごとに一度だけ設定](docs/installation.md#manual-generator-setup)し、ローカルでアプリを起動してから、次のように頼んでください。

```text
Generate Playwright E2E coverage for apps/web/e2e.
```

## false green の例

<p align="center"><a href="docs/assets/false-green-clay.mp4"><img src="docs/assets/false-green-clay.webp" alt="クレイアニメーション。テストを表すロボットが金庫の壁に向かい、緑のチェックを掲げています。カメラが回ると、壁は途中で途切れています。バグたちが壁を回り込んで金貨を取る間も、ロボットは緑のチェックを掲げたままです。テストを直すと、ロボットは振り向いて赤いバツを掲げ、バグたちは逃げ出します。壁の隙間がふさがれ、チェックは緑に戻ります。" width="100%" /></a></p>

ローカルコピーで、次の機能を 1 つずつわざと壊しました。元のテストは成功したままでした。

| 壊した機能 | テストの結果 | 修正 |
| --- | --- | --- |
| 2 要素認証が**誤ったコード**を受け付ける | ✅ 成功 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (マージ済み) |
| パスワード付きの共有が**誤ったパスワード**で開く | ✅ 成功 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (マージ済み) |
| 削除した緊急連絡先が**まだ保管庫へのアクセスを要求できる** | ✅ 成功 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (マージ済み) |
| ログアウト後も**古いセッショントークンが使える** | ✅ 成功 | [slink](https://github.com/andrii-kryvoviaz/slink/pull/261) (マージ済み) |

これらの機能が明日壊れても、テストは教えてくれません。ログアウトテストの修正は次のとおりです（短縮版）：

```diff
  await logOut(page);
  // 修正前：ログアウトでこのブラウザーの Cookie は消えるため、サーバーがセッションを終了しなくても成功します。
  await page.goto('/profile');
  await expect(page).toHaveURL(/login/);
+ // 修正後：古いトークンがまだ使えるかをサーバーに確かめます。
+ const res = await request.post('/api/auth/refresh', { data: { refresh_token: oldToken } });
+ expect(res.status()).toBe(400);
```

そもそも失敗しえないテストもあります（識別子は変更しています）：

```ts
// 常に真です。Locator オブジェクトは必ず存在します。
expect(page.getByText('Welcome back')).toBeDefined();

// URL を取得できたときだけトークンを検査します。このコードでは取得されることがありません。
if (signedUrl) expect(new URL(signedUrl).searchParams.get('token')).toBe(SCOPED_TOKEN);

// 「メールは送信されていない」という検査です。catch が失敗した expect まで握りつぶします。
try { await findMail({ to: user.email }); expect(false).toBeTruthy(); } catch {}
```

scanner は 2 つ目のグループのようなコードの形を探します。1 つ目のグループを見つけるには、テストの背後にあるコードまで読み、こう問う必要があります。サーバーが成功と答えるだけで何もしなくても、このテストは成功しますか? この質問はどのコーディングエージェントにもできます。`e2e-reviewer` はこの質問を中心に作られています。

カタログには、このような 24 個のパターンがあります（[カタログ](docs/e2e-test-smells.md)）。

[React の optimistic write の例](examples/react-optimistic-write/README.md)では、optimistic UI の検証にリクエストと保存後の状態の確認が必要な理由を示しています。

## 各 skill でできること

| 必要なこと | skill | 結果 | 仕組み |
| --- | --- | --- | --- |
| Playwright/Cypress テストまたは PR をレビュー | [`e2e-reviewer`](skills/e2e-reviewer/SKILL.md) | 被害の大きい順に並べた問題と、それぞれでテストが見逃す不具合と修正案 | 既定は読み取り専用。依頼された場合のみ修正を適用 |
| 失敗中またはフレーキーなテストを修正 | [`e2e-debugger`](skills/e2e-debugger/SKILL.md) | 原因（FLAKY、APP-REGRESSION、TEST-DEFECT-FIXED、ENV、UNCLEAR）。テストの欠陥が確認された場合はテストファイルだけの安全な修正、フレーキーな場合は確認用の修正案 | 自動リトライを無効にしてテストを 3 回再実行。製品コードの変更やアサーションの弱体化はしない |
| Playwright テストを生成 | [`playwright-test-generator`](skills/playwright-test-generator/SKILL.md) | 観察したページに基づく新しい spec と、そのスキャンおよび実行結果 | 承認済みのローカル origin でブラウザーを開き、テストファイルを書く |
| agent なしでスキャン | `e2e-skills scan` | 対象プロジェクトの package をインストールせずに見つけた確認済みの問題とレビュー候補 | 読み取り専用 |

スキャナーの結果で、P0 は機能が壊れても成功し得るテスト、P1 は信頼性や診断の問題、P2 は保守性の問題です。

<a id="merged-upstream-fixes"></a>

## マージされた upstream 修正

`e2e-skills` とそのメンテナーによるレビューで見つけた問題の修正は **27 件のマージ済み upstream PR** につながりました。対象プロジェクトの GitHub stars は合計 **718,010** です（star 数は 2027-01-02 時点の GitHub API の値）。

[Apache Airflow #79841](https://github.com/apache/airflow/pull/79841) では、変数の値が誤って保存され、説明が失われてもインポートのテストは成功していました。今は API で値と説明を読み戻し、両方を確認します。

> "You are hitting pre-existing failures now that the test is actually being executed."
> （Rancher Desktop のメンテナー、[rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727)）

stars が最も多い 5 つ:

| リポジトリ | GitHub Stars | PR | 修正したパターン |
| --- | ---: | --- | --- |
| Storybook | ★92.1k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 操作の `await` 漏れと可視性チェックの戻り値の未検証 |
| code-server | ★80.2k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | focused test の混入、matcher のない `expect`、捨てられた可視性の読み取り |
| Apache Superset | ★76.2k | [apache/superset#48853](https://github.com/apache/superset/pull/48853) | フィルタードロワーのテストがスキップされるか、どのドロワーが開いていても成功していた |
| Strapi | ★73.7k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 結果を使わないナビゲーション/状態チェック |
| Vaultwarden | ★73.7k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | 誤ったパスワードとコード、復旧後のログイン、削除した連絡先をサーバー側で確認していなかった |

[コントリビューションの全記録](docs/roadmap.md#merged)をご覧ください。

## 測定方法

- **先に正解を用意します。** 機能をわざと壊し、テストやレビューがそれを検出するかを確かめます。
- **実行できるものは実行します。** メモの結果はモデルの意見ではなく、壊したアプリでテストを実行して得たものです。
- **条件を隠して採点します。** モデルの判断が必要な場合は、2 つのモデルが、どの条件の結果かを知らずに指摘を 1 件ずつ採点します。
- **結果の前に基準を決めます。** 本実行の前に合格基準を固定します。
- **期待どおりでなかった結果も公開します。** 下の測定記録には、期待に届かなかった結果も含まれています。

測定記録（英語）：[メモ](docs/benchmarks/memo-real-apps-20270102.md)、[レビュー skill](docs/benchmarks/reviewer-minimal-20270102.md)、[オープンソースの false green](docs/benchmarks/false-green-evidence-20261127.md)

## よくある質問

### false-green テストとは?

false-green テストとは、テスト名にある機能が壊れていても通ってしまうテストです。たとえば「ログアウトしました」という表示だけを確認するログアウトのテストは、古いセッションでアカウントが開ける状態でも通ります。本当に重要な結果を確認すれば直せます。この例では、古いセッションが拒否されることを確認します。

### 通るのに何もテストしていない Playwright/Cypress テストを見つけるには?

上の scanner で素早く機械的に確認し、続いて、お使いのコーディングエージェントか `e2e-reviewer` に spec フォルダーをレビューさせてください。scanner は、Locator truthiness の確認や `if` の内側に隠れた assertion といった形を見つけます。それが本当に問題かどうかは、エージェントがテストと周辺コードを読んで判断します。

<details>
<summary>レビュー範囲と実行安全条件の詳細</summary>

<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->
`e2e-reviewer` skill はテストを 1 つずつ読み、機能が何もしなくても通ってしまうかを問い、被害の大きい順に問題を報告します。単体で使える `e2e-skills scan` scanner は、カタログにある 24 個のパターンのうち、決まった規則で判定できるものをすばやく検査します。機械的に確認された P0/P1/P2 の問題と未確認の候補を区別して報告します。reviewer はこの scanner を実行しないため、scan は別に依頼してください。スキャン結果の `INCOMPLETE` はコードの一部を解析できなかったことを示すため、その部分もレビューしてください。

npm パッケージに含まれる実験的な assertion mutation とアプリの fault probe は、リポジトリを信頼し、環境変数とフラグを含む正確なコマンドを承認した後にのみ、対象プロジェクトが制御するコードを実行します。generator はレビュアーのスキャナーで確認した後、承認済みのプロジェクトのテストコマンドで、自身が書いた spec のみ実行します。

<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->

</details>

### ESLint プラグインや Playwright の best-practice skill との違いは?

併用してください。ESLint プラグインはコミットごとによくあるテストコードのミスを指摘し、best-practice skill はエージェントがテストを書く間のガイドになります。`e2e-skills` は、Playwright 公式エージェントが生成したものも含め、既存のテストを監査します。スキャナーは CI でも動き、レビュアーは指摘ごとに根拠を示します（[測定結果](docs/faq.md#how-is-this-different-from-eslint-plugin-playwright-and-eslint-plugin-cypress)）。

### 精度はどのくらいで、レビューにいくらかかりますか?

レビュー skill に追加の効果があるとは確認できていません。最近の測定で、普段どおりの 1 文でレビューを頼んだところ、意図的に作った見落とし 43 件の発見率は skill ありで 68.2%、なしで 62.0% でした。差の 95% 区間は 0 から始まります（[測定方法と限界](docs/benchmarks/reviewer-minimal-20270102.md)）。Claude のレビューのコストは skill ありで 17% 高くなりました。

scanner はモデルを使わないため、モデルのコストはかかりません。トークン使用量、大きなテストスイート、以前の構成の結果は [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)（英語）にあります。

### テストを実行したり、コードを変更したりしますか?

レビュアーは既定では読み取り専用です。デバッガーが変更するのはテストファイルだけです。すでに実行を依頼または承認している場合を除き、実行前にテストコマンドを示して一度だけ確認します。ジェネレーターは自分が書いた spec だけを実行します（[詳細](docs/faq.md#does-it-run-my-tests-or-change-my-code)、[セキュリティ](SECURITY.md)）。

**その他の質問**（英語）：[`CLAUDE.md` や `AGENTS.md` に書く Playwright テストのルール](docs/faq.md#what-should-i-put-in-claudemd-or-agentsmd-for-playwright-tests)、[AI が書いたテストをレビューする](docs/review-ai-generated-e2e-tests.md)、[テストがバグを検出できるか確かめる](docs/do-my-e2e-tests-catch-bugs.md)、[Playwright E2E テストの mutation testing](docs/do-my-e2e-tests-catch-bugs.md#is-this-mutation-testing)、[常に成功するテストを見つける linter](docs/faq.md#is-there-a-linter-for-tests-that-always-pass)、[AI エージェントで flaky テストをデバッグする](docs/debug-flaky-e2e-tests-with-ai-agent.md)、[Claude Code と Codex の skill 比較](docs/claude-code-codex-skills-for-playwright-cypress.md)、[FAQ](docs/faq.md)、[すべてのドキュメント、ガイド、発表](docs/README.md)

## GitHub Actions でスキャナーを実行する

既存の CI を止めずに、すぐに追加できます。検出結果と候補は job summary に表示されます。

```yaml
permissions:
  contents: read
jobs:
  e2e-review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: '24'
      - uses: voidmatcha/e2e-skills@v3
        with:
          path: tests/e2e
          fail-on: none
```

`path` にはリポジトリのルートではなく実際の E2E フォルダーを指定し、サンプル、デモ、テンプレートのフォルダーは除いてください。この Action は対象プロジェクトを実行しません。GitHub Marketplace にも [E2E Skills static scan](https://github.com/marketplace/actions/e2e-skills-static-scan) として公開しています（[入力と動作](docs/github-action.md)）。

## 対応環境

macOS と Linux に対応しています。Windows では互換性のある WSL ディストリビューションを使い、プロジェクトを WSL ファイルシステム内に置いてください（[プラットフォーム別の注意](docs/installation.md)）。

## コントリビューション

バグ報告、誤検知を防ぐルール、新しいパターン、翻訳を歓迎します。セットアップと検証の要件については [CONTRIBUTING.md](CONTRIBUTING.md) から始めてください。

## ライセンス

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha)。ライセンスの条件に従えば、商用利用も含めて自由に使えます。[LICENSE](LICENSE) と [NOTICE](NOTICE) を参照してください。一部のベンチマーク記録には、Playwright 公式エージェント定義（Apache-2.0、Microsoft）の引用が含まれています。Playwright は Microsoft Corporation の商標であり、このプロジェクトは Microsoft と提携しておらず、承認も受けていません。
