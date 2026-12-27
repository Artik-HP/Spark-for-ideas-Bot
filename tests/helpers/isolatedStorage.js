// Require this first in a unit test that loads the handlers: they open the chat memory and take its writer lock, and
// the default path is the developer's own memory.json, which a running bot or another test file may be holding.
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aibot-unit-"));

process.env.MEMORY_FILE = path.join(dir, "memory.json");
process.env.COMPANION_FILE = path.join(dir, "companion.json");
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
