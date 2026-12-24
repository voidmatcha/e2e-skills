// SPDX-License-Identifier: Apache-2.0
// Contract of skills/e2e-reviewer/scripts/harm-actions.mjs: it lists every high-harm action once,
// leaves ordinary tests out, and calls an entry decided only when the notes decide it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../skills/e2e-reviewer/scripts/harm-actions.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
function suite(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harm-actions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}
const spec = `test('plain', async ({ page }) => {
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL('/next');
});
test('removes an item', async ({ page }) => {
  await page
    .getByRole('button', { name: 'Remove' })
    .click();
  await test.step('confirm', async () => {
    await page.getByText('Delete forever').click();
    await expect(page.getByText('Gone')).toBeVisible();
  });
});
test('non-admin users cannot edit', async ({ page }) => {
  await expect(page.getByText('Read only')).toBeVisible();
});
`;

test('actions with no check between them form one entry, and unrelated tests stay out', t => {
  const result = run(suite(t, { 'a.spec.ts': spec }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, />> a\.spec\.ts:10 .*'Remove'.* THEN .*'Delete forever'/);
  assert.match(result.stdout, /check 11 /);
  assert.match(result.stdout, /^a\.spec\.ts:14 'non-admin/m, 'a title-only promise is listed by its test line');
  assert.doesNotMatch(result.stdout, /'plain'/, 'getByRole is not a role change');
  assert.match(result.stdout, /High-harm entries: 2 in 2 of 3 tests/);
});

test('a Cypress action comes before the checks inside its own callback', t => {
  const { stdout } = run(suite(t, { 'e2e/b.cy.js': `it('api', () => {
  cy.request('DELETE', '/api/1').then(r => {
    expect(r.status).to.eq(200);
  });
});\n` }));
  assert.ok(stdout.indexOf('>> e2e/b.cy.js:2') > 0);
  assert.ok(stdout.indexOf('>> e2e/b.cy.js:2') < stdout.indexOf('check 3'));
});

test('only a stated wrong state with a verdict, or NO EFFECT, decides an entry', t => {
  const root = suite(t, { 'a.spec.ts': spec }), notes = path.join(root, 'notes.txt');
  fs.writeFileSync(notes, 'a.spec.ts:10 — PROVEN by line 11\na.spec.ts:140 — NO EFFECT\n');
  const first = run(root, '--next', notes).stdout;
  assert.match(first, /decide: a\.spec\.ts:10\n/);
  assert.match(first, /decide: a\.spec\.ts:14\n/);
  assert.match(first, /0\/2 decided/);
  fs.writeFileSync(notes, 'a.spec.ts:10 — wrong state: still stored — PASSES\na.spec.ts:14 — wrong state: edit allowed — FAILS at line 15\n');
  const done = run(root, '--next', notes).stdout;
  assert.match(done, /2\/2 decided/);
  assert.doesNotMatch(done, /decide:/);
});

test('a long list comes in batches, and the next batch needs the notes', t => {
  const many = Array.from({ length: 45 }, (_, i) => `test('deletes ${i}', async ({ page }) => { await page.getByText('Delete ${i}').click(); });`).join('\n');
  const root = suite(t, { 'many.spec.ts': many }), notes = path.join(root, 'notes.txt');
  fs.writeFileSync(notes, '');
  const keys = text => [...text.matchAll(/^  decide: (.+)$/gm)].flatMap(match => match[1].split(', '));
  const first = keys(run(root, '--next', notes).stdout);
  assert.equal(first.length, 20);
  assert.deepEqual(keys(run(root, '--next', notes).stdout), first, 'an undecided batch is repeated');
  const seen = [];
  for (let round = 0; round < 3; round++) {
    const batch = keys(run(root, '--next', notes).stdout);
    seen.push(...batch);
    fs.appendFileSync(notes, batch.map(key => `${key} — wrong state: still stored — PASSES\n`).join(''));
  }
  assert.equal(new Set(seen).size, 45);
  assert.match(run(root, '--next', notes).stdout, /45\/45 decided/);
});

test('bad arguments and a directory without tests are errors, never an empty success', t => {
  const root = suite(t, { 'readme.txt': 'x' });
  assert.equal(run(path.join(root, 'missing')).status, 2);
  assert.equal(run(root, '--next', path.join(root, 'missing')).status, 2);
  assert.equal(run(root, '--unknown').status, 2);
  const empty = run(root);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /no tests found/);
});

const one = (t, body, name = 'a.spec.ts', title = 'plain') => {
  const root = suite(t, { [name]: `test('${title}', async ({ page }) => {\n${body}\n});\n` });
  return run(root).stdout;
};
for (const label of ['Log out', 'Sign out', 'Change password', 'Make role admin', 'Edit permission', 'Share', 'Invite', 'Delete',
  'Remove', 'Revoke', 'Disable', 'Pay', 'Refund', 'Withdraw', 'Transfer', 'Buy now', 'Place order', 'Rotate secret', 'New API key', 'Create token'])
  test(`a click on "${label}" is listed`, t => assert.match(one(t, `await page.getByText('${label}').click();`), />> a\.spec\.ts:2 /));

for (const [shape, body] of [
  ['a locator kept in a variable', "const button = page.getByText('Delete');\nawait button.click();"],
  ['a helper named for the action', 'await deleteUser(page);'],
  ['a helper told the action', "await perform(page, 'delete');"],
  ['a returned action', "return page.getByText('Delete').click();"],
  ['an action assigned to a variable', "const answer = await request.delete('/api/item');\nawait answer.json();"],
  ['a Cypress task', "cy.task('removeUser', 1);"],
]) test(`${shape} is listed`, t => assert.match(one(t, body), /High-harm entries: 1 in 1 of 1/));

test('reads, listeners and assertions are not actions, and named checks are checks', t => {
  assert.match(one(t, "const token = await getToken();\nawait page.waitForResponse(r => r.request().method() === 'DELETE');\nawait expect(roleRow(page)).toBeVisible();"), /entries: 0 in 0 of 1/);
  const split = one(t, "await page.getByText('Delete').click();\nawait expectToast(page);\nawait page.getByText('Sign out').click();\ncy.get('a').should('exist');");
  assert.match(split, /entries: 2 in 1 of 1/);
  assert.match(split, /check 3 .*\n.*>> a\.spec\.ts:4 .*\n.*check 5 /);
});

test('other spec names and test functions are read; dependencies, hooks and links are not', t => {
  const body = "async ({ page }) => { await page.getByText('Delete').click(); }";
  const root = suite(t, {
    'a.test.ts': `test('a', ${body});`, 'b.e2e.ts': `test('b', ${body});`, 'c.spec.ts': `adminTest('c', ${body});`,
    'd.spec.ts': "test('d', async ({ page }) => page.getByText('Delete').click());",
    'cypress/e2e/login.js': "it('e', () => { cy.contains('Delete').click(); });",
    'node_modules/x/f.spec.ts': `test('f', ${body});`, 'dist/g.spec.ts': `test('g', ${body});`,
    'h.spec.ts': `test.beforeEach(${body});`, 'helper.ts': "export const x = 'Delete';",
  });
  const outside = suite(t, { 'private.spec.ts': `test('private', ${body});` });
  fs.symlinkSync(outside, path.join(root, 'linked'));
  fs.symlinkSync(path.join(root, 'nowhere'), path.join(root, 'broken.spec.ts'));
  const { stdout, status } = run(root);
  assert.equal(status, 0);
  assert.match(stdout, /entries: 5 in 5 of 5/);
  assert.doesNotMatch(stdout, /private/);
});

test('a file that cannot be read is named and the rest is still listed', { skip: process.getuid?.() === 0 }, t => {
  const root = suite(t, { 'a.spec.ts': spec, 'b.spec.ts': spec });
  fs.chmodSync(path.join(root, 'b.spec.ts'), 0);
  const { stdout, status } = run(root);
  assert.equal(status, 0);
  assert.match(stdout, /Not read.*b\.spec\.ts/);
  assert.match(stdout, />> a\.spec\.ts:/);
});

test('a remark, a copied template, another file or an impossible line decides nothing', t => {
  const click = "test('x', async ({ page }) => {\n  await page.getByText('Delete').click();\n});\n";
  const root = suite(t, { 'a.spec.ts': click, 'sub/a.spec.ts': click }), notes = path.join(root, 'notes.txt');
  const decided = text => { fs.writeFileSync(notes, text); return /(\d+)\/2 decided/.exec(run(root, '--next', notes).stdout)[1]; };
  for (const row of [
    'a.spec.ts:2 — wrong state: the server bypasses the delete',
    'a.spec.ts:2 — wrong state: <state> — FAILS at line N | PASSES | NO EFFECT',
    'a.spec.ts:2 — PASSES',
    'a.spec.ts:2 #2 candidate: the click has no effect',
    'see a.spec.ts:2 — wrong state: kept — PASSES',
    'a.spec.ts:2 — wrong state: kept — FAILS at line 99999',
    'a.spec.ts:22 — wrong state: kept — PASSES',
    'other/a.spec.ts:2 — wrong state: kept — PASSES',
  ]) assert.equal(decided(row), '0', row);
  assert.equal(decided('sub/a.spec.ts:2 — wrong state: kept — PASSES'), '1');
  assert.equal(decided(`- \`${path.basename(root)}/a.spec.ts:2\` — wrong state: kept — FAILS at line 3 (count check)`), '1');
  assert.equal(decided('a.spec.ts:2 — NO EFFECT\nsub/a.spec.ts:2 - wrong state: kept - PASSES'), '2');
});

test('the last call names every entry decided PASSES, by its latest verdict', t => {
  const root = suite(t, { 'a.spec.ts': spec }), notes = path.join(root, 'notes.txt');
  const keys = run(root).stdout.match(/a\.spec\.ts:\d+/g).filter((key, i, all) => run(root).stdout.includes(`>> ${key}`) || key === all.at(-1));
  const [action, title] = [...new Set(keys)];
  fs.writeFileSync(notes, `${action} — wrong state: item stays — PASSES\n`);
  assert.doesNotMatch(run(root, '--next', notes).stdout, /Decided PASSES/);
  fs.appendFileSync(notes, `${title} — wrong state: editor opens — FAILS at line 1\n`);
  const done = run(root, '--next', notes).stdout;
  assert.match(done, /2\/2 decided\nDecided PASSES: 1\./);
  assert.ok(done.includes(`\n  ${action}\n`) && !done.includes(`\n  ${title}\n`));
  fs.appendFileSync(notes, `${action} — wrong state: item stays — FAILS at line 1\n`);
  assert.doesNotMatch(run(root, '--next', notes).stdout, /Decided PASSES/);
});
