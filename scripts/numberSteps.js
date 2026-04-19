const fs = require("fs");
const path = require("path");

const rootDir = process.cwd();
const inputArg = process.argv[2];
const clearOnly = process.argv.includes("--clear");

if (!inputArg) {
  console.error("Usage: npm run stepmap -- tests/02-sample.spec.js [--clear]");
  process.exit(1);
}

const targetFile = path.isAbsolute(inputArg) ? inputArg : path.join(rootDir, inputArg);
if (!fs.existsSync(targetFile)) {
  console.error(`File not found: ${targetFile}`);
  process.exit(1);
}

const source = fs.readFileSync(targetFile, "utf8");
const lines = source.split(/\r?\n/);
let stepNo = 0;

const updated = lines.map((line) => {
  const cleaned = line.replace(/\s*\/\/\s*#S\d+\s*$/, "");
  if (clearOnly) {
    return cleaned;
  }
  if (!/^\s*await\s+h\./.test(cleaned)) {
    return cleaned;
  }
  stepNo += 1;
  const stepLabel = `#S${String(stepNo).padStart(2, "0")}`;
  return `${cleaned} // ${stepLabel}`;
});

fs.writeFileSync(targetFile, `${updated.join("\n")}\n`, "utf8");
if (clearOnly) {
  console.log(`Cleared step annotations in ${targetFile}`);
} else {
  console.log(`Annotated ${stepNo} steps in ${targetFile}`);
}
