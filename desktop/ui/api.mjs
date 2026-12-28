// Calls to the main process and what all screens share: the state of the application, the one running answer, toasts and
// the dialog.
import { button, h, replace } from "./dom.mjs";

export class CallError extends Error {
  constructor({ code, message }) {
    super(message);
    this.code = code;
  }
}

export async function call(name, args = {}) {
  const result = await window.spark.call(name, args);

  if (!result.ok) throw new CallError(result.error);
  return result.value;
}

const bus = new EventTarget();

export const on = (name, listener) => bus.addEventListener(name, (event) => listener(event.detail));
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

export const shared = { state: null, busy: false };

export async function refreshState() {
  shared.state = await call("app.state");
  emit("state", shared.state);
}

export const BUSY = "Сначала дождись ответа на прошлый вопрос или отмени его.";

// The model answers one question at a time. While it does, everything that asks it is switched off.
export async function ask(name, args) {
  if (shared.busy) throw new CallError({ code: "BUSY", message: BUSY });

  shared.busy = true;
  emit("busy", true);
  try {
    return await call(name, args);
  } finally {
    shared.busy = false;
    emit("busy", false);
    emit("answered");
  }
}

// The buttons that ask the model, also those drawn while it answers.
export const lockAsks = (node) => node.querySelectorAll(".asks").forEach((entry) => { entry.disabled = shared.busy; });

// Toasts live in the empty part of the sidebar, where they cover neither a button nor the text being typed.
const MAX_TOASTS = 2;

export function toast(message, { problem = false } = {}) {
  const host = document.getElementById("toasts");
  const node = h("p", { class: `toast${problem ? " problem" : ""}` }, message);

  host.append(node);
  while (host.childElementCount > MAX_TOASTS) host.firstElementChild.remove();
  setTimeout(() => node.remove(), problem ? 7000 : 3500);
}

// Runs a short action; a failure becomes a toast.
export async function attempt(work) {
  try {
    return await work();
  } catch (error) {
    toast(error.message, { problem: true });
    return undefined;
  }
}

// Resolves with the value of the pressed button, or null for Esc.
export function confirm({ title, text, actions }) {
  const dialog = document.getElementById("dialog");

  return new Promise((resolve) => {
    let answer = null;
    const close = (value) => {
      answer = value;
      dialog.close();
    };

    replace(dialog,
      h("h2", { id: "dialog-title" }, title),
      text ? h("p", {}, text) : null,
      h("div", { class: "row end" }, button("Отмена", () => close(null), { kind: "ghost" }), actions.map(({ label, value, kind }) => button(label, () => close(value), { kind: kind || "primary" }))));
    dialog.addEventListener("close", () => resolve(answer), { once: true });
    dialog.showModal();
  });
}

export function savedNote(result) {
  toast(result.updated ? `Обновил в банке: «${result.title}»` : `В банке: «${result.title}»`);
  emit("bank");
}

// Saves an idea; a lookalike is a question first.
export async function saveIdea(idea) {
  const { title, pitch, first_step: step, tags, shown = false } = idea;
  const args = { title, pitch, first_step: step, tags, shown };
  const result = await call("bank.save", args);

  if (!result.similar) {
    savedNote(result);
    return true;
  }

  const { id, title: known, exact } = result.similar;
  const choice = await confirm({
    title: exact ? "Такая идея уже есть" : "Похоже на твою идею",
    text: exact ? `«${known}» уже в банке. Обновить её этим текстом? Прежняя версия останется в истории.` : `В банке есть «${known}». Можно открыть её или сохранить новую отдельно.`,
    actions: [{ label: "Открыть её", value: "open", kind: "ghost" }, { label: exact ? "Обновить" : "Сохранить отдельно", value: "force" }]
  });

  if (choice === "open") emit("open", { screen: "bank", id });
  if (choice !== "force") return false;

  savedNote(await call("bank.save", { ...args, force: true }));
  return true;
}
