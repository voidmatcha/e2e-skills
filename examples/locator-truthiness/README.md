# Locator truthiness demo

This is a deliberate false green. Sign-in in `index.html` is broken on purpose: clicking **Sign in** never shows "Welcome back". The test in `tests/sign-in.spec.mjs` still passes, because `expect(page.getByText("Welcome back")).toBeTruthy()` checks that a Locator object exists, and a Locator always exists.

The fix is a web-first assertion that waits for the text on the page:

```js
await expect(page.getByText("Welcome back")).toBeVisible();
```

With that line the test fails, as it should until sign-in works.

![The P0 finding on this test and its fix](../../docs/assets/finding-locator-truthiness.png)

## Run

From this directory (Node.js 22+):

```bash
npm install
npx playwright install chromium
npm run test:e2e
```

The scanner reports the false green without running anything:

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.0 e2e-skills scan tests/ --format text
```
