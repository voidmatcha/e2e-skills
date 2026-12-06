#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Browser-free regression suite for scripts/rotten-green/cypress-flip.mjs.

It covers the static planning (inversion edits, Mocha `.only` filter, handler
sites, support-file detection), the per-test verdict table, and the run loop
against a fake `cypress` package: verdicts, config overrides, byte-for-byte
restore, the temporary support file, timeouts, and SIGKILL recovery through the
shared on-disk journal. Real Cypress runs live in
scripts/evals/run-cypress-flip-fixtures.py (opt-in).
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[2]
FLIPPER = ROOT / "scripts/rotten-green/cypress-flip.mjs"
RUNNER = ROOT / "scripts/evals/run-cypress-flip-fixtures.py"
STATE = ".e2e-rotten-green-flip"

SPEC = '''describe("counter", () => {
  it("counts", () => {
    cy.visit("/");
    cy.get("[role=status]").should("have.text", "Count: 1").and("not.be.empty");
    cy.get("body").then(($body) => {
      if ($body.find("[role=alert]").length) {
        cy.get("[role=alert]").should("contain", "");
      }
      expect($body.length).to.eq(1);
      const ok = () => expect($body).not.to.be.undefined;
    });
    cy.get("h1").should(`be.visible`).should(($h) => { expect($h.text()).to.be.a("string").and.eq("Counter"); });
    cy.get("h1").should(chainer);
    expect(...pair).to.eq(1);
  });
});
'''

ONLY_SPEC = '''describe("outer", () => {
  it("a", () => {});
  describe /* focus */ . only("focused suite", () => {
    it("b", () => {});
    describe("inner", () => {
      it("c", () => {});
    });
  });
  describe("with focused test", () => {
    it.only("d", () => {});
    it("e", () => {});
    it.skip("f", () => {});
  });
  context("plain", () => {
    specify("g", () => {});
  });
});
'''

PLAN = '''
import fs from "node:fs";
import path from "node:path";
const { cypressSites, testTree, handlerSites, findSupportFile, judgeCypressTest, RECORDER_SOURCE } = await import(%(flip)s);
const { SourceIndex } = await import(%(match)s);
const { applyEdits, planGateFlip, conditionSideEffect } = await import(%(base)s);
const dir = process.argv[1];
const out = {};
out.recorder = typeof new Function("return (" + RECORDER_SOURCE + ")")() === "function" && !RECORDER_SOURCE.includes("=>");
const source = new SourceIndex(path.join(dir, "plan.cy.js"));
const plan = cypressSites(source, [{ start: 0, end: source.text.length }]);
out.sites = plan.sites.map(({ edits, ...rest }) => rest);
out.excluded = plan.excluded;
out.flipped = applyEdits(source.text, plan.sites.flatMap(site => site.edits));
const tree = testTree(new SourceIndex(path.join(dir, "only.cy.js")));
out.tree = tree.tests.map(test => ({ title: test.titlePath.join(" > "), runs: test.runs, hidden: test.hiddenByOnly }));
out.onlyLines = tree.onlySites.map(site => site.line);
out.onlyRemoved = applyEdits(fs.readFileSync(path.join(dir, "only.cy.js"), "utf8"), tree.onlySites.map(site => ({ start: site.start, end: site.end, text: "" })));
const handlers = new SourceIndex(path.join(dir, "handlers.cy.js"));
out.handlers = handlerSites(handlers, 0, handlers.text.length).map(site => ({ event: site.event, scope: site.scope, line: site.line,
  disabled: applyEdits(handlers.text, [site.edit]).split("\\n")[site.line - 1] }));
// Gate conditions: Cypress/jQuery probes are read-only only up to their getter arity, and the
// extra names never widen the Playwright defaults.
const gates = new SourceIndex(path.join(dir, "gates.cy.js"));
const { CYPRESS_READ_ONLY } = await import(%(flip)s);
out.gates = [];
const visitGate = node => {
  if (node.expression && node.thenStatement) {
    const region = { node, start: node.getStart(gates.ast), end: node.getEnd() };
    const sites = cypressSites(gates, [region]).sites;
    const gate = planGateFlip(gates, region, sites, CYPRESS_READ_ONLY);
    out.gates.push({ condition: gates.text.slice(node.expression.getStart(gates.ast), node.expression.getEnd()), cypress: gate.unsupported ? "unsupported" : gate.forced,
      playwright: conditionSideEffect(gates, node.expression) ? "unsupported" : "ok" });
  }
  node.forEachChild(visitGate);
};
visitGate(gates.ast);
out.support = {};
for (const name of ["literal", "disabled", "default", "dynamic", "component"]) {
  try { out.support[name] = findSupportFile(path.join(dir, name)); } catch (error) { out.support[name] = `error: ${error.message}`; }
  if (typeof out.support[name] === "string" && !out.support[name].startsWith("error")) out.support[name] = path.relative(fs.realpathSync(path.join(dir, name)), out.support[name]);
}
out.support.option = path.basename(findSupportFile(path.join(dir, "literal"), "other.js"));
out.support.optionFalse = findSupportFile(path.join(dir, "literal"), "false");
const should = { id: 1, kind: "should" };
const expectTail = { id: 1, kind: "expect", tail: true };
const expectBare = { id: 1, kind: "expect", tail: false };
const record = (sites, extra = {}) => ({ sites: { 1: { enqueued: 0, in: 0, out: 0, thrown: null, results: [], ...sites } }, reach: {}, assertsFailed: [], unfinished: [], uncaught: [], ...extra });
const judge = (site, state, rec, extra = {}) => judgeCypressTest({ state, record: rec, sites: [site], reachedStatically: false, runClean: true, ...extra })[0];
out.judge = {
  failedAtShould: judge(should, "failed", record({ enqueued: 1, results: ["unfinished"] }, { err: { line: 29, column: 1 } })),
  failedBeforeShould: judge(should, "failed", record({ enqueued: 1, results: ["queued"] }, { err: { line: 3, column: 8 } })),
  failedAfterShould: judge(should, "failed", record({ enqueued: 1, results: ["passed"] })),
  failedShouldNeverQueued: judge(should, "failed", record({})),
  failedAtExpectInCommand: judge(expectTail, "failed", record({ in: 1, thrown: "unfinished" })),
  failedAtExpectSync: judge(expectBare, "failed", record({ in: 1, thrown: "sync" })),
  failedAfterSwallowedExpect: judge(expectTail, "failed", record({ in: 1, thrown: "finished" })),
  failedAfterPassedExpect: judge(expectTail, "failed", record({ in: 1, out: 1 })),
  passedBoth: judge(should, "passed", record({ enqueued: 1, results: ["passed"] })),
  passedSwallowedShould: judge(should, "passed", record({ enqueued: 1, results: ["unfinished"] })),
  passedQueued: judge(should, "passed", record({ enqueued: 1, results: ["queued"] })),
  passedSwallowedExpect: judge(expectTail, "passed", record({ in: 1, out: 0, thrown: "finished" })),
  passedBothExpect: judge(expectTail, "passed", record({ in: 3, out: 1 })),
  passedBareExpect: judge(expectBare, "passed", record({ in: 1 })),
  passedBareExpectFailedLog: judge(expectBare, "passed", record({ in: 1 }, { assertsFailed: ["expected a to equal b"] })),
  passedNeverRanReached: judge(should, "passed", record({}), { reachedStatically: true }),
  passedNeverRanMarker: judge(should, "passed", record({}, { reach: { 0: 1 } })),
  passedNeverRan: judge(should, "passed", record({})),
  passedUnclean: judge(should, "passed", record({}), { reachedStatically: true, runClean: false }),
  noRecord: judgeCypressTest({ state: "passed", record: null, sites: [should], reachedStatically: true, runClean: true })[0],
};
process.stdout.write(JSON.stringify(out));
'''

# A fake `cypress` package: the first rule whose `when` strings all occur in the spec text (and
# whose `only` matches the recorder's test selection) decides the reported tests.
FAKE_CYPRESS = '''
const fs = require("fs");
const path = require("path");
exports.run = async options => {
  const support = fs.readFileSync(options.config.supportFile, "utf8");
  const config = JSON.parse(support.slice(support.lastIndexOf(")(") + 2, support.lastIndexOf(");")));
  const spec = path.join(options.project, options.spec);
  const text = fs.readFileSync(spec, "utf8");
  const files = {};
  for (const name of JSON.parse(process.env.FAKE_WATCH || "[]")) files[name] = fs.readFileSync(path.join(options.project, name), "utf8");
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ spec: options.spec, only: config.only, text, files, config: options.config, support,
    supportExists: fs.existsSync(options.config.supportFile), journal: fs.existsSync(path.join(options.project, ".e2e-rotten-green-flip/journal.json")) }) + "\\n");
  const all = Object.values(files).join("\\n") + text;
  const rule = JSON.parse(fs.readFileSync(process.env.FAKE_RULES, "utf8")).find(entry => entry.when.every(part => all.includes(part)));
  if (rule.hang) await new Promise(() => setInterval(() => {}, 1000));
  if (rule.launchError) return { status: "failed", message: rule.launchError };
  fs.appendFileSync(config.out, JSON.stringify({ schema: config.schema, cypress: "0.0.0-fake", spec: options.spec, tests: rule.tests.filter(test => test.record !== null).map(test => (
    { title: test.title, state: test.state, sites: {}, reach: {}, asserts: 1, assertsFailed: [], uncaught: [], unfinished: [], ...(test.record || {}) })) }) + "\\n");
  return { runs: [{ spec: { absolute: spec }, error: rule.specError || null, tests: rule.tests.map(test => ({ title: test.title, state: test.state, displayError: test.state === "failed" ? "Error: fake" : null })) }] };
};
'''

FLIP_SPEC = '''describe("counter", () => {
  it("counts", () => {
    cy.visit("/");
    cy.get("[role=status]").should("have.text", "Count: 1");
  });
  it("other", () => {});
});
'''

FOCUS_SPEC = '''describe("counter", () => {
  it.only("a", () => {});
  it("b", () => {});
  it("c", () => {});
});
'''

HANDLER_SPEC = '''Cypress.on("uncaught:exception", () => false);
describe("counter", () => {
  it("a", () => {});
  it("b", () => {});
});
'''


def node_binary() -> str:
    for candidate in ("/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", "/bin/node"):
        if os.access(candidate, os.X_OK):
            return candidate
    raise SystemExit("test-cypress-flip: Node.js not found at a standard path")


def check(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def test_plan(node: str) -> None:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        (root / "plan.cy.js").write_text(SPEC)
        (root / "only.cy.js").write_text(ONLY_SPEC)
        (root / "gates.cy.js").write_text(
            'cy.get("body").then($el => {\n'
            'if ($el.find("a").length) { cy.get("a").should("exist"); }\n'
            'if ($el.text() === "x") { cy.get("a").should("exist"); }\n'
            'if ($el.text("x")) { cy.get("a").should("exist"); }\n'
            'if ($el.attr("id")) { cy.get("a").should("exist"); }\n'
            'if ($el.attr("id", "x")) { cy.get("a").should("exist"); }\n'
            'if (Cypress.env("strict")) { cy.get("a").should("exist"); }\n'
            'if (Cypress.env("strict", true)) { cy.get("a").should("exist"); }\n'
            'if (!$el.hasClass("on")) { cy.log("off"); } else { cy.get("a").should("exist"); }\n'
            'if (helper(other)) { cy.get("a").should("exist"); }\n'
            'if ($el.css({ color: "red" })) { cy.get("a").should("exist"); }\n'
            'if (row.find("a").length) { cy.get("a").should("exist"); }\n'
            'if (cy.get("a").find("b")) { cy.get("a").should("exist"); }\n'
            'if (settings.env("strict")) { cy.get("a").should("exist"); }\n'
            'if (Cypress.$("a").find("b").length) { cy.get("a").should("exist"); }\n')
        with (root / "gates.cy.js").open("a") as gates_file:
            gates_file.write('const $btn = cy.get("button");\nif ($btn.find("x").length) { cy.get("a").should("exist"); }\n')
            # Object/spread arguments can invoke setters despite a single AST argument.
            # Unknown values remain unsupported even when a caller happens to pass a string.
            for receiver, method in [("$el", name) for name in ("attr", "prop", "css", "data")] + [
                ("Cypress", "env"), ("Cypress", "config")
            ]:
                for argument in ("patch", "(patch)", "...args", "key", '"key"', '`key`'):
                    gates_file.write(f'if ({receiver}.{method}({argument})) {{ cy.get("a").should("exist"); }}\n')
            gates_file.write('if (Cypress.env()) { cy.get("a").should("exist"); }\n')
            gates_file.write('if (Cypress.config()) { cy.get("a").should("exist"); }\n')
            gates_file.write('if ($el.data()) { cy.get("a").should("exist"); }\n')
            gates_file.write('});\n')
        (root / "handlers.cy.js").write_text(
            'Cypress.on("uncaught:exception", () => false);\n'
            'it("x", () => { cy.on("fail", () => false); cy.once("uncaught:exception", () => false); cy.on("window:alert", () => {}); emitter.on("fail", () => {}); });\n')
        configs = {
            "literal": 'export default { e2e: { supportFile: "cypress/support/main.js" }, component: { supportFile: "cypress/support/component.js" } };',
            "disabled": "export default { e2e: { supportFile: false } };",
            "default": "export default { e2e: {} };",
            "dynamic": "const file = pick(); export default { e2e: { supportFile: file } };",
            "component": 'export default { component: { supportFile: "cypress/support/component.js" } };',
        }
        for name, text in configs.items():
            (root / name / "cypress/support").mkdir(parents=True)
            (root / name / "cypress.config.mjs").write_text(text)
        (root / "literal/cypress/support/main.js").write_text("")
        (root / "literal/other.js").write_text("")
        (root / "default/cypress/support/e2e.ts").write_text("")
        script = PLAN % {"flip": json.dumps(FLIPPER.as_uri()), "match": json.dumps((FLIPPER.parent / "match.mjs").as_uri()),
                         "base": json.dumps((FLIPPER.parent / "flip.mjs").as_uri())}
        done = subprocess.run([node, "--input-type=module", "-e", script, str(root)], capture_output=True, text=True, timeout=60)
        check(done.returncode == 0, f"plan script failed: {done.stderr}")
        out = json.loads(done.stdout)

    check(out["recorder"] is True, "the recorder source parses as an ES5 function")
    flipped = out["flipped"]
    check('.should((globalThis.__rgSite&&globalThis.__rgSite(1),"not.have.text"), "Count: 1")' in flipped, "should chainer is inverted and tagged")
    check('.and((globalThis.__rgSite&&globalThis.__rgSite(2),"be.empty"))' in flipped, "a negated .and chainer loses its not")
    check('.should((globalThis.__rgSite&&globalThis.__rgSite(3),"not.contain"), "")' in flipped, "gated should is inverted")
    check("expect(((__rgValue)=>(globalThis.__rgIn&&globalThis.__rgIn(4),__rgValue))($body.length)).not.to.eq(1),(globalThis.__rgEnd&&globalThis.__rgEnd(4));" in flipped,
          "a statement expect gets .not and a completion marker")
    check("const ok = () => expect(((__rgValue)=>(globalThis.__rgIn&&globalThis.__rgIn(5),__rgValue))($body)).to.be.undefined;" in flipped,
          "a negated expression-bodied expect loses .not and has no completion marker")
    check(".should((globalThis.__rgSite&&globalThis.__rgSite(6),`not.be.visible`))" in flipped, "template-literal chainer is inverted")
    check('expect(((__rgValue)=>(globalThis.__rgIn&&globalThis.__rgIn(7),__rgValue))($h.text())).not.to.be.a("string").and.eq("Counter"),(globalThis.__rgEnd' in flipped,
          "an expect inside a .should callback is inverted once for the whole chain")
    check("cy.get(\"h1\").should(chainer);" in flipped, "a non-literal chainer is left alone")
    check(flipped.count("\n") == SPEC.count("\n"), "the flipped text keeps every line number")
    kinds = [(site["kind"], site["line"], site["from"], site["to"]) for site in out["sites"]]
    check(kinds == [("should", 4, "have.text", "not.have.text"), ("should", 4, "not.be.empty", "be.empty"), ("should", 7, "contain", "not.contain"),
                    ("expect", 9, "to.eq", "not.to.eq"), ("expect", 10, "not.to.be.undefined", "to.be.undefined"),
                    ("should", 12, "be.visible", "not.be.visible"), ("expect", 12, "to.be.a.and.eq", "not.to.be.a.and.eq")], f"sites: {kinds}")
    risk = {site["id"]: site["vacuityRisk"] for site in out["sites"]}
    check(risk[2] and risk[5] and not risk[1] and not risk[4], f"vacuity risk marks negated originals: {risk}")
    check("staticVacuity" in out["sites"][2] and "staticVacuity" not in out["sites"][0], "an empty-string substring chainer is statically vacuous")
    check(sorted(entry["reason"] for entry in out["excluded"]) == ["expect with a spread argument", "the chainer is not a string literal"], f"excluded: {out['excluded']}")
    check("expect(...pair).to.eq(1);" in flipped, "an expect with a spread argument is left alone")
    check(out["sites"][3]["tail"] is True and out["sites"][4]["tail"] is False, "completion markers only on statement expects")

    gates = [(entry["condition"], entry["cypress"], entry["playwright"]) for entry in out["gates"]]
    check(gates == [
        ('$el.find("a").length', "false", "unsupported"),
        ('$el.text() === "x"', "false", "unsupported"),
        ('$el.text("x")', "unsupported", "unsupported"),
        ('$el.attr("id")', "false", "unsupported"),
        ('$el.attr("id", "x")', "unsupported", "unsupported"),
        ('Cypress.env("strict")', "false", "unsupported"),
        ('Cypress.env("strict", true)', "unsupported", "unsupported"),
        ('!$el.hasClass("on")', "true", "unsupported"),
        ("helper(other)", "unsupported", "unsupported"),
        ('$el.css({ color: "red" })', "unsupported", "unsupported"),
        ('row.find("a").length', "unsupported", "unsupported"),
        ('cy.get("a").find("b")', "unsupported", "unsupported"),
        ('settings.env("strict")', "unsupported", "unsupported"),
        ('Cypress.$("a").find("b").length', "false", "unsupported"),
        ('$btn.find("x").length', "unsupported", "unsupported"),
    ] + [
        (f"{receiver}.{method}({argument})", expected, "unsupported")
        for receiver, method in [("$el", name) for name in ("attr", "prop", "css", "data")] + [
            ("Cypress", "env"), ("Cypress", "config")
        ]
        for argument, expected in [("patch", "unsupported"), ("(patch)", "unsupported"),
                                   ("...args", "unsupported"), ("key", "unsupported"),
                                   ('"key"', "false"), ('`key`', "false")]
    ] + [("Cypress.env()", "false", "unsupported"), ("Cypress.config()", "false", "unsupported"),
         ("$el.data()", "false", "unsupported")], f"gate conditions: {gates}")

    runs = {entry["title"]: (entry["runs"], entry["hidden"]) for entry in out["tree"]}
    check(runs == {
        "outer > a": (False, True),
        "outer > focused suite > b": (True, False),
        "outer > focused suite > inner > c": (True, False),
        "outer > with focused test > d": (True, False),
        "outer > with focused test > e": (False, True),
        "outer > with focused test > f": (False, False),
        "outer > plain > g": (False, True),
    }, f"Mocha .only filter: {runs}")
    check(out["onlyLines"] == [3, 10], f"only sites: {out['onlyLines']}")
    check('describe("focused suite", () => {' in out["onlyRemoved"] and 'it("d", () => {});' in out["onlyRemoved"] and "only" not in out["onlyRemoved"],
          "removing .only keeps valid code even with spacing or a comment before it")

    handlers = [(entry["scope"], entry["event"], entry["line"]) for entry in out["handlers"]]
    check(handlers == [("Cypress", "uncaught:exception", 1), ("cy", "fail", 2), ("cy", "uncaught:exception", 2)], f"handlers: {handlers}")
    check(out["handlers"][0]["disabled"] == 'Cypress.on("rg-disabled:uncaught:exception", () => false);', "the handler is disabled by renaming its event")

    support = out["support"]
    check(support["literal"] == "cypress/support/main.js", f"literal e2e supportFile: {support['literal']}")
    check(support["disabled"] is None and support["optionFalse"] is None, "supportFile: false means no support file")
    check(support["default"] == "cypress/support/e2e.ts", f"default support file: {support['default']}")
    check(str(support["dynamic"]).startswith("error: the supportFile"), f"dynamic supportFile must be refused: {support['dynamic']}")
    check(support["component"] is None, "a component-only supportFile is not the e2e support file")
    check(support["option"] == "other.js", "--support-file wins")

    expected = {
        "failedAtShould": "live", "failedBeforeShould": "error", "failedAfterShould": "error", "failedShouldNeverQueued": "error",
        "failedAtExpectInCommand": "live", "failedAtExpectSync": "live", "failedAfterSwallowedExpect": "error", "failedAfterPassedExpect": "error",
        "passedBoth": "error", "passedSwallowedShould": "not-live", "passedQueued": "not-live", "passedSwallowedExpect": "not-live",
        "passedBothExpect": "error", "passedBareExpect": "error", "passedBareExpectFailedLog": "error",
        "passedNeverRanReached": "not-live", "passedNeverRanMarker": "not-live", "passedNeverRan": "not-reached",
        "passedUnclean": "error", "noRecord": "error",
    }
    check(out["judge"] == expected, f"verdict table: { {k: (v, expected[k]) for k, v in out['judge'].items() if v != expected[k]} }")


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Project:
    def __init__(self, root: Path, node: str, spec: str, support: str | None = None):
        self.root, self.node = root, node
        (root / "cypress/e2e").mkdir(parents=True)
        (root / "node_modules/cypress").mkdir(parents=True)
        (root / "node_modules/cypress/index.js").write_text(FAKE_CYPRESS)
        (root / "package.json").write_text("{}")
        self.spec = root / "cypress/e2e/a.cy.js"
        self.spec.write_text(spec)
        self.support = None
        if support is not None:
            (root / "cypress/support").mkdir()
            self.support = root / "cypress/support/e2e.js"
            self.support.write_text(support)
        (root / "cypress.config.mjs").write_text("export default { e2e: {} };" if support is not None else "export default { e2e: { supportFile: false } };")
        self.log = root.parent / f"{root.name}-log.jsonl"
        self.rules = root.parent / f"{root.name}-rules.json"

    def env(self, watch: list[str] | None = None) -> dict:
        return {"PATH": f"{Path(self.node).parent}:/usr/bin:/bin", "FAKE_LOG": str(self.log), "FAKE_RULES": str(self.rules),
                "FAKE_WATCH": json.dumps(watch or [])}

    def flip(self, rules: list[dict], *args: str, watch: list[str] | None = None) -> tuple[subprocess.CompletedProcess, list[dict]]:
        self.rules.write_text(json.dumps(rules))
        self.log.write_text("")
        done = subprocess.run([self.node, str(FLIPPER), "--cwd", str(self.root), *args], capture_output=True, text=True, timeout=180, env=self.env(watch))
        calls = [json.loads(line) for line in self.log.read_text().splitlines() if line]
        return done, calls

    def leftovers(self) -> list[str]:
        state = self.root / STATE
        return sorted(path.name for path in state.iterdir()) if state.is_dir() else []


def passed(title: list[str], **record) -> dict:
    return {"title": title, "state": "passed", "record": record}


def failed(title: list[str], **record) -> dict:
    return {"title": title, "state": "failed", "record": record}


def test_runs(node: str) -> None:
    title, other = ["counter", "counts"], ["counter", "other"]
    with tempfile.TemporaryDirectory() as temporary:
        project = Project(Path(temporary).resolve() / "p", node, FLIP_SPEC, support="// project support\n")
        before = sha(project.spec)
        target = f"{project.spec}:4"

        # Live: the flipped run fails at the inverted site.
        live = [
            {"when": ["__rgSite"], "tests": [failed(title, sites={"1": {"enqueued": 1, "in": 0, "out": 0, "results": ["unfinished"]}},
                                                    err={"line": 2, "column": 1, "file": str(project.spec)}), {"title": other, "state": "pending", "record": None}]},
            {"when": [], "tests": [passed(title), {"title": other, "state": "pending", "record": None}]},
        ]
        done, calls = project.flip(live, "--target", target)
        check(done.returncode == 0, f"flip failed: {done.stderr}")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flipped-fails-as-expected", f"live site: {row['flip']} ({row['reason']})")
        check(row["selectionSource"] == "enclosing test" and row["tests"] == ["counts"], "the enclosing test is selected by title")
        check(len(calls) == 2 and calls[0]["text"] == FLIP_SPEC and "__rgSite(1),\"not.have.text\"" in calls[1]["text"], "original run first, then the flipped spec")
        check(not calls[0]["journal"] and calls[1]["journal"], "the journal exists exactly while the spec is modified")
        for call in calls:
            config = call["config"]
            check(config["retries"] == 0 and config["video"] is False and config["screenshotOnRunFailure"] is False and
                  config["trashAssetsBeforeRuns"] is False, f"config overrides: {config}")
            check(call["only"] == ["counts"] and call["supportExists"], "the recorder selects the test and the support file exists during the run")
            check(call["support"].startswith("// @ts-nocheck\nimport " + json.dumps(str(project.support))), "the temporary support file imports the project's own first")
            check(not Path(config["supportFile"]).exists(), "the temporary support file is removed after the run")
        check(sha(project.spec) == before and project.leftovers() == [], f"restored byte-for-byte, no state left: {project.leftovers()}")

        # Not live: the flipped run still passes and the site never ran.
        done, _ = project.flip([{"when": [], "tests": [passed(title)]}], "--target", target)
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flipped-still-passes" and row["stillPassingTests"] == ["counter > counts"], f"dead site: {row['flip']} ({row['reason']})")

        # Both polarities pass: inconclusive, never a false green claim.
        both = [{"when": ["__rgSite"], "tests": [passed(title, sites={"1": {"enqueued": 1, "in": 0, "out": 0, "results": ["passed"]}})]},
                {"when": [], "tests": [passed(title)]}]
        done, _ = project.flip(both, "--target", target)
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flip-error" and "both polarities" in row["reason"], f"both polarities: {row['flip']} ({row['reason']})")

        # Original not green, spec error, launch error, recorder mismatch: flip-error and no modification.
        for rules, needle in (
            ([{"when": [], "tests": [failed(title)]}], "not green"),
            ([{"when": [], "specError": "SyntaxError", "tests": []}], "spec error"),
            ([{"when": [], "launchError": "Could not find a Cypress configuration file"}], "could not run"),
            ([{"when": [], "tests": [{"title": title, "state": "passed", "record": None}]}], "recorder data is missing"),
        ):
            done, calls = project.flip(rules, "--target", target)
            row = json.loads(done.stdout)["candidates"][0]
            check(row["flip"] == "flip-error" and needle in row["reason"], f"{needle}: {row['flip']} ({row['reason']})")
            # A run without any result (launch error) is retried once; nothing else is.
            check(len(calls) == (2 if needle == "could not run" else 1) and sha(project.spec) == before, f"{needle}: the spec must not be flipped")
            check(all(call["text"] == FLIP_SPEC for call in calls), f"{needle}: only the unmodified spec ran")

        # The selected test did not run (hidden by a .only): not-reached.
        done, calls = project.flip([{"when": [], "tests": [{"title": title, "state": "pending", "record": None}]}], "--target", target)
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "not-reached" and len(calls) == 1, f"hidden test: {row['flip']} ({row['reason']})")

        # Timeout of the flipped run: flip-error, restored.
        started = time.time()
        done, _ = project.flip([{"when": ["__rgSite"], "hang": True}, {"when": [], "tests": [passed(title)]}], "--target", target, "--flip-timeout", "2")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flip-error" and row["reason"].startswith("timeout"), f"timeout: {row['flip']} ({row['reason']})")
        check(time.time() - started < 60 and sha(project.spec) == before and project.leftovers() == [], "a timed-out run is bounded and restored")

        # A comma in a spec path cannot be passed to --spec: an error row, nothing runs. (Such a
        # path can only arrive through --scan: --target and --spec are comma-separated lists.)
        odd = project.root / "cypress/e2e/a,b.cy.js"
        odd.write_text(FOCUS_SPEC)
        scan = project.root.parent / "comma-scan.json"
        scan.write_text(json.dumps({"findings": [{"patternId": "#7", "severity": "P0", "file": str(odd), "line": 2, "column": 3,
                                                  "start": FOCUS_SPEC.index("it.only"), "end": FOCUS_SPEC.index("it.only") + 7}]}))
        done, calls = project.flip([{"when": [], "tests": [passed(title)]}], "--scan", str(scan))
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "only-error" and "comma" in row["reason"] and calls == [], f"comma in a spec path: {row['flip']} ({row['reason']})")
        odd.unlink()

        # Excluded: outside the project, node_modules, no site.
        done, calls = project.flip([{"when": [], "tests": [passed(title)]}], "--target", f"{project.spec}:3", "--target", "/etc/hosts:1",
                                   "--target", f"{project.root}/node_modules/cypress/index.js:2")
        rows = json.loads(done.stdout)["candidates"]
        check([row["flip"] for row in rows] == ["flip-excluded"] * 3 and calls == [], f"excluded rows run nothing: {[row['reason'] for row in rows]}")

        # SIGKILL while the spec is flipped: the journal survives, the next run refuses, --recover
        # restores. The Cypress run must not outlive the flipper:
        #   flipper only killed     -> the runner notices its owner is gone and kills the run's group
        #   flipper + runner killed -> the orphaned group is killed by --recover (its owner is dead)
        def orphans() -> list[str]:
            listed = subprocess.run(["pgrep", "-f", str(project.root / STATE)], capture_output=True, text=True).stdout.split()
            return listed

        for whole_session in (False, True):
            project.rules.write_text(json.dumps([{"when": ["__rgSite"], "hang": True}, {"when": [], "tests": [passed(title)]}]))
            project.log.write_text("")
            process = subprocess.Popen([node, str(FLIPPER), "--cwd", str(project.root), "--target", target, "--flip-timeout", "120"],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=project.env(), start_new_session=True)
            try:
                deadline = time.time() + 60
                while time.time() < deadline and len(project.log.read_text().splitlines()) < 2:
                    time.sleep(0.1)
                check(len(project.log.read_text().splitlines()) == 2 and sha(project.spec) != before and orphans(), "the flipped run started")
                if whole_session:
                    os.killpg(process.pid, signal.SIGKILL)  # the flipper and the runner; the run's own group survives
                else:
                    os.kill(process.pid, signal.SIGKILL)
                process.wait(timeout=30)
                if whole_session:
                    time.sleep(1.5)
                    check(orphans(), "with the runner killed too, the detached Cypress group is orphaned")
                else:
                    deadline = time.time() + 20
                    while time.time() < deadline and orphans():
                        time.sleep(0.2)
                    check(not orphans(), f"the runner must stop the Cypress run once the flipper is gone: {orphans()}")
                check(sha(project.spec) != before and "journal.json" in project.leftovers(), "after SIGKILL the spec is still flipped and journaled")
                refused = subprocess.run([node, str(FLIPPER), "--cwd", str(project.root), "--target", target], capture_output=True, text=True, timeout=60, env=project.env())
                check(refused.returncode == 3 and "--recover" in refused.stderr, f"a second run must refuse: {refused.returncode} {refused.stderr}")
                recovered = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(project.root)], capture_output=True, text=True, timeout=60, env=project.env())
                result = json.loads(recovered.stdout)
                check(recovered.returncode == 0 and result["status"] == "restored" and result["temporaryFilesRemoved"] >= 1, f"recover: {recovered.stdout} {recovered.stderr}")
                check(result["processGroupsKilled"] == (1 if whole_session else 0), f"orphaned groups killed by --recover: {result}")
                time.sleep(0.5)
                check(not orphans(), f"no Cypress process of this project is left after --recover: {orphans()}")
                check(sha(project.spec) == before and project.leftovers() == [], f"recovered byte-for-byte, no state left: {project.leftovers()}")
            finally:
                for group in (process.pid,):
                    try:
                        os.killpg(group, signal.SIGKILL)
                    except (ProcessLookupError, PermissionError):
                        pass
                subprocess.run(["pkill", "-9", "-f", str(project.root / STATE)], check=False)

        # --recover never follows a symlinked state directory.
        elsewhere = project.root.parent / "elsewhere"
        elsewhere.mkdir()
        (elsewhere / "cypress-support-999999-1.js").write_text("keep")
        state = project.root / STATE
        if state.exists():
            state.rmdir()
        state.symlink_to(elsewhere)
        refused = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(project.root)], capture_output=True, text=True, timeout=60, env=project.env())
        check(refused.returncode == 3 and "symbolic link" in refused.stderr, f"a symlinked state directory must be refused: {refused.returncode} {refused.stderr}")
        check((elsewhere / "cypress-support-999999-1.js").read_text() == "keep", "nothing behind the symlink is deleted")
        state.unlink()

        # --record: unmodified run, per-test evidence and flags.
        project.rules.write_text(json.dumps([{"when": [], "tests": [
            passed(title, asserts=0), passed(other, assertsFailed=["expected a to equal b"], uncaught=["boom"])]}]))
        project.log.write_text("")
        recorded = subprocess.run([node, str(FLIPPER), "--cwd", str(project.root), "--record", "cypress/e2e/a.cy.js"], capture_output=True, text=True, timeout=60, env=project.env())
        check(recorded.returncode == 0, f"record failed: {recorded.stderr}")
        tests = json.loads(recorded.stdout)["tests"]
        check(tests[0]["flags"] == ["passed-without-explicit-assertion"] and
              tests[1]["flags"] == ["passed-with-swallowed-failure", "passed-with-swallowed-uncaught-exception"], f"record flags: {[t['flags'] for t in tests]}")
        check(json.loads(project.log.read_text().splitlines()[0])["only"] is None and sha(project.spec) == before, "--record runs the unmodified spec")

    # Inside a git checkout the lock and journal live at the repository root (shared with the
    # Playwright flip); the temporary support file stays inside the Cypress project.
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary).resolve() / "repo"
        (root / ".git").mkdir(parents=True)
        project = Project(root / "app", node, FLIP_SPEC)
        before = sha(project.spec)
        rules = [{"when": ["__rgSite"], "hang": True}, {"when": [], "tests": [passed(title)]}]
        done, calls = project.flip(rules, "--target", f"{project.spec}:4", "--flip-timeout", "2")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flip-error" and row["reason"].startswith("timeout"), f"nested project: {row['flip']} ({row['reason']})")
        check(all(call["config"]["supportFile"].startswith(str(project.root / STATE)) for call in calls), "temporary files stay in the Cypress project")
        check((root / STATE).is_dir() and not (project.root / STATE).exists(), "the lock directory is at the repository root; the run directory is removed")
        check(sha(project.spec) == before and sorted(path.name for path in (root / STATE).iterdir()) == [], "nested project restored, no state left")

    # Review fixes: reach is keyed by spec + full title path; a failing flip in any reaching test
    # means live; an inconclusive test never becomes a verdict.
    with tempfile.TemporaryDirectory() as temporary:
        twin = '''describe("A", () => {
  it("same", () => {
    cy.get("h1").should("have.text", "Counter");
  });
});
describe("B", () => {
  it("same", () => {});
});
'''
        project = Project(Path(temporary).resolve() / "p", node, twin)
        site = {"1": {"enqueued": 1, "in": 0, "out": 0, "results": ["unfinished"]}}
        rules = [{"when": ["__rgSite"], "tests": [failed(["A", "same"], sites=site), passed(["B", "same"])]},
                 {"when": [], "tests": [passed(["A", "same"]), passed(["B", "same"])]}]
        done, _ = project.flip(rules, "--target", f"{project.spec}:3")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flipped-fails-as-expected" and [entry["test"] for entry in row["perTest"]] == ["A > same"],
              f"a same-titled test in another describe is not judged: {row['flip']} ({row['reason']})")
        done, _ = project.flip([{"when": [], "tests": [passed(["B", "same"])]}], "--target", f"{project.spec}:3")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "not-reached", f"only the same-titled twin ran: {row['flip']} ({row['reason']})")
        done, _ = project.flip([{"when": [], "tests": [passed(["A", "same"]), passed(["A", "same"])]}], "--target", f"{project.spec}:3")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flip-error" and "share the title path" in row["reason"], f"duplicate title paths: {row['flip']} ({row['reason']})")

        helper = '''function verify(strict) {
  if (strict) {
    cy.get("h1").should("have.text", "Counter");
  }
}
describe("A", () => {
  it("strict", () => { verify(true); });
  it("lax", () => { verify(false); });
  it("odd", () => { verify(false); });
});
'''
        project.spec.write_text(helper)
        reach = {"0": 1}
        both = {"1": {"enqueued": 1, "in": 0, "out": 0, "results": ["passed"]}}
        originals = [passed(["A", "strict"]), passed(["A", "lax"]), passed(["A", "odd"])]
        mixed = [{"when": ["__rgSite"], "tests": [failed(["A", "strict"], sites=site, reach=reach), passed(["A", "lax"], reach=reach), passed(["A", "odd"], reach=reach)]},
                 {"when": ["if (false)"], "tests": originals}, {"when": [], "tests": originals}]
        done, _ = project.flip(mixed, "--target", f"{project.spec}:2")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flipped-fails-as-expected" and row["mixed"] is True and row["stillPassingTests"] == ["A > lax", "A > odd"],
              f"a failing flip in any reaching test means live: {row['flip']} ({row['reason']})")
        unclear = [{"when": ["__rgSite"], "tests": [passed(["A", "strict"], sites=both, reach=reach), passed(["A", "lax"], reach=reach), passed(["A", "odd"], reach=reach)]},
                   {"when": ["if (false)"], "tests": originals}, {"when": [], "tests": originals}]
        done, _ = project.flip(unclear, "--target", f"{project.spec}:2")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "flip-error" and "both polarities" in row["reason"], f"an inconclusive test blocks still-passes: {row['flip']} ({row['reason']})")

        # A swallowed failure elsewhere in the original test does not turn "both polarities" into a
        # verdict; only a trace run that shows the swallow at this site does.
        swallowed_elsewhere = [passed(["A", "strict"], assertsFailed=["expected 1 to equal 2"])]
        for trace_sites, expected in (({"1": {"enqueued": 1, "in": 0, "out": 0, "results": ["passed"]}}, "flip-error"),
                                      ({"1": {"enqueued": 1, "in": 0, "out": 0, "results": ["unfinished"]}}, "flipped-still-passes")):
            rules = [{"when": ["__rgSite", "not.have.text"], "tests": [passed(["A", "strict"], sites=both, reach=reach)]},
                     {"when": ["__rgSite"], "tests": [passed(["A", "strict"], sites=trace_sites, reach=reach)]},
                     {"when": ["if (false)"], "tests": swallowed_elsewhere}, {"when": [], "tests": swallowed_elsewhere}]
            project.spec.write_text(helper.replace('it("lax", () => { verify(false); });\n  it("odd", () => { verify(false); });\n', ""))
            done, calls = project.flip(rules, "--target", f"{project.spec}:2")
            row = json.loads(done.stdout)["candidates"][0]
            check(row["flip"] == expected, f"swallow elsewhere vs at the site: {row['flip']} != {expected} ({row['reason']})")
            check(any("__rgSite" in call["text"] and "not.have.text" not in call["text"] for call in calls), "the trace run carries markers without the inversion")

    # Focus removal (#7).
    with tempfile.TemporaryDirectory() as temporary:
        project = Project(Path(temporary).resolve() / "p", node, FOCUS_SPEC)
        before = sha(project.spec)
        rules = [{"when": ["it.only"], "tests": [passed(["counter", "a"])]},
                 {"when": [], "tests": [passed(["counter", "a"]), passed(["counter", "b"]), failed(["counter", "c"], err={"message": "expected 1 to equal 2"})]}]
        done, calls = project.flip(rules, "--target", f"{project.spec}:2")
        check(done.returncode == 0, f"only run failed: {done.stderr}")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "only-hides-tests", f"focus removal: {row['flip']} ({row['reason']})")
        check([(test["title"], test["line"], test["state"]) for test in row["hiddenTests"]] == [("counter > b", 3, "passed"), ("counter > c", 4, "failed")],
              f"hidden tests: {row['hiddenTests']}")
        check(row["hiddenTests"][1]["error"] == "expected 1 to equal 2" and [test["title"] for test in row["staticHidden"]] == ["counter > b", "counter > c"],
              "hidden test error and static list")
        check("it.only" in calls[0]["text"] and "it.only" not in calls[1]["text"] and calls[0]["only"] is None, "the whole spec runs, then without .only")
        check(sha(project.spec) == before and project.leftovers() == [], "focus removal restores the spec")
        done, _ = project.flip([{"when": [], "tests": [passed(["counter", "a"])]}], "--target", f"{project.spec}:2")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "only-hides-nothing", f"no hidden test: {row['flip']}")

    # Handler disable (#3b): in the spec, and in the support file with --spec.
    with tempfile.TemporaryDirectory() as temporary:
        project = Project(Path(temporary).resolve() / "p", node, HANDLER_SPEC, support='Cypress.on("fail", () => false);\n')
        before, support_before = sha(project.spec), sha(project.support)
        a, b = ["counter", "a"], ["counter", "b"]
        masks = [{"when": ["rg-disabled:uncaught:exception"], "tests": [failed(a, err={"message": "The following error originated from your application code\n> boom"}), passed(b)]},
                 {"when": [], "tests": [passed(a, uncaught=["boom"]), passed(b)]}]
        done, calls = project.flip(masks, "--target", f"{project.spec}:1")
        check(done.returncode == 0, f"handler run failed: {done.stderr}")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "handler-masks-failure" and [entry["test"] for entry in row["maskedTests"]] == ["counter > a"], f"masking handler: {row['flip']} ({row['reason']})")
        check(row["originalRun"]["swallowedUncaughtExceptions"] == [{"test": "counter > a", "uncaught": ["boom"]}], "passive uncaught evidence from the original run")
        check(calls[1]["text"].startswith('Cypress.on("rg-disabled:uncaught:exception"') and calls[0]["only"] is None, "a top-level handler reruns the whole spec")
        done, _ = project.flip([{"when": [], "tests": [passed(a), passed(b)]}], "--target", f"{project.spec}:1")
        check(json.loads(done.stdout)["candidates"][0]["flip"] == "handler-inert", "an idle handler is inert")
        done, _ = project.flip([{"when": ["rg-disabled:uncaught:exception"], "hang": True}, {"when": [], "tests": [passed(a), passed(b)]}],
                               "--target", f"{project.spec}:1", "--flip-timeout", "2")
        check(json.loads(done.stdout)["candidates"][0]["flip"] == "handler-error", "a handler timeout is an error verdict")

        done, calls = project.flip([{"when": [], "tests": [passed(a)]}], "--target", f"{project.support}:1")
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "not-reached" and calls == [], f"a support-file handler needs --spec: {row['flip']}")
        support_rules = [{"when": ['"rg-disabled:fail"'], "tests": [failed(a), failed(b)]}, {"when": [], "tests": [passed(a, assertsFailed=["expected x"]), passed(b)]}]
        done, calls = project.flip(support_rules, "--target", f"{project.support}:1", "--spec", "cypress/e2e/a.cy.js", watch=["cypress/support/e2e.js"])
        row = json.loads(done.stdout)["candidates"][0]
        check(row["flip"] == "handler-masks-failure" and len(row["maskedTests"]) == 2 and row["selectionSource"] == "--spec", f"support handler: {row['flip']} ({row['reason']})")
        check(row["originalRun"]["failedAssertionsInPassingTests"] == [{"test": "counter > a", "assertsFailed": ["expected x"]}], "passive failed-assertion evidence")
        check(sha(project.spec) == before and sha(project.support) == support_before and project.leftovers() == [], "handler runs restore both files")


def test_cases() -> None:
    spec = importlib.util.spec_from_file_location("cypress_flip_fixtures", RUNNER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    cases = module.load_module().CASES
    check(module.validate(cases) == [], f"case validation: {module.validate(cases)}")
    kinds = {kind: sum(case["kind"] == kind for case in cases) for kind in ("tp", "guard", "edge")}
    check(kinds["tp"] >= 8 and kinds["guard"] >= 6, f"fixture balance: {kinds}")
    broken = [dict(cases[0], expect={"flip": "flipped-fails-as-expected"})]
    check(any("tp case must expect" in error for error in module.validate(broken + cases[10:11])), "a tp case with a non-exposing verdict is rejected")


def test_recover_group_identity(node: str) -> None:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary).resolve()
        state = root / STATE
        state.mkdir()
        (root / "package.json").write_text("{}")
        # A live group carries the generic state path, but not this recorded job path.
        sleeper = subprocess.Popen([node, "-e", "setInterval(() => {}, 1000)", str(state / "other-job.json")],
                                   start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        group = state / "cypress-group-999-1.json"
        job = state / "cypress-job-999-1.json"
        group.write_text(json.dumps({"pgid": sleeper.pid, "owner": 99999999, "job": str(job)}))
        bin_dir = root / "bin"
        bin_dir.mkdir()
        pgrep = bin_dir / "pgrep"
        pgrep.write_text(f'#!/bin/sh\nprintf "%s\\n" "{sleeper.pid} {state / "other-job.json"}"\n')
        pgrep.chmod(0o755)
        env = {**os.environ, "PATH": f"{bin_dir}:/usr/bin:/bin"}
        try:
            # A held project lock must stop recovery before any group signal.
            (state / "lock").write_text(json.dumps({"pid": os.getpid()}))
            locked = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(root)], capture_output=True, text=True, timeout=30, env=env)
            check(locked.returncode == 3 and sleeper.poll() is None, f"recover respects project lock: {locked.stderr}")
            (state / "lock").unlink()
            recovered = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(root)], capture_output=True, text=True, timeout=30, env=env)
            check(recovered.returncode == 0 and json.loads(recovered.stdout)["processGroupsKilled"] == 0 and sleeper.poll() is None,
                  f"recover refuses a reused group without its exact job: {recovered.stdout} {recovered.stderr}")
            match = subprocess.Popen([node, "-e", "setInterval(() => {}, 1000)", str(job)],
                                     start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                group.write_text(json.dumps({"pgid": match.pid, "owner": 99999999, "job": str(job)}))
                pgrep.write_text(f'#!/bin/sh\nprintf "%s\\n" "{match.pid} {job}"\n')
                positive = subprocess.run([node, str(FLIPPER), "--recover", "--cwd", str(root)], capture_output=True, text=True, timeout=30, env=env)
                match.wait(timeout=10)
                check(positive.returncode == 0 and json.loads(positive.stdout)["processGroupsKilled"] == 1 and match.returncode != 0,
                      f"recover kills the exact recorded job: {positive.stdout} {positive.stderr}")
            finally:
                if match.poll() is None:
                    os.killpg(match.pid, signal.SIGKILL)
                    match.wait(timeout=10)
        finally:
            if sleeper.poll() is None:
                os.killpg(sleeper.pid, signal.SIGKILL)
            sleeper.wait(timeout=10)


def main() -> None:
    node = node_binary()
    test_plan(node)
    test_runs(node)
    test_recover_group_identity(node)
    test_cases()
    print("test-cypress-flip: OK")


if __name__ == "__main__":
    main()
