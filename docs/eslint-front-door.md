# ESLint as the Front Door for False-Green Detection

Published ESLint plugins catch part of the mechanical false greens at the lowest cost: they run on every commit, in the editor, with no model in the loop. `e2e-skills` treats them as the first detection layer, not a competitor. The bundled scanner covers the shapes ESLint misses, and `e2e-reviewer` then judges every candidate. Making a confirmed test fail on purpose is a separate, optional and experimental step; a routine review does not run it.

```
detect:  ESLint (every commit)  +  e2e-skills scan (bundled as scan.sh in the reviewer skill; what ESLint misses)
judge:   e2e-reviewer reads intent and context, confirms or rejects each candidate
prove:   optional, experimental, outside a routine review: flip the assertion
         or break the feature in a disposable copy, and watch the test fail
```

The prove step is not part of a routine review. `e2e-reviewer` stays static and runs no probe unless you explicitly ask for one; the [experimental runtime proof](../skills/e2e-reviewer/references/runtime-probes.md) procedure then needs a trusted checkout and approval of the exact commands, and its benefit over static review is unproven.

Detection is the cheap part. A hand-written ESLint config that copies the scanner's syntactic triggers reached 33 of 34 confirmed false greens in our baseline (unpublished local measurement, 2026-11-26), but it also fired on 82 of 124 look-alike candidates that were correct. Deciding which hits are real is the work the review does, and no lint configuration replaces it.

## Is there a linter for Playwright or Cypress tests that always pass?

Yes: start with `eslint-plugin-playwright` or `eslint-plugin-cypress`, then add the `e2e-skills` scanner for always-pass shapes that none of the plugin rules we tested reported (`eslint-plugin-playwright` 2.12.2, `eslint-plugin-cypress` 7.2.0, `eslint-plugin-jest` 29.17.1; see [Measured numbers](#measured-numbers)). For Playwright, the recommended preset already reports a missing `await` on web-first assertions (`missing-playwright-await`), assertions on a Locator that can never fail (`no-unnecessary-assertions`), `expect` behind an `if` (`no-conditional-expect`), tests with no assertion (`expect-expect`) and `test.only` (`no-focused-test`). An unawaited action such as `page.click()` or `locator.click()` is reported when you turn on the rule's `includePageLocatorMethods: true` option ([rule docs for 2.12.2](https://github.com/mskelton/eslint-plugin-playwright/blob/v2.12.2/docs/rules/missing-playwright-await.md)); the type-aware `@typescript-eslint/no-floating-promises` also catches it and any other unawaited promise. `eslint-plugin-cypress` has far fewer of these rules, so on Cypress the scanner does more of the work.

```diff
- expect(page.getByText('Saved')).toBeVisible();      // missing-playwright-await
- expect(page.getByText('Saved')).toBeTruthy();       // no-unnecessary-assertions
+ await expect(page.getByText('Saved')).toBeVisible();
```

The scanner adds swallowed Cypress `fail` and `uncaught:exception` handlers, value-returning fallbacks such as `.isVisible().catch(() => false)`, and assertions hidden in page objects and helpers, which the test-body rules do not inspect ([full split below](#what-eslint-misses-and-the-scanner-covers)). It runs without installing your project's packages:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan tests/e2e --format text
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

Some shapes get past every published rule we tried and scanner 3.8.0: a dropped state check such as an unused `isVisible()` or `isDisabled()` result, and `should('contain', '')` on Cypress, which matches any text. The scanner 3.9.0 candidate reports both, but it was built after seeing these rows (see below). Semantic review is the remaining layer that can catch them, but it is not guaranteed to.

## Measured numbers

All counts come from two internal runs on 2026-11-26 (unpublished local measurements; the rows and lint outputs are not published) with `eslint-plugin-playwright` 2.12.2, `eslint-plugin-cypress` 7.2.0, `eslint-plugin-jest` 29.17.1, ESLint 10.15.0, and `typescript-eslint` 8.74.0. The measured ESLint config ("config C") is close to the snippets above but leaves out the rest of the recommended presets. On Playwright it ran 15 plugin rules: `no-conditional-expect`, `no-conditional-in-test`, `missing-playwright-await`, `valid-expect`, `valid-expect-in-promise`, `expect-expect`, `no-useless-not`, `no-useless-await`, `no-wait-for-timeout`, `prefer-web-first-assertions`, `no-standalone-expect`, `no-unnecessary-assertions`, `no-unused-locators`, `prefer-ending-with-an-expect`, and `no-test-return-statement`. On Cypress it ran `no-unnecessary-waiting`, `unsafe-to-chain-command`, `no-assigning-return-values`, `no-async-tests`, `no-async-before`, and `no-unnecessary-assertions`, plus the three borrowed jest rules. Both added the five core and `@typescript-eslint` rules from the Playwright snippet; the first run also added the type-aware `no-floating-promises`, `no-misused-promises`, `await-thenable`, and `no-unnecessary-condition`. It did not include `no-focused-test`.

**Baseline: 34 re-verified false greens from public repositories.**

| Config | Caught |
| --- | --- |
| Recommended presets (Playwright and Cypress combined) | 7/34 (21%) |
| Config C | 15/34 (44%) |

By pattern, config C caught `#5a` 10/11, `#8b` 1/1, `#3` 4/18, and `#3b` 0/4. Type information changed nothing: config C with and without types caught the same 15 cases, because every flagged promise in the set was awaited or `.catch`-handled. On 124 look-alike scanner candidates that a reviewer had judged correct, config C fired on 41 (33%), so a lint hit is not a verdict either.

**Out-of-sample: 134 rows mined from fix commits (45 false greens; 89 correct rows: 47 post-fix versions, 40 similar correct code, and 2 relabeled rows), untyped config C.** A row counts as caught when a diagnostic lands within two lines of it.

| | Config C | Scanner 3.8.0 | Either |
| --- | --- | --- | --- |
| All 45 false greens | 27/45 | 29/45 | 38/45 |
| 34 false greens excluding `.only` | 25/34 | 18/34 | 27/34 |
| 11 `.only` leftovers (all Cypress) | 2/11 | 11/11 | 11/11 |
| 5 Cypress assertion-level false greens (including one fail handler) | 0/5 | 1/5 | 1/5 |
| Fired on 89 correct rows (within two lines) | 11/89 | 15/89 | 24/89 |
| Fired on 89 correct rows (exact line) | 10/89 | 8/89 | not computed |

ESLint was stronger on Playwright assertion mechanics (25 of 29 Playwright false greens, against 17 for scanner 3.8.0). The scanner reached all 11 Cypress `.only` leftovers, against 2 for config C, and only the scanner reached the Cypress fail handler. Seven false greens were missed by both.

Two later results on the same rows are in-sample, so they are not added to the table. The scanner 3.9.0 candidate (commit `7200731e`) caught 40/45 false greens (29/34 excluding `.only`) and still fired on 8/89 correct rows on the exact line and 15/89 within two lines, but its new checks were written for five shapes found in this set. The added Cypress rules were also chosen after seeing these rows: `mocha/no-exclusive-tests` caught all 11 `.only` leftovers and fired on the one relabeled row, and the two `chai-expect` rules caught both bare Cypress `expect(...)` rows. Neither result is out-of-sample evidence, and no combined total is claimed for them.

**Caveats.**

- The out-of-sample rows were mined from fix commits, so they favor defects someone already noticed. They may favor lint-visible shapes over the false greens still sitting in a suite; this was not measured.
- All 11 `.only` rows came from Cypress suites. `eslint-plugin-cypress` has no focused-test rule, and config C reached 2 of them only indirectly, through `jest/expect-expect` on a nearby line. The Playwright snippet's `no-focused-test` would not have changed that, and it was not measured.
- Two out-of-sample labels were amended after measurement, both from false green to correct. A1: a `.only` in a spec with a single test, because focusing the only test skips nothing. A2: a discarded `isVisible()` followed unconditionally by `fill()` on the same locator, because `fill()` waits for the element and fails if it is missing, so the dropped check hides nothing. The table uses the amended labels (v2); before the amendments the counts were 47 false greens and 87 correct rows.
- Both sets are small. Read the rates as direction, not as a benchmark of either plugin.
- Applying jest rules to Cypress files is not how Cypress projects normally lint. Without them, config C caught 9/34 in the baseline.
- Detection counts are not precision. Every lint hit and every scanner candidate still goes through review before it is reported as a finding.
