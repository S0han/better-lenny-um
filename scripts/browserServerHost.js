const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");

const runtimeDir = path.join(process.cwd(), ".pc-live");
const stateFile = path.join(runtimeDir, "browser-server.json");

function ensureRuntimeDir() {
  if (!fs.existsSync(runtimeDir)) {
    fs.mkdirSync(runtimeDir, { recursive: true });
  }
}

function writeState(payload) {
  ensureRuntimeDir();
  fs.writeFileSync(stateFile, JSON.stringify(payload, null, 2), "utf8");
}

function removeStateIfOwned() {
  try {
    if (!fs.existsSync(stateFile)) return;
    const raw = fs.readFileSync(stateFile, "utf8");
    const parsed = raw ? JSON.parse(raw) : {};
    if (String(parsed.pid) === String(process.pid)) {
      fs.unlinkSync(stateFile);
    }
  } catch (_err) {
    // ignore cleanup errors
  }
}

async function main() {
  const browserServer = await chromium.launchServer({
    channel: "chrome",
    headless: false
  });

  writeState({
    pid: process.pid,
    wsEndpoint: browserServer.wsEndpoint(),
    startedAt: new Date().toISOString()
  });

  const shutdown = async () => {
    removeStateIfOwned();
    try {
      await browserServer.close();
    } catch (_err) {
      // ignore close errors
    }
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("exit", removeStateIfOwned);

  // Keep process alive while server runs.
  setInterval(() => {}, 10_000);
}

main().catch((err) => {
  console.error(`Browser host failed: ${err.message}`);
  process.exit(1);
});
