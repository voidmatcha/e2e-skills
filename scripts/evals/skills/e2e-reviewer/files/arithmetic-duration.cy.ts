it('waits', () => {
  cy.intercept('/ready').as('ready');
  cy.wait(1000 - 1);
  cy.wait(1000 / 2);
  cy.wait(+1000);
  cy.wait('@ready');
});
