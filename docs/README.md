# All e2e-skills documents

The [project README](../README.md) links only what most readers need. Everything else is here.

## Use it

- [Installation and setup](installation.md): every host, the plugin route, test generation setup, troubleshooting, [recommended lint](installation.md#optional-project-lint)
- [Scanner options, exit codes and INCOMPLETE](scanner-cli.md), and the [GitHub Action](github-action.md)
- [ESLint as the front door](eslint-front-door.md)
- [Test-authoring memo](test-authoring-memo.md) and [test-failure policy](test-failure-policy.md), both optional
- [Frequently asked questions](faq.md)

## Learn the patterns

- [24 E2E test smells](e2e-test-smells.md): the catalog
- [False-green casebook](false-green-casebook.md): ten shapes from merged upstream fixes
- [Open-source case studies](case-studies.md)

## Guides

- [Check whether your tests catch bugs](do-my-e2e-tests-catch-bugs.md)
- [Review AI-generated tests](review-ai-generated-e2e-tests.md)
- [Mutation testing for Playwright E2E tests](mutation-testing-playwright-e2e.md)
- [Debug a flaky test with an AI agent](debug-flaky-e2e-tests-with-ai-agent.md)
- [Which Claude Code and Codex skills to use](claude-code-codex-skills-for-playwright-cypress.md)
- [Replay one real past bug](replay-past-bug.md)

## Evidence

- [Prevalence, holdouts, false alarms and cost](benchmarks/false-green-evidence-20261127.md)
- [The short review skill against a plain agent](benchmarks/reviewer-short-skill-20261224.md)
- [Precision of confirmed P0 findings](benchmarks/confirmed-p0-precision-20261206.md)
- [Open-source audit of 2026-11-26](benchmarks/oss-false-green-audit-20261126.md)
- [Memo measurements](benchmarks/test-authoring-memo-v1.md) and [failure-policy measurements](benchmarks/test-failure-policy-v1.md)
- [Benchmark status and negative results](../benchmarks/STATUS.md)
- [Self-audit of the rules](rule-self-audit.md)
- [External evidence ledger](llm-generated-e2e-test-evidence.md)
- [Historical benchmark snapshot on Hugging Face](https://huggingface.co/datasets/voidmatcha/e2e-skills-benchmarks)

## Project

- [Roadmap and upstream contributions](roadmap.md)
- [Frameworks in scope](framework-scope.md)
- Talks: [Can You Trust E2E Tests That Pass?](https://voidmatcha.art/talks/awskrug-e2e-2026-en) (AWSKRUG Frontend Meetup) and [Green Isn't Proof](https://voidmatcha.art/talks/react-day-berlin-2026-en) (React Day Berlin 2026)
- [Demo video](assets/demo.mp4)
