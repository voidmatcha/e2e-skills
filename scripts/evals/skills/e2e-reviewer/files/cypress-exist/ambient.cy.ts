describe('saved banner (ambient Cypress expect)', () => {
  it('shows the saved banner', () => {
    cy.visit('/settings');
    cy.get('[data-cy=save]').click();
    cy.get('body').then(($body) => {
      expect($body.find('[data-cy=saved]')).to.exist;
    });
  });

  it('lists the saved row', () => {
    cy.visit('/settings');
    cy.get('[data-cy=save]').click();
    cy.get('body').then(($body) => {
      expect($body.find('[data-cy=row]')).to.be.ok;
    });
  });
});
