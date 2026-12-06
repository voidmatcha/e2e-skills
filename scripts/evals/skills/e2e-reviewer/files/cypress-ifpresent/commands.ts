Cypress.Commands.add('ifPresent', (selector: string, fn: () => void) => {
  cy.get('body').then(($body) => {
    if ($body.find(selector).length) {
      fn();
    }
  });
});

Cypress.Commands.add('whenPresent', (selector: string, fn: () => void) => {
  cy.get('body').then(($body) => {
    if ($body.find(selector).length) {
      fn();
    } else {
      throw new Error(`expected ${selector} to be present`);
    }
  });
});
