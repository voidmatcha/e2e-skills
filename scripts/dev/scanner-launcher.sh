#!/bin/bash -p
# SPDX-License-Identifier: Apache-2.0
# Copied to the installed reviewer's scripts/scan.sh by the runtime builder.
# Only this trusted local launcher starts Node; no target-project executable,
# package manager, shell analyzer or automatic download is used.
builtin unset ENV BASH_ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH
builtin unset LD_PRELOAD LD_LIBRARY_PATH DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH
while IFS= builtin read -r scanner_function; do
  builtin unset -f "$scanner_function"
done < <(builtin compgen -A function)
builtin shopt -u expand_aliases
builtin unalias -a 2>/dev/null || true
builtin export PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=C LC_ALL=C
builtin set -uo pipefail

# Node never comes from PATH: a checkout under review could put its own `node`
# first. The four standard paths are tried in order. E2E_SKILLS_NODE_BIN is the
# one explicit opt-in for a version-manager install (nvm, fnm, volta, mise,
# asdf); when it is set nothing else is tried, and it must be an absolute path
# whose real file group and other users cannot write, matching the CI gate.
# Symlinks are resolved with readlink and `cd -P` rather than realpath, which
# macOS 12 and older do not ship.
scanner_physical() {
  local target="$1" link dir hops=0
  while [[ -L "$target" ]]; do
    (( ++hops > 40 )) && return 1
    link="$(readlink -- "$target")" && [[ -n "$link" ]] || return 1
    if [[ "$link" == /* ]]; then target="$link"; else target="${target%/*}/$link"; fi
  done
  dir="${target%/*}"
  dir="$(builtin cd -P -- "${dir:-/}" 2>/dev/null && builtin pwd -P)" || return 1
  builtin printf '%s/%s\n' "${dir%/}" "${target##*/}"
}
scanner_version_ok() {
  "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 2)' >/dev/null 2>&1 </dev/null
}
scanner_node=
scanner_old=
scanner_paths='/opt/homebrew/bin/node, /usr/local/bin/node, /usr/bin/node or /bin/node'
if [[ -n "${E2E_SKILLS_NODE_BIN:-}" ]]; then
  scanner_override="$E2E_SKILLS_NODE_BIN"
  scanner_resolved=
  if [[ "$scanner_override" == /* ]]; then
    scanner_resolved="$(scanner_physical "$scanner_override")" || scanner_resolved=
  fi
  if [[ -n "$scanner_resolved" && "$scanner_resolved" == /* && -f "$scanner_resolved" && -x "$scanner_resolved" ]] &&
      [[ -z "$(find "$scanner_resolved" -prune \( -perm -020 -o -perm -002 \) -print 2>/dev/null)" ]] &&
      scanner_version_ok "$scanner_resolved"; then
    scanner_node="$scanner_resolved"
  else
    # shellcheck disable=SC2016 # backticks name a command for the user
    builtin printf 'INCOMPLETE: E2E_SKILLS_NODE_BIN=%s was not used. It must be the absolute path of a Node.js 22 or newer executable that group and other users cannot write; the standard paths are not tried while it is set. Run `e2e-skills doctor` for the exact line to set. Nothing was installed.\n' "$scanner_override" >&2
    exit 2
  fi
else
  for scanner_candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node /bin/node; do
    if [[ -f "$scanner_candidate" && -x "$scanner_candidate" ]]; then
      if scanner_version_ok "$scanner_candidate"; then
        scanner_node="$scanner_candidate"
        break
      fi
      [[ -n "$scanner_old" ]] || scanner_old="$scanner_candidate"
    fi
  done
fi
if [[ -z "$scanner_node" ]]; then
  if [[ -n "$scanner_old" ]]; then
    scanner_paths="$scanner_paths (the node at $scanner_old is older than 22 or does not run; distribution packages such as Ubuntu's nodejs are often older)"
  fi
  # shellcheck disable=SC2016 # the $(...) is advice for the user's shell
  builtin printf 'INCOMPLETE: scanner requires Node.js 22 or newer at %s. It never uses node from PATH. If your Node.js 22+ comes from nvm, fnm, volta, mise or asdf, set E2E_SKILLS_NODE_BIN to its absolute path, for example: export E2E_SKILLS_NODE_BIN="$(node -p process.execPath)"; `e2e-skills doctor` finds such an install and prints the exact line. Nothing was installed.\n' "$scanner_paths" >&2
  exit 2
fi

# Node reads this launcher code on stdin; the caller's stdin stays readable as
# descriptor 3 for `--check-report -`.
E2E_SKILLS_REPORT_FD=3 "$scanner_node" --input-type=module - "${BASH_SOURCE[0]}" "$@" 3<&0 <<'SCANNER_NODE'
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

try {
  const launcher = fs.realpathSync(process.argv[2]);
  const root = path.join(path.dirname(launcher), 'scanner');
  const regular = file => {
    let current = root;
    if (!fs.lstatSync(current).isDirectory() || fs.lstatSync(current).isSymbolicLink()) throw Error('runtime directory');
    const pieces = file.split('/');
    if (!pieces.length || pieces.some(part => !part || part === '.' || part === '..') || file.includes('\\')) throw Error('runtime path');
    for (const [index, piece] of pieces.entries()) {
      current = path.join(current, piece);
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || (index === pieces.length - 1 ? !stat.isFile() : !stat.isDirectory())) throw Error('runtime file');
    }
    return fs.readFileSync(current);
  };
  const manifest = JSON.parse(regular('manifest.json').toString('utf8'));
  if (manifest.schema !== 'e2e-skills-scanner-runtime-v1' || manifest.entrypoint !== 'src/cli.mjs' ||
      !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files) ||
      !Object.hasOwn(manifest.files, manifest.entrypoint)) throw Error('runtime manifest');
  const actual = [];
  const inventory = (directory, prefix = '') => {
    for (const name of fs.readdirSync(directory)) {
      const relative = prefix + name, file = path.join(directory, name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw Error('runtime symbolic link');
      if (stat.isDirectory()) inventory(file, relative + '/');
      else if (stat.isFile()) {
        if (relative !== 'manifest.json') actual.push(relative);
      } else throw Error('runtime non-regular entry');
    }
  };
  inventory(root);
  if (JSON.stringify(actual.sort()) !== JSON.stringify(Object.keys(manifest.files).sort())) throw Error('runtime file inventory');
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (!expected || !Number.isSafeInteger(expected.bytes) || expected.bytes < 0 ||
        !/^[a-f0-9]{64}$/.test(expected.sha256)) throw Error('runtime manifest record');
    const bytes = regular(name);
    if (bytes.length !== expected.bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== expected.sha256) throw Error('runtime integrity');
  }
  const supplied = process.argv.slice(3);
  if (supplied.length === 1 && ['--help', '-h'].includes(supplied[0])) {
    process.argv = [process.execPath, path.join(root, manifest.entrypoint), '--scan', '--help'];
  } else if (supplied.includes('--check-report')) {
    // Report completeness check: its own arguments, no implied scan mode.
    process.argv = [process.execPath, path.join(root, manifest.entrypoint), ...supplied];
  } else {
    let hasRoot = false, hasFormat = false, hasReport = false;
    for (let index = 0; index < supplied.length; index++) {
      const arg = supplied[index];
      if (['--format', '--report-file', '--fail-on', '--trust-module', '--changed-lines', '--review-call'].includes(arg)) {
        if (arg === '--format') hasFormat = true;
        if (arg === '--report-file') hasReport = true;
        index++;
      } else if (!arg.startsWith('-')) hasRoot = true;
    }
    const args = ['--scan', ...supplied];
    if (!hasRoot) args.push('.');
    if (!hasFormat && !hasReport) args.push('--format', 'text');
    process.argv = [process.execPath, path.join(root, manifest.entrypoint), ...args];
  }
  await import(pathToFileURL(path.join(root, manifest.entrypoint)).href);
} catch {
  // Do not echo source-controlled parser messages or paths into this boundary.
  process.stderr.write('INCOMPLETE: scanner runtime is missing, damaged, or could not complete. Reinstall the skill and retry.\n');
  process.exitCode = 2;
}
SCANNER_NODE
scanner_status=$?
case "$scanner_status" in
  0|1|2) exit "$scanner_status" ;;
  *) builtin printf '%s\n' 'INCOMPLETE: scanner process failed.' >&2; exit 2 ;;
esac
