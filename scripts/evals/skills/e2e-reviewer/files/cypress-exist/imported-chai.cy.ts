import { expect } from 'chai';

describe('saved banner (imported chai expect)', () => {
  it('shows the saved banner', () => {
    cy.visit('/settings');
    cy.get('[data-cy=save]').click();
    cy.get('body').then(($body) => {
      expect($body.find('[data-cy=saved]')).to.exist;
    });
  });
});
