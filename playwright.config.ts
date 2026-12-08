import { defineConfig, devices } from "@playwright/test";

const PORT = 4180;

/**
 * Browser tests against the production build (`npm run test:e2e` builds first).
 * The server uses a throwaway data directory under test-results/ and synthetic
 * clubs only. System Chrome is used; nothing is downloaded.
 */
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [["list"]],
  globalSetup: "./e2e/globalSetup.ts",
  use: {
    baseURL: `http://127.0.0.1:${String(PORT)}`,
    channel: "chrome",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop",
      use: { viewport: { width: 1440, height: 960 } },
      testIgnore: /mobile\.spec/,
    },
    {
      name: "mobile",
      use: { ...devices["Pixel 7"], channel: "chrome" },
      testMatch: /mobile\.spec/,
    },
  ],
  webServer: {
    command: `node -e "require('node:fs').rmSync('test-results/e2e-data',{recursive:true,force:true})" && node dist/server/main.js`,
    url: `http://127.0.0.1:${String(PORT)}/api/status`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { FC27_PORT: String(PORT), FC27_DATA_DIR: "test-results/e2e-data" },
  },
});
