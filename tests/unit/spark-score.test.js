const test = require("node:test");
const assert = require("node:assert/strict");
const { SPARK_POOLS, MODE_POOLS } = require("../../src/ideas/catalog");
const { TAGGED, OPPOSITES, tagsOf } = require("../../src/ideas/tags");
const { SCORING, scoreSpark } = require("../../src/ideas/score");
const { bestSpark, composeSpark, isCoherent } = require("../../src/ideas/spark");
const { CHAOS_LEVELS, modeById, profileFor } = require("../../src/ideas/modes");
const { createSeededRng } = require("../../src/ideas/random");

test("теги: каждое значение из списков есть в каталоге; у каждой области есть тег от группы; противоположности — известные теги", () => {
  const known = new Set([...Object.values(SPARK_POOLS), ...Object.values(MODE_POOLS)].flat());

  for (const [tag, values] of Object.entries(TAGGED)) {
    assert.equal(new Set(values).size, values.length, `${tag}: повтор`);
    assert.deepEqual(values.filter((value) => !known.has(value)), [], `${tag}: значений нет в каталоге`);
  }

  for (const value of [...SPARK_POOLS.domains, ...MODE_POOLS.techDomains, ...MODE_POOLS.businessDomains, ...MODE_POOLS.petDomains, ...MODE_POOLS.contentDomains]) {
    assert.ok(tagsOf(value).size, `у области «${value}» нет тега`);
  }

  for (const tag of OPPOSITES.flat()) {
    assert.ok(Object.hasOwn(TAGGED, tag), tag);
  }
});

test("оценка: общее направление выше противоречия; тот же тон поворота подряд — ниже", () => {
  const coherent = { domain: "пикник", constraint: "бюджет ноль", twist: "сделать это игрой" };
  const torn = { domain: "пикник", constraint: "бюджет ноль", twist: "сделать это игрой", level: "амбициозно: год и инвесторы" };

  assert.ok(scoreSpark(coherent) > scoreSpark(torn));
  assert.equal(scoreSpark(coherent, { lastTwist: "добавить случайность" }), scoreSpark(coherent) + SCORING.staleTwist);
  assert.equal(scoreSpark(coherent), scoreSpark(coherent), "детерминирована");
});

test("отбор: лучшая из N не хуже первой брошенной, того же вида и без конфликтов; один seed — одна искра", () => {
  for (let index = 0; index < 200; index += 1) {
    const seed = `best${index}`;
    const first = composeSpark(SPARK_POOLS, createSeededRng(seed), { shape: "maximal" });
    const best = bestSpark(SPARK_POOLS, createSeededRng(seed), { shape: "maximal", candidates: 4 });

    assert.ok(scoreSpark(best) >= scoreSpark(first));
    assert.deepEqual(Object.keys(best), Object.keys(first));
    assert.ok(isCoherent(best));
    assert.deepEqual(bestSpark(SPARK_POOLS, createSeededRng(seed)), bestSpark(SPARK_POOLS, createSeededRng(seed)));
  }
});

test("отбор: число обращений к генератору не зависит от истории", () => {
  const plain = createSeededRng("calls");
  const busy = createSeededRng("calls");

  bestSpark(SPARK_POOLS, plain);
  bestSpark(SPARK_POOLS, busy, { avoid: new Set(SPARK_POOLS.twists.slice(0, 20)), recentGroups: ["еда"], lastTwist: "сделать это игрой" });

  assert.equal(busy.calls, plain.calls);
});

test("кандидаты по хаосу: при «безумно» отбора нет, иначе выбор из нескольких", () => {
  for (const { level } of CHAOS_LEVELS) {
    assert.equal(profileFor(modeById("normal"), level).candidates, SCORING.candidates[level]);
  }

  assert.equal(profileFor(modeById("crazy"), 3).candidates, 1);
});

test("каталог: нет дубликатов без учёта регистра, «ё» и знаков препинания", () => {
  const normalize = (value) => value.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();

  for (const [name, list] of [...Object.entries(SPARK_POOLS), ...Object.entries(MODE_POOLS)]) {
    const seen = new Map();

    for (const value of list) {
      assert.ok(!seen.has(normalize(value)), `${name}: «${value}» повторяет «${seen.get(normalize(value))}»`);
      seen.set(normalize(value), value);
    }
  }
});
