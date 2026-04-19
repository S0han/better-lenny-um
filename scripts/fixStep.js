const fs = require("fs");
const path = require("path");

const rootDir = process.cwd();
const inputPath = path.join(rootDir, "fix-input.md");
const outputPath = path.join(rootDir, "fix-output.md");

function readFileSafe(filePath) {
  if (!fs.existsSync(filePath)) return "";
  return fs.readFileSync(filePath, "utf8");
}

function normalizeHeading(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function parseSections(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const sections = [];
  let current = null;
  for (const line of lines) {
    const headingMatch = line.match(/^##\s+(.+?)\s*$/);
    if (headingMatch) {
      if (current) sections.push(current);
      current = { title: headingMatch[1], body: [] };
      continue;
    }
    if (current) current.body.push(line);
  }
  if (current) sections.push(current);
  return sections;
}

function getSection(markdown, aliases) {
  const normalizedAliases = aliases.map((a) => normalizeHeading(a));
  const sections = parseSections(markdown);
  const found = sections.find((s) => {
    const actual = normalizeHeading(s.title);
    return normalizedAliases.some(
      (expected) =>
        actual === expected ||
        actual.includes(expected) ||
        expected.includes(actual) ||
        actual.startsWith(expected) ||
        expected.startsWith(actual)
    );
  });
  return found ? found.body.join("\n").trim() : "";
}

function listFeatureSpecFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absoluteChild = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFeatureSpecFiles(absoluteChild));
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".spec.js")) continue;
    files.push(path.relative(rootDir, absoluteChild).replace(/\\/g, "/"));
  }
  return files.sort();
}

function resolveFeatureSpecByName(inputName) {
  const trimmed = String(inputName || "").trim();
  if (!trimmed) return "";
  const specs = listFeatureSpecFiles(path.join(rootDir, "tests"));
  const exactMatch = specs.find((spec) => spec === trimmed);
  if (exactMatch) return exactMatch;
  const basenameMatch = specs.find((spec) => path.basename(spec) === trimmed);
  return basenameMatch || "";
}

function resolveTestFileInput(raw) {
  const input = String(raw || "").trim();
  if (!input) return "";
  if (input.includes("/") || input.includes("\\")) {
    const normalized = input.replace(/\\/g, "/");
    const resolved = resolveFeatureSpecByName(normalized);
    return resolved || normalized;
  }
  const resolved = resolveFeatureSpecByName(input);
  return resolved || `tests/${input}`;
}

function normalizeIntent(intentRaw) {
  const value = String(intentRaw || "").trim();
  if (!value) return "";
  return value.replace(/\s+/g, " ");
}

function parseFailingStep(stepText) {
  const lines = String(stepText || "")
    .split("\n")
    .map((v) => v.trim())
    .filter(Boolean);
  const line =
    lines.find((v) => /^await\s+h\./.test(v)) ||
    lines.find((v) => !v.startsWith("//")) ||
    lines[0] ||
    "";
  const normalizedLine = line
    .replace(/\bwaitforelementvisible\b/gi, "waitForElementVisible")
    .replace(/\bwaitforelementpresent\b/gi, "waitForElementPresent")
    .replace(/\bwaitforelementnotvisible\b/gi, "waitForElementNotVisible")
    .replace(/\bwaitforelementnotpresent\b/gi, "waitForElementNotPresent");
  const methodMatch = normalizedLine.match(/await\s+h\.(\w+)\s*\(/);
  const targetMatch = normalizedLine.match(/await\s+h\.\w+\s*\(\s*page\s*,\s*["'`](.*?)["'`]/);
  return {
    line: normalizedLine.trim(),
    method: methodMatch ? methodMatch[1] : "click",
    target: targetMatch ? targetMatch[1] : ""
  };
}

function dedupeNonEmpty(items) {
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const value = String(item || "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function titleToVarName(value, fallback = "target") {
  const cleaned = String(value || "")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .map((part, idx) => {
      const lower = part.toLowerCase();
      return idx === 0 ? lower : lower[0].toUpperCase() + lower.slice(1);
    })
    .join("");
  const base = cleaned || fallback;
  return /^\d/.test(base) ? `x${base}` : base;
}

function deriveReadableLabel(step, parsedElement) {
  if (parsedElement.text) {
    const compact = parsedElement.text.replace(/\s+/g, " ").trim();
    return compact.length > 80 ? `${compact.slice(0, 80)}...` : compact;
  }
  const linkTextMatch = String(step.target || "").match(/^linkText=(.+)$/);
  if (linkTextMatch) return linkTextMatch[1].trim();
  const idMatch = String(step.target || "").match(/^id=(.+)$/);
  if (idMatch) return `element #${idMatch[1].trim()}`;
  return step.target || "target element";
}

function describeAction(method, label) {
  if (method === "click") return `Click "${label}".`;
  if (method === "assertValue") return `Verify "${label}" has the expected value.`;
  if (method.startsWith("waitForElementVisible")) return `Wait until "${label}" is visible.`;
  if (method.startsWith("waitForElementPresent")) return `Wait until "${label}" is present.`;
  if (method.startsWith("waitForElementNotVisible")) return `Wait until "${label}" is hidden.`;
  if (method.startsWith("waitForElementNotPresent")) return `Wait until "${label}" is removed.`;
  return `Run "${method}" for "${label}".`;
}

function extractIntentCodeLines(intentRaw) {
  const raw = String(intentRaw || "");
  const matches = raw.match(/await\s+h\.[^;]+;/g) || [];
  return dedupeNonEmpty(matches.map((line) => line.trim()));
}

function parseAssertValueLine(line) {
  const match = String(line || "").match(/await\s+h\.assertValue\(\s*["'`](.+?)["'`]\s*,\s*["'`](.+?)["'`]/);
  if (!match) return null;
  return { varName: match[1], expected: match[2] };
}

function parseExecuteScriptOutVar(line) {
  const match = String(line || "").match(/await\s+h\.executeScript\(\s*page\s*,\s*["'`][\s\S]*?["'`]\s*,\s*["'`](.+?)["'`]\s*,\s*vars\s*\)\s*;/);
  if (!match) return "";
  return match[1];
}

function parseExpectedLiteral(rawExpected) {
  const value = String(rawExpected || "").trim();
  if (value === "true") return "true";
  if (value === "false") return "false";
  if (/^-?\d+(\.\d+)?$/.test(value)) return value;
  return JSON.stringify(value);
}

function extractTypeaheadSeed(intentRaw, elementText) {
  const combined = `${String(intentRaw || "")} ${String(elementText || "")}`;
  const match = combined.match(/\b\d{1,3}\s*[xX]\b/);
  if (!match) return "48 x";
  return match[0].replace(/\s+/g, " ").trim().toLowerCase();
}

function deriveTypeaheadActions(intentRaw) {
  const text = String(intentRaw || "").toLowerCase();
  const hasKeyActionWord = /\b(hit|press|key|button)\b/.test(text);
  const hasNavigateWord = /\b(select|choose|open|show|trigger)\b/.test(text);
  return {
    useEnter: text.includes("enter") || /\bpress\s+key\b/.test(text),
    useArrowDown: text.includes("down") || (hasKeyActionWord && hasNavigateWord),
    useTab: text.includes("tab") || /\btab\b/.test(text),
    clickFirst: text.includes("click first") || text.includes("select first")
  };
}

function decodeText(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseElementHtml(html) {
  const raw = String(html || "").trim();
  const looksLikeHtml = /<([a-zA-Z][\w-]*)[^>]*>/.test(raw);
  if (!looksLikeHtml) {
    const likelyCodeOrNarrative = /await\s+h\./i.test(raw) || raw.length > 120;
    return { tag: "a", attrs: {}, text: likelyCodeOrNarrative ? "" : raw };
  }

  const openTagMatch = raw.match(/<([a-zA-Z][\w-]*)([^>]*)>/);
  const firstTag = (openTagMatch || [])[1] || "a";
  const openTagAttrs = (openTagMatch || [])[2] || "";
  const attrs = {};
  const attrRegex = /([:\w-]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attrRegex.exec(openTagAttrs)) !== null) {
    const key = m[1];
    const value = m[3] ?? m[4] ?? m[5];
    attrs[key] = value === undefined ? true : value;
  }
  const text = decodeText(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  return { tag: firstTag, attrs, text };
}

function buildTargetFromHtml(parsed) {
  const { tag, attrs, text } = parsed;
  if (attrs.id) return `id=${attrs.id}`;

  const dataSelectors = [];
  if (attrs["data-type_id"]) dataSelectors.push(`[data-type_id="${attrs["data-type_id"]}"]`);
  if (attrs["data-tab"]) dataSelectors.push(`[data-tab="${attrs["data-tab"]}"]`);
  if (attrs["data-link"] !== undefined) dataSelectors.push(`[data-link]`);

  const selectors = [...dataSelectors];
  if (attrs.class) {
    const stableClass = String(attrs.class)
      .split(/\s+/)
      .filter((c) => c && c !== "active")
      .filter((c) => c !== "fa" && !c.startsWith("fa-"))
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join("");
    if (stableClass && dataSelectors.length === 0) selectors.push(stableClass);
  }

  if (selectors.length) {
    const base = `css=${tag}${selectors.join("")}`;
    if (text && isReasonableTextSelector(text)) {
      return `${base}:has-text("${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}")`;
    }
    return base;
  }
  if (isReasonableTextSelector(text)) return `linkText=${text}`;
  return `css=${tag}`;
}

function quoteJsString(value) {
  return JSON.stringify(String(value || ""));
}

function buildClickTargets(stepTarget, parsedElement) {
  const inferred = buildTargetFromHtml(parsedElement);
  const text = parsedElement.text;
  const baseDataCss = (() => {
    const selectors = [];
    if (parsedElement.attrs["data-type_id"]) selectors.push(`[data-type_id="${parsedElement.attrs["data-type_id"]}"]`);
    if (parsedElement.attrs["data-tab"]) selectors.push(`[data-tab="${parsedElement.attrs["data-tab"]}"]`);
    if (parsedElement.attrs["data-link"] !== undefined) selectors.push("[data-link]");
    return selectors.length ? `css=${parsedElement.tag}${selectors.join("")}` : "";
  })();

  const useText = isReasonableTextSelector(text);
  const textCss = baseDataCss && useText ? `${baseDataCss}:has-text("${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}")` : "";
  const linkText = useText ? `linkText=${text}` : "";
  return dedupeNonEmpty([textCss, inferred, baseDataCss, linkText, stepTarget]);
}

function isReasonableTextSelector(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value) return false;
  if (value.length > 80) return false;
  if (value.split(" ").length > 12) return false;
  return true;
}

function shouldUseTypeaheadFix(step, intentNormalized, elementHtml) {
  const source = `${String(step.target || "")} ${String(intentNormalized || "")} ${String(elementHtml || "")}`.toLowerCase();
  const hasTypeaheadSignal =
    source.includes("typeahead") ||
    source.includes("tt-menu") ||
    source.includes("tt-input") ||
    source.includes("dropdown") ||
    source.includes("type ahead");
  const methodIsWaitOrClick = step.method === "waitForElementVisible" || step.method === "click";
  return hasTypeaheadSignal && methodIsWaitOrClick;
}

function buildTypeaheadSuggestion(intentRaw, parsedElement) {
  const seedText = extractTypeaheadSeed(intentRaw, parsedElement.text);
  const seedLiteral = quoteJsString(seedText);
  const actions = deriveTypeaheadActions(intentRaw);
  const inputLiteral = quoteJsString("css=input.tt-input.palletType");
  const firstSuggestionLiteral = quoteJsString("css=.tt-input.palletType ~ .tt-menu .tt-suggestion:first-of-type");
  const lines = [
    `await h.ensureTypeaheadReady(page, ${inputLiteral}, ${seedLiteral}, vars);`,
  ];
  if (actions.useEnter) {
    lines.push(`await h.sendKeys(page, ${inputLiteral}, "\${KEY_ENTER}", vars);`);
  }
  if (actions.useArrowDown) {
    lines.push(`await h.sendKeys(page, ${inputLiteral}, "\${KEY_ARROW_DOWN}", vars);`);
  }
  if (actions.useTab) {
    lines.push(`await h.sendKeys(page, ${inputLiteral}, "\${KEY_TAB}", vars);`);
  }
  lines.push(`await h.waitForElementVisible(page, ${firstSuggestionLiteral}, "10000", vars);`);
  if (actions.clickFirst) {
    lines.push(`await h.selectTypeaheadFirst(page, ${firstSuggestionLiteral}, "10000", vars);`);
  }
  return lines.join("\n");
}

function buildSuggestion(method, target, options = {}) {
  const safeTarget = target || "css=a";
  const targetLiteral = quoteJsString(safeTarget);
  const fallbackTargets = Array.isArray(options.fallbackTargets) ? options.fallbackTargets : [];
  const readableLabel = String(options.readableLabel || "target element");
  const labelVarPrefix = titleToVarName(readableLabel, "target");

  if (method === "click") {
    if (fallbackTargets.length > 1) {
      const primary = fallbackTargets[0];
      const secondary = fallbackTargets[1];
      const primaryLiteral = quoteJsString(primary);
      const secondaryLiteral = quoteJsString(secondary);
      return [
        `const ${labelVarPrefix}PrimaryTarget = ${primaryLiteral};`,
        `const ${labelVarPrefix}FallbackTarget = ${secondaryLiteral};`,
        "",
        "try {",
        `  await h.waitForElementVisible(page, ${labelVarPrefix}PrimaryTarget, "12000", vars);`,
        `  await h.click(page, ${labelVarPrefix}PrimaryTarget, vars);`,
        "} catch (_fixErr) {",
        `  await h.waitForElementVisible(page, ${labelVarPrefix}FallbackTarget, "12000", vars);`,
        `  await h.click(page, ${labelVarPrefix}FallbackTarget, vars);`,
        "}"
      ].join("\n");
    }
    return [
      `await h.waitForElementVisible(page, ${targetLiteral}, "15000", vars);`,
      `await h.click(page, ${targetLiteral}, vars);`
    ].join("\n");
  }
  if (method.startsWith("waitFor")) {
    return `await h.${method}(page, ${targetLiteral}, "15000", vars);`;
  }
  return `await h.${method}(page, ${targetLiteral}, vars);`;
}

function shouldUseFlowFix(step, parsedElement, intentNormalized, intentCodeLines) {
  const hasElementSignal = Boolean(
    parsedElement.text ||
      parsedElement.attrs.id ||
      parsedElement.attrs["data-tab"] ||
      parsedElement.attrs["data-type_id"]
  );
  if (hasElementSignal) return false;
  if (intentCodeLines.length > 0) return true;
  if (step.method === "assertValue" && /\bscroll\b|\bload(?:ing)?\b|\bbottom\b/i.test(intentNormalized)) return true;
  return false;
}

function buildFlowSuggestion(step, intentCodeLines, intentNormalized) {
  if (intentCodeLines.length > 0) {
    const assertStep = parseAssertValueLine(step.line || "");
    const executeLine = intentCodeLines.find((line) => /await\s+h\.executeScript\(/.test(line)) || "";
    const executeOutVar = parseExecuteScriptOutVar(executeLine);
    const assertLine =
      intentCodeLines.find((line) => /await\s+h\.assertValue\(/.test(line)) ||
      (assertStep ? `await h.assertValue("${assertStep.varName}", "${assertStep.expected}", vars);` : "");
    const scrollLines = intentCodeLines.filter((line) => /await\s+h\.runScript\(/.test(line));

    if (executeLine && assertLine && assertStep && executeOutVar === assertStep.varName) {
      const expectedLiteral = parseExpectedLiteral(assertStep.expected);
      return [
        ...scrollLines,
        'await h.ensurePageBottomLoaded(page, "15000", vars);',
        'await h.pause(page, "400", vars);',
        executeLine,
        `if (vars.${assertStep.varName} !== ${expectedLiteral}) {`,
        '  await h.ensurePageBottomLoaded(page, "12000", vars);',
        '  await h.pause(page, "400", vars);',
        `  ${executeLine}`,
        "}",
        assertLine
      ].join("\n");
    }

    return intentCodeLines.join("\n");
  }

  const lines = [];
  if (/\bscroll\b|\bbottom\b/i.test(intentNormalized)) {
    lines.push('await h.ensurePageBottomLoaded(page, "15000", vars);');
    lines.push('await h.pause(page, "400", vars);');
  }

  const assertParsed = parseAssertValueLine(step.line || "");
  if (assertParsed) {
    lines.push(`await h.executeScript(page, "return ${assertParsed.varName}", "${assertParsed.varName}", vars);`);
    lines.push(`await h.assertValue("${assertParsed.varName}", "${assertParsed.expected}", vars);`);
  }
  return lines.join("\n");
}

function buildAutoFixBlockId(stepLine) {
  return String(stepLine || "unknown_step")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64) || "unknown_step";
}

function wrapWithAutoFixMarkers(code, stepLine) {
  const blockId = buildAutoFixBlockId(stepLine);
  return [
    `// fix:auto:start ${blockId}`,
    code,
    "// fix:auto:end"
  ].join("\n");
}

function main() {
  const markdown = readFileSafe(inputPath);
  if (!markdown.trim()) {
    console.error(`Missing input file: ${inputPath}`);
    process.exit(1);
  }

  const testFileInput = getSection(markdown, ["Test File", "Spec File", "Target File", "File"]);
  const testFile = resolveTestFileInput(testFileInput);
  const failingStepSection = getSection(markdown, ["Failing Step", "Failing Ste", "Broken Step", "Step"]);
  const elementHtml = getSection(markdown, ["Element HTML", "Element", "HTML", "Target HTML"]);
  const testStepsContext = getSection(markdown, ["Test Steps", "Current Test Steps", "Steps Context"]);
  const intent = getSection(markdown, ["Intent", "Goal", "What should happen"]);
  const combinedIntent = [intent, testStepsContext].filter(Boolean).join("\n");
  const intentNormalized = normalizeIntent(combinedIntent);
  const intentCodeLines = extractIntentCodeLines(combinedIntent);

  const step = parseFailingStep(failingStepSection);
  const parsedElement = parseElementHtml(elementHtml);
  const inferredTarget = buildTargetFromHtml(parsedElement);
  const prefersLinkText = /link text|visible text|label|name/i.test(intentNormalized);
  const chosenTarget =
    prefersLinkText && isReasonableTextSelector(parsedElement.text) ? `linkText=${parsedElement.text}` : inferredTarget;
  const clickTargets = step.method === "click" ? buildClickTargets(step.target, parsedElement) : [];
  const readableLabel = deriveReadableLabel(step, parsedElement);
  const useTypeaheadFix = shouldUseTypeaheadFix(step, intentNormalized, `${elementHtml}\n${testStepsContext}`);
  const useFlowFix = !useTypeaheadFix && shouldUseFlowFix(step, parsedElement, intentNormalized, intentCodeLines);
  const actionSummary = useFlowFix
    ? "Stabilize scrolling/loading flow, then re-run the assertion."
    : useTypeaheadFix
      ? "Trigger typeahead input, force dropdown visibility, then wait for first suggestion."
      : describeAction(step.method, readableLabel);
  const selectorPlan = useFlowFix
    ? ["Flow fix mode: no reliable element target was supplied; using intent/code-driven steps."]
    : useTypeaheadFix
      ? [
        "1. `css=input.tt-input.palletType`",
        "2. `css=.tt-input.palletType ~ .tt-menu`",
        "3. `css=.tt-input.palletType ~ .tt-menu .tt-suggestion:first-of-type`"
      ]
      : (clickTargets.length
        ? clickTargets.slice(0, 3).map((selector, idx) => `${idx + 1}. \`${selector}\``)
        : ["- `_none_`"]);
  const replacement = useFlowFix
    ? buildFlowSuggestion(step, intentCodeLines, intentNormalized)
    : useTypeaheadFix
      ? buildTypeaheadSuggestion(combinedIntent, parsedElement)
      : buildSuggestion(step.method, chosenTarget, { fallbackTargets: clickTargets, readableLabel });
  const replacementWithMarkers = wrapWithAutoFixMarkers(
    replacement || "// Could not infer a safe replacement from the provided input.",
    step.line
  );
  const whyLines = useFlowFix
    ? [
      "- Focuses on flow stabilization (scroll/load/assert) because no reliable element HTML was supplied.",
      "- Reuses the explicit `await h...` steps from your intent so the output matches what a user described."
    ]
    : useTypeaheadFix
      ? [
        "- Uses a typeahead-specific recovery helper (focus, type, retry-trigger) instead of a plain visibility wait.",
        "- Keeps the patch minimal and readable: one helper call + one wait.",
        "- Uses Selenium-style DOM event fallback for first-item selection if direct click fails."
      ]
    : [
      "- Uses a stable selector built from the provided HTML attributes/text instead of fragile text-only matching.",
      "- Adds explicit visibility wait before the action to reduce timing flakiness."
    ];

  const output = [
    "# Step Fix Suggestion",
    "",
    `- Test file: \`${testFile || "unknown"}\``,
    `- Original step: \`${step.line || "unknown"}\``,
    `- Step intent (plain English): ${actionSummary}`,
    `- Inferred target: \`${useFlowFix ? "flow-based (no element selector)" : (useTypeaheadFix ? "typeahead-flow pattern" : chosenTarget)}\``,
    "",
    "## Selector Plan",
    ...selectorPlan,
    "",
    "## Suggested Replacement",
    "```js",
    replacementWithMarkers,
    "```",
    "",
    "## Why this fix",
    ...whyLines,
    "",
    "## User intent context",
    intentNormalized || "_none_",
    "",
    "## Provided test steps context",
    normalizeIntent(testStepsContext) || "_none_",
    ""
  ].join("\n");

  fs.writeFileSync(outputPath, output, "utf8");
  console.log(`Generated: ${outputPath}`);
}

main();
