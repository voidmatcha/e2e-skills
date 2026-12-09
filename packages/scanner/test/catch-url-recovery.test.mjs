// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { catchHandlers } from '../src/catch-handlers.mjs';
import { createScope } from '../src/scope.mjs';

function scan(body, fixtures = 'page', registration = 'test', waitTimeouts) {
  const filename = '/pinned-project/recovery.spec.ts';
  const bytes = Buffer.from(`import {test} from '@playwright/test';\n${registration}('flow', async ({${fixtures}}) => { ${body} });`);
  const manifest = { schema: 'node-candidate-inventory-v1', complete: true, errors: [],
    root: { canonical: '/pinned-project', kind: 'directory' }, candidates: [{ path: filename,
      identity: { size: String(bytes.length), sha256: createHash('sha256').update(bytes).digest('hex') } }] };
  return catchHandlers(bytes, filename, { scope: createScope({ manifest, sources: new Map([[filename, bytes]]) }), waitTimeouts });
}
const original = "await page.waitForURL('/ready**');";
const recovery = "await page.goto('/ready'); await page.waitForURL('/ready**');";
const scenario = (replacement = recovery, prefix = '', suffix = '') => `${prefix}try { ${original} } catch { ${replacement} }${suffix}`;

test('URL recovery remains a review candidate because navigation can replace the action under test', () => {
  for (const body of [scenario(), scenario().replace('catch {', 'catch (error) {'),
    scenario(recovery, "await page.getByRole('button', { name: 'Save' }).click();")]) {
    const result = scan(body);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].disposition, 'candidate');
    assert.equal(result.findings[0].variant, 'try-url-recovery');
    assert.match(result.findings[0].triage.hint, /may replace the action under test/);
  }
  assert.equal(scan(scenario().replaceAll('page.', 'tab.'), 'page: tab').findings.length, 1);
});

test('recovery candidates preserve finite, unknown and no-timeout severity boundaries', () => {
  for (const [input, severity, effective] of [
    [undefined, 'P0', 'unknown'],
    [{ known: true, config: 'playwright.config.ts', navigationTimeout: 500 }, 'P0', 'finite'],
    [{ known: true, config: 'playwright.config.ts', navigationTimeout: 0 }, 'P2', 'none'],
  ]) {
    const { findings, diagnostics } = scan(scenario(), 'page', 'test', input);
    assert.deepEqual(diagnostics, []);
    assert.equal(findings[0].severity, severity);
    assert.equal(findings[0].triage.timeout.effective, effective);
    assert.equal(findings[0].disposition, 'candidate');
  }
});

test('changed, unawaited, swallowed or conditional recovery does not prove the original URL gate', () => {
  for (const body of [
    recovery.replace("'/ready**'", "'/wrong'"),
    recovery.replace('await page.waitForURL', 'page.waitForURL'),
    recovery.replace('await page.goto', 'page.goto'),
    "await page.goto('/ready');",
    `await page.goto('/ready'); if (ready) { ${original} }`,
    `await page.goto('/ready'); ${original.slice(0, -1)}.catch(() => {});`,
    `await page.goto('/ready'); return;`,
    `${recovery} test.skip();`,
    recovery.replace("waitForURL('/ready**')", "waitForURL('/ready**', {timeout: 0})"),
    recovery.replace("waitForURL('/ready**')", "waitForURL(target)"),
  ]) {
    const result = scan(scenario(body));
    assert.ok(result.findings.length || result.diagnostics.length, body);
  }
  for (const body of [
    scenario(recovery.replaceAll('page.', 'other.')),
    scenario(recovery, 'page.waitForURL = fake;'),
    scenario(recovery, '', ' finally { return; }'),
    scenario().replace('catch {', 'catch (page) {'),
    scenario().replace(original, `${original} await page.getByText('saved').click();`),
  ]) {
    const result = scan(body, 'page, other');
    assert.ok(result.findings.length || result.diagnostics.length, body);
  }
});

test('a nested swallowing catch still retains its own unresolved or candidate evidence', () => {
  const result = scan(`try { ${scenario()} } catch {}`);
  assert.ok(result.findings.length || result.diagnostics.length);
});
