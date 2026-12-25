import { expect, test } from "@playwright/test";

test("logging out ends the session", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("mina@example.com");
  await page.getByLabel("Password").fill("demo-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "December payslip" })).toBeVisible();
  const oldCookies = await page.context().cookies();

  await page.getByRole("button", { name: "Log out" }).click();

  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("status")).toHaveText("You are logged out.");

  // This browser can no longer open the payslip
  await page.goto("/payslip");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  // Neither can a copy of the old session cookie
  await page.context().addCookies(oldCookies);
  await page.goto("/payslip");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
