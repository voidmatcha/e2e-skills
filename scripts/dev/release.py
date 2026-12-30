#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Turn the work collected on `next` into one release commit.

prepare X.Y.Z     stage everything on origin/next, with the version bumped, on a
                  new release/X.Y.Z branch cut from origin/main. Commits nothing.
bump X.Y.Z        only rewrite the current version in the working tree.
verify-tag vX.Y.Z check a release tag before npm publication (used by CI).
finish X.Y.Z      after npm has the version: move main, the major tag and next,
                  and create the GitHub release. Prints the plan unless --yes.
"""
import argparse
import datetime
import hashlib
import json
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SEMVER = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")
PACKAGE = "@voidmatcha/e2e-skills-scanner"
VERSION_FIELDS = (
    ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", ".codex-plugin/plugin.json",
    "packages/scanner/package.json", "packages/scanner/package-lock.json",
    "skills/e2e-debugger/SKILL.md", "skills/e2e-reviewer/SKILL.md",
    "skills/playwright-test-generator/SKILL.md",
)
# Records of what an older version did. Their version numbers never move.
HISTORY = ("CHANGELOG.md", "benchmarks/", "docs/benchmarks/", "scripts/evals/", "scripts/ci/fixtures/")
REQUIRED_CHECKS = ("e2e-skills-ci", "installed-scanner (ubuntu-latest)",
                   "installed-scanner (macos-latest)", "installed-scanner (windows-latest)")

SOURCE = re.compile(r"^Released-from: ([0-9a-f]{40})$", re.M)


class ReleaseError(Exception):
    pass


def git(root, *args):
    done = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    if done.returncode:
        raise ReleaseError(f"git {' '.join(args)}: {done.stderr.strip() or done.stdout.strip()}")
    return done.stdout.strip()


def is_ancestor(root, old, new):
    return subprocess.run(["git", "-C", str(root), "merge-base", "--is-ancestor", old, new],
                          capture_output=True).returncode == 0


def parse(version):
    if not SEMVER.fullmatch(version):
        raise ReleaseError(f"not a release version: {version!r} (expected X.Y.Z)")
    return tuple(map(int, version.split(".")))


def current_version(root):
    return json.loads((root / ".claude-plugin/plugin.json").read_text(encoding="utf-8"))["version"]


def pin_pattern(old):
    # The pin shapes that review.sh "Release pins" checks, plus links to the tag.
    return re.compile(
        r"(" + re.escape(PACKAGE) + r"@|\be2e-skills-scanner@|voidmatcha/e2e-skill[sz]#v|--branch v"
        r"|/blob/v|\bpins? `?|\bprepared )" + re.escape(old) + r"(?![\w.-]*\d)")


def bump(root, new, today):
    old = current_version(root)
    if parse(new) <= parse(old):
        raise ReleaseError(f"{new} is not newer than {old}")
    changelog = root / "CHANGELOG.md"
    log = changelog.read_text(encoding="utf-8")
    section = re.search(r"^## \[Unreleased\]\n(.*?)(?=^## \[|\Z)", log, re.M | re.S)
    if not section or not re.search(r"^- ", section.group(1), re.M):
        raise ReleaseError("CHANGELOG.md has no entries under ## [Unreleased]")
    edits = {changelog: log.replace("## [Unreleased]\n", f"## [{new}] - {today}\n", 1)}
    pins, left = pin_pattern(old), []
    for name in git(root, "ls-files", "-z").split("\0"):
        if not name or name.startswith(HISTORY) or not (root / name).is_file():
            continue
        path = root / name
        try:
            text = path.read_bytes().decode("utf-8")
        except UnicodeDecodeError:
            continue
        if old not in text:
            if name in VERSION_FIELDS:
                raise ReleaseError(f"{name} does not carry the current version {old}")
            continue
        fresh = pins.sub(lambda match: match.group(1) + new, text)
        if name.endswith("package-lock.json"):
            if name in VERSION_FIELDS:
                fresh, count = re.subn(
                    r'("name": "' + re.escape(PACKAGE) + r'",\s+"version": ")' + re.escape(old) + '"',
                    lambda match: match.group(1) + new + '"', fresh)
                if count != 2:
                    raise ReleaseError(f"{name}: expected 2 version fields, found {count}")
        elif name in VERSION_FIELDS:
            fresh, count = re.subn(r'(^\s*"?version"?: ")' + re.escape(old) + '"',
                                   lambda match: match.group(1) + new + '"', fresh, flags=re.M)
            if count != 1:
                raise ReleaseError(f"{name}: expected 1 version field, found {count}")
        if fresh != text:
            edits[path] = fresh
        if not name.endswith("package-lock.json"):
            left += [f"{name}:{number}" for number, line in enumerate(fresh.splitlines(), 1) if old in line]
    # Each translation records the README.md digest it was reviewed against. Moving
    # only version numbers keeps a current record current; a stale one stays stale.
    readme = root / "README.md"
    if readme in edits:
        before, after = (hashlib.sha256(data).hexdigest()
                         for data in (readme.read_bytes(), edits[readme].encode("utf-8")))
        for path in sorted(root.glob("README.*.md")):
            text = edits.get(path) or path.read_text(encoding="utf-8")
            if before in text:
                edits[path] = text.replace(before, after)
    for path, text in edits.items():
        path.write_bytes(text.encode("utf-8"))
    print(f"bumped {old} -> {new} in {len(edits)} files")
    if left:
        print(f"still naming {old}; check that each one describes the past:")
        print("\n".join("  " + line for line in left))
    return old


def prepare(root, new, today):
    parse(new)
    if git(root, "status", "--porcelain"):
        raise ReleaseError("the working tree is not clean")
    git(root, "fetch", "--quiet", "origin", "main", "next")
    if not is_ancestor(root, "origin/main", "origin/next"):
        raise ReleaseError("origin/main has commits that origin/next lacks; merge main into next first")
    if git(root, "rev-parse", "origin/main^{tree}") == git(root, "rev-parse", "origin/next^{tree}"):
        raise ReleaseError("origin/next has nothing to release")
    if git(root, "ls-remote", "origin", f"refs/tags/v{new}", f"refs/heads/release/{new}"):
        raise ReleaseError(f"v{new} or release/{new} already exists on origin")
    start = git(root, "rev-parse", "--abbrev-ref", "HEAD")
    if start == "HEAD":
        start = git(root, "rev-parse", "HEAD")
    subjects = git(root, "log", "--no-merges", "--format=- %s", "origin/main..origin/next")
    source = git(root, "rev-parse", "origin/next")
    branch = f"release/{new}"
    git(root, "switch", "--quiet", "--no-track", "-c", branch, "origin/main")
    try:
        git(root, "read-tree", "-u", "--reset", source)
        bump(root, new, today)
        git(root, "add", "--all")
    except (ReleaseError, OSError):
        git(root, "reset", "--quiet", "--hard")
        git(root, "switch", "--quiet", start)
        git(root, "branch", "--quiet", "-D", branch)
        raise
    draft = Path(git(root, "rev-parse", "--absolute-git-dir")) / "RELEASE_DRAFT"
    draft.write_text(f"feat: release {new}\n\n{subjects}\n\nReleased-from: {source}\n", encoding="utf-8")
    print(f"staged on {branch}; nothing is committed. Next:")
    print(f"  git commit -e -F '{draft}'")
    print("  /bin/bash -p scripts/ci/ci-local.sh --all")
    print(f"  git push -u origin {branch}   # starts CI; then tag v{new} and push the tag")


def released_from(root, commit):
    """The `next` commit that a release commit was made from."""
    found = SOURCE.findall(git(root, "show", "--no-patch", "--format=%B", commit))
    if len(found) != 1 or not is_ancestor(root, found[0], "origin/next"):
        raise ReleaseError("the release commit needs its one `Released-from: <commit on next>` line")
    return found[0]


def merge_into_next(root, version, commit):
    # Merge from the released `next` commit, not from the old main: next already
    # holds this work, so only the version bump is new to it.
    bumped = git(root, "commit-tree", f"{commit}^{{tree}}", "-p", released_from(root, commit), "-m", "bump")
    try:
        tree = git(root, "merge-tree", "--write-tree", "origin/next", bumped).splitlines()[0]
    except ReleaseError as error:
        raise ReleaseError(f"the version bump conflicts with newer work on next: {error}") from error
    return git(root, "commit-tree", tree, "-p", "origin/next", "-p", commit, "-m", f"Merge release {version} into next")


def verify_tag(root, tag, check_runs=None):
    version = tag.removeprefix("v")
    parse(version)
    commit = git(root, "rev-parse", f"{tag}^{{commit}}")
    if git(root, "rev-parse", "HEAD") != commit:
        raise ReleaseError(f"the checkout is not {tag}")
    if current_version(root) != version:
        raise ReleaseError(f"{tag} does not match the manifest version {current_version(root)}")
    if json.loads((root / "packages/scanner/package.json").read_text())["version"] != version:
        raise ReleaseError(f"{tag} does not match the scanner package version")
    if not re.search(r"^## \[" + re.escape(version) + r"\] - \d{4}-\d\d-\d\d$",
                     (root / "CHANGELOG.md").read_text(encoding="utf-8"), re.M):
        raise ReleaseError(f"CHANGELOG.md has no dated section for {version}")
    parents = git(root, "rev-list", "--parents", "-n", "1", commit).split()[1:]
    on_main = is_ancestor(root, commit, "origin/main")
    if len(parents) != 1 or not (on_main or parents[0] == git(root, "rev-parse", "origin/main")):
        raise ReleaseError(f"{tag} must be exactly one commit on top of main")
    released_from(root, commit)
    if check_runs is not None:
        latest = {}
        for run in check_runs:
            if run["name"] not in latest or run["id"] > latest[run["name"]]["id"]:
                latest[run["name"]] = run
        bad = []
        for name in REQUIRED_CHECKS:
            run = latest.get(name)
            conclusion = "missing" if run is None else (run.get("conclusion") or "pending")
            if conclusion != "success":
                bad.append(f"{name} [{conclusion}]")
        if bad:
            raise ReleaseError("CI has not passed on this commit: " + ", ".join(bad))
    print(f"{tag} is one commit on main and matches the package version")
    return commit


def published(version):
    url = "https://registry.npmjs.org/" + PACKAGE.replace("/", "%2F")
    with urllib.request.urlopen(url, timeout=15) as response:
        document = json.load(response)
    return version in document["versions"] and document["dist-tags"]["latest"] == version


def finish(root, version, execute, is_published=published, run=None):
    parse(version)
    tag, major = f"v{version}", f"v{version.split('.')[0]}"
    git(root, "fetch", "--quiet", "origin", "main", "next", f"refs/tags/{tag}:refs/tags/{tag}")
    commit = git(root, "rev-parse", f"{tag}^{{commit}}")
    if not (is_ancestor(root, "origin/main", commit) or is_ancestor(root, commit, "origin/main")):
        raise ReleaseError(f"main has moved away from {tag}")
    if not is_published(version):
        raise ReleaseError(f"npm does not serve {version} as latest yet; wait for the Release workflow")
    log = git(root, "show", f"{commit}:CHANGELOG.md")
    notes = re.search(r"^## \[" + re.escape(version) + r"\][^\n]*\n(.*?)(?=^## \[|\Z)", log + "\n", re.M | re.S)
    if not notes:
        raise ReleaseError(f"CHANGELOG.md has no section for {version}")
    notes_file = Path(git(root, "rev-parse", "--absolute-git-dir")) / "RELEASE_NOTES"
    notes_file.write_text(notes.group(1).strip() + "\n", encoding="utf-8")
    steps = []
    if not is_ancestor(root, commit, "origin/main"):
        steps.append(["git", "push", "origin", f"{commit}:refs/heads/main"])
    steps += [
        ["git", "tag", "--force", "-a", major, "-m", f"e2e-skills {version}", commit],
        ["git", "push", "--force", "origin", f"refs/tags/{major}"],
        ["gh", "release", "create", tag, "--verify-tag", "--title", f"e2e-skills {version}",
         "--notes-file", str(notes_file)],
    ]
    if not is_ancestor(root, commit, "origin/next"):
        steps.append(["git", "push", "origin", f"{merge_into_next(root, version, commit)}:refs/heads/next"])
    for step in steps:
        print(("+ " if execute else "would run: ") + " ".join(step))
        if execute:
            (run or (lambda command: subprocess.run(command, cwd=root, check=True)))(step)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("prepare", "bump", "finish"):
        commands.add_parser(name).add_argument("version")
    commands.choices["finish"].add_argument("--yes", action="store_true")
    tag = commands.add_parser("verify-tag")
    tag.add_argument("tag")
    tag.add_argument("--check-runs", type=Path, help="JSON array of GitHub check runs for the commit")
    args = parser.parse_args()
    today = datetime.date.today().isoformat()
    try:
        if args.command == "prepare":
            prepare(ROOT, args.version, today)
        elif args.command == "bump":
            bump(ROOT, args.version, today)
        elif args.command == "finish":
            finish(ROOT, args.version, args.yes)
        else:
            verify_tag(ROOT, args.tag, json.loads(args.check_runs.read_text()) if args.check_runs else None)
    except (ReleaseError, OSError, subprocess.CalledProcessError) as error:
        print(f"release: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
