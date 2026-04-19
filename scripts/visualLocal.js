const readline = require("readline");
const controller = require("../tests/ui/localController");

const COLOR = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m"
};

let selectedSpecs = new Set();
let intervalId = null;
let feedback = "";
let waitingForInput = false;

function colorStatus(status) {
  const s = String(status || "pending");
  if (s === "passed") return `${COLOR.green}${s}${COLOR.reset}`;
  if (["failed", "timedout", "interrupted"].includes(s)) return `${COLOR.red}${s}${COLOR.reset}`;
  if (s === "running") return `${COLOR.yellow}${s}${COLOR.reset}`;
  if (s === "skipped") return `${COLOR.cyan}${s}${COLOR.reset}`;
  return `${COLOR.gray}${s}${COLOR.reset}`;
}

function getIconForSpec(spec, tests) {
  const specTests = tests.filter((t) => t.file === spec);
  if (!specTests.length || specTests.every((t) => t.status === "pending")) {
    return " ";
  }
  if (specTests.some((t) => ["failed", "timedout", "interrupted"].includes(t.status))) {
    return `${COLOR.red}X${COLOR.reset}`;
  }
  if (specTests.every((t) => t.status === "passed")) {
    return `${COLOR.green}✓${COLOR.reset}`;
  }
  return " ";
}

function findActiveTest(state) {
  const tests = state.tests || [];
  if (state.currentTestKey) {
    const exact = tests.find((t) => t.key === state.currentTestKey);
    if (exact) return exact;
  }
  return tests.find((t) => t.status === "running") || null;
}

function render() {
  if (waitingForInput) return;
  const snapshot = controller.getDashboardState();
  const specs = snapshot.specs || [];
  const tests = snapshot.state.tests || [];
  const activeTest = findActiveTest(snapshot.state);
  const selected = [...selectedSpecs];

  process.stdout.write("\x1Bc");
  process.stdout.write("Browser Test Local Visual Runner\n");
  process.stdout.write("Keys: [1-9,0] toggle test | r run selected | a run all | o run onward | p pause | u resume | s stop | k add skip | q quit\n");
  process.stdout.write(`Run: ${colorStatus(snapshot.state.status)} | Running: ${snapshot.running ? "yes" : "no"} | Paused: ${snapshot.control.paused ? "yes" : "no"}\n`);
  process.stdout.write(feedback ? `${feedback}\n` : "\n");

  process.stdout.write("Tests:\n");
  specs.forEach((spec, idx) => {
    const num = idx === 9 ? 0 : idx + 1;
    const checked = selectedSpecs.has(spec) ? "x" : " ";
    const icon = getIconForSpec(spec, tests);
    process.stdout.write(`  [${num}] [${checked}] ${spec}  ${icon}\n`);
  });

  process.stdout.write("\nCurrent Test Steps:\n");
  if (activeTest) {
    process.stdout.write(`  ${activeTest.title} (${activeTest.file}) ${colorStatus(activeTest.status)}\n`);
    const steps = activeTest.steps || [];
    if (!steps.length) {
      process.stdout.write("    waiting for first helper step...\n");
    } else {
      steps.slice(-18).forEach((step) => {
        process.stdout.write(`    - ${step.label} [${colorStatus(step.status)}]\n`);
      });
    }
  } else if (selected.length) {
    const preview = snapshot.previews.find((p) => p.spec === selected[0]);
    if (preview) {
      process.stdout.write(`  ${preview.title} (${preview.spec})\n`);
      preview.steps.slice(0, 18).forEach((step) => {
        process.stdout.write(`    - ${step.label} [pending]\n`);
      });
    } else {
      process.stdout.write("  select a test to preview steps.\n");
    }
  } else {
    process.stdout.write("  no active test.\n");
  }
}

function getSelectedAsOrdered(specs) {
  return specs.filter((spec) => selectedSpecs.has(spec));
}

function startRenderLoop() {
  render();
  intervalId = setInterval(render, 500);
}

function stopRenderLoop() {
  if (intervalId) clearInterval(intervalId);
}

async function askLine(promptText) {
  waitingForInput = true;
  process.stdin.setRawMode(false);
  stopRenderLoop();
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer);
    });
  }).finally(() => {
    waitingForInput = false;
    process.stdin.setRawMode(true);
    startRenderLoop();
  });
}

async function handleKeypress(_str, key) {
  const snapshot = controller.getDashboardState();
  const specs = snapshot.specs || [];

  if (key.name === "q" || (key.ctrl && key.name === "c")) {
    controller.stopRun();
    stopRenderLoop();
    process.stdout.write("\nExiting visual runner.\n");
    process.exit(0);
  }

  if (/^[0-9]$/.test(key.sequence)) {
    const idx = key.sequence === "0" ? 9 : Number.parseInt(key.sequence, 10) - 1;
    if (idx >= 0 && idx < specs.length) {
      const spec = specs[idx];
      if (selectedSpecs.has(spec)) {
        selectedSpecs.delete(spec);
      } else {
        selectedSpecs.add(spec);
      }
      feedback = "";
      render();
    }
    return;
  }

  if (key.name === "r") {
    const selected = getSelectedAsOrdered(specs);
    const result = controller.startRun(selected);
    feedback = result.ok ? "Run started." : `Run error: ${result.message}`;
    render();
    return;
  }

  if (key.name === "a") {
    const result = controller.startRun(specs);
    feedback = result.ok ? "Run all started." : `Run error: ${result.message}`;
    render();
    return;
  }

  if (key.name === "o") {
    const selected = getSelectedAsOrdered(specs);
    if (!selected.length) {
      feedback = "Select at least one test first.";
      render();
      return;
    }
    const firstIndex = specs.indexOf(selected[0]);
    const onward = firstIndex >= 0 ? specs.slice(firstIndex) : [];
    const result = controller.startRun(onward);
    feedback = result.ok ? "Run from selected onward started." : `Run error: ${result.message}`;
    render();
    return;
  }

  if (key.name === "p") {
    controller.pauseRun();
    feedback = "Pause requested.";
    render();
    return;
  }

  if (key.name === "u") {
    controller.resumeRun();
    feedback = "Resumed.";
    render();
    return;
  }

  if (key.name === "s") {
    controller.stopRun();
    feedback = "Stop requested.";
    render();
    return;
  }

  if (key.name === "k") {
    const pattern = await askLine("Enter step skip pattern: ");
    if (pattern.trim()) {
      controller.addSkipPattern(pattern.trim());
      feedback = `Added skip pattern: ${pattern.trim()}`;
    } else {
      feedback = "No pattern entered.";
    }
    render();
  }
}

function main() {
  process.stdin.setEncoding("utf8");
  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.on("keypress", (str, key) => {
    handleKeypress(str, key).catch((err) => {
      feedback = `Error: ${err.message}`;
    });
  });
  startRenderLoop();
}

main();
