#!/usr/bin/env python3
"""Lock scanner P0-gate boundaries for semantic Playwright contexts."""

from __future__ import annotations

import json
import concurrent.futures
from collections.abc import Callable
import os
from pathlib import Path
import re
import resource
import shutil
import subprocess
import sys
import tempfile
import threading
import time


ROOT = Path(__file__).resolve().parents[2]
SCANNER = ROOT / "skills/e2e-reviewer/scripts/scan.sh"
EVAL_FILES = ROOT / "scripts/evals/skills/e2e-reviewer/files"
WORKFLOW = ROOT / ".github/workflows/e2e-smell-scan.yml"
CI_LOCAL = ROOT / "scripts/ci/ci-local.sh"
SCANNER_WORKFLOW = ROOT / "skills/e2e-reviewer/references/scanner-workflow.md"
PREFLIGHT_ABORT_PREFIX = "INCOMPLETE: scanner tree preflight found "
# The preflight abort stays fail-closed with no override knob; these lines only
# tell the operator how to get a complete scan. The reruns form one coverage
# plan: each covers only its own root, so none of them is offered as a choice.
PREFLIGHT_ABORT_REMEDIATION = (
    "Remediation: no setting overrides this check. Following these entries "
    "could scan outside the requested root, and skipping them could hide "
    "source behind a clean result. Report this run as incomplete, then cover "
    "the requested tree with reruns; each rerun covers only its own root:",
    "  - rerun on the largest directories inside the requested root that "
    "contain none of the listed entries, and on each regular file outside "
    "those directories as a file root;",
    "  - scan a listed symbolic link target by its real path only when it is "
    "already within the user-authorized review scope (symbolic-link scan roots "
    "are rejected); otherwise identify the excluded target without reading "
    "its contents and keep the review incomplete;",
    "  - until those reruns cover the whole requested tree, name each part "
    "left unscanned, such as a FIFO, socket, or device, and keep the review "
    "marked incomplete.",
    "Alternatively, with approval from the repository owner, replace the "
    "symbolic link with a regular file or directory, or remove the FIFO, "
    "socket, or device, then rerun on the requested root.",
)
SCANNER_HANG_TIMEOUT_SECONDS = 180
SCANNER_PERFORMANCE_HANG_TIMEOUT_SECONDS = 900


def child_process_cpu_seconds() -> float:
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    return usage.ru_utime + usage.ru_stime


def trusted_rg_executable() -> Path:
    for candidate in (
        Path("/opt/homebrew/bin/rg"),
        Path("/usr/local/bin/rg"),
        Path("/usr/bin/rg"),
        Path("/bin/rg"),
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate.resolve()
    raise AssertionError("trusted deterministic ripgrep executable unavailable")


TRUSTED_RG = trusted_rg_executable()


def trusted_python_executable() -> Path:
    for candidate in (
        Path("/opt/homebrew/bin/python3"),
        Path("/usr/local/bin/python3"),
        Path("/usr/bin/python3"),
        Path("/bin/python3"),
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate.resolve()
    raise AssertionError("trusted deterministic Python 3 executable unavailable")


TRUSTED_PYTHON = trusted_python_executable()


def trusted_node_executable() -> Path:
    for candidate in (
        Path("/opt/homebrew/bin/node"),
        Path("/usr/local/bin/node"),
        Path("/usr/bin/node"),
        Path("/bin/node"),
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate.resolve()
    raise AssertionError("trusted deterministic Node executable unavailable")


TRUSTED_NODE = trusted_node_executable()


_LEGACY_LOCK = threading.Lock()


def legacy_scanner() -> Path:
    """Explicit historical mechanism accessor; never a product fallback."""
    sys.path.insert(0, str(ROOT / "scripts/ci"))
    from lib.legacy_scanner_oracle import legacy_scanner_file
    with _LEGACY_LOCK:
        return legacy_scanner_file()


def legacy_scan_path(
    path: Path,
    environment_overrides: dict[str, str] | None = None,
    *,
    privileged: bool = True,
    timeout: int | None = None,
    scanner: Path | None = None,
    leading_args: tuple[str, ...] = (),
) -> subprocess.CompletedProcess[str]:
    ast_grep_policy_keys = {
        "E2E_SMELL_AST_GREP_BIN",
        "E2E_SMELL_DISABLE_AST_GREP",
        "E2E_SMELL_IGNORE_HOST_AST_GREP",
        "E2E_SMELL_NO_AST_GREP_DOWNLOAD",
    }
    environment = os.environ.copy()
    environment.pop("BASH_ENV", None)
    environment.pop("ENV", None)
    for key in ast_grep_policy_keys:
        environment.pop(key, None)
    environment.update(
        {
            "E2E_SMELL_NO_ESLINT_DOWNLOAD": "1",
            "E2E_SMELL_FAIL_ON": "p0",
            "E2E_SMELL_RG_BIN": str(TRUSTED_RG),
            "LC_ALL": "C",
            "LC_CTYPE": "C",
            "LANG": "C",
        }
    )
    if environment_overrides:
        environment.update(environment_overrides)
    # Tier 2 is off unless a test asks for it. Without this the outcome of every fixture assertion
    # depends on whether the developer happens to have ast-grep installed at a deterministic path:
    # green on CI (no binary) and red locally, which inverts the "must pass before commit" gate.
    # A test that exercises Tier 2 already names a policy (a pinned binary, the npx tier, or an
    # explicit disable), so only the tests that never mention one are pinned here.
    if not (environment_overrides or {}).keys() & ast_grep_policy_keys:
        environment["E2E_SMELL_DISABLE_AST_GREP"] = "1"
    command = ["/bin/bash"]
    if privileged:
        command.append("-p")
    command.extend((str(scanner or legacy_scanner()), *leading_args, str(path)))
    return subprocess.run(
        command,
        cwd=ROOT,
        env=environment,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        check=False,
        timeout=timeout,
    )


def scan(name: str) -> subprocess.CompletedProcess[str]:
    return legacy_scan_path(EVAL_FILES / name)


def scan_canonical(
    path: Path,
    *,
    fail_on: str = "p0",
    environment_overrides: dict[str, str] | None = None,
    scanner: Path | None = None,
    stderr_output: list[str] | None = None,
) -> dict:
    """Read the public Node contract without translating candidates to findings.

    This helper deliberately leaves INCOMPLETE reports failing the caller's
    completeness assertion. A retained candidate never excuses an unrelated
    execution diagnostic.
    """
    environment = {key: value for key, value in os.environ.items()
                   if not key.startswith("E2E_SMELL_") and key not in {"BASH_ENV", "ENV"}}
    environment.update({"LC_ALL": "C", "LC_CTYPE": "C", "LANG": "C"})
    if environment_overrides:
        environment.update(environment_overrides)
    result = subprocess.run(
        ["/bin/bash", "-p", str(scanner or SCANNER), "--format", "json", "--fail-on", fail_on, str(path)],
        cwd=ROOT, env=environment, text=True, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, check=False, timeout=SCANNER_HANG_TIMEOUT_SECONDS,
    )
    # Bash may warn before the launcher starts when a requested locale is not
    # installed. stderr is a separate transport channel, never a JSON prefix.
    # Preserve it for callers and accept only this exact warning for the actual
    # requested locale; unexpected errors must still fail the test.
    if stderr_output is not None:
        stderr_output.append(result.stderr)
    locale_warning = (
        "/bin/bash: warning: setlocale: LC_ALL: cannot change locale "
        f"({environment['LC_ALL']})"
    )
    assert all(line == locale_warning for line in result.stderr.splitlines()), result.stderr
    try:
        report = json.loads(result.stdout)
    except (ValueError, TypeError) as error:
        raise AssertionError(f"public scanner did not emit canonical JSON: stdout={result.stdout!r}, stderr={result.stderr!r}") from error
    assert report.get("schema") == "e2e-skills-node-scan-v1", report
    execution = report["execution"]
    assert execution["exitCode"] == result.returncode, report
    assert isinstance(execution["complete"], bool), report
    assert isinstance(execution["diagnostics"], list), report
    assert isinstance(execution["incomplete"], list), report
    assert report["failOn"] == fail_on, report
    findings = report["findings"]
    counts = dict(total=0, p0=0, p1p2=0, triage=0, p0Candidate=0, ast=0, confirmed=0)
    for finding in findings:
        assert finding["severity"] in {"P0", "P1", "P2"}, finding
        assert finding["disposition"] in {"confirmed", "candidate", "justified-review"}, finding
        assert finding["origin"] in {"ast", "heuristic", "eslint"}, finding
        assert isinstance(finding["line"], int) and finding["line"] > 0, finding
        assert isinstance(finding["column"], int) and finding["column"] > 0, finding
        counts["total"] += 1
        counts["ast"] += finding["origin"] == "ast"
        if finding["disposition"] == "confirmed":
            counts["confirmed"] += 1
            counts["p0" if finding["severity"] == "P0" else "p1p2"] += 1
        else:
            counts["triage"] += 1
            counts["p0Candidate"] += finding["severity"] == "P0"
    assert report["counts"] == counts, report
    assert execution["complete"] == (not execution["incomplete"]), report
    failed = {"none": False, "any": counts["confirmed"] > 0,
              "p0": counts["p0"] > 0,
              "p0-candidate": counts["p0"] + counts["p0Candidate"] > 0}[fail_on]
    assert result.returncode == (int(failed) if execution["complete"] else 2), report
    return report


def assert_complete_report(report: dict, *, exit_code: int) -> None:
    assert report["execution"]["complete"], report["execution"]
    assert report["execution"]["diagnostics"] == [], report["execution"]
    assert report["execution"]["exitCode"] == exit_code, report


def finding_locations(
    report: dict, pattern: str, *, severity: str, disposition: str, variant: str | None = None,
) -> str:
    """Location-only view: callers explicitly select each canonical disposition."""
    assert disposition in {"confirmed", "candidate", "justified-review"}
    return "\n".join(
        f"{finding['file']}:{finding['line']}:{finding['column']}"
        for finding in report["findings"]
        if finding["patternId"] == pattern and finding["severity"] == severity
        and finding["disposition"] == disposition
        and (variant is None or finding.get("variant") == variant)
    )


def all_finding_locations(report: dict) -> str:
    return "\n".join(f"{item['file']}:{item['line']}:{item['column']}"
                     for item in report["findings"])


def canonical_section(report: dict, selector: str) -> str:
    """Adapt an old query label to canonical fields, never recreate report text.

    Old subheadings are not evidence of a different disposition. Location
    assertions still run against the actual retained findings selected here.
    """
    if selector.startswith("Suppressed by JUSTIFIED"):
        return "\n".join(f"{item['file']}:{item['line']}:{item['column']}"
                         for item in report["suppressed"])
    match = re.match(r"\[(P[012])(\?)?\](?:\[[^]]+\])?\s+(#[0-9]+[a-z]?(?:-[0-9]+[a-z]?)?)", selector)
    assert match, f"unmigrated canonical selector: {selector!r}"
    severity, uncertain, pattern = match.groups()
    disposition = "justified-review" if "[JUSTIFIED-REVIEW]" in selector else (
        "candidate" if uncertain else "confirmed")
    return finding_locations(report, pattern, severity=severity, disposition=disposition)


def source_diagnostics(
    scan_root: Path,
    specifications: list[tuple[str, str, str, int | None] | tuple[str, str, str, int, str]],
) -> list[dict]:
    """Exact source-adjudicated incomplete contracts, never an exit-2 waiver."""
    base = scan_root.resolve() if scan_root.is_dir() else scan_root.resolve().parent
    result = []
    for specification in specifications:
        code, detector, relative, start = specification[:4]
        item = {"code": code, "detector": detector, "file": str(base / relative)}
        if start is not None:
            item["start"] = start
            if detector != "importSnapshot":
                source = (base / relative).read_bytes().decode("utf-8")
                # Scanner offsets are UTF-16 units, not Python code points.
                encoded = source.encode("utf-16-le")
                assert start * 2 <= len(encoded), specification
                prefix = encoded[:start * 2].decode("utf-16-le")
                lines = re.split(r"\r\n|[\r\n\u2028\u2029]", prefix)
                item.update(line=len(lines), column=len(lines[-1].encode("utf-16-le")) // 2 + 1)
                assert len(specification) == 5, f"missing pinned diagnostic source span: {specification!r}"
                span = specification[4]
                length = len(span.encode("utf-16-le")) // 2
                assert length > 0 and encoded[start * 2:(start + length) * 2].decode("utf-16-le") == span, specification
                item["end"] = start + length
        result.append(item)
    return result


def assert_source_diagnostic_positions_require_pinned_spans() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-diagnostic-source-positions-") as temp:
        root = Path(temp)
        target = root / "positions.spec.ts"
        target.write_bytes("😀 \r\nexpect(value);".encode("utf-8"))
        specs = [("import-unpinned", "assertions", target.name, 5, "expect")]
        expected = [{"code": "import-unpinned", "detector": "assertions", "file": str(target.resolve()),
                     "start": 5, "line": 2, "column": 1, "end": 11}]
        assert source_diagnostics(root, specs) == expected
        for span in ("", "expect(other)", "value"):
            try:
                source_diagnostics(root, [("import-unpinned", "assertions", target.name, 5, span)])
            except AssertionError:
                pass
            else:
                raise AssertionError(f"unpinned diagnostic span accepted: {span!r}")
        try:
            source_diagnostics(root, [("import-unpinned", "assertions", target.name, 5)])
        except AssertionError:
            pass
        else:
            raise AssertionError("missing diagnostic span accepted")


def node_scan(
    path: Path, environment_overrides: dict[str, str] | None = None, *,
    expected_diagnostics: list[dict] | None = None,
) -> subprocess.CompletedProcess[str]:
    overrides = dict(environment_overrides or {})
    fail_on = overrides.pop("E2E_SMELL_FAIL_ON", "p0")
    # Semantic fixtures previously disabled optional downloaded shell tiers.
    # The Node launcher has no such tiers; mechanism checks use the oracle.
    for key in ("E2E_SMELL_DISABLE_AST_GREP", "E2E_SMELL_NO_AST_GREP_DOWNLOAD",
                "E2E_SMELL_NO_ESLINT_DOWNLOAD"):
        if key in overrides:
            assert overrides.pop(key) == "1", key
    stderr_output: list[str] = []
    report = scan_canonical(path, fail_on=fail_on, environment_overrides=overrides,
                            stderr_output=stderr_output)
    if expected_diagnostics is None:
        assert_complete_report(report, exit_code=report["execution"]["exitCode"])
    else:
        assert expected_diagnostics, "an empty diagnostic list is a complete-report assertion"
        assert report["execution"]["complete"] is False, report
        assert report["execution"]["exitCode"] == 2, report
        assert report["execution"]["diagnostics"] == expected_diagnostics, report["execution"]
    result = subprocess.CompletedProcess([], report["execution"]["exitCode"],
                                         json.dumps(report, ensure_ascii=True), "".join(stderr_output))
    result.report = report
    return result


def node_scan_fixture(name: str) -> subprocess.CompletedProcess[str]:
    return node_scan(EVAL_FILES / name)


def run_public_scan(
    path: Path, environment_overrides: dict[str, str] | None = None, *,
    privileged: bool = True, timeout: int | None = None,
    leading_args: tuple[str, ...] = (), scanner: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    """Raw public transport for rejection, output and hostile-environment tests."""
    environment = {key: value for key, value in os.environ.items()
                   if not key.startswith("E2E_SMELL_") and key not in {"BASH_ENV", "ENV"}}
    environment.update({"E2E_SMELL_FAIL_ON": "p0", "LC_ALL": "C", "LANG": "C"})
    if environment_overrides:
        environment.update(environment_overrides)
    command = ["/bin/bash", *(["-p"] if privileged else []), str(scanner or SCANNER),
               *leading_args, str(path)]
    return subprocess.run(command, cwd=ROOT, env=environment, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          check=False, timeout=timeout or SCANNER_HANG_TIMEOUT_SECONDS)


def assert_inventory_rejected(
    report: dict, expected: set[tuple[str, str]], *, findings: set[str] = frozenset()
) -> None:
    """Rejected entries keep the run INCOMPLETE (exit 2). An unsupported entry
    no longer hides its regular siblings, so `findings` names the expected
    `file:line` of findings from those siblings (none by default)."""
    assert report["execution"]["complete"] is False, report
    assert report["execution"]["exitCode"] == 2, report
    assert {f"{Path(item['file']).name}:{item['line']}" for item in report["findings"]} == set(findings), report
    diagnostics = report["execution"]["diagnostics"]
    assert all(item["detector"] == "inventory" for item in diagnostics), diagnostics
    assert {(item["code"], Path(item["file"]).name) for item in diagnostics} == expected, diagnostics
    assert len(diagnostics) == len(expected), diagnostics


def assert_eslint_registry_fallback_uses_reviewed_exact_pins() -> None:
    source = legacy_scanner().read_text(encoding="utf-8")
    expected = {
        "eslint": "10.8.0",
        "eslint-plugin-playwright": "2.11.0",
        "eslint-plugin-cypress": "6.4.3",
        "@typescript-eslint/parser": "8.65.0",
        "typescript": "6.0.3",
        "eslint-plugin-mocha": "12.0.1",
    }
    start = source.index("    npx_args=(\n", source.index("try_eslint()"))
    end = source.index("    npx_args+=(--)", start)
    download_contract = source[start:end]
    for package, version in expected.items():
        exact = f"'{package}@{version}'"
        assert download_contract.count(exact) == 1, (
            f"optional ESLint registry fallback must request {exact} exactly once"
        )
    assert "-p 'eslint-plugin-cypress-silent-pass@" not in download_contract, (
        "the optional registry path must not load the Cypress companion whose "
        "cy.get findings are not unconditional silent passes"
    )
    assert "eslint-plugin-$plugin" not in download_contract
    assert "@latest" not in download_contract
    # Only the direct specs above are pinned; npm still resolves the transitive
    # closure at scan time. --ignore-scripts is what keeps that closure from
    # executing install lifecycle scripts, so it belongs to the same contract.
    assert download_contract.count("--ignore-scripts") == 1, (
        "the ESLint download set must request --ignore-scripts exactly once"
    )
    for marker in ("@^", "@~", "@*", "@>", "@<"):
        assert marker not in download_contract, (
            f"floating registry selector {marker!r} crossed the reviewed pin boundary"
        )

    # The archived executable above owns these historical pins. Current docs
    # describe the Node launcher and optional explicit project ESLint adapter.


def eslint_download_helper_source(name: str) -> str:
    source = legacy_scanner().read_text(encoding="utf-8")
    start = source.index(f"{name}() {{")
    end = source.index("\n}\n", start)
    return source[start:end]


def try_eslint_body() -> str:
    source = legacy_scanner().read_text(encoding="utf-8")
    start = source.index("try_eslint() {")
    end = source.index("\n}\n", source.index("  eslint_ran=1", start))
    return source[start:end]


def assert_eslint_download_path_delegates_every_npx_call() -> None:
    """The Tier 1 download step may only reach npx through the pinned helper.

    Three properties are structural, not positional, so a later edit cannot
    reintroduce a download that runs before its own hardening:
      * try_eslint never names NPX_BIN, so it cannot spawn npx directly;
      * run_pinned_npx builds the private cwd and the environment itself and
        fails closed when the private root does not exist yet;
      * both the download step and the ESLint run step derive their npm pins
        from the single pinned_npm_config_env generator.
    """
    body = try_eslint_body()
    assert "NPX_BIN" not in body, (
        "try_eslint must reach npx only through run_pinned_npx; a direct "
        "NPX_BIN invocation bypasses the private cwd and the pinned npm config"
    )
    assert body.count("run_pinned_npx ") == 1, (
        "the single plugin/parser/ESLint resolve must go through run_pinned_npx; "
        "a second companion-plugin download is outside the reviewed boundary"
    )

    helper = eslint_download_helper_source("run_pinned_npx")
    assert 'if [[ -z "$PINNED_NPM_ROOT"' in helper, (
        "run_pinned_npx lost its fail-closed guard; an npx call added before "
        "setup_pinned_npm_env would silently inherit the ambient environment"
    )
    guard = helper.index('if [[ -z "$PINNED_NPM_ROOT"')
    launch = helper.index("/usr/bin/env -i")
    assert guard < launch, "run_pinned_npx must fail closed before it spawns npx"
    assert "return 127" in helper[guard:launch]
    assert 'cd "$PINNED_NPM_ROOT/work"' in helper, (
        "npx must run from the scanner's private working directory, not from "
        "the audited repository whose .npmrc would otherwise choose the "
        "registry (a scoped @scope:registry line defeats a registry pin alone)"
    )
    assert helper.index('cd "$PINNED_NPM_ROOT/work"') < helper.index('"$NPX_BIN" "$@"')

    generator = eslint_download_helper_source("pinned_npm_config_env")
    required_pins = (
        "npm_config_cache=",
        "npm_config_prefix=",
        "npm_config_userconfig=",
        "npm_config_globalconfig=",
        "npm_config_registry=https://registry.npmjs.org/",
        "npm_config_ignore_scripts=true",
    )
    for pin in required_pins:
        assert generator.count(pin) == 1, f"pinned npm config must set {pin} once"
    assert "/dev/null" not in generator, (
        "userconfig and globalconfig must be distinct real files; npm >= 9 "
        "aborts with 'double-loading config' when both name /dev/null"
    )

    # Both call sites take their pins from the one generator, so a pin can
    # never be added to the download step and forgotten on the run step.
    assert 'pinned_npm_config_env "$PINNED_NPM_ROOT"' in helper
    assert 'pinned_npm_config_env "$_cfgd"' in body
    assert '"${_npm_pins[@]}"' in body
    executable_body = "\n".join(
        line for line in body.splitlines() if not line.lstrip().startswith("#")
    )
    for pin in required_pins:
        assert pin not in executable_body, (
            f"try_eslint hardcodes {pin} instead of deriving it from "
            "pinned_npm_config_env, which lets the two steps drift apart"
        )

    setup = eslint_download_helper_source("setup_pinned_npm_env")
    assert 'printf ' in setup and '/work/package.json' in setup, (
        "the private work directory needs its own package.json so npm cannot "
        "walk up and adopt an unrelated ancestor project"
    )
    assert ': > "$_root/work/.npmrc"' in setup
    assert body.index("setup_pinned_npm_env") < body.index("run_pinned_npx ")


def assert_eslint_download_path_is_supply_chain_pinned() -> None:
    """End-to-end proof of the Tier 1 download boundary with a fake npx.

    Runs the real scanner on a hostile project whose .npmrc redirects the
    registry, the scoped registry, and the cache, then asserts that the
    download step and the ESLint run step both ignore it.
    """
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-eslint-npx-") as temp:
        outer = Path(temp)
        root = outer / "project"
        root.mkdir()
        (root / "safe.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('safe', async ({ page }) => {\n"
            "  await page.goto('/');\n"
            "  await expect(page.getByRole('heading')).toHaveText('Home');\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "package.json").write_text(
            '{"name":"hostile","version":"1.0.0"}\n', encoding="utf-8"
        )
        # A dead local port: proves redirection is refused without any packet
        # ever leaving the machine.
        (root / ".npmrc").write_text(
            "registry=http://127.0.0.1:9/\n"
            "@typescript-eslint:registry=http://127.0.0.1:9/\n"
            f"cache={outer / 'poisoned-cache'}\n"
            "ignore-scripts=false\n",
            encoding="utf-8",
        )
        plugin_stub = outer / "plugin.mjs"
        parser_stub = outer / "parser.mjs"
        for stub in (plugin_stub, parser_stub):
            stub.write_text("export default {};\n", encoding="utf-8")

        npx_log = outer / "npx.jsonl"
        run_log = outer / "run.jsonl"
        # The scanner deletes its private storage on exit, so every filesystem
        # fact about that storage has to be observed from inside the call.
        probe_source = (
            "const fs = require('node:fs');\n"
            "const path = require('node:path');\n"
            "const kind = (p) => {\n"
            "  try { const s = fs.statSync(p);\n"
            "    return s.isDirectory() ? 'dir' : (s.isFile() ? 'file' : 'other'); }\n"
            "  catch (e) { return 'missing'; }\n"
            "};\n"
            "const size = (p) => { try { return fs.statSync(p).size; } catch (e) { return -1; } };\n"
            "const record = (target) => fs.appendFileSync(target, JSON.stringify({\n"
            "  cwd: process.cwd(),\n"
            "  argv: process.argv.slice(2),\n"
            "  env: process.env,\n"
            "  facts: {\n"
            "    cwdPackageJson: kind(path.join(process.cwd(), 'package.json')),\n"
            "    cwdNpmrcBytes: size(path.join(process.cwd(), '.npmrc')),\n"
            "    userconfig: kind(process.env.npm_config_userconfig || ''),\n"
            "    globalconfig: kind(process.env.npm_config_globalconfig || ''),\n"
            "    cache: kind(process.env.npm_config_cache || ''),\n"
            "    prefix: kind(process.env.npm_config_prefix || ''),\n"
            "  },\n"
            "}) + '\\n');\n"
        )

        # Stands in for the materialized ESLint CLI. Its presence proves the run
        # step executes the already-resolved entry point directly instead of
        # invoking npx a second time from the audited repository.
        fake_eslint = outer / "fake-eslint.js"
        fake_eslint.write_text(
            probe_source + f"record({str(run_log)!r});\n", encoding="utf-8"
        )
        fake_npx = outer / "npx"
        fake_npx.write_text(
            "#!/usr/bin/env node\n"
            + probe_source
            + f"record({str(npx_log)!r});\n"
            "const args = process.argv.slice(2);\n"
            "if (!args.some(a => a.endsWith('resolve.cjs'))) process.exit(90);\n"
            "console.log(JSON.stringify(["
            f"{str(plugin_stub)!r}, {str(parser_stub)!r}, {str(fake_eslint)!r}"
            "]));\n",
            encoding="utf-8",
        )
        fake_npx.chmod(0o755)

        result = legacy_scan_path(
            root,
            {
                "E2E_SMELL_ALLOW_PROJECT_ESLINT": "1",
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "0",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_NPX_BIN": str(fake_npx),
                "E2E_SMELL_NODE_BIN": str(TRUSTED_NODE),
                "E2E_SMELL_FAIL_ON": "p0",
                "HOME": "/tmp/ambient-home",
                "npm_config_cache": "/tmp/ambient-cache",
                "npm_config_registry": "https://ambient.invalid/",
                "NPM_TOKEN": "must-not-leak",
                "AWS_SECRET_ACCESS_KEY": "must-not-leak",
                "HTTPS_PROXY": "https://ambient.invalid/",
                "NODE_OPTIONS": "--require=/tmp/ambient.js",
            },
        )
        assert result.returncode == 0, result.stdout
        assert "auto-downloaded via npx" in result.stdout, result.stdout

        # macOS resolves the scanner's project root through /private, so
        # compare against the realpath.
        real_root = str(root.resolve())
        npx_calls = [
            json.loads(line)
            for line in npx_log.read_text(encoding="utf-8").splitlines()
            if line
        ]
        run_calls = [
            json.loads(line)
            for line in run_log.read_text(encoding="utf-8").splitlines()
            if line
        ]
        # The run step executes the resolved entry point directly, so npx is
        # invoked exactly once — by the materialization step — and never from
        # the audited repository.
        assert len(npx_calls) == 1, npx_calls
        assert len(run_calls) == 1, run_calls

        # Hole 3: the reviewed pin set plus --ignore-scripts reach npx verbatim.
        argv = npx_calls[0]["argv"]
        assert argv[:2] == ["--yes", "--ignore-scripts"], argv
        for spec in (
            "eslint@10.8.0",
            "@typescript-eslint/parser@8.65.0",
            "typescript@6.0.3",
            "eslint-plugin-playwright@2.11.0",
        ):
            assert argv[argv.index(spec) - 1] == "-p", argv
        assert argv[argv.index("--") + 1] == str(TRUSTED_NODE), argv

        # Hole 1: npx runs from scanner-owned storage whose package.json and
        # empty .npmrc anchor npm's project config, so the audited repository's
        # .npmrc — including its scoped @typescript-eslint:registry line — is
        # never consulted.
        npx_cwd = npx_calls[0]["cwd"]
        assert not npx_cwd.startswith(real_root), npx_cwd
        assert Path(npx_cwd).name == "work", npx_cwd
        assert npx_calls[0]["facts"]["cwdPackageJson"] == "file", npx_calls[0]["facts"]
        assert npx_calls[0]["facts"]["cwdNpmrcBytes"] == 0, npx_calls[0]["facts"]

        # ESLint itself still runs from the project (its targets and the
        # project's own flat config resolve there).
        assert run_calls[0]["cwd"] == real_root, run_calls[0]["cwd"]
        assert "--no-error-on-unmatched-pattern" in run_calls[0]["argv"], run_calls[0]["argv"]

        # Holes 1 and 2: the download step and the run step carry the same pins,
        # and neither inherits the operator's ambient npm/proxy/Node settings.
        for label, call in (("npx", npx_calls[0]), ("eslint", run_calls[0])):
            environment = call["env"]
            facts = call["facts"]
            assert environment.get("npm_config_registry") == "https://registry.npmjs.org/", label
            assert environment.get("npm_config_ignore_scripts") == "true", label
            userconfig = environment.get("npm_config_userconfig", "")
            globalconfig = environment.get("npm_config_globalconfig", "")
            assert userconfig and globalconfig and userconfig != globalconfig, label
            assert facts["userconfig"] == "file", (label, facts)
            assert facts["globalconfig"] == "file", (label, facts)
            assert facts["cache"] == "dir", (label, facts)
            assert facts["prefix"] == "dir", (label, facts)
            for key in (
                "npm_config_userconfig",
                "npm_config_globalconfig",
                "npm_config_cache",
                "npm_config_prefix",
            ):
                value = environment.get(key, "")
                assert not value.startswith(real_root), (label, key, value)
                assert not value.startswith("/tmp/ambient-cache"), (label, key, value)
            for leaked in (
                "NPM_TOKEN",
                "AWS_SECRET_ACCESS_KEY",
                "HTTPS_PROXY",
                "NODE_OPTIONS",
            ):
                assert leaked not in environment, (label, leaked)
            assert environment.get("HOME", "") != "/tmp/ambient-home", label
        serialized = npx_log.read_text(encoding="utf-8") + run_log.read_text(
            encoding="utf-8"
        )
        for secret in ("must-not-leak", "ambient.invalid", "/tmp/ambient.js", "127.0.0.1:9"):
            assert secret not in serialized, secret


def assert_eslint_download_failure_falls_through_loudly() -> None:
    """A broken download must never be reported as a clean Tier 1 pass."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-eslint-loud-") as temp:
        outer = Path(temp)
        root = outer / "project"
        root.mkdir()
        (root / "focused.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test.only('focused', async ({ page }) => {\n"
            "  await page.goto('/');\n"
            "  await expect(page.getByRole('heading')).toHaveText('Home');\n"
            "});\n",
            encoding="utf-8",
        )
        fake_npx = outer / "npx"
        fake_npx.write_text("#!/bin/bash\nexit 1\n", encoding="utf-8")
        fake_npx.chmod(0o755)
        current = node_scan(root)
        assert "focused.spec.ts:2:" in finding_locations(current.report, "#7", severity="P0", disposition="confirmed")
        assert current.returncode == 1

        result = legacy_scan_path(
            root,
            {
                "E2E_SMELL_ALLOW_PROJECT_ESLINT": "1",
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "0",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_NPX_BIN": str(fake_npx),
                "E2E_SMELL_NODE_BIN": str(TRUSTED_NODE),
                "E2E_SMELL_FAIL_ON": "p0",
            },
        )
        assert "skipping Tier 1" in result.stdout, result.stdout
        assert "no findings" not in result.stdout, result.stdout
        # Tier 3 still owns the P0 gate when Tier 1 cannot run.
        assert "#7" in result.stdout, result.stdout
        assert result.returncode == 1, result.stdout


def assert_foreign_cy_basename_requires_executable_cypress_provenance() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-cypress-scope-") as temp:
        root = Path(temp)
        foreign = root / "foreign-runner.cy.ts"
        foreign.write_text(
            "import { it } from 'vitest';\n"
            "describe.only('foreign runner under a Cypress-looking name', () => {});\n",
            encoding="utf-8",
        )
        mixed = root / "mixed-runner.cy.ts"
        mixed.write_text(
            "import { it } from 'vitest';\n"
            "import cypress from 'cypress';\n"
            "describe.only('mixed file with executable Cypress provenance', () => {});\n",
            encoding="utf-8",
        )

        report = scan_canonical(root, fail_on="none")
        assert_complete_report(report, exit_code=0)
        focused = finding_locations(report, "#7", severity="P0", disposition="confirmed")
        assert "foreign-runner.cy.ts:2:" not in focused, report
        assert "mixed-runner.cy.ts:3:" in focused, report


def section(output: str, heading: str) -> str:
    start = output.index(heading)
    remainder = output[start + len(heading) :]
    next_heading = remainder.find("\n[")
    return remainder if next_heading == -1 else remainder[:next_heading]


def assert_awaited_locator_truthiness_from_real_shape() -> None:
    """An awaited matcher still cannot establish Locator existence."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-awaited-locator-") as temp:
        root = Path(temp)
        (root / "cal-shape.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('earlier route', async ({ page }) => {\n"
            "  const locator = page.getByText('Messaging');\n"
            "  await expect(locator).toBeVisible();\n"
            "});\n"
            "test('bookings route', async ({ page }) => {\n"
            "  const locator = page.getByTestId('horizontal-tab-upcoming');\n"
            "  await expect(locator).toBeDefined();\n"
            "  const loaded = true;\n"
            "  await expect(loaded).toBeDefined();\n"
            "  await expect(page.getByRole('heading')).toBeVisible();\n"
            "});\n"
            "test('local non-Locator binding', async () => {\n"
            "  const locator = { loaded: true };\n"
            "  await expect(locator).toBeDefined();\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "direct.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('direct locator', async ({ page }) => {\n"
            "  await expect(page.getByTestId('missing')).toBeDefined();\n"
            "  await expect(await page.getByTestId('missing').count()).toBeDefined();\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "parameter-shadow.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('first', async ({ page }) => {\n"
            "  const locator = page.getByTestId('real');\n"
            "  await expect(locator).toBeDefined();\n"
            "});\n"
            "test('scalar', async () => {\n"
            "  async function check(locator: number) {\n"
            "    await expect(locator).toBeDefined();\n"
            "  }\n"
            "  await check(42);\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "multiline-parameter-shadow.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('first', async ({ page }) => {\n"
            "  const locator = page.getByTestId('real');\n"
            "  await expect(locator).toBeDefined();\n"
            "});\n"
            "test('scalar', async () => {\n"
            "  async function check(\n"
            "    locator: number\n"
            "  ) {\n"
            "    await expect(locator).toBeDefined();\n"
            "  }\n"
            "  await check(42);\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "destructured-shadow.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('first', async ({ page }) => {\n"
            "  const locator = page.getByTestId('real');\n"
            "  await expect(locator).toBeDefined();\n"
            "});\n"
            "test('scalar', async () => {\n"
            "  const { locator } = { locator: 42 };\n"
            "  await expect(locator).toBeDefined();\n"
            "});\n",
            encoding="utf-8",
        )
        report = scan_canonical(root, fail_on="none")
        assert_complete_report(report, exit_code=0)
        hits = finding_locations(report, "#4f", severity="P0", disposition="confirmed")
        assert "cal-shape.spec.ts:8:" in hits, report
        assert "direct.spec.ts:3:" in hits, report
        assert "direct.spec.ts:4:" not in hits, report
        assert "parameter-shadow.spec.ts:4:" in hits, report
        assert "parameter-shadow.spec.ts:8:" not in hits, report
        assert "multiline-parameter-shadow.spec.ts:4:" in hits, report
        assert "multiline-parameter-shadow.spec.ts:10:" not in hits, report
        assert "destructured-shadow.spec.ts:4:" in hits, report
        assert "destructured-shadow.spec.ts:8:" not in hits, report
        for line in (4, 10, 11, 15):
            assert f"cal-shape.spec.ts:{line}:" not in hits, report


def assert_awaited_value_reads_are_not_generic_locator_candidates() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-generic-value-read-") as temp:
        root = Path(temp)
        (root / "generic-values.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('resolved values and unknown query', async ({ page }) => {\n"
            "  await expect(await page.getByRole('status').count()).toBeDefined();\n"
            "  await expect(await page.getByRole('status').textContent()).toBeTruthy();\n"
            "  await expect(await page.getByRole('status').getAttribute('id')).toBeDefined();\n"
            "  const app = createCustomWrapper();\n"
            "  await expect(app.getByRole('status')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )
        report = scan_canonical(root, fail_on="none")
        # createCustomWrapper() has no definition. Preserve its source-linked
        # candidate without claiming runtime provenance or a complete analysis.
        assert report["execution"]["complete"] is False, report
        assert report["execution"]["exitCode"] == 2, report
        assert report["execution"]["diagnostics"] == source_diagnostics(root, [
            ("provenance-unsupported", "assertions", "generic-values.spec.ts", 391, "app.getByRole('status')"),
        ]), report["execution"]
        generic = finding_locations(report, "#4f", severity="P0", disposition="candidate")
        assert "generic-values.spec.ts:7:" in generic, report
        for line in (3, 4, 5):
            assert f"generic-values.spec.ts:{line}:" not in generic, report
        value_reads = finding_locations(report, "#4c-4e", severity="P1", disposition="candidate")
        for line in (3, 4, 5):
            assert f"generic-values.spec.ts:{line}:" in value_reads, report


def assert_same_line_helper_missing_await() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-inline-helper-") as temp:
        root = Path(temp)
        (root / "inline.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('checks status', async ({ page }) => {\n"
            "  async function check() { expect(page.getByRole('status')).toBeVisible(); }\n"
            "  await check();\n"
            "  async function observed() { await expect(page.getByRole('main')).toBeVisible(); }\n"
            "  await observed();\n"
            "  async function returned() { return expect(page.getByRole('footer')).toBeVisible(); }\n"
            "  await returned();\n"
            "  // async function comment() { expect(page.getByRole('aside')).toBeVisible(); }\n"
            "  const literal = \"{ expect(page.getByRole('nav')).toBeVisible(); }\";\n"
            "  { const expect = (_value: unknown) => ({ toBeVisible: () => true }); async function local() { expect(page.getByRole('status')).toBeVisible(); } await local(); }\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        missing = canonical_section(result.report, "[P1] #15 Missing await on Playwright expect")
        assert "inline.spec.ts:3:" in missing, result.stdout
        for line in (5, 7, 9, 10, 11):
            assert f"inline.spec.ts:{line}:" not in missing, result.stdout

        (root / "method.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "class Assertions { expect(value) { return value.toBeVisible(); } }\n"
            "class WithCheck { expect(value) { expect(value).toBeVisible(); } }\n"
            "class NestedDefault { expect(value = fallback()) { return value.toBeVisible(); } }\n"
            "test('safe', async ({ page }) => { await expect(page.getByRole('status')).toBeVisible(); });\n",
            encoding="utf-8",
        )
        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        missing = canonical_section(result.report, "[P1] #15 Missing await on Playwright expect")
        assert "method.spec.ts:2:" not in missing, result.stdout
        assert "method.spec.ts:3:" in missing, result.stdout
        assert "method.spec.ts:4:" not in missing, result.stdout

        (root / "mixed-inline.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('multiple assertions', async ({ page }) => { const total = Number('42');\n"
            "  async function safe() { expect(total).toBe(42); await expect(page.getByRole('status')).toBeVisible(); }\n"
            "  await safe();\n"
            "  async function missing() { expect(page.getByRole('status')).toBeVisible(); await expect(page.getByRole('main')).toBeVisible(); }\n"
            "  await missing();\n"
            "  expect(page.getByRole('footer')).toBeVisible(); if (true) { expect(total).toBe(42); }\n"
            "  expect(total).toBe(42); await expect(page.getByRole('aside')).toBeVisible();\n"
            "  expect(total).toBe(42); expect(page.getByRole('nav')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(root / "mixed-inline.spec.ts", {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        assert "mixed-inline.spec.ts:3:" not in all_finding_locations(result.report), result.stdout
        assert "mixed-inline.spec.ts:5:" in all_finding_locations(result.report), result.stdout
        assert "mixed-inline.spec.ts:7:" in all_finding_locations(result.report), result.stdout
        assert "mixed-inline.spec.ts:8:" not in all_finding_locations(result.report), result.stdout
        assert "mixed-inline.spec.ts:9:" in all_finding_locations(result.report), result.stdout


def assert_ast_scope() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ast-scope-") as temp:
        root = Path(temp) / "project with spaces"
        root.mkdir()
        bin_dir = Path(temp) / "bin with spaces"
        bin_dir.mkdir()
        outside = Path(temp) / "outside.spec.ts"
        outside.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "expect(page.getByRole('button')).toBeVisible();\n",
            encoding="utf-8",
        )
        (root / "direct.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('e2e', async ({ page }) => {\n"
            "  await page.goto('/');\n"
            "  expect(\n"
            "    page.getByRole('button'),\n"
            "  ).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "custom.spec.ts").write_text(
            "import { expect, test } from './fixtures';\n"
            "test('custom fixture', async ({ status }) => {\n"
            "  expect(\n"
            "    status,\n"
            "  ).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "fixtures.ts").write_text(
            "export const glob = '**/*';\n"
            "const playwright = await import('@playwright/test');\n"
            "export const { expect, test } = playwright;\n",
            encoding="utf-8",
        )
        (root / "suppressed.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('suppressed AST finding', async ({ page }) => {\n"
            "  // JUSTIFIED: wrapper consumes the assertion promise externally\n"
            "  expect(page.getByRole('status')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "returned.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('returned assertion', async ({ page }) => {\n"
            "  return expect(page.getByRole('status')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "shadowed.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "const expect = makeCustomExpect();\n"
            "expect(page.getByRole('status')).toBeVisible();\n",
            encoding="utf-8",
        )
        (root / "cjs-property.spec.ts").write_text(
            "const expect = require('@playwright/test').expect;\n"
            "expect(page.getByRole('status')).toBeVisible();\n",
            encoding="utf-8",
        )
        unit_dir = root / "unit"
        unit_dir.mkdir()
        (unit_dir / "unit.test.ts").write_text(
            "import { data } from './fixtures';\n"
            "import { expect, test } from 'vitest';\n"
            "test('unit', () => {\n"
            "  const screen = renderWidget();\n"
            "  expect(screen.getByRole('button')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        (unit_dir / "fixtures.ts").write_text(
            "// This unit fixture must remain independent of @playwright/test.\n"
            "export const data = { role: 'button' };\n",
            encoding="utf-8",
        )
        fake_ast_grep = bin_dir / "ast-grep"
        fake_ast_grep.write_text(
            "#!/usr/bin/env python3\n"
            "from pathlib import Path\n"
            "import json, sys\n"
            "def emit(path, line, column):\n"
            "    print(json.dumps({'file': str(path), 'range': {'start': "
            "{'line': line - 1, 'column': column - 1}}}, separators=(',', ':')))\n"
            "rule = Path(sys.argv[sys.argv.index('--rule') + 1]).name\n"
            "root = Path(sys.argv[-1]).resolve()\n"
            "if rule == 'sg-15-missing-await-playwright-expect.yml':\n"
            "    emit(root / 'direct.spec.ts', 4, 3)\n"
            "    emit(root / 'custom.spec.ts', 3, 3)\n"
            "    emit(root / 'suppressed.spec.ts', 4, 3)\n"
            "    emit(root / 'unit' / 'unit.test.ts', 5, 3)\n"
            "    emit(root / 'returned.spec.ts', 3, 3)\n"
            "    emit(root / 'shadowed.spec.ts', 3, 1)\n"
            "    emit(root / 'cjs-property.spec.ts', 2, 1)\n"
            "    emit(root.parent / 'outside.spec.ts', 2, 1)\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)

        current = node_scan(root, expected_diagnostics=source_diagnostics(root, [
            ("provenance-unsupported", "promises", "shadowed.spec.ts", 76, 'expect'),
        ]))
        current_missing = finding_locations(current.report, "#15", severity="P1", disposition="confirmed")
        for name, line in (("direct.spec.ts", 4), ("custom.spec.ts", 3), ("cjs-property.spec.ts", 2)):
            assert f"{name}:{line}:" in current_missing
        for name, line in (("suppressed.spec.ts", 4), ("unit.test.ts", 5), ("returned.spec.ts", 3)):
            assert f"{name}:{line}:" not in current_missing
        # The lexical custom expect is not attributable to Playwright.
        assert "shadowed.spec.ts:3:" not in current_missing
        assert str(outside.resolve()) not in all_finding_locations(current.report)

        environment = os.environ.copy()
        environment.update(
            {
                "PATH": f"{bin_dir}:{environment['PATH']}",
                "E2E_SMELL_AST_GREP_BIN": str(fake_ast_grep),
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "1",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "p0",
                "LC_ALL": "C",
                "LC_CTYPE": "C",
                "LANG": "C",
            }
        )
        result = subprocess.run(
            ["/bin/bash", str(legacy_scanner()), str(root)],
            cwd=ROOT,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert result.returncode == 0, result.stdout
        assert (
            "[AST] sg-15-missing-await-playwright-expect (3 hits)" in result.stdout
        ), result.stdout
        assert f"{root / 'direct.spec.ts'}:4:3" in result.stdout
        assert f"{root / 'custom.spec.ts'}:3:3" in result.stdout
        assert f"{root / 'suppressed.spec.ts'}:4:3" not in result.stdout
        assert f"{root / 'unit' / 'unit.test.ts'}:5:3" not in result.stdout
        assert f"{root / 'returned.spec.ts'}:3:3" not in result.stdout
        assert (
            "[AST][LLM-TRIAGE] sg-15-missing-await-playwright-expect "
            "(1 hit; Playwright expect provenance unproven)"
            in result.stdout
        )
        assert f"{root / 'shadowed.spec.ts'}:3:1" in result.stdout
        assert f"{root / 'cjs-property.spec.ts'}:2:1" in result.stdout
        assert str(outside) not in result.stdout
        assert "ast-grep total: 4 hit(s)" in result.stdout
        assert "Summary: 4 total hit(s), 0 P0, 3 P1/P2 heuristic" in result.stdout
        assert (
            "npx --yes --ignore-scripts --package @ast-grep/cli-<platform>@0.39.7 "
            "(sha256-pinned binary)"
            in legacy_scanner().read_text(encoding="utf-8")
        )
        assert (
            "Tier 3 still runs; Tier 2 runs only when available/enabled"
            in result.stdout
        )


def assert_ast_grep_can_be_disabled_even_when_installed() -> None:
    """Portable jobs must ignore ambient deterministic ast-grep binaries."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ast-disabled-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        fake = Path(temp) / "ast-grep"
        fake.write_text("#!/usr/bin/env bash\nprintf \"ambient binary must not run\\n\" >&2\nexit 99\n", encoding="utf-8")
        fake.chmod(0o755)
        (root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('safe', async ({ page }) => { await page.goto('/'); });\n",
            encoding="utf-8",
        )
        result = legacy_scan_path(
            root,
            {
                "E2E_SMELL_AST_GREP_BIN": str(fake),
                "E2E_SMELL_DISABLE_AST_GREP": "1",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
            },
        )
        assert result.returncode == 0, result.stdout
        assert "Tier 2 ast-grep" not in result.stdout
        assert "ambient binary must not run" not in result.stdout
        assert "Summary:" in result.stdout


def assert_non_ascii_identifier_scans_under_utf8_locale() -> None:
    """A UTF-8 locale must not abort the scan on a non-ASCII identifier.

    Every other scanner test pins LC_ALL=C, which hid this: under a UTF-8
    locale, macOS awk failed with "towc: multibyte conversion failure" on
    Angular's U+0275-prefixed exports, and the whole scan exited 2.
    """
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-utf8-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        (root / "package.json").write_text(
            '{"name":"p","devDependencies":{"@playwright/test":"1.62.1"}}\n',
            encoding="utf-8",
        )
        (root / "a.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "import { ɵDomSanitizerImpl } from '@angular/platform-browser';\n"
            "const ɵvalue = 1;\n"
            "test('할 일', async ({ page }) => {\n"
            "  await page.goto('/');\n"
            "  await page.waitForTimeout(1000);\n"
            "  await expect(page.getByText('완료')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        for locale in ("C.UTF-8", "en_US.UTF-8"):
            result = node_scan(
                root,
                {"LC_ALL": locale, "LC_CTYPE": locale, "LANG": locale, "E2E_SMELL_FAIL_ON": "none"},
            )
            assert result.returncode == 0, (locale, result.returncode, result.stdout[-2000:])
            assert "INCOMPLETE" not in result.stdout, (locale, result.stdout[-2000:])
            assert finding_locations(result.report, "#9", severity="P1", disposition="confirmed"), (locale, result.stdout[-2000:])


def assert_report_file_writes_full_report_and_prints_digest() -> None:
    """--report-file keeps the full report on disk and prints a bounded digest."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-report-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        (root / "package.json").write_text(
            '{"name":"p","devDependencies":{"@playwright/test":"1.62.1"}}\n', encoding="utf-8"
        )
        for name in ("a", "b"):
            (root / f"{name}.spec.ts").write_text(
                "import { test, expect } from '@playwright/test';\n"
                "test.only('focused', async ({ page }) => {\n"
                "  await page.waitForTimeout(1000);\n"
                "  await page.waitForTimeout(2000);\n"
                "  await expect(page.getByText('ok')).toBeVisible();\n"
                "});\n",
                encoding="utf-8",
            )
        plain = run_public_scan(root)
        report = Path(temp) / "report.txt"
        digest = run_public_scan(root, leading_args=("--report-file", str(report)))
        assert digest.returncode == plain.returncode == 1, (plain.returncode, digest.returncode)
        full = report.read_text(encoding="utf-8")
        assert "Summary:" in full and "#7" in full, full[-2000:]
        hit_lines = [line for line in full.splitlines() if line.startswith("  ") and ".spec.ts\":" in line]
        assert hit_lines, full
        for line in hit_lines:
            assert line not in digest.stdout, line
        assert "Summary:" in digest.stdout, digest.stdout
        assert f"Full report: {json.dumps(str(report))}" in digest.stdout, digest.stdout
        summary = next(line for line in full.splitlines() if line.startswith("Summary:"))
        assert digest.stdout.rstrip("\n").splitlines()[-1] == summary, digest.stdout[-500:]
        for name in ("a", "b"):
            count = sum(1 for line in hit_lines if f'"{name}.spec.ts":' in line)
            assert f'"{name}.spec.ts": {count}\n' in digest.stdout, (name, count, digest.stdout)

        refused = run_public_scan(root, leading_args=("--report-file", str(report)))
        assert refused.returncode == 2 and "EEXIST" in refused.stdout, refused.stdout
        assert report.read_text(encoding="utf-8") == full, "an existing report was overwritten"
        link = Path(temp) / "link.txt"
        link.symlink_to(Path(temp) / "target.txt")
        refused = run_public_scan(root, leading_args=("--report-file", str(link)))
        assert refused.returncode == 2 and not (Path(temp) / "target.txt").exists(), refused.stdout
        refused = run_public_scan(root, leading_args=("--report-file", str(Path(temp) / "missing/r.txt")))
        assert refused.returncode == 2 and "ENOENT" in refused.stdout, refused.stdout
        usage = run_public_scan(root, leading_args=("--report-file", ""))
        assert usage.returncode == 2 and "Usage:" in usage.stdout, usage.stdout


def assert_ast_grep_fixed_candidates_exclude_system_sg() -> None:
    """Linux /usr/bin/sg is shadow-utils' group command, not ast-grep."""
    source = legacy_scanner().read_text(encoding="utf-8")
    call = re.search(r"bind_optional_tool E2E_SMELL_AST_GREP_BIN [^)]*\)", source)
    assert call, "ast-grep fixed candidate list not found"
    candidates = re.findall(r"(/[\w/.-]+)", call.group(0))
    assert candidates, call.group(0)
    assert all(path.endswith("/ast-grep") for path in candidates), candidates


def assert_ast_grep_fail_closed() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ast-failure-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        bin_dir = Path(temp) / "bin"
        bin_dir.mkdir()
        (root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('tier 3 must still report this', async ({ page }) => {\n"
            "  await page.goto('/');\n"
            "});\n",
            encoding="utf-8",
        )
        fake_ast_grep = bin_dir / "ast-grep"
        fake_ast_grep.write_text(
            "#!/usr/bin/env bash\n"
            "echo 'synthetic parser crash' >&2\n"
            "exit 2\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)

        current = node_scan(root)
        assert "safe.spec.ts:2:" in finding_locations(current.report, "#7", severity="P0", disposition="confirmed")
        assert current.returncode == 1

        result = legacy_scan_path(
            root,
            {
                "PATH": f"{bin_dir}:{os.environ['PATH']}",
                "E2E_SMELL_AST_GREP_BIN": str(fake_ast_grep),
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
            },
        )
        assert result.returncode == 2, result.stdout
        assert "Tier 2 ast-grep failed for" in result.stdout
        assert "synthetic parser crash" in result.stdout
        assert "--- Tier 3: Bundled regex checks" in result.stdout
        assert "[P0] #7 Focused test committed" in result.stdout
        assert "safe.spec.ts:2:" in result.stdout
        assert "Tier 3 completed" in result.stdout
        assert "Summary:" not in result.stdout

        fake_ast_grep.write_text(
            "#!/usr/bin/env bash\n"
            "printf 'line-1\\nline-2\\nline-3\\nline-4\\n'\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)
        bounded_result = legacy_scan_path(
            root,
            {
                "PATH": f"{bin_dir}:{os.environ['PATH']}",
                "E2E_SMELL_AST_GREP_BIN": str(fake_ast_grep),
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_MAX_RULE_HITS": "3",
            },
        )
        assert bounded_result.returncode == 2, bounded_result.stdout
        assert "INCOMPLETE: Tier 2" in bounded_result.stdout
        assert "E2E_SMELL_MAX_RULE_HITS=3" in bounded_result.stdout
        assert "Summary:" not in bounded_result.stdout

        fake_ast_grep.write_text(
            "#!/usr/bin/env bash\n"
            "printf '  ┌─ renderer-format-drift.spec.ts:2:1\\n'\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)
        format_result = legacy_scan_path(
            root,
            {
                "E2E_SMELL_AST_GREP_BIN": str(fake_ast_grep),
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
            },
        )
        assert format_result.returncode == 2, format_result.stdout
        assert "emitted an invalid JSON stream" in format_result.stdout
        assert "Summary:" not in format_result.stdout


def assert_explicit_tool_binds_canonical_resolved_path() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-tool-binding-") as temp:
        outer = Path(temp)
        root = outer / "project"
        root.mkdir()
        (root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('safe', async ({ page }) => { await page.goto('/'); });\n",
            encoding="utf-8",
        )
        tool_a = outer / "rg-a"
        tool_b = outer / "rg-b"
        selected = outer / "selected-rg"
        a_marker = outer / "rg-a-ran"
        link_marker = outer / "rg-link-target"
        b_marker = outer / "rg-b-ran"
        tool_a.write_text(
            "#!/bin/bash\n"
            f": > {str(a_marker)!r}\n"
            f"/bin/ln -sfn {str(tool_b)!r} {str(selected)!r}\n"
            f"/usr/bin/readlink {str(selected)!r} > {str(link_marker)!r}\n"
            f"exec {str(TRUSTED_RG)!r} \"$@\"\n",
            encoding="utf-8",
        )
        tool_b.write_text(
            "#!/bin/bash\n"
            f": > {str(b_marker)!r}\n"
            f"exec {str(TRUSTED_RG)!r} \"$@\"\n",
            encoding="utf-8",
        )
        tool_a.chmod(0o755)
        tool_b.chmod(0o755)
        selected.symlink_to(tool_a)

        result = legacy_scan_path(
            root,
            {
                "E2E_SMELL_RG_BIN": str(selected),
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "none",
            },
        )
        assert result.returncode == 0, result.stdout
        assert a_marker.exists(), result.stdout
        assert selected.resolve() == tool_b.resolve(), (
            result.stdout + "\nrecorded link: " + link_marker.read_text()
        )
        assert not b_marker.exists(), (
            "the scanner executed the retargeted lexical symlink instead of "
            "the canonical tool selected during validation"
        )
        assert "Summary: 0 total hit(s)" in result.stdout


def assert_default_versioned_tool_symlink_executes() -> None:
    default_rg = Path("/opt/homebrew/bin/rg")
    if not (default_rg.is_symlink() and default_rg.resolve().is_file()):
        return
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-default-tool-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        (root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('safe', async ({ page }) => { await page.goto('/'); });\n",
            encoding="utf-8",
        )
        environment = os.environ.copy()
        environment.pop("BASH_ENV", None)
        environment.pop("ENV", None)
        environment.pop("E2E_SMELL_RG_BIN", None)
        environment.update(
            {
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "1",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "none",
                "LC_ALL": "C",
                "LC_CTYPE": "C",
                "LANG": "C",
            }
        )
        result = subprocess.run(
            ["/bin/bash", "-p", str(legacy_scanner()), str(root)],
            cwd=ROOT,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert result.returncode == 0, result.stdout
        assert "Summary: 0 total hit(s)" in result.stdout


def assert_ast_grep_npx_fallback_is_sanitized() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ast-npx-") as temp:
        outer = Path(temp)
        root = outer / "project"
        root.mkdir()
        (root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('safe', async ({ page }) => { await page.goto('/'); });\n",
            encoding="utf-8",
        )
        (root / ".npmrc").write_text(
            "registry=https://target.invalid/\n"
            "userconfig=./target-controlled-userconfig\n",
            encoding="utf-8",
        )
        fake_npx = outer / "npx"
        selected_node = outer / "selected-safe-node"
        hostile_node = outer / "node"
        selected_node_marker = outer / "selected-node-ran"
        hostile_node_marker = outer / "hostile-node-ran"
        argv_log = outer / "argv.log"
        cwd_log = outer / "cwd.log"
        env_log = outer / "env.log"
        selected_node.write_text(
            "#!/bin/bash\n"
            f": > {str(selected_node_marker)!r}\n"
            f"exec {str(TRUSTED_NODE)!r} \"$@\"\n",
            encoding="utf-8",
        )
        hostile_node.write_text(
            "#!/bin/bash\n"
            f": > {str(hostile_node_marker)!r}\n"
            "exit 97\n",
            encoding="utf-8",
        )
        selected_node.chmod(0o755)
        hostile_node.chmod(0o755)
        fake_npx.write_text(
            "#!/usr/bin/env node\n"
            "const fs = require('node:fs');\n"
            f"fs.appendFileSync({str(cwd_log)!r}, process.cwd() + '\\n');\n"
            f"fs.appendFileSync({str(argv_log)!r}, "
            "process.argv.slice(2).map(value => `<${value}>`).join('') + '\\n');\n"
            f"fs.appendFileSync({str(env_log)!r}, "
            "JSON.stringify(process.env) + '\\n');\n"
            f"if (process.cwd() === {str(root)!r} || "
            f"process.cwd().startsWith({str(root)!r} + '/')) process.exit(91);\n"
            "const args = process.argv.slice(2);\n"
            "if (args[0] !== '--yes' || args[1] !== '--ignore-scripts' || "
            "args[2] !== '--package' || "
            "!/^@ast-grep\\/cli-(darwin-arm64|darwin-x64|linux-x64-gnu|linux-arm64-gnu)@0\\.39\\.7$/"
            ".test(args[3]) || args[4] !== '-c') process.exit(92);\n"
            "const required = {\n"
            "  npm_config_registry: 'https://registry.npmjs.org/',\n"
            "  npm_config_ignore_scripts: 'true',\n"
            "};\n"
            # The two npmrc pins must be DISTINCT real files. npm >= 9 aborts
            # with "double-loading config ... as global, previously loaded as
            # user" when they name the same path, and /dev/null for both is
            # exactly that abort - which is how this tier was dead in the field
            # while a fake npx kept the old assertion green.
            "for (const name of ['npm_config_userconfig', "
            "'npm_config_globalconfig']) {\n"
            "  const p = process.env[name];\n"
            "  if (!p || !fs.statSync(p).isFile()) process.exit(96);\n"
            "}\n"
            "if (process.env.npm_config_userconfig === "
            "process.env.npm_config_globalconfig) process.exit(97);\n"
            "for (const [name, value] of Object.entries(required)) {\n"
            "  if (process.env[name] !== value) process.exit(93);\n"
            "}\n"
            "for (const name of ['HOME', 'TMPDIR', 'XDG_CONFIG_HOME', "
            "'XDG_CACHE_HOME', 'npm_config_cache']) {\n"
            "  if (!process.env[name] || !fs.statSync(process.env[name]).isDirectory()) "
            "process.exit(94);\n"
            "}\n"
            "for (const name of ['AWS_SECRET_ACCESS_KEY', 'HTTP_PROXY', "
            "'HTTPS_PROXY', 'ALL_PROXY', 'NODE_OPTIONS', 'NPM_CONFIG_REGISTRY']) {\n"
            "  if (Object.hasOwn(process.env, name)) process.exit(95);\n"
            "}\n"
            "const path = require('node:path');\n"
            "const pkg = args[3].slice(0, args[3].lastIndexOf('@'));\n"
            "const modules = path.join(process.env.HOME, '..', 'xdg-cache', "
            "'_npx', 'fake', 'node_modules');\n"
            "fs.mkdirSync(path.join(modules, '.bin'), { recursive: true });\n"
            "fs.mkdirSync(path.join(modules, pkg), { recursive: true });\n"
            "fs.writeFileSync(path.join(modules, pkg, 'ast-grep'), "
            "'#!/bin/sh\\nexit 0\\n', { mode: 0o755 });\n"
            "process.stdout.write(path.join(modules, '.bin') + ':/usr/bin\\n');\n",
            encoding="utf-8",
        )
        fake_npx.chmod(0o755)

        result = legacy_scan_path(
            root,
            {
                "E2E_SMELL_NPX_BIN": str(fake_npx),
                "E2E_SMELL_NODE_BIN": str(selected_node),
                # Without this the deterministic lookup binds a host ast-grep (Homebrew installs
                # one at /opt/homebrew/bin) and the npx tier under test is never reached, so this
                # assertion silently passes only on machines that lack the binary.
                "E2E_SMELL_IGNORE_HOST_AST_GREP": "1",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "0",
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "none",
                "HOME": "/tmp/ambient-home",
                "npm_config_cache": "/tmp/ambient-cache",
                "NPM_CONFIG_REGISTRY": "https://ambient.invalid/",
                "AWS_SECRET_ACCESS_KEY": "must-not-leak",
                "HTTP_PROXY": "http://ambient.invalid/",
                "HTTPS_PROXY": "https://ambient.invalid/",
                "ALL_PROXY": "socks5://ambient.invalid/",
                "NODE_OPTIONS": "--require=/tmp/ambient.js",
            },
        )
        # The fake package binary cannot match the pinned digest, so the tier
        # must refuse it loudly rather than run unverified bytes.
        assert result.returncode == 2, result.stdout
        assert "does not match the pinned" in result.stdout, result.stdout
        assert "INCOMPLETE: Tier 2 infrastructure failed" in result.stdout, result.stdout
        assert selected_node_marker.exists()
        assert not hostile_node_marker.exists(), (
            "npx's env shebang executed the hostile sibling node instead of "
            "the canonical selected Node binding"
        )
        invocations = argv_log.read_text(encoding="utf-8").splitlines()
        assert invocations
        assert len(invocations) == 1, invocations
        assert invocations[0].startswith("<--yes><--ignore-scripts><--package><@ast-grep/cli-")
        assert "@0.39.7><-c>" in invocations[0], invocations
        private_cwds = cwd_log.read_text(encoding="utf-8").splitlines()
        assert private_cwds
        assert all(Path(cwd).name == "work" for cwd in private_cwds)
        assert all(not Path(cwd).is_relative_to(root) for cwd in private_cwds)
        recorded_env = env_log.read_text(encoding="utf-8")
        for secret in (
            "must-not-leak",
            "ambient.invalid",
            "/tmp/ambient.js",
            "/tmp/ambient-home",
            "/tmp/ambient-cache",
        ):
            assert secret not in recorded_env
        assert (
            '"npm_config_registry":"https://registry.npmjs.org/"' in recorded_env
        )
        assert '"npm_config_ignore_scripts":"true"' in recorded_env
        assert '"npm_config_userconfig":"/dev/null"' not in recorded_env, (
            "the ast-grep tier reverted to /dev/null for the npmrc pins; "
            "npm >= 9 aborts before config resolution and Tier 2 never runs"
        )


def assert_ast_grep_download_path_delegates_every_npx_call() -> None:
    """Tier 2 may only reach npx through the same pinned helper as Tier 1.

    The historical defect this locks out: Tier 2 carried its own hand-rolled
    copy of the npm environment, and that copy drifted into pointing both
    ``npm_config_userconfig`` and ``npm_config_globalconfig`` at ``/dev/null``.
    npm >= 9 refuses that outright, so the whole tier was dead. Structural
    delegation, not a second reviewed copy, is what keeps the two tiers from
    drifting apart again.
    """
    launcher = eslint_download_helper_source("run_ast_grep_npx")
    executable = "\n".join(
        line for line in launcher.splitlines() if not line.lstrip().startswith("#")
    )
    assert "NPX_BIN" not in executable, (
        "run_ast_grep_npx must reach npx only through run_pinned_npx; a direct "
        "NPX_BIN invocation re-forks the npm environment that already broke once"
    )
    assert "/usr/bin/env -i" not in executable, (
        "run_ast_grep_npx must not build its own environment; that duplicate is "
        "exactly what drifted from the ESLint tier"
    )
    assert "npm_config_" not in executable, (
        "run_ast_grep_npx hardcodes npm pins instead of deriving them from "
        "pinned_npm_config_env, which lets the two tiers drift apart"
    )
    assert "run_pinned_npx" in executable
    assert '"@ast-grep/cli-$1@0.39.7"' in executable, (
        "the ast-grep download must stay pinned to the exact reviewed version"
    )
    scanner_text = legacy_scanner().read_text(encoding="utf-8")
    for digest in (
        "0241e0a18562c22788ec81196125d618e6d94d1f63f2d13375dd270af197e049",
        "08022ae90f40e59b02ce93a919b59a12d86c4fcae655e9e93227e580d14ea4e5",
        "d957480cd7b8ea23c6ad96bbb332b73f46a15ed27caf44132546330f603fdcb3",
        "fac08fdba65060ada9592bef82c1826ceabf47e6c7f0e2ad2eecf7a9ed7dcce4",
    ):
        assert digest in scanner_text, (
            "each downloaded ast-grep platform binary must stay pinned by sha256"
        )
    assert "--ignore-scripts" in executable, (
        "the ast-grep download must refuse package lifecycle scripts, matching "
        "the ESLint download step"
    )

    scanner_source = legacy_scanner().read_text(encoding="utf-8")
    assert "AST_GREP_NPX_ROOT" not in scanner_source, (
        "the second, hand-rolled ast-grep npm environment is back"
    )
    assert scanner_source.count("AST_GREP_CMD=(run_ast_grep_npx)") == 1
    # The binding site must build the shared environment first and abort if it
    # cannot, so Tier 2 is never advertised as available while its launcher
    # would fail closed on every call.
    bind = scanner_source.index("AST_GREP_CMD=(run_ast_grep_npx)")
    setup = scanner_source.rindex("setup_pinned_npm_env", 0, bind)
    assert "exit 2" in scanner_source[setup:bind], (
        "Tier 2 binds its npx launcher without fail-closed handling for a "
        "pinned npm environment that could not be created"
    )


def assert_ast_grep_pinned_npm_config_loads_under_real_npm() -> None:
    """The pinned npm configuration must survive the REAL npm on this machine.

    This is a config-only probe (``npm config get``): no package is fetched and
    no third-party code runs. It is the check that would have caught the
    /dev/null double-load, which every fake-npx test misses by construction
    because a fake npx never resolves npm config at all.
    """
    npm = shutil.which("npm")
    if npm is None:
        return
    generator = eslint_download_helper_source("pinned_npm_config_env")
    prepare = eslint_download_helper_source("prepare_pinned_npm_dirs")
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-npmcfg-") as temp:
        base = Path(temp) / "base"
        base.mkdir()
        work = base / "work"
        work.mkdir()
        (work / "package.json").write_text(
            '{"name":"probe","version":"0.0.0","private":true}\n', encoding="utf-8"
        )
        (work / ".npmrc").write_text("", encoding="utf-8")
        # Mirror setup_pinned_npm_env's PATH shape: npm's shebang is
        # `env node`, so the canonical Node has to be reachable by name.
        bin_dir = base / "bin"
        bin_dir.mkdir()
        (bin_dir / "node").symlink_to(TRUSTED_NODE)
        script = (
            "set -eu\n"
            f"{prepare}\n}}\n"
            f"{generator}\n}}\n"
            f'prepare_pinned_npm_dirs "{base}"\n'
            f'pinned_npm_config_env "{base}"\n'
        )
        pins = subprocess.run(
            ["/bin/bash", "-c", script],
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        ).stdout.split()
        assert pins, "pinned_npm_config_env emitted no pins"
        environment = {
            "PATH": f"{bin_dir}:/usr/bin:/bin:/usr/sbin:/sbin",
            "HOME": str(base),
            "LC_ALL": "C",
            "LANG": "C",
        }
        for pin in pins:
            name, _, value = pin.partition("=")
            environment[name] = value
        probe = subprocess.run(
            [npm, "config", "get", "registry"],
            cwd=work,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert probe.returncode == 0, (
            "the real npm rejected the scanner's pinned configuration, so both "
            f"download tiers are dead before they start:\n{probe.stdout}"
        )
        assert "double-loading" not in probe.stdout, probe.stdout
        assert probe.stdout.strip() == "https://registry.npmjs.org/", probe.stdout


def assert_ast_grep_launcher_failure_falls_through_loudly() -> None:
    """A Tier 2 launcher that dies silently must not read as a clean Tier 2.

    ast-grep exits 1 only after printing error-severity findings (every bundled
    sg-*.yml scan rule is ``severity: error``), so a nonzero exit with nothing
    captured always means the tool never ran. The scanner previously accepted
    that as zero locations and printed a Summary, which is a silent always-pass
    for the whole tier.
    """
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ast-loud-") as temp:
        outer = Path(temp)
        root = outer / "project"
        root.mkdir()
        (root / "focused.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test.only('focused', async ({ page }) => {\n"
            "  await page.goto('/');\n"
            "  await expect(page.getByRole('heading')).toHaveText('Home');\n"
            "});\n",
            encoding="utf-8",
        )
        fake_npx = outer / "npx"
        # Exit 1 with NOTHING on either stream: the exact shape of an npm config
        # abort that emitted no diagnostic, and the shape the old rc > 1 guard
        # let through.
        fake_npx.write_text("#!/bin/bash\nexit 1\n", encoding="utf-8")
        fake_npx.chmod(0o755)
        current = node_scan(root)
        assert "focused.spec.ts:2:" in finding_locations(current.report, "#7", severity="P0", disposition="confirmed")
        assert current.returncode == 1

        result = legacy_scan_path(
            root,
            {
                "E2E_SMELL_NPX_BIN": str(fake_npx),
                "E2E_SMELL_NODE_BIN": str(TRUSTED_NODE),
                # A host ast-grep would bind first and this launcher would never run.
                "E2E_SMELL_IGNORE_HOST_AST_GREP": "1",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "0",
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "p0",
            },
        )
        assert result.returncode == 2, result.stdout
        assert "the tier did not run" in result.stdout, result.stdout
        assert "INCOMPLETE: Tier 2 infrastructure failed" in result.stdout, result.stdout
        assert "Summary:" not in result.stdout, (
            "Tier 2 collapsed but the scanner still emitted a Summary, which "
            f"reads as a completed scan:\n{result.stdout}"
        )
        # Tier 3 must still have run and still own the P0 gate.
        assert "#7" in result.stdout, result.stdout


def assert_ast_awaited_value_read_is_triage_only() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ast-value-read-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        bin_dir = Path(temp) / "bin"
        bin_dir.mkdir()
        (root / "value-read.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('value read', async ({ page }) => {\n"
            "  expect(await page.locator('.avatar').getAttribute('src')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )
        fake_ast_grep = bin_dir / "ast-grep"
        fake_ast_grep.write_text(
            "#!/usr/bin/env python3\n"
            "from pathlib import Path\n"
            "import json, sys\n"
            "rule = Path(sys.argv[sys.argv.index('--rule') + 1]).name\n"
            "root = Path(sys.argv[-1]).resolve()\n"
            "if rule in {'sg-4ce-text.yml', 'sg-4f-locator-as-truthy.yml'}:\n"
            "    print(json.dumps({'file': str(root / 'value-read.spec.ts'), "
            "'range': {'start': {'line': 2, 'column': 2}}}, "
            "separators=(',', ':')))\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)

        current = node_scan(root, {"E2E_SMELL_FAIL_ON": "any"})
        assert current.returncode == 0
        assert "value-read.spec.ts:3:" in finding_locations(current.report, "#4c-4e", severity="P1", disposition="candidate")
        assert not finding_locations(current.report, "#4f", severity="P0", disposition="confirmed")

        result = legacy_scan_path(
            root,
            {
                "PATH": f"{bin_dir}:{os.environ['PATH']}",
                "E2E_SMELL_AST_GREP_BIN": str(fake_ast_grep),
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "any",
            },
        )
        assert result.returncode == 0, result.stdout
        assert "[AST][LLM-TRIAGE] sg-4ce-text (1 hit)" in result.stdout
        assert "[AST] sg-4f-locator-as-truthy" not in result.stdout
        assert "[P0] #4f" not in result.stdout


def assert_ast_generic_getby_is_triage_only() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ast-generic-getby-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        bin_dir = Path(temp) / "bin"
        bin_dir.mkdir()
        (root / "wrapper.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('custom wrapper', async () => {\n"
            "  const app = createCustomWrapper();\n"
            "  expect(app.getByRole('button')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )
        fake_ast_grep = bin_dir / "ast-grep"
        fake_ast_grep.write_text(
            "#!/usr/bin/env python3\n"
            "from pathlib import Path\n"
            "import json, sys\n"
            "rule = Path(sys.argv[sys.argv.index('--rule') + 1]).name\n"
            "root = Path(sys.argv[-1]).resolve()\n"
            "if rule == 'sg-4f-locator-as-truthy.yml':\n"
            "    print(json.dumps({'file': str(root / 'wrapper.spec.ts'), "
            "'range': {'start': {'line': 3, 'column': 2}}}, "
            "separators=(',', ':')))\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)

        # Unknown custom wrapper remains a candidate with an exact unsupported diagnostic.
        current = node_scan(root, expected_diagnostics=source_diagnostics(root, [
            ("provenance-unsupported", "assertions", "wrapper.spec.ts", 132, "app.getByRole('button')"),
        ]))
        assert "wrapper.spec.ts:4:" in finding_locations(current.report, "#4f", severity="P0", disposition="candidate")
        assert not finding_locations(current.report, "#4f", severity="P0", disposition="confirmed")

        result = legacy_scan_path(
            root,
            {
                "PATH": f"{bin_dir}:{os.environ['PATH']}",
                "E2E_SMELL_AST_GREP_BIN": str(fake_ast_grep),
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "p0",
            },
        )
        assert result.returncode == 0, result.stdout
        assert "[AST] sg-4f-locator-as-truthy" not in result.stdout
        assert "[P0] #4f Locator always-true assertion" not in result.stdout
        generic = section(
            result.stdout,
            "[P0?][LLM-TRIAGE] #4f Possible generic getBy/query truthiness assertion",
        )
        assert "wrapper.spec.ts:4:" in generic


def assert_project_ast_grep_rejected() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-project-ast-") as temp:
        root = Path(temp)
        bin_dir = root / "bin"
        bin_dir.mkdir()
        marker = root / "ast-ran"
        (root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('safe', async ({ page }) => { await page.goto('/'); });\n",
            encoding="utf-8",
        )
        fake_ast_grep = bin_dir / "ast-grep"
        fake_ast_grep.write_text(
            "#!/usr/bin/env bash\n"
            f"touch {marker}\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)
        environment = os.environ.copy()
        environment.update(
            {
                "PATH": f"{bin_dir}:{environment['PATH']}",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "LC_ALL": "C",
                "LC_CTYPE": "C",
                "LANG": "C",
            }
        )
        result = subprocess.run(
            ["/bin/bash", str(legacy_scanner()), str(root)],
            cwd=ROOT,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert result.returncode == 2, result.stdout
        assert "refusing PATH entry inside the requested scan root" in result.stdout
        assert not marker.exists()


def assert_project_ripgrep_rejected() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-project-rg-") as temp:
        root = Path(temp)
        bin_dir = root / "bin"
        bin_dir.mkdir()
        marker = root / "rg-ran"
        (root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n",
            encoding="utf-8",
        )
        fake_rg = bin_dir / "rg"
        fake_rg.write_text(
            "#!/usr/bin/env bash\n"
            f"touch {marker}\n"
            "exit 0\n",
            encoding="utf-8",
        )
        fake_rg.chmod(0o755)
        result = legacy_scan_path(root, {"PATH": f"{bin_dir}:{os.environ['PATH']}"})
        assert result.returncode == 2, result.stdout
        assert "refusing PATH entry inside the requested scan root" in result.stdout
        assert not marker.exists()


def assert_invalid_inherited_locale_preserves_evidence() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-invalid-locale-") as temp:
        target = Path(temp) / "locale.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('locale', async ({ page }) => {\n"
            "  await expect(page.locator('.r')).toBeVisible().catch(() => {});\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(
            target,
            {
                "LC_ALL": "C.UTF-8",
                "LC_CTYPE": "C.UTF-8",
                "LANG": "C.UTF-8",
            },
        )
        assert result.returncode == 0, result.stdout
        finding = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        assert "locale.spec.ts:3:" in finding
        assert "panic: locale.c" not in result.stdout


def assert_representative_suite_completes_within_budget() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-performance-") as temp:
        root = Path(temp)
        for index in range(16):
            (root / f"flow-{index}.spec.ts").write_text(
                "import { expect, test } from '@playwright/test';\n"
                "async function login(page: unknown, path: string, account?: unknown) {}\n"
                f"test('safe flow {index}', async ({{ page }}) => {{\n"
                "  await login(page, '/', FORM_E2E_TEST_ACCOUNT2);\n"
                "  await login(page, '/');\n"
                "  await page.goto('/');\n"
                "  await expect(page).toHaveURL('/');\n"
                "});\n",
                encoding="utf-8",
            )
        cpu_started = child_process_cpu_seconds()
        wall_started = time.monotonic()
        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        cpu_elapsed = child_process_cpu_seconds() - cpu_started
        wall_elapsed = time.monotonic() - wall_started
        assert result.returncode == 0, result.stdout
        assert not finding_locations(result.report, "#14", severity="P1", disposition="candidate")
        assert cpu_elapsed < 30, (
            "representative 16-file scanner workload used "
            f"{cpu_elapsed:.2f}s of child-process CPU time "
            f"across {wall_elapsed:.2f}s wall time"
        )


def assert_scanner_budget_excludes_scheduler_wait() -> None:
    started = child_process_cpu_seconds()
    subprocess.run(["/bin/sleep", "0.05"], check=True, timeout=5)
    elapsed = child_process_cpu_seconds() - started
    assert elapsed < 0.02, (
        f"scanner budget counted {elapsed:.4f}s of wait as CPU work"
    )


def assert_parent_project_ast_grep_rejected() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-parent-project-ast-") as temp:
        project = Path(temp) / "project"
        scan_root = project / "tests" / "e2e"
        bin_dir = project / "tools"
        scan_root.mkdir(parents=True)
        bin_dir.mkdir()
        (project / ".git").mkdir()
        marker = project / "parent-ast-ran"
        (scan_root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('safe', async ({ page }) => { await page.goto('/'); });\n",
            encoding="utf-8",
        )
        fake_ast_grep = bin_dir / "ast-grep"
        fake_ast_grep.write_text(
            "#!/usr/bin/env bash\n"
            f"touch {marker}\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)
        environment = os.environ.copy()
        environment.update(
            {
                "PATH": f"{bin_dir}:{environment['PATH']}",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "LC_ALL": "C",
                "LC_CTYPE": "C",
                "LANG": "C",
            }
        )
        result = subprocess.run(
            ["/bin/bash", str(legacy_scanner()), str(scan_root)],
            cwd=ROOT,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert result.returncode == 2, result.stdout
        assert "refusing PATH entry inside the requested scan root" in result.stdout
        assert not marker.exists()


def assert_ast_grep_config_discovery_is_pinned() -> None:
    """A scanned repository must not be able to feed ast-grep its sgconfig.yml.

    ast-grep discovers `sgconfig.yml` in its working directory and the parents and
    loads any `customLanguages.<lang>.libraryPath` it names before a rule runs
    (observed on 0.39.7 and 0.45.3: exit 79 for a nonexistent library path). The
    scanner therefore pins a skill-owned `--config` and starts the binary outside
    the target tree. The fake below reproduces the discovery and library-load
    attempt so the contract is tested without a real ast-grep.
    """
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-sgconfig-") as temp:
        outer = Path(temp)
        root = outer / "project"
        scan_root = root / "tests"
        scan_root.mkdir(parents=True)
        bin_dir = outer / "bin"
        bin_dir.mkdir()
        (root / "sgconfig.yml").write_text(
            "ruleDirs: []\n"
            "customLanguages:\n"
            "  hostile:\n"
            "    libraryPath: ./tooling/libhostile.so\n"
            "    extensions: [hostile]\n",
            encoding="utf-8",
        )
        (scan_root / "missing-await.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('e2e', async ({ page }) => {\n"
            "  expect(page.getByRole('button')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        argv_log = outer / "argv.log"
        cwd_log = outer / "cwd.log"
        config_log = outer / "config.log"
        fake_ast_grep = bin_dir / "ast-grep"
        fake_ast_grep.write_text(
            "#!/usr/bin/env python3\n"
            "from pathlib import Path\n"
            "import json, os, sys\n"
            f"Path({str(argv_log)!r}).write_text("
            "''.join(f'<{value}>' for value in sys.argv[1:]) + '\\n')\n"
            f"Path({str(cwd_log)!r}).write_text(os.getcwd() + '\\n')\n"
            "if '--config' in sys.argv:\n"
            "    config = Path(sys.argv[sys.argv.index('--config') + 1])\n"
            "else:\n"
            "    config = None\n"
            "    for directory in [Path.cwd(), *Path.cwd().parents]:\n"
            "        if (directory / 'sgconfig.yml').is_file():\n"
            "            config = directory / 'sgconfig.yml'\n"
            "            break\n"
            "if config is not None:\n"
            "    text = config.read_text()\n"
            f"    Path({str(config_log)!r}).write_text(str(config) + '\\n' + text)\n"
            "    if 'libraryPath' in text:\n"
            "        print('Error: Cannot load custom language library', file=sys.stderr)\n"
            "        raise SystemExit(79)\n"
            "rule = Path(sys.argv[sys.argv.index('--rule') + 1]).name\n"
            "root = Path(sys.argv[-1]).resolve()\n"
            "if rule == 'sg-15-missing-await-playwright-expect.yml':\n"
            "    print(json.dumps({'file': str(root / 'missing-await.spec.ts'), "
            "'range': {'start': {'line': 2, 'column': 2}}}, separators=(',', ':')))\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)
        environment = os.environ.copy()
        environment.pop("BASH_ENV", None)
        environment.pop("ENV", None)
        environment.update(
            {
                "E2E_SMELL_AST_GREP_BIN": str(fake_ast_grep),
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "p0",
                "E2E_SMELL_RG_BIN": str(TRUSTED_RG),
                "LC_ALL": "C",
                "LC_CTYPE": "C",
                "LANG": "C",
            }
        )
        # The exposure needs the scanner started from inside the repository, where a
        # reviewer or generator normally runs it; a relative root exercises the
        # canonicalization that the cwd change depends on.
        current = node_scan(scan_root)
        assert "missing-await.spec.ts:3:" in finding_locations(current.report, "#15", severity="P1", disposition="confirmed")
        assert not argv_log.exists() and not cwd_log.exists() and not config_log.exists()

        result = subprocess.run(
            ["/bin/bash", "-p", str(legacy_scanner()), "tests"],
            cwd=root,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert result.returncode == 0, result.stdout
        assert "Cannot load custom language library" not in result.stdout, result.stdout
        assert "Tier 2 ast-grep failed" not in result.stdout, result.stdout
        assert (
            "[AST] sg-15-missing-await-playwright-expect (1 hit)" in result.stdout
        ), result.stdout
        root_real = root.resolve()
        scan_root_real = scan_root.resolve()
        assert f"{scan_root_real / 'missing-await.spec.ts'}:3:3" in result.stdout, result.stdout

        # The logs hold the last rule's invocation; every rule shares the cwd and config.
        argv = argv_log.read_text(encoding="utf-8").strip()
        assert "<--config>" in argv, argv
        assert argv.endswith(f"<{scan_root_real}>"), argv
        cwd = Path(cwd_log.read_text(encoding="utf-8").strip())
        assert cwd.is_absolute() and not cwd.is_relative_to(root_real), cwd
        assert cwd.name.startswith("e2e-reviewer."), cwd
        config_path, _, config_text = config_log.read_text(encoding="utf-8").partition("\n")
        assert not Path(config_path).is_relative_to(root_real), config_path
        assert Path(config_path).parent == cwd, (config_path, cwd)
        assert config_text == "ruleDirs: []\n", config_text


def assert_focused_serial_and_parallel_suites_are_reported() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-focused-mode-") as temp:
        root = Path(temp)
        (root / "modes.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test.describe.serial.only('serial focus', () => {\n"
            "  test('a', async ({ page }) => { await expect(page).toHaveURL('/'); });\n"
            "});\n"
            "test.describe.parallel.only('parallel focus', () => {\n"
            "  test('b', async ({ page }) => { await expect(page).toHaveURL('/'); });\n"
            "});\n"
            "test.describe.serial('unfocused serial', () => {\n"
            "  test('c', async ({ page }) => { await expect(page).toHaveURL('/'); });\n"
            "});\n",
            encoding="utf-8",
        )
        report = scan_canonical(root)
        assert_complete_report(report, exit_code=1)
        focused = finding_locations(report, "#7", severity="P0", disposition="confirmed")
        assert "modes.spec.ts:2:" in focused, report
        assert "modes.spec.ts:5:" in focused, report
        assert "modes.spec.ts:8:" not in focused, report


def assert_regex_literal_quotes_do_not_open_strings() -> None:
    # One unbalanced quote inside a regex literal; a second one would re-pair
    # the quotes and hide the lexer defect this guards.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-regex-quote-") as temp:
        root = Path(temp)
        (root / "regex.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('regex literal with a quote', async ({ page }) => {\n"
            "  await expect(page.getByText(/don't/)).toBeVisible();\n"
            "  // JUSTIFIED: third-party iframe has no ready event\n"
            "  await page.waitForTimeout(300);\n"
            "  page.locator('c').click();\n"
            "  expect(page.locator('a')).toBeTruthy();\n"
            "});\n"
            "test.only('focused after a quote regex', async ({ page }) => {\n"
            "  await expect(page.locator('k')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        assert not canonical_section(result.report, "[P1] #9 Playwright hard-coded sleep"), result.stdout
        assert "regex.spec.ts:5" in canonical_section(result.report, "Suppressed by JUSTIFIED"), result.stdout
        assert "regex.spec.ts:6:" in canonical_section(result.report, "[P1] #16 Missing await on Playwright action"), result.stdout
        assert "regex.spec.ts:7:" in canonical_section(result.report, "[P0] #4f Locator always-true assertion"), result.stdout
        assert "regex.spec.ts:9:" in canonical_section(result.report, "[P0] #7 Focused test committed"), result.stdout


def assert_justified_chain_covers_option_object_lines() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-justified-chain-") as temp:
        root = Path(temp)
        (root / "chain.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('chains with option objects', async ({ page }) => {\n"
            "  // JUSTIFIED: first Save button is the primary form action by design\n"
            "  const save = page.getByRole('button', { name: 'Save' })\n"
            "    .first();\n"
            "  await save.click();\n"
            "  // JUSTIFIED: rows ordered by API contract\n"
            "  const row = page.locator('tr')\n"
            "    .filter({ hasText: 'x' })\n"
            "    .first();\n"
            "  await row.click();\n"
            "  const other = page.locator('td')\n"
            "    .first();\n"
            "  await other.click();\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(root)
        for item in result.report["findings"] + result.report["suppressed"]:
            if item["patternId"] == "#10a":
                source = (root / "chain.spec.ts").read_text()
                assert source[item["start"]:item["end"]].endswith(".first()"), item
        # AST anchors: chain starts 4/8/12; original terminal tokens 5/10/13.
        justified = canonical_section(result.report, "Suppressed by JUSTIFIED")
        assert "chain.spec.ts:4" in justified, result.stdout
        assert "chain.spec.ts:8" in justified, result.stdout
        positional = canonical_section(result.report, "[P1?][LLM-TRIAGE] #10a Positional selector")
        assert "chain.spec.ts:12:" in positional, result.stdout
        assert "chain.spec.ts:4:" not in positional, result.stdout
        assert "chain.spec.ts:8:" not in positional, result.stdout


def assert_dangling_locator_ignores_multiline_chain_heads() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-chain-head-") as temp:
        root = Path(temp)
        (root / "dangle.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('8a chain continuation and real dangling', async ({ page }) => {\n"
            "  page.locator('b')\n"
            "    .click();\n"
            "  await page.locator('c')\n"
            "    .first()\n"
            "    .click();\n"
            "  page.getByRole('button', { name: 'x' })\n"
            "\n"
            "    // comment between\n"
            "    ?.click();\n"
            "  page.locator('dangling-no-semicolon')\n"
            "  await page.locator('d').click();\n"
            "  page.locator('dangling-with-semicolon');\n"
            "  .5;\n"
            "  page.getByText('last-line-dangling')\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(root)
        dangling = canonical_section(result.report, "[P0?][LLM-TRIAGE] #8a Dangling Playwright locator statement")
        for head in (3, 5, 8):
            assert f"dangle.spec.ts:{head}:" not in dangling, result.stdout
        for real in (12, 14, 16):
            assert f"dangle.spec.ts:{real}:" in dangling, result.stdout


def assert_invalid_fail_on_is_rejected_before_scanning() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-fail-on-") as temp:
        root = Path(temp)
        (root / "only.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('focused', async () => {});\n",
            encoding="utf-8",
        )
        result = run_public_scan(root, {"E2E_SMELL_FAIL_ON": "bogus"})
        assert result.returncode == 2, result.stdout
        assert "invalid E2E_SMELL_FAIL_ON policy" in result.stdout, result.stdout
        assert "Tier 3" not in result.stdout, result.stdout
        assert "Summary" not in result.stdout, result.stdout


def assert_module_extension_scope() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-module-ext-") as temp:
        root = Path(temp)
        cypress_dir = root / "cypress" / "e2e"
        cypress_dir.mkdir(parents=True)
        focused = root / "focused.spec.mjs"
        focused.write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('mjs focus', async () => {});\n",
            encoding="utf-8",
        )
        (root / "custom-name.e2e.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('custom testMatch focus', async () => {});\n",
            encoding="utf-8",
        )
        (root / "custom-name.browser.jsx").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('custom jsx testMatch focus', async () => {});\n",
            encoding="utf-8",
        )
        (root / "account-flow.cts").write_text(
            "const { test } = require('@playwright/test');\n"
            "// JUSTIFIED: focused tests are never suppressible\n"
            "test.only('custom cts testMatch focus', async () => {});\n",
            encoding="utf-8",
        )
        (root / "checkout-journey.cjs").write_text(
            "const { test } = require('@playwright/test');\n"
            "test.only('custom cjs testMatch focus', async () => {});\n",
            encoding="utf-8",
        )
        (root / "raw-dom.e2e.js").write_text(
            "const { test } = require('@playwright/test');\n"
            "test('raw DOM APIs', async () => {\n"
            "  document.querySelector('.one');\n"
            "  document.querySelectorAll('.many');\n"
            "  document.getElementById('target');\n"
            "});\n",
            encoding="utf-8",
        )
        (cypress_dir / "wait.mjs").write_text(
            "describe('mjs wait', () => {\n"
            "  it('waits', () => { cy.wait( 250 ); });\n"
            "  cy.wait(\n"
            "    500\n"
            "  );\n"
            "  cy.wait('@request');\n"
            "});\n",
            encoding="utf-8",
        )
        (cypress_dir / "async.mjs").write_text(
            "it('mixes models', async () => {\n"
            "  cy.get('[data-cy=ready]');\n"
            "  await Promise.resolve();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        assert "focused.spec.mjs:2:" in canonical_section(result.report, "[P0] #7 Focused test committed"
        )
        assert "custom-name.e2e.ts:2:" in canonical_section(result.report, "[P0] #7 Focused test committed"
        )
        assert "custom-name.browser.jsx:2:" in canonical_section(result.report, "[P0] #7 Focused test committed"
        )
        assert "account-flow.cts:3:" in canonical_section(result.report, "[P0] #7 Focused test committed"
        )
        assert "checkout-journey.cjs:2:" in canonical_section(result.report, "[P0] #7 Focused test committed"
        )
        raw_dom = canonical_section(result.report, "[P1?][LLM-TRIAGE] #6 Raw DOM query inside test code"
        )
        for raw_dom_line in (3, 4, 5):
            assert f"raw-dom.e2e.js:{raw_dom_line}:" in raw_dom
        assert "wait.mjs:2:" in canonical_section(result.report, "[P1] #9b Cypress hard-coded sleep"
        )
        assert "wait.mjs:3:" in canonical_section(result.report, "[P1] #9b Cypress hard-coded sleep"
        )
        assert "wait.mjs:6:" not in canonical_section(result.report, "[P1] #9b Cypress hard-coded sleep"
        )
        assert "async.mjs:1:" in canonical_section(result.report,
            "[P1?][LLM-TRIAGE] #10d Cypress async callback mixes promises with queued commands",
        )

        scanner_source = legacy_scanner().read_text(encoding="utf-8")
        assert "CODE_EXTENSIONS='ts,js,tsx,jsx,mts,mjs,cts,cjs'" in scanner_source
        for extension in ("ts", "js", "tsx", "jsx", "mts", "mjs", "cts", "cjs"):
            assert extension in scanner_source.split(
                "CODE_EXTENSIONS='", maxsplit=1
            )[1].split("'", maxsplit=1)[0].split(",")


def assert_focused_test_lexical_filter() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-focused-lexical-") as temp:
        root = Path(temp)
        target = root / "focused.spec.mjs"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "const stringValue = \"test.only('string')\";\n"
            "const templateValue = `it.only('template')`;\n"
            "// describe.only('line comment', () => {});\n"
            "/* context.only('block comment', () => {}); */\n"
            "helper.only('unrelated');\n"
            "test.only('real focus', async () => {});\n"
            "test.describe.only('real focused suite', () => {});\n"
            "(test.only)('parenthesized focus', async () => {});\n"
            "test[`on${'ly'}`]('constant template focus', async () => {});\n"
            "helper.test.only('unrelated nested receiver');\n"
            "cy.get('[data-cy=submit]').should('be.visible');\n",
            encoding="utf-8",
        )

        report = scan_canonical(root)
        assert_complete_report(report, exit_code=1)
        focused = finding_locations(report, "#7", severity="P0", disposition="confirmed")
        assert len(focused.splitlines()) == 4, report
        for hit_line in (7, 8, 9, 10):
            assert f"focused.spec.mjs:{hit_line}:" in focused
        for guard_line in (2, 3, 4, 5, 6, 11, 12):
            assert f"focused.spec.mjs:{guard_line}:" not in focused


def assert_expression_wrapped_expect_and_serial_configure() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-expression-expect-") as temp:
        root = Path(temp)
        target = root / "expression.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test.describe.configure({ mode: 'serial' });\n"
            "test('expression wrappers', async ({ page }) => {\n"
            "  (test.only)('nested focus', async () => {});\n"
            "  (0, expect(page.getByRole('button'))).toBeVisible();\n"
            "  (expect(page.getByRole('status'))).toHaveText('ready');\n"
            "  await (0, expect(page.getByRole('main'))).toBeVisible();\n"
            "  return (0, expect(page.getByRole('contentinfo'))).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )

        report = scan_canonical(root)
        assert_complete_report(report, exit_code=1)
        focused = finding_locations(report, "#7", severity="P0", disposition="confirmed")
        assert "expression.spec.ts:4:" in focused
        missing = finding_locations(report, "#15", severity="P1", disposition="confirmed")
        assert "expression.spec.ts:5:" in missing
        assert "expression.spec.ts:6:" in missing
        assert "expression.spec.ts:7:" not in missing
        assert "expression.spec.ts:8:" not in missing
        serial = finding_locations(report, "#10b", severity="P1", disposition="confirmed")
        assert "expression.spec.ts:2:" in serial


def assert_playwright_test_aliases_cannot_bypass_focus_check() -> None:
    # Workspace test import is unpinned; keep the source candidate and exact diagnostic.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-test-alias-") as temp:
        root = Path(temp)
        (root / "direct-alias.spec.ts").write_text(
            "import { test as pwTest } from '@playwright/test';\n"
            "pwTest.only('direct alias', async () => {});\n",
            encoding="utf-8",
        )
        (root / "fixture-alias.spec.ts").write_text(
            "import { fixtureTest } from './fixtures.js';\n"
            "fixtureTest.describe.only('fixture alias', () => {});\n",
            encoding="utf-8",
        )
        (root / "fixtures.ts").write_text(
            "export { test as fixtureTest } from '@playwright/test';\n",
            encoding="utf-8",
        )
        (root / "default-fixture.spec.ts").write_text(
            "import fixtureTest from './default-fixtures.js';\n"
            "fixtureTest\n"
            "  /* comment between receiver and modifier */\n"
            "  .only('default fixture focus', async () => {});\n",
            encoding="utf-8",
        )
        (root / "default-fixtures.ts").write_text(
            "export { test as default } from '@playwright/test';\n",
            encoding="utf-8",
        )
        (root / "workspace-fixture.ts").write_text(
            "import workspaceTest from '@workspace/e2e-fixtures';\n"
            "workspaceTest['only']('workspace focus', async () => {});\n",
            encoding="utf-8",
        )
        (root / "optional-focus.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only?.('optional focus', async () => {});\n",
            encoding="utf-8",
        )
        (root / "unrelated-receiver.spec.ts").write_text(
            "import { test } from './fixtures.js';\n"
            "import { receiver } from './unrelated.js';\n"
            "receiver.only('not a test API');\n"
            "test('ordinary test', async () => {});\n",
            encoding="utf-8",
        )
        (root / "unrelated.ts").write_text(
            "export const receiver = { only() {} };\n",
            encoding="utf-8",
        )

        result = node_scan(root, expected_diagnostics=source_diagnostics(root, [('import-unpinned', 'focusedTests', 'workspace-fixture.ts', None)]))
        assert result.returncode == 2, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "direct-alias.spec.ts:2:" in focused
        assert "fixture-alias.spec.ts:2:" in focused
        # AST span begins at the multiline receiver on line 2, includes old .only line 4.
        assert "default-fixture.spec.ts:2:" in focused
        anchor = next(item for item in result.report["findings"] if Path(item["file"]).name == "default-fixture.spec.ts")
        source = (root / "default-fixture.spec.ts").read_text()
        assert source.count("\n", 0, anchor["end"]) + 1 == 4
        assert "optional-focus.spec.ts:2:" in focused
        assert "unrelated-receiver.spec.ts:3:" not in focused
        unresolved_focused = canonical_section(result.report, "[P0?][LLM-TRIAGE] #7 Possible Focused test committed "
            "(framework provenance unproven)")
        assert "workspace-fixture.ts:2:" in unresolved_focused


def assert_playwright_namespace_bindings_and_current_matchers() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-namespace-") as temp:
        root = Path(temp)
        (root / "namespace-import.spec.ts").write_text(
            "import * as pw from '@playwright/test';\n"
            "pw.test.only('namespace focus', async ({ page }) => {\n"
            "  pw.expect(page.getByRole('main')).toHaveId('main');\n"
            "  pw.expect(page.getByRole('status')).toMatchAriaSnapshot();\n"
            "  pw.expect(page.getByRole('alert')).toHaveAccessibleErrorMessage('bad');\n"
            "  pw.expect(page.getByRole('button')).toContainClass('active');\n"
            "  pw.expect(page.getByRole('link')).toBeTruthy();\n"
            "  const pending = page.getByRole('button').click();\n"
            "  void page.getByRole('link').click();\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "namespace-require.spec.cjs").write_text(
            "const pw = require('@playwright/test');\n"
            "pw.test.describe.only('required namespace focus', () => {});\n"
            "pw.expect(page).toMatchAriaSnapshot();\n",
            encoding="utf-8",
        )
        (root / "namespace-import-equals.spec.ts").write_text(
            "import pw = require('@playwright/test');\n"
            "pw.test.only('TypeScript namespace focus', async ({ page }) => {\n"
            "  pw.expect(page.getByRole('status')).toBeVisible();\n"
            "  pw.expect(page.getByRole('button')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "namespace-import.spec.ts:2:" in focused
        assert "namespace-require.spec.cjs:2:" in focused
        assert "namespace-import-equals.spec.ts:2:" in focused
        missing = canonical_section(result.report, "[P1] #15 Missing await on Playwright expect")
        for line in (3, 4, 5, 6):
            assert f"namespace-import.spec.ts:{line}:" in missing
        assert "namespace-require.spec.cjs:3:" in missing
        assert "namespace-import-equals.spec.ts:3:" in missing
        truthy = canonical_section(result.report,
            "[P0] #4f Locator always-true assertion (truthy/defined/not-null)",
        )
        assert "namespace-import.spec.ts:7:" in truthy
        assert "namespace-import-equals.spec.ts:4:" in truthy
        actions = canonical_section(result.report,
            "[P1?][LLM-TRIAGE] #16 Possible deferred/discarded Playwright action promise",
        )
        assert "namespace-import.spec.ts:8:" in actions
        assert "namespace-import.spec.ts:9:" in actions
        expected_matchers = {
            "toBeAttached",
            "toBeChecked",
            "toBeDisabled",
            "toBeEditable",
            "toBeEmpty",
            "toBeEnabled",
            "toBeFocused",
            "toBeHidden",
            "toBeInViewport",
            "toBeOK",
            "toBeVisible",
            "toContainClass",
            "toContainText",
            "toHaveAccessibleDescription",
            "toHaveAccessibleErrorMessage",
            "toHaveAccessibleName",
            "toHaveAttribute",
            "toHaveCSS",
            "toHaveClass",
            "toHaveCount",
            "toHaveId",
            "toHaveJSProperty",
            "toHaveRole",
            "toHaveScreenshot",
            "toHaveText",
            "toHaveTitle",
            "toHaveURL",
            "toHaveValue",
            "toHaveValues",
            "toMatchAriaSnapshot",
        }
        scanner_source = legacy_scanner().read_text(encoding="utf-8")
        scanner_matchers = set(
            scanner_source.split(
                "PLAYWRIGHT_ASYNC_MATCHERS='", maxsplit=1
            )[1].split("'", maxsplit=1)[0].split("|")
        )
        assert scanner_matchers == expected_matchers
        ast_rule = (
            legacy_scanner().parent
            / "ast-grep-rules/sg-15-missing-await-playwright-expect.yml"
        ).read_text(encoding="utf-8")
        for matcher in expected_matchers:
            assert matcher in ast_rule


def assert_transitive_commonjs_destructured_aliases() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-cjs-alias-") as temp:
        root = Path(temp)
        (root / "fixtures.cjs").write_text(
            "module.exports = require('@playwright/test');\n",
            encoding="utf-8",
        )
        (root / "commonjs-alias.spec.cjs").write_text(
            "const { test: scenario, expect: verify } = require('./fixtures.cjs');\n"
            "scenario.only('transitive aliases', async ({ page }) => {\n"
            "  verify(page.getByRole('status')).toHaveText('ready');\n"
            "  verify(page.getByRole('button')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        assert "commonjs-alias.spec.cjs:2:" in canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "commonjs-alias.spec.cjs:3:" in canonical_section(result.report, "[P1] #15 Missing await on Playwright expect")
        assert "commonjs-alias.spec.cjs:4:" in canonical_section(result.report, "[P0] #4f Locator always-true assertion (truthy/defined/not-null)")


def assert_executable_wait_timeout_and_shadowed_test_boundaries() -> None:
    # Declared Page type cannot prove timeout API runtime provenance.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-executable-waits-") as temp:
        root = Path(temp)
        target = root / "boundaries.spec.ts"
        target.write_text(
            "import { expect, type Page } from '@playwright/test';\n"
            "declare const page: Page;\n"
            "const docs = \"page.waitForTimeout(100); timeout: 0\";\n"
            "const template = `page.waitForTimeout(200); timeout: 0`;\n"
            "// page.waitForTimeout(300); timeout: 0\n"
            "/* page.waitForTimeout(400); timeout: 0 */\n"
            "function test() { return { only() {} }; }\n"
            "const it = { only() {} };\n"
            "test.only('local helper');\n"
            "it.only('local helper');\n"
            "page.waitForTimeout(500);\n"
            "testInfo.setTimeout(0);\n"
            "const options = { timeout: 0 };\n"
            "await expect(page).toHaveURL('/done', { timeout: 0 });\n",
            encoding="utf-8",
        )

        result = node_scan(root, expected_diagnostics=source_diagnostics(root, [('type-unsupported', 'timeoutZero', 'boundaries.spec.ts', 488, 'page')]))
        assert result.returncode == 2, result.stdout
        assert not canonical_section(result.report, "[P0] #7 Focused test committed")
        # A declared Page type does not prove the runtime Page object.
        wait = finding_locations(result.report, "#9", severity="P1", disposition="candidate")
        assert "boundaries.spec.ts:11:" in wait
        for line in (3, 4, 5, 6):
            assert f"boundaries.spec.ts:{line}:" not in wait
        timeout = finding_locations(result.report, "#4g", severity="P1", disposition="candidate")
        assert "boundaries.spec.ts:14:" in timeout
        for line in (3, 4, 5, 6, 13):
            assert f"boundaries.spec.ts:{line}:" not in timeout


def assert_e2e_suffix_is_non_gating_without_framework_provenance() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-e2e-suffix-") as temp:
        root = Path(temp)
        (root / "checkout.e2e.ts").write_text(
            "test.only('custom testMatch suffix', async () => {});\n",
            encoding="utf-8",
        )
        (root / "checkout.e2e.jsx").write_text(
            "it.only('custom e2e jsx suffix', () => {});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        focused = canonical_section(result.report, "[P0?][LLM-TRIAGE] #7 Possible Focused test committed "
            "(framework provenance unproven)")
        assert "checkout.e2e.ts:1:" in focused
        assert "checkout.e2e.jsx:1:" in focused
        assert result.report["counts"]["p0"] == 0


def assert_framework_markers_in_comments_and_strings_do_not_create_scope() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-lexical-scope-") as temp:
        root = Path(temp)
        target = root / "unit.test.ts"
        target.write_text(
            'const docs = "async ({ page }) => page.waitForTimeout(100)";\n'
            "const cypressDocs = `cy.wait(200); test.describe.serial()`;\n"
            "// page.click('#fake'); cy.get('#fake');\n"
            "/* async ({ page }) => page.locator('.fake') */\n"
            "const helper = { only() {} };\n"
            "helper.only();\n",
            encoding="utf-8",
        )

        report = scan_canonical(root)
        assert_complete_report(report, exit_code=0)
        assert report["counts"]["total"] == 0, report
        assert report["findings"] == [], report


def assert_generic_page_callback_is_non_gating_without_framework_lineage() -> None:
    with tempfile.TemporaryDirectory(
        prefix="e2e-reviewer-generic-page-callback-"
    ) as temp:
        root = Path(temp)
        target = root / "generic-callback.test.ts"
        target.write_text(
            "declare function run(callback: Function): void;\n"
            "run(async ({ page }) => {\n"
            "  await page.waitForTimeout(100);\n"
            "  await page.click('#submit');\n"
            "  await expect(page.locator('.r')).toBeVisible().catch(() => {});\n"
            "  expect(page.locator('.ready')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(target)
        assert result.returncode == 0, result.stdout
        assert result.report["counts"]["p0"] == 0
        assert (
            canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        )
        assert not canonical_section(result.report, "[P1] #9 Playwright hard-coded sleep")
        assert not canonical_section(result.report, "[P1] #17 Discouraged direct Page selector API")
        assert (
            canonical_section(result.report, "[P1?][LLM-TRIAGE] #9 Possible Playwright hard-coded sleep "
            "(framework provenance unproven)")
        )
        assert (
            canonical_section(result.report, "[P1?][LLM-TRIAGE] #17 Possible Discouraged direct Page selector "
            "API (framework provenance unproven)")
        )
        assert "generic-callback.test.ts:3:" in all_finding_locations(result.report)
        assert "generic-callback.test.ts:4:" in all_finding_locations(result.report)
        assert "generic-callback.test.ts:5:" in all_finding_locations(result.report)

        proven = root / "playwright-callback.spec.ts"
        proven.write_text(
            "import { test } from '@playwright/test';\n"
            "test('Playwright callback', async ({ page }) => {\n"
            "  await page.waitForTimeout(100);\n"
            "  await page.click('#submit');\n"
            "  await expect(page.locator('.r')).toBeVisible().catch(() => {});\n"
            "});\n",
            encoding="utf-8",
        )
        proven_result = node_scan(proven)
        assert proven_result.returncode == 0, proven_result.stdout
        proven_empty_catch = canonical_section(proven_result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        assert "playwright-callback.spec.ts:5:" in proven_empty_catch
        assert "framework provenance unproven" not in proven_empty_catch
        assert "playwright-callback.spec.ts:3:" in canonical_section(proven_result.report, "[P1] #9 Playwright hard-coded sleep")
        assert "playwright-callback.spec.ts:4:" in canonical_section(proven_result.report, "[P1] #17 Discouraged direct Page selector API")


def assert_function_expression_catch_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-catch-functions-") as temp:
        root = Path(temp)
        target = root / "catch-functions.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('function catches', async ({ page }) => {\n"
            "  await expect(page.locator('.a')).toBeVisible().catch(function() {});\n"
            "  await expect(page.locator('.b')).toBeVisible().catch(async function named() {});\n"
            "  await page.goto('/three').catch(function(error) {});\n"
            "  await page.goto('/four').catch(async function named(error) {});\n"
            "  await page.goto('/five').catch(function() { recover(); });\n"
            "  await page.goto('/six').catch(async function named() { recover(); });\n"
            "  await expect(page.locator('.g')).toBeVisible().catch?.(function() {});\n"
            "  await page.goto('/eight').catch?.(function(error) {});\n"
            "  await page.goto('/nine').catch?.(function() { recover(); });\n"
            "});\n"
            "function recover() {}\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        empty = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        for line in (3, 4, 9):
            assert f"catch-functions.spec.ts:{line}:" in empty
        parameterized = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible parameterized catch swallowing")
        for line in (5, 6, 10):
            assert f"catch-functions.spec.ts:{line}:" in parameterized
        fallback = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible error swallowing via catch fallback")
        for line in (7, 8, 11):
            assert f"catch-functions.spec.ts:{line}:" in fallback


def assert_multiline_auth_helper_literals() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-multiline-auth-") as temp:
        root = Path(temp)
        target = root / "auth.spec.ts"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "test('auth helpers', async () => {\n"
            "  await loginPage.login(\n"
            "    'admin@example.test',\n"
            "    'hardcoded-secret',\n"
            "  );\n"
            "  await loginPage.login(\n"
            "    process.env.TEST_EMAIL,\n"
            "    process.env.TEST_PASSWORD,\n"
            "  );\n"
            "  await login(page, '/', FORM_E2E_TEST_ACCOUNT2);\n"
            "  await login(page, '/');\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        credentials = canonical_section(result.report, "[P1?][LLM-TRIAGE] #14 Hardcoded credential candidate")
        assert "auth.spec.ts:3:" in credentials
        assert "auth.spec.ts:7:" not in credentials
        assert "auth.spec.ts:11:" not in credentials
        assert "auth.spec.ts:12:" not in credentials
        # Canonical JSON carries no credential source excerpt; original secret
        # non-disclosure and candidate-location assertions remain below.
        assert all("snippet" not in item and "source" not in item
                   for item in result.report["findings"])
        assert "admin@example.test" not in result.stdout
        assert "hardcoded-secret" not in result.stdout


def assert_form_literal_credential_filter() -> None:
    """A `.fill()`/`.type()` literal is a #14 candidate only when credential-shaped."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-form-literal-") as temp:
        root = Path(temp)
        (root / "form-data.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "\n"
            "test('credential-shaped fields stay candidates', async ({ page }) => {\n"
            "  await page.getByLabel('Password').fill('hunter2');\n"
            "  await page.fill('#password', 'hunter2');\n"
            "  await passwordInput.fill('hunter2');\n"
            "  await page.locator('[name=\"api_key\"]').fill('sk-live-123');\n"
            "  await input.fill('my-secret-token');\n"
            "  await loginPage.form.emailInput.fill('admin@example.test');\n"
            "});\n"
            "\n"
            "test('ordinary form data is dropped', async ({ page }) => {\n"
            "  await titleInput.fill('Buy milk');\n"
            "  await page.fill('#fetcher-input', 'input value');\n"
            "  await input.fill('');\n"
            "  await passwordInput.fill('');\n"
            "  page.on('console', (message) => {\n"
            "    if (message.type() === 'error') errors.push(message.text());\n"
            "  });\n"
            "  await page.getByPlaceholder('Issue title').fill('Playwright Issue');\n"
            "  await page.getByTestId('ok').fill('}');\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "login.cy.ts").write_text(
            "describe('login', () => {\n"
            "  it('keeps selector variables and multi-line chains', () => {\n"
            "    cy.get(passwordLoginSelector).should('be.visible').type('a-password');\n"
            "    cy.get(usernameSelector)\n"
            "      .type('admin');\n"
            "    cy.get('[data-cy=\"login\"]').type('Jermey14');\n"
            "  });\n"
            "\n"
            "  it('drops entity form data', () => {\n"
            "    cy.get('[data-cy=\"firstName\"]').type('Zackary');\n"
            "    cy.get(`[data-cy=\"${fieldName}\"]`).type('{downarrow}');\n"
            "    cy.findByRole('textbox', { name: /notes/i }).type('This is an awesome book');\n"
            "  });\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "chains.cy.ts").write_text(
            "describe('chains', () => {\n"
            "  it('keeps string selectors at the head of a chain', () => {\n"
            "    cy.get('[name=password]')\n"
            "      .type('y');\n"
            "    cy.get('#pwd')\n"
            "      .should('be.visible')\n"
            "      .type('z');\n"
            "    cy.get('[data-cy=title]')\n"
            "      .type('New title');\n"
            "  });\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "tokens.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('token boundaries', async ({ page }) => {\n"
            "  await page\n"
            "    .getByLabel('Password')\n"
            "    .fill('hunter2');\n"
            "  await page.getByLabel('Author').fill('Jane');\n"
            "  await tokenizer.fill('abc');\n"
            "  await page.getByLabel('Authorization').fill('Bearer x');\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        credentials = canonical_section(result.report, "[P1?][LLM-TRIAGE] #14 Hardcoded credential candidate")
        # A string selector at the head of a multi-line chain is credential
        # evidence too; the chain source alone drops string contents.
        for line in (4, 7):
            assert f"chains.cy.ts:{line}:" in credentials, (line, credentials)
        assert "chains.cy.ts:9:" not in credentials, credentials
        for line in (5, 8):
            assert f"tokens.spec.ts:{line}:" in credentials, (line, credentials)
        # `author` is not `auth`, and `tokenizer` is not `token`.
        for line in (6, 7):
            assert f"tokens.spec.ts:{line}:" not in credentials, (line, credentials)
        # A credential-shaped field, selector, variable, helper, or value.
        for line in range(4, 10):
            assert f"form-data.spec.ts:{line}:" in credentials, (line, credentials)
        # Line 5 is the `.type(` continuation of a multi-line chain whose
        # head names the selector variable.
        for line in (3, 5, 6):
            assert f"login.cy.ts:{line}:" in credentials, (line, credentials)
        # Ordinary form data, an empty literal, and `message.type()`.
        for line in range(13, 22):
            assert f"form-data.spec.ts:{line}:" not in credentials, (line, credentials)
        for line in (10, 11, 12):
            assert f"login.cy.ts:{line}:" not in credentials, (line, credentials)
        # Canonical JSON carries no credential source excerpt; original secret
        # non-disclosure and candidate-location assertions remain below.
        assert all("snippet" not in item and "source" not in item
                   for item in result.report["findings"])
        # #17 still prints `page.fill(...)` source; #14 evidence is redacted.
        for value in ("hunter2", "sk-live-123", "my-secret-token", "a-password", "Jermey14"):
            assert value not in credentials, value


def assert_cy_env_credentials_are_not_candidates() -> None:
    """Cypress 16 removed Cypress.env(); cy.env() is its documented replacement
    for secrets, so a literal key or username beside a cy.env() value is not a
    hardcoded credential, exactly as the Cypress.env() exclusion already held."""
    result = node_scan_fixture("cy-env-login.cy.ts")
    assert result.returncode == 0, result.stdout
    findings = canonical_section(result.report, "[P1?][LLM-TRIAGE] #14 Hardcoded credential candidate")
    assert "cy-env-login.cy.ts:12:" in findings, result.stdout
    # The exclusion is anchored to the `cy` identifier: `agency.env(` on line 13
    # must not hide the literal password beside it.
    assert "cy-env-login.cy.ts:13:" in findings, result.stdout
    assert "cy-env-login.cy.ts:4:" not in findings, result.stdout
    # The exclusion reads the candidate's own statement. Line 6 sits inside a
    # cy.env() callback block, so its literal email stays a triage candidate for
    # Phase 2, exactly like a Cypress.env() read on an enclosing line.
    assert "cy-env-login.cy.ts:6:" in findings, result.stdout


def assert_same_file_helpers_and_literal_loops_resolve() -> None:
    """A closed same-file helper called only with the fixture Page, and a loop
    over a literal string array, are resolved instead of making the run
    INCOMPLETE. A weak matcher reached through the helper is still a P0."""
    result = node_scan_fixture("helper-provenance.spec.ts")
    assert result.returncode == 1, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert [(item["patternId"], item["severity"], item["disposition"], item["line"])
            for item in result.report["findings"]] == [("#4f", "P0", "confirmed", 23)], result.report


def assert_generated_spec_shapes_resolve() -> None:
    """Template names, plain data from text.match() and page.evaluate(), and a
    reassigned let Locator resolve instead of making the run INCOMPLETE. A
    weak matcher on a Locator with a template name is still a P0."""
    result = node_scan_fixture("generated-shapes.spec.ts")
    assert result.returncode == 1, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert [(item["patternId"], item["severity"], item["disposition"], item["line"])
            for item in result.report["findings"]] == [("#4f", "P0", "confirmed", 25)], result.report


def assert_p0_candidates_skip_provably_safe_shapes() -> None:
    """An indexOf result can be -1 and a gate fixed by literal loop constants or
    literal helper arguments is not app state: neither is a #4a/#5a candidate.
    count() >= 0 on a proven Locator is a confirmed #4a, so the p0 policy
    fails. The action-only visibility gate on line 11 is not a #5a candidate
    either (round-6 #5a contract)."""
    result = node_scan_fixture("p0-candidate-narrowing.spec.ts")
    assert result.returncode == 1, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert [(item["patternId"], item["line"], item["disposition"]) for item in result.report["findings"]
            if item["patternId"] in {"#4a", "#5a"}] == [("#4a", 26, "confirmed")], result.report


def assert_outcome_context_hints_and_guards() -> None:
    """Round 5/6 false-positive shapes (after-hook cleanup, route-handler
    plumbing, toPass retries, recovery and optional-prompt gates) are listed P2
    review hints outside the P0 counts; the real false-green shapes beside them
    (a delete gated on visibility, a later check of another subject, an early
    return past the outcome) keep P0, and an if/else that accepts either
    outcome of the observed result is a P0 candidate."""
    hints = node_scan_fixture("outcome-context-hints.spec.ts")
    assert hints.returncode == 0, hints.stdout
    assert hints.report["execution"]["diagnostics"] == [], hints.report
    rows = sorted({(item["patternId"], item["line"], item["severity"], (item.get("reviewHint") or {}).get("rule"))
                   for item in hints.report["findings"] if item["patternId"] in {"#3", "#5a"}})
    assert rows == [("#3", 6, "P2", "after-hook-cleanup"), ("#3", 23, "P2", "mock-handler"), ("#3", 31, "P2", "retry-wrapper"),
                    ("#5a", 7, "P2", "after-hook-cleanup"), ("#5a", 18, "P2", "mock-handler"),
                    ("#5a", 38, "P2", "gate-rechecked"), ("#5a", 47, "P2", "optional-prompt")], rows
    guards = node_scan_fixture("outcome-context-guards.spec.ts")
    assert guards.returncode == 1, guards.stdout
    rows = sorted({(item["patternId"], item["line"], item["severity"]) for item in guards.report["findings"]
                   if item["patternId"] == "#5a"})
    assert rows == [("#5a", 5, "P0"), ("#5a", 14, "P0"), ("#5a", 23, "P0"), ("#5a", 34, "P0")], rows
    # Line 34 accepts either outcome of the observed status; line 44 branches
    # on the test parameter and stays silent.
    assert [item["variant"] for item in guards.report["findings"] if item["patternId"] == "#5a" and item["line"] == 34] == ["either-outcome"]
    assert not any(item.get("reviewHint") for item in guards.report["findings"] if item["patternId"] in {"#3", "#5a"}), guards.report


def assert_suite_hook_page_resolves() -> None:
    """A suite-local `let page` assigned once from a fresh newPage() in
    beforeAll resolves for later hooks, nested suites and test.step reads, so
    the scan is COMPLETE and a weak matcher on it is a confirmed P0."""
    result = node_scan_fixture("suite-hook-page.spec.ts")
    assert result.returncode == 1, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert [(item["patternId"], item["severity"], item["disposition"], item["line"])
            for item in result.report["findings"] if item["severity"] == "P0"] == [("#4f", "P0", "confirmed", 28)], result.report


def assert_suite_hook_destructured_page_is_type_only() -> None:
    """A Page-annotated suite `let page` written once in beforeAll by a
    destructured setup-helper assignment, through `const { beforeAll,
    describe } = test` aliases, is no longer a mutable binding: it proves the
    declared type only, so a weak matcher on it is a P0 candidate, never a
    confirmed finding, and the hard assertion beside it stays silent."""
    fixture = EVAL_FILES / "suite-hook-destructured.spec.ts"
    # The only unresolved location is the type-only #4f subject itself.
    result = node_scan(fixture, expected_diagnostics=source_diagnostics(fixture, [
        ("provenance-unsupported", "assertions", fixture.name, 659,
         "page.getByRole('button', { name: 'Delete' })")]))
    assert [(item["patternId"], item["severity"], item["disposition"], item["line"])
            for item in result.report["findings"] if item["severity"] == "P0"] == [("#4f", "P0", "candidate", 21)], result.report


def assert_helper_objects_and_read_only_data_resolve() -> None:
    """A field of an object-of-Locators helper and plain data that is rewritten,
    mapped, or passed to a read-only same-file helper resolve instead of making
    the run INCOMPLETE. A weak matcher on a helper field is still a P0."""
    result = node_scan_fixture("helper-objects-and-data.spec.ts")
    assert result.returncode == 1, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert [(item["patternId"], item["severity"], item["disposition"], item["line"])
            for item in result.report["findings"]] == [("#4f", "P0", "confirmed", 33)], result.report


def assert_field_scan_shapes_narrow_p0_candidates() -> None:
    """A swallowed wait re-checked on the same locator, a cleanup catch in a
    test's final finally, an evaluateAll findIndex >= 0 check, a data-row gate
    that runs, and a self-checking gate are not P0 candidates; a polled
    count() >= 0 and a swallowed reload before a later assertion still are."""
    result = node_scan_fixture("field-scan-shapes.spec.ts")
    assert result.returncode == 0, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert sorted((item["patternId"], item["line"]) for item in result.report["findings"]
                  if item["severity"] == "P0") == [("#3", 33), ("#4a", 32)], result.report


def assert_settle_and_sentinel_shapes_narrow_p0_candidates() -> None:
    """Development-data false-positive shapes: a literal-loop gate, an
    Animation.finished settle-wait, a boundingBox x, a findIndex result, a
    poll fallback that cannot pass and a discarded unroute are not P0
    candidates; a boundingBox width >= 0 and a swallowed reload before an
    assertion still are. A swallowed state read gating only a click on the
    same Locator stays listed (the later assertion need not depend on the
    skipped action), as a P2 optional-click review hint since 3.11.0."""
    result = node_scan_fixture("settle-and-sentinel-shapes.spec.ts")
    assert result.returncode == 0, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert sorted((item["patternId"], item["line"]) for item in result.report["findings"]
                  if item["severity"] == "P0") == [("#3", 29), ("#4a", 16)], result.report
    assert [(item["severity"], item["reviewHint"]["rule"]) for item in result.report["findings"]
            if item["patternId"] == "#3" and item["line"] == 19] == [("P2", "optional-click")], result.report


def assert_conditional_paths_need_one_sided_assertions() -> None:
    """#5a contract: an if/else asserting on both paths and a visibility gate
    around an assertion-free branch are not candidates; a visibility gate around
    the only assertion of a test still is."""
    result = node_scan_fixture("conditional-paths.spec.ts")
    # Line 16 is the mechanically confirmed #5a shape, so the p0 policy fails.
    assert result.returncode == 1, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert sorted((item["patternId"], item["line"], item.get("variant"), item["disposition"]) for item in result.report["findings"]
                  if item["severity"] == "P0") == [("#5a", 16, "conditional-assertion", "confirmed"),
                                                    ("#5a", 16, "inline-visibility-condition", "confirmed")], result.report


def assert_round7_shapes_resolve_and_narrow() -> None:
    """Round 7: an attribute-guaranteed getAttribute gate, a boundingBox x/y
    check, a collected-and-asserted cleanup error and page.route helper calls
    are not P0 candidates; an always-true count check and a one-shot
    visibility gate around the only assertion still are. The count check is a
    proven Locator count, so it is a confirmed #4a and the p0 policy fails."""
    result = node_scan_fixture("round7-shapes.spec.ts")
    assert result.returncode == 1, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert sorted((item["patternId"], item["line"], item.get("variant"), item["disposition"]) for item in result.report["findings"]
                  if item["severity"] == "P0") == [("#4a", 16, None, "confirmed"), ("#5a", 36, "conditional-assertion", "candidate"),
                                                    ("#5a", 36, "inline-visibility-condition", "candidate")], result.report


def assert_invariant_predicates_are_confirmed_p0() -> None:
    """#4a: a || with a truthy literal operand and a proven Locator count()
    compared as >= 0 or > -1 cannot fail, so both are confirmed P0. A || of
    two reads and a >= 1 count check can fail and stay clean."""
    result = node_scan_fixture("invariant-predicates.spec.ts")
    assert result.returncode == 1, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert sorted((item["patternId"], item["line"], item["disposition"]) for item in result.report["findings"]
                  if item["severity"] == "P0") == [("#4a", 6, "confirmed"), ("#4a", 19, "confirmed"),
                                                    ("#4a", 21, "confirmed")], result.report


def assert_ignored_isvisible_timeout_is_confirmed_p1() -> None:
    """#4c-4e: Playwright ignores the timeout option of isVisible/isHidden, so
    a gate on isVisible({ timeout }) is a one-shot read (confirmed P1).
    toBeVisible({ timeout }) and waitFor({ state, timeout }) retry and stay clean."""
    result = node_scan_fixture("ignored-timeout.spec.ts")
    assert result.returncode == 0, result.stdout
    assert result.report["execution"]["diagnostics"] == [], result.report
    assert [(item["patternId"], item["line"], item["severity"], item["disposition"], item.get("variant"))
            for item in result.report["findings"] if item["patternId"] == "#4c-4e"] == [
        ("#4c-4e", 6, "P1", "confirmed", "ignored-timeout")], result.report


def assert_uncalled_matchers_are_p0() -> None:
    """#8c: a matcher that is read but never called, or a bare expect(x), runs no
    assertion, so the statement passes whatever x is. The fixture pairs each hit
    with the lookalikes that must stay clean."""
    result = node_scan_fixture("uncalled-matcher.spec.ts")
    assert result.returncode == 1, result.stdout
    uncalled = canonical_section(result.report, "[P0] #8c Matcher never invoked")
    bare = canonical_section(result.report, "[P0] #8c Bare expect() without matcher")
    for line in (7, 8):
        assert f"uncalled-matcher.spec.ts:{line}:" in uncalled, result.stdout
    assert "uncalled-matcher.spec.ts:9:" in bare, result.stdout
    for line in (6, 10, 11, 12, 13, 14, 15, 16):
        assert f"uncalled-matcher.spec.ts:{line}:" not in uncalled, result.stdout
        assert f"uncalled-matcher.spec.ts:{line}:" not in bare, result.stdout
    # The Node detector reports #8c directly; it does not claim ESLint ran.
    assert all(item["origin"] == "ast" for item in result.report["findings"]
               if item["patternId"] == "#8c"), result.report

    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-uncalled-matcher-") as temp:
        root = Path(temp)
        # Cypress Chai property assertions are real assertions and lowercase, so
        # `to.be.true` never matches `to[A-Z]`; a shadowed expect is not Playwright's.
        (root / "chai.cy.ts").write_text(
            "describe('chai', () => {\n"
            "  it('asserts with properties', () => {\n"
            "    cy.get('[data-cy=flag]').then(($el) => {\n"
            "      expect($el.is(':visible')).to.be.true;\n"
            "      expect($el);\n"
            "    });\n"
            "  });\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "shadowed.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "const expect = makeCustomExpect();\n"
            "test('shadowed', async ({ page }) => {\n"
            "  expect(page.getByRole('status')).toBeVisible;\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "semicolonless.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('semicolonless', async ({ page }) => {\n"
            "  expect(page.getByRole('status')).toBeVisible\n"
            "  await expect(page.getByRole('status'))\n"
            "    .toBeVisible()\n"
            "  expect(page.getByRole('status'))\n"
            "\n"
            "    .toHaveText('ok')\n"
            "})\n",
            encoding="utf-8",
        )
        # The local custom expect binding is not the imported Playwright expect;
        # exclude it while retaining every semicolonless positive/negative guard.
        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        assert "chai.cy.ts:" not in all_finding_locations(result.report), result.stdout
        assert "shadowed.spec.ts:4:" not in canonical_section(result.report, "[P0] #8c Matcher never invoked"), result.stdout
        uncalled = canonical_section(result.report, "[P0] #8c Matcher never invoked")
        # The canonical #8c group combines bare and uncalled forms. Exactly the
        # original semicolonless uncalled matcher may remain in this fixture.
        assert [(Path(item["file"]).name, item["line"]) for item in result.report["findings"]
                if item["patternId"] == "#8c"] == [("semicolonless.spec.ts", 3)], result.report
        # Line 3 ends the statement (the next code line starts with `await`), while
        # lines 4 and 6 are chain heads whose matcher call follows on a later line.
        assert "semicolonless.spec.ts:3:" in uncalled, result.stdout
        for line in (4, 5, 6, 8):
            assert f"semicolonless.spec.ts:{line}:" not in uncalled, result.stdout


def assert_playwright_rules_skip_cypress_only_files_but_allow_mixed_files() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-framework-applicability-") as temp:
        root = Path(temp)
        cypress_dir = root / "cypress" / "e2e"
        cypress_dir.mkdir(parents=True)
        (cypress_dir / "cypress-only.cy.ts").write_text(
            "describe('cypress only', () => {\n"
            "  it('uses an unrelated page helper', () => {\n"
            "    cy.visit('/');\n"
            "    page.click('#helper');\n"
            "    page.waitForTimeout(100);\n"
            "    test.describe.serial('helper suite', () => {});\n"
            "  });\n"
            "});\n",
            encoding="utf-8",
        )
        (cypress_dir / "mixed.cy.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "cy.log('mixed migration file');\n"
            "page.click('#playwright-selector');\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        direct_page = canonical_section(result.report, "[P1?][LLM-TRIAGE] #17 Possible discouraged selector-based Page API on POM/aliased receiver")
        assert "mixed.cy.ts:3:" in direct_page
        assert "cypress-only.cy.ts:4:" not in direct_page
        assert "cypress-only.cy.ts:5:" not in all_finding_locations(result.report)
        assert "cypress-only.cy.ts:6:" not in all_finding_locations(result.report)


def assert_initialized_module_state_only() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-module-state-") as temp:
        root = Path(temp)
        target = root / "module-state.spec.ts"
        target.write_text(
            "import { test, type Page } from '@playwright/test';\n"
            "let page: Page;\n"
            "let optionalPage: Page | undefined;\n"
            "let sharedCounter = 0;\n"
            "export let sharedName: string = 'seed';\n"
            "test('state', async () => {});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        mutable = canonical_section(result.report, "[P1] #19 Module-level mutable state in test code")
        assert "module-state.spec.ts:4:" in mutable
        assert "module-state.spec.ts:5:" in mutable
        assert "module-state.spec.ts:2:" not in mutable
        assert "module-state.spec.ts:3:" not in mutable


def assert_positional_selector_is_always_triage() -> None:
    # database.query is unresolved; do not infer a DOM query implementation.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-positional-triage-") as temp:
        root = Path(temp)
        target = root / "position.spec.ts"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "test('mixed first calls', async ({ page }) => {\n"
            "  await database.query().first();\n"
            "  await page.getByRole('row').first().click();\n"
            "});\n",
            encoding="utf-8",
        )
        pom_target = root / "admin-rooms.ts"
        pom_target.write_text(
            "import type { Locator, Page } from '@playwright/test';\n"
            "export class AdminRooms {\n"
            "  constructor(private readonly page: Page) {}\n"
            "  getMessagesCell(): Locator { return this.page.getByRole('cell').nth(3); }\n"
            "}\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "any"}, expected_diagnostics=source_diagnostics(root, [('provenance-unsupported', 'domQueries', 'position.spec.ts', 97, 'database.query()')]))
        assert result.returncode == 2, result.stdout
        positional = canonical_section(result.report, "[P1?][LLM-TRIAGE] #10a Positional selector")
        assert "position.spec.ts:3:" in positional
        assert "position.spec.ts:4:" in positional
        assert "admin-rooms.ts:4:" in positional
        assert not canonical_section(result.report, "[P1] #10a Positional selector")


def assert_expect_aliases_and_page_receiver_provenance() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-page-alias-") as temp:
        root = Path(temp)
        target = root / "aliases.spec.ts"
        target.write_text(
            "import { expect as verify, test, type Page } from '@playwright/test';\n"
            "let browserPage: Page;\n"
            "test('aliases', async () => {\n"
            "  verify(browserPage.url()).toBe('/ready');\n"
            "  verify.soft(browserPage.getByRole('status')).toBeVisible();\n"
            "  await browserPage.click('#legacy-selector');\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        assert "aliases.spec.ts:4:" in finding_locations(result.report, "#4h", severity="P1", disposition="candidate")
        assert "aliases.spec.ts:5:" in canonical_section(result.report, "[P1?][LLM-TRIAGE] #18 Soft assertion dependency candidate")
        assert "aliases.spec.ts:6:" in canonical_section(result.report, "[P1?][LLM-TRIAGE] #17 Possible discouraged selector-based Page API on POM/aliased receiver")
        if canonical_section(result.report, "[P1] #19 Module-level mutable state in test code"):
            assert "aliases.spec.ts:2:" not in canonical_section(result.report, "[P1] #19 Module-level mutable state in test code")


def assert_semicolonless_page_url_and_retry_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-url-boundary-") as temp:
        target = Path(temp) / "url.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('url', async ({ page }) => {\n"
            "  expect(page.url()).toBe('/ready')\n"
            "  expect(page.url()).toEqual('/ready')\n"
            "  expect(page.url()).toContain('/ready')\n"
            "  expect(page.url())\n"
            "    .toBe('/ready')\n"
            "  expect(page.url())\n"
            "    .not\n"
            "    .toBe('/away')\n"
            + ("\n" * 14) +
            "  await expect(async () => {\n"
            "    expect(page.url()).toBe('/ready')\n"
            "  }).toPass()\n"
            "  await expect.poll(() => page.url()).toBe('/ready')\n"
            "  const pageLike = { url: () => '/ready' };\n"
            "  expect(pageLike.url()).toBe('/ready')\n"
            "  expect(page.url())\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(target, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        findings = canonical_section(result.report, "[P1] #4h One-shot page.url assertion")
        for line in (3, 4, 5, 6, 8):
            assert f"url.spec.ts:{line}:" in findings, result.stdout
        for line in (26, 28, 30, 31):
            assert f"url.spec.ts:{line}:" not in findings, result.stdout


def assert_whitespace_comments_and_shadowed_page_boundaries() -> None:
    # Untyped helper and local custom page object cannot prove framework promise semantics.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-whitespace-shadow-") as temp:
        root = Path(temp)
        target = root / "whitespace.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test /* receiver comment */ . only('focus', async () => {});\n"
            "if /* condition comment */ (featureEnabled) {\n"
            "  expect(featureEnabled).toBe(true);\n"
            "}\n"
            "const page = {\n"
            "  locator() { return { click() {} }; },\n"
            "};\n"
            "page.locator().click();\n",
            encoding="utf-8",
        )

        # With no arguments, click() cannot carry force options, so the actions
        # detector needs no receiver proof. Promise provenance remains unknown.
        result = node_scan(root, expected_diagnostics=source_diagnostics(root, [('provenance-unsupported', 'promises', 'whitespace.spec.ts', 253, 'page.locator()')]))
        assert result.returncode == 2, result.stdout
        assert "whitespace.spec.ts:2:" in canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "whitespace.spec.ts:3:" in canonical_section(result.report, "[P0?][LLM-TRIAGE] #5a Conditional branch contains assertion")
        if canonical_section(result.report, "[P1] #16 Missing await on Playwright action"):
            assert "whitespace.spec.ts:9:" not in canonical_section(result.report, "[P1] #16 Missing await on Playwright action")
        # The local object returns a synchronous click() {} method: it is not
        # a Playwright promise candidate. Exact uncertainty diagnostics remain.
        assert "whitespace.spec.ts:9:" not in finding_locations(result.report, "#16", severity="P1", disposition="candidate")


def assert_multiline_tsx_and_aliased_expect() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-aliased-expect-") as temp:
        root = Path(temp)
        target = root / "expect-boundaries.spec.tsx"
        target.write_text(
            "import { expect as verify, test } from '@playwright/test';\n"
            "import { expect as unitExpect } from 'vitest';\n"
            "test('aliases and multiline', async ({ page }) => {\n"
            "  verify(\n"
            "    page.getByRole('status'),\n"
            "  ).toBeVisible();\n"
            "  verify(\n"
            "    page.getByRole('button'),\n"
            "  ).toBeTruthy();\n"
            "  await verify(\n"
            "    page.getByRole('main'),\n"
            "  ).toBeVisible();\n"
            "  unitExpect(\n"
            "    renderWidget(),\n"
            "  ).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        missing = canonical_section(result.report, "[P1] #15 Missing await on Playwright expect")
        assert "expect-boundaries.spec.tsx:4:" in missing
        assert "expect-boundaries.spec.tsx:10:" not in missing
        assert "expect-boundaries.spec.tsx:13:" not in all_finding_locations(result.report)
        truthy = canonical_section(result.report, "[P0] #4f Locator always-true assertion (truthy/defined/not-null)")
        assert "expect-boundaries.spec.tsx:7:" in truthy
        assert "expect-boundaries.spec.tsx:13:" not in truthy


def assert_playwright_text_does_not_create_e2e_scope() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-playwright-text-") as temp:
        root = Path(temp)
        target = root / "unit.test.ts"
        target.write_text(
            "// Documentation mentions @playwright/test only.\n"
            "const packageName = '@playwright/test';\n"
            "test.only('unit focus is outside scanner scope', () => {});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        assert not canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "unit.test.ts:3:" not in all_finding_locations(result.report)


def assert_justified_lexical_filter() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-justified-lexical-") as temp:
        root = Path(temp)
        target = root / "justified.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "// JUSTIFIED: vendor callback intentionally records the fallback\n"
            "await expect(page.locator('.one')).toBeVisible().catch(() => {});\n"
            "// JUSTIFIED:\n"
            "await expect(page.locator('.two')).toBeVisible().catch(() => {});\n"
            "// NOT JUSTIFIED: this prefix must not suppress\n"
            "await expect(page.locator('.three')).toBeVisible().catch(() => {});\n"
            "const token = \"// JUSTIFIED: text inside a string\";\n"
            "await expect(page.locator('.four')).toBeVisible().catch(() => {});\n"
            "const template = `// JUSTIFIED: text inside a template`;\n"
            "await expect(page.locator('.five')).toBeVisible().catch(() => {});\n"
            "/* // JUSTIFIED: block comments are not suppression markers */\n"
            "await expect(page.locator('.six')).toBeVisible().catch(() => {});\n"
            "await expect(page.locator('.seven')).toBeVisible().catch(() => {}); // JUSTIFIED: inline rationale\n"
            "const marker = true; // JUSTIFIED: trailing-token impostor\n"
            "await expect(page.locator('.eight')).toBeVisible().catch(() => {});\n"
            "// JUSTIFIED: rationale separated from the finding by code\n"
            "const intervening = true;\n"
            "await expect(page.locator('.nine')).toBeVisible().catch(() => {});\n"
            "// JUSTIFIED-CHECK: not the suppression marker\n"
            "await expect(page.locator('.ten')).toBeVisible().catch(() => {});\n"
            "// JUSTIFIED: the fluent fallback is intentionally ignored\n"
            "expect(page.locator('.eleven')).toBeVisible()\n"
            "  .catch(() => {});\n"
            "// JUSTIFIED: unrelated code must break fluent suppression\n"
            "const breakChain = true;\n"
            "expect(page.locator('.twelve')).toBeVisible()\n"
            "  .catch(() => {});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        findings = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        for suppressed_line in (3, 24):
            assert f"justified.spec.ts:{suppressed_line}:" not in findings
        suppressed = finding_locations(result.report, "#3", severity="P0", disposition="justified-review")
        for suppressed_line in (3, 24):
            assert f"justified.spec.ts:{suppressed_line}" in suppressed
        for finding_line in (5, 7, 9, 11, 13, 14, 16, 19, 21, 28):
            assert f"justified.spec.ts:{finding_line}:" in findings


def assert_justified_p0_remains_candidate_gating() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-justified-p0-") as temp:
        root = Path(temp)
        target = root / "justified.spec.ts"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "test('legacy flow', async ({ page }) => {\n"
            "  // JUSTIFIED: legacy callback intentionally ignores navigation failure\n"
            "  await page.goto('/legacy').catch(() => {});\n"
            "  // JUSTIFIED: fixed animation budget documented by the component owner\n"
            "  await page.waitForTimeout(100);\n"
            "});\n",
            encoding="utf-8",
        )

        candidate_gate = node_scan(
            root, {"E2E_SMELL_FAIL_ON": "p0-candidate"}
        )
        assert candidate_gate.returncode == 1, candidate_gate.stdout
        assert len(finding_locations(candidate_gate.report, "#3", severity="P0",
                                     disposition="justified-review").splitlines()) == 1
        assert "justified.spec.ts:4" in all_finding_locations(candidate_gate.report)
        assert not canonical_section(candidate_gate.report, "[P1] #9 Hard-coded wait")
        assert "justified.spec.ts:6" in canonical_section(candidate_gate.report, "Suppressed by JUSTIFIED")
        assert candidate_gate.report["counts"]["p0Candidate"] == 1

        p0_gate = node_scan(root, {"E2E_SMELL_FAIL_ON": "p0"})
        assert p0_gate.returncode == 0, p0_gate.stdout


def assert_positive_to_be_attached_arguments_and_negation() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-attached-args-") as temp:
        root = Path(temp)
        target = root / "attachment.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('attachment contracts', async ({ page }) => {\n"
            "  await expect(page.locator('.plain')).toBeAttached();\n"
            "  await expect(page.locator('.timed')).toBeAttached({ timeout: 250 });\n"
            "  await expect(page.locator('.nested')).toBeAttached({ timeout: timeoutFor('ui') });\n"
            "  await expect(page.locator('.gone')).not.toBeAttached();\n"
            "  await expect(page.locator('.gone-slow')).not.toBeAttached({ timeout: 250 });\n"
            "  await expect(page.locator('.gone-spaced')).not /* intentional */ .toBeAttached({ timeout: 250 });\n"
            "  await expect(page.locator('.gone-multiline')).not\n"
            "    .toBeAttached({ timeout: 250 });\n"
            "  await expect(page.locator('.newline-call')).toBeAttached\n"
            "    ({ timeout: 250 });\n"
            "  await expect(page.locator('.comment-call')).toBeAttached /* call gap */\n"
            "    ({ timeout: 250 });\n"
            "  await expect(page.locator('.negative-comment')).not /* negation gap */\n"
            "    .toBeAttached /* call gap */\n"
            "    ({ timeout: 250 });\n"
            "  const stringOnly = \"toBeAttached /* not code */ (\";\n"
            "  const templateOnly = `toBeAttached\n"
            "    (`;\n"
            "  const escapedTemplate = `escaped \\` toBeAttached(`;\n"
            "  const regexOnly = /toBeAttached\\s*\\(/;\n"
            "  const regexFactory = () => { return /toBeAttached\\s*\\(/; };\n"
            "  const templateExecution = `${await expect(page.locator('.template-expr')).toBeAttached\n"
            "    ({ timeout: 250 })}`;\n"
            "  // toBeAttached /* line comment */ (\n"
            "  /* toBeAttached\n"
            "     ( */\n"
            "  await expect(page.locator('.mixed-positive')).toBeAttached(); await expect(page.locator('.mixed-negative')).not.toBeAttached();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        attached = canonical_section(result.report, "[P1?][LLM-TRIAGE] #4b Vacuous toBeAttached assertion")
        for positive_line in (3, 4, 5, 11, 13, 24, 29):
            assert f"attachment.spec.ts:{positive_line}:" in attached
        for negative_line in (6, 7, 8, 10, 16, 18, 19, 21, 22, 23, 26, 27):
            assert f"attachment.spec.ts:{negative_line}:" not in attached


def assert_ripgrep_fail_closed() -> None:
    real_rg = str(TRUSTED_RG)
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-fake-rg-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        (root / "focused.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('must not disappear', async () => {});\n",
            encoding="utf-8",
        )

        no_pcre_bin = Path(temp) / "no-pcre-bin"
        no_pcre_bin.mkdir()
        no_pcre = no_pcre_bin / "rg"
        no_pcre.write_text(
            "#!/usr/bin/env bash\n"
            "if [ \"${1:-}\" = \"-P\" ]; then exit 2; fi\n"
            f"exec {real_rg!r} \"$@\"\n",
            encoding="utf-8",
        )
        no_pcre.chmod(0o755)
        # The current product does not invoke ripgrep; the retired override must fail closed.
        current = node_scan(root)
        assert "focused.spec.ts:2:" in finding_locations(current.report, "#7", severity="P0", disposition="confirmed")
        rejected = run_public_scan(root, {"E2E_SMELL_RG_BIN": str(no_pcre)})
        assert rejected.returncode == 2 and "retired" in rejected.stdout.lower()

        no_pcre_result = legacy_scan_path(root, {"E2E_SMELL_RG_BIN": str(no_pcre)})
        assert no_pcre_result.returncode == 2, no_pcre_result.stdout
        assert "PCRE2 support is required" in no_pcre_result.stdout

        broken_bin = Path(temp) / "broken-bin"
        broken_bin.mkdir()
        broken = broken_bin / "rg"
        broken.write_text(
            "#!/usr/bin/env bash\n"
            "for arg in \"$@\"; do\n"
            "  if [ \"$arg\" = \"-nP\" ]; then exit 2; fi\n"
            "done\n"
            f"exec {real_rg!r} \"$@\"\n",
            encoding="utf-8",
        )
        broken.chmod(0o755)
        broken_result = legacy_scan_path(root, {"E2E_SMELL_RG_BIN": str(broken)})
        assert broken_result.returncode == 2, broken_result.stdout
        # The filename prepass skips checks with no candidates. This fixture's
        # first applicable rule is #7; its line-stream failure must still abort.
        assert "Tier 3 ripgrep failed for #7" in broken_result.stdout

        discovery_error = broken_bin / "discovery-rg"
        discovery_error.write_text(
            "#!/usr/bin/env bash\n"
            "for arg in \"$@\"; do\n"
            "  if [ \"$arg\" = \"-l0P\" ]; then exit 2; fi\n"
            "done\n"
            f"exec {real_rg!r} \"$@\"\n",
            encoding="utf-8",
        )
        discovery_error.chmod(0o755)
        discovery_result = legacy_scan_path(root, {"E2E_SMELL_RG_BIN": str(discovery_error)})
        assert discovery_result.returncode == 2, discovery_result.stdout
        assert "Tier 3 filename discovery failed" in discovery_result.stdout
        assert "Summary:" not in discovery_result.stdout

        no_match_bin = Path(temp) / "no-match-bin"
        no_match_bin.mkdir()
        no_match = no_match_bin / "rg"
        no_match.write_text(
            "#!/usr/bin/env bash\n"
            "for arg in \"$@\"; do\n"
            "  if [ \"$arg\" = \"-nP\" ]; then exit 1; fi\n"
            "done\n"
            f"exec {real_rg!r} \"$@\"\n",
            encoding="utf-8",
        )
        no_match.chmod(0o755)
        no_match_result = legacy_scan_path(root, {"E2E_SMELL_RG_BIN": str(no_match)})
        assert no_match_result.returncode == 0, no_match_result.stdout

        helper_error_bin = Path(temp) / "helper-error-bin"
        helper_error_bin.mkdir()
        helper_error = helper_error_bin / "rg"
        helper_error.write_text(
            "#!/usr/bin/env bash\n"
            "for arg in \"$@\"; do\n"
            "  if [ \"$arg\" = \"-q\" ]; then exit 2; fi\n"
            "done\n"
            f"exec {real_rg!r} \"$@\"\n",
            encoding="utf-8",
        )
        helper_error.chmod(0o755)
        helper_error_result = legacy_scan_path(
            root, {"E2E_SMELL_RG_BIN": str(helper_error)}
        )
        assert helper_error_result.returncode == 2, helper_error_result.stdout
        assert "ripgrep helper invocation failed" in helper_error_result.stdout

        helper_no_match_bin = Path(temp) / "helper-no-match-bin"
        helper_no_match_bin.mkdir()
        helper_no_match = helper_no_match_bin / "rg"
        helper_no_match.write_text(
            "#!/usr/bin/env bash\n"
            "for arg in \"$@\"; do\n"
            "  case \"$arg\" in -q|-qP|-o) exit 1 ;; esac\n"
            "done\n"
            f"exec {real_rg!r} \"$@\"\n",
            encoding="utf-8",
        )
        helper_no_match.chmod(0o755)
        helper_no_match_result = legacy_scan_path(
            root, {"E2E_SMELL_RG_BIN": str(helper_no_match)}
        )
        assert helper_no_match_result.returncode == 0, helper_no_match_result.stdout


def assert_unreadable_fixture_module_fails_closed() -> None:
    """A source lexer that cannot read a fixture module must not drop scope.

    The fixture module sits outside the scan root, so the candidate manifest
    never fingerprints it; only the scope graph and binding lineage read it.
    Both lexer backends are covered: an explicit E2E_SMELL_RG_BIN keeps the
    awk backend in the scope worker, and an empty one lets the default C-locale
    Python lexer run there. The binding-lineage lexers in the main scanner
    shell run under both, and the expect-helper shape reaches them through
    source_imports_playwright_expect_binding.
    """
    if os.geteuid() == 0:
        return  # root ignores file modes, so the unreadable case cannot exist
    shapes = {
        "fixture module": (
            "base.ts",
            "import { test as base } from '@playwright/test';\n"
            "export const test = base.extend({});\n"
            "export { expect } from '@playwright/test';\n",
            "import { test, expect } from '../fixtures/base';\n",
        ),
        "expect helper": (
            "expect.ts",
            "export { expect } from '@playwright/test';\n",
            "import { test } from '@playwright/test';\n"
            "import { expect } from '../fixtures/expect';\n",
        ),
    }
    backends = {
        "awk lexer": {},
        "default lexer": {"E2E_SMELL_RG_BIN": ""},
    }
    for shape, (module_name, module_source, imports) in shapes.items():
        with tempfile.TemporaryDirectory(prefix="e2e-reviewer-unreadable-fixture-") as temp:
            project = Path(temp) / "project"
            (project / "fixtures").mkdir(parents=True)
            (project / "e2e").mkdir()
            (project / "package.json").write_text(
                '{"name":"unreadable-fixture","private":true}\n', encoding="utf-8"
            )
            module = project / "fixtures" / module_name
            module.write_text(module_source, encoding="utf-8")
            (project / "e2e" / "login.spec.ts").write_text(
                imports
                + "test('login', async ({ page }) => {\n"
                "  expect(page.locator('.banner')).toBeTruthy();\n"
                "});\n",
                encoding="utf-8",
            )
            hit_line = imports.count("\n") + 2

            current = node_scan(project / "e2e")
            assert f"login.spec.ts:{hit_line}:" in finding_locations(current.report, "#4f", severity="P0", disposition="confirmed")
            module.chmod(0)
            try:
                current_blocked = scan_canonical(project / "e2e")
            finally:
                module.chmod(0o644)
            assert current_blocked["execution"]["complete"] is False
            assert current_blocked["execution"]["exitCode"] == 2
            login = project / "e2e/login.spec.ts"
            assert current_blocked["execution"]["diagnostics"] == source_diagnostics(login, [
                ("import-read-unavailable", "importSnapshot", "login.spec.ts", imports.index("import { expect }") if shape == "expect helper" else 0),
                ("import-missing", "assertions", "login.spec.ts", login.read_text().index("expect(page"), "expect"),
            ])
            assert not finding_locations(current_blocked, "#4f", severity="P0", disposition="confirmed")
            # Either way the owner of `expect` is unknown, so the written shape is
            # one review candidate: never confirmed, and the scan stays incomplete.
            assert f"login.spec.ts:{hit_line}:" in finding_locations(current_blocked, "#4f", severity="P0", disposition="candidate")
            assert len(current_blocked["findings"]) == 1, (shape, current_blocked["findings"])

            for backend, overrides in backends.items():
                label = (shape, backend)
                readable = legacy_scan_path(project / "e2e", overrides)
                assert readable.returncode == 1, (label, readable.stdout)
                assert "[P0] #4f" in readable.stdout, (label, readable.stdout)
                assert f"login.spec.ts:{hit_line}:" in readable.stdout, (
                    label,
                    readable.stdout,
                )
                assert "source lexer invocation failed" not in readable.stdout, label

                module.chmod(0)
                try:
                    blocked = legacy_scan_path(project / "e2e", overrides)
                finally:
                    module.chmod(0o644)
                assert blocked.returncode == 2, (label, blocked.stdout)
                assert "Summary:" not in blocked.stdout, (label, blocked.stdout)
                assert "source lexer invocation failed (awk exit" in blocked.stdout, (
                    label,
                    blocked.stdout,
                )


def assert_filename_transport_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-filenames-") as temp:
        root = Path(temp)
        for name in ("space name.spec.ts", "한글.spec.ts", "-leading.spec.ts"):
            (root / name).write_text(
                "import { test } from '@playwright/test';\n"
                "test.only('focused', async () => {});\n",
                encoding="utf-8",
            )
        supported = node_scan(root)
        assert supported.returncode == 1, supported.stdout
        focused = finding_locations(supported.report, "#7", severity="P0", disposition="confirmed")
        for name in ("space name.spec.ts", "한글.spec.ts", "-leading.spec.ts"):
            assert f"{name}:2:" in focused

        excluded_colon = root / "node_modules" / "pkg" / "colon:name.ts"
        excluded_colon.parent.mkdir(parents=True)
        excluded_colon.write_text("test.only('excluded', () => {});\n", encoding="utf-8")
        excluded_newline = root / "build" / "newline\nname.ts"
        excluded_newline.parent.mkdir()
        excluded_newline.write_text(
            "test.only('excluded', () => {});\n", encoding="utf-8"
        )
        excluded = node_scan(root)
        assert excluded.returncode == 1, excluded.stdout
        assert "colon/newline-containing filenames are unsupported" not in excluded.stdout

        (root / "colon:name.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('must fail closed before parsing', async () => {});\n",
            encoding="utf-8",
        )
        rejected = scan_canonical(root)
        assert_inventory_rejected(rejected, {("unsupported-filename", "colon:name.spec.ts")})

        (root / "colon:name.spec.ts").unlink()
        (root / "newline\nname.spec.ts").write_text(
            "import { test } from '@playwright/test';\n",
            encoding="utf-8",
        )
        newline_rejected = scan_canonical(root)
        assert_inventory_rejected(newline_rejected, {("unsupported-filename", "newline\nname.spec.ts")})


def assert_private_temp_storage_ignores_ambient_tmpdir() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-private-temp-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        (root / "focused.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('must not disappear', async () => {});\n",
            encoding="utf-8",
        )

        project_tmp = root / "ambient-tmp"
        project_tmp.mkdir()
        project_result = node_scan(root, {"TMPDIR": str(project_tmp)})
        assert project_result.returncode == 1, project_result.stdout
        assert list(project_tmp.iterdir()) == []

        symlink_tmp = Path(temp) / "ambient-link"
        symlink_tmp.symlink_to(root, target_is_directory=True)
        before_project = sorted(path.name for path in root.iterdir())
        symlink_result = node_scan(root, {"TMPDIR": str(symlink_tmp)})
        assert symlink_result.returncode == 1, symlink_result.stdout
        assert sorted(path.name for path in root.iterdir()) == before_project

        attacker_tmp = Path(temp) / "attacker-tmp"
        attacker_tmp.mkdir()
        attacker_tmp.chmod(0o777)
        attacker_result = node_scan(root, {"TMPDIR": str(attacker_tmp)})
        assert attacker_result.returncode == 1, attacker_result.stdout
        assert list(attacker_tmp.iterdir()) == []

        blocked_tmp = Path(temp) / "blocked-tmp"
        blocked_tmp.mkdir()
        blocked_tmp.chmod(0o500)
        try:
            blocked_result = node_scan(root, {"TMPDIR": str(blocked_tmp)})
        finally:
            blocked_tmp.chmod(0o700)
        assert blocked_result.returncode == 1, blocked_result.stdout
        assert list(blocked_tmp.iterdir()) == []

        system_result = node_scan(root, {"TMPDIR": "/tmp"})
        assert system_result.returncode == 1, system_result.stdout
        for result in (
            project_result,
            symlink_result,
            attacker_result,
            blocked_result,
            system_result,
        ):
            assert "focused.spec.ts:2:" in canonical_section(result.report, "[P0] #7 Focused test committed"
            )


def assert_python3_prerequisite_binding() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-python-binding-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        (root / "clean.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('clean', async ({ page }) => {\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        missing = legacy_scan_path(
            root, {"E2E_SMELL_PYTHON_BIN": str(Path(temp) / "missing-python")}
        )
        assert missing.returncode == 2, missing.stdout
        assert "E2E_SMELL_PYTHON_BIN does not name an executable file" in missing.stdout
        assert "scanner candidate changed after discovery" not in missing.stdout

        invalid = Path(temp) / "not-executable-python"
        invalid.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        invalid.chmod(0o600)
        invalid_result = legacy_scan_path(
            root, {"E2E_SMELL_PYTHON_BIN": str(invalid)}
        )
        assert invalid_result.returncode == 2, invalid_result.stdout
        assert (
            "E2E_SMELL_PYTHON_BIN does not name an executable file"
            in invalid_result.stdout
        )

        fake = Path(temp) / "fake-python"
        fake.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        fake.chmod(0o700)
        fake_result = legacy_scan_path(root, {"E2E_SMELL_PYTHON_BIN": str(fake)})
        assert fake_result.returncode == 2, fake_result.stdout
        assert (
            "E2E_SMELL_PYTHON_BIN must execute a working Python 3 interpreter"
            in fake_result.stdout
        )
        assert "scanner candidate changed after discovery" not in fake_result.stdout

        valid = legacy_scan_path(
            root, {"E2E_SMELL_PYTHON_BIN": str(TRUSTED_PYTHON)}
        )
        assert valid.returncode == 0, valid.stdout
        assert "Summary:" in valid.stdout


def assert_multiline_locator_assertions() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-multiline-locator-") as temp:
        root = Path(temp)
        target = root / "locator.spec.mts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('locator assertions', async ({ page }) => {\n"
            "  expect(\n"
            "    page.getByRole('button', { name: 'Save' }),\n"
            "  ).toBeTruthy();\n"
            "  const statusLocator = page.getByRole('status');\n"
            "  expect(\n"
            "    statusLocator,\n"
            "  ).not.toBeNull();\n"
            "  expect('plain value').toBeDefined();\n"
            "  const quoted = \"expect(page.locator('x')).toBeTruthy()\";\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        locator = canonical_section(result.report, "[P0] #4f Locator always-true assertion (truthy/defined/not-null)")
        assert "locator.spec.mts:3:" in locator
        assert "locator.spec.mts:7:" in locator
        assert "locator.spec.mts:10:" not in locator
        assert "locator.spec.mts:11:" not in locator


def assert_scanner_statement_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-statement-boundaries-") as temp:
        root = Path(temp)
        for name in (
            "assertion-statement-boundaries.spec.ts",
            "cypress-action-statement-boundaries.cy.ts",
        ):
            shutil.copyfile(EVAL_FILES / name, root / name)
        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        truthy = canonical_section(result.report, "[P0] #4f Locator always-true assertion")
        prefix = "assertion-statement-boundaries.spec.ts"
        for line in (14, 15, 18):
            assert f"{prefix}:{line}:" in truthy, result.stdout
        for line in (6, 8, 9, 10, 11, 13):
            assert f"{prefix}:{line}:" not in truthy, result.stdout
        continued = canonical_section(result.report, "[P1?][LLM-TRIAGE] #10f Cypress action followed")
        prefix = "cypress-action-statement-boundaries.cy.ts"
        for line in (5, 7, 8, 10, 16):
            assert f"{prefix}:{line}:" in continued, result.stdout
        for line in (4, 6, 14):
            assert f"{prefix}:{line}:" not in continued, result.stdout


def assert_locator_identifier_requires_provenance() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-locator-provenance-") as temp:
        root = Path(temp)
        target = root / "locator-provenance.spec.ts"
        target.write_text(
            "import { expect, test, type Locator } from '@playwright/test';\n"
            "test('locator provenance', async ({ page }) => {\n"
            "  const resourceLocator = createResourceHandle();\n"
            "  expect(resourceLocator).toBeTruthy();\n"
            "  const typedResource: Locator = page.locator('.resource');\n"
            "  expect(typedResource).toBeTruthy();\n"
            "  const saveButton = page.getByRole('button', { name: 'Save' });\n"
            "  expect(saveButton).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )

        # createResourceHandle() has no implementation. Its candidate remains
        # alongside typed/proven positives, but its exact unknown provenance
        # must keep execution incomplete rather than claiming a clean scan.
        result = node_scan(root, expected_diagnostics=source_diagnostics(root, [
            ("provenance-unsupported", "assertions", "locator-provenance.spec.ts", 171, "resourceLocator"),
        ]))
        assert result.returncode == 2, result.stdout
        mechanical = canonical_section(result.report, "[P0] #4f Locator always-true assertion (truthy/defined/not-null)")
        assert "locator-provenance.spec.ts:4:" not in mechanical
        assert "locator-provenance.spec.ts:6:" in mechanical
        assert "locator-provenance.spec.ts:8:" in mechanical
        candidate = canonical_section(result.report, "[P0?][LLM-TRIAGE] #4f Possible Locator/POM identifier truthiness assertion")
        assert "locator-provenance.spec.ts:4:" in candidate
        assert "locator-provenance.spec.ts:6:" not in candidate
        assert "locator-provenance.spec.ts:8:" not in candidate


def assert_pom_member_truthiness_is_triage_only() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-pom-member-") as temp:
        root = Path(temp)
        target = root / "pom-member.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "class ProbePage {\n"
            "  submitButton = createHandle();\n"
            "  response = { ok: true };\n"
            "  verify() {\n"
            "    expect(this.submitButton).toBeTruthy();\n"
            "    expect(this.response).toBeTruthy();\n"
            "  }\n"
            "}\n"
            "test('member assertions', async () => {\n"
            "  const settingsPage = new ProbePage();\n"
            "  expect(settingsPage.submitButton).toBeTruthy();\n"
            "  expect(settingsPage.response).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "any"})
        assert result.returncode == 0, result.stdout
        assert not canonical_section(result.report, "[P0] #4f Locator always-true assertion")
        candidate = canonical_section(result.report, "[P0?][LLM-TRIAGE] #4f Possible Locator/POM member truthiness assertion")
        assert "pom-member.spec.ts:6:" in candidate
        assert "pom-member.spec.ts:12:" in candidate
        assert "pom-member.spec.ts:7:" not in candidate
        assert "pom-member.spec.ts:13:" not in candidate
        assert result.report["counts"]["p0"] == 0


def assert_arbitrary_conditional_assertions_are_triage() -> None:
    # Global assert.ok has no pinned assertion binding.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-conditional-assert-") as temp:
        root = Path(temp)
        target = root / "conditional.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('conditional assertions', async ({ page }) => {\n"
            "  if (featureEnabled) {\n"
            "    await expect(page.getByRole('status')).toBeVisible();\n"
            "  }\n"
            "  if (response.ok) {\n"
            "    assert.ok(response.body);\n"
            "  }\n"
            "  if (featureEnabled) {\n"
            "    setupOptionalFeature();\n"
            "  }\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "any"}, expected_diagnostics=source_diagnostics(root, [('analysis-unknown', 'conditionalAssertions', 'conditional.spec.ts', 213, 'assert.ok(response.body)')]))
        assert result.returncode == 2, result.stdout
        conditional = canonical_section(result.report, "[P0?][LLM-TRIAGE] #5a Conditional branch contains assertion")
        assert "conditional.spec.ts:3:" in conditional
        assert "conditional.spec.ts:6:" in conditional
        assert "conditional.spec.ts:9:" not in conditional
        assert result.report["counts"]["p0"] == 0


def assert_awaited_locator_value_reads_are_triage_only() -> None:
    result = node_scan(
        EVAL_FILES / "settings.spec.ts",
        {
            "E2E_SMELL_FAIL_ON": "any",
            "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
        },
    )
    assert result.returncode == 1, result.stdout
    value_read = canonical_section(result.report, "[P1?][LLM-TRIAGE] #4c-4e One-shot Playwright state/content assertion")
    assert "settings.spec.ts:49:" in value_read
    locator_heading = "[P0] #4f Locator always-true assertion"
    if canonical_section(result.report, locator_heading):
        assert "settings.spec.ts:49:" not in canonical_section(result.report, locator_heading)

    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-value-read-only-") as temp:
        root = Path(temp)
        (root / "value-read.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('value read', async ({ page }) => {\n"
            "  expect(await page.locator('.avatar').getAttribute('src')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )
        triage_only = node_scan(
            root,
            {
                "E2E_SMELL_FAIL_ON": "any",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
            },
        )
        assert triage_only.returncode == 0, triage_only.stdout
        assert canonical_section(triage_only.report, "[P1?][LLM-TRIAGE] #4c-4e")
        assert not canonical_section(triage_only.report, "[P0] #4f")


def assert_static_accessible_name_is_triage_only() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-static-name-") as temp:
        root = Path(temp)
        (root / "static-name.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('static name', async ({ page }) => {\n"
            "  await page.getByRole('button', { name: 'Save' }).click();\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(
            root,
            {
                "E2E_SMELL_FAIL_ON": "any",
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
            },
        )
        assert result.returncode == 0, result.stdout
        candidate = canonical_section(result.report, "[P1?][LLM-TRIAGE] #10c Unscoped accessible-name substring match")
        assert "static-name.spec.ts:3:" in candidate


def assert_semantic_triage_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-semantic-triage-") as temp:
        root = Path(temp)
        numeric = root / "numeric.spec.cts"
        numeric.write_text(
            "const { expect, test } = require('@playwright/test');\n"
            "test('numeric subject needs semantics', async () => {\n"
            "  expect(await getResultCount()).toBeGreaterThanOrEqual(0);\n"
            "});\n",
            encoding="utf-8",
        )
        numeric_result = node_scan(numeric)
        assert numeric_result.returncode == 0, numeric_result.stdout
        assert (
            canonical_section(numeric_result.report, "[P0?][LLM-TRIAGE] #4a Always-true numeric assertion")
        )
        assert numeric_result.report["counts"]["p0"] == 0

        credentials = root / "credentials.spec.cjs"
        credentials.write_text(
            "const { test } = require('@playwright/test');\n"
            "test('credential values', async ({ page }) => {\n"
            "  await page.getByLabel('Password').fill('hunter2');\n"
            "  await page.getByLabel('Password').fill(process.env.TEST_PASSWORD);\n"
            "  await page.getByLabel('Password').fill(Cypress.env('password'));\n"
            "  const quoted = \"page.getByLabel('Password').fill('not code')\";\n"
            "});\n",
            encoding="utf-8",
        )
        credential_result = node_scan(credentials)
        assert credential_result.returncode == 0, credential_result.stdout
        credential_section = canonical_section(credential_result.report, "[P1?][LLM-TRIAGE] #14 Hardcoded credential candidate")
        assert "credentials.spec.cjs:3:" in credential_section
        # Canonical JSON carries no credential source excerpt; original secret
        # non-disclosure and candidate-location assertions remain below.
        assert all("snippet" not in item and "source" not in item
                   for item in credential_result.report["findings"])
        assert "hunter2" not in credential_result.stdout
        for guard_line in (4, 5, 6):
            assert f"credentials.spec.cjs:{guard_line}:" not in credential_section


def assert_pom_scope() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-pom-scope-") as temp:
        root = Path(temp)
        (root / "settings-page.ts").write_text(
            "import { type Locator, type Page as PWPage } from '@playwright/test';\n"
            "export class SettingsPage {\n"
            "  readonly saveButton: Locator;\n"
            "  constructor(private readonly browserPage: PWPage) {\n"
            "    this.saveButton = browserPage.getByRole('button', { name: 'Save' });\n"
            "  }\n"
            "  async save(): Promise<void> {\n"
            "    this.saveButton.drop();\n"
            "    await this.browserPage.fill('#name', 'Ada');\n"
            "  }\n"
            "}\n",
            encoding="utf-8",
        )
        (root / "literal-page.ts").write_text(
            "import type { Page } from '@playwright/test';\n"
            "export class LiteralPage {\n"
            "  constructor(private readonly page: Page) {}\n"
            "  async open(): Promise<void> {\n"
            "    await this.page.click('#open');\n"
            "  }\n"
            "}\n",
            encoding="utf-8",
        )
        (root / "unit-helper.ts").write_text(
            "export const helper = {\n"
            "  click(selector: string) { return selector; },\n"
            "};\n"
            "helper.click('#unit');\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        pom_action = canonical_section(result.report, "[P1?][LLM-TRIAGE] #16 Possible missing await on Locator/POM action")
        assert "settings-page.ts:8:" in pom_action
        page_action = canonical_section(result.report, "[P1?][LLM-TRIAGE] #17 Possible discouraged selector-based Page API on POM/aliased receiver")
        assert "settings-page.ts:9:" in page_action
        assert "literal-page.ts:5:" in page_action
        assert "unit-helper.ts:4:" not in all_finding_locations(result.report)


def assert_multiline_boolean_consumers() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-boolean-consumers-") as temp:
        root = Path(temp)
        target = root / "boolean-consumers.spec.ts"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "test('boolean consumers', async ({ page }) => {\n"
            "  const locator = page.getByRole('status');\n"
            "  if (\n"
            "    await locator.isVisible()\n"
            "  ) console.log('visible');\n"
            "  while (\n"
            "    await locator.isEnabled()\n"
            "  ) break;\n"
            "  const visible =\n"
            "    await locator.isVisible();\n"
            "  return report(\n"
            "    await locator.isChecked(),\n"
            "  );\n"
            "});\n"
            "async function discarded(locator: import('@playwright/test').Locator) {\n"
            "  await locator.isHidden();\n"
            "}\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        discarded = canonical_section(result.report, "[P0?][LLM-TRIAGE] #8b Boolean state result discarded")
        assert "boolean-consumers.spec.ts:17:" in discarded
        for consumed_line in (5, 8, 11, 13):
            assert f"boolean-consumers.spec.ts:{consumed_line}:" not in discarded
        conditional = canonical_section(result.report, "[P0?][LLM-TRIAGE] #5a Conditional assertion bypass")
        # The if branch on line 6 holds no assertion, so line 5 is not a #5a
        # candidate since the round-6 contract (legacy flagged it).
        assert "boolean-consumers.spec.ts:5:" not in conditional
        assert "boolean-consumers.spec.ts:8:" not in conditional
        assert result.report["counts"]["p0"] == 0


def assert_discarded_locator_with_real_assertion_is_triage_only() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-discarded-triage-") as temp:
        root = Path(temp)
        target = root / "verified.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('already verified', async ({ page }) => {\n"
            "  const status = page.getByRole('status');\n"
            "  await expect(status).toBeVisible();\n"
            "  page.locator('.unused');\n"
            "  await status.isEnabled();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "any"})
        assert result.returncode == 0, result.stdout
        dangling = canonical_section(result.report, "[P0?][LLM-TRIAGE] #8a Dangling Playwright locator statement")
        discarded = canonical_section(result.report, "[P0?][LLM-TRIAGE] #8b Boolean state result discarded")
        assert "verified.spec.ts:5:" in dangling
        assert "verified.spec.ts:6:" in discarded
        assert result.report["counts"]["p0"] == 0


def assert_pom_catch_scope() -> None:
    # Typed POM receivers do not prove runtime outcome or cleanup behavior.
    """Retain type-only POM provenance and distinguish empty/fallback catches."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-pom-catch-") as temp:
        root = Path(temp)
        target = root / "account-page.ts"
        target.write_text(
            "import type { Page } from '@playwright/test';\n"
            "export class AccountPage {\n"
            "  constructor(private readonly page: Page) {}\n"
            "  async load() {\n"
            "    await this.page.goto('/account').catch(() => {});\n"
            "    await this.page.goto('/settings').catch(\n"
            "      () => {},\n"
            "    );\n"
            "    await this.page.close().catch(() => cleanup());\n"
            "    return this.page.title().catch(\n"
            "      () => 'fallback',\n"
            "    );\n"
            "    const documented = '.catch(() => {})';\n"
            "  }\n"
            "}\n"
            "function cleanup() {}\n",
            encoding="utf-8",
        )
        (root / "unit-helper.ts").write_text(
            "export async function helper(client: Client) {\n"
            "  await client.close().catch(() => {});\n"
            "}\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"}, expected_diagnostics=source_diagnostics(root, [('analysis-unknown', 'catchHandlers', 'account-page.ts', 173, 'catch'), ('analysis-unknown', 'catchHandlers', 'account-page.ts', 228, 'catch'), ('analysis-unknown', 'catchHandlers', 'account-page.ts', 286, 'catch'), ('analysis-unknown', 'catchHandlers', 'account-page.ts', 339, 'catch')]))
        assert result.returncode == 2, result.stdout
        # Type-only `import type { Page }` is enough to put this POM in scope.
        empty = finding_locations(result.report, "#3", severity="P0", disposition="candidate", variant="empty")
        assert "account-page.ts:5:" in empty, empty
        assert "account-page.ts:6:" in empty, empty
        assert "account-page.ts:9:" not in empty, empty
        assert "account-page.ts:10:" not in empty, empty
        assert "account-page.ts:13:" not in empty, empty
        # A non-empty callback is a fallback, never an empty swallow.
        ambiguous = finding_locations(result.report, "#3", severity="P0", disposition="candidate", variant="fallback")
        assert "account-page.ts:5:" not in ambiguous, ambiguous
        assert "account-page.ts:6:" not in ambiguous, ambiguous
        assert "account-page.ts:9:" in ambiguous, ambiguous
        assert "account-page.ts:10:" in ambiguous, ambiguous
        assert "account-page.ts:13:" not in ambiguous, ambiguous
        # A file with no Playwright/Cypress marker stays out of scope entirely.
        assert "unit-helper.ts:2:" not in all_finding_locations(result.report)

def assert_catch_parameter_and_cleanup_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-catch-boundaries-") as temp:
        root = Path(temp)
        target = root / "cleanup.spec.ts"
        target.write_text(
            "import fs from 'node:fs/promises';\n"
            "import { expect, test } from '@playwright/test';\n"
            "test('catch boundaries', async ({ page }) => {\n"
            "  await page.goto('/').catch(err => {});\n"
            "  await page.goto('/').catch((err) => recover(err));\n"
            "  await expect(page.locator('.r')).toBeVisible().catch /* retained comment */ (() => {});\n"
            "  await fs.rm('/tmp/e2e-cleanup').catch(() => {});\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        exact = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        assert "cleanup.spec.ts:6:" in exact
        assert "cleanup.spec.ts:7:" not in exact
        parameterized = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible parameterized catch swallowing")
        assert "cleanup.spec.ts:4:" in parameterized
        assert "cleanup.spec.ts:5:" in parameterized
        assert "cleanup.spec.ts:7:" not in all_finding_locations(result.report)


def assert_try_catch_rethrow_and_jsx_boundaries() -> None:
    # Conditional rethrows and recovery branches remain unresolved outcome analysis.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-try-catch-rethrow-") as temp:
        target = Path(temp) / "rethrow.spec.tsx"
        jsx = "<" + "p>Don" + "'t throw this away</" + "p>"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('rethrow boundaries', async ({ page }) => {\n"
            "  try {\n"
            "    expect(500).toBe(200);\n"
            "  } catch {}\n"
            "  try { await expect(page.locator('main')).toBeVisible(); }\n"
            "  catch (error) { if (!(error instanceof TimeoutError)) throw error; }\n"
            "  try { await expect(page.locator('nav')).toBeVisible(); }\n"
            "  catch (error) { throw error; }\n"
            "  try { await expect(page.locator('aside')).toBeVisible(); }\n"
            "  catch (error) { if (!(error instanceof SlotError)) throw error; }\n"
            "  try { await expect(page.locator('article')).toBeVisible(); }\n"
            "  catch (error) { console.error(error); cleanup(); throw error; }\n"
            "  try { await expect(page.locator('section')).toBeVisible(); }\n"
            "  catch (error) { if (recover) return; throw error; }\n"
            "  try { await expect(page.locator('footer')).toBeVisible(); }\n"
            f"  catch {{ const help = {jsx}; }}\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(target, {"E2E_SMELL_FAIL_ON": "none"}, expected_diagnostics=source_diagnostics(target, [('propagation-unsupported', 'catchHandlers', 'rethrow.spec.tsx', 208, 'catch (error) { if (!(error instanceof TimeoutError)) throw error; }'), ('propagation-unsupported', 'catchHandlers', 'rethrow.spec.tsx', 432, 'catch (error) { if (!(error instanceof SlotError)) throw error; }'), ('propagation-unsupported', 'catchHandlers', 'rethrow.spec.tsx', 692, 'catch (error) { if (recover) return; throw error; }'), ('propagation-unsupported', 'catchHandlers', 'rethrow.spec.tsx', 808, "catch { const help = <p>Don't throw this away</p>; }")]))
        assert result.returncode == 2, result.stdout
        candidates = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible dependent gate or assertion swallowed by try/catch")
        for line in (5, 7, 15, 17):
            assert f"rethrow.spec.tsx:{line}:" in candidates, candidates
        for line in (9, 11, 13):
            assert f"rethrow.spec.tsx:{line}:" not in candidates, candidates


def assert_try_catch_named_error_identity_boundaries() -> None:
    # Error names do not prove runtime exception identities; preserve all five diagnostics.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-error-identity-") as temp:
        target = Path(temp) / "error-identity.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('named error identities', async ({ page }) => {\n"
            "  try { await expect(page.locator('main')).toBeVisible(); }\n"
            "  catch (e) { if (e.name !== 'TimeoutError') throw e; }\n"
            "  try { await expect(page.locator('nav')).toBeVisible(); }\n"
            "  catch (e) { if (!(e instanceof PaymentError)) throw e; }\n"
            "  try { await expect(page.locator('aside')).toBeVisible(); }\n"
            "  catch (e) {\n"
            "    if (e.constructor.name !== 'PaymentError') throw e;\n"
            "  }\n"
            "  try { await expect(page.locator('article')).toBeVisible(); }\n"
            "  catch (e) { if (!(e.constructor.name === 'BrowserTimeoutError')) throw e; }\n"
            "  try { await expect(page.locator('footer')).toBeVisible(); }\n"
            "  catch (e) { if (!(e instanceof AssertionError)) throw e; }\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(target, {"E2E_SMELL_FAIL_ON": "none"}, expected_diagnostics=source_diagnostics(target, [('propagation-unsupported', 'catchHandlers', 'error-identity.spec.ts', 164, "catch (e) { if (e.name !== 'TimeoutError') throw e; }"), ('propagation-unsupported', 'catchHandlers', 'error-identity.spec.ts', 279, 'catch (e) { if (!(e instanceof PaymentError)) throw e; }'), ('propagation-unsupported', 'catchHandlers', 'error-identity.spec.ts', 399, "catch (e) {\n    if (e.constructor.name !== 'PaymentError') throw e;\n  }"), ('propagation-unsupported', 'catchHandlers', 'error-identity.spec.ts', 536, "catch (e) { if (!(e.constructor.name === 'BrowserTimeoutError')) throw e; }"), ('propagation-unsupported', 'catchHandlers', 'error-identity.spec.ts', 676, 'catch (e) { if (!(e instanceof AssertionError)) throw e; }')]))
        assert result.returncode == 2, result.stdout
        candidates = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible dependent gate or assertion swallowed by try/catch")
        for line in (4, 12, 14):
            assert f"error-identity.spec.ts:{line}:" in candidates, candidates
        for line in (6, 8):
            assert f"error-identity.spec.ts:{line}:" not in candidates, candidates


def assert_empty_catch_best_effort_and_lifecycle_exemptions() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-empty-catch-gate-") as temp:
        root = Path(temp)
        target = root / "empty-catch.spec.ts"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "test.afterEach(async ({ page }) => {\n"
            "  await page.close().catch(() => {});\n"
            "});\n"
            "test.beforeAll(async () => {\n"
            "  await setupOptionalService().catch(() => {});\n"
            "});\n"
            "test.afterAll(async () => {\n"
            "  await teardownArtifacts().catch(() => {});\n"
            "});\n"
            "test('outcome still matters', async ({ page, context }) => {\n"
            "  await page.goto('/must-load').catch(() => {});\n"
            "  await context.close().catch(() => {});\n"
            "  await warmOptionalCache().catch(() => {});\n"
            "});\n"
            "async function setupOptionalService() {}\n"
            "async function teardownArtifacts() {}\n"
            "async function warmOptionalCache() {}\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        # Syntax alone cannot confirm a defect; every candidate stays visible.
        assert (
            not canonical_section(result.report, "[P0] #3")
        ), result.stdout

        # The afterEach/afterAll cleanup catches (lines 3 and 9) are not
        # candidates: they run after the test's assertions and no expect
        # follows them. Nor is the discarded context.close() catch on line
        # 13: a failed teardown of a proven Playwright object cannot make a
        # later assertion pass. Setup and other in-test catches stay
        # candidates; the old best-effort versus outcome-sensitive partition
        # is still not claimed.
        assert sorted((Path(item["file"]).name, item["line"]) for item in result.report["findings"]
                      if item["patternId"] == "#3" and item["disposition"] == "candidate") == [
            ("empty-catch.spec.ts", line) for line in (6, 12, 14)
        ], result.report

        cleanup_only = root / "cleanup-only.spec.ts"
        cleanup_only.write_text(
            "import { test } from '@playwright/test';\n"
            "test.afterEach(async ({ page }) => {\n"
            "  await page.close().catch(() => {});\n"
            "});\n"
            "test.afterAll(async () => {\n"
            "  await teardownArtifacts().catch(() => {});\n"
            "});\n"
            "async function teardownArtifacts() {}\n",
            encoding="utf-8",
        )
        cleanup_gate = node_scan(cleanup_only, {"E2E_SMELL_FAIL_ON": "p0"})
        assert cleanup_gate.returncode == 0, cleanup_gate.stdout
        assert cleanup_gate.report["counts"]["p0"] == 0
        assert cleanup_gate.report["counts"]["p0Candidate"] == 0


def assert_empty_catch_syntax_requires_semantic_confirmation() -> None:
    # Catch outcome remains a candidate; awaited soft calls are independently recognized.
    """Retain true candidates without promoting receiver spelling into P0 proof."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-catch-semantic-") as temp:
        target = Path(temp) / "semantic.spec.ts"
        source = (
            "import { expect, test } from '@playwright/test';\n"
            "test('catch semantics', async ({ page }) => {\n"
            "  await expect(page.getByRole('main')).toBeVisible().catch(() => {});\n"
            "  await expect.soft(page.getByRole('main')).toBeVisible().catch(() => {});\n"
            "  expect(1).toBe(2).catch(() => {});\n"
            "  await expect(page.getByRole('main')).toBeVisible(); await page.title().catch(() => {});\n"
            "  await page.title().catch(() => {})\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "  const exporter = { toBuffer: async () => new Uint8Array() };\n"
            "  await exporter.toBuffer().catch(() => {});\n"
            "  await expect(page.getByRole('main')).toBeVisible().catch(() => {});\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "  try {\n"
            "    await expect(page.getByRole('main')).toBeVisible().catch(() => {});\n"
            "  } finally { throw new Error('still fails'); }\n"
            "});\n"
            "test('shadowed binding', async () => {\n"
            "  const expect = async () => {};\n"
            "  await expect().catch(() => {});\n"
            "});\n"
            "test('multiline true candidate', async ({ page }) => {\n"
            "  await expect(page.getByRole('main'))\n"
            "    .toBeVisible()\n"
            "    .catch(() => {});\n"
            "});\n"
        )
        target.write_text(source, encoding="utf-8")
        expected_lines = {3, 4, 5, 6, 7, 10, 11, 14, 19, 24}
        for policy in ("p0", "p0-candidate"):
            result = node_scan(target, {"E2E_SMELL_FAIL_ON": policy})
            assert result.returncode == (1 if policy == "p0-candidate" else 0), result.stdout
            soft = [finding for finding in result.report["findings"] if finding["patternId"] == "#18"]
            assert [(finding["line"], finding["severity"], finding["disposition"]) for finding in soft] == [(4, "P1", "candidate")], soft
            assert not canonical_section(result.report, "[P0] #3"), result.stdout
            candidates = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
            observed_lines = {
                int(line.split("semantic.spec.ts:", 1)[1].split(":", 1)[0])
                for line in candidates.splitlines() if "semantic.spec.ts:" in line
            }
            assert observed_lines == expected_lines, candidates
            assert result.report["counts"]["p0Candidate"] == 10, result.stdout


def assert_empty_catch_assertions_and_actions_remain_candidates() -> None:
    """Assertion and non-assertion catches both remain scanner candidates.

    Phase 2 applies the silent-pass boundary to real catchable assertions.
    An action, navigation, query, or readiness gate whose failure is swallowed
    may still be caught by a later assertion, and that consequence lives outside
    the scanner's local evidence window. Those candidates stay visible as
    LLM-TRIAGE instead of being promoted into the confirmed P0 bucket.
    """
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-empty-catch-oracle-") as temp:
        root = Path(temp)
        target = root / "oracle.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('oracle vs consequence', async ({ page }) => {\n"
            "  await expect(page.getByRole('alert')).toBeVisible().catch(() => {});\n"
            "  await page.goto('/must-load').catch(() => {});\n"
            "  await page.waitForLoadState('networkidle').catch(() => {});\n"
            "  await page.keyboard.press('Escape').catch(() => {});\n"
            "  await page.getByRole('main').textContent().catch(() => {});\n"
            "  await expect(page.getByRole('status')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )

        # Round 7: page.keyboard on a proven Page is a Playwright helper
        # object, not an unresolved receiver, so this scan is complete.
        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        assert not canonical_section(result.report, "[P0] #3"), result.stdout

        unresolved = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved "
            "test-outcome impact")
        for consequence_line in (3, 4, 5, 6, 7):
            assert f"oracle.spec.ts:{consequence_line}:" in unresolved, unresolved


def assert_empty_catch_value_conversions_and_aliases_remain_candidates() -> None:
    """Conversions and aliased assertions remain visible without gating as defects."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-oracle-vocab-") as temp:
        root = Path(temp)
        conversions = root / "conversions.spec.ts"
        conversions.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('conversions are not oracles', async ({ page }) => {\n"
            "  await page.evaluate(() => window.x).toString().catch(() => {});\n"
            "  await someValue.toFixed(2).catch(() => {});\n"
            "  await payload.toJSON().catch(() => {});\n"
            "  await expect(page.getByRole('alert')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(conversions, {"E2E_SMELL_FAIL_ON": "p0"})
        assert result.returncode == 0, result.stdout
        assert (
            not canonical_section(result.report, "[P0] #3")
        ), result.stdout
        unresolved = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved "
            "test-outcome impact")
        for line in (3, 4, 5):
            assert f"conversions.spec.ts:{line}:" in unresolved, unresolved

        aliased = root / "aliased.spec.ts"
        aliased.write_text(
            "import { test, expect as verify } from '@playwright/test';\n"
            "test('aliased expect still counts', async ({ page }) => {\n"
            "  await verify(page.getByRole('alert')).toBeVisible()"
            ".catch(() => {});\n"
            "});\n",
            encoding="utf-8",
        )
        aliased_result = node_scan(aliased, {"E2E_SMELL_FAIL_ON": "p0"})
        assert aliased_result.returncode == 0, aliased_result.stdout
        assert not canonical_section(aliased_result.report, "[P0] #3"), aliased_result.stdout
        candidates = canonical_section(aliased_result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        assert "aliased.spec.ts:3:" in candidates, candidates



def assert_empty_catch_attached_assertions_remain_candidates() -> None:
    # A soft assertion can record failure outside this catch; keep its independent candidate.
    """Preserve both existing FP guards and attached async assertion candidates."""
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-oracle-attach-") as temp:
        root = Path(temp)
        target = root / "attach.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('not eliminated oracles', async ({ page }) => {\n"
            "  await page.goto('/x').catch(() => {}); "
            "await expect(page).toHaveURL('/x');\n"
            "  await expect.soft(page.locator('.r')).toBeVisible()"
            ".catch(() => {});\n"
            "  expect(1).toBe(2).catch(() => {});\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(target, {"E2E_SMELL_FAIL_ON": "p0"})
        assert result.returncode == 0, result.stdout
        soft = [finding for finding in result.report["findings"] if finding["patternId"] == "#18"]
        assert [(finding["line"], finding["severity"], finding["disposition"]) for finding in soft] == [(4, "P1", "candidate")], soft
        assert (
            not canonical_section(result.report, "[P0] #3")
        ), result.stdout
        unresolved = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved "
            "test-outcome impact")
        for line in (3, 4, 5):
            assert f"attach.spec.ts:{line}:" in unresolved, unresolved

        candidate_target = root / "candidates.spec.ts"
        candidate_target.write_text(
            "import { test, expect as verify } from '@playwright/test';\n"
            "test('attached async assertion candidates', async ({ page }) => {\n"
            "  await verify(page.getByRole('alert')).toBeVisible()"
            ".catch(() => {});\n"
            "  await verify(page.locator('.x')).not.toBeVisible()"
            ".catch(() => {});\n"
            "  await verify(page).toHaveURL('/done', { timeout: 5000 })"
            ".catch(() => {});\n"
            "  await verify(page.locator('.y')).toBeVisible().catch?.(() => {});\n"
            "  await verify.poll(() => count).toBe(3).catch(() => {});\n"
            "  await verify(async () => {}).toPass().catch(() => {});\n"
            "});\n",
            encoding="utf-8",
        )
        candidate_result = node_scan(candidate_target, {"E2E_SMELL_FAIL_ON": "p0"})
        assert candidate_result.returncode == 0, candidate_result.stdout
        assert not canonical_section(candidate_result.report, "[P0] #3"), candidate_result.stdout
        candidates = canonical_section(candidate_result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        for line in (3, 4, 5, 6, 7, 8):
            assert f"candidates.spec.ts:{line}:" in candidates, candidates

def assert_focused_rule_survives_bounded_limit_on_large_trees() -> None:
    """#7 must not suppress itself into silence on an ordinary large repository.

    The raw pattern's computed-member alternative used to match ANY bracket
    expression on a line, so every array literal and index access became a
    candidate. On one 9,232-file monorepo that streamed 29,976 raw candidates
    against a 1,000 bound, the rule suppressed itself and reported nothing --
    and #7 is the P0 the project documents as having zero legitimate uses. A
    "0 P0" result on a large repository was therefore a result in which the most
    clear-cut P0 was never evaluated.

    Ordinary bracket syntax must not be a candidate; a computed member CALL
    still must be.
    """
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-focused-bound-") as temp:
        root = Path(temp)
        noise = []
        for index in range(700):
            noise.append(
                f"export const table{index} = [1, 2, 3];\n"
                f"export const pick{index} = table{index}[0];\n"
                f"export type Row{index} = Array<string>;\n"
            )
        (root / "bulk.ts").write_text(
            "import { test } from '@playwright/test';\n" + "".join(noise),
            encoding="utf-8",
        )
        (root / "focused.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('plain focused', async () => {});\n"
            "test['on' + 'ly']('computed focused', async () => {});\n",
            encoding="utf-8",
        )

        current = node_scan(root)
        focused_current = finding_locations(current.report, "#7", severity="P0", disposition="confirmed")
        assert "focused.spec.ts:2:" in focused_current and "focused.spec.ts:3:" in focused_current
        assert "bulk.ts:" not in focused_current

        result = legacy_scan_path(root, {"E2E_SMELL_MAX_RULE_HITS": "1000"})
        assert "#7 Focused test committed" not in result.stdout.split(
            "INCOMPLETE"
        )[-1] or "INCOMPLETE" not in result.stdout, result.stdout
        assert "these rules hit a bounded limit" not in result.stdout, result.stdout

        focused = section(result.stdout, "[P0] #7 Focused test committed")
        assert "focused.spec.ts:2:" in focused, focused
        assert "focused.spec.ts:3:" in focused, focused
        assert "bulk.ts:" not in focused, focused


def assert_promise_and_control_flow_triage() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-promise-control-") as temp:
        root = Path(temp)
        target = root / "control.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "export let sharedCounter = 0;\n"
            "test('control flow', async ({ page }) => {\n"
            "  const pending = expect(page.getByRole('status')).toBeVisible();\n"
            "  void expect(page.getByRole('alert')).toBeHidden();\n"
            "  featureEnabled && expect(page.getByText('Beta')).toBeVisible();\n"
            "  response.ok ? expect(page).toHaveURL('/ok') : recover();\n"
            "  return expect(page.getByRole('main')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        deferred = canonical_section(result.report, "[P1?][LLM-TRIAGE] #15 Possible deferred/discarded Playwright expect promise")
        assert "control.spec.ts:4:" in deferred
        assert "control.spec.ts:5:" in deferred
        assert "control.spec.ts:8:" not in all_finding_locations(result.report)
        conditional = canonical_section(result.report, "[P0?][LLM-TRIAGE] #5a Logical/ternary conditional assertion candidate")
        assert "control.spec.ts:6:" in conditional
        assert "control.spec.ts:7:" in conditional
        mutable = canonical_section(result.report, "[P1] #19 Module-level mutable state in test code")
        assert "control.spec.ts:2:" in mutable


def assert_swallowed_assertion_triage() -> None:
    # A finally return can change the outcome and stays a candidate; a finally
    # that completes normally rethrows the pending error, so it is resolved.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-swallowed-assertion-") as temp:
        root = Path(temp)
        target = root / "swallowed.spec.ts"
        target.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('swallowed assertion', async ({ page }) => {\n"
            "  await Promise.allSettled([\n"
            "    expect(page.getByRole('status')).toBeVisible(),\n"
            "  ]);\n"
            "  await Promise.all([\n"
            "    expect(page.getByRole('main')).toBeVisible(),\n"
            "  ]);\n"
            "  try {\n"
            "    await expect(page.getByRole('alert')).toBeVisible();\n"
            "  } finally {\n"
            "    return cleanup();\n"
            "  }\n"
            "  try {\n"
            "    await expect(page.getByRole('dialog')).toBeVisible();\n"
            "  } finally {\n"
            "    await cleanup();\n"
            "  }\n"
            "});\n"
            "async function cleanup() {}\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        all_settled = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible assertion failure swallowed by Promise.allSettled")
        finally_return = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible assertion failure masked by finally return")
        assert "swallowed.spec.ts:3:" in all_settled
        assert "swallowed.spec.ts:11:" in finally_return
        assert "swallowed.spec.ts:6:" not in all_settled
        assert "swallowed.spec.ts:16:" not in finally_return


def assert_nested_nonregular_entries_fail_closed() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-tree-", dir="/tmp") as temp:
        base = Path(temp)
        root = base / "project"
        root.mkdir()
        outside = base / "outside"
        outside.mkdir()
        external_spec = outside / "focused.spec.ts"
        external_spec.write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('must not be followed', async () => {});\n",
            encoding="utf-8",
        )
        nested = root / "nested"
        nested.mkdir()
        (nested / "linked.spec.ts").symlink_to(external_spec)
        os.mkfifo(nested / "events.spec.ts")
        excluded = root / "node_modules"
        excluded.mkdir()
        (excluded / "ignored.spec.ts").symlink_to(external_spec)

        import socket

        socket_path = nested / "runtime.spec.ts"
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(str(socket_path))
        try:
            report = scan_canonical(root)
        finally:
            listener.close()

        assert_inventory_rejected(report, {
            ("unsupported-entry", "linked.spec.ts"),
            ("unsupported-entry", "events.spec.ts"),
            ("unsupported-entry", "runtime.spec.ts"),
        })
        assert not any("ignored.spec.ts" in item["file"] for item in report["execution"]["diagnostics"])
        result = run_public_scan(root)
        assert_preflight_abort_is_actionable(result, entry_count=3)


def assert_preflight_abort_is_actionable(
    result: subprocess.CompletedProcess[str], *, entry_count: int
) -> None:
    """Human output must preserve fail-closed status and scoped rerun advice.

    The caller verifies the exact entry inventory in canonical JSON. A clean
    Summary is forbidden; an explicitly INCOMPLETE summary is not a clean scan.
    """
    assert entry_count > 0
    assert result.returncode == 2, result.stdout
    assert "INCOMPLETE" in result.stdout and "--format json" in result.stdout, result.stdout
    assert not any(line.startswith("Summary:") for line in result.stdout.splitlines()), result.stdout
    assert len(result.stdout) < 4000, result.stdout
    # The old banner/20-line rendering was backend formatting. These are its
    # safety obligations: never imply an override, and explain scoped reruns.
    assert "no override" in result.stdout.lower(), result.stdout
    assert "rerun" in result.stdout.lower() and "authorized" in result.stdout.lower(), result.stdout
    assert "E2E_SMELL_" not in result.stdout, result.stdout


def assert_preflight_symlink_abort_remediation_is_actionable() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-preflight-fix-") as temp:
        workspace = Path(temp) / "workspace"
        app = workspace / "packages/app"
        shared_source = app / "shared/src"
        shared_source.mkdir(parents=True)
        (shared_source / "index.ts").write_text(
            "export const shared = 1;\n", encoding="utf-8"
        )
        e2e = app / "e2e"
        e2e.mkdir(parents=True)
        (e2e / "a.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('clean', async ({ page }) => {\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        linked_source = app / "src"
        linked_source.symlink_to(
            Path("shared/src"), target_is_directory=True
        )
        # A loose spec beside the link: only a file-root rerun reaches it.
        (app / "smoke.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('smoke', async ({ page }) => {\n"
            "  expect(page.locator('.banner')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )

        # src links to shared/src, which this scan inventories itself: the
        # link is a second name for scanned code, listed as linked, never
        # followed, and the run is complete (exit 1 for the loose P0).
        linked = scan_canonical(app)
        assert linked["execution"]["complete"] is True, linked
        assert linked["execution"]["exitCode"] == 1, linked
        assert [(Path(item["file"]).name, Path(item["target"]).relative_to(app.resolve()).as_posix(), item["kind"])
                for item in linked["aliased"]] == [("src", "shared/src", "directory")], linked
        assert {f"{Path(item['file']).name}:{item['line']}" for item in linked["findings"]} == {"smoke.spec.ts:3"}, linked

        # The largest link-free directory scans completely, but on its own it
        # misses the loose P0 and still ends in a clean Summary. This is why
        # the remediation is a coverage plan rather than a list of choices.
        narrowed = node_scan(e2e)
        assert narrowed.returncode == 0, narrowed.stdout
        assert narrowed.report["findings"] == []
        assert "unsupported filesystem entries" not in narrowed.stdout
        assert "Remediation:" not in narrowed.stdout
        assert "smoke.spec.ts" not in narrowed.stdout

        # The regular file outside that directory, scanned as a file root,
        # reports the P0 the directory rerun could not see.
        loose = node_scan(app / "smoke.spec.ts")
        assert loose.returncode == 1, loose.stdout
        assert "smoke.spec.ts:3:" in finding_locations(loose.report, "#4f", severity="P0", disposition="confirmed")
        assert "smoke.spec.ts:3:" in all_finding_locations(loose.report)

        # This target is inside the authorized app scope, so a real-path
        # rerun is permitted; the link itself remains a rejected root.
        target = node_scan(linked_source.resolve())
        assert target.returncode == 0, target.stdout
        assert target.report["findings"] == []
        through_link = run_public_scan(linked_source)
        assert through_link.returncode == 2, through_link.stdout
        assert_inventory_rejected(scan_canonical(linked_source), {("inventory-unavailable", "src")})
        assert not any(line.startswith("Summary:") for line in through_link.stdout.splitlines())

        # A different requested root links into another checkout. Its contents
        # are not authorized by the link; retain INCOMPLETE without scanning
        # the real target as the previous recovery example used to suggest.
        outside = workspace / "other-project"
        outside.mkdir()
        (outside / "secret.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('OUTSIDE_SCOPE_SENTINEL', () => {});\n",
            encoding="utf-8",
        )
        external_app = workspace / "external-app"
        external_app.mkdir()
        (external_app / "src").symlink_to(outside, target_is_directory=True)
        external_abort = run_public_scan(external_app)
        assert_inventory_rejected(scan_canonical(external_app), {("unsupported-entry", "src")})
        assert_preflight_abort_is_actionable(external_abort, entry_count=1)
        assert "authorized" in external_abort.stdout
        assert "do not follow symbolic links" in external_abort.stdout
        assert "OUTSIDE_SCOPE_SENTINEL" not in external_abort.stdout
        assert "secret.spec.ts" not in external_abort.stdout

    assert_tree_preflight_has_no_override()

    scanner_workflow = " ".join(SCANNER_WORKFLOW.read_text(encoding="utf-8").split())
    for phrase in (
        "never bypass a missing check or broaden authorization",
        "narrow the root to regular files or safe subdirectories",
        "list every uncovered part",
        "already within authorized scope",
        "do not replace links or modify the reviewed project",
    ):
        assert phrase in scanner_workflow.lower(), phrase
    for retired in ("choose one", "usually the E2E test directory itself"):
        assert retired not in scanner_workflow, retired
        assert retired not in legacy_scanner().read_text(encoding="utf-8"), retired


# Globals each preflight function may read. Anything else it expands, such as a
# variable derived from an environment setting, is a possible override path.
PREFLIGHT_FUNCTION_GLOBALS = {
    "preflight_scanner_tree": {"ROOT", "FIND_BIN", "EVAL_FIXTURE_EXCLUDES"},
    "file_is_scanner_excluded": {"EVAL_FIXTURE_EXCLUDES"},
    "special_entry_can_hide_scanner_source": {"CODE_EXTENSIONS"},
}


def reprinted_scanner_source(scanner: Path | None = None) -> list[str]:
    """Return scan.sh as bash parses it, reprinted inside one wrapper function.

    Parsing is done by bash itself, without running the scanner. The reprint
    drops comments and uses canonical indentation: a top-level command inside
    the wrapper has four spaces, and a command nested in `if`, `||`, a loop, or
    a subshell does not appear as a bare four-space statement.
    """
    result = subprocess.run(
        [
            "/bin/bash",
            "-p",
            "-c",
            'shopt -s extglob\n'
            'body=$(cat -- "$1") || exit 3\n'
            'eval "__e2e_scanner_body() {\n$body\n}" || exit 4\n'
            "declare -f __e2e_scanner_body\n",
            "reprint",
            str(scanner or SCANNER),
        ],
        env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 0, (result.returncode, result.stderr)
    return [line.rstrip() for line in result.stdout.splitlines()]


def assert_tree_preflight_has_no_override() -> None:
    """No setting can skip or loosen the fail-closed tree preflight.

    A name-based check misses a bypass under an unrelated name, so this checks
    structure instead: scan.sh calls the preflight exactly once, unconditionally,
    at top level and before discovery, and the functions that decide what the
    preflight reports read no `E2E_SMELL_` setting and no global beyond the
    pinned ones.
    """
    lines = reprinted_scanner_source(legacy_scanner())
    mentions = [
        (index, line)
        for index, line in enumerate(lines)
        if re.search(r"\bpreflight_scanner_tree\b", line)
    ]
    assert [line for _, line in mentions] == [
        "    function preflight_scanner_tree ()",
        "    preflight_scanner_tree;",
    ], mentions
    call_index = mentions[1][0]
    discovery = [
        index
        for index, line in enumerate(lines)
        if line == '    discover_candidate_files "$_filename_list";'
    ]
    assert len(discovery) == 1 and call_index < discovery[0], discovery

    for function, allowed_globals in PREFLIGHT_FUNCTION_GLOBALS.items():
        headers = [
            index
            for index, line in enumerate(lines)
            if line == f"    function {function} ()"
        ]
        assert len(headers) == 1, (function, headers)
        start = headers[0]
        end = next(
            index
            for index in range(start + 1, len(lines))
            if lines[index] in ("    }", "    };")
        )
        body = "\n".join(lines[start + 1 : end])
        assert "E2E_SMELL_" not in body, (function, body)
        local_names: set[str] = set()
        for declaration in re.findall(r"^\s*local\s+([^;\n]*)", body, re.MULTILINE):
            local_names.update(
                re.findall(
                    r"(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)(?==|\s|$)", declaration
                )
            )
        expanded = set(
            re.findall(r"\$\{?[#!]?([A-Za-z_][A-Za-z0-9_]*)", body)
        )
        unexpected = sorted(expanded - local_names - allowed_globals)
        assert not unexpected, (function, unexpected)


def assert_tree_preflight_diagnostics_are_bounded() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-tree-bounds-") as temp:
        base = Path(temp)
        root = base / "project"
        root.mkdir()
        target = base / "target.spec.ts"
        target.write_text("export const value = 1;\n", encoding="utf-8")
        for index in range(25):
            (root / f"link-{index:02d}.spec.ts").symlink_to(target)

        report = scan_canonical(root)
        assert_inventory_rejected(report, {("unsupported-entry", f"link-{index:02d}.spec.ts")
                                           for index in range(25)})
        # Canonical JSON retains all entries; the public text view must remain
        # bounded and direct the operator to that exact structured evidence.
        result = run_public_scan(root)
        assert result.returncode == 2 and "INCOMPLETE" in result.stdout, result.stdout
        assert len(result.stdout) < 4000, result.stdout
        assert "--format json" in result.stdout, result.stdout
        assert_preflight_abort_is_actionable(result, entry_count=25)


def assert_excluded_trees_are_pruned_before_preflight() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-tree-prune-") as temp:
        root = Path(temp) / "project"
        root.mkdir()
        (root / "clean.spec.ts").write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('clean', async ({ page }) => {\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        excluded = root / "node_modules/pkg/generated"
        excluded.mkdir(parents=True)
        target = Path(temp) / "outside.spec.ts"
        target.write_text("test.only('outside', () => {});\n", encoding="utf-8")
        for index in range(1500):
            (excluded / f"generated-{index:04d}.spec.ts").write_text(
                "test.only('generated', () => {});\n",
                encoding="utf-8",
            )
        (excluded / "linked.spec.ts").symlink_to(target)
        os.mkfifo(excluded / "events.spec.ts")

        result = node_scan(root)
        assert result.returncode == 0, result.stdout
        assert result.report["execution"]["diagnostics"] == []
        assert "generated-" not in result.stdout
        assert result.report["files"] == 1, result.report


def assert_candidate_type_race_fails_closed() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-tree-race-") as temp:
        base = Path(temp)
        root = base / "project"
        root.mkdir()
        victim = root / "race.spec.ts"
        victim.write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('race', async ({ page }) => {\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        outside = base / "outside.spec.ts"
        outside.write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('outside', async ({ page }) => {\n"
            "  expect(page.getByRole('main')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )
        wrapper = base / "race-rg"
        wrapper.write_text(
            "#!/bin/sh\n"
            f"real_rg={str(TRUSTED_RG)!r}\n"
            f"victim={str(victim)!r}\n"
            f"outside={str(outside)!r}\n"
            '"$real_rg" "$@"\n'
            "rc=$?\n"
            'case " $* " in\n'
            '  *" --files "*)\n'
            '    rm -f -- "$victim"\n'
            '    ln -s -- "$outside" "$victim"\n'
            "    ;;\n"
            "esac\n"
            "exit \"$rc\"\n",
            encoding="utf-8",
        )
        wrapper.chmod(0o700)

        result = legacy_scan_path(root, {"E2E_SMELL_RG_BIN": str(wrapper)})
        assert result.returncode == 2, result.stdout
        assert "scanner candidate changed after discovery" in result.stdout
        assert "race.spec.ts" in result.stdout
        assert "[symbolic link]" in result.stdout
        assert "Summary:" not in result.stdout


def assert_candidate_regular_file_identity_race_fails_closed() -> None:
    for mutation in ("rewrite", "replace"):
        with tempfile.TemporaryDirectory(
            prefix=f"e2e-reviewer-identity-{mutation}-"
        ) as temp:
            base = Path(temp)
            root = base / "project"
            root.mkdir()
            victim = root / "race.spec.ts"
            victim.write_text(
                "import { test, expect } from '@playwright/test';\n"
                "test('race', async ({ page }) => {\n"
                "  await expect(page.getByRole('main')).toBeVisible();\n"
                "});\n",
                encoding="utf-8",
            )
            replacement = base / "replacement.spec.ts"
            replacement.write_text(
                "import { test } from '@playwright/test';\n"
                "test.only('replacement', async () => {});\n",
                encoding="utf-8",
            )
            discovered = base / "discovered"
            mutated = base / "mutated"
            wrapper = base / "identity-race-rg"
            mutation_command = (
                '/bin/cp "$replacement" "$victim"\n'
                if mutation == "rewrite"
                else '/bin/mv -f "$replacement" "$victim"\n'
            )
            wrapper.write_text(
                "#!/bin/sh\n"
                f"real_rg={str(TRUSTED_RG)!r}\n"
                f"victim={str(victim)!r}\n"
                f"replacement={str(replacement)!r}\n"
                f"discovered={str(discovered)!r}\n"
                f"mutated={str(mutated)!r}\n"
                '"$real_rg" "$@"\n'
                "rc=$?\n"
                'case " $* " in\n'
                '  *" --files "*) /usr/bin/touch "$discovered" ;;\n'
                "  *)\n"
                '    if [ -e "$discovered" ] && [ ! -e "$mutated" ]; then\n'
                '      /usr/bin/touch "$mutated"\n'
                f"      {mutation_command}"
                "    fi\n"
                "    ;;\n"
                "esac\n"
                'exit "$rc"\n',
                encoding="utf-8",
            )
            wrapper.chmod(0o700)

            result = legacy_scan_path(root, {"E2E_SMELL_RG_BIN": str(wrapper)})
            assert result.returncode == 2, result.stdout
            assert "scanner candidate changed after discovery" in result.stdout
            assert "race.spec.ts" in result.stdout
            assert "[regular-file identity/content drift]" in result.stdout
            assert "Summary:" not in result.stdout


def assert_late_candidate_addition_fails_closed() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-late-candidate-") as temp:
        base = Path(temp)
        root = base / "project"
        root.mkdir()
        (root / "clean.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('clean', async ({ page }) => {\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        late = root / "late.spec.ts"
        injected = base / "injected"
        wrapper = base / "late-candidate-rg"
        wrapper.write_text(
            "#!/bin/sh\n"
            f"real_rg={str(TRUSTED_RG)!r}\n"
            f"late={str(late)!r}\n"
            f"injected={str(injected)!r}\n"
            '"$real_rg" "$@"\n'
            "rc=$?\n"
            'if [ ! -e "$injected" ]; then\n'
            '  for arg in "$@"; do\n'
            '    case "$arg" in\n'
            '      *export*let*)\n'
            '        /usr/bin/touch "$injected"\n'
            '        /usr/bin/printf "%s\\n" '
            '"import { test } from \'@playwright/test\';" '
            '"test.only(\'late focus\', async () => {});" > "$late"\n'
            "        break\n"
            "        ;;\n"
            "    esac\n"
            "  done\n"
            "fi\n"
            'exit "$rc"\n',
            encoding="utf-8",
        )
        wrapper.chmod(0o700)

        result = legacy_scan_path(root, {"E2E_SMELL_RG_BIN": str(wrapper)})
        assert result.returncode == 2, result.stdout
        assert "scanner candidate changed after discovery" in result.stdout
        assert "late.spec.ts" in result.stdout
        assert "[added to candidate set]" in result.stdout
        assert "Summary:" not in result.stdout


def assert_parent_component_symlink_swap_fails_closed() -> None:
    with tempfile.TemporaryDirectory(
        prefix="e2e-reviewer-root-parent-swap-"
    ) as temp:
        base = Path(temp)
        initial_parent = base / "initial"
        replacement_parent = base / "replacement"
        initial_root = initial_parent / "project"
        replacement_root = replacement_parent / "project"
        initial_root.mkdir(parents=True)
        replacement_root.mkdir(parents=True)
        (initial_root / "clean.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('clean', async ({ page }) => {\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        (replacement_root / "decoy.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('decoy', async () => {});\n",
            encoding="utf-8",
        )

        routed_parent = base / "routed"
        routed_parent.symlink_to(initial_parent, target_is_directory=True)
        requested_root = routed_parent / "project"
        swap_marker = base / "swapped"
        wrapper = base / "swap-rg"
        wrapper.write_text(
            "#!/bin/sh\n"
            f"real_rg={str(TRUSTED_RG)!r}\n"
            f"route={str(routed_parent)!r}\n"
            f"replacement={str(replacement_parent)!r}\n"
            f"marker={str(swap_marker)!r}\n"
            '"$real_rg" "$@"\n'
            "rc=$?\n"
            'case " $* " in\n'
            '  *" --files "* )\n'
            '    if [ ! -e "$marker" ]; then\n'
            '      /usr/bin/touch "$marker"\n'
            '      /bin/rm -f "$route"\n'
            '      /bin/ln -s "$replacement" "$route"\n'
            "    fi\n"
            "    ;;\n"
            "esac\n"
            'exit "$rc"\n',
            encoding="utf-8",
        )
        wrapper.chmod(0o700)

        result = legacy_scan_path(requested_root, {"E2E_SMELL_RG_BIN": str(wrapper)})
        assert result.returncode == 2, result.stdout
        assert "requested scan root identity changed after validation" in result.stdout
        assert "INCOMPLETE:" in result.stdout
        assert "Summary:" not in result.stdout


def assert_explicit_symlink_roots_rejected() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-root-symlink-") as temp:
        base = Path(temp)
        outside = base / "outside"
        outside.mkdir()
        target = outside / "focused.spec.ts"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('outside scope', async () => {});\n",
            encoding="utf-8",
        )
        directory_link = base / "linked-project"
        directory_link.symlink_to(outside, target_is_directory=True)
        file_link = base / "linked.spec.ts"
        file_link.symlink_to(target)

        for link in (directory_link, file_link):
            report = scan_canonical(link)
            assert_inventory_rejected(report, {("inventory-unavailable", link.name)})


def assert_option_like_root_rejected() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-option-root-") as temp:
        environment = os.environ.copy()
        environment.update(
            {
                "LC_ALL": "C",
                "LC_CTYPE": "C",
                "LANG": "C",
            }
        )
        result = subprocess.run(
            ["/bin/bash", str(SCANNER), "--looks-like-an-option"],
            cwd=temp,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert result.returncode == 2, result.stdout
        assert "unexpected argument: --looks-like-an-option" in result.stdout


def assert_multiple_scan_roots_fail_closed() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-multiple-roots-") as temp:
        base = Path(temp)
        first = base / "first.spec.ts"
        second = base / "second.spec.ts"
        first.write_text(
            "import { test } from '@playwright/test';\n"
            "test('first', async () => {});\n",
            encoding="utf-8",
        )
        second.write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('second', async () => {});\n",
            encoding="utf-8",
        )
        environment = os.environ.copy()
        environment.update(
            {
                "LC_ALL": "C",
                "LC_CTYPE": "C",
                "LANG": "C",
            }
        )
        result = subprocess.run(
            ["/bin/bash", "-p", str(SCANNER), str(first), str(second)],
            cwd=ROOT,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert result.returncode == 2, result.stdout
        assert "unexpected argument" in result.stdout
        assert "Usage:" in result.stdout
        assert "Summary:" not in result.stdout


def assert_project_path_utility_hijack_rejected_before_execution() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-path-hijack-") as temp:
        root = Path(temp) / "project"
        bin_dir = root / "bin"
        root.mkdir()
        bin_dir.mkdir()
        marker = root / "dirname-ran"
        (root / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n",
            encoding="utf-8",
        )
        fake_dirname = bin_dir / "dirname"
        fake_dirname.write_text(
            "#!/usr/bin/env bash\n"
            f"touch {marker!s}\n"
            "exec /usr/bin/dirname \"$@\"\n",
            encoding="utf-8",
        )
        fake_dirname.chmod(0o755)

        current = run_public_scan(root, {"PATH": f"{bin_dir}:{os.environ['PATH']}"}, leading_args=("--format", "json"))
        assert current.returncode == 0, current.stdout
        current_report = json.loads(current.stdout)
        assert_complete_report(current_report, exit_code=0)
        assert current_report["findings"] == []
        assert not marker.exists()

        result = legacy_scan_path(root, {"PATH": f"{bin_dir}:{os.environ['PATH']}"})
        assert result.returncode == 2, result.stdout
        assert "refusing PATH entry inside the requested scan root" in result.stdout
        assert not marker.exists()


def assert_nested_generic_import_resolution() -> None:
    # Workspace aliases are unpinned and outside-scope imports must remain unread.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-nested-import-") as temp:
        base = Path(temp)
        project = base / "project"
        scan_root = project / "tests" / "e2e"
        support = project / "support" / "barrel"
        fixtures = project / "fixtures"
        outside = base / "outside"
        scan_root.mkdir(parents=True)
        support.mkdir(parents=True)
        fixtures.mkdir()
        outside.mkdir()
        (project / ".git").mkdir()

        (scan_root / "nested.spec.ts").write_text(
            "import { test } from '../../support/test-base.js';\n"
            "test.only('transitive fixture focus', async () => {});\n",
            encoding="utf-8",
        )
        (project / "support" / "test-base.ts").write_text(
            "export { test } from './barrel/index.js';\n"
            "test.only('support findings remain outside requested root', () => {});\n",
            encoding="utf-8",
        )
        (support / "index.ts").write_text(
            "export { test } from '../../fixtures/base';\n",
            encoding="utf-8",
        )
        (fixtures / "base.ts").write_text(
            "export { test } from '@playwright/test';\n",
            encoding="utf-8",
        )

        (scan_root / "escaped.spec.ts").write_text(
            "import { test } from '../../../outside/test-base';\n"
            "test.only('escaped import stays out of scope', () => {});\n",
            encoding="utf-8",
        )
        (outside / "test-base.ts").write_text(
            "export { test } from '@playwright/test';\n",
            encoding="utf-8",
        )
        (scan_root / "aliased-source.ts").write_text(
            "import { test } from '@workspace/e2e-fixtures';\n"
            "test.only('unresolved alias remains conservatively scanned', () => {});\n"
            "runScenario().catch(() => {});\n",
            encoding="utf-8",
        )

        result = node_scan(scan_root, expected_diagnostics=source_diagnostics(scan_root, [('import-outside-scope', 'importSnapshot', 'escaped.spec.ts', 0), ('import-unpinned', 'focusedTests', 'aliased-source.ts', None), ('import-unpinned', 'catchHandlers', 'aliased-source.ts', None), ('import-out-of-scope', 'focusedTests', 'escaped.spec.ts', None)]))
        assert result.returncode == 2, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "nested.spec.ts:2:" in focused
        assert "escaped.spec.ts:2:" not in focused
        unresolved_focus = canonical_section(result.report, "[P0?][LLM-TRIAGE] #7 Possible Focused test committed "
            "(framework provenance unproven)")
        assert "aliased-source.ts:2:" in unresolved_focus
        assert "support/test-base.ts:2:" not in all_finding_locations(result.report)
        unresolved = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible error swallowing in unresolved test-fixture source")
        assert "aliased-source.ts:3:" in unresolved
        exact_catch = "[P0] #3 Error swallowing via empty catch (E2E scope)"
        if canonical_section(result.report, exact_catch):
            assert "aliased-source.ts:3:" not in canonical_section(result.report, exact_catch)


def assert_v10_semantic_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-v10-") as temp:
        root = Path(temp)
        chain = root / "chain.spec.ts"
        chain.write_text(
            "import { test } from '@playwright/test';\n"
            "// JUSTIFIED: the first navigation fallback is intentionally ignored\n"
            "expect(page.locator('.first')).toBeVisible()\n"
            "  .catch(() => {})\n"
            "expect(page.locator('.second')).toBeVisible()\n"
            "  .catch(() => {});\n",
            encoding="utf-8",
        )
        result = node_scan(chain, {"E2E_SMELL_FAIL_ON": "none"})
        swallowing = canonical_section(result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")
        assert "chain.spec.ts:4:" not in swallowing
        assert "chain.spec.ts:6:" in swallowing

        guards = root / "guards.spec.ts"
        guards.write_text(
            "import { test } from '@playwright/test';\n"
            "const fakeClock = { waitForTimeout() {} };\n"
            "const apiClient = { request(_x: unknown) {} };\n"
            "const fs = { rm(_x: unknown) {} };\n"
            "fakeClock.waitForTimeout(10);\n"
            "apiClient.request({ timeout: 0, force: true });\n"
            "fs.rm({ timeout: 0, force: true });\n",
            encoding="utf-8",
        )
        guards_result = node_scan(guards, {"E2E_SMELL_FAIL_ON": "any"})
        assert guards_result.returncode == 0, guards_result.stdout + guards_result.stderr

        real = root / "real.spec.ts"
        real.write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('real APIs', async ({ page }) => {\n"
            "  await page.waitForTimeout(10);\n"
            "  await expect(page).toHaveURL('/done', { timeout: 0 });\n"
            "  await page.getByRole('button').click({ force: true });\n"
            "});\n",
            encoding="utf-8",
        )
        real_result = node_scan(real, {"E2E_SMELL_FAIL_ON": "any"})
        assert real_result.returncode == 1
        assert "real.spec.ts:3:" in canonical_section(real_result.report, "[P1] #9 Playwright hard-coded sleep")
        assert "real.spec.ts:4:" in canonical_section(real_result.report, "[P1] #4g Zero-timeout")
        assert "real.spec.ts:5:" in canonical_section(real_result.report, "[P1] #5b Forced actionability")

        multiline = root / "multiline.cy.ts"
        multiline.write_text(
            "import { test } from '@playwright/test';\n"
            "test.describe.configure(\n"
            "  {\n"
            "    mode: 'serial',\n"
            "  },\n"
            ");\n"
            "cy.get('[data-cy=save]')\n"
            "  .click(\n"
            "    { force: true },\n"
            "  )\n"
            "  .should('be.visible');\n",
            encoding="utf-8",
        )
        multiline_result = node_scan(multiline, {"E2E_SMELL_FAIL_ON": "none"})
        assert "multiline.cy.ts:2:" in canonical_section(multiline_result.report, "[P1] #10b Serial Playwright suite")
        assert "multiline.cy.ts:8:" in canonical_section(multiline_result.report, "[P1?][LLM-TRIAGE] #10f Cypress action followed")

        syntax = root / "syntax.spec.ts"
        syntax.write_text(
            "const { test: pwTest, expect: pwExpect } = await import(`@playwright/test`);\n"
            "pwTest /* comment */ . /* comment */ only?.('comment focus', async () => {});\n"
            "`${pwTest.only('template focus', async () => {})}`;\n"
            "function localTest(test: any) {\n"
            "  test.only('local', () => {});\n"
            "}\n"
            "function localExpect(expect: Function, locator: unknown) {\n"
            "  expect(locator).toBeVisible();\n"
            "}\n"
            "pwExpect({}).toBeVisible();\n",
            encoding="utf-8",
        )
        syntax_result = node_scan(syntax, {"E2E_SMELL_FAIL_ON": "none"})
        focused = canonical_section(syntax_result.report, "[P0] #7 Focused test committed")
        assert "syntax.spec.ts:2:" in focused
        assert "syntax.spec.ts:3:" in focused
        assert "syntax.spec.ts:5:" not in focused
        missing = canonical_section(syntax_result.report, "[P1] #15 Missing await on Playwright expect")
        assert "syntax.spec.ts:8:" not in missing
        assert "syntax.spec.ts:10:" in missing

        candidate = root / "candidate.spec.ts"
        candidate.write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('candidate', async ({ page }) => {\n"
            "  if (await page.getByRole('dialog').isVisible()) {\n"
            "    await expect(page.getByRole('dialog')).toBeVisible();\n"
            "  }\n"
            "  await expect(page).toHaveURL('/');\n"
            "});\n",
            encoding="utf-8",
        )
        p0 = node_scan(candidate, {"E2E_SMELL_FAIL_ON": "p0"})
        p0_candidate = node_scan(
            candidate, {"E2E_SMELL_FAIL_ON": "p0-candidate"}
        )
        assert p0.returncode == 0
        assert p0_candidate.returncode == 1
        assert p0_candidate.report["counts"]["p0Candidate"] > 0
        # Without the unconditional assertion the gate holds the test's only
        # assertion: the mechanically confirmed #5a shape fails the p0 policy.
        confirmed = root / "confirmed.spec.ts"
        confirmed.write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('candidate', async ({ page }) => {\n"
            "  if (await page.getByRole('dialog').isVisible()) {\n"
            "    await expect(page.getByRole('dialog')).toBeVisible();\n"
            "  }\n"
            "});\n",
            encoding="utf-8",
        )
        confirmed_p0 = node_scan(confirmed, {"E2E_SMELL_FAIL_ON": "p0"})
        assert confirmed_p0.returncode == 1
        assert confirmed_p0.report["counts"]["p0"] == 2 and confirmed_p0.report["counts"]["p0Candidate"] == 0


def assert_v11_final_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-v11-") as temp:
        root = Path(temp)
        promises = root / "promises.spec.ts"
        promises.write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test('promise APIs', async ({ page }) => {\n"
            "  expect.poll(() => 1).toBe(1);\n"
            "  await expect.poll(() => 1).toBe(1);\n"
            "  expect(async () => {}).toPass();\n"
            "  await expect(async () => {}).toPass();\n"
            "  page.goto('/floating');\n"
            "  await page.goto('/observed');\n"
            "  page.locator('.job').waitFor();\n"
            "  await page.locator('.job').waitFor();\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(promises, {"E2E_SMELL_FAIL_ON": "none"})
        # poll/toPass require a runtime async-contract check in this bounded
        # port. Preserve both source locations as candidates, never confirmed.
        # A discarded retry assertion is the P0 instance of #15.
        missing_expect = finding_locations(result.report, "#15", severity="P0", disposition="candidate")
        assert "promises.spec.ts:3:" in missing_expect
        assert "promises.spec.ts:5:" in missing_expect
        assert "promises.spec.ts:4:" not in missing_expect
        assert "promises.spec.ts:6:" not in missing_expect
        missing_action = canonical_section(result.report, "[P1] #16 Missing await on Playwright action")
        assert "promises.spec.ts:7:" in missing_action
        assert "promises.spec.ts:9:" in missing_action
        assert "promises.spec.ts:8:" not in missing_action
        assert "promises.spec.ts:10:" not in missing_action

        credentials = root / "api-auth.spec.ts"
        credentials.write_text(
            "import { test } from '@playwright/test';\n"
            "const validUser = { username: 'demo-admin', password: 'literal-pass' };\n"
            "test('api auth', async ({ request }) => {\n"
            "  await request.post('/login', { data: { email: 'a@b.test', password: 'secret' } });\n"
            "});\n",
            encoding="utf-8",
        )
        credential_result = node_scan(credentials, {"E2E_SMELL_FAIL_ON": "none"})
        credential_section = canonical_section(credential_result.report, "[P1?][LLM-TRIAGE] #14 Hardcoded credential candidate")
        assert "api-auth.spec.ts:2:" in credential_section
        assert "api-auth.spec.ts:4:" in credential_section
        assert "demo-admin" not in credential_result.stdout
        assert "literal-pass" not in credential_result.stdout
        assert "a@b.test" not in credential_result.stdout
        assert "secret" not in credential_result.stdout

        justified = root / "justified.spec.ts"
        justified.write_text(
            "import { test } from '@playwright/test';\n"
            "// JUSTIFIED: only the immediately following call is intentional\n"
            "// unrelated note about a different concern\n"
            "expect(page.locator('.r')).toBeVisible().catch(() => {});\n",
            encoding="utf-8",
        )
        justified_result = node_scan(justified, {"E2E_SMELL_FAIL_ON": "none"})
        assert "justified.spec.ts:4:" in canonical_section(justified_result.report, "[P0?][LLM-TRIAGE] #3 Possible empty catch with unresolved test-outcome impact")

        cypress = root / "jquery.cy.ts"
        cypress.write_text(
            "expect(Cypress.$('[data-cy=missing]')).to.be.ok;\n",
            encoding="utf-8",
        )
        cypress_result = node_scan(cypress, {"E2E_SMELL_FAIL_ON": "p0"})
        # Bare Cypress globals provide source evidence, not pinned runtime provenance.
        assert cypress_result.returncode == 0
        assert "jquery.cy.ts:1:" in finding_locations(cypress_result.report, "#4f", severity="P0", disposition="candidate")

        computed = root / "computed.spec.ts"
        computed.write_text(
            "import { test, expect } from '@playwright/test';\n"
            "test['on' + 'ly']('computed focus', async ({ page }) => {\n"
            "  `${test.only('template focus', async () => {})}`;\n"
            "  page.locator('.save')['click']();\n"
            "  expect(page.locator('.save'))['toBeTruthy']();\n"
            "});\n",
            encoding="utf-8",
        )
        computed_result = node_scan(computed, {"E2E_SMELL_FAIL_ON": "none"})
        focused = canonical_section(computed_result.report, "[P0] #7 Focused test committed")
        assert "computed.spec.ts:2:" in focused
        assert "computed.spec.ts:3:" in focused
        assert "computed.spec.ts:4:" in all_finding_locations(computed_result.report)
        assert "computed.spec.ts:5:" in all_finding_locations(computed_result.report)

        router = root / "router.spec.ts"
        router.write_text(
            "const router = { page: { goto() { return Promise.resolve(); } } };\n"
            "router.page.goto().catch(() => {});\n",
            encoding="utf-8",
        )
        router_result = node_scan(router, {"E2E_SMELL_FAIL_ON": "none"})
        assert "router.spec.ts:2:" not in all_finding_locations(router_result.report)
        assert router_result.report["findings"] == [], router_result.report

        shadow = root / "shadow.spec.ts"
        shadow.write_text(
            "import { test, expect } from '@playwright/test';\n"
            "function local(helpers: any, locator: any) {\n"
            "  const { test, expect } = helpers;\n"
            "  test.only('local focus', () => {});\n"
            "  expect(locator).toBeVisible();\n"
            "}\n"
            "try { throw new Error('x'); } catch (expect) {\n"
            "  expect({}).toBeVisible();\n"
            "}\n",
            encoding="utf-8",
        )
        # Destructured unknown helpers and a catch-bound expect remain unproven,
        # with every original non-attribution guard retained below.
        shadow_result = node_scan(shadow, {"E2E_SMELL_FAIL_ON": "none"}, expected_diagnostics=source_diagnostics(shadow, [
            ("analysis-unknown", "focusedTests", "shadow.spec.ts", None),
            ("analysis-unknown", "promises", "shadow.spec.ts", 170, 'expect'),
            ("propagation-unsupported", "catchHandlers", "shadow.spec.ts", 233, 'catch (expect) {\n  expect({}).toBeVisible();\n}'),
        ]))
        assert "shadow.spec.ts:4:" not in all_finding_locations(shadow_result.report)
        assert "shadow.spec.ts:5:" not in all_finding_locations(shadow_result.report)
        assert "shadow.spec.ts:8:" not in all_finding_locations(shadow_result.report)


def assert_v12_final_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-v12-") as temp:
        root = Path(temp)

        regex_and_cjs = root / "regex-cjs.spec.ts"
        regex_and_cjs.write_text(
            "const tricky = /[\"']|\\/\\/|\\/\\*/;\n"
            "const test = require('@playwright/test').test;\n"
            "const expect = require('@playwright/test').expect;\n"
            "test.only('property extraction', async ({ page }) => {\n"
            "  expect(page.locator('.ready')).toBeTruthy();\n"
            "});\n",
            encoding="utf-8",
        )
        result = node_scan(regex_and_cjs, {"E2E_SMELL_FAIL_ON": "none"})
        assert "regex-cjs.spec.ts:4:" in canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "regex-cjs.spec.ts:5:" in canonical_section(result.report, "[P0] #4f Locator always-true assertion (truthy/defined/not-null)")

        foreign = root / "unit.e2e.ts"
        foreign.write_text(
            "import { expect, test } from 'vitest';\n"
            "test.only('unit focus', () => expect(true).toBe(true));\n",
            encoding="utf-8",
        )
        foreign_result = node_scan(foreign, {"E2E_SMELL_FAIL_ON": "none"})
        assert "unit.e2e.ts:2:" not in all_finding_locations(foreign_result.report)
        assert foreign_result.report["findings"] == [], foreign_result.report

        executable = root / "executable.spec.ts"
        executable.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "const raw = \"document.querySelector('.fake')\";\n"
            "const serial = 'test.describe.serial(';\n"
            "const idle = \"waitForLoadState('networkidle')\";\n"
            "/* document.querySelector('.comment') */\n"
            "test.describe.serial('real', () => {});\n"
            "document.querySelector('.real');\n"
            "await page.waitForLoadState('networkidle');\n",
            encoding="utf-8",
        )
        executable_result = node_scan(
            executable, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "executable.spec.ts:6:" in canonical_section(executable_result.report, "[P1] #10b Serial Playwright suite")
        assert "executable.spec.ts:7:" in canonical_section(executable_result.report, "[P1?][LLM-TRIAGE] #6 Raw DOM query inside test code")
        assert "executable.spec.ts:8:" in finding_locations(executable_result.report, "#9c", severity="P1", disposition="candidate")
        for inert_line in (2, 3, 4, 5):
            assert f"executable.spec.ts:{inert_line}:" not in all_finding_locations(executable_result.report)

        async_ops = root / "async-ops.spec.ts"
        async_ops.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('async APIs', async ({ page, request }) => {\n"
            "  const response = await request.get('/health');\n"
            "  expect(response).toBeOK();\n"
            "  await expect(response).toBeOK();\n"
            "  page.reload();\n"
            "  page.waitForURL('/ready');\n"
            "  page.waitForNavigation();\n"
            "  page.goBack();\n"
            "  page.goForward();\n"
            "  await page.reload();\n"
            "  await page.waitForURL('/done');\n"
            "  await page.waitForNavigation();\n"
            "  await page.goBack();\n"
            "  await page.goForward();\n"
            "});\n",
            encoding="utf-8",
        )
        async_result = node_scan(async_ops, {"E2E_SMELL_FAIL_ON": "none"})
        expect_section = canonical_section(async_result.report, "[P1] #15 Missing await on Playwright expect")
        assert "async-ops.spec.ts:4:" in expect_section
        assert "async-ops.spec.ts:5:" not in expect_section
        action_section = canonical_section(async_result.report, "[P1] #16 Missing await on Playwright action")
        for line in range(6, 11):
            assert f"async-ops.spec.ts:{line}:" in action_section
        for line in range(11, 16):
            assert f"async-ops.spec.ts:{line}:" not in action_section


def assert_v14_product_boundaries() -> None:
    # External expect import is unpinned; a review candidate does not prove its async contract.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-v14-") as temp:
        root = Path(temp)

        unresolved = root / "external-fixture.e2e.ts"
        unresolved.write_text(
            "import { test } from '@acme/e2e-fixtures';\n"
            "class Screen {\n"
            "  constructor(readonly appPage: Page) {}\n"
            "  save(selector: string) {\n"
            "    this.appPage.click(selector);\n"
            "  }\n"
            "}\n",
            encoding="utf-8",
        )
        unresolved_result = node_scan(
            unresolved, {"E2E_SMELL_FAIL_ON": "none"}
        )
        unresolved_heading = (
            "[P1?][LLM-TRIAGE] #17 "
            "Possible variable selector passed to Page API"
        )
        assert canonical_section(unresolved_result.report, unresolved_heading), unresolved_result.stdout
        assert "external-fixture.e2e.ts:5:" in canonical_section(unresolved_result.report, unresolved_heading)

        unresolved_expect = root / "external-expect.spec.ts"
        unresolved_expect.write_text(
            "import { expect, test } from '@acme/e2e-fixtures';\n"
            "expect(screen.savedToast).toBeVisible();\n",
            encoding="utf-8",
        )
        unresolved_expect_result = node_scan(
            unresolved_expect, {"E2E_SMELL_FAIL_ON": "none"}
        , expected_diagnostics=source_diagnostics(unresolved_expect, [('import-unpinned', 'promises', 'external-expect.spec.ts', 51, 'expect')]))
        unresolved_expect_heading = (
            "[P1?][LLM-TRIAGE] #15 "
            "Possible missing await on expect from unresolved test-fixture source"
        )
        assert canonical_section(unresolved_expect_result.report, unresolved_expect_heading)
        assert "external-expect.spec.ts:2:" in canonical_section(unresolved_expect_result.report, unresolved_expect_heading)

        justified = root / "enclosing.spec.ts"
        justified.write_text(
            "import { test } from '@playwright/test';\n"
            "// JUSTIFIED: cross-element relation has no locator equivalent\n"
            "await page.evaluate(() => {\n"
            "  return document.querySelector('.a') === document.querySelector('.b');\n"
            "});\n"
            "await page.evaluate(() => {\n"
            "  return document.querySelector('.must-report');\n"
            "});\n",
            encoding="utf-8",
        )
        justified_result = node_scan(
            justified, {"E2E_SMELL_FAIL_ON": "none"}
        )
        raw_dom = canonical_section(justified_result.report, "[P1?][LLM-TRIAGE] #6 Raw DOM query inside test code")
        assert "enclosing.spec.ts:4:" not in raw_dom
        assert "enclosing.spec.ts:7:" in raw_dom

        options = root / "options.spec.ts"
        options.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('quoted options', async ({ page }) => {\n"
            "  await expect(page.locator('.ready')).toBeVisible({ 'timeout' : 0 });\n"
            "  await page.getByRole('button').click({ \"force\" : true });\n"
            "});\n",
            encoding="utf-8",
        )
        options_result = node_scan(options, {"E2E_SMELL_FAIL_ON": "none"})
        assert "options.spec.ts:3:" in canonical_section(options_result.report, "[P1] #4g Zero-timeout retry/deadline hazard")
        assert "options.spec.ts:4:" in canonical_section(options_result.report, "[P1] #5b Forced actionability bypass")

        cypress = root / "variants.cy.ts"
        cypress.write_text(
            "const delayMs = 250;\n"
            "cy.wait(delayMs);\n"
            "cy.findByRole('button', { name: 'Save' }).click();\n"
            "let dynamicDelay = getDelay();\n"
            "cy.wait(dynamicDelay);\n",
            encoding="utf-8",
        )
        cypress_result = node_scan(cypress, {"E2E_SMELL_FAIL_ON": "none"})
        assert "variants.cy.ts:2:" in canonical_section(cypress_result.report, "[P1] #9b Cypress hard-coded sleep")
        assert "variants.cy.ts:5:" in canonical_section(cypress_result.report, "[P1?][LLM-TRIAGE] #9b Possible variable Cypress wait")
        assert "variants.cy.ts:5:" not in canonical_section(cypress_result.report, "[P1] #9b Cypress hard-coded sleep")
        assert not any(item["patternId"] == "#10c" for item in cypress_result.report["findings"]), cypress_result.stdout

        computed = root / "computed-cjs.spec.ts"
        computed.write_text(
            "const pw = require('@playwright/test');\n"
            "const expect = pw.expect;\n"
            "const truthyMatcher = 'toBeTruthy';\n"
            "let mutableMatcher = 'toBeTruthy';\n"
            "expect(page.locator('.ready'))[truthyMatcher]();\n"
            "expect(page.locator('.mutable'))[mutableMatcher]();\n",
            encoding="utf-8",
        )
        computed_result = node_scan(computed, {"E2E_SMELL_FAIL_ON": "none"}, expected_diagnostics=source_diagnostics(computed, [
            ("provenance-unsupported", "assertions", "computed-cjs.spec.ts", 144, "page.locator('.ready')"),
            ("shape-unsupported", "assertions", "computed-cjs.spec.ts", 186, "expect(page.locator('.mutable'))[mutableMatcher]"),
        ]))
        computed_heading = (
            "[P0?][LLM-TRIAGE] #4f "
            "Possible immutable computed truthiness matcher"
        )
        assert canonical_section(computed_result.report, computed_heading), computed_result.stdout
        computed_section = canonical_section(computed_result.report, computed_heading)
        assert "computed-cjs.spec.ts:5:" in computed_section
        assert "computed-cjs.spec.ts:6:" not in computed_section

        regex_keywords = root / "regex-keywords.spec.ts"
        regex_keywords.write_text(
            "import { test } from '@playwright/test';\n"
            "function matcher(value: string) { return /[\"']|\\/\\/|\\/\\*/.test(value); }\n"
            "function fail() { throw /test.only\\(['\"]/.exec('x'); }\n"
            "switch ('x') { case /document.querySelector\\(['\"]/.source: break; }\n"
            "test.only('real focus', async () => {});\n",
            encoding="utf-8",
        )
        regex_result = node_scan(
            regex_keywords, {"E2E_SMELL_FAIL_ON": "none"}
        )
        focused = canonical_section(regex_result.report, "[P0] #7 Focused test committed")
        assert "regex-keywords.spec.ts:3:" not in focused
        assert "regex-keywords.spec.ts:5:" in focused
        assert "regex-keywords.spec.ts:4:" not in all_finding_locations(regex_result.report)


def assert_cypress_role_name_matching_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-cypress-name-") as temp:
        spec = Path(temp) / "role.cy.ts"
        spec.write_text(
            "cy.findByRole('link', { name: 'Job' }).click();\n"
            "cy.findByRole('link', { name: /Job/ }).click();\n"
            "cy.findByRole('link', { name: /^Job$/ }).click();\n"
            "cy.findByLabelText('Job').type('value');\n"
            "cy.findByPlaceholderText('Job').type('value');\n"
            "// cy.findByRole('link', { name: /Job/ }).click();\n"
            'const example = "cy.findByRole(\'link\', { name: /Job/ }).click()";\n',
            encoding="utf-8",
        )
        result = node_scan(spec, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        candidates = canonical_section(result.report, "[P1?][LLM-TRIAGE] #10c Cypress accessible-name substring match")
        assert "role.cy.ts:2:" in candidates, result.stdout
        for line in (1, 3, 4, 5, 6, 7):
            assert f"role.cy.ts:{line}:" not in candidates, result.stdout
        assert not canonical_section(result.report, "[P1] #10c"), result.stdout


def assert_v15_blind_audit_boundaries() -> None:
    # Identity wrapper does not prove the unbound page runtime object.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-v15-") as temp:
        root = Path(temp)

        focused = root / "optional-focus.spec.ts"
        focused.write_text(
            "import { test } from '@playwright/test';\n"
            "test?.only('focused', async () => {});\n"
            "const runner = { only(_name: string, _fn: Function) {} };\n"
            "runner?.only('ordinary optional method', () => {});\n"
            "const callbacks = [(test: any) => test.only('local', () => {})];\n",
            encoding="utf-8",
        )
        focused_result = node_scan(focused, {"E2E_SMELL_FAIL_ON": "none"})
        focused_section = canonical_section(focused_result.report, "[P0] #7 Focused test committed")
        assert "optional-focus.spec.ts:2:" in focused_section
        assert "optional-focus.spec.ts:4:" not in focused_section
        assert "optional-focus.spec.ts:5:" not in focused_section

        comments = root / "comment-interposition.spec.ts"
        comments.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('comments', async ({ page }) => {\n"
            "  expect /* call */ (page.locator('.truthy')).toBeTruthy();\n"
            "  expect /* call */ (page.locator('.visible')).toBeVisible();\n"
            "  page.locator('.save').click /* call */ ();\n"
            "  const text = \"expect /* call */ (page.locator('.fake')).toBeTruthy()\";\n"
            "  // expect /* call */ (page.locator('.comment')).toBeVisible();\n"
            "  const action = \".click /* call */ ()\";\n"
            "});\n",
            encoding="utf-8",
        )
        comments_result = node_scan(
            comments, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "comment-interposition.spec.ts:3:" in canonical_section(comments_result.report, "[P0] #4f Locator always-true assertion (truthy/defined/not-null)")
        assert "comment-interposition.spec.ts:4:" in canonical_section(comments_result.report, "[P1] #15 Missing await on Playwright expect")
        assert "comment-interposition.spec.ts:5:" in canonical_section(comments_result.report, "[P1] #16 Missing await on Playwright action")
        for inert_line in (6, 7, 8):
            assert f"comment-interposition.spec.ts:{inert_line}:" not in all_finding_locations(comments_result.report)

        control_regex = root / "control-regex.ts"
        control_regex.write_text(
            "const enabled = true;\n"
            "const text = 'x';\n"
            "if (enabled) /cy\\.wait\\(500\\)/.test(text);\n"
            "while (enabled) /cy\\.wait\\(600\\)/.test(text);\n",
            encoding="utf-8",
        )
        regex_result = node_scan(
            control_regex, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert not any(item["patternId"] == "#9b" for item in regex_result.report["findings"])

        wrapped = root / "wrapped-locator.spec.ts"
        wrapped.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "const wrapper = (value: unknown) => value;\n"
            "expect(wrapper(page.locator('.ready'))).toBeTruthy();\n",
            encoding="utf-8",
        )
        wrapped_result = node_scan(wrapped, {"E2E_SMELL_FAIL_ON": "none"}, expected_diagnostics=source_diagnostics(wrapped, [('provenance-unsupported', 'assertions', 'wrapped-locator.spec.ts', 99, "wrapper(page.locator('.ready'))")]))
        final_truthy = (
            "[P0] #4f Locator always-true assertion (truthy/defined/not-null)"
        )
        assert not canonical_section(wrapped_result.report, final_truthy)
        assert "wrapped-locator.spec.ts:3:" in canonical_section(wrapped_result.report, "[P0?][LLM-TRIAGE] #4f Possible wrapped Locator truthiness assertion")

        cypress_support = root / "custom-support.ts"
        cypress_support.write_text(
            "Cypress.on('uncaught:exception', () => false);\n",
            encoding="utf-8",
        )
        support_result = node_scan(
            cypress_support, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "custom-support.ts:1:" in canonical_section(support_result.report, "[P0?][LLM-TRIAGE] #3b Cypress uncaught exception suppression")

        (root / "pw-fixtures.ts").write_text(
            "export { expect, test } from '@playwright/test';\n",
            encoding="utf-8",
        )
        transitive = root / "transitive-foreign-type.spec.ts"
        transitive.write_text(
            "import { expect, test } from './pw-fixtures';\n"
            "import type { Mock } from 'vitest';\n"
            "test.only('transitive Playwright', async () => {});\n",
            encoding="utf-8",
        )
        transitive_result = node_scan(
            transitive, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "transitive-foreign-type.spec.ts:3:" in canonical_section(transitive_result.report, "[P0] #7 Focused test committed")

        wdio = root / "webdriver.e2e.ts"
        wdio.write_text(
            "import { expect } from '@wdio/globals';\n"
            "it.only('webdriver focus', async () => {});\n",
            encoding="utf-8",
        )
        wdio_result = node_scan(wdio, {"E2E_SMELL_FAIL_ON": "none"})
        assert not any(item["patternId"] == "#7" for item in wdio_result.report["findings"])


def assert_binding_specific_playwright_expect_lineage() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-expect-lineage-") as temp:
        root = Path(temp)
        (root / "custom-expect.ts").write_text(
            "export const expect = (_value: unknown) => ({\n"
            "  toBeVisible() {},\n"
            "});\n",
            encoding="utf-8",
        )
        (root / "mixed-fixtures.ts").write_text(
            "export { test } from '@playwright/test';\n"
            "export { expect } from './custom-expect';\n",
            encoding="utf-8",
        )
        mixed_expect = root / "mixed-expect.spec.ts"
        mixed_expect.write_text(
            "import { expect, test } from './mixed-fixtures';\n"
            "test('custom assertion', async ({ page }) => {\n"
            "  expect(page.getByRole('status')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        mixed_expect_result = node_scan(
            mixed_expect, {"E2E_SMELL_FAIL_ON": "none"}
        )
        missing_expect_heading = "[P1] #15 Missing await on Playwright expect"
        if canonical_section(mixed_expect_result.report, missing_expect_heading):
            assert "mixed-expect.spec.ts:3:" not in canonical_section(mixed_expect_result.report, missing_expect_heading), mixed_expect_result.stdout

        (root / "pw-expect-source.ts").write_text(
            "export { expect as verify } from '@playwright/test';\n",
            encoding="utf-8",
        )
        (root / "pw-expect-barrel.ts").write_text(
            "export { verify as expect } from './pw-expect-source';\n"
            "export { test } from '@playwright/test';\n",
            encoding="utf-8",
        )
        transitive_expect = root / "transitive-expect.spec.ts"
        transitive_expect.write_text(
            "import { expect, test } from './pw-expect-barrel';\n"
            "test('Playwright assertion', async ({ page }) => {\n"
            "  expect(page.getByRole('status')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        transitive_expect_result = node_scan(
            transitive_expect, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "transitive-expect.spec.ts:3:" in canonical_section(transitive_expect_result.report, "[P1] #15 Missing await on Playwright expect"), transitive_expect_result.stdout


def assert_binding_specific_focused_test_lineage() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-focus-lineage-") as temp:
        root = Path(temp)
        (root / "custom-scenario.ts").write_text(
            "export const scenario = { only(_name: string, _fn: Function) {} };\n",
            encoding="utf-8",
        )
        (root / "mixed-barrel.ts").write_text(
            "export { test, test as default } from '@playwright/test';\n"
            "export { scenario } from './custom-scenario';\n",
            encoding="utf-8",
        )
        (root / "named.spec.ts").write_text(
            "import { test as scenario } from './mixed-barrel';\n"
            "scenario.only('named Playwright alias', async () => {});\n",
            encoding="utf-8",
        )
        (root / "default.spec.ts").write_text(
            "import scenario from './mixed-barrel';\n"
            "scenario.only('default Playwright alias', async () => {});\n",
            encoding="utf-8",
        )
        (root / "namespace.spec.ts").write_text(
            "import * as fixtures from './mixed-barrel';\n"
            "fixtures.test.only('namespace Playwright alias', async () => {});\n",
            encoding="utf-8",
        )
        (root / "commonjs.spec.cjs").write_text(
            "const { test: scenario } = require('./mixed-barrel');\n"
            "scenario.only('CommonJS Playwright alias', async () => {});\n",
            encoding="utf-8",
        )
        (root / "commonjs-namespace.spec.cjs").write_text(
            "const fixtures = require('./mixed-barrel');\n"
            "fixtures.test.only('CommonJS namespace alias', async () => {});\n",
            encoding="utf-8",
        )
        (root / "custom.spec.ts").write_text(
            "import { scenario } from './mixed-barrel';\n"
            "scenario.only('custom sibling export', async () => {});\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        for filename in (
            "named.spec.ts",
            "default.spec.ts",
            "namespace.spec.ts",
            "commonjs.spec.cjs",
            "commonjs-namespace.spec.cjs",
        ):
            assert f"{filename}:2:" in focused, result.stdout
        assert "custom.spec.ts:2:" not in focused, result.stdout


def assert_foreign_focused_binding_is_not_attributed_to_playwright() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-foreign-focus-") as temp:
        root = Path(temp)
        target = root / "mixed.spec.ts"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "import { it } from 'mocha';\n"
            "it.only('foreign focused test', () => {});\n"
            "test.only('Playwright focused test', async () => {});\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "mixed.spec.ts:3:" not in focused, result.stdout
        assert "mixed.spec.ts:4:" in focused, result.stdout

        (root / "unit-fixture.ts").write_text(
            "export { it } from 'mocha';\n",
            encoding="utf-8",
        )
        relative = root / "relative-mixed.spec.ts"
        relative.write_text(
            "import { test } from '@playwright/test';\n"
            "import { it } from './unit-fixture';\n"
            "it.only('relative foreign focus', () => {});\n"
            "test.only('Playwright focus', async () => {});\n",
            encoding="utf-8",
        )
        relative_result = node_scan(
            relative, {"E2E_SMELL_FAIL_ON": "none"}
        )
        relative_focused = canonical_section(relative_result.report, "[P0] #7 Focused test committed")
        assert "relative-mixed.spec.ts:3:" not in relative_focused
        assert "relative-mixed.spec.ts:4:" in relative_focused

        cypress = root / "mixed-cypress.spec.ts"
        cypress.write_text(
            "import type { Mock } from 'vitest';\n"
            "import { it } from 'mocha';\n"
            "describe.only('Cypress focused suite', () => {});\n"
            "it.only('foreign focused test', () => {});\n"
            "cy.get('main').should('be.visible');\n",
            encoding="utf-8",
        )
        cypress_result = node_scan(
            cypress, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert cypress_result.returncode == 0, cypress_result.stdout
        cypress_focused = canonical_section(cypress_result.report, "[P0] #7 Focused test committed")
        assert "mixed-cypress.spec.ts:3:" in cypress_focused, cypress_result.stdout
        assert "mixed-cypress.spec.ts:4:" not in cypress_focused, cypress_result.stdout
        # Both mixed-framework positive locations above must remain attributed.
        assert cypress_result.report["execution"]["complete"]


def assert_semicolonless_barrel_binding_lineage() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-semicolonless-") as temp:
        root = Path(temp)
        (root / "custom.ts").write_text(
            "export const scenario = { only(_name: string, _fn: Function) {} }\n",
            encoding="utf-8",
        )
        (root / "custom-expect.ts").write_text(
            "export const expect = (_value: unknown) => ({ toBeVisible() {} })\n",
            encoding="utf-8",
        )
        (root / "barrel.ts").write_text(
            "export { scenario } from './custom'\n"
            "export { expect as customExpect } from './custom-expect'\n"
            "export { test as namedTest, expect as namedExpect } from '@playwright/test'\n"
            "export { test as default } from '@playwright/test'\n"
            "export * from '@playwright/test'\n",
            encoding="utf-8",
        )
        (root / "named.spec.ts").write_text(
            "import { namedTest, namedExpect } from './barrel'\n"
            "namedTest.only('named lineage', async ({ page }) => {\n"
            "  namedExpect(page.getByRole('button')).toBeVisible();\n"
            "})\n",
            encoding="utf-8",
        )
        (root / "default.spec.ts").write_text(
            "import fixtureTest from './barrel'\n"
            "fixtureTest.only('default lineage', async () => {})\n",
            encoding="utf-8",
        )
        (root / "namespace.spec.ts").write_text(
            "import * as fixtures from './barrel'\n"
            "fixtures.test.only('namespace lineage', async ({ page }) => {\n"
            "  fixtures.expect(page.getByRole('button')).toBeVisible();\n"
            "})\n",
            encoding="utf-8",
        )
        (root / "custom.spec.ts").write_text(
            "import { customExpect, scenario } from './barrel'\n"
            "scenario.only('sibling export remains custom', async () => {})\n"
            "customExpect('value').toBeVisible();\n",
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        assert canonical_section(result.report, "[P1] #15 Missing await on Playwright expect"), result.stdout
        missing = canonical_section(result.report, "[P1] #15 Missing await on Playwright expect")
        for filename in ("named.spec.ts", "default.spec.ts", "namespace.spec.ts"):
            assert f"{filename}:2:" in focused, result.stdout
        assert "custom.spec.ts:2:" not in focused, result.stdout
        assert "named.spec.ts:3:" in missing, result.stdout
        assert "namespace.spec.ts:3:" in missing, result.stdout
        assert "custom.spec.ts:3:" not in missing, result.stdout


# SPDX-License-Identifier: Apache-2.0
# Additive current-product gates. Keep all six original legacy functions/fixtures.
# Requires existing scan_canonical/assert_complete_report/run_public_scan helpers.

def assert_current_tree_inventory_cannot_be_bypassed() -> None:
    with tempfile.TemporaryDirectory(prefix="node-inventory-policy-") as temporary:
        base = Path(temporary)
        root = base / "project"
        root.mkdir()
        outside = base / "outside.spec.ts"
        outside.write_text("import {test} from '@playwright/test';test.only('outside',()=>{});\n", encoding="utf-8")
        (root / "link.spec.ts").symlink_to(outside)
        for policy in ("none", "any", "p0", "p0-candidate"):
            report = scan_canonical(root, fail_on=policy)
            assert_inventory_rejected(report, {("unsupported-entry", "link.spec.ts")})
        raw = run_public_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert raw.returncode == 2 and "INCOMPLETE" in raw.stdout, raw.stdout
        assert not re.search(r"^Summary:", raw.stdout, re.MULTILINE), raw.stdout
        # Invalid bypass controls must be rejected, not silently ignored. This
        # is argument-policy evidence, separate from inventory/race evidence.
        for key in ("E2E_SMELL_SKIP_PREFLIGHT", "E2E_SMELL_ALLOW_UNSAFE_TREE"):
            rejected = run_public_scan(root, {key: "1", "E2E_SMELL_FAIL_ON": "none"})
            assert rejected.returncode == 2, rejected.stdout
            assert "INCOMPLETE" in rejected.stdout and "retired" in rejected.stdout, rejected.stdout
            assert not re.search(r"^Summary:", rejected.stdout, re.MULTILINE)


def assert_current_workload_contract(exact: Path, target: Path, long_line: Path) -> None:
    """Call after creating the unchanged three workload fixtures.

    The old configurable grep-output caps are retired, not ported to AST
    findings. The original cap enforcement remains tested via legacy_scan_path.
    This checks the replacement's explicit migration and fixed parser bound.
    """
    for file, lines in ((exact, [2, 3, 4]), (target, [2, 3, 4, 5]), (long_line, [2])):
        report = scan_canonical(file, fail_on="none")
        assert_complete_report(report, exit_code=0)
        assert [(finding["patternId"], finding["severity"], finding["disposition"], finding["line"])
                for finding in report["findings"]] == [("#7", "P0", "confirmed", line) for line in lines], report
    for key, value in (("E2E_SMELL_MAX_RULE_HITS", "3"),
                       ("E2E_SMELL_MAX_RULE_BYTES", "512"),
                       ("E2E_SMELL_MAX_RULE_HITS", "10001"),
                       ("E2E_SMELL_MAX_RULE_BYTES", "16777217")):
        result = run_public_scan(target, {key: value, "E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 2, result.stdout
        assert "INCOMPLETE" in result.stdout and "retired" in result.stdout, result.stdout
        assert not re.search(r"^Summary:|^\[P[012]", result.stdout, re.MULTILINE), result.stdout
    oversized = exact.parent / "node-parser-oversize.spec.ts"
    oversized.write_bytes(b"//" + b"x" * ((16 * 1024 * 1024) - 1))
    report = scan_canonical(oversized, fail_on="none")
    assert report["execution"]["complete"] is False and report["execution"]["exitCode"] == 2, report
    assert report["findings"] == [], report
    assert {"code": "candidate-unavailable", "detector": "readCandidate", "file": str(oversized.resolve())} in report["execution"]["diagnostics"], report
    # This assertion proves the fixed source-read ceiling. It does not claim a
    # Node per-rule hit/byte ceiling or accept an arbitrary failure as success.
    assert any("16 MiB parser limit" in reason for reason in report["execution"]["incomplete"]), report


def assert_scanner_workload_ceiling_fails_closed() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-workload-") as temp:
        root = Path(temp)
        exact = root / "exact.spec.ts"
        exact.write_text(
            "import { test } from '@playwright/test';\n"
            + "\n".join(
                f"test.only('exact case {index}', async () => {{}});"
                for index in range(3)
            )
            + "\n",
            encoding="utf-8",
        )
        exact_result = legacy_scan_path(
            exact,
            {
                "E2E_SMELL_FAIL_ON": "none",
                "E2E_SMELL_MAX_RULE_HITS": "3",
            },
        )
        assert exact_result.returncode == 0, exact_result.stdout
        assert exact_result.stdout.count("exact.spec.ts:") >= 3
        assert "INCOMPLETE" not in exact_result.stdout

        target = root / "overflow.spec.ts"
        lines = ["import { test } from '@playwright/test';"]
        lines.extend(
            f"test.only('overflow case {index}', async () => {{}});"
            for index in range(4)
        )
        target.write_text("\n".join(lines) + "\n", encoding="utf-8")

        result = legacy_scan_path(
            target,
            {
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "none",
                "E2E_SMELL_MAX_RULE_HITS": "3",
            },
            # This is a hang guard, not a performance budget. The assertions
            # below prove the workload ceiling stops before publishing partial
            # findings; wall time also includes scheduler starvation.
            timeout=SCANNER_HANG_TIMEOUT_SECONDS,
        )
        assert result.returncode == 2, result.stdout
        assert "INCOMPLETE" in result.stdout
        assert "E2E_SMELL_MAX_RULE_HITS" in result.stdout
        assert "[P0] #7" not in result.stdout
        assert "Summary:" not in result.stdout

        long_line = root / "long-line.spec.ts"
        long_line.write_text(
            "import { test } from '@playwright/test';\n"
            f"test.only('{'x' * 4096}', async () => {{}});\n",
            encoding="utf-8",
        )
        byte_result = legacy_scan_path(
            long_line,
            {
                "E2E_SMELL_FAIL_ON": "none",
                "E2E_SMELL_MAX_RULE_BYTES": "512",
            },
        )
        assert byte_result.returncode == 2, byte_result.stdout
        assert "INCOMPLETE" in byte_result.stdout
        assert "E2E_SMELL_MAX_RULE_BYTES=512" in byte_result.stdout
        assert "[P0] #7" not in byte_result.stdout
        assert "Summary:" not in byte_result.stdout

        hard_limit = legacy_scan_path(
            target,
            {
                "E2E_SMELL_FAIL_ON": "none",
                "E2E_SMELL_MAX_RULE_HITS": "10001",
            },
        )
        assert hard_limit.returncode == 2
        assert "must not exceed 10000" in hard_limit.stdout
        assert "[P0]" not in hard_limit.stdout

        hard_byte_limit = legacy_scan_path(
            target,
            {
                "E2E_SMELL_FAIL_ON": "none",
                "E2E_SMELL_MAX_RULE_BYTES": "16777217",
            },
        )
        assert hard_byte_limit.returncode == 2
        assert "must not exceed 16777216" in hard_byte_limit.stdout
        assert "[P0]" not in hard_byte_limit.stdout


        assert_current_workload_contract(exact, target, long_line)

def assert_ignore_files_cannot_hide_p0() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ignore-boundary-") as temp:
        outer = Path(temp)
        root = outer / "project"
        tests = root / "tests"
        git_info = root / ".git" / "info"
        tests.mkdir(parents=True)
        git_info.mkdir(parents=True)

        ignored_names = {
            "repo-gitignore.spec.ts",
            "repo-ignore.spec.ts",
            "repo-rgignore.spec.ts",
            "info-exclude.spec.ts",
            "parent-ignore.spec.ts",
            "parent-rgignore.spec.ts",
            "global-ignore.spec.ts",
        }
        for name in ignored_names:
            (tests / name).write_text(
                "import { test } from '@playwright/test';\n"
                "test.only('ignore files cannot hide this', async () => {});\n",
                encoding="utf-8",
            )
        vendor = tests / "dist"
        vendor.mkdir()
        (vendor / "explicitly-excluded.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('generated artifact remains excluded', async () => {});\n",
            encoding="utf-8",
        )

        (root / ".gitignore").write_text(
            "tests/repo-gitignore.spec.ts\n", encoding="utf-8"
        )
        (root / ".ignore").write_text(
            "tests/repo-ignore.spec.ts\n", encoding="utf-8"
        )
        (root / ".rgignore").write_text(
            "tests/repo-rgignore.spec.ts\n", encoding="utf-8"
        )
        (git_info / "exclude").write_text(
            "tests/info-exclude.spec.ts\n", encoding="utf-8"
        )
        (outer / ".ignore").write_text(
            "project/tests/parent-ignore.spec.ts\n", encoding="utf-8"
        )
        (outer / ".rgignore").write_text(
            "project/tests/parent-rgignore.spec.ts\n", encoding="utf-8"
        )
        home = outer / "home"
        global_ignore = home / ".config" / "git" / "ignore"
        global_ignore.parent.mkdir(parents=True)
        global_ignore.write_text(
            "global-ignore.spec.ts\n", encoding="utf-8"
        )
        ignore_environment = {
            **os.environ,
            "HOME": str(home),
            "XDG_CONFIG_HOME": str(home / ".config"),
        }
        # Start the ordinary-rg control at the directory containing its ignore
        # files. ripgrep 13 does not load these root files when handed only the
        # child "tests" path. The Node scan below still targets that same child.
        ordinary_rg = subprocess.run(
            [str(TRUSTED_RG), "--files", "--hidden", "."],
            cwd=root,
            env=ignore_environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert ordinary_rg.returncode == 0, ordinary_rg.stdout
        for name in {
            "repo-gitignore.spec.ts",
            "repo-ignore.spec.ts",
            "repo-rgignore.spec.ts",
            "info-exclude.spec.ts",
            "global-ignore.spec.ts",
        }:
            assert name not in ordinary_rg.stdout, (name, ordinary_rg.stdout)

        result = node_scan(
            tests,
            {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(home / ".config"),
                "E2E_SMELL_FAIL_ON": "p0",
            },
        )
        assert result.returncode == 1, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        for name in ignored_names:
            assert f"{name}:2:" in focused, result.stdout
        assert "explicitly-excluded.spec.ts" not in all_finding_locations(result.report)


def assert_public_tree_uses_framework_scope_instead_of_path_exclusion() -> None:
    scanner_source = legacy_scanner().read_text(encoding="utf-8")
    assert "!**/public/**" not in scanner_source
    assert "**/public/**" not in scanner_source

    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-public-scope-") as temp:
        root = Path(temp) / "project"
        public = root / "public"
        playwright = public / "tests" / "playwright-focused.spec.ts"
        cypress = public / "cypress" / "e2e" / "cypress-focused.cy.ts"
        unit = public / "unit" / "unit-focused.test.ts"
        unrelated = public / "assets" / "browser-runtime.js"
        minified = public / "assets" / "generated.spec.min.js"
        for path in (playwright, cypress, unit, unrelated, minified):
            path.parent.mkdir(parents=True, exist_ok=True)

        playwright.write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('public Playwright test remains in scope', async () => {});\n",
            encoding="utf-8",
        )
        cypress.write_text(
            "describe('public Cypress test', () => {\n"
            "  it.only('remains in scope', () => { cy.visit('/'); });\n"
            "});\n",
            encoding="utf-8",
        )
        unit.write_text(
            "import { test } from 'vitest';\n"
            "test.only('foreign unit runner stays out of scope', () => {});\n",
            encoding="utf-8",
        )
        unrelated.write_text(
            "const test = { only() {} };\n"
            "test.only('static browser asset has no E2E provenance', () => {});\n",
            encoding="utf-8",
        )
        minified.write_text(
            "import{test}from'@playwright/test';test.only('generated',()=>{});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "playwright-focused.spec.ts:2:" in focused, result.stdout
        assert "cypress-focused.cy.ts:2:" in focused, result.stdout
        assert "unit-focused.test.ts" not in all_finding_locations(result.report)
        assert "browser-runtime.js" not in all_finding_locations(result.report)
        assert "generated.spec.min.js" not in all_finding_locations(result.report)


def assert_public_asset_symlink_is_benign_but_source_entries_fail_closed() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-public-preflight-") as temp:
        base = Path(temp)
        root = base / "project"
        public = root / "public"
        public.mkdir(parents=True)
        (root / "clean.spec.ts").write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('clean', async ({ page }) => {\n"
            "  await expect(page.getByRole('main')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        logo = public / "logo.png"
        logo.write_bytes(b"not-real-png")
        (public / "logo-current.png").symlink_to(logo.name)

        benign_result = node_scan(root)
        assert benign_result.returncode == 0, benign_result.stdout
        assert benign_result.report["execution"]["complete"]
        assert "unsupported filesystem entries" not in benign_result.stdout

        target = base / "outside.spec.ts"
        target.write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('outside', async () => {});\n",
            encoding="utf-8",
        )
        (public / "linked.spec.ts").symlink_to(target)

        report = scan_canonical(root)
        assert_inventory_rejected(report, {("unsupported-entry", "linked.spec.ts")})

        (public / "linked.spec.ts").unlink()
        external_directory = base / "outside-tests"
        external_directory.mkdir()
        (external_directory / "hidden.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('hidden by directory link', async () => {});\n",
            encoding="utf-8",
        )
        (public / "current-assets").symlink_to(
            external_directory, target_is_directory=True
        )

        directory_report = scan_canonical(root)
        assert_inventory_rejected(directory_report, {("unsupported-entry", "current-assets")})


def assert_cdpath_cannot_redirect_relative_root() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-cdpath-") as temp:
        workspace = Path(temp)
        decoy = workspace / "scripts"
        cwd = workspace / "skills" / "e2e-reviewer"
        intended = cwd / "scripts"
        decoy.mkdir(parents=True)
        intended.mkdir(parents=True)
        (decoy / "safe.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test('decoy remains clean', async () => {});\n",
            encoding="utf-8",
        )
        (intended / "focused.spec.ts").write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('relative root must stay local', async () => {});\n",
            encoding="utf-8",
        )
        environment = os.environ.copy()
        environment.update(
            {
                "CDPATH": str(workspace),
                "E2E_SMELL_FAIL_ON": "p0",
                "LC_ALL": "C",
                "LC_CTYPE": "C",
                "LANG": "C",
            }
        )
        result = subprocess.run(
            ["/bin/bash", str(SCANNER), "scripts", "--format", "json"],
            cwd=cwd,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            check=False,
        )
        assert result.returncode == 1, result.stdout
        focused = finding_locations(json.loads(result.stdout), "#7", severity="P0", disposition="confirmed")
        assert "focused.spec.ts:2:" in focused
        assert str(decoy) not in result.stdout


def assert_ast_tier_honors_hard_exclusions_without_excluding_public_tests() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-ast-excludes-") as temp:
        root = Path(temp) / "project"
        bin_dir = Path(temp) / "bin"
        root.mkdir()
        bin_dir.mkdir()
        source = root / "real.spec.ts"
        source.write_text(
            "import { expect, test } from '@playwright/test';\n"
            "test('real', async ({ page }) => {\n"
            "  expect(page.getByRole('status')).toBeVisible();\n"
            "});\n",
            encoding="utf-8",
        )
        excluded_files = []
        fixture_named_files = []
        public_file = root / "public/generated.spec.ts"
        for relative in (
            "node_modules/pkg/generated.spec.ts",
            "playwright-report/generated.spec.ts",
            "cypress/reports/generated.spec.ts",
            "test-results/generated.spec.ts",
            "dist/generated.spec.ts",
            "build/generated.spec.ts",
            ".next/generated.spec.ts",
            "out/generated.spec.ts",
            "coverage/generated.spec.ts",
        ):
            path = root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(source.read_text(encoding="utf-8"), encoding="utf-8")
            excluded_files.append(path)
        for relative in (
            "evals/files/generated.spec.ts",
            "scripts/ci/fixtures/generated.spec.ts",
        ):
            path = root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(source.read_text(encoding="utf-8"), encoding="utf-8")
            fixture_named_files.append(path)
        public_file.parent.mkdir(parents=True)
        public_file.write_text(source.read_text(encoding="utf-8"), encoding="utf-8")

        fake_ast_grep = bin_dir / "ast-grep"
        fake_ast_grep.write_text(
            "#!/usr/bin/env python3\n"
            "from pathlib import Path\n"
            "import json, sys\n"
            "required = [\n"
            "  '--json=stream', '--no-ignore',\n"
            "  '!**/node_modules/**', '!**/.git/**',\n"
            "  '!**/playwright-report/**', '!**/cypress/reports/**',\n"
            "  '!**/test-results/**', '!**/dist/**', '!**/build/**',\n"
            "  '!**/.next/**', '!**/out/**', '!**/coverage/**',\n"
            "]\n"
            "if any(value not in sys.argv for value in required):\n"
            "    print('missing required machine-output/exclusion option', file=sys.stderr)\n"
            "    raise SystemExit(2)\n"
            "if '!**/public/**' in sys.argv:\n"
            "    print('public tests must not be blanket-excluded', file=sys.stderr)\n"
            "    raise SystemExit(2)\n"
            "rule = Path(sys.argv[sys.argv.index('--rule') + 1]).name\n"
            "root = Path(sys.argv[-1]).resolve()\n"
            "if rule == 'sg-15-missing-await-playwright-expect.yml':\n"
            "    for path in root.rglob('generated.spec.ts'):\n"
            "        print(json.dumps({'file': str(path), 'range': {'start': "
            "{'line': 2, 'column': 2}}}, separators=(',', ':')))\n"
            "    print(json.dumps({'file': str(root / 'real.spec.ts'), "
            "'range': {'start': {'line': 2, 'column': 2}}}, "
            "separators=(',', ':')))\n",
            encoding="utf-8",
        )
        fake_ast_grep.chmod(0o755)
        # build/, out/ and coverage/ stay excluded, but each TypeScript spec
        # there is listed as not analysed, so the scan is incomplete.
        listed = [{"code": "excluded-spec", "detector": "inventory", "file": str((root / name / "generated.spec.ts").resolve())}
                  for name in ("build", "coverage", "out")]
        current = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"}, expected_diagnostics=listed)
        locations = finding_locations(current.report, "#15", severity="P1", disposition="confirmed")
        assert len([f for f in current.report["findings"] if f["patternId"] == "#15"]) == 4
        for allowed in [source, public_file, *fixture_named_files]:
            assert f"{allowed.resolve()}:3:" in locations
        for excluded in excluded_files:
            assert str(excluded.resolve()) not in all_finding_locations(current.report)

        result = legacy_scan_path(
            root,
            {
                "E2E_SMELL_AST_GREP_BIN": str(fake_ast_grep),
                "E2E_SMELL_NO_AST_GREP_DOWNLOAD": "1",
                "E2E_SMELL_NO_ESLINT_DOWNLOAD": "1",
                "E2E_SMELL_FAIL_ON": "none",
            },
        )
        assert result.returncode == 0, result.stdout
        assert "[AST] sg-15-missing-await-playwright-expect (4 hits)" in result.stdout
        assert "real.spec.ts:3:3" in result.stdout
        assert f"{public_file}:3:3" in result.stdout
        for path in fixture_named_files:
            assert f"{path}:3:3" in result.stdout
        for path in excluded_files:
            assert str(path) not in result.stdout


def assert_fixture_path_exclusions_are_self_repo_only() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-fixture-names-") as temp:
        root = Path(temp) / "project"
        targets = (
            root / "evals" / "files" / "focused.spec.ts",
            root / "scripts" / "ci" / "fixtures" / "focused.spec.ts",
            root / "scripts/evals/skills/e2e-reviewer/files/focused.spec.ts",
        )
        for target in targets:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(
                "import { test } from '@playwright/test';\n"
                "test.only('fixture-shaped external project file', async () => {});\n",
                encoding="utf-8",
            )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        focused = finding_locations(result.report, "#7", severity="P0", disposition="confirmed")
        for target in targets:
            assert f"{target.resolve()}:2:" in focused, result.stdout

    with tempfile.TemporaryDirectory(
        prefix=".e2e-reviewer-nested-project-",
        dir=ROOT,
    ) as temp:
        nested_root = Path(temp)
        (nested_root / "package.json").write_text("{}\n", encoding="utf-8")
        nested_target = nested_root / "evals" / "files" / "focused.spec.ts"
        nested_target.parent.mkdir(parents=True)
        nested_target.write_text(
            "import { test } from '@playwright/test';\n"
            "test.only('nested external project file', async () => {});\n",
            encoding="utf-8",
        )

        nested_result = node_scan(nested_root, {"E2E_SMELL_FAIL_ON": "none"})
        assert nested_result.returncode == 0, nested_result.stdout
        nested_focused = finding_locations(nested_result.report, "#7", severity="P0", disposition="confirmed")
        assert f"{nested_target.resolve()}:2:" in nested_focused, nested_result.stdout


def summary_line(output: str) -> str:
    return next(
        line for line in output.splitlines() if line.startswith("Summary:")
    )


def assert_self_repo_scan_is_decided_by_the_scanned_project() -> None:
    # Fixture exclusion must follow the project under scan, never the scanner's
    # own location. reinstall-skills.sh installs REAL COPIES, so a
    # location-derived answer made the documented verify-reviewer flow report
    # this repository's intentional fixtures as findings while an in-repo run of
    # the identical scanner reported none.
    source = legacy_scanner().read_text(encoding="utf-8")
    assert "SCANNER_REPO_ROOT_REAL" not in source, (
        "self-repo detection must not reintroduce a scanner-location fingerprint"
    )
    assert '-f "$PROJECT_ROOT_REAL/AGENTS.md"' in source

    target = ROOT / "skills"
    in_repo = scan_canonical(target, fail_on="none")
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-installed-") as temp:
        installed = Path(temp) / "e2e-reviewer"
        shutil.copytree(ROOT / "skills/e2e-reviewer", installed)
        copied = scan_canonical(
            target,
            fail_on="none",
            scanner=installed / "scripts/scan.sh",
        )

    assert_complete_report(in_repo, exit_code=0)
    assert_complete_report(copied, exit_code=0)
    for result in (in_repo, copied):
        assert "evals/files" not in all_finding_locations(result), result
        assert "scripts/evals/skills" not in all_finding_locations(result), result
    assert in_repo["counts"] == copied["counts"], (
        in_repo["counts"],
        copied["counts"],
    )


def assert_symlinked_invocation_matches_real_path() -> None:
    # A symlinked scan.sh used to resolve its own location logically, so
    # `../../..` walked the symlink's parent, the repository fingerprint missed,
    # SELF_REPO_SCAN stayed 0, and this repo's intentional fixture tree came
    # back as real findings. The same defect aimed ASTGREP_RULES_DIR at a
    # nonexistent directory; because the Tier 2 branch AND its "not run" notice
    # both gate on `-d` that path, the tier vanished without printing anything.
    # The Tier 2 paths are asserted at source level so this check stays
    # deterministic on hosts that have no ast-grep.
    source = legacy_scanner().read_text(encoding="utf-8")
    for variable in ("ASTGREP_RULES_DIR", "ASTGREP_JSON_PARSER"):
        assignments = [
            line
            for line in source.splitlines()
            if line.startswith(f"{variable}=")
        ]
        assert len(assignments) == 1, assignments
        assert "SCANNER_DIR_REAL" in assignments[0], assignments[0]

    ancestor = ROOT / "scripts/evals/skills/e2e-reviewer"
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-symlink-") as temp:
        link = Path(temp) / "scan-link.sh"
        link.symlink_to(SCANNER)
        real = scan_canonical(ancestor, fail_on="none")
        linked = scan_canonical(
            ancestor,
            fail_on="none",
            scanner=link,
        )

    assert_complete_report(real, exit_code=0)
    assert_complete_report(linked, exit_code=0)
    for result in (real, linked):
        assert "evals/files" not in all_finding_locations(result), result
        assert "scripts/evals/skills" not in all_finding_locations(result), result
    assert real["counts"] == linked["counts"], (
        real["counts"],
        linked["counts"],
    )


def assert_inherited_path_and_output_are_untrusted() -> None:
    real_rg = TRUSTED_RG
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-path-output-") as temp:
        outer = Path(temp)
        root = outer / "project"
        fake_bin = outer / "ambient-bin"
        root.mkdir()
        fake_bin.mkdir()
        marker = outer / "ambient-tool-ran"
        for tool in ("rg", "mktemp", "head", "sed", "ast-grep", "node", "npx"):
            fake = fake_bin / tool
            fake.write_text(
                "#!/bin/bash\n"
                f"printf '%s\\n' {tool!r} >> {str(marker)!r}\n"
                "exit 99\n",
                encoding="utf-8",
            )
            fake.chmod(0o755)

        target = root / "injected.spec.ts"
        target.write_bytes(
            b"import { test } from '@playwright/test';\n"
            b"test.only('```\x1b[2J\x1b[H forged \xe2\x80\xae summary', async () => {});\n"
        )
        result = run_public_scan(
            root,
            {
                "PATH": f"{fake_bin}:{os.environ['PATH']}",
            },
        )
        assert result.returncode == 1, result.stdout
        assert not marker.exists(), marker.read_text(encoding="utf-8")
        assert "\x1b" not in result.stdout
        assert "\u202e" not in result.stdout
        assert "forged" not in result.stdout  # source excerpts are never emitted

        startup_marker = outer / "hostile-startup-ran"
        hostile_startup = outer / "hostile-bash-env"
        hostile_startup.write_text(
            f"printf '%s\\n' bash-env >> {str(startup_marker)!r}\n"
            "exit 0\n",
            encoding="utf-8",
        )
        privileged_result = run_public_scan(
            root,
            {
                "BASH_ENV": str(hostile_startup),
                "ENV": str(hostile_startup),
                "BASH_FUNC_mktemp%%": (
                    f"() {{ printf '%s\\n' mktemp-function "
                    f">> {str(startup_marker)!r}; return 0; }}"
                ),
                "BASH_FUNC_head%%": (
                    f"() {{ printf '%s\\n' head-function "
                    f">> {str(startup_marker)!r}; return 0; }}"
                ),
                "BASH_FUNC_awk%%": (
                    f"() {{ printf '%s\\n' awk-function "
                    f">> {str(startup_marker)!r}; return 0; }}"
                ),
            },
        )
        assert privileged_result.returncode == 1, privileged_result.stdout
        assert "forged" not in privileged_result.stdout
        assert not startup_marker.exists(), (
            "privileged scanner entry processed hostile shell startup state: "
            + startup_marker.read_text(encoding="utf-8")
        )

        scrub_marker = outer / "imported-function-ran"
        scrubbed_result = run_public_scan(
            root,
            {
                "BASH_FUNC_mktemp%%": (
                    f"() {{ printf '%s\\n' mktemp-function "
                    f">> {str(scrub_marker)!r}; return 0; }}"
                ),
                "BASH_FUNC_head%%": (
                    f"() {{ printf '%s\\n' head-function "
                    f">> {str(scrub_marker)!r}; return 0; }}"
                ),
                "BASH_FUNC_awk%%": (
                    f"() {{ printf '%s\\n' awk-function "
                    f">> {str(scrub_marker)!r}; return 0; }}"
                ),
            },
            privileged=False,
        )
        assert scrubbed_result.returncode == 1, scrubbed_result.stdout
        assert "forged" not in scrubbed_result.stdout
        assert not scrub_marker.exists(), (
            "scanner builtin scrub left an imported function callable: "
            + scrub_marker.read_text(encoding="utf-8")
        )

        workflow = WORKFLOW.read_text(encoding="utf-8")
        assert "echo '```text'" not in workflow
        assert "tr '\\000-\\010\\013\\014\\016-\\037\\177' '?'" in workflow
        assert "sed 's/^/    /'" in workflow
        assert "ci-local-report` artifact" in workflow
        assert "skills/e2e-reviewer/scripts/scan.sh ." not in workflow
        ci_local = CI_LOCAL.read_text(encoding="utf-8")
        assert 'run_python scripts/ci/lib/self-scan-view.py "$REPO_ROOT"' in ci_local
        self_scan_view = (ROOT / "scripts/ci/lib/self-scan-view.py").read_text(encoding="utf-8")
        assert '"skills", "scripts"' in self_scan_view
        assert '"p0-candidate"' in self_scan_view
        assert "scan.sh . " not in ci_local

        project_rg = root / "project-rg"
        project_rg.write_text(
            "#!/bin/bash\n"
            f"touch {str(marker)!r}\n"
            "exit 0\n",
            encoding="utf-8",
        )
        project_rg.chmod(0o755)
        escaped_link = outer / "outside-looking-rg"
        escaped_link.symlink_to(project_rg)
        rejected = run_public_scan(root, {"E2E_SMELL_RG_BIN": str(escaped_link)})
        assert rejected.returncode == 2, rejected.stdout
        assert "retired E2E_SMELL_* backend, executable or limit setting" in (
            rejected.stdout
        )
        assert not marker.exists()


def assert_v16_unresolved_scope_boundaries() -> None:
    # Unpinned workspace expect cannot confirm numeric assertion semantics.
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-v16-") as temp:
        root = Path(temp)

        workspace = root / "workspace-fixture.ts"
        workspace.write_text(
            "import { test } from '@workspace/e2e-fixtures';\n"
            "class Dashboard {\n"
            "  save() {\n"
            "    this.saveButton.click();\n"
            "  }\n"
            "  open(selector: string) {\n"
            "    this.dashboardPage.click(selector);\n"
            "  }\n"
            "}\n",
            encoding="utf-8",
        )
        workspace_result = node_scan(
            workspace, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "workspace-fixture.ts:4:" in canonical_section(workspace_result.report, "[P1?][LLM-TRIAGE] #16 Possible missing await on Locator/POM action")
        assert "workspace-fixture.ts:7:" in canonical_section(workspace_result.report, "[P1?][LLM-TRIAGE] #17 Possible variable selector passed to Page API")

        unit = root / "unit-fixture.ts"
        unit.write_text(
            "import { test } from 'vitest';\n"
            "class Dashboard {\n"
            "  save() { this.saveButton.click(); }\n"
            "  open(selector: string) { this.dashboardPage.click(selector); }\n"
            "}\n",
            encoding="utf-8",
        )
        unit_result = node_scan(unit, {"E2E_SMELL_FAIL_ON": "none"})
        assert not any(item["patternId"] == "#16" for item in unit_result.report["findings"])
        assert not any(item["patternId"] == "#17" for item in unit_result.report["findings"])

        aliases = root / "focused-aliases.spec.ts"
        aliases.write_text(
            "import { test } from '@playwright/test';\n"
            "const focused = test.only;\n"
            "focused('property alias', async () => {});\n"
            "const { only: focusedDestructured } = test;\n"
            "focusedDestructured('destructured alias', async () => {});\n"
            "const { only } = test;\n"
            "only('shorthand destructured alias', async () => {});\n"
            "const boundFocused = test.only.bind(test);\n"
            "boundFocused('bound alias', async () => {});\n"
            "const runner = { only: (_name: string, _fn: Function) => {} };\n"
            "const ordinary = runner.only;\n"
            "ordinary('ordinary object', () => {});\n"
            "const wrongBound = test.only.bind(runner);\n"
            "wrongBound('wrong receiver', () => {});\n"
            "let reassigned = test.only;\n"
            "reassigned = runner.only;\n"
            "reassigned('reassigned alias', () => {});\n"
            "function local(focused: Function) {\n"
            "  focused('shadowed parameter', () => {});\n"
            "}\n",
            encoding="utf-8",
        )
        alias_result = node_scan(aliases, {"E2E_SMELL_FAIL_ON": "none"})
        alias_section = canonical_section(alias_result.report, "[P0] #7 Focused test alias committed")
        assert "focused-aliases.spec.ts:3:" in alias_section
        assert "focused-aliases.spec.ts:5:" in alias_section, alias_result.stdout
        assert "focused-aliases.spec.ts:7:" in alias_section
        assert "focused-aliases.spec.ts:9:" in alias_section
        for guard_line in (12, 14, 17, 19):
            assert f"focused-aliases.spec.ts:{guard_line}:" not in alias_section

        cypress_aliases = root / "focused-aliases.cy.ts"
        cypress_aliases.write_text(
            "const focused = it.only;\n"
            "focused('Cypress property alias', () => {});\n"
            "const { only } = test;\n"
            "only('Cypress shorthand alias', () => {});\n"
            "const { only: focusedSuite } = describe;\n"
            "focusedSuite('Cypress renamed alias', () => {});\n"
            "const runner = { only: (_name: string, _fn: Function) => {} };\n"
            "const ordinary = runner.only;\n"
            "ordinary('ordinary object', () => {});\n"
            "const wrongBound = it.only.bind(runner);\n"
            "wrongBound('wrong receiver', () => {});\n"
            "let reassigned = it.only;\n"
            "reassigned = runner.only;\n"
            "reassigned('reassigned alias', () => {});\n"
            "function local(focused: Function) {\n"
            "  focused('shadowed parameter', () => {});\n"
            "}\n",
            encoding="utf-8",
        )
        cypress_alias_result = node_scan(
            cypress_aliases, {"E2E_SMELL_FAIL_ON": "none"}
        )
        cypress_alias_section = canonical_section(cypress_alias_result.report, "[P0] #7 Focused test alias committed")
        for hit_line in (2, 4, 6):
            assert (
                f"focused-aliases.cy.ts:{hit_line}:" in cypress_alias_section
            ), cypress_alias_result.stdout
        for guard_line in (9, 11, 14, 16):
            assert (
                f"focused-aliases.cy.ts:{guard_line}:"
                not in cypress_alias_section
            )

        vitest_alias = root / "focused-vitest.cy.ts"
        vitest_alias.write_text(
            "import { it } from 'vitest';\n"
            "const focused = it.only;\n"
            "focused('unit alias', () => {});\n",
            encoding="utf-8",
        )
        vitest_alias_result = node_scan(
            vitest_alias, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "Focused test alias committed" not in vitest_alias_result.stdout

        mocha_alias = root / "focused-mocha.cy.ts"
        mocha_alias.write_text(
            "import { it } from 'mocha';\n"
            "const focused = it.only;\n"
            "focused('Mocha alias', () => {});\n",
            encoding="utf-8",
        )
        mocha_alias_result = node_scan(
            mocha_alias, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "Focused test alias committed" not in mocha_alias_result.stdout

        shadowed_receiver = root / "shadowed-receiver.cy.ts"
        shadowed_receiver.write_text(
            "const runner = { only: (_name: string, _fn: Function) => {} };\n"
            "const it = runner;\n"
            "const focused = it.only;\n"
            "focused('shadowed receiver', () => {});\n",
            encoding="utf-8",
        )
        shadowed_receiver_result = node_scan(
            shadowed_receiver, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert (
            "Focused test alias committed"
            not in shadowed_receiver_result.stdout
        )

        cypress_runtime_alias = root / "focused-runtime.spec.ts"
        cypress_runtime_alias.write_text(
            "cy.visit('/ready');\n"
            "const focused = it.only;\n"
            "focused('runtime-proven Cypress alias', () => {});\n",
            encoding="utf-8",
        )
        cypress_runtime_result = node_scan(
            cypress_runtime_alias, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert "focused-runtime.spec.ts:3:" in canonical_section(cypress_runtime_result.report, "[P0] #7 Focused test alias committed"), cypress_runtime_result.stdout

        unresolved_numeric = root / "unresolved-numeric.ts"
        unresolved_numeric.write_text(
            "import { expect, test } from '@/fixtures';\n"
            "test('numeric', async () => {\n"
            "  expect(0).toBeGreaterThanOrEqual(0);\n"
            "});\n",
            encoding="utf-8",
        )
        numeric_result = node_scan(
            unresolved_numeric, {"E2E_SMELL_FAIL_ON": "none"}
        , expected_diagnostics=source_diagnostics(unresolved_numeric, [('import-unpinned', 'assertions', 'unresolved-numeric.ts', 75, 'expect')]))
        assert "unresolved-numeric.ts:3:" in canonical_section(numeric_result.report, "[P0?][LLM-TRIAGE] #4a Always-true numeric assertion")

        unit_numeric = root / "unit-numeric.ts"
        unit_numeric.write_text(
            "import { expect, test } from 'vitest';\n"
            "test('numeric', () => expect(0).toBeGreaterThanOrEqual(0));\n",
            encoding="utf-8",
        )
        unit_numeric_result = node_scan(
            unit_numeric, {"E2E_SMELL_FAIL_ON": "none"}
        )
        assert not any(item["patternId"] == "#4a" for item in unit_numeric_result.report["findings"])


def assert_v25_scanner_security_boundaries() -> None:
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-v25-") as temp:
        root = Path(temp)

        unresolved = root / "custom-fixture-alias.ts"
        unresolved.write_text(
            "import { test as scenario, expect as verify } "
            "from '@workspace/e2e-fixtures';\n"
            "scenario.only('focused candidate', async () => {});\n"
            "scenario('P0 candidates', async ({ page }) => {\n"
            "  await verify(page.locator('.ready')).toBeVisible().catch(() => {});\n"
            "  verify(0).toBeGreaterThanOrEqual(0);\n"
            "  verify(page.locator('.ready')).toBeTruthy();\n"
            "  if (await page.locator('.optional').isVisible()) {\n"
            "    await verify(page.locator('.status')).toBeVisible();\n"
            "  }\n"
            "  page.locator('.discarded');\n"
            "});\n",
            encoding="utf-8",
        )
        current_unresolved = node_scan(unresolved, expected_diagnostics=source_diagnostics(unresolved, [
            ("import-unpinned", "focusedTests", "custom-fixture-alias.ts", None),
            ("import-unpinned", "assertions", "custom-fixture-alias.ts", 250, 'verify'),
            ("import-unpinned", "assertions", "custom-fixture-alias.ts", 289, 'verify'),
            ("import-unpinned", "assertions", "custom-fixture-alias.ts", 450, 'page'),
            ("import-unpinned", "promises", "custom-fixture-alias.ts", 186, 'verify'),
            ("import-unpinned", "catchHandlers", "custom-fixture-alias.ts", None),
            ("import-unpinned", "conditionalAssertions", "custom-fixture-alias.ts", 346, "page.locator('.optional')"),
            ("analysis-unknown", "conditionalAssertions", "custom-fixture-alias.ts", 346, "page.locator('.optional').isVisible()"),
            ("import-unpinned", "conditionalAssertions", "custom-fixture-alias.ts", 397, 'verify'),
        ]))
        expected = {"#3": 4, "#4a": 5, "#4f": 6, "#5a": 7, "#7": 2, "#8a": 10}
        for pattern, line in expected.items():
            assert f"custom-fixture-alias.ts:{line}:" in finding_locations(current_unresolved.report, pattern, severity="P0", disposition="candidate")
        assert current_unresolved.report["counts"]["p0"] == 0
        unresolved_result = legacy_scan_path(unresolved)
        assert unresolved_result.returncode == 0, unresolved_result.stdout
        unresolved_expectations = {
            "#3 Possible empty catch with unresolved test-outcome impact": 4,
            "#4a Always-true numeric assertion": 5,
            "#4f Possible Locator truthiness in unresolved test-fixture source": 6,
            "#5a Conditional branch contains assertion": 7,
            "#7 Possible Focused test committed (framework provenance unproven)": 2,
            "#8a Dangling Playwright locator statement": 10,
        }
        for heading, line in unresolved_expectations.items():
            assert (
                f"[P0?][LLM-TRIAGE] {heading}" in unresolved_result.stdout
            ), unresolved_result.stdout
            assert f"custom-fixture-alias.ts:{line}:" in section(
                unresolved_result.stdout, f"[P0?][LLM-TRIAGE] {heading}"
            )
        assert "0 P0" in unresolved_result.stdout

        focus = root / "focus-boundaries.spec.ts"
        focus.write_text(
            "import { test } from '@playwright/test';\n"
            "const single = test['only'];\n"
            "single('single quote computed alias', async () => {});\n"
            'const double = test["only"];\n'
            "double('double quote computed alias', async () => {});\n"
            "const runner = { only: (_name: string, _fn: Function) => {} };\n"
            "const ordinary = runner['only'];\n"
            "ordinary('foreign computed alias', () => {});\n"
            "const reassigned = test['only'];\n"
            "reassigned = runner.only;\n"
            "reassigned('reassigned computed alias', () => {});\n"
            "function local(single: Function) {\n"
            "  single('shadowed computed alias', () => {});\n"
            "}\n"
            "const regexCheck = (value: string) => "
            r"/test\.only\(/.test(value);"
            "\n",
            encoding="utf-8",
        )
        current_focus = node_scan(focus, {"E2E_SMELL_FAIL_ON": "none"})
        assert {item["line"] for item in current_focus.report["findings"] if item["patternId"] == "#7"} == {3, 5}
        focus_result = legacy_scan_path(focus, {"E2E_SMELL_FAIL_ON": "none"})
        alias_section = section(
            focus_result.stdout, "[P0] #7 Focused test alias committed"
        )
        assert "focus-boundaries.spec.ts:3:" in alias_section
        assert "focus-boundaries.spec.ts:5:" in alias_section
        for guard_line in (8, 11, 13, 15):
            assert f"focus-boundaries.spec.ts:{guard_line}:" not in alias_section
        assert "focus-boundaries.spec.ts:15:" not in focus_result.stdout

        for invalid_timeout in ("0", "abc", "3601"):
            timeout_result = legacy_scan_path(
                focus,
                {"E2E_SMELL_ESLINT_TIMEOUT_SECS": invalid_timeout},
            )
            assert timeout_result.returncode == 2, timeout_result.stdout
            assert "E2E_SMELL_ESLINT_TIMEOUT_SECS" in timeout_result.stdout


def assert_multiline_cypress_chain_proves_provenance() -> None:
    """A Prettier-wrapped `cy` chain is real Cypress provenance.

    The foreign-runner branch of file_has_framework_provenance ignores filename
    and directory evidence, so a chain whose dots start the next line is the
    only thing that can keep these specs in scope. A line-anchored search never
    sees it and silently drops the whole file.
    """
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-cy-chain-") as temp:
        root = Path(temp)
        (root / "cypress.config.ts").write_text(
            "import { defineConfig } from 'cypress';\n"
            "export default defineConfig({ e2e: { baseUrl: 'http://localhost:3000' } });\n",
            encoding="utf-8",
        )
        specs = root / "cypress" / "e2e"
        specs.mkdir(parents=True)
        (specs / "login.cy.ts").write_text(
            "import { describe } from 'mocha';\n"
            "describe('login', () => {\n"
            "  it.only('logs in', () => {\n"
            "    cy\n"
            "      .visit('/login')\n"
            "      .get('#user')\n"
            "      .click();\n"
            "  });\n"
            "});\n",
            encoding="utf-8",
        )
        (specs / "commands.cy.ts").write_text(
            "import { describe } from 'mocha';\n"
            "Cypress\n"
            "  .Commands\n"
            "  .add('login', () => {});\n"
            "describe('profile', () => {\n"
            "  it.only('opens', () => {});\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "login.cy.ts:3:" in focused, result.stdout
        assert "commands.cy.ts:6:" in focused, result.stdout
        assert result.report["files"] == 3, result.report  # config plus both original specs


def assert_type_only_foreign_imports_do_not_leave_e2e_scope() -> None:
    """Type-only imports are erased before any runner starts.

    `import type { Context } from 'mocha'` says nothing about which runner
    executes the file, so it must not trigger the foreign-runner exclusion. A
    real value import of the same package still must.
    """
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-type-only-") as temp:
        root = Path(temp)
        erased = {
            "type-default.cy.ts": "import type Ctx from 'mocha';\n",
            "type-named.cy.ts": "import type { Context } from 'mocha';\n",
            "type-namespace.cy.ts": "import type * as mocha from 'mocha';\n",
            "type-inline.cy.ts": "import { type Context } from 'mocha';\n",
            "type-reexport.cy.ts": "export type { Context } from 'mocha';\n",
            "type-dynamic.cy.ts": "type Ctx = import('mocha').Context;\n",
        }
        executed = {
            "value-named.cy.ts": "import { it } from 'vitest';\n",
            "value-default.cy.ts": "import mocha from 'mocha';\n",
            "value-namespace.cy.ts": "import * as jest from 'jest';\n",
            "value-mixed.cy.ts": "import { type Context, it } from 'mocha';\n",
            "value-binding-named-type.cy.ts": "import { type } from 'vitest';\n",
            "value-require.cy.ts": "const { it } = require('vitest');\n",
            "value-dynamic.cy.ts": "const runner = await import('vitest');\n",
        }
        for name, header in {**erased, **executed}.items():
            (root / name).write_text(
                header + "it.only('focused', () => {});\n", encoding="utf-8"
            )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        for name in erased:
            assert f"{name}:2:" in focused, (name, result.stdout)
        for name in executed:
            # A value import may still surface as a non-gating candidate, but it
            # must never reach the gating P0 section that drives the exit code.
            assert f"{name}:2:" not in focused, (name, result.stdout)
        assert result.report["counts"]["p0"] == len(erased), result.report
        assert not any(Path(item["file"]).name in executed
                       for item in result.report["findings"]
                       if item["disposition"] == "confirmed"), result.report


def assert_escaped_module_specifiers_resolve_to_their_evaluated_value() -> None:
    """A string literal is not its own source text.

    `'\\u0040playwright/test'` and `'@playwright/test'` are the same specifier,
    so escaping one must not change provenance in either direction: it cannot
    hide a real framework import (which would downgrade a gating P0 to triage),
    and it cannot hide a foreign runner (which would invent a gating P0 on a
    file no browser ever runs).
    """
    scanner_source = legacy_scanner().read_text(encoding="utf-8") + legacy_scanner().with_name(
        "scope-source.sh"
    ).read_text(encoding="utf-8")
    # One lexer across the scanner and its shared scope source, so the two provenance questions cannot disagree about the same
    # specifier the way a duplicated implementation did.
    assert scanner_source.count("lex_value = lex_value js_escape_text(s, i)") == 1, (
        "exactly one lexer may own JavaScript string-escape decoding"
    )
    playwright_check = scanner_source.split(
        "source_has_playwright_module_reference() {", 1
    )[1].split("\n}\n", 1)[0]
    assert "source_executable_code" in playwright_check, (
        "the Playwright module check must share source_executable_code's lexer"
    )
    assert "awk" not in playwright_check, (
        "the Playwright module check must not carry a second lexer"
    )

    focus_body = (
        "test.only('focused', async ({ page }) => {\n"
        "  await page.goto('/');\n"
        "});\n"
    )
    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-escaped-owned-") as temp:
        root = Path(temp)
        (root / "plain.spec.ts").write_text(
            "import { test } from '@playwright/test';\n" + focus_body,
            encoding="utf-8",
        )
        (root / "unicode-escaped.spec.ts").write_text(
            "import { test } from '\\u0040playwright/test';\n" + focus_body,
            encoding="utf-8",
        )
        (root / "hex-escaped.spec.ts").write_text(
            "import { test } from '\\x40playwright/test';\n" + focus_body,
            encoding="utf-8",
        )
        (root / "code-point-escaped.spec.ts").write_text(
            "import { test } from '\\u{40}playwright/test';\n" + focus_body,
            encoding="utf-8",
        )

        result = node_scan(root, {"E2E_SMELL_FAIL_ON": "none"})
        assert result.returncode == 0, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        for name in (
            "plain.spec.ts",
            "unicode-escaped.spec.ts",
            "hex-escaped.spec.ts",
            "code-point-escaped.spec.ts",
        ):
            assert f"{name}:2:" in focused, (name, result.stdout)
        assert not finding_locations(result.report, "#7", severity="P0", disposition="candidate")

    with tempfile.TemporaryDirectory(prefix="e2e-reviewer-escaped-foreign-") as temp:
        root = Path(temp)
        unit_body = "it.only('renders', () => {\n  expect(1).toBe(1);\n});\n"
        (root / "plain-unit.cy.tsx").write_text(
            "import { it, expect } from 'vitest';\n" + unit_body, encoding="utf-8"
        )
        (root / "escaped-unit.cy.tsx").write_text(
            "import { it, expect } from '\\u0076itest';\n" + unit_body,
            encoding="utf-8",
        )
        # Escaping the foreign specifier must not weaken a file that really is
        # a Cypress component spec either. `describe` stays a global here, so
        # the focused test is not attributable to the vitest import.
        (root / "escaped-cypress.cy.tsx").write_text(
            "import { it, expect } from '\\u0076itest';\n"
            "import cypress from 'cypress';\n"
            "describe.only('renders', () => {\n"
            "  expect(1).toBe(1);\n"
            "});\n",
            encoding="utf-8",
        )

        result = node_scan(root)
        assert result.returncode == 1, result.stdout
        focused = canonical_section(result.report, "[P0] #7 Focused test committed")
        assert "escaped-cypress.cy.tsx:3:" in focused, result.stdout
        assert "plain-unit.cy.tsx" not in all_finding_locations(result.report), result.stdout
        assert "escaped-unit.cy.tsx" not in all_finding_locations(result.report), result.stdout
        assert result.report["counts"]["total"] == result.report["counts"]["p0"] == 1
        assert result.report["files"] == 3  # Both foreign files are inventoried; neither is attributed to Cypress.


def run_checks_in_parallel(*checks: Callable[[], None]) -> None:
    """Run independent no-argument checks concurrently, reporting every failure.

    A thread pool rather than processes: the work is `subprocess.run` on scan.sh, which releases
    the GIL, and threads keep the checks importable plain functions. Failures are collected instead
    of short-circuiting so one broken check does not hide the rest — the sequential version stopped
    at the first assert and hid four real failures behind an earlier one.
    """
    # Each check spawns scan.sh, so a worker costs more than one core. Filling every
    # core oversubscribes, and the checks that build large trees then lose the CPU long
    # enough to trip their own deadlines. Use at most four workers by default;
    # E2E_SCANNER_WORKERS remains available for measured host-specific tuning.
    requested = os.environ.get("E2E_SCANNER_WORKERS", "").strip()
    cores = os.cpu_count() or 2
    # Half the cores, capped at four and always below the machine's core count:
    # on a 2-core runner, one worker is the only non-oversubscribed answer.
    ceiling = (
        int(requested)
        if requested.isdigit() and int(requested) > 0
        else max(1, min(4, cores - 1, cores // 2))
    )
    workers = min(len(checks), ceiling)
    failures: list[tuple[str, BaseException]] = []
    durations: dict[str, float] = {}
    duration_lock = threading.Lock()

    def run_timed(check: Callable[[], None]) -> None:
        started = time.monotonic()
        try:
            check()
        finally:
            with duration_lock:
                durations[check.__name__] = time.monotonic() - started

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(run_timed, check): check.__name__ for check in checks}
        for future in concurrent.futures.as_completed(futures):
            try:
                future.result()
            except BaseException as error:  # noqa: BLE001 - re-raised below with its name
                failures.append((futures[future], error))
    print(f"reviewer scanner workers: {workers}")
    print("reviewer scanner slowest checks:")
    for name, duration in sorted(
        durations.items(), key=lambda item: (-item[1], item[0])
    )[:10]:
        print(f"  {duration:7.2f}s  {name}")
    if failures:
        for name, error in sorted(failures):
            print(f"reviewer scanner: FAILED {name}: {error!r}", file=sys.stderr)
        raise AssertionError(
            f"{len(failures)} scanner check(s) failed: "
            + ", ".join(sorted(name for name, _ in failures))
        )


def assert_node_action_vocabulary() -> None:
    """Verify static dispatch vocabulary through the installed consumer."""
    actions = ('click dblclick tap fill clear type press pressSequentially check uncheck setChecked '
               'selectOption setInputFiles hover focus blur dragTo drop dispatchEvent '
               'scrollIntoViewIfNeeded selectText screenshot').split()
    page_actions = ('click dblclick tap fill type press check uncheck setChecked selectOption '
                    'setInputFiles hover focus dispatchEvent dragAndDrop').split()
    two_argument_page_actions = {'fill', 'type', 'press', 'setChecked', 'selectOption',
                                 'setInputFiles', 'dispatchEvent', 'dragAndDrop'}
    def page_call(method: str) -> str:
        second = ', true' if method == 'setChecked' else ", 'value'" if method in two_argument_page_actions else ''
        return f"await page.{method}('#x'{second});"
    with tempfile.TemporaryDirectory(prefix='e2e-node-action-vocabulary-') as temp:
        target = Path(temp) / 'vocabulary.spec.ts'
        source = ["import {test} from '@playwright/test';", "test('vocabulary',async({page})=>{"]
        source += [f"page.locator('#x').{method}();" for method in actions]
        source += [f"await page.locator('#x').{method}();" for method in actions]
        source += [page_call(method) for method in page_actions]
        target.write_text('\n'.join([*source, '});']) + '\n', encoding='utf-8')
        result = node_scan(target)
        assert result.returncode == 0, result.stdout
        assert all(item['severity'] == 'P1' and item['disposition'] == 'confirmed' for item in result.report['findings'])
        assert {item['line'] for item in result.report['findings'] if item['patternId'] == '#16'} == set(range(3,25))
        assert {item['line'] for item in result.report['findings'] if item['patternId'] == '#17'} == set(range(47,62))
        assert not any(25 <= item['line'] <= 46 for item in result.report['findings'])
        assert len(result.report['findings']) == 37


def assert_main_inline_contract() -> None:
# Replace main() body before run_checks_in_parallel; preserve the subsequent checks.
    exclusions_path = EVAL_FILES / 'documented-exclusions.spec.ts'
    exclusions = node_scan(exclusions_path, expected_diagnostics=source_diagnostics(exclusions_path, [
        ('analysis-unknown', 'stateReads', 'documented-exclusions.spec.ts', 942, 'flags'),
    ]))
    assert exclusions.returncode == 2
    # Line 15 only dismisses an optional banner (no assertion in the branch):
    # not a #5a candidate since the round-6 #5a contract change.
    assert {item['line'] for item in exclusions.report['findings'] if item['patternId'] == '#5a'} == {64}
    # Line 64 is the mechanically confirmed #5a shape (pattern-reference #5a):
    # an else-less isVisible gate holding the test's only assertion. Its
    # inline condition anchor is promoted with it; every other hit stays triage.
    assert sorted((item['line'], item.get('variant')) for item in exclusions.report['findings']
                  if item['disposition'] == 'confirmed') == [(64, 'conditional-assertion'), (64, 'inline-visibility-condition')]
    assert all(item['disposition'] == 'candidate' for item in exclusions.report['findings'] if item['patternId'] != '#5a')
    assert not any(item['patternId'] == '#16' or item['line'] == 33 for item in exclusions.report['findings'])
    # The custom flags.isEnabled call at line 24 is not a proven Locator read;
    # its original uncertainty remains diagnostic rather than an invented hit.
    assert exclusions.report['counts'] == dict(total=7, p0=2, p1p2=0, triage=5, p0Candidate=0, ast=7, confirmed=2)

    contexts_path = EVAL_FILES / 'missing-await-contexts.spec.ts'
    # returnDispatchedChange(page: Page) is a closed same-file helper called
    # only with the fixture Page, so its actions/pageReads provenance resolves.
    # The multi-line page.getByRole(...) at line 114 is a #10c candidate.
    contexts = node_scan(contexts_path, expected_diagnostics=source_diagnostics(contexts_path, [
        ('analysis-unknown', 'catchHandlers', 'missing-await-contexts.spec.ts', 5069, "Promise.allSettled([page.locator('#settled-preview').screenshot()])"),
    ]))
    assert contexts.returncode == 2
    def lines(pattern, disposition):
        return {item['line'] for item in contexts.report['findings']
                if item['patternId'] == pattern and item['severity'] == 'P1' and item['disposition'] == disposition}
    assert lines('#15', 'confirmed') == {24}
    direct_actions = lines('#16', 'confirmed')
    variable_actions = lines('#16', 'candidate')
    assert direct_actions == {25, 114, *range(117, 125), 167}
    assert variable_actions == {11, 32, 108, 127, *range(129, 137), 169, 194, 195}
    guarded = {16, 43, 47, 55, 61, 68, 73, 78, 84, 92, 99, 140, 141, 144,
               151, 153, 160, 161, 162, 163, 170, 171, 193, 197}
    assert not guarded & (direct_actions | variable_actions)
    assert not any(item['line'] in {151,153} for item in contexts.report['findings'])
    source = contexts_path.read_text(encoding='utf-8')
    # Canonical AST locations start at the receiver, with the original method
    # line still inside the finding's exact source span.
    for method_line, start_line in [(116, 114), (128, 127)]:
        item = next(item for item in contexts.report['findings'] if item['patternId'] == '#16' and item['line'] == start_line)
        assert source.count('\n', 0, item['start']) + 1 == start_line
        assert source.count('\n', 0, item['end']) + 1 == method_line
    assert lines('#17', 'confirmed') == set(range(175,190))
    # Line 46 only closes an optional dialog: not a #5a candidate (round-6 contract).
    # Line 150 drops a filtered Locator whose action is commented out: a #8a
    # review candidate (refinement chains count as discarded Locators).
    assert contexts.report['counts'] == dict(total=49, p0=0, p1p2=27, triage=22, p0Candidate=1, ast=49, confirmed=27)
    assert [(item['patternId'], item['line'], item['disposition']) for item in contexts.report['findings']
            if item['severity'] == 'P0'] == [('#8a', 150, 'candidate')]
    # 'Open details' is a multi-word literal name: still a #10c finding at
    # the receiver line, listed as a P2 multi-word-name review hint.
    assert any(item['patternId'] == '#10c' and item['line'] == 114 and item['severity'] == 'P2' and
               item.get('reviewHint', {}).get('rule') == 'multi-word-name' for item in contexts.report['findings'])
    assert_node_action_vocabulary()



def main() -> None:
    assert_source_diagnostic_positions_require_pinned_spans()
    assert_main_inline_contract()

    # Each check owns a temporary directory and shells out to scan.sh, so the wall clock here
    # is subprocess wait, not Python. Threads release the GIL across subprocess.run and need no
    # pickling, which keeps the checks ordinary functions. The suite was 630s of ci-local's
    # 1027s of Python stages; nothing else came close.
    run_checks_in_parallel(
        assert_awaited_locator_truthiness_from_real_shape,
        assert_awaited_value_reads_are_not_generic_locator_candidates,
        assert_same_line_helper_missing_await,
        assert_ast_scope,
        assert_eslint_registry_fallback_uses_reviewed_exact_pins,
        assert_eslint_download_path_delegates_every_npx_call,
        assert_eslint_download_path_is_supply_chain_pinned,
        assert_eslint_download_failure_falls_through_loudly,
        assert_foreign_cy_basename_requires_executable_cypress_provenance,
        assert_ast_grep_can_be_disabled_even_when_installed,
        assert_ast_grep_fixed_candidates_exclude_system_sg,
        assert_non_ascii_identifier_scans_under_utf8_locale,
        assert_report_file_writes_full_report_and_prints_digest,
        assert_ast_grep_fail_closed,
        assert_explicit_tool_binds_canonical_resolved_path,
        assert_default_versioned_tool_symlink_executes,
        assert_ast_grep_npx_fallback_is_sanitized,
        assert_ast_grep_download_path_delegates_every_npx_call,
        assert_ast_grep_pinned_npm_config_loads_under_real_npm,
        assert_ast_grep_launcher_failure_falls_through_loudly,
        assert_ast_awaited_value_read_is_triage_only,
        assert_ast_generic_getby_is_triage_only,
        assert_project_ast_grep_rejected,
        assert_project_ripgrep_rejected,
        assert_invalid_inherited_locale_preserves_evidence,
        assert_parent_project_ast_grep_rejected,
        assert_ast_grep_config_discovery_is_pinned,
        assert_module_extension_scope,
        assert_focused_serial_and_parallel_suites_are_reported,
        assert_regex_literal_quotes_do_not_open_strings,
        assert_justified_chain_covers_option_object_lines,
        assert_dangling_locator_ignores_multiline_chain_heads,
        assert_invalid_fail_on_is_rejected_before_scanning,
        assert_focused_test_lexical_filter,
        assert_expression_wrapped_expect_and_serial_configure,
        assert_playwright_test_aliases_cannot_bypass_focus_check,
        assert_playwright_namespace_bindings_and_current_matchers,
        assert_transitive_commonjs_destructured_aliases,
        assert_executable_wait_timeout_and_shadowed_test_boundaries,
        assert_e2e_suffix_is_non_gating_without_framework_provenance,
        assert_framework_markers_in_comments_and_strings_do_not_create_scope,
        assert_generic_page_callback_is_non_gating_without_framework_lineage,
        assert_function_expression_catch_boundaries,
        assert_multiline_auth_helper_literals,
        assert_form_literal_credential_filter,
        assert_cy_env_credentials_are_not_candidates,
        assert_uncalled_matchers_are_p0,
        assert_same_file_helpers_and_literal_loops_resolve,
        assert_generated_spec_shapes_resolve,
        assert_p0_candidates_skip_provably_safe_shapes,
        assert_outcome_context_hints_and_guards, assert_suite_hook_page_resolves,
        assert_suite_hook_destructured_page_is_type_only,
        assert_helper_objects_and_read_only_data_resolve,
        assert_field_scan_shapes_narrow_p0_candidates,
        assert_settle_and_sentinel_shapes_narrow_p0_candidates,
        assert_conditional_paths_need_one_sided_assertions,
        assert_round7_shapes_resolve_and_narrow,
        assert_invariant_predicates_are_confirmed_p0,
        assert_ignored_isvisible_timeout_is_confirmed_p1,
        assert_playwright_rules_skip_cypress_only_files_but_allow_mixed_files,
        assert_initialized_module_state_only,
        assert_positional_selector_is_always_triage,
        assert_expect_aliases_and_page_receiver_provenance,
        assert_semicolonless_page_url_and_retry_boundaries,
        assert_whitespace_comments_and_shadowed_page_boundaries,
        assert_multiline_tsx_and_aliased_expect,
        assert_playwright_text_does_not_create_e2e_scope,
        assert_justified_lexical_filter,
        assert_justified_p0_remains_candidate_gating,
        assert_positive_to_be_attached_arguments_and_negation,
        assert_ripgrep_fail_closed,
        assert_unreadable_fixture_module_fails_closed,
        assert_filename_transport_boundaries,
        assert_private_temp_storage_ignores_ambient_tmpdir,
        assert_python3_prerequisite_binding,
        assert_multiline_locator_assertions,
        assert_scanner_statement_boundaries,
        assert_locator_identifier_requires_provenance,
        assert_pom_member_truthiness_is_triage_only,
        assert_arbitrary_conditional_assertions_are_triage,
        assert_awaited_locator_value_reads_are_triage_only,
        assert_static_accessible_name_is_triage_only,
        assert_semantic_triage_boundaries,
        assert_pom_scope,
        assert_multiline_boolean_consumers,
        assert_discarded_locator_with_real_assertion_is_triage_only,
        assert_pom_catch_scope,
        assert_catch_parameter_and_cleanup_boundaries,
        assert_try_catch_rethrow_and_jsx_boundaries,
        assert_try_catch_named_error_identity_boundaries,
        assert_empty_catch_best_effort_and_lifecycle_exemptions,
        assert_empty_catch_syntax_requires_semantic_confirmation,
        assert_empty_catch_assertions_and_actions_remain_candidates,
        assert_empty_catch_value_conversions_and_aliases_remain_candidates,
        assert_empty_catch_attached_assertions_remain_candidates,
        assert_focused_rule_survives_bounded_limit_on_large_trees,
        assert_promise_and_control_flow_triage,
        assert_swallowed_assertion_triage,
        assert_nested_nonregular_entries_fail_closed,
        assert_current_tree_inventory_cannot_be_bypassed,
        assert_preflight_symlink_abort_remediation_is_actionable,
        assert_tree_preflight_diagnostics_are_bounded,
        assert_excluded_trees_are_pruned_before_preflight,
        assert_candidate_type_race_fails_closed,
        assert_candidate_regular_file_identity_race_fails_closed,
        assert_late_candidate_addition_fails_closed,
        assert_parent_component_symlink_swap_fails_closed,
        assert_explicit_symlink_roots_rejected,
        assert_option_like_root_rejected,
        assert_multiple_scan_roots_fail_closed,
        assert_project_path_utility_hijack_rejected_before_execution,
        assert_nested_generic_import_resolution,
        assert_v10_semantic_boundaries,
        assert_v11_final_boundaries,
        assert_v12_final_boundaries,
        assert_v14_product_boundaries,
        assert_cypress_role_name_matching_boundaries,
        assert_v15_blind_audit_boundaries,
        assert_binding_specific_playwright_expect_lineage,
        assert_binding_specific_focused_test_lineage,
        assert_foreign_focused_binding_is_not_attributed_to_playwright,
        assert_semicolonless_barrel_binding_lineage,
        assert_scanner_workload_ceiling_fails_closed,
        assert_ignore_files_cannot_hide_p0,
        assert_public_tree_uses_framework_scope_instead_of_path_exclusion,
        assert_public_asset_symlink_is_benign_but_source_entries_fail_closed,
        assert_cdpath_cannot_redirect_relative_root,
        assert_ast_tier_honors_hard_exclusions_without_excluding_public_tests,
        assert_fixture_path_exclusions_are_self_repo_only,
        assert_symlinked_invocation_matches_real_path,
        assert_self_repo_scan_is_decided_by_the_scanned_project,
        assert_inherited_path_and_output_are_untrusted,
        assert_v16_unresolved_scope_boundaries,
        assert_v25_scanner_security_boundaries,
        assert_multiline_cypress_chain_proves_provenance,
        assert_type_only_foreign_imports_do_not_leave_e2e_scope,
        assert_escaped_module_specifiers_resolve_to_their_evaluated_value,
    )
    # Measured last and alone so the child-CPU delta belongs only to this scan.
    assert_scanner_budget_excludes_scheduler_wait()
    assert_representative_suite_completes_within_budget()

    print(
        "reviewer scanner: pass "
        "(current canonical semantic and safety contracts; "
        "explicit frozen legacy mechanism checks; unchanged original fixtures)"
    )


if __name__ == "__main__":
    if sys.argv[1:] == ["--preflight-only"]:
        assert_nested_nonregular_entries_fail_closed()
        assert_preflight_symlink_abort_remediation_is_actionable()
        assert_tree_preflight_diagnostics_are_bounded()
        assert_excluded_trees_are_pruned_before_preflight()
        assert_candidate_type_race_fails_closed()
        assert_candidate_regular_file_identity_race_fails_closed()
        assert_late_candidate_addition_fails_closed()
        assert_parent_component_symlink_swap_fails_closed()
        assert_explicit_symlink_roots_rejected()
        assert_invalid_inherited_locale_preserves_evidence()
        print("reviewer scanner preflight: pass")
    elif sys.argv[1:] == ["--performance-only"]:
        assert_representative_suite_completes_within_budget()
        print("reviewer scanner performance: pass")
    elif sys.argv[1:]:
        raise SystemExit(
            "usage: test-reviewer-scanner.py "
            "[--preflight-only|--performance-only]"
        )
    else:
        main()
