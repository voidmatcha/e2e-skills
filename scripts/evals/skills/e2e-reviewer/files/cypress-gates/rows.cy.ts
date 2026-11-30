import { assertRowStatus, assertRowStatusAt } from './row-helpers';

describe('posts table', () => {
  it('publishing the second post marks it Published', () => {
    cy.visit('/posts');
    cy.get('[data-test=publish]').eq(1).click();
    assertRowStatus(0, 'Draft');
    assertRowStatus(1, 'Published');
  });

  it('publishing the second post marks it Published (eq)', () => {
    cy.visit('/posts');
    cy.get('[data-test=publish]').eq(1).click();
    assertRowStatusAt(1, 'Published');
  });
});
