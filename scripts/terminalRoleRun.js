const { spawn } = require("child_process");

const rootDir = process.cwd();
const args = process.argv.slice(2);

function printUsageAndExit(message = "") {
  if (message) {
    console.error(message);
    console.error("");
  }
  console.log("Usage: npm run terminal -- [spec files or test directory] [--headed] [extra playwright args]");
  console.log("Examples:");
  console.log("  npm run terminal");
  console.log("  npm run terminal -- tests");
  console.log("  npm run terminal -- tests/02-homepage-smoke.spec.js --headed");
  console.log("  npm run terminal -- tests --grep \"smoke\"");
  process.exit(message ? 1 : 0);
}

function parseArgs(rawArgs) {
  if (!rawArgs.length) {
    return { targets: ["tests"], passthrough: [] };
  }
  const targets = [];
  const passthrough = [];
  let inOptions = false;

  for (const arg of rawArgs) {
    if (!inOptions && !arg.startsWith("-")) {
      targets.push(arg);
      continue;
    }
    inOptions = true;
    passthrough.push(arg);
  }

  return {
    targets: targets.length ? targets : ["tests"],
    passthrough
  };
}

function main() {
  if (args.includes("--help") || args.includes("-h")) {
    printUsageAndExit();
  }
  const { targets, passthrough } = parseArgs(args);
  const playwrightArgs = [
    "playwright",
    "test",
    "--project=chrome",
    "--workers=1",
    ...targets,
    ...passthrough
  ];

  const child = spawn("npx", playwrightArgs, {
    cwd: rootDir,
    stdio: "inherit",
    env: {
      ...process.env,
      CONTINUE_ON_FAIL: process.env.CONTINUE_ON_FAIL || "1",
      FAIL_GRACE_MS: process.env.FAIL_GRACE_MS || "10000",
      REUSE_SINGLE_BROWSER: process.env.REUSE_SINGLE_BROWSER || "0"
    }
  });

  child.on("error", (err) => {
    console.error(`Failed to run terminal command: ${err.message}`);
    process.exit(1);
  });

  child.on("close", (code) => {
    process.exit(code ?? 1);
  });
}

main();
