const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { dropOldClaims, eraseData } = require("../../desktop/main/data-folder");
const { startApp } = require("../helpers/desktopApp");

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "aibot-data-"));

test("после выключения Windows заметки о владельце файлов не мешают запуску, даже если их номер процесса занят", async () => {
  const world = await startApp({ key: "" });
  const { dir } = world;
  const lock = path.join(dir, "chat.json.writer-lock");

  await world.call("bank.save", { title: "Кофе по подписке", pitch: "Абонемент на кофе в трёх кофейнях." });
  // The computer is switched off: nobody closes anything, and the number later belongs to another program.
  const copy = path.join(newDir(), "data");
  fs.cpSync(dir, copy, { recursive: true });
  await world.stop();
  const claims = fs.readdirSync(copy).filter((name) => name.includes("lock"));
  assert.ok(claims.includes(path.basename(lock)), "заметка в файлах есть");
  swapPids(copy, process.ppid);

  await assert.rejects(startApp({ dataDir: copy, key: "" }), "без уборки приложение не открыло бы файлы");
  dropOldClaims(copy);
  assert.deepEqual(fs.readdirSync(copy).filter((name) => name.includes("lock")), []);
  const again = await startApp({ dataDir: copy, key: "" });

  try {
    assert.equal((await again.call("bank.list", {})).total, 1);
  } finally {
    await again.stop();
  }
});

function swapPids(dir, pid) {
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);

    if (entry.isFile() && file.includes("lock")) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll(String(process.pid), String(pid)));
  }
}

test("удаление данных: занятый файл не спасает остальные, ключ исчезает первым", () => {
  const dir = newDir();
  const rmSync = fs.rmSync;
  const removed = [];

  for (const name of ["chat.json", "key.bin", "settings.json"]) fs.writeFileSync(path.join(dir, name), "x");
  fs.mkdirSync(path.join(dir, "logs"));
  fs.rmSync = (file, options) => {
    removed.push(path.basename(file));
    if (path.basename(file) === "chat.json") throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return rmSync(file, options);
  };
  try {
    assert.deepEqual(eraseData(dir), ["chat.json"]);
  } finally {
    fs.rmSync = rmSync;
  }
  assert.equal(removed[0], "key.bin");
  assert.deepEqual(fs.readdirSync(dir), ["chat.json"]);
  assert.deepEqual(eraseData(dir), []);
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(eraseData(dir), [], "папки уже нет");
});

test("настройки: занятый файл не сбрасывает лимиты, а повреждённый откладывается", (t) => {
  const { createSettings } = require("../../desktop/main/settings");
  const dir = newDir();
  const file = path.join(dir, "settings.json");
  const readFileSync = fs.readFileSync;
  let held = true;

  createSettings(file).update({ dailyDollars: 1 });
  const before = fs.readdirSync(dir);
  t.mock.method(fs, "readFileSync", (name, ...rest) => {
    if (held && String(name) === file) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return readFileSync(name, ...rest);
  });
  assert.throws(() => createSettings(file), (error) => error.code === "EBUSY");
  assert.deepEqual(fs.readdirSync(dir), before);
  held = false;
  assert.equal(createSettings(file).get().dailyDollars, 1);

  fs.writeFileSync(file, "{");
  assert.equal(createSettings(file).get().dailyDollars, 0);
  assert.ok(fs.readdirSync(dir).some((name) => name.includes(".corrupt-")));
});
