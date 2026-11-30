export function assertRowStatus(index: number, status: string) {
  cy.get('[data-test=row]').each(($row, i) => {
    if (i === index) {
      cy.wrap($row).should('contain.text', status);
    }
  });
}

export function assertRowStatusAt(index: number, status: string) {
  cy.get('[data-test=row]').eq(index).should('contain.text', status);
}
