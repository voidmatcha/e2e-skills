# Host first-use workflow smoke

This opt-in development smoke checks one targeted Cypress fixed-delay review and one unavailable-runtime response in a fresh project per case. It preserves successful, failed, quota-limited and incomplete attempts. It does not measure semantic accuracy, browser or generation readiness, global installation, restart behavior, or a release-wide host guarantee.

Run the offline regression tests without a model or credentials:

```bash
python3 scripts/evals/host-first-use/test_smoke.py
```

Run each live host separately, using a new output directory outside the candidate checkout:

```bash
python3 scripts/evals/host-first-use/run.py \
  --repo /absolute/candidate-checkout --host codex \
  --output /absolute/new-codex-evidence --allow-live
python3 scripts/evals/host-first-use/run.py \
  --repo /absolute/candidate-checkout --host claude \
  --output /absolute/new-claude-evidence --allow-live
```

The default installation provenance is `source-copy`: all three candidate skills and SETUP.md are frozen once and copied into project-local host skill roots. `--skills-root /absolute/externally-installed/skills` instead requires exact byte/mode equality with the candidate for each skill and records `verified-copy-of-external-tree`. The caller must retain the external install command, pinned installer verification and receipt separately; this option does not run or attest an installer. Neither mode changes global installations or reads credential files. CLI authentication uses the already configured host identity; missing credentials or a usage limit stays inconclusive, and the harness does not switch identities.

The host must successfully read the candidate skill, SETUP.md, actual fixture and matching pattern contract, then execute the exact approved candidate scanner command once. The positive case requires the scanner's completed #9b line-4 result and a matching final finding. The negative case deliberately supplies `/usr/bin/false` as the Node override and requires the actual rejected-runtime tool result plus an explicit incomplete report. Both final reports must match the exact JSON object declared in their prompt, with no additional fields or prose; an incomplete token cannot excuse a contradictory clean claim. Codex must expose exit 2; Claude must expose a failed tool result (and exit 2 when its result includes a numeric exit code). The parser does not invent a numeric exit code from Claude's error flag. A final answer alone never passes. The complete project file bytes and modes, including Git metadata, must remain identical before and after the call. Added files, edits and symlinks fail the check. Output directories are never reused; there are no retries.

Codex runs ephemeral with user configuration ignored, workspace-write sandboxing and sandbox network access disabled. Claude uses Read/Bash only, an empty strict MCP configuration, empty setting sources, no session persistence and the exact scanner allowlist. These are local workflow controls, not an independent security isolation attestation. Raw prompts, commands, CLI version output, NDJSON tools, stderr, timings, input manifests and rederived assessments remain in the evidence directory. The protocol pins the harness SHA-256 and a copy of its exact source bytes. Review artifacts before sharing them; the harness never uploads them.

Exit 0 means both bounded cases passed their transcript and input-integrity checks. A `FAIL` assessment means an observed behavior failed: for example a successful host invocation omitted required tools, falsely reported a clean review, or changed an input. `INCONCLUSIVE` means unavailable host prerequisites, host execution errors or malformed evidence. Both return exit 2. Original candidate inputs are also hashed before and after the run; any drift fails the overall result even though each case intentionally uses the frozen snapshot. Unexpected setup failures are nonzero too. A timeout terminates the owned host process group. Preserve the whole output directory and use a fresh one after fixing the cause. Offline fake-transcript tests belong in ordinary CI; live host calls remain opt-in and must not be added to dependency-free CI.

## Separate Codex browser canary (opt-in)

`browser.py` probes a fresh Codex session's project-local installed skill reads and
three actual Playwright MCP calls. The navigation and close calls include the
required `intent` strings added by Playwright 1.62.1’s test server. It is separate from the static reviewer smoke:
a PASS proves the measured candidate skill was read, the synthetic seed paused
successfully, the browser navigated to `about:blank`, and the browser closed. It
does not certify generation, delegation, global installation, a host restart, or
unseen-project accuracy. The prompt explicitly scopes an exception to the normal
generator workflow for this readiness-only probe.

The caller prepares an external trusted project with exact candidate copies of
all three skills under `.agents/skills/`, official Codex agent definitions under
`.codex/agents/`, `playwright.config.ts`, `package.json`, `package-lock.json`, a
single `tests/seed.spec.ts` that opens `about:blank`, and `tests/plan.md` describing
that operation. Initialize this staged directory with `git init` before the
canary; Codex requires a Git repository. Install the reviewed local Playwright **1.62.1** and browser
before invoking the canary. Retain installation receipts independently; this
script neither installs software nor certifies installer provenance. The project
must have no application server, backend, credentials, or data writes.

```bash
python3 scripts/evals/host-first-use/browser.py \
  --repo /absolute/candidate --project /external/staged-project \
  --playwright-cli /external/staged-project/node_modules/playwright/cli.js \
  --runner /absolute/codex --output /external/new-browser-attempt --allow-live
```

The script uses `codex exec --ephemeral --ignore-user-config` and a session-only
`playwright-test` MCP configuration with only `generator_setup_page`,
`browser_navigate`, and `browser_close` enabled. It changes no user configuration.
Its workspace-write sandbox disables network access; the only requested browser
URL is `about:blank`. It preserves protocol, host identity, input manifests,
harness/helper snapshots, raw transcript, stderr, and assessment in a fresh output
directory. `--model` is optional; absent it, host default identity is not attested.

Only explicit inputs are measured before and after: candidate/installed skills,
seed, plan, project configuration, package/lock files, official agent definitions,
optional project Codex config, and the Playwright CLI/package metadata. The script
does not claim complete `node_modules` integrity or complete project immutability;
Playwright may write its own runtime outputs. Candidate and installed skill bytes
and modes must match. Missing, duplicate, inconsistent or failed tool events fail
closed; final model claims are never tool evidence. Timeout terminates the owned
host process group. Exit codes: 0 PASS, 1 failed evidence/changed measured inputs,
2 unavailable identity or invalid staging. Preserve failed attempts; use a new
output path for any later attempt.

Offline regression tests do not invoke a model or browser:

```bash
python3 scripts/ci/test-host-browser.py
```
