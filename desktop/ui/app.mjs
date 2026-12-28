// The frame around the screens: sections, the line about the model and today's cost, moving between screens.
import { attempt, call, emit, on, refreshState, shared } from "./api.mjs";
import { button, h, icon, replace } from "./dom.mjs";
import { createBankScreen } from "./screens/bank.mjs";
import { createChatScreen } from "./screens/chat.mjs";
import { createLabScreen } from "./screens/lab.mjs";
import { createProfileScreen } from "./screens/profile.mjs";
import { createRemindersScreen } from "./screens/reminders.mjs";
import { createSettingsScreen } from "./screens/settings.mjs";
import { createSparkScreen } from "./screens/spark.mjs";

const SECTIONS = [
  { id: "spark", label: "Искра", name: "spark", create: createSparkScreen },
  { id: "chat", label: "Чат", name: "chat", create: createChatScreen },
  { id: "bank", label: "Банк идей", name: "bank", create: createBankScreen },
  { id: "reminders", label: "Напоминания", name: "bell", create: createRemindersScreen },
  { id: "lab", label: "Лаборатория", name: "lab", create: createLabScreen },
  { id: "profile", label: "Рамки и вкус", name: "frame", create: createProfileScreen },
  { id: "settings", label: "Настройки", name: "settings", create: createSettingsScreen }
];

const tabs = document.getElementById("tabs");
const host = document.getElementById("screens");
const status = document.getElementById("status");
const screens = new Map();
let current = "";

function open({ screen: wanted, ...params }) {
  // Two screens of the commands live inside another one.
  const id = { challenge: "spark", reset: "chat" }[wanted] || wanted;

  if (id !== current) emit("left");
  current = id;

  for (const [name, { node, tab }] of screens) {
    node.hidden = name !== id;
    if (name === id) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }

  attempt(() => screens.get(id).screen.show?.({ ...params, wanted }));
}

const SNOOZE_MINUTES = 15;

const waitingCards = document.getElementById("reminder");

// What came while the window was in front, where Windows shows nothing: it waits here until it is answered.
// `answers` are [label, what to do]; the card goes away when that has worked.
function showCard(kind, title, text, answers) {
  const card = h("section", { class: `reminder-card ${kind}`, role: "alert" }, h("strong", {}, title), h("p", { class: "plain" }, text),
    h("div", { class: "row" }, answers.filter(Boolean).map(([label, run], index) => button(label, () => attempt(async () => {
      await run?.();
      card.remove();
    }), { kind: index ? "small ghost" : "small" }))));

  waitingCards.append(card);
}

function showReminder({ id, text, idea }) {
  // Until then the reminder is kept, and a new start of the application shows it again.
  const done = async () => {
    await call("reminders.cancel", { id });
    emit("reminders");
  };

  showCard("due", "Напоминание", text, [
    ["Готово", done],
    idea ? ["К идее", async () => {
      await done();
      open({ screen: "bank", id: idea });
    }] : null,
    [`Через ${SNOOZE_MINUTES} минут`, async () => {
      await call("reminders.snooze", { id, text, minutes: SNOOZE_MINUTES, ...(idea ? { idea } : {}) });
      emit("reminders");
    }]
  ]);
}

function showDaily({ text, code, forgotten }) {
  // Yesterday's is of no use beside today's.
  waitingCards.querySelector(".daily")?.remove();
  showCard("daily", "Искра дня", `${text}${forgotten ? `\n\nА идея «${forgotten.title}» ждёт уже ${forgotten.days} дн.` : ""}`, [
    ["Открыть", () => open({ screen: "spark", code })],
    forgotten ? ["К забытой идее", () => open({ screen: "bank", id: forgotten.id })] : null,
    ["Закрыть"]
  ]);
}

function onSystemEvent(event) {
  if (event.kind === "open") open(event.target);
  if (event.kind === "reminder") showReminder(event.reminder);
  if (event.kind === "daily") showDaily(event);
  if (event.kind === "picture") emit("picture", event.bytes);
  if (["reminder", "reminders", "changed"].includes(event.kind)) emit("reminders");
  if (event.kind === "changed") {
    emit("bank");
    // A command in the quick window may have changed the character; the new state draws the status line too.
    if (event.talk) {
      attempt(refreshState);
      emit("talk");
    } else {
      emit("answered");
    }
  }
}

async function describeStatus() {
  const { key, model } = shared.state;
  const { today } = await call("usage.get");
  const cost = today.cost ? `$${today.cost.toFixed(today.cost < 0.1 ? 4 : 2)}` : "";

  replace(status,
    h("span", { class: "status-model" }, key.set ? model.name || model.id : "Модель не подключена"),
    h("span", { class: "status-line" }, key.set ? `Сегодня: запросов ${today.requests}${cost ? `, ${cost}` : ""}` : "Добавить ключ OpenRouter"));
  status.classList.toggle("attention", !key.set);
}

async function start() {
  await refreshState();

  for (const { id, label, name, create } of SECTIONS) {
    const screen = create();
    const node = h("div", { class: "screen", id: `screen-${id}`, hidden: true }, screen.node);
    const tab = h("button", { type: "button", class: "tab", onclick: () => open({ screen: id }) }, icon(name), h("span", {}, label));

    screens.set(id, { screen, node, tab });
    tabs.append(tab);
    host.append(node);
  }

  status.addEventListener("click", () => open({ screen: "settings" }));
  document.addEventListener("keydown", (event) => {
    const section = event.ctrlKey && !event.altKey && !event.shiftKey ? SECTIONS[Number(event.key) - 1] : null;

    if (section) {
      event.preventDefault();
      open({ screen: section.id });
    }
  });
  on("open", open);
  on("state", () => attempt(describeStatus));
  on("answered", () => attempt(describeStatus));
  // A file dropped past the chat must not do anything.
  for (const name of ["dragover", "drop"]) document.addEventListener(name, (event) => event.preventDefault());

  await describeStatus();
  open({ screen: "spark" });
  window.spark.onEvent(onSystemEvent);
  await call("app.ready");
}

start().catch((error) => replace(host, h("p", { class: "notice problem" }, `Окно не открылось: ${error.message}`)));
