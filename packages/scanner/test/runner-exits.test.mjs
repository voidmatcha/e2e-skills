// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { scan } from './recall-harness.mjs';

test('#3 finds zero exits only in configured Playwright lifecycle modules', t => {
  const { report } = scan(t, {
    'playwright.config.ts': "export default { globalSetup: ['./setup.ts'], globalTeardown: ['./teardown.ts', './safe.ts'] };\n",
    'setup.ts': 'process.exit(); // setup hit\n',
    'teardown.ts': 'process.exit(0); // teardown hit\nprocess.exit(1); // guard\nprocess.exitCode = 1; // guard\n',
    'safe.ts': 'export default async function teardown() { return; }\n',
    'child.ts': 'process.exit(0); // unrelated child script\n',
  });
  const hits = report.findings.filter(item => item.variant === 'runner-lifecycle-zero-exit');
  assert.deepEqual(hits.map(item => `${item.file.split('/').at(-1)}:${item.line}`).sort(), ['setup.ts:1', 'teardown.ts:1']);
  assert.ok(hits.every(item => item.patternId === '#3' && item.severity === 'P0'));
});

test('#3 finds zero exit in Cypress after:run but not another event', t => {
  const { report } = scan(t, {
    'cypress.config.ts': "export default { e2e: { setupNodeEvents(on) { on('after:run', () => { process.exit(0); }); on('before:run', () => { process.exit(0); }); on('after:spec', () => { process.exit(1); }); } } };\n",
  });
  const hits = report.findings.filter(item => item.variant === 'runner-lifecycle-zero-exit');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].patternId, '#3');
});

test('#3 follows a same-callback named Cypress after:run handler', t => {
  const { report } = scan(t, {
    'cypress.config.ts': "export default { e2e: { setupNodeEvents(on) { const finish = () => process.exit(); on('after:run', finish); } } };\n",
  });
  assert.equal(report.findings.filter(item => item.variant === 'runner-lifecycle-zero-exit').length, 1);
});

test('#3 runner-exit check tolerates configs without the runner keys', t => {
  // A Cypress config with no e2e block (and a bare Playwright config) must not crash the scan.
  const { report } = scan(t, {
    'cypress.config.js': 'module.exports = {};\n',
    'cypress/e2e/a.cy.js': "describe('s', () => { it('t', () => { cy.get('x').should('exist'); }); });\n",
  });
  assert.equal(report.findings.filter(item => item.variant === 'runner-lifecycle-zero-exit').length, 0);
});

test('#3 follows the exported Playwright setup function and the local functions it calls', t => {
  const { report } = scan(t, {
    'playwright.config.ts': "export default { globalSetup: './setup.ts', globalTeardown: './teardown.js' };\n",
    'setup.ts': [
      'function finish() { process.exit(0); } // reached',
      'function unused() { process.exit(0); } // not reached',
      'export default async function globalSetup() {',
      '  if (process.env.SKIP) process.exit(); // inline',
      '  finish();',
      '}',
      '',
    ].join('\n'),
    'teardown.js': 'module.exports = async () => process.exit(0);\n',
  });
  const hits = report.findings.filter(item => item.variant === 'runner-lifecycle-zero-exit');
  assert.deepEqual(hits.map(item => `${item.file.split('/').at(-1)}:${item.line}`).sort(), ['setup.ts:1', 'setup.ts:4', 'teardown.js:1']);
});

test('#3 ignores zero exits in process signal handlers of a setup module', t => {
  const { report } = scan(t, {
    'playwright.config.ts': "export default { globalSetup: './setup.ts' };\n",
    'setup.ts': [
      "import { spawn } from 'node:child_process';",
      'let server;',
      'function stop() { server?.kill(); process.exit(0); }',
      'export default async function globalSetup() {',
      "  server = spawn('srv');",
      "  process.on('SIGINT', () => { server.kill(); process.exit(0); });",
      "  process.once('SIGTERM', stop);",
      '}',
      '',
    ].join('\n'),
  });
  assert.equal(report.findings.filter(item => item.variant === 'runner-lifecycle-zero-exit').length, 0);
});

test('#3 ignores zero exits in a direct-execution block of a setup module', t => {
  const { report } = scan(t, {
    'playwright.config.ts': "export default { globalSetup: './setup.cjs', globalTeardown: './teardown.mjs' };\n",
    'setup.cjs': [
      'async function setup() { return; }',
      'module.exports = setup;',
      'if (require.main === module) {',
      '  setup().then(() => process.exit(0));',
      '}',
      '',
    ].join('\n'),
    'teardown.mjs': [
      'export default async function teardown() { return; }',
      'if (import.meta.main) { teardown().then(() => process.exit()); }',
      '',
    ].join('\n'),
  });
  assert.equal(report.findings.filter(item => item.variant === 'runner-lifecycle-zero-exit').length, 0);
});

test('#3 still checks exit listeners, which run on every exit, inline and by name', t => {
  const { report } = scan(t, {
    'playwright.config.ts': "export default { globalSetup: './setup.ts', globalTeardown: './teardown.ts' };\n",
    'setup.ts': [
      'export default async function globalSetup() {',
      "  process.on('exit', () => { process.exit(0); }); // inline exit listener",
      '}',
      '',
    ].join('\n'),
    'teardown.ts': [
      'function forceGreen() { process.exit(0); } // named exit listener',
      'export default async function teardown() {',
      "  process.once('exit', forceGreen);",
      "  process.on('SIGINT', () => process.exit(0)); // signal handler, not reported",
      '}',
      '',
    ].join('\n'),
  });
  const hits = report.findings.filter(item => item.variant === 'runner-lifecycle-zero-exit');
  assert.deepEqual(hits.map(item => `${item.file.split('/').at(-1)}:${item.line}`).sort(), ['setup.ts:2', 'teardown.ts:1']);
});
