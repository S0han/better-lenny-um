const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const liveState = require("./liveState");

const FEATURES_DIR = path.join(process.cwd(), "tests");
const RUNTIME_DIR = path.join(process.cwd(), ".pc-live");
const PID_FILE = path.join(RUNTIME_DIR, "control-ui.pid");
const AUTH_STATE_FILE = path.join(RUNTIME_DIR, "auth-state.json");
const useHostedBrowser = process.env.USE_HOSTED_BROWSER === "1";

let childRun = null;
let serverRef = null;
let childRunSuspended = false;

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
  const input = String(line || "");
  let opens = 0;
  let closes = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;

  for (let idx = 0; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'" && !inSingle) {
      inSingle = true;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'" && inSingle) {
      inSingle = false;
      continue;
    }
    if (!inSingle && !inTemplate && ch === '"' && !inDouble) {
      inDouble = true;
      continue;
    }
    if (!inSingle && !inTemplate && ch === '"' && inDouble) {
      inDouble = false;
      continue;
    }
    if (!inSingle && !inDouble && ch === "`") {
      inTemplate = !inTemplate;
      continue;
    }
    if (inSingle || inDouble || inTemplate) {
      continue;
    }
    if (ch === "{") opens += 1;
    if (ch === "}") closes += 1;
  }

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

function escapeRegex(raw) {
  return String(raw || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractAwaitHelperCall(codeOnly) {
  const normalized = String(codeOnly || "").trim();
  const awaitIdx = normalized.indexOf("await h.");
  if (awaitIdx < 0) {
    return null;
  }
  const fromAwait = normalized.slice(awaitIdx);
  const headMatch = fromAwait.match(/^await\s+h\.(\w+)\(/);
  if (!headMatch) {
    return null;
  }
  const method = headMatch[1];
  const argsStart = awaitIdx + headMatch[0].length;
  let depth = 1;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;

  for (let idx = argsStart; idx < normalized.length; idx += 1) {
    const ch = normalized[idx];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'" && !inSingle) {
      inSingle = true;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'" && inSingle) {
      inSingle = false;
      continue;
    }
    if (!inSingle && !inTemplate && ch === "\"" && !inDouble) {
      inDouble = true;
      continue;
    }
    if (!inSingle && !inTemplate && ch === "\"" && inDouble) {
      inDouble = false;
      continue;
    }
    if (!inSingle && !inDouble && ch === "`") {
      inTemplate = !inTemplate;
      continue;
    }
    if (inSingle || inDouble || inTemplate) {
      continue;
    }
    if (ch === "(") {
      depth += 1;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return {
          method,
          args: normalized.slice(argsStart, idx)
        };
      }
    }
  }
  return null;
}

function parsePreviewStepFromCodeLine(codeOnly, lineNo) {
  const helperCall = extractAwaitHelperCall(codeOnly);
  if (!helperCall) {
    return null;
  }
  return {
    label: buildPreviewStepLabel(helperCall.method, helperCall.args),
    status: "pending",
    line: lineNo,
    raw: codeOnly
  };
}

function buildHelperFunctionRanges(lines) {
  const ranges = new Map();
  let activeName = "";
  let activeStart = -1;
  let depth = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const codeOnly = String(lines[idx] || "").trim().replace(/\s*\/\/.*$/, "").trim();
    if (!activeName) {
      const fnMatch = codeOnly.match(/^async function\s+(\w+)\s*\(/);
      if (!fnMatch) {
        continue;
      }
      activeName = fnMatch[1];
      activeStart = idx;
      depth = countBraceDelta(codeOnly);
      if (depth <= 0) {
        ranges.set(activeName, { start: activeStart, end: idx });
        activeName = "";
        activeStart = -1;
        depth = 0;
      }
      continue;
    }

    depth += countBraceDelta(codeOnly);
    if (depth <= 0) {
      ranges.set(activeName, { start: activeStart, end: idx });
      activeName = "";
      activeStart = -1;
      depth = 0;
    }
  }

  return ranges;
}

function extractStepsFromHelper(helperName, helperRanges, lines, visited = new Set()) {
  if (!helperRanges.has(helperName) || visited.has(helperName)) {
    return [];
  }
  visited.add(helperName);
  const range = helperRanges.get(helperName);
  const steps = [];

  for (let idx = range.start; idx <= range.end; idx += 1) {
    const codeOnly = String(lines[idx] || "").trim().replace(/\s*\/\/.*$/, "").trim();
    const step = parsePreviewStepFromCodeLine(codeOnly, idx + 1);
    if (step) {
      steps.push(step);
      continue;
    }

    const helperCallMatch = codeOnly.match(/^await\s+(\w+)\((.*)\);?$/);
    if (!helperCallMatch) {
      continue;
    }
    const calledName = helperCallMatch[1];
    if (helperRanges.has(calledName)) {
      steps.push(...extractStepsFromHelper(calledName, helperRanges, lines, visited));
    }
  }

  return steps;
}

function extractTestPreviews(specPath) {
  const absolutePath = path.join(process.cwd(), specPath);
  if (!fs.existsSync(absolutePath)) {
    return [
      {
        key: `${specPath} :: ${path.basename(specPath)}`,
        spec: specPath,
        title: path.basename(specPath),
        steps: []
      }
    ];
  }

  const lines = fs.readFileSync(absolutePath, "utf8").split(/\r?\n/);
  const helperRanges = buildHelperFunctionRanges(lines);
  const previews = [];
  let testTitle = "";
  let inTestBlock = false;
  let depth = 0;
  let steps = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const trimmed = line.trim();
    const codeOnly = trimmed.replace(/\s*\/\/.*$/, "").trim();
    if (!inTestBlock) {
      const testMatch = codeOnly.match(/^test\(\s*["'`](.+?)["'`]\s*,/);
      if (testMatch) {
        testTitle = testMatch[1];
        inTestBlock = true;
        depth = countBraceDelta(codeOnly);
        steps = [];
      }
      continue;
    }

    const step = parsePreviewStepFromCodeLine(codeOnly, idx + 1);
    if (step) {
      steps.push(step);
    } else {
      const helperCallMatch = codeOnly.match(/^await\s+(\w+)\((.*)\);?$/);
      if (helperCallMatch) {
        const helperName = helperCallMatch[1];
        if (helperRanges.has(helperName)) {
          steps.push(...extractStepsFromHelper(helperName, helperRanges, lines));
        }
      }
    }

    depth += countBraceDelta(codeOnly);
    if (depth <= 0) {
      previews.push({
        key: `${specPath} :: ${testTitle}`,
        spec: specPath,
        title: testTitle,
        steps
      });
      inTestBlock = false;
      testTitle = "";
      depth = 0;
      steps = [];
    }
  }

  if (!previews.length) {
    return [
      {
        key: `${specPath} :: ${path.basename(specPath)}`,
        spec: specPath,
        title: path.basename(specPath),
        steps: []
      }
    ];
  }
  return previews;
}

function getAllPreviews() {
  const specs = listFeatureSpecs();
  return specs.flatMap((spec) => extractTestPreviews(spec));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (_err) {
        resolve({});
      }
    });
  });
}

function sendJson(res, payload, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function writeControl(nextControl) {
  fs.writeFileSync(liveState.CONTROL_FILE, JSON.stringify(nextControl, null, 2), "utf8");
}

function readControl() {
  if (!fs.existsSync(liveState.CONTROL_FILE)) {
    return { paused: false, stopRequested: false, stopped: false, failureHold: false, skipPatterns: [] };
  }
  const raw = JSON.parse(fs.readFileSync(liveState.CONTROL_FILE, "utf8"));
  return {
    paused: Boolean(raw.paused),
    stopRequested: Boolean(raw.stopRequested),
    stopped: Boolean(raw.stopped),
    failureHold: Boolean(raw.failureHold),
    skipPatterns: Array.isArray(raw.skipPatterns) ? raw.skipPatterns : []
  };
}

function ensureRuntimeDir() {
  if (!fs.existsSync(RUNTIME_DIR)) {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  }
}

function resolveBrowserWsEndpoint() {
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

function stopActiveRun() {
  if (!childRun || !childRun.pid) return;
  try {
    if (childRunSuspended) {
      try {
        process.kill(-childRun.pid, "SIGCONT");
      } catch (_err) {
        // continue best-effort termination
      }
      childRunSuspended = false;
    }
    process.kill(-childRun.pid, "SIGINT");
  } catch (_err) {
    try {
      childRun.kill("SIGINT");
    } catch (_err2) {
      // Non-fatal
    }
  }
}

function waitForActiveRunExit(timeoutMs = 10000) {
  return new Promise((resolve) => {
    if (!childRun) {
      resolve(true);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      if (!childRun) {
        clearInterval(timer);
        resolve(true);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, 200);
  });
}

function suspendActiveRun() {
  if (!childRun || !childRun.pid || childRunSuspended) return false;
  try {
    process.kill(-childRun.pid, "SIGSTOP");
    childRunSuspended = true;
    return true;
  } catch (_err) {
    try {
      process.kill(childRun.pid, "SIGSTOP");
      childRunSuspended = true;
      return true;
    } catch (_err2) {
      return false;
    }
  }
}

function resumeSuspendedRun() {
  if (!childRun || !childRun.pid || !childRunSuspended) return false;
  try {
    process.kill(-childRun.pid, "SIGCONT");
    childRunSuspended = false;
    return true;
  } catch (_err) {
    try {
      process.kill(childRun.pid, "SIGCONT");
      childRunSuspended = false;
      return true;
    } catch (_err2) {
      return false;
    }
  }
}

function shutdownServer() {
  stopActiveRun();
  if (serverRef) {
    serverRef.close(() => {
      process.exit(0);
    });
    return;
  }
  process.exit(0);
}

function spawnPlaywrightRun({ files = [], headed = true, grep = "" }) {
  if (childRun && !childRun.killed) {
    return { ok: false, message: "A run is already in progress." };
  }

  const selectedFiles = files.length ? [...files] : listFeatureSpecs();
  if (!selectedFiles.length) {
    return { ok: false, message: "No test files found to run." };
  }
  liveState.resetRuntime(selectedFiles);

  const args = [
    "playwright",
    "test",
    "--project=chrome",
    "--workers=1",
    "--reporter=./tests/ui/liveReporter.js"
  ];
  if (headed) {
    args.push("--headed");
  }
  const grepPattern = String(grep || "").trim();
  if (grepPattern) {
    args.push("--grep", grepPattern);
  }
  args.push(...selectedFiles);

  try {
    const browserWsEndpoint = useHostedBrowser ? resolveBrowserWsEndpoint() : "";
    if (useHostedBrowser && !browserWsEndpoint) {
      return { ok: false, message: "Could not connect to hosted browser endpoint." };
    }
    const continueOnFailValue = process.env.CONTINUE_ON_FAIL || "1";
    const failGraceValue = process.env.FAIL_GRACE_MS || "10000";
    childRun = spawn("npx", args, {
      cwd: process.cwd(),
      stdio: "inherit",
      detached: true,
      env: {
        ...process.env,
        REUSE_SINGLE_BROWSER: "1",
        PERSIST_AUTH_STATE: "1",
        LIVE_CONTROL_UI: "1",
        HOLD_BROWSER_ON_FAILURE: "1",
        HOLD_BROWSER_ON_RUN_END: "1",
        CONTINUE_ON_FAIL: continueOnFailValue,
        FAIL_GRACE_MS: failGraceValue,
        PW_AUTH_STATE_FILE: AUTH_STATE_FILE,
        ...(browserWsEndpoint ? { PW_WS_ENDPOINT: browserWsEndpoint } : {})
      }
    });
  } catch (err) {
    liveState.addLog(`Failed to start Playwright: ${err.message}`);
    childRun = null;
    return { ok: false, message: `Failed to start run: ${err.message}` };
  }

  childRun.on("exit", (code) => {
    liveState.addLog(`Playwright exited with code ${code}`);
    childRunSuspended = false;
    childRun = null;
  });

  childRun.on("error", (err) => {
    liveState.addLog(`Playwright process error: ${err.message}`);
    childRunSuspended = false;
    childRun = null;
  });

  return { ok: true, files: selectedFiles };
}

function createControlServer(port = 4173) {
  const htmlPath = path.join(__dirname, "dashboard.html");

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && reqUrl.pathname === "/") {
      const html = fs.readFileSync(htmlPath, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/tests") {
      sendJson(res, { specs: listFeatureSpecs(), previews: getAllPreviews() });
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/preview") {
      const spec = String(reqUrl.searchParams.get("spec") || "");
      if (!spec) {
        sendJson(res, { ok: false, message: "spec query parameter is required." }, 400);
        return;
      }
      sendJson(res, { ok: true, previews: extractTestPreviews(spec) });
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/state") {
      sendJson(res, {
        state: liveState.loadState(),
        control: readControl(),
        running: Boolean(childRun)
      });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/run/start") {
      const body = await readBody(req);
      if (childRun) {
        stopActiveRun();
        const exited = await waitForActiveRunExit();
        if (!exited) {
          sendJson(res, { ok: false, message: "Previous run did not stop in time." }, 409);
          return;
        }
      }
      const result = spawnPlaywrightRun({
        files: Array.isArray(body.files) ? body.files : [],
        headed: body.headed !== false,
        grep: String(body.grep || "").trim() ? escapeRegex(String(body.grep || "").trim()) : ""
      });
      if (!result.ok) {
        sendJson(res, result, 409);
        return;
      }
      sendJson(res, result);
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/run/all") {
      const body = await readBody(req);
      if (childRun) {
        stopActiveRun();
        const exited = await waitForActiveRunExit();
        if (!exited) {
          sendJson(res, { ok: false, message: "Previous run did not stop in time." }, 409);
          return;
        }
      }
      const result = spawnPlaywrightRun({
        files: listFeatureSpecs(),
        headed: body.headed !== false
      });
      if (!result.ok) {
        sendJson(res, result, 409);
        return;
      }
      sendJson(res, result);
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/run/pause") {
      const control = readControl();
      if (control.stopped) {
        sendJson(res, { ok: false, message: "Run is stopped. Start a new run." }, 409);
        return;
      }
      control.paused = true;
      control.failureHold = false;
      writeControl(control);
      sendJson(res, { ok: true });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/run/resume") {
      const control = readControl();
      if (control.stopped) {
        sendJson(res, { ok: false, message: "Run is stopped. Start a new run." }, 409);
        return;
      }
      control.paused = false;
      control.stopRequested = false;
      control.failureHold = false;
      writeControl(control);
      resumeSuspendedRun();
      sendJson(res, { ok: true });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/run/stop") {
      const control = readControl();
      control.paused = true;
      control.stopRequested = false;
      control.stopped = true;
      control.failureHold = false;
      writeControl(control);
      suspendActiveRun();
      sendJson(res, { ok: true });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/admin/shutdown") {
      sendJson(res, { ok: true, message: "Shutting down control UI server." });
      setTimeout(() => shutdownServer(), 50);
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/steps/skip") {
      const body = await readBody(req);
      const pattern = String(body.pattern || "").trim();
      if (!pattern) {
        sendJson(res, { ok: false, message: "Pattern is required." }, 400);
        return;
      }
      const control = readControl();
      if (!control.skipPatterns.includes(pattern)) {
        control.skipPatterns.push(pattern);
      }
      writeControl(control);
      sendJson(res, { ok: true, skipPatterns: control.skipPatterns });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/steps/unskip") {
      const body = await readBody(req);
      const pattern = String(body.pattern || "").trim();
      const control = readControl();
      control.skipPatterns = control.skipPatterns.filter((item) => item !== pattern);
      writeControl(control);
      sendJson(res, { ok: true, skipPatterns: control.skipPatterns });
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  });

  server.listen(port, () => {
    ensureRuntimeDir();
    fs.writeFileSync(PID_FILE, String(process.pid), "utf8");
    console.log(`Control UI running at http://localhost:${port}`);
  });

  serverRef = server;
  const cleanup = () => {
    try {
      if (fs.existsSync(PID_FILE)) {
        const pidInFile = fs.readFileSync(PID_FILE, "utf8").trim();
        if (pidInFile === String(process.pid)) {
          fs.unlinkSync(PID_FILE);
        }
      }
    } catch (_err) {
      // Non-fatal cleanup
    }
  };
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    cleanup();
    stopActiveRun();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    stopActiveRun();
    process.exit(0);
  });

  return server;
}

module.exports = { createControlServer };
