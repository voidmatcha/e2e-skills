#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Browser-free contracts for the opt-in rotten-green prototype.

Covers scripts/rotten-green/playwright-reporter.mjs (step capture, retry
nesting) and scripts/rotten-green/match.mjs (classification on a real scanner
report joined with synthetic Playwright steps). The live browser validation is
scripts/evals/run-rotten-green-fixtures.py.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import signal
from pathlib import Path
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
RUNNER = ROOT / "scripts/evals/run-rotten-green-fixtures.py"

SPEC = '''import { expect, test } from "@playwright/test";

test("gated", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByRole("banner");
  if (await banner.isVisible()) await expect(banner).toHaveText("Hi"); await expect(page.getByRole("heading")).toBeVisible();
});

test("swallowed", async ({ page }) => {
  await page.goto("/");
  try {
    await expect(page.getByRole("status")).toHaveText("Count: 5", { timeout: 500 });
  } catch {}
});

test("retried", async ({ page }) => {
  await page.goto("/");
  try {
    await expect(async () => { await expect(page.getByRole("status")).toHaveText("Count: 0"); }).toPass();
  } catch {}
});

test("fallback", async ({ page }) => {
  await page.goto("/");
  const shown = await page.getByRole("alert").isVisible().catch(() => false);
  expect(shown).toBeFalsy();
});

test("vacuous", async ({ page }) => {
  await page.goto("/");
  expect(await page.getByRole("status").count() >= 0).toBe(true);
});
'''


def node_binary() -> str:
    for candidate in ("/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", "/bin/node"):
        if os.access(candidate, os.X_OK):
            return candidate
    raise SystemExit("test-rotten-green: Node.js not found at a standard path")


def position(text: str, needle: str, occurrence: int = 0, inner: str | None = None) -> tuple[int, int]:
    index = -1
    for _ in range(occurrence + 1):
        index = text.index(needle, index + 1)
    if inner is not None:
        index = text.index(inner, index)
    line = text[:index].count("\n") + 1
    return line, index - (text.rfind("\n", 0, index) + 1) + 1


def step(file: str, text: str, needle: str, category: str = "expect", error: bool = False,
         inside_retry: bool = False, inner: str | None = None) -> dict:
    line, column = position(text, needle, inner=inner)
    return {"category": category, "title": needle, "file": file, "line": line, "column": column,
            "error": error, "insideRetry": inside_retry}


def check(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def test_reporter(node: str) -> None:
    script = f'''
import Reporter from {json.dumps(REPORTER.as_uri())};
const out = process.argv[1];
const r = new Reporter({{ outputFile: out }});
r.onBegin({{ rootDir: "/", version: "1.62.0" }});
const loc = (line, column) => ({{ file: "/p/a.spec.mjs", line, column }});
const test = {{ id: "t1", titlePath: () => ["", "chromium", "a.spec.mjs", "t"], parent: {{ project: () => ({{ name: "chromium" }}) }},
  location: loc(3, 1), expectedStatus: "passed" }};
r.onTestEnd(test, {{ retry: 0, status: "passed", steps: [
  {{ category: "fixture", title: "page", steps: [] }},
  {{ category: "expect", title: 'Expect "toPass"', location: loc(9, 80), steps: [
    {{ category: "expect", title: 'Expect "toHaveText"', location: loc(9, 40), error: {{ message: "x" }}, steps: [] }}] }},
  {{ category: "expect", title: 'Expect "toBe"', location: loc(10, 5), error: {{ message: "y" }}, steps: [] }},
  {{ category: "expect", title: 'Expect "toBe"', steps: [] }},
] }});
r.onEnd({{ status: "passed" }});
'''
    with tempfile.TemporaryDirectory() as temporary:
        out = Path(temporary) / "steps.json"
        subprocess.run([node, "--input-type=module", "-e", script, str(out)], check=True, timeout=60)
        report = json.loads(out.read_text())
    check(report["schema"] == "e2e-skills-rotten-green-playwright-v1", "reporter schema")
    steps = report["tests"][0]["steps"]
    check([s["line"] for s in steps] == [9, 9, 10], f"located expect steps only: {steps}")
    check(steps[1]["insideRetry"] and steps[1]["error"], "inner toPass attempt is marked insideRetry")
    check(not steps[2]["insideRetry"] and steps[2]["error"], "top-level failed expect is not a retry")
    check(report["tests"][0]["project"] == "chromium" and report["tests"][0]["status"] == "passed", "test status")


def test_matcher(node: str) -> None:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        spec = root / "tests/a.spec.mjs"
        spec.parent.mkdir()
        spec.write_text(SPEC, encoding="utf-8")
        scan = subprocess.run(["/bin/bash", "-p", str(SCANNER), str(root), "--format", "json"],
                              capture_output=True, text=True, timeout=120)
        (root / "scan.json").write_text(scan.stdout, encoding="utf-8")
        flagged = {(f["patternId"], f["line"]) for f in json.loads(scan.stdout)["findings"] if f["severity"] == "P0"}
        file = str(spec)
        gated_line = position(SPEC, "if (await banner")[0]
        try_line = position(SPEC, "} catch {}")[0]
        retry_try_line = position(SPEC, "} catch {}", occurrence=1)[0]
        vacuous_line = position(SPEC, "expect(await page")[0]
        check({("#5a", gated_line), ("#3", try_line), ("#3", retry_try_line), ("#4a", vacuous_line)} <= flagged,
              f"scanner flags the fixture shapes: {sorted(flagged)}")

        def run(tests: list[dict]) -> dict:
            steps = {"schema": "e2e-skills-rotten-green-playwright-v1", "tests": tests}
            (root / "steps.json").write_text(json.dumps(steps), encoding="utf-8")
            done = subprocess.run([node, str(MATCHER), "--scan", str(root / "scan.json"), "--steps", str(root / "steps.json")],
                                  capture_output=True, text=True, timeout=60, check=True)
            return {(c["patternId"], c["line"]): c for c in json.loads(done.stdout)["candidates"]}

        def test(title: str, status: str, steps: list[dict]) -> dict:
            line = position(SPEC, f'test("{title}"')[0]
            return {"id": title, "title": title, "project": "", "file": file, "line": line, "column": 1,
                    "retry": 0, "status": status, "expectedStatus": "passed", "steps": steps}

        heading = step(file, SPEC, 'expect(page.getByRole("heading"))', inner="toBeVisible")
        banner = step(file, SPEC, "expect(banner)", inner="toHaveText")
        swallowed = step(file, SPEC, 'expect(page.getByRole("status")).toHaveText("Count: 5"', inner="toHaveText", error=True)
        passed = dict(swallowed, error=False)
        vacuous = step(file, SPEC, "expect(await page", inner="toBe(")
        base = [
            test("gated", "passed", [heading]),
            test("swallowed", "passed", [swallowed]),
            test("vacuous", "passed", [vacuous]),
        ]
        result = run(base)
        # Multi-assertion line: the unconditional heading assertion on the same line must not count.
        check(result[("#5a", gated_line)]["classification"] == "never-executed-in-passing-run", "gated never ran")
        check(result[("#3", try_line)]["classification"] == "executed-failed-in-passing-run", "swallowed failure")
        vac = result[("#4a", vacuous_line)]
        check(vac["classification"] == "executed" and vac["executionIsEvidence"] is False, "vacuous is not evidence")

        result = run([test("gated", "passed", [banner, heading]), test("swallowed", "passed", [passed])])
        check(result[("#5a", gated_line)]["classification"] == "executed", "gated ran")
        check(result[("#3", try_line)]["classification"] == "executed", "try assertion passed")

        result = run([test("gated", "failed", [heading]), test("swallowed", "skipped", [])])
        check(result[("#5a", gated_line)]["classification"] == "not-covered", "failing test is not a passing run")
        check(result[("#3", try_line)]["classification"] == "not-covered", "skipped test is not covered")

        inner = step(file, SPEC, 'toHaveText("Count: 0")', error=True, inside_retry=True, inner="toHaveText")
        outer = step(file, SPEC, "}).toPass()", inner="toPass")
        result = run([test("retried", "passed", [inner, outer])])
        check(result[("#3", retry_try_line)]["classification"] == "executed", "toPass inner attempts are not swallowed failures")

        # Pilot gap: a swallowed read feeding a later assertion through its binding.
        fallback_line = position(SPEC, '.catch(() => false)')[0]
        check(("#3", fallback_line) in flagged, f"scanner flags the swallowed read: {sorted(flagged)}")
        reader = step(file, SPEC, "expect(shown)", inner="toBeFalsy")
        result = run([test("fallback", "passed", [reader])])
        candidate = result[("#3", fallback_line)]
        region = candidate["evidence"]["region"]
        check(candidate["classification"] == "executed", f"the reader assertion is a site: {candidate['reason']}")
        check(region["kind"] == "catch-receiver+fallback-read" and region["fallbackRead"]["binding"] == "shown"
              and region["fallbackRead"]["fallbackSatisfiesAssertion"] is True, f"fallback read evidence: {region}")
        result = run([test("fallback", "passed", [])])
        check(result[("#3", fallback_line)]["classification"] == "never-executed-in-passing-run",
              "an entered test that never ran the reader assertion is proven")


FLIP_PLAN = r'''
import { planFlip } from %(flip)s;
import { SourceIndex, flaggedRegion, assertionSites } from %(match)s;
import fs from "node:fs";
const file = process.argv[1];
fs.writeFileSync(file, `import { expect, test } from "@playwright/test";
test("t", async ({ page }) => {
  const s = page.getByRole("status");
  if (await s.isVisible()) {
    await expect(s).toHaveText("a"); await expect(s).not.toBeVisible();
    await expect.soft(s).toHaveCount(0);
    await expect.poll(async () => 1).toBe(1);
    await expect(async () => { await expect(s).toHaveText("b"); }).toPass();
    expect(await s.textContent()).toMatchSnapshot();
  }
});
`);
const source = new SourceIndex(file);
const start = source.text.indexOf("if (await"), end = source.text.indexOf("\n  }\n", start) + 4;
const region = flaggedRegion(source, { start, end }, "gated");
const plan = planFlip(source, assertionSites(source, region));
let text = source.text;
for (const e of [...plan.edits].sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.text + text.slice(e.end);
process.stdout.write(JSON.stringify({ text, flipped: plan.flipped, excluded: plan.excluded }));
'''

FAKE_PLAYWRIGHT = r'''#!/usr/bin/env node
// Fake `playwright test <selector>`: records argv and the spec bytes it saw. Behaviour by env:
//   FAKE_MODE   live (fail at the flipped site) | dead (always pass, no site step) | none (selected test absent)
//   FAKE_EXTRA  also report an unrelated failing screenshot test
//   FAKE_EXIT   force this exit status with runStatus "failed" while tests pass (teardown error)
//   FAKE_EDIT   while flipped: rewrite the spec (a formatter/user edit during the run)
//   FAKE_HANG   while flipped: touch FAKE_HANG and sleep (to be SIGKILLed)
//   FAKE_SLEEP  while flipped: sleep this many seconds (timeout handling)
//   FAKE_GATE_FAIL  the gate-flipped run (`if (false)`) fails
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const selector = process.argv.slice(3).find(a => !a.startsWith("--"));
// FAKE_REPORT_LINE: Playwright reports the test at this line instead of its source line (wrapper).
const reportLine = process.env.FAKE_REPORT_LINE ? Number(process.env.FAKE_REPORT_LINE) : null;
// FAKE_LIST_SPECS / FAKE_LINE_TITLES (JSON): what `--list` shows, and which test (by title) a
// selection at each reported line actually runs; other lines load no test.
const listSpecs = process.env.FAKE_LIST_SPECS ? JSON.parse(process.env.FAKE_LIST_SPECS) : null;
const lineTitles = process.env.FAKE_LINE_TITLES ? JSON.parse(process.env.FAKE_LINE_TITLES) : null;
if (process.argv.includes("--list")) {
  const rel0 = selector.replace(/^\[\\\\\/\]/, "").replace(/\\(.)/g, "$1").split(":")[0];
  process.stdout.write(JSON.stringify({ config: { rootDir: process.cwd() }, suites: [{ title: rel0, file: rel0,
    suites: [], specs: (listSpecs ?? [{ title: "gated", line: reportLine ?? 3 }]).map(spec => ({ ...spec, file: rel0, column: 1 })) }] }));
  process.exit(0);
}
const unescaped = selector.replace(/^\[\\\\\/\]/, "").replace(/\\(.)/g, "$1");
const [rel, line] = unescaped.split(":");
const file = path.resolve(rel);
const text = fs.readFileSync(file, "utf8");
fs.appendFileSync(process.env.FAKE_LOG, crypto.createHash("sha256").update(text).digest("hex") + "\n");
fs.appendFileSync(process.env.FAKE_LOG + ".argv", JSON.stringify(process.argv.slice(2)) + "\n");
const flipped = text.includes('not.toHaveText("Count: 0")');
if (flipped && process.env.FAKE_EDIT) fs.writeFileSync(file, text + "// formatter was here\n");
if (flipped && process.env.FAKE_SLEEP) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_SLEEP) * 1000);
if (flipped && process.env.FAKE_HANG) { fs.writeFileSync(process.env.FAKE_HANG, "flipped"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); }
const steps = [];
let status = "passed";
const at = text.indexOf('not.toHaveText("Count: 0")');
if (process.env.FAKE_MODE === "live" && at >= 0) {
  const offset = at + 4, before = text.slice(0, offset);
  steps.push({ category: "expect", title: "Expect", file, line: before.split("\n").length,
    column: offset - before.lastIndexOf("\n"), error: true, insideRetry: false });
  status = "failed";
}
if (text.includes("if (false)") && process.env.FAKE_GATE_FAIL) status = "failed";
if (text.includes("if (false)") && process.env.FAKE_GATE_SKIP) status = "skipped";
if (!flipped && !text.includes("if (false)") && process.env.FAKE_EDIT_ORIGINAL) fs.writeFileSync(file, text + "// saved during the original run\n");
const unrelated = { id: "shot", title: "screenshot", project: "", file, line: 99, column: 1, retry: 0, status: "failed",
  expectedStatus: "passed", steps: [] };
if (lineTitles) {
  const title = lineTitles[String(Number(line))];
  if (!title) {
    fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, JSON.stringify({ schema: "e2e-skills-rotten-green-playwright-v1",
      runStatus: "failed", globalErrors: 1, tests: [] }));
    process.stderr.write("Error: No tests found.\n");
    process.exit(1);
  }
  fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, JSON.stringify({ schema: "e2e-skills-rotten-green-playwright-v1",
    runStatus: "passed", globalErrors: 0, tests: [{ id: title, title: `tests/a.spec.mjs > ${title}`, project: "", file,
      line: Number(line), column: 1, retry: 0, status: "passed", expectedStatus: "passed", steps: [] }] }));
  process.exit(0);
}
if (reportLine !== null && Number(line) !== reportLine) {
  // The real Playwright selects by reported line: a source-line selection loads no test.
  fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, JSON.stringify({ schema: "e2e-skills-rotten-green-playwright-v1",
    runStatus: "failed", globalErrors: 1, tests: [] }));
  process.stderr.write("Error: No tests found.\n");
  process.exit(1);
}
const selected = { id: "t", title: "tests/a.spec.mjs > gated", project: "", file, line: process.env.FAKE_MODE === "none" ? 42 : Number(line ?? 3),
  column: 1, retry: 0, status, expectedStatus: "passed", steps };
// FAKE_SHARED_LINE: a wrapper reports a second (neighbour) test at the same line.
const neighbour = { ...selected, id: "n", title: "tests/a.spec.mjs > neighbour", steps: [], status: "passed" };
const tests = [selected, ...(process.env.FAKE_SHARED_LINE ? [neighbour] : []), ...(process.env.FAKE_EXTRA ? [unrelated] : [])];
const failed = tests.some(t => !["passed", "skipped"].includes(t.status));
const forced = process.env.FAKE_EXIT ? Number(process.env.FAKE_EXIT) : null;
fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, JSON.stringify({ schema: "e2e-skills-rotten-green-playwright-v1",
  runStatus: failed || forced ? "failed" : "passed", globalErrors: 0, tests }));
process.exit(forced ?? (failed ? 1 : 0));
'''

FLIP_SPEC = '''import { expect, test } from "@playwright/test";

test("gated", async ({ page }) => {
  await page.goto("/");
  const status = page.getByRole("status");
  if (await status.isVisible()) {
    await expect(status).toHaveText("Count: 0");
  }
});
'''

JUDGE = r'''
import { judgeTest } from %(flip)s;
const base = { failedAtSite: false, passedAtSite: false, swallowedAtSite: false, readSwallowed: false, reached: true, intended: true, runClean: true };
const cases = {
  staleSwallow: judgeTest({ ...base, flippedStatus: "failed", failedAtSite: true, readSwallowed: true, swallowedAtSite: true }),
  teardown: judgeTest({ ...base, flippedStatus: "passed", runClean: false }),
  notIntended: judgeTest({ ...base, flippedStatus: "passed", intended: false }),
  unreached: judgeTest({ ...base, flippedStatus: "passed", reached: false }),
  dead: judgeTest({ ...base, flippedStatus: "passed" }),
  expectedFail: judgeTest({ ...base, flippedStatus: "passed", expectedStatus: "failed" }),
};
process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v[0]]))));
'''

SHADOW = r'''
import { SourceIndex, flaggedRegion } from %(match)s;
import fs from "node:fs";
const file = process.argv[1];
fs.writeFileSync(file, `import { expect, test } from "@playwright/test";
test("shadow", async ({ page }) => {
  const shown = await page.getByRole("alert").isVisible().catch(() => false);
  { const shown = true; expect(shown).toBeTruthy(); }
  [1].forEach(shown => expect(shown).toBe(1));
  expect(shown).toBeFalsy();
});
`);
const source = new SourceIndex(file);
const start = source.text.indexOf("catch(() => false)"), end = start + "catch(() => false)".length;
const region = flaggedRegion(source, { start, end }, "swallow");
process.stdout.write(JSON.stringify({ kind: region.kind, readers: region.dependents.map(d => source.position(d.start).line),
  fallbackRead: region.fallbackRead }));
'''


def run_flip(node: str, root: Path, fake: Path, log: Path, extra_env: dict | None = None, *args: str, **kwargs):
    env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(log), **(extra_env or {})}
    return subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root),
                           "--playwright", str(fake), *args], capture_output=True, text=True, timeout=120, env=env, **kwargs)


def test_flip(node: str) -> None:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        script = FLIP_PLAN % {"flip": json.dumps(FLIPPER.as_uri()), "match": json.dumps(MATCHER.as_uri())}
        done = subprocess.run([node, "--input-type=module", "-e", script, str(root / "plan.spec.mjs")],
                              capture_output=True, text=True, timeout=60, check=True)
        plan = json.loads(done.stdout)
        text = plan["text"]
        check('await expect(s).not.toHaveText("a"); await expect(s).toBeVisible();' in text, "toX <-> not.toX on one line")
        check("expect.soft(s).not.toHaveCount(0)" in text and "expect.poll(async () => 1).not.toBe(1)" in text, "soft and poll are flipped")
        check('await expect(s).toHaveText("b"); }).toPass();' in text and ").toMatchSnapshot();" in text, "toPass and snapshot untouched")
        reasons = {e["matcher"]: e["reason"] for e in plan["excluded"]}
        check(set(reasons) == {"toPass", "toHaveText", "toMatchSnapshot"}, f"exclusions: {reasons}")
        risk = {f["from"]: f["vacuityRisk"] for f in plan["flipped"]}
        check(risk == {"toHaveText": False, "not.toBeVisible": True, "toHaveCount": True, "toBe": False}, f"vacuity flags: {risk}")
        check({f["kind"] for f in plan["flipped"]} == {None, "soft", "poll"}, "soft/poll kinds recorded")

        # Safety fix 6: the flipped run's own failure location is authoritative.
        judged = json.loads(subprocess.run([node, "--input-type=module", "-e", JUDGE % {"flip": json.dumps(FLIPPER.as_uri())}],
                                           capture_output=True, text=True, timeout=60, check=True).stdout)
        check(judged == {"staleSwallow": "live", "teardown": "error", "notIntended": "not-reached",
                         "unreached": "not-reached", "dead": "not-live", "expectedFail": "error"}, f"judgeTest precedence: {judged}")

        # Gate-flip planning: if / ternary / && are forced to their skip branch; other shapes are not.
        gate_script = r'''
import { planGateFlip } from %(flip)s;
import { SourceIndex, flaggedRegion, assertionSites } from %(match)s;
import fs from "node:fs";
const file = process.argv[1], out = {};
for (const [name, code, span] of [
    ["if", "if (await s.isVisible()) { await expect(s).toHaveText(\"a\"); }", null],
    ["probeCatch", "if (await s.isVisible().catch(() => false)) { await expect(s).toHaveText(\"a\"); }", null],
    ["ternary", "const r = ok ? expect(s).toBe(1) : y();", "ok ? expect(s).toBe(1) : y()"],
    ["and", "ok && expect(s).toBe(1);", "ok && expect(s).toBe(1)"],
    ["noSites", "if (ok) { x(); }", null],
    ["pureThen", "if (await s.count().then(n => n > 0)) { await expect(s).toHaveText(\"a\"); }", null],
    ["isArray", "if (Array.isArray(rows) && rows.length) { await expect(s).toHaveText(\"a\"); }", null],
    ["tagged", "if (await probe`x`) { await expect(s).toHaveText(\"a\"); }", null],
    ["modAssign", "if ((n %%= 2)) { await expect(s).toHaveText(\"a\"); }", null],
    ["waitForThen", "if (await s.waitFor().then(() => true)) { await expect(s).toHaveText(\"a\"); }", null],
    ["waitForCatch", "if (await s.waitFor({ timeout: 500 }).then(() => true).catch(() => false)) { await expect(s).toHaveText(\"a\"); }", null],
    ["mapperDefault", "if (await s.count().then((v = page.click()) => true)) { await expect(s).toHaveText(\"a\"); }", null],
    ["while", "while (ok) { x(); }", null],
    ["elseAssert", "if (await s.isVisible()) { log(); } else { await expect(s).toHaveCount(3); }", null],
    ["elseTernary", "const r = ok ? x() : expect(s).toHaveText(\"a\");", "ok ? x() : expect(s).toHaveText(\"a\")"],
    ["orGate", "ok || expect(s).toHaveText(\"a\");", "ok || expect(s).toHaveText(\"a\")"],
    ["bothBranches", "if (ok) { await expect(s).toHaveText(\"a\"); } else { await expect(s).toHaveText(\"b\"); }", null],
    ["clickCondition", "if (await b.click().then(() => true)) { await expect(s).toHaveText(\"a\"); }", null],
    ["assignCondition", "if ((seen = await s.isVisible())) { await expect(s).toHaveText(\"a\"); }", null]]) {
  fs.writeFileSync(file, code + "\n");
  const source = new SourceIndex(file);
  const text = span ?? code;
  const start = source.text.indexOf(text);
  const region = flaggedRegion(source, { start, end: start + text.length }, "gated");
  const gate = planGateFlip(source, region, assertionSites(source, region));
  out[name] = gate.unsupported ? `UNSUPPORTED: ${gate.unsupported.split(" (")[0].split(";")[0].split(":")[0]}`
    : (source.text.slice(0, gate.start) + gate.text + source.text.slice(gate.end)).trim();
}
process.stdout.write(JSON.stringify(out));
'''
        gates = json.loads(subprocess.run([node, "--input-type=module", "-e", gate_script % {"flip": json.dumps(FLIPPER.as_uri()), "match": json.dumps(MATCHER.as_uri())},
                                           str(root / "gate.mjs")], capture_output=True, text=True, timeout=60, check=True).stdout)
        check(gates == {"if": 'if (false) { await expect(s).toHaveText("a"); }',
                         "probeCatch": 'if (false) { await expect(s).toHaveText("a"); }',
                         "ternary": "const r = false ? expect(s).toBe(1) : y();", "and": "false && expect(s).toBe(1);",
                         # Codex N8: no assertion site, no polarity to choose
                         "noSites": "UNSUPPORTED: no assertion site in the gate",
                         # Codex N5: pure mappers and Array.isArray are read-only
                         "pureThen": 'if (false) { await expect(s).toHaveText("a"); }',
                         "isArray": 'if (false) { await expect(s).toHaveText("a"); }',
                         # Codex N3: tagged templates and every compound assignment are effects
                         "tagged": "UNSUPPORTED: side-effecting condition",
                         "modAssign": "UNSUPPORTED: side-effecting condition",
                         # Job8 L1: waitFor() can never be false unless a falsy .catch gives it one
                         "waitForThen": "UNSUPPORTED: side-effecting condition",
                         "waitForCatch": 'if (false) { await expect(s).toHaveText("a"); }',
                         # Job8 L2: a pure mapper's parameter defaults are checked too
                         "mapperDefault": "UNSUPPORTED: side-effecting condition",
                         "while": "UNSUPPORTED: gate shape is not an if, ternary, && or ||",
                         # Codex C1: assertions in the else branch are skipped by forcing `true`
                         "elseAssert": "if (true) { log(); } else { await expect(s).toHaveCount(3); }",
                         "elseTernary": 'const r = true ? x() : expect(s).toHaveText("a");',
                         "orGate": 'true || expect(s).toHaveText("a");',
                         "bothBranches": "UNSUPPORTED: assertions on both branches",
                         # Codex C2: conditions with side effects are never forced
                         "clickCondition": "UNSUPPORTED: side-effecting condition",
                         "assignCondition": "UNSUPPORTED: side-effecting condition"},
              f"gate-flip planning: {gates}")

        # Safety fix 5: shadowing bindings are not readers of the swallowed value.
        shadow = json.loads(subprocess.run([node, "--input-type=module", "-e", SHADOW % {"match": json.dumps(MATCHER.as_uri())},
                                            str(root / "shadow.spec.mjs")], capture_output=True, text=True, timeout=60, check=True).stdout)
        check(shadow["readers"] == [6] and shadow["fallbackRead"]["binding"] == "shown",
              f"only the outer binding's reader is followed: {shadow}")

        spec = root / "tests/a.spec.mjs"
        spec.parent.mkdir()
        spec.write_text(FLIP_SPEC, encoding="utf-8")
        original = hashlib.sha256(spec.read_bytes()).hexdigest()
        scan = subprocess.run(["/bin/bash", "-p", str(SCANNER), str(root / "tests"), "--format", "json"],
                              capture_output=True, text=True, timeout=120)
        (root / "scan.json").write_text(scan.stdout, encoding="utf-8")
        fake = root / "fake-playwright.mjs"
        fake.write_text(FAKE_PLAYWRIGHT, encoding="utf-8")
        fake.chmod(0o755)
        state = root / ".e2e-rotten-green-flip"
        selector = "[\\\\/]tests/a\\.spec\\.mjs:3"

        def rows_of(done):
            check(done.returncode == 0, f"flip.mjs ran: {done.stderr}")
            report = json.loads(done.stdout)
            rows = [c for c in report["candidates"] if c["patternId"] == "#5a"]
            check(bool(rows), "a #5a candidate is reported")
            return report, rows

        for mode, expected in (("live", "flipped-fails-as-expected"), ("dead", "flipped-still-passes")):
            log = root / f"{mode}.log"
            report, rows = rows_of(run_flip(node, root, fake, log, {"FAKE_MODE": mode, "FAKE_EXTRA": "1"}, "--grep-invert", "@screenshot"))
            check(all(c["flip"] == expected for c in rows), f"{mode}: {[(c['flip'], c['reason']) for c in rows]}")
            seen = log.read_text().split()
            check(seen[0] == original and len(seen) == 3 and seen[1] != original and seen[2] not in (original, seen[1]),
                  f"{mode}: original first, then the flipped bytes, then the gate-flipped bytes")
            check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, f"{mode}: spec restored byte-for-byte")
            check(report["cost"]["runs"] == 3, f"{mode}: original, flipped and gate-flipped runs")
            gate = rows[0]["gateFlip"]
            check(gate["verdict"] == "gate-skippable" and gate["condition"] == "await status.isVisible()",
                  f"{mode}: skipping the gate keeps the test green: {gate}")
            argv = [json.loads(line) for line in Path(f"{log}.argv").read_text().splitlines()]
            # Safety fix 4: the selector is an escaped, separator-anchored regex.
            check(all(a[1] == selector for a in argv), f"{mode}: escaped enclosing-test selector: {argv}")
            check(all("--grep-invert" in a and a[a.index("--grep-invert") + 1] == "@screenshot" for a in argv),
                  f"{mode}: --grep-invert is passed through")
            check(rows[0]["originalRun"]["ignoredUnrelatedFailures"] == ["screenshot (failed)"],
                  f"{mode}: an unrelated failing test does not block the flip")
            check(not (state / "journal.json").exists() and not (state / "lock").exists(), f"{mode}: journal and lock cleaned up")

        # A selected test outside this Playwright config ("No tests found") is not-reached.
        (root / "nofound.mjs").write_text("#!/usr/bin/env node\nprocess.stderr.write('Error: No tests found.\\n');\n"
                                          "require('node:fs').writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, JSON.stringify({ schema: 'e2e-skills-rotten-green-playwright-v1', runStatus: 'failed', globalErrors: 1, tests: [] }));\n"
                                          "process.exit(1);\n")
        (root / "nofound.mjs").rename(root / "nofound.cjs")
        (root / "nofound.cjs").chmod(0o755)
        report, rows = rows_of(run_flip(node, root, root / "nofound.cjs", root / "nofound.log"))
        check(all(c["flip"] == "not-reached" and "config" in c["reason"] for c in rows), f"no tests found: {[(c['flip'], c['reason']) for c in rows]}")

        # better-chatbot: Playwright reports the test at another line than its source (a wrapper or
        # transform). Selection maps the static test to the reported location by title via --list.
        report, rows = rows_of(run_flip(node, root, fake, root / "shift.log", {"FAKE_MODE": "dead", "FAKE_REPORT_LINE": "2"}))
        check(all(c["flip"] == "flipped-still-passes" for c in rows), f"shifted location: {[(c['flip'], c['reason']) for c in rows]}")
        argv = [json.loads(line) for line in Path(f"{root / 'shift.log'}.argv").read_text().splitlines()]
        check(all(a[1] == selector.replace(":3", ":2") for a in argv), f"selection uses the reported line: {argv}")

        # job11 M1: a dynamic title cannot be remapped by title, and a wrapper may report several tests
        # at one line. Then the callback no longer proves reach: with no step inside the callback, a
        # passing flip is not-reached (fails closed), not "still passes" for the wrong test.
        dynamic = FLIP_SPEC.replace('test("gated"', "test(`gated ${1}`")
        spec.write_text(dynamic, encoding="utf-8")
        dynamic_original = hashlib.sha256(spec.read_bytes()).hexdigest()
        rescan = subprocess.run(["/bin/bash", "-p", str(SCANNER), str(root / "tests"), "--format", "json"],
                                capture_output=True, text=True, timeout=120)
        (root / "scan.json").write_text(rescan.stdout, encoding="utf-8")
        report, rows = rows_of(run_flip(node, root, fake, root / "m1-shared.log", {"FAKE_MODE": "dead", "FAKE_SHARED_LINE": "1"}))
        check(all(c["flip"] == "not-reached" for c in rows), f"shared reported line: {[(c['flip'], c['reason']) for c in rows]}")
        report, rows = rows_of(run_flip(node, root, fake, root / "m1-single.log", {"FAKE_MODE": "dead"}))
        check(all(c["flip"] == "flipped-still-passes" for c in rows), f"unambiguous dynamic title: {[(c['flip'], c['reason']) for c in rows]}")
        # codex-ops probe 1: a wrapper shift reports our test 2 lines up (line 1), while the NEXT test
        # is listed 1 line away (line 2). The old nearest-line remap selected the neighbour and its
        # passing run became "still passes"; a dynamic title is no longer remapped.
        probe1 = {"FAKE_MODE": "dead", "FAKE_LIST_SPECS": json.dumps([{"title": "gated 1", "line": 1}, {"title": "next test", "line": 2}]),
                  "FAKE_LINE_TITLES": json.dumps({"1": "gated 1", "2": "next test"})}
        report, rows = rows_of(run_flip(node, root, fake, root / "m1-probe1.log", probe1))
        check(all(c["flip"] == "not-reached" for c in rows), f"probe 1 (wrapper shift, next test): {[(c['flip'], c['reason']) for c in rows]}")
        # codex-ops probe 2: our test is conditionally defined and not listed; a neighbour is listed
        # 3 lines away. The old remap picked the neighbour; now the result is not-reached.
        probe2 = {"FAKE_MODE": "dead", "FAKE_LIST_SPECS": json.dumps([{"title": "neighbour", "line": 6}]),
                  "FAKE_LINE_TITLES": json.dumps({"6": "neighbour"})}
        report, rows = rows_of(run_flip(node, root, fake, root / "m1-probe2.log", probe2))
        check(all(c["flip"] == "not-reached" for c in rows), f"probe 2 (unlisted test, neighbour): {[(c['flip'], c['reason']) for c in rows]}")
        check(hashlib.sha256(spec.read_bytes()).hexdigest() == dynamic_original, "M1: spec restored")
        spec.write_text(FLIP_SPEC, encoding="utf-8")
        (root / "scan.json").write_text(scan.stdout, encoding="utf-8")

        # Unit: a dynamic title is never remapped to a nearby listed line; a literal title is.
        remap = r'''
import { resolveReportedTarget } from %(flip)s;
const listed = [{ file: "/s.ts", line: 187, titlePath: ["next test"] }, { file: "/s.ts", line: 184, titlePath: ["mine"] }];
process.stdout.write(JSON.stringify({
  dynamic: resolveReportedTarget({ file: "/s.ts", line: 189, titlePath: null, static: true }, listed).line,
  literal: resolveReportedTarget({ file: "/s.ts", line: 189, titlePath: ["mine"], static: true }, listed).line,
  unknown: resolveReportedTarget({ file: "/s.ts", line: 189, titlePath: ["absent"], static: true }, listed).line }));
'''
        got = json.loads(subprocess.run([node, "--input-type=module", "-e", remap % {"flip": json.dumps(FLIPPER.as_uri())}],
                                        capture_output=True, text=True, timeout=60, check=True).stdout)
        check(got == {"dynamic": 189, "literal": 184, "unknown": 189}, f"remap by title only: {got}")

        # Safety fix 4: the selected test did not run -> not-reached, never still-passes.
        report, rows = rows_of(run_flip(node, root, fake, root / "none.log", {"FAKE_MODE": "none"}))
        check(all(c["flip"] == "not-reached" for c in rows), f"absent selected test: {[(c['flip'], c['reason']) for c in rows]}")

        # Gate flip: when skipping the gate fails the reaching test, the gate is required.
        report, rows = rows_of(run_flip(node, root, fake, root / "gate.log", {"FAKE_MODE": "live", "FAKE_GATE_FAIL": "1"}))
        check(all(c["gateFlip"]["verdict"] == "gate-required" for c in rows), f"gate-required: {[c['gateFlip'] for c in rows]}")
        check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, "gate run: spec restored")

        # Timeouts: a flipped run past --flip-timeout is flip-error: timeout, never a verdict.
        report, rows = rows_of(run_flip(node, root, fake, root / "slow.log", {"FAKE_MODE": "dead", "FAKE_SLEEP": "6"}, "--flip-timeout", "2"))
        check(all(c["flip"] == "flip-error" and c["reason"].startswith("timeout:") for c in rows),
              f"timeout: {[(c['flip'], c['reason']) for c in rows]}")
        check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, "timeout: spec restored")
        check("cypress-flip.mjs" in report["scope"], "the report points Cypress users to cypress-flip.mjs")

        # Safety fix 6: a non-zero exit (teardown failure) while tests pass is never "not live".
        report, rows = rows_of(run_flip(node, root, fake, root / "teardown.log", {"FAKE_MODE": "dead", "FAKE_EXIT": "1"}))
        check(all(c["flip"] == "flip-error" for c in rows), f"teardown failure: {[(c['flip'], c['reason']) for c in rows]}")
        check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, "teardown: spec restored")

        # Safety fix 2: a held lock fails fast and touches nothing.
        state.mkdir(exist_ok=True)
        (state / "lock").write_text(json.dumps({"pid": os.getpid()}))
        done = run_flip(node, root, fake, root / "locked.log", {"FAKE_MODE": "dead"})
        check(done.returncode == 3 and "holds" in done.stderr and not (root / "locked.log").exists(), f"lock: {done.returncode} {done.stderr}")
        (state / "lock").unlink()

        # Codex C3: a test skipped under the forced gate is reported as skipped, never gate-required.
        report, rows = rows_of(run_flip(node, root, fake, root / "gateskip.log", {"FAKE_MODE": "live", "FAKE_GATE_SKIP": "1"}))
        check(all(c["gateFlip"]["verdict"] == "gate-skipped" for c in rows), f"skipped gate run: {[c['gateFlip'] for c in rows]}")

        # Codex C6: an edit during the ORIGINAL run makes the planned flip stale: flip-error, nothing flipped.
        done = run_flip(node, root, fake, root / "staleplan.log", {"FAKE_MODE": "dead", "FAKE_EDIT_ORIGINAL": "1"})
        report, rows = rows_of(done)
        check(all(c["flip"] == "flip-error" and "changed during the original run" in c["reason"] for c in rows),
              f"stale plan: {[(c['flip'], c['reason']) for c in rows]}")
        check(spec.read_text().endswith("// saved during the original run\n") and "not.toHaveText" not in spec.read_text(),
              "the user's save is kept and nothing was flipped")
        spec.write_text(FLIP_SPEC, encoding="utf-8")
        check(not (state / "journal.json").exists(), "no journal after a refused flip")

        # Codex C5: the lock lives at the git top level, so another --cwd inside the checkout is refused.
        (root / ".git").mkdir()
        state.mkdir(exist_ok=True)
        (state / "lock").write_text(json.dumps({"pid": os.getpid()}))
        done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root / "tests"), "--playwright", str(fake)],
                              capture_output=True, text=True, timeout=60,
                              env={"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(root / "subdir.log"), "FAKE_MODE": "dead"})
        check(done.returncode == 3 and "holds" in done.stderr, f"a --cwd below the git root shares the lock: {done.returncode} {done.stderr}")
        # Codex C8: --recover refuses a live holder, but clears a stale lock and takes it itself.
        recovered = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(root)], capture_output=True, text=True, timeout=60)
        check(recovered.returncode == 3, f"--recover refuses while the holder lives: {recovered.stderr}")
        (state / "lock").write_text(json.dumps({"pid": 999999}))
        recovered = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(root / "tests")], capture_output=True, text=True, timeout=60)
        check(recovered.returncode == 0 and not (state / "lock").exists(), f"--recover clears a stale lock: {recovered.stdout} {recovered.stderr}")
        (root / ".git").rmdir()

        # Safety fix 1: SIGKILL mid-run leaves a journal; normal runs refuse; --recover restores.
        marker = root / "hang.marker"
        child = subprocess.Popen([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake)],
                                 env={"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(root / "kill.log"),
                                      "FAKE_MODE": "dead", "FAKE_HANG": str(marker)},
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        deadline = time.monotonic() + 60
        while not marker.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        check(marker.exists(), "the flipped run started")
        os.killpg(child.pid, signal.SIGKILL)
        child.wait(timeout=30)
        check(hashlib.sha256(spec.read_bytes()).hexdigest() != original and (state / "journal.json").exists(),
              "after SIGKILL the spec is still flipped and the journal survived")
        done = run_flip(node, root, fake, root / "after-kill.log", {"FAKE_MODE": "dead"})
        check(done.returncode == 3 and "--recover" in done.stderr, f"a normal run refuses after a crash: {done.stderr}")
        recovered = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(root)], capture_output=True, text=True, timeout=60)
        check(recovered.returncode == 0 and json.loads(recovered.stdout)["status"] == "restored", f"--recover: {recovered.stdout} {recovered.stderr}")
        check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, "--recover restored the original bytes")
        check(not (state / "journal.json").exists() and not (state / "lock").exists() and not list(state.glob("original-*")),
              "--recover cleaned the journal, backup and stale lock")

        # Codex N1: the spec is deleted while flipped (branch switch). --recover reports a conflict,
        # keeps the original as a conflict copy, clears the journal and releases its lock.
        marker.unlink()
        child = subprocess.Popen([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake)],
                                 env={"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(root / "kill2.log"),
                                      "FAKE_MODE": "dead", "FAKE_HANG": str(marker)},
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        deadline = time.monotonic() + 60
        while not marker.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        os.killpg(child.pid, signal.SIGKILL)
        child.wait(timeout=30)
        spec.unlink()
        recovered = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(root)], capture_output=True, text=True, timeout=60)
        check(recovered.returncode == 4 and json.loads(recovered.stdout)["status"] == "conflict", f"--recover on a deleted spec: {recovered.stdout} {recovered.stderr}")
        check(not (state / "journal.json").exists() and not (state / "lock").exists(), "journal cleared and lock released after a conflict")
        copies = list(state.glob("conflict-a.spec.mjs-*.orig"))
        check(len(copies) == 1 and hashlib.sha256(copies[0].read_bytes()).hexdigest() == original, "the original is kept as a conflict copy")
        copies[0].unlink()
        spec.write_text(FLIP_SPEC, encoding="utf-8")

        # Codex C5 (files): a per-file lock keyed only by the spec's realpath in the OS temp dir. A
        # prewritten lock for that realpath refuses this run; since the path does not depend on
        # --cwd or the state root, the same holds for runs from other roots (same TMPDIR).
        tmpdir = root / "tmp"
        tmpdir.mkdir()
        file_lock = tmpdir / f"e2e-rotten-green-flip-{hashlib.sha256(os.path.realpath(spec).encode()).hexdigest()[:24]}.lock"
        file_lock.write_text(json.dumps({"pid": os.getpid()}))
        done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake)],
                              capture_output=True, text=True, timeout=60,
                              env={"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(root / "filelock.log"),
                                   "FAKE_MODE": "dead", "TMPDIR": str(tmpdir)})
        check(done.returncode == 3 and "being flipped by another run" in done.stderr, f"file lock: {done.returncode} {done.stderr}")
        check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, "file lock: spec untouched")
        file_lock.write_text(json.dumps({"pid": 999999}))
        done = run_flip(node, root, fake, root / "filelock-stale.log", {"FAKE_MODE": "dead", "TMPDIR": str(tmpdir)})
        check(done.returncode == 0 and not file_lock.exists(), f"a stale file lock is broken and released: {done.stderr}")

        # Job8 C8: breaking a "stale" lock that a concurrent breaker already re-created for a LIVE
        # process puts it back and gives up; a genuinely dead holder is broken.
        brk = r'''
import { breakStaleLock } from %(flip)s;
import fs from "node:fs";
const lock = process.argv[1];
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid }));
const live = breakStaleLock(lock);
const kept = JSON.parse(fs.readFileSync(lock, "utf8")).pid === process.pid;
fs.writeFileSync(lock, JSON.stringify({ pid: 999999 }));
const dead = breakStaleLock(lock);
process.stdout.write(JSON.stringify({ live, kept, dead, gone: !fs.existsSync(lock),
  leftovers: fs.readdirSync(process.argv[2]).filter(n => n.includes(".stale.")).length }));
'''
        lockdir = root / "lockdir"
        lockdir.mkdir()
        got = json.loads(subprocess.run([node, "--input-type=module", "-e", brk % {"flip": json.dumps(FLIPPER.as_uri())},
                                         str(lockdir / "lock"), str(lockdir)], capture_output=True, text=True, timeout=60, check=True).stdout)
        check(got == {"live": False, "kept": True, "dead": True, "gone": True, "leftovers": 0}, f"race-safe stale break: {got}")

        # Safety fix 3: an edit during the run is never overwritten; the original is kept beside it.
        done = run_flip(node, root, fake, root / "edit.log", {"FAKE_MODE": "dead", "FAKE_EDIT": "1"})
        check(done.returncode == 4 and "NOT overwritten" in done.stderr, f"concurrent edit: {done.returncode} {done.stderr}")
        edited = spec.read_text()
        check("// formatter was here" in edited and 'not.toHaveText("Count: 0")' in edited, "the edited file is kept as is")
        copies = list(state.glob("conflict-a.spec.mjs-*.orig"))
        check(len(copies) == 1 and hashlib.sha256(copies[0].read_bytes()).hexdigest() == original,
              "the original bytes are kept as a conflict copy")
        check(not (state / "lock").exists(), "the lock is released after a conflict")


STATIC_REACH = r'''
import { staticReach } from %(flip)s;
process.stdout.write(JSON.stringify(staticReach(process.argv[1], process.argv.slice(2))));
'''

HELPER_FAKE = r'''#!/usr/bin/env node
// Fake playwright for the helper path: one test per selector (and per project in FAKE_PROJECTS
// unless --project narrows it). With NODE_V8_COVERAGE set it writes a coverage file in which the
// helper's function ran only for the lines in FAKE_ENTER (and only in FAKE_ENTER_PROJECT, if set).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const selectors = process.argv.slice(3).filter(a => a.startsWith("[")).map(s => s.replace(/^\[\\\\\/\]/, "").replace(/\\(.)/g, "$1"));
const projectArg = process.argv.includes("--project") ? process.argv[process.argv.indexOf("--project") + 1] : null;
const projects = projectArg ? [projectArg] : (process.env.FAKE_PROJECTS ? process.env.FAKE_PROJECTS.split(",") : [""]);
if (process.argv.includes("--list")) {
  const rel0 = selectors[0];
  process.stdout.write(JSON.stringify({ config: { rootDir: process.cwd() }, suites: [{ title: rel0, file: rel0, suites: [], specs: [
    { title: "calls the helper", file: rel0, line: 4, column: 1 }, { title: "also calls the helper", file: rel0, line: 8, column: 1 },
    { title: "never calls the helper", file: rel0, line: 12, column: 1 }] }] }));
  process.exit(0);
}
const enterProject = process.env.FAKE_ENTER_PROJECT || null;
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(selectors) + "\n");
const helper = path.resolve(process.env.FAKE_HELPER);
const text = fs.readFileSync(helper, "utf8");
const flipped = text.includes("not.toHaveText");
const entered = new Set((process.env.FAKE_ENTER || "").split(",").filter(Boolean).map(Number));
const enters = (line, project) => entered.has(line) && (!enterProject || project === enterProject);
const noDeps = process.argv.includes("--no-deps");
fs.appendFileSync(process.env.FAKE_LOG + ".flags", JSON.stringify({ noDeps, v8: Boolean(process.env.NODE_V8_COVERAGE) }) + "\n");
const extra = process.env.FAKE_SETUP && process.env.NODE_V8_COVERAGE && !noDeps
  ? [{ id: "setup", title: "auth setup", project: "setup", file: path.resolve("tests/auth.setup.ts"), line: 1, column: 1, retry: 0,
       status: "passed", expectedStatus: "passed", steps: [] }] : [];
const tests = selectors.flatMap(sel => projects.map(project => {
  const [rel, line] = sel.split(":");
  const steps = [];
  let status = "passed";
  if (flipped && enters(Number(line), project) && process.env.FAKE_MODE === "live") {
    const at = text.indexOf("toHaveText"), before = text.slice(0, at);
    steps.push({ category: "expect", title: "Expect", file: helper, line: before.split("\n").length,
      column: at - before.lastIndexOf("\n"), error: true, insideRetry: false });
    status = "failed";
  }
  if (process.env.FAKE_OTHER_STEP) steps.push({ category: "pw:api", title: "other method", file: helper, line: 1, column: 1, error: false, insideRetry: false });
  const titles = { 4: "calls the helper", 8: "also calls the helper", 12: "never calls the helper" };
  return { id: `${project}:${sel}`, title: `a.spec.ts > ${titles[Number(line)] ?? `t${line}`}`, project, file: path.resolve(rel), line: Number(line), column: 1, retry: 0,
    status, expectedStatus: "passed", steps };
})).concat(extra);
if (process.env.NODE_V8_COVERAGE) {
  const count = tests.some(t => enters(t.line, t.project)) || extra.length ? 1 : 0;
  fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
  fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}.json`), JSON.stringify({ result: [{
    url: pathToFileURL(helper).href, functions: [
      { functionName: "", ranges: [{ startOffset: 0, endOffset: text.length, count: 1 }] },
      { functionName: "check", ranges: [{ startOffset: text.indexOf("export async"), endOffset: text.length, count }] }] }] }));
}
const failed = tests.some(t => t.status !== "passed");
fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, JSON.stringify({ schema: "e2e-skills-rotten-green-playwright-v1",
  runStatus: failed ? "failed" : "passed", globalErrors: 0, tests }));
process.exit(failed ? 1 : 0);
'''

HELPER_SRC = '''import { expect } from "@playwright/test";

export async function check(page, enabled) {
  if (enabled) {
    await expect(page.getByRole("status")).toHaveText("Count: 0");
  }
}
'''

HELPER_SPEC = '''import { test } from "@playwright/test";
import { check } from "../pages";

test("calls the helper", async ({ page }) => {
  await check(page, false);
});

test("also calls the helper", async ({ page }) => {
  await check(page, false);
});

test("never calls the helper", async ({ page }) => {
  await page.goto("/");
});
'''


def real_path(path: Path) -> str:
    return os.path.realpath(path)


def test_helper_flip(node: str) -> None:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        (root / "pages").mkdir()
        (root / "tests").mkdir()
        (root / "pages/check.ts").write_text(HELPER_SRC)
        (root / "pages/index.ts").write_text('export { check } from "./check.js";\n')
        (root / "fixtures.ts").write_text('import { test as base } from "@playwright/test";\nimport { check } from "./pages/check";\n'
                                          'export const test = base.extend({ checked: async ({ page }, use) => { await check(page, true); await use(page); } });\n')
        spec = root / "tests/a.spec.ts"
        spec.write_text(HELPER_SPEC)
        fixture_spec = root / "tests/b.spec.ts"
        fixture_spec.write_text('import { test } from "../fixtures";\n\ntest("fixture test", async ({ checked }) => {});\n')
        hook_spec = root / "tests/c.spec.ts"
        hook_spec.write_text('import { test } from "@playwright/test";\nimport * as pages from "../pages/index";\n\n'
                             'test.beforeEach(async ({ page }) => { await pages.check(page, true); });\ntest("hooked", async () => {});\n')
        other = root / "tests/d.spec.ts"
        other.write_text('import { test } from "@playwright/test";\n\ntest("unrelated", async () => {});\n')
        reach = json.loads(subprocess.run([node, "--input-type=module", "-e", STATIC_REACH % {"flip": json.dumps(FLIPPER.as_uri())},
                                           str(root / "pages/check.ts"), str(spec), str(fixture_spec), str(hook_spec), str(other)],
                                          capture_output=True, text=True, timeout=60, check=True).stdout)
        got = sorted((Path(t["file"]).name, t["line"]) for t in reach)
        # Re-export with .js->.ts mapping and extensionless index; a fixture's `test`; a hook via a namespace import.
        check(got == [("a.spec.ts", 4), ("a.spec.ts", 8), ("b.spec.ts", 3), ("c.spec.ts", 5)], f"static reach: {got}")

        for extra in (fixture_spec, hook_spec, other):
            extra.unlink()
        # The scanner does not flag this parameter gate (a known recall gap), so the finding is
        # synthetic: the flip only needs the gate's span.
        start = HELPER_SRC.index("if (enabled)")
        end = HELPER_SRC.index("  }\n}") + 3
        (root / "scan.json").write_text(json.dumps({"schema": "e2e-skills-node-scan-v1", "findings": [
            {"patternId": "#5a", "severity": "P0", "file": str(root / "pages/check.ts"), "line": 4, "column": 3,
             "start": start, "end": end}]}))
        fake = root / "fake.mjs"
        fake.write_text(HELPER_FAKE)
        fake.chmod(0o755)
        original = hashlib.sha256((root / "pages/check.ts").read_bytes()).hexdigest()
        for enter, mode, expected, still in (("4", "dead", "flipped-still-passes", ["a.spec.ts > calls the helper"]),
                                             ("4,8", "live", "flipped-fails-as-expected", None),
                                             ("", "dead", "not-reached", None)):
            log = root / f"helper-{mode}-{enter}.log"
            env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(log), "FAKE_HELPER": str(root / "pages/check.ts"),
                   "FAKE_ENTER": enter, "FAKE_MODE": mode}
            done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake)],
                                  capture_output=True, text=True, timeout=120, env=env)
            check(done.returncode == 0, f"helper flip ran: {done.stderr}")
            rows = [c for c in json.loads(done.stdout)["candidates"] if c["file"].endswith("check.ts")]
            check(all(c["flip"] == expected for c in rows), f"helper {enter}/{mode}: {[(c['flip'], c['reason']) for c in rows]}")
            runs = [json.loads(line) for line in log.read_text().splitlines()]
            check(runs[:2] == [["tests/a.spec.ts:4"], ["tests/a.spec.ts:8"]], f"each candidate test runs alone first: {runs}")
            if expected != "not-reached":
                entered = [f"tests/a.spec.ts:{line}" for line in enter.split(",")]
                check(runs[2] == entered and runs[3] == entered, f"only V8-proven tests are flipped and gate-flipped: {runs}")
            if still:
                check(rows[0]["stillPassingTests"] == still and rows[0]["candidateTests"] == 2, f"still-passing tests listed: {rows[0]}")
            check(hashlib.sha256((root / "pages/check.ts").read_bytes()).hexdigest() == original, "helper restored")

        # Codex C4: reach is keyed by project. The helper runs only in chromium; firefox passes the
        # flip without reaching it, so it must not turn a live chromium result into "still passes".
        log = root / "helper-projects.log"
        env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(log), "FAKE_HELPER": str(root / "pages/check.ts"),
               "FAKE_ENTER": "4", "FAKE_MODE": "live", "FAKE_PROJECTS": "chromium,firefox", "FAKE_ENTER_PROJECT": "chromium"}
        done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake)],
                              capture_output=True, text=True, timeout=120, env=env)
        check(done.returncode == 0, f"multi-project helper flip ran: {done.stderr}")
        rows = [c for c in json.loads(done.stdout)["candidates"] if c["file"].endswith("check.ts")]
        check(all(c["flip"] == "flipped-fails-as-expected" for c in rows), f"per-project reach: {[(c['flip'], c['reason'], c.get('perTest')) for c in rows]}")
        check(rows[0]["reachedTests"] == [f"chromium|{real_path(root / 'tests/a.spec.ts')}:4"], f"reach keyed by project: {rows[0]['reachedTests']}")

        # Codex N6: a setup dependency that runs in the same proving run makes V8 attribution
        # ambiguous, so no test is proven to reach the helper (here the setup "calls" it).
        env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(root / "helper-setup.log"), "FAKE_HELPER": str(root / "pages/check.ts"),
               "FAKE_ENTER": "", "FAKE_MODE": "dead", "FAKE_SETUP": "1"}
        done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake)],
                              capture_output=True, text=True, timeout=120, env=env)
        rows = [c for c in json.loads(done.stdout)["candidates"] if c["file"].endswith("check.ts")]
        check(all(c["flip"] == "not-reached" for c in rows), f"setup-dependency V8 is not reach: {[(c['flip'], c['reason']) for c in rows]}")
        flags = [json.loads(line) for line in (root / "helper-setup.log.flags").read_text().splitlines()]
        check({"noDeps": True, "v8": True} in flags, f"the ambiguous proof is re-run with --no-deps: {flags}")
        # Job8 N6: with a setup project, a test that DOES enter the helper is proven by the --no-deps
        # attribution run instead of always ending not-reached.
        env = {**env, "FAKE_LOG": str(root / "helper-setup2.log"), "FAKE_ENTER": "4"}
        done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake)],
                              capture_output=True, text=True, timeout=120, env=env)
        rows = [c for c in json.loads(done.stdout)["candidates"] if c["file"].endswith("check.ts")]
        check(all(c["flip"] == "flipped-still-passes" for c in rows) and rows[0]["stillPassingTests"] == ["a.spec.ts > calls the helper"],
              f"setup project no longer blocks reach: {[(c['flip'], c['reason']) for c in rows]}")

        # Codex P1: rotten-green says t4 reached the helper, but the fresh run only steps in ANOTHER
        # function of the same file: that is not reach, so a passing flip is not "still passes".
        helper_text = HELPER_SRC
        inside = helper_text[: helper_text.index("if (enabled)")].count("\n") + 1
        steps_file = root / "steps.json"
        steps_file.write_text(json.dumps({"schema": "e2e-skills-rotten-green-playwright-v1", "tests": [
            {"id": "t", "title": "a.spec.ts > calls the helper", "project": "", "file": str(spec), "line": 4, "column": 1, "retry": 0, "status": "passed",
             "expectedStatus": "passed", "steps": [{"category": "pw:api", "title": "inside", "file": str(root / "pages/check.ts"),
                                                    "line": inside, "column": 3, "error": False, "insideRetry": False}]}]}))
        env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(root / "helper-p1.log"), "FAKE_HELPER": str(root / "pages/check.ts"),
               "FAKE_ENTER": "", "FAKE_MODE": "dead", "FAKE_OTHER_STEP": "1"}
        done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--steps", str(steps_file), "--cwd", str(root),
                               "--playwright", str(fake)], capture_output=True, text=True, timeout=120, env=env)
        check(done.returncode == 0, f"P1 run: {done.stderr}")
        rows = [c for c in json.loads(done.stdout)["candidates"] if c["file"].endswith("check.ts")]
        check(all(c["flip"] == "not-reached" for c in rows), f"stale reach is not re-proven: {[(c['flip'], c['reason']) for c in rows]}")


def test_portable_typescript(node: str) -> None:
    vendored = ROOT / "skills/e2e-reviewer/scripts/scanner/vendor/typescript/typescript.cjs"
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        tool = root / "tool"
        tool.mkdir()
        for name in ("match.mjs", "flip.mjs", "playwright-reporter.mjs"):
            (tool / name).write_bytes((ROOT / "scripts/rotten-green" / name).read_bytes())
        (root / "scan.json").write_text(json.dumps({"schema": "e2e-skills-node-scan-v1", "findings": [
            {"patternId": "#5a", "severity": "P0", "file": str(root / "a.spec.mjs"), "line": 1, "column": 1, "start": 0, "end": 9}]}))
        (root / "a.spec.mjs").write_text("if (x) {}\n")
        (root / "steps.json").write_text(json.dumps({"schema": "e2e-skills-rotten-green-playwright-v1", "tests": []}))
        base = ["--scan", str(root / "scan.json"), "--steps", str(root / "steps.json")]
        clean = {"PATH": "/usr/bin:/bin", "HOME": str(root)}
        missing = subprocess.run([node, str(tool / "match.mjs"), *base], cwd=root, capture_output=True, text=True, timeout=60, env=clean)
        check(missing.returncode == 2 and "--typescript" in missing.stderr, f"copied tool without a parser fails clearly: {missing.stderr}")
        flag = subprocess.run([node, str(tool / "match.mjs"), *base, "--typescript", str(vendored)],
                              cwd=root, capture_output=True, text=True, timeout=60, env=clean)
        check(flag.returncode == 0 and json.loads(flag.stdout)["candidates"][0]["classification"] == "not-covered",
              f"--typescript works outside the repository: {flag.stderr}")
        env = subprocess.run([node, str(tool / "match.mjs"), *base], cwd=root, capture_output=True, text=True, timeout=60,
                             env={**clean, "E2E_SKILLS_TYPESCRIPT": str(vendored)})
        check(env.returncode == 0, f"E2E_SKILLS_TYPESCRIPT works outside the repository: {env.stderr}")
        installed = root / ".claude/skills/e2e-reviewer/scripts/scanner/vendor/typescript"
        installed.mkdir(parents=True)
        (installed / "typescript.cjs").write_bytes(vendored.read_bytes())
        home = subprocess.run([node, str(tool / "match.mjs"), *base], cwd=root, capture_output=True, text=True, timeout=60, env=clean)
        check(home.returncode == 0, f"an installed e2e-reviewer skill's parser is found: {home.stderr}")


def test_cases() -> None:
    done = subprocess.run([sys.executable, str(RUNNER), "--validate-only"], capture_output=True, text=True, timeout=60)
    check(done.returncode == 0, f"fixture cases validate: {done.stderr}")
    spec = importlib.util.spec_from_file_location("rotten_green_runner", RUNNER)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    broken = [dict(case) for case in module.load_cases()]
    broken[0] = dict(broken[0], expect=[dict(broken[0]["expect"][0], at="no such text")])
    check(module.validate(broken), "validation rejects a missing anchor")


def main() -> None:
    node = node_binary()
    test_reporter(node)
    test_matcher(node)
    test_flip(node)
    test_helper_flip(node)
    test_portable_typescript(node)
    test_cases()
    print("test-rotten-green: OK")


if __name__ == "__main__":
    main()
