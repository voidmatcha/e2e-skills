// SPDX-License-Identifier: Apache-2.0
// Installs a packed scanner into a new project and uses it as a user would.
//   node scripts/ci/test-installed-package.mjs <tarball>
// Hosted CI runs it on Linux, macOS and Windows with the same tarball. It needs the npm
// registry for the two pinned dependencies, so ci-local.sh does not run it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tarball = process.argv[2] ?? process.env.SCANNER_TARBALL;
assert.ok(tarball && fs.existsSync(tarball), 'usage: test-installed-package.mjs <tarball>');
const temporary = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'installed-scanner-')));
process.on('exit', () => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
// A space and non-ASCII letters: ordinary in a home directory.
const project = path.join(temporary, 'my project 예제');
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
  fs.writeFileSync(path.join(project, name), text);
};
write('package.json', '{ "name": "installed-scanner-check", "private": true }');
fs.copyFileSync(tarball, path.join(project, 'scanner.tgz'));
write('playwright.config.ts', "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests' });\n");
write('tests/pages/login.ts', `import type { Page } from '@playwright/test';
export class LoginPage {
  constructor(readonly page: Page) {}
  async open() { await this.page.goto('/login'); }
}
`);
const broken = `import { test, expect } from '@playwright/test';
import { LoginPage } from './pages/login';
test('signs in', async ({ page }) => {
  await new LoginPage(page).open();
  if (await page.getByRole('alert').isVisible()) { await expect(page.getByRole('alert')).toHaveText('Welcome'); }
});
test('shows the total', async ({ page }) => {
  expect(page.locator('#total')).toBeTruthy();
});
test('saves', async ({ page }) => {
  await page.waitForTimeout(500);
  expect(page.locator('#saved')).toBeVisible();
});
`;
write('tests/broken.spec.ts', broken);
write('windows-lines/broken.spec.ts', broken.replace("import { LoginPage } from './pages/login';\n", '\n').replace('  await new LoginPage(page).open();\n', '\n').replaceAll('\n', '\r\n'));
write('clean/clean.spec.ts', `import { test, expect } from '@playwright/test';
test('signs in', async ({ page }) => {
  await page.goto('/login');
  await expect(page.locator('#name')).toHaveText('Ada');
});
`);
write('lifecycle/playwright.config.ts', "export default { globalSetup: './setup.ts' };\n");
write('lifecycle/setup.ts', 'process.exit(0);\n');
const installed = spawnSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', './scanner.tgz'],
  { cwd: project, encoding: 'utf8', shell: process.platform === 'win32' });
assert.equal(installed.status, 0, installed.stdout + installed.stderr);

const cli = path.join(project, 'node_modules', '@voidmatcha', 'e2e-skills-scanner', 'src', 'setup-cli.mjs');
const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { cwd: project, encoding: 'utf8', input, timeout: 120_000 });
const scan = (...args) => {
  const result = run(['scan', ...args, '--format', 'json']);
  assert.ok(result.stdout, `no report: exit ${result.status} ${result.stderr}`);
  const report = JSON.parse(result.stdout);
  const why = JSON.stringify(report.execution?.diagnostics);
  return { exit: result.status, report, why, ids: report.findings.map(item => `${item.patternId}:${item.line}`).sort() };
};
const EXPECTED = ['#15:12', '#4f:8', '#5a:5', '#5a:5', '#9:11'];

test('the installed command runs through npm', () => {
  const version = JSON.parse(fs.readFileSync(path.join(project, 'node_modules/@voidmatcha/e2e-skills-scanner/package.json'), 'utf8')).version;
  const result = spawnSync('npx', ['--no-install', 'e2e-skills', '--version'], { cwd: project, encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(result.stdout.trim(), version, result.stderr);
});
for (const [name, target] of [['a relative path', 'tests'], ['an absolute path', path.join(project, 'tests')]])
  test(`planted problems are found through ${name}`, () => {
    const { exit, report, ids, why } = scan(target, '--fail-on', 'any');
    assert.deepEqual(ids, EXPECTED);
    assert.equal(report.status, 'COMPLETE', why);
    assert.equal(exit, 1);
  });
test('a path in other letter case finds the same problems', { skip: process.platform !== 'win32' }, () => {
  const { report, ids, why } = scan(path.join(project, 'tests').toLowerCase());
  assert.deepEqual(ids, EXPECTED);
  assert.equal(report.status, 'COMPLETE', why);
});
test('a file with Windows line endings gives the same findings', () => {
  const { report, ids, why } = scan('windows-lines');
  assert.deepEqual(ids, EXPECTED);
  assert.equal(report.status, 'COMPLETE', why);
});
test('a zero exit in the global setup is found through the config', () => {
  const { ids, why } = scan('lifecycle');
  assert.ok(ids.includes('#3:1'), `${ids} ${why}`);
});
test('a correct test is clean', () => {
  const { exit, report, ids, why } = scan('clean', '--fail-on', 'any');
  assert.deepEqual(ids, []);
  assert.equal(report.status, 'COMPLETE', why);
  assert.equal(exit, 0);
});
test('the review aids work', () => {
  const file = path.join('tests', 'broken.spec.ts');
  const { report } = scan('tests', '--changed-lines', `${file}:8`);
  assert.deepEqual(report.reviewView.changedLines.indexes.map(index => report.findings[index].patternId), ['#4f']);
  assert.match(run(['explain', '#4f']).stdout, /Locator/);
});
test('the text report names the file and the pattern', () => {
  const { stdout } = run(['scan', 'tests', '--format', 'text']);
  assert.match(stdout, /broken\.spec\.ts/);
  assert.match(stdout, /#5a/);
});
