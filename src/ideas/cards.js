const CONFIG = require("../config");
const { localParts } = require("../utils/time");
const { systemRng } = require("../companion/rules");
const { TECHNIQUES } = require("./catalog");
const bank = require("./bank");
const { STATUS_NAMES, guessedLine, renderIdeaCard } = require("./render");
const { INGREDIENTS, drawSparks, formatSpark, formatTechnique } = require("./spark");
const { encodeSpark, looksLikeSparkCode } = require("./code");
const { CHAOS_LEVELS, DEFAULT_MODE, IDEA_MODES, SPARK_MODES, chaosLabel, clampChaos, modeById, profileFor, resolveMode } = require("./modes");
const { describeFrame, describeTaste } = require("./profile");
const { formatLocalIdea, localIdea } = require("./local");
const { createSeededRng, dailySeed } = require("./random");

// What the person sees: cards, lists and hints of the idea generator as plain text, and the parsing of what was typed.
// Nothing here knows about Telegram or asks the model, so the bot and the desktop application show the same texts.

const SHOWN_IDEAS = 10;

const PITCH_PREVIEW_CHARS = 140;

const BRAINSTORM_HINT = [
  "🧠 Мозговой штурм: напиши тему одним сообщением, и я возьму два приёма и выдам по несколько идей на каждый.",
  "Например: /brainstorm как собрать соседей во дворе.",
  "Нет темы? Жми «🎲 Искра»."
].join("\n");

const EMPTY_BANK = "В банке пока пусто. Придумаем что-нибудь: /idea или «🎲 Искра», а понравившееся попроси сохранить.";

const BANK_FOOTER = [
  "🆕 новая · 🔍 в работе · ✅ готово · 💤 отложена",
  "Найти: /ideas слово. Только одного статуса: /ideas в работе. Открыть: /ideas show код. Удалить: /ideas del код. Сменить статус или текст — попроси меня в разговоре.",
  ...(CONFIG.AI_LAB_ENABLED ? ["В лабораторию: /lab код — три варианта программы из идеи."] : [])
].join("\n");

// Statuses as people read and type them (/status, /ideas). Each name also parses back as a filter.
const STATUS_WORDS = [
  ["в работе", "exploring"], ["новые", "new"], ["готово", "done"], ["готовые", "done"], ["отложены", "parked"], ["отложенные", "parked"],
  ...bank.IDEA_STATUSES.map((status) => [status, status])
];

// "/ideas [статус] [слова] [страница]": a leading status word filters, a trailing number is the page (so "/ideas 2"
// and "/ideas 2026" are pages, not searches), the words between are a search as before.
function parseIdeasArgument(argument) {
  let rest = String(argument || "").trim();
  const lower = rest.toLowerCase();
  const filter = STATUS_WORDS.find(([word]) => lower === word || lower.startsWith(`${word} `));

  if (filter) {
    rest = rest.slice(filter[0].length).trim();
  }

  const words = rest.split(/\s+/).filter(Boolean);
  const page = words.length && /^\d{1,6}$/.test(words.at(-1)) ? Math.max(1, Number(words.pop())) : 1;

  return { status: filter ? filter[1] : null, query: words.join(" "), page };
}

// The command that shows this list again on another page: what "Дальше" and "Первая" print.
function ideasCommand({ status, query }, page = 1) {
  return ["/ideas", status ? STATUS_NAMES[status] : null, query || null, page > 1 ? page : null].filter(Boolean).join(" ");
}

const STATUS_LABELS = { new: "новая", exploring: "в работе", done: "готово", parked: "отложена" };

// "/ideas export": the bank of this chat as a Markdown file, newest first.
function renderIdeasMarkdown(ideas, date) {
  return [`# Банк идей`, "", `Выгружено: ${date}. Идей: ${ideas.length}.`, ...ideas.flatMap((idea) => [
    "",
    `## ${idea.title}`,
    "",
    `- Статус: ${STATUS_LABELS[idea.status] || idea.status}`,
    `- Код: ${idea.id}`,
    `- Сохранена: ${idea.saved}`,
    "",
    idea.pitch,
    ...(idea.next_step ? ["", `Шаг: ${idea.next_step}`] : []),
    ...(idea.tags.length ? ["", `Теги: ${idea.tags.map((tag) => `#${tag}`).join(" ")}`] : [])
  ]), ""].join("\n");
}

// Today's date for file names: by BOT_TIMEZONE when it is set, otherwise UTC.
function dateStamp(now = Date.now()) {
  return CONFIG.BOT_TIMEZONE ? localParts(now, CONFIG.BOT_TIMEZONE).date : new Date(now).toISOString().slice(0, 10);
}

function renderTechniques() {
  return [
    "🛠 Приёмы, которыми я придумываю идеи:",
    "",
    ...TECHNIQUES.map((technique, index) => `${index + 1}. ${technique.name} — ${technique.how}`),
    "",
    "Назови приём в сообщении («примени аналогию») или просто назови тему: приём я подберу сам. А «🎲 Искра» выберет случайный."
  ].join("\n");
}

// Shown under the card only where the model can really change part of a spark: the ideas character with its functions.
const REROLL_HINT = "Не зацепило? Скажи «поменяй поворот» или «добавь, для кого», и я перекину только это. Или жми «🎲 Искра» ещё раз.";

const SPARK_FAILED = "Искра не загорелась. Попробуй ещё раз или просто назови тему.";

// The first line of the card: "🎲 Искра" for the usual spark, the mode's name otherwise, and the chaos level when it
// differs from the mode's own.
function cardHeading(mode = DEFAULT_MODE, chaos = mode.chaos) {
  const base = mode.id === DEFAULT_MODE.id ? "🎲 Искра" : `${mode.emoji} ${mode.label}`;

  return chaos === mode.chaos ? base : `${base} · ${chaosLabel(chaos)}`;
}

// The code line has no "Название: значение" shape on purpose: it is not an ingredient and the model does not get it.
function renderSparkCard(spark, technique, { rerollHint = false, mode, chaos, code } = {}) {
  return [
    cardHeading(mode, chaos),
    formatSpark(spark),
    "",
    formatTechnique(technique),
    ...(code ? ["", `🔑 Код искры ${code} — открыть снова или переслать другу командой /spark ${code}`] : []),
    ...(rerollHint ? ["", REROLL_HINT] : [])
  ].join("\n");
}

// A spark of the catalog always has a code; a broken catalog only loses the code line, never the card.
function sparkCodeOf(spark, technique) {
  try {
    return encodeSpark(spark, technique);
  } catch {
    return null;
  }
}

function sameSpark(a, b) {
  return Boolean(a && b) && INGREDIENTS.every((name) => a[name] === b[name]);
}

// The first words of /spark may ask for a shape (as the buttons of the website do), a mode ("бизнес", "безумно", see
// src/ideas/modes.js) and a chaos level ("хаос=2"), in any order; everything after them is the topic. Only these exact
// words count ("конкретный план" stays a topic), and /idea has no such words: any word there is a topic.
const SHAPE_WORDS = { проще: "minimal", свободнее: "minimal", конкретнее: "maximal" };

const CHAOS_WORD = /^(?:хаос|chaos)=([0-9]+)$/i;

// An argument that is exactly a spark code (src/ideas/code.js) is that spark; an old eight-character code is
// recognised too, only to say that it is outdated.
function parseSparkArgument(argument) {
  const text = String(argument || "").trim();

  if (looksLikeSparkCode(text)) {
    return { code: text, shape: undefined, mode: undefined, chaos: undefined, topic: "" };
  }

  const words = text.split(/\s+/).filter(Boolean);
  const parsed = { shape: undefined, mode: undefined, chaos: undefined };

  while (words.length) {
    const word = words[0].toLowerCase();
    const chaos = word.match(CHAOS_WORD);

    if (!parsed.shape && SHAPE_WORDS[word]) {
      parsed.shape = SHAPE_WORDS[word];
    } else if (!parsed.mode && resolveMode(word)) {
      parsed.mode = resolveMode(word).id;
    } else if (parsed.chaos === undefined && chaos) {
      parsed.chaos = clampChaos(Number(chaos[1]));
    } else {
      break;
    }

    words.shift();
  }

  return { ...parsed, topic: words.join(" ") };
}

const SPARK_CODE_REFUSALS = {
  spark_code_outdated: "Этот код искры от прежней версии бота: такой искры больше нет. Брось новую: /spark.",
  spark_code_invalid: "Код искры не подошёл: проверь, что он скопирован целиком. Новая искра: /spark."
};

// The daily spark (/daily): a card without AI; the ideas come only when the person presses the button. `forgotten` is an
// idea of the bank to come back to (bank.forgottenFor), or null.
function renderDailyCard(spark, technique, forgotten = null) {
  return [
    "☀️ Искра дня",
    formatSpark(spark),
    "",
    formatTechnique(technique),
    ...(forgotten ? [
      "",
      `🕰 Идея ждёт уже ${forgotten.days} дн.: «${forgotten.title}»`,
      forgotten.next_step ? `Шаг: ${forgotten.next_step}` : null,
      `Открыть: /ideas show ${forgotten.id}`
    ] : []),
    "",
    `Идеи к ${forgotten ? "искре" : "ней"} — по кнопке. Выключить: /daily off.`
  ].filter((line) => line !== null).join("\n");
}

// The sketch of a spark without the model (src/ideas/local.js); also what the person gets after the apology when the
// model fails. systemRng: a sketch is a fresh draw each time.
function localSketch(spark, technique, { rng = systemRng, frame = {}, mode, topic } = {}) {
  return formatLocalIdea(localIdea(spark, technique, rng, { frame, topic, format: mode?.format || frame.format }));
}

// /modes: every mode and chaos level with what it does, so nobody has to read the code to use them.
function renderModes() {
  return [
    "🎛 Режимы искры. Пиши слово после /spark, например /spark бизнес или /spark безумно кофейня.",
    "",
    ...SPARK_MODES.map((mode) => `${mode.emoji} ${mode.label} — ${mode.aliases[0]}: ${mode.description}.`),
    "",
    "Хаос (смелость сочетаний) — добавь хаос=0…3, например /spark хаос=2:",
    ...CHAOS_LEVELS.map(({ level, label, hint }) => `${level} — ${label}: ${hint}.`),
    "",
    "Работа с готовыми идеями:",
    ...IDEA_MODES.map((entry) => `${entry.emoji} ${entry.label} — ${entry.usage}: ${entry.description}.`),
    "",
    "У каждой искры есть код: /spark код открывает её снова, хоть через месяц."
  ].join("\n");
}

// "/challenge": one spark for everybody today, drawn from a seed of the date (src/ideas/random.js), with a task.
const CHALLENGE_TASKS = [
  "придумай за 10 минут пять идей и выбери одну, которую можно проверить сегодня",
  "найди идею, которая не требует ни копейки",
  "придумай идею, понятную бабушке с первого предложения",
  "сделай самую безумную идею дня, но с реальным первым шагом",
  "придумай идею, которой ты сам воспользовался бы на этой неделе",
  "найди идею, где выпавшее ограничение становится главным преимуществом",
  "придумай идею для человека, который тебе совсем не похож"
];

function drawChallenge(now = Date.now()) {
  const seed = dailySeed(now, CONFIG.BOT_TIMEZONE || "UTC");
  const rng = createSeededRng(`challenge|${seed}`);
  const profile = profileFor(modeById("normal"), 2);
  const drawn = drawSparks(rng, { pools: profile.pools, weights: profile.weights, candidates: profile.candidates });
  const task = CHALLENGE_TASKS[rng.int(0, CHALLENGE_TASKS.length - 1)];

  return { seed, spark: drawn.sparks[0], technique: drawn.technique, task };
}

function renderChallenge({ spark, technique, task }) {
  return [
    "🏆 Челлендж дня: одна искра на всех сегодня",
    formatSpark(spark),
    "",
    formatTechnique(technique),
    "",
    `Задание: ${task}.`,
    "Пришли свой ответ: /challenge твоя идея — я оценю её по заданию и подскажу, как усилить."
  ].join("\n");
}

// "/ideas history код": the versions of an idea, newest first.
function renderHistory({ idea, versions }) {
  return [
    `🧬 История идеи ${idea.id} · ${idea.title}`,
    "",
    ...versions.map((version) => [
      `${version.current ? "▶️ сейчас" : "•"} версия ${version.rev}${version.note ? ` (${version.note})` : ""}: ${version.title}`,
      `   ${version.pitch}`
    ].join("\n")),
    "",
    versions.length > 1
      ? `Вернуть прежнюю: /ideas revert ${idea.id} номер. Текущая при этом тоже сохранится в истории.`
      : "Других версий пока нет: они появляются, когда идею улучшают (/evolve код) или меняют в разговоре."
  ].join("\n");
}

// `result` is a page of bank.listIdeas(); `bankTotal` counts the whole bank, so that a status without ideas can be told
// from an empty bank. `reminders` maps an idea code to the time of its nearest reminder.
function renderIdeas(result, { query = "", status = null, page = 1, bankTotal = result.total, reminders = {} } = {}) {
  const { total, matched, ideas } = result;
  const name = status ? STATUS_NAMES[status] : "";

  if (!bankTotal) {
    return EMPTY_BANK;
  }

  if (!total) {
    return `Идей со статусом «${name}» нет. Всего идей: ${bankTotal}. Показать все: /ideas`;
  }

  if (!matched) {
    return `По запросу «${query}»${name ? ` (${name})` : ""} ничего не нашлось. Всего идей: ${total}. Показать все: /ideas`;
  }

  const pages = Math.ceil(matched / SHOWN_IDEAS);

  if (!ideas.length) {
    return `На странице ${page} ничего нет: всего страниц ${pages}. Первая: ${ideasCommand({ status, query })}`;
  }

  const pageNote = page > 1 ? ` · страница ${page} из ${pages}` : "";
  const header = query
    ? `📚 Нашлось ${matched} из ${total}${name ? ` (${name})` : ""}${pageNote}:`
    : `📚 Твои идеи${name ? ` — ${name}` : ""} (${total})${pageNote}:`;
  const from = (page - 1) * SHOWN_IDEAS + 1;
  const items = ideas.map((idea) => renderIdeaCard(idea, {
    reminder: reminders[idea.id], timeZone: CONFIG.BOT_TIMEZONE, pitchLimit: PITCH_PREVIEW_CHARS
  }));

  return [
    header,
    guessedLine(result.guessed),
    "",
    items.join("\n\n"),
    result.has_more ? `\nПоказаны ${from}–${from + ideas.length - 1} из ${matched}. Дальше: ${ideasCommand({ status, query }, page + 1)}` : null,
    "",
    BANK_FOOTER
  ].filter((line) => line !== null).join("\n");
}

function renderFrame(frame) {
  const parts = describeFrame(frame);

  return [
    parts.length ? "🧩 Твои рамки: под них подбираются искры и идеи." : "🧩 Рамок пока нет: искры берутся из всего каталога.",
    ...parts.map((part) => `• ${part}`),
    "",
    "Выбери готовые или напиши свои, например: /frame вечер даром android навыки Python, рисую",
    "Слова: вечер, выходные, неспешно · даром, деньги · windows, android · бизнес, контент, пет-проект, подарок, учёба.",
    "На челлендж дня, искры по коду и сайт рамки не действуют."
  ].join("\n");
}

function renderTaste(taste) {
  const { more, less, signals } = describeTaste(taste);

  if (!signals) {
    return "👍 Я пока не знаю твой вкус. Жми 👍 и 👎 под искрами, и я буду чаще бросать похожее на то, что понравилось.";
  }

  return [
    `👍 Твой вкус, учтено оценок: ${signals}`,
    more.length ? `Чаще: ${more.join(", ")}` : null,
    less.length ? `Реже: ${less.join(", ")}` : null,
    more.length || less.length ? null : "Явных предпочтений пока не видно: нужно хотя бы две похожие оценки.",
    "",
    "Ничего не исчезает совсем, а каждая пятая искра идёт без учёта вкуса, чтобы оставались сюрпризы.",
    "Забыть вкус: /taste сброс"
  ].filter((line) => line !== null).join("\n");
}

module.exports = {
  SHOWN_IDEAS,
  BRAINSTORM_HINT,
  EMPTY_BANK,
  parseIdeasArgument,
  renderIdeasMarkdown,
  dateStamp,
  renderTechniques,
  SPARK_FAILED,
  renderSparkCard,
  sparkCodeOf,
  sameSpark,
  parseSparkArgument,
  SPARK_CODE_REFUSALS,
  renderDailyCard,
  localSketch,
  renderModes,
  drawChallenge,
  renderChallenge,
  renderHistory,
  renderIdeas,
  renderFrame,
  renderTaste,
  REROLL_HINT
};
