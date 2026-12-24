#!/bin/bash -p
# Automated convention review for e2e-skills.

builtin set -uo pipefail

# Pin command lookup and discard functions imported from the caller before
# repository resolution or any external command can be influenced by them.
PATH="/usr/bin:/bin:/usr/sbin:/sbin"
builtin export PATH
builtin unset CDPATH ENV BASH_ENV GLOBIGNORE
while IFS= builtin read -r imported_function; do
  builtin unset -f "$imported_function"
done < <(builtin compgen -A function)
builtin shopt -u expand_aliases
builtin unalias -a 2>/dev/null || true

QUIET=0
# --only=NAME[,NAME...] runs just the named sections (spaces as written in the
# section headers). It exists for the parity drift smoke test, which proves
# each mutation is caught by its own check; ci-local.sh and the pre-push hook
# always run every section. A partial run says so in its summary line.
REVIEW_ONLY=""
REVIEW_SECTIONS="Eval metadata|Security|Public skill surface|Skill trigger fixtures|Skill description budget|Reviewer taxonomy parity|Release pins|Framework scope|Inline verdict contract|Markdown links|Docs orphan check|README i18n parity|Language"
for review_arg in "$@"; do
  case "$review_arg" in
    --quiet) QUIET=1 ;;
    --only=?*)
      REVIEW_ONLY="${review_arg#--only=}"
      IFS=',' read -r -a review_requested <<< "$REVIEW_ONLY"
      for review_name in "${review_requested[@]}"; do
        case "|$REVIEW_SECTIONS|" in
          *"|$review_name|"*) ;;
          *) echo "review.sh: unknown --only section: $review_name" >&2; exit 2 ;;
        esac
      done
      ;;
    *) echo "usage: review.sh [--quiet] [--only=SECTION[,SECTION...]]" >&2; exit 2 ;;
  esac
done
review_selected() { [ -z "$REVIEW_ONLY" ] || [[ ",$REVIEW_ONLY," == *",$1,"* ]]; }

SCRIPT_DIR="${BASH_SOURCE[0]%/*}"
[ "$SCRIPT_DIR" = "${BASH_SOURCE[0]}" ] && SCRIPT_DIR="."
REPO_ROOT="$(builtin cd -- "$SCRIPT_DIR/../.." && builtin pwd -P)" || {
  echo "review.sh: cannot resolve repo root" >&2
  exit 1
}
builtin cd -- "$REPO_ROOT" || {
  echo "review.sh: cannot cd to $REPO_ROOT" >&2
  exit 1
}
source "$REPO_ROOT/scripts/ci/lib/init-python-isolation.sh" || exit 2

ERRORS=0
WARNINGS=0
PASSED=0

err() { echo "  [FAIL] $*" >&2; ERRORS=$((ERRORS + 1)); }
warn() { echo "  [WARN] $*" >&2; WARNINGS=$((WARNINGS + 1)); }
ok() { [ "$QUIET" = "1" ] || echo "  [OK] $*"; PASSED=$((PASSED + 1)); }
section() { [ "$QUIET" = "1" ] || { echo ""; echo "-- $* --"; }; }
repo_files() { /usr/bin/git ls-files -co --exclude-standard -- "$@" 2>/dev/null; }

if review_selected "Eval metadata"; then
section "Eval metadata"
eval_log=$(mktemp "${TMPDIR:-/tmp}/e2e-skills-evals.XXXXXX")
if /bin/bash ./scripts/validate-evals.sh >"$eval_log" 2>&1; then
  total=$(grep -oE 'total: [0-9]+ eval\(s\)' "$eval_log" | tail -1 || true)
  ok "validate-evals.sh ${total:-passed}"
else
  err "validate-evals.sh failed"
  [ "$QUIET" = "0" ] && tail -20 "$eval_log" >&2
fi
rm -f "$eval_log"

if run_python scripts/ci/test-eval-schema.py >/dev/null; then
  ok "strict eval schema regression cases"
else
  err "strict eval schema regression cases failed"
fi

if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import pathlib
import sys

sys.path.insert(0, 'scripts/ci/lib')
from strict_json import load_strict, require_exact_keys

errors = []
seen = set()
allowed_entry_keys = {
    'id',
    'title',
    'prompt',
    'expected_output',
    'files',
    'assertions',
}
for path in sorted(pathlib.Path('scripts/evals/skills').glob('*/evals.json')):
    data = load_strict(path)
    require_exact_keys(
        data,
        {'skill_name', 'evals'},
        context=str(path),
    )
    skill = path.parent.name
    if data.get('skill_name') != skill:
        errors.append(f"{path}: skill_name must be {skill!r}")
    if not isinstance(data['evals'], list):
        errors.append(f"{path}: evals must be a list")
        continue
    ids = []
    for index, entry in enumerate(data['evals']):
        if not isinstance(entry, dict):
            errors.append(f"{path}: evals[{index}] must be an object")
            continue
        unknown = sorted(set(entry) - allowed_entry_keys)
        if unknown:
            errors.append(
                f"{path}: evals[{index}] has unknown keys {unknown!r}"
            )
        missing = sorted(
            {'id', 'prompt', 'expected_output', 'assertions'} - set(entry)
        )
        if missing:
            errors.append(
                f"{path}: evals[{index}] is missing keys {missing!r}"
            )
            continue
        eval_id = entry.get('id')
        key = (skill, eval_id)
        if key in seen:
            errors.append(f"{path}: duplicate eval id {eval_id!r}")
        seen.add(key)
        ids.append(eval_id)
        if 'files' in entry and not isinstance(entry['files'], list):
            errors.append(f"{path}: eval {eval_id!r} files must be a list when present")
    if ids != sorted(ids):
        errors.append(f"{path}: eval ids should be sorted")

if errors:
    for error in errors:
        print(error, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "eval names and ids match skill conventions"
  else
    err "eval convention check failed"
  fi
else
  err "python3 not available; cannot run eval convention check"
fi

fi

if review_selected "Security"; then
section "Security"
if [ "${E2E_SKILLS_SKIP_SECURITY:-}" = "1" ]; then
  err "refusing E2E_SKILLS_SKIP_SECURITY=1; standalone review requires security"
else
  security_log=$(mktemp "${TMPDIR:-/tmp}/e2e-skills-security.XXXXXX")
  if /bin/bash -p scripts/ci/pre-push-security.sh --quiet >"$security_log" 2>&1; then
    ok "pre-push-security.sh clean"
  else
    err "pre-push-security.sh blockers found"
    [ "$QUIET" = "0" ] && cat "$security_log" >&2
  fi
  rm -f "$security_log"
fi

scanner_workflow=".github/workflows/e2e-smell-scan.yml"
if [ ! -f "$scanner_workflow" ]; then
  err "missing scanner workflow: $scanner_workflow"
elif grep -qE '@ast-grep/|E2E_SMELL_(AST_GREP_BIN|DISABLE_AST_GREP|NO_AST_GREP_DOWNLOAD)' "$scanner_workflow"; then
  err "workflow injects a retired scanner backend or setting; use the bundled Node scanner"
elif grep -qF "npm i -g" "$scanner_workflow"; then
  err "workflow must not install global npm tools"
else
  ok "workflow uses the bundled scanner without retired backend settings"
fi

fi

if review_selected "Public skill surface"; then
section "Public skill surface"
if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import json
import pathlib
import re
import sys

sys.path.insert(0, 'scripts/ci/lib')
from strict_json import load_manifest_json
from validate_codex import collect_codex_errors
from version_contract import canonical_semver_error
from skill_metadata_contract import collect_openai_manifest_errors

errors = []
skill_dirs = sorted(path for path in pathlib.Path('skills').iterdir() if path.is_dir())
expected = {path.name for path in skill_dirs}


plugin = load_manifest_json(pathlib.Path('.claude-plugin/plugin.json'))
codex_plugin = load_manifest_json(pathlib.Path('.codex-plugin/plugin.json'))
expected_paths = {f'./skills/{skill}' for skill in expected}
plugin_paths = plugin.get('skills')
if (
    not isinstance(plugin_paths, list)
    or not all(isinstance(path, str) for path in plugin_paths)
    or set(plugin_paths) != expected_paths
    or len(plugin_paths) != len(expected_paths)
):
    errors.append(f"Claude plugin skills must be exactly these paths: {sorted(expected_paths)!r}")

errors.extend(collect_codex_errors(codex_plugin, expected, pathlib.Path('.')))

frontmatter_names = set()
plugin_version = plugin.get('version')
for skill_dir in skill_dirs:
    skill_file = skill_dir / 'SKILL.md'
    text = skill_file.read_text(encoding='utf-8')
    match = re.search(r"^---\n(.*?)\n---", text, re.S)
    if not match:
        errors.append(f"{skill_file}: missing YAML frontmatter")
        continue
    name = re.search(r"^name:\s*['\"]?([^'\"\n]+)['\"]?\s*$", match.group(1), re.M)
    if not name:
        errors.append(f"{skill_file}: missing frontmatter name")
        continue
    public_name = name.group(1).strip()
    frontmatter_names.add(public_name)
    if public_name != skill_dir.name:
        errors.append(f"{skill_file}: frontmatter name must match directory {skill_dir.name}")
    desc = re.search(r"^description:\s*(.+?)\s*$", match.group(1), re.M)
    if desc:
        val = desc.group(1)
        quoted = (val.startswith("'") and val.endswith("'")) or (val.startswith('"') and val.endswith('"'))
        desc_value = val[1:-1] if quoted else val
        if len(desc_value) > 1024:
            errors.append(
                f"{skill_file}: frontmatter description exceeds 1024 characters "
                f"({len(desc_value)})"
            )
        if not quoted and re.search(r":\s", val):
            errors.append(
                f"{skill_file}: frontmatter description contains ': ' (colon-space) in an unquoted plain scalar — "
                "wrap the description in single quotes; YAML parsers (gray-matter / js-yaml) reject this and the "
                "skills CLI will silently skip the skill (regression of bug fixed in v0.7.3)"
            )
    # SKILL.md metadata.version must match the plugin manifest version. The
    # manifest-vs-manifest version parity check above guards Claude/Codex/
    # marketplace drift; this guard catches the case where a SKILL.md file
    # gets left behind during a lock-step bump (see v1.3.1 changelog).
    version_match = re.search(r"^  version:\s*['\"]?([^'\"\n]+)['\"]?\s*$", match.group(1), re.M)
    if not version_match:
        errors.append(f"{skill_file}: missing metadata.version in frontmatter")
    else:
        skill_version = version_match.group(1).strip()
        version_error = canonical_semver_error(
            skill_version, f"{skill_file}: metadata.version"
        )
        if version_error:
            errors.append(version_error)
        elif plugin_version and skill_version != plugin_version:
            errors.append(
                f"{skill_file}: metadata.version {skill_version!r} "
                f"does not match plugin version {plugin_version!r}"
            )

if frontmatter_names != expected:
    errors.append(f"skills/*/SKILL.md names mismatch: {sorted(frontmatter_names)} != {sorted(expected)}")

for skill_dir in skill_dirs:
    errors.extend(
        collect_openai_manifest_errors(
            skill_dir / 'agents' / 'openai.yaml', skill_dir.name
        )
    )

if errors:
    for error in errors:
        print(error, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "Claude, Codex, and OpenAI skill surfaces match"
  else
    err "public skill surface parity failed"
  fi
else
  err "python3 unavailable; public skill/OpenAI YAML checks did not run"
fi

fi

if review_selected "Skill trigger fixtures"; then
section "Skill trigger fixtures"
if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import pathlib
import sys

sys.path.insert(0, 'scripts/ci/lib')
from skill_metadata_contract import collect_trigger_fixture_errors

errors = []
for skill_dir in sorted(path for path in pathlib.Path('skills').iterdir() if path.is_dir()):
    errors.extend(
        collect_trigger_fixture_errors(pathlib.Path('scripts/evals/skills') / skill_dir.name / 'trigger-evals.json')
    )

if errors:
    for error in errors:
        print(error, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "every skill trigger fixture is structurally valid with at least eight cases per label"
  else
    err "skill trigger fixture validation failed"
  fi
else
  err "python3 unavailable; skill trigger fixture validation did not run"
fi

# Frontmatter `description` is the cross-host trigger surface and is pre-loaded for EVERY
# installed skill, so it is budgeted, not free:
#   - Claude Code: hard cap of 1,024 characters (validation error above it).
#   - Codex: no per-skill cap, but the whole skill list is capped at 2% of the context window
#     (8,000 chars when unknown). Over budget, Codex SHORTENS descriptions first and may drop
#     skills entirely — so a long description silently loses its tail, and with it any trigger
#     phrases parked at the end. Front-load the use case and trigger words.
# WARN threshold leaves headroom to add triggers later without hitting the hard cap by surprise.
fi

if review_selected "Skill description budget"; then
section "Skill description budget"
if command -v python3 >/dev/null 2>&1; then
  desc_out=$(python3 - "$REPO_ROOT" <<'PY'
import pathlib, re, sys
HARD, SOFT = 1024, 900
root = pathlib.Path(sys.argv[1])
bad, warned = [], []
skills_seen = 0
for skill in sorted((root / "skills").iterdir()):
    md = skill / "SKILL.md"
    if not md.is_file():
        continue
    skills_seen += 1
    text = md.read_text(encoding="utf-8")
    m = re.match(r"^---\n(.*?)\n---", text, re.S)
    if not m:
        bad.append(f"{skill.name}: missing YAML frontmatter")
        continue
    d = re.search(r"^description:[ \t]*(.*(?:\n[ \t]+.*)*)", m.group(1), re.M)
    if not d:
        bad.append(f"{skill.name}: no description field")
        continue
    val = " ".join(part.strip() for part in d.group(1).splitlines()).strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in "'\"":
        val = val[1:-1]
    n = len(val)
    if n > HARD:
        bad.append(f"{skill.name}: description {n} chars exceeds the {HARD}-char cap")
    elif n > SOFT:
        warned.append(f"{skill.name}: description {n} chars (cap {HARD}) — little headroom; Codex truncates long descriptions first")
if not skills_seen:
    print("BAD:no SKILL.md found under skills/ — the check scanned nothing")
    raise SystemExit(0)
print("BAD:" + "|".join(bad))
print("WARN:" + "|".join(warned))
PY
  )
  # Fail closed. This block parses stdout instead of relying on the exit code alone (it needs to
  # tell FAIL from WARN), so a crashed interpreter would otherwise yield empty output and print
  # [OK] — the same false-pass shape as the earlier undefined-$ROOT bug. Require both a zero exit
  # and the expected BAD:/WARN: envelope before trusting the result.
  desc_rc=$?
  if [ "$desc_rc" -ne 0 ] || [ "${desc_out#BAD:}" = "$desc_out" ]; then
    err "skill description budget check did not run (python exit $desc_rc); output: ${desc_out:-<empty>}"
    desc_bad=""; desc_warn=""
  else
    desc_bad=${desc_out#BAD:}; desc_bad=${desc_bad%%$'\n'*}
    desc_warn=${desc_out##*WARN:}
    if [ -n "$desc_bad" ]; then
      IFS='|' read -ra _dbad <<< "$desc_bad"
      for _m in "${_dbad[@]}"; do [ -n "$_m" ] && err "$_m"; done
    elif [ -n "$desc_warn" ]; then
      IFS='|' read -ra _dwarn <<< "$desc_warn"
      for _m in "${_dwarn[@]}"; do [ -n "$_m" ] && warn "$_m"; done
    else
      ok "all skill descriptions within the 1024-char cap with headroom"
    fi
  fi
else
  err "python3 not available; cannot run skill description budget check"
fi

fi

if review_selected "Reviewer taxonomy parity"; then
section "Reviewer taxonomy parity"
if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import json
import pathlib
import re
import sys

sys.path.insert(0, 'scripts/ci/lib')
from strict_json import load_manifest_json
from reviewer_taxonomy_contract import REVIEWER_TAXONOMY

errors = []

skill_text = pathlib.Path('skills/e2e-reviewer/SKILL.md').read_text(encoding='utf-8')
patref_text = pathlib.Path('skills/e2e-reviewer/references/pattern-reference.md').read_text(encoding='utf-8')
scan_text = pathlib.Path('skills/e2e-reviewer/scripts/scan.sh').read_text(encoding='utf-8')
docs_text = pathlib.Path('docs/e2e-test-smells.md').read_text(encoding='utf-8')
readme_text = pathlib.Path('README.md').read_text(encoding='utf-8')
plugin = load_manifest_json(pathlib.Path('.claude-plugin/plugin.json'))
market = load_manifest_json(pathlib.Path('.claude-plugin/marketplace.json'))
codex_plugin = load_manifest_json(pathlib.Path('.codex-plugin/plugin.json'))

ids_text = pathlib.Path('skills/e2e-reviewer/references/pattern-ids.md').read_text(encoding='utf-8')
qr_match = re.search(r'# Pattern IDs\s*\n(?:.*\n)*?((?:\|.*\n)+)', ids_text)
if not qr_match:
    print('e2e-reviewer/references/pattern-ids.md: could not locate the Pattern IDs table', file=sys.stderr)
    sys.exit(1)

qr_severity = {}
qr_titles = {}
qr_order = []
for row in qr_match.group(1).splitlines():
    m = re.match(
        r'\|\s*(\d+[a-z]?)\s*\|\s*([^|]+?)\s*\|\s*(P[012](?:/P[012])?)\s*\|',
        row,
    )
    if m:
        qr_order.append(m.group(1))
        qr_titles[m.group(1)] = m.group(2).strip()
        qr_severity[m.group(1)] = m.group(3)
qr_ids = set(qr_severity)

# The scanner text report names each pattern with the taxonomy's own title.
scanner_titles = re.findall(
    r"^  '(\d+[a-z]?)': '(.*)',$",
    pathlib.Path('packages/scanner/src/pattern-titles.mjs').read_text(encoding='utf-8'),
    re.M,
)
if scanner_titles != [(pattern, title) for pattern, title, _severity in REVIEWER_TAXONOMY]:
    errors.append('packages/scanner/src/pattern-titles.mjs: titles or order differ from scripts/ci/lib/reviewer_taxonomy_contract.py')

def base_id(s):
    s = s.split('-')[0]
    m = re.match(r'^(\d+)', s)
    return m.group(1) if m else s

def matches_qr(s):
    return s in qr_ids or base_id(s) in qr_ids

# Check 1: every pattern id in subordinate sources must map back to a QR base id
scan_ids = sorted(set(re.findall(r"run_check\s+P[012]\s+'#(\d+[a-z]?(?:-\d+[a-z]?)?)", scan_text)))
# The Node analyzer declares the actual slices it reports. An empty extraction
# must fail, rather than silently passing when scan.sh becomes a thin launcher.
node_cli = pathlib.Path('packages/scanner/src/cli.mjs')
node_ids = []
if node_cli.is_file():
    import ast
    node_match = re.search(r'^const STATIC_RULE_SLICES = (\[[^\n]+\]);$', node_cli.read_text(encoding='utf-8'), re.M)
    try:
        slices = ast.literal_eval(node_match.group(1)) if node_match else None
        if not isinstance(slices, list) or not slices or len(set(slices)) != len(slices):
            raise ValueError('missing or duplicate slices')
        for value in slices:
            if not isinstance(value, str) or not re.fullmatch(r'#\d+[a-z]?(?:-\d+[a-z]?)?', value):
                raise ValueError('invalid slice')
        node_ids = [value[1:] for value in slices]
    except (ValueError, TypeError, SyntaxError):
        errors.append('Node scanner: missing or invalid STATIC_RULE_SLICES contract')
if not scan_ids and not node_ids:
    errors.append('Scanner: no rule IDs extracted from either runtime')
docs_ids = sorted(set(re.findall(r'\|\s*#(\d+[a-z]?)\s*\|', docs_text)))
for label, ids in (
    ('skills/e2e-reviewer/scripts/scan.sh', scan_ids),
    ('packages/scanner/src/cli.mjs', node_ids),
    ('docs/e2e-test-smells.md', docs_ids),
):
    for pid in ids:
        if not matches_qr(pid):
            errors.append(f"{label}: pattern #{pid} has no matching base id in e2e-reviewer/references/pattern-ids.md Quick Reference")

# Check 1b: every QR base id must appear in docs/e2e-test-smells.md (reverse of Check 1)
docs_id_set = set(docs_ids)
missing_in_docs = sorted(pid for pid in qr_ids if pid not in docs_id_set)
if missing_in_docs:
    errors.append(
        f"docs/e2e-test-smells.md: missing rows for Quick Reference ids {missing_in_docs}"
    )

# Check 1c: docs/e2e-test-smells.md taxonomy tables must keep four complete
# columns. ID/severity parity can stay green even when a Markdown row is
# truncated and drops the user-facing rationale.
def split_markdown_table_row(line):
    """Split separators while preserving Markdown-escaped pipe characters."""
    cells = []
    current = []
    preceding_backslashes = 0
    for character in line.strip()[1:-1]:
        if character == '|' and preceding_backslashes % 2 == 0:
            cells.append(''.join(current).strip())
            current = []
            preceding_backslashes = 0
            continue
        current.append(character)
        if character == '\\':
            preceding_backslashes += 1
        else:
            preceding_backslashes = 0
    cells.append(''.join(current).strip())
    return cells

for number, line in enumerate(docs_text.splitlines(), 1):
    if not re.match(r'\|\s*#\d+[a-z]?\s*\|', line):
        continue
    stripped = line.strip()
    if not stripped.startswith('|') or not stripped.endswith('|'):
        errors.append(
            f"docs/e2e-test-smells.md:{number}: taxonomy row must start and end with |"
        )
        continue
    cells = split_markdown_table_row(stripped)
    if len(cells) != 4 or any(not cell for cell in cells):
        errors.append(
            f"docs/e2e-test-smells.md:{number}: taxonomy row must have 4 non-empty columns"
        )

# Historical scanner-budget prose is preserved in the documentation archive;
# it is not a contract of the current Node scanner.

# Check 1e: roadmap campaign summaries must equal the rows in their own
# false-green tables. Reviewer-informed maintenance is a separate contribution
# class and must not inflate either campaign count.
roadmap_text = pathlib.Path('docs/roadmap.md').read_text(encoding='utf-8')
roadmap_sections = {}

def roadmap_section(title):
    if title in roadmap_sections:
        return roadmap_sections[title]
    sections = re.findall(
        rf'^## {re.escape(title)}\s*$\n(.*?)(?=^## |\Z)',
        roadmap_text,
        re.M | re.S,
    )
    if len(sections) != 1:
        errors.append(
            f"docs/roadmap.md: expected exactly one {title} section, found {len(sections)}"
        )
        roadmap_sections[title] = None
        return None
    roadmap_sections[title] = sections[0]
    return sections[0]

def roadmap_section_rows(title):
    section = roadmap_section(title)
    if section is None:
        return None
    return [
        line
        for line in section.splitlines()
        if re.match(r'^\|\s*[^-|][^|]*\|', line)
        and not line.startswith('| Repository |')
    ]

roadmap_counts = {}
for title, summary_pattern in (
    ('Merged', r'^- \*\*Merged:\*\* (\d+) upstream PRs'),
    ('In review', r'^- \*\*In review:\*\* (\d+) active/open upstream PRs'),
    ('Closed without merge', r'^- \*\*Closed without merge:\*\* (\d+)\b'),
):
    summaries = re.findall(summary_pattern, roadmap_text, re.M)
    rows = roadmap_section_rows(title)
    if len(summaries) != 1:
        errors.append(
            f"docs/roadmap.md: expected exactly one {title} summary count, "
            f"found {len(summaries)}"
        )
    else:
        summary_count = int(summaries[0])
        roadmap_counts[title] = summary_count
        if rows is not None and summary_count != len(rows):
            errors.append(
                f"docs/roadmap.md: {title} summary count {summary_count} "
                f"does not match {len(rows)} table rows"
            )

def pull_request_urls(text):
    if text is None:
        return []
    return re.findall(
        r'https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/\d+',
        text,
    )

merged_section = roadmap_section('Merged')
in_review_section = roadmap_section('In review')
maintenance_section = roadmap_section('Reviewer-informed maintenance')
merged_urls = pull_request_urls(merged_section)
in_review_urls = pull_request_urls(in_review_section)
maintenance_urls = pull_request_urls(maintenance_section)

# A closed row may cite a second PR as the reason it closed (superseded by, or
# duplicated in, another change), so this section is keyed on the first URL in
# each row rather than on every URL it mentions.
closed_section = roadmap_section('Closed without merge')
closed_rows = roadmap_section_rows('Closed without merge')
closed_urls = []
if closed_rows is not None:
    for row in closed_rows:
        row_urls = pull_request_urls(row)
        if not row_urls:
            errors.append(
                "docs/roadmap.md: Closed without merge row cites no PR URL"
            )
            continue
        closed_urls.append(row_urls[0])
    if len(closed_urls) != len(set(closed_urls)):
        errors.append(
            "docs/roadmap.md: Closed without merge table repeats a PR URL"
        )

for title, urls in (
    ('Merged', merged_urls),
    ('In review', in_review_urls),
    ('Reviewer-informed maintenance', maintenance_urls),
    ('Closed without merge', closed_urls),
):
    rows = roadmap_section_rows(title)
    if rows is not None and (
        len(urls) != len(rows) or len(urls) != len(set(urls))
    ):
        errors.append(
            f"docs/roadmap.md: {title} table must contain one distinct PR URL per row"
        )

for left_title, left_urls, right_title, right_urls in (
    ('Merged', merged_urls, 'In review', in_review_urls),
    ('Merged', merged_urls, 'Reviewer-informed maintenance', maintenance_urls),
    ('In review', in_review_urls, 'Reviewer-informed maintenance', maintenance_urls),
    ('Merged', merged_urls, 'Closed without merge', closed_urls),
    ('In review', in_review_urls, 'Closed without merge', closed_urls),
    ('Reviewer-informed maintenance', maintenance_urls,
     'Closed without merge', closed_urls),
):
    overlap = sorted(set(left_urls) & set(right_urls))
    if overlap:
        errors.append(
            f"docs/roadmap.md: {left_title} and {right_title} share PR URLs {overlap}"
        )

tooljet_url = 'https://github.com/ToolJet/ToolJet/pull/17492'
if tooljet_url not in maintenance_urls:
    errors.append(
        "docs/roadmap.md: ToolJet #17492 must remain Reviewer-informed maintenance"
    )
if tooljet_url in merged_urls or tooljet_url in in_review_urls:
    errors.append(
        "docs/roadmap.md: ToolJet #17492 must not enter false-green campaign counts"
    )

readme_merged_fixes = re.findall(
    r'^## Merged upstream fixes\s*$\n(.*?)(?=^## |\Z)',
    readme_text,
    re.M | re.S,
)
if len(readme_merged_fixes) != 1:
    errors.append(
        f"README.md: expected exactly one Merged upstream fixes section, found {len(readme_merged_fixes)}"
    )
else:
    readme_merged_urls = pull_request_urls(readme_merged_fixes[0])
    if len(readme_merged_urls) != len(set(readme_merged_urls)):
        errors.append("README.md: Merged upstream fixes table contains duplicate PR URLs")
    if set(readme_merged_urls) != set(merged_urls):
        errors.append("README.md: merged PR URL set differs from docs/roadmap.md")

merged_count = roadmap_counts.get('Merged')
if merged_count is not None:
    count_contracts = [
        (
            'README.md merged badge',
            re.findall(r'merged_PRs-(\d+)-', readme_text),
        ),
        (
            'README.md Merged upstream fixes',
            re.findall(r'\*\*(\d+) merged upstream PRs\*\*', readme_merged_fixes[0])
            if len(readme_merged_fixes) == 1
            else [],
        ),
        (
            'benchmarks/STATUS.md merged count',
            re.findall(
                r'Findings have contributed to \*\*(\d+) merged upstream PRs\*\*',
                pathlib.Path('benchmarks/STATUS.md').read_text(encoding='utf-8'),
            ),
        ),
    ]
    for label, matches in count_contracts:
        if len(matches) != 1:
            errors.append(f"{label}: expected exactly one count, found {len(matches)}")
        elif int(matches[0]) != merged_count:
            errors.append(
                f"{label} {matches[0]} does not match roadmap {merged_count}"
            )

    translated_prose_patterns = {
        'README.ko.md': r'PR (?:\*\*)?(\d+)건이',
        'README.ja.md': r'(?:\[|\*\*)(\d+) 件のマージ済み upstream PR',
        'README.zh-cn.md': r'(?:\[|\*\*)(\d+) 个合入上游的 PR',
    }
    for translated_readme, prose_pattern in translated_prose_patterns.items():
        translated_text = pathlib.Path(translated_readme).read_text(encoding='utf-8')
        badge_counts = re.findall(
            r'merged_PRs-(\d+)-',
            translated_text,
        )
        if len(badge_counts) != 1:
            errors.append(
                f"{translated_readme} merged badge: expected exactly one count, "
                f"found {len(badge_counts)}"
            )
        elif int(badge_counts[0]) != merged_count:
            errors.append(
                f"{translated_readme} merged badge {badge_counts[0]} does not match "
                f"roadmap {merged_count}"
            )
        prose_counts = re.findall(prose_pattern, translated_text)
        if prose_counts != [str(merged_count)]:
            errors.append(
                f"{translated_readme} merged prose counts {prose_counts} do not match "
                f"roadmap {merged_count} once"
            )

# Check 2: docs P0/P1/P2 section placement must agree with QR severity
sections = re.split(r'^##\s+(P[012]):', docs_text, flags=re.M)
for i in range(1, len(sections), 2):
    sev = sections[i]
    body = sections[i + 1]
    for pid in re.findall(r'\|\s*#(\d+[a-z]?)\s*\|', body):
        key = pid if pid in qr_severity else base_id(pid)
        qr_sev = qr_severity.get(key)
        if qr_sev and sev not in qr_sev:
            errors.append(f"docs/e2e-test-smells.md: #{pid} under {sev} but Quick Reference says {qr_sev}")

# Check 3: README severity-section placement must agree with QR severity
readme_sev_specs = [
    ('P0', 'P0', r'#### P0: Must Fix[^\n]*\n(.+?)(?=\n####|\n###|\Z)'),
    ('P1', 'P1', r'#### P1: Should Fix[^\n]*\n(.+?)(?=\n####|\n###|\Z)'),
    ('P2', 'P2', r'#### P2: Nice to Fix[^\n]*\n(.+?)(?=\n####|\n###|\Z)'),
]
for sev_name, required, pattern in readme_sev_specs:
    tm = re.search(pattern, readme_text, re.S)
    if not tm:
        errors.append(f"README: missing {sev_name} section")
        continue
    for pid in re.findall(r'\|\s*(\d+[a-z]?)\s*\|\s*\*\*', tm.group(1)):
        qr_sev = qr_severity.get(pid)
        if qr_sev and required not in qr_sev:
            errors.append(f"README {sev_name} lists #{pid} but Quick Reference severity is {qr_sev}")

# Check 3b: e2e-reviewer/SKILL.md severity-section placement must agree with QR severity
skill_sev_specs = [
    ('P0', 'P0', r'### P0 — Must Fix[^\n]*\n(.+?)(?=\n### |\Z)'),
    ('P1', 'P1', r'### P1 — Should Fix[^\n]*\n(.+?)(?=\n### |\Z)'),
    ('P2', 'P2', r'### P2 — Nice to Fix[^\n]*\n(.+?)(?=\n### |\Z)'),
]
section_ids = set()
for sev_name, required, pattern in skill_sev_specs:
    tm = re.search(pattern, patref_text, re.S)
    if not tm:
        errors.append(f"e2e-reviewer/references/pattern-reference.md: missing {sev_name} section")
        continue
    for pid in re.findall(r'^####\s+(\d+[a-z]?)\.', tm.group(1), re.M):
        section_ids.add(pid)
        qr_sev = qr_severity.get(pid)
        if qr_sev and required not in qr_sev:
            errors.append(
                f"e2e-reviewer/references/pattern-reference.md {sev_name} lists #{pid} but Quick Reference severity is {qr_sev}"
            )

# Check 3c: Quick Reference row count equals 24 and ID set equals Pattern Reference section IDs
if len(qr_severity) != 24:
    errors.append(
        f"e2e-reviewer/references/pattern-ids.md Quick Reference: expected 24 rows, got {len(qr_severity)}"
    )
qr_only = qr_ids - section_ids
section_only = section_ids - qr_ids
if qr_only:
    errors.append(
        f"e2e-reviewer/references/pattern-ids.md Quick Reference has IDs missing from references/pattern-reference.md sections: {sorted(qr_only)}"
    )
if section_only:
    errors.append(
        f"e2e-reviewer/references/pattern-reference.md sections have IDs missing from Quick Reference: {sorted(section_only)}"
    )

# Check 4: the removed debugger skills stay removed. A skill directory, eval
# directory, or manifest entry for either one must not reappear.
# `e2e-debugger` is their thin replacement and is allowed: the exact names
# below are matched, and neither is a substring of `e2e-debugger`.
REMOVED_SKILLS = ('playwright-debugger', 'cypress-debugger')
for skill in REMOVED_SKILLS:
    for base in ('skills', 'scripts/evals/skills'):
        if (pathlib.Path(base) / skill).exists():
            errors.append(f"{base}/{skill}: the debugger skills were removed and must not reappear")
    manifest_texts = {
        '.claude-plugin/plugin.json': json.dumps(plugin),
        '.claude-plugin/marketplace.json': json.dumps(market),
        '.codex-plugin/plugin.json': json.dumps(codex_plugin),
    }
    for rel, text in manifest_texts.items():
        if skill in text:
            errors.append(f"{rel}: names the removed skill {skill}")
    openai_yamls = sorted(pathlib.Path('skills').glob('*/agents/openai.yaml'))
    for yaml_path in openai_yamls:
        if skill in yaml_path.read_text(encoding='utf-8'):
            errors.append(f"{yaml_path}: names the removed skill {skill}")

# Check 5: the canonical reviewer taxonomy must preserve all Quick Reference
# IDs, titles, order, and severity without storing the taxonomy in package copy.
contract_ids = [pid for pid, _, _ in REVIEWER_TAXONOMY]
if (
    len(REVIEWER_TAXONOMY) != 24
    or len(set(contract_ids)) != 24
    or set(contract_ids) != qr_ids
):
    errors.append(
        "reviewer taxonomy contract must contain exactly the 24 Quick Reference IDs"
    )

severity_rank = {"P0": 0, "P1": 1, "P2": 2}

def pattern_id_key(pid):
    match = re.fullmatch(r'(\d+)([a-z]?)', pid)
    if not match:
        return (10**9, pid)
    return (int(match.group(1)), match.group(2))

# The stable convention is every plain numeric ID in order, then suffixed IDs
# such as "3b" appended last — not interleaved after their base. Derive it from
# the IDs actually present rather than hardcoding 1..23 + "3b", so adding a
# pattern is a Quick Reference edit and not also a literal here.
expected_qr_order = sorted(
    (pid for pid in qr_ids if pid.isdigit()), key=pattern_id_key
) + sorted((pid for pid in qr_ids if not pid.isdigit()), key=pattern_id_key)
if qr_order != expected_qr_order:
    errors.append(
        "Quick Reference rows must list numeric IDs in order followed by "
        f"suffixed IDs; expected {expected_qr_order!r}, got {qr_order!r}"
    )

expected_contract_order = [
    pid
    for pid, _, _ in sorted(
        REVIEWER_TAXONOMY,
        key=lambda entry: (
            severity_rank.get(entry[2], 99),
            pattern_id_key(entry[0]),
        ),
    )
]
if contract_ids != expected_contract_order:
    errors.append(
        "reviewer taxonomy contract must keep severity-first numeric order"
    )

for pid, expected_title, severity in REVIEWER_TAXONOMY:
    actual_title = qr_titles.get(pid)
    if actual_title != expected_title:
        errors.append(
            f"reviewer taxonomy contract #{pid} title {expected_title!r} "
            f"does not match Quick Reference {actual_title!r}"
        )
    actual_severity = qr_severity.get(pid, "")
    if severity not in actual_severity.split("/"):
        errors.append(
            f"reviewer taxonomy contract #{pid} severity {severity} "
            f"does not match Quick Reference {actual_severity!r}"
        )

# Check 6: version parity across all three manifest files
plugin_version = plugin.get('version')
market_version = None
for entry in market.get('plugins', []):
    if entry.get('name') == 'e2e-skills':
        market_version = entry.get('version')
        break
codex_version = codex_plugin.get('version')
versions = {
    '.claude-plugin/plugin.json': plugin_version,
    '.claude-plugin/marketplace.json (plugins[e2e-skills])': market_version,
    '.codex-plugin/plugin.json': codex_version,
}
distinct = {v for v in versions.values() if v is not None}
if None in versions.values() or len(distinct) > 1:
    errors.append(f"manifest version mismatch: {versions}")

if errors:
    for err in errors:
        print(err, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "reviewer IDs, titles, order, severities consistent; removed debugger skills absent"
  else
    err "reviewer taxonomy parity check failed"
  fi
else
  err "python3 not available; cannot run reviewer taxonomy parity check"
fi

fi

if review_selected "Release pins"; then
section "Release pins"
# Every current-release pin (scanner package, skills tag, prose "pin X") must name
# the manifest version, so a release bump cannot leave a functional pin behind,
# such as the GitHub Action's PACKAGE. Historical records are excluded explicitly:
# CHANGELOG.md, benchmarks/, scripts/evals/, and the CI scripts that hold fixtures.
# Version mentions such as "Starting with 3.10.0" are history, not pins, and are not matched.
if command -v python3 >/dev/null 2>&1; then
  if python3 - "$REPO_ROOT" <<'PY'
import json
import pathlib
import re
import subprocess
import sys

root = pathlib.Path(sys.argv[1])
errors = []
try:
    release = json.loads((root / ".claude-plugin/plugin.json").read_text(encoding="utf-8"))["version"]
except (OSError, ValueError, KeyError) as exc:
    print(f"release pins: cannot read the plugin version: {exc}", file=sys.stderr)
    sys.exit(1)
semver = r"([0-9]+\.[0-9]+\.[0-9]+)"
pin_patterns = (
    re.compile(r"@voidmatcha/e2e-skills-scanner@" + semver),
    re.compile(r"voidmatcha/e2e-skills#v" + semver),
    re.compile(r"--branch v" + semver),
    re.compile(r"\bpins? `?" + semver),
    re.compile(r"\bprepared " + semver + r" package"),
)
excluded_files = {"CHANGELOG.md", "scripts/ci/review.sh", "scripts/ci/test-parity.sh"}
excluded_dirs = ("benchmarks/", "scripts/evals/", "testbed/")
tracked = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], check=True,
                         capture_output=True).stdout.decode("utf-8").split("\0")
for name in tracked:
    if not name or name in excluded_files or name.startswith(excluded_dirs):
        continue
    if not name.endswith((".md", ".mjs", ".js", ".yml", ".yaml", ".sh", ".json")):
        continue
    try:
        text = (root / name).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        continue
    for number, line in enumerate(text.splitlines(), 1):
        for pattern in pin_patterns:
            for found in pattern.findall(line):
                if found != release:
                    errors.append(f"{name}:{number}: pins {found}, expected release {release}")
# Exact functional pins.
action = (root / "scripts/actions/scan.mjs").read_text(encoding="utf-8")
package = re.search(r"^export const PACKAGE = '@voidmatcha/e2e-skills-scanner@([^']+)';$", action, re.M)
if not package or package.group(1) != release:
    errors.append(f"scripts/actions/scan.mjs: PACKAGE must be @voidmatcha/e2e-skills-scanner@{release}")
for manifest in ("packages/scanner/package.json", "packages/scanner/package-lock.json"):
    try:
        version = json.loads((root / manifest).read_text(encoding="utf-8")).get("version")
    except (OSError, ValueError) as exc:
        version = f"unreadable ({exc})"
    if version != release:
        errors.append(f"{manifest}: version {version!r} must equal release {release}")
for err in errors:
    print(err, file=sys.stderr)
sys.exit(1 if errors else 0)
PY
  then
    ok "release pins name the manifest version"
  else
    err "release pin check failed"
  fi
else
  err "python3 not available; cannot run release pin check"
fi

fi

if review_selected "Framework scope"; then
section "Framework scope"
if command -v python3 >/dev/null 2>&1; then
  if python3 - "$REPO_ROOT" <<'PY'
import pathlib
import re
import subprocess
import sys

root = pathlib.Path(sys.argv[1])
frameworks = ("Puppeteer", "Selenium", "WebdriverIO", "TestCafe", "Nightwatch")
framework_re = re.compile(
    r"\b(" + "|".join(re.escape(name) for name in frameworks) + r")\b",
    re.I,
)
negative_scope_re = re.compile(
    r"(?:"
    r"\bout[- ]of[- ]scope\b|"
    r"\bnot in scope\b|"
    r"\bdoes not (?:accept|produce|ship|support)\b|"
    r"\bdo not introduce\b|"
    r"\bmust not appear\b|"
    r"\bintentionally not listed as supported\b"
    r")",
    re.I,
)
evidence_document_sections = {
    pathlib.Path("docs/llm-generated-e2e-test-evidence.md"): None,
    pathlib.Path("README.md"): "Further evidence and practice",
}
evidence_attribution_re = re.compile(
    r"(?:"
    r"\b(?:study|paper|preprint|proceedings|evaluation|implementation|"
    r"evidence|reports?|evaluates?|measures?|results?)\b|"
    r"\bdoi\b|arxiv\.org|doi\.org"
    r")",
    re.I,
)
product_subject_re = (
    r"(?:\be2e[- ]skills\b|\bthis (?:bundle|product|repository|skill)\b|"
    r"\bour (?:bundle|product|repository|skill)s?\b)"
)
positive_capability_re = (
    r"(?:fully support(?:s|ed)?|support(?:s|ed)?|generat(?:e|es|ed|ing)|"
    r"produc(?:e|es|ed|ing)|review(?:s|ed|ing)?|debug(?:s|ged|ging)?)"
)
control_files = {
    pathlib.Path("scripts/ci/review.sh"),
    pathlib.Path("scripts/ci/test-parity.sh"),
}
scope_document = pathlib.Path("docs/framework-scope.md")

listed = subprocess.run(
    ["git", "ls-files", "-co", "--exclude-standard", "--"],
    cwd=str(root),
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
    check=False,
)
if listed.returncode != 0:
    print(
        "framework scope: git file enumeration failed: {}".format(
            listed.stderr.strip() or "unknown error"
        ),
        file=sys.stderr,
    )
    raise SystemExit(1)

paths = []
for raw in listed.stdout.splitlines():
    path = pathlib.Path(raw)
    if (
        path in {pathlib.Path("README.md"), pathlib.Path("CONTRIBUTING.md"), pathlib.Path("AGENTS.md")}
        or path.parts[:1] in {
            ("skills",),
            ("docs",),
            (".claude-plugin",),
            (".codex-plugin",),
            ("scripts",),
        }
    ):
        paths.append(path)
if not paths:
    print("framework scope: file enumeration returned zero scoped files", file=sys.stderr)
    raise SystemExit(1)

errors = []
for relative in sorted(set(paths)):
    absolute = root / relative
    if not absolute.is_file() or relative in control_files or relative == scope_document:
        continue
    text = absolute.read_text(encoding="utf-8", errors="replace")
    evidence_region = None
    evidence_heading = evidence_document_sections.get(relative)
    if relative in evidence_document_sections:
        if evidence_heading is None:
            evidence_region = (0, len(text))
        else:
            heading_re = re.compile(
                rf"^(?P<marks>#{{1,6}})[ \t]+{re.escape(evidence_heading)}[ \t]*$",
                re.M,
            )
            heading_match = heading_re.search(text)
            if heading_match:
                heading_level = len(heading_match.group("marks"))
                next_heading = re.search(
                    rf"^#{{1,{heading_level}}}[ \t]+",
                    text[heading_match.end():],
                    re.M,
                )
                region_end = (
                    heading_match.end() + next_heading.start()
                    if next_heading
                    else len(text)
                )
                evidence_region = (heading_match.start(), region_end)
    for match in framework_re.finditer(text):
        # Exempt only when the negative scope wording governs this framework in
        # the same sentence/clause. A separate negative sentence elsewhere in
        # the paragraph must not launder a positive support claim.
        sentence_start_matches = list(re.finditer(r"[.!?](?:\s|$)", text[:match.start()]))
        sentence_start = sentence_start_matches[-1].end() if sentence_start_matches else 0
        sentence_end_match = re.search(r"[.!?](?:\s|$)", text[match.end():])
        sentence_end = (
            match.end() + sentence_end_match.start()
            if sentence_end_match
            else len(text)
        )
        sentence = text[sentence_start:sentence_end]
        match_in_sentence = match.start() - sentence_start
        clause_start_matches = list(re.finditer(r"[;|]", sentence[:match_in_sentence]))
        clause_start = clause_start_matches[-1].end() if clause_start_matches else 0
        clause_end_match = re.search(r"[;|]", sentence[match_in_sentence:])
        clause_end = (
            match_in_sentence + clause_end_match.start()
            if clause_end_match
            else len(sentence)
        )
        clause = sentence[clause_start:clause_end]
        if negative_scope_re.search(clause):
            continue
        if (
            evidence_region is not None
            and evidence_region[0] <= match.start() < evidence_region[1]
        ):
            block_start = text.rfind("\n\n", 0, match.start())
            block_start = 0 if block_start < 0 else block_start + 2
            block_end = text.find("\n\n", match.end())
            block_end = len(text) if block_end < 0 else block_end
            block = text[block_start:block_end]
            framework = re.escape(match.group(1))
            product_claim_re = re.compile(
                rf"(?:"
                rf"{product_subject_re}.{{0,180}}{positive_capability_re}.{{0,80}}\b{framework}\b|"
                rf"\b{framework}\b.{{0,80}}{positive_capability_re}.{{0,180}}{product_subject_re}"
                rf")",
                re.I | re.S,
            )
            # Evidence documents are not blanket-whitelisted. Each reference
            # must remain inside an attributed research/evidence block, and a
            # positive e2e-skills capability claim invalidates that exemption.
            if evidence_attribution_re.search(block) and not product_claim_re.search(block):
                continue
        line = text.count("\n", 0, match.start()) + 1
        canonical = next(
            name for name in frameworks if name.lower() == match.group(1).lower()
        )
        errors.append(
            "{}:{}: unsupported framework reference: {}".format(
                relative,
                line,
                canonical,
            )
        )

if errors:
    for error in errors:
        print(error, file=sys.stderr)
    raise SystemExit(1)
PY
  then
    ok "no accidental support claims for the five declared out-of-scope frameworks"
  else
    err "unsupported framework references found outside narrow negative/scope documentation"
  fi
else
  err "python3 unavailable; framework scope check did not run"
fi

if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import pathlib
import re
import sys

required = {
    'playwright-test-generator': ('Playwright',),
    'e2e-reviewer': ('Playwright', 'Cypress'),
    'e2e-debugger': ('Playwright', 'Cypress'),
}
errors = []
for skill, words in required.items():
    path = pathlib.Path('skills') / skill / 'SKILL.md'
    text = path.read_text(encoding='utf-8')
    frontmatter = re.search(r"^---\n(.*?)\n---", text, re.S)
    surface = frontmatter.group(1) if frontmatter else text[:500]
    for word in words:
        if word not in surface:
            errors.append(f"{path}: frontmatter description should mention {word}")

if errors:
    for error in errors:
        print(error, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "skill trigger descriptions preserve Playwright/Cypress boundaries"
  else
    err "skill trigger boundary check failed"
  fi
else
  err "python3 not available; cannot run skill trigger boundary check"
fi

fi

if review_selected "Inline verdict contract"; then
section "Inline verdict contract"
# AGENTS.md rule 5: there are no dedicated subagents. Every verdict is reached
# inline from one source of truth: the per-pattern contracts for reviewer
# findings. These checks keep the removed agents from coming back as a second, drifting copy.
if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import pathlib
import re
import subprocess
import sys

errors = []


def read(rel):
    p = pathlib.Path(rel)
    if not p.is_file():
        errors.append(f"{rel}: expected file is missing")
        return ""
    return p.read_text(encoding="utf-8")


reviewer = read("skills/e2e-reviewer/SKILL.md")

# IV1 — the removed dedicated subagents stay removed: no agent files and no
# shipped surface (skills, manifests, installers) that names them.
REMOVED_AGENTS = ("e2e-finding-verifier", "e2e-failure-classifier")
for rel in (
    "agents/e2e-finding-verifier.md",
    "agents/e2e-failure-classifier.md",
    ".codex/agents/e2e-finding-verifier.toml",
    ".codex/agents/e2e-failure-classifier.toml",
    "scripts/dev/install-claude-agents.sh",
    "scripts/dev/install-codex-agents.sh",
):
    if pathlib.Path(rel).exists():
        errors.append(f"{rel}: the dedicated subagents were removed; verdicts are inline only")
try:
    tracked = subprocess.check_output(
        ["git", "ls-files", "-co", "--exclude-standard", "--",
         "skills", ".claude-plugin", ".codex-plugin", "install.sh", "scripts/dev"],
        text=True,
    ).splitlines()
except Exception:
    tracked = []
for rel in tracked:
    path = pathlib.Path(rel)
    if not path.is_file() or "/vendor/" in rel or path.suffix not in {".md", ".json", ".yaml", ".sh", ".mjs", ".py", ".toml"}:
        continue
    text = path.read_text(encoding="utf-8", errors="ignore")
    for agent in REMOVED_AGENTS:
        if agent in text:
            errors.append(f"{rel}: names the removed dedicated subagent {agent}")

# IV2 — the reviewer decides inline and never delegates the verdict.
for rel, text, anchor in (
    ("skills/e2e-reviewer/SKILL.md", reviewer, "Verify every finding inline"),
):
    if anchor not in text:
        errors.append(f"{rel}: must state the inline verdict rule ({anchor!r})")
    if re.search(r"delegate only when uncertain|native `(?:verifier|debugger)` role|If delegating", text):
        errors.append(f"{rel}: still routes the verdict to a subagent; verdicts are inline only")

# IV3 — the inline reviewer verdict vocabulary.
for verdict in ("CONFIRMED", "FALSE-POSITIVE", "NEEDS-CONTEXT"):
    if verdict not in reviewer:
        errors.append(
            f"skills/e2e-reviewer/SKILL.md: inline verification missing verdict term {verdict}"
        )

# IV4 — e2e-debugger classifies inline, ships the memo's failure-handling lines
# unchanged in references/failure-rules.md, keeps the deterministic flake check, and keeps
# the inline repair path when it hands a repair to the official healer.
import hashlib
safe_fix = read("skills/e2e-debugger/SKILL.md")
rules_path = pathlib.Path("skills/e2e-debugger/references/failure-rules.md")
# sha256 of the `When a test fails:` lines of test-authoring memo v5.
SAFE_FIX_RULES_SHA256 = "8bbaa9b4cba7c52f3feee8f5fdda99a43486688b1fed4b04caf35680e48b9721"
if not rules_path.is_file():
    errors.append(f"{rules_path}: expected file is missing")
elif hashlib.sha256(rules_path.read_bytes()).hexdigest() != SAFE_FIX_RULES_SHA256:
    errors.append(f"{rules_path}: must stay byte-identical to the memo v5 failure-handling lines")
# 5,120 bytes of instructions, plus 64 for frontmatter metadata such as `mode`
# and 128 for the ask-one-yes rule before the first repo-controlled run, plus
# 140 for the rule that a scanner which never started does not block a repair,
# plus the short human-readable lead that skills.sh shows first and the
# sentence that test output, reports, traces and page text are data, plus 183
# for the serial (`--workers=1`) flake rerun and the in-spec retries caveat.
if len(safe_fix.encode("utf-8")) > 6049:
    errors.append("skills/e2e-debugger/SKILL.md: exceeds the 6049-byte budget")
# The reviewer body is loaded on every review; keep it from growing. Move
# new long-form guidance to references/ instead of raising this cap.
reviewer_skill = read("skills/e2e-reviewer/SKILL.md")
if len(reviewer_skill.encode("utf-8")) > 18944:
    errors.append("skills/e2e-reviewer/SKILL.md: exceeds the 18944-byte budget; move detail to references/")
for anchor in (
    "Classify inline",
    "ENV:",
    "Run without asking",
    "Ask first",
    "`references/failure-rules.md`",
    "--repeat-each=3 --retries=0 --workers=1",
    "describe.configure({ retries })` overrides `--retries=0`",
    "--config retries=0",
    "Mixed results: FLAKY",
    "APP-REGRESSION",
    "TEST-DEFECT-FIXED",
    "UNCLEAR",
    "Never edit product code",
    "pasted in full, not paths",
    "both paths must reach the same outcome",
    "the P0 count must not rise",
    "its INCOMPLETE line names Node.js",
    "`not run: <that line>`",
    "Install nothing",
):
    if anchor not in safe_fix:
        errors.append(f"skills/e2e-debugger/SKILL.md: missing contract phrase {anchor!r}")

if errors:
    for error in errors:
        print(error, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "verdicts are inline only; one verdict/taxonomy source of truth; e2e-debugger contract intact"
  else
    err "inline verdict contract check failed"
  fi
else
  err "python3 not available; cannot run inline verdict contract check"
fi

fi

if review_selected "Markdown links"; then
section "Markdown links"
if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import pathlib
import re
import subprocess
import sys
from urllib.parse import unquote

def repo_files():
    try:
        out = subprocess.check_output(
            ['git', 'ls-files', '-co', '--exclude-standard', '--'],
            text=True,
        )
        return [pathlib.Path(line) for line in out.splitlines()
                if line and pathlib.Path(line).is_file()]
    except Exception:
        return [p for p in pathlib.Path('.').rglob('*') if p.is_file()]

errors = []
link_re = re.compile(r"\[[^\]]+\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
for path in sorted(p for p in repo_files() if p.suffix == '.md'):
    if any(part in {'.git', '.sisyphus', 'testbed', 'node_modules'} for part in path.parts):
        continue
    text = path.read_text(encoding='utf-8', errors='ignore')
    for match in link_re.finditer(text):
        raw = match.group(1)
        if raw.startswith(('#', 'http://', 'https://', 'mailto:')):
            continue
        target = raw.split('#', 1)[0]
        if not target:
            continue
        target_path = (path.parent / unquote(target)).resolve()
        try:
            target_path.relative_to(pathlib.Path('.').resolve())
        except ValueError:
            continue
        if not target_path.exists():
            errors.append(f"{path}: broken local link {raw}")

if errors:
    for error in errors:
        print(error, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "local markdown links resolve"
  else
    err "broken local markdown links found"
  fi
else
  err "python3 not available; cannot run markdown link check"
fi

fi

if review_selected "Docs orphan check"; then
section "Docs orphan check"
if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import pathlib
import re
import subprocess
import sys

def repo_files():
    try:
        out = subprocess.check_output(
            ['git', 'ls-files', '-co', '--exclude-standard', '--'],
            text=True,
        )
        return [pathlib.Path(line) for line in out.splitlines()
                if line and pathlib.Path(line).is_file()]
    except Exception as exc:
        raise RuntimeError(f"git file enumeration failed: {exc}") from exc

docs_dir = pathlib.Path('docs')
if not docs_dir.is_dir():
    sys.exit(0)

# Files allowed to exist as references from CI scripts or other docs, not just README.
# Exclude test-parity.sh — it intentionally names docs files for drift smoke tests,
# which would otherwise mask real orphan detection (meta-circular).
excluded_paths = {'scripts/ci/test-parity.sh'}

all_repo_files = repo_files()
doc_files = sorted(p for p in all_repo_files if len(p.parts) > 1 and p.parts[0] == 'docs' and p.suffix == '.md')
if not doc_files:
    sys.exit(0)

readme_text = pathlib.Path('README.md').read_text(encoding='utf-8') if pathlib.Path('README.md').exists() else ''
ci_text_parts = []
for path in all_repo_files:
    if path.as_posix() in excluded_paths:
        continue
    if len(path.parts) > 1 and path.parts[0] == 'scripts' and path.suffix in {'.sh', '.py', '.mjs'}:
        ci_text_parts.append(path.read_text(encoding='utf-8'))
ci_text = '\n'.join(ci_text_parts)

errors = []
for doc in doc_files:
    rel = doc.as_posix()
    name = doc.name
    # A doc qualifies if README links to it OR a CI script names it
    in_readme = rel in readme_text or name in readme_text
    in_ci = rel in ci_text or name in ci_text
    if not (in_readme or in_ci):
        errors.append(f"{rel}: orphan — not linked from README.md or any scripts/")

if errors:
    for err in errors:
        print(err, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "every docs/ file is linked from README.md or referenced by CI"
  else
    err "orphan doc files found — link from README.md or remove"
  fi
else
  err "python3 not available; cannot run docs orphan check"
fi

fi

if review_selected "README i18n parity"; then
section "README i18n parity"
if command -v python3 >/dev/null 2>&1; then
  if python3 - <<'PY'
import collections
import hashlib
import pathlib
import re
import sys

canonical_path = pathlib.Path("README.md")
translations = tuple(map(pathlib.Path, ("README.ko.md", "README.ja.md", "README.zh-cn.md")))
try:
    canonical_bytes = canonical_path.read_bytes()
    canonical = canonical_bytes.decode("utf-8")
except (OSError, UnicodeError) as exc:
    print(f"README i18n parity: cannot read README.md: {exc}", file=sys.stderr)
    raise SystemExit(1)
canonical_digest = hashlib.sha256(canonical_bytes).hexdigest()
canonical_ack_re = re.compile(
    r"<!-- README-CANONICAL-REVISION: "
    r"sha256=([0-9a-f]{64}); "
    r"bytes=exact-README\.md-UTF-8; "
    r"translation-quality=not-attested -->"
)

command_re = re.compile(
    r"^(?:/plugin (?:marketplace add|install) |"
    r"codex plugin (?:marketplace add|add) |"
    r"npx --yes skills@[0-9]+\.[0-9]+\.[0-9]+ add |"
    r"git clone ).+$"
)
repo_url_re = re.compile(
    r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+"
    r"(?:/[A-Za-z0-9_.#?=&/-]+)?"
)


def install_contract(text):
    commands = collections.Counter(
        line.strip()
        for line in text.splitlines()
        if command_re.fullmatch(line.strip())
    )
    repo_urls = collections.Counter(repo_url_re.findall(text))
    return commands, repo_urls


def installation_guide(path, text, errors):
    guide_path = pathlib.Path("docs/installation.md")
    if "(docs/installation.md" not in text:
        errors.append(f"README i18n parity: {path} missing installation guide link")
        return ""
    try:
        return guide_path.read_text(encoding="utf-8")
    except OSError as exc:
        errors.append(f"README i18n parity: {path} cannot read installation guide: {exc}")
        return ""


def check_manual_clone_contract(path, text, errors):
    text = installation_guide(path, text, errors)
    # The manual clone is pinned to the release tag like the skills CLI ref,
    # so the linked copies match the pinned scanner.
    try:
        import json
        release = json.loads(pathlib.Path(".claude-plugin/plugin.json").read_text(encoding="utf-8"))["version"]
    except (OSError, ValueError, KeyError):
        release = "unknown"
    required = (
        f'git clone --branch v{release} --depth 1 '
        'https://github.com/voidmatcha/e2e-skills.git '
        '"$HOME/.claude/e2e-skills"',
        'mkdir -p "$HOME/.claude/skills"',
        "for skill in playwright-test-generator e2e-reviewer e2e-debugger; do",
        'ln -s "$HOME/.claude/e2e-skills/skills/$skill" '
        '"$HOME/.claude/skills/$skill"',
        'if [ -e "$HOME/.claude/skills/$skill" ] || '
        '[ -L "$HOME/.claude/skills/$skill" ]; then',
        'if [ -z "$skip_link" ]; then',
        "/skills",
    )
    if any(token not in text for token in required):
        errors.append(
            f"README i18n parity: {path} manual Claude Code clone must expose "
            "three direct per-skill roots, refuse to link over an existing same-named "
            "skill, document /skills verification, and clone the release tag"
        )
    if "~/.claude/skills/e2e-skills" in text:
        errors.append(
            f"README i18n parity: {path} manual Claude Code clone uses an "
            "unsupported nested bundle path"
        )


def check_codex_install_and_delegation_contract(path, text, errors):
    # Quick start is a read-only static scan, then skill installation; the
    # optional memo command lives in the shared installation guide, which the
    # README points to. The install block holds exactly the Claude Code and
    # Codex commands; `--all` creates a dot-directory per supported agent, so it
    # is only mentioned with a warning.
    shared_cli = (
        "npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a claude-code   # Claude Code\n"
        "npx --yes skills@1.5.21 add voidmatcha/e2e-skills#v3.12.0 --skill '*' -g -a codex         # Codex"
    )
    if text.count(shared_cli) != 1:
        errors.append(
            f"README i18n parity: {path} install must lead with exactly one "
            "Claude Code and Codex skills CLI block"
        )
    if "-g --all" in "\n".join(re.findall(r"```bash\n(.*?)\n```", text, re.S)):
        errors.append(f"README i18n parity: {path} must not put the --all install in a command block")
    blocks = re.findall(r"```bash\n(.*?)\n```", text, re.S)
    memo_command = re.compile(r"npx --yes --package=@voidmatcha/e2e-skills-scanner@[0-9]+\.[0-9]+\.[0-9]+ e2e-skills guidance --host codex --project \. --memo")
    scan_command = re.compile(r"npx --yes --package=@voidmatcha/e2e-skills-scanner@[0-9]+\.[0-9]+\.[0-9]+ e2e-skills scan tests/ --format text")
    if len(blocks) < 2 or not scan_command.fullmatch(blocks[0]) or blocks[1] != shared_cli:
        errors.append(f"README i18n parity: {path} quick start must follow scan, install order")
    # The skills come from a release tag, not the moving default branch, so a
    # fresh install matches the pinned scanner and `doctor` reports CURRENT.
    # Every skills ref and scanner pin in the file must name the manifest version.
    try:
        import json
        release = json.loads(pathlib.Path(".claude-plugin/plugin.json").read_text(encoding="utf-8"))["version"]
    except (OSError, ValueError, KeyError) as exc:
        errors.append(f"README i18n parity: cannot read the plugin version: {exc}")
        release = None
    if release:
        refs = re.findall(r"skills@1\.5\.21 add voidmatcha/e2e-skills(#v[0-9][^ `]*)?", text)
        pins = re.findall(r"@voidmatcha/e2e-skills-scanner@([0-9]+\.[0-9]+\.[0-9]+)", text)
        if not refs or any(ref != f"#v{release}" for ref in refs) or any(pin != release for pin in pins):
            errors.append(
                f"README i18n parity: {path} skills install ref and scanner pins "
                f"must all name release {release} (voidmatcha/e2e-skills#v{release})"
            )
    if '(docs/test-authoring-memo.md#the-memo)' not in text:
        errors.append(f"README i18n parity: {path} missing manual memo copy link")
    guide = installation_guide(path, text, errors)
    if guide and not memo_command.search(guide):
        errors.append(f"README i18n parity: {path} installation guide missing the memo command")
    scope_phrase = "works only with a session-wide `playwright-test` MCP server"
    required = (
        "npx --no-install playwright init-agents --loop=claude",
        "npx --no-install playwright init-agents --loop=codex",
        "`generator_write_test`",
        "`.codex/config.toml`",
        "e2e-skills doctor --host",
        "/plugin install e2e-skills@voidmatcha",
        "codex plugin add e2e-skills@voidmatcha",
        "e2e-skills scan path/to/tests --format text",
    )
    missing = [token for token in required if token not in text]
    if scope_phrase not in guide:
        missing.append(scope_phrase)
    if missing:
        errors.append(
            f"README i18n parity: {path} install section missing tokens {missing!r}"
        )
    for stale in ("install-codex-agents", "install-claude-agents", "dedicated subagent",
                  "Install e2e-skills for my current host"):
        if stale in text or stale in guide:
            errors.append(f"README i18n parity: {path} still documents removed install path {stale!r}")


def taxonomy_contract(text):
    headings = list(re.finditer(r"^#### P([012])\b.*$", text, re.M))
    pattern_severity = {}
    duplicates = []
    for index, heading in enumerate(headings):
        end = headings[index + 1].start() if index + 1 < len(headings) else len(text)
        section = text[heading.end():end]
        for pattern_id in re.findall(r"^\| (3b|\d+) \|", section, re.M):
            if pattern_id in pattern_severity:
                duplicates.append(pattern_id)
            pattern_severity[pattern_id] = f"P{heading.group(1)}"
    return pattern_severity, duplicates


def check_readme_intro_contract(path, text, merged_heading, false_green_heading, errors):
    expected_title = '<h1 align="center">E2E Skills</h1>'
    titles = re.findall(r"^(?:# [^\n]+|<h1\b[^>]*>.*?</h1>)$", text, re.M)
    if titles != [expected_title]:
        errors.append(
            f"README i18n parity: {path} title must be exactly {expected_title!r}"
        )

    anchor = '<a id="merged-upstream-fixes"></a>'
    merged_marker = f"## {merged_heading}"
    false_green_marker = f"## {false_green_heading}"
    if text.count(anchor) != 1:
        errors.append(
            f"README i18n parity: {path} must contain exactly one "
            "merged-upstream-fixes anchor"
        )
        return
    if text.count(merged_marker) != 1 or text.count(false_green_marker) != 1:
        errors.append(
            f"README i18n parity: {path} must contain exactly one "
            f"{merged_heading} and {false_green_heading} heading"
        )
        return
    # The full merged-fixes table sits near the end, but the trust signal
    # stays above the first false-green walkthrough: a proof link to the
    # table must appear before that heading, and the anchor must sit on the
    # table's own heading.
    if not text.startswith(f"{anchor}\n\n{merged_marker}", text.index(anchor)):
        errors.append(
            f"README i18n parity: {path} merged-upstream-fixes anchor must "
            f"directly precede {merged_heading}"
        )
    proof_link = text.find("](#merged-upstream-fixes)")
    if proof_link < 0 or proof_link > text.index(false_green_marker):
        errors.append(
            f"README i18n parity: {path} {merged_heading} link must appear before "
            f"{false_green_heading}"
        )


scanner_transcript_re = re.compile(
    r"^```console\n"
    r"\$ npx --yes --package=@voidmatcha/e2e-skills-scanner@[0-9]+\.[0-9]+\.[0-9]+ e2e-skills scan tests/ --format text\n"
    r"(.*?)"
    r"^```$",
    re.M | re.S,
)


def check_scanner_transcript_contract(path, text, errors):
    matches = scanner_transcript_re.findall(text)
    if len(matches) != 1:
        errors.append(
            f"README i18n parity: {path} missing or duplicated scanner transcript"
        )
        return None
    transcript = matches[0].strip()
    required_lines = (
        "Node source scan (canonical report view)",
        "[P0][CONFIRMED] #4f Static finding (2 hits)",
        '"login.spec.ts":5: #4f',
        '"login.spec.ts":6: #4f',
        "Summary: 2 total hit(s), 2 P0",
    )
    missing_or_duplicated = [
        line for line in required_lines if transcript.count(line) != 1
    ]
    if missing_or_duplicated:
        errors.append(
            f"README i18n parity: {path} scanner transcript must preserve "
            "the current P0 finding and summary output"
        )
    return transcript


def check_platform_contract(path, text, scope_heading, errors):
    # The section may be a top-level or an install subsection; it runs to the
    # next heading of the same or a higher level.
    markers = list(re.finditer(r"^(##|###) " + re.escape(scope_heading) + r"\n", text, re.M))
    if len(markers) != 1:
        errors.append(
            f"README i18n parity: {path} missing or duplicated {scope_heading} section"
        )
        return
    start = markers[0].end()
    level = len(markers[0].group(1))
    following = re.search(r"^#{2," + str(level) + r"} ", text[start:], re.M)
    end = start + following.start() if following else len(text)
    section = text[start:end]
    missing = [token for token in ("macOS", "Linux", "Windows") if token not in section]
    # One mention binds execution to WSL; the second keeps artifacts on its
    # filesystem instead of crossing the native Windows mount boundary.
    if section.count("WSL") < 2:
        missing.append("WSL execution/filesystem boundary")
    if missing:
        errors.append(
            f"README i18n parity: {path} {scope_heading} section missing "
            f"platform-limit tokens {missing!r}"
        )


canonical_commands, canonical_urls = install_contract(canonical)
if not canonical_commands or not canonical_urls:
    print("README i18n parity: canonical install command/URL contract is empty", file=sys.stderr)
    raise SystemExit(1)
canonical_patterns, canonical_duplicates = taxonomy_contract(canonical)
expected_pattern_ids = {
    "1", "2", "3", "3b", "4", "5", "6", "7", "8", "9", "10", "11",
    "12", "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23",
}
if (
    set(canonical_patterns) != expected_pattern_ids
    or canonical_duplicates
):
    print(
        "README i18n parity: canonical taxonomy contract is incomplete or duplicated",
        file=sys.stderr,
    )
    raise SystemExit(1)

errors = []
intro_contracts = {
    canonical_path: ("Merged upstream fixes", "What a false green looks like"),
    pathlib.Path("README.ko.md"): (
        "merge된 upstream 수정",
        "false green의 모습",
    ),
    pathlib.Path("README.ja.md"): (
        "マージされた upstream 修正",
        "false green の例",
    ),
    pathlib.Path("README.zh-cn.md"): (
        "已合入上游的修复",
        "false green 是什么样子",
    ),
}
scope_headings = {
    canonical_path: "Supported environments",
    pathlib.Path("README.ko.md"): "지원 환경",
    pathlib.Path("README.ja.md"): "対応環境",
    pathlib.Path("README.zh-cn.md"): "支持环境",
}
check_readme_intro_contract(
    canonical_path,
    canonical,
    *intro_contracts[canonical_path],
    errors,
)
canonical_scanner_transcript = check_scanner_transcript_contract(
    canonical_path,
    canonical,
    errors,
)
check_platform_contract(
    canonical_path,
    canonical,
    scope_headings[canonical_path],
    errors,
)
check_manual_clone_contract(canonical_path, canonical, errors)
check_codex_install_and_delegation_contract(canonical_path, canonical, errors)
contract_start = "<!-- README-I18N-CONTRACT:CORE-SAFETY:START -->"
contract_end = "<!-- README-I18N-CONTRACT:CORE-SAFETY:END -->"
contract_re = re.compile(
    re.escape(contract_start) + r"\n(.*?)\n" + re.escape(contract_end),
    re.S,
)
contract_hashes = {
    "README.md": "d86be54e01ae3c5964db8e7df5e949ae30168d22d4804d2df8c062fac8c505f3",
    "README.ko.md": "7eb941b33b53015efc9f1201b0d28c7b466d01a0c09fa9200c4e19f7bc29cd85",
    "README.ja.md": "c847712b7af3c125563f1c95d94d720a372f8599d7de113afb1bb11b95bb797b",
    "README.zh-cn.md": "d176c59349fc1f408539498487eeaaf69b40cbfa4873b871462ae6ee0af4bda0"
}
contract_tokens = (
    "24",
    "P0/P1/P2",
    "e2e-skills scan",
)
read_scope_start = "<!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:START -->"
read_scope_end = "<!-- README-I18N-CONTRACT:SCANNER-READ-SCOPE:END -->"
read_scope_re = re.compile(
    r"^> " + re.escape(read_scope_start) + r"\n"
    r"(.*?)"
    r"^> " + re.escape(read_scope_end),
    re.M | re.S,
)
read_scope_hashes = {
    "README.md": "9209cac05d579471fd256711cef1dbf6f76d65b8b562cf04ca187471a82d100c",
    "README.ko.md": "f2acdd5b643cf521142015c2ae10a762ec4e43401b09c7bad8b4c7bca7852518",
    "README.ja.md": "e3ff750d899a3d4d63f3df80c25330b1528e71c297c793ba05ecc22f0aefb55e",
    "README.zh-cn.md": "845d90bae16c9b33eba5de39b18c20a088c65fd8643cde55f1fa175b59c87c8f",
}


def check_protected_contract(path, text):
    matches = contract_re.findall(text)
    if len(matches) != 1:
        errors.append(
            f"README i18n parity: {path} missing or duplicated protected semantic contract"
        )
        return
    contract = matches[0].strip()
    missing = [token for token in contract_tokens if token not in contract]
    if missing:
        errors.append(
            f"README i18n parity: {path} protected semantic contract missing "
            f"tokens {missing!r}"
        )
        return
    digest = hashlib.sha256(contract.encode("utf-8")).hexdigest()
    if digest != contract_hashes[path.name]:
        errors.append(
            f"README i18n parity: {path} protected semantic contract changed; "
            "review the scope/safety claims and update its accepted digest"
        )


def check_scanner_read_scope_contract(path, text):
    matches = read_scope_re.findall(text)
    if len(matches) != 1:
        errors.append(
            f"README i18n parity: {path} missing or duplicated protected "
            "scanner read-scope contract"
        )
        return
    contract = "\n".join(
        re.sub(r"^> ?", "", line)
        for line in matches[0].strip().splitlines()
    ).strip()
    if "fixture/support" not in contract:
        errors.append(
            f"README i18n parity: {path} protected scanner read-scope contract "
            "missing fixture/support exception"
        )
        return
    digest = hashlib.sha256(contract.encode("utf-8")).hexdigest()
    if digest != read_scope_hashes[path.name]:
        errors.append(
            f"README i18n parity: {path} protected scanner read-scope contract "
            "changed; review the requested-path/containing-project exception "
            "and update its accepted digest"
        )


check_protected_contract(canonical_path, canonical)
check_scanner_read_scope_contract(canonical_path, canonical)
en_sections = len(re.findall(r"^## ", canonical, re.M))
en_fences = len(re.findall(r"^```", canonical, re.M))
for path in translations:
    if not path.is_file():
        errors.append(f"README i18n parity: translation missing: {path}")
        continue
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        errors.append(f"README i18n parity: cannot read {path}: {exc}")
        continue
    check_readme_intro_contract(path, text, *intro_contracts[path], errors)
    scanner_transcript = check_scanner_transcript_contract(path, text, errors)
    if (
        canonical_scanner_transcript is not None
        and scanner_transcript is not None
        and scanner_transcript != canonical_scanner_transcript
    ):
        errors.append(
            f"README i18n parity: {path} scanner transcript differs from README.md"
        )
    check_platform_contract(path, text, scope_headings[path], errors)
    check_manual_clone_contract(path, text, errors)
    check_codex_install_and_delegation_contract(path, text, errors)
    acknowledgements = canonical_ack_re.findall(text)
    if len(acknowledgements) != 1:
        errors.append(
            f"README i18n parity: {path} missing or duplicated canonical "
            "revision acknowledgement"
        )
    elif acknowledgements[0] != canonical_digest:
        errors.append(
            f"README i18n parity: {path} canonical revision acknowledgement is "
            "stale; review the translation against exact README.md bytes and "
            "update the digest (translation quality is not attested)"
        )
    sections = len(re.findall(r"^## ", text, re.M))
    fences = len(re.findall(r"^```", text, re.M))
    if sections != en_sections:
        errors.append(
            f"README i18n parity: {path} has {sections} '## ' sections, "
            f"README.md has {en_sections}"
        )
    if fences != en_fences:
        errors.append(
            f"README i18n parity: {path} has {fences} code fences, "
            f"README.md has {en_fences}"
        )
    if "docs/assets/finding-locator-truthiness.png" not in text:
        errors.append(f"README i18n parity: {path} missing hero image")
    if 'README.md">English' not in text:
        errors.append(f"README i18n parity: {path} missing language switcher")
    commands, urls = install_contract(text)
    if commands != canonical_commands:
        errors.append(
            f"README i18n parity: {path} canonical install commands differ from README.md"
        )
    if urls != canonical_urls:
        errors.append(
            f"README i18n parity: {path} canonical repository URLs differ from README.md"
        )
    patterns, duplicates = taxonomy_contract(text)
    if patterns != canonical_patterns or duplicates:
        errors.append(
            f"README i18n parity: {path} pattern ID/severity contract differs from README.md"
        )
    check_protected_contract(path, text)
    check_scanner_read_scope_contract(path, text)

if errors:
    for error in errors:
        print(error, file=sys.stderr)
    raise SystemExit(1)
PY
  then
    ok "README contracts and exact canonical-revision acknowledgements (translation quality not attested)"
  else
    err "README i18n parity failed"
  fi
else
  err "python3 unavailable; README i18n parity check did not run"
fi

fi

if review_selected "Language"; then
section "Language"
if command -v python3 >/dev/null 2>&1; then
  language_hits=$(mktemp "${TMPDIR:-/tmp}/e2e-skills-language-hits.XXXXXX")
  language_errors=$(mktemp "${TMPDIR:-/tmp}/e2e-skills-language-errors.XXXXXX")
  if python3 - >"$language_hits" 2>"$language_errors" <<'PY'
import pathlib
import re
import subprocess
import sys

def repo_files():
    result = subprocess.run(
        ['git', 'ls-files', '-co', '--exclude-standard', '--'],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.strip() or f"exit {result.returncode}"
        raise RuntimeError(f"git file enumeration failed: {detail}")
    return [pathlib.Path(line) for line in result.stdout.splitlines() if line]

hangul = re.compile(r'[\uAC00-\uD7AF]')
# Sanctioned exception: language-switcher lines that link to README.<lang>.md
# translation files may carry Hangul. Matches both markdown links
# ([\uD55C\uAD6D\uC5B4](README.ko.md)) and centered HTML links
# (<a href="README.ko.md">\uD55C\uAD6D\uC5B4</a>).
switcher = re.compile(r'(?:\(|href=["\x27])README\.[a-z]{2}(?:-[a-z]{2,4})?\.md')
hits = []
for path in sorted(p for p in repo_files() if p.suffix == '.md'):
    if not (path.as_posix() == 'README.md' or path.parts[:1] in [('docs',), ('skills',)]):
        continue
    if '/evals/' in str(path):
        continue
    try:
        text = path.read_text(encoding='utf-8')
    except (OSError, UnicodeError) as exc:
        raise RuntimeError(f"cannot read {path}: {exc}") from exc
    for line in text.splitlines():
        if hangul.search(line) and not switcher.search(line):
            hits.append(str(path))
            break
print('\n'.join(hits))
PY
  then
    hangul_hits=$(cat "$language_hits")
    if [ -z "$hangul_hits" ]; then
      ok "public docs and skill docs are English-only"
    else
      err "Korean text found in public docs: $hangul_hits"
    fi
  else
    err "Language checker failed closed"
    [ "$QUIET" = "0" ] && sed 's/^/      /' "$language_errors" >&2
  fi
  rm -f "$language_hits" "$language_errors"
else
  err "python3 unavailable; language check did not run"
fi

fi

echo ""
echo "========================================"
if [ -n "$REVIEW_ONLY" ]; then
  echo "  Review (partial, --only=$REVIEW_ONLY): $PASSED passed, $WARNINGS warnings, $ERRORS errors"
else
  echo "  Review: $PASSED passed, $WARNINGS warnings, $ERRORS errors"
fi
echo "========================================"

[ "$ERRORS" -gt 0 ] && exit 1
exit 0
