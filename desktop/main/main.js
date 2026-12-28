const { spawn } = require("child_process");
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeTheme, protocol, safeStorage, screen, session, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const logger = require("../../src/utils/logger");
const { version: coreVersion } = require("../../package.json");
const { createApp } = require("./app-api");
const { FLAG, createAutostart } = require("./autostart");
const { dropOldClaims, eraseData } = require("./data-folder");
const { createDesk } = require("./desk");
const { createDialogs } = require("./dialogs");
const { createDispatcher } = require("./ipc");
const { createShot } = require("./shot");

// The Electron side: the window, its rules and the system features. What the application does is in app-api.js.

const ORIGIN = "app://spark";
const UI = path.join(__dirname, "ui");
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// The window names a link, it never gives an address.
const LINKS = {
  keys: "https://openrouter.ai/keys",
  credits: "https://openrouter.ai/credits",
  models: "https://openrouter.ai/models",
  project: "https://github.com/Artik-HP/Spark-for-ideas-Bot"
};

// Questions of the quick window that go into the talk of the main one.
const TALK = new Set(["chat.send", "ideas.topic", "spark.ideas"]);

const WEB = { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false };

let window = null;
let core = null;
let desk = null;
let shot = null;
// The microphone opens only for a moment after the person has pressed its button.
const MIC_MS = 5000;
let micUntil = 0;
let quitting = false;
// Windows has started the application at login: it waits in the tray until somebody opens it.
let inTray = app.commandLine.hasSwitch(FLAG.slice(2));
// Events for the window that has not drawn itself yet: a reminder may be due at the very start. The others only refresh
// what is on the screen.
let waiting = [];
const LASTING = new Set(["open", "reminder", "daily", "picture"]);

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true } }]);
// The installer leaves its uninstaller next to the program: a portable file, a build folder and the sources have none.
const installed = app.isPackaged && fs.existsSync(path.join(path.dirname(process.execPath), `Uninstall ${path.basename(process.execPath)}`));

// Windows knows the notifications of a program by these two; installer.nsh removes what is registered under the second.
if (installed) {
  app.setAppUserModelId("io.github.artik-hp.spark-ideas");
  app.setToastActivatorCLSID("{8E079982-27F2-42B3-862F-8CB8F8FDBD56}");
}
app.enableSandbox();

// A run from the sources has its own data, so that an experiment never touches the ideas of the installed application.
if (!app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", `${app.getPath("userData")} (dev)`);
}

const autostart = createAutostart({ app, installed });
const dataDir = () => path.join(app.getPath("userData"), "data");

// For checks from the sources only: a fake OpenRouter on this computer.
function testServer() {
  const url = app.isPackaged ? "" : app.commandLine.getSwitchValue("openrouter-url");

  return /^http:\/\/127\.0\.0\.1:\d+\//.test(url) ? url : "";
}

// Files of the window come from one folder by a list made at start: a path from the page never reaches the disk.
function listFiles(dir, prefix = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory()
    ? listFiles(path.join(dir, entry.name), `${prefix}/${entry.name}`)
    : [[`${prefix}/${entry.name}`, path.join(dir, entry.name)]]));
}

function serveWindow() {
  const files = new Map(listFiles(UI));

  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    const file = url.host === "spark" ? files.get(url.pathname === "/" ? "/index.html" : url.pathname) : null;

    if (!file || request.method !== "GET") return new Response("", { status: 404 });

    return new Response(fs.readFileSync(file), {
      headers: { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "content-security-policy": CSP, "x-content-type-options": "nosniff" }
    });
  });
}

function closeDoors() {
  const { defaultSession } = session;

  const micWanted = () => Date.now() < micUntil;

  defaultSession.setPermissionRequestHandler((contents, permission, done, { mediaTypes = [], requestingUrl = "" }) => done(permission === "media" &&
    mediaTypes.length === 1 && mediaTypes[0] === "audio" && requestingUrl.startsWith(`${ORIGIN}/`) && micWanted()));
  defaultSession.setPermissionCheckHandler((contents, permission, origin, { mediaType }) => permission === "media" && mediaType === "audio" && micWanted());
  // The page itself has no network: every request to OpenRouter is made by the main process.
  defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(?:app:\/\/spark\/|devtools:)/.test(details.url) }));

  app.on("web-contents-created", (created, contents) => {
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
}

// The size of the window and whether the person has been told about the tray.
const windowFile = () => path.join(app.getPath("userData"), "window.json");

function windowState() {
  try {
    const { width, height, trayExplained } = JSON.parse(fs.readFileSync(windowFile(), "utf8"));

    return { ...(Number.isInteger(width) && Number.isInteger(height) ? { width, height } : {}), trayExplained: trayExplained === true };
  } catch {
    return { trayExplained: false };
  }
}

function keepWindowState(patch = {}) {
  try {
    const { width, height } = window.getNormalBounds();

    fs.writeFileSync(windowFile(), JSON.stringify({ ...windowState(), width, height, ...patch }));
  } catch { /* The size of the window is not worth an error. */ }
}

function createWindow() {
  // A reminder that was due at the start may have opened it already.
  if (window) return;

  const { width = 1180, height = 780 } = windowState();

  window = new BrowserWindow({
    width,
    height,
    minWidth: 860,
    // With a large scale the whole screen may be lower.
    minHeight: Math.min(560, screen.getPrimaryDisplay().workAreaSize.height),
    show: false,
    title: app.getName(),
    icon: desk.ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#11111c" : "#fbf7ef",
    webPreferences: WEB
  });

  window.once("ready-to-show", () => window.show());
  for (const name of ["hide", "minimize"]) window.on(name, () => window?.webContents.send("event", { kind: "hidden" }));
  window.on("close", (event) => {
    const { trayExplained } = windowState();
    const stays = !quitting && core?.actions["settings.get"].run({}).settings.closeToTray;

    keepWindowState(stays ? { trayExplained: true } : {});
    if (!stays) return;

    event.preventDefault();
    window.hide();
    if (!trayExplained) desk.stayInTray();
  });
  window.on("closed", () => {
    window = null;
    // Nothing else ends the application: see "window-all-closed".
    if (!quitting) app.quit();
  });
  window.webContents.on("context-menu", (event, { isEditable, selectionText }) => {
    const items = [
      ...(isEditable ? [{ role: "cut", label: "Вырезать" }] : []),
      ...(isEditable || selectionText ? [{ role: "copy", label: "Копировать" }] : []),
      ...(isEditable ? [{ role: "paste", label: "Вставить" }] : [])
    ];

    if (items.length) Menu.buildFromTemplate(items).popup({ window });
  });
  window.loadURL(`${ORIGIN}/`);
}

function showWindow() {
  if (!window) {
    createWindow();
    return;
  }

  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function sendToWindow(event) {
  if (!waiting) window?.webContents.send("event", event);
  else if (LASTING.has(event.kind)) waiting.push(event);
}

function open(target) {
  showWindow();
  if (target.screen) sendToWindow({ kind: "open", target });
}

function closeCore() {
  const closing = core;

  core = null;
  closing?.close();
}

const cipher = {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (bytes) => (await safeStorage.decryptStringAsync(bytes)).result
};

// Actions that need the system and not the core.
function restart() {
  // Without the flag of the automatic start: the person waits for a window.
  const args = process.argv.slice(1).filter((arg) => arg !== FLAG);
  // Set by the portable file for the program it has unpacked.
  const file = app.isPackaged && !installed && process.env.PORTABLE_EXECUTABLE_FILE;

  if (file) {
    // The restart of Electron would run from the temporary folder, which is deleted as soon as this process ends.
    app.releaseSingleInstanceLock();
    spawn(file, args, { cwd: path.dirname(file), detached: true, stdio: "ignore" })
      .on("error", (error) => logger.warn("The application did not start again:", error))
      .unref();
  } else {
    app.relaunch({ args });
  }

  app.quit();
}

function systemActions() {
  const applyTheme = () => {
    nativeTheme.themeSource = core.actions["settings.get"].run({}).settings.theme;
  };
  const update = core.actions["settings.update"];
  const withDesk = (state) => ({ ...state, desk: { ...desk.describe(), autostart: autostart.describe() } });
  const state = core.actions["app.state"];

  applyTheme();

  return {
    "settings.update": { ...update, run(patch) {
      const result = update.run(patch);

      applyTheme();
      desk.setHotkey(result.settings.hotkey);
      return withDesk(result);
    } },
    "app.state": { ...state, run: () => withDesk(state.run({})) },
    // The window has drawn itself and listens.
    "app.ready": { spec: {}, run: () => {
      const events = waiting || [];

      waiting = null;
      events.forEach(sendToWindow);
      return {};
    } },
    "app.show": { spec: { screen: { type: "enum", values: ["spark", "chat", "bank", "settings"], required: true }, id: { type: "string", max: 20 }, send: { type: "string", max: 300 } }, run: (target) => {
      desk.hideQuick();
      open(target);
      return {};
    } },
    "app.autostart": { spec: { on: { type: "bool", required: true } }, run: ({ on }) => {
      autostart.set(on);
      return {};
    } },
    "app.quick": { spec: {}, run: () => {
      desk.toggleQuick();
      return {};
    } },
    "mic.allow": { spec: {}, run: () => {
      micUntil = Date.now() + MIC_MS;
      return {};
    } },
    "app.paste": { spec: {}, run: () => {
      const { text: max } = core.actions["app.state"].run({}).limits;
      const copied = clipboard.readText().trim();

      return { text: copied.slice(0, max), cut: copied.length > max };
    } },
    ...shot.actions,
    "app.grow": { spec: {}, run: () => {
      desk.growQuick();
      return {};
    } },
    "app.quit": { spec: {}, run: () => {
      setImmediate(() => app.quit());
      return {};
    } },
    // Everything on this computer, the key and the settings included. The window has asked twice.
    "app.erase": { spec: { sure: { type: "enum", values: ["удалить"], required: true } }, run: () => {
      setImmediate(() => {
        try {
          closeCore();
          autostart.set(false);
        } catch (error) {
          logger.warn("Something did not close before the data was deleted:", error);
        }

        const left = eraseData(dataDir());

        if (left.length) {
          dialog.showErrorBox(app.getName(), `Удалось стереть не всё: эти файлы держит другая программа — ${left.join(", ")}. Закрой её и удали данные ещё раз.\n\nПапка: ${dataDir()}`);
        }
        restart();
      });
      return {};
    } },
    ...createDialogs({ files: core.files, parent: () => window, testFile: app.isPackaged ? "" : app.commandLine.getSwitchValue("test-file") }),
    "app.link": { spec: { name: { type: "enum", values: Object.keys(LINKS), required: true } }, run: async ({ name }) => {
      await shell.openExternal(LINKS[name]);
      return {};
    } },
    "app.copy": { spec: { text: { type: "custom", required: true, parse: (raw) => (typeof raw === "string" && raw.length <= 100000 ? { ok: true, value: raw } : { ok: false, error: "text" }) } }, run: ({ text }) => {
      clipboard.writeText(text);
      return {};
    } },
    "app.folder": { spec: {}, run: async () => {
      await shell.openPath(dataDir());
      return {};
    } }
  };
}

async function start() {
  // Whether the main window was on the screen before a shot.
  let restore = false;

  await app.whenReady();
  Menu.setApplicationMenu(null);
  serveWindow();
  closeDoors();
  shot = createShot({
    url: `${ORIGIN}/`,
    webPreferences: WEB,
    test: !app.isPackaged && app.commandLine.hasSwitch("test-file"),
    // Our windows would only cover what the person wants to show. They come back after the picture.
    hideWindows() {
      const shown = Boolean(window?.isVisible() && !window.isMinimized());

      restore = shown;
      if (shown) window.hide();
      return desk.hideQuick() || shown;
    },
    showAgain: () => {
      if (restore) showWindow();
    },
    deliver(bytes) {
      open({ screen: "chat" });
      sendToWindow({ kind: "picture", bytes });
    }
  });
  desk = createDesk({
    installed,
    postpone: (args) => core.actions["reminders.snooze"].run(args),
    keepReminder: (reminder) => core.keepReminder(reminder),
    takeShot: () => shot.start().catch((error) => logger.warn("The screen was not captured:", error)),
    url: `${ORIGIN}/`,
    webPreferences: WEB,
    open,
    isWindowActive: () => Boolean(window?.isFocused()),
    showInWindow: sendToWindow,
    warn: (text) => logger.warn(text)
  });

  // There is one copy of the application, so whatever an earlier run has left is nobody's.
  dropOldClaims(dataDir());
  core = await createApp({
    dataDir: dataDir(),
    cipher,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    baseUrl: testServer(),
    version: app.getVersion(),
    coreVersion,
    notify: (event) => desk.notify(event)
  });

  const { asWindow } = core;
  const dispatch = createDispatcher({ ...core.actions, ...systemActions() });

  ipcMain.handle("api", async (event, name, args) => {
    const frame = event.senderFrame;

    if (!frame || frame !== event.sender.mainFrame || !frame.url.startsWith(`${ORIGIN}/`)) {
      return { ok: false, error: { code: "FORBIDDEN", message: "Запрос отклонён." } };
    }

    const result = await asWindow(event.sender.id, () => dispatch(name, args));

    // What was asked or saved in the quick window appears in the main one.
    if (desk.isQuick(event.sender) && result.ok && !name.startsWith("app.")) sendToWindow({ kind: "changed", talk: TALK.has(name) });
    return result;
  });
  desk.start();
  desk.setHotkey(core.actions["settings.get"].run({}).settings.hotkey);
  if (!inTray) createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (event, argv) => {
    if (argv.includes(FLAG)) return;

    // Still starting: the window opens as soon as there is something to show.
    if (core) showWindow();
    else inTray = false;
  });
  // The application lives in the tray, also when no window has been opened yet. The main window quits it when the person
  // has switched the tray off; without this listener Electron would quit after a shot of the screen.
  app.on("window-all-closed", () => {});
  // Windows is shutting down: "will-quit" may not come.
  app.on("browser-window-created", (event, created) => created.on("session-end", closeCore));
  app.on("before-quit", () => { quitting = true; });
  app.on("will-quit", () => {
    desk?.stop();
    closeCore();
  });
  start().catch((error) => {
    // The sentence names the reason when the core knows one; never a stack.
    dialog.showErrorBox(app.getName(), error?.code === "STORAGE_IN_USE"
      ? "Файлы приложения уже открыты другой его копией. Закрой её и запусти снова."
      : `Не удалось запуститься (${error?.code || error?.name || "ошибка"}). Данные не изменены: они в папке ${dataDir()}.`);
    app.exit(1);
  });
}
