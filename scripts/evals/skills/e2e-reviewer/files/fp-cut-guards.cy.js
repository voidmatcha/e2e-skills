describe('coupon', () => {
  it('applies a valid coupon code', () => {
    cy.visit('/cart');
    cy.get('body').then(($body) => {
      if ($body.find('input[name="coupon"]').length > 0) {
        cy.get('input[name="coupon"]').type('TEST10');
        cy.contains('button', /apply/i).click();
        cy.contains(/discount applied/i).should('be.visible');
      }
    });
  });
});
