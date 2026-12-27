import { ask, attempt, call, confirm, emit, on, refreshState, shared, toast } from "../api.mjs";
import { answerBody, problemBody, runCommand, waiting } from "../answer.mjs";
import { button, h, replace } from "../dom.mjs";
import { renderText } from "../text.mjs";

const STARTERS = ["Придумай, чем удивить друзей в субботу", "Сравни мои идеи и скажи, с какой начать", "Напомни завтра в 10 проверить идею"];

export function createChatScreen() {
  const list = h("div", { class: "messages", role: "log", "aria-label": "Разговор" });
  const input = h("textarea", { rows: 2, maxlength: shared.state.limits.text, placeholder: "Напиши сообщение", "aria-label": "Сообщение", onkeydown: (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send();
    }
  } });
  const submit = button("Отправить", () => send(), { kind: "primary asks" });
  const persona = h("select", { "aria-label": "Характер", onchange: () => attempt(async () => {
    const { text } = await call("chat.persona", { persona: persona.value });

    toast(text);
    await refreshState();
  }) }, shared.state.personas.map(({ id, label }) => h("option", { value: id }, label)));
  // Answers given on this screen keep their buttons; the talk from the disk is text only.
  let live = false;
  let running = false;

  const bubble = (role, ...children) => h("div", { class: `message ${role}` }, children);
  const toEnd = () => { list.scrollTop = list.scrollHeight; };

  function drawEmpty() {
    replace(list, h("div", { class: "empty" },
      h("p", {}, "Здесь можно спорить об идеях, просить развить или сравнить их и ставить напоминания."),
      h("div", { class: "starters" }, STARTERS.map((text) => button(text, () => {
        input.value = text;
        input.focus();
      }, { kind: "ghost" })))));
  }

  async function reload() {
    const messages = await call("chat.history");

    if (!messages.length) {
      drawEmpty();
      return;
    }

    replace(list, messages.map(({ role, text, request }) => (role === "user"
      ? bubble(request ? "user request" : "user", h("p", {}, text))
      : bubble("assistant", h("div", { class: "prose" }, renderText(text, { onCommand: runCommand }))))));
    toEnd();
  }

  async function reset() {
    const choice = await confirm({
      title: "Забыть разговор?",
      text: "Сотрутся переписка, запомненные о тебе факты и вкус искр. Банк идей, рамки и напоминания останутся.",
      actions: [{ label: "Забыть", value: "yes", kind: "danger" }]
    });

    if (choice !== "yes") return;
    await call("chat.reset");
    await reload();
    toast("Разговор забыт.");
  }

  async function send(text = input.value.trim()) {
    if (!text || running) return;
    if (shared.busy) {
      toast("Сначала дождись ответа на прошлый вопрос или отмени его.", { problem: true });
      return;
    }

    const wait = waiting();
    const place = bubble("assistant", wait);

    if (list.querySelector(".empty")) replace(list);
    list.append(bubble("user", h("p", {}, text)), place);
    input.value = "";
    running = true;
    live = true;
    toEnd();

    try {
      const result = await ask("chat.send", { text });

      if (result.open) {
        place.previousElementSibling.remove();
        place.remove();
        if (!list.childElementCount) drawEmpty();
        if (result.open === "reset") await attempt(reset);
        else emit("open", { screen: result.open, id: result.id, query: result.query });
        return;
      }

      replace(place, answerBody(result));
      if (result.persona) persona.value = result.persona;
      // The model may have saved or changed an idea by itself.
      emit("bank");
    } catch (error) {
      if (error.code === "CANCELLED") {
        place.previousElementSibling.remove();
        place.remove();
        if (!list.childElementCount) drawEmpty();
        if (!input.value) input.value = text;
      } else {
        replace(place, problemBody(error, () => {
          place.previousElementSibling?.remove();
          place.remove();
          send(text);
        }));
      }
    } finally {
      wait.stop();
      running = false;
      toEnd();
    }
  }

  on("busy", (busy) => { submit.disabled = busy; });
  on("state", (state) => { persona.value = state.persona; });
  persona.value = shared.state.persona;

  return {
    node: h("div", { class: "page chat" },
      h("header", { class: "page-head" }, h("h1", {}, "Чат"), h("span", { class: "spacer" }), persona, button("Забыть разговор", () => attempt(reset), { kind: "ghost" })),
      list,
      h("form", { class: "composer", onsubmit: (event) => event.preventDefault() }, input, submit)),
    async show({ send: message, wanted } = {}) {
      // Answers of the other screens belong to the same talk.
      if (!running && (!live || message)) await reload();
      live = false;
      if (wanted === "reset") await reset();
      else if (message) await send(message);
      else input.focus();
    }
  };
}
