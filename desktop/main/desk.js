const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, screen } = require("electron");
const path = require("path");

// The parts of the application outside its window: the icon in the tray, the hotkey, the quick window and the
// notifications of Windows. `actions` are the core's, `open(target)` shows the main window on a screen.

const ICON = path.join(__dirname, "icon.ico");
const SNOOZE_MINUTES = 15;
// Low until there is something to show below the field.
const QUICK = { width: 640, height: 184 };
const QUICK_TALL = 480;

function createDesk({ installed, actions, takeShot, url, webPreferences, open, isWindowActive, showInWindow, warn }) {
  // Electron forgets a notification nobody holds, and its buttons stop working.
  const shown = new Set();
  let tray = null;
  let quick = null;
  let hotkey = "";
  let hotkeyWorks = false;
  // The hint over the icon in the tray: what a click on it does, and one that came before the icon.
  let onballoon = null;
  let early = null;

  function hideQuick() {
    if (!quick?.isVisible()) return false;

    quick.hide();
    quick.webContents.send("event", { kind: "hidden" });
    return true;
  }

  function toggleQuick() {
    if (quick?.isVisible()) {
      hideQuick();
      return;
    }

    if (!quick) {
      quick = new BrowserWindow({
        ...QUICK, show: false, frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: true, title: app.getName(), icon: ICON, webPreferences
      });
      // It keeps the text and the answer until the next time.
      quick.on("blur", hideQuick);
      quick.on("closed", () => { quick = null; });
      quick.webContents.on("before-input-event", (event, input) => {
        if (input.type === "keyDown" && input.key === "Escape") hideQuick();
      });
      quick.loadURL(`${url}quick.html`);
    }

    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

    quick.setPosition(Math.round(workArea.x + (workArea.width - QUICK.width) / 2), Math.round(workArea.y + workArea.height * 0.18));
    quick.show();
    quick.focus();
    quick.webContents.send("event", { kind: "shown" });
  }

  function drawMenu() {
    tray?.setContextMenu(Menu.buildFromTemplate([
      { label: "Открыть", click: () => open({}) },
      { label: "Быстрое окно", ...(hotkeyWorks ? { accelerator: hotkey, registerAccelerator: false } : {}), click: toggleQuick },
      { label: "Снимок области экрана", click: takeShot },
      { type: "separator" },
      { label: "Выход", click: () => app.quit() }
    ]));
  }

  // The combination may belong to another program: then it does not work, and the settings say so.
  function setHotkey(next) {
    if (next === hotkey && hotkeyWorks) return;

    globalShortcut.unregisterAll();
    hotkey = next;

    try {
      hotkeyWorks = Boolean(next) && globalShortcut.register(next, toggleQuick);
    } catch {
      hotkeyWorks = false;
    }
    drawMenu();
  }

  function balloon(hint) {
    if (!tray) {
      early = hint;
      return;
    }

    onballoon = hint.onclick;
    tray.displayBalloon({ title: hint.title, content: hint.body, icon: ICON });
  }

  function present({ title, body, buttons = [], onclick, fallback }) {
    // For a notification Electron puts a shortcut to the running program into the Start menu. Only the installed one may
    // have it: from a portable file it would lead to a temporary folder.
    if (!installed) {
      balloon({ title, body, onclick });
      return;
    }

    if (!Notification.isSupported()) {
      fallback();
      return;
    }

    const notification = new Notification({ title, body, icon: ICON, actions: buttons.map(({ label }) => ({ type: "button", text: label })), timeoutType: buttons.length ? "never" : "default" });
    const forget = () => shown.delete(notification);

    shown.add(notification);
    notification.on("click", () => {
      forget();
      onclick();
    });
    notification.on("action", ({ actionIndex }) => {
      forget();
      buttons[actionIndex]?.run();
    });
    // "close" also comes when the notification only moves to the notification centre, where its buttons still work.
    notification.on("failed", () => {
      forget();
      warn("Windows did not show a notification.");
      fallback();
    });
    notification.show();
  }

  const snooze = ({ text, idea }) => actions["reminders.add"].run({ text, minutes: SNOOZE_MINUTES, idea: idea || undefined });

  function notify(event) {
    const inWindow = () => showInWindow(event);

    if (isWindowActive()) {
      inWindow();
      return;
    }

    const fallback = () => {
      open({});
      inWindow();
    };

    if (event.kind === "reminder") {
      const { reminder } = event;
      const target = reminder.idea ? { screen: "bank", id: reminder.idea } : { screen: "reminders" };

      // The hint over the tray icon has no buttons and goes away by itself: the reminder also waits in the window.
      if (!installed) inWindow();

      present({
        title: "Напоминание",
        body: reminder.text,
        onclick: () => open(target),
        fallback,
        buttons: [{ label: "Открыть", run: () => open(target) }, { label: `Отложить на ${SNOOZE_MINUTES} минут`, run: () => {
          try {
            snooze(reminder);
          } catch {
            // Ten reminders already: better seen now than lost.
            fallback();
          }
        } }]
      });
      return;
    }

    const { forgotten } = event;
    const target = { screen: "spark", code: event.code };

    present({
      title: "Искра дня",
      body: `${event.text}${forgotten ? `\nА идея «${forgotten.title}» ждёт уже ${forgotten.days} дн.` : ""}`,
      onclick: () => open(target),
      fallback,
      buttons: [{ label: "Открыть", run: () => open(target) }, ...(forgotten ? [{ label: "К забытой идее", run: () => open({ screen: "bank", id: forgotten.id }) }] : [])]
    });
  }

  return {
    ICON,
    notify,
    setHotkey,
    toggleQuick,
    hideQuick,
    growQuick: () => quick?.setBounds({ ...quick.getBounds(), height: QUICK_TALL }),
    isQuick: (contents) => quick?.webContents === contents,
    describe: () => ({ hotkey, hotkeyWorks }),
    stayInTray: () => present({
      title: "Я остался в трее",
      body: "Напоминания и быстрое окно работают дальше. Выйти совсем можно через меню значка.",
      onclick: () => open({}),
      fallback: () => {}
    }),
    start() {
      tray = new Tray(ICON);
      tray.setToolTip(app.getName());
      tray.on("click", () => open({}));
      tray.on("balloon-click", () => onballoon?.());
      drawMenu();
      if (early) balloon(early);
    },
    stop() {
      globalShortcut.unregisterAll();
      tray?.destroy();
      tray = null;
    }
  };
}

module.exports = { createDesk };
