const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { TEST_OPENROUTER_KEY, createCipher, startApp } = require("../helpers/desktopApp");
const { failure, reply } = require("../helpers/fakeOpenRouter");
const { waitFor } = require("../helpers/freshModules");

const toolCall = (name, args) => ({
  status: 200,
  body: { choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }], usage: { total_tokens: 120, cost: 0.002 } }
});

async function withApp(options, run) {
  const world = await startApp(options);

  try {
    await run(world);
  } finally {
    await world.stop();
  }
}

test("приложение без ключа: искра, набросок и банк работают, чат объясняет, что нужен ключ", async () => {
  await withApp({ key: "" }, async ({ call, or }) => {
    const card = await call("spark.draw", { mode: "business", chaos: 2 });

    assert.match(card.code, /^[\w-]+$/);
    assert.ok(card.ingredients.length >= 2);
    assert.equal(card.chaos, 2);
    assert.equal(card.ingredients[0].reroll, false, "область — опора, её не перекидывают");

    const answer = await call("spark.ideas", { code: card.code, topic: "кофейня" });

    assert.equal(answer.local, true, "вместо ответа модели — набросок без AI");
    assert.equal(answer.problem.code, "NO_KEY");
    await assert.rejects(call("chat.send", { text: "привет" }), (error) => error.code === "NO_KEY");
    assert.equal(or.requests.length, 0, "в сеть никто не ходил");

    const saved = await call("bank.save", { title: "Кофе по подписке", pitch: "Абонемент на кофе в трёх соседних кофейнях." });

    assert.equal((await call("bank.list", {})).ideas[0].id, saved.id);
  });
});

test("ключ: проверяется до сохранения, шифруется на диске, окну видны только четыре символа", async () => {
  await withApp({ key: "" }, async ({ call, dir, or }) => {
    await assert.rejects(call("key.set", { key: "MyMailPassword-2026-long" }), (error) => !/^HTTP/.test(error.code));
    assert.equal(or.requests.length, 0, "пароль, вставленный по ошибке, никуда не уходит");
    await assert.rejects(call("key.set", { key: "sk-or-v1-wrong-key-0000000000" }), (error) => error.code === "HTTP_401");
    assert.equal(fs.existsSync(path.join(dir, "key.bin")), false, "неверный ключ не сохранён");

    const state = await call("key.set", { key: TEST_OPENROUTER_KEY });

    assert.deepEqual(state.key, { set: true, saved: true, tail: TEST_OPENROUTER_KEY.slice(-4) });
    assert.equal(state.account.left, 7.5);

    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (fs.statSync(file).isFile()) assert.ok(!fs.readFileSync(file, "utf8").includes(TEST_OPENROUTER_KEY), `${name} без ключа`);
    }

    for (const name of ["app.state", "settings.get", "usage.get", "key.check"]) {
      assert.ok(!JSON.stringify(await call(name, {})).includes(TEST_OPENROUTER_KEY), `${name} не отдаёт ключ`);
    }

    assert.equal((await call("key.clear", {})).key.set, false);
    assert.equal(fs.existsSync(path.join(dir, "key.bin")), false);
  });
});

test("ключ: без шифрования системы живёт только до закрытия", async () => {
  await withApp({ cipher: createCipher({ available: false }) }, async ({ call, dir }) => {
    assert.deepEqual((await call("settings.get", {})).key, { set: true, saved: false, tail: TEST_OPENROUTER_KEY.slice(-4) });
    assert.equal(fs.existsSync(path.join(dir, "key.bin")), false);
  });
});

test("искра → идеи карточками → банк; похожая идея — вопрос, а не дубль; перезапуск ничего не теряет", async () => {
  const first = await startApp();
  const { call, or, dir } = first;
  const shown = { title: "Библиотека запахов", pitch: "Банки с запахами города, которые можно взять домой на неделю.", first_step: "Собрать три банки", tags: ["город"] };

  or.chat = () => toolCall("ideas_present", { intro: "Вот что вышло", ideas: [shown, { title: "Карта тишины", pitch: "Где в районе тихо и когда именно.", first_step: "Обойти двор" }] });

  const card = await call("spark.draw", {});
  const answer = await call("spark.ideas", { code: card.code, topic: "" });

  assert.equal(answer.ideas.length, 2);
  assert.match(answer.text, /Вот что вышло/);
  assert.match(or.chatRequests()[0].body.messages.at(-1).content, /Искра для идеи/);

  const saved = await call("bank.save", answer.ideas[0]);
  const again = await call("bank.save", answer.ideas[0]);

  assert.equal(again.similar.id, saved.id);
  assert.equal((await call("bank.save", { ...answer.ideas[0], force: true })).updated, true);

  await call("bank.update", { id: saved.id, status: "exploring", pitch: "Запахи города в банках: домой на неделю." });
  const { idea, versions } = await call("bank.get", { id: saved.id });

  assert.equal(idea.status, "exploring");
  assert.equal(versions.length, 2, "прежний текст остался версией");
  assert.equal((await call("bank.revert", { id: saved.id, rev: 1 })).idea.pitch, shown.pitch);

  const history = await call("chat.history", {});

  assert.equal(history.length, 2);
  assert.equal(history[0].request, true, "служебный запрос показан одной строкой");
  assert.ok(!history[0].text.includes("\n"));
  await first.stop({ keep: true });

  const second = await startApp({ dataDir: dir, key: "", or });

  try {
    assert.equal((await second.call("settings.get", {})).key.set, true, "ключ прочитан с диска");
    assert.equal((await second.call("bank.list", { query: "запахов" })).matched, 1);
    assert.equal((await second.call("chat.history", {})).length, 2);
    const usage = await second.call("usage.get", {});
    assert.equal(usage.today.tokens, 120);
    assert.equal(usage.history[0].cost, 0.002);
  } finally {
    await second.stop();
  }
});

test("переброс: старая карточка тоже меняется, и меняется только одно", async () => {
  await withApp({ key: "" }, async ({ call }) => {
    const old = await call("spark.draw", { shape: "maximal" });

    await call("spark.draw", {});
    const part = old.ingredients.find((item) => item.reroll).name;
    const next = await call("spark.draw", { from: old.code, reroll: part });
    const values = (card) => Object.fromEntries(card.ingredients.map(({ name, value }) => [name, value]));

    assert.notEqual(values(next)[part], values(old)[part]);
    assert.deepEqual({ ...values(next), [part]: "" }, { ...values(old), [part]: "" });
    assert.equal((await call("spark.open", { code: next.code })).code, next.code);
    await assert.rejects(call("spark.open", { code: "ABCD1234" }), (error) => error.code === "BAD_CODE");
    assert.deepEqual(await call("spark.rate", { code: next.code, rate: "like" }), { counted: true });
    assert.deepEqual(await call("spark.rate", { code: next.code, rate: "like" }), { counted: false }, "один голос на искру");
  });
});

test("отмена: окно свободно сразу, поздний ответ не попадает в разговор, следующий вопрос идёт", async () => {
  await withApp({}, async ({ call, or }) => {
    or.chat = () => ({ ...reply("поздний ответ"), delayMs: 300 });
    const pending = call("chat.send", { text: "первый вопрос" });

    pending.catch(() => {});
    await waitFor(() => or.chatRequests().length === 1);
    assert.deepEqual(await call("chat.cancel", {}), { cancelled: true });
    await assert.rejects(pending, (error) => error.code === "CANCELLED");

    or.chat = () => reply("второй ответ");
    assert.equal((await call("chat.send", { text: "второй вопрос" })).text, "второй ответ");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual((await call("chat.history", {})).map(({ text }) => text), ["второй вопрос", "второй ответ"]);
  });
});

test("ошибки модели: понятная фраза и код, без стека, ключа и текста поставщика", async () => {
  await withApp({}, async ({ dispatch, or }) => {
    for (const [status, code] of [[401, "HTTP_401"], [402, "HTTP_402"], [404, "HTTP_404"]]) {
      or.chat = () => failure(status, `секретные подробности ${TEST_OPENROUTER_KEY}`);
      const result = await dispatch("chat.send", { text: "вопрос" });

      assert.equal(result.ok, false);
      assert.deepEqual(Object.keys(result.error).sort(), ["code", "message"]);
      assert.equal(result.error.code, code);
      assert.ok(!/секретные|sk-or/.test(result.error.message));
    }
  });
});

test("связь с окном: неизвестное действие, лишнее поле и неверный тип не доходят до ядра", async () => {
  await withApp({ key: "" }, async ({ dispatch }) => {
    const codeOf = async (name, args) => (await dispatch(name, args)).error?.code;

    assert.equal(await codeOf("constructor", {}), "UNKNOWN_ACTION");
    assert.equal(await codeOf(42, {}), "UNKNOWN_ACTION");
    assert.equal(await codeOf("bank.get", { id: "a1b2c3d4", scope: "2:2" }), "BAD_ARGUMENTS");
    assert.equal(await codeOf("spark.draw", { mode: "нет такого" }), "BAD_ARGUMENTS");
    assert.equal(await codeOf("spark.draw", { chaos: 9 }), "BAD_ARGUMENTS");
    assert.equal(await codeOf("chat.send", { text: "а".repeat(9000) }), "BAD_ARGUMENTS");
    assert.equal(await codeOf("chat.send", "строка"), "BAD_ARGUMENTS");
    assert.equal(await codeOf("settings.update", { model: "javascript:alert(1)" }), "BAD_ARGUMENTS");
    assert.equal(await codeOf("bank.save", { title: "Мой ключ", pitch: `пароль: ${TEST_OPENROUTER_KEY}` }), "SECRET");
  });
});

test("настройки: модель действует со следующего запроса, лимит в долларах останавливает, битый файл не мешает запуску", async () => {
  const world = await startApp();
  const { call, or, dir } = world;

  or.chat = () => ({ status: 200, body: { choices: [{ message: { role: "assistant", content: "ответ" } }], usage: { total_tokens: 10, cost: 0.3 } } });
  await call("settings.update", { model: "test/another", fallbackModels: ["test/spare"], dailyDollars: 0.25 });
  await call("chat.send", { text: "раз" });
  assert.equal(or.chatRequests()[0].body.model, "test/another");
  assert.deepEqual(or.chatRequests()[0].body.models, ["test/another", "test/spare"]);
  await assert.rejects(call("chat.send", { text: "два" }), (error) => error.code === "AI_BUDGET_EXCEEDED");
  assert.equal(or.chatRequests().length, 1, "после лимита запросов нет");
  await world.stop({ keep: true });

  fs.writeFileSync(path.join(dir, "settings.json"), "{ это не JSON");
  const next = await startApp({ dataDir: dir, key: "", or });

  try {
    assert.equal((await next.call("settings.get", {})).settings.model, "openai/gpt-4o-mini");
    assert.ok(fs.readdirSync(dir).some((name) => name.startsWith("settings.json.corrupt-")), "повреждённый файл отложен, а не затёрт");
  } finally {
    await next.stop();
  }
});

test("модели: цена за миллион, функции и картинки; без сети — сохранённый список", async () => {
  const first = await startApp();
  const { call, or, dir } = first;

  try {
    or.models = () => ({ status: 200, body: { data: [
      { id: "a/chat", name: "Чат", context_length: 128000, pricing: { prompt: "0.00000015", completion: "0.0000006" }, supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } },
      { id: "b/free", name: "Бесплатная", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] } },
      { id: "c/auto", name: "Авто", pricing: { prompt: "-1", completion: "-1" }, architecture: { output_modalities: ["text"] } },
      { id: "d/paint", name: "Рисует", pricing: {}, architecture: { output_modalities: ["image"] } }
    ] } });

    const { models, stale } = await call("models.list", {});
    const byId = Object.fromEntries(models.map((model) => [model.id, model]));

    assert.equal(stale, false);
    assert.deepEqual(byId["a/chat"], { id: "a/chat", name: "Чат", context: 128000, input: 0.15, output: 0.6, free: false, tools: true, images: true });
    assert.equal(byId["b/free"].free, true);
    assert.equal(byId["c/auto"].input, null);
    assert.equal(byId["d/paint"], undefined);

    or.models = () => failure(500, "сбой");
    assert.equal((await call("models.list", { refresh: true })).stale, true);
    await call("settings.update", { model: "a/chat" });
  } finally {
    await first.stop({ keep: true });
  }

  const second = await startApp({ dataDir: dir, key: "", or });

  try {
    assert.equal((await second.call("app.state", {})).model.name, "Чат", "имя модели известно сразу после запуска");
  } finally {
    await second.stop();
  }
});

test("команды бота в чате: /evolve работает с банком, остальные открывают экран или подсказывают", async () => {
  await withApp({}, async ({ call, or }) => {
    or.chat = () => reply("улучшил");
    const { id } = await call("bank.save", { title: "Кофе по подписке", pitch: "Абонемент на кофе в трёх кофейнях." });

    assert.equal((await call("chat.send", { text: `/evolve ${id}` })).text, "улучшил");
    assert.match(or.chatRequests()[0].body.messages.at(-1).content, /Эволюция идеи/);
    assert.deepEqual(await call("chat.send", { text: `/ideas show ${id}` }), { open: "bank", id });
    assert.deepEqual(await call("chat.send", { text: "/spark" }), { open: "spark" });
    const { code } = await call("spark.draw", {});
    assert.deepEqual(await call("chat.send", { text: `/spark ${code}` }), { open: "spark", code });
    assert.match((await call("chat.send", { text: "/logout" })).text, /в приложении нет/);
    assert.equal((await call("chat.send", { text: "/style собеседник" })).persona, "companion");
    assert.equal((await call("app.state", {})).persona, "companion");
    assert.equal(or.chatRequests().length, 1);
    await assert.rejects(call("bank.work", { kind: "combine", id, second: id }), (error) => error.code === "NEED_TWO");
  });
});

test("рамки и сброс: рамки идут в запрос, /reset забывает разговор и вкус, но не идеи и не рамки", async () => {
  await withApp({}, async ({ call, or }) => {
    or.chat = () => reply("ответ");
    await call("profile.frame", { time: "вечер", budget: "", platform: "windows", format: "", skills: "Python, рисую" });
    await call("bank.save", { title: "Кофе по подписке", pitch: "Абонемент на кофе в трёх кофейнях." });
    await call("ideas.topic", { topic: "двор" });
    assert.match(or.chatRequests()[0].body.messages.at(-1).content, /Python, рисую/);

    await call("chat.reset", {});
    assert.deepEqual(await call("chat.history", {}), []);
    assert.equal((await call("bank.list", {})).total, 1);
    assert.deepEqual((await call("profile.get", {})).frame, { time: "вечер", platform: "windows", skills: "Python, рисую" });
    assert.deepEqual((await call("profile.frame", { time: "", budget: "", platform: "", format: "", skills: "" })).frame, {});
  });
});

test("напоминания и искра дня: поставить, отложить, выключить", async () => {
  await withApp({ key: "" }, async ({ app, call, notified }) => {
    const { id } = await call("bank.save", { title: "Кофе по подписке", pitch: "Абонемент на кофе в трёх кофейнях." });
    const { at } = await call("reminders.add", { text: "позвонить в кофейню", minutes: 10, idea: id });
    const [item] = (await call("reminders.list", {})).list;

    assert.ok(Math.abs(at - Date.now() - 600000) < 5000);
    assert.deepEqual({ text: item.text, idea: item.idea }, { text: "позвонить в кофейню", idea: { id, title: "Кофе по подписке" } });
    assert.equal((await call("bank.get", { id })).reminder, item.at);
    await assert.rejects(call("reminders.add", { text: "вчера", at: new Date(Date.now() - 86400000).toISOString() }), (error) => error.code === "REMINDER_REFUSED");
    assert.deepEqual(await call("reminders.cancel", { id: item.id }), { cancelled: 1 });

    await call("bank.remove", { id });
    await call("reminders.add", { text: "отложено", minutes: 15, idea: id });
    assert.equal((await call("reminders.list", {})).list[0].idea, null, "идеи уже нет — напоминание остаётся обычным");

    const { daily } = await call("daily.set", { time: "09:00" });
    assert.ok(daily.next > Date.now());
    await app.tick(daily.next + 1000);
    assert.deepEqual(notified.map(({ kind }) => kind), ["reminder", "daily"]);
    assert.equal(notified[0].reminder.text, "отложено");
    assert.equal((await call("spark.open", { code: notified[1].code })).code, notified[1].code);
    assert.equal((await call("daily.set", { time: "" })).daily, null);
    await assert.rejects(call("daily.set", { time: "9:00" }), (error) => error.code === "BAD_ARGUMENTS");
  });
});

test("экспорт и импорт: всё переезжает на другой компьютер, повтор ничего не добавляет", async () => {
  const from = await startApp({ key: "" });
  let file;

  try {
    const { id } = await from.call("bank.save", { title: "Кофе по подписке", pitch: "Абонемент на кофе в трёх кофейнях.", first_step: "Зайти в первую", tags: ["еда"] });

    await from.call("bank.save", { title: "Карта тишины", pitch: "Где в районе тихо и когда именно." });
    await from.call("bank.update", { id, status: "exploring" });
    await from.call("reminders.add", { text: "зайти в кофейню", minutes: 60, idea: id });
    await from.call("profile.frame", { time: "вечер" });
    await from.call("daily.set", { time: "08:30" });
    file = await from.app.files.data();
    assert.match(file.name, /^my-data-\d{4}-\d{2}-\d{2}\.json$/);
    assert.match(from.app.files.bank().content, /## Кофе по подписке/);
  } finally {
    await from.stop();
  }

  await withApp({ key: "" }, async ({ app, call }) => {
    await call("bank.save", { title: "Карта тишины!", pitch: "Моя собственная версия карты, её нельзя затирать." });

    const preview = app.files.import(file.content);

    assert.deepEqual([preview.ideas.added, preview.ideas.known, preview.reminders.added, preview.frame, preview.daily], [1, 1, 1, true, "08:30"]);
    assert.equal((await call("bank.list", {})).total, 1, "предпросмотр ничего не меняет");

    app.files.import(file.content, { apply: true });
    const { ideas } = await call("bank.list", {});
    const coffee = ideas.find(({ title }) => title === "Кофе по подписке");

    assert.equal(ideas.length, 2);
    assert.deepEqual([coffee.status, coffee.next_step, coffee.tags], ["exploring", "Зайти в первую", ["еда"]]);
    assert.match(ideas.find(({ title }) => title === "Карта тишины!").pitch, /собственная/);
    assert.equal((await call("reminders.list", {})).list[0].idea.id, coffee.id);
    assert.deepEqual((await call("profile.get", {})).frame, { time: "вечер" });

    const again = app.files.import(file.content, { apply: true });
    assert.deepEqual([again.ideas.added, again.reminders.added, again.facts.added, again.frame, again.daily], [0, 0, 0, false, null]);
    assert.equal((await call("bank.list", {})).total, 2);
    assert.throws(() => app.files.import("не json"), (error) => error.code === "BAD_FILE");
    assert.throws(() => app.files.import("{\"version\":1}"), (error) => error.code === "BAD_FILE");
  });
});

test("напоминание, поставленное моделью, приходит уведомлением", async () => {
  const world = await startApp();
  const { dir, or } = world;

  await world.stop({ keep: true });
  // The file as the core writes it, with a reminder that came due while the application was closed.
  const file = path.join(dir, "chat.json.rpg.json");
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { version: 1 };

  data.reminders = [{ id: "a1b2c3d4", chatId: "1", userId: "1", name: "", group: false, text: "выпить воды", dueAt: Date.now() - 1000, createdAt: Date.now() - 60000 }];
  fs.writeFileSync(file, JSON.stringify(data));
  const next = await startApp({ dataDir: dir, key: "", or });

  try {
    await waitFor(() => next.notified.length === 1);
    assert.equal(next.notified[0].kind, "reminder");
    assert.match(next.notified[0].text, /выпить воды/);
  } finally {
    await next.stop();
  }
});

test("«О программе»: версии приложения и ядра, размер каталога искр", async () => {
  await withApp({ key: "" }, async ({ call }) => {
    const { about } = await call("app.state", {});
    const { TECHNIQUES, SPARK_POOLS } = require("../../src/ideas/catalog");

    assert.equal(about.version, "test");
    assert.equal(about.core, "1.2.3");
    assert.equal(about.techniques, TECHNIQUES.length);
    assert.ok(about.values >= Object.values(SPARK_POOLS).flat().length);
  });
});

test("отмена действует только на вопрос своего окна; ждущий в очереди отменяется сразу", async () => {
  await withApp({}, async ({ app, dispatch, or }) => {
    const from = (who, name, args = {}) => app.asWindow(who, () => dispatch(name, args));

    or.chat = () => ({ ...reply("ответ главному"), delayMs: 500 });
    const main = from(1, "chat.send", { text: "вопрос главного окна" });
    const quick = from(2, "chat.send", { text: "вопрос быстрого окна" });

    await waitFor(() => or.chatRequests().length === 1);
    const asked = Date.now();
    assert.equal((await from(2, "chat.cancel")).value.cancelled, true);
    assert.equal((await quick).error.code, "CANCELLED");
    assert.ok(Date.now() - asked < 300, "не ждёт чужого ответа");
    assert.equal((await main).value.text, "ответ главному");
    assert.equal(or.chatRequests().length, 1, "отменённый вопрос не ушёл и не оплачен");
    assert.equal((await from(2, "chat.cancel")).value.cancelled, false);
  });
});

test("оборванный ответ: окно узнаёт об этом и в чате, и в работе с текстом", async () => {
  await withApp({}, async ({ call, or }) => {
    const half = (finish) => () => ({ status: 200, body: { choices: [{ finish_reason: finish, message: { role: "assistant", content: "половина" } }] } });

    or.chat = half("length");
    assert.equal((await call("chat.send", { text: "расскажи" })).cut, true);
    assert.equal((await call("text.work", { kind: "shorten", text: "слово ".repeat(900) })).cut, true);
    assert.ok(or.chatRequests().at(-1).body.max_tokens >= 5000, "длинному тексту хватает места на ответ");
    or.chat = half("stop");
    assert.equal((await call("chat.send", { text: "ещё" })).cut, false);
  });
});

test("запрос к модели: имя приложения, а не бота в Telegram; новое имя человека действует сразу", async () => {
  await withApp({}, async ({ call, or }) => {
    or.chat = () => reply("ок");
    await call("settings.update", { name: "Аня" });
    await call("chat.send", { text: "привет" });
    await call("settings.update", { name: "Борис" });
    await call("chat.send", { text: "кто я" });
    const { headers, body } = or.chatRequests().at(-1);
    const system = body.messages[0].content;

    assert.match(headers["x-title"], /Windows/);
    assert.match(system, /в приложении для Windows/);
    assert.doesNotMatch(system, /AI-(?:бот|собеседник) в Telegram/);
    assert.match(system, /Борис/);
    assert.doesNotMatch(system, /Аня/);
  });
});

test("«Забыть разговор» не оставляет сказанного и в запасных копиях", async () => {
  await withApp({}, async ({ call, dir, or }) => {
    let asked = 0;
    or.chat = () => (asked++ ? reply("запомнил") : toolCall("fact_save", { text: "любит малиновый чай" }));
    await call("chat.send", { text: "малиновый чай — моё любимое" });
    await call("bank.save", { title: "Кофе по подписке", pitch: "Абонемент на кофе в трёх кофейнях." });
    await call("chat.reset", {});
    const left = fs.readdirSync(dir).map((name) => path.join(dir, name)).filter((file) => fs.statSync(file).isFile() && /малиновый/.test(fs.readFileSync(file, "utf8")));

    assert.deepEqual(left, []);
    assert.equal((await call("bank.list", {})).total, 1);
  });
});

test("челлендж дня: оценивается та карточка, что была на экране", async () => {
  await withApp({}, async ({ call, or }) => {
    or.chat = () => reply("неплохо");
    const shown = await call("challenge.today", {});
    const yesterday = shown.at - 24 * 3600 * 1000;

    await call("challenge.answer", { text: "моя идея", at: shown.at });
    const today = or.chatRequests().at(-1).body.messages.at(-1).content;
    assert.ok(shown.card.ingredients.every(({ value }) => today.includes(value)));
    await call("challenge.answer", { text: "моя идея", at: yesterday });
    assert.notEqual(or.chatRequests().at(-1).body.messages.at(-1).content, today);
    await call("chat.send", { text: "/challenge моя идея" });
    assert.equal(or.chatRequests().at(-1).body.messages.at(-1).content, today);
  });
});

test("свои заметки не меняют вкус, а сохранённая идея модели меняет; строки сути остаются", async () => {
  await withApp({ key: "" }, async ({ call }) => {
    const signals = async () => (await call("profile.get", {})).taste.signals;

    await call("spark.draw", {});
    const { id } = await call("bank.save", { title: "Список покупок", pitch: "краска\nвалики\nплёнка" });
    assert.equal(await signals(), 0);
    assert.equal((await call("bank.get", { id })).idea.pitch, "краска\nвалики\nплёнка");
    await call("bank.update", { id, pitch: "краска\nкисти" });
    assert.equal((await call("bank.get", { id })).idea.pitch, "краска\nкисти");
    await call("bank.save", { title: "Карта тишины", pitch: "Где в районе тихо и когда именно.", shown: true });
    assert.equal(await signals(), 1);
  });
});

test("тема без ключа: набросок вместо ответа; в разговоре тема видна одной строкой, а своё сообщение — целиком", async () => {
  await withApp({ key: "" }, async ({ call }) => {
    const answer = await call("ideas.topic", { topic: "кофейня" });

    assert.deepEqual([answer.local, answer.problem.code], [true, "NO_KEY"]);
    assert.match(answer.text, /кофейня/);
  });
  await withApp({}, async ({ call, or }) => {
    or.chat = () => reply("ок");
    await call("profile.frame", { time: "вечер", budget: "", platform: "", format: "", skills: "" });
    await call("ideas.topic", { topic: "соседи" });
    await call("chat.send", { text: "Придумай идеи по теме: двор\nи ещё про крышу" });
    const mine = (await call("chat.history", {})).filter(({ role }) => role === "user");

    assert.deepEqual(mine.map(({ request, text }) => [Boolean(request), text]), [[true, "Придумай идеи по теме: соседи"], [false, "Придумай идеи по теме: двор\nи ещё про крышу"]]);
  });
});

test("напоминание на экране: без ответа возвращается после перезапуска, откладывается то же самое", async () => {
  const first = await startApp({ key: "", answer: () => ({ keep: true }) });
  const { dir, or } = first;

  await first.call("reminders.add", { text: "полить цветы", minutes: 1 });
  await first.app.tick(Date.now() + 2 * 60000);
  assert.equal(first.notified.length, 1);
  assert.deepEqual((await first.call("reminders.list", {})).list, []);
  await first.stop({ keep: true });

  const second = await startApp({ dataDir: dir, key: "", or, answer: () => ({ keep: true }) });

  try {
    await second.app.tick(Date.now() + 2 * 60000);
    const [{ reminder }] = second.notified;

    assert.equal(reminder.text, "полить цветы");
    await second.call("reminders.snooze", { id: reminder.id, text: reminder.text, minutes: 15 });
    assert.deepEqual((await second.call("reminders.list", {})).list.map(({ id }) => id), [reminder.id]);
    await second.call("reminders.cancel", { id: reminder.id });
    await second.call("reminders.snooze", { id: reminder.id, text: reminder.text, minutes: 15 });
    assert.equal((await second.call("reminders.list", {})).list.length, 1, "показанное Windows уже не хранится: ставится новое");
  } finally {
    await second.stop();
  }
});

test("переезд в другой пояс: искра дня приходит в девять по новому времени", async () => {
  const first = await startApp({ key: "" });
  const { dir, or } = first;

  await first.call("daily.set", { time: "09:00" });
  await first.stop({ keep: true });
  const second = await startApp({ dataDir: dir, key: "", or, timeZone: "Asia/Tbilisi" });

  try {
    const { daily } = await second.call("reminders.list", {});

    assert.equal(new Date(daily.next).toLocaleTimeString("ru", { timeZone: "Asia/Tbilisi", hour: "2-digit", minute: "2-digit" }), "09:00");
  } finally {
    await second.stop();
  }
});

test("речь: свой список моделей; выбранная спрашивается первой", async () => {
  await withApp({}, async ({ call, or }) => {
    or.speechModels = () => ({ status: 200, body: { data: [{ id: "z/ear", name: "Ухо" }, { name: "без кода" }] } });
    assert.deepEqual((await call("models.list", { kind: "speech" })).models, [{ id: "z/ear", name: "Ухо" }]);
    await call("settings.update", { sttModel: "z/ear" });
    await call("chat.transcribe", { audio: new Uint8Array([...Buffer.from("RIFF"), 36, 0, 0, 0, ...Buffer.from("WAVEfmt "), ...new Array(40).fill(0)]) });
    assert.equal(or.sttRequests()[0].body.model, "z/ear");
  });
});

test("выгрузка и импорт при повреждённой части: остальное не страдает, и окно знает, чего нет", async () => {
  await withApp({ key: "" }, async ({ app, call }) => {
    const lifecycle = require("../../src/core").lifecycle;
    const exportData = lifecycle.exportData;

    await call("bank.save", { title: "Кофе по подписке", pitch: "Абонемент на кофе в трёх кофейнях." });
    lifecycle.exportData = async (context) => {
      const result = await exportData(context);

      return { data: result.data, failed: ["lab"] };
    };
    try {
      const file = await app.files.data();

      assert.deepEqual(file.unavailable, ["lab"]);
      assert.deepEqual(JSON.parse(file.content).unavailable, ["lab"]);
      assert.equal(app.files.import(file.content).ideas.known, 1);
    } finally {
      lifecycle.exportData = exportData;
    }
    assert.equal(app.files.import(JSON.stringify({ version: 1, ideaBank: { 1: [] }, facts: { 1: [{ text: "любит чай" }] }, dailySpark: { time: ["09:00"] } })).daily, null);
  });
});
