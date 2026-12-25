import { defineConfig } from "@playwright/test";

const port = 4174;

export default defineConfig({
  testDir: "./tests",
  timeout: 10_000,
  expect: { timeout: 3_000 },
  retries: 0,
  reporter: "list",
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: "node server.mjs",
    env: { PORT: String(port) },
    url: `http://127.0.0.1:${port}/login`,
    reuseExistingServer: false,
  },
});
