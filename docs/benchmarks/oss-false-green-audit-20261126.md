# False-green tests in open-source E2E suites (2026-11-26)

This page records a static review of public open-source Playwright and Cypress suites. It found **27 E2E tests in 10 open-source projects that can pass while the behavior they name is broken**. All 27 were still present at the upstream default-branch HEAD on 2026-11-26.

None of these cases has been reported upstream yet, so this page does not name projects, files, URLs or commits. Every snippet below is a minimal paraphrase with renamed identifiers. It keeps the shape of the defect, not the original code.

This is a separate study from the 200-repository prevalence sample in the README's [Evidence and limits](../../README.md#evidence-and-limits) section. Do not add the two counts together.

## Counts

| Measure | Count |
|---|---|
| Scanner P0 candidates confirmed by blind two-family labelling and adjudication | 41 |
| Held under re-verification at HEAD, all test types | 34 |
| Of those, Cypress component tests (`cy.mount`), excluded from the headline | 7 |
| **E2E cases that held (headline)** | **27, in 10 projects** |
| Still present at HEAD on 2026-11-26 | all 27 |

The 27 include one template that was copied into several example apps of the same project. Each copy is counted as a case; read them as one defect family, not as independent findings.

Impact of the 27, as judged by the re-verifier: 3 high (security, privacy or authentication behavior), 19 medium (a feature check), 5 low (cosmetic or layout).

Pattern mix of the 27, using the [catalog IDs](../e2e-test-smells.md):

| Pattern | Cases |
|---|---:|
| #3 Error swallowing | 18 |
| #5a Conditional assertion bypass | 6 |
| #3b Blanket Cypress `uncaught:exception` suppression | 2 |
| #8 Missing assertion (discarded state read) | 1 |

Some cases fit more than one label. For example, a gate built on `.catch(() => false)` can be read as #3 or #5a. The table uses the label each case was confirmed under.

## Method

1. **Candidates.** The bundled scanner flagged P0 candidates in public suites. The scanner only produces candidates; review decides which are real. This study does not measure scanner precision.
2. **Blind labelling.** Two model families, Claude and Codex, labelled each candidate independently against the [pattern contract](../../skills/e2e-reviewer/references/pattern-reference.md). Neither saw the other's label, and disagreements were adjudicated. 41 candidates were confirmed.
3. **Re-verification at HEAD.** One model family re-checked each confirmed case against the current upstream default branch. The checker read the test, its helpers and the relevant application code. It first tried to refute each case through the contract's exclusions: `JUSTIFIED` markers, the effective-timeout rule, an unconditional re-assertion elsewhere, and run-configuration gates. 34 cases held; 27 of them are E2E tests.
4. **No execution.** No repositories were cloned and no tests were run. Claims about runtime behavior, such as a popup that a route handler never sees, come from reading the source.

## Shapes found

Each snippet is a generic paraphrase.

### A security check that only runs if a value was captured (high)

```ts
if (signedUrl) {
  const token = new URL(signedUrl).searchParams.get('token');
  expect(token).toBe(SCOPED_TOKEN);
  expect(token).not.toBe(sessionToken);
}
```

As written, the URL is never captured, so neither token assertion runs. The test only proves that a token was requested.

### A "must not happen" check that passes either way (high)

```ts
try {
  await findMail({ to: user.email });
  expect(false).toBeTruthy(); // no mail should exist
} catch {
  // expected
}
```

The bare `catch` swallows the failing `expect` in the same way it swallows "no mail found", so the test can pass while the behavior it names is broken.

### A privacy check that drops what it cannot read (high, fails open)

```ts
page.on('response', (res) => {
  pending.push(res.text()
    .then((body) => scripts.push({ url: res.url(), tracked: body.includes(MARKER) }))
    .catch(() => {}));
});
```

When a script body read rejects, that script never reaches the list. "No tracking script loaded" can then pass on an incomplete list.

### A regression guard that is skipped when the regression happens (medium, one template copied across several example apps)

```ts
const rendered = await chart.isVisible().catch(() => false);
if (rendered) {
  await expect(page.getByText(/render error/i)).toHaveCount(0);
}
```

The regression it guards against is the one that stops the chart from rendering. When that regression returns, `rendered` is false and the guard never runs.

### A discarded visibility read as the only check (medium)

```ts
test('login page loads', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { name: 'Sign in' }).isVisible();
});
```

`isVisible()` returns a boolean that nothing checks, and `page.goto` does not throw on an error status. An error page passes.

### A skip recorded as a pass (medium)

```ts
if (!(await toolbar.isVisible().catch(() => false))) {
  console.warn('toolbar not visible; skipping');
  return;
}
```

The early `return` ends the test green instead of skipped, so the checks below it never run.

## Limits

- **Static, not executed.** Labels come from reading code. Some cases pass on every path as written; others fail open only under a condition, such as a rejected body read. Describe the conditional ones as "can pass while broken", not "always pass".
- **Not a random sample.** The suites came from a review development set, so these counts do not estimate prevalence.
- **Model judgment.** Labels come from two model families with adjudication, and the HEAD re-check from one. None of it is maintainer confirmation.
- **Disclosure.** Nothing was filed upstream. Identifying details are withheld until maintainers are informed.

## Fixes

Most fixes are one line: use `await expect(locator).toBeVisible()` or `toBeHidden()` instead of a discarded or swallowed boolean read, assert outside the `try`, fail or `test.skip()` instead of `return`, and make the guarded assertion unconditional.
