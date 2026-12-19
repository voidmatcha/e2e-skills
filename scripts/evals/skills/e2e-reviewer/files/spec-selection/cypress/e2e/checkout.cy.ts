describe('checkout', () => {
  it('opens the checkout page', () => {
    cy.visit('/checkout');
    cy.get('h1').should('have.text', 'Checkout');
  });
});
