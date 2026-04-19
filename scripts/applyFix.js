const fs = require("fs");
const path = require("path");

const rootDir = process.cwd();
const inputPath = path.join(rootDir, "fix-input.md");
const outputPath = path.join(rootDir, "fix-output.md");
const logsDir = path.join(rootDir, "fix-logs");
const logPath = path.join(logsDir, "automated_apply_fix_log");
const INPUT_TEMPLATE = `## Test File

## Failing Step

## Element HTML

## Intent

`;

function nowIso() {
  return new Date().toISOString();
}

function appendLogBlock(lines) {
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }
  const block = [...lines, ""].join("\n");
  fs.appendFileSync(logPath, block, "utf8");
}

function readFileRequired(filePath, description) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${description} not found: ${filePath}`);
  }
  return fs.readFileSync(filePath, "utf8");
}

function getSection(markdown, title) {
  const pattern = new RegExp(`##\\s+${title}\\s*\\n([\\s\\S]*?)(?=\\n##\\s+|$)`, "i");
  const match = markdown.match(pattern);
  return match ? match[1].trim() : "";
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

function pickFailingLine(section) {
  const lines = String(section || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return (
    lines.find((line) => line.startsWith("await h.")) ||
    lines.find((line) => !line.startsWith("//")) ||
    lines[0] ||
    ""
  );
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

function writeInputTemplate() {
  fs.writeFileSync(inputPath, INPUT_TEMPLATE, "utf8");
}

function getSuggestedReplacement(outputMarkdown) {
  const block = outputMarkdown.match(/```js\s*([\s\S]*?)```/i);
  if (!block || !block[1].trim()) {
    throw new Error("Could not find suggested replacement code block in fix-output.md");
  }
  return block[1].trim().split("\n");
}

function stripAutoFixMarkers(lines) {
  return lines.filter((line) => {
    const trimmed = String(line || "").trim();
    return !trimmed.startsWith("// fix:auto:start") && trimmed !== "// fix:auto:end";
  });
}

function hasReplacementBlock(lines, replacementLines) {
  if (!replacementLines.length) return false;
  const normalizedReplacement = replacementLines.map((line) => line.trim());
  const blockLength = normalizedReplacement.length;
  for (let i = 0; i <= lines.length - blockLength; i += 1) {
    let matches = true;
    for (let j = 0; j < blockLength; j += 1) {
      if (String(lines[i + j] || "").trim() !== normalizedReplacement[j]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

function findAutoFixBlockRange(lines) {
  const start = lines.findIndex((line) => String(line).includes("// fix:auto:start"));
  if (start === -1) return null;
  const end = lines.findIndex((line, idx) => idx > start && String(line).includes("// fix:auto:end"));
  if (end === -1 || end <= start) return null;
  return { start, end };
}

function applyReplacement(filePath, failingLine, replacementLines) {
  const source = fs.readFileSync(filePath, "utf8");
  const lines = source.split(/\r?\n/);
  const failingTrimmed = failingLine.trim();
  const coreReplacementLines = stripAutoFixMarkers(replacementLines);
  const markerStartLine = replacementLines.find((line) => String(line).trim().startsWith("// fix:auto:start")) || "// fix:auto:start";
  const markerEndLine = replacementLines.find((line) => String(line).trim() === "// fix:auto:end") || "// fix:auto:end";

  if (hasReplacementBlock(lines, replacementLines)) {
    return { applied: false, reason: "already_applied" };
  }

  const existingAutoFixBlock = findAutoFixBlockRange(lines);
  if (existingAutoFixBlock) {
    const indent = (lines[existingAutoFixBlock.start].match(/^(\s*)/) || ["", ""])[1];
    const normalizedReplacement = replacementLines.map((line) => `${indent}${line.trimEnd()}`);
    lines.splice(
      existingAutoFixBlock.start,
      existingAutoFixBlock.end - existingAutoFixBlock.start + 1,
      ...normalizedReplacement
    );
    fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
    return { applied: true, reason: "updated_auto_fix_block" };
  }

  const index = lines.findIndex((line) => line.trim() === failingTrimmed);
  if (index === -1) {
    throw new Error(`Failing step not found in target file: ${failingTrimmed}`);
  }

  const normalizedCore = coreReplacementLines.map((line) => String(line || "").trim());
  const legacyStart = index - normalizedCore.length + 1;
  const hasLegacyUnmarkedBlock =
    normalizedCore.length > 0 &&
    legacyStart >= 0 &&
    normalizedCore.every((expected, offset) => String(lines[legacyStart + offset] || "").trim() === expected);
  if (hasLegacyUnmarkedBlock) {
    const indent = (lines[legacyStart].match(/^(\s*)/) || ["", ""])[1];
    lines.splice(legacyStart, 0, `${indent}${markerStartLine.trim()}`);
    const shiftedEnd = index + 1;
    lines.splice(shiftedEnd + 1, 0, `${indent}${markerEndLine.trim()}`);
    fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
    return { applied: true, reason: "annotated_legacy_block" };
  }

  const indent = (lines[index].match(/^(\s*)/) || ["", ""])[1];
  const normalizedReplacement = replacementLines.map((line) => `${indent}${line.trimEnd()}`);

  lines.splice(index, 1, ...normalizedReplacement);
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
  return { applied: true, reason: "replaced_failing_line" };
}

function main() {
  const runAt = nowIso();
  appendLogBlock([
    `timestamp: ${runAt}`,
    "event: apply_fix_started"
  ]);

  if (!fs.existsSync(inputPath)) {
    writeInputTemplate();
    appendLogBlock([
      `timestamp: ${nowIso()}`,
      "event: apply_fix_blocked",
      "reason: missing_fix_input",
      `input_file: ${inputPath}`
    ]);
    console.error("fix-input.md was missing. A blank template has been created. Please fill in fields and run again.");
    process.exit(1);
  }

  const input = readFileRequired(inputPath, "Fix input");
  const output = readFileRequired(outputPath, "Fix output");

  const targetFileSection = getSection(input, "Test File");
  const failingStepSection = getSection(input, "Failing Step");
  const elementHtmlSection = getSection(input, "Element HTML");
  const intentSection = getSection(input, "Intent");

  if (!input.trim() || (!targetFileSection && !failingStepSection && !elementHtmlSection && !intentSection)) {
    writeInputTemplate();
    appendLogBlock([
      `timestamp: ${nowIso()}`,
      "event: apply_fix_blocked",
      "reason: empty_fix_input",
      `input_file: ${inputPath}`
    ]);
    console.error("fix-input.md is empty. Please fill in fields and run again.");
    process.exit(1);
  }

  if (!targetFileSection) {
    writeInputTemplate();
    throw new Error("Missing '## Test File' in fix-input.md. Please fill in fields and run again.");
  }
  if (!failingStepSection) {
    writeInputTemplate();
    throw new Error("Missing '## Failing Step' in fix-input.md. Please fill in fields and run again.");
  }

  const targetFile = resolveTestFileInput(targetFileSection.split("\n")[0].trim());
  const failingLine = pickFailingLine(failingStepSection);
  if (!failingLine) {
    throw new Error("Could not parse failing step line from fix-input.md");
  }

  const absoluteTarget = path.join(rootDir, targetFile);
  if (!fs.existsSync(absoluteTarget)) {
    throw new Error(`Target file does not exist: ${absoluteTarget}`);
  }

  const replacementLines = getSuggestedReplacement(output);
  const result = applyReplacement(absoluteTarget, failingLine, replacementLines);
  if (!result.applied) {
    console.log(`No changes applied to ${targetFile}; replacement already present.`);
    appendLogBlock([
      `timestamp: ${nowIso()}`,
      "event: apply_fix_skipped",
      "reason: replacement_already_present",
      `target_file: ${targetFile}`,
      `failing_step: ${failingLine}`
    ]);
  } else {
    console.log(`Applied fix to ${targetFile} (${result.reason}).`);
    appendLogBlock([
      `timestamp: ${nowIso()}`,
      "event: apply_fix_success",
      `target_file: ${targetFile}`,
      `failing_step: ${failingLine}`,
      `apply_reason: ${result.reason}`,
      `replacement_line_count: ${replacementLines.length}`
    ]);
  }
  console.log("Preserved fix-input.md for post-apply diagnostics.");
}

try {
  main();
} catch (err) {
  appendLogBlock([
    `timestamp: ${nowIso()}`,
    "event: apply_fix_error",
    `message: ${err.message || String(err)}`
  ]);
  console.error(err.message || String(err));
  process.exit(1);
}
