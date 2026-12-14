const test = require("node:test");
const assert = require("node:assert/strict");
const { runBench, formatReport, parseArgs } = require("../../scripts/spark-bench");
const { SPARK_MODES, CHAOS_LEVELS } = require("../../src/ideas/modes");

// A small run keeps the test fast; the numbers only have to be well-formed and repeatable.
const SMALL = { chats: 6, window: 5 };

test("spark:bench: каждый режим кроме «без AI» на каждом уровне хаоса, все искры брошены", () => {
  const result = runBench(SMALL);
  const modes = SPARK_MODES.filter((mode) => mode.id !== "local");

  assert.equal(result.rows.length, modes.length * CHAOS_LEVELS.length);
  assert.equal(result.total.sparks, result.rows.length * SMALL.chats * SMALL.window);

  for (const row of result.rows) {
    assert.equal(row.sparks, SMALL.chats * SMALL.window, `${row.mode}/${row.chaos}`);

    for (const key of ["uniqueShare", "poolCoverage", "valueRepeatShare", "sameGroupInRowShare", "techniqueRepeatShare", "incoherentShare"]) {
      assert.ok(row[key] >= 0 && row[key] <= 1, `${row.mode}/${row.chaos} ${key}=${row[key]}`);
    }

    assert.ok(row.poolEvenness > 0 && row.poolEvenness <= 1 + 1e-9, `${row.mode}/${row.chaos} poolEvenness`);
    assert.equal(row.incoherentShare, 0, "движок не должен выдавать конфликтных пар");
  }
});

test("spark:bench: фиксированные seed дают те же цифры (кроме времени)", () => {
  const strip = ({ rows }) => rows.map((row) => ({ ...row, microsPerSpark: 0 }));

  assert.deepEqual(strip(runBench(SMALL)), strip(runBench(SMALL)));
});

test("spark:bench: отчёт в Markdown с таблицей и пояснениями, разбор параметров строгий", () => {
  const report = formatReport(runBench({ chats: 2, window: 3 }), { title: "Проверка" });

  assert.match(report, /^# Проверка\n/);
  assert.match(report, /\| Режим \| Хаос \|/);
  assert.match(report, /\*\*среднее\*\*/);
  assert.match(report, /## Что значат столбцы/);

  assert.deepEqual(parseArgs(["--chats", "5", "--out", "x.md"]), { chats: 5, out: "x.md" });
  assert.throws(() => parseArgs(["--chats", "0"]), /целое число/);
  assert.throws(() => parseArgs(["--what"]), /Неизвестный параметр/);
});
