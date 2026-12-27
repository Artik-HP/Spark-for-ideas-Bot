const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { SPARK_SHAPES } = require("../../src/ideas/spark");
const { SPARK_MODES } = require("../../src/ideas/modes");

// The documentation is compared with the code, so that a release cannot ship with a forgotten command or setting.

const ROOT = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const all = (text, pattern) => [...new Set([...text.matchAll(pattern)].map((match) => match[1]))];

function filesIn(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? filesIn(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]));
}

test("версия одна и та же в package.json, package-lock.json, README и CHANGELOG", () => {
  const { version } = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));

  assert.deepEqual([lock.version, lock.packages[""].version], [version, version]);
  assert.equal(read("README.md").match(/Версия \*\*([\d.]+)\*\*/)?.[1], version);
  assert.equal(read("CHANGELOG.md").match(/^## ([\d.]+)/m)?.[1], version, "первой описана текущая версия");
});

test("каждая переменная окружения описана в README и .env.example", () => {
  // An old spelling of BOT_TO_BOT_TARGET, still read so that existing installations keep working.
  const aliases = ["BOT_TO_BOT_TARGET_USERNAME"];
  const names = all(read("src/config.js"), /(?:read\w+|clean)\(env, "([A-Z0-9_]+)"/g).filter((name) => !aliases.includes(name));

  assert.ok(names.length > 50);

  for (const file of ["README.md", ".env.example"]) {
    const text = read(file);

    assert.deepEqual(names.filter((name) => !text.includes(name)), [], file);
  }
});

test("README называет все команды, режимы и формы искры, а ARCHITECTURE — все модули", () => {
  const readme = read("README.md");
  const architecture = read("ARCHITECTURE.md");
  const commands = ["src/commands.js", "src/ideas/commands.js"].flatMap((file) => all(read(file), /command: "(\w+)"/g));

  assert.deepEqual(commands.filter((name) => !new RegExp(`/${name}\\b`).test(readme)), []);
  assert.deepEqual([...SPARK_MODES.map((mode) => mode.id), ...SPARK_SHAPES.map((shape) => shape.name)].filter((name) => !readme.includes(`\`${name}\``)), []);
  assert.deepEqual([...filesIn("src"), ...filesIn("scripts")].filter((file) => {
    const { base, name } = path.parse(file);

    return !architecture.includes(base) && !architecture.includes(`\`${name}\``);
  }), []);
});

test("ссылки внутри документации ведут на существующие файлы", () => {
  const documents = ["README.md", "ARCHITECTURE.md", "AGENTS.md", "CHANGELOG.md", ...fs.readdirSync(path.join(ROOT, "docs")).filter((file) => file.endsWith(".md")).map((file) => `docs/${file}`)];
  const dead = documents.flatMap((file) => all(read(file), /\]\((?!https?:|#|mailto:)([^)#\s]+)/g)
    .filter((link) => !fs.existsSync(path.join(ROOT, path.dirname(file), link))).map((link) => `${file} → ${link}`));

  assert.deepEqual(dead, []);
});
