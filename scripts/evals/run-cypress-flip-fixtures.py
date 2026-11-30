#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Validate the Cypress assertion flip on real Cypress runs.

For every case in scripts/evals/rotten-green/cypress_cases.py this materializes
a tiny Cypress project in a fresh temporary directory, takes the candidate from
the bundled scanner (cases with `pattern`) or passes its line as --target, runs
scripts/rotten-green/cypress-flip.mjs against the shared counter app and
compares the verdict with the labeled expectation. After every case it checks
that each project file is byte-identical to what was written and that the flip
left no journal, lock or temporary support file behind.

  npm ci --prefix <deps>        # same pinned package.json as scripts/evals/fixtures
  npx --prefix <deps> cypress install   # the Cypress binary (about 600 MB) is NOT downloaded here
  python3 scripts/evals/run-cypress-flip-fixtures.py --dependency-root <deps> \
      [--cypress-cache <CYPRESS_CACHE_FOLDER>] [--only id[,id]] [--output report.json]
  python3 scripts/evals/run-cypress-flip-fixtures.py --validate-only

Runs are sequential under `nice` and wait while the 1-minute load average is
above --max-load (default 12).
"""

from __future__ import annotations

import argparse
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
FLIPPER = ROOT / "scripts/rotten-green/cypress-flip.mjs"
APP = ROOT / "scripts/evals/fixtures/cypress/app"
SERVER = ROOT / "scripts/evals/fixtures/server.mjs"
CASES_PATH = ROOT / "scripts/evals/rotten-green/cypress_cases.py"
VERDICTS = {
    "flipped-still-passes", "flipped-fails-as-expected", "flip-error", "flip-excluded", "not-reached",
    "handler-masks-failure", "handler-inert", "handler-error",
    "only-hides-tests", "only-hides-nothing", "only-error",
}
GATES = {"gate-skippable", "gate-required", "gate-error", "gate-unsupported", "not-applicable"}
# What a tp / guard verdict means: is a false green exposed?
EXPOSED = {"flipped-still-passes", "handler-masks-failure", "only-hides-tests"}
ENV_ALLOWLIST = ("PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE")


def load_module():
    spec = importlib.util.spec_from_file_location("cypress_flip_cases", CASES_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {CASES_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def candidate_file(case: dict) -> str:
    return case.get("candidate_file", "cypress/e2e/case.cy.js")


def candidate_line(case: dict) -> int:
    text = case["files"][candidate_file(case)]
    lines = [index for index, line in enumerate(text.split("\n"), 1) if case["at"] in line]
    if len(lines) != 1:
        raise ValueError(f"{case['id']}: `at` must match exactly one line, matched {len(lines)}")
    return lines[0]


def validate(cases: list[dict]) -> list[str]:
    errors = []
    seen = set()
    for case in cases:
        cid = case.get("id")
        if not cid or cid in seen:
            errors.append(f"duplicate or missing id: {cid}")
        seen.add(cid)
        if case.get("kind") not in {"tp", "guard", "edge"}:
            errors.append(f"{cid}: bad kind")
        files = case.get("files") or {}
        if not any(name.endswith(".cy.js") for name in files):
            errors.append(f"{cid}: no spec file")
        if candidate_file(case) not in files:
            errors.append(f"{cid}: candidate file is not one of the case files")
            continue
        try:
            candidate_line(case)
        except ValueError as error:
            errors.append(str(error))
        expect = case.get("expect") or {}
        if expect.get("flip") not in VERDICTS:
            errors.append(f"{cid}: bad expect.flip")
        if "gate" in expect and expect["gate"] not in GATES:
            errors.append(f"{cid}: bad expect.gate")
        if case.get("support") and case["support"] not in files:
            errors.append(f"{cid}: support file is not one of the case files")
        for name in case.get("specs", []):
            if name not in files:
                errors.append(f"{cid}: --spec {name} is not one of the case files")
        gate_exposes = expect.get("gate") == "gate-skippable"
        exposed = bool(expect["flip"] in EXPOSED or gate_exposes or expect.get("static_vacuity")) if expect.get("flip") in VERDICTS else None
        if case.get("kind") == "tp" and exposed is False:
            errors.append(f"{cid}: a tp case must expect an exposing verdict")
        if case.get("kind") == "guard" and exposed:
            errors.append(f"{cid}: a guard case must not expect an exposing verdict")
    kinds = {case.get("kind") for case in cases}
    if not {"tp", "guard"} <= kinds:
        errors.append("cases need both tp and guard kinds")
    return errors


def wait_for_load(limit: float) -> None:
    while os.getloadavg()[0] > limit:
        time.sleep(15)


def digest(root: Path) -> dict[str, str]:
    result = {}
    for path in sorted(root.rglob("*")):
        if path.is_file() and not path.is_symlink() and "node_modules" not in path.parts:
            result[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def check_row(case: dict, row: dict) -> list[str]:
    expect = case["expect"]
    problems = []
    if row.get("flip") != expect["flip"]:
        problems.append(f"flip {row.get('flip')} != {expect['flip']} ({row.get('reason')})")
    if "gate" in expect and (row.get("gateFlip") or {}).get("verdict") != expect["gate"]:
        problems.append(f"gate {(row.get('gateFlip') or {}).get('verdict')} != {expect['gate']}")
    if "gate_forced" in expect and (row.get("gateFlip") or {}).get("forced") != expect["gate_forced"]:
        problems.append(f"gate forced {(row.get('gateFlip') or {}).get('forced')} != {expect['gate_forced']}")
    if "judged" in expect and sorted(entry["test"] for entry in row.get("perTest") or []) != sorted(expect["judged"]):
        problems.append(f"judged tests {[entry['test'] for entry in row.get('perTest') or []]} != {expect['judged']}")
    if "mixed" in expect and bool(row.get("mixed")) != expect["mixed"]:
        problems.append(f"mixed {row.get('mixed')!r}")
    if "still_passing" in expect and sorted(row.get("stillPassingTests") or []) != sorted(expect["still_passing"]):
        problems.append(f"still-passing tests {row.get('stillPassingTests')} != {expect['still_passing']}")
    if "masked" in expect and len(row.get("maskedTests") or []) != expect["masked"]:
        problems.append(f"masked tests {len(row.get('maskedTests') or [])} != {expect['masked']}")
    if "swallowed_uncaught" in expect:
        seen = len((row.get("originalRun") or {}).get("swallowedUncaughtExceptions") or [])
        if seen != expect["swallowed_uncaught"]:
            problems.append(f"tests with a swallowed uncaught exception {seen} != {expect['swallowed_uncaught']}")
    if "hidden" in expect:
        hidden = sorted(test["title"] for test in row.get("hiddenTests") or [])
        if hidden != sorted(expect["hidden"]):
            problems.append(f"hidden tests {hidden} != {sorted(expect['hidden'])}")
        failed = sorted(test["title"] for test in row.get("hiddenTests") or [] if test["state"] == "failed")
        if failed != sorted(expect.get("hidden_failed", [])):
            problems.append(f"hidden failing tests {failed} != {sorted(expect.get('hidden_failed', []))}")
        static = sorted(test["title"] for test in row.get("staticHidden") or [])
        if static != sorted(expect["hidden"]):
            problems.append(f"statically hidden tests {static} != {sorted(expect['hidden'])}")
    if "static_vacuity" in expect and bool(row.get("staticVacuity")) != expect["static_vacuity"]:
        problems.append(f"staticVacuity {row.get('staticVacuity')!r}")
    if "execution_is_evidence" in expect and row.get("executionIsEvidence") != expect["execution_is_evidence"]:
        problems.append(f"executionIsEvidence {row.get('executionIsEvidence')!r}")
    if "vacuity_risk" in expect and any(site.get("vacuityRisk") for site in row.get("flippedSites") or []) != expect["vacuity_risk"]:
        problems.append("vacuityRisk mismatch")
    return problems


def run_case(case: dict, config_template: str, deps: Path, base_url: str, env: dict, node: str, max_load: float) -> dict:
    started = time.time()
    with tempfile.TemporaryDirectory(prefix=f"cyflip-{case['id']}-") as raw:
        project = Path(raw).resolve()
        for name, text in case["files"].items():
            target = project / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text)
        support = case.get("support")
        (project / "cypress.config.mjs").write_text(config_template.replace("__SUPPORT__", json.dumps(support) if support else "false"))
        (project / "package.json").write_text('{"private": true}\n')
        (project / "node_modules").symlink_to(deps / "node_modules")
        before = digest(project)
        file = project / candidate_file(case)
        line = candidate_line(case)
        command = ["nice", "-n", "10", node, str(FLIPPER), "--cwd", str(project), "--timeout", "300"]
        scan_note = None
        if case.get("pattern"):
            scan = subprocess.run(["/bin/bash", "-p", str(SCANNER), str(project), "--format", "json"], capture_output=True, text=True, env=env)
            try:
                findings = json.loads(scan.stdout).get("findings", [])
            except json.JSONDecodeError:
                return {"id": case["id"], "ok": False, "problems": [f"scanner output is not JSON: {scan.stderr[-300:]}"]}
            picked = sorted((f for f in findings if f["patternId"] == case["pattern"] and f["severity"] == "P0" and
                             Path(f["file"]).resolve() == file.resolve() and abs(f["line"] - line) <= 2),
                            key=lambda f: abs(f["line"] - line))[:1]
            if not picked:
                return {"id": case["id"], "ok": False, "problems": [f"the scanner reported no {case['pattern']} P0 candidate near line {line}"],
                        "scanner": [(f["patternId"], f["line"]) for f in findings]}
            scan_path = project.parent / f"{project.name}-scan.json"
            scan_path.write_text(json.dumps({"findings": picked}))
            command += ["--scan", str(scan_path)]
            scan_note = {"patternId": picked[0]["patternId"], "line": picked[0]["line"]}
        else:
            command += ["--target", f"{file}:{line}"]
        if case.get("specs"):
            command += ["--spec", ",".join(case["specs"])]
        wait_for_load(max_load)
        run = subprocess.run(command, capture_output=True, text=True, env={**env, "FIXTURE_BASE_URL": base_url}, timeout=1500)
        if case.get("pattern"):
            scan_path.unlink(missing_ok=True)
        problems = []
        report = None
        try:
            report = json.loads(run.stdout)
        except json.JSONDecodeError:
            problems.append(f"flip exit {run.returncode}: {run.stderr[-400:]}")
        row = (report or {}).get("candidates", [None])[0] if report else None
        if report and not row:
            problems.append("the flip returned no candidate row")
        if row:
            problems += check_row(case, row)
        after = digest(project)
        state = sorted(name for name in after if name.startswith(".e2e-rotten-green-flip/"))
        if state:
            problems.append(f"state left behind: {state}")
        changed = sorted(name for name in before if after.get(name) != before[name])
        if changed:
            problems.append(f"files not restored byte-for-byte: {changed}")
        return {"id": case["id"], "kind": case["kind"], "ok": not problems, "problems": problems, "scan": scan_note,
                "flip": row.get("flip") if row else None, "gate": (row.get("gateFlip") or {}).get("verdict") if row else None,
                "reason": row.get("reason") if row else None, "runs": (report or {}).get("cost", {}).get("runs"),
                "cypressSeconds": (report or {}).get("cost", {}).get("seconds"), "wallSeconds": round(time.time() - started, 1),
                "cypress": (report or {}).get("cypress"), "row": row}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dependency-root", type=Path)
    parser.add_argument("--cypress-cache", type=Path)
    parser.add_argument("--only")
    parser.add_argument("--max-load", type=float, default=12.0)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--validate-only", action="store_true")
    args = parser.parse_args()

    module = load_module()
    cases = module.CASES
    errors = validate(cases)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    if args.validate_only:
        print(json.dumps({"cases": len(cases), "kinds": {kind: sum(case["kind"] == kind for case in cases) for kind in ("tp", "guard", "edge")}}))
        return 0
    if not args.dependency_root or not (args.dependency_root / "node_modules/cypress/package.json").is_file():
        print("--dependency-root must contain node_modules/cypress", file=sys.stderr)
        return 2
    node = shutil.which("node")
    if not node:
        print("node not found", file=sys.stderr)
        return 2
    env = {name: os.environ[name] for name in ENV_ALLOWLIST if name in os.environ}
    if args.cypress_cache:
        env["CYPRESS_CACHE_FOLDER"] = str(args.cypress_cache.resolve())
    if args.only:
        wanted = set(args.only.split(","))
        cases = [case for case in cases if case["id"] in wanted]
    server = subprocess.Popen([node, str(SERVER), "--root", str(APP), "--port", "0"], stdout=subprocess.PIPE, text=True)
    try:
        port = json.loads(server.stdout.readline())["port"]
        results = []
        started = time.time()
        for case in cases:
            result = run_case(case, module.CONFIG, args.dependency_root.resolve(), f"http://127.0.0.1:{port}", env, node, args.max_load)
            results.append(result)
            print(f"{'ok  ' if result['ok'] else 'FAIL'} {result['id']}: {result.get('flip')}"
                  f"{' gate=' + result['gate'] if result.get('gate') and result['gate'] != 'not-applicable' else ''}"
                  f" ({result.get('runs')} runs, {result.get('wallSeconds')}s){'' if result['ok'] else ' ' + '; '.join(result['problems'])}", flush=True)
    finally:
        server.terminate()
    def score(kind: str) -> dict:
        selected = [result for result in results if result.get("kind") == kind]
        return {"cases": len(selected), "correct": sum(result["ok"] for result in selected)}
    report = {"schema": "e2e-skills-cypress-flip-fixtures-v1", "cypress": next((r.get("cypress") for r in results if r.get("cypress")), None),
              "passed": all(result["ok"] for result in results), "tp": score("tp"), "guard": score("guard"), "edge": score("edge"),
              "runs": sum(result.get("runs") or 0 for result in results), "wallSeconds": round(time.time() - started, 1), "results": results}
    if args.output:
        args.output.write_text(json.dumps(report, indent=1) + "\n")
    print(json.dumps({key: report[key] for key in ("passed", "tp", "guard", "edge", "runs", "wallSeconds", "cypress")}))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
