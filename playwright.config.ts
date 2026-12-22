import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./test",
  testMatch: ["browser.spec.ts", "*.browser.spec.ts", "*.browser.spec.mjs"],
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:5174",
    locale: "en-US",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{
    name: "chromium",
    use: {
      ...devices["Desktop Chrome"],
      ...(process.platform === "win32" ? { channel: "msedge" } : {}),
    },
  }, {
    name: "firefox",
    use: { browserName: "firefox" },
    grepInvert: /@desktop-wasm/,
  }, {
    name: "webkit",
    use: { browserName: "webkit" },
    grepInvert: /@desktop-wasm/,
  }],
  webServer: {
    command: "npm run dev -- --mode test --port 5174 --strictPort",
    url: "http://127.0.0.1:5174",
    reuseExistingServer: false,
    timeout: 30000,
  },
});
