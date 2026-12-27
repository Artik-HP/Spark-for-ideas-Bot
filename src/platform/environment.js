const path = require("path");

const ROOT = path.join(__dirname, "..", "..");

// The settings the process was started with. Read by src/config.js; utils/redact.js looks here only for secret values
// to hide.
function environment() {
  return process.env;
}

// A file named in the settings, or a file of the project folder.
function resolvePath(file) {
  return path.resolve(file);
}

function projectFile(name) {
  return path.join(ROOT, name);
}

function sameFile(first, second) {
  const canonical = (file) => (process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file));

  return canonical(first) === canonical(second);
}

module.exports = { environment, resolvePath, projectFile, sameFile };
