import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4180";

/** Runs the built web app with sample data. */
export default defineConfig({
  testDir: "tests/browser",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    { name: "computer", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  webServer: { command: "bun tests/browser/server.ts", url: `${baseURL}/api/health` },
});
