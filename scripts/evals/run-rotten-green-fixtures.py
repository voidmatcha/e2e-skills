#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Validate the rotten-green matcher on real Playwright runs.

For every case in scripts/evals/rotten-green/cases.py this materializes a tiny
Playwright project in a fresh temporary directory, runs the bundled scanner on
it, runs Playwright once with scripts/rotten-green/playwright-reporter.mjs and
NODE_V8_COVERAGE, then runs scripts/rotten-green/match.mjs twice (with and
without V8 evidence) and compares the result with the labeled expectation.
A final "suite" run puts every case into one project. V8 counts remain run-level
evidence; classifications require attributable per-test evidence.

  npm ci --prefix <deps>        # same pinned package.json as scripts/evals/fixtures
  python3 scripts/evals/run-rotten-green-fixtures.py --dependency-root <deps> \
      [--browsers-path <PLAYWRIGHT_BROWSERS_PATH>] [--flip] [--output report.json] \
      [--artifacts <new external directory>]

--flip also runs scripts/rotten-green/flip.mjs per isolated case (original run, then one run
with the flagged assertions inverted) and scores it against liveness ground truth.
  python3 scripts/evals/run-rotten-green-fixtures.py --validate-only

Runs use one worker under `nice`; nothing is downloaded.
--artifacts keeps the fixture projects, raw reporter/V8 files and command logs,
including unsuccessful attempts. Existing destinations are refused.
"""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[2]
SCANNER = ROOT / "skills/e2e-reviewer/scripts/scan.sh"
REPORTER = ROOT / "scripts/rotten-green/playwright-reporter.mjs"
MATCHER = ROOT / "scripts/rotten-green/match.mjs"
FLIPPER = ROOT / "scripts/rotten-green/flip.mjs"
APP = ROOT / "scripts/evals/fixtures/playwright/app/index.html"
SERVER = ROOT / "scripts/evals/fixtures/server.mjs"
CASES_PATH = ROOT / "scripts/evals/rotten-green/cases.py"
CLASSES = {
    "never-executed-in-passing-run",
    "executed-failed-in-passing-run",
    "executed",
    "not-covered",
    "not-applicable",
}
FLIP_CLASSES = {"flipped-still-passes", "flipped-fails-as-expected", "flip-error", "flip-excluded", "not-reached"}
ENV_ALLOWLIST = ("PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE")


def load_cases() -> list[dict]:
    spec = importlib.util.spec_from_file_location("rotten_green_cases", CASES_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {CASES_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.CASES


def validate(cases: list[dict]) -> list[str]:
    errors = []
    seen = set()
    for case in cases:
        cid = case.get("id")
        if not cid or cid in seen:
            errors.append(f"duplicate or missing id: {cid}")
        seen.add(cid)
        if case.get("kind") not in {"tp", "fp", "nc", "edge"}:
            errors.append(f"{cid}: bad kind")
        files = case.get("files") or {}
        if not any(name.startswith("tests/") and name.endswith((".spec.mjs", ".spec.ts")) for name in files):
            errors.append(f"{cid}: no spec file")
        for item in case.get("expect") or []:
            text = files.get(item.get("file"), "")
            if text.count(item.get("at", "\0")) != 1:
                errors.append(f"{cid}: 'at' must occur exactly once in {item.get('file')}")
            if "flip" in item and item["flip"] not in FLIP_CLASSES:
                errors.append(f"{cid}: unknown flip {item['flip']}")
            for key in ("classification", "without_v8"):
                if key in item and item[key] not in CLASSES:
                    errors.append(f"{cid}: unknown {key} {item[key]}")
        if not case.get("expect"):
            errors.append(f"{cid}: no expectations")
    kinds = [case["kind"] for case in cases]
    if kinds.count("tp") < 10 or kinds.count("fp") < 10:
        errors.append("need at least 10 tp and 10 fp cases")
    return errors


def line_of(text: str, needle: str) -> int:
    return text[: text.index(needle)].count("\n") + 1


def environment(extra: dict[str, str]) -> dict[str, str]:
    env = {name: os.environ[name] for name in ENV_ALLOWLIST if name in os.environ}
    env.update(extra)
    return env


def run_logged(command: list[str], logs: Path, name: str, timeout: int, **kwargs):
    receipt = {"command": command, "cwd": str(kwargs.get("cwd", Path.cwd())), "completed": False}
    (logs / f"{name}.receipt.json").write_text(json.dumps(receipt) + "\n")
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=timeout, **kwargs)
    except subprocess.TimeoutExpired as error:
        for stream in ("stdout", "stderr"):
            data = getattr(error, stream) or ""
            (logs / f"{name}.{stream}").write_text(data.decode(errors="replace") if isinstance(data, bytes) else data)
        (logs / f"{name}.receipt.json").write_text(json.dumps({**receipt, "timedOut": True}) + "\n")
        raise
    for stream in ("stdout", "stderr"):
        (logs / f"{name}.{stream}").write_text(getattr(result, stream))
    (logs / f"{name}.receipt.json").write_text(json.dumps({**receipt, "completed": True, "exit": result.returncode}) + "\n")
    return result


@contextmanager
def workspace(artifacts: Path | None):
    if artifacts is None:
        with tempfile.TemporaryDirectory(prefix="rotten-green-") as temporary:
            yield Path(temporary)
    else:
        target = artifacts.resolve()
        if target == ROOT or ROOT in target.parents:
            raise ValueError("--artifacts must be outside the source checkout")
        if artifacts.is_symlink():
            raise ValueError("--artifacts must be a new directory, not a symlink")
        target.mkdir(mode=0o700)  # fail if present; preserve prior evidence
        yield target


def start_server(node: str, root: Path) -> tuple[subprocess.Popen, str]:
    process = subprocess.Popen(
        [node, str(SERVER), "--root", str(root), "--port", "0"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        env=environment({}), start_new_session=True,
    )
    assert process.stdout is not None
    port = json.loads(process.stdout.readline())["port"]
    return process, f"http://127.0.0.1:{port}"


def write_project(directory: Path, cases: list[dict], dependency_root: Path, prefix_dirs: bool) -> None:
    projects = sorted({name for case in cases for name in case.get("projects", [])})
    (directory / "app").mkdir(parents=True)
    shutil.copyfile(APP, directory / "app/index.html")
    (directory / "node_modules").symlink_to(dependency_root / "node_modules", target_is_directory=True)
    for case in cases:
        base = directory / case["id"] if prefix_dirs else directory
        for relative, text in case["files"].items():
            target = base / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text, encoding="utf-8")
    (directory / "playwright.config.mjs").write_text(
        'import { defineConfig } from "@playwright/test";\n'
        "export default defineConfig({\n"
        f'  testDir: ".", testMatch: "**/tests/*.spec.{{mjs,ts}}", workers: 1, retries: 0,\n'
        f'  reporter: [["line"], [{json.dumps(str(REPORTER))}, {{ outputFile: "rotten-green-steps.json" }}]],\n'
        '  use: { baseURL: process.env.FIXTURE_BASE_URL, browserName: "chromium", headless: true },\n'
        + (f"  projects: {json.dumps([{'name': name} for name in projects])},\n" if projects else "")
        + "});\n",
        encoding="utf-8",
    )


def tree_digest(directory: Path) -> str:
    digest = hashlib.sha256()
    for path in sorted(directory.rglob("*")):
        relative = path.relative_to(directory)
        if relative.parts[0] in {"node_modules", "v8", "test-results", "playwright-report", ".run-evidence"} or not path.is_file():
            continue
        if relative.name in {"scan.json", "rotten-green-steps.json"}:
            continue
        digest.update(relative.as_posix().encode() + b"\0" + path.read_bytes() + b"\0")
    return digest.hexdigest()


def run_case_project(directory: Path, cases: list[dict], node: str, browsers: str | None,
                     timeout: int, with_flip: bool = False, evidence_dir: Path | None = None) -> dict:
    logs = directory / ".run-evidence"
    logs.mkdir()
    scan = run_logged(["/bin/bash", "-p", str(SCANNER), str(directory), "--format", "json"], logs, "scan", timeout)
    (directory / "scan.json").write_text(scan.stdout, encoding="utf-8")
    server, base_url = start_server(node, directory / "app")
    reports = {}
    try:
        extra = {"FIXTURE_BASE_URL": base_url}
        if browsers:
            extra["PLAYWRIGHT_BROWSERS_PATH"] = browsers
        for case in cases:
            extra.update(case.get("env", {}))
        started = time.monotonic()
        run = run_logged(
            ["nice", "-n", "10", str(directory / "node_modules/.bin/playwright"), "test"],
            logs, "playwright", timeout, cwd=directory,
            env=environment({**extra, "NODE_V8_COVERAGE": str(directory / "v8")}),
        )
        elapsed = round(time.monotonic() - started, 2)
        for label, args in (("with_v8", ["--v8-coverage", str(directory / "v8")]), ("without_v8", [])):
            matched = run_logged(
                [node, str(MATCHER), "--scan", str(directory / "scan.json"),
                 "--steps", str(directory / "rotten-green-steps.json"), *args],
                logs, f"match-{label}", timeout,
            )
            if matched.returncode != 0:
                raise RuntimeError(f"matcher failed: {matched.stderr.strip()}")
            (logs / f"match-{label}.json").write_text(matched.stdout, encoding="utf-8")
            reports[label] = json.loads(matched.stdout)
        if with_flip:
            before = tree_digest(directory)
            started = time.monotonic()
            evidence = [] if any(case.get("flip_no_steps") for case in cases) else [
                "--steps", str(directory / "rotten-green-steps.json"), "--v8-coverage", str(directory / "v8")]
            flipped = run_logged(
                ["nice", "-n", "10", node, str(FLIPPER), "--scan", str(directory / "scan.json"), *evidence,
                 "--cwd", str(directory), "--timeout", str(timeout),
                 *(["--evidence-dir", str(evidence_dir)] if evidence_dir else [])],
                logs, "flip", timeout * 20, env=environment(extra),
            )
            flip_seconds = round(time.monotonic() - started, 2)
            restored = tree_digest(directory) == before
            if flipped.returncode != 0:
                raise RuntimeError(f"flip failed: {flipped.stderr.strip()}")
            reports["flip"] = json.loads(flipped.stdout)
            reports["flip"]["wall_seconds"] = flip_seconds
            reports["flip"]["tree_restored"] = restored
    finally:
        server.terminate()
        server.wait(timeout=10)
    return {"scan_exit": scan.returncode, "playwright_exit": run.returncode,
            "playwright_tail": run.stdout.strip().splitlines()[-1:], "seconds": elapsed, **reports}


def judge(case: dict, base: Path, scan_path: Path, outcome: dict) -> list[dict]:
    rows = []
    scan = json.loads(scan_path.read_text(encoding="utf-8"))
    for item in case["expect"]:
        target = (base / item["file"]).resolve()
        line = line_of(case["files"][item["file"]], item["at"])
        at_target = [f for f in scan.get("findings", []) if f["patternId"] == item["patternId"]
                     and Path(f["file"]).resolve() == target and f["line"] == line]
        flagged = [f for f in at_target if f["severity"] == "P0"]
        row = {"case": case["id"], "kind": case["kind"], "patternId": item["patternId"],
               "file": item["file"], "line": line, "scanner_flagged": bool(flagged),
               "scanner_at_target": [{key: f[key] for key in ("severity", "disposition", "reviewHint") if key in f}
                                     for f in at_target]}
        for label in ("with_v8", "without_v8"):
            expected = item["classification"] if label == "with_v8" else item.get("without_v8", item["classification"])
            got = [c for c in outcome[label]["candidates"] if c["patternId"] == item["patternId"]
                   and Path(c["file"]).resolve() == target and c["line"] == line]
            actual = got[0]["classification"] if got else None
            row[label] = {"expected": expected, "actual": actual, "ok": actual == expected,
                          "reason": got[0]["reason"] if got else "no matcher candidate selected by the exact-location P0 filter"}
        if "flip" in outcome:
            got = [c for c in outcome["flip"]["candidates"] if c["patternId"] == item["patternId"]
                   and Path(c["file"]).resolve() == target and c["line"] == line]
            actual = got[0]["flip"] if got else None
            expected = expected_flip(case, item)
            tests_ok = True
            if got and "still_passing" in item:
                short = lambda names: sorted(name.split(" > ")[-1] for name in names)
                tests_ok = (short(got[0].get("stillPassingTests", [])) == sorted(item["still_passing"]) and
                            short(got[0].get("liveTests", [])) == sorted(item["live"]))
            if got and "gate" in item:
                tests_ok = tests_ok and got[0].get("gateFlip", {}).get("verdict") == item["gate"]
            row["flip"] = {"expected": expected, "actual": actual, "ok": actual == expected and tests_ok,
                           "gate": got[0].get("gateFlip", {}).get("verdict") if got else None,
                           "still_passing": got[0].get("stillPassingTests") if got else None,
                           "live": got[0].get("liveTests") if got else None,
                           "label_view": FLIP_LABEL_VIEW[case["kind"]],
                           "agrees_with_label": actual == FLIP_LABEL_VIEW[case["kind"]],
                           "reason": got[0]["reason"] if got else None,
                           "selection": got[0].get("selection") if got else None,
                           "runs": (2 if got and "flippedRun" in got[0] else 1 if got and "originalRun" in got[0] else 0)}
        rows.append(row)
    return rows


# Flip ground truth is LIVENESS (can this assertion fail the test in this run?):
#   tp           not live -> flipped-still-passes
#   fp #5a       live     -> flipped-fails-as-expected
#   fp #3        not live -> flipped-still-passes: a passing assertion inside try/empty-catch or
#                .catch(() => {}) still cannot fail the test; the swallow is the defect
#   nc           inconclusive -> flip-error (not-reached when no selected test reaches the code)
#   an explicit item["flip"] overrides (fp15: a swallowed read that succeeded feeds a live assertion)
# FLIP_LABEL_VIEW is the naive TP/FP reading (fp = "assertion runs" = live), reported separately.
FLIP_LABEL_VIEW = {"tp": "flipped-still-passes", "fp": "flipped-fails-as-expected", "nc": "flip-error", "edge": None}


def expected_flip(case: dict, item: dict) -> str:
    if "flip" in item:
        return item["flip"]
    if case["kind"] == "fp" and item["patternId"] == "#3":
        return "flipped-still-passes"
    return item.get("flip", FLIP_LABEL_VIEW[case["kind"]])


def summarize_flip(rows: list[dict]) -> dict:
    edges = [row for row in rows if row["scanner_flagged"] and "flip" in row and row["kind"] == "edge"]
    flagged = [row for row in rows if row["scanner_flagged"] and "flip" in row and row["kind"] != "edge"]
    rotten = {"never-executed-in-passing-run", "executed-failed-in-passing-run"}
    def agrees(row: dict) -> bool:
        rg, flip = row["with_v8"]["actual"], row["flip"]["actual"]
        return ((rg in rotten and flip == "flipped-still-passes") or
                (rg == "executed" and flip == "flipped-fails-as-expected") or
                (rg == "not-covered" and flip in {"flip-error", "not-reached"}))
    return {
        "liveness_ground_truth": f"{sum(row['flip']['ok'] for row in flagged)}/{len(flagged)}",
        "naive_tp_fp_labels": f"{sum(row['flip']['agrees_with_label'] for row in flagged)}/{len(flagged)}",
        "agrees_with_rotten_green_v8": f"{sum(agrees(row) for row in flagged)}/{len(flagged)}",
        "disagreements_with_rotten_green": [f"{row['case']}: rg={row['with_v8']['actual']} flip={row['flip']['actual']}"
                                            for row in flagged if not agrees(row)],
        "mismatches_vs_ground_truth": [f"{row['case']}: expected {row['flip']['expected']} got {row['flip']['actual']} ({row['flip']['reason']})"
                                       for row in flagged if not row["flip"]["ok"]],
        "extra_playwright_runs": sum(row["flip"]["runs"] for row in flagged),
        "edge_probes": [f"{row['case']}: expected {row['flip']['expected']} got {row['flip']['actual']} ({row['flip']['reason']})"
                        for row in edges],
    }


def summarize(rows: list[dict], label: str) -> dict:
    proven = {"never-executed-in-passing-run", "executed-failed-in-passing-run"}
    flagged = [row for row in rows if row["scanner_flagged"] and row["kind"] != "edge"]
    tp = [row for row in flagged if row["kind"] == "tp"]
    fp = [row for row in flagged if row["kind"] == "fp"]
    nc = [row for row in flagged if row["kind"] == "nc"]
    return {
        "exact_match": f"{sum(row[label]['ok'] for row in flagged)}/{len(flagged)}",
        "tp_proven_silent_pass": f"{sum(row[label]['actual'] in proven for row in tp)}/{len(tp)}",
        "fp_guard_false_proofs": f"{sum(row[label]['actual'] in proven for row in fp)}/{len(fp)}",
        "fp_guard_executed": f"{sum(row[label]['actual'] == 'executed' for row in fp)}/{len(fp)}",
        "nc_false_proofs": f"{sum(row[label]['actual'] in proven for row in nc)}/{len(nc)}",
        # This filter also excludes intentional P2 hints and literal-data guards.
        # Absence from its input is not evidence of a scanner recall defect.
        "scanner_selection": "exact-location P0 findings",
        "scanner_not_selected": [row["case"] for row in rows if not row["scanner_flagged"]],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dependency-root", type=Path)
    parser.add_argument("--browsers-path")
    parser.add_argument("--node", default=shutil.which("node") or "node")
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--only", action="append", default=[])
    parser.add_argument("--no-suite", action="store_true")
    parser.add_argument("--flip", action="store_true", help="also run scripts/rotten-green/flip.mjs per case")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--artifacts", type=Path, help="retain raw evidence in a new directory outside the checkout")
    parser.add_argument("--validate-only", action="store_true")
    args = parser.parse_args()

    cases = load_cases()
    errors = validate(cases)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    if args.validate_only:
        print(f"rotten-green fixtures: {len(cases)} cases valid")
        return 0
    unknown = sorted(set(args.only) - {case["id"] for case in cases})
    if unknown:
        parser.error(f"unknown --only case(s): {', '.join(unknown)}")
    if not args.dependency_root or not (args.dependency_root / "node_modules/.bin/playwright").exists():
        print("--dependency-root must contain node_modules/.bin/playwright", file=sys.stderr)
        return 2
    selected = [case for case in cases if not args.only or case["id"] in args.only]
    dependency_root = args.dependency_root.resolve()

    isolated_rows, runs = [], {}
    with workspace(args.artifacts) as temp:
        for case in selected:
            directory = temp / case["id"]
            write_project(directory, [case], dependency_root, prefix_dirs=False)
            outcome = run_case_project(directory, [case], args.node, args.browsers_path, args.timeout, args.flip,
                                       temp / f"flip-{case['id']}" if args.artifacts and args.flip else None)
            runs[case["id"]] = {key: outcome[key] for key in ("scan_exit", "playwright_exit", "playwright_tail", "seconds")}
            if "flip" in outcome:
                runs[case["id"]]["flip"] = {key: outcome["flip"][key] for key in ("cost", "counts", "wall_seconds", "tree_restored")}
                runs[case["id"]]["flip_candidates"] = outcome["flip"]["candidates"]
            rows = judge(case, directory, directory / "scan.json", outcome)
            isolated_rows.extend(rows)
            for row in rows:
                print(f"{case['id']}: flagged={row['scanner_flagged']} v8={row['with_v8']['actual']} "
                      f"no-v8={row['without_v8']['actual']} "
                      f"{('flip=' + str(row['flip']['actual']) + ' ') if 'flip' in row else ''}"
                      f"{'OK' if row['with_v8']['ok'] and row['without_v8']['ok'] and row.get('flip', {'ok': True})['ok'] else 'MISMATCH'}", flush=True)
        suite = None
        if not args.no_suite:
            suite_cases = [case for case in selected if not case.get("env")]
            directory = temp / "suite"
            write_project(directory, suite_cases, dependency_root, prefix_dirs=True)
            outcome = run_case_project(directory, suite_cases, args.node, args.browsers_path, args.timeout * 3)
            suite_rows = []
            for case in suite_cases:
                suite_rows.extend(judge(case, directory / case["id"], directory / "scan.json", outcome))
            # Expected values in a mixed run: the failing case disables run-level V8 evidence,
            # so V8-only proofs fall back to their reporter-only expectation.
            for case, row in ((c, r) for c in suite_cases for r in suite_rows if r["case"] == c["id"]):
                item = next(i for i in case["expect"] if i["file"] == row["file"] and i["patternId"] == row["patternId"])
                expected = item.get("without_v8", item["classification"])
                row["with_v8"].update(expected=expected, ok=row["with_v8"]["actual"] == expected,
                                      note="suite run has a failing test; V8 evidence is run-level")
            suite = {"run": {key: outcome[key] for key in ("scan_exit", "playwright_exit", "playwright_tail", "seconds")},
                     "rows": suite_rows, "summary": summarize(suite_rows, "without_v8"),
                     "with_v8_summary": summarize(suite_rows, "with_v8")}

    report = {
        "schema": "e2e-skills-rotten-green-fixture-report-v1",
        "cases": len(selected),
        **({"artifacts": str(args.artifacts.resolve())} if args.artifacts else {}),
        "isolated": {"runs": runs, "rows": isolated_rows,
                     "summary_with_v8": summarize(isolated_rows, "with_v8"),
                     "summary_without_v8": summarize(isolated_rows, "without_v8"),
                     "flip_summary": summarize_flip(isolated_rows) if args.flip else None,
                     "flip_cost": {"runs": sum(r.get("flip", {}).get("cost", {}).get("runs", 0) for r in runs.values()),
                                   "playwright_seconds": round(sum(r.get("flip", {}).get("cost", {}).get("seconds", 0) for r in runs.values()), 1),
                                   "wall_seconds": round(sum(r.get("flip", {}).get("wall_seconds", 0) for r in runs.values()), 1),
                                   "all_trees_restored": all(r.get("flip", {}).get("tree_restored", True) for r in runs.values())}
                     if args.flip else None},
        "suite": suite,
    }
    body = json.dumps(report, indent=1) + "\n"
    if args.output:
        args.output.write_text(body, encoding="utf-8")
    print(json.dumps({"isolated_with_v8": report["isolated"]["summary_with_v8"],
                      "isolated_without_v8": report["isolated"]["summary_without_v8"],
                      "flip": report["isolated"]["flip_summary"], "flip_cost": report["isolated"]["flip_cost"],
                      "suite": suite and {"reporter_only": suite["summary"], "with_v8": suite["with_v8_summary"]}},
                     indent=1))
    ok = all(row["with_v8"]["ok"] and row["without_v8"]["ok"] and row.get("flip", {"ok": True})["ok"]
             for row in isolated_rows if row["scanner_flagged"])
    ok = ok and (not args.flip or report["isolated"]["flip_cost"]["all_trees_restored"])
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
