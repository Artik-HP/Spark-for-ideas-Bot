// The place where an answer of the model appears: waiting with a cancel button, the text, the ideas that can be saved,
// or the reason why there is no answer.
import { ask, attempt, call, emit, saveIdea, toast } from "./api.mjs";
import { button, h, iconButton, replace } from "./dom.mjs";
import { renderText } from "./text.mjs";

export function runCommand(command) {
  emit("open", { screen: "chat", send: command });
}

export function ideaRows(ideas) {
  if (!ideas?.length) return null;

  return h("ul", { class: "idea-rows", "aria-label": "Идеи из ответа" }, ideas.map((idea, index) => {
    const save = button("Сохранить", () => attempt(async () => {
      if (await saveIdea(idea)) {
        save.disabled = true;
        save.textContent = "Сохранено";
      }
    }), { kind: "small" });

    return h("li", {},
      h("span", { class: "idea-name" }, `${index + 1}. ${idea.title}`),
      button("Развить", () => runCommand(`развей идею ${index + 1} «${idea.title}»`), { kind: "small ghost" }),
      save);
  }));
}

const tool = (name, label, run) => iconButton(name, label, () => attempt(run));

export function answerTools(text) {
  return h("div", { class: "answer-tools" },
    tool("copy", "Скопировать ответ", async () => {
      await call("app.copy", { text });
      toast("Ответ скопирован.");
    }),
    tool("file", "Сохранить ответ в файл", async () => {
      const { saved, name } = await call("file.text", { text });

      if (saved) toast(`Сохранено: ${name}`);
    }));
}

export function answerBody({ text, ideas, local, problem }) {
  return [
    local && problem ? h("p", { class: "notice" }, `${problem.message} Вместо ответа модели — набросок без AI.`) : null,
    h("div", { class: "prose" }, renderText(text, { onCommand: runCommand })),
    ideaRows(ideas),
    answerTools(text)
  ].filter(Boolean);
}

export function waiting() {
  const seconds = h("span", {}, "");
  const started = Date.now();
  const timer = setInterval(() => {
    if (!node.isConnected && Date.now() - started > 2000) clearInterval(timer);
    else seconds.textContent = ` ${Math.round((Date.now() - started) / 1000)} с`;
  }, 1000);
  const node = h("p", { class: "waiting" }, h("span", { class: "pulse", "aria-hidden": "true" }), h("span", {}, "Модель думает", seconds), button("Отменить", () => call("chat.cancel"), { kind: "small ghost" }));

  return Object.assign(node, { stop: () => clearInterval(timer) });
}

export function problemBody(error, retry) {
  const settings = ["NO_KEY", "HTTP_401", "HTTP_402", "HTTP_404", "AI_BUDGET_EXCEEDED"].includes(error.code);

  return h("div", { class: "notice problem" },
    h("p", {}, error.message),
    h("div", { class: "row" },
      settings ? button("Открыть настройки", () => emit("open", { screen: "settings" }), { kind: "small" }) : null,
      retry && error.code !== "NO_KEY" ? button("Повторить", retry, { kind: "small ghost" }) : null));
}

// `body` draws the result: by default a text with ideas. `run` resolves with the result, or undefined without one.
export function createAnswer({ body = answerBody } = {}) {
  const node = h("section", { class: "answer", "aria-live": "polite", hidden: true });

  async function run(name, args, { asks = true } = {}) {
    const wait = asks ? waiting() : null;

    if (wait) {
      node.hidden = false;
      replace(node, wait);
      node.scrollIntoView({ block: "nearest" });
    }

    try {
      const result = await (asks ? ask : call)(name, args);

      node.hidden = false;
      replace(node, body(result));
      return result;
    } catch (error) {
      if (error.code === "CANCELLED") {
        node.hidden = true;
        return undefined;
      }
      node.hidden = false;
      replace(node, problemBody(error, () => run(name, args, { asks })));
      return undefined;
    } finally {
      wait?.stop();
    }
  }

  return { node, run, clear: () => { node.hidden = true; } };
}
