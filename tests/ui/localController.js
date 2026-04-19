const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const liveState = require("./liveState");

const FEATURES_DIR = path.join(process.cwd(), "tests");
const BROWSER_SERVER_STATE_FILE = path.join(process.cwd(), ".pc-live", "browser-server.json");

let childRun = null;

function listFeatureSpecsRecursive(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const specs = [];
  for (const entry of entries) {
    const absoluteChild = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      specs.push(...listFeatureSpecsRecursive(absoluteChild));
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".spec.js")) continue;
    specs.push(path.relative(process.cwd(), absoluteChild).replace(/\\/g, "/"));
  }
  return specs.sort();
}

function listFeatureSpecs() {
  return listFeatureSpecsRecursive(FEATURES_DIR);
}

function countBraceDelta(line) {
  const opens = (line.match(/\{/g) || []).length;
  const closes = (line.match(/\}/g) || []).length;
  return opens - closes;
}

function cleanArgPreview(rawArg) {
  const compact = String(rawArg || "").replace(/\s+/g, " ").trim();
  const noQuotes = compact.replace(/^["'`]/, "").replace(/["'`]$/, "");
  return noQuotes.length > 80 ? `${noQuotes.slice(0, 80)}...` : noQuotes;
}

function splitCallArgs(rawArgs) {
  const input = String(rawArgs || "");
  const args = [];
  let current = "";
  let quote = null;
  let depth = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const prev = i > 0 ? input[i - 1] : "";
    if (quote) {
      current += ch;
      if (ch === quote && prev !== "\\") {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (ch === "," && depth === 0) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) {
    args.push(current.trim());
  }
  return args;
}

function pickReadableArg(rawArgs) {
  const args = splitCallArgs(rawArgs);
  const useful = args.find((arg) => {
    const normalized = String(arg).trim();
    return normalized && normalized !== "page" && normalized !== "vars";
  });
  return useful || args[0] || "";
}

function buildPreviewStepLabel(method, rawArgs) {
  const args = splitCallArgs(rawArgs).map((arg) => cleanArgPreview(arg));
  const useful = args.filter((arg) => arg && arg !== "page" && arg !== "vars");
  const first = useful[0] || "";
  const second = useful[1] || "";

  if (["waitForElementVisible", "waitForElementPresent", "waitForElementNotVisible", "waitForElementNotPresent"].includes(method)) {
    return second ? `${method} ${first} <= ${second}` : `${method} ${first}`;
  }
  if (["type", "select"].includes(method)) {
    return second ? `${method} ${first} <= ${second}` : `${method} ${first}`;
  }
  if (method === "assertValue") {
    return second ? `${method} ${first} == ${second}` : `${method} ${first}`;
  }
  if (method === "pause") {
    return `${method} ${first || second}`;
  }
  return first ? `${method} ${first}` : method;
}

function extractTestPreview(specPath) {
  const absolutePath = path.join(process.cwd(), specPath);
  if (!fs.existsSync(absolutePath)) {
    return { spec: specPath, title: path.basename(specPath), steps: [] };
  }

  const lines = fs.readFileSync(absolutePath, "utf8").split(/\r?\n/);
  let testTitle = path.basename(specPath);
  let inTestBlock = false;
  let depth = 0;
  const steps = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inTestBlock) {
      const testMatch = trimmed.match(/^test\(\s*["'`](.+?)["'`]\s*,/);
      if (testMatch) {
        testTitle = testMatch[1];
        inTestBlock = true;
        depth = countBraceDelta(trimmed);
      }
      continue;
    }

    const stepMatch = trimmed.match(/^await\s+h\.(\w+)\((.*)\);?$/);
    if (stepMatch) {
      const method = stepMatch[1];
      const stepLabel = buildPreviewStepLabel(method, stepMatch[2]);
      steps.push({ label: stepLabel, status: "pending" });
    }

    depth += countBraceDelta(trimmed);
    if (depth <= 0) {
      break;
    }
  }

  return {
    spec: specPath,
    title: testTitle,
    steps
  };
}

function readControl() {
  if (!fs.existsSync(liveState.CONTROL_FILE)) {
    return { paused: false, stopRequested: false, skipPatterns: [] };
  }
  return JSON.parse(fs.readFileSync(liveState.CONTROL_FILE, "utf8"));
}

function writeControl(nextControl) {
  fs.writeFileSync(liveState.CONTROL_FILE, JSON.stringify(nextControl, null, 2), "utf8");
}

function isRunActive() {
  return Boolean(childRun && !childRun.killed);
}

function tryReadBrowserWsFromState() {
  try {
    if (!fs.existsSync(BROWSER_SERVER_STATE_FILE)) {
      return "";
    }
    const raw = fs.readFileSync(BROWSER_SERVER_STATE_FILE, "utf8");
    if (!raw.trim()) {
      return "";
    }
    const parsed = JSON.parse(raw);
    const pid = Number.parseInt(String(parsed.pid || ""), 10);
    const wsEndpoint = String(parsed.wsEndpoint || "").trim();
    if (!Number.isFinite(pid) || pid <= 1 || !wsEndpoint) {
      return "";
    }
    process.kill(pid, 0);
    return wsEndpoint;
  } catch (_err) {
    return "";
  }
}

function resolveBrowserWsEndpoint() {
  const fromState = tryReadBrowserWsFromState();
  if (fromState) {
    return fromState;
  }
  try {
    return execFileSync(process.execPath, ["scripts/browserServerManager.js"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 15000
    }).trim();
  } catch (_err) {
    return "";
  }
}

function startRun(files) {
  if (isRunActive()) {
    return { ok: false, message: "A run is already in progress." };
  }

  const selectedFiles = files && files.length ? files : listFeatureSpecs();
  if (!selectedFiles.length) {
    return { ok: false, message: "No test files found." };
  }

  liveState.resetRuntime(selectedFiles);
  const args = [
    "playwright",
    "test",
    "--project=chrome",
    "--workers=1",
    "--headed",
    "--reporter=./tests/ui/liveReporter.js",
    ...selectedFiles
  ];

  try {
    const browserWsEndpoint = resolveBrowserWsEndpoint();
    const continueOnFailValue = process.env.CONTINUE_ON_FAIL || "1";
    const failGraceValue = process.env.FAIL_GRACE_MS || "10000";

    childRun = spawn("npx", args, {
      cwd: process.cwd(),
      stdio: "ignore",
      env: {
        ...process.env,
        REUSE_SINGLE_BROWSER: "1",
        LIVE_CONTROL_UI: "1",
        HOLD_BROWSER_ON_FAILURE: "1",
        HOLD_BROWSER_ON_RUN_END: "1",
        CONTINUE_ON_FAIL: continueOnFailValue,
        FAIL_GRACE_MS: failGraceValue,
        ...(browserWsEndpoint ? { PW_WS_ENDPOINT: browserWsEndpoint } : {})
      }
    });
  } catch (err) {
    childRun = null;
    return { ok: false, message: `Could not start run: ${err.message}` };
  }

  childRun.on("exit", (code) => {
    liveState.addLog(`Playwright exited with code ${code}`);
    childRun = null;
  });

  childRun.on("error", (err) => {
    liveState.addLog(`Playwright process error: ${err.message}`);
    childRun = null;
  });

  return { ok: true };
}

function stopRun() {
  if (!isRunActive()) return { ok: true };
  const control = readControl();
  control.stopRequested = true;
  control.paused = false;
  writeControl(control);
  try {
    childRun.kill("SIGINT");
  } catch (_err) {
    // ignore
  }
  return { ok: true };
}

function pauseRun() {
  const control = readControl();
  control.paused = true;
  writeControl(control);
}

function resumeRun() {
  const control = readControl();
  control.paused = false;
  writeControl(control);
}

function addSkipPattern(pattern) {
  const cleaned = String(pattern || "").trim();
  if (!cleaned) return;
  const control = readControl();
  if (!control.skipPatterns.includes(cleaned)) {
    control.skipPatterns.push(cleaned);
    writeControl(control);
  }
}

function removeSkipPattern(pattern) {
  const cleaned = String(pattern || "").trim();
  const control = readControl();
  control.skipPatterns = control.skipPatterns.filter((item) => item !== cleaned);
  writeControl(control);
}

function getDashboardState() {
  return {
    specs: listFeatureSpecs(),
    previews: listFeatureSpecs().map((spec) => extractTestPreview(spec)),
    state: liveState.loadState(),
    control: readControl(),
    running: isRunActive()
  };
}

module.exports = {
  getDashboardState,
  startRun,
  stopRun,
  pauseRun,
  resumeRun,
  addSkipPattern,
  removeSkipPattern
};
