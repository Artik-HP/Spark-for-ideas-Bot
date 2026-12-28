const crypto = require("crypto");

// Everything in src/platform/ is what only Node can do. The shared core (src/core.js) reaches Node through this folder
// alone, so another platform replaces the folder when it is bundled and keeps the rest of the code as it is.

// An unbiased integer from min to max, both included.
function randomInt(min, max) {
  return crypto.randomInt(min, max + 1);
}

function randomBytes(length) {
  return crypto.randomBytes(length);
}

// `bytes` random bytes as twice as many hexadecimal characters.
function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString("hex");
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest();
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

module.exports = { randomInt, randomBytes, randomHex, sha256, sha256Hex };
