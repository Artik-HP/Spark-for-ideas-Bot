// The frame around the screens: sections, the line about the model and today's cost, moving between screens.
import { attempt, call, on, refreshState, shared, toast } from "./api.mjs";
import { h, icon, replace } from "./dom.mjs";
import { createBankScreen } from "./screens/bank.mjs";
import { createChatScreen } from "./screens/chat.mjs";
import { createProfileScreen } from "./screens/profile.mjs";
import { createSettingsScreen } from "./screens/settings.mjs";
import { createSparkScreen } from "./screens/spark.mjs";

const SECTIONS = [
  { id: "spark", label: "Искра", name: "spark", create: createSparkScreen },
  { id: "chat", label: "Чат", name: "chat", create: createChatScreen },
  { id: "bank", label: "Банк идей", name: "bank", create: createBankScreen },
  { id: "profile", label: "Рамки и вкус", name: "frame", create: createProfileScreen },
  { id: "settings", label: "Настройки", name: "settings", create: createSettingsScreen }
];

const tabs = document.getElementById("tabs");
const host = document.getElementById("screens");
const status = document.getElementById("status");
const screens = new Map();

function open({ screen: wanted, ...params }) {
  // Two screens of the commands live inside another one.
  const id = { challenge: "spark", reset: "chat" }[wanted] || wanted;

  for (const [name, { node, tab }] of screens) {
    node.hidden = name !== id;
    if (name === id) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }

  attempt(() => screens.get(id).screen.show?.({ ...params, wanted }));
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
  window.spark.onEvent(({ kind, text }) => {
    if (kind === "reminder") toast(text);
  });

  await describeStatus();
  open({ screen: "spark" });
}

start().catch((error) => replace(host, h("p", { class: "notice problem" }, `Окно не открылось: ${error.message}`)));
