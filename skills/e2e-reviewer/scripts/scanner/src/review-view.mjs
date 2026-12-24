// SPDX-License-Identifier: Apache-2.0
// Optional review aids. Never replace or filter the canonical scan report.
import path from 'node:path';
import fs from 'node:fs';
import { isatty } from 'node:tty';
import { patternLabel, checkNote, CHECK_NOTES, PATTERN_TITLES } from './pattern-titles.mjs';
import { sourceModel, ts, walk } from './source.mjs';
import { summarize } from './report.mjs';

const fixes = {
  1: 'Assert the behavior promised by the test title.',
  2: 'After the final action, assert the resulting state.',
  3: 'Let unexpected errors fail the test. Narrow recovery to the expected failure.',
  '3b': 'Handle only a documented exception and verify the result independently.',
  4: 'Assert the expected value or visible state with a retrying matcher.',
  5: 'Make the required outcome unconditional and exercise the real interaction.',
  6: 'Prefer role, label or test ID locators that identify the intended element.',
  7: 'Remove the focus marker and run the full affected suite.',
  8: 'Use a matcher on the observed state and verify it fails when the state is wrong.',
  9: 'Wait for a specific response or visible state instead of elapsed time.',
  10: 'Identify the target uniquely and isolate the test from execution order.',
  11: 'Restore meaningful coverage or document the reason and owner of a skip.',
  12: 'Set up the intended user and verify their identity before the action.',
  13: 'Use one page object for the interaction and verify the resulting state.',
  14: 'Replace credentials with a scoped test fixture and rotate exposed values.',
  15: 'Await the asynchronous assertion before the test returns.',
  16: 'Await the action before checking its result.',
  17: 'Use a Locator with the intended role and accessible name.',
  18: 'Stop on a failed prerequisite before dependent actions run.',
  19: 'Create mutable state separately for each test.',
  20: 'Isolate writes in a disposable test tenant or use a controlled mock.',
  21: 'Create session state through an explicit setup dependency.',
  22: 'Check the write and payload, then reload to check persistence separately.',
  23: 'Make the fixture satisfy the render guard and assert the intended branch.',
};

// Documented sub-IDs that the scanner reports under another ID or leaves to the review.
const SUB_IDS = { '4c': '4c-4e', '4d': '4c-4e', '4e': '4c-4e', '4j': '4', '11a': '11', '11b': '11' };

export function explain(id, strict = true) {
  const given = String(id).replace(/^#/, '');
  const key = Object.hasOwn(SUB_IDS, given) ? SUB_IDS[given] : given;
  if (strict && !Object.hasOwn(PATTERN_TITLES, key) && !Object.hasOwn(CHECK_NOTES, '#' + key))
    throw new Error('Unknown pattern. Use a catalog ID such as "#4" or "#4f".');
  const title = patternLabel(key);
  const parent = title?.split(' ')[0].slice(1);
  return { title, reason: checkNote('#' + key) ?? title,
    suggestion: fixes[parent] ?? 'Inspect the reported assertion and reproduce its failure.' };
}

const hints = {
  'import-missing': 'A relative import was not captured. Check the target exists in the reviewed snapshot.',
  'binding-mutable': 'The value can change. Check assignments, aliases and the runtime fixture.',
  'provenance-unsupported': 'The receiver could not be traced. Inspect imports, fixtures and helper return values.',
  'analysis-unknown': 'Inspect the unresolved branch and whether a required check can be skipped.',
  'propagation-unsupported': 'Trace rejection and catch paths. Confirm unexpected failures reach the test runner.',
};

function ranges(values, sources) {
  const selected = new Map();
  const files = new Map([...sources.keys()].map(file => [path.resolve(file), file]));
  const lengths = new Map();
  for (const raw of values) {
    const match = /^(.+):([1-9]\d*)(?:-([1-9]\d*))?$/.exec(raw);
    const file = match && files.get(path.resolve(match[1]));
    if (!file) throw new Error('--changed-lines needs a scanned file and a line range, e.g. tests/a.spec.ts:4-9');
    const start = Number(match[2]), end = Number(match[3] ?? match[2]);
    if (!lengths.has(file)) {
      const { source } = sourceModel(sources.get(file), file);
      lengths.set(file, source.getLineAndCharacterOfPosition(Math.max(0, source.text.length - 1)).line + 1);
    }
    if (end < start || end > lengths.get(file)) throw new Error('Changed line range outside scanned source');
    if (!selected.has(file)) selected.set(file, []);
    selected.get(file).push([start, end]);
  }
  return selected;
}

function projectCalls(names, sources) {
  const requested = new Set(names);
  if (requested.size > 64 || names.some(n => !/^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(n)))
    throw new Error('--review-call expects a simple function or method name (up to 64 names)');
  const matches = [], unresolved = [];
  if (requested.size) for (const [file, bytes] of sources) {
    let model;
    // The scan already reports a file it cannot decode; this aid must not discard that report.
    try { model = sourceModel(bytes, file); } catch { unresolved.push(file); continue; }
    const { source, diagnostics } = model;
    if (diagnostics.length) { unresolved.push(file); continue; }
    walk(source, node => {
      if (!ts.isCallExpression(node)) return;
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text :
        ts.isIdentifier(callee) ? callee.text : null;
      if (!requested.has(name)) return;
      const line = source.getLineAndCharacterOfPosition(callee.getStart(source)).line + 1;
      matches.push({ file, line, name, disposition: 'review-only' });
    });
  }
  return { names: [...requested], matches, unresolved };
}

// Two checks can report the same span, so the variant and the order of equal findings are part of the identity.
function identities(findings) {
  const seen = new Map();
  return findings.map(item => {
    const id = JSON.stringify([item.file, item.start, item.end, item.patternId, item.severity, item.disposition, item.variant ?? null]);
    const nth = seen.get(id) ?? 0;
    seen.set(id, nth + 1);
    return `${id}#${nth}`;
  });
}

export async function previousReview() {
  // The bundled shell launcher uses stdin for bootstrap code and passes
  // the caller's original stdin on fd 3, as for --check-report.
  const fd = process.env.E2E_SKILLS_REPORT_FD === '3' ? 3 : 0;
  if (isatty(fd)) throw new Error('--previous-review requires a previous JSON scan on stdin');
  let size = 0;
  const chunks = [], buffer = Buffer.alloc(65536);
  for (;;) {
    const count = fs.readSync(fd, buffer, 0, buffer.length, null);
    if (!count) break;
    size += count;
    if (size > 32 * 1024 * 1024) throw new Error('Previous review exceeds 32 MiB');
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  let prior;
  try { prior = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Invalid previous scan JSON'); }
  if (prior?.schema !== 'e2e-skills-node-scan-v1' || !Array.isArray(prior.sourceHashes) ||
      !Array.isArray(prior.findings)) throw new Error('Expected a previous scanner JSON report');
  const hashes = new Map();
  for (const entry of prior.sourceHashes) {
    if (typeof entry?.file !== 'string' || hashes.has(entry.file) || typeof entry.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error('Invalid previous source identity');
    hashes.set(entry.file, entry.sha256);
  }
  const outcomes = new Map(), ids = identities(prior.findings);
  const labels = prior.reviewView?.outcomes ?? [];
  if (!Array.isArray(labels)) throw new Error('Invalid review outcomes');
  for (const label of labels) {
    if (!Number.isSafeInteger(label?.index) || !prior.findings[label.index] ||
        !['reproduced', 'expected', 'needs-context'].includes(label.result))
      throw new Error('Invalid review outcome');
    const id = ids[label.index];
    if (outcomes.has(id)) throw new Error('Duplicate review outcome');
    outcomes.set(id, label.result);
  }
  return { hashes, outcomes, findings: new Set(ids) };
}

export function reviewView(report, sources, options, prior) {
  const selected = ranges(options.lines, sources);
  const ids = [...new Set(report.findings.map(f => f.patternId))];
  const codes = [...new Set(report.execution.diagnostics.map(d => d.code))];
  const view = {
    explanations: ids.map(patternId => ({ patternId, ...explain(patternId, false) })),
    diagnostics: codes.map(code => ({ code, next: Object.hasOwn(hints, code) ? hints[code] :
      'Inspect the diagnostic location and its dependencies before relying on the scan.' })),
    projectRules: projectCalls(options.calls, sources),
  };
  if (selected.size) {
    const indexes = [];
    report.findings.forEach(({file, line}, i) => {
      if (selected.get(file)?.some(([a,b]) => a <= line && line <= b)) indexes.push(i);
    });
    const hits = indexes.map(i => report.findings[i]);
    const gate = summarize(hits, { failOn: report.failOn });
    view.changedLines = { ranges: [...selected].map(([file, lines]) => ({file, lines})),
      indexes, counts: gate.counts, exitCode: report.execution.complete ? gate.exitCode : 2 };
  }
  if (prior) {
    const unchanged = new Set(report.sourceHashes.filter(e => prior.hashes.get(e.file) === e.sha256).map(e => e.file));
    const repeated = [], outcomes = [], ids = identities(report.findings);
    report.findings.forEach((f, i) => {
      const id = ids[i];
      if (unchanged.has(f.file) && prior.findings.has(id)) {
        repeated.push(i);
        if (prior.outcomes.has(id)) outcomes.push({ index: i, result: prior.outcomes.get(id) });
      }
    });
    view.previous = { advisoryOnly: true, unchangedFiles: unchanged.size, repeated, outcomes };
  }
  return view;
}
