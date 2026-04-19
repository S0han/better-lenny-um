const { spawn } = require("child_process");
const { execSync, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const net = require("net");
const { createControlServer } = require("../tests/ui/controlServer");
const liveState = require("../tests/ui/liveState");

const port = Number.parseInt(process.env.CONTROL_UI_PORT || "4173", 10);
const finalPort = Number.isFinite(port) ? port : 4173;
const url = `http://localhost:${finalPort}`;
const pidFile = path.join(process.cwd(), ".pc-live", "control-ui.pid");
const browserStateFile = path.join(process.cwd(), ".pc-live", "browser-server.json");
const useHostedBrowser = process.env.USE_HOSTED_BROWSER === "1";

function openUiUrl() {
  try {
    if (process.platform === "darwin") {
      const child = spawn("open", [url], { detached: true, stdio: "ignore" });
      child.unref();
    } else if (process.platform === "win32") {
      const child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" });
      child.unref();
    } else {
      const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
      child.unref();
    }
  } catch (_err) {
    // Non-fatal: user can still open the URL manually.
  }
}

function isPortOpen(portToCheck) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: portToCheck });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      resolve(false);
    });
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function stopExistingServer() {
  const wasRunning = await isPortOpen(finalPort);
  if (!wasRunning) {
    return false;
  }

  try {
    if (fs.existsSync(pidFile)) {
      const pid = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
      if (Number.isFinite(pid) && pid > 1) {
        process.kill(pid, "SIGTERM");
        await wait(350);
      }
    }
  } catch (_err) {
    // Ignore and let user know with startup error below.
  }

  if (await isPortOpen(finalPort)) {
    try {
      const output = execSync(`lsof -ti tcp:${finalPort}`).toString("utf8").trim();
      const pids = output.split(/\s+/).filter(Boolean);
      for (const pidText of pids) {
        const pid = Number.parseInt(pidText, 10);
        if (Number.isFinite(pid) && pid > 1) {
          process.kill(pid, "SIGTERM");
        }
      }
      await wait(350);
    } catch (_err) {
      // Ignore if lsof is unavailable or returns no process.
    }
  }

  return true;
}

function readBrowserHostPid() {
  try {
    if (!fs.existsSync(browserStateFile)) {
      return null;
    }
    const raw = fs.readFileSync(browserStateFile, "utf8");
    const parsed = raw ? JSON.parse(raw) : {};
    const pid = Number.parseInt(String(parsed.pid || ""), 10);
    if (!Number.isFinite(pid) || pid <= 1) {
      return null;
    }
    return pid;
  } catch (_err) {
    return null;
  }
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (_err) {
    return false;
  }
}

async function stopExistingBrowserHost() {
  const hostPid = readBrowserHostPid();
  if (!hostPid || !isPidAlive(hostPid)) {
    if (fs.existsSync(browserStateFile)) {
      try {
        fs.unlinkSync(browserStateFile);
      } catch (_err) {
        // ignore unlink errors
      }
    }
    return;
  }

  try {
    process.kill(hostPid, "SIGTERM");
  } catch (_err) {
    // ignore kill errors
  }

  await wait(400);
  if (fs.existsSync(browserStateFile)) {
    try {
      fs.unlinkSync(browserStateFile);
    } catch (_err) {
      // ignore unlink errors
    }
  }
}

async function main() {
  const alreadyRunning = await isPortOpen(finalPort);
  if (alreadyRunning) {
    console.log(`Existing Control UI detected at ${url}, restarting...`);
    await stopExistingServer();
  }

  if (await isPortOpen(finalPort)) {
    console.error(`Could not restart Control UI. Port ${finalPort} is still in use.`);
    process.exit(1);
  }

  if (useHostedBrowser) {
    try {
      execFileSync(process.execPath, ["scripts/browserServerManager.js"], {
        cwd: process.cwd(),
        stdio: "ignore",
        timeout: 15000
      });
    } catch (_err) {
      // If browser host fails to start, tests can still run using normal launch.
    }
  } else {
    await stopExistingBrowserHost();
  }

  // New visual session should start with a blank state.
  liveState.clearRuntimeForNewSession();
  createControlServer(finalPort);
  if (process.env.OPEN_UI === "1") {
    openUiUrl();
  }
}

main();
