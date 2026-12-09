// SPDX-License-Identifier: Apache-2.0
const SECOND = 1000;
const DELAY = 2 * SECOND;
const ROUTE = '@ready';
it('shows ready', () => {
  cy.intercept('/ready').as('ready');
  cy.visit('/');
  cy.wait(DELAY + SECOND);
  cy.wait(ROUTE);
  cy.get('[data-testid=ready]').should('have.text', 'Ready');
});
