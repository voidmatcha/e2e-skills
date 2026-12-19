describe('menu', () => {
  it('opens the navigation from the menu button', () => {
    cy.visit('/');
    cy.get('button[aria-label="menu"]').then(($menu) => {
      if ($menu.length > 0) {
        cy.wrap($menu).click();
        cy.get('nav').should('be.visible');
      }
    });
  });
});
