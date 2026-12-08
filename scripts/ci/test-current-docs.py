#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Current product documentation, taxonomy, safety and routing contracts.

Historical report prose remains in test-reviewer-doc-contracts.py and runs only
through ci-evidence.sh. Importing that module performs no evidence reads.
"""
import importlib.util
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("doc_contracts", ROOT / "scripts/ci/test-reviewer-doc-contracts.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.verify_current_docs()
# Setup is an entry point outside the installed skills: guard its routing too.
setup = (ROOT / "SETUP.md").read_text(encoding="utf-8")
for instruction in (
    "Do not treat every nonzero exit as an installation failure.",
    "Missing generation-only setup does not block review.",
    "A missing or rejected scanner runtime blocks the scanner-backed review",
    "Exit 1 with confirmed findings is a successful scan result",
    "Preserve INCOMPLETE in the final report",
    "If the user already requested a review, continue without asking again.",
    "Provide a copyable continuation prompt",
):
    assert instruction in setup, f"Setup routing missing: {instruction}"
assert "stop and report if a step fails" not in setup
assert "## 6. Offer a review" not in setup
print("current documentation contracts: pass")
