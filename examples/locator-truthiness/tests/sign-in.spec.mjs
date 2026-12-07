// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

test("shows the welcome message after sign-in", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect(page.getByText("Welcome back")).toBeTruthy();
});
