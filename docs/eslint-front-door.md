# ESLint for Playwright and Cypress tests that always pass

ESLint plugins catch part of the tests that can never fail, at the lowest cost: on every commit, in the editor, without a model. Use them first. The `e2e-skills` scanner covers shapes they miss, and [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md) judges whether a test checks what its title promises, which no linter can decide.

## Is there a linter for Playwright or Cypress tests that always pass?

Yes: start with `eslint-plugin-playwright` or `eslint-plugin-cypress`, then add the `e2e-skills` scanner for always-pass shapes that none of the plugin rules we tested reported (`eslint-plugin-playwright` 2.12.2, `eslint-plugin-cypress` 7.2.0, `eslint-plugin-jest` 29.17.1; see [Measured numbers](#measured-numbers)). For Playwright, the recommended preset already reports a missing `await` on web-first assertions (`missing-playwright-await`), assertions on a Locator that can never fail (`no-unnecessary-assertions`), `expect` behind an `if` (`no-conditional-expect`), tests with no assertion (`expect-expect`) and `test.only` (`no-focused-test`). An unawaited action such as `page.click()` or `locator.click()` is reported when you turn on the rule's `includePageLocatorMethods: true` option ([rule docs for 2.12.2](https://github.com/mskelton/eslint-plugin-playwright/blob/v2.12.2/docs/rules/missing-playwright-await.md)); the type-aware `@typescript-eslint/no-floating-promises` also catches it and any other unawaited promise. `eslint-plugin-cypress` has far fewer of these rules, so on Cypress the scanner does more of the work.

```diff
- expect(page.getByText('Saved')).toBeVisible();      // missing-playwright-await
- expect(page.getByText('Saved')).toBeTruthy();       // no-unnecessary-assertions
+ await expect(page.getByText('Saved')).toBeVisible();
```

The scanner adds swallowed Cypress `fail` and `uncaught:exception` handlers, value-returning fallbacks such as `.isVisible().catch(() => false)`, and assertions hidden in page objects and helpers, which the test-body rules do not inspect ([full split below](#what-eslint-misses-and-the-scanner-covers)). It runs without installing your project's packages:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.1 e2e-skills scan tests/e2e --format text
```

Neither tool can tell whether a test checks the outcome its title promises; that takes a code review, by a person or with [`e2e-reviewer`](../skills/e2e-reviewer/SKILL.md), or a [deliberate break](do-my-e2e-tests-catch-bugs.md).

## Recommended Playwright config

This flat config adds the silent-pass rules and two core rules on top of `eslint-plugin-playwright`'s recommended preset. The `files` glob is an example; point it at your E2E directory.

```js
// eslint.config.mjs
import playwright from 'eslint-plugin-playwright';
import tseslint from 'typescript-eslint';

export default [
  {
    ...playwright.configs['flat/recommended'],
    files: ['e2e/**/*.{ts,js}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { ...playwright.configs['flat/recommended'].plugins, '@typescript-eslint': tseslint.plugin },
    rules: {
      ...playwright.configs['flat/recommended'].rules,
      // Silent-pass rules. Most ship in recommended; these two do not.
      'playwright/prefer-ending-with-an-expect': 'warn',
      'playwright/no-test-return-statement': 'warn',
      // Swallowed errors. no-empty-function also flags `.catch(() => {})`, but it is a
      // style rule and fires just as often on harmless cleanup catches.
      'no-empty': ['error', { allowEmptyCatch: false }],
      'no-useless-catch': 'error',
      '@typescript-eslint/no-empty-function': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { caughtErrors: 'all' }],
      '@typescript-eslint/no-unused-expressions': 'warn',
      // Type-aware: an unawaited non-matcher promise (#16).
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
];
```

`playwright/no-focused-test` and `playwright/prefer-web-first-assertions` are part of the recommended preset (checked against `eslint-plugin-playwright` 2.12.2), so `test.only` and `expect(locator.isVisible()).toBeTruthy()` are caught here as well. The type-aware rules need a `tsconfig.json` that covers the E2E files; drop `parserOptions.projectService` and the two type-aware rules (`no-floating-promises`, `no-misused-promises`) if the project has none. A Cucumber-style suite whose steps are `Given`/`When`/`Then` must also set `settings.playwright.globalAliases` (for example `{ test: ['Given', 'When', 'Then'] }`), or the conditional rules treat each step as code outside a test and stay silent.

## Cypress: what exists and its limits

`eslint-plugin-cypress` targets command-chain misuse (`no-unnecessary-waiting`, `unsafe-to-chain-command`, `no-assigning-return-values`, `no-async-tests`). It ships no rule for conditional assertions, for tests without assertions, for focused tests, or for an `uncaught:exception` handler that returns `false`. Alone it caught none of the 10 confirmed Cypress false greens in our baseline.

Other published plugins fill part of that gap:

- `mocha/no-exclusive-tests` (`eslint-plugin-mocha` 11.2.0) reports `it.only` and `describe.only`. The `eslint-plugin-cypress` maintainers point to it instead of adding a focus rule.
- `chai-expect/missing-assertion` and `chai-expect/no-inner-compare` (`eslint-plugin-chai-expect` 4.1.1) report a bare `expect(...)` with no assertion and a comparison computed inside `expect(...)`.
- In our measurements, the plain-ESLint conditional coverage on Cypress came from borrowing `eslint-plugin-jest` rules for Cypress files. That is not a standard Cypress setup, and it reached the conditional-assertion cases only.

A Cypress config that combines them:

```js
import chaiExpect from 'eslint-plugin-chai-expect';
import cypress from 'eslint-plugin-cypress';
import jest from 'eslint-plugin-jest';
import mocha from 'eslint-plugin-mocha';

export default [
  { ...cypress.configs.recommended, files: ['cypress/**/*.{ts,js,tsx,jsx}'] },
  {
    files: ['cypress/**/*.{ts,js,tsx,jsx}'],
    plugins: { cypress, jest, mocha, 'chai-expect': chaiExpect },
    rules: {
      'cypress/no-async-before': 'error',
      'cypress/no-unnecessary-assertions': 'error',
      'mocha/no-exclusive-tests': 'error',
      'chai-expect/missing-assertion': 'error',
      'chai-expect/no-inner-compare': 'error',
      'jest/no-conditional-expect': 'warn',
      'jest/no-conditional-in-test': 'warn',
      'jest/expect-expect': ['warn', { assertFunctionNames: ['expect', 'assert', 'cy.**.should', 'cy.**.and', '**.should'] }],
    },
  },
];
```

On Cypress, run the scanner and the review regardless of lint status.

## What ESLint catches

- Unawaited web-first assertions (`missing-playwright-await`).
- Truthiness checks on a Locator (`no-unnecessary-assertions`) and on a Promise such as `expect(locator.isVisible()).toBeTruthy()` (`prefer-web-first-assertions`). On `expect(await locator).toBeTruthy()` only `no-useless-await` fires, which points at the `await` rather than the assertion.
- A matcher read but never called, and an `expect()` with no matcher (`valid-expect`).
- Assertions behind an `if` inside a test body (`no-conditional-in-test`, `no-conditional-expect`), pattern `#5a`.
- A test with no assertion at all (`expect-expect`). It reports the test, not the discarded `isVisible()` that should have been an assertion.
- An empty `catch {}` block (`no-empty`) and an empty `.catch(() => {})` callback (`no-empty-function`, noisy).
- `test.only` in Playwright (`no-focused-test`, in the recommended preset) and `it.only`/`describe.only` in Cypress (`mocha/no-exclusive-tests`).
- A bare Cypress `expect(...)` with no assertion, or with the comparison inside it (`chai-expect/missing-assertion`, `chai-expect/no-inner-compare`).

## What ESLint misses and the scanner covers

- **`.only` leftovers in projects without a focus rule**: `eslint-plugin-cypress` alone has none, and a Playwright config without the recommended preset has none. The scanner reports `#7` on both frameworks and never lets it be suppressed.
- **Swallowed Cypress failures**: `cy.on('fail', ...)` or `uncaught:exception` handlers that return `false` or never rethrow (`#3b`). No rule in `eslint-plugin-cypress`, `eslint-plugin-jest`, or core ESLint targets them.
- **Value-returning fallbacks**: `.isVisible().catch(() => false)` or `.waitFor().then(() => true).catch(() => false)` (`#3`). `no-empty` only sees empty blocks, and `no-conditional-expect` needs an `expect` inside the chain.
- **Code outside a test body**: conditional assertions and `try`/`catch` around `expect` in page objects, helpers, and support files. The conditional rules only look inside `test()`/`it()` callbacks.
- **A `catch` block that holds only a comment**: `no-empty` accepts a comment as content.

## Measured numbers

Measured on 2026-11-26 on 45 false greens and 89 correct lines taken from fix commits in public repositories, with a config close to the ones above. The rows themselves are not published.

| | ESLint config | Scanner 3.8.0 | Either |
| --- | --- | --- | --- |
| All 45 false greens | 27 | 29 | 38 |
| 34 without `.only` | 25 | 18 | 27 |
| 89 correct lines also flagged (within two lines) | 11 | 15 | 24 |

- ESLint was stronger on Playwright assertion mistakes, the scanner on Cypress. Seven false greens were missed by both.
- On an earlier set of 34 cases, the recommended presets alone caught 7 and the fuller config 15.
- Both sets are small and come from bugs someone already noticed, so read them as direction, not as a benchmark of a plugin. A lint hit is not a verdict: it still needs a review.

The full setup, amended labels and per-pattern counts are in the [3.11.0 version of this page](https://github.com/voidmatcha/e2e-skills/blob/v3.11.0/docs/eslint-front-door.md#measured-numbers).
