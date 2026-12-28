const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, screen } = require("electron");
const path = require("path");

// The parts of the application outside its window: the icon in the tray, the hotkey, the quick window and the
// notifications of Windows. `open(target)` shows the main window on a screen, `postpone` moves a reminder.

const ICON = path.join(__dirname, "icon.ico");
const SNOOZE_MINUTES = 15;
// Low until there is something to show below the field.
const QUICK = { width: 640, height: 184 };
const QUICK_TALL = 480;

function createDesk({ installed, postpone, keepReminder, takeShot, url, webPreferences, open, isWindowActive, showInWindow, warn }) {
  // Electron forgets a notification nobody holds, and its buttons stop working.
  const shown = new Set();
  let tray = null;
  let quick = null;
  let hotkey = "";
  let hotkeyWorks = false;
  // The hint over the icon in the tray: what a click on it does, and one that came before the icon.
  let onballoon = null;
  let early = null;
  // Daily sparks put off by the person.
  const later = new Set();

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

  // Answers { keep: true } when the event is only on the screen of the window, where it may never be seen.
  function notify(event) {
    let keep = false;
    let answered = false;
    const inWindow = () => {
      keep = true;
      showInWindow(event);
    };

    if (isWindowActive()) {
      inWindow();
      return { keep };
    }

    const answer = () => {
      answered = true;
      return { keep };
    };
    const fallback = () => {
      open({});
      inWindow();
      // Too late to answer: the reminder has left the file already.
      if (!answered || event.kind !== "reminder") return;
      try {
        keepReminder(event.reminder);
      } catch {
        warn("The reminder on the screen was not kept on the disk.");
      }
    };

    // The hint over the tray icon has no buttons and goes away by itself: the event also waits in the window.
    if (!installed) inWindow();

    if (event.kind === "reminder") {
      const { reminder } = event;
      const target = reminder.idea ? { screen: "bank", id: reminder.idea } : { screen: "reminders" };

      present({
        title: "Напоминание",
        body: reminder.text,
        onclick: () => open(target),
        fallback,
        buttons: [{ label: "Открыть", run: () => open(target) }, { label: `Отложить на ${SNOOZE_MINUTES} минут`, run: () => {
          try {
            postpone({ id: reminder.id, text: reminder.text, minutes: SNOOZE_MINUTES, idea: reminder.idea || undefined });
            showInWindow({ kind: "reminders" });
          } catch {
            // Ten reminders already: better seen now than lost.
            fallback();
          }
        } }]
      });
      // The list on the screen, if it is open, has one reminder less.
      showInWindow({ kind: "reminders" });
      return answer();
    }

    const { forgotten } = event;
    const target = { screen: "spark", code: event.code };

    present({
      title: "Искра дня",
      body: `${event.text}${forgotten ? `\nА идея «${forgotten.title}» ждёт уже ${forgotten.days} дн.` : ""}`,
      onclick: () => open(target),
      fallback,
      buttons: [
        { label: "Открыть", run: () => open(target) },
        ...(forgotten ? [{ label: "К забытой идее", run: () => open({ screen: "bank", id: forgotten.id }) }] : []),
        { label: `Отложить на ${SNOOZE_MINUTES} минут`, run: () => {
          const timer = setTimeout(() => {
            later.delete(timer);
            notify(event);
          }, SNOOZE_MINUTES * 60 * 1000);

          later.add(timer);
        } }
      ]
    });
    return { keep };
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
      later.forEach(clearTimeout);
      globalShortcut.unregisterAll();
      tray?.destroy();
      tray = null;
    }
  };
}

module.exports = { createDesk };
