#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Read the published skills.sh security audits for this repository's skills.

skills.sh shows three partner audits per skill: Gen Agent Trust Hub, Socket and
Snyk. A provider passes when its detail status is "pass", or, without a detail
record, when its risk is "safe" with no alerts. Anything else fails, including a
skill with no audit record yet. --report-only prints the same verdicts as
warnings and exits 0. The endpoints are the undocumented ones the skills CLI
uses; an unreachable or malformed response fails rather than passing silently.
Read-only: two kinds of HTTPS GET, no credentials.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import urllib.parse
import urllib.request

BATCH_URL = "https://www.skills.sh/tele/audit"
DETAIL_URL = "https://skills.sh/api/v1/skills/audit"
PROVIDERS = (("ath", "agent-trust-hub", "Gen Agent Trust Hub"), ("socket", "socket", "Socket"), ("snyk", "snyk", "Snyk"))
TIMEOUT_SECONDS = 20


def fetch_json(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "e2e-skills-ci", "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        return json.load(response)


def provider_verdict(batch, detail) -> tuple[bool, str]:
    if isinstance(detail, dict) and isinstance(detail.get("status"), str):
        status = detail["status"].lower()
        risk = detail.get("riskLevel") or (batch or {}).get("risk") or "unknown"
        return status == "pass", f"{status} (risk {str(risk).lower()})"
    if not isinstance(batch, dict):
        return False, "not audited"
    risk = str(batch.get("risk", "unknown")).lower()
    alerts = batch.get("alerts") or 0
    return risk == "safe" and alerts == 0, f"risk {risk}, alerts {alerts}"


def evaluate(skills: list[str], batch_body, details: dict) -> list[tuple[str, str, bool, str]]:
    """Return (skill, provider label, ok, text) for every skill and provider."""
    if not isinstance(batch_body, dict):
        raise ValueError("unexpected skills.sh batch response")
    rows = []
    for skill in skills:
        value = batch_body.get(skill)
        record: dict = value if isinstance(value, dict) else {}
        by_slug = {item.get("slug"): item for item in details.get(skill, []) if isinstance(item, dict)}
        for key, slug, label in PROVIDERS:
            ok, text = provider_verdict(record.get(key), by_slug.get(slug))
            rows.append((skill, label, ok, text))
    return rows


def fetch_all(source: str, skills: list[str]) -> tuple[dict, dict]:
    query = urllib.parse.urlencode({"source": source, "skills": ",".join(skills)})
    batch = fetch_json(f"{BATCH_URL}?{query}")
    details = {}
    for skill in skills:
        body = fetch_json(f"{DETAIL_URL}/{urllib.parse.quote(source, safe='')}/{urllib.parse.quote(skill, safe='')}")
        audits = body.get("audits") if isinstance(body, dict) else None
        details[skill] = audits if isinstance(audits, list) else []
    return batch, details


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n", 1)[0])
    parser.add_argument("--source", required=True, help="owner/repo as listed on skills.sh")
    parser.add_argument("--skills-dir", type=Path, default=Path("skills"))
    parser.add_argument("--report-only", action="store_true")
    args = parser.parse_args(argv)
    skills = sorted(path.parent.name for path in args.skills_dir.glob("*/SKILL.md"))
    if not skills:
        print(f"::error title=skills.sh audit::no skills found under {args.skills_dir}")
        return 1
    try:
        rows = evaluate(skills, *fetch_all(args.source, skills))
    except Exception as error:  # network, HTTP or shape errors all mean "not verified"
        level = "warning" if args.report_only else "error"
        print(f"::{level} title=skills.sh audit::could not read skills.sh audits: {error}")
        return 0 if args.report_only else 1
    failed = [row for row in rows if not row[2]]
    level = "warning" if args.report_only else "error"
    for skill, label, ok, text in rows:
        print(f"{skill:28} {label:20} {'PASS' if ok else 'FAIL'}  {text}")
    for skill, label, _, text in failed:
        print(f"::{level} title=skills.sh audit::{skill}: {label} {text}")
    print(f"skills.sh audit: {len(rows) - len(failed)}/{len(rows)} provider verdicts pass")
    return 1 if failed and not args.report_only else 0


if __name__ == "__main__":
    sys.exit(main())
