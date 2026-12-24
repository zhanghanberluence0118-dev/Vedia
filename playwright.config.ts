import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  use: {
    baseURL: "http://localhost:1421",
    viewport: { width: 1100, height: 700 },
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: {
    command: "npm run dev -- --port 1421",
    url: "http://localhost:1421",
    reuseExistingServer: false,
  },
});
