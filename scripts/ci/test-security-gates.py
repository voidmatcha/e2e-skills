#!/usr/bin/env python3
"""Focused regressions for secret scanning and must-pass CI semantics."""

from __future__ import annotations

import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
from typing import Dict, Optional


ROOT = Path(__file__).resolve().parents[2]
SCANNER = ROOT / "scripts/ci/lib/scan-secrets.py"
POLICY_SCANNER = ROOT / "scripts/ci/lib/scan-security-policy.py"
SECURITY = ROOT / "scripts/ci/pre-push-security.sh"
CI_LOCAL = ROOT / "scripts/ci/ci-local.sh"
REVIEW = ROOT / "scripts/ci/review.sh"
WORKFLOW = ROOT / ".github/workflows/e2e-smell-scan.yml"
HOL_WORKFLOW = ROOT / ".github/workflows/hol-plugin-scanner.yml"
HOL_CONFIG = ROOT / ".plugin-scanner.toml"
HOL_SCANNER_FALSE_POSITIVE_PATHS = {
    # Reviewed synthetic sentinels and fixed-program scanner regression fixtures.
    "scripts/ci/test-local-eslint-node.py",
    "scripts/evals/node-scanner-spike/local-eslint/run.mjs",
    "packages/scanner/test/credentials.test.mjs",
    # Doctor redaction test uses a fixed fake secret, never a credential.
    "packages/scanner/test/setup-doctor.test.mjs",
    "packages/scanner/test/config-context.test.mjs",
    # eval source literals are parsed by the classifier/scan CLI, never executed.
    "packages/scanner/test/receivers-stable-let.test.mjs",
    "packages/scanner/test/receivers-hook-init.test.mjs",
    "packages/scanner/test/probe-error-linkage.test.mjs",
    "packages/scanner/test/probe-cypress.test.mjs",
    "scripts/ci/test-reviewer-probe.py",
    "packages/scanner/test/probe-entry.test.mjs",
    "packages/scanner/test/probe-lifecycle.test.mjs",
    # Cisco spawnSync( signature on an argv-array rerun of the bundled scanner.
    "skills/e2e-reviewer/scripts/scanner/src/check-report.mjs",
    # Fixed Node programs receive argv arrays and JSON-serialized fixture paths.
    "scripts/ci/test-all-in-one-install-node.mjs",
    "packages/scanner/test/probe-runtime.test.mjs",
    "packages/scanner/test/project-context.test.mjs",
    "packages/scanner/test/cli.test.mjs",
    "packages/scanner/test/legacy-oracle.test.mjs",
    "scripts/ci/test-codex-smoke-contract.py",
    # Compiles only the fixed repository recorder literal into a function object.
    "scripts/ci/test-cypress-flip.py",
    "scripts/ci/test-eval-isolation.py",
    "scripts/ci/test-eval-schema.py",
    "scripts/ci/test-generator-faultkill-runner.py",
    "scripts/ci/test-independent-review-v6.py",
    "scripts/ci/test-independent-review.py",
    "scripts/ci/test-local-eslint-path.sh",
    "scripts/ci/test-reviewer-scanner.py",
    "scripts/evals/files/holdout-v3/cy-write-credentials/cypress/e2e/profile.cy.ts",
    "skills/e2e-reviewer/scripts/scan.sh",
    "skills/e2e-reviewer/SKILL.md",
    "skills/e2e-reviewer/references/review-scope.md",
    "skills/e2e-reviewer/references/scanner-workflow.md",
    "skills/e2e-reviewer/references/semantic-review.md",
    "skills/e2e-reviewer/references/reporting.md",
    "skills/playwright-test-generator/SKILL.md",
    "scripts/evals/reviewer-holdout-v10.json",
    "scripts/evals/files/holdout-v10/v10-cy-12/cypress/e2e/timesheets.cy.ts",
    "scripts/ci/test-reviewer-stream-retry.py",
    "scripts/ci/test-reviewer-usage-capture.py",
    "scripts/ci/test-reviewer-holdout-v15.py",
    "scripts/ci/test-reviewer-auth-retry.py",
}
COMMAND_TIMEOUT_SECONDS = 90
SECURITY_GATE_TIMEOUT_SECONDS = 180


def write_executable(path: Path, source: str) -> None:
    path.write_text(source, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def run(
    command: list[str],
    cwd: Path,
    environment: Optional[Dict[str, str]] = None,
    timeout: int = COMMAND_TIMEOUT_SECONDS,
) -> subprocess.CompletedProcess[str]:
    merged = os.environ.copy()
    if environment:
        merged.update(environment)
    return subprocess.run(
        command,
        cwd=str(cwd),
        env=merged,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        timeout=timeout,
        check=False,
    )


def assert_pinned_typescript_vendor_scanning() -> None:
    """The one larger read remains pinned and scans through the final byte."""
    import importlib.util
    from unittest.mock import patch

    spec = importlib.util.spec_from_file_location('secret_vendor_guard', SCANNER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    original = (ROOT / module.TYPESCRIPT_VENDOR_PATH).read_bytes()
    assert len(original) == module.TYPESCRIPT_VENDOR_BYTES
    with tempfile.TemporaryDirectory(prefix='security-vendor-') as temporary:
        root = Path(temporary)
        vendor = root / module.TYPESCRIPT_VENDOR_PATH
        vendor.parent.mkdir(parents=True)
        vendor.write_bytes(original)

        def scan(relative):
            with patch.object(module, 'enumerate_files', return_value=[relative]):
                return module.scan(root)

        def rejects(relative, message):
            try:
                scan(relative)
            except RuntimeError as error:
                assert message in str(error), str(error)
            else:
                raise AssertionError('expected fail-closed rejection')

        assert scan(module.TYPESCRIPT_VENDOR_PATH) == []
        # An injected matcher observes the actual artifact's last nonempty line;
        # a vendor skip or an 8 MiB prefix-only scan cannot satisfy this check.
        lines = original.decode('utf-8').splitlines()
        last = max(index for index, line in enumerate(lines, 1) if line)
        with patch.object(module, 'PATTERNS', (('tail proof', re.compile(re.escape(lines[last - 1]))),)):
            assert f'{module.TYPESCRIPT_VENDOR_PATH}:{last}: tail proof' in scan(module.TYPESCRIPT_VENDOR_PATH)

        other = Path('public/typescript.cjs')
        (root / other).parent.mkdir()
        (root / other).write_bytes(original)
        rejects(other, '8388608-byte limit')
        (root / other).write_bytes(b'x' * (module.MAX_TEXT_BYTES + 1))
        rejects(other, '8388608-byte limit')

        token = ('ghp_' + 'A' * 36).encode()
        vendor.write_bytes(token + original[len(token):])
        rejects(module.TYPESCRIPT_VENDOR_PATH, 'vendor identity mismatch')
        vendor.write_bytes(original + b'\n')
        rejects(module.TYPESCRIPT_VENDOR_PATH, '9144216-byte limit')
        vendor.write_bytes(b'// truncated')
        rejects(module.TYPESCRIPT_VENDOR_PATH, 'vendor identity mismatch')

        (root / other).write_bytes(token)
        assert scan(other) == [f'{other}:1: GitHub personal access token']
        vendor.unlink()
        with patch.object(module, 'read_index_blob', return_value=original):
            assert scan(module.TYPESCRIPT_VENDOR_PATH) == []
        with patch.object(module, 'read_index_blob', return_value=token):
            rejects(module.TYPESCRIPT_VENDOR_PATH, 'vendor identity mismatch')

        outside = root / 'redirected'
        outside.mkdir()
        (outside / vendor.name).write_bytes(original)
        vendor.parent.rmdir()
        vendor.parent.symlink_to(outside, target_is_directory=True)
        rejects(module.TYPESCRIPT_VENDOR_PATH, 'vendor path is not canonical')


def assert_hosted_npm_rejects_checkout(workflow: str) -> None:
    """The setup must reject direct and symlinked project npm before sudo."""
    start = workflow.index('          hosted_npm="$(command -v npm)"')
    end = workflow.index('          test -f "$hosted_npm"', start)
    guard = "\n".join(line[10:] for line in workflow[start:end].splitlines())
    with tempfile.TemporaryDirectory(prefix="hosted-npm-guard-") as temporary:
        base = Path(temporary).resolve()
        workspace = base / "checkout"
        workspace.mkdir()
        npm = workspace / "npm"
        write_executable(npm, "#!/bin/sh\nexit 99\n")
        external = base / "external-bin"
        external.mkdir()
        (external / "npm").symlink_to(npm)
        for entry in (workspace, external):
            result = subprocess.run(
                ["/bin/bash", "--noprofile", "--norc", "-p", "-e", "-o", "pipefail", "-c", guard],
                cwd=base, env={"PATH": str(entry) + ":/usr/bin:/bin", "GITHUB_WORKSPACE": str(workspace)},
                capture_output=True, text=True, timeout=10,
            )
            assert result.returncode == 1, result
            assert "Refusing a project-local npm entry point" in result.stderr, result


def assert_hosted_go_rejects_checkout(workflow: str) -> None:
    """The Go binding must reject a direct or symlinked project GOROOT before sudo."""
    start = workflow.index('          go_root="$(realpath "$GO_ROOT")"')
    end = workflow.index('          for name in go gofmt; do', start)
    guard = "\n".join(line[10:] for line in workflow[start:end].splitlines())
    with tempfile.TemporaryDirectory(prefix="hosted-go-guard-") as temporary:
        base = Path(temporary).resolve()
        workspace = base / "checkout"
        (workspace / "go" / "bin").mkdir(parents=True)
        (base / "external-go").symlink_to(workspace / "go")
        for root in (workspace / "go", base / "external-go"):
            result = subprocess.run(
                ["/bin/bash", "--noprofile", "--norc", "-p", "-e", "-o", "pipefail", "-c", guard],
                cwd=base, env={"PATH": "/usr/bin:/bin", "GITHUB_WORKSPACE": str(workspace), "GO_ROOT": str(root)},
                capture_output=True, text=True, timeout=10,
            )
            assert result.returncode == 1, result
            assert "Refusing a project-local Go" in result.stderr, result


def main() -> None:
    assert_pinned_typescript_vendor_scanning()
    ci_local = CI_LOCAL.read_text(encoding="utf-8")
    early_checks = (
        "run_python scripts/ci/test-current-docs.py",
        "run_python scripts/ci/test-generator-router.py",
        "run_python scripts/ci/test-reviewer-harness.py",
    )
    for check in early_checks:
        assert ci_local.count(check) == 1, f"CI must run {check} exactly once"
    assert ci_local.index('step "Python isolation bootstrap"') < ci_local.index('step "Shell syntax"') < ci_local.index('step "Source and security contracts"') < ci_local.index('step "Review checks"')
    # review.sh --only exists for the parity drift smoke test; gates run every section.
    for gate in (CI_LOCAL, ROOT / "scripts/hooks/pre-push"):
        gate_text = gate.read_text(encoding="utf-8")
        assert "review.sh" in gate_text and "--only" not in gate_text, f"{gate.name} must run every review section"
    for historical in ("test-reviewer-evidence-v3.py", "test-reviewer-release-v1.py", "test-reviewer-holdout-v22.py"):
        assert historical not in ci_local, "historical evidence belongs in ci-evidence.sh"

    workflow = WORKFLOW.read_text(encoding="utf-8")
    # The bundled Node scanner rejects retired backend overrides. Hosted jobs
    # must not install the old backend or inject settings that make selfscan
    # incomplete before the selected policy can run.
    assert "@ast-grep/" not in workflow
    for retired in ("E2E_SMELL_AST_GREP_BIN", "E2E_SMELL_DISABLE_AST_GREP",
                    "E2E_SMELL_NO_AST_GREP_DOWNLOAD"):
        assert retired not in workflow, f"hosted CI injects retired scanner setting: {retired}"
    assert "npm i -g" not in workflow
    assert workflow.count(
        "shell: /bin/bash --noprofile --norc -p -e -o pipefail {0}"
    ) == 4
    assert 'hosted_node="$(command -v node)"' in workflow
    assert 'hosted_node="$(realpath "$hosted_node")"' in workflow
    assert 'if [[ "$hosted_node" != /usr/local/bin/node ]]; then' in workflow
    assert 'sudo ln -sfn -- "$hosted_node" /usr/local/bin/node' in workflow
    assert 'sudo chmod go-w -- "$hosted_node"' in workflow
    assert_hosted_npm_rejects_checkout(workflow)
    # Go for the real server-marker test: a SHA-pinned setup-go without its
    # cache, and a binding that links only go and gofmt from outside the checkout.
    assert re.search(r"(?m)^      - uses: actions/setup-go@[0-9a-f]{40} # v\d+\.\d+\.\d+$", workflow), "setup-go must be pinned by commit SHA"
    assert workflow.count("actions/setup-go@") == 1
    go_step = workflow.split("- name: Bind hosted Go to trusted paths", 1)[1].split("\n      - ", 1)[0]
    assert "cache: false" in workflow.split("actions/setup-go@", 1)[1].split("\n      - ", 1)[0]
    assert "GO_ROOT: ${{ steps.go.outputs.GOROOT }}" in go_step
    assert "for name in go gofmt; do" in go_step
    assert go_step.count("sudo ") == 1 and 'sudo ln -sfn -- "$go_root/bin/$name" "/usr/local/bin/$name"' in go_step
    assert_hosted_go_rejects_checkout(workflow)
    assert 'hosted_npm="$(realpath "$hosted_npm")"' in workflow
    assert 'hosted_npm_root="${hosted_npm%/bin/npm-cli.js}"' in workflow
    assert 'sudo chmod go-w -- "$hosted_npm"' in workflow
    assert 'sudo ln -sfnT -- "$hosted_npm_root" /usr/local/lib/node_modules/npm' in workflow
    assert 'Refusing to replace a different system npm directory' in workflow
    assert 'const entry = fs.realpathSync("/usr/local/lib/node_modules/npm/bin/npm-cli.js");' in workflow
    assert '(npmMetadata.mode & 0o022) !== 0' in workflow
    assert '/usr/local/bin/node /usr/local/lib/node_modules/npm/bin/npm-cli.js --version' in workflow
    assert 'const metadata = fs.statSync(process.execPath);' in workflow
    assert '(metadata.mode & 0o022) !== 0' in workflow
    assert "/bin/bash -p scripts/ci/ci-local.sh" in workflow
    assert 'ci_args=(--all)' in workflow
    assert re.search(r'(?m)^  schedule:\n    - cron: "[^"]+"$', workflow), "weekly --all run"
    assert 'run_python scripts/ci/test-scanner-try-catch-v1.py' in ci_local.split('if selected legacy;')[0], \
        "current scan.sh suite must stay in the product groups"
    assert 'ci_args=(--changed "$CI_BASE_SHA")' in workflow
    assert 'if [[ "$CI_EVENT_NAME" == pull_request ]]; then' in workflow
    assert 'CI_BASE_SHA: ${{ github.event.pull_request.base.sha }}' in workflow
    assert 'fetch-depth: 0' in workflow
    assert 'ci-local.sh "${ci_args[@]}" | tee' in workflow
    assert "/bin/bash -p scripts/ci/pre-push-security.sh" in workflow
    assert 'tee "$RUNNER_TEMP/ci-local-report.txt"' in workflow
    assert "path: ${{ runner.temp }}/ci-local-report.txt" in workflow
    assert 'if [ -f "$RUNNER_TEMP/ci-local-report.txt" ]; then' in workflow
    assert '< "$RUNNER_TEMP/ci-local-report.txt"' in workflow
    assert "tee ci-local-report.txt" not in workflow
    assert "live-fixture-reproduction:" in workflow
    # Main pushes and manual runs only: not pull requests, not the weekly schedule.
    assert "if: github.event_name == 'push' || github.event_name == 'workflow_dispatch'" in workflow

    hol_workflow = HOL_WORKFLOW.read_text(encoding="utf-8")
    assert "config: .plugin-scanner.toml" in hol_workflow
    retention_step = hol_workflow.split("- name: Retain scanner report on failure", 1)[1]
    assert "if: always()" in retention_step
    assert "path: ai-plugin-scanner.sarif" in retention_step
    assert "if-no-files-found: warn" in retention_step
    assert "continue-on-error" not in hol_workflow, "report retention must not weaken the scan gate"
    assert HOL_CONFIG.is_file(), "missing narrow HOL scanner false-positive policy"
    hol_config = HOL_CONFIG.read_text(encoding="utf-8")
    scanner_section = re.search(
        r"(?ms)^\[scanner\]\s*(.*?)(?=^\[|\Z)", hol_config
    )
    assert scanner_section, "missing [scanner] section"
    ignore_array = re.search(
        r"(?ms)^ignore_paths\s*=\s*\[(.*?)\]\s*$",
        scanner_section.group(1),
    )
    assert ignore_array, "missing scanner.ignore_paths array"
    hol_ignores = re.findall(r'"([^"\n]+)"', ignore_array.group(1))
    assert set(hol_ignores) == HOL_SCANNER_FALSE_POSITIVE_PATHS
    assert len(hol_ignores) == len(HOL_SCANNER_FALSE_POSITIVE_PATHS)
    assert all(not any(token in path for token in "*?[") for path in hol_ignores)
    assert all(not path.startswith("benchmarks/") for path in hol_ignores)
    assert all((ROOT / path).is_file() for path in hol_ignores), "stale HOL suppression path"
    overrides = re.search(
        r"(?ms)^\[rules\.severity_overrides\]\s*(.*?)(?=^\[|\Z)", hol_config
    )
    hol_overrides = dict(
        re.findall(r'(?m)^([A-Z0-9_]+)\s*=\s*"([a-z]+)"\s*$', overrides.group(1))
    ) if overrides else {}
    # Only the reviewed fs-access capability signal may be downgraded, never dropped.
    assert hol_overrides == {"DATA_EXFIL_JS_FS_ACCESS": "medium"}, hol_overrides
    assert "[rules.disabled]" not in hol_config and "disabled =" not in hol_config
    assert 'cisco_skill_scan: "off"' in hol_workflow
    assert 'trust_repository_policy: "true"' in hol_workflow

    with tempfile.TemporaryDirectory(prefix="security-path-shadow-") as temporary:
        fake_bin = Path(temporary) / "bin"
        fake_bin.mkdir()
        sentinel = Path(temporary) / "ambient-command-ran"
        trusted_commands = {
            "bash": "/bin/bash",
            "dirname": "/usr/bin/dirname",
            "find": "/usr/bin/find",
            "head": "/usr/bin/head",
            "sed": "/usr/bin/sed",
        }
        for command, trusted_path in trusted_commands.items():
            write_executable(
                fake_bin / command,
                "#!/bin/sh\n"
                f"echo {command} >> {sentinel}\n"
                f"exec {trusted_path} \"$@\"\n",
            )
        write_executable(
            fake_bin / "python3",
            "#!/bin/sh\n"
            f"echo python3 >> {sentinel}\n"
            "exit 0\n",
        )
        override_git = Path(temporary) / "override-git"
        override_find = Path(temporary) / "override-find"
        write_executable(
            override_git,
            "#!/bin/sh\n"
            f"echo override-git >> {sentinel}\n"
            "exec /usr/bin/git \"$@\"\n",
        )
        write_executable(
            override_find,
            "#!/bin/sh\n"
            f"echo override-find >> {sentinel}\n"
            "exec /usr/bin/find \"$@\"\n",
        )
        shadowed = run(
            [str(SECURITY), "--quiet"],
            ROOT,
            {
                "PATH": f"{fake_bin}:/usr/bin:/bin:/usr/sbin:/sbin",
                "E2E_SECRET_GIT": str(override_git),
                "E2E_SECURITY_GIT": str(override_git),
                "E2E_SHELL_FIND": str(override_find),
            },
            timeout=SECURITY_GATE_TIMEOUT_SECONDS,
        )
        assert "Pre-push security:" in shadowed.stdout
        assert not sentinel.exists(), (
            "pre-push security executed ambient PATH command(s): "
            + sentinel.read_text(encoding="utf-8")
        )

        bash_env = Path(temporary) / "hostile-bash-env"
        bash_env.write_text(
            f"echo bash-env >> {sentinel}\n"
            f"function head {{ echo imported-head >> {sentinel}; }}\n"
            "alias sed='exit 93'\n",
            encoding="utf-8",
        )
        hostile_startup = run(
            [str(SECURITY), "--quiet"],
            ROOT,
            {
                "BASH_ENV": str(bash_env),
                "ENV": str(bash_env),
                "CDPATH": str(fake_bin),
                "BASH_FUNC_sed%%": f"() {{ echo imported-sed >> {sentinel}; }}",
                "SHELLOPTS": "expand_aliases",
            },
            timeout=SECURITY_GATE_TIMEOUT_SECONDS,
        )
        assert hostile_startup.returncode == 0, hostile_startup.stdout
        assert "Pre-push security:" in hostile_startup.stdout
        assert not sentinel.exists(), (
            "pre-push security processed hostile shell startup state: "
            + sentinel.read_text(encoding="utf-8")
        )

        false_green_env = Path(temporary) / "false-green-bash-env"
        false_green_env.write_text(
            f"printf '%s\\n' false-green >> {str(sentinel)!r}\n"
            "exit 0\n",
            encoding="utf-8",
        )
        missing_gate = Path(temporary) / "missing-gate"
        privileged_missing = run(
            ["/bin/bash", "-p", str(missing_gate)],
            ROOT,
            {
                "BASH_ENV": str(false_green_env),
                "ENV": str(false_green_env),
            },
        )
        assert privileged_missing.returncode != 0, privileged_missing.stdout
        assert not sentinel.exists(), (
            "privileged Bash processed hostile startup before a missing gate: "
            + sentinel.read_text(encoding="utf-8")
        )

    with tempfile.TemporaryDirectory(prefix="security-missing-runner-") as temporary:
        isolated_repo = Path(temporary) / "repo"
        isolated_security = isolated_repo / "scripts/ci/pre-push-security.sh"
        isolated_security.parent.mkdir(parents=True)
        isolated_security.write_bytes(SECURITY.read_bytes())
        isolated_security.chmod(SECURITY.stat().st_mode)
        missing_runner = run([str(isolated_security)], isolated_repo)
        assert missing_runner.returncode == 2, missing_runner.stdout
        assert (
            "trusted isolated Python runner unavailable" in missing_runner.stdout
        ), missing_runner.stdout
        assert "Pre-push security:" not in missing_runner.stdout

    skip_flags = (
        "E2E_SKILLS_SKIP_CI_LOCAL",
        "E2E_SKILLS_SKIP_SECURITY",
        "E2E_SKILLS_SKIP_PARITY_SMOKE",
        "E2E_SKILLS_SKIP_SMELL_SCAN",
    )
    for flag in skip_flags:
        skipped = run(
            ["/bin/bash", "-p", str(CI_LOCAL), "--quiet"],
            ROOT,
            {flag: "1"},
        )
        assert skipped.returncode == 2, skipped.stdout
        assert "refusing {}".format(flag) in skipped.stdout
        assert "all checks passed" not in skipped.stdout

    skipped_review = run(
        ["/bin/bash", "-p", str(REVIEW), "--quiet"],
        ROOT,
        {"E2E_SKILLS_SKIP_SECURITY": "1"},
    )
    assert skipped_review.returncode != 0, skipped_review.stdout
    assert "standalone review requires security" in skipped_review.stdout

    with tempfile.TemporaryDirectory(prefix="security-gate-regression-") as temporary:
        repo = Path(temporary) / "repo"
        repo.mkdir()
        run(["/usr/bin/git", "init", "-q"], repo)
        samples = {
            "sample.py": "value = {!r}\n".format("AKIA" + "A" * 16),
            "aws-session.py": "value = {!r}\n".format("ASIA" + "B" * 16),
            "sample.ts": "const key = {!r};\n".format("sk-" + "a" * 24),
            "openai-project.ts": "const key = {!r};\n".format(
                "sk-proj-" + "A" * 58 + "T3BlbkFJ" + "b_-" * 19 + "c"
            ),
            "openai-project-long.ts": "const key = {!r};\n".format(
                "sk-proj-" + "A_-" * 24 + "Bc" + "T3BlbkFJ" + "Z" * 74
            ),
            "sample.toml": "token = {!r}\n".format("ghp_" + "b" * 36),
            "github-fine-grained.toml": "token = {!r}\n".format(
                "github_pat_" + "Ab_9" * 20 + "Z_"
            ),
            "anthropic-api.ts": "const key = {!r};\n".format(
                "sk-ant-" + "api03-" + "Ab_9-" * 18 + "xyzAA"
            ),
            "anthropic-oauth.env": "TOKEN={}\n".format(
                "sk-ant-" + "oat01-" + "Zy-8_" * 18 + "wvuAA"
            ),
            "npm-token.toml": "auth = {!r}\n".format("npm_" + "f" * 36),
            "github-oauth.yml": "token: {}\n".format("gho_" + "g" * 36),
            "github-app.json": '{{"token": "{}"}}\n'.format("ghs_" + "h" * 36),
            ".env.local": "SLACK={}\n".format("xoxb-" + "c" * 16),
            "sample.xml": "<key>{}</key>\n".format("AIza" + "d" * 35),
            "sample.pem": "-----BEGIN " + "PRIVATE KEY-----\n",
        }
        for name, content in samples.items():
            (repo / name).write_text(content, encoding="utf-8")
        (repo / "safe.py").write_text("value = 'safe fixture'\n", encoding="utf-8")
        run(["/usr/bin/git", "add", "-f", "."], repo)

        findings = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert findings.returncode == 1, findings.stdout
        for name in samples:
            assert name in findings.stdout, findings.stdout

        hostile_excludes = Path(temporary) / "hostile-excludes"
        hostile_config = Path(temporary) / "hostile-gitconfig"
        hostile_index = Path(temporary) / "hostile-index"
        hostile_excludes.write_text(
            "".join("{}\n".format(name) for name in samples),
            encoding="utf-8",
        )
        hostile_config.write_text(
            "[core]\n\texcludesFile = {}\n".format(hostile_excludes),
            encoding="utf-8",
        )
        hostile_git_environment = {
            "GIT_CONFIG_GLOBAL": str(hostile_config),
            "GIT_INDEX_FILE": str(hostile_index),
        }
        hostile_findings = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
            hostile_git_environment,
        )
        assert hostile_findings.returncode == 1, hostile_findings.stdout
        for name in samples:
            assert name in hostile_findings.stdout, hostile_findings.stdout

        # Repo-local config is a separate vector: scrubbing GIT_CONFIG_* cannot
        # reach `.git/config`, so the scanner neutralises core.excludesFile on the
        # command line. The sample above cannot prove this because those files are
        # already in the index and excludes only govern untracked paths, so use a
        # file that is never added.
        untracked_leak = "untracked-leak.py"
        (repo / untracked_leak).write_text(
            "key = {!r}\n".format("ghp_" + "e" * 36), encoding="utf-8"
        )
        local_excludes = Path(temporary) / "local-excludes"
        local_excludes.write_text("{}\n".format(untracked_leak), encoding="utf-8")
        run(
            [
                "/usr/bin/git",
                "config",
                "--local",
                "core.excludesFile",
                str(local_excludes),
            ],
            repo,
        )
        local_config_findings = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert local_config_findings.returncode == 1, local_config_findings.stdout
        assert untracked_leak in local_config_findings.stdout, (
            local_config_findings.stdout
        )
        run(
            ["/usr/bin/git", "config", "--local", "--unset", "core.excludesFile"],
            repo,
        )
        (repo / untracked_leak).unlink()

        for name in samples:
            (repo / name).write_text("safe fixture\n", encoding="utf-8")
        clean = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert clean.returncode == 0, clean.stdout
        assert "secret-scanner: clean" in clean.stdout

        deleted_tracked = repo / "deleted-tracked.py"
        deleted_tracked.write_text(
            "token = {!r}\n".format("ghp_" + "q" * 36), encoding="utf-8"
        )
        run(["/usr/bin/git", "add", "-f", "deleted-tracked.py"], repo)
        deleted_tracked.unlink()
        deleted_clean = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert deleted_clean.returncode == 1, deleted_clean.stdout
        assert "deleted-tracked.py:1: GitHub personal access token" in (
            deleted_clean.stdout
        )
        deleted_policy = repo / "deleted-policy.sh"
        deleted_policy.write_text('value=1; eval "$value"\n', encoding="utf-8")
        run(["/usr/bin/git", "add", "-f", "deleted-policy.sh"], repo)
        deleted_policy.unlink()
        deleted_policy_clean = run(
            [
                "/usr/bin/python3",
                str(POLICY_SCANNER),
                "--repo",
                str(repo),
                "--rule",
                "eval",
            ],
            ROOT,
        )
        assert deleted_policy_clean.returncode == 1, deleted_policy_clean.stdout
        assert "deleted-policy.sh:1: eval" in deleted_policy_clean.stdout
        run(
            [
                "/usr/bin/git",
                "rm",
                "--cached",
                "-f",
                "deleted-tracked.py",
                "deleted-policy.sh",
            ],
            repo,
        )

        extensionless_script = repo / "bin/release"
        extensionless_script.parent.mkdir()
        extensionless_token = "ghp_" + "s" * 36
        extensionless_script.write_text(
            "#!/bin/sh\nTOKEN={}\n".format(extensionless_token),
            encoding="utf-8",
        )
        extensionless_script.chmod(
            extensionless_script.stat().st_mode | stat.S_IXUSR
        )
        extensionless_prose = repo / "NOTICE"
        extensionless_prose.write_text(
            "example value {}\n".format(extensionless_token),
            encoding="utf-8",
        )
        run(["/usr/bin/git", "add", "-f", "bin/release", "NOTICE"], repo)
        extensionless_result = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert extensionless_result.returncode == 1, extensionless_result.stdout
        assert "bin/release:2: GitHub personal access token" in (
            extensionless_result.stdout
        )
        assert "NOTICE:1: GitHub personal access token" in (
            extensionless_result.stdout
        )
        extensionless_script.write_text(
            "#!/bin/sh\nTOKEN=placeholder\n",
            encoding="utf-8",
        )
        extensionless_prose.write_text("safe fixture\n", encoding="utf-8")

        shipped_asset = repo / "public/brand.svg"
        shipped_asset.parent.mkdir()
        shipped_asset.write_text(
            '<svg><metadata>{}</metadata></svg>\n'.format("ghp_" + "v" * 36),
            encoding="utf-8",
        )
        shipped_text = repo / "public/release-notes.txt"
        shipped_text.write_text(
            "Token examples use the ghp_ prefix followed by 36 "
            "alphanumeric characters; do not paste a real credential here.\n",
            encoding="utf-8",
        )
        run(
            [
                "/usr/bin/git",
                "add",
                "-f",
                "public/brand.svg",
                "public/release-notes.txt",
            ],
            repo,
        )
        shipped_asset_result = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert shipped_asset_result.returncode == 1, shipped_asset_result.stdout
        assert "public/brand.svg:1: GitHub personal access token" in (
            shipped_asset_result.stdout
        )
        assert "public/release-notes.txt" not in shipped_asset_result.stdout
        shipped_asset.write_text(
            "<svg><metadata>safe fixture</metadata></svg>\n",
            encoding="utf-8",
        )

        malformed_asset = repo / "public/malformed.svg"
        malformed_asset.write_bytes(b"<svg>\xff</svg>\n")
        run(["/usr/bin/git", "add", "-f", "public/malformed.svg"], repo)
        malformed_asset_result = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert malformed_asset_result.returncode == 2, malformed_asset_result.stdout
        assert "cannot read public/malformed.svg" in malformed_asset_result.stdout
        malformed_asset.unlink()
        run(
            ["/usr/bin/git", "rm", "--cached", "-f", "public/malformed.svg"],
            repo,
        )

        extensionless_binary = repo / "public/opaque-asset"
        extensionless_binary.write_bytes(b"\x00binary\n")
        run(["/usr/bin/git", "add", "-f", "public/opaque-asset"], repo)
        extensionless_binary_result = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert (
            extensionless_binary_result.returncode == 2
        ), extensionless_binary_result.stdout
        assert "selected text file contains a NUL byte: public/opaque-asset" in (
            extensionless_binary_result.stdout
        )
        extensionless_binary.unlink()
        run(
            ["/usr/bin/git", "rm", "--cached", "-f", "public/opaque-asset"],
            repo,
        )

        oversized_asset = repo / "public/oversized.txt"
        with oversized_asset.open("wb") as handle:
            handle.truncate(8 * 1024 * 1024 + 1)
        run(["/usr/bin/git", "add", "-f", "public/oversized.txt"], repo)
        oversized_asset_result = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert oversized_asset_result.returncode == 2, oversized_asset_result.stdout
        assert "selected text file exceeds the 8388608-byte limit" in (
            oversized_asset_result.stdout
        )
        oversized_asset.unlink()
        run(
            ["/usr/bin/git", "rm", "--cached", "-f", "public/oversized.txt"],
            repo,
        )

        near_misses = repo / "near-misses.md"
        project_body_58 = "A" * 58 + "T3BlbkFJ" + "B" * 58
        fine_grained_body = "Ab_9" * 20 + "Z_"
        near_misses.write_text(
            "\n".join(
                (
                    "ASIA" + "A" * 15,
                    "ASIA" + "A" * 17,
                    "ASIA" + "A" * 15 + "8",
                    "XSIA" + "A" * 16,
                    "sk-project-" + project_body_58,
                    "sk-proj-" + "A" * 57 + "T3BlbkFJ" + "B" * 58,
                    "sk-proj-" + "A" * 58 + "T3BlbkFJ" + "B" * 59,
                    "sk-proj-" + "A" * 57 + "." + "T3BlbkFJ" + "B" * 58,
                    "github_path_" + fine_grained_body,
                    "github_pat_" + fine_grained_body[:-1],
                    "github_pat_" + fine_grained_body + "A",
                    "github_pat_" + "A" * 81 + "-",
                    "sk-ant-" + "api03-" + "short",
                    "sk-anthropic-" + "A" * 40,
                    "npm_" + "f" * 35,
                    "npm_" + "f" * 37,
                    "gho_" + "g" * 35,
                    "ghx_" + "h" * 36,
                )
            )
            + "\n",
            encoding="utf-8",
        )
        run(["/usr/bin/git", "add", "-f", "near-misses.md"], repo)
        near_miss_result = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert near_miss_result.returncode == 0, near_miss_result.stdout
        assert "secret-scanner: clean" in near_miss_result.stdout

        outside = Path(temporary) / "outside.py"
        outside.write_text("safe\n", encoding="utf-8")
        symlink = repo / "linked.py"
        symlink.symlink_to(outside)
        run(["/usr/bin/git", "add", "-f", "linked.py"], repo)
        symlink_result = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
        )
        assert symlink_result.returncode == 2, symlink_result.stdout
        assert "selected path is a symlink" in symlink_result.stdout
        symlink.unlink()
        run(["/usr/bin/git", "rm", "--cached", "-f", "linked.py"], repo)

        hook = repo / "scripts/hooks/pre-push"
        hook.parent.mkdir(parents=True)
        hook.symlink_to(outside)
        run(["/usr/bin/git", "add", "-f", "scripts/hooks/pre-push"], repo)
        for rule in ("eval", "fixed-tmp", "backdoor", "hardcoded-home"):
            hook_result = run(
                [
                    "/usr/bin/python3",
                    str(POLICY_SCANNER),
                    "--repo",
                    str(repo),
                    "--rule",
                    rule,
                ],
                ROOT,
            )
            assert hook_result.returncode == 2, hook_result.stdout
            assert "security-sensitive hook path is a symlink" in hook_result.stdout
        hook.unlink()
        hook.symlink_to(repo / "missing-hook-target")
        dangling_hook_result = run(
            [
                "/usr/bin/python3",
                str(POLICY_SCANNER),
                "--repo",
                str(repo),
                "--rule",
                "eval",
            ],
            ROOT,
        )
        assert dangling_hook_result.returncode == 2, dangling_hook_result.stdout
        assert (
            "security-sensitive hook path is a symlink"
            in dangling_hook_result.stdout
        )
        hook.unlink()
        run(["/usr/bin/git", "rm", "--cached", "-f", "scripts/hooks/pre-push"], repo)

        policy_fixture = repo / "scripts/danger.sh"
        policy_fixture.parent.mkdir(exist_ok=True)
        policy_fixture.write_text(
            "value=1; eval \"$value\"\n"
            "tool /tmp/fixed-path\n"
            "RESULT_FILE=/tmp/still-fixed # TMPDIR does not justify this path\n"
            "nc -l 4444\n"
            "cd /" + "Users/alice/project\n"
            "cd /" + "Users/alice/project # example text cannot suppress\n"
            "builtin eval \"$value\"\n"
            "command -- eval \"$value\"\n"
            "if ready; then e\\val \"$value\"; fi\n"
            "echo 'builtin eval is documentation, not execution'\n",
            encoding="utf-8",
        )
        run(["/usr/bin/git", "add", "-f", "scripts/danger.sh"], repo)
        extensionless_fixture = repo / "scripts/hooks/pre-push"
        extensionless_fixture.parent.mkdir(parents=True, exist_ok=True)
        extensionless_fixture.write_text(
            "#!/usr/bin/env bash\n"
            "value=1; eval \"$value\"\n"
            "tool /tmp/extensionless-fixed\n"
            "nc -l 5555\n",
            encoding="utf-8",
        )
        prose_fixture = repo / "scripts/shell-policy-notes.txt"
        prose_fixture.write_text(
            "Shell policy examples:\n"
            "#!/usr/bin/env bash\n"
            "value=1; eval \"$value\"\n"
            "tool /tmp/prose-only\n"
            "nc -l 6666\n",
            encoding="utf-8",
        )
        run(
            [
                "/usr/bin/git",
                "add",
                "-f",
                "scripts/hooks/pre-push",
                "scripts/shell-policy-notes.txt",
            ],
            repo,
        )
        security_gate_fixture = repo / "scripts/ci/pre-push-security.sh"
        security_gate_fixture.parent.mkdir(parents=True, exist_ok=True)
        security_gate_fixture.write_text(
            "#!/usr/bin/env bash\n"
            "value=1; eval \"$value\"\n"
            "tool /tmp/security-gate-fixed\n"
            "nc -l 7777\n",
            encoding="utf-8",
        )
        run(
            ["/usr/bin/git", "add", "-f", "scripts/ci/pre-push-security.sh"],
            repo,
        )
        benchmark_fixture = repo / "benchmarks/local-provenance.json"
        benchmark_fixture.parent.mkdir(parents=True, exist_ok=True)
        benchmark_fixture.write_text(
            '{"runner": "/' + 'Users/alice/bin/codex"}\n'
            '{"example": "/' + 'Users/user/bin/codex"}\n',
            encoding="utf-8",
        )
        run(
            ["/usr/bin/git", "add", "-f", "benchmarks/local-provenance.json"],
            repo,
        )
        toml_fixture = repo / "config/tooling.toml"
        toml_fixture.parent.mkdir(parents=True, exist_ok=True)
        toml_fixture.write_text(
            'runner = "/' + 'Users/alice/bin/codex"\n'
            'example = "/' + 'Users/user/bin/codex"\n'
            'home = "/' + 'Users/alice"\n'
            'example_home = "/' + 'Users/user"\n'
            'ellipsis = "/' + 'Users/..."\n',
            encoding="utf-8",
        )
        binary_fixture = repo / "assets/provenance.bin"
        binary_fixture.parent.mkdir(parents=True, exist_ok=True)
        binary_fixture.write_bytes(
            b"\x00runner=/" + b"home/alice/bin/codex\x00\n"
        )
        scanner_self_fixture = repo / "scripts/ci/lib/scan-security-policy.py"
        scanner_self_fixture.parent.mkdir(parents=True, exist_ok=True)
        scanner_self_fixture.write_text(
            'DEVELOPER_HOME = "/' + 'home/scanner-owner"\n',
            encoding="utf-8",
        )
        run(
            [
                "/usr/bin/git",
                "add",
                "-f",
                "config/tooling.toml",
                "assets/provenance.bin",
                "scripts/ci/lib/scan-security-policy.py",
            ],
            repo,
        )
        expected_policy_lines = {
            "eval": (1, 7, 8, 9),
            "fixed-tmp": (2, 3),
            "hardcoded-home": (5, 6),
        }
        for rule in ("eval", "fixed-tmp", "backdoor", "hardcoded-home"):
            policy_result = run(
                [
                    "/usr/bin/python3",
                    str(POLICY_SCANNER),
                    "--repo",
                    str(repo),
                    "--rule",
                    rule,
                ],
                ROOT,
            )
            assert policy_result.returncode == 1, policy_result.stdout
            assert "scripts/danger.sh" in policy_result.stdout
            for line_number in expected_policy_lines.get(rule, ()):
                assert "scripts/danger.sh:{}:".format(line_number) in policy_result.stdout
            if rule == "hardcoded-home":
                assert "benchmarks/local-provenance.json:1:" in policy_result.stdout
                assert "benchmarks/local-provenance.json:2:" not in policy_result.stdout
                assert "config/tooling.toml:1:" in policy_result.stdout
                assert "config/tooling.toml:2:" not in policy_result.stdout
                assert "config/tooling.toml:3:" in policy_result.stdout
                assert "config/tooling.toml:4:" not in policy_result.stdout
                assert "config/tooling.toml:5:" not in policy_result.stdout
                assert "assets/provenance.bin:1:" in policy_result.stdout
                assert (
                    "scripts/ci/lib/scan-security-policy.py:1:"
                    in policy_result.stdout
                )
            if rule in {"eval", "fixed-tmp", "backdoor"}:
                assert "scripts/hooks/pre-push" in policy_result.stdout
                assert "scripts/ci/pre-push-security.sh" in policy_result.stdout
                assert "scripts/shell-policy-notes.txt" not in policy_result.stdout
                assert "benchmarks/local-provenance.json" not in policy_result.stdout

        hostile_policy_excludes = Path(temporary) / "hostile-policy-excludes"
        hostile_policy_config = Path(temporary) / "hostile-policy-gitconfig"
        hostile_policy_index = Path(temporary) / "hostile-policy-index"
        hostile_policy_excludes.write_text(
            "\n".join(
                (
                    "scripts/danger.sh",
                    "scripts/hooks/pre-push",
                    "scripts/ci/pre-push-security.sh",
                    "benchmarks/local-provenance.json",
                    "config/tooling.toml",
                    "assets/provenance.bin",
                    "scripts/ci/lib/scan-security-policy.py",
                )
            )
            + "\n",
            encoding="utf-8",
        )
        hostile_policy_config.write_text(
            "[core]\n\texcludesFile = {}\n".format(hostile_policy_excludes),
            encoding="utf-8",
        )
        hostile_policy_environment = {
            "GIT_CONFIG_GLOBAL": str(hostile_policy_config),
            "GIT_INDEX_FILE": str(hostile_policy_index),
        }
        for rule in ("eval", "fixed-tmp", "backdoor", "hardcoded-home"):
            hostile_policy_result = run(
                [
                    "/usr/bin/python3",
                    str(POLICY_SCANNER),
                    "--repo",
                    str(repo),
                    "--rule",
                    rule,
                ],
                ROOT,
                hostile_policy_environment,
            )
            assert hostile_policy_result.returncode == 1, hostile_policy_result.stdout
            assert "scripts/danger.sh" in hostile_policy_result.stdout

        failing_git = Path(temporary) / "failing-git"
        empty_git = Path(temporary) / "empty-git"
        missing_git = Path(temporary) / "missing-git"
        missing_file_git = Path(temporary) / "missing-file-git"
        write_executable(
            failing_git,
            "#!/bin/sh\necho 'synthetic git failure' >&2\nexit 9\n",
        )
        write_executable(empty_git, "#!/bin/sh\nexit 0\n")
        write_executable(
            missing_file_git,
            "#!/usr/bin/python3\nimport os\nos.write(1, b'missing.py\\x00')\n",
        )
        scenarios = (
            (missing_git, "git enumerator unavailable"),
            (failing_git, "git file enumeration failed"),
            (empty_git, "enumeration returned zero files"),
            (missing_file_git, "cannot read missing.py"),
        )
        for executable, marker in scenarios:
            result = run(
                [
                    "/usr/bin/python3",
                    str(SCANNER),
                    "--repo",
                    str(repo),
                    "--test-git",
                    str(executable),
                ],
                ROOT,
            )
            assert result.returncode == 2, result.stdout
            assert marker in result.stdout, result.stdout

        policy_failure = run(
            [
                "/usr/bin/python3",
                str(POLICY_SCANNER),
                "--repo",
                str(repo),
                "--rule",
                "eval",
                "--test-git",
                str(failing_git),
            ],
            ROOT,
        )
        assert policy_failure.returncode == 2, policy_failure.stdout
        assert "git file enumeration failed" in policy_failure.stdout

        inherited_secret_override = run(
            ["/usr/bin/python3", str(SCANNER), "--repo", str(repo)],
            ROOT,
            {"E2E_SECRET_GIT": str(failing_git)},
        )
        assert inherited_secret_override.returncode == 0, (
            inherited_secret_override.stdout
        )
        assert "secret-scanner: clean" in inherited_secret_override.stdout

        inherited_policy_override = run(
            [
                "/usr/bin/python3",
                str(POLICY_SCANNER),
                "--repo",
                str(repo),
                "--rule",
                "eval",
            ],
            ROOT,
            {"E2E_SECURITY_GIT": str(failing_git)},
        )
        assert inherited_policy_override.returncode == 1, (
            inherited_policy_override.stdout
        )
        assert "scripts/danger.sh" in inherited_policy_override.stdout

        security_with_overrides = run(
            ["/bin/bash", str(SECURITY), "--quiet"],
            ROOT,
            {
                "E2E_SECRET_GIT": str(failing_git),
                "E2E_SECURITY_GIT": str(failing_git),
                "E2E_SHELL_FIND": str(missing_git),
            },
            timeout=SECURITY_GATE_TIMEOUT_SECONDS,
        )
        assert "synthetic git failure" not in security_with_overrides.stdout
        assert "shell enumeration failed" not in security_with_overrides.stdout
        assert "Pre-push security:" in security_with_overrides.stdout

    print(
        "security gate regression: pass "
        "(exact provider token shapes plus near-miss guards; source/config and "
        "shipped artifact coverage; trusted production executables; enumerator/read/"
        "hook-symlink failures; skip refusal)"
    )


if __name__ == "__main__":
    main()
