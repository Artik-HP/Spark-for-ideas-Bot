const test = require("node:test");
const assert = require("node:assert/strict");
const { withApp } = require("../helpers/app");
const { reply } = require("../helpers/fakeOpenRouter");
const { IDEAS, inlineKeyboard, lastMessage, readStore, say, toolCalls, userTurnOf } = require("../helpers/ideasChat");

const BOOKS = { title: "Обмен книгами во дворе", pitch: "Полка у подъезда, соседи берут и оставляют книги", first_step: "Спросить соседей", tags: ["двор"] };
const CLOCK = { title: "Будильник-вопрос", pitch: "Будильник, который замолкает после ответа на вопрос", first_step: "Набросать три вопроса" };
const TWIN = { title: "Дворовый книгообмен", pitch: "Соседи оставляют книги на полке у подъезда и берут чужие", first_step: "Найти полку" };

function lastKeyboard(tg) {
  const call = tg.calls.filter((entry) => entry.method === "sendMessage" && inlineKeyboard(entry.params)?.flat().some((button) => button.callback_data?.startsWith("act:"))).at(-1);

  return { messageId: call.messageId, buttons: inlineKeyboard(call.params).flat() };
}

async function press(tg, chatId, label, keyboard = lastKeyboard(tg)) {
  const before = tg.texts().length;
  const { callback_data: data } = keyboard.buttons.find((entry) => entry.text === label);

  tg.callback({ chatId, data, messageId: keyboard.messageId });
  await tg.waitFor(() => tg.texts().length > before, 10000, `ответ на «${label}»`);
  await tg.quiet(150);
  return tg.texts().slice(before);
}

test("ideas_present: один запрос к модели, ответ и кнопки от бота; «💾» сохраняет показанное без модели; «Развей» называет идею", async () => {
  await withApp({ env: IDEAS }, async ({ app, tg, or }) => {
    or.chat = () => toolCalls(["ideas_present", { intro: "Беру аналогию", ideas: [BOOKS, CLOCK] }]);
    const [shown] = await say(tg, 6001, "придумай идеи");

    assert.match(shown, /^Беру аналогию\n\n1.+ Обмен книгами во дворе\n[\s\S]+2.+ Будильник-вопрос/);
    assert.equal(or.chatRequests().length, 1);

    const keyboard = lastKeyboard(tg);

    assert.deepEqual(keyboard.buttons.map(({ text }) => text), ["Развей 1", "Развей 2", "💾 1", "💾 2", "🔁 Ещё", "📊 Оцени"]);

    const [saved] = await press(tg, 6001, "💾 1");
    const [stored] = readStore(app).ideas["6001:6001"];

    assert.match(saved, new RegExp(`В банке: «Обмен книгами во дворе», код ${stored.id}`));
    assert.deepEqual([stored.title, stored.pitch, stored.next, stored.tags], [BOOKS.title, BOOKS.pitch, BOOKS.first_step, BOOKS.tags]);
    assert.match((await press(tg, 6001, "💾 1", keyboard))[0], /уже в банке/);
    assert.equal(or.chatRequests().length, 1, "сохранение не стоит ни одного запроса");

    or.chat = () => reply("развиваю");
    await press(tg, 6001, "Развей 2", keyboard);
    assert.equal(userTurnOf(or), "развей идею 2 «Будильник-вопрос»");
    assert.ok(or.chatRequests().at(-1).body.messages.some(({ role, content }) => role === "assistant" && content === shown), "модель помнит показанный список");
  });
});

test("похожая идея: «💾» спрашивает; «Сохранить отдельно» сохраняет, «Развить её» идёт в /evolve", async () => {
  await withApp({ env: IDEAS }, async ({ app, tg, or }) => {
    or.chat = () => toolCalls(["ideas_present", { ideas: [BOOKS] }]);
    await say(tg, 6002, "идея");
    await press(tg, 6002, "💾 1");
    const [{ id }] = readStore(app).ideas["6002:6002"];

    or.chat = () => toolCalls(["ideas_present", { ideas: [TWIN] }]);
    const [shown] = await say(tg, 6002, "ещё идея");
    const ideas = lastKeyboard(tg);

    assert.ok(shown.includes(`Похоже на твою идею ${id}`));
    assert.match((await press(tg, 6002, "💾 1"))[0], /Развить её или сохранить новую отдельно\?/);
    assert.equal(readStore(app).ideas["6002:6002"].length, 1);
    await press(tg, 6002, "💾 Сохранить отдельно");
    assert.equal(readStore(app).ideas["6002:6002"].length, 2);

    or.chat = () => toolCalls(["ideas_present", { ideas: [{ ...BOOKS, pitch: "Совсем другая суть под тем же названием" }] }]);
    await say(tg, 6002, "и ещё");
    assert.match((await press(tg, 6002, "💾 1"))[0], /уже есть идея с таким названием/);
    or.chat = () => reply("улучшенная идея");
    await press(tg, 6002, "🧬 Развить её");
    assert.match(userTurnOf(or), new RegExp(`Эволюция идеи[\\s\\S]*${id}`));
    assert.equal(ideas.buttons.length, 4);
  });
});

test("рядом с показом есть другая функция — модель получает слово; повтор списка текстом не дублируется", async () => {
  await withApp({ env: IDEAS }, async ({ tg, or }) => {
    or.chat = (record) => (lastMessage(record).role === "tool"
      ? reply("Сохранено у тебя пока 0 идей.")
      : toolCalls(["idea_stats", {}], ["ideas_present", { ideas: [BOOKS, CLOCK] }]));
    const [shown] = await say(tg, 6003, "сколько у меня идей? и придумай новые");

    assert.equal(or.chatRequests().length, 2);
    assert.match(shown, /Будильник-вопрос[\s\S]*пока 0 идей\.$/);
    assert.ok(lastKeyboard(tg).buttons.some(({ text }) => text === "💾 2"));

    or.chat = (record) => (lastMessage(record).role === "tool"
      ? reply("Вот: Обмен книгами во дворе и Будильник-вопрос")
      : toolCalls(["memory_search", { query: "двор" }], ["ideas_present", { ideas: [BOOKS, CLOCK] }]));
    const [again] = await say(tg, 6003, "ещё");

    assert.equal(again.split("Будильник-вопрос").length, 2);

    or.chat = (record) => (lastMessage(record).role === "tool"
      ? reply("Вот идеи:\n\n1. **Обмен книгами во дворе** — полка у подъезда\n2. Будильник-вопрос\n\nВ банке у тебя 0 идей. Начни с «Будильник-вопрос»: он проще остальных.")
      : toolCalls(["idea_stats", {}], ["ideas_present", { ideas: [BOOKS, CLOCK] }]));
    const [mixed] = await say(tg, 6003, "и ещё");

    assert.match(mixed, /В банке у тебя 0 идей\. Начни с «Будильник-вопрос»: он проще остальных\.$/, "остальной ответ не теряется");
    assert.doesNotMatch(mixed, /Вот идеи:|полка у подъезда/);
  });
});

test("отказ ideas_present: модель исправляет аргументы и показывает со второго раза", async () => {
  await withApp({ env: IDEAS }, async ({ tg, or }) => {
    or.chat = (record) => (lastMessage(record).role === "tool"
      ? toolCalls(["ideas_present", { ideas: [CLOCK] }])
      : toolCalls(["ideas_present", { ideas: [{ title: "Без сути" }] }]));
    const [shown] = await say(tg, 6004, "идея");

    assert.match(shown, /Будильник-вопрос/);
    assert.doesNotMatch(shown, /Не получилось|Без сути/);
    assert.equal(or.chatRequests().length, 2);
  });
});
