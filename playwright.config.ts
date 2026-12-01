import { defineConfig, devices } from "@playwright/test";
import { TEST_TIMINGS } from "./tests/support/timings";

const PORT = Number(process.env.PORT || 4500);
const baseURL = process.env.BASE_URL || `http://localhost:${PORT}`;

/**
 * Calls route through one shared server, so tests run one at a time and each
 * test resets the app (see the `resetApp` fixture).
 */
export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      // API tests: no browser, every response validated against openapi.yaml.
      name: "api",
      testMatch: "api/**/*.spec.ts",
    },
    {
      name: "chromium",
      testMatch: "e2e/**/*.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        // A fake microphone (a test tone) and no permission prompt: what a softphone needs in CI.
        launchOptions: {
          // SLOWMO=500 npm run test:headed slows every action down so you can follow along.
          slowMo: Number(process.env.SLOWMO || 0),
          args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
        },
      },
    },
  ],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: "node app/server.js",
        url: `${baseURL}/api/config`,
        reuseExistingServer: !process.env.CI,
        env: {
          PORT: String(PORT),
          TELEPHONY: "simulated",
          RING_TIMEOUT_MS: String(TEST_TIMINGS.ringTimeoutMs),
          QUEUE_TIMEOUT_MS: String(TEST_TIMINGS.queueTimeoutMs),
        },
      },
});
