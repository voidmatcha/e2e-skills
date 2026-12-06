#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Regenerate references/patterns/<id>.md from the canonical pattern-reference.md.

Each generated file is one header line plus the exact bytes of one `#### <id>.`
section, so a host can select the patterns it needs and read each file whole
within its tool-output limit. A section that would exceed MAX_FILE_BYTES is
split at its sub-pattern headings (`**4g. ...`) into `<id>.md`, `<id>-2.md`, ...;
each part names the next one so a host that reads `<id>.md` finds the rest. pattern-reference.md stays the single source of
truth; scripts/ci/test-reviewer-doc-contracts.py fails when these copies drift.
It also regenerates references/fix-replacements.md, the exact §4.1 Canonical
Replacements section of applying-fixes.md, so a review that only quotes a §4.1
row need not read the whole Phase 4 contract.
Usage: python3 scripts/dev/split-pattern-reference.py [--check]
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REFERENCES = ROOT / "skills" / "e2e-reviewer" / "references"
SOURCE = REFERENCES / "pattern-reference.md"
TARGET = REFERENCES / "patterns"
HEADER = ("<!-- Generated from ../pattern-reference.md by scripts/dev/split-pattern-reference.py; "
          "edit the source, not this copy. -->\n")


# The reviewer keeps each tool step under about 30 KB (SKILL.md), and Claude Code
# truncates a tool result at 30,000 characters, so no generated file may exceed this.
MAX_FILE_BYTES = 30_000


def size(text):
    return len(text.encode("utf-8"))


def part_name(pattern_id, number):
    return f"{pattern_id}.md" if number == 1 else f"{pattern_id}-{number}.md"


def split_section(pattern_id, body):
    """Return {file name: text}; one file unless the section is over MAX_FILE_BYTES."""
    if size(HEADER + body) <= MAX_FILE_BYTES:
        return {f"{pattern_id}.md": HEADER + body}
    chunks = re.split(rf"(?m)^(?=\*\*{re.escape(pattern_id)}[a-z]\. )", body)
    # Leave room for the generated part header and continuation line.
    budget = MAX_FILE_BYTES - size(HEADER) - 400
    parts, current = [], ""
    for chunk in chunks:
        if size(chunk) > budget:
            raise ValueError(f"pattern #{pattern_id}: a sub-pattern block is {size(chunk)} bytes, over the "
                             f"{MAX_FILE_BYTES}-byte per-file cap; shorten it or add a sub-pattern heading")
        if current and size(current + chunk) > budget:
            parts.append(current)
            current = ""
        current += chunk
    parts.append(current)
    total, files = len(parts), {}
    for number, text in enumerate(parts, 1):
        lead = "" if number == 1 else (
            f"**Pattern #{pattern_id}, part {number} of {total}.** Continues `{part_name(pattern_id, number - 1)}`; "
            f"the #{pattern_id} contract is all {total} parts together.\n\n")
        tail = "" if number == total else (
            f"\n**Continued in `{part_name(pattern_id, number + 1)}`.** This is part {number} of {total} of pattern "
            f"#{pattern_id}; read every part before applying any #{pattern_id} contract.\n")
        files[part_name(pattern_id, number)] = HEADER + lead + text + tail
    return files


def expected_files(source_text):
    lines = source_text.splitlines(keepends=True)
    starts = [(index, match.group(1)) for index, line in enumerate(lines)
              if (match := re.match(r"#### (\d+b?)\. ", line))]
    files = {}
    for position, (start, pattern_id) in enumerate(starts):
        end = starts[position + 1][0] if position + 1 < len(starts) else len(lines)
        body = "".join(lines[start:end])
        # A severity heading (### P1/P2 ...) that opens the next tier is not part of this section.
        body = re.split(r"(?m)^### P[012] ", body)[0].rstrip("\n") + "\n"
        files.update(split_section(pattern_id, body))
    for name, text in files.items():
        if size(text) > MAX_FILE_BYTES:
            raise ValueError(f"references/patterns/{name} would be {size(text)} bytes, over {MAX_FILE_BYTES}")
    return files


FIX_SOURCE = REFERENCES / "applying-fixes.md"
FIX_TARGET = REFERENCES / "fix-replacements.md"
FIX_HEADER = ("<!-- Generated from applying-fixes.md §4.1 by scripts/dev/split-pattern-reference.py; "
              "edit the source, not this copy. -->\n")


def expected_fix_replacements(source_text):
    start = source_text.index("### 4.1 Canonical Replacements")
    end = source_text.index("### 4.2 ", start)
    return FIX_HEADER + source_text[start:end].rstrip("\n") + "\n"


def main():
    fix_text = expected_fix_replacements(FIX_SOURCE.read_text(encoding="utf-8"))
    fix_current = FIX_TARGET.read_text(encoding="utf-8") if FIX_TARGET.exists() else None
    files = expected_files(SOURCE.read_text(encoding="utf-8"))
    current = {p.name: p.read_text(encoding="utf-8") for p in TARGET.glob("*.md")} if TARGET.exists() else {}
    if "--check" in sys.argv[1:]:
        if current != files:
            stale = sorted(set(files) ^ set(current)) + sorted(n for n in files if n in current and files[n] != current[n])
            sys.exit(f"references/patterns is stale: {stale}; run python3 scripts/dev/split-pattern-reference.py")
        if fix_current != fix_text:
            sys.exit("references/fix-replacements.md is stale; run python3 scripts/dev/split-pattern-reference.py")
        print(f"references/patterns: {len(files)} files current; fix-replacements.md current")
        return
    TARGET.mkdir(exist_ok=True)
    for name in set(current) - set(files):
        (TARGET / name).unlink()
    for name, text in files.items():
        (TARGET / name).write_text(text, encoding="utf-8")
    FIX_TARGET.write_text(fix_text, encoding="utf-8")
    print(f"wrote {len(files)} files to {TARGET.relative_to(ROOT)} and {FIX_TARGET.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
