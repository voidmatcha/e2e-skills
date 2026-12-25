# Which Claude Code and Codex skills help with Playwright and Cypress E2E testing?

For writing new Playwright tests, start with Playwright's official Test Agents (planner, generator, healer), which `npx --no-install playwright init-agents --loop=claude` (Claude Code) or `--loop=codex` (Codex) sets up in your project, with other loops listed in the Playwright docs, and add a best-practice skill if you want the agent to follow house rules. To review the E2E tests you already have, including tests an agent wrote, and to diagnose a failing or flaky test and repair a proven test defect without weakening it, `e2e-skills` provides three open-source agent skills for Playwright and Cypress that run in Claude Code, Codex and other coding agents, plus a free scanner and GitHub Action. The skills below solve different parts of the job, and several work well together.

Facts about other projects were read from their own repositories, READMEs or registry pages on 2026-12-17. Projects change; check the linked source before you rely on a detail. This page is written by the `e2e-skills` maintainers.

## The short answer by task

| You want to | Look at |
| --- | --- |
| Generate Playwright tests from a running app | [Playwright Test Agents](https://playwright.dev/docs/test-agents) (official); [`playwright-test-generator`](../skills/playwright-test-generator/SKILL.md) drives them and then scans and runs the new specs |
| Teach the agent Playwright best practices while it writes | A best-practice skill such as [`tessl-labs/playwright-testing`](https://tessl.io/registry/tessl-labs/playwright-testing) |
| Review existing Playwright or Cypress specs for tests that pass while the feature is broken | [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) |
| Review Playwright specs against a best-practice checklist and get a score per file | `pw-review` in [Playwright Pro](https://github.com/alirezarezvani/claude-skills/tree/main/engineering-team/playwright-pro) |
| Debug a failing or flaky test with an agent | [`e2e-debugger`](../skills/e2e-debugger/SKILL.md) (Playwright and Cypress), Playwright's healer agent, or `fix` in Playwright Pro |
| Check in CI that each Playwright test fails when its main assertion is inverted | [`playwright-mutation-gate`](https://github.com/VladyslavDmitriiev/playwright-mutation-gate) (a CLI, not a skill) |
| Set up Playwright CLI, Playwright MCP and the Test Agents, and review healer diffs | [`testland/playwright-agents`](https://tessl.io/registry/testland/playwright-agents) |

## Comparison

| Project | What it is | Frameworks | Agents | Writes tests | Reviews existing tests | Fixes failing or flaky tests | Runs in CI without a model | License |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [`e2e-skills`](../README.md) | Three skills plus a scanner and GitHub Action | Playwright and Cypress; generation is Playwright only | Claude Code, Codex and other agents through the `skills` CLI | Yes, through Playwright's official agents, then scans and runs the new specs | Yes: the most harmful gaps first, each finding with severity, file, line, the failure it would miss and a fix; an audit against all 24 patterns on request | Failing: reruns 3 times with retries off, names the cause, and repairs only a proven test defect, in test files and without weakening assertions. Flaky: on mixed rerun results it reports FLAKY and stops without editing | Yes: `e2e-skills scan` and the GitHub Action | Apache-2.0 |
| [Playwright Test Agents](https://playwright.dev/docs/test-agents) | Official planner, generator and healer agent definitions from `npx --no-install playwright init-agents --loop=<host>` | Playwright | `--loop=claude` (Claude Code) and `--loop=codex` (Codex), and other loops listed in the Playwright docs | Yes: planner writes a Markdown plan, generator turns it into test files | No dedicated review step | Healer replays a failing test, patches it and reruns until it passes or marks it skipped when it believes the feature is broken | Not applicable | Apache-2.0 (Playwright) |
| [Playwright Pro](https://github.com/alirezarezvani/claude-skills/tree/main/engineering-team/playwright-pro) (`alirezarezvani/claude-skills`) | Claude Code plugin with 9 skills, 3 agents and 55 test templates | Playwright; includes a Cypress-to-Playwright migration skill | Claude Code plugin; the parent collection also targets other agents | Yes: `generate`, `pw-init` | Yes: `pw-review` checks 20 anti-patterns and scores each file from 1 to 10 | Yes: `fix` reproduces with burn-in runs, captures a trace and sorts the failure into four categories | Not stated | MIT |
| [`tessl-labs/playwright-testing`](https://tessl.io/registry/tessl-labs/playwright-testing) | One best-practice skill: web-first assertions, user-visible locators, network interception, fixtures, authentication, parallel runs | Playwright | Tessl registry skill | Guides writing | Guidance for reviewing, no scanner | No dedicated workflow | No | MIT |
| [`testland/playwright-agents`](https://tessl.io/registry/testland/playwright-agents) | One skill on using Playwright CLI, Playwright MCP and the Test Agents | Playwright | Tessl registry skill | Through the official agents | A checklist for reviewing what the healer changed | Debugging a failing test from its trace in a terminal | No | Not stated on the registry page |
| [`playwright-mutation-gate`](https://github.com/VladyslavDmitriiev/playwright-mutation-gate) | CLI that inverts each test's marked primary assertion and fails the run if the test stays green | Playwright | Any; it is not an agent skill | No | Runtime check that the test fails when the marked assertion is inverted | No | Yes | MIT |

`eslint-plugin-playwright` and `eslint-plugin-cypress` are not agent skills, but they are the cheapest first layer and run on every commit; see [ESLint as the front door](eslint-front-door.md).

## How they fit together

- **Writing and reviewing are separate jobs.** The official agents and best-practice skills help an agent write tests. `e2e-reviewer` checks the tests you already have, including the ones those agents generate. In a small single-file comparison (38 files, `e2e-reviewer` 3.10.1, Claude Sonnet 5.5, one run), every setup, including no skill, found nearly all false greens; `e2e-reviewer` flagged 3 of 34 correct lines against 7 to 10 for the others ([method and caveats](benchmarks/false-green-evidence-20261127.md#comparison-with-playwright-best-practice-skills-2026-12-07)). It did not find more than a best-practice skill there.
- **A static review and a runtime check answer different questions.** A review reads the code for shapes that can never fail. `playwright-mutation-gate` and `e2e-reviewer`'s opt-in runtime proof run the test to show that it turns red when an assertion is inverted, or, with a targeted application fault in a disposable copy (`e2e-reviewer` V3), when the behavior breaks ([how to check it yourself](do-my-e2e-tests-catch-bugs.md)).
- **A healer that edits a test until it passes needs a check afterwards.** `e2e-debugger` can hand the repair to Playwright's healer with its failure rules pasted in, and it rejects repairs that weaken the test ([debug a flaky test with an AI agent](debug-flaky-e2e-tests-with-ai-agent.md)).

## What e2e-skills does

- **`e2e-reviewer`** reviews Playwright and Cypress specs, page objects and pull requests for tests that pass while the feature is broken. It reads the tests and the code around them and lists the most harmful gaps first. It runs its bundled scanner only when you ask for a scan, a CI check or a full audit.
- **`e2e-debugger`** debugs one failing or flaky test: three reruns with retries off, a cause of app, test, flaky, environment or unclear, and a report without code changes for a suspected app regression. Mixed rerun results are reported as FLAKY with no edit. It repairs only a proven test defect, in test files, and the repair must not weaken assertions.
- **`playwright-test-generator`** routes test generation to Playwright's official planner and generator, then scans the new specs and runs only them.
- **`e2e-skills scan`** is a read-only scanner you can run with `npx` or in the GitHub Action, without a model or a browser.

On two sets of real bugs set aside before testing, measured on 3.10.0 and not re-measured on later versions, the scanner with the front-door ESLint configuration (which you add to your project; see [ESLint as the front door](eslint-front-door.md)) and Claude Opus verifying each candidate caught 145 of 179 false greens that maintainers later fixed, and also flagged 57 of 314 correct lines ([method and limits](benchmarks/false-green-evidence-20261127.md#4-holdout-catching-false-greens-the-tools-have-not-seen)). The project has 20 merged pull requests in projects such as Storybook, code-server, Strapi, Ghost and SvelteKit.

## What e2e-skills does not do

- It does not generate Cypress tests; generation is Playwright only and needs the official agents set up once per project.
- It supports only Playwright and Cypress ([framework scope](framework-scope.md)).
- It does not run exhaustive mutation testing (generated mutants across the codebase, as StrykerJS does) or give a mutation score. Its opt-in runtime proof is bounded: one test and one hand-picked change at a time, either an inverted assertion (V2) or a deliberate application fault applied only in a disposable copy of the project (V3), never in your checkout. It is experimental, and its benefit over static review is unproven.
- It does not migrate tests between frameworks, run tests on cloud browser grids or sync with test management tools.
- It does not replace best-practice guidance while an agent writes tests, or ESLint on every commit.
- The scanner covers a mechanical subset of the 24 patterns and often reports `INCOMPLETE` on large or unusual code; the semantic review needs an agent.

## Install

```bash
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a claude-code   # Claude Code
npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a codex         # Codex
```

See the [installation guide](installation.md) for other agents, the plugin route and the one-time generator setup.
