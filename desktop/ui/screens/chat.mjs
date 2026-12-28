import { ask, attempt, BUSY, call, confirm, emit, on, refreshState, shared, toast } from "../api.mjs";
import { answerBody, answerTools, problemBody, runCommand, waiting } from "../answer.mjs";
import { button, h, iconButton, replace } from "../dom.mjs";
import { createMic, insertText } from "../mic.mjs";
import { readPicture } from "../picture.mjs";
import { decodeText, renderText } from "../text.mjs";

const TEXT_FILE = /\.(?:txt|md|markdown|csv|tsv|json|log|js|ts|py|html|css|xml|ya?ml|ini|srt)$/i;
const STARTERS = ["Придумай, чем удивить друзей в субботу", "Сравни мои идеи и скажи, с какой начать", "Напомни завтра в 10 проверить идею"];

export function createChatScreen() {
  const list = h("div", { class: "messages", role: "log", "aria-label": "Разговор" });
  const input = h("textarea", { rows: 2, maxlength: shared.state.limits.text, placeholder: "Напиши сообщение, вставь или перетащи картинку или текстовый файл", "aria-label": "Сообщение", onpaste: (event) => {
    const { clipboardData } = event;
    const [file] = clipboardData.files;

    // Word and Excel put both a text and its picture there: the text is meant.
    if (!file || clipboardData.getData("text/plain")) return;
    event.preventDefault();
    attempt(() => takeFile(file));
  }, onkeydown: (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send();
    }
  } });
  const attached = h("div", { class: "attached", hidden: true });
  const chooser = h("input", { type: "file", hidden: true, accept: "image/*,text/*,.md,.csv,.json,.log,.yml,.yaml,.ini,.srt", onchange: () => {
    const [file] = chooser.files;

    if (file) attempt(() => takeFile(file)).finally(() => { chooser.value = ""; });
  } });
  const mic = createMic((text) => insertText(input, text));
  // The one picture that goes with the next message: { canvas, data }.
  let picture = null;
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

  // A question without an answer or with a sketch is only here: the talk on the disk does not know it.
  const unanswered = () => [...list.querySelectorAll(".message.assistant")].filter((entry) => entry.matches(".unsaved") || entry.querySelector(".notice.problem"))
    .flatMap((entry) => [entry.previousElementSibling, entry]);

  async function reload({ forget = false } = {}) {
    const messages = await call("chat.history");

    // A question went out meanwhile: its answer must find its place in the list.
    if (running) return;

    const kept = forget ? [] : unanswered();

    if (!messages.length && !kept.length) {
      drawEmpty();
      return;
    }

    replace(list, messages.map(({ role, text, request }) => (role === "user"
      ? bubble(request ? "user request" : "user", h("p", {}, text))
      : bubble("assistant", h("div", { class: "prose" }, renderText(text, { onCommand: runCommand })), answerTools(text)))), kept);
    toEnd();
  }

  function attach(next) {
    picture = next;
    attached.hidden = !next;
    if (next) {
      replace(attached, next.canvas, h("span", { class: "hint" }, "Картинка уйдёт модели вместе с сообщением."), button("Убрать", () => attach(null), { kind: "small ghost" }));
      input.focus();
    }
  }

  // The text of a dropped file goes into the field: the person sees what will be sent and adds a question.
  async function takeFile(file) {
    if (file.type.startsWith("image/")) {
      attach(await readPicture(file));
      return;
    }

    if (!TEXT_FILE.test(file.name) && !file.type.startsWith("text/")) {
      toast("Понимаю картинки и текстовые файлы.", { problem: true });
      return;
    }

    const room = input.maxLength - input.value.length - file.name.length - 40;
    const content = decodeText(new Uint8Array(await file.slice(0, input.maxLength * 4).arrayBuffer())).trim();

    if (!content || room < 100) {
      toast(content ? "Файл не поместится: сначала отправь написанное." : "В этом файле нет текста.", { problem: true });
      return;
    }

    const cut = content.length > room;

    input.value = `${input.value}${input.value ? "\n\n" : ""}Файл «${file.name}»${cut ? " (начало)" : ""}:\n${content.slice(0, room)}\n\n`;
    input.focus();
    input.scrollTop = input.scrollHeight;
    if (cut) toast("Файл длинный: взял только начало.");
  }

  async function reset() {
    const choice = await confirm({
      title: "Забыть разговор?",
      text: "Сотрутся переписка, запомненные о тебе факты и вкус искр. Банк идей, рамки и напоминания останутся.",
      actions: [{ label: "Забыть", value: "yes", kind: "danger" }]
    });

    if (choice !== "yes") return;
    await call("chat.reset");
    await reload({ forget: true });
    toast("Разговор забыт.");
  }

  // Without arguments it sends what is in the field; a command or a repeated question leaves the draft alone.
  async function send(...given) {
    const own = !given.length;
    const [text, image] = own ? [input.value.trim(), picture] : given;

    if (!text && !image) return;
    if (shared.busy || running) {
      toast(BUSY, { problem: true });
      return;
    }

    const wait = waiting();
    const place = bubble("assistant", wait);

    if (list.querySelector(".empty")) replace(list);
    list.append(bubble("user", image?.canvas, text ? h("p", {}, text) : null), place);
    if (own) {
      input.value = "";
      attach(null);
    }
    running = true;
    live = true;
    toEnd();

    let resetAsked = false;

    try {
      const result = image ? await ask("chat.picture", { image: image.data, ...(text ? { text } : {}) }) : await ask("chat.send", { text });

      if (result.open) {
        place.previousElementSibling.remove();
        place.remove();
        if (!list.childElementCount) drawEmpty();
        if (result.open === "reset") resetAsked = true;
        else emit("open", { screen: result.open, id: result.id, query: result.query, code: result.code });
        return;
      }

      replace(place, answerBody(result));
      place.classList.toggle("unsaved", Boolean(result.local));
      if (result.persona) persona.value = result.persona;
      // The model may have saved or changed an idea by itself.
      emit("bank");
    } catch (error) {
      if (error.code === "CANCELLED") {
        place.previousElementSibling.remove();
        place.remove();
        if (!list.childElementCount) drawEmpty();
        if (!input.value) input.value = text;
        if (!picture) attach(image);
      } else {
        replace(place, problemBody(error, () => {
          place.previousElementSibling?.remove();
          place.remove();
          send(text, image);
        }));
      }
    } finally {
      wait.stop();
      running = false;
      toEnd();
      // Only now: a talk with a question on its way is not redrawn.
      if (resetAsked) await attempt(reset);
    }
  }

  on("busy", (busy) => { submit.disabled = busy; });
  on("talk", () => {
    if (!running) attempt(reload);
  });
  on("state", (state) => { persona.value = state.persona; });
  on("picture", (bytes) => attempt(async () => attach(await readPicture(new Blob([bytes])))));
  persona.value = shared.state.persona;

  return {
    node: h("div", { class: "page chat", ondrop: (event) => {
      const [file] = event.dataTransfer.files;

      if (file) attempt(() => takeFile(file));
    } },
      h("header", { class: "page-head" }, h("h1", {}, "Чат"), h("span", { class: "spacer" }), persona, button("Забыть разговор", () => attempt(reset), { kind: "ghost" })),
      list,
      h("form", { class: "composer", onsubmit: (event) => event.preventDefault() }, attached, input, chooser,
        h("div", { class: "row" }, iconButton("attach", "Приложить картинку или текстовый файл", () => chooser.click()), iconButton("shot", "Снимок области экрана", () => attempt(() => call("shot.start"))), mic.node, h("span", { class: "spacer" }), submit))),
    async show({ send: message, wanted } = {}) {
      // Answers of the other screens belong to the same talk.
      if (!running && (!live || message)) await reload();
      live = false;
      if (wanted === "reset") await reset();
      // A command of another screen has nothing to do with the attached picture.
      else if (message) await send(message, null);
      else input.focus();
    }
  };
}
