// SPDX-License-Identifier: Apache-2.0
// #5a through a Cypress custom command that runs the caller's callback only
// when a DOM-presence read is true (`cy.ifPresent(sel, () => { ... })`).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { scan, expectRows } from './recall-harness.mjs';

const ifPresent = "Cypress.Commands.add('ifPresent', (selector, fn) => {\n  cy.get('body').then(($body) => {\n" +
  '    if ($body.find(selector).length) {\n      fn();\n    }\n  });\n});\n';
const config = { 'cypress.config.js': 'module.exports = {};' };
const diagnosticsIn = (report, file) => (report.execution?.diagnostics ?? []).filter(item => path.basename(item.file ?? '') === file);

test('#5a: assertions inside .within() in a presence-gated custom-command callback are a callback gate', t => {
  const spec = "import './commands';\ndescribe('s', () => {\n  it('t', () => {\n" +
    "    cy.ifPresent('.slider', () => { // TP\n      cy.get('.slider').within(() => {\n" +
    "        cy.get('[role=slider]').should('have.attr', 'aria-valuenow', '0');\n      });\n    });\n" +
    "    cy.get('.panel').within(() => { // FP\n      cy.get('h1').should('have.text', 'Settings');\n    });\n  });\n});\n";
  const { report, p0 } = scan(t, { ...config, 'cypress/e2e/a.cy.js': spec, 'cypress/e2e/commands.js': ifPresent });
  expectRows(p0('a.cy.js'), spec, '#5a');
  assert.deepEqual(diagnosticsIn(report, 'a.cy.js'), []);
});

test('#5a: the command may live in a support file and be called through a TypeScript cast', t => {
  const spec = "describe('s', () => {\n  it('t', () => {\n    cy.visit('/');\n" +
    "    ;(cy as any).ifPresent('.x', () => { // TP\n      cy.get('.x').within(() => { cy.get('.y').should('have.text', 'Saved'); });\n    });\n  });\n});\n";
  const { p0 } = scan(t, { ...config, 'cypress/e2e/a.cy.ts': spec, 'cypress/support/e2e.ts': "import './commands';\n",
    'cypress/support/commands.ts': ifPresent.replace('(selector, fn)', '(selector: string, fn: () => void)') });
  expectRows(p0('a.cy.ts'), spec, '#5a');
});

test('#5a guards: overwritten, dynamically registered, duplicate or non-gating commands report no callback gate', t => {
  const spec = "import './commands';\ndescribe('s', () => {\n  it('t', () => {\n" +
    "    cy.ifPresent('.x', () => { // FP\n      cy.get('.x').should('have.text', 'Saved');\n    });\n  });\n});\n";
  const variants = {
    overwritten: ifPresent + "Cypress.Commands.overwrite('ifPresent', (original, selector, fn) => { fn(); });\n",
    dynamic: ifPresent + "const name = ['if', 'Present'].join('');\nCypress.Commands.add(name, (selector, fn) => { fn(); });\n",
    addAllComputed: ifPresent + "const extra = {};\nCypress.Commands.addAll(extra);\n",
    duplicate: ifPresent + "Cypress.Commands.add('ifPresent', (selector, fn) => { fn(); });\n",
    unconditional: "Cypress.Commands.add('ifPresent', (selector, fn) => {\n  cy.get(selector).then(() => { fn(); });\n});\n",
    elseThrows: "Cypress.Commands.add('ifPresent', (selector, fn) => {\n  cy.get('body').then(($body) => {\n" +
      "    if ($body.find(selector).length) { fn(); } else { throw new Error('missing ' + selector); }\n  });\n});\n",
  };
  for (const [name, commands] of Object.entries(variants)) {
    const { p0 } = scan(t, { ...config, 'cypress/e2e/a.cy.js': spec, 'cypress/e2e/commands.js': commands });
    assert.deepEqual(p0('a.cy.js'), [], name);
  }
});

test('#5a: a literal addAll registration is resolved like add', t => {
  const spec = "import './commands';\ndescribe('s', () => {\n  it('t', () => {\n" +
    "    cy.ifPresent('.x', () => { // TP\n      cy.get('.x').should('have.text', 'Saved');\n    });\n  });\n});\n";
  const commands = "Cypress.Commands.addAll({\n  ifPresent: (selector, fn) => {\n    cy.get('body').then(($body) => {\n" +
    '      if ($body.find(selector).length) { fn(); }\n    });\n  },\n});\n';
  const { p0 } = scan(t, { ...config, 'cypress/e2e/a.cy.js': spec, 'cypress/e2e/commands.js': commands });
  expectRows(p0('a.cy.js'), spec, '#5a');
});
