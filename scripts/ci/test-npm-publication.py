#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Offline publication-state and prepared-artifact integrity regressions."""
import base64
import hashlib
import http.client
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import urllib.error

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("publication", ROOT / "scripts/dev/verify-npm-publication.py")
publication = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publication)
NAME, VERSION, INTEGRITY = "@example/scanner", "1.2.3", "sha512-test"


def document(integrity=INTEGRITY, latest=VERSION):
    return {"versions": {VERSION: {"name": NAME, "version": VERSION, "dist": {"integrity": integrity}}},
            "dist-tags": {"latest": latest}}


class PublicationTests(unittest.TestCase):
    def test_public_version_and_prepared_bytes_required(self):
        result, code = publication.assess(document(), NAME, VERSION, INTEGRITY)
        self.assertEqual((result["status"], code), ("VERIFIED", 0))

    def test_pending_publication_is_not_success(self):
        self.assertEqual(publication.assess({"versions": {}}, NAME, VERSION, INTEGRITY)[1], 2)

    def test_old_latest_is_not_success(self):
        self.assertEqual(publication.assess(document(latest="1.2.2"), NAME, VERSION, INTEGRITY)[1], 2)

    def test_wrong_registry_bytes_fail(self):
        self.assertEqual(publication.assess(document(integrity="sha512-wrong"), NAME, VERSION, INTEGRITY)[1], 1)

    def test_wrong_identity_fails(self):
        data = document()
        data["versions"][VERSION]["name"] = "another-package"
        self.assertEqual(publication.assess(data, NAME, VERSION, INTEGRITY)[1], 1)

    def test_wait_can_observe_processing_complete(self):
        responses = iter([{}, document()])
        clock = [0]
        def sleep(seconds):
            clock[0] += seconds
        result, code = publication.verify(NAME, VERSION, INTEGRITY, 20, 10,
            fetch=lambda _: next(responses), now=lambda: clock[0], sleep=sleep)
        self.assertEqual((result["status"], code, clock[0]), ("VERIFIED", 0, 10))

    def test_pending_wait_expires(self):
        clock = [0]
        def sleep(seconds):
            clock[0] += seconds
        result, code = publication.verify(NAME, VERSION, INTEGRITY, 12, 10,
            fetch=lambda _: {}, now=lambda: clock[0], sleep=sleep)
        self.assertEqual((result["status"], code, clock[0]), ("PENDING", 2, 12))

    def test_auth_failure_does_not_retry_or_switch_identity(self):
        def fetch(_):
            raise urllib.error.HTTPError("https://registry.npmjs.org", 401, "unauthorized", {}, None)
        result, code = publication.verify(NAME, VERSION, INTEGRITY, 20,
            fetch=fetch, sleep=lambda _: self.fail("auth failures must not retry"))
        self.assertEqual((result["status"], code), ("UNAVAILABLE", 2))

    def test_http_404_is_pending(self):
        def fetch(_):
            raise urllib.error.HTTPError("https://registry.npmjs.org", 404, "not found", {}, None)
        self.assertEqual(publication.verify(NAME, VERSION, INTEGRITY, fetch=fetch)[0]["status"], "PENDING")

    def test_malformed_registry_response_is_inconclusive(self):
        result, code = publication.verify(NAME, VERSION, INTEGRITY, fetch=lambda _: [])
        self.assertEqual((result["status"], code), ("UNAVAILABLE", 2))

    def test_truncated_http_body_is_inconclusive(self):
        def fetch(_):
            raise http.client.IncompleteRead(b"partial", 100)
        result, code = publication.verify(NAME, VERSION, INTEGRITY, fetch=fetch)
        self.assertEqual((result["status"], code), ("UNAVAILABLE", 2))

    def test_only_confirmed_absence_allows_a_publish_attempt(self):
        old = "1.2.2"
        registry = {"name": NAME, "dist-tags": {"latest": old}, "versions": {old: {"version": old}}}

        def check(data):
            return publication.verify(NAME, VERSION, INTEGRITY, fetch=lambda _: data, preflight=True)

        self.assertEqual(check(registry)[1], 3)
        for bad in [{}, {"versions": {}}, dict(registry, name="other"),
                    dict(registry, versions=[]), dict(registry, versions={}),
                    dict(registry, versions={old: {}, VERSION: None}),
                    dict(registry, **{"dist-tags": {"latest": "missing"}})]:
            with self.subTest(data=bad):
                self.assertNotEqual(check(bad)[1], 3)
        self.assertEqual(check(document())[1], 0)
        self.assertEqual(check(document(latest=old))[1], 2)
        self.assertEqual(check(document(integrity="other"))[1], 1)
        for status in (401, 404, 503):
            def fail(_):
                raise urllib.error.HTTPError("https://registry.npmjs.org", status, "unavailable", {}, None)
            with self.subTest(status=status):
                self.assertNotEqual(publication.verify(
                    NAME, VERSION, INTEGRITY, fetch=fail, preflight=True)[1], 3)

    def test_release_receipt_must_bind_tag_package_and_only_tarball(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            name = "@voidmatcha/e2e-skills-scanner"
            tarball = root / f"voidmatcha-e2e-skills-scanner-{VERSION}.tgz"
            tarball.write_bytes(b"prepared archive")
            integrity = "sha512-" + base64.b64encode(hashlib.sha512(tarball.read_bytes()).digest()).decode()
            receipt = root / "pack.json"
            entry = {"id": f"{name}@{VERSION}", "filename": tarball.name, "integrity": integrity}
            tag = f"v{VERSION}"
            for data in ([entry], {name: entry}):
                receipt.write_text(json.dumps(data))
                self.assertEqual(publication.expected_receipt(receipt, release_tag=tag), (name, VERSION, integrity))
                with self.assertRaises(ValueError):
                    publication.expected_receipt(receipt, release_tag="v1.2.4")
            receipt.write_text(json.dumps([dict(entry, id=f"{NAME}@{VERSION}")]))
            with self.assertRaises(ValueError):
                publication.expected_receipt(receipt, release_tag=tag)
            receipt.write_text(json.dumps([entry]))
            (root / "extra.tgz").write_bytes(b"other")
            with self.assertRaises(ValueError):
                publication.expected_receipt(receipt, release_tag=tag)

    def test_receipt_requires_exact_local_tarball_and_safe_filename(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            tarball = root / "package.tgz"
            tarball.write_bytes(b"prepared archive")
            integrity = "sha512-" + base64.b64encode(hashlib.sha512(tarball.read_bytes()).digest()).decode()
            receipt = root / "pack.json"
            entry = {"id": NAME + "@" + VERSION, "filename": tarball.name, "integrity": integrity}
            receipt.write_text(json.dumps([entry]))
            self.assertEqual(publication.expected_receipt(receipt), (NAME, VERSION, integrity))
            receipt.write_text(json.dumps({NAME: entry}))
            self.assertEqual(publication.expected_receipt(receipt), (NAME, VERSION, integrity))
            for invalid in [{"other": entry}, {NAME: entry, "other": entry}, [entry, entry],
                            {NAME: dict(entry, name="other")}, {NAME: dict(entry, version="2.0.0")}]:
                with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                    receipt.write_text(json.dumps(invalid))
                    publication.expected_receipt(receipt)
            receipt.write_text(json.dumps({NAME: entry}))
            tarball.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                publication.expected_receipt(receipt)
            entry["filename"] = "../package.tgz"
            receipt.write_text(json.dumps([entry]))
            with self.assertRaises(ValueError):
                publication.expected_receipt(receipt)


if __name__ == "__main__":
    unittest.main()
