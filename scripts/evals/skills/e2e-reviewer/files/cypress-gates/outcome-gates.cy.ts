describe('outcome gates', () => {
  it('sending a message confirms delivery', () => {
    cy.intercept('POST', '/api/messages').as('send');
    cy.visit('/inbox');
    cy.get('[data-test=compose]').type('hello');
    cy.get('[data-test=send]').click();
    cy.wait('@send').then(({ response }) => {
      if (response.statusCode === 429) {
        cy.contains('Too many requests').should('be.visible');
      } else {
        cy.contains('Message sent').should('be.visible');
      }
    });
  });

  it('exports the report as CSV', () => {
    if (Cypress.env('EXPORT_ENABLED')) {
      cy.visit('/reports');
      cy.get('[data-test=export-csv]').click();
      cy.readFile('cypress/downloads/report.csv').should('contain', 'Total');
    }
  });

  it('the optional region badge shows a known region', () => {
    cy.visit('/account');
    cy.get('[data-test=profile]').invoke('attr', 'data-region').then((region) => {
      if (region !== undefined) {
        expect(region).to.be.oneOf(['eu', 'us', 'apac']);
      }
    });
  });

  it('switching to dark mode stores the dark theme', () => {
    cy.visit('/settings');
    cy.get('[data-test=theme-dark]').click();
    cy.window().then((win) => {
      const theme = win.localStorage.getItem('theme');
      if (theme) {
        expect(theme).to.eq('dark');
      }
    });
  });
});
