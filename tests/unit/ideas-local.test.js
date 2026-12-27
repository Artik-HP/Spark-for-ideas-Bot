const test = require("node:test");
const assert = require("node:assert/strict");
const { SPARK_POOLS, TECHNIQUES } = require("../../src/ideas/catalog");
const { SPARK_SHAPES, composeSpark } = require("../../src/ideas/spark");
const { TECHNIQUE_QUESTIONS, PROJECT_KINDS, SHAPES, TITLES, FORMATS, FIRST_STEPS, CHEAP_CHECKS, RISKS, localIdea, formatLocalIdea, localProject } = require("../../src/ideas/local");
const { FRAMES } = require("../../src/ideas/frames");
const { TAGGED } = require("../../src/ideas/tags");
const { SPARK_MODES } = require("../../src/ideas/modes");
const { createSeededRng } = require("../../src/ideas/random");
const { systemRng } = require("../../src/companion/rules");

test("искра без AI: у каждого приёма три вопроса с местом для области", () => {
  assert.deepEqual(Object.keys(TECHNIQUE_QUESTIONS).sort(), TECHNIQUES.map((technique) => technique.id).sort());

  for (const [id, questions] of Object.entries(TECHNIQUE_QUESTIONS)) {
    assert.equal(questions.length, 3, id);
  }
});

test("искра без AI: набросок содержит каждое выпавшее значение, вопросы с областью, шаг, проверку и риск", () => {
  for (const shape of SPARK_SHAPES) {
    const spark = composeSpark(SPARK_POOLS, systemRng, { shape: shape.name });
    const technique = TECHNIQUES[shape.name.length % TECHNIQUES.length];
    const text = formatLocalIdea(localIdea(spark, technique, systemRng));

    assert.match(text, /^📦 Набросок без AI: /);

    for (const value of Object.values(spark)) {
      assert.ok(text.includes(value), `${shape.name}: нет «${value}»`);
    }

    assert.ok(text.includes(`Вопросы по приёму «${technique.name}»:`));
    assert.match(text, /Первый шаг на 15 минут: .+\./);
    assert.match(text, /Дешёвая проверка за неделю: .+\./);
    assert.match(text, /Главный риск: .+\./);
    assert.match(text, /не готовая идея/, "честно говорит, что это заготовка");
    assert.ok(text.length < 4000, "помещается в одно сообщение Telegram");
  }
});

test("искра без AI: с одним seed набросок тот же; неизвестный приём не роняет", () => {
  const spark = { domain: "кофейня", problem: "очереди и ожидание", twist: "сделать это игрой" };
  const technique = TECHNIQUES[0];

  assert.deepEqual(localIdea(spark, technique, createSeededRng("same")), localIdea(spark, technique, createSeededRng("same")));
  assert.match(formatLocalIdea(localIdea(spark, { id: "nope", name: "Что-то" }, systemRng)), /кофейня/);
});

const tagsOfHint = (list, text) => list.find((entry) => entry.text === text).tags;

test("набросок: данные полны — у каждой формы угол и названия, у каждого формата строка, теги подсказок известны", () => {
  assert.deepEqual(Object.keys(SHAPES).sort(), SPARK_SHAPES.map((shape) => shape.name).sort());
  assert.deepEqual(Object.keys(FORMATS).sort(), Object.keys(FRAMES.format.options).sort());

  for (const { name, ingredients } of SPARK_SHAPES) {
    for (const accent of SHAPES[name].accents) {
      assert.ok(ingredients.includes(accent) && TITLES[accent].length >= 2, `${name}/${accent}`);
    }
  }

  for (const { text, tags } of [...FIRST_STEPS, ...CHEAP_CHECKS, ...RISKS]) {
    assert.deepEqual(tags.filter((tag) => !Object.hasOwn(TAGGED, tag)), [], text);
  }

  for (const mode of SPARK_MODES) {
    assert.ok(!mode.format || Object.hasOwn(FORMATS, mode.format), mode.id);
  }
});

test("набросок: рамки и теги меняют списки, но не число бросков; подсказки не спорят с рамками", () => {
  const spark = { domain: "кофейня", constraint: "бюджет ноль", twist: "сделать это игрой" };
  const frames = [{}, { time: "вечер", budget: "даром" }, { time: "неспешно", format: "бизнес", skills: "Python" }];
  const titles = new Set();

  for (let index = 0; index < 200; index += 1) {
    const [plain, evening] = frames.map((frame) => {
      const rng = createSeededRng(`sketch${index}`);
      const sketch = localIdea(spark, TECHNIQUES[0], rng, { frame });

      assert.equal(rng.calls, 4);
      return sketch;
    });

    titles.add(plain.title);

    for (const [list, text] of [[FIRST_STEPS, evening.firstStep], [CHEAP_CHECKS, evening.check], [RISKS, evening.risk]]) {
      assert.ok(!tagsOfHint(list, text).includes("долго"), text);
      assert.ok(!tagsOfHint(list, text).includes("затраты"), text);
    }
  }

  assert.equal(titles.size, 5, "три названия от поворота и два от условия");
});

test("набросок: рамки, тема и формат видны; режим важнее сохранённого формата; противоречия названы", () => {
  const spark = { domain: "дача", resource: "машина с большим багажником", level: "амбициозно: год и инвесторы" };
  const text = formatLocalIdea(localIdea(spark, TECHNIQUES[0], createSeededRng("frame"), {
    frame: { time: "вечер", budget: "даром", format: "бизнес", skills: "рисую" }, format: "контент", topic: "  соседи\nи дети " }));

  assert.match(text, /Тема: «соседи и дети»/);
  assert.match(text, /Твои рамки: время — один вечер; бюджет — без денег; формат — контент; навыки — рисую\./);
  assert.ok(text.includes(FORMATS.контент.focus) && !text.includes(FORMATS.бизнес.focus));
  assert.match(text, /⚠️ «амбициозно: год и инвесторы» не помещается в твои рамки/);
  assert.match(text, /Дешёвая проверка сегодня же: /);

  const torn = localIdea({ domain: "дача", constraint: "бюджет ноль", level: "амбициозно: год и инвесторы" }, TECHNIQUES[0], systemRng);

  assert.deepEqual(torn.warnings, ["«бюджет ноль» и «амбициозно: год и инвесторы» тянут в разные стороны: реши, что главнее."]);
  assert.doesNotMatch(formatLocalIdea(localIdea({ domain: "дача", twist: "добавить случайность" }, TECHNIQUES[0], systemRng)), /рамки|Тема|⚠️/);
});

test("шаблоны проекта: сроки, бюджет, платформа, навыки и метрика — из рамок; без рамок — прежние", () => {
  const idea = { title: "Каталог книг", pitch: "Что стоит на полке" };
  const frame = { time: "выходные", budget: "даром", platform: "windows", format: "пет", skills: "Python" };
  const all = localProject(idea, "project", frame);

  for (const part of [/Платформа: Windows 10\/11/, /Срок: выходные/, /уже умеешь: Python/, /Суббота: ручная версия/, /Бюджет: ноль/, /1\. Пятница вечером:/, /ты сам этим воспользовался/]) {
    assert.match(all, part);
  }

  assert.doesNotMatch(all, /работает на телефоне|Неделя 1/);
  assert.match(localProject(idea, "plan"), /^3\. За неделю: собрать самую дешёвую проверку и показать её этим людям\.$/m);

  for (const [name, { options }] of Object.entries(FRAMES)) {
    for (const option of Object.keys(options)) {
      for (const kind of Object.keys(PROJECT_KINDS)) {
        assert.doesNotMatch(localProject(idea, kind, { [name]: option }), /undefined|null/, `${name}/${option}/${kind}`);
      }
    }
  }
});

test("идея → проект без AI: план, ТЗ, MVP и всё сразу; слова идеи на месте, места для заполнения помечены", () => {
  const idea = { id: "a1b2c3d4", title: "Кофейня-игра", pitch: "Очередь превращается в викторину.", tags: [], next_step: "спросить трёх бариста" };

  for (const kind of Object.keys(PROJECT_KINDS)) {
    const text = localProject(idea, kind);

    assert.ok(text.startsWith(PROJECT_KINDS[kind].heading), kind);
    assert.ok(text.includes("Кофейня-игра"), kind);
    assert.match(text, /шаблон без AI/);
  }

  assert.match(localProject(idea, "plan"), /спросить трёх бариста/);
  assert.match(localProject(idea, "spec"), /\[кто именно/);
  assert.match(localProject(idea, "project"), /ТЗ:[\s\S]*MVP:[\s\S]*Задачи:/);
  assert.equal(localProject(idea, "непонятно"), localProject(idea, "plan"));
});
