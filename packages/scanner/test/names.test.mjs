// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ASYNC_MATCHERS } from '../src/names.mjs';

function scan(t, body, module) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'matcher-names-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'a.spec.ts'), `import { test, expect } from '${module}';\ntest('t', async ({ page, request }) => {\n${body}\n});\n`);
  const run = spawnSync(process.execPath, [new URL('../src/cli.mjs', import.meta.url).pathname, '--scan', root, '--fail-on', 'none'], { encoding: 'utf8', timeout: 60000 });
  return JSON.parse(run.stdout).findings;
}
const locatorMatchers = [...ASYNC_MATCHERS].filter(name => !['toBeOK', 'toHaveURL', 'toHaveTitle'].includes(name));

test('#15 lists every web-first matcher without await, whoever exports expect', t => {
  const body = locatorMatchers.map(name => `expect(page.locator('.a')).${name}('x');`).join('\n');
  for (const module of ['@playwright/test', 'missing-fixtures']) {
    const lines = new Set(scan(t, body, module).filter(item => item.patternId === '#15').map(item => item.line));
    assert.deepEqual(locatorMatchers.filter((_, i) => !lines.has(i + 3)), [], module);
  }
});

test('#3 guard: a try block that only starts a pending matcher does not swallow its assertion', t => {
  const body = ["try { expect(await request.get('/')).toBeOK(); } catch {}",
    "try { expect(page.locator('.a')).toHaveAccessibleErrorMessage('x'); } catch {}",
    "try { expect(page.locator('.a')).toBeVisible(); } catch {}",
    "try { await expect(page.locator('.a')).toBeVisible(); } catch {}"].join('\n');
  const p0 = scan(t, body, '@playwright/test').filter(item => item.patternId === '#3' && item.severity === 'P0').map(item => item.line);
  assert.deepEqual(p0, [6]);
});
