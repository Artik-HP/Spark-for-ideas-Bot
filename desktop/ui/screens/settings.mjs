import { attempt, call, confirm, emit, on, refreshState, shared, toast } from "../api.mjs";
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
  // What the list below chooses for. An empty value of the last two means "the same as in the chat".
  const PURPOSES = {
    chat: { name: "model", label: "чат и идеи" },
    images: { name: "imageModel", label: "картинки" },
    lab: { name: "labModel", label: "лаборатория" }
  };
  const wish = { query: "", tools: true, images: false, free: false, favorites: false };
  const boxes = {};
  let purpose = "chat";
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
    const box = boxes[name] = h("input", { type: "checkbox", checked: wish[name], onchange: () => {
      wish[name] = box.checked;
      draw();
    } });

    return h("label", { class: "check" }, box, label);
  };

  const purposes = choices("Для чего модель", Object.entries(PURPOSES).map(([value, { label }]) => ({ value, label })), (value) => {
    purpose = value;
    // Only the chat needs functions, only pictures need eyes.
    for (const [name, on] of [["tools", value === "chat"], ["images", value === "images"]]) {
      wish[name] = on;
      boxes[name].checked = on;
    }
    draw();
  }, { value: purpose });

  function drawCurrent() {
    const { settings } = shared.state;
    const { name } = PURPOSES[purpose];
    const model = models.find(({ id }) => id === (settings[name] || settings.model));

    replace(current,
      h("p", {}, h("strong", {}, model?.name || settings[name] || settings.model), settings[name] ? "" : ", та же, что в чате", model ? ` · ${priceOf(model)}` : ""),
      purpose !== "chat" && settings[name] ? button("Как в чате", () => update({ [name]: "" }), { kind: "small ghost" }) : null,
      purpose === "images" && model && !model.images ? h("p", { class: "notice" }, "Эта модель не видит картинки. Выбери из списка ту, что видит.") : null,
      models.length && !model ? h("p", { class: "notice problem" }, "Этой модели в OpenRouter больше нет. Выбери другую из списка.") : null,
      purpose === "chat" && model && !model.tools ? h("p", { class: "notice" }, "Эта модель не вызывает функции: идеи придут простым текстом, а сохранить идею или поставить напоминание из чата не получится.") : null,
      purpose === "chat" && settings.fallbackModels.length ? h("div", { class: "row" }, h("span", { class: "hint" }, "Если она не отвечает:"), settings.fallbackModels.map((id) => button(`${id} ×`, () => update({ fallbackModels: settings.fallbackModels.filter((entry) => entry !== id) }), { kind: "small ghost", "aria-label": `Убрать запасную модель ${id}` }))) : null);
  }

  function draw() {
    const { settings } = shared.state;

    drawCurrent();
    const found = models.filter((model) => (!wish.query || `${model.name} ${model.id}`.toLowerCase().includes(wish.query)) &&
      ["tools", "images", "free"].every((name) => !wish[name] || model[name]) && (!wish.favorites || settings.favorites.includes(model.id)));

    replace(rows, found.slice(0, SHOWN).map((model) => {
      const favorite = settings.favorites.includes(model.id);
      const { name, label } = PURPOSES[purpose];
      const chosen = model.id === settings[name];
      const spare = settings.fallbackModels.includes(model.id);

      return h("li", { class: chosen ? "chosen" : "" },
        h("div", { class: "model-name" }, h("strong", {}, model.name), h("span", { class: "hint" }, `${priceOf(model)} · память ${context(model.context)}${model.tools ? "" : " · без функций"}${model.images ? " · видит картинки" : ""}`)),
        h("button", { type: "button", class: "icon-button star", "aria-pressed": String(favorite), title: favorite ? "Убрать из избранных" : "В избранные", "aria-label": `${favorite ? "Убрать из избранных" : "В избранные"}: ${model.name}`, onclick: () => update({ favorites: favorite ? settings.favorites.filter((id) => id !== model.id) : [...settings.favorites, model.id].slice(-50) }) }, "★"),
        purpose !== "chat" || chosen || spare || settings.fallbackModels.length >= 3 ? null : button("Запасная", () => update({ fallbackModels: [...settings.fallbackModels, model.id] }, "Она ответит, если основная недоступна."), { kind: "small ghost" }),
        button(chosen ? "Выбрана" : "Выбрать", () => update(purpose === "chat" ? { model: model.id, fallbackModels: settings.fallbackModels.filter((id) => id !== model.id) } : { [name]: model.id }, purpose === "chat" ? `Теперь отвечает ${model.name}.` : `${model.name}: ${label}.`), { kind: "small", disabled: chosen }));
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
    node: h("section", { class: "stack" }, h("h2", {}, "Модель"), purposes, current, search,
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

// A combination is read from the physical keys, so that it is the same in any keyboard layout.
function readCombination(event) {
  const key = event.code.match(/^(?:Key([A-Z])|Digit(\d)|(F(?:[1-9]|1[0-2]))|(Space))$/)?.slice(1).find(Boolean);
  const held = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Super"].filter(Boolean);

  return key && held.some((name) => name !== "Shift") ? [...held, key].join("+") : null;
}

function createDeskSection() {
  const { settings } = shared.state;
  const note = h("p", { class: "hint" });
  const describe = () => {
    const { hotkey, hotkeyWorks } = shared.state.desk;

    input.value = hotkey;
    note.classList.toggle("problem-text", Boolean(hotkey) && !hotkeyWorks);
    note.textContent = !hotkey ? "Выключена. Быстрое окно открывается из меню значка в трее."
      : hotkeyWorks ? "Открывает маленькое окно поверх всех: записать мысль или спросить. Esc его прячет."
        : "Это сочетание занято другой программой. Нажми в поле другое.";
  };
  const save = (patch) => attempt(async () => {
    await call("settings.update", patch);
    await refreshState();
    toast("Сохранено.");
  });
  const input = h("input", { type: "text", readonly: true, placeholder: "Нажми сочетание", onkeydown: (event) => {
    if (event.key === "Tab") return;

    event.preventDefault();
    const combination = readCombination(event);

    if (combination) save({ hotkey: combination });
  } });
  const tray = h("input", { type: "checkbox", checked: settings.closeToTray, onchange: () => save({ closeToTray: tray.checked }) });

  // Windows itself knows whether it starts the application, so every look at the settings asks it again.
  const autostart = h("input", { type: "checkbox", onchange: () => attempt(async () => {
    const wanted = autostart.checked;

    await call("app.autostart", { on: wanted }).finally(refreshState);
    if (autostart.checked === wanted) toast(wanted ? "Буду запускаться вместе с Windows." : "Автозапуск выключен.");
    else toast("Windows не дала изменить автозапуск. Проверь «Параметры» → «Приложения» → «Автозагрузка».", { problem: true });
  }) });
  const why = h("p", { class: "hint" });
  const describeAutostart = () => {
    const { available, on: started } = shared.state.desk.autostart;

    autostart.checked = started;
    autostart.disabled = !available;
    why.textContent = available ? "Приложение откроется без окна, сразу в трее." : "Автозапуск есть только в установленной версии.";
  };

  on("state", describe);
  on("state", describeAutostart);
  describe();
  describeAutostart();
  return h("section", { class: "stack" }, h("h2", {}, "Быстрое окно и трей"),
    h("div", { class: "inline-form" }, field("Горячая клавиша", input), button("Выключить", () => save({ hotkey: "" }), { kind: "ghost" }), button("Открыть окно", () => attempt(() => call("app.quick")), { kind: "ghost" })),
    note,
    h("label", { class: "check" }, tray, "Крестик сворачивает в трей: напоминания и искра дня продолжают приходить"),
    h("label", { class: "check" }, autostart, "Запускать вместе с Windows"),
    why);
}

const counted = (label, { added, known, noRoom, skipped, past = 0 }) => (added || known || noRoom || skipped || past
  ? `${label}: добавлю ${added}${known ? `, уже есть ${known}` : ""}${noRoom ? `, не поместится ${noRoom}` : ""}${past ? `, в прошлом ${past}` : ""}${skipped ? `, пропущу ${skipped}` : ""}`
  : null);

function createDataSection() {
  const save = (what) => attempt(async () => {
    const { saved, name } = await call("file.save", { what });

    if (saved) toast(`Сохранено: ${name}`);
  });
  const load = () => attempt(async () => {
    const { chosen, name, report } = await call("file.open");

    if (!chosen) return;

    const lines = [counted("Идеи", report.ideas), counted("Факты о тебе", report.facts), counted("Напоминания", report.reminders), counted("Лаборатория", report.lab),
      report.frame ? "Рамки: возьму из файла" : null, report.taste ? "Вкус искр: возьму из файла" : null, report.daily ? `Искра дня: включу в ${report.daily}` : null].filter(Boolean);
    const useful = report.ideas.added || report.facts.added || report.reminders.added || report.lab.added || report.frame || report.taste || report.daily;
    const choice = await confirm({ title: `Файл «${name}»`, text: useful ? `${lines.join("\n")}\n\nТо, что уже есть, не изменится.` : "Всё из этого файла уже есть, добавлять нечего.", actions: useful ? [{ label: "Добавить", value: "yes" }] : [] });

    if (choice !== "yes") return;
    await call("file.import");
    emit("bank");
    emit("lab");
    toast("Готово: данные добавлены.");
  });
  const erase = () => attempt(async () => {
    const first = await confirm({ title: "Удалить все данные?", text: "С этого компьютера исчезнут идеи, разговор, рамки, напоминания, настройки и ключ. Вернуть их будет нельзя. Если они могут пригодиться, сначала сохрани файл.", actions: [{ label: "Продолжить", value: "yes", kind: "danger" }] });

    if (first !== "yes") return;
    if (await confirm({ title: "Точно удалить?", text: "Приложение сотрёт данные и откроется заново, пустым.", actions: [{ label: "Удалить всё", value: "yes", kind: "danger" }] }) === "yes") await call("app.erase", { sure: "удалить" });
  });

  return h("section", { class: "stack" }, h("h2", {}, "Данные"),
    h("p", { class: "hint" }, "Идеи, разговор и настройки лежат только на этом компьютере. В OpenRouter уходит лишь то, что ты спрашиваешь у модели."),
    h("div", { class: "row" }, button("Сохранить всё в файл", () => save("data")), button("Банк идей для чтения", () => save("bank")), button("Добавить из файла", load)),
    h("p", { class: "hint" }, "Подходит и файл, который бот присылает по команде /export. Разговора, картинок и ключа в файле нет."),
    h("div", { class: "row" }, button("Открыть папку", () => attempt(() => call("app.folder")), { kind: "ghost" }), button("Удалить все данные", erase, { kind: "ghost danger-text" })));
}

function createAboutSection() {
  const { version, core, values, techniques } = shared.state.about;

  return h("section", { class: "stack about" }, h("h2", {}, "О программе"),
    h("p", {}, `Генератор идей ${version}`),
    h("p", { class: "hint" }, `Общее ядро с Telegram-ботом: ${core}. Каталог искр: значений ${values}, приёмов ${techniques}.`),
    h("p", { class: "hint" }, "Приложение не собирает статистику и само не обновляется. Новые версии и ", link("исходный код", "project"), " лежат на GitHub."));
}

export function createSettingsScreen() {
  const model = createModelSection();
  const usage = createUsageSection();
  let loaded = false;

  return {
    node: h("div", { class: "page" }, h("header", { class: "page-head" }, h("h1", {}, "Настройки")),
      createKeySection(), model.node, createOtherSection(), createDeskSection(), usage.node, createDataSection(), createAboutSection()),
    async show() {
      await refreshState();
      await usage.load();
      if (!loaded) {
        loaded = true;
        await model.load();
      }
    }
  };
}
