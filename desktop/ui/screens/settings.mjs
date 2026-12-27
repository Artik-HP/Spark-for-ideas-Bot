import { attempt, call, on, refreshState, shared, toast } from "../api.mjs";
import { button, choices, field, h, replace } from "../dom.mjs";

const SHOWN = 60;
const price = (value) => (value === null ? "?" : `$${value < 1 ? Number(value.toFixed(3)) : Number(value.toFixed(2))}`);
const priceOf = ({ free, input, output }) => (free ? "бесплатно" : input === null ? "цена зависит от выбора" : `${price(input)} / ${price(output)} за 1 млн токенов`);
const context = (value) => (value >= 1e6 ? `${Number((value / 1e6).toFixed(1))} млн` : `${Math.round(value / 1000)} тыс.`);
const link = (label, name) => button(label, () => attempt(() => call("app.link", { name })), { kind: "link" });

function createKeySection() {
  const body = h("div", { class: "stack" });

  function draw() {
    const { key } = shared.state;
    const input = h("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: "sk-or-…", required: true, maxlength: 300 });
    const submit = h("button", { type: "submit", class: "button primary" }, "Проверить и сохранить");

    replace(body,
      key.set ? h("div", { class: "row" },
        h("p", {}, `Ключ задан: ••••${key.tail}`),
        button("Проверить", () => attempt(async () => {
          const { left, usedToday } = await call("key.check");

          toast(`Ключ работает.${left === null ? "" : ` Осталось $${left.toFixed(2)}.`}${usedToday === null ? "" : ` Сегодня потрачено $${usedToday.toFixed(4)}.`}`);
        }), { kind: "small" }),
        button("Удалить", () => attempt(async () => {
          await call("key.clear");
          await refreshState();
          toast("Ключ удалён с этого компьютера.");
        }), { kind: "small ghost" })) : null,
      key.set && !key.saved ? h("p", { class: "notice" }, "Windows не дала зашифровать ключ, поэтому он забудется при закрытии приложения.") : null,
      h("form", { class: "inline-form", onsubmit: (event) => {
        event.preventDefault();
        submit.disabled = true;
        attempt(async () => {
          await call("key.set", { key: input.value.trim() });
          await refreshState();
          toast("Ключ работает и сохранён.");
        }).finally(() => { submit.disabled = false; });
      } }, field(key.set ? "Заменить ключ" : "Ключ OpenRouter", input), submit),
      h("p", { class: "hint" }, "Ключ создаётся на ", link("openrouter.ai/keys", "keys"), ". Он хранится зашифрованным на этом компьютере и отправляется только в OpenRouter."));
  }

  on("state", draw);
  draw();
  return h("section", { class: "stack" }, h("h2", {}, "Подключение"), body);
}

function createModelSection() {
  const wish = { query: "", tools: true, images: false, free: false, favorites: false };
  const current = h("div", { class: "stack" });
  const rows = h("ul", { class: "model-list" });
  const note = h("p", { class: "hint" });
  let models = [];

  const update = (patch, message) => attempt(async () => {
    await call("settings.update", patch);
    await refreshState();
    if (message) toast(message);
  });
  const search = h("input", { type: "search", placeholder: "Найти модель: название или автор", "aria-label": "Найти модель", oninput: () => {
    wish.query = search.value.trim().toLowerCase();
    draw();
  } });
  const flag = (name, label) => {
    const box = h("input", { type: "checkbox", checked: wish[name], onchange: () => {
      wish[name] = box.checked;
      draw();
    } });

    return h("label", { class: "check" }, box, label);
  };

  function drawCurrent() {
    const { settings } = shared.state;
    const model = models.find(({ id }) => id === settings.model);

    replace(current,
      h("p", {}, h("strong", {}, model?.name || settings.model), model ? ` · ${priceOf(model)}` : ""),
      models.length && !model ? h("p", { class: "notice problem" }, "Этой модели в OpenRouter больше нет. Выбери другую из списка.") : null,
      model && !model.tools ? h("p", { class: "notice" }, "Эта модель не вызывает функции: идеи придут простым текстом, а сохранить идею или поставить напоминание из чата не получится.") : null,
      settings.fallbackModels.length ? h("div", { class: "row" }, h("span", { class: "hint" }, "Если она не отвечает:"), settings.fallbackModels.map((id) => button(`${id} ×`, () => update({ fallbackModels: settings.fallbackModels.filter((entry) => entry !== id) }), { kind: "small ghost", "aria-label": `Убрать запасную модель ${id}` }))) : null);
  }

  function draw() {
    const { settings } = shared.state;

    drawCurrent();
    const found = models.filter((model) => (!wish.query || `${model.name} ${model.id}`.toLowerCase().includes(wish.query)) &&
      ["tools", "images", "free"].every((name) => !wish[name] || model[name]) && (!wish.favorites || settings.favorites.includes(model.id)));

    replace(rows, found.slice(0, SHOWN).map((model) => {
      const favorite = settings.favorites.includes(model.id);
      const chosen = model.id === settings.model;
      const spare = settings.fallbackModels.includes(model.id);

      return h("li", { class: chosen ? "chosen" : "" },
        h("div", { class: "model-name" }, h("strong", {}, model.name), h("span", { class: "hint" }, `${priceOf(model)} · память ${context(model.context)}${model.tools ? "" : " · без функций"}${model.images ? " · видит картинки" : ""}`)),
        h("button", { type: "button", class: "icon-button star", "aria-pressed": String(favorite), title: favorite ? "Убрать из избранных" : "В избранные", "aria-label": `${favorite ? "Убрать из избранных" : "В избранные"}: ${model.name}`, onclick: () => update({ favorites: favorite ? settings.favorites.filter((id) => id !== model.id) : [...settings.favorites, model.id].slice(-50) }) }, "★"),
        chosen || spare || settings.fallbackModels.length >= 3 ? null : button("Запасная", () => update({ fallbackModels: [...settings.fallbackModels, model.id] }, "Она ответит, если основная недоступна."), { kind: "small ghost" }),
        button(chosen ? "Выбрана" : "Выбрать", () => update({ model: model.id, fallbackModels: settings.fallbackModels.filter((id) => id !== model.id) }, `Теперь отвечает ${model.name}.`), { kind: "small", disabled: chosen }));
    }));
    note.textContent = !found.length ? "Ничего не нашлось. Попробуй снять фильтры." : found.length > SHOWN ? `Показаны ${SHOWN} из ${found.length}: уточни поиск.` : `Моделей: ${found.length}`;
  }

  async function load(refresh = false) {
    try {
      const result = await call("models.list", { refresh });

      models = result.models;
      draw();
      if (result.stale) note.textContent = `Нет связи с OpenRouter: список от ${new Date(result.at).toLocaleDateString("ru")}.`;
      if (refresh && !result.stale) toast("Список моделей обновлён.");
    } catch (error) {
      drawCurrent();
      note.textContent = error.message;
    }
  }

  on("state", () => (models.length ? draw() : drawCurrent()));

  return {
    node: h("section", { class: "stack" }, h("h2", {}, "Модель"), current, search,
      h("div", { class: "row" }, flag("tools", "умеет функции"), flag("images", "видит картинки"), flag("free", "бесплатные"), flag("favorites", "избранные"), h("span", { class: "spacer" }), button("Обновить список", () => load(true), { kind: "small ghost" })),
      note, rows),
    load
  };
}

function createUsageSection() {
  const body = h("div", { class: "stack" });

  return {
    node: h("section", { class: "stack" }, h("h2", {}, "Расход"), body),
    async load() {
      const { history } = await call("usage.get");

      replace(body, history.length
        ? h("table", {}, h("thead", {}, h("tr", {}, ["День", "Запросов", "Токенов", "Цена"].map((name) => h("th", { scope: "col" }, name)))),
          h("tbody", {}, history.slice(0, 14).map(({ day, requests, tokens, cost }) => h("tr", {}, h("td", {}, new Date(`${day}T12:00:00`).toLocaleDateString("ru", { day: "numeric", month: "long" })), h("td", {}, String(requests)), h("td", {}, tokens.toLocaleString("ru")), h("td", {}, cost ? `$${cost.toFixed(4)}` : "—")))))
        : h("p", { class: "hint" }, "Модель ещё ни о чём не спрашивали."));
    }
  };
}

function createOtherSection() {
  const { settings } = shared.state;
  const save = (patch) => attempt(async () => {
    await call("settings.update", patch);
    await refreshState();
    toast("Сохранено.");
  });
  const number = (value, max, step, onchange) => h("input", { type: "number", min: 0, max, step, value: value || "", placeholder: "без лимита", onchange });
  const dollars = number(settings.dailyDollars, 10000, "any", () => save({ dailyDollars: Math.max(0, Number(dollars.value) || 0) }));
  const tokens = number(settings.dailyTokens, 1e9, 1000, () => save({ dailyTokens: Math.max(0, Math.round(Number(tokens.value) || 0)) }));
  const name = h("input", { type: "text", maxlength: 32, value: settings.name, placeholder: "Как к тебе обращаться", onchange: () => save({ name: name.value.trim() }) });

  return h("section", { class: "stack" }, h("h2", {}, "Лимиты и вид"),
    h("div", { class: "pair" }, field("Долларов в день", dollars), field("Токенов в день", tokens)),
    h("p", { class: "hint" }, "Когда лимит исчерпан, модель не отвечает до 00:00 UTC. Искры и банк работают дальше."),
    field("Имя", name),
    field("Тема", choices("Тема", [{ value: "system", label: "как в Windows" }, { value: "light", label: "светлая" }, { value: "dark", label: "тёмная" }], (theme) => save({ theme }), { value: settings.theme })));
}

export function createSettingsScreen() {
  const model = createModelSection();
  const usage = createUsageSection();
  let loaded = false;

  return {
    node: h("div", { class: "page" }, h("header", { class: "page-head" }, h("h1", {}, "Настройки")),
      createKeySection(), model.node, createOtherSection(), usage.node,
      h("section", { class: "stack" }, h("h2", {}, "Данные"),
        h("p", { class: "hint" }, "Идеи, разговор и настройки лежат только на этом компьютере. В OpenRouter уходит лишь то, что ты спрашиваешь у модели."),
        h("div", { class: "row" }, button("Открыть папку", () => attempt(() => call("app.folder")), { kind: "ghost" }), link("Исходный код", "project"), h("span", { class: "hint" }, `Версия ${shared.state.version}`)))),
    async show() {
      await usage.load();
      if (!loaded) {
        loaded = true;
        await model.load();
      }
    }
  };
}
