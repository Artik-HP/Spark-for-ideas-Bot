const { app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, nativeTheme, protocol, safeStorage, session, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const { createApp } = require("./app-api");
const { createDispatcher } = require("./ipc");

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

let window = null;
let core = null;

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true } }]);
app.setAppUserModelId("io.github.artik-hp.spark-ideas");
app.enableSandbox();

// A run from the sources has its own data, so that an experiment never touches the ideas of the installed application.
if (!app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", `${app.getPath("userData")} (dev)`);
}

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

  defaultSession.setPermissionRequestHandler((contents, permission, done) => done(false));
  defaultSession.setPermissionCheckHandler(() => false);
  // The page itself has no network: every request to OpenRouter is made by the main process.
  defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(?:app:\/\/spark\/|devtools:)/.test(details.url) }));

  app.on("web-contents-created", (created, contents) => {
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
}

const boundsFile = () => path.join(app.getPath("userData"), "window.json");

function savedBounds() {
  try {
    const { width, height } = JSON.parse(fs.readFileSync(boundsFile(), "utf8"));

    return Number.isInteger(width) && Number.isInteger(height) ? { width, height } : {};
  } catch {
    return {};
  }
}

function createWindow() {
  window = new BrowserWindow({
    width: 1180,
    height: 780,
    ...savedBounds(),
    minWidth: 860,
    minHeight: 560,
    show: false,
    title: app.getName(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#11111c" : "#fbf7ef",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false }
  });

  window.once("ready-to-show", () => window.show());
  window.on("close", () => {
    try {
      const { width, height } = window.getNormalBounds();

      fs.writeFileSync(boundsFile(), JSON.stringify({ width, height }));
    } catch { /* The size of the window is not worth an error. */ }
  });
  window.on("closed", () => { window = null; });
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

function notify(event) {
  window?.webContents.send("event", event);

  if (!Notification.isSupported()) return;

  const notification = new Notification({ title: app.getName(), body: event.text });

  notification.on("click", showWindow);
  notification.show();
}

const cipher = {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (bytes) => (await safeStorage.decryptStringAsync(bytes)).result
};

// Actions that need the system and not the core.
function systemActions() {
  const applyTheme = () => {
    nativeTheme.themeSource = core.actions["settings.get"].run({}).settings.theme;
  };
  const update = core.actions["settings.update"];

  applyTheme();

  return {
    "settings.update": { ...update, run(patch) {
      const result = update.run(patch);

      applyTheme();
      return result;
    } },
    "app.link": { spec: { name: { type: "enum", values: Object.keys(LINKS), required: true } }, run: async ({ name }) => {
      await shell.openExternal(LINKS[name]);
      return {};
    } },
    "app.copy": { spec: { text: { type: "custom", required: true, parse: (raw) => (typeof raw === "string" && raw.length <= 100000 ? { ok: true, value: raw } : { ok: false, error: "text" }) } }, run: ({ text }) => {
      clipboard.writeText(text);
      return {};
    } },
    "app.folder": { spec: {}, run: async () => {
      await shell.openPath(path.join(app.getPath("userData"), "data"));
      return {};
    } }
  };
}

async function start() {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  serveWindow();
  closeDoors();

  core = await createApp({
    dataDir: path.join(app.getPath("userData"), "data"),
    cipher,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    baseUrl: testServer(),
    version: app.getVersion(),
    notify
  });

  const dispatch = createDispatcher({ ...core.actions, ...systemActions() });

  ipcMain.handle("api", (event, name, args) => {
    const frame = event.senderFrame;

    if (!frame || frame !== event.sender.mainFrame || !frame.url.startsWith(`${ORIGIN}/`)) {
      return { ok: false, error: { code: "FORBIDDEN", message: "Запрос отклонён." } };
    }

    return dispatch(name, args);
  });
  createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", () => {
    const closing = core;

    core = null;
    closing?.close();
  });
  start().catch((error) => {
    // The sentence names the reason when the core knows one; never a stack.
    dialog.showErrorBox(app.getName(), error?.code === "STORAGE_IN_USE"
      ? "Файлы приложения уже открыты другой его копией. Закрой её и запусти снова."
      : `Не удалось запуститься (${error?.code || error?.name || "ошибка"}). Данные не изменены: они в папке ${path.join(app.getPath("userData"), "data")}.`);
    app.exit(1);
  });
}
