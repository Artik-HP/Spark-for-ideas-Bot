// Spark Engine benchmark: how varied and how repetitive the sparks are, measured offline, without the model.
//
//   npm run spark:bench                      the table in the terminal
//   npm run spark:bench -- --out docs/bench/spark-engine-2.md --chats 300
//
// Every mode at every chaos level is played as `chats` simulated chats. Each chat throws `window` sparks one after the
// other through the real chat history (src/ideas/recent.js), from its own seed, exactly as the bot does. The seeds are
// fixed, so the numbers (everything except the timing) are the same on every run and every machine: a change of the
// engine shows up as a change of the numbers, and nothing else does.

const { performance } = require("perf_hooks");
const { createSparkHistory } = require("../src/ideas/recent");
const { createSeededRng } = require("../src/ideas/random");
const { SPARK_MODES, CHAOS_LEVELS, profileFor } = require("../src/ideas/modes");
const { DOMAIN_CATEGORIES, TECHNIQUES } = require("../src/ideas/catalog");
const { INGREDIENT_POOLS, isCoherent, shapeOf } = require("../src/ideas/spark");
const { BODY_LENGTH } = require("../src/ideas/code");
const { scoreSpark } = require("../src/ideas/score");
const { OPPOSITES, tagsOf } = require("../src/ideas/tags");

const DEFAULTS = { chats: 200, window: 10 };

function entropyBits(counts) {
  const total = counts.reduce((sum, count) => sum + count, 0);

  return total ? -counts.reduce((sum, count) => (count ? sum + (count / total) * Math.log2(count / total) : sum), 0) : 0;
}

// 1 when every value of the pool is drawn equally often, lower when some values crowd out the others.
function evenness(counter, poolSize) {
  return poolSize > 1 ? entropyBits([...counter.values()]) / Math.log2(poolSize) : 1;
}

function bump(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

// Two ingredients whose tags pull apart ("даром" and "затраты"). The two areas of a crossing are meant to differ.
function contradicts(spark) {
  const tags = Object.entries(spark).filter(([name]) => name !== "domain2").map(([, value]) => tagsOf(value));

  return tags.some((a) => tags.some((b) => OPPOSITES.some(([x, y]) => a.has(x) && b.has(y))));
}

function sparkKey(spark) {
  return Object.entries(spark).map(([name, value]) => `${name}=${value}`).join("|");
}

// One mode at one chaos level. Plain numbers, so a test can compare them and the report can print them.
function benchProfile(mode, chaos, { chats, window, candidates: forced }) {
  const { pools, weights, candidates: own } = profileFor(mode, chaos);
  const candidates = forced || own;
  const history = createSparkHistory();
  const keys = new Set();
  const shapes = new Map();
  const techniques = new Map();
  const values = Object.fromEntries(Object.keys(INGREDIENT_POOLS).map((name) => [name, new Map()]));
  let sparks = 0;
  let incoherent = 0;
  let repeatedValues = 0;
  let drawnValues = 0;
  let sameGroupInRow = 0;
  let groupPairs = 0;
  let repeatedTechniques = 0;
  let elapsed = 0;
  let score = 0;
  let contradictions = 0;

  for (let chat = 0; chat < chats; chat += 1) {
    const rng = createSeededRng(`bench${mode.id}${chaos}x${chat}`);
    const seenValues = new Set();
    const seenTechniques = new Set();
    let previousGroup = null;

    for (let turn = 0; turn < window; turn += 1) {
      const started = performance.now();
      const result = history.draw(chat, rng, { pools, weights, candidates });

      elapsed += performance.now() - started;

      if (!result.ok) {
        continue;
      }

      const [spark] = result.sparks;
      const group = DOMAIN_CATEGORIES[spark.domain] || `mode:${spark.domain}`;

      sparks += 1;
      keys.add(sparkKey(spark));
      bump(shapes, shapeOf(spark) || "other");
      bump(techniques, result.technique.id);
      incoherent += isCoherent(spark) ? 0 : 1;
      score += scoreSpark(spark);
      contradictions += contradicts(spark) ? 1 : 0;

      for (const [name, value] of Object.entries(spark)) {
        bump(values[name], value);
        drawnValues += 1;
        repeatedValues += seenValues.has(value) ? 1 : 0;
        seenValues.add(value);
      }

      repeatedTechniques += seenTechniques.has(result.technique.id) ? 1 : 0;
      seenTechniques.add(result.technique.id);

      if (previousGroup !== null) {
        groupPairs += 1;
        sameGroupInRow += previousGroup === group ? 1 : 0;
      }

      previousGroup = group;
    }
  }

  const poolEvenness = Object.entries(values)
    .filter(([, counter]) => counter.size)
    .map(([name, counter]) => ({ name, evenness: evenness(counter, new Set(pools[INGREDIENT_POOLS[name]]).size), coverage: counter.size / new Set(pools[INGREDIENT_POOLS[name]]).size }));

  return {
    mode: mode.id,
    chaos,
    sparks,
    uniqueShare: sparks ? keys.size / sparks : 0,
    shapeEntropy: entropyBits([...shapes.values()]),
    shapesSeen: shapes.size,
    poolEvenness: average(poolEvenness.map((entry) => entry.evenness)),
    poolCoverage: average(poolEvenness.map((entry) => entry.coverage)),
    valueRepeatShare: drawnValues ? repeatedValues / drawnValues : 0,
    sameGroupInRowShare: groupPairs ? sameGroupInRow / groupPairs : 0,
    techniqueRepeatShare: sparks ? repeatedTechniques / sparks : 0,
    techniqueEvenness: evenness(techniques, TECHNIQUES.length),
    incoherentShare: sparks ? incoherent / sparks : 0,
    meanScore: sparks ? score / sparks : 0,
    contradictionShare: sparks ? contradictions / sparks : 0,
    microsPerSpark: sparks ? (elapsed * 1000) / sparks : 0
  };
}

function average(list) {
  return list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : 0;
}

// Every AI mode and the local one share the composer; "local" differs only in who writes the idea, so it is measured once
// with the normal profile and not listed separately.
function runBench(options = {}) {
  const settings = { ...DEFAULTS, ...options };
  const modes = SPARK_MODES.filter((mode) => mode.id !== "local");
  const rows = modes.flatMap((mode) => CHAOS_LEVELS.map(({ level }) => benchProfile(mode, level, settings)));
  const keys = ["uniqueShare", "shapeEntropy", "poolEvenness", "poolCoverage", "valueRepeatShare", "sameGroupInRowShare", "techniqueRepeatShare", "techniqueEvenness", "incoherentShare", "meanScore", "contradictionShare", "microsPerSpark"];
  const total = Object.fromEntries(keys.map((key) => [key, average(rows.map((row) => row[key]))]));

  return { settings, codeLength: 1 + BODY_LENGTH + 2, rows, total: { ...total, sparks: rows.reduce((sum, row) => sum + row.sparks, 0) } };
}

const percent = (value) => `${(value * 100).toFixed(1)} %`;
const fixed = (value, digits = 2) => value.toFixed(digits);

const COLUMNS = [
  ["Режим", (row) => row.mode],
  ["Хаос", (row) => String(row.chaos)],
  ["Уникальных искр", (row) => percent(row.uniqueShare)],
  ["Энтропия форм, бит", (row) => fixed(row.shapeEntropy)],
  ["Равномерность пулов", (row) => fixed(row.poolEvenness, 3)],
  ["Охват пулов", (row) => percent(row.poolCoverage)],
  ["Повтор значений в окне", (row) => percent(row.valueRepeatShare)],
  ["Та же группа областей подряд", (row) => percent(row.sameGroupInRowShare)],
  ["Повтор приёма в окне", (row) => percent(row.techniqueRepeatShare)],
  ["Конфликтных искр", (row) => percent(row.incoherentShare)],
  ["Оценка сочетания", (row) => fixed(row.meanScore)],
  ["С противоречием тегов", (row) => percent(row.contradictionShare)],
  ["мкс на искру", (row) => fixed(row.microsPerSpark, 1)]
];

function formatReport(result, { title = "Spark Engine: бенчмарк" } = {}) {
  const { settings, rows, total, codeLength } = result;
  const header = `| ${COLUMNS.map(([name]) => name).join(" | ")} |`;
  const rule = `|${COLUMNS.map(() => "---").join("|")}|`;
  const lines = rows.map((row) => `| ${COLUMNS.map(([, cell]) => cell(row)).join(" | ")} |`);
  const totalRow = `| **среднее** | — | ${COLUMNS.slice(2).map(([, cell]) => `**${cell(total)}**`).join(" | ")} |`;

  return [
    `# ${title}`,
    "",
    `Без сети и без модели. Каждый режим на каждом уровне хаоса: ${settings.chats} чатов по ${settings.window} искр подряд через настоящую историю чата (\`recent.js\`), seed фиксированы, поэтому все цифры, кроме времени, повторяются. Всего искр: ${total.sparks}. Длина кода искры: ${codeLength} знаков. Режим «без AI» бросает искру так же, как обычный, и отдельно не меряется.`,
    "",
    header,
    rule,
    ...lines,
    totalRow,
    "",
    "## Что значат столбцы",
    "",
    "- **Уникальных искр** — доля различных искр среди всех брошенных в этом режиме (больше — лучше).",
    "- **Энтропия форм** — насколько разнообразны формы искры, в битах (у десяти равновероятных форм было бы 3,32).",
    "- **Равномерность пулов** — энтропия выпавших значений, делённая на максимум для размера пула, в среднем по ингредиентам (1 — все значения выпадают одинаково часто).",
    "- **Охват пулов** — доля значений пула, выпавших хотя бы раз.",
    `- **Повтор значений в окне** — доля значений искры, которые уже были в одной из предыдущих искр того же чата за окно из ${settings.window} искр (меньше — лучше). История чата помнит только 4 последние искры, поэтому повторы дальше этого окна возможны.`,
    "- **Та же группа областей подряд** — доля искр, у которых группа области (еда, город, дом…) та же, что у предыдущей искры чата (меньше — лучше). Области режимов без группы считаются каждая своей группой.",
    "- **Повтор приёма в окне** — доля искр, чей приём уже был в этом окне.",
    "- **Конфликтных искр** — искры с парой из `CONFLICTS` (должно быть 0).",
    "- **Оценка сочетания** — средняя локальная оценка искры (`src/ideas/score.js`): общие теги ингредиентов повышают её, противоположные понижают.",
    "- **С противоречием тегов** — доля искр с ингредиентами противоположных тегов («даром» и «затраты»); для двух областей скрещивания это норма и не считается.",
    "- **мкс на искру** — среднее время броска; зависит от машины, сравнивать только на одной.",
    ""
  ].join("\n");
}

function parseArgs(argv) {
  const options = {};

  for (let index = 0; index < argv.length; index += 1) {
    const [flag, value] = [argv[index], argv[index + 1]];

    if (flag === "--out" || flag === "--title") {
      options[flag.slice(2)] = value;
      index += 1;
    } else if (flag === "--chats" || flag === "--window" || flag === "--candidates") {
      const number = Number(value);

      if (!Number.isInteger(number) || number < 1) {
        throw new Error(`${flag} ждёт целое число больше нуля`);
      }

      options[flag.slice(2)] = number;
      index += 1;
    } else {
      throw new Error(`Неизвестный параметр: ${flag}`);
    }
  }

  return options;
}

function main(argv = process.argv.slice(2)) {
  const { out, title, ...settings } = parseArgs(argv);
  const report = formatReport(runBench(settings), title ? { title } : undefined);

  if (out) {
    require("fs").writeFileSync(out, report, "utf8");
    process.stdout.write(`Отчёт записан: ${out}\n`);
  } else {
    process.stdout.write(report);
  }
}

if (require.main === module) {
  main();
}

module.exports = { runBench, formatReport, parseArgs };
