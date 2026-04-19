const fs = require("fs");
const path = require("path");

const FALLBACK_BASE_URL = "https://example.com/";
const settingsPath = path.join(process.cwd(), "test.settings.json");

function readSettingsBaseUrl() {
  try {
    if (!fs.existsSync(settingsPath)) {
      return "";
    }
    const raw = fs.readFileSync(settingsPath, "utf8");
    if (!raw.trim()) {
      return "";
    }
    const parsed = JSON.parse(raw);
    return String(parsed.baseURL || "").trim();
  } catch (_err) {
    return "";
  }
}

const BASE_URL = process.env.BASE_URL ?? readSettingsBaseUrl() ?? FALLBACK_BASE_URL;

module.exports = {
  BASE_URL,
  FALLBACK_BASE_URL
};
