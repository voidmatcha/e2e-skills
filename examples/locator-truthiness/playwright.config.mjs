// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "@playwright/test";

const port = 4175;

export default defineConfig({
  testDir: "./tests",
  retries: 0,
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: "node server.mjs",
    env: { PORT: String(port) },
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
  },
});
