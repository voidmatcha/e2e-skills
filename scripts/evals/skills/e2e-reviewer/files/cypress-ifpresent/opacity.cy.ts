import './commands';

describe('appearance settings', () => {
  it('sets the selected opacity to 0', () => {
    cy.get('.opacity-slider').click('left');
    (cy as any).ifPresent('.opacity-slider', () => {
      cy.get('.opacity-slider').within(() => {
        cy.get('[role="slider"]').should('have.attr', 'aria-valuenow', '0');
      });
    });
  });

  it('sets the selected opacity to 100', () => {
    cy.get('.opacity-slider').click('right');
    (cy as any).whenPresent('.opacity-slider', () => {
      cy.get('.opacity-slider').within(() => {
        cy.get('[role="slider"]').should('have.attr', 'aria-valuenow', '100');
      });
    });
  });
});
