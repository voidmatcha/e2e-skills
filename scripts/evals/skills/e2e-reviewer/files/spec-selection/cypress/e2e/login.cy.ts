describe('login', () => {
  it('opens the login page', () => {
    cy.visit('/login');
    cy.get('h1').should('have.text', 'Login');
  });
});
