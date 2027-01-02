#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Run scripts/dev/release.py against throwaway repositories. No network."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("release", ROOT / "scripts/dev/release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
OLD = release.current_version(ROOT)
major, minor, _ = release.parse(OLD)
NEW, DAY = f"{major}.{minor + 1}.0", "2030-01-02"
CHECKS = [{"id": number, "name": name, "conclusion": "success"}
          for number, name in enumerate(release.REQUIRED_CHECKS)]


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp(prefix="release-test-"))
        self.addCleanup(shutil.rmtree, self.base)
        for key, value in {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
                           "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
                           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}.items():
            previous = os.environ.get(key)
            os.environ[key] = value
            self.addCleanup(lambda k=key, v=previous: os.environ.pop(k) if v is None else os.environ.update({k: v}))
        self.repo = self.base / "work"
        self.repo.mkdir()
        self.git("init", "--quiet", "-b", "main")
        for name in (*release.VERSION_FIELDS, "README.md", "README.ko.md", "SETUP.md", "scripts/actions/scan.mjs"):
            target = self.repo / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        (self.repo / "README.ja.md").write_text("reviewed against sha256=" + "0" * 64 + "\n")
        (self.repo / "history.md").write_text(f"{OLD} was twice as fast.\n")
        (self.repo / "CHANGELOG.md").write_text(f"# Changelog\n\n## [{OLD}] - 2029-01-01\n\n- Old entry, scanner@{OLD}.\n")
        self.commit("base")
        subprocess.run(["git", "clone", "--quiet", "--bare", str(self.repo), str(self.base / "origin.git")], check=True)
        self.git("remote", "add", "origin", str(self.base / "origin.git"))
        self.git("switch", "--quiet", "-c", "next")
        self.git("push", "--quiet", "-u", "origin", "next")

    def git(self, *args):
        return release.git(self.repo, *args)

    def commit(self, message):
        self.git("add", "--all")
        self.git("commit", "--quiet", "-m", message)

    def quietly(self, function, *args, **kwargs):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            function(*args, **kwargs)
        return output.getvalue()

    def add_work(self):
        for number in (1, 2):
            (self.repo / f"feature{number}.txt").write_text("x\n")
            log = self.repo / "CHANGELOG.md"
            if number == 1:
                log.write_text(log.read_text().replace("# Changelog\n", "# Changelog\n\n## [Unreleased]\n\n- New entry.\n"))
            self.commit(f"feat: work {number}")
        self.git("push", "--quiet", "origin", "next")

    def prepared(self):
        self.add_work()
        output = self.quietly(release.prepare, self.repo, NEW, DAY)
        self.git("commit", "--quiet", "-F", str(self.repo / ".git/RELEASE_DRAFT"))
        self.git("tag", "-a", f"v{NEW}", "-m", "release")
        return output

    def test_prepare_makes_one_commit_with_every_pin_moved(self):
        output = self.prepared()
        self.assertEqual(self.git("rev-list", "--count", "origin/main..HEAD"), "1")
        self.assertTrue((self.repo / "feature2.txt").is_file())
        self.assertIn("history.md:1", output)
        draft = (self.repo / ".git/RELEASE_DRAFT").read_text()
        self.assertIn("- feat: work 1", draft)
        for name in (*release.VERSION_FIELDS, "SETUP.md", "scripts/actions/scan.mjs"):
            text = (self.repo / name).read_text()
            self.assertIn(NEW, text, name)
            self.assertNotIn(OLD, text, name)
        readme = (self.repo / "README.md").read_text()
        self.assertFalse(re.search(r"(scanner@|#v|/blob/v)" + re.escape(OLD), readme))
        self.assertIn(hashlib.sha256(readme.encode()).hexdigest(), (self.repo / "README.ko.md").read_text())
        self.assertIn("sha256=" + "0" * 64, (self.repo / "README.ja.md").read_text())
        self.assertEqual((self.repo / "history.md").read_text(), f"{OLD} was twice as fast.\n")
        log = (self.repo / "CHANGELOG.md").read_text()
        self.assertIn(f"## [{NEW}] - {DAY}\n\n- New entry.", log)
        self.assertIn(f"scanner@{OLD}", log)
        self.assertNotIn("Unreleased", log)
        self.quietly(release.verify_tag, self.repo, f"v{NEW}", CHECKS)

    def test_prepare_refuses_and_restores_the_checkout(self):
        with self.assertRaisesRegex(release.ReleaseError, "nothing to release"):
            release.prepare(self.repo, NEW, DAY)
        (self.repo / "feature.txt").write_text("x\n")
        self.commit("feat: no changelog entry")
        self.git("push", "--quiet", "origin", "next")
        for version, reason in ((NEW, "no entries"), (OLD, "not newer"), ("4.0", "not a release version")):
            with self.assertRaisesRegex(release.ReleaseError, reason):
                release.prepare(self.repo, version, DAY)
            self.assertEqual(self.git("rev-parse", "--abbrev-ref", "HEAD"), "next")
            self.assertEqual(self.git("status", "--porcelain"), "")
            self.assertEqual(self.git("branch", "--list", "release/*"), "")
        (self.repo / "stray.txt").write_text("x\n")
        with self.assertRaisesRegex(release.ReleaseError, "not clean"):
            release.prepare(self.repo, NEW, DAY)

    def test_prepare_refuses_when_main_is_ahead(self):
        self.add_work()
        self.git("switch", "--quiet", "main")
        (self.repo / "hotfix.txt").write_text("x\n")
        self.commit("fix: straight to main")
        self.git("push", "--quiet", "origin", "main")
        with self.assertRaisesRegex(release.ReleaseError, "merge main into next"):
            release.prepare(self.repo, NEW, DAY)

    def test_tag_diagnoses_the_latest_run_without_accepting_a_queue(self):
        self.prepared()
        name = "installed-scanner (macos-latest)"
        queued = {"id": 99, "name": name, "conclusion": None}
        for runs, message in [
            ([queued, *CHECKS], "pending"),
            ([*CHECKS, dict(queued, conclusion="cancelled")], "cancelled"),
            ([*CHECKS, dict(queued, conclusion="failure")], "failure"),
            ([r for r in CHECKS if r["name"] != name], "missing"),
        ]:
            with self.subTest(message=message), self.assertRaises(release.ReleaseError) as caught:
                release.verify_tag(self.repo, f"v{NEW}", runs)
            self.assertIn(f"{name} [{message}]", str(caught.exception))
        passed = dict(queued, id=100, conclusion="success")
        self.quietly(release.verify_tag, self.repo, f"v{NEW}", [passed, *CHECKS, queued])

    def test_tag_needs_passing_ci_one_commit_and_the_right_version(self):
        self.prepared()
        for runs in ([], CHECKS[1:], [*CHECKS, {"id": 99, "name": "e2e-skills-ci", "conclusion": "failure"}]):
            with self.assertRaisesRegex(release.ReleaseError, "CI has not passed"):
                release.verify_tag(self.repo, f"v{NEW}", runs)
        self.git("tag", "v99.0.0")
        with self.assertRaisesRegex(release.ReleaseError, "does not match"):
            release.verify_tag(self.repo, "v99.0.0")
        (self.repo / "extra.txt").write_text("x\n")
        self.commit("second commit")
        self.git("tag", "--force", f"v{NEW}")
        with self.assertRaisesRegex(release.ReleaseError, "exactly one commit"):
            release.verify_tag(self.repo, f"v{NEW}")

    def test_tag_needs_the_next_commit_it_came_from(self):
        self.prepared()
        self.git("commit", "--quiet", "--amend", "-m", "feat: release without its source")
        self.git("tag", "--force", f"v{NEW}")
        with self.assertRaisesRegex(release.ReleaseError, "Released-from"):
            release.verify_tag(self.repo, f"v{NEW}", CHECKS)

    def test_finish_moves_main_and_next_only_after_npm(self):
        self.prepared()
        self.git("push", "--quiet", "origin", f"v{NEW}")
        commit, before = self.git("rev-parse", "HEAD"), self.git("rev-parse", "origin/main")
        with self.assertRaisesRegex(release.ReleaseError, "npm does not serve"):
            release.finish(self.repo, NEW, True, is_published=lambda _: False)
        plan = self.quietly(release.finish, self.repo, NEW, False, is_published=lambda _: True)
        self.assertIn("would run: git push origin", plan)
        self.assertEqual(self.git("ls-remote", "origin", "refs/heads/main").split()[0], before)
        # Work that lands on next while the release is in review must survive.
        self.git("switch", "--quiet", "next")
        (self.repo / "later.txt").write_text("x\n")
        self.commit("feat: later work")
        self.git("push", "--quiet", "origin", "next")
        calls = []

        def run(command):
            calls.append(command)
            if command[0] == "git":
                subprocess.run(command, cwd=self.repo, check=True, capture_output=True)

        self.quietly(release.finish, self.repo, NEW, True, is_published=lambda _: True, run=run)
        self.git("fetch", "--quiet", "origin")
        self.assertEqual(self.git("rev-parse", "origin/main"), commit)
        self.assertEqual(self.git("rev-parse", f"v{major}^{{commit}}"), commit)
        self.assertTrue(release.is_ancestor(self.repo, commit, "origin/next"))
        self.assertEqual(self.git("diff", "--name-only", "origin/main", "origin/next"), "later.txt")
        self.assertEqual([call[:3] for call in calls if call[0] == "gh"], [["gh", "release", "create"]])
        self.assertEqual((self.repo / ".git/RELEASE_NOTES").read_text(), "- New entry.\n")


class WorkflowTest(unittest.TestCase):
    text = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")

    def test_only_a_version_tag_publishes_and_no_token_is_stored(self):
        self.assertIn('on:\n  push:\n    tags: ["v[0-9]+.[0-9]+.[0-9]+"]\n\npermissions: {}\n', self.text)
        self.assertNotIn("secrets.", self.text)
        self.assertNotIn("NODE_AUTH_TOKEN", self.text)
        pack, publish = self.text.split("\n  publish:\n")
        self.assertNotIn("id-token", pack)
        self.assertIn("needs: pack\n", publish)
        self.assertEqual(self.text.count("id-token: write"), 1)
        self.assertIn("--ignore-scripts", publish)

    def test_publish_requires_an_explicit_new_version(self):
        publish = self.text.split("\n  publish:\n")[1]
        self.assertIn('--before-publish "$GITHUB_REF_NAME"', publish)
        self.assertEqual(publish.count('npm publish '), 1)
        self.assertIn('3) npm publish ', publish)
        self.assertIn('*) exit "$status" ;;', publish)

    def test_actions_are_pinned_and_required_checks_exist(self):
        for use in re.findall(r"uses: (\S+)", self.text):
            self.assertRegex(use, r"@[0-9a-f]{40}$")
        ci = (ROOT / ".github/workflows/e2e-smell-scan.yml").read_text(encoding="utf-8")
        self.assertIn("\n  e2e-skills-ci:\n", ci)
        self.assertIn("\n  installed-scanner:\n", ci)
        # Releases have no pull request, so the push itself must start CI.
        self.assertIn('  push:\n    branches: [main, next, "release/**"]\n', ci)
        for name in release.REQUIRED_CHECKS[1:]:
            self.assertIn(name.split("(")[1].rstrip(")"), ci)


if __name__ == "__main__":
    unittest.main()
