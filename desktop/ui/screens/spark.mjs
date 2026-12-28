import { attempt, call, lockAsks, on, shared, toast } from "../api.mjs";
import { createAnswer } from "../answer.mjs";
import { button, choices, field, h, icon, replace } from "../dom.mjs";

// The card with the ingredients. Rerolls and answers work on the spark of the card, whichever came after it.
function createCard({ onReroll, onRate }) {
  const node = h("article", { class: "card", "aria-live": "polite" });

  function draw(card, { rated } = {}) {
    if (!card) return;

    const vote = (rate, name, label) => h("button", {
      type: "button", class: "icon-button", title: label, "aria-label": label, "aria-pressed": String(rated === rate), disabled: Boolean(rated), onclick: () => onRate(rate)
    }, icon(name));

    replace(node,
      h("dl", { class: "slots" }, card.ingredients.map(({ name, label, value, reroll }) => h("div", { class: "slot" },
        h("dt", {}, label), h("dd", {}, value),
        reroll && onReroll ? h("button", { type: "button", class: "icon-button", title: `Поменять только это: ${label.toLowerCase()}`, "aria-label": `Поменять: ${label}`, onclick: () => onReroll(name) }, icon("reroll")) : null))),
      h("p", { class: "technique" }, h("strong", {}, `Приём «${card.technique.name}». `), card.technique.how),
      h("footer", { class: "card-foot" },
        h("span", { class: "code" }, card.code),
        h("button", { type: "button", class: "icon-button", title: "Скопировать код искры", "aria-label": "Скопировать код искры", onclick: () => attempt(async () => {
          await call("app.copy", { text: card.code });
          toast("Код скопирован: он откроет эту искру и здесь, и в боте.");
        }) }, icon("copy")),
        h("span", { class: "spacer" }),
        card.canAddAudience && onReroll ? button("Добавить, для кого", () => onReroll("audience"), { kind: "small ghost" }) : null,
        onRate ? [vote("like", "up", "Больше такого"), vote("dislike", "down", "Меньше такого")] : null));
  }

  return { node, draw };
}

function askForm({ label, placeholder, submit, extra, onsubmit }) {
  const input = h("input", { type: "text", maxlength: 500, placeholder, required: true });
  const send = h("button", { type: "submit", class: "button primary asks" }, submit);

  return h("form", { class: "ask-form", onsubmit: (event) => {
    event.preventDefault();
    if (input.value.trim()) onsubmit(input.value.trim());
  } }, extra, field(label, input), send);
}

export function createSparkScreen() {
  const { modes, chaosLevels, platforms } = shared.state;
  const answer = createAnswer();
  const wish = { mode: "normal", chaos: 1, shape: "" };
  let card = null;
  let cardMode = "normal";
  let platform = platforms[0].id;

  const about = h("p", { class: "hint" });
  const topic = h("input", { type: "text", maxlength: 500, placeholder: "Например: кофейня во дворе" });
  const view = createCard({
    onReroll: (name) => attempt(async () => show(await call("spark.draw", { from: card.code, reroll: name, mode: cardMode, chaos: wish.chaos }))),
    onRate: (rate) => attempt(async () => {
      await call("spark.rate", { code: card.code, rate });
      view.draw(card, { rated: rate });
      toast(rate === "like" ? "Учту: похожего будет больше." : "Учту: похожего будет меньше.");
    })
  });

  function show(next) {
    card = next;
    cardMode = next.mode;
    view.draw(card);
    answer.clear();
  }

  const roll = () => attempt(async () => show(await call("spark.draw", { mode: wish.mode, chaos: wish.chaos, ...(wish.shape ? { shape: wish.shape } : {}) })));
  const args = () => ({ code: card.code, mode: cardMode, topic: topic.value.trim() });

  const chaos = choices("Смелость сочетаний", chaosLevels.map(({ level, label, hint }) => ({ value: level, label, hint })), (value) => {
    wish.chaos = value;
    roll();
  }, { value: wish.chaos });
  const describeMode = () => { about.textContent = modes.find(({ id }) => id === wish.mode).description; };
  const mode = choices("Режим искры", modes.map(({ id, label, emoji }) => ({ value: id, label: `${emoji} ${label.replace(/-?искра$/i, "").trim() || "Обычная"}` })), (value) => {
    wish.mode = value;
    wish.chaos = modes.find(({ id }) => id === value).chaos;
    chaos.set(wish.chaos);
    describeMode();
    roll();
  }, { value: wish.mode });
  const shape = choices("Сколько условий", [{ value: "", label: "любое" }, { value: "minimal", label: "проще" }, { value: "maximal", label: "конкретнее" }], (value) => {
    wish.shape = value;
    roll();
  }, { value: "" });

  describeMode();

  const codeInput = h("input", { type: "text", maxlength: 80, placeholder: "Код из бота или от друга", "aria-label": "Код искры" });
  const random = h("div", { class: "pane" },
    h("div", { class: "controls" }, field("Режим", mode, about), h("div", { class: "pair" }, field("Смелость", chaos), field("Условий", shape))),
    view.node,
    field("Тема, если есть", topic),
    h("div", { class: "row" },
      button("Придумать идеи", () => answer.run("spark.ideas", args()), { kind: "primary asks" }),
      button("Одну, но глубоко", () => answer.run("spark.ideas", { ...args(), deep: true }), { kind: "asks" }),
      button("Набросок без модели", () => answer.run("spark.sketch", args(), { asks: false })),
      h("span", { class: "spacer" }),
      button("Другая искра", roll, { kind: "ghost", name: "reroll" })),
    h("form", { class: "inline-form", onsubmit: (event) => {
      event.preventDefault();
      if (codeInput.value.trim()) {
        attempt(async () => {
          show(await call("spark.open", { code: codeInput.value.trim() }));
          codeInput.value = "";
        });
      }
    } }, codeInput, h("button", { type: "submit", class: "button ghost" }, "Открыть по коду")));

  const byTopic = h("div", { class: "pane" },
    h("p", { class: "hint" }, "Идеи возникают в рамках темы. Мозговой штурм берёт два приёма и даёт больше вариантов."),
    askForm({ label: "Тема", placeholder: "Например: как собрать соседей во дворе", submit: "Придумать идеи", onsubmit: (value) => answer.run("ideas.topic", { topic: value, kind: topicKind }), extra: choices("Как придумывать", [{ value: "idea", label: "Несколько идей" }, { value: "brainstorm", label: "Мозговой штурм" }], (value) => { topicKind = value; }, { value: "idea" }) }));
  let topicKind = "idea";

  const byWord = h("div", { class: "pane" },
    h("p", { class: "hint" }, "Одно слово превращается в идею программы для выбранной платформы."),
    askForm({ label: "Слово или короткая фраза", placeholder: "Например: кофе", submit: "Придумать программу", onsubmit: (value) => answer.run("ideas.word", { word: value.slice(0, 100), platform }), extra: choices("Платформа", platforms.map(({ id, label }) => ({ value: id, label })), (value) => { platform = value; }, { value: platform }) }));

  const today = createCard({});
  const task = h("p", { class: "task" });
  // The challenge on the screen: its code and the moment it belongs to.
  let shownCode = "";
  let drawnAt = 0;
  const challenge = h("div", { class: "pane" },
    h("p", { class: "hint" }, "Одна искра на весь день."),
    today.node, task,
    askForm({ label: "Твоя идея", placeholder: "Опиши её парой предложений", submit: "Оценить", onsubmit: (value) => answer.run("challenge.answer", { text: value, at: drawnAt }) }));

  const panes = { random, topic: byTopic, word: byWord, challenge };
  const ways = choices("Откуда взять идею", [{ value: "random", label: "Случайная искра" }, { value: "topic", label: "По теме" }, { value: "word", label: "По слову" }, { value: "challenge", label: "Челлендж дня" }], open, { value: "random" });

  const loadChallenge = () => attempt(async () => {
    const drawn = await call("challenge.today");

    // The same day: the answer below is still about this card.
    if (drawn.card.code === shownCode) return;

    answer.clear();
    shownCode = drawn.card.code;
    drawnAt = drawn.at;
    today.draw(drawn.card);
    task.textContent = `Задание: ${drawn.task}.`;
  });

  function open(name) {
    for (const [id, pane] of Object.entries(panes)) pane.hidden = id !== name;
    answer.clear();
    if (name === "challenge") loadChallenge();
  }

  open("random");
  const node = h("div", { class: "page" }, h("header", { class: "page-head" }, h("h1", {}, "Искра"), ways), random, byTopic, byWord, challenge, answer.node);

  on("busy", () => lockAsks(node));

  return {
    node,
    async show({ wanted, code } = {}) {
      if (code) {
        ways.set("random");
        open("random");
        show(await call("spark.open", { code }));
      }
      if (wanted === "challenge") {
        ways.set("challenge");
        open("challenge");
      } else if (!challenge.hidden) {
        await loadChallenge();
      }
      if (!card) await roll();
    }
  };
}
