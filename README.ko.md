<h1 align="center">E2E Skills</h1>

<p align="center"><strong>앱이 제대로 동작하지 않아도 통과하는 Playwright와 Cypress 테스트를 찾아 줍니다. AI가 쓴 테스트도 검사할 수 있습니다.</strong><br />이런 테스트를 <strong>false green</strong>이라고 합니다. E2E Skills에는 코딩 agent가 defect을 더 잘 잡는 테스트를 쓰도록 돕는 <code>CLAUDE.md</code>, <code>AGENTS.md</code>용 메모와 AI가 필요 없는 scanner, 선택해서 쓰는 skill 3개가 있습니다.</p>

<div align="center">
  <a href="docs/assets/false-green-demo.mp4"><img src="docs/assets/false-green-demo.webp" alt="테스트는 모두 통과하지만 앱은 제대로 동작하지 않습니다. 이어서 세 가지 사례가 나옵니다. Vaultwarden에서는 틀린 2단계 인증 코드로 로그인되고, slink에서는 로그아웃한 뒤에도 예전 토큰이 작동하며, Apache Superset에서는 쿼리가 틀린 결과를 돌려줍니다. 세 경우 모두 테스트는 통과했고, 우리가 보낸 테스트 수정이 merge됐습니다. 마지막에는 Storybook, code-server, Vaultwarden, Strapi, Ghost를 포함한 오픈소스 프로젝트 26곳에 테스트 수정 27건이 merge됐다고 나옵니다." width="100%" /></a>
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
<a href="README.md">English</a> | <strong>한국어</strong> | <a href="README.ja.md">日本語</a> | <a href="README.zh-cn.md">简体中文</a>
</p>

<!-- README-CANONICAL-REVISION: sha256=88fc75fceb93f05a80a9efefd145529c7b9a35efcc58be792632d98b377eff8e; bytes=exact-README.md-UTF-8; translation-quality=not-attested -->

**틀린 2FA 코드로도 로그인됐습니다. 로그아웃한 뒤에도 복사해 둔 세션 토큰이 살아 있었습니다. 그런데도 테스트는 모두 통과했습니다.** 오픈소스 프로젝트 두 곳의 로컬 복사본에서 기능이 잘못 동작하도록 일부러 바꿔 확인한 결과이며, 강화한 테스트는 두 곳 모두 merge됐습니다. ([어떤 기능을 바꿨는지 보기](#기능이-제대로-동작하지-않아도-통과하는-테스트-사례))

`e2e-skills`는 Playwright와 Cypress E2E 테스트를 위한 오픈소스 toolkit입니다. skill은 Claude Code와 Codex에서 검증했으며, skills CLI로 다른 코딩 agent 50개 이상에도 설치할 수 있습니다.

- **메모를 넣으면 agent가 쓴 테스트가 defect을 더 많이 잡습니다.** 작은 오픈소스 앱 3개의 기능 6개에 defect 58개를 넣어 측정했더니 검출률이 61.5%에서 76.1%로 올랐습니다. defect의 절반은 오류 처리 경로에 있었고, 검출률 상승은 거의 모두 여기서 나왔습니다. ([측정 방법과 한계](docs/benchmarks/memo-real-apps-20270102.md))
- **scanner에는 AI가 필요 없습니다.** 실패할 수 없는 검사를 로컬이나 CI에서 찾아 주고, 같은 코드에는 같은 결과를 냅니다.
- **오픈소스 E2E 테스트에서 의심 사례 248건을 골라 조사한 결과, 241건이 false green으로 확인됐습니다.** 이 중 5건은 테스트가 실행되도록 먼저 고쳐야 했습니다. ([검증 방법 보기](docs/roadmap.md#suspected-cases))
- **흔합니다.** 공개 저장소 998곳을 조사했더니 8.3%에 로그인, 결제, 데이터 삭제 같은 핵심 흐름의 false-green 테스트가 있었습니다. ([측정 방법](docs/benchmarks/false-green-evidence-20261127.md#1-prevalence-sweep))
- **오픈소스 프로젝트에서 수정안을 받아들였습니다.** Storybook, code-server, Apache Superset, Strapi, Vaultwarden 등에 우리 리뷰에서 나온 테스트 수정 27건이 merge됐습니다. ([자세히](#merged-upstream-fixes))
- **직접 만든 lint 규칙이 `eslint-plugin-playwright`와 `eslint-plugin-cypress`에 들어갔습니다.** Playwright용 `no-unnecessary-assertions`는 절대 실패할 수 없는 검사를 잡아내며, 권장 설정에서 기본으로 켜집니다. ([#470](https://github.com/mskelton/eslint-plugin-playwright/pull/470)) 같은 이름의 Cypress 규칙은 직접 켜서 쓸 수 있습니다. ([#400](https://github.com/cypress-io/eslint-plugin-cypress/pull/400))

## 코딩 agent에 메모 추가하기

[테스트 작성 메모](docs/test-authoring-memo.md#the-memo)는 `CLAUDE.md`나 `AGENTS.md`에 넣는 200단어 정도의 영어 글입니다. 서버가 요청을 거부하는 상황도 테스트하고, 앱 코드를 바꾸거나 검사를 약하게 만들어 실패한 테스트를 통과시키지 말라고 알려 줍니다. 프로젝트 루트에서 사용하는 agent에 맞는 명령을 실행하거나(Node.js 22 이상) 내용을 직접 복사하세요. 구분용 주석으로 감싼 블록 하나만 추가하고 파일의 나머지 내용은 그대로 둡니다. `--dry-run`을 붙이면 바뀔 내용을 먼저 볼 수 있습니다.

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host claude --project . --memo
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills guidance --host codex --project . --memo
```

작은 앱에 버그를 넣고 실패한 테스트를 고쳐 달라고 했더니 Playwright healer는 Claude와 Codex 모두 16번 중 16번 앱 코드를 바꿨습니다. 버그는 고쳐졌지만 요청하지 않은 변경이었습니다. 메모에 있는 실패 처리 규칙의 이전 문구를 넣자 16번 중 Claude 0번, Codex 1번으로 줄었습니다. ([측정](docs/test-authoring-memo.md#failure-handling))

## 명령 하나로 Playwright와 Cypress 테스트 점검하기

Node.js 22 이상이면 별도 설치 없이 프로젝트 루트에서 다음 명령을 실행할 수 있습니다. scanner는 파일을 바꾸거나 테스트를 실행하지 않고 코드만 읽습니다. 검사 시간은 테스트 규모에 따라 달라집니다.

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.14.0 e2e-skills scan tests/ --format text
```

scanner는 확인된 문제를 먼저 표시하고 검토가 필요한 후보를 이어서 보여 줍니다. 문제가 나오지 않아도 테스트가 버그를 잡는다는 뜻은 아닙니다. 애초에 쓰지 않은 검증은 scanner가 찾지 못합니다. `tests/`를 프로젝트의 E2E 폴더 경로로 바꾸세요. ([scanner 가이드](docs/scanner-cli.md))

## Claude Code와 Codex에 skill 설치하기

skill은 선택 사항입니다. scanner와 메모는 skill 없이도 쓸 수 있습니다. 평소 쓰는 말로 리뷰, 수정, 테스트 작성을 맡기고 싶을 때 설치하세요.

```bash
npx --yes skills@1.12.2 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a claude-code
npx --yes skills@1.12.2 add voidmatcha/e2e-skills#v3.14.0 --skill '*' -g -a codex
```

또는 코딩 agent에게 다음과 같이 요청하세요.

```text
Read https://github.com/voidmatcha/e2e-skills/blob/v3.14.0/SETUP.md, set up e2e-skills, then review my E2E tests.
```

설치하면 바로 테스트를 리뷰하고 실패한 테스트를 고칠 수 있습니다. (Node.js 22.20 이상) 다른 agent에 설치하거나 plugin으로 설치하는 방법은 [설치 가이드](docs/installation.md)를 참고해 주세요.

<!-- Talk slide cover; source: https://voidmatcha.art/decks/green-isnt-proof-v311/slide01.jpg -->
<p align="center">
  <a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">
    <img src="docs/assets/react-day-berlin-2026.jpg" alt="React Day Berlin 2026: Green Isn’t Proof: Verifying AI-Generated React E2E Tests, by Yongjae Lee" width="640" />
  </a>
  <br />
  <sub><a href="https://gitnation.com/contents/green-isnt-proof-verifying-ai-generated-react-e2e-tests">React Day Berlin 2026 발표</a><br /><a href="https://voidmatcha.art/talks/react-day-berlin-2026-en">Green Isn’t Proof: Verifying AI-Generated React E2E Tests</a></sub>
</p>

<p align="center"><a href="https://www.kimi.ai/resources/software-testing-skills"><img src="docs/assets/kimi-software-testing-skills.png" alt="Kimi 소프트웨어 테스트 안내 글의 오픈소스 skill 표에 실린 e2e-skills. 옆에 Featured by Kimi라고 적혀 있습니다." width="100%" /></a></p>

<p align="center">
  <sub>Kimi 가이드 “AI Software Testing Skills for Smarter QA Automation”에 소개되었습니다.</sub>
</p>

## E2E 테스트 리뷰, 수정, 생성

새 agent 세션을 열고 평소 쓰는 말로 요청하세요.

**테스트 리뷰**에는 `e2e-reviewer`를 쓰세요. PR을 올리기 전이나 agent가 테스트를 작성한 뒤에 유용합니다.

```text
Review my Playwright tests in tests/e2e with e2e-reviewer.
```

PR 하나나 폴더 하나부터 검토하세요. 프롬프트에 범위를 지정하면 리뷰 시간과 비용을 줄일 수 있습니다. 문제마다 `file:line`, 테스트가 놓칠 기능 오류, 수정안이 나옵니다. 작은 앱으로 먼저 해 보려면 [로그아웃 데모](examples/logout-demo/README.md)를 쓰세요.

CI나 로컬에서 **실패한 테스트를 고칠 때**는 `e2e-debugger`를 쓰세요.

```text
This test is failing, fix it.
```

**Playwright 테스트를 생성할 때**는 `playwright-test-generator`를 쓰세요. 실행 중인 앱을 실제 브라우저로 여는 Playwright 공식 agent를 이용합니다. [프로젝트마다 한 번만 설정](docs/installation.md#manual-generator-setup)한 뒤, 로컬에서 앱을 켜고 이렇게 요청하세요.

```text
Generate Playwright E2E coverage for apps/web/e2e.
```

## 기능이 제대로 동작하지 않아도 통과하는 테스트 사례

<p align="center"><a href="docs/assets/false-green-clay.mp4"><img src="docs/assets/false-green-clay.webp" alt="찰흙 애니메이션. 테스트를 나타내는 로봇이 금고 벽을 보며 초록색 체크 표시를 들고 있습니다. 카메라가 돌면 벽이 중간에 끊겨 있습니다. 버그들이 벽을 돌아 들어가 금화를 가져가는 동안에도 로봇은 계속 초록색 표시를 들고 있습니다. 테스트를 고치자 로봇이 돌아서서 빨간색 X 표시를 들고, 버그들은 달아납니다. 끊긴 벽이 메워지고 표시는 다시 초록색이 됩니다." width="100%" /></a></p>

로컬 복사본에서 아래 기능이 잘못 동작하도록 하나씩 일부러 바꿨습니다. 원래 테스트는 그대로 통과했습니다.

| 잘못 동작하게 바꾼 기능 | 테스트 결과 | 수정 |
| --- | --- | --- |
| 2단계 인증이 **틀린 코드**를 받아 줌 | ✅ 통과 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merge됨) |
| 비밀번호로 보호한 공유 링크가 **틀린 비밀번호**로 열림 | ✅ 통과 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merge됨) |
| 삭제한 비상 연락처가 **여전히 금고 접근을 요청할 수 있음** | ✅ 통과 | [Vaultwarden](https://github.com/dani-garcia/vaultwarden/pull/8140) (merge됨) |
| 로그아웃한 뒤에도 **예전 세션 토큰이 계속 작동함** | ✅ 통과 | [slink](https://github.com/andrii-kryvoviaz/slink/pull/261) (merge됨) |

나중에 이 기능들이 제대로 동작하지 않게 되어도 테스트는 알려 주지 않습니다. 로그아웃 테스트는 이렇게 고쳤습니다. (코드 일부 생략)

```diff
  await logOut(page);
  // 전: 로그아웃하면 이 브라우저의 쿠키가 지워지므로, 서버가 세션을 끝내지 않아도 통과합니다.
  await page.goto('/profile');
  await expect(page).toHaveURL(/login/);
+ // 후: 예전 토큰이 아직 작동하는지 서버에 물어봅니다.
+ const res = await request.post('/api/auth/refresh', { data: { refresh_token: oldToken } });
+ expect(res.status()).toBe(400);
```

아예 실패할 수 없는 테스트도 있습니다. (식별자 변경)

```ts
// 항상 참입니다. Locator 객체는 언제나 있습니다.
expect(page.getByText('Welcome back')).toBeDefined();

// URL을 받았을 때만 토큰을 검사합니다. 지금 코드로는 URL을 받는 일이 없습니다.
if (signedUrl) expect(new URL(signedUrl).searchParams.get('token')).toBe(SCOPED_TOKEN);

// "메일이 발송되지 않았다"는 검사입니다. catch가 실패하는 expect까지 삼킵니다.
try { await findMail({ to: user.email }); expect(false).toBeTruthy(); } catch {}
```

scanner는 두 번째 예시처럼 코드만으로 판단할 수 있는 패턴을 찾습니다. 첫 번째 예시는 관련 구현까지 읽고 다음 질문을 던져야 알 수 있습니다. 서버가 아무 작업도 하지 않고 성공 응답만 보내도 이 테스트는 통과합니까? 어떤 코딩 agent에게도 물어볼 수 있는 질문이며, `e2e-reviewer`는 이 질문을 중심으로 만들었습니다.

목록에는 이런 패턴 24개가 있습니다. ([목록](docs/e2e-test-smells.md))

[React optimistic write 예제](examples/react-optimistic-write/README.md)에서는 optimistic UI를 검사할 때 요청과 저장된 상태까지 확인해야 하는 이유를 볼 수 있습니다.

## skill별 역할

| 하고 싶은 일 | skill | 결과 | 작동 방식 |
| --- | --- | --- | --- |
| Playwright, Cypress 테스트나 PR 리뷰 | [`e2e-reviewer`](skills/e2e-reviewer/SKILL.md) | 피해가 큰 순서로 정리한 문제와 테스트가 놓칠 기능 오류, 수정안 | 기본은 읽기만 합니다. 요청할 때만 수정을 적용합니다 |
| 실패하거나 flaky한 테스트 수정 | [`e2e-debugger`](skills/e2e-debugger/SKILL.md) | 원인(FLAKY, APP-REGRESSION, TEST-DEFECT-FIXED, ENV, UNCLEAR)을 알려 줍니다. 테스트 자체의 defect이 확인되면 테스트만 안전하게 수정합니다. 테스트가 flaky하면 검토할 수정안을 제시합니다 | 자동 재시도를 끄고 테스트를 3번 다시 실행합니다. 제품 코드를 고치거나 assertion을 약하게 만드는 일은 절대 하지 않습니다 |
| Playwright 테스트 생성 | [`playwright-test-generator`](skills/playwright-test-generator/SKILL.md) | 실제 화면을 보고 만든 spec, scanner 검사와 실행 결과 포함 | 승인된 로컬 주소를 브라우저로 열고 테스트 파일을 씁니다 |
| agent 없이 검사 | `e2e-skills scan` | 확인된 문제와 검토할 후보 (대상 프로젝트의 패키지 설치 불필요) | 읽기만 합니다 |

scanner 결과에서 P0은 기능이 제대로 동작하지 않아도 테스트가 통과할 수 있는 문제, P1은 안정성이나 원인 파악 문제, P2는 유지보수 문제입니다.

<a id="merged-upstream-fixes"></a>

## upstream에 merge된 테스트 수정 사례

`e2e-skills`를 쓴 리뷰와 maintainer가 직접 한 리뷰를 바탕으로 작성한 PR **27건이 upstream에 merge됐습니다**. 해당 프로젝트의 GitHub star는 2027-01-02 기준 총 **718,010개**입니다. (GitHub API 집계)

[Apache Airflow #79841](https://github.com/apache/airflow/pull/79841)에서는 변수 값이 잘못 저장되고 설명이 사라져도 가져오기 테스트가 통과했습니다. 이제 API로 값과 설명을 다시 읽어 확인합니다.

> "You are hitting pre-existing failures now that the test is actually being executed."
> (Rancher Desktop maintainer, [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/issues/10557#issuecomment-4879976727))

star가 가장 많은 5곳은 다음과 같습니다.

| 저장소 | GitHub Stars | PR | 수정한 패턴 |
| --- | ---: | --- | --- |
| Storybook | ★92.1k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Playwright 동작 호출의 `await` 누락, 화면 표시 여부를 조회한 뒤 결과를 확인하지 않음 |
| code-server | ★80.2k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | focused test가 코드에 남아 있음, matcher 없는 `expect`, 화면 표시 여부를 조회한 뒤 결과를 사용하지 않음 |
| Apache Superset | ★76.2k | [apache/superset#48853](https://github.com/apache/superset/pull/48853) | 필터 drawer 테스트가 스킵되거나, 아무 drawer나 열려 있어도 통과함 |
| Strapi | ★73.7k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | 페이지 이동과 상태 확인 결과를 사용하지 않음 |
| Vaultwarden | ★73.7k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | 틀린 비밀번호와 코드, 복구 후 로그인, 삭제한 연락처를 서버 기준으로 확인하지 않음 |

[전체 기여 기록](docs/roadmap.md#merged)을 참고해 주세요.

## 측정 방법

- **정답을 먼저 만듭니다.** 기능이 잘못 동작하도록 일부러 바꾼 뒤, 테스트나 리뷰가 그것을 잡는지 봅니다.
- **실행할 수 있으면 실행합니다.** 메모 결과는 모델의 의견이 아니라, 잘못 동작하게 바꾼 앱에서 테스트를 돌려 얻었습니다.
- **조건을 가리고 채점합니다.** 모델의 판단이 필요할 때는 두 모델이 어느 조건의 결과인지 모른 채 보고된 문제를 하나씩 채점합니다.
- **기준을 먼저 정합니다.** 본 실행 전에 통과 기준을 고정합니다.
- **기대에 못 미친 결과도 공개합니다.** 아래 측정 기록에는 기대한 만큼 나오지 않은 결과도 들어 있습니다.

측정 기록(영어): [메모](docs/benchmarks/memo-real-apps-20270102.md), [리뷰 skill](docs/benchmarks/reviewer-minimal-20270102.md), [오픈소스의 false green](docs/benchmarks/false-green-evidence-20261127.md)

## 자주 묻는 질문

### false-green 테스트란 무엇인가요?

false-green 테스트는 확인하려던 기능이 제대로 동작하지 않아도 통과합니다. 예를 들어 로그아웃 뒤에 “로그아웃했습니다”라는 문구만 확인하면 기존 세션으로 계정에 계속 접근할 수 있어도 테스트가 통과합니다. 기존 세션으로 다시 요청했을 때 서버가 거부하는지까지 확인하세요.

### 통과하지만 아무것도 검사하지 않는 Playwright, Cypress 테스트는 어떻게 찾나요?

위의 scanner로 먼저 빠르게 기계적으로 검사하고, 쓰던 코딩 agent나 `e2e-reviewer`에게 spec 폴더 리뷰를 맡기면 됩니다. scanner는 Locator가 참인지만 보는 검사나 `if` 안에 숨은 assertion 같은 코드 형태를 찾고, agent는 테스트와 주변 코드를 읽어 실제 문제인지 판단합니다.

<details>
<summary>리뷰 범위와 실행 안전 조건 자세히 보기</summary>

<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->
`e2e-reviewer`는 테스트를 하나씩 읽고 기능이 아무 일도 하지 않아도 통과하는지 따진 뒤, 피해가 큰 순서로 문제를 보고합니다. 독립 실행 `e2e-skills scan` scanner는 목록에 있는 패턴 24개 중 정해진 규칙으로 판별할 수 있는 것을 빠르게 검사합니다. 코드 형태가 규칙과 일치한다고 확인한 P0/P1/P2 항목과 아직 확인이 필요한 후보를 구분해 보고합니다. reviewer는 이 scanner를 실행하지 않으므로 scan은 따로 요청하세요. scan 결과의 `INCOMPLETE`는 코드 일부를 분석하지 못했다는 뜻이므로, 그 부분도 리뷰하세요.

npm 패키지에 든 실험적 기능인 assertion mutation과 앱 fault probe는 사용자가 저장소를 신뢰하고 환경 변수와 플래그를 포함한 정확한 명령을 승인한 뒤에만 대상 프로젝트에서 불러오는 코드를 실행합니다. generator는 reviewer scanner로 검사한 뒤 승인된 프로젝트 테스트 명령으로 자신이 작성한 spec만 실행합니다.

<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->

</details>

### ESLint plugin, Playwright best-practice skill과 무엇이 다른가요?

함께 쓰세요. ESLint plugin은 커밋마다 흔한 테스트 코드 실수를 표시하고, best-practice skill은 agent가 테스트를 쓰는 과정을 안내합니다. `e2e-skills`는 Playwright 공식 agent가 만든 테스트를 포함해 이미 있는 테스트를 검사합니다. scanner는 CI에서도 돌고, reviewer는 문제마다 근거를 붙입니다. ([측정 결과](docs/faq.md#how-is-this-different-from-eslint-plugin-playwright-and-eslint-plugin-cypress))

### 얼마나 정확하고, 리뷰 비용은 얼마인가요?

리뷰 skill의 추가 효과는 확인하지 못했습니다. 최근 측정에서 평범한 한 문장으로 리뷰를 맡겼을 때 일부러 만든 허점 43개의 발견율은 skill이 있으면 68.2%, 없으면 62.0%였고, 차이의 95% 구간이 0에서 시작해, 차이가 없을 가능성도 있습니다. ([측정 방법과 한계](docs/benchmarks/reviewer-minimal-20270102.md)) Claude의 리뷰 비용은 skill이 있을 때 17% 더 들었습니다.

scanner는 모델을 쓰지 않아 모델 비용이 없습니다. 토큰 사용량과 더 큰 테스트 묶음, 이전 구성에서 얻은 결과는 [FAQ](docs/faq.md#how-accurate-is-it-and-what-does-a-review-cost)에 있습니다. (영어)

### 테스트를 실행하거나 코드를 바꾸나요?

reviewer는 기본적으로 읽기만 합니다. debugger는 테스트 파일만 고칩니다. 이미 실행을 요청하거나 승인한 경우가 아니라면, 실행할 정확한 테스트 명령을 보여 주고 실행 전에 한 번 확인을 받습니다. generator는 자신이 쓴 spec만 실행합니다. ([자세히 보기](docs/faq.md#does-it-run-my-tests-or-change-my-code), [보안](SECURITY.md))

**더 많은 질문**(영어): [`CLAUDE.md`나 `AGENTS.md`에 적을 Playwright 테스트 규칙](docs/faq.md#what-should-i-put-in-claudemd-or-agentsmd-for-playwright-tests), [AI가 쓴 테스트 리뷰하기](docs/review-ai-generated-e2e-tests.md), [내 테스트가 버그를 잡는지 확인하기](docs/do-my-e2e-tests-catch-bugs.md), [Playwright의 mutation testing](docs/do-my-e2e-tests-catch-bugs.md#is-this-mutation-testing), [항상 통과하는 테스트를 잡는 linter](docs/faq.md#is-there-a-linter-for-tests-that-always-pass), [AI agent로 flaky 테스트 debugging하기](docs/debug-flaky-e2e-tests-with-ai-agent.md), [Claude Code와 Codex용 skill 비교](docs/claude-code-codex-skills-for-playwright-cypress.md), [FAQ](docs/faq.md), [전체 문서, 안내서, 발표](docs/README.md)

## GitHub Actions에서 scanner 실행하기

기존 CI를 막지 않고 바로 붙일 수 있습니다. 발견된 문제와 후보는 job summary에 나옵니다.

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

`path`는 저장소 루트가 아니라 실제 E2E 폴더로 지정하고, 예제, 데모, 템플릿 폴더는 빼 주세요. action은 대상 프로젝트를 실행하지 않습니다. GitHub Marketplace에도 [E2E Skills static scan](https://github.com/marketplace/actions/e2e-skills-static-scan)으로 등록되어 있습니다. ([입력값과 동작](docs/github-action.md))

## 지원 환경

macOS와 Linux를 지원합니다. Windows에서는 호환되는 WSL 배포판을 쓰고 프로젝트를 WSL 파일 시스템 안에 두세요. ([플랫폼별 참고 사항](docs/installation.md))

## 기여

버그 제보, 오탐을 막는 규칙, 새 패턴, 번역 모두 환영합니다. 설정 방법과 검증 요구사항은 [CONTRIBUTING.md](CONTRIBUTING.md)를 참고해 주세요.

## 라이선스

Apache-2.0 &copy; [voidmatcha](https://github.com/voidmatcha). 라이선스 조건을 지키면 상업적 용도를 포함해 자유롭게 쓸 수 있습니다. [LICENSE](LICENSE)와 [NOTICE](NOTICE)를 참고해 주세요. 일부 벤치마크 기록에는 Playwright 공식 agent 정의(Apache-2.0, Microsoft)가 인용되어 있습니다. Playwright는 Microsoft Corporation의 상표이며, 이 프로젝트는 Microsoft와 제휴하거나 보증을 받은 관계가 아닙니다.
