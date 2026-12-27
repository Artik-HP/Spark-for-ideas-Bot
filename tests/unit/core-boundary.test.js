const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { builtinModules } = require("module");

const SRC = path.join(__dirname, "..", "..", "src");
const PLATFORM = path.join(SRC, "platform") + path.sep;
// What the core may take from npm. Telegram and the database are the bot's own.
const ALLOWED_PACKAGES = new Set(["axios"]);
// Names that exist in Node only. setTimeout and structuredClone are in every engine.
const NODE_GLOBALS = /\b(?:process|global)\.|\bBuffer\b|\b__dirname\b|\b__filename\b/;

function codeOf(file) {
  return fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "");
}

function walk(entry) {
  const files = new Map();
  const queue = [[entry, "вход"]];

  while (queue.length) {
    const [file, from] = queue.shift();

    if (files.has(file)) continue;

    const code = file.endsWith(".json") ? "" : codeOf(file);
    const names = [...code.matchAll(/\brequire\(([^)]*)\)/g)].map((match) => match[1].trim());

    files.set(file, { from, code, names });

    for (const name of names.filter((value) => /^"\./.test(value))) {
      queue.push([require.resolve(path.resolve(path.dirname(file), JSON.parse(name))), path.relative(SRC, file)]);
    }
  }

  return files;
}

test("граница ядра: от src/core.js не видно Telegram, базы и окружения; Node — только в src/platform", () => {
  const files = walk(path.join(SRC, "core.js"));
  const problems = [];

  for (const [file, { from, code, names }] of files) {
    const name = path.relative(SRC, file).replaceAll("\\", "/");

    if (/^(?:handlers|bot|commands|database|account|site)|^services\/(?:telegram|auth|access|account)|^lab\/telegram/.test(name)) {
      problems.push(`${name} — часть бота (подключён из ${from})`);
    }

    if (file.startsWith(PLATFORM)) continue;

    for (const required of names.filter((value) => !/^"\./.test(value))) {
      const wanted = required.replace(/^"(?:node:)?|"$/g, "");

      if (!ALLOWED_PACKAGES.has(wanted)) {
        problems.push(`${name}: require(${required})${builtinModules.includes(wanted) ? " — модуль Node, ему место в src/platform" : ""}`);
      }
    }

    const global = code.match(NODE_GLOBALS);

    if (global) problems.push(`${name}: ${global[0]} есть только в Node`);
  }

  assert.deepEqual(problems, []);
  assert.ok(files.size > 40, "обход действительно прошёл по ядру");
});
