// The lab: small programs from an idea to a file, two prompts side by side, first lessons of a language, one-file tools.
import { ask, attempt, call, confirm, lockAsks, on, savedNote, toast } from "../api.mjs";
import { answerTools, createAnswer, problemBody, waiting } from "../answer.mjs";
import { button, choices, field, h, replace } from "../dom.mjs";

const LANGUAGES = { javascript: "JavaScript", python: "Python" };
const LEVELS = { beginner: "с нуля", basic: "базовый" };
const KINDS = [{ value: "html", label: "страница HTML", hint: "Открывается в браузере" }, { value: "node", label: "скрипт Node.js", hint: "Запускается в терминале, если установлен Node.js" }];
const STATES = { completed: "готово", partial: "ответ не полный", error: "не получилось", unknown: "неизвестно, дошёл ли запрос", cancelled: "отменено", running: "выполняется", planned: "не запускался" };
const VERDICTS = { correct: "Верно", needs_work: "Пока нет", uncertain: "Не уверен" };

const area = (props) => h("textarea", { rows: 3, maxlength: 4000, ...props });
const paragraphs = (text) => h("div", { class: "prose" }, text.split("\n").filter(Boolean).map((line) => h("p", {}, line)));
const facts = (rows) => h("dl", { class: "facts" }, rows.filter(([, value]) => value).flatMap(([name, value]) => [h("dt", {}, name), h("dd", {}, value)]));
const seconds = (ms) => `${(ms / 1000).toFixed(1)} с`;

// Runs a paid action with the usual line about waiting in `place`; resolves with the result, or null when there is none.
async function pay(place, name, args) {
  const wait = waiting();

  place.hidden = false;
  replace(place, wait);
  try {
    const result = await ask(name, args);

    place.hidden = true;
    return result;
  } catch (error) {
    if (error.code === "CANCELLED") place.hidden = true;
    else replace(place, problemBody(error));
    return null;
  } finally {
    wait.stop();
  }
}

const place = () => h("section", { class: "answer", "aria-live": "polite", hidden: true });

async function removeItem(kind, id, title, note) {
  const choice = await confirm({ title: `Удалить «${title}»?`, text: note || "Вернуть будет нельзя.", actions: [{ label: "Удалить", value: "yes", kind: "danger" }] });

  if (choice !== "yes") return false;
  await call("lab.remove", { kind, id });
  return true;
}

function rows(items, empty, describe, onopen) {
  return items.length
    ? h("ul", { class: "bank-list" }, items.map((item) => {
      const { title, note } = describe(item);

      return h("li", {}, h("button", { type: "button", class: "bank-row", onclick: () => attempt(() => onopen(item)) }, h("strong", {}, title), h("span", { class: "badge" }, note)));
    }))
    : h("p", { class: "hint" }, empty);
}

function toolCard(tool, { onremoved, title = tool.name }) {
  const code = h("div", { class: "prose" });
  const view = h("details", { ontoggle: () => attempt(async () => {
    if (view.open && !code.childElementCount) replace(code, h("pre", {}, (await call("lab.toolCode", { id: tool.id })).code));
  }) }, h("summary", {}, `Код: строк ${tool.lines}`), code);

  return h("article", { class: "card stack" },
    h("h3", {}, title),
    paragraphs(tool.instructions),
    facts([["Примеры", tool.examples.map(({ input, output }) => `${input} → ${output}`).join("\n")], ["Проверка", tool.validation]]),
    h("p", { class: "hint" }, "Приложение этот код не запускало. Прочитай его или попробуй на ненужных данных."),
    view,
    h("div", { class: "row" },
      button("Сохранить файл", () => attempt(async () => {
        const { saved, name } = await call("file.tool", { id: tool.id });

        if (saved) toast(`Сохранено: ${name}`);
      }), { kind: "primary" }),
      button("Удалить", () => attempt(async () => {
        if (await removeItem("artifacts", tool.id, title)) await onremoved();
      }), { kind: "ghost danger-text" })));
}

function createPrograms() {
  const root = h("div", { class: "stack lab-part" });
  const wish = area({ placeholder: "Кому нужна программа и что она должна делать. Полезно добавить, что ты умеешь и сколько есть времени." });
  const about = h("div", { class: "row", hidden: true });
  const saved = h("div", { class: "stack" });
  let source = null;
  // The program on the screen: a late answer about another one does not take its place.
  let opened = null;

  const answer = createAnswer({ body: ({ ideas }) => [
    h("p", { class: "hint" }, "Это гипотезы: спрос и сроки никто не проверял."),
    ...ideas.map((idea, index) => h("article", { class: "lab-idea stack" },
      h("h3", {}, idea.title), h("p", {}, idea.problem),
      facts([["Для кого", idea.audience], ["Первая версия", idea.mvp.join("; ")], ["Трудоёмкость", idea.effort], ["Как проверить", idea.validation]]),
      button("Взять в работу", () => attempt(async () => openProject((await call("lab.take", { index })).id)), { kind: "small" })))
  ] });

  function aim(idea) {
    source = idea;
    about.hidden = !idea;
    wish.hidden = Boolean(idea);
    if (idea) replace(about, h("p", {}, "Вокруг идеи ", h("strong", {}, `«${idea.title}»`)), button("Описать своими словами", () => aim(null), { kind: "small ghost" }));
  }

  function think() {
    if (source) answer.run("lab.fromBank", { id: source.id });
    else if (wish.value.trim()) answer.run("lab.ideas", { text: wish.value });
    else wish.focus();
  }

  const home = [
    about, wish,
    h("div", { class: "row" }, button("Придумать 3 программы", think, { kind: "primary asks" }),
      button("Из случайной искры", () => attempt(async () => {
        const { code } = await call("spark.draw");

        answer.run("lab.fromSpark", { code });
      }), { kind: "asks" })),
    answer.node, h("h2", {}, "В работе"), saved
  ];

  async function load() {
    const { projects } = await call("lab.list");

    opened = null;
    replace(root, home);
    lockAsks(root);
    replace(saved, rows(projects, "Возьми одну из придуманных программ, и она появится здесь.", ({ title, planned, tools }) => ({ title, note: [planned ? "есть план" : "без плана", tools ? `инструментов ${tools}` : ""].filter(Boolean).join(" · ") }), ({ id }) => openProject(id)));
  }

  async function openProject(id) {
    const project = await call("lab.project", { id });
    const { idea } = project;

    opened = id;
    const result = place();
    const change = area({ rows: 2, maxlength: 2000, placeholder: "Например: без сервера, только для одного дома" });
    const plan = async (kind, args = {}) => {
      if (await pay(result, "lab.plan", { id, kind, ...args }) && opened === id) await openProject(id);
    };
    const tool = async (kind) => {
      if (await pay(result, "lab.tool", { kind, project: id }) && opened === id) await openProject(id);
    };

    replace(root,
      button("← Все программы", () => attempt(load), { kind: "small ghost" }),
      h("h2", {}, project.title), h("p", { class: "pitch" }, idea.problem),
      facts([["Для кого", idea.audience], ["На входе", idea.input], ["На выходе", idea.output], ["Чем делать", idea.stack], ["Трудоёмкость", idea.effort], ["Ограничения", idea.limitations], ["Деньги", idea.monetization]]),
      h("h3", {}, "План"),
      project.planText ? h("div", { class: "answer" }, paragraphs(project.planText), answerTools(project.planText)) : h("p", { class: "hint" }, "Плана ещё нет."),
      h("div", { class: "row" }, button(project.planText ? "Составить заново" : "Составить план", () => plan("first"), { kind: project.planText ? "asks" : "primary asks" }), project.planText ? button("Найти слабые места", () => plan("critique"), { kind: "asks" }) : null),
      project.planText ? h("div", { class: "stack" }, field("Что изменить в плане", change), button("Уточнить", () => (change.value.trim() ? plan("refine", { wish: change.value }) : change.focus()), { kind: "asks" })) : null,
      result,
      h("h3", {}, "Инструмент одним файлом"),
      project.tools.length ? project.tools.map((item) => toolCard(item, { onremoved: () => openProject(id) })) : h("p", { class: "hint" }, "Модель напишет небольшую программу по этому плану, без сети и сторонних пакетов."),
      h("div", { class: "row" }, KINDS.map(({ value, label, hint }) => button(`Сделать: ${label}`, () => tool(value), { kind: "asks", title: hint }))),
      h("div", { class: "row" },
        button("Записать в банк идей", () => attempt(async () => savedNote(await call("lab.toBank", { id }))), { kind: "ghost" }),
        button("Удалить", () => attempt(async () => {
          if (await removeItem("projects", id, project.title, project.tools.length ? "Программа исчезнет вместе с планом и своими инструментами." : "")) await load();
        }), { kind: "ghost danger-text" })));
    lockAsks(root);
  }

  return { root, async show({ idea } = {}) {
    if (idea || !root.childElementCount) await load();
    if (idea) aim(idea);
  } };
}

function createCompare() {
  const root = h("div", { class: "stack lab-part" });
  const inputs = {
    task: h("input", { type: "text", maxlength: 2000, placeholder: "Например: описание товара" }),
    input: area({ placeholder: "Общие данные для обоих вариантов" }),
    a: area({ placeholder: "Например: опиши одним коротким абзацем" }),
    b: area({ placeholder: "Например: перечисли три преимущества" })
  };
  const maxChars = h("input", { type: "number", min: 1, max: 48000, placeholder: "не проверять" });
  const words = h("input", { type: "text", maxlength: 300, placeholder: "через запятую" });
  const json = h("input", { type: "checkbox" });
  const result = place();
  const shown = h("div", { class: "stack" });
  const past = h("div", { class: "stack" });

  function describeChecks({ characters, withinLength, requiredWords, validJSON }) {
    const missing = (requiredWords || []).filter(({ present }) => !present).map(({ word }) => word);

    return [
      `${characters} знаков${withinLength === undefined ? "" : withinLength ? ", укладывается" : ", слишком длинно"}`,
      requiredWords ? (missing.length ? `нет слов: ${missing.join(", ")}` : "все слова на месте") : "",
      validJSON === undefined ? "" : validJSON ? "это JSON" : "это не JSON"
    ].filter(Boolean).join(" · ");
  }

  function draw({ id, spec, status, runs }) {
    replace(shown, h("h2", {}, spec.task), h("div", { class: "pair" }, runs.map((run, index) => h("article", { class: "card stack" },
      h("h3", {}, index ? "Вариант Б" : "Вариант А"), h("p", { class: "hint" }, index ? spec.b : spec.a),
      run.text ? h("div", { class: "prose" }, h("p", { class: "plain" }, run.text)) : h("p", { class: "notice" }, run.error || STATES[run.status]),
      run.text ? h("p", { class: "hint" }, [run.status === "completed" ? "" : STATES[run.status], describeChecks(run.checks), run.elapsedMs === null ? "" : seconds(run.elapsedMs), run.cost === null ? "" : `$${run.cost.toFixed(5)}`].filter(Boolean).join(" · ")) : null,
      run.text ? answerTools(run.text) : null))),
    h("p", { class: "hint" }, `Модель: ${spec.model}. Длина, слова и JSON измерены; какой ответ лучше, решать тебе.`),
    h("div", { class: "row" },
      status === "completed" ? null : button("Повторить неудачное", () => run("lab.retry", { id }), { kind: "asks" }),
      button("Взять условия в новое сравнение", () => {
        for (const [name, node] of Object.entries(inputs)) node.value = spec[name];
        maxChars.value = spec.criteria.maxChars || "";
        words.value = spec.criteria.words.join(", ");
        json.checked = spec.criteria.json;
        inputs.b.focus();
      }, { kind: "ghost" }),
      button("Удалить", () => attempt(async () => {
        if (!await removeItem("experiments", id, spec.task)) return;
        replace(shown);
        await load();
      }), { kind: "ghost danger-text" })));
  }

  async function run(name, args) {
    const experiment = await pay(result, name, args);

    if (experiment) draw(experiment);
    await attempt(load);
  }

  function compare() {
    const empty = Object.values(inputs).find((node) => !node.value.trim());

    if (empty) {
      empty.focus();
      return;
    }

    const list = words.value.split(",").map((word) => word.trim()).filter(Boolean).slice(0, 10);

    run("lab.compare", {
      ...Object.fromEntries(Object.entries(inputs).map(([name, node]) => [name, node.value])),
      ...(Number(maxChars.value) > 0 ? { maxChars: Math.min(48000, Math.round(Number(maxChars.value))) } : {}), ...(list.length ? { words: list } : {}), json: json.checked
    });
  }

  async function load() {
    const { experiments } = await call("lab.list");

    replace(past, experiments.length ? [h("h2", {}, "Прошлые сравнения"), rows(experiments, "", ({ title, status }) => ({ title, note: STATES[status] }), async ({ id }) => {
      draw(await call("lab.experiment", { id }));
      shown.scrollIntoView({ block: "start" });
    })] : []);
  }

  replace(root,
    h("p", { class: "hint" }, "Одна задача, одни данные, две инструкции. Видно, какая работает лучше."),
    field("Задача", inputs.task), field("Данные", inputs.input),
    h("div", { class: "pair" }, field("Инструкция А", inputs.a), field("Инструкция Б", inputs.b)),
    h("details", {}, h("summary", {}, "Что проверить в ответах"), h("div", { class: "pair" }, field("Не длиннее, знаков", maxChars), field("Должны быть слова", words)), h("label", { class: "check" }, json, "ответ должен быть в формате JSON")),
    button("Сравнить: 2 запроса", compare, { kind: "primary asks" }), result, shown, past);
  return { root, show: load };
}

function createLessons() {
  const root = h("div", { class: "stack lab-part" });
  // The course on the screen, as in createPrograms.
  let opened = null;
  let language = "javascript";
  let level = "beginner";
  const goal = h("input", { type: "text", maxlength: 300, placeholder: "Необязательно" });
  const chips = (label, names, pick, value) => field(label, choices(label, Object.entries(names).map(([name, text]) => ({ value: name, label: text })), pick, { value }));

  async function load() {
    const { tracks } = await call("lab.list");

    opened = null;
    replace(root,
      h("p", { class: "hint" }, "Три коротких занятия: прочитать пример и сказать, что выведет код. Ответ проверяется без модели. Если прислать свой код, его разберёт модель."),
      chips("Язык", LANGUAGES, (value) => { language = value; }, language),
      chips("Уровень", LEVELS, (value) => { level = value; }, level),
      field("Зачем тебе это", goal),
      button("Начать", () => attempt(async () => draw(await call("lab.learn", { language, level, goal: goal.value }))), { kind: "primary" }),
      tracks.length ? h("h2", {}, "Начатые") : null,
      tracks.length ? rows(tracks, "", (track) => ({ title: `${LANGUAGES[track.language]}, ${LEVELS[track.level]}`, note: `${track.done} из 3` }), async ({ id }) => draw(await call("lab.track", { id }))) : null);
  }

  // `written` is what the person has typed: it survives a hint and a wrong answer.
  function draw(track, written = "") {
    const { id, lesson, plan, step, solved, finished, hint, solution, attempts } = track;
    const name = `${LANGUAGES[track.language]}, ${LEVELS[track.level]}`;
    const reply = area({ value: written, rows: 2, maxlength: 8000, class: "code-input", placeholder: "Что выведет код" });
    const result = place();
    const move = (kind) => attempt(async () => draw(await call("lab.step", { id, step: kind }), kind === "next" ? "" : reply.value));
    const last = attempts.at(-1);

    opened = id;
    replace(root,
      button("← Все курсы", () => attempt(load), { kind: "small ghost" }),
      h("p", { class: "hint" }, `${name} · занятие ${step + 1} из ${plan.length}: ${plan.join(" → ")}`),
      h("h2", {}, lesson.title), h("p", { class: "plain" }, lesson.explanation),
      h("div", { class: "card" }, h("p", { class: "plain task" }, lesson.task)),
      last ? h("div", { class: `notice${last.status === "correct" ? "" : " problem"}` }, h("p", {}, h("strong", {}, `${VERDICTS[last.status]}. `), last.explanation), last.recommendations && last.status !== "correct" ? h("p", {}, last.recommendations) : null,
        last.method === "ai_review" ? h("p", { class: "hint" }, "Это разбор модели: сам код не запускался.") : null) : null,
      hint && !solved ? h("p", { class: "notice" }, `Подсказка: ${hint}`) : null,
      solution && !solved ? h("p", { class: "notice" }, `Ответ: ${solution}`) : null,
      solved ? null : field("Твой ответ", reply),
      result,
      h("div", { class: "row" },
        solved ? null : button("Проверить", async () => {
          if (!reply.value.trim()) {
            reply.focus();
            return;
          }

          const next = await pay(result, "lab.answer", { id, text: reply.value });

          if (next && opened === id) draw(next, reply.value);
        }, { kind: "primary asks" }),
        solved || hint ? null : button("Подсказка", () => move("hint"), { kind: "ghost asks" }),
        solved || solution ? null : button("Показать ответ", () => move("solution"), { kind: "ghost asks" }),
        solved && step + 1 < plan.length ? button("Следующее занятие", () => move("next"), { kind: "primary" }) : null,
        finished ? h("p", {}, h("strong", {}, "Курс пройден.")) : null,
        h("span", { class: "spacer" }),
        button("Удалить курс", () => attempt(async () => {
          if (await removeItem("tracks", id, name)) await load();
        }), { kind: "ghost danger-text" })));
    lockAsks(root);
    reply.focus();
  }

  return { root, show: async () => {
    if (!root.childElementCount) await load();
  } };
}

function createTools({ onremoved }) {
  const wish = area({ placeholder: "Что он делает, что на входе и что на выходе. Например: цена по себестоимости и наценке, ввод 100 и 20 %, результат 120." });
  const result = place();
  const list = h("div", { class: "stack" });
  let kind = "html";

  async function load() {
    const { tools } = await call("lab.list");

    replace(list, tools.length ? tools.map((tool) => toolCard(tool, { title: tool.title, onremoved: () => {
      onremoved();
      return load();
    } })) : h("p", { class: "hint" }, "Готовые инструменты появятся здесь."));
  }

  return {
    root: h("div", { class: "stack lab-part" },
      h("p", { class: "hint" }, "Модель напишет программу одним файлом: без сети, установки и сторонних пакетов. Приложение её не запускает, а сохраняет туда, куда скажешь."),
      field("Вид", choices("Вид инструмента", KINDS, (value) => { kind = value; }, { value: kind })),
      field("Что нужно", wish),
      button("Сделать инструмент", async () => {
        if (!wish.value.trim()) {
          wish.focus();
          return;
        }
        if (await pay(result, "lab.tool", { kind, text: wish.value })) {
          wish.value = "";
          await attempt(load);
        }
      }, { kind: "primary asks" }), result, list),
    show: load
  };
}

export function createLabScreen() {
  const programs = createPrograms();
  // A program shows the tools made for it: without one of them it is read again.
  const parts = { programs, compare: createCompare(), lessons: createLessons(), tools: createTools({ onremoved: () => replace(programs.root) }) };
  let current = "programs";

  async function pick(name, params) {
    current = name;
    for (const [id, { root }] of Object.entries(parts)) root.hidden = id !== name;
    await parts[name].show(params);
  }

  const tabs = choices("Раздел лаборатории", [{ value: "programs", label: "Программы" }, { value: "compare", label: "Сравнить промпты" }, { value: "lessons", label: "Уроки" }, { value: "tools", label: "Инструменты" }], (name) => attempt(() => pick(name)), { value: current });
  const node = h("div", { class: "page" }, h("header", { class: "page-head" }, h("h1", {}, "Лаборатория")), tabs, Object.values(parts).map(({ root }) => root));

  on("busy", () => lockAsks(node));
  // An import may have brought something.
  on("lab", () => {
    for (const { root } of [parts.programs, parts.lessons]) replace(root);
  });

  return { node, async show({ idea } = {}) {
    if (idea) tabs.set("programs");
    await pick(idea ? "programs" : current, { idea });
  } };
}
