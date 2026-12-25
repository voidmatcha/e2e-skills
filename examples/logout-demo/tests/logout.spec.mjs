import { expect, test } from "@playwright/test";

test("logging out ends the session", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("mina@example.com");
  await page.getByLabel("Password").fill("demo-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "December payslip" })).toBeVisible();

  await page.getByRole("button", { name: "Log out" }).click();

  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("status")).toHaveText("You are logged out.");
});
