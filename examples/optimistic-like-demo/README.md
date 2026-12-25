# Green Isn’t Proof — Optimistic Like demo

The heart fills and the count rises to 129 before the server saves anything. Can your test tell a missing request from a rejected one?

The static scanner reads the same test files in all three states. Run the browser checks below to see what the tests actually catch. A request shows an attempt. A 200 response shows the server accepted it. Reloading checks what this in-memory server returns during the same session.

![A refactor drops the POST /api/like call: the screen-only test passes and the request-aware test fails](../../docs/assets/demo-short.gif)

## Run

From this directory (Node 20.19+ or 22.12+):

```bash
npm ci
npx playwright install chromium
npm run test:e2e
```

`npm start` serves the app at `http://127.0.0.1:4173`. The server keeps the like in memory. `POST /api/reset` clears it, and `POST /api/fail-next` makes the next `POST /api/like` return HTTP 500.

## Tests

| File | What it checks |
|---|---|
| `tests/like-shows-liked.spec.mjs` | UI only: heart, count, status text. Intentionally weak. |
| `tests/like-sends-post.spec.mjs` | Waits for the `POST /api/like` request, then checks the UI. |
| `tests/like-response.spec.mjs` | Success path: waits for a 200 response, then checks the UI. |
| `tests/like-rejected.spec.mjs` | Rejection path: a 500 response must roll back `aria-pressed` and the count and show an error. A retry must clear the error and survive a reload. A rejected repeat like must preserve the saved like. |

## Faults

Each script edits only `src/LikeButton.jsx`, is idempotent, and refuses to run if the source does not match what it expects.

- Fault 1, `./break-post.sh`: removes `await postLike()`, so no request is sent.
- Fault 2, `./break.sh`: removes only `setLiked(previousLiked)`. The error message still appears.

| State | Expected result |
|---|---|
| Normal | All 5 tests pass. |
| Fault 1 (POST removed) | The UI-only test passes. `like-sends-post` fails waiting for the POST (`page.waitForRequest` timeout). The success and rejection checks also fail because the save never starts. |
| Fault 2 (rollback removed) | The success-path tests pass. The rollback test fails at `aria-pressed` (expected `false`, received `true`). |

## Try both faults

Run each block separately after the healthy run above. The request check should fail in the first block. Only the initially unliked rollback case should fail in the second. Restore the app before trying the next fault.

```bash
./break-post.sh
npx playwright test like-shows-liked.spec.mjs like-sends-post.spec.mjs
./break-post.sh restore
npm run test:e2e
```

```bash
./break.sh
npx playwright test like-response.spec.mjs like-rejected.spec.mjs
./break.sh restore
npm run test:e2e
```

For a manual check, start the app with `npm start` in a separate session after the tests stop. With the first fault applied and a fresh server, click Like and inspect the Network panel. The heart fills without a POST. Reload and the count returns to 128. Restore the app when finished.

On your next PR, ask `e2e-reviewer` to identify the assertion that would fail for each outcome and to mark anything it cannot verify. Keep the changed specs and the server behavior in scope.

## The rollback case, step by step

A success-path test of an optimistic update can stay green when the rollback is deleted, because it never makes the server reject the request. Check it in four steps:

1. **State the behavior.** When `POST /api/like` fails, the heart, the count and `aria-pressed` roll back and an error appears.
2. **Verify a healthy baseline.** `npm run test:e2e`: all 5 tests pass. Repeat with `npx playwright test --repeat-each=3`; a test that is not stable here cannot count as a detector.
3. **Inject one targeted fault.** `./break.sh`, then `npm run test:e2e`. `like-response.spec.mjs` (success path only) stays green. `like-rejected.spec.mjs` fails at its `rolls back rejected like` assertion: expected `aria-pressed` `false`, received `true`. Only a failure at that assertion counts; a setup error, timeout or flaky run does not.
4. **Restore and retry.** Run `./restore.sh` and repeat the suite. The rejection test holds the first write until it sees 129 likes and a disabled button. It forwards the request to the demo server, checks the 500 response and verifies that the UI and server agree. Retrying must clear the error and save the like across a reload.

The second rejection test starts at 129 likes. A repair that always calls `setLiked(false)` would pass the first rejection case and erase the saved like from the screen in the second. Restore the previous value instead.

## Restore

```bash
./restore.sh
```

This restores both faults and is safe to run in any state. `./break-post.sh restore` and `./break.sh restore` undo one fault each.

## Media

`public/media/waterfall.mp4` and `waterfall-poster.jpg` are an 8-second excerpt, scaled to 540x960 without sound, of [Waterfall in Huascarán National Park - Peru](https://commons.wikimedia.org/wiki/File:Waterfall_in_Huascar%C3%A1n_National_Park_-_Peru.webm) by CorraleH, published on Wikimedia Commons under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The user name, place and caption in the app are made up.
