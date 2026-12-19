describe('smoke', () => {
  it('serves the home page', () => {
    cy.visit('/');
    cy.get('h1').should('have.text', 'Home');
  });
});
