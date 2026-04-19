const { expect } = require("@playwright/test");
const liveState = require("../ui/liveState");
const { BASE_URL } = require("../../config/baseUrl");

const ACTION_SETTLE_MS = parseTimeout(process.env.ACTION_SETTLE_MS, 180);

function interpolate(input, vars) {
  return String(input ?? "").replace(/\$\{([^}]+)\}/g, (_all, key) => {
    const value = vars[key];
    if (value === undefined || value === null) {
      return "";
    }
    return String(value);
  });
}

function interpolateForSendKeys(input, vars) {
  return String(input ?? "").replace(/\$\{([^}]+)\}/g, (all, key) => {
    if (/^KEY_[A-Z_]+$/.test(key)) {
      return all;
    }
    const value = vars[key];
    if (value === undefined || value === null) {
      return "";
    }
    return String(value);
  });
}

function parseTimeout(raw, fallback) {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function cssEscape(value) {
  return value.replace(/([ !\\"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\\\$1");
}

function normalizeDemoLoginKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/\s+/g, "-");
}

function resolveDemoLoginKey(vars = {}) {
  const fromVars = vars && typeof vars === "object" ? normalizeDemoLoginKey(vars.__demoLoginKey) : "";
  const fromEnv = normalizeDemoLoginKey(process.env.DEMO_LOGIN_KEY || "");
  return fromVars || fromEnv || "manager";
}

function buildDemoLoginSelector(loginKey) {
  return `css=#login_form_demo_details_choices button[data-link*="demoLogin '${loginKey}'"]`;
}

function toLocator(page, rawTarget) {
  if (rawTarget.startsWith("css=")) {
    return page.locator(rawTarget.slice(4));
  }
  if (rawTarget.startsWith("id=")) {
    return page.locator("#" + cssEscape(rawTarget.slice(3)));
  }
  if (rawTarget.startsWith("xpath=")) {
    return page.locator("xpath=" + rawTarget.slice(6));
  }
  if (rawTarget.startsWith("linkText=")) {
    return page.getByRole("link", { name: rawTarget.slice(9), exact: false });
  }
  if (rawTarget.startsWith("//")) {
    return page.locator("xpath=" + rawTarget);
  }
  return page.locator(rawTarget);
}

function toFrameLocatorTarget(rawTarget) {
  if (rawTarget.startsWith("css=")) {
    return rawTarget.slice(4);
  }
  if (rawTarget.startsWith("id=")) {
    return "#" + cssEscape(rawTarget.slice(3));
  }
  if (rawTarget.startsWith("xpath=")) {
    return "xpath=" + rawTarget.slice(6);
  }
  if (rawTarget.startsWith("//")) {
    return "xpath=" + rawTarget;
  }
  return rawTarget;
}

async function waitForTargetInAnyContext(page, rawTarget, state, timeout) {
  const mainLocator = toLocator(page, rawTarget).first();
  const frameTarget = toFrameLocatorTarget(rawTarget);
  const frameWaiters = page
    .frames()
    .filter((frame) => frame !== page.mainFrame())
    .map((frame) => frame.locator(frameTarget).first().waitFor({ state, timeout }));
  const waiters = [mainLocator.waitFor({ state, timeout }), ...frameWaiters];
  try {
    await Promise.any(waiters.map((promise) => promise.then(() => true)));
  } catch (_err) {
    // Re-run against main context for a clear/consistent error path.
    await mainLocator.waitFor({ state, timeout });
  }
}

async function isTargetVisibleInAnyContext(page, rawTarget, timeout) {
  const mainVisible = await toLocator(page, rawTarget)
    .first()
    .isVisible({ timeout })
    .catch(() => false);
  if (mainVisible) return true;

  const frameTarget = toFrameLocatorTarget(rawTarget);
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const visible = await frame
      .locator(frameTarget)
      .first()
      .isVisible({ timeout })
      .catch(() => false);
    if (visible) return true;
  }
  return false;
}

function resolveOpenTarget(target, baseUrl) {
  if (/^https?:\/\//i.test(target)) {
    return target;
  }
  if (target.startsWith("#")) {
    return baseUrl.replace(/\/$/, "") + "/" + target;
  }
  return new URL(target, baseUrl).toString();
}

function isBaseLandingTarget(resolvedTarget, baseUrl) {
  const baseWithSlash = String(baseUrl || "").replace(/\/+$/, "") + "/";
  const normalizedTarget = String(resolvedTarget || "").replace(/\/+$/, "") + "/";
  return normalizedTarget === baseWithSlash;
}

function isLikelyLoginContext(value) {
  const raw = String(value || "").toLowerCase();
  return (
    raw.includes("login") ||
    raw.includes("login_form_demo_details") ||
    raw.includes("#login-form-container") ||
    raw.includes("linktext=log out")
  );
}

async function maybeRecoverLogin(page, vars, actionTarget) {
  if (process.env.AUTO_LOGIN_RECOVERY === "0" || process.env.REUSE_SINGLE_BROWSER !== "1") {
    return false;
  }
  const safeVars = vars && typeof vars === "object" ? vars : {};
  if (safeVars.__loginRecoveryInProgress) {
    return false;
  }
  if (isLikelyLoginContext(actionTarget)) {
    return false;
  }
  const loginVisible = await toLocator(page, "css=#login-form-container")
    .first()
    .isVisible({ timeout: 1200 })
    .catch(() => false);
  const landedOnLoginUrl = String(page.url() || "").toLowerCase().includes("login");
  if (!loginVisible && !landedOnLoginUrl) {
    return false;
  }
  const reopenTarget = safeVars.__lastOpenTarget;
  const recoveryTarget = reopenTarget || String(actionTarget || "");
  if (safeVars.__loginRecoveryFailedTarget && safeVars.__loginRecoveryFailedTarget === recoveryTarget) {
    throw new Error(`Auto login recovery already failed for target: ${recoveryTarget}`);
  }
  safeVars.__loginRecoveryInProgress = true;
  safeVars.__loginRecoveryTarget = recoveryTarget;
  try {
    await loginAsDemoUser(page, safeVars);

    if (reopenTarget && !isBaseLandingTarget(reopenTarget, BASE_URL) && !isLikelyLoginContext(reopenTarget)) {
      await page.goto(reopenTarget, { timeout: HELPER_TIMEOUT_MS });
    }
    const stillOnLogin =
      String(page.url() || "").toLowerCase().includes("login") ||
      (await toLocator(page, "css=#login-form-container")
        .first()
        .isVisible({ timeout: 1200 })
        .catch(() => false));
    if (stillOnLogin) {
      safeVars.__loginRecoveryFailedTarget = recoveryTarget;
      throw new Error(`Auto login recovery failed; still on login screen for target: ${recoveryTarget}`);
    }
    safeVars.__loginRecoveryFailedTarget = "";
    return true;
  } finally {
    safeVars.__loginRecoveryInProgress = false;
  }
}

function parseLiteral(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function resolveToken(token, vars) {
  const trimmed = String(token ?? "").trim();
  const directVarMatch = trimmed.match(/^\$\{([^}]+)\}$/);
  if (directVarMatch) {
    return vars[directVarMatch[1]];
  }
  if (Object.hasOwn(vars, trimmed)) {
    return vars[trimmed];
  }
  return parseLiteral(trimmed);
}

function parseExpectedValue(value, vars) {
  if (!String(value ?? "").trim()) {
    return true;
  }
  return resolveToken(value, vars);
}

function evaluateExpression(expression, vars) {
  const resolved = String(expression ?? "").replace(/\$\{([^}]+)\}/g, (_all, key) => {
    return JSON.stringify(vars[key]);
  });
  return Boolean(Function('"use strict"; return (' + resolved + ");")());
}

function resolveArrayToken(token, vars, commandId) {
  const resolved = resolveToken(token, vars);
  if (!Array.isArray(resolved)) {
    throw new Error('forEach source "' + token + '" did not resolve to an array (command ' + commandId + ")");
  }
  return resolved;
}

function mapSeleniumKey(key) {
  const map = {
    KEY_ENTER: "Enter",
    KEY_TAB: "Tab",
    KEY_ARROW_DOWN: "ArrowDown",
    KEY_ARROW_UP: "ArrowUp",
    KEY_ARROW_LEFT: "ArrowLeft",
    KEY_ARROW_RIGHT: "ArrowRight",
    KEY_BACK_SPACE: "Backspace",
    KEY_DELETE: "Delete",
    KEY_ESCAPE: "Escape",
    KEY_HOME: "Home",
    KEY_END: "End"
  };
  return map[key] ?? key.replace(/^KEY_/, "");
}

async function applySendKeys(locator, raw) {
  const keyPattern = /\$\{(KEY_[A-Z_]+)\}/g;
  let cursor = 0;
  let match;
  while ((match = keyPattern.exec(raw)) !== null) {
    const start = match.index;
    if (start > cursor) {
      await locator.type(raw.slice(cursor, start));
    }
    await locator.press(mapSeleniumKey(match[1]));
    cursor = keyPattern.lastIndex;
  }
  if (cursor < raw.length) {
    await locator.type(raw.slice(cursor));
  }
}

async function applySelect(locator, rawValue) {
  if (rawValue.startsWith("index=")) {
    await locator.selectOption({ index: Number.parseInt(rawValue.slice(6), 10) });
    return;
  }
  if (rawValue.startsWith("value=")) {
    await locator.selectOption({ value: rawValue.slice(6) });
    return;
  }
  if (rawValue.startsWith("label=")) {
    await locator.selectOption({ label: rawValue.slice(6) });
    return;
  }
  await locator.selectOption(rawValue);
}

function compactValue(value) {
  const raw = String(value ?? "").replace(/\s+/g, " ").trim();
  return raw.length > 90 ? `${raw.slice(0, 90)}...` : raw;
}

async function settleAfterAction(page) {
  if (ACTION_SETTLE_MS <= 0) {
    return;
  }
  await page.waitForTimeout(ACTION_SETTLE_MS);
}

const CONTINUE_ON_FAIL = process.env.CONTINUE_ON_FAIL === "1";
const FAIL_GRACE_MS = parseTimeout(process.env.FAIL_GRACE_MS, 10000);
const HELPER_TIMEOUT_MS = parseTimeout(process.env.HELPER_TIMEOUT_MS, 5000);
const CLICK_TIMEOUT_MS = parseTimeout(process.env.CLICK_TIMEOUT_MS, 5000);
const LOADING_TIMEOUT_MS = parseTimeout(process.env.LOADING_TIMEOUT_MS, 10000);
const ABORT_SUBTEST_ON_STEP_FAIL = process.env.ABORT_SUBTEST_ON_STEP_FAIL !== "0";
const abortedTestKeys = new Set();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function shouldRetryAfterFailure(stepLabel, message) {
  const step = String(stepLabel || "").toLowerCase();
  const errorMessage = String(message || "").toLowerCase();
  const timeoutLike =
    errorMessage.includes("timeout") ||
    errorMessage.includes("intercepts pointer events") ||
    errorMessage.includes("element is not attached");
  const expensiveStep =
    step.startsWith("click ") || step.startsWith("waitvisible ") || step.startsWith("waitpresent ");
  return !(timeoutLike && expensiveStep);
}

function resolveStepTimeout(rawValue, fallbackMs) {
  const raw = String(rawValue ?? "").trim();
  if (!raw) {
    return fallbackMs;
  }
  return parseTimeout(raw, fallbackMs);
}

function capLoadingTimeout(resolvedTarget, timeout) {
  const target = String(resolvedTarget || "").toLowerCase();
  if (target.includes(".loading-text")) {
    return Math.min(timeout, LOADING_TIMEOUT_MS);
  }
  return timeout;
}

async function withUiStep(stepLabel, action) {
  const gate = process.env.LIVE_CONTROL_UI === "1" ? await liveState.awaitControl(stepLabel) : { skip: false };
  if (gate.skip) {
    const skipPointer = process.env.LIVE_CONTROL_UI === "1" ? liveState.startStep(`${stepLabel} (skipped)`) : null;
    if (skipPointer) {
      liveState.endStep(skipPointer, "skipped", null);
    }
    return;
  }

  const pointer = process.env.LIVE_CONTROL_UI === "1" ? liveState.startStep(stepLabel) : null;
  if (pointer && ABORT_SUBTEST_ON_STEP_FAIL && abortedTestKeys.has(pointer.testKey)) {
    if (process.env.LIVE_CONTROL_UI === "1") {
      liveState.endStep(pointer, "skipped", "Skipped because an earlier step in this subtest already soft-failed.");
    }
    return;
  }
  try {
    await action();
    if (pointer) {
      liveState.endStep(pointer, "passed", null);
    }
  } catch (err) {
    if (!CONTINUE_ON_FAIL) {
      if (pointer) {
        liveState.endStep(pointer, "failed", err.message);
      }
      throw err;
    }

    const initialMessage = err?.message || String(err);
    const allowRetry = shouldRetryAfterFailure(stepLabel, initialMessage);
    if (!allowRetry) {
      if (pointer) {
        liveState.endStep(pointer, "failed", `Soft-fail: ${initialMessage}`);
        if (ABORT_SUBTEST_ON_STEP_FAIL) {
          abortedTestKeys.add(pointer.testKey);
        }
      }
      if (process.env.LIVE_CONTROL_UI === "1") {
        liveState.addLog(`[continue-on-fail] Soft-fail without retry: ${stepLabel}`);
      }
      return;
    }

    if (process.env.LIVE_CONTROL_UI === "1") {
      liveState.addLog(`[continue-on-fail] Step failed, waiting ${FAIL_GRACE_MS}ms then retry: ${stepLabel}`);
    }

    await sleep(FAIL_GRACE_MS);
    try {
      await action();
      if (pointer) {
        liveState.endStep(pointer, "passed", `Recovered after retry (${FAIL_GRACE_MS}ms grace).`);
      }
      if (process.env.LIVE_CONTROL_UI === "1") {
        liveState.addLog(`[continue-on-fail] Recovered step after retry: ${stepLabel}`);
      }
    } catch (retryErr) {
      const retryMessage = retryErr?.message || String(retryErr);
      if (pointer) {
        liveState.endStep(pointer, "failed", `Soft-fail: ${initialMessage} | Retry-fail: ${retryMessage}`);
        if (ABORT_SUBTEST_ON_STEP_FAIL) {
          abortedTestKeys.add(pointer.testKey);
        }
      }
      if (process.env.LIVE_CONTROL_UI === "1") {
        liveState.addLog(`[continue-on-fail] Soft-fail after retry: ${stepLabel}`);
      }
      // Diagnostic mode: continue after logging failure.
    }
  }
}

async function open(page, target, vars) {
  const resolvedTarget = resolveOpenTarget(interpolate(target, vars), BASE_URL);
  if (vars && typeof vars === "object") {
    vars.__lastOpenTarget = resolvedTarget;
  }
  await withUiStep(`open ${compactValue(resolvedTarget)}`, async () => {
    await page.goto(resolvedTarget, { timeout: HELPER_TIMEOUT_MS });
    if (!isBaseLandingTarget(resolvedTarget, BASE_URL) && !isLikelyLoginContext(resolvedTarget)) {
      await maybeRecoverLogin(page, vars, resolvedTarget);
    }
  });
}

async function waitForElementVisible(page, target, value, vars) {
  const resolvedTarget = interpolate(target, vars);
  const timeout = capLoadingTimeout(
    resolvedTarget,
    resolveStepTimeout(interpolate(value, vars), HELPER_TIMEOUT_MS)
  );
  await withUiStep(`waitVisible ${compactValue(resolvedTarget)} <= ${timeout}`, async () => {
    await maybeRecoverLogin(page, vars, resolvedTarget);
    await waitForTargetInAnyContext(page, resolvedTarget, "visible", timeout);
  });
}

async function scrollToAndWaitVisible(page, target, value, vars) {
  // Some screens lazy-render only after page scroll.
  await page.mouse.wheel(0, 4000);
  await waitForElementVisible(page, target, value, vars);
}

async function waitForElementPresent(page, target, value, vars) {
  const timeout = resolveStepTimeout(interpolate(value, vars), HELPER_TIMEOUT_MS);
  const resolvedTarget = interpolate(target, vars);
  await withUiStep(`waitPresent ${compactValue(resolvedTarget)} <= ${timeout}`, async () => {
    await maybeRecoverLogin(page, vars, resolvedTarget);
    await waitForTargetInAnyContext(page, resolvedTarget, "attached", timeout);
  });
}

async function waitForElementNotVisible(page, target, value, vars) {
  const resolvedTarget = interpolate(target, vars);
  const timeout = capLoadingTimeout(
    resolvedTarget,
    resolveStepTimeout(interpolate(value, vars), HELPER_TIMEOUT_MS)
  );
  await withUiStep(`waitHidden ${compactValue(resolvedTarget)} <= ${timeout}`, async () => {
    await toLocator(page, resolvedTarget).first().waitFor({ state: "hidden", timeout });
  });
}

async function waitForElementNotPresent(page, target, value, vars) {
  const timeout = resolveStepTimeout(interpolate(value, vars), HELPER_TIMEOUT_MS);
  const resolvedTarget = interpolate(target, vars);
  await withUiStep(`waitDetached ${compactValue(resolvedTarget)} <= ${timeout}`, async () => {
    await toLocator(page, resolvedTarget).first().waitFor({ state: "detached", timeout });
  });
}

async function isElementVisible(page, target, value, vars) {
  const timeout = parseTimeout(interpolate(value, vars), 1200);
  const resolvedTarget = interpolate(target, vars);
  let visible = false;
  await withUiStep(`checkVisible ${compactValue(resolvedTarget)} <= ${timeout}`, async () => {
    visible = await isTargetVisibleInAnyContext(page, resolvedTarget, timeout);
  });
  return visible;
}

async function waitForLoadingToSettle(page, vars = {}, visibleTimeout = "5000", hiddenTimeout = "15000") {
  const loadingVisible = await isElementVisible(page, "css=.loading-text", visibleTimeout, vars);
  if (loadingVisible) {
    await waitForElementNotVisible(page, "css=.loading-text", hiddenTimeout, vars);
  }
}

async function resolveTableState(page, target, value, vars) {
  const resolvedTarget = interpolate(target, vars);
  const timeout = resolveStepTimeout(interpolate(value, vars), HELPER_TIMEOUT_MS);
  const noRecordsSelector = `${resolvedTarget} tr.no-records-found`;
  const dataRowSelector = `${resolvedTarget} tbody > tr:not(.no-records-found)`;

  await withUiStep(`tableState ${compactValue(resolvedTarget)} <= ${timeout}`, async () => {
    await toLocator(page, resolvedTarget).first().waitFor({ state: "visible", timeout });
    await page.waitForFunction(
      ({ noSelector, dataSelector }) => {
        const noRows = document.querySelectorAll(noSelector).length;
        const dataRows = document.querySelectorAll(dataSelector).length;
        return noRows > 0 || dataRows > 0;
      },
      { noSelector: noRecordsSelector, dataSelector: dataRowSelector },
      { timeout }
    );
  });

  const noRecordsCount = await toLocator(page, noRecordsSelector).count().catch(() => 0);
  if (noRecordsCount > 0) return "empty";
  const dataRowsCount = await toLocator(page, dataRowSelector).count().catch(() => 0);
  if (dataRowsCount > 0) return "rows";
  return "unknown";
}

async function openFirstTableRowOrConfirmEmpty(page, tableTarget, vars = {}, options = {}) {
  const tableSelector = interpolate(tableTarget, vars);
  const timeout = String(options.timeout || String(HELPER_TIMEOUT_MS));
  const noRecordsSelector = options.noRecordsSelector || "css=tr.no-records-found";
  const firstRowSelector =
    options.firstRowSelector || "css=tbody > tr:not(.no-records-found):first-child > td:first-child";

  const state = await resolveTableState(page, tableSelector, timeout, vars);
  if (state === "empty") {
    await waitForElementVisible(page, noRecordsSelector, "10000", vars);
    return "empty";
  }
  if (state === "rows") {
    await click(page, firstRowSelector, vars);
    return "rows";
  }
  throw new Error("Table loaded but neither no-records row nor data rows were found.");
}

async function clickFirstRowIfPresent(page, vars = {}, options = {}) {
  const noRecordsSelector = options.noRecordsSelector || "css=.no-records-found";
  const rowSelector = options.rowSelector || "css=tbody > tr:not(.no-records-found):first-child > td:first-child";
  const checkTimeout = String(options.checkTimeout || "1200");
  const rowTimeout = String(options.rowTimeout || String(HELPER_TIMEOUT_MS));

  const empty = await isElementVisible(page, noRecordsSelector, checkTimeout, vars);
  if (empty) {
    return false;
  }

  await waitForElementVisible(page, rowSelector, rowTimeout, vars);
  await click(page, rowSelector, vars);
  return true;
}

async function ensureLabelInputSelection(locator) {
  await locator
    .evaluate((el) => {
      if (!el) return;
      const tag = String(el.tagName || "").toLowerCase();
      let input = null;
      if (tag === "label") {
        input = el.querySelector('input[type="radio"], input[type="checkbox"]');
      } else if (tag === "input" && (el.type === "radio" || el.type === "checkbox")) {
        input = el;
      }
      if (!input || input.checked) return;
      const emitMouseSequence = (node) => {
        if (!node) return;
        ["pointerdown", "mousedown", "mouseup", "click"].forEach((eventName) => {
          node.dispatchEvent(
            new MouseEvent(eventName, { bubbles: true, cancelable: true, view: window })
          );
        });
      };
      try { input.click(); } catch (_err) { /* ignore */ }
      if (!input.checked) emitMouseSequence(input);
      if (!input.checked) {
        input.checked = true;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
      const parentLabel = tag === "label" ? el : el.closest("label");
      if (parentLabel) emitMouseSequence(parentLabel);
    })
    .catch(() => {});
}

async function click(page, target, vars) {
  const resolvedTarget = interpolate(target, vars);
  await withUiStep(`click ${compactValue(resolvedTarget)} <= ${CLICK_TIMEOUT_MS}`, async () => {
    await maybeRecoverLogin(page, vars, resolvedTarget);
    const mainLocator = toLocator(page, resolvedTarget).first();
    const mainTag = await mainLocator
      .evaluate((el) => String(el?.tagName || "").toLowerCase())
      .catch(() => "");
    try {
      await mainLocator.click({ timeout: CLICK_TIMEOUT_MS, noWaitAfter: true });
      const shouldEnsureLabelSelection = mainTag === "label" || mainTag === "input";
      if (shouldEnsureLabelSelection) {
        await ensureLabelInputSelection(mainLocator);
      }
    } catch (mainErr) {
      // Fallback: try the same selector inside iframes.
      const frameTarget = toFrameLocatorTarget(resolvedTarget);
      for (const frame of page.frames()) {
        if (frame === page.mainFrame()) continue;
        try {
          const frameLocator = frame.locator(frameTarget).first();
          await frameLocator.click({ timeout: CLICK_TIMEOUT_MS, noWaitAfter: true });
          const frameTag = await frameLocator
            .evaluate((el) => String(el?.tagName || "").toLowerCase())
            .catch(() => "");
          if (frameTag === "label" || frameTag === "input") {
            await ensureLabelInputSelection(frameLocator);
          }
          await settleAfterAction(page);
          return;
        } catch (_frameErr) { /* next frame */ }
      }

      throw mainErr;
    }
    await settleAfterAction(page);
  });
}

async function type(page, target, value, vars) {
  const resolvedTarget = interpolate(target, vars);
  const resolvedValue = interpolate(value, vars);
  await withUiStep(`type ${compactValue(resolvedTarget)} <= ${compactValue(resolvedValue)}`, async () => {
    await maybeRecoverLogin(page, vars, resolvedTarget);
    const input = toLocator(page, resolvedTarget).first();
    await input.waitFor({ state: "visible", timeout: HELPER_TIMEOUT_MS });
    await input.click({ timeout: HELPER_TIMEOUT_MS, force: true }).catch(() => {});
    await input.focus().catch(() => {});
    await input.fill("");
    await input.type(resolvedValue, { delay: 35 });
    const typedValue = await input.inputValue().catch(() => "");
    if (typedValue !== resolvedValue) {
      // Fallback for widgets that ignore fill/type without native events.
      if (resolvedTarget.startsWith("id=")) {
        const id = resolvedTarget.slice(3);
        await page.evaluate(
          ({ elementId, text }) => {
            const el = document.getElementById(elementId);
            if (!el) return;
            el.focus();
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
            if (setter) {
              setter.call(el, "");
              el.dispatchEvent(new Event("input", { bubbles: true }));
              setter.call(el, text);
            } else {
              el.value = text;
            }
            for (const c of text) {
              el.dispatchEvent(new KeyboardEvent("keydown", { key: c, bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keyup", { key: c, bubbles: true }));
            }
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            el.dispatchEvent(new Event("blur", { bubbles: true }));
          },
          { elementId: id, text: resolvedValue }
        );
      } else if (resolvedTarget.startsWith("css=")) {
        const selector = resolvedTarget.slice(4);
        await page.evaluate(
          ({ cssSelector, text }) => {
            const el = document.querySelector(cssSelector);
            if (!el) return;
            el.focus();
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
            if (setter) {
              setter.call(el, "");
              el.dispatchEvent(new Event("input", { bubbles: true }));
              setter.call(el, text);
            } else {
              el.value = text;
            }
            for (const c of text) {
              el.dispatchEvent(new KeyboardEvent("keydown", { key: c, bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keyup", { key: c, bubbles: true }));
            }
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            el.dispatchEvent(new Event("blur", { bubbles: true }));
          },
          { cssSelector: selector, text: resolvedValue }
        );
      }
    }
    await settleAfterAction(page);
  });
}

async function sendKeys(page, target, value, vars) {
  const resolvedTarget = interpolate(target, vars);
  const resolvedValue = interpolateForSendKeys(value, vars);
  await withUiStep(`sendKeys ${compactValue(resolvedTarget)}`, async () => {
    await maybeRecoverLogin(page, vars, resolvedTarget);
    await applySendKeys(toLocator(page, resolvedTarget).first(), resolvedValue);
    await settleAfterAction(page);
  });
}

async function select(page, target, value, vars) {
  const resolvedTarget = interpolate(target, vars);
  const resolvedValue = interpolate(value, vars);
  await withUiStep(`select ${compactValue(resolvedTarget)} <= ${compactValue(resolvedValue)}`, async () => {
    await maybeRecoverLogin(page, vars, resolvedTarget);
    await applySelect(toLocator(page, resolvedTarget).first(), resolvedValue);
    await settleAfterAction(page);
  });
}

async function pause(page, target, value, vars) {
  const delayMs = parseTimeout(interpolate(target, vars) || interpolate(value, vars), 0);
  await withUiStep(`pause ${delayMs}ms`, async () => {
    await page.waitForTimeout(delayMs);
  });
}

async function ensurePageBottomLoaded(page, target, value, vars) {
  const timeout = resolveStepTimeout(interpolate(target, vars) || interpolate(value, vars), 15000);
  await withUiStep(`ensurePageBottomLoaded <= ${timeout}`, async () => {
    const deadline = Date.now() + timeout;
    let stableTicks = 0;
    let previousHeight = -1;

    while (Date.now() < deadline) {
      const beforeHeight = await page.evaluate(() => {
        return Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
      });

      await page.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
      });
      await page.mouse.wheel(0, 1600);
      await page.keyboard.press("End").catch(() => {});
      await page.waitForTimeout(350);

      const snapshot = await page.evaluate(() => {
        const height = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
        const y = window.scrollY || window.pageYOffset || 0;
        const viewport = window.innerHeight || 0;
        const atBottom = y + viewport >= height - 4;
        return { height, atBottom };
      });

      if (snapshot.atBottom && snapshot.height === previousHeight && snapshot.height === beforeHeight) {
        stableTicks += 1;
      } else {
        stableTicks = 0;
      }
      previousHeight = snapshot.height;

      if (stableTicks >= 2) {
        return;
      }
    }
  });
}

async function ensureTypeaheadReady(page, target, value, vars) {
  const inputSelector = interpolate(target, vars);
  const seedText = interpolate(value, vars) || "48 x";
  const menuSelector = "css=.tt-input.palletType ~ .tt-menu";
  await withUiStep(`ensureTypeaheadReady ${compactValue(inputSelector)} <= ${compactValue(seedText)}`, async () => {
    await waitForElementVisible(page, inputSelector, "15000", vars);
    const inputLocator = toLocator(page, inputSelector).first();
    const menuIsReady = async () => {
      return page.evaluate(() => {
        const menu =
          document.querySelector(".tt-menu[style*='display: block']") ||
          document.querySelector(".tt-menu:not([style*='display: none'])");
        if (!menu) return false;
        return menu.querySelectorAll(".tt-suggestion.tt-selectable").length > 0;
      });
    };

    // Try user-like interaction first (click + type + down key).
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await inputLocator.click({ timeout: 5000, force: true });
        await inputLocator.fill("");
        await inputLocator.type(seedText, { delay: 35 });
        await inputLocator.press("ArrowDown").catch(() => {});
        await page.waitForTimeout(350);
        if (await menuIsReady()) {
          return;
        }
      } catch (_err) {
        // Continue into JS fallback.
      }
    }

    // JS fallback for stubborn typeahead widgets.
    await runScript(
      page,
      `const seed = ${JSON.stringify(seedText)};
const input =
  document.querySelector('input.tt-input.palletType') ||
  document.querySelector('${inputSelector.startsWith("css=") ? inputSelector.slice(4).replace(/'/g, "\\'") : "input.tt-input"}') ||
  document.querySelector('input.tt-input');
if (input) {
  input.focus();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, '');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  setter.call(input, seed);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keyup', { key: seed.slice(-1) || 'x', bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown', bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}`,
      vars
    );
    await waitForElementVisible(page, menuSelector, "10000", vars);
    await page.waitForTimeout(300);
  });
}

async function selectTypeaheadFirst(page, target, value, vars) {
  const suggestionSelector = interpolate(target, vars) || "css=.tt-input.palletType ~ .tt-menu .tt-suggestion:first-of-type";
  const timeout = resolveStepTimeout(interpolate(value, vars), 10000);
  await withUiStep(`selectTypeaheadFirst ${compactValue(suggestionSelector)} <= ${timeout}`, async () => {
    const readTypeaheadInput = async () =>
      page.evaluate(() => {
        const input = document.querySelector("input.tt-input.palletType") || document.querySelector("input.tt-input");
        return input ? String(input.value || "").trim() : "";
      });

    await waitForElementVisible(page, suggestionSelector, String(timeout), vars);
    const beforeValue = await readTypeaheadInput();

    try {
      await toLocator(page, suggestionSelector).first().click({ timeout, force: true });
    } catch (clickErr) {
      if (!suggestionSelector.startsWith("css=")) {
        throw clickErr;
      }
      const cssSelector = suggestionSelector.slice(4);
      const clicked = await page.evaluate((selector) => {
        const el = document.querySelector(selector);
        if (!el) return false;
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        const text = (el.textContent || "").replace(/\s+/g, " ").trim();
        const typeaheadWrap = el.closest(".twitter-typeahead");
        const input =
          (typeaheadWrap && typeaheadWrap.querySelector("input.tt-input")) ||
          document.querySelector("input.tt-input.palletType") ||
          document.querySelector("input.tt-input");
        if (input && text) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
          setter.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
        ["pointerdown", "mousedown", "mouseup", "click"].forEach((eventName) => {
          el.dispatchEvent(new MouseEvent(eventName, { bubbles: true, cancelable: true, view: window }));
        });
        if (input) {
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
        }
        return true;
      }, cssSelector);
      if (!clicked) {
        throw clickErr;
      }
    }

    let afterValue = await readTypeaheadInput();
    if (afterValue && afterValue !== beforeValue) {
      return;
    }

    // Last-resort fallback for typeahead widgets: pick first visible suggestion and confirm via Enter.
    const selected = await page.evaluate(() => {
      const menu =
        document.querySelector(".tt-menu[style*='display: block']") ||
        document.querySelector(".tt-menu:not([style*='display: none'])") ||
        document.querySelector(".tt-menu");
      if (!menu) return false;
      const first = menu.querySelector(".tt-suggestion.tt-selectable");
      if (!first) return false;
      const text = (first.textContent || "").replace(/\s+/g, " ").trim();
      const input =
        document.querySelector("input.tt-input.palletType") ||
        document.querySelector("input.tt-input");
      if (!input) return false;
      input.focus();
      first.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      first.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      first.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      if (text) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(input, text);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
      return true;
    });

    if (!selected) {
      throw new Error("Could not select first typeahead suggestion.");
    }
    await page.waitForTimeout(200);
    afterValue = await readTypeaheadInput();
    if (!afterValue || afterValue === beforeValue) {
      throw new Error("Typeahead first suggestion did not update input value.");
    }
  });
}

async function evaluateBrowserScript(page, rawScript) {
  const script = String(rawScript ?? "");
  return page.evaluate((body) => {
    const trimmed = body.trim();
    try {
      return Function(trimmed)();
    } catch (err) {
      if (!/\breturn\b/.test(trimmed)) {
        return Function(`return (${trimmed});`)();
      }
      throw err;
    }
  }, script);
}

async function runScript(page, target, vars) {
  const script = interpolate(target, vars);
  await withUiStep(`runScript ${compactValue(script)}`, async () => {
    await evaluateBrowserScript(page, script);
  });
}

async function executeScript(page, target, value, vars) {
  const script = interpolate(target, vars);
  let result;
  await withUiStep(`executeScript ${compactValue(script)}`, async () => {
    result = await evaluateBrowserScript(page, script);
  });
  const outVar = String(value ?? "").trim();
  if (outVar) {
    vars[outVar] = result;
  }
}

async function assertValue(target, value, vars) {
  const resolvedTarget = interpolate(target, vars);
  const resolvedValue = interpolate(value, vars);
  await withUiStep(`assertValue ${compactValue(resolvedTarget)} == ${compactValue(resolvedValue)}`, async () => {
    const actual = resolveToken(resolvedTarget, vars);
    const expected = parseExpectedValue(resolvedValue, vars);
    expect(actual).toEqual(expected);
  });
}

async function assertElementNotPresent(page, target, vars) {
  const resolvedTarget = interpolate(target, vars);
  await withUiStep(`assertNotPresent ${compactValue(resolvedTarget)}`, async () => {
    await expect(toLocator(page, resolvedTarget)).toHaveCount(0, { timeout: 10000 });
  });
}

async function hasActiveUserSession(page) {
  try {
    const hasDashboardTabs = await toLocator(page, "id=dashboard_tabs").first().isVisible();
    if (hasDashboardTabs) return true;
  } catch (_err) {
    // ignore
  }
  try {
    const hasProfileIcon = await toLocator(page, "css=div.notification-icon.profile").first().isVisible();
    if (hasProfileIcon) return true;
  } catch (_err) {
    // ignore
  }
  return false;
}

async function loginAsDemoUser(page, vars = {}) {
  if (process.env.REUSE_SINGLE_BROWSER === "1") {
    const alreadyLoggedIn = await hasActiveUserSession(page);
    if (alreadyLoggedIn) {
      await withUiStep("reuseLoggedInSession", async () => {});
      return;
    }
  }

  await open(page, "/", vars);
  if (process.env.REUSE_SINGLE_BROWSER === "1") {
    const alreadyLoggedInAfterOpen = await hasActiveUserSession(page);
    if (alreadyLoggedInAfterOpen) {
      await withUiStep("reuseLoggedInSession", async () => {});
      return;
    }
  }
  await waitForElementVisible(page, "css=#login-form-container", "30000", vars);
  await executeScript(
    page,
    "return ( document.getElementById( \"login_form_demo_details\" ) !== null ) ",
    "hasLogin",
    vars
  );

  if (evaluateExpression("${hasLogin} === true", vars)) {
    const loginKey = resolveDemoLoginKey(vars);
    const preferredSelector = buildDemoLoginSelector(loginKey);
    const fallbackSelector = buildDemoLoginSelector("manager");
    try {
      await waitForElementVisible(page, preferredSelector, "10000", vars);
      await click(page, preferredSelector, vars);
    } catch (_loginErr) {
      await waitForElementVisible(page, fallbackSelector, "10000", vars);
      await click(page, fallbackSelector, vars);
    }
  }

  await scrollToAndWaitVisible(page, "id=dashboard_tabs", "30000", vars);
}

// Opinionated aliases for easier authoring.
async function wait(page, target, value, vars) {
  return waitForElementVisible(page, target, value, vars);
}

async function waitVisible(page, target, value, vars) {
  return waitForElementVisible(page, target, value, vars);
}

async function waitPresent(page, target, value, vars) {
  return waitForElementPresent(page, target, value, vars);
}

async function waitHidden(page, target, value, vars) {
  return waitForElementNotVisible(page, target, value, vars);
}

async function waitDetached(page, target, value, vars) {
  return waitForElementNotPresent(page, target, value, vars);
}

async function input(page, target, value, vars) {
  return type(page, target, value, vars);
}

async function script(page, target, vars) {
  return runScript(page, target, vars);
}

async function assertNotPresent(page, target, vars) {
  return assertElementNotPresent(page, target, vars);
}

async function login(page, vars = {}) {
  return loginAsDemoUser(page, vars);
}

module.exports = {
  open,
  wait,
  waitVisible,
  waitPresent,
  waitHidden,
  waitDetached,
  waitForElementVisible,
  scrollToAndWaitVisible,
  waitForElementPresent,
  waitForElementNotVisible,
  waitForElementNotPresent,
  isElementVisible,
  waitForLoadingToSettle,
  resolveTableState,
  openFirstTableRowOrConfirmEmpty,
  clickFirstRowIfPresent,
  click,
  type,
  input,
  sendKeys,
  select,
  pause,
  ensurePageBottomLoaded,
  ensureTypeaheadReady,
  selectTypeaheadFirst,
  runScript,
  script,
  executeScript,
  assertValue,
  assertElementNotPresent,
  assertNotPresent,
  loginAsDemoUser,
  login,
  evaluateExpression,
  resolveArrayToken
};
