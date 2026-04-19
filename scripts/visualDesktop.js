const { app, BrowserWindow } = require("electron");
const path = require("path");
const net = require("net");
const { spawn } = require("child_process");

const port = Number.parseInt(process.env.CONTROL_UI_PORT || "4173", 10);
const finalPort = Number.isFinite(port) ? port : 4173;
const url = `http://localhost:${finalPort}`;

let mainWindow = null;
let serverProcess = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: "Browser Test Visual Runner",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadURL(url);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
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

async function waitForPortOpen(portToCheck, timeoutMs = 12000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await isPortOpen(portToCheck)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function startServerProcess() {
  const runnerPath = path.join(__dirname, "runWithControlUi.js");
  serverProcess = spawn(process.execPath, [runnerPath], {
    cwd: process.cwd(),
    stdio: "inherit",
    env: {
      ...process.env,
      NO_AUTO_OPEN: "1"
    }
  });

  await waitForPortOpen(finalPort);
}

function stopServerProcess() {
  if (!serverProcess) return;
  try {
    serverProcess.kill("SIGTERM");
  } catch (_err) {
    // ignore shutdown errors
  }
  serverProcess = null;
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    await startServerProcess();
    createWindow();
  });

  app.on("window-all-closed", () => {
    stopServerProcess();
    app.quit();
  });

  app.on("before-quit", () => {
    stopServerProcess();
  });
}
