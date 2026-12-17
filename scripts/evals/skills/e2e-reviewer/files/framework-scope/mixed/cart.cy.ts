describe('cart', () => {
  it('adds an item to the cart', () => {
    cy.intercept('POST', '/api/cart').as('addToCart');
    cy.visit('/products/42');
    cy.contains('button', 'Add to cart').click();
    cy.wait('@addToCart').its('response.statusCode').should('eq', 201);
    cy.get('[data-testid=cart-count]').should('have.text', '1');
  });
});
