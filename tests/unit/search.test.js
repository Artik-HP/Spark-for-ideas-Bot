const test = require("node:test");
const assert = require("node:assert/strict");
const { rankByQuery, rootOf, withinTypos } = require("../../src/utils/search");

const find = (texts, query) => rankByQuery(texts, (text) => text, query);

test("поиск из документации: «ёлка», «ёлки» и «ёлочная» — одно слово, «ё» и «е» не различаются", () => {
  const texts = ["Ёлочная ярмарка во дворе", "Живые елки и горячий чай", "Новогодняя ёлка", "Кофейня у метро"];

  for (const query of ["ёлка", "елка", "ёлки", "елки", "ЁЛОЧНАЯ", "елочная"]) {
    const { ranked, guessed } = find(texts, query);

    assert.deepEqual(ranked.slice().sort(), texts.slice(0, 3).sort(), query);
    assert.deepEqual(guessed, [], `${query}: это не догадка`);
  }

  assert.equal(find(texts, "елки").ranked[0], "Живые елки и горячий чай", "само слово — выше другой его формы");
  assert.equal(find(texts, "ёлочная").ranked[0], "Ёлочная ярмарка во дворе");
});

test("опечатка: пропущенная, лишняя, чужая и переставленная буква; ответ называет угаданное слово", () => {
  const texts = ["Кофейня-библиотека", "Прокат палаток", "Ремонт велосипедов"];

  for (const [query, expected] of [["кафейня", 0], ["библеотека", 0], ["кофенйя", 0], ["полатка", 1], ["велосепед", 2], ["велоссипед", 2], ["влосипед", 2]]) {
    const { ranked, guessed } = find(texts, query);

    assert.deepEqual(ranked, [texts[expected]], query);
    assert.deepEqual(guessed, [query], query);
  }
});

test("верно написанное слово не тянет за собой похожие, а короткие слова и числа не угадываются", () => {
  assert.deepEqual(find(["Кофе с собой", "Кафе на крыше"], "кофе"), { ranked: ["Кофе с собой"], guessed: [] });
  assert.deepEqual(find(["План на 2026", "Код для дома"], "2025").ranked, []);
  assert.deepEqual(find(["План на 2026", "Код для дома"], "кот").ranked, []);
  assert.deepEqual(find(["Мост через реку"], "лист").ranked, [], "первая буква не угадывается");
  assert.deepEqual(find(["Кофейня у метро"], "аквариум"), { ranked: [], guessed: [] });
});

test("порядок: больше совпавших слов, затем надёжнее, затем порядок списка; без слов ранжировать нечего", () => {
  const texts = ["Книга рецептов", "Клуб книг", "Клуб чтения и книга обмена", "Книга жалоб"];

  assert.deepEqual(find(texts, "клуб книга").ranked[0], "Клуб чтения и книга обмена");
  assert.deepEqual(find(texts, "книга").ranked, ["Книга рецептов", "Клуб чтения и книга обмена", "Книга жалоб", "Клуб книг"]);

  for (const query of ["", undefined, null, "я", "!!!"]) {
    assert.deepEqual(find(texts, query), { ranked: null, guessed: [] }, String(query));
  }
});

test("корень и расстояние: короткое слово остаётся собой, лишней правки не прощаем", () => {
  assert.deepEqual(["ёлка", "елки", "елочная", "чай", "еда"].map((word) => rootOf(word.replace("ё", "е"))), ["елк", "елк", "елк", "чай", "еда"]);
  assert.equal(withinTypos("кофе", "кофе", 0), true);
  assert.equal(withinTypos("кофе", "кфое", 1), true, "перестановка — одна опечатка");
  assert.equal(withinTypos("кофе", "кафа", 1), false);
  assert.equal(withinTypos("кофе", "кафа", 2), true);
  assert.equal(withinTypos("", "ab", 1), false);
});

test("поиск не замедляется на полном банке и длинном запросе", () => {
  const texts = Array.from({ length: 200 }, (_, index) => `Идея ${index} ${"слово разное длинное ".repeat(30)}`);
  const started = process.hrtime.bigint();

  find(texts, "несуществующее придуманное непонятное заковыристое словосочетание проверочное");
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 1000);
});
