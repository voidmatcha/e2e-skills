# All e2e-skills documents

[Quick start](../README.md) · [Latest changes](../CHANGELOG.md) · [How we verified suspected cases](roadmap.md#how-we-checked-the-tests)

## Use it

- [Rules for `CLAUDE.md` and `AGENTS.md`](test-authoring-memo.md) (the test-authoring memo), and the longer [test-failure policy](test-failure-policy.md)
- [Installation and setup](installation.md): every host, the plugin route, test generation setup, troubleshooting, [recommended lint](installation.md#optional-project-lint)
- [Scanner options, exit codes and INCOMPLETE](scanner-cli.md), and the [GitHub Action](github-action.md)
- [ESLint as the front door](eslint-front-door.md)
- [Experimental runtime probes](runtime-probes.md)
- [Frequently asked questions](faq.md)

## Learn the patterns

- [24 E2E test smells](e2e-test-smells.md): the catalog
- [False-green casebook](false-green-casebook.md): ten shapes from merged upstream fixes

## Guides

- [Review AI-generated Playwright and Cypress tests](review-ai-generated-e2e-tests.md)
- [Check whether your tests catch bugs](do-my-e2e-tests-catch-bugs.md)
- [Debug a flaky test with an AI agent](debug-flaky-e2e-tests-with-ai-agent.md)
- [Which Claude Code and Codex skills to use](claude-code-codex-skills-for-playwright-cypress.md)

## Evidence

- [Prevalence, holdouts, false alarms and cost](benchmarks/false-green-evidence-20261127.md)
- [The test-authoring memo on three open source apps](benchmarks/memo-real-apps-20270102.md)
- [The review skill, cut to a few sentences, against the same agent without it](benchmarks/reviewer-minimal-20270102.md), the latest check, and earlier ones of the [3.13.0](benchmarks/reviewer-value-20270101.md) and [3.12.0](benchmarks/reviewer-short-skill-20261224.md) skills
- [Older pages and measurement records, as of 3.11.0](https://github.com/voidmatcha/e2e-skills/tree/v3.11.0/docs)
- [Full benchmark record, including failed runs](../benchmarks/STATUS.md)
- [Historical benchmark snapshot on Hugging Face](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks)

## Project

- [Upstream contributions](roadmap.md)
- [Frameworks in scope](framework-scope.md)
- Talks: [Can You Trust E2E Tests That Pass?](https://voidmatcha.art/talks/awskrug-e2e-2026-en) (AWSKRUG Frontend Meetup) and [Green Isn't Proof](https://voidmatcha.art/talks/react-day-berlin-2026-en) (React Day Berlin 2026)
- Demo videos: [three bugs that passing tests missed](assets/false-green-demo.mp4), [false greens in clay](assets/false-green-clay.mp4), [logout demo](assets/logout-demo.mp4) and [optimistic Like](assets/demo.mp4)
