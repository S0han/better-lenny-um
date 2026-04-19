const fs = require("fs");
const path = require("path");

const rootDir = process.cwd();
const caseDir = path.join(rootDir, "create test");
const inputPath = path.join(caseDir, "testcase-input.md");
const outputPath = path.join(caseDir, "testcase-output.md");
const testsDir = path.join(rootDir, "tests");

const INPUT_TEMPLATE = `## Test Name
new generated test case

## Explanation
Rough flow for this test case in plain English.

## Instructions
open /
wait for element visible css=body | 10000
`;

function readFileSafe(filePath) {
  if (!fs.existsSync(filePath)) return "";
  return fs.readFileSync(filePath, "utf8");
}

function ensureCaseDir() {
  if (!fs.existsSync(caseDir)) {
    fs.mkdirSync(caseDir, { recursive: true });
  }
}

function normalizeHeading(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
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

function headingLooksLike(actualHeading, aliases) {
  const actual = normalizeHeading(actualHeading);
  if (!actual) return false;
  return aliases.some((alias) => {
    const expected = normalizeHeading(alias);
    if (!expected) return false;
    return (
      actual === expected ||
      actual.includes(expected) ||
      expected.includes(actual) ||
      actual.startsWith(expected) ||
      expected.startsWith(actual)
    );
  });
}

function getSection(markdown, aliases) {
  const list = Array.isArray(aliases) ? aliases : [aliases];
  const sections = parseSections(markdown);
  const found = sections.find((section) => headingLooksLike(section.title, list));
  return found ? found.body.join("\n").trim() : "";
}

function escapeJsString(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function toQuoted(value) {
  return `"${escapeJsString(value)}"`;
}

function toPosixPath(value) {
  return String(value || "").replace(/\\/g, "/");
}

function toRequirePath(fromFilePath, toFilePath) {
  const fromDir = path.posix.dirname(toPosixPath(fromFilePath));
  const toFile = toPosixPath(toFilePath);
  let rel = path.posix.relative(fromDir, toFile).replace(/\.js$/i, "");
  if (!rel.startsWith(".")) {
    rel = `./${rel}`;
  }
  return rel;
}

function normalizeSelector(raw) {
  let value = String(raw || "").trim();
  if (!value) return "";
  // Common class typo recovery used in modal/title selectors.
  value = value.replace(/(^|[^\w-])test-center([^\w-]|$)/g, "$1text-center$2");
  // Common typo recovery: missing closing quote/paren in :has-text("...")
  value = value.replace(/:has-text\("([^"]*)\)/g, ':has-text("$1")');
  if (value.includes(':has-text("') && !/:has-text\(".*"\)/.test(value)) {
    value = value.replace(/:has-text\("([^)]*)$/, ':has-text("$1")');
  }
  // Common typo recovery: unquoted attribute contains value in [attr*=value]
  value = value.replace(/\[([\w:-]+)\*=([^\]"']+)\]/g, (_m, attr, attrValue) => {
    const trimmed = String(attrValue || "").trim();
    if (!trimmed) return `[${attr}*=]`;
    if (trimmed.startsWith('"') || trimmed.startsWith("'")) return `[${attr}*=${trimmed}]`;
    return `[${attr}*="${trimmed}"]`;
  });
  if (/^(css=|id=|xpath=|linkText=|name=)/i.test(value)) return value;
  if (/^[#.\[]/.test(value)) return `css=${value}`;
  return value;
}

function splitLineAndMeta(line) {
  const parts = String(line || "").split("|").map((p) => p.trim()).filter(Boolean);
  return {
    text: parts[0] || "",
    meta: parts.slice(1)
  };
}

function cleanStepLine(line) {
  return String(line || "")
    .replace(/^\s*[-*]\s*/, "")
    .replace(/^\s*\d+\.\s*/, "")
    .trim();
}

function parseStep(rawLine) {
  const cleaned = cleanStepLine(rawLine);
  if (!cleaned) return null;
  const { text, meta } = splitLineAndMeta(cleaned);
  const lower = text.toLowerCase();
  const compact = lower.replace(/[^a-z0-9=:#.\-\[\]"'()]+/g, "");

  if (/^open\s+/.test(lower) || compact.startsWith("open")) {
    const route = text.replace(/^open\s*/i, "").trim();
    return {
      normalized: `open ${route}`,
      code: `await h.open(page, ${toQuoted(route)}, vars);`
    };
  }

  if (/^wait(\s+for)?\s+(element\s+)?visible\s+/.test(lower) || compact.startsWith("waitforelementvisible")) {
    const targetRaw = text
      .replace(/^wait(\s*for)?\s*(element\s*)?visible\s*/i, "")
      .replace(/^waitforelementvisible\s*/i, "")
      .trim();
    const target = normalizeSelector(targetRaw);
    const timeout = meta[0] || "10000";
    return {
      normalized: `wait for element visible ${target} | ${timeout}`,
      code: `await h.waitForElementVisible(page, ${toQuoted(target)}, ${toQuoted(timeout)}, vars);`
    };
  }

  if (
    /^wait(\s+for)?\s+(element\s+)?(not\s+visible|hidden)\s+/.test(lower) ||
    compact.startsWith("waitforelementnotvisible") ||
    compact.startsWith("waitforhidden")
  ) {
    const targetRaw = text
      .replace(/^wait(\s*for)?\s*(element\s*)?(not\s*visible|hidden)\s*/i, "")
      .replace(/^waitforelementnotvisible\s*/i, "")
      .replace(/^waitforhidden\s*/i, "")
      .trim();
    const target = normalizeSelector(targetRaw);
    const timeout = meta[0] || "10000";
    return {
      normalized: `wait for element not visible ${target} | ${timeout}`,
      code: `await h.waitForElementNotVisible(page, ${toQuoted(target)}, ${toQuoted(timeout)}, vars);`
    };
  }

  if (/^assert(\s+element)?\s+not\s+present\s+/.test(lower) || compact.startsWith("assertelementnotpresent")) {
    const targetRaw = text
      .replace(/^assert(\s+element)?\s+not\s+present\s*/i, "")
      .replace(/^assertelementnotpresent\s*/i, "")
      .trim();
    const target = normalizeSelector(targetRaw);
    return {
      normalized: `assert element not present ${target}`,
      code: `await h.assertElementNotPresent(page, ${toQuoted(target)}, vars);`
    };
  }

  if (/^click\s+/.test(lower) || compact.startsWith("clickcss=") || compact.startsWith("clickid=")) {
    const targetRaw = text.replace(/^click\s*/i, "").trim();
    const target = normalizeSelector(targetRaw);
    return {
      normalized: `click ${target}`,
      code: [
        `await h.waitForElementVisible(page, ${toQuoted(target)}, "10000", vars);`,
        `await h.click(page, ${toQuoted(target)}, vars);`
      ].join("\n")
    };
  }

  const naturalTypeMatch = text.match(/^type\s+["'`](.+?)["'`]\s+in\s+(.+)$/i);
  if (naturalTypeMatch) {
    const value = naturalTypeMatch[1];
    const typeTarget = normalizeSelector(naturalTypeMatch[2]);
    return {
      normalized: `type ${typeTarget} | ${value}`,
      code: [
        `await h.waitForElementVisible(page, ${toQuoted(typeTarget)}, "10000", vars);`,
        `await h.type(page, ${toQuoted(typeTarget)}, ${toQuoted(value)}, vars);`
      ].join("\n")
    };
  }

  if (/^type\s+/.test(lower) || compact.startsWith("typecss=") || compact.startsWith("typeid=")) {
    const typeTarget = normalizeSelector(text.replace(/^type\s*/i, "").trim());
    const value = meta[0] || "";
    return {
      normalized: `type ${typeTarget} | ${value}`,
      code: [
        `await h.waitForElementVisible(page, ${toQuoted(typeTarget)}, "10000", vars);`,
        `await h.type(page, ${toQuoted(typeTarget)}, ${toQuoted(value)}, vars);`
      ].join("\n")
    };
  }

  if (/^select\s+/.test(lower)) {
    const selectTarget = normalizeSelector(text.replace(/^select\s+/i, "").trim());
    const value = meta[0] || "";
    return {
      normalized: `select ${selectTarget} | ${value}`,
      code: [
        `await h.waitForElementVisible(page, ${toQuoted(selectTarget)}, "10000", vars);`,
        `await h.select(page, ${toQuoted(selectTarget)}, ${toQuoted(value)}, vars);`
      ].join("\n")
    };
  }

  if (/^pause\s+/.test(lower)) {
    const ms = text.replace(/^pause\s+/i, "").trim() || "500";
    return {
      normalized: `pause ${ms}`,
      code: `await h.pause(page, ${toQuoted(ms)}, vars);`
    };
  }

  if (/^run(\s+script)?\s+/.test(lower)) {
    const script = text.replace(/^run(\s+script)?\s+/i, "").trim();
    return {
      normalized: `run script ${script}`,
      code: `await h.runScript(page, ${toQuoted(script)}, vars);`
    };
  }

  return {
    normalized: cleaned,
    code: `// TODO: Could not parse step -> ${cleaned}`
  };
}

function slugifyName(value) {
  const normalized = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || "generated-test";
}

function listTestSpecFiles(targetDir) {
  if (!fs.existsSync(targetDir)) return [];
  return fs
    .readdirSync(targetDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".spec.js"))
    .map((entry) => entry.name);
}

function resolveNextBinNumber(fileNames) {
  let max = 0;
  for (const fileName of fileNames) {
    const match = String(fileName).match(/^(\d{2})-/);
    if (!match) continue;
    const n = Number.parseInt(match[1], 10);
    if (Number.isFinite(n)) {
      max = Math.max(max, n);
    }
  }
  return Math.max(1, max + 1);
}

function buildSpecFilePath(testName) {
  fs.mkdirSync(testsDir, { recursive: true });
  const existingSpecs = listTestSpecFiles(testsDir);
  const nextNumber = resolveNextBinNumber(existingSpecs);
  const numberPrefix = String(nextNumber).padStart(2, "0");
  const slug = slugifyName(testName);
  return path.join(testsDir, `${numberPrefix}-${slug}.spec.js`);
}

function buildSpecTemplate({ outSpecPosix, testName, generated, explanation }) {
  const pcTestRequirePath = toRequirePath(outSpecPosix, "tests/utils/pcTest.js");
  const helpersRequirePath = toRequirePath(outSpecPosix, "tests/utils/playwrightHelpers.js");
  const safeExplanation = explanation ? String(explanation).trim() : "";

  const headerComments = [];
  if (safeExplanation) {
    headerComments.push(`Explanation: ${safeExplanation}`);
  }

  const commentBlock =
    headerComments.length > 0
      ? `/**\n${headerComments.map((line) => ` * ${line}`).join("\n")}\n */\n`
      : "";
  const indentedGeneratedLines = generated.flatMap((line) =>
    String(line || "")
      .split(/\r?\n/)
      .map((chunk) => `    ${chunk}`)
  );

  return [
    `const { test } = require(${toQuoted(pcTestRequirePath)});`,
    `const h = require(${toQuoted(helpersRequirePath)});`,
    "",
    commentBlock.trimEnd(),
    commentBlock ? "" : null,
    `test.describe("Browser Test Suite", () => {`,
    `  test(${toQuoted(testName)}, async ({ page }) => {`,
    "    const vars = {};",
    ...indentedGeneratedLines,
    "  });",
    "});",
    ""
  ]
    .filter((line) => line !== null)
    .join("\n");
}

function main() {
  ensureCaseDir();
  if (!fs.existsSync(inputPath)) {
    fs.writeFileSync(inputPath, INPUT_TEMPLATE, "utf8");
    throw new Error("create test/testcase-input.md not found. Created template. Fill it and run again.");
  }

  const markdown = readFileSafe(inputPath);
  const testName = getSection(markdown, ["Test Name", "Name"]) || "generated test case";
  const explanation = getSection(markdown, ["Explanation", "Description", "Intent"]);
  const explicitOutSpec = getSection(markdown, ["Output Spec File", "Output File"]);
  const explicitOutSpecPosix = explicitOutSpec ? toPosixPath(explicitOutSpec) : "";
  const outSpecAbs = explicitOutSpecPosix
    ? path.join(rootDir, explicitOutSpecPosix)
    : buildSpecFilePath(testName);
  const outSpec = toPosixPath(path.relative(rootDir, outSpecAbs));
  const outSpecPosix = toPosixPath(outSpec);
  const stepsRaw = getSection(markdown, ["Instructions", "Steps", "Step List"]);
  if (!stepsRaw) {
    throw new Error("No instructions found. Add actions under ## Instructions in testcase-input.md.");
  }

  const stepLines = stepsRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const parsedSteps = stepLines.map(parseStep).filter(Boolean);
  const generated = parsedSteps.map((item) => item.code).filter(Boolean);
  const normalizedInstructions = parsedSteps.map((item) => item.normalized).filter(Boolean);
  const specTemplate = buildSpecTemplate({
    outSpecPosix,
    testName,
    generated,
    explanation
  });
  fs.mkdirSync(path.dirname(outSpecAbs), { recursive: true });
  fs.writeFileSync(outSpecAbs, specTemplate, "utf8");

  const output = [
    "# Test Case Builder Output",
    "",
    `- Test name: \`${testName}\``,
    `- Created spec file: \`${outSpec}\``,
    explanation ? `- Explanation: ${explanation}` : "",
    "",
    "## Input Instructions",
    "```md",
    stepsRaw,
    "```",
    "",
    "## Normalized Instructions",
    "```md",
    ...normalizedInstructions,
    "```",
    "",
    "## Generated Steps (helpers)",
    "```js",
    ...generated,
    "```",
    "",
    "## Generated Spec (Written To File)",
    "```js",
    ...specTemplate.split(/\r?\n/),
    "```",
    ""
  ]
    .filter(Boolean)
    .join("\n");

  fs.writeFileSync(outputPath, output, "utf8");
  console.log(`Generated: ${outputPath}`);
}

try {
  main();
} catch (err) {
  console.error(err.message || String(err));
  process.exit(1);
}
