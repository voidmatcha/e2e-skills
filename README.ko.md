<div align="center">
  <img src="docs/assets/finding-locator-truthiness.png" alt="tests/sign-in.spec.mjs:7의 P0 문제: expect(page.getByText('Welcome back')).toBeTruthy()는 Locator 객체가 항상 있으므로, 로그인 클릭 핸들러가 비어 있어도 통과합니다. scanner가 확인하고 reviewer가 수정안 await expect(page.getByText('Welcome back')).toBeVisible()을 제시합니다." width="100%" />
</div>

<h1 align="center">E2E Skills</h1>

<p align="center"><strong>Claude Code와 Codex용 스킬로, Playwright와 Cypress 테스트 중 기능이 고장 났는데도 통과하는 테스트를 찾아 줍니다.</strong></p>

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
<a href="README.md">English</a> | <strong>한국어</strong> | <a href="README.ja.md">日本語</a> | <a href="README.zh-cn.md">简体中文</a>
</p>

<!-- README-CANONICAL-REVISION: sha256=f7591486d7d300901592eddc97e23e7d6468006b36b8234f0a214623ded6b474; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**false-green 테스트**는 이름에 적힌 동작이 제대로 동작하지 않는데도 통과하는 E2E 테스트입니다(always-passing test, vacuous assertion이라고도 합니다). `e2e-skills`는 Playwright와 Cypress E2E 테스트용 오픈소스 skill 3개와 무료 command line scanner로 구성됩니다. Claude Code와 Codex에서 테스트했고, skills CLI로 50개 이상의 다른 coding agent에도 설치할 수 있습니다. 테스트에서 false-green 테스트를 찾고, 그렇게 통과할 수 없는 테스트를 작성하고 고치도록 돕습니다. 결과는 agent가 바로 처리할 수 있도록 문제마다 줄, 근거, 수정안을 담습니다.

- **흔합니다.** 공개 저장소 998곳을 조사한 결과, star 1k 이상이고 사람이 관리하는 인기 프로젝트 약 20곳 중 1곳에, 로그인, 결제, 데이터 삭제 같은 핵심 흐름을 검사하는 false-green 테스트가 있습니다. 그중 7곳에서는 일부러 기능이 동작하지 않게 바꿔 봤는데도 테스트가 계속 통과했습니다([방법과 한계](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)).
- **피해가 큰 문제부터 보여줍니다.** 저장소 20곳을 Codex 모델 두 개로 40번 리뷰했을 때, 리뷰 skill은 이미 알고 있던 허점을 상위 3개 안에 28번 올렸고, skill이 없는 같은 agent는 12번 올렸습니다. 허점을 찾은 횟수는 똑같이 34번이고 비용도 비슷했습니다([방법과 한계](docs/benchmarks/reviewer-short-skill-20261224.md)).
- **scanner에는 AI가 필요 없습니다.** 실패할 수 없는 검사를 로컬이나 CI에서 찾아 주고, 같은 코드에는 같은 결과를 냅니다. 측정에서 3.12.0은 3.11.0보다 2~3배 빨랐습니다([변경 기록](CHANGELOG.md)).
- **maintainer가 수정을 받아들였습니다.** 리뷰 결과로 Storybook, code-server, Strapi, Vaultwarden, Ghost 등에서 PR 20개가 merge됐습니다([자세히](#merged-upstream-fixes)).

실태 조사는 2026년 11월에 했습니다.

**함께 쓰기 좋습니다.** best-practice skill과 Playwright 공식 test agent는 테스트 작성을 돕고, `e2e-skills`는 이미 있는 테스트를 검사합니다. 그 agent가 만든 테스트도 포함됩니다. `eslint-plugin-playwright`, `eslint-plugin-cypress`와도 함께 씁니다.

## Playwright, Cypress 테스트를 30초 만에 scan하기

설치도, 프로젝트 변경도 없고 읽기만 합니다(Node.js 22 이상):

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan tests/ --format text
```

확정된 문제를 먼저 보여주고, 그다음 리뷰가 필요한 후보를 보여줍니다. 종료 코드 1은 확정된 핵심(P0) 문제를 찾았다는 뜻입니다. `INCOMPLETE`는 코드 일부를 분석하지 못했다는 뜻이니, 저장소 루트 대신 E2E 폴더를 지정해 주세요([scanner 가이드](docs/scanner-cli.md)).

**Green Isn’t Proof.** [좋아요 데모](examples/optimistic-like-demo/README.md)에서는 앱이 POST를 보내지 않아도 하트가 채워집니다. 다음 PR에서는 저장 요청이 사라지거나 서버가 거부하면 어떤 검증이 실패할지 확인해 보세요.

## skill 설치

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a codex         # Codex
```

또는 coding agent에게 이 prompt를 주세요.

```text
Read https://github.com/voidmatcha/e2e-skills/blob/v3.12.0/SETUP.md, set up e2e-skills, then review my E2E tests.
```

설치에는 Node.js 22.20+가 필요합니다. 리뷰와 실패 테스트 수정은 바로 쓸 수 있습니다. 테스트 생성은 프로젝트마다 한 번 설정이 필요합니다. 다른 agent, [plugin 설치](docs/installation.md#plugin-install), `e2e-skills doctor`로 문제 해결하기는 [설치 가이드](docs/installation.md)를 참고해주세요. 선택 사항: 프로젝트의 `AGENTS.md`나 `CLAUDE.md`에 [테스트 작성 메모](docs/test-authoring-memo.md#the-memo)를 추가할 수 있습니다([방법](docs/installation.md#optional-memo-and-failure-policy)).

### 지원 환경

macOS와 Linux를 지원합니다. scanner에는 Node.js 22 이상, 설치에는 22.20 이상이 필요합니다. 리뷰와 실패한 테스트 수정은 Playwright와 Cypress를, 테스트 생성은 Playwright만 지원합니다. 함께 제공하는 shell script를 Windows에서 쓰려면 호환되는 WSL 배포판이 필요하고 프로젝트도 WSL 파일 시스템 안에 있어야 합니다. npm scanner는 Windows에서 바로 실행할 수도 있지만 아직 실험적인 기능입니다. [플랫폼별 참고 사항과 문제 해결](docs/installation.md)을 참고해주세요.

<!-- Talk slide cover; source: https://voidmatcha.art/decks/green-isnt-proof-v311/slide01.jpg -->
<p align="center">
  <a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">
    <img src="docs/assets/react-day-berlin-2026.jpg" alt="React Day Berlin 2026: Green Isn’t Proof: Verifying AI-Generated React E2E Tests, by Yongjae Lee" width="640" />
  </a>
  <br />
  <sub><a href="https://gitnation.com/contents/green-isnt-proof-verifying-ai-generated-react-e2e-tests">React Day Berlin 2026 발표</a><br /><a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">Green Isn’t Proof: Verifying AI-Generated React E2E Tests</a></sub>
</p>

<p align="center"><a href="https://www.kimi.ai/resources/software-testing-skills"><img src="docs/assets/kimi-software-testing-skills.png" alt="Kimi 공식 사이트의 AI Software Testing Skills 목록에 실린 e2e-skills" width="70%" /></a></p>

<p align="center">
  <sub>Kimi 공식 사이트의 “AI Software Testing Skills for Smarter QA Automation”에 소개되었습니다.</sub>
</p>

<p align="center"><a href="https://github.com/user-attachments/assets/4457b99a-f6f4-4023-94d3-cbf3a48387d6"><img src="docs/assets/demo-short.gif" alt="리팩터링으로 POST /api/like 호출이 빠졌습니다. 화면만 보는 테스트는 통과하고, POST가 보내지지 않아 request를 확인하는 테스트는 실패합니다." width="80%" /></a></p>

<p align="center">
  <sub>리팩터링으로 POST /api/like 호출이 빠졌습니다. 화면에 Liked가 보이니 UI만 보는 테스트는 통과하고, request까지 확인하는 테스트는 실패합니다. 두 번째 결함은 저장이 거부됐을 때의 rollback을 지웁니다. 성공 경로 테스트는 계속 통과하고 거부 경로 테스트만 실패합니다. <a href="https://github.com/user-attachments/assets/4457b99a-f6f4-4023-94d3-cbf3a48387d6">전체 영상</a>을 보거나 <a href="examples/optimistic-like-demo/README.md">직접 실행해 보세요</a>.</sub>
</p>

## E2E 테스트 리뷰, 수정, 생성

새 agent 세션을 열고 평소 말로 요청하세요.

**테스트 리뷰**는 `e2e-reviewer`: PR을 올리기 전이나, agent가 테스트를 썼을 때 씁니다.

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

디렉터리 리뷰는 모든 spec을 처음부터 끝까지 읽으므로 스위트가 클수록 비용도 커집니다. pull request나 파일 몇 개만 리뷰하려면 프롬프트에 디렉터리 대신 그 대상을 적으세요.

**실패하는 테스트 고치기**는 `e2e-debugger`: CI나 로컬에서 테스트가 실패할 때 씁니다.

```text
This test is failing, fix it.
```

**테스트 생성**은 `playwright-test-generator`: 새 기능에 테스트가 필요할 때 씁니다([프로젝트 설정](docs/installation.md#manual-generator-setup)을 한 번 마친 후).

```text
Generate Playwright E2E coverage for apps/web/e2e.
```

### 결과는 이렇게 나옵니다

확인된 문제는 문제 등급, `file:line`, 근거, 수정안과 함께 나옵니다. 의도가 분명하지 않으면 reviewer는 추측하지 않고 질문합니다. 아래는 이 저장소에 일부러 넣은 false green 예제인 [Locator truthiness 데모](examples/locator-truthiness/README.md)에 `e2e-reviewer`를 실제로 실행한 보고서(Claude Sonnet, 3.10.1)의 일부입니다. `...`는 뺀 줄입니다.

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

## skill별 역할

| 하고 싶은 일 | skill | 결과 | 하는 일 |
| --- | --- | --- | --- |
| Playwright, Cypress 테스트나 PR 리뷰 | [`e2e-reviewer`](skills/e2e-reviewer/SKILL.md) | 문제 등급(P0/P1/P2)별 문제와 근거, 수정안. PR이면 각 문제가 새로 생겼는지, 나빠졌는지, 원래 있었는지도 구분 | 기본은 읽기만 합니다. 요청할 때만 수정을 적용합니다 |
| 실패하거나 flaky한 테스트 수정 | [`e2e-debugger`](skills/e2e-debugger/SKILL.md) | 원인(FLAKY, APP-REGRESSION, TEST-DEFECT-FIXED, ENV, UNCLEAR). 테스트 결함이 확인되면 테스트만 고치는 안전한 수정, FLAKY면 적용하지 않은 수정 제안 | 한 번 물어본 뒤 테스트를 3번 다시 실행합니다. 제품 코드는 고치지 않고 assertion도 약하게 만들지 않습니다 |
| Playwright 테스트 생성 | [`playwright-test-generator`](skills/playwright-test-generator/SKILL.md) | 실제 화면을 보고 만든 spec, scanner 검사와 실행 결과 포함 | 승인된 로컬 주소에서 브라우저를 열고 테스트 파일을 씁니다 |
| agent 없이 검사 | `e2e-skills scan` | 대상 프로젝트의 패키지를 설치하지 않고 찾은 문제 후보 | 읽기만 합니다 |

P0은 기능이 제대로 동작하지 않아도 테스트가 통과할 수 있는 문제, P1은 안정성이나 원인 파악 문제, P2는 유지보수 문제입니다.

## false green의 모습

```diff
- expect(page.getByText('Welcome back')).toBeDefined()
+ await expect(page.getByText('Welcome back')).toBeVisible()
```

첫 줄은 Locator 객체가 있는지만 확인하므로 항상 참입니다. 실제 사례는 이보다 눈에 덜 띕니다(식별자는 바꿨습니다):

```ts
// URL을 받았을 때만 token을 검사합니다. 지금 코드로는 URL을 받는 일이 없습니다.
if (signedUrl) expect(new URL(signedUrl).searchParams.get('token')).toBe(SCOPED_TOKEN);

// "메일이 발송되지 않았다"는 검사입니다. catch가 실패하는 expect까지 삼킵니다.
try { await findMail({ to: user.email }); expect(false).toBeTruthy(); } catch {}

// regression이 생길 때만 정확히 건너뛰는 regression 방지 검사입니다.
if (await chart.isVisible().catch(() => false)) await expect(page.getByText(/render error/i)).toHaveCount(0);
```

목록에는 이런 패턴 24개가 있습니다([목록](docs/e2e-test-smells.md)).

[React optimistic write 예제](examples/react-optimistic-write/README.md)에서는 optimistic UI를 검사할 때 요청과 저장된 상태까지 확인해야 하는 이유를 볼 수 있습니다.

<a id="merged-upstream-fixes"></a>

## merge된 upstream 수정

`e2e-skills`와 관리자가 테스트를 리뷰해 찾은 문제를 고친 PR **20건이 upstream에 merge되었습니다**. 이 프로젝트들의 GitHub star 합계는 **577,862개**입니다(2026-10-20~2026-12-25 GitHub API 확인 기준).

> "You are hitting pre-existing failures now that the test is actually being executed."
> (Rancher Desktop maintainer, [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727))

star가 가장 많은 5곳은 다음과 같습니다.

| 저장소 | GitHub Stars | PR | 수정한 패턴 |
| --- | ---: | --- | --- |
| Storybook | ★91.3k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 동작 호출의 `await` 누락, 화면 표시 여부를 조회한 뒤 결과를 확인하지 않음 |
| code-server | ★79.7k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | focused test 유출, matcher 없는 `expect`, 화면 표시 여부를 조회한 뒤 결과를 사용하지 않음 |
| Strapi | ★73.3k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 사용하지 않는 탐색 및 상태 확인 |
| Vaultwarden | ★73.3k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | 틀린 비밀번호와 코드, 복구 후 로그인, 삭제한 연락처를 서버 기준으로 확인하지 않음 |
| Ghost | ★55.6k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | 비활성화 상태를 확인하면서 Promise의 결과를 기다리지 않음 |

12건은 검토를 기다리고 있습니다. merge된 나머지 15건은 merge되지 않고 닫힌 PR과 함께 [기여 기록](docs/roadmap.md#merged)에 있습니다.

## 자주 묻는 질문

### 통과하지만 아무것도 검사하지 않는 Playwright, Cypress 테스트는 어떻게 찾나요?

위의 scanner로 먼저 빠르게 기계적으로 검사하고, `e2e-reviewer`에게 spec 폴더 리뷰를 맡기면 됩니다. scanner는 Locator가 참인지만 보는 검사나 `if` 안에 숨은 assertion 같은 모양을 찾고, reviewer는 테스트와 주변 코드를 읽어 실제 문제인지 판단합니다.

<details>
<summary>리뷰 범위와 실행 안전 조건 자세히 보기</summary>

<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->
`e2e-reviewer`는 테스트를 하나씩 읽고 기능이 아무 일도 하지 않아도 통과하는지 따진 뒤, 피해가 큰 순서로 P0/P1/P2 문제를 보고합니다. 목록에 있는 패턴 24개를 하나씩 모두 확인하는 감사는 요청할 때만 합니다. 독립 실행 `e2e-skills scan` scanner는 규칙만으로 판별할 수 있는 일부 항목만 다룹니다. 코드 형태가 규칙과 일치한다고 확인한 항목과 아직 확인이 필요한 후보를 구분해 보고하며, reviewer는 scan을 요청받았을 때만 이 scanner를 실행합니다.

assertion mutation과 앱 fault probe는 저장소를 신뢰하고 환경 변수와 플래그를 포함한 정확한 명령을 승인한 뒤에만 대상 프로젝트에서 불러오는 코드를 실행합니다. generator는 reviewer scanner로 검사한 뒤 승인된 프로젝트 테스트 명령으로 자신이 작성한 spec만 실행합니다.

<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->

</details>

### ESLint plugin, Playwright best-practice skill과 무엇이 다른가요?

함께 쓰세요. ESLint plugin은 커밋마다 흔한 테스트 코드 실수를 표시하고, best-practice skill은 agent가 테스트를 쓰는 동안 안내합니다. `e2e-skills`는 이미 있는 테스트를 검사합니다. scanner는 CI에서도 돌고, reviewer는 문제마다 근거를 붙입니다([측정 결과](docs/faq.md#how-is-this-different-from-eslint-plugin-playwright-and-eslint-plugin-cypress)).

### 얼마나 정확하고, 리뷰 비용은 얼마인가요?

3.12.0을 저장소 20곳에서 Codex 모델 두 개로 확인했을 때, 리뷰 skill은 skill이 없는 같은 agent와 비슷한 비용으로 같은 수의 알려진 허점을 찾았고(각각 40번 중 34번), 상위 3개에 올린 횟수는 더 많았습니다(28번 대 12번). 더 많이 찾는 것이 아니라 피해가 큰 문제를 먼저 보여줍니다([방법과 한계](docs/benchmarks/reviewer-short-skill-20261224.md)).

예전에 다른 방식으로 측정한 결과도 있습니다. 3.10.0 scanner와 ESLint가 찾은 후보를 Claude Opus가 모두 판정했을 때 false green 179개 중 145개를 잡았고, 정상 줄 314개 중 57개도 문제로 표시했습니다([holdout 수치](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). 지금의 리뷰 skill이나 scanner만 썼을 때의 정확도가 아닙니다. 정확도와 비용은 [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)에 더 있습니다(영어).

### 테스트를 실행하거나 코드를 바꾸나요?

reviewer는 기본적으로 읽기만 합니다. debugger는 실행할 테스트 명령을 그대로 보여주고 실행 전에 한 번 물으며, 테스트 파일만 고칩니다. generator는 자신이 쓴 spec만 실행하고, 런타임 검증은 요청할 때만 실행합니다([자세히 보기](docs/faq.md#does-it-run-my-tests-or-change-my-code), [보안](SECURITY.md)).

**더 많은 질문**(AI가 쓴 테스트, 큰 테스트 묶음, 지원하는 agent와 플랫폼)은 [FAQ](docs/faq.md)를 참고해주세요(영어).

## GitHub Actions에서 scanner 실행하기

처음에는 보고만 하도록 시작하세요. job summary에 결과와 후보를 보여주고, 그 때문에 job이 실패하지는 않습니다.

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

`path`는 저장소 루트가 아니라 실제 E2E 폴더로 지정하고, 예제, 데모, 템플릿 폴더는 빼 주세요. 지금은 실패시키지 않는 보고 모드를 유지하길 권합니다([이유](docs/benchmarks/confirmed-p0-precision-20261206.md)). action은 대상 프로젝트를 실행하지 않습니다. GitHub Marketplace에도 [E2E Skills static scan](https://github.com/marketplace/actions/e2e-skills-static-scan)으로 등록되어 있습니다([입력값과 동작](docs/github-action.md)).

## 더 알아보기

- [자주 묻는 질문](docs/faq.md)(영어): ESLint, best-practice skill과의 비교, 정확도와 비용 근거, 큰 테스트 묶음, 지원하는 agent와 플랫폼
- [설치와 설정](docs/installation.md): 모든 host, plugin 설치, 테스트 생성 설정, 메모, 문제 해결
- [scanner와 GitHub Action](docs/scanner-cli.md): 옵션, 종료 코드, INCOMPLETE, CI
- [False-green 사례집](docs/false-green-casebook.md): merge된 upstream 수정에서 뽑은 10가지 모양과 공개된 diff, 항상 통과했던 이유
- [E2E test smell 24개](docs/e2e-test-smells.md): 패턴 목록, 그리고 [AI가 쓴 테스트 리뷰 가이드](docs/review-ai-generated-e2e-tests.md)
- 방법 안내(영어): [Playwright와 Cypress에 쓸 Claude Code·Codex 스킬 비교](docs/claude-code-codex-skills-for-playwright-cypress.md), [테스트가 실제로 버그를 잡는지 확인하기](docs/do-my-e2e-tests-catch-bugs.md), [Playwright E2E 테스트의 mutation testing](docs/mutation-testing-playwright-e2e.md), [AI agent로 flaky 테스트 디버깅하기](docs/debug-flaky-e2e-tests-with-ai-agent.md), [항상 통과하는 테스트를 잡는 linter](docs/eslint-front-door.md#is-there-a-linter-for-playwright-or-cypress-tests-that-always-pass)
- [근거와 한계](docs/benchmarks/false-green-evidence-20261127.md): 빈도, holdout, 검출, 오탐, 비용. [벤치마크 현황과 실패 결과](benchmarks/STATUS.md)
- 발표: [Can You Trust E2E Tests That Pass?](https://voidmatcha.art/talks/awskrug-e2e-2026-en)(AWSKRUG 프론트엔드 밋업), [Green Isn’t Proof](https://voidmatcha.art/talks/react-day-berlin-2026-en)(React Day Berlin 2026)

<details>
<summary>추가 참고 자료</summary>

- [선택 사항: 테스트 작성 메모](docs/test-authoring-memo.md)와 [근거 기록](docs/benchmarks/test-authoring-memo-v1.md)
- [선택 사항: 테스트 실패 정책](docs/test-failure-policy.md)과 [측정 요약](docs/benchmarks/test-failure-policy-v1.md)
- [오픈소스 E2E 테스트 묶음의 false-green 테스트 조사(2026-11-26)](docs/benchmarks/oss-false-green-audit-20261126.md)
- [실제 과거 버그 하나 재현하기](docs/replay-past-bug.md): 프로젝트가 이미 고친 버그를 테스트가 잡아내는지 확인합니다
- [규칙 자체 감사](docs/rule-self-audit.md)
- [오픈소스 사례 연구](docs/case-studies.md)
- [과거 벤치마크 전체 보관본(Hugging Face 데이터셋)](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks)
- [외부 연구 근거 원장](docs/llm-generated-e2e-test-evidence.md)
- [로컬 E2E 규칙 브리지와 권장 lint](docs/installation.md#optional-project-lint)
- [로드맵](docs/roadmap.md)
- [ESLint를 첫 관문으로](docs/eslint-front-door.md)
- 데모 영상 [MP4](docs/assets/demo.mp4)

</details>

## 기여

버그 제보, 오탐 방지 사례, 새 패턴, 번역 모두 환영합니다. 설정 방법과 검증 요구사항은 [CONTRIBUTING.md](CONTRIBUTING.md)를 참고해주세요. agent가 따라야 할 유지보수 규칙은 [AGENTS.md](AGENTS.md)에 있습니다.

## 라이선스

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha). 라이선스 조건을 지키면 상업적 용도를 포함해 자유롭게 쓸 수 있습니다. [LICENSE](LICENSE)와 [NOTICE](NOTICE)를 참고해주세요. 일부 벤치마크 기록에는 Playwright 공식 agent 정의(Apache-2.0, Microsoft)가 인용되어 있습니다. Playwright는 Microsoft Corporation의 상표이며, 이 프로젝트는 Microsoft와 제휴하거나 보증을 받은 관계가 아닙니다.
