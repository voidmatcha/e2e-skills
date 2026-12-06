#!/bin/bash -p
# SPDX-License-Identifier: Apache-2.0
# Run the assertion-flip browser-free suites in the same Linux image as
# linux-script-check.sh. Start from git archive HEAD and overlay only the
# flip sources, suites and their scanner runtime dependencies, so uncommitted
# fixes can be checked without copying unrelated worktree files into the container.
set -euo pipefail

PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PATH
export COPYFILE_DISABLE=1
unset CDPATH ENV BASH_ENV GLOBIGNORE

IMAGE="node@sha256:3ed98443660ff48413b5af19ecefce3b9d50845a901a43420d47cc63a9fddbe9"
REPO_ROOT="$(/usr/bin/git rev-parse --show-toplevel)"
DOCKER=""
for candidate in /usr/local/bin/docker /opt/homebrew/bin/docker /usr/bin/docker; do
  if [ -x "$candidate" ]; then
    DOCKER="$candidate"
    break
  fi
done
if [ -z "$DOCKER" ] || ! "$DOCKER" info >/dev/null 2>&1; then
  echo "linux-flip-check: Docker is unavailable" >&2
  exit 2
fi

SNAPSHOT_ROOT="$(mktemp -d "$REPO_ROOT/.linux-flip-check.XXXXXXXX")"
trap 'rm -rf "$SNAPSHOT_ROOT"' EXIT
mkdir "$SNAPSHOT_ROOT/repo"
/usr/bin/git -C "$REPO_ROOT" archive --format=tar HEAD | tar -xf - -C "$SNAPSHOT_ROOT/repo"
for file in \
  scripts/rotten-green/flip.mjs \
  scripts/rotten-green/match.mjs \
  scripts/rotten-green/gate-probes.mjs \
  scripts/rotten-green/playwright-reporter.mjs \
  scripts/rotten-green/cypress-flip.mjs \
  scripts/evals/run-rotten-green-fixtures.py \
  scripts/ci/test-rotten-green.py \
  scripts/ci/test-cypress-flip.py; do
  cp "$REPO_ROOT/$file" "$SNAPSHOT_ROOT/repo/$file"
done
# Source-bound scan receipts require the current generated scanner too. Copy
# tracked runtime files only; its launcher verifies the copied manifest/bytes.
/usr/bin/git -C "$REPO_ROOT" ls-files -z -- \
  skills/e2e-reviewer/scripts/scan.sh \
  skills/e2e-reviewer/scripts/scanner |
  while IFS= read -r -d '' file; do
    mkdir -p "$(dirname "$SNAPSHOT_ROOT/repo/$file")"
    cp "$REPO_ROOT/$file" "$SNAPSHOT_ROOT/repo/$file"
  done

echo "==> linux-flip-check: browser-free suites in $IMAGE"
# The single-quoted script expands only inside Linux.
# shellcheck disable=SC2016
tar --no-xattrs -cf - -C "$SNAPSHOT_ROOT/repo" . |
  "$DOCKER" run --init --rm -i --network=bridge "$IMAGE" /bin/bash -c '
    set -euo pipefail
    export DEBIAN_FRONTEND=noninteractive
    export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
    /usr/local/bin/node -e "if (Number(process.versions.node.split(\".\")[0]) < 22) process.exit(2)"
    apt-get update -qq >/dev/null
    apt-get install -y -qq --no-install-recommends python3 ripgrep git ca-certificates procps >/dev/null
    useradd --create-home checker
    install -d -o checker -g checker /srv/repo
    tar -x -C /srv/repo --no-same-owner
    chown -R checker:checker /srv/repo
    su checker -s /bin/bash -c "cd /srv/repo && git init -q"
    cd /srv/repo
    for suite in scripts/ci/test-rotten-green.py scripts/ci/test-cypress-flip.py; do
      echo "--- $suite"
      test -f "$suite" || { echo "linux-flip-check: missing suite: $suite" >&2; exit 1; }
      su checker -s /bin/bash -c "cd /srv/repo && umask 022 && python3 -B $suite" || exit 1
    done
  '
echo "==> linux-flip-check: pass"
