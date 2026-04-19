const path = require("path");
const liveState = require("./liveState");

class LiveReporter {
  onBegin(_config, suite) {
    const tests = suite.allTests().map((item) => {
      const titlePath = item.titlePath().slice(1);
      const file = path.relative(process.cwd(), item.location.file);
      return {
        key: `${file} :: ${titlePath.join(" > ")}`,
        title: titlePath.join(" > "),
        file
      };
    });
    liveState.registerDiscoveredTests(tests);
    liveState.addLog(`Discovered ${tests.length} test(s).`);
  }

  onTestBegin(test) {
    const titlePath = test.titlePath().slice(1);
    const file = path.relative(process.cwd(), test.location.file);
    const key = `${file} :: ${titlePath.join(" > ")}`;
    liveState.startTest(key);
  }

  onTestEnd(test, result) {
    const titlePath = test.titlePath().slice(1);
    const file = path.relative(process.cwd(), test.location.file);
    const key = `${file} :: ${titlePath.join(" > ")}`;
    const errorMessage = result.error ? result.error.message : null;
    liveState.endTest(key, result.status, errorMessage);
    try {
      const state = liveState.loadState();
      const entry = (state.tests || []).find((item) => item.key === key);
      const normalized = String(entry?.status || result.status || "").toLowerCase();
      const hasFailedStep = Array.isArray(entry?.steps)
        ? entry.steps.some((step) => ["failed", "timedout", "interrupted"].includes(String(step.status || "").toLowerCase()))
        : false;
      const isPass = normalized === "passed" && !hasFailedStep;
      const marker = isPass ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✘\x1b[0m";
      const label = String(entry?.title || titlePath.join(" > ") || test.title || "").split(" > ").pop();
      process.stdout.write(`\n  ${marker} ${label}\n`);
    } catch (_err) {
      // non-fatal
    }
  }

  onEnd(result) {
    const state = liveState.loadState();
    const softFailedCount = (state.tests || []).filter((item) => String(item.status || "").toLowerCase() === "failed-soft").length;
    const status = result.status === "passed" && softFailedCount === 0 ? "passed" : "failed";
    liveState.finishRuntime(status);
    liveState.addLog(`Run finished with status: ${status}`);
    if (process.env.HOLD_BROWSER_ON_RUN_END === "1") {
      liveState.addLog("Run completed. Holding browser open (stop-like behavior).");
      liveState.updateControl({
        paused: true,
        stopRequested: false,
        stopped: true,
        failureHold: false
      });
      try {
        process.kill(process.pid, "SIGSTOP");
      } catch (_err) {
        // Fallback hold when SIGSTOP is unavailable.
        liveState.addLog("SIGSTOP unavailable; keeping process alive with fallback hold loop.");
        setInterval(() => {}, 60_000);
      }
    }
  }
}

module.exports = LiveReporter;
