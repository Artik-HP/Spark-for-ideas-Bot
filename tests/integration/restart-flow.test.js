const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { withApp } = require("../helpers/app");
const { reply } = require("../helpers/fakeOpenRouter");
const { IDEAS, lastMessage, say, toolCalls, toolResults } = require("../helpers/ideasChat");

// What a restart of the bot must not lose: the last spark and today's AI usage (src/companion/deferred.js).

const billed = (text, total) => ({ status: 200, body: { ...reply(text).body, usage: { prompt_tokens: total - 1, completion_tokens: 1, total_tokens: total } } });

async function stopGracefully(app) {
  app.terminate();
  assert.ok(await app.waitForExit(12000), "бот остановился");
}

test("после перезапуска «поменяй …» меняет прежнюю искру, а личный лимит ИИ продолжается", async () => {
  const shared = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aibot-restart-")), "store.json");
  const env = { ...IDEAS, COMPANION_FILE: shared, AI_DAILY_USER_TOKEN_BUDGET: "1000", BOT_OWNER_CHAT_ID: "5990" };
  let card;

  await withApp({ env }, async ({ tg, or, app }) => {
    or.chat = () => billed("идеи", 400);
    [card] = await say(tg, 5901, "/spark кофейня на Лесной", { count: 2 });
    assert.match((await say(tg, 5901, "/status"))[0], /\nИИ сегодня: запросов 1, токенов 400 из 1 000, обнулится в 00:00 UTC/);
    await stopGracefully(app);
  });

  const saved = JSON.parse(fs.readFileSync(shared, "utf8"));

  assert.deepEqual(Object.keys(saved.sparks["5901"]).sort(), ["at", "code"]);
  assert.ok(!JSON.stringify([saved.sparks, saved.usage]).includes("Лесной"), "тема человека на диск не попала");

  await withApp({ env }, async ({ tg, or }) => {
    or.chat = (record) => (lastMessage(record).role === "tool" ? reply(JSON.stringify(toolResults(record).at(-1))) : toolCalls(["idea_spark", { reroll: ["domain"] }]));

    const result = JSON.parse((await say(tg, 5901, "поменяй область"))[0]);
    const kept = Object.entries(result.sparks[0]).filter(([name]) => name !== "domain");

    assert.ok(kept.length > 0);
    kept.forEach(([, value]) => assert.ok(card.includes(value), `«${value}» осталось от прежней искры`));

    or.chat = () => billed("ответ", 700);
    assert.deepEqual(await say(tg, 5901, "привет"), ["ответ"]);

    const asked = or.chatRequests().length;

    assert.match((await say(tg, 5901, "ещё"))[0], /^Твой дневной лимит ИИ исчерпан, он обнулится в 00:00 UTC/);
    assert.match((await say(tg, 5901, "/spark", { count: 2 }))[1], /^Твой дневной лимит ИИ исчерпан[^]*\n\n/, "искра приходит с наброском без ИИ");
    assert.equal(or.chatRequests().length, asked, "к модели бот не ходил");

    assert.deepEqual(await say(tg, 5902, "привет"), ["ответ"], "у другого человека свой лимит");
    or.chat = () => billed("ответ", 5000);
    await say(tg, 5990, "раз");
    assert.deepEqual(await say(tg, 5990, "два"), ["ответ"], "владельца лимит не касается");
    assert.match((await say(tg, 5990, "/status"))[0], /\nИИ сегодня у всех: запросов \d+, токенов 11 800, людей 3/);
  });
});

test("/reset забывает искру и на диске", async () => {
  await withApp({ env: IDEAS }, async ({ tg, app }) => {
    const read = () => JSON.parse(fs.readFileSync(`${app.memoryFile}.rpg.json`, "utf8"));

    await say(tg, 5903, "/spark", { count: 2 });
    await tg.waitFor(() => fs.existsSync(`${app.memoryFile}.rpg.json`) && read().sparks?.["5903"], 6000, "искра на диске");
    await say(tg, 5903, "/reset");
    assert.equal(read().sparks["5903"], undefined);
  });
});

test("исчерпанный личный лимит: фото получает то же объяснение, а не «не получилось прочитать»; /export отдаёт свой расход", async () => {
  await withApp({ env: { ...IDEAS, AI_DAILY_USER_TOKEN_BUDGET: "100" } }, async ({ tg, or }) => {
    or.chat = () => billed("ответ", 100);
    await say(tg, 5904, "привет");

    const asked = or.chatRequests().length;

    tg.addFile("p-1", "photos/p1.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    tg.message({ chatId: 5904, photo: [{ file_id: "p-1", file_unique_id: "p", width: 10, height: 10, file_size: 7 }] });
    await tg.waitFor(() => tg.texts().some((text) => text.startsWith("Твой дневной лимит ИИ исчерпан")), 8000, "объяснение");
    assert.equal(or.chatRequests().length, asked);

    tg.message({ chatId: 5904, text: "/export" });
    await tg.waitFor(() => tg.sent("sendDocument").length === 1, 8000, "экспорт");

    const { requests, tokens } = JSON.parse(tg.sent("sendDocument")[0].document.content).aiUsage;

    assert.deepEqual({ requests, tokens }, { requests: 1, tokens: 100 });
  });
});
