// The quick window: one field for a topic, a question or a thought to keep, and a spark for when there is none.
import { attempt, call, lockAsks, on, refreshState, saveIdea, shared, toast } from "./api.mjs";
import { createAnswer } from "./answer.mjs";
import { button, h, iconButton, replace } from "./dom.mjs";
import { createMic, insertText } from "./mic.mjs";

const TITLE_CHARS = 80;
const MIN_THOUGHT = 5;
const MAX_TOPIC = 500;
// From this length on a text is something to work on rather than a topic.
const LONG = 200;
// These commands open a screen of the main window, so its chat takes them.
const SCREEN_COMMAND = /^\/(?:(?:spark|modes|techniques|ideas|frame|taste|lab|status|reset)(?:\s|$)|(?:challenge|idea|brainstorm)\s*$)/i;
const MAX_COMMAND = 300;

// The dictation asks whether there is a key.
await refreshState();

const input = h("textarea", { rows: 2, maxlength: shared.state.limits.text, placeholder: "Тема, вопрос или мысль", "aria-label": "Тема, вопрос или мысль", oninput: () => drawSpark(), onkeydown: (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;

  event.preventDefault();
  if (event.ctrlKey) keep();
  else invent();
} });
const spark = h("div", { class: "quick-spark" });
const answer = createAnswer();
const grow = () => call("app.grow");
let card = null;
// Whether the text came from the clipboard: then the line of the spark gives way to what can be done with it.
let pasted = false;

function drawSpark() {
  if (!input.value.trim()) pasted = false;
  if (pasted || input.value.length > LONG) {
    replace(spark, h("span", {}, "С этим текстом:"), shared.state.textWorks.map(({ id, label }) => button(label, () => work(id), { kind: "small asks", disabled: shared.busy })));
    return;
  }
  if (!card) return;

  replace(spark, h("span", { class: "quick-values" }, card.ingredients.map(({ value }) => value).join(" · ")),
    button("Другая", () => attempt(roll), { kind: "small ghost", name: "reroll" }));
}

async function roll() {
  card = await call("spark.draw");
  drawSpark();
}

function work(kind) {
  if (!input.value.trim()) return;
  grow();
  answer.run("text.work", { kind, text: input.value });
}

const paste = () => attempt(async () => {
  const { text, cut } = await call("app.paste");

  if (!text) {
    toast("В буфере обмена нет текста: сначала скопируй его, Ctrl+C.", { problem: true });
    return;
  }

  input.value = text;
  pasted = true;
  drawSpark();
  input.focus();
  if (cut) toast("Текст длинный: взял только начало.");
});
const mic = createMic((text) => {
  insertText(input, text);
  drawSpark();
});

// Without a text the ideas come from the spark on the screen.
function invent() {
  const topic = input.value.trim();

  // A command is not a topic: Enter runs it, as in the chat.
  if (/^\/[a-z_]+(?:\s|$)/i.test(topic)) {
    question();
    return;
  }

  grow();
  // A long text is not a topic but something to start from; it goes whole.
  if (topic.length > MAX_TOPIC) answer.run("chat.send", { text: `Придумай идеи по этому тексту:\n${topic}`.slice(0, input.maxLength) });
  else if (topic) answer.run("ideas.topic", { topic });
  else if (card) answer.run("spark.ideas", { code: card.code });
}

function question() {
  const text = input.value.trim();

  if (!text) {
    input.focus();
  } else if (SCREEN_COMMAND.test(text)) {
    attempt(async () => {
      await call("app.show", { screen: "chat", send: text.slice(0, MAX_COMMAND) });
      input.value = "";
      drawSpark();
    });
  } else {
    grow();
    answer.run("chat.send", { text });
  }
}

// The first sentence becomes the title, the whole text the idea.
function keep() {
  const text = input.value.trim();
  const { pitchChars } = shared.state.limits.ideas;

  if (text.length < MIN_THOUGHT) {
    toast("Напиши мысль чуть подробнее, и я положу её в банк.", { problem: true });
    return;
  }

  if (text.length > pitchChars) {
    toast(`Для банка это длинно: до ${pitchChars} знаков. Сократи текст или спроси модель.`, { problem: true });
    return;
  }

  const [first] = text.split(/[\n.!?]/);

  attempt(async () => {
    // A lookalike in the bank is a question, and it needs room.
    await grow();
    if (await saveIdea({ title: (first.trim().length > 1 ? first.trim() : text).slice(0, TITLE_CHARS), pitch: text })) input.value = "";
    drawSpark();
  });
}

const root = document.getElementById("quick");

replace(root, input,
  h("div", { class: "row" },
    button("Придумать идеи", invent, { kind: "primary asks", title: "Enter" }),
    button("Спросить", question, { kind: "asks" }),
    button("Записать в банк", keep, { title: "Ctrl+Enter" }),
    h("span", { class: "spacer" }),
    mic.node, iconButton("paste", "Вставить скопированный текст", paste), iconButton("window", "Открыть всё приложение", () => call("app.show", { screen: "chat" }))),
  spark, answer.node);

on("busy", () => lockAsks(root));
// A link in an answer leads to the main window.
on("open", ({ screen, id, send }) => attempt(() => call("app.show", { screen: ["bank", "settings", "chat"].includes(screen) ? screen : "spark", id, send })));
window.spark.onEvent(({ kind }) => {
  if (kind !== "shown") return;
  input.focus();
  // The key may have been added since the window was made.
  attempt(refreshState);
});
attempt(roll);
input.focus();
