#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Dependency-free guards for contract-preserving reviewer replacements.

Live semantic checks of the extracted table run separately via
scripts/evals/run-assertion-contract-probes.cjs.
"""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
REFS = ROOT / "packages/scanner/contracts"


class AssertionContracts(unittest.TestCase):
    def test_raw_predicates_keep_their_own_replacement(self):
        patterns = (REFS / "pattern-reference.md").read_text()
        for read, matcher in [
            ("textContent", "toBe"),
            ("innerText", "toBe"),
            ("innerText", "toContain"),
            ("allTextContents", "toContain"),
        ]:
            source = f"expect(await x.{read}()).{matcher}(v)"
            expected = f"await expect.poll(() => x.{read}()).{matcher}(v)"
            for filename in ("fix-replacements.md",):
                with self.subTest(filename=filename, source=source):
                    replacements = []
                    for line in (REFS / filename).read_text().splitlines():
                        if line.startswith("|"):
                            cells = line.split("|")
                            if f"`{source}`" in cells[1]:
                                replacements.append(cells[2].strip())
                    self.assertEqual(replacements, [f"`{expected}`"])
            if (read, matcher) != ("innerText", "toContain"):
                with self.subTest(reference="pattern-reference.md", source=source):
                    self.assertIn(f"await expect.poll(() => el.{read}()).{matcher}(x)", patterns)

    def test_compound_visibility_retains_or(self):
        text = (REFS / "pattern-reference.md").read_text()
        row = next(line for line in text.splitlines() if "**Compound boolean expression**" in line)
        self.assertIn("await expect.poll(async () => (await a.isVisible()) || (await b.isVisible())).toBe(true)", row)
        self.assertNotIn("page.locator('.a, .b')", row)

    def test_rendered_text_substring_keeps_its_source_and_matcher(self):
        text = (REFS / "fix-replacements.md").read_text()
        row = next(line for line in text.splitlines()
                   if "expect(await x.innerText()).toContain(v)" in line)
        self.assertIn("await expect.poll(() => x.innerText()).toContain(v)", row)
        self.assertNotIn("toContainText", row)

    def test_cypress_query_existence_is_not_removed_by_each(self):
        text = (REFS / "pattern-reference.md").read_text()
        self.assertFalse("`cy.get('body').find('.row').each(...)` after a passing parent" in text)
        self.assertTrue("cy.wrap([]).each" in text)
        self.assertTrue("implicit existence" in text)

    def test_snapshot_and_actionability_are_not_temporal_or_visibility_proofs(self):
        text = (REFS / "fix-replacements.md").read_text()
        for bad in ["scrollIntoView ensures interactability", "Visibility check covers force's purpose", 'Snapshot-of-absence semantic ("never appeared")', "Adding `await` makes it auto-retry"]:
            with self.subTest(bad=bad):
                self.assertFalse(bad in text, f"Unsafe guidance remains: {bad}")


if __name__ == "__main__":
    unittest.main()
