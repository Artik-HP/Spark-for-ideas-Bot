const test = require("node:test");
const assert = require("node:assert/strict");
const { mergeExport, parseExport } = require("../../src/transfer");
const { emptyData } = require("../../src/companion/store");
const { IDEA_LIMITS } = require("../../src/ideas/bank");

const NOW = Date.parse("2026-12-27T12:00:00Z");
const WHO = { chatId: "1", userId: "1" };
const idea = (extra = {}) => ({ id: "a1b2c3d4", title: "Кофе", pitch: "Абонемент на кофе", tags: ["еда"], next_step: null, status: "done", saved: "2026-11-01", ...extra });
const open = (file) => parseExport(JSON.stringify({ version: 1, ...file }));

function load(file, data = emptyData()) {
  const parsed = open(file);

  assert.equal(parsed.ok, true);
  return { data, report: mergeExport(data, WHO, parsed.file, NOW) };
}

test("идеи всех чатов бота сходятся в один банк, код и дата сохраняются", () => {
  const { data, report } = load({ ideaBank: { 77: [idea()], "-100": [idea({ id: "ffffffff", title: "Чай" })] } });
  const [tea, coffee] = data.ideas["1:1"];

  assert.equal(report.ideas.added, 2);
  assert.deepEqual([tea.id, coffee.id, coffee.status, new Date(coffee.updatedAt).toISOString().slice(0, 10)], ["ffffffff", "a1b2c3d4", "done", "2026-11-01"]);
});

test("испорченные и подозрительные записи пропускаются, остальные остаются", () => {
  const { data, report } = load({
    ideaBank: { 1: [null, "текст", idea({ title: 5 }), idea({ status: "взломан" }), idea({ лишнее: 1 }), idea({ title: "Вход", pitch: "пароль: Qwerty123456!" }), idea({ saved: "2999-01-01" })] },
    facts: { 1: [{ text: "Любит кофе", saved: "2026-10-01" }, { text: "любит кофе." }, { text: "" }] }
  });

  assert.deepEqual(report.ideas, { added: 1, known: 0, noRoom: 0, skipped: 6 });
  assert.equal(data.ideas["1:1"][0].updatedAt, NOW, "дата из будущего становится сегодняшней");
  assert.deepEqual(report.facts, { added: 1, known: 1, noRoom: 0, skipped: 1 });
});

test("банк не переполняется, напоминания из прошлого не приходят", () => {
  const many = Array.from({ length: IDEA_LIMITS.perScope + 5 }, (_, index) => idea({ id: undefined, title: `Идея ${index}` }));
  const { data, report } = load({ ideaBank: { 1: many }, reminders: [{ text: "старое", due: "2026-12-01T00:00:00Z" }, { text: "новое", due: "2027-01-01T09:00:00.000Z", ideaId: "a1b2c3d4" }, { text: "криво", due: "завтра" }] });

  assert.deepEqual([report.ideas.added, report.ideas.noRoom], [IDEA_LIMITS.perScope, 5]);
  assert.deepEqual(report.reminders, { added: 1, known: 0, noRoom: 0, skipped: 1, past: 1 });
  assert.equal(data.reminders[0].ideaId, undefined, "идеи нет в файле — напоминание обычное");
});

test("чужой файл не принимается", () => {
  assert.equal(parseExport("[]").error, "not_an_export");
  assert.equal(parseExport("{").error, "not_json");
  assert.equal(parseExport("x".repeat(21 * 1024 * 1024)).error, "file_too_large");
  assert.equal(parseExport(JSON.stringify({ version: 2, facts: { 1: [] } })).error, "unknown_version");
});
