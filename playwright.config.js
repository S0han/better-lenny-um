const fs = require("fs");
const path = require("path");
const { defineConfig, devices } = require("@playwright/test");
const { BASE_URL } = require("./config/baseUrl");

const connectWsEndpoint = process.env.PW_WS_ENDPOINT;
const authStateFile = process.env.PW_AUTH_STATE_FILE ?? path.join(process.cwd(), ".pc-live", "auth-state.json");

if (!fs.existsSync(authStateFile)) {
  fs.mkdirSync(path.dirname(authStateFile), { recursive: true });
  fs.writeFileSync(authStateFile, JSON.stringify({ cookies: [], origins: [] }, null, 2), "utf8");
}

module.exports = defineConfig({
  testDir: "./tests",
  timeout: 300_000,
  workers: Number.isFinite(Number.parseInt(process.env.PW_WORKERS ?? "1", 10))
    ? Number.parseInt(process.env.PW_WORKERS ?? "1", 10)
    : 1,
  expect: {
    timeout: 30_000
  },
  fullyParallel: false,
  retries: 0,
  reporter: [["html", { open: "never" }], ["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    storageState: authStateFile,
    ...(connectWsEndpoint ? { connectOptions: { wsEndpoint: connectWsEndpoint } } : {})
  },
  projects: [
    {
      name: "chrome",
      use: {
        ...devices["Desktop Chrome"],
        ...(connectWsEndpoint ? {} : { channel: "chrome" })
      }
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] }
    },
    {
      name: "arc",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          executablePath:
            process.env.ARC_PATH ?? "/Applications/Arc.app/Contents/MacOS/Arc"
        }
      }
    },
    {
      name: "safari",
      use: { ...devices["Desktop Safari"], browserName: "webkit" }
    }
  ]
});
