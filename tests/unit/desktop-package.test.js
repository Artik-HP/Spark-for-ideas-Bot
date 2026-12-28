const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { FLAG, createAutostart } = require("../../desktop/main/autostart");
const builder = require("../../desktop/builder.config");

const DESKTOP = path.join(__dirname, "..", "..", "desktop");
const read = (file) => fs.readFileSync(path.join(DESKTOP, file), "utf8");

// The part of Electron that keeps the entry in the registry, and the switch of the Task Manager.
function createWindowsStart() {
  const state = { entry: null, allowed: true };

  return {
    state,
    getLoginItemSettings: ({ path: exe, args }) => {
      const same = state.entry?.path === exe && state.entry.args.join() === args.join();

      return { openAtLogin: same, launchItems: state.entry ? [{ name: "spark", path: state.entry.path, args: state.entry.args, enabled: state.allowed }] : [] };
    },
    setLoginItemSettings: ({ openAtLogin, enabled, path: exe, args }) => {
      state.entry = openAtLogin ? { path: exe, args } : null;
      state.allowed = enabled;
    }
  };
}

test("автозапуск: выключен, пока его не включили, и запускает программу в трее", () => {
  const app = createWindowsStart();
  const autostart = createAutostart({ app, installed: true });

  assert.deepEqual(autostart.describe(), { available: true, on: false });
  assert.equal(autostart.set(true).on, true);
  assert.deepEqual(app.state.entry, { path: process.execPath, args: [FLAG] });
  assert.equal(autostart.set(false).on, false);
  assert.equal(app.state.entry, null);
});

test("автозапуск: выключенный в диспетчере задач виден как выключенный, и переключатель включает его снова", () => {
  const app = createWindowsStart();
  const autostart = createAutostart({ app, installed: true });

  autostart.set(true);
  app.state.allowed = false;
  assert.equal(autostart.describe().on, false);
  assert.equal(autostart.set(true).on, true);
});

test("автозапуск: portable-файл и запуск из исходников не трогают Windows", () => {
  const app = createWindowsStart();

  assert.deepEqual(createAutostart({ app, installed: false }).set(true), { available: false, on: false });
  assert.equal(app.state.entry, null);
});

test("сборка: идентификатор один и тот же, версия одна и та же, наружу ничего не публикуется", () => {
  const manifest = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));

  assert.ok(read("main/main.js").includes(`"${builder.appId}"`), "по нему Windows узнаёт уведомления");
  const [, clicks] = read("main/main.js").match(/setToastActivatorCLSID\("(\{[0-9A-F-]{36}\})"\)/);

  assert.ok(read("installer.nsh").includes(`Software\\Classes\\CLSID\\${clicks}"`), "удаление стирает регистрацию уведомлений");
  assert.deepEqual([lock.version, lock.packages[""].version], [manifest.version, manifest.version]);
  assert.equal(builder.publish, null);
  assert.match(manifest.scripts.build, /--publish never/);
});

test("команды сборки: рядом нет файла с тем же именем, который Windows запустила бы вместо программы", () => {
  for (const folder of [DESKTOP, path.join(DESKTOP, "..")]) {
    const files = fs.readdirSync(folder).map((name) => name.toLowerCase());
    const { scripts } = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
    const commands = Object.values(scripts).flatMap((line) => line.split(/&&|\|\|/)).map((part) => part.trim().split(/\s+/)[0].toLowerCase());

    for (const command of new Set(commands)) {
      assert.deepEqual(files.filter((name) => [".com", ".exe", ".bat", ".cmd", ".vbs", ".js", ".wsf"].some((end) => name === command + end)), [], command);
    }
  }
});

test("сборка: в программу входит только dist, установка не просит прав администратора и не стирает идеи", () => {
  assert.deepEqual(builder.files, ["dist/**"]);
  assert.equal(JSON.parse(read("package.json")).dependencies, undefined, "зависимости попали бы в установщик");
  assert.equal(builder.nsis.perMachine, false);
  assert.equal(builder.portable.unpackDirName, true, "второй запуск portable-файла не трогает файлы первого");
  assert.equal(builder.nsis.deleteAppDataOnUninstall, false);
  assert.deepEqual(["runAsNode", "enableNodeOptionsEnvironmentVariable", "enableNodeCliInspectArguments"].filter((name) => builder.electronFuses[name] !== false), []);
  assert.equal(builder.electronFuses.onlyLoadAppFromAsar && builder.electronFuses.enableEmbeddedAsarIntegrityValidation, true);
});
