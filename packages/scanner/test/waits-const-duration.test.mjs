// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { scan } from './recall-harness.mjs';

const config = { 'cypress.config.ts': "import { defineConfig } from 'cypress';\nexport default defineConfig({ e2e: { specPattern: 'cypress/**/*.cy.ts' } });\n" };
const rows = (report, file) => report.findings.filter(f => f.patternId === '#9b' && path.basename(f.file) === file)
  .map(f => [f.line, f.disposition]);
const markerLine = (source, marker) => source.split('\n').findIndex(line => line.includes(marker)) + 1;

test('immutable same-file numeric consts and aliases prove fixed waits in an imported Cypress helper', t => {
  const helper = [
    'const SECOND = 1000;',
    'const DELAY = 2 * SECOND;',
    'export function pause() {',
    '  cy.wait(DELAY); // direct',
    '  cy.wait(DELAY + SECOND, { log: false }); // arithmetic',
    '  const local = 500;',
    '  cy.wait((local * 2) + SECOND); // local',
    '  const adjusted = -(SECOND / -2) - 1;',
    '  cy.wait(+adjusted); // signed division',
    '}',
  ].join('\n');
  const { report } = scan(t, { ...config, 'cypress/helpers.ts': helper,
    'cypress/a.cy.ts': "import { pause } from './helpers';\nit('flow', () => { cy.visit('/'); pause(); });\n" });
  assert.deepEqual(rows(report, 'helpers.ts'), ['// direct', '// arithmetic', '// local', '// signed division'].map(m => [markerLine(helper, m), 'confirmed']));
});

test('string aliases, mutable or shadowed names, parameters and unknown computations do not prove fixed waits', t => {
  const helper = [
    "import { IMPORTED } from './durations';",
    'const SECOND = 1000;',
    "const ALIAS = '@load';",
    'let mutable = 1000;',
    'const changed = 1000;',
    'changed = 500;',
    'export function pause(SECOND, parameter) {',
    '  cy.wait(SECOND * 2); // shadow',
    '  cy.wait(parameter * 2); // parameter',
    '  cy.wait(ALIAS); // string remains candidate',
    '  cy.wait(ALIAS + 500); // string arithmetic',
    '  cy.wait(mutable * 2); // let',
    '  cy.wait(changed * 2); // write',
    '  cy.wait(IMPORTED * 2); // import',
    '  const fromCall = readDelay();',
    '  cy.wait(fromCall * 2); // call',
    '  cy.wait(later * 2); // before initialization',
    '  const later = 1000;',
    '  const negative = -1;',
    '  cy.wait(negative * 2); // negative',
    '}',
  ].join('\n');
  const { report } = scan(t, { ...config, 'cypress/helpers.ts': helper,
    'cypress/durations.ts': 'export const IMPORTED = 1000;\n',
    'cypress/a.cy.ts': "import { pause } from './helpers';\nit('flow', () => { cy.visit('/'); pause(1000, 1000); });\n" });
  assert.deepEqual(rows(report, 'helpers.ts'), [[markerLine(helper, '// string remains'), 'candidate']]);
  assert.equal(report.status, 'INCOMPLETE');
});

test('const alias expansion is bounded and a distinct shadow write does not invalidate a numeric const', t => {
  const declarations = ['const duration0 = 1;'];
  for (let index = 1; index < 18; index++) declarations.push(`const duration${index} = duration${index - 1} + duration${index - 1};`);
  const source = [
    ...declarations,
    'const SECOND = 1000;',
    'function other(SECOND) { SECOND = 1; }',
    "it('flow', () => {",
    '  cy.wait(duration17 * 2); // bounded',
    '  cy.wait(SECOND * 2); // separate binding',
    '});',
  ].join('\n');
  const { report } = scan(t, { ...config, 'cypress/a.cy.ts': source });
  assert.deepEqual(rows(report, 'a.cy.ts'), [[markerLine(source, '// separate'), 'confirmed']]);
  assert.equal(report.status, 'INCOMPLETE');
});
