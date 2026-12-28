import { attempt, call, emit, on, toast } from "../api.mjs";
import { button, choices, field, h, replace } from "../dom.mjs";

const HOUR = 60;
const DAILY_TIME = "09:00";
// The field reports every key: what is saved is the time after the last one.
const TYPING_MS = 700;

export const formatMoment = (at) => new Date(at).toLocaleString("ru", { weekday: "short", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

function tomorrowAt(hours) {
  const date = new Date();

  date.setDate(date.getDate() + 1);
  date.setHours(hours, 0, 0, 0);
  return date.toISOString();
}

// What a <input type="datetime-local"> understands: the local wall clock.
function localInput(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function createRemindersScreen() {
  const list = h("ul", { class: "reminders" });
  let every = null;
  let typing = null;
  const time = h("input", { type: "time", value: DAILY_TIME, "aria-label": "Время искры дня", onchange: () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      if (every && time.value && time.value !== every.time) setDaily(time.value);
    }, TYPING_MS);
  } });
  const switcher = h("div", { class: "row" });
  const about = h("div", { class: "row", hidden: true });
  const text = h("input", { type: "text", maxlength: 200, required: true, placeholder: "Например: проверить, что ответили в кофейне" });
  const exact = h("input", { type: "datetime-local", "aria-label": "Дата и время", hidden: true });
  let when = "15";
  let idea = null;

  const moments = choices("Когда", [
    { value: "15", label: "через 15 минут" }, { value: "60", label: "через час" }, { value: "tomorrow", label: "завтра в 10:00" }, { value: "exact", label: "точное время" }
  ], (value) => {
    when = value;
    exact.hidden = value !== "exact";
    exact.required = value === "exact";
    if (value === "exact" && !exact.value) exact.value = localInput(new Date(Date.now() + HOUR * 60000));
  }, { value: when });

  function draw({ list: items, daily }) {
    every = daily;
    if (every && document.activeElement !== time) time.value = every.time;
    replace(switcher, every
      ? [button("Выключить", () => setDaily(""), { kind: "ghost" }), h("span", { class: "hint" }, `Следующая: ${formatMoment(every.next)}`)]
      : button("Включить", () => (time.value ? setDaily(time.value) : time.focus()), { kind: "primary" }));
    replace(list, items.length
      ? items.map((item) => h("li", {},
        h("div", {}, h("strong", {}, item.text), h("span", { class: "hint" }, formatMoment(item.at), item.idea ? ` · «${item.idea.title}»` : "")),
        item.idea ? button("К идее", () => emit("open", { screen: "bank", id: item.idea.id }), { kind: "small ghost" }) : null,
        button("Отменить", () => attempt(async () => {
          await call("reminders.cancel", { id: item.id });
          await load();
        }), { kind: "small ghost", "aria-label": `Отменить: ${item.text}` })))
      : h("li", { class: "hint" }, "Пока ничего не запланировано. Можно попросить и в чате: «напомни завтра в 10 проверить идею»."));
  }

  const load = async () => draw(await call("reminders.list"));
  const setDaily = (value) => attempt(async () => {
    clearTimeout(typing);
    draw(await call("daily.set", { time: value }));
    toast(value ? `Искра дня будет приходить в ${value}.` : "Искра дня выключена.");
  });

  function aim(next) {
    idea = next;
    about.hidden = !next;
    if (next) replace(about, h("span", { class: "hint" }, `К идее «${next.title}»`), button("Убрать", () => aim(null), { kind: "small ghost", "aria-label": "Не связывать с идеей" }));
  }

  const form = h("form", { class: "stack", onsubmit: (event) => {
    event.preventDefault();
    attempt(async () => {
      const moment = when === "tomorrow" ? { at: tomorrowAt(10) } : when === "exact" ? { at: new Date(exact.value).toISOString() } : { minutes: Number(when) };
      const { at } = await call("reminders.add", { text: text.value, ...moment, ...(idea ? { idea: idea.id } : {}) });

      toast(`Напомню: ${formatMoment(at)}.`);
      text.value = "";
      aim(null);
      await load();
    });
  } }, h("h2", {}, "Новое напоминание"), about, field("О чём", text), field("Когда", moments), exact, h("button", { type: "submit", class: "button primary" }, "Напомнить"));

  on("reminders", () => attempt(load));

  return {
    node: h("div", { class: "page" }, h("header", { class: "page-head" }, h("h1", {}, "Напоминания")),
      h("p", { class: "hint" }, "Приходят, пока приложение открыто или свёрнуто в трей. Пропущенные появятся при следующем запуске."),
      h("section", { class: "stack" }, list),
      form,
      h("section", { class: "stack" }, h("h2", {}, "Искра дня"), h("p", { class: "hint" }, "Одна новая искра каждый день, без модели и без оплаты. Иногда напомнит и о забытой идее из банка."), h("div", { class: "row" }, time, switcher))),
    async show({ idea: next } = {}) {
      await load();
      if (next) {
        aim(next);
        text.value = next.step || "Вернуться к идее";
        text.focus();
        text.select();
      }
    }
  };
}
