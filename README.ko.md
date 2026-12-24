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
  <a href="#merged-upstream-fixes"><img alt="Merged PRs" src="https://img.shields.io/badge/merged_PRs-16-1FC07C?style=flat-square&labelColor=black&logo=github"></a>
  <a href="https://github.com/vercel-labs/skills#supported-agents"><img alt="Installs into 50+ agents" src="https://img.shields.io/badge/installs_into-50%2B_agents-37B0E6?style=flat-square&labelColor=black"></a>
  <a href="https://www.skills.sh/voidmatcha/e2e-skills"><img alt="Installs on skills.sh" src="https://img.shields.io/badge/skills.sh_installs-1k%2B-1FC07C?style=flat-square&labelColor=black"></a>
  <a href="https://www.kimi.ai/resources/software-testing-skills"><img alt="Listed in Kimi testing skills" src="https://img.shields.io/badge/%F0%9F%8E%89_listed_in-Kimi_testing_skills-8B5CF6?style=flat-square&labelColor=black"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/voidmatcha/e2e-skills?style=flat-square&labelColor=black&color=37B0E6"></a>
</p>

<p align="center">
<a href="README.md">English</a> | <strong>한국어</strong> | <a href="README.ja.md">日本語</a> | <a href="README.zh-cn.md">简体中文</a>
</p>

<!-- README-CANONICAL-REVISION: sha256=d674d7d5d7d7bcf523c2974db4fb76025268699de9ecf584124ba19d884fe9fb; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**false-green 테스트**는 이름에 적힌 동작이 제대로 동작하지 않는데도 통과하는 E2E 테스트입니다(always-passing test, vacuous assertion이라고도 합니다). `e2e-skills`는 Playwright와 Cypress E2E 테스트용 오픈소스 skill 3개와 무료 command line scanner로 구성됩니다. Claude Code와 Codex에서 테스트했고, skills CLI로 50개 이상의 다른 coding agent에도 설치할 수 있습니다. 테스트에서 false-green 테스트를 찾고, 그렇게 통과할 수 없는 테스트를 작성하고 고치도록 돕습니다. 결과는 agent가 바로 처리할 수 있도록 문제마다 줄, 근거, 수정안을 담습니다.

- **흔합니다.** 공개 저장소 998곳을 조사한 결과, star 1k 이상이고 사람이 관리하는 인기 프로젝트 약 20곳 중 1곳에, 로그인, 결제, 데이터 삭제 같은 핵심 흐름을 검사하는 false-green 테스트가 있습니다. 그중 7곳에서는 일부러 기능이 동작하지 않게 바꿔 봤는데도 테스트가 계속 통과했습니다([방법과 한계](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep)).
- **대부분 잡아냅니다.** 테스트 전에 따로 떼어 둔 실제 버그 두 묶음에서, scanner와 front-door ESLint 설정으로 찾은 후보를 Claude Opus가 하나씩 검증해 나중에 maintainer가 고친 false green 179개 중 145개를 잡았고, 정상 줄 314개 중 57개도 문제로 표시했습니다([방법과 한계](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)).
- **maintainer가 수정을 받아들였습니다.** 리뷰 결과로 Storybook, code-server, Strapi, Ghost, SvelteKit 등에서 PR 16개가 merge됐습니다 ([16개 전체](#merged-upstream-fixes)).

검출률은 2026년 12월에 3.10.0으로 다시 측정했고, 실태 조사는 2026년 11월에 했습니다.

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

<details>
<summary>테스트 생성: 한 번만 하는 프로젝트 설정</summary>

`playwright-test-generator`는 `playwright-test` MCP server를 통해 Playwright 공식 test agent를 사용합니다. 처음 사용할 때 이 agent가 없으면 생성을 멈추고 Playwright 프로젝트 루트에서 실행할 명령 하나를 알려줍니다. 이 명령을 skill이 직접 실행하지는 않습니다.

```bash
npx --no-install playwright init-agents --loop=claude   # Claude Code
npx --no-install playwright init-agents --loop=codex    # Codex
```

`--no-install`은 프로젝트에 이미 설치된 Playwright를 사용합니다. 이 명령은 agent 정의, MCP 설정과 seed 파일을 쓸 수 있으므로 [설치 가이드](docs/installation.md#manual-generator-setup)에서 변경 사항을 확인해주세요. 그런 다음 agent를 다시 시작하고 프로젝트의 `playwright-test` MCP server를 승인해주세요. Codex에서는 신뢰한 프로젝트의 `.codex/config.toml`에 세션 전체에서 쓸 항목도 필요합니다([설정](docs/installation.md#codex)). 생성은 세 가지가 모두 갖춰져야 시작할 수 있습니다. 공식 agent를 설치하고 승인했고, host metadata나 로드된 agent 정의로 등록이 확인되고, 세션에 `playwright-test` MCP server의 `generator_write_test` tool이 보여야 합니다.

공식 Playwright agent가 테스트를 생성하면 skill이 검사하고 승인된 명령으로 새 spec만 실행합니다. 스킵하거나 완료하지 못한 검사는 보고합니다. 검사만으로 동작을 얼마나 검증하는지 입증할 수는 없습니다. 테스트가 의도한 동작을 확인하는지 리뷰하려면 `e2e-reviewer`에 요청하고, 특정 동작의 런타임 검증은 명시적으로 요청하세요. [생성 검사와 수정 한도](skills/playwright-test-generator/references/execution-and-report.md), optional [실패 정책](docs/test-failure-policy.md)을 참고해주세요.

</details>

<details>
<summary>다른 agent, plugin 설치, 문제 해결</summary>

다른 [지원 agent](https://github.com/vercel-labs/skills#supported-agents)에는 같은 명령에 `-a <agent>`를 사용해주세요. 모든 agent가 필요한 경우가 아니라면 `--all`(`npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 -g --all`)은 피해주세요. 지원하는 50개 이상의 agent마다 홈 폴더에 dot 디렉터리를 만들고, 전역 설치를 지원하지 않는 agent에 대해서는 실패를 보고합니다. 새 agent 세션을 시작한 뒤 skill 목록(예: Claude Code의 `/skills`)에 `e2e-reviewer`, `e2e-debugger`, `playwright-test-generator`가 보이는지 확인해주세요. CLI와 skills 릴리스(`#v3.12.0`, scanner와 같은 릴리스)는 고정되어 있습니다.

skills CLI 대신 같은 세 skill을 plugin으로 설치할 수도 있습니다. 둘 중 하나만 사용해주세요. plugin skill은 namespace가 붙기 때문에 둘 다 설치하면 모든 skill이 두 번 로드됩니다.

```text
/plugin marketplace add voidmatcha/e2e-skills
/plugin install e2e-skills@voidmatcha
```

```text
codex plugin marketplace add voidmatcha/e2e-skills
codex plugin add e2e-skills@voidmatcha
```

첫 번째는 Claude Code용, 두 번째는 Codex용입니다. 테스트 생성에는 여전히 위의 프로젝트 설정이 필요합니다.

skill이 보이지 않거나 생성이 계속 준비되지 않으면 설치된 skill, 공식 agent와 MCP 설정을 확인하는 읽기 전용 진단을 실행해주세요.

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills doctor --host claude --project /path/to/playwright-project
```

`doctor`는 Node.js 22.20+가 필요합니다. Codex에서는 `--host codex`를 사용해주세요. 이 명령은 JSON 보고서를 출력한 뒤, 다음에 할 일을 번호로 정리한 짧은 요약을 보여줍니다. 종료 코드 1은 확인한 항목 중 빠졌거나 다른 것이 있다는 뜻입니다. 이 패키지와 다르다고 나온 skill(다른 릴리스이거나 직접 수정한 경우)도 그대로 로드됩니다. 사전 요구 사항, 프로젝트 설정까지 준비하는 installer, 수동 설정은 [설치 가이드](docs/installation.md)를 참고해주세요.

</details>

### 지원 환경

macOS와 Linux(Windows는 아래 참고), scanner는 Node.js 22+, 설치와 `doctor`는 Node.js 22.20+가 필요하며, Playwright와 Cypress를 지원합니다.

<details>
<summary>실행 조건과 플랫폼별 참고 사항</summary>

프로젝트의 E2E 테스트를 작성하고 리뷰할 때 사용하세요. 리뷰와 실패 테스트 수정은 Playwright와 Cypress를, 생성은 Playwright만 지원합니다.

함께 제공되는 shell script는 일반적인 macOS/Linux 환경을 지원하며, `/bin/bash`와 launcher에 지정된 시스템 실행 파일 경로를 사용합니다. Windows에서 이 스크립트를 실행하려면 호환되는 WSL 배포판을 사용하고 프로젝트도 WSL 파일 시스템에 두세요. 독립형 npm 스캐너는 Windows의 로컬 드라이브 경로도 받습니다. 실험적 기능입니다. CI가 Windows Server x64에 설치해 작은 스캔을 실행하며, 큰 프로젝트에서는 아직 시험하지 않았습니다. 네트워크 공유와 장치 경로는 지원하지 않습니다. NixOS, 그리고 Nix, pyenv, Conda, nvm으로만 설치한 tool은 모두 자동으로 찾을 수 있는 것은 아닙니다. scanner에는 이런 관리자로 설치한 Node.js 22+ 실행 파일의 절대 경로를 `E2E_SKILLS_NODE_BIN`에 지정해주세요. `e2e-skills doctor`가 이를 확인하고, 홈 디렉터리의 nvm, fnm, volta, mise, asdf에서 찾으면 추가할 `export` 줄을 그대로 출력합니다. Ubuntu 24.04의 `nodejs` 패키지(18.19)는 너무 오래된 버전입니다. Alpine은 `bash`를 설치해야 하고, NixOS에는 `/bin/bash`가 없습니다. 신뢰할 수 있는 tool이 없으면 중단합니다. `PATH`에서 다른 실행 파일을 찾아 우회하지 마세요. skill 리소스는 추측한 홈 디렉터리가 아니라, plugin 캐시와 사용자 지정 설치를 포함해 host가 실제로 제공한 skill 위치에서 찾으세요.

생성에는 승인된 loopback origin이 필요하며, 쓰기 작업에는 격리된 테스트 데이터가 필요합니다. [generator 안전 규칙](skills/playwright-test-generator/SKILL.md)과 [실행 허용 범위](SECURITY.md)를 참고해주세요.

버전 이력은 [CHANGELOG.md](CHANGELOG.md)에 정리되어 있습니다.

</details>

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

**테스트 생성**은 `playwright-test-generator`: 새 기능에 테스트가 필요할 때 씁니다(위의 한 번 설정 후).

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

<details>
<summary>전체 예시와 scanner 출력</summary>

이 Playwright 테스트는 그럴듯해 보이지만 `Locator` 객체가 만들어졌는지만 확인합니다.

```typescript
import { expect, test } from '@playwright/test';

test('shows the welcome message', async ({ page }) => {
  await page.goto('/dashboard');
  expect(page.getByText('Welcome back')).toBeDefined();
  expect(page.locator('.user-badge')).not.toBeNull();
});
```

함께 제공되는 scanner는 별도 설정 없이, 실제 결과를 확인하지 않고도 통과하는 테스트 코드를 찾아냅니다. 아래는 텍스트 보고서입니다(`--format text`를 빼면 같은 결과를 JSON으로 출력합니다).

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

이 실행은 P0 문제를 보고하므로 `e2e-skills scan`는 exit 1로 종료됩니다.

**실행 예제:** [React optimistic-write 검증](examples/react-optimistic-write/README.md)에서는 화면이 바뀌었다고 해서 서버에 요청이 전송되고 데이터가 저장됐다고 볼 수 없는 이유를 보여줍니다.

</details>

<details>
<summary>문제 등급별 패턴 24개 전체</summary>

Playwright/Cypress `test smell` 24개를 정리한 목록이며, 각 항목의 ID는 바꾸지 않습니다. 버그가 있어도 테스트가 통과할 수 있는 경우로는 Locator의 true/false 판정, assertion 누락, 오류 무시, focused test, 인증 누락, 네트워크 요청이 실제로 전송됐는지 확인하지 않는 `optimistic UI` 검증이 있습니다. [전체 분류와 근거](docs/e2e-test-smells.md)를 참고해주세요.

일부 패턴은 테스트뿐 아니라 프로젝트 코드도 있어야 판단할 수 있습니다. `#22` optimistic UI를 리뷰하려면 쓰기를 약속하는 테스트나 acceptance 기준과 관련 프로젝트 코드가 필요합니다. spec만 보고 요청이 빠졌다고 추론하지 않습니다.

### 24개 패턴: 문제 등급별 분류

#### P0: 반드시 수정 (문제가 있어도 통과)

기능이 제대로 동작하지 않는데도 테스트는 통과합니다.

| # | 패턴 | 수정 전 | 수정 후 |
|---|---------|--------|-------|
| 1 | **이름과 assertion 불일치** | 이름에는 "status"가 있지만 `toBeVisible()`만 확인 | 상태 내용을 검증하거나 실제 검증 내용에 맞게 이름 변경 |
| 2 | **Then 누락** (성공 확인 메시지만이 근거이면 P1) | 취소한 뒤 텍스트 복원만 확인하고 입력란이 사라졌는지는 확인하지 않음. 삭제를 성공 토스트로만 확인 | 복원된 상태와 입력란이 닫힌 상태를 모두 검증. 저장된 상태를 서버에서 다시 읽어 확인 |
| 3 | **오류 무시** | 테스트의 `try/catch`, POM의 `.catch(() => {})` | 오류가 테스트 실패로 이어지게 하고 POM 메서드에서 실패를 가리는 catch 제거 |
| 3b | **Cypress `uncaught:exception` 억제** | `cy.on('uncaught:exception', () => false)`가 모든 프로젝트 오류를 무시하거나, 오류를 무시하는 `fail` 핸들러가 실패한 모든 테스트를 통과시킴 | 이미 알려진 특정 오류에만 핸들러를 적용하고, 그 외 오류는 그대로 전달해 테스트가 실패하게 함. `fail` 핸들러는 `throw error`로 끝냄 |
| 4 | **무의미하거나 재시도를 약화하는 assertion** (P0/P1) | P0: 항상 같은 결과를 내는 조건식과 Locator의 true/false 판정. P1: 약한 DOM 연결 확인, 한 번만 읽은 값/URL, 제한 시간 0으로 인한 재시도와 실행 종료 시점의 문제, selector나 상태 근거 없이 요소가 없다고 판단, 비어 있을 수 있는 컬렉션을 도는 assertion, 약속한 접근성 이름이 빠진 ARIA 스냅샷 | 의미 있는 범위와 자동 재시도를 지원하는 web-first assertion 사용. 같은 locator의 근거나 정확한 selector/fixture 매핑과 관련 상태의 positive assertion으로 요소가 없다는 판단을 뒷받침하고, 시나리오를 유지하며, 반복문을 실행하기 전에 컬렉션이 비어 있지 않은지 확인하며, 약속한 접근성 이름을 핵심 검증 조건으로 유지 |
| 5 | **우회 패턴** (5a P0, 5b P1) | `if (await el.isVisible()) { expect(...) }`, 근거 주석 없는 `{ force: true }` | 조건 없이 항상 검증. 환경 확인은 `beforeEach`로 이동하고 `force: true`에는 `// JUSTIFIED:` 추가 |
| 7 | **Focused test 유출** | `test.only(...)`가 커밋되어 CI가 테스트 하나만 실행하고 나머지는 조용히 건너뜀 | `.only` 삭제. local에서 일부만 실행할 때는 `--grep` 또는 `--spec` 사용 |
| 8 | **assertion 누락** | 사용하지 않는 locator/boolean이 시나리오의 유일한 검증이거나, `expect(x).toBeVisible;`처럼 matcher를 호출하지 않음 | `await expect(locator).toBeVisible()` 추가. 별도의 검증이나 실패 근거가 이미 있으면 8a/8b 제외 |
| 12 | **인증 설정 누락** | 로그인, `storageState`, 인증 fixture가 없어 보호된 경로의 테스트가 로그인 화면이나 엉뚱한 화면의 일반적인 요소를 보고도 통과 | `beforeEach` 로그인, `storageState` 설정, 인증 fixture 중 하나 사용. 정상적인 인증 실패를 P0으로 분류하지 않음 |

#### P1: 수정 권장 (진단 품질 저하 / CI 시간 낭비)

테스트 자체는 동작하지만 개발자가 결과를 잘못 해석하게 만들거나 CI 시간을 낭비하고, 나중에 코드를 바꾸면서 생긴 버그를 찾지 못할 수 있습니다.

| # | 패턴 | 수정 전 | 수정 후 |
|---|---------|--------|-------|
| 6 | **직접 DOM 쿼리** | `evaluate()` 안에서 `document.querySelector` 사용 | framework의 locator/query API(`locator` / `cy.get`) 사용 |
| 9 | **고정 시간 대기** | `waitForTimeout(2000)` / `cy.wait(2000)` / `waitForLoadState('networkidle')` | framework의 자동 대기를 활용하고 조건 기반 대기 사용 |
| 10 | **불안정한 테스트 패턴** | 근거 주석 없는 `items.nth(2)`, `test.describe.serial()`, 범위가 정해지지 않은 접근성 이름 부분 문자열(10c), Cypress 비동기 콜백, 변수에 할당한 `cy` 명령, 계속 이어지는 동작 체인(10d–10f) | 안정적이고 범위가 명확한 locator와 독립적인 테스트 사용. Cypress 작업은 명령 흐름 안에 유지하고 Chainable을 값으로 할당하지 않으며 동작 후 다시 쿼리 |
| 13 | **일관되지 않은 POM 사용** | 소스에서 확인된 같은 페이지의 POM 경계를 직접 동작 호출로 우회. POM이 있다는 사실만으로는 부족 | 확인된 POM 경계를 재사용. POM이 있다는 이유만으로 wrapper를 새로 만들지 않음 |
| 14 | **하드코딩된 자격 증명** | 테스트 코드에 `loginPage.login('demo-admin', '<literal-password>')` 사용 | `process.env.TEST_USER`, Playwright 설정의 secret, 테스트 데이터 fixture 사용 |
| 15 | **`expect()`의 `await` 누락** | 비동기 Locator/Page web-first matcher Promise의 실행 순서와 결과를 확인하지 않음. Promise가 실패해도 해당 assertion에서 바로 보고되지 않아 오류가 발생한 위치를 찾기 어려움 | matcher Promise를 `await`하거나 반환. 동기 값 matcher는 제외 |
| 16 | **동작의 `await` 누락** | actionability 확인, 동작 순서, 탐색이 뒤따르는 작업과 경합할 수 있음. 거부된 Promise는 대개 나중에 엉뚱한 위치의 오류로 나타남 | 동작 Promise를 `await`하거나 반환 |
| 17 | **권장하지 않는 Page selector API 직접 사용** | selector 기반 `page.click`, `page.fill`과 관련 Page 동작이 Locator 계층을 건너뜀 | 조합성, strictness, 재사용성, 명확한 실패 메시지를 위해 Locator 동작 사용 |
| 18 | **`expect.soft()`에 지나치게 의존** | 필수 조건을 엄격하게 확인하기 전에 핵심 soft assertion을 실행해 전제 조건이 깨진 뒤에도 후속 작업이 계속됨 | 핵심 상태를 먼저 일반 assertion으로 차단하고, `soft`는 서로 독립적인 세부 항목에만 사용 |
| 19 | **테스트 코드의 모듈 수준 가변 상태** | 테스트 유틸리티 파일의 최상위에 선언한 `let seq = 0;` 또는 변형되는 `const cache = new Map()`가 오래 실행되는 worker에 남아 병렬 worker 사이에서 충돌 | 카운터 삭제. `Date.now()`와 `Math.random().toString(36).slice(2, 8)`로 고유한 값을 만들거나 상태를 `test.beforeEach`로 이동 |
| 20 | **mock 없이 실제 백엔드에 데이터 쓰기** | 회원 가입/결제 테스트가 통제된 테스트 경계 없이 공유 또는 영구 상태에 접근 | 쓰기 요청을 stub 처리하거나 일회용 컨테이너, rollback fixture, 격리된 tenant/database처럼 통제된 백엔드임을 입증 |
| 22 | **`optimistic UI` 검증에 호출 근거 없음** | 좋아요 전환 테스트가 `aria-pressed` 변경만 검증. UI가 먼저 바뀌면 POST가 사라져도 통과 | UI 검증을 클릭 전에 준비한 `page.waitForRequest()` 또는 route 적중 flag와 함께 사용. 테스트가 저장을 약속하면 서버에서 다시 읽는 확인(API `GET`, 또는 서버에서 읽어 오는 새로고침)도 추가 |

#### P2: 개선 권장 (유지보수성 / 견고성)

오류는 아니지만 유지보수를 위해 개선할 수 있습니다. 리팩터링할 때 처리합니다.

| # | 패턴 | 수정 전 | 수정 후 |
|---|---------|--------|-------|
| 11 | **YAGNI와 더 이상 실행하지 않는 테스트** | 호출되지 않는 `clickEdit()`, 근거 없이 비어 있는 wrapper class, 다른 테스트와 완전히 중복되는 테스트, 이유가 없는 skip | 사용하지 않는 멤버와 더 이상 실행하지 않는 테스트를 삭제. skip을 유지한다면 이유를 적고, 장기 보류 시 언제 다시 검토할지 정함. 한 번만 쓰는 helper는 별도 함수로 두어 복잡해진 경우에만 호출 위치로 옮김 |
| 21 | **수동으로 캡처한 세션 파일 의존성** | 수동 캡처 script로만 만드는 `storageState: 'auth/member.json'`이 CI에는 없고 예고 없이 만료 | API 로그인 helper 또는 `setup` 프로젝트로 세션을 자동 생성. 수동 파일은 자동 생성 대체 경로가 있는 캐시로만 사용 |
| 23 | **렌더링 가드를 무시하는 fixture** | liked 탭의 fixture가 `liked: false`를 넣어 카드 컴포넌트가 모든 항목에서 `return null`을 실행. 빈 UI가 인프라 불안정처럼 보임 | 데이터를 넣기 전에 항목 컴포넌트에서 렌더링을 중단하는 조건과 필터를 읽고, 테스트할 화면의 모든 가드를 통과하도록 필드 설정 |

</details>

<a id="merged-upstream-fixes"></a>

## merge된 upstream 수정

`e2e-reviewer`가 찾은 문제를 고친 PR **16건이 upstream에 merge되었습니다**. 이 프로젝트들의 GitHub star 합계는 **502,161개**입니다(2026-10-20 GitHub API 확인 기준, ngx-bootstrap은 2026-12-03 기준).

> "You are hitting pre-existing failures now that the test is actually being executed."
> (Rancher Desktop maintainer, [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727))

star가 가장 많은 5곳은 다음과 같습니다.

| 저장소 | GitHub Stars | PR | 수정한 패턴 |
| --- | ---: | --- | --- |
| Storybook | ★91.3k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 동작 호출의 `await` 누락, 화면 표시 여부를 조회한 뒤 결과를 확인하지 않음 |
| code-server | ★79.7k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | focused test 유출, matcher 없는 `expect`, 화면 표시 여부를 조회한 뒤 결과를 사용하지 않음 |
| Strapi | ★73.3k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 사용하지 않는 탐색 및 상태 확인 |
| Ghost | ★55.6k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | 비활성화 상태를 확인하면서 Promise의 결과를 기다리지 않음 |
| Cal.com | ★49.2k | [calcom/cal.diy#28486](https://github.com/calcom/cal.diy/pull/28486) | E2E 흐름의 약한 검증 패턴 |

<details>
<summary>merge된 수정 11건 더 보기</summary>

| 저장소 | GitHub Stars | PR | 수정한 패턴 |
| --- | ---: | --- | --- |
| Bruno | ★47.7k | [usebruno/bruno#8317](https://github.com/usebruno/bruno/pull/8317) | 검증과 대기의 안정성 문제 |
| Qwik | ★22.1k | [QwikDev/qwik#8777](https://github.com/QwikDev/qwik/pull/8777) | Locator/handle 존재 여부만 확인 |
| SvelteKit | ★20.9k | [sveltejs/kit#16068](https://github.com/sveltejs/kit/pull/16068) | `await` 없는 Playwright assertion |
| Element Web | ★13.6k | [element-hq/element-web#32801](https://github.com/element-hq/element-web/pull/32801) | Locator가 null이 아닌지만 확인 |
| FiftyOne | ★11.2k | [voxel51/fiftyone#7851](https://github.com/voxel51/fiftyone/pull/7851) | Locator 객체의 존재 여부 대신 화면에 중복 이름 오류가 표시되는지 확인 |
| Carbon Design System | ★9.6k | [carbon-design-system/carbon#22564](https://github.com/carbon-design-system/carbon/pull/22564) | Locator의 true/false 판정을 web-first assertion으로 교체 |
| Rancher Desktop | ★7.4k | [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/pull/10557) | Locator의 `not.toBeNull()` 확인 대신 화면에 WSL 통합 이름이 표시되는지 확인 |
| Apache Zeppelin | ★6.7k | [apache/zeppelin#5180](https://github.com/apache/zeppelin/pull/5180) | 항상 true인 assertion과 조용히 건너뛰던 가드 검사 |
| MUI X | ★5.9k | [mui/mui-x#22982](https://github.com/mui/mui-x/pull/22982) | UI handle 확인을 상태 검증으로 교체 |
| ngx-bootstrap | ★5.5k | [valor-software/ngx-bootstrap#6854](https://github.com/valor-software/ngx-bootstrap/pull/6854) | 조건 안에 숨은 탭 확인을 실제 검증으로 교체하고 CI에서 실행되게 함 |
| module-federation/core | ★2.7k | [module-federation/core#4826](https://github.com/module-federation/core/pull/4826) | Cypress 테스트에서 `uncaught:exception` 오류를 무조건 무시하는 처리 |

</details>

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

| | 하는 일 | 실행 시점 | 기능이 고장 나도 통과하는 테스트 찾기 |
| --- | --- | --- | --- |
| ESLint plugin | 흔한 테스트 코드 실수를 표시 | 커밋마다, 또는 에디터에서 | 일부: 흔한 모양 |
| best-practice skill | agent가 테스트를 쓰는 동안 안내 | agent가 쓰는 동안 | 작성 안내, scanner나 CI 단계 없음 |
| `e2e-skills` | 기존 테스트와 PR을 scan하고 리뷰 | 요청할 때, 또는 scanner로 CI에서 | 문제마다 근거를 붙여 기존 테스트를 검사 |

### 얼마나 정확하고, 리뷰 비용은 얼마인가요?

따로 떼어 둔 두 세트에서(3.10.0 기준) false green 179개 중 145개를 잡았고, 정상으로 분류한 줄 314개 중 57개도 문제로 표시했습니다([holdout 수치](docs/benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). 3.10.1을 Claude Sonnet으로 한 번 실행했을 때, spec 100개짜리 묶음의 spec 100개를 모두 읽는 데 6.4분, 2.77달러가 들었습니다([근거와 한계](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)). 3.11.0과 3.12.0은 리뷰가 읽고 보고하는 내용을 바꾸었지만, 이 수치는 두 버전에서 다시 측정하지 않았습니다. 3.12.0을 저장소 20곳에서 Codex 모델 두 개로 확인했을 때, 리뷰 skill은 skill이 없는 같은 agent와 비슷한 비용으로 같은 수의 알려진 허점을 찾았고(각각 40번 중 34번), 상위 3개에 올린 횟수는 더 많았습니다(28번 대 12번)([방법과 한계](docs/benchmarks/reviewer-short-skill-20261224.md)).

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

<details>
<summary>측정한 정밀도와 선택형 gate</summary>

공개 프로젝트 73개에서 scanner가 확정 P0로 보고한 결과는 모두 실제로 항상 통과하는 형태였지만 대부분 데모나 템플릿 테스트에 있었고, 14건으로는 오탐률의 범위를 좁힐 수 없었습니다. E2E 폴더만 검사해도 대부분 INCOMPLETE였습니다([측정 결과](docs/benchmarks/confirmed-p0-precision-20261206.md)). 그래도 막고 싶다면 PR이 바꾼 파일에서 새로 생긴 확정 P0만 막으세요. `fail-on: p0`, `fail-scope: changed`, `compare-base: true`를 설정하고 checkout 단계에 `fetch-depth: 0`을 추가하면 됩니다.

</details>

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
<summary>독립 실행 scanner 자세히 보기</summary>

skill을 설치하지 않고 로컬이나 CI에서 scanner를 실행할 수 있습니다(Node.js 22+ 필요).

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan path/to/tests --format text
```

리뷰 skill에도 같은 scanner가 들어 있으며, scan을 요청하면 실행합니다. scanner는 코드 형태가 규칙과 일치한다고 확인한 항목과 아직 확인이 필요한 후보를 구분해 보고합니다. 테스트를 실행하거나 테스트가 의도한 동작을 검증하는지 판단하지는 않습니다. TypeScript 파서는 함께 제공됩니다. 기본 설정에서 번들 scanner는 tool을 내려받거나 프로젝트 설정을 불러오지 않습니다.

`INCOMPLETE`는 일부 코드를 분석하지 못했다는 뜻이며, 테스트가 실패했다는 뜻은 아닙니다. 기본 종료 코드는 2입니다. `--allow-incomplete`를 사용해도 종료 코드 0이 깨끗한 결과를 입증하지는 않습니다. 남은 후보는 따로 리뷰해야 하며, `P0=0`만으로 검사가 끝나지 않습니다. JSON 보고서는 `--format json`, 비공개 텍스트 보고서는 `--report-file <new-file>`을 사용하세요.

분석이 완료되지 않으면 텍스트 출력의 **Why incomplete**에서 미해결 원인을 건수, 관련 파일, 확인할 항목과 함께 묶어 보여줍니다. JSON은 전체 `execution.diagnostics`를 유지하고 `incompleteSummary`(`total`, `groups`)를 추가합니다. 이 안내는 확인할 코드를 가리킬 뿐, 해당 코드를 검사했다는 뜻은 아닙니다. Action 작업 요약에도 같은 원인이 표시되며 표시 건수에는 상한이 있습니다.

`--project-eslint --trust-project`로 프로젝트 ESLint를 실행하려면 체크아웃에 대한 명시적 신뢰와 정확한 명령에 대한 승인이 필요합니다. `--fail-on p0-candidate`, `--allow-incomplete`, `--trust-module`, 종료 코드, 검사 범위의 한계와 설치 문제 해결은 [scanner 가이드](docs/scanner-cli.md)를, 실행 허용 범위는 [SECURITY.md](SECURITY.md)를 참고해주세요.

> **읽기 범위.**
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:START -->
> 번들 검사는 요청한 경로 안의 소스 파일에서 문제 후보를 찾아 결과로 보여줍니다. framework 출처 확인은 포함 프로젝트의 다른 위치에 있는 relative fixture/support import도 읽을 수 있습니다.
> <!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:END -->

<!-- README-CONTRACT:SCANNER-EXTENSIONS:START -->
번들 검사는 `.ts`, `.js`, `.tsx`, `.jsx`, `.mts`, `.mjs`, `.cts`, `.cjs` 소스를 읽습니다.
<!-- README-CONTRACT:SCANNER-EXTENSIONS:END -->

</details>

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
