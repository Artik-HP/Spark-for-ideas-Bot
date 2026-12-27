const { environment } = require("../platform/environment");

const SECRET_NAMES = [
  "BOT_TOKEN",
  "OPENROUTER_API_KEY",
  "TELEGRAM_API_HASH",
  "TELEGRAM_STRING_SESSION",
  "HEALTH_TOKEN",
  "BOT_PASSWORD_HASH",
  "DATABASE_URL",
  "PGPASSWORD"
];

const MIN_SECRET_LENGTH = 6;

const SECRET_PATTERNS = [
  [/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, "bot***"],
  [/\b\d{5,}:[A-Za-z0-9_-]{30,}\b/g, "***:***"],
  [/sk-or-[A-Za-z0-9_-]{10,}/g, "sk-or-***"],
  [/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer ***"],
  [/\b1[A-Za-z0-9+/=_-]{200,}/g, "***session***"]
];

// Secrets that did not come from the environment (an application's settings, src/config.js configure). A replaced key
// stays here: it may still turn up in a late error.
const hidden = new Set();

function hideSecrets(values) {
  for (const value of values) {
    if (typeof value === "string" && value.length >= MIN_SECRET_LENGTH) {
      hidden.add(value);
    }
  }
}

function redact(text) {
  const env = environment();
  let result = String(text);

  for (const value of [...hidden, ...SECRET_NAMES.map((name) => env[name])]) {
    if (value && value.length >= MIN_SECRET_LENGTH) {
      result = result.split(value).join("***");
    }
  }

  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }

  return result;
}

module.exports = {
  SECRET_NAMES,
  hideSecrets,
  redact
};
