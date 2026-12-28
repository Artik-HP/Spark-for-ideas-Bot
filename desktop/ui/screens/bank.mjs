import { attempt, call, confirm, emit, lockAsks, on, saveIdea, shared, toast } from "../api.mjs";
import { createAnswer } from "../answer.mjs";
import { button, choices, field, h, replace } from "../dom.mjs";

const STATUS = { new: "новая", exploring: "в работе", done: "готово", parked: "отложена" };
const FILTERS = [["", "все"], ["new", "новые"], ["exploring", "в работе"], ["done", "готово"], ["parked", "отложены"]];
const PARTS = [["plan", "План"], ["spec", "ТЗ"], ["mvp", "MVP"], ["project", "Всё сразу"]];

export function createBankScreen() {
  const { limits } = shared.state;
  const splitTags = (text) => text.split(/[,\n]+/).map((tag) => tag.trim().replace(/^#+/, "").slice(0, limits.ideas.tagChars).trim()).filter(Boolean).slice(0, limits.ideas.tags);
  const answer = createAnswer();
  const rows = h("ul", { class: "bank-list" });
  const summary = h("p", { class: "hint" });
  const detail = h("section", { class: "bank-detail", "aria-live": "polite" });
  const search = h("input", { type: "search", maxlength: 200, placeholder: "Поиск по идеям", "aria-label": "Поиск по идеям", oninput: () => {
    clearTimeout(timer);
    timer = setTimeout(() => attempt(load), 180);
  } });
  let timer = null;
  let status = "";
  let ideas = [];
  let selected = null;
  // The form is open: nothing that happens elsewhere may take away what is being typed.
  let editing = false;

  const filter = choices("Статус", FILTERS.map(([value, label]) => ({ value, label })), (value) => {
    status = value;
    attempt(load);
  }, { value: "" });

  function drawList({ total, matched, guessed = [] }) {
    replace(rows, ideas.map((idea) => h("li", {}, h("button", {
      type: "button", class: "bank-row", "aria-current": idea.id === selected ? "true" : null, onclick: () => attempt(() => openIdea(idea.id))
    }, h("strong", {}, idea.title), h("span", { class: "bank-pitch" }, idea.pitch), h("span", { class: `badge ${idea.status}` }, STATUS[idea.status])))));

    if (guessed.length) summary.textContent = `Точно не нашлось: ${guessed.map((word) => `«${word}»`).join(", ")}. Показываю похожее.`;
    else if (!total) summary.textContent = status ? "С таким статусом идей нет." : "";
    else summary.textContent = matched < total ? `Нашлось ${matched} из ${total}` : `Идей: ${total}`;
  }

  async function load() {
    const result = await call("bank.list", { query: search.value.trim(), status });

    ideas = result.ideas;
    drawList({ ...result, total: status ? result.counts[status] : result.total });
    if (selected && !ideas.some(({ id }) => id === selected) && !search.value && !status) selected = null;
    if (!selected && !editing) drawNothing(result.total);
  }

  // The list together with the open card: the chat, the quick window or an answer may have changed both.
  async function refresh() {
    await load();
    if (selected && !editing && ideas.some(({ id }) => id === selected)) await openIdea(selected, { keepAnswer: true });
  }

  function drawNothing(total) {
    editing = false;
    answer.clear();
    replace(detail, h("div", { class: "empty" }, h("p", {}, total ? "Выбери идею слева." : "Банк пуст. Понравившуюся идею из ответа можно сохранить одной кнопкой, а свою — записать сразу."), button("Записать свою идею", () => drawForm(null), { kind: total ? "ghost" : "primary" })));
  }

  // One form for a new idea and for changes of a saved one.
  function drawForm(idea) {
    const title = h("input", { type: "text", required: true, minlength: 2, maxlength: limits.ideas.titleChars, value: idea?.title || "" });
    const pitch = h("textarea", { rows: 5, required: true, minlength: 5, maxlength: limits.ideas.pitchChars, value: idea?.pitch || "" });
    const step = h("input", { type: "text", maxlength: limits.ideas.nextChars, value: idea?.next_step || "" });
    const tags = h("input", { type: "text", maxlength: 140, value: (idea?.tags || []).join(", ") });

    editing = true;
    answer.clear();
    replace(detail, h("form", { class: "stack", onsubmit: (event) => {
      event.preventDefault();
      attempt(async () => {
        if (idea) {
          await call("bank.update", { id: idea.id, title: title.value, pitch: pitch.value, next_step: step.value, tags: splitTags(tags.value) });
          toast("Сохранил. Прежний текст остался в истории.");
          editing = false;
          await load();
          await openIdea(idea.id);
        } else if (await saveIdea({ title: title.value, pitch: pitch.value, first_step: step.value, tags: splitTags(tags.value) })) {
          editing = false;
          selected = null;
          await load();
        }
      });
    } },
    h("h2", {}, idea ? "Изменить идею" : "Новая идея"),
    field("Название", title), field("Суть", pitch), field("Ближайший шаг", step), field("Теги через запятую", tags),
    h("div", { class: "row" }, h("button", { type: "submit", class: "button primary" }, "Сохранить"), button("Отмена", () => (idea ? attempt(() => openIdea(idea.id)) : drawNothing(ideas.length)), { kind: "ghost" }))));
    title.focus();
  }

  async function openIdea(id, { keepAnswer = false } = {}) {
    const { idea, versions, reminder } = await call("bank.get", { id });

    // A refresh that started before the form was opened comes too late.
    if (keepAnswer && editing) return;
    selected = idea.id;
    editing = false;
    if (!keepAnswer) answer.clear();

    const others = (await call("bank.list", {})).ideas.filter((entry) => entry.id !== idea.id);
    const second = h("select", { "aria-label": "Вторая идея" }, others.map((entry) => h("option", { value: entry.id }, entry.title)));
    // The model may save an idea itself, so the bank is read again after its answer.
    const work = async (args) => {
      await answer.run("bank.work", { id: idea.id, ...args });
      await attempt(refresh);
    };

    replace(detail,
      h("header", { class: "detail-head" }, h("h2", {}, idea.title), h("span", { class: "code" }, idea.id)),
      h("p", { class: "pitch" }, idea.pitch),
      idea.next_step ? h("p", {}, h("strong", {}, "Ближайший шаг: "), idea.next_step) : null,
      idea.tags.length ? h("p", { class: "hint" }, idea.tags.map((tag) => `#${tag}`).join(" ")) : null,
      reminder ? h("p", { class: "hint" }, `Напоминание: ${new Date(reminder).toLocaleString("ru", { dateStyle: "medium", timeStyle: "short" })}`) : null,
      field("Статус", choices("Статус идеи", Object.entries(STATUS).map(([value, label]) => ({ value, label })), (value) => attempt(async () => {
        await call("bank.update", { id: idea.id, status: value });
        await load();
      }), { value: idea.status })),
      h("div", { class: "row" },
        button("Улучшить", () => work({ kind: "evolve" }), { kind: "primary asks" }),
        PARTS.map(([part, label]) => button(label, () => work({ kind: "project", part }), { kind: "asks" }))),
      others.length ? h("div", { class: "row" }, h("span", { class: "hint" }, "Скрестить с"), second, button("Скрестить", () => work({ kind: "combine", second: second.value }), { kind: "asks" })) : null,
      answer.node,
      versions.length > 1 ? h("details", {}, h("summary", {}, `Версии: ${versions.length}`), h("ul", { class: "versions" }, versions.map((version) => h("li", {},
        h("p", {}, h("strong", {}, version.title), version.note ? ` (${version.note})` : "", version.current ? " — сейчас" : ""),
        h("p", { class: "hint" }, version.pitch),
        version.current ? null : button("Вернуть эту", () => attempt(async () => {
          await call("bank.revert", { id: idea.id, rev: version.rev });
          toast("Вернул. Прежний текст тоже остался в истории.");
          await load();
          await openIdea(idea.id);
        }), { kind: "small ghost" }))))) : null,
      h("div", { class: "row" }, button("Изменить", () => drawForm(idea), { kind: "ghost" }), button("Напомнить", () => emit("open", { screen: "reminders", idea: { id: idea.id, title: idea.title, step: idea.next_step } }), { kind: "ghost" }), button("Сделать программу", () => emit("open", { screen: "lab", idea: { id: idea.id, title: idea.title } }), { kind: "ghost" }), button("Удалить", () => attempt(async () => {
        const choice = await confirm({ title: `Удалить «${idea.title}»?`, text: "Идея исчезнет вместе с версиями и напоминаниями. Вернуть её будет нельзя.", actions: [{ label: "Удалить", value: "yes", kind: "danger" }] });

        if (choice !== "yes") return;
        await call("bank.remove", { id: idea.id });
        selected = null;
        await load();
        toast("Идея удалена.");
      }), { kind: "ghost danger-text" })));
    lockAsks(detail);
    drawListSelection();
  }

  function drawListSelection() {
    rows.querySelectorAll(".bank-row").forEach((row, index) => {
      if (ideas[index]?.id === selected) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });
  }

  const node = h("div", { class: "page wide" },
    h("header", { class: "page-head" }, h("h1", {}, "Банк идей"), h("span", { class: "spacer" }), button("Записать свою идею", () => drawForm(null), { kind: "ghost" })),
    h("div", { class: "bank" }, h("section", { class: "bank-side" }, search, filter, summary, rows), detail));

  on("bank", () => attempt(refresh));
  on("busy", () => lockAsks(node));

  return {
    node,
    async show({ id, query } = {}) {
      if (id || query !== undefined) {
        search.value = query || "";
        status = "";
        filter.set("");
      }
      if (id) {
        await load();
        await openIdea(id);
      } else {
        await refresh();
      }
    }
  };
}
