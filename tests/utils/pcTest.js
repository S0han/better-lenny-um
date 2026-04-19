const base = require("@playwright/test");
const fs = require("fs");
const path = require("path");

const shouldReuseSingleBrowser = process.env.REUSE_SINGLE_BROWSER === "1";
const shouldPersistAuthState = process.env.PERSIST_AUTH_STATE === "1";
const authStateFile = path.join(process.cwd(), ".pc-live", "auth-state.json");
const runtimeDir = path.join(process.cwd(), ".pc-live");
const controlFile = path.join(runtimeDir, "control.json");

async function ensureSharedContext(browser) {
  if (global.__pcSharedContext) {
    return global.__pcSharedContext;
  }
  const isConnectedToHostedBrowser = Boolean(process.env.PW_WS_ENDPOINT);
  if (isConnectedToHostedBrowser && browser.contexts().length) {
    global.__pcSharedContext = browser.contexts()[0];
    return global.__pcSharedContext;
  }

  const hasAuthState = shouldPersistAuthState && fs.existsSync(authStateFile);
  const contextOptions = hasAuthState ? { storageState: authStateFile } : {};
  global.__pcSharedContext = await browser.newContext(contextOptions);
  return global.__pcSharedContext;
}

async function ensureSharedPage(sharedContext) {
  if (global.__pcSharedPage && !global.__pcSharedPage.isClosed()) {
    try {
      if (global.__pcSharedPage.context() === sharedContext) {
        return global.__pcSharedPage;
      }
    } catch (_err) {
      // fallback below
    }
  }
  global.__pcSharedPage = sharedContext.pages()[0] || (await sharedContext.newPage());
  try {
    await global.__pcSharedPage.bringToFront();
  } catch (_err) {
    // Non-fatal in headed attach flows.
  }
  return global.__pcSharedPage;
}

const test = shouldReuseSingleBrowser
  ? base.test.extend({
      context: async ({ browser }, use) => {
        const sharedContext = await ensureSharedContext(browser);
        await use(sharedContext);
      },
      page: async ({ context }, use) => {
        const sharedPage = await ensureSharedPage(context);
        await use(sharedPage);
      }
    })
  : base.test;

if (shouldReuseSingleBrowser) {
  function setFailureHoldControl(isActive) {
    try {
      const next = fs.existsSync(controlFile)
        ? JSON.parse(fs.readFileSync(controlFile, "utf8") || "{}")
        : {};
      next.failureHold = Boolean(isActive);
      if (isActive) {
        next.paused = false;
        next.stopRequested = false;
      }
      fs.writeFileSync(controlFile, JSON.stringify(next, null, 2), "utf8");
    } catch (_err) {
      // non-fatal
    }
  }

  test.afterEach(async ({ page }, testInfo) => {
    const shouldHoldOnFailure = process.env.HOLD_BROWSER_ON_FAILURE === "1";
    const continueOnFailMode = process.env.CONTINUE_ON_FAIL === "1";
    const failed = testInfo.status !== testInfo.expectedStatus;
    if (shouldPersistAuthState && testInfo.status === "passed") {
      try {
        if (!fs.existsSync(runtimeDir)) {
          fs.mkdirSync(runtimeDir, { recursive: true });
        }
        await page.context().storageState({ path: authStateFile });
      } catch (err) {
      }
    }
    if (shouldHoldOnFailure && failed && !continueOnFailMode) {
      try {
        await page.bringToFront();
      } catch (_err) {
      }
      setFailureHoldControl(true);
      // Keep the failed browser state open until the run process is explicitly stopped.
      await new Promise(() => {});
    }
    setFailureHoldControl(false);
  });
}

module.exports = {
  test,
  expect: base.expect
};
