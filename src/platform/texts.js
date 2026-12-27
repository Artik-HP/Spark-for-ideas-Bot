const fs = require("fs");
const path = require("path");

// The prompts of the characters are text files next to the code. A bundled application has no such files: its build
// replaces this module with one that carries the texts inside (desktop/build.js).
const FILES = {
  ideas: path.join(__dirname, "..", "ideas", "prompt.md"),
  companion: path.join(__dirname, "..", "companion", "prompt.md")
};

function promptText(name) {
  return Object.hasOwn(FILES, name) ? fs.readFileSync(FILES[name], "utf8") : null;
}

module.exports = { FILES, promptText };
