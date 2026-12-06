// SPDX-License-Identifier: Apache-2.0
// #4f on an empty jQuery collection in Cypress, by the live probe
// (lanes400/cyexist-probe, Cypress 15.19.0, Electron 138, selector matching
// nothing, positive controls passing):
// - ambient Cypress expect: `to.exist` on `$b.find(...)` / `Cypress.$(...)`
//   FAILS ("Expected to find element ... never found it"), because
//   chai-jQuery overrides `exist`; `to.be.ok`, `to.not.be.null`,
//   `to.not.be.undefined` and `cy.wrap(...).should('be.ok')` PASS silently.
// - `import { expect } from 'chai'`: `to.exist` and `to.be.ok` PASS silently.
// - `.length` with `to.be.ok` fails in both.
import test from 'node:test';
import { scan, expectRows } from './recall-harness.mjs';

const config = { 'cypress.config.js': 'module.exports = {};' };
const body = assertions => "describe('s', () => {\n  it('t', () => {\n    cy.visit('/');\n" +
  "    cy.get('body').then(($b) => {\n" + assertions.map(line => `      ${line}\n`).join('') + '    });\n' +
  "    cy.get('body').then(($b) => {\n      cy.wrap($b.find('.w')).should('be.ok'); // TP\n    });\n  });\n});\n";

test('#4f with the ambient Cypress expect: truthiness and nullness are silent, `exist` is a DOM check', t => {
  const spec = body([
    "expect($b.find('.a')).to.be.ok; // TP",
    "expect($b.find('.b')).to.not.be.null; // TP",
    "expect($b.find('.c')).to.not.be.undefined; // TP",
    "expect(Cypress.$('.d')).to.be.ok; // TP",
    "expect($b.find('.e')).to.exist; // FP",
    "expect(Cypress.$('.f')).to.exist; // FP",
    "expect($b.find('.g')).to.not.exist; // FP",
    "expect($b.find('.h').length).to.be.ok; // FP",
  ]);
  const { p0 } = scan(t, { ...config, 'cypress/e2e/a.cy.js': spec });
  expectRows(p0('a.cy.js'), spec, '#4f');
});

test('#4f with `import { expect } from \'chai\'`: `exist` is plain non-null and silent too', t => {
  const spec = "import { expect } from 'chai';\n" + body([
    "expect($b.find('.a')).to.exist; // TP",
    "expect(Cypress.$('.b')).to.exist; // TP",
    "expect($b.find('.c')).to.be.ok; // TP",
    "expect(Cypress.$('.d')).to.not.be.null; // TP",
    "expect($b.find('.e').length).to.be.ok; // FP",
    "expect($b.find('.f')).to.not.exist; // FP",
  ]);
  const { p0 } = scan(t, { ...config, 'cypress/e2e/a.cy.js': spec, 'package.json': '{"devDependencies":{"chai":"4.5.0","cypress":"15.19.0"}}' });
  expectRows(p0('a.cy.js'), spec, '#4f');
});

test('#4f guards: a type-only or non-chai expect import does not prove the chai package', t => {
  const typeOnly = "import type { expect } from 'chai';\n" + body(["expect($b.find('.a')).to.exist; // FP"]);
  const other = "import { expect } from './my-expect';\n" + body(["expect($b.find('.a')).to.exist; // FP"]);
  const { p0 } = scan(t, { ...config, 'cypress/e2e/a.cy.ts': typeOnly, 'cypress/e2e/b.cy.js': other,
    'cypress/e2e/my-expect.js': 'export const expect = () => ({ to: { exist: true } });\n' });
  expectRows(p0('a.cy.ts'), typeOnly, '#4f');
  expectRows(p0('b.cy.js'), other, '#4f');
});
