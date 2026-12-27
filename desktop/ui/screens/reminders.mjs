import { attempt, call, emit, toast } from "../api.mjs";
import { button, choices, field, h, replace } from "../dom.mjs";

const HOUR = 60;
const DAILY_TIME = "09:00";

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
  const daily = h("div", { class: "row" });
  const about = h("p", { class: "hint", hidden: true });
  const text = h("input", { type: "text", maxlength: 200, required: true, placeholder: "Например: проверить, что ответили в кофейне" });
  const exact = h("input", { type: "datetime-local", "aria-label": "Дата и время", hidden: true });
  let when = "15";
  let idea = null;

  const moments = choices("Когда", [
    { value: "15", label: "через 15 минут" }, { value: "60", label: "через час" }, { value: "tomorrow", label: "завтра в 10:00" }, { value: "exact", label: "точное время" }
  ], (value) => {
    when = value;
    exact.hidden = value !== "exact";
    if (value === "exact" && !exact.value) exact.value = localInput(new Date(Date.now() + HOUR * 60000));
  }, { value: when });

  function draw({ list: items, daily: every }) {
    const time = h("input", { type: "time", value: every?.time || DAILY_TIME, "aria-label": "Время искры дня", onchange: () => {
      if (every && time.value) setDaily(time.value);
    } });

    replace(daily, time, every
      ? [button("Выключить", () => setDaily(""), { kind: "ghost" }), h("span", { class: "hint" }, `Следующая: ${formatMoment(every.next)}`)]
      : button("Включить", () => setDaily(time.value), { kind: "primary" }));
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
  const setDaily = (time) => attempt(async () => {
    draw(await call("daily.set", { time }));
    toast(time ? `Искра дня будет приходить в ${time}.` : "Искра дня выключена.");
  });

  function aim(next) {
    idea = next;
    about.hidden = !next;
    if (next) about.textContent = `К идее «${next.title}»`;
  }

  const form = h("form", { class: "stack", onsubmit: (event) => {
    event.preventDefault();
    attempt(async () => {
      const time = when === "tomorrow" ? { at: tomorrowAt(10) } : when === "exact" ? { at: new Date(exact.value).toISOString() } : { minutes: Number(when) };
      const { at } = await call("reminders.add", { text: text.value, ...time, ...(idea ? { idea: idea.id } : {}) });

      toast(`Напомню: ${formatMoment(at)}.`);
      text.value = "";
      aim(null);
      await load();
    });
  } }, h("h2", {}, "Новое напоминание"), about, field("О чём", text), field("Когда", moments), exact, h("button", { type: "submit", class: "button primary" }, "Напомнить"));

  return {
    node: h("div", { class: "page" }, h("header", { class: "page-head" }, h("h1", {}, "Напоминания")),
      h("p", { class: "hint" }, "Приходят, пока приложение открыто или свёрнуто в трей. Пропущенные появятся при следующем запуске."),
      h("section", { class: "stack" }, list),
      form,
      h("section", { class: "stack" }, h("h2", {}, "Искра дня"), h("p", { class: "hint" }, "Одна новая искра каждый день, без модели и без оплаты. Иногда напомнит и о забытой идее из банка."), daily)),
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
