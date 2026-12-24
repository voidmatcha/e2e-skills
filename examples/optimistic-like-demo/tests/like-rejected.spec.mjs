// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ request }) => {
  expect((await request.post("/api/reset")).status()).toBe(204);
});

const isLike = (response) =>
  response.request().method() === "POST" && new URL(response.url()).pathname === "/api/like";

test("rejected like: restores the heart and count and explains the error", async ({ page, request }) => {
  await page.goto("/");
  const like = page.getByRole("button", { name: "Like article" });
  const count = page.locator(".likes");
  const alert = page.getByRole("alert");
  await expect(like).toBeEnabled();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await expect(count).toHaveText("128 likes");
  expect((await request.post("/api/fail-next")).status()).toBe(200);

  // Hold only the first write so the optimistic state is observable even on loopback.
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/like", async (route) => {
    await pending;
    await route.continue();
  }, { times: 1 });
  let rejected;
  try {
    await like.click();
    await expect(like, "optimistic heart before rejection").toHaveAttribute("aria-pressed", "true");
    await expect(count).toHaveText("129 likes");
    await expect(like).toBeDisabled();
    await expect(page.getByRole("status")).toHaveText("Saving...");
    rejected = page.waitForResponse(isLike);
  } finally {
    release();
  }
  expect((await rejected).status()).toBe(500);
  await expect(like, "rolls back rejected like").toHaveAttribute("aria-pressed", "false");
  await expect(count).toHaveText("128 likes");
  await expect(alert).toHaveText("Couldn't save. Try again.");
  await expect(like).toBeEnabled();
  const stored = await request.get("/api/like");
  expect(stored.status()).toBe(200);
  expect(await stored.json()).toEqual({ liked: false });

  const retry = page.waitForResponse(isLike);
  await like.click();
  expect((await retry).status()).toBe(200);
  await expect(like).toBeEnabled();
  await expect(alert, "retry clears the rejection").toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("Liked!");
  await page.reload();
  await expect(like).toBeEnabled();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await expect(count).toHaveText("129 likes");
});

test("a rejected repeat like preserves the saved like", async ({ page, request }) => {
  expect((await request.post("/api/like", { data: { liked: true } })).status()).toBe(200);
  await page.goto("/");
  const like = page.getByRole("button", { name: "Like article" });
  await expect(like).toBeEnabled();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  expect((await request.post("/api/fail-next")).status()).toBe(200);
  const rejected = page.waitForResponse(isLike);
  await like.click();
  expect((await rejected).status()).toBe(500);
  await expect(page.getByRole("alert")).toHaveText("Couldn't save. Try again.");
  await expect(like, "preserves the previous like").toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".likes")).toHaveText("129 likes");
  await page.reload();
  await expect(like).toBeEnabled();
  await expect(like).toHaveAttribute("aria-pressed", "true");
});
