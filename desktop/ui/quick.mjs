// The quick window: one field for a topic, a question or a thought to keep, and a spark for when there is none.
import { attempt, call, on, saveIdea, toast } from "./api.mjs";
import { createAnswer } from "./answer.mjs";
import { button, h, replace } from "./dom.mjs";

const TITLE_CHARS = 80;
const MIN_THOUGHT = 5;

const input = h("textarea", { rows: 2, maxlength: 1000, placeholder: "Тема, вопрос или мысль", "aria-label": "Тема, вопрос или мысль", onkeydown: (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;

  event.preventDefault();
  if (event.ctrlKey) keep();
  else invent();
} });
const spark = h("p", { class: "quick-spark" });
const answer = createAnswer();
const grow = () => call("app.grow");
let card = null;

async function roll() {
  card = await call("spark.draw");
  replace(spark, h("span", { class: "quick-values" }, card.ingredients.map(({ value }) => value).join(" · ")),
    button("Другая", () => attempt(roll), { kind: "small ghost", name: "reroll" }));
}

// Without a text the ideas come from the spark on the screen.
function invent() {
  const topic = input.value.trim();

  grow();
  if (topic) answer.run("ideas.topic", { topic: topic.slice(0, 500) });
  else if (card) answer.run("spark.ideas", { code: card.code });
}

function question() {
  if (input.value.trim()) {
    grow();
    answer.run("chat.send", { text: input.value.trim() });
  } else {
    input.focus();
  }
}

// The first sentence becomes the title, the whole text the idea.
function keep() {
  const text = input.value.trim();

  if (text.length < MIN_THOUGHT) {
    toast("Напиши мысль чуть подробнее, и я положу её в банк.", { problem: true });
    return;
  }

  const [first] = text.split(/[\n.!?]/);

  attempt(async () => {
    // A lookalike in the bank is a question, and it needs room.
    await grow();
    if (await saveIdea({ title: (first.trim().length > 1 ? first.trim() : text).slice(0, TITLE_CHARS), pitch: text })) input.value = "";
  });
}

const root = document.getElementById("quick");

replace(root, input,
  h("div", { class: "row" },
    button("Придумать идеи", invent, { kind: "primary asks", title: "Enter" }),
    button("Спросить", question, { kind: "asks" }),
    button("Записать в банк", keep, { title: "Ctrl+Enter" }),
    h("span", { class: "spacer" }),
    button("Всё приложение", () => call("app.show", { screen: "chat" }), { kind: "ghost" })),
  spark, answer.node);

on("busy", (busy) => root.querySelectorAll(".asks").forEach((entry) => { entry.disabled = busy; }));
// A link in an answer leads to the main window.
on("open", ({ screen, id, send }) => attempt(() => call("app.show", { screen: ["bank", "settings", "chat"].includes(screen) ? screen : "spark", id, send })));
window.spark.onEvent(({ kind }) => {
  if (kind === "shown") input.focus();
});
attempt(roll);
input.focus();
