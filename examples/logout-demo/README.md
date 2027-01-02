# Logout demo

A made-up payroll app with a deliberate bug: **Log out** clears the browser's cookie but never ends the session on the server. The test "logging out ends the session" passes, because it checks only the page and the message. A copy of the old cookie still opens the payslip.

![Split screen: the logout test passes while a copied cookie still opens the payslip, then three Vaultwarden cases, then the finding and the suggested test](../../docs/assets/logout-demo.gif)

This demo opens and closes the video; the three cases in between are from Vaultwarden.

## Run

From this directory (Node.js 22+):

```bash
npm install
npx playwright install chromium
npm run test:e2e
npm run test:reviewed
```

The first test run passes: a false green. The second fails, because the old cookie still opens the payslip.

Now fix the app. In `server.mjs`, add this line to the `/logout` branch, before the redirect:

```js
sessions.delete(sessionId);
```

`npm run test:reviewed` passes, and now a green result means the session has ended.

## Where the results come from

`reviewed/logout.spec.mjs` is the test that `e2e-reviewer` 3.12.0 suggested in one Claude Sonnet run on 2026-12-25, unchanged. The prompt was "Review my Playwright tests in tests/ with e2e-reviewer.", and the `reviewed/` folder and this README did not exist yet. Only the page styling in `server.mjs` has changed since. The review took 17 seconds and changed no files. Another run can word the finding differently.

The same kind of gap was in a real project: [slink #261](https://github.com/andrii-kryvoviaz/slink/pull/261), merged.
