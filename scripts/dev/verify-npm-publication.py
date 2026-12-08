#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Read-only npm publication check against an npm pack --json receipt.

Exit 0: version, integrity and latest tag match. Exit 1: conflicting evidence.
Exit 2: pending, unavailable or invalid input. Never logs in or publishes.
"""
import argparse
import base64
import hashlib
import http.client
import json
from pathlib import Path
import time
import urllib.error
import urllib.parse
import urllib.request


def expected_receipt(path):
    entries = json.loads(path.read_text())
    if not isinstance(entries, list) or len(entries) != 1:
        raise ValueError("pack receipt must contain exactly one package")
    entry = entries[0]
    name, version = entry["id"].rsplit("@", 1)
    if not name or not version:
        raise ValueError("missing package identity")
    filename = entry["filename"]
    if not isinstance(filename, str) or Path(filename).name != filename:
        raise ValueError("tarball filename must be a basename")
    tarball = path.parent / filename
    if tarball.is_symlink() or not tarball.is_file():
        raise ValueError("tarball must be a regular sibling file")
    actual = "sha512-" + base64.b64encode(hashlib.sha512(tarball.read_bytes()).digest()).decode()
    if actual != entry["integrity"]:
        raise ValueError("local tarball does not match pack receipt")
    return name, version, actual


def fetch_document(name):
    url = "https://registry.npmjs.org/" + urllib.parse.quote(name, safe="")
    request = urllib.request.Request(url, headers={"Accept": "application/json", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


def assess(document, name, version, integrity):
    released = document.get("versions", {}).get(version)
    if released is None:
        return {"status": "PENDING", "reason": "version is not publicly available"}, 2
    if released.get("name") != name or released.get("version") != version:
        return {"status": "MISMATCH", "reason": "registry identity differs"}, 1
    if released.get("dist", {}).get("integrity") != integrity:
        return {"status": "MISMATCH", "reason": "registry integrity differs from prepared tarball"}, 1
    latest = document.get("dist-tags", {}).get("latest")
    if latest != version:
        return {"status": "PENDING", "reason": "version is public but latest tag differs", "latest": latest}, 2
    return {"status": "VERIFIED", "integrity": integrity, "latest": latest}, 0


def verify(name, version, integrity, wait_seconds=0, interval_seconds=10,
           fetch=fetch_document, now=time.monotonic, sleep=time.sleep):
    deadline = now() + wait_seconds
    while True:
        try:
            result, code = assess(fetch(name), name, version, integrity)
        except urllib.error.HTTPError as error:
            if error.code == 404:
                result, code = {"status": "PENDING", "reason": "package is not publicly available"}, 2
            else:
                return {"status": "UNAVAILABLE", "http_status": error.code}, 2
        except (OSError, http.client.HTTPException, ValueError, TypeError, AttributeError):
            return {"status": "UNAVAILABLE", "reason": "registry response unavailable or invalid"}, 2
        remaining = deadline - now()
        if code != 2 or remaining <= 0:
            return result, code
        sleep(min(interval_seconds, remaining))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pack-json", required=True, type=Path)
    parser.add_argument("--wait-seconds", type=int, default=0)
    parser.add_argument("--interval-seconds", type=int, default=10)
    args = parser.parse_args()
    if not 0 <= args.wait_seconds <= 900 or not 1 <= args.interval_seconds <= 60:
        parser.error("wait must be 0..900 seconds; interval must be 1..60 seconds")
    try:
        name, version, integrity = expected_receipt(args.pack_json)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        print(json.dumps({"status": "INVALID_INPUT", "reason": "invalid pack receipt or tarball"}))
        return 2
    result, code = verify(name, version, integrity, args.wait_seconds, args.interval_seconds)
    result.update(package=name, version=version, installation="NOT_CHECKED")
    print(json.dumps(result, indent=2))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
