# Review Playwright and Cypress tests in GitHub Actions

Run the static Playwright and Cypress scanner on a pull request. It uses no model, opens no browser, installs no project dependencies and runs no tests.

## Usage

Start with a report. The job summary lists what was found, and the job does not fail on findings. Point `path` at your real E2E folder, not the repository root, and leave out example, demo, sample and template folders.

```yaml
name: E2E static review
on: [pull_request]
permissions:
  contents: read
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - uses: voidmatcha/e2e-skills@v3
        id: scan
        with:
          path: tests/e2e
          fail-on: none
          format: text
```

`v3` follows the current major release. For production, pin the full commit SHA of a release.

### Optional: block new confirmed P0 in changed files

```yaml
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
          fetch-depth: 0
      # setup-node as above
      - uses: voidmatcha/e2e-skills@v3
        with:
          path: tests/e2e
          fail-on: p0
          fail-scope: changed
          compare-base: 'true'
```

We do not recommend this as the default yet. On 73 public projects the scanner reported 14 confirmed P0 findings. None was wrong, but 9 were in demo or sample tests, and 14 are too few to bound the false-alarm rate. In 58 of the 73, some code could not be analysed ([evidence](benchmarks/false-green-evidence-20261127.md#confirmed-p0-precision-on-real-code-2026-12-06)).

If you leave the inputs out, the defaults apply, and the job fails on every confirmed P0 in the path, old or new.

## Inputs and outputs

| Input | Default | Meaning |
| --- | --- | --- |
| `path` | `.` | File or directory inside the checkout |
| `fail-on` | `p0` | `p0` fails on confirmed P0. `none` only reports. `p0-candidate` also fails on P0 candidates and is not recommended as a gate: in one check, 8 of 64 candidates were real P0 problems |
| `fail-scope` | `all` | `changed` applies `fail-on` only to files the pull request changes |
| `compare-base` | `false` | Also scans the merge base, so findings that already existed do not fail the job |
| `allow-incomplete` | `true` | `false` fails the job when some code could not be analysed |
| `format` | `text` | `text` or `json` for the saved report |

| Output | Meaning |
| --- | --- |
| `report`, `json-report` | Report paths on the runner. Upload them yourself with `if: always()` if you need them; they can be missing when the scan fails early |
| `exit-code` | `0` clear, `1` the policy failed, `2` incomplete analysis or an execution error |

Confirmed P0 findings in changed files become error annotations and candidates become warnings, at most 10 of each. The Action posts no comments and calls no GitHub API; `contents: read` is enough. It needs Node.js 22+ on a Linux or macOS runner.

## How changed files are compared

- `fail-scope: changed` and `compare-base` need a `pull_request` event, `fetch-depth: 0`, and a checkout at the workspace root (no `path:` on `actions/checkout`). If a commit is missing, the job exits 2.
- A finding is new when the merge base has no matching finding in the same file. Renames and moved lines are followed. Matching uses the pattern, severity, disposition and full source span (or the trimmed line if the span is unavailable). Line endings are normalized. Changes inside the span, including spaces in strings or formatting, can count as new.
- **An old finding can still fail the job.** When a changed file could not be fully analysed, it cannot be compared, so all of its findings count. The summary marks them `[not comparable: incomplete analysis]`.
- If changed test files exist but none can be compared, the job exits 2 unless `fail-on` is `none`.

A finding in a changed file, or a new one, is a static comparison. It does not prove that the pull request broke something.

## What runs

The Action runs `npx --yes --ignore-scripts --package=@voidmatcha/e2e-skills-scanner@3.14.0` from an empty folder outside the checkout, with a clean environment and npm cache. It does not use the checkout's `.npmrc`, local binaries, ESLint configuration or test configuration, except to read configuration as text. A self-hosted runner needs direct HTTPS access to the npm registry, because proxy variables are not passed on. This is not a network sandbox.

A green job means the policy did not fail on the code the scanner could analyse. It does not mean that every test was checked or that your tests catch real bugs. Use [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) for that.
