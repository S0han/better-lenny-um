const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const runtimeDir = path.join(process.cwd(), ".pc-live");
const stateFile = path.join(runtimeDir, "browser-server.json");

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function ensureRuntimeDir() {
  if (!fs.existsSync(runtimeDir)) {
    fs.mkdirSync(runtimeDir, { recursive: true });
  }
}

function readState() {
  try {
    if (!fs.existsSync(stateFile)) return null;
    const raw = fs.readFileSync(stateFile, "utf8");
    if (!raw.trim()) return null;
    return JSON.parse(raw);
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

function getActiveEndpoint() {
  const state = readState();
  if (!state) return null;
  const pid = Number.parseInt(String(state.pid || ""), 10);
  const ws = String(state.wsEndpoint || "").trim();
  if (!Number.isFinite(pid) || pid <= 1 || !ws) return null;
  if (!isPidAlive(pid)) {
    return null;
  }
  return ws;
}

function spawnHost() {
  const hostPath = path.join(process.cwd(), "scripts", "browserServerHost.js");
  const child = spawn(process.execPath, [hostPath], {
    cwd: process.cwd(),
    detached: true,
    stdio: "ignore",
    env: process.env
  });
  child.unref();
}

function ensureEndpoint() {
  const active = getActiveEndpoint();
  if (active) return active;

  ensureRuntimeDir();
  spawnHost();

  const timeoutMs = 20_000;
  const pollEveryMs = 200;
  const maxAttempts = Math.ceil(timeoutMs / pollEveryMs);
  for (let i = 0; i < maxAttempts; i += 1) {
    const ws = getActiveEndpoint();
    if (ws) return ws;
    sleepMs(pollEveryMs);
  }

  return null;
}

const wsEndpoint = ensureEndpoint();
if (!wsEndpoint) {
  console.error("Could not start browser server.");
  process.exit(1);
}

process.stdout.write(wsEndpoint);
