import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end regression suite for the interaction layer.
 *
 * It runs against a live stack: the Go API on :8080 and this Next app on
 * :3001. Point it elsewhere with LK_E2E_BASE_URL. Credentials and a seeded
 * repository are required for the authenticated specs; see e2e/README.md.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 12_000 },
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.LK_E2E_BASE_URL ?? "http://localhost:3001",
    colorScheme: "dark",
    viewport: { width: 1440, height: 960 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 960 }, colorScheme: "dark" },
    },
  ],
});
