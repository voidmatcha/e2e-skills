#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Assertion-flip check (prototype, opt-in). For each scanner P0 candidate it inverts the
// flagged (or gated) Playwright assertion(s) in place, reruns only the test(s) that reach
// it, and restores the file byte-for-byte (verified by SHA-256).
//
//   node scripts/rotten-green/flip.mjs --scan scan.json --cwd <playwright project dir> \
//     [--steps steps.json] [--v8-coverage dir] [--config playwright.config.mjs] \
//     [--project name] [--grep-invert regex] [--typescript path] \
//     [--playwright node_modules/.bin/playwright] [--timeout 600] [--flip-timeout s] [--format json|text] [--output file] \
//     [--evidence-dir <new directory outside the project>]
// --evidence-dir retains raw reporter/V8 files, command receipts, stdout/stderr and the
// selected source bytes for inspection, including failed runs. It must not already exist.
// These files may contain test data; retention does not attest loaded dependencies.
//
// Tests are selected one by one (file:line); only tests that reach the candidate must be green,
// so unrelated failures in the same spec (for example host-specific screenshot tests) do not
// block the check. --grep-invert and --project are passed through to Playwright.
//
// --steps/--v8-coverage are the rotten-green evidence from an earlier green run. They choose
// the tests to rerun; current evidence must still establish reach. Without them the tool
// falls back to the spec file (or the specs that import the helper).
//
// Per candidate the unmodified selection runs first and must be green. Then:
//   flipped-still-passes        inverted assertion(s) never ran or their failure was swallowed,
//                               and the code was proven reached: not live, a confirmed false green
//                               for that run.
//   flipped-fails-as-expected   the run failed AT an inverted assertion: the assertion is live.
//   flip-error                  inconclusive: original not green, syntax/load error, failure
//                               elsewhere, both polarities passed (retry/timing/vacuous), or the
//                               flagged code was never proven reached.
//   not-reached                 the selected test did not run, or no test is proven to reach the code
//   flip-excluded               not flipped on purpose (snapshot matchers, toPass and its inner
//                               attempts, no assertion site, #8*/#3b).
// Only files the scanner reported as test code, inside --cwd and outside node_modules, are touched.
//
// Gate flip (#5a only): the assertion flip answers "is the gated assertion live on today's data?".
// A gate that happens to be true today makes it live, yet a feature break that turns the gate
// false still leaves the test green. A supported #5a candidate with current reach evidence also
// runs once with its condition forced to the branch that SKIPS the assertions (`false` in then /
// whenTrue / right of &&, `true` when they sit in else / whenFalse / right of ||):
//   gate-skippable   the reaching tests still pass with the check skipped (a latent false green)
//   gate-skipped     the reaching tests skip themselves under the forced gate (a silent pass)
//   gate-required    skipping the gate fails a reaching test (something unconditional depends on it)
//   gate-error       missing current reach evidence, timeout, load error or an unclean run
//   gate-unsupported conditions outside supported source-screened probe shapes, assertions on
//                    both branches, or another gate shape
//   not-applicable   not a #5a candidate
//
// Timeouts: --timeout (default 600 s) bounds the original runs. Flipped and gate runs get
// --flip-timeout, or by default max(120, 3 x the measured original run + 60) seconds. A timeout is
// always "flip-error: timeout" / "gate-error: timeout", never a pass or fail verdict.
//
// Playwright only. Cypress has its own entry point, cypress-flip.mjs, which shares this file's
// lock, journal, restore and gate-flip code.
//
// Known limits (documented, fail-closed or LOW):
//   - an accept-either-branch gate (assertions on both branches, e.g. `if (a) expect(x) else
//     expect(y)`) is gate-unsupported: no single forced value skips both, so it is conservative.
//   - gate probes require a narrow source origin; custom fixtures/helpers are unsupported.
//     External monkey patches and property getters are not proven free of effects.
//   - locks identify canonical paths, not hard-link aliases or files shared across hosts.
//     An interrupted lock mutation leaves a .guard directory and refuses further mutation;
//     inspect that directory and its owner before removing it manually. Do not mix tool versions.
//   - helper reach requires a current per-test step in the same enclosing function as well as
//     positive V8 coverage. Helpers without such a step remain inconclusive, including calls
//     seen only in globalSetup or module loading; V8 alone cannot identify the calling test.
//   - a reused pid makes a stale lock refuse recovery (fails closed).
//   - malformed recovery records and symbolic state/target/backup paths are refused with
//     backups kept. A deleted file becomes a conflict; a missing parent directory needs manual
//     recovery. These checks are not an isolation boundary against hostile concurrent path swaps.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// `ts` is a live binding: match.mjs loads the parser on first SourceIndex.
import { MODES, SourceIndex, ts, real, assertionSites, flaggedRegion, match, setTypeScriptPath, v8FunctionCount, enclosingFunction, sourceBindingIssue, testSourceBindingIssue, testCallbackCall } from './match.mjs';
import { gateProbes } from './gate-probes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPORTER = path.join(HERE, 'playwright-reporter.mjs');
const SCHEMA = 'e2e-skills-rotten-green-flip-v1';
const SNAPSHOT = new Set(['toMatchSnapshot', 'toHaveScreenshot', 'toMatchAriaSnapshot']);
const ABSENCE = new Set(['toBeHidden', 'toBeDetached', 'toBeDisabled', 'toBeFalsy', 'toBeNull', 'toBeUndefined']);

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// ------------------------------------------------------------- crash-safe state
// <project>/.e2e-rotten-green-flip/
//   lock                  exclusive per project (O_EXCL); a second run fails fast
//   journal.json          written BEFORE a spec is flipped: file, original/flipped SHA-256, backup, mode
//   original-<sha>.bin    the original bytes (fsync'd)
//   conflict-*.orig       original bytes kept when the file changed during the run
// Every write is temp + fsync + rename. After SIGKILL/OOM the journal survives and
// `flip.mjs --recover --cwd <project>` restores the spec; a normal run refuses to start until then.
export const STATE_DIR = '.e2e-rotten-green-flip';
export class FlipError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}
let state = null; // { dir, lock: { path, token } }
let active = null; // journal entry of the file that is flipped right now

// `expectHash` (optional): the target must still hash to this value immediately before the
// rename, or the write is abandoned (a concurrent edit is never overwritten).
function atomicWrite(target, bytes, mode = 0o644, expectHash = null) {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.rg-flip-${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.chmodSync(tmp, mode);
    if (expectHash !== null) {
      let current = null;
      try {
        const stat = fs.lstatSync(target);
        if (stat.isFile() && stat.nlink === 1 && real(path.dirname(target)) === path.dirname(target)) {
          current = sha256(fs.readFileSync(target));
        }
      } catch { /* missing or replaced */ }
      if (current !== expectHash) return false;
    }
    fs.renameSync(tmp, target);
    return true;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// C5: one lock per repository, not per --cwd: the git top level (a .git directory or file) above
// --cwd, else --cwd itself. Two runs with different --cwd inside one checkout share the lock.
export function stateRoot(cwd) {
  for (let dir = real(cwd); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return real(cwd);
  }
}

function statIfPresent(file) {
  try { return fs.lstatSync(file); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function stateDirectory(cwd) {
  const dir = path.join(stateRoot(cwd), STATE_DIR);
  const stat = statIfPresent(dir);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    throw new FlipError(`${dir} is not a regular state directory (symbolic links are refused)`, 3);
  }
  if (!stat) fs.mkdirSync(dir, { mode: 0o700 });
  return dir;
}

function validateStateDirectory(dir) {
  if (!statIfPresent(dir)?.isDirectory() || real(dir) !== dir) {
    throw new FlipError(`${dir} is not a canonical state directory; state kept`, 4);
  }
}

function validateTarget(file, dir) {
  const relative = typeof file === 'string' ? path.relative(path.dirname(dir), file) : '..';
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.resolve(file) !== file ||
      !relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
      relative.split(path.sep).some(part => [STATE_DIR, 'node_modules', '.git'].includes(part.toLowerCase()))) {
    throw new FlipError('recovery target must be a canonical file inside the project, outside state, node_modules and .git', 4);
  }
  const parent = path.dirname(file), stat = statIfPresent(file);
  if (!statIfPresent(parent)?.isDirectory() || real(parent) !== parent || (stat && !stat.isFile())) {
    throw new FlipError(`${file} has a missing or symbolic parent, or is not a regular file; backup and journal kept`, 4);
  }
  // Rename-based mutation/restoration would detach this path from its aliases, while tests
  // importing another hard link could still execute different bytes. Path locks cannot bind them.
  if (stat && stat.nlink !== 1) {
    throw new FlipError(`${file} has multiple hard links; target, backup and journal kept`, 4);
  }
}

function validateJournal(entry, dir) {
  validateStateDirectory(dir);
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
      typeof entry.originalSha256 !== 'string' || typeof entry.flippedSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(entry.originalSha256 ?? '') || !/^[a-f0-9]{64}$/.test(entry.flippedSha256 ?? '') ||
      !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777) {
    throw new FlipError('invalid recovery journal hashes or mode; backup and journal kept', 4);
  }
  validateTarget(entry.file, dir);
  const expected = path.join(dir, `original-${entry.originalSha256}.bin`);
  if (entry.backup !== expected || !statIfPresent(expected)?.isFile()) {
    throw new FlipError('invalid recovery backup path or type; backup and journal kept', 4);
  }
}

function readJournal(dir) {
  validateStateDirectory(dir);
  const file = path.join(dir, 'journal.json'), stat = statIfPresent(file);
  if (!stat) return null;
  if (!stat.isFile()) throw new FlipError('recovery journal is not a regular file; state kept', 4);
  const entry = readJson(file);
  validateJournal(entry, dir);
  return entry;
}

// All lock mutations share an atomic directory guard. In particular, a stale breaker must not
// rename a newly acquired LIVE lock out of the way even briefly: a third process could enter.
// A killed guard owner leaves the guard in place. We cannot safely infer permission to break
// another guard, so this rare interruption requires inspection instead of automatic recovery.
function withLockGuard(lock, run) {
  const guard = `${lock}.guard`;
  try { fs.mkdirSync(guard, { mode: 0o700 }); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new FlipError(`lock mutation is busy or interrupted at ${guard}; inspect its owner before removing the guard`, 3);
  }
  const owner = path.join(guard, 'owner.json');
  const token = crypto.randomUUID();
  // If publishing the owner fails, leave the guard: there is no complete ownership record.
  fs.writeFileSync(owner, JSON.stringify({ pid: process.pid, token }), { flag: 'wx', mode: 0o600 });
  try { return run(); } finally {
    if (readJson(owner)?.token === token) {
      fs.unlinkSync(owner);
      fs.rmdirSync(guard);
    }
  }
}

export function breakStaleLock(lock) {
  return withLockGuard(lock, () => {
    const holder = readJson(lock);
    if (!holder || pidAlive(holder.pid)) return false;
    fs.unlinkSync(lock);
    return true;
  });
}

// A canonical sibling path is shared across different state roots AND different TMPDIR values.
// Rewriting already requires write access to this directory. Hidden lock files are not specs.
function fileLockPath(file) {
  const target = real(file);
  return path.join(path.dirname(target), `.e2e-rotten-green-flip-${sha256(Buffer.from(target)).slice(0, 24)}.lock`);
}
function acquireFileLock(file) {
  const lock = fileLockPath(file);
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return createLock(lock); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const holder = readJson(lock);
      if (holder?.pid && !pidAlive(holder.pid) && breakStaleLock(lock)) continue;
      throw new FlipError(`${file} is being flipped by another run (pid ${holder?.pid ?? 'unknown'}, lock ${lock})`, 3);
    }
  }
  throw new FlipError(`could not take the file lock for ${file}`, 3);
}
function releaseFileLock(lock) {
  try {
    withLockGuard(lock.path, () => {
      const holder = readJson(lock.path);
      if (holder?.pid === process.pid && holder.token === lock.token) fs.unlinkSync(lock.path);
    });
  } catch { /* leave ownership intact when the guard is unavailable */ }
}

// C8: the lock appears atomically WITH its content: write a private temp file, then hard-link it
// to `lock` (EEXIST when held), so no reader ever sees an empty lock.
function createLock(lock) {
  return withLockGuard(lock, () => {
    const token = crypto.randomUUID();
    const tmp = `${lock}.${token}.tmp`;
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, token, started: new Date().toISOString() })); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.linkSync(tmp, lock);
    } finally { fs.rmSync(tmp, { force: true }); }
    if (readJson(lock)?.token !== token) {
      const error = new Error(`lock ${lock} is not ours after creation`);
      error.code = 'EEXIST';
      throw error;
    }
    return { path: lock, token };
  });
}

const pidAlive = pid => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true; // unknown owner is not dead
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
};

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function acquireLock(cwd) {
  const dir = stateDirectory(cwd);
  const lock = path.join(dir, 'lock');
  let owned;
  try {
    owned = createLock(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const holder = readJson(lock);
    const alive = holder?.pid && pidAlive(holder.pid);
    throw new FlipError(`another flip run holds ${lock} (pid ${holder?.pid ?? 'unknown'}${alive ? ', running' : ', not running: run flip.mjs --recover --cwd <project>'})`, 3);
  }
  state = { dir, lock: owned };
  if (statIfPresent(path.join(dir, 'journal.json'))) {
    releaseLock();
    throw new FlipError(`an interrupted flip left ${path.join(dir, 'journal.json')}; run flip.mjs --recover --cwd <project> first`, 3);
  }
}

export function releaseLock() {
  if (!state) return;
  releaseFileLock(state.lock);
  state = null;
}

// Restore only what this tool wrote: the current bytes must equal the flipped bytes. Anything
// else (a user or formatter edit during the run) is kept, and the original goes to conflict-*.
function safeRestore(entry, dir) {
  validateJournal(entry, dir);
  let current = null;
  try { current = fs.readFileSync(entry.file); } catch { /* deleted during the run */ }
  const currentHash = current ? sha256(current) : null;
  const original = fs.readFileSync(entry.backup);
  if (sha256(original) !== entry.originalSha256) throw new FlipError(`backup ${entry.backup} is corrupt; ${entry.file} was not touched`, 4);
  let status;
  if (currentHash === entry.flippedSha256 && atomicWrite(entry.file, original, entry.mode, entry.flippedSha256)) {
    if (sha256(fs.readFileSync(entry.file)) !== entry.originalSha256) throw new FlipError(`restore of ${entry.file} could not be verified`, 4);
    status = 'restored';
  } else if (currentHash === entry.originalSha256) {
    status = 'already-original';
  } else {
    const keep = path.join(dir, `conflict-${path.basename(entry.file)}-${entry.originalSha256.slice(0, 12)}.orig`);
    atomicWrite(keep, original, entry.mode);
    status = 'conflict';
    entry.conflictCopy = keep;
  }
  fs.rmSync(path.join(dir, 'journal.json'), { force: true });
  if (status !== 'conflict') fs.rmSync(entry.backup, { force: true });
  return status;
}

function restoreActive() {
  if (!active || !state) return null;
  const entry = active;
  active = null;
  return { status: safeRestore(entry, state.dir), entry };
}

// --recover: restore a spec left flipped by a killed run. Refuses while the lock holder lives.
export function recover(cwd, beforeRestore = null) {
  const dir = stateDirectory(cwd);
  const lock = path.join(dir, 'lock');
  let owned;
  try {
    owned = createLock(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const holder = readJson(lock);
    if (!holder?.pid || pidAlive(holder.pid) || !breakStaleLock(lock)) {
      throw new FlipError(`flip run pid ${holder?.pid ?? 'unknown'} holds ${lock}; not recovering`, 3);
    }
    owned = createLock(lock); // EEXIST here means a concurrent recover won the break: refuse
  }
  let fileLock = null;
  try {
    const journal = readJournal(dir);
    if (journal) fileLock = acquireFileLock(journal.file);
    if (beforeRestore) beforeRestore();
    const result = { journal: Boolean(journal), status: 'nothing-to-recover' };
    if (journal) {
      result.file = journal.file;
      result.status = safeRestore(journal, dir);
      if (journal.conflictCopy) result.conflictCopy = journal.conflictCopy;
    }
    return result;
  } finally {
    // N1: the lock is released even when restore throws.
    if (fileLock) releaseFileLock(fileLock);
    releaseFileLock(owned);
  }
}

process.on('exit', () => { try { restoreActive(); } catch { /* reported by caller */ } releaseLock(); });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    try { restoreActive(); } catch (error) { process.stderr.write(`flip.mjs: ${error.message}\n`); }
    releaseLock();
    process.exit(130);
  });
}

// ------------------------------------------------------------- inversion
function matcherAccess(source, offset) {
  let found = null;
  const visit = node => {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && node.name.getStart(source.ast) === offset) { found = node; return; }
    ts.forEachChild(node, visit);
  };
  visit(source.ast);
  return found;
}

// Is this node inside the callback of expect(fn).toPass(...)?
function insideToPass(node) {
  for (let current = node.parent; current; current = current.parent) {
    if ((ts.isArrowFunction(current) || ts.isFunctionExpression(current)) && ts.isCallExpression(current.parent) &&
        ts.isIdentifier(current.parent.expression) && current.parent.expression.text === 'expect') {
      let outer = current.parent;
      while (outer.parent && (ts.isPropertyAccessExpression(outer.parent) || ts.isCallExpression(outer.parent))) {
        outer = outer.parent;
        if (ts.isPropertyAccessExpression(outer) && outer.name.text === 'toPass') return true;
      }
    }
  }
  return false;
}

function isSoft(access) {
  for (let current = access.expression; current;) {
    if (ts.isCallExpression(current)) {
      const callee = current.expression;
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'expect') {
        return callee.name.text === 'soft' ? 'soft' : callee.name.text === 'poll' ? 'poll' : null;
      }
      current = callee;
    } else if (ts.isPropertyAccessExpression(current)) current = current.expression;
    else return null;
  }
  return null;
}

// Returns { edits, sites, exclusions } for the region; edits are {start, end, text}.
export function planFlip(source, sites) {
  const edits = [], flipped = [], excluded = [];
  for (const site of sites) {
    const access = matcherAccess(source, site.offset);
    const label = { line: site.line, column: site.column, matcher: site.matcher };
    if (!access) { excluded.push({ ...label, reason: 'matcher not found' }); continue; }
    if (SNAPSHOT.has(site.matcher)) { excluded.push({ ...label, reason: 'snapshot matcher: inversion is unsupported or writes baselines' }); continue; }
    if (site.matcher === 'toPass') { excluded.push({ ...label, reason: 'toPass is a retry wrapper: neither it nor its inner attempts are flipped' }); continue; }
    if (insideToPass(access)) { excluded.push({ ...label, reason: 'inside a toPass callback: a flipped attempt is retried, not failed' }); continue; }
    const receiver = access.expression;
    const negated = ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'not';
    const kind = isSoft(access);
    if (negated) {
      // x.not.toY -> x.toY : drop ".not"
      edits.push({ start: receiver.name.getStart(source.ast) - 1, end: receiver.name.getEnd(), text: '' });
    } else {
      edits.push({ start: site.offset, end: site.offset, text: 'not.' });
    }
    flipped.push({ ...label, offset: site.offset, from: negated ? `not.${site.matcher}` : site.matcher,
      to: negated ? site.matcher : `not.${site.matcher}`, kind,
      // A negative/absence original passes vacuously on a missing element: live, but weak.
      vacuityRisk: negated || ABSENCE.has(site.matcher) || (site.matcher === 'toHaveCount' && /\(\s*0\s*[,)]/.test(source.text.slice(access.getEnd(), access.getEnd() + 8))) });
  }
  return { edits, flipped, excluded };
}

export function applyEdits(text, edits) {
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

// Offset of an original position after edits (insertions at that offset shift it).
function shifted(offset, edits) {
  let delta = 0;
  for (const edit of edits) if (edit.start <= offset) delta += edit.text.length - (Math.min(edit.end, offset) - edit.start);
  return offset + delta;
}

// ------------------------------------------------------------- running
// Rewrite one test file for the duration of `run`, crash-safely: backup and journal first, then an
// atomic write; restore only if the file still holds our bytes (see safeRestore).
export function withRewrittenFile(file, newText, run, plannedHash = null) {
  if (!state) throw new FlipError('take the project lock before rewriting a file', 3);
  validateStateDirectory(state.dir);
  validateTarget(file, state.dir);
  const fileLock = acquireFileLock(file);
  try {
    return rewriteLocked(file, newText, run, plannedHash);
  } finally {
    releaseFileLock(fileLock);
  }
}

function rewriteLocked(file, newText, run, plannedHash) {
  const bytes = fs.readFileSync(file);
  const hash = sha256(bytes);
  if (plannedHash !== null && hash !== plannedHash) {
    throw new FlipError(`${file} changed after the flip was planned (during the original run); nothing was flipped`, 5);
  }
  const mode = fs.statSync(file).mode & 0o777;
  const newBytes = Buffer.from(newText, 'utf8');
  const backup = path.join(state.dir, `original-${hash}.bin`);
  atomicWrite(backup, bytes, 0o600);
  active = { file, originalSha256: hash, flippedSha256: sha256(newBytes), backup, mode, pid: process.pid };
  atomicWrite(path.join(state.dir, 'journal.json'), Buffer.from(JSON.stringify(active, null, 1)), 0o600);
  try {
    if (!atomicWrite(file, newBytes, mode, hash)) {
      throw new FlipError(`${file} changed just before the flip; nothing was flipped`, 5);
    }
    return run();
  } finally {
    const restored = restoreActive();
    if (restored?.status === 'conflict') {
      throw new FlipError(`${file} changed during the flip run; it was NOT overwritten. The original bytes are in ${restored.entry.conflictCopy}`, 4);
    }
    if (sha256(fs.readFileSync(file)) !== hash) throw new FlipError(`${file} could not be restored`, 4);
  }
}

// The gate edit for a #5a region: force the guarding condition to its skip branch.
// Calls a gate condition may contain: read-only probes and locator builders. Anything else (a
// click, a navigation, an assignment) is a side effect that `if (false)` would silently drop.
// `extraReadOnly` maps further read-only call names to the largest argument count that is still a
// read, or to { max, receiver(origin), arguments(args) } to restrict the receiver and overload
// (jQuery's `text()` reads, `text(value)` writes; an object argument is always a write);
// cypress-flip.mjs passes Cypress/jQuery probes with source-proven receiver origins.
export function conditionSideEffect(source, condition, extraReadOnly = null) {
  const probes = gateProbes(source);
  // Built per call: `ts` is loaded lazily, after module evaluation.
  const MUTATING_TOKENS = new Set([ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken,
    ts.SyntaxKind.AsteriskEqualsToken, ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.PercentEqualsToken,
    ts.SyntaxKind.AsteriskAsteriskEqualsToken, ts.SyntaxKind.LessThanLessThanEqualsToken, ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken, ts.SyntaxKind.AmpersandEqualsToken, ts.SyntaxKind.BarEqualsToken,
    ts.SyntaxKind.CaretEqualsToken]);
  let found = null;
  // Job8 L1: `waitFor()` never resolves false (a break rejects it), so it is a read only behind a
  // literal falsy `.catch(() => false)`, which gives the condition a reachable false value.
  let underFalsyCatch = 0;
  const visit = node => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : null;
      const handler = node.arguments[0];
      const owner = ts.isPropertyAccessExpression(callee) ? probes.kind(callee.expression) : null;
      const literalFallback = name === 'catch' && node.arguments.length === 1 && handler && ts.isArrowFunction(handler) &&
        owner === 'promise' && !ts.isBlock(handler.body) && (ts.isLiteralExpression(handler.body) ||
          ['false', 'true', 'null', 'undefined'].includes(handler.body.getText(source.ast)));
      if (literalFallback) {
        const falsy = ['false', 'null', 'undefined', '0', "''", '""'].includes(handler.body.getText(source.ast));
        if (falsy) underFalsyCatch++;
        ts.forEachChild(callee, visit); // `.catch(() => false)` on a probe: check the probe only
        if (falsy) underFalsyCatch--;
        for (const parameter of handler.parameters) visit(parameter);
        return;
      }
      // `.then(v => v > 0)` / `.then(() => true)`: a pure expression-bodied mapper is not an effect.
      const pureMapper = name === 'then' && owner === 'promise' && node.arguments.length === 1 && ts.isArrowFunction(handler) && !ts.isBlock(handler.body);
      if (pureMapper) {
        ts.forEachChild(callee, visit);
        for (const parameter of handler.parameters) visit(parameter); // Job8 L2: defaults can act
        visit(handler.body);
        return;
      }
      if (name === 'waitFor' && owner === 'locator' && underFalsyCatch > 0) {
        ts.forEachChild(callee, visit);
        for (const argument of node.arguments) visit(argument);
        return;
      }
      // A query callback's jQuery subject is distinct from a queued Cypress chain.
      const entry = name ? extraReadOnly?.get(name) : undefined;
      const limit = typeof entry === 'number' ? { max: entry } : entry;
      const extra = Boolean(limit) && node.arguments.length <= limit.max &&
        !node.arguments.some(argument => ts.isObjectLiteralExpression(argument)) &&
        (!limit.arguments || limit.arguments(node.arguments)) &&
        (!limit.receiver || limit.receiver(owner));
      const playwright = ['page', 'locator'].includes(owner) && probes.kind(node) && name !== 'waitFor';
      if (!name || !(playwright || probes.builtin(node) || extra)) {
        found = `calls ${name ?? 'a function'}()`;
        return;
      }
    }
    if (ts.isNewExpression(node) || ts.isDeleteExpression(node)) { found = 'constructs or deletes'; return; }
    if (ts.isTaggedTemplateExpression(node)) { found = 'calls a tagged template'; return; }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) { found = 'increments'; return; }
    if (ts.isBinaryExpression(node) && MUTATING_TOKENS.has(node.operatorToken.kind)) { found = 'assigns'; return; }
    ts.forEachChild(node, visit);
  };
  visit(condition);
  return found;
}

// C1: force the condition to the value that SKIPS the gated assertions. Assertions in the taken
// branch (then / whenTrue / right of &&) skip under `false`; assertions in the else branch
// (else / whenFalse / right of ||) skip under `true`. Assertions on both sides cannot all be
// skipped by one value, and early-return gates (`if (!v) return;`) hold no assertion site in the
// region (they are flip-excluded before this point), so both are gate-unsupported.
export function planGateFlip(source, region, sites = null, extraReadOnly = null) {
  const node = region.node;
  const inside = (branch, site) => branch && site.offset >= branch.getStart(source.ast) && site.offset < branch.getEnd();
  let condition = null, whenTrueBranch = null, whenFalseBranch = null;
  if (ts.isIfStatement(node)) [condition, whenTrueBranch, whenFalseBranch] = [node.expression, node.thenStatement, node.elseStatement ?? null];
  else if (ts.isConditionalExpression(node)) [condition, whenTrueBranch, whenFalseBranch] = [node.condition, node.whenTrue, node.whenFalse];
  else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) [condition, whenTrueBranch] = [node.left, node.right];
  else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) [condition, whenFalseBranch] = [node.left, node.right];
  if (!condition) return { unsupported: 'gate shape is not an if, ternary, && or ||' };
  const start = condition.getStart(source.ast), end = condition.getEnd();
  const text = source.text.slice(start, end);
  const list = sites ?? [];
  if (!list.length) return { unsupported: 'no assertion site in the gate (early-return gates are not supported)', condition: text };
  const inTrue = list.filter(site => inside(whenTrueBranch, site)), inFalse = list.filter(site => inside(whenFalseBranch, site));
  if (inTrue.length && inFalse.length) return { unsupported: 'assertions on both branches: no single value skips them all', condition: text };
  if (list.length && !inTrue.length && !inFalse.length) return { unsupported: 'the assertions are not inside a branch of the gate', condition: text };
  const effect = conditionSideEffect(source, condition, extraReadOnly);
  if (effect) return { unsupported: `condition is not proven safe to skip (${effect})`, condition: text };
  const value = inFalse.length ? 'true' : 'false';
  return { start, end, text: value, condition: text, forced: value };
}

function runSelection({ cwd, playwright, config, selection, timeout, env, grepInvert = null, project = null, noDeps = false, sourceFile = null, evidenceDir = null, phase = 'original' }) {
  const sourceBytes = sourceFile ? fs.readFileSync(sourceFile) : null;
  const expectedHash = sourceBytes ? sha256(sourceBytes) : null;
  const dir = fs.mkdtempSync(path.join(evidenceDir ?? os.tmpdir(), 'rg-flip-'));
  const out = path.join(dir, 'steps.json');
  const args = ['test', ...selection, '--workers=1', '--retries=0', '--update-snapshots=none',
    `--reporter=${REPORTER}`, ...(config ? ['--config', config] : []),
    ...(grepInvert ? ['--grep-invert', grepInvert] : []), ...(project ? ['--project', project] : []), ...(noDeps ? ['--no-deps'] : [])];
  const started = Date.now();
  const receipt = { phase, cwd, command: [playwright, ...args], sourceFile, sourceSha256: expectedHash,
    v8Directory: env.NODE_V8_COVERAGE ?? null, startedAt: new Date(started).toISOString(), completed: false };
  if (evidenceDir) {
    if (sourceBytes) fs.writeFileSync(path.join(dir, 'source.bin'), sourceBytes);
    fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify(receipt, null, 1) + '\n');
  }
  const run = spawnSync(playwright, args, { cwd, timeout: timeout * 1000, encoding: 'utf8',
    env: { ...env, E2E_ROTTEN_GREEN_OUTPUT: out, E2E_ROTTEN_GREEN_SOURCE_FILE: sourceFile ?? '', E2E_ROTTEN_GREEN_SOURCE_ROOT: cwd } });
  const seconds = (Date.now() - started) / 1000;
  let steps = null;
  try { steps = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* load error or timeout */ }
  let exitedBeforeReporter = null;
  if (!steps) {
    try {
      const lines = fs.readFileSync(`${out}.partial.jsonl`, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      if (lines[0]?.begin) exitedBeforeReporter = { recordedTests: lines.filter(line => line.test).length };
    } catch { /* the reporter never started */ }
  }
  if (evidenceDir) {
    fs.writeFileSync(path.join(dir, 'stdout.txt'), run.stdout ?? '');
    fs.writeFileSync(path.join(dir, 'stderr.txt'), run.stderr ?? '');
    const hashes = Object.fromEntries(fs.readdirSync(dir).filter(name => name !== 'receipt.json')
      .map(name => [name, sha256(fs.readFileSync(path.join(dir, name)))]));
    const v8Hashes = receipt.v8Directory?.startsWith(evidenceDir + path.sep)
      ? Object.fromEntries(fs.readdirSync(receipt.v8Directory).filter(name => fs.lstatSync(path.join(receipt.v8Directory, name)).isFile())
        .map(name => [name, sha256(fs.readFileSync(path.join(receipt.v8Directory, name)))])) : null;
    fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify({ ...receipt, completed: true,
      exit: run.status, signal: run.signal, error: run.error?.code ?? null, seconds, hashes, v8Hashes }, null, 1) + '\n');
  } else fs.rmSync(dir, { recursive: true, force: true });
  const tests = (steps?.tests ?? []).map(t => ({ ...t, file: real(t.file), steps: t.steps.map(s => ({ ...s, file: real(s.file) })) }));
  const bindingIssues = sourceFile ? tests.map(test => testSourceBindingIssue(test, sourceFile, expectedHash)).filter(Boolean) : [];
  const green = bindingIssues.length === 0 && tests.length > 0 && tests.every(t => t.status === 'passed' && t.expectedStatus === 'passed');
  const timedOut = run.error?.code === 'ETIMEDOUT';
  // A run is clean when its exit status is explained by its own test results: a non-zero exit, a
  // failed/interrupted run status or global (setup/teardown/worker) errors with no failing test
  // mean the evidence of this run cannot be trusted.
  const testFailed = tests.some(t => !['passed', 'skipped'].includes(t.status));
  const clean = bindingIssues.length === 0 && !timedOut && steps !== null && (steps.globalErrors ?? 0) === 0 && steps.runStatus !== 'interrupted' &&
    steps.runStatus !== 'timedout' && ((run.status === 0 && steps.runStatus === 'passed') || testFailed);
  return { exit: run.status, timedOut, seconds, tests, green, clean, bindingIssue: bindingIssues[0] ?? null, exitedBeforeReporter, runStatus: steps?.runStatus ?? null,
    globalErrors: steps?.globalErrors ?? null, stderr: (run.stderr || run.stdout || '').trim().split('\n').slice(-3).join('\n') };
}

const earlyExit = (run, label) => `the ${label} run exited before the reporter finished (globalTeardown process.exit?): ` +
  `${run.exitedBeforeReporter.recordedTests} test result(s) recorded; inconclusive`;

// Playwright treats a CLI file filter as a regular expression (`file:line` with the line split
// off first). Escape the path so `[id].spec.ts` or `(group)/` match literally, and anchor it at a
// path separator so `a.spec.ts` does not also select `xa.spec.ts`.
export function fileSelector(cwd, file, line = null) {
  const escaped = path.relative(cwd, file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `[\\\\/]${escaped}${line ? `:${line}` : ''}`;
}

// Innermost-outward: the test(...) / it(...) call whose callback contains the node.
function enclosingTestCall(node) {
  for (let current = node.parent; current; current = current.parent) {
    if ((ts.isArrowFunction(current) || ts.isFunctionExpression(current)) && current.parent && ts.isCallExpression(current.parent)) {
      const callee = current.parent.expression;
      const root = ts.isIdentifier(callee) ? callee.text
        : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : '';
      if (root === 'test' || root === 'it') return current.parent;
    }
  }
  return null;
}

// Static title path of a test(...) call: enclosing describe titles plus the test title, or null
// when any title is not a plain string (then only the line can be used).
function literalTitle(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
}
export function staticTitlePath(testCall) {
  const titles = [literalTitle(testCall.arguments[0])];
  for (let current = testCall.parent; current; current = current.parent) {
    if (ts.isCallExpression(current)) {
      const callee = current.expression;
      const describe = ts.isPropertyAccessExpression(callee) &&
        (callee.name.text === 'describe' || (ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === 'describe'));
      if (describe || (ts.isIdentifier(callee) && callee.text === 'describe')) titles.unshift(literalTitle(current.arguments[0]));
    }
  }
  return titles.every(title => title !== null) ? titles.filter(title => title !== '') : null;
}

// Map statically chosen tests to the locations Playwright itself reports. Wrappers, decorators or
// transforms can make Playwright report a test at another line than its source (better-chatbot:
// 189 -> 184), so a source-line selection would load no test. One `--list --reporter=json` per
// file gives the reported location of every test, matched by title path, else by nearest line.
const listCache = new Map();
function listReportedTests({ cwd, playwright, config, env, project, timeout }, file) {
  const cacheKey = `${file}|${project ?? ''}`;
  if (listCache.has(cacheKey)) return listCache.get(cacheKey);
  const args = ['test', '--list', '--reporter=json', fileSelector(cwd, file), ...(config ? ['--config', config] : []),
    ...(project ? ['--project', project] : [])];
  const run = spawnSync(playwright, args, { cwd, timeout: timeout * 1000, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  const listed = [];
  try {
    const report = JSON.parse(run.stdout);
    const root = report.config?.rootDir ?? cwd;
    const walk = (suite, titles) => {
      for (const spec of suite.specs ?? []) {
        listed.push({ file: real(path.resolve(root, spec.file)), line: spec.line, titlePath: [...titles, spec.title] });
      }
      for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
    };
    // Top-level suites are files: their titles are not part of the test's title path.
    for (const fileSuite of report.suites ?? []) walk(fileSuite, []);
  } catch { /* not a Playwright JSON listing: keep the static locations */ }
  listCache.set(cacheKey, listed);
  return listed;
}
// Remap only by TITLE: a literal title path identifies the test whatever line Playwright reports.
// A dynamic title (titlePath null) is never remapped to a nearby line: that could be another test
// (job11 M1). It keeps its source line, and a mismatch then ends not-reached (fails closed).
export function resolveReportedTarget(target, listed) {
  const inFile = listed.filter(entry => entry.file === target.file);
  if (!inFile.length || target.line === null || !target.titlePath) return target;
  const byTitle = inFile.filter(entry => entry.titlePath.join('\u0000') === target.titlePath.join('\u0000'));
  const nearest = byTitle.sort((a, b) => Math.abs(a.line - target.line) - Math.abs(b.line - target.line))[0];
  if (!nearest) return target;
  return { ...target, line: nearest.line, ...(nearest.line !== target.line ? { sourceLine: target.line } : {}) };
}

export function matchesTarget(target, test) {
  const reported = test.title.split(' > ');
  const fileIndex = reported.findIndex(part => part === path.basename(target.file) || part.endsWith(`/${path.basename(target.file)}`));
  const titlePath = fileIndex < 0 ? test.title : reported.slice(fileIndex + 1).join(' > ');
  return target.file === test.file && (target.line === null || target.line === test.line) &&
    (!target.title || test.title === target.title) &&
    (!target.titlePath || titlePath === target.titlePath.join(' > '));
}

// ------------------------------------------------------------- static reach for helpers
// Which tests can reach a helper, page object or fixture file? Relative imports are resolved
// (extensionless, .js->.ts, index files, re-exports) into a module graph; a spec reaches the
// helper when the helper is in its import closure. Within such a spec, a test is a candidate when
// its callback mentions a name bound by an import that leads to the helper, when the test
// function itself (`test` from a fixtures file) is such a name, or when a hook does. Candidates are
// only candidates: flip.mjs proves per test, with V8 coverage, that the helper's function ran.
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
function resolveImport(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base, ...SOURCE_EXTENSIONS.map(ext => base + ext),
    ...['.ts', '.tsx', '.mts', '.cts'].map(ext => base.replace(/\.[cm]?jsx?$/, '') + ext),
    ...SOURCE_EXTENSIONS.map(ext => path.join(base, `index${ext}`))];
  const hit = candidates.find(isFile);
  return hit ? real(hit) : null;
}
const importCache = new Map();
function importsOf(file) {
  if (importCache.has(file)) return importCache.get(file);
  const edges = [];
  importCache.set(file, edges);
  let source;
  try { source = new SourceIndex(file); } catch { return edges; }
  for (const statement of source.ast.statements) {
    const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : null;
    const module = specifier && resolveImport(file, specifier);
    if (!module) continue;
    const names = [];
    const clause = ts.isImportDeclaration(statement) ? statement.importClause : null;
    if (clause?.name) names.push(clause.name.text);
    if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) names.push(clause.namedBindings.name.text);
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) for (const element of clause.namedBindings.elements) names.push(element.name.text);
    edges.push({ module, names });
  }
  return edges;
}
function closureHas(module, helper, seen = new Set()) {
  if (module === helper) return true;
  if (seen.has(module)) return false;
  seen.add(module);
  return importsOf(module).some(edge => closureHas(edge.module, helper, seen));
}
export function staticReach(helper, specs) {
  helper = real(helper);
  const targets = [];
  for (const spec of specs) {
    if (spec === helper) continue;
    const names = new Set(importsOf(spec).filter(edge => closureHas(edge.module, helper)).flatMap(edge => edge.names));
    if (!names.size) continue;
    const source = new SourceIndex(spec);
    const mentions = node => (ts.isIdentifier(node) && names.has(node.text)) || Boolean(ts.forEachChild(node, mentions));
    const tests = [], hooks = [];
    const visit = node => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const root = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression : null;
        const member = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
        const fn = node.arguments.find(arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
        if (root && ['test', 'it'].includes(root.text) && fn) {
          if (['beforeEach', 'beforeAll', 'afterEach', 'afterAll'].includes(member)) hooks.push({ fn, root });
          else if (member !== 'describe' && member !== 'step') tests.push({ node, fn, root });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source.ast);
    const hookReaches = hooks.some(hook => names.has(hook.root.text) || mentions(hook.fn));
    for (const test of tests) {
      if (hookReaches || names.has(test.root.text) || mentions(test.fn)) {
        targets.push({ file: spec, line: source.position(test.node.getStart(source.ast)).line, titlePath: staticTitlePath(test.node), static: true });
      }
    }
  }
  return targets;
}

// Individual tests where possible (file:line), so unrelated tests in the same spec, such as
// screenshot tests failing on this host, are never run or required to be green.
function selectionFor(candidate, file, scanFiles, cwd, source, region) {
  const targets = (() => {
    const reaching = candidate.reachingTests ?? [];
    if (reaching.length) {
      return { targets: reaching.map(t => ({ file: real(t.file), line: t.line, title: t.title })), source: 'rotten-green reachingTests' };
    }
    const testCall = enclosingTestCall(region.node);
    if (testCall) {
      return { targets: [{ file, line: source.position(testCall.getStart(source.ast)).line, titlePath: staticTitlePath(testCall), static: true }],
        source: 'enclosing test' };
    }
    if (/\.(spec|test)\.[cm]?[jt]sx?$/.test(file)) return { targets: [{ file, line: null }], source: 'spec file' };
    return { targets: staticReach(file, scanFiles.filter(f => /\.(spec|test)\.[cm]?[jt]sx?$/.test(f))), source: 'static import graph' };
  })();
  const seen = new Set();
  const identity = t => `${t.file}:${t.line}:${t.title ?? (t.titlePath ?? []).join(' > ')}`;
  targets.targets = targets.targets.filter(t => !seen.has(identity(t)) && seen.add(identity(t)));
  return { ...targets, selection: targets.targets.map(t => fileSelector(cwd, t.file, t.line)) };
}

// Per-test verdict. The flipped run's own failure location is authoritative: a test that failed
// at an inverted site is live whatever earlier evidence said; anything the flipped run cannot
// explain (failure elsewhere, unclean exit, teardown/global error) is an error, never "not live".
export function judgeTest({ flippedStatus, failedAtSite, passedAtSite, swallowedAtSite, readSwallowed, reached, intended, runClean,
  expectedStatus = 'passed' }) {
  if (!intended) return ['not-reached', 'this test was not one of the selected tests'];
  if (expectedStatus !== 'passed') return ['error', `the test expects status "${expectedStatus}" (test.fail/fixme): inconclusive`];
  if (flippedStatus !== 'passed') {
    return failedAtSite ? ['live', 'the inverted assertion failed the test'] : ['error', `the flipped test ${flippedStatus} elsewhere`];
  }
  if (!runClean) return ['error', 'the flipped run exited non-zero or reported a global/teardown error while its tests passed'];
  if (swallowedAtSite) return ['not-live', 'an assertion failure at the site was swallowed and the test passed'];
  if (readSwallowed) return ['not-live', 'the read failed and was swallowed; the assertion only checked the fallback'];
  if (passedAtSite) return ['error', 'both polarities passed at the same site (retry/timing or vacuous)'];
  if (reached) return ['not-live', 'the inverted assertion never ran in a test that reached the code'];
  return ['not-reached', 'no evidence that this test reached the flagged code'];
}

// ------------------------------------------------------------- main check
export function flip(options) {
  const cwd = real(options.cwd);
  let evidenceDir = null;
  if (options.evidenceDir) {
    const requested = path.resolve(options.evidenceDir);
    evidenceDir = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
    if (evidenceDir === cwd || evidenceDir.startsWith(cwd + path.sep)) throw new FlipError('evidence directory must be outside the test project', 2);
    fs.mkdirSync(evidenceDir, { mode: 0o700 }); // exclusive: never reuse or overwrite an earlier attempt
  }
  acquireLock(cwd);
  try {
    return flipLocked({ ...options, cwd, evidenceDir });
  } finally {
    try { restoreActive(); } finally { releaseLock(); }
  }
}

function flipLocked({ scan, steps = null, v8Directory = null, cwd, playwright, config = null, timeout = 600, flipTimeout = null,
  env = process.env, grepInvert = null, project = null, evidenceDir = null }) {
  const evidence = steps ? match({ scan, steps, v8Directory }) : null;
  const findings = (scan.findings ?? []).filter(f => f.severity === 'P0' && Object.hasOwn(MODES, f.patternId));
  const scanFiles = [...new Set((scan.findings ?? []).map(f => real(f.file)))];
  // Spec files found under cwd, for the helper fallback.
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : /\.(spec|test)\.[cm]?[jt]sx?$/.test(entry.name) ? [real(full)] : [];
  });
  const specs = [...new Set([...scanFiles, ...walk(cwd)])];
  const cache = new Map();
  let runs = 0, seconds = 0;
  const rows = findings.map((finding, index) => {
    const file = real(finding.file);
    const rg = evidence?.candidates[index] ?? null;
    const base = { patternId: finding.patternId, file: finding.file, line: finding.line, column: finding.column,
      rottenGreen: rg ? rg.classification : null, executionIsEvidence: MODES[finding.patternId] !== 'vacuous' };
    const done = (flipClass, reason, extra = {}) => ({ ...base, flip: flipClass, reason, ...extra });
    if (MODES[finding.patternId] === 'not-applicable') return done('flip-excluded', 'pattern has no Playwright assertion to invert');
    if (!file.startsWith(cwd + path.sep) || file.split(path.sep).includes('node_modules')) {
      return done('flip-excluded', 'file is outside the test project; product code is never modified');
    }
    const source = new SourceIndex(file);
    const bindingIssue = sourceBindingIssue(source, scan, finding);
    if (bindingIssue) return done('flip-error', `${bindingIssue} (nothing was flipped)`);
    const plannedHash = sha256(source.bytes); // exactly the bytes that were parsed and planned on
    const region = flaggedRegion(source, finding, MODES[finding.patternId]);
    const enclosingFn = enclosingFunction(region.node);
    const fnRange = enclosingFn ? { start: enclosingFn.getStart(source.ast), end: enclosingFn.getEnd() } : { start: 0, end: source.text.length };
    const stepInFunction = step => {
      if (!enclosingFn || step.file !== file) return false;
      const offset = source.offset(step.line, step.column);
      if (offset < fnRange.start || offset >= fnRange.end) return false;
      const located = source.smallestContaining(offset, offset + 1);
      // A nested closure can run after its outer helper has returned. Its step is not evidence
      // that this test entered the helper itself, even though the source ranges overlap.
      return Boolean(located) && enclosingFunction(located) === enclosingFn;
    };
    const plan = planFlip(source, assertionSites(source, region));
    if (!plan.flipped.length) {
      return done('flip-excluded', plan.excluded.length ? plan.excluded.map(e => e.reason).join('; ') : 'no assertion site in the flagged region',
        { excludedSites: plan.excluded });
    }
    const key = `${file}:${(region.ranges ?? [region]).map(r => `${r.start}-${r.end}`).join(',')}`;
    if (cache.has(key)) return { ...cache.get(key), ...base, duplicateOf: cache.get(key).line };
    let { selection, targets, source: selectionSource } = selectionFor(rg ?? {}, file, specs, cwd, source, region);
    if (!selection.length) return done('not-reached', 'no test is known to reach the flagged code');
    if (targets.some(t => t.static)) {
      const listOptions = { cwd, playwright, config, env, project, timeout };
      targets = targets.map(t => (t.static ? resolveReportedTarget(t, listReportedTests(listOptions, t.file)) : t));
      selection = [...new Set(targets.map(t => fileSelector(cwd, t.file, t.line)))];
    }
    // A target matches a test by file and reported line, and by title path when it has one (a
    // wrapper can report several tests at the same line).
    const intended = test => targets.some(t => matchesTarget(t, test));
    const common = { cwd, playwright, config, selection, timeout, env, grepInvert, project, sourceFile: file, evidenceDir };
    let original;
    const reachKey = t => `${t.project ?? ''}|${real(t.file)}:${t.line}`;
    const v8Reached = new Set();
    const candidateTests = targets.length;
    if (selectionSource === 'static import graph') {
      // Prove reach per test: run each candidate alone with V8 coverage and keep the tests in
      // which the helper's enclosing function actually ran. These runs are also the originals.
      const singles = [];
      const unproven = [];
      // V8 counts are per run, so a run may hold only ONE test result to attribute reach. A test
      // that runs in several projects is re-run once per project.
      const prove = (target, projectName) => {
        const proveOnce = noDeps => {
          const dir = fs.mkdtempSync(path.join(evidenceDir ?? os.tmpdir(), 'rg-flip-v8-'));
          try {
            const run = runSelection({ ...common, project: projectName ?? project, selection: [fileSelector(cwd, target.file, target.line)],
              env: { ...env, NODE_V8_COVERAGE: dir }, noDeps });
            runs++; seconds += run.seconds;
            const own = run.tests.filter(test => matchesTarget(target, test));
            const others = run.tests.filter(test => !own.includes(test));
            return { run, own, others, count: v8FunctionCount(dir, file, region.start) };
          } finally {
            if (!evidenceDir) fs.rmSync(dir, { recursive: true, force: true });
          }
        };
        // N6: V8 counts the whole run. If anything else ran (setup-project dependencies), attribute
        // reach from a second, attribution-only run with --no-deps; the first run stays the
        // original for the green check.
        const first = proveOnce(false);
        const attribution = first.others.length ? proveOnce(true) : first;
        const located = attribution.own.length === 1 && attribution.own[0].steps.some(stepInFunction);
        const ambiguous = !attribution.run.clean || attribution.run.exit !== 0 || attribution.run.timedOut ||
          attribution.count === null || attribution.others.length > 0 ||
          (attribution.count !== 0 && !located) || (attribution.count === 0 && located);
        const entered = !ambiguous && attribution.count > 0 && located;
        return { single: first.run, own: first.own, ambiguous, entered,
          count: attribution.count, located };
      };
      for (const target of targets) {
        const first = prove(target, null);
        if (first.own.length <= 1) {
          singles.push(first.single);
          if (first.ambiguous) unproven.push({ target, count: first.count, located: first.located });
          if (first.entered) for (const test of first.own) v8Reached.add(reachKey(test));
          continue;
        }
        for (const projectName of [...new Set(first.own.map(test => test.project))]) {
          const perProject = prove(target, projectName);
          singles.push(perProject.single);
          if (perProject.ambiguous) unproven.push({ target, project: projectName, count: perProject.count, located: perProject.located });
          if (perProject.entered && perProject.own.length === 1) v8Reached.add(reachKey(perProject.own[0]));
        }
      }
      if (singles.some(r => r.timedOut)) {
        const row = done('flip-error', `timeout: an original run exceeded ${timeout}s; raise --timeout`, { selectionSource, candidateTests });
        cache.set(key, row); return row;
      }
      original = { exit: singles.every(r => r.exit === 0) ? 0 : 1, timedOut: singles.some(r => r.timedOut),
        seconds: singles.reduce((a, r) => a + r.seconds, 0), tests: singles.flatMap(r => r.tests),
        clean: singles.every(r => r.clean), runStatus: singles.every(r => r.runStatus === 'passed') ? 'passed' : 'failed',
        globalErrors: singles.reduce((a, r) => a + (r.globalErrors ?? 0), 0), stderr: singles.map(r => r.stderr).filter(Boolean).join('\n'),
        exitedBeforeReporter: singles.find(r => r.exitedBeforeReporter)?.exitedBeforeReporter ?? null };
      // Check original subprocess integrity before zero coverage can remove every target.
      if (singles.some(run => !run.clean || run.exit !== 0)) {
        const row = done('flip-error', 'an original helper proving run failed or was unclean; reach is inconclusive',
          { selectionSource, candidateTests, originalRuns: singles.length });
        cache.set(key, row); return row;
      }
      if (unproven.length) {
        const row = done('flip-error', 'helper reach is unproven: lifecycle/run-level V8 coverage is not per-test attribution',
          { selectionSource, candidateTests, originalRuns: singles.length, unprovenReach: unproven });
        cache.set(key, row); return row;
      }
      targets = targets.filter(t => [...v8Reached].some(k => k.endsWith(`|${t.file}:${t.line}`)));
      if (!targets.length) {
        const row = done('not-reached', `none of the ${candidateTests} statically reaching test(s) entered the helper (V8)`,
          { selectionSource, candidateTests, originalRuns: singles.length });
        cache.set(key, row); return row;
      }
      selection = [...new Set(targets.map(t => fileSelector(cwd, t.file, t.line)))];
      common.selection = selection;
    } else {
      original = runSelection(common); runs++; seconds += original.seconds;
    }
    // Only tests that reach the candidate must be green. A test reaches it when rotten-green says
    // so, when it is the enclosing test, or when it has any step in the candidate's file.
    const reachingKeys = new Set((rg?.reachingTests ?? []).map(reachKey));
    const enclosing = enclosingTestCall(region.node);
    const enclosingTarget = selectionSource === 'enclosing test' ? targets[0] : null;
    const enclosingKey = enclosing ? `${file}:${enclosingTarget?.line ?? source.position(enclosing.getStart(source.ast)).line}` : null;
    // A literal full title path pins the reported test. A dynamic title always needs a fresh
    // step inside the callback, even when another test alone occupies its source line.
    const officialCall = testCallbackCall(source, enclosingFn);
    const officialLocation = officialCall ? source.position(officialCall.getStart(source.ast)) : null;
    const officialTitles = officialCall ? staticTitlePath(officialCall) : null;
    // A name such as test/it selects candidates but cannot prove that a wrapper invoked its callback.
    // Re-prove the official binding even when a cached matcher supplied the selection.
    const reportedOfficial = officialLocation && targets.find(target => target.file === file &&
      (target.sourceLine ?? target.line) === officialLocation.line);
    const callbackTarget = officialLocation ? { file, line: reportedOfficial?.line ?? officialLocation.line,
      titlePath: officialTitles } : null;
    const callbackReachedFor = test => Boolean(callbackTarget?.titlePath) &&
      test.column === officialLocation.column && matchesTarget(callbackTarget, test);
    const gateProofIds = new Set(original.tests.filter(test => intended(test) &&
      (callbackReachedFor(test) || test.steps.some(stepInFunction) || v8Reached.has(reachKey(test)))).map(test => test.id));
    const touches = test => reachingKeys.has(reachKey(test)) || `${test.file}:${test.line}` === enclosingKey ||
      v8Reached.has(reachKey(test)) || test.steps.some(s => s.file === file);
    let relevant = original.tests.filter(test => intended(test) && touches(test));
    if (!relevant.length) relevant = original.tests.filter(intended);
    const relevantIds = new Set(relevant.map(t => t.id));
    const ignored = original.tests.filter(t => !relevantIds.has(t.id) && t.status !== 'passed');
    const meta = { selection, selectionSource, ...(selectionSource === 'static import graph' ? { candidateTests, reachedTests: [...v8Reached] } : {}), ...(region.fallbackRead ? { fallbackRead: region.fallbackRead } : {}), flippedSites: plan.flipped.map(({ offset, ...rest }) => rest), excludedSites: plan.excluded,
      originalRun: { green: relevant.length > 0 && original.clean !== false && relevant.every(t => t.status === 'passed' && t.expectedStatus === 'passed'),
        clean: original.clean, runStatus: original.runStatus,
        seconds: original.seconds, relevantTests: relevant.map(t => t.title), ignoredUnrelatedFailures: ignored.map(t => `${t.title} (${t.status})`) } };
    if (original.timedOut) {
      const row = done('flip-error', `timeout: the original run exceeded ${timeout}s; raise --timeout`, meta);
      cache.set(key, row); return row;
    }
    // Flipped runs may legitimately be slower (an inverted web-first assertion waits out its
    // timeout), so their bound is derived from the measured original run.
    const derivedTimeout = flipTimeout ?? Math.max(120, Math.ceil(3 * original.seconds + 60));
    meta.flipTimeoutSeconds = derivedTimeout;
    if (original.bindingIssue) {
      const why = sha256(fs.readFileSync(file)) !== plannedHash
        ? 'the file changed during the original run; the planned flip no longer applies (nothing was flipped)' : original.bindingIssue;
      const row = done('flip-error', why, meta);
      cache.set(key, row); return row;
    }
    if (original.tests.length && !original.tests.some(intended)) {
      const row = done('not-reached', `the selected test(s) did not run (${selection.join(', ')})`, meta);
      cache.set(key, row); return row;
    }
    if (!original.tests.length && /No tests found/.test(original.stderr)) {
      const row = done('not-reached', `the selected test is not part of this Playwright config; pass --config for its project (${selection.join(', ')})`, meta);
      cache.set(key, row); return row;
    }
    if (!meta.originalRun.green) {
      const why = original.exitedBeforeReporter ? earlyExit(original, 'original')
        : !original.tests.length ? `original run loaded no test: ${original.stderr}`
        : !original.clean ? `original run is not clean (exit ${original.exit}, ${original.runStatus}, global errors ${original.globalErrors})`
        : 'original run of the reaching test(s) is not green';
      const row = done('flip-error', why, meta);
      cache.set(key, row); return row;
    }
    const bytes = fs.readFileSync(file);
    const hash = sha256(bytes);
    const text = bytes.toString('utf8');
    if (hash !== plannedHash) {
      // C6: the edits were planned on other bytes; flipping now would mutate a different site.
      const row = done('flip-error', 'the file changed during the original run; the planned flip no longer applies (nothing was flipped)', meta);
      cache.set(key, row); return row;
    }
    const flipped = withRewrittenFile(file, applyEdits(text, plan.edits), () => runSelection({ ...common, timeout: derivedTimeout, phase: 'assertion-flip' }), plannedHash);
    runs++; seconds += flipped.seconds;
    meta.flippedRun = { green: flipped.green, clean: flipped.clean, exit: flipped.exit, runStatus: flipped.runStatus,
      seconds: flipped.seconds, timedOut: flipped.timedOut };
    meta.restoredSha256 = hash;

    // Gate flip for #5a: run once more with the guarding condition forced to its skip branch.
    const gate = MODES[finding.patternId] === 'gated' ? planGateFlip(source, region, assertionSites(source, region)) : { notApplicable: 'not a #5a candidate' };
    if (gate.notApplicable) {
      meta.gateFlip = { verdict: 'not-applicable', reason: gate.notApplicable };
    } else if (gate.unsupported) {
      meta.gateFlip = { verdict: 'gate-unsupported', reason: gate.unsupported, ...(gate.condition ? { condition: gate.condition } : {}) };
    } else if (!gateProofIds.size) {
      meta.gateFlip = { verdict: 'gate-error', reason: 'no selected test has current evidence of reaching the gated function; the gate was not changed' };
    } else {
      const gated = withRewrittenFile(file, applyEdits(text, [gate]), () => runSelection({ ...common, timeout: derivedTimeout, phase: 'gate-flip' }), plannedHash);
      runs++; seconds += gated.seconds;
      const reachingGate = gated.tests.filter(test => intended(test) && gateProofIds.has(test.id));
      // A skipped test is not a failure (e.g. `else { test.skip() }`): it is reported as skipped.
      const failing = reachingGate.filter(t => !['passed', 'skipped'].includes(t.status));
      const skipped = reachingGate.filter(t => t.status === 'skipped');
      meta.gateFlip = { condition: gate.condition, forced: gate.forced, seconds: gated.seconds,
        ...(gated.timedOut ? { verdict: 'gate-error', reason: `timeout: the gate run exceeded ${derivedTimeout}s; raise --flip-timeout` }
          : gated.bindingIssue ? { verdict: 'gate-error', reason: gated.bindingIssue }
          : gated.exitedBeforeReporter ? { verdict: 'gate-error', reason: earlyExit(gated, 'gate') }
          : !reachingGate.length ? { verdict: 'gate-error', reason: `the gate run loaded none of the selected tests: ${gated.stderr}` }
          : [...gateProofIds].some(id => !reachingGate.some(test => test.id === id)) ? { verdict: 'gate-error', reason: 'the gate run omitted a test with proven original reach' }
          : failing.length ? { verdict: 'gate-required', reason: 'skipping the gate fails a reaching test',
            tests: failing.map(t => `${t.title} (${t.status})`) }
          : !gated.clean ? { verdict: 'gate-error', reason: 'the gate run exited non-zero or reported a global error while its tests passed' }
          : skipped.length === reachingGate.length ? { verdict: 'gate-skipped', reason: `with the gate forced ${gate.forced} the reaching test(s) skip themselves: a silent pass, not a failure`,
            tests: skipped.map(t => t.title) }
          : { verdict: 'gate-skippable', reason: `with \`${gate.condition}\` forced ${gate.forced} (the skip branch) the reaching test(s) still pass: a feature break that skips the gate stays green`,
            tests: reachingGate.map(t => t.title), ...(skipped.length ? { skippedTests: skipped.map(t => t.title) } : {}) }) };
    }
    if (flipped.timedOut) {
      const row = done('flip-error', `timeout: the flipped run exceeded ${derivedTimeout}s (max(120, 3 x original + 60)); raise --flip-timeout`, meta);
      cache.set(key, row); return row;
    }

    // Per-test verdicts. Sites are matched by exact offset: original offsets in the original
    // run, shifted offsets in the flipped text for the flipped run.
    const offsetsIn = body => {
      const starts = [0];
      for (let i = 0; i < body.length; i++) if (body.charCodeAt(i) === 10) starts.push(i + 1);
      return (line, column) => (starts[line - 1] ?? Infinity) + column - 1;
    };
    const originalOffset = offsetsIn(text), flippedOffset = offsetsIn(applyEdits(text, plan.edits));
    const originalSites = new Set(plan.flipped.map(site => site.offset));
    const flippedSites = new Set(plan.flipped.map(site => shifted(site.offset, plan.edits)));
    const siteSteps = (test, sites, toOffset) => (test?.steps ?? []).filter(s => s.file === file && s.category === 'expect' && !s.insideRetry && sites.has(toOffset(s.line, s.column)));
    // Judge reaching tests, plus any test whose outcome changed or that hit a flipped site;
    // a test that failed the same way before the flip and never touches the code is ignored.
    const judged = flipped.tests.filter(test => {
      const before = original.tests.find(t => t.id === test.id);
      return intended(test) && (relevantIds.has(test.id) || !before || before.status !== test.status || siteSteps(test, flippedSites, flippedOffset).length);
    });
    const perTest = judged.map(test => {
      const fresh = original.tests.find(t => t.id === test.id);
      const before = siteSteps(fresh, originalSites, originalOffset);
      const after = siteSteps(test, flippedSites, flippedOffset);
      // Swallowed read whose fallback satisfies the reader: the assertion only checked the fallback.
      // Cached aggregate classifications can belong to another test or an earlier run.
      // A retry attempt that failed before succeeding is not a swallowed failure either.
      const readSwallowed = region.fallbackRead?.fallbackSatisfiesAssertion &&
        (fresh?.steps ?? []).some(s2 => s2.file === file && s2.category === 'pw:api' && s2.error && !s2.insideRetry &&
          (o => o >= region.start && o < region.end)(originalOffset(s2.line, s2.column)));
      // Reach is per test: rotten-green reachingTests, the enclosing test callback, a per-test V8
      // proof, or a site step in this test's original run. Run-level evidence never counts here.
      // P1: rotten-green reach must be re-proven in THIS run by a step inside the candidate's
      // enclosing function, not merely somewhere in the same (page-object) file.
      const freshInFunction = (fresh?.steps ?? []).some(stepInFunction);
      const reached = freshInFunction || callbackReachedFor(test) ||
        v8Reached.has(reachKey(test)) || before.length > 0;
      const [verdict, why] = judgeTest({
        flippedStatus: test.status,
        failedAtSite: after.some(s => s.error),
        passedAtSite: after.some(s => !s.error),
        swallowedAtSite: before.some(s => s.error) || after.some(s => s.error),
        readSwallowed: Boolean(readSwallowed),
        reached, intended: intended(test), runClean: flipped.clean, expectedStatus: test.expectedStatus,
      });
      return { test: test.title, status: test.status, verdict, why,
        ...(verdict === 'live' && readSwallowed ? { vacuity: `the original run only checked the swallowed-read fallback (${region.fallbackRead.fallback})` } : {}) };
    });
    meta.perTest = perTest;
    let row;
    const first = verdict => perTest.find(entry => entry.verdict === verdict);
    if (flipped.bindingIssue) row = done('flip-error', flipped.bindingIssue, meta);
    else if (flipped.exitedBeforeReporter) row = done('flip-error', earlyExit(flipped, 'flipped'), meta);
    else if (!flipped.tests.length) row = done('flip-error', `flipped run loaded no test (syntax or load error): ${flipped.stderr}`, meta);
    else if (!judged.length) row = done('not-reached', `the selected test(s) did not run in the flipped run (${selection.join(', ')})`, meta);
    else if (first('not-live')) row = done('flipped-still-passes', `${first('not-live').test}: ${first('not-live').why}`,
      { ...meta, stillPassingTests: perTest.filter(entry => entry.verdict === 'not-live').map(entry => entry.test),
        liveTests: perTest.filter(entry => entry.verdict === 'live').map(entry => entry.test) });
    else if (first('live')) row = done('flipped-fails-as-expected', `${first('live').test}: ${first('live').why}`,
      { ...meta, ...(first('live').vacuity ? { vacuity: first('live').vacuity } : {}) });
    else if (perTest.every(entry => entry.verdict === 'not-reached')) row = done('not-reached', perTest.map(entry => entry.why).join('; '), meta);
    else row = done('flip-error', `inconclusive: ${perTest.map(entry => entry.why).join('; ')}`, meta);
    cache.set(key, row);
    return row;
  });
  const counts = {};
  for (const row of rows) counts[row.flip] = (counts[row.flip] ?? 0) + 1;
  return { schema: SCHEMA, scope: 'Playwright only (for Cypress, use cypress-flip.mjs); one run per candidate; evidence, not a proof about other data',
    ...(evidenceDir ? { evidenceDir } : {}), cost: { runs, seconds: Math.round(seconds * 10) / 10 }, counts, candidates: rows };
}

function text(report) {
  const lines = [`assertion-flip (Playwright only; for Cypress, use cypress-flip.mjs): ${report.cost.runs} extra runs, ${report.cost.seconds}s`];
  for (const c of report.candidates) {
    const gate = c.gateFlip && c.gateFlip.verdict !== 'not-applicable' ? ` gate=${c.gateFlip.verdict}` : '';
    lines.push(`${c.file}:${c.line}:${c.column} ${c.patternId} rotten-green=${c.rottenGreen ?? 'n/a'} flip=${c.flip}${gate} — ${c.reason}`);
  }
  lines.push(`counts: ${JSON.stringify(report.counts)}`);
  return lines.join('\n') + '\n';
}

function main(argv) {
  const allowed = ['--scan', '--steps', '--v8-coverage', '--cwd', '--config', '--playwright', '--timeout', '--flip-timeout', '--format', '--output', '--typescript', '--grep-invert', '--project', '--evidence-dir'];
  if (argv[0] === '--recover') {
    const cwd = argv[1] === '--cwd' && argv[2];
    if (!cwd || argv.length !== 3) { process.stderr.write('usage: flip.mjs --recover --cwd <project>\n'); return 2; }
    const result = recover(cwd);
    process.stdout.write(JSON.stringify(result) + '\n');
    return result.status === 'conflict' ? 4 : 0;
  }
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!allowed.includes(argv[i]) || argv[i + 1] === undefined) {
      process.stderr.write(`usage: flip.mjs ${allowed.map(a => `[${a} …]`).join(' ')}\n`);
      return 2;
    }
    args[argv[i].slice(2)] = argv[i + 1];
  }
  if (!args.scan || !args.cwd) { process.stderr.write('flip.mjs: --scan and --cwd are required\n'); return 2; }
  if (args.typescript) setTypeScriptPath(args.typescript);
  const report = flip({
    scan: JSON.parse(fs.readFileSync(args.scan, 'utf8')),
    steps: args.steps ? JSON.parse(fs.readFileSync(args.steps, 'utf8')) : null,
    v8Directory: args['v8-coverage'] ?? null,
    cwd: args.cwd,
    playwright: args.playwright ?? path.join(args.cwd, 'node_modules/.bin/playwright'),
    config: args.config ?? null,
    timeout: Number(args.timeout ?? 600),
    flipTimeout: args['flip-timeout'] ? Number(args['flip-timeout']) : null,
    grepInvert: args['grep-invert'] ?? null,
    project: args.project ?? null,
    evidenceDir: args['evidence-dir'] ?? null,
  });
  const body = (args.format ?? 'json') === 'text' ? text(report) : JSON.stringify(report, null, 1) + '\n';
  if (args.output) fs.writeFileSync(args.output, body); else process.stdout.write(body);
  return 0;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) {
    try { restoreActive(); } catch { /* keep the first error */ }
    releaseLock();
    process.stderr.write(`flip.mjs: ${error.message}\n`);
    process.exitCode = error instanceof FlipError ? error.code : 2;
  }
}
