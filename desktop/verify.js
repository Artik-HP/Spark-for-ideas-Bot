// Checks what `npm run desktop:build` has made: runs the program without Node in PATH, the portable file, and the
// installer the whole way — install, start with Windows, update, remove. Everything goes to temporary folders; ideas of
// an installed application are not touched, and when there is one, the installer part refuses to run.
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { promisify } = require("util");
const { listPackage } = require("@electron/asar");
const { launch, newProfile, pagesOf, relaunched, startWindow, until } = require("./driver");
const { appId } = require("./electron-builder");
const { name: packageName, version, productName } = require("./package.json");
const { version: coreVersion } = require("../package.json");

const run = promisify(execFile);
const RELEASE = path.join(__dirname, "release");
const FILES = { setup: path.join(RELEASE, `Spark-Ideas-Setup-${version}.exe`), portable: path.join(RELEASE, `Spark-Ideas-Portable-${version}.exe`), program: path.join(RELEASE, "win-unpacked", "SparkIdeas.exe") };
const say = (text) => process.stdout.write(`${text}\n`);
// A computer without Node, and with variables that turn an ordinary Electron program into somebody else's tool.
const env = { ...process.env, PATH: path.join(process.env.SystemRoot, "System32"), ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--require=C:/no-such-file.js" };

for (const name of Object.keys(env)) if (name !== "PATH" && name.toUpperCase() === "PATH") delete env[name];

async function openProgram(options) {
  const window = await startWindow({ env, patience: 60000, ...options });

  await window.until("document.querySelector('.slot')", "искра при запуске");

  const { value: { about, desk } } = await window.run("return window.spark.call('app.state')");

  assert.deepEqual([about.version, about.core], [version, coreVersion]);
  return { window, autostart: desk.autostart };
}

// `restarted`: the program has started itself anew, and nobody knows its exit code.
async function closeProgram(window, { restarted = false } = {}) {
  assert.deepEqual(window.problems, [], "в консоли окна нет ошибок");
  assert.equal(await window.quit(), restarted ? null : 0);
}

function checkFiles() {
  for (const file of Object.values(FILES)) assert.ok(fs.existsSync(file), `${path.relative(RELEASE, file)}: сначала npm run desktop:build`);

  const packed = listPackage(path.join(RELEASE, "win-unpacked", "resources", "app.asar"), { isPack: false }).map((name) => name.replaceAll("\\", "/"));

  assert.deepEqual(packed.filter((name) => !/^\/(?:dist(?:\/.*)?|package\.json)$/.test(name)), [], "в программу попало лишнее");
  say(`файлы: установщик ${megabytes(FILES.setup)} МБ, portable ${megabytes(FILES.portable)} МБ, внутри только приложение`);
}

const megabytes = (file) => Math.round(fs.statSync(file).size / 1024 / 1024);

async function powershell(script) {
  const text = `$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`;
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(text, "utf16le").toString("base64")]);

  return stdout.trim();
}

// The temporary folder a portable file has unpacked itself to.
async function folderOf(profile) {
  const exe = await powershell(`(Get-CimInstance Win32_Process -Filter "Name = 'SparkIdeas.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | Select-Object -First 1).ExecutablePath`);

  return path.dirname(exe);
}

const countFiles = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;

async function checkPortable() {
  const { window, autostart } = await openProgram({ exe: FILES.portable });
  const { profile, or } = window;
  let last = window;

  try {
    assert.deepEqual(autostart, { available: false, on: false });

    const folder = await folderOf(profile);
    const files = countFiles(folder);

    assert.ok(files > 10, folder);
    // The person has forgotten about the icon in the tray and opens the file again.
    await launch({ exe: FILES.portable, profile, env, second: true }).exited;
    assert.equal(countFiles(folder), files, "второй запуск не тронул файлы первого");
    say("portable: запускается без установки и без Node, второй запуск не мешает первому");

    await window.run("await window.spark.call('bank.save', { title: 'Клуб тишины', pitch: 'Вечера без разговоров для соседей по дому.' })");

    const erase = () => window.run("window.spark.call('app.erase', { sure: 'удалить' })").catch(() => {});
    const running = await relaunched(profile, erase, 60000);

    last = (await openProgram({ exe: FILES.portable, profile, or, running })).window;
    assert.equal(await last.run("return (await window.spark.call('bank.list', {})).value.ideas.length"), 0);

    const second = await folderOf(profile);

    await closeProgram(last, { restarted: true });
    await until(() => !fs.existsSync(folder) && !fs.existsSync(second), "временные папки удалены", 30000);
    say("portable: после удаления данных открылся пустым, временных папок не осталось");
  } finally {
    await last.quit();
    await last.clean();
  }
}

// What Windows knows about the program.
async function readSystem() {
  return JSON.parse(await powershell(`
    $installed = Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object DisplayName -eq '${productName}'
    $start = Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run -ErrorAction SilentlyContinue
    $link = Join-Path ([Environment]::GetFolderPath('Programs')) '${productName}.lnk'
    @{ version = "$($installed.DisplayVersion)"; uninstall = "$($installed.UninstallString)"; run = "$($start.'${appId}')"; link = Test-Path -LiteralPath $link; copy = Test-Path (Join-Path $env:LOCALAPPDATA '${packageName}-updater') } | ConvertTo-Json -Compress`));
}

// Things that belong to a person, and on somebody's computer they are real: an application may keep its ideas in this
// folder. So only an empty computer of a build service checks that the uninstaller leaves the ideas and takes away the
// entry for the clicks on notifications.
const EMPTY_COMPUTER = Boolean(process.env.CI);
const IDEAS = path.join(process.env.APPDATA || "", productName, "data", "check.txt");
const CLICKS = "HKCU:\\Software\\Classes\\CLSID\\{8E079982-27F2-42B3-862F-8CB8F8FDBD56}";

async function checkInstaller() {
  const before = await readSystem();

  if (before.uninstall || before.run || before.link) {
    say("установщик: пропущен, приложение уже установлено, и проверка удалила бы его");
    return false;
  }

  // A space and Russian letters, as in the folder of a person called "Анна К".
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "spark-setup-"));
  const place = path.join(folder, "Анна К", "SparkIdeas");
  const exe = path.join(place, "SparkIdeas.exe");
  const profile = newProfile();
  // "/D" takes the rest of the line as it is, without quotes.
  const install = () => run(FILES.setup, ["/S", "--no-desktop-shortcut", `/D=${place}`], { windowsVerbatimArguments: true });

  try {
    await install();
    assert.ok(fs.existsSync(exe), "программа на месте");

    const installed = await readSystem();

    assert.equal(installed.version, version);
    assert.equal(installed.link, true, "ярлык в меню «Пуск»");
    assert.equal(installed.run, "", "автозапуск по умолчанию выключен");
    assert.equal(installed.copy, false, "установщик не оставил копию себя");
    say("установщик: программа поставлена, автозапуск выключен");

    const { window, autostart } = await openProgram({ exe, profile });

    assert.deepEqual(autostart, { available: true, on: false });
    await window.run("await window.spark.call('bank.save', { title: 'Клуб тишины', pitch: 'Вечера без разговоров для соседей по дому.' })");
    await window.run("await window.spark.call('app.autostart', { on: true })");
    assert.equal(await window.run("return (await window.spark.call('app.state')).value.desk.autostart.on"), true);
    await closeProgram(window);

    const { run: command } = await readSystem();

    assert.equal(command, `"${exe}" --autostart`);

    const running = launch({ exe, profile, env, args: ["--autostart"] });

    await pagesOf(profile, 60000);
    await window.wait(1500);
    assert.deepEqual(await pagesOf(profile), [], "при запуске вместе с Windows окна нет");
    say("автозапуск: Windows запустит программу сразу в трее");

    // The program is still running in the tray: the installer closes it and puts the files anew.
    await install();
    await running.exited;
    assert.equal((await readSystem()).run, command, "обновление не выключает автозапуск");

    const again = await openProgram({ exe, profile, or: window.or });

    assert.equal(again.autostart.on, true);
    assert.equal(await again.window.run("return (await window.spark.call('bank.list', {})).value.ideas[0].title"), "Клуб тишины");
    await closeProgram(again.window);
    await window.or.stop();
    say("обновление поверх: идеи и автозапуск на месте");

    if (EMPTY_COMPUTER) {
      fs.mkdirSync(path.dirname(IDEAS), { recursive: true });
      fs.writeFileSync(IDEAS, "идея");
      await powershell(`New-Item -Force '${CLICKS}' | Out-Null`);
    }
  } finally {
    const { uninstall } = await readSystem();

    if (uninstall) {
      // The uninstaller goes on in a copy of itself, so its end is seen by the files.
      await run(uninstall.match(/"([^"]+)"/)[1], ["/S"]);
      await until(() => !fs.existsSync(place), "удаление программы", 30000);
      // The last entries go after the files.
      await until(async () => {
        const { uninstall: entry, run: command, link, copy } = await readSystem();

        return !entry && !command && !link && !copy;
      }, "записи Windows о программе удалены");
    }

    for (const dir of [folder, profile]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  if (EMPTY_COMPUTER) {
    assert.ok(fs.existsSync(IDEAS), "идеи остались");
    assert.equal(await powershell(`Test-Path '${CLICKS}'`), "False", "записи о нажатиях на уведомления нет");
  }
  say(`удаление: программы, ярлыка и автозапуска нет${EMPTY_COMPUTER ? ", идеи остались" : ""}`);
  return true;
}

async function main() {
  checkFiles();

  const results = await Promise.allSettled([checkPortable(), checkInstaller()]);
  const failed = results.filter(({ status }) => status === "rejected");

  for (const { reason } of failed) process.stderr.write(`${reason.stack}\n`);
  if (failed.length) process.exit(1);
  say(results[1].value ? "Готово: сборка проверена." : "Проверено всё, кроме установщика.");
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
