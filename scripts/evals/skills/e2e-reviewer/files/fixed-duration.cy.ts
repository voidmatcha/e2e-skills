// SPDX-License-Identifier: Apache-2.0
it('shows the ready status after loading', () => {
  cy.intercept('/ready').as('ready');
  cy.visit('/');
  cy.wait(2 * 1000);
  cy.wait(1000 + 500, { log: false });
  cy.wait('@ready');
  cy.get('[data-testid=ready]').should('have.text', 'Ready');
});
