const fs = require("fs");
const path = require("path");
const { test } = require("@playwright/test");

const RUNTIME_DIR = path.join(process.cwd(), ".pc-live");
const STATE_FILE = path.join(RUNTIME_DIR, "state.json");
const CONTROL_FILE = path.join(RUNTIME_DIR, "control.json");

const DEFAULT_CONTROL = {
  paused: false,
  stopRequested: false,
  stopped: false,
  failureHold: false,
  skipPatterns: []
};

let state = null;

function ensureRuntimeDir() {
  if (!fs.existsSync(RUNTIME_DIR)) {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  }
}

function nowIso() {
  return new Date().toISOString();
}

function defaultState() {
  return {
    runId: String(Date.now()),
    status: "idle",
    startedAt: null,
    finishedAt: null,
    selectedFiles: [],
    tests: [],
    currentTestKey: null,
    logs: []
  };
}

function writeJson(filePath, payload) {
  ensureRuntimeDir();
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
}

function readJson(filePath, fallbackValue) {
  try {
    if (!fs.existsSync(filePath)) {
      return fallbackValue;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    return raw.trim() ? JSON.parse(raw) : fallbackValue;
  } catch (_err) {
    return fallbackValue;
  }
}

function loadState() {
  state = readJson(STATE_FILE, defaultState());
  return state;
}

function flushState() {
  writeJson(STATE_FILE, state ?? readJson(STATE_FILE, defaultState()));
}

function getMutableState() {
  state = readJson(STATE_FILE, defaultState());
  return state;
}

function resetRuntime(selectedFiles = []) {
  state = defaultState();
  state.runId = String(Date.now());
  state.status = "running";
  state.startedAt = nowIso();
  state.selectedFiles = selectedFiles;
  writeJson(CONTROL_FILE, DEFAULT_CONTROL);
  writeJson(STATE_FILE, state);
}

function clearRuntimeForNewSession() {
  state = defaultState();
  state.status = "idle";
  state.startedAt = null;
  state.finishedAt = null;
  state.selectedFiles = [];
  state.tests = [];
  state.currentTestKey = null;
  state.logs = [];
  writeJson(CONTROL_FILE, DEFAULT_CONTROL);
  writeJson(STATE_FILE, state);
}

function finishRuntime(status) {
  const current = getMutableState();
  current.status = status;
  current.finishedAt = nowIso();
  writeJson(STATE_FILE, current);
}

function upsertTest(testKey, title, file) {
  const current = getMutableState();
  let testEntry = current.tests.find((item) => item.key === testKey);
  if (!testEntry) {
    testEntry = {
      key: testKey,
      title,
      file,
      status: "pending",
      startedAt: null,
      endedAt: null,
      error: null,
      steps: []
    };
    current.tests.push(testEntry);
  }
  writeJson(STATE_FILE, current);
  return testEntry;
}

function registerDiscoveredTests(discoveredTests) {
  const current = getMutableState();
  for (const t of discoveredTests) {
    let testEntry = current.tests.find((item) => item.key === t.key);
    if (!testEntry) {
      testEntry = {
        key: t.key,
        title: t.title,
        file: t.file,
        status: "pending",
        startedAt: null,
        endedAt: null,
        error: null,
        steps: []
      };
      current.tests.push(testEntry);
    }
  }
  writeJson(STATE_FILE, current);
}

function matchTestEntry(info, testKey) {
  let entry = info.tests.find((item) => item.key === testKey);
  if (entry) return entry;
  const rawKey = String(testKey || "");
  const parts = rawKey.split(" :: ");
  const file = parts[0] || "";
  const rawTitle = parts.slice(1).join(" :: ").trim();
  const leafTitle = rawTitle.split(" > ").pop()?.trim() || rawTitle;
  if (file && leafTitle) {
    const byLeaf = info.tests.filter((item) => {
      if (item.file !== file) return false;
      const title = String(item.title || "");
      const itemLeaf = title.split(" > ").pop()?.trim() || title.trim();
      return itemLeaf === leafTitle;
    });
    if (byLeaf.length) {
      const running = byLeaf.find((item) => item.status === "running");
      if (running) return running;
      const pending = byLeaf.find((item) => item.status === "pending");
      if (pending) return pending;
      return byLeaf[0];
    }
  }
  entry = info.tests.find((item) => item.file === file && item.status === "pending");
  if (entry) return entry;
  entry = info.tests.find((item) => item.file === file);
  return entry || null;
}

function findByFileAndLeafTitle(stateInfo, file, leafTitle) {
  const leaf = String(leafTitle || "").trim();
  if (!leaf) return null;
  const matches = stateInfo.tests.filter((item) => {
    if (item.file !== file) return false;
    const title = String(item.title || "");
    return title === leaf || title.endsWith(`> ${leaf}`);
  });
  if (!matches.length) return null;
  return (
    matches.find((item) => item.status === "running") ||
    matches.find((item) => item.status === "pending") ||
    matches[0]
  );
}

function startTest(testKey) {
  const info = getMutableState();
  const entry = matchTestEntry(info, testKey);
  if (!entry) return;
  entry.status = "running";
  entry.startedAt = nowIso();
  entry.error = null;
  info.currentTestKey = entry.key;
  writeJson(STATE_FILE, info);
}

function endTest(testKey, status, errorMessage) {
  const info = getMutableState();
  const entry = matchTestEntry(info, testKey);
  if (!entry) return;
  const leafTitle = String(entry.title || "").split(" > ").pop();
  const normalizedIncomingStatus = String(status || "").toLowerCase();
  const hasFailedStep = Array.isArray(entry.steps)
    ? entry.steps.some((step) =>
        ["failed", "timedout", "interrupted"].includes(String(step.status || "").toLowerCase())
      )
    : false;
  const finalStatus = normalizedIncomingStatus === "passed" && hasFailedStep ? "failed-soft" : normalizedIncomingStatus;
  const finalizeUnfinishedSteps = (targetEntry) => {
    if (!Array.isArray(targetEntry.steps)) return;
    const finalStepStatus = finalStatus === "passed" ? "passed" : "failed";
    targetEntry.steps.forEach((step) => {
      const normalizedStep = String(step.status || "").toLowerCase();
      if (["running", "pending"].includes(normalizedStep)) {
        step.status = finalStepStatus;
        step.endedAt = step.endedAt || nowIso();
        if (finalStepStatus === "failed" && !step.error) {
          step.error = "Step auto-finalized when subtest ended.";
        }
      }
    });
  };

  finalizeUnfinishedSteps(entry);
  entry.status = finalStatus;
  entry.endedAt = nowIso();
  entry.error = errorMessage || (finalStatus === "failed-soft" ? "Subtest contains soft-failed step(s)." : null);
  info.tests.forEach((item) => {
    if (item.key === entry.key) return;
    if (item.file !== entry.file) return;
    if (item.status !== "running") return;
    const itemLeaf = String(item.title || "").split(" > ").pop();
    if (itemLeaf !== leafTitle) return;
    finalizeUnfinishedSteps(item);
    item.status = finalStatus;
    item.endedAt = nowIso();
    item.error = entry.error;
  });
  if (info.currentTestKey === entry.key) {
    info.currentTestKey = null;
  }
  writeJson(STATE_FILE, info);
}

function currentTestKeyFromPlaywright() {
  try {
    const info = test.info();
    const file = path.relative(process.cwd(), info.file);
    const titles = info.titlePath.slice(1);
    return `${file} :: ${titles.join(" > ")}`;
  } catch (_err) {
    return null;
  }
}

function findActiveTestEntry(stateInfo, info) {
  const file = path.relative(process.cwd(), info.file);
  const fullTitle = info.titlePath.slice(1).join(" > ");
  const leafTitle = String(info.title || "").trim();

  if (stateInfo.currentTestKey) {
    const current = stateInfo.tests.find((item) => item.key === stateInfo.currentTestKey);
    if (current && current.file === file) {
      return current;
    }
  }

  let entry = stateInfo.tests.find((item) => item.key === `${file} :: ${fullTitle}`);
  if (entry) return entry;

  entry = findByFileAndLeafTitle(stateInfo, file, leafTitle);
  if (entry) return entry;

  entry = stateInfo.tests.find((item) => item.file === file && item.status === "running");
  if (entry) return entry;

  return null;
}

function ensureEntryFromPlaywrightInfo(stateInfo, pwInfo) {
  const file = path.relative(process.cwd(), pwInfo.file);
  const titlePath = pwInfo.titlePath.slice(1);
  const leafTitle = String(pwInfo.title || "").trim();
  const key = `${file} :: ${titlePath.join(" > ")}`;
  let entry = stateInfo.tests.find((item) => item.key === key);
  if (!entry) {
    entry = findByFileAndLeafTitle(stateInfo, file, leafTitle);
  }
  if (!entry) {
    entry = {
      key: `${file} :: ${leafTitle || titlePath.join(" > ")}`,
      title: leafTitle || titlePath.join(" > "),
      file,
      status: "running",
      startedAt: nowIso(),
      endedAt: null,
      error: null,
      steps: []
    };
    stateInfo.tests.push(entry);
  }
  return entry;
}

function startStep(stepLabel) {
  const info = getMutableState();
  let entry = null;
  let pwInfo = null;
  try {
    pwInfo = test.info();
    entry = findActiveTestEntry(info, pwInfo);
  } catch (_err) {
    // ignore test.info lookup errors
  }
  if (!entry && pwInfo) {
    entry = ensureEntryFromPlaywrightInfo(info, pwInfo);
  }
  if (!entry && info.currentTestKey) {
    entry = info.tests.find((item) => item.key === info.currentTestKey);
  }
  if (!entry) return null;

  if (entry.status === "pending") {
    entry.status = "running";
    entry.startedAt = entry.startedAt || nowIso();
  }
  info.currentTestKey = entry.key;
  const step = {
    id: `${Date.now()}-${entry.steps.length + 1}`,
    label: stepLabel,
    status: "running",
    startedAt: nowIso(),
    endedAt: null,
    error: null
  };
  entry.steps.push(step);
  writeJson(STATE_FILE, info);
  return { testKey: entry.key, stepId: step.id };
}

function endStep(stepPointer, status, errorMessage) {
  if (!stepPointer) return;
  const info = getMutableState();
  const entry = info.tests.find((item) => item.key === stepPointer.testKey);
  if (!entry) return;
  const step = entry.steps.find((item) => item.id === stepPointer.stepId);
  if (!step) return;
  step.status = status;
  step.endedAt = nowIso();
  step.error = errorMessage || null;
  writeJson(STATE_FILE, info);
}

function addLog(message) {
  const info = getMutableState();
  info.logs.push({ at: nowIso(), message: String(message) });
  if (info.logs.length > 200) {
    info.logs.splice(0, info.logs.length - 200);
  }
  writeJson(STATE_FILE, info);
}

function readControl() {
  return readJson(CONTROL_FILE, DEFAULT_CONTROL);
}

function updateControl(patch) {
  const current = readControl();
  const next = {
    ...DEFAULT_CONTROL,
    ...current,
    ...(patch && typeof patch === "object" ? patch : {})
  };
  writeJson(CONTROL_FILE, next);
  return next;
}

async function awaitControl(stepLabel) {
  while (true) {
    const control = readControl();
    if (control.stopRequested) {
      throw new Error("Stop requested from control UI.");
    }
    const shouldSkip = (control.skipPatterns || []).some((pattern) =>
      String(stepLabel).toLowerCase().includes(String(pattern).toLowerCase())
    );
    if (shouldSkip) {
      return { skip: true };
    }
    if (!control.paused) {
      return { skip: false };
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

module.exports = {
  STATE_FILE,
  CONTROL_FILE,
  loadState,
  clearRuntimeForNewSession,
  resetRuntime,
  finishRuntime,
  registerDiscoveredTests,
  startTest,
  endTest,
  startStep,
  endStep,
  addLog,
  updateControl,
  awaitControl
};
