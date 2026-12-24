// SPDX-License-Identifier: Apache-2.0
// Lists the actions in Playwright and Cypress tests whose silent failure does the most harm,
// with the checks that follow each one. It never judges: no severity and no finding.
// It only reads files under <test-root> (symbolic links are skipped) and never loads or runs them.
// It works from names, so an action behind a neutral name is not listed: the list adds to reading, it does not replace it.
//
//   node harm-actions.mjs <test-root>                       print the whole list
//   node harm-actions.mjs <test-root> --next <notes-file>   print the next batch the notes have not decided
//
// Batches keep a long list from being skipped: the next one appears only after the notes decide this one.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [root, flag, notesFile, ...extra] = process.argv.slice(2);
const badFlag = flag !== undefined && (flag !== '--next' || !notesFile || !fs.statSync(notesFile, { throwIfNoEntry: false })?.isFile());
if (!root || !fs.existsSync(root) || badFlag || extra.length) {
  console.error('usage: harm-actions.mjs <test-root> [--next <notes-file>]');
  process.exit(2);
}
const ts = createRequire(import.meta.url)('./scanner/vendor/typescript/typescript.cjs');

const HARM = new RegExp([
  'log ?-?_?(ged )?out', 'sign(s|ed)? ?-?_?(out|off)', 'password',
  '\\broles?\\b', 'permission', 'non[- ]?admin', '\\bshar(e|es|ing)\\b', 'unshare', 'can (view|edit)', 'invit',
  'delet', 'remov', 'revok', '\\bcancel(s|led)? (subscription|plan|order|invit)', 'deactivat', 'disabl',
  '\\bpay\\b', 'payment', 'refund', 'withdraw', 'transfer', 'purchas', '\\bbuy now\\b', '\\bplace (an |the |your )?order', 'credential', 'secret', '\\btokens?\\b', '\\bapi ?key',
].join('|'), 'i');
const ACTIONS = new Set([
  'click', 'dblclick', 'tap', 'press', 'check', 'uncheck', 'setChecked', 'selectOption', 'select', 'dragTo',
  'trigger', 'submit', 'delete', 'post', 'put', 'patch', 'fetch', 'request', 'task', 'exec',
]);
// Helpers that only read or navigate, and helpers that check.
const READS = /^(get|is|has|find|read|list|count|goto|navigate|open|visit|wait|locator|toHave|toBe)/;
const CHECKS = /^(expect|assert|verify|ensure|should)(?=$|[A-Z_])/;
const NOT_A_TEST = new Set(['describe', 'step', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'use', 'extend']);
const BATCH = 20;
const SPEC = /\.(spec|test|cy|e2e)\.[cm]?[jt]sx?$/, SCRIPT = /(?<!\.d)\.[cm]?[jt]sx?$/;
const SKIPPED = new Set(['node_modules', 'dist', 'build', 'coverage']);

// `getByRole` is not about roles, so locator names go before words are matched.
const words = text => text
  .replace(/getBy(Role|Label|Text|TestId|Title|Placeholder|AltText)|searchParams|waitForURL/g, ' ')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/[_-]/g, ' ');
const isHarm = text => HARM.test(words(text));
const isFunction = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node);

const unread = [];
// A spec by name, or a script that calls `test`/`it` and uses Playwright or Cypress.
function isSpec(file) {
  if (SPEC.test(file)) return true;
  if (!SCRIPT.test(file)) return false;
  try {
    const text = fs.readFileSync(file, 'utf8');
    return /\b(test|it|specify)\s*(\.\w+\s*)?\(/.test(text) && /@playwright\/test|\bcy\./.test(text);
  } catch { return false; }
}
function specFiles(directory) {
  let entries;
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { unread.push(directory); return []; }
  return entries.filter(entry => !SKIPPED.has(entry.name) && !entry.name.startsWith('.')).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return specFiles(file);
    return entry.isFile() && isSpec(file) ? [file] : [];
  });
}

// `cy.get('x').should('y')` gives ['cy', 'get', 'should'].
function calleeNames(call) {
  const names = [];
  let node = call.expression;
  while (node) {
    if (ts.isIdentifier(node)) { names.unshift(node.text); break; }
    if (ts.isPropertyAccessExpression(node)) names.unshift(node.name.text);
    else if (!(ts.isCallExpression(node) || ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node))) break;
    node = node.expression;
  }
  return names;
}

const listed = []; // one { text, keys } per test
let testCount = 0;

function readSpec(file) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const relative = path.relative(root, file) || path.basename(file);
  const lineOf = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  // What a name in this file stands for: `const button = page.getByText('Delete')`.
  const values = new Map();
  const remember = node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !isFunction(node.initializer))
      values.set(node.name.text, `${values.get(node.name.text) ?? ''} ${node.initializer.getText(source).slice(0, 200)}`);
    ts.forEachChild(node, remember);
  };
  remember(source);
  const brief = node => node.getText(source).replace(/\s+/g, ' ').slice(0, 120);

  // Harmful actions and checks of one test body, in source order.
  function collect(body) {
    const items = [];
    const statement = node => {
      const whole = node === body && !ts.isBlock(node); // `async () => page.click()`
      if (!whole && !(ts.isExpressionStatement(node) || ts.isVariableStatement(node) || ts.isReturnStatement(node))) {
        ts.forEachChild(node, statement);
        return;
      }
      let checks = false, action = false, named = '';
      const position = items.length;
      const look = (child, inExpect) => {
        if (ts.isCallExpression(child)) {
          const names = calleeNames(child), first = names[0], last = names.at(-1) ?? '';
          const literal = child.arguments.filter(ts.isStringLiteralLike).map(item => item.text).join(' ');
          if (first === 'expect' || CHECKS.test(last) || (first === 'cy' && ['should', 'and', 'contains'].some(name => names.includes(name)))) checks = true;
          inExpect ||= first === 'expect' || CHECKS.test(last);
          if (first !== 'expect' && ACTIONS.has(last) && !(last === 'request' && !child.arguments.length)) {
            action = true;
            named += ` ${values.get(first) ?? ''}`;
          } else if (!inExpect && !READS.test(last) && (isHarm(last) || (names.length === 1 && isHarm(literal)))) action = true;
        }
        // Statements inside a callback are items of their own, after the call that holds them.
        if (isFunction(child) && ts.isBlock(child.body)) ts.forEachChild(child.body, statement);
        else ts.forEachChild(child, item => look(item, inExpect));
      };
      look(node, false);
      const text = brief(node), line = lineOf(node);
      if (action && isHarm(`${node.getText(source).slice(0, 400)} ${named}`)) items.splice(position, 0, { harm: true, line, text });
      if (checks) items.push({ harm: false, line, text });
    };
    statement(body);
    return items;
  }

  function addTest(call, body) {
    testCount++;
    const title = brief(call.arguments[0]), items = collect(body);
    const titleOnly = !items.some(item => item.harm);
    if (titleOnly && !isHarm(title)) return;
    const heading = `${relative}:${lineOf(call)}`, rows = [`${heading} ${title}`];
    const keys = titleOnly ? [heading] : [];
    // Actions with no check between them form one entry, named by its last line.
    let group = [];
    const flush = () => {
      if (!group.length) return;
      const key = `${relative}:${group.at(-1).line}`;
      keys.push(key);
      rows.push(`  >> ${key} ${group.map(item => item.text).join('  THEN  ')}`);
      group = [];
    };
    for (const item of items) {
      if (item.harm) { group.push(item); continue; }
      flush();
      rows.push(`     check ${item.line} ${item.text}`);
    }
    flush();
    listed.push({ text: rows.join('\n'), keys, lines: source.getLineStarts().length });
  }

  const visit = node => {
    if (ts.isCallExpression(node)) {
      const names = calleeNames(node), body = node.arguments.find(isFunction);
      if (/^(test|it|specify)$|[a-z]Test$/.test(names[0] ?? '') && !NOT_A_TEST.has(names[1]) && body && node.arguments[0] !== body) {
        addTest(node, body);
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

for (const file of fs.statSync(root).isFile() ? [root] : specFiles(root).sort()) {
  // An unreadable or extremely nested file must not hide the rest.
  try { readSpec(file); } catch { unread.push(file); }
}
if (unread.length) console.log(`Not read, list their high-harm actions by reading: ${unread.map(file => path.relative(root, file) || file).join(', ')}\n`);
if (!testCount) {
  console.error(`no tests found under ${root}; list the high-harm actions by reading`);
  process.exit(1);
}
const total = listed.reduce((sum, item) => sum + item.keys.length, 0);
if (flag) {
  const notes = fs.readFileSync(notesFile, 'utf8').split('\n');
  // One line per entry, the entry first and one verdict last. A copied template or a passing remark decides nothing.
  const verdict = /^[\s>*-]*`?([^\s`]+:\d+)`?\s+[—–-]+\s+(?:wrong state:\s*\S.*\s[—–-]+\s+(?:FAILS at line (\d+)|PASSES)|NO EFFECT)(?![^|]*\|)/;
  const decided = notes.map(row => verdict.exec(row)).filter(Boolean).map(match => ({ name: match[1], line: Number(match[2] ?? 1), passes: /PASSES\W*$/.test(match[0]) }));
  const verdictsFor = (key, lines) => {
    const full = `${path.resolve(root)}/${key}`; // the notes may write a longer path than the list does
    return decided.filter(({ name, line }) => line >= 1 && line <= lines && name.endsWith(key) && (full === name || full.endsWith(`/${name}`)));
  };
  const isDecided = (key, lines) => verdictsFor(key, lines).length > 0;
  const left = listed.map(item => ({ text: item.text, keys: item.keys.filter(key => !isDecided(key, item.lines)) })).filter(item => item.keys.length);
  const undecided = left.reduce((sum, item) => sum + item.keys.length, 0), batch = [];
  for (let count = 0; left.length && count < BATCH;) { const item = left.shift(); batch.push(item); count += item.keys.length; }
  for (const item of batch) console.log(`${item.text}\n  decide: ${item.keys.join(', ')}\n`);
  console.log(`High-harm entries: ${total - undecided}/${total} decided`);
  if (undecided) console.log('Write a line in the notes for each `decide` entry above, then run this again for the next batch.');
  else {
    // A gap that was decided and then left out of the review is lost, so the last call names them all.
    const gaps = listed.flatMap(item => item.keys.filter(key => verdictsFor(key, item.lines).at(-1).passes));
    if (gaps.length) console.log(`Decided PASSES: ${gaps.length}. Report each one as a finding, or write in the notes why it is not one:\n${gaps.map(key => `  ${key}`).join('\n')}`);
  }
} else {
  console.log(listed.map(item => item.text).join('\n\n'));
  console.log(`\nHigh-harm entries: ${total} in ${listed.length} of ${testCount} tests`);
}
