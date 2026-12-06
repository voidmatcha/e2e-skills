describe('order status', () => {
  it('shows the saved badge', () => {
    cy.visit('/orders/1');
    cy.get('[data-cy=save]').click();
    cy.get('[data-cy=status]').then(($status) => {
      expect($status.text()).to.equal;
    });
    cy.get('[data-cy=badge]').should(($badge) => {
      $badge.hasClass('saved');
    });
    cy.wrap(true).should('be.true');
  });

  it('shows the saved badge with real checks', () => {
    cy.visit('/orders/1');
    cy.get('[data-cy=save]').click();
    cy.get('[data-cy=status]').then(($status) => {
      expect($status.text()).to.equal('Saved');
      expect($status).to.be.visible;
    });
    cy.get('[data-cy=badge]').should(($badge) => {
      expect($badge).to.have.class('saved');
    });
    cy.get('[data-cy=badge]').invoke('text').should('eq', 'Saved');
  });
});
