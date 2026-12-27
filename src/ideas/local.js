// "Искра без AI": a local algorithm that turns a spark into an idea sketch, with no model, no network and no cost. It
// is honest about what it is: a scaffold for thinking (what to combine, which questions to ask, a first step, a cheap
// check, the main risk), not a finished idea. It also stands in for the model when the provider fails, so a spark is
// never answered with an error alone. The same module fills the "Идея → проект" templates (/plan, /spec, /mvp,
// /project) when the model is unavailable.
//
// Every choice goes through the injected rng: a seeded one (src/ideas/random.js) gives the same sketch again. Tags and
// the person's frame change the lists that are drawn from, never the number of draws.

const { shapeOf } = require("./spark");
const { OPPOSITES, tagsOf } = require("./tags");
const { FRAMES, describeFrame, frameTags } = require("./frames");

// Questions that apply a technique to the drawn area; {domain} becomes the area. Three per technique of the catalog
// (tests/unit/ideas-local.test.js checks that every technique has them).
const TECHNIQUE_QUESTIONS = {
  scamper: [
    "Что в «{domain}» можно заменить на противоположное?",
    "С чем «{domain}» можно объединить, чтобы стало вдвое полезнее?",
    "Что из «{domain}» можно убрать совсем, и никто не заметит потери?"
  ],
  reverse: [
    "Как сделать «{domain}» максимально неудобным? Переверни каждый пункт.",
    "Что гарантированно отпугнёт людей от «{domain}»? Сделай наоборот.",
    "Каким был бы худший первый день в «{domain}», и из чего он состоит?"
  ],
  what_if: [
    "Что если «{domain}» станет бесплатным?",
    "Что если «{domain}» запретят на месяц: чем люди его заменят?",
    "Что если всё в «{domain}» будет происходить в десять раз быстрее?"
  ],
  random_word: [
    "Возьми первое слово, которое видишь вокруг, и свяжи его с «{domain}».",
    "Какое действие из этого слова можно перенести в «{domain}»?",
    "Какое чувство вызывает это слово, и где его не хватает в «{domain}»?"
  ],
  analogy: [
    "Как похожую задачу решает природа: муравейник, улей, река?",
    "Как это устроено в аэропорту или театре, и что перенести в «{domain}»?",
    "Какая отрасль уже решила эту проблему, и какой у неё главный принцип?"
  ],
  six_hats: [
    "Факты: что точно известно про «{domain}» и чего не хватает?",
    "Чувства и риски: что раздражает людей в «{domain}» и что может пойти не так?",
    "Выгоды и порядок: кто выиграет первым и какой шаг сделать сегодня?"
  ],
  crazy_eights: [
    "Набросай восемь вариантов для «{domain}» за восемь минут, не оценивая.",
    "Какой вариант из восьми самый странный, и что в нём здравого?",
    "Скрести пятый и восьмой варианты: что получилось?"
  ],
  jobs: [
    "Какую работу человек на самом деле хочет сделать в «{domain}»?",
    "Чем он «нанимает» для этой работы сейчас, и что в этом плохо?",
    "Как выглядел бы результат, если бы работа делалась сама?"
  ],
  extreme_limits: [
    "Как сделать это для «{domain}» за сто рублей?",
    "А за один час и силами одного человека?",
    "Что останется, если убрать всё, кроме самого главного?"
  ],
  extreme_users: [
    "Как это выглядит в «{domain}» для шестилетнего ребёнка?",
    "А для восьмидесятилетнего человека без смартфона?",
    "А для профи, который делает это каждый день?"
  ],
  mashup: [
    "Скрести «{domain}» с самой далёкой областью, которая приходит в голову.",
    "Что полезного получилось на стыке, а что просто смешного?",
    "Кому этот гибрид нужен уже завтра?"
  ],
  five_whys: [
    "Зачем людям вообще «{domain}»? Спроси «почему» пять раз подряд.",
    "Какая причина оказалась самой глубокой?",
    "Какая идея лечит эту причину, а не симптом?"
  ],
  subtraction: [
    "Какая часть «{domain}» кажется обязательной, и что будет, если её убрать?",
    "Что в «{domain}» люди делают по привычке, а не по нужде?",
    "Чем заменить убранное так, чтобы стало проще, а не беднее?"
  ],
  day_in_life: [
    "В какой час дня человек сталкивается с «{domain}» и в каком он настроении?",
    "Где в этом дне ожидание, лишний шаг или неловкость?",
    "Какой одной минуте этого дня идея помогла бы сильнее всего?"
  ],
  pre_mortem: [
    "Прошёл год, затея вокруг «{domain}» провалилась. Почему?",
    "Какая из причин самая вероятная?",
    "Что изменить сегодня, чтобы она не случилась?"
  ],
  time_machine: [
    "Как обходились с «{domain}» сто лет назад?",
    "Что в «{domain}» станет очевидным через двадцать лет?",
    "Что из прошлого и будущего можно соединить уже сейчас?"
  ],
  borrowed_role: [
    "Что сделал бы с «{domain}» пожарный в первую минуту?",
    "Как бы это организовал повар на полной кухне?",
    "Чей из этих подходов легче всего перенести?"
  ],
  split_parts: [
    "Из каких частей состоит «{domain}»: кто, что, где, когда?",
    "Какую часть никто никогда не меняет?",
    "Что получится, если заменить только её?"
  ],
  how_might_we: [
    "Как бы нам сделать «{domain}» приятнее для того, кто этим занят?",
    "Как бы нам решить это вдвое дешевле?",
    "Как бы нам сделать так, чтобы об этом захотелось рассказать?"
  ],
  first_minute: [
    "Что человек увидит в первые десять секунд про «{domain}»?",
    "Что он сделает сам без объяснений?",
    "Что получит к концу первой минуты, чтобы захотеть вернуться?"
  ]
};

// Hints with the tags of src/ideas/tags.js. A hint that pulls against the spark or the person's frame is left out, one
// that shares a tag is twice as likely; an untagged one fits anything.
const hint = (text, ...tags) => ({ text, tags });

const FIRST_STEPS = [
  hint("набросать на бумаге три версии и обвести одну"),
  hint("спросить двух знакомых, болит ли у них эта проблема", "вместе"),
  hint("поискать, делает ли кто-то уже похожее, и записать отличия"),
  hint("нарисовать первый экран или первую встречу с человеком"),
  hint("записать одной фразой, что человек получит за первую минуту"),
  hint("прикинуть, во сколько обойдётся самая дешёвая проверка", "дело"),
  hint("составить список из пяти людей, кому показать первыми", "вместе"),
  hint("придумать название и проверить, понятно ли оно без объяснений"),
  hint("собрать набросок из трёх экранов в любом бесплатном редакторе", "цифра", "даром"),
  hint("разложить на столе всё, что понадобится, и записать, чего не хватает", "руками"),
  hint("записать правила в три строки и сыграть один раз самому", "игра"),
  hint("выписать, что можно взять бесплатно или одолжить", "даром"),
  hint("поставить таймер и сделать самый корявый вариант из возможных", "быстро"),
  hint("выбрать день недели для этого дела и внести его в календарь", "долго"),
  hint("вспомнить одного человека, которому это нужно, и описать его день", "забота"),
  hint("сделать черновик и пока никому его не показывать", "одному")
];

const CHEAP_CHECKS = [
  hint("объявление в чате дома или района и подсчёт откликов", "вместе"),
  hint("страница-заглушка с кнопкой «хочу» и счётчиком нажатий", "цифра", "дело"),
  hint("бумажный прототип на трёх людях из аудитории", "руками"),
  hint("пробный запуск вручную для пяти друзей", "вместе"),
  hint("опрос из трёх вопросов в своём канале или чате", "цифра"),
  hint("сделать один раз вживую и посмотреть, придут ли", "руками"),
  hint("предзаказ за символическую сумму", "дело"),
  hint("минутное видео с демонстрацией и вопрос «вам надо?»", "цифра"),
  hint("предложить одному соседу обмен вместо денег", "даром", "вместе"),
  hint("один раунд с двумя друзьями: попросят ли второй", "игра"),
  hint("воспользоваться самому три раза и записать, где захотелось бросить", "одному"),
  hint("дать тому, для кого это делается, и молча смотреть, где он запнётся", "забота")
];

const RISKS = [
  hint("интерес есть, а платить или тратить время не готовы", "дело"),
  hint("суть трудно объяснить за десять секунд"),
  hint("всё держится на одном человеке и выгорит вместе с ним", "одному"),
  hint("похожее уже есть, и отличие неочевидно"),
  hint("первым пользователям нужен сразу готовый результат"),
  hint("правила, разрешения или безопасность окажутся сложнее, чем кажется"),
  hint("нужных людей мало, и до них трудно дотянуться", "вместе"),
  hint("делать весело, а поддерживать скучно", "игра"),
  hint("запал пройдёт раньше, чем появится результат", "долго"),
  hint("за такой срок выйдет половина, а половину не покажешь", "быстро"),
  hint("бесплатное перестанет быть бесплатным, как только станет больше людей", "даром"),
  hint("деньги уйдут раньше, чем придут первые отзывы", "затраты"),
  hint("техника подведёт в самый нужный момент", "цифра"),
  hint("ручной работы окажется больше, чем кажется", "руками"),
  hint("помощь покажется навязчивой", "забота")
];

// Working titles by the ingredient they lean on, phrased so that the grammatical case of a value does not matter.
const TITLES = {
  domain2: ["{domain} × {value}", "{domain} + {value}", "{domain} и {value} под одной крышей"],
  twist: ["{domain} × {value}", "{domain}: {value}", "{domain}, версия «{value}»"],
  problem: ["{domain} против «{value}»", "{domain}: ответ на «{value}»"],
  constraint: ["{domain}: {value}", "{domain} с условием «{value}»"],
  audience: ["{value} и {domain}", "{domain}. Для кого: {value}"],
  resource: ["{domain} + {value}", "{domain} из того, что есть: {value}"],
  level: ["{domain}: {value}", "{domain} в масштабе «{value}»"]
};

// What each shape of SPARK_SHAPES is about: the ingredients its title may lean on and where to start thinking.
const SHAPES = {
  classic: { accents: ["twist", "constraint"], lens: "Сначала выполни условие, потом примени ход: так видно, что из чего выросло." },
  audience_twist: { accents: ["audience", "twist"], lens: "Представь одного человека из этой аудитории и расскажи ему ход одной фразой." },
  audience_constraint: { accents: ["audience", "constraint"], lens: "Проверь, условие мешает этим людям или, наоборот, помогает: второе и есть идея." },
  minimal: { accents: ["twist"], lens: "Условий мало, поэтому придумай три непохожие версии и только потом выбирай." },
  maximal: { accents: ["twist", "audience"], lens: "Условий много: реши, какое главное, остальные пусть его поддерживают." },
  problem_twist: { accents: ["problem", "twist"], lens: "Начни с боли: вспомни последний раз, когда она случилась, и примени ход к этому случаю." },
  problem_audience: { accents: ["problem", "audience"], lens: "Опиши, как эти люди справляются с болью сейчас. Твоя идея соревнуется именно с этим." },
  resourceful: { accents: ["resource", "constraint"], lens: "Иди от того, что под рукой: что из этого можно сделать уже сегодня?" },
  cross: { accents: ["domain2", "twist"], lens: "Найди, что в этих мирах делают одинаково, и поменяй местами то, что делают по-разному." },
  builder: { accents: ["resource", "level"], lens: "Сначала прикинь, что помещается в масштаб, и только потом добавляй желания." }
};

// What a format changes: the line of the sketch, whom to ask, whom to show and how to tell that it works.
const FORMATS = {
  бизнес: {
    focus: "Деньги: реши, кто платит, за что и когда, до первой закупки.",
    metric: "сколько людей заплатили или оставили предзаказ"
  },
  контент: {
    focus: "Выпуски: назови площадку, рубрику и темы первых трёх выпусков.",
    ask: "посмотреть пять похожих выпусков и записать, где захотелось закрыть",
    metric: "сколько людей дошли до конца и попросили продолжение"
  },
  пет: {
    focus: "Для себя: что тебе самому захочется открыть через месяц и чему ты научишься?",
    ask: "вспомнить три случая, когда этого не хватало тебе самому, и записать их",
    show: "попробовать её самому",
    metric: "сколько раз ты сам этим воспользовался"
  },
  подарок: {
    focus: "Адресат: что этот человек любит, но никогда не купит себе сам?",
    ask: "записать три вещи, о которых этот человек говорил в последнее время",
    show: "проверить её на ком-то, кто умеет хранить секреты",
    metric: "пользуется ли человек подарком через неделю"
  },
  учёба: {
    focus: "Навык: назови одной фразой, что ты сможешь делать после этого без подсказок.",
    ask: "выписать пять вопросов, на которые ты пока не можешь ответить",
    show: "попробовать её на одной теме",
    metric: "можешь ли ты объяснить тему другому без подсказок"
  }
};

const CHECK_TERMS = { вечер: "сегодня же", выходные: "за выходные" };
const TOPIC_CHARS = 100;

const AREAS = new Set(["domain", "domain2"]);

function pickFrom(list, rng) {
  return list[rng.int(0, list.length - 1)];
}

function capitalize(text) {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

const oppositesOf = (tag) => OPPOSITES.filter((pair) => pair.includes(tag)).map(([a, b]) => (a === tag ? b : a));

// The tags hints are chosen by. An area only attracts hints: a café is "руками", and a web page still suits it.
function moodOf(spark, frame, format) {
  const { drop, favor } = frameTags({ ...frame, format });

  for (const [name, value] of Object.entries(spark)) {
    for (const tag of tagsOf(value)) {
      favor.add(tag);
      if (!AREAS.has(name)) oppositesOf(tag).forEach((opposite) => drop.add(opposite));
    }
  }

  return { drop, favor };
}

function pickHint(list, { drop, favor }, rng) {
  const allowed = list.filter(({ tags }) => !tags.some((tag) => drop.has(tag)));
  const fitting = allowed.length ? allowed : list;

  return pickFrom(fitting.flatMap((entry) => (entry.tags.some((tag) => favor.has(tag)) ? [entry, entry] : [entry])), rng).text;
}

// A working title. Plain on purpose rather than pretending to be clever.
function sketchTitle(spark, rng) {
  const accents = (SHAPES[shapeOf(spark)]?.accents || Object.keys(TITLES)).filter((name) => spark[name]);
  const titles = accents.flatMap((name) => TITLES[name].map((template) => [template, spark[name]]));
  const [template, value] = pickFrom(titles.length ? titles : [["{domain}", ""]], rng);

  return capitalize(template.split("{domain}").join(spark.domain).split("{value}").join(value));
}

// One sentence per ingredient, phrased so that the grammatical case of a pool value does not matter.
function sketchLines(spark) {
  const lines = [
    spark.domain2
      ? `Скрестить «${spark.domain}» и «${spark.domain2}»: взять из каждого по одному сильному свойству.`
      : `Область: «${spark.domain}».`
  ];

  if (spark.problem) lines.push(`Боль, которую лечим: ${spark.problem}.`);
  if (spark.twist) lines.push(`Ход: ${spark.twist}.`);
  if (spark.constraint) lines.push(`Жёсткое условие: ${spark.constraint}.`);
  if (spark.resource) lines.push(`Строим из того, что есть: ${spark.resource}.`);
  if (spark.audience) lines.push(`Для кого: ${spark.audience}.`);
  if (spark.level) lines.push(`Масштаб: ${spark.level}.`);

  return lines;
}

// Where the spark argues with itself or with the person's frame. Said aloud: a contradiction is a place to decide.
function sketchWarnings(spark, frame) {
  const { drop } = frameTags(frame);
  const values = Object.entries(spark).filter(([name]) => !AREAS.has(name)).map(([, value]) => value);
  const warnings = values.filter((value) => [...tagsOf(value)].some((tag) => drop.has(tag)))
    .map((value) => `«${value}» не помещается в твои рамки: возьми уменьшенную версию или перебрось эту часть.`);

  for (const [index, first] of values.entries()) {
    const against = new Set([...tagsOf(first)].flatMap(oppositesOf));
    const second = values.slice(index + 1).find((value) => [...tagsOf(value)].some((tag) => against.has(tag)));

    if (second) warnings.push(`«${first}» и «${second}» тянут в разные стороны: реши, что главнее.`);
  }

  return warnings;
}

// The sketch as data; formatLocalIdea turns it into a message. Four rng calls, always in the same order. `frame` is the
// person's (/frame), `format` the one of the mode, which wins; the website has neither a person nor a topic.
function localIdea(spark, technique, rng, { frame = {}, format = frame.format, topic = "" } = {}) {
  const questions = (TECHNIQUE_QUESTIONS[technique?.id] || TECHNIQUE_QUESTIONS.what_if)
    .map((question) => question.split("{domain}").join(spark.domain));
  const mood = moodOf(spark, frame, format);
  const subject = topic.replace(/\s+/g, " ").trim().slice(0, TOPIC_CHARS);
  const framed = describeFrame(frame.format ? { ...frame, format } : frame);

  return {
    title: sketchTitle(spark, rng),
    lines: [...(subject ? [`Тема: «${subject}». Привяжи к ней всё, что ниже.`] : []), ...sketchLines(spark)],
    frame: framed,
    lens: SHAPES[shapeOf(spark)]?.lens || null,
    focus: FORMATS[format]?.focus || null,
    warnings: sketchWarnings(spark, frame),
    technique: technique?.name || "Что если",
    questions,
    firstStep: pickHint(FIRST_STEPS, mood, rng),
    checkTerm: CHECK_TERMS[frame.time] || "за неделю",
    check: pickHint(CHEAP_CHECKS, mood, rng),
    risk: pickHint(RISKS, mood, rng)
  };
}

function formatLocalIdea(sketch, { heading = "📦 Набросок без AI" } = {}) {
  return [
    `${heading}: ${sketch.title}`,
    "",
    ...sketch.lines,
    ...(sketch.frame.length ? [`Твои рамки: ${sketch.frame.join("; ")}.`] : []),
    ...sketch.warnings.map((warning) => `⚠️ ${warning}`),
    "",
    ...(sketch.lens ? [`С чего начать: ${sketch.lens}`] : []),
    ...(sketch.focus ? [sketch.focus] : []),
    ...(sketch.lens || sketch.focus ? [""] : []),
    `Вопросы по приёму «${sketch.technique}»:`,
    ...sketch.questions.map((question, index) => `${index + 1}. ${question}`),
    "",
    `Первый шаг на 15 минут: ${sketch.firstStep}.`,
    `Дешёвая проверка ${sketch.checkTerm}: ${sketch.check}.`,
    `Главный риск: ${sketch.risk}.`,
    "",
    "Это заготовка для мысли, собранная алгоритмом, а не готовая идея: дорисуй её сам или попроси меня развить."
  ].join("\n");
}

// --- "Идея → проект" without a model: honest templates filled with the idea's own words. ---

const PROJECT_KINDS = {
  plan: { heading: "📋 План реализации", ask: "Построй пошаговый план реализации: 5–7 шагов от сегодняшнего дня до первой проверки на людях, у каждого шага срок и результат, который можно потрогать." },
  spec: { heading: "📐 Техническое задание", ask: "Составь короткое техническое задание: цель; пользователи; три ключевых сценария; функции MVP (не больше трёх); что не входит в MVP; нефункциональные требования; данные; критерии готовности; риски и как их проверить дешевле, чем строить." },
  mvp: { heading: "🚀 MVP-план", ask: "Составь MVP-план на три недели: ядро (одна функция), что делаем вручную, что автоматизируем, одна метрика успеха и правило решения «продолжать / менять / закрыть»." },
  project: { heading: "🏗 Идея → проект", ask: "Преврати идею в проект: краткое ТЗ (цель, пользователи, сценарии, функции MVP), архитектура одним абзацем (компоненты и как связаны), стек одной строкой, список задач на первые две недели в порядке выполнения." }
};

function ideaLine(idea) {
  return `«${idea.title}»${idea.pitch ? ` (${idea.pitch})` : ""}`;
}

// How the time of the frame stretches the templates: the terms of the plan and of the MVP, and for how many people the
// first version is made.
const PACES = {
  обычно: { plan: ["Сегодня", "За три дня", "За неделю", "За две недели", "Через месяц"], mvp: ["Неделя 1", "Неделя 2", "Неделя 3"], people: "пяти человек" },
  вечер: {
    plan: ["Первые 15 минут", "Следующие полчаса", "Следующий час", "Последний час", "Завтра"],
    mvp: ["Первый час", "Второй час", "Последние полчаса"],
    people: "одного человека",
    ask: "написать двум знакомым из аудитории и записать их слова, а не свои догадки"
  },
  выходные: {
    plan: ["Пятница вечером", "Суббота утром", "Суббота днём", "Воскресенье", "Через неделю"],
    mvp: ["Суббота", "Воскресенье до обеда", "Воскресенье вечером"],
    people: "двух человек",
    ask: "поговорить с двумя людьми из аудитории и записать их слова, а не свои догадки"
  },
  неспешно: {
    plan: ["На этой неделе", "За первый месяц", "За второй месяц", "За третий месяц", "Через полгода"],
    mvp: ["Месяц 1", "Месяц 2", "Месяц 3"],
    people: "пяти человек"
  }
};

const BUDGETS = {
  обычно: "Бюджет: начать без вложений; любая трата — только после того, как ручная версия кому-то понадобилась.",
  даром: "Бюджет: ноль. Только бесплатные сервисы и то, что уже есть; понадобились деньги — сначала упрости.",
  деньги: "Бюджет: [потолок, который не жалко потерять]; до первой проверки — не больше трети."
};

const paceOf = (frame) => PACES[frame.time] || PACES.обычно;

function localPlan(idea, frame) {
  const pace = paceOf(frame);
  const format = FORMATS[frame.format] || {};
  const steps = [
    `записать одной фразой, какую проблему решает ${ideaLine(idea)} и для кого.`,
    `${format.ask || pace.ask || "поговорить с пятью людьми из аудитории и записать их слова, а не свои догадки"}.`,
    `собрать самую дешёвую проверку${idea.next_step ? ` (ближайший шаг из банка: ${idea.next_step})` : ""} и ${format.show || "показать её этим людям"}.`,
    "оставить одну главную функцию, остальное вычеркнуть; сделать её вручную или на коленке.",
    format.metric
      ? `проверить, ${format.metric}. Не радует — менять идею, а не оформление.`
      : "посчитать, сколько людей вернулось сами. Меньше трети — менять идею, а не рекламу."
  ];

  return steps.map((step, index) => `${index + 1}. ${pace.plan[index]}: ${step}`);
}

function localSpec(idea, frame) {
  const metric = FORMATS[frame.format]?.metric;
  const platform = frame.platform && FRAMES.platform.options[frame.platform].label;

  return [
    `Цель: ${ideaLine(idea)}.`,
    "Пользователи: [кто именно, одним предложением; чем они пользуются сейчас вместо этого].",
    "Сценарии: 1) человек впервые узнаёт и пробует; 2) получает результат; 3) возвращается снова.",
    "Функции MVP: [не больше трёх; каждая отвечает одному сценарию].",
    "Не входит в MVP: [что хочется, но откладывается].",
    ...(platform ? [`Платформа: ${platform}. Проверить на ней: установку, работу без интернета, обновление и удаление.`] : []),
    ...(frame.time ? [`Срок: ${FRAMES.time.options[frame.time].label}. Всё, что в него не помещается, уходит в «Не входит в MVP».`] : []),
    ...(frame.skills ? [`Делаем на том, что ты уже умеешь: ${frame.skills}.`] : []),
    `Нефункциональные требования: ${platform ? "" : "работает на телефоне; "}ответ быстрее двух секунд; данные людей не утекают; понятные ошибки.`,
    "Данные: [что хранится, где и сколько; что и когда удаляется].",
    "Критерии готовности: три человека из аудитории прошли сценарии 1–3 без подсказок.",
    ...(metric ? [`Метрика: ${metric}.`] : []),
    "Риски: [технический; спрос; деньги и время] — у каждого способ проверить дешевле, чем строить."
  ];
}

function localMvp(idea, frame) {
  const { mvp, people } = paceOf(frame);

  return [
    `Ядро: одна функция, без которой ${ideaLine(idea)} теряет смысл.`,
    `${mvp[0]}: ручная версия (таблица, чат, бумага) для ${people}.`,
    `${mvp[1]}: автоматизировать самый частый ручной шаг.`,
    `${mvp[2]}: отзывы, исправления и одна метрика (например, ${FORMATS[frame.format]?.metric || "сколько людей вернулось"}).`,
    "Решение: продолжать, менять или закрыть — по метрике, а не по настроению.",
    BUDGETS[frame.budget] || BUDGETS.обычно
  ];
}

// `frame` is the person's: it sets the terms, the budget, the platform and the metric of the templates.
function localProject(idea, kind = "plan", frame = {}) {
  const { heading } = PROJECT_KINDS[kind] || PROJECT_KINDS.plan;
  let body;

  if (kind === "spec") {
    body = localSpec(idea, frame);
  } else if (kind === "mvp") {
    body = localMvp(idea, frame);
  } else if (kind === "project") {
    body = ["ТЗ:", ...localSpec(idea, frame), "", "MVP:", ...localMvp(idea, frame), "", "Задачи:", ...localPlan(idea, frame)];
  } else {
    body = localPlan(idea, frame);
  }

  return [
    `${heading} — шаблон без AI: ${idea.title}`,
    "",
    ...body,
    "",
    "В квадратных скобках — то, что заполняешь ты: шаблон не знает твоих людей и цифр."
  ].join("\n");
}

module.exports = {
  TECHNIQUE_QUESTIONS,
  SHAPES,
  TITLES,
  FORMATS,
  FIRST_STEPS,
  CHEAP_CHECKS,
  RISKS,
  PROJECT_KINDS,
  localIdea,
  formatLocalIdea,
  localProject
};
