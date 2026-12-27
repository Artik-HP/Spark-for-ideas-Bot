require("../helpers/isolatedStorage");
const test = require("node:test");
const assert = require("node:assert/strict");
const bank = require("../../src/ideas/bank");
const { keycap, renderPresented, toBankIdea, MAX_PRESENTED } = require("../../src/ideas/present");
const { ideaMarkers, presentedRows } = require("../../src/handlers/actions");
const { executeTool, IDEA_PERSONA_TOOLS } = require("../../src/companion/tools");
const { createWorld } = require("../helpers/companionFixtures");

const call = (ctx, name, args) => executeTool(name, JSON.stringify(args), ctx);
const context = () => createWorld().ctxFor("1", "1", { allowed: new Set(IDEA_PERSONA_TOOLS) });
const BOOKS = { title: "Обмен книгами во дворе", pitch: "Полка у подъезда, соседи берут и оставляют книги", first_step: "Спросить соседей" };
const CLOCK = { title: "Будильник-вопрос", pitch: "Будильник, который замолкает после ответа на вопрос", first_step: "Набросать три вопроса" };

test("ideas_present: ответ рисует код — номера, причина, первый шаг, вступление со строками и вопрос", () => {
  const ctx = context();

  assert.deepEqual(call(ctx, "ideas_present", { intro: "Выпало:\nОбласть: двор", ideas: [{ ...BOOKS, why: "знакомит соседей" }, CLOCK], question: "Какую развить?" }), { ok: true, shown: 2 });

  const text = renderPresented(ctx.presented);

  assert.equal(text, [
    "Выпало:\nОбласть: двор",
    `${keycap(1)} Обмен книгами во дворе\nПолка у подъезда, соседи берут и оставляют книги\nЧем цепляет: знакомит соседей\nПервый шаг: Спросить соседей`,
    `${keycap(2)} Будильник-вопрос\nБудильник, который замолкает после ответа на вопрос\nПервый шаг: Набросать три вопроса`,
    "Какую развить?"
  ].join("\n\n"));
  assert.deepEqual(ideaMarkers(text), ["1", "2"], "маркеры те же, что пишет модель: «развей 2» словами работает");
});

test("ideas_present: два вызова за раунд — сквозная нумерация; больше десяти и битые идеи — отказ с подсказкой", () => {
  const ctx = context();
  const many = (count) => Array.from({ length: count }, () => CLOCK);

  call(ctx, "ideas_present", { intro: "Аналогия", ideas: many(6) });
  assert.deepEqual([call(ctx, "ideas_present", { ideas: many(5) })].map(({ error, max, hint }) => [error, max, Boolean(hint)]), [["too_many_presented", MAX_PRESENTED, true]]);
  call(ctx, "ideas_present", { intro: "Вычитание", ideas: many(4) });
  assert.ok(renderPresented(ctx.presented).includes(`${keycap(10)} Будильник`));

  for (const args of [{}, { ideas: [] }, { ideas: [{ title: "Без сути" }] }, { ideas: ["строка"] }, { ideas: [{ ...BOOKS, price: 5 }] }, { ideas: [BOOKS], intro: 5 }]) {
    const refused = call(ctx, "ideas_present", args);

    assert.deepEqual([refused.error, Boolean(refused.hint)], ["invalid_arguments", true], JSON.stringify(args));
  }

  assert.match(call(ctx, "ideas_present", { ideas: [BOOKS, { title: "Без сути" }] }).detail, /^ideas\[1\]: missing field: pitch/);
  assert.equal(ctx.presented.length, 2, "отказ ничего не показывает");
});

test("кнопки по данным: «💾» несёт саму идею, «Развей» называет её; ряды не шире пяти; без банка — без «💾»", () => {
  const rows = presentedRows([BOOKS, CLOCK], { bankEnabled: true });

  assert.deepEqual(rows.map((line) => line.map(({ text }) => text)), [["Развей 1", "Развей 2"], ["💾 1", "💾 2"], ["🔁 Ещё", "📊 Оцени"]]);
  assert.equal(rows[0][1].data.text, "развей идею 2 «Будильник-вопрос»");
  assert.equal(rows[1][0].data.save, BOOKS);
  assert.deepEqual(presentedRows(Array(10).fill(CLOCK), { bankEnabled: true }).map((line) => line.length), [3, 3, 3, 1, 5, 5, 2]);
  assert.deepEqual(presentedRows([CLOCK]).map((line) => line.length), [1, 2]);
});

test("идея для банка: длинное обрезается под его пределы, секрет не сохраняется", () => {
  const long = toBankIdea({ title: "я".repeat(120), pitch: "ю".repeat(1000), first_step: "э".repeat(300), tags: ["#Двор", "двор"] });

  assert.deepEqual([long.title.length, long.pitch.length, long.next.length, long.tags], [80, 600, 200, ["двор"]]);
  assert.ok(long.pitch.endsWith("…"));
  assert.equal(toBankIdea({ title: "Ключ", pitch: `мой ключ sk-or-v1-${"a1b2c3d4".repeat(8)}` }), null);
});

test("похожие идеи: те же слова — совпадение, общая тема — нет", () => {
  const like = (saved, fresh) => bank.findSimilar({ ideas: { s: [{ id: "a1b2c3d4", ...saved }] } }, "s", fresh);
  const idea = (title, pitch) => ({ title, pitch });

  for (const [saved, fresh] of [
    [idea("Кофейня-библиотека", "Кофейня, где вместо оплаты можно оставить прочитанную книгу"), idea("Библиотека в кофейне", "Посетители оставляют прочитанные книги в кофейне и берут другие")],
    [idea("Обмен книгами во дворе", "Полка у подъезда, соседи берут и оставляют книги"), idea("Дворовый книгообмен", "Соседи оставляют книги на полке у подъезда и берут чужие")]
  ]) {
    assert.deepEqual(like(saved, fresh), { id: "a1b2c3d4", title: saved.title, exact: false }, fresh.title);
  }

  for (const [saved, fresh] of [
    [idea("Кофейня-библиотека", "Кофейня, где вместо оплаты можно оставить прочитанную книгу"), idea("Кофейня для собак", "Кофейня, где хозяева выгуливают питомцев и пьют кофе")],
    [idea("Обмен книгами во дворе", "Полка у подъезда, соседи берут и оставляют книги"), idea("Обмен инструментами во дворе", "Соседи одалживают дрели и лестницы через общий чат")],
    [idea("Вечер настолок", "Соседи собираются раз в месяц играть в настольные игры"), idea("Вечер кино", "Соседи собираются раз в месяц смотреть кино на стене дома")],
    [idea("Первая", "Суть идеи в паре слов"), idea("Вторая", "Суть идеи в паре слов")]
  ]) {
    assert.equal(like(saved, fresh), null, fresh.title);
  }

  assert.equal(like(idea("Ёлка во дворе", "a"), idea("елка — во дворе!", "совсем другое")).exact, true);
  assert.equal(bank.findSimilar({ ideas: {} }, "s", idea("Любая", "идея")), null);
});

test("idea_save: похожая идея — вопрос человеку, allow_similar сохраняет; показ помечает похожую", () => {
  const ctx = context();
  const { id } = call(ctx, "idea_save", { title: BOOKS.title, pitch: BOOKS.pitch });
  const twin = { title: "Дворовый книгообмен", pitch: "Соседи оставляют книги на полке у подъезда и берут чужие" };
  const refused = call(ctx, "idea_save", twin);

  assert.deepEqual([refused.error, refused.similar, Boolean(refused.hint)], ["similar_idea", { id, title: BOOKS.title }, true]);
  assert.equal(call(ctx, "idea_stats", {}).total, 1);

  call(ctx, "ideas_present", { ideas: [{ ...twin, first_step: "Найти полку" }, CLOCK] });
  assert.equal(renderPresented(ctx.presented).split(`Похоже на твою идею ${id} «${BOOKS.title}»`).length, 2, "только у первой");

  assert.equal(call(ctx, "idea_save", { ...twin, allow_similar: true }).saved, true);
  assert.equal(call(ctx, "idea_stats", {}).total, 2);
});

test("банк не читается — идеи всё равно показываются", () => {
  const ctx = createWorld().ctxFor("1", "1", { store: { view() { throw new Error("disk"); } } });

  assert.equal(call(ctx, "ideas_present", { ideas: [CLOCK] }).ok, true);
  assert.equal(ctx.presented.length, 1);
});

test("withoutRepeats убирает повтор идей и оставляет остальные слова модели", () => {
  const { withoutRepeats } = require("../../src/ideas/present");
  const blocks = [{ ideas: [
    { title: "Обмен книгами", pitch: "Полка у подъезда, соседи берут книги", first_step: "Спросить соседей" },
    { title: "3D-будильник", pitch: "Замолкает после ответа на вопрос", first_step: "Набросать три вопроса" }
  ] }];
  const rest = (text) => withoutRepeats(text, blocks);

  assert.deepEqual(rest("В банке 5 идей."), { rest: "В банке 5 идей.", repeated: false });
  assert.deepEqual(rest(""), { rest: "", repeated: false });
  assert.deepEqual(rest("Вот: Обмен книгами и 3D-будильник"), { rest: "", repeated: true });
  assert.deepEqual(rest("Вот идеи:\n\n1. **Обмен книгами**\nПолка у подъезда, соседи берут книги\nПервый шаг: поговорить\n\n2. 3D-будильник — звонит и спрашивает о разном\n\nВ банке 5 идей."), { rest: "В банке 5 идей.", repeated: true });
  assert.deepEqual(rest("Из пяти сохранённых идей ближе всего к тебе Обмен книгами."), { rest: "Из пяти сохранённых идей ближе всего к тебе Обмен книгами.", repeated: false });
  assert.deepEqual(rest("В банке:\n- в работе: 2\n- новых: 3\n\nОбмен книгами"), { rest: "В банке:\n- в работе: 2\n- новых: 3", repeated: true });
});
