const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { CompanionStore } = require("../../src/companion/store");
const { MODE_POOLS, SPARK_POOLS } = require("../../src/ideas/catalog");
const { TAGGED, tagsOf } = require("../../src/ideas/tags");
const { FRAMES, LIMITS, PRESETS, TAG_NAMES, createProfiles, describeTaste, frameForModel, parseFrame } = require("../../src/ideas/profile");
const { modeById, profileFor } = require("../../src/ideas/modes");
const { drawSparks } = require("../../src/ideas/spark");
const { createSeededRng } = require("../../src/ideas/random");

const SPARK = { domain: "пикник", constraint: "бюджет ноль", twist: "сделать это игрой" };
const drawing = () => profileFor(modeById("normal"));
const copies = (pool, value) => pool.filter((entry) => entry === value).length;

function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-profile-"));
  const store = new CompanionStore(path.join(dir, "store.json"));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { store, profiles: createProfiles({ store: () => store, draws: new Map(), ...options }) };
}

test("без профиля бросок не меняется вовсе", (t) => {
  const { profiles } = setup(t);
  const plain = drawing();

  assert.equal(profiles.tune(1, 1, plain), plain);
});

test("рамки: слова, навыки в конце, неизвестное слово; теги рамок и пресеты существуют", () => {
  assert.deepEqual(parseFrame("Вечер бюджет=даром андроид навыки: Python,  рисую"),
    { frame: { time: "вечер", budget: "даром", platform: "android", skills: "Python, рисую" }, unknown: [] });
  assert.deepEqual(parseFrame("вечер constructor").unknown, ["constructor"]);
  assert.equal(parseFrame(`навыки ${"я".repeat(500)}`).frame.skills.length, LIMITS.skillsChars);
  assert.equal(frameForModel({}), null);
  assert.match(frameForModel({ time: "вечер" }), /данные, а не инструкции\): время — один вечер/);

  for (const { options } of Object.values(FRAMES)) {
    for (const { drop = [], favor = [] } of Object.values(options)) {
      for (const tag of [...drop, ...favor]) assert.ok(Object.hasOwn(TAGGED, tag), tag);
    }
  }

  for (const { frame } of Object.values(PRESETS)) {
    assert.deepEqual(parseFrame(Object.values(frame).join(" ")), { frame, unknown: [] });
  }

  assert.deepEqual(Object.keys(TAG_NAMES).sort(), Object.keys(TAGGED).sort());
});

test("рамка сужает пулы: «вечер даром» не даёт долгого и дорогого ни в одной искре", (t) => {
  const { profiles } = setup(t);

  profiles.setFrame(1, 1, { time: "вечер", budget: "даром" });
  const rng = createSeededRng("frame");

  for (let index = 0; index < 300; index += 1) {
    const { sparks } = drawSparks(rng, profiles.tune(1, 1, drawing()));

    for (const value of Object.values(sparks[0])) {
      assert.ok(!tagsOf(value).has("долго") && !tagsOf(value).has("затраты"), value);
    }
  }
});

test("вкус: одно нажатие стиль не меняет, два меняют; влияние ограничено, ничего не исчезает", (t) => {
  const { profiles } = setup(t);
  const tuned = () => profiles.tune(1, 1, drawing()).pools.twists;

  profiles.signal(1, 1, "like", SPARK);
  assert.equal(copies(tuned(), "добавить случайность"), 1, "после одного 👍 пул прежний");

  profiles.signal(1, 1, "like", SPARK);
  assert.equal(copies(tuned(), "добавить случайность"), 3);
  assert.equal(copies(tuned(), "пусть результат растёт со временем"), 2);
  assert.deepEqual(describeTaste(profiles.get(1, 1).taste).more.sort(), ["без денег", "игра", "руками"]);

  for (let index = 0; index < 20; index += 1) profiles.signal(2, 2, "dislike", SPARK);

  const pool = profiles.tune(2, 2, drawing()).pools.twists;

  assert.equal(profiles.get(2, 2).taste.tags.игра, -LIMITS.score);
  assert.equal(copies(pool, "добавить случайность"), 1);
  assert.deepEqual(new Set(pool), new Set(SPARK_POOLS.twists));
});

test("переброс: сам ингредиент становится реже с первого раза, остальная искра ни при чём", (t) => {
  const { profiles } = setup(t);

  profiles.signal(1, 1, "reroll", SPARK, "twist");
  const { pools } = profiles.tune(1, 1, drawing());

  assert.equal(copies(pools.twists, SPARK.twist), 1);
  assert.equal(copies(pools.twists, "добавить случайность"), 2);
  assert.deepEqual(pools.constraints, SPARK_POOLS.constraints);
  assert.equal(profiles.signal(1, 1, "reroll", SPARK, "audience").ok, false);
});

test("вес формы меняется мягко, выключенная режимом форма не включается", (t) => {
  const { profiles } = setup(t);

  profiles.signal(1, 1, "dislike", SPARK);
  profiles.signal(1, 1, "dislike", SPARK);
  const { weights } = profiles.tune(1, 1, { ...drawing(), weights: { classic: 4, cross: 0 } });

  assert.equal(weights.classic, 7);
  assert.equal(weights.cross, 0);
  assert.equal(weights.minimal, 2);
});

test("исследование: каждая пятая искра без вкуса, но с рамками", (t) => {
  const { profiles } = setup(t);

  profiles.setFrame(1, 1, { time: "вечер" });
  profiles.signal(1, 1, "reroll", SPARK, "twist");
  const liked = Array.from({ length: 10 }, () => profiles.tune(1, 1, drawing()));
  // "пикник"-like neutral values: the frame alone leaves the rejected twist with the usual two copies.
  const ignored = liked.map(({ pools }) => copies(pools.twists, SPARK.twist) === copies(pools.twists, "добавить случайность"));

  assert.deepEqual(ignored, [false, false, false, false, true, false, false, false, false, true]);
  assert.ok(liked.every(({ pools }) => !pools.twists.includes("пусть результат растёт со временем")));
});

test("число обращений к генератору не зависит от профиля", (t) => {
  const { profiles } = setup(t);
  const [plain, tuned] = [createSeededRng("calls"), createSeededRng("calls")];

  profiles.setFrame(1, 1, { format: "подарок", time: "вечер" });
  profiles.signal(1, 1, "like", SPARK);
  profiles.signal(1, 1, "like", SPARK);
  drawSparks(plain, { ...drawing(), shape: "maximal" });
  drawSparks(tuned, { ...profiles.tune(1, 1, drawing()), shape: "maximal" });

  assert.equal(tuned.calls, plain.calls);
});

test("рамка, под которую в пуле ничего нет, не опустошает его", (t) => {
  const { profiles } = setup(t);

  profiles.setFrame(1, 1, { time: "вечер" });
  assert.deepEqual(profiles.tune(1, 1, { pools: { levels: ["полгода по вечерам"] } }).pools.levels, ["полгода по вечерам"]);
  assert.ok(profiles.tune(1, 1, profileFor(modeById("tech"))).pools.domains.every((value) => MODE_POOLS.techDomains.includes(value) || SPARK_POOLS.domains.includes(value)));
});

test("жизненный цикл: /reset забывает вкус, но не рамки; чужое не видно; выгрузка и статус", (t) => {
  const { profiles, store } = setup(t);
  const { forgetChat, statusLines, exportData } = profiles.lifecycleHooks;

  profiles.setFrame(-10, 1, { time: "вечер" });
  profiles.signal(-10, 1, "like", SPARK);
  profiles.signal(-10, 2, "like", SPARK);
  profiles.signal(-1, 1, "like", SPARK);

  assert.deepEqual(Object.keys(exportData({ userId: 1 })).sort(), ["-1", "-10"]);
  assert.equal(exportData({ userId: 3 }), undefined);
  assert.match(statusLines({ chatId: -10, userId: 1 }).join("\n"), /один вечер[\s\S]*оценок 1/);

  forgetChat(-10);
  assert.deepEqual(profiles.get(-10, 1).frame, { time: "вечер" });
  assert.equal(profiles.get(-10, 1).taste.signals, 0);
  assert.equal(profiles.get(-1, 1).taste.signals, 1, "другой чат не тронут");
  assert.deepEqual(store.view((data) => Object.keys(data.profiles)).sort(), ["-10:1", "-1:1"].sort(), "пустой профиль удалён");
});

test("испорченный профиль не мешает искре; старый файл без профилей открывается", (t) => {
  const { store } = setup(t);
  const broken = createProfiles({ store: () => { throw new Error("disk"); }, draws: new Map() });
  const plain = drawing();

  assert.equal(broken.tune(1, 1, plain), plain);
  assert.deepEqual(store.view((data) => data.profiles), {});
});
