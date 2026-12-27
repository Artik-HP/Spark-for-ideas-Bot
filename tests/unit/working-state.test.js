process.env.LOG_LEVEL = "silent";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { CompanionStore } = require("../../src/companion/store");
const { createDeferredWriter } = require("../../src/companion/deferred");
const { createSparkHistory } = require("../../src/ideas/recent");
const { encodeSpark } = require("../../src/ideas/code");
const { AI_LIMIT_MESSAGES, createUsageMeter, usageHooks } = require("../../src/services/usage");
const { systemRng } = require("../../src/companion/rules");

const HOUR = 60 * 60 * 1000;
const NOON = Date.UTC(2026, 11, 4, 12);

// One store file and a clock; run() is "the bot started again": a new store, writer and module on the same file.
function createDisk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aibot-working-"));
  const file = path.join(dir, "store.json");
  const clock = { now: NOON };

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return {
    clock,
    read: () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}),
    run(create) {
      const store = new CompanionStore(file);
      const writer = createDeferredWriter({ store, delayMs: 60000, warn: () => {} });
      const made = create({ now: () => clock.now });

      made.persistTo({ store, writer });
      return { made, store, writer };
    }
  };
}

test("последняя искра переживает перезапуск 12 часов; на диске только её код и время", (t) => {
  const disk = createDisk(t);
  const first = disk.run(createSparkHistory);
  const drawn = first.made.draw("77", systemRng);

  assert.deepEqual(disk.read(), {}, "запись отложена");
  assert.equal(first.writer.flush(), true);
  assert.deepEqual(disk.read().sparks, { 77: { code: encodeSpark(drawn.sparks[0], drawn.technique), at: NOON } });

  disk.clock.now += 11 * HOUR;
  const second = disk.run(createSparkHistory).made.recent("77");

  assert.deepEqual([second.last, second.lastTechnique, second.lastTwist], [drawn.sparks[0], drawn.technique.id, drawn.sparks[0].twist]);

  disk.clock.now += HOUR;
  assert.equal(disk.run(createSparkHistory).made.recent("77").last, null, "срок идёт от самой искры, а не от перезапуска");
});

test("/reset убирает искру с диска сразу; три искры за раз «последней» не оставляют; устаревшее уходит при записи", (t) => {
  const disk = createDisk(t);
  const { made, writer } = disk.run(createSparkHistory);

  made.draw("1", systemRng);
  made.draw("2", systemRng);
  writer.flush();
  made.forget("1");
  assert.deepEqual(Object.keys(disk.read().sparks), ["2"], "без ожидания отложенной записи");

  made.draw("2", systemRng, { count: 3 });
  writer.flush();
  assert.deepEqual(disk.read().sparks, {});

  made.draw("3", systemRng);
  writer.flush();
  disk.clock.now += 13 * HOUR;
  made.draw("4", systemRng);
  writer.flush();
  assert.deepEqual(Object.keys(disk.read().sparks), ["4"]);
});

test("испорченный раздел не мешает ни запуску, ни банку идей; искра вне каталога на диск не попадает", (t) => {
  const disk = createDisk(t);
  const { made, store, writer } = disk.run(createSparkHistory);

  store.change((data) => {
    data.ideas["1:1"] = [{ id: "aaaaaaaa" }];
    data.sparks = { 1: null, 2: { code: "нет", at: NOON }, 3: { code: 5, at: NOON }, 4: { at: "x" }, 5: { code: "3AAAAAAAAAAA", at: NOON } };
    data.usage = "мусор";
  });

  const again = disk.run(createSparkHistory);

  assert.equal(again.made.size, 0);
  assert.equal(disk.run(createUsageMeter).made.snapshot().requests, 0);
  assert.equal(again.store.view((data) => data.ideas["1:1"].length), 1);

  made.record("9", [{ domain: "секретная тема человека", twist: "ещё одна" }], { id: "scamper" });
  writer.flush();
  assert.deepEqual(disk.read().sparks, {});
});

test("отложенная запись: сбой диска не роняет бота и не портит состояние в памяти", () => {
  const warnings = [];
  const writer = createDeferredWriter({ store: { change() { throw new Error("COMPANION_STORE_SIZE"); } }, delayMs: 60000, warn: (...args) => warnings.push(args) });

  assert.equal(writer.flush(), true, "писать нечего");
  writer.schedule("a", () => {});
  assert.equal(writer.flush(), false);
  assert.equal(warnings.length, 1);
});

test("лимит на человека: считается по людям, на владельца не действует, вне сессии не считается никому", () => {
  let who = "10";
  const meter = createUsageMeter({ personBudget: () => 100, person: () => who, exempt: (id) => id === "1", now: () => NOON });
  const spend = (id, tokens) => { who = id; meter.assertBudget(); meter.record("m", { total_tokens: tokens }); };

  spend("10", 60);
  spend("10", 60);
  assert.throws(() => meter.assertBudget(), (error) => error.code === "AI_USER_BUDGET_EXCEEDED" && Boolean(AI_LIMIT_MESSAGES[error.code]));
  spend("20", 5);
  spend("1", 500);
  spend("1", 500);
  spend(null, 7);

  assert.deepEqual(meter.personal("10"), { requests: 2, tokens: 120, limit: 100 });
  assert.deepEqual(meter.personal("1"), { requests: 2, tokens: 1000, limit: 0 });
  assert.deepEqual([meter.snapshot().totalTokens, meter.snapshot().people, meter.snapshot().refused], [1132, 3, 1]);
  assert.ok(!JSON.stringify(meter.snapshot()).includes("\"10\""), "в диагностику идёт число людей, а не их ID");
});

test("расход переживает перезапуск в тот же день и обнуляется на следующий, вместе с личным", (t) => {
  const disk = createDisk(t);
  const create = ({ now }) => createUsageMeter({ now, person: () => "10", personBudget: () => 100 });
  const { made, writer } = disk.run(create);

  made.record("m/one", { prompt_tokens: 90, completion_tokens: 20, cost: 0.002 });
  writer.flush();

  const again = disk.run(create).made;

  assert.deepEqual(again.personal("10"), { requests: 1, tokens: 110, limit: 100 });
  assert.deepEqual([again.snapshot().totalTokens, again.snapshot().promptTokens, again.snapshot().cost, again.snapshot().byModel], [110, 90, 0.002, { "m/one": 110 }]);
  assert.throws(() => again.assertBudget(), (error) => error.code === "AI_USER_BUDGET_EXCEEDED", "перезапуск лимит не снимает");

  disk.clock.now += 12 * HOUR;
  assert.equal(again.personal("10").tokens, 0, "полночь UTC без перезапуска");
  assert.equal(disk.run(create).made.snapshot().requests, 0, "и с перезапуском");
});

test("строки расхода: человек видит себя, владелец — и всех; в группе — ничего; в экспорте только свои числа", () => {
  const meter = createUsageMeter({ budget: () => 50000, personBudget: () => 20000, person: () => "10", exempt: (id) => id === "1", now: () => NOON });
  const hooks = usageHooks(meter, { isOwner: (id) => id === "1" });

  meter.record("m", { total_tokens: 12345, cost: 0.01 });

  assert.deepEqual(hooks.statusLines({ userId: "10", isPrivate: true }), ["ИИ сегодня: запросов 1, токенов 12 345 из 20 000, обнулится в 00:00 UTC"]);
  assert.deepEqual(hooks.statusLines({ userId: "1", isPrivate: true }), [
    "ИИ сегодня: запросов 0, токенов 0",
    "ИИ сегодня у всех: запросов 1, токенов 12 345 из 50 000, людей 1, $0.01"
  ]);
  assert.equal(hooks.statusLines({ userId: "1", isPrivate: false }), null);
  assert.deepEqual(hooks.exportData({ userId: "10" }), { day: "2026-12-04", requests: 1, tokens: 12345 });
  assert.equal(hooks.exportData({ userId: "2" }), undefined);
});

test("список людей за день заполнен: незаписанным отказ, а не безлимит; записанные, владелец и бот без лимита работают", () => {
  let who = "10";
  let limit = 100;
  const meter = createUsageMeter({ personBudget: () => limit, person: () => who, exempt: (id) => id === "1", now: () => NOON, maxPeople: 2 });

  for (const id of ["10", "20"]) {
    who = id;
    meter.record("m", { total_tokens: 5 });
  }

  assert.doesNotThrow(() => meter.assertBudget());
  who = "30";
  assert.throws(() => meter.assertBudget(), (error) => error.code === "AI_BUDGET_EXCEEDED");
  who = "1";
  assert.doesNotThrow(() => meter.assertBudget());
  who = "30";
  limit = 0;
  assert.doesNotThrow(() => meter.assertBudget());
});

test("с включённым лимитом расход пишется на диск сразу: сбой после запроса лимит не обходит", (t) => {
  for (const options of [{ personBudget: () => 100 }, { budget: () => 100 }]) {
    const disk = createDisk(t);
    const create = ({ now }) => createUsageMeter({ now, person: () => "10", ...options });

    disk.run(create).made.record("m", { total_tokens: 100 });
    assert.throws(() => disk.run(create).made.assertBudget(), /budget/, "без flush, как после сбоя");
  }

  const free = createDisk(t);

  free.run(({ now }) => createUsageMeter({ now, person: () => "10" })).made.record("m", { total_tokens: 100 });
  assert.deepEqual(free.read(), {}, "без лимита запись отложена");
});
