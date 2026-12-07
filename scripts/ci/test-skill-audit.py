#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Fixture tests for the skills.sh audit reader used by skill-audit.yml."""

import importlib.util
import io
import json
import re
from contextlib import redirect_stdout
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "scripts/ci/fixtures/skill-audit"
SKILLS = ["skills/e2e-debugger", "skills/e2e-reviewer", "skills/playwright-test-generator"]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SKILLS_SH = load("skills_sh_audit", "scripts/ci/skills-sh-audit.py")


def fixture(name):
    return (FIXTURES / name).read_text(encoding="utf-8")


class SkillsShVerdictTests(unittest.TestCase):
    def setUp(self):
        self.batch = json.loads(fixture("skills-sh-batch.json"))
        self.details = json.loads(fixture("skills-sh-details.json"))
        self.skills = sorted(self.batch)

    def verdicts(self, details=None):
        rows = SKILLS_SH.evaluate(self.skills, self.batch, self.details if details is None else details)
        return {(skill, label): ok for skill, label, ok, _ in rows}

    def test_detail_status_decides(self):
        verdicts = self.verdicts()
        self.assertEqual(len(verdicts), 9)
        self.assertTrue(verdicts[("e2e-reviewer", "Snyk")])  # pass with risk LOW
        self.assertFalse(verdicts[("e2e-debugger", "Snyk")])  # warn
        self.assertFalse(verdicts[("playwright-test-generator", "Snyk")])  # fail
        self.assertTrue(all(verdicts[(skill, "Socket")] for skill in self.skills))

    def test_batch_only_requires_safe_and_no_alerts(self):
        verdicts = self.verdicts(details={})
        self.assertFalse(verdicts[("e2e-reviewer", "Snyk")])  # risk low without a pass record
        self.assertTrue(verdicts[("e2e-reviewer", "Gen Agent Trust Hub")])
        self.batch["e2e-reviewer"]["socket"]["alerts"] = 1
        self.assertFalse(self.verdicts(details={})[("e2e-reviewer", "Socket")])

    def test_unaudited_skill_fails(self):
        self.skills.append("new-skill")
        verdicts = self.verdicts()
        self.assertFalse(any(ok for (skill, _), ok in verdicts.items() if skill == "new-skill"))

    def test_malformed_batch_raises(self):
        with self.assertRaises(ValueError):
            SKILLS_SH.evaluate(self.skills, [], {})


class WorkflowContractTests(unittest.TestCase):
    def setUp(self):
        self.text = (ROOT / ".github/workflows/skill-audit.yml").read_text(encoding="utf-8")

    def test_never_runs_on_pull_requests(self):
        match = re.search(r"(?ms)^on:\n(.*?)^\S", self.text)
        self.assertIsNotNone(match, "skill-audit.yml has no on: block")
        assert match is not None
        triggers = match.group(1)
        self.assertNotIn("pull_request", triggers)
        for event in ("schedule:", "workflow_dispatch:"):
            self.assertIn(event, triggers)
        self.assertNotIn("push:", triggers)

    def test_actions_and_tools_are_pinned(self):
        uses = re.findall(r"uses:\s*(\S+)", self.text)
        self.assertTrue(uses)
        for ref in uses:
            self.assertRegex(ref, r"@[0-9a-f]{40}$", ref)
        # Dependabot needs the exact `@<sha> # vX.Y.Z` form to bump these.
        self.assertEqual(len(re.findall(r"uses: \S+@[0-9a-f]{40} # v\d+\.\d+\.\d+\n", self.text)), len(uses))

    def test_least_privilege(self):
        self.assertEqual(self.text.count("actions/checkout@"), self.text.count("persist-credentials: false"))
        self.assertRegex(self.text, r"(?m)^permissions:\n  contents: read\n\n")
        self.assertNotIn("write", self.text.split("jobs:", 1)[1].replace("--report-only", ""))
        self.assertNotIn("secrets.", self.text)

if __name__ == "__main__":
    unittest.main()
