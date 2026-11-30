describe('cart', () => {
  it('shows the added item', () => {
    cy.visit('/cart');
    cy.get('[data-test=cart-item]').should('have.length', 1);
  });
});
