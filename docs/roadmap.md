# Upstream contributions

Pull requests that fix tests in open-source projects, and what happened to them. They show that maintainers accepted specific fixes. They are cases we chose, not a measure of how accurate the skills are. Merged and in-review lists and star counts were checked against GitHub on 2027-01-02.

## Cadence and status

- **Merged:** 27 upstream PRs accepted in real projects.
- **In review:** 10 active/open upstream PRs.
- **Suspected cases:** over 350 identified, 248 investigated and 241 confirmed ([what they are](#suspected-cases)).

This list is kept by hand and leaves out some pull requests, such as those that closed without a merge. Two lint rules are counted separately: `no-unnecessary-assertions` in [eslint-plugin-playwright](https://github.com/mskelton/eslint-plugin-playwright/pull/470) and in [eslint-plugin-cypress](https://github.com/cypress-io/eslint-plugin-cypress/pull/400).

## Merged

Selected merged PRs below are sorted roughly by repository recognition, not chronology.

| Repository | ★ | PR | What it fixed | Lesson |
|------------|----|----|---------------|--------|
| Storybook | ★92.1k | [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) | Missing `await` on `fill()` / `blur()`, discarded `isVisible()` checks | Playwright promises must be awaited, and `isVisible()` is a point-in-time query, not a web-first assertion. |
| code-server | ★80.2k | [coder/code-server#7845](https://github.com/coder/code-server/pull/7845) | `it.only` silently skipped tests for months, plus matcher-less `expect()`, dangling locators, and one-shot visibility reads | Focused-test leaks remove coverage without failing CI; weak checks hide inside the green suite. |
| Apache Superset | ★76.2k | [apache/superset#48853](https://github.com/apache/superset/pull/48853) | Both mobile filter tests skipped because the sample dashboard had no filters, and the drawer check accepted any open drawer | Use data that has the feature, and check the drawer's contents, not just that something opened. |
| Apache Superset | ★76.2k | [apache/superset#49111](https://github.com/apache/superset/pull/49111) | SQL Lab tests checked the column headers but not the values, so a wrong query result passed | Check the value a query returns, not only its header. |
| Strapi | ★73.7k | [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) | Discarded `isVisible()` / `isHidden()` / `isEnabled()` reads and unawaited clicks | Discarded boolean reads assert nothing, even when they look like the test's main contract. |
| Vaultwarden | ★73.7k | [dani-garcia/vaultwarden#8140](https://github.com/dani-garcia/vaultwarden/pull/8140) | Wrong Send password, wrong authenticator code, recovery-code login and a removed emergency contact were not checked against the server | For a security feature, test the refusal as well as the success. |
| Ghost | ★56.1k | [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712) | Promise-valued disabled-state checks passed without proving button state | Async state checks need awaited web-first assertions. |
| Apache Airflow | ★48.1k | [apache/airflow#79841](https://github.com/apache/airflow/pull/79841) | Import listed the keys even when it stored the wrong values and dropped descriptions | Read each imported variable back through the API and compare its value and description. |
| Cal.com | ★51.2k | [calcom/cal.diy#28486](https://github.com/calcom/cal.diy/pull/28486) | Weak assertions and hard waits in E2E tests | Replacing timing sleeps with web-first checks makes the test fail on real regressions. |
| Bruno | ★49.2k | [usebruno/bruno#8317](https://github.com/usebruno/bruno/pull/8317) | WebSocket visibility assertion was not awaited | Floating assertions race later work and normally surface rejection with degraded attribution. |
| Qwik | ★22.1k | [QwikDev/qwik#8777](https://github.com/QwikDev/qwik/pull/8777) | Discarded assertion promises, `toBeDefined()` on locators, and bare locators | Locators are handles; only awaited web-first matchers prove rendered state. |
| SvelteKit | ★21.0k | [sveltejs/kit#16068](https://github.com/sveltejs/kit/pull/16068) | Floating web-first assertions | Missing `await` leaves the assertion Promise outside the test's intended sequence and can degrade failure attribution. |
| Element Web | ★13.7k | [element-hq/element-web#32801](https://github.com/element-hq/element-web/pull/32801) | Always-passing assertions, unawaited checks, `toBeAttached()` misuse, dead code | Static review can find tests that pass while proving nothing in large E2E suites. |
| FiftyOne | ★11.5k | [voxel51/fiftyone#7851](https://github.com/voxel51/fiftyone/pull/7851) | Duplicate-name error asserted via locator definition instead of visible UI state | A defined locator proves nothing; assert the error the user actually sees. |
| Carbon Design System | ★9.7k | [carbon-design-system/carbon#22564](https://github.com/carbon-design-system/carbon/pull/22564) | `expect(locator).toBeTruthy()` used as CSS-state verification | Locator truthiness never proves an element exists or is visible. |
| Headlamp | ★7.9k | [kubernetes-sigs/headlamp#9819](https://github.com/kubernetes-sigs/headlamp/pull/9819) | The next-page test checked only the pagination caption, so it passed while the table still showed the first page | Check that the rows change, not only the caption. |
| Rancher Desktop | ★7.5k | [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/pull/10557) | `getByText(...).not.toBeNull()` checks replaced with web-first visible assertions for the WSL integration names | A Locator is never `null`; assert the names are actually visible to the user. |
| MUI X | ★5.9k | [mui/mui-x#22982](https://github.com/mui/mui-x/pull/22982) | Always-true Locator null check replaced with a real date-time cell edit assertion | Locator objects are never `null`; assert user-visible state instead. |
| Apache Zeppelin | ★6.7k | [apache/zeppelin#5180](https://github.com/apache/zeppelin/pull/5180) | `toBeGreaterThanOrEqual(0)` and `toBeAttached()` on static elements always passed; `if (isVisible) { expect() }` silently skipped | An assertion that cannot fail is not coverage, and a guarded assertion removes coverage without failing. |
| ngx-bootstrap | ★5.5k | [valor-software/ngx-bootstrap#6854](https://github.com/valor-software/ngx-bootstrap/pull/6854) | Guarded tab-presence checks replaced with real assertions; the spec moved into the docs e2e project so CI runs it (maintainer follow-up to #6820, original commit kept) | A guarded assertion that never runs is not coverage, and a spec no runner picks up proves nothing. |
| module-federation/core | ★2.7k | [module-federation/core#4826](https://github.com/module-federation/core/pull/4826) | Redundant blanket `uncaught:exception` suppression removed from a Cypress spec | Blanket exception handlers swallow real app errors; suppress only the specific expected error, with a comment. |
| slink | ★1.6k | [andrii-kryvoviaz/slink#261](https://github.com/andrii-kryvoviaz/slink/pull/261) | The logout test passed even when the refresh token was never revoked | Logout clears the browser's cookies, so ask the server whether the old token still works. |
| Apache StreamPipes | ★0.8k | [apache/streampipes#5402](https://github.com/apache/streampipes/pull/5402) | The disable test never checked that the notification had appeared first | An absence check needs proof that the thing was present before. |
| Platform Collective | ★0.2k | [Platform-Collective/platform#153](https://github.com/Platform-Collective/platform/pull/153) | `expect(locator).toBeDefined()` checks in the recruiting tests replaced with `toBeVisible()` | A Locator object is always defined. Ported from our hcengineering/platform PR 10922, with the original commit and author kept. |
| Tidarr | ★0.8k | [cstaelen/tidarr#983](https://github.com/cstaelen/tidarr/pull/983) | The wrong-password test answered the sign-in request itself with a 401, so it passed even if the server accepted any password | Let the server refuse the wrong password; a mocked refusal only tests the error message. |
| Apache SkyWalking Horizon UI | ★28 | [apache/skywalking-horizon-ui#231](https://github.com/apache/skywalking-horizon-ui/pull/231) | A comparison test counted requests without requiring a successful one for the pinned service; a failed save confirmation was swallowed | Count successful results for the thing under test, and never swallow a failing assertion. |
| Enoiko | ★21 | [Enoiko/enoiko#158](https://github.com/Enoiko/enoiko/pull/158) | Password reset checked that the dialog closed, not that the new password works | Sign in with the new password. Ported by its maintainer from our OxiCloud PR 1023, with the original author kept. |

## In review

| Repository | ★ | PR | Status | Anti-pattern family |
|------------|----|----|--------|---------------------|
| Apache Airflow | ★48.1k | [apache/airflow#80324](https://github.com/apache/airflow/pull/80324) | Open | The pool tests could miss a pool that was never deleted and a missing usage bar. |
| TanStack Router | ★15.5k | [TanStack/router#7616](https://github.com/TanStack/router/pull/7616) | Open | Always-passing E2E assertions and missing awaits. |
| Rocket.Chat | ★47.0k | [RocketChat/Rocket.Chat#41792](https://github.com/RocketChat/Rocket.Chat/pull/41792) | Open | Imported users and rooms were never asserted in the import e2e tests. |
| Cal.com | ★51.2k | [calcom/cal.diy#30807](https://github.com/calcom/cal.diy/pull/30807) | Open | The change-password test ended at the 200 response; it now signs in with the new password. |
| Payload | ★46.4k | [payloadcms/payload#20479](https://github.com/payloadcms/payload/pull/20479) | Open | Bulk delete checked how many rows were left, not which ones. |
| Mission Control | ★6.6k | [builderz-labs/mission-control#1049](https://github.com/builderz-labs/mission-control/pull/1049) | Open | A test named for a 409 also accepted a 200. |
| Kan | ★6.2k | [kanbn/kan#896](https://github.com/kanbn/kan/pull/896) | Open | Removing a member checked the list, not that access ended. |
| Apache HBase | ★5.6k | [apache/hbase#9005](https://github.com/apache/hbase/pull/9005) | Open | Website navigation and sidebar tests lacked assertions. |
| OxiCloud | ★3.9k | [AtalayaLabs/OxiCloud#1023](https://github.com/AtalayaLabs/OxiCloud/pull/1023) | Open | Password reset checked that the dialog closed, not that the new password works. |
| PwnDoc | ★3.0k | [pwndoc/pwndoc#777](https://github.com/pwndoc/pwndoc/pull/777) | Open | Disabling an account checked the success message, not the stored state. |

## Suspected cases

On 2026-12-24 we counted over 350 suspected false greens in end-to-end tests across more than 270 open source projects. Each row says what would go unnoticed. Counts are rounded, and each case is in one row.

| What could break unnoticed | Cases | For example |
|---|---:|---|
| Sign-out and sessions | about 110 | Sign-out never reaches the server, so a copied session keeps working |
| Passwords and two-factor sign-in | about 75 | A changed password is never saved, so the old one still works |
| Deletion | about 65 | "Delete my account" deletes nothing |
| Roles, permissions and private content | about 60 | A user keeps a role that was taken away |
| API keys, tokens, secrets and invitations | about 40 | A revoked API key keeps working |
| Payments and everything else | about 20 | A partial capture charges the full amount |

### How we checked the tests

In December 2026 we investigated 248 selected cases in isolated copies of the projects. We deliberately broke one behavior and compared the existing test with a stronger one. We confirmed **241 cases**. In 236 we could run the existing test as written. In five we first had to repair it to make it runnable.

| Application behavior | Existing test | Strengthened test |
|---|---|---|
| Working | Passed | Passed twice |
| Deliberately broken | Passed twice | Failed twice |

Seven cases remain outside that count. Three matched only part of the original claim, one passed intermittently, one had weak evidence, one could only be checked in part and one could not run.

These results describe selected tests. They do not measure scanner accuracy or establish that the entire suite missed each fault.

### Overlap with a separate review

We compared the 248 cases across 201 repositories with 1,000 additional candidates across 24 repositories. We matched each candidate to its source location and compared repository names and file paths. Only one repository appeared in both lists. Its one earlier case and 190 later candidates shared no test file. The earlier file had identical contents at both revisions.

We found **no overlapping test files between the two lists**. Different files can still cover the same behavior. The second review included source inspections and isolated experiments, so its 1,000 candidates do not enter the 241 confirmed cases.

### When the product itself was broken

In [Apache Airflow #79841](https://github.com/apache/airflow/pull/79841), the import test listed variable names even when the app stored the wrong values. The fix also checks the stored values and descriptions. In [Secutils #60](https://github.com/secutils-dev/secutils/pull/60), editing only the tags could erase a saved value. The existing test never tried that edit. We count the latter as a coverage gap and exclude it from the merged test fixes above.

We reproduce a case before proposing a fix, and we name a project only once a pull request is open, so its maintainers hear it from us first.

## Reviewer-informed maintenance

These contributions came from E2E review but do not fix a false-green test, so they do not change the merged or in-review campaign counts above.

| Repository | ★ | PR | Status | What it changes |
|------------|----|----|--------|-----------------|
| Apache Zeppelin | ★6.7k | [apache/zeppelin#5262](https://github.com/apache/zeppelin/pull/5262) | Merged | Fixes three real races behind a flaky Playwright job (shared session cookie, unbound form control, missing transition waits). A flaky test is not a false-green test, so it is not counted in the campaign above. |
| Apache Zeppelin | ★6.7k | [apache/zeppelin#5348](https://github.com/apache/zeppelin/pull/5348) | Merged | Puts the e2e suite under lint and documents its conventions. The PR states it changes no test behaviour. |
| ToolJet | ★41.4k | [ToolJet/ToolJet#17492](https://github.com/ToolJet/ToolJet/pull/17492) | Closed | Removes unused Cypress multipage helper exports (`#11`); maintenance cleanup, not a false-green test fix. |
