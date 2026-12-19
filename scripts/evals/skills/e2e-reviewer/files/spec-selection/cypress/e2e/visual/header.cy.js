describe('header', () => {
  it('matches the header snapshot', () => {
    cy.visit('/');
    cy.get('header').matchImageSnapshot('header');
  });
});
