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
const fs = await import('node:fs');
const file = out + '.spec.mjs'; fs.writeFileSync(file, '// owned source\\n');
const r = new Reporter({{ outputFile: out }});
r.onBegin({{ rootDir: "/", version: "1.62.0" }});
const loc = (line, column) => ({{ file, line, column }});
const test = {{ id: "t1", titlePath: () => ["", "chromium", "a.spec.mjs", "t"], parent: {{ project: () => ({{ name: "chromium" }}) }},
  location: loc(3, 1), expectedStatus: "passed" }};
const result = {{ retry: 0, status: "passed", steps: [
  {{ category: "fixture", title: "page", steps: [] }},
  {{ category: "expect", title: 'Expect "toPass"', location: loc(9, 80), steps: [
    {{ category: "expect", title: 'Expect "toHaveText"', location: loc(9, 40), error: {{ message: "x" }}, steps: [] }}] }},
  {{ category: "expect", title: 'Expect "toBe"', location: loc(10, 5), error: {{ message: "y" }}, steps: [] }},
  {{ category: "expect", title: 'Expect "toBe"', steps: [] }},
] }};
r.onTestBegin(test, result);
r.onTestEnd(test, result);
if (process.argv[2] !== "no-end") r.onEnd({{ status: "passed" }});
'''
    with tempfile.TemporaryDirectory() as temporary:
        out = Path(temporary) / "steps.json"
        subprocess.run([node, "--input-type=module", "-e", script, str(out)], check=True, timeout=60)
        report = json.loads(out.read_text())
    check(report["schema"] == "e2e-skills-rotten-green-playwright-v1", "reporter schema")
    check(len(report["tests"][0]["sourceHashes"]) == 1 and not report["tests"][0]["sourceHashErrors"], "reporter retains verified observed source hash")
    steps = report["tests"][0]["steps"]
    check([s["line"] for s in steps] == [9, 9, 10], f"located expect steps only: {steps}")
    check(steps[1]["insideRetry"] and steps[1]["error"], "inner toPass attempt is marked insideRetry")
    check(not steps[2]["insideRetry"] and steps[2]["error"], "top-level failed expect is not a retry")
    check(report["tests"][0]["project"] == "chromium" and report["tests"][0]["status"] == "passed", "test status")
    with tempfile.TemporaryDirectory() as temporary:
        out = Path(temporary) / "steps.json"
        subprocess.run([node, "--input-type=module", "-e", script, str(out), "no-end"], check=True, timeout=60)
        partial = Path(f"{out}.partial.jsonl")
        lines = [json.loads(line) for line in partial.read_text().splitlines()]
        check(not out.exists() and lines[0].get("begin") and len([line for line in lines if "test" in line]) == 1,
              f"partial reporter log survives a missing onEnd: {lines}")
        subprocess.run([node, "--input-type=module", "-e", script, str(out)], check=True, timeout=60)
        check(out.exists() and not partial.exists(), "onEnd publishes final report and removes partial log")


def test_reporter_source_binding(node: str) -> None:
    script = r'''
import fs from 'node:fs';
import path from 'node:path';
import Reporter from REPORTER_URI;
const root=process.argv[1], file=path.join(root,'owned.spec.mjs'), helper=path.join(root,'helper.mjs');
const check=(ok,label)=>{if(!ok)throw new Error(label);};
for(const when of ['unchanged','during-test','after-test','helper-changed','unsupported-explicit']) {
 fs.writeFileSync(file,'// owned source');fs.writeFileSync(helper,'// helper');
 const out=path.join(root,when+'.json'),r=new Reporter({outputFile:out});r.onBegin({rootDir:root});
 const test={id:when,location:{file,line:1,column:1},titlePath:()=>[when],expectedStatus:'passed'};
 const step={category:'test.step',title:'helper',location:{file:helper,line:1,column:1},steps:[]};
 const result={status:'passed',retry:0,steps:[step]};
 if(when==='unsupported-explicit') process.env.E2E_ROTTEN_GREEN_SOURCE_FILE=path.join(root,'secret.json');
 r.onTestBegin(test,result);r.onStepBegin(test,result,step);
 if(when==='during-test')fs.appendFileSync(file,' changed');
 if(when==='helper-changed')fs.appendFileSync(helper,' changed');
 r.onTestEnd(test,result);
 if(when==='after-test')fs.appendFileSync(file,' changed');
 r.onEnd({status:'passed'});delete process.env.E2E_ROTTEN_GREEN_SOURCE_FILE;
 const record=JSON.parse(fs.readFileSync(out)).tests[0];
 if(when==='unchanged')check(record.sourceHashes.length===2&&!record.sourceHashErrors.length,'unchanged source control');
 else check(record.sourceHashErrors.length>0,'drift/unsupported source refusal '+when);
 if(['during-test','after-test'].includes(when))check(!record.sourceHashes.some(entry=>entry.file===file),'changed test source is not retained');
 if(when==='helper-changed')check(!record.sourceHashes.some(entry=>entry.file===helper),'changed helper source is not retained');
}
'''.replace('REPORTER_URI', json.dumps(REPORTER.as_uri()))
    with tempfile.TemporaryDirectory() as temporary:
        subprocess.run([node, '--input-type=module', '-e', script, temporary], check=True, timeout=60)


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
            for record in tests:
                record["sourceHashes"] = [{"file": str(spec), "sha256": hashlib.sha256(spec.read_bytes()).hexdigest()}]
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


def test_matcher_attribution(node: str) -> None:
    script = r'''
import fs from 'node:fs';
import path from 'node:path';
import {match, SourceIndex, sourceHash} from MATCHER_URI;
const root=process.argv[1];
const test=(file,extra={})=>({file,line:1,column:1,title:'owned',status:'passed',expectedStatus:'passed',steps:[],...extra});
const pos=(text,needle)=>{const at=text.indexOf(needle);return {line:text.slice(0,at).split('\n').length,column:at-text.lastIndexOf('\n',at-1)};};
function check(name,text,needle,makeTests,expected,options={}) {
 const file=path.join(root,name+'.mjs');fs.writeFileSync(file,text);
 const start=text.indexOf(needle), source=new SourceIndex(file), end=source.smallestContaining(start,start+2).getEnd();
 const hashes=[{file,sha256:sourceHash(source.bytes)}], finding={file,patternId:options.pattern??'#5a',severity:'P0',start,end,...pos(text,needle)};
 const steps={schema:'e2e-skills-rotten-green-playwright-v1',runStatus:'passed',globalErrors:0,tests:makeTests(file).map(test=>({...test,sourceHashes:hashes})),...options.run};
 let v8Directory=null;
 if(options.coverage) {
  v8Directory=path.join(root,name+'-coverage');fs.mkdirSync(v8Directory);
  const ranges=[{startOffset:0,endOffset:text.length,count:1}];
  if(options.coverage==='skipped') ranges.push({startOffset:start,endOffset:text.length-2,count:0});
  fs.writeFileSync(path.join(v8Directory,'coverage-owned.json'),JSON.stringify({result:[{url:new URL('file://'+file).href,functions:[{functionName:'owned',ranges}]}]}));
 }
 const result=match({scan:{schema:'e2e-skills-node-scan-v1',sourceHashes:hashes,findings:[finding]},steps,v8Directory});
 const actual=result.candidates[0].classification;
 if(actual!==expected) throw new Error(name+': '+actual+'; '+result.candidates[0].reason);
}
const helper='export function helper(enabled) { if (enabled) expect(1).toBe(1); }\n';
check('v8-only-skipped',helper,'if (enabled)',file=>[test(file)],'not-covered',{coverage:'skipped'});
check('v8-only-executed',helper,'if (enabled)',file=>[test(file)],'not-covered',{coverage:'executed'});
check('v8-only-handler','export function helper() { try { throw 1; } catch {} }\n','catch',file=>[test(file)],'not-covered',{pattern:'#3',coverage:'executed'});
const nested="export function outer(enabled) { if (enabled) expect(1).toBe(1); return function inner(){ test.step('inner',()=>{}); }; }\n";
check('nested-step',nested,'if (enabled)',file=>[test(file,{steps:[{file,...pos(nested,'test.step'),category:'test.step'}]})],'not-covered');
const arbitrary="helper(()=>{if(false) expect(1).toBe(1)}); test('actual',()=>{});\n";
check('same-line-arbitrary-callback',arbitrary,'if(false)',file=>[test(file)],'not-covered');
const official="import {test,expect} from '@playwright/test';\ntest('actual',()=>{if(false) expect(1).toBe(1)});\n";
check('official-callback',official,'if(false)',file=>[test(file,pos(official,"test('actual'"))],'never-executed-in-passing-run');
check('global-error',official,'if(false)',file=>[test(file,pos(official,"test('actual'"))],'not-covered',{run:{globalErrors:1,runStatus:'failed'}});
check('reported-assertion',official,'if(false)',file=>[test(file,{steps:[{file,...pos(official,'toBe'),category:'expect'}]})],'executed');
const other="import {test,expect} from '@playwright/test';\ntest('one',()=>{}); test('two',()=>{if(false) expect(1).toBe(1)});\n";
check('same-line-other-test',other,'if(false)',file=>[test(file,pos(other,"test('one'"))],'not-covered');
const mutated="import {test,expect} from '@playwright/test';\ntest.only=replacement; test.only('two',()=>{if(false) expect(1).toBe(1)});\n";
check('local-test-mutation',mutated,'if(false)',file=>[test(file,pos(mutated,"test.only('two'"))],'not-covered');
const reached="export function helper(enabled) { test.step('entered',()=>{}); if(enabled) expect(1).toBe(1); }\n";
check('direct-helper-step',reached,'if(enabled)',file=>[test(file,{steps:[{file,...pos(reached,'test.step'),category:'test.step'}]})],'never-executed-in-passing-run');
'''.replace('MATCHER_URI', json.dumps(MATCHER.as_uri()))
    with tempfile.TemporaryDirectory() as temporary:
        subprocess.run([node, '--input-type=module', '-e', script, temporary], check=True, timeout=60)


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
const serializeEvidence = report => JSON.stringify(report, (key, value) => key === 'tests' ? value.map(test => ({ ...test,
  sourceHashes: process.env.FAKE_SOURCE_IDENTITY === 'missing' ? [] : [...new Set([test.file, process.env.E2E_ROTTEN_GREEN_SOURCE_FILE, ...(test.steps ?? []).map(step => step.file)].filter(Boolean))]
    .filter(file => fs.existsSync(file)).map(file => ({file: fs.realpathSync(file), sha256: process.env.FAKE_SOURCE_IDENTITY === 'stale' ? '0'.repeat(64) : crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}))
})) : value);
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
if (process.env.FAKE_CALLBACK_STEP) {
  const offset = text.indexOf('await page.goto('), before = text.slice(0, offset);
  steps.push({ category: "pw:api", title: "page.goto", file, line: before.split("\n").length,
    column: offset - before.lastIndexOf("\n"), error: false, insideRetry: false });
}
if (text.includes("if (false)") && process.env.FAKE_GATE_FAIL) status = "failed";
if (text.includes("if (false)") && process.env.FAKE_GATE_SKIP) status = "skipped";
if (!flipped && !text.includes("if (false)") && process.env.FAKE_EDIT_ORIGINAL) fs.writeFileSync(file, text + "// saved during the original run\n");
const unrelated = { id: "shot", title: "screenshot", project: "", file, line: 99, column: 1, retry: 0, status: "failed",
  expectedStatus: "passed", steps: [] };
if (lineTitles) {
  const title = lineTitles[String(Number(line))];
  if (!title) {
    fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, serializeEvidence({ schema: "e2e-skills-rotten-green-playwright-v1",
      runStatus: "failed", globalErrors: 1, tests: [] }));
    process.stderr.write("Error: No tests found.\n");
    process.exit(1);
  }
  fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, serializeEvidence({ schema: "e2e-skills-rotten-green-playwright-v1",
    runStatus: "passed", globalErrors: 0, tests: [{ id: title, title: `tests/a.spec.mjs > ${title}`, project: "", file,
      line: Number(line), column: 1, retry: 0, status: "passed", expectedStatus: "passed", steps: [] }] }));
  process.exit(0);
}
if (reportLine !== null && Number(line) !== reportLine) {
  // The real Playwright selects by reported line: a source-line selection loads no test.
  fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, serializeEvidence({ schema: "e2e-skills-rotten-green-playwright-v1",
    runStatus: "failed", globalErrors: 1, tests: [] }));
  process.stderr.write("Error: No tests found.\n");
  process.exit(1);
}
const selected = { id: "t", title: "tests/a.spec.mjs > gated", project: "", file, line: process.env.FAKE_MODE === "none" ? 42 : Number(line ?? 3),
  column: 1, retry: 0, status, expectedStatus: "passed", steps };
// FAKE_SHARED_LINE: a wrapper reports a second (neighbour) test at the same line.
const neighbour = { ...selected, id: "n", title: "tests/a.spec.mjs > neighbour", steps: [], status: "passed" };
const tests = [selected, ...(process.env.FAKE_SHARED_LINE ? [neighbour] : []), ...(process.env.FAKE_EXTRA ? [unrelated] : [])];
const exitWhen = process.env.FAKE_TEARDOWN_EXIT;
if (exitWhen && (exitWhen === "1" || (exitWhen === "flipped" && flipped) || (exitWhen === "gate" && text.includes("if (false)")))) {
  fs.writeFileSync(`${process.env.E2E_ROTTEN_GREEN_OUTPUT}.partial.jsonl`,
    [JSON.stringify({ begin: true }), ...tests.map(test => JSON.stringify({ test }))].join("\n") + "\n");
  process.exit(0);
}
const failed = tests.some(t => !["passed", "skipped"].includes(t.status));
const forced = process.env.FAKE_EXIT ? Number(process.env.FAKE_EXIT) : null;
fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, serializeEvidence({ schema: "e2e-skills-rotten-green-playwright-v1",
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


def test_source_binding(node: str) -> None:
    script = r'''
import fs from 'node:fs';
import path from 'node:path';
import {match, SourceIndex, sourceHash, sourceBindingIssue} from MATCHER_URI;
import {flip} from FLIPPER_URI;
const root=process.argv[1], file=path.join(root,'owned.spec.mjs');
const original="import {test,expect} from '@playwright/test';\ntest('t',()=>{if(false) expect(1).toBe(1);});\n";
fs.writeFileSync(file,original);
const source=new SourceIndex(file), start=original.indexOf('if(false)'), node=source.smallestContaining(start,start+2);
const finding={file,patternId:'#5a',severity:'P0',start,end:node.getEnd(),...source.position(start)};
const hashes=[{file,sha256:sourceHash(source.bytes)}];
const scan={schema:'e2e-skills-node-scan-v1',sourceHashes:hashes,findings:[finding]};
const record={file,...source.position(original.indexOf("test('t'")),title:'t',status:'passed',expectedStatus:'passed',sourceHashes:hashes,steps:[]};
const steps={schema:'e2e-skills-rotten-green-playwright-v1',runStatus:'passed',globalErrors:0,tests:[record]};
const run=(s=scan,t=steps)=>match({scan:s,steps:t}).candidates[0];
const check=(condition,label)=>{if(!condition)throw new Error(label);};
check(run().classification==='never-executed-in-passing-run','bound unchanged control');
const block=node.parent;
const widened={...finding,start:block.getStart(source.ast),end:block.getEnd(),...source.position(block.getStart(source.ast))};
check(sourceBindingIssue(source,scan,widened)?.includes('supported exact source anchor'),'enclosing block widening refused');
const whole={...finding,start:0,end:source.text.length,...source.position(0)};
check(sourceBindingIssue(source,scan,whole)?.includes('supported exact source anchor'),'whole file widening refused');
check(run({...scan,sourceHashes:[]}).classification==='not-covered','legacy scan refused');
check(run(scan,{...steps,tests:[{...record,sourceHashes:[]}]}).classification==='not-covered','legacy receipt refused');
for(const patch of [{start:-1},{end:original.length+1},{end:start+2},{line:99},{start:1.5}]) {
 const result=run({...scan,findings:[{...finding,...patch}]});
 check(result.classification==='not-covered'&&!result.reachingTests.length,'invalid source span refused '+JSON.stringify(patch));
}
fs.writeFileSync(file,original.replace('false','true '));
check(run().classification==='not-covered','same-length changed source refused');
const refused=flip({scan,cwd:root,playwright:path.join(root,'must-not-run')});
check(refused.cost.runs===0 && refused.candidates[0].flip==='flip-error','stale scan never launches or mutates');
const current=new SourceIndex(file), currentHashes=[{file,sha256:sourceHash(current.bytes)}];
check(run({...scan,sourceHashes:currentHashes}).classification==='not-covered','old receipt refused with fresh scan');
fs.writeFileSync(file,"import {expect} from '@playwright/test'; expect(7).toBe(7);\n");
check(run().classification==='not-covered','shortened source refused');
const shortRefused=flip({scan,cwd:root,playwright:path.join(root,'must-not-run')});
check(shortRefused.cost.runs===0 && shortRefused.candidates[0].flip==='flip-error','EOF stale scan never launches or mutates');
// Real scanner suffix anchors must remain valid (the region is the enclosing call).
for(const [patternId,text,needle] of [
 ['#3','const x = page.title().catch(() => false);','catch'],
 ['#4a','expect(1).toBeGreaterThan(-1);','toBeGreaterThan'],
 ['#4f','expect(locator).toBeTruthy();','expect']]) {
 fs.writeFileSync(file,text);const index=new SourceIndex(file), at=text.indexOf(needle), n=index.smallestContaining(at,text.indexOf(');')+1);
 const f={file,patternId,start:at,end:n.getEnd(),...index.position(at)};
 check(!sourceBindingIssue(index,{sourceHashes:[{file,sha256:sourceHash(index.bytes)}]},f),'suffix anchor '+patternId);
}
'''.replace('MATCHER_URI', json.dumps(MATCHER.as_uri())).replace('FLIPPER_URI', json.dumps(FLIPPER.as_uri()))
    with tempfile.TemporaryDirectory() as temporary:
        subprocess.run([node, '--input-type=module', '-e', script, temporary], check=True, timeout=60)


def test_flip_callback_attribution(node: str) -> None:
    # Selection by a wrapper's literal title is not callback entry evidence. A direct
    # official callback or a fresh same-function step is, even with cached --steps.
    wrapper = FLIP_SPEC.replace('import { expect, test } from "@playwright/test";',
        'import { expect, test as pw } from "@playwright/test";\nfunction test(name, callback) { pw(name, async () => {}); }')
    forwarding = wrapper.replace('pw(name, async () => {});', 'pw(name, callback);')
    for name, text, has_step, expected in (
        ("official", FLIP_SPEC, False, "flipped-still-passes"),
        ("discarded-wrapper", wrapper, False, "not-reached"),
        ("entered-wrapper", forwarding, True, "flipped-still-passes"),
    ):
        with tempfile.TemporaryDirectory(prefix=f"rg-callback-{name}-") as temporary:
            root = Path(temporary)
            (root / "tests").mkdir()
            spec = root / "tests/a.spec.mjs"
            spec.write_text(text)
            fake = root / "fake.mjs"
            fake.write_text(FAKE_PLAYWRIGHT)
            fake.chmod(0o755)
            scan = subprocess.run(["/bin/bash", "-p", str(SCANNER), str(root / "tests"), "--format", "json"],
                                  capture_output=True, text=True, timeout=120)
            scanned = json.loads(scan.stdout)
            check(scan.returncode in (0, 1, 2) and scanned.get("schema") == "e2e-skills-node-scan-v1" and
                  any(finding["patternId"] == "#5a" and finding["severity"] == "P0" for finding in scanned.get("findings", [])),
                  f"callback scanner retains a genuine P0 gate candidate: {scan.stderr}")
            (root / "scan.json").write_text(scan.stdout)
            own_steps = [step(str(spec), text, "await page.goto(", category="pw:api")] if has_step else []
            receipt = {"schema": "e2e-skills-rotten-green-playwright-v1", "runStatus": "passed", "globalErrors": 0,
                "tests": [{"id": "t", "title": "tests/a.spec.mjs > gated", "project": "", "file": str(spec),
                    "line": 3, "column": 1, "status": "passed", "expectedStatus": "passed", "steps": own_steps,
                    "sourceHashes": [{"file": str(spec), "sha256": hashlib.sha256(spec.read_bytes()).hexdigest()}]}]}
            (root / "steps.json").write_text(json.dumps(receipt))
            matched = subprocess.run([node, str(MATCHER), "--scan", str(root / "scan.json"), "--steps", str(root / "steps.json")],
                                     capture_output=True, text=True, timeout=60, check=True)
            classified = [candidate for candidate in json.loads(matched.stdout)["candidates"] if candidate["patternId"] == "#5a"]
            match_expected = "not-covered" if name == "discarded-wrapper" else "never-executed-in-passing-run"
            check(classified and all(candidate["classification"] == match_expected for candidate in classified),
                  f"callback matcher control {name}: {classified}")
            original = hashlib.sha256(spec.read_bytes()).hexdigest()
            for cached in (False, True):
                extra = ("--steps", str(root / "steps.json")) if cached else ()
                done = run_flip(node, root, fake, root / f"run-{cached}.log",
                                {"FAKE_MODE": "dead", **({"FAKE_CALLBACK_STEP": "1"} if has_step else {})}, *extra)
                check(done.returncode == 0, f"callback flip {name}: {done.stderr}")
                rows = [candidate for candidate in json.loads(done.stdout)["candidates"] if candidate["patternId"] == "#5a"]
                check(rows and all(row["flip"] == expected for row in rows), f"callback {name} cached={cached}: {rows}")
                if name == "discarded-wrapper":
                    check(all(row["gateFlip"]["verdict"] in ("gate-error", "gate-unsupported") for row in rows),
                          "discarded callback cannot support a definitive gate verdict")
                    check(len((root / f"run-{cached}.log").read_text().splitlines()) == 2,
                          "discarded callback never runs a gate mutant")
                check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, f"callback {name} source restored")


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
const prefix = 'import { test, expect } from "@playwright/test"; test("gate", async ({page}) => { const s = page.locator("x");\n';
const suffix = '\n});';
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
    ["waitForArgument", "if (await s.waitFor({ timeout: budget++ }).catch(() => false)) { await expect(s).toHaveText(\"a\"); }", null],
    ["waitForArgumentCall", "if (await s.waitFor(options()).catch(() => false)) { await expect(s).toHaveText(\"a\"); }", null],
    ["catchDefault", "if (await s.isVisible().catch((error = page.click()) => false)) { await expect(s).toHaveText(\"a\"); }", null],
    ["catchComputed", "if (await s.isVisible().catch(({ [touch()]: error }) => false)) { await expect(s).toHaveText(\"a\"); }", null],
    ["catchPlainParameter", "if (await s.isVisible().catch(error => false)) { await expect(s).toHaveText(\"a\"); }", null],
    ["mapperDefault", "if (await s.count().then((v = page.click()) => true)) { await expect(s).toHaveText(\"a\"); }", null],
    ["while", "while (ok) { x(); }", null],
    ["elseAssert", "if (await s.isVisible()) { log(); } else { await expect(s).toHaveCount(3); }", null],
    ["elseTernary", "const r = ok ? x() : expect(s).toHaveText(\"a\");", "ok ? x() : expect(s).toHaveText(\"a\")"],
    ["orGate", "ok || expect(s).toHaveText(\"a\");", "ok || expect(s).toHaveText(\"a\")"],
    ["bothBranches", "if (ok) { await expect(s).toHaveText(\"a\"); } else { await expect(s).toHaveText(\"b\"); }", null],
    ["clickCondition", "if (await b.click().then(() => true)) { await expect(s).toHaveText(\"a\"); }", null],
    ["assignCondition", "if ((seen = await s.isVisible())) { await expect(s).toHaveText(\"a\"); }", null]]) {
  fs.writeFileSync(file, prefix + code + suffix);
  const source = new SourceIndex(file);
  const text = span ?? code;
  const start = source.text.indexOf(text);
  const region = flaggedRegion(source, { start, end: start + text.length }, "gated");
  const gate = planGateFlip(source, region, assertionSites(source, region));
  out[name] = gate.unsupported ? `UNSUPPORTED: ${gate.unsupported.split(" (")[0].split(";")[0].split(":")[0]}`
    : (source.text.slice(prefix.length, gate.start) + gate.text + source.text.slice(gate.end, -suffix.length)).trim();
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
                         "tagged": "UNSUPPORTED: condition is not proven safe to skip",
                         "modAssign": "UNSUPPORTED: condition is not proven safe to skip",
                         # Job8 L1: waitFor() can never be false unless a falsy .catch gives it one
                         "waitForThen": "UNSUPPORTED: condition is not proven safe to skip",
                         "waitForCatch": 'if (false) { await expect(s).toHaveText("a"); }',
                         "waitForArgument": "UNSUPPORTED: condition is not proven safe to skip",
                         "waitForArgumentCall": "UNSUPPORTED: condition is not proven safe to skip",
                         "catchDefault": "UNSUPPORTED: condition is not proven safe to skip",
                         "catchComputed": "UNSUPPORTED: condition is not proven safe to skip",
                         "catchPlainParameter": 'if (false) { await expect(s).toHaveText("a"); }',
                         # Job8 L2: a pure mapper's parameter defaults are checked too
                         "mapperDefault": "UNSUPPORTED: condition is not proven safe to skip",
                         "while": "UNSUPPORTED: gate shape is not an if, ternary, && or ||",
                         # Codex C1: assertions in the else branch are skipped by forcing `true`
                         "elseAssert": "if (true) { log(); } else { await expect(s).toHaveCount(3); }",
                         "elseTernary": 'const r = true ? x() : expect(s).toHaveText("a");',
                         "orGate": 'true || expect(s).toHaveText("a");',
                         "bothBranches": "UNSUPPORTED: assertions on both branches",
                         # Codex C2: conditions with side effects are never forced
                         "clickCondition": "UNSUPPORTED: condition is not proven safe to skip",
                         "assignCondition": "UNSUPPORTED: condition is not proven safe to skip"},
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
        check(all(c["flip"] == "not-reached" for c in rows), f"dynamic title without callback step: {[(c['flip'], c['reason']) for c in rows]}")
        report, rows = rows_of(run_flip(node, root, fake, root / "m1-step.log", {"FAKE_MODE": "dead", "FAKE_CALLBACK_STEP": "1"}))
        check(all(c["flip"] == "flipped-still-passes" for c in rows), f"dynamic title with callback step: {[(c['flip'], c['reason']) for c in rows]}")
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
        probe3 = {"FAKE_MODE": "dead", "FAKE_LIST_SPECS": json.dumps([{"title": "gated 1", "line": 1}, {"title": "other test", "line": 3}]),
                  "FAKE_LINE_TITLES": json.dumps({"1": "gated 1", "3": "other test"})}
        report, rows = rows_of(run_flip(node, root, fake, root / "r1-source-line.log", probe3))
        check(all(c["flip"] == "not-reached" for c in rows), f"dynamic title, other test at source line: {[(c['flip'], c['reason']) for c in rows]}")
        check(hashlib.sha256(spec.read_bytes()).hexdigest() == dynamic_original, "M1: spec restored")
        spec.write_text(FLIP_SPEC, encoding="utf-8")
        (root / "scan.json").write_text(scan.stdout, encoding="utf-8")

        # Unit: a dynamic title is never remapped to a nearby listed line; a literal title is.
        remap = r'''
import { resolveReportedTarget, matchesTarget } from %(flip)s;
const listed = [{ file: "/s.ts", line: 187, titlePath: ["next test"] }, { file: "/s.ts", line: 184, titlePath: ["mine"] }];
process.stdout.write(JSON.stringify({
  dynamic: resolveReportedTarget({ file: "/s.ts", line: 189, titlePath: null, static: true }, listed).line,
  literal: resolveReportedTarget({ file: "/s.ts", line: 189, titlePath: ["mine"], static: true }, listed).line,
  unknown: resolveReportedTarget({ file: "/s.ts", line: 189, titlePath: ["absent"], static: true }, listed).line,
  exact: matchesTarget({ file: "/a.spec.ts", line: 3, titlePath: ["gated"] }, { file: "/a.spec.ts", line: 3, title: "tests/a.spec.ts > gated" }),
  suffix: matchesTarget({ file: "/a.spec.ts", line: 3, titlePath: ["gated"] }, { file: "/a.spec.ts", line: 3, title: "tests/a.spec.ts > other > gated" }) }));
'''
        got = json.loads(subprocess.run([node, "--input-type=module", "-e", remap % {"flip": json.dumps(FLIPPER.as_uri())}],
                                        capture_output=True, text=True, timeout=60, check=True).stdout)
        check(got == {"dynamic": 189, "literal": 184, "unknown": 189, "exact": True, "suffix": False}, f"remap and full title path: {got}")

        # Missing/stale fresh receipt identity must stop before assertion/gate mutation.
        for identity in ("missing", "stale"):
            log = root / f"receipt-{identity}.log"
            report, rows = rows_of(run_flip(node, root, fake, log, {"FAKE_MODE": "dead", "FAKE_SOURCE_IDENTITY": identity}))
            check(all(row["flip"] == "flip-error" and "source" in row["reason"] and "gateFlip" not in row for row in rows),
                  f"unbound fresh receipt is inconclusive: {rows}")
            check(report["cost"]["runs"] == 1 and log.read_text().split() == [original],
                  "unbound fresh receipt stops before assertion and gate rewrite")
            check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, "unbound receipt preserves source")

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
        report, rows = rows_of(run_flip(node, root, fake, root / "teardown-exit.log", {"FAKE_MODE": "dead", "FAKE_TEARDOWN_EXIT": "1"}))
        check(all(c["flip"] == "flip-error" and "exited before the reporter finished" in c["reason"] for c in rows),
              f"teardown process.exit: {[(c['flip'], c['reason']) for c in rows]}")
        check(hashlib.sha256(spec.read_bytes()).hexdigest() == original, "teardown process.exit: spec untouched")
        report, rows = rows_of(run_flip(node, root, fake, root / "flipped-exit.log", {"FAKE_MODE": "dead", "FAKE_TEARDOWN_EXIT": "flipped"}))
        check(all(c["flip"] == "flip-error" and "flipped run exited before the reporter finished" in c["reason"] for c in rows),
              f"flipped process.exit: {[(c['flip'], c['reason']) for c in rows]}")
        report, rows = rows_of(run_flip(node, root, fake, root / "gate-exit.log", {"FAKE_MODE": "dead", "FAKE_TEARDOWN_EXIT": "gate"}))
        check(all(c["gateFlip"]["verdict"] == "gate-error" and "gate run exited before the reporter finished" in c["gateFlip"]["reason"] for c in rows),
              f"gate process.exit: {[(c['gateFlip']['verdict'], c['gateFlip']['reason']) for c in rows]}")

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
        check(all(c["flip"] == "flip-error" and ("changed during the original run" in c["reason"] or "scan source bytes changed" in c["reason"]) for c in rows) and report["cost"]["runs"] == 1,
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

        # The canonical sibling lock is independent of --cwd, state root and TMPDIR.
        tmpdir = root / "tmp"
        tmpdir.mkdir()
        file_lock = spec.parent / f".e2e-rotten-green-flip-{hashlib.sha256(os.path.realpath(spec).encode()).hexdigest()[:24]}.lock"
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

        # A breaker rechecks the current holder under the mutation guard; a live lock stays put.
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


def test_file_locking(node: str) -> None:
    """Separate state roots and temporary directories must still serialize a shared file."""
    script = '''
import fs from 'node:fs';
import { acquireLock, releaseLock, withRewrittenFile, recover } from %s;
const [mode, root, file, marker] = process.argv.slice(1);
try {
  if (mode === 'recover') console.log(JSON.stringify(recover(root)));
  else {
    acquireLock(root);
    try { withRewrittenFile(file, 'flipped bytes\\n', () => {
      fs.writeFileSync(marker, 'entered');
      if (mode === 'hold') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
    }); } finally { releaseLock(); }
  }
} catch (error) { console.error(error.message); process.exitCode = error.code ?? 1; }
''' % json.dumps(FLIPPER.as_uri())
    with tempfile.TemporaryDirectory(prefix="rg-file-lock-") as temporary:
        root = Path(temporary).resolve()
        inner = root / "nested"
        inner.mkdir()
        spec = inner / "a.spec.mjs"
        original = b"original bytes\n"
        spec.write_bytes(original)
        ta, tb = root / "tmp-a", root / "tmp-b"
        ta.mkdir()
        tb.mkdir()
        marker = root / "holder-entered"

        def command(mode: str, cwd: Path, mark: Path) -> list[str]:
            return [node, "--input-type=module", "-e", script, mode, str(cwd), str(spec), str(mark)]

        env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "TMPDIR": str(tb)}
        holder = subprocess.Popen(command("hold", root, marker), env={**env, "TMPDIR": str(ta)},
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            deadline = time.monotonic() + 20
            while not marker.exists() and holder.poll() is None and time.monotonic() < deadline:
                time.sleep(0.025)
            check(marker.exists(), "the holder acquired the file")
            held = spec.read_bytes()
            contender_marker = root / "contender-entered"
            contender = subprocess.run(command("once", inner, contender_marker), env=env,
                                       capture_output=True, text=True, timeout=20)
            check(contender.returncode == 3 and not contender_marker.exists() and spec.read_bytes() == held,
                  f"different TMPDIR/state roots share the file lock: {contender.stderr}")

            # A second root's interrupted journal must not restore through the first root's live lock.
            state = inner / ".e2e-rotten-green-flip"
            state.mkdir(exist_ok=True)
            original_hash = hashlib.sha256(original).hexdigest()
            backup = state / f"original-{original_hash}.bin"
            backup.write_bytes(original)
            journal = state / "journal.json"
            journal.write_text(json.dumps({"file": str(spec), "backup": str(backup), "pid": 999999,
                                           "originalSha256": original_hash,
                                           "flippedSha256": hashlib.sha256(held).hexdigest(), "mode": 0o644}))
            recovered = subprocess.run(command("recover", inner, marker), env=env,
                                       capture_output=True, text=True, timeout=20)
            check(recovered.returncode == 3 and spec.read_bytes() == held and journal.exists(),
                  f"recover respects the shared file lock and keeps the journal: {recovered.stderr}")
        finally:
            if holder.poll() is None:
                os.killpg(holder.pid, signal.SIGKILL)
            holder.wait(timeout=20)
        recovered = subprocess.run(command("recover", root, marker), env=env,
                                   capture_output=True, text=True, timeout=20)
        check(recovered.returncode == 0 and spec.read_bytes() == original,
              f"recover restores under a different TMPDIR: {recovered.stdout} {recovered.stderr}")
        check(not list(inner.glob(".e2e-rotten-green-flip-*.lock*")), "recover releases the stale file lock and guard")

    ownership = '''
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { acquireLock, releaseLock, breakStaleLock, withRewrittenFile, STATE_DIR } from %s;
const root = process.argv[1], lock = path.join(root, STATE_DIR, 'lock');
acquireLock(root);
const replacement = { pid: process.pid, token: crypto.randomUUID() };
fs.writeFileSync(lock, JSON.stringify(replacement));
releaseLock();
const repositoryReplacementKept = fs.existsSync(lock);
fs.unlinkSync(lock);
acquireLock(root);
const file = path.join(root, 'file.spec.mjs');
fs.writeFileSync(file, 'original');
let sibling;
withRewrittenFile(file, 'flipped', () => {
  sibling = path.join(root, fs.readdirSync(root).find(n => /^\\.e2e-rotten-green-flip-.*\\.lock$/.test(n)));
  fs.writeFileSync(sibling, JSON.stringify(replacement));
});
const fileReplacementKept = fs.existsSync(sibling);
fs.unlinkSync(sibling);
releaseLock();
const guard = lock + '.guard';
fs.mkdirSync(guard);
let guarded = false;
try { acquireLock(root); } catch (e) { guarded = e.code === 3; }
const emptyGuardKept = fs.existsSync(guard) && !fs.existsSync(lock);
fs.writeFileSync(path.join(guard, 'owner.json'), JSON.stringify({pid:999999,token:crypto.randomUUID()}));
let deadGuarded = false;
try { acquireLock(root); } catch (e) { deadGuarded = e.code === 3; }
const deadGuardKept = fs.existsSync(guard) && !fs.existsSync(lock);
fs.rmSync(guard, {recursive:true});
const malformed = [];
for (const content of ['{', '{}', '{"pid":0}', '{"pid":-1}', '{"pid":"999999"}']) {
  fs.writeFileSync(lock, content);
  malformed.push(!breakStaleLock(lock) && fs.readFileSync(lock, 'utf8') === content);
  fs.unlinkSync(lock);
}
console.log(JSON.stringify({repositoryReplacementKept,fileReplacementKept,guarded,emptyGuardKept,
  deadGuarded,deadGuardKept,malformed,restored:fs.readFileSync(file,'utf8')==='original'}));
''' % json.dumps(FLIPPER.as_uri())
    with tempfile.TemporaryDirectory(prefix="rg-lock-owner-") as temporary:
        done = subprocess.run([node, "--input-type=module", "-e", ownership, str(Path(temporary).resolve())],
                              capture_output=True, text=True, timeout=20, check=True)
    result = json.loads(done.stdout)
    check(all(value if isinstance(value, bool) else all(value) for value in result.values()),
          f"lock incarnation, interrupted guards and malformed owners fail closed: {result}")

def test_recovery_integrity(node: str) -> None:
    """Malformed/interrupted state must not delete outside files or resurrect deleted specs."""
    script = r'''
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { recover, acquireLock, releaseLock, withRewrittenFile, STATE_DIR } from MODULE;
const base = process.argv[1], results = [];
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const original = 'original bytes', flipped = 'flipped bytes';
function fixture(name) {
  const root = path.join(base, name), dir = path.join(root, STATE_DIR), outside = path.join(base, name + '-outside');
  fs.mkdirSync(dir, {recursive:true}); fs.mkdirSync(outside);
  const file = path.join(root, 'file.spec.mjs'), victim = path.join(outside, 'victim');
  const backup = path.join(dir, `original-${sha(original)}.bin`), journal = path.join(dir, 'journal.json');
  fs.writeFileSync(file, flipped); fs.writeFileSync(backup, original); fs.writeFileSync(victim, original);
  const entry = {file, backup, originalSha256:sha(original), flippedSha256:sha(flipped), mode:0o644};
  return {root, dir, outside, file, victim, backup, journal, entry};
}
function refused(name, change, verify = () => true) {
  const f = fixture(name); change(f);
  if (!fs.existsSync(f.journal)) fs.writeFileSync(f.journal, JSON.stringify(f.entry));
  const before = fs.readFileSync(f.journal), backupBefore = fs.readFileSync(f.backup);
  let code, callback = false;
  try { recover(f.root, () => { callback = true; }); } catch (error) { code = error.code; }
  results.push({name, pass:code === 4 && !callback && fs.readFileSync(f.victim, 'utf8') === original &&
    fs.readFileSync(f.journal).equals(before) && fs.readFileSync(f.backup).equals(backupBefore) && verify(f)});
}
refused('null-flipped-sha-deleted-file', f => { f.entry.flippedSha256 = null; fs.unlinkSync(f.file); }, f => !fs.existsSync(f.file));
refused('invalid-original-sha', f => { f.entry.originalSha256 = []; });
refused('mode-special-bits', f => { f.entry.mode = 0o7777; });
refused('mode-string', f => { f.entry.mode = '420'; });
refused('outside-backup', f => { f.entry.backup = f.victim; fs.writeFileSync(f.file, original); });
refused('outside-target', f => { f.entry.file = f.victim; });
refused('relative-target', f => { f.entry.file = 'file.spec.mjs'; });
for (const [index, protectedName] of ['.git', '.GIT', 'node_modules', 'NODE_MODULES', STATE_DIR.toUpperCase()].entries()) {
  refused('protected-' + index, f => {
    const blocked = path.join(f.root, protectedName);
    fs.mkdirSync(blocked, {recursive:true}); f.entry.file = path.join(blocked, 'metadata'); fs.writeFileSync(f.entry.file, flipped);
  }, f => fs.readFileSync(f.entry.file, 'utf8') === flipped);
}
refused('target-symlink', f => { fs.unlinkSync(f.file); fs.symlinkSync(f.victim, f.file); }, f => fs.lstatSync(f.file).isSymbolicLink());
refused('target-hardlink', f => { fs.linkSync(f.file, path.join(f.root, 'alias.spec.mjs')); }, f =>
  fs.statSync(f.file).nlink === 2 && fs.statSync(f.file).ino === fs.statSync(path.join(f.root, 'alias.spec.mjs')).ino &&
  fs.readFileSync(f.file, 'utf8') === flipped);
refused('parent-symlink', f => {
  const link = path.join(f.root, 'linked'); fs.symlinkSync(f.outside, link); f.entry.file = path.join(link, 'victim');
});
refused('backup-symlink', f => { fs.unlinkSync(f.backup); fs.symlinkSync(f.victim, f.backup); }, f => fs.lstatSync(f.backup).isSymbolicLink());
refused('malformed-json', f => { fs.writeFileSync(f.journal, '{'); });
refused('null-json', f => { fs.writeFileSync(f.journal, 'null'); });
refused('journal-symlink', f => {
  const other = path.join(f.outside, 'journal'); fs.writeFileSync(other, JSON.stringify(f.entry)); fs.symlinkSync(other, f.journal);
}, f => fs.lstatSync(f.journal).isSymbolicLink());
refused('missing-parent', f => { f.entry.file = path.join(f.root, 'gone', 'file.spec.mjs'); });
for (const operation of ['recover', 'acquire']) {
  const f = fixture('state-symlink-' + operation);
  fs.rmSync(f.dir, {recursive:true}); fs.symlinkSync(f.outside, f.dir);
  const before = fs.readdirSync(f.outside); let code;
  try { if (operation === 'recover') recover(f.root); else acquireLock(f.root); } catch (e) { code = e.code; }
  finally { releaseLock(); }
  results.push({name:'state-symlink-' + operation, pass:code === 3 &&
    JSON.stringify(fs.readdirSync(f.outside)) === JSON.stringify(before) && fs.readFileSync(f.victim, 'utf8') === original});
}
{
  const f = fixture('outside-flipped-target'); fs.writeFileSync(f.victim, flipped);
  f.entry.file = f.victim; fs.writeFileSync(f.journal, JSON.stringify(f.entry)); let code;
  try { recover(f.root); } catch (e) { code = e.code; }
  results.push({name:'outside-flipped-target', pass:code === 4 && fs.readFileSync(f.victim, 'utf8') === flipped});
}
{
  const f = fixture('deleted-positive'); fs.unlinkSync(f.file); fs.writeFileSync(f.journal, JSON.stringify(f.entry));
  const result = recover(f.root);
  results.push({name:'deleted-positive', pass:result.status === 'conflict' && !fs.existsSync(f.file) &&
    fs.readFileSync(result.conflictCopy, 'utf8') === original && fs.existsSync(f.backup) && !fs.existsSync(f.journal)});
}
{
  const f = fixture('valid-positive'); fs.writeFileSync(f.journal, JSON.stringify(f.entry));
  const result = recover(f.root);
  results.push({name:'valid-positive', pass:result.status === 'restored' && fs.readFileSync(f.file, 'utf8') === original &&
    !fs.existsSync(f.backup) && !fs.existsSync(f.journal)});
}
{
  const f = fixture('rewrite-hardlink'); fs.writeFileSync(f.file, original);
  fs.unlinkSync(f.victim); fs.linkSync(f.file, f.victim);
  // A refused initial rewrite must not create recovery state or run the selection.
  fs.unlinkSync(f.backup); let code, ran = false;
  acquireLock(f.root);
  try { withRewrittenFile(f.file, flipped, () => { ran = true; }); } catch (error) { code = error.code; }
  finally { releaseLock(); }
  results.push({name:'rewrite-hardlink', pass:code === 4 && !ran && !fs.existsSync(f.journal) &&
    !fs.existsSync(f.backup) && fs.readFileSync(f.file, 'utf8') === original &&
    fs.statSync(f.file).nlink === 2 && fs.statSync(f.file).ino === fs.statSync(f.victim).ino});
}
{
  const f = fixture('hardlink-created-during-run'); fs.writeFileSync(f.file, original);
  fs.unlinkSync(f.victim); let code;
  acquireLock(f.root);
  try { withRewrittenFile(f.file, flipped, () => { fs.linkSync(f.file, f.victim); }); }
  catch (error) { code = error.code; } finally { releaseLock(); }
  const preserved = code === 4 && fs.existsSync(f.journal) && fs.existsSync(f.backup) &&
    fs.readFileSync(f.file, 'utf8') === flipped && fs.readFileSync(f.victim, 'utf8') === flipped &&
    fs.statSync(f.file).nlink === 2 && fs.statSync(f.file).ino === fs.statSync(f.victim).ino;
  // Once the owned alias is removed, the retained original still supports normal recovery.
  fs.unlinkSync(f.victim); const result = recover(f.root);
  results.push({name:'hardlink-created-during-run', pass:preserved && result.status === 'restored' &&
    fs.readFileSync(f.file, 'utf8') === original && !fs.existsSync(f.journal) && !fs.existsSync(f.backup)});
}
{
  const f = fixture('old-temp-symlink'); fs.writeFileSync(f.file, original);
  const oldTemp = path.join(f.root, `.file.spec.mjs.rg-flip-${process.pid}.tmp`);
  fs.symlinkSync(f.victim, oldTemp);
  acquireLock(f.root);
  try { withRewrittenFile(f.file, flipped, () => {}); } finally { releaseLock(); }
  results.push({name:'old-temp-symlink', pass:fs.lstatSync(oldTemp).isSymbolicLink() &&
    fs.readFileSync(f.victim, 'utf8') === original && fs.readFileSync(f.file, 'utf8') === original});
}
console.log(JSON.stringify(results));
'''.replace('from MODULE;', 'from ' + json.dumps(FLIPPER.as_uri()) + ';')
    with tempfile.TemporaryDirectory(prefix="rg-recovery-integrity-") as temporary:
        done = subprocess.run([node, "--input-type=module", "-e", script, str(Path(temporary).resolve())],
                              capture_output=True, text=True, timeout=30)
    check(done.returncode == 0, f"recovery integrity harness: {done.stderr}")
    results = json.loads(done.stdout)
    check(all(item["pass"] for item in results), f"recovery integrity: {results}")


HELPER_FAKE = r'''#!/usr/bin/env node
// Fake playwright for the helper path: one test per selector (and per project in FAKE_PROJECTS
// unless --project narrows it). With NODE_V8_COVERAGE set it writes a coverage file in which the
// helper's function ran only for the lines in FAKE_ENTER (and only in FAKE_ENTER_PROJECT, if set).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import crypto from "node:crypto";
const serializeEvidence = report => JSON.stringify(report, (key, value) => key === 'tests' ? value.map(test => ({ ...test,
  sourceHashes: process.env.FAKE_SOURCE_IDENTITY === 'missing' ? [] : [...new Set([test.file, process.env.E2E_ROTTEN_GREEN_SOURCE_FILE, ...(test.steps ?? []).map(step => step.file)].filter(Boolean))]
    .filter(file => fs.existsSync(file)).map(file => ({file: fs.realpathSync(file), sha256: process.env.FAKE_SOURCE_IDENTITY === 'stale' ? '0'.repeat(64) : crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}))
})) : value);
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
  if (enters(Number(line), project) && !process.env.FAKE_NO_STEP) {
    const at = text.indexOf(process.env.FAKE_NESTED_STEP ? 'test.step("deferred helper"' : 'test.step("entered helper"'), before = text.slice(0, at);
    steps.push({ category: "test.step", title: "entered helper", file: helper, line: before.split("\n").length,
      column: at - before.lastIndexOf("\n"), error: false, insideRetry: false });
  }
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
if (process.env.NODE_V8_COVERAGE && !process.env.FAKE_NO_COVERAGE) {
  const count = process.env.FAKE_ZERO_COUNT ? 0 : tests.some(t => enters(t.line, t.project)) || extra.length || process.env.FAKE_LIFECYCLE ? 1 : 0;
  fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
  fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}.json`), JSON.stringify({ result: [{
    url: pathToFileURL(helper).href, functions: [
      { functionName: "", ranges: [{ startOffset: 0, endOffset: text.length, count: 1 }] },
      { functionName: "check", ranges: [{ startOffset: text.indexOf("export async"), endOffset: text.length, count }] }] }] }));
}
const globalFailure = Boolean(process.env.FAKE_FAILED_ORIGINAL) || Boolean(noDeps && process.env.FAKE_FAILED_ATTRIBUTION);
const failed = tests.some(t => t.status !== "passed") || globalFailure;
fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, serializeEvidence({ schema: "e2e-skills-rotten-green-playwright-v1",
  runStatus: failed ? "failed" : "passed", globalErrors: globalFailure ? 1 : 0,
  tests: process.env.FAKE_NO_TESTS ? [] : tests }));
process.exit(failed ? 1 : 0);
'''

HELPER_SRC = '''import { expect, test } from "@playwright/test";

export async function check(page, enabled) { await test.step("entered helper", async () => {}); const deferred = () => test.step("deferred helper", async () => {});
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
        root = Path(temporary) / "project"
        root.mkdir()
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
        (root / "scan.json").write_text(json.dumps({"schema": "e2e-skills-node-scan-v1", "sourceHashes": [{"file": str(root / "pages/check.ts"), "sha256": hashlib.sha256((root / "pages/check.ts").read_bytes()).hexdigest()}], "findings": [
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
            evidence_dir = Path(temporary) / f"evidence-{mode}-{enter or 'none'}"
            done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake),
                                   "--evidence-dir", str(evidence_dir)],
                                  capture_output=True, text=True, timeout=120, env=env)
            check(done.returncode == 0, f"helper flip ran: {done.stderr}")
            check(evidence_dir.is_dir() and list(evidence_dir.glob("rg-flip-v8-*/*.json")), "raw helper V8 retained")
            receipts = [json.loads(p.read_text()) for p in evidence_dir.glob("rg-flip-*/receipt.json")]
            check(len(receipts) == (2 if expected == "not-reached" else 4), f"every helper run retained: {receipts}")
            for receipt_path in evidence_dir.glob("rg-flip-*/receipt.json"):
                receipt = json.loads(receipt_path.read_text())
                check(receipt["completed"] and receipt["sourceSha256"] == receipt["hashes"]["source.bin"], "source bytes bound to receipt")
                check(receipt["command"][0] == str(fake) and receipt["cwd"] == real_path(root), "exact command and cwd retained")
                for name, digest in receipt["hashes"].items():
                    check(hashlib.sha256((receipt_path.parent / name).read_bytes()).hexdigest() == digest, "retained raw hash matches")
                for name, digest in (receipt["v8Hashes"] or {}).items():
                    check(hashlib.sha256((Path(receipt["v8Directory"]) / name).read_bytes()).hexdigest() == digest, "retained V8 hash matches")
                check(receipt["phase"] != "original" or receipt["v8Hashes"], "helper original coverage bound to its command receipt")
            check({r["phase"] for r in receipts} == ({"original"} if expected == "not-reached" else {"original", "assertion-flip", "gate-flip"}),
                  "original and mutated evidence are distinct")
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

        # Run-level coverage can come from globalSetup or module loading. Missing coverage,
        # contradictory located steps and a failed original also cannot establish test reach.
        for name, extra in (
            ("failed-attribution", {"FAKE_ENTER": "4", "FAKE_SETUP": "1", "FAKE_FAILED_ATTRIBUTION": "1"}),
            ("lifecycle-only", {"FAKE_ENTER": "", "FAKE_LIFECYCLE": "1"}),
            ("v8-only", {"FAKE_ENTER": "4", "FAKE_NO_STEP": "1"}),
            ("nested-step-only", {"FAKE_ENTER": "4", "FAKE_NESTED_STEP": "1"}),
            ("missing-with-step", {"FAKE_ENTER": "4", "FAKE_NO_COVERAGE": "1"}),
            ("missing-without-step", {"FAKE_ENTER": "", "FAKE_NO_COVERAGE": "1"}),
            ("zero-with-step", {"FAKE_ENTER": "4", "FAKE_ZERO_COUNT": "1"}),
            ("failed-with-zero", {"FAKE_ENTER": "", "FAKE_FAILED_ORIGINAL": "1"}),
            ("failed-no-test", {"FAKE_ENTER": "", "FAKE_FAILED_ORIGINAL": "1", "FAKE_NO_TESTS": "1"}),
        ):
            log = root / f"helper-{name}.log"
            env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(log),
                   "FAKE_HELPER": str(root / "pages/check.ts"), "FAKE_MODE": "dead", **extra}
            done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root), "--playwright", str(fake)],
                                  capture_output=True, text=True, timeout=120, env=env)
            check(done.returncode == 0, f"{name} helper run: {done.stderr}")
            rows = json.loads(done.stdout)["candidates"]
            check(rows and all(c["flip"] == "flip-error" for c in rows),
                  f"{name} is inconclusive: {[(c['flip'], c['reason']) for c in rows]}")
            expected_runs = 4 if extra.get("FAKE_SETUP") else 2
            flags = [json.loads(line) for line in Path(f"{log}.flags").read_text().splitlines()]
            check(len(log.read_text().splitlines()) == expected_runs and all(flag["v8"] for flag in flags),
                  f"{name} stops after proving runs, before rewriting: {flags}")
            check(hashlib.sha256((root / "pages/check.ts").read_bytes()).hexdigest() == original,
                  f"{name} preserved the helper")

        # Codex P1: rotten-green says t4 reached the helper, but the fresh run only steps in ANOTHER
        # function of the same file: that is not reach, so a passing flip is not "still passes".
        helper_text = HELPER_SRC
        inside = helper_text[: helper_text.index("if (enabled)")].count("\n") + 1
        steps_file = root / "steps.json"
        steps_file.write_text(json.dumps({"schema": "e2e-skills-rotten-green-playwright-v1", "tests": [
            {"id": "t", "title": "a.spec.ts > calls the helper", "project": "", "file": str(spec), "line": 4, "column": 1, "retry": 0, "status": "passed",
             "expectedStatus": "passed", "sourceHashes": [{"file": str(root / "pages/check.ts"), "sha256": hashlib.sha256((root / "pages/check.ts").read_bytes()).hexdigest()}], "steps": [{"category": "pw:api", "title": "inside", "file": str(root / "pages/check.ts"),
                                                    "line": inside, "column": 3, "error": False, "insideRetry": False}]}]}))
        env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_LOG": str(root / "helper-p1.log"), "FAKE_HELPER": str(root / "pages/check.ts"),
               "FAKE_ENTER": "", "FAKE_MODE": "dead", "FAKE_OTHER_STEP": "1"}
        done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--steps", str(steps_file), "--cwd", str(root),
                               "--playwright", str(fake)], capture_output=True, text=True, timeout=120, env=env)
        check(done.returncode == 0, f"P1 run: {done.stderr}")
        rows = [c for c in json.loads(done.stdout)["candidates"] if c["file"].endswith("check.ts")]
        check(all(c["flip"] == "not-reached" for c in rows), f"stale reach is not re-proven: {[(c['flip'], c['reason']) for c in rows]}")
        env = {**env, "FAKE_LOG": str(root / "helper-nested.log"), "FAKE_ENTER": "4", "FAKE_NESTED_STEP": "1"}
        done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--steps", str(steps_file), "--cwd", str(root),
                               "--playwright", str(fake)], capture_output=True, text=True, timeout=120, env=env)
        check(done.returncode == 0, f"nested callback run: {done.stderr}")
        rows = json.loads(done.stdout)["candidates"]
        check(rows and all(c["flip"] == "not-reached" for c in rows),
              f"a nested callback step is not fresh outer-helper reach: {[(c['flip'], c['reason']) for c in rows]}")
        check(all(c["gateFlip"]["verdict"] == "gate-error" for c in rows),
              f"a nested step must not support a gate verdict: {[c['gateFlip'] for c in rows]}")
        check(len((root / "helper-nested.log").read_text().splitlines()) == 2,
              "an unproven helper gate is not rewritten or run")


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


def test_probe_receivers(node: str) -> None:
    # A method's spelling is not evidence that dropping it preserves effects.
    script = r'''
import fs from 'node:fs';
import { conditionSideEffect } from %(flip)s;
import { SourceIndex, ts } from %(match)s;
import { CYPRESS_READ_ONLY } from %(cypress)s;
const file = process.argv[1];
const pw = body => 'import { test, expect } from "@playwright/test"; test("x", async ({page}) => {' + body + '});';
const cy = body => 'cy.get("body").then($el => {' + body + '});';
const rows = [
  ['customCount', 'const model = { count() { record(); return 1; } }; if (model.count()) {}', false],
  ['unknownLocator', 'if (s.isVisible()) {}', false],
  ['customThen', 'if (model.then(() => true)) {}', false],
  ['customCatch', 'if (model.catch(() => false)) {}', false],
  ['customWait', 'if (model.waitFor().catch(() => false)) {}', false],
  ['regexGlobal', 'const r = /x/g; if (r.test("x")) {}', false],
  ['regexSticky', 'if (/x/y.test("x")) {}', false],
  ['customIncludes', 'if (model.includes("x")) {}', false],
  ['customArray', 'const Array = model; if (Array.isArray(rows)) {}', false],
  ['shadowBoolean', 'function Boolean(v) { record(); return v; } if (Boolean(1)) {}', false],
  ['coercion', 'if (String(model)) {}', false],
  ['pwProbe', pw('if (await page.locator("x").isVisible()) {}'), true],
  ['pwAlias', pw('const s = page.locator("x"); if (await s.count()) {}'), true],
  ['pwPromise', pw('if (await page.locator("x").count().then(n => n > 0).catch(() => false)) {}'), true],
  ['pwWait', pw('if (await page.locator("x").waitFor().catch(() => false)) {}'), true],
  ['fakePage', 'test("x", async ({page}) => { if (await page.locator("x").count()) {} });', false],
  ['shadowPage', pw('{ const page = fake; if (page.locator("x").count()) {} }'), false],
  ['overwrite', pw('const s = page.locator("x"); s.count = record; if (s.count()) {}'), false],
  ['reflectiveGetter', pw('const s = page.locator("x"); s.__defineGetter__("count", () => record); if (s.count()) {}'), false],
  ['reflectivePageGetter', pw('page.__defineGetter__("locator", () => record); if (page.locator("x").count()) {}'), false],
  ['reflectiveAliasGetter', pw('const s = page.locator("x"); const alias = s; alias.__defineGetter__("count", () => record); if (s.count()) {}'), false],
  ['reflectiveSetter', pw('const s = page.locator("x"); s.__defineSetter__("count", record); if (s.count()) {}'), false],
  ['identityEscape', pw('const s = page.locator("x"); const other = s.valueOf(); other.count = record; if (s.count()) {}'), false],
  ['identityAliasEscape', pw('const s = page.locator("x"); const alias = s; const other = alias.valueOf(); other.count = record; if (s.count()) {}'), false],
  ['unrelatedReflection', pw('const other = {}; other.__defineGetter__("count", () => record); other.valueOf(); const s = page.locator("x"); if (s.count()) {}'), true],
  ['escape', pw('const s = page.locator("x"); customize(s); if (s.count()) {}'), false],
  ['fixtureOverride', 'import {test} from "@playwright/test"; test.use({page: fake}); test("x", async ({page}) => { if (page.locator("x").count()) {} });', false],
  ['computedFixture', 'import {test} from "@playwright/test"; test[key]({page: fake}); test("x", async ({page}) => { if (page.locator("x").count()) {} });', false],
  ['cyProbe', cy('if ($el.find("x").text()) {}'), true],
  ['cyAlias', cy('const $copy = $el; if ($copy.attr("id")) {}'), true],
  ['cyGlobal', 'if (Cypress.$("x").find("b").length) {}', true],
  ['cyHtml', 'if (Cypress.$("<x-widget>").length) {}', false],
  ['cyWhitespaceHtml', 'if (Cypress.$("  <img src=x>").length) {}', false],
  ['cyEscapedHtml', String.raw`if (Cypress.$("\u003cx-widget>").length) {}`, false],
  ['cyTemplateHtml', 'if (Cypress.$(`<x-widget>`).length) {}', false],
  ['cySelector', 'if (Cypress.$("button").length) {}', true],
  ['cyEnv', 'if (Cypress.env("strict")) {}', true],
  ['fakeJquery', 'const $el = fake; if ($el.find("x")) {}', false],
  ['fakeCypress', 'const Cypress = fake; if (Cypress.env("strict")) {}', false],
  ['fakeCy', 'const cy = fake; cy.get("x").then($el => { if ($el.find("x")) {} });', false],
  ['cyOverwrite', cy('$el.find = record; if ($el.find("x")) {}'), false],
  ['cyReflectiveGetter', cy('$el.__defineGetter__("find", () => record); if ($el.find("x")) {}'), false],
  ['cyIdentityEscape', cy('const other = $el.valueOf(); other.find = record; if ($el.find("x")) {}'), false],
  ['cyExtendOverride', cy('$el.extend({find: record}); if ($el.find("x")) {}'), false],
  ['cyAliasExtendOverride', cy('const alias = $el; alias.extend({find: record}); if ($el.find("x")) {}'), false],
  ['cyUnrelatedExtend', cy('const other = {}; other.extend({find: record}); if ($el.find("x")) {}'), true],
  ['cyUnknownThen', 'other.then($el => { if ($el.find("x")) {} });', false],
  ['cyAliasSubject', 'cy.wrap({ attr() { record(); } }).as("subject"); cy.get("@subject").then($el => { if ($el.attr("id")) {} });', false],
  ['cyDynamicSubject', 'cy.get(selector).then($el => { if ($el.attr("id")) {} });', false],
  ['cyCallbackIs', cy('const predicate = () => record(); if ($el.is(predicate)) {}'), false],
  ['cyCallbackNot', cy('const predicate = () => record(); if ($el.not(predicate)) {}'), false],
  ['cyEmptyGet', 'cy.get().then($el => { if ($el.attr("id")) {} });', false],
  ['cyOverwriteQuery', 'Cypress.Commands.overwriteQuery("get", replacement);' + cy('if ($el.attr("id")) {}'), false],
  ['cyGlobalWrite', 'globalThis["Cypress"] = fake; if (Cypress.env("strict")) {}', false],
  ['builtinGlobalWrite', 'globalThis["Boolean"] = record; if (Boolean(flag)) {}', false],
  ['builtinPrototypeWrite', 'String.prototype.includes = record; if ("abc".includes("b")) {}', false],
  ['stringLiteral', 'if ("abc".includes("b")) {}', true],
  ['regexLiteral', 'if (/x/.test("x")) {}', true],
  ['arrayBuiltin', 'if (Array.isArray(rows)) {}', true],
  ['booleanBuiltin', 'if (Boolean(rows)) {}', true],
];
const results = [];
for (const [id, code, expected] of rows) {
  fs.writeFileSync(file, code);
  const source = new SourceIndex(file);
  let condition;
  function visit(n) { if (ts.isIfStatement(n)) condition = n.expression; ts.forEachChild(n, visit); }
  visit(source.ast);
  const reason = conditionSideEffect(source, condition, CYPRESS_READ_ONLY);
  results.push({id, expected, actual: reason === null, reason});
}
console.log(JSON.stringify(results));
'''
    with tempfile.TemporaryDirectory(prefix="rg-probes-") as temporary:
        done = subprocess.run([node, "--input-type=module", "-e", script % {
            "flip": json.dumps(FLIPPER.as_uri()), "match": json.dumps(MATCHER.as_uri()),
            "cypress": json.dumps((FLIPPER.parent / "cypress-flip.mjs").as_uri())
        }, str(Path(temporary) / "probes.spec.mjs")], capture_output=True, text=True, timeout=60, check=True)
    results = json.loads(done.stdout)
    check(all(row["actual"] == row["expected"] for row in results), f"receiver proofs: {results}")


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
    invalid = subprocess.run([sys.executable, str(RUNNER), "--only", "does-not-exist"], capture_output=True, text=True, timeout=30)
    check(invalid.returncode == 2 and "unknown --only" in invalid.stderr, "empty selection cannot pass silently")
    with tempfile.TemporaryDirectory() as temporary:
        retained = Path(temporary) / "retained"
        try:
            with module.workspace(retained) as target:
                (target / "raw.json").write_text("evidence")
                raise RuntimeError("failed run")
        except RuntimeError:
            pass
        check((retained / "raw.json").read_text() == "evidence", "unsuccessful runs retain raw artifacts")
        try:
            module.run_logged([sys.executable, "-c", 'import time; print("before timeout", flush=True); time.sleep(5)'],
                              retained, "timeout", 1)
        except subprocess.TimeoutExpired:
            pass
        check((retained / "timeout.stdout").read_text() == "before timeout\n", "timed out command retains partial output")
        check(json.loads((retained / "timeout.receipt.json").read_text())["timedOut"], "timeout is recorded as incomplete")
        try:
            with module.workspace(retained):
                raise AssertionError("prior attempt reused")
        except FileExistsError:
            pass
        with module.workspace(None) as target:
            temporary_target = target
        check(not temporary_target.exists(), "default workspace is still temporary")

    # A deliberate P2 configuration hint is scanner output, but is not an input
    # to the P0-only matcher. Keep it distinct from an absent finding.
    case = {"id": "selection-accounting", "kind": "tp",
            "files": {"tests/a.spec.mjs": "if (flag) check();\n"},
            "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (flag)",
                        "classification": "never-executed-in-passing-run"}]}
    empty = {label: {"candidates": []} for label in ("with_v8", "without_v8")}
    with tempfile.TemporaryDirectory() as temporary:
        base = Path(temporary)
        report = base / "scan.json"
        finding = {"patternId": "#5a", "file": str(base / "tests/a.spec.mjs"), "line": 1,
                   "severity": "P2", "disposition": "candidate",
                   "reviewHint": {"rule": "run-configuration-gate"}}
        report.write_text(json.dumps({"findings": [finding]}))
        hinted = module.judge(case, base, report, empty)[0]
        check(not hinted["scanner_flagged"] and hinted["scanner_at_target"][0]["reviewHint"] == finding["reviewHint"],
              "P2 hint retained separately from P0 selection")
        report.write_text(json.dumps({"findings": []}))
        absent = module.judge(case, base, report, empty)[0]
        check(not absent["scanner_flagged"] and not absent["scanner_at_target"], "absence stays distinct from P2")
        summary = module.summarize([hinted], "with_v8")
        check(summary["scanner_not_selected"] == [case["id"]] and "scanner_missed" not in summary,
              "P0 selection exclusion is not reported as a scanner miss")


SWALLOW_HELPER = '''import { expect } from "@playwright/test";
export async function readStatus(page) {
  const text = await page.getByRole("alert").textContent().catch(() => "");
  expect(text).toBe("");
}
'''
SWALLOW_SPEC = '''import { test } from "@playwright/test";
import { readStatus } from "../helpers/status.mjs";
test("fallback", async ({ page }) => { await readStatus(page); });
test("successful empty read", async ({ page }) => { await readStatus(page); });
'''
SWALLOW_FAKE = r'''#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const helper = path.resolve("helpers/status.mjs"), file = path.resolve("tests/a.spec.mjs");
const text = fs.readFileSync(helper, "utf8");
const flipped = text.includes('expect(text).not.toBe("")');
const location = offset => ({ file: helper, line: text.slice(0, offset).split("\n").length,
  column: offset - text.lastIndexOf("\n", offset - 1) });
const readOffset = text.indexOf('page.getByRole("alert").textContent()');
const siteOffset = text.indexOf('toBe("")');
const modes = JSON.parse(process.env.FAKE_READ_MODES);
const hashes = [file, helper].map(file => ({ file, sha256: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") }));
const tests = modes.map((mode, index) => ({ id: `t${index + 1}`,
  title: `tests/a.spec.mjs > ${index ? "successful empty read" : "fallback"}`,
  project: "", file, line: index + 3, column: 1, retry: 0,
  status: flipped ? "failed" : "passed", expectedStatus: "passed", sourceHashes: hashes,
  steps: [
    { ...location(readOffset), category: "pw:api", title: "locator.textContent", error: mode !== "success", insideRetry: mode === "retry" },
    { ...location(siteOffset), category: "expect", title: "Expect", error: flipped, insideRetry: false }
  ] }));
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ flipped, tests }) + "\n");
fs.writeFileSync(process.env.E2E_ROTTEN_GREEN_OUTPUT, JSON.stringify({
  schema: "e2e-skills-rotten-green-playwright-v1", runStatus: flipped ? "failed" : "passed", globalErrors: 0, tests }));
process.exit(flipped ? 1 : 0);
'''


def test_flip_swallowed_attribution(node: str) -> None:
    failures = []
    with tempfile.TemporaryDirectory(prefix="rg-swallow-attribution-") as temporary:
        root = Path(temporary) / "project"
        root.mkdir()
        helper = root / "helpers/status.mjs"
        spec = root / "tests/a.spec.mjs"
        helper.parent.mkdir()
        spec.parent.mkdir()
        helper.write_text(SWALLOW_HELPER)
        spec.write_text(SWALLOW_SPEC)
        fake = root / "fake-playwright.mjs"
        fake.write_text(SWALLOW_FAKE)
        fake.chmod(0o755)
        scanned = subprocess.run(["/bin/bash", "-p", str(SCANNER), str(root), "--format", "json"],
                                 capture_output=True, text=True, timeout=120)
        scan = json.loads(scanned.stdout)
        check(scanned.returncode in (0, 1, 2), f"swallow scanner ran: {scanned.stderr}")
        scan["findings"] = [f for f in scan["findings"] if f["patternId"] == "#3" and f["severity"] == "P0"]
        check(len(scan["findings"]) == 1, f"one genuine catch finding: {scan['findings']}")
        (root / "scan.json").write_text(json.dumps(scan))
        source_hash = hashlib.sha256(helper.read_bytes()).hexdigest()

        def at(needle):
            offset = SWALLOW_HELPER.index(needle)
            return {"file": str(helper), "line": SWALLOW_HELPER[:offset].count("\n") + 1,
                    "column": offset - SWALLOW_HELPER.rfind("\n", 0, offset)}

        hashes = [{"file": str(p), "sha256": hashlib.sha256(p.read_bytes()).hexdigest()} for p in (helper, spec)]

        def cached_tests(modes):
            return [{"id": f"t{i + 1}", "title": f"tests/a.spec.mjs > {title}", "project": "", "file": str(spec),
                     "line": i + 3, "column": 1, "retry": 0, "status": "passed", "expectedStatus": "passed",
                     "sourceHashes": hashes, "steps": [
                         {**at('page.getByRole("alert").textContent()'), "category": "pw:api", "title": "locator.textContent",
                          "error": mode != "success", "insideRetry": mode == "retry"},
                         {**at('toBe("")'), "category": "expect", "title": "Expect", "error": False, "insideRetry": False} ]}
                    for i, (title, mode) in enumerate(zip(("fallback", "successful empty read"), modes))]

        # Cached reports keep valid source hashes. They deliberately differ in time or
        # per-test failure attribution; no hash mismatch can explain these controls.
        cases = [
            ("cross-test", ["failure", "success"], ["failure", "success"], [True, False]),
            ("stale-cached-failure", ["failure", "failure"], ["success", "success"], [False, False]),
            ("retry-internal", ["success", "success"], ["success", "retry"], [False, False]),
            ("fresh-failure-positive", ["success", "success"], ["success", "failure"], [False, True]),
        ]
        for name, cached, fresh, expected in cases:
            receipt = {"schema": "e2e-skills-rotten-green-playwright-v1", "runStatus": "passed", "globalErrors": 0,
                       "tests": cached_tests(cached)}
            (root / "cached.json").write_text(json.dumps(receipt))
            # Establish the real matcher's candidate aggregate, rather than inventing
            # a classification or bypassing its source binding requirements.
            matched = subprocess.run([node, str(MATCHER), "--scan", str(root / "scan.json"), "--steps", str(root / "cached.json")],
                                     capture_output=True, text=True, timeout=60)
            check(matched.returncode == 0, f"{name} matcher ran: {matched.stderr}")
            candidates = json.loads(matched.stdout)["candidates"]
            check(len(candidates) == 1, f"{name} one matched candidate")
            wanted = "executed-failed-in-passing-run" if "failure" in cached else "executed"
            check(candidates[0]["classification"] == wanted, f"{name} cached aggregate: {candidates}")
            env = {"PATH": f"{Path(node).parent}:/usr/bin:/bin", "FAKE_READ_MODES": json.dumps(fresh),
                   "FAKE_LOG": str(root / f"{name}.jsonl")}
            done = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--steps", str(root / "cached.json"),
                                   "--cwd", str(root), "--playwright", str(fake)], capture_output=True, text=True, timeout=120, env=env)
            check(done.returncode == 0, f"{name} flip ran: {done.stderr}")
            rows = json.loads(done.stdout)["candidates"]
            check(len(rows) == 1 and rows[0]["flip"] == "flipped-fails-as-expected", f"{name} live reader unchanged: {rows}")
            results = rows[0]["perTest"]
            check([r["test"] for r in results] == [t["title"] for t in receipt["tests"]], f"{name} exact two tests: {results}")
            check(all(r["verdict"] == "live" for r in results), f"{name} exact inverted failure remains live")
            actual = ["vacuity" in r for r in results]
            if actual != expected:
                failures.append({"case": name, "expected_vacuity": expected, "actual_vacuity": actual, "perTest": results})
            check(hashlib.sha256(helper.read_bytes()).hexdigest() == source_hash, f"{name} helper restored")
            trace = [json.loads(line) for line in (root / f"{name}.jsonl").read_text().splitlines()]
            check(len(trace) == 2 and [r["flipped"] for r in trace] == [False, True], f"{name} original then mutant only")
            print(json.dumps({"case": name, "expected_vacuity": expected, "actual_vacuity": actual}))

        sentinel = Path(temporary) / "existing-evidence"
        sentinel.mkdir()
        (sentinel / "keep.txt").write_text("original")
        link = Path(temporary) / "linked-evidence"
        link.symlink_to(sentinel, target_is_directory=True)
        for dest in (sentinel, link, root / "inside"):
            blocked = subprocess.run([node, str(FLIPPER), "--scan", str(root / "scan.json"), "--cwd", str(root),
                                      "--playwright", str(root / "must-not-run"), "--evidence-dir", str(dest)],
                                     capture_output=True, text=True, timeout=30)
            check(blocked.returncode != 0, f"evidence destination refused: {dest}")
        check((sentinel / "keep.txt").read_text() == "original" and not (root / "inside").exists(), "prior evidence and project preserved")

    check(not failures, f"swallowed evidence must be current, per-test, outside retry: {json.dumps(failures)}")


def main() -> None:
    node = node_binary()
    test_reporter(node)
    test_reporter_source_binding(node)
    test_matcher(node)
    test_matcher_attribution(node)
    test_source_binding(node)
    test_flip_callback_attribution(node)
    test_flip(node)
    test_flip_swallowed_attribution(node)
    test_file_locking(node)
    test_recovery_integrity(node)
    test_probe_receivers(node)
    test_helper_flip(node)
    test_portable_typescript(node)
    test_cases()
    print("test-rotten-green: OK")


if __name__ == "__main__":
    main()
