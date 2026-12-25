# False-green casebook: ten Playwright and Cypress tests that passed while broken

A **false-green test** is an end-to-end test that passes even when the behavior it names is broken. This casebook collects ten shapes of it, each taken from a merged upstream pull request that came out of an `e2e-reviewer` review. Every snippet is quoted from the merged diff; context lines are trimmed, `...` marks skipped lines, and nothing else is changed. The catalog IDs (`#4`, `#8` and so on) refer to the [24-pattern catalog](e2e-test-smells.md).

Each heading is a question people ask about the shape, answered in its first sentence with the merged fix linked. These are self-selected cases, not a sample: they show what the shapes look like in real suites, not how often they occur. For prevalence and catch rates, see [Evidence and limits](benchmarks/false-green-evidence-20261127.md). The [contribution ledger](roadmap.md#merged) has one line per merged pull request.

## 1. Why does `expect(locator).toBeTruthy()` always pass?

Because it checks the Locator object, not the page: `page.locator()` returns a Locator whether or not anything matches, and an object is always truthy (fixed in [carbon-design-system/carbon#22564](https://github.com/carbon-design-system/carbon/pull/22564)). Catalog `#4`.

```diff
-    expect(page.locator('.cds--progress-step--complete')).toBeTruthy();
+    await expect(page.locator('.cds--progress-step--complete')).toBeVisible();
```

**In detail.** `page.locator()` returns a Locator object at once, whether or not any element matches. An object is always truthy, so the step could be missing or never complete and the check would still pass. The same shape appeared in [calcom/cal.diy#28486](https://github.com/calcom/cal.diy/pull/28486) as `await expect(page.getByTestId("away-emoji")).toBeTruthy();`: the `await` does not help, because `toBeTruthy()` is a plain value matcher.

## 2. Why do `toBeDefined()` and `not.toBeNull()` on a Locator always pass?

Because a Locator is never `undefined` or `null`, so both matchers pass whether or not the element exists (fixed in [voxel51/fiftyone#7851](https://github.com/voxel51/fiftyone/pull/7851) and [rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/pull/10557)). Catalog `#4`.

```diff
-    expect(this.svp.nameError()).toBeDefined();
+    await expect(this.svp.nameError()).toBeVisible();
```

[rancher-sandbox/rancher-desktop#10557](https://github.com/rancher-sandbox/rancher-desktop/pull/10557) (merged)

```diff
-    expect(wslIntegrationList.getByText('alpha')).not.toBeNull();
+    await expect(wslPage.wslIntegrations.getByText('alpha')).toBeVisible({ timeout: 10_000 });
```

**In detail.** A Locator is never `undefined` and never `null`. The FiftyOne helper was meant to prove that a duplicate saved-view name shows an error; it proved only that a Locator had been built. [mui/mui-x#22982](https://github.com/mui/mui-x/pull/22982) had the Chai form of the same check: `expect(page.getByText('1/31/2025, 4:05:00 PM')).not.to.equal(null);`.

## 3. Why does `expect(button.isDisabled()).toBeTruthy()` pass while the button is enabled?

Because without `await`, `isDisabled()` returns a Promise, and a Promise object is truthy whatever it resolves to (fixed in [TryGhost/Ghost#28712](https://github.com/TryGhost/Ghost/pull/28712)). Catalog `#4`.

```diff
-        mockedApi.setDelay(100); // give time for disabled state
-        expect(likeButton.isDisabled()).toBeTruthy();
+        mockedApi.setDelay(1000); // delay the request so the disabled window is observable while it is in flight
+        await expect(likeButton).toBeDisabled();
```

**In detail.** Without `await`, `likeButton.isDisabled()` is a Promise, and a Promise object is truthy whatever it later resolves to. The like button could stay enabled during the request and the test would pass. [calcom/cal.diy#28486](https://github.com/calcom/cal.diy/pull/28486) fixed the same shape: `expect(editButton.isDisabled()).toBeTruthy();`.

## 4. Why does `await locator.isVisible();` on its own line check nothing?

Because `isVisible()` returns a boolean at once and never throws, so a result nobody reads checks nothing (fixed in [storybookjs/storybook#34141](https://github.com/storybookjs/storybook/pull/34141) and [strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630)). Catalog `#8`.

```diff
-    await interactionsRow.first().isVisible();
+    await expect(interactionsRow.first()).toBeVisible();
```

[strapi/strapi#26630](https://github.com/strapi/strapi/pull/26630) (merged)

```diff
-    await page.getByLabel('sku').isHidden();
+    await expect(page.getByLabel('sku')).toBeHidden();
```

**In detail.** `isVisible()`, `isHidden()` and `isEnabled()` return a boolean immediately and never throw for a wrong state. With the boolean discarded, the line is a read, not a check. The same shape was fixed in [QwikDev/qwik#8777](https://github.com/QwikDev/qwik/pull/8777) and [element-hq/element-web#32801](https://github.com/element-hq/element-web/pull/32801) (`await page.getByText("Saved").isVisible();`).

## 5. Why does `expect(await page.isVisible(...))` without a matcher always pass?

Because `expect(value)` only wraps a value; nothing is checked until a matcher such as `toBe(true)` is called (fixed in [coder/code-server#7845](https://github.com/coder/code-server/pull/7845)). Catalog `#8`.

```diff
-    expect(await codeServerPage.page.isVisible("text=Incorrect password"))
+    await expect(codeServerPage.page.locator("text=Incorrect password")).toBeVisible()
```

**In detail.** `expect(value)` only wraps a value; nothing is checked until a matcher such as `toBe(true)` is called. The login tests for a wrong password and for rate limiting could pass with no error shown at all.

## 6. Why does `await page.getByText(...)` on its own check nothing?

Because awaiting a Locator does not query the page, so the line finishes the same way whether the text is there or not (fixed in [coder/code-server#7845](https://github.com/coder/code-server/pull/7845)). Catalog `#8`.

```diff
-    await codeServerPage.page.getByText(`Info: proxyUri: ${normalizedAddress}/proxy/{{port}}/`)
+    await expect(codeServerPage.page.getByText(`Info: proxyUri: ${normalizedAddress}/proxy/{{port}}/`)).toBeVisible()
```

**In detail.** Awaiting a Locator does not query the page. The line looks like a check for the proxy URI message, but it finishes the same way whether the message is there or not.

## 7. Why does `expect(await locator.getAttribute(name)).toBeDefined()` pass when the attribute is missing?

Because `getAttribute()` returns `null` for a missing attribute, and `toBeDefined()` fails only on `undefined` (fixed in [QwikDev/qwik#8777](https://github.com/QwikDev/qwik/pull/8777)). Catalog `#4`.

```diff
-    await expect(await input.getAttribute('prevented')).toBeDefined();
+    await expect(input).toHaveAttribute('prevented', 'true');
```

**In detail.** `getAttribute()` returns `null` when the attribute is absent, and `null` is defined. `toBeDefined()` fails only on `undefined`, so the test could not tell a prevented event from one that went through.

## 8. Why does an assertion inside `if ((await locator.count()) > 0)` let a broken page pass?

Because the check runs only when the element is already there, so the missing-element regression the test should catch skips it (fixed in [apache/zeppelin#5180](https://github.com/apache/zeppelin/pull/5180) and [valor-software/ngx-bootstrap#6854](https://github.com/valor-software/ngx-bootstrap/pull/6854)). Catalog `#5`.

```diff
-      if ((await docLinks.count()) > 0) {
-        await expect(docLinks).toBeVisible();
-      }
```

[valor-software/ngx-bootstrap#6854](https://github.com/valor-software/ngx-bootstrap/pull/6854) (merged)

```diff
-    const tabs = page.locator('.nav-item');
-    const tabCount = await tabs.count();
-    
-    if (tabCount > 0) {
-      // Tabs should be visible and clickable
-      expect(await tabs.first().isVisible()).toBe(true);
```

**In detail.** The assertion runs only when the element is already there. When the links or tabs are missing, which is exactly the regression the test should catch, the `if` skips the check and the test passes. The ngx-bootstrap fix replaced the spec with ordered, unguarded assertions on tab text, selection and keyboard focus, and moved it to where CI runs it.

## 9. Why does `.isVisible().catch(() => false)` turn a failure into a pass?

Because the catch turns any error into `false`, and the `if` that reads it then skips the whole scenario (fixed in [apache/zeppelin#5180](https://github.com/apache/zeppelin/pull/5180)). Catalogs `#3` and `#5`.

```diff
-      const noteExists = await page
-        .locator('.node .file')
-        .first()
-        .isVisible()
-        .catch(() => false);
...
-      if (noteExists) {
-        const firstNote = page.locator('.node .file').first();
-        await firstNote.hover();
```

**In detail.** The `.catch(() => false)` turns any error into "no note", and the `if` then skips the whole scenario. A broken note list made the tooltip test pass instead of fail. The fix creates a known note and asserts each tooltip directly.

## 10. How can a committed `it.only` hide other tests from CI?

Because `.only` tells the runner to skip every other test in the file; in one suite a committed `it.only` kept eight tests out of CI for seven months (fixed in [coder/code-server#7845](https://github.com/coder/code-server/pull/7845)). Catalog `#7`.

```diff
-  it.only("should change to expired when not active", async () => {
+  it("should change to expired when not active", async () => {
```

**In detail.** `.only` tells the runner to skip every other test in the file. The committed `it.only` kept eight Heart tests out of CI for seven months, and one of them stopped passing while it was disabled (details in the [merged PR](https://github.com/coder/code-server/pull/7845)). This one is in the project's unit tests, but `test.only` leaks the same way in Playwright and Cypress suites.

## Related shapes that are not silent passes

Two more merged fixes look similar but did not make a test always pass. They are listed so that no one cites them as false greens.

- **A web-first assertion without `await`** ([sveltejs/kit#16068](https://github.com/sveltejs/kit/pull/16068), [usebruno/bruno#8317](https://github.com/usebruno/bruno/pull/8317), catalog `#15`, P1): `expect(page).toHaveURL(offline_url);` became `await expect(page).toHaveURL(offline_url);`. Current Playwright normally still reports a failure of the floating assertion, but it is not tied to the line that caused it and can race later steps.
- **A blanket Cypress exception handler** ([module-federation/core#4826](https://github.com/module-federation/core/pull/4826), catalog `#3b`): `Cypress.on('uncaught:exception', () => false);` was removed from one spec. While it was there, an uncaught application error during that spec could not fail it on its own; a later assertion still had to fail.

## Find these shapes in your suite

```bash
npx --yes --package=@voidmatcha/e2e-skills-scanner@3.12.1 e2e-skills scan tests/ --format text
```

On minimal copies of the ten shapes above, scanner 3.10.1 reports shapes 1 to 6 and 8 to 10 as confirmed P0 findings or P0 candidates, and shape 7 as a P1 candidate; real code is less tidy, so treat that as a smoke check, not a catch rate. `e2e-reviewer` then reads each one in context and decides whether the test really can pass while the feature is broken. See the [README](../README.md) for installation.
