const test = require("node:test");
const assert = require("node:assert/strict");
const { SPARK_POOLS, DOMAIN_CATEGORIES } = require("../../src/ideas/catalog");
const { composeSpark, domainAvoid, rollSparks } = require("../../src/ideas/spark");
const { createSparkHistory } = require("../../src/ideas/recent");
const { createSeededRng } = require("../../src/ideas/random");

const groupOf = (value) => DOMAIN_CATEGORIES[value];
const areasOf = (group) => SPARK_POOLS.domains.filter((value) => groupOf(value) === group);

test("domainAvoid: обходит две последние группы и всё уже показанное, общий набор не меняет", () => {
  const avoid = new Set([areasOf("природа")[0]]);
  const result = domainAvoid(SPARK_POOLS.domains, avoid, ["досуг", "еда", "город"]);

  for (const value of [...areasOf("еда"), ...areasOf("город"), areasOf("природа")[0]]) {
    assert.ok(result.has(value), value);
  }

  assert.ok(!result.has(areasOf("досуг")[0]), "третья с конца группа снова доступна");
  assert.equal(avoid.size, 1, "набор из истории чата не изменён");
  assert.equal(domainAvoid(SPARK_POOLS.domains, avoid, []), avoid);
});

test("domainAvoid: если свежих областей не остаётся, отбрасывается только правило групп", () => {
  const list = areasOf("еда");
  const avoid = new Set([list[0]]);

  assert.equal(domainAvoid(list, avoid, ["еда"]), avoid);
});

test("правило групп не меняет число обращений к генератору: seed разворачивается так же", () => {
  const plain = createSeededRng("groups1");
  const grouped = createSeededRng("groups1");

  composeSpark(SPARK_POOLS, plain, { shape: "classic" });
  composeSpark(SPARK_POOLS, grouped, { shape: "classic", recentGroups: ["еда", "город"] });

  assert.equal(grouped.calls, plain.calls);
});

test("в чате группа области не повторяется ни подряд, ни через одну; три искры одного ответа — из разных групп", () => {
  const history = createSparkHistory();
  const rng = createSeededRng("chatgroups");
  const groups = [];

  for (let turn = 0; turn < 60; turn += 1) {
    groups.push(groupOf(history.draw("chat", rng).sparks[0].domain));
  }

  for (let index = 2; index < groups.length; index += 1) {
    assert.ok(groups[index] !== groups[index - 1] && groups[index] !== groups[index - 2], `искра ${index}: ${groups.slice(index - 2, index + 1)}`);
  }

  for (let index = 0; index < 50; index += 1) {
    const sparks = rollSparks(3, createSeededRng(`answer${index}`));

    assert.equal(new Set(sparks.map((spark) => groupOf(spark.domain))).size, 3);
  }
});
