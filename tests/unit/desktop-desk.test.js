// Notifications of the application with a stand-in for Electron: nothing appears on this computer.
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");
const Module = require("module");

const shown = [];
let supported = true;

class Notification extends EventEmitter {
  constructor(options) {
    super();
    Object.assign(this, options);
  }

  static isSupported() {
    return supported;
  }

  show() {
    shown.push(this);
  }

  press(label) {
    this.emit("action", { actionIndex: this.actions.findIndex(({ text }) => text === label) });
  }
}

const load = Module._load;
Module._load = (name, ...rest) => (name === "electron" ? { app: {}, Notification, globalShortcut: { unregisterAll() {} } } : load(name, ...rest));
const { createDesk } = require("../../desktop/main/desk");
Module._load = load;

const REMINDER = { kind: "reminder", text: "Напоминание: полить", reminder: { id: "a1b2c3d4", text: "полить", idea: null } };
const DAILY = { kind: "daily", text: "кофе · дождь", code: "S3-x", forgotten: { id: "ffffffff", title: "Чай", days: 20 } };
const LATER = "Отложить на 15 минут";

function createWorld({ installed = true, active = false, postpone } = {}) {
  const log = { opened: [], window: [], postponed: [], kept: [] };

  shown.length = 0;
  supported = true;
  return {
    log,
    desk: createDesk({
      installed, isWindowActive: () => active, warn: () => {}, open: (target) => log.opened.push(target), showInWindow: (event) => log.window.push(event),
      keepReminder: ({ id }) => log.kept.push(id),
      postpone: postpone || ((args) => log.postponed.push(args))
    })
  };
}

const kinds = ({ window }) => window.map(({ kind }) => kind);

test("напоминание уведомлением Windows: открыть, отложить; список в окне узнаёт об этом", () => {
  const { desk, log } = createWorld();

  assert.deepEqual(desk.notify(REMINDER), { keep: false }, "Windows покажет его сама");
  assert.deepEqual(shown[0].actions.map(({ text }) => text), ["Открыть", LATER]);
  assert.deepEqual(kinds(log), ["reminders"]);
  shown[0].press(LATER);
  assert.deepEqual(log.postponed, [{ id: "a1b2c3d4", text: "полить", minutes: 15, idea: undefined }]);
  assert.deepEqual(kinds(log), ["reminders", "reminders"]);

  desk.notify({ ...REMINDER, reminder: { ...REMINDER.reminder, idea: "ffffffff" } });
  shown[1].press("Открыть");
  assert.deepEqual(log.opened, [{ screen: "bank", id: "ffffffff" }]);
});

test("напоминание не теряется: отказ отложить и сбой Windows показывают его в окне", () => {
  const refusing = createWorld({ postpone: () => { throw new Error("too many"); } });

  refusing.desk.notify(REMINDER);
  shown[0].press(LATER);
  assert.deepEqual([refusing.log.opened, kinds(refusing.log)], [[{}], ["reminders", "reminder"]]);
  assert.deepEqual(refusing.log.kept, ["a1b2c3d4"], "из файла оно уже ушло и возвращается туда");

  const failing = createWorld();
  failing.desk.notify(REMINDER);
  shown[0].emit("failed");
  assert.deepEqual(kinds(failing.log), ["reminders", "reminder"]);
  assert.deepEqual(failing.log.kept, ["a1b2c3d4"]);

  const daily = createWorld();
  daily.desk.notify(DAILY);
  shown[0].emit("failed");
  assert.deepEqual([kinds(daily.log), daily.log.kept], [["daily"], []]);

  const old = createWorld();
  supported = false;
  assert.deepEqual(old.desk.notify(REMINDER), { keep: true }, "увидят ли его, неизвестно: до ответа оно остаётся в файле");
  assert.deepEqual(old.log.kept, [], "ответа достаточно");
});

test("окно впереди или программа не установлена: карточка ждёт в окне, уведомлений Windows нет", () => {
  for (const options of [{ active: true }, { installed: false }]) {
    for (const event of [REMINDER, DAILY]) {
      const { desk, log } = createWorld(options);

      assert.deepEqual(desk.notify(event), { keep: true });
      assert.equal(log.window[0], event);
      assert.equal(shown.length, 0);
      desk.stop();
    }
  }
});

test("искра дня: открыть, перейти к забытой идее, отложить", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { desk, log } = createWorld();

  desk.notify(DAILY);
  assert.deepEqual(shown[0].actions.map(({ text }) => text), ["Открыть", "К забытой идее", LATER]);
  shown[0].press("К забытой идее");
  shown[0].press(LATER);
  assert.equal(shown.length, 1);
  t.mock.timers.tick(15 * 60 * 1000);
  assert.equal(shown.length, 2, "пришла снова");
  shown[1].press("Открыть");
  assert.deepEqual(log.opened, [{ screen: "bank", id: "ffffffff" }, { screen: "spark", code: "S3-x" }]);

  shown[1].press(LATER);
  desk.stop();
  t.mock.timers.tick(15 * 60 * 1000);
  assert.equal(shown.length, 2, "закрытая программа ничего не показывает");
});
